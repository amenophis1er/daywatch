// `daywatch watch`: the mail and the calendars watched, in the foreground. The checking itself is mailcore's watcher
// (MailWatch: one poll ticker and one push stream per account, the cache kept in step, the calendar); what daywatch
// does with what it finds (rules, alerts, an agent woken, the event bus) is here and in src/calendar-alerts.js.
//
// Every line the watcher logs (its own and mailcore's, which may hold a subject) is made safe to print (safeText).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { format } from 'node:util';
import { MailWatch, ruleMatches, accountOk, inQuietHours } from 'mailcore';
import { core, isAuthError, letCacheBeMade, noteAccountCheck } from './core.js';
import { createAuthGate } from './auth-gate.js';
import { CONFIG_PATH, MCP_CONFIG_PATH, loadConfig, ensureDirs, accountNames, credentialsOf, isOnePassword, passwordSource, childEnv, stateStore } from './config.js';
import { loadRulesDoc } from './rules-doc.js';
import { startEventServer } from './events.js';
import { playSound, notifyMac } from './notify.js';
import { wakeAgent, stopAgents } from './wake.js';
import { writeMcpConfig } from './mcp-config.js';
import { calendarEffects, calendarSnapshot, onCalendarChanges, onReminder, untitled } from './calendar-alerts.js';
import { safeText, say } from './safe-text.js';
import { rotatingLog, trimServiceLog } from './watch-log.js';
import { VERSION } from './version.js';

let bus = { emit: () => {} };
// where the log goes: standard output in a terminal; logs/watch.log (rotated) as the service (useServiceLog)
let sink = null;

/**
 * What a new mail sets off, one function each, so a test can stand in for every one of them (test/new-mail.test.js).
 * The real ones; onNewUnread takes another set.
 */
export const newMailEffects = {
  rulesDoc: loadRulesDoc,
  emit: (name, data) => bus.emit(name, data),
  playSound,
  notifyMac,
  // (once the agent ends: its digest saved, one notification, lines in the log; then done(), and the next may start)
  wakeAgent: (rule, item, done) => wakeAgent(loadConfig(), rule, item, { log, notify: notifyMac, onEnd: done }),
  // the agents running, waiting, and started in the last hour (see queueWake)
  wakes: newWakes(),
  fetch: (url, init) => fetch(url, init),
  spawn,
  log
};

const MAX_ALERTS_PER_POLL = 3;
/** Woken agents: how many run at once, how many may wait their turn, how many may start in an hour (across checks). */
export const MAX_AGENTS_AT_ONCE = 1;
export const MAX_WAKES_WAITING = 3;
export const MAX_WAKES_PER_HOUR = 10;
// what a rule's command is given of the mail, at most, each
const ENV_MAX = { from: 200, fromEmail: 320, subject: 500, id: 500 };

/** The state of the woken agents: { running, waiting: [], started: [times] }. */
export function newWakes() {
  return { running: 0, waiting: [], started: [] };
}

/**
 * The exit of a service watcher that finds another daywatch watcher running for its home (one in a terminal, say):
 * it yields, and exits as a success, which neither launchd (KeepAlive: SuccessfulExit false) nor systemd
 * (Restart=on-failure) restarts: no loop of refused starts. A watcher started in a terminal exits 1 then, as before.
 */
export const YIELDED_EXIT = 0;

/**
 * The watcher: the bus, then the mail; until SIGINT or SIGTERM. `service`: started by the service (watch --service):
 * it logs to logs/watch.log (rotated) rather than to its standard output, and yields to another watcher (YIELDED_EXIT),
 * noting why in the state (status and doctor say so); started, it cuts logs/service.log to its tail and forgets that
 * note. In a terminal, with the service set up for this home: one line as it starts and one as it stops, saying that
 * the service stands aside meanwhile, and what brings it back (it is not restarted on its own).
 */
export async function runWatch({ service = false } = {}) {
  ensureDirs();
  if (service) useServiceLog();
  const config = fs.existsSync(CONFIG_PATH) ? loadConfig() : null;
  const names = config ? accountNames(config) : [];
  // SIGINT and SIGTERM handled from the start: one that comes while the bus starts is held until it is up, then the
  // watcher stops as at any other time (no socket file left behind)
  const parts = { bus: null, watcher: null, stopAgents, starting: true };
  if (service) for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => log(`stopped (${sig})`));
  stopOnSignals(parts);
  // the bus first: a second watcher for this home stops here, before it checks anything
  try {
    bus = await startEventServer(log, { service });
  } catch (e) {
    if (service && e.code === 'RUNNING' && e.kind === 'daywatch') {
      log(`${e.message}. The service yields to it and stays stopped (it is not restarted): daywatch service restart starts it once that one has stopped`);
      await noteStoodAside({ at: new Date().toISOString(), watcherPid: e.pid, watcherSince: e.since });
      process.exit(YIELDED_EXIT);
    }
    throw e;
  } finally { parts.starting = false; }
  parts.bus = bus;
  if (service) {
    log(`daywatch ${VERSION} started as the service (pid ${process.pid})`);
    try { trimServiceLog(); } catch { /* left as it is */ }
    await noteStoodAside(null);
  } else await sayServiceStandsAside(parts);
  if (parts.stopRequested) return parts.stop();
  letCacheBeMade();
  // what a woken agent is started with, for the person to read (the agent is given it inline: src/wake.js): written
  // when missing or naming another daywatch (src/mcp-config.js)
  try {
    if (writeMcpConfig({ log }) === 'written') log(`MCP settings for woken agents written: ${MCP_CONFIG_PATH}`);
  } catch (e) {
    log(`MCP settings file not written (${e.message}): a woken agent is given its settings inline all the same`);
  }
  log(names.length ? `watching ${names.map((n) => `${n} (${config.accounts[n].provider}: ${describe(config.accounts[n])})`).join(', ')} every ${config.pollSeconds}s` : 'no account: nothing to watch (daywatch setup adds one)');
  // the mail: every account checked, its push stream, its cache and its calendar (with no account: the cache pruned)
  if (config) parts.watcher = watchMail(config);
}

/**
 * What the service's watcher notes in the state (through the merging store: nothing else of it is written over) when it
 * stands aside for a watcher in a terminal ({ at, watcherPid, watcherSince }), or null: forgotten (it started).
 */
async function noteStoodAside(note) {
  try {
    const { STOOD_ASIDE_KEY } = await import('./service.js');
    const store = stateStore();
    const state = store.load();
    if (note) state[STOOD_ASIDE_KEY] = note;
    else if (Object.hasOwn(state, STOOD_ASIDE_KEY)) delete state[STOOD_ASIDE_KEY];
    else return;
    store.save(state);
  } catch (e) { log(`not noted in the state (${e.message})`); }
}

/**
 * A watcher in a terminal, with the service set up for this home: said as it starts, and again as it stops (when the
 * service is not running then), that the service stands aside and how to bring it back.
 */
async function sayServiceStandsAside(parts) {
  let svc;
  try {
    svc = await import('./service.js');
    const d = svc.describeService();
    if (!d.installed || d.standing !== 'ours') return;
    log(`the service (${d.name}) is set up for this home: it stands aside while this watcher runs, and does not come back on its own; once this one is stopped: daywatch service restart`);
  } catch { return; }
  parts.atExit = () => {
    const d = svc.describeService();
    if (d.installed && !d.running) log(`the service (${d.name}) stood aside while this watcher ran, and is not running: daywatch service restart brings it back`);
  };
}

/**
 * On SIGINT and SIGTERM: the watcher stopped, the agents ended (each with what it started), the bus closed, and out.
 * `parts` is read when the signal comes; while `parts.starting` (the bus being bound) the stop is noted
 * (`parts.stopRequested`) and made by the starter, through `parts.stop()`, once the bus is there to close.
 */
export function stopOnSignals(parts, exit = (code) => process.exit(code)) {
  parts.stop = () => { try { parts.watcher?.stop(); } catch {} try { parts.stopAgents?.(); } catch {} try { parts.bus?.close(); } catch {} try { parts.atExit?.(); } catch {} exit(0); };
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { if (parts.starting) { parts.stopRequested = true; return; } parts.stop(); });
  }
}

/**
 * What the mail is watched with, one function each, so a test can stand in for them (test/watch.test.js): the
 * watcher and the core it is made over, the bus, the desktop, and what new mail and the calendar set off.
 */
export const watchEffects = {
  core,
  watcher: (c, opts) => new MailWatch(c, opts),
  emit: (name, data) => bus.emit(name, data),
  notifyMac,
  noteCheck: noteAccountCheck,
  newMail: newMailEffects,
  calendar: calendarEffects,
  log
};

/**
 * One mailcore watcher over every account of `config`: checks with the cache kept in step and, on IMAP, one
 * connection kept; daywatch's sign-in gate per account; the calendar snapshots in daywatch's home. Each of its events
 * goes where it belongs. Started, not waited for (its first checks run on their own).
 */
export function watchMail(config, fx = watchEffects) {
  const watcher = fx.watcher(fx.core, {
    accounts: accountNames(config),
    pollSeconds: config.pollSeconds,
    cache: true,
    sync: true,
    keepConnection: true,
    // a rejected sign-in pauses checks, push and calendar for this account (see auth-gate.js)
    authGate: (name) => authGateOf(name, config.accounts[name], fx),
    calendarSnapshot,
    // (the calendar's lines without the titles of events)
    log: untitled(fx.log)
  });
  watcher.on('mail', ({ account, items }) => onNewUnread(account, items, fx.newMail));
  // each account's last check that passed, its own: what lets a listing of it be answered from the cache (core.js)
  watcher.on('poll', ({ account }) => { try { fx.noteCheck(account); } catch (e) { fx.log(safeText(`[${account}] last check not noted: ${e.message}`)); } });
  // read, flagged or gone elsewhere, in the cache: a list on screen follows ({ changed }, { gone }, or what a pass changed)
  watcher.on('mailchanged', (changed) => fx.emit('mailchanged', changed));
  // live only (not queued): a client that shows drafts reloads them; one event per burst
  watcher.on('drafts', ({ account }) => fx.emit('drafts', { account }));
  watcher.on('stream', ({ account, state }) => fx.emit('stream', { account, state }));
  // (the watcher logs each failure, counts them in a row and starts again at a check that passes)
  watcher.on('failure', ({ account, error, failures }) => {
    if (!isAuthError(error) && failures === 3) fx.notifyMac('daywatch ⚠️', safeText(`${account}: mail checks are failing: ` + String(error.message).slice(0, 120)));
  });
  watcher.on('calendar', ({ account, changes }) => onCalendarChanges(account, changes, fx.emit, fx.calendar));
  watcher.on('reminder', (ev) => onReminder(ev, fx.emit, fx.calendar));
  watcher.start().catch((e) => fx.log('mail not watched: ' + (e?.message || e)));
  return watcher;
}

/** An account's sign-in gate (src/auth-gate.js), with what to do about a rejected password in its own words. */
function authGateOf(name, acct, fx) {
  const src = credentialsOf(acct);
  return createAuthGate(name, {
    log: fx.log,
    notify: fx.notifyMac,
    hint: isOnePassword(src) ? `Update the password in ${passwordSource(acct)}.` : src.source === 'env' ? `Update ${passwordSource(acct)}.` : src.source === 'microsoft' ? 'Sign in to Microsoft again (daywatch microsoft-login).' : 'Update the stored password (daywatch setup).'
  });
}

function describe(acct) {
  if (acct.provider === 'imap') return acct.imap?.host;
  if (acct.provider === 'jmap') { try { return new URL(acct.jmap?.session).hostname; } catch { return 'jmap'; } }
  if (acct.provider === 'caldav') return acct.server || acct.service;
  if (acct.provider === 'google') return 'calendar.google.com';
  return acct.host;
}

/**
 * The new mail of one check that is unread (read mail is passed over): the first rule that matches it alerts, wakes
 * an agent, calls a webhook or runs a command. One sound and at most MAX_ALERTS_PER_POLL notifications per call.
 * A rules.yaml that cannot be read is said in the log, and the mail goes out on the bus with no rule.
 */
export function onNewUnread(account, fresh, fx = newMailEffects) {
  let doc;
  try { doc = fx.rulesDoc(); } catch (e) { fx.log(`rules not applied: ${e.message}`); doc = { rules: [], quietHours: { enabled: false } }; }
  const { rules, quietHours } = doc;
  const quiet = inQuietHours(quietHours);
  let alerts = 0;
  let soundPlayed = false;

  for (const item of fresh) {
    if (item.isRead) continue;
    const mail = {
      id: item.id,
      account,
      from: item.fromName,
      fromEmail: item.fromEmail,
      subject: item.subject,
      received: item.received
    };
    // rule.account (string or list) scopes a rule to specific accounts
    const rule = rules.find((r) => accountOk(r, account) && ruleMatches(r, item));
    fx.emit('newmail', { ...mail, rule: rule ? rule.name || 'rule' : null });
    if (!rule) {
      fx.log(safeText(`[${account}] new mail (no rule): ${item.fromName} | ${item.subject}`));
      continue;
    }
    fx.log(safeText(`[${account}] MATCH [${rule.name || 'rule'}]: ${item.fromName} <${item.fromEmail}> | ${item.subject}`));
    fx.emit('match', { rule: rule.name || 'rule', ...mail, quiet });
    if (quiet) {
      fx.log('  (quiet hours — suppressed)');
      continue;
    }
    if (!soundPlayed && rule.sound !== false) {
      fx.playSound(rule.sound || 'chime');
      soundPlayed = true;
    }
    if (rule.notify !== false && alerts < MAX_ALERTS_PER_POLL) {
      fx.notifyMac(safeText(`📬 ${item.fromName || item.fromEmail}`), safeText(item.subject || '(no subject)'));
      alerts++;
    }
    if (rule.wake) queueWake(rule, item, mail, fx);
    if (rule.webhook) {
      fx.fetch(rule.webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'match', rule: rule.name || 'rule', ...mail }),
        signal: AbortSignal.timeout(10000)
      }).catch((e) => fx.log(safeText(`  webhook failed: ${e.message}`)));
    }
    if (rule.exec) {
      // a command that cannot be started (now, or once spawned) is said in the log; the rest of the mail goes on
      try {
        const child = fx.spawn('/bin/sh', ['-c', rule.exec], {
          detached: true,
          stdio: 'ignore',
          // no password of an account (credentials.env) nor a 1Password token goes to the rule's command
          // what comes from the mail cleaned, on one line, cut short
          env: {
            ...childEnv(),
            MAIL_RULE: rule.name || 'rule',
            MAIL_ACCOUNT: account,
            MAIL_FROM: envText(item.fromName, ENV_MAX.from),
            MAIL_FROM_EMAIL: envText(item.fromEmail, ENV_MAX.fromEmail),
            MAIL_SUBJECT: envText(item.subject, ENV_MAX.subject),
            MAIL_ID: envText(item.id, ENV_MAX.id)
          }
        });
        child.on('error', (e) => fx.log(safeText(`  command of rule ${rule.name || 'rule'} not started: ${e.message}`)));
        child.unref();
      } catch (e) {
        fx.log(safeText(`  command of rule ${rule.name || 'rule'} not started: ${e.message}`));
      }
    }
  }
}

/** A mail's field for a command's environment: escapes removed, line breaks and tabs made spaces, cut short. */
function envText(v, max) {
  return safeText(v).replace(/[\n\t\u2028\u2029]/g, ' ').slice(0, max);
}

/**
 * A rule's agent for a mail: started now if none runs, else waiting its turn (at most MAX_WAKES_WAITING), else
 * dropped; dropped too past MAX_WAKES_PER_HOUR (started or waiting). A started one goes on the bus as `wake`; a
 * dropped one as `wakedropped` (live only), with one line in the log naming the rule, nothing of the mail.
 */
function queueWake(rule, item, mail, fx) {
  const q = fx.wakes;
  const name = rule.name || 'rule';
  const now = Date.now();
  q.started = q.started.filter((t) => now - t < 3600e3);
  if (q.started.length + q.waiting.length >= MAX_WAKES_PER_HOUR) return dropWake(name, mail, `${MAX_WAKES_PER_HOUR} agents an hour at most`, fx);
  if (q.running >= MAX_AGENTS_AT_ONCE) {
    if (q.waiting.length >= MAX_WAKES_WAITING) return dropWake(name, mail, `${MAX_WAKES_WAITING} agents are waiting already`, fx);
    q.waiting.push({ rule, item, mail });
    fx.log(safeText(`  agent for rule ${name} waits its turn (${q.waiting.length} waiting)`));
    return;
  }
  startWake(rule, item, mail, fx);
}

/** A wake not started: one line in the log naming the rule and why (nothing of the mail), and `wakedropped` on the bus. */
function dropWake(name, mail, reason, fx) {
  fx.log(safeText(`  agent for rule ${name} not started: ${reason}`));
  fx.emit('wakedropped', { rule: name, ...mail, reason });
}

/**
 * A wake that waited its turn, once the agent before it ended: the rules read again first, as at a new mail. It starts
 * (with the rule as it stands now) only if its rule is still there and enabled (the first of that name; an unnamed one:
 * the same rule), still wakes an agent, and quiet hours are not in force; otherwise it is dropped (dropWake).
 */
function startQueued({ rule, item, mail }, fx) {
  const name = rule.name || 'rule';
  let doc;
  try { doc = fx.rulesDoc(); } catch (e) { return dropWake(name, mail, `the rules could not be read again (${e.message})`, fx); }
  const now = rule.name ? doc.rules.find((r) => r.name === rule.name) : doc.rules.find((r) => JSON.stringify(r) === JSON.stringify(rule));
  if (!now) return dropWake(name, mail, 'the rule was removed or switched off while it waited', fx);
  if (!now.wake) return dropWake(name, mail, 'the rule no longer wakes an agent', fx);
  if (inQuietHours(doc.quietHours)) return dropWake(name, mail, 'quiet hours began while it waited', fx);
  startWake(now, item, mail, fx);
}

function startWake(rule, item, mail, fx) {
  const q = fx.wakes;
  q.running++;
  q.started.push(Date.now());
  let ended = false;
  const done = () => {
    if (ended) return;
    ended = true;
    q.running--;
    // the next one waiting that may still start (each one dropped is said)
    while (q.running < MAX_AGENTS_AT_ONCE && q.waiting.length) startQueued(q.waiting.shift(), fx);
  };
  try {
    const logFile = fx.wakeAgent(rule, item, done);
    fx.log(`  woke agent → ${logFile}`);
    fx.emit('wake', { rule: rule.name || 'rule', ...mail, log: logFile });
  } catch (e) {
    fx.log(safeText(`  wake failed: ${e.message}`));
    q.started.pop(); // (none started: it does not count)
    done();
  }
}

/** One line per entry (an error of several lines stays greppable), made safe to print: it may hold a subject. */
export function log(msg) {
  const flat = safeText(String(msg).replace(/\s*\n\s*/g, ' · ')).slice(0, 500);
  const line = `[${new Date().toISOString()}] ${flat}`;
  if (sink) sink.write(line);
  else say(line);
}

/**
 * As the service: every line to logs/watch.log (src/watch-log.js: rotated by size), what else the process prints
 * (console.log / error / warn of daywatch and mailcore) as well, each a line of the log; an error nothing caught is
 * written there before the process ends (and the service manager starts it again: it failed).
 */
function useServiceLog() {
  sink = rotatingLog();
  const toLog = (...a) => log(format(...a));
  console.log = toLog;
  console.error = toLog;
  console.warn = toLog;
  process.on('uncaughtException', (e) => { log(`stopped by an error nothing caught: ${e?.stack || e}`); process.exit(1); });
  process.on('unhandledRejection', (e) => { log(`stopped by an error nothing caught: ${e?.stack || e}`); process.exit(1); });
}
