// What a failed send is taken for (src/send-outcome.js): "not sent" only for a reason known (mailcore's marker that
// nothing was sent, a refusal the server stated, a failure before anything was handed over), "may have been sent" for
// everything else, an error not recognised included. Each error is made in the shape mailcore 0.4.1 or nodemailer
// throws it (node_modules/mailcore/src: ews.js, ews-util.js, jmap.js, imap.js, cal-google.js, cal-caldav.js,
// google-auth.js; nodemailer/dist/cjs/smtp-connection), or as Node and its fetch throw it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { sendOutcomeUnknown, sentNothing, draftRefused } from '../src/send-outcome.js';

const err = (message, props = {}) => Object.assign(new Error(message), props);
/** A nodemailer error as its _formatError leaves it: code, the response appended, responseCode, command. */
const smtp = (message, code, command, response) => err(response ? `${message}: ${response}` : message, {
  code, command, ...(response ? { response, responseCode: Number(response.slice(0, 3)) } : {})
});
const fetchFailed = (code) => err('fetch failed', { cause: err(`connect ${code}`, { code }) });

const NOT_SENT = [
  // mailcore 0.4.1's marker, first: sentNothing wins over daywatch's table (each of these would be "may have been sent"
  // by its code or words alone)
  ['IMAP: sentNothing on a timeout mailcore knows came before DATA', err('Timeout', { code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT', command: 'CONN', sentNothing: true })],
  ['EWS: sentNothing on a reset before the request (sendFailure)', err('socket hang up', { code: 'ECONNRESET', sentNothing: true })],
  ['IMAP: sentNothing on an error of no known kind before the submission', err('server busy', { sentNothing: true })],
  ['JMAP: sentNothing on a 5xx while the draft was read (nothing submitted)', err('api.example.invalid answered HTTP 502: Bad Gateway', { status: 502, sentNothing: true })],
  // a draft refused by mailcore: nothing changed, sent or deleted (sentNothing), or nothing saved
  ['core: NOT_A_DRAFT (sentNothing)', err('not a draft: work:1', { code: 'NOT_A_DRAFT', sentNothing: true })],
  ['EWS: NOT_A_DRAFT, the change key refused (sentNothing)', err('not a draft (it changed or left Drafts meanwhile; SendItem: ErrorIrresolvableConflict): work:AAMk', { code: 'NOT_A_DRAFT', sentNothing: true, ewsCode: 'ErrorIrresolvableConflict' })],
  ['NOT_A_DRAFT in daywatch\'s words, without the marker', err('this is not a draft, so nothing was changed, sent or deleted (not a draft: work:1)', { code: 'NOT_A_DRAFT' })],
  ['IMAP: DRAFT_FLAG_NOT_KEPT (no draft saved)', err('the mail server does not keep the draft flag (\\Draft) in its Drafts folder (Drafts): no draft was saved, and an existing one is left as it was', { code: 'DRAFT_FLAG_NOT_KEPT' })],
  // mailcore's explicit marker, and what it raises before a request
  ['JMAP: sentNothing (a host that could not be found)', err('api.example.invalid could not be found (ENOTFOUND)', { code: 'MAIL_NETWORK', sentNothing: true })],
  ['JMAP: an unsafe address (JMAP_UNSAFE, sentNothing)', err('api.example.invalid is at a private address (192.0.2.1); the API key is not sent there', { code: 'JMAP_UNSAFE', sentNothing: true })],
  ['IMAP: a busy server, nothing asked (MAIL_BUSY unstarted)', err('the mail server takes no more connections for this account just now', { code: 'MAIL_BUSY', unstarted: true })],
  ['SMTP: a busy server (MAIL_BUSY)', err('the mail server takes no more connections for this account just now (421 too many connections)', { code: 'MAIL_BUSY', command: 'CONN' })],
  ['local: sendItem with no recipients', err('sendItem: the draft has no recipients')],
  ['local: createEvent validation', err('createEvent: subject is required')],
  ['local: no SMTP host', err('account "work": smtp.host is not set — sending needs SMTP')],
  ['local: unknown account', err('unknown account "nope" — configured: work')],
  ['local: no calendar (NO_CALENDAR)', err('account "home" has no calendar (Exchange, CalDAV or Google accounts do)', { code: 'NO_CALENDAR' })],
  ['local: not a meeting invitation', err('that event is not a meeting invitation')],
  ['local: no sign-in token (before the request)', err('no sign-in token for now (offline)', { code: 'MAIL_NETWORK' })],
  ['token: Google token endpoint 503 (the request never made)', err('Google token endpoint answered 503: backendError')],
  // a sign-in refused
  ['EWS: 401 (EWS_AUTH)', err('EWS authentication failed (401) — the cached password is likely stale.', { code: 'EWS_AUTH' })],
  ['JMAP: 401 (MAIL_AUTH)', err('api.example.invalid refused the API key (HTTP 401)', { code: 'MAIL_AUTH', status: 401 })],
  ['Google: 401 (MAIL_AUTH)', err('Google no longer accepts the sign-in for "cal"', { code: 'MAIL_AUTH' })],
  ['SMTP: EAUTH tagged MAIL_AUTH', smtp('Invalid login', 'MAIL_AUTH', 'AUTH PLAIN', '535 5.7.8 Authentication failed')],
  ['SMTP: EAUTH as nodemailer throws it', smtp('Invalid login', 'EAUTH', 'AUTH LOGIN', '535 5.7.8 Authentication failed')],
  ['SMTP: SMTP AUTH turned off (5.7.139, mailcore\'s words)', err('sending is turned off for this mailbox by its organisation (SMTP AUTH): its administrator can turn it on; the draft is kept')],
  // a refusal the server stated
  ['EWS: HTTP 400 with its fault', err('EWS HTTP 400: <s:Fault><faultstring>The request failed schema validation</faultstring></s:Fault>')],
  ['EWS: HTTP 403', err('EWS HTTP 403: Forbidden')],
  ['EWS: a response code (ResponseClass Error, HTTP 200)', err('CreateItem: Error — Access is denied.', { ewsCode: 'ErrorAccessDenied' })],
  ['JMAP: HTTP 400 (status)', err('api.example.invalid answered HTTP 400: invalidArguments', { status: 400 })],
  ['JMAP: a method error (jmapType)', err('the JMAP server refused EmailSubmission/set: forbiddenFrom', { jmapType: 'forbiddenFrom' })],
  ['Google: HTTP 400 with its error', err('Google answered 400 for the new event (invalid): Invalid attendee email.')],
  ['Google: 403 rate limit', err('Google is rate-limiting that change — try again shortly')],
  ['Google: 404', err('Google has no that event (404)')],
  ['Google: 412', err('the event changed on Google since it was read — fetch it again')],
  ['CalDAV: 403 precondition', err('the calendar server refused PUT (403: valid-calendar-data) — a precondition failed, a read-only calendar, or a sign-in the server does not accept')],
  ['CalDAV: 412', err('the event changed in the calendar since it was read — fetch it again')],
  ['CalDAV: HTTP 409 when saving', err('the server answered 409 when saving the event')],
  ['SMTP: RCPT TO refused (all recipients)', smtp('Can\'t send mail - all recipients were rejected', 'EENVELOPE', 'RCPT TO', '550 5.1.1 recipient unknown')],
  ['SMTP: MAIL FROM refused', smtp('Mail command failed', 'EENVELOPE', 'MAIL FROM', '553 5.7.1 sender not allowed')],
  ['SMTP: DATA refused before the body', smtp('Data command failed', 'EENVELOPE', 'DATA', '554 5.5.1 no valid recipients')],
  ['SMTP: the body refused (final reply 5xx)', smtp('Message failed', 'EMESSAGE', 'DATA', '552 5.3.4 message too big')],
  ['SMTP: EHLO refused (server terminates)', smtp('Server terminates connection. response=554 go away', 'ECONNECTION', 'EHLO', '554 go away')],
  ['SMTP: a 4xx to RCPT TO (greylisted)', smtp('Recipient command failed', 'EENVELOPE', 'RCPT TO', '451 4.7.1 try again later')],
  ['SMTP: an invalid greeting', smtp('Invalid greeting. response=554 no SMTP service here', 'EPROTOCOL', 'CONN', '554 no SMTP service here')],
  ['the stand-in\'s refusal (550, EENVELOPE)', err('550 5.1.1 recipient refused', { responseCode: 550, code: 'EENVELOPE' })],
  // nodemailer: refused by itself, before any command
  ['SMTP: no recipients (EENVELOPE, API)', smtp('No recipients defined', 'EENVELOPE', 'API')],
  ['SMTP: too large (EMESSAGE, MAIL FROM, no reply)', smtp('Message size larger than allowed 1000', 'EMESSAGE', 'MAIL FROM')],
  ['SMTP: REQUIRETLS not offered', smtp('Server does not support REQUIRETLS extension (RFC 8689)', 'EREQUIRETLS', 'MAIL FROM')],
  // never connected, or never ready: nothing handed over
  ['SMTP: CONNECT_TIMEOUT', err('Connection timeout', { code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT', command: 'CONN' })],
  ['SMTP: GREETING_TIMEOUT', err('Greeting never received', { code: 'ETIMEDOUT', timeoutType: 'GREETING_TIMEOUT', command: 'CONN' })],
  ['SMTP: UPGRADE_TIMEOUT', err('TLS handshake timed out', { code: 'ETIMEDOUT', timeoutType: 'UPGRADE_TIMEOUT', command: 'CONN' })],
  ['SMTP: connection refused (ESOCKET, originalCode)', err('connect ECONNREFUSED 127.0.0.1:587', { code: 'ESOCKET', originalCode: 'ECONNREFUSED', command: 'CONN' })],
  ['SMTP: DNS (EDNS)', err('getaddrinfo ENOTFOUND smtp.example.invalid', { code: 'EDNS', originalCode: 'ENOTFOUND', command: 'CONN' })],
  ['SMTP: STARTTLS failed (ETLS)', smtp('Error upgrading connection with STARTTLS', 'ETLS', 'STARTTLS', '454 4.7.0 TLS not available')],
  ['SMTP: closed during the TLS upgrade (ETLS)', err('Connection closed unexpectedly', { code: 'ETLS', command: 'CONN' })],
  ['SMTP: a certificate refused (ESOCKET)', err('certificate has expired', { code: 'ESOCKET', originalCode: 'CERT_HAS_EXPIRED', command: 'CONN' })],
  ['EWS: connection refused (httpntlm)', err('connect ECONNREFUSED 192.0.2.2:443', { code: 'ECONNREFUSED' })],
  ['Google/CalDAV: fetch failed, connection refused', fetchFailed('ECONNREFUSED')],
  ['Google/CalDAV: fetch failed, no such host', fetchFailed('ENOTFOUND')],
  ['Google/CalDAV: fetch failed, connect timeout (undici)', fetchFailed('UND_ERR_CONNECT_TIMEOUT')],
  ['Google/CalDAV: fetch failed, a self-signed certificate', fetchFailed('DEPTH_ZERO_SELF_SIGNED_CERT')]
];

const MAY_HAVE_GONE = [
  // mailcore 0.4.1's SEND_UNKNOWN, first: whatever the code it replaced (priorCode) and whatever its words, a sign-in
  // refused, a busy server or a network error included (each of which daywatch's table alone would take for "not sent")
  ['IMAP: SEND_UNKNOWN, priorCode MAIL_AUTH', err('Invalid login: 535 5.7.8 Authentication failed', { code: 'SEND_UNKNOWN', priorCode: 'MAIL_AUTH', command: 'AUTH PLAIN', responseCode: 535 })],
  ['EWS: SEND_UNKNOWN, priorCode EWS_AUTH', err('EWS authentication failed (401) — the cached password is likely stale.', { code: 'SEND_UNKNOWN', priorCode: 'EWS_AUTH' })],
  ['IMAP: SEND_UNKNOWN, priorCode MAIL_BUSY', err('the mail server takes no more connections for this account just now', { code: 'SEND_UNKNOWN', priorCode: 'MAIL_BUSY' })],
  ['IMAP: SEND_UNKNOWN, priorCode ECONNREFUSED', err('connect ECONNREFUSED 127.0.0.1:587', { code: 'SEND_UNKNOWN', priorCode: 'ECONNREFUSED', originalCode: 'ECONNREFUSED', command: 'CONN' })],
  ['IMAP: SEND_UNKNOWN, priorCode EENVELOPE with a 550', Object.assign(smtp('Can\'t send mail - all recipients were rejected', 'SEND_UNKNOWN', 'RCPT TO', '550 5.1.1 recipient unknown'), { priorCode: 'EENVELOPE' })],
  ['EWS: SEND_UNKNOWN on an HTTP 4xx (status)', err('EWS HTTP 403: Forbidden', { code: 'SEND_UNKNOWN', status: 403 })],
  ['SEND_UNKNOWN carrying sentNothing too (the code wins)', err('may have gone', { code: 'SEND_UNKNOWN', sentNothing: true })],
  // mailcore says so
  ['JMAP: SEND_UNKNOWN', err('the server may have sent it: check Sent before sending again', { code: 'SEND_UNKNOWN', cause: err('socket hang up', { code: 'ECONNRESET' }) })],
  ['JMAP: SEND_UNKNOWN even of a refused connection (mailcore\'s word wins)', err('the server may have sent it: check Sent before sending again', { code: 'SEND_UNKNOWN', cause: fetchFailed('ECONNREFUSED') })],
  ['EWS: SendItem failed ("It may still have been sent")', err('SendItem: Error — ErrorInternalServerError. It may still have been sent: look in Sent before trying again.')],
  ['daywatch: its own SEND_UNKNOWN', err('may have been sent: check Sent before sending again (socket hang up)', { code: 'SEND_UNKNOWN', exitCode: 4 })],
  // an HTTP 5xx on a request that submits
  ['EWS: HTTP 502 (a gateway, the mail maybe taken)', err('EWS HTTP 502: <html><body>502 Bad Gateway</body></html>')],
  ['EWS: HTTP 503', err('EWS HTTP 503: Service Unavailable')],
  ['EWS: HTTP 500', err('EWS HTTP 500: <s:Fault>…</s:Fault>')],
  ['EWS: HTTP 504', err('EWS HTTP 504: Gateway Time-out')],
  ['EWS: ErrorInternalServerError (HTTP 200)', err('CreateItem: Error — An internal server error occurred.', { ewsCode: 'ErrorInternalServerError' })],
  ['JMAP: HTTP 502 (status)', err('api.example.invalid answered HTTP 502: Bad Gateway', { status: 502 })],
  ['Google: HTTP 502', err('Google answered 502 for that change')],
  ['Google: HTTP 503 with its reason', err('Google answered 503 for the new event (backendError): The service is currently unavailable.')],
  ['CalDAV: HTTP 502 when saving', err('the server answered 502 when saving the change')],
  // a timeout or a dropped connection after the request or the body was handed over
  ['SMTP: SOCKET_TIMEOUT (in session)', err('Timeout', { code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT', command: 'CONN' })],
  ['SMTP: connection closed unexpectedly', err('Connection closed unexpectedly', { code: 'ECONNECTION', command: 'CONN' })],
  ['SMTP: closed with a 421 mid-session', smtp('Connection closed unexpectedly', 'ECONNECTION', 'CONN', '421 4.4.2 timeout exceeded')],
  ['SMTP: a socket reset (ESOCKET, ECONNRESET)', err('read ECONNRESET', { code: 'ESOCKET', originalCode: 'ECONNRESET', command: 'CONN' })],
  ['SMTP: the message stream failed (ESTREAM)', err('stream error', { code: 'ESTREAM', command: 'API' })],
  ['SMTP: a protocol error mid-session', smtp('Unexpected Response', 'EPROTOCOL', 'CONN', '250 what')],
  ['EWS: socket hang up (httpntlm)', err('socket hang up', { code: 'ECONNRESET' })],
  ['EWS: ETIMEDOUT (httpntlm)', err('read ETIMEDOUT', { code: 'ETIMEDOUT' })],
  ['EWS: EPIPE', err('write EPIPE', { code: 'EPIPE' })],
  ['Google/CalDAV: the fetch\'s own timeout', Object.assign(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))],
  ['an abort', Object.assign(new DOMException('This operation was aborted', 'AbortError'))],
  ['Google/CalDAV: fetch failed, the socket closed (undici)', fetchFailed('UND_ERR_SOCKET')],
  ['Google/CalDAV: fetch failed, a reset', fetchFailed('ECONNRESET')],
  ['JMAP: could not be reached, mid-request (MAIL_NETWORK)', err('api.example.invalid could not be reached (other side closed)', { code: 'MAIL_NETWORK', cause: fetchFailed('UND_ERR_SOCKET') })],
  // anything not recognised
  ['not recognised: a bare error', err('server busy')],
  ['not recognised: a TypeError', new TypeError('Cannot read properties of undefined (reading \'x\')')],
  ['not recognised: a string thrown', 'something went wrong'],
  ['not recognised: an object without a message', {}]
];

test('send outcome: each shape known to send nothing is "not sent"', () => {
  for (const [name, e] of NOT_SENT) {
    assert.equal(sentNothing(e), true, name);
    assert.equal(sendOutcomeUnknown(e), false, name);
  }
});

test('send outcome: an HTTP 5xx, a timeout or a dropped connection once handed over, mailcore\'s SEND_UNKNOWN and anything not recognised are "may have been sent"', () => {
  for (const [name, e] of MAY_HAVE_GONE) {
    assert.equal(sendOutcomeUnknown(e), true, name);
    assert.equal(sentNothing(e), false, name);
  }
});

test('send outcome: mailcore\'s refusals of a draft (NOT_A_DRAFT, DRAFT_FLAG_NOT_KEPT) are told apart, and nothing else is', () => {
  assert.equal(draftRefused(err('not a draft: work:1', { code: 'NOT_A_DRAFT', sentNothing: true })), true);
  assert.equal(draftRefused(err('no flag', { code: 'DRAFT_FLAG_NOT_KEPT' })), true);
  for (const [name, e] of [...NOT_SENT, ...MAY_HAVE_GONE]) {
    if (!/NOT_A_DRAFT|DRAFT_FLAG_NOT_KEPT/.test(name)) assert.equal(draftRefused(e), false, name);
  }
  assert.equal(draftRefused(err('not a draft: work:1')), false, 'the words alone are not the code');
  assert.equal(draftRefused(null), false);
});
