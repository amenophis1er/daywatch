// daywatch's MCP server as other programs start it, and the one setting it reads live.
//
// `daywatch mcp` serves the RESTRICTED set of tools by default: no sending (whatever mcp.allowSend says), no file of
// this computer read or written, no rule changed (src/mcp-server.js). The full set is served only when it is started
// with FULL_FLAG (`daywatch mcp --full`), which `daywatch install-mcp` writes into the person's own registration with
// Claude Code, and nothing else does.
//
// mcp.json (in daywatch's home, readable by the person alone) says what a woken agent is started with: one server,
// "daywatch", started as this daywatch is (this node, this bin, by their absolute paths) with `mcp` and nothing else
// (never FULL_FLAG), with DAYWATCH_HOME (and DAYWATCH_SECRETS) when they are set. It is written for the person's
// information: the agent itself is given the same settings INLINE (src/wake.js: `claude -p --mcp-config '<JSON>'
// --strict-mcp-config`), built in memory by mcpSettings(), so that no file is read again by name after a check.
// `daywatch watch` writes it at start when it is missing or says something else (another install, another node,
// another home); `daywatch install-mcp` too; and before each wake when it does not match (checkMcpConfig).
//
// mcp.allowSend (config.json, default false): whether the full server may send mail or tell other people (send_draft,
// invitations, meeting updates and cancellations, answers to invitations). Read again at every point a tool would do
// so; a file that cannot be read at that moment (being rewritten, broken) is "not allowed". No MCP tool writes
// config.json.

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CONFIG_PATH, MCP_CONFIG_PATH, ensureDirs, initConfig, updateConfig } from './config.js';
import { withFileLock } from './file-lock.js';
import { writeWhole } from './write-whole.js';

/** The server's name: its tools are mcp__daywatch__<tool> to Claude Code. */
export const MCP_SERVER_NAME = 'daywatch';
/** The argument of `daywatch mcp` that serves the full set of tools (the person's own agent; never a woken one). */
export const FULL_FLAG = '--full';
/** The environment variables of daywatch's own that a server started elsewhere must be given to read this home. */
const CARRIED = ['DAYWATCH_HOME', 'DAYWATCH_SECRETS'];
/** The setting, as it is named to the person. */
export const SEND_SETTING = 'mcp.allowSend';

// The RESTRICTED set (`daywatch mcp` without FULL_FLAG; all a woken agent is allowed, src/wake.js): an allow-list, by
// name. The tools that read, and the tools that write a draft's text; nothing that sends, deletes, marks, changes the
// calendar, reads or writes a file of this computer, or changes a rule. A tool added to mailcore later is not in it
// until it is named here.
/** The restricted set's tools that read. */
export const RESTRICTED_READ_TOOLS = Object.freeze(['list_accounts', 'list_unread', 'search_mail', 'read_message', 'get_thread', 'awaiting_reply', 'list_calendars', 'list_events', 'get_event', 'free_busy', 'find_free_slots', 'list_rules', 'next_event']);
/** The restricted set's tools that write a draft's text (a draft only: update_draft is checked to be given one). */
export const RESTRICTED_DRAFT_TOOLS = Object.freeze(['draft_reply', 'draft_reply_all', 'compose_draft', 'update_draft']);
/** The whole restricted set. */
export const RESTRICTED_TOOLS = Object.freeze([...RESTRICTED_READ_TOOLS, ...RESTRICTED_DRAFT_TOOLS]);

/** This daywatch's server: the node running it and its bin, by their real absolute paths; `full`: with FULL_FLAG. */
export function selfCommand({ full = false } = {}) {
  return { command: process.execPath, args: [fs.realpathSync(fileURLToPath(new URL('../bin/daywatch.js', import.meta.url))), 'mcp', ...(full ? [FULL_FLAG] : [])] };
}

/** DAYWATCH_HOME and DAYWATCH_SECRETS as they are set here (absolute: a server starts in another folder). */
export function carriedEnv() {
  const out = {};
  for (const k of CARRIED) if (process.env[k]) out[k] = k === 'DAYWATCH_HOME' ? path.resolve(process.env[k]) : process.env[k];
  return out;
}

/** The settings a woken agent is given, inline, and what mcp.json holds: the server for it (the restricted set: no FULL_FLAG). */
export function mcpSettings() {
  const { command, args } = selfCommand();
  return { mcpServers: { [MCP_SERVER_NAME]: { command, args, env: carriedEnv() } } };
}

/**
 * Why mcp.json does not say what a woken agent is given, or null when it does: a regular file (not a link), the person's
 * own and readable by them alone, that parses as exactly what mcpSettings() says (one server, this daywatch, `mcp`
 * and nothing else, this home).
 */
export function checkMcpConfig() {
  let st;
  try { st = fs.lstatSync(MCP_CONFIG_PATH); } catch { return `there is no MCP settings file at ${MCP_CONFIG_PATH}`; }
  if (!st.isFile()) return `${MCP_CONFIG_PATH} is not a regular file`;
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return `${MCP_CONFIG_PATH} is not yours`;
  if (st.mode & 0o077) return `${MCP_CONFIG_PATH} is readable or writable by others`;
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf8')); } catch { return `${MCP_CONFIG_PATH} does not parse`; }
  if (!isDeepStrictEqual(parsed, mcpSettings())) return `${MCP_CONFIG_PATH} does not name this daywatch's server alone, as it is started for a woken agent`;
  return null;
}

/**
 * mcp.json written when it does not pass checkMcpConfig(): whole (src/write-whole.js), under its lock. A link or
 * something else at its place is replaced, and `log` told so. → 'written' or 'unchanged'.
 */
export function writeMcpConfig({ log = () => {} } = {}) {
  ensureDirs();
  const want = JSON.stringify(mcpSettings(), null, 2) + '\n';
  return withFileLock(MCP_CONFIG_PATH, () => {
    if (checkMcpConfig() === null) return 'unchanged';
    const { replaced } = writeWhole(MCP_CONFIG_PATH, want, { mode: 0o600 });
    if (replaced) log(`${MCP_CONFIG_PATH} was ${replaced}: replaced by the MCP settings file`);
    return 'written';
  });
}

/** Whether mcp.allowSend is on now: config.json read as it is this moment; unreadable or anything but true is off. */
export function sendAllowed() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))?.mcp?.allowSend === true; } catch { return false; }
}

/** mcp.allowSend set (config.json made when there is none), under the config's lock. → whether it changed. */
export function setSendAllowed(on) {
  initConfig();
  return updateConfig((raw) => {
    const mcp = raw.mcp && typeof raw.mcp === 'object' && !Array.isArray(raw.mcp) ? raw.mcp : {};
    if ((mcp.allowSend === true) === on && raw.mcp === mcp) return false;
    raw.mcp = { ...mcp, allowSend: on };
  }) !== false;
}
