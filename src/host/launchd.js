// The service on the Mac: a LaunchAgent, ~/Library/LaunchAgents/com.daywatch.watch.plist, run by launchd in the
// person's own (gui) domain from their login on. src/service.js says what it runs and when; this is launchd's side:
// the plist as text and read back, and what is asked of `launchctl` (bootstrap, bootout, kickstart, print).
//
//   KeepAlive { SuccessfulExit: false }   restarted only when it fails (a non-zero exit, a crash), never after a
//                                        success: a watcher that yields to another one for its home exits 0
//   ThrottleInterval 30                  at most one start every 30 s, whatever happens
//   Umask 077                            what launchd makes for it (its output file) is the person's alone

import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { childEnv } from '../config.js';

export const LABEL = 'com.daywatch.watch';
export const THROTTLE_S = 30;
export const servicePath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
/** How the service is named to the person. */
export const serviceName = LABEL;

/**
 * Refused in anything written into the plist: a control character (a line break, a tab, NUL: XML 1.0 cannot hold most
 * of them at all, and launchd would not read the others back as written), and what is not a character in XML (U+FFFE,
 * U+FFFF, a lone surrogate). None is in a path daywatch runs from.
 */
const plain = (v, what = 'its paths or settings') => {
  const s = String(v);
  if (/[\x00-\x1f\x7f\ufffe\uffff]/.test(s) || !s.isWellFormed()) throw new Error(`the service cannot be set up: ${what} holds a ${/[\r\n]/.test(s) ? 'line break' : 'control character, or one XML cannot hold'} (${JSON.stringify(s)}). Nothing was changed`);
  return s;
};
/** A value as XML text: every character with a meaning in XML written as its entity. */
const xml = (v, what) => plain(v, what).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const unxml = (v) => String(v).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * The LaunchAgent, as text: `args` (node, daywatch, watch --service), `env`, `cwd` (its working folder), `log` (where
 * launchd puts what the process prints itself: logs/service.log, not the watcher's own rotated watch.log). While the
 * watcher cannot even start, launchd starts it again every ThrottleInterval (30 s) and appends one error there each
 * time: that file grows by the size of one error per 30 s until someone looks (daywatch doctor says so; the watcher's
 * next start that succeeds, and service install / restart, cut it to its tail: src/watch-log.js).
 */
export function serviceText({ args, env = {}, cwd, log }) {
  if (!Array.isArray(args) || !args.length) throw new Error('the service needs its program');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${args.map((a) => `
    <string>${xml(a, 'its command line')}</string>`).join('')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>ThrottleInterval</key><integer>${THROTTLE_S}</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>Umask</key><integer>63</integer>
  <key>WorkingDirectory</key><string>${xml(cwd, 'its working folder (daywatch\'s home)')}</string>
  <key>StandardOutPath</key><string>${xml(log, 'its output file')}</string>
  <key>StandardErrorPath</key><string>${xml(log, 'its output file')}</string>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env).map(([k, v]) => `
    <key>${xml(k, 'its environment')}</key><string>${xml(v, `its environment (${k})`)}</string>`).join('')}
  </dict>
</dict>
</plist>
`;
}

/** What a plist runs, read back: { args, env } (only what serviceText writes is read). */
export function readBack(text, _file) {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1] ?? '';
  const args = [...array.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => unxml(m[1]));
  const dict = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)?.[1] ?? '';
  const env = Object.fromEntries([...dict.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => [unxml(m[1]), unxml(m[2])]));
  return { args, env };
}

const domain = () => `gui/${process.getuid()}`;
const target = () => `${domain()}/${LABEL}`;

/** launchctl with these arguments → its output; a failure throws, with launchctl's own words (`said`) and its `status`. */
export function run(args) {
  try {
    return execFileSync('launchctl', args, { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() });
  } catch (e) {
    const said = String(e.stderr || e.stdout || e.message || '').trim().split('\n')[0].slice(0, 300);
    throw Object.assign(new Error(`launchctl ${args[0]} did not succeed (${e.status ?? e.code ?? 'error'}${said ? `: ${said}` : ''})`), { status: e.status, said });
  }
}

/** How launchd holds it: { loaded, running, pid, state, lastExit, starts, failingRepeatedly } (`launchctl print`: read only). */
export function state({ exec = run } = {}) {
  let out;
  try { out = exec(['print', target()]); } catch { return { loaded: false, running: false, pid: null }; }
  const field = (k) => new RegExp(`^\\s*${k} = (.*)$`, 'm').exec(out)?.[1]?.trim();
  const pid = Number(field('pid')) || null;
  const said = field('state') || '';
  const exit = field('last exit code');
  const starts = Number(field('runs')) || 0;
  const running = said === 'running' && pid !== null;
  // (starts: how many times launchd started it, its `runs`; three or more with a failed last exit and not running:
  // failing again and again)
  return { loaded: true, running, pid: said === 'running' ? pid : null, state: said, ...(exit !== undefined ? { lastExit: exit } : {}), starts, failingRepeatedly: !running && starts >= 3 && exit !== undefined && !/^0\b/.test(exit) };
}

/** Loaded into launchd (enabled first: a job disabled before is not loaded otherwise); RunAtLoad starts it. */
export function load(file, { exec = run } = {}) {
  exec(['enable', target()]);
  exec(['bootstrap', domain(), file]);
}

/** Taken out of launchd, its process stopped; not loaded: nothing to do. */
export function unload({ exec = run } = {}) {
  if (!state({ exec }).loaded) return false;
  exec(['bootout', target()]);
  return true;
}

/** Started now (`kickstart`); `again`: the one running stopped first (-k). */
export function start({ again = false, exec = run } = {}) {
  exec(['kickstart', ...(again ? ['-k'] : []), target()]);
}

/** What is left in launchd once its file is gone: nothing (bootout took it out). */
export function forget() {}

/** Where the service manager's own lines are, beyond the output file: none on the Mac (launchd writes into service.log). */
export const managerLog = null;

/** A LaunchAgent runs while the person is logged in, from their login: nothing more to say. */
export function lingerNote() { return null; }
