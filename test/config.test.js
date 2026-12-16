// Settings (src/config.js): where they live, their defaults, reading and writing config.json under its lock, and an
// account removed with everything kept for it. A throwaway HOME and DAYWATCH_HOME, the file-based secrets store.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { useSandboxPath } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-config-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
const dir = path.join(home, 'dwhome');
process.env.HOME = home;
process.env.DAYWATCH_HOME = dir;
process.env.DAYWATCH_SECRETS = 'file';
const CONFIG = path.join(dir, 'config.json');

const config = await import('../src/config.js');
const cli = (args, { input } = {}) => spawnSync(process.execPath, [path.join(here, '..', 'bin', 'daywatch.js'), ...args], { input, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 60_000 });
const raw = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const secretsDoc = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secrets; } catch { return {}; } };

test.after(() => fs.rmSync(home, { recursive: true, force: true }));
test.beforeEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

test('the home folder is DAYWATCH_HOME, else ~/.daywatch; config.json and state.json are in it', () => {
  assert.equal(config.HOME_DIR, dir);
  assert.equal(config.CONFIG_PATH, CONFIG);
  assert.equal(config.STATE_PATH, path.join(dir, 'state.json'));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', "const c = await import(process.argv[1]); console.log(c.HOME_DIR)", new URL('../src/config.js', import.meta.url).href],
    { encoding: 'utf8', env: { ...process.env, DAYWATCH_HOME: '' } });
  assert.equal(r.stdout.trim(), path.join(home, '.daywatch'), r.stderr);
});

test('no config: loadConfig says to run setup; defaults fill in what the file leaves out', () => {
  assert.throws(() => config.loadConfig(), /No config at .*config\.json — run: daywatch setup/);
  assert.equal(config.initConfig(), true);
  assert.equal(config.initConfig(), false, 'never over one');
  assert.deepEqual(raw(), { accounts: {} });
  assert.equal((fs.statSync(CONFIG).mode & 0o777).toString(8), '600');
  const cfg = config.loadConfig();
  assert.equal(cfg.pollSeconds, 30);
  assert.equal(cfg.passwordMaxAgeDays, 30);
  assert.equal(cfg.timeZone, null);
  assert.deepEqual(cfg.accounts, {});
});

test('accounts in mailcore\'s shapes: defaults filled in when read, the file as written', () => {
  config.initConfig();
  config.updateConfig((r) => { r.accounts.home = { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' } }; r.accounts.cal = { provider: 'google', email: 'me@gmail.invalid' }; });
  const cfg = config.loadConfig();
  assert.equal(cfg.accounts.home.name, 'home');
  assert.equal(cfg.accounts.home.imap.port, 993);
  assert.deepEqual(cfg.accounts.home.credentials, { source: 'keychain' });
  assert.equal(cfg.accounts.cal.credentials, undefined);
  assert.deepEqual(raw().accounts.home, { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' } }, 'defaults do not go to the file');
  assert.deepEqual(config.mailAccountNames(cfg), ['home']);
  assert.equal(config.calendarProvider(cfg.accounts.cal), 'google');
  assert.throws(() => config.getAccount(cfg), /several accounts configured/);
  assert.equal(config.getAccount(cfg, 'home').email, 'me@example.invalid');
  assert.throws(() => config.getAccount(cfg, 'nope'), /unknown account "nope"/);
  // saveConfig writes it whole, without the names
  config.saveConfig(cfg);
  assert.equal(raw().accounts.home.name, undefined);
  assert.equal(raw().accounts.home.imap.port, 993);
});

test('updateConfig: a change returning false leaves the file as it is; the lock is gone after; a stale lock is taken over', () => {
  config.initConfig();
  const before = fs.readFileSync(CONFIG, 'utf8');
  const mtime = fs.statSync(CONFIG).mtimeMs;
  assert.equal(config.updateConfig((r) => { r.changed = true; return false; }), false);
  assert.equal(fs.readFileSync(CONFIG, 'utf8'), before);
  assert.equal(fs.statSync(CONFIG).mtimeMs, mtime);
  assert.equal(fs.existsSync(`${CONFIG}.lock`), false);
  // a lock left by a process that died (old): taken over
  fs.writeFileSync(`${CONFIG}.lock`, '99999');
  const old = (Date.now() - 60_000) / 1000;
  fs.utimesSync(`${CONFIG}.lock`, old, old);
  config.updateConfig((r) => { r.timeZone = 'Europe/Paris'; });
  assert.equal(raw().timeZone, 'Europe/Paris');
  assert.equal(fs.existsSync(`${CONFIG}.lock`), false);
  // a change that throws writes nothing, and leaves no lock
  assert.throws(() => config.updateConfig(() => { throw new Error('no'); }), /no/);
  assert.equal(raw().timeZone, 'Europe/Paris');
  assert.equal(fs.existsSync(`${CONFIG}.lock`), false);
  assert.throws(() => { fs.rmSync(CONFIG); config.updateConfig(() => {}); }, /run: daywatch setup/);
});

test('updateConfig: writers in several processes at once, none lost', async () => {
  config.initConfig();
  config.updateConfig((r) => { r.count = 0; });
  const script = `const c = await import(${JSON.stringify(new URL('../src/config.js', import.meta.url).href)}); for (let i = 0; i < 10; i++) c.updateConfig((r) => { r.count += 1; });`;
  const runs = Array.from({ length: 5 }, () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err))));
  }));
  await Promise.all(runs);
  assert.equal(raw().count, 50);
  assert.equal(fs.existsSync(`${CONFIG}.lock`), false);
});

test('state.json: read with its defaults when there is none, written whole', () => {
  assert.deepEqual(config.loadState(), { seenIds: [], baselined: false });
  config.saveState({ seenIds: ['a'], baselined: true });
  assert.deepEqual(config.loadState(), { seenIds: ['a'], baselined: true });
});

test('an account added then removed leaves no trace in config.json or the secrets', () => {
  const r0 = cli(['app', 'microsoft', '--client-id', '11111111-2222-3333-4444-555555555555']);
  assert.equal(r0.status, 0, r0.stderr);
  const configBefore = raw();
  const secretsBefore = secretsDoc();
  const stateBefore = config.loadState();
  // an IMAP mailbox with its own CalDAV calendar, its passwords, a Google and a Microsoft sign-in, notes of reads
  config.updateConfig((r) => {
    r.accounts.home = { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' }, calendar: { provider: 'caldav', server: 'https://cal.example.invalid' } };
    r.defaultAccount = 'home';
  });
  config.keychainSet('home', 'pw');
  config.keychainSet('home/calendar', 'cal-pw');
  config.keychainSet('google:home', '{"refresh_token":"r"}');
  config.keychainSet('microsoft:home', '{"refresh_token":"m"}');
  config.saveState({ ...stateBefore, creds: { home: { cachedAt: 1 }, 'home/calendar': { cachedAt: 1 } } });
  assert.match(cli(['accounts']).stdout, /home\s+imap\s+imap\.example\.invalid:993/);

  const r = cli(['accounts', 'rm', 'home']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /removed account "home"/);
  assert.deepEqual(raw(), configBefore);
  assert.deepEqual(secretsDoc(), secretsBefore);
  assert.deepEqual(config.loadState().creds ?? {}, {});
  assert.match(cli(['accounts']).stdout, /no accounts/);
  // an account not there: said, nothing changed
  const again = cli(['accounts', 'rm', 'home']);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /usage: daywatch accounts rm <name>/);
});

test('a lock is taken only from an owner that is gone or far too old, and released only by its owner', async () => {
  const { acquireLock, withFileLock, MAX_AGE_MS } = await import('../src/file-lock.js');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'thing.json');
  const lock = `${file}.lock`;
  const old = (ms) => { const t = (Date.now() - ms) / 1000; fs.utimesSync(lock, t, t); };
  // held by a process still at work (this one, by another token), for longer than a Keychain prompt: not taken
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'someone-else' }));
  old(60_000);
  assert.throws(() => withFileLock(file, () => 'ran', { waitMs: 300 }), /being changed by another daywatch/);
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).token, 'someone-else', 'left to its owner');
  // far older than anything done under a lock: taken
  old(MAX_AGE_MS + 60_000);
  assert.equal(withFileLock(file, () => 'ran', { waitMs: 300 }), 'ran');
  assert.equal(fs.existsSync(lock), false);
  // held by a process that is gone: taken at once
  const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
  fs.writeFileSync(lock, JSON.stringify({ pid: Number(dead.stdout.trim()), host: os.hostname(), token: 'gone' }));
  assert.equal(withFileLock(file, () => 'ran', { waitMs: 300 }), 'ran');
  // an owner whose lock was taken over meanwhile does not remove the new owner's
  const release = acquireLock(lock);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'the-new-owner' }));
  release();
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).token, 'the-new-owner');
  fs.rmSync(lock);
});

test('state.json: changes from several processes at once are all kept, written whole', async () => {
  fs.mkdirSync(dir, { recursive: true });
  const script = (n) => `const c = await import(${JSON.stringify(new URL('../src/credentials.js', import.meta.url).href)}); for (let i = 0; i < 15; i++) c.noteCredState('acct${n}', { count: i + 1 });`;
  await Promise.all(Array.from({ length: 5 }, (_, n) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script(n)], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err))));
  })));
  const creds = config.loadState().creds;
  assert.deepEqual(Object.keys(creds).sort(), ['acct0', 'acct1', 'acct2', 'acct3', 'acct4']);
  for (const c of Object.values(creds)) assert.equal(c.count, 15);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.tmp$|\.lock$/.test(f)), [], 'no file left beside it');
});

test('state.json that does not parse is kept aside and said, never taken as empty and written over', async () => {
  fs.mkdirSync(dir, { recursive: true });
  const STATE = path.join(dir, 'state.json');
  const cut = '{"creds": {"work": {"cachedAt": 17';
  fs.writeFileSync(STATE, cut);
  const { noteCredState } = await import('../src/credentials.js');
  const said = [];
  const was = console.error;
  console.error = (...a) => said.push(a.join(' '));
  try { noteCredState('other', { cachedAt: 1 }); } finally { console.error = was; }
  const aside = fs.readdirSync(dir).filter((f) => f.startsWith('state.json.broken-'));
  assert.equal(aside.length, 1, 'kept aside');
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), cut);
  assert.match(said.join('\n'), /state\.json could not be read: it was kept as .*state\.json\.broken-/);
  assert.deepEqual(config.loadState().creds, { other: { cachedAt: 1 } });
});

test('accounts rm: its secrets go first; one that cannot be removed is said, the account kept, and a second try finishes', () => {
  config.initConfig();
  config.updateConfig((r) => { r.accounts.work = { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' } }; });
  config.keychainSet('work', 'work-pw-123');
  config.keychainSet('google:work', '{"refresh_token":"rt-secret-456"}');
  config.keychainSet('microsoft:work', '{"refresh_token":"ms-secret-789"}');
  // the secrets file cannot be read (others can read it: refused), so nothing in it can be removed
  const SECRETS = path.join(dir, 'secrets.json');
  fs.chmodSync(SECRETS, 0o644);
  const r = cli(['accounts', 'rm', 'work']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /account "work" is kept: its password, .* could not be removed/);
  assert.match(r.stderr, /daywatch accounts rm work again/);
  for (const s of ['work-pw-123', 'rt-secret-456', 'ms-secret-789']) assert.ok(!r.stderr.includes(s) && !r.stdout.includes(s), 'no secret said');
  assert.ok(raw().accounts.work, 'the account is kept');
  fs.chmodSync(SECRETS, 0o600);
  assert.equal(secretsDoc()['daywatch\u0000google:work'], '{"refresh_token":"rt-secret-456"}');
  // the second try
  const again = cli(['accounts', 'rm', 'work']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(raw().accounts.work, undefined);
  assert.deepEqual(secretsDoc(), {});
});

test('a lock that starts held by a dead owner: processes contending for it never overlap (an exact count)', async () => {
  fs.mkdirSync(dir, { recursive: true });
  const counter = path.join(dir, 'counter.txt');
  const href = new URL('../src/file-lock.js', import.meta.url).href;
  const PROCS = 8, EACH = 25, ROUNDS = 6;
  const script = `const { withFileLock } = await import(${JSON.stringify(href)}); const fs = await import('node:fs');
    for (let i = 0; i < ${EACH}; i++) withFileLock(${JSON.stringify(counter)}, () => { const n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')); fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1)); });`;
  const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
  // each round starts with the lock held by a process that is gone: every waiter sees it stale at once
  for (let round = 0; round < ROUNDS; round++) {
    fs.writeFileSync(counter, '0');
    fs.writeFileSync(`${counter}.lock`, JSON.stringify({ pid: Number(dead.stdout.trim()), host: os.hostname(), token: `dead-${round}` }));
    await Promise.all(Array.from({ length: PROCS }, () => new Promise((resolve, reject) => {
      const p = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err))));
    })));
    assert.equal(fs.readFileSync(counter, 'utf8'), String(PROCS * EACH), `round ${round}`);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('counter.txt.')), [], 'no lock or takeover lock left');
  }
});
