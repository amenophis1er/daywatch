// A terminal for the interface's tests (test/ui.test.js), in the test's own process: Ink is given these streams in
// place of the process's (its documented `stdin` and `stdout` options). ink-testing-library, Ink's own helper, is not
// installed; this does what it does, and records the rest: the Screen keeps every write (what a terminal would receive:
// the frames, and the escape sequences that switch the alternate screen and show or hide the cursor) and takes a
// resize; the Keyboard is a terminal's stdin (isTTY, raw mode, each setRawMode noted) that keys are pressed on.
//
// With Ink's `debug` option each frame is written whole, as one write: frame() is the last of them. With colours off
// (FORCE_COLOR=0) a frame is plain text, so an escape character in it can only have come from what was drawn.

import { EventEmitter } from 'node:events';

export class Screen extends EventEmitter {
  constructor({ columns = 100, rows = 30 } = {}) {
    super();
    this.columns = columns;
    this.rows = rows;
    this.isTTY = true;
    this.writes = [];
  }
  write(data, cb) {
    this.writes.push(String(data));
    if (typeof cb === 'function') cb();
    return true;
  }
  /** Everything written, in order. */
  get output() { return this.writes.join(''); }
  /** The last frame drawn (debug mode). */
  frame() {
    for (let i = this.writes.length - 1; i >= 0; i--) {
      const w = this.writes[i];
      if (w.trim() && !w.startsWith('\x1b')) return w;
    }
    return '';
  }
  resize(columns, rows) {
    this.columns = columns;
    this.rows = rows;
    this.emit('resize');
  }
}

export class Keyboard extends EventEmitter {
  constructor() {
    super();
    this.isTTY = true;
    this.isRaw = false;
    this.raw = []; // every setRawMode, in order
    this.queue = [];
  }
  setRawMode(on) { this.isRaw = on; this.raw.push(on); return this; }
  setEncoding() { return this; }
  ref() { return this; }
  unref() { return this; }
  resume() { return this; }
  pause() { return this; }
  read() { return this.queue.length ? this.queue.shift() : null; }
  /** A key (or keys) typed. */
  press(s) { this.queue.push(s); this.emit('readable'); }
}

export const KEY = { enter: '\r', escape: '\x1b', down: '\x1b[B', up: '\x1b[A' };

/** Resolves once test() holds (polled), rejects after ms with what() said. */
export async function until(test, { ms = 8000, what = () => '' } = {}) {
  const end = Date.now() + ms;
  for (;;) {
    let ok = false;
    try { ok = await test(); } catch { ok = false; }
    if (ok) return;
    if (Date.now() > end) throw new Error(`not seen in time:\n${what()}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
