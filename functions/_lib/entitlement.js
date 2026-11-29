// Shared paid-delivery helpers (T-0047, branch delivery-fix-1128).
//
// Flow:
//   1. Stripe Payment Link success URL -> https://<host>/thanks?session_id={CHECKOUT_SESSION_ID}
//   2. /thanks asks Stripe (server side) whether that Checkout Session is really paid
//      AND was created by one of this product's own Payment Links.
//   3. If yes, it sets a signed, HttpOnly cookie and redirects to the product page.
//   4. Paid content is only ever returned by /api/* endpoints that check that cookie.
//
// Secrets (set as Cloudflare secrets, never committed):
//   STRIPE_RESTRICTED_KEY  restricted key, read-only: Checkout Sessions + Payment Links
//   ENTITLEMENT_SECRET     random string (32+ bytes) used to sign the cookie
// Every check fails closed: a missing secret or an unexpected Stripe answer means "not paid".

const SESSION_RE = /^cs_(live|test)_[A-Za-z0-9]{10,200}$/;
const COOKIE_NAME = '__Host-paid';
const ONE_YEAR = 60 * 60 * 24 * 365;
const enc = new TextEncoder();

export function normalizeUrl(u) {
  try {
    const x = new URL(u);
    return (x.origin + x.pathname).replace(/\/+$/, '').toLowerCase();
  } catch (e) {
    return '';
  }
}

function b64url(bytes) {
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** Ask Stripe whether a Checkout Session is paid and came from one of `links` (url -> entitlement). */
export async function verifyCheckoutSession(env, sessionId, links, fetchImpl = fetch) {
  if (!env || !env.STRIPE_RESTRICTED_KEY || !env.ENTITLEMENT_SECRET) return { ok: false, reason: 'not_configured' };
  if (typeof sessionId !== 'string' || !SESSION_RE.test(sessionId)) return { ok: false, reason: 'bad_session_id' };
  let res;
  try {
    res = await fetchImpl(
      'https://api.stripe.com/v1/checkout/sessions/' + encodeURIComponent(sessionId) + '?expand[]=payment_link',
      { headers: { Authorization: 'Bearer ' + env.STRIPE_RESTRICTED_KEY } }
    );
  } catch (e) {
    return { ok: false, reason: 'stripe_unreachable' };
  }
  if (res.status === 404) return { ok: false, reason: 'unknown_session' };
  if (!res.ok) return { ok: false, reason: 'stripe_error' };
  let s;
  try {
    s = await res.json();
  } catch (e) {
    return { ok: false, reason: 'stripe_error' };
  }
  if (!s || s.object !== 'checkout.session') return { ok: false, reason: 'stripe_error' };
  if (s.status !== 'complete' || s.payment_status !== 'paid') return { ok: false, reason: 'not_paid' };
  if (s.mode !== 'payment') return { ok: false, reason: 'wrong_mode' };
  if (s.livemode !== true && env.ALLOW_TEST_MODE !== '1') return { ok: false, reason: 'test_mode' };
  const url = s.payment_link && typeof s.payment_link === 'object' ? normalizeUrl(s.payment_link.url) : '';
  if (!url) return { ok: false, reason: 'no_payment_link' };
  for (const [linkUrl, entitlement] of Object.entries(links)) {
    if (normalizeUrl(linkUrl) === url) return { ok: true, entitlement };
  }
  return { ok: false, reason: 'other_product' };
}

/** Signed cookie value: v1.<payload>.<sig> */
export async function signEntitlement(env, entitlement, now = Date.now()) {
  const payload = b64url(enc.encode(JSON.stringify({ e: entitlement, x: now + ONE_YEAR * 1000 })));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env.ENTITLEMENT_SECRET), enc.encode('v1.' + payload));
  return 'v1.' + payload + '.' + b64url(new Uint8Array(sig));
}

export async function readEntitlement(env, request, now = Date.now()) {
  if (!env || !env.ENTITLEMENT_SECRET) return null;
  const raw = request.headers.get('Cookie') || '';
  const m = raw.split(/;\s*/).find((c) => c.startsWith(COOKIE_NAME + '='));
  if (!m) return null;
  const parts = m.slice(COOKIE_NAME.length + 1).split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  try {
    const ok = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(env.ENTITLEMENT_SECRET),
      unb64url(parts[2]),
      enc.encode('v1.' + parts[1])
    );
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64url(parts[1])));
    if (!p || typeof p.e !== 'string' || typeof p.x !== 'number' || p.x < now) return null;
    return p.e;
  } catch (e) {
    return null;
  }
}

/** True if the (possibly comma-separated) entitlement string grants `name`. */
export function hasEntitlement(ent, name) {
  return typeof ent === 'string' && ent.split(',').includes(name);
}

export function cookieHeader(value) {
  return COOKIE_NAME + '=' + value + '; Path=/; Max-Age=' + ONE_YEAR + '; HttpOnly; Secure; SameSite=Lax';
}

const NO_STORE = { 'Cache-Control': 'private, no-store' };

export function jsonResponse(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE, ...extra },
  });
}

export function textResponse(body, type, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': type, ...NO_STORE, 'X-Content-Type-Options': 'nosniff' } });
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MESSAGES = {
  not_configured: 'This product\u2019s checkout check is not switched on yet. Your payment is safe. Please try this link again in a few minutes.',
  stripe_unreachable: 'We could not reach Stripe just now. Please reload this page in a minute.',
  stripe_error: 'We could not confirm the payment just now. Please reload this page in a minute.',
  not_paid: 'Stripe has not marked this payment as complete yet. If you just paid, reload in a minute.',
};

/** GET /thanks?session_id=... : verify, set cookie, redirect home. */
export async function handleThanks({ request, env }, links, home = '/', fetchImpl = fetch) {
  const url = new URL(request.url);
  const sid = url.searchParams.get('session_id') || '';
  const v = await verifyCheckoutSession(env, sid, links, fetchImpl);
  if (!v.ok) {
    const msg =
      MESSAGES[v.reason] ||
      'We could not match this link to a completed purchase of this product. Use the exact link Stripe sent you after paying.';
    const retryable = v.reason in MESSAGES;
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
        '<title>Purchase check</title><body style="font-family:system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1rem;line-height:1.5">' +
        '<h1 style="font-size:1.3rem">We could not unlock this yet</h1><p>' + esc(msg) + '</p>' +
        '<p>If it keeps failing, use the contact details on your Stripe receipt and quote the time of purchase. Never share this page\u2019s address.</p>' +
        '<p><a href="' + esc(home) + '">Back to the free version</a></p></body>',
      { status: retryable ? 503 : 403, headers: { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE, 'Referrer-Policy': 'no-referrer' } }
    );
  }
  // An entitlement may be a comma list (e.g. "15m,market,super"); a repeat buyer keeps what they already had.
  const prev = (await readEntitlement(env, request)) || '';
  const merged = [...new Set([...prev.split(','), ...v.entitlement.split(',')].filter(Boolean))].sort().join(',');
  const value = await signEntitlement(env, merged);
  const dest = typeof home === 'function' ? home(v.entitlement) : home;
  return new Response(null, {
    status: 302,
    headers: { Location: dest + (dest.includes('?') ? '&' : '?') + 'welcome=1', 'Set-Cookie': cookieHeader(value), ...NO_STORE, 'Referrer-Policy': 'no-referrer' },
  });
}

/** Middleware helper: hide repo internals that a "." output dir might otherwise serve. */
export function blockInternals(request, prefixes) {
  const p = new URL(request.url).pathname.toLowerCase();
  return prefixes.some((x) => p === x || p.startsWith(x + '/')) ? new Response('Not found', { status: 404 }) : null;
}
