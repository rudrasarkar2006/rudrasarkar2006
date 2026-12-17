/**
 * Cloudflare Pages Function: /api/contact
 * Validates contact submissions and forwards them to the configured Google Form
 * so the website can render a native dark-themed form matching its own UI.
 */
const DEFAULT_FORM_ID = '1FAIpQLSd_UyexCzelQ8c1owPWMrTKJs34fq854HqtY7-i7-NadmJ0QQ';

const FIELD_ENTRIES = {
  name: 'entry.756757734',
  email: 'entry.1370138129',
  message: 'entry.1899293221',
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function extractHiddenValue(html, inputName, fallback = '') {
  const escaped = inputName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<input[^>]+name=["']${escaped}["'][^>]+value=["']([^"']*)["']|<input[^>]+value=["']([^"']*)["'][^>]+name=["']${escaped}["']`,
    'i'
  );
  const match = html.match(pattern);
  return match ? (match[1] ?? match[2] ?? fallback) : fallback;
}

export async function onRequestPost({ request, env }) {
  const formId = (env.GOOGLE_FORM_ID || DEFAULT_FORM_ID).trim();
  const viewUrl = `https://docs.google.com/forms/d/e/${formId}/viewform`;
  const postUrl = `https://docs.google.com/forms/d/e/${formId}/formResponse`;

  let body;
  try {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      body = await request.json();
    } else if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      const fd = await request.formData();
      body = Object.fromEntries(fd.entries());
    } else {
      body = await request.json();
    }
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid request payload.' }, 400);
  }

  // Silent honeypot discard for automated bots
  if (String(body?._website || '').trim()) {
    return jsonResponse({ ok: true, message: 'Note sent — saved directly to Google Form.' }, 200);
  }

  const name = String(body?.name ?? body?.[FIELD_ENTRIES.name] ?? '').trim();
  const email = String(body?.email ?? body?.[FIELD_ENTRIES.email] ?? '').trim();
  const message = String(body?.message ?? body?.[FIELD_ENTRIES.message] ?? '').trim();

  if (!name) {
    return jsonResponse({ ok: false, error: 'Please enter your name.' }, 400);
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ ok: false, error: 'Please enter a valid email address.' }, 400);
  }
  if (name.length > 200 || email.length > 200 || message.length > 5000) {
    return jsonResponse({ ok: false, error: 'Input exceeds allowed length.' }, 400);
  }

  try {
    const payload = new URLSearchParams();
    payload.set(FIELD_ENTRIES.name, name);
    payload.set(FIELD_ENTRIES.email, email);
    payload.set(FIELD_ENTRIES.message, message);

    // Fetch fresh hidden tokens from Google Form so submission behaves like native submit
    let fvv = '1';
    let pageHistory = '0';
    let fbzx = '';
    try {
      const viewRes = await fetch(viewUrl, {
        headers: { 'User-Agent': 'RudraPortfolio/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (viewRes.ok) {
        const html = await viewRes.text();
        fvv = extractHiddenValue(html, 'fvv', '1') || '1';
        pageHistory = extractHiddenValue(html, 'pageHistory', '0') || '0';
        fbzx = extractHiddenValue(html, 'fbzx', '');
      }
    } catch {
      // Proceed cleanly with defaults if preflight fetch times out
    }

    payload.set('fvv', fvv);
    payload.set('pageHistory', pageHistory);
    if (fbzx) {
      payload.set('fbzx', fbzx);
    }

    const submitRes = await fetch(postUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'RudraPortfolio/1.0',
      },
      body: payload.toString(),
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });

    if (!submitRes.ok) {
      throw new Error(`Google Form returned HTTP ${submitRes.status}`);
    }

    const respText = await submitRes.text();
    const finalUrl = submitRes.url || '';
    const isConfirmed =
      !/accounts\.google\.com/i.test(finalUrl) &&
      /freebirdFormviewerViewResponseConfirmationMessage|Your response has been recorded/i.test(respText);

    if (!isConfirmed) {
      return jsonResponse(
        {
          ok: false,
          error:
            'Google Form did not confirm delivery (it may require Google sign-in). Please use Open Form above or email rudrasarkar2006@outlook.com.',
        },
        502
      );
    }

    return jsonResponse({ ok: true, message: 'Note sent — delivery confirmed by Google Form.' }, 200);
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error: 'Unable to submit right now. Please try Open Form above or email rudrasarkar2006@outlook.com.',
      },
      502
    );
  }
}
