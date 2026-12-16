// The inbox (and a thread) as rows: one message a row, unread marked, its date, account (with several), sender and
// subject, each cleaned and cut to its column on the cleaned text, so that a row is always one row of the terminal
// whatever the mail holds. The selected row is shown inverse, padded to the edge.

import { MONTHS, pad2 } from '../commands/shared.js';
import { html } from './h.js';
import { fit, one } from './text.js';

/** "Mar 04 09:15", or "Mar 04  2025" for another year: 12 cells. */
export function shortDate(iso, now = new Date()) {
  const d = new Date(iso);
  if (isNaN(d)) return fit(iso, 12);
  return d.getFullYear() === now.getFullYear()
    ? `${MONTHS[d.getMonth()]} ${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    : `${MONTHS[d.getMonth()]} ${pad2(d.getDate())}  ${d.getFullYear()}`;
}

/** The columns of the inbox at this width: { acctW, fromW, subjW }. */
export function columns(cols, accounts) {
  const multi = accounts.length > 1;
  const acctW = multi ? Math.min(10, Math.max(...accounts.map((a) => one(a).length))) + 1 : 0;
  const fromW = Math.max(12, Math.min(26, Math.floor(cols * 0.22)));
  // dot, space, date (12), space, account, sender, space, subject; one cell kept free at the edge
  const subjW = Math.max(10, cols - (16 + acctW + fromW + 1) - 1);
  return { acctW, fromW, subjW };
}

/** One message's row, as the pieces shown (each cleaned and fitted): { dot, date, acct, from, subject }. */
export function messageRow(m, { acctW, fromW, subjW }, { thread = false } = {}) {
  const who = thread && m.folder === 'sent'
    ? `me → ${one(m.displayTo || '?')}`
    : one(m.fromName || m.fromEmail || (m.displayTo ? '→ ' + m.displayTo : '?'));
  return {
    dot: m.isRead || thread ? ' ' : '●',
    date: shortDate(m.received),
    acct: acctW ? fit(m.account || '', acctW - 1) + ' ' : '',
    from: fit(who, fromW),
    subject: fit((m.hasAttachments ? '📎 ' : '') + (one(m.subject) || '(no subject)'), subjW)
  };
}

export function MessageList({ items, sel, top, height, cols, accounts, thread = false, empty }) {
  const cw = columns(cols, accounts);
  const rows = items.slice(top, top + height).map((m, i) => {
    const selected = top + i === sel;
    const r = messageRow(m, cw, { thread });
    return html`
      <Box key=${m.id}>
        <Text inverse=${selected} wrap="truncate">
          <Text color=${m.isRead || thread ? undefined : 'green'}>${r.dot}</Text>
          <Text dimColor=${!selected}> ${r.date} </Text>
          ${cw.acctW ? html`<Text color="yellow">${r.acct}</Text>` : null}
          <Text color=${thread && m.folder === 'sent' ? 'green' : 'cyan'}>${r.from}</Text>
          <Text bold=${!m.isRead && !thread}> ${r.subject}</Text>
        </Text>
      </Box>`;
  });
  return html`
    <Box flexDirection="column" flexGrow=${1}>
      ${rows.length ? rows : html`<Text dimColor>  ${empty}</Text>`}
    </Box>`;
}
