/**
 * Cloudflare Pages Function: /api/trakt
 * Environment variables:
 *   TRAKT_CLIENT_ID (required for Trakt API v2)
 *   TRAKT_USERNAME (optional, defaults to "rudrasarkar2006")
 *   TMDB_API_KEY (optional fallback for missing posters)
 */
export async function onRequestGet({ env }) {
  const clientId = (env.TRAKT_CLIENT_ID || '').trim();
  const username = (env.TRAKT_USERNAME || 'rudrasarkar2006').trim();
  const tmdbKey = (env.TMDB_API_KEY || '').trim();

  if (!clientId) {
    return jsonResponse(
      {
        source: 'trakt',
        configured: false,
        username,
        profile_url: `https://trakt.tv/users/${username}`,
        history_url: `https://app.trakt.tv/profile/${username}/history?mode=movie`,
        message: 'TRAKT_CLIENT_ID is not configured in Cloudflare Pages environment variables.',
        stats: { movies_watched: 0, shows_watched: 0, rated_count: 0, episodes_watched: 0, minutes: 0 },
        movies: [],
        shows: [],
        history: [],
      },
      501
    );
  }

  try {
    const headers = {
      'Content-Type': 'application/json',
      'trakt-api-version': '2',
      'trakt-api-key': clientId,
      'User-Agent': 'RudraPortfolio/1.0',
    };

    const base = `https://api.trakt.tv/users/${encodeURIComponent(username)}`;
    const [watchedMovies, historyMovies, ratedMovies, watchedShows, historyEpisodes, ratedShows, rawStats] =
      await Promise.all([
        fetchTraktJson(`${base}/watched/movies?extended=images`, headers),
        fetchTraktJson(`${base}/history/movies?limit=50&extended=images`, headers).catch(() => []),
        fetchTraktJson(`${base}/ratings/movies?extended=images`, headers),
        fetchTraktJson(`${base}/watched/shows`, headers),
        fetchTraktJson(`${base}/history/episodes?limit=50`, headers).catch(() => []),
        fetchTraktJson(`${base}/ratings/shows?extended=images`, headers),
        fetchTraktJson(`${base}/stats`, headers).catch(() => ({})),
      ]);

    const movies = await mergeTraktCollection({
      kind: 'movie',
      watched: Array.isArray(watchedMovies) ? watchedMovies : [],
      historyEntries: Array.isArray(historyMovies) ? historyMovies : [],
      rated: Array.isArray(ratedMovies) ? ratedMovies : [],
      username,
      headers,
      tmdbKey,
    });

    const shows = await mergeTraktCollection({
      kind: 'show',
      watched: Array.isArray(watchedShows) ? watchedShows : [],
      historyEntries: Array.isArray(historyEpisodes) ? historyEpisodes : [],
      rated: Array.isArray(ratedShows) ? ratedShows : [],
      username,
      headers,
      tmdbKey,
    });

    const ratedItems = [...movies, ...shows].filter((item) => typeof item.rating === 'number');
    const avgRating = ratedItems.length
      ? Number((ratedItems.reduce((sum, item) => sum + item.rating, 0) / ratedItems.length).toFixed(1))
      : null;

    const history = [...movies, ...shows]
      .sort((a, b) => (b.activity_at || '').localeCompare(a.activity_at || ''))
      .slice(0, 8);

    return jsonResponse(
      {
        source: 'trakt',
        configured: true,
        username,
        profile_url: `https://trakt.tv/users/${username}`,
        history_url: `https://app.trakt.tv/profile/${username}/history?mode=movie`,
        synced_at: new Date().toISOString(),
        stats: {
          movies_watched: Math.max(rawStats?.movies?.watched || 0, movies.length),
          shows_watched: Math.max(rawStats?.shows?.watched || 0, shows.length),
          rated_count: ratedItems.length,
          avg_rating: avgRating,
          episodes_watched: rawStats?.episodes?.watched || 0,
          minutes: (rawStats?.movies?.minutes || 0) + (rawStats?.episodes?.minutes || 0),
        },
        movies,
        shows,
        history,
      },
      200,
      'public, s-maxage=60, stale-while-revalidate=30'
    );
  } catch (err) {
    return jsonResponse(
      {
        source: 'trakt',
        configured: true,
        error: 'Unable to fetch Trakt watch history right now.',
        profile_url: `https://trakt.tv/users/${username}`,
        movies: [],
        shows: [],
        history: [],
      },
      502
    );
  }
}

async function fetchTraktJson(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`Trakt upstream returned ${res.status}`);
  }
  return res.json();
}

function normalizeTraktPoster(raw) {
  if (!raw || typeof raw !== 'string') return '';
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
  return `https://${raw.replace(/^\/+/, '')}`;
}

async function mergeTraktCollection({ kind, watched, historyEntries, rated, username, headers, tmdbKey }) {
  const map = new Map();
  const isMovie = kind === 'movie';
  const urlSection = isMovie ? 'movies' : 'shows';

  function upsert(mediaObj, extra) {
    if (!mediaObj) return;
    const ids = mediaObj.ids || {};
    const slug = ids.slug || '';
    const key = ids.trakt || slug || `${mediaObj.title || ''}-${mediaObj.year || ''}`;
    const existing = map.get(key) || {
      type: kind,
      title: mediaObj.title || '',
      year: mediaObj.year ? String(mediaObj.year) : '',
      subtitle: mediaObj.year ? String(mediaObj.year) : '',
      rating: null,
      rated_at: '',
      watched_at: '',
      activity_at: '',
      plays: 0,
      slug,
      tmdb_id: ids.tmdb || null,
      url: slug ? `https://trakt.tv/${urlSection}/${slug}` : `https://trakt.tv/users/${username}`,
      poster: '',
    };

    const imgPoster = normalizeTraktPoster(mediaObj.images?.poster?.[0]);
    if (imgPoster && !existing.poster) {
      existing.poster = imgPoster;
    }
    if (extra.watched_at && extra.watched_at > existing.watched_at) {
      existing.watched_at = extra.watched_at;
    }
    if (extra.rated_at && extra.rated_at > existing.rated_at) {
      existing.rated_at = extra.rated_at;
    }
    if (typeof extra.rating === 'number') {
      existing.rating = extra.rating;
    }
    if (typeof extra.plays === 'number' && extra.plays > existing.plays) {
      existing.plays = extra.plays;
    }
    existing.activity_at =
      (existing.watched_at || '') >= (existing.rated_at || '')
        ? existing.watched_at
        : existing.rated_at;

    map.set(key, existing);
  }

  for (const entry of watched) {
    upsert(entry?.[kind], {
      watched_at: entry?.last_watched_at || '',
      plays: entry?.plays || 0,
    });
  }

  // Merge /history/* immediately so newly marked items show up without waiting for Trakt's /watched/* rollup cache
  for (const entry of historyEntries || []) {
    upsert(entry?.[kind], {
      watched_at: entry?.watched_at || '',
    });
  }

  for (const entry of rated) {
    upsert(entry?.[kind], {
      rating: typeof entry?.rating === 'number' ? entry.rating : null,
      rated_at: entry?.rated_at || '',
    });
  }

  const items = Array.from(map.values());

  // Watched TV shows don't always carry images directly on /watched/shows, so fetch details for missing posters
  await Promise.all(
    items
      .filter((item) => !item.poster)
      .map(async (item) => {
        if (item.slug) {
          try {
            const detail = await fetchTraktJson(
              `https://api.trakt.tv/${urlSection}/${encodeURIComponent(item.slug)}?extended=images`,
              headers
            );
            const p = normalizeTraktPoster(detail?.images?.poster?.[0]);
            if (p) {
              item.poster = p;
              return;
            }
          } catch {
            // Fall through to optional TMDB fallback
          }
        }
        if (tmdbKey && item.tmdb_id) {
          item.poster = await fetchTmdbPoster(isMovie ? 'movie' : 'tv', item.tmdb_id, tmdbKey);
        }
      })
  );

  items.sort((a, b) => (b.activity_at || '').localeCompare(a.activity_at || ''));
  return items.map(({ slug, tmdb_id, ...rest }) => rest);
}

async function fetchTmdbPoster(kind, tmdbId, apiKey) {
  if (!tmdbId || !apiKey) return '';
  try {
    const res = await fetch(
      `https://api.themoviedb.org/3/${kind}/${tmdbId}?api_key=${encodeURIComponent(apiKey)}`
    );
    if (!res.ok) return '';
    const data = await res.json();
    return data?.poster_path ? `https://image.tmdb.org/t/p/w342${data.poster_path}` : '';
  } catch {
    return '';
  }
}

function jsonResponse(body, status = 200, cacheControl = 'no-store') {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
    },
  });
}
