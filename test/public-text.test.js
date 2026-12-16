// Nothing of a real machine or a real mailbox in the repository: no file tracked by git (or new and not ignored) holds an absolute path under
// /Users/ or /home/ with a real-looking user name, nor an e-mail address outside the domains kept for documentation
// and tests (RFC 2606 and RFC 6761: example.com, example.org, example.net, the .example, .test, .invalid and
// .localhost names). A test that needs a home folder makes one in the system's temporary folder.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', '.git']);

/** The files git tracks, and those it would (new, not ignored): relative paths. Without git (a copy of the sources), every file but node_modules and .git. */
function trackedFiles() {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  if (r.status === 0 && r.stdout) return r.stdout.split('\0').filter(Boolean);
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(rel, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(p);
    }
  };
  walk('');
  return out;
}

// the user names a made-up path may use (test/service.test.js quotes "/home/a b/node")
const PLACEHOLDER_USERS = new Set(['a', 'me', 'you', 'user', 'someone']);
const HOME_PATH = /\/(?:Users|home)\/([A-Za-z0-9._-]+)/g;

const EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g;
/** A domain kept for documentation and tests. */
const documentation = (domain) => {
  const d = domain.toLowerCase();
  return /(^|\.)example\.(com|org|net)$/.test(d) || /(^|\.)(example|test|invalid|localhost)$/.test(d);
};
// addresses outside those domains that may stay: none
const ALLOWED_EMAILS = new Set([]);

test('no tracked file holds an absolute path of a real user, nor an e-mail address outside the documentation domains', () => {
  const files = trackedFiles();
  assert.ok(files.includes('package.json') && files.includes(path.join('test', 'public-text.test.js')), 'the search sees the repository');
  const found = [];
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; } // (a file deleted, not yet committed)
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(HOME_PATH)) if (!PLACEHOLDER_USERS.has(m[1])) found.push(`${f}:${i + 1}: ${m[0]}`);
      for (const m of line.matchAll(EMAIL)) if (!documentation(m[1]) && !ALLOWED_EMAILS.has(m[0].toLowerCase())) found.push(`${f}:${i + 1}: ${m[0]}`);
    });
  }
  assert.deepEqual(found, []);
});

test('the search finds what it is for', () => {
  const hits = (line) => [...line.matchAll(HOME_PATH)].filter((m) => !PLACEHOLDER_USERS.has(m[1])).length +
    [...line.matchAll(EMAIL)].filter((m) => !documentation(m[1])).length;
  // (put together, so that this file passes its own search)
  assert.equal(hits(`cd ${['', 'Users', 'jdoe', 'Projects'].join('/')}`), 1);
  assert.equal(hits(`ExecStart=${['', 'home', 'jdoe', '.local'].join('/')}/bin/x`), 1);
  assert.equal(hits(`mail ${['jdoe', 'mailbox.org'].join('@')}`), 1);
  assert.equal(hits('me@example.com, a@mail.example.org, b@x.example, c@x.test, d@x.invalid, /home/a b/node'), 0);
});
