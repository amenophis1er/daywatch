// What a Google sign-in asks for, what stored Google tokens allow, and which Google account signed in. The sign-in
// itself is mailcore's (PKCE S256, a loopback server on 127.0.0.1 at a port of the system's choosing, the state
// checked, one answer, closed after it or after the wait), through the person's own Google app (src/sign-in-apps.js);
// src/core.js loginGoogle starts it.

import { GOOGLE_SCOPES, GOOGLE_CONTACTS_SCOPES, contactsAllowed, grantedScopes, googleAccountAddress } from 'mailcore';
import { keychainGet } from './config.js';

/** What daywatch asks Google for: the calendar, and reading the contacts (one's own and "other contacts"). */
export const SIGN_IN_SCOPES = [...GOOGLE_SCOPES, ...GOOGLE_CONTACTS_SCOPES];
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}$/;
/** A scope by its short name: "calendar.events", "contacts.other.readonly". */
const short = (scope) => scope.replace('https://www.googleapis.com/auth/', '');

/**
 * What stored Google tokens allow: { state, calendar, contacts, missing?, email?, signedInAt? }.
 * The calendar counts only with every calendar scope (events, the calendar list, the calendars — which also say
 * which account signed in — and free/busy); contacts with the contacts (read only or not) and the other contacts.
 * `missing`: the scopes asked for and not granted (short names). state: 'signed-in' (both), 'calendar-only',
 * 'no-calendar' (the calendar not fully allowed), 'expired' (Google refused to renew it), 'not-signed-in'.
 * `email`: the Google address it signed in as, when it was read.
 */
export function googleAccess(tokens) {
  if (!tokens?.refresh_token) return { state: 'not-signed-in', calendar: false, contacts: false };
  const scopes = grantedScopes(tokens);
  const known = scopes.length > 0;
  const has = (s) => scopes.includes(s);
  const calendar = known ? GOOGLE_SCOPES.every(has) : true;
  const contacts = known && contactsAllowed(scopes).read;
  const missing = known ? SIGN_IN_SCOPES.filter((s) => !has(s)).map(short) : [];
  const more = {
    ...(missing.length ? { missing } : {}),
    ...(typeof tokens.email === 'string' && EMAIL.test(tokens.email) ? { email: tokens.email } : {}),
    ...(typeof tokens.signed_in_at === 'string' ? { signedInAt: tokens.signed_in_at } : {})
  };
  if (tokens.refused_at) return { state: 'expired', calendar, contacts, ...more };
  return { state: calendar ? (contacts ? 'signed-in' : 'calendar-only') : 'no-calendar', calendar, contacts, ...more };
}

/** An account's Google access, read from the secrets store (no secret leaves here). */
export function googleAccessOf(account) {
  let tokens = null;
  try { tokens = JSON.parse(keychainGet(`google:${account}`) || 'null'); } catch (e) { if (e.code === 'KEYCHAIN_TIMEOUT') throw e; tokens = null; } // (a read not answered in time is not "not signed in")
  return googleAccess(tokens);
}

/** What an account's Google access says, in a few words: "calendar, contacts", "calendar only", … */
export function accessWords(access) {
  const not = access.missing?.length ? ` (not allowed: ${access.missing.join(', ')})` : '';
  return {
    'signed-in': 'calendar, contacts',
    'calendar-only': `calendar only${not}`,
    'no-calendar': `calendar not fully allowed${not}`,
    expired: 'sign-in expired',
    'not-signed-in': 'not signed in'
  }[access.state];
}

const lower = (v) => String(v || '').trim().toLowerCase();

/**
 * Which Google account a sign-in is for, before its tokens are kept: the
 * address of its primary calendar, which must be the account's own address
 * (`expected`, any case) when it has one. → { email } (null when unknown and
 * none expected), or why not (a string).
 */
export async function identity(tokens, expected, { signal } = {}) {
  const signedInAs = await googleAccountAddress(tokens.access_token, { signal });
  if (expected) {
    if (!signedInAs) return `Google did not say which account signed in (the calendar was not fully allowed). Sign in with ${expected} and tick all calendar permissions.`;
    if (lower(signedInAs) !== lower(expected)) return `You signed in to Google as ${signedInAs}; this account is ${expected}. Sign in with ${expected}.`;
  }
  return { email: signedInAs };
}

/** The accept of a sign-in from the command line: the identity check alone; the Google address kept beside the tokens. */
export function acceptFor(expected) {
  return async (tokens, ctx) => {
    const who = await identity(tokens, expected, ctx);
    return typeof who === 'string' ? who : who.email ? { email: who.email } : true;
  };
}
