// `daywatch status` (src/commands/status.js): which daywatch, the home, the watcher (asked of its socket) and how it
// runs, each account's last check, push and paused sign-in, the rules, quiet hours, sending; --json; no secret in it,
// no network (test/support/no-network.mjs notes any connection that is not to a socket file), nothing started or
// written. A throwaway home, the stand-in client, service managers stood in for (test/support/service-bench.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { serviceBench } from './support/service-bench.mjs';
import { BIN } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NO_NET = pathToFileURL(path.join(here, 'support', 'no-network.mjs')).href;
const b = serviceBench('dw-status-', 'launchd');
test.after(() => b.done());

const SECRET = 'pw-DO-NOT-PRINT-7f3a';
const imap = (who) => ({ provider: 'imap', email: `me@${who}.example.invalid`, imap: { host: `imap.${who}.example.invalid` }, smtp: { host: `smtp.${who}.example.invalid` }, credentials: { source: 'keychain' } });
const writeState = (s) => fs.writeFileSync(path.join(b.dir, 'state.json'), JSON.stringify(s));
const secrets = () => fs.writeFileSync(path.join(b.dir, 'secrets.json'), JSON.stringify({ secrets: { 'daywatch\u0000work': SECRET, 'daywatch\u0000home': SECRET } }), { mode: 0o600 });
const netLog = path.join(b.home, 'net.log');
/** status run with no network: { status, stdout, stderr, net (what was tried) }. */
function statusNoNet(args = []) {
  fs.rmSync(netLog, { force: true });
  const r = spawnSync(process.execPath, ['--import', NO_NET, BIN, 'status', ...args], { encoding: 'utf8', env: { ...b.env, DW_NET_LOG: netLog }, timeout: 60_000 });
  return { ...r, net: fs.existsSync(netLog) ? fs.readFileSync(netLog, 'utf8') : '' };
}
const line = (out, label) => out.split('\n').find((l) => l.startsWith(label)) || '';

test('the network block notes and refuses a connection to a host (the checks below can fail)', () => {
  fs.rmSync(netLog, { force: true });
  const r = spawnSync(process.execPath, ['--import', NO_NET, '--input-type=module', '-e', "import net from 'node:net'; try { net.connect({ host: '127.0.0.1', port: 9 }); } catch (e) { console.log(e.message); } try { await fetch('https://example.invalid/'); } catch (e) { console.log(e.message); }"], { encoding: 'utf8', env: { ...b.env, DW_NET_LOG: netLog } });
  assert.match(r.stdout, /no network in this test\nno network in this test/);
  assert.match(fs.readFileSync(netLog, 'utf8'), /connect \{"host":"127\.0\.0\.1","port":9\}\nfetch https:\/\/example\.invalid\//);
});

test('a home that is not there: status says so and creates nothing', () => {
  const r = statusNoNet();
  assert.equal(r.status, 0, r.stderr);
  assert.match(line(r.stdout, 'daywatch:'), /^daywatch: +\d+\.\d+\.\d+\S* .*bin\/daywatch\.js \(node v\d+/);
  assert.match(line(r.stdout, 'Accounts:'), /none — daywatch setup/);
  assert.equal(fs.existsSync(b.dir), false, 'nothing made');
  assert.equal(r.net, '');
});

test('the watcher not running: said, with what starts it; each account with its last check; nothing asked of a server', () => {
  b.accounts({ work: imap('work'), home: imap('home') });
  secrets();
  b.fixture({ messages: {} });
  const t = Date.now() - 42_000;
  writeState({ lastPollAt: t, accountChecks: { work: t }, streams: { work: { state: 'connected' } } });
  fs.writeFileSync(path.join(b.dir, 'rules.yaml'), 'quietHours:\n  enabled: true\n  start: "00:00"\n  end: "23:59"\nrules:\n  - name: boss\n    senders: boss\n  - name: deploy\n    subjects: deploy\n    exec: echo hi\n  - name: off\n    senders: x\n    enabled: false\n    wake: true\n');
  const r = statusNoNet();
  assert.equal(r.status, 0, r.stderr);
  assert.match(line(r.stdout, 'Home:'), new RegExp(`${b.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  assert.match(line(r.stdout, 'Watcher:'), /○ not running — daywatch service install \(or daywatch watch in a terminal\)/);
  assert.match(line(r.stdout, 'Service:'), /○ not set up — daywatch service install/);
  assert.match(line(r.stdout, 'Last check:'), /4\ds ago/);
  const accounts = r.stdout.split('\n').filter((l) => l.startsWith('Account:'));
  assert.equal(accounts.length, 2);
  assert.match(accounts[0], /work imap imap\.work\.example\.invalid:993, smtp smtp\.work\.example\.invalid {2}checked 4\ds ago · push —/);
  assert.match(accounts[1], /home imap .* {2}checked never · push —/, 'push is said only while a watcher runs');
  assert.match(line(r.stdout, 'Rules:'), /2 enabled of 3, 1 run something \(exec, webhook, wake\)/);
  assert.match(line(r.stdout, 'Quiet hours:'), /now \(00:00–23:59\)/);
  assert.match(line(r.stdout, 'Sending:'), /off: agents write drafts only/);
  assert.match(line(r.stdout, 'MCP:'), /not checked here \(it would run claude\): claude mcp get daywatch/);
  assert.match(line(r.stdout, 'Log:'), /logs\/watch\.log$/);
  assert.equal(r.net, '', 'no connection but to socket files');
  assert.deepEqual(b.calls(), [], 'the stand-in client was asked nothing');
  assert.deepEqual(b.serviceCalls(), [], 'no service set up: no service manager asked');
  assert.equal(fs.existsSync(path.join(b.dir, 'events.sock')), false, 'nothing started');
});

test('the watcher running in a terminal: running, how, its pid, since when; push said', async () => {
  b.accounts({ work: imap('work') });
  const w = b.start(['watch']);
  try {
    await w.until((o) => o.includes('event socket at'));
    // (push states are the watcher's own while it runs: it resets them as it starts, and each stream says its own)
    const r = statusNoNet();
    assert.equal(r.status, 0, r.stderr);
    assert.match(line(r.stdout, 'Watcher:'), new RegExp(`● running in a terminal \\(pid ${w.child.pid}\\), since \\d\\d:\\d\\d \\(\\d+s ago\\)`));
    assert.match(line(r.stdout, 'Account:'), /· push (connected|reconnecting|off)$/, 'said while a watcher runs (not "—")');
    assert.equal(r.net, '');
    const j = JSON.parse(statusNoNet(['--json']).stdout);
    assert.deepEqual([j.watcher.running, j.watcher.how, j.watcher.pid], [true, 'foreground', w.child.pid]);
    assert.ok(Date.parse(j.watcher.since) <= Date.now());
  } finally { await w.stop(); }
});

test('an account whose sign-in is paused: said, until when, and what to do', () => {
  b.accounts({ work: imap('work'), home: imap('home') });
  const since = Date.UTC(2026, 11, 15, 9, 5);
  const retryAt = Date.now() + 3600e3;
  writeState({ auth: { work: { since, failures: 2, retryAt, message: 'LOGIN failed: secret-ish server words' } } });
  const r = statusNoNet();
  assert.equal(r.status, 0, r.stderr);
  const hh = new Date(retryAt);
  const at = `${String(hh.getUTCHours()).padStart(2, '0')}:${String(hh.getUTCMinutes()).padStart(2, '0')}`;
  assert.match(r.stdout, new RegExp(`✖ sign-in rejected since 09:05 \\(2×\\): checks paused until ${at} \\(when the watcher last ran\\) — store the new password: daywatch setup work`));
  assert.equal(r.stdout.match(/sign-in rejected/g).length, 1, 'only the paused account');
  assert.doesNotMatch(r.stdout, /secret-ish/);
  const j = JSON.parse(statusNoNet(['--json']).stdout);
  assert.deepEqual(j.accounts.find((a) => a.name === 'work').signIn, { paused: true, since: new Date(since).toISOString(), failures: 2, retryAt: new Date(retryAt).toISOString() });
  assert.deepEqual(j.accounts.find((a) => a.name === 'home').signIn, { paused: false });
});

test('--json parses, has every part, and no secret in it', () => {
  b.accounts({ work: imap('work') });
  secrets();
  fs.writeFileSync(path.join(b.dir, 'config.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(b.dir, 'config.json'), 'utf8')), mcp: { allowSend: true } }));
  const r = statusNoNet(['--json']);
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(j), ['daywatch', 'home', 'watcher', 'service', 'lastCheck', 'accounts', 'rules', 'quietHours', 'sending', 'mcpRegistration', 'log']);
  assert.equal(j.home, b.dir);
  assert.equal(j.sending, true);
  assert.deepEqual(j.mcpRegistration, { checked: false, see: 'claude mcp get daywatch' });
  assert.equal(j.service.installed, false);
  assert.ok(!r.stdout.includes(SECRET), 'no password');
  assert.equal(r.net, '');
  const t = statusNoNet();
  assert.ok(!t.stdout.includes(SECRET));
  assert.match(line(t.stdout, 'Sending:'), /on: the MCP server's agents may send mail/);
});

test('status takes no argument; settings that do not parse are said, not thrown', () => {
  let r = b.cli(['status', 'now']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage: daywatch status \[--json\]/);
  fs.writeFileSync(path.join(b.dir, 'config.json'), '{ not json');
  r = statusNoNet();
  assert.equal(r.status, 0, r.stderr);
  assert.match(line(r.stdout, 'Settings:'), /✖ .* — daywatch doctor/);
});
