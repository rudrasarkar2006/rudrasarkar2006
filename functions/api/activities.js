/**
 * Cloudflare Pages Function: /api/activities
 * Environment variables:
 *   ACTIVITIES_SHEET_CSV_URL (Published Google Sheet CSV URL)
 */
export async function onRequestGet({ env }) {
  const csvUrl = (env.ACTIVITIES_SHEET_CSV_URL || '').trim();

  if (!csvUrl) {
    return jsonResponse(
      {
        source: 'google-sheet-csv',
        configured: false,
        message: 'ACTIVITIES_SHEET_CSV_URL is not configured in Cloudflare Pages environment variables.',
        items: [],
      },
      501
    );
  }

  try {
    const res = await fetch(csvUrl, {
      headers: { 'User-Agent': 'RudraPortfolio/1.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`Google Sheet CSV returned ${res.status}`);
    }

    const csvText = await res.text();
    const rows = parseCsvRows(csvText);
    const items = rows
      .map(normalizeActivityRow)
      .filter((item) => item && item.title)
      .reverse();

    return jsonResponse(
      {
        source: 'google-sheet-csv',
        configured: true,
        synced_at: new Date().toISOString(),
        items,
      },
      200,
      'public, s-maxage=60, stale-while-revalidate=30'
    );
  } catch (err) {
    return jsonResponse(
      {
        source: 'google-sheet-csv',
        configured: true,
        error: 'Unable to fetch Google Sheet activities right now.',
        items: [],
      },
      502
    );
  }
}

function parseCsvRows(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const table = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && clean[i + 1] === '\n') {
      row.push(cell);
      table.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      table.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    table.push(row);
  }

  if (table.length < 2) return [];
  const headers = table[0].map((h) => h.trim().toLowerCase());
  return table.slice(1).map((cols) => {
    const obj = {};
    headers.forEach((key, idx) => {
      obj[key] = (cols[idx] || '').trim();
    });
    return obj;
  });
}

function extractDriveId(rawUrl) {
  if (!rawUrl) return '';
  const match =
    rawUrl.match(/[?&]id=([A-Za-z0-9_-]+)/) ||
    rawUrl.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : '';
}

function normalizeActivityRow(row) {
  const title = (row.title || '').trim();
  if (!title) return null;

  const rawCat = (row.category || 'certification').toLowerCase().trim();
  const category =
    rawCat.includes('achiev')
      ? 'achievement'
      : rawCat.includes('co')
        ? 'co-curricular'
        : 'certification';

  const rawFile = (
    row['certificate file'] ||
    row.image_url ||
    row['image url'] ||
    row.file ||
    ''
  ).trim();

  let imageUrl = rawFile;
  let remoteImageUrl = '';
  let fileUrl = '';
  const driveId = extractDriveId(rawFile);
  if (driveId) {
    imageUrl = `/api/cert-image?id=${encodeURIComponent(driveId)}`;
    remoteImageUrl = `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600`;
    fileUrl = `https://drive.google.com/file/d/${driveId}/view`;
  }

  return {
    category,
    title,
    issuer: (row.issuer || '').trim(),
    date: (row.date || '').trim(),
    summary: (row.summary || '').trim(),
    credential_url: (row['credential url'] || row.credential_url || '').trim(),
    image_url: imageUrl,
    remote_image_url: remoteImageUrl,
    file_url: fileUrl,
  };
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
