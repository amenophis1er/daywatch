// The command line (bin/daywatch.js): the commands it offers, an unknown one refused, the version. A
// throwaway HOME and DAYWATCH_HOME, the file-based secrets store.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { useSandboxPath } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-cli-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
const dir = path.join(home, 'dwhome');
const env = { ...process.env, HOME: home, DAYWATCH_HOME: dir, DAYWATCH_SECRETS: 'file', NO_COLOR: '1' };
const cli = (args, opts = {}) => spawnSync(process.execPath, [path.join(here, '..', 'bin', 'daywatch.js'), ...args], { encoding: 'utf8', env, timeout: 60_000, ...opts });

/** Every command (mail and calendar, the interactive inbox, the watcher and its service, rules and events, the MCP server, accounts and sign-ins, status and doctor), in the order help lists them. */
const COMMANDS = ['list', 'search', 'read', 'thread', 'awaiting', 'attachments', 'compose', 'reply', 'calendar', 'ui', 'watch', 'service', 'logs', 'rules', 'events', 'mcp', 'install-mcp', 'setup', 'accounts', 'test', 'status', 'doctor', 'op-token', 'app', 'google-login', 'microsoft-login', 'version', 'help'];
/** The commands a help text lists: the word after "daywatch" at the start of each line of the list. */
const listed = (text) => [...text.matchAll(/^ {2}daywatch ([a-z][\w-]*)/gm)].map((m) => m[1]);

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('--help and help list exactly these commands, and daywatch alone first (the inbox)', () => {
  for (const argv of [['--help'], ['help'], ['-h']]) {
    const r = cli(argv);
    assert.equal(r.status, 0, `${argv.join(' ')}: ${r.stderr}`);
    assert.match(r.stdout, /^daywatch — mail and calendar from the command line\n\n {2}daywatch +the inbox at a glance/);
    assert.deepEqual(listed(r.stdout), COMMANDS, argv.join(' '));
    assert.equal(r.stderr, '');
  }
  // daywatch alone is the inbox: with no settings yet, how to start (the mail tests show it with accounts)
  const r = cli([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Welcome! No configuration yet — start with:\n\n {2}daywatch setup\n/);
  assert.equal(fs.existsSync(dir), false, 'nothing was written');
});

test('an unknown command prints the help and exits non-zero; an unknown option after daywatch alone is refused as an option of the inbox', () => {
  // (uninstall-mcp is not one: install-mcp says how to undo it; the service is `service install`, not `install` nor
  // `install-daemon`; the interactive inbox is `ui` or `tui`, not `inbox`)
  for (const argv of [['bogus'], ['install'], ['install-daemon'], ['restart'], ['inbox'], ['uninstall-mcp'], ['sounds'], ['live', '--json']]) {
    const r = cli(argv);
    assert.notEqual(r.status, 0, argv[0]);
    assert.deepEqual(listed(r.stdout), COMMANDS);
    assert.match(r.stderr, new RegExp(`^unknown command: ${argv[0]} `));
  }
  // daywatch --nope: the inbox, given an option it does not know (daywatch --live is one it does)
  const r = cli(['--nope']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--nope is not an option of daywatch \(daywatch --help\)/);
  assert.equal(r.stdout, '');
  assert.equal(fs.existsSync(dir), false, 'nothing was written');
});

test('version prints the package version', () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  for (const argv of [['version'], ['--version'], ['-v']]) {
    const r = cli(argv);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, `${version}\n`);
  }
});

test('the package: daywatch, public under MIT, what ships, the bin, mailcore, html-to-text, yaml, the MCP SDK, zod, ink, react and htm as declared', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'daywatch');
  assert.equal('private' in pkg, false, 'published: no "private"');
  assert.deepEqual(pkg.publishConfig, { access: 'public' });
  assert.equal(pkg.license, 'MIT');
  assert.ok(fs.readFileSync(path.join(here, '..', 'LICENSE'), 'utf8').startsWith('MIT License\n'), 'the LICENSE file is the MIT licence');
  assert.equal(pkg.author, '908 Studio');
  assert.deepEqual(pkg.repository, { type: 'git', url: 'git+https://github.com/amenophis1er/daywatch.git' });
  assert.deepEqual(pkg.bugs, { url: 'https://github.com/amenophis1er/daywatch/issues' });
  assert.equal(pkg.homepage, 'https://github.com/amenophis1er/daywatch#readme');
  // what ships: the command, its sources, the README and the licence (package.json always); nothing of test/
  assert.deepEqual(pkg.files, ['bin/', 'src/', 'README.md', 'LICENSE']);
  // node 22: the oldest that ink 8, mailcore and better-sqlite3-multiple-ciphers (mailcore's cache) support
  assert.deepEqual(pkg.engines, { node: '>=22' });
  assert.deepEqual(pkg.os, ['darwin', 'linux']);
  assert.equal(pkg.type, 'module');
  assert.deepEqual(pkg.bin, { daywatch: 'bin/daywatch.js' }, 'the form npm keeps when publishing ("./bin/daywatch.js" is removed: no command; npm run check:package)');
  assert.equal(pkg.dependencies.mailcore, 'npm:@amenophis1er/mailcore@^0.4.1');
  // html-to-text: a mail's HTML as terminal text (src/render.js); yaml: rules.yaml, its comments kept (src/rules-doc.js);
  // @modelcontextprotocol/sdk and zod: the MCP server and its tools' schemas (src/mcp-server.js; mailcore/tools takes zod);
  // ink, react and htm: the interactive inbox (src/ui/: Ink's components, written as htm templates rather than JSX)
  assert.deepEqual(Object.keys(pkg.dependencies), ['@modelcontextprotocol/sdk', 'htm', 'html-to-text', 'ink', 'mailcore', 'react', 'yaml', 'zod']);
});

test('commands that need settings say what to run; setup needs a terminal', () => {
  let r = cli(['test']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No config at .* — run: daywatch setup/);
  r = cli(['setup'], { input: '' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /setup needs a terminal to ask questions \(stdin is not one\): run it in a terminal, or write the account into .*config\.json/);
  r = cli(['accounts']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no accounts — run: daywatch setup/);
  r = cli(['accounts', 'bogus']);
  assert.equal(r.status, 1);
});

test('test: a mailbox that cannot be reached is FAILED and the exit is non-zero (no network: a closed local port)', () => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ accounts: { local: { provider: 'imap', email: 'me@example.invalid', imap: { host: '127.0.0.1', port: 1, secure: false }, cache: { enabled: false }, credentials: { source: 'env', env: 'DW_CLI_PW' } } } }));
  const r = cli(['test'], { env: { ...env, DW_CLI_PW: 'x' } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\[local\] connecting to 127\.0\.0\.1:1 \(imap\)\.\.\. FAILED/);
});

const SECRETS_KEY = (account) => `daywatch\u0000${account}`;
const secretsDoc = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secrets; } catch { return {}; } };
const configDoc = () => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
/** An account "work" with its password, and a Google app with its secret. */
function withAccountAndApp() {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ accounts: { work: { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' } } } }));
  assert.equal(cli(['app', 'google', '--client-id', 'x-y.apps.googleusercontent.com', '--client-secret-stdin'], { input: 'GOCSPX-x\n' }).status, 0);
  const pw = spawnSync(process.execPath, ['--input-type=module', '-e', `const c = await import(${JSON.stringify(new URL('../src/config.js', import.meta.url).href)}); c.keychainSet('work', 'work-pw');`], { env, encoding: 'utf8' });
  assert.equal(pw.status, 0, pw.stderr);
}

/** A command run with stdin open and never written to, nor closed (an agent's, CI's): → { status, stdout, stderr, ms }, or killed after `ms`. */
function withOpenStdin(args, { extraEnv = {}, ms = 15_000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(here, '..', 'bin', 'daywatch.js'), ...args], { env: { ...env, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => p.kill(), ms);
    p.on('exit', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr, ms: Date.now() - t0 }); });
  });
}

test('--help or -h after a command shows its help and runs nothing: no account, no app removed', () => {
  withAccountAndApp();
  for (const argv of [['accounts', 'rm', 'work', '--help'], ['accounts', '--help', 'rm', 'work'], ['accounts', 'rm', 'work', '-h'], ['app', 'rm', 'google', '--help'], ['app', 'rm', 'google', '-h'], ['op-token', 'clear', '--help']]) {
    const r = cli(argv);
    assert.equal(r.status, 0, `${argv.join(' ')}: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`^daywatch ${argv[0]} `), argv.join(' '));
    assert.equal(r.stderr, '');
  }
  assert.ok(configDoc().accounts.work, 'the account is still there');
  assert.equal(configDoc().google.clientId, 'x-y.apps.googleusercontent.com', 'the app is still there');
  assert.equal(secretsDoc()[SECRETS_KEY('work')], 'work-pw');
  // a command that needs a terminal or settings: its help all the same
  const s = cli(['setup', '--help'], { input: '' });
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, /^daywatch setup \[name\]/);
});

test('--json is an option, never a subcommand: accounts --json and app --json print JSON', () => {
  withAccountAndApp();
  let r = cli(['accounts', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const list = JSON.parse(r.stdout);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'work');
  r = cli(['app', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const apps = JSON.parse(r.stdout);
  assert.deepEqual(apps.google, { clientId: 'x-y.apps.googleusercontent.com', secret: true });
  assert.equal(apps.microsoft, null);
  assert.ok(!r.stdout.includes('GOCSPX-x'));
  // an option's value is not taken for a subcommand either
  r = cli(['test', '--account', 'nope']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown account "nope"/);
});

test('without a terminal nothing waits on stdin: accounts rm finishes, and a secret not piped in stops with what to give', async () => {
  withAccountAndApp();
  const rm = await withOpenStdin(['accounts', 'rm', 'work']);
  assert.equal(rm.status, 0, rm.stderr);
  assert.match(rm.stdout, /removed account "work"/);
  const g = await withOpenStdin(['app', 'google', '--client-id', 'a-b.apps.googleusercontent.com', '--client-secret-stdin'], { extraEnv: { DAYWATCH_STDIN_WAIT_MS: '500' } });
  assert.equal(g.status, 1, g.stderr);
  assert.match(g.stderr, /nothing came on stdin, and there is no terminal to ask in: pipe the client secret in \(… \| daywatch app google --client-id a-b\.apps\.googleusercontent\.com --client-secret-stdin\)/);
  assert.equal(configDoc().google.clientId, 'x-y.apps.googleusercontent.com', 'nothing changed');
  const t = await withOpenStdin(['op-token', 'set'], { extraEnv: { DAYWATCH_STDIN_WAIT_MS: '500' } });
  assert.equal(t.status, 1, t.stderr);
  assert.match(t.stderr, /pipe the token in/);
  // a secret piped in without closing stdin: its first line is taken
  const p = spawn(process.execPath, [path.join(here, '..', 'bin', 'daywatch.js'), 'app', 'google', '--client-id', 'a-b.apps.googleusercontent.com', '--client-secret-stdin'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  p.stdin.write('GOCSPX-piped\n');
  const code = await new Promise((resolve) => { const k = setTimeout(() => p.kill(), 15_000); p.on('exit', (c) => { clearTimeout(k); resolve(c); }); });
  assert.equal(code, 0);
  assert.equal(secretsDoc()[SECRETS_KEY('app:google:a-b.apps.googleusercontent.com')], 'GOCSPX-piped');
});

test('setup adds a JMAP account: its address, its session URL, the API token as its password', async () => {
  fs.rmSync(dir, { recursive: true, force: true });
  // answered one question at a time, as each is asked, at a terminal stood in for (test/support/tty.mjs: readline
  // echoes what is typed to stdout, as a terminal shows it); the token with spaces around it, kept as typed
  const TOKEN = '  fm-api-token-1  ';
  const answers = ['jmap', 'Me@Fastmail.Example', 'api.fastmail.com/jmap/session', '', 'n', '', TOKEN];
  const tty = pathToFileURL(path.join(here, 'support', 'tty.mjs')).href;
  const p = spawn(process.execPath, ['--import', tty, path.join(here, '..', 'bin', 'daywatch.js'), 'setup', 'fm'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '', asked = 0;
  p.stdout.on('data', (d) => {
    out += d;
    const shown = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''); // (the terminal's cursor moves left out)
    // each question answered once: not again for the cursor moves written after it
    if (/: $/.test(shown) && asked < answers.length && shown.length > (p.lastAt || 0)) { p.lastAt = shown.length; p.stdin.write(answers[asked++] + '\n'); }
  });
  p.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((resolve) => { const k = setTimeout(() => p.kill(), 20_000); p.on('exit', (c) => { clearTimeout(k); resolve(c); }); });
  assert.equal(code, 0, out + err);
  assert.equal(asked, answers.length, 'every question asked');
  assert.deepEqual(configDoc().accounts.fm, {
    provider: 'jmap',
    email: 'me@fastmail.example',
    jmap: { session: 'https://api.fastmail.com/jmap/session' },
    cache: { enabled: false },
    credentials: { source: 'keychain' }
  });
  assert.equal(secretsDoc()[SECRETS_KEY('fm')], TOKEN, 'kept exactly as typed');
  assert.match(out, /Me@Fastmail\.Example/, 'what is typed is echoed (the check below can fail)');
  assert.ok(!out.includes('fm-api-token-1'), 'the token is not echoed');
  const list = cli(['accounts']);
  assert.match(list.stdout, /fm\s+jmap\s+https:\/\/api\.fastmail\.com\/jmap\/session/);
});

test('a standalone -h or --help is help wherever it stands, even where an option\'s value would be', () => {
  withAccountAndApp();
  for (const argv of [['accounts', 'rm', 'work', '--account', '-h'], ['test', '--account', '-h'], ['test', '--account', '--help'], ['accounts', 'rm', '--', 'work', '-h']]) {
    const r = cli(argv);
    assert.equal(r.status, 0, `${argv.join(' ')}: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`^daywatch ${argv[0]} `), argv.join(' '));
  }
  assert.ok(configDoc().accounts.work, 'the account is still there');
});

test('options are checked before anything runs: an unknown one, a missing value, a value given to a switch; -- ends them', () => {
  withAccountAndApp();
  for (const [argv, said] of [
    [['accounts', 'rm', 'work', '--dry-run'], /--dry-run is not an option of daywatch accounts/],
    [['accounts', 'rm', 'work', '-x'], /"-x" is not an option of daywatch accounts/],
    [['accounts', 'rm', 'work', '--json=yes'], /--json takes no value/],
    [['test', '--account'], /--account needs a value/],
    [['test', '--account', '-x'], /--account needs a value/],
    [['app', 'google', '--client-id'], /--client-id needs a value/],
    [['microsoft-login', '--port'], /--port needs a value/]
  ]) {
    const r = cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, said, argv.join(' '));
  }
  assert.ok(configDoc().accounts.work, 'nothing was removed');
  // a value starting with "-" is given as --name=value
  const t = cli(['test', '--account=-x']);
  assert.match(t.stderr, /unknown account "-x"/);
  // after --, everything is an argument: the name, not "--"
  const r = cli(['accounts', 'rm', '--', 'work']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /removed account "work"/);
});

test('a secret piped in is taken exactly: one with spaces around it is refused, not trimmed', () => {
  withAccountAndApp();
  const r = cli(['app', 'google', '--client-id', 'a-b.apps.googleusercontent.com', '--client-secret-stdin'], { input: ' GOCSPX-spaced \n' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /a client secret is one word/);
  assert.equal(configDoc().google.clientId, 'x-y.apps.googleusercontent.com', 'nothing changed');
  // a line ending of either kind is the line's end, not part of the secret
  const ok = cli(['app', 'google', '--client-id', 'a-b.apps.googleusercontent.com', '--client-secret-stdin'], { input: 'GOCSPX-exact\r\n' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(secretsDoc()[SECRETS_KEY('app:google:a-b.apps.googleusercontent.com')], 'GOCSPX-exact');
});

test('a daywatch home its group or others can write in: watch, mcp and a command that keeps a secret refuse, say how to fix it, and change nothing (not even the folder\'s mode)', () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-loose-'));
  const d = path.join(h, 'dwhome');
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ accounts: {} }));
  fs.chmodSync(d, 0o770);
  const looseEnv = { ...env, HOME: h, DAYWATCH_HOME: d };
  try {
    for (const [argv, input] of [[['watch'], ''], [['mcp'], ''], [['mcp', '--full'], ''], [['app', 'google', '--client-id', 'a-b.apps.googleusercontent.com', '--client-secret-stdin'], 'GOCSPX-x\n'], [['rules', 'add', '--name', 'x', '--senders', 'y'], '']]) {
      const r = cli(argv, { env: looseEnv, input, timeout: 15_000 });
      assert.equal(r.status, 1, `${argv.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, new RegExp(`${d.replace(/[.\\/]/g, '\\$&')} can be written by others \\(mode 770\\).*Fix it with: chmod 700 ${d.replace(/[.\\/]/g, '\\$&')}`), argv.join(' '));
    }
    assert.equal(fs.statSync(d).mode & 0o777, 0o770, 'not chmodded behind the person\'s back');
    assert.deepEqual(fs.readdirSync(d), ['config.json'], 'nothing written');
    // fixed as said: it runs
    fs.chmodSync(d, 0o700);
    const r = cli(['app', 'google', '--client-id', 'a-b.apps.googleusercontent.com', '--client-secret-stdin'], { env: looseEnv, input: 'GOCSPX-x\n' });
    assert.equal(r.status, 0, r.stderr);
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});
