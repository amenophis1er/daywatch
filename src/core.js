// daywatch's mailcore instance, one per process: the accounts of config.json, passwords from where each account
// says (src/credentials.js), Google tokens and the cache key in the secrets store, the person's own Google app
// (src/sign-in-apps.js), data in ~/.daywatch (or $DAYWATCH_HOME). The mail and calendar protocols, the cache and the
// watcher are mailcore's; what is here is where they get their settings and secrets. The watcher itself, and what it
// sets off, is src/watch.js.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Mailcore, parseWhen, parseDuration, dayStart, normalizeAccount, calendarProvider } from 'mailcore';
import { SIGN_IN_SCOPES, acceptFor } from './google-signin.js';
import { googleApp, noAppError } from './sign-in-apps.js';
import { HOME_DIR, childEnv, loadConfig, updateConfig, getAccount, getCredentials, keychainGet, keychainSet, keychainRead, keychainWrite, stateStore, loadState } from './config.js';
import { runningWatcher } from './events.js';

export { splitId, idParts, isAuthError, prepareBody } from 'mailcore';

function safeConfig() { try { return loadConfig(); } catch { return { accounts: {} }; } }

// --- Google: the person's own app, tokens in the secrets store ----------------

// the entry of an account's Google tokens (service daywatch, as the passwords)
const googleKey = (account) => `google:${account}`;

export function loadGoogleTokens(account) {
  try { return JSON.parse(keychainGet(googleKey(account)) || 'null'); } catch (e) { if (e?.code === 'KEYCHAIN_TIMEOUT') throw e; return null; } // (a read not answered in time is not "not signed in")
}
export function hasGoogleTokens(account) { return !!loadGoogleTokens(account)?.refresh_token; }

// the accounts a sign-in was started for in this process, as they were then (googleIdentity)
const signingIn = new Map();
const lower = (v) => String(v || '').trim().toLowerCase();
/** Which Google calendar an account is: its provider, its address, and its calendar's (where, as whom). */
function googleIdentity(name, acct) {
  const a = normalizeAccount(name, acct);
  return JSON.stringify([a.provider, lower(a.email), calendarProvider(a) || '', lower(a.calendar?.email)]);
}

/**
 * Keep an account's Google tokens: under the config lock, and only while the account is there (one removed meanwhile
 * gets none) and, for a sign-in started here, still the account it was started for (removed and made again for
 * another address, it is not). Otherwise nothing is kept, and that is thrown.
 */
export function storeGoogleTokens(account, tokens) {
  updateConfig((raw) => {
    const acct = raw.accounts && typeof raw.accounts === 'object' && Object.hasOwn(raw.accounts, account) ? raw.accounts[account] : null;
    const expected = signingIn.get(account);
    if (!acct || (expected !== undefined && googleIdentity(account, acct) !== expected)) {
      throw Object.assign(new Error(`account "${account}" was removed or changed while it was being signed in: no Google tokens were kept (sign in again if it should have them: daywatch google-login ${account})`), { code: 'ACCOUNT_CHANGED' });
    }
    keychainSet(googleKey(account), JSON.stringify(tokens));
    return false; // config.json itself is left as it is
  });
}

// --- the cache key: generated once, kept in the secrets store ----------------

const CACHE_KEYCHAIN_SERVICE = 'daywatch-cache';
const CACHE_KEYCHAIN_ACCOUNT = 'key';
const CACHE_PATH = path.join(HOME_DIR, 'cache.db');

// Only the watcher makes the cache (and its key): it is what keeps it current. A command that reads mail writes what
// it read into a cache that is there (mailcore asks for one to be made when it keeps a body), and never makes one.
let mayMakeCache = false;
/** For `daywatch watch`: this process may make cache.db and its key. */
export function letCacheBeMade() { mayMakeCache = true; }

export function cacheKey({ create }) {
  if (create && !mayMakeCache && !fs.existsSync(CACHE_PATH)) return null;
  const key0 = keychainRead(CACHE_KEYCHAIN_SERVICE, CACHE_KEYCHAIN_ACCOUNT);
  let key = key0 ? key0.trim() || null : null;
  if (!key && create && mayMakeCache) {
    // a cache there already is sealed with the key that is missing: a new one would not open it
    if (fs.existsSync(CACHE_PATH)) {
      throw Object.assign(new Error('the key of the mail cache is missing (daywatch-cache), and cache.db is there: no new key is made for it. Remove cache.db to start the cache again'), { code: 'CACHE_KEY' });
    }
    key = crypto.randomBytes(32).toString('hex');
    keychainWrite(CACHE_KEYCHAIN_SERVICE, CACHE_KEYCHAIN_ACCOUNT, key); // on stdin, never an argument
  }
  return key;
}

// --- when the cache may answer ---------------------------------------------------

// A listing is answered from the cache only while a watcher runs on this home now (the events socket answers: asked
// once per command, briefly) and every account it covers had a check that passed within the window (3× pollSeconds,
// as mailcore's own test): each account's own time, noted by the watcher (accountChecks in state.json). One account
// whose checks fail is asked of its server, however well the others do; with no watcher, every listing is.
const ACCOUNT_CHECKS = 'accountChecks';
const WATCHER_ASK_MS = 250;
let watcherAsked = null;
let watcherNow = false;

/** For a process that stays up (`daywatch ui`): the watcher came or went, asked again before the next listing. */
export function askWatcherAgain() { watcherAsked = null; }

/** Whether a watcher answers on this home's events socket: asked once per process (or since askWatcherAgain). */
export function watcherRunsNow() {
  // only a daywatch watcher's hello, for this home: anything else on the socket keeps no cache current
  watcherAsked ??= runningWatcher({ timeoutMs: WATCHER_ASK_MS }).then((w) => (watcherNow = w?.kind === 'daywatch'), () => (watcherNow = false));
  return watcherAsked;
}

/** mailcore's cacheFresh: may `accounts` be answered from the cache now? (watcherRunsNow asked before.) */
export function cacheFresh(accounts, { running = watcherNow, state, now = Date.now(), pollSeconds } = {}) {
  if (!running) return false;
  const window = Math.max(15, Number(pollSeconds ?? safeConfig().pollSeconds) || 30) * 3 * 1000;
  const checks = (state ?? loadState())?.[ACCOUNT_CHECKS] || {};
  // (a check noted in the future: a clock set back since; not fresh)
  return accounts.length > 0 && accounts.every((a) => Number.isFinite(checks[a]) && now - checks[a] >= 0 && now - checks[a] < window);
}

/** For the watcher: `account` had a check that passed, now (merged into state.json by the state store, under its lock). */
export function noteAccountCheck(account, at = Date.now()) {
  const st = core.state.load() || {};
  core.state.save({ ...st, [ACCOUNT_CHECKS]: { ...(st[ACCOUNT_CHECKS] || {}), [account]: at } });
}

// --- the instance -------------------------------------------------------------

/** mailcore's errors in daywatch's words: where a setting is missing, it is config.json's; a draft refused, what it means. */
export function daywatchWording(e) {
  if (!e || typeof e.message !== 'string') return e;
  if (/set "(?:email|server)"[^—]*$/.test(e.message) && !/config\.json/.test(e.message)) e.message += ' in config.json';
  // a draft-only call (update, attach, send, delete a draft) refused by mailcore, nothing done; or a server whose Drafts
  // keeps no draft flag, nothing saved. Said once (a message already worded is left as it is), never retried.
  if (e.code === 'NOT_A_DRAFT' && !e.message.startsWith(NOT_A_DRAFT_SAID)) {
    e.message = `${NOT_A_DRAFT_SAID}, so nothing was changed, sent or deleted (${e.message}). Only a draft in the Drafts folder is edited or sent from here: after a draft is changed, use the id that change gave back (an IMAP or JMAP draft gets a new id each time), or find it again in the Drafts folder`;
  }
  if (e.code === 'DRAFT_FLAG_NOT_KEPT' && !e.message.startsWith(FLAG_NOT_KEPT_SAID)) {
    e.message = `${FLAG_NOT_KEPT_SAID} (${e.message}). Write and send this mail from your mail app`;
  }
  return e;
}
const NOT_A_DRAFT_SAID = 'this is not a draft';
const FLAG_NOT_KEPT_SAID = 'this mail server does not keep the draft flag: drafts cannot be edited from here';

/** mailcore, with accounts resolved the way config.js says it (its messages name --account and config.json). */
class DaywatchCore extends Mailcore {
  account(name) {
    getAccount(loadConfig(), name); // throws daywatch's own message for a missing or ambiguous account
    return super.account(name);
  }
  async withClient(account, fn, opts) {
    try { return await super.withClient(account, fn, opts); } catch (e) { throw daywatchWording(e); }
  }
  async client(name, opts) {
    try { return await super.client(name, opts); } catch (e) { throw daywatchWording(e); }
  }
}

export const core = new DaywatchCore({
  accounts: () => loadConfig().accounts,
  defaultAccount: () => safeConfig().defaultAccount,
  timeZone: () => safeConfig().timeZone,
  pollSeconds: () => safeConfig().pollSeconds,
  credentials: {
    getPassword: (acct, { refresh }) => getCredentials(loadConfig(), acct, refresh),
    google: {
      get: (account) => loadGoogleTokens(account),
      set: (account, tokens) => storeGoogleTokens(account, tokens)
    }
  },
  dataDir: HOME_DIR,
  // The encrypted cache, kept current by `daywatch watch` (which alone makes it): a listing of the inbox is answered
  // from it while the watcher runs and checked each of its accounts recently (cacheFresh above), from the servers
  // otherwise or with --live.
  cacheKey,
  cacheFresh: (accounts) => cacheFresh(accounts),
  // state.json: the watcher's seen lists, baselines, push states and lastPollAt, merged into what other processes
  // noted there (config.js stateStore)
  state: stateStore(),
  // the person's Google app, read each time one is needed (none set up: mailcore says no client is configured)
  google: () => ({ ...(googleApp() || {}), signInHint: (account) => `run: daywatch google-login ${account}` })
});

// the cache's errors in daywatch's words, for mailcore's own uses of it too
for (const [k, fn] of Object.entries(core.cache)) {
  if (typeof fn !== 'function') continue;
  core.cache[k] = (...a) => { try { return fn(...a); } catch (e) { throw daywatchWording(e); } };
}

/** The encrypted cache (mailcore's). */
export const cache = core.cache;

/**
 * The rows of accounts no longer in config.json taken out of the cache (and what is older than each account keeps):
 * after `accounts rm`. A cache that is not there is not made. → the rows removed.
 */
export function forgetCachedMail() {
  return cache.openCache() ? cache.prune() : 0;
}

/** The account-level calendar operations, and the date helpers beside them. */
export const calendar = { ...core.calendar, parseWhen, parseDuration, dayStart };

/** A client for one account (close it when done); forceRefresh fetches the password fresh. */
export const createClient = (account, forceRefresh = false) => core.client(account, { refresh: forceRefresh });
/**
 * fn(client) for one account (a name, or a prefixed id): an auth failure is
 * retried once as it is (NTLM 401s are sometimes transient), then once with
 * the password fetched fresh from its source (onRefresh is told).
 */
export const withAuthRetry = (fn, onRefresh, account) => core.withAuthRetry(fn, onRefresh, account);
/** Account names to query: the one given, or every mail account. */
export const selectAccounts = (account) => core.selectAccounts(account);
export const closeConnections = (account) => core.closeClients(account);
/** A listing across accounts (newest first); a failing account goes to onError. */
export const findAcross = async (account, opts, onError) => {
  if (!opts?.live) await watcherRunsNow(); // (what cacheFresh goes by)
  return core.find(account, opts, onError);
};
/** One message, from its server. */
export const readMessage = (id, opts) => core.read(id, opts);
/** A message's attachments, saved in a folder → [{ name, path, size, contentType }]. */
export const saveAttachments = (id, dir, opts) => core.saveAttachments(id, dir, opts);
/** A reply (or reply-all) draft, sent when `send` is true → { sent, draftId, changeKey }. */
export const replyTo = (id, body, opts) => core.reply(id, body, opts);
/** A message marked read (or unread), on its server and in the cache. */
export const markRead = (id, isRead, changeKey) => core.markRead(id, isRead, changeKey);
/** A draft (one replyTo saved) sent as it is. */
export const sendDraft = (id, changeKey) => core.send(id, changeKey);
/** Threads where the last word is theirs and I never answered. */
export const awaitingReply = (opts) => core.awaitingReply(opts);
/** Every message of a thread (Inbox and Sent), oldest first. */
export const getThread = (opts) => core.getThread(opts);

/**
 * Interactive Google sign-in for a calendar account (opens the browser unless
 * open: false): the calendar and reading contacts (SIGN_IN_SCOPES), as the
 * account's address when it has one. Resolves with the stored tokens.
 */
export function loginGoogle(account, { open = true, log = () => {}, email } = {}) {
  const app = googleApp();
  if (!app) throw noAppError('google');
  if (!app.clientSecret) throw Object.assign(new Error('the Google app has no client secret stored (Google asks for it): run daywatch app google --client-id <id> --client-secret-stdin'), { code: 'NO_APP' });
  const address = email && /^[^\s@<>"]+@[^\s@<>"]+$/.test(email) ? email : '';
  const id = googleIdentity(account, getAccount(loadConfig(), account));
  signingIn.set(account, id);
  const forget = () => { if (signingIn.get(account) === id) signingIn.delete(account); };
  return core.google.login(account, {
    scopes: SIGN_IN_SCOPES,
    appName: 'daywatch',
    // the Google account must be this one's address (when it has one): another's tokens are never kept under its name
    accept: acceptFor(address),
    ...(address ? { loginHint: address } : {}),
    log,
    openUrl: open ? openBrowser : undefined
  }).finally(forget);
}

/** The browser of this computer, at a page (in an environment without the accounts' passwords); the address is printed too, should it not open. */
export function openBrowser(url) {
  try { spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true, env: childEnv() }).on('error', () => {}).unref(); } catch { /* the address is printed */ }
}
