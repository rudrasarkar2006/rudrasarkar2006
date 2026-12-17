/**
 * Cloudflare Pages Function: /api/cert-image?id=<GOOGLE_DRIVE_FILE_ID>
 * Proxies public Google Drive certificate images with proper image Content-Type
 * and long Cloudflare CDN caching so repeated page loads never trigger Drive 429s.
 */
export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const fileId = (url.searchParams.get('id') || '').trim();

  if (!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) {
    return new Response('Invalid file id', { status: 400 });
  }

  const candidates = [
    `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w1600`,
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=view`,
  ];

  for (const upstream of candidates) {
    try {
      const res = await fetch(upstream, {
        headers: { 'User-Agent': 'RudraPortfolio/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;

      const buf = await res.arrayBuffer();
      const detected = detectImageContentType(new Uint8Array(buf), res.headers.get('content-type') || '');
      if (!detected) continue;

      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': detected,
          'Cache-Control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      // Try next upstream candidate
    }
  }

  return new Response('Certificate image unavailable', { status: 502 });
}

function detectImageContentType(bytes, headerType) {
  if (!bytes || bytes.length < 12) return '';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  const normalizedHeader = headerType.split(';')[0].trim().toLowerCase();
  if (
    normalizedHeader === 'image/png' ||
    normalizedHeader === 'image/jpeg' ||
    normalizedHeader === 'image/webp' ||
    normalizedHeader === 'image/gif'
  ) {
    return normalizedHeader;
  }
  return '';
}
