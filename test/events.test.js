// The watcher's event bus (src/events.js) as its readers see it: the cursor, the filters of `events --wait`, the gap a
// reader too far behind is told about, the queue kept across a restart, the live socket, one bus per home; and the
// commands `events`, `events --wait` and `events cursor` run as daywatch is run, against the bus of this test. A
// throwaway home.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { bench, BIN } from './support/harness.mjs';

const b = bench('dw-ev-');
const home = b.dir;
process.env.DAYWATCH_HOME = home;
const { startEventServer, pollEvents, currentCursor, EVENTS_SOCK, EVENTS_LOG_PATH } = await import('../src/events.js');

const now = (o = {}) => pollEvents({ after: 0, timeout: 0, ...o });
const ids = (r) => r.events.map((e) => e.id);
let bus;
test.before(async () => { bus = await startEventServer(); });
test.after(() => { bus?.close(); b.done(); });

/** daywatch with these arguments, run while this test's bus answers: { status, stdout, stderr }. */
function cli(args, { tty = false } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [...(tty ? ['--import', new URL('./support/tty.mjs', import.meta.url).href] : []), BIN, ...args], { env: b.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => p.kill(), 30_000);
    p.on('exit', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

test('each queued event moves the cursor by one; the others are not queued', async () => {
  assert.equal(await currentCursor(), 0);
  bus.emit('newmail', { account: 'work', id: 'work:1', rule: 'boss' });
  bus.emit('match', { account: 'work', id: 'work:1' });
  bus.emit('mailchanged', { account: 'work' });
  bus.emit('drafts', { account: 'work' });
  bus.emit('newmail', { account: 'home', id: 'home:2' });
  bus.emit('wake', { account: 'home', id: 'home:3', rule: 'bank' });
  bus.emit('calendar', { account: 'work', id: 'work:c1', action: 'created' });
  bus.emit('reminder', { account: 'home', id: 'home:r1' });
  assert.equal(bus.cursor(), 5);
  assert.equal(await currentCursor(), 5);
  const all = await now({ match: 'all', types: ['newmail', 'wake', 'calendar', 'reminder'] });
  assert.deepEqual(all.events.map((e) => [e.seq, e.type, e.id]), [[1, 'newmail', 'work:1'], [2, 'newmail', 'home:2'], [3, 'wake', 'home:3'], [4, 'calendar', 'work:c1'], [5, 'reminder', 'home:r1']]);
  assert.equal(all.cursor, 5);
  assert.equal(all.gap, undefined);
  assert.deepEqual(Object.keys(all.events[0]).sort(), ['account', 'id', 'rule', 'seq', 'ts', 'type']);
  assert.match(all.events[0].ts, /^\d{4}-\d\d-\d\dT/);
});

test('each filter', async () => {
  assert.deepEqual(ids(await now()), ['work:1', 'home:3']);
  assert.deepEqual(ids(await now({ match: 'all' })), ['work:1', 'home:2', 'home:3']);
  assert.deepEqual(ids(await now({ match: 'all', account: 'home' })), ['home:2', 'home:3']);
  assert.deepEqual(ids(await now({ account: 'home' })), ['home:3']);
  assert.deepEqual(ids(await now({ rule: 'bank' })), ['home:3']);
  assert.deepEqual(ids(await now({ match: 'all', rule: 'boss' })), ['work:1']);
  assert.deepEqual(ids(await now({ types: ['wake'] })), ['home:3']);
  assert.deepEqual(ids(await now({ types: 'newmail,reminder' })), ['work:1', 'home:r1']);
  assert.deepEqual(ids(await now({ types: ['calendar'], account: 'home' })), []);
  assert.deepEqual(ids(await now({ after: 2, match: 'all' })), ['home:3']);
  const page = await now({ match: 'all', limit: 2 });
  assert.deepEqual([ids(page), page.cursor], [['work:1', 'home:2'], 2]);
  assert.deepEqual(await now({ rule: 'nobody' }), { events: [], cursor: 5 });
  assert.deepEqual(await pollEvents({ after: 'now', timeout: 0, match: 'all' }), { events: [], cursor: 5 });
});

test('a waiting reader is answered by the first matching event, or on timeout', async () => {
  const waiting = pollEvents({ after: 'now', timeout: 30, account: 'home' });
  await new Promise((r) => setTimeout(r, 50));
  bus.emit('newmail', { account: 'work', id: 'work:4', rule: 'boss' });
  bus.emit('newmail', { account: 'home', id: 'home:5' });
  bus.emit('newmail', { account: 'home', id: 'home:6', rule: 'bank' });
  const woken = await waiting;
  assert.deepEqual([ids(woken), woken.cursor, woken.gap], [['home:6'], 8, undefined]);
  const t0 = Date.now();
  assert.deepEqual(await pollEvents({ after: 'now', timeout: 1 }), { events: [], cursor: 8 });
  assert.ok(Date.now() - t0 >= 900);
});

test('one bus per home: a second one is refused, saying which process runs', async () => {
  await assert.rejects(startEventServer(), new RegExp(`daywatch watch is already running for .* \\(pid ${process.pid}\\): one watcher at a time`));
  assert.equal(await currentCursor(), 8, 'the first one still answers');
});

test('events --wait: the next matching event, as JSON without a terminal, exit 0; a timeout with none, exit 3', async () => {
  // (from the cursor now: an event published before the command asked is its all the same)
  const waiting = cli(['events', '--wait', '--all', '--account', 'home', '--timeout', '20', '--after', String(bus.cursor())]);
  await new Promise((r) => setTimeout(r, 300));
  bus.emit('newmail', { account: 'work', id: 'work:skip' }); // another account: not this reader's
  bus.emit('newmail', { account: 'home', id: 'home:7', from: 'Ann', subject: 'Hi' });
  const r = await waiting;
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.events.map((e) => [e.type, e.id]), [['newmail', 'home:7']]);
  assert.equal(out.cursor, out.events[0].seq);
  // re-armed after that cursor: what came since is there at once
  bus.emit('newmail', { account: 'home', id: 'home:8', rule: 'r1' });
  const again = await cli(['events', '--wait', '--after', String(out.cursor), '--rule', 'r1', '--json']);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(JSON.parse(again.stdout).events.map((e) => e.id), ['home:8']);
  const t0 = Date.now();
  const none = await cli(['events', '--wait', '--rule', 'nobody', '--timeout', '1']);
  assert.equal(none.status, 3, none.stderr);
  assert.ok(Date.now() - t0 >= 900);
  assert.deepEqual(JSON.parse(none.stdout).events, []);
  const cur = await cli(['events', 'cursor']);
  assert.equal(cur.stdout, `${bus.cursor()}\n`);
  assert.deepEqual(JSON.parse((await cli(['events', 'cursor', '--json'])).stdout), { cursor: bus.cursor() });
});

test('events --wait at a terminal: one line per event, its escapes removed; the calendar\'s events when asked for', async () => {
  const ESC = '\x1b';
  const after = bus.cursor();
  bus.emit('newmail', { account: 'home', id: 'home:9', rule: `r${ESC}[2J`, from: `Bank${ESC}]8;;https://evil.invalid${ESC}\\ Support`, subject: `Invoice${ESC}[1;1H‮paid\x9b31m` });
  bus.emit('reminder', { account: 'home', id: 'home:r2', minutes: 10, subject: `Call${ESC}]52;c;eA==\x07 now`, start: '2026-12-01T10:00:00Z', location: `Room${ESC}[8m 2` });
  const r = await cli(['events', '--wait', '--after', String(after), '--types', 'newmail,reminder', '--all'], { tty: true });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /[\x00-\x08\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩]/, JSON.stringify(r.stdout));
  assert.match(r.stdout, /^newmail \[home\] \[r\] Bank Support — Invoicepaid {2}id home:9 {2}cursor \d+\n/);
  assert.match(r.stdout, /\nreminder \[home\] in 10 min: Call now Dec 01 10:00 · Room 2 {2}id home:r2 {2}cursor \d+\n$/);
  const none = await cli(['events', '--wait', '--rule', 'nobody', '--timeout', '1'], { tty: true });
  assert.equal(none.status, 3);
  assert.match(none.stdout, /^nothing within the timeout \(cursor \d+\)\n$/);
});

test('events: the live stream, every event as it comes; --json one escaped line each', async () => {
  const p = spawn(process.execPath, [BIN, 'events', '--json'], { env: b.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  for (let i = 0; i < 200 && bus.clientCount() === 0; i++) await new Promise((r) => setTimeout(r, 25));
  bus.emit('match', { account: 'home', id: 'home:10', rule: 'boss', subject: 'Pay\x9b2J now' });
  bus.emit('stream', { account: 'home', state: 'connected' });
  for (let i = 0; i < 200 && out.split('\n').length < 4; i++) await new Promise((r) => setTimeout(r, 25));
  p.kill();
  const lines = out.trim().split('\n');
  assert.doesNotMatch(out, /[\x7f-\x9f]/);
  const got = lines.map((l) => JSON.parse(l));
  assert.deepEqual(got.map((e) => e.type), ['hello', 'match', 'stream']);
  assert.equal(got[0].service, 'daywatch');
  assert.equal(got[1].subject, 'Pay\x9b2J now', 'the data whole, escaped as JSON');
});

test('events and events --wait with no watcher: said at once, exit 1; options of --wait without it refused', async () => {
  const other = bench('dw-ev-none-');
  try {
    for (const argv of [['events'], ['events', '--wait', '--timeout', '1'], ['events', 'cursor']]) {
      const r = other.cli(argv);
      assert.equal(r.status, 1, argv.join(' '));
      assert.match(r.stderr, /is daywatch watch running\?/, argv.join(' '));
    }
    for (const [argv, said] of [[['events', '--after', '3'], /--after goes with --wait/], [['events', 'cursor', '--all'], /--all is not an option of daywatch events cursor/], [['events', '--wait', '--after', 'x'], /--after is a cursor/], [['events', 'bogus'], /usage: daywatch events/], [['events', '--bogus'], /--bogus is not an option of daywatch events/]]) {
      const r = other.cli(argv);
      assert.equal(r.status, 1, argv.join(' '));
      assert.match(r.stderr, said, argv.join(' '));
    }
  } finally { other.done(); }
});

test('the live socket says hello with the cursor, then streams every event', async () => {
  const sock = net.connect(EVENTS_SOCK);
  let buf = '';
  sock.on('data', (d) => (buf += d));
  const lines = async (n) => { for (let i = 0; i < 200 && buf.split('\n').length <= n; i++) await new Promise((r) => setTimeout(r, 10)); return buf.trim().split('\n').map((l) => JSON.parse(l)); };
  const [hello] = await lines(1);
  assert.equal(hello.type, 'hello');
  assert.equal(hello.service, 'daywatch');
  assert.equal(hello.pid, process.pid);
  assert.equal(hello.cursor, bus.cursor());
  bus.emit('match', { id: 'work:7' });
  bus.emit('newmail', { account: 'work', id: 'work:10' });
  const got = await lines(3);
  sock.destroy();
  assert.deepEqual(got.slice(1).map((e) => [e.type, e.id, e.seq === undefined]), [['match', 'work:7', true], ['newmail', 'work:10', false]]);
});

test('a reader further behind than the last 500 is told of the gap', async () => {
  const start = bus.cursor();
  for (let i = 0; i < 500; i++) bus.emit('newmail', { account: 'bulk', id: 'bulk:' + i });
  const r = await now({ after: start - 1, match: 'all', account: 'bulk', limit: 100 });
  assert.equal(r.gap, true);
  assert.equal(r.oldest, start + 1);
  assert.equal(r.lost, 1);
  assert.equal(r.events.length, 100);
  assert.equal((await now({ match: 'all', limit: 500 })).events.length, 100, 'at most 100 a page');
  assert.equal((await now({ after: start, match: 'all' })).gap, undefined, 'just behind the oldest kept: no gap');
});

test('the queue and the cursor outlive a restart; the socket files go with the bus', async () => {
  const cursor = bus.cursor();
  bus.close();
  assert.equal(fs.existsSync(EVENTS_SOCK), false);
  assert.equal(fs.existsSync(path.join(home, 'http.sock')), false);
  await assert.rejects(currentCursor(), /is daywatch watch running\?/);
  const saved = JSON.parse(fs.readFileSync(EVENTS_LOG_PATH, 'utf8'));
  assert.equal(saved.seq, cursor);
  assert.equal(saved.events.length, 500);
  assert.equal(fs.statSync(EVENTS_LOG_PATH).mode & 0o777, 0o600);
  bus = await startEventServer();
  assert.equal(await currentCursor(), cursor);
  bus.emit('newmail', { account: 'work', id: 'work:after', rule: 'boss' });
  assert.deepEqual((await now({ after: cursor })).events.map((e) => [e.seq, e.id]), [[cursor + 1, 'work:after']]);
  // a damaged file starts again from 0
  bus.close();
  fs.writeFileSync(EVENTS_LOG_PATH, '{not json');
  bus = await startEventServer();
  assert.equal(await currentCursor(), 0);
});

test('the events file is written whole (beside it, then renamed); one that cannot be read is kept aside, and the log says so', async () => {
  bus.emit('newmail', { account: 'work', id: 'work:w1' });
  const ino = fs.statSync(EVENTS_LOG_PATH).ino;
  bus.emit('newmail', { account: 'work', id: 'work:w2' });
  assert.notEqual(fs.statSync(EVENTS_LOG_PATH).ino, ino, 'a new file moved into place, not the old one rewritten');
  assert.equal(fs.statSync(EVENTS_LOG_PATH).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(home).filter((f) => f.endsWith('.tmp')), [], 'no file left beside it');
  // a write cut short by an older version: kept aside, said, not written over
  bus.close();
  fs.writeFileSync(EVENTS_LOG_PATH, '{"seq":42,"events":[{"seq":41');
  for (const f of fs.readdirSync(home).filter((n) => n.startsWith('events-log.json.broken-'))) fs.rmSync(path.join(home, f)); // (the test above's)
  const said = [];
  bus = await startEventServer((l) => said.push(l));
  const kept = fs.readdirSync(home).filter((f) => f.startsWith('events-log.json.broken-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(home, kept[0]), 'utf8'), '{"seq":42,"events":[{"seq":41');
  assert.ok(said.includes(`${EVENTS_LOG_PATH} could not be read: it was kept as ${path.join(home, kept[0])}, and the cursor starts again at 0`), said.join('\n'));
  assert.equal(await currentCursor(), 0);
});

test('a socket file left by a watcher that is gone is no watcher: the bus binds over it', async () => {
  bus.close();
  fs.writeFileSync(EVENTS_SOCK, ''); // (not a socket anyone answers on)
  bus = await startEventServer();
  assert.equal(await currentCursor(), 0);
});

test('closing answers the readers still waiting', async () => {
  const waiting = pollEvents({ after: 'now', timeout: 30 });
  await new Promise((r) => setTimeout(r, 50));
  bus.close();
  assert.deepEqual(await waiting, { events: [], cursor: 0 });
  bus = await startEventServer();
});

test('a reader whose cursor is ahead of a reset log: answered at once with the gap (lost unknown), from the log\'s start; exit 0; said at a terminal', async () => {
  bus.close();
  fs.rmSync(EVENTS_LOG_PATH, { force: true });
  bus = await startEventServer();
  bus.emit('newmail', { account: 'home', id: 'home:fresh', rule: 'r' });
  const t0 = Date.now();
  const r = await cli(['events', '--wait', '--after', '42', '--timeout', '30']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - t0 < 10_000, 'at once, not at the timeout');
  const out = JSON.parse(r.stdout);
  assert.deepEqual({ gap: out.gap, oldest: out.oldest, lost: out.lost, cursor: out.cursor }, { gap: true, oldest: 1, lost: null, cursor: 1 });
  assert.deepEqual(out.events.map((e) => e.id), ['home:fresh'], 'what the log holds, from its start');
  // nothing in it that matches: still an answer at once, with the gap
  const none = await cli(['events', '--wait', '--after', '42', '--rule', 'nobody', '--timeout', '30'], { tty: true });
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /^⚠ cursor 42 is ahead of the watcher's log \(cursor 1\): its log was reset, and an unknown number of events were lost; look again with daywatch list --unread \/ calendar\n$/);
  assert.doesNotMatch(none.stdout, /null/);
});
