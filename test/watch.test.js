// The mail watched by mailcore's watcher (watchMail and stopOnSignals in src/watch.js): the options the watcher is
// made with, where each of its events goes, a start with no account, a stop on a signal; and, with the real watcher
// over a stand-in client, a new mail announced once, failing checks, a rejected sign-in. Every effect is a stand-in
// that notes its call; no notification, sound or mail server is reached (a throwaway home; the programs that would
// show or play anything are stand-ins first on the PATH).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { sandboxPath, assertStandIns, ALERTS, ALERT_PROGRAMS, REFUSE, REFUSED } from './support/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-watch-'));
process.env.HOME = home;
process.env.DAYWATCH_HOME = path.join(home, 'dwhome');
process.env.DAYWATCH_SECRETS = 'file';
// a PATH made from scratch (test/support/harness.mjs): the alerts' stand-ins, checked to be what runs
process.env.PATH = sandboxPath(home, [ALERTS]);
assertStandIns(process.env.PATH, Object.fromEntries([...ALERT_PROGRAMS.map((p) => [p, ALERTS]), ...REFUSED.map((p) => [p, REFUSE])]));
process.env.DW_ALERTS_LOG = path.join(home, 'alerts.log');
const dir = process.env.DAYWATCH_HOME;
fs.mkdirSync(dir, { recursive: true });
const CONFIG = {
  pollSeconds: 30,
  accounts: {
    // mail only (its calendar not watched), no push, no cache: the checks alone
    work: { provider: 'ews', host: 'https://mail.example.invalid', streaming: false, cache: { enabled: false }, calendar: { watch: false }, credentials: { source: 'env', env: 'DW_NEVER_SET' } },
    // a calendar only
    cal: { provider: 'caldav', email: 'me@cal.invalid', server: 'https://cal.example.invalid', calendar: { remindMinutes: [10] }, credentials: { source: 'env', env: 'DW_NEVER_SET' } }
  }
};
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(CONFIG));

const { loadState, saveState } = await import('../src/config.js');
const { core } = await import('../src/core.js');
const { watchMail, watchEffects, stopOnSignals, log } = await import('../src/watch.js');
const { rulesDocOf } = await import('../src/rules-doc.js');
const { isAuthError } = await import('mailcore');
test.after(() => { fs.rmSync(home, { recursive: true, force: true }); });

const T0 = Date.now();
const mail = (n, extra = {}) => ({ id: `work:AAk${n}`, account: 'work', subject: `Subject ${n}`, fromName: `Sender ${n}`, fromEmail: `s${n}@x.example`, received: new Date(T0 - (10 - n) * 60e3).toISOString(), isRead: false, conversationId: `c${n}`, messageId: `<${n}@x>`, ...extra });
const event = (n, extra = {}) => ({ id: `ev${n}`, subject: `Meeting ${n}`, start: new Date(T0 + n * 86400e3).toISOString(), end: new Date(T0 + n * 86400e3 + 3600e3).toISOString(), allDay: false, location: '', organizerName: 'Ann', organizerEmail: 'ann@x.example', isMeeting: true, isCancelled: false, myResponse: 'NotResponded', changeKey: `k${n}`, ...extra });

/** A stand-in watcher: an EventEmitter with start and stop, noting their calls. */
function standInWatcher() {
  const w = new EventEmitter();
  Object.assign(w, { starts: 0, stops: 0, start: async () => { w.starts++; return w; }, stop: () => { w.stops++; } });
  return w;
}

/** Stand-ins for every effect of watchMail, noting their calls; `watcher` makes the watcher (a stand-in by default). */
function effects({ watcher = null, quiet = false, rules = [], c = { standIn: 'core' } } = {}) {
  const calls = { made: [], emit: [], notify: [], sound: [], log: [], mail: [], checks: [] };
  const w = standInWatcher();
  const fx = {
    core: c,
    watcher: (cc, opts) => { calls.made.push({ core: cc, opts }); return watcher ? watcher(cc, opts) : w; },
    emit: (name, data) => { calls.emit.push([name, data]); },
    notifyMac: (title, body) => { calls.notify.push([title, body]); },
    noteCheck: (account) => { calls.checks.push(account); },
    newMail: {
      rulesDoc: () => rulesDocOf({ rules }),
      emit: (name, data) => { calls.mail.push([name, data]); },
      playSound: (s) => { calls.sound.push(s); },
      notifyMac: (title, body) => { calls.notify.push([title, body]); },
      wakeAgent: () => { throw new Error('no agent in tests'); },
      fetch: () => { throw new Error('no request in tests'); },
      spawn: () => { throw new Error('no command in tests'); },
      log: (l) => { calls.log.push(l); }
    },
    calendar: {
      settings: () => ({}),
      quiet: () => quiet,
      playSound: (s) => { calls.sound.push(s); },
      notifyMac: (title, body) => { calls.notify.push([title, body]); }
    },
    log: (l) => { calls.log.push(String(l)); }
  };
  return { fx, calls, w };
}

test('the watcher: one, over the core, with the cache kept in step, a kept connection, the gate and the snapshots in daywatch\'s home', () => {
  const { fx, calls, w } = effects();
  assert.equal(watchMail(CONFIG, fx), w);
  assert.equal(calls.made.length, 1);
  const { core: c, opts } = calls.made[0];
  assert.equal(c, fx.core);
  assert.deepEqual(opts.accounts, ['work', 'cal']);
  assert.equal(opts.pollSeconds, 30);
  assert.equal(opts.cache, true);
  assert.equal(opts.sync, true);
  assert.equal(opts.keepConnection, true);
  assert.equal(opts.onBody, undefined, 'no hook on bodies');
  assert.equal(w.starts, 1, 'started, once');
  // the gate: daywatch's own (src/auth-gate.js), one per account, open at the start and noted in state.json
  const gate = opts.authGate('work');
  assert.deepEqual(['blocked', 'ok', 'failed'].map((k) => typeof gate[k]), ['function', 'function', 'function']);
  assert.equal(gate.blocked(), false);
  assert.ok(!loadState().auth?.work, 'a restarted watcher starts unpaused');
  // the snapshot: <home>/calendar-<account>.json
  const file = path.join(dir, 'calendar-snap.json');
  const store = opts.calendarSnapshot('snap');
  assert.deepEqual(store.load(), { baselined: false, events: {}, fired: {} }, 'none yet: an empty one');
  fs.writeFileSync(file, JSON.stringify({ baselined: true, events: { e: { id: 'e' } }, fired: {} }));
  assert.deepEqual(store.load().events, { e: { id: 'e' } });
  store.save({ baselined: true, events: {}, fired: { 'e|5': 1 } });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).fired, { 'e|5': 1 });
  fs.rmSync(file);
  // the log: the calendar's lines without the titles of events
  opts.log('[cal] calendar created: Dentist (2026-12-01T10:00:00Z)');
  assert.equal(calls.log.at(-1), '[cal] calendar created');
  opts.log('[cal] reminder (10 min): Dentist');
  assert.equal(calls.log.at(-1), '[cal] reminder (10 min)');
});

test('mail goes to onNewUnread with what it carries; fresh (read mail too) sets nothing off', () => {
  const { fx, calls, w } = effects();
  watchMail(CONFIG, fx);
  w.emit('fresh', { account: 'work', items: [mail(1, { isRead: true }), mail(2)] });
  assert.deepEqual(calls.mail, []);
  w.emit('mail', { account: 'work', items: [mail(2)] });
  assert.deepEqual(calls.mail, [['newmail', { id: 'work:AAk2', account: 'work', from: 'Sender 2', fromEmail: 's2@x.example', subject: 'Subject 2', received: mail(2).received, rule: null }]]);
  assert.ok(calls.log.includes('[work] new mail (no rule): Sender 2 | Subject 2'));
});

test('mailchanged, drafts and stream go to the bus', () => {
  const { fx, calls, w } = effects();
  watchMail(CONFIG, fx);
  w.emit('mailchanged', { account: 'work', changed: 2 });
  w.emit('mailchanged', { account: 'work', gone: 1 });
  w.emit('mailchanged', { account: 'home', read: 1, flagged: 0, gone: 0, added: 3 });
  w.emit('drafts', { account: 'home' });
  w.emit('stream', { account: 'home', state: 'connected', streaming: 'connected' });
  assert.deepEqual(calls.emit, [
    ['mailchanged', { account: 'work', changed: 2 }],
    ['mailchanged', { account: 'work', gone: 1 }],
    ['mailchanged', { account: 'home', read: 1, flagged: 0, gone: 0, added: 3 }],
    ['drafts', { account: 'home' }],
    ['stream', { account: 'home', state: 'connected' }]
  ]);
});

test('failing checks: the desktop is told at the third in a row, not for a rejected sign-in (the gate tells), and again after a check passed', () => {
  const { fx, calls, w } = effects();
  watchMail(CONFIG, fx);
  const error = new Error('connect ECONNREFUSED');
  for (const failures of [1, 2]) w.emit('failure', { account: 'work', error, failures });
  assert.deepEqual(calls.notify, []);
  w.emit('failure', { account: 'work', error, failures: 3 });
  assert.deepEqual(calls.notify, [['daywatch ⚠️', 'work: mail checks are failing: connect ECONNREFUSED']]);
  w.emit('failure', { account: 'work', error, failures: 4 });
  assert.equal(calls.notify.length, 1, 'once per run of failures');
  for (const failures of [1, 2, 3]) w.emit('failure', { account: 'work', error, failures });
  assert.equal(calls.notify.length, 2);
  const rejected = Object.assign(new Error('401 Unauthorized'), { code: 'MAIL_AUTH' });
  assert.ok(isAuthError(rejected));
  w.emit('failure', { account: 'work', error: rejected, failures: 3 });
  assert.equal(calls.notify.length, 2);
  // a server's words with escapes in them: cleaned
  w.emit('failure', { account: 'work', error: new Error('bad \x1b]52;c;eA==\x07answer'), failures: 3 });
  assert.equal(calls.notify.at(-1)[1], 'work: mail checks are failing: bad answer');
});

test('calendar changes and reminders: on the bus; invitations, cancellations and reminders on the desktop, not in quiet hours', () => {
  const { fx, calls, w } = effects();
  watchMail(CONFIG, fx);
  const created = event(1);
  const updated = event(2, { subject: 'Moved' });
  w.emit('calendar', { account: 'cal', changes: [{ action: 'created', event: created, loud: true }, { action: 'updated', event: updated, previous: { start: 'x' }, loud: false }, { action: 'cancelled', event: event(3), loud: true }] });
  assert.deepEqual(calls.emit.map(([n, d]) => [n, d.action, d.account, d.id, d.quiet, d.previous]), [['calendar', 'created', 'cal', 'ev1', false, undefined], ['calendar', 'updated', 'cal', 'ev2', false, { start: 'x' }], ['calendar', 'cancelled', 'cal', 'ev3', false, undefined]]);
  assert.deepEqual(calls.sound, ['ding'], 'one sound per refresh');
  assert.deepEqual(calls.notify.map(([t, b]) => [t, b.split('\n')[0]]), [['📅 New invitation', 'Meeting 1'], ['📅 Cancelled', 'Meeting 3']]);
  w.emit('reminder', { account: 'cal', minutes: 10, ...event(4, { location: 'Room 2' }) });
  assert.deepEqual(calls.emit.at(-1)[0], 'reminder');
  assert.equal(calls.emit.at(-1)[1].quiet, false);
  assert.equal(calls.emit.at(-1)[1].id, 'ev4');
  assert.equal(calls.notify.at(-1)[0], '⏰ In 10 min: Meeting 4');
  assert.ok(calls.notify.at(-1)[1].endsWith('\nRoom 2'));
  assert.equal(calls.sound.length, 2);
  // an event's title and place with escapes: cleaned on the desktop
  w.emit('reminder', { account: 'cal', minutes: 5, ...event(5, { subject: 'Call\x1b[2J now', location: 'Room\x9b31m 3' }) });
  assert.equal(calls.notify.at(-1)[0], '⏰ In 5 min: Call now');
  assert.ok(calls.notify.at(-1)[1].endsWith('\nRoom 3'));

  const q = effects({ quiet: true });
  watchMail(CONFIG, q.fx);
  q.w.emit('calendar', { account: 'cal', changes: [{ action: 'created', event: created, loud: true }] });
  q.w.emit('reminder', { account: 'cal', minutes: 10, ...event(4) });
  assert.deepEqual(q.calls.emit.map(([n, d]) => [n, d.quiet]), [['calendar', true], ['reminder', true]]);
  assert.deepEqual([q.calls.notify, q.calls.sound], [[], []], 'quiet hours: on the bus only');
});

test('no account: the watcher is made and started all the same, over nothing (the real one resolves at once)', async () => {
  const { fx, calls, w } = effects();
  watchMail({ pollSeconds: 30, accounts: {} }, fx);
  assert.deepEqual(calls.made[0].opts.accounts, []);
  assert.equal(w.starts, 1);
  let real;
  const r = effects({ c: core, watcher: (cc, opts) => (real = watchEffects.watcher(cc, opts)) });
  const saved = fs.readFileSync(path.join(dir, 'config.json'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ accounts: {} }));
  try {
    watchMail({ pollSeconds: 30, accounts: {} }, r.fx);
    assert.equal(await real.start(), real);
    assert.ok(r.calls.log.includes('no accounts to watch'));
    real.stop();
  } finally { fs.writeFileSync(path.join(dir, 'config.json'), saved); }
});

test('SIGTERM: the watcher stopped, the bus closed, and out', () => {
  const before = { SIGINT: process.listeners('SIGINT').length, SIGTERM: process.listeners('SIGTERM').length };
  const done = [];
  const parts = { bus: { close: () => done.push('bus') }, watcher: null };
  stopOnSignals(parts, (code) => done.push(`exit ${code}`));
  parts.watcher = { stop: () => done.push('watcher') }; // (made after the handlers: read when the signal comes)
  try {
    process.emit('SIGTERM');
    assert.deepEqual(done, ['watcher', 'bus', 'exit 0']);
    process.emit('SIGINT');
    assert.deepEqual(done.slice(3), ['watcher', 'bus', 'exit 0']);
  } finally {
    for (const sig of ['SIGINT', 'SIGTERM']) for (const l of process.listeners(sig).slice(before[sig])) process.off(sig, l);
  }
});

test('the watcher\'s log: one line per entry, its escapes removed (mailcore\'s lines may hold a subject)', (t) => {
  const lines = [];
  t.mock.method(console, 'log', (l) => { lines.push(l); });
  log('[work] body cache failed for Pay\x1b[2J now\x9d52;c;eA==\x9c: no\nanswer');
  assert.match(lines[0], /^\[\d{4}-\d\d-\d\dT[^\]]+\] \[work\] body cache failed for Pay now: no · answer$/);
});

/** The core over a stand-in client: what the watcher asks of a server is answered here; the rest is daywatch's core. */
function standInCore(client) {
  const c = Object.create(core);
  c.withClient = async (_account, fn) => fn(client);
  c.client = async () => client;
  c.stream = async () => { throw new Error('no push in tests'); };
  return c;
}

/** The real watcher, its first checks waited for (`first`). */
const realWatcher = (holder) => (cc, opts) => { const w = watchEffects.watcher(cc, opts); const start = w.start.bind(w); w.start = () => (holder.first = start()); holder.w = w; return w; };
const WORK = { ...CONFIG, accounts: { work: CONFIG.accounts.work } };

test('the real watcher: a first check sets the baseline, a new unread mail is announced exactly once, its escapes kept off the desktop and the log', async () => {
  saveState({ seenIds: [], baselined: false });
  const inbox = [mail(2, { isRead: true }), mail(1)];
  const client = { findInbox: async () => inbox.slice(), close: async () => {} };
  const holder = {};
  const { fx, calls } = effects({ c: standInCore(client), watcher: realWatcher(holder), rules: [{ name: 'boss', senders: 'boss' }] });
  watchMail(WORK, fx);
  await holder.first;
  try {
    assert.deepEqual(calls.mail, [], 'the first check only sets the baseline');
    assert.ok(calls.log.includes('[work] baseline set: 2 items'));
    assert.ok(loadState().lastPollAt >= T0, 'lastPollAt noted: the cache may answer');
    inbox.unshift(mail(5, { isRead: true }), mail(4, { fromName: 'The Boss\x1b[8m', subject: 'Pay\x1b]8;;https://evil.invalid\x07 now‮' }));
    await holder.w.check('work');
    assert.deepEqual(calls.mail.map(([n, d]) => [n, d.id, d.rule ?? null]), [['newmail', 'work:AAk4', 'boss'], ['match', 'work:AAk4', 'boss']]);
    assert.deepEqual(calls.notify, [['📬 The Boss', 'Pay now']]);
    assert.ok(calls.log.includes('[work] MATCH [boss]: The Boss <s4@x.example> | Pay now'));
    await holder.w.check('work');
    assert.equal(calls.mail.length, 2, 'and not again at the next check');
  } finally { holder.w.stop(); }
});

test('failing checks with the real watcher: one notification at the third in a row; a rejected sign-in pauses the account and says so once', async () => {
  saveState({ seenIds: ['work:AAk1'], seenMessageIds: ['<1@x>'], baselined: true, baselinedAccounts: { work: true }, lastPollAt: T0 });
  let fail = new Error('connect ECONNREFUSED');
  const client = { findInbox: async () => { if (fail) throw fail; return [mail(1)]; }, close: async () => {} };
  const holder = {};
  const { fx, calls } = effects({ c: standInCore(client), watcher: realWatcher(holder) });
  watchMail(WORK, fx);
  await holder.first;
  try {
    await holder.w.check('work');
    assert.deepEqual(calls.notify, [], 'not at the first two');
    await holder.w.check('work');
    assert.deepEqual(calls.notify, [['daywatch ⚠️', 'work: mail checks are failing: connect ECONNREFUSED']]);
    await holder.w.check('work');
    assert.equal(calls.notify.length, 1, 'not again at the fourth');
    fail = Object.assign(new Error('Invalid credentials'), { code: 'MAIL_AUTH' });
    await holder.w.check('work');
    assert.ok(calls.log.some((l) => /^\[work\] sign-in rejected \(1×\)/.test(l)), 'the gate paused the account');
    assert.deepEqual(calls.notify.at(-1), ['daywatch ⚠️ sign-in rejected', 'work: checks paused. Update the environment variable DW_NEVER_SET. Then run daywatch test to retry at once.']);
    assert.equal(loadState().auth.work.failures, 1, 'noted in state.json');
    const asked = calls.log.length;
    await holder.w.check('work');
    assert.equal(calls.log.length, asked, 'paused: not checked');
  } finally { holder.w.stop(); }
});

test('the watcher\'s log keeps no title of an event, even one of several lines', async () => {
  const { untitled } = await import('../src/calendar-alerts.js');
  const lines = [];
  const l = untitled((x) => lines.push(x));
  l('[cal] calendar created: Lunch\nSECRET second line (2026-12-01T10:00:00Z)');
  l('[cal] reminder (10 min): Board\r\nSECRET agenda');
  l('[cal] calendar updated: \nSECRET');
  assert.deepEqual(lines, ['[cal] calendar created', '[cal] reminder (10 min)', '[cal] calendar updated']);
});

test('cache freshness: only with a watcher running, and a check of each account within the window; one noted in the future (a clock set back) is not fresh', async () => {
  const { cacheFresh } = await import('../src/core.js');
  const now = Date.now();
  const state = (checks) => ({ accountChecks: checks });
  const fresh = (accounts, checks, running = true) => cacheFresh(accounts, { running, state: state(checks), now, pollSeconds: 30 });
  assert.equal(fresh(['work'], { work: now - 1000 }), true);
  assert.equal(fresh(['work'], { work: now - 1000 }, false), false, 'no watcher');
  assert.equal(fresh(['work'], { work: now - 90_000 }), false, 'past 3× pollSeconds');
  assert.equal(fresh(['work', 'home'], { work: now - 1000 }), false, 'one account never checked');
  assert.equal(fresh(['work'], { work: now + 3600e3 }), false, 'in the future');
  assert.equal(fresh(['work'], { work: now + 1 }), false);
  assert.equal(fresh(['work'], { work: now }), true);
});
