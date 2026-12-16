// What the mail and calendar commands share: dates and sizes as they are shown, the spinner, an account skipped,
// a body read from stdin, a file's type.
//
// Each command is given `ctx` by bin/daywatch.js: its options and arguments as parsed (flag, flagAll, has,
// positional, asJson) and the colours (dim, bold, cyan, green, yellow, red, paint), off without a terminal or with
// --json.

import path from 'node:path';
import { safeText, putErr, warn } from '../safe-text.js';
import { loadConfig, accountNames } from '../config.js';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const pad2 = (n) => String(n).padStart(2, '0');

/** "Mar 04 09:15", with the year when it is not this one. */
export function fmtDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return safeText(iso).slice(0, 16);
  const base = `${MONTHS[d.getMonth()]} ${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return d.getFullYear() === new Date().getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

export function fmtSize(bytes) {
  if (!bytes) return '?';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return Math.round(bytes / 1024) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

/** A spinner on stderr while a call to a server runs (a terminal only, never with --json). */
export async function spin(ctx, label, promise) {
  if (!process.stderr.isTTY || ctx.asJson) return promise;
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;
  const draw = () => putErr`\r${ctx.cyan(frames[i++ % frames.length])} ${ctx.dim(label)}`;
  draw();
  const timer = setInterval(draw, 80);
  try {
    return await promise;
  } finally {
    clearInterval(timer);
    process.stderr.write('\r\x1b[2K'); // (fixed text: the spinner's line cleared)
  }
}

/** onError of a listing across accounts: the account that failed is said, and the others are shown. */
export const warnAccount = (ctx) => (name, e) => {
  warn(ctx.yellow(`(account "${name}" skipped: ${safeText(e.message).split('\n')[0]})`));
};

/**
 * An id with an account's prefix ("work:…": a message, an event, a calendar) given with an --account of another
 * account is refused, before anything is asked of a server. `what` names it in the message.
 */
export function sameAccount(id, account, what) {
  const s = String(id ?? '');
  const i = s.indexOf(':');
  if (!account || i <= 0) return;
  const own = s.slice(0, i);
  if (own === account) return;
  let names = [];
  try { names = accountNames(loadConfig()); } catch { /* no settings: nothing to compare with */ }
  if (names.includes(own)) throw new Error(`that ${what} is of account "${own}", not "${account}": nothing was done`);
}

/**
 * The error of a command that names a message or an event and was given none: `what` it names, its `usage`, an
 * `example` with a bare number. What a shell delivers for an unquoted `#1` (a comment: it and everything after it
 * dropped) is said, since that is how it most often comes about.
 */
export function noReference(what, usage, example) {
  return new Error(`no ${what} named: give a line of the last listing as a bare number (${example}) or an id. An unquoted #1 is a comment to the shell, which drops it and everything after it\nusage: ${usage}`);
}

/** A body that is empty or only whitespace (from --body, stdin or the editor) stops the command: nothing saved or sent. */
export function requireBody(body) {
  if (!String(body ?? '').trim()) throw new Error('the body is empty: nothing was saved or sent');
  return body;
}

/** Where an account is reached, in a few words. */
export function whereOf(a) {
  if (a.provider === 'imap') return `${a.imap?.host}:${a.imap?.port}${a.smtp?.host ? ', smtp ' + a.smtp.host : ''}`;
  if (a.provider === 'caldav') return a.server || a.service;
  if (a.provider === 'google') return 'calendar.google.com';
  if (a.provider === 'jmap') return a.jmap?.session || a.email || 'jmap';
  return a.host;
}

export const fetching = (account) => (account ? `fetching ${account}…` : 'fetching all accounts…');

/**
 * A body piped in on stdin, read to its end. Without a terminal nothing waits for long: when nothing comes, or stdin
 * is not closed, within DAYWATCH_STDIN_WAIT_MS (30 s) of the last of it, this fails with `how` (what to give) rather
 * than wait on a stdin nobody writes to (an agent, CI), or send what may be half of a body.
 */
export function readStdinBody(how) {
  const waitMs = Number(process.env.DAYWATCH_STDIN_WAIT_MS) || 30_000;
  const stdin = process.stdin;
  return new Promise((resolve, reject) => {
    let buf = '';
    let got = false;
    let timer;
    const finish = (err, value) => {
      clearTimeout(timer);
      stdin.removeAllListeners('data').removeAllListeners('end').removeAllListeners('error');
      stdin.destroy();
      if (err) reject(err); else resolve(value);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error(got
        ? `stdin was not closed after the body, and there is no terminal: close it once the body is written (${how})`
        : `no body: nothing came on stdin, and there is no terminal: ${how}`)), waitMs);
    };
    arm();
    stdin.setEncoding('utf8');
    stdin.on('data', (d) => { got = true; buf += d; arm(); });
    stdin.on('end', () => finish(null, buf));
    stdin.on('error', (e) => finish(e));
  });
}

export function mimeFor(file) {
  const types = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', txt: 'text/plain', md: 'text/markdown', html: 'text/html',
    csv: 'text/csv', json: 'application/json', zip: 'application/zip',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4'
  };
  return types[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
}
