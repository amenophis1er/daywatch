// Where each account's password comes from: its "credentials" in config.json.
//
//   { "source": "keychain" }                       the Keychain entry is the password (the default)
//   { "source": "1password",                       the 1Password app's CLI integration
//     "password": "op://<vaultId>/<itemId>/password",
//     "username": "op://<vaultId>/<itemId>/username",   (optional)
//     "label": { "item": "Mail Work", "vault": "Private" } }   (what to show; not used to read)
//   { "source": "1password-service", … }           the same, through a 1Password service
//                                                  account (its token: `daywatch op-token set`)
//   { "source": "env", "env": "MAIL_PASSWORD" }    the process's environment (servers)
//
// A 1Password password is cached in the Keychain (service daywatch,
// account = the account's name) for passwordMaxAgeDays, read again after an
// auth failure (forceRefresh), and the cached one is used when 1Password
// cannot be reached. When it was last read, and whether the last read failed,
// is noted in state.json (creds.<account>).
//
// An account of the older shape ("onePassword": { "item", "vault" }) is read
// by the item's name, then rewritten once to references by IDs, which survive
// a rename: its Keychain entry is left as it is.
//
// The username: the `username` reference when there is one, else the
// account's own username or email; "DOMAIN\user" is split for NTLM.

import {
  DEFAULT_ACCOUNT, CONFIG_PATH, KEYCHAIN_SERVICE, getAccount, loadState, updateState, keychainGet, keychainSet,
  keychainRead, keychainWrite, keychainDelete, updateConfig, credentialsOf, isOnePassword, CREDENTIAL_SOURCES, SECRETS_FILE, SECRETS_STORE
} from './config.js';
import crypto from 'node:crypto';
import { warn } from './safe-text.js';
import { opRead, getItem, itemRefs, parseRef, hasField, OpError, OP_FIX, OP_TRANSIENT } from './onepassword.js';

// the 1Password service account token: one Keychain entry of its own
export const OP_TOKEN_SERVICE = 'daywatch-1password';
export const OP_TOKEN_ACCOUNT = 'service-account-token';

export const serviceTokenStored = () => keychainRead(OP_TOKEN_SERVICE, OP_TOKEN_ACCOUNT) !== null;
/** Store the token (a service account's starts "ops_"). It is never printed or logged. */
export function setServiceToken(token) {
  const t = String(token || ''); // as given: one with a space in it is refused, not altered
  if (!t) throw new Error('no token was given');
  if (/\s/.test(t)) throw new Error('a service account token is one word, with no space around it (it starts with "ops_")');
  keychainWrite(OP_TOKEN_SERVICE, OP_TOKEN_ACCOUNT, t);
}
export const clearServiceToken = () => keychainDelete(OP_TOKEN_SERVICE, OP_TOKEN_ACCOUNT);

/** The token for a 1password-service read; throws (NO_TOKEN) when none is stored. */
export function serviceToken() {
  const t = keychainRead(OP_TOKEN_SERVICE, OP_TOKEN_ACCOUNT);
  if (!t) throw new OpError('NO_TOKEN', `no 1Password service account token is stored — ${OP_FIX.NO_TOKEN}`);
  return t.trim();
}

/** The reasons that mean the access was taken away: a cached password is dropped, not used. */
export const OP_PERMANENT = ['NOT_FOUND', 'TOKEN', 'NO_TOKEN', 'BAD_REF'];

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why a 1Password read failed, in a few words, by OpError code. */
export const OP_WHY = {
  LOCKED: '1Password is locked, or the request was not allowed',
  UNAVAILABLE: '1Password could not be reached: the app is not running, or Integrate with 1Password CLI is off',
  NOT_FOUND: 'the item, its vault or its field is gone',
  NO_TOKEN: 'no service account token is stored',
  TOKEN: 'the service account token was refused',
  NOT_INSTALLED: 'the 1Password CLI is not installed',
  TIMEOUT: '1Password did not answer',
  BAD_REF: 'its secret reference is not one'
};

// --- what is noted of each account's reads (state.json creds.<account>) ---------

export function credState(state, account) {
  return state.creds && Object.hasOwn(state.creds, account) ? state.creds[account] || {} : {};
}

/** Change what is noted of an account's reads: `patch` merged in (a key set to undefined is taken out). */
export function noteCredState(account, patch) {
  // read, changed and written under state.json's lock: a note of another process meanwhile is not lost
  updateState((state) => {
    const now = { ...credState(state, account), ...patch };
    for (const k of Object.keys(now)) if (now[k] === undefined) delete now[k];
    state.creds = { ...(state.creds || {}), [account]: now };
  });
}

/** "CORP\user" carries its own domain: split it, or NTLM gets the domain twice and Exchange answers 401. */
export function splitDomain(creds) {
  const u = String(creds.username || '');
  if (u.includes('\\')) [creds.domain, creds.username] = u.split('\\');
  return creds;
}

// --- reading --------------------------------------------------------------------

/**
 * { username, domain, password } for an account (a name, or the account
 * itself, as mailcore passes it: "<name>/calendar" for an IMAP mailbox's own
 * calendar). forceRefresh: a 1Password source is read again, not the cache.
 */
export async function getCredentials(config, account, forceRefresh = false) {
  if (typeof account === 'boolean') { forceRefresh = account; account = undefined; } // legacy signature
  const acct = typeof account === 'object' && account ? account : getAccount(config, account);
  const name = acct.name || DEFAULT_ACCOUNT;
  const src = credentialsOf(acct);
  const own = () => splitDomain({ username: acct.username || acct.email || '', domain: acct.domain || '' });

  switch (src.source) {
    case 'keychain': {
      const cached = keychainGet(name);
      if (cached) return { ...own(), password: cached };
      throw new Error(
        `No password for account "${name}" in ${SECRETS_STORE}.\nStore one (daywatch setup ${name.split('/')[0]}), or take it from 1Password (credentials.source "1password" in ${CONFIG_PATH})` +
          (SECRETS_FILE ? '.' : `, or by hand:\n  security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${name} -w     (a bare -w asks for it: never on the command line)`)
      );
    }
    case 'env': {
      if (!ENV_NAME.test(String(src.env || ''))) throw new Error(`account "${name}": credentials.env names the environment variable that holds the password`);
      const v = process.env[src.env];
      if (!v) throw new Error(`account "${name}": the environment variable ${src.env} is not set (it holds the password)`);
      return { ...own(), password: v };
    }
    case '1password':
    case '1password-service':
      return fromOnePassword(config, acct, name, src, forceRefresh);
    case 'microsoft':
      // signed in with Microsoft: no password, a token asked for at each connection (src/microsoft-signin.js)
      return (await import('./microsoft-signin.js')).microsoftCredentials({ ...acct, name }, { force: forceRefresh });
    default:
      throw new Error(`account "${name}": credentials.source "${src.source}" is not one of ${CREDENTIAL_SOURCES.join(', ')}`);
  }
}

/**
 * What a cached password is for: its source and references, and where it
 * signs in, as whom. A cache noted under another identity (the reference or
 * the server changed since) is not this account's: it is neither reused nor
 * fallen back on. A cache noted before identities were (no `id`) is taken as
 * this account's until its next read notes one.
 */
export function credIdentity(acct, src = credentialsOf(acct)) {
  const where = acct.provider === 'imap' ? [acct.imap?.host, acct.imap?.port, acct.smtp?.host, acct.smtp?.port]
    : acct.provider === 'caldav' ? [acct.server || acct.service] : acct.provider === 'jmap' ? [acct.jmap?.session] : [acct.host];
  const what = [src.source, src.password || '', src.username || '', src.item || '', src.vault || '', acct.provider || '', ...where.map((v) => String(v ?? '')), acct.username || acct.email || ''];
  return crypto.createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 32);
}

/**
 * Forget what was noted of an account's reads and drop its cached password: its credentials changed, or it is
 * removed. The password first; a failure is thrown (in fixed words, no secret), the note then kept: a second try
 * finds both.
 */
export function forgetCachedPassword(name) {
  keychainDelete(KEYCHAIN_SERVICE, name);
  updateState((state) => {
    if (!state.creds || !Object.hasOwn(state.creds, name)) return false;
    delete state.creds[name];
  });
}

async function fromOnePassword(config, acct, name, src, forceRefresh) {
  const meta = credState(loadState(), name);
  const identity = credIdentity(acct, src);
  // a cache is this account's when it was noted for these credentials (the same identity); one noted
  // before identities were (cachedAt, no id) is taken as this one's, and bound to it when first used;
  // a Keychain entry with no note at all, or one invalidated (the item gone, the token refused), is not
  const ours = !meta.invalid && (meta.id ? meta.id === identity : !!meta.cachedAt);
  const bind = () => { if (!meta.id) { try { noteCredState(name, { id: identity }); } catch { /* bound at the next read */ } } };
  const maxAgeMs = (config?.passwordMaxAgeDays || 30) * 86400e3;
  const cacheFresh = ours && meta.cachedAt && Date.now() - meta.cachedAt < maxAgeMs;
  const fromCache = (password) => splitDomain({
    username: meta.username || acct.username || acct.email || '',
    domain: meta.domain ?? acct.domain ?? '',
    password
  });

  if (!forceRefresh && cacheFresh) {
    const cached = keychainGet(name);
    if (cached) { bind(); return fromCache(cached); }
  }

  let read;
  try {
    read = await readOnePassword(acct, name, src);
  } catch (e) {
    const code = e?.code || 'ERROR';
    if (OP_PERMANENT.includes(code)) {
      // the access was taken away (item gone, token refused or missing, no reference): the cached
      // password is not this account's any more, for the fresh path and the fallback alike, until a read works
      try { noteCredState(name, { failedAt: Date.now(), failure: code, invalid: true, cachedAt: undefined, id: undefined }); } catch { /* below */ }
      try { keychainDelete(KEYCHAIN_SERVICE, name); } catch { warn`[daywatch] the password cached for "${name}" could not be removed`; }
      throw e;
    }
    try { noteCredState(name, { failedAt: Date.now(), failure: code }); } catch { /* the read's own error is what matters */ }
    // 1Password out of reach for now (locked, integration off, a background process): the cached password stands in.
    // Never for an item gone or a token refused (the access was taken away), never for another
    // account's cache, and never right after a sign-in was refused (forceRefresh: that password would
    // be sent again, and an Exchange account locks after a few)
    const cached = !forceRefresh && ours && OP_TRANSIENT.includes(code) ? keychainGet(name) : null;
    if (cached) {
      warn`[daywatch] 1Password could not be read for "${name}" (${code}) — continuing with the cached password`;
      bind();
      return fromCache(cached);
    }
    throw e;
  }
  const creds = splitDomain({ username: read.username || acct.username || acct.email || '', domain: acct.domain || '', password: read.password });
  // the read worked: a cache that cannot be written is said, and the read stands
  try {
    keychainSet(name, creds.password);
    noteCredState(name, { cachedAt: Date.now(), username: creds.username, domain: creds.domain, id: read.identity || identity, failedAt: undefined, failure: undefined, invalid: undefined });
  } catch {
    warn`[daywatch] the password of "${name}" was read from 1Password but could not be cached`;
  }
  return creds;
}

/** The password (and username, when a reference names one) of a 1Password source. */
async function readOnePassword(acct, name, src) {
  const token = src.source === '1password-service' ? serviceToken() : null;
  if (src.password) {
    const password = await opRead(src.password, { token });
    if (!password) throw new OpError('NOT_FOUND', `1Password: the password of account "${name}" is empty — ${OP_FIX.NOT_FOUND}`);
    const username = src.username ? await opRead(src.username, { token }) : '';
    return { password, username };
  }
  if (src.item) {
    // the older shape: the item by its name, then references by IDs from it, once
    const item = await getItem(src.item, { vault: src.vault || null, token });
    const refs = itemRefs(item, { username: !acct.username }); // an account's own username was always the one used
    const password = await opRead(refs.password, { token });
    if (!password) throw new OpError('NOT_FOUND', `1Password item "${item.title}" has no password — ${OP_FIX.NOT_FOUND}`);
    const username = refs.username ? await opRead(refs.username, { token }) : '';
    const now = { source: src.source, ...refs, label: { item: item.title, vault: item.vault.name } };
    // the cache is noted for the references it is read by from now on (or still by the item's name, when not rewritten)
    const identity = migrate(name, src, now) ? credIdentity(acct, now) : credIdentity(acct, src);
    return { password, username, identity };
  }
  throw new Error(`account "${name}": a ${src.source} source needs "password": a secret reference (op://<vault>/<item>/password)`);
}

/**
 * Rewrite an account of the older shape to its references, once: only while
 * it still names that item (a change made meanwhile wins). Its Keychain entry
 * is not touched. A failure is said, not thrown: the password was read.
 */
function migrate(name, was, credentials) {
  let done = false;
  try {
    updateConfig((raw) => {
      const [base, part, ...more] = name.split('/');
      const acct = raw.accounts && Object.hasOwn(raw.accounts, base) ? raw.accounts[base] : null;
      const target = more.length ? null : part === undefined ? acct : part === 'calendar' ? acct?.calendar : null;
      if (!target || typeof target !== 'object') return false;
      const now = credentialsOf(target);
      if (now.source !== was.source || now.password || now.item !== was.item || (now.vault || null) !== (was.vault || null)) return false;
      delete target.onePassword;
      target.credentials = credentials;
      done = true;
    });
  } catch {
    done = false;
    warn`[daywatch] account "${name}": its 1Password item could not be rewritten as a reference (the settings could not be written); it is read by name until then`;
  }
  return done;
}

/**
 * What a listing shows of a 1Password account: the item and vault
 * (names), whether it is a service account's, when it was last read and
 * whether the last read failed. No secret, no reference. null for another source.
 */
export function onePasswordStatus(acct, state = loadState()) {
  const src = credentialsOf(acct);
  if (!isOnePassword(src)) return null;
  const meta = credState(state, acct.name || DEFAULT_ACCOUNT);
  const label = src.label && typeof src.label === 'object' ? src.label : {};
  const out = {
    item: String(label.item || src.item || '').slice(0, 100),
    vault: String(label.vault || src.vault || '').slice(0, 100),
    ...(src.source === '1password-service' ? { service: true } : {}),
    ...(meta.cachedAt ? { readAt: new Date(meta.cachedAt).toISOString() } : {})
  };
  if (meta.failedAt && (!meta.cachedAt || meta.failedAt > meta.cachedAt)) {
    out.failed = true;
    out.failedAt = new Date(meta.failedAt).toISOString();
    out.why = OP_WHY[meta.failure] || 'it could not be read';
  }
  return out;
}

/**
 * Whether a 1Password account's references still name an item and its fields
 * (looked up, never revealed: no secret is read). { ok: true, item, vault,
 * legacy? } or { ok: false, code, why, fix }.
 */
export async function checkOnePassword(acct) {
  const src = credentialsOf(acct);
  try {
    const token = src.source === '1password-service' ? serviceToken() : null;
    if (src.password) {
      const refs = [src.password, ...(src.username ? [src.username] : [])].map(parseRef);
      let item = null;
      for (const r of refs) {
        const it = await getItem(r.item, { vault: r.vault, token });
        if (!hasField(it, r.field)) throw new OpError('NOT_FOUND', `the item "${it.title}" has no field "${r.field}"`);
        item ??= it;
      }
      return { ok: true, item: item.title, vault: item.vault.name };
    }
    if (src.item) {
      const item = await getItem(src.item, { vault: src.vault || null, token });
      itemRefs(item);
      return { ok: true, item: item.title, vault: item.vault.name, legacy: true };
    }
    return { ok: false, code: 'BAD_REF', why: 'no secret reference is set ("password": "op://…")', fix: `daywatch setup ${String(acct.name || '').split('/')[0]}` };
  } catch (e) {
    const code = e?.code || 'ERROR';
    return { ok: false, code, why: OP_WHY[code] || 'it could not be read', fix: OP_FIX[code] || OP_FIX.ERROR };
  }
}
