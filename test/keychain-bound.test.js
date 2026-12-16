// Every Keychain read is bounded (src/config.js keychainBoundMs): with no terminal (an agent's command, the service,
// the MCP server) a few seconds, then a clear error saying access must be allowed once from a terminal; at a terminal a
// minute, for the person to answer macOS's question. The stand-in `security` of test/support/keychain/ waits for
// ever on a read, as the real one does on a prompt nobody answers: nothing here reaches a Keychain. daywatch runs here
// with its real mail client (the password is read before anything connects) and no network (test/support/no-network.mjs
// notes and refuses any connection): none is tried.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bench, BIN } from './support/harness.mjs';
import { KEYCHAIN, alive } from './support/service-bench.mjs';

const b = bench('dw-kcb-');
test.after(() => b.done());
b.accounts({ work: { provider: 'imap', email: 'me@work.example.invalid', imap: { host: 'imap.example.invalid' }, smtp: { host: 'smtp.example.invalid' }, credentials: { source: 'keychain' } } });
const secLog = path.join(b.home, 'security-calls.log');
const netLog = path.join(b.home, 'net.log');
const NO_NET = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'support', 'no-network.mjs')).href;
const argv = (args) => ['--import', NO_NET, BIN, ...args];
const keychainEnv = { DAYWATCH_SECRETS: 'keychain', DW_SECURITY_LOG: secLog, DW_SECURITY_MODE: 'hang', DW_NET_LOG: netLog, PATH: `${KEYCHAIN}${path.delimiter}${b.env.PATH}` };
const noConnection = () => assert.equal(fs.existsSync(netLog) ? fs.readFileSync(netLog, 'utf8') : '', '', 'no connection tried');
const reads = () => (fs.existsSync(secLog) ? fs.readFileSync(secLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((c) => c.args[0] === 'find-generic-password');

/** daywatch with these arguments and no terminal, killed after `ms` (a regression waits for ever): { status, signal, out, ms }. */
function run(args, ms = 30_000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, argv(args), { env: { ...b.env, ...keychainEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin.end();
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => p.kill('SIGKILL'), ms);
    p.on('exit', (status, signal) => { clearTimeout(timer); resolve({ status, signal, out, ms: Date.now() - t0 }); });
  });
}

test('a mail command with no terminal: the Keychain read given up after a few seconds, the child ended, and what to do said', async () => {
  fs.rmSync(secLog, { force: true });
  const r = await run(['read', 'work:1']);
  assert.notEqual(r.signal, 'SIGKILL', `it waited on the Keychain:\n${r.out}`);
  assert.equal(r.status, 1, r.out);
  assert.ok(r.ms < 20_000, `${r.ms} ms`);
  assert.match(r.out, /the Keychain did not answer within 5 s, and there is no terminal here to answer its question: access must be allowed once from a terminal/);
  assert.ok(reads().length >= 1, 'the Keychain was asked');
  for (const c of reads()) assert.equal(alive(c.pid), false, `security (pid ${c.pid}) was ended`);
  noConnection();
});

test('the bound: a few seconds with no terminal, a minute at one; doctor and status keep theirs', async () => {
  const cfg = await import('../src/config.js');
  assert.equal(cfg.CREDENTIAL_CHECK_MS, 5_000);
  assert.equal(cfg.KEYCHAIN_PROMPT_MS, 60_000);
  const set = (stream, v) => Object.defineProperty(stream, 'isTTY', { value: v, configurable: true });
  const was = [process.stdin.isTTY, process.stderr.isTTY];
  try {
    set(process.stdin, false); set(process.stderr, false);
    assert.equal(cfg.keychainBoundMs(), cfg.CREDENTIAL_CHECK_MS);
    assert.match(cfg.keychainTimeoutError().message, /no terminal here to answer its question: access must be allowed once from a terminal/);
    set(process.stdin, true);
    assert.equal(cfg.keychainBoundMs(), cfg.KEYCHAIN_PROMPT_MS);
    assert.match(cfg.keychainTimeoutError().message, /within 60 s \(it may be waiting for you to allow access\)/);
    cfg.boundKeychainReads(cfg.CREDENTIAL_CHECK_MS);
    assert.equal(cfg.keychainBoundMs(), cfg.CREDENTIAL_CHECK_MS, 'a check keeps its few seconds at a terminal too');
  } finally { set(process.stdin, was[0]); set(process.stderr, was[1]); }
});

test('the MCP server with no terminal: a tool that needs a password answers with the error in a few seconds, never waits', async () => {
  fs.rmSync(secLog, { force: true });
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: argv(['mcp']), env: { ...b.env, ...keychainEnv }, stderr: 'ignore' }));
  try {
    const t0 = Date.now();
    const r = await client.callTool({ name: 'read_message', arguments: { id: 'work:1' } }, undefined, { timeout: 30_000 });
    assert.ok(Date.now() - t0 < 20_000, `${Date.now() - t0} ms`);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /no terminal here to answer its question: access must be allowed once from a terminal/);
  } finally { await client.close(); }
  assert.ok(reads().length >= 1, 'the Keychain was asked');
  for (const c of reads()) assert.equal(alive(c.pid), false, `security (pid ${c.pid}) was ended`);
  noConnection();
});
