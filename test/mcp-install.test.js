// How the MCP server is set up, run as daywatch is run on a throwaway home: mcp.json (written by `daywatch watch` and
// by `daywatch install-mcp`, the person's alone, naming this daywatch, written again when it names another), a rule's
// woken agent started with it (the stand-in `claude` of test/support/bin/ notes its arguments, the settings file it was
// given and its environment), `install-mcp` with that stand-in (the exact arguments; a fresh install, one already
// registered, one registered that daywatch does not recognise and --replace, an add failing for another reason, a
// second add failing) and with no `claude` at all, and `mcp
// allow-send`. No real `claude` is ever run: the PATH of each run here holds the stand-in's folder at most.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { bench, BIN } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STAND_IN_DIR = path.join(here, 'support', 'bin');
const b = bench('dw-mcpi-');
test.after(() => b.done());

const MCP = path.join(b.dir, 'mcp.json');
const configPath = path.join(b.dir, 'config.json');
const claudeLog = path.join(b.home, 'claude.log');
const agentLog = path.join(b.home, 'agent.log');
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// a PATH with no `claude` on it (nor the folder of the real one): only `node` (the stand-in is a node script), as a link
const NODE_BIN = path.join(b.home, 'node-bin');
fs.mkdirSync(NODE_BIN);
fs.symlinkSync(process.execPath, path.join(NODE_BIN, 'node'));
const noClaude = { PATH: NODE_BIN };
const withStandIn = { PATH: `${STAND_IN_DIR}${path.delimiter}${NODE_BIN}`, DW_CLAUDE_LOG: claudeLog };
const binReal = fs.realpathSync(BIN);
// the woken agent's: `daywatch mcp` alone (the restricted set), never --full
const expected = () => ({ mcpServers: { daywatch: { command: process.execPath, args: [binReal, 'mcp'], env: { DAYWATCH_HOME: b.dir, DAYWATCH_SECRETS: 'file' } } } });
const claudeState = path.join(b.home, 'claude-state.json');
const withState = { ...withStandIn, DW_CLAUDE_STATE: claudeState };
const registered = () => { try { return JSON.parse(fs.readFileSync(claudeState, 'utf8')); } catch { return {}; } };
const setRegistered = (state) => { fs.writeFileSync(claudeState, JSON.stringify(state)); fs.rmSync(`${claudeState}.adds`, { force: true }); fs.rmSync(claudeLog, { force: true }); };
const ADD = () => ['mcp', 'add', '--scope', 'user', 'daywatch', '-e', `DAYWATCH_HOME=${b.dir}`, '-e', 'DAYWATCH_SECRETS=file', '--', process.execPath, binReal, 'mcp', '--full'];
const OLD = { scope: 'user', command: '/old/node', args: ['/old/daywatch.js', 'mcp'], env: { DAYWATCH_HOME: '/old/home' } };

const imap = { provider: 'imap', email: 'me@work.example.invalid', imap: { host: 'imap.example.invalid' } };
const T0 = Date.now();
const msg = (n, extra = {}) => ({ id: `work:${n}`, received: new Date(T0 - n * 60e3).toISOString(), fromName: `Sender ${n}`, fromEmail: `s${n}@example.invalid`, subject: `Subject ${n}`, isRead: false, to: [], cc: [], body: `body ${n}`, messageId: `<${n}@example.invalid>`, ...extra });

test('install-mcp: no claude found (not configured, not in ~/.local/bin, not on the PATH): a clear error, nothing written', () => {
  const r = b.cli(['install-mcp'], { extraEnv: noClaude });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the Claude Code command line \(claude\) was not found .*install it first, then run daywatch install-mcp again\. Nothing was changed/);
  assert.equal(fs.existsSync(MCP), false);
  assert.deepEqual(lines(claudeLog), []);
});

test('install-mcp, a fresh install: added at once (nothing removed), the full server (mcp --full) for the user with this home; mcp.json written without --full; how to undo said', () => {
  // an account reading its password from the environment: claude is not given it (childEnv)
  fs.mkdirSync(b.dir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ accounts: { work: { ...imap, credentials: { source: 'env', env: 'WAKE_TEST_PASSWORD' } } } }));
  setRegistered({});
  const r = b.cli(['install-mcp'], { extraEnv: { ...withState, WAKE_TEST_PASSWORD: 'hunter2' } });
  assert.equal(r.status, 0, r.stderr);
  const calls = lines(claudeLog);
  assert.ok(calls.length && calls.every((c) => c.password === null), 'no password of an account reached claude');
  assert.deepEqual(calls.map((c) => c.args), [ADD()]);
  assert.deepEqual(registered().daywatch, { scope: 'user', command: process.execPath, args: [binReal, 'mcp', '--full'], env: { DAYWATCH_HOME: b.dir, DAYWATCH_SECRETS: 'file' } });
  assert.match(r.stdout, /Added stdio MCP server daywatch/);
  assert.match(r.stdout, /registered the MCP server "daywatch" with Claude Code for all your projects/);
  assert.match(r.stdout, /To undo: claude mcp remove --scope user daywatch/);
  assert.match(r.stdout, /daywatch mcp allow-send on/);
  // the woken agent's settings: never --full
  assert.deepEqual(JSON.parse(fs.readFileSync(MCP, 'utf8')), expected());
  assert.ok(!fs.readFileSync(MCP, 'utf8').includes('--full'));
  assert.equal(fs.statSync(MCP).mode & 0o777, 0o600);
});

test('install-mcp, already registered: the add says so, then the earlier one is read, removed, and the new one added', () => {
  setRegistered({ daywatch: OLD });
  const r = b.cli(['install-mcp'], { extraEnv: withState });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(claudeLog).map((c) => c.args), [ADD(), ['mcp', 'get', 'daywatch'], ['mcp', 'remove', '--scope', 'user', 'daywatch'], ADD()]);
  assert.deepEqual(registered().daywatch.args, [binReal, 'mcp', '--full']);
  assert.doesNotMatch(r.stderr, /already exists/, 'the expected refusal is not shown as an error');
});

test('install-mcp, the add failing for another reason: said, nothing removed, the earlier registration kept', () => {
  setRegistered({ daywatch: OLD });
  const r = b.cli(['install-mcp'], { extraEnv: { ...withState, DW_CLAUDE_FAIL_ADDS: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /something else went wrong \(stand-in\)/);
  assert.match(r.stderr, /claude mcp add did not succeed \(exit status 1\): nothing was registered, and nothing was removed/);
  assert.deepEqual(lines(claudeLog).map((c) => c.args), [ADD()]);
  assert.deepEqual(registered(), { daywatch: OLD });
  // the plain stand-in failing (no registrations kept): the same
  fs.rmSync(claudeLog, { force: true });
  const f = b.cli(['install-mcp'], { extraEnv: { ...withStandIn, DW_CLAUDE_EXIT: '2' } });
  assert.equal(f.status, 1);
  assert.match(f.stderr, /claude mcp add did not succeed \(exit status 2\): nothing was registered, and nothing was removed/);
  assert.deepEqual(lines(claudeLog).map((c) => c.args[1]), ['add']);
});

test('install-mcp, the second add failing: the person told the earlier registration was removed, and given the exact command that restores it', () => {
  setRegistered({ daywatch: OLD });
  const r = b.cli(['install-mcp'], { extraEnv: { ...withState, DW_CLAUDE_FAIL_ADDS: '2' } });
  assert.equal(r.status, 1);
  assert.deepEqual(lines(claudeLog).map((c) => c.args), [ADD(), ['mcp', 'get', 'daywatch'], ['mcp', 'remove', '--scope', 'user', 'daywatch'], ADD()]);
  assert.deepEqual(registered(), {});
  assert.match(r.stderr, /after the earlier "daywatch" registration was removed: there is none now\. To put the earlier one back, run:/);
  const restore = r.stderr.split('\n').find((l) => l.startsWith('  ') && l.includes(' mcp add '));
  assert.equal(restore, `  ${path.join(STAND_IN_DIR, 'claude')} mcp add --scope user daywatch -e DAYWATCH_HOME=/old/home -- /old/node /old/daywatch.js mcp`);
  // and that command does put it back
  const [cmd, ...argv] = restore.trim().split(' ');
  assert.equal(spawnSync(process.execPath, [cmd, ...argv], { env: { ...process.env, ...withState } }).status, 0);
  assert.deepEqual(registered(), { daywatch: OLD });
});

test('install-mcp, a "daywatch" registered that daywatch does not recognise: left alone, how to look at it and how to replace it said; --replace replaces it', () => {
  const claudeBin = path.join(STAND_IN_DIR, 'claude');
  // another scope, another program's arguments, arguments whose split cannot be known
  for (const other of [{ ...OLD, scope: 'local' }, { ...OLD, args: ['/old/other.js', 'mcp'] }, { ...OLD, args: ['--serve', 'a b'] }]) {
    setRegistered({ daywatch: other });
    const r = b.cli(['install-mcp'], { extraEnv: withState });
    assert.equal(r.status, 1, JSON.stringify(other));
    assert.match(r.stderr, /a server named "daywatch" is already registered with Claude Code, with a configuration daywatch does not recognise: nothing was changed/);
    assert.ok(r.stderr.includes(`Look at it with:\n  ${claudeBin} mcp get daywatch\n`), r.stderr);
    assert.match(r.stderr, /To replace it with this daywatch's \(it is removed, and cannot be put back from here\), run:\n {2}daywatch install-mcp --replace/);
    assert.deepEqual(lines(claudeLog).map((c) => c.args), [ADD(), ['mcp', 'get', 'daywatch']], 'read, never removed');
    assert.deepEqual(registered(), { daywatch: other }, 'kept as it was');
  }

  // --replace: what claude showed of it said, then removed and the new one added
  const other = { ...OLD, args: ['/old/other.js', 'mcp'] };
  setRegistered({ daywatch: other });
  let r = b.cli(['install-mcp', '--replace'], { extraEnv: withState });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /the "daywatch" registration replaced \(--replace\), as claude mcp get showed it:\n {4}daywatch:\n.* {4} {2}Args: \/old\/other\.js mcp\n/s);
  assert.deepEqual(lines(claudeLog).map((c) => c.args), [ADD(), ['mcp', 'get', 'daywatch'], ['mcp', 'remove', '--scope', 'user', 'daywatch'], ADD()]);
  assert.deepEqual(registered().daywatch.args, [binReal, 'mcp', '--full']);

  // --replace, and the second add failing: no restore command is made up; the new one's is given, and said to be so
  setRegistered({ daywatch: other });
  r = b.cli(['install-mcp', '--replace'], { extraEnv: { ...withState, DW_CLAUDE_FAIL_ADDS: '2' } });
  assert.equal(r.status, 1);
  assert.deepEqual(registered(), {});
  assert.match(r.stderr, /there is none now\. The earlier one \(replaced with --replace\) cannot be put back from here: what claude mcp get showed of it is above\. To register this one, run:/);
  assert.ok(r.stderr.includes(`  ${claudeBin} ${ADD().join(' ')}`), r.stderr);

  // a daywatch registration it reads back needs no --replace; --replace changes nothing for it
  setRegistered({ daywatch: OLD });
  r = b.cli(['install-mcp', '--replace'], { extraEnv: withState });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /--replace/);
  assert.deepEqual(registered().daywatch.args, [binReal, 'mcp', '--full']);
});

test('install-mcp, the second add failing, the earlier registration with a space in its path: restored exactly, quoted', () => {
  const spaced = { ...OLD, command: '/old dir/node', args: ['/old dir/daywatch.js', 'mcp', '--full'], env: { DAYWATCH_HOME: '/old dir/home' } };
  setRegistered({ daywatch: spaced });
  const r = b.cli(['install-mcp'], { extraEnv: { ...withState, DW_CLAUDE_FAIL_ADDS: '2' } });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(`  ${path.join(STAND_IN_DIR, 'claude')} mcp add --scope user daywatch -e 'DAYWATCH_HOME=/old dir/home' -- '/old dir/node' '/old dir/daywatch.js' mcp --full`), r.stderr);
  // and run as a shell reads it, it puts that very registration back
  const restore = r.stderr.split('\n').find((l) => l.startsWith('  ') && l.includes(' mcp add '));
  assert.equal(spawnSync('/bin/sh', ['-c', restore], { env: { ...process.env, ...withState } }).status, 0);
  assert.deepEqual(registered(), { daywatch: spaced });
});

test('install-mcp --help runs nothing; it takes no argument', () => {
  fs.rmSync(claudeLog, { force: true });
  const h = b.cli(['install-mcp', '--help'], { extraEnv: withStandIn });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /^daywatch install-mcp \[--replace\]\n/);
  assert.match(h.stdout, /undo: claude mcp remove --scope user daywatch/);
  assert.equal(b.cli(['install-mcp', 'now'], { extraEnv: withStandIn }).status, 1);
  assert.deepEqual(lines(claudeLog), []);
});

test('watch writes mcp.json when it is missing or stale, owner-only; and a wake rule starts the agent with the same settings, inline: the strict settings, the restricted server', { timeout: 90_000 }, async () => {
  // stale: another daywatch, world-readable
  fs.writeFileSync(MCP, JSON.stringify({ mcpServers: { daywatch: { command: '/old/node', args: ['/old/daywatch.js', 'mcp'] } } }), { mode: 0o644 });
  fs.chmodSync(MCP, 0o644);
  fs.writeFileSync(configPath, JSON.stringify({ accounts: { work: { ...imap, credentials: { source: 'env', env: 'DW_TEST_NEVER_SET' } } }, claudePath: path.join(STAND_IN_DIR, 'claude') }));
  fs.writeFileSync(path.join(b.dir, 'rules.yaml'), 'rules:\n  - name: Boss\n    senders: boss@example.invalid\n    sound: false\n    notify: false\n    wake: {}\n');
  b.fixture({ messages: { work: [msg(2)] } });
  const w = b.start(['watch'], { extraEnv: { DW_AGENT_LOG: agentLog } });
  try {
    await w.until((o) => o.includes('[work] baseline set'));
    assert.match(w.out(), /MCP settings for woken agents written: .*mcp\.json/);
    assert.deepEqual(JSON.parse(fs.readFileSync(MCP, 'utf8')), expected());
    assert.equal(fs.statSync(MCP).mode & 0o777, 0o600);
    // new mail from the boss: at the next check (every 15 s at the least), the agent
    b.fixture({ messages: { work: [msg(1, { fromName: 'The Boss', fromEmail: 'boss@example.invalid', subject: 'Pay now' }), msg(2)] } });
    await w.until((o) => o.includes('agent digest →'), 60_000);
  } finally { await w.stop(); }
  const [agent] = lines(agentLog);
  const at = (flag) => agent.args.indexOf(flag);
  assert.deepEqual(JSON.parse(agent.args[at('--mcp-config') + 1]), expected(), 'the settings inline, not mcp.json\'s name');
  assert.equal(agent.mcpInline, true);
  assert.ok(at('--strict-mcp-config') > 0);
  assert.deepEqual(agent.mcpConfig, expected(), 'the settings it was given: this daywatch, this home, `mcp` alone (the restricted set)');
  assert.equal(agent.woken, null, 'no environment variable chooses the mode any more');
  const denied = agent.args[at('--disallowedTools') + 1].split(',');
  for (const t of ['send_draft', 'save_attachments', 'add_attachment']) assert.ok(denied.includes(`mcp__daywatch__${t}`), t);

  // up to date: not written again (its time unchanged)
  const mtime = fs.statSync(MCP).mtimeMs;
  b.fixture({ messages: { work: [] } });
  const again = b.start(['watch'], { extraEnv: { DW_AGENT_LOG: agentLog } });
  try { await again.until((o) => o.includes('event socket at')); await new Promise((r) => setTimeout(r, 300)); } finally { await again.stop(); }
  assert.doesNotMatch(again.out(), /MCP settings for woken agents written/);
  assert.equal(fs.statSync(MCP).mtimeMs, mtime);
});

test('mcp allow-send: status, off, and on only at a terminal with a yes; config.json kept as it was otherwise', () => {
  const cfg = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
  let r = b.cli(['mcp', 'allow-send', 'status']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^sending off: agents write drafts only/);
  assert.deepEqual(JSON.parse(b.cli(['mcp', 'allow-send', '--json']).stdout), { allowSend: false, file: configPath });
  // no terminal: refused, nothing written
  r = b.cli(['mcp', 'allow-send', 'on']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /turning sending on is confirmed at a terminal \(there is none here\)/);
  assert.equal(cfg().mcp, undefined);
  // at a terminal: "n" keeps it off; "y" turns it on, saying what that permits
  r = b.cli(['mcp', 'allow-send', 'on'], { tty: true, input: 'n\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /may then send mail, and send invitations, meeting updates and cancellations, and answers to invitations/);
  assert.match(r.stdout, /nothing was changed: sending stays off/);
  assert.equal(cfg().mcp, undefined);
  r = b.cli(['mcp', 'allow-send', 'on'], { tty: true, input: 'y\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /✓ sending on/);
  assert.deepEqual(cfg().mcp, { allowSend: true });
  assert.equal(cfg().claudePath, path.join(STAND_IN_DIR, 'claude'), 'the rest kept');
  assert.match(b.cli(['mcp', 'allow-send']).stdout, /^sending on/);
  r = b.cli(['mcp', 'allow-send', 'off']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(cfg().mcp, { allowSend: false });
  // usage, and the server refusing a terminal
  for (const argv of [['mcp', 'allow-send', 'maybe'], ['mcp', 'bogus'], ['mcp', 'allow-send', 'on', 'now']]) assert.equal(b.cli(argv).status, 1, argv.join(' '));
  r = b.cli(['mcp'], { tty: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /daywatch mcp is an MCP server, spoken to on stdin and stdout by an agent, not at a terminal/);
  const h = b.cli(['mcp', 'allow-send', 'on', '--help'], { tty: true, input: 'y\n' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /^daywatch mcp /);
  assert.deepEqual(cfg().mcp, { allowSend: false }, '--help ran nothing');
});
