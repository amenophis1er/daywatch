// The state store handed to mailcore (stateStore in src/config.js): a save merges into state.json what changed since
// the load it was made from, so that the watcher and another daywatch process writing at the same time never undo one
// another. Two writers: two stores (as two watchers' worth of loads and saves), a change made the way the other
// commands make theirs (updateState), and another process. A throwaway home.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { useSandboxPath } from './support/harness.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-state-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
process.env.HOME = home;
process.env.DAYWATCH_HOME = path.join(home, 'dwhome');
process.env.DAYWATCH_SECRETS = 'file';
const config = await import('../src/config.js');
const read = () => JSON.parse(fs.readFileSync(config.STATE_PATH, 'utf8'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('the watcher\'s save keeps what another process noted since its load, and the other\'s next change keeps the watcher\'s', () => {
  config.saveState({ seenIds: ['a'], baselined: true, creds: { work: { cachedAt: 1 } } });
  const watcher = config.stateStore();
  const s = watcher.load();
  // meanwhile, another command notes a password read (as credentials.js does)
  config.updateState((st) => { st.creds = { ...st.creds, work: { cachedAt: 2 } }; });
  // the watcher saves the state it loaded, with its own keys changed (as mailcore does)
  watcher.save({ ...s, seenIds: ['a', 'b'], lastPollAt: 42 });
  assert.deepEqual(read(), { seenIds: ['a', 'b'], baselined: true, creds: { work: { cachedAt: 2 } }, lastPollAt: 42 });
  // and the other way: a change made after leaves the watcher's as they are
  config.updateState((st) => { st.auth = { work: { failures: 1 } }; });
  assert.deepEqual(read().seenIds, ['a', 'b']);
  assert.equal(read().lastPollAt, 42);
});

test('two stores loaded at the same time: each save writes only its own changes', () => {
  config.saveState({ seenIds: [], baselined: false, streams: { work: { state: 'connected' } } });
  const one = config.stateStore();
  const two = config.stateStore();
  const a = one.load();
  const b = two.load();
  one.save({ ...a, seenIds: ['x'], baselined: true });
  two.save({ ...b, streams: {}, streaming: 'off' });
  assert.deepEqual(read(), { seenIds: ['x'], baselined: true, streams: {}, streaming: 'off' });
  // a key the store dropped since its load goes; one it never saw is not dropped
  config.updateState((st) => { st.creds = { home: { cachedAt: 3 } }; });
  const c = one.load();
  const { streaming: _gone, ...rest } = c;
  config.updateState((st) => { st.auth = { home: {} }; });
  one.save(rest);
  assert.deepEqual(read(), { seenIds: ['x'], baselined: true, streams: {}, creds: { home: { cachedAt: 3 } }, auth: { home: {} } });
});

test('another process writing between the watcher\'s load and save: its key is kept', () => {
  config.saveState({ seenIds: ['a'] });
  const watcher = config.stateStore();
  const s = watcher.load();
  const script = `const c = await import(${JSON.stringify(new URL('../src/config.js', import.meta.url).href)}); c.updateState((st) => { st.creds = { other: { cachedAt: 9 } }; });`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: process.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  watcher.save({ ...s, seenIds: ['a', 'c'] });
  assert.deepEqual(read(), { seenIds: ['a', 'c'], creds: { other: { cachedAt: 9 } } });
  assert.equal(fs.existsSync(`${config.STATE_PATH}.lock`), false, 'the lock let go');
});

test('the core\'s state store is the merging one', async () => {
  const { core } = await import('../src/core.js');
  config.saveState({ seenIds: [] });
  const s = core.state.load();
  config.updateState((st) => { st.creds = { work: { cachedAt: 5 } }; });
  core.state.save({ ...s, lastPollAt: 7 });
  assert.deepEqual(read(), { seenIds: [], creds: { work: { cachedAt: 5 } }, lastPollAt: 7 });
});
