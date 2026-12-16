// `daywatch watch` run as daywatch is run, against the stand-in client of test/support/stub-core.mjs (no server, no
// push, notifications and sounds stood in for, a throwaway home): with no account, one per home, out on a signal; and
// the local cache it keeps, as the mail commands use it: `list` answered from it while the watcher runs and checked each
// account it covers lately, from the server otherwise or with --live, and `accounts rm` taking the account's mail out
// of it; a socket that cannot be bound.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { bench } from './support/harness.mjs';

const b = bench('dw-run-');
test.after(() => b.done());

const imap = (who) => ({ provider: 'imap', email: `me@${who}.example.invalid`, imap: { host: 'imap.example.invalid' }, smtp: { host: 'smtp.example.invalid' } });
const T0 = Date.now();
const msg = (n, extra = {}) => ({ id: `work:${n}`, received: new Date(T0 - n * 3600e3).toISOString(), fromName: `Sender ${n}`, fromEmail: `s${n}@example.invalid`, subject: `Subject ${n}`, isRead: n > 1, to: [], cc: [], body: `body ${n}`, messageId: `<${n}@example.invalid>`, ...extra });
const sockets = () => ['events.sock', 'http.sock'].filter((f) => fs.existsSync(path.join(b.dir, f)));
const state = () => JSON.parse(fs.readFileSync(path.join(b.dir, 'state.json'), 'utf8'));

test('no account: it runs all the same and says so; a second watcher for the home stops at once; SIGTERM ends it cleanly', async () => {
  b.accounts({});
  b.fixture({ messages: {} });
  const w = b.start(['watch']);
  try {
    await w.until((o) => o.includes('no account: nothing to watch (daywatch setup adds one)') && o.includes('event socket at'));
    assert.deepEqual(sockets(), ['events.sock', 'http.sock']);
    const t0 = Date.now();
    const second = b.cli(['watch']);
    assert.equal(second.status, 1);
    assert.match(second.stderr, new RegExp(`daywatch watch is already running for .*dwhome \\(pid ${w.child.pid}\\): one watcher at a time`));
    assert.ok(Date.now() - t0 < 10_000, 'at once');
    assert.equal(w.child.exitCode, null, 'the first one runs on');
  } finally {
    assert.deepEqual(await w.stop('SIGTERM'), { status: 0, signal: null });
  }
  assert.deepEqual(sockets(), [], 'its socket files gone with it');
  // and SIGINT (Ctrl-C) the same; a home with no settings at all is no account either
  fs.rmSync(path.join(b.dir, 'config.json'));
  const again = b.start(['watch']);
  await again.until((o) => o.includes('no account: nothing to watch'));
  assert.deepEqual(await again.stop('SIGINT'), { status: 0, signal: null });
  assert.deepEqual(sockets(), []);
  assert.equal(fs.existsSync(path.join(b.dir, 'config.json')), false, 'no settings were written');
});

test('watch takes no argument and its help runs nothing', () => {
  const r = b.cli(['watch', 'now']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage: daywatch watch/);
  const h = b.cli(['watch', '--help']);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /^daywatch watch\n/);
  assert.deepEqual(sockets(), []);
});

test('the cache: filled by the watcher; list answered from it while the watcher runs and checked lately; from the server with --live, for another folder, once the check is old, and once the watcher stopped', async () => {
  b.accounts({ work: imap('work') });
  b.fixture({ messages: { work: [msg(1), msg(2), msg(3)] } });
  fs.rmSync(path.join(b.dir, 'state.json'), { force: true });
  // with no watcher yet: from the server, and no cache is made
  let r = b.cli(['list']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /from local cache/);
  assert.equal(b.calls('findInbox').length, 1);
  assert.equal(fs.existsSync(path.join(b.dir, 'cache.db')), false);

  const w = b.start(['watch']);
  // what the commands asked of the server (not the watcher's own checks)
  const asked = () => b.calls('findInbox').filter((c) => c.pid !== w.child.pid);
  try {
    await w.until((o) => o.includes('[work] baseline set: 3 items'));
    assert.match(w.out(), /watching work \(imap: imap\.example\.invalid\) every 30s/);
    assert.ok(fs.existsSync(path.join(b.dir, 'cache.db')), 'the watcher made the cache');
    assert.ok(state().lastPollAt > T0);
    assert.ok(state().accountChecks.work > T0, 'the account\'s own last check noted');

    b.clearCalls();
    r = b.cli(['list']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, / ●  #1 .* Sender 1 +Subject 1\n/);
    assert.match(r.stdout, /3 message\(s\) · from local cache \(--live for the server\)/);
    assert.deepEqual(asked(), [], 'the server was not asked');
    // --json from the cache too, each row saying so
    assert.ok(JSON.parse(b.cli(['list', '--json']).stdout).every((m) => m.cached === true));
    r = b.cli(['list', '--live']);
    assert.doesNotMatch(r.stdout, /from local cache/);
    assert.equal(asked().length, 1, '--live: the server');
    // another folder than the inbox: the server
    b.clearCalls();
    b.cli(['list', '--folder', 'sent']);
    assert.equal(asked().length, 1);
    // the account's last check long ago (however recent the watcher's last check of anything): the server
    b.clearCalls();
    fs.writeFileSync(path.join(b.dir, 'state.json'), JSON.stringify({ ...state(), lastPollAt: Date.now(), accountChecks: { work: Date.now() - 3600e3 } }));
    r = b.cli(['list']);
    assert.doesNotMatch(r.stdout, /from local cache/);
    assert.equal(asked().length, 1, 'stale: the server');
  } finally { await w.stop(); }

  // the watcher stopped: the server, however recent its last checks
  fs.writeFileSync(path.join(b.dir, 'state.json'), JSON.stringify({ ...state(), lastPollAt: Date.now(), accountChecks: { work: Date.now() } }));
  b.clearCalls();
  r = b.cli(['list']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /from local cache/);
  assert.equal(b.calls('findInbox').length, 1, 'no watcher: the server');
});

/** The rows the cache holds of an account, read the way daywatch opens it. */
function cachedRows(account) {
  const script = `const { cache } = await import(${JSON.stringify(new URL('../src/core.js', import.meta.url).href)}); const d = cache.openCache(); console.log(d ? d.prepare('SELECT count(*) AS n FROM messages WHERE account = ?').get(${JSON.stringify(account)}).n : -1);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: b.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return Number(r.stdout.trim());
}

test('accounts rm takes the account\'s mail out of the cache; the other account\'s stays', async () => {
  b.accounts({ work: imap('work'), home: imap('home') });
  b.fixture({ messages: { work: [msg(1), msg(2)], home: [msg(4, { id: 'home:4' })] } });
  fs.rmSync(path.join(b.dir, 'state.json'), { force: true }); // (each account's first check, said in the log)
  const w = b.start(['watch']);
  try { await w.until((o) => o.includes('[work] baseline set') && o.includes('[home] baseline set')); } finally { await w.stop(); }
  assert.equal(cachedRows('work'), 3, 'the first test\'s rows and this one\'s');
  assert.equal(cachedRows('home'), 1);
  const r = b.cli(['accounts', 'rm', 'work']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /removed account "work"/);
  assert.match(r.stdout, /and its mail in the local cache/);
  assert.equal(cachedRows('work'), 0);
  assert.equal(cachedRows('home'), 1);
  // with no cache at all: nothing is made, nothing said of it
  fs.rmSync(path.join(b.dir, 'cache.db'));
  for (const f of ['cache.db-wal', 'cache.db-shm']) fs.rmSync(path.join(b.dir, f), { force: true });
  const again = b.cli(['accounts', 'rm', 'home']);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /local cache/);
  assert.equal(fs.existsSync(path.join(b.dir, 'cache.db')), false);
});

test('a socket that cannot be bound (a folder at http.sock): watch exits 1 saying so, leaves no socket nor lock, and the next start works', async () => {
  b.accounts({});
  b.fixture({ messages: {} });
  const blocker = path.join(b.dir, 'http.sock');
  fs.mkdirSync(path.join(blocker, 'inside'), { recursive: true });
  try {
    const r = b.cli(['watch'], { timeout: 15_000 });
    assert.equal(r.status, 1, `status ${r.status} signal ${r.signal}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /the watcher's sockets could not be bound \(EADDRINUSE at .*http\.sock\): is something else at that path\? Remove it and start again/);
    assert.equal(fs.existsSync(path.join(b.dir, 'events.sock')), false, 'the socket that was bound is closed and gone');
    assert.equal(fs.existsSync(path.join(b.dir, 'events.sock.lock')), false, 'the start\'s lock released');
  } finally { fs.rmSync(blocker, { recursive: true, force: true }); }
  const w = b.start(['watch']);
  try { await w.until((o) => o.includes('event socket at')); } finally { assert.deepEqual(await w.stop(), { status: 0, signal: null }); }
});

test('a SIGTERM the moment the watcher says its socket is up (before the rest of its start): it still stops cleanly, exit 0, no socket left', async () => {
  b.accounts({});
  b.fixture({ messages: {} });
  for (let i = 0; i < 8; i++) {
    const w = b.start(['watch']);
    // the signal sent from the output handler itself, with no polling delay: the narrowest window there is
    w.child.stdout.on('data', (d) => { if (String(d).includes('event socket at') && w.child.exitCode === null) w.child.kill('SIGTERM'); });
    const end = await w.exited;
    assert.deepEqual(end, { status: 0, signal: null }, `run ${i}: ${w.out()}`);
    assert.equal(fs.existsSync(path.join(b.dir, 'events.sock')), false, `run ${i}: no socket left`);
  }
});

test('each account its own freshness: one whose checks fail is asked of its server while the other is answered from the cache; a listing of both asks the servers', async () => {
  b.accounts({ work: imap('work'), home: imap('home') });
  const cfgPath = path.join(b.dir, 'config.json');
  // (checks every ten minutes: none comes again during the test; the window is 30 minutes)
  fs.writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')), pollSeconds: 600 }));
  b.fixture({ messages: { work: [msg(1), msg(2)], home: [msg(4, { id: 'home:4' })] } });
  fs.rmSync(path.join(b.dir, 'state.json'), { force: true });
  const w = b.start(['watch']);
  const asked = () => b.calls('findInbox').filter((c) => c.pid !== w.child.pid).map((c) => c.account).sort();
  try {
    await w.until((o) => o.includes('[work] baseline set') && o.includes('[home] baseline set'));
    // home's checks failing for two hours while work's pass (the watcher's last check of anything is recent)
    const s = state();
    fs.writeFileSync(path.join(b.dir, 'state.json'), JSON.stringify({ ...s, lastPollAt: Date.now(), accountChecks: { ...s.accountChecks, work: Date.now(), home: Date.now() - 2 * 3600e3 } }));
    b.clearCalls();
    let r = b.cli(['list', '--account', 'home']);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /from local cache/);
    assert.deepEqual(asked(), ['home'], 'home: its server');
    b.clearCalls();
    r = b.cli(['list', '--account', 'work']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /from local cache/);
    assert.deepEqual(asked(), [], 'work: the cache');
    b.clearCalls();
    r = b.cli(['list']);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /from local cache/);
    assert.deepEqual(asked(), ['home', 'work'], 'both: the servers');
  } finally { await w.stop(); }
});

test('something else on events.sock: listings go to the server; watch refuses to start over it, saying what it found', async () => {
  const net = await import('node:net');
  b.accounts({ work: imap('work') });
  b.fixture({ messages: { work: [msg(1), msg(2), msg(3)] } });
  const sock = path.join(b.dir, 'events.sock');
  for (const [kind, answer, said] of [
    ['not JSON', (c) => c.write('hello there\n'), /something else answers on .*events\.sock \(not a daywatch watcher for this home\)/],
    ['another program\'s hello', (c) => c.write('{"type":"hello","service":"other","pid":1}\n'), /something else answers/],
    ['a daywatch hello of another home', (c) => c.write(JSON.stringify({ type: 'hello', service: 'daywatch', watcher: true, home: '/elsewhere', pid: 1 }) + '\n'), /something else answers/],
    ['silence', () => {}, /something holds .*events\.sock and says nothing/]
  ]) {
    fs.rmSync(sock, { force: true });
    const server = net.createServer((c) => { answer(c); c.on('error', () => {}); });
    await new Promise((r) => server.listen(sock, r));
    try {
      // the cache there, and each account's last check recent: it is the watcher that is missing
      fs.writeFileSync(path.join(b.dir, 'state.json'), JSON.stringify({ ...state(), lastPollAt: Date.now(), accountChecks: { work: Date.now() } }));
      assert.ok(fs.existsSync(path.join(b.dir, 'cache.db')));
      b.clearCalls();
      const r = await new Promise((resolve) => {
        const p = (async () => (await import('node:child_process')).spawn(process.execPath, ['--import', new URL('./support/stub-core.mjs', import.meta.url).pathname, new URL('../bin/daywatch.js', import.meta.url).pathname, 'list', '--account', 'work'], { env: b.env, stdio: ['ignore', 'pipe', 'pipe'] }))();
        p.then((c) => { let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.on('exit', (status) => resolve({ status, out })); });
      });
      assert.equal(r.status, 0, `${kind}: ${r.out}`);
      assert.doesNotMatch(r.out, /from local cache/, kind);
      assert.equal(b.calls('findInbox').length, 1, `${kind}: the server`);
      const w = await new Promise((resolve) => {
        import('node:child_process').then(({ spawn }) => {
          const c = spawn(process.execPath, ['--import', new URL('./support/stub-core.mjs', import.meta.url).pathname, new URL('../bin/daywatch.js', import.meta.url).pathname, 'watch'], { env: b.env, stdio: ['ignore', 'pipe', 'pipe'] });
          let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
          const timer = setTimeout(() => c.kill(), 15_000);
          c.on('exit', (status) => { clearTimeout(timer); resolve({ status, out }); });
        });
      });
      assert.equal(w.status, 1, `${kind}: ${w.out}`);
      assert.match(w.out, said, kind);
    } finally { await new Promise((r) => server.close(r)); }
  }
});
