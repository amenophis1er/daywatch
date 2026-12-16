// The sign-in apps the person brings: daywatch ships with none. A Google calendar (and its contacts) or a Microsoft
// 365 / Outlook.com mailbox is signed in to through an app the person registered themselves, at Google Cloud or in
// Microsoft Entra (README, "Bring your own sign-in app"), and gave daywatch with `daywatch app`.
//
// config.json keeps each app's client id, and nothing else:
//
//   "google":    { "clientId": "1234-abc.apps.googleusercontent.com" }
//   "microsoft": { "clientId": "00000000-0000-0000-0000-000000000000" }
//
// A Google Desktop client's secret (Google's token endpoint asks for it, though it says such a secret is not
// confidential) is kept with the other secrets (service daywatch, account app:google:<client id>), never in
// config.json, and never printed: kept under the id it belongs to, and read by the id config.json names, a secret is
// never paired with another app's id, whatever was cut short or done at once. A Microsoft app is a public client: it
// has no secret.

import { initConfig, loadConfig, updateConfig, keychainRead, keychainWrite, keychainDelete, KEYCHAIN_SERVICE } from './config.js';

export const APP_KINDS = ['google', 'microsoft'];
/** Where a Google app's secret is kept: the secrets store, under daywatch's service, by the app's client id. */
export const googleSecretAccount = (clientId) => `app:google:${clientId}`;
const readSecret = (clientId) => keychainRead(KEYCHAIN_SERVICE, googleSecretAccount(clientId));
/** The README's section on registering an app. */
export const APP_HELP = 'README.md, "Bring your own sign-in app"';

const GOOGLE_ID = /^[A-Za-z0-9-]{1,200}\.apps\.googleusercontent\.com$/;
const MICROSOFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeConfig() { try { return loadConfig(); } catch { return { accounts: {} }; } }
const idOf = (config, kind) => {
  const v = config?.[kind]?.clientId;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/** The Google app: { clientId, clientSecret } (the secret read from the secrets store, '' when none), or null. */
export function googleApp(config = safeConfig()) {
  const clientId = idOf(config, 'google');
  if (!clientId) return null;
  return { clientId, clientSecret: readSecret(clientId) || '' };
}

/** The Microsoft app: { clientId }, or null. */
export function microsoftApp(config = safeConfig()) {
  const clientId = idOf(config, 'microsoft');
  return clientId ? { clientId } : null;
}

/** What is set up, without a secret: { google: { clientId, secret } | null, microsoft: { clientId } | null }. */
export function appStatus(config = safeConfig()) {
  const g = idOf(config, 'google');
  const m = idOf(config, 'microsoft');
  return {
    google: g ? { clientId: g, secret: readSecret(g) !== null } : null,
    microsoft: m ? { clientId: m } : null
  };
}

/** What to run when no app is set up, in a few lines. */
export function noAppMessage(kind) {
  const how = kind === 'google'
    ? 'daywatch app google --client-id <id>.apps.googleusercontent.com --client-secret-stdin'
    : 'daywatch app microsoft --client-id <application id>';
  return `no ${kind === 'google' ? 'Google' : 'Microsoft'} sign-in app is set up: daywatch ships with none.\nRegister your own (${APP_HELP}), then run:\n  ${how}`;
}
export const noAppError = (kind) => Object.assign(new Error(noAppMessage(kind)), { code: 'NO_APP' });

/**
 * Set up an app: its client id in config.json; a Google app's secret (when given) in the secrets store, under that id.
 * All of it under the config lock, one update at a time; the secret of the id before is removed once the new id is
 * written. → { kind, clientId, secret: 'stored' | 'kept' | 'dropped' | 'none' }.
 */
export function setApp(kind, { clientId, clientSecret } = {}) {
  if (!APP_KINDS.includes(kind)) throw new Error(`the sign-in apps are ${APP_KINDS.join(' and ')}`);
  const id = String(clientId ?? '').trim();
  if (kind === 'google' && !GOOGLE_ID.test(id)) throw new Error('a Google client id ends in .apps.googleusercontent.com (Google Cloud console, APIs & Services, Credentials: a Desktop app client)');
  if (kind === 'microsoft' && !MICROSOFT_ID.test(id)) throw new Error('a Microsoft client id is the app\'s "Application (client) ID": 8-4-4-4-12 hexadecimal digits');
  if (kind === 'microsoft' && clientSecret !== undefined) throw new Error('a Microsoft app signs in as a public client: it takes no secret');
  const secret = clientSecret === undefined ? undefined : String(clientSecret); // as given: one with a space in it is refused, not altered
  if (secret !== undefined && !secret) throw new Error('no client secret was given');
  if (secret !== undefined && /\s/.test(secret)) throw new Error('a client secret is one word');

  initConfig();
  let said = 'none';
  let before = null;
  let wrote = false; // a secret written for this id that was not there before: removed again if config.json is not
  try {
    updateConfig((raw) => {
      before = idOf(raw, kind);
      if (kind === 'google') {
        const had = readSecret(id) !== null;
        if (secret !== undefined) { wrote = !had; keychainWrite(KEYCHAIN_SERVICE, googleSecretAccount(id), secret); said = 'stored'; }
        else if (had) said = 'kept';
        else if (before && before !== id && readSecret(before) !== null) said = 'dropped';
      }
      // (a secret written into the file by hand is not kept there: it is never read from it)
      raw[kind] = { clientId: id };
    });
  } catch (e) {
    if (wrote) try { keychainDelete(KEYCHAIN_SERVICE, googleSecretAccount(id)); } catch { /* an id not configured: never read */ }
    throw e;
  }
  // the app before is not this one any more: its secret goes, under the config lock again (once config.json names the
  // new id: not before it is written), and only while config.json does not name that app again (changed back meanwhile)
  if (kind === 'google' && before && before !== id) {
    try {
      updateConfig((raw) => {
        if (idOf(raw, 'google') !== before) keychainDelete(KEYCHAIN_SERVICE, googleSecretAccount(before));
        return false;
      });
    } catch { /* an id not configured: never read */ }
  }
  return { kind, clientId: id, secret: said };
}

/** Forget an app: its id, and its secret. → whether there was one. */
export function removeApp(kind) {
  if (!APP_KINDS.includes(kind)) throw new Error(`the sign-in apps are ${APP_KINDS.join(' and ')}`);
  let had = false;
  try {
    updateConfig((raw) => {
      const id = idOf(raw, kind);
      if (kind === 'google' && id) had = keychainDelete(KEYCHAIN_SERVICE, googleSecretAccount(id)) || had;
      if (!Object.hasOwn(raw, kind)) return false;
      delete raw[kind];
      had = true;
    });
  } catch (e) {
    if (!/No config at/.test(e.message)) throw e;
  }
  return had;
}
