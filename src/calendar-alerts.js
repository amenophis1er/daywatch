// What the watcher does with the calendar events of mailcore's watcher (one calendar watcher per account, run by the
// mail watcher: src/watch.js), whose snapshot of the next `lookaheadDays` of the default calendar, refreshed on push
// and every `pollMinutes`, is kept at ~/.daywatch/calendar-<account>.json so a restart neither announces every event
// again nor repeats reminders:
//   - `calendar` events on the bus when an event is created, updated, cancelled or deleted (new invitations and
//     cancellations are also notified),
//   - `reminder` events `remindMinutes` before each event starts (a notification and a sound),
// quiet hours respected. The titles of events stay out of the log; what a notification says is made safe to show.

import path from 'node:path';
import { inQuietHours } from 'mailcore';
import { core } from './core.js';
import { HOME_DIR, ensureDirs } from './config.js';
import { readWhole, writeWhole } from './write-whole.js';
import { loadRulesDoc } from './rules-doc.js';
import { playSound, notifyMac } from './notify.js';
import { safeText } from './safe-text.js';

const MAX_NOTIFY_PER_REFRESH = 3;

/** What the calendar's events set off, one function each, so a test can stand in for them (test/watch.test.js). */
export const calendarEffects = {
  settings: (account) => core.accounts[account]?.calendar || {},
  quiet: () => { try { return inQuietHours(loadRulesDoc().quietHours); } catch { return false; } },
  playSound,
  notifyMac
};

/**
 * An account's snapshot, the store mailcore's calendar watcher is given ({ load, save }): <home>/calendar-<account>.json,
 * written whole (src/write-whole.js: a link at its name replaced, never written through) and read only as a whole
 * regular file (a link, anything else or what does not parse as a snapshot: a fresh one, which announces nothing).
 */
export function calendarSnapshot(account) {
  const file = path.join(HOME_DIR, `calendar-${account}.json`);
  const fresh = () => ({ baselined: false, events: {}, fired: {} });
  return {
    load() {
      const text = readWhole(file);
      if (text == null) return fresh();
      try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : fresh(); } catch { return fresh(); }
    },
    save(snapshot) {
      ensureDirs();
      writeWhole(file, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600 });
    }
  };
}

/** The events of one refresh that changed: each on the bus; new invitations and cancellations on the desktop too. */
export function onCalendarChanges(account, changes, emit, fx = calendarEffects) {
  const cfg = fx.settings(account);
  const q = fx.quiet();
  let notified = 0;
  for (const ch of changes) {
    const ev = ch.event;
    emit('calendar', { action: ch.action, account, ...ev, ...(ch.previous ? { previous: ch.previous } : {}), quiet: q });
    // only invitations from someone else and cancellations deserve an interruption
    if (!ch.loud || q || cfg.notify === false || notified >= MAX_NOTIFY_PER_REFRESH) continue;
    notified++;
    if (notified === 1 && cfg.sound !== false) fx.playSound(cfg.sound || 'ding');
    fx.notifyMac(ch.action === 'cancelled' ? '📅 Cancelled' : '📅 New invitation', safeText(`${ev.subject}\n${when(ev)}`));
  }
}

/** An event about to start: on the bus, and on the desktop outside quiet hours. */
export function onReminder(ev, emit, fx = calendarEffects) {
  const cfg = fx.settings(ev.account);
  const q = fx.quiet();
  emit('reminder', { ...ev, quiet: q });
  if (q || cfg.notify === false) return;
  if (cfg.sound !== false) fx.playSound(cfg.sound || 'ding');
  fx.notifyMac(safeText(`⏰ In ${ev.minutes} min: ${ev.subject}`), safeText(`${when(ev)}${ev.location ? '\n' + ev.location : ''}`));
}

/** The watcher's log, without the titles of events (`calendar created: <title> (<start>)`, `reminder (5 min): <title>`). */
export function untitled(log) {
  return (line) => log(String(line)
    // everything after the prefix goes, line breaks too: a title may hold some
    .replace(/^(\[[^\]]*\] calendar \w+): [\s\S]*/, '$1')
    .replace(/^(\[[^\]]*\] reminder \(\d+ min\)): [\s\S]*/, '$1'));
}

function when(ev) {
  const d = new Date(ev.start);
  if (isNaN(d)) return ev.start;
  if (ev.allDay) return d.toLocaleDateString();
  return d.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}
