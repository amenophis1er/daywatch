// The watcher as a background service, started at login and kept alive: a LaunchAgent on the Mac (src/host/launchd.js),
// a systemd user unit on Linux (src/host/systemd.js). What it runs is this daywatch, by absolute paths (this node, this
// bin), as `daywatch watch --service`: the watcher then logs to logs/watch.log itself, rotated (src/watch-log.js), and
// yields to a watcher already running for its home (one in a terminal) by exiting 0, which neither launchd nor systemd
// restarts (it notes why in the state: status and doctor say it stood aside, and what brings it back). What the
// process prints itself (node failing to start it) the service manager puts in logs/service.log. It runs in daywatch's home (its working folder), with DAYWATCH_HOME and DAYWATCH_SECRETS when they are set
// here, and a PATH of its own (the system's folders and this node's).
//
// One service per computer (its label is daywatch's own: com.daywatch.watch, daywatch-watch.service), set up for one
// home. Set up, it is not trusted to be running because it was loaded: installService and restartService ask the
// service manager how it holds it, start it explicitly when it is loaded and not running (launchd can hold a start
// back), and then ask daywatch's own events socket for the watcher's hello, from the very process the manager names,
// within CONFIRM_MS. Not confirmed, they fail, with the last lines of the logs.
//
// installService changes nothing before it knows the new service can be set up: the file's text built (a path the
// service manager cannot hold is refused there), the logs folder and files checked and made, the new file written to
// its temporary name beside the old one; only then is the old service stopped, the new file moved into place and
// loaded. When a step after the stop fails, the file there before (its bytes, kept) is put back and loaded again.
//
// DAYWATCH_SERVICES=launchd|systemd picks the service manager's ways on any machine (the tests, with stand-ins).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME_DIR, STATE_PATH, ensureDirs } from './config.js';
import { carriedEnv } from './mcp-config.js';
import { runningWatcher } from './events.js';
import { acquireLock } from './file-lock.js';
import { writeWhole, stageWhole } from './write-whole.js';
import { safeText } from './safe-text.js';
import { WATCH_LOG, SERVICE_LOG, prepareLog, readLog, trimServiceLog } from './watch-log.js';
import * as launchd from './host/launchd.js';
import * as systemd from './host/systemd.js';

const chosen = process.env.DAYWATCH_SERVICES;
export const MANAGER = chosen === 'launchd' || chosen === 'systemd' ? chosen : process.platform === 'darwin' ? 'launchd' : 'systemd';
export const host = MANAGER === 'launchd' ? launchd : systemd;
/** How long the service has to say it runs (its watcher's hello), and an old one to stop. */
export const CONFIRM_MS = Number(process.env.DAYWATCH_SERVICE_WAIT_MS) || 15_000;
const STOP_MS = Number(process.env.DAYWATCH_SERVICE_WAIT_MS) || 15_000;
const LOCK = path.join(HOME_DIR, 'service.lock');
const DEFAULT_HOME = path.join(os.homedir(), '.daywatch');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** This daywatch's bin, by its real absolute path. */
export function selfBin() {
  return fs.realpathSync(fileURLToPath(new URL('../bin/daywatch.js', import.meta.url)));
}

/**
 * The node to start the service with: this one, but Homebrew's stable link (/opt/homebrew/bin/node) rather than the
 * Cellar folder of one version, which goes with the next `brew upgrade`.
 */
export function stableNode(execPath = process.execPath, { realpath = fs.realpathSync } = {}) {
  if (!/\/Cellar\//.test(execPath)) return execPath;
  for (const name of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    try { if (realpath(name) === realpath(execPath)) return name; } catch { /* not there */ }
  }
  return execPath;
}

/**
 * Why this daywatch is not one to run a service from for long, or null: a git worktree (removed once its work is
 * done), a node of a version manager (gone with that version). Said, not refused.
 */
export function unfitToStay(bin = selfBin(), node = stableNode()) {
  const root = path.dirname(path.dirname(bin));
  try { if (fs.statSync(path.join(root, '.git')).isFile()) return `${root} is a git worktree: the service stops working once it is removed (install it from the main checkout or an installed daywatch)`; } catch { /* no .git file: not a worktree */ }
  if (/\/\.(nvm|asdf|volta|fnm)\//.test(node)) return `node is ${node}, of a version manager: the service stops working when that version goes (daywatch doctor says so; daywatch service install sets it up again)`;
  return null;
}

/** The PATH the service runs with: this node's folder, then the system's (where osascript, afplay, notify-send are). */
function servicePathVar(node) {
  return [...new Set([path.dirname(node), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
}

/** What the service is to run, now: { args, env, cwd, log (where the manager puts what the process prints: service.log) }. */
export function wanted() {
  const node = stableNode();
  return { args: [node, selfBin(), 'watch', '--service'], env: { PATH: servicePathVar(node), ...carriedEnv() }, cwd: HOME_DIR, log: SERVICE_LOG };
}

/** One folder under two names (/tmp and /private/tmp on a Mac, a link) is one folder. */
const sameFolder = (a, b) => {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  return real(a) === real(b);
};

/**
 * How the service stands (read only: the file, the state, and the service manager asked):
 *   { manager, name, file, installed, loaded, running, pid, state, lastExit, failingRepeatedly,
 *     current (the file is what installService would write now), why (when not current),
 *     runs: { node, bin, home } (what the file says), standing: 'none' | 'ours' | 'elsewhere' | 'unknown',
 *     stoodAside: { at, watcherPid, watcherSince } (not running: its watcher last stood aside for one in a terminal) }
 */
export function describeService() {
  const file = host.servicePath();
  const out = { manager: MANAGER, name: host.serviceName, file, installed: false, loaded: false, running: false, pid: null, current: false, standing: 'none' };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  out.installed = true;
  Object.assign(out, host.state());
  if (!out.running) { const aside = stoodAside(); if (aside) out.stoodAside = aside; }
  const back = host.readBack(text, file);
  if (back.unknown) return { ...out, standing: 'unknown', why: `what it runs cannot be told from its file: ${back.unknown}` };
  const [node = '', bin = ''] = back.args;
  const home = path.resolve(back.env.DAYWATCH_HOME || DEFAULT_HOME);
  out.runs = { node, bin, home };
  out.standing = sameFolder(home, HOME_DIR) ? 'ours' : 'elsewhere';
  let now;
  try { now = host.serviceText(wanted()); } catch { now = null; }
  out.current = now !== null && text === now;
  if (!out.current) {
    const want = wanted();
    const gone = (p) => (p && !fs.existsSync(p) ? ' (no longer there)' : '');
    out.why = bin !== want.args[1] ? `it runs ${bin || 'something else'}${gone(bin)}, not this daywatch (${want.args[1]})`
      : node !== want.args[0] ? `it runs node ${node || '(none)'}${gone(node)}, not ${want.args[0]}`
        : out.standing !== 'ours' ? `it runs on ${home}, not on ${HOME_DIR}`
          : 'its file is not what this daywatch writes (another version wrote it, or it was changed)';
  }
  return out;
}

/** The state key the service's watcher notes, when it stands aside for a watcher in a terminal (src/watch.js). */
export const STOOD_ASIDE_KEY = 'serviceStoodAside';

/** What the service's watcher noted when it last stood aside (read only), or null. */
function stoodAside() {
  try {
    const v = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))?.[STOOD_ASIDE_KEY];
    return v && typeof v === 'object' && typeof v.at === 'string' ? { at: v.at, watcherPid: Number.isInteger(v.watcherPid) ? v.watcherPid : null, watcherSince: typeof v.watcherSince === 'string' ? v.watcherSince : null } : null;
  } catch { return null; }
}

/** The last `n` lines of a log of the service's (the watcher's own by default), each made safe to print. */
export function logTail(n = 20, file = WATCH_LOG) {
  const text = readLog(file, 64 * 1024);
  if (text === null) return [];
  return text.split('\n').filter((l) => l.trim()).slice(-n).map((l) => safeText(l));
}

/** A watcher answering for this home that the service would only yield to (one in a terminal), or something else on its socket: refused. */
async function checkNoOther(d) {
  const w = await runningWatcher();
  if (!w) return null;
  if (w.kind === 'daywatch' && (w.service || (d.pid && w.pid === d.pid))) return w;
  if (w.kind === 'daywatch') {
    throw new Error(`daywatch watch runs in a terminal for ${HOME_DIR} (pid ${w.pid}): the service would only yield to it. Stop it first (Ctrl-C where it runs, or kill ${w.pid}), then run this again. Nothing was changed`);
  }
  throw new Error(`something that is not a daywatch watcher for this home holds ${path.join(HOME_DIR, 'events.sock')}: the service could not start over it. Stop what holds it (or remove the file if nothing does), then run this again. Nothing was changed`);
}

/** Waits until the watcher `pid` (or, with none known, a service watcher) no longer answers for this home. */
async function untilGone(pid) {
  const until = Date.now() + STOP_MS;
  for (;;) {
    const w = await runningWatcher({ timeoutMs: 1000 });
    const still = w?.kind === 'daywatch' && (pid ? w.pid === pid : w.service);
    if (!still) return;
    if (Date.now() > until) throw new Error(`the service's watcher (pid ${w.pid}) did not stop within ${Math.round(STOP_MS / 1000)} s: nothing new was started. Stop it (kill ${w.pid}), then run this again`);
    await pause(200);
  }
}

/**
 * The service confirmed as running: the manager asked how it holds it; loaded and not running, started explicitly
 * (once); then its watcher's hello on the events socket, from the process the manager names (not `previousPid`'s),
 * within CONFIRM_MS. → { pid, since, started (whether it had to be started explicitly) }; not confirmed: throws (code
 * NOT_CONFIRMED, with `tail`: the last lines of the log, and `state`: how the manager last held it).
 */
export async function confirmService({ previousPid = null, say = () => {} } = {}) {
  const until = Date.now() + CONFIRM_MS;
  let started = false;
  let st = null;
  for (;;) {
    st = host.state();
    if (st.loaded && !st.running && !started) {
      say(`${MANAGER} holds it loaded but not running (${st.state || 'not running'}): started explicitly`);
      try { host.start(); } catch (e) { say(safeText(e.message)); }
      started = true;
      st = host.state();
    }
    if (st.running && st.pid && st.pid !== previousPid) {
      const w = await runningWatcher({ timeoutMs: 1000 });
      if (w?.kind === 'daywatch' && w.pid === st.pid) return { pid: st.pid, since: w.since, started };
    }
    if (Date.now() > until) break;
    await pause(250);
  }
  const how = !st.loaded ? `${MANAGER} does not hold it` : st.running ? `${MANAGER} runs it (pid ${st.pid}), and its watcher did not answer` : `${MANAGER}: ${st.state || 'not running'}${st.lastExit !== undefined ? `, last exit ${st.lastExit}` : ''}`;
  throw Object.assign(new Error(`the service could not be confirmed as running within ${Math.round(CONFIRM_MS / 1000)} s (${how})`), { code: 'NOT_CONFIRMED', tail: logTail(20), serviceTail: logTail(20, SERVICE_LOG), state: st });
}

/**
 * The service set up as this daywatch's, for this home, and confirmed running. One there already is replaced: its
 * watcher stopped first (and waited for), so the one-per-home guard does not refuse the new one; but only once
 * everything that can be checked and made beforehand is (the text, the logs, the new file at its temporary name). A
 * step after the stop that fails puts the file there before back, and loads it again. A watcher in a terminal for this
 * home is refused before anything changes. → { pid, since, started, file, replaced, movedFrom }.
 */
export async function installService({ say = () => {} } = {}) {
  ensureDirs();
  const unlock = acquireLock(LOCK, { busy: 'the service is being set up by another daywatch: try again' });
  try {
    const spec = wanted();
    const text = host.serviceText(spec); // (a path the service manager cannot hold is refused here, before anything changes)
    const before = describeService();
    await checkNoOther(before);
    // everything that can be made before the old one stops: the logs, the new file at its temporary name
    const file = host.servicePath();
    let previous = null;
    let staged;
    const unchanged = (e, why = e.message) => Object.assign(new Error(`${why}. Nothing was changed${before.running ? ': the service there before runs on' : ''}`), { code: e.code });
    try { prepareLog(WATCH_LOG, spec.log); } catch (e) { throw unchanged(e); }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (before.installed) { try { previous = fs.readFileSync(file); } catch { /* gone meanwhile */ } }
      staged = stageWhole(file, text, { mode: 0o600 });
    } catch (e) {
      throw unchanged(e, e.code === 'EACCES' || e.code === 'EPERM' ? `${path.dirname(file)} cannot be written (${e.code}): make it writable (chmod u+rwx ${path.dirname(file)})` : e.message);
    }
    trimServiceLog(spec.log);
    let changed = false; // (the old one stopped, or the new file moved into place: from here a failure puts the old one back)
    try {
      if (before.installed && before.loaded && host.unload()) { changed = true; say(`the service there before stopped${before.pid ? ` (pid ${before.pid})` : ''}`); }
      await untilGone(before.pid);
      staged.commit();
      changed = true;
      host.load(file);
      const r = await confirmService({ say });
      return { ...r, file, replaced: before.installed, movedFrom: before.standing === 'elsewhere' ? before.runs.home : null };
    } catch (e) {
      staged.discard();
      if (previous !== null && changed) await putBack(file, previous, { load: before.loaded, e });
      throw e;
    }
  } finally { unlock(); }
}

/**
 * After a failed replacement: the new service unloaded (if it was loaded), the file there before put back as it was
 * (`bytes`), and loaded again when it was loaded (`load`), then asked whether it runs; what happened is added to the
 * error `e`'s message.
 */
async function putBack(file, bytes, { load, e }) {
  const done = [];
  try {
    try { host.unload(); } catch { /* not loaded */ }
    writeWhole(file, bytes, { mode: 0o600 });
    done.push('the service there before was put back as it was');
    if (load) {
      host.load(file);
      try { const r = await confirmService({}); done.push(`and runs again (pid ${r.pid})`); } catch { done.push('and loaded again, but not confirmed running (daywatch doctor says why)'); }
    }
  } catch (again) {
    done.push(`putting the one there before back failed too (${again.message}): daywatch service install sets it up again`);
  }
  e.message = `${e.message}; ${done.join(' ')}`;
}

/** Why a service here may not be restarted or removed from this home, or null. */
function notOurs(d, what) {
  if (d.standing === 'elsewhere') return `the service set up on this computer runs on ${d.runs.home}, not on ${HOME_DIR}: ${what} it from there (DAYWATCH_HOME=${d.runs.home} daywatch service ${what}); daywatch service install sets it up for this home instead`;
  if (d.standing === 'unknown') return `${d.why}: it is not ${what === 'remove' ? 'removed' : 'restarted'} from here. ${what === 'remove' ? `Remove it by hand (${MANAGER === 'systemd' ? `systemctl --user disable --now ${host.serviceName}; rm ${d.file}` : `launchctl bootout gui/$(id -u)/${host.serviceName}; rm ${d.file}`})` : 'daywatch service install sets it up again as this daywatch\'s'}`;
  return null;
}

/** The service restarted, and confirmed running (a new process). Only one set up as this daywatch's, for this home. */
export async function restartService({ say = () => {} } = {}) {
  ensureDirs();
  const unlock = acquireLock(LOCK, { busy: 'the service is being set up by another daywatch: try again' });
  try {
    const d = describeService();
    if (!d.installed) throw new Error('no service is set up: daywatch service install sets it up and starts it');
    const refused = notOurs(d, 'restart');
    if (refused) throw new Error(refused);
    if (!d.current) throw new Error(`the service is not set up as this daywatch: ${d.why}. daywatch service install sets it up again as this one (and starts it)`);
    await checkNoOther(d);
    try { prepareLog(WATCH_LOG, SERVICE_LOG); } catch (e) { throw new Error(`${e.message}. Nothing was changed`); }
    trimServiceLog();
    if (!d.loaded) host.load(d.file);
    else host.start({ again: true });
    return { ...(await confirmService({ previousPid: d.pid, say })), file: d.file };
  } finally { unlock(); }
}

/**
 * The service stopped and its file removed (its watcher waited for). Only one set up for this home. → { removed,
 * file } (removed false: there was none).
 */
export async function removeService() {
  ensureDirs();
  const unlock = acquireLock(LOCK, { busy: 'the service is being set up by another daywatch: try again' });
  try {
    const d = describeService();
    if (!d.installed) return { removed: false, file: d.file };
    const refused = notOurs(d, 'remove');
    if (refused) throw new Error(refused);
    host.unload();
    fs.rmSync(d.file, { force: true });
    host.forget();
    await untilGone(d.pid);
    return { removed: true, file: d.file };
  } finally { unlock(); }
}
