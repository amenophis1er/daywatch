// The service tests' bench (test/support/harness.mjs's, with the service managers stood in for): a PATH that holds the
// stand-in launchctl, systemctl and loginctl (test/support/services/), the stand-in notification and sound programs,
// and this node's folder, and nothing else: no real service manager, nor the real `security`, can be reached (checked
// here; the stand-in security of test/support/keychain/ is put first by the tests that read the Keychain). DAYWATCH_SERVICES
// picks launchd's or systemd's ways; what the stand-ins were asked is read with serviceCalls(), how they hold the job
// with serviceState(). The job they start (the real daywatch watch --service) has the stand-in mail client loaded: no
// server is reached. Whatever job they started is stopped by done().
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bench, nodeDir, assertStandIns, which } from './harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVICES = path.join(here, 'services');
const ALERTS = path.join(here, 'alerts');
const MANAGERS = ['launchctl', 'systemctl', 'journalctl', 'loginctl', 'security'];
/** The stand-in `security` (test/support/keychain/): put on the PATH by a test that reads the Keychain (DAYWATCH_SECRETS=keychain). */
export const KEYCHAIN = path.join(here, 'keychain');

export function serviceBench(prefix, manager = 'launchd') {
  const b = bench(prefix);
  // node alone (a link), not the folder of this node: nothing else that folder holds is on the PATH
  const nodeOnly = nodeDir(b.home);
  for (const dir of [ALERTS, nodeOnly]) for (const m of MANAGERS) assert.equal(fs.existsSync(path.join(dir, m)), false, `${dir} holds a ${m}`);
  const state = path.join(b.home, 'service-state.json');
  const calls = path.join(b.home, 'service-calls.log');
  // (the job the stand-ins start runs with the stand-in mail client too: test/support/stub-core.mjs)
  Object.assign(b.env, { PATH: [SERVICES, ALERTS, nodeOnly].join(path.delimiter), DAYWATCH_SERVICES: manager, DW_SERVICE_STATE: state, DW_SERVICE_LOG: calls, DAYWATCH_SERVICE_WAIT_MS: '10000', DW_SERVICE_IMPORT: pathToFileURL(path.join(here, 'stub-core.mjs')).href });
  delete b.env.XDG_CONFIG_HOME;
  // every manager resolves to its stand-in, or to nothing (journalctl, security): never to a real one
  assertStandIns(b.env.PATH, { launchctl: SERVICES, systemctl: SERVICES, loginctl: SERVICES, node: nodeOnly });
  for (const m of ['journalctl', 'security']) assert.equal(which(m, b.env.PATH), null, `${m} resolves on the service tests' PATH`);
  const done = b.done;
  return Object.assign(b, {
    manager,
    /** What the stand-in managers were asked: [{ program, args }]. */
    serviceCalls() { try { return fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } },
    clearServiceCalls() { fs.rmSync(calls, { force: true }); },
    serviceState() { try { return JSON.parse(fs.readFileSync(state, 'utf8')); } catch { return {}; } },
    /** Where the stand-ins keep how they hold the job (a test may set what they say: its starts, its last exit). */
    serviceStatePath: state,
    /** The service's file, under the throwaway HOME. */
    serviceFile: manager === 'launchd' ? path.join(b.home, 'Library', 'LaunchAgents', 'com.daywatch.watch.plist') : path.join(b.home, '.config', 'systemd', 'user', 'daywatch-watch.service'),
    logFile: path.join(b.dir, 'logs', 'watch.log'),
    /** What the service manager catches of the job's own output. */
    serviceLogFile: path.join(b.dir, 'logs', 'service.log'),
    stopJob() {
      const { pid } = b.serviceState();
      if (pid) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
      fs.rmSync(state, { force: true });
    },
    done() { b.stopJob(); done(); }
  });
}

/** Whether a process is alive. */
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Waits until test() holds (rejects after ms). */
export async function until(test, ms = 10_000) {
  const end = Date.now() + ms;
  while (!test()) { if (Date.now() > end) throw new Error('not seen in time'); await new Promise((r) => setTimeout(r, 50)); }
}
