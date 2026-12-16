// Which local file the MCP server's add_attachment may put in a draft (src/mcp-server.js). The tool is for the person's
// own agent ("attach the report in Documents"), but whoever writes to that agent (a mail it read, a page it opened)
// can try to have it attach something else: a key, a token, a browser's cookies, daywatch's own secrets. So the rule is
// an allow-list: a regular file is taken only when it lies inside one of the folders files are attached from,
//
//   - the person's ordinary folders, where they exist: ~/Documents, ~/Downloads, ~/Desktop, ~/Pictures, ~/Movies,
//     ~/Music, ~/Videos, ~/Public (ATTACH_FOLDERS);
//   - the folders the person lists in config.json under mcp.attachFrom (absolute paths; `daywatch mcp attach-from add`;
//     no MCP tool writes config.json), each checked as it is read (checkAttachFolder: a folder that exists, not the
//     home folder nor one holding it, not the root, not daywatch's own folder, no part of its path starting with a dot);
//
// and, inside one of them, still not one that is:
//
//   - in daywatch's own home (its settings, secrets file, cache, digests, logs), or in ~/Library/Keychains;
//   - under a folder or a name starting with a dot (a project's .env or .git, a .ssh kept in Documents…), in the path as
//     given or the one it resolves to.
//
// "Inside" is decided by identity, not by the path's text: on a case-insensitive, Unicode-normalising file system (the
// Mac's) …/DAYWATCH/… is the same folder as …/daywatch/…. The file's path is resolved (every link followed), then each
// folder above it, up to the root, is compared by device and inode with the folders in question.
//
// A path that is not absolute is refused (a relative one would be read against whatever folder the server runs in).
//
// readAttachable is the one way in (mailcore's add_attachment is given it as readAttachment, and never opens the path
// itself): the path checked as above, then the file it resolved to opened ONCE, without following a final link
// (O_NOFOLLOW), and on that descriptor: a regular file, one link only (a hard link elsewhere to a forbidden file is the
// same file), the very file the checks approved (device and inode as stat gave them), and no larger than
// MAX_ATTACHMENT_BYTES. Then everything is checked AGAIN from the path as given: resolved a second time, every rule
// above applied to that, and the file it names now must be the one open (device and inode of the descriptor). Only
// then is the file read, from that descriptor.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_PATH, HOME_DIR } from './config.js';

/** The person's ordinary folders (under the home folder) files are attached from, where they exist. */
export const ATTACH_FOLDERS = ['Documents', 'Downloads', 'Desktop', 'Pictures', 'Movies', 'Music', 'Videos', 'Public'];
/** The setting, as it is named to the person. */
export const ATTACH_SETTING = 'mcp.attachFrom';
/** Larger files are not attached: mailcore's own add_attachment limit (25 MB, what mail servers commonly take). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const statOr = (p) => { try { return fs.statSync(p); } catch { return null; } };
const same = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
/** A part of the (absolute) path starts with a dot. */
const dotted = (p) => p.split(path.sep).some((c) => c.startsWith('.'));
/** What stat says of each folder above `p` (absolute), from its own folder up to the root. */
function ancestors(p) {
  const out = [];
  for (let d = path.dirname(p); ; d = path.dirname(d)) {
    const st = statOr(d);
    if (st) out.push(st);
    if (d === path.dirname(d)) break;
  }
  return out;
}

/** mcp.attachFrom as config.json says it now: the strings listed (unreadable, or not a list: none). */
export function attachFromSetting() {
  try {
    const v = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))?.mcp?.attachFrom;
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

/**
 * Why `dir` may not be a folder files are attached from, or null when it may: absolute, a folder that exists, no part
 * of its path (as given or resolved) starting with a dot, and, by identity, not the root, not the home folder nor a
 * folder holding it, not daywatch's own folder nor a folder inside it.
 */
export function checkAttachFolder(dir, { home = os.homedir(), own = HOME_DIR } = {}) {
  if (typeof dir !== 'string' || !dir || dir.includes('\0') || !path.isAbsolute(dir)) return 'it is not an absolute path';
  let real;
  try { real = fs.realpathSync(dir); } catch { return 'there is no such folder'; }
  const st = statOr(real);
  if (!st || !st.isDirectory()) return 'it is not a folder';
  if (dotted(path.resolve(dir)) || dotted(real)) return 'a part of its path starts with a dot (a hidden folder)';
  if (same(st, statOr(path.parse(real).root))) return 'it is the root folder';
  const homeSt = statOr(home);
  if (same(st, homeSt)) return 'it is your home folder itself';
  if (homeSt && ancestors(home).some((a) => same(a, st))) return 'it holds your home folder';
  const ownSt = statOr(own);
  if (same(st, ownSt) || ancestors(real).some((a) => same(a, ownSt))) return 'it is daywatch\'s own folder';
  return null;
}

/** The folders files are attached from now: [{ dir, st }] (the ordinary ones that exist, then mcp.attachFrom's that pass). */
export function attachFolders({ home = os.homedir(), own = HOME_DIR, extra = attachFromSetting() } = {}) {
  const out = [];
  for (const name of ATTACH_FOLDERS) {
    const dir = path.join(home, name);
    const st = statOr(dir);
    if (st && st.isDirectory()) out.push({ dir, st });
  }
  for (const dir of extra) {
    if (checkAttachFolder(dir, { home, own }) !== null) continue;
    const st = statOr(dir);
    if (st) out.push({ dir, st });
  }
  return out;
}

/**
 * The real path of the file `given` names, when add_attachment may read it; else throws, saying why. `home`: the
 * person's home folder (os.homedir()); `own`: daywatch's home; `extra`: the folders of mcp.attachFrom (default:
 * config.json's, read now).
 */
export function attachablePath(given, opts = {}) {
  return checked(given, opts).real;
}

/** A refusal saying why, which folders files are attached from, and how one is added. */
function refuser(folders) {
  const where = folders.length ? folders.map((f) => f.dir).join(', ') : 'none of them exists now';
  return (why) => {
    throw Object.assign(new Error(`add_attachment refused: ${why}. A file is attached only from these folders: ${where} (not a hidden file or folder in them, not daywatch's own folder). The user adds a folder with \`daywatch mcp attach-from add <folder>\` (${ATTACH_SETTING} in ${CONFIG_PATH})`), { code: 'ATTACH_REFUSED' });
  };
}

/**
 * Every rule of a path, given as written (`asGiven`) and resolved (`real`): no part starting with a dot; by identity,
 * not in daywatch's own folder nor ~/Library/Keychains, and inside one of `folders`. → why it fails, or null.
 */
function pathRule(asGiven, real, folders, { home, own }) {
  if (dotted(asGiven) || dotted(real)) return 'it is in a hidden folder, or a hidden file';
  const above = ancestors(real);
  const ownSt = statOr(own);
  if (above.some((a) => same(a, ownSt))) return 'it is in daywatch\'s own folder';
  const keychains = statOr(path.join(home, 'Library', 'Keychains'));
  if (above.some((a) => same(a, keychains))) return 'it is in ~/Library/Keychains';
  if (!folders.some((f) => above.some((a) => same(a, f.st)))) return 'it is not in a folder files are attached from';
  return null;
}

/** The checks of attachablePath → { real, st, … } (st: what stat said of the approved file), or a throw saying why. */
function checked(given, { home = os.homedir(), own = HOME_DIR, extra } = {}) {
  const folders = attachFolders({ home, own, ...(extra ? { extra } : {}) });
  const refuse = refuser(folders);
  if (typeof given !== 'string' || !given || given.includes('\0')) refuse('no path');
  if (!path.isAbsolute(given)) refuse('the path must be absolute');
  const asGiven = path.resolve(given); // (.. taken out as written)
  let real;
  try { real = fs.realpathSync(asGiven); } catch (e) { refuse(e.code === 'ENOENT' ? 'there is no such file' : `the path cannot be resolved (${e.code || 'error'})`); }
  const why = pathRule(asGiven, real, folders, { home, own });
  if (why) refuse(why);
  let st;
  try { st = fs.statSync(real); } catch (e) { refuse(`it cannot be read (${e.code || 'error'})`); }
  if (!st.isFile()) refuse('it is not a regular file');
  return { real, st, asGiven, folders, refuse, home, own };
}

/** The bytes of the file `given` names, when add_attachment may read it (see above); else throws, saying why. */
export function readAttachable(given, opts = {}) {
  const { maxBytes = MAX_ATTACHMENT_BYTES } = opts;
  const { real, st, asGiven, folders, refuse, home, own } = checked(given, opts);
  let fd;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    refuse(e.code === 'ELOOP' || e.code === 'EMLINK' ? 'it was replaced by a link after it was checked' : `it cannot be opened (${e.code || 'error'})`);
  }
  try {
    const now = fs.fstatSync(fd);
    if (!now.isFile()) refuse('it is not a regular file');
    if (now.dev !== st.dev || now.ino !== st.ino) refuse('it was replaced after it was checked');
    if (now.nlink !== 1) refuse('it has other names (hard links): it could be a file of a hidden folder');
    if (now.size > maxBytes) refuse(`it is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    // Checked again, now that it is open. A folder above the file swapped for a link after the first resolution and
    // before the stat leaves stat and open agreeing, both on the forbidden file. So the path as given is resolved a
    // second time, every rule applied to what it resolves to, and the file it names now must be the one open. What
    // remains: a swap made and undone again between the two resolutions. Then the descriptor is on the forbidden file
    // while the path names the harmless one again, their inodes differ, and that is refused too.
    let again;
    try { again = fs.realpathSync(asGiven); } catch { refuse('a folder on its path changed after it was checked'); }
    const why = pathRule(asGiven, again, folders, { home, own });
    if (why) refuse(`a folder on its path changed after it was checked (${why})`);
    const named = statOr(again);
    if (!named || named.dev !== now.dev || named.ino !== now.ino) refuse('a folder on its path changed after it was checked');
    const buf = Buffer.alloc(now.size);
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, got);
      if (n === 0) break;
      got += n;
    }
    // (grown since fstat: refused rather than cut short)
    if (got === buf.length && fs.readSync(fd, Buffer.alloc(1), 0, 1, got) > 0) refuse('it changed while it was read');
    return buf.subarray(0, got);
  } finally { fs.closeSync(fd); }
}

/**
 * daywatch's own attachments folder (<home>/attachments: the MCP server's save_attachments, and `daywatch attachments
 * --save` given that folder), checked before anything is written there: made when it is missing (in daywatch's home,
 * not following a link), then it must be a real folder (not a link to one), the person's, whose parent is daywatch's
 * home by identity (device and inode, not the path's text). Otherwise it is refused, and nothing is changed or written
 * (mailcore would otherwise take wherever a link leads as the boundary of what it writes). Made the person's alone
 * (mode 700) on the descriptor that was checked. → `dir`.
 */
export function ownAttachmentsDir(dir, home = HOME_DIR) {
  const refuse = (why) => { throw Object.assign(new Error(`${dir} is not used for attachments: ${why}; nothing was written (remove it, and daywatch makes the folder again)`), { code: 'ATTACHMENTS_DIR' }); };
  let homeSt;
  try { homeSt = fs.statSync(home); } catch { refuse(`daywatch's home ${home} cannot be read`); }
  try {
    fs.mkdirSync(dir, { mode: 0o700 }); // (not recursive: in a home that is there; a link at dir is not followed: EEXIST)
  } catch (e) {
    if (e.code !== 'EEXIST') refuse(`it could not be made (${e.code || e.message})`);
  }
  let first;
  try { first = fs.lstatSync(dir); } catch (e) { refuse(`it cannot be read (${e.code || e.message})`); }
  if (first.isSymbolicLink()) refuse('it is a link');
  if (!first.isDirectory()) refuse('it is not a folder');
  let fd;
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  } catch (e) {
    refuse(e.code === 'ELOOP' || e.code === 'EMLINK' ? 'it is a link' : e.code === 'ENOTDIR' ? 'it is not a folder' : `it cannot be opened (${e.code || e.message})`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isDirectory()) refuse('it is not a folder');
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) refuse('it is not yours');
    // its parent, through the folder opened (not a link): daywatch's home itself
    const up = fs.statSync(path.join(dir, '..'));
    const again = fs.lstatSync(dir);
    if (again.isSymbolicLink() || again.dev !== st.dev || again.ino !== st.ino) refuse('it changed while it was checked');
    if (up.dev !== homeSt.dev || up.ino !== homeSt.ino) refuse(`it is not inside daywatch's home ${home}`);
    if ((st.mode & 0o777) !== 0o700) fs.fchmodSync(fd, 0o700);
  } finally {
    fs.closeSync(fd);
  }
  return dir;
}
