// `npm run check:package` (ci.yml, and release.yml before publishing): what npm would publish still carries the
// command. When publishing, npm corrects a package.json it finds wrong, with no more than a warning, and a `bin` entry
// it reads as invalid is removed: the package would be published with no `daywatch` command (npm 11.20 did this to
// "./bin/daywatch.js"). `npm pack` says nothing of it, so the test suite (offline) cannot see it. Here:
//   1. `npm publish --dry-run` (publishes nothing, needs no sign-in; it asks the registry) corrects nothing;
//   2. the tarball `npm pack` makes holds a package.json whose bin.daywatch is a file of the tarball, executable;
//   3. that tarball, installed in a throwaway prefix, gives a `daywatch` command that answers --help (run with a
//      throwaway HOME and DAYWATCH_HOME: nothing of this machine's daywatch is read).
// Exits 1 with what was wrong.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-package-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const problems = [];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts });
  if (r.error) throw r.error;
  return r;
}
function must(r, what) {
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status}):\n${r.stderr || r.stdout}`);
  return r;
}

try {
  // 1. nothing corrected at publishing
  const dry = must(run(npm, ['publish', '--dry-run']), 'npm publish --dry-run');
  const said = `${dry.stderr}\n${dry.stdout}`;
  const corrected = said.split('\n').filter((l) => /auto-corrected|errors corrected|was invalid and removed|npm pkg fix/i.test(l));
  if (corrected.length) problems.push(`npm would correct package.json when publishing:\n  ${corrected.join('\n  ')}`);

  // 2. the tarball's manifest names the command, and the file is in it, executable
  const packed = JSON.parse(must(run(npm, ['pack', '--json', '--pack-destination', tmp]), 'npm pack').stdout);
  const tgz = path.join(tmp, packed[0].filename);
  const out = path.join(tmp, 'unpacked');
  fs.mkdirSync(out);
  must(run('tar', ['-xzf', tgz, '-C', out]), 'tar');
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'package', 'package.json'), 'utf8'));
  const bin = manifest.bin?.daywatch;
  if (!bin) problems.push('the packed package.json has no bin.daywatch');
  else {
    if (bin.startsWith('./') || path.isAbsolute(bin)) problems.push(`bin.daywatch is "${bin}": npm wants a plain path in the package ("bin/daywatch.js")`);
    const file = path.join(out, 'package', bin);
    if (!fs.existsSync(file)) problems.push(`bin.daywatch (${bin}) is not in the tarball`);
    else if (!(fs.statSync(file).mode & 0o111)) problems.push(`bin.daywatch (${bin}) is not executable in the tarball`);
  }

  // 3. installed, the command is there and answers
  if (!problems.length) {
    const prefix = path.join(tmp, 'prefix');
    must(run(npm, ['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', tgz]), 'npm install of the tarball');
    const cmd = process.platform === 'win32' ? path.join(prefix, 'daywatch.cmd') : path.join(prefix, 'bin', 'daywatch');
    if (!fs.existsSync(cmd)) problems.push(`installed from the tarball, there is no daywatch command (${cmd})`);
    else {
      const home = path.join(tmp, 'home');
      fs.mkdirSync(home);
      const env = { ...process.env, HOME: home, DAYWATCH_HOME: path.join(home, '.daywatch'), DAYWATCH_SECRETS: 'file' };
      const help = run(cmd, ['--help'], { cwd: tmp, env });
      if (help.status !== 0 || !/daywatch/.test(help.stdout)) problems.push(`the installed daywatch --help failed (exit ${help.status}):\n${help.stderr || help.stdout}`);
    }
  }
} catch (e) {
  problems.push(e.message);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (problems.length) {
  console.error(`check:package: what npm would publish is not right:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('check:package: npm corrects nothing; the packed package carries bin.daywatch; installed, daywatch --help answers');
