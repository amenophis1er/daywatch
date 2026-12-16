// Compose a reply in $EDITOR (mutt-style). The temp file holds a short
// header block and the quoted original as '#' comment lines for reference;
// comment lines are stripped, the rest is the reply body. Every line the
// template writes is a comment line, whatever the message holds (its subject,
// names and dates on one line, control characters removed). Throws, so that
// nothing is saved or sent, when the editor did not end well (a signal, an
// error, a status other than 0) or nothing was written below the template.
// Raw mode, where a caller set it, is released
// around the editor and restored afterwards. The editor runs in the cleaned
// environment (childEnv: without the passwords the accounts read from it).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { renderHtmlWithLinks } from './render.js';
import { safeText } from './safe-text.js';
import { childEnv } from './config.js';

/** A message's field on one line of the template. */
const oneLine = (s) => safeText(s).replace(/[\n\t\u2028\u2029]+/g, ' ');

/** msg: a full message (getMessage/readMessage). opts.quote overrides the quoted text. */
export function composeInEditor(msg, { all = false, quote } = {}) {
  const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daywatch-'));
  const file = path.join(dir, 'reply.txt');
  const original = quote != null ? quote : msg.bodyType === 'HTML' ? renderHtmlWithLinks(msg.body, { width: 90 }).text : msg.body;
  const quoted = safeText(original).split(/[\n\u2028\u2029]/).slice(0, 200).map((l) => '# > ' + l).join('\n');
  const to = oneLine(all
    ? [msg.fromEmail, ...(msg.to || []).map((r) => r.email), ...(msg.cc || []).map((r) => r.email)].filter(Boolean).join(', ')
    : msg.fromEmail);
  const subject = oneLine(msg.subject);
  fs.writeFileSync(file, [
    `# ${all ? 'Reply-all' : 'Reply'} to: ${to}`,
    `# Subject: ${/^re:/i.test(subject) ? subject : 'Re: ' + subject}`,
    '# Lines starting with "#" are dropped. Write your reply below; save and quit',
    '# to continue, leave it empty to discard. The original is appended by the server.',
    '',
    '',
    '',
    `# On ${oneLine(msg.received)}, ${oneLine(msg.fromName || msg.fromEmail)} wrote:`,
    quoted
  ].join('\n') + '\n', { mode: 0o600 });

  // Hand the terminal to the editor: stop Node from consuming keystrokes
  // and leave raw mode, then restore both.
  const stdin = process.stdin;
  const wasRaw = stdin.isTTY && stdin.isRaw;
  const wasFlowing = stdin.readableFlowing;
  if (wasRaw) stdin.setRawMode(false);
  stdin.pause();
  let r;
  try {
    r = spawnSync('/bin/sh', ['-c', `${editor} "$1"`, 'sh', file], { stdio: 'inherit', env: childEnv() });
  } finally {
    if (wasRaw) stdin.setRawMode(true);
    if (wasFlowing) stdin.resume();
  }
  let body = '';
  try {
    // the text only of an editor that exited with 0, neither killed nor failed to start
    if (r.error || r.signal || r.status !== 0) {
      // an editor killed under a shell that waits for it rather than becoming it (dash, Linux's /bin/sh) is told as the
      // shell's status 128 + the signal's number: said as the signal, as it is where the shell becomes the editor (macOS)
      const viaShell = r.status > 128 ? Object.keys(os.constants.signals).find((s) => os.constants.signals[s] === r.status - 128) : null;
      const how = r.error ? r.error.message : r.signal ? `ended by ${r.signal}` : viaShell ? `ended by ${viaShell}` : `exit status ${r.status}`;
      throw new Error(`the edit was abandoned (${editor}: ${how}): nothing was saved or sent`);
    }
    const text = fs.readFileSync(file, 'utf8');
    body = text.split('\n').filter((l) => !l.startsWith('#')).join('\n').replace(/^\s+|\s+$/g, '');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  if (!body) throw new Error('nothing was written below the template: nothing was saved or sent');
  return body;
}
