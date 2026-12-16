// Loaded with `node --import` by test/mcp.test.js: a file swapped between add_attachment's checks and its read. Right
// after this process first stats DW_SWAP_FILE (a real path: the last check made of a file add_attachment is given),
// or, with DW_SWAP_WHEN=realpath, right after a path is first resolved to it (before the stat), the swap is made: DW_SWAP_MODE=link replaces that file by a symbolic link to DW_SWAP_TARGET; DW_SWAP_MODE=dir
// replaces its folder by a link to DW_SWAP_TARGET (a folder holding a file of the same name). A server that opens the
// path again by name, after its checks, reads the target.
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const file = process.env.DW_SWAP_FILE;
const target = process.env.DW_SWAP_TARGET;
const mode = process.env.DW_SWAP_MODE;
const when = process.env.DW_SWAP_WHEN || 'stat';
const statSync = fs.statSync;
const realpathSync = fs.realpathSync;
let done = false;

function swap() {
  done = true;
  if (mode === 'dir') {
    const dir = path.dirname(file);
    fs.renameSync(dir, `${dir}.orig`);
    fs.symlinkSync(target, dir);
  } else {
    fs.unlinkSync(file);
    fs.symlinkSync(target, file);
  }
}

if (file && target && when === 'stat') {
  fs.statSync = function (p, ...rest) {
    const out = statSync.call(this, p, ...rest);
    if (!done && p === file) swap();
    return out;
  };
  syncBuiltinESMExports();
}
if (file && target && when === 'realpath') {
  const wrapped = function (p, ...rest) {
    const out = realpathSync.call(this, p, ...rest);
    if (!done && out === file) swap();
    return out;
  };
  wrapped.native = realpathSync.native;
  fs.realpathSync = wrapped;
  syncBuiltinESMExports();
}
