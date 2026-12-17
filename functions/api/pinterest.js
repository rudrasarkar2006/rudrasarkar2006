/**
 * Cloudflare Pages Function: /api/pinterest
 * Fetches public Pinterest RSS feed without exposing third-party CORS issues.
 */
export async function onRequestGet({ env }) {
  const username = (env.PINTEREST_USERNAME || 'rudrasarkar2006').trim();
  const rssUrl = `https://www.pinterest.com/${encodeURIComponent(username)}/feed.rss`;

  try {
    let xml = '';
    let lastStatus = 502;
    const uas = [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'RudraPortfolio/1.0 (+https://github.com/rudrasarkar2006)',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    ];
    for (let i = 0; i < uas.length; i += 1) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 350));
      }
      const res = await fetch(rssUrl, {
        headers: {
          'User-Agent': uas[i],
          Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(8000),
      });
      lastStatus = res.status;
      if (res.ok) {
        const candidate = await res.text();
        if (/<item>/i.test(candidate)) {
          xml = candidate;
          break;
        }
      }
    }
    if (!xml) {
      throw new Error(`Pinterest RSS returned ${lastStatus}`);
    }
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)];

    const pins = items
      .map((match) => {
        const block = match[1];
        const title = decodeXml(extractTag(block, 'title'));
        const link = decodeXml(extractTag(block, 'link'));
        const pubDate = decodeXml(extractTag(block, 'pubDate'));
        const desc = extractTag(block, 'description');
        const imgMatch = desc.match(/src=["']([^"']+)["']/i);
        const thumbnail = imgMatch ? imgMatch[1] : '';
        const image = thumbnail.includes('/236x/')
          ? thumbnail.replace('/236x/', '/736x/')
          : thumbnail;
        return { title, link, image, thumbnail, pubDate };
      })
      .filter((p) => p.image);

    if (!pins.length) {
      throw new Error('Pinterest RSS returned zero pins');
    }

    return new Response(
      JSON.stringify({
        source: 'pinterest',
        configured: true,
        username,
        profile_url: `https://www.pinterest.com/${username}/`,
        synced_at: new Date().toISOString(),
        pins,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=60',
        },
      }
    );
  } catch (err) {
    return new Response(JSON.stringify({ source: 'pinterest', error: 'Pinterest RSS unavailable' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}

function extractTag(xml, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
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
