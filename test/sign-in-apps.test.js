// Bring your own sign-in app (src/sign-in-apps.js, `daywatch app`): the client id in config.json, a secret only in
// the secrets store and never printed, and the sign-ins stopping with what to run when no app is set up. A throwaway
// HOME and DAYWATCH_HOME, the file-based secrets store; no sign-in reaches Google or Microsoft.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { sandboxPath, assertStandIns, useSandboxPath } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-apps-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
const dir = path.join(home, 'dwhome');
process.env.HOME = home;
process.env.DAYWATCH_HOME = dir;
process.env.DAYWATCH_SECRETS = 'file';
const CONFIG = path.join(dir, 'config.json');

const apps = await import('../src/sign-in-apps.js');
const cli = (args, { input } = {}) => spawnSync(process.execPath, [path.join(here, '..', 'bin', 'daywatch.js'), ...args], { input, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 60_000 });
const configText = () => fs.readFileSync(CONFIG, 'utf8');
const secretsDoc = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secrets; } catch { return {}; } };

const GOOGLE_ID = '1234567890-abcdefg.apps.googleusercontent.com';
const GOOGLE_SECRET = 'GOCSPX-not-a-real-secret-42';
const MS_ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';

test.after(() => fs.rmSync(home, { recursive: true, force: true }));
test.beforeEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

test('with no app set up, google-login and microsoft-login stop with what to run and where the README says how', () => {
  for (const [command, words] of [['google-login', /daywatch app google --client-id .* --client-secret-stdin/], ['microsoft-login', /daywatch app microsoft --client-id/]]) {
    const r = cli([command, '--no-open']);
    assert.equal(r.status, 1, command);
    assert.match(r.stderr, /sign-in app is set up: daywatch ships with none/, command);
    assert.match(r.stderr, words, command);
    assert.match(r.stderr, /README\.md, "Bring your own sign-in app"/, command);
  }
  const readme = fs.readFileSync(path.join(here, '..', 'README.md'), 'utf8');
  assert.match(readme, /^## Bring your own sign-in app$/m, 'the section the message points at');
  assert.equal(fs.existsSync(CONFIG), false, 'nothing was written');
});

test('app google: the id in config.json, the secret from stdin into the secrets store only, never printed', () => {
  const r = cli(['app', 'google', '--client-id', GOOGLE_ID, '--client-secret-stdin'], { input: `${GOOGLE_SECRET}\n` });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes(GOOGLE_SECRET) && !r.stderr.includes(GOOGLE_SECRET));
  assert.deepEqual(JSON.parse(configText()).google, { clientId: GOOGLE_ID });
  assert.ok(!configText().includes(GOOGLE_SECRET), 'never in config.json');
  assert.deepEqual(secretsDoc(), { [`daywatch\u0000app:google:${GOOGLE_ID}`]: GOOGLE_SECRET });
  assert.deepEqual(apps.googleApp(), { clientId: GOOGLE_ID, clientSecret: GOOGLE_SECRET });
  const s = cli(['app']);
  assert.match(s.stdout, new RegExp(`google\\s+${GOOGLE_ID.replace(/\./g, '\\.')} \\(client secret stored\\)`));
  assert.match(s.stdout, /microsoft\s+not set up/);
  assert.ok(!s.stdout.includes(GOOGLE_SECRET));
  assert.ok(!cli(['app', '--json']).stdout.includes(GOOGLE_SECRET));
  // the same id again, without a secret: the one stored is kept
  assert.equal(cli(['app', 'google', '--client-id', GOOGLE_ID]).status, 0);
  assert.equal(apps.googleApp().clientSecret, GOOGLE_SECRET);
  // another id without its secret: the one before is not left with it
  const other = cli(['app', 'google', '--client-id', 'other-id.apps.googleusercontent.com']);
  assert.equal(other.status, 0, other.stderr);
  assert.match(other.stdout, /client secret of the app before was dropped/);
  assert.deepEqual(secretsDoc(), {});
  assert.deepEqual(apps.googleApp(), { clientId: 'other-id.apps.googleusercontent.com', clientSecret: '' });
});

test('a secret is never taken from the command line, and an empty one changes nothing', () => {
  for (const argv of [['--client-secret', GOOGLE_SECRET], [`--client-secret=${GOOGLE_SECRET}`]]) {
    const r = cli(['app', 'google', '--client-id', GOOGLE_ID, ...argv]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /never from the command line/);
    assert.ok(!r.stderr.includes(GOOGLE_SECRET) && !r.stdout.includes(GOOGLE_SECRET));
  }
  const r = cli(['app', 'google', '--client-id', GOOGLE_ID, '--client-secret-stdin'], { input: '\n' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no client secret was given/);
  assert.equal(fs.existsSync(CONFIG), false);
});

test('app microsoft: the id in config.json; no secret; ids of the wrong shape refused', () => {
  const r = cli(['app', 'microsoft', '--client-id', MS_ID]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(configText()).microsoft, { clientId: MS_ID });
  assert.deepEqual(apps.microsoftApp(), { clientId: MS_ID });
  assert.deepEqual(secretsDoc(), {});
  const secret = cli(['app', 'microsoft', '--client-id', MS_ID, '--client-secret-stdin'], { input: 'x\n' });
  assert.equal(secret.status, 1);
  assert.match(secret.stderr, /not an option of daywatch app microsoft/);
  assert.throws(() => apps.setApp('microsoft', { clientId: MS_ID, clientSecret: 'x' }), /public client: it takes no secret/);
  for (const [kind, bad] of [['microsoft', 'not-a-guid'], ['google', MS_ID], ['google', 'x.apps.googleusercontent.com.evil']]) {
    const b = cli(['app', kind, '--client-id', bad]);
    assert.equal(b.status, 1, `${kind} ${bad}`);
  }
  assert.equal(cli(['app', 'apple', '--client-id', MS_ID]).status, 1);
  assert.equal(cli(['app', 'microsoft']).status, 1, 'the id is asked for');
  assert.deepEqual(JSON.parse(configText()).microsoft, { clientId: MS_ID }, 'refusals changed nothing');
});

test('app rm: the id and the secret both go', () => {
  cli(['app', 'google', '--client-id', GOOGLE_ID, '--client-secret-stdin'], { input: GOOGLE_SECRET });
  cli(['app', 'microsoft', '--client-id', MS_ID]);
  assert.match(cli(['app', 'rm', 'google']).stdout, /forgotten/);
  assert.match(cli(['app', 'rm', 'microsoft']).stdout, /forgotten/);
  assert.match(cli(['app', 'rm', 'microsoft']).stdout, /no microsoft app was set up/);
  assert.deepEqual(JSON.parse(configText()), { accounts: {} });
  assert.deepEqual(secretsDoc(), {});
});

test('with an app set up, the sign-in is started with that app and daywatch\'s scopes (no browser, no answer from Google)', async () => {
  apps.setApp('google', { clientId: GOOGLE_ID, clientSecret: GOOGLE_SECRET });
  const { core } = await import('../src/core.js');
  const { SIGN_IN_SCOPES } = await import('../src/google-signin.js');
  const { GOOGLE_SCOPES, GOOGLE_CONTACTS_SCOPES } = await import('mailcore');
  assert.deepEqual(SIGN_IN_SCOPES, [...GOOGLE_SCOPES, ...GOOGLE_CONTACTS_SCOPES]);
  const flow = await core.google.beginLogin('cal', { scopes: SIGN_IN_SCOPES, appName: 'daywatch', timeoutMs: 5000 });
  try {
    const url = new URL(flow.url);
    assert.equal(url.searchParams.get('client_id'), GOOGLE_ID);
    assert.equal(url.searchParams.get('scope'), SIGN_IN_SCOPES.join(' '));
    assert.ok(!flow.url.includes(GOOGLE_SECRET), 'the secret is not in the page address');
  } finally { flow.cancel(); }
  await assert.rejects(flow.done, (e) => e.code === 'SIGN_IN_CANCELLED');

  apps.setApp('microsoft', { clientId: MS_ID });
  const { microsoft } = await import('../src/microsoft-signin.js');
  const ms = await microsoft.beginLogin('new', { appName: 'daywatch', timeoutMs: 5000 });
  try { assert.equal(new URL(ms.url).searchParams.get('client_id'), MS_ID); } finally { ms.cancel(); }
  await assert.rejects(ms.done, (e) => e.code === 'SIGN_IN_CANCELLED');
});

test('microsoft-login\'s flow: the mailbox is added once Microsoft says who signed in, its tokens kept; the same person again renews it', async () => {
  apps.setApp('microsoft', { clientId: MS_ID });
  const { signInMicrosoft } = await import('../src/microsoft-signin.js');
  const config = await import('../src/config.js');
  // a stand-in for mailcore's flow: what Microsoft would hand back, given to accept, then stored by the caller
  const fakeAuth = (tokens) => ({
    beginLogin: async (account, opts) => {
      assert.equal(opts.appName, 'daywatch');
      let finish;
      const done = new Promise((resolve, reject) => { finish = { resolve, reject }; });
      queueMicrotask(async () => {
        const verdict = await opts.accept({ ...tokens });
        if (verdict === true) finish.resolve(tokens); else finish.reject(Object.assign(new Error(verdict), { code: 'SIGN_IN_REJECTED' }));
      });
      return { url: 'https://login.example.invalid/authorize', done, cancel: () => true };
    }
  });
  const tokens = { refresh_token: 'r1', access_token: 'a1', expires_at: Date.now() + 3600e3, email: 'me@contoso.example', personal: false, identity: 'tenant:oid-1' };
  let shown = null;
  const r = await signInMicrosoft({ onUrl: (u) => { shown = u; } }, { auth: fakeAuth(tokens) });
  assert.equal(shown, 'https://login.example.invalid/authorize');
  assert.deepEqual(r, { account: 'contoso', email: 'me@contoso.example', renewed: false });
  const acct = config.loadConfig().accounts.contoso;
  assert.equal(acct.imap.host, 'outlook.office365.com');
  assert.deepEqual(acct.credentials, { source: 'microsoft' });
  assert.equal(JSON.parse(config.keychainGet('microsoft:contoso')).refresh_token, 'r1');
  assert.ok(!configText().includes('r1'), 'no token in config.json');
  // the same person again: renewed, not added twice
  const again = await signInMicrosoft({}, { auth: fakeAuth({ ...tokens, refresh_token: 'r2' }) });
  assert.deepEqual(again, { account: 'contoso', email: 'me@contoso.example', renewed: true });
  assert.equal(JSON.parse(config.keychainGet('microsoft:contoso')).refresh_token, 'r2');
  // another person with the same address: refused, nothing kept
  await assert.rejects(signInMicrosoft({}, { auth: fakeAuth({ ...tokens, identity: 'tenant:oid-2', refresh_token: 'r3' }) }), /here already/);
  assert.equal(JSON.parse(config.keychainGet('microsoft:contoso')).refresh_token, 'r2');
  // removed: its tokens go with it
  const rm = cli(['accounts', 'rm', 'contoso']);
  assert.equal(rm.status, 0, rm.stderr);
  assert.equal(config.keychainGet('microsoft:contoso'), null);
});

/** Until `fn` gives something (polled), or a few seconds. */
async function until(fn, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('a Google sign-in keeps its tokens only for the account it was started for: not one removed and made again for another address', async () => {
  apps.setApp('google', { clientId: GOOGLE_ID, clientSecret: GOOGLE_SECRET });
  const config = await import('../src/config.js');
  const { loginGoogle } = await import('../src/core.js');
  config.updateConfig((r) => { r.accounts.work = { provider: 'google', email: 'a@example.invalid' }; });
  // Google, stood in for: the code exchanged for tokens, and the address the calendar says it is
  let address = 'a@example.invalid';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ refresh_token: `rt-${address}`, access_token: 'at', expires_in: 3600 }), { status: 200 });
    if (u.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary')) return new Response(JSON.stringify({ id: address }), { status: 200 });
    throw new Error(`no network here: ${u}`);
  };
  // the person consenting: Google's redirect back to the local server, with the state it was sent
  const consent = (page) => new Promise((resolve, reject) => {
    const u = new URL(page);
    const back = new URL(u.searchParams.get('redirect_uri'));
    back.searchParams.set('state', u.searchParams.get('state'));
    back.searchParams.set('code', 'a-code');
    http.get(back, (res) => { res.resume(); res.on('end', resolve); }).on('error', reject);
  });
  const start = (email) => {
    let page = null;
    const done = loginGoogle('work', { open: false, email, log: (m) => { page = /https:\/\/\S+/.exec(m)?.[0] || page; } });
    done.catch(() => {});
    return { done, page: () => until(() => page) };
  };
  try {
    // started for work (a@), work removed and made again for b@, then the consent given (as a@)
    const first = start('a@example.invalid');
    const page = await first.page();
    config.updateConfig((r) => { delete r.accounts.work; });
    config.updateConfig((r) => { r.accounts.work = { provider: 'google', email: 'b@example.invalid' }; });
    await consent(page);
    await assert.rejects(first.done, /account "work" was removed or changed while it was being signed in: no Google tokens were kept/);
    assert.equal(config.keychainGet('google:work'), null, 'nothing kept under its name');
    // started for work and removed before the consent: nothing kept either
    address = 'b@example.invalid';
    const second = start('b@example.invalid');
    const page2 = await second.page();
    config.updateConfig((r) => { delete r.accounts.work; });
    await consent(page2);
    await assert.rejects(second.done, /removed or changed/);
    assert.equal(config.keychainGet('google:work'), null);
    // the account as it was when started: kept
    config.updateConfig((r) => { r.accounts.work = { provider: 'google', email: 'b@example.invalid' }; });
    const third = start('b@example.invalid');
    await consent(await third.page());
    await third.done;
    assert.equal(JSON.parse(config.keychainGet('google:work')).refresh_token, 'rt-b@example.invalid');
  } finally { globalThis.fetch = realFetch; }
});

test('app google: the secret is kept under its client id; a config write that fails leaves the id before with its own secret', () => {
  apps.setApp('google', { clientId: GOOGLE_ID, clientSecret: GOOGLE_SECRET });
  // config.json a link to a file in a folder that cannot be written: the next config write fails (the secrets can)
  const elsewhere = path.join(home, 'ro');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.renameSync(CONFIG, path.join(elsewhere, 'config.json'));
  fs.symlinkSync(path.join(elsewhere, 'config.json'), CONFIG);
  fs.chmodSync(elsewhere, 0o555);
  try {
    assert.throws(() => apps.setApp('google', { clientId: 'other-id.apps.googleusercontent.com', clientSecret: 'GOCSPX-other' }));
  } finally { fs.chmodSync(elsewhere, 0o755); }
  assert.deepEqual(apps.googleApp(), { clientId: GOOGLE_ID, clientSecret: GOOGLE_SECRET }, 'never the other app\'s secret');
  assert.deepEqual(secretsDoc(), { [`daywatch\u0000app:google:${GOOGLE_ID}`]: GOOGLE_SECRET }, 'the secret written for the id that was not kept went again');
  // a change of app that works: the new id with its secret, the old one's secret gone
  fs.rmSync(CONFIG);
  fs.renameSync(path.join(elsewhere, 'config.json'), CONFIG);
  apps.setApp('google', { clientId: 'other-id.apps.googleusercontent.com', clientSecret: 'GOCSPX-other' });
  assert.deepEqual(apps.googleApp(), { clientId: 'other-id.apps.googleusercontent.com', clientSecret: 'GOCSPX-other' });
  assert.deepEqual(secretsDoc(), { 'daywatch\u0000app:google:other-id.apps.googleusercontent.com': 'GOCSPX-other' });
});

test('app google: updates in several processes at once never pair one client id with another\'s secret', async () => {
  apps.setApp('google', { clientId: GOOGLE_ID, clientSecret: GOOGLE_SECRET });
  const href = new URL('../src/sign-in-apps.js', import.meta.url).href;
  const cfgHref = new URL('../src/config.js', import.meta.url).href;
  // two apps set in turn by each process; after each update, under the config lock, the app config.json names must
  // have its own secret (not another's, not one removed by an update of the app before)
  const script = (n) => `const a = await import(${JSON.stringify(href)}); const c = await import(${JSON.stringify(cfgHref)});
    for (let i = 0; i < 30; i++) {
      const k = (${n} + i) % 2;
      a.setApp('google', { clientId: 'app' + k + '.apps.googleusercontent.com', clientSecret: 'secret-of-app' + k });
      c.updateConfig((raw) => {
        const id = raw.google.clientId;
        const secret = c.keychainRead('daywatch', 'app:google:' + id);
        if (secret !== 'secret-of-' + id.split('.')[0]) throw new Error(id + ' is configured with the secret ' + secret);
        return false;
      });
    }`;
  await Promise.all(Array.from({ length: 4 }, (_, n) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script(n)], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err))));
  })));
  // the app config.json names keeps its own secret: never another's, never one removed by an update of the app before
  const app = apps.googleApp();
  const n = /^app(\d)\./.exec(app.clientId)[1];
  assert.equal(app.clientSecret, `secret-of-app${n}`);
});

test('the browser a sign-in opens gets no account\'s password variable and no service account token', async () => {
  apps.setApp('google', { clientId: GOOGLE_ID, clientSecret: GOOGLE_SECRET });
  const config = await import('../src/config.js');
  config.updateConfig((r) => {
    r.accounts.cal = { provider: 'google', email: 'me@example.invalid' };
    r.accounts.srv = { provider: 'imap', email: 'srv@example.invalid', imap: { host: 'imap.example.invalid' }, credentials: { source: 'env', env: 'DW_BROWSER_LEAK_PW' } };
  });
  // a stand-in for open / xdg-open: notes its environment, opens nothing (written whole, then moved into place: the
  // test reads it as soon as it is there, and half of it once made this test fail one run in twenty)
  const fake = path.join(home, 'fakebin');
  const dump = path.join(home, 'browser-env.txt');
  fs.mkdirSync(fake, { recursive: true });
  for (const name of ['open', 'xdg-open']) fs.writeFileSync(path.join(fake, name), `#!/bin/sh\nenv > "${dump}.part" && mv "${dump}.part" "${dump}"\n`, { mode: 0o755 });
  fs.rmSync(dump, { force: true });
  // a PATH from scratch (test/support/harness.mjs), the stand-in first, checked to be what runs
  const browserPath = `${fake}${path.delimiter}${sandboxPath(home)}`;
  assertStandIns(browserPath, { open: fake, 'xdg-open': fake });
  const p = spawn(process.execPath, [path.join(here, '..', 'bin', 'daywatch.js'), 'google-login', 'cal'], {
    env: { ...process.env, NO_COLOR: '1', PATH: browserPath, DW_BROWSER_LEAK_PW: 'pw-in-env', OP_SERVICE_ACCOUNT_TOKEN: 'ops_IN_ENV' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    const seen = await until(() => { try { const t = fs.readFileSync(dump, 'utf8'); return t.includes('PATH=') ? t : null; } catch { return null; } });
    assert.ok(!/^DW_BROWSER_LEAK_PW=/m.test(seen), 'no password variable');
    assert.ok(!/^OP_SERVICE_ACCOUNT_TOKEN=/m.test(seen), 'no service account token');
    assert.match(seen, /^HOME=/m, 'the rest of the environment is passed on');
  } finally { p.kill(); }
});
