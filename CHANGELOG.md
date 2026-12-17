# Changelog

## 0.1.2 (2026-12-16)

- The restricted MCP server (what an agent woken by a mail gets) writes drafts in plain text only: its draft tools
  take no `format`, and a body is kept exactly as written, with no HTML and no Markdown converted. A draft with a
  remote picture in it can tell a stranger what the agent read the moment you open the draft to review it, even
  though nothing was sent. A subject or a recipient with a line break is refused. The full server (`--full`) keeps
  its formats.
- The README says what opening a draft an agent wrote can do, and to review a full-mode agent's HTML drafts with
  remote content switched off in your mail program.
- Linux is part of the gate: the suite runs on macOS and Linux at each change, and a failure on either stops a
  release.
- The package check (`npm run check:package`) no longer fails once a version is published: npm's corrections are
  read whatever the registry says of the version, and an unreachable registry is said and fails the check.

## 0.1.1 (2026-12-15)

- The agenda: Enter pressed just after the events arrived could do nothing, the selected line being set a moment
  after the screen was drawn. The selected line now comes from the event itself.
- Linux: an editor that is killed is reported as killed (the shell there waits for it and gives a status, not a
  signal); `events` no longer fails on a connection kept open to a watcher that was since restarted.
- The package says its command as npm wants it (`bin/daywatch.js`), and a check before each release makes sure npm
  corrects nothing and that the installed command runs.

## 0.1.0 (2026-12-15)

The first public version. Node 22 or later; tested on macOS, meant for Linux too.

- **Accounts and sign-in**: Exchange (EWS), IMAP/SMTP, JMAP, CalDAV (iCloud, Fastmail, others), Google Calendar
  and Microsoft 365 / Outlook.com mailboxes, through mailcore. `setup`, `accounts`, `test`. Passwords from the
  macOS Keychain (or a secrets file on Linux), 1Password or an environment variable; Google and Microsoft sign-in
  with an app you register yourself (`app`, `google-login`, `microsoft-login`).
- **Mail**: the inbox at a glance, `list`, `search`, `read`, `thread`, `awaiting`, `attachments`, `compose` and
  `reply`. Drafts by default; `--send` sends. A send whose outcome is not known exits 4.
- **Calendar**: the agenda, `calendars`, `show`, `create`, `update`, `delete`, `accept` / `tentative` /
  `decline`, `freebusy`, `free`. Nothing is mailed to anyone without `--send`.
- **The watcher** (`watch`): new mail and calendar changes, the encrypted local mail cache, rules (`rules.yaml`,
  `rules`) with sounds, notifications, quiet hours, a webhook, a command or a woken agent, and events
  (`events`, `events --wait`).
- **The service**: `service install|remove|restart|status` (launchd on macOS, a systemd user unit on Linux),
  `logs`, `status`, `doctor`.
- **The MCP server** (`mcp`): restricted to reading and draft text by default, `--full` for your own agent;
  sending off until `mcp allow-send on`; `install-mcp` registers it with Claude Code.
- **The interactive inbox and agenda** (`ui`).
- **Drafts, on mailcore 0.4.1**: `update_draft`, `add_attachment`, `send_draft` and `delete_draft` act only on a
  draft, checked by mailcore as part of the change where the server allows it ("this is not a draft", nothing done).
  Every chain of draft changes (`compose` with files, then `--send`; the interface's reply, read back and sent) takes
  the id each change gives back: on IMAP and JMAP an edited draft gets a new id. A server that does not keep the draft
  flag is said so ("drafts cannot be edited from here"); neither refusal is tried again. A send mailcore marks as
  handing nothing over is "not sent", one it marks `SEND_UNKNOWN` "may have been sent" (exit 4).
