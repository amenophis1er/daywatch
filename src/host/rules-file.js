// The rules' file on this computer (src/rules-doc.js asks it): ~/.daywatch/rules.yaml, or wherever a link there points.

import fs from 'node:fs';
import { RULES_PATH, ensureDirs } from '../config.js';
import { withFileLock } from '../file-lock.js';
import { writeWhole } from '../write-whole.js';

export function rulesFile(at = RULES_PATH) {
  return {
    read() {
      ensureDirs();
      try { return fs.readFileSync(at, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    /** change() run while holding the lock of the file where it really is (a link's target): one read-check-write at a time. */
    locked(change) {
      ensureDirs();
      let file = at;
      try { file = fs.realpathSync(at); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      return withFileLock(file, change, { busy: 'rules.yaml is being changed by another daywatch: try again' });
    },
    create(text) { try { fs.writeFileSync(at, text, { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') throw e; } },
    write(text) {
      const file = fs.realpathSync(at); // a link into a dotfiles folder stays a link
      writeWhole(file, text, { mode: fs.statSync(file).mode & 0o777 }); // (whole: src/write-whole.js)
    }
  };
}
