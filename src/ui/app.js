// The interactive inbox and agenda (`daywatch ui`): the inbox across accounts (or one), unread marked, search, a
// message read (HTML as text, links numbered), its thread, marking read, a reply or reply-all written in $EDITOR, the
// agenda and its events. Live while a watcher runs (its events socket, src/ui/live.js); from the servers otherwise,
// refreshed on R and every 30 seconds. The status line shows the accounts as `daywatch status` knows them.
//
// Nothing is sent, answered or opened unless the person saw exactly what will happen and then confirmed it. A reply
// written here is saved as a DRAFT; sending it is a second action (S), and only for a draft that is saved, whose
// recipients were read back from the server, and that is the current one (not one a newer reply is replacing, not
// one being sent or sent). Answering an invitation (y / t / n in an event) tells the organizer by mail. A link is
// opened only an http or https one. Each is confirmed the same way (askConfirm):
//
//  - the confirmation shows everything, wrapped, never cut (every recipient's address, the organizer's, a link's site
//    then its whole address), scrolled when it does not fit; Enter counts only once its end has been on screen;
//  - only Enter confirms; Esc or any other key cancels; a paste is never a key;
//  - it takes keys only once it has been on screen for CONFIRM_ARM_MS with no key arriving: every key before that (a
//    held key's repeats, type-ahead during a slow call, what was waiting to be read after the editor or a suspend) is
//    dropped, not kept, and starts the wait again. So no key that opens a confirmation can confirm it.
//
// What is loaded (a message, an event, a thread) carries a generation: an answer that is no longer the one asked for
// last is dropped. Actions take the id of what is on screen when their key is pressed; the inbox's and the agenda's
// selection is kept by id across every reload (a live one inserting a mail above it included).
//
// Attachments are saved where `daywatch attachments --save` saves them; nothing is opened. Everything a mail, an event
// or a server wrote is cleaned (src/ui/text.js) before it is measured or shown.

import { useState, useEffect, useRef, useCallback } from 'react';
import { useInput, useApp, useStdout } from 'ink';
import * as core from '../core.js';
import { composeInEditor } from '../compose-editor.js';
import { attachmentsDir } from '../commands/mail.js';
import { requireBody } from '../commands/shared.js';
import { sendOutcomeUnknown, draftRefused } from '../send-outcome.js';
import { loadConfig, accountNames } from '../config.js';
import { playSound } from '../notify.js';
import { html } from './h.js';
import { one, truncate, wrap } from './text.js';
import { useLive, useCoalesced } from './live.js';
import { useStatus, StatusLine, readStatus } from './status-line.js';
import { MessageList } from './inbox.js';
import { messageLines, openableUrl, linkLines, people, personLine, MessageView, DraftPanel } from './message.js';
import { useAgenda, agendaRows, nextLabel, AgendaList, EventView, eventLines, answerable, calendarAccountsOf } from './agenda.js';

const PAGE = 100;
const REFRESH_MS = 30_000;
/** How long a confirmation is on screen, with no key arriving, before it takes a key. */
export const CONFIRM_ARM_MS = 500;
/** The watcher's new-mail events: one reload of the inbox for a burst of them, this long after the first (the watcher writes the cache first). */
const LIVE_RELOAD_MS = 800;

/** What the interface uses of daywatch: given whole by `daywatch ui`, in part by the tests. */
export const DEPS = {
  findAcross: core.findAcross,
  readMessage: core.readMessage,
  markRead: core.markRead,
  replyTo: core.replyTo,
  sendDraft: core.sendDraft,
  saveAttachments: core.saveAttachments,
  getThread: core.getThread,
  prepareBody: core.prepareBody,
  askWatcherAgain: core.askWatcherAgain,
  openBrowser: core.openBrowser,
  calendar: core.calendar,
  composeInEditor,
  attachmentsDir: () => attachmentsDir(),
  playSound,
  readStatus
};

/** The first line of an error, cleaned. */
const firstLine = (e) => one(String(e?.message ?? e).split('\n')[0]);
const configured = () => { try { return accountNames(loadConfig()); } catch { return []; } };

/**
 * `control` (from src/ui/run.js): given suspendTerminal (Ctrl-Z and SIGTSTP hand the terminal back with it), told
 * onResumed (after SIGCONT); suspend() is what Ctrl-Z calls.
 */
export function App({ deps: given = {}, account: firstAccount = null, control = null }) {
  const deps = { ...DEPS, ...given };
  const { exit, suspendTerminal } = useApp();
  const { stdout } = useStdout();
  const [size, setSize] = useState({ cols: stdout.columns || 120, rows: stdout.rows || 40 });
  const [accounts] = useState(configured);
  const [filter, setFilter] = useState({ account: firstAccount, unread: false, query: '' });
  // the inbox, and its selection kept by id (refs too: keys typed faster than a frame is drawn see what they changed)
  const [items, setItemsState] = useState([]);
  const itemsRef = useRef([]);
  const setItems = (v) => { itemsRef.current = typeof v === 'function' ? v(itemsRef.current) : v; setItemsState(itemsRef.current); };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selId, setSelIdState] = useState(null);
  const selIdRef = useRef(null);
  const sel = Math.max(0, items.findIndex((i) => i.id === selId));
  const [top, setTop] = useState(0);
  // list | search | read | open | reply | confirm | thread | agenda | event
  const [mode, setMode] = useState('list');
  const [msg, setMsgState] = useState(null);
  const msgRef = useRef(null);
  const setMsg = (m) => { msgRef.current = m; setMsgState(m); };
  // generations: an answer to a read that is no longer the last one asked for is dropped
  const msgGen = useRef(0);
  const threadGen = useRef(0);
  const evGen = useRef(0);
  const [msgTop, setMsgTop] = useState(0);
  const [readFrom, setReadFrom] = useState('list'); // where q goes back to from a message: the list or its thread
  const [thread, setThread] = useState(null); // { items, sel, top, loading }
  // message id → its reply: { comp, status, all, body, draftId, changeKey, to, cc, bcc }, status composing | saving |
  // unchecked (saved, its recipients not read back) | ready | sending | sent | failed (refused) | unknown (it may have
  // gone) | refused (mailcore refused it as no draft: NOT_A_DRAFT; never sent from here again, `why` says it). draftId
  // is the id the last call that made or changed the draft gave back (mailcore 0.4.1: an IMAP or JMAP draft changed
  // gets a new id): what the read-back, S and a send tried again take. comp: which composition it is
  // (each r / a starts a new one, and only the newest of a message is ever sent). Kept in a ref too: a key pressed in
  // the same instant as a change sees it.
  const [drafts, setDraftsState] = useState({});
  const draftsRef = useRef({});
  const setDraft = (id, d) => {
    const { [id]: _, ...rest } = draftsRef.current;
    draftsRef.current = d ? { ...rest, [id]: d } : rest;
    setDraftsState(draftsRef.current);
  };
  const compSeq = useRef(0);
  // event id → the answer (accept | tentative | decline) whose outcome is not known (it may have reached the organizer:
  // src/send-outcome.js), for the life of the interface: shown on the event, and answering it again takes the
  // confirmation that says the organizer may already have been told. An answer that then goes through clears it.
  const [unsureAnswers, setUnsureState] = useState({});
  const unsureRef = useRef({});
  const setUnsure = (id, response) => {
    const { [id]: _, ...rest } = unsureRef.current;
    unsureRef.current = response ? { ...rest, [id]: response } : rest;
    setUnsureState(unsureRef.current);
  };
  // the confirmation shown: { title, lines, verb, yes, back, no }; in a ref too (what the keys look at)
  const [confirm, setConfirmState] = useState(null);
  const confirmRef = useRef(null);
  const [confirmTop, setConfirmTop] = useState(0);
  const [armed, setArmed] = useState(false);
  const arm = useRef({ timer: null, gen: 0, armed: false, seenEnd: false, view: { total: 0, height: 0 } });
  // what is typed at a prompt (search, a link's number): kept in a ref too, so that keys typed faster than a frame is
  // drawn (a paste, a number then enter) all count
  const [typed, setTypedState] = useState('');
  const typedRef = useRef('');
  const setTyped = (v) => { typedRef.current = typeof v === 'function' ? v(typedRef.current) : v; setTypedState(typedRef.current); };
  const [agendaSel, setAgendaSel] = useState(0);
  const agendaSelId = useRef(null); // (the event selected, by id: found again after every reload)
  const [agendaTop, setAgendaTop] = useState(0);
  const [ev, setEv] = useState(null);
  const [evTop, setEvTop] = useState(0);
  const [calTick, setCalTick] = useState(0);
  const [hasCalendar] = useState(() => calendarAccountsOf(deps.calendar).length > 0);
  const [toast, setToastRaw] = useState('');
  const toastTimer = useRef(null);
  const stickyUntil = useRef(0);
  // setToast(text, { sticky }): a result (sent, saved…) is not replaced by a passive event's toast (new mail) for 15 s
  const setToast = useCallback((text, { sticky = false, passive = false } = {}) => {
    if (passive && Date.now() < stickyUntil.current) return;
    stickyUntil.current = sticky ? Date.now() + 15000 : 0;
    setToastRaw(one(text));
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastRaw(''), sticky ? 15000 : 20000);
  }, []);
  useEffect(() => () => { clearTimeout(toastTimer.current); clearTimeout(arm.current.timer); }, []);
  const [chime, setChime] = useState(false); // m: a chime on every new mail (a rule's match sounds from the watcher already)
  const chimeRef = useRef(chime);
  chimeRef.current = chime;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  // the inbox's query changed (an account, a search, unread only): at once, before anything is drawn, the answer still
  // on its way for the one before is no longer taken (load compares), and its list is no longer shown under the new one
  const changeFilter = (patch) => {
    const f = { ...filterRef.current, ...patch };
    filterRef.current = f;
    setFilter(f);
    setItems([]);
    setLoading(true);
  };
  const agenda = useAgenda({ cal: deps.calendar, enabled: hasCalendar, tick: calTick, onError: (t) => setToast(t) });
  const rowsCal = agendaRows(agenda.events, agenda.days, deps.calendar.dayStart);
  const [, setClock] = useState(0); // drawn again every minute: "next: … (in 12m)" counts down
  useEffect(() => { const t = setInterval(() => setClock((c) => c + 1), 60e3); return () => clearInterval(t); }, []);

  // --- data ------------------------------------------------------------------
  const listHeightRef = useRef(3);
  const keepInView = (n) => {
    const h = listHeightRef.current;
    setTop((t) => (n < t ? n : n >= t + h ? n - h + 1 : t));
  };
  /** The inbox's selection: row n of `list`, kept by its id. */
  const selectRow = (list, n) => {
    const id = list[n]?.id ?? null;
    selIdRef.current = id;
    setSelIdState(id);
    keepInView(Math.max(0, n));
  };
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const liveNext = useRef(false); // (R: the next listing asks the servers)
  // one listing at a time (useCoalesced runs it): its answer dropped once the filter changed meanwhile (another runs)
  const load = useCallback(async () => {
    const f = filterRef.current;
    const live = liveNext.current;
    liveNext.current = false;
    setLoading(true);
    setError(null);
    try {
      const list = await deps.findAcross(f.account || undefined, {
        limit: PAGE,
        unreadOnly: f.unread,
        text: f.query ? f.query.split(/\s+/).filter(Boolean) : undefined,
        live
      }, (name, e) => setToast(`${one(name)}: ${firstLine(e)}`));
      if (!alive.current || filterRef.current !== f) return;
      // the selection follows its message to its new row; a message gone is said, and the one next to it selected
      const before = itemsRef.current;
      const id = selIdRef.current;
      let n = id == null ? 0 : list.findIndex((i) => i.id === id);
      if (n < 0) {
        const was = before.findIndex((i) => i.id === id);
        n = Math.max(0, Math.min(was < 0 ? 0 : was, list.length - 1));
        if (was >= 0) setToast('the message that was selected is no longer in this list: the one next to it is selected (nothing was done to it)', { sticky: true });
      }
      setItems(list);
      selectRow(list, n);
    } catch (e) {
      if (alive.current && filterRef.current === f) setError(firstLine(e));
    } finally {
      if (alive.current && filterRef.current === f) setLoading(false);
    }
  }, []);
  const requestLoad = useCoalesced(load, LIVE_RELOAD_MS);

  useEffect(() => { requestLoad({ now: true }); }, [filter, requestLoad]);
  useEffect(() => { const t = setInterval(() => requestLoad(), REFRESH_MS); return () => clearInterval(t); }, [requestLoad]);

  // the watcher's live events
  const { connected, notAnswering } = useLive((e) => {
    if (e.type === 'newmail' || e.type === 'match') {
      const who = e.from || e.fromEmail || '?';
      setToast(`${e.type === 'match' ? `★ match [${one(e.rule)}]` : '📬 new'}${e.account ? ` (${one(e.account)})` : ''}: ${one(who)} — ${one(e.subject)}`, { passive: true });
      if (e.type === 'newmail' && !e.rule && chimeRef.current) deps.playSound('chime');
      requestLoad(); // (once for a burst; the watcher writes the cache first)
    } else if (e.type === 'wake') {
      setToast(`agent woken for [${one(e.rule)}] ${one(e.subject)}`, { passive: true });
    } else if (e.type === 'calendar') {
      const verb = { created: e.organizerEmail ? '📅 invitation' : '📅 added', updated: '📅 updated', cancelled: '📅 cancelled', deleted: '📅 removed' }[e.action] || '📅';
      setToast(`${verb}: ${one(e.subject)}`, { passive: true });
      setCalTick((t) => t + 1);
    } else if (e.type === 'reminder') {
      setToast(`⏰ in ${one(e.minutes)} min: ${one(e.subject)}${e.location ? ' · ' + one(e.location) : ''}`, { sticky: true });
    }
  });
  // the watcher came or went: whether the cache may answer is asked again, and the inbox listed again
  const wasConnected = useRef(connected);
  useEffect(() => {
    if (wasConnected.current === connected) return;
    wasConnected.current = connected;
    deps.askWatcherAgain();
    requestLoad({ now: true });
  }, [connected]);
  const status = useStatus(connected, deps.readStatus);

  useEffect(() => {
    const onResize = () => setSize({ cols: stdout.columns || 120, rows: stdout.rows || 40 });
    stdout.on('resize', onResize);
    return () => stdout.off('resize', onResize);
  }, [stdout]);

  // --- layout ------------------------------------------------------------------
  // header, toast, hints, two status rows (and a confirmation's own rows in place of the hints: what it says, wrapped
  // whole, as much of it as leaves the screen three rows of what it is about, scrolled; and its prompt)
  const confirmRows = confirm
    ? [...wrap(confirm.title, size.cols - 1).map((text) => ({ text, title: true })), ...confirm.lines.flatMap((l) => wrap(l, size.cols - 3).map((text) => ({ text })))]
    : [];
  const confirmHeight = Math.min(confirmRows.length, Math.max(3, size.rows - 10));
  const confirmMax = Math.max(0, confirmRows.length - confirmHeight);
  if (confirm) {
    arm.current.view = { total: confirmRows.length, height: confirmHeight };
    if (confirmTop >= confirmMax) arm.current.seenEnd = true; // (its end is drawn now)
  }
  const asking = confirm ? confirmHeight + 1 : 0;
  const listHeight = Math.max(3, size.rows - 6 - asking);
  listHeightRef.current = Math.max(3, size.rows - 6);
  const bodyHeight = Math.max(3, size.rows - 11 - asking);
  const evBodyHeight = Math.max(3, size.rows - 13 - asking - (ev && unsureAnswers[ev.id] ? 1 : 0)); // (a line more in its header: an answer not known)

  const move = (delta) => {
    const list = itemsRef.current;
    if (!list.length) return;
    const at = Math.max(0, list.findIndex((i) => i.id === selIdRef.current));
    selectRow(list, Math.max(0, Math.min(list.length - 1, at + delta)));
  };

  // --- confirmations ----------------------------------------------------------------
  /** (Again) a wait of CONFIRM_ARM_MS with no key before the confirmation takes one. */
  const disarm = () => {
    const a = arm.current;
    a.armed = false;
    clearTimeout(a.timer);
    const gen = ++a.gen;
    setArmed(false);
    if (!confirmRef.current) return;
    const from = Date.now();
    a.timer = setTimeout(() => {
      if (a.gen !== gen) return;
      // late: this process was held up (the editor, a stop), and what was typed meanwhile is still to be read
      if (Date.now() - from > CONFIRM_ARM_MS + 250) { disarm(); return; }
      // armed only after the input waiting now has been read (and dropped, which starts the wait again)
      setImmediate(() => { if (a.gen === gen && confirmRef.current) { a.armed = true; setArmed(true); } });
    }, CONFIRM_ARM_MS);
  };
  /** A confirmation shown: { title, lines (each wrapped whole), verb ("Enter to <verb>"), yes(), back (the mode under it), no (said when cancelled) }. */
  const askConfirm = (c) => {
    confirmRef.current = c;
    arm.current.seenEnd = false;
    setConfirmState(c);
    setConfirmTop(0);
    setMode('confirm');
    disarm();
  };
  const closeConfirm = () => {
    const c = confirmRef.current;
    confirmRef.current = null;
    clearTimeout(arm.current.timer);
    arm.current.gen++;
    arm.current.armed = false;
    setConfirmState(null);
    setArmed(false);
    setMode(c?.back || 'list');
    return c;
  };
  if (control) {
    control.suspendTerminal = suspendTerminal;
    control.onResumed = () => { if (confirmRef.current) disarm(); }; // (what was typed while stopped is dropped)
  }
  const moveThread = (delta) => setThread((t) => {
    if (!t) return t;
    const n = Math.max(0, Math.min(t.items.length - 1, t.sel + delta));
    return { ...t, sel: n, top: n < t.top ? n : n >= t.top + listHeight ? n - listHeight + 1 : t.top };
  });

  // --- the calendar ---------------------------------------------------------------
  const eventIdx = (from, dir) => { // the next event row from `from` in direction dir, or -1
    for (let i = from; i >= 0 && i < rowsCal.length; i += dir) if (rowsCal[i].kind === 'event') return i;
    return -1;
  };
  // the row selected, as drawn and as the keys act on it: found in this render from the selected event's id, since the
  // effect below that stores the index runs only after the frame is drawn (a key pressed in between acts on the row on
  // screen, not on an index left from the rows before the reload). No event chosen yet: the first still to come, as that
  // effect will choose; the one selected gone: none, until that effect has said so and selected the one next to it.
  const agendaRow = (() => {
    const id = agendaSelId.current;
    if (id != null) return rowsCal.findIndex((r) => r.kind === 'event' && r.ev.id === id);
    const now = Date.now();
    const n = rowsCal.findIndex((r) => r.kind === 'event' && Date.parse(r.ev.end) > now);
    return n >= 0 ? n : eventIdx(0, 1);
  })();
  const moveAgenda = (delta) => {
    if (!rowsCal.length) return;
    const dir = delta < 0 ? -1 : 1;
    let n = agendaRow;
    for (let k = 0; k < Math.abs(delta); k++) {
      const m = eventIdx(n + dir, dir);
      if (m < 0) break;
      n = m;
    }
    if (rowsCal[n]?.kind !== 'event') n = eventIdx(0, 1);
    if (n < 0) return;
    setAgendaSel(n);
    agendaSelId.current = rowsCal[n].ev.id;
    setAgendaTop((t) => (n < t + 1 ? Math.max(0, n - 1) : n >= t + listHeight ? n - listHeight + 1 : t)); // (its day's row kept in view)
  };
  useEffect(() => { // after a reload the selection follows its event to its row (the first event still to come, by default)
    const id = agendaSelId.current;
    let n = id == null ? -1 : rowsCal.findIndex((r) => r.kind === 'event' && r.ev.id === id);
    if (n >= 0) {
      if (n !== agendaSel) { setAgendaSel(n); setAgendaTop((t) => (n < t + 1 ? Math.max(0, n - 1) : n >= t + listHeight ? n - listHeight + 1 : t)); }
      return;
    }
    if (id != null && agenda.loadedAt) {
      // gone: said, and the event next to it selected (nothing done to it)
      const at = Math.min(agendaSel, rowsCal.length - 1);
      n = eventIdx(Math.max(0, at), 1);
      if (n < 0) n = eventIdx(Math.max(0, at), -1);
      setToast('the event that was selected is no longer in the agenda: the one next to it is selected (nothing was done to it)', { sticky: true });
    } else {
      const now = Date.now();
      n = rowsCal.findIndex((r) => r.kind === 'event' && Date.parse(r.ev.end) > now);
      if (n < 0) n = eventIdx(0, 1);
    }
    agendaSelId.current = n >= 0 ? rowsCal[n].ev.id : null;
    if (n >= 0) { setAgendaSel(n); setAgendaTop(Math.max(0, Math.min(n - 1, rowsCal.length - listHeight))); }
  }, [rowsCal.length, agenda.loadedAt]);

  const openEvent = async (item) => {
    if (!item) return;
    const gen = ++evGen.current;
    setMode('event');
    setEv({ ...item, lines: [], loading: true });
    setEvTop(0);
    try {
      const full = await deps.calendar.readEvent(item.id);
      if (gen !== evGen.current) return; // (another event was asked for since)
      setEv({ ...full, account: item.account || full.account, calendar: item.calendar, calTag: item.calTag, calendarName: full.calendarName || item.calendarName, lines: eventLines(full, size.cols - 4) });
    } catch (e) {
      if (gen !== evGen.current) return;
      setEv({ ...item, lines: [firstLine(e)], error: true });
    }
  };

  const VERB = { accept: 'Accept', tentative: 'Tentatively accept', decline: 'Decline' };
  // y / t / n: the event on screen answered (by its id), once confirmed on a line naming the organizer's address. An
  // event whose last answer has an outcome not known is answered again only from a confirmation of its own, which says
  // the organizer may already have been told.
  const askAnswer = (response) => {
    const target = ev;
    if (!target || target.loading || target.error) return;
    if (!answerable(target)) { setToast('not an invitation to answer'); return; }
    const organizer = { name: one(target.organizerName || ''), email: one(target.organizerEmail || '') };
    const unsure = unsureRef.current[target.id];
    const verb = { accept: 'accept', tentative: 'accept tentatively', decline: 'decline' }[response];
    askConfirm({
      title: unsure
        ? `The organizer may already have been told your last answer (${unsure}). ${VERB[response]} “${one(target.subject) || '(no subject)'}” AGAIN?`
        : `${VERB[response]} “${one(target.subject) || '(no subject)'}”?`,
      lines: [
        ...(unsure ? ['Your last answer to it may have reached the organizer: look at the event (and Sent) first. Answering again may send them a second answer.'] : []),
        'This answers the organizer by mail:', `Organizer: ${personLine(organizer)}`
      ],
      verb: unsure ? `${verb} again, maybe a second answer` : verb,
      yes: () => answerEvent(target, response), back: 'event', no: unsure ? 'not answered again: check the event (and Sent)' : 'not answered'
    });
  };
  const answerEvent = async (target, response) => {
    setToast(`${response}…`);
    try {
      // notify: true, said here rather than left to mailcore's default: the person's Enter, on the confirmation that
      // names the organizer and says the answer goes to them by mail, is the explicit act that tells the organizer
      await deps.calendar.respondToEvent(target.id, response, { changeKey: target.changeKey, notify: true });
      setUnsure(target.id, null);
      setToast(`✓ ${response === 'accept' ? 'accepted' : response === 'decline' ? 'declined' : 'tentative'}: ${one(target.subject) || '(no subject)'}`, { sticky: true });
      const r = response === 'accept' ? 'Accept' : response === 'decline' ? 'Decline' : 'Tentative';
      setEv((e) => (e && e.id === target.id ? { ...e, myResponse: r } : e));
      setTimeout(() => agenda.reload(), 1500); // (nothing once the interface is closed: the reload no longer runs)
    } catch (e) {
      const unknown = sendOutcomeUnknown(e);
      if (unknown) setUnsure(target.id, response); // (a refusal after one not known leaves the one not known as it is)
      setToast(unknown
        ? `${response}: the answer may have been sent to the organizer: check the event (and Sent) before answering again (${firstLine(e)}); answering again asks first, warning of a second answer`
        : `${response} failed: ${firstLine(e)}`, { sticky: true });
    }
  };

  // --- mail ----------------------------------------------------------------------
  const open = async (item, from = 'list') => {
    if (!item) return;
    const gen = ++msgGen.current;
    setReadFrom(from);
    setMode('read');
    setMsg({ ...item, body: '', loading: true });
    setMsgTop(0);
    try {
      const m = await deps.readMessage(item.id, { bodyType: 'HTML' });
      if (gen !== msgGen.current) return; // (another message was asked for since, or the person left: dropped)
      setMsg(messageLines(m, size.cols));
      if (!item.isRead && from === 'list') markRead(item, true);
    } catch (e) {
      if (gen !== msgGen.current) return;
      setMsg({ ...item, lines: [firstLine(e)], links: [], error: true });
    }
  };
  /** Back from a message (to the list or its thread): an answer still to come for it is dropped. */
  const leaveMessage = () => { msgGen.current++; setMode(readFrom === 'thread' ? 'thread' : 'list'); };

  const markRead = async (item, isRead) => {
    if (!item) return;
    setItems((list) => list.map((i) => (i.id === item.id ? { ...i, isRead } : i)));
    try {
      await deps.markRead(item.id, isRead, item.changeKey);
    } catch (e) {
      setToast(`marking ${isRead ? 'read' : 'unread'} failed: ${firstLine(e)}`);
      setItems((list) => list.map((i) => (i.id === item.id ? { ...i, isRead: !isRead } : i)));
    }
  };

  const openThread = async () => {
    if (!msg || msg.loading) return;
    const gen = ++threadGen.current;
    setMode('thread');
    const from = { msg, readFrom }; // (q in the thread goes back to this message, as it was)
    setThread({ items: [], sel: 0, top: 0, loading: true, from });
    try {
      const list = await deps.getThread({ id: msg.id, days: 14, onError: (name, e) => setToast(`${one(name)}: ${firstLine(e)}`) });
      if (gen !== threadGen.current) return;
      const at = Math.max(0, list.findIndex((m) => m.id === msg.id));
      setThread({ items: list, sel: at, top: Math.max(0, at - listHeight + 1), loading: false, from });
    } catch (e) {
      if (gen !== threadGen.current) return;
      setThread({ items: [], sel: 0, top: 0, loading: false, error: firstLine(e), from });
    }
  };

  // r / a: the reply written in $EDITOR (the terminal handed over, and taken back whatever the editor did), then saved
  // as a draft at once, and its recipients read back from it. From the moment the editor opens, a reply shown before
  // for this message is no longer the one S sends (it stays in Drafts). An editor that does not end well, or a reply
  // left empty, saves nothing.
  const startReply = async (all) => {
    const target = msg;
    if (!target || target.loading || target.error) return;
    if (draftsRef.current[target.id]?.status === 'sending') { setToast('the reply is being sent: wait for it to end'); return; }
    const comp = ++compSeq.current;
    const current = () => draftsRef.current[target.id]?.comp === comp;
    setDraft(target.id, { comp, status: 'composing', all });
    let body;
    try {
      await suspendTerminal(async () => { body = deps.composeInEditor(target, { all, quote: (target.lines || []).join('\n') }); });
      requireBody(body);
    } catch (e) {
      if (current()) setDraft(target.id, null);
      setToast(firstLine(e), { sticky: true });
      setSize({ cols: stdout.columns || 120, rows: stdout.rows || 40 });
      return;
    }
    setSize({ cols: stdout.columns || 120, rows: stdout.rows || 40 }); // (the terminal may have been resized meanwhile)
    if (!current()) return;
    setDraft(target.id, { comp, status: 'saving', all, body });
    setToast('saving the draft…');
    let r;
    try {
      const prepared = deps.prepareBody(body, 'text');
      r = await deps.replyTo(target.id, prepared.body, { all, send: false, bodyType: prepared.bodyType, changeKey: target.changeKey });
    } catch (e) {
      if (current()) setDraft(target.id, null);
      setToast(`the draft was not saved: ${firstLine(e)}`, { sticky: true });
      return;
    }
    if (!current()) { setToast('a reply was saved in Drafts, but a newer one is being written: that one is not sent from here', { sticky: true }); return; }
    // who it goes to, as the draft itself says on the server: else it is not offered to be sent here
    let d = { comp, status: 'unchecked', all, body, draftId: r.draftId, changeKey: r.changeKey, to: [], cc: [], bcc: [] };
    try {
      const back = await deps.readMessage(r.draftId, { bodyType: 'Text' });
      d = { ...d, status: 'ready', to: people(back.to), cc: people(back.cc), bcc: people(back.bcc) };
    } catch { /* unchecked */ }
    if (!current()) return;
    setDraft(target.id, d);
    setToast(d.status === 'ready'
      ? `✓ ${all ? 'reply-all' : 'reply'} saved as a draft — S sends it (asked first)`
      : `✓ ${all ? 'reply-all' : 'reply'} saved as a draft, but its recipients could not be checked: send it from your mail app`, { sticky: true });
    if (msgRef.current?.id === target.id) setMode((m) => (m === 'read' ? 'reply' : m));
  };

  // R in the draft: its recipients read back again, when they could not be
  const recheckDraft = async () => {
    const target = msg;
    const d = target && draftsRef.current[target.id];
    if (!d || d.status !== 'unchecked') return;
    setToast('reading the draft back…');
    try {
      const back = await deps.readMessage(d.draftId, { bodyType: 'Text' });
      if (draftsRef.current[target.id] !== d) return;
      setDraft(target.id, { ...d, status: 'ready', to: people(back.to), cc: people(back.cc), bcc: people(back.bcc) });
      setToast('✓ the draft read back — S sends it (asked first)', { sticky: true });
    } catch (e) {
      setToast(`its recipients still could not be checked: ${firstLine(e)}`, { sticky: true });
    }
  };

  // S: the reply draft of the message on screen sent, once confirmed on a confirmation naming every recipient — only
  // a draft saved, read back, current, and neither being sent nor sent. One whose last send has an outcome not known
  // (it may have gone: src/send-outcome.js) is not offered for an ordinary send again: S asks a confirmation of its
  // own, which says it may make a duplicate.
  const askSend = () => {
    const target = msg;
    const d = target && draftsRef.current[target.id];
    if (!d) { setToast('no reply draft for this message here: r or a writes one'); return; }
    const not = {
      composing: 'the reply is still being written: S sends it once it is saved and checked',
      saving: 'the reply is still being saved: S sends it once it is saved and checked',
      unchecked: 'not sent from here: the draft is saved, but its recipients could not be checked (send it from your mail app, or R checks again)',
      sending: 'the reply is being sent already',
      sent: 'that reply was sent already',
      refused: `not sent from here: ${d.why || 'the mail server no longer takes it as a draft'}`
    }[d.status];
    if (not) { setToast(not, { sticky: true }); return; }
    const all = [...d.to, ...d.cc, ...d.bcc];
    const again = d.status === 'unknown';
    askConfirm({
      title: again
        ? `This ${d.all ? 'reply-all' : 'reply'} may have been sent already. Send it AGAIN, to ${all.length} ${all.length === 1 ? 'person' : 'people'}? It may produce a duplicate.`
        : `Send this ${d.all ? 'reply-all' : 'reply'} now, to ${all.length} ${all.length === 1 ? 'person' : 'people'}?`,
      lines: [
        ...(again ? ['The last send of it may have gone: look in Sent first. Sending it again may give each recipient a second copy.'] : []),
        `${all.length} recipient(s): ${d.to.length} To${d.cc.length ? `, ${d.cc.length} Cc` : ''}${d.bcc.length ? `, ${d.bcc.length} Bcc` : ''}`,
        ...d.to.map((p) => `To:  ${personLine(p)}`),
        ...d.cc.map((p) => `Cc:  ${personLine(p)}`),
        ...d.bcc.map((p) => `Bcc: ${personLine(p)}`),
        ...(all.length ? [] : ['(nobody)'])
      ],
      verb: again ? 'send it again, maybe a duplicate' : 'send', yes: () => sendIt(target.id, d, { again }), back: mode === 'confirm' ? 'read' : mode,
      no: again ? 'not sent again: check Sent' : 'not sent: the draft stays in your Drafts folder'
    });
  };
  const sendIt = async (id, d, { again = false } = {}) => {
    // the draft confirmed must still be the current one, and not sent nor being sent; one that may have gone only
    // from the confirmation that says so
    const may = d.status === 'ready' || d.status === 'failed' || (again && d.status === 'unknown');
    if (draftsRef.current[id] !== d || !may) { setToast('not sent: that draft is no longer the current one', { sticky: true }); return; }
    const sending = { ...d, status: 'sending' };
    setDraft(id, sending); // (at once, before anything is awaited: nothing can send it a second time)
    setToast('sending…');
    try {
      await deps.sendDraft(d.draftId, d.changeKey);
      if (draftsRef.current[id] === sending) setDraft(id, { ...sending, status: 'sent' });
      setToast(`✓ sent (${d.all ? 'reply-all' : 'reply'}) to ${[...d.to, ...d.cc, ...d.bcc].map((p) => p.email).join(', ')}`, { sticky: true });
    } catch (e) {
      // mailcore refused it as no draft (sent, moved or changed elsewhere): said, and never offered to be sent again
      if (draftRefused(e)) {
        if (draftsRef.current[id] === sending) setDraft(id, { ...sending, status: 'refused', why: firstLine(e) });
        setToast(`not sent: ${firstLine(e)}`, { sticky: true });
        return;
      }
      const unknown = sendOutcomeUnknown(e);
      if (draftsRef.current[id] === sending) setDraft(id, { ...sending, status: unknown ? 'unknown' : 'failed' });
      setToast(unknown
        ? `may have been sent: check Sent before sending again (${firstLine(e)}); S asks again, warning of a duplicate`
        : `not sent: ${firstLine(e)} (the draft stays in your Drafts folder; S tries again, asked first)`, { sticky: true });
    }
  };

  // o: a link chosen by its number, its site and its whole address shown, opened once confirmed (http and https only)
  const chooseLink = (n) => {
    const target = msg;
    const link = (target?.links || []).find((l) => l.n === n);
    if (!link) { setToast(`no link [${one(n)}]`); setMode('read'); return; }
    const u = openableUrl(link.href);
    if (!u.ok) { setToast(`[${n}] not opened: ${u.why}`, { sticky: true }); setMode('read'); return; }
    askConfirm({ title: `Open link [${n}] in the browser?`, lines: linkLines(u.url), verb: 'open it', yes: () => { deps.openBrowser(u.url); setToast(`opened [${n}] ${truncate(u.url, 70)}`); }, back: 'read', no: 'not opened' });
  };

  const saveAtts = () => {
    const target = msg;
    const atts = (target?.attachments || []).filter((a) => !a.inline);
    if (!atts.length) { setToast('no attachments on this message'); return; }
    const dir = deps.attachmentsDir();
    setToast(`saving ${atts.length} attachment(s)…`);
    deps.saveAttachments(target.id, dir)
      .then((saved) => setToast(`saved in ${one(dir)}: ${saved.map((f) => one(f.name)).join(', ')}`, { sticky: true }))
      .catch((e) => setToast(`not saved: ${firstLine(e)}`));
  };

  /** The message selected in the inbox now, found by its id. */
  const selectedItem = () => itemsRef.current.find((i) => i.id === selIdRef.current) || null;

  const cycleAccount = () => {
    const order = [null, ...accounts];
    const i = order.indexOf(filterRef.current.account);
    changeFilter({ account: order[(i + 1) % order.length] });
  };

  useInput((input, key) => {
    if (key.ctrl && input === 'z') { control?.suspend?.(); return; } // (the terminal given back, then stopped as the shell expects)
    const c = confirmRef.current;
    if (c) {
      const a = arm.current;
      if (!a.armed) { disarm(); return; } // too soon (held, typed ahead, waiting to be read): dropped
      const max = Math.max(0, a.view.total - a.view.height);
      if (max > 0 && (key.downArrow || key.upArrow || key.pageDown || key.pageUp || input === ' ' || input === 'b')) {
        const step = key.downArrow ? 1 : key.upArrow ? -1 : key.pageUp || input === 'b' ? -a.view.height : a.view.height;
        setConfirmTop((t) => Math.max(0, Math.min(max, t + step)));
        return;
      }
      if (key.return) {
        if (!a.seenEnd) { setToast('not yet: ↓ or space to the end of what it says, then Enter'); return; }
        closeConfirm();
        c.yes();
        return;
      }
      closeConfirm();
      if (c.no) setToast(c.no);
      return;
    }
    if (mode === 'confirm') return; // (the instant a confirmation closed, before it is drawn closed: nothing else is taken)
    if (mode === 'search') {
      if (key.escape) { setMode('list'); return; }
      const text = String(input || '').replace(/[\r\n]/g, '');
      if (key.return) { // (pasted text can come with the newline in one piece)
        changeFilter({ query: (typedRef.current + text).trim() }); setMode('list');
        return;
      }
      if (key.backspace || key.delete) { setTyped((d) => d.slice(0, -1)); return; }
      if (text && !key.ctrl && !key.meta) setTyped((d) => d + one(text));
      return;
    }
    if (mode === 'open') {
      const text = String(input || '').replace(/[\r\n]/g, '');
      if (key.escape) { setMode('read'); return; }
      if (key.return) { chooseLink(Number(typedRef.current + text)); return; }
      if (key.backspace || key.delete) { setTyped((d) => d.slice(0, -1)); return; }
      if (/^\d+$/.test(text)) setTyped((d) => d + text);
      return;
    }
    if (mode === 'reply') {
      if (input === 'S') askSend();
      else if (input === 'R') recheckDraft();
      else if (input === 'q' || key.escape) setMode('read');
      return;
    }
    if (mode === 'event') {
      const max = Math.max(0, (ev?.lines?.length || 0) - evBodyHeight);
      if (key.escape || input === 'q' || input === 'h' || key.leftArrow) { evGen.current++; setMode('agenda'); return; }
      if (key.downArrow) setEvTop((t) => Math.min(max, t + 1));
      else if (key.upArrow) setEvTop((t) => Math.max(0, t - 1));
      else if (input === ' ' || key.pageDown) setEvTop((t) => Math.min(max, t + evBodyHeight));
      else if (input === 'b' || key.pageUp) setEvTop((t) => Math.max(0, t - evBodyHeight));
      else if (input === 'g') setEvTop(0);
      else if (input === 'G') setEvTop(max);
      else if (input === 'y') askAnswer('accept');
      else if (input === 't') askAnswer('tentative');
      else if (input === 'n') askAnswer('decline');
      else if (input === 'j') { const i = eventIdx(agendaRow + 1, 1); if (i >= 0) { moveAgenda(1); openEvent(rowsCal[i].ev); } }
      else if (input === 'k') { const i = eventIdx(agendaRow - 1, -1); if (i >= 0) { moveAgenda(-1); openEvent(rowsCal[i].ev); } }
      return;
    }
    if (mode === 'agenda') {
      if (input === 'q') { exit(); return; }
      if (key.escape || input === 'c' || input === 'h' || key.leftArrow) { setMode('list'); return; }
      if (input === 'j' || key.downArrow) moveAgenda(1);
      else if (input === 'k' || key.upArrow) moveAgenda(-1);
      else if (key.pageDown) moveAgenda(listHeight);
      else if (key.pageUp) moveAgenda(-listHeight);
      else if (input === 'g') moveAgenda(-rowsCal.length);
      else if (input === 'G') moveAgenda(rowsCal.length);
      else if (key.return || input === 'l' || key.rightArrow) openEvent(rowsCal[agendaRow]?.ev);
      else if (input === 'd') agenda.cycleDays();
      else if (input === 'a') agenda.cycleCalendar();
      else if (input === 'R') agenda.reload();
      else if (input === 'm') { setChime((c) => !c); setToast(chime ? 'chime off' : 'chime on for every new mail'); }
      return;
    }
    if (mode === 'thread') {
      if (key.escape || input === 'q' || input === 'h' || key.leftArrow) {
        threadGen.current++;
        if (thread?.from) { msgGen.current++; setMsg(thread.from.msg); setReadFrom(thread.from.readFrom); setMsgTop(0); }
        setMode('read');
        return;
      }
      if (input === 'j' || key.downArrow) moveThread(1);
      else if (input === 'k' || key.upArrow) moveThread(-1);
      else if (key.return || input === 'l' || key.rightArrow) { if (thread?.items[thread.sel]) open(thread.items[thread.sel], 'thread'); }
      return;
    }
    if (mode === 'read') {
      const max = Math.max(0, (msg?.lines?.length || 0) - bodyHeight);
      if (key.escape || input === 'q' || input === 'h' || key.leftArrow) { leaveMessage(); return; }
      if (key.downArrow) setMsgTop((t) => Math.min(max, t + 1));
      else if (key.upArrow) setMsgTop((t) => Math.max(0, t - 1));
      else if (input === ' ' || key.pageDown) setMsgTop((t) => Math.min(max, t + bodyHeight));
      else if (input === 'b' || key.pageUp) setMsgTop((t) => Math.max(0, t - bodyHeight));
      else if (input === 'g') setMsgTop(0);
      else if (input === 'G') setMsgTop(max);
      else if (input === 'u') { if (msg && !msg.loading) markRead(msg, false); leaveMessage(); } // "later": back
      else if (input === 'r') startReply(false);
      else if (input === 'a') startReply(true);
      else if (input === 'S') askSend();
      else if (input === 't') openThread();
      else if (input === 'o') {
        const links = msg?.links || [];
        if (!links.length) setToast('no links in this message');
        else { setTyped(links.length === 1 ? '1' : ''); setMode('open'); }
      }
      else if (input === 's') saveAtts();
      else if (readFrom === 'list' && (input === 'j' || input === 'n' || input === 'k' || input === 'p')) {
        // the message next to the one on screen (by its id)
        const list = itemsRef.current;
        const at = list.findIndex((i) => i.id === msg?.id);
        const n = Math.max(0, Math.min(list.length - 1, (at < 0 ? list.findIndex((i) => i.id === selIdRef.current) : at) + (input === 'j' || input === 'n' ? 1 : -1)));
        if (list[n] && list[n].id !== msg?.id) { selectRow(list, n); open(list[n]); }
      }
      return;
    }
    // the list
    if (input === 'q') { exit(); return; }
    if (input === 'j' || key.downArrow) move(1);
    else if (input === 'k' || key.upArrow) move(-1);
    else if (key.pageDown) move(listHeight);
    else if (key.pageUp) move(-listHeight);
    else if (input === 'g') move(-itemsRef.current.length);
    else if (input === 'G') move(itemsRef.current.length);
    else if (key.return || input === 'l' || key.rightArrow) open(selectedItem());
    else if (input === 'u') changeFilter({ unread: !filterRef.current.unread });
    else if (input === 'a') cycleAccount();
    else if (input === '/') { setTyped(filter.query); setMode('search'); }
    else if (key.escape && filterRef.current.query) changeFilter({ query: '' });
    else if (input === 'r') { const it = selectedItem(); if (it) markRead(it, !it.isRead); } // (the message selected now, by its id)
    else if (input === 'R') { liveNext.current = true; requestLoad({ now: true }); }
    else if (input === 'm') { setChime((c) => !c); setToast(chime ? 'chime off' : 'chime on for every new mail'); }
    else if (input === 'c') { if (hasCalendar) setMode('agenda'); else setToast('no calendar account'); }
  });

  // --- what is drawn ------------------------------------------------------------------
  const multi = accounts.length > 1;
  const cached = items.length > 0 && items.every((i) => i.cached);
  const header = html`
    <Box>
      <Text wrap="truncate">
        <Text bold color="cyan">daywatch</Text>
        <Text> </Text>
        <Text color="yellow">${filter.account || (multi ? 'all accounts' : accounts[0] || '')}</Text>
        ${filter.unread ? html`<Text color="green"> · unread</Text>` : null}
        ${filter.query ? html`<Text color="magenta"> · /${filter.query}</Text>` : null}
        <Text dimColor>${loading ? '  loading…' : `  ${items.length} message(s)${cached ? ' · from the local cache' : ' · from the servers'}`}</Text>
        ${chime ? html`<Text color="green">  ♪</Text>` : null}
        ${error ? html`<Text color="red">  ${error}</Text>` : null}
      </Text>
    </Box>`;
  const agendaHeader = html`
    <Box>
      <Text wrap="truncate">
        <Text bold color="cyan">daywatch</Text>
        <Text> </Text>
        <Text color="yellow">${agenda.cal.label}</Text>
        <Text color="green"> · ${agenda.days === 1 ? 'today' : `next ${agenda.days} days`}</Text>
        <Text dimColor>${agenda.loading ? '  loading…' : `  ${agenda.events.length} event(s)`}</Text>
        ${chime ? html`<Text color="green">  ♪</Text>` : null}
        ${agenda.error ? html`<Text color="red">  ${agenda.error}</Text>` : null}
      </Text>
    </Box>`;
  const message = toast
    ? html`<Text color="cyan" wrap="truncate">${toast}</Text>`
    : agenda.next && (agenda.cal.key === 'all' || agenda.cal.key === 'own') ? html`<Text color="magenta" wrap="truncate">${nextLabel(agenda.next)}</Text>` : html`<Text> </Text>`;
  const statusLine = html`<${StatusLine} st=${status} connected=${connected} notAnswering=${notAnswering} />`;
  const cTop = Math.min(confirmTop, confirmMax);
  const confirmLine = confirm && html`
    <Box flexDirection="column" flexShrink=${0}>
      ${confirmRows.slice(cTop, cTop + confirmHeight).map((r, i) => (r.title
        ? html`<Text key=${cTop + i} bold color="magenta" wrap="truncate">${r.text}</Text>`
        : html`<Text key=${cTop + i} wrap="truncate">  ${r.text}</Text>`))}
      <Text wrap="truncate" dimColor=${!armed}><Text bold color="green">Enter</Text> to ${confirm.verb || 'confirm'}, <Text bold>Esc</Text> to cancel${armed ? '' : '  (a moment…)'}${confirmMax ? `  ·  ${cTop + 1}-${cTop + confirmHeight}/${confirmRows.length}: ↓/space to read on${cTop >= confirmMax ? '' : ' (Enter counts once the end is shown)'}` : ''}</Text>
    </Box>`;
  const frame = (head, body, hints) => html`
    <Box flexDirection="column" height=${size.rows}>
      ${head}
      <Box flexDirection="column" flexGrow=${1} flexShrink=${1} overflow="hidden">${body}</Box>
      ${message}
      ${mode === 'confirm' ? confirmLine : hints}
      ${statusLine}
    </Box>`;
  const hint = (text) => html`<Text dimColor wrap="truncate">${text}</Text>`;
  const shownMode = mode === 'confirm' ? confirm?.back : mode;

  if (shownMode === 'event' && ev) {
    const lines = ev.lines || [];
    return frame(agendaHeader,
      html`<${EventView} ev=${ev} unsure=${unsureAnswers[ev.id]} top=${evTop} height=${evBodyHeight} multi=${multi} calendarLabel=${ev.calendarName || (ev.calendar === 'me' ? 'my calendar' : ev.calTag || '')} calendarColor=${agenda.colorOf(ev.calTag)} />`,
      hint(`${lines.length > evBodyHeight ? `${evTop + 1}-${Math.min(lines.length, evTop + evBodyHeight)}/${lines.length}  ` : ''}↑/↓ scroll · j/k next/prev${answerable(ev) ? ' · y accept · t tentative · n decline (each asked first: Enter to answer, Esc to cancel)' : ''} · q/esc back`));
  }

  if (shownMode === 'agenda') {
    // the legend: only the calendars with events in view, one line
    const inView = new Set(rowsCal.filter((r) => r.kind === 'event').map((r) => r.ev.calTag));
    const shown = agenda.legend.filter((l) => inView.has(l.tag));
    const legend = agenda.cal.key === 'all' && shown.length > 1
      ? html`<Text wrap="truncate">  ${shown.map((l, i) => html`<Text key=${l.tag}><Text color=${l.color}>■ ${l.tag}</Text>${l.label.endsWith('(my calendar)') ? html`<Text dimColor> mine</Text>` : l.label !== l.tag ? html`<Text dimColor> ${truncate(l.label, 22)}</Text>` : null}${i < shown.length - 1 ? '   ' : ''}</Text>`)}</Text>`
      : null;
    return frame(agendaHeader,
      html`<Box flexDirection="column" flexGrow=${1}>${legend}<${AgendaList} agenda=${agenda} rows=${rowsCal} sel=${agendaRow} top=${agendaTop} height=${listHeight - (legend ? 1 : 0)} cols=${size.cols} /></Box>`,
      hint('j/k move · enter open · d 7/30 days/today · a calendar (all/mine/…) · R refresh · c/esc inbox · q quit'));
  }

  if (shownMode === 'thread' && thread) {
    return frame(header,
      html`<${MessageList} items=${thread.items} sel=${thread.sel} top=${thread.top} height=${listHeight} cols=${size.cols} accounts=${accounts} thread=${true} empty=${thread.loading ? 'collecting the thread…' : thread.error || '(no messages in that thread)'} />`,
      hint(`the thread, oldest first: ${thread.items.length} message(s) · j/k move · enter read · q/esc back`));
  }

  if ((shownMode === 'read' || shownMode === 'open' || shownMode === 'reply') && msg) {
    const lines = msg.lines || [];
    const draft = drafts[msg.id];
    const body = shownMode === 'reply' && draft && draft.status !== 'composing' && draft.status !== 'saving'
      ? html`<Box flexDirection="column" flexGrow=${1}><${MessageView} msg=${{ ...msg, lines: [] }} top=${0} height=${0} multi=${multi} /><${DraftPanel} msg=${msg} draft=${draft} /></Box>`
      : html`<${MessageView} msg=${msg} top=${msgTop} height=${bodyHeight} multi=${multi} />`;
    const hints = shownMode === 'open'
      ? html`<Text wrap="truncate"><Text color="magenta">open link #: </Text>${typed}<Text inverse> </Text><Text dimColor>   enter (asked first: Enter again to open, Esc to cancel) · esc cancel</Text></Text>`
      : shownMode === 'reply'
        ? hint(draft?.status === 'unchecked'
          ? 'R read the draft back again · q/esc back to the message (the draft stays in Drafts; send it from your mail app)'
          : 'S send it (asked first: Enter to send, Esc to cancel) · q/esc back to the message (the draft stays in Drafts)')
        : hint(`${lines.length > bodyHeight ? `${msgTop + 1}-${Math.min(lines.length, msgTop + bodyHeight)}/${lines.length}  ` : ''}↑/↓ scroll · space/b page${readFrom === 'list' ? ' · j/k next/prev' : ''} · r reply · a reply-all${draft && (draft.status === 'ready' || draft.status === 'failed') ? ' · S send the reply draft' : ''} · t thread · o link · s save attachments · u unread · q/esc back`);
    return frame(header, body, hints);
  }

  return frame(header,
    html`<${MessageList} items=${items} sel=${sel} top=${top} height=${listHeight} cols=${size.cols} accounts=${accounts} empty=${loading ? '' : '(no messages)'} />`,
    shownMode === 'search'
      ? html`<Text wrap="truncate"><Text color="magenta">search: </Text>${typed}<Text inverse> </Text><Text dimColor>   enter apply · esc cancel (subject, sender and body)</Text></Text>`
      : hint(`j/k move · enter read · / search · u unread only · a account${filter.query ? ' · esc clear search' : ''} · r read/unread${hasCalendar ? ' · c calendar' : ''} · m chime · R refresh · q quit`));
}
