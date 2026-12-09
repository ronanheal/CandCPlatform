// Key change (docs/SETUP-AUTH.md, "Changing the keys"): reading with either key, writing with the
// NEXT key, moving the state store over (lib/rekey.js, api/rekey.js), and synced data read
// through the GitHub API with ETag revalidation (private repo). No network; made-up data.
// Run: node scripts/test_rekey.mjs

import assert from 'node:assert/strict';
import * as C from '../lib/crypt.js';
import * as S from '../lib/store.js';
import * as B from '../lib/boards.js';
import { rekeyStore } from '../lib/rekey.js';
import { handle as rekeyHandle } from '../api/rekey.js';
import { isPublicPath } from '../lib/auth.js';
import { mockGitHub } from './mock_github.mjs';
import * as ZLIB from 'node:zlib';

const OLD = 'a1'.repeat(32), NEW = 'c3'.repeat(32), OTHER = 'e5'.repeat(32);
const K = (h) => Buffer.from(h, 'hex');
const base = { SESSION_SECRET: 'x'.repeat(64), ADMIN_EMAILS: 'owner@cc.test' };
let passed = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e).toString().split('\n').slice(0, 4).join('\n       ')); }
}
const opens = (buf, hex) => { try { C.decrypt(buf, K(hex)); return true; } catch { return false; } };
const users = [{ email: 'owner@cc.test', name: 'Owner', pw: 'scrypt$x$ownerownerowner', admin: true }];

function seeded(storeHex) {
  const gh = mockGitHub();
  gh.files.set('auth/access.json.enc', { body: C.encryptJson({ users, requests: [] }, K(storeHex)), sha: '"a0"' });
  gh.files.set('boards/b1.json.enc', { body: C.encryptJson({ id: 'b1', name: 'One', columns: [] }, K(storeHex)), sha: '"b1"' });
  gh.files.set('boards/index.json', { body: Buffer.from('["b1"]'), sha: '"i"' });
  gh.files.set('happiness/2026.json.enc', { body: C.encryptJson({ responses: [] }, K(storeHex)), sha: '"h"' });
  gh.files.set('jobedits/invoices.json.enc', { body: C.encryptJson({ jobs: {} }, K(storeHex)), sha: '"j"' });
  return gh;
}

await t('keys: STORE_KEY_NEXT is the write key, reads accept both; unset NEXT keeps today\'s behaviour', () => {
  assert.deepEqual(C.storeKey({ STORE_KEY: OLD }), K(OLD));
  assert.deepEqual(C.storeKey({ STORE_KEY: OLD, STORE_KEY_NEXT: NEW }), K(NEW));
  assert.deepEqual(C.storeKeys({ STORE_KEY: OLD, STORE_KEY_NEXT: NEW }), [K(NEW), K(OLD)]);
  assert.deepEqual(C.storeKeys({ DATA_KEY: OLD, STORE_KEY_NEXT: NEW }), [K(NEW), K(OLD)], 'old store on the DATA_KEY fallback');
  assert.deepEqual(C.dataKeys({ DATA_KEY: OLD, DATA_KEY_NEXT: NEW }), [K(NEW), K(OLD)]);
  assert.deepEqual(C.dataKeys({ DATA_KEY: OLD }), [K(OLD)]);
  assert.throws(() => C.storeKey({ STORE_KEY: OLD, STORE_KEY_NEXT: 'short' }), /STORE_KEY_NEXT/);
});

await t('during the change the site reads old-key files and writes new ones with the new key', async () => {
  const gh = seeded(OLD);
  const env = { ...base, STORE_KEY: OLD, STORE_KEY_NEXT: NEW };
  S._resetCaches({ gh });
  const a = await S.getAccess({ env, gh });
  assert.equal(a.users[0].email, 'owner@cc.test');
  await S.mutateAccess((d) => { d.requests.push({ email: 'new@cc.test', name: 'New', at: 1 }); return d; }, 'x', { env, gh });
  assert.ok(opens(gh.files.get('auth/access.json.enc').body, NEW), 'written with the new key');
  assert.ok(!opens(gh.files.get('auth/access.json.enc').body, OLD));
  const b = await B.readBoard('b1', { env, gh });
  assert.ok(b && b.id === 'b1', 'an old-key board still reads');
});

await t('rekey: dry run writes nothing; the real run moves every file and keeps the content', async () => {
  const gh = seeded(OLD);
  const env = { ...base, STORE_KEY: OLD, STORE_KEY_NEXT: NEW };
  const before = Object.fromEntries([...gh.files].filter(([p]) => p.endsWith('.enc')).map(([p, f]) => [p, C.decryptJson(f.body, K(OLD))]));
  const dry = await rekeyStore({ env, gh, dryRun: true });
  assert.equal(dry.wouldMove, 4); assert.equal(dry.moved, 0);
  assert.ok(opens(gh.files.get('boards/b1.json.enc').body, OLD), 'dry run left it');
  const r = await rekeyStore({ env, gh });
  assert.equal(r.ok, true); assert.equal(r.moved, 4);
  for (const [p, doc] of Object.entries(before)) {
    const body = gh.files.get(p).body;
    assert.ok(opens(body, NEW) && !opens(body, OLD), p + ' on the new key only');
    assert.deepEqual(C.decryptJson(body, K(NEW)), doc, p + ' content unchanged');
  }
  assert.equal(gh.files.get('boards/index.json').body.toString(), '["b1"]', 'plain index untouched');
  const again = await rekeyStore({ env, gh });
  assert.equal(again.already, 4); assert.equal(again.moved, 0);
  // after the swap: only the new key, no NEXT
  S._resetCaches({ gh });
  const after = { ...base, STORE_KEY: NEW };
  assert.equal((await S.getAccess({ env: after, gh, fresh: true })).users.length, 1);
  assert.equal((await B.readBoard('b1', { env: after, gh })).id, 'b1');
});

await t('rekey: a file no key opens is reported, not touched, and the run is not ok', async () => {
  const gh = seeded(OLD);
  gh.files.set('boards/b2.json.enc', { body: C.encryptJson({ id: 'b2' }, K(OTHER)), sha: '"b2"' });
  const orig = gh.files.get('boards/b2.json.enc').body;
  const r = await rekeyStore({ env: { ...base, STORE_KEY: OLD, STORE_KEY_NEXT: NEW }, gh });
  assert.equal(r.ok, false); assert.equal(r.unreadable, 1);
  assert.ok(gh.files.get('boards/b2.json.enc').body.equals(orig));
});

await t('rekey: refuses without STORE_KEY_NEXT', async () => {
  await assert.rejects(rekeyStore({ env: { ...base, STORE_KEY: OLD }, gh: seeded(OLD) }), /STORE_KEY_NEXT/);
});

await t('/api/rekey: 404 unless REKEY_TOKEN is set, 403 on a wrong token, runs with the right one', async () => {
  const gh = seeded(OLD);
  const TOK = 'f0'.repeat(24);
  const r = (env, tok, body = {}) => rekeyHandle(new Request('https://cc.example.test/api/rekey', { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { 'x-rekey-token': tok } : {}) }, body: JSON.stringify(body) }), { env, gh });
  const env = { ...base, STORE_KEY: OLD, STORE_KEY_NEXT: NEW };
  assert.equal((await r(env, TOK)).status, 404);
  assert.equal((await r({ ...env, REKEY_TOKEN: 'abc' }, 'abc')).status, 404, 'a short token never enables it');
  assert.equal((await r({ ...env, REKEY_TOKEN: TOK }, 'f0'.repeat(23) + 'f1')).status, 403);
  assert.equal((await r({ ...env, REKEY_TOKEN: TOK }, null)).status, 403);
  const dry = await r({ ...env, REKEY_TOKEN: TOK }, TOK, { dryRun: true });
  assert.equal(dry.status, 200); assert.equal((await dry.json()).wouldMove, 4);
  const real = await r({ ...env, REKEY_TOKEN: TOK }, TOK);
  assert.equal((await real.json()).moved, 4);
  assert.ok(isPublicPath('/api/rekey') && !isPublicPath('/api/rekey/'));
});

// ── synced data through the GitHub API (private repo) ──
function apiData(files) {
  const calls = [];
  const etags = new Map();
  const f = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    assert.equal(u.origin, 'https://api.github.com');
    assert.match(init.headers.authorization, /^Bearer tok/);
    assert.equal(init.headers.accept, 'application/vnd.github.raw');
    const name = decodeURIComponent(u.pathname.split('/contents/')[1]);
    assert.equal(u.searchParams.get('ref'), 'streamtime-data');
    if (!files.has(name)) return new Response('{"message":"Not Found"}', { status: 404 });
    const body = files.get(name);
    const tag = '"' + body.length + ':' + body.subarray(-4).toString('hex') + '"';
    if (init.headers['if-none-match'] === tag) return new Response(null, { status: 304 });
    return new Response(body, { status: 200, headers: { etag: tag } });
  };
  return { f, calls };
}

await t('data via the GitHub API: token, raw media type, ETag 304 reuses the cached file', async () => {
  const gz = (o) => await_gzip(o);
  const files = new Map([['jobs.json.enc', C.encrypt(gz({ jobs: [1] }), K(OLD))], ['platform_config.json', Buffer.from('{"x":1}')]]);
  const { f, calls } = apiData(files);
  const env = { ...base, DATA_KEY: OLD, GITHUB_STATE_TOKEN: 'tok123' };
  S._resetCaches();
  const a = await S.fetchDataFile('jobs.json', { env, fetchImpl: f });
  assert.ok(a.gz);
  const pc = await S.fetchDataFile('platform_config.json', { env, fetchImpl: f });
  assert.equal(pc.plain.toString(), '{"x":1}');
  assert.equal(calls.length, 3, '.enc for jobs; .enc then plain for config');
  await t2(); // past the 60 s cache: revalidate
  async function t2() {
    const realNow = Date.now; Date.now = () => realNow() + 61_000;
    try {
      const b = await S.fetchDataFile('jobs.json', { env, fetchImpl: f });
      assert.equal(b, a, '304 → the same cached value');
    } finally { Date.now = realNow; }
  }
  assert.equal(calls.length, 4);
});

await t('data via the API during a key change: old-key and new-key files both read', async () => {
  const files = new Map([['a.json.enc', C.encrypt(await_gzip({ a: 1 }), K(OLD))], ['b.json.enc', C.encrypt(await_gzip({ b: 2 }), K(NEW))]]);
  const { f } = apiData(files);
  S._resetCaches();
  const env = { ...base, DATA_KEY: OLD, DATA_KEY_NEXT: NEW, GITHUB_STATE_TOKEN: 'tok123' };
  assert.ok((await S.fetchDataFile('a.json', { env, fetchImpl: f })).gz);
  assert.ok((await S.fetchDataFile('b.json', { env, fetchImpl: f })).gz);
  S._resetCaches();
  await assert.rejects(S.fetchDataFile('b.json', { env: { ...env, DATA_KEY_NEXT: '' }, fetchImpl: f }), /decrypt/);
});

await t('data: DATA_BASE_URL (tests) or no token keeps the raw URL path', async () => {
  const seen = [];
  const f = async (url) => { seen.push(url); return new Response('nope', { status: 404 }); };
  S._resetCaches();
  await assert.rejects(S.fetchDataFile('jobs.json', { env: { ...base, DATA_KEY: OLD, DATA_BASE_URL: 'https://raw.test/d', GITHUB_STATE_TOKEN: 'tok' }, fetchImpl: f }), /Not found/);
  assert.ok(seen.every((u) => u.startsWith('https://raw.test/d/')));
});

function await_gzip(o) { return (awaitZlib()).gzipSync(Buffer.from(JSON.stringify(o))); }
function awaitZlib() { return ZLIB; }
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
