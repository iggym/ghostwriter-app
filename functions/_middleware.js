import { blockInternals } from './_lib/entitlement.js';

// If this repo root is the Pages output dir, make sure source/paid modules are never served as static files.
export const onRequest = async ({ request, next }) => blockInternals(request, ['/functions', '/tests', '/scripts', '/.git']) || next();
