// Every line daywatch prints goes through the print helpers of src/safe-text.js (say, warn, put, putErr: every value
// cleaned unless it is a Shown, daywatch's own colours being Showns of cleaned text). This reads bin/ and src/ for any
// other way to the terminal (console.log / error / warn / info / debug, a stream's write) and lets through only fixed
// text: a call whose argument is a plain string literal, or one of the few sites named below (escape sequences of
// daywatch's own, written whole). The helpers themselves are checked to clean what they are given.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELPERS = path.join('src', 'safe-text.js');
const DIRECT = /(?<![\w$])(console\.(?:log|error|warn|info|debug)|(?:process\.)?(?:stdout|stderr)\.write)\(/g;
// fixed text that is not a plain literal: the interface's own escape sequences (constants), the spinner's line cleared
const FIXED = [
  [path.join('src', 'ui', 'run.js'), 'stdout.write(LEAVE_ALT + SHOW_CURSOR)'],
  [path.join('src', 'ui', 'run.js'), 'stdout.write(SHOW_CURSOR)']
];

/** Every .js file of bin/ and src/: relative paths. */
function sources(dir = root, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...sources(dir, r));
    else if (e.isFile() && r.endsWith('.js')) out.push(r);
  }
  return out;
}

/** Where a string, template or bracket starting at `i` ends (one past it). */
function skip(s, i) {
  const q = s[i];
  if (q === '\'' || q === '"' || q === '`') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (q === '`' && s[j] === '$' && s[j + 1] === '{') { j = skip(s, j + 1) - 1; continue; }
      if (s[j] === q) return j + 1;
    }
    throw new Error(`unterminated string at ${i}`);
  }
  const close = { '(': ')', '[': ']', '{': '}' }[q];
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\'' || c === '"' || c === '`' || c === '(' || c === '[' || c === '{') { j = skip(s, j) - 1; continue; }
    if (c === '/' && s[j + 1] === '/') { j = s.indexOf('\n', j); continue; }
    if (c === close) return j + 1;
  }
  throw new Error(`unclosed ${q} at ${i}`);
}

/** A plain string literal (no value put into it): fixed text. */
const fixedLiteral = (arg) => /^(['"])(?:\\.|(?!\1).)*\1$/s.test(arg) || (/^`(?:\\.|[^`$\\]|\$(?!\{))*`$/s.test(arg));

test('nothing reaches the terminal but through the print helpers, or as fixed text', () => {
  const files = [path.join('bin', 'daywatch.js'), ...sources(path.join(root, 'src')).map((f) => path.join('src', f))];
  assert.ok(files.includes(path.join('src', 'commands', 'mail.js')) && files.includes(HELPERS), 'the search sees the sources');
  const found = [];
  let checked = 0;
  for (const f of files) {
    if (f === HELPERS) continue;
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    for (const m of text.matchAll(DIRECT)) {
      // (a mention in a comment is not a call)
      const lineStart = text.lastIndexOf('\n', m.index) + 1;
      const before = text.slice(lineStart, m.index);
      if (/\/\/|^\s*\*/.test(before)) continue;
      checked++;
      const open = m.index + m[0].length - 1;
      const call = text.slice(m.index, skip(text, open));
      const arg = call.slice(m[0].length, -1).trim();
      if (fixedLiteral(arg)) continue;
      if (FIXED.some(([file, snippet]) => file === f && call === snippet)) continue;
      found.push(`${f}:${text.slice(0, m.index).split('\n').length}: ${call.slice(0, 100)}`);
    }
  }
  assert.ok(checked >= 4, `the search finds the direct writes there are (${checked})`);
  assert.deepEqual(found, []);
});

test('the print helpers clean every value they are given, and keep daywatch\'s own colours', async () => {
  const { say, warn, shown, paint, printable } = await import('../src/safe-text.js');
  const ESC = '\x1b';
  const lines = [];
  const log = console.log;
  const error = console.error;
  console.log = (l) => lines.push(['out', l]);
  console.error = (l) => lines.push(['err', l]);
  try {
    const evil = `Pay${ESC}]0;pwned\x07 ${ESC}[31mnow‮`;
    say`subject: ${evil}`;
    say(evil, 42);
    warn`id ${`x${ESC}[2Jy`}`;
    say`${paint(true, '1', evil)} and ${shown`kept ${paint(true, '32', '✓')} ${evil}`}`;
  } finally {
    console.log = log;
    console.error = error;
  }
  assert.deepEqual(lines, [
    ['out', 'subject: Pay now'],
    ['out', 'Pay now 42'],
    ['err', 'id xy'],
    ['out', `${ESC}[1mPay now${ESC}[0m and kept ${ESC}[32m✓${ESC}[0m Pay now`]
  ]);
  assert.equal(printable('a\nb\tc'), 'a\nb\tc', 'line breaks and tabs kept by the values of a template');
});
