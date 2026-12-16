// `daywatch service install | remove | restart | status`: the watcher as a background service (src/service.js), started
// at login and kept alive; install and restart say it runs only once its watcher answered on the events socket.

import { HOME_DIR, LOG_DIR, SECRETS_STORE } from '../config.js';
import { printJson, shown, oneLine, painters, say, warn } from '../safe-text.js';

const USAGE = 'usage: daywatch service install | remove | restart | status [--json]';

export async function service(ctx) {
  const { bold, dim, green, yellow } = ctx;
  const sub = ctx.positional(0) || 'status';
  if (!['install', 'remove', 'restart', 'status'].includes(sub) || ctx.positionals.length > 1) throw new Error(USAGE);
  if (sub !== 'status' && ctx.options.has('json')) throw new Error(`--json goes with daywatch service status: ${USAGE}`);
  const svc = await import('../service.js');
  const { WATCH_LOG, SERVICE_LOG } = await import('../watch-log.js');
  const step = (l) => say(dim(`  ${l}`)); // (what installing or restarting says as it goes)

  if (sub === 'status') {
    const d = svc.describeService();
    if (ctx.asJson) return printJson(d);
    say(serviceLine(ctx, d));
    if (d.installed) say`  ${dim(oneLine(d.file))}`;
    return;
  }

  if (sub === 'remove') {
    const r = await svc.removeService();
    if (!r.removed) return say(dim(`no service was set up (${r.file})`));
    say`${green('✓')} the service is stopped and removed ${dim(`(${r.file})`)}`;
    say(dim(`  kept: the settings and rules (${HOME_DIR}), the passwords and sign-ins (${SECRETS_STORE}), the logs (${LOG_DIR}); daywatch watch still runs the watcher in a terminal`));
    return;
  }

  const unfit = svc.unfitToStay();
  let r;
  try {
    r = sub === 'install' ? await svc.installService({ say: step }) : await svc.restartService({ say: step });
  } catch (e) {
    if (e.code !== 'NOT_CONFIRMED') throw e;
    if (e.tail.length) warn`The last lines of its log (${WATCH_LOG}):\n${e.tail.map((l) => `  ${oneLine(l)}`).join('\n')}`;
    else warn`Its log (${WATCH_LOG}) says nothing yet.`;
    if (e.serviceTail?.length) warn`What it printed itself, as ${svc.MANAGER} caught it (${SERVICE_LOG}):\n${e.serviceTail.map((l) => `  ${oneLine(l)}`).join('\n')}`;
    warn(dim(`  daywatch doctor checks the setup; daywatch logs -f follows the log${svc.host.managerLog ? `; ${svc.host.managerLog} has what ${svc.MANAGER} says of it` : ''}`));
    throw e;
  }
  if (r.movedFrom) say(`it ran on ${r.movedFrom} before: it now runs on ${HOME_DIR}`);
  say`${green('✓')} the service ${sub === 'install' ? (r.replaced ? 'was set up again and' : 'is set up and') : 'was restarted and'} runs: ${bold(svc.host.serviceName)} ${dim(`(pid ${r.pid}: its watcher answered on the events socket)`)}`;
  say(dim(`  ${r.file}`));
  say(dim(`  started at login and kept alive; its log: ${WATCH_LOG} (daywatch logs)`));
  const linger = sub === 'install' ? svc.host.lingerNote() : null;
  if (linger) say`${yellow('  note:')} ${linger}`;
  if (unfit) say`${yellow('  note:')} ${unfit}`;
}

/** When, in a few characters: HH:MM today, else the date too. */
export function whenText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'an unknown time';
  const p = (n) => String(n).padStart(2, '0');
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`;
}

/**
 * The service in one line (status, service status): how it stands, and what to run when it does not stand well. → a
 * Shown (src/safe-text.js): every value in it cleaned.
 */
export function serviceLine(ctx, d) {
  const { bold, dim, green, yellow } = painters(ctx);
  if (!d.installed) return shown`${dim('○')} not set up — ${bold('daywatch service install')} runs the watcher in the background`;
  const name = d.name;
  if (d.standing === 'elsewhere') return shown`${yellow('○')} ${name} runs on another home (${d.runs.home}) — ${bold('daywatch service install')} sets it up for this one`;
  if (d.standing === 'unknown') return shown`${yellow('!')} ${name}: ${d.why}`;
  const run = d.running ? shown`${green('●')} ${name} running (pid ${d.pid})`
    : d.loaded ? shown`${yellow('○')} ${name} loaded, not running (${d.state || 'stopped'}${d.lastExit !== undefined ? `, last exit ${d.lastExit}` : ''})`
      : shown`${yellow('○')} ${name} set up, not loaded`;
  if (!d.current) return shown`${run} — ${yellow('not this daywatch')}: ${d.why} — ${bold('daywatch service install')}`;
  if (!d.loaded) return shown`${run} — ${bold('daywatch service install')}`;
  if (!d.running && d.stoodAside) return shown`${yellow('○')} ${name} installed, not running: it stood aside for a watcher started in a terminal at ${whenText(d.stoodAside.watcherSince || d.stoodAside.at)} — ${bold('daywatch service restart')} ${dim('(once that one has stopped)')}`;
  if (!d.running && d.failingRepeatedly) return shown`${run} — ${yellow('it fails to start, again and again')} — ${bold('daywatch doctor')} ${dim('(it shows what it printed)')}`;
  if (!d.running) return shown`${run} — ${bold('daywatch service restart')} ${dim('(daywatch logs says why it stopped)')}`;
  return run;
}
