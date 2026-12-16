// daywatch calendar (alias cal): the agenda and its subcommands. The agenda is remembered (src/listings.js) so that
// a number (daywatch calendar show 1) names one of its events.
//
// Mail to other people: nothing is mailed to anyone unless --send is given, as for compose and reply. With --send,
// creating an event with attendees sends them invitations, changing or deleting a meeting tells its attendees, and
// accept / tentative / decline answer the organiser (mailcore's calendar decides what a change sends, from the event
// as it is on the server). Without it the change is made on the user's own calendar only, notify passed down as an
// explicit false, and one line says who was not told and that --send tells them. --no-notify, the older switch, is
// still accepted and changes nothing (it is what happens without --send); given with --send it is refused.

import { loadConfig, accountNames, getAccount } from '../config.js';
import { rememberEvents, resolveEventNumber } from '../listings.js';
import { safeText, printJson, shown, say } from '../safe-text.js';
import { MONTHS, DAYS, pad2, spin, warnAccount, sameAccount, noReference } from './shared.js';
import { sendOutcomeUnknown, unknownSend } from '../send-outcome.js';

// Every piece of an event or a calendar that is printed goes through safeText (src/safe-text.js) before daywatch's own
// formatting and colours; --json goes through printJson, which escapes every control character instead.
const one = (s) => safeText(s).replace(/[\n\t]/g, ' ');

/** Each subcommand (its names) and the options it knows, beside --account and --json. */
export const SUBCOMMANDS = [
  { names: ['agenda', 'list', 'upcoming'], options: ['days', 'from', 'to', 'calendar', 'limit', 'ids'] },
  { names: ['calendars'], options: ['mailbox', 'ids'] },
  { names: ['show', 'read'], options: [] },
  { names: ['create', 'add', 'new'], options: ['subject', 'start', 'at', 'end', 'duration', 'location', 'body', 'attendees', 'optional', 'all-day', 'reminder', 'calendar', 'show-as', 'send', 'no-notify'] },
  { names: ['update', 'edit', 'move'], options: ['subject', 'start', 'end', 'duration', 'location', 'body', 'reminder', 'show-as', 'attendees', 'all-day', 'send', 'no-notify'] },
  { names: ['delete', 'rm', 'remove', 'cancel'], options: ['send', 'no-notify'] },
  { names: ['accept', 'tentative', 'decline'], options: ['message', 'send', 'no-notify'] },
  { names: ['freebusy', 'fb', 'busy'], options: ['from', 'to', 'interval'] },
  { names: ['free', 'slots', 'find'], options: ['duration', 'days', 'from', 'to', 'hours', 'weekends', 'tentative-ok', 'max'] }
];

/** Every option of every subcommand, each → whether it takes a value: what bin/daywatch.js parses for `calendar`. */
export const CALENDAR_OPTIONS = {
  account: true, json: false, ids: false, days: true, from: true, to: true, calendar: true, limit: true, mailbox: true,
  subject: true, start: true, at: true, end: true, duration: true, location: true, body: true, attendees: true,
  optional: true, 'all-day': false, reminder: true, 'show-as': true, send: false, 'no-notify': false, message: true, interval: true,
  hours: true, weekends: false, 'tentative-ok': false, max: true
};

/** People, on one line, cleaned: "Bob <bob@example.com>, carol@example.com" (an address alone, a name with it). */
export function peopleLine(list) {
  return list.map((p) => {
    if (typeof p === 'string') return one(p);
    const name = one(p?.name).trim();
    const email = one(p?.email).trim();
    return name && email && name !== email ? `${name} <${email}>` : email || name;
  }).filter(Boolean).join(', ') || '(nobody named)';
}

/** Who a change to a meeting tells: its attendees when it has them, else its organizer. */
function concerned(ev) {
  const att = (ev.attendees || []).filter((a) => a && (a.email || a.name));
  if (att.length) return att;
  return ev.organizerEmail ? [{ name: ev.organizerName, email: ev.organizerEmail }] : [];
}

const addressOf = (p) => String((typeof p === 'string' ? p : p?.email) || '').trim().toLowerCase();
/** The attendees an --attendees list gives the event: each one already on it as the event names them, else the address given. */
function attendeesAfter(ev, given) {
  const before = (ev.attendees || []).filter((a) => a && a.email);
  return given.map((g) => before.find((a) => addressOf(a) === addressOf(g)) || g);
}
/** The attendees an --attendees list takes off the event: those on it before that it does not name. */
function attendeesRemoved(ev, given) {
  const after = new Set(given.map(addressOf));
  return (ev.attendees || []).filter((a) => a && (a.email || a.name) && !after.has(addressOf(a)));
}

/**
 * A call that mails other people (`mails`: --send given, and the change is one that tells someone): an outcome not
 * known (src/send-outcome.js) is said as such, exit code 4, never as a failure to try again (`what`: what may have
 * happened). A definite refusal is thrown as it is.
 */
async function sending(mails, what, promise) {
  try {
    return await promise;
  } catch (e) {
    if (mails && sendOutcomeUnknown(e)) throw unknownSend(`${what}: look at your calendar (and Sent) before trying again: doing it again may send it twice`, e);
    throw e;
  }
}

// (bin/daywatch.js reads CALENDAR_OPTIONS when it starts: this module loads mailcore only as a subcommand runs)
const multiAccount = () => accountNames(loadConfig()).length > 1;

export async function calendar(ctx) {
  const { flag, has, dim, bold, cyan, green } = ctx;
  const sub = ctx.positional(0) ?? 'agenda';
  const known = SUBCOMMANDS.find((s) => s.names.includes(sub));
  if (!known) throw new Error(`unknown calendar command "${sub}" — see: daywatch calendar --help`);
  // an option of another subcommand stops this one before anything is asked of a server
  const odd = [...ctx.options.keys()].find((k) => k !== 'account' && k !== 'json' && !known.options.includes(k));
  if (odd) throw new Error(`--${odd.slice(0, 40)} is not an option of daywatch calendar ${sub} (daywatch calendar --help)`);
  const { calendar: cal, splitId } = await import('../core.js'); // (mailcore, once a subcommand is known to run)
  const token = ctx.positional(1);
  const account = flag('account') || undefined;
  const when = (v, d) => (v ? cal.parseWhen(v) : d);
  // nothing goes to anyone without --send; --no-notify (older) is what happens without it, and contradicts it
  if (has('send') && has('no-notify')) throw new Error('--send and --no-notify contradict each other: give --send to tell the other people, nothing to tell no one');
  const notify = has('send');
  const out = (o) => printJson(o);
  // a calendar given by id ("work:…") must be of --account's account, before anything is asked
  sameAccount(flag('calendar'), account, 'calendar');
  // an event's id: a line N of the last agenda (no older than an hour for a command that changes something or answers) or
  // an id; one of another account than --account's is refused before anything is asked of a server
  const eventId = (t, fresh = false) => {
    const id = resolveEventNumber(t, { fresh }) ?? t;
    if (!splitId(id).account) return `${getAccount(loadConfig(), flag('account')).name}:${id}`;
    sameAccount(id, account, 'event');
    return id;
  };

  switch (known.names[0]) {
    case 'agenda': {
      const days = Number(flag('days')) || 7;
      const start = when(flag('from'), cal.dayStart());
      const end = when(flag('to'), new Date(start.getTime() + days * 86400e3));
      const items = await spin(ctx, 'loading calendar…', cal.listEvents({ account, start, end, calendar: flag('calendar') || undefined, limit: Number(flag('limit')) || 200, onError: warnAccount(ctx) }));
      return printEvents(ctx, items, { start, end });
    }
    case 'calendars': {
      const list = await spin(ctx, 'loading calendars…', cal.listCalendars(account, { mailbox: flag('mailbox') || undefined, onError: warnAccount(ctx) }));
      if (ctx.asJson) return out(list);
      if (list.length === 0) return say(dim('(no calendars)'));
      const multi = multiAccount();
      for (const c0 of list) {
        const c = { ...c0, name: one(c0.name), owner: c0.owner && one(c0.owner), mailbox: c0.mailbox && one(c0.mailbox), id: c0.id && one(c0.id) };
        say` ${c.isDefault ? green('●') : c.shared ? cyan('⇄') : ' '} ${multi ? ctx.yellow(c.account.padEnd(10)) : ''}${bold(c.name)} ${dim(c.shared ? `shared${c.owner ? ' — ' + c.owner : ''}${c.mailbox ? ` <${c.mailbox}>` : c.id && c.id.includes('@') && !c.owner ? ` <${c.id.split(':').slice(1).join(':')}>` : ''}` : `${c.itemCount != null ? c.itemCount + ' item(s)' : c.writable === false ? 'read-only' : ''}${c.mailbox ? ' · shared by ' + c.mailbox : ''}`)}${has('ids') && c.id ? dim('\n     id: ' + c.id) : ''}`;
      }
      if (list.some((c) => c.shared)) say(dim('\n ⇄ shared calendars: daywatch calendar --calendar "<name>"'));
      return;
    }
    case 'show': {
      if (!token) throw noReference('event', 'daywatch calendar show N | <id>', 'daywatch calendar show 1');
      const ev = await spin(ctx, 'reading event…', cal.readEvent(eventId(token)));
      if (ctx.asJson) return out(ev);
      return printEvent(ctx, ev);
    }
    case 'create': {
      const subject = flag('subject');
      const startRaw = flag('start') || flag('at');
      if (!subject || !startRaw) throw new Error('usage: daywatch calendar create --subject S --start D [--end D | --duration 30m] [--location L] [--body B] [--attendees a,b] [--optional c] [--all-day] [--reminder N] [--calendar C] [--send]');
      const allDay = has('all-day');
      const start = cal.parseWhen(startRaw);
      const end = flag('end') ? cal.parseWhen(flag('end')) : new Date(start.getTime() + (allDay ? 86400e3 : cal.parseDuration(flag('duration'), 30) * 60e3));
      const split = (v) => (v ? v.split(/[,\s]+/).filter(Boolean) : []);
      const attendees = split(flag('attendees'));
      const optionalAttendees = split(flag('optional'));
      const invited = [...attendees, ...optionalAttendees];
      const r = await spin(ctx, 'creating event…', sending(notify && invited.length > 0, 'the event may have been created and its invitations sent', cal.createEvent({
        account, calendar: flag('calendar') || undefined, subject, start, end, allDay,
        location: flag('location') || undefined, body: flag('body') || undefined,
        attendees, optionalAttendees,
        reminderMinutes: flag('reminder') != null ? Number(flag('reminder')) : undefined,
        showAs: flag('show-as') || undefined, notify
      })));
      // (with notify off, every backend of mailcore writes the attendees on the event and sends nothing: Exchange
      // SendToNone, Google sendUpdates=none, CalDAV SCHEDULE-AGENT=CLIENT)
      const notTold = notify ? [] : invited;
      // sent: someone was mailed (--send, and someone to invite): --send with nobody on the event mails no one
      const sent = notify && invited.length > 0;
      if (ctx.asJson) return out({ ...r, sent, notTold });
      say`${green('✓')} created ${bold(one(subject))} — ${fmtRange(start, end, allDay)}${sent ? dim(' (invitations sent)') : ''}`;
      if (notTold.length) say(dim(`  no invitation was sent: ${peopleLine(notTold)} ${notTold.length === 1 ? 'is' : 'are'} recorded on the event but not told (--send invites them)`));
      else if (notify && !sent) say(dim('  no invitation was sent: there was nobody to tell (no attendees)'));
      return say(dim('id: ' + one(r.id)));
    }
    case 'update': {
      if (!token) throw noReference('event', 'daywatch calendar update N | <id> [--subject S] [--start D] [--end D] [--location L] [--body B] [--reminder N] [--attendees a,b] [--send]', 'daywatch calendar update 1 --location "Room 9"');
      const fields = {};
      if (flag('subject') != null) fields.subject = flag('subject');
      if (flag('start')) fields.start = cal.parseWhen(flag('start'));
      if (flag('end')) fields.end = cal.parseWhen(flag('end'));
      if (flag('duration') && fields.start) fields.end = new Date(fields.start.getTime() + cal.parseDuration(flag('duration')) * 60e3);
      if (flag('location') != null) fields.location = flag('location');
      if (flag('body') != null) fields.body = flag('body');
      if (flag('reminder') != null) fields.reminderMinutes = Number(flag('reminder'));
      if (flag('show-as')) fields.showAs = flag('show-as');
      if (flag('attendees') != null) fields.attendees = flag('attendees').split(/[,\s]+/).filter(Boolean);
      if (has('all-day')) fields.allDay = true;
      if (Object.keys(fields).length === 0) throw new Error('nothing to change — pass --subject / --start / --end / --location / --body / --reminder / --attendees');
      const id = eventId(token, true);
      const ev = await spin(ctx, 'reading event…', cal.readEvent(id));
      const r = await spin(ctx, 'updating event…', sending(notify && ev.isMeeting, 'the change may have been made and its attendees told', cal.updateEvent({ id, ...fields, notify })));
      // who would be told: with --attendees, everyone it concerns, the attendees before the change (as read above) and
      // after it, those removed said as such; else the meeting's own (its organizer, for one I am invited to)
      const removed = fields.attendees ? attendeesRemoved(ev, fields.attendees) : [];
      const who = fields.attendees ? [...attendeesAfter(ev, fields.attendees), ...removed] : ev.isMeeting ? concerned(ev) : [];
      const told = notify && !!ev.isMeeting;
      const notTold = told ? [] : who;
      const notRemoved = told ? [] : removed;
      if (ctx.asJson) return out({ ...r, sent: told, notTold, ...(fields.attendees ? { removed: notRemoved } : {}) });
      say`${green('✓')} updated ${dim(one(r.id))}${told ? dim(' (attendees notified)') : ''}`;
      if (notTold.length) {
        const stay = notTold.filter((p) => !removed.includes(p));
        const named = [stay.length ? peopleLine(stay) : '', notRemoved.length ? `removed from it: ${peopleLine(notRemoved)}` : ''].filter(Boolean).join('; ');
        if (ev.isMeeting) say(dim(`  not told: ${named} — changed on your calendar only (--send tells them)`));
        else say(dim(`  not told: ${named} — mailcore sends nothing when attendees are added to an appointment: make a meeting with daywatch calendar create --attendees … --send`));
      }
      return;
    }
    case 'delete': {
      if (!token) throw noReference('event', 'daywatch calendar delete N | <id> [--send]', 'daywatch calendar delete 1');
      const id = eventId(token, true);
      const ev = await cal.readEvent(id);
      await spin(ctx, 'deleting event…', sending(notify && ev.isMeeting, 'the event may have been deleted and its cancellation sent', cal.deleteEvent(id, { changeKey: ev.changeKey, notify })));
      const notTold = ev.isMeeting && !notify ? concerned(ev) : [];
      if (ctx.asJson) return out({ ok: true, id, sent: notify && !!ev.isMeeting, notTold });
      say`${green('✓')} deleted ${bold(one(ev.subject))}${ev.isMeeting && notify ? dim(' (attendees notified)') : ''}`;
      if (notTold.length) say(dim(`  not told: ${peopleLine(notTold)} — removed from your calendar only, no cancellation sent (--send tells them)`));
      return;
    }
    case 'accept': {
      if (!token) throw noReference('event', `daywatch calendar ${sub} N | <id> [--message M] [--send]`, `daywatch calendar ${sub} 1`);
      const id = eventId(token, true);
      const ev = await spin(ctx, 'reading event…', cal.readEvent(id));
      await spin(ctx, `${sub}ing…`, sending(notify, 'the answer may have been recorded and sent to the organizer', cal.respondToEvent(id, sub, { message: flag('message') || undefined, notify })));
      const organizer = ev.organizerEmail ? [{ name: ev.organizerName, email: ev.organizerEmail }] : [];
      const notTold = notify ? [] : organizer;
      if (ctx.asJson) return out({ ok: true, id, response: sub, sent: notify, notTold });
      say`${green('✓')} ${sub === 'tentative' ? 'tentatively accepted' : sub === 'decline' ? 'declined' : 'accepted'}${notify ? dim(' (organizer notified)') : ''}`;
      if (!notify) say(dim(`  not told: ${notTold.length ? `${peopleLine(notTold)} (the organizer)` : 'the organizer'} — answered on your calendar only${flag('message') ? ', the message unsent' : ''} (--send answers them)`));
      return;
    }
    case 'freebusy': {
      if (!token) throw new Error('usage: daywatch calendar freebusy a@b[,c@d] [--from D] [--to D] [--interval 30]');
      const emails = token.split(/[,\s]+/).filter(Boolean);
      const start = when(flag('from'), cal.dayStart());
      const end = when(flag('to'), new Date(start.getTime() + 86400e3));
      const r = await spin(ctx, 'asking the server…', cal.freeBusy({ account, emails, start, end, intervalMinutes: Math.max(5, Number(flag('interval')) || 30) }));
      if (ctx.asJson) return out(r);
      for (const p of r) {
        say`${cyan(one(p.email))} ${dim(p.ok ? `(${one(p.view)})` : '— ' + one(p.error))}`;
        if (!p.ok) continue;
        if (p.events.length === 0) say(dim('   free the whole window'));
        for (const e of p.events) say`   ${fmtRange(e.start, e.end)}  ${busyColor(ctx, one(e.status))}${e.subject ? '  ' + one(e.subject) : ''}${e.location ? dim(' · ' + one(e.location)) : ''}`;
      }
      return;
    }
    case 'free': {
      if (!token) throw new Error('usage: daywatch calendar free a@b[,c@d] [--duration 30m] [--days 5] [--from D] [--hours 9-18] [--weekends] [--tentative-ok] [--max N]');
      const emails = token.split(/[,\s]+/).filter(Boolean);
      const start = when(flag('from'), new Date());
      const end = when(flag('to'), new Date(start.getTime() + (Number(flag('days')) || 5) * 86400e3));
      const hours = (flag('hours') || '9-18').split('-').map(Number);
      const r = await spin(ctx, 'finding free slots…', cal.findFreeSlots({
        account, emails, start, end, durationMinutes: cal.parseDuration(flag('duration'), 30),
        hoursFrom: hours[0], hoursTo: hours[1] || 18, weekends: has('weekends'), tentativeOk: has('tentative-ok'), max: Number(flag('max')) || 10
      }));
      if (ctx.asJson) return out(r);
      if (r.slots.length === 0) return say(dim(`no common ${r.durationMinutes}-minute slot for ${emails.join(', ')} in that window`));
      say(dim(`${r.durationMinutes} min, everyone free: ${emails.join(', ')}`));
      r.slots.forEach((s, i) => say` ${dim(('#' + (i + 1)).padStart(3))} ${fmtRange(s.start, s.end)}`);
      return;
    }
  }
}

const day = (d) => `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${pad2(d.getDate())}`;
const hm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** "Tue Mar 04 09:00–09:30", "Tue Mar 04 (all day)", or across days with →. */
export function fmtRange(start, end, allDay = false) {
  const s = new Date(start);
  const e = new Date(end);
  if (isNaN(s) || isNaN(e)) return `${one(start)} → ${one(end)}`;
  if (allDay) {
    const lastDay = new Date(e.getTime() - 1);
    return day(s) === day(lastDay) ? `${day(s)} (all day)` : `${day(s)} → ${day(lastDay)} (all day)`;
  }
  const sameDay = s.toDateString() === e.toDateString();
  return sameDay ? `${day(s)} ${hm(s)}–${hm(e)}` : `${day(s)} ${hm(s)} → ${day(e)} ${hm(e)}`;
}

function busyColor(ctx, status) {
  const s = String(status || '');
  if (/free/i.test(s)) return ctx.green(s);
  if (/tentative/i.test(s)) return ctx.yellow(s);
  return ctx.paint('31', s || 'Busy');
}

/** The agenda, by day, numbered for `daywatch calendar show N`; remembered first (with --json too). */
function printEvents(ctx, items, { start, end } = {}) {
  const { dim, bold, yellow, paint } = ctx;
  rememberEvents(items);
  if (ctx.asJson) return printJson(items);
  if (items.length === 0) return say(dim(`(no events ${start ? fmtRange(start, end).replace('–', ' → ') : ''})`));
  const multi = multiAccount();
  let lastDay = '';
  items.forEach((e, idx) => {
    const s = new Date(e.start);
    const dayKey = s.toDateString();
    if (dayKey !== lastDay) {
      lastDay = dayKey;
      const today = s.toDateString() === new Date().toDateString();
      say`\n${bold(`${DAYS[s.getDay()]} ${MONTHS[s.getMonth()]} ${s.getDate()}`)}${today ? dim('  (today)') : ''}`;
    }
    const time = e.allDay ? dim('all day     ') : `${hm(s)}–${hm(new Date(e.end))}`;
    const n = dim(('#' + (idx + 1)).padStart(3));
    const mark = e.isCancelled ? paint('31', '✗') : e.myResponse === 'NoResponseReceived' && e.isMeeting ? yellow('?') : e.myResponse === 'Tentative' ? yellow('~') : ' ';
    let subject = one(e.subject) || dim('(no subject)');
    if (e.isCancelled) subject = shown`${dim('CANCELLED: ')}${subject}`;
    const where = e.location ? dim(' · ' + one(e.location).slice(0, 40)) : '';
    const who = e.isMeeting && e.organizerName ? dim(' — ' + one(e.organizerName)) : '';
    const acct = multi ? yellow(String(e.account).slice(0, 9).padEnd(10)) : '';
    say` ${mark} ${n} ${time} ${acct}${subject}${where}${who}${e.isRecurring ? dim(' ↻') : ''}`;
    if (ctx.has('ids')) say(dim(shown`           id: ${e.id}`));
  });
  say(dim(shown`\n ${items.length} event(s) — details: daywatch calendar show <n>   ${yellow('?')} = invitation awaiting your reply`));
}

function printEvent(ctx, ev) {
  const { dim, bold, cyan, green, yellow, paint } = ctx;
  if (multiAccount()) say`${dim('Account:')}  ${yellow(ev.account)}`;
  say`${dim('Subject:')}  ${bold(one(ev.subject))}${ev.isCancelled ? paint('31', '  (cancelled)') : ''}`;
  say`${dim('When:')}     ${fmtRange(ev.start, ev.end, ev.allDay)}${ev.isRecurring ? dim('  (recurring)') : ''}`;
  if (ev.location) say`${dim('Where:')}    ${one(ev.location)}`;
  if (ev.organizerEmail) say`${dim('Organizer:')}${cyan(` ${one(ev.organizerName)} <${one(ev.organizerEmail)}>`)}`;
  if (ev.isMeeting) say`${dim('Response:')} ${one(ev.myResponse)}`;
  say`${dim('Show as:')}  ${one(ev.showAs)}${ev.reminderMinutes != null ? dim(`  · reminder ${ev.reminderMinutes} min before`) : ''}`;
  if (ev.attendees && ev.attendees.length) {
    say(dim('Attendees:'));
    for (const a of ev.attendees) say`   ${one(a.name || a.email)} ${dim('<' + one(a.email) + '>')} ${dim(one(a.role))} ${a.response === 'Accept' ? green(a.response) : a.response === 'Decline' ? paint('31', a.response) : dim(one(a.response))}`;
  }
  say(dim('id: ' + one(ev.id)));
  const body = safeText(ev.body).trim();
  if (body) say`\n${body}`;
}
