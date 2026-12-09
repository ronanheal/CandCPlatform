// Proves a pair of keys opens EVERY encrypted file Rosella has, without printing a key or any data:
//   origin/streamtime-data  *.json.enc  → DATA_KEY  (synced Streamtime data)
//   origin/app-state        **.json.enc → STORE_KEY (accounts, boards, check-ins, shared invoices)
//
// Keys come from the environment (DATA_KEY, STORE_KEY) or, when unset, from the macOS Keychain
// items "Rosella DATA_KEY" / "Rosella STORE_KEY" (docs/SETUP-AUTH.md, "Changing the keys").
// Run from the repo:  node scripts/verify_keys.mjs        Exit code 0 only when every file opens.
import { execFileSync } from 'node:child_process';
import { decrypt } from '../lib/crypt.js';

const git = (...a) => execFileSync('git', a, { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 << 20 });
const fromKeychain = (name) => { try { return execFileSync('security', ['find-generic-password', '-s', `Rosella ${name}`, '-w'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return ''; } };
const keyOf = (name) => {
  const hex = process.env[name] || fromKeychain(name);
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) { console.log(`${name}: not found (set it in the environment or the Keychain item "Rosella ${name}")`); return null; }
  return Buffer.from(hex, 'hex');
};
// The state branch stores "CCB64:" + base64 (lib/ghstore.js); older files may be raw CCE1.
const bytesOf = (b) => (b.subarray(0, 6).toString('latin1') === 'CCB64:' ? Buffer.from(b.subarray(6).toString('ascii').trim(), 'base64') : b);

try { git('fetch', '-q', 'origin', 'streamtime-data', 'app-state'); } catch { console.log('(could not fetch; using what is already fetched)'); }
let bad = 0;
for (const [name, ref, what] of [['DATA_KEY', 'origin/streamtime-data', 'synced Streamtime data'], ['STORE_KEY', 'origin/app-state', 'accounts, boards, check-ins, shared invoices']]) {
  const key = keyOf(name);
  const files = git('ls-tree', '-r', '--name-only', ref).toString().split('\n').filter((f) => f.endsWith('.json.enc'));
  if (!key) { bad += files.length || 1; continue; }
  const failed = files.filter((f) => { try { decrypt(bytesOf(git('show', `${ref}:${f}`)), key); return false; } catch { return true; } });
  bad += failed.length;
  console.log(`${name} (${what}): ${files.length - failed.length} of ${files.length} files open${failed.length ? '. NOT opening: ' + failed.join(', ') : ''}`);
}
console.log(bad ? '\nNOT all files open with these keys.' : '\nEvery encrypted file opens with these keys.');
process.exit(bad ? 1 : 0);
