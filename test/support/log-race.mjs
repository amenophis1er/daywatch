// Loaded with `node --import` by test/logs.test.js: a line is appended to the log ($DW_LOG_RACE) the moment its tail
// has first been read (right after the first read of a descriptor opened on that file), as the watcher may write one
// between `daywatch logs -f` reading the tail and starting to follow. That line must be shown.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const file = process.env.DW_LOG_RACE;
const ours = new Set();
let done = false;
const openSync = fs.openSync;
const readSync = fs.readSync;
fs.openSync = function (p, ...rest) {
  const fd = openSync.call(this, p, ...rest);
  if (String(p) === file) ours.add(fd);
  return fd;
};
fs.readSync = function (fd, ...rest) {
  const n = readSync.call(this, fd, ...rest);
  if (!done && ours.has(fd)) { done = true; fs.appendFileSync(file, '[2026-12-15T10:00:09.000Z] written between the tail and the follow\n'); }
  return n;
};
syncBuiltinESMExports();
