// Shared invoice state for jobs, so everyone who can see money sees the same invoice: its
// status, lines, dates, "sent to", "in Xero" mark and parked invoices. Before this, those
// edits lived only in the browser that made them.
//
// One encrypted file, jobedits/invoices.json.enc, on the GitHub state branch (lib/ghstore.js),
// encrypted with STORE_KEY (lib/crypt.js), written with the conditional-sha pattern.
//
// Stored shape: {v:1, jobs:{<jobId>:{<key>:{v:<value>, at:<ms>, by:<name>}}}}.
// Merge rule: per job and key, the newer `at` wins (a tie keeps what is stored). A value of
// null is a real value ("cleared"), so deletions travel too. `rx` is when the server took the
// change in; reads filter on it, so a browser with a slow clock cannot hide a change from others.
// Scope is deliberately narrow: only the invoice keys below. Everything is money, so both
// reading and writing need viewFinancials (api/jobedits.js) and nothing has to be redacted.
// Nothing here is ever sent to Streamtime or Xero.

import { storeKey, storeKeys, encryptJson, decryptStoreJson } from './crypt.js';
import { ghStore, isConflict, conflictPause, unavailable } from './ghstore.js';
import { cleanName } from './auth.js';

export const JOBEDITS_PATH = 'jobedits/invoices.json.enc';
export const SHARED_KEYS = ['invNum', 'invStatus', 'invLines', 'invSource', 'invPayments', 'invTotal', 'invIssueDate', 'invDueDate',
  'invPaidDate', '_c2PaidByPayments', 'creditNotes', 'splitInvoices', 'invCurrency', 'invNoGst', 'invDueManual', 'invAccounts',
  'invOthers', 'invXero', 'invSentTo', 'invRefs', 'invShow', 'invFx', 'invKeys', 'invPlanSnap', 'invAlloc', 'invIntro', 'invTerms', 'invAdj', 'invTaxOff', 'invMore', 'invBillTo', 'invFoot', 'invVoid'];
const KEYSET = new Set(SHARED_KEYS);
const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export const MAX_VALUE_BYTES = 120_000;   // one key's value
export const MAX_JOBS_PER_SAVE = 50;
export const MAX_FILE_BYTES = 3_000_000;  // the whole store, before encryption
const FUTURE_SLACK = 60_000;

const bad = (m, status = 400) => { const e = new Error(m); e.status = status; return e; };
const normalise = (d) => ({ v: 1, jobs: d && typeof d.jobs === 'object' && d.jobs && !Array.isArray(d.jobs) ? d.jobs : {} });

// {jobId:{key:{v, at}}} from a browser → the same, validated. Unknown keys and bad ids are refused.
export function cleanChanges(body, now = Date.now()) {
  const ch = body && body.changes;
  if (!ch || typeof ch !== 'object' || Array.isArray(ch)) throw bad('Expected {changes}');
  const ids = Object.keys(ch);
  if (!ids.length) throw bad('Nothing to save');
  if (ids.length > MAX_JOBS_PER_SAVE) throw bad('Too many jobs in one save', 413);
  const out = {};
  for (const id of ids) {
    if (!JOB_ID_RE.test(id)) throw bad('Bad job id');
    const keys = ch[id];
    if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw bad('Bad changes for a job');
    const o = {};
    for (const k of Object.keys(keys)) {
      if (!KEYSET.has(k)) throw bad('Unknown key: ' + String(k).slice(0, 40));
      const e = keys[k];
      if (!e || typeof e !== 'object' || !Number.isFinite(e.at) || e.at < 0) throw bad('Bad change');
      const v = e.v === undefined ? null : e.v;
      let size;
      try { size = Buffer.byteLength(JSON.stringify(v)); } catch (err) { throw bad('Bad value'); }
      if (size > MAX_VALUE_BYTES) throw bad('That invoice is too large to share', 413);
      o[k] = { v, at: Math.min(Math.floor(e.at), now + FUTURE_SLACK) };
    }
    if (Object.keys(o).length) out[id] = o;
  }
  if (!Object.keys(out).length) throw bad('Nothing to save');
  return out;
}

// Newer wins per job and key. Returns {jobs, changed}.
export function mergeChanges(jobs, changes, by, now = Date.now()) {
  const next = { ...jobs };
  let changed = 0;
  for (const [id, keys] of Object.entries(changes)) {
    const cur = { ...(next[id] || {}) };
    for (const [k, e] of Object.entries(keys)) {
      const old = cur[k];
      if (old && Number.isFinite(old.at) && old.at >= e.at) continue;
      cur[k] = { v: e.v, at: e.at, by: by || null, rx: now };
      changed++;
    }
    next[id] = cur;
  }
  return { jobs: next, changed };
}

async function readAll(opts, fresh = false) {
  const env = opts.env || process.env;
  const key = storeKey(env);
  const s = ghStore(opts);
  let res;
  try { res = await s.get(JOBEDITS_PATH, { fresh }); } catch (e) { throw unavailable('Invoice store unavailable', e); }
  if (!res) return { data: normalise(null), sha: null };
  return { data: normalise(decryptStoreJson(res.bytes, storeKeys(env), 'the shared invoices')), sha: res.sha };
}

// Everything changed after `since` (ms). {jobs:{id:{key:{v, at, by}}}, now}.
export async function listEdits({ since = 0 } = {}, opts = {}, now = Date.now()) {
  const s = Number.isFinite(+since) && +since > 0 ? +since : 0;
  const { data } = await readAll(opts);
  const out = {};
  for (const [id, keys] of Object.entries(data.jobs)) {
    const o = {};
    for (const [k, e] of Object.entries(keys || {})) {
      if (!KEYSET.has(k) || !e || !Number.isFinite(e.at) || (Number.isFinite(e.rx) ? e.rx : e.at) <= s) continue;
      o[k] = { v: e.v === undefined ? null : e.v, at: e.at, by: e.by || null };
    }
    if (Object.keys(o).length) out[id] = o;
  }
  return { jobs: out, now };
}

// Merge a browser's changes in. Returns {changed}.
export async function saveEdits(user, body, opts = {}, now = Date.now()) {
  const changes = cleanChanges(body, now);
  const env = opts.env || process.env;
  const key = storeKey(env);
  const s = ghStore(opts);
  const by = cleanName(user.name) || null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, sha } = await readAll(opts, true);
    const { jobs, changed } = mergeChanges(data.jobs, changes, by, now);
    if (!changed) return { changed: 0 };
    const next = { v: 1, jobs };
    if (Buffer.byteLength(JSON.stringify(next)) > MAX_FILE_BYTES) throw bad('The shared invoice store is full', 413);
    try {
      await s.put(JOBEDITS_PATH, encryptJson(next, key), { sha, message: 'state: update jobedits/invoices' });
      return { changed };
    } catch (e) {
      if (!isConflict(e) || attempt === 2) {
        if (e && e.status && !isConflict(e)) throw e;
        const err = bad('Could not save the invoice changes', 503);
        if (e && e.retryAfter) err.retryAfter = e.retryAfter;
        throw err;
      }
      await conflictPause(attempt);
    }
  }
}
