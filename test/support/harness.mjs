// The mail, calendar and watcher tests' bench: a throwaway HOME and DAYWATCH_HOME, the file-based secrets store, TZ=UTC
// (the dates shown are pinned), and daywatch run with the stand-in client of test/support/stub-core.mjs: what it
// answers is set with fixture(), what was asked of it read with calls(). The programs that show a notification or play
// a sound are stand-ins (test/support/alerts/): what they were asked is read with alerts().
//
// The PATH of every test is made here from scratch (sandboxPath), never the inherited one: the stand-in folders, then
// test/support/refuse/ (a stand-in that runs nothing and fails, for each program the system folders hold that daywatch
// may run: security, launchctl, systemctl, loginctl, journalctl, open, xdg-open), a folder holding `node` alone, and
// the system folders for sh and the basic tools. A bench checks as it starts that every program it stands in for
// resolves to its stand-in (assertStandIns), and fails at once otherwise: a stand-in missing never falls through to
// the real program.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
export const BIN = path.join(here, '..', '..', 'bin', 'daywatch.js');
const STUB = pathToFileURL(path.join(here, 'stub-core.mjs')).href;
const TTY = pathToFileURL(path.join(here, 'tty.mjs')).href;
export const ALERTS = path.join(here, 'alerts');
/** What the system folders hold that daywatch may run, refused in the tests unless a test stands in for it. */
export const REFUSE = path.join(here, 'refuse');
export const REFUSED = ['security', 'launchctl', 'systemctl', 'loginctl', 'journalctl', 'open', 'xdg-open'];
/** The programs of test/support/alerts/. */
export const ALERT_PROGRAMS = ['osascript', 'afplay', 'notify-send', 'paplay', 'pw-play'];
/** The system folders on a test's PATH: sh and the basic tools. */
export const SYSTEM_DIRS = ['/usr/bin', '/bin'];

/** A folder in `home` holding `node` alone (a link to this node): node on the PATH, nothing else of its folder. */
export function nodeDir(home) {
  const d = path.join(home, 'path-node');
  fs.mkdirSync(d, { recursive: true });
  if (!fs.existsSync(path.join(d, 'node'))) fs.symlinkSync(process.execPath, path.join(d, 'node'));
  return d;
}
/** A test's PATH, from scratch: `standIns` first, then the refusing stand-ins, node alone, the system folders. */
export function sandboxPath(home, standIns = []) {
  return [...standIns, REFUSE, nodeDir(home), ...SYSTEM_DIRS].join(path.delimiter);
}
/** Where `program` resolves on `PATH` (the first executable file of that name), or null. */
export function which(program, PATH) {
  for (const d of String(PATH).split(path.delimiter)) {
    const p = path.join(d, program);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* not here */ }
  }
  return null;
}
/** Each program of `expected` ({ program: folder }) resolves on `PATH` to its folder's stand-in: asserted, at once. */
export function assertStandIns(PATH, expected) {
  for (const [program, dir] of Object.entries(expected)) {
    const found = which(program, PATH);
    assert.equal(found && path.dirname(found), dir, `${program} resolves to ${found ?? 'nothing'} on the test's PATH, not to its stand-in in ${dir}`);
  }
}
/**
 * For a test file that runs daywatch in its own process (or children with its environment), outside a bench: its
 * PATH made from scratch in `home` (the refusing stand-ins, node alone, the system folders), and checked.
 */
export function useSandboxPath(home) {
  process.env.PATH = sandboxPath(home);
  assertStandIns(process.env.PATH, standInsOf(home, false));
}
/** What a bench's PATH stands in for: the alerts, the refused programs, node. */
const standInsOf = (home, alerts = true) => ({
  ...(alerts ? Object.fromEntries(ALERT_PROGRAMS.map((p) => [p, ALERTS])) : {}),
  ...Object.fromEntries(REFUSED.map((p) => [p, REFUSE])),
  node: nodeDir(home)
});

export function bench(prefix) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = path.join(home, 'dwhome');
  const stub = path.join(home, 'stub.json');
  const log = path.join(home, 'calls.log');
  const alertsLog = path.join(home, 'alerts.log');
  const PATH = sandboxPath(home, [ALERTS]);
  assertStandIns(PATH, standInsOf(home));
  const env = { ...process.env, HOME: home, DAYWATCH_HOME: dir, DAYWATCH_SECRETS: 'file', NO_COLOR: '1', TZ: 'UTC', DW_STUB: stub, DW_STUB_LOG: log, DW_ALERTS_LOG: alertsLog, PATH };
  delete env.VISUAL;
  delete env.EDITOR;
  const argv = (args, { tty = false } = {}) => ['--import', STUB, ...(tty ? ['--import', TTY] : []), BIN, ...args];
  return {
    home, dir, env,
    /** daywatch with these arguments: { status, stdout, stderr }. `tty`: stdin and stdout look like a terminal. */
    cli(args, { tty = false, extraEnv = {}, ...opts } = {}) {
      return spawnSync(process.execPath, argv(args, { tty }), { encoding: 'utf8', env: { ...env, ...extraEnv }, timeout: 60_000, input: '', ...opts });
    },
    /** How node is started to run daywatch with these arguments and the stand-in client (an MCP client starts `mcp` so). */
    argv,
    /** daywatch with stdin open and never written to, nor closed (an agent's, CI's); killed after `ms`. */
    openStdin(args, { extraEnv = {}, ms = 15_000 } = {}) {
      return new Promise((resolve) => {
        const p = spawn(process.execPath, argv(args), { env: { ...env, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        p.stdout.on('data', (d) => { stdout += d; });
        p.stderr.on('data', (d) => { stderr += d; });
        const timer = setTimeout(() => p.kill(), ms);
        p.on('exit', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); });
      });
    },
    /**
     * daywatch left running (`daywatch watch`): { child, out() (stdout and stderr so far), until(test, ms) (resolves
     * once test(out()) holds, rejects after ms), stop(signal) (resolves with { status, signal } once it exited) }.
     */
    start(args, { extraEnv = {} } = {}) {
      const child = spawn(process.execPath, argv(args), { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      child.stdout.on('data', (d) => { text += d; });
      child.stderr.on('data', (d) => { text += d; });
      const exited = new Promise((resolve) => child.on('exit', (status, signal) => resolve({ status, signal })));
      const out = () => text;
      return {
        child, out, exited,
        async until(ok, ms = 20_000) {
          const end = Date.now() + ms;
          while (!ok(text)) {
            if (Date.now() > end || child.exitCode !== null) throw new Error(`not seen in time; the output so far:\n${text}`);
            await new Promise((r) => setTimeout(r, 50));
          }
        },
        stop(signal = 'SIGTERM') { if (child.exitCode === null) child.kill(signal); return exited; }
      };
    },
    /** What the stand-in notification and sound programs were asked: [{ program, args }]. */
    alerts() {
      try { return fs.readFileSync(alertsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
    },
    /** config.json with these accounts (each read its password from an environment variable never set: never asked). */
    accounts(accounts) {
      fs.mkdirSync(dir, { recursive: true });
      const out = {};
      for (const [name, a] of Object.entries(accounts)) out[name] = { credentials: { source: 'env', env: 'DW_TEST_NEVER_SET' }, ...a };
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ accounts: out, ...(Object.keys(out).length > 1 ? { defaultAccount: Object.keys(out)[0] } : {}) }));
    },
    fixture(data) { fs.writeFileSync(stub, JSON.stringify(data)); fs.rmSync(log, { force: true }); },
    calls(m) {
      let lines = [];
      try { lines = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* none */ }
      return m ? lines.filter((c) => c.m === m) : lines;
    },
    clearCalls() { fs.rmSync(log, { force: true }); },
    forgetListings() { for (const f of ['last-list.json', 'last-calendar.json']) fs.rmSync(path.join(dir, f), { force: true }); },
    done() { fs.rmSync(home, { recursive: true, force: true }); }
  };
}
