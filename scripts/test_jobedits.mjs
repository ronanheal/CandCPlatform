// Tests for shared invoice state (/api/jobedits, lib/jobedits.js). No network: the GitHub state store is mocked.
// Run: node scripts/test_jobedits.mjs     (fixtures are made up)

import assert from 'node:assert/strict';
import * as A from '../lib/auth.js';
import * as C from '../lib/crypt.js';
import * as S from '../lib/store.js';
import * as J from '../lib/jobedits.js';
import { handle } from '../api/jobedits.js';
import { mockGitHub } from './mock_github.mjs';

const SECRET = 'x'.repeat(64);
const KEYHEX = 'b2'.repeat(32);
const KEY = Buffer.from(KEYHEX, 'hex');
const ORIGIN = 'https://cc.example.test';
const env = { SESSION_SECRET: SECRET, DATA_KEY: KEYHEX, ADMIN_EMAILS: 'owner@cc.test' };

let passed = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e).toString().split('\n').slice(0, 4).join('\n       ')); }
}

const gh = mockGitHub();
const O = { env, gh };
const users = [
  { email: 'fin@cc.test', name: 'Fin', pw: 'scrypt$x$finfinfinfinfi', perms: { viewJobs: true, viewFinancials: true } },
  { email: 'fay@cc.test', name: 'Fay', pw: 'scrypt$x$fayfayfayfayfa', perms: { viewJobs: true, viewFinancials: true } },
  { email: 'ann@cc.test', name: 'Ann', pw: 'scrypt$x$annannannannann', perms: { viewJobs: true } },
];
gh.files.set('auth/access.json.enc', { body: C.encryptJson({ users, requests: [] }, KEY), sha: '"a0"' });
S._resetCaches();
const cookieFor = async (u) => (await A.newSession(u, A.adminEmailSet(env), env)).cookies[0].split(';')[0];
const fin = await cookieFor(users[0]), fay = await cookieFor(users[1]), ann = await cookieFor(users[2]);

function req({ method = 'GET', cookie = '', body, origin = ORIGIN, query = '' } = {}) {
  const h = new Headers();
  if (cookie) h.set('cookie', cookie);
  if (origin && method !== 'GET') h.set('origin', origin);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request(ORIGIN + '/api/jobedits' + query, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const call = (o, now) => handle(req(o), now ? { ...O, now } : O);
const T = 1_800_000_000_000;

console.log('auth');
await t('signed out refused', async () => {
  assert.equal((await call({})).status, 401);
  assert.equal((await call({ method: 'POST', body: { changes: {} } })).status, 401);
});
await t('without viewFinancials: read and write refused, nothing stored', async () => {
  assert.equal((await call({ cookie: ann })).status, 403);
  assert.equal((await call({ method: 'POST', cookie: ann, body: { changes: { 7001: { invStatus: { v: 'sent', at: T } } } } })).status, 403);
  assert.equal(gh.calls.put, 0);
});
await t('CSRF: foreign or missing Origin refused', async () => {
  assert.equal((await call({ method: 'POST', cookie: fin, origin: 'https://evil.test', body: { changes: { 7001: { invStatus: { v: 'sent', at: T } } } } })).status, 403);
  assert.equal((await call({ method: 'POST', cookie: fin, origin: '', body: { changes: { 7001: { invStatus: { v: 'sent', at: T } } } } })).status, 403);
  assert.equal((await call({ method: 'DELETE', cookie: fin })).status, 405);
});

console.log('validation');
await t('unknown keys, bad ids and bad shapes refused', async () => {
  const post = (changes) => call({ method: 'POST', cookie: fin, body: { changes } }, T);
  assert.equal((await post({ 7001: { labels: { v: ['x'], at: T } } })).status, 400);
  assert.equal((await post({ 7001: { __proto__x: { v: 1, at: T } } })).status, 400);
  assert.equal((await post({ '../x': { invStatus: { v: 'sent', at: T } } })).status, 400);
  assert.equal((await post({ 7001: { invStatus: { v: 'sent' } } })).status, 400);
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ 7001: { invLines: { v: 'x'.repeat(J.MAX_VALUE_BYTES + 10), at: T } } })).status, 413);
  assert.equal(gh.calls.put, 0);
});

console.log('save + read');
await t('a save is stored encrypted and another money person reads it', async () => {
  const r = await call({ method: 'POST', cookie: fin, body: { changes: { 7001: { invStatus: { v: 'sent', at: T }, invXero: { v: { 1001: { at: '2026-12-08' } }, at: T } } } } }, T);
  assert.equal(r.status, 200); assert.equal((await r.json()).changed, 2);
  const raw = gh.files.get(J.JOBEDITS_PATH).body;
  assert.ok(!Buffer.from(raw).toString('latin1').includes('invStatus'));
  const j = await (await call({ cookie: fay }, T + 5)).json();
  assert.equal(j.jobs['7001'].invStatus.v, 'sent'); assert.equal(j.jobs['7001'].invStatus.by, 'Fin');
  assert.equal(j.now, T + 5);
  assert.ok(!JSON.stringify(j).includes('@'));
});
await t('newer wins per key; older and equal are ignored', async () => {
  let r = await call({ method: 'POST', cookie: fay, body: { changes: { 7001: { invStatus: { v: 'draft', at: T - 10 } } } } }, T + 20);
  assert.equal((await r.json()).changed, 0);
  r = await call({ method: 'POST', cookie: fay, body: { changes: { 7001: { invStatus: { v: 'paid', at: T + 10 }, invTotal: { v: 500, at: T + 10 } } } } }, T + 20);
  assert.equal((await r.json()).changed, 2);
  const j = await (await call({ cookie: fin }, T + 30)).json();
  assert.equal(j.jobs['7001'].invStatus.v, 'paid'); assert.equal(j.jobs['7001'].invStatus.by, 'Fay');
  assert.equal(j.jobs['7001'].invXero.by, 'Fin');
});
await t('since= returns only what changed after it; null clears travel', async () => {
  await call({ method: 'POST', cookie: fin, body: { changes: { 7002: { invLines: { v: null, at: T + 40 } } } } }, T + 40);
  const j = await (await call({ cookie: fay, query: '?since=' + (T + 20) }, T + 50)).json();
  assert.deepEqual(Object.keys(j.jobs), ['7002']); assert.equal(j.jobs['7002'].invLines.v, null);
});
await t('a timestamp far in the future is clamped to now', async () => {
  await call({ method: 'POST', cookie: fin, body: { changes: { 7003: { invStatus: { v: 'sent', at: T + 9e9 } } } } }, T + 60);
  const j = await (await call({ cookie: fay }, T + 70)).json();
  assert.ok(j.jobs['7003'].invStatus.at <= T + 60 + 60_000);
});
await t('a write conflict is retried and both changes land', async () => {
  const before = gh.calls.put;
  await Promise.all([
    call({ method: 'POST', cookie: fin, body: { changes: { 7004: { invStatus: { v: 'sent', at: T + 80 } } } } }, T + 80),
    call({ method: 'POST', cookie: fay, body: { changes: { 7005: { invStatus: { v: 'sent', at: T + 80 } } } } }, T + 80),
  ]);
  const j = await (await call({ cookie: fin }, T + 90)).json();
  assert.equal(j.jobs['7004'].invStatus.v, 'sent'); assert.equal(j.jobs['7005'].invStatus.v, 'sent');
  assert.ok(gh.calls.put >= before + 2);
});
await t('mergeChanges leaves untouched jobs and keys alone', async () => {
  const base = { a: { invStatus: { v: 'sent', at: 5, by: 'X' } }, b: { invTotal: { v: 1, at: 5, by: 'X' } } };
  const { jobs, changed } = J.mergeChanges(base, { a: { invTotal: { v: 9, at: 6 } } }, 'Y');
  assert.equal(changed, 1); assert.equal(jobs.a.invStatus.by, 'X'); assert.equal(jobs.a.invTotal.v, 9); assert.deepEqual(jobs.b, base.b);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
