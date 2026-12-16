// mcp.json written whole (src/mcp-config.js writeMcpConfig over src/write-whole.js), on a throwaway home, in this
// process: a link planted at the temporary name a write would once have used (mcp.json.<pid>.tmp) is not followed,
// its target not written nor changed in mode, and the link not moved into place; mcp.json itself a link (or not a
// regular file) is replaced, the link's target untouched, and that is said; the temporary file made exclusively, under a
// random name, owner-only; checkMcpConfig's verdicts.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { useSandboxPath } from './support/harness.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-mcpc-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
process.env.HOME = home;
process.env.DAYWATCH_HOME = path.join(home, 'dwhome');
process.env.DAYWATCH_SECRETS = 'file';
fs.mkdirSync(process.env.DAYWATCH_HOME, { recursive: true, mode: 0o700 });

const { MCP_CONFIG_PATH } = await import('../src/config.js');
const { writeMcpConfig, checkMcpConfig, mcpSettings } = await import('../src/mcp-config.js');
const { writeWhole } = await import('../src/write-whole.js');
test.after(() => { fs.rmSync(home, { recursive: true, force: true }); });

const victim = path.join(home, 'victim.txt');
const VICTIM_TEXT = 'the person\'s own file\n';
const plantVictim = () => { fs.writeFileSync(victim, VICTIM_TEXT); fs.chmodSync(victim, 0o644); };
const good = () => JSON.stringify(mcpSettings(), null, 2) + '\n';

test('a link planted at mcp.json.<pid>.tmp: not followed, its target neither written nor chmodded, the link not renamed into place', () => {
  fs.rmSync(MCP_CONFIG_PATH, { force: true });
  plantVictim();
  const planted = `${MCP_CONFIG_PATH}.${process.pid}.tmp`;
  fs.symlinkSync(victim, planted);
  try {
    assert.equal(writeMcpConfig(), 'written');
    assert.equal(fs.readFileSync(victim, 'utf8'), VICTIM_TEXT, 'the target not written');
    assert.equal(fs.statSync(victim).mode & 0o777, 0o644, 'nor its mode changed');
    const st = fs.lstatSync(MCP_CONFIG_PATH);
    assert.ok(st.isFile() && !st.isSymbolicLink(), 'mcp.json a regular file, not the planted link');
    assert.equal(st.mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(MCP_CONFIG_PATH, 'utf8'), good());
    assert.equal(checkMcpConfig(), null);
  } finally { fs.rmSync(planted, { force: true }); }
});

test('mcp.json itself a link: replaced by a regular file (the target untouched), and said; a link to a good file does not pass either', () => {
  plantVictim();
  fs.rmSync(MCP_CONFIG_PATH, { force: true });
  fs.symlinkSync(victim, MCP_CONFIG_PATH);
  const logs = [];
  assert.equal(writeMcpConfig({ log: (l) => logs.push(l) }), 'written');
  assert.equal(fs.readFileSync(victim, 'utf8'), VICTIM_TEXT);
  assert.ok(fs.lstatSync(MCP_CONFIG_PATH).isFile());
  assert.deepEqual(logs, [`${MCP_CONFIG_PATH} was a symbolic link: replaced by the MCP settings file`]);
  // a link to a good file is not good enough either
  fs.writeFileSync(victim, good(), { mode: 0o600 });
  fs.chmodSync(victim, 0o600);
  fs.rmSync(MCP_CONFIG_PATH);
  fs.symlinkSync(victim, MCP_CONFIG_PATH);
  assert.match(checkMcpConfig(), /is not a regular file/);
  assert.equal(writeMcpConfig(), 'written');
  assert.ok(fs.lstatSync(MCP_CONFIG_PATH).isFile());
});

test('no temporary file left behind; it is made with a random name, exclusively: one already at a name is never written through', () => {
  const dir = path.dirname(MCP_CONFIG_PATH);
  const leftovers = () => fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  fs.rmSync(MCP_CONFIG_PATH, { force: true });
  writeMcpConfig();
  assert.deepEqual(leftovers(), []);
  // two writes in a row use two names (random), each gone after
  const target = path.join(home, 'whole.txt');
  const seen = new Set();
  const openSync = fs.openSync;
  fs.openSync = (p, flags, mode) => { seen.add([path.basename(String(p)), flags, mode].join(' ')); return openSync(p, flags, mode); };
  try { writeWhole(target, 'a'); writeWhole(target, 'b'); } finally { fs.openSync = openSync; }
  assert.equal(seen.size, 2);
  for (const s of seen) assert.match(s, /^\.whole\.txt\.[0-9a-f]{24}\.tmp wx 384$/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'b');
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
});

test('checkMcpConfig: what passes and what does not', () => {
  fs.rmSync(MCP_CONFIG_PATH, { force: true });
  assert.match(checkMcpConfig(), /there is no MCP settings file/);
  writeMcpConfig();
  assert.equal(checkMcpConfig(), null);
  assert.equal(writeMcpConfig(), 'unchanged');
  fs.chmodSync(MCP_CONFIG_PATH, 0o640);
  assert.match(checkMcpConfig(), /readable or writable by others/);
  writeMcpConfig();
  const s = mcpSettings();
  for (const [what, value] of [
    ['--full', { mcpServers: { daywatch: { ...s.mcpServers.daywatch, args: [...s.mcpServers.daywatch.args, '--full'] } } }],
    ['two servers', { mcpServers: { ...s.mcpServers, other: s.mcpServers.daywatch } }],
    ['another home', { mcpServers: { daywatch: { ...s.mcpServers.daywatch, env: { DAYWATCH_HOME: '/elsewhere' } } } }],
    ['an extra key', { ...s, extra: true }]
  ]) {
    fs.writeFileSync(MCP_CONFIG_PATH, JSON.stringify(value));
    assert.match(checkMcpConfig(), /does not name this daywatch's server alone/, what);
  }
  writeMcpConfig();
  assert.equal(checkMcpConfig(), null);
});
