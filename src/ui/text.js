// Text as the interface shows it: whatever a mail, an event or a server wrote, cleaned (safeText: no escape sequence,
// no control character, no bidirectional override), on one line where a row is one line, then measured in terminal
// cells and cut or padded to a width. Widths are always measured on the cleaned text.

import { safeText } from '../safe-text.js';

/** Untrusted text on one line: cleaned, its line breaks and tabs made spaces. */
export const one = (s) => safeText(s).replace(/[\n\t\u2028\u2029]/g, ' ');

/** Untrusted text as lines: cleaned, split at its line breaks, tabs made spaces (each line one row). */
export const textLines = (s) => safeText(s).split(/\n|\u2028|\u2029/).map((l) => l.replace(/\t/g, '    '));

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const ZERO = /^[\p{Mark}\u200b-\u200d\u2060\ufeff]+$/u;
const EMOJI = /\p{Extended_Pictographic}|\ufe0f/u;

/** The cells a grapheme takes: 0 (a mark, a zero-width character), 2 (wide: CJK, an emoji), else 1. */
function cells(g) {
  if (ZERO.test(g)) return 0;
  if (EMOJI.test(g)) return 2;
  const c = g.codePointAt(0);
  if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
    || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x20000 && c <= 0x3fffd)) return 2;
  return 1;
}

/** The width of (cleaned) text in terminal cells. */
export function width(s) {
  let w = 0;
  for (const { segment } of graphemes.segment(String(s))) w += cells(segment);
  return w;
}

/** Text cut to `n` cells (with … when cut). */
export function truncate(s, n) {
  s = String(s ?? '');
  if (width(s) <= n) return s;
  if (n <= 0) return '';
  let out = '';
  let w = 0;
  for (const { segment } of graphemes.segment(s)) {
    const c = cells(segment);
    if (w + c > n - 1) break;
    out += segment;
    w += c;
  }
  return out + '…';
}

/**
 * Untrusted text on one line, cleaned, then cut into rows of at most `n` cells, nothing left out: at a space where
 * there is one (the space kept at the end of its row), else wherever the row is full. What a confirmation shows.
 */
export function wrap(s, n) {
  const t = one(s);
  n = Math.max(1, n);
  const rows = [];
  let row = '';
  let w = 0;
  let lastSpace = -1; // (in `row`, the index just after the last space)
  for (const { segment } of graphemes.segment(t)) {
    const c = cells(segment);
    if (w + c > n && row) {
      if (lastSpace > 0 && lastSpace < row.length) { rows.push(row.slice(0, lastSpace)); row = row.slice(lastSpace); }
      else { rows.push(row); row = ''; }
      w = width(row);
      lastSpace = -1;
    }
    row += segment;
    w += c;
    if (segment === ' ') lastSpace = row.length;
  }
  if (row || !rows.length) rows.push(row);
  return rows;
}

/** Untrusted text on one line, cleaned, cut to `n` cells and padded to exactly `n`. */
export function fit(s, n) {
  const t = truncate(one(s), n);
  return t + ' '.repeat(Math.max(0, n - width(t)));
}
