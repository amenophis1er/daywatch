// The service on Linux: a systemd USER unit, ~/.config/systemd/user/daywatch-watch.service, run as the person from
// their login on (enabled under default.target), or from boot with lingering on (`loginctl enable-linger <user>`,
// once, as root: what a machine with nobody logged in needs; daywatch says so, it cannot do it itself).
// src/service.js says what it runs and when; this is systemd's side: the unit as text and read back, and what is
// asked of `systemctl --user`.
//
//   Restart=on-failure, RestartSec=30     restarted only when it fails (a non-zero exit, a crash), 30 s after; a
//                                        watcher that yields to another one for its home exits 0: not restarted
//   StartLimitIntervalSec=600, Burst=5    five failed starts in ten minutes and systemd stops trying
//   UMask=0077                            what it makes (the log file) is the person's alone
//   StandardOutput/Error=append:<log>     what the process prints itself (node failing to start the watcher, a stale
//                                        path) lands in logs/service.log, not in the watcher's own rotated
//                                        logs/watch.log (src/watch-log.js); while it keeps failing, the start limit
//                                        above bounds it: five errors in ten minutes, then systemd stops trying.
//                                        systemd's own lines about the unit (started, failed) are in the journal:
//                                        journalctl --user -u daywatch-watch.service

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { childEnv } from '../config.js';

export const UNIT = 'daywatch-watch.service';
export const RESTART_SEC = 30;
export const START_LIMIT = { intervalSec: 600, burst: 5 };
const unitDir = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user');
export const servicePath = () => path.join(unitDir(), UNIT);
export const serviceName = UNIT;
export const managerLog = `journalctl --user -u ${UNIT}`;

// How each value is written into the unit, by systemd's rules for its directive (systemd.syntax(7), systemd.service(5)):
// a line that ends in a backslash goes on to the next one, and the whitespace around a value is dropped, in every
// directive; a specifier starts with %, so every % is doubled. ExecStart's and Environment's values are words, in double
// quotes when they have to be (a backslash and a double quote escaped inside), and in ExecStart a $ is doubled (it
// would name a variable); quoted, a word can end in a backslash or a space. WorkingDirectory and StandardOutput's
// append: take a path as it is, unquoted and unescaped: a path there that ends in a backslash or a space, or is not
// absolute, cannot be written safely, and is refused (before anything is stopped or written: src/service.js asks for
// this text first). A control character (a line break, a tab) is refused anywhere.

/** Refused anywhere in the unit: a control character (a line break would start a directive of its own). */
const plain = (v, what) => {
  const s = String(v);
  if (/[\x00-\x1f\x7f]/.test(s)) throw new Error(`the service cannot be set up: ${what} holds a ${/[\r\n]/.test(s) ? 'line break' : 'control character'}, which a systemd unit cannot hold (${JSON.stringify(s)})`);
  return s;
};
/** A word of ExecStart: % and $ taken as themselves (doubled), in double quotes when it has to be. */
const quote = (w, what = 'its command line') => { const s = plain(w, what).replace(/%/g, '%%').replace(/\$/g, '$$$$'); return /^[\w@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`; };
/** A word of Environment=: % taken as itself (doubled; $ means nothing there), in double quotes when it has to be. */
const envWord = (w, what) => { const s = plain(w, what).replace(/%/g, '%%'); return /^[\w@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`; };
/** A path of a directive's own (the working folder's, the output file's): % taken as itself; one systemd cannot read back as it is, refused. */
const pathOf = (v, what, directive) => {
  const s = plain(v, what);
  const why = !path.isAbsolute(s) ? 'is not absolute'
    : /\\$/.test(s) ? 'ends in a backslash (systemd reads the line as going on to the next one)'
      : /\s$/.test(s) ? 'ends in a space (systemd drops it)' : null;
  if (why) throw new Error(`the service cannot be set up: the path of ${what}, ${s}, ${why}, and ${directive} takes a path as it is, with no quoting. Nothing was changed: use a home whose path does not (DAYWATCH_HOME picks another)`);
  return s.replace(/%/g, '%%');
};

/** The program ExecStart starts: an absolute path (systemd reads a word starting with @, -, :, + or ! otherwise). */
const execPath = (p) => { if (!path.isAbsolute(String(p))) throw new Error(`the service cannot be set up: its program (${String(p)}) is not an absolute path`); return p; };

/**
 * The unit, as text: `args` (node, daywatch, watch --service), `env`, `cwd` (its working folder), `log` (where the
 * service manager puts what the process prints itself: logs/service.log). A value it cannot hold safely: refused.
 */
export function serviceText({ args, env = {}, cwd, log }) {
  if (!Array.isArray(args) || !args.length) throw new Error('the service needs its program');
  return [
    '[Unit]',
    'Description=daywatch: the mail and calendar watcher',
    'After=network-online.target',
    'Wants=network-online.target',
    `StartLimitIntervalSec=${START_LIMIT.intervalSec}`,
    `StartLimitBurst=${START_LIMIT.burst}`,
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${args.map((a, i) => quote(i === 0 ? execPath(a) : a)).join(' ')}`,
    `WorkingDirectory=${pathOf(cwd, 'its working folder (daywatch\'s home)', 'WorkingDirectory')}`,
    'Restart=on-failure',
    `RestartSec=${RESTART_SEC}`,
    'UMask=0077',
    ...Object.entries(env).map(([k, v]) => `Environment=${envWord(`${k}=${v}`, `its environment (${k})`)}`),
    `StandardOutput=append:${pathOf(log, 'its output file', 'StandardOutput=append:')}`,
    `StandardError=append:${pathOf(log, 'its output file', 'StandardError=append:')}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ].join('\n');
}

/** The words of a line written as `quote` / `envWord` write them; null for anything else (not guessed). */
function words(value, { dollars }) {
  const out = [];
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|([^\s"]+))/gy;
  let m;
  let at = 0;
  while (at < value.length && (m = re.exec(value))) {
    at = re.lastIndex;
    // (only the escapes daywatch writes, in double quotes; a single quote or a backslash elsewhere: not guessed)
    if (m[1] !== undefined && /\\[^\\"]/.test(m[1].replace(/\\[\\"]/g, ''))) return null;
    if (m[2] !== undefined && /['\\]/.test(m[2])) return null;
    let w = m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2];
    if (/%(?!%)/.test(w.replace(/%%/g, ''))) return null;
    w = w.replace(/%%/g, '%');
    if (dollars) { if (/\$(?!\$)/.test(w.replace(/\$\$/g, ''))) return null; w = w.replace(/\$\$/g, '$'); }
    out.push(w);
  }
  return value.slice(at).trim() ? null : out;
}

/**
 * What a unit runs, read back: { args, env }, or { unknown: why } when it cannot be told for sure from the file (files
 * beside it that systemd reads over it, an EnvironmentFile, a line written another way than daywatch writes it).
 */
export function readBack(text, file = servicePath()) {
  try { if (fs.readdirSync(`${file}.d`).some((f) => f.endsWith('.conf'))) return { unknown: `${file}.d holds files that change it` }; } catch { /* none */ }
  let args = [];
  const env = {};
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (/(^|[^\\])(\\\\)*\\$/.test(line)) return { unknown: 'a line of it goes on to the next one (it ends in a backslash)' };
    if (/^EnvironmentFile\s*=/.test(line)) return { unknown: 'it reads an EnvironmentFile' };
    const exec = /^ExecStart\s*=(.*)$/.exec(line)?.[1];
    if (exec !== undefined) { const w = words(exec.trim(), { dollars: true }); if (!w) return { unknown: 'its ExecStart is not written as daywatch writes it' }; args = w; continue; }
    const value = /^Environment\s*=(.*)$/.exec(line)?.[1];
    if (value === undefined) continue;
    const w = words(value.trim(), { dollars: false });
    if (!w) return { unknown: 'an Environment line is not written as daywatch writes it' };
    if (!w.length) { for (const k of Object.keys(env)) delete env[k]; continue; }
    for (const pair of w) { const i = pair.indexOf('='); if (i > 0) env[pair.slice(0, i)] = pair.slice(i + 1); }
  }
  return { args, env };
}

/** systemctl --user with these arguments → its output; a failure throws, with systemctl's own words (`said`). */
export function run(args) {
  try {
    return execFileSync('systemctl', ['--user', ...args], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() });
  } catch (e) {
    const said = String(e.stderr || e.stdout || e.message || '').trim().split('\n')[0].slice(0, 300);
    throw Object.assign(new Error(`systemctl --user ${args[0]} did not succeed (${e.status ?? e.code ?? 'error'}${said ? `: ${said}` : ''})`), { status: e.status, said });
  }
}

/** How systemd holds it: { loaded, running, pid, lastExit, state, restarts, result, failingRepeatedly } (`systemctl --user show`: read only). */
export function state({ exec = run } = {}) {
  let out;
  try { out = exec(['show', UNIT, '-p', 'LoadState', '-p', 'ActiveState', '-p', 'SubState', '-p', 'MainPID', '-p', 'ExecMainStatus', '-p', 'NRestarts', '-p', 'Result']); } catch { return { loaded: false, running: false, pid: null }; }
  const prop = (k) => new RegExp(`^${k}=(.*)$`, 'm').exec(out)?.[1] ?? '';
  const active = prop('ActiveState');
  const pid = Number(prop('MainPID')) || null;
  const exit = prop('ExecMainStatus');
  const restarts = Number(prop('NRestarts')) || 0;
  const result = prop('Result');
  // (restarts: how many times systemd started it again after a failure; start-limit-hit: it stopped trying)
  return { loaded: prop('LoadState') === 'loaded', running: active === 'active' && pid !== null, pid: active === 'active' ? pid : null, state: [active, prop('SubState')].filter(Boolean).join('/'), ...(exit !== '' ? { lastExit: exit } : {}), restarts, ...(result ? { result } : {}), failingRepeatedly: restarts >= 2 || result === 'start-limit-hit' };
}

/** Read again by systemd, enabled (started at login), and started (its failures before forgotten: a start limit hit). */
export function load(file, { exec = run } = {}) {
  exec(['daemon-reload']);
  exec(['enable', UNIT]);
  resetFailed(exec);
  exec(['start', UNIT]);
}

const resetFailed = (exec) => { try { exec(['reset-failed', UNIT]); } catch { /* none to forget */ } };

/** Its process stopped (it stays enabled until removed); not running: nothing to do. */
export function unload({ exec = run } = {}) {
  const st = state({ exec });
  if (!st.loaded || !/^(active|activating|reloading|deactivating)/.test(st.state || '')) return false;
  exec(['stop', UNIT]);
  return true;
}

/** Started now; `again`: the one running stopped first (restart). */
export function start({ again = false, exec = run } = {}) {
  resetFailed(exec);
  exec([again ? 'restart' : 'start', UNIT]);
}

/** Once its file is gone: no longer enabled, and systemd reads its units again. */
export function forget({ exec = run } = {}) {
  try { exec(['disable', UNIT]); } catch { /* not enabled */ }
  try { exec(['daemon-reload']); } catch { /* nothing to read again */ }
}

/**
 * Whether it runs with nobody logged in: lingering, asked of loginctl (read only). → a line to show when it does not
 * (with the command that turns it on, as root), or null.
 */
export function lingerNote() {
  const user = os.userInfo().username;
  let linger = '';
  try { linger = execFileSync('loginctl', ['show-user', user, '--property=Linger', '--value'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'], env: childEnv() }).trim(); } catch { /* not known */ }
  if (linger === 'yes') return null;
  return `it runs while you are logged in; to run it from boot with nobody logged in: sudo loginctl enable-linger ${user}`;
}
