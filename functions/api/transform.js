import { readEntitlement, jsonResponse } from '../_lib/entitlement.js';
import { UPSTREAM, FREE_LIMIT, MAX_LEN, MODES, PRESETS } from '../_config.js';

// Server-side gate for the paid features. The browser never sends or sees a premium key.
//   Free:  humanize only, "standard" preset, up to 250 characters.
//   Pro:   everything, forwarded to the upstream Worker with GHOSTWRITER_PRO_KEY (a Pages secret).
export const onRequestPost = async ({ request, env }) => {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return jsonResponse({ result: 'Bad request.' }, 400);
  }
  const text = body && body.text;
  const mode = body && body.mode;
  const preset = (body && body.preset) || 'standard';
  if (typeof text !== 'string' || !text.length || text.length > MAX_LEN || !MODES.includes(mode) || !PRESETS.includes(preset)) {
    return jsonResponse({ result: 'Bad request.' }, 400);
  }

  const pro = (await readEntitlement(env, request)) === 'pro';
  if (!pro) {
    if (mode !== 'humanize' || preset !== 'standard') return jsonResponse({ result: 'This feature needs the Pro Pass.' }, 402);
    if (text.length > FREE_LIMIT) return jsonResponse({ result: 'Free tier is limited to ' + FREE_LIMIT + ' characters. Unlock the Pro Pass for unlimited length.' }, 402);
  }

  const premiumKey = pro && env.GHOSTWRITER_PRO_KEY ? env.GHOSTWRITER_PRO_KEY : false;
  if (pro && mode === 'autotype' && !premiumKey) return jsonResponse({ result: 'Autotype is being set up. Please try again shortly.' }, 503);

  let up;
  try {
    up = await fetch(UPSTREAM, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, mode, preset, premiumKey }),
    });
  } catch (e) {
    return jsonResponse({ result: 'Processing is unavailable right now. Please try again.' }, 502);
  }
  const out = await up.text();
  return new Response(out, { status: up.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' } });
};
