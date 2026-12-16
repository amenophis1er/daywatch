// What the last listing showed, so that a number names one of its lines: last-list.json for the mail (list, search,
// thread, awaiting, the inbox), last-calendar.json for the agenda. Both in daywatch's home, written whole each time
// (src/write-whole.js: the ids and change keys only), and read only as a whole regular file. A listing's age is its
// file's time of change: a command that changes something or sends refuses a line of a listing older than
// MAX_LISTING_AGE_MS (the lines it showed may be other mail by now); the reading commands take one of any age.
//
// A line is given as a bare number (`daywatch read 1`): the documented form, since an unquoted `#1` starts a comment in
// the shell (bash, and zsh with interactive comments), which drops it and everything after it. `#1` is taken all the
// same when it arrives (quoted). A bare number is never taken for an id: every id daywatch shows is "<account>:<id>"
// (mailcore's splitId), so it holds a colon. A server's id typed without its account (taken as the default account's)
// that is digits alone is read as a line, as it always was: give such an id with its account. 0, a negative number and
// a number that is not whole are refused, as is a `#` followed by anything but one.

import fs from 'node:fs';
import path from 'node:path';
import { HOME_DIR, ensureDirs } from './config.js';
import { writeWhole } from './write-whole.js';

export const LAST_LIST_PATH = path.join(HOME_DIR, 'last-list.json');
export const LAST_CAL_PATH = path.join(HOME_DIR, 'last-calendar.json');

const NUMBER = /^#?\d+$/;
/** What reads like a number but is no line: a sign, a fraction, an exponent. */
const NUMBERISH = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/**
 * The line a token names (N, or #N quoted at a shell), or null when it is not one (an id). One that looks like a line and
 * is none (0, #0, #abc, 1.5, -2) is refused, saying what is.
 */
function lineOf(token) {
  const s = String(token);
  if (NUMBER.test(s)) {
    const n = Number(s.replace('#', ''));
    if (n >= 1 && Number.isSafeInteger(n)) return n;
    throw new Error(`${s.slice(0, 20)} is not a line of a listing: lines are numbered from 1 (daywatch read 1)`);
  }
  if (s.startsWith('#') || NUMBERISH.test(s)) throw new Error(`"${s.slice(0, 40)}" is neither a line of a listing (a whole number from 1: daywatch read 1) nor an id (an id is "<account>:…", as --ids shows it)`);
  return null;
}

/** How old a listing may be for a line of it to change something or send: one hour. */
export const MAX_LISTING_AGE_MS = 60 * 60 * 1000;

function ago(ms) {
  const min = Math.floor(ms / 60e3);
  if (min < 120) return `${min} minutes`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} hours` : `${Math.floor(h / 24)} days`;
}

/** How far in the future a listing's time may be (clocks of the same machine): beyond, it is not fresh. */
const FUTURE_TOLERANCE_MS = 5000;

/**
 * A listing as it was written: opened without following a link, a regular file, parsed whole as an array of entries
 * each with a string id; anything else (half a file, a link, another shape) is no listing. → { entries, mtimeMs } or null.
 */
function readListing(file) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > 16 * 1024 * 1024) return null;
    const entries = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (!Array.isArray(entries) || !entries.every((e) => e && typeof e === 'object' && typeof e.id === 'string')) return null;
    return { entries, mtimeMs: st.mtimeMs };
  } catch { return null; } finally { fs.closeSync(fd); }
}

/**
 * With `fresh`: a listing older than MAX_LISTING_AGE_MS is refused, saying how old it is; so is one whose time is in
 * the future (the clock was moved back since) or cannot be read.
 */
function checkAge(listing, n, fresh, again) {
  if (!fresh) return;
  const age = Date.now() - listing.mtimeMs;
  if (!Number.isFinite(age) || age < -FUTURE_TOLERANCE_MS) {
    throw new Error(`line ${n} is from a listing whose time ${Number.isFinite(age) ? 'is in the future (was the clock changed?)' : 'cannot be read'}: run ${again} again, or give the id`);
  }
  if (age > MAX_LISTING_AGE_MS) {
    throw new Error(`line ${n} is from a listing made ${ago(age)} ago, too old to act on: run ${again} again, or give the id`);
  }
}

/** Written whole (src/write-whole.js): a reader sees the listing before or after, never half of one; a link at the path is replaced, never written through. */
function remember(file, entries) {
  ensureDirs();
  writeWhole(file, JSON.stringify(entries), { mode: 0o600 });
}

/** The entry of line `n` (from 1) of a listing, and the listing; null when there is none. */
function entry(file, n) {
  const listing = readListing(file);
  const hit = listing ? listing.entries[n - 1] : null;
  return hit ? { hit, listing } : null;
}

/** Remember a mail listing: items with { id, changeKey }. */
export function rememberList(items) {
  remember(LAST_LIST_PATH, items.map((i) => ({ id: i.id, changeKey: i.changeKey })));
}

/** Remember an awaiting listing: each thread by its last message. */
export function rememberThreads(threads) {
  remember(LAST_LIST_PATH, threads.map((t) => ({ id: t.lastMessageId, changeKey: t.changeKey })));
}

/** Remember an agenda. */
export function rememberEvents(items) {
  remember(LAST_CAL_PATH, items.map((i) => ({ id: i.id, changeKey: i.changeKey })));
}

/**
 * N (or #N) → the id of that line of the last mail listing; anything else is an id, as it is. `fresh`: for a command
 * that changes something or sends, the listing must be no older than MAX_LISTING_AGE_MS.
 */
export function resolveId(token, { fresh = false } = {}) {
  const n = lineOf(token);
  if (n === null) return token;
  const found = entry(LAST_LIST_PATH, n);
  if (!found) throw new Error(`no line ${n} in the last listing — run daywatch list/search first`);
  checkAge(found.listing, n, fresh, 'daywatch list/search');
  return found.hit.id;
}

/** N (or #N) → the id of that line of the last agenda, or null when the token is not a line (an id). `fresh`: as resolveId. */
export function resolveEventNumber(token, { fresh = false } = {}) {
  const n = lineOf(token);
  if (n === null) return null;
  const found = entry(LAST_CAL_PATH, n);
  if (!found) throw new Error(`no line ${n} in the last calendar listing — run daywatch calendar first`);
  checkAge(found.listing, n, fresh, 'daywatch calendar');
  return found.hit.id;
}
