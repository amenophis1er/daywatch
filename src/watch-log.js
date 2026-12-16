// The watcher's log when it runs as the service (`daywatch watch --service`, what the LaunchAgent or the systemd unit
// starts): logs/watch.log in daywatch's home, written by the watcher itself, one line per entry, readable by the person
// alone, and rotated by size so that it cannot fill the disk: past LOG_MAX_BYTES the file is renamed watch.log.1 (the
// one before becomes .2, and so on; LOG_KEEP of them are kept, the oldest dropped) and a new one is started.
//
// Beside it, logs/service.log: what the service manager catches of the process's own output (StandardOutPath, or
// StandardOutput=append:), that is what node prints when it cannot even start the watcher (a module missing after an
// upgrade, a stale path), at every restart. The watcher does not rotate that one (it may never run): it is cut to its
// last SERVICE_LOG_KEEP bytes by the watcher at each start that succeeds, and by `daywatch service install | restart`.
// While the service keeps failing with nobody looking, it grows by the size of one error (a few KB) at each restart:
// on launchd one every 30 s (ThrottleInterval), so a few MB a day until someone looks; on systemd five in ten minutes,
// then systemd stops trying (StartLimitBurst), so a few errors at most.
//
// Every file here is opened without following a link at its own name (O_NOFOLLOW), and checked on its descriptor to be
// a regular file of the person's own; the logs folder must be a folder (not a link), the person's own, and writable by
// nobody else. Otherwise it is refused, saying which path and how to fix it: nothing is written through a link to
// another file, nor chmodded there.
//
// In a terminal (`daywatch watch`) the watcher logs to its standard output, as before; nothing is written here.
// `daywatch logs` reads these files (src/commands/status.js).

import fs from 'node:fs';
import path from 'node:path';
import { LOG_DIR } from './config.js';

export const WATCH_LOG = path.join(LOG_DIR, 'watch.log');
export const SERVICE_LOG = path.join(LOG_DIR, 'service.log');
/** Past this size the log is rotated; LOG_KEEP rotated files are kept beside it (watch.log.1 … .LOG_KEEP). */
export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_KEEP = 3;
/** What is kept of service.log when it is cut (its last bytes, from a line's start). */
export const SERVICE_LOG_KEEP = 64 * 1024;

const { O_WRONLY, O_RDONLY, O_RDWR, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const mine = (st) => typeof process.getuid !== 'function' || st.uid === process.getuid();

/**
 * The logs folder that holds `file`, made when missing (mode 700) and checked: a folder (not a link to one), the
 * person's own, writable by nobody else. Refused otherwise, with the path and the fix.
 */
export function checkLogDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink()) throw new Error(`${dir} is a symbolic link: daywatch writes its logs only in a folder of its own. Remove the link (rm ${dir}); daywatch makes the folder again`);
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder: daywatch writes its logs there. Move it aside; daywatch makes the folder again`);
  if (!mine(st)) throw new Error(`${dir} belongs to another user (uid ${st.uid}): daywatch writes its logs only in a folder of your own. Remove it (or make it yours: chown $(id -u) ${dir})`);
  if (st.mode & 0o022) throw new Error(`${dir} can be written by others (mode ${(st.mode & 0o777).toString(8)}): anyone could put a link there in place of a log. Fix it with: chmod 700 ${dir}`);
}

/**
 * A log file opened without following a link at its name, checked on its descriptor (a regular file of the person's
 * own): → its descriptor. `flags`: O_WRONLY | O_APPEND | O_CREAT to write (made mode 600), O_RDONLY to read.
 *
 * Opened non-blocking (O_NONBLOCK): a FIFO or a device at the name would otherwise hold the open until something is
 * at its other end; non-blocking, the open returns (or fails: ENXIO, a FIFO nobody reads) and the descriptor is refused
 * for not being a regular file. On the regular file that passes, the flag changes nothing (reads and writes of a
 * regular file never wait on it), so it is left as it is.
 */
const notRegular = (file) => Object.assign(new Error(`${file} is not a regular file: daywatch writes its log there. Move it aside; daywatch makes the file again`), { code: 'LOG_NOT_FILE' });
export function openLog(file, flags = O_WRONLY | O_APPEND | O_CREAT) {
  let fd;
  try { fd = fs.openSync(file, flags | O_NOFOLLOW | O_NONBLOCK, 0o600); } catch (e) {
    if (e.code === 'ELOOP' || e.code === 'EMLINK') throw Object.assign(new Error(`${file} is a symbolic link: daywatch does not write a log through a link (it would write in the file it points to). Remove it (rm ${file}); daywatch makes the file again`), { code: 'LOG_LINK' });
    if (e.code === 'ENXIO' || e.code === 'EAGAIN') throw notRegular(file);
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw notRegular(file);
    if (!mine(st)) throw Object.assign(new Error(`${file} belongs to another user (uid ${st.uid}): daywatch writes only in a log of your own. Remove it (rm ${file})`), { code: 'LOG_NOT_MINE' });
  } catch (e) { fs.closeSync(fd); throw e; }
  return fd;
}

/** A log file read (its last `max` bytes at most) without following a link at its name; null when there is none or it is refused. */
export function readLog(file, max = 8 * 1024 * 1024) {
  let fd;
  try { fd = openLog(file, O_RDONLY); } catch { return null; }
  try { return readLogFd(fd, max).text; } finally { fs.closeSync(fd); }
}

/** What an open log holds (its last `max` bytes at most), and the size it had when read: { text, size }. */
export function readLogFd(fd, max = 8 * 1024 * 1024) {
  const { size } = fs.fstatSync(fd);
  const len = Math.min(size, max);
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = fs.readSync(fd, buf, got, len - got, size - len + got);
    if (!n) break;
    got += n;
  }
  return { text: buf.subarray(0, got).toString('utf8'), size: size - len + got };
}

/**
 * The logs folder (the person's alone) and the log files in it (created when missing, mode 600): before a service
 * starts. Each checked as checkLogDir and openLog check them; refused, with the path and the fix.
 */
export function prepareLog(...files) {
  if (!files.length) files = [WATCH_LOG, SERVICE_LOG];
  for (const file of files) {
    checkLogDir(path.dirname(file));
    const fd = openLog(file);
    try { fs.fchmodSync(fd, 0o600); } finally { fs.closeSync(fd); }
  }
}

/**
 * service.log cut to its last `keep` bytes (from the start of a line), in place: the service manager holds it open to
 * append (O_APPEND), so what it writes next lands after what is kept. → whether it was cut. A file that is not there,
 * or is refused (a link), is left alone.
 */
export function trimServiceLog(file = SERVICE_LOG, keep = SERVICE_LOG_KEEP) {
  let fd;
  try { fd = openLog(file, O_RDWR); } catch { return false; }
  try {
    const { size } = fs.fstatSync(fd);
    if (size <= keep) return false;
    const buf = Buffer.alloc(keep);
    fs.readSync(fd, buf, 0, keep, size - keep);
    const nl = buf.indexOf(0x0a);
    const tail = nl >= 0 && nl < buf.length - 1 ? buf.subarray(nl + 1) : buf;
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, tail, 0, tail.length, 0);
    return true;
  } finally { fs.closeSync(fd); }
}

/**
 * A log written whole lines at a time, rotated past `maxBytes` (LOG_MAX_BYTES), `keep` (LOG_KEEP) rotated files kept.
 * → { file, write(line), close() }. A write that fails (a full disk) is dropped: the watcher goes on. A log that is
 * refused as it is first opened (a link at its name, a folder others can write in) throws.
 */
export function rotatingLog(file = WATCH_LOG, { maxBytes = LOG_MAX_BYTES, keep = LOG_KEEP } = {}) {
  let fd = null;
  let size = 0;
  const open = () => {
    checkLogDir(path.dirname(file));
    fd = openLog(file);
    try { fs.fchmodSync(fd, 0o600); } catch { /* (the person's own: checked) */ }
    size = fs.fstatSync(fd).size;
  };
  const rotate = () => {
    try { fs.closeSync(fd); } catch { /* closed */ }
    fd = null;
    // (a rename moves the name itself, a link included: nothing is followed)
    for (let i = keep - 1; i >= 1; i--) { try { fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`); } catch { /* none of that number */ } }
    try { fs.renameSync(file, `${file}.1`); } catch { /* gone meanwhile */ }
    open();
  };
  open();
  return {
    file,
    write(line) {
      const buf = Buffer.from(String(line).endsWith('\n') ? String(line) : `${line}\n`);
      try {
        if (fd === null) open();
        if (size > 0 && size + buf.length > maxBytes) rotate();
        fs.writeSync(fd, buf);
        size += buf.length;
      } catch { /* dropped: the watcher goes on */ }
    },
    close() { if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } fd = null; } }
  };
}
