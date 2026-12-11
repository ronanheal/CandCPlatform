// Tests for the pure helpers of index.html's fb25c-script (typing that learns from logged time):
// company matching for "Describe a filter", burn-rate forecast, item-name normalising, job scoring.
// Run: node scripts/test_fb25c.mjs   (made-up names only)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
const a = html.indexOf('/*fb25c-pure-start*/'), b = html.indexOf('/*fb25c-pure-end*/');
assert.ok(a > 0 && b > a, 'pure block markers found');
const P = new Function(html.slice(a, b) + ';return FB25C_PURE;')();

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + String(e && e.message || e)); }
}

const COS = ['Testbed Foods NZ', 'Testbed Group Ltd', 'Testbed Group Ltd 77', 'Testbed Trust Inc', 'Hypothetical Council NZ', 'Hypothetical Council Co', 'Mock Logistics Co', 'Acme'];
const STOP = new Set(['for', 'the', 'jobs']);
t('company: two words in a row pick the one client', () => assert.equal(P.matchCompany(COS, ' in play for testbed foods due this month ', STOP).name, 'Testbed Foods NZ'));
t('company: a shared first word alone stays a search', () => assert.equal(P.matchCompany(COS, ' in play for testbed ', STOP), false));
t('company: equal matches that differ only by Ltd/NZ/number stay a search', () => assert.equal(P.matchCompany(COS, ' hypothetical council ', STOP), false));
t('company: "Testbed Group" picks neither of two "Testbed Group Ltd"s', () => assert.equal(P.matchCompany(COS, ' testbed group over budget ', STOP), false));
t('company: an exact one-word name', () => assert.equal(P.matchCompany(COS, ' acme uninvoiced ', STOP).name, 'Acme'));
t('company: phrase returned for removing from the text', () => assert.equal(P.matchCompany(COS, ' mock logistics overdue ', STOP).phrase, 'mock logistics'));
t('company: possessive', () => assert.equal(P.matchCompany(COS, " acme's jobs ", STOP).name, 'Acme'));

const D = 864e5, today = new Date(2026, 11, 11).getTime();
t('forecast: runs out on pace', () => { const f = P.forecast({ plannedMins: 100 * 60, loggedMins: 80 * 60, recentMins: 40 * 60, weeks: 4, today }); assert.equal(f.state, 'runout'); assert.equal(f.paceH, 10); assert.equal(f.days, 14); assert.equal(f.date, today + 14 * D); });
t('forecast: before the due date', () => { const f = P.forecast({ plannedMins: 6000, loggedMins: 4800, recentMins: 2400, weeks: 4, today, due: today + 30 * D }); assert.equal(f.beforeDue, true); });
t('forecast: already over', () => { const f = P.forecast({ plannedMins: 600, loggedMins: 900, recentMins: 120, weeks: 4, today }); assert.equal(f.state, 'over'); assert.equal(f.overH, 5); });
t('forecast: nothing logged lately is idle', () => assert.equal(P.forecast({ plannedMins: 600, loggedMins: 60, recentMins: 0, weeks: 4, today }).state, 'idle'));
t('forecast: no plan, no forecast', () => assert.equal(P.forecast({ plannedMins: 0, loggedMins: 60, recentMins: 60, today }), null));

t('normItem: plural, numbers and case are one kind', () => { assert.equal(P.normItem('Animations 2'), P.normItem('animation')); assert.equal(P.normItem('Design & Artwork'), 'design artwork'); });
t('median and 15-minute rounding', () => { assert.equal(P.median([3, 1, 2]), 2); assert.equal(P.median([1, 2, 3, 4]), 2.5); assert.equal(P.q15(68), 75); assert.equal(P.q15(3), 15); });

// Job scoring: words in the job's own name beat client words
const mk = (id, name, co) => ({ j: { id, name, company: co }, nt: new Set(P.tok(name)), ct: new Set(P.tok(co)) });
const list = [mk('4476', 'Video edit 2026', 'Hypothetical Council'), mk('2154', 'Brand refresh 2023 – Refresh', 'Hypothetical Council'), mk('4302', 'Brand refresh 2026', 'Mock Logistics'), mk('4041', 'Event collateral 2026', 'Hypothetical Council')];
const df = new Map(); list.forEach(x => new Set([...x.nt, ...x.ct]).forEach(w => df.set(w, (df.get(w) || 0) + 1)));
const toks = new Map(P.tok('amends on brand refresh hypothetical council').map((w, i) => [w, i]));
t('scoreJobs: name + client beats client only', () => assert.equal(P.scoreJobs(list, df, list.length, toks, new Map())[0].j.id, '2154'));
t('scoreJobs: what this person logged breaks a tie', () => { const tk = new Map([['hypothetical', 0], ['council', 1]]); assert.equal(P.scoreJobs(list, df, list.length, tk, new Map([['4041', 1]]))[0].j.id, '4041'); });

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
