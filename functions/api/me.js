import { readEntitlement, jsonResponse } from '../_lib/entitlement.js';

export const onRequestGet = async ({ request, env }) => jsonResponse({ pro: (await readEntitlement(env, request)) === 'pro' });
