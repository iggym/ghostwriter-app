// This product's own Payment Link(s). Public URLs (already in index.html). A Checkout Session
// unlocks only if Stripe says it was created by one of these links.
export const LINKS = {
  'https://buy.stripe.com/00w8wO85R7V20D9d1i4sE03': 'pro',
};

// Existing text-transform Worker (source is not in this repo). Only this server-side proxy may call it with a key.
export const UPSTREAM = 'https://ghostwriter-api.iggy-mw.workers.dev/api/transform';
export const FREE_LIMIT = 250;
export const MAX_LEN = 20000;
export const MODES = ['humanize', 'autotype'];
export const PRESETS = ['standard', 'casual', 'academic', 'corporate'];
