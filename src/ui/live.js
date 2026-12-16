// The watcher's live events, read from its socket (src/events.js) while the interface is open: connected once the
// first line is a daywatch watcher's hello for this home, then each event handed to onEvent; tried again every few
// seconds while no watcher answers. What an event says (a sender, a subject, an event's title) is written by others:
// whoever shows it cleans it (src/ui/text.js).
//
// Whatever holds the socket is not trusted to behave: a line longer than MAX_LINE (or as much buffered without a line
// break), no hello within GREETING_MS, or a first line that is not a watcher's hello, and the connection is closed and
// tried again later, waiting twice as long each time (up to RETRY_MAX_MS); meanwhile `notAnswering` says so.
//
// useCoalesced: what the watcher's events start (a reload of the inbox, of the agenda) run once for a burst of them.

import net from 'node:net';
import { useState, useEffect, useRef, useCallback } from 'react';
import { EVENTS_SOCK, isWatcherHello } from '../events.js';

const RETRY_MS = 5000;
const RETRY_MAX_MS = 60_000;
/** How long whatever holds the socket has to say a watcher's hello. */
export const GREETING_MS = 3000;
/** The longest line read from the socket (and the most kept waiting for its line break). */
export const MAX_LINE = 64 * 1024;

/** → { connected (a watcher said its hello), notAnswering (something holds the socket and does not behave) }. */
export function useLive(onEvent, { retryMs = RETRY_MS, greetingMs = GREETING_MS, maxLine = MAX_LINE } = {}) {
  const [state, setState] = useState({ connected: false, notAnswering: false });
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    let sock = null;
    let stopped = false;
    let timer = null;
    let failures = 0; // (in a row: each doubles the wait before trying again)
    const connect = () => {
      if (stopped) return;
      const s = net.connect(EVENTS_SOCK);
      sock = s;
      s.setEncoding('utf8');
      let buf = '';
      let greeted = false;
      let bad = false;
      let dropped = false;
      // something misbehaves on the socket: closed, said, and tried again later
      const fail = () => {
        if (bad || dropped) return;
        bad = true;
        failures++;
        s.destroy();
      };
      const greeting = setTimeout(fail, greetingMs);
      const line = (text) => {
        if (text.length > maxLine) { fail(); return; }
        let e;
        try { e = JSON.parse(text); } catch { if (!greeted) fail(); return; } // (the watcher writes JSON lines: anything else is not read)
        if (!greeted) {
          if (!isWatcherHello(e)) { fail(); return; }
          greeted = true;
          failures = 0;
          clearTimeout(greeting);
          setState({ connected: true, notAnswering: false });
          return;
        }
        if (e && typeof e === 'object') handler.current?.(e);
      };
      s.on('data', (d) => {
        if (bad || dropped) return;
        buf += d;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const text = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          line(text);
          if (bad || dropped) return;
        }
        if (buf.length > maxLine) fail();
      });
      const drop = (err) => {
        if (dropped) return; // (error and close both come)
        dropped = true;
        clearTimeout(greeting);
        buf = '';
        // nobody there (no socket, or one left behind) is not misbehaving; anything else that ended badly is
        const nobody = !bad && err && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED');
        if (!bad && !nobody && !greeted) failures++;
        setState({ connected: false, notAnswering: !nobody && failures > 0 });
        if (!stopped) timer = setTimeout(connect, nobody ? retryMs : Math.min(RETRY_MAX_MS, retryMs * 2 ** Math.max(0, failures - 1)));
      };
      s.on('error', drop);
      s.on('close', () => drop(null));
    };
    connect();
    return () => { stopped = true; clearTimeout(timer); try { sock?.destroy(); } catch {} };
  }, [retryMs, greetingMs, maxLine]);
  return state;
}

/**
 * fn (async) run for a burst of requests: request() runs it `delayMs` after the first request of a burst, request({
 * now: true }) at once; never two runs at a time, and at most one waiting for the one running to end. Once the
 * component is gone, nothing waiting runs and no request starts one (a run under way ends unheeded).
 */
export function useCoalesced(fn, delayMs) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const st = useRef({ timer: null, running: false, again: false, stopped: false });
  useEffect(() => {
    const s = st.current;
    s.stopped = false;
    return () => { s.stopped = true; clearTimeout(s.timer); s.timer = null; s.again = false; };
  }, []);
  const run = useCallback(async () => {
    const s = st.current;
    s.timer = null;
    if (s.stopped) return;
    if (s.running) { s.again = true; return; }
    s.running = true;
    try { await fnRef.current(); } catch { /* (fn says its own failures) */ } finally { s.running = false; }
    if (s.again && !s.stopped) { s.again = false; run(); }
  }, []);
  return useCallback(({ now = false } = {}) => {
    const s = st.current;
    if (s.stopped) return;
    if (now) { clearTimeout(s.timer); s.timer = null; run(); return; }
    if (!s.timer) s.timer = setTimeout(run, delayMs);
  }, [delayMs, run]);
}
