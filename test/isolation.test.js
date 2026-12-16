// daywatch keeps to its own folder: with HOME pointing at a folder that also holds another, unrelated application's
// folder (~/.someotherapp: a config.json with an account, a secrets file, a state file, a log, and a socket that
// application listens on), commands and the watcher use ~/.daywatch and leave the other folder alone: no file in it
// changes, no call of node:fs is given a path into it (test/support/watch-fs.mjs notes any), and nothing connects to
// its socket.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { useSandboxPath } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OTHER = '.someotherapp';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-isolation-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
const other = path.join(home, OTHER);
const log = path.join(home, 'fs-calls.log');
const watch = pathToFileURL(path.join(here, 'support', 'watch-fs.mjs')).href;

const env = { ...process.env, HOME: home, DAYWATCH_SECRETS: 'file', NO_COLOR: '1', WATCH_FS_NAME: OTHER, WATCH_FS_LOG: log };
delete env.DAYWATCH_HOME;
const run = (argv, opts = {}) => spawnSync(process.execPath, ['--import', watch, ...argv], { encoding: 'utf8', env, timeout: 60_000, ...opts });
const cli = (args, opts) => run([path.join(here, '..', 'bin', 'daywatch.js'), ...args], opts);
const noted = () => { try { return fs.readFileSync(log, 'utf8'); } catch { return ''; } };

/** Every file and folder under a folder: its size, times, mode and content's hash. */
function snapshot(dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const p = path.join(e.parentPath ?? e.path, e.name);
    const st = fs.lstatSync(p);
    out[path.relative(dir, p)] = { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, mode: st.mode, hash: st.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : null };
  }
  return out;
}

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('the watch on node:fs sees a read of the other folder (the check below can fail)', () => {
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'probe.txt'), 'x');
  const r = run(['--input-type=module', '-e', `import fs from 'node:fs'; fs.readFileSync(${JSON.stringify(path.join(other, 'probe.txt'))});`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(noted(), /fs\.readFileSync .*probe\.txt/);
  fs.rmSync(path.join(other, 'probe.txt'));
  fs.rmSync(log);
});

test('commands run with that HOME use ~/.daywatch, and leave the other app\'s folder untouched and unread', async () => {
  fs.mkdirSync(path.join(other, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(other, 'config.json'), JSON.stringify({ accounts: { 'other-account': { provider: 'imap', email: 'other@example.invalid', imap: { host: 'imap.example.invalid' } } }, microsoft: { clientId: '99999999-9999-9999-9999-999999999999' } }), { mode: 0o600 });
  fs.writeFileSync(path.join(other, 'secrets.json'), JSON.stringify({ secrets: { 'someotherapp-1password\u0000service-account-token': 'ops_OTHER', 'someotherapp\u0000other-account': 'other-pw' } }), { mode: 0o600 });
  fs.writeFileSync(path.join(other, 'state.json'), '{}');
  fs.writeFileSync(path.join(other, 'logs', 'daemon.log'), 'a line\n');
  // the other application's socket, listening: any connection to it is counted
  let connections = 0;
  const sock = net.createServer((c) => { connections++; c.destroy(); });
  await new Promise((res, rej) => { sock.once('error', rej); sock.listen(path.join(other, 'events.sock'), res); });
  const before = snapshot(other);

  let r = cli(['accounts']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no accounts/);
  assert.ok(!r.stdout.includes('other-account'));
  r = cli(['app']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /microsoft\s+not set up/);
  r = cli(['op-token', 'status']);
  assert.match(r.stdout, /no 1Password service account token stored/);
  r = cli(['app', 'microsoft', '--client-id', '11111111-2222-3333-4444-555555555555']);
  assert.equal(r.status, 0, r.stderr);
  r = cli(['app', 'google', '--client-id', 'x-y.apps.googleusercontent.com', '--client-secret-stdin'], { input: 'GOCSPX-x\n' });
  assert.equal(r.status, 0, r.stderr);
  r = cli(['google-login', '--no-open']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No config|No accounts/);
  r = cli(['microsoft-login', '--no-open', '--port', '1']);
  assert.equal(r.status, 1);
  r = cli(['test']);
  assert.match(r.stdout, /no mail account to check/);
  // the inbox and the agenda, with no account of daywatch's own: nothing to show, nothing of the other app's read
  r = cli([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\(no matches\)/);
  r = cli(['calendar']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no calendar account configured/);
  // the watcher, its rules and its events: in ~/.daywatch
  r = cli(['rules']);
  assert.equal(r.status, 0, r.stderr);
  const w = spawn(process.execPath, ['--import', watch, path.join(here, '..', 'bin', 'daywatch.js'), 'watch'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  w.stdout.on('data', (d) => { said += d; });
  for (let i = 0; i < 400 && !said.includes('no account: nothing to watch'); i++) await new Promise((res) => setTimeout(res, 25));
  assert.match(said, /event socket at .*\.daywatch\/events\.sock/);
  r = cli(['events', 'cursor']);
  assert.equal(r.stdout, '0\n', r.stderr);
  r = cli(['events', '--wait', '--timeout', '0']);
  assert.equal(r.status, 3, r.stderr);
  w.kill('SIGTERM');
  assert.equal(await new Promise((res) => w.on('exit', res)), 0);

  // daywatch's own folder was used
  const own = path.join(home, '.daywatch');
  assert.equal(JSON.parse(fs.readFileSync(path.join(own, 'config.json'), 'utf8')).microsoft.clientId, '11111111-2222-3333-4444-555555555555');
  assert.ok(fs.existsSync(path.join(own, 'secrets.json')));
  // and the other application's was not touched, nor read, nor its socket connected to
  assert.ok(Object.keys(before).includes('events.sock') && Object.keys(before).includes('config.json'), 'the socket and the config were there');
  assert.deepEqual(snapshot(other), before);
  await new Promise((res) => sock.close(res));
  assert.equal(connections, 0, `something connected to ${OTHER}/events.sock`);
  assert.equal(noted(), '', `node:fs was given paths into ${OTHER}`);
});
