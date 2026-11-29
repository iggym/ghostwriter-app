# Paid delivery (fix T-0047)

How a paying buyer gets the Ghostwriter Pro Pass, and how a non-payer is kept out.

## How it works
1. The Stripe Payment Link success URL is `https://iggym-ghostwriter-app.pages.dev/thanks?session_id={CHECKOUT_SESSION_ID}`.
2. `functions/thanks.js` asks Stripe (server side, with a restricted read-only key) whether that Checkout Session is `complete` and `paid`, is a one-time payment, is live mode, **and was created by this product's own Payment Link** (compared by URL; see `functions/_config.js`). Anything else is refused and no cookie is set.
3. On success it sets a signed, `HttpOnly`, `Secure` cookie (HMAC-SHA256, 1 year) and redirects to the product page.
4. Text processing goes through `POST /api/transform` (a Pages Function). Free callers get humanize only, the standard preset and 250 characters. A paid cookie lifts those limits and the function calls the existing `ghostwriter-api` Worker with `GHOSTWRITER_PRO_KEY`, which the browser never sees. `GET /api/me` tells the page whether the cookie is paid.
5. Everything fails closed: a missing secret, a Stripe error or a bad session id means "not paid".

Nothing paid is in the public page, in browser storage or in the URL. The old `?session=premium_unlocked` URL and the `ghostwriter_premium` localStorage flag are removed.

## Secrets (Cloudflare secrets on `Pages project `iggym-ghostwriter-app` (iggym-ghostwriter-app.pages.dev)`; never commit them)
| Name | What |
|---|---|
| `STRIPE_RESTRICTED_KEY` | Stripe restricted key from the account that owns the $9 Payment Link `https://buy.stripe.com/00w8wO85R7V20D9d1i4sE03` (`plink_1TkqkJAZjx3F9T7dTe0onrho`). Read only: Checkout Sessions and Payment Links. |
| `ENTITLEMENT_SECRET` | Random string, 32+ bytes (for example the output of `openssl rand -hex 32`). Changing it signs everyone out. |
| `GHOSTWRITER_PRO_KEY` | One value that the `ghostwriter-api` Worker accepts as `premiumKey`. The Worker source is not in this repo; its `PRO_KEYS` setting is where valid values live. Needed for Autotype. Humanize works without it. |

## Go-live order
1. stripe-tools creates the restricted key. infra-tools sets the secrets above.
2. Merge this PR (deploys if the project is Git-connected; otherwise infra-tools deploys).
3. Only then stripe-tools changes the Payment Link success URL(s) to the `/thanks` URL above. Changing it earlier sends buyers to a 404.
4. One live test purchase, then check that the product page unlocks.

## Support: a buyer lost access
The cookie lives in the browser used to pay. If the buyer switches browser or clears cookies, find their payment in the Stripe dashboard, copy its Checkout Session id (starts with `cs_live_`) and send them `https://iggym-ghostwriter-app.pages.dev/thanks?session_id=<that id>`. Treat that link like a password.

## Limits (known)
- The unlock link can be shared by the buyer. Refunds are not checked automatically.
- The upstream `ghostwriter-api` Worker is public and does not enforce the free limits itself (a direct call with long text works). Only Autotype needs a real key there. Enforcing the free tier at that Worker needs a change in its own source, which is not in any repo found.

## Tests
`node tests/delivery.test.mjs` (Node 20+, no dependencies, Stripe is mocked, no network).
