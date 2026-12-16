// What a running `daywatch watch` publishes (src/events.js): `events` streams it live; `events --wait` waits for the
// next event that matches (mail that hit a rule, by default) and exits, 0 with one, 3 on a timeout with none;
// `events cursor` prints the latest cursor. Without a terminal (or with --json), --wait prints { events, cursor } as
// JSON: what an agent re-arms with (--after <cursor>).
//
// What an event says (a sender, a subject, an event's title) is made safe to print (safeText); --json is escaped JSON.

import { fmtDate } from './shared.js';
import { safeText, printJson, say } from '../safe-text.js';

export const EVENTS_OPTIONS = { wait: false, after: true, timeout: true, all: false, account: true, rule: true, types: true, json: false };
const WAIT_ONLY = ['after', 'timeout', 'all', 'account', 'rule', 'types'];

export async function events(ctx) {
  const { flag, has, dim, green, yellow, cyan, bold } = ctx;
  const sub = ctx.positional(0);
  if (sub && sub !== 'cursor') throw new Error(`usage: daywatch events [--json] | events --wait [--after N] [--timeout S] [--all] [--account A] [--rule R] [--types T,T] [--json] | events cursor`);
  const odd = [...ctx.options.keys()].find((k) => (sub === 'cursor' ? k !== 'json' : !has('wait') && WAIT_ONLY.includes(k)));
  if (odd) throw new Error(`--${odd} ${sub === 'cursor' ? 'is not an option of daywatch events cursor' : 'goes with --wait'}`);
  const s = (v) => safeText(v).replace(/[\n\t]/g, ' ');

  if (sub === 'cursor') {
    const { currentCursor } = await import('../events.js');
    const cursor = await currentCursor();
    return ctx.asJson ? printJson({ cursor }) : say(cursor);
  }

  if (has('wait')) {
    const after = flag('after') || 'now';
    if (after !== 'now' && !/^\d+$/.test(after)) throw new Error('--after is a cursor: a number (or "now")');
    const timeout = flag('timeout') != null ? Number(flag('timeout')) : 600;
    if (!Number.isFinite(timeout) || timeout < 0) throw new Error('--timeout is a number of seconds');
    const { pollEvents } = await import('../events.js');
    const r = await pollEvents({
      after,
      timeout,
      match: has('all') ? 'all' : 'rules',
      account: flag('account') || undefined,
      rule: flag('rule') || undefined,
      types: flag('types') ? flag('types').split(',') : undefined
    });
    if (ctx.asJson || !process.stdout.isTTY) printJson(r);
    else {
      // lost: null — the cursor is ahead of the watcher's log (reset since): how many were missed cannot be known
      if (r.gap && r.lost == null) say(yellow(`⚠ cursor ${after} is ahead of the watcher's log (cursor ${r.cursor}): its log was reset, and an unknown number of events were lost; look again with daywatch list --unread / calendar`));
      else if (r.gap) say(yellow(`⚠ cursor ${after} predates the oldest event the watcher still has${r.oldest ? ` (${r.oldest})` : ''} — about ${r.lost} event(s) were lost; look again with daywatch list --unread / calendar`));
      if (r.events.length === 0 && !r.gap) say(dim(`nothing within the timeout (cursor ${r.cursor})`));
      for (const e of r.events) {
        if (e.type === 'reminder') say`${green('reminder')} [${s(e.account)}] in ${s(e.minutes)} min: ${s(e.subject)} ${dim(fmtDate(e.start) + (e.location ? ' · ' + s(e.location) : '') + '  id ' + s(e.id) + '  cursor ' + e.seq)}`;
        else if (e.type === 'calendar') say`${green('calendar')} [${s(e.account)}] ${s(e.action)}: ${s(e.subject)} ${dim(fmtDate(e.start) + '  id ' + s(e.id) + '  cursor ' + e.seq)}`;
        else say`${green(s(e.type))} [${s(e.account)}]${e.rule ? yellow(' [' + s(e.rule) + ']') : ''} ${s(e.from || e.fromEmail)} — ${s(e.subject)}  ${dim('id ' + s(e.id) + '  cursor ' + e.seq)}`;
      }
    }
    // (a gap is an answer: the reader has to look again)
    process.exitCode = r.events.length || r.gap ? 0 : 3;
    return;
  }

  // the live stream, until Ctrl-C or the watcher stops
  const net = await import('node:net');
  const readline = await import('node:readline');
  const { EVENTS_SOCK, notRunning } = await import('../events.js');
  const sock = net.connect(EVENTS_SOCK);
  await new Promise((resolve, reject) => { sock.once('connect', resolve); sock.once('error', (e) => reject(new Error(notRunning(e)))); });
  if (!ctx.asJson) say(dim(`subscribed to ${EVENTS_SOCK} — Ctrl-C to stop\n`));
  const rl = readline.createInterface({ input: sock });
  rl.on('line', (text) => {
    let e;
    try { e = JSON.parse(text); } catch { return; } // (the watcher writes JSON lines: anything else is not shown)
    if (ctx.asJson) return printJson(e, console.log, { lines: true });
    const t = dim(new Date(e.ts).toLocaleTimeString());
    switch (e.type) {
      case 'hello': say`${t} ${dim('connected to daywatch watch (pid ' + s(e.pid) + ')')}`; break;
      case 'newmail': say`${t} ${cyan('newmail')}  [${s(e.account)}] ${s(e.from || e.fromEmail)} — ${s(e.subject)}${e.rule ? yellow('  [' + s(e.rule) + ']') : ''}`; break;
      case 'match': say`${t} ${green(bold('match'))}    [${s(e.rule)}] ${s(e.from || e.fromEmail)} — ${s(e.subject)}${e.quiet ? dim(' (quiet hours)') : ''}`; break;
      case 'wake': say`${t} ${yellow(bold('wake'))}     [${s(e.rule)}] agent started → ${dim(s(e.log))}`; break;
      case 'wakedropped': say`${t} ${yellow('no agent')} [${s(e.rule)}] ${s(e.reason)}`; break;
      case 'stream': say`${t} ${dim('stream   [' + s(e.account) + '] ' + s(e.state))}`; break;
      case 'calendar': say`${t} ${cyan('calendar')} [${s(e.account)}] ${s(e.action)} — ${s(e.subject)} ${dim(fmtDate(e.start))}`; break;
      case 'reminder': say`${t} ${yellow(bold('reminder'))} in ${s(e.minutes)} min — ${s(e.subject)} ${dim(fmtDate(e.start) + (e.location ? ' · ' + s(e.location) : ''))}`; break;
      default: say`${t} ${s(e.type)}  ${dim(s(e.account || ''))}`;
    }
  });
  await new Promise((resolve) => sock.on('close', resolve));
  if (!ctx.asJson) say(dim('\nthe watcher closed the connection'));
}
