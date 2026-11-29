import { handleThanks } from './_lib/entitlement.js';
import { LINKS } from './_config.js';

export const onRequestGet = (ctx) => handleThanks(ctx, LINKS, '/');
