// `daywatch ui` started: the App (src/ui/app.js) rendered by Ink on the terminal's alternate screen, and the terminal
// given back as it was, whatever ends it:
//
//  - q, Ctrl-C: Ink unmounts (raw mode off, the main screen back, the cursor shown);
//  - an error while drawing (caught by Guard) or one thrown anywhere else (uncaughtException, unhandledRejection):
//    unmounted the same way, then the error said, cleaned, and the exit status is 1;
//  - SIGINT, SIGTERM, SIGHUP from outside: unmounted, exit 130, 143, 129;
//  - $EDITOR: Ink's suspendTerminal hands the terminal over and takes it back (raw mode, the screen, a full redraw)
//    however the editor ended, killed included (src/ui/app.js startReply);
//  - Ctrl-Z (a key in raw mode: the terminal does not stop us itself) and SIGTSTP from outside: the terminal handed
//    back the same way (raw mode off, the main screen, the cursor shown), then the process stopped with SIGSTOP, as the
//    shell expects; on SIGCONT it is taken back and drawn again whole (and a confirmation open waits again before it
//    takes a key: what was typed meanwhile is dropped);
//  - stdout closed (EPIPE, the terminal gone): unmounted, raw mode off, exit 1 with nothing said;
//  - a second Ctrl-C or signal while ending: the terminal given back at once, without waiting for Ink;
//  - a resize: Ink lays the frame out again at the new size, and the App takes the new size.
//
// After Ink is done, the cursor is shown again and raw mode is off in any case (should an unmount have been cut short).

import React from 'react';
import { render } from 'ink';
import { App } from './app.js';
import { safeText, warn } from '../safe-text.js';

const SHOW_CURSOR = '\x1b[?25h';
const LEAVE_ALT = '\x1b[?1049l';
const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

/** Catches an error while drawing: nothing more is drawn, and the interface is ended with it. */
class Guard extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e) { this.props.onCrash(e); }
  render() { return this.state.failed ? null : this.props.children; }
}

/** Stops this process as Ctrl-Z would have, had the terminal not been in raw mode (SIGCONT continues it). */
const stopThisProcess = () => process.kill(process.pid, 'SIGSTOP');

/**
 * The interface on these streams. `events`: where the signals and uncaught errors are listened for (the process; a
 * stand-in in the tests); `stop`: how the process is stopped after the terminal is handed back for a suspend (a
 * stand-in in the tests). → { instance (Ink's), done: Promise<{ code, error }> } once the terminal is given back.
 */
export function startUi({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, account = null, deps, events = process, interactive, debug = false, stop = stopThisProcess } = {}) {
  let instance = null;
  let error = null;
  let signalled = null;
  let ending = false;
  let outGone = false;
  let forced = null;
  const forcedDone = new Promise((resolve) => { forced = resolve; });
  const end = (e) => { if (e && !error) error = e; ending = true; setImmediate(() => instance?.unmount()); };
  const onCrash = (e) => end(e instanceof Error ? e : new Error(String(e)));
  // a second signal while ending (a second Ctrl-C after the first): the terminal back now, whatever Ink is doing
  const restoreNow = () => {
    if (!outGone) { try { stdout.write(LEAVE_ALT + SHOW_CURSOR); } catch {} }
    try { if (stdin.isTTY && stdin.isRaw) stdin.setRawMode(false); } catch {}
  };
  const onSignal = (sig) => {
    signalled ??= sig;
    if (ending) { restoreNow(); forced(); return; }
    end();
  };
  // Ctrl-Z, SIGTSTP: the terminal handed back (Ink's suspendTerminal), then stopped; SIGCONT: taken back, drawn again
  const control = {};
  let suspension = null;
  let suspending = false;
  control.suspend = async () => {
    if (suspension || suspending || ending || !control.suspendTerminal) return;
    suspending = true;
    try { suspension = await control.suspendTerminal(); } catch { return; } finally { suspending = false; }
    try { stdout.write(SHOW_CURSOR); } catch {}
    stop();
  };
  const resume = async () => {
    const s = suspension;
    suspension = null;
    if (!s) return;
    try { await s.resume(); } catch {}
    control.onResumed?.();
  };
  // stdout closed (EPIPE): nothing more can be drawn; ended quietly
  const onOutError = () => { outGone = true; if (!ending) end(); };
  instance = render(React.createElement(Guard, { onCrash }, React.createElement(App, { deps, account, control })), {
    stdin, stdout, stderr, exitOnCtrlC: true, alternateScreen: true, interactive, debug
  });
  const listeners = {
    uncaughtException: onCrash,
    unhandledRejection: onCrash,
    SIGTSTP: () => { control.suspend(); },
    SIGCONT: () => { resume(); },
    ...Object.fromEntries(Object.keys(SIGNAL_CODES).map((sig) => [sig, () => onSignal(sig)]))
  };
  for (const [name, fn] of Object.entries(listeners)) events.on(name, fn);
  stdout.on?.('error', onOutError);
  const exited = instance.waitUntilExit().then(() => null, (e) => e);
  const done = Promise.race([exited, forcedDone.then(() => null)]).then((e) => {
    for (const [name, fn] of Object.entries(listeners)) events.off(name, fn);
    // (Ink did this; again, should its unmount have been cut short: both harmless when done already)
    if (!outGone) { try { stdout.write(SHOW_CURSOR); } catch {} }
    try { if (stdin.isTTY && stdin.isRaw) stdin.setRawMode(false); } catch {}
    // (stdout's errors still listened to: a write Ink is still finishing must not throw)
    exited.then(() => stdout.off?.('error', onOutError));
    const err = error || e;
    return { code: signalled ? SIGNAL_CODES[signalled] : err || outGone ? 1 : 0, error: outGone && !error ? null : err };
  });
  return { instance, done };
}

/** `daywatch ui`: until q, Ctrl-C, a signal or an error; then the process ends with its status. */
export async function runUi({ account = null } = {}) {
  const { done } = startUi({ account });
  const { code, error } = await done;
  // (a Ctrl-C or a signal while the connections close: ended at once, the terminal given back already)
  for (const sig of Object.keys(SIGNAL_CODES)) process.once(sig, () => process.exit(SIGNAL_CODES[sig]));
  if (error) {
    try { warn`Error: ${safeText(error?.message ?? error)}`; } catch {}
  }
  // open mail connections would keep the process alive after q
  const { closeConnections } = await import('../core.js');
  await Promise.race([closeConnections().catch(() => {}), new Promise((r) => setTimeout(r, 1000))]);
  process.exit(code);
}
