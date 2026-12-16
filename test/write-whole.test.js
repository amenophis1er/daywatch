// Every file daywatch writes whole goes through src/write-whole.js: config.json (updateConfig), state.json (saveState),
// events-log.json (the watcher's bus), the listings and the calendar snapshots. For each, a link planted at the temporary name a write once used
// (<file>.<pid>.tmp; state.json's with the time too, pinned here) is not followed: its target is neither written nor
// changed, and the file written is a regular one. On a throwaway home, in this process.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { useSandboxPath } from './support/harness.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-whole-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
process.env.HOME = home;
process.env.DAYWATCH_HOME = path.join(home, 'dwhome');
process.env.DAYWATCH_SECRETS = 'file';
fs.mkdirSync(process.env.DAYWATCH_HOME, { recursive: true, mode: 0o700 });

const { CONFIG_PATH, STATE_PATH, updateConfig, saveState, loadState } = await import('../src/config.js');
const { startEventServer, EVENTS_LOG_PATH } = await import('../src/events.js');
test.after(() => { fs.rmSync(home, { recursive: true, force: true }); });

const victim = path.join(home, 'victim.txt');
const TEXT = 'the person\'s own file\n';
/** A link to the victim planted at `at`; → a check that the victim is as it was and `file` a regular file. */
function plant(at) {
  fs.writeFileSync(victim, TEXT);
  fs.chmodSync(victim, 0o644);
  fs.rmSync(at, { force: true });
  fs.symlinkSync(victim, at);
  return (file) => {
    assert.equal(fs.readFileSync(victim, 'utf8'), TEXT, 'the link\'s target not written');
    assert.equal(fs.statSync(victim).mode & 0o777, 0o644, 'nor its mode changed');
    assert.ok(fs.lstatSync(file).isFile(), `${file} a regular file`);
    fs.rmSync(at, { force: true });
  };
}

test('config.json: a link at config.json.<pid>.tmp is not followed', () => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ accounts: {} }), { mode: 0o600 });
  const check = plant(`${fs.realpathSync(CONFIG_PATH)}.${process.pid}.tmp`);
  updateConfig((raw) => { raw.pollSeconds = 45; });
  check(CONFIG_PATH);
  assert.equal(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).pollSeconds, 45);
});

test('state.json: a link at state.json.<pid>.<time>.tmp is not followed', () => {
  const now = Date.now;
  Date.now = () => 1_700_000_000_000;
  try {
    const check = plant(`${STATE_PATH}.${process.pid}.1700000000000.tmp`);
    saveState({ seenIds: ['a'], baselined: true });
    check(STATE_PATH);
  } finally { Date.now = now; }
  assert.deepEqual(loadState().seenIds, ['a']);
});

test('events-log.json: a link at events-log.json.<pid>.tmp is not followed', async () => {
  const check = plant(`${EVENTS_LOG_PATH}.${process.pid}.tmp`);
  const bus = await startEventServer();
  try {
    bus.emit('newmail', { account: 'work', id: 'work:1', from: 'Ann', subject: 'Hi', rule: null });
    const end = Date.now() + 5000;
    while (!fs.existsSync(EVENTS_LOG_PATH) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  } finally { bus.close(); }
  check(EVENTS_LOG_PATH);
  assert.match(fs.readFileSync(EVENTS_LOG_PATH, 'utf8'), /work:1/);
});

test('last-list.json and last-calendar.json: written whole (a link at the name replaced, its target untouched); read only whole', async () => {
  const { LAST_LIST_PATH, LAST_CAL_PATH, rememberList, rememberEvents, resolveId, resolveEventNumber } = await import('../src/listings.js');
  for (const [file, remember, resolve] of [[LAST_LIST_PATH, rememberList, resolveId], [LAST_CAL_PATH, rememberEvents, resolveEventNumber]]) {
    const check = plant(file);
    remember([{ id: 'work:1', changeKey: 'c1' }, { id: 'work:2' }]);
    assert.equal(resolve('#2'), 'work:2');
    check(file); // (and the listing removed)
    // half a file (what a write in place could leave to be read), another shape, a link to a whole one: no listing
    for (const text of ['[{"id":"work:1"},{"id":"wo', '{"id":"work:1"}', '[{"changeKey":"c"}]']) {
      fs.writeFileSync(file, text);
      assert.throws(() => resolve('#1'), /no line 1 in the last/, text);
    }
    const elsewhere = path.join(home, 'listing-elsewhere.json');
    fs.writeFileSync(elsewhere, JSON.stringify([{ id: 'other:9' }]));
    fs.rmSync(file);
    fs.symlinkSync(elsewhere, file);
    assert.throws(() => resolve('#1'), /no line 1 in the last/, 'not read through a link');
    fs.rmSync(file);
  }
  // no temporary file left beside them
  assert.deepEqual(fs.readdirSync(process.env.DAYWATCH_HOME).filter((n) => n.endsWith('.tmp')), []);
});

test('calendar-<account>.json, the watcher\'s calendar snapshot: written whole (a link at the name replaced, its target untouched); read only whole', async () => {
  const { calendarSnapshot } = await import('../src/calendar-alerts.js');
  const file = path.join(process.env.DAYWATCH_HOME, 'calendar-work.json');
  const store = calendarSnapshot('work');
  const snap = { baselined: true, events: { 'work:e1': { subject: 'Standup' } }, fired: {} };
  const check = plant(file);
  store.save(snap);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(store.load(), snap);
  check(file); // (and the snapshot removed)
  // half a file, another shape, a link to a whole one, a folder: a fresh snapshot (nothing announced again from it)
  const fresh = { baselined: false, events: {}, fired: {} };
  for (const text of ['{"baselined":true,"eve', '[1,2]', 'null']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(store.load(), fresh, text);
  }
  const elsewhere = path.join(home, 'snapshot-elsewhere.json');
  fs.writeFileSync(elsewhere, JSON.stringify(snap));
  fs.rmSync(file);
  fs.symlinkSync(elsewhere, file);
  assert.deepEqual(store.load(), fresh, 'not read through a link');
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.deepEqual(store.load(), fresh, 'a folder is no snapshot');
  fs.rmSync(file, { recursive: true });
  assert.deepEqual(store.load(), fresh, 'none yet');
  assert.deepEqual(fs.readdirSync(process.env.DAYWATCH_HOME).filter((n) => n.endsWith('.tmp')), []);
});
