// `daywatch logs` and the service's log (src/commands/status.js, src/watch-log.js): the last N lines (40 by default,
// the file before it read when the current one holds fewer), every line made safe to print (a subject's escape
// sequences removed), colour only at a terminal, -f following through a rotation; the log rotated at its size limit,
// a few files kept, each the person's alone.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bench, BIN } from './support/harness.mjs';

const b = bench('dw-logs-');
test.after(() => b.done());
process.env.DAYWATCH_HOME = b.dir;
process.env.DAYWATCH_SECRETS = 'file';
const LOG = path.join(b.dir, 'logs', 'watch.log');
const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `[2026-12-15T10:00:00.000Z] line ${from + i}`).join('\n') + '\n';

test('no log yet: said, with what writes it', () => {
  const r = b.cli(['logs']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /there is no log yet at .*logs\/watch\.log: the service writes it \(daywatch service install\)/);
});

test('the last N lines; 40 by default; the file before it when this one holds fewer', () => {
  fs.mkdirSync(path.dirname(LOG), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${LOG}.1`, lines(1, 100));
  fs.writeFileSync(LOG, lines(101, 120));
  let r = b.cli(['logs', '--lines', '5']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, lines(116, 120));
  r = b.cli(['logs']);
  assert.equal(r.stdout, lines(81, 120), 'forty, twenty of them from watch.log.1');
  r = b.cli(['logs', '--lines=1000']);
  assert.equal(r.stdout, lines(1, 120));
  for (const bad of ['0x5', 'many', '-3']) {
    r = b.cli(['logs', `--lines=${bad}`]);
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /--lines is a number of lines/);
  }
  assert.match(b.cli(['logs', 'now']).stderr, /usage: daywatch logs \[-f\] \[--lines N\]/);
  assert.match(b.cli(['logs', '-x']).stderr, /"-x" is not an option of daywatch logs/);
});

test('every line made safe to print: the escape sequences of a subject removed; colour only at a terminal', () => {
  fs.rmSync(`${LOG}.1`, { force: true });
  fs.writeFileSync(LOG, '[2026-12-15T10:00:00.000Z] [work] MATCH [boss]: Boss <b@example.invalid> | \x1b]0;pwned\x07Pay \x1b[31mnow\x1b[0m‮!\n[2026-12-15T10:00:01.000Z] [work] new mail (no rule): A | \x1b]8;;https://evil.example/\x07click\x1b]8;;\x07 \x9b2J\n');
  let r = b.cli(['logs']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '[2026-12-15T10:00:00.000Z] [work] MATCH [boss]: Boss <b@example.invalid> | Pay now!\n[2026-12-15T10:00:01.000Z] [work] new mail (no rule): A | click \n');
  assert.doesNotMatch(r.stdout, /[\x1b\x9b‮]/);
  // at a terminal (NO_COLOR unset): daywatch's own colours, and still nothing of the subject's
  r = b.cli(['logs'], { tty: true, extraEnv: { NO_COLOR: '' } });
  assert.match(r.stdout, /^\x1b\[2m\[2026-12-15T10:00:00\.000Z\]\x1b\[0m \x1b\[32m\x1b\[1m\[work\] MATCH/);
  assert.doesNotMatch(r.stdout.replace(/\x1b\[[0-9;]*m/g, ''), /[\x1b\x9b]/);
});

test('-f follows what is added, through a rotation, until stopped', async () => {
  fs.writeFileSync(LOG, lines(1, 3));
  const f = b.start(['logs', '-f', '--lines', '1']);
  try {
    await f.until((o) => o.includes('line 3'));
    assert.doesNotMatch(f.out(), /line 2/);
    fs.appendFileSync(LOG, lines(4, 4));
    await f.until((o) => o.includes('line 4'));
    fs.renameSync(LOG, `${LOG}.1`);
    fs.writeFileSync(LOG, '[2026-12-15T10:00:05.000Z] after \x1b[2Jrotation\n');
    await f.until((o) => o.includes('after rotation'));
  } finally {
    assert.deepEqual(await f.stop('SIGINT'), { status: 0, signal: null });
  }
});

test('-f loses nothing between the tail and the follow: both taken from the same open descriptor', async () => {
  fs.mkdirSync(path.dirname(LOG), { recursive: true, mode: 0o700 });
  fs.rmSync(`${LOG}.1`, { force: true });
  fs.writeFileSync(LOG, lines(1, 3));
  const race = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'support', 'log-race.mjs')).href;
  const child = spawn(process.execPath, ['--import', race, BIN, 'logs', '-f', '--lines', '2'], { env: { ...b.env, DW_LOG_RACE: LOG }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  try {
    const end = Date.now() + 5000;
    while (!/written between the tail and the follow/.test(out) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, /line 2\n.*line 3\n.*written between the tail and the follow\n/s, out);
    assert.equal((out.match(/written between/g) || []).length, 1, 'once');
  } finally {
    child.kill('SIGINT');
    await new Promise((r) => child.on('exit', r));
  }
});

test('a FIFO at the log\'s name is refused at once, never waited on (to read or to write)', async () => {
  fs.mkdirSync(path.dirname(LOG), { recursive: true, mode: 0o700 });
  fs.rmSync(`${LOG}.1`, { force: true });
  fs.rmSync(LOG, { force: true });
  assert.equal(spawnSync('mkfifo', [LOG]).status, 0, 'mkfifo');
  try {
    const watchLog = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'watch-log.js')).href;
    for (const flags of ['O_RDONLY', 'O_WRONLY | O_APPEND | O_CREAT']) {
      // in a child, ended after a few seconds: a regression fails here rather than hanging the suite
      const code = `const m = await import(${JSON.stringify(watchLog)}); const { ${flags.split(' | ').join(', ')} } = (await import('node:fs')).constants; try { m.openLog(${JSON.stringify(LOG)}, ${flags}); console.log('opened'); } catch (e) { console.log(e.code); }`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: b.env, encoding: 'utf8', timeout: 5000 });
      assert.equal(r.signal, null, `${flags}: it waited on the FIFO`);
      assert.equal(r.stdout.trim(), 'LOG_NOT_FILE', `${flags}: ${r.stdout}${r.stderr}`);
    }
    const r = b.cli(['logs'], { timeout: 5000 });
    assert.equal(r.signal, null, 'daywatch logs waited on the FIFO');
  } finally { fs.rmSync(LOG, { force: true }); }
});

test('the log rotates at its size limit: a few files kept, the oldest dropped, each the person\'s alone', async () => {
  const { rotatingLog, LOG_MAX_BYTES, LOG_KEEP } = await import('../src/watch-log.js');
  assert.equal(LOG_MAX_BYTES, 5 * 1024 * 1024);
  assert.equal(LOG_KEEP, 3);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-rotate-'));
  try {
    const file = path.join(dir, 'logs', 'watch.log');
    const log = rotatingLog(file, { maxBytes: 1000, keep: 3 });
    const line = (i) => `[t] ${String(i).padStart(4, '0')} ${'x'.repeat(90)}`; // 100 bytes with its line end
    for (let i = 1; i <= 75; i++) log.write(line(i));
    log.close();
    const names = fs.readdirSync(path.dirname(file)).sort();
    assert.deepEqual(names, ['watch.log', 'watch.log.1', 'watch.log.2', 'watch.log.3']);
    for (const n of names) {
      const p = path.join(path.dirname(file), n);
      assert.ok(fs.statSync(p).size <= 1000, `${n}: ${fs.statSync(p).size}`);
      assert.equal(fs.statSync(p).mode & 0o777, 0o600, n);
    }
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    const read = (n) => fs.readFileSync(path.join(path.dirname(file), n), 'utf8').trim().split('\n').map((l) => Number(l.slice(4, 8)));
    assert.deepEqual(read('watch.log'), [71, 72, 73, 74, 75]);
    assert.deepEqual(read('watch.log.1'), [61, 62, 63, 64, 65, 66, 67, 68, 69, 70]);
    assert.deepEqual(read('watch.log.3'), [41, 42, 43, 44, 45, 46, 47, 48, 49, 50], 'older ones dropped');
    // a log that reopens (a new run of the service) carries on in the same file, and its size counts
    const again = rotatingLog(file, { maxBytes: 1000, keep: 3 });
    for (let i = 76; i <= 80; i++) again.write(line(i));
    again.write(line(81));
    again.close();
    assert.deepEqual(read('watch.log'), [81]);
    assert.deepEqual(read('watch.log.1'), [71, 72, 73, 74, 75, 76, 77, 78, 79, 80]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('-f at a rotation: what was appended to the old file since the last read is read to its end first; every line once, in order', async () => {
  fs.rmSync(`${LOG}.1`, { force: true });
  fs.writeFileSync(LOG, lines(1, 3));
  const f = b.start(['logs', '-f', '--lines', '1']);
  try {
    await f.until((o) => o.includes('line 3'));
    fs.appendFileSync(LOG, lines(4, 4));
    await f.until((o) => o.includes('line 4'));
    // within one polling interval (all at once, here): lines added to the old file, the rotation, the new file
    fs.appendFileSync(LOG, lines(5, 7));
    fs.renameSync(LOG, `${LOG}.1`);
    fs.writeFileSync(LOG, lines(8, 9));
    await f.until((o) => o.includes('line 9'));
    fs.appendFileSync(LOG, lines(10, 10));
    await f.until((o) => o.includes('line 10'));
    const got = f.out().trim().split('\n').map((l) => Number(/line (\d+)$/.exec(l)?.[1]));
    assert.deepEqual(got, [3, 4, 5, 6, 7, 8, 9, 10]);
  } finally {
    assert.deepEqual(await f.stop('SIGINT'), { status: 0, signal: null });
  }
});

test('a log is never written or chmodded through a link: watch.log, a rotated name and the logs folder that are links are refused, saying which and how to fix it', async () => {
  const { prepareLog, rotatingLog, checkLogDir } = await import('../src/watch-log.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-loglink-'));
  try {
    const logs = path.join(dir, 'logs');
    fs.mkdirSync(logs, { mode: 0o700 });
    const target = path.join(dir, 'elsewhere.txt');
    fs.writeFileSync(target, 'not a log\n', { mode: 0o644 });
    fs.chmodSync(target, 0o644);
    const file = path.join(logs, 'watch.log');
    fs.symlinkSync(target, file);
    assert.throws(() => prepareLog(file), (e) => e.message.includes(`${file} is a symbolic link`) && e.message.includes(`rm ${file}`));
    assert.throws(() => rotatingLog(file), /is a symbolic link/);
    assert.equal(fs.statSync(target).mode & 0o777, 0o644, 'the file it points to is not chmodded');
    assert.equal(fs.readFileSync(target, 'utf8'), 'not a log\n', 'nor written to');
    // a link that appears at the name while the watcher runs: the next open refuses it (nothing appended there)
    fs.rmSync(file);
    const log = rotatingLog(file, { maxBytes: 200, keep: 2 });
    log.write('[t] one');
    log.close();
    fs.rmSync(file);
    fs.symlinkSync(target, file);
    log.write('[t] two');
    log.close();
    assert.equal(fs.readFileSync(target, 'utf8'), 'not a log\n');
    // a rotated name that is a link is not read by daywatch logs
    fs.rmSync(file);
    fs.mkdirSync(path.dirname(LOG), { recursive: true, mode: 0o700 });
    fs.writeFileSync(LOG, lines(1, 1));
    fs.rmSync(`${LOG}.1`, { force: true });
    fs.writeFileSync(target, 'SECRET-NOT-A-LOG\n');
    fs.symlinkSync(target, `${LOG}.1`);
    const r = b.cli(['logs']);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /SECRET-NOT-A-LOG/);
    fs.rmSync(`${LOG}.1`);
    // the logs folder: a link to a folder, or one others can write in, is refused
    const real = path.join(dir, 'real-logs');
    fs.mkdirSync(real, { mode: 0o700 });
    const linked = path.join(dir, 'linked-logs');
    fs.symlinkSync(real, linked);
    assert.throws(() => checkLogDir(linked), (e) => e.message.includes(`${linked} is a symbolic link`) && e.message.includes(`rm ${linked}`));
    assert.throws(() => prepareLog(path.join(linked, 'watch.log')), /is a symbolic link/);
    assert.deepEqual(fs.readdirSync(real), [], 'nothing made through the linked folder');
    fs.chmodSync(logs, 0o777);
    assert.throws(() => prepareLog(path.join(logs, 'service.log')), (e) => e.message.includes(`${logs} can be written by others (mode 777)`) && e.message.includes(`chmod 700 ${logs}`));
    assert.equal(fs.existsSync(path.join(logs, 'service.log')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('service.log is cut to its tail, in place (from a line\'s start): what the manager appends next lands after it', async () => {
  const { trimServiceLog, SERVICE_LOG_KEEP } = await import('../src/watch-log.js');
  assert.equal(SERVICE_LOG_KEEP, 64 * 1024);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-trim-'));
  try {
    const file = path.join(dir, 'service.log');
    fs.writeFileSync(file, Array.from({ length: 300 }, (_, i) => `error ${String(i).padStart(3, '0')} ${'x'.repeat(40)}`).join('\n') + '\n', { mode: 0o600 });
    const held = fs.openSync(file, 'a'); // (as launchd or systemd holds it: appending)
    const ino = fs.statSync(file).ino;
    assert.equal(trimServiceLog(file, 1000), true);
    fs.writeSync(held, 'after the cut\n');
    fs.closeSync(held);
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(fs.statSync(file).ino, ino, 'the same file');
    assert.ok(text.length <= 1000 + 'after the cut\n'.length, String(text.length));
    assert.match(text, /^error \d{3} x+\n/, 'from the start of a line');
    assert.match(text, /error 299 x+\nafter the cut\n$/);
    assert.equal(trimServiceLog(file, 1000), false, 'small enough: left as it is');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
