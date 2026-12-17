/**
 * Cloudflare Pages Function: /api/lastfm
 * Uses official Last.fm API when LASTFM_API_KEY has read access (Last.fm Pro),
 * and automatically falls back to the public Last.fm RSS bridge (lfm.xiffy.nl)
 * so "Now Playing" and recent scrobbles work with just your username.
 */
export async function onRequestGet({ env }) {
  const apiKey = (env.LASTFM_API_KEY || '').trim();
  const username = (env.LASTFM_USERNAME || 'rudrasarkar2006').trim();

  if (apiKey) {
    try {
      const base = `https://ws.audioscrobbler.com/2.0/?user=${encodeURIComponent(
        username
      )}&api_key=${encodeURIComponent(apiKey)}&format=json`;

      const [recentRes, userRes, topRes] = await Promise.all([
        fetch(`${base}&method=user.getrecenttracks&limit=8`),
        fetch(`${base}&method=user.getinfo`),
        fetch(`${base}&method=user.gettopartists&period=1month&limit=5`),
      ]);

      const recentData = await recentRes.json().catch(() => ({}));
      if (recentRes.ok && !recentData?.error) {
        const userData = userRes.ok ? await userRes.json() : {};
        const topData = topRes.ok ? await topRes.json() : {};

        let rawTracks = recentData?.recenttracks?.track || [];
        if (!Array.isArray(rawTracks)) rawTracks = [rawTracks];

        const tracks = rawTracks.map((t) => {
          const images = Array.isArray(t.image) ? t.image : [];
          const art =
            images.find((i) => i.size === 'extralarge' && i['#text'])?.['#text'] ||
            images.find((i) => i.size === 'large' && i['#text'])?.['#text'] ||
            images.find((i) => i.size === 'medium' && i['#text'])?.['#text'] ||
            '';
          return {
            name: t.name || '',
            artist: t.artist?.['#text'] || '',
            album: t.album?.['#text'] || '',
            url: t.url || '',
            image: art,
            nowplaying: t['@attr']?.nowplaying === 'true',
            played_at: t.date?.['#text'] || '',
          };
        });

        const topArtists = (topData?.topartists?.artist || []).slice(0, 5).map((a) => ({
          name: a.name || '',
          playcount: Number(a.playcount || 0),
          url: a.url || '',
        }));

        return jsonResponse(
          {
            source: 'lastfm',
            configured: true,
            username,
            profile_url: `https://www.last.fm/user/${username}`,
            synced_at: new Date().toISOString(),
            stats: {
              playcount: Number(userData?.user?.playcount || 0),
            },
            tracks,
            top_artists: topArtists,
          },
          200,
          'public, s-maxage=15, stale-while-revalidate=15'
        );
      }
    } catch {
      // Fall through to RSS bridge below
    }
  }

  // Fallback: Public Last.fm RSS bridge (no Pro API key needed)
  try {
    const rssRes = await fetch(`https://lfm.xiffy.nl/${encodeURIComponent(username)}?t=${Math.floor(Date.now() / 15000)}`, {
      headers: {
        'User-Agent': 'RudraPortfolio/1.0',
        'Cache-Control': 'no-cache',
      },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
    });
    if (!rssRes.ok) {
      throw new Error(`RSS bridge returned ${rssRes.status}`);
    }

    const xml = await rssRes.text();
    const totalMatch = xml.match(/<lfm:total>(\d+)<\/lfm:total>/i);
    const playcount = totalMatch ? Number(totalMatch[1]) : 0;

    const itemBlocks = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 6);
    const tracks = await Promise.all(
      itemBlocks.map(async (match) => {
        const blk = match[1];
        const pubDate = decodeXml(extractTag(blk, 'pubDate'));
        let artist = decodeXml(extractTag(blk, 'lfm:artist'));
        let name = decodeXml(extractTag(blk, 'lfm:track'));
        if (!name) {
          const fullTitle = decodeXml(extractTag(blk, 'title'));
          const parts = fullTitle.split(' - ');
          if (parts.length > 1) {
            artist = parts[0].trim();
            name = parts.slice(1).join(' - ').trim();
          } else {
            name = fullTitle;
          }
        }
        const album = decodeXml(extractTag(blk, 'lfm:album'));
        const url = decodeXml(extractTag(blk, 'link'));
        const encMatch = blk.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
        let image = encMatch ? decodeXml(encMatch[1]) : '';
        if (!image || image.includes('2a96cbd8b46e442fc41c2b86b821562f')) {
          image = await lookupItunesArtwork(artist, name);
        }

        return {
          name,
          artist,
          album,
          url,
          image,
          nowplaying: !pubDate,
          played_at: pubDate,
        };
      })
    );

    return jsonResponse(
      {
        source: 'lastfm-rss',
        configured: true,
        username,
        profile_url: `https://www.last.fm/user/${username}`,
        synced_at: new Date().toISOString(),
        stats: { playcount },
        tracks,
        top_artists: [],
      },
      200,
      'public, s-maxage=20, stale-while-revalidate=40'
    );
  } catch {
    return jsonResponse(
      {
        source: 'lastfm',
        configured: false,
        username,
        profile_url: `https://www.last.fm/user/${username}`,
        error: 'Unable to reach Last.fm listening feed right now.',
        tracks: [],
        top_artists: [],
      },
      502
    );
  }
}

async function lookupItunesArtwork(artist, track) {
  const term = `${artist} ${track}`.trim();
  if (!term) return '';
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&limit=1`,
      { signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(2500) : undefined }
    );
    if (!res.ok) return '';
    const data = await res.json();
    const art = data?.results?.[0]?.artworkUrl100 || '';
    return art ? art.replace('100x100bb', '300x300bb') : '';
  } catch {
    return '';
  }
}

function extractTag(xml, tag) {
  const escaped = tag.replace(':', '\\:');
  const re = new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const m = xml.match(re);
  if (!m) return '';
  return m[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1').trim();
}

function decodeXml(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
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
