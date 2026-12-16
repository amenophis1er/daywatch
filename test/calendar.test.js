// daywatch calendar (src/commands/calendar.js), run as daywatch is run, against the stand-in client of
// test/support/stub-core.mjs: the agenda and each subcommand's output for fixed events is pinned, dates and durations
// are read by mailcore's helpers, and what each asks of the client (the mail it lets go to other people among it) is
// read back from the calls noted.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bench } from './support/harness.mjs';
import { SUBCOMMANDS, CALENDAR_OPTIONS } from '../src/commands/calendar.js';

const b = bench('dw-cal-');
test.after(() => b.done());

const EWS = { provider: 'ews', host: 'https://mail.example.invalid' };
const EVENTS = {
  work: [
    { id: 'work:e1', changeKey: 'k1', subject: 'Standup', start: '2025-03-04T09:00:00Z', end: '2025-03-04T09:15:00Z', isMeeting: true, organizerName: 'Alice Martin', organizerEmail: 'alice@example.invalid', myResponse: 'NoResponseReceived', isRecurring: true, location: 'Room 4', showAs: 'Busy', reminderMinutes: 15,
      attendees: [{ name: 'Bob', email: 'bob@example.invalid', role: 'Required', response: 'Accept' }, { name: '', email: 'carol@example.invalid', role: 'Optional', response: 'Decline' }, { name: 'Dan', email: 'dan@example.invalid', role: 'Required', response: 'Unknown' }], body: '  Agenda: numbers.  ' },
    { id: 'work:e2', changeKey: 'k2', subject: 'Holiday', start: '2025-03-04T00:00:00Z', end: '2025-03-05T00:00:00Z', allDay: true, isMeeting: false, showAs: 'Free' },
    { id: 'work:e3', changeKey: 'k3', subject: 'Review', start: '2025-03-05T14:00:00Z', end: '2025-03-05T15:00:00Z', isMeeting: true, organizerName: 'Me', myResponse: 'Tentative', showAs: 'Tentative' },
    { id: 'work:e4', changeKey: 'k4', subject: '', start: '2025-03-05T16:00:00Z', end: '2025-03-05T16:30:00Z', isCancelled: true, isMeeting: true, organizerName: 'Bob', myResponse: 'Accept', showAs: 'Free' }
  ]
};

function fresh(accounts = { work: EWS }, extra = {}) {
  b.accounts(accounts);
  b.fixture({ events: EVENTS, ...extra });
  b.forgetListings();
}

const AGENDA = [
  '',
  'Tue Mar 4',
  '    #1 all day      Holiday',
  ' ?  #2 09:00–09:15 Standup · Room 4 — Alice Martin ↻',
  '',
  'Wed Mar 5',
  ' ~  #3 14:00–15:00 Review — Me',
  ' ✗  #4 16:00–16:30 CANCELLED: (no subject) — Bob',
  '',
  ' 4 event(s) — details: daywatch calendar show <n>   ? = invitation awaiting your reply',
  ''
].join('\n');

test('the agenda: by day, numbered, marks for an invitation, a tentative answer, a cancelled event; remembered for #N', () => {
  fresh();
  let r = b.cli(['calendar', '--from', '2025-03-04', '--days', '2']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, AGENDA);
  const [asked] = b.calls('findEvents');
  assert.equal(asked.args[0].start, '2025-03-04T00:00:00.000Z');
  assert.equal(asked.args[0].end, '2025-03-06T00:00:00.000Z');
  assert.equal(asked.args[0].limit, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'last-calendar.json'), 'utf8')).map((e) => e.id), ['work:e2', 'work:e1', 'work:e3', 'work:e4']);
  // the same through the alias and the subcommand's names, with --to and --limit
  b.clearCalls();
  r = b.cli(['cal', 'agenda', '--from', 'tomorrow', '--to', '+3d', '--limit', '7']);
  assert.equal(r.stdout, AGENDA);
  const tomorrow = new Date(); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1); tomorrow.setUTCHours(0, 0, 0, 0);
  assert.equal(b.calls('findEvents')[0].args[0].start, tomorrow.toISOString());
  assert.equal(b.calls('findEvents')[0].args[0].limit, 7);
  // the default window: today → +7 days
  b.clearCalls();
  b.cli(['calendar', 'list']);
  const { start, end } = b.calls('findEvents')[0].args[0];
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  assert.equal(start, today.toISOString());
  assert.equal(new Date(end) - new Date(start), 7 * 86400e3);
  // with several accounts, an account column
  b.accounts({ work: EWS, home: { ...EWS, host: 'https://home.example.invalid' } });
  r = b.cli(['calendar', '--from', '2025-03-04', '--account', 'work']);
  assert.match(r.stdout, /\n \?  #2 09:00–09:15 work      Standup · Room 4 — Alice Martin ↻\n/);
});

test('an empty agenda says the window; --json is the events, remembered all the same', () => {
  fresh({ work: EWS });
  b.fixture({ events: {} });
  let r = b.cli(['calendar', '--from', '2025-03-04', '--to', '2025-03-06']);
  assert.equal(r.stdout, '(no events Tue Mar 04 00:00 → Thu Mar 06 00:00)\n');
  b.fixture({ events: EVENTS });
  r = b.cli(['calendar', '--from', '2025-03-04', '--json']);
  assert.deepEqual(JSON.parse(r.stdout).map((e) => e.id), ['work:e2', 'work:e1', 'work:e3', 'work:e4']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'last-calendar.json'), 'utf8')).map((e) => e.id), ['work:e2', 'work:e1', 'work:e3', 'work:e4']);
});

test('show #N: one event in full; #N with no agenda, or out of range, fails clearly', () => {
  fresh();
  let r = b.cli(['calendar', 'show', '#1']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no line 1 in the last calendar listing — run daywatch calendar first/);
  b.cli(['calendar', '--from', '2025-03-04']);
  r = b.cli(['calendar', 'show', '#9']);
  assert.match(r.stderr, /no line 9 in the last calendar listing/);
  b.clearCalls();
  r = b.cli(['calendar', 'show', '#2']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    'Subject:  Standup',
    'When:     Tue Mar 04 09:00–09:15  (recurring)',
    'Where:    Room 4',
    'Organizer: Alice Martin <alice@example.invalid>',
    'Response: NoResponseReceived',
    'Show as:  Busy  · reminder 15 min before',
    'Attendees:',
    '   Bob <bob@example.invalid> Required Accept',
    '   carol@example.invalid <carol@example.invalid> Optional Decline',
    '   Dan <dan@example.invalid> Required Unknown',
    'id: work:e1',
    '',
    'Agenda: numbers.',
    ''
  ].join('\n'));
  assert.deepEqual(b.calls('getEvent').map((c) => c.args[0]), ['work:e1']);
  r = b.cli(['cal', 'read', '#1']);
  assert.equal(r.stdout, 'Subject:  Holiday\nWhen:     Tue Mar 04 (all day)\nShow as:  Free\nid: work:e2\n');
  // a bare id is the account's
  b.clearCalls();
  b.cli(['calendar', 'show', 'e3', '--json']);
  assert.deepEqual(b.calls('getEvent').map((c) => c.args[0]), ['work:e3']);
});

test('calendars: default, shared, read-only; --mailbox goes to the server', () => {
  fresh({ work: EWS }, { calendars: { work: [
    { id: 'work:c1', name: 'Calendar', isDefault: true, itemCount: 12 },
    { id: 'work:c2', name: 'Team', shared: true, owner: 'Alice Martin', mailbox: 'alice@example.invalid' },
    { id: 'work:c3', name: 'Holidays', writable: false }
  ] } });
  let r = b.cli(['calendar', 'calendars', '--ids']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    ' ● Calendar 12 item(s)',
    '     id: work:c1',
    ' ⇄ Team shared — Alice Martin <alice@example.invalid>',
    '     id: work:c2',
    '   Holidays read-only',
    '     id: work:c3',
    '',
    ' ⇄ shared calendars: daywatch calendar --calendar "<name>"',
    ''
  ].join('\n'));
  b.clearCalls();
  b.cli(['calendar', 'calendars', '--mailbox', 'alice@example.invalid']);
  assert.deepEqual(b.calls('findCalendars')[0].args[0], { mailbox: 'alice@example.invalid' });
});

test('create: dates and durations read as mailcore reads them; attendees are invited only with --send', () => {
  fresh();
  let r = b.cli(['calendar', 'create', '--subject', 'Planning', '--start', '2025-03-04 14:00', '--duration', '1h30m', '--attendees', 'a@example.invalid, b@example.invalid', '--optional', 'c@example.invalid', '--location', 'Room 1', '--body', 'Bring numbers', '--reminder', '10', '--show-as', 'Busy', '--send']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ created Planning — Tue Mar 04 14:00–15:30 (invitations sent)\nid: work:new-1\n');
  const [made] = b.calls('createEvent');
  assert.deepEqual(made.args[0], {
    subject: 'Planning', start: '2025-03-04T14:00:00.000Z', end: '2025-03-04T15:30:00.000Z', allDay: false, location: 'Room 1', body: 'Bring numbers',
    attendees: ['a@example.invalid', 'b@example.invalid'], optionalAttendees: ['c@example.invalid'], reminderMinutes: 10, showAs: 'Busy', notify: true, timeZone: null
  });
  // without --send: made on my calendar, the attendees on it, nobody invited, and that said in one line
  b.clearCalls();
  r = b.cli(['calendar', 'create', '--subject', 'Quiet', '--at', '2025-03-04 9am', '--end', '2025-03-04 11:00', '--attendees', 'a@example.invalid', '--optional', 'c@example.invalid']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ created Quiet — Tue Mar 04 09:00–11:00\n  no invitation was sent: a@example.invalid, c@example.invalid are recorded on the event but not told (--send invites them)\nid: work:new-1\n');
  const quiet = b.calls('createEvent')[0].args[0];
  assert.equal(quiet.notify, false);
  assert.deepEqual(quiet.attendees, ['a@example.invalid']);
  assert.equal(quiet.start, '2025-03-04T09:00:00.000Z');
  assert.equal(quiet.end, '2025-03-04T11:00:00.000Z');
  // --no-notify: still accepted, and changes nothing; with --send it is refused before anything is made
  b.clearCalls();
  r = b.cli(['calendar', 'create', '--subject', 'Quiet', '--at', '2025-03-04 9am', '--attendees', 'a@example.invalid', '--no-notify']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(b.calls('createEvent')[0].args[0].notify, false);
  b.clearCalls();
  r = b.cli(['calendar', 'create', '--subject', 'Quiet', '--at', '2025-03-04 9am', '--attendees', 'a@example.invalid', '--no-notify', '--send']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--send and --no-notify contradict each other/);
  assert.deepEqual(b.calls(), []);
  // --json says it too
  r = b.cli(['calendar', 'create', '--subject', 'Quiet', '--at', '2025-03-04 9am', '--attendees', 'a@example.invalid', '--json']);
  assert.deepEqual(JSON.parse(r.stdout), { id: 'work:new-1', invitationsSent: false, sent: false, notTold: ['a@example.invalid'] });
  // all day: a day long; no duration: 30 minutes; relative dates
  b.clearCalls();
  r = b.cli(['calendar', 'create', '--subject', 'Off', '--start', '2025-03-07', '--all-day']);
  assert.equal(r.stdout, '✓ created Off — Fri Mar 07 (all day)\nid: work:new-1\n');
  assert.equal(b.calls('createEvent')[0].args[0].end, '2025-03-08T00:00:00.000Z');
  b.clearCalls();
  const before = Date.now();
  b.cli(['calendar', 'create', '--subject', 'Soon', '--start', '+2h']);
  const soon = b.calls('createEvent')[0].args[0];
  assert.ok(Math.abs(new Date(soon.start) - (before + 2 * 3600e3)) < 60_000);
  assert.equal(new Date(soon.end) - new Date(soon.start), 30 * 60e3);
  // what cannot be read is said, and nothing is made
  b.clearCalls();
  for (const [argv, said] of [
    [['calendar', 'create', '--subject', 'X', '--start', 'someday'], /cannot understand the date "someday"/],
    [['calendar', 'create', '--subject', 'X', '--start', 'tomorrow', '--duration', 'long'], /cannot understand the duration "long"/],
    [['calendar', 'create', '--start', 'tomorrow'], /usage: daywatch calendar create --subject S --start D/]
  ]) {
    r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, said);
  }
  assert.deepEqual(b.calls('createEvent'), []);
});

test('update #N: the fields given; a meeting tells its attendees only with --send', () => {
  fresh();
  b.cli(['calendar', '--from', '2025-03-04']);
  b.clearCalls();
  let r = b.cli(['calendar', 'update', '#2', '--start', '2025-03-04 10:00', '--duration', '45m', '--subject', 'Standup (moved)', '--attendees', 'x@example.invalid y@example.invalid', '--reminder', '5', '--send']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ updated work:e1 (attendees notified)\n');
  assert.deepEqual(b.calls('updateEvent')[0].args[0], {
    subject: 'Standup (moved)', start: '2025-03-04T10:00:00.000Z', end: '2025-03-04T10:45:00.000Z', reminderMinutes: 5,
    attendees: ['x@example.invalid', 'y@example.invalid'], id: 'work:e1', changeKey: 'k1', notify: true, timeZone: null
  });
  // without --send: changed on my calendar only, its attendees named as not told
  b.clearCalls();
  r = b.cli(['calendar', 'update', '#2', '--location', 'Room 9']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ updated work:e1\n  not told: Bob <bob@example.invalid>, carol@example.invalid, Dan <dan@example.invalid> — changed on your calendar only (--send tells them)\n');
  assert.equal(b.calls('updateEvent')[0].args[0].notify, false);
  b.clearCalls();
  b.cli(['calendar', 'update', '#2', '--location', 'Room 9', '--no-notify']);
  assert.equal(b.calls('updateEvent')[0].args[0].notify, false, '--no-notify: accepted, changes nothing');
  // not a meeting: nobody to tell, nothing said of it
  b.clearCalls();
  r = b.cli(['calendar', 'update', '#1', '--subject', 'Long weekend']);
  assert.equal(r.stdout, '✓ updated work:e2\n');
  assert.equal(b.calls('updateEvent')[0].args[0].notify, false);
  r = b.cli(['calendar', 'update', '#2']);
  assert.match(r.stderr, /nothing to change — pass --subject/);
});

test('update --attendees: everyone it concerns is named, the attendees before the change and after it, those removed said as such', () => {
  fresh();
  b.cli(['calendar', '--from', '2025-03-04']);
  const bob = { name: 'Bob', email: 'bob@example.invalid', role: 'Required', response: 'Accept' };
  const carol = { name: '', email: 'carol@example.invalid', role: 'Optional', response: 'Decline' };
  const dan = { name: 'Dan', email: 'dan@example.invalid', role: 'Required', response: 'Unknown' };
  // every attendee removed, nobody told: each of them named as removed
  b.clearCalls();
  let r = b.cli(['calendar', 'update', '#2', '--attendees', ',']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(b.calls('updateEvent')[0].args[0].attendees, []);
  assert.equal(b.calls('updateEvent')[0].args[0].notify, false);
  assert.equal(r.stdout, '✓ updated work:e1\n  not told: removed from it: Bob <bob@example.invalid>, carol@example.invalid, Dan <dan@example.invalid> — changed on your calendar only (--send tells them)\n');
  r = b.cli(['calendar', 'update', '#2', '--attendees', ',', '--json']);
  assert.deepEqual(JSON.parse(r.stdout), { id: 'work:e1', sent: false, notTold: [bob, carol, dan], removed: [bob, carol, dan] });
  // Bob kept, Erin added, Carol and Dan left out: all four named, the two removed said as such
  b.clearCalls();
  r = b.cli(['calendar', 'update', '#2', '--attendees', 'BOB@example.invalid,erin@example.invalid']);
  assert.equal(r.stdout, '✓ updated work:e1\n  not told: Bob <bob@example.invalid>, erin@example.invalid; removed from it: carol@example.invalid, Dan <dan@example.invalid> — changed on your calendar only (--send tells them)\n');
  r = b.cli(['calendar', 'update', '#2', '--attendees', 'BOB@example.invalid,erin@example.invalid', '--json']);
  assert.deepEqual(JSON.parse(r.stdout), { id: 'work:e1', sent: false, notTold: [bob, 'erin@example.invalid', carol, dan], removed: [carol, dan] });
  // with --send the meeting's change tells them (those removed included): nobody left untold
  r = b.cli(['calendar', 'update', '#2', '--attendees', ',', '--send', '--json']);
  assert.deepEqual(JSON.parse(r.stdout), { id: 'work:e1', sent: true, notTold: [], removed: [] });
});

test('create --send with nobody to invite: sent is false, and the text says there was nobody to tell', () => {
  fresh();
  let r = b.cli(['calendar', 'create', '--subject', 'Solo', '--at', '2025-03-04 9am', '--send', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { id: 'work:new-1', invitationsSent: false, sent: false, notTold: [] });
  r = b.cli(['calendar', 'create', '--subject', 'Solo', '--at', '2025-03-04 9am', '--send']);
  assert.equal(r.stdout, '✓ created Solo — Tue Mar 04 09:00–09:30\n  no invitation was sent: there was nobody to tell (no attendees)\nid: work:new-1\n');
  // someone to invite: sent, as before
  r = b.cli(['calendar', 'create', '--subject', 'Pair', '--at', '2025-03-04 9am', '--attendees', 'a@example.invalid', '--send', '--json']);
  assert.equal(JSON.parse(r.stdout).sent, true);
});

test('delete #N: removed with its change key; a meeting\'s attendees are told only with --send', () => {
  fresh();
  b.cli(['calendar', '--from', '2025-03-04']);
  b.clearCalls();
  let r = b.cli(['calendar', 'delete', '#2', '--send']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ deleted Standup (attendees notified)\n');
  assert.deepEqual(b.calls('deleteEvent')[0].args, ['work:e1', 'k1', { notify: true }]);
  b.clearCalls();
  r = b.cli(['calendar', 'rm', '#2']);
  assert.equal(r.stdout, '✓ deleted Standup\n  not told: Bob <bob@example.invalid>, carol@example.invalid, Dan <dan@example.invalid> — removed from your calendar only, no cancellation sent (--send tells them)\n');
  assert.deepEqual(b.calls('deleteEvent')[0].args, ['work:e1', 'k1', { notify: false }]);
  b.clearCalls();
  r = b.cli(['calendar', 'rm', '#2', '--no-notify']);
  assert.deepEqual(b.calls('deleteEvent')[0].args, ['work:e1', 'k1', { notify: false }]);
  b.clearCalls();
  r = b.cli(['calendar', 'cancel', '#1', '--send']);
  assert.equal(r.stdout, '✓ deleted Holiday\n');
  assert.deepEqual(b.calls('deleteEvent')[0].args, ['work:e2', 'k2', { notify: false }]);
});

test('accept / tentative / decline: the organiser is answered only with --send', () => {
  fresh();
  b.cli(['calendar', '--from', '2025-03-04']);
  b.clearCalls();
  let r = b.cli(['calendar', 'accept', '#2', '--message', 'See you', '--send']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ accepted (organizer notified)\n');
  assert.deepEqual(b.calls('respondToEvent')[0].args, ['work:e1', 'k1', 'accept', { message: 'See you', notify: true }]);
  b.clearCalls();
  r = b.cli(['calendar', 'tentative', '#2']);
  assert.equal(r.stdout, '✓ tentatively accepted\n  not told: Alice Martin <alice@example.invalid> (the organizer) — answered on your calendar only (--send answers them)\n');
  assert.deepEqual(b.calls('respondToEvent')[0].args, ['work:e1', 'k1', 'tentative', { notify: false }]);
  b.clearCalls();
  r = b.cli(['calendar', 'decline', '#2', '--no-notify', '--message', 'No']);
  assert.equal(r.stdout, '✓ declined\n  not told: Alice Martin <alice@example.invalid> (the organizer) — answered on your calendar only, the message unsent (--send answers them)\n');
  assert.equal(b.calls('respondToEvent')[0].args[3].notify, false);
  r = b.cli(['calendar', 'decline', '#2', '--send']);
  assert.equal(r.stdout, '✓ declined (organizer notified)\n');
  r = b.cli(['calendar', 'accept', '#1', '--send']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /that event is not a meeting invitation/);
});

test('--send whose outcome is not known: "may have been sent", exit 4; a definite refusal: exit 1 as before', () => {
  fresh(undefined, { calendarFails: 'reset' });
  b.cli(['calendar', '--from', '2025-03-04']);
  for (const [argv, said] of [
    [['calendar', 'create', '--subject', 'X', '--start', '2025-03-04 9am', '--attendees', 'a@example.invalid', '--send'], /the event may have been created and its invitations sent: look at your calendar \(and Sent\) before trying again: doing it again may send it twice/],
    [['calendar', 'update', '#2', '--subject', 'X', '--send'], /the change may have been made and its attendees told/],
    [['calendar', 'delete', '#2', '--send'], /the event may have been deleted and its cancellation sent/],
    [['calendar', 'accept', '#2', '--send'], /the answer may have been recorded and sent to the organizer/]
  ]) {
    const r = b.cli(argv);
    assert.equal(r.status, 4, argv.join(' '));
    assert.match(r.stderr, said, argv.join(' '));
  }
  // an HTTP 5xx on the request that tells them (a gateway's 502 in front of Exchange, Google's 503): not known either
  for (const kind of ['gateway', 'google-5xx']) {
    fresh(undefined, { calendarFails: kind });
    b.cli(['calendar', '--from', '2025-03-04']);
    for (const argv of [['calendar', 'update', '#2', '--subject', 'X', '--send'], ['calendar', 'accept', '#2', '--send']]) {
      const r = b.cli(argv);
      assert.equal(r.status, 4, `${kind}: ${argv.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, /may have been (made|recorded)/, kind);
    }
  }
  // without --send nothing is mailed, and a failure is a failure
  fresh(undefined, { calendarFails: 'refused' });
  b.cli(['calendar', '--from', '2025-03-04']);
  const r = b.cli(['calendar', 'accept', '#2', '--send']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /recipient refused/);
  assert.doesNotMatch(r.stderr, /may have been/);
});

test('freebusy: who is busy when', () => {
  fresh({ work: EWS }, { freebusy: [
    { email: 'bob@example.invalid', ok: true, view: 'Detailed', events: [{ start: '2025-03-04T09:00:00Z', end: '2025-03-04T10:00:00Z', status: 'Busy', subject: 'Standup', location: 'Room 4' }, { start: '2025-03-04T13:00:00Z', end: '2025-03-04T14:00:00Z', status: 'Tentative' }] },
    { email: 'carol@example.invalid', ok: true, view: 'FreeBusy', events: [] },
    { email: 'eve@example.invalid', ok: false, error: 'not found' }
  ] });
  const r = b.cli(['calendar', 'freebusy', 'bob@example.invalid,carol@example.invalid,eve@example.invalid', '--from', '2025-03-04', '--interval', '15']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    'bob@example.invalid (Detailed)',
    '   Tue Mar 04 09:00–10:00  Busy  Standup · Room 4',
    '   Tue Mar 04 13:00–14:00  Tentative',
    'carol@example.invalid (FreeBusy)',
    '   free the whole window',
    'eve@example.invalid — not found',
    ''
  ].join('\n'));
  assert.deepEqual(b.calls('getFreeBusy')[0].args[0], { emails: ['bob@example.invalid', 'carol@example.invalid', 'eve@example.invalid'], start: '2025-03-04T00:00:00.000Z', end: '2025-03-05T00:00:00.000Z', intervalMinutes: 15 });
});

test('free: the common free slots, in working hours', () => {
  // Monday 7 January 2030 (ahead: slots in the past are never offered), busy 9:00–10:00
  const merged = '0'.repeat(18) + '22' + '0'.repeat(28);
  fresh({ work: EWS }, { freebusy: [{ email: 'bob@example.invalid', ok: true, view: 'FreeBusy', merged, events: [] }] });
  let r = b.cli(['calendar', 'free', 'bob@example.invalid', '--from', '2030-01-07', '--to', '2030-01-08', '--max', '3', '--duration', '30m']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '30 min, everyone free: bob@example.invalid\n  #1 Mon Jan 07 10:00–10:30\n  #2 Mon Jan 07 10:30–11:00\n  #3 Mon Jan 07 11:00–11:30\n');
  r = b.cli(['calendar', 'free', 'bob@example.invalid', '--from', '2030-01-07', '--to', '2030-01-08', '--hours', '9-10']);
  assert.equal(r.stdout, 'no common 30-minute slot for bob@example.invalid in that window\n');
});

test('the calendar\'s options: each subcommand knows its own, checked before anything is asked', () => {
  // every option of a subcommand is one the command line parses for calendar
  for (const s of SUBCOMMANDS) for (const o of s.options) assert.ok(Object.hasOwn(CALENDAR_OPTIONS, o), `${s.names[0]} --${o}`);
  fresh();
  b.cli(['calendar', '--from', '2025-03-04']);
  b.clearCalls();
  for (const [argv, said] of [
    [['calendar', '--subject', 'x'], /--subject is not an option of daywatch calendar agenda/],
    [['calendar', 'create', '--subject', 'x', '--start', 'tomorrow', '--mailbox', 'a@b'], /--mailbox is not an option of daywatch calendar create/],
    [['calendar', 'delete', '#2', '--message', 'bye'], /--message is not an option of daywatch calendar delete/],
    [['calendar', 'accept', '#2', '--notify'], /--notify is not an option of daywatch calendar/],
    [['calendar', 'free', 'a@b', '--duration'], /--duration needs a value/],
    [['calendar', 'create', '--all-day=yes'], /--all-day takes no value/],
    [['calendar', 'bogus'], /unknown calendar command "bogus" — see: daywatch calendar --help/]
  ]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, said, argv.join(' '));
  }
  for (const sub of ['show', 'update', 'delete', 'accept', 'freebusy', 'free']) {
    const r = b.cli(['calendar', sub]);
    assert.equal(r.status, 1, sub);
    assert.match(r.stderr, new RegExp(`usage: daywatch calendar ${sub} `), sub);
  }
  assert.deepEqual(b.calls(), []);
  const h = b.cli(['calendar', 'delete', '#2', '--help']);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /^daywatch calendar /);
  assert.match(h.stdout, /daywatch calendar free a@b\[,c@d\]/);
  assert.deepEqual(b.calls(), [], 'help deletes nothing');
});

test('#N with an --account other than its own is refused before anything is asked or anyone told', () => {
  fresh({ work: EWS, personal: EWS });
  b.cli(['calendar', '--from', '2025-03-04', '--account', 'work']);
  b.clearCalls();
  for (const argv of [['calendar', 'delete', '#2', '--account', 'personal'], ['calendar', 'accept', '#2', '--account', 'personal'], ['calendar', 'update', '#2', '--subject', 'X', '--account', 'personal'], ['calendar', 'show', '#2', '--account', 'personal'], ['calendar', 'delete', 'work:e1', '--account', 'personal']]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /that event is of account "work", not "personal": nothing was done/, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
  const r = b.cli(['calendar', 'delete', '#2', '--account', 'work']);
  assert.equal(r.status, 0, r.stderr);
});

test('#N of an agenda older than an hour: refused for update, delete and the answers, still shown', () => {
  fresh();
  b.cli(['calendar', '--from', '2025-03-04']);
  const old = new Date(Date.now() - 2 * 3600e3);
  fs.utimesSync(path.join(b.dir, 'last-calendar.json'), old, old);
  b.clearCalls();
  for (const argv of [['calendar', 'delete', '#2'], ['calendar', 'update', '#2', '--subject', 'X'], ['calendar', 'accept', '#2'], ['calendar', 'tentative', '#2'], ['calendar', 'decline', '#2']]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /line 2 is from a listing made 2 hours ago, too old to act on: run daywatch calendar again, or give the id/, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
  assert.equal(b.cli(['calendar', 'show', '#2']).status, 0);
  assert.equal(b.cli(['calendar', 'delete', 'work:e1']).status, 0, 'the id itself is fine');
});

test('hostile events cannot drive the terminal: escapes in a title, a location, an organiser and the notes are removed', () => {
  const ESC = '\x1b';
  const evil = { id: 'work:e9', changeKey: 'k9', subject: `Lunch${ESC}[2J${ESC}]0;pwned\x07\u202eok`, start: '2025-03-04T12:00:00Z', end: '2025-03-04T13:00:00Z', isMeeting: true,
    organizerName: `Eve${ESC}]8;;https://evil.invalid${ESC}\\`, organizerEmail: `eve${ESC}[8m@example.invalid`, myResponse: 'NoResponseReceived', location: `Room${ESC}[31m 1`, showAs: 'Busy',
    attendees: [{ name: `Mal${ESC}[1Alory`, email: 'm@example.invalid', role: 'Required', response: 'Unknown' }], body: `notes ${ESC}]52;c;ZXZpbA==\x07here` };
  fresh({ work: EWS }, { events: { work: [evil] } });
  const outs = [b.cli(['calendar', '--from', '2025-03-04']), b.cli(['calendar', 'show', '#1'])];
  for (const r of outs) {
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/, JSON.stringify(r.stdout));
  }
  assert.match(outs[0].stdout, /Lunchok · Room 1 — Eve/);
  assert.match(outs[1].stdout, /Mallory/);
  assert.match(outs[1].stdout, /\nnotes here\n$/);
});

test('a calendar id of another account than --account is refused before anything is asked or anyone invited', () => {
  fresh({ work: EWS, personal: EWS });
  const workCal = 'work:' + 'A'.repeat(60);
  for (const argv of [
    ['calendar', 'create', '--account', 'personal', '--calendar', workCal, '--subject', 'X', '--start', '2025-03-04 10:00', '--attendees', 'a@example.invalid'],
    ['calendar', '--account', 'personal', '--calendar', workCal]
  ]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /that calendar is of account "work", not "personal": nothing was done/);
  }
  assert.deepEqual(b.calls(), []);
  // the same account, or a calendar named with a colon in its name, is fine
  assert.equal(b.cli(['calendar', '--account', 'work', '--calendar', workCal, '--from', '2025-03-04']).status, 0);
});

test('an error carrying a server\'s words is cleaned; with --json it is a JSON object, escaped', () => {
  const evilName = 'Team\x1b]52;c;ZXZpbA==\x07\x9d0;t\x9c\u202e';
  fresh({ work: EWS }, { calendars: { work: [{ id: 'work:c1', name: evilName }] } });
  let r = b.cli(['calendar', '--calendar', 'Nope', '--from', '2025-03-04']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no calendar named "Nope" on work — have: Team/);
  assert.doesNotMatch(r.stderr, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e]/, JSON.stringify(r.stderr));
  r = b.cli(['calendar', '--calendar', 'Nope', '--from', '2025-03-04', '--json']);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e]/, JSON.stringify(r.stderr));
  assert.ok(JSON.parse(r.stderr).error.endsWith(evilName));
});

test('a bare number is the line of the last agenda, as #N is (quoted): show, update, delete, accept; the freshness and account rules the same', () => {
  fresh({ work: EWS, home: EWS });
  b.cli(['calendar', '--from', '2025-03-04']); // 1 work:e2, 2 work:e1
  b.clearCalls();
  assert.equal(b.cli(['calendar', 'show', '2']).stdout, b.cli(['calendar', 'show', '#2']).stdout);
  assert.deepEqual(b.calls('getEvent').map((c) => c.args[0]), ['work:e1', 'work:e1']);
  b.clearCalls();
  let r = b.cli(['calendar', 'update', '1', '--subject', 'Long weekend']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(b.calls('updateEvent')[0].args[0].id, 'work:e2');
  r = b.cli(['calendar', 'accept', '2']);
  assert.equal(r.status, 0, r.stderr);
  // another account's line: refused before anything is asked
  b.clearCalls();
  for (const argv of [['calendar', 'show', '2', '--account', 'home'], ['calendar', 'delete', '1', '--account', 'home'], ['calendar', 'decline', '2', '--account', 'home']]) {
    r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /that event is of account "work", not "home": nothing was done/, argv.join(' '));
  }
  // 0 and a number that is not whole: refused, saying what a line is
  assert.match(b.cli(['calendar', 'show', '0']).stderr, /0 is not a line of a listing: lines are numbered from 1/);
  assert.match(b.cli(['calendar', 'delete', '2.5']).stderr, /"2\.5" is neither a line of a listing/);
  assert.deepEqual(b.calls(), []);
  // an agenda older than an hour: refused for a change or an answer, still shown
  const old = new Date(Date.now() - 2 * 3600e3);
  fs.utimesSync(path.join(b.dir, 'last-calendar.json'), old, old);
  for (const argv of [['calendar', 'delete', '2'], ['calendar', 'update', '2', '--subject', 'X'], ['calendar', 'tentative', '2']]) {
    r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /line 2 is from a listing made 2 hours ago, too old to act on: run daywatch calendar again, or give the id/, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
  assert.equal(b.cli(['calendar', 'show', '2']).status, 0);
});

test('a calendar command that names an event given none (what the shell leaves of an unquoted #1): says so, and the bare-number form; nothing asked', () => {
  fresh();
  b.cli(['calendar', '--from', '2025-03-04']);
  b.clearCalls();
  for (const sub of ['show', 'update', 'delete', 'accept', 'tentative', 'decline']) {
    const r = b.cli(['calendar', sub]);
    assert.equal(r.status, 1, sub);
    assert.match(r.stderr, new RegExp(`no event named: give a line of the last listing as a bare number \\(daywatch calendar ${sub} 1[ )]`), sub);
    assert.match(r.stderr, /An unquoted #1 is a comment to the shell, which drops it and everything after it\nusage: daywatch calendar \w+ N \| <id>/, sub);
  }
  assert.deepEqual(b.calls(), []);
});
