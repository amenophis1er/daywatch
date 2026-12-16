// The rules commands (src/commands/rules.js over src/rules-doc.js), run as daywatch is run, on a throwaway home's
// rules.yaml: each subcommand, a bad rule refused with the file left as it was (and readable), comments kept, the
// editor run in the cleaned environment.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { bench } from './support/harness.mjs';

const b = bench('dw-rules-');
process.env.DAYWATCH_HOME = b.dir;
test.after(() => b.done());

const file = path.join(b.dir, 'rules.yaml');
const text = () => fs.readFileSync(file, 'utf8');
const parsed = () => YAML.parse(text());
const ok = (args, opts) => { const r = b.cli(args, opts); assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`); return r; };

test('rules alone: made with quiet hours off and no rule, and listed; --json', () => {
  let r = ok(['rules']);
  assert.equal(r.stdout, `Quiet hours: off\n\n(no rules — add one with: daywatch rules add --name "Boss" --senders boss@example.com)\n`);
  assert.match(text(), /^# daywatch rules/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  r = ok(['rules', '--json']);
  assert.deepEqual(JSON.parse(r.stdout), { rules: [], quietHours: { enabled: false, start: '18:00', end: '08:00' } });
});

test('rules add: each option into the rule; listed with what it does; comments in the file kept', () => {
  fs.writeFileSync(file, '# my rules\nquietHours:\n  enabled: false # off for now\nrules: []\n', { mode: 0o600 });
  let r = ok(['rules', 'add', '--name', 'Boss', '--senders', 'boss@example.com, ceo@example.com', '--subjects', 'urgent', '--sound', 'alarm', '--no-notify', '--wake', '--model', 'opus', '--account', 'work']);
  assert.equal(r.stdout, '✓ rule "Boss" added (1 total)\n');
  ok(['rules', 'add', '--name', 'Bank', '--subjects', 'statement', '--disabled']);
  assert.deepEqual(parsed().rules, [
    { name: 'Boss', senders: 'boss@example.com, ceo@example.com', subjects: 'urgent', sound: 'alarm', notify: false, wake: { model: 'opus' }, account: 'work' },
    { name: 'Bank', subjects: 'statement', sound: 'chime', enabled: false }
  ]);
  assert.match(text(), /^# my rules\n/);
  assert.match(text(), /# off for now/);
  r = ok(['rules']);
  assert.match(r.stdout, / ✓ #1 Boss +senders: boss@example\.com, ceo@example\.com {2}· {2}subjects: urgent {2}· {2}account: work {2}· {2}♪ alarm {2}· {2}no notification {2}· {2}wake agent \(opus\)\n/);
  assert.match(r.stdout, / ✗ #2 Bank +subjects: statement {2}· {2}♪ chime\n/);
  assert.match(r.stdout, /file: .*rules\.yaml — a running daywatch watch uses a change at its next check/);
});

test('a bad rule is refused and the file is left as it was, readable', () => {
  const before = text();
  for (const [argv, said] of [
    [['rules', 'add', '--name', 'Nothing'], /rule needs senders and\/or subjects to match on/],
    [['rules', 'add', '--name', 'Loud', '--senders', 'x', '--sound', 'siren'], /sound must be one of: alarm, chime, ding, message/],
    [['rules', 'add', '--name', 'boss', '--senders', 'x'], /a rule named "boss" already exists/],
    [['rules', 'add', '--name', '#3', '--senders', 'x'], /a rule name cannot be a number/],
    [['rules', 'add', '--senders', 'x'], /usage: daywatch rules add --name N/],
    [['rules', 'add', '--name', 'M', '--senders', 'x', '--model', 'opus'], /--model is the woken agent's: give it with --wake/],
    [['rules', 'rm', 'Boss', '--senders', 'x'], /--senders is not an option of daywatch rules rm/],
    [['rules', 'add', '--name', 'S', '--senders', 'x', '--start', '09:00'], /--start is not an option of daywatch rules add/],
    [['rules', 'rm', '#9'], /no rule #9 \(have 2\)/],
    [['rules', 'enable', 'nobody'], /no rule named "nobody"/],
    [['rules', 'quiet', 'maybe'], /usage: daywatch rules quiet on\|off/],
    [['rules', 'quiet', 'on', '--start', '25:00'], /--start is a time of day, HH:MM/],
    [['rules', 'frobnicate'], /unknown rules subcommand "frobnicate"/]
  ]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, said, argv.join(' '));
  }
  assert.equal(text(), before);
  assert.equal(parsed().rules.length, 2);
  // a file broken by hand: said, and left as it is
  fs.writeFileSync(file, 'rules: [\n  - name: x\n');
  const r = b.cli(['rules', 'add', '--name', 'New', '--senders', 'x']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /rules\.yaml has a syntax error — fix it by hand/);
  assert.equal(text(), 'rules: [\n  - name: x\n');
  fs.writeFileSync(file, before);
});

test('rules enable / disable / rm, by number or name; quiet on and off', () => {
  assert.equal(ok(['rules', 'enable', '#2']).stdout, '✓ "Bank" enabled\n');
  assert.equal(parsed().rules[1].enabled, true);
  assert.equal(ok(['rules', 'disable', 'boss']).stdout, '✓ "Boss" disabled\n');
  assert.equal(parsed().rules[0].enabled, false);
  assert.equal(ok(['rules', 'quiet', 'on', '--start', '22:00', '--end', '07:30']).stdout, '✓ quiet hours on (22:00–07:30)\n');
  assert.deepEqual(parsed().quietHours, { enabled: true, start: '22:00', end: '07:30' });
  assert.match(ok(['rules']).stdout, /^Quiet hours: on \(22:00–07:30\)\n/);
  assert.equal(ok(['rules', 'quiet', 'off']).stdout, '✓ quiet hours off\n');
  assert.equal(ok(['rules', 'rm', '1']).stdout, '✓ removed rule "Boss"\n');
  assert.equal(ok(['rules', 'delete', 'Bank']).stdout, '✓ removed rule "Bank"\n');
  assert.deepEqual(parsed().rules, []);
});

test('a rule written by hand that calls a webhook or runs a command is listed as such; its text printed safe', () => {
  fs.writeFileSync(file, 'rules:\n  - name: "Hook\\e[2J\\e]8;;x\\a"\n    senders: x\n    webhook: https://hook.invalid/x\n    exec: say hi\n');
  const r = ok(['rules']);
  assert.doesNotMatch(r.stdout, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  assert.match(r.stdout, / ✓ #1 Hook +senders: x {2}· {2}♪ chime {2}· {2}webhook {2}· {2}runs a command\n/);
});

test('rules edit: needs a terminal; at one, $EDITOR on rules.yaml, in the cleaned environment, then the rules listed', () => {
  let r = b.cli(['rules', 'edit']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /rules edit needs a terminal \(there is none here\): edit .*rules\.yaml directly/);
  const editor = path.join(b.home, 'editor.mjs');
  const saw = path.join(b.home, 'editor-env.txt');
  fs.writeFileSync(editor, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(saw)}, process.env.DW_RULES_PW ?? 'none');\nfs.writeFileSync(process.argv[2], 'rules:\\n  - name: Edited\\n    subjects: hello\\n');\n`);
  b.accounts({ work: { provider: 'imap', email: 'me@example.invalid', imap: { host: 'imap.example.invalid' }, credentials: { source: 'env', env: 'DW_RULES_PW' } } });
  r = b.cli(['rules', 'edit'], { tty: true, extraEnv: { EDITOR: `${JSON.stringify(process.execPath)} ${JSON.stringify(editor)}`, DW_RULES_PW: 'hunter2' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, / ✓ #1 Edited +subjects: hello/);
  assert.equal(fs.readFileSync(saw, 'utf8'), 'none', 'the editor got no password variable');
});

test('two changes at once: a rules command waits for the lock of the file where it really is, and keeps the other\'s edit', async () => {
  const { acquireLock } = await import('../src/file-lock.js');
  const { spawn } = await import('node:child_process');
  // rules.yaml a link into a dotfiles folder: the lock is the target's
  const target = path.join(b.home, 'dotfiles-rules.yaml');
  fs.rmSync(file, { force: true });
  fs.writeFileSync(target, 'rules:\n  - name: Old\n    senders: old\n', { mode: 0o600 });
  fs.symlinkSync(target, file);
  const before = text();
  // another process in the middle of its change: it holds the lock, has read the file and will write it with its rule
  const release = acquireLock(`${fs.realpathSync(file)}.lock`);
  let released = false;
  try {
    const p = spawn(process.execPath, [new URL('../bin/daywatch.js', import.meta.url).pathname, 'rules', 'add', '--name', 'Mine', '--senders', 'me'], { env: b.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    p.stderr.on('data', (d) => { stderr += d; });
    const exited = new Promise((resolve) => p.on('exit', resolve));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(text(), before, 'the command waits while the other holds the lock');
    fs.writeFileSync(target, before + '  - name: Theirs\n    senders: them\n');
    release();
    released = true;
    assert.equal(await exited, 0, stderr);
  } finally { if (!released) release(); }
  assert.deepEqual(parsed().rules.map((r) => r.name), ['Old', 'Theirs', 'Mine'], 'neither edit lost');
  assert.ok(fs.lstatSync(file).isSymbolicLink(), 'the link stays a link');
  fs.rmSync(file);
});
