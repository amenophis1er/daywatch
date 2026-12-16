// One message as the interface shows it: the header (from, to, cc, date, attachments, subject) and the body as lines
// (HTML flattened to text by src/render.js, its links numbered and listed), every piece cleaned; the links a mail
// holds, and which of them may be opened (http and https only), and what a confirmation says of one; the reply saved
// as a draft, with the people it goes to, read back from the draft itself (never guessed: a draft whose recipients
// could not be read back is not offered to be sent here).

import { domainToUnicode } from 'node:url';
import { renderHtmlWithLinks } from '../render.js';
import { fmtDate } from '../commands/shared.js';
import { html } from './h.js';
import { one, textLines, truncate } from './text.js';

/** A message read (readMessage) → the message with `lines` (what is shown, cleaned) and `links` ([{ n, href }]). */
export function messageLines(m, cols) {
  let lines;
  const links = [];
  if (m.bodyType === 'HTML') {
    const r = renderHtmlWithLinks(m.body, { width: cols - 4 }); // (text, link texts and targets cleaned there)
    // (a target's line breaks and tabs are dropped, as the URL parser drops them: what is listed is what would be opened)
    for (const l of r.links) links.push({ n: l.n, href: one(String(l.href).replace(/[\n\t\r]/g, '')) });
    lines = textLines(r.text);
  } else {
    lines = textLines(m.body);
    // bare addresses in a text body are links too
    for (const u of safeUrls(m.body)) if (!links.some((l) => l.href === u)) links.push({ n: links.length + 1, href: u });
  }
  if (links.length) lines.push('', 'Links:', ...links.map((l) => ` [${l.n}] ${truncate(l.href, Math.max(10, cols - 10))}`));
  return { ...m, lines, links };
}

const safeUrls = (body) => one(body).match(/https?:\/\/[^\s<>"')\]]+/g) || [];

/**
 * Whether a link may be opened: only an http: or https: address, as the URL parser reads the cleaned target.
 * → { ok: true, url } (the address that is opened, as shown), or { ok: false, why }.
 */
export function openableUrl(href) {
  const text = one(href).trim();
  let u;
  try { u = new URL(text); } catch { return { ok: false, why: `not an address: ${truncate(text, 60)}` }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, why: `only http and https links are opened, not ${truncate(u.protocol, 20)}` };
  return { ok: true, url: one(u.href) };
}

/**
 * What a confirmation shows of a link it opens: the site first (scheme and host; an internationalised host also in
 * its ASCII form, which is what is reached), a user name the address holds (`https://bank.example@elsewhere/` goes to
 * elsewhere) on its own line, then the whole address. Each a line to be wrapped, never cut.
 */
export function linkLines(url) {
  const u = new URL(url);
  const port = u.port ? `:${u.port}` : '';
  let shown = u.hostname;
  try { shown = domainToUnicode(u.hostname) || u.hostname; } catch { /* kept in ASCII */ }
  const lines = [`Site: ${one(u.protocol)}//${one(shown + port)}`];
  if (shown !== u.hostname) lines.push(`The same site in ASCII (what is reached): ${one(u.protocol)}//${one(u.hostname + port)}`);
  if (u.username || u.password) {
    let name = u.username;
    try { name = decodeURIComponent(u.username); } catch { /* as written */ }
    lines.push(`this address contains a user name: ${one(name) || '(empty)'}${u.password ? ' (and a password)' : ''} — the site is the one above, not this name`);
  }
  lines.push('The whole address:', one(u.href));
  return lines;
}

/** People of a list of recipients, as addresses (cleaned). */
export const addresses = (list) => (list || []).map((r) => one(r.email || r.name)).filter(Boolean);

/** People of a list of recipients as a draft names them: [{ name, email }], cleaned. */
export const people = (list) => (list || []).map((r) => ({ name: one(r.name || ''), email: one(r.email || '') })).filter((r) => r.name || r.email);

/** One person as a confirmation names them: the address first, always, then a display name that differs from it. */
export const personLine = (r) => `${r.email || '(no address)'}${r.name && r.name !== r.email ? `  (${r.name})` : ''}`;

export function MessageView({ msg, top, height, multi }) {
  const atts = (msg.attachments || []).filter((a) => !a.inline);
  const shown = (msg.lines || []).slice(top, top + height);
  return html`
    <Box flexDirection="column" flexGrow=${1}>
      <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX=${1}>
        <Text wrap="truncate"><Text dimColor>From:    </Text><Text color="cyan">${`${one(msg.fromName)} <${one(msg.fromEmail)}>`}</Text>${multi ? html`<Text dimColor>   [${one(msg.account)}]</Text>` : null}</Text>
        <Text wrap="truncate"><Text dimColor>To:      </Text>${addresses(msg.to).join(', ')}${msg.cc?.length ? html`<Text dimColor>   cc </Text>${addresses(msg.cc).join(', ')}` : null}</Text>
        <Text wrap="truncate"><Text dimColor>Date:    </Text>${fmtDate(msg.received)}${atts.length ? html`<Text dimColor>   📎 </Text>${atts.map((a) => one(a.name)).join(', ')}` : null}</Text>
        <Text wrap="truncate"><Text dimColor>Subject: </Text><Text bold>${one(msg.subject) || '(no subject)'}</Text>${msg.cached ? html`<Text dimColor>  (cached)</Text>` : null}</Text>
      </Box>
      <Box key=${`${msg.id}:${msg.loading ? 'loading' : 'body'}`} flexDirection="column" flexGrow=${1} paddingX=${1}>
        ${msg.loading ? html`<Text dimColor>loading…</Text>` : shown.map((l, i) => html`<Text key=${top + i} wrap="truncate-end">${l || ' '}</Text>`)}
      </Box>
    </Box>`;
}

/** What is said of the reply draft, by where it stands. */
const STANDING = {
  ready: null,
  unchecked: 'Its recipients could not be read back from the server, so they are not shown and it is not sent from here: send it from your mail app, or R checks again.',
  sending: 'Being sent…',
  sent: 'Sent.',
  failed: 'Sending failed: it is still in your Drafts folder. S tries again (asked first).',
  unknown: 'It may have been sent: check Sent before sending again. S sends it again only once confirmed, and that may make a duplicate.',
  refused: 'Not sent: the mail server does not take it as a draft (it was sent, moved or changed elsewhere), so it is not sent from here: look in your Drafts folder and send it from your mail app.'
};

/** The reply just saved as a draft: who it goes to (read back from the draft), its subject, the start of its body. */
export function DraftPanel({ msg, draft }) {
  const body = textLines(draft.body);
  const checked = draft.status !== 'unchecked';
  const said = STANDING[draft.status];
  return html`
    <Box flexDirection="column" flexGrow=${1} paddingX=${1} paddingTop=${1}>
      <Box flexDirection="column" borderStyle="round" borderColor="magenta" paddingX=${2} paddingY=${1}>
        <Text bold color="magenta">${draft.all ? 'Reply-all' : 'Reply'} saved as a draft (in your Drafts folder): ${draft.status === 'sent' ? 'sent since' : draft.status === 'unknown' ? 'it may have been sent' : 'nothing was sent'}</Text>
        <Text> </Text>
        ${checked ? html`<Text wrap="truncate"><Text dimColor>To:      </Text>${draft.to.map((r) => r.email).join(', ') || '(nobody)'}</Text>` : null}
        ${checked && draft.cc.length ? html`<Text wrap="truncate"><Text dimColor>Cc:      </Text>${draft.cc.map((r) => r.email).join(', ')}</Text>` : null}
        ${checked && draft.bcc.length ? html`<Text wrap="truncate"><Text dimColor>Bcc:     </Text>${draft.bcc.map((r) => r.email).join(', ')}</Text>` : null}
        ${said ? html`<Text color="yellow">${said}</Text>` : null}
        <Text wrap="truncate"><Text dimColor>Subject: </Text>${/^re:/i.test(one(msg.subject)) ? one(msg.subject) : 'Re: ' + one(msg.subject)}</Text>
        <Text> </Text>
        ${body.slice(0, 10).map((l, i) => html`<Text key=${i} wrap="truncate-end">${l || ' '}</Text>`)}
        ${body.length > 10 ? html`<Text dimColor>… (${body.length - 10} more lines)</Text>` : null}
      </Box>
    </Box>`;
}
