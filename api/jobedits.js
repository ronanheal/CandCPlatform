// /api/jobedits — shared invoice state for jobs (lib/jobedits.js).
//   GET  ?since=<ms> → {jobs:{<jobId>:{<key>:{v, at, by}}}, now}   changes newer than `since`
//   POST {changes:{<jobId>:{<key>:{v, at}}}} → {ok, changed}        newer `at` wins per key
// Both need the viewFinancials permission (everything here is invoice data); POST is
// same-origin only (CSRF). Nothing is sent on to Streamtime or Xero.

import { json } from '../lib/auth.js';
import { requireUser, errorResponse, readJsonBody } from '../lib/guard.js';
import { listEdits, saveEdits } from '../lib/jobedits.js';

export async function handle(request, opts = {}) {
  const env = opts.env || process.env;
  const o = { env, fetchImpl: opts.fetchImpl, gh: opts.gh };
  const now = opts.now || Date.now();
  if (request.method === 'GET') {
    const { response } = await requireUser(request, { ...o, perm: 'viewFinancials' });
    if (response) return response;
    try {
      const since = new URL(request.url).searchParams.get('since') || 0;
      return json(await listEdits({ since }, o, now));
    } catch (e) { return errorResponse(e); }
  }
  if (request.method === 'POST') {
    const { user, response } = await requireUser(request, { ...o, csrf: true, perm: 'viewFinancials' });
    if (response) return response;
    try {
      const body = await readJsonBody(request, 1_000_000);
      const r = await saveEdits(user, body, o, now);
      return json({ ok: true, changed: r.changed });
    } catch (e) { return errorResponse(e); }
  }
  return json({ error: 'Method not allowed' }, 405);
}

export function GET(request) { return handle(request); }
export function POST(request) { return handle(request); }
