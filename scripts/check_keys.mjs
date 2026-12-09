// Checks whether keys you already have are Rosella's DATA_KEY or STORE_KEY, without
// printing them. Copy your note (the whole note is fine), then run from the repo:
//   pbpaste | node scripts/check_keys.mjs
// It picks out every 64-character hex string, tries each one on an encrypted file from each
// branch, and says which (if any) it opens. AES-GCM checks a tag, so a wrong key can never
// pass by chance. Nothing is decrypted to the screen or written anywhere.
import { execFileSync } from 'node:child_process';
import { decrypt } from '../lib/crypt.js';

const text = await new Promise((res) => { let s = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => res(s)); });
// Keys are normally 64 hex characters, but a note may hold them split over lines, or as base64.
const cands = new Map(); // hex -> how it was found
const add = (hex, how) => { if (/^[0-9a-f]{64}$/.test(hex) && !cands.has(hex)) cands.set(hex, how); };
for (const m of text.match(/(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/g) || []) add(m.toLowerCase(), 'hex');
add(text.replace(/[^0-9a-fA-F]/g, '').toLowerCase(), 'hex, joined across lines');
{ // a key broken over lines or spaces: join neighbouring pieces that add up to 64
  const parts = text.split(/[^0-9a-fA-F]+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) { let h = ''; for (let j = i; j < parts.length && h.length < 64; j++) { h += parts[j]; if (j > i && h.length === 64) add(h.toLowerCase(), 'hex, joined across lines'); } }
}
for (const t of text.match(/[A-Za-z0-9+/_-]{40,}={0,2}/g) || []) {
  try { const b = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); if (b.length === 32) add(b.toString('hex'), 'base64'); } catch {}
}
const keys = [...cands.keys()];
if (!keys.length) {
  // Say what the clipboard looks like, without showing any of it
  const toks = (text.match(/[A-Za-z0-9+/=_-]{16,}/g) || []);
  console.log(`No key-shaped text found. The clipboard has ${text.length} characters${text.length ? '' : ' (it is empty: copy the note first)'}.`);
  if (toks.length) console.log('Long strings in it: ' + toks.map((t) => `${t.length} chars (${/^[0-9a-fA-F]+$/.test(t) ? 'hex' : /^[A-Za-z0-9+/=]+$/.test(t) ? 'letters/numbers' : 'mixed'})`).join(', '));
  console.log('A Rosella key is 64 characters of 0-9 and a-f. If yours are shorter or a different shape, they are probably for something else.');
  process.exit(0);
}

const git = (...a) => execFileSync('git', a, { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
try { git('fetch', '-q', 'origin', 'streamtime-data', 'app-state'); } catch { /* use what is already fetched */ }
const file = (ref, path) => { try { return git('show', `${ref}:${path}`); } catch { return null; } };
const targets = [
  ['DATA_KEY', 'synced Streamtime data', file('origin/streamtime-data', 'companies.json.enc')],
  ['STORE_KEY', 'accounts, boards, check-ins', file('origin/app-state', 'auth/access.json.enc')],
];
for (const [name, , buf] of targets) if (!buf) console.log(`Could not read the test file for ${name}; that check is skipped.`);

// The state branch stores "CCB64:" + base64 (lib/ghstore.js); older files may be raw CCE1.
const bytesOf = (b) => (b && b.subarray(0, 6).toString('latin1') === 'CCB64:' ? Buffer.from(b.subarray(6).toString('ascii').trim(), 'base64') : b);
const opens = (buf, hex) => { try { decrypt(bytesOf(buf), Buffer.from(hex, 'hex')); return true; } catch { return false; } };
const found = new Set();
keys.forEach((hex, i) => {
  const hits = targets.filter(([, , buf]) => buf && opens(buf, hex)).map(([name, what]) => { found.add(name); return `${name} (${what})`; });
  console.log(`Key ${i + 1} of ${keys.length} (${cands.get(hex)}), ending …${hex.slice(-4)}: ${hits.length ? 'MATCHES ' + hits.join(' and ') : 'no match'}`);
});
console.log('');
for (const [name, what, buf] of targets) if (buf) console.log(`${name} (${what}): ${found.has(name) ? 'you have it' : 'not in what you pasted'}`);
