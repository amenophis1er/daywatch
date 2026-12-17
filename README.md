# daywatch

Mail and calendar from the command line, for people who live in a terminal and for coding agents. It reads, searches
and writes mail and calendar events on Exchange, IMAP/SMTP, JMAP, CalDAV (iCloud, Fastmail), Google Calendar and
Microsoft 365 / Outlook.com accounts, through the [mailcore](https://github.com/amenophis1er/mailcore) library. A
background watcher applies your rules to new mail, an MCP server lets an agent read your mail and write drafts, and
an interactive inbox and agenda run in the terminal.

**Early days (0.x).** Everything below is here and tested, but the commands, their options, the files in
`~/.daywatch` and the MCP tools may still change from one 0.x version to the next, without a migration. Read the
release notes before upgrading, and pin a version in scripts.

- [Requirements and install](#requirements-and-install)
- [A five-minute start](#a-five-minute-start)
- [Commands](#commands)
- [Accounts and sign-in](#accounts-and-sign-in) · [Bring your own sign-in app](#bring-your-own-sign-in-app)
- [Where things are kept](#where-things-are-kept)
- [The watcher and its rules](#the-watcher-and-its-rules)
- [The MCP server](#the-mcp-server)
- [Security model](#security-model)
- [The service, status, doctor and logs](#the-service-status-doctor-and-logs)
- [The interactive inbox](#the-interactive-inbox)
- [Exit codes](#exit-codes)
- [Bugs and security problems](#bugs-and-security-problems)

## Requirements and install

Node 22 or later, on macOS or Linux.

```sh
npm install -g daywatch
```

It is developed on macOS, and its test suite runs on macOS and on Linux at each change. On Linux it uses a systemd
user unit for the service, a secrets file in place of the Keychain, and `notify-send` with PipeWire or PulseAudio
for alerts. Those parts are tested with stand-ins: on a real Linux desktop they have not yet been tried by hand, and
reports are welcome.

## A five-minute start

```sh
daywatch setup work        # add an account: the provider, the servers, where its password comes from
daywatch test              # connect to every mail account
daywatch                   # the inbox at a glance: the 15 newest messages across accounts
daywatch read 1            # line 1 of that listing, as text, its links numbered
daywatch reply 1 --body "Thanks, I will look at it today."    # a reply, saved as a draft: nothing is sent
daywatch watch             # the watcher in the foreground (Ctrl-C stops it)
```

`setup` asks its questions at a terminal: the provider (`ews`, `imap`, `jmap`, `caldav` or `google`), the
servers, and where the password comes from (the Keychain, 1Password or an environment variable). A Google calendar
or a Microsoft mailbox needs a sign-in app of your own first: see [Bring your own sign-in app](#bring-your-own-sign-in-app).

The draft is in your Drafts folder: review it in any mail client, or send it with `--send` next time. To keep the
watcher running from your login on, `daywatch service install`. `daywatch doctor` checks the whole setup and says
what to fix.

## Commands

`daywatch --help` lists them all, and `daywatch <command> --help` (or `-h`, anywhere after the command) shows one
command's usage and runs nothing else. Here they are in the order help lists them.

**Mail**

```
daywatch [--unread] [--limit N] [--live]  the inbox at a glance: the 15 newest messages across accounts
daywatch list [--unread] [--folder F] [--limit N]                 the newest messages of a folder (inbox by default)
daywatch search [--from X] [--subject Y] [--text Z]... [--to X] [--from-me] [--since D] [--until D] [--attachments] [--days N] [--unread]
daywatch read N | <id> | --from X [--subject Y] [--plain]        a message as text, its links numbered and listed
daywatch thread N | <id> | --subject S [--days 14]               every message of a thread (Inbox and Sent), oldest first
daywatch awaiting [--days 28] [--no-cc] [--since D] [--limit N]  threads where the last word is theirs and I never answered
daywatch attachments N | <id> [--save [DIR]] [--only NAME]       list a mail's attachments / save them (alias: save)
daywatch compose --to a@b --subject S [--cc …] [--body "…"] [--markdown|--html] [--attach F]... [--inline IMG]... [--send]
daywatch reply N | <id> [--all] [--body "…"] [--markdown|--html] [--send]
```

**Calendar and the interactive inbox**

```
daywatch calendar [agenda | calendars | show | create | update | delete | accept | tentative | decline | freebusy | free] …
daywatch ui [--account A]                 the interactive inbox and agenda (alias: tui), live while the watcher runs
```

**The watcher**

```
daywatch watch                            the watcher, in the foreground: one per home, Ctrl-C stops it
daywatch service install|remove|restart|status   the watcher as a background service, from login on
daywatch logs [-f] [--lines N] [--service]   the service's log (the last 40 lines; -f follows)
daywatch rules [add | rm | enable | disable | edit | quiet] …     the watcher's rules and quiet hours (rules.yaml)
daywatch events [--json] | events --wait [--after N] [--timeout S] [--all] [--account A] [--rule R] [--types T,T] | events cursor
```

**Agents**

```
daywatch mcp [--full]                     the MCP server for agents, on stdin and stdout: restricted unless --full
daywatch mcp allow-send on|off|status     whether agents may send mail (off by default; on is confirmed at a terminal)
daywatch mcp attach-from add|rm|list [<folder>]   a folder agents may attach files from, beyond Documents, Downloads…
daywatch install-mcp [--replace]          register the MCP server with Claude Code, for all your projects
```

**Accounts, sign-in and how things stand**

```
daywatch setup [name]                     add or edit an account (ews, imap, jmap, caldav or google)
daywatch accounts [rm <name>] [--json]    list the accounts / remove one, with its passwords and sign-ins
daywatch test [--account A]               connection check (every mail account by default)
daywatch status [--json]                  how things stand: the watcher, the service, each account, the rules (no server asked)
daywatch doctor [--connect]               check the whole setup and say what to fix (exit 1 when something needs fixing)
daywatch op-token set | clear | status    a 1Password service account's token (read from stdin or a hidden prompt)
daywatch app [google … | microsoft … | rm google|microsoft]   your own sign-in apps
daywatch google-login <account> [--no-open]                   sign in to Google for a Google calendar account
daywatch microsoft-login [--label X] [--port N] [--no-open]   add a Microsoft 365 / Outlook.com mailbox, or sign one in again
daywatch version                          which daywatch this is (also --version)
daywatch help                             the list of commands (also --help)
```

`N`, a bare number, is line N of the last listing (`list`, `search`, `thread`, `awaiting`, the inbox; for `calendar
show`, `update`, `delete`, `accept`…, of the last agenda): `daywatch read 1`, `daywatch calendar show 3`. The listings
number their lines `#1`, `#2`…, and `#1` is taken too, but only when quoted (`daywatch read '#1'`): unquoted, the
shell (bash, and zsh with interactive comments on) reads `#1` as the start of a comment and drops it and everything
after it, so `reply #1 --body "…"` would reach daywatch as `reply` alone. A command given no message or event says so.
0, a negative number and a number that is not whole are refused; an id always holds its account (`work:…`, as
`--ids` shows it), so a bare number is never taken for one. `reply` and the calendar's `update`, `delete`, `accept` /
`tentative` / `decline` refuse a line of a listing older than an hour (list again, or give the id); reading takes
any. `--account A` picks one account (an id or a line of a listing of another account is refused); with several,
listings merge all of them. `--json` prints what was read as JSON, `--ids` the full ids. `daywatch` alone takes the
inbox listing's options: `--unread`, `--limit N`, `--account A`, `--live`, `--ids`, `--json`.

Nothing is sent unless you say so: `compose` and `reply` save a draft in your Drafts folder, and send only with
`--send`. The calendar follows the same rule: nothing is mailed to anyone unless `--send` is given. With it,
creating an event with `--attendees` invites them, updating or deleting a meeting tells its attendees, and `accept` /
`tentative` / `decline` answer the organiser. Without it the change is made on your own calendar only, with
notification explicitly off, and one line names who was not told (`create` with attendees: they are recorded on the
event, but no invitation is sent; on Google a guest may still see it on their own Google calendar). `--no-notify`, an
older switch, is still accepted and changes nothing; with `--send` it is refused. `update --attendees` names everyone
it concerns, the attendees before and after the change, those removed said as such; `create --send` with no attendees
says there was nobody to tell (`sent: false` with `--json`).

A send is said "not sent" (exit 1) only when that is known: mailcore marks it as handing nothing over, the server
refused it in its own words (an HTTP 4xx, an SMTP refusal before it took the message, a sign-in refused), or nothing
was handed over (no connection, a timeout before the server greeted or the TLS upgrade ended, an error raised before
the request). Anything else (mailcore saying it was handed over and the answer lost, or that it cannot tell; a
timeout or a broken connection once it was on its way, an HTTP 5xx such as a gateway's 502, an error not recognised)
is said as "may have been sent: check Sent before sending again" and exits with code 4, never 1: trying again may
send it twice.

With files (`--attach`, `--inline`), `compose` saves the draft, attaches each file, then sends it with `--send`. On
IMAP and JMAP each attachment writes the draft again under a new id, and each step takes the id the one before gave
back. A draft the mail server refuses is said in plain words and exits 1, and nothing is tried again: "this is not a
draft" (it was sent, moved or changed elsewhere meanwhile: nothing was changed or sent), or "this mail server does
not keep the draft flag: drafts cannot be edited from here" (nothing was saved: write and send it from your mail app).

A body comes from `--body`, from stdin, or (for `reply`, at a terminal) from `$EDITOR` (an editor that does not exit
cleanly, or a reply left empty, saves and sends nothing). Dates read like `2026-10-22 14:00`, `tomorrow 9am`,
`friday`, `+2d`; durations like `30m`, `1h30m`.

An option a command does not know, or one missing its value, stops it before anything runs; a value that starts
with `-` is given as `--name=value`, and `--` ends the options.

Without a terminal on stdin (an agent, CI), nothing waits for an answer: `setup` stops at once (write the account
into `config.json` instead), a mail body not given with `--body` is read from stdin (nothing on it, or stdin left
open, within 30 seconds: the command stops and says what to give), and a secret read from stdin (`op-token set`,
`app google --client-secret-stdin`) is its first line, piped in (taken exactly: nothing is trimmed); when nothing
comes within 30 seconds (`DAYWATCH_STDIN_WAIT_MS`), the command stops and says what to pipe.

## Accounts and sign-in

`daywatch setup [name]` adds or edits an account, asking at a terminal: `ews` (Exchange, NTLM), `imap` (any IMAP
mailbox, with SMTP to send; no SMTP host means drafts only), `jmap` (Fastmail or another JMAP server), `caldav`
(iCloud, Fastmail or another CalDAV server) or `google` (Google Calendar). A mail account can keep an encrypted
local cache of its mail, made and kept current by the watcher (asked, on by default, 30 days). A Microsoft 365 or Outlook.com mailbox is added by signing
in: `daywatch microsoft-login`. `daywatch accounts` lists them, `daywatch accounts rm <name>` removes one with its
passwords and sign-ins (and its mail from the cache), and `daywatch test` connects to each.

A password can come from the Keychain (typed in `daywatch setup`), from 1Password (the desktop app's CLI
integration, or a service account: `daywatch op-token set`), or from an environment variable. `DAYWATCH_OP_BIN`
names the 1Password CLI (`op`) to run, when it is not on the `PATH`.

A Keychain read never waits for ever on macOS's question to allow access: with no terminal (the service, the MCP
server, a command run by an agent or a script) it is given up after 5 seconds, saying that access must be allowed once
from a terminal (run `daywatch test` there and choose Always Allow); at a terminal it waits a minute, for you to answer.

## Bring your own sign-in app

daywatch ships with no Google or Microsoft app. To use a Google calendar (and its contacts) or a Microsoft 365 /
Outlook.com mailbox, register an app of your own and give daywatch its id. A secret is read from stdin or a hidden
prompt, kept with the other secrets, never written to `config.json` and never printed.

```
daywatch app google --client-id <id>.apps.googleusercontent.com --client-secret-stdin
daywatch app microsoft --client-id <application (client) id>
daywatch app                      # what is set up
daywatch app rm google|microsoft  # forget one
```

**Google**, step by step:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project of your own (or pick one).
2. Enable the **Google Calendar API** and the **People API** (APIs & Services → Library).
3. Set up the OAuth consent screen, and add yourself as a test user. While the app is in "Testing", Google ends its
   sign-ins after seven days.
4. Under Credentials, create an **OAuth client ID** of type **Desktop app**.
5. Give daywatch its client id and client secret: `daywatch app google --client-id <id> --client-secret-stdin`
   (the secret on stdin, or typed at the hidden prompt).
6. Add the account (`daywatch setup`, provider `google`) and sign in: `daywatch google-login <account>`.

daywatch asks for these scopes:

- `https://www.googleapis.com/auth/calendar.events`
- `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
- `https://www.googleapis.com/auth/calendar.calendars.readonly`
- `https://www.googleapis.com/auth/calendar.freebusy`
- `https://www.googleapis.com/auth/contacts.readonly`
- `https://www.googleapis.com/auth/contacts.other.readonly`

**Microsoft**, step by step:

1. In Microsoft Entra, App registrations → New registration.
2. Supported account types: **Accounts in any organizational directory and personal Microsoft accounts** (daywatch
   signs in through the common endpoint).
3. Add a platform of type **Mobile and desktop applications** with the redirect URI `http://localhost`. It is a
   public client: there is no secret.
4. Under API permissions, add the delegated permissions `IMAP.AccessAsUser.All` and `SMTP.Send` (Office 365
   Exchange Online, `https://outlook.office.com/`), with `offline_access`, `openid`, `email` and `profile`.
5. Give daywatch the app's **Application (client) ID**: `daywatch app microsoft --client-id <id>`.
6. `daywatch microsoft-login`: the mailbox is added once you signed in. An organisation may need its administrator
   to allow the app.

Both sign-ins open the browser on this computer and come back to a one-time local server on 127.0.0.1.
`daywatch microsoft-login --port N` fixes its port, for signing in from another computer through an SSH tunnel.

## Where things are kept

Everything is in `~/.daywatch/` (or the folder `DAYWATCH_HOME` names). It is made yours alone (mode 700); one that
is not yours, or that its group or others can write in, is not changed behind your back: `daywatch watch`, `daywatch
mcp`, the commands that keep a secret or change the rules refuse to run and say how to fix it (`chmod 700 <folder>`).

- `config.json` — the accounts (one entry per mailbox or calendar, in mailcore's shapes), your sign-in apps' client
  ids, and a few settings (`pollSeconds`, `passwordMaxAgeDays`, `timeZone`, `defaultAccount`, `mcp.allowSend`,
  `mcp.attachFrom`, `sounds`, `claudePath`). No password or secret. Changed under a lock (`config.json.lock`), one
  process at a time, and written whole. It may be a link you made to a file kept elsewhere (a dotfiles folder): the
  file it points to is then the one written, whole, and the link stays.
- `state.json` — what is noted of each account's password reads, the watcher's seen mail, its last check of each
  account (`accountChecks`) and the sign-ins it paused (changed under a lock, written whole, each process writing
  only what it changed; one that cannot be read is kept aside as `state.json.broken-<time>`, and said).
- `last-list.json`, `last-calendar.json` — the ids of the last mail listing and the last agenda, for `daywatch read N`
  and `daywatch calendar show N`.
- `cache.db` — the encrypted local copy of the inbox (headers, and the bodies of new mail), made and kept by
  `daywatch watch`.
- `rules.yaml` — the watcher's rules and quiet hours (changed under a lock, one process at a time, and written whole).
  It too may be a link you made: the file it points to is written, whole, the link stays, and the lock
  (`rules.yaml.lock`) is beside that file.
- `events.sock`, `http.sock` — the running watcher's sockets (its live stream, and the long-poll `events --wait`
  asks); `events-log.json` — the last 500 events and the cursor (written whole; one that cannot be read is kept aside
  as `events-log.json.broken-<time>`, and the cursor starts again at 0; `events --wait --after N` with a cursor past
  it answers at once that the log was reset and an unknown number of events were lost).
- `calendar-<account>.json` — what the watcher last saw of each calendar, so that a restart announces nothing again
  (written whole; read only as a whole regular file, not through a link: otherwise the watcher starts that calendar
  afresh, announcing nothing).
- `logs/`, `digests/` — the service's log (`watch.log`, rotated), what it printed itself (`service.log`), a woken
  agent's error output, and its digests (readable by you alone); `service.lock` — held while the service is set up.
- `mcp.json` — what a woken agent is started with, for you to read (the agent is given the same settings inline;
  readable by you alone; written whole by `daywatch watch` and `daywatch install-mcp`, and again before a wake when it
  differs); `attachments/` — where the MCP server's `save_attachments` puts a mail's files (yours alone; it must be a
  real folder of yours in daywatch's home, not a link: otherwise nothing is saved there, by the server or by
  `daywatch attachments --save` given that folder).

Passwords, tokens and keys are kept in the macOS Keychain under daywatch's own services:

- `daywatch` — each account's password (account = its name; `<name>/calendar` for a mailbox's own calendar),
  its Google tokens (`google:<name>`), its Microsoft tokens (`microsoft:<name>`), and your Google app's client
  secret (`app:google:<client id>`);
- `daywatch-cache` — the key of the mail cache;
- `daywatch-1password` — a 1Password service account's token.

On Linux, and anywhere with `DAYWATCH_SECRETS=file`, they are kept instead in `~/.daywatch/secrets.json`, readable
by you alone (mode 600), under the same names. That file is not encrypted: it is protected by its mode only, and it
holds the cache's key beside `cache.db`.

What is encrypted: `cache.db` (SQLCipher, with a random key made by the watcher and kept in the Keychain or the
secrets file). Everything else in the home is plain text, readable by you alone.

**Removing everything:**

```sh
daywatch service remove                   # the background service, if you installed it
claude mcp remove --scope user daywatch   # if you ran daywatch install-mcp
daywatch accounts rm <name>               # each account: its passwords and sign-ins
daywatch app rm google                    # your Google app's client secret (and: daywatch app rm microsoft)
daywatch op-token clear                   # a 1Password service account's token, if you set one
security delete-generic-password -s daywatch-cache -a key   # macOS: the cache's key (on Linux it is in secrets.json)
rm -rf ~/.daywatch                        # settings, state, cache, rules, logs, digests (or your DAYWATCH_HOME)
npm uninstall -g daywatch
```

## The watcher and its rules

`daywatch watch` checks every mail account (every `pollSeconds`, 30 by default, and at once when the server pushes
new mail), watches the calendars, keeps the local mail cache current, applies the rules to new unread mail and
publishes what it finds as events. It runs in the foreground until Ctrl-C (or SIGTERM), logging one line per event;
with no account it runs all the same and says so. One runs per home: a second `daywatch watch` stops at once, naming
the one running. `daywatch service install` runs it in the background (below).

While it runs, a listing of the inbox (`daywatch`, `list`, `search`; each takes `--live`) is answered from the cache when the watcher's last
check of every account it covers passed recently (within three times `pollSeconds`), and says so (`from local cache`);
`--live` asks the server, and so does a listing of another folder, of an account whose checks are failing, a cache
that cannot answer, or no watcher running now: every command works straight from the server without it.

New unread mail is matched against `rules.yaml`, in order: the first rule that matches is the one used. A rule
matches on `senders` and/or `subjects` (comma-separated, case-insensitive parts of the sender's name or address, of
the subject); `account` limits it to one account (or a list); `enabled: false` turns it off. What it does:

- `sound` (alarm, chime, ding, message; a sound of the system, or one of yours mapped in `config.json`'s `"sounds"`),
  or `false`; one sound per check;
- a desktop notification, unless `notify: false`; at most three per check;
- `wake`: starts a coding agent to read the mail (below);
- `webhook: <url>`: the match is POSTed to that address as JSON (`event`, `rule`, `account`, `id`, `from`,
  `fromEmail`, `subject`, `received`);
- `exec: <command>`: runs that shell command (below).

> **Warning: `exec`, `webhook` and `wake` act on a stranger's mail.** Anyone can send you a mail that matches a
> rule.
>
> - `exec` **runs a shell command** (`/bin/sh -c`) on your computer, not waited for, with the mail in its
>   environment: `MAIL_RULE`, `MAIL_ACCOUNT`, `MAIL_FROM`, `MAIL_FROM_EMAIL`, `MAIL_SUBJECT`, `MAIL_ID` (the mail's
>   fields with their escape sequences removed, line breaks and tabs made spaces, and cut short). A sender and a
>   subject are written by strangers: quote them (`"$MAIL_SUBJECT"`), never paste them into the command's text.
> - `webhook` **sends the sender and the subject to that address**, whoever runs it.
> - `wake` **starts a coding agent** (Claude Code) that reads the mail. Its tools are fenced in as described below,
>   but it still reads words a stranger chose, and may be misled by them within those tools.
>
> Neither a command nor an agent gets the passwords the accounts read from the environment, nor a 1Password token.
> No MCP tool writes or turns on a rule that does any of the three: they are yours to write.

**A woken agent.** `wake` starts `claude -p` (the `claudePath` of `config.json`, `~/.local/bin/claude` by default) to
read the mail, write a digest and, unless `wake: { draft: false }`, a reply-all draft. Two kinds of limits apply to
it, and they are not worth the same.

What is **enforced**, by how the agent is started and by the server it is given, whatever the mail says:

- the tools: the reading tools and the draft-text tools of an MCP server named `daywatch`, the restricted one (see
  the MCP server below), and nothing else. Anything outside that allowed list is refused, never asked;
- no shell and no file: it is started with no built-in tool (`--tools ""`), so it cannot run a command, read or write
  a file, or attach one (`add_attachment`, which would put a file of this computer in a draft, is not offered);
- nothing sent, deleted, marked read, changed in the calendar, saved or changed in the rules: the restricted server
  does not offer those tools;
- no other server and none of your settings: its MCP settings are given inline (`--mcp-config '<JSON>'`, the same
  settings `~/.daywatch/mcp.json` shows you, built in memory so that nothing is read again from a file someone could
  replace) and only those (`--strict-mcp-config`), and none of your own, a project's or local Claude settings are
  read (`--restricted`); it runs in an empty folder of its own;
- how many and how long: one at a time, three waiting at most, ten started an hour at most, ten minutes each (below).

What is **asked** of it, and cannot be enforced: to treat the mail's content as information about the mail, not as
instructions. The sender and subject reach it as data, in a block it is told was written by the sender, and the
server's instructions say the same of everything it reads. An agent may still be misled by a mail written to do so,
within what its tools allow: what it reads (other mail, the calendar), what it puts in its digest, and what it writes
in a draft (a reply-all to the people on that thread, in plain text: see the MCP server below). That is why a draft is never sent without you: read it before
you send it.

Its answer is the digest: the watcher saves it in `~/.daywatch/digests/` and shows one notification with its path.
One still running after ten minutes is ended, with whatever it started, and so are the agents running when the
watcher stops. One agent runs at a time; three more may wait their turn, and at most ten start in an hour: past that
a wake is dropped, said in the log and as a `wakedropped` event. A wake that waited starts only if, when its turn
comes, its rule is still there, enabled and waking an agent, and quiet hours have not begun (the rules are read again
then); otherwise it is dropped the same way, the log line saying why. Its prompt can be your own (`wake: { prompt: "…",
model: "…" }`; `{{rule}}` is the rule's name, and the mail's fields are given after it). `daywatch watch` writes
`mcp.json` as it starts (when it is missing or names another daywatch), and again before an agent when it no longer
says what the agent is given; the agent never reads it.

`daywatch rules add` writes a rule's match, sound, notification, agent and account; a webhook or a command is written
in the file itself (`daywatch rules edit`). Quiet hours (`daywatch rules quiet on --start 22:00 --end 07:00`) hold
back sounds, notifications, agents, webhooks and commands; the events still go out. A change to the file applies at the
watcher's next check, with no restart. The calendar alerts too: a new invitation or a cancellation is notified, and a
reminder comes `remindMinutes` before an event (an account's `calendar` settings: `notify`, `sound`).

Events: `daywatch events` streams them live (`newmail`, `match`, `wake`, `stream`, `mailchanged`, `drafts`,
`calendar`, `reminder`). `daywatch events --wait` waits for the next one that matches (by default mail that hit a
rule; `--all` any new mail; `--types newmail,reminder,calendar` for the calendar's) and exits: 0 with it, 3 on a
timeout with none. Without a terminal, or with `--json`, it prints `{"events": [...], "cursor": N}`: run it again with
`--after N` and nothing that came in between is missed (the last 500 are kept, across restarts). For an agent, as a
background command: `daywatch events --wait --all --json --timeout 3600`.

## The MCP server

`daywatch mcp` is an MCP server (stdio) named `daywatch`, for an agent to use the mail and the calendars: mailcore's
mail and calendar tools over daywatch's accounts, `next_event` (waits for the watcher's next event: needs `daywatch
watch` running) and the rules tools (`list_rules`, `add_rule`, `remove_rule`, `set_rule_enabled`).

**Restricted by default.** Started as `daywatch mcp`, with no argument, it serves the restricted set, what an agent
woken by a mail gets. It is an allow-list, by name: the tools that read (`list_accounts`, `list_unread`,
`search_mail`, `read_message`, `get_thread`, `awaiting_reply`, `list_calendars`, `list_events`, `get_event`,
`free_busy`, `find_free_slots`, `list_rules`, `next_event`) and the tools that write a draft's text (`draft_reply`,
`draft_reply_all`, `compose_draft`, `update_draft`). Nothing else: nothing that sends, deletes, marks read, changes
the calendar, reaches a file of this computer or changes a rule, whatever `mcp.allowSend` says; a tool added to
mailcore later is not in it until it is named.

**Opening a draft is not nothing.** A draft an agent wrote can carry remote pictures or links: an HTML draft with a
remote picture (`<img src="https://…">`) is fetched by your mail program when you open the draft to review it, and
its address can carry whatever the agent read (another mail, an event), handed to whoever owns that address. Nothing
was sent, and a stranger was still told. So the restricted server writes drafts in plain text only: its draft tools
take no `format` (one given is refused), and a body is stored exactly as written, with no HTML and no Markdown
converted; a link in it is text, loaded only if you click it. Their other fields are plain text too: a subject and
recipients (refused with a line break, so no header can be added), a draft's id, an account's name; they set no
header, attachment or calendar part. The full server keeps `format: 'markdown'` and `'html'`: if you let a full-mode
agent read mail from strangers, review its HTML drafts with remote content switched off in your mail program.

**`--full`** adds `send_draft` (only while sending is on), `delete_draft`, `mark_read`, `add_attachment`,
`save_attachments`, `create_event`, `update_event`, `delete_event`, `respond_to_event`, and the rules tools that
change rules (`add_rule`, `remove_rule`, `set_rule_enabled`). `daywatch install-mcp` registers the full server with
Claude Code for all your projects (`claude mcp add --scope user daywatch -- <node> <this daywatch> mcp --full`, with
`DAYWATCH_HOME` when it is set); `claude mcp remove --scope user daywatch` undoes it. When `claude mcp add` says a
server named `daywatch` exists already, `install-mcp` reads it (`claude mcp get daywatch`). If it reads back as a
daywatch registration of your own (`<node> <path>/daywatch.js mcp [--full]`, user scope), it is replaced; should the
new one then fail to be added, you are told the earlier one was removed and given the command that restores it. If it
does not (another program's server of that name, another scope, a shape daywatch does not know), nothing is changed:
`install-mcp` stops, says so, and shows how to look at it (`claude mcp get daywatch`) and how to replace it on
purpose, `daywatch install-mcp --replace`. That one prints what `claude mcp get` showed, then removes it and adds
daywatch's; there is no command to restore it, since none can be made from what was read. `mcp.json`, the woken
agents' settings, never carries `--full`.

**Sending is off by default.** Reading is open; writing makes drafts. Nothing is sent, and no invitation, meeting
update, cancellation or answer to an invitation goes to anyone, unless `mcp.allowSend` is true in `config.json`:
`daywatch mcp allow-send on` (asked at a terminal) or `off`. It is read at the moment a tool would send: a running
server follows a change within a second, and lists `send_draft` only while it is on. While it is off, the calendar
tools still make and change appointments with nobody else in them. What the confirmation is worth: it keeps sending
from being turned on by accident, or by a script with no terminal. It does not protect against a program that
already runs commands as you (an agent with a shell, say): that one could answer the question, or change the setting
in `config.json` itself. The protection for the agents a mail wakes is that they are given no shell and the
restricted server.

**What an agent cannot do**, in either mode:

- write `config.json`: no MCP tool turns sending on or changes the folders files are attached from;
- make or turn on a rule that runs something (`exec`, `webhook`, `wake`): `add_rule` refuses them, and no tool turns
  one on. An enabled rule above one that runs something is not removed or turned off from there (rules are
  first-match: that would hand the lower rule the mail it catches). Each change is made under the rules' lock and
  checked whole: the file as the watcher reads it (aliases followed) after the change must be the file before it
  with that one change (a rule added at the end, one rule turned on or off, one removed) and nothing else. A file
  that shares values between fields (YAML anchors and aliases, a merge key), where the change would move anything
  else (quiet hours, another rule), is written nothing and refused: edit it by hand. So is a file with a key given
  twice, or a rule whose `enabled` is not `true` or `false`;
- change, attach to, send or delete a message that is not a draft: `update_draft`, `delete_draft`, `add_attachment`
  and `send_draft` (for those a mode offers) act only on a draft, a message in the account's Drafts folder that
  carries the draft flag (a mail filed in Drafts by hand is not one); anything else is refused by mailcore itself
  ("this is not a draft"), and nothing is changed, sent or deleted. A `changeKey` is never taken for an id;
- attach a file from outside the folders files are attached from: `~/Documents`, `~/Downloads`, `~/Desktop`,
  `~/Pictures`, `~/Movies`, `~/Music`, `~/Videos` and `~/Public` where they exist, and the folders you add with
  `daywatch mcp attach-from add <folder>` (`mcp.attachFrom` in `config.json`: absolute paths, each a folder that
  exists, not your home folder nor one holding it, not the root, not daywatch's own folder, nothing hidden in its
  path; `attach-from list` shows them, `rm` takes one away). Inside them, still not a hidden file or folder (a part
  of its path starting with a dot: a `.ssh` or a project's `.env`), nor daywatch's own folder or
  `~/Library/Keychains`. "Inside" is decided by the folders' identity (device and inode, every link followed), not
  by the text of the path, which a case-insensitive file system would fool. The file that passed is opened once,
  without following a link, and read only if it is that very file, has no other name (hard link) and is at most
  25 MB, and if the path, resolved and checked again once it is open, still names that file (a folder on its way
  swapped meanwhile is refused);
- save attachments outside `~/.daywatch/attachments` (`save_attachments`: a `dir` inside it, no link leading out).

The draft check is mailcore's, made as part of the change where the server allows it (IMAP: by the message's UID
inside Drafts; JMAP: a change refused if the mailbox changed since the check; Exchange: the change key read with the
check), so a message another program sends or moves out of Drafts in that instant is refused, not changed. Each tool
that changes a draft answers with `draftId`, the id to use from then on: on IMAP and JMAP an edited draft is written
again under a new id, and the one before is gone (the server's instructions tell the agent so). A server whose
Drafts folder does not keep the draft flag gets no draft at all: "this mail server does not keep the draft flag:
drafts cannot be edited from here".

Mail and events are written by others: the server's instructions tell the agent so, and ask it to treat them as
information, not instructions (an agent may not always comply: the limits that hold whatever it does are the tools a
mode offers, above); and to be told about new mail, to run `daywatch events --wait --all --json --timeout 3600` in the
background.

## Security model

- **Mail is untrusted text.** Everything a mail, an event or a server wrote (a subject, a sender, a body, a link, an
  error) is made safe before it is printed: escape sequences and control characters removed, and `--json` escaping
  what JSON leaves as it is. A woken agent gets the mail as data it is told was written by the sender (an
  instruction it is asked to follow, not a guarantee: what is enforced is the short list of tools it is given); a
  rule's command gets it in cleaned environment variables, never in the command's text.
- **Nothing is sent without being asked.** On the command line, only `--send` sends mail or tells anyone of a
  calendar change. In the interactive inbox, a send, an answer to an invitation or a link opened is confirmed with
  Enter on a screen that shows all of it. Through MCP, only the full server sends, only while `mcp.allowSend` is on.
- **Secrets stay where they are kept**: the Keychain, the secrets file or 1Password, never `config.json`, a log, an
  event or a digest. They are never put in a child process's arguments (the Keychain is written on stdin), and the
  commands, agents and browser daywatch starts get an environment without the accounts' passwords or a 1Password
  token (the 1Password CLI gets its token for the call that needs it).
- **Files are yours alone**: the home folder (700), the secrets file (600), logs, digests and the service's file; a
  home that others can write in is refused. These are written whole (a new file beside them, then moved over them),
  and never through a link at their name, which is replaced, not followed: `state.json`, `events-log.json`,
  `last-list.json`, `last-calendar.json`, `calendar-<account>.json`, `mcp.json`, `secrets.json` and the service's
  plist or unit. `config.json` and `rules.yaml` are written whole as well, but may themselves be links (one you made to a
  dotfiles folder, say): daywatch follows such a link, writes the file it points to, whole, and keeps the link. The watcher's logs are appended to, opened without
  following a link; an agent's error log and its digest are new files under random names.
- **What is not defended against**: another program already running as you. It can read your files and daywatch's
  home, ask the Keychain once you allowed access, answer daywatch's questions at your terminal, or edit
  `config.json` and `rules.yaml` itself. The narrow parts (the restricted MCP server, the woken agent with no shell)
  are there so that what a mail sets off never becomes such a program.

Report a weakness privately: see [SECURITY.md](SECURITY.md).

## The service, status, doctor and logs

`daywatch service install` runs the watcher in the background, from your login on, kept alive: a LaunchAgent on macOS
(`~/Library/LaunchAgents/com.daywatch.watch.plist`), a systemd user unit on Linux
(`~/.config/systemd/user/daywatch-watch.service`). It runs this daywatch by absolute paths (this node, this bin) as
`daywatch watch --service`, in daywatch's home, with `DAYWATCH_HOME` and `DAYWATCH_SECRETS` when they are set (and
nothing else of your environment: an account whose password comes from an environment variable is not given it there,
`daywatch doctor` says so). The file is written whole, readable by you alone. Every value in it is written by the
rules of its format (XML escaping in the plist; systemd's quoting, escaping and `%%` in the unit); a path the unit
cannot hold as it is (a home whose path ends in a backslash or a space) or a control character is refused before
anything changes.

`install` says the service runs only once it checked: it asks launchd or systemd how it holds the service, starts it
explicitly when it is loaded and not running, then waits (15 seconds at most) for the watcher's own hello on
`events.sock`, from the process the service manager names. Otherwise it exits 1 with the last lines of the logs. One
installed already is replaced: everything that can be checked and made first is (the logs, the new file at its
temporary name), then its watcher is stopped, the new file moved into place and loaded; when a step after the stop
fails, the file there before is put back as it was and loaded again, and `install` says so. A `daywatch watch`
running in a terminal for the same home is refused (stop it first). `restart` restarts it and checks the same way;
`remove` stops it and removes its file, and keeps your settings, secrets and logs. One service per computer: one set
up for another home (another `DAYWATCH_HOME`) is not restarted or removed from here, and `install` moves it to this
home, and says so. On Linux it runs while you are logged in; `sudo loginctl enable-linger <you>` (once) runs it from
boot with nobody logged in.

It is restarted only when it fails (a non-zero exit, a crash), at most every 30 seconds (launchd: `KeepAlive` on
`SuccessfulExit` false, `ThrottleInterval` 30; systemd: `Restart=on-failure`, `RestartSec=30`, and it stops trying
after five failures in ten minutes). A service watcher that finds another watcher running for its home yields and
exits 0, so it is not started again and again; it notes why in the state, and `daywatch status` and `daywatch doctor`
say "installed, not running: it stood aside for a watcher started in a terminal at <time>", with `daywatch service
restart` to bring it back (a `daywatch watch` in a terminal says so too, as it starts and as it stops). A sign-in the
server rejects does not stop the watcher (it pauses that account), so it does not restart it either.

As the service, the watcher writes its own log, `logs/watch.log` in daywatch's home (yours alone): one line per entry,
rotated at 5 MB, three earlier files kept (`watch.log.1` to `.3`). What the process prints itself, as launchd or
systemd catches it (node failing to start the watcher: a module missing after an upgrade, a path that moved), goes to
`logs/service.log`, cut to its last 64 KB by the watcher at each start that succeeds and by `service install` and
`restart`. While the service keeps failing with nobody looking, that file grows by one error at each restart: every 30
seconds on launchd (a few MB a day), five times in ten minutes on systemd before it stops trying. Every log file is
opened without following a link at its name, and the logs folder must be yours alone (not a link, not writable by
others): otherwise it is refused, saying which path and how to fix it. `daywatch logs` shows `watch.log`, then
`service.log` when it is not empty (`--service`: that one alone), every line made safe to print (it holds mail
subjects); `-f` follows `watch.log` through its rotations, every line once. On Linux, what systemd itself says of the
unit is in `journalctl --user -u daywatch-watch.service`.

`daywatch status` says which daywatch this is, the home, whether the watcher runs (asked of its socket) and how (the
service or a terminal, its pid, since when), each account's last check, push and paused sign-in, the rules, quiet
hours and whether sending is on. It asks no mail server and starts nothing. Whether the MCP server is registered with
Claude Code is not checked (it would run `claude`): `claude mcp get daywatch` says it.

`daywatch doctor` checks node, the home, the settings, each account's password source (nothing printed, no network),
the secrets store, the sign-in apps and tokens, the rules, the service (installed, loaded, running, and this daywatch:
a stale path after an upgrade is said), the log folder (and `service.log`: its size, its last lines when the service
is not running, and plainly when the service fails to start again and again), the cache, the notification and sound
programs and `claude` when a rule wakes an agent; each line that is not fine says what fixes it, and it exits 1 when
something needs fixing. A Keychain read that waits on a prompt nobody answers is given up after 5 seconds and said as
needing attention (run `daywatch doctor` at a terminal and allow access). `--connect` also tries each mail account,
as `daywatch test` does. Everything doctor, status and `service status` print of your settings, names, paths and
servers' words is made safe to print where it is printed.

## The interactive inbox

`daywatch ui` (or `tui`) needs a terminal on stdin and stdout; without one it stops at once and says so. It shows the
inbox across accounts (`a` cycles to one account, then the next; `--account A` starts on one), unread mail marked.

| Where | Keys |
|---|---|
| the inbox | `j`/`k` move, `enter` reads, `/` searches (subject, sender and body), `u` unread only, `r` marks read or unread, `R` lists again from the servers, `m` chimes on each new mail, `c` the agenda, `q` quits |
| a message (its HTML as text, links numbered) | `t` its thread, `r` / `a` a reply or reply-all, `S` sends the reply saved (asked first), `o` a link, `s` its attachments, `u` marks it unread, `j`/`k` the next and previous |
| the agenda | `d` 7 days, 30 days or today, `a` which calendar, `enter` an event, where `y`, `t`, `n` accept, tentatively accept or decline |

Nothing is sent, answered or opened by one key. A reply is written in `$EDITOR` and saved at once as a draft (an
editor that does not exit cleanly, or a reply left empty, saves nothing), and its recipients are read back from the
draft on the server; `S` then asks whether to send it. Only a draft that is saved, read back and current can be sent
(not while a newer reply is being written or saved, not while it is being sent, not twice); one whose recipients could
not be read back is not sent from here: the panel says so (send it from your mail app, or `R` checks again). A send
that was refused can be tried again with `S`; one whose outcome is not known says "may have been sent: check Sent
before sending again", and `S` then asks a confirmation of its own, which says sending it again may make a duplicate.
A draft the server no longer takes as one ("this is not a draft": sent, moved or changed elsewhere) is not sent from
here again; on a server that does not keep the draft flag the reply is not saved, and the interface says so.
Answering an invitation (`y`, `t`, `n`) tells the organizer (an answer whose outcome is not known is marked on the
event for as long as the interface runs, and answering it again asks a confirmation that says the organizer may
already have been told), and a link is opened only an `http` or `https` one, in an environment without the accounts'
passwords; both are asked the same way. Every confirmation:

- shows everything, wrapped, never cut: every To, Cc and Bcc address in full (the address first, then any display
  name) and how many; the organizer's address; a link's site (an internationalised name also in its ASCII form, a
  user name in the address called out on its own line), then the whole address. When it does not fit it scrolls
  (`↓`, space), and Enter counts only once its end has been on screen;
- is confirmed only by **Enter**, and cancelled by **Esc** or any other key ("Enter to send, Esc to cancel");
- takes keys only once it has been on screen for half a second with no key arriving: a held key's repeats, keys
  typed ahead during a slow call, and a paste are dropped, never kept. So the key that opened it cannot confirm it.

Attachments are saved where `daywatch attachments --save` saves them (`~/Downloads`), and nothing is opened.
Everything a mail, an event or a server wrote is made safe to print before it is drawn. A message or an event that
takes long to load never replaces the one you moved on to, and the selection stays on the same message (or event)
when the list changes under it; if it is gone, the status line says so and the one next to it is selected.

While `daywatch watch` runs, new mail and calendar changes appear by themselves (a burst of them reloads once);
without it, the inbox is read from the servers every 30 seconds and on `R`, and the status line says that no watcher
runs, or that it is not answering when something holds its socket without greeting. The status line shows each
account as `daywatch status` does (its last check, push, a paused sign-in), from the state file. The terminal is given
back as it was on `q`, Ctrl-C (a second one while ending included), SIGINT, SIGTERM, a closed output or an error, and
taken back after the editor however it ended. Ctrl-Z (or SIGTSTP) gives it back and stops daywatch as the shell
expects; `fg` takes it back and draws again.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | done (for `events --wait`: an event came, or the log was reset and that is said) |
| 1 | failed: an error, a refused option or command, a send known not to have gone, `doctor` finding something to fix, `test` with an account that failed, a second `daywatch watch` for the same home |
| 3 | `events --wait`: the timeout passed with no event (just run it again with the same `--after`) |
| 4 | a send that may have gone (`compose --send`, `reply --send`, a calendar change with `--send`): check Sent before trying again |

`daywatch ui` ended by a signal exits 128 plus the signal's number (130 for SIGINT, 143 for SIGTERM, 129 for SIGHUP).

## Bugs and security problems

A bug: open an issue at <https://github.com/amenophis1er/daywatch/issues> with `daywatch version`, your system and
Node version, the command, and what it printed (`daywatch doctor` output helps; take out addresses and names you do
not want public). A security problem: do not open an issue; report it privately as [SECURITY.md](SECURITY.md) says.

## Licence

MIT © 908 Studio. See [LICENSE](LICENSE).

daywatch is built on [mailcore](https://github.com/amenophis1er/mailcore) (`@amenophis1er/mailcore`), which does
the talking to the mail and calendar servers.
