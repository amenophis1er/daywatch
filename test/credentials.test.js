// Where passwords come from (src/credentials.js, src/onepassword.js): against a throwaway HOME and DAYWATCH_HOME,
// the file-based secrets store (DAYWATCH_SECRETS=file: the Keychain is never reached), and a stand-in for
// 1Password (`op`, test/support/bin/op). No real config, password store, vault or server.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { useSandboxPath } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-creds-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
const dir = path.join(home, '.daywatch');
process.env.HOME = home;
process.env.DAYWATCH_HOME = dir;
process.env.DAYWATCH_SECRETS = 'file';
process.env.DAYWATCH_OP_BIN = path.join(here, 'support', 'bin', 'op'); // only the stand-in is ever run
delete process.env.OP_SERVICE_ACCOUNT_TOKEN;
fs.mkdirSync(dir, { recursive: true });
const CONFIG = path.join(dir, 'config.json');

const id = (s) => (s + '0'.repeat(26)).slice(0, 26);
const VAULT = id('vaultpriv');
const ITEMS = {
  work: { id: id('itemwork'), title: 'Mail Work', category: 'LOGIN', vault: { id: VAULT, name: 'Private' }, urls: [{ href: 'https://mail.example.invalid/owa' }],
    fields: [{ id: 'username', label: 'username', purpose: 'USERNAME', type: 'STRING', value: 'CORP\\jdoe' }, { id: 'password', label: 'password', purpose: 'PASSWORD', type: 'CONCEALED', value: 's3cret-work' }] },
  google: { id: id('itemgoogle'), title: 'Google', category: 'LOGIN', vault: { id: VAULT, name: 'Private' }, urls: [{ href: 'https://accounts.google.com/signin' }],
    fields: [{ id: 'username', label: 'username', purpose: 'USERNAME', type: 'STRING', value: 'me@example.com' }, { id: 'password', label: 'password', purpose: 'PASSWORD', type: 'CONCEALED', value: 'gmail-app-pw' }] }
};
const SECRETS = ['s3cret-work', 'gmail-app-pw'];
const ref = (item, field = 'password') => `op://${item.vault.id}/${item.id}/${field}`;

const opDb = (patch = {}) => fs.writeFileSync(path.join(home, '.op-standin.json'), JSON.stringify({ mode: 'ok', token: 'ops_TOKEN123', items: Object.values(ITEMS), ...patch }));
const calls = () => { try { return fs.readFileSync(path.join(home, '.op-calls'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
/** What the secrets file holds under a service: { account: value }. */
const secrets = (service = 'daywatch') => {
  let doc = { secrets: {} };
  try { doc = JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')); } catch { /* none yet */ }
  const out = {};
  for (const [k, v] of Object.entries(doc.secrets)) { const [s, a] = k.split('\u0000'); if (s === service) out[a] = v; }
  return out;
};
const write = (cfg) => fs.writeFileSync(CONFIG, JSON.stringify(cfg));
const raw = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const state = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')); } catch { return {}; } };

const config = await import('../src/config.js');
const creds = await import('../src/credentials.js');
const op = await import('../src/onepassword.js');
const read = (name, refresh = false) => config.getCredentials(config.loadConfig(), name, refresh);
const cli = (args, { input, env = {} } = {}) => spawnSync(process.execPath, [path.join(here, '..', 'bin', 'daywatch.js'), ...args], { input, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env }, timeout: 60_000 });

test.after(() => fs.rmSync(home, { recursive: true, force: true }));
test.beforeEach(() => {
  for (const f of ['.op-calls']) fs.rmSync(path.join(home, f), { force: true });
  for (const f of ['state.json', 'secrets.json']) fs.rmSync(path.join(dir, f), { force: true });
  delete process.env.OP_SERVICE_ACCOUNT_TOKEN;
  opDb();
});

/** What was printed to stderr meanwhile. */
async function stderrOf(fn) {
  const was = console.error;
  const said = [];
  console.error = (...a) => said.push(a.join(' '));
  try { return { value: await fn(), said: said.join('\n') }; } catch (e) { return { error: e, said: said.join('\n') }; } finally { console.error = was; }
}

test('the secrets go to the file store under daywatch\'s own service names, never the Keychain', () => {
  assert.equal(config.SECRETS_FILE, true);
  assert.equal(config.KEYCHAIN_SERVICE, 'daywatch');
  assert.equal(creds.OP_TOKEN_SERVICE, 'daywatch-1password');
  config.keychainSet('acct', 'pw');
  assert.deepEqual(secrets(), { acct: 'pw' });
  assert.equal((fs.statSync(path.join(dir, 'secrets.json')).mode & 0o777).toString(8), '600');
});

test('where a password comes from: credentials first, the older onePassword read as 1password, else the Keychain', () => {
  const cfg = config.normalizeConfig({ accounts: {
    old: { provider: 'ews', host: 'https://x.invalid', onePassword: { item: 'Mail Work', vault: 'Private' } },
    both: { provider: 'imap', email: 'a@b.invalid', onePassword: { item: 'Old' }, credentials: { source: 'env', env: 'X' } },
    plain: { provider: 'imap', email: 'a@b.invalid' },
    cal: { provider: 'google', email: 'a@gmail.invalid' }
  } });
  assert.deepEqual(cfg.accounts.old.credentials, { source: '1password', item: 'Mail Work', vault: 'Private' });
  assert.equal('onePassword' in cfg.accounts.old, false);
  assert.deepEqual(cfg.accounts.both.credentials, { source: 'env', env: 'X' });
  assert.deepEqual(cfg.accounts.plain.credentials, { source: 'keychain' });
  assert.equal(cfg.accounts.cal.credentials, undefined);
  assert.equal(config.passwordSource(cfg.accounts.old), '1Password "Mail Work"');
});

test('an older 1Password account is read by its item once, then rewritten to references by IDs, its cached entry kept', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', onePassword: { item: 'Mail Work', vault: 'Private' } } } });
  config.keychainSet('work', 'cached-before');
  assert.deepEqual(await read('work'), { username: 'jdoe', domain: 'CORP', password: 's3cret-work' });
  const a = raw().accounts.work;
  assert.equal(a.onePassword, undefined);
  assert.deepEqual(a.credentials, { source: '1password', password: ref(ITEMS.work), username: ref(ITEMS.work, 'username'), label: { item: 'Mail Work', vault: 'Private' } });
  assert.equal(secrets().work, 's3cret-work'); // the cache, refreshed (never removed)
  assert.ok(calls().every((c) => !c.args.includes('--reveal')), 'nothing is revealed: references are read');
  // renamed in 1Password: still read, by IDs, without looking the item up again
  opDb({ items: Object.values({ ...ITEMS, work: { ...ITEMS.work, title: 'Work mail (renamed)', vault: { id: VAULT, name: 'Personal' } } }) });
  fs.rmSync(path.join(home, '.op-calls'));
  assert.equal((await read('work', true)).password, 's3cret-work');
  assert.deepEqual(calls().map((c) => c.args[0]), ['read', 'read']);
  assert.deepEqual(raw().accounts.work.credentials.label, { item: 'Mail Work', vault: 'Private' }); // rewritten once only
});

test('an older account that names its own username keeps signing in with it: no username reference', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', username: 'CORP\\me', onePassword: { item: 'Mail Work' } } } });
  assert.deepEqual(await read('work'), { username: 'me', domain: 'CORP', password: 's3cret-work' });
  assert.equal(raw().accounts.work.credentials.username, undefined);
  assert.equal(raw().accounts.work.credentials.password, ref(ITEMS.work));
});

test('an IMAP mailbox\'s own calendar: read and rewritten in its calendar block', async () => {
  write({ accounts: { home: { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' }, calendar: { provider: 'caldav', server: 'https://cal.example.invalid', username: 'me', onePassword: { item: 'Mail Work' } } } } });
  const block = config.loadConfig().accounts.home.calendar;
  // as mailcore asks for it
  const got = await config.getCredentials(config.loadConfig(), { ...block, name: 'home/calendar', provider: 'caldav' });
  assert.deepEqual(got, { username: 'me', domain: '', password: 's3cret-work' });
  assert.deepEqual(raw().accounts.home.calendar.credentials, { source: '1password', password: ref(ITEMS.work), label: { item: 'Mail Work', vault: 'Private' } });
  assert.equal(raw().accounts.home.onePassword, undefined);
});

test('the cache: used while fresh; read again after an auth failure; the cached one when 1Password cannot be reached', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work), label: { item: 'Mail Work', vault: 'Private' } } } } });
  const status = () => creds.onePasswordStatus(config.loadConfig().accounts.work);
  assert.deepEqual(await read('work'), { username: '', domain: '', password: 's3cret-work' }); // no username reference: the account's own (none here)
  const n = calls().length;
  assert.equal((await read('work')).password, 's3cret-work');
  assert.equal(calls().length, n, 'a fresh cache asks nothing of 1Password');
  await read('work', true);
  assert.equal(calls().length, n + 1, 'after an auth failure, 1Password is read again');
  let row = status();
  assert.equal(row.item, 'Mail Work');
  assert.equal(row.vault, 'Private');
  assert.ok(Date.now() - Date.parse(row.readAt) < 60_000);
  assert.equal(row.failed, undefined);

  // right after a sign-in was refused (forceRefresh) and 1Password locked: the refused password is not sent again
  opDb({ mode: 'locked' });
  let r = await stderrOf(() => read('work', true));
  assert.equal(r.error?.code, 'LOCKED');
  // locked when the cache has merely aged: the cached password, the failure noted (and shown), the config untouched
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ creds: { work: { ...state().creds.work, cachedAt: Date.now() - 40 * 86400e3 } } }));
  const { value, said } = await stderrOf(() => read('work'));
  assert.equal(value.password, 's3cret-work');
  assert.match(said, /continuing with the cached password/);
  assert.ok(!SECRETS.some((s) => said.includes(s)));
  assert.equal(state().creds.work.failure, 'LOCKED');
  row = status();
  assert.equal(row.failed, true);
  assert.match(row.why, /locked/);
  assert.ok(!JSON.stringify(row).includes('op://'), 'a listing is not given references');
  // a read that works again clears it
  opDb();
  await read('work', true);
  assert.equal(status().failed, undefined);

  // nothing cached and 1Password off: the reason, and what to do
  fs.rmSync(path.join(dir, 'secrets.json'));
  opDb({ mode: 'off' });
  await assert.rejects(stderrOf(() => read('work', true)).then((r) => { if (r.error) throw r.error; }), (e) => e.code === 'UNAVAILABLE' && /Integrate with 1Password CLI/.test(e.message));
});

test('an older account whose item cannot be read keeps its cached password and its shape', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', onePassword: { item: 'Mail Work' } } } });
  config.keychainSet('work', 'cached-before');
  // a cache noted before identities were (cachedAt, no identity): taken as this account's, and bound to it
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ creds: { work: { cachedAt: Date.now() - 40 * 86400e3 } } }));
  opDb({ mode: 'locked' });
  const { value } = await stderrOf(() => read('work'));
  assert.equal(value.password, 'cached-before');
  assert.equal(state().creds.work.id, creds.credIdentity(config.loadConfig().accounts.work));
  assert.deepEqual(raw().accounts.work.onePassword, { item: 'Mail Work' });
  assert.equal(secrets().work, 'cached-before');
  // the item gone from 1Password: no stand-in password, whatever is cached
  opDb({ items: [] });
  let r = await stderrOf(() => read('work'));
  assert.equal(r.error?.code, 'NOT_FOUND');
  assert.match(r.error.message, /was not found/);
  // nor for a reference that is not one
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: 'op://nothing' } } } });
  r = await stderrOf(() => read('work'));
  assert.equal(r.error?.code, 'BAD_REF');
});

test('1password-service: the token goes to op in its environment, for that call only; never in its arguments or a message', async () => {
  write({ accounts: { srv: { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' }, credentials: { source: '1password-service', password: ref(ITEMS.work), username: ref(ITEMS.work, 'username') } } } });
  await assert.rejects(stderrOf(() => read('srv')).then((r) => { if (r.error) throw r.error; }), (e) => e.code === 'NO_TOKEN' && /daywatch op-token set/.test(e.message));
  creds.setServiceToken('ops_TOKEN123');
  assert.deepEqual(secrets('daywatch-1password'), { 'service-account-token': 'ops_TOKEN123' }); // its own entry
  assert.deepEqual(await read('srv'), { username: 'jdoe', domain: 'CORP', password: 's3cret-work' });
  const got = calls();
  assert.ok(got.length >= 2 && got.every((c) => c.token === true), 'every call of a service account source has the token');
  assert.ok(got.every((c) => !c.args.join(' ').includes('ops_TOKEN123')), 'never in the arguments');
  // a token 1Password refuses: said, without the token
  creds.setServiceToken('ops_WRONG999');
  config.keychainDelete('daywatch', 'srv');
  const r = await stderrOf(() => read('srv', true));
  assert.equal(r.error?.code, 'TOKEN');
  assert.ok(!r.error.message.includes('ops_WRONG999') && !r.said.includes('ops_WRONG999'));
  assert.equal(creds.clearServiceToken(), true);
  assert.equal(creds.serviceTokenStored(), false);

  // the desktop app's source never passes a token on, even one set in this process's environment
  process.env.OP_SERVICE_ACCOUNT_TOKEN = 'ops_TOKEN123';
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  fs.rmSync(path.join(home, '.op-calls'));
  await read('work');
  assert.ok(calls().every((c) => c.token === false));
});

test('env: the password is the process environment\'s, nothing cached; keychain: the entry is the password', async () => {
  write({ accounts: { srv: { provider: 'imap', email: 'me@example.invalid', username: 'DOM\\me', imap: { host: 'imap.example.invalid' }, credentials: { source: 'env', env: 'DW_TEST_PASSWORD' } }, kc: { provider: 'imap', email: 'kc@example.invalid', imap: { host: 'imap.example.invalid' } }, odd: { provider: 'imap', email: 'o@example.invalid', credentials: { source: 'vault' } } } });
  await assert.rejects(read('srv'), /DW_TEST_PASSWORD is not set/);
  process.env.DW_TEST_PASSWORD = 'from-env';
  try {
    assert.deepEqual(await read('srv'), { username: 'me', domain: 'DOM', password: 'from-env' });
  } finally { delete process.env.DW_TEST_PASSWORD; }
  assert.deepEqual(secrets(), {});
  assert.deepEqual(calls(), []);
  await assert.rejects(read('kc'), /No password for account "kc" in the secrets file.*\n.*daywatch setup kc/);
  config.keychainSet('kc', 'kc-pw');
  assert.deepEqual(await read('kc'), { username: 'kc@example.invalid', domain: '', password: 'kc-pw' });
  await assert.rejects(read('odd'), /"vault" is not one of keychain, 1password, 1password-service, env/);
});

test('a reference pasted with names is resolved to IDs (nothing revealed); a bad one says why', async () => {
  const r = await op.resolveRef('op://Private/Mail Work/password');
  assert.equal(r.ref, ref(ITEMS.work));
  assert.equal(r.item.title, 'Mail Work');
  assert.equal(r.item.vault.name, 'Private');
  assert.ok(!JSON.stringify(r).includes('s3cret-work'));
  assert.equal((await op.resolveRef(ref(ITEMS.work, 'username'))).ref, ref(ITEMS.work, 'username'));
  assert.ok(op.isIdRef(r.ref));
  assert.ok(!op.isIdRef('op://Private/Mail Work/password'));
  assert.throws(() => op.parseRef('Mail Work'), (e) => e.code === 'BAD_REF');
  assert.throws(() => op.parseRef('op://Private/password'), (e) => e.code === 'BAD_REF');
  assert.deepEqual(op.parseRef('op://v/i/s/f?attribute=otp'), { vault: 'v', item: 'i', section: 's', field: 'f', query: 'attribute=otp' });
  await assert.rejects(op.resolveRef('op://Private/Nothing/password'), (e) => e.code === 'NOT_FOUND');
  await assert.rejects(op.resolveRef('op://Private/Mail Work/pin'), (e) => e.code === 'NOT_FOUND' && /no field "pin"/.test(e.message));
  opDb({ mode: 'locked' });
  await assert.rejects(op.resolveRef('op://Private/Mail Work/password'), (e) => e.code === 'LOCKED');
  assert.ok(calls().every((c) => !c.args.includes('--reveal')));
});

test('op-token set: from stdin, never an argument; refused by 1Password, not kept; never printed', () => {
  let r = cli(['op-token', 'set', 'ops_TOKEN123']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /never from the command line/);
  assert.ok(!r.stderr.includes('ops_TOKEN123') && !r.stdout.includes('ops_TOKEN123'));
  r = cli(['op-token', 'set'], { input: 'ops_WRONG\n' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused that token/);
  assert.equal(creds.serviceTokenStored(), false);
  r = cli(['op-token', 'set'], { input: 'ops_TOKEN123\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes('ops_TOKEN123'));
  assert.equal(creds.serviceToken(), 'ops_TOKEN123');
  assert.ok(calls().every((c) => !c.args.join(' ').includes('ops_')));
  assert.match(cli(['op-token']).stdout, /is stored/);
  assert.match(cli(['op-token', 'status']).stdout, /is stored/);
  assert.match(cli(['op-token', 'clear']).stdout, /removed/);
  assert.equal(creds.serviceTokenStored(), false);
  assert.match(cli(['op-token', 'status']).stdout, /no 1Password service account token stored/);
});

test('a secret is kept as it is, tricky ones too; line breaks, an empty one and one too long are refused', () => {
  const tricky = ['a"b\\c d\'e $HOME `x` -w %s\\', '-starts-with-a-dash', 'trailing space ', '"', '\\', 'ünïcødé ✓'];
  tricky.forEach((pw, i) => {
    config.keychainSet(`t${i}`, pw);
    assert.equal(config.keychainRead('daywatch', `t${i}`), pw, JSON.stringify(pw));
  });
  creds.setServiceToken('ops_"tok\\en');
  assert.equal(creds.serviceToken(), 'ops_"tok\\en');
  for (const bad of ['two\nlines', 'cr\rhere', 'nul\0here', '']) assert.throws(() => config.keychainSet('t9', bad), /line break|empty/);
  assert.throws(() => config.keychainSet('t9', 'x'.repeat(5000)), /too long/);
  assert.equal(config.keychainRead('daywatch', 't9'), null);
});

test('what op says is never repeated: fixed words by reason; a quoted title saying "Locked" is not a lock', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  opDb({ mode: 'noisy' });
  const r = await stderrOf(() => read('work'));
  assert.ok(r.error);
  for (const text of [r.error.message, r.said]) assert.ok(!SECRETS.some((s) => text.includes(s)) && !text.includes('op://') && !text.includes('ops_'), text);
  assert.equal(op.classify('[ERROR] 2026/11/13 10:00:00 "Locked Box" isn\'t an item. Specify the item with its UUID, name, or domain.'), 'NOT_FOUND');
  assert.equal(op.classify('[ERROR] More than one item matches "Locked".'), 'NOT_FOUND');
  assert.equal(op.classify('[ERROR] something about "my locked vault" went wrong'), 'ERROR');
  assert.equal(op.classify('[ERROR] authorization prompt dismissed, please try again'), 'LOCKED');
  assert.equal(op.classify("could not read secret 'op://Locked/Item/password': error parsing secret reference"), 'BAD_REF');
  assert.equal(op.classify('error initializing client: connecting to desktop app: read: connection reset'), 'UNAVAILABLE');
});

test('the cached password stands in only while 1Password is out of reach: never for an item gone, a token refused, or right after a refusal', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  await read('work');
  const aged = () => fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ creds: { work: { ...state().creds.work, cachedAt: Date.now() - 40 * 86400e3, failedAt: undefined } } }));
  for (const [mode, code] of [['locked', 'LOCKED'], ['off', 'UNAVAILABLE']]) {
    aged(); opDb({ mode });
    assert.equal((await stderrOf(() => read('work'))).value?.password, 's3cret-work', mode);
    assert.equal((await stderrOf(() => read('work', true))).error?.code, code, `${mode}, forced`);
  }
  aged(); opDb({ items: [] });
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'NOT_FOUND');
  // a service account whose token was revoked
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password-service', password: ref(ITEMS.work) } } } });
  creds.setServiceToken('ops_REVOKED');
  opDb();
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'TOKEN');
  creds.clearServiceToken();
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'NO_TOKEN');
  assert.equal(secrets().work, undefined); // dropped when the access was taken away
});

test('a cached password is bound to its credentials and server: another reference or server finds none', async () => {
  const base = { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } };
  write({ accounts: { work: base } });
  await read('work');
  const id0 = state().creds.work.id;
  assert.equal(id0, creds.credIdentity(config.loadConfig().accounts.work));
  // another reference (by hand): the fresh cache is not reused
  write({ accounts: { work: { ...base, credentials: { source: '1password', password: ref(ITEMS.google) } } } });
  fs.rmSync(path.join(home, '.op-calls'));
  assert.equal((await read('work')).password, 'gmail-app-pw');
  assert.ok(calls().length > 0);
  // another server, and 1Password locked: no fallback on the other's password
  write({ accounts: { work: { ...base, host: 'https://owa.example.invalid', credentials: { source: '1password', password: ref(ITEMS.google) } } } });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ creds: { work: { ...state().creds.work, cachedAt: Date.now() } } }));
  opDb({ mode: 'locked' });
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'LOCKED');
  // a cache noted before identities were (no id): taken as this account's until its next read
  write({ accounts: { work: base } });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ creds: { work: { cachedAt: Date.now() } } }));
  config.keychainSet('work', 'kept-from-before');
  assert.equal((await read('work')).password, 'kept-from-before');
  // forgotten: the state and the cached password both
  creds.forgetCachedPassword('work');
  assert.equal(secrets().work, undefined);
  assert.equal(state().creds.work, undefined);
});

test('op-token clear drops what was cached for the service account\'s accounts, its calendars\' too', () => {
  write({ accounts: {
    srv: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password-service', password: ref(ITEMS.work) } },
    app: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } },
    home: { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' }, calendar: { provider: 'caldav', server: 'https://cal.example.invalid', credentials: { source: '1password-service', password: ref(ITEMS.work) } } }
  } });
  creds.setServiceToken('ops_TOKEN123');
  config.keychainSet('srv', 'cached-srv');
  config.keychainSet('app', 'cached-app');
  config.keychainSet('home/calendar', 'cached-cal');
  config.keychainSet('home', 'typed-home');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ creds: { srv: { cachedAt: Date.now() }, app: { cachedAt: Date.now() }, 'home/calendar': { cachedAt: Date.now() } } }));
  const r = cli(['op-token', 'clear']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(secrets(), { app: 'cached-app', home: 'typed-home' });
  assert.deepEqual(Object.keys(state().creds), ['app']);
  assert.equal(creds.serviceTokenStored(), false);
});

test('an entry with no note of a read is not a 1Password cache; an old note is bound to the account when first used', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  // a password kept before this account read 1Password (typed once): never a stand-in
  config.keychainSet('work', 'typed-long-ago');
  opDb({ mode: 'locked' });
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'LOCKED');
  // a fresh, id-less note: used, and bound from then on
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ creds: { work: { cachedAt: Date.now() } } }));
  assert.equal((await read('work')).password, 'typed-long-ago');
  assert.equal(state().creds.work.id, creds.credIdentity(config.loadConfig().accounts.work));
  // bound: another server finds it not its own
  write({ accounts: { work: { provider: 'ews', host: 'https://owa.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'LOCKED');
});

test('an item gone after a refusal: the cached password is dropped, for the fresh path and a later fallback alike', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  await read('work');
  opDb({ items: [] });
  assert.equal((await stderrOf(() => read('work', true))).error?.code, 'NOT_FOUND');
  assert.equal(secrets().work, undefined);
  assert.equal(state().creds.work.invalid, true);
  // an ordinary read: the cache was fresh, it is not used
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'NOT_FOUND');
  // 1Password locked now, and a password put back meanwhile: still not used
  config.keychainSet('work', 's3cret-work');
  opDb({ mode: 'locked' });
  assert.equal((await stderrOf(() => read('work'))).error?.code, 'LOCKED');
  // a read that works again: bound and valid
  opDb();
  assert.equal((await read('work')).password, 's3cret-work');
  assert.equal(state().creds.work.invalid, undefined);
});

test('a child process gets no account\'s password variable, and the service account token only in the op call that needs it', async () => {
  // an `op` that notes the names of its environment, and the token it was given (a stand-in's: not a real one)
  const dump = path.join(home, '.op-env.json');
  const bin = path.join(home, 'op-envdump');
  fs.writeFileSync(bin, `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(dump)}, JSON.stringify({ names: Object.keys(process.env), token: process.env.OP_SERVICE_ACCOUNT_TOKEN || null }));\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'package.json'), '{"type":"commonjs"}');
  write({ accounts: { srv: { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' }, credentials: { source: 'env', env: 'DW_LEAK_PASSWORD' }, calendar: { provider: 'caldav', server: 'https://cal.example.invalid', credentials: { source: 'env', env: 'DW_LEAK_CAL_PASSWORD' } } } } });
  const was = process.env.DAYWATCH_OP_BIN;
  Object.assign(process.env, { DAYWATCH_OP_BIN: bin, DW_LEAK_PASSWORD: 'pw-from-env', DW_LEAK_CAL_PASSWORD: 'cal-pw-from-env', OP_SERVICE_ACCOUNT_TOKEN: 'ops_INHERITED' });
  try {
    await op.runOp(['whoami']);
    let seen = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.ok(seen.names.includes('PATH'), 'the rest of the environment is passed on');
    for (const name of ['DW_LEAK_PASSWORD', 'DW_LEAK_CAL_PASSWORD', 'OP_SERVICE_ACCOUNT_TOKEN']) assert.ok(!seen.names.includes(name), name);
    await op.runOp(['whoami'], { token: 'ops_FOR_THIS_CALL' });
    seen = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.equal(seen.token, 'ops_FOR_THIS_CALL');
    assert.ok(!seen.names.includes('DW_LEAK_PASSWORD') && !seen.names.includes('DW_LEAK_CAL_PASSWORD'));
    // the one environment every child is given
    const env = config.childEnv();
    assert.equal(env.DW_LEAK_PASSWORD, undefined);
    assert.equal(env.OP_SERVICE_ACCOUNT_TOKEN, undefined);
    assert.equal(process.env.DW_LEAK_PASSWORD, 'pw-from-env', 'this process keeps its own');
  } finally {
    process.env.DAYWATCH_OP_BIN = was;
    for (const k of ['DW_LEAK_PASSWORD', 'DW_LEAK_CAL_PASSWORD', 'OP_SERVICE_ACCOUNT_TOKEN']) delete process.env[k];
  }
});

test('a password with spaces around it is the same when cached as when first read', async () => {
  config.keychainSet('kc', '  padded pw  ');
  write({ accounts: { kc: { provider: 'imap', email: 'kc@example.invalid', imap: { host: 'imap.example.invalid' } }, work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  assert.equal((await read('kc')).password, '  padded pw  ');
  const spaced = { ...ITEMS.work, fields: ITEMS.work.fields.map((f) => (f.id === 'password' ? { ...f, value: ' s3cret work\t ' } : f)) };
  opDb({ items: [spaced, ITEMS.google] });
  assert.equal((await read('work')).password, ' s3cret work\t ', 'read from 1Password');
  const n = calls().length;
  assert.equal((await read('work')).password, ' s3cret work\t ', 'read from the cache');
  assert.equal(calls().length, n, 'the second came from the cache');
});

test('a 1Password password is taken as op prints it with --no-newline: a trailing newline of its own is kept', async () => {
  write({ accounts: { work: { provider: 'ews', host: 'https://mail.example.invalid', credentials: { source: '1password', password: ref(ITEMS.work) } } } });
  const withNewline = { ...ITEMS.work, fields: ITEMS.work.fields.map((f) => (f.id === 'password' ? { ...f, value: 'ends-in-a-newline\n' } : f)) };
  opDb({ items: [withNewline, ITEMS.google] });
  assert.equal(await op.opRead(ref(ITEMS.work)), 'ends-in-a-newline\n');
  const { value } = await stderrOf(() => read('work', true));
  assert.equal(value.password, 'ends-in-a-newline\n');
});
