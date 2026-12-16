// The MCP server's commands: `daywatch mcp [--full]` (the server itself, src/mcp-server.js, started by an agent: the
// restricted set of tools unless --full), `daywatch mcp allow-send on|off|status` (mcp.allowSend in config.json, so
// that nobody has to edit JSON: turning it on is confirmed at a terminal), `daywatch mcp attach-from add|rm|list`
// (mcp.attachFrom in config.json: the folders, beyond the ordinary ones, add_attachment takes a file from), and
// `daywatch install-mcp` (the full server registered with Claude Code for the person, and mcp.json written).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CONFIG_PATH, MCP_CONFIG_PATH, checkHome, childEnv, initConfig, updateConfig } from '../config.js';
import { ATTACH_SETTING, attachFolders, attachFromSetting, checkAttachFolder } from '../attachment-path.js';
import { FULL_FLAG, MCP_SERVER_NAME, SEND_SETTING, carriedEnv, selfCommand, sendAllowed, setSendAllowed, writeMcpConfig } from '../mcp-config.js';
import { safeText, printJson, shown, say, put, putErr } from '../safe-text.js';

const USAGE = `usage: daywatch mcp [${FULL_FLAG}] | daywatch mcp allow-send on|off|status | daywatch mcp attach-from add|rm|list [<folder>]`;
const PERMITS = 'agents using daywatch\'s MCP server (yours, not one the watcher wakes) may then send mail, and send invitations, meeting updates and cancellations, and answers to invitations, when you ask them to';

export async function mcp(ctx) {
  const { bold, dim, green, yellow } = ctx;
  const sub = ctx.positional(0);
  if (!sub) {
    const odd = [...ctx.options.keys()].find((k) => k !== 'full');
    if (odd) throw new Error(`the server takes no option but ${FULL_FLAG}: ${USAGE}`);
    if (ctx.options.has('full') && ctx.options.get('full') !== true) throw new Error(`${FULL_FLAG} takes no value: ${USAGE}`);
    if (process.stdin.isTTY) throw new Error('daywatch mcp is an MCP server, spoken to on stdin and stdout by an agent, not at a terminal: register it with Claude Code with daywatch install-mcp');
    checkHome(); // (a home others can write in: not served from)
    const { runMcpServer } = await import('../mcp-server.js');
    // the full set only when asked by name (install-mcp's registration); anything else gets the restricted one
    return runMcpServer({ full: ctx.options.get('full') === true });
  }
  if (sub === 'attach-from') return attachFrom(ctx);
  if (sub !== 'allow-send') throw new Error(`unknown mcp subcommand "${safeText(sub).slice(0, 40)}" — ${USAGE}`);
  const what = ctx.positional(1) || 'status';
  if (!['on', 'off', 'status'].includes(what) || ctx.positionals.length > 2) throw new Error(USAGE);
  const odd = [...ctx.options.keys()].find((k) => k !== 'json');
  if (odd) throw new Error(`--${odd} is not an option of daywatch mcp allow-send`);
  // (the confirmation below keeps sending from being turned on by accident, or by a script with no terminal; it does
  // not stand against a program that already runs commands as the person: that one could edit config.json itself. A
  // mail-woken agent has no shell and the restricted server, and no MCP tool writes config.json.)

  if (what === 'status') {
    const on = sendAllowed();
    if (ctx.asJson) return printJson({ allowSend: on, file: CONFIG_PATH });
    return say(on ? shown`${yellow('sending on')}: ${PERMITS} ${dim(`(${SEND_SETTING} in ${CONFIG_PATH})`)}` : shown`${green('sending off')}: agents write drafts only ${dim(`(${SEND_SETTING} in ${CONFIG_PATH}; daywatch mcp allow-send on)`)}`);
  }
  if (what === 'off') {
    const changed = setSendAllowed(false);
    return say`${green('✓')} sending off: agents write drafts only ${dim(changed ? `(${SEND_SETTING}: false in ${CONFIG_PATH}; a running server follows within a second)` : '(it was off)')}`;
  }
  if (sendAllowed()) return say(dim(`sending was on already (${SEND_SETTING} in ${CONFIG_PATH})`));
  // turned on only by the person, at a terminal: not by an agent running a command
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`turning sending on is confirmed at a terminal (there is none here): run daywatch mcp allow-send on in a terminal, or set "mcp": { "allowSend": true } in ${CONFIG_PATH} yourself`);
  say`With sending on, ${PERMITS}.`;
  const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try { answer = (await rl.question(`  Turn sending on? ${dim('[y/N]')} `)).trim(); } finally { rl.close(); }
  if (!/^y(es)?$/i.test(answer)) return say(dim('nothing was changed: sending stays off'));
  setSendAllowed(true);
  say`${green('✓')} sending on ${dim(`(${SEND_SETTING}: true in ${CONFIG_PATH}; a running server follows within a second)`)} — ${bold('daywatch mcp allow-send off')} turns it off`;
}

/**
 * `daywatch mcp attach-from add|rm|list [<folder>]`: mcp.attachFrom in config.json, the folders (beyond the ordinary
 * ones: src/attachment-path.js ATTACH_FOLDERS) add_attachment may take a file from. A folder added is checked as it is
 * when read (checkAttachFolder) and kept as its absolute path; one removed is named as it was added (or by the same
 * folder under another name).
 */
async function attachFrom(ctx) {
  const { dim, green, yellow } = ctx;
  const what = ctx.positional(1) || 'list';
  const usage = 'usage: daywatch mcp attach-from add <folder> | rm <folder> | list [--json]';
  if (!['add', 'rm', 'list'].includes(what)) throw new Error(usage);
  if (what === 'list' ? ctx.positionals.length > 2 : ctx.positionals.length !== 3) throw new Error(usage);
  const odd = [...ctx.options.keys()].find((k) => k !== 'json');
  if (odd) throw new Error(`--${odd} is not an option of daywatch mcp attach-from`);

  if (what === 'list') {
    const listed = attachFromSetting();
    const ordinary = attachFolders({ extra: [] }).map((f) => f.dir);
    const yours = listed.map((dir) => ({ dir, refused: checkAttachFolder(dir) }));
    if (ctx.asJson) return printJson({ ordinary, attachFrom: yours.map(({ dir, refused }) => ({ dir, used: !refused, ...(refused ? { why: refused } : {}) })), file: CONFIG_PATH });
    say`Folders add_attachment takes a file from (not a hidden file or folder in them, not daywatch's own folder):`;
    for (const dir of ordinary) say`  ${safeText(dir)}`;
    for (const { dir, refused } of yours) say(refused ? shown`  ${yellow(dir)} ${dim(`(not used: ${refused})`)}` : shown`  ${dir} ${dim('(yours)')}`);
    return say(dim(`  add one: daywatch mcp attach-from add <folder> (${ATTACH_SETTING} in ${CONFIG_PATH})`));
  }
  const dir = path.resolve(ctx.positional(2));
  const same = (a, b) => { try { const x = fs.statSync(a); const y = fs.statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return false; } };
  if (what === 'add') {
    const why = checkAttachFolder(dir);
    if (why) throw new Error(`${safeText(dir)} cannot be a folder files are attached from: ${why}. Nothing was changed`);
    initConfig();
    const added = updateConfig((raw) => {
      const mcp = raw.mcp && typeof raw.mcp === 'object' && !Array.isArray(raw.mcp) ? raw.mcp : {};
      const list = Array.isArray(mcp.attachFrom) ? mcp.attachFrom : [];
      if (list.some((d) => typeof d === 'string' && (d === dir || same(d, dir)))) return false;
      raw.mcp = { ...mcp, attachFrom: [...list, dir] };
    }) !== false;
    return say(added ? shown`${green('✓')} files may be attached from ${safeText(dir)} ${dim(`(${ATTACH_SETTING} in ${CONFIG_PATH}; a running server uses it at its next attachment)`)}` : dim(`${safeText(dir)} was listed already (${ATTACH_SETTING} in ${CONFIG_PATH})`));
  }
  let removed = false;
  if (fs.existsSync(CONFIG_PATH)) {
    removed = updateConfig((raw) => {
      const list = Array.isArray(raw.mcp?.attachFrom) ? raw.mcp.attachFrom : [];
      const kept = list.filter((d) => !(typeof d === 'string' && (path.resolve(d) === dir || same(d, dir))));
      if (kept.length === list.length) return false;
      raw.mcp = { ...raw.mcp, attachFrom: kept };
    }) !== false;
  }
  if (!removed) throw new Error(`${safeText(dir)} is not one of the folders you added (daywatch mcp attach-from list)`);
  say`${green('✓')} files are no longer attached from ${safeText(dir)} ${dim(`(${ATTACH_SETTING} in ${CONFIG_PATH})`)}`;
}

/** An executable file, or null. */
const executable = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile() ? p : null; } catch { return null; } };

/** Claude Code's command line: config.json's claudePath, ~/.local/bin/claude (its installer's), else the PATH's; or null. */
export function findClaude() {
  let configured = null;
  try { configured = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))?.claudePath; } catch { /* none */ }
  if (typeof configured === 'string' && configured) return executable(configured);
  const local = executable(path.join(os.homedir(), '.local', 'bin', 'claude'));
  if (local) return local;
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const p = executable(path.join(dir, 'claude'));
    if (p) return p;
  }
  return null;
}

/** An argument as a shell reads it back: as it is when plain, else in single quotes. */
const shellWord = (a) => (/^[\w./:=@%+,-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);
const shellLine = (argv) => argv.map(shellWord).join(' ');

/**
 * What `claude mcp get <name>` shows of a registration with the person's scope, as the `claude mcp add` arguments that
 * make it again; null when it cannot be read so (another scope, not stdio, a shape not known). Its Args line is the
 * arguments joined with spaces, which cannot be split back reliably (a path may hold a space): only a daywatch
 * registration's own shape is read, `<absolute path ending in daywatch.js> mcp [--full]`, whose path is then all that
 * comes before " mcp". Anything else is not guessed at.
 */
export function registrationFrom(text, name) {
  const lines = String(text || '').split('\n');
  const field = (k) => { const l = lines.find((x) => x.trimStart().startsWith(`${k}:`)); return l == null ? null : l.slice(l.indexOf(':') + 1).trim(); };
  const scope = field('Scope');
  const type = field('Type');
  const command = field('Command');
  if (!scope || !/^user\b/i.test(scope) || (type && type !== 'stdio') || !command) return null;
  const m = /^(\/.*\/daywatch\.js) (mcp(?: --full)?)$/.exec(field('Args') || '');
  if (!m) return null;
  const args = [m[1], ...m[2].split(' ')];
  const env = [];
  const at = lines.findIndex((x) => x.trim() === 'Environment:');
  if (at >= 0) {
    for (const l of lines.slice(at + 1)) {
      const m = /^\s{3,}([A-Za-z_][\w]*)=(.*)$/.exec(l);
      if (!m) break;
      env.push('-e', `${m[1]}=${m[2]}`);
    }
  }
  return ['mcp', 'add', '--scope', 'user', name, ...env, '--', command, ...args];
}

/**
 * The full server registered with Claude Code for every project of the person (`claude mcp add --scope user`), as
 * this daywatch runs it (`mcp --full`), with this home. mcp.json written too. Added first: only when claude says one
 * of that name already exists is that one read (`claude mcp get`). One read in daywatch's own shape (registrationFrom)
 * is removed and the new one added; should that second add fail, the person is told that the earlier one was removed
 * and given the command that brings it back. One that cannot be read so is left alone, and the person told how to look
 * at it and how to replace it deliberately (--replace: removed and replaced, with no command to bring it back, since
 * none can be made from what was read; what claude said of it is shown first).
 */
export async function installMcp(ctx) {
  const { bold, dim, green } = ctx;
  if (ctx.positionals.length) throw new Error('usage: daywatch install-mcp [--replace]');
  const claude = findClaude();
  if (!claude) throw new Error('the Claude Code command line (claude) was not found (not claudePath of config.json, not ~/.local/bin/claude, not on the PATH): install it first, then run daywatch install-mcp again. Nothing was changed');

  const wrote = writeMcpConfig({ log: (l) => say(dim(`  ${l}`)) });
  say`${green('✓')} ${MCP_CONFIG_PATH} ${dim(wrote === 'written' ? '(written: the settings file a woken agent is started with)' : '(up to date)')}`;

  const { command, args } = selfCommand({ full: true });
  const env = Object.entries(carriedEnv()).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const add = ['mcp', 'add', '--scope', 'user', MCP_SERVER_NAME, ...env, '--', command, ...args];
  /** claude run with `argv` → { ok, status, out, err } (its output kept, its error output passed on too). */
  const run = (argv, { quiet = false } = {}) => {
    try {
      const out = execFileSync(claude, argv, { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(), timeout: 60_000, encoding: 'utf8' });
      return { ok: true, out, err: '' };
    } catch (e) {
      const err = String(e.stderr || '');
      if (!quiet && err) putErr(err);
      return { ok: false, out: String(e.stdout || ''), err, status: e.status != null ? `exit status ${e.status}` : e.code || e.signal || 'error' };
    }
  };
  const said = (r) => { if (r.out) put(r.out); };

  let r = run(add, { quiet: true });
  if (!r.ok && !/already exists/i.test(r.err + r.out)) {
    if (r.err) putErr(r.err);
    throw new Error(`claude mcp add did not succeed (${r.status}): nothing was registered, and nothing was removed`);
  }
  if (r.ok) said(r);
  else {
    // one of that name is there already (at any version or place): read what it is, then replace it
    const got = run(['mcp', 'get', MCP_SERVER_NAME], { quiet: true });
    const previous = got.ok ? registrationFrom(got.out, MCP_SERVER_NAME) : null;
    if (!previous) {
      // not daywatch's shape (another program, another scope, not readable): not removed unless asked by name
      if (!ctx.has('replace')) {
        throw new Error(`a server named "${MCP_SERVER_NAME}" is already registered with Claude Code, with a configuration daywatch does not recognise: nothing was changed. Look at it with:\n  ${shellWord(claude)} mcp get ${MCP_SERVER_NAME}\nTo replace it with this daywatch's (it is removed, and cannot be put back from here), run:\n  daywatch install-mcp --replace`);
      }
      say(dim(`  the "${MCP_SERVER_NAME}" registration replaced (--replace), as claude mcp get showed it:`));
      say(dim(safeText(got.ok ? got.out : got.err || got.out || `(claude mcp get did not succeed: ${got.status})`).replace(/^/gm, '    ').trimEnd()));
    }
    const removed = run(['mcp', 'remove', '--scope', 'user', MCP_SERVER_NAME]);
    if (!removed.ok) throw new Error(`a "${MCP_SERVER_NAME}" MCP server is registered already, and claude mcp remove did not succeed (${removed.status}): the earlier registration is kept, unchanged`);
    r = run(add);
    if (!r.ok) {
      const restore = `${shellWord(claude)} ${shellLine(previous || add)}`;
      throw new Error(`claude mcp add did not succeed (${r.status}) after the earlier "${MCP_SERVER_NAME}" registration was removed: there is none now. ${previous ? 'To put the earlier one back, run' : 'The earlier one (replaced with --replace) cannot be put back from here: what claude mcp get showed of it is above. To register this one, run'}:\n  ${restore}`);
    }
    said(r);
  }
  say`${green('✓')} registered the MCP server "${MCP_SERVER_NAME}" with Claude Code for all your projects (the full set of tools: ${FULL_FLAG}):`;
  say(dim(`  ${claude} ${shellLine(add)}`));
  say`  Sending stays off unless you turn it on: ${bold('daywatch mcp allow-send on')} ${dim('(agents write drafts only until then)')}`;
  say`  To undo: ${bold(`claude mcp remove --scope user ${MCP_SERVER_NAME}`)}`;
}
