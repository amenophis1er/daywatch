// How the stand-in systemctl (beside this file) reads a unit, the way systemd reads one (systemd.syntax(7),
// systemd.service(5), systemd.exec(5)), as far as daywatch's unit goes; test/service.test.js reads units with it too.
//
//   lines        whitespace around each line dropped; one that ends in an odd number of backslashes goes on to the
//                next line (that backslash made a space); # and ; start a comment line; [Section] headers
//   values       Key=value, whitespace around the key and the value dropped; a key given again adds to it
//   specifiers   %% is %; any other % specifier is refused here (systemd would put something else in its place)
//   ExecStart    words, split as systemd splits them: "double" and 'single' quotes, C escapes (\\ \" \' \n \t \s
//                \xHH \NNN …) in and out of quotes; then $$ is $, and a $VAR or ${VAR} is refused here (systemd
//                would put the variable's value in its place)
//   Environment  words as ExecStart's (no $ expansion), each KEY=VALUE
//   paths        WorkingDirectory and StandardOutput=append: take the rest of the value as it is (specifiers only);
//                a leading - (WorkingDirectory) means "missing is fine"; it must be absolute

const ESCAPES = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', s: ' ', '\\': '\\', '"': '"', "'": "'" };

/** The unit's lines, as systemd joins them: → [{ section, key, value }]. */
export function unitEntries(text) {
  const out = [];
  let section = null;
  let carried = null;
  for (const raw of String(text).split('\n')) {
    let line = raw.trim();
    if (carried !== null) { line = carried + line; carried = null; } else if (line.startsWith('#') || line.startsWith(';') || line === '') continue;
    let escaped = false;
    for (const c of line) escaped = c === '\\' ? !escaped : false;
    if (escaped) { carried = `${line.slice(0, -1)} `; continue; }
    const head = /^\[([^\]]+)\]$/.exec(line);
    if (head) { section = head[1]; continue; }
    const i = line.indexOf('=');
    if (i < 0) throw new Error(`not a directive: ${line}`);
    out.push({ section, key: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  if (carried !== null) out.push({ section, key: null, value: carried.trim() });
  return out;
}

/** Specifiers resolved: %% → %; any other refused. */
export function specifiers(v) {
  return v.replace(/%(.)/g, (m, c) => { if (c === '%') return '%'; throw new Error(`a specifier %${c} would be expanded by systemd: ${v}`); });
}

/** A value split into words with quotes and C escapes, as systemd's extract_first_word(EXTRACT_UNQUOTE|EXTRACT_CUNESCAPE). */
export function splitWords(v) {
  const words = [];
  let i = 0;
  const n = v.length;
  const escape = () => {
    const c = v[i + 1];
    if (c === undefined) throw new Error(`a trailing backslash: ${v}`);
    if (Object.hasOwn(ESCAPES, c)) { i += 2; return ESCAPES[c]; }
    if (c === 'x') { const h = v.slice(i + 2, i + 4); if (!/^[0-9a-fA-F]{2}$/.test(h)) throw new Error(`a broken \\x escape: ${v}`); i += 4; return String.fromCharCode(parseInt(h, 16)); }
    if (/[0-7]/.test(c)) { const o = v.slice(i + 1, i + 4); if (!/^[0-7]{3}$/.test(o)) throw new Error(`a broken octal escape: ${v}`); i += 4; return String.fromCharCode(parseInt(o, 8)); }
    throw new Error(`an escape systemd does not know (\\${c}): ${v}`);
  };
  while (i < n) {
    while (i < n && /\s/.test(v[i])) i++;
    if (i >= n) break;
    let w = '';
    let quote = null;
    while (i < n) {
      const c = v[i];
      if (quote) {
        if (c === quote) { quote = null; i++; continue; }
        if (c === '\\') { w += escape(); continue; }
        w += c; i++;
        continue;
      }
      if (/\s/.test(c)) break;
      if (c === '"' || c === "'") { quote = c; i++; continue; }
      if (c === '\\') { w += escape(); continue; }
      w += c; i++;
    }
    if (quote) throw new Error(`a quote left open: ${v}`);
    words.push(w);
  }
  return words;
}

/** ExecStart's words: $$ is $; a variable would be expanded by systemd (refused). */
export function execWords(v) {
  return splitWords(specifiers(v)).map((w) => w.replace(/\$(\$|\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*)/g, (m, x) => { if (x === '$') return '$'; throw new Error(`a variable ${m} would be expanded by systemd: ${v}`); }));
}

/** A path directive's value: specifiers only; absolute. */
export function pathValue(v, { dash = false } = {}) {
  let p = specifiers(v);
  if (dash && p.startsWith('-')) p = p.slice(1);
  if (!p.startsWith('/')) throw new Error(`not an absolute path: ${v}`);
  return p;
}

/** What daywatch's unit runs, as systemd would run it: { args, env, cwd, log }. Throws when systemd would read it otherwise. */
export function readUnit(text) {
  const entries = unitEntries(text).filter((e) => e.section === 'Service' || e.key === null);
  if (entries.some((e) => e.key === null)) throw new Error('the last line goes on to nothing');
  const one = (k) => { const all = entries.filter((e) => e.key === k); if (all.length !== 1) throw new Error(`${k}: ${all.length} of them (${all.map((e) => e.value).join(' | ')})`); return all[0].value; };
  const known = new Set(['Type', 'ExecStart', 'WorkingDirectory', 'Restart', 'RestartSec', 'UMask', 'Environment', 'StandardOutput', 'StandardError']);
  for (const e of entries) if (!known.has(e.key)) throw new Error(`a directive daywatch does not write: ${e.key}=${e.value}`);
  const env = {};
  for (const e of entries.filter((x) => x.key === 'Environment')) for (const w of splitWords(specifiers(e.value))) { const i = w.indexOf('='); if (i <= 0) throw new Error(`not KEY=VALUE: ${w}`); env[w.slice(0, i)] = w.slice(i + 1); }
  const append = (k) => { const v = one(k); if (!v.startsWith('append:')) throw new Error(`${k} is not append:`); return pathValue(v.slice('append:'.length)); };
  const log = append('StandardOutput');
  if (append('StandardError') !== log) throw new Error('StandardError goes elsewhere than StandardOutput');
  return { args: execWords(one('ExecStart')), env, cwd: pathValue(one('WorkingDirectory'), { dash: true }), log };
}
