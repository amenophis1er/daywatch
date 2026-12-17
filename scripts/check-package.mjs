// `npm run check:package` (ci.yml, and release.yml before publishing): what npm would publish still carries the
// command. When publishing, npm corrects a package.json it finds wrong, with no more than a warning, and a `bin` entry
// it reads as invalid is removed: the package would be published with no `daywatch` command (npm 11.20 did this to
// "./bin/daywatch.js"). `npm pack` says nothing of it, so the test suite (offline) cannot see it. Here:
//   1. npm corrects nothing, seen two ways:
//      a. `npm publish --dry-run` (publishes nothing, needs no sign-in) says no "auto-corrected" warning. npm prints
//         those warnings before it asks the registry whether the version exists, so they are read even when the run
//         then ends in "You cannot publish over the previously published versions": that refusal alone (a version
//         already out, as on main between releases) is not a failure; any other error is (decideDryRun, tested
//         offline in test/check-package.test.js). A dry run whose registry cannot be reached does not say so (it
//         skips the version question and passes), so the registry is asked first (`npm ping`): unreachable fails;
//      b. `npm pkg fix`, run on the package.json of the tarball, changes nothing (offline, whatever the registry says);
//   2. the tarball `npm pack` makes holds a package.json whose bin.daywatch is a file of the tarball, executable;
//   3. that tarball, installed in a throwaway prefix, gives a `daywatch` command that answers --help (run with a
//      throwaway HOME and DAYWATCH_HOME: nothing of this machine's daywatch is read).
// Exits 1 with what was wrong.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

/** The lines in which npm says it corrected package.json. */
const CORRECTED = /auto-corrected|errors corrected|was invalid and removed|npm pkg fix/i;
/** The registry's refusal of a version it has already: the only error of a dry run that is not a failure here. */
const ALREADY_PUBLISHED = /^npm error You cannot publish over the previously published versions?\b/;
/** npm's own last error line, which names its log and says nothing else. */
const LOG_LINE = /^npm error A complete log of this run can be found in:/;

/**
 * What `npm publish --dry-run` said, decided: `status` its exit status, `output` its stderr and stdout. → { problems,
 * published } (problems empty: nothing corrected and nothing else wrong; published: the version is out already).
 */
export function decideDryRun(status, output) {
  const lines = String(output ?? '').split(/\r?\n/);
  const problems = [];
  const corrected = lines.filter((l) => CORRECTED.test(l));
  if (corrected.length) problems.push(`npm would correct package.json when publishing:\n  ${corrected.join('\n  ')}`);
  const errors = lines.filter((l) => /^npm error\b/.test(l) && l.trim() !== 'npm error');
  const published = errors.some((l) => ALREADY_PUBLISHED.test(l));
  const other = errors.filter((l) => !ALREADY_PUBLISHED.test(l) && !LOG_LINE.test(l));
  if (status !== 0 && (!published || other.length)) problems.push(`npm publish --dry-run failed (exit ${status}):\n${other.join('\n') || output}`);
  return { problems, published };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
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
    // 1a. nothing corrected at publishing (the registry reached first: a dry run that cannot reach it says nothing)
    const ping = run(npm, ['ping']);
    if (ping.status !== 0) throw new Error(`the npm registry cannot be reached (npm ping, exit ${ping.status}): the publish check needs it\n${ping.stderr || ping.stdout}`);
    const dry = run(npm, ['publish', '--dry-run']);
    const decided = decideDryRun(dry.status, `${dry.stderr}\n${dry.stdout}`);
    problems.push(...decided.problems);
    if (decided.published) console.log(`check:package: version ${pkg.version} is published already: the dry run's warnings read all the same`);

    // 2. the tarball's manifest names the command, and the file is in it, executable
    const packed = JSON.parse(must(run(npm, ['pack', '--json', '--pack-destination', tmp]), 'npm pack').stdout);
    const tgz = path.join(tmp, packed[0].filename);
    const out = path.join(tmp, 'unpacked');
    fs.mkdirSync(out);
    must(run('tar', ['-xzf', tgz, '-C', out]), 'tar');
    const manifestPath = path.join(out, 'package', 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const bin = manifest.bin?.daywatch;
    if (!bin) problems.push('the packed package.json has no bin.daywatch');
    else {
      if (bin.startsWith('./') || path.isAbsolute(bin)) problems.push(`bin.daywatch is "${bin}": npm wants a plain path in the package ("bin/daywatch.js")`);
      const file = path.join(out, 'package', bin);
      if (!fs.existsSync(file)) problems.push(`bin.daywatch (${bin}) is not in the tarball`);
      else if (!(fs.statSync(file).mode & 0o111)) problems.push(`bin.daywatch (${bin}) is not executable in the tarball`);
    }

    // 1b. what `npm pkg fix` would write, on the tarball's package.json (its files there): the same
    must(run(npm, ['pkg', 'fix'], { cwd: path.join(out, 'package') }), 'npm pkg fix');
    const fixed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!isDeepStrictEqual(fixed, manifest)) problems.push(`npm pkg fix would change package.json:\n  was ${JSON.stringify(manifest)}\n  now ${JSON.stringify(fixed)}`);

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
}
