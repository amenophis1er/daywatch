// What became of a send that failed: refused (nothing left: it may be tried again), or not known (it may have left:
// trying again may send it twice). Taken from what is KNOWN of the failure, in this order:
//
//  0. mailcore's own markers, first (0.4.1 marks every send it makes, on Exchange, IMAP/SMTP and JMAP): code
//     SEND_UNKNOWN (the mail was handed over and the answer lost, or it cannot be told; the code it had before is kept
//     as `priorCode`), and daywatch's own SEND_UNKNOWN (unknownSend below): not known; `sentNothing: true` (nothing
//     was handed over: a sign-in refused, no connection, a draft refused as NOT_A_DRAFT): refused. A SEND_UNKNOWN
//     whose priorCode is a sign-in refused (MAIL_AUTH, EWS_AUTH), a busy server (MAIL_BUSY) or a network error
//     (ECONNREFUSED…) stays not known: mailcore judged it after the mail was on its way, and the table below, which
//     reads `code`, is never asked about it.
//  1. Words that say it may have gone: Exchange's for a SendItem that failed ("It may still have been sent"), JMAP's
//     ("check Sent before sending again"): not known.
//  2. What mailcore does not mark: refused when nothing was handed over, or the server itself said no. A busy server's
//     `unstarted`; a draft-only call refused (NOT_A_DRAFT) or a draft not saved (DRAFT_FLAG_NOT_KEPT); an error
//     mailcore or nodemailer raises before any request (a validation, a setting missing, an id of another account, a
//     sign-in token that could not be had); a sign-in
//     refused; a refusal the server stated (an HTTP 4xx with its answer, an Exchange response code, a JMAP method
//     error, an SMTP 4xx/5xx reply to EHLO, AUTH, MAIL FROM, RCPT TO or DATA, the reply that refuses the message's
//     body, a server that takes no more connections); a connection never made or never ready (refused, no such host,
//     a certificate, nodemailer's CONNECT_TIMEOUT, GREETING_TIMEOUT and UPGRADE_TIMEOUT, a TLS upgrade that failed, a
//     bad greeting).
//  3. Anything else is not known: an HTTP 5xx (the gateway in front of Exchange or Google may answer 502 once the
//     server took the request), a connection that broke or timed out once the request or the body was on its way
//     (nodemailer's SOCKET_TIMEOUT, ECONNRESET, a fetch's own timeout), and every error not recognised above. "Not
//     sent" is never said without a reason from list 2.

import { isAuthError } from 'mailcore';

/** Exit code of a command whose send may have gone: not 1, which a script may take for "try again". */
export const SEND_UNKNOWN_EXIT = 4;

// what Exchange (mailcore's ews.js) and JMAP (jmap.js) say of a send that may have gone
const MAY_HAVE_GONE = /may (still )?have been sent|may have sent it|check sent before sending again|look in sent before trying again/i;

// a connection never made, or never secured: nothing was handed over (a code of Node, undici or the TLS layer)
const NEVER_CONNECTED = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENETDOWN', 'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'HOSTNAME_MISMATCH'
]);
// nodemailer's stages before anything of the message is handed over (its timeoutType: the code is ETIMEDOUT for all)
const SETUP_TIMEOUTS = new Set(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT']);
// nodemailer's codes for a failure before the connection was ready or before the message: DNS, TLS, a sign-in, REQUIRETLS
const NODEMAILER_BEFORE = new Set(['EDNS', 'ETLS', 'EAUTH', 'ENOAUTH', 'EOAUTH2', 'EREQUIRETLS']);
// the SMTP commands whose 4xx/5xx reply refuses the message before (or instead of) taking it
const SMTP_REFUSING = /^(EHLO|HELO|LHLO|STARTTLS|AUTH\b.*|MAIL FROM|RCPT TO|DATA|RSET)$/;
// mailcore's codes for what is refused before any request (no mail, no calendar, an unsafe address, the cache key, no
// app), or for a server that takes no more connections
const REFUSED_CODES = new Set(['NO_MAIL', 'NO_CALENDAR', 'JMAP_UNSAFE', 'CACHE_KEY', 'NO_APP', 'MAIL_BUSY', 'NOT_A_DRAFT', 'DRAFT_FLAG_NOT_KEPT']);
/** mailcore's refusals of a draft: not a draft (nothing done), or a server that keeps no draft flag (nothing saved). */
const DRAFT_REFUSALS = new Set(['NOT_A_DRAFT', 'DRAFT_FLAG_NOT_KEPT']);
// a sign-in token that could not be had: raised before the request it was for (its own status is not that request's)
const TOKEN_FAILED = /^(Google token endpoint answered|Microsoft answered \d{3}:|Google refused the app's OAuth client|no sign-in token for now)/;
// mailcore's words for what it refuses before any request (a validation, a setting), or for a refusal its server stated
// in words of its own (Google's 403 rate limit, 404 and 412; CalDAV's 403 and 412; SMTP AUTH turned off)
const REFUSED_WORDS = new RegExp([
  /^(createEvent|updateEvent|updateDraft|sendItem|getFreeBusy): /,
  /^invalid date: /, /^response must be accept, tentative or decline/, /is not an invitation addressed to this account/,
  /^that event is not a meeting invitation/, /^not a Google event id/, /^unknown folder "/, /^no "[^"]+" (folder|mailbox) on this/,
  /^account "[^"]*"(: | \(| holds no mail| has no calendar)/, /^unknown account "/, /^no accounts configured/,
  /^several (calendar )?accounts/, /^no calendar account configured/, /^no calendar named "/, /^unknown calendar id/,
  /^no calendar to write to/, /^events can only be created in your own calendars/, /^message \S+ belongs to account/,
  /^cannot (resolve my own address|tell my own address|tell the Google address)/, /^set "email" on the/,
  /^this JMAP account cannot send/, /^the JMAP server has no identity to send as/, /^calendar servers are reached over HTTPS only/,
  /^the server sent us to /, /^no password for account/, /^Google calendar: no (OAuth client|token store)/, /needs an access token source/,
  /^sending is turned off for this mailbox by its organisation/, /^Google is rate-limiting /, /^Google has no .*\(404\)$/,
  /since it was read — fetch it again$/, /^the calendar server refused /, /^that event is no longer in the calendar/
].map((r) => r.source).join('|'));
// an HTTP status in mailcore's words: Exchange ("EWS HTTP 502: …"), JMAP ("host answered HTTP 502"), CalDAV ("the
// server answered 502 when saving the event"), Google ("Google answered 502 for that change")
const HTTP_WORDS = /^EWS HTTP (\d{3})\b|\banswered (?:HTTP )?(\d{3})\b/;
// an Exchange response code that may come after the server acted (as a 5xx would)
const EWS_UNKNOWN = /InternalServerError|Timeout|Transient/i;

/** The HTTP status a failure carries (a property, else mailcore's words), or 0. */
function httpStatus(e, text) {
  const n = Number(e.status ?? e.statusCode);
  if (Number.isInteger(n) && n >= 100 && n < 600) return n;
  const m = HTTP_WORDS.exec(text);
  return m ? Number(m[1] || m[2]) : 0;
}

/** Whether a connection was never made or never secured (this error, or one it was made of). */
function neverConnected(e, depth = 0) {
  if (!e || typeof e !== 'object' || depth > 4) return false;
  for (const c of [e.code, e.originalCode]) {
    const s = String(c || '');
    if (NEVER_CONNECTED.has(s) || /^(CERT_|ERR_TLS_CERT|ERR_SSL_)/.test(s)) return true;
  }
  return neverConnected(e.cause, depth + 1);
}

/**
 * Whether a send (or a calendar change that mails someone) that threw is known to have sent nothing: only for a reason
 * of list 2 above. Every error not recognised is not known (sendOutcomeUnknown).
 */
export function sentNothing(e) {
  if (!e || typeof e !== 'object') return false;
  const text = String(e.message ?? '');
  // 0. mailcore's own markers (or daywatch's SEND_UNKNOWN): it may have gone; nothing was handed over
  if (e.code === 'SEND_UNKNOWN') return false;
  if (e.sentNothing === true) return true;
  // 1. words that say it may have gone
  if (MAY_HAVE_GONE.test(text)) return false;
  // 2. a busy server that took nothing; a sign-in refused or not had; a draft refused
  if (e.unstarted === true) return true;
  if (isAuthError(e) || REFUSED_CODES.has(e.code) || TOKEN_FAILED.test(text)) return true;
  // a server's status: a 4xx is its refusal; a 5xx (a gateway's 502 included) may come after the server acted
  const status = httpStatus(e, text);
  if (status >= 500) return false;
  if (status >= 400) return true;
  if (e.jmapType) return true; // a JMAP method error: the server refused that call
  if (e.ewsCode) return !EWS_UNKNOWN.test(String(e.ewsCode)); // an Exchange response that says Error, at HTTP 200
  // nodemailer (SMTP): the stage it failed at
  if (e.timeoutType) return SETUP_TIMEOUTS.has(e.timeoutType); // (SOCKET_TIMEOUT: the session was under way)
  if (NODEMAILER_BEFORE.has(e.code)) return true;
  if (e.responseCode >= 400 && (SMTP_REFUSING.test(String(e.command || '')) || e.code === 'EENVELOPE' || e.code === 'EMESSAGE')) return true;
  if ((e.code === 'EENVELOPE' || e.code === 'EMESSAGE') && !e.responseCode) return true; // checked by nodemailer, nothing asked
  if (e.command === 'API' && e.code !== 'ESTREAM') return true; // refused by nodemailer itself before a command was sent
  if (e.code === 'EPROTOCOL' && (/^(EHLO|HELO|LHLO)$/.test(String(e.command || '')) || /^Invalid greeting/.test(text))) return true;
  if (neverConnected(e)) return true;
  // what mailcore refuses before any request, or a refusal its server stated in words
  if (REFUSED_WORDS.test(text)) return true;
  // 3. anything else: not known
  return false;
}

/**
 * Whether mailcore refused a draft: not a draft (NOT_A_DRAFT: nothing changed, sent or deleted) or a server that keeps
 * no draft flag (DRAFT_FLAG_NOT_KEPT: nothing saved). Never tried again: the same call is refused the same way.
 */
export function draftRefused(e) {
  return !!e && typeof e === 'object' && DRAFT_REFUSALS.has(e.code);
}

/** Whether a send (or a calendar change that mails someone) that threw may nonetheless have gone. */
export function sendOutcomeUnknown(e) {
  if (!e) return false;
  return !sentNothing(e);
}

/** The error a command throws for it: its message says it may have gone, exit code SEND_UNKNOWN_EXIT. */
export function unknownSend(said, cause) {
  return Object.assign(new Error(`${said} (${String(cause?.message ?? cause).split('\n')[0]})`, { cause }), { code: 'SEND_UNKNOWN', exitCode: SEND_UNKNOWN_EXIT });
}
