// `daywatch status`, `daywatch doctor`, `daywatch logs`: how things stand, what to fix, what the watcher said.
//
// status reads files and asks: the watcher (its hello on the events socket) and the service manager (how it holds the
// service: read only). It connects to no mail server and starts nothing; whether the MCP server is registered with
// Claude Code is not asked (that would run claude): it says where to look.
// doctor checks the whole setup, one line per check with its verdict and, when something needs fixing, the command or
// step that fixes it; non-zero exit when one does. No password is printed, and no network is used unless --connect
// (each mail account's connection tried, as daywatch test does).
// logs prints the service's log (src/watch-log.js), every line made safe to print (it can hold a mail's subject).

import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { inQuietHours } from 'mailcore';
import {
  CONFIG_PATH, STATE_PATH, RULES_PATH, LOG_DIR, HOME_DIR, KEYCHAIN_SERVICE, SECRETS_FILE, SECRETS_STORE, checkHome,
  loadConfig, accountNames, mailAccountNames, credentialsOf, isOnePassword, passwordSource, calendarProvider, keychainReadStrict,
  keychainRead, keychainList, CREDENTIAL_SOURCES, childEnv, boundKeychainReads, CREDENTIAL_CHECK_MS
} from '../config.js';
import { safeText, printJson, shown, oneLine, painters, say } from '../safe-text.js';
import { pad2, whereOf } from './shared.js';
import { readLog, readLogFd, openLog } from '../watch-log.js';

const readJson = (file) => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : null);
const hhmm = (t) => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

/** How long ago, in a few characters. */
export function agoText(t, now = Date.now()) {
  const sec = Math.round((now - t) / 1000);
  if (sec < 0) return 'in the future';
  if (sec < 90) return `${sec}s ago`;
  if (sec < 5400) return `${Math.round(sec / 60)}m ago`;
  if (sec < 172800) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}

/** The rules as rules.yaml has them: { file, total, enabled, running (enabled ones that run something), quietHours } or { error }. */
async function rulesSummary() {
  const { resolveRules, RUNS } = await import('../rules-doc.js');
  let text;
  try { text = fs.readFileSync(RULES_PATH, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { file: null, total: 0, enabled: 0, running: 0, quietHours: { enabled: false } }; return { error: e.code || e.message }; }
  let doc;
  try { doc = resolveRules(text); } catch (e) { return { error: String(e.message).split('\n')[0] }; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || (doc.rules != null && !Array.isArray(doc.rules))) return { error: 'its rules are not a list' };
  const all = (doc.rules || []).filter((r) => r && typeof r === 'object');
  const enabled = all.filter((r) => r.enabled !== false);
  return {
    file: RULES_PATH, total: all.length, enabled: enabled.length,
    running: enabled.filter((r) => RUNS.some((k) => r[k])).length,
    waking: enabled.filter((r) => r.wake).length,
    quietHours: doc.quietHours && typeof doc.quietHours === 'object' ? doc.quietHours : { enabled: false }
  };
}

/** What to do about a rejected sign-in, in the account's own words. */
function signInHint(a) {
  const src = credentialsOf(a);
  if (isOnePassword(src)) return `update the password in ${passwordSource(a)}, then daywatch test retries at once`;
  if (src.source === 'env') return `update ${passwordSource(a)}, then daywatch test retries at once`;
  if (src.source === 'microsoft') return 'sign in to Microsoft again: daywatch microsoft-login';
  return `store the new password: daywatch setup ${a.name}`;
}

// --- status ---------------------------------------------------------------------

/**
 * Each account as status knows it, from config.json (`cfg`, as loaded) and state.json alone, no server asked: the
 * watcher's last check (of all, and of each account), push (only while a watcher runs) and a paused sign-in.
 * → { lastCheck, accounts: [{ name, provider, where, lastCheck, push, signIn }] }. Also what `daywatch ui` shows.
 */
export function accountsState(cfg, { watcherRunning, state = readJson(STATE_PATH) } = {}) {
  return {
    lastCheck: iso(state.lastPollAt),
    accounts: (cfg ? accountNames(cfg) : []).map((n) => {
      const a = cfg.accounts[n];
      const auth = state.auth?.[n];
      const paused = !!auth && Number.isFinite(auth.retryAt);
      return {
        name: n, provider: a.provider, where: whereOf(a) || null,
        lastCheck: iso(state.accountChecks?.[n]),
        push: watcherRunning ? state.streams?.[n]?.state || 'off' : null,
        signIn: paused ? { paused: true, since: iso(auth.since), failures: auth.failures, retryAt: iso(auth.retryAt) } : { paused: false }
      };
    })
  };
}

/**
 * Everything status says, as data (what --json prints), and the service as describeService says it. Reads files and
 * asks the watcher and the service manager. → { out, service }.
 */
async function gather() {
  const { VERSION } = await import('../version.js');
  const { runningWatcher } = await import('../events.js');
  const { describeService, selfBin } = await import('../service.js');
  const { sendAllowed } = await import('../mcp-config.js');
  const { WATCH_LOG } = await import('../watch-log.js');
  const out = { daywatch: { version: VERSION, bin: selfBin(), node: process.version }, home: HOME_DIR };

  const [w, d] = [await runningWatcher({ timeoutMs: 1500 }), describeService()];
  out.watcher = w?.kind === 'daywatch'
    ? { running: true, how: w.service || (d.pid && d.pid === w.pid) ? 'service' : 'foreground', pid: w.pid, since: w.since, version: w.version }
    : { running: false, ...(w ? { socket: w.kind === 'silent' ? 'held by something that says nothing' : 'held by something else' } : {}) };
  out.service = { manager: d.manager, name: d.name, file: d.file, installed: d.installed, loaded: d.loaded, running: d.running, pid: d.pid, ...(d.state ? { state: d.state } : {}), ...(d.installed ? { current: d.current, standing: d.standing, ...(d.why ? { why: d.why } : {}), ...(d.runs ? { home: d.runs.home } : {}), ...(d.failingRepeatedly ? { failingRepeatedly: true } : {}), ...(d.stoodAside ? { stoodAside: d.stoodAside } : {}) } : {}) };

  let cfg = null;
  if (fs.existsSync(CONFIG_PATH)) { try { cfg = loadConfig(); } catch (e) { out.settingsError = String(e.message).split('\n')[0]; } }
  Object.assign(out, accountsState(cfg, { watcherRunning: out.watcher.running }));
  const rules = await rulesSummary();
  out.rules = rules.error ? { file: RULES_PATH, error: rules.error } : { file: rules.file, total: rules.total, enabled: rules.enabled, running: rules.running };
  const q = rules.quietHours || { enabled: false };
  out.quietHours = { enabled: q.enabled === true, ...(q.enabled ? { start: String(q.start || '18:00'), end: String(q.end || '08:00') } : {}), now: inQuietHours(q) };
  out.sending = sendAllowed();
  out.mcpRegistration = { checked: false, see: 'claude mcp get daywatch' };
  out.log = WATCH_LOG;
  return { out, service: d, config: cfg };
}

export async function status(ctx) {
  if (ctx.positionals.length) throw new Error('usage: daywatch status [--json]');
  boundKeychainReads(CREDENTIAL_CHECK_MS);
  const { out: st, service, config } = await gather();
  if (ctx.asJson) return printJson(st);
  const { bold, dim, green, yellow, red } = painters(ctx);
  const { serviceLine } = await import('./service.js');
  // (every row printed through shownText: each value in it cleaned, src/safe-text.js)
  const row = (k, v) => say`${ctx.dim(k.padEnd(13))}${oneLine(v)}`;
  const ago = (t) => { if (!t) return dim('never'); const ms = Date.now() - Date.parse(t); const txt = agoText(Date.parse(t)); return ms < 120e3 ? green(txt) : ms < 600e3 ? shown`${txt}` : yellow(txt); };

  row('daywatch:', shown`${st.daywatch.version || dim('unknown')} ${dim(`${st.daywatch.bin} (node ${st.daywatch.node})`)}`);
  row('Home:', st.home);
  const w = st.watcher;
  if (w.running) {
    const since = w.since ? shown`, since ${hhmm(Date.parse(w.since))} ${dim(`(${agoText(Date.parse(w.since))})`)}` : '';
    const other = w.version && w.version !== st.daywatch.version ? shown` ${yellow(`— it is ${w.version}`)}: ${bold(w.how === 'service' ? 'daywatch service restart' : 'start it again')}` : '';
    row('Watcher:', shown`${green('●')} running ${w.how === 'service' ? 'as the service' : 'in a terminal'} (pid ${w.pid})${since}${other}`);
  } else {
    row('Watcher:', shown`${yellow('○')} not running${w.socket ? ` (its socket is ${w.socket})` : ''} — ${bold(st.service.installed ? 'daywatch service restart' : 'daywatch service install')} ${dim('(or daywatch watch in a terminal)')}`);
  }
  row('Service:', serviceLine(ctx, service));
  if (st.settingsError) row('Settings:', shown`${red('✖')} ${st.settingsError} — ${bold('daywatch doctor')}`);
  row('Last check:', ago(st.lastCheck));
  if (!st.accounts.length && !st.settingsError) row('Accounts:', shown`${yellow('none')} — ${bold('daywatch setup')}`);
  for (const a of st.accounts) {
    const push = a.push === 'connected' ? green('●') : a.push === 'reconnecting' ? yellow('○') : dim('○');
    const pushWord = a.push ? `push ${a.push}` : 'push —';
    row('Account:', shown`${push} ${bold(a.name)} ${dim(a.provider)} ${a.where || ''}  ${dim('checked')} ${ago(a.lastCheck)} ${dim(`· ${pushWord}`)}`);
    if (a.signIn.paused) {
      const paused = Date.parse(a.signIn.retryAt) > Date.now() ? `checks paused until ${hhmm(Date.parse(a.signIn.retryAt))}` : 'paused, tried again at the next check';
      row('', shown`${red('✖')} sign-in rejected since ${hhmm(Date.parse(a.signIn.since))} (${a.signIn.failures}×): ${paused}${w.running ? '' : ' (when the watcher last ran)'} — ${dim(signInHint({ ...config.accounts[a.name], name: a.name }))}`);
    }
  }
  const r = st.rules;
  row('Rules:', r.error ? shown`${red('✖')} rules.yaml does not parse (${r.error}) — ${bold('daywatch doctor')}` : r.file ? shown`${r.enabled} enabled of ${r.total}, ${r.running} run something (exec, webhook, wake)  ${dim(r.file)}` : dim('none (daywatch rules add)'));
  const q = st.quietHours;
  row('Quiet hours:', q.enabled ? shown`${q.now ? yellow('now') : 'not now'} ${dim(`(${q.start}–${q.end})`)}` : dim('off'));
  row('Sending:', st.sending ? shown`${yellow('on')}: the MCP server's agents may send mail ${dim('(daywatch mcp allow-send off)')}` : shown`${green('off')}: agents write drafts only ${dim('(daywatch mcp allow-send on)')}`);
  row('MCP:', dim(`registration with Claude Code not checked here (it would run claude): claude mcp get daywatch`));
  row('Log:', st.log);
}

// --- doctor ---------------------------------------------------------------------

/** Whether node `version` (x.y.z) satisfies `engines` (">=22", ">=22.5.0"): { ok, want }. Anything else is not judged (ok). */
export function nodeSatisfies(version, engines) {
  const m = /^\s*>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(String(engines || ''));
  if (!m) return { ok: true, want: String(engines || '') };
  const want = [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
  const have = String(version).replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) { if ((have[i] || 0) !== want[i]) return { ok: (have[i] || 0) > want[i], want: `>=${want.join('.')}` }; }
  return { ok: true, want: `>=${want.join('.')}` };
}

export async function doctor(ctx) {
  const { bold, dim, green, yellow } = ctx;
  if (ctx.positionals.length) throw new Error('usage: daywatch doctor [--connect]');
  // (a Keychain read that waits on a prompt nobody answers is given up: KEYCHAIN_TIMEOUT, said as needing attention)
  boundKeychainReads(CREDENTIAL_CHECK_MS);
  let failures = 0;
  // the printers clean every piece they are given (shownText: settings, names, paths, what a server said), so that no
  // check can forget to; `extra` is printed dimmed after the label, `fix` under it
  const ok = (label, extra = '') => say` ${green('✓')} ${oneLine(label)}${extra ? dim(shown`  ${extra}`) : ''}`;
  const bad = (label, fix) => { failures++; say` ${yellow('✗')} ${oneLine(label)}`; if (fix) say`   ${dim('fix:')} ${oneLine(fix)}`; };
  const note = (label, extra = '') => say` ${dim('•')} ${oneLine(label)}${extra ? dim(shown` ${extra}`) : ''}`;
  const lines = (list) => { for (const l of list) say`     ${dim(l)}`; };
  say(bold('daywatch doctor\n'));

  // node, against package.json's engines
  const pkg = readJson(new URL('../../package.json', import.meta.url));
  const n = nodeSatisfies(process.versions.node, pkg.engines?.node);
  if (n.ok) ok(`node ${process.versions.node}`, `daywatch needs ${n.want}`);
  else bad(`node ${process.versions.node} is older than daywatch needs (${n.want})`, `install node ${n.want.replace('>=', '')} or later, then daywatch service install (if the service is set up)`);

  // the home and its permissions
  let homeOk = false;
  if (!fs.existsSync(HOME_DIR)) note(`${HOME_DIR} is not there yet`, '(made by daywatch setup)');
  else {
    try { checkHome(); homeOk = true; ok(`home ${HOME_DIR}`, 'yours alone'); } catch (e) {
      const fix = /chmod 700/.test(e.message) ? `chmod 700 ${HOME_DIR}` : `use a folder of your own (DAYWATCH_HOME picks another)`;
      bad(e.message.replace(/ Fix it with: chmod 700 .*$/, ''), fix);
    }
  }

  // the settings
  let cfg = null;
  if (!fs.existsSync(CONFIG_PATH)) bad('no settings yet', `daywatch setup (or daywatch microsoft-login) adds an account to ${CONFIG_PATH}`);
  else {
    try { cfg = loadConfig(); ok('settings parse', CONFIG_PATH); } catch (e) { bad(`${CONFIG_PATH} does not parse: ${String(e.message).split('\n')[0]}`, `fix it by hand: ${CONFIG_PATH}`); }
  }

  // the secrets store
  let storeOk = true;
  if (SECRETS_FILE) {
    try { keychainList(); ok(`secrets store readable: ${SECRETS_STORE}`); } catch (e) {
      storeOk = false;
      const file = path.join(HOME_DIR, 'secrets.json');
      bad(`the secrets file cannot be read: ${e.message}`, /chmod 600/.test(e.message) ? `chmod 600 ${file}` : `fix ${file} by hand (or move it aside and store the passwords again with daywatch setup)`);
    }
  } else if (homeOk || !fs.existsSync(HOME_DIR)) {
    const { execFileSync } = await import('node:child_process');
    try {
      execFileSync('security', ['show-keychain-info'], { stdio: 'ignore', timeout: CREDENTIAL_CHECK_MS, killSignal: 'SIGKILL', env: childEnv() });
      ok('the Keychain is reachable');
    } catch (e) {
      storeOk = false;
      if (e.code === 'ETIMEDOUT' || e.signal) bad(`the Keychain did not answer within ${CREDENTIAL_CHECK_MS / 1000} s (it may be waiting for you to unlock it)`, 'run daywatch doctor at a terminal, and unlock the Keychain when macOS asks (Keychain Access)');
      else bad('the Keychain cannot be reached (locked, or access not allowed)', 'unlock it (Keychain Access) and allow daywatch\'s access when asked');
    }
  }

  // each account: its password, its sign-in app, its tokens; no secret printed, no network
  const svc = await import('../service.js');
  const d = svc.describeService();
  const serviceOurs = d.installed && d.standing === 'ours';
  const names = cfg ? accountNames(cfg) : [];
  if (cfg && !names.length) bad('no account', 'daywatch setup (or daywatch microsoft-login)');
  for (const name of names) {
    const a = { ...cfg.accounts[name], name };
    try {
      if (calendarProvider(a) === 'google') await checkGoogle(name, a, { ok, bad });
      if (a.provider === 'google') continue;
      if (storeOk) await checkPassword(name, a, { ok, bad, note, serviceOurs });
    } catch (e) {
      if (e.code !== 'KEYCHAIN_TIMEOUT') throw e;
      timedOut(`[${name}] a secret of it`, { bad });
    }
  }

  // the rules
  const rules = await rulesSummary();
  if (rules.error) bad(`rules.yaml does not parse: ${rules.error}`, `fix it by hand: daywatch rules edit (${RULES_PATH})`);
  else if (!rules.file) ok('no rules yet', 'daywatch rules add');
  else ok(`rules parse: ${rules.enabled} enabled, ${rules.running} run something (exec, webhook, wake)`, RULES_PATH);

  // the service: set up, loaded, running, and THIS daywatch
  checkService(d, await (await import('../events.js')).runningWatcher({ timeoutMs: 1500 }), svc, { ok, bad, note, lines });

  // the log folder, the cache
  const { WATCH_LOG, SERVICE_LOG } = await import('../watch-log.js');
  let logDir = null;
  try { logDir = fs.lstatSync(LOG_DIR); } catch { /* none yet */ }
  if (!logDir) note('no log folder yet', `(${LOG_DIR}: made by the service, or a woken agent)`);
  else {
    try {
      if (logDir.isSymbolicLink()) bad(`the log folder is a symbolic link: ${LOG_DIR} (daywatch writes its logs only in a folder of its own)`, `rm ${LOG_DIR} (daywatch makes the folder again)`);
      else if (typeof process.getuid === 'function' && logDir.uid !== process.getuid()) bad(`the log folder belongs to another user (uid ${logDir.uid}): ${LOG_DIR}`, `remove it, or make it yours: chown $(id -u) ${LOG_DIR}`);
      else {
        fs.accessSync(LOG_DIR, fs.constants.W_OK);
        const mode = logDir.mode & 0o777;
        if (mode & 0o077) bad(`the log folder can be read by others (mode ${mode.toString(8)}): the log holds mail subjects`, `chmod 700 ${LOG_DIR}`);
        else ok('the log folder is writable, yours alone', LOG_DIR);
      }
    } catch { bad(`the log folder cannot be written: ${LOG_DIR}`, `chmod 700 ${LOG_DIR} (and make it yours: chown $(id -u) ${LOG_DIR})`); }
    for (const [file, what] of [[WATCH_LOG, 'the watcher\'s log'], [SERVICE_LOG, 'the service\'s output file']]) {
      let st;
      try { st = fs.lstatSync(file); } catch { continue; }
      if (st.isSymbolicLink()) bad(`${what} is a symbolic link: ${file} (daywatch does not write a log through a link)`, `rm ${file} (daywatch makes it again)`);
      else if (st.mode & 0o077) bad(`${what} can be read by others (mode ${(st.mode & 0o777).toString(8)})`, `chmod 600 ${file}`);
    }
  }
  const cachePath = path.join(HOME_DIR, 'cache.db');
  if (!fs.existsSync(cachePath)) note('no mail cache yet', '(daywatch watch makes it)');
  else {
    try {
      const { cache } = await import('../core.js');
      if (!cache.openCache()) bad('cache.db is there and its key is missing from the secrets store: it cannot be read', `rm ${cachePath} (daywatch watch makes it again)`);
      else ok('the mail cache opens', cachePath);
      cache.closeCache();
    } catch (e) {
      if (e.code === 'KEYCHAIN_TIMEOUT') timedOut('the mail cache\'s key', { bad });
      else bad(`the mail cache cannot be read: ${String(e.message).split('\n')[0]}`, `rm ${cachePath} (daywatch watch makes it again)`);
    }
  }

  // the programs the watcher alerts with, and claude when a rule wakes an agent
  const { onPath, soundPlayer } = await import('../notify.js');
  if (process.platform === 'darwin') {
    for (const [prog, what] of [['osascript', 'notifications'], ['afplay', 'sounds']]) {
      if (onPath(prog)) ok(`${prog} found (${what})`);
      else bad(`${prog} is not on the PATH: no ${what}`, `it is part of macOS (/usr/bin/${prog}): put /usr/bin back on the PATH`);
    }
  } else {
    if (onPath('notify-send')) ok('notify-send found (notifications)');
    else bad('notify-send is not on the PATH: no notifications', 'install it (Debian, Ubuntu: sudo apt install libnotify-bin; Fedora: sudo dnf install libnotify)');
    if (soundPlayer()) ok(`${soundPlayer()} found (sounds)`);
    else bad('neither pw-play nor paplay is on the PATH: no sounds', 'install pipewire-utils or pulseaudio-utils (Debian, Ubuntu: sudo apt install pipewire-bin)');
  }
  if (!rules.error && rules.waking) {
    const { findClaude } = await import('./mcp.js');
    const claude = findClaude();
    if (claude) ok(`claude found, for the rules that wake an agent (${rules.waking})`, claude);
    else bad(`claude is not found, and ${rules.waking} rule(s) wake an agent`, `install Claude Code (it puts claude in ~/.local/bin), or set "claudePath" in ${CONFIG_PATH}`);
  }

  // --connect: each mail account's connection, as daywatch test checks it
  if (ctx.has('connect')) {
    if (!cfg) bad('no connection tried: no settings', 'daywatch setup');
    else {
      const { withAuthRetry } = await import('../core.js');
      const mail = mailAccountNames(cfg);
      if (!mail.length) note('no mail account to connect to');
      for (const name of mail) {
        try {
          const items = await withAuthRetry((c) => c.findInbox({ limit: 5 }), () => {}, name);
          ok(`[${name}] connects`, `${whereOf(cfg.accounts[name])}: ${items.length} newest message(s) read`);
        } catch (e) {
          if (e.code === 'KEYCHAIN_TIMEOUT') timedOut(`[${name}] its password`, { bad });
          else bad(`[${name}] does not connect: ${String(e.message).split('\n')[0]}`, `daywatch test --account ${name} (and the account's settings: daywatch setup ${name})`);
        }
      }
    }
  } else note('connections not tried', '(daywatch doctor --connect tries each mail account, as daywatch test does)');

  say();
  if (!failures) say`${green('All good.')} ${dim('daywatch status says how things run now')}`;
  else {
    say`${yellow(`${failures} thing(s) to fix.`)} Fix them, then run daywatch doctor again.`;
    process.exitCode = 1;
  }
}

/** A secret the Keychain did not give in time (CREDENTIAL_CHECK_MS: `security` ended): needs attention, with what to do. */
function timedOut(what, { bad }) {
  bad(`${what} could not be read from ${SECRETS_STORE} in time (no answer within ${CREDENTIAL_CHECK_MS / 1000} s: it may be waiting for you to allow access)`, 'run daywatch doctor at a terminal and allow access when macOS asks (Always Allow), or unlock the Keychain');
}

/** An account's password: where it comes from, and that it is there; never read from a network, never printed. */
async function checkPassword(name, a, { ok, bad, note, serviceOurs }) {
  const src = credentialsOf(a);
  const tag = `[${name}]`;
  if (src.source === 'keychain') {
    let v;
    try { v = keychainReadStrict(KEYCHAIN_SERVICE, name); } catch (e) {
      if (e.code === 'KEYCHAIN_TIMEOUT') return timedOut(`${tag} its password`, { bad });
      return bad(`${tag} its password could not be read from ${SECRETS_STORE}`, 'unlock it, and allow daywatch\'s access when asked');
    }
    if (v !== null) ok(`${tag} password in ${SECRETS_STORE}`);
    else bad(`${tag} no password in ${SECRETS_STORE}`, `daywatch setup ${name} (type it, or take it from 1Password)`);
  } else if (src.source === 'env') {
    const set = !!(src.env && process.env[src.env]);
    if (serviceOurs) bad(`${tag} its password comes from the environment variable ${src.env || '(credentials.env)'}, which the service is not given (it runs with PATH, DAYWATCH_HOME and DAYWATCH_SECRETS only)`, `keep it in ${SECRETS_STORE} or 1Password instead (daywatch setup ${name}), or run the watcher where ${src.env || 'it'} is set (daywatch watch)`);
    else if (set) ok(`${tag} password from the environment variable ${src.env}`, 'set here');
    else bad(`${tag} the environment variable ${src.env || '(credentials.env)'} is not set here`, `set it where daywatch runs, or keep the password in ${SECRETS_STORE} (daywatch setup ${name})`);
  } else if (isOnePassword(src)) {
    const { opInstalled, parseRef } = await import('../onepassword.js');
    if (opInstalled()) ok(`${tag} the 1Password CLI (op) is found`);
    else bad(`${tag} its password is in ${passwordSource(a)}, and the 1Password CLI (op) is not found`, 'install the 1Password CLI (brew install 1password-cli), or name it with DAYWATCH_OP_BIN');
    if (src.password) {
      try { parseRef(src.password); ok(`${tag} ${passwordSource(a)}: a secret reference`, 'not read here: daywatch doctor --connect, or daywatch test, reads it'); } catch { bad(`${tag} its credentials.password is not a secret reference (op://vault/item/password)`, `daywatch setup ${name}`); }
    } else if (src.item) ok(`${tag} ${passwordSource(a)}, named by its title`, 'rewritten to a reference by IDs on its next read');
    else bad(`${tag} no secret reference is set (credentials.password)`, `daywatch setup ${name}`);
    if (src.source === '1password-service') {
      const { serviceTokenStored } = await import('../credentials.js');
      if (serviceTokenStored()) ok(`${tag} a 1Password service account token is stored`);
      else bad(`${tag} no 1Password service account token is stored`, 'daywatch op-token set');
    }
    if (keychainRead(KEYCHAIN_SERVICE, name) === null) note(`${tag} no password cached from 1Password yet (the first read keeps one)`);
  } else if (src.source === 'microsoft') {
    const { microsoftApp } = await import('../sign-in-apps.js');
    if (microsoftApp()) ok(`${tag} a Microsoft sign-in app is set up`);
    else bad(`${tag} signs in with Microsoft, and no Microsoft sign-in app is set up`, 'daywatch app microsoft --client-id <application id> (README: "Bring your own sign-in app")');
    let t = null;
    try { t = keychainReadStrict(KEYCHAIN_SERVICE, `microsoft:${name}`); } catch (e) {
      if (e.code === 'KEYCHAIN_TIMEOUT') return timedOut(`${tag} its Microsoft sign-in`, { bad });
      return bad(`${tag} its Microsoft sign-in could not be read from ${SECRETS_STORE}`, 'unlock it, and allow daywatch\'s access when asked');
    }
    if (t) ok(`${tag} signed in with Microsoft`);
    else bad(`${tag} not signed in with Microsoft`, 'daywatch microsoft-login');
  } else {
    bad(`${tag} credentials.source "${src.source}" is not one of ${CREDENTIAL_SOURCES.join(', ')}`, `daywatch setup ${name}`);
  }
}

/** A Google calendar account: the sign-in app (with its secret) and the account's tokens. */
async function checkGoogle(name, a, { ok, bad }) {
  const tag = `[${name}]`;
  const { googleApp } = await import('../sign-in-apps.js');
  const app = googleApp();
  if (!app) bad(`${tag} a Google calendar, and no Google sign-in app is set up`, 'daywatch app google --client-id <id>.apps.googleusercontent.com --client-secret-stdin (README: "Bring your own sign-in app")');
  else if (!app.clientSecret) bad(`${tag} the Google sign-in app has no client secret stored (Google asks for it)`, `daywatch app google --client-id ${app.clientId} --client-secret-stdin`);
  else ok(`${tag} a Google sign-in app is set up`);
  const { googleAccessOf, accessWords } = await import('../google-signin.js');
  const g = googleAccessOf(name);
  if (g.state === 'signed-in' || g.state === 'calendar-only') ok(`${tag} signed in to Google (${accessWords(g)})`);
  else bad(`${tag} Google: ${accessWords(g)}`, `daywatch google-login ${name}`);
}

/**
 * The service: set up, loaded, running, answering, and this daywatch's; standing aside for a watcher in a terminal;
 * failing to start again and again (what it printed shown). Not set up is no fault: the watcher may run in a terminal.
 */
function checkService(d, w, svc, { ok, bad, note, lines }) {
  if (!d.installed) return note('the service is not set up (daywatch service install runs the watcher in the background)');
  if (d.standing === 'elsewhere') return note(`the service set up on this computer runs on another home (${d.runs.home}); daywatch service install sets it up for this one`);
  if (d.standing === 'unknown') return bad(`the service: ${d.why}`, `daywatch service install sets it up as this daywatch's (${d.file})`);
  if (!d.current) bad(`the service is not this daywatch: ${d.why}`, 'daywatch service install (it is set up again as this one, and started)');
  else ok(`the service is set up as this daywatch`, d.file);
  const terminal = w?.kind === 'daywatch' && !w.service && w.pid !== d.pid;
  if (!d.loaded) bad(`the service is set up and not loaded (${d.manager} does not hold it)`, 'daywatch service install');
  else if (!d.running && d.stoodAside) {
    const words = `the service is installed, not running: it stood aside for a watcher started in a terminal at ${whenOf(d.stoodAside.watcherSince || d.stoodAside.at)}`;
    if (terminal) note(`${words}; that one runs now (pid ${w.pid}): once it is stopped, daywatch service restart brings the service back`);
    else bad(`${words}, and nothing watches now`, 'daywatch service restart');
  } else if (!d.running && d.failingRepeatedly) bad(`the service fails to start, again and again (${d.state || 'stopped'}${d.lastExit !== undefined ? `, last exit ${d.lastExit}` : ''}${d.starts ? `, started ${d.starts} times` : d.restarts ? `, started again ${d.restarts} times` : ''}${d.result === 'start-limit-hit' ? `, and ${d.manager} stopped trying` : ''}): what it printed is below`, `fix what it says (often: daywatch service install, after an upgrade or a move), then daywatch service restart${svc.host.managerLog ? ` (${svc.host.managerLog})` : ''}`);
  else if (!d.running) bad(`the service is loaded and not running (${d.state || 'stopped'}${d.lastExit !== undefined ? `, last exit ${d.lastExit}` : ''})`, `daywatch service restart (daywatch logs says why it stopped${svc.host.managerLog ? `; ${svc.host.managerLog}` : ''})`);
  else if (w?.kind === 'daywatch' && w.pid === d.pid) ok(`the service runs (pid ${d.pid}) and its watcher answers`);
  else bad(`the service runs (pid ${d.pid}) and its watcher does not answer on the events socket`, 'daywatch logs (what it says), then daywatch service restart');
  // what the service manager caught of its output (node failing to start the watcher): its size; its last lines when it does not run
  const outFile = svc.wanted().log;
  let size = null;
  try { const st = fs.lstatSync(outFile); if (st.isFile()) size = st.size; } catch { /* none yet */ }
  if (size !== null) {
    note(`what the service printed itself: ${outFile}, ${sizeText(size)}`, size ? '(daywatch logs shows it)' : '(empty)');
    if (!d.running && size) {
      const tail = svc.logTail(10, outFile);
      if (tail.length) lines(tail);
    }
  }
  const linger = svc.host.lingerNote();
  if (linger) note(linger);
  const unfit = svc.unfitToStay();
  if (unfit) note(unfit);
}

/** A size in bytes, in a few characters. */
const sizeText = (n) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
/** When, in a few characters (as status says it). */
const whenOf = (iso) => { const t = Date.parse(iso); if (!Number.isFinite(t)) return 'an unknown time'; const d = new Date(t); return d.toDateString() === new Date().toDateString() ? hhmm(t) : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hhmm(t)}`; };

// --- logs -----------------------------------------------------------------------

const splitLines = (t) => (t ? t.split('\n').filter((l, i, all) => l !== '' || i < all.length - 1) : []);
/**
 * The last `n` lines of the log, with the file before it (watch.log.1) when it holds fewer; each read without following
 * a link. `text`: what the log itself holds, read already (from the descriptor -f goes on with).
 */
function lastLines(file, n, { before = true, text } = {}) {
  let lines = splitLines(text === undefined ? readLog(file) : text);
  if (before && lines.length < n) lines = [...splitLines(readLog(`${file}.1`)), ...lines];
  return lines.slice(-n);
}

export const DEFAULT_LOG_LINES = 40;

export async function logs(ctx) {
  const { dim, green, yellow, bold } = ctx;
  if (ctx.positionals.length) throw new Error('usage: daywatch logs [-f] [--lines N] [--service]');
  const raw = ctx.flag('lines');
  if (raw !== null && !/^\d{1,6}$/.test(raw)) throw new Error('--lines is a number of lines (1 to 999999)');
  const n = raw === null ? DEFAULT_LOG_LINES : Math.max(1, Number(raw));
  const { WATCH_LOG, SERVICE_LOG } = await import('../watch-log.js');
  const onlyService = ctx.has('service');
  if (onlyService && ctx.has('follow')) throw new Error('-f follows the watcher\'s log (watch.log): daywatch logs --service shows what the service printed itself, once');
  const outLines = lastLines(SERVICE_LOG, n, { before: false });
  if (onlyService) {
    if (!outLines.length) return say(dim(`the service printed nothing itself (${SERVICE_LOG} is empty or not there)`));
    for (const l of outLines) say(l);
    return;
  }
  const exists = (f) => { try { fs.lstatSync(f); return true; } catch { return false; } };
  if (!exists(WATCH_LOG) && !outLines.length) throw new Error(`there is no log yet at ${WATCH_LOG}: the service writes it (daywatch service install); daywatch watch in a terminal prints its log there instead`);
  const paint = (l) => {
    const t = safeText(l);
    const m = /^(\[[^\]]+\])\s?(.*)$/.exec(t);
    const ts = m ? dim(m[1]) : null;
    const rest = m ? m[2] : t;
    const body = /MATCH \[/.test(rest) ? green(bold(rest)) : /woke agent/.test(rest) || /error|failed|rejected|not started|stopped by/i.test(rest) ? yellow(rest) : rest;
    return ts ? shown`${ts} ${body}` : shown`${body}`;
  };
  // -f: the tail and where following starts are taken from the same open descriptor (nothing written between the two
  // is lost); without -f the log is read once
  const follow = ctx.has('follow');
  let fd = null;
  let ino = null;
  let pos = 0;
  let decoder = new StringDecoder('utf8');
  let partial = '';
  let text;
  if (follow) {
    try { fd = openLog(WATCH_LOG, fs.constants.O_RDONLY); } catch { fd = null; }
    if (fd !== null) {
      ino = fs.fstatSync(fd).ino;
      const r = readLogFd(fd);
      text = r.text;
      pos = r.size;
    } else text = null;
  }
  for (const l of lastLines(WATCH_LOG, n, { text })) say(paint(l));
  // what the service manager caught of the process's own output (node failing to start the watcher), after it
  if (outLines.length) {
    say(dim(`— what the service printed itself, as its manager caught it (${SERVICE_LOG}):`));
    for (const l of outLines) say(yellow(l));
  }
  if (!follow) return;

  // what is added, as it comes. The file is read through a descriptor kept open: at a rotation (a new file under the
  // name), what was appended to the old one since the last read is read to its end first, then the new one from its
  // start; every line once, in order.
  const open = () => {
    try { fd = openLog(WATCH_LOG, fs.constants.O_RDONLY); } catch { fd = null; return; }
    ino = fs.fstatSync(fd).ino;
    pos = 0;
    decoder = new StringDecoder('utf8');
  };
  const feed = (chunk) => {
    const parts = (partial + chunk).split('\n');
    partial = parts.pop();
    for (const l of parts) say(paint(l));
  };
  /** What the open file holds past `pos`, read to its end (from its start again when it was cut short in place). */
  const drain = () => {
    if (fd === null) return;
    const { size } = fs.fstatSync(fd);
    if (size < pos) { pos = 0; partial = ''; }
    const buf = Buffer.alloc(64 * 1024);
    while (pos < size) {
      const got = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      if (!got) break;
      pos += got;
      feed(decoder.write(buf.subarray(0, got)));
    }
  };
  const tick = () => {
    try { drain(); } catch { /* read again at the next tick */ }
    let st;
    try { st = fs.lstatSync(WATCH_LOG); } catch { return; } // (gone for a moment: the old one is kept until a new one is there)
    if (fd !== null && st.ino === ino) return;
    if (fd !== null) {
      try { drain(); } catch { /* as it is */ }
      feed(decoder.end());
      if (partial) { say(paint(partial)); partial = ''; }
      try { fs.closeSync(fd); } catch { /* closed */ }
    }
    open();
    try { drain(); } catch { /* read again at the next tick */ }
  };
  const timer = setInterval(tick, 300);
  await new Promise((resolve) => {
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { clearInterval(timer); resolve(); });
  });
}
