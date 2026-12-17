/**
 * Cloudflare Pages Function: /api/books
 * Environment variables:
 *   HARDCOVER_API_TOKEN (Personal API token from hardcover.app/account/api)
 */
const HARDCOVER_STATUS = {
  1: { shelf: 'want-to-read', label: 'Want to Read', order: 2 },
  2: { shelf: 'currently-reading', label: 'Reading', order: 0 },
  3: { shelf: 'read', label: 'Read', order: 1 },
  4: { shelf: 'paused', label: 'Paused', order: 3 },
  5: { shelf: 'did-not-finish', label: 'Did Not Finish', order: 4 },
};

const HARDCOVER_QUERY = `
query PortfolioBookshelf {
  me {
    id
    username
    name
    user_books(order_by: { updated_at: desc }, limit: 100) {
      id
      status_id
      rating
      date_added
      last_read_date
      updated_at
      edition {
        image {
          url
        }
      }
      book {
        id
        title
        slug
        release_year
        pages
        image {
          url
        }
        contributions {
          author {
            name
          }
        }
      }
    }
  }
}
`;

export async function onRequestGet({ env }) {
  const rawToken = (env.HARDCOVER_API_TOKEN || '').trim();
  const token = rawToken.replace(/^Bearer\s+/i, '').trim();

  if (!token) {
    return jsonResponse(
      {
        source: 'hardcover',
        configured: false,
        profile_url: 'https://hardcover.app/@rudrasarkar2006',
        message: 'HARDCOVER_API_TOKEN is not configured in Cloudflare Pages environment variables.',
        stats: { total: 0, reading: 0, read: 0, want_to_read: 0, dnf: 0, rated: 0 },
        books: [],
      },
      501
    );
  }

  try {
    const res = await fetch('https://api.hardcover.app/v1/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'RudraPortfolio/1.0',
      },
      body: JSON.stringify({ query: HARDCOVER_QUERY }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      throw new Error(`Hardcover upstream returned ${res.status}`);
    }

    const payload = await res.json();
    const me = payload?.data?.me?.[0];
    if (!me) {
      throw new Error(payload?.errors?.[0]?.message || 'Empty Hardcover profile response');
    }

    const username = me.username || 'rudrasarkar2006';
    const profileUrl = `https://hardcover.app/@${encodeURIComponent(username)}`;

    const books = await Promise.all(
      (me.user_books || [])
        .filter((ub) => ub?.status_id !== 6 && ub?.book?.title)
        .map(async (ub) => {
          const b = ub.book;
          const meta = HARDCOVER_STATUS[ub.status_id] || {
            shelf: 'want-to-read',
            label: 'Want to Read',
            order: 5,
          };
          const authors = [];
          for (const c of b.contributions || []) {
            const name = c?.author?.name?.trim();
            if (name && !authors.includes(name)) authors.push(name);
          }
          const authorText = authors.join(', ');
          let cover = ub?.edition?.image?.url || b?.image?.url || '';
          if (!cover) {
            cover = await lookupItunesBookCover(`${b.title} ${authors[0] || ''}`.trim());
          }
          const slug = b.slug || '';
          return {
            title: b.title.trim(),
            author: authorText,
            shelf: meta.shelf,
            shelf_label: meta.label,
            _order: meta.order,
            rating: typeof ub.rating === 'number' && ub.rating > 0 ? ub.rating : null,
            year: b.release_year ? String(b.release_year) : '',
            pages: b.pages || null,
            date_added: ub.date_added || '',
            date_read: ub.last_read_date || '',
            updated_at: ub.updated_at || '',
            cover,
            url: slug ? `https://hardcover.app/books/${slug}` : profileUrl,
          };
        })
    );

    books.sort((a, b) => a._order - b._order || (b.updated_at || '').localeCompare(a.updated_at || ''));
    const cleanBooks = books.map(({ _order, ...rest }) => rest);

    const stats = {
      total: cleanBooks.length,
      reading: cleanBooks.filter((b) => b.shelf === 'currently-reading').length,
      read: cleanBooks.filter((b) => b.shelf === 'read').length,
      want_to_read: cleanBooks.filter((b) => b.shelf === 'want-to-read').length,
      dnf: cleanBooks.filter((b) => b.shelf === 'did-not-finish' || b.shelf === 'paused').length,
      rated: cleanBooks.filter((b) => typeof b.rating === 'number' && b.rating > 0).length,
    };

    return jsonResponse(
      {
        source: 'hardcover',
        configured: true,
        username,
        profile_url: profileUrl,
        synced_at: new Date().toISOString(),
        stats,
        books: cleanBooks,
      },
      200,
      'public, s-maxage=60, stale-while-revalidate=30'
    );
  } catch (err) {
    return jsonResponse(
      {
        source: 'hardcover',
        configured: true,
        error: 'Unable to fetch Hardcover bookshelf right now.',
        profile_url: 'https://hardcover.app/@rudrasarkar2006',
        books: [],
      },
      502
    );
  }
}

async function lookupItunesBookCover(query) {
  if (!query) return '';
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=ebook&limit=1`,
      { signal: AbortSignal.timeout(2500) }
    );
    if (!res.ok) return '';
    const data = await res.json();
    const art = data?.results?.[0]?.artworkUrl100 || '';
    return art ? art.replace('100x100bb', '300x300bb') : '';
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
