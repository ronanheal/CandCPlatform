// POST /api/rekey → moves the state store to STORE_KEY_NEXT (lib/rekey.js). Body {dryRun?: true}.
//
// Only for a key change, run by the owner from a terminal (docs/SETUP-AUTH.md, "Changing the
// keys"). It is off unless REKEY_TOKEN (48+ hex chars, Vercel only) is set, and then needs that
// token in the x-rekey-token header (compared in constant time). Remove REKEY_TOKEN when done.
// It is a public path in lib/auth.js only so a terminal can reach it without a browser session;
// the token is the whole check, so keep it long, random, and set only for the change.

import { timingSafeEqual } from 'node:crypto';
import { json } from '../lib/auth.js';
import { errorResponse, readJsonBody } from '../lib/guard.js';
import { rekeyStore } from '../lib/rekey.js';

const okToken = (want, got) => {
  if (!/^[0-9a-fA-F]{48,}$/.test(String(want || ''))) return false;
  const a = Buffer.from(String(want)), b = Buffer.from(String(got || ''));
  return a.length === b.length && timingSafeEqual(a, b);
};

export async function handle(request, opts = {}) {
  const env = opts.env || process.env;
  if (!/^[0-9a-fA-F]{48,}$/.test(String(env.REKEY_TOKEN || ''))) return json({ error: 'Not found' }, 404);
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!okToken(env.REKEY_TOKEN, request.headers.get('x-rekey-token'))) return json({ error: 'Forbidden' }, 403);
  try {
    const body = (await readJsonBody(request).catch(() => ({}))) || {};
    const r = await rekeyStore({ env, fetchImpl: opts.fetchImpl, gh: opts.gh, dryRun: !!body.dryRun });
    return json(r, r.ok ? 200 : 207);
  } catch (e) {
    return errorResponse(e);
  }
}

export function POST(request) { return handle(request); }
export function GET(request) { return handle(request); }
