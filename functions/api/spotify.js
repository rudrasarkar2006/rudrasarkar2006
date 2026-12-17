/**
 * Cloudflare Pages Function: /api/spotify
 * Discovers public playlists from the owner's public Spotify profile page
 * cleanly without requiring Spotify Developer Premium keys.
 */
export async function onRequestGet({ env }) {
  const profileUrl = (
    env.SPOTIFY_PROFILE_URL || 'https://open.spotify.com/user/31ujigexrj3mhdubdz7xvi76d66e'
  ).trim();

  try {
    const profileRes = await fetch(profileUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!profileRes.ok) {
      throw new Error(`Spotify profile returned ${profileRes.status}`);
    }
    const profileHtml = await profileRes.text();

    let ids = [...new Set([...profileHtml.matchAll(/href="\/playlist\/([A-Za-z0-9]+)"/g)].map((m) => m[1]))];
    if (!ids.length) {
      ids = [...new Set([...profileHtml.matchAll(/open\.spotify\.com\/playlist\/([A-Za-z0-9]+)/g)].map((m) => m[1]))];
    }
    if (!ids.length) {
      throw new Error('No public playlists found');
    }

    const discovered = await Promise.all(
      ids.slice(0, 6).map(async (pid) => {
        const purl = `https://open.spotify.com/playlist/${pid}`;
        const pRes = await fetch(purl, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(8000),
        });
        if (!pRes.ok) return null;
        const pHtml = await pRes.text();
        const titleMatch = pHtml.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i);
        const descMatch = pHtml.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i);
        const rawTitle = decodeEntities(titleMatch?.[1] || 'Playlist').trim();
        const rawDesc = decodeEntities(descMatch?.[1] || '').trim();
        const countMatch = rawDesc.match(/(\d+)\s+items?/i);
        const itemCount = countMatch ? Number(countMatch[1]) : 0;

        return {
          id: pid,
          type: 'playlist',
          title: rawTitle,
          item_count: itemCount,
          subtitle: itemCount ? `${itemCount.toLocaleString()} items · Public playlist` : 'Public playlist',
          url: purl,
          height: 352,
        };
      })
    );

    const items = discovered.filter(Boolean);
    if (!items.length) {
      throw new Error('Unable to parse playlists');
    }

    const counts = new Map();
    for (const item of items) {
      counts.set(item.title, (counts.get(item.title) || 0) + 1);
    }

    for (const item of items) {
      if ((counts.get(item.title) || 0) > 1) {
        const shortBase = item.title.replace(/^[^-]+-\s*last\.fm\s*-\s*/i, '').trim() || item.title;
        item.label = item.item_count ? `${shortBase} (${item.item_count.toLocaleString()})` : shortBase;
      } else {
        item.label = item.title;
      }
    }

    items.sort((a, b) => {
      const aAuto = a.title.toLowerCase().includes('last.fm - top tracks') ? 1 : 0;
      const bAuto = b.title.toLowerCase().includes('last.fm - top tracks') ? 1 : 0;
      return aAuto - bAuto;
    });

    const cleanEmbeds = items.map(({ item_count, ...rest }) => rest);

    return new Response(
      JSON.stringify({
        source: 'spotify',
        configured: true,
        profile_url: profileUrl,
        synced_at: new Date().toISOString(),
        embeds: cleanEmbeds,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=300',
        },
      }
    );
  } catch {
    return new Response(
      JSON.stringify({ source: 'spotify', configured: false, profile_url: profileUrl, embeds: [] }),
      {
        status: 502,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }
    );
  }
}

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
