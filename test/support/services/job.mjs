// What the stand-in service managers (launchctl, systemctl beside this file) share: their state, kept in
// $DW_SERVICE_STATE (a JSON file: { loaded, enabled, file, pid, starts, exits }), each call noted in $DW_SERVICE_LOG
// (one JSON line: { program, args }), and the job itself: the program the plist or the unit names, started for real
// (detached, its output appended to the log file named there, with the environment named there over the test's own,
// but the test's PATH kept), and stopped with SIGTERM, waited for. $DW_SERVICE_BROKEN: the job is started with a
// bin that does not exist (as a service left pointing at an install that moved), so it fails at once.
// $DW_SERVICE_IMPORT: a module node loads first in the job (the stand-in mail client: no server is reached from it).
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const statePath = process.env.DW_SERVICE_STATE;
export function note(program, args) {
  fs.appendFileSync(process.env.DW_SERVICE_LOG, JSON.stringify({ program, args }) + '\n');
}
export function load() {
  try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return {}; }
}
export function save(st) { fs.writeFileSync(statePath, JSON.stringify(st)); }
export const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Start what `job` names ({ args, env, cwd, log }): its pid noted in `st`. */
export function start(st, job) {
  let args = job.args;
  if (process.env.DW_SERVICE_BROKEN) args = [args[0], '/nonexistent/daywatch/bin/daywatch.js', ...args.slice(2)];
  if (process.env.DW_SERVICE_IMPORT) args = [args[0], '--import', process.env.DW_SERVICE_IMPORT, ...args.slice(1)];
  const env = { ...process.env };
  for (const [k, v] of Object.entries(job.env)) if (k !== 'PATH') env[k] = v;
  const out = fs.openSync(job.log, 'a');
  const child = spawn(args[0], args.slice(1), { detached: true, stdio: ['ignore', out, out], env, cwd: job.cwd });
  fs.closeSync(out);
  child.unref();
  st.pid = child.pid;
  st.starts = (st.starts || 0) + 1;
}

/** Stop the job (SIGTERM), and wait for it to be gone (5 s at most). */
export function stop(st) {
  if (alive(st.pid)) {
    try { process.kill(st.pid, 'SIGTERM'); } catch { /* gone */ }
    for (let i = 0; i < 250 && alive(st.pid); i++) pause(20);
  }
  st.pid = null;
}
