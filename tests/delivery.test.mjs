// Run: node tests/delivery.test.mjs   (Node 20+, no dependencies; Stripe and the upstream Worker are mocked)
import assert from 'node:assert/strict';
import { onRequestGet as thanks } from '../functions/thanks.js';
import { onRequestGet as me } from '../functions/api/me.js';
import { onRequestPost as transform } from '../functions/api/transform.js';
import { onRequest as mw } from '../functions/_middleware.js';
import { LINKS } from '../functions/_config.js';

const [GOOD_URL] = Object.keys(LINKS);
const env = { STRIPE_RESTRICTED_KEY: 'rk_test_dummy', ENTITLEMENT_SECRET: 'x'.repeat(40), GHOSTWRITER_PRO_KEY: 'dummy-pro-key' };
const SID = 'cs_live_' + 'a'.repeat(40);
const session = (o = {}) => ({ object: 'checkout.session', status: 'complete', payment_status: 'paid', mode: 'payment', livemode: true, payment_link: { url: GOOD_URL }, ...o });
const realFetch = globalThis.fetch;
let upstreamCalls = [];
function setFetch(stripeBody, stripeStatus = 200) {
  upstreamCalls = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.stripe.com/')) return new Response(JSON.stringify(stripeBody), { status: stripeStatus });
    upstreamCalls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
  };
}
const req = (u, o = {}) => new Request('https://example.test' + u, o);
const post = (body, cookie) => req('/api/transform', { method: 'POST', headers: cookie ? { Cookie: cookie } : {}, body: JSON.stringify(body) });
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

setFetch(session());
const r0 = await thanks({ request: req('/thanks?session_id=' + SID), env });
const cookie = r0.headers.get('Set-Cookie').split(';')[0];

await t('paid cookie -> /api/me pro', async () => assert.deepEqual(await (await me({ request: req('/api/me', { headers: { Cookie: cookie } }), env })).json(), { pro: true }));
await t('no cookie -> /api/me not pro', async () => assert.deepEqual(await (await me({ request: req('/api/me'), env })).json(), { pro: false }));
await t('free: short humanize OK, key never sent', async () => {
  const r = await transform({ request: post({ text: 'hello', mode: 'humanize', preset: 'standard' }), env });
  assert.equal(r.status, 200); assert.equal(upstreamCalls.at(-1).premiumKey, false);
});
await t('free: autotype blocked, upstream not called', async () => {
  upstreamCalls = [];
  const r = await transform({ request: post({ text: 'hello', mode: 'autotype' }), env });
  assert.equal(r.status, 402); assert.equal(upstreamCalls.length, 0);
});
await t('free: locked preset blocked', async () => assert.equal((await transform({ request: post({ text: 'hi', mode: 'humanize', preset: 'academic' }), env })).status, 402));
await t('free: over 250 chars blocked', async () => assert.equal((await transform({ request: post({ text: 'a'.repeat(251), mode: 'humanize' }), env })).status, 402));
await t('free: client-sent premiumKey is ignored', async () => {
  await transform({ request: post({ text: 'hi', mode: 'humanize', premiumKey: true }), env });
  assert.equal(upstreamCalls.at(-1).premiumKey, false);
});
await t('pro: long text + autotype + preset forwarded with server key', async () => {
  const r = await transform({ request: post({ text: 'a'.repeat(1000), mode: 'autotype', preset: 'corporate' }, cookie), env });
  assert.equal(r.status, 200); assert.equal(upstreamCalls.at(-1).premiumKey, 'dummy-pro-key');
});
await t('pro without upstream key configured: autotype 503, humanize still works', async () => {
  const e2 = { ...env, GHOSTWRITER_PRO_KEY: undefined };
  assert.equal((await transform({ request: post({ text: 'hi', mode: 'autotype' }, cookie), env: e2 })).status, 503);
  assert.equal((await transform({ request: post({ text: 'a'.repeat(400), mode: 'humanize' }, cookie), env: e2 })).status, 200);
});
await t('bad input rejected', async () => {
  assert.equal((await transform({ request: post({ text: '', mode: 'humanize' }), env })).status, 400);
  assert.equal((await transform({ request: post({ text: 'x', mode: 'rm -rf' }), env })).status, 400);
});
for (const [name, body, status] of [
  ['unpaid', session({ payment_status: 'unpaid' }), 200],
  ['other product link', session({ payment_link: { url: 'https://buy.stripe.com/other' } }), 200],
  ['no payment link', session({ payment_link: null }), 200],
  ['unknown session', { error: {} }, 404],
]) {
  await t('/thanks rejects ' + name, async () => {
    setFetch(body, status);
    const r = await thanks({ request: req('/thanks?session_id=' + SID), env });
    assert.ok(r.status === 403 || r.status === 503); assert.equal(r.headers.get('Set-Cookie'), null);
  });
}
await t('/thanks missing secrets fail closed', async () => {
  setFetch(session());
  const r = await thanks({ request: req('/thanks?session_id=' + SID), env: {} });
  assert.equal(r.status, 503); assert.equal(r.headers.get('Set-Cookie'), null);
});
await t('middleware hides functions/', async () => assert.equal((await mw({ request: req('/functions/_config.js'), next: async () => new Response('x') })).status, 404));
globalThis.fetch = realFetch;
console.log(n + ' checks passed');
