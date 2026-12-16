# Security

## Reporting a vulnerability

Please report it privately, through GitHub's advisory form for this repository:
<https://github.com/amenophis1er/daywatch/security/advisories/new> (the **Security** tab, then **Report a
vulnerability**). Do not open a public issue, a pull request or a discussion for it.

Say what an attacker can do, what they need (a mail they send you, a program already running as you, a file they
can write), the daywatch version (`daywatch version`), the system and Node version, and the steps that show it.
Leave out your own passwords, tokens and mail. The answer comes in the advisory; a fix comes as a new version, and
the advisory is published with it.

daywatch is early (0.x): only the latest released version gets fixes.

## In scope

What daywatch itself promises (the README's "Security model"):

- a mail, an event or a server's answer that makes daywatch do something it was not asked to: send or answer
  anything, run a command, call a webhook, wake an agent, change a rule or a setting, write a file outside the
  places it writes to, read a file into a draft from outside the folders it attaches from;
- an agent using `daywatch mcp` (restricted, or `--full`) getting past what the README says it cannot do;
- a password, token or key leaving where it is kept: into `config.json`, a log, an event, a digest, a child
  process's arguments or environment, a terminal's output;
- text written by others (a subject, a sender, a link, an event, a server's error) that the terminal acts on
  instead of printing: escape sequences, a confirmation that shows something other than what is done;
- the files daywatch writes (its home, logs, the service's file) made readable or writable by others, or written
  through a link someone else placed.

## Not in scope

- another program already running as you: it can read what you can, including daywatch's home and, once you allow
  access, its Keychain items, and it can answer daywatch's questions at your terminal (the README says so);
- a rule's `exec`, `webhook` or `wake` doing what you wrote it to do;
- what a mail server, Google, Microsoft or 1Password do with what daywatch sends them;
- a weakness of a dependency that daywatch does not make reachable (report it to that project; mailcore's issues
  are at <https://github.com/amenophis1er/mailcore>).
