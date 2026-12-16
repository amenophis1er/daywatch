#!/usr/bin/env node
// daywatch — mail and calendar from the command line, on mailcore.
//
// Each command is one entry of COMMANDS: its name (and aliases), how it is used, a line about it, and the function
// that runs it. `help` is made from the same list, so a command added there is listed. The mail, calendar, rules,
// events, MCP and interactive inbox commands are in src/commands/ (mail.js, calendar.js, rules.js, events.js, mcp.js, ui.js: its interface in src/ui/), given `ctx`: the options and arguments as parsed, and the
// colours. daywatch alone (no argument, or only options: daywatch --live) is the inbox at a glance.

import fs from 'node:fs';
import {
  CONFIG_PATH, DEFAULT_CONFIG, ACCOUNT_DEFAULTS, DEFAULT_ACCOUNT, KEYCHAIN_SERVICE, SECRETS_STORE, SECRETS_FILE,
  ensureDirs, initConfig, loadConfig, updateConfig, accountNames, getAccount, keychainHas, keychainSet, keychainDelete,
  calendarProvider, CREDENTIAL_SOURCES, credentialsOf, isOnePassword, passwordSource } from '../src/config.js';
import { CALENDAR_OPTIONS } from '../src/commands/calendar.js';
import { RULES_OPTIONS } from '../src/commands/rules.js';
import { EVENTS_OPTIONS } from '../src/commands/events.js';
import { whereOf } from '../src/commands/shared.js';
import { safeText, printJson, shown, oneLine, joinShown, say, warn, put, paint as paintText } from '../src/safe-text.js';

// --- output helpers -----------------------------------------------------------

const cmd = process.argv[2];
// as typed (a secret given as an argument is refused from these); daywatch alone with options (daywatch --live): all of them
let args = process.argv.slice(3);

/** A standalone -h or --help, wherever it stands: help, and nothing else runs (never taken for an option's value). */
const HELP = (a) => a === '-h' || a === '--help';

const MANY = 'many';
const OPTIONAL = 'optional';

/**
 * Options and the other arguments, told apart once for every command, by the options it declares (`known`: name →
 * whether it takes a value: false a switch, true a value, MANY a value that may be given again (each one kept),
 * OPTIONAL a switch that may take a value; `shorts`: a letter → the switch it stands for). An option not declared, a
 * value missing or one given to a switch stops the command before anything runs. A value is the next argument unless that starts with "-" (then: --name=value);
 * "--" ends the options.
 */
function parseArgs(list, known = {}, command = '', shorts = {}) {
  const positionals = [];
  const options = new Map();
  const who = command ? `daywatch ${command}` : 'daywatch'; // ('': daywatch alone, the inbox)
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--') { positionals.push(...list.slice(i + 1)); break; }
    if (HELP(a)) continue;
    if (!a.startsWith('-') || a === '-') { positionals.push(a); continue; }
    // a one-letter switch a command declares (logs -f): the switch it stands for
    if (!a.startsWith('--') && a.length === 2 && Object.hasOwn(shorts, a[1]) && known[shorts[a[1]]] === false) { options.set(shorts[a[1]], true); continue; }
    // a negative number: no line of a listing (they are numbered from 1), no option either
    if (/^-\d+$/.test(a)) throw new Error(`"${a.slice(0, 12)}" is not an option of ${who}, nor a line of a listing (lines are numbered from 1)`);
    if (!a.startsWith('--')) throw new Error(`"${a.slice(0, 2)}" is not an option of ${who} (${who} --help)`);
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    const shown = `--${name.slice(0, 40)}`; // (an option's name only: a value is never repeated, it may be a secret)
    if (!Object.hasOwn(known, name)) throw new Error(`${shown} is not an option of ${who} (${who} --help)`);
    if (!known[name]) {
      if (eq > 0) throw new Error(`${shown} takes no value`);
      options.set(name, true);
    } else if (known[name] === OPTIONAL && eq < 0) {
      const v = list[i + 1];
      if (v !== undefined && !v.startsWith('-')) { options.set(name, v); i++; } else options.set(name, true);
    } else {
      let v;
      if (eq > 0) {
        v = a.slice(eq + 1);
        if (!v) throw new Error(`${shown} needs a value`);
      } else {
        v = list[i + 1];
        if (v === undefined || v.startsWith('-')) throw new Error(`${shown} needs a value (one starting with "-": ${shown}=<value>)`);
        i++;
      }
      if (known[name] === MANY) options.set(name, [...(options.get(name) || []), v]);
      else options.set(name, v);
    }
  }
  return { positionals, options };
}
// set by the dispatch below, from the command's declared options
let positionals = [];
let options = new Map();
let asJson = args.includes('--json');
let useColor = process.stdout.isTTY && !process.env.NO_COLOR && !asJson;

// a colour applied to a cleaned piece (src/safe-text.js): a Shown, printed as it is by say and warn
const paint = (code, s) => paintText(useColor, code, s);
const dim = (s) => paint('2', s);
const bold = (s) => paint('1', s);
const green = (s) => paint('32', s);
const yellow = (s) => paint('33', s);
const cyan = (s) => paint('36', s);
const red = (s) => paint('31', s);

/** The value of an option (--name value, --name=value), or null; of one given again, the last. */
function flag(name) {
  const v = options.get(name);
  const last = Array.isArray(v) ? v[v.length - 1] : v;
  return typeof last === 'string' && last ? last : null;
}
/** Every value of an option that may be given again, in order. */
const flagAll = (name) => { const v = options.get(name); return Array.isArray(v) ? v : typeof v === 'string' ? [v] : []; };
/** Whether a switch (or an option) was given. */
const has = (name) => options.has(name);
/** The i-th argument that is not an option, or null. */
const positional = (i = 0) => positionals[i] ?? null;

/** What a command of src/commands/ is given: its options and arguments as parsed, and the colours. */
const ctx = {
  get positionals() { return positionals; },
  get options() { return options; },
  get asJson() { return asJson; },
  flag, flagAll, has, positional, paint, dim, bold, green, yellow, cyan, red
};
/** A command of src/commands/<file>.js, loaded when it runs. */
const lazy = (file, fn) => async () => (await import(`../src/commands/${file}.js`))[fn](ctx);

// --- the commands ---------------------------------------------------------------

// the options of the commands that list and read mail
const LISTING = { account: true, json: false, ids: false, live: false };
const SEARCH = {
  ...LISTING, from: true, subject: true, text: MANY, to: true, 'from-me': false, since: true, until: true,
  attachments: false, days: true, unread: false, folder: true, limit: true
};
const BODY = { body: true, markdown: false, md: false, html: false, send: false, account: true };

/**
 * daywatch alone: not a command of the list (nothing to type after daywatch), the first line of the help. It takes the
 * options of a listing of the inbox (daywatch --live, daywatch --unread --account work), given right after daywatch;
 * a first word that is not an option is a command, or an unknown one.
 */
const INBOX = { name: '', usage: '', about: 'the inbox at a glance: the 15 newest messages across accounts', options: { ...LISTING, unread: false, limit: true }, run: lazy('mail', 'inbox'),
  details: 'daywatch [--unread] [--limit N] [--account A] [--live] [--ids] [--json]: the newest messages of the inbox (15 by default),\n  from the local cache while daywatch watch keeps it current; --live asks the server · then: daywatch read 1' };

const COMMANDS = [
  // options: the ones the command knows, each → whether it takes a value (MANY: again and again; OPTIONAL: may)
  { name: 'list', usage: 'list [--unread] [--folder F] [--limit N] [--account A]', about: 'the newest messages of a folder (the inbox by default), across accounts', options: { ...LISTING, unread: false, folder: true, limit: true }, run: lazy('mail', 'list'),
    details: 'folders: inbox (default), junk, sent, drafts, trash, archive · --ids shows each full id, --json the messages as JSON · the inbox comes from the local cache while daywatch watch keeps it current; --live asks the server' },
  { name: 'search', usage: 'search [--from X] [--subject Y] [--text Z]... [--to X] [--from-me] [--since D] [--until D] [--attachments] [--days N] [--unread] [--folder F] [--limit N] [--account A]', about: 'find messages (--text: subject and body; --attachments: only mail with files)', options: SEARCH, run: lazy('mail', 'search') },
  { name: 'read', usage: 'read N | <id> | --from X [--subject Y] [--plain] [--account A]', about: 'read a message of the last listing (or by id), or the newest one matching', options: { ...SEARCH, plain: false }, run: lazy('mail', 'read'),
    details: 'N: line N of the last listing, as a bare number (daywatch read 1; an unquoted #1 is a comment to the shell)\n  the HTML body as text, links numbered [n] and listed at the end (--plain: the mail\'s own text body) · --json the whole message' },
  { name: 'thread', usage: 'thread N | <id> | --subject S [--days 14] [--account A]', about: 'every message of a thread (Inbox and Sent), oldest first', options: { account: true, json: false, ids: false, subject: true, days: true }, run: lazy('mail', 'thread') },
  { name: 'awaiting', usage: 'awaiting [--days 28] [--account A] [--no-cc] [--since D] [--limit N]', about: 'threads where the last word is theirs and I never answered', options: { account: true, json: false, ids: false, days: true, 'no-cc': false, since: true, limit: true }, run: lazy('mail', 'awaiting') },
  { name: 'attachments', aliases: ['save'], usage: 'attachments N | <id> [--save [DIR]] [--only NAME]', about: 'list a mail\'s attachments / save them (DIR: ~/Downloads by default) (alias: save)', options: { account: true, json: false, save: OPTIONAL, only: true }, run: lazy('mail', 'attachments') },
  { name: 'compose', usage: 'compose --to a@b[,c@d] --subject S [--cc ...] [--body "..."] [--markdown|--html] [--attach F]... [--inline IMG]... [--send]', about: 'a new mail: a draft by default, sent with --send (body: --body or stdin)', options: { ...BODY, to: true, cc: true, subject: true, attach: MANY, inline: MANY }, run: lazy('mail', 'compose'),
    details: '--inline embeds an image in an HTML body, as <img src="cid:FILENAME"> · nothing is sent without --send · a send whose outcome is not known says "may have been sent: check Sent" and exits 4 (1: not sent) · a draft the mail server refuses ("this is not a draft", or a server that keeps no draft flag) is said, exits 1 and is not tried again' },
  { name: 'reply', usage: 'reply N | <id> [--all] [--body "..."] [--markdown|--html] [--send]', about: 'reply (or reply-all): a draft by default, sent with --send (body: --body, stdin, or $EDITOR)', options: { ...BODY, all: false }, run: lazy('mail', 'reply') },
  { name: 'calendar', aliases: ['cal'], usage: 'calendar [agenda | calendars | show | create | update | delete | accept | tentative | decline | freebusy | free] …', about: 'the agenda (today → +7 days) and the events (alias: cal; daywatch calendar --help)', options: CALENDAR_OPTIONS, run: lazy('calendar', 'calendar'),
    details: `daywatch calendar [--days N | --from D --to D] [--calendar NAME|email] [--limit N]   the agenda (today → +7 days)
  daywatch calendar calendars [--mailbox a@b]       your calendars (--mailbox: is that person's calendar shared with you?)
  daywatch calendar show N | <id>                   one event in full (attendees, responses, body)
  daywatch calendar create --subject S --start D [--end D | --duration 30m] [--location L] [--body B] [--attendees a,b] [--optional c] [--all-day] [--reminder N] [--show-as S] [--calendar C] [--send]
  daywatch calendar update N | <id> [--subject S] [--start D] [--end D | --duration 30m] [--location L] [--body B] [--reminder N] [--show-as S] [--attendees a,b] [--all-day] [--send]
  daywatch calendar delete N | <id> [--send]        remove it (--send: sends the cancellations of a meeting)
  daywatch calendar accept|tentative|decline N | <id> [--message M] [--send]
  daywatch calendar freebusy a@b[,c@d] [--from D --to D] [--interval 30]   who is busy when (anyone in the organisation)
  daywatch calendar free a@b[,c@d] [--duration 30m] [--days 5] [--from D] [--to D] [--hours 9-18] [--weekends] [--tentative-ok] [--max N]   common free slots
  N: line N of the last agenda, as a bare number (calendar show 1; an unquoted #1 is a comment to the shell)
  --account A on each; --json; --ids on the agenda and calendars
  dates: 2026-10-22 14:00, "tomorrow 9am", friday, +2d
  nothing is mailed to anyone without --send: with it, create with --attendees invites them, update and delete of a meeting
  tell its attendees, accept/tentative/decline answer the organiser; without it the change is made on your calendar only and
  who was not told is said (--no-notify, accepted as before, changes nothing) · a send whose outcome is not known exits 4` },
  { name: 'ui', aliases: ['tui'], usage: 'ui [--account A]', about: 'the interactive inbox and agenda, live while the watcher runs (needs a terminal; alias: tui)', options: { account: true }, run: lazy('ui', 'ui'),
    details: `the inbox across accounts (a: one account, then the next), unread marked; / search · u unread only · r read/unread · R refresh
  enter reads a message (its HTML as text, links numbered): t its thread · r reply · a reply-all, written in $EDITOR and saved as a
  draft, its recipients read back · S sends that draft, once confirmed · o opens a link (http and https only), once confirmed
  · s saves the attachments in ~/Downloads (nothing is opened) · u marks it unread · j/k the next and previous
  c the agenda: d 7/30 days/today · a which calendar · enter an event: y accept, t tentative, n decline (each tells the organizer,
  once confirmed) · m a chime on new mail · Ctrl-Z suspends · q quits
  a confirmation shows everything (every recipient's address, the organizer's, a link's site then its whole address), scrolled
  to its end when long; only Enter confirms, Esc or any other key cancels, and keys in its first half second are dropped
  live while daywatch watch runs (new mail and calendar changes appear by themselves); without it, read from the servers every
  30 s and on R, and the status line says so · the status line shows each account as daywatch status does (no server asked)` },
  { name: 'watch', usage: 'watch', about: 'the watcher, in the foreground: new mail and the calendar checked, rules applied, events published', options: { service: false }, run: watch,
    details: `one per home (a second one stops at once) · Ctrl-C stops it
  keeps the local mail cache current, applies rules.yaml (daywatch rules), alerts, and publishes events (daywatch events)
  in the background: daywatch service install (the service runs daywatch watch --service: its log in logs/watch.log, and it
  yields to a watcher already running, exiting 0, and stays stopped: daywatch status says so; daywatch service restart)` },
  { name: 'service', usage: 'service install|remove|restart|status', about: 'the watcher as a background service, from login on (launchd / systemd)', options: { json: false }, run: lazy('service', 'service'),
    details: `daywatch service install       set it up as this daywatch, for this home, and start it (one there is replaced); says it
                                 runs only once its watcher answered on the events socket, else exits 1 with the log's last lines
  daywatch service restart       started again, and confirmed the same way
  daywatch service remove        stopped and removed (the settings, the secrets and the logs are kept)
  daywatch service status [--json]   how it stands (also in daywatch status)
  macOS: ~/Library/LaunchAgents/com.daywatch.watch.plist · Linux: ~/.config/systemd/user/daywatch-watch.service
  restarted only when it fails (30 s apart); a watcher in a terminal for this home is refused at install` },
  { name: 'logs', usage: 'logs [-f] [--lines N] [--service]', about: 'the watcher\'s log as the service writes it (the last 40 lines; -f follows)', options: { follow: false, lines: true, service: false }, shorts: { f: 'follow' }, run: lazy('status', 'logs'),
    details: `logs/watch.log in daywatch's home, rotated at 5 MB (three earlier files kept: watch.log.1 …); after it, when it
  is not empty, logs/service.log: what the service printed itself (node failing to start the watcher), as launchd or
  systemd caught it, cut to its last 64 KB at each start · --service shows that one alone
  every line made safe to print (a mail's subject is in it); colours only at a terminal
  on Linux, what systemd itself says of the service: journalctl --user -u daywatch-watch.service` },
  { name: 'rules', usage: 'rules [add | rm | enable | disable | edit | quiet] …', about: 'the watcher\'s rules (rules.yaml): alerts, quiet hours, what a match sets off', options: RULES_OPTIONS, run: lazy('rules', 'rules'),
    details: `daywatch rules [--json]                         the rules and the quiet hours
  daywatch rules add --name N --senders "a,b" [--subjects "x,y"] [--sound alarm|chime|ding|message] [--no-notify] [--wake [--model M]] [--disabled] [--account A]
  daywatch rules rm|enable|disable <N|name>
  daywatch rules edit                             rules.yaml in $EDITOR (a webhook, a command: written there; see the README)
  daywatch rules quiet on|off [--start HH:MM] [--end HH:MM]
  a running daywatch watch uses a change at its next check` },
  { name: 'events', usage: 'events [--json] | events --wait [--after N] [--timeout S] [--all] [--account A] [--rule R] [--types T,T] | events cursor', about: 'what daywatch watch publishes: live, or the next event (exit 0 = one, 3 = timeout)', options: EVENTS_OPTIONS, run: lazy('events', 'events'),
    details: `daywatch events [--json]                        every event, live (newmail, match, wake, stream, calendar, reminder…)
  daywatch events --wait [--after N] [--timeout 600] [--all] [--account A] [--rule R] [--types newmail,reminder,calendar] [--json]
                                                  waits for the next event (mail that hit a rule, by default; --all: any new mail) and exits:
                                                  0 with one, 3 on a timeout with none; prints {events, cursor} as JSON with --json or without a terminal
  daywatch events cursor                          the latest cursor (re-arm with --after <cursor>: nothing is missed)` },
  { name: 'mcp', usage: 'mcp [--full] | mcp allow-send on|off|status | mcp attach-from add|rm|list [<folder>]', about: 'the MCP server for agents (stdio; started by the agent) / whether it may send mail / where it attaches files from', options: { json: false, full: false }, run: lazy('mcp', 'mcp'),
    details: `daywatch mcp                                    the MCP server "daywatch" on stdin and stdout, restricted: an allow-list of the tools
                                                  that read and that write a draft's text; nothing sends, deletes, marks, changes the
                                                  calendar, reaches a file of this computer or changes a rule (a woken agent's)
  daywatch mcp --full                             the full set: also sending (while allowed), attachments, the alerting rules changed
                                                  (what install-mcp registers for your own agent)
  daywatch mcp allow-send on|off|status [--json]  mcp.allowSend in config.json (off by default): whether the full server may send mail
                                                  and invitations, meeting updates and answers; on is confirmed at a terminal
  daywatch mcp attach-from add|rm <folder>        mcp.attachFrom in config.json: a folder add_attachment may take a file from, beyond
  daywatch mcp attach-from list [--json]          Documents, Downloads, Desktop, Pictures, Movies, Music, Videos and Public
  reading is open, writing makes drafts; register the server with Claude Code: daywatch install-mcp` },
  { name: 'install-mcp', usage: 'install-mcp [--replace]', about: 'register the MCP server with Claude Code (all your projects), and write mcp.json', options: { replace: false }, run: lazy('mcp', 'installMcp'),
    details: `runs claude mcp add --scope user daywatch -- <node> <this daywatch> mcp --full; an earlier "daywatch" that claude
  says exists is replaced when it is a daywatch registration it can read back (if the new one then fails, the command
  that restores the earlier one is printed); one it does not recognise is left alone, and this stops, saying how to
  look at it (claude mcp get daywatch) · --replace: replace that one all the same (it cannot be restored from here)
  undo: claude mcp remove --scope user daywatch` },
  { name: 'setup', usage: 'setup [name]', about: 'add or edit an account (ews, imap, jmap, caldav or google)', options: {}, run: setup },
  { name: 'accounts', usage: 'accounts [rm <name>] [--json]', about: 'list the accounts / remove one, with its passwords and sign-ins', options: { json: false }, run: accounts },
  { name: 'test', usage: 'test [--account A]', about: 'connection check (every mail account by default)', options: { account: true }, run: test },
  { name: 'status', usage: 'status [--json]', about: 'how things stand: the watcher, the service, each account, the rules (no server asked)', options: { json: false }, run: lazy('status', 'status') },
  { name: 'doctor', usage: 'doctor [--connect]', about: 'check the whole setup and say what to fix (--connect: also each account\'s connection)', options: { connect: false }, run: lazy('status', 'doctor'),
    details: 'one line per check, with the command or step that fixes what is not fine; exit 1 when something needs fixing · no password is printed, and no server is asked unless --connect' },
  { name: 'op-token', usage: 'op-token set | clear | status', about: 'a 1Password service account\'s token (set reads it from stdin or a hidden prompt, never an argument)', options: {}, run: opToken },
  { name: 'app', usage: 'app [google --client-id ID [--client-secret-stdin] | microsoft --client-id ID | rm google|microsoft]', about: 'the Google or Microsoft app you registered for signing in (see the README)', options: { 'client-id': true, 'client-secret-stdin': false, json: false }, run: app },
  { name: 'google-login', usage: 'google-login <account> [--no-open]', about: 'sign in to Google for a Google calendar account (browser, PKCE)', options: { 'no-open': false }, run: googleLogin },
  { name: 'microsoft-login', usage: 'microsoft-login [--label X] [--port N] [--no-open]', about: 'add a Microsoft 365 / Outlook.com mailbox, or sign one in again', options: { label: true, port: true, 'no-open': false }, run: microsoftLogin },
  { name: 'version', aliases: ['--version', '-v'], usage: 'version', about: 'which daywatch this is (also --version)', run: version },
  { name: 'help', aliases: ['--help', '-h'], usage: 'help', about: 'this list (also --help)', run: help }
];

function help() {
  const col = 44;
  const lines = [INBOX, ...COMMANDS].map((c) => (c.usage.length < col
    ? `  ${bold('daywatch')} ${c.usage.padEnd(col)}${dim(c.about)}`
    : `  ${bold('daywatch')} ${c.usage}\n  ${' '.repeat(col + 9)}${dim(c.about)}`));
  say`${bold('daywatch')} — mail and calendar from the command line

${lines.join('\n')}

  Options:  ${dim('--account NAME on the mail and calendar commands (with several accounts, listings merge all of them)')}
            ${dim('--json (machine-readable output), --ids (full ids); a bare number N (read 1) is line N of the last listing')}
            ${dim('daywatch alone takes --unread, --limit N, --live, --account, --ids and --json, as list does')}
  Settings: ${dim(CONFIG_PATH)}
  Secrets:  ${dim(SECRETS_STORE)}`;
}

/** One command's help: `daywatch <command> --help` (or -h, anywhere among its arguments) runs nothing else. */
function commandHelp(c) {
  say`${bold('daywatch')} ${c.usage}\n  ${c.about}${c.details ? `\n\n  ${c.details}` : ''}`;
}

/** The watcher in the foreground (src/watch.js), until Ctrl-C; --service: as the service runs it (src/service.js). */
async function watch() {
  if (positionals.length) throw new Error('usage: daywatch watch');
  await (await import('../src/watch.js')).runWatch({ service: has('service') });
}

async function version() {
  say((await import('../src/version.js')).VERSION);
}

// --- setup --------------------------------------------------------------------

const SETUP_PROVIDERS = ['ews', 'imap', 'jmap', 'caldav', 'google'];

async function setup() {
  if (!process.stdin.isTTY) throw new Error(`setup needs a terminal to ask questions (stdin is not one): run it in a terminal, or write the account into ${CONFIG_PATH} by hand (see the README)`);
  ensureDirs();
  const cfg = fs.existsSync(CONFIG_PATH) ? loadConfig() : { ...DEFAULT_CONFIG, accounts: {} };
  const names = accountNames(cfg);
  let name = positional();

  say`${bold('daywatch setup')}${dim(' — press Enter to keep the [default], type - to clear it\n')}`;
  const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q, def) => { const a = (await rl.question(`  ${q}${def ? dim(` [${def}]`) : ''}: `)).trim(); return a === '-' ? '' : a || def || ''; }; // "-" clears a default
  let acct, password = null;
  try {
    if (!name) {
      if (names.length) say(dim('  existing accounts: ' + names.join(', ') + ' — name one to edit it, or a new name to add one'));
      name = await ask('Account name', names.length ? names[0] : DEFAULT_ACCOUNT);
    }
    if (!/^[\w.-]+$/.test(name)) throw new Error('account names are letters, digits, . _ - only');
    const existing = cfg.accounts[name] || {};
    if (credentialsOf(existing).source === 'microsoft') throw new Error(`"${name}" signs in with Microsoft: sign it in again with daywatch microsoft-login, or remove it with daywatch accounts rm ${name}`);
    const provider = (await ask('Provider (ews = Exchange/OWA, imap = any IMAP mailbox, jmap = Fastmail or another JMAP server, caldav = iCloud/Fastmail/CalDAV calendar, google = Google Calendar)', existing.provider || 'imap')).toLowerCase();
    if (!SETUP_PROVIDERS.includes(provider) || !ACCOUNT_DEFAULTS[provider]) throw new Error(`unknown provider "${provider}" — use ${SETUP_PROVIDERS.join(', ')} (a Microsoft 365 or Outlook.com mailbox: daywatch microsoft-login)`);
    acct = { ...ACCOUNT_DEFAULTS[provider], ...existing, provider };
    delete acct.onePassword; // the older shape: its item is asked for below, as a reference
    if (provider === 'google') {
      acct.email = await ask('Google account address', existing.email);
      delete acct.credentials;
    } else {
      if (provider === 'caldav') {
        const service = (await ask('Service (icloud, fastmail, other)', existing.service || 'icloud')).toLowerCase();
        acct.service = service;
        if (service === 'other' || !['icloud', 'fastmail'].includes(service)) acct.server = await ask('CalDAV server URL (e.g. https://cloud.example.org/remote.php/dav/)', existing.server);
        acct.email = await ask('Your address on that calendar (for invitations and replies)', existing.email);
        acct.username = await ask('Sign-in name (iCloud: your Apple ID; Fastmail: your address)', existing.username || acct.email);
        say(dim('  use an app-specific password: iCloud → account.apple.com → App-Specific Passwords; Fastmail → Settings → Privacy & Security → Integrations'));
      } else if (provider === 'jmap') {
        // as an account added by hand anywhere: its address, its server's session URL, a username only when another
        acct.email = (await ask('Your email address', existing.email)).toLowerCase();
        if (!EMAIL.test(acct.email)) throw new Error(`"${acct.email}" is not an email address`);
        acct.jmap = { ...(existing.jmap || {}), session: jmapSessionOf(await ask('JMAP server (a host, or its session URL; Fastmail: https://api.fastmail.com/jmap/session)', existing.jmap?.session || String(acct.email.split('@')[1] || ''))) };
        acct.username = await ask('Login username if different from the email (blank = email)', existing.username);
        if (!acct.username) delete acct.username;
        say(dim('  the password is an API token of that server (Fastmail: Settings → Privacy & Security → Integrations → API tokens)'));
      } else if (provider === 'ews') {
        acct.host = await ask('Exchange/OWA server URL', existing.host);
        acct.username = await ask('Username (DOMAIN\\user; blank = the 1Password item\'s username)', existing.username);
      } else {
        acct.email = await ask('Your email address (login + From)', existing.email);
        acct.imap = { ...ACCOUNT_DEFAULTS.imap.imap, ...(existing.imap || {}) };
        acct.imap.host = await ask('IMAP host', existing.imap?.host || guessHost('imap', acct.email));
        acct.imap.port = Number(await ask('IMAP port (993 = TLS)', String(existing.imap?.port || 993)));
        acct.imap.secure = acct.imap.port === 993 || /^y/i.test(await ask('IMAP implicit TLS? (y/n)', acct.imap.port === 993 ? 'y' : 'n'));
        acct.smtp = { ...ACCOUNT_DEFAULTS.imap.smtp, ...(existing.smtp || {}) };
        acct.smtp.host = await ask('SMTP host (blank = drafts only, no sending)', existing.smtp?.host || guessHost('smtp', acct.email));
        if (acct.smtp.host) {
          acct.smtp.port = Number(await ask('SMTP port (587 = STARTTLS, 465 = TLS)', String(existing.smtp?.port || 587)));
          acct.smtp.secure = acct.smtp.port === 465;
        }
        acct.username = await ask('Login username if different from the email (blank = email)', existing.username);
      }
      if (provider !== 'caldav') {
        const cacheOn = /^y/i.test(await ask('Cache mail locally? (encrypted SQLite, inbox headers + new bodies; y/n)', existing.cache?.enabled === false ? 'n' : 'y'));
        acct.cache = { ...(existing.cache || {}), enabled: cacheOn };
        if (cacheOn) acct.cache.days = Number(await ask('Keep cached mail for how many days', String(existing.cache?.days || 30))) || 30;
      }
      acct.credentials = await askCredentials(ask, name, acct, credentialsOf(existing));
      if (cfg.accounts[name]) {
        // its credentials or where it signs in changed: what was noted of its reads, and a password cached from 1Password, go
        const { credIdentity, forgetCachedPassword } = await import('../src/credentials.js');
        const was = cfg.accounts[name];
        if ((isOnePassword(credentialsOf(was)) || isOnePassword(acct.credentials)) && credIdentity(was) !== credIdentity({ ...acct, name })) {
          forgetCachedPassword(name);
          say(dim('  its credentials changed: the password cached for it was dropped'));
        }
      }
      if (acct.credentials.source === 'keychain') {
        const has = keychainHas(name);
        const what = provider === 'jmap' ? 'API token' : 'Password';
        password = await askSecret(rl, has ? `${what} (blank = keep the one in ${SECRETS_FILE ? 'the secrets file' : 'the Keychain'})` : `${what} (hidden)`);
        if (!password && !has) say(yellow(`  no password stored — add it later: daywatch setup ${name}`));
      }
    }
  } finally {
    rl.close();
  }
  say();
  if (password) {
    keychainSet(name, password);
    say`✓ password stored in ${SECRETS_STORE} (account "${name}")`;
  }
  delete acct.name;
  initConfig();
  updateConfig((raw) => {
    raw.accounts = raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {};
    raw.accounts[name] = acct;
    const all = Object.keys(raw.accounts);
    if (all.length > 1 && !(raw.defaultAccount && Object.hasOwn(raw.accounts, raw.defaultAccount))) raw.defaultAccount = names[0] || name;
  });
  say('✓ wrote', CONFIG_PATH, dim(`(account "${name}")`));

  if (acct.provider === 'google') {
    const { googleApp } = await import('../src/sign-in-apps.js');
    if (!googleApp()) say`\nFirst set up your Google app: ${bold('daywatch app google --client-id <id> --client-secret-stdin')} ${dim('(README: "Bring your own sign-in app")')}`;
    say`\nThen sign in: ${bold('daywatch google-login ' + name)}`;
    return;
  }
  const src = credentialsOf(acct);
  if (isOnePassword(src)) {
    say`\nCredentials: ${passwordSource(acct)}, read with its secret reference (by IDs: renaming the item or its vault changes nothing).`;
    if (src.source === '1password') say('Enable 1Password → Settings → Developer → "Integrate with 1Password CLI".');
    else say`The service account token is kept in ${SECRETS_STORE}: ${bold('daywatch op-token set')}.`;
    say`The password is cached in ${SECRETS_STORE} (one entry per account) and read again when it is refused or older than passwordMaxAgeDays.`;
  } else if (src.source === 'env') {
    say`\nCredentials: read from ${passwordSource(acct)} of whatever runs daywatch.`;
  }
  say();
  say('Next:');
  say('  daywatch test              # check the connection (1Password asks to authorize once)');
}

/**
 * Where an account's password comes from, asked: keychain (typed next),
 * 1password / 1password-service (a secret reference pasted, or an item picked
 * from a list; stored by IDs), env (a variable's name). → its credentials.
 */
async function askCredentials(ask, name, acct, now) {
  const { resolveRef, listItems, getItem, itemRefs, isIdRef } = await import('../src/onepassword.js');
  const { serviceTokenStored, serviceToken, ENV_NAME } = await import('../src/credentials.js');
  const typed = SECRETS_FILE ? 'the secrets file' : 'the Keychain';
  say(dim(`  password from: keychain (typed now, kept in ${typed}), 1password (the 1Password app), 1password-service (a service account), env (an environment variable)`));
  const source = (await ask('Password from', now.source === 'microsoft' ? 'keychain' : now.source || 'keychain')).toLowerCase();
  if (source === 'microsoft') throw new Error('a Microsoft sign-in is added with daywatch microsoft-login');
  if (!CREDENTIAL_SOURCES.includes(source)) throw new Error(`"${source}" is not one of ${CREDENTIAL_SOURCES.filter((s) => s !== 'microsoft').join(', ')}`);
  if (source === 'keychain') return { source };
  if (source === 'env') {
    const env = await ask('Environment variable holding the password', now.env || `DAYWATCH_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_PASSWORD`);
    if (!ENV_NAME.test(env)) throw new Error(`"${env}" is not an environment variable name`);
    if (!process.env[env]) say(yellow(`  ${env} is not set here: set it where daywatch runs`));
    return { source, env };
  }
  let token = null;
  if (source === '1password-service') {
    if (!serviceTokenStored()) throw new Error('no 1Password service account token is stored: run daywatch op-token set, then setup again');
    token = serviceToken();
  }
  const kept = now.source === source && now.password ? now : null;
  say(dim('  a secret reference: in 1Password, the item → its password field → Copy Secret Reference (op://vault/item/password); ? picks an item from a list'));
  for (;;) {
    const typedRef = (await ask('Secret reference of the password', kept ? kept.password : '?')).trim();
    try {
      let item;
      let refs;
      if (!typedRef || typedRef === '?') {
        const all = (await listItems({ token })).sort((a, b) => a.title.localeCompare(b.title));
        if (!all.length) throw new Error('1Password lists no Login or Password item');
        all.forEach((it, i) => say`  ${String(i + 1).padStart(3)}. ${it.title} ${dim('(' + it.vault.name + ')' + (it.urls[0] ? '  ' + it.urls[0] : ''))}`);
        const n = Number(await ask('Item number', ''));
        const pick = all[n - 1];
        if (!pick) throw new Error('no item of that number');
        item = await getItem(pick.id, { vault: pick.vault.id, token });
        refs = itemRefs(item, { username: true });
      } else if (kept && typedRef === kept.password && isIdRef(typedRef)) {
        return kept; // unchanged
      } else {
        const r = await resolveRef(typedRef, { token });
        item = r.item;
        let username = null;
        try { username = itemRefs(item, { username: true }).username; } catch { /* a reference to a field of an item without a password */ }
        refs = { password: r.ref, ...(username ? { username } : {}) };
      }
      const out = { source, password: refs.password, label: { item: item.title, vault: item.vault.name } };
      if (refs.username) {
        const take = await ask(`Sign in with the item's username? (y/n${acct.username || acct.email ? `; n = ${acct.username || acct.email}` : ''})`, acct.username ? 'n' : 'y');
        if (/^y/i.test(take)) out.username = refs.username;
      }
      say`${green('  ✓')} 1Password "${item.title}" (${item.vault.name}) ${dim(out.password)}`;
      return out;
    } catch (e) {
      say(yellow('  ' + String(e.message).split('\n')[0]));
    }
  }
}

// readline echoes keystrokes; mute its output while a secret is typed.
async function askSecret(rl, q) {
  const out = rl.output;
  const write = out.write.bind(out);
  out.write(`  ${q}: `);
  rl.output.write = (chunk, ...rest) => (/\r?\n/.test(String(chunk)) ? write(chunk, ...rest) : true);
  try {
    return await rl.question(''); // as typed: a password's spaces are part of it
  } finally {
    rl.output.write = write;
  }
}

/**
 * A secret from a hidden prompt (a terminal) or from stdin (a pipe), exactly as given; never from an argument. With no
 * terminal, its first line without its line end (or all of it, when stdin ends first); nothing within DAYWATCH_STDIN_WAIT_MS (30 s) fails with `how`
 * (what to give), rather than wait on a stdin nobody writes to (an agent, CI).
 */
async function readSecret(prompt, how) {
  if (process.stdin.isTTY) {
    const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
    try { return await askSecret(rl, prompt); } finally { rl.close(); }
  }
  const waitMs = Number(process.env.DAYWATCH_STDIN_WAIT_MS) || 30_000;
  const stdin = process.stdin;
  return new Promise((resolve, reject) => {
    let buf = '';
    const finish = (err, value) => {
      clearTimeout(timer);
      stdin.removeAllListeners('data').removeAllListeners('end').removeAllListeners('error');
      stdin.destroy();
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`nothing came on stdin, and there is no terminal to ask in: ${how}`)), waitMs);
    stdin.setEncoding('utf8');
    // as given, but for the line's end (the delimiter, not part of it)
    stdin.on('data', (d) => { buf += d; const nl = buf.search(/\r?\n/); if (nl >= 0) finish(null, buf.slice(0, nl)); });
    stdin.on('end', () => finish(null, buf));
    stdin.on('error', (e) => finish(e));
  });
}

function guessHost(kind, email) {
  const domain = String(email || '').split('@')[1];
  return domain ? `${kind}.${domain}` : '';
}

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}$/;
const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
/** A server named by a name, not an address: not this machine, not the network it is on. */
const isNamedHost = (h) => HOST.test(h) && !h.split('.').every((l) => /^(0x[0-9a-f]+|\d+)$/i.test(l)) && !/(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(h);

/**
 * A JMAP server's session address, as typed: a host alone (mail.example.com) is its usual place,
 * https://host/.well-known/jmap; a full https address is kept as it is (Fastmail's is /jmap/session).
 */
function jmapSessionOf(typed) {
  let v = String(typed || '').trim().slice(0, 300);
  if (!v) throw new Error('the JMAP server is needed, like mail.example.com or https://api.fastmail.com/jmap/session');
  if (!/^[a-z]+:\/\//i.test(v)) v = `https://${v}`;
  let u;
  try { u = new URL(v); } catch { throw new Error('the JMAP server is an address, like https://mail.example.com/.well-known/jmap'); }
  if (u.protocol !== 'https:' || !isNamedHost(u.hostname) || u.username || u.password || u.hash) throw new Error('the JMAP server is an https address of a host, like https://mail.example.com/.well-known/jmap');
  if (u.pathname === '/' && !u.search) u.pathname = '/.well-known/jmap';
  return u.href;
}

// --- accounts -----------------------------------------------------------------

async function accounts() {
  const sub = positional(0);
  if (sub === 'rm' || sub === 'remove') {
    const name = positional(1);
    const cfg = loadConfig();
    if (!name || !Object.hasOwn(cfg.accounts, name)) throw new Error(`usage: daywatch accounts rm <name>  (configured: ${accountNames(cfg).join(', ') || 'none'})`);
    // what was kept for it goes first: its password (and its calendar's), what was noted of their reads, its
    // sign-ins; the account itself only once they are gone, so that a failure is said and a second try finishes it.
    // Under the config lock: no sign-in keeps tokens for it in between.
    const { forgetCachedPassword } = await import('../src/credentials.js');
    const { forgetMicrosoft } = await import('../src/microsoft-signin.js');
    const steps = [
      ['its password', () => forgetCachedPassword(name)],
      ['its calendar\'s password', () => forgetCachedPassword(`${name}/calendar`)],
      ['its Google sign-in', () => keychainDelete(KEYCHAIN_SERVICE, `google:${name}`)],
      ['its Microsoft sign-in', () => forgetMicrosoft(name)]
    ];
    const failed = [];
    let gone = false;
    updateConfig((raw) => {
      if (!raw.accounts || !Object.hasOwn(raw.accounts, name)) { gone = true; return false; }
      for (const [what, step] of steps) { try { step(); } catch { failed.push(what); } } // (their messages are not repeated)
      if (failed.length) return false;
      delete raw.accounts[name];
      if (raw.defaultAccount === name) delete raw.defaultAccount;
    });
    if (gone) return say(dim(`account "${name}" was removed meanwhile`));
    if (failed.length) throw new Error(`account "${name}" is kept: ${failed.join(', ')} could not be removed from ${SECRETS_STORE} (is access to it allowed?). Run daywatch accounts rm ${name} again`);
    say`${green('✓')} removed account "${name}" ${dim(`(and its passwords and sign-ins in ${SECRETS_STORE})`)}`;
    // its mail in the local cache, once it is no longer an account (a cache there is: none is made)
    try {
      const { forgetCachedMail } = await import('../src/core.js');
      if (forgetCachedMail()) say(dim(`  and its mail in the local cache`));
    } catch (e) {
      warn`${yellow('note:')} its mail is still in the local cache (${safeText(e.message).split('\n')[0]}): daywatch watch removes it when it starts`;
    }
    return;
  }
  if (sub) throw new Error('usage: daywatch accounts [rm <name>] [--json]');
  const cfg = fs.existsSync(CONFIG_PATH) ? loadConfig() : { accounts: {} };
  const names = accountNames(cfg);
  if (asJson) return printJson(names.map((n) => cfg.accounts[n]));
  if (names.length === 0) return say(dim('no accounts — run: daywatch setup (or daywatch microsoft-login)'));
  for (const n of names) {
    const a = cfg.accounts[n];
    const def = cfg.defaultAccount === n && names.length > 1 ? dim(' (default)') : '';
    const cal = calendarProvider(a);
    const calNote = cal && cal !== a.provider ? dim(`  calendar: ${cal}`) : '';
    say` ${bold(n)}${def}  ${yellow(a.provider)}  ${whereOf(a)}${a.email ? dim('  ' + a.email) : ''}${a.provider !== 'google' && credentialsOf(a).source !== 'keychain' ? dim('  password: ' + passwordSource(a)) : ''}${calNote}`;
  }
  say(dim('\nadd/edit: daywatch setup <name>   remove: daywatch accounts rm <name>'));
}

// --- test ---------------------------------------------------------------------

async function test() {
  const config = loadConfig();
  const { withAuthRetry, selectAccounts } = await import('../src/core.js');
  const names = selectAccounts(flag('account'));
  if (!names.length) return say(dim('no mail account to check — run: daywatch setup'));
  let failed = 0;
  for (const name of names) {
    const acct = config.accounts[name];
    put`[${name}] connecting to ${whereOf(acct)} (${acct.provider})... `;
    try {
      const items = await withAuthRetry(
        (c) => c.findInbox({ limit: 5 }),
        () => put`(password refused — reading it again from ${passwordSource(acct)}) `,
        name
      );
      say`${green('OK ✓')}${dim(` (${items.length} newest message(s) read)`)}`;
    } catch (e) {
      failed++;
      say`${yellow('FAILED')} — ${oneLine(String(e?.message ?? e).split(/\r?\n|\r|\u2028|\u2029/)[0])}`;
    }
  }
  if (failed) process.exitCode = 1;
}

// --- op-token -----------------------------------------------------------------

/**
 * The 1Password service account token (accounts whose credentials.source is
 * "1password-service"): `set` reads it from a hidden prompt or stdin, never
 * from the command line (other processes can read arguments); `clear`
 * removes it; alone or `status`, says whether one is stored. It is never printed.
 */
async function opToken() {
  const { setServiceToken, clearServiceToken, serviceTokenStored, OP_TOKEN_SERVICE } = await import('../src/credentials.js');
  const sub = positional(0);
  if (sub === 'set') {
    if (positionals.length > 1) throw new Error('the token is read from stdin or a hidden prompt, never from the command line: run daywatch op-token set, then paste it');
    const token = await readSecret('Service account token (hidden)', 'pipe the token in (… | daywatch op-token set), or run it in a terminal');
    if (!token) throw new Error('no token was given');
    // asked of 1Password first: a token it refuses is not kept
    const { runOp } = await import('../src/onepassword.js');
    try {
      await runOp(['whoami'], { token, timeout: 30000 });
    } catch (e) {
      if (e.code === 'TOKEN') throw new Error('1Password refused that token: nothing was stored');
      warn`${yellow('note:')} it could not be checked (${safeText(e.message).split('\n')[0]}): stored anyway`;
    }
    setServiceToken(token);
    say`${green('✓')} service account token stored in ${SECRETS_STORE} ${dim(`(service "${OP_TOKEN_SERVICE}")`)}`;
    return;
  }
  if (sub === 'clear' || sub === 'rm' || sub === 'remove') {
    say(clearServiceToken() ? shown`${green('✓')} service account token removed from ${SECRETS_STORE}` : dim('no service account token was stored'));
    // the accounts read through it keep no password it read
    const { forgetCachedPassword } = await import('../src/credentials.js');
    let cfg = null;
    try { cfg = loadConfig(); } catch { /* no config: no account */ }
    for (const n of cfg ? accountNames(cfg) : []) {
      const a = cfg.accounts[n];
      // the account's own password, and its calendar's (asked for as "<name>/calendar")
      const caches = [[n, a], ...(a.calendar && typeof a.calendar === 'object' ? [[`${n}/calendar`, a.calendar]] : [])];
      for (const [key, holder] of caches) {
        if (credentialsOf(holder).source !== '1password-service') continue;
        try {
          forgetCachedPassword(key);
          say(dim(`  the password cached for "${key}" was dropped`));
        } catch {
          warn`${yellow('  ')}the password cached for "${key}" could not be removed from ${SECRETS_STORE}: run daywatch op-token clear again`;
          process.exitCode = 1;
        }
      }
    }
    return;
  }
  if (sub && sub !== 'status') throw new Error('usage: daywatch op-token set | clear | status');
  say(serviceTokenStored() ? shown`${green('✓')} a 1Password service account token is stored in ${SECRETS_STORE}` : dim('no 1Password service account token stored — daywatch op-token set'));
}

// --- app: the person's own sign-in apps -------------------------------------------

/**
 * daywatch app                                         what is set up (ids; a secret only as "stored")
 * daywatch app google --client-id ID [--client-secret-stdin]   a Google Desktop app client; its secret from stdin or a hidden prompt
 * daywatch app microsoft --client-id ID                 a Microsoft Entra app (a public client: no secret)
 * daywatch app rm google|microsoft                     forget one, and its secret
 */
async function app() {
  const { setApp, removeApp, appStatus, APP_KINDS, APP_HELP } = await import('../src/sign-in-apps.js');
  const sub = positional(0);
  if (!sub || sub === 'status') {
    const s = appStatus();
    if (asJson) return printJson(s);
    say(s.google ? shown`${green('✓')} google     ${s.google.clientId} ${dim(s.google.secret ? '(client secret stored)' : '(no client secret stored: Google asks for one)')}` : dim('  google     not set up'));
    say(s.microsoft ? shown`${green('✓')} microsoft  ${s.microsoft.clientId}` : dim('  microsoft  not set up'));
    if (!s.google || !s.microsoft) say(dim(`\nTo register one: ${APP_HELP}`));
    return;
  }
  if (sub === 'rm' || sub === 'remove') {
    const kind = positional(1);
    if (!APP_KINDS.includes(kind)) throw new Error('usage: daywatch app rm google|microsoft');
    say(removeApp(kind) ? shown`${green('✓')} the ${kind} app was forgotten` : dim(`no ${kind} app was set up`));
    return;
  }
  if (!APP_KINDS.includes(sub)) throw new Error('usage: daywatch app [google --client-id ID [--client-secret-stdin] | microsoft --client-id ID | rm google|microsoft]');
  const clientId = flag('client-id');
  if (!clientId) throw new Error(`usage: daywatch app ${sub} --client-id ID${sub === 'google' ? ' [--client-secret-stdin]' : ''}`);
  const known = new Set(['client-id', 'json', ...(sub === 'google' ? ['client-secret-stdin'] : [])]);
  const odd = [...options.keys()].find((k) => !known.has(k));
  if (odd) throw new Error(`"--${odd.slice(0, 40)}" is not an option of daywatch app ${sub}`);
  if (positionals.length > 1) throw new Error(`daywatch app ${sub} takes no other argument (a client secret: --client-secret-stdin)`); // (not repeated: it may be one)
  let clientSecret;
  if (has('client-secret-stdin')) {
    clientSecret = await readSecret('Client secret (hidden)', `pipe the client secret in (… | daywatch app ${sub} --client-id ${clientId} --client-secret-stdin), or run it in a terminal`);
    if (!clientSecret) throw new Error('no client secret was given: nothing was changed');
  }
  const r = setApp(sub, { clientId, clientSecret });
  say`${green('✓')} ${sub} app: ${r.clientId} ${dim(`(in ${CONFIG_PATH})`)}`;
  if (r.secret === 'stored') say`${green('✓')} client secret stored in ${SECRETS_STORE}`;
  if (r.secret === 'dropped') say(yellow('  the client secret of the app before was dropped: pass --client-secret-stdin with this app\'s'));
  if (sub === 'google' && (r.secret === 'none' || r.secret === 'dropped')) say(dim('  Google asks for the client secret of a Desktop app: daywatch app google --client-id … --client-secret-stdin'));
  say(dim(`  next: daywatch ${sub}-login${sub === 'google' ? ' <account>' : ''}`));
}

// --- sign-ins -------------------------------------------------------------------

async function microsoftLogin() {
  const { signInMicrosoft } = await import('../src/microsoft-signin.js');
  const port = flag('port');
  const stop = new AbortController();
  const onInt = () => stop.abort();
  process.once('SIGINT', onInt);
  try {
    const r = await signInMicrosoft({
      label: flag('label') ?? undefined,
      port: port ?? undefined,
      signal: stop.signal,
      onUrl: (url) => {
        say`Sign in to Microsoft on this page:\n  ${bold(url)}`;
        if (port) say(dim(`  From another computer, forward the port first: ssh -L ${port}:127.0.0.1:${port} <this computer>, then open the page there.`));
        if (!port && !has('no-open')) openBrowser(url);
      }
    });
    say`${green('✓')} ${r.renewed ? 'signed in again' : 'added'}: ${bold(r.account)} ${dim(r.email)} ${dim(`(tokens in ${SECRETS_STORE})`)}`;
  } finally {
    process.off('SIGINT', onInt);
  }
}

async function googleLogin() {
  const name = positional();
  const { googleApp, noAppError } = await import('../src/sign-in-apps.js');
  if (!googleApp()) throw noAppError('google');
  const cfg = loadConfig();
  const acct = getAccount(cfg, name);
  if (calendarProvider(acct) !== 'google') throw new Error(`account "${acct.name}" is not a Google calendar account (provider: google, or an IMAP account with calendar.provider: "google")`);
  const { loginGoogle, calendar: { listCalendars } } = await import('../src/core.js');
  const { googleAccess } = await import('../src/google-signin.js');
  const t = await loginGoogle(acct.name, { open: !has('no-open'), log: (m) => say(m), email: acct.email });
  const access = googleAccess(t);
  say`${green('✓')} signed in to Google for "${acct.name}" ${dim(`(tokens in ${SECRETS_STORE})`)}`;
  say`  allowed: ${[access.calendar ? 'calendar' : '', access.contacts ? 'contacts' : ''].filter(Boolean).join(', ') || 'nothing daywatch uses'}`;
  if (!access.contacts) say`${yellow('  contacts were not allowed')}${dim(` — tick them on Google's page: daywatch google-login ${acct.name}`)}`;
  if (!access.calendar) { say`${yellow('  the calendar was not allowed')}${dim(` — tick it on Google's page: daywatch google-login ${acct.name}`)}`; return; }
  const cals = await listCalendars(acct.name);
  say`  ${cals.length} calendar(s): ${joinShown(cals.map((c) => shown`${c.name}${c.isDefault ? ' (default)' : ''}`))}`;
}

/** The browser of this computer, at a page (src/core.js: in an environment without the accounts' passwords). */
async function openBrowser(url) {
  (await import('../src/core.js')).openBrowser(url);
}

// --- dispatch -----------------------------------------------------------------

try {
  const named = cmd === undefined ? null : COMMANDS.find((c) => c.name === cmd || c.aliases?.includes(cmd));
  // daywatch alone, or followed by an option that is not a command's alias (daywatch --live): the inbox, given them all
  const command = named || (cmd === undefined || cmd.startsWith('-') ? INBOX : null);
  if (command === INBOX) args = process.argv.slice(2);
  asJson = args.includes('--json');
  const wantsHelp = args.some(HELP);
  if (!command) {
    warn`${yellow('unknown command:')} ${safeText(cmd).slice(0, 40)} ${dim('(the commands are listed below)')}`;
    help();
    process.exitCode = 1;
  } else if (command.name !== 'help' && wantsHelp) {
    commandHelp(command); // and nothing else runs
  } else if (command.name === 'help' || command.name === 'version') {
    await command.run();
  } else {
    // a secret given as an argument is refused before anything else is said of it
    if (command.name === 'app' && args.some((a) => /^--client-secret(=|$)/.test(a))) throw new Error('a client secret is read from stdin or a hidden prompt, never from the command line: pass --client-secret-stdin');
    ({ positionals, options } = parseArgs(args, command.options, command.name, command.shorts));
    asJson = options.has('json');
    useColor = process.stdout.isTTY && !process.env.NO_COLOR && !asJson;
    await command.run();
  }
} catch (e) {
  // a server's words may be in it (a calendar's name, an error's text): cleaned, or with --json escaped as JSON
  if (asJson) printJson({ error: String(e?.message ?? e) }, console.error);
  else warn(yellow('Error:'), safeText(e?.message ?? e));
  // a send whose outcome is not known (src/send-outcome.js): 4, never 1, which a script may take for "try again"
  process.exit(e?.code === 'SEND_UNKNOWN' && Number.isInteger(e.exitCode) ? e.exitCode : 1);
}
