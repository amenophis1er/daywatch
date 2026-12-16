// The watcher's event bus, on mailcore's EventLog. `daywatch watch` publishes what it finds two ways, on two Unix
// sockets in daywatch's home:
//
//  1. events.sock — a live stream, one JSON line per event (hello, newmail, match, wake, stream, mailchanged, drafts,
//     calendar, reminder); nothing is replayed. `daywatch events` prints it.
//  2. http.sock   — HTTP over a Unix socket, with a cursor-backed queue of mail and calendar events (newmail, wake,
//     calendar, reminder) and a long-poll:
//
//       GET /events?after=<cursor>&timeout=<s>&match=rules|all&account=<a>&rule=<r>&types=<t,t>
//         → { events: [...], cursor }   at once when events past the cursor match, else when the first matching one
//           lands, else on timeout; plus { gap: true, oldest, lost } when `after` predates the oldest event kept (the
//           queue keeps the last 500): resync (list the unread, the agenda) rather than trust the stream. match=rules
//           (the default): mail that hit a rule. Calendar events (calendar: created/updated/cancelled/deleted;
//           reminder: an event starts soon) only when `types` names them, e.g. types=newmail,reminder.
//       GET /cursor → { cursor }   the latest sequence number
//
//     Sequence numbers only grow and are kept (events-log.json), so a reader can re-arm with its last cursor across a
//     restart of the watcher and miss nothing. The file is written whole (beside it, then renamed); one that cannot be
//     read is kept aside (events-log.json.broken-<time>) and the cursor starts again at 0, said in the watcher's log;
//     a reader whose cursor is past the new one is answered at once with { gap: true, oldest, lost: null } (the log
//     was reset: how many were missed is unknown) and the log's real cursor. From a shell: curl --unix-socket ~/.daywatch/http.sock
//     'http://mail/events?after=42&timeout=600'. `daywatch events --wait` is its client.
//
// One watcher per home: before it binds the sockets, `daywatch watch` asks the live socket who is there (under a lock,
// so that two starting at once do not both find nobody). A watcher that answers is running: the second one stops.

import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { EventLog } from 'mailcore';
import { HOME_DIR, ensureDirs } from './config.js';
import { acquireLock } from './file-lock.js';
// (written whole: beside it under a random name, then moved over it, so that a write cut short leaves the last one whole)
import { writeWhole } from './write-whole.js';
import { VERSION } from './version.js';

export const EVENTS_SOCK = path.join(HOME_DIR, 'events.sock');
export const HTTP_SOCK = path.join(HOME_DIR, 'http.sock');
export const EVENTS_LOG_PATH = path.join(HOME_DIR, 'events-log.json');
const MAX_WAIT_S = 3600;
const NOT_RUNNING = 'is daywatch watch running?';

/** The first line of the live socket, read: a daywatch watcher's hello, for this home (anything else keeps nothing current). */
export function isWatcherHello(hello) {
  return !!hello && hello.type === 'hello' && hello.service === 'daywatch' && hello.watcher === true && hello.home === HOME_DIR && Number.isInteger(hello.pid);
}

/**
 * Who answers on the live socket: null when nobody does (no socket, or one left by a watcher that is gone), else
 * { kind, pid }: 'daywatch' (a daywatch watcher's hello, for this home), 'other' (something else said something: not
 * JSON, another program's hello, a daywatch watcher of another home), 'silent' (connected, and nothing said in time).
 * Only 'daywatch' is a watcher keeping the cache current; any of them holds the socket. A daywatch watcher's answer
 * also says, when it says them, since when it runs (`since`, ISO), its version, and whether it runs as the service.
 */
export function runningWatcher({ timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    const sock = net.connect(EVENTS_SOCK);
    let buf = '';
    const done = (v) => { clearTimeout(timer); sock.destroy(); resolve(v); };
    const timer = setTimeout(() => done({ kind: buf ? 'other' : 'silent', pid: null }), timeoutMs);
    sock.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let hello = null;
      try { hello = JSON.parse(buf.slice(0, nl)); } catch { /* someone, saying something else */ }
      if (!isWatcherHello(hello)) return done({ kind: 'other', pid: null });
      done({
        kind: 'daywatch', pid: hello.pid, service: hello.serviceMode === true,
        since: typeof hello.since === 'string' ? hello.since : null, version: typeof hello.version === 'string' ? hello.version : null
      });
    });
    sock.on('error', () => done(null));
  });
}

/**
 * The bus, its sockets bound once no other watcher answers on them (else this throws, saying which runs: code RUNNING,
 * and `kind`, `pid`, `since`, `service` as runningWatcher says them). `service`: said in the hello (the watcher runs as the service). → { emit,
 * cursor, clientCount, close }.
 */
export async function startEventServer(log = () => {}, { service = false } = {}) {
  ensureDirs();
  const unlock = acquireLock(`${EVENTS_SOCK}.lock`, { busy: 'another daywatch watch is starting for this home: try again' });
  try {
    const other = await runningWatcher();
    if (other) {
      const why = other.kind === 'daywatch' ? `daywatch watch is already running for ${HOME_DIR} (pid ${other.pid}): one watcher at a time${other.service ? ' (it runs as the service: daywatch service remove stops it, to run it in a terminal instead)' : ''}`
        : other.kind === 'silent' ? `something holds ${EVENTS_SOCK} and says nothing (not a daywatch watcher's hello): no watcher is started over it; stop what holds it, or remove the file if nothing does`
          : `something else answers on ${EVENTS_SOCK} (not a daywatch watcher for this home): no watcher is started over it; stop what holds it, or remove the file if nothing does`;
      throw Object.assign(new Error(why), { code: 'RUNNING', kind: other.kind, pid: other.pid, since: other.since ?? null, service: other.service === true });
    }
    const bus = makeBus(log, { service });
    try {
      await bus.listening;
    } catch (e) {
      // one socket bound and not the other: nothing is left half-started (the bound one closed, its file removed)
      bus.close();
      throw Object.assign(new Error(`the watcher's sockets could not be bound (${e.code || e.message}${e.path ? ` at ${e.path}` : ''}): is something else at that path? Remove it and start again`), { code: 'BIND' });
    }
    return bus;
  } finally {
    unlock();
  }
}

function makeBus(log, { service = false } = {}) {
  const clients = new Set();
  const since = new Date().toISOString();

  // --- the cursor-backed queue (mailcore's EventLog), kept in events-log.json ---
  const queue = new EventLog({
    store: {
      load: () => loadEventsLog(log),
      save: (saved) => { writeWhole(EVENTS_LOG_PATH, JSON.stringify(saved), { mode: 0o600 }); }
    }
  });

  // --- the live socket ---------------------------------------------------------
  const server = net.createServer((sock) => {
    clients.add(sock);
    sock.on('close', () => clients.delete(sock));
    sock.on('error', () => clients.delete(sock));
    sock.write(line({ type: 'hello', service: 'daywatch', watcher: true, home: HOME_DIR, pid: process.pid, cursor: queue.cursor, since, version: VERSION, serviceMode: service }));
  });
  server.on('error', (e) => log('event server error: ' + e.message));

  // --- the long-poll over HTTP ---------------------------------------------------
  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://mail');
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body) + '\n'); };
    if (req.method !== 'GET') return json(405, { error: 'GET only' });
    if (url.pathname === '/cursor') return json(200, { cursor: queue.cursor });
    if (url.pathname !== '/events') return json(404, { error: 'unknown path — use /events or /cursor' });
    const q = url.searchParams;
    const types = String(q.get('types') || '').split(',').map((t) => t.trim()).filter(Boolean);
    const filter = { match: q.get('match') === 'all' ? 'all' : 'rules', account: q.get('account') || null, rule: q.get('rule') || null, types: types.length ? types : null };
    const timeout = Math.min(MAX_WAIT_S, Math.max(0, Number(q.get('timeout') ?? 90) || 0));
    const gone = new AbortController();
    req.on('close', () => gone.abort());
    queue.wait({ after: q.get('after'), timeout, filter, limit: q.get('limit'), signal: gone.signal })
      .then((r) => { if (!gone.signal.aborted) json(200, r); });
  });
  httpServer.on('error', (e) => log('event http error: ' + e.message));

  const inos = { events: null, http: null };
  // rejects when the path cannot be bound (something else there that is not a socket file: a folder, say)
  const bind = (srv, file, said) => new Promise((resolve, reject) => {
    try { fs.unlinkSync(file); } catch {}
    const failed = (e) => { srv.off('listening', bound); reject(Object.assign(e, { path: e.path || file })); };
    const bound = () => {
      srv.off('error', failed);
      try { fs.chmodSync(file, 0o600); } catch {}
      try { inos[said] = fs.statSync(file).ino; } catch {}
      resolve();
    };
    srv.once('error', failed);
    srv.once('listening', bound);
    srv.listen(file);
  });
  // (both settled before it says how it went: a socket bound after the other failed would be left behind)
  const listen = () => Promise.allSettled([bind(server, EVENTS_SOCK, 'events'), bind(httpServer, HTTP_SOCK, 'http')]).then((r) => {
    const failed = r.find((x) => x.status === 'rejected');
    if (failed) throw failed.reason;
    log(`event socket at ${EVENTS_SOCK}, long-poll at ${HTTP_SOCK} (cursor ${queue.cursor})`);
  });
  const listening = listen();

  // Socket files removed or replaced while the watcher runs (by hand, a cleaner) would leave readers refused for good: bound again.
  const guard = setInterval(() => {
    const cur = (p) => { try { return fs.statSync(p).ino; } catch { return null; } };
    if ((inos.events !== null && cur(EVENTS_SOCK) !== inos.events) || (inos.http !== null && cur(HTTP_SOCK) !== inos.http)) {
      log('event socket path was replaced — binding it again');
      let pending = 2;
      const done = () => { if (--pending === 0) listen().catch((e) => log(`event socket not bound again: ${e.code || e.message} at ${e.path}`)); };
      server.close(done);
      httpServer.close(done);
    }
  }, 30000);
  guard.unref();

  return {
    listening,
    emit(type, data = {}) {
      const msg = JSON.stringify(queue.append(type, data)) + '\n';
      for (const c of clients) {
        try { c.write(msg); } catch { clients.delete(c); }
      }
    },
    cursor: () => queue.cursor,
    clientCount: () => clients.size,
    close() {
      clearInterval(guard);
      queue.close();
      server.close();
      httpServer.close();
      for (const c of clients) c.destroy();
      // (only the files this bus bound: another's are not removed)
      for (const [file, said] of [[EVENTS_SOCK, 'events'], [HTTP_SOCK, 'http']]) {
        try { if (fs.statSync(file).ino === inos[said]) fs.unlinkSync(file); } catch {}
      }
    }
  };
}

/**
 * events-log.json as it was saved, or null when there is none. One that is there and does not read (a hand edit, a
 * disk that failed) is not taken as empty and written over: it is kept aside as events-log.json.broken-<time>, and
 * the log says that the cursor starts again. (Only the watcher writes this file, under its one-per-home start.)
 */
function loadEventsLog(log) {
  let text;
  try { text = fs.readFileSync(EVENTS_LOG_PATH, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; text = null; }
  if (text !== null) {
    try { const v = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* below */ }
  }
  const to = `${EVENTS_LOG_PATH}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try { fs.renameSync(EVENTS_LOG_PATH, to); } catch (e) { log(`${EVENTS_LOG_PATH} could not be read, nor kept aside (${e.code || e.message}): the cursor starts again at 0`); return null; }
  log(`${EVENTS_LOG_PATH} could not be read: it was kept as ${to}, and the cursor starts again at 0`);
  return null;
}

/** The long-poll's client (`daywatch events --wait`) → { events, cursor[, gap, oldest, lost] }; rejects when no watcher runs. */
export function pollEvents({ after = 'now', timeout = 90, match = 'rules', account, rule, types, limit, signal } = {}) {
  const q = new URLSearchParams({ after: String(after), timeout: String(timeout), match });
  if (account) q.set('account', account);
  if (rule) q.set('rule', rule);
  if (types && types.length) q.set('types', Array.isArray(types) ? types.join(',') : String(types));
  if (limit) q.set('limit', String(limit));
  return httpGet('/events?' + q.toString(), Number(timeout) + 30, signal);
}

export function currentCursor(signal) {
  return httpGet('/cursor', 10, signal).then((r) => r.cursor);
}

function httpGet(pathname, timeoutS, signal) {
  return new Promise((resolve, reject) => {
    // agent: false, a connection of its own for each request: one kept alive by the global agent (Node 20+) may be to a
    // watcher since stopped or restarted, and a request written on it fails (EPIPE) though a watcher now answers
    const req = http.request({ socketPath: HTTP_SOCK, path: pathname, method: 'GET', timeout: timeoutS * 1000, signal, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { reject(new Error('the watcher answered something unreadable')); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('the long-poll timed out without an answer')); });
    req.on('error', (e) => reject(e.name === 'AbortError' ? e : new Error(`cannot reach the watcher at ${HTTP_SOCK} (${e.code || e.message}) — ${NOT_RUNNING}`)));
    req.end();
  });
}

/** Where the live stream is read from, and what to say when no watcher answers there. */
export const notRunning = (e) => `cannot connect to ${EVENTS_SOCK} (${e?.code || e?.message || 'error'}) — ${NOT_RUNNING}`;

function line(obj) {
  return JSON.stringify({ ts: new Date().toISOString(), ...obj }) + '\n';
}
