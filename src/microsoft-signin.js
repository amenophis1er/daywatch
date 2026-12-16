// Microsoft 365 and Outlook.com mailboxes, signed in with Microsoft (they accept no password since Microsoft turned
// basic authentication off): mail over IMAP and SMTP with a token (mailcore's microsoftAuth), through the person's
// own Microsoft app (src/sign-in-apps.js), the tokens kept with the other secrets (microsoft:<account>), never shown.
//
// A sign-in adds the mailbox: who signed in is only known once Microsoft says so, so the account is made of the
// address (its name, its servers) then. Signing in as an address already here as a Microsoft account renews that
// account's sign-in instead. The browser is on this computer: Microsoft answers a one-time server here.

import { microsoftAuth, microsoftServers } from 'mailcore';
import path from 'node:path';
import { HOME_DIR, updateConfig, initConfig, keychainGet, keychainSet, keychainDelete, KEYCHAIN_SERVICE } from './config.js';
import { withFileLock } from './file-lock.js';
import { microsoftApp, noAppError } from './sign-in-apps.js';

export const SIGN_IN_WINDOW_MS = 5 * 60e3;
const key = (account) => `microsoft:${account}`;

/**
 * The tokens of a Microsoft account, as the secrets store keeps them: read and written under one lock across
 * processes (a token renewed by one while another signs in again, or the account is removed).
 */
const LOCK = path.join(HOME_DIR, 'microsoft-tokens');
const read = (account) => { try { return JSON.parse(keychainGet(key(account)) || 'null'); } catch (e) { if (e?.code === 'KEYCHAIN_TIMEOUT') throw e; return null; } }; // (not answered in time: said, not taken for none)
const tokenStore = {
  get: (account) => read(account),
  set: (account, tokens) => withFileLock(LOCK, () => keychainSet(key(account), JSON.stringify(tokens))),
  update: (account, fn) => withFileLock(LOCK, () => {
    const next = fn(read(account));
    if (next !== undefined) keychainSet(key(account), JSON.stringify(next));
    return next;
  }),
};
/** The app's client id, asked each time one is needed; none set up says what to run. */
const client = () => { const app = microsoftApp(); if (!app) throw noAppError('microsoft'); return app; };
export const microsoft = microsoftAuth({ store: tokenStore, client, signInHint: () => 'run: daywatch microsoft-login' });

/**
 * What getCredentials gives mailcore for a Microsoft account: the address, and a token asked for at each connection.
 * `force`: asked again after the server refused one (a session ended before its token did): renewed once, then as usual.
 */
export function microsoftCredentials(acct, { force = false } = {}) {
  const name = acct.name;
  let renew = !!force;
  return { username: acct.email, domain: '', oauth: () => { const f = renew; renew = false; return microsoft.accessToken(name, { force: f }); } };
}

/** An account removed: its tokens go with it. → whether there were any; throws when they could not be removed. */
export function forgetMicrosoft(account) {
  return withFileLock(LOCK, () => keychainDelete(KEYCHAIN_SERVICE, key(account)));
}

/** The domains of Microsoft's own mailboxes: a personal account of another address (a Gmail one) has no mailbox there. */
const OUTLOOK_DOMAIN = /@(outlook|hotmail|live|msn|passport)\.[a-z.]+$/i;

/** The account a signed-in address becomes: its name (free here), its servers, a Microsoft sign-in. */
export function accountFor(email, { personal, label } = {}, accounts = {}) {
  const local = String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'outlook';
  const base = personal ? 'outlook' : (String(email).split('@')[1] || '').split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '') || local;
  let name = base;
  for (let k = 2; Object.hasOwn(accounts, name); k++) name = `${base}${k}`;
  const { imap, smtp } = microsoftServers(!!personal);
  return { name, account: { provider: 'imap', email: String(email).toLowerCase(), ...(label ? { label: String(label).slice(0, 80) } : {}), imap, smtp, credentials: { source: 'microsoft' } } };
}

/**
 * Where a signed-in address would go, or why it cannot: { renew: name } (the account it already is), { add: true },
 * or { refused: reason }. Asked when the account is written.
 */
function placeOf(tokens, accounts = {}) {
  // matched by who signed in (Microsoft's ids, kept with its tokens), never by the address alone: an address can
  // be another sign-in's too. The same address under another Microsoft identity is refused, not replaced.
  const ours = Object.entries(accounts).filter(([, a]) => a?.credentials?.source === 'microsoft');
  const same = ours.find(([n]) => read(n)?.identity && read(n).identity === tokens.identity);
  if (same) return { renew: same[0] };
  if (tokens.personal && !OUTLOOK_DOMAIN.test(tokens.email)) return { refused: `${tokens.email} is a Microsoft account without an Outlook.com mailbox: add it as the mailbox it is (its provider's server), or sign in with your Outlook.com address.` };
  const clash = Object.entries(accounts).find(([, a]) => String(a?.email || '').toLowerCase() === tokens.email);
  if (clash) return { refused: `${tokens.email} is here already (${clash[0]}), signed in another way: remove it first to add it with this Microsoft sign-in.` };
  return { add: true };
}

const reasonOf = (e) => String(e?.message || e || 'the sign-in failed').slice(0, 300);

/**
 * Sign in to Microsoft from this computer and add the mailbox (or renew the sign-in of the account it is).
 * `onUrl(url)`: the page to open (the caller prints it, opens the browser). `port`: the local server's (one a tunnel
 * forwards), any free one otherwise. `signal` (an AbortSignal) cancels it while Microsoft has not answered.
 * → { account, email, renewed }.
 * `opts` are this side's (tests): auth.
 */
export async function signInMicrosoft({ label, port, onUrl = () => {}, signal, timeoutMs = SIGN_IN_WINDOW_MS } = {}, opts = {}) {
  if (!microsoftApp()) throw noAppError('microsoft');
  let where = {};
  if (port !== undefined && port !== null) {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error('the port is a number from 1024 to 65535');
    where = { port: n };
  }
  // the flow stores nothing itself: the tokens are kept below, once the account they are for is known
  const auth = opts.auth ?? microsoftAuth({ store: { get: () => null, set: () => {} }, client });
  let kept = null; // { name, renewed }
  const accept = async (tokens) => {
    let name, renewed = false, stored = false;
    try {
      initConfig();
      // where the tokens go is decided, and they are kept, under the config lock: the account they are for cannot be
      // removed (or replaced by another) in between
      updateConfig((raw) => {
        raw.accounts ??= {};
        const place = placeOf(tokens, raw.accounts);
        if (place.refused) throw new Error(place.refused);
        const made = place.renew ? null : accountFor(tokens.email, { personal: tokens.personal, label }, raw.accounts);
        name = place.renew || made.name;
        renewed = !!place.renew;
        try { tokenStore.set(name, tokens); } catch (e) { throw new Error(`the sign-in could not be kept (${reasonOf(e)})`); }
        stored = true;
        if (renewed) return false;
        raw.accounts[name] = made.account;
        if (!raw.defaultAccount) raw.defaultAccount = name;
      });
      kept = { name, renewed };
      return true;
    } catch (e) {
      // the account could not be written after its tokens were kept: they go again, rather than stay with no account
      if (stored && !renewed) try { forgetMicrosoft(name); } catch { /* the reason below is what matters */ }
      return reasonOf(e);
    }
  };
  const flow = await auth.beginLogin('new', { timeoutMs, appName: 'daywatch', accept, ...where });
  const onAbort = () => flow.cancel();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    onUrl(flow.url);
    const tokens = await flow.done;
    if (!kept) throw new Error('the sign-in was not kept');
    return { account: kept.name, email: tokens.email, renewed: kept.renewed };
  } catch (e) {
    if (e?.code === 'SIGN_IN_TIMEOUT') throw new Error('the sign-in page waited too long: start again');
    if (e?.code === 'SIGN_IN_CANCELLED') throw new Error('the sign-in was stopped');
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
