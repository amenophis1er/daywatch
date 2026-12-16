// Settings, paths and secrets. Everything lives in ~/.daywatch/ (or $DAYWATCH_HOME).
//
// config.json holds global settings plus an "accounts" map: one entry per
// mailbox or calendar, in mailcore's shapes (handed to it unchanged), each with
// its own provider and credentials:
//
//   "accounts": {
//     "work":     { "provider": "ews",  "host": "https://mail.example.com",
//                   "credentials": { "source": "1password",
//                                    "password": "op://<vaultId>/<itemId>/password",
//                                    "label": { "item": "Mail Work", "vault": "Private" } } },
//     "personal": { "provider": "imap", "email": "me@example.org",
//                   "imap": { "host": "imap.example.org", "port": 993 },
//                   "smtp": { "host": "smtp.example.org", "port": 587 } }
//   }
//
// Where an account's password comes from is its "credentials" (src/credentials.js):
// keychain (the default), 1password, 1password-service, env or microsoft. The
// older "onePassword": { "item", "vault" } is read as a 1password source, and
// rewritten to a reference by IDs the first time it is read.
//
// The sign-in apps the person brought (src/sign-in-apps.js) are "google" and
// "microsoft" here: their client ids only. A secret is never in this file.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { ACCOUNT_DEFAULTS as CORE_ACCOUNT_DEFAULTS, normalizeAccount, MAIL_PROVIDERS } from 'mailcore';
import { acquireLock, withFileLock } from './file-lock.js';
import { writeWhole } from './write-whole.js';
import { warn } from './safe-text.js';

// DAYWATCH_HOME points a copy at another data directory (tests, a trial run); Keychain entries and 1Password items
// stay the same.
export const HOME_DIR = process.env.DAYWATCH_HOME ? path.resolve(process.env.DAYWATCH_HOME) : path.join(os.homedir(), '.daywatch');
export const CONFIG_PATH = path.join(HOME_DIR, 'config.json');
export const STATE_PATH = path.join(HOME_DIR, 'state.json');
// the watcher's: the rules, the folders a woken agent writes its log and its digest in, sounds of the person's own,
// and the MCP settings file an agent is started with (written by daywatch watch and install-mcp: src/mcp-config.js)
export const RULES_PATH = path.join(HOME_DIR, 'rules.yaml');
export const LOG_DIR = path.join(HOME_DIR, 'logs');
export const DIGEST_DIR = path.join(HOME_DIR, 'digests');
export const SOUNDS_DIR = path.join(HOME_DIR, 'sounds');
export const MCP_CONFIG_PATH = path.join(HOME_DIR, 'mcp.json');

// Keychain: one generic-password entry per account (service fixed, account = name).
export const KEYCHAIN_SERVICE = 'daywatch';
// the account shapes, their defaults and which hold mail or a calendar are mailcore's
export { PROVIDERS, MAIL_PROVIDERS, CACHE_DEFAULTS, CALENDAR_DEFAULTS, calendarProvider, hasMail } from 'mailcore';
export const DEFAULT_ACCOUNT = 'default';

export const DEFAULT_CONFIG = {
  pollSeconds: 30,
  passwordMaxAgeDays: 30,
  // timeZone: IANA zone for all-day events and free-slot hours (default: this machine's)
  timeZone: null,
  accounts: {}
};

// Per-account defaults by provider: mailcore's. Where the password comes from is the account's "credentials"
// (credentialsOf, below).
export const ACCOUNT_DEFAULTS = CORE_ACCOUNT_DEFAULTS;

/** Where a password can come from (an account's credentials.source). */
export const CREDENTIAL_SOURCES = ['keychain', '1password', '1password-service', 'env', 'microsoft'];
export const isOnePassword = (src) => src?.source === '1password' || src?.source === '1password-service';

/** Where the password comes from, in words: 1Password "Mail Work", the environment variable X, the Keychain. */
export function passwordSource(acct) {
  const src = credentialsOf(acct);
  if (isOnePassword(src)) {
    const item = src.label?.item || src.item || '';
    return `1Password${src.source === '1password-service' ? ' (service account)' : ''}${item ? ` "${item}"` : ''}`;
  }
  if (src.source === 'env') return `the environment variable ${src.env || '(not named)'}`;
  if (src.source === 'microsoft') return 'its Microsoft sign-in';
  return src.source === 'keychain' ? (SECRETS_FILE ? 'the secrets file' : 'the Keychain') : `"${src.source}"`;
}

/**
 * Where an account's password comes from, as config.json says it now or said
 * it before: { source, … }. `credentials` wins; the older `onePassword.item`
 * is a 1password source by item name (`item`, `vault`); neither is the
 * Keychain. A source not known is kept as it is (reading it says so).
 */
export function credentialsOf(acct) {
  const c = acct?.credentials;
  if (c && typeof c === 'object' && !Array.isArray(c) && typeof c.source === 'string') return { ...c };
  const op = acct?.onePassword;
  if (op && typeof op === 'object' && op.item) return { source: '1password', item: String(op.item), ...(op.vault ? { vault: String(op.vault) } : {}) };
  return { source: 'keychain' };
}

/** The environment variables the accounts of config.json read a password from (their calendars' too). */
function passwordVariables() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return []; }
  const out = [];
  for (const acct of Object.values(raw?.accounts && typeof raw.accounts === 'object' ? raw.accounts : {})) {
    for (const holder of [acct, acct?.calendar]) {
      if (!holder || typeof holder !== 'object') continue;
      const src = credentialsOf(holder);
      if (src.source === 'env' && typeof src.env === 'string' && src.env) out.push(src.env);
    }
  }
  return out;
}

/**
 * The environment of a process daywatch starts (`op`, `security`, the browser): this one's, without the passwords
 * the accounts read from it and without a 1Password service account token. `opToken`: the token, handed to the one
 * `op` call that needs it.
 */
export function childEnv({ opToken = null } = {}) {
  const env = { ...process.env };
  for (const name of passwordVariables()) delete env[name];
  delete env.OP_SERVICE_ACCOUNT_TOKEN;
  if (opToken) env.OP_SERVICE_ACCOUNT_TOKEN = opToken;
  return env;
}

/**
 * daywatch's home made when there is none (the person's alone, 0700), and checked when there is one: the person's own,
 * and writable by nobody else (whoever can write in it can put another config.json, rules.yaml or secrets file in
 * place). One that fails is refused, saying how to fix it: it is never chmodded here behind the person's back.
 */
export function ensureDirs() {
  fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });
  checkHome();
}

/** Throws, saying how to fix it, when daywatch's home exists and is not the person's own, or is writable by others. */
export function checkHome() {
  let st;
  try { st = fs.statSync(HOME_DIR); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  if (!st.isDirectory()) throw new Error(`${HOME_DIR} is not a folder: daywatch keeps its settings and secrets there`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
    throw new Error(`${HOME_DIR} belongs to another user (uid ${st.uid}): daywatch keeps its settings and secrets there, and runs only on a folder of your own (DAYWATCH_HOME picks another)`);
  }
  if (st.mode & 0o022) {
    throw new Error(`${HOME_DIR} can be written by others (mode ${(st.mode & 0o777).toString(8)}): daywatch keeps its settings and secrets there, and does not run until it is yours alone. Fix it with: chmod 700 ${HOME_DIR}`);
  }
}

export function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`No config at ${CONFIG_PATH} — run: daywatch setup`);
  }
  return normalizeConfig(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')));
}

/** The config as read, with mailcore's account defaults and these settings' defaults filled in. */
export function normalizeConfig(raw) {
  const cfg = { ...DEFAULT_CONFIG, ...raw, accounts: { ...(raw.accounts || {}) } };
  for (const [name, acct] of Object.entries(cfg.accounts)) {
    const { onePassword: _legacy, ...a } = normalizeAccount(name, acct);
    cfg.accounts[name] = a.provider === 'google' ? a : { ...a, credentials: credentialsOf(acct) };
  }
  return cfg;
}

/** Write the whole config (each account without its name). For a first write; a change goes through updateConfig. */
export function saveConfig(cfg) {
  ensureDirs();
  const out = { ...cfg, accounts: {} };
  for (const [name, acct] of Object.entries(cfg.accounts || {})) {
    const { name: _n, ...rest } = acct;
    out.accounts[name] = rest;
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
}

/** A config.json with no account, made when there is none yet (never over one). → whether it was made. */
export function initConfig() {
  ensureDirs();
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({ accounts: {} }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

/**
 * Change config.json as it is written, not as it is read (loadConfig fills
 * every default in, and those do not belong in the file): `change(raw)`
 * edits the parsed file in place; returning false leaves the file as it is.
 * Written beside the file and moved over it, so nothing reads half of it.
 */
export function updateConfig(change) {
  if (!fs.existsSync(CONFIG_PATH)) throw new Error(`No config at ${CONFIG_PATH} — run: daywatch setup`);
  // one writer at a time, across processes: read, changed and written under the lock
  const unlock = lockConfig();
  try { return changeConfig(change); } finally { unlock(); }
}

/** A lock file beside config.json (src/file-lock.js): taken from its owner only once that owner is gone. */
function lockConfig() {
  return acquireLock(`${CONFIG_PATH}.lock`, { busy: 'the settings are being changed by another process: try again' });
}

function changeConfig(change) {
  const file = fs.realpathSync(CONFIG_PATH); // a link to a file kept elsewhere stays a link
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${CONFIG_PATH} is not a settings file`);
  const out = change(raw);
  if (out === false) return false; // nothing to change: the file is left as it is
  writeWhole(file, JSON.stringify(raw, null, 2) + '\n', { mode: 0o600 }); // (src/write-whole.js)
  return out;
}

export function accountNames(config) {
  return Object.keys(config.accounts || {});
}

/** Accounts that hold mail. */
export function mailAccountNames(config) {
  return accountNames(config).filter((n) => MAIL_PROVIDERS.includes(config.accounts[n].provider));
}

/** Resolve an account by name; with one account, name may be omitted. */
export function getAccount(config, name) {
  const names = accountNames(config);
  if (names.length === 0) throw new Error(`No accounts configured in ${CONFIG_PATH} — run: daywatch setup`);
  if (!name) {
    if (names.length === 1) return config.accounts[names[0]];
    if (config.defaultAccount && config.accounts[config.defaultAccount]) return config.accounts[config.defaultAccount];
    throw new Error(`several accounts configured (${names.join(', ')}) — pass --account <name> or set "defaultAccount" in ${CONFIG_PATH}`);
  }
  const acct = config.accounts[name];
  if (!acct) throw new Error(`unknown account "${name}" — configured: ${names.join(', ')}`);
  return acct;
}

// Where secrets are kept: the login Keychain on the Mac; on Linux, a file of the person's own (src/host/secrets-file.js),
// under the same names. DAYWATCH_SECRETS=file uses the file on the Mac too (the tests: they never reach the
// Keychain), =keychain the Keychain's `security` on any machine.
export const SECRETS_FILE = process.env.DAYWATCH_SECRETS === 'file' || (process.platform !== 'darwin' && process.env.DAYWATCH_SECRETS !== 'keychain');
const secretsFile = SECRETS_FILE ? await import('./host/secrets-file.js') : null;
/** Where secrets are kept, in words. */
export const SECRETS_STORE = SECRETS_FILE ? `the secrets file (${path.join(HOME_DIR, 'secrets.json')})` : 'the Keychain';

/**
 * How long a Keychain read waits: `security` may wait on a prompt asking the person to allow access, for ever when
 * nobody is at the screen. Every read is bounded; past its bound the child is ended, and the read throws (code
 * KEYCHAIN_TIMEOUT), saying what to do. With no terminal (the service, an MCP server, a command an agent or a script
 * runs) nobody can answer the prompt: CREDENTIAL_CHECK_MS, a few seconds, and then access must be allowed once from a
 * terminal. At a terminal a person can answer it: KEYCHAIN_PROMPT_MS. A check (daywatch doctor, daywatch status) sets
 * CREDENTIAL_CHECK_MS whatever the terminal (boundKeychainReads), and counts a read not answered as needing attention.
 */
export const CREDENTIAL_CHECK_MS = 5_000;
/** How long a read waits at a terminal, where a person can answer the Keychain's prompt. */
export const KEYCHAIN_PROMPT_MS = 60_000;
// (null: the bound by the terminal, keychainBoundMs; boundKeychainReads sets one for the checks)
let keychainBound = null;
/** Whether a person is at a terminal to answer the Keychain's prompt (stdin or stderr is one). */
const atTerminal = () => !!(process.stdin.isTTY || process.stderr.isTTY);
/** How long one Keychain read of this process waits now. */
export const keychainBoundMs = () => keychainBound ?? (atTerminal() ? KEYCHAIN_PROMPT_MS : CREDENTIAL_CHECK_MS);
/** Every Keychain read of this process given up after `ms` (CREDENTIAL_CHECK_MS): what doctor and status run under. */
export function boundKeychainReads(ms = CREDENTIAL_CHECK_MS) { keychainBound = ms; }
/** What is said of a read that timed out, and what to do. */
export function keychainTimeoutError() {
  const s = Math.round(keychainBoundMs() / 1000);
  const said = keychainBound !== null
    ? `the Keychain did not answer within ${s} s (it may be waiting for you to allow access): run this at a terminal and allow access when macOS asks, or unlock the Keychain`
    : atTerminal()
      ? `the Keychain did not answer within ${s} s (it may be waiting for you to allow access): allow access when macOS asks (Always Allow), or unlock the Keychain, then run it again`
      : `the Keychain did not answer within ${s} s, and there is no terminal here to answer its question: access must be allowed once from a terminal (run daywatch test there and choose Always Allow when macOS asks), or the Keychain unlocked`;
  return Object.assign(new Error(said), { code: 'KEYCHAIN_TIMEOUT' });
}
const timedOut = (e) => e?.code === 'ETIMEDOUT' || (e?.signal && e?.status === null);
/** `security find-generic-password … -w`, bounded (keychainBoundMs: a timeout throws KEYCHAIN_TIMEOUT). */
function securityRead(service, account) {
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: childEnv(), timeout: keychainBoundMs(), killSignal: 'SIGKILL' }).replace(/\n$/, '');
  } catch (e) {
    if (timedOut(e)) throw keychainTimeoutError();
    throw e;
  }
}

/** A generic password of the login Keychain; null when there is none (a bounded read that timed out throws KEYCHAIN_TIMEOUT). */
export function keychainRead(service, account) {
  if (secretsFile) { try { return secretsFile.read(HOME_DIR, service, account); } catch { return null; } }
  try {
    return securityRead(service, account);
  } catch (e) {
    if (e.code === 'KEYCHAIN_TIMEOUT') throw e;
    return null;
  }
}
/**
 * keychainReadStrict, without holding up the process while `security` answers (or waits on a Keychain prompt), and
 * given up after `timeoutMs`: for a process whose other work goes on meanwhile.
 */
export function keychainReadStrictAsync(service, account, { timeoutMs = keychainBoundMs() } = {}) {
  if (secretsFile) return new Promise((resolve, reject) => { try { resolve(secretsFile.read(HOME_DIR, service, account)); } catch (e) { reject(e); } });
  return new Promise((resolve, reject) => {
    execFile('security', ['find-generic-password', '-s', service, '-a', account, '-w'], { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', env: childEnv() }, (e, out) => {
      if (!e) return resolve(String(out).replace(/\n$/, ''));
      if (e.code === 44) return resolve(null);
      reject(e.killed ? keychainTimeoutError() : new Error(`the Keychain could not be read (${e.code ?? 'error'}): is it unlocked, and is access to it allowed?`));
    });
  });
}
/**
 * keychainRead, telling "there is none" (null: `security` exit 44) from "it could not be read" (a locked Keychain,
 * access refused: a throw), for a caller that must not take a failed read for an absence.
 */
export function keychainReadStrict(service, account) {
  if (secretsFile) return secretsFile.read(HOME_DIR, service, account);
  try {
    return securityRead(service, account);
  } catch (e) {
    if (e.code === 'KEYCHAIN_TIMEOUT') throw e;
    if (e?.status === 44) return null;
    throw new Error(`the Keychain could not be read (${e?.status ?? 'error'}): is it unlocked, and is access to it allowed?`);
  }
}
/**
 * Keep a secret in the Keychain. It goes to `security -i` on its stdin,
 * never in an argument (other processes can read those, and a failed
 * command's message repeats them); a failure says so in fixed words.
 * A secret with a line break (one command a line) or too long for a line is refused.
 */
export function keychainWrite(service, account, secret) {
  checkHome(); // (the settings naming what a secret is for are in daywatch's home: not kept for a home others can write)
  const s = String(secret ?? '');
  if (!s) throw new Error('an empty password is not kept in the Keychain');
  if (/[\r\n\0]/.test(s)) throw new Error('a password with a line break in it cannot be kept in the Keychain');
  const line = `add-generic-password -U -s ${keychainQuote(service)} -a ${keychainQuote(account)} -w ${keychainQuote(s)}\n`;
  if (Buffer.byteLength(line) > 4000) throw new Error('that password is too long to be kept in the Keychain');
  if (secretsFile) { secretsFile.write(HOME_DIR, service, account, s); return; }
  try {
    execFileSync('security', ['-i'], { input: line, stdio: ['pipe', 'ignore', 'ignore'], timeout: 30_000, env: childEnv() });
  } catch {
    throw new Error(`the Keychain did not keep the password of "${String(account).slice(0, 80)}" (is access to it allowed?)`);
  }
}
/**
 * The [service, account] of every generic password the Keychain (or the secrets file) holds whose service passes
 * `keep`; never a value: `security dump-keychain` without -d reads the items' names alone. Throws when they cannot be listed.
 */
export function keychainList(keep = () => true) {
  if (secretsFile) return secretsFile.list(HOME_DIR).filter(([s]) => keep(s));
  const out = execFileSync('security', ['dump-keychain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024, timeout: keychainBoundMs(), killSignal: 'SIGKILL', env: childEnv() });
  const found = [];
  let item = null;
  const value = (raw) => {
    const hex = /^0x([0-9A-Fa-f]*)/.exec(raw);
    if (hex) return Buffer.from(hex[1], 'hex').toString('utf8').replace(/\0+$/, '');
    const q = /^"(.*)"$/.exec(raw);
    return q ? q[1].replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))).replace(/\\(.)/g, '$1') : null;
  };
  const done = () => { if (item?.genp && typeof item.svce === 'string' && typeof item.acct === 'string' && keep(item.svce)) found.push([item.svce, item.acct]); };
  for (const line of out.split('\n')) {
    if (line.startsWith('keychain: ')) { done(); item = {}; continue; }
    if (!item) continue;
    if (/^class: "genp"/.test(line) || /^class: 0x00000000/.test(line)) item.genp = true;
    const m = /^\s*"(svce|acct)"<blob>=(.*)$/.exec(line);
    if (m) item[m[1]] = value(m[2].trim());
  }
  done();
  return found;
}
/** A word of a `security -i` line: in double quotes, a backslash before each " and \\. */
export const keychainQuote = (v) => `"${String(v).replace(/[\\"]/g, (c) => `\\${c}`)}"`;
/** Gone, or false when there was none. */
export function keychainDelete(service, account) {
  checkHome();
  if (secretsFile) return secretsFile.remove(HOME_DIR, service, account);
  try {
    execFileSync('security', ['delete-generic-password', '-s', service, '-a', account], { stdio: 'ignore', timeout: 30_000, env: childEnv() });
    return true;
  } catch (e) {
    if (e?.status === 44) return false;
    throw Object.assign(new Error(`the Keychain entry of "${String(account).slice(0, 80)}" could not be removed (${e?.status ?? 'error'})`), { status: e?.status });
  }
}

/** A secret as it was kept: nothing taken off it (the newline `security` adds is taken off as it is read). */
export function keychainGet(account) {
  return keychainRead(KEYCHAIN_SERVICE, account);
}
/**
 * keychainGet, telling "there is none" (null: `security` exit 44) from "it could not be read"
 * (a locked Keychain, access refused, `security` failing: a throw), for a caller that must not
 * take a failed read for an absence.
 */
export function keychainGetStrict(account) {
  return keychainReadStrict(KEYCHAIN_SERVICE, account);
}

export function keychainSet(account, password) {
  keychainWrite(KEYCHAIN_SERVICE, account, password);
}

export function keychainHas(account) {
  return keychainGet(account) !== null;
}

/**
 * An account's credentials: { username, domain, password } (src/credentials.js
 * has how each source is read, cached and refreshed). forceRefresh: after an
 * auth failure, read the source again rather than the Keychain cache.
 */
export async function getCredentials(config, account, forceRefresh = false) {
  return (await import('./credentials.js')).getCredentials(config, account, forceRefresh);
}

const EMPTY_STATE = () => ({ seenIds: [], baselined: false });

/**
 * state.json, or the empty state when there is none. One that is there and does not read as a state (a write cut
 * short by an older version, a hand edit) is not taken as empty and written over: it is moved aside, as
 * state.json.broken-<time>, and that is said.
 */
export function loadState() { return readState(false); }

function readState(locked) {
  const parsed = () => {
    let text;
    try { text = fs.readFileSync(STATE_PATH, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return EMPTY_STATE(); throw e; }
    try { const v = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* below */ }
    return null;
  };
  const got = parsed();
  if (got) return got;
  // read again under the lock (a writer may have moved a good one in meanwhile), moved aside only if still broken
  const aside = () => {
    const again = parsed();
    if (again) return again;
    const to = `${STATE_PATH}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.renameSync(STATE_PATH, to);
    warn`[daywatch] ${STATE_PATH} could not be read: it was kept as ${to}, and what it noted starts again`;
    return EMPTY_STATE();
  };
  return locked ? aside() : withFileLock(STATE_PATH, aside);
}

/** Written whole: beside it, then moved over it, so nothing reads half of it. */
function writeState(state) {
  writeWhole(STATE_PATH, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 }); // (src/write-whole.js)
}

export function saveState(state) {
  ensureDirs();
  withFileLock(STATE_PATH, () => writeState(state));
}

/**
 * Change state.json: `change(state)` edits it in place, read and written under its lock (across processes);
 * returning false leaves the file as it is.
 */
export function updateState(change) {
  ensureDirs();
  return withFileLock(STATE_PATH, () => {
    const state = readState(true);
    const out = change(state);
    if (out !== false) writeState(state);
    return out;
  });
}

/**
 * The state store handed to mailcore ({ load, save }): mailcore saves the whole state it loaded a moment before, so a
 * plain write would undo what another daywatch process noted meanwhile (a password read, a sign-in paused), and that
 * process's next write would undo the watcher's in turn. This one merges: what is loaded is remembered, top-level key
 * by key; a save, under the state's lock, reads the file again and writes over it only the keys whose value differs
 * from what was loaded (a key dropped since the load is dropped). Whatever another process changed in the other keys
 * is kept. (mailcore loads and saves with nothing awaited in between: the last load is the one a save is made from.)
 */
export function stateStore() {
  let base = {};
  const remember = (state) => { base = Object.fromEntries(Object.entries(state).map(([k, v]) => [k, JSON.stringify(v)])); };
  return {
    load() {
      const state = loadState();
      remember(state);
      return state;
    },
    save(next) {
      ensureDirs();
      withFileLock(STATE_PATH, () => {
        const now = readState(true);
        for (const [k, v] of Object.entries(next)) if (JSON.stringify(v) !== base[k]) now[k] = v;
        for (const k of Object.keys(base)) if (!Object.hasOwn(next, k)) delete now[k];
        writeState(now);
        remember(now);
      });
    }
  };
}
