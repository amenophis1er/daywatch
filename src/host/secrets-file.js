// Secrets where there is no Keychain (Linux), or where DAYWATCH_SECRETS=file asks for it: one file of the person's
// own, ~/.daywatch/secrets.json, readable by them alone (mode 600; its folder made theirs alone as it is written), as
// an SSH key is. What config.js's keychain* functions keep on the Mac (the mail passwords, the cache's key, the
// sign-in tokens, a sign-in app's secret) is kept here, under the same service and account names. One change at a
// time across processes (src/file-lock.js); each write whole, made beside it then moved over it.
//
// A server with nobody at it has nothing to unlock a keyring with: this is the trust of the machine's own disk and
// account. Encrypting the disk (or the home folder) is what keeps it from someone who takes the disk away.

import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../file-lock.js';
import { writeWhole } from '../write-whole.js';

export const secretsPath = (home) => path.join(home, 'secrets.json');
const key = (service, account) => `${service}\u0000${account}`;

const ownUid = typeof process.getuid === 'function' ? process.getuid() : null;

/**
 * The secrets as kept: { doc, stat } (stat: the file as read, to tell a change since), or an empty store when there is
 * none. Refused, never taken as "none": a file that is not a plain file of the person's own (a link, another owner),
 * one others can read, one that does not hold secrets as they are kept.
 */
function load(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return { doc: { secrets: {} }, stat: null }; throw e; }
  if (!st.isFile()) throw new Error(`${file} is not a plain file (a link?): it is not read`);
  if (ownUid !== null && st.uid !== ownUid) throw new Error(`${file} is not this user's: it is not read`);
  if ((st.mode & 0o077) !== 0) throw new Error(`${file} can be read by others (mode ${(st.mode & 0o777).toString(8)}): run chmod 600 ${file}`);
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error(`${file} is not readable as the secrets it should hold: it is left as it is`); }
  const ok = doc && typeof doc === 'object' && !Array.isArray(doc) && doc.secrets && typeof doc.secrets === 'object' && !Array.isArray(doc.secrets) && Object.values(doc.secrets).every((v) => typeof v === 'string');
  if (!ok) throw new Error(`${file} does not hold secrets as they are kept: it is left as it is`);
  return { doc, stat: st };
}

/** Written whole: made beside it (new, this user's alone), flushed, moved over it; its folder kept this user's alone. */
function save(file, doc) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { const d = fs.statSync(dir); if (ownUid === null || d.uid === ownUid) fs.chmodSync(dir, 0o700); } catch { /* left as it is */ }
  writeWhole(file, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 }); // (src/write-whole.js)
}

/**
 * One change, read and written under the lock; and, as the lock of a process held up long enough can be taken by
 * another, written only over the file as it was read (else read again and made again): no update of another lost.
 */
function change(file, fn) {
  for (let tries = 0; tries < 5; tries++) {
    const done = withFileLock(file, () => {
      const { doc, stat } = load(file);
      const out = fn(doc);
      if (out === NOTHING) return { out: false };
      let now = null;
      try { now = fs.lstatSync(file); } catch { now = null; }
      const same = !stat ? !now : !!now && now.ino === stat.ino && now.mtimeMs === stat.mtimeMs && now.size === stat.size;
      if (!same) return null; // (changed meanwhile, by a writer that took the lock: done again)
      save(file, doc);
      return { out };
    });
    if (done) return done.out;
  }
  throw new Error('the secrets file kept changing as it was written: try again');
}
const NOTHING = Symbol('nothing to write');

/** null when there is none; a file that cannot be read throws (it is not "none"). */
export function read(home, service, account) {
  const v = load(secretsPath(home)).doc.secrets[key(service, account)];
  return typeof v === 'string' ? v : null;
}
export function write(home, service, account, secret) {
  change(secretsPath(home), (doc) => { doc.secrets[key(service, account)] = String(secret); return true; });
}
/** Gone, or false when there was none. */
export function remove(home, service, account) {
  return change(secretsPath(home), (doc) => {
    if (!Object.hasOwn(doc.secrets, key(service, account))) return NOTHING;
    delete doc.secrets[key(service, account)];
    return true;
  });
}
/** Every secret's [service, account] (never its value). */
export function list(home) {
  return Object.keys(load(secretsPath(home)).doc.secrets).map((k) => { const at = k.indexOf('\u0000'); return [k.slice(0, at), k.slice(at + 1)]; });
}
