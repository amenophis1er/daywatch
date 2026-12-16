// The watcher as a background service (`daywatch service install | remove | restart | status`, src/service.js): the
// LaunchAgent and the systemd user unit as written (paths, label, environment, log, restart policy, permissions), what
// is asked of the service manager, the explicit start of a job held loaded and not running, the confirmation by the
// watcher's own hello (the real `daywatch watch --service`, started by the stand-in manager), the failure with the
// log's last lines when it never comes up; installing over one, removing, restarting; nothing written outside the
// throwaway HOME; a refused second watcher that does not become a restart loop. The managers are stand-ins
// (test/support/services/), on a PATH that holds no real one (test/support/service-bench.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { serviceBench, alive, until } from './support/service-bench.mjs';
import { BIN } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WATCH_FS = pathToFileURL(path.join(here, 'support', 'watch-fs.mjs')).href;
const realBin = fs.realpathSync(BIN);
const mode = (p) => fs.statSync(p).mode & 0o777;
const pidOf = (out) => Number(/\(pid (\d+): its watcher answered/.exec(out)?.[1]);

const plistValue = (text, key) => new RegExp(`<key>${key}</key>\\s*<(?:string|integer)>([^<]*)</`).exec(text)?.[1];
const plistArgs = (text) => [.../<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)[1].matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
const plistEnv = (text) => Object.fromEntries([.../<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)[1].matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => [m[1], m[2]]));

// --- launchd ---------------------------------------------------------------------

const mac = serviceBench('dw-svc-mac-', 'launchd');
test.after(() => mac.done());
// (what this process imports of src/ reads a throwaway home, never the person's)
process.env.DAYWATCH_HOME = mac.dir;
process.env.DAYWATCH_SECRETS = 'file';

test('install (launchd): the LaunchAgent as written, the commands sent, and the service confirmed running by its watcher\'s hello', async () => {
  const r = mac.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /✓ the service is set up and runs: com\.daywatch\.watch \(pid \d+: its watcher answered on the events socket\)/);
  const pid = pidOf(r.stdout);
  assert.equal(mac.serviceState().pid, pid, 'the process launchd runs is the one that answered');
  assert.ok(alive(pid));

  const text = fs.readFileSync(mac.serviceFile, 'utf8');
  assert.equal(mode(mac.serviceFile), 0o600, 'the plist is the person\'s alone');
  assert.equal(plistValue(text, 'Label'), 'com.daywatch.watch');
  const args = plistArgs(text);
  assert.equal(args.length, 4);
  assert.ok(path.isAbsolute(args[0]) && fs.realpathSync(args[0]) === fs.realpathSync(process.execPath), `this node, by an absolute path: ${args[0]}`);
  assert.deepEqual(args.slice(1), [realBin, 'watch', '--service'], 'this daywatch, by its absolute path');
  assert.match(text, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(text, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key><false\/>\s*<\/dict>/, 'restarted only when it fails');
  assert.equal(plistValue(text, 'ThrottleInterval'), '30');
  assert.equal(plistValue(text, 'Umask'), '63', 'what launchd makes for it is the person\'s alone (077)');
  assert.equal(plistValue(text, 'WorkingDirectory'), mac.dir, 'it runs in daywatch\'s home, not a project');
  assert.equal(plistValue(text, 'StandardOutPath'), mac.serviceLogFile, 'what the process prints itself: service.log, not the watcher\'s rotated watch.log');
  assert.equal(plistValue(text, 'StandardErrorPath'), mac.serviceLogFile);
  const env = plistEnv(text);
  assert.equal(env.DAYWATCH_HOME, mac.dir);
  assert.equal(env.DAYWATCH_SECRETS, 'file');
  assert.deepEqual(Object.keys(env).sort(), ['DAYWATCH_HOME', 'DAYWATCH_SECRETS', 'PATH']);
  assert.equal(mode(path.dirname(mac.logFile)), 0o700);
  assert.equal(mode(mac.logFile), 0o600);
  assert.equal(mode(mac.serviceLogFile), 0o600);
  // what was asked of launchctl: its state, enabled, bootstrapped in the gui domain; then asked how it holds it; no kickstart
  const asked = mac.serviceCalls().map((c) => c.args.join(' '));
  const uid = process.getuid();
  assert.ok(asked.indexOf(`enable gui/${uid}/com.daywatch.watch`) >= 0, asked.join('\n'));
  assert.ok(asked.indexOf(`bootstrap gui/${uid} ${mac.serviceFile}`) > asked.indexOf(`enable gui/${uid}/com.daywatch.watch`));
  assert.ok(asked.slice(asked.indexOf(`bootstrap gui/${uid} ${mac.serviceFile}`)).includes(`print gui/${uid}/com.daywatch.watch`), 'asked how it holds it after loading');
  assert.ok(!asked.some((a) => a.startsWith('kickstart')), 'started at load: no explicit start');
  // the watcher it runs logs to the file itself
  await until(() => fs.readFileSync(mac.logFile, 'utf8').includes('started as the service'));
  // status says so: the watcher, as the service, with its pid
  const st = JSON.parse(mac.cli(['status', '--json']).stdout);
  assert.deepEqual([st.watcher.running, st.watcher.how, st.watcher.pid], [true, 'service', pid]);
  assert.deepEqual([st.service.installed, st.service.running, st.service.current, st.service.standing], [true, true, true, 'ours']);
});

test('install over an existing service: the running watcher stopped first, then the new one confirmed', () => {
  const before = mac.serviceState().pid;
  assert.ok(alive(before));
  mac.clearServiceCalls();
  const r = mac.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`the service there before stopped \\(pid ${before}\\)`));
  assert.match(r.stdout, /was set up again and runs/);
  const after = pidOf(r.stdout);
  assert.notEqual(after, before);
  assert.equal(alive(before), false, 'the one before is gone');
  const asked = mac.serviceCalls().map((c) => c.args[0]);
  assert.ok(asked.indexOf('bootout') >= 0 && asked.indexOf('bootout') < asked.indexOf('bootstrap'), asked.join(' '));
});

test('restart: a new process, confirmed the same way', () => {
  const before = mac.serviceState().pid;
  mac.clearServiceCalls();
  const r = mac.cli(['service', 'restart']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /was restarted and runs: com\.daywatch\.watch/);
  assert.notEqual(pidOf(r.stdout), before);
  assert.equal(alive(before), false);
  assert.ok(mac.serviceCalls().some((c) => c.args.join(' ') === `kickstart -k gui/${process.getuid()}/com.daywatch.watch`));
  // service status, as data
  const st = JSON.parse(mac.cli(['service', 'status', '--json']).stdout);
  assert.deepEqual([st.installed, st.loaded, st.running, st.pid, st.current], [true, true, true, pidOf(r.stdout), true]);
});

test('a watcher in a terminal for this home: install is refused before anything changes', async () => {
  const pid = mac.serviceState().pid;
  mac.cli(['service', 'remove']);
  assert.equal(alive(pid), false);
  const w = mac.start(['watch']);
  try {
    await w.until((o) => o.includes('event socket at'));
    const r = mac.cli(['service', 'install']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`daywatch watch runs in a terminal for .* \\(pid ${w.child.pid}\\): the service would only yield to it\\. Stop it first`));
    assert.equal(fs.existsSync(mac.serviceFile), false, 'nothing written');
  } finally { await w.stop(); }
});

test('remove: stopped, its file gone, what was kept said; removing again says there is none', () => {
  let r = mac.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr);
  const pid = pidOf(r.stdout);
  r = mac.cli(['service', 'remove']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /✓ the service is stopped and removed/);
  assert.match(r.stdout, /kept: the settings and rules \(.*\), the passwords and sign-ins \(.*\), the logs \(.*logs\)/);
  assert.equal(fs.existsSync(mac.serviceFile), false);
  assert.equal(alive(pid), false);
  assert.equal(mac.serviceState().loaded, false);
  assert.ok(fs.existsSync(mac.logFile), 'the log is kept');
  r = mac.cli(['service', 'remove']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no service was set up/);
  assert.match(mac.cli(['service']).stdout, /not set up — daywatch service install/);
});

test('loaded and not running (launchd held the start back): started explicitly with kickstart, then confirmed', () => {
  mac.clearServiceCalls();
  const r = mac.cli(['service', 'install'], { extraEnv: { DW_LAUNCHD_HOLD: '1' } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /launchd holds it loaded but not running \(not running\): started explicitly/);
  assert.match(r.stdout, /runs: com\.daywatch\.watch/);
  const asked = mac.serviceCalls().map((c) => c.args.join(' '));
  const boot = asked.findIndex((a) => a.startsWith('bootstrap'));
  const kick = asked.findIndex((a) => a === `kickstart gui/${process.getuid()}/com.daywatch.watch`);
  assert.ok(boot >= 0 && kick > boot, asked.join('\n'));
  assert.equal(asked.filter((a) => a.startsWith('kickstart')).length, 1, 'once');
  mac.cli(['service', 'remove']);
});

test('a service that never comes up: install exits non-zero, with the last lines of its log', () => {
  const r = mac.cli(['service', 'install'], { extraEnv: { DW_SERVICE_BROKEN: '1', DAYWATCH_SERVICE_WAIT_MS: '2500' } });
  assert.equal(r.status, 1, r.stdout);
  assert.doesNotMatch(r.stdout, /✓/);
  assert.match(r.stderr, /What it printed itself, as launchd caught it \(.*service\.log\):\n.*\n?[\s\S]*Cannot find module '\/nonexistent\/daywatch\/bin\/daywatch\.js'/);
  assert.doesNotMatch(fs.readFileSync(mac.logFile, 'utf8'), /Cannot find module/, 'not in the watcher\'s own log');
  assert.match(r.stderr, /Error: the service could not be confirmed as running within 3 s \(launchd: not running, last exit 1\)/);
  // doctor names it, and how to fix it
  const d = mac.cli(['doctor']);
  assert.equal(d.status, 1);
  assert.match(d.stdout, /✗ the service is loaded and not running \(not running, last exit 1\)\n {3}fix: daywatch service restart/);
  // what it printed itself (service.log): its size, and its last lines, since it does not run
  assert.match(d.stdout, /• what the service printed itself: .*logs\/service\.log, \d+(\.\d)? (bytes|KB)[^\n]*\n(?: {5}.*\n)*? {5}.*ERR_MODULE_NOT_FOUND/);
  // launchd starting it again and again (its runs, with a failed last exit): said plainly
  fs.writeFileSync(mac.serviceStatePath, JSON.stringify({ ...mac.serviceState(), starts: 6 }));
  const again6 = mac.cli(['doctor']);
  assert.match(again6.stdout, /✗ the service fails to start, again and again \(not running, last exit 1, started 6 times\): what it printed is below/);
  assert.match(mac.cli(['status']).stdout, /Service: +○ com\.daywatch\.watch loaded, not running \(not running, last exit 1\) — it fails to start, again and again — daywatch doctor/);
  // daywatch logs shows it after watch.log, and alone with --service
  const lg = mac.cli(['logs']);
  assert.match(lg.stdout, /— what the service printed itself, as its manager caught it \(.*service\.log\):\n[\s\S]*ERR_MODULE_NOT_FOUND/);
  const only = mac.cli(['logs', '--service']);
  assert.match(only.stdout, /Cannot find module/);
  assert.doesNotMatch(only.stdout, /started as the service/, 'service.log alone');
  // set up again as it should be: replaced, and confirmed
  const again = mac.cli(['service', 'install']);
  assert.equal(again.status, 0, again.stderr);
  mac.cli(['service', 'remove']);
});

test('the service set up for another home is not restarted nor removed from here; install moves it, and says so', () => {
  const other = path.join(mac.home, 'other-home');
  let r = mac.cli(['service', 'install'], { extraEnv: { DAYWATCH_HOME: other } });
  assert.equal(r.status, 0, r.stderr);
  for (const sub of ['restart', 'remove']) {
    r = mac.cli(['service', sub]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`runs on ${other.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, not on .*: ${sub} it from there \\(DAYWATCH_HOME=`));
  }
  assert.match(mac.cli(['status']).stdout, /Service: +○ com\.daywatch\.watch runs on another home/);
  r = mac.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`it ran on ${other.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} before: it now runs on`));
  mac.cli(['service', 'remove']);
});

test('nothing is written outside the throwaway HOME (every path given to node:fs with LaunchAgents in it is under it)', () => {
  const log = path.join(mac.home, 'fs-calls.log');
  const run = (args) => spawnSync(process.execPath, ['--import', WATCH_FS, BIN, ...args], { encoding: 'utf8', env: { ...mac.env, WATCH_FS_NAME: 'LaunchAgents', WATCH_FS_LOG: log }, timeout: 60_000 });
  for (const args of [['service', 'install'], ['service', 'restart'], ['status'], ['doctor'], ['service', 'remove']]) {
    const r = run(args);
    assert.ok(r.status === 0 || args[0] === 'doctor', `${args.join(' ')}: ${r.stderr}`);
  }
  const paths = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => l.slice(l.indexOf(' ') + 1));
  assert.ok(paths.some((p) => p.endsWith('com.daywatch.watch.plist')), 'the watch saw the plist written');
  for (const p of paths) assert.ok(p.startsWith(mac.home + path.sep) || p.startsWith(fs.realpathSync(mac.home) + path.sep), `outside the throwaway HOME: ${p}`);
});

test('a refused second watcher: the service one yields and exits 0 (not restarted on success), the terminal one exits 1', async () => {
  const w = mac.start(['watch']);
  try {
    await w.until((o) => o.includes('event socket at'));
    const t0 = Date.now();
    const svc = mac.cli(['watch', '--service']);
    assert.equal(svc.status, 0, 'a success: KeepAlive SuccessfulExit false and Restart=on-failure do not start it again');
    assert.equal(svc.stdout, '', 'as the service it logs to its file, not its output');
    assert.ok(Date.now() - t0 < 10_000);
    const logText = fs.readFileSync(mac.logFile, 'utf8');
    assert.match(logText, new RegExp(`daywatch watch is already running for .* \\(pid ${w.child.pid}\\): one watcher at a time\\. The service yields to it and stays stopped`));
    const fg = mac.cli(['watch']);
    assert.equal(fg.status, 1, 'in a terminal: refused, as before');
    assert.equal(w.child.exitCode, null, 'the first one runs on');
  } finally { await w.stop(); }
  // and the policy in the files: restarted on failure only, at most every 30 s
  const { serviceText } = await import('../src/host/launchd.js');
  const { serviceText: unitText } = await import('../src/host/systemd.js');
  const spec = { args: ['/n', '/b', 'watch', '--service'], env: {}, cwd: '/h', log: '/h/logs/watch.log' };
  assert.match(serviceText(spec), /<key>SuccessfulExit<\/key><false\/>[\s\S]*<key>ThrottleInterval<\/key><integer>30<\/integer>/);
  assert.match(unitText(spec), /^Restart=on-failure$/m);
  assert.match(unitText(spec), /^RestartSec=30$/m);
});

test('service takes install, remove, restart or status; --json only with status; its help runs nothing', () => {
  let r = mac.cli(['service', 'start']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage: daywatch service install \| remove \| restart \| status/);
  r = mac.cli(['service', 'install', '--json']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--json goes with daywatch service status/);
  mac.clearServiceCalls();
  r = mac.cli(['service', 'install', '--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^daywatch service install\|remove\|restart\|status\n/);
  assert.deepEqual(mac.serviceCalls(), []);
  assert.equal(fs.existsSync(mac.serviceFile), false);
});

// --- systemd ---------------------------------------------------------------------

const linux = serviceBench('dw-svc-linux-', 'systemd');
test.after(() => linux.done());

test('install (systemd): the user unit as written, the commands sent, confirmed; lingering said; remove disables it', () => {
  let r = linux.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /✓ the service is set up and runs: daywatch-watch\.service \(pid \d+/);
  assert.match(r.stdout, /note: it runs while you are logged in; to run it from boot with nobody logged in: sudo loginctl enable-linger \S+/);
  const pid = pidOf(r.stdout);
  assert.equal(linux.serviceState().pid, pid);
  const text = fs.readFileSync(linux.serviceFile, 'utf8');
  assert.equal(mode(linux.serviceFile), 0o600);
  const exec = /^ExecStart=(.*)$/m.exec(text)[1].split(' ');
  assert.equal(exec.length, 4);
  assert.equal(fs.realpathSync(exec[0]), fs.realpathSync(process.execPath));
  assert.deepEqual(exec.slice(1), [realBin, 'watch', '--service']);
  for (const line of ['Type=simple', `WorkingDirectory=${linux.dir}`, 'Restart=on-failure', 'RestartSec=30', 'StartLimitIntervalSec=600', 'StartLimitBurst=5', 'UMask=0077',
    `Environment=DAYWATCH_HOME=${linux.dir}`, 'Environment=DAYWATCH_SECRETS=file', `StandardOutput=append:${linux.serviceLogFile}`, `StandardError=append:${linux.serviceLogFile}`, 'WantedBy=default.target']) {
    assert.ok(text.split('\n').includes(line), `${line}\n${text}`);
  }
  const asked = linux.serviceCalls().filter((c) => c.program === 'systemctl').map((c) => c.args.slice(1).join(' '));
  const order = ['daemon-reload', 'enable daywatch-watch.service', 'reset-failed daywatch-watch.service', 'start daywatch-watch.service'].map((a) => asked.indexOf(a));
  assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), asked.join('\n'));
  r = linux.cli(['service', 'restart']);
  assert.equal(r.status, 0, r.stderr);
  assert.notEqual(pidOf(r.stdout), pid);
  r = linux.cli(['service', 'remove']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(linux.serviceFile), false);
  const last = linux.serviceCalls().filter((c) => c.program === 'systemctl').map((c) => c.args.slice(1).join(' '));
  assert.ok(last.includes('stop daywatch-watch.service') && last.includes('disable daywatch-watch.service'), last.join('\n'));
});

test('a unit\'s paths are quoted as systemd reads them, and read back the same; a line break is refused', async () => {
  const { serviceText, readBack } = await import('../src/host/systemd.js');
  const spec = { args: ['/home/a b/node', '/opt/100% "day"/bin/daywatch.js', 'watch', '--service'], env: { DAYWATCH_HOME: '/data/$HOME 50%' }, cwd: '/data/x', log: '/data/x/logs/watch.log' };
  const text = serviceText(spec);
  assert.match(text, /^ExecStart="\/home\/a b\/node" "\/opt\/100%% \\"day\\"\/bin\/daywatch\.js" watch --service$/m);
  assert.match(text, /^Environment="DAYWATCH_HOME=\/data\/\$HOME 50%%"$/m);
  assert.deepEqual(readBack(text, '/nonexistent.service'), { args: spec.args, env: spec.env });
  assert.throws(() => serviceText({ ...spec, args: ['/n\nExecStartPre=/bin/evil'] }), /line break/);
  const { serviceText: plist } = await import('../src/host/launchd.js');
  assert.match(plist({ ...spec, args: ['/a&b/<node>'] }), /<string>\/a&amp;b\/&lt;node&gt;<\/string>/);
  assert.throws(() => plist({ ...spec, cwd: '/x\n</string>' }), /line break/);
});

// --- what the review found ---------------------------------------------------------

const unitFile = pathToFileURL(path.join(here, 'support', 'services', 'unit-file.mjs')).href;

test('every value of the unit is written by systemd\'s rules for its directive, and read back the same by a reader that models systemd (line continuation, quotes, escapes, specifiers)', async () => {
  const { readUnit, unitEntries } = await import(unitFile);
  const { serviceText, readBack } = await import('../src/host/systemd.js');
  // (the reader itself: a line ending in a backslash goes on; whitespace around a value dropped)
  assert.deepEqual(unitEntries('[Service]\nWorkingDirectory=/a\\\nRestart=on-failure\nUMask=0077   \n').map((e) => [e.key, e.value]), [['WorkingDirectory', '/a Restart=on-failure'], ['UMask', '0077']]);
  const spec = { args: ['/home/a b/node', '/opt/100% "day"/it\'s\\', 'watch', '--service'], env: { DAYWATCH_HOME: '/data/$HOME 50% \\', PATH: '/usr/bin:/bin' }, cwd: '/data/x y/100%', log: '/data/x y/100%/logs/service.log' };
  const text = serviceText(spec);
  assert.deepEqual(readUnit(text), spec, text);
  assert.deepEqual(readBack(text, '/nonexistent.service'), { args: spec.args, env: spec.env });
  // a path systemd takes as it is (WorkingDirectory, append:) cannot end in a backslash or a space, nor be relative: refused, said why
  for (const [cwd, why] of [['/data/home\\', /its working folder \(daywatch's home\), \/data\/home\\, ends in a backslash \(systemd reads the line as going on to the next one\)/], ['/data/home ', /ends in a space \(systemd drops it\)/], ['data/home', /is not absolute/]]) {
    assert.throws(() => serviceText({ ...spec, cwd }), why);
  }
  assert.throws(() => serviceText({ ...spec, log: '/data/logs/service.log\\' }), /its output file, .* ends in a backslash/);
  for (const bad of ['/a\tb', '/a\x1bb', '/a\x7f']) assert.throws(() => serviceText({ ...spec, args: [bad] }), /control character/);
  assert.throws(() => serviceText({ ...spec, args: ['node'] }), /its program \(node\) is not an absolute path/);
  // the plist: every value XML-escaped, control characters refused
  const { serviceText: plist, readBack: plistBack } = await import('../src/host/launchd.js');
  const p = plist({ ...spec, args: ['/a&b/<n>', '/q"\'x', 'watch'] });
  assert.match(p, /<string>\/a&amp;b\/&lt;n&gt;<\/string>\s*<string>\/q&quot;&apos;x<\/string>/);
  assert.deepEqual(plistBack(p).args, ['/a&b/<n>', '/q"\'x', 'watch']);
  for (const bad of ['/x\t', '/x\x01', '/x\ufffe', '/x\ud800']) assert.throws(() => plist({ ...spec, cwd: bad }), /control character, or one XML cannot hold/);
});

test('a home whose path systemd cannot hold (it ends in a backslash): install refuses before anything is stopped or written', () => {
  let r = linux.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const pid = pidOf(r.stdout);
  const before = fs.readFileSync(linux.serviceFile);
  const odd = path.join(linux.home, 'trail\\');
  fs.mkdirSync(odd, { mode: 0o700 });
  linux.clearServiceCalls();
  r = linux.cli(['service', 'install'], { extraEnv: { DAYWATCH_HOME: odd } });
  assert.equal(r.status, 1, r.stdout);
  assert.ok(alive(pid), 'the service there before runs on');
  assert.deepEqual(fs.readFileSync(linux.serviceFile), before, 'its unit unchanged');
  assert.ok(!linux.serviceCalls().some((c) => c.args.includes('stop')), 'nothing stopped');
  assert.match(r.stderr, /the service cannot be set up: the path of its working folder \(daywatch's home\), .*trail\\, ends in a backslash .*Nothing was changed/);
  linux.cli(['service', 'remove']);
});

test('a failed replacement leaves the service there before as it was: an unwritable service folder (nothing stopped), a load refused after the swap (put back, running)', () => {
  let r = mac.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const pid = pidOf(r.stdout);
  const folder = path.dirname(mac.serviceFile);
  // (what was there before, told apart from what install writes now)
  const before = Buffer.from(fs.readFileSync(mac.serviceFile, 'utf8').replace('</plist>', '<!-- the one before -->\n</plist>'));
  fs.writeFileSync(mac.serviceFile, before);
  fs.chmodSync(folder, 0o500);
  try {
    mac.clearServiceCalls();
    r = mac.cli(['service', 'install']);
    assert.equal(r.status, 1, r.stdout);
    assert.ok(alive(pid), 'still running');
    assert.equal(mac.serviceState().pid, pid);
    assert.deepEqual(fs.readFileSync(mac.serviceFile), before, 'its definition unchanged');
    assert.ok(!mac.serviceCalls().some((c) => c.args[0] === 'bootout'), 'nothing stopped');
    assert.match(r.stderr, new RegExp(`${folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} cannot be written \\(EACCES\\): make it writable .*Nothing was changed: the service there before runs on`));
  } finally { fs.chmodSync(folder, 0o700); }
  // the new file in place, and launchd refuses to load it: the one before put back, loaded, running
  const marker = path.join(mac.home, 'fail-load');
  fs.writeFileSync(marker, '');
  r = mac.cli(['service', 'install'], { extraEnv: { DW_SERVICE_FAIL_LOAD: marker } });
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(fs.readFileSync(mac.serviceFile), before, 'the definition before, byte for byte');
  assert.equal(mac.serviceState().loaded, true);
  assert.ok(alive(mac.serviceState().pid), 'running');
  assert.match(r.stderr, /launchctl bootstrap did not succeed \(5: Bootstrap failed: 5: Input\/output error\); the service there before was put back as it was and runs again \(pid (\d+)\)/);
  const back = Number(/runs again \(pid (\d+)\)/.exec(r.stderr)[1]);
  assert.equal(mac.serviceState().pid, back);
  assert.ok(alive(back));
  const st = JSON.parse(mac.cli(['status', '--json']).stdout);
  assert.deepEqual([st.watcher.running, st.watcher.pid], [true, back]);
  mac.cli(['service', 'remove']);
});

test('a failed replacement on systemd: a start refused after the swap puts the unit before back, started', () => {
  let r = linux.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const before = Buffer.from(`${fs.readFileSync(linux.serviceFile, 'utf8')}# the one before\n`);
  fs.writeFileSync(linux.serviceFile, before);
  const marker = path.join(linux.home, 'fail-start');
  fs.writeFileSync(marker, '');
  r = linux.cli(['service', 'install'], { extraEnv: { DW_SERVICE_FAIL_LOAD: marker } });
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(fs.readFileSync(linux.serviceFile), before, 'the unit before, byte for byte');
  assert.ok(alive(linux.serviceState().pid), 'running');
  assert.match(r.stderr, /systemctl --user start did not succeed .*; the service there before was put back as it was and runs again \(pid (\d+)\)/);
  const back = Number(/runs again \(pid (\d+)\)/.exec(r.stderr)[1]);
  assert.equal(linux.serviceState().pid, back);
  assert.ok(alive(back));
  linux.cli(['service', 'remove']);
});

test('a log that is a link: install refuses before anything changes, and the file it points to is not touched', () => {
  const logs = path.dirname(mac.logFile);
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
  const target = path.join(mac.home, 'not-a-log.txt');
  fs.writeFileSync(target, 'precious\n', { mode: 0o644 });
  fs.chmodSync(target, 0o644);
  for (const file of [mac.logFile, mac.serviceLogFile]) {
    fs.rmSync(file, { force: true });
    fs.symlinkSync(target, file);
    const r = mac.cli(['service', 'install']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is a symbolic link: .*Remove it \\(rm .*\\).*Nothing was changed`));
    assert.equal(fs.existsSync(mac.serviceFile), false, 'nothing written');
    assert.equal(fs.statSync(target).mode & 0o777, 0o644, 'not chmodded');
    assert.equal(fs.readFileSync(target, 'utf8'), 'precious\n', 'not written');
    fs.rmSync(file);
  }
  // a logs folder others can write in: refused too
  fs.chmodSync(logs, 0o777);
  try {
    const r = mac.cli(['service', 'install']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /can be written by others \(mode 777\).*chmod 700/);
    assert.equal(fs.existsSync(mac.serviceFile), false);
  } finally { fs.chmodSync(logs, 0o700); }
});

test('service.log is cut to its tail by install, and by the watcher as it starts', async () => {
  const fill = () => fs.writeFileSync(mac.serviceLogFile, Array.from({ length: 4000 }, (_, i) => `old error ${i} ${'x'.repeat(60)}`).join('\n') + '\n');
  fs.mkdirSync(path.dirname(mac.serviceLogFile), { recursive: true, mode: 0o700 });
  fill();
  let r = mac.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.statSync(mac.serviceLogFile).size <= 64 * 1024, `install: ${fs.statSync(mac.serviceLogFile).size}`);
  assert.match(fs.readFileSync(mac.serviceLogFile, 'utf8'), /old error 3999 x+\n$/, 'its tail kept');
  r = mac.cli(['service', 'remove']);
  assert.equal(r.status, 0, r.stderr);
  fill();
  const w = mac.start(['watch', '--service']);
  try {
    await until(() => fs.readFileSync(mac.logFile, 'utf8').includes(`started as the service (pid ${w.child.pid})`));
    await until(() => fs.statSync(mac.serviceLogFile).size <= 64 * 1024);
  } finally { await w.stop(); }
});

test('the quiet stop said: a terminal watcher says the service stands aside (at start and at exit); the service watcher notes why it stopped; status and doctor say it, with the command', async () => {
  let r = mac.cli(['service', 'install']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  process.kill(mac.serviceState().pid, 'SIGTERM'); // (its watcher gone: say, the person stopped it to run one by hand)
  await until(() => !alive(mac.serviceState().pid));
  const w = mac.start(['watch']);
  let since;
  try {
    await w.until((o) => o.includes('event socket at') && o.includes('stands aside'));
    assert.match(w.out(), /the service \(com\.daywatch\.watch\) is set up for this home: it stands aside while this watcher runs, and does not come back on its own; once this one is stopped: daywatch service restart/);
    // launchd starts the service's watcher again: it stands aside, exits 0, and notes why in the state
    const svc = mac.cli(['watch', '--service']);
    assert.equal(svc.status, 0);
    const state = JSON.parse(fs.readFileSync(path.join(mac.dir, 'state.json'), 'utf8'));
    assert.equal(state.serviceStoodAside.watcherPid, w.child.pid);
    since = state.serviceStoodAside.watcherSince;
    assert.ok(Date.parse(since) <= Date.now());
    const hm = `${String(new Date(since).getUTCHours()).padStart(2, '0')}:${String(new Date(since).getUTCMinutes()).padStart(2, '0')}`; // (the bench runs daywatch with TZ=UTC)
    const st = mac.cli(['status']);
    assert.match(st.stdout, new RegExp(`Service: +○ com\\.daywatch\\.watch installed, not running: it stood aside for a watcher started in a terminal at ${hm} — daywatch service restart \\(once that one has stopped\\)`));
    const d = mac.cli(['doctor']);
    assert.match(d.stdout, new RegExp(`• the service is installed, not running: it stood aside for a watcher started in a terminal at ${hm}; that one runs now \\(pid ${w.child.pid}\\): once it is stopped, daywatch service restart brings the service back`));
    assert.deepEqual(JSON.parse(mac.cli(['status', '--json']).stdout).service.stoodAside.watcherPid, w.child.pid);
  } finally { await w.stop('SIGINT'); }
  assert.match(w.out(), /the service \(com\.daywatch\.watch\) stood aside while this watcher ran, and is not running: daywatch service restart brings it back/);
  // the terminal one gone: nothing watches, and doctor says so as a fault
  const d = mac.cli(['doctor']);
  assert.match(d.stdout, /✗ the service is installed, not running: it stood aside for a watcher started in a terminal at \d\d:\d\d, and nothing watches now\n {3}fix: daywatch service restart/);
  // restarted: running again, and the note forgotten
  r = mac.cli(['service', 'restart']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  await until(() => !('serviceStoodAside' in JSON.parse(fs.readFileSync(path.join(mac.dir, 'state.json'), 'utf8'))));
  assert.doesNotMatch(mac.cli(['status']).stdout, /stood aside/);
  mac.cli(['service', 'remove']);
});
