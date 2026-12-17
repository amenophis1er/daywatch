// scripts/check-package.mjs decideDryRun: what `npm publish --dry-run` said (its exit status and output), decided
// offline. The lines are npm 11's own: a correction warned fails the check, whatever came after; the registry refusing
// a version it has already is no failure on its own; any other error is one.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decideDryRun } from '../scripts/check-package.mjs';

const NOTICES = ['npm notice', 'npm notice 📦  daywatch@0.1.1', 'npm notice Tarball Contents', 'npm notice name: daywatch', 'npm notice version: 0.1.1', 'npm notice'].join('\n');
const CORRECTED = [
  'npm warn publish npm auto-corrected some errors in your package.json when publishing.  Please run "npm pkg fix" to address these errors.',
  'npm warn publish errors corrected:',
  'npm warn publish "bin[daywatch]" script name bin/daywatch.js was invalid and removed'
].join('\n');
const ALREADY = 'npm error You cannot publish over the previously published versions: 0.1.1.';
const LOG = 'npm error A complete log of this run can be found in: /home/someone/.npm/_logs/2026-01-01T00_00_00_000Z-debug-0.log';
const OK = `${NOTICES}\nnpm notice Publishing to https://registry.npmjs.org/ with tag latest and public access (dry-run)\n+ daywatch@0.1.2`;

test('a dry run that publishes, nothing corrected: passes', () => {
  assert.deepEqual(decideDryRun(0, OK), { problems: [], published: false });
});

test('"already published" alone: passes, and says the version is out', () => {
  assert.deepEqual(decideDryRun(1, `${NOTICES}\n${ALREADY}\n${LOG}`), { problems: [], published: true });
});

test('the auto-corrected warning fails it: with a dry run that succeeds, and with one refused as already published', () => {
  for (const [status, out] of [[0, `${CORRECTED}\n${OK}`], [1, `${CORRECTED}\n${NOTICES}\n${ALREADY}\n${LOG}`]]) {
    const { problems } = decideDryRun(status, out);
    assert.equal(problems.length, 1, out);
    assert.match(problems[0], /npm would correct package\.json when publishing:[\s\S]*was invalid and removed/);
  }
});

test('another error fails it: alone, beside "already published", or a failure with no error line', () => {
  const auth = 'npm error code E403\nnpm error 403 Forbidden - PUT https://registry.npmjs.org/daywatch';
  for (const out of [`${NOTICES}\n${auth}\n${LOG}`, `${NOTICES}\n${ALREADY}\nnpm error code ENEEDAUTH\n${LOG}`, 'something went wrong']) {
    const { problems } = decideDryRun(1, out);
    assert.equal(problems.length, 1, out);
    assert.match(problems[0], /^npm publish --dry-run failed \(exit 1\)/);
  }
});
