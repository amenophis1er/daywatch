// What the watcher does with the new unread mail of a check (onNewUnread in src/watch.js): the rule that matches, the
// events, quiet hours, the sound, the notifications, an agent woken, a webhook and a command. Only that function, never
// the checking loop, so the same tests hold whatever lists the mail. Every effect is a stand-in that only notes its
// call: no notification, sound, agent, request or command is real. The rules are handed over as rules.yaml's content
// (rulesDocOf: what the watcher keeps of it); reading the file itself is tested at the end.
// A throwaway home.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { useSandboxPath } from './support/harness.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-newmail-'));
useSandboxPath(home); // (a PATH from scratch: test/support/harness.mjs)
process.env.HOME = home;
process.env.DAYWATCH_HOME = path.join(home, 'dwhome');
process.env.DAYWATCH_SECRETS = 'file';
// a password the config names, and a 1Password token: neither may reach a rule's command
process.env.NEWMAIL_TEST_PASSWORD = 'hunter2';
process.env.OP_SERVICE_ACCOUNT_TOKEN = 'ops_secret';
fs.mkdirSync(process.env.DAYWATCH_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.DAYWATCH_HOME, 'config.json'), JSON.stringify({ accounts: { home: { provider: 'imap', email: 'me@home.invalid', imap: { host: '127.0.0.1' }, credentials: { source: 'env', env: 'NEWMAIL_TEST_PASSWORD' } } } }));

const { RULES_PATH, MCP_CONFIG_PATH } = await import('../src/config.js');
const { rulesDocOf, loadRulesDoc } = await import('../src/rules-doc.js');
const { onNewUnread, newMailEffects, newWakes, MAX_WAKES_WAITING, MAX_WAKES_PER_HOUR } = await import('../src/watch.js');
test.after(() => { fs.rmSync(home, { recursive: true, force: true }); });

const T0 = Date.now();

/** A new mail of the account `home`, unread unless said. */
const mail = (n, extra = {}) => ({ id: `home:INBOX/1/${n}`, account: 'home', subject: `Subject ${n}`, fromName: `Sender ${n}`, fromEmail: `s${n}@x.example`, received: new Date(T0 - n * 60e3).toISOString(), isRead: false, conversationId: `c${n}`, messageId: `<${n}@x>`, ...extra });

/** The rules' content (as rules.yaml would hold it), and quiet hours on over `quiet` ({ start, end }) when given. */
let doc = {};
function rules(list, { quiet = null } = {}) {
  doc = { quietHours: quiet ? { enabled: true, ...quiet } : { enabled: false }, rules: list };
}

/** The clock stopped at hh:mm local time, on a day with no daylight-saving change (quiet hours go by the local clock). */
function clockAt(t, hh, mm) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 10, hh, mm) });
}

/** Stand-ins for every effect, noting their calls; the rules are what the watcher keeps of the content above. */
function effects({ fetchFails = false, wakeAgent = null, spawn = null } = {}) {
  const calls = { emit: [], sound: [], notify: [], wake: [], fetch: [], spawn: [], log: [], done: [] };
  const fx = {
    rulesDoc: () => rulesDocOf(doc),
    emit: (name, data) => { calls.emit.push([name, data]); },
    playSound: (name) => { calls.sound.push(name); },
    notifyMac: (title, body) => { calls.notify.push([title, body]); },
    // (an agent stood in for never ends by itself: calls.done[i]() ends the i-th)
    wakeAgent: wakeAgent || ((rule, item, done) => { calls.wake.push([rule, item]); calls.done.push(done); return `/digest/${rule.name}.log`; }),
    wakes: newWakes(),
    fetch: (url, init) => { calls.fetch.push([url, init]); return fetchFails ? Promise.reject(new Error('refused')) : Promise.resolve({ ok: true }); },
    spawn: spawn || ((cmd, args, opts) => { const c = { cmd, args, opts, unref: 0 }; calls.spawn.push(c); return { on: () => {}, unref: () => { c.unref++; } }; }),
    log: (msg) => { calls.log.push(msg); }
  };
  const named = (name) => calls.emit.filter(([n]) => n === name).map(([, d]) => d);
  return { fx, calls, named };
}

/** Nothing that alerts or acts happened. */
function noAlerts(calls) {
  assert.deepEqual([calls.sound, calls.notify, calls.wake, calls.fetch, calls.spawn], [[], [], [], [], []]);
}

test('the stand-ins cover every effect there is: a new one would otherwise run for real in these tests', () => {
  assert.deepEqual(Object.keys(effects().fx).sort(), Object.keys(newMailEffects).sort());
});

test('the first rule that matches is the one used; a disabled rule is not; a rule of another account is not', () => {
  rules([
    { name: 'off', enabled: false, senders: 'sender 1', sound: 'alarm' },
    { name: 'work only', account: 'work', senders: 'sender 1', sound: 'ding' },
    { name: 'first', senders: 's1@x.example', sound: 'message' },
    { name: 'second', subjects: 'subject 1', sound: 'alarm' }
  ]);
  const { fx, calls, named } = effects();
  onNewUnread('home', [mail(1)], fx);
  assert.deepEqual(named('match').map((m) => m.rule), ['first']);
  assert.deepEqual(calls.sound, ['message']);
  rules([{ name: 'listed', account: ['work', 'home'], subjects: 'subject' }]);
  const b = effects();
  onNewUnread('home', [mail(1)], b.fx);
  assert.deepEqual(b.named('match').map((m) => m.rule), ['listed'], 'a rule of a list of accounts holding this one');
});

test('the event bus gets newmail for each new unread mail (with its rule or null), and match when a rule matched', () => {
  rules([{ subjects: 'subject 2' }, { name: 'three', subjects: 'subject 3', sound: false, notify: false }]);
  const { fx, named, calls } = effects();
  onNewUnread('home', [mail(1), mail(2), mail(3), mail(4, { isRead: true })], fx);
  const base = (n) => ({ id: `home:INBOX/1/${n}`, account: 'home', from: `Sender ${n}`, fromEmail: `s${n}@x.example`, subject: `Subject ${n}`, received: mail(n).received });
  assert.deepEqual(named('newmail'), [{ ...base(1), rule: null }, { ...base(2), rule: 'rule' }, { ...base(3), rule: 'three' }]);
  // a rule without a name is 'rule'
  assert.deepEqual(named('match'), [{ rule: 'rule', ...base(2), quiet: false }, { rule: 'three', ...base(3), quiet: false }]);
  assert.deepEqual(calls.emit.map(([n]) => n), ['newmail', 'newmail', 'match', 'newmail', 'match'], 'newmail before match, mail by mail');
  assert.ok(calls.log.some((l) => l.includes('new mail (no rule): Sender 1 | Subject 1')));
});

test('quiet hours: newmail and match (quiet: true) still go out; sound, notification, agent, webhook and command are held back', (t) => {
  clockAt(t, 12, 0);
  rules([{ name: 'all', subjects: 'subject', sound: 'alarm', wake: { model: 'sonnet' }, webhook: 'https://hook.invalid/x', exec: 'true' }], { quiet: { start: '11:00', end: '13:00' } });
  const { fx, calls, named } = effects();
  onNewUnread('home', [mail(1), mail(2)], fx);
  assert.deepEqual(named('newmail').map((m) => m.rule), ['all', 'all']);
  assert.deepEqual(named('match').map((m) => [m.id, m.quiet]), [['home:INBOX/1/1', true], ['home:INBOX/1/2', true]]);
  assert.deepEqual(named('wake'), []);
  noAlerts(calls);
  assert.equal(calls.log.filter((l) => l.includes('quiet hours')).length, 2);
});

test('quiet hours across midnight (22:00-07:00): quiet at 22:00, 23:30 and 06:59; not at 07:00 nor 21:59', (t) => {
  rules([{ name: 'all', subjects: 'subject', sound: 'alarm' }], { quiet: { start: '22:00', end: '07:00' } });
  const at = (hh, mm) => {
    t.mock.timers.reset();
    clockAt(t, hh, mm);
    const { fx, calls, named } = effects();
    onNewUnread('home', [mail(1)], fx);
    return { quiet: named('match')[0].quiet, sound: calls.sound.length };
  };
  assert.deepEqual(at(22, 0), { quiet: true, sound: 0 }, 'the start is inside');
  assert.deepEqual(at(23, 30), { quiet: true, sound: 0 });
  assert.deepEqual(at(6, 59), { quiet: true, sound: 0 });
  assert.deepEqual(at(7, 0), { quiet: false, sound: 1 }, 'the end is outside');
  assert.deepEqual(at(21, 59), { quiet: false, sound: 1 });
});

test('quiet hours switched off: no window holds anything back', (t) => {
  clockAt(t, 12, 0);
  doc = { quietHours: { enabled: false, start: '11:00', end: '13:00' }, rules: [{ subjects: 'subject' }] };
  const { fx, calls, named } = effects();
  onNewUnread('home', [mail(1)], fx);
  assert.equal(named('match')[0].quiet, false);
  assert.deepEqual(calls.sound, ['chime']);
});

test('one sound per check, however many mails: the first rule that has one; "chime" when it names none', () => {
  rules([{ name: 'silent', subjects: 'subject 1', sound: false }, { name: 'plain', subjects: 'subject' }]);
  const { fx, calls } = effects();
  onNewUnread('home', [mail(1), mail(2), mail(3), mail(4), mail(5)], fx);
  assert.deepEqual(calls.sound, ['chime'], 'a rule with no sound does not use up the check\'s one');
  onNewUnread('home', [mail(6)], fx);
  assert.deepEqual(calls.sound, ['chime', 'chime'], 'the next check has its own');
});

test('at most three notifications per check; a rule that does not notify takes no turn; what a notification says', () => {
  rules([{ name: 'quietly', senders: 'sender 1', notify: false }, { name: 'loud', senders: 'x.example', webhook: 'https://hook.invalid/x', exec: 'true', wake: {} }]);
  const { fx, calls } = effects();
  onNewUnread('home', [mail(1), mail(2), mail(3, { fromName: '', subject: '' }), mail(4), mail(5)], fx);
  assert.deepEqual(calls.notify, [['📬 Sender 2', 'Subject 2'], ['📬 s3@x.example', '(no subject)'], ['📬 Sender 4', 'Subject 4']]);
  // past the third, the rest of what a rule does still happens (one agent at a time: the others wait their turn)
  assert.equal(calls.wake.length, 1);
  assert.equal(calls.fetch.length, 4);
  assert.equal(calls.spawn.length, 4);
  onNewUnread('home', [mail(6)], fx);
  assert.equal(calls.notify.length, 4, 'the next check has its own three');
});

test('a rule that wakes an agent does so with the rule and the mail as listed, and a wake event with its log', () => {
  const rule = { name: 'agent', senders: 'sender 1', wake: { model: 'sonnet', prompt: 'look' } };
  rules([rule]);
  const { fx, calls, named } = effects();
  const item = mail(1, { extra: 'kept' });
  onNewUnread('home', [item], fx);
  assert.equal(calls.wake.length, 1);
  assert.deepEqual(calls.wake[0][0], rule);
  assert.deepEqual(calls.wake[0][1], item, 'the item itself, every field, not the event\'s shape');
  assert.deepEqual(named('wake'), [{ rule: 'agent', id: item.id, account: 'home', from: 'Sender 1', fromEmail: 's1@x.example', subject: 'Subject 1', received: item.received, log: '/digest/agent.log' }]);
  assert.deepEqual(calls.emit.map(([n]) => n), ['newmail', 'match', 'wake']);
});

test('with daywatch\'s home writable by others, a rule that wakes an agent starts none: one clear line in the log each, no wake event, the rest goes on', () => {
  const homeDir = process.env.DAYWATCH_HOME;
  const mode = fs.statSync(homeDir).mode & 0o777;
  fs.chmodSync(homeDir, 0o770);
  try {
    rules([{ name: 'agent', senders: 'sender', wake: {}, sound: false }]);
    // the real wakeAgent: it refuses before anything is started (claude is never looked for)
    const { fx, calls, named } = effects({ wakeAgent: newMailEffects.wakeAgent });
    onNewUnread('home', [mail(1), mail(2)], fx);
    assert.deepEqual(named('wake'), []);
    const why = `  wake failed: ${homeDir} can be written by others (mode 770)`;
    assert.equal(calls.log.filter((l) => l.startsWith(why) && l.includes(`chmod 700 ${homeDir}`)).length, 2, calls.log.join('\n'));
    assert.equal(calls.notify.length, 2, 'the notifications still went');
    assert.equal(fs.existsSync(path.join(homeDir, 'logs')), false, 'no agent log was made');
  } finally { fs.chmodSync(homeDir, mode); }
});

test('a rule\'s webhook is POSTed the match as JSON, with a timeout; a failure is logged, never thrown', async () => {
  rules([{ name: 'hook', senders: 'sender 1', sound: false, notify: false, webhook: 'https://hook.invalid/x' }]);
  const { fx, calls } = effects({ fetchFails: true });
  onNewUnread('home', [mail(1)], fx);
  assert.equal(calls.fetch.length, 1);
  const [url, init] = calls.fetch[0];
  assert.equal(url, 'https://hook.invalid/x');
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json' });
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(init.body), { event: 'match', rule: 'hook', id: 'home:INBOX/1/1', account: 'home', from: 'Sender 1', fromEmail: 's1@x.example', subject: 'Subject 1', received: mail(1).received });
  await new Promise((r) => setImmediate(r));
  assert.ok(calls.log.some((l) => l.includes('webhook failed: refused')));
});

test('a rule\'s command runs in /bin/sh, detached, with the mail in MAIL_* and no password nor 1Password token in its environment', () => {
  rules([{ name: 'cmd', senders: 'sender 1', sound: false, notify: false, exec: 'echo "$MAIL_SUBJECT" >> /dev/null' }]);
  const { fx, calls } = effects();
  onNewUnread('home', [mail(1)], fx);
  assert.equal(calls.spawn.length, 1);
  const { cmd, args, opts, unref } = calls.spawn[0];
  assert.equal(cmd, '/bin/sh');
  assert.deepEqual(args, ['-c', 'echo "$MAIL_SUBJECT" >> /dev/null']);
  assert.equal(opts.detached, true);
  assert.equal(opts.stdio, 'ignore');
  assert.equal(unref, 1, 'the watcher does not wait for it');
  const { env } = opts;
  assert.deepEqual([env.MAIL_RULE, env.MAIL_ACCOUNT, env.MAIL_FROM, env.MAIL_FROM_EMAIL, env.MAIL_SUBJECT, env.MAIL_ID], ['cmd', 'home', 'Sender 1', 's1@x.example', 'Subject 1', 'home:INBOX/1/1']);
  assert.equal(env.NEWMAIL_TEST_PASSWORD, undefined);
  assert.equal(env.OP_SERVICE_ACCOUNT_TOKEN, undefined);
  assert.equal(env.PATH, process.env.PATH, 'the rest of the watcher\'s environment is passed on');
});

test('a new mail that is already read triggers none of the alerts, and no event', () => {
  rules([{ name: 'all', subjects: 'subject', sound: 'alarm', wake: {}, webhook: 'https://hook.invalid/x', exec: 'true' }]);
  const { fx, calls } = effects();
  onNewUnread('home', [mail(1, { isRead: true }), mail(2, { isRead: true })], fx);
  assert.deepEqual(calls.emit, []);
  noAlerts(calls);
});

test('a rule that names no effect still sounds and notifies: both are on unless set to false', () => {
  rules([{ name: 'bare', senders: 'sender 1' }]);
  const { fx, calls } = effects();
  onNewUnread('home', [mail(1)], fx);
  assert.deepEqual(calls.sound, ['chime']);
  assert.equal(calls.notify.length, 1);
  assert.deepEqual([calls.wake, calls.fetch, calls.spawn], [[], [], []]);
});

test('no rules at all: newmail for each unread mail, nothing else', () => {
  doc = {};
  const { fx, calls, named } = effects();
  onNewUnread('home', [mail(1), mail(2)], fx);
  assert.deepEqual(named('newmail').map((m) => m.rule), [null, null]);
  assert.equal(calls.emit.length, 2);
  noAlerts(calls);
});

test('rules that cannot be read: said in the log, and each mail goes out with no rule', () => {
  const { fx, calls, named } = effects();
  fx.rulesDoc = () => { throw new Error('rules.yaml has a syntax error'); };
  onNewUnread('home', [mail(1)], fx);
  assert.deepEqual(named('newmail').map((m) => m.rule), [null]);
  assert.ok(calls.log.includes('rules not applied: rules.yaml has a syntax error'));
  noAlerts(calls);
});

test('escapes in a subject and a sender name reach neither the log nor a notification; the bus keeps the data whole', () => {
  const ESC = '\x1b';
  const evil = mail(1, { fromName: `Bank${ESC}]8;;https://evil.invalid${ESC}\\ Support‮`, subject: `Invoice${ESC}[2J${ESC}[1;1H paid\x07\x9b31m` });
  rules([{ name: 'all', subjects: 'invoice', webhook: 'https://hook.invalid/x' }]);
  const { fx, calls, named } = effects({ fetchFails: true });
  onNewUnread('home', [evil, mail(2, { fromName: `Eve${ESC}[8m`, subject: `Hello${ESC}]52;c;ZXZpbA==\x07 there` })], fx);
  const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩]/;
  for (const l of calls.log) assert.doesNotMatch(l, CONTROL, JSON.stringify(l));
  for (const [title, body] of calls.notify) { assert.doesNotMatch(title, CONTROL); assert.doesNotMatch(body, CONTROL); }
  assert.deepEqual(calls.notify, [['📬 Bank Support', 'Invoice paid']]);
  assert.ok(calls.log.includes('[home] MATCH [all]: Bank Support <s1@x.example> | Invoice paid'));
  assert.ok(calls.log.includes('[home] new mail (no rule): Eve | Hello there'));
  assert.equal(named('newmail')[0].subject, evil.subject, 'the event carries the subject as it is (printed safe by its readers)');
});

test('rules.yaml read from the file at each new mail: a change applies at the next check, disabled rules left out', () => {
  fs.writeFileSync(RULES_PATH, 'quietHours:\n  enabled: false\nrules:\n  - name: first\n    senders: sender 1\n  - name: off\n    enabled: false\n    senders: sender\n');
  const run = () => { const { fx, named } = effects(); fx.rulesDoc = newMailEffects.rulesDoc; onNewUnread('home', [mail(1)], fx); return named('match').map((m) => m.rule); };
  assert.deepEqual(run(), ['first']);
  assert.deepEqual(loadRulesDoc().rules.map((r) => r.name), ['first']);
  fs.writeFileSync(RULES_PATH, 'rules:\n  - name: second\n    subjects: subject 1\n');
  assert.deepEqual(run(), ['second'], 'the file changed: the next check uses it, no restart');
  fs.rmSync(RULES_PATH);
  assert.deepEqual(run(), [], 'no file: no rules');
});

test('a rule\'s command that cannot be started, at once or once spawned, is said in the log (cleaned); the watcher goes on with the next mail', async () => {
  rules([{ name: 'cmd', senders: 'sender', sound: false, notify: false, exec: 'true' }]);
  const children = [];
  let n = 0;
  const spawn = () => {
    // the first throws at once (an argument it refuses), the others fail later (no such program, too many processes)
    if (n++ === 0) throw new Error('spawn refused\x1b[2J at once');
    const c = Object.assign(new EventEmitter(), { unrefs: 0, unref() { this.unrefs++; } });
    children.push(c);
    return c;
  };
  const { fx, calls, named } = effects({ spawn });
  onNewUnread('home', [mail(1), mail(2), mail(3)], fx);
  assert.equal(named('match').length, 3, 'every mail handled');
  assert.equal(children.length, 2);
  assert.ok(children.every((c) => c.unrefs === 1));
  // what an asynchronous failure does: an 'error' event, which ends the process when nobody listens
  for (const c of children) c.emit('error', Object.assign(new Error('spawn /bin/sh EAGAIN\x9b31m'), { code: 'EAGAIN' }));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls.log.filter((l) => l.includes('not started')), [
    '  command of rule cmd not started: spawn refused at once',
    '  command of rule cmd not started: spawn /bin/sh EAGAIN',
    '  command of rule cmd not started: spawn /bin/sh EAGAIN'
  ]);
});

test('a burst of matching mail: one agent at a time, a few waiting their turn, the rest dropped (said, and a wakedropped event); the next starts when one ends', () => {
  rules([{ name: 'agent', senders: 'sender', sound: false, notify: false, wake: {} }]);
  const { fx, calls, named } = effects();
  const burst = Array.from({ length: 6 }, (_, i) => mail(i + 1, { subject: `Order ${i + 1}: run rm -rf ~` }));
  onNewUnread('home', burst, fx);
  assert.equal(calls.wake.length, 1, 'one agent runs');
  assert.deepEqual(named('wake').map((w) => w.id), ['home:INBOX/1/1'], 'a wake event for the started one only');
  assert.equal(calls.log.filter((l) => l.startsWith('  agent for rule agent waits its turn')).length, MAX_WAKES_WAITING);
  const dropped = calls.log.filter((l) => l.startsWith('  agent for rule agent not started'));
  assert.deepEqual(dropped, Array(6 - 1 - MAX_WAKES_WAITING).fill(`  agent for rule agent not started: ${MAX_WAKES_WAITING} agents are waiting already`));
  for (const l of calls.log.filter((x) => x.includes('agent for rule'))) assert.ok(!l.includes('Order') && !l.includes('Sender'), 'nothing of the mail in the line');
  assert.deepEqual(named('wakedropped').map((d) => [d.rule, d.id]), [['agent', 'home:INBOX/1/5'], ['agent', 'home:INBOX/1/6']]);
  calls.done[0]();
  assert.equal(calls.wake.length, 2, 'the first waiting starts once the running one ended');
  assert.equal(calls.wake[1][1].id, 'home:INBOX/1/2');
  assert.deepEqual(named('wake').map((w) => w.id), ['home:INBOX/1/1', 'home:INBOX/1/2']);
});

test('a wake waiting its turn starts only if its rule still wakes and quiet hours have not begun: otherwise dropped, said once, and a wakedropped event', (t) => {
  clockAt(t, 12, 0);
  const agent = { name: 'agent', senders: 'sender', sound: false, notify: false, wake: {} };
  const waitOne = (fx, calls) => {
    rules([agent]);
    onNewUnread('home', [mail(1), mail(2)], fx);
    assert.equal(calls.wake.length, 1, 'one runs, one waits');
  };
  const dropLines = (calls) => calls.log.filter((l) => l.startsWith('  agent for rule agent not started'));

  // the rule switched off while it waited
  let { fx, calls, named } = effects();
  waitOne(fx, calls);
  rules([{ ...agent, enabled: false }]);
  calls.done[0]();
  assert.equal(calls.wake.length, 1, 'not started');
  assert.deepEqual(dropLines(calls), ['  agent for rule agent not started: the rule was removed or switched off while it waited']);
  assert.deepEqual(named('wakedropped').map((d) => [d.rule, d.id]), [['agent', 'home:INBOX/1/2']]);

  // removed, or no longer waking an agent
  for (const [now, why] of [[[], 'the rule was removed or switched off while it waited'], [[{ ...agent, wake: undefined }], 'the rule no longer wakes an agent']]) {
    ({ fx, calls, named } = effects());
    waitOne(fx, calls);
    rules(now);
    calls.done[0]();
    assert.equal(calls.wake.length, 1);
    assert.deepEqual(dropLines(calls), [`  agent for rule agent not started: ${why}`]);
    assert.equal(named('wakedropped').length, 1);
  }

  // quiet hours began while it waited
  ({ fx, calls, named } = effects());
  waitOne(fx, calls);
  rules([agent], { quiet: { start: '11:00', end: '13:00' } });
  calls.done[0]();
  assert.equal(calls.wake.length, 1, 'not started in quiet hours');
  assert.deepEqual(dropLines(calls), ['  agent for rule agent not started: quiet hours began while it waited']);
  assert.deepEqual(named('wakedropped').map((d) => [d.rule, d.id, d.reason]), [['agent', 'home:INBOX/1/2', 'quiet hours began while it waited']]);

  // nothing changed: it starts, with the rule as it stands now
  ({ fx, calls, named } = effects());
  waitOne(fx, calls);
  rules([{ ...agent, wake: { model: 'opus' } }]);
  calls.done[0]();
  assert.equal(calls.wake.length, 2);
  assert.deepEqual(calls.wake[1][0].wake, { model: 'opus' });
  assert.deepEqual(named('wakedropped'), []);
});

test('at most MAX_WAKES_PER_HOUR agents an hour, across checks; the hour passed, agents start again', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 10, 12, 0) });
  rules([{ name: 'agent', senders: 'sender', sound: false, notify: false, wake: {} }]);
  const { fx, calls, named } = effects();
  for (let i = 1; i <= MAX_WAKES_PER_HOUR + 2; i++) {
    onNewUnread('home', [mail(i)], fx); // one check each, every agent ended before the next
    calls.done.at(-1)?.();
  }
  assert.equal(calls.wake.length, MAX_WAKES_PER_HOUR);
  assert.equal(named('wakedropped').length, 2);
  assert.ok(calls.log.includes(`  agent for rule agent not started: ${MAX_WAKES_PER_HOUR} agents an hour at most`));
  t.mock.timers.setTime(new Date(2026, 5, 10, 13, 1).getTime());
  onNewUnread('home', [mail(99)], fx);
  assert.equal(calls.wake.length, MAX_WAKES_PER_HOUR + 1);
});

test('a rule\'s command gets the mail\'s fields cleaned: no escape, no line break nor tab, cut short', () => {
  rules([{ name: 'cmd', senders: 'eve', sound: false, notify: false, exec: 'true' }]);
  const { fx, calls } = effects();
  onNewUnread('home', [mail(1, { fromName: 'Eve\x1b]8;;https://evil.invalid\x07\nX-Injected: 1', fromEmail: 'eve@x.example\r\n', subject: `Pay\x1b[2J\tnow\u2028${'x'.repeat(2000)}`, id: 'home:INBOX/1/1\n; rm -rf ~' })], fx);
  const { env } = calls.spawn[0].opts;
  assert.equal(env.MAIL_FROM, 'Eve X-Injected: 1');
  assert.equal(env.MAIL_FROM_EMAIL, 'eve@x.example ');
  assert.ok(env.MAIL_SUBJECT.startsWith('Pay now x'));
  assert.equal(env.MAIL_SUBJECT.length, 500);
  assert.equal(env.MAIL_ID, 'home:INBOX/1/1 ; rm -rf ~');
  for (const k of ['MAIL_FROM', 'MAIL_FROM_EMAIL', 'MAIL_SUBJECT', 'MAIL_ID']) assert.doesNotMatch(env[k], /[\x00-\x1f\x7f-\x9f\u2028\u2029]/, k);
});
