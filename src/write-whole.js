// A file written whole: a temporary file made beside it under a random name, exclusively (it must not exist: a link
// or anything planted at that name makes the write fail, it is never followed), written through its own descriptor,
// then that file alone renamed over the target. Nothing reads half of it, and nothing but the file just made is moved.
// A target that is a link or not a regular file is replaced by the rename (the link itself, not what it points to);
// the caller is told, to say so. readWhole is the other side: such a file read only as a whole regular file, never
// through a link.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The text of `file`, opened without following a link at its name and read only if it is a regular file of at most
 * `maxBytes`; null otherwise (none, a link, a folder, a pipe, too large, unreadable).
 */
export function readWhole(file, { maxBytes = 16 * 1024 * 1024 } = {}) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(fd, 'utf8');
  } catch { return null; } finally { fs.closeSync(fd); }
}

/** `text` written whole at `target`, with `mode`. → { replaced: what the target was, when not a regular file, else null }. */
export function writeWhole(target, text, { mode = 0o600 } = {}) {
  const staged = stageWhole(target, text, { mode });
  return staged.commit();
}

/**
 * The first half of writeWhole: `text` written to its temporary file beside `target` (made exclusively, synced), the
 * target not touched yet. → { commit() (moved over the target: writeWhole's result), discard() (the temporary file
 * removed) }. For a caller that must know the write can be made before it changes anything else (src/service.js).
 */
export function stageWhole(target, text, { mode = 0o600 } = {}) {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(12).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    try {
      fs.fchmodSync(fd, mode); // (whatever the umask)
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* gone */ }
    throw e;
  }
  let done = false;
  return {
    commit() {
      if (done) throw new Error('already moved into place');
      done = true;
      let was = null;
      try {
        const st = fs.lstatSync(target);
        if (st.isSymbolicLink()) was = 'a symbolic link';
        else if (!st.isFile()) was = st.isDirectory() ? 'a folder' : 'not a regular file';
      } catch { /* none yet */ }
      try { fs.renameSync(tmp, target); } catch (e) {
        try { fs.unlinkSync(tmp); } catch { /* gone */ }
        throw e;
      }
      return { replaced: was };
    },
    discard() { if (!done) { done = true; try { fs.unlinkSync(tmp); } catch { /* gone */ } } }
  };
}
