// Text written by strangers (a mail's subject, sender, addresses, file names, body, link targets; an event's title,
// location, attendees; a server's error), made safe to print in a terminal: the escape sequences (CSI, OSC —
// hyperlinks, the clipboard, the title —, DCS and the other strings, two-character ESC sequences, in their 7- and 8-bit
// forms), every other C0 and C1 control character but newline and tab, DEL, and the Unicode bidirectional overrides
// and isolates are removed. Zero-width characters (joiners) are kept: emoji and some scripts need them. Applied before
// daywatch's own formatting and colours, which are the only escape sequences printed.
//
// One pass over the text, never looking back: what a crafted mail holds costs time in proportion to its length. A
// string sequence (OSC, DCS, SOS, PM, APC) left open removes at most MAX_STRING characters, then the text resumes.

const MAX_STRING = 4096;
const ESC = 0x1b;
const BEL = 0x07;
const ST = 0x9c;

const isBidi = (c) => (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
/** A character removed wherever it is: C0 but newline and tab, DEL, C1, the bidirectional controls. */
const isControl = (c) => (c < 0x20 && c !== 0x0a && c !== 0x09) || (c >= 0x7f && c <= 0x9f) || isBidi(c);
const STRING_INTRO = new Set([0x5d, 0x50, 0x58, 0x5e, 0x5f]); // ] P X ^ _ after ESC
const STRING_INTRO_C1 = new Set([0x90, 0x98, 0x9d, 0x9e, 0x9f]);

/** Untrusted text, safe to print: '' for null or undefined. */
export function safeText(s) {
  const t = String(s ?? '');
  const n = t.length;
  let out = '';
  let from = 0; // start of the plain text not yet copied
  let i = 0;
  while (i < n) {
    const c = t.charCodeAt(i);
    if (!isControl(c)) { i++; continue; }
    out += t.slice(from, i);
    let j = i + 1;
    if (c === ESC && j < n) {
      const d = t.charCodeAt(j);
      if (d === 0x5b) j = skipCsi(t, j + 1);
      else if (STRING_INTRO.has(d)) j = skipString(t, j + 1);
      else {
        while (j < n && t.charCodeAt(j) >= 0x20 && t.charCodeAt(j) <= 0x2f) j++; // intermediates
        if (j < n && t.charCodeAt(j) >= 0x30 && t.charCodeAt(j) <= 0x7e) j++; // final
      }
    } else if (c === 0x9b) j = skipCsi(t, j);
    else if (STRING_INTRO_C1.has(c)) j = skipString(t, j);
    i = from = j;
  }
  return out + t.slice(from);
}

/** After CSI: parameters, intermediates, a final byte; a broken one ends where it breaks. */
function skipCsi(t, j) {
  const n = t.length;
  while (j < n && t.charCodeAt(j) >= 0x30 && t.charCodeAt(j) <= 0x3f) j++;
  while (j < n && t.charCodeAt(j) >= 0x20 && t.charCodeAt(j) <= 0x2f) j++;
  if (j < n && t.charCodeAt(j) >= 0x40 && t.charCodeAt(j) <= 0x7e) j++;
  return j;
}

/** After a string's introducer: up to BEL, ST (ESC \ or 0x9c), another ESC (left to start what it starts), MAX_STRING. */
function skipString(t, j) {
  const end = Math.min(t.length, j + MAX_STRING);
  while (j < end) {
    const c = t.charCodeAt(j);
    if (c === BEL || c === ST) return j + 1;
    if (c === ESC) return t.charCodeAt(j + 1) === 0x5c ? j + 2 : j;
    j++;
  }
  return j;
}

// what JSON.stringify leaves literal but a terminal acts on (or shows reversed): DEL, C1, line and paragraph
// separators, the bidirectional controls
const JSON_UNSAFE = /[\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * Every --json output: JSON.stringify (which escapes C0), then the characters above as \uXXXX escapes too: the data
 * decoded is the same, and only control-free text reaches the terminal. `write`: console.log, or console.error.
 */
export function printJson(value, write = console.log, { lines = false } = {}) {
  write(JSON.stringify(value, null, lines ? undefined : 2).replace(JSON_UNSAFE, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')));
}
// (lines: one line per value, as a stream of events is printed: `daywatch events --json`)

// What a status line is made of, cleaned where it is printed rather than where it is put together: a printer (doctor's
// checks, status's rows, the service's line) takes either plain text, which it cleans whole (shownText), or a Shown,
// made by the `shown` template: its literal parts are daywatch's own, every value put into it is cleaned (safeText,
// on one line) unless it is a Shown itself, and colours (painters) are applied to text already cleaned. So no call
// site can forget to clean an account's name, a path, or what a server said.

/** Text daywatch put together, every piece of it cleaned: printed as it is. */
export class Shown {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}
/** A piece of a line, safe to print: a Shown as it is; anything else cleaned (safeText), its line breaks and tabs made spaces. */
export const shownText = (v) => (v instanceof Shown ? v.text : safeText(v).replace(/[\n\t\u2028\u2029]/g, ' '));
/** A piece of a line, as a Shown: cleaned (shownText) on one line, then printed as it is (its colours kept). */
export const oneLine = (v) => new Shown(shownText(v));
/** Pieces joined (each cleaned on one line unless a Shown) by `sep`: → a Shown (their colours kept). */
export const joinShown = (list, sep = ', ') => new Shown(list.map(shownText).join(shownText(sep)));
/** A template whose values are cleaned (shownText): shown`${green('●')} ${name} running`. */
export function shown(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += shownText(values[i]) + strings[i + 1];
  return new Shown(out);
}
/** The colours of `ctx` (bold, dim, green, yellow, red), each applied to a cleaned piece: → a Shown. */
export function painters(ctx) {
  const out = {};
  for (const k of ['bold', 'dim', 'green', 'yellow', 'red']) out[k] = (v) => new Shown(String(ctx[k](shownText(v))));
  return out;
}

// --- printing ----------------------------------------------------------------------------------------------------
//
// Every line daywatch prints goes through one of these (a test reads bin/ and src/ for any other console.log,
// console.error or process.stdout/stderr.write, and lets through only fixed text): say (stdout) and warn (stderr), a
// line each; put and putErr, without the line's end. Each takes either a template, say`✓ saved ${name}`, whose literal
// parts are daywatch's own and whose every value is cleaned (safeText: line breaks and tabs kept) unless it is a Shown,
// or values, say(a, b), each cleaned unless it is a Shown, joined by a space. daywatch's colours (the painters of
// `ctx`, made by paint below) are Showns of cleaned text: they keep their colour, and nothing else is printed raw.

/** A value printed: a Shown as it is, anything else cleaned (line breaks and tabs kept). */
export const printable = (v) => (v instanceof Shown ? v.text : safeText(v));

function printed(first, rest) {
  if (Array.isArray(first) && Array.isArray(first.raw)) {
    let out = first[0];
    for (let i = 0; i < rest.length; i++) out += printable(rest[i]) + first[i + 1];
    return out;
  }
  return [first, ...rest].map(printable).join(' ');
}
/** A line on stdout: say`text ${value}` or say(value, …), every value cleaned unless a Shown. */
export function say(first = '', ...rest) { console.log(printed(first, rest)); }
/** A line on stderr, as say. */
export function warn(first = '', ...rest) { console.error(printed(first, rest)); }
/** Text on stdout without a line's end, as say. */
export function put(first = '', ...rest) { process.stdout.write(printed(first, rest)); }
/** Text on stderr without a line's end, as say. */
export function putErr(first = '', ...rest) { process.stderr.write(printed(first, rest)); }
/** A colour (an SGR code) applied to a cleaned piece of text when `on`, else the piece alone: → a Shown. */
export const paint = (on, code, v) => new Shown(on ? `\x1b[${code}m${printable(v)}\x1b[0m` : printable(v));
