// Moving the state store to a new key (docs/SETUP-AUTH.md, "Changing the keys").
//
// With STORE_KEY_NEXT set, every *.json.enc file on the state branch (accounts, boards, check-ins,
// shared invoices) is opened with whichever old key it was written with and written back with
// STORE_KEY_NEXT. Content is unchanged byte for byte (the same gzip bytes are re-encrypted), and
// each new file is checked to open with the new key before it is written. A file already on the
// new key is left alone, so running it twice is harmless. Nothing is ever deleted.
//
// dryRun: report what would change without writing.
// → {ok, files:[{path, result:'moved'|'already'|'unreadable'|'conflict'}], moved, already, unreadable}

import { storeKey, storeKeys, decrypt, decryptAny, encrypt } from './crypt.js';
import { ghStore, isConflict } from './ghstore.js';

const DIRS = ['boards', 'happiness', 'jobedits'];
export const ROOT_FILES = ['auth/access.json.enc'];

export async function listStoreFiles(opts = {}) {
  const s = ghStore(opts);
  const out = [...ROOT_FILES];
  for (const d of DIRS) for (const f of await s.list(d)) if (/\.json\.enc$/.test(f.name)) out.push(f.path);
  return out;
}

export async function rekeyStore(opts = {}) {
  const env = opts.env || process.env;
  if (!env.STORE_KEY_NEXT) { const e = new Error('STORE_KEY_NEXT is not set'); e.status = 409; e.expose = true; throw e; }
  const next = storeKey(env); // STORE_KEY_NEXT
  const old = storeKeys(env).slice(1);
  const s = ghStore(opts);
  const files = [];
  for (const path of await listStoreFiles(opts)) {
    let result = 'conflict';
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = await s.get(path, { fresh: true });
      if (!cur) { result = 'missing'; break; }
      try { decrypt(cur.bytes, next); result = 'already'; break; } catch (e) { /* not on the new key yet */ }
      let plain;
      try { plain = decryptAny(cur.bytes, old); } catch (e) { result = 'unreadable'; break; }
      const body = encrypt(plain, next);
      if (!decrypt(body, next).equals(plain)) { result = 'unreadable'; break; } // never write what we can't read back
      if (opts.dryRun) { result = 'would move'; break; }
      try {
        await s.put(path, body, { sha: cur.sha, message: `state: move ${path} to the new key` });
        result = 'moved';
        break;
      } catch (e) {
        if (!isConflict(e)) throw e;
        result = 'conflict'; // someone saved it meanwhile: read again and retry
      }
    }
    files.push({ path, result });
  }
  const n = (r) => files.filter((f) => f.result === r).length;
  return { ok: !files.some((f) => f.result === 'unreadable' || f.result === 'conflict'), files, moved: n('moved'), wouldMove: n('would move'), already: n('already'), unreadable: n('unreadable') };
}
