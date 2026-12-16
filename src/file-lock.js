// One change at a time to a file that several processes read and write whole (config.json, state.json, the secrets
// file, a Microsoft account's tokens): each reads what is there and writes it back, so two at once would undo one
// another. A file made beside it is the lock: linked into place whole, so it either is made or is not, whoever else
// tries, and it says whose it is (the process, its computer, a token of its own).
//
// A lock is taken from its owner only when that owner is gone (its process is no longer alive, on this computer), or
// when it is far older than anything done under a lock takes (a Keychain prompt waits 30 s): an owner held up, alive,
// keeps it. And a lock is released only by its owner.
//
// Taking over a stale lock: the waiter that saw it stale takes a second lock, <lock>.takeover, made the same exclusive
// way; holding it, reads the lock again and removes it only if it is still the very one judged stale (same owner,
// same token); then lets the takeover lock go and makes the lock as anyone does. No lock is removed but by its owner
// or by the one holder of the takeover lock, after checking it under it. The takeover lock is held for a few file
// operations only; one left by a holder that died is removed by the same rule (gone, or older than a minute).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Older than this, a lock is taken whoever holds it: nothing done under one takes so long. */
export const MAX_AGE_MS = 10 * 60e3;
const TAKEOVER_MAX_AGE_MS = 60e3;
const WAIT_MS = 45_000;
const HOST = os.hostname();
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/** Whose a lock is, from its text: { pid, host, token }; one of the older shape (a pid alone) is this computer's. */
function ownerOf(text) {
  if (/^\d+$/.test(String(text).trim())) return { pid: Number(String(text).trim()), host: HOST };
  try { const o = JSON.parse(text); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

/** Whether a process of this computer is still alive (one that cannot be signalled, another user's, is). */
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Whether the lock file, read as `text`, may be taken from its owner: gone, or older than `maxAge`. */
function stale(file, text, maxAge) {
  let age = 0;
  try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { return false; }
  if (age > maxAge) return true;
  const owner = ownerOf(text);
  return owner.host === HOST && Number.isInteger(owner.pid) && owner.pid > 0 && !alive(owner.pid);
}

/** Make `file` holding `text`, only if there is none: written beside it, then linked into place (never half written). */
function create(file, text) {
  const tmp = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try { fs.linkSync(tmp, file); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { fs.rmSync(tmp, { force: true }); }
}

/** Remove `file` only while it still reads `text` (its owner's, or the stale one checked). */
function removeIf(file, text) {
  if (readText(file) === text) try { fs.unlinkSync(file); } catch { /* gone already */ }
}

const ownText = () => JSON.stringify({ pid: process.pid, host: HOST, token: crypto.randomBytes(12).toString('hex'), at: new Date().toISOString() });

/** The stale lock (read as `seen`) removed under the takeover lock, if it is still that one. → whether it was tried. */
function takeOver(lock, seen) {
  const mutex = `${lock}.takeover`;
  const mine = ownText();
  if (!create(mutex, mine)) {
    // another waiter is taking it over (a few file operations), or died doing so: its takeover lock goes by the same rule
    const held = readText(mutex);
    if (held !== null && stale(mutex, held, TAKEOVER_MAX_AGE_MS)) removeIf(mutex, held);
    return false;
  }
  try { removeIf(lock, seen); } finally { removeIf(mutex, mine); }
  return true;
}

/**
 * Take `lock` (a file's path) → the function that releases it. Waits up to `waitMs` while another holds it, then
 * throws `busy`.
 */
export function acquireLock(lock, { waitMs = WAIT_MS, busy = 'that file is being changed by another daywatch: try again' } = {}) {
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const mine = ownText();
  const until = Date.now() + waitMs;
  for (;;) {
    if (create(lock, mine)) return () => removeIf(lock, mine);
    const seen = readText(lock);
    if (seen === null) continue; // gone meanwhile: try again at once
    if (stale(lock, seen, MAX_AGE_MS)) { if (!takeOver(lock, seen)) pause(1 + Math.floor(Math.random() * 4)); continue; }
    if (Date.now() > until) throw new Error(busy);
    pause(2 + Math.floor(Math.random() * 10));
  }
}

/** Run `change` (synchronous: read, modify, write) while holding `<file>.lock`. Returns what it returns. */
export function withFileLock(file, change, opts) {
  const release = acquireLock(`${file}.lock`, opts);
  try { return change(); } finally { release(); }
}
