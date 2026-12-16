// The interactive inbox (`daywatch ui`, src/ui/), rendered by Ink in this process on a stand-in terminal
// (test/support/ink-terminal.mjs) and driven with key presses, over daywatch's mailcore instance with the stand-in
// client of test/support/stub-core.mjs (no server) and, for the live tests, a real event bus of this throwaway home.
// What reaches the screen is read from the frames Ink draws; what was asked of the servers, from the calls noted. The
// command itself (no terminal, --help) is run as daywatch is run. A stand-in editor and a stand-in browser opener
// (test/support/browser/) are used: nothing is opened, nothing is sent anywhere.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { bench, assertStandIns } from './support/harness.mjs';
import { Screen, Keyboard, KEY, until } from './support/ink-terminal.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const b = bench('dw-ui-');
const BROWSER_LOG = path.join(b.home, 'browser.log');
// this process is daywatch here: its home, the stand-in client, colours off, the stand-in browser first on the PATH
// (the bench's PATH is made from scratch: test/support/harness.mjs)
const BROWSER = path.join(here, 'support', 'browser');
Object.assign(process.env, b.env, { FORCE_COLOR: '0', DW_BROWSER_LOG: BROWSER_LOG, PATH: `${BROWSER}${path.delimiter}${b.env.PATH}`, DW_TEST_SECRET_PW: 'hunter2' });
assertStandIns(process.env.PATH, { open: BROWSER, 'xdg-open': BROWSER });
await import('./support/stub-core.mjs');
const { startUi } = await import('../src/ui/run.js');
const { startEventServer, EVENTS_SOCK } = await import('../src/events.js');
const core = await import('../src/core.js');
const { openableUrl } = await import('../src/ui/message.js');
const { CONFIRM_ARM_MS } = await import('../src/ui/app.js');
const { width } = await import('../src/ui/text.js');
const { messageRow, columns } = await import('../src/ui/inbox.js');

test.after(() => b.done());
// an interface a failed test left open is ended (it would keep the process alive)
const opened = [];
test.afterEach(async () => {
  for (const ui of opened.splice(0)) if (!ui.finished) { ui.events.emit('SIGTERM'); await ui.done; }
});

const imap = (who, extra = {}) => ({ provider: 'imap', email: `me@${who}.example.invalid`, imap: { host: 'imap.example.invalid' }, smtp: { host: 'smtp.example.invalid' }, ...extra });
// work reads its password from DW_TEST_SECRET_PW (set in this process): nothing the interface starts may get it
const TWO = { work: imap('work', { credentials: { source: 'env', env: 'DW_TEST_SECRET_PW' } }), home: imap('home') };
const MESSAGES = {
  work: [
    { id: 'work:1', changeKey: 'c1', received: '2025-03-04T09:15:00Z', fromName: 'Alice Martin', fromEmail: 'alice@example.invalid', subject: 'Quarterly report', isRead: false, hasAttachments: true, messageId: '<q1@example.invalid>',
      to: [{ name: 'Me', email: 'me@work.example.invalid' }], cc: [{ name: 'Dan', email: 'dan@example.invalid' }], body: 'See the report.',
      html: '<p>See <a href="https://example.invalid/r">the report</a> or <a href="file:///etc/passwd">this</a> or <a href="javascript:alert(1)">that</a>.</p>',
      attachments: [{ id: 'a1', name: 'report.pdf', size: 2048, contentType: 'application/pdf', content: 'PDF-BYTES' }] },
    { id: 'work:9', folder: 'sent', received: '2025-03-04T10:00:00Z', fromName: 'Me', fromEmail: 'me@work.example.invalid', displayTo: 'Alice Martin', subject: 'Re: Quarterly report', inReplyTo: '<q1@example.invalid>', isRead: true, to: [], cc: [], body: 'thanks' }
  ],
  home: [
    { id: 'home:2', changeKey: 'c2', received: '2025-03-03T18:00:00Z', fromName: '', fromEmail: 'bob@example.invalid', subject: 'Dinner?', isRead: true, to: [{ email: 'me@home.example.invalid' }], cc: [], body: 'Tonight at eight?' }
  ]
};

function fresh(accounts = TWO, data = { messages: MESSAGES }) {
  b.accounts(accounts);
  b.fixture(data);
  fs.rmSync(BROWSER_LOG, { force: true });
}

/** The interface on a stand-in terminal: { screen, keys, events, done, frame(), see(re), press(k) }. */
function open({ columns = 110, rows = 30, debug = true, deps, stop } = {}) {
  const screen = new Screen({ columns, rows });
  const keys = new Keyboard();
  const events = new EventEmitter();
  const started = startUi({ stdin: keys, stdout: screen, stderr: new Screen(), events, interactive: true, debug, deps, stop });
  const frame = () => screen.frame();
  const see = (test, ms) => until(() => (typeof test === 'function' ? test(frame()) : test.test(frame())), { ms, what: () => frame() });
  const ui = { screen, keys, events, frame, see, press: (k) => keys.press(k), finished: false };
  ui.done = started.done.then((r) => { ui.finished = true; return r; });
  opened.push(ui);
  return ui;
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** A stand-in $EDITOR (a Node script): what `script` does with the file f. */
function editor(script) {
  const file = path.join(b.home, `editor-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `import fs from 'node:fs';\nconst f = process.argv[2];\n${script}\n`);
  process.env.EDITOR = `${JSON.stringify(process.execPath)} ${JSON.stringify(file)}`;
}
const rowOf = (frame, text) => frame.split('\n').find((l) => l.includes(text));
/** Once the confirmation on screen takes keys (CONFIRM_ARM_MS on screen with no key: its prompt no longer says to wait). */
const armed = async (ui) => { await pause(CONFIRM_ARM_MS); await ui.see((f) => !f.includes('(a moment…)')); };

test('the inbox lists the messages of every account, unread marked; moving, opening, going back', async () => {
  fresh();
  const ui = open();
  await ui.see(/Dinner\?/);
  const f = ui.frame();
  assert.match(f, /^daywatch all accounts {2}2 message\(s\) · from the servers/);
  assert.match(rowOf(f, 'Quarterly report'), /^● Mar 04 {2}2025 work Alice Martin +📎 Quarterly report/, 'unread: marked');
  assert.match(rowOf(f, 'Dinner?'), /^ {2}Mar 03 {2}2025 home bob@example\.invalid +Dinner\?/, 'read: not marked');
  assert.ok(!f.includes('Re: Quarterly report'), 'the inbox only (not Sent)');
  // down, open: the second message
  ui.press('j');
  await pause(50);
  ui.press(KEY.enter);
  await ui.see(/Tonight at eight\?/);
  assert.match(ui.frame(), /Subject: Dinner\?/);
  assert.match(ui.frame(), /From: +<bob@example\.invalid>/);
  // back, up, open: the first, its HTML as text with its links numbered
  ui.press('q');
  await ui.see((fr) => fr.includes('Dinner?') && !fr.includes('Tonight'));
  ui.press('k');
  await pause(50);
  ui.press(KEY.enter);
  await ui.see(/Links:/);
  const read = ui.frame();
  assert.match(read, /See the report\[1\] or this\[2\] or that\./, 'a javascript: link is given no number');
  assert.match(read, /\[1\] https:\/\/example\.invalid\/r/);
  assert.match(read, /\[2\] file:\/\/\/etc\/passwd/);
  assert.match(read, /📎 report\.pdf/);
  ui.press('q');
  await ui.see(/j\/k move · enter read/);
  ui.press('q');
  assert.equal((await ui.done).code, 0);
});

test('search: / with words lists what matches (subject, sender and body); esc clears it', async () => {
  fresh();
  const ui = open();
  await ui.see(/Dinner\?/);
  b.clearCalls();
  ui.press('/');
  await ui.see(/search: /);
  ui.press('dinner');
  await ui.see(/search: dinner/);
  ui.press(KEY.enter);
  await ui.see((f) => /· \/dinner {2}1 message\(s\)/.test(f));
  assert.ok(!ui.frame().includes('Quarterly report'));
  for (const c of b.calls('findInbox')) assert.deepEqual(c.args[0].text, ['dinner']);
  ui.press(KEY.escape);
  await ui.see((f) => f.includes('Quarterly report') && f.includes('Dinner?'));
  ui.press('q');
  await ui.done;
});

test('a thread: t in a message lists it, inbox and sent, oldest first; enter reads one, q goes back', async () => {
  fresh();
  const ui = open();
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  ui.press('t');
  await ui.see(/the thread, oldest first: 2 message\(s\)/);
  const f = ui.frame();
  assert.match(rowOf(f, 'Alice Martin'), /Mar 04 {2}2025 work Alice Martin +📎 Quarterly report/);
  assert.match(rowOf(f, 'me →'), /Mar 04 {2}2025 work me → Alice Martin/);
  ui.press('j');
  await pause(50);
  ui.press(KEY.enter);
  await ui.see(/thanks/);
  assert.match(ui.frame(), /Subject: Re: Quarterly report/);
  ui.press('q');
  await ui.see(/the thread, oldest first/);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('r on a row marks it read (or unread): the core is asked once, and the mark goes', async () => {
  fresh();
  const ui = open();
  await ui.see(/Quarterly report/);
  b.clearCalls();
  ui.press('r');
  await ui.see((f) => /^ {2}Mar 04/.test(rowOf(f, 'Quarterly report') || ''));
  await pause(200);
  assert.deepEqual(b.calls('markRead').map((c) => c.args), [['work:1', 'c1', true]]);
  ui.press('q');
  await ui.done;
});

test('a reply: written in $EDITOR, saved as a DRAFT at once, nothing sent; S asks, naming who it goes to, and sends only on Enter', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Thanks, reading it now.\\n' + fs.readFileSync(f, 'utf8'));");
  const ui = open();
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  b.clearCalls();
  ui.press('a');
  await ui.see(/Reply-all saved as a draft \(in your Drafts folder\): nothing was sent/);
  let f = ui.frame();
  assert.match(f, /│ {2}To: +alice@example\.invalid +│/);
  assert.match(f, /│ {2}Cc: +dan@example\.invalid +│/);
  assert.match(f, /Thanks, reading it now\./);
  assert.deepEqual(b.calls('draftReplyAll').map((c) => c.args.slice(0, 3)), [['work:1', 'c1', 'Thanks, reading it now.']]);
  assert.deepEqual(b.calls('sendItem'), [], 'nothing sent');
  assert.deepEqual(b.calls('createMessage'), []);
  // S: the question names the recipients, address first; anything but Enter sends nothing
  ui.press('S');
  await ui.see(/Send this reply-all now, to 2 people\?/);
  f = ui.frame();
  assert.match(f, /^ {2}2 recipient\(s\): 1 To, 1 Cc$/m);
  assert.match(f, /^ {2}To: {2}alice@example\.invalid {2}\(Alice Martin\)$/m);
  assert.match(f, /^ {2}Cc: {2}dan@example\.invalid {2}\(Dan\)$/m);
  assert.match(f, /Enter to send, Esc to cancel/);
  await armed(ui);
  ui.press('y');
  await ui.see(/not sent: the draft stays in your Drafts folder/);
  assert.deepEqual(b.calls('sendItem'), []);
  // S again, then Enter: sent, once
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ sent \(reply-all\) to alice@example\.invalid, dan@example\.invalid/);
  assert.deepEqual(b.calls('sendItem').map((c) => c.args), [['work:reply-1', 'rk']]);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a reply abandoned in the editor, killed, or left empty creates nothing', async () => {
  fresh();
  const ui = open({ columns: 400 }); // (what the editor said names the stand-in by its long path)
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  for (const [script, said] of [
    ["fs.writeFileSync(f, 'Half a reply\\n' + fs.readFileSync(f, 'utf8')); process.exit(3);", /the edit was abandoned \(.*exit status 3\): nothing was saved or sent/],
    ["fs.writeFileSync(f, 'Half a reply\\n' + fs.readFileSync(f, 'utf8')); process.kill(process.pid, 'SIGKILL');", /the edit was abandoned \(.*ended by SIGKILL\)/],
    ['/* closed unchanged */', /nothing was written below the template: nothing was saved or sent/]
  ]) {
    editor(script);
    b.clearCalls();
    ui.press('r');
    await ui.see(said);
    assert.deepEqual(b.calls('draftReply'), []);
    assert.deepEqual(b.calls('draftReplyAll'), []);
    assert.deepEqual(b.calls('sendItem'), []);
    assert.match(ui.frame(), /See the report/, 'back on the message');
  }
  ui.press('S');
  await ui.see(/no reply draft for this message here/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('live: with the watcher running, a new mail appears without a key; the status line says the watcher runs', async () => {
  fresh();
  const bus = await startEventServer();
  try {
    const ui = open();
    await ui.see((f) => f.includes('watcher ● running') && f.includes('Dinner?'));
    b.fixture({ messages: { ...MESSAGES, home: [{ id: 'home:5', changeKey: 'c5', received: '2025-03-05T08:00:00Z', fromName: 'Zed', fromEmail: 'zed@example.invalid', subject: 'Fresh news', isRead: false, to: [], cc: [], body: 'x' }, ...MESSAGES.home] } });
    bus.emit('newmail', { account: 'home', id: 'home:5', from: 'Zed', fromEmail: 'zed@example.invalid', subject: 'Fresh news' });
    await ui.see((f) => /^● Mar 05 {2}2025 home Zed +Fresh news/m.test(f), 5000);
    assert.match(ui.frame(), /📬 new \(home\): Zed — Fresh news/);
    ui.press('q');
    await ui.done;
  } finally {
    bus.close();
  }
});

test('no watcher: the status line says so and what it means; R lists again from the servers', async () => {
  fresh();
  const ui = open({ columns: 140 });
  await ui.see(/Dinner\?/);
  assert.match(ui.frame(), /○ no watcher runs: mail is read from the servers, every 30 s and on R, and nothing arrives live/);
  assert.match(ui.frame(), /work never checked {2}· {2}home never checked/);
  b.fixture({ messages: { ...MESSAGES, home: [{ id: 'home:6', received: '2025-03-06T08:00:00Z', fromName: 'Yan', fromEmail: 'yan@example.invalid', subject: 'Asked for', isRead: true, to: [], cc: [] }, ...MESSAGES.home] } });
  b.clearCalls();
  ui.press('R');
  await ui.see(/Asked for/);
  assert.ok(b.calls('findInbox').length >= 2, 'both accounts asked of their server');
  ui.press('q');
  await ui.done;
});

test('the status line: each account as daywatch status knows it, from the state file (last check, a paused sign-in)', async () => {
  fresh();
  const now = Date.now();
  fs.writeFileSync(path.join(b.dir, 'state.json'), JSON.stringify({ lastPollAt: now - 60e3, accountChecks: { work: now - 30e3 }, auth: { home: { since: now - 600e3, failures: 3, retryAt: now + 3600e3 } } }));
  const ui = open({ columns: 160 });
  await ui.see(/work checked 30s ago/);
  assert.match(ui.frame(), /home sign-in paused until \d\d:\d\d/);
  b.clearCalls();
  ui.press('q');
  await ui.done;
  fs.rmSync(path.join(b.dir, 'state.json'));
});

// --- text written by strangers -------------------------------------------------------

const HOSTILE = {
  id: 'work:7', changeKey: 'c7', received: '2025-03-04T11:00:00Z',
  fromName: 'Evil\x1b]52;c;ZXZpbA==\x07 Corp\r\nFAKE ROW 1', fromEmail: 'evil@example.invalid',
  subject: 'Pay\x1b[2J\x1b[H now\x1b]0;pwned\x07\nFAKE ROW 2\u202Egnp.exe', isRead: false, to: [], cc: [],
  html: '<p>Body\x1b[1A\x1b[2K one</p><p>\u202Etwo\x1b]0;title\x07</p><a href="https://ex.invalid/\u202E\x1b]8;;http://evil.invalid\x07x\nnext">go</a>',
  attachments: [{ id: 'a9', name: 'inv\x1b[31moice\u202E.pdf', size: 9, contentType: 'application/pdf', content: 'x' }], hasAttachments: true
};
const DIRTY = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;

test('hostile text: a subject, a sender, a body, a link and an attachment name holding escapes, line breaks and a bidi override reach the frame cleaned; a row stays one row, at its width', async () => {
  fresh(TWO, { messages: { work: [HOSTILE], home: MESSAGES.home } });
  const cols = 110;
  const ui = open({ columns: cols });
  await ui.see(/Pay/);
  let f = ui.frame();
  assert.doesNotMatch(f, DIRTY, 'no escape, control or bidirectional character in the frame');
  const row = rowOf(f, 'Pay');
  assert.match(row, /^● Mar 04 {2}2025 work Evil Corp FAKE ROW 1\s+📎 Pay now FAKE ROW 2gnp\.exe/, 'one row: the sender and the subject on it, their line breaks made spaces');
  assert.ok(!f.split('\n').some((l) => /^FAKE ROW/.test(l.trim())), 'no forged row');
  for (const l of f.split('\n')) assert.ok(width(l) <= cols, `within ${cols} cells: ${JSON.stringify(l)}`);
  // the row's pieces, measured on the cleaned text, fill the columns exactly
  const cw = columns(cols, ['work', 'home']);
  const r = messageRow(HOSTILE, cw);
  assert.equal(width(r.from), cw.fromW);
  assert.equal(width(r.subject), cw.subjW);
  // read: the body, the header, the link's target and the attachment's name cleaned
  ui.press(KEY.enter);
  await ui.see(/Links:/);
  f = ui.frame();
  assert.doesNotMatch(f, DIRTY);
  assert.match(f, /Subject: Pay now FAKE ROW 2gnp\.exe/);
  assert.match(f, /Body one/);
  assert.match(f, /📎 invoice\.pdf/);
  assert.match(f, /\[1\] https:\/\/ex\.invalid\/xnext/);
  for (const l of f.split('\n')) assert.ok(width(l) <= cols, `within ${cols} cells: ${JSON.stringify(l)}`);
  // the link: what would be opened is shown, cleaned, and asked
  ui.press('o');
  await ui.see(/open link #: 1/);
  ui.press(KEY.enter);
  await ui.see(/Open link \[1\] in the browser\?/);
  assert.match(ui.frame(), /^ {2}https:\/\/ex\.invalid\/xnext$/m, 'the address the URL parser reads, cleaned');
  assert.doesNotMatch(ui.frame(), DIRTY);
  await armed(ui);
  ui.press('n');
  await ui.see(/not opened/);
  assert.equal(fs.existsSync(BROWSER_LOG), false, 'nothing opened');
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('hostile text in the calendar: a title, a location and an organizer cleaned in the agenda and the event; a row stays one row', async () => {
  const EWS = { provider: 'ews', host: 'https://mail.example.invalid' };
  const start = new Date(Date.now() + 3600e3);
  start.setUTCMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 1800e3);
  const ev = { id: 'cal:e1', changeKey: 'k1', subject: 'Standup\x1b[2J\x1b]0;x\x07\nFAKE EVENT\u202Etxt', location: 'Room\x1b[31m 4\u2066', start: start.toISOString(), end: end.toISOString(), isMeeting: true, organizerName: 'Org\x1b]52;c;eA==\x07anizer', organizerEmail: 'org@example.invalid', myResponse: 'NoResponseReceived', showAs: 'Busy', body: 'Agenda\x1b[H\nline two' };
  fresh({ cal: EWS }, { messages: {}, events: { cal: [ev] }, calendars: { cal: [] } });
  const cols = 100;
  const ui = open({ columns: cols });
  await ui.see(/daywatch cal/);
  ui.press('c');
  await ui.see(/Standup/);
  let f = ui.frame();
  assert.doesNotMatch(f, DIRTY);
  assert.match(rowOf(f, 'Standup'), /! \d\d:\d\d–\d\d:\d\d +cal Standup FAKE EVENTtxt · Room 4/);
  assert.ok(!f.split('\n').some((l) => /^FAKE EVENT/.test(l.trim())));
  for (const l of f.split('\n')) assert.ok(width(l) <= cols, JSON.stringify(l));
  ui.press(KEY.enter);
  await ui.see(/Organizer:/);
  f = ui.frame();
  assert.doesNotMatch(f, DIRTY);
  assert.match(f, /Subject: +Standup FAKE EVENTtxt/);
  assert.match(f, /Organizer: Organizer <org@example\.invalid>/);
  assert.match(f, /Agenda\n/);
  // answering asks first, naming the organizer's address; n answers nothing
  ui.press('y');
  await ui.see(/Accept “Standup FAKE EVENTtxt”\?/);
  assert.match(ui.frame(), /This answers the organizer by mail:\n {2}Organizer: org@example\.invalid {2}\(Organizer\)/);
  await armed(ui);
  ui.press('n');
  await ui.see(/not answered/);
  assert.deepEqual(b.calls('respondToEvent'), []);
  ui.press('q');
  await ui.see(/c\/esc inbox/);
  ui.press('q');
  await ui.done;
});

test('the agenda filled while it is on screen: Enter, pressed on the first frame that shows the event, opens it', async () => {
  // the selection is chosen in an effect that runs after that frame is drawn: a key pressed in between acts on the row
  // drawn (it once acted on the day's row above, and nothing opened)
  const release = path.join(b.dir, 'release-events');
  fs.rmSync(release, { force: true });
  const start = new Date(Date.now() + 3600e3);
  start.setUTCMinutes(0, 0, 0);
  const ev = { id: 'cal:e1', changeKey: 'k1', subject: 'Standup', start: start.toISOString(), end: new Date(start.getTime() + 1800e3).toISOString(), isMeeting: true, organizerName: 'Organizer', organizerEmail: 'org@example.invalid', myResponse: 'NoResponseReceived', showAs: 'Busy', body: 'Agenda' };
  fresh({ cal: { provider: 'ews', host: 'https://mail.example.invalid' } }, { messages: {}, events: { cal: [ev] }, calendars: { cal: [] }, eventsHeld: true });
  try {
    const ui = open();
    await ui.see(/daywatch cal/);
    ui.press('c');
    await ui.see(/c\/esc inbox/);
    assert.doesNotMatch(ui.frame(), /Standup/, 'the agenda on screen before its events');
    // Enter pressed as soon as the frame that shows the event is written (before anything else runs)
    const write = ui.screen.write.bind(ui.screen);
    let pressed = false;
    ui.screen.write = (data, cb) => {
      const r = write(data, cb);
      if (!pressed && /Standup/.test(ui.screen.frame())) { pressed = true; queueMicrotask(() => ui.press(KEY.enter)); }
      return r;
    };
    fs.writeFileSync(release, '');
    await ui.see(/Organizer:/);
    assert.ok(pressed);
    ui.press('q');
    await ui.see(/c\/esc inbox/);
    ui.press('q');
    await ui.done;
  } finally { fs.rmSync(release, { force: true }); }
});

// --- links ----------------------------------------------------------------------------

test('a link: the confirmation shows the real target; Enter opens it with the browser in the cleaned environment; file: and javascript: are refused', async () => {
  fresh();
  const ui = open();
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/Links:/);
  ui.press('o');
  await ui.see(/open link #: /);
  ui.press('1');
  ui.press(KEY.enter);
  await ui.see(/Open link \[1\] in the browser\?/);
  assert.match(ui.frame(), /^ {2}Site: https:\/\/example\.invalid$/m);
  assert.match(ui.frame(), /^ {2}https:\/\/example\.invalid\/r$/m);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/opened \[1\] https:\/\/example\.invalid\/r/);
  await until(() => fs.existsSync(BROWSER_LOG));
  assert.equal(fs.readFileSync(BROWSER_LOG, 'utf8'), 'https://example.invalid/r\tunset\n', 'opened, without the password the account reads from the environment');
  // file: is numbered, and refused
  ui.press('o');
  await ui.see(/open link #: /);
  ui.press('2');
  ui.press(KEY.enter);
  await ui.see(/\[2\] not opened: only http and https links are opened, not file:/);
  assert.equal(fs.readFileSync(BROWSER_LOG, 'utf8').split('\n').filter(Boolean).length, 1, 'nothing more opened');
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
  // javascript: never gets a number (the read above), and would be refused anyway
  for (const href of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'mailto:a@b.invalid', 'not a url']) assert.equal(openableUrl(href).ok, false, href);
  assert.deepEqual(openableUrl('https://example.invalid/a b'), { ok: true, url: 'https://example.invalid/a%20b' });
});

test('attachments: s saves them where daywatch attachments --save does (~/Downloads), under their safe names; nothing is opened', async () => {
  fresh();
  const ui = open();
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  ui.press('s');
  await ui.see(/saved in .*Downloads: report\.pdf/);
  assert.equal(fs.readFileSync(path.join(b.home, 'Downloads', 'report.pdf'), 'utf8'), 'PDF-BYTES');
  assert.equal(fs.existsSync(BROWSER_LOG), false);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

// --- the terminal given back ---------------------------------------------------------------

const ENTER_ALT = '\x1b[?1049h';
const LEAVE_ALT = '\x1b[?1049l';
const SHOW = '\x1b[?25h';
/** The terminal as it was: the main screen back after the last switch to the alternate one, the cursor shown, raw mode off. */
function restored(ui) {
  const out = ui.screen.output;
  assert.ok(out.lastIndexOf(LEAVE_ALT) > out.lastIndexOf(ENTER_ALT), 'the main screen is back');
  assert.ok(out.lastIndexOf(SHOW) > out.lastIndexOf('\x1b[?25l'), 'the cursor is shown');
  assert.equal(ui.keys.isRaw, false, 'raw mode is off');
  assert.equal(ui.keys.raw.at(-1), false);
}

test('the terminal is given back on q, after an error while drawing, and on SIGINT and SIGTERM', async () => {
  fresh();
  let ui = open({ debug: false });
  await until(() => ui.keys.isRaw === true);
  assert.ok(ui.screen.output.includes(ENTER_ALT), 'on the alternate screen');
  ui.press('q');
  assert.equal((await ui.done).code, 0);
  restored(ui);
  // an error while drawing (a subject that cannot be made a string): ended, the error said, the terminal back
  const boom = { toString() { throw new Error('drawing failed'); } };
  ui = open({ debug: false, deps: { findAcross: async () => [{ id: 'work:x', received: '2025-03-04T09:00:00Z', subject: boom, isRead: true }] } });
  const { code, error } = await ui.done;
  assert.equal(code, 1);
  assert.match(error.message, /drawing failed/);
  restored(ui);
  for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    ui = open({ debug: false });
    await until(() => ui.keys.isRaw === true);
    ui.events.emit(signal);
    assert.equal((await ui.done).code, status, signal);
    restored(ui);
  }
});

test('the terminal is taken back after the editor, even one killed: raw mode on again, the alternate screen, a full redraw', async () => {
  fresh();
  editor("process.kill(process.pid, 'SIGKILL');");
  const ui = open({ debug: false, columns: 400 }); // (what the editor said names the stand-in by its long path)
  await until(() => ui.keys.isRaw === true);
  await until(() => ui.screen.output.includes('Quarterly report'));
  ui.press(KEY.enter);
  await until(() => ui.screen.output.includes('See the report'));
  const before = ui.screen.writes.length;
  const raw = ui.keys.raw.length;
  ui.press('r');
  await until(() => ui.screen.writes.slice(before).join('').includes('ended by SIGKILL'));
  // handed over (raw off, main screen), then taken back (raw on, alternate screen), and drawn again
  assert.deepEqual(ui.keys.raw.slice(raw), [false, true]);
  assert.equal(ui.keys.isRaw, true);
  const after = ui.screen.writes.slice(before).join('');
  assert.ok(after.indexOf(LEAVE_ALT) >= 0 && after.lastIndexOf(ENTER_ALT) > after.indexOf(LEAVE_ALT), 'left the alternate screen for the editor, and came back');
  assert.ok(after.lastIndexOf('See the report') > after.lastIndexOf(ENTER_ALT), 'the message drawn again after');
  assert.deepEqual(b.calls('draftReply'), []);
  ui.press('q');
  await pause(50);
  ui.press('q');
  assert.equal((await ui.done).code, 0);
  restored(ui);
});

test('a resize: the frame is laid out again at the new size, every row within it', async () => {
  fresh();
  const ui = open({ columns: 110, rows: 30 });
  await ui.see(/Dinner\?/);
  ui.screen.resize(60, 16);
  await ui.see((f) => f.split('\n').length <= 16 && f.includes('Dinner'));
  const f = ui.frame();
  for (const l of f.split('\n')) assert.ok(width(l) <= 60, JSON.stringify(l));
  assert.match(rowOf(f, 'Quarterly'), /^● Mar 04 {2}2025 work Alice Martin +📎 Quart/);
  ui.press('q');
  await ui.done;
});

// --- the command ------------------------------------------------------------------------------

test('daywatch ui with no terminal stops at once with a message, non-zero; --help runs nothing; tui is the same', () => {
  fresh();
  b.clearCalls();
  for (const argv of [['ui'], ['tui'], ['ui', '--account', 'work']]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /daywatch ui is interactive: it needs a terminal on stdin and stdout/);
    assert.equal(r.stdout, '');
  }
  for (const argv of [['ui', '--help'], ['tui', '-h'], ['ui', '--account', 'work', '--help']]) {
    const r = b.cli(argv, { tty: true });
    assert.equal(r.status, 0, argv.join(' '));
    assert.match(r.stdout, /^daywatch ui \[--account A\]\n {2}the interactive inbox and agenda/);
  }
  assert.deepEqual(b.calls(), [], 'no server asked');
  const r = b.cli(['ui', '--nope'], { tty: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--nope is not an option of daywatch ui/);
  const u = b.cli(['ui', '--account', 'nobody'], { tty: true });
  assert.equal(u.status, 1);
  assert.match(u.stderr, /unknown account "nobody"/);
});

// --- confirmations, races, the live socket, suspending (the review's findings) ---------------------------------------

const EWS = { provider: 'ews', host: 'https://mail.example.invalid' };
/** An invitation still to answer, `hours` from now. */
function invitation(id, subject, hours) {
  const start = new Date(Date.now() + hours * 3600e3);
  start.setUTCMinutes(0, 0, 0);
  return { id, changeKey: `k-${id}`, subject, location: 'Room 4', start: start.toISOString(), end: new Date(start.getTime() + 1800e3).toISOString(), isMeeting: true, organizerName: 'Olga Organizer', organizerEmail: 'olga@example.invalid', myResponse: 'NoResponseReceived', showAs: 'Busy', body: `about ${subject}` };
}
/** Into the first message, a reply-all written and saved: the draft panel on screen. */
async function draftOnScreen(ui) {
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  ui.press('a');
  await ui.see(/Reply-all saved as a draft/);
}
const slow = (ms, fn) => async (...a) => { await pause(ms); return fn(...a); };

test('a held key never confirms: y held on an invitation opens the confirmation once, its repeats are dropped; y does not confirm, Enter does', async () => {
  fresh({ cal: EWS }, { messages: {}, events: { cal: [invitation('cal:e1', 'Planning', 2)] }, calendars: { cal: [] } });
  const ui = open();
  await ui.see(/daywatch cal/);
  ui.press('c');
  await ui.see(/Planning/);
  ui.press(KEY.enter);
  await ui.see(/Organizer:/);
  b.clearCalls();
  // held: a y every 30 ms for a second (a terminal's auto-repeat)
  for (let t = 0; t < 1000; t += 30) { ui.press('y'); await pause(30); }
  await pause(100);
  assert.deepEqual(b.calls('respondToEvent'), [], 'nothing answered while the key was held');
  assert.match(ui.frame(), /Accept “Planning”\?/, 'the confirmation is still open: the repeats were dropped, not taken as answers');
  assert.match(ui.frame(), /Enter to accept, Esc to cancel/);
  // once on screen long enough: y (the key that opened it) cancels, it never confirms
  await armed(ui);
  ui.press('y');
  await ui.see(/not answered/);
  assert.deepEqual(b.calls('respondToEvent'), []);
  // Enter confirms, once
  ui.press('t');
  await ui.see(/Tentatively accept “Planning”\?/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ tentative: Planning/);
  assert.deepEqual(b.calls('respondToEvent').map((c) => c.args.slice(0, 3)), [['cal:e1', 'k-cal:e1', 'tentative']]);
  ui.press('q');
  await ui.see(/c\/esc inbox/);
  ui.press('q');
  await ui.done;
});

test('type-ahead during a slow call sends nothing: S, y and Enter typed while a new reply is being saved are not taken', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Second thoughts.\\n' + fs.readFileSync(f, 'utf8'));");
  let saves = 0;
  const ui = open({ deps: { replyTo: async (...a) => { if (++saves > 1) await pause(600); return core.replyTo(...a); } } });
  await draftOnScreen(ui);
  ui.press('q');
  await ui.see((f) => /See the report/.test(f) && !/saved as a draft \(in/.test(f));
  b.clearCalls();
  ui.press('a'); // (the editor runs, then the save takes 600 ms)
  await ui.see(/saving the draft…/);
  for (const k of ['S', 'y', KEY.enter, 'S', KEY.enter]) { ui.press(k); await pause(25); }
  await ui.see(/Reply-all saved as a draft \(in your Drafts folder\)/);
  await armed(ui);
  assert.deepEqual(b.calls('sendItem'), [], 'nothing sent by what was typed ahead');
  assert.doesNotMatch(ui.frame(), /Send this reply-all/, 'no confirmation opened or kept by it');
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a paste is not a key: S and Enter pasted (in one piece, or as fast as a paste) neither send nor confirm', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Pasted.\\n' + fs.readFileSync(f, 'utf8'));");
  const ui = open();
  await ui.see(/Quarterly report/);
  // into the list
  ui.press('S\r');
  await pause(200);
  assert.doesNotMatch(ui.frame(), /Send this/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  ui.press('a');
  await ui.see(/Reply-all saved as a draft/);
  b.clearCalls();
  // into the draft: in one piece
  ui.press('S\r');
  await pause(200);
  assert.deepEqual(b.calls('sendItem'), []);
  assert.doesNotMatch(ui.frame(), /Send this/);
  // as two keys in the same instant: the confirmation opens, the Enter is dropped (not taken, not a cancel)
  ui.press('S');
  ui.press(KEY.enter);
  await ui.see(/Send this reply-all now/);
  await pause(200);
  assert.match(ui.frame(), /Send this reply-all now/, 'still asking');
  assert.match(ui.frame(), /Enter to send, Esc to cancel/);
  assert.deepEqual(b.calls('sendItem'), []);
  await armed(ui);
  ui.press(KEY.escape);
  await ui.see(/not sent: the draft stays in your Drafts folder/);
  assert.deepEqual(b.calls('sendItem'), []);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a confirmation shows everything, wrapped, scrolled: 40 recipients and a name longer than the screen, each address in full; Enter only once the end was shown', async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ name: `Person ${i + 1}`, email: `person${String(i + 1).padStart(2, '0')}@example.invalid` }));
  const longName = 'A display name that is much longer than the screen is wide, written to push the address off the edge of it, and then some more words to be sure of it';
  const msg = { ...MESSAGES.work[0], to: [{ name: 'Me', email: 'me@work.example.invalid' }, ...many, { name: longName, email: 'hidden@example.invalid' }] };
  fresh(TWO, { messages: { work: [msg], home: MESSAGES.home } });
  editor("fs.writeFileSync(f, 'To all.\\n' + fs.readFileSync(f, 'utf8'));");
  const cols = 100;
  const ui = open({ columns: cols, rows: 30 });
  await draftOnScreen(ui);
  b.clearCalls();
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  const seen = new Set(ui.frame().split('\n'));
  await armed(ui);
  // Enter before the end has been shown: not sent
  ui.press(KEY.enter);
  await pause(200);
  assert.deepEqual(b.calls('sendItem'), []);
  for (const l of ui.frame().split('\n')) seen.add(l);
  // read on to the end, every row seen kept
  for (let i = 0; i < 10 && !/Enter to send, Esc to cancel {2}· {2}\d+-(\d+)\/\1:/.test(ui.frame()); i++) {
    ui.press(' ');
    await pause(80);
    for (const l of ui.frame().split('\n')) seen.add(l);
  }
  for (const l of seen) assert.ok(width(l) <= cols, `within ${cols} cells: ${JSON.stringify(l)}`);
  for (const p of many) assert.ok(seen.has(`  To:  ${p.email}  (${p.name})`), `${p.email} shown in full`);
  assert.ok([...seen].some((l) => /^ {2}To: {2}hidden@example\.invalid {2}\(A display name/.test(l)), 'the address before the long name, on screen');
  assert.ok([...seen].some((l) => /^ {2}43 recipient\(s\): 42 To, 1 Cc$/.test(l)), 'the count');
  assert.ok([...seen].some((l) => /Send this reply-all now, to 43 people\?/.test(l)), 'the count in the question');
  assert.ok([...seen].some((l) => /not yet: ↓ or space to the end/.test(l)), 'Enter before the end said not yet');
  ui.press(KEY.enter);
  await ui.see(/✓ sent \(reply-all\)/);
  assert.equal(b.calls('sendItem').length, 1);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a link\'s confirmation: its site first (a lookalike host in its ASCII form too), a user name called out on its own line, then the whole address wrapped', async () => {
  const href = `https://bank.example.invalid@pаypal.example.invalid/login/${'segment/'.repeat(30)}end?x=1`;
  const msg = { ...MESSAGES.work[0], html: `<p>Pay <a href="${href}">here</a>.</p>`, attachments: [], hasAttachments: false };
  fresh(TWO, { messages: { work: [msg], home: MESSAGES.home } });
  const cols = 90;
  const ui = open({ columns: cols });
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/Links:/);
  ui.press('o');
  await ui.see(/open link #: 1/);
  ui.press(KEY.enter);
  await ui.see(/Open link \[1\] in the browser\?/);
  const lines = ui.frame().split('\n');
  const at = lines.findIndex((l) => l.startsWith('  Site: '));
  assert.equal(lines[at], '  Site: https://pаypal.example.invalid');
  assert.equal(lines[at + 1], '  The same site in ASCII (what is reached): https://xn--pypal-4ve.example.invalid');
  assert.match(lines[at + 2], /^ {2}this address contains a user name: bank\.example\.invalid — the site is the one above/);
  const wholeAt = lines.indexOf('  The whole address:');
  assert.ok(wholeAt > at + 2, 'then the whole address');
  const end = lines.findIndex((l) => /Enter to open it, Esc to cancel/.test(l));
  const whole = lines.slice(wholeAt + 1, end).map((l) => l.slice(2)).join('');
  assert.equal(whole, new URL(href).href, 'the whole address, nothing cut');
  for (const l of lines) assert.ok(width(l) <= cols, JSON.stringify(l));
  await armed(ui);
  ui.press(KEY.escape);
  await ui.see(/not opened/);
  assert.equal(fs.existsSync(BROWSER_LOG), false);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a draft whose recipients cannot be read back: no guessed recipients, the panel says so, and S sends nothing', async () => {
  const msg = { ...MESSAGES.work[0], replyTo: [{ email: 'list@example.invalid' }] };
  fresh(TWO, { messages: { work: [msg], home: MESSAGES.home } });
  editor("fs.writeFileSync(f, 'Unchecked.\\n' + fs.readFileSync(f, 'utf8'));");
  const ui = open({ deps: { readMessage: async (id, o) => { if (/reply-/.test(id)) throw new Error('read back failed'); return core.readMessage(id, o); } } });
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  ui.press('r');
  await ui.see(/Reply saved as a draft \(in your Drafts folder\)/);
  const f = ui.frame();
  assert.match(f, /recipients could not be read back/);
  assert.match(f, /send it from your mail app/);
  assert.doesNotMatch(f, /│ {2}To: /, 'no recipient shown that was not read back');
  b.clearCalls();
  ui.press('S');
  await ui.see(/not sent from here: the draft is saved, but its recipients could not be checked/);
  await pause(100);
  assert.doesNotMatch(ui.frame(), /Send this/);
  assert.deepEqual(b.calls('sendItem'), []);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a new reply started: the draft shown before is not the one S sends while its replacement is written and saved', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Version ' + Date.now() + '\\n' + fs.readFileSync(f, 'utf8'));");
  let saves = 0;
  const ui = open({ deps: { replyTo: async (...a) => { if (++saves > 1) await pause(600); return core.replyTo(...a); } } });
  await draftOnScreen(ui);
  ui.press('q');
  await ui.see((f) => /See the report/.test(f) && !/saved as a draft \(in/.test(f));
  ui.press('a');
  await ui.see(/saving the draft…/);
  ui.press('S');
  await pause(150);
  assert.doesNotMatch(ui.frame(), /Send this/, 'the earlier draft is not offered');
  assert.match(ui.frame(), /the reply is still being saved/);
  await ui.see(/Reply-all saved as a draft \(in your Drafts folder\)/);
  b.clearCalls();
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ sent/);
  assert.equal(b.calls('sendItem').length, 1);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('one send of a draft: while it is being sent S offers nothing; a failed send says so and is tried again only when confirmed again', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Once.\\n' + fs.readFileSync(f, 'utf8'));");
  let sends = 0;
  const ui = open({ deps: { sendDraft: async (...a) => { if (++sends === 1) { await pause(600); throw Object.assign(new Error('550 5.7.1 relaying denied'), { code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' }); } return core.sendDraft(...a); } } });
  await draftOnScreen(ui);
  b.clearCalls();
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/sending…/);
  ui.press('S');
  await ui.see(/the reply is being sent already/);
  await pause(100);
  assert.doesNotMatch(ui.frame(), /Send this/, 'no second confirmation while it is being sent');
  ui.press(KEY.enter);
  await ui.see(/not sent: 550 5\.7\.1 relaying denied .*S tries again/); // (a refusal the server stated: an error not recognised would be "may have been sent")
  assert.equal(sends, 1);
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ sent \(reply-all\)/);
  assert.equal(sends, 2);
  assert.equal(b.calls('sendItem').length, 1);
  ui.press('S');
  await ui.see(/that reply was sent already/);
  assert.equal(sends, 2);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a send whose outcome is not known: "may have been sent", no ordinary resend; sending again only from a confirmation that warns of a duplicate', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Once.\\n' + fs.readFileSync(f, 'utf8'));");
  let sends = 0;
  const unknown = () => Object.assign(new Error('the server may have sent it: check Sent before sending again'), { code: 'SEND_UNKNOWN', priorCode: 'ETIMEDOUT' });
  const ids = [];
  const saved = [];
  const ui = open({ deps: {
    replyTo: async (...a) => { const r = await core.replyTo(...a); saved.push(r.draftId); return r; },
    sendDraft: async (...a) => { ids.push(a[0]); if (++sends === 1) throw unknown(); return core.sendDraft(...a); }
  } });
  await draftOnScreen(ui);
  b.clearCalls();
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/may have been sent: check Sent before sending again/);
  assert.doesNotMatch(ui.frame(), /not sent:/);
  await ui.see(/It may have been sent: check Sent before sending again/);
  assert.equal(sends, 1);
  // S: not the ordinary confirmation, but one that says it may be a duplicate; Esc sends nothing
  ui.press('S');
  await ui.see(/may have been sent already\. Send it AGAIN/);
  assert.match(ui.frame(), /may produce a duplicate/);
  assert.doesNotMatch(ui.frame(), /Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.escape);
  await ui.see(/not sent again: check Sent/);
  assert.equal(sends, 1);
  // confirmed: sent again
  ui.press('S');
  await ui.see(/Send it AGAIN/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ sent \(reply-all\)/);
  assert.equal(sends, 2);
  // the retry takes the id the save gave back, as the first send did (a send whose outcome is not known keeps the draft)
  assert.deepEqual(ids, [saved[0], saved[0]]);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('write, read back, send: the id the save gave back is the one read back and sent; a newer reply is a new draft (a new id), and only it is sent', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Ids.\\n' + fs.readFileSync(f, 'utf8'));");
  const saved = [];
  const ui = open({ deps: { replyTo: async (...a) => { const r = await core.replyTo(...a); saved.push(r.draftId); return r; } } });
  await draftOnScreen(ui);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('a');
  await ui.see(/Reply-all saved as a draft/);
  await ui.see(/S sends it/);
  assert.equal(saved.length, 2);
  assert.notEqual(saved[0], saved[1], 'each reply is a draft of its own');
  const readBack = b.calls('getMessage').map((c) => c.args[0]).filter((id) => saved.includes(id));
  assert.deepEqual(readBack, saved, 'each draft read back by the id its save gave back');
  b.clearCalls();
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ sent \(reply-all\)/);
  assert.deepEqual(b.calls('sendItem').map((c) => c.args[0]), [saved[1]]);
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a send refused as no draft (NOT_A_DRAFT: sent or moved elsewhere meanwhile): "this is not a draft", and S never sends it again from here', async () => {
  fresh();
  editor("fs.writeFileSync(f, 'Gone.\\n' + fs.readFileSync(f, 'utf8'));");
  const ui = open();
  await draftOnScreen(ui);
  await ui.see(/S sends it/);
  b.fixture({ messages: MESSAGES, sendFails: 'not-a-draft' });
  ui.press('S');
  await ui.see(/Send this reply-all now/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/not sent: this is not a draft, so nothing was changed, sent or deleted/);
  await ui.see(/Not sent: the mail server does not take it as a draft/);
  assert.doesNotMatch(ui.frame(), /may have been sent|S tries again/);
  assert.equal(b.calls('sendItem').length, 1);
  ui.press('S');
  await ui.see(/not sent from here: this is not a draft/);
  await pause(CONFIRM_ARM_MS);
  assert.doesNotMatch(ui.frame(), /Send this|Send it AGAIN/, 'no confirmation offered');
  ui.press(KEY.enter);
  await pause(100);
  assert.equal(b.calls('sendItem').length, 1, 'never tried again');
  ui.press('q');
  await ui.see(/See the report/);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('a reply on a server that keeps no draft flag (DRAFT_FLAG_NOT_KEPT): the draft is not saved, and the toast says what it means', async () => {
  fresh(TWO, { messages: MESSAGES, draftFlagNotKept: true });
  editor("fs.writeFileSync(f, 'No flag.\\n' + fs.readFileSync(f, 'utf8'));");
  const ui = open();
  await ui.see(/Quarterly report/);
  ui.press(KEY.enter);
  await ui.see(/See the report/);
  b.clearCalls();
  ui.press('a');
  await ui.see(/the draft was not saved: this mail server does not keep the draft flag: drafts cannot be edited from here/);
  assert.equal(b.calls('draftReplyAll').length, 1);
  ui.press('S');
  await ui.see(/no reply draft for this message here/);
  assert.deepEqual(b.calls('sendItem'), []);
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('q');
  await ui.done;
});

test('an answer whose outcome is not known: marked on the event for the life of the interface; answering again only from a confirmation that says the organizer may already have been told; notify: true passed explicitly', async () => {
  fresh({ cal: EWS }, { messages: {}, events: { cal: [invitation('cal:e1', 'Planning', 2)] }, calendars: { cal: [] } });
  const asked = [];
  const calendar = {
    ...core.calendar,
    respondToEvent: async (id, response, o) => {
      asked.push({ id, response, o });
      // the first answer times out once its request was on its way: its outcome is not known
      if (asked.length === 1) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return core.calendar.respondToEvent(id, response, o);
    }
  };
  const ui = open({ deps: { calendar } });
  await ui.see(/daywatch cal/);
  ui.press('c');
  await ui.see(/Planning/);
  ui.press(KEY.enter);
  await ui.see(/Organizer:/);
  b.clearCalls();
  ui.press('y');
  await ui.see(/Accept “Planning”\?/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/the answer may have been sent to the organizer/);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].o.notify, true, 'the confirmed answer passes notify: true itself, not mailcore\'s default');
  // shown on the event, and still there once the event is left and opened again
  await ui.see(/Answer: +accept may have been sent: the organizer may already have been told/);
  ui.press('q');
  await ui.see(/c\/esc inbox/);
  ui.press(KEY.enter);
  await ui.see(/Organizer:/);
  await ui.see(/Answer: +accept may have been sent/);
  // answering again: not the ordinary confirmation, but one that says the organizer may already have been told
  ui.press('n');
  await ui.see(/The organizer may already have been told your last answer \(accept\)\. Decline “Planning” AGAIN\?/);
  assert.doesNotMatch(ui.frame(), /^\s*Decline “Planning”\?/m);
  await armed(ui);
  ui.press(KEY.escape);
  await ui.see(/not answered again: check the event/);
  assert.equal(asked.length, 1);
  // confirmed: answered, notify: true again, and the mark goes
  ui.press('t');
  await ui.see(/Tentatively accept “Planning” AGAIN\?/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ tentative: Planning/);
  assert.equal(asked.length, 2);
  assert.equal(asked[1].o.notify, true);
  assert.deepEqual(b.calls('respondToEvent').map((c) => c.args.slice(0, 3)), [['cal:e1', 'k-cal:e1', 'tentative']]);
  await ui.see((f) => !/may have been sent: the organizer/.test(f));
  ui.press('q');
  await ui.see(/c\/esc inbox/);
  ui.press('q');
  await ui.done;
});

test('a slow read does not replace what the person moved on to (a message, an event); an answer goes to the event on screen', async () => {
  fresh({ ...TWO, cal: EWS }, { messages: MESSAGES, events: { cal: [invitation('cal:e1', 'First meeting', 2), invitation('cal:e2', 'Second meeting', 4)] }, calendars: { cal: [] } });
  const calendar = { ...core.calendar, readEvent: async (id) => { if (id === 'cal:e1') await pause(600); return core.calendar.readEvent(id); } };
  const ui = open({ deps: { readMessage: async (id, o) => { if (id === 'work:1') await pause(600); return core.readMessage(id, o); }, calendar } });
  await ui.see(/Dinner\?/);
  b.clearCalls();
  ui.press(KEY.enter); // the first (slow)
  await ui.see(/loading…/);
  ui.press('j'); // the next, at once
  await ui.see(/Tonight at eight\?/);
  await pause(800);
  assert.match(ui.frame(), /Subject: Dinner\?/, 'the slow answer did not take the screen');
  assert.match(ui.frame(), /Tonight at eight\?/);
  assert.deepEqual(b.calls('markRead').filter((c) => c.args[0] === 'work:1'), [], 'the message left before it came is not marked read');
  ui.press('q');
  await ui.see(/j\/k move/);
  ui.press('c');
  await ui.see(/First meeting/);
  ui.press(KEY.enter); // (slow)
  await pause(50);
  ui.press('j');
  await ui.see(/about Second meeting/);
  await pause(800);
  assert.match(ui.frame(), /Subject: +Second meeting/);
  ui.press('y');
  await ui.see(/Accept “Second meeting”\?/);
  await armed(ui);
  ui.press(KEY.enter);
  await ui.see(/✓ accepted: Second meeting/);
  assert.deepEqual(b.calls('respondToEvent').map((c) => c.args[0]), ['cal:e2']);
  ui.press('q');
  await ui.see(/c\/esc inbox/);
  ui.press('q');
  await ui.done;
});

test('a change of query drops the answer of the one before: the agenda after switching span during a slow load, the inbox after a search; never the old results under the new query', async () => {
  fresh({ ...TWO, cal: EWS }, { messages: MESSAGES, events: { cal: [] }, calendars: { cal: [] } });
  const at = (h) => { const d = new Date(Date.now() + h * 3600e3); d.setUTCMinutes(0, 0, 0); return d.toISOString(); };
  const event = (id, subject) => ({ id, account: 'cal', subject, start: at(3), end: at(4), isMeeting: false, showAs: 'Busy' });
  // a week: slow, and "Week event"; a month: at once, and "Month event"
  const calendar = { ...core.calendar, listEvents: async ({ start, end }) => {
    if (end - start > 20 * 86400e3) return [event('cal:m', 'Month event')];
    await pause(900);
    return [event('cal:w', 'Week event')];
  } };
  // a search: slow
  const findAcross = async (account, o, onError) => { if (o.text) await pause(900); return core.findAcross(account, o, onError); };
  const ui = open({ deps: { calendar, findAcross } });
  const frames = [];
  const watch = setInterval(() => frames.push(ui.frame()), 10);
  try {
    await ui.see(/Quarterly report/);
    ui.press('/');
    await ui.see(/search: /);
    ui.press('dinner');
    ui.press(KEY.enter);
    await ui.see((f) => /\/dinner {2}1 message\(s\)/.test(f));
    ui.press('c');
    await ui.see(/next 7 days/);
    ui.press('d');
    await ui.see(/Month event/);
    await pause(1100);
    assert.match(ui.frame(), /Month event/);
    assert.doesNotMatch(ui.frame(), /Week event/, 'the week\'s answer, come late, is not taken');
  } finally { clearInterval(watch); }
  assert.deepEqual(frames.filter((f) => /\/dinner/.test(f) && /Quarterly report/.test(f)), [], 'the inbox: never the list before the search under the search');
  assert.deepEqual(frames.filter((f) => /next 30 days/.test(f) && /Week event/.test(f)), [], 'the agenda: never the week under the month');
  ui.press('q');
  await ui.done;
});

test('the selection is kept by id: a live mail inserted above it, r marks the one selected, not the one now at its row; one gone is said, its neighbour selected, nothing done', async () => {
  fresh();
  const bus = await startEventServer();
  try {
    const ui = open();
    await ui.see((f) => f.includes('watcher ● running') && f.includes('Dinner?'));
    ui.press('j'); // Dinner
    await pause(100);
    b.fixture({ messages: { ...MESSAGES, home: [{ id: 'home:5', changeKey: 'c5', received: '2025-03-05T08:00:00Z', fromName: 'Zed', fromEmail: 'zed@example.invalid', subject: 'Fresh news', isRead: false, to: [], cc: [], body: 'x' }, ...MESSAGES.home] } });
    bus.emit('newmail', { account: 'home', id: 'home:5', from: 'Zed', fromEmail: 'zed@example.invalid', subject: 'Fresh news' });
    await ui.see((f) => /^● Mar 05 {2}2025 home Zed +Fresh news/m.test(f), 5000);
    b.clearCalls();
    ui.press('r');
    await pause(300);
    assert.deepEqual(b.calls('markRead').map((c) => c.args), [['home:2', 'c2', false]], 'the mail selected (Dinner), by its id');
    // Dinner gone: said, a neighbour selected, nothing marked
    b.fixture({ messages: { work: MESSAGES.work, home: [] } });
    ui.press('R');
    await ui.see(/the message that was selected is no longer in this list/);
    assert.deepEqual(b.calls('markRead'), []);
    ui.press('q');
    await ui.done;
  } finally {
    bus.close();
  }
});

test('a burst of live events: one reload at a time and at most one waiting (mail and calendar); nothing reloads once the interface is closed', async () => {
  fresh({ ...TWO, cal: EWS }, { messages: MESSAGES, events: { cal: [invitation('cal:e1', 'Planning', 2)] }, calendars: { cal: [] } });
  const bus = await startEventServer();
  try {
    const ui = open();
    await ui.see((f) => f.includes('watcher ● running') && f.includes('Dinner?'));
    await pause(1200);
    b.clearCalls();
    for (let i = 0; i < 25; i++) {
      bus.emit('newmail', { account: 'home', id: `home:${100 + i}`, from: 'Zed', subject: `burst ${i}` });
      bus.emit('calendar', { action: 'updated', subject: `change ${i}` });
    }
    await pause(2500);
    const inboxes = b.calls('findInbox').length;
    const agendas = b.calls('findEvents').length;
    assert.ok(inboxes > 0 && inboxes <= 2 * 3, `the inbox listed once or twice for the burst (3 accounts each), not once per event: ${inboxes} account listings`);
    assert.ok(agendas > 0 && agendas <= 2, `the agenda reloaded once or twice for the burst: ${agendas}`);
    // events, then closed before their reload: none runs after
    bus.emit('newmail', { account: 'home', id: 'home:200', from: 'Zed', subject: 'late' });
    bus.emit('calendar', { action: 'updated', subject: 'late' });
    await pause(150);
    ui.press('q');
    await ui.done;
    b.clearCalls();
    await pause(1500);
    assert.deepEqual(b.calls('findInbox'), [], 'no reload after the interface closed');
    assert.deepEqual(b.calls('findEvents'), []);
  } finally {
    bus.close();
  }
});

test('the watcher socket: an endless line, or no greeting, is closed and said in the status line ("not answering")', async () => {
  fresh();
  const net = await import('node:net');
  for (const kind of ['endless', 'silent']) {
    fs.rmSync(EVENTS_SOCK, { force: true });
    let closed = false;
    let written = 0;
    const server = net.createServer((c) => {
      c.on('error', () => {});
      c.on('close', () => { closed = true; });
      if (kind === 'endless') {
        const chunk = 'x'.repeat(16 * 1024);
        const more = () => { if (closed || c.destroyed) return; c.write(chunk); written += chunk.length; setTimeout(more, 2); };
        more();
      }
    });
    await new Promise((r) => server.listen(EVENTS_SOCK, r));
    try {
      const ui = open({ columns: 200 });
      await ui.see(/Dinner\?/);
      await until(() => closed, { ms: kind === 'silent' ? 6000 : 3000, what: () => `${kind}: the connection was not closed` });
      await ui.see(/○ the watcher is not answering/, 3000);
      if (kind === 'endless') assert.ok(written < 64 * 1024 * 64, `closed early: ${written} bytes written`);
      ui.press('q');
      await ui.done;
    } finally {
      server.close();
      fs.rmSync(EVENTS_SOCK, { force: true });
    }
  }
});

test('Ctrl-Z and SIGTSTP give the terminal back, then stop; SIGCONT takes it back and draws again; EPIPE and a second Ctrl-C end with the terminal given back', async () => {
  fresh();
  let stops = 0;
  let ui = open({ debug: false, stop: () => { stops++; } });
  await until(() => ui.keys.isRaw === true);
  await until(() => ui.screen.output.includes('Quarterly report'));
  for (const how of ['ctrl-z', 'SIGTSTP']) {
    const before = ui.screen.writes.length;
    const raw = ui.keys.raw.length;
    if (how === 'ctrl-z') ui.press('\x1a'); else ui.events.emit('SIGTSTP');
    await until(() => stops === (how === 'ctrl-z' ? 1 : 2), { what: () => `${how}: not stopped` });
    const out = ui.screen.writes.slice(before).join('');
    assert.ok(out.includes(LEAVE_ALT), `${how}: the main screen back before stopping`);
    assert.ok(out.lastIndexOf(SHOW) > out.lastIndexOf('\x1b[?25l'), `${how}: the cursor shown`);
    assert.deepEqual(ui.keys.raw.slice(raw), [false], `${how}: raw mode off`);
    assert.equal(ui.keys.isRaw, false);
    // continued: taken back, drawn again
    const mid = ui.screen.writes.length;
    ui.events.emit('SIGCONT');
    await until(() => ui.keys.isRaw === true, { what: () => `${how}: raw mode not taken back` });
    await until(() => { const o = ui.screen.writes.slice(mid).join(''); return o.includes(ENTER_ALT) && o.lastIndexOf('Quarterly report') > o.lastIndexOf(ENTER_ALT); }, { what: () => `${how}: not drawn again` });
  }
  ui.press('q');
  assert.equal((await ui.done).code, 0);
  restored(ui);
  // stdout closed (EPIPE): ended, quietly, raw mode off
  ui = open({ debug: false });
  await until(() => ui.keys.isRaw === true);
  ui.screen.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  const r = await ui.done;
  assert.equal(r.code, 1);
  assert.equal(r.error, null);
  assert.equal(ui.keys.isRaw, false);
  // a second Ctrl-C while ending
  ui = open({ debug: false });
  await until(() => ui.keys.isRaw === true);
  ui.press('\x03');
  ui.events.emit('SIGINT');
  await ui.done;
  restored(ui);
});
