// The calendar side of the interface: the agenda's data (also the status line's "next" event) and the agenda and event
// screens. The parent owns the keyboard. Every title, location, calendar name, organizer, attendee and body is cleaned
// (src/ui/text.js) before it is measured or shown.

import { useState, useEffect, useCallback, useRef } from 'react';
import { MONTHS, DAYS, pad2 } from '../commands/shared.js';
import { fmtRange } from '../commands/calendar.js';
import { html } from './h.js';
import { one, textLines, truncate, fit } from './text.js';
import { useCoalesced } from './live.js';

const SPANS = [7, 30, 1];
const ALL = { key: 'all', label: 'all calendars' };
const OWN = { key: 'own', label: 'my calendar', tag: 'me' };
// one colour per calendar tag, in listing order (own calendars by account first)
const PALETTE = ['cyan', 'yellow', 'magenta', 'green', 'blue', 'red', 'cyanBright', 'yellowBright', 'magentaBright', 'greenBright'];
const shortName = (s) => truncate(one(s).replace(/\s+/g, ' ').trim(), 10);
const RELOAD_MS = 5 * 60e3;
/** The watcher's calendar events (each bumps `tick`): one reload for a burst of them, this long after the first. */
const TICK_RELOAD_MS = 800;
const firstLine = (e) => one(String(e?.message ?? e).split('\n')[0]);

/** The accounts with a calendar (none: no agenda). */
export function calendarAccountsOf(cal) {
  try { return cal.calendarAccounts(); } catch { return []; }
}

/**
 * The agenda: events for the next `days` of the chosen calendar, reloaded every 5 minutes and whenever `tick`
 * changes (the parent bumps it on the watcher's calendar events): one reload at a time, at most one waiting, the
 * answer of one no longer current (another span, another calendar) dropped. `enabled`: there is a calendar account.
 */
export function useAgenda({ cal, enabled, tick, onError }) {
  const [days, setDays] = useState(7);
  const [cals, setCals] = useState([ALL, OWN]); // ALL (merged) + OWN + every other calendar
  const [calIdx, setCalIdx] = useState(0);
  // what was loaded, with the query it was loaded for: shown only while that query is the current one
  const [loaded, setLoaded] = useState({ query: null, events: [], at: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const current = cals[calIdx] || ALL;
  const gen = useRef(0);
  // the query (the span and the calendar): an answer is taken only for the query that is current when it comes, and a
  // change of query drops at once what is shown and whatever is still on its way (a request waiting its turn behind a
  // slow one is made later, for the query then current)
  const query = `${days}|${current.key}`;
  const queryRef = useRef(query);
  if (queryRef.current !== query) { queryRef.current = query; gen.current++; }
  const events = loaded.query === query ? loaded.events : [];
  const loadedAt = loaded.query === query ? loaded.at : null;
  useEffect(() => { setError(null); }, [query]);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const reloadNow = useCallback(async () => {
    if (!enabled) return;
    const g = ++gen.current;
    const asked = query;
    const still = () => alive.current && g === gen.current && queryRef.current === asked;
    setLoading(true);
    setError(null);
    try {
      const start = cal.dayStart(new Date());
      const end = cal.dayStart(new Date(), days);
      const err = (name, e) => onError?.(`${one(name)}: ${firstLine(e)}`);
      // calendar: 'me' for own calendars (response marks, the next event); calTag: what the list shows
      const fromOne = (c) => cal.listEvents({ account: c.account, calendar: c.spec, start, end, limit: 500, onError: err })
        .then((l) => l.map((e) => ({ ...e, calendar: c.tag, calTag: c.key === 'own' ? one(e.account) : c.tag })))
        .catch((e) => { err(c.label, e); return []; });
      const sources = current.key === 'all' ? cals.filter((c) => c.key !== 'all') : [current];
      const list = (await Promise.all(sources.map(fromOne))).flat().sort((a, b) => new Date(a.start) - new Date(b.start));
      if (!still()) return;
      setLoaded({ query: asked, events: list, at: Date.now() });
    } catch (e) {
      if (still()) setError(firstLine(e));
    } finally {
      if (still()) setLoading(false);
    }
  }, [enabled, days, current, cals, query]);
  const request = useCoalesced(reloadNow, TICK_RELOAD_MS);
  const reload = useCallback(() => request({ now: true }), [request]);

  useEffect(() => { reload(); }, [reloadNow, reload]);
  const firstTick = useRef(true);
  useEffect(() => { if (firstTick.current) { firstTick.current = false; return; } request(); }, [tick, request]);
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => request(), RELOAD_MS);
    return () => clearInterval(t);
  }, [request, enabled]);

  // the other calendars, found once (each account's own default calendar is "own")
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    cal.listCalendars(undefined, { onError: (name, e) => onError?.(`${one(name)}: ${firstLine(e)}`) }).then((list) => {
      if (!alive) return;
      const multi = calendarAccountsOf(cal).length > 1;
      const others = list.filter((c) => !c.isDefault).map((c) => ({
        key: c.id, account: c.account || splitAccount(c.id),
        spec: c.shared ? c.name : c.id, // (a shared calendar is found by its name)
        label: one(`${c.name}${c.shared && c.mailbox ? ` (${c.mailbox})` : ''}${multi ? ` [${c.account || splitAccount(c.id)}]` : ''}`),
        name: one(c.name),
        tag: shortName(c.name)
      }));
      setCals([ALL, OWN, ...others]);
    }).catch((e) => onError?.(`calendars: ${firstLine(e)}`));
    return () => { alive = false; };
  }, [enabled]);

  const cycleCalendar = () => setCalIdx((i) => (i + 1) % cals.length);
  const cycleDays = () => setDays((d) => SPANS[(SPANS.indexOf(d) + 1) % SPANS.length]);
  const next = nextEvent(events);
  // the legend: own calendars by account, then the other calendars; colours follow this order
  const legend = [...calendarAccountsOf(cal).map((a) => ({ tag: one(a), label: `${one(a)} (my calendar)` })), ...cals.filter((c) => c.key !== 'all' && c.key !== 'own').map((c) => ({ tag: c.tag, label: c.name || c.label }))]
    .map((l, i) => ({ ...l, color: PALETTE[i % PALETTE.length] }));
  const colorOf = (tag) => legend.find((l) => l.tag === tag)?.color || 'white';
  return { enabled, events, loading, error, loadedAt, days, cycleDays, cal: current, cycleCalendar, reload, next, legend, colorOf };
}

/** The next event of my own calendars that has not ended. */
export function nextEvent(events, now = Date.now()) {
  return events.find((e) => !e.isCancelled && !e.allDay && (!e.calendar || e.calendar === 'me') && Date.parse(e.end) > now) || null;
}

export function nextLabel(ev, now = Date.now()) {
  if (!ev) return '';
  const start = Date.parse(ev.start);
  const mins = Math.round((start - now) / 60e3);
  const when = mins <= 0 ? 'now' : mins < 60 ? `in ${mins}m` : mins < 24 * 60 ? `in ${Math.floor(mins / 60)}h${mins % 60 ? (mins % 60) + 'm' : ''}` : `${DAYS[new Date(start).getDay()]} ${hm(new Date(start))}`;
  return `next: ${hm(new Date(start))} ${one(ev.subject) || '(no subject)'} (${when})`;
}

/** The agenda's rows: a row per day, then its events (days without any shown for short spans only). */
export function agendaRows(events, days, dayStart) {
  const byDay = new Map();
  for (const e of events) {
    const d = new Date(e.start);
    if (isNaN(d)) continue;
    const key = dayStart(d).getTime();
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(e);
  }
  const keys = new Set(byDay.keys());
  if (days <= 7) for (let i = 0; i < days; i++) keys.add(dayStart(new Date(), i).getTime());
  const rows = [];
  const today = dayStart(new Date()).getTime();
  for (const key of [...keys].sort((a, b) => a - b)) {
    const d = new Date(key);
    const rel = key === today ? 'Today' : key === today + 86400e3 ? 'Tomorrow' : '';
    rows.push({ kind: 'day', key: 'd' + key, label: `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${pad2(d.getDate())}`, rel, today: key === today });
    const evs = byDay.get(key) || [];
    if (!evs.length) rows.push({ kind: 'empty', key: 'e' + key });
    for (const e of evs) rows.push({ kind: 'event', key: e.id + key, ev: e });
  }
  return rows;
}

export function responseMark(ev) {
  if (ev.isCancelled) return { mark: '✗', color: 'red', text: 'cancelled' };
  // a response means something on my own calendar only (a shared one reports its owner's)
  if (!ev.isMeeting || (ev.calendar && ev.calendar !== 'me')) return { mark: ' ', color: undefined, text: '' };
  switch (ev.myResponse) {
    case 'Organizer': return { mark: '★', color: 'cyan', text: 'organizer' };
    case 'Accept': return { mark: '✓', color: 'green', text: 'accepted' };
    case 'Tentative': return { mark: '?', color: 'yellow', text: 'tentative' };
    case 'Decline': return { mark: '✗', color: 'red', text: 'declined' };
    default: return { mark: '!', color: 'magenta', text: 'needs reply' };
  }
}

/** Whether `y`, `t`, `n` may answer this event: a meeting on my own calendar, organised by someone else. */
export const answerable = (ev) => !!ev && ev.isMeeting && ev.myResponse !== 'Organizer' && (!ev.calendar || ev.calendar === 'me');

function hm(d) { return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
function splitAccount(id) { const i = String(id || '').indexOf(':'); return i > 0 ? id.slice(0, i) : ''; }

/** One event's row, as the pieces shown (cleaned, fitted). */
export function eventRow(e, { cols, tagW }) {
  const time = e.allDay ? 'all day' : `${hm(new Date(e.start))}–${hm(new Date(e.end))}`;
  const tag = tagW ? fit(e.calTag || '', tagW - 1) + ' ' : '';
  const subjW = Math.max(10, cols - (4 + 13 + 1 + tagW) - 2);
  const subject = fit(`${one(e.subject) || '(no subject)'}${e.location ? ' · ' + one(e.location) : ''}${e.isRecurring ? ' ↻' : ''}`, subjW);
  return { time: time.padEnd(13), tag, subject };
}

// --- screens -----------------------------------------------------------------

/** The agenda. `sel` indexes `rows` (only event rows are selected). */
export function AgendaList({ agenda, rows, sel, top, height, cols }) {
  const now = Date.now();
  const tagW = agenda.cal.key === 'all' ? Math.min(10, Math.max(2, ...rows.filter((r) => r.kind === 'event').map((r) => String(r.ev.calTag || '').length))) + 1 : 0;
  const shown = rows.slice(top, top + height).map((r, i) => {
    const idx = top + i;
    if (r.kind === 'day') return html`<Box key=${r.key}><Text bold color=${r.today ? 'cyan' : undefined}>${r.label}</Text>${r.rel ? html`<Text dimColor>  ${r.rel}</Text>` : null}</Box>`;
    if (r.kind === 'empty') return html`<Box key=${r.key}><Text dimColor>    (nothing)</Text></Box>`;
    const e = r.ev;
    const selected = idx === sel;
    const past = Date.parse(e.end) < now;
    const rm = responseMark(e);
    const row = eventRow(e, { cols, tagW });
    return html`
      <Box key=${r.key}>
        <Text inverse=${selected} wrap="truncate">
          <Text>  </Text>
          <Text color=${rm.color}>${rm.mark}</Text>
          <Text dimColor=${!selected && past}> ${row.time}</Text>
          ${row.tag ? html`<Text color=${agenda.colorOf(e.calTag)} dimColor=${!selected && past}>${row.tag}</Text>` : null}
          <Text dimColor=${!selected && past} strikethrough=${!!e.isCancelled}>${row.subject}</Text>
        </Text>
      </Box>`;
  });
  return html`
    <Box flexDirection="column" flexGrow=${1}>
      ${shown.length ? shown : html`<Text dimColor>  ${agenda.loading ? 'loading…' : agenda.error ? agenda.error : '(no events)'}</Text>`}
    </Box>`;
}

/** One event: its header, then attendees and body, scrolled. */
export function EventView({ ev, unsure, top, height, multi, calendarLabel, calendarColor }) {
  const rm = responseMark(ev);
  const shown = (ev.lines || []).slice(top, top + height);
  return html`
    <Box flexDirection="column" flexGrow=${1}>
      <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX=${1}>
        <Text wrap="truncate"><Text dimColor>Subject:   </Text><Text bold strikethrough=${!!ev.isCancelled}>${one(ev.subject) || '(no subject)'}</Text>${ev.isCancelled ? html`<Text color="red">  (cancelled)</Text>` : null}${multi && ev.account && !calendarLabel ? html`<Text dimColor>   [${one(ev.account)}]</Text>` : null}</Text>
        <Text wrap="truncate"><Text dimColor>When:      </Text>${fmtRange(ev.start, ev.end, ev.allDay)}${ev.isRecurring ? html`<Text dimColor>  (recurring)</Text>` : null}</Text>
        ${calendarLabel ? html`<Text wrap="truncate"><Text dimColor>Calendar:  </Text><Text color=${calendarColor}>■ ${one(calendarLabel)}</Text>${ev.account ? html`<Text dimColor>  (${one(ev.account)})</Text>` : null}</Text>` : null}
        ${ev.location ? html`<Text wrap="truncate"><Text dimColor>Where:     </Text>${one(ev.location)}</Text>` : null}
        ${ev.organizerName || ev.organizerEmail ? html`<Text wrap="truncate"><Text dimColor>Organizer: </Text><Text color="cyan">${one(ev.organizerName)}${ev.organizerEmail ? ` <${one(ev.organizerEmail)}>` : ''}</Text></Text>` : null}
        <Text wrap="truncate"><Text dimColor>Status:    </Text><Text color=${rm.color}>${rm.text || one(ev.showAs)}</Text>${rm.text ? html`<Text dimColor> · shown as ${one(ev.showAs)}</Text>` : null}${ev.reminderMinutes != null ? html`<Text dimColor> · reminder ${one(ev.reminderMinutes)} min before</Text>` : null}</Text>
        ${unsure ? html`<Text wrap="truncate" color="yellow">Answer:    ${one(unsure)} may have been sent: the organizer may already have been told</Text>` : null}
      </Box>
      <Box key=${`${ev.id}:${ev.loading ? 'loading' : 'body'}`} flexDirection="column" flexGrow=${1} paddingX=${1}>
        ${ev.loading ? html`<Text dimColor>loading…</Text>` : shown.map((l, i) => html`<Text key=${top + i} wrap="truncate-end">${l || ' '}</Text>`)}
      </Box>
    </Box>`;
}

/** The lines under the event's header: attendees, then the body, each cleaned. */
export function eventLines(ev, width) {
  const out = [];
  if (ev.attendees?.length) {
    out.push('Attendees:');
    for (const a of ev.attendees) {
      const resp = a.response === 'Accept' ? '✓' : a.response === 'Decline' ? '✗' : a.response === 'Tentative' ? '?' : ' ';
      out.push(`  ${resp} ${one(a.name || a.email)}${a.email && a.name ? ` <${one(a.email)}>` : ''}${a.role && String(a.role).toLowerCase() !== 'required' ? ` (${one(a.role)})` : ''}`);
    }
    out.push('');
  }
  const body = textLines(String(ev.body || '').trim());
  if (body.join('').trim()) for (const l of body) out.push(...wrap(l, width));
  return out.length ? out : ['(no description)'];
}

function wrap(line, width) {
  if (line.length <= width) return [line];
  const out = [];
  let cur = '';
  for (const w of line.split(' ')) {
    if ((cur + ' ' + w).trim().length > width && cur) { out.push(cur); cur = w; } else cur = (cur ? cur + ' ' : '') + w;
  }
  if (cur) out.push(cur);
  return out;
}
