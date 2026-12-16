// Loaded with `node --import` by test/isolation.test.js (and other tests): every call of node:fs (and node:fs/promises) given a path
// that holds WATCH_FS_NAME is noted in WATCH_FS_LOG, one line each (the function, the path), before it runs. A call on a
// descriptor (its first argument a number: readSync, writeSync…) names no path, and is not looked at.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const name = process.env.WATCH_FS_NAME;
const log = process.env.WATCH_FS_LOG;
const append = fs.appendFileSync.bind(fs);
let noting = false; // (appending calls fs itself: not noted again)
const asText = (v) => (typeof v === 'string' ? v : v instanceof URL ? v.href : Buffer.isBuffer(v) ? v.toString('utf8') : null);

function wrap(holder, label) {
  for (const key of Object.keys(holder)) {
    const fn = holder[key];
    // functions only, not classes (Stats, Dirent, the streams): those are made with `new`
    if (typeof fn !== 'function' || /^[A-Z]/.test(key)) continue;
    holder[key] = function (...args) {
      // (a call on a descriptor names no path: what it reads or writes is data, a read's buffer possibly reused)
      if (!noting && typeof args[0] !== 'number') {
        noting = true;
        try {
          for (const a of args.slice(0, 2)) {
            const t = asText(a);
            if (t && t.includes(name)) append(log, `${label}${key} ${t}\n`);
          }
        } finally { noting = false; }
      }
      return fn.apply(this, args);
    };
  }
}
if (name && log) {
  wrap(fs, 'fs.');
  wrap(fs.promises, 'fs.promises.');
  syncBuiltinESMExports();
}
