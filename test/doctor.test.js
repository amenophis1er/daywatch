// `daywatch doctor` (src/commands/status.js): one line per check, a verdict each, and for each that fails the command or
// step that fixes it; exit 1 when one does, 0 for a clean run. One test per failing check; --connect tries each mail
// account through the stand-in client, and without it nothing is asked of it. A throwaway home, service managers stood
// in for (test/support/service-bench.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { serviceBench, KEYCHAIN, alive } from './support/service-bench.mjs';

const b = serviceBench('dw-doctor-', 'launchd');
test.after(() => b.done());
process.env.DAYWATCH_HOME = b.dir;
process.env.DAYWATCH_SECRETS = 'file';

const SECRET = 'pw-DO-NOT-PRINT-91c2';
const imap = { provider: 'imap', email: 'me@work.example.invalid', imap: { host: 'imap.work.example.invalid' }, smtp: { host: 'smtp.work.example.invalid' }, credentials: { source: 'keychain' } };
const file = (name) => path.join(b.dir, name);
const setSecrets = (secrets) => { fs.writeFileSync(file('secrets.json'), JSON.stringify({ secrets }), { mode: 0o600 }); fs.chmodSync(file('secrets.json'), 0o600); };

/** A home that passes every check: one IMAP account, its password stored, no rules, no service, no cache. */
function clean() {
  for (const f of ['rules.yaml', 'cache.db', 'state.json']) fs.rmSync(file(f), { force: true });
  fs.rmSync(file('logs'), { recursive: true, force: true });
  b.stopJob();
  fs.rmSync(b.serviceFile, { force: true });
  b.accounts({ work: imap });
  fs.chmodSync(b.dir, 0o700);
  setSecrets({ 'daywatch\u0000work': SECRET });
  b.fixture({ messages: { work: [{ id: 'work:1', received: new Date().toISOString(), fromName: 'A', fromEmail: 'a@example.invalid', subject: 'S', isRead: false, to: [], cc: [] }] } });
}
const config = (change) => { const c = JSON.parse(fs.readFileSync(file('config.json'), 'utf8')); change(c); fs.writeFileSync(file('config.json'), JSON.stringify(c)); };
/** doctor's output must hold the failed check `label` (a regexp's source) and its fix line right under it. */
function failsWith(r, label, fix) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(` ✗ ${label}.*\\n {3}fix: ${fix}`), r.stdout);
  assert.match(r.stdout, /\d+ thing\(s\) to fix\. Fix them, then run daywatch doctor again\./);
  assert.ok(!r.stdout.includes(SECRET), 'no password printed');
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('a clean setup: every check passes, exit 0; no connection tried and nothing asked of the client', () => {
  clean();
  const r = b.cli(['doctor']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /✗/);
  for (const ok of [/✓ node \d+\.\d+\.\d+ {2}daywatch needs >=22/, /✓ home .* {2}yours alone/, /✓ settings parse/, /✓ secrets store readable: the secrets file/, /✓ \[work\] password in the secrets file/,
    /✓ no rules yet/, /• the service is not set up/, /• no log folder yet/, /• no mail cache yet/, /• connections not tried \(daywatch doctor --connect/, /All good\./]) {
    assert.match(r.stdout, ok);
  }
  assert.match(r.stdout, process.platform === 'darwin' ? /✓ osascript found \(notifications\)\n ✓ afplay found \(sounds\)/ : /✓ notify-send found/);
  assert.ok(!r.stdout.includes(SECRET));
  assert.deepEqual(b.calls(), [], 'no client made without --connect');
});

test('--connect: each mail account tried through the client, as daywatch test does', () => {
  clean();
  const r = b.cli(['doctor', '--connect']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ \[work\] connects {2}imap\.work\.example\.invalid:.*: 1 newest message\(s\) read/);
  assert.equal(b.calls('findInbox').length, 1);
  assert.equal(b.calls('findInbox')[0].account, 'work');
});

test('node older than package.json\'s engines: said, with the version needed', async () => {
  const { nodeSatisfies } = await import('../src/commands/status.js');
  assert.deepEqual(nodeSatisfies('20.11.1', '>=22'), { ok: false, want: '>=22.0.0' });
  assert.deepEqual(nodeSatisfies('22.0.0', '>=22'), { ok: true, want: '>=22.0.0' });
  assert.deepEqual(nodeSatisfies('v24.1.0', '>=22.5.0'), { ok: true, want: '>=22.5.0' });
  assert.deepEqual(nodeSatisfies('22.4.9', '>=22.5.0'), { ok: false, want: '>=22.5.0' });
  assert.equal(nodeSatisfies('18.0.0', '^22 || ^24').ok, true, 'a range not read is not judged');
});

test('the home writable by others: chmod 700', () => {
  clean();
  fs.chmodSync(b.dir, 0o777);
  try { failsWith(b.cli(['doctor']), `${esc(b.dir)} can be written by others \\(mode 777\\)`, `chmod 700 ${esc(b.dir)}`); } finally { fs.chmodSync(b.dir, 0o700); }
});

test('settings that do not parse: fixed by hand, the file named', () => {
  clean();
  fs.writeFileSync(file('config.json'), '{ "accounts": ');
  failsWith(b.cli(['doctor']), `${esc(file('config.json'))} does not parse`, `fix it by hand: ${esc(file('config.json'))}`);
});

test('the secrets store unreadable (others can read it): chmod 600', () => {
  clean();
  fs.chmodSync(file('secrets.json'), 0o644);
  failsWith(b.cli(['doctor']), 'the secrets file cannot be read: .*can be read by others', `chmod 600 ${esc(file('secrets.json'))}`);
});

test('an account with no password stored: daywatch setup <account>', () => {
  clean();
  setSecrets({});
  failsWith(b.cli(['doctor']), '\\[work\\] no password in the secrets file', 'daywatch setup work');
});

test('an account reading its password from a variable not set here: said, with where to set it', () => {
  clean();
  config((c) => { c.accounts.work.credentials = { source: 'env', env: 'DW_TEST_NEVER_SET' }; });
  failsWith(b.cli(['doctor']), '\\[work\\] the environment variable DW_TEST_NEVER_SET is not set here', 'set it where daywatch runs');
});

test('an account reading its password from 1Password with no op found: install the CLI (nothing read, no network)', () => {
  clean();
  config((c) => { c.accounts.work.credentials = { source: '1password', password: 'op://abcdefghijklmnopqrstuvwxyz/abcdefghijklmnopqrstuvwxy1/password', label: { item: 'Work mail', vault: 'Private' } }; });
  const r = b.cli(['doctor'], { extraEnv: { DAYWATCH_OP_BIN: path.join(b.home, 'no-op-here') } });
  failsWith(r, '\\[work\\] its password is in 1Password "Work mail", and the 1Password CLI \\(op\\) is not found', 'install the 1Password CLI');
  assert.match(r.stdout, /✓ \[work\] 1Password "Work mail": a secret reference {2}not read here/);
});

test('a Google calendar with no sign-in app, and not signed in: daywatch app google, daywatch google-login', () => {
  clean();
  config((c) => { c.accounts.cal = { provider: 'google', email: 'me@example.invalid' }; });
  const r = b.cli(['doctor']);
  failsWith(r, '\\[cal\\] a Google calendar, and no Google sign-in app is set up', 'daywatch app google --client-id');
  assert.match(r.stdout, / ✗ \[cal\] Google: not signed in\n {3}fix: daywatch google-login cal/);
});

test('a Microsoft mailbox with its app set up and no tokens: daywatch microsoft-login', () => {
  clean();
  config((c) => { c.microsoft = { clientId: '11111111-2222-3333-4444-555555555555' }; c.accounts.ms = { provider: 'imap', email: 'me@outlook.example.invalid', imap: { host: 'outlook.office365.com' }, credentials: { source: 'microsoft' } }; });
  const r = b.cli(['doctor']);
  assert.match(r.stdout, /✓ \[ms\] a Microsoft sign-in app is set up/);
  failsWith(r, '\\[ms\\] not signed in with Microsoft', 'daywatch microsoft-login');
});

test('rules.yaml that does not parse: fixed by hand', () => {
  clean();
  fs.writeFileSync(file('rules.yaml'), 'rules:\n  - name: a\n   senders: [x\n');
  failsWith(b.cli(['doctor']), 'rules\\.yaml does not parse', 'fix it by hand: daywatch rules edit');
});

test('rules that run something are counted; one that wakes an agent with no claude found: install it, or claudePath', () => {
  clean();
  fs.writeFileSync(file('rules.yaml'), 'rules:\n  - name: a\n    senders: x\n    wake: true\n  - name: b\n    senders: y\n    exec: echo\n  - name: c\n    senders: z\n');
  config((c) => { c.claudePath = path.join(b.home, 'no-claude-here'); });
  const r = b.cli(['doctor']);
  assert.match(r.stdout, /✓ rules parse: 3 enabled, 2 run something \(exec, webhook, wake\)/);
  failsWith(r, 'claude is not found, and 1 rule\\(s\\) wake an agent', 'install Claude Code .*or set "claudePath"');
});

test('the service pointing at another daywatch (a stale path after an upgrade): daywatch service install', () => {
  clean();
  const r0 = b.cli(['service', 'install']);
  assert.equal(r0.status, 0, r0.stderr);
  const text = fs.readFileSync(b.serviceFile, 'utf8');
  const bin = /<string>([^<]*daywatch\.js)<\/string>/.exec(text)[1];
  fs.writeFileSync(b.serviceFile, text.replace(bin, '/old/place/daywatch/bin/daywatch.js'));
  const r = b.cli(['doctor']);
  failsWith(r, 'the service is not this daywatch: it runs /old/place/daywatch/bin/daywatch\\.js \\(no longer there\\), not this daywatch', 'daywatch service install');
  assert.match(r.stdout, /✓ the service runs \(pid \d+\) and its watcher answers/);
  assert.match(b.cli(['status']).stdout, /Service: +● com\.daywatch\.watch running \(pid \d+\) — not this daywatch: .* — daywatch service install/);
  // restart refuses it, and says what sets it up again
  const rs = b.cli(['service', 'restart']);
  assert.equal(rs.status, 1);
  assert.match(rs.stderr, /the service is not set up as this daywatch: it runs \/old\/place.*daywatch service install sets it up again/);
  assert.equal(b.cli(['service', 'install']).status, 0);
  assert.equal(b.cli(['doctor']).status, 0);
  b.cli(['service', 'remove']);
});

test('an account reading its password from a variable, with the service set up: the service is not given it', () => {
  clean();
  config((c) => { c.accounts.work.credentials = { source: 'env', env: 'DW_TEST_SET_HERE' }; });
  assert.equal(b.cli(['service', 'install']).status, 0);
  const r = b.cli(['doctor'], { extraEnv: { DW_TEST_SET_HERE: 'x' } });
  failsWith(r, '\\[work\\] its password comes from the environment variable DW_TEST_SET_HERE, which the service is not given', 'keep it in the secrets file .* or 1Password instead \\(daywatch setup work\\)');
  b.cli(['service', 'remove']);
});

test('the log folder readable by others: chmod 700', () => {
  clean();
  fs.mkdirSync(file('logs'), { mode: 0o755 });
  fs.chmodSync(file('logs'), 0o755);
  failsWith(b.cli(['doctor']), 'the log folder can be read by others \\(mode 755\\)', `chmod 700 ${esc(file('logs'))}`);
});

test('a cache that cannot be read (its key missing): rm cache.db, the watcher makes it again', () => {
  clean();
  fs.writeFileSync(file('cache.db'), 'not a database');
  failsWith(b.cli(['doctor']), 'cache\\.db is there and its key is missing', `rm ${esc(file('cache.db'))} \\(daywatch watch makes it again\\)`);
});

test('the notification and sound programs not found: said, with how to get them', () => {
  clean();
  const bare = path.join(b.home, 'bare-bin');
  fs.mkdirSync(bare, { recursive: true });
  const r = b.cli(['doctor'], { extraEnv: { PATH: bare } });
  if (process.platform === 'darwin') {
    failsWith(r, 'osascript is not on the PATH: no notifications', 'it is part of macOS \\(/usr/bin/osascript\\)');
    assert.match(r.stdout, / ✗ afplay is not on the PATH: no sounds/);
  } else {
    failsWith(r, 'notify-send is not on the PATH: no notifications', 'install it');
  }
});

test('doctor takes no argument; --help runs nothing', () => {
  assert.match(b.cli(['doctor', 'now']).stderr, /usage: daywatch doctor \[--connect\]/);
  const h = b.cli(['doctor', '--help']);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /^daywatch doctor \[--connect\]\n/);
});

test('a Keychain read that waits on a prompt nobody answers: given up after a few seconds, the child ended, said as needing attention with what to do', async () => {
  clean();
  const secLog = path.join(b.home, 'security-calls.log');
  fs.rmSync(secLog, { force: true });
  const t0 = Date.now();
  // (DAYWATCH_SECRETS=keychain: the stand-in security of test/support/keychain/, first on a PATH that holds no real one)
  const r = b.cli(['doctor'], { timeout: 45_000, extraEnv: { DAYWATCH_SECRETS: 'keychain', DW_SECURITY_LOG: secLog, DW_SECURITY_MODE: 'hang', PATH: `${KEYCHAIN}${path.delimiter}${b.env.PATH}` } });
  assert.notEqual(r.status, null, 'doctor did not finish: it waited on the Keychain');
  const { CREDENTIAL_CHECK_MS } = await import('../src/config.js');
  assert.equal(CREDENTIAL_CHECK_MS, 5000);
  assert.ok(Date.now() - t0 < CREDENTIAL_CHECK_MS * 4, `${Date.now() - t0} ms`);
  failsWith(r, '\\[work\\] its password could not be read from the Keychain in time \\(no answer within 5 s: it may be waiting for you to allow access\\)', 'run daywatch doctor at a terminal and allow access when macOS asks');
  assert.doesNotMatch(r.stdout, /✓ \[work\] password/, 'never counted as fine');
  const calls = fs.readFileSync(secLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const reads = calls.filter((c) => c.args[0] === 'find-generic-password');
  assert.ok(reads.length >= 1, JSON.stringify(calls));
  for (const c of reads) assert.equal(alive(c.pid), false, `security (pid ${c.pid}) was ended`);
});

test('settings text is cleaned where doctor, status and service status print it: an account name with escape sequences, a home with one in a service file', () => {
  clean();
  const evil = 'w\x1b]0;pwned\x07ork\x1b[31m\u202e';
  config((c) => { c.accounts[evil] = { ...imap, credentials: { source: 'keychain' } }; });
  const d = b.cli(['doctor']);
  assert.equal(d.status, 1, d.stdout + d.stderr);
  assert.match(d.stdout, / ✗ \[work\] no password in the secrets file \(.*\)\n {3}fix: daywatch setup work /, 'the name, its escapes removed, in the line and in its fix');
  assert.doesNotMatch(d.stdout, /[\x1b\x07\u202e]/);
  const st = b.cli(['status']);
  assert.equal(st.status, 0, st.stderr);
  assert.doesNotMatch(st.stdout, /[\x1b\x07\u202e]/);
  assert.match(st.stdout, /Account: .* work imap/);
  const j = b.cli(['status', '--json']);
  assert.doesNotMatch(j.stdout, /[\x1b\x07\u202e]/, 'escaped in JSON');
  assert.ok(JSON.parse(j.stdout).accounts.some((a) => a.name === evil), 'the data itself unchanged');
  // a service file (written by hand) whose home holds an escape sequence: service status, status and doctor clean it
  fs.mkdirSync(path.dirname(b.serviceFile), { recursive: true });
  fs.writeFileSync(b.serviceFile, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>Label</key><string>com.daywatch.watch</string>\n  <key>ProgramArguments</key>\n  <array>\n    <string>/n</string>\n    <string>/b</string>\n  </array>\n  <key>EnvironmentVariables</key>\n  <dict>\n    <key>DAYWATCH_HOME</key><string>/other/\x1b]0;pwned\x07home</string>\n  </dict>\n</dict>\n</plist>\n`);
  for (const args of [['service', 'status'], ['status'], ['doctor']]) {
    const out = b.cli(args).stdout;
    assert.match(out, /\/other\/home/, args.join(' '));
    assert.doesNotMatch(out, /[\x1b\x07]/, args.join(' '));
  }
  assert.doesNotMatch(b.cli(['service', 'status', '--json']).stdout, /[\x1b\x07]/);
  fs.rmSync(b.serviceFile);
});
