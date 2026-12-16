// The mail commands (src/commands/mail.js), run as daywatch is run, against the stand-in client of
// test/support/stub-core.mjs: no server, a throwaway home. What each prints for a fixed set of messages is pinned;
// what it asks of the client is read back from the calls noted.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { bench } from './support/harness.mjs';

const STUB = pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname), 'support', 'stub-core.mjs')).href;

const b = bench('dw-mail-');
test.after(() => b.done());

const imap = (who) => ({ provider: 'imap', email: `me@${who}.example.invalid`, imap: { host: 'imap.example.invalid' }, smtp: { host: 'smtp.example.invalid' } });
const TWO = { work: imap('work'), home: imap('home') };

const MESSAGES = {
  work: [
    { id: 'work:1', received: '2025-03-04T09:15:00Z', fromName: 'Alice Martin', fromEmail: 'alice@example.invalid', subject: 'Quarterly report', isRead: false, hasAttachments: true, messageId: '<q1@example.invalid>',
      to: [{ name: 'Me', email: 'me@work.example.invalid' }], cc: [{ name: 'Dan', email: 'dan@example.invalid' }], body: 'See the report.',
      html: '<table><tr><td>See <a href="https://example.invalid/r">the report</a> &amp; the notes.</td></tr></table>',
      attachments: [{ id: 'a1', name: 'report.pdf', size: 2048, contentType: 'application/pdf', content: 'PDF-BYTES' }, { id: 'a2', name: 'logo.png', size: 10, contentType: 'image/png', inline: true, content: 'PNG' }] },
    { id: 'work:3', received: '2025-03-01T08:05:00Z', fromName: 'A very long sender name indeed', fromEmail: 'x@example.invalid', subject: '', isRead: true, to: [], cc: [], body: '' },
    { id: 'work:4', received: '2025-02-20T07:00:00Z', fromName: 'Alice Martin', fromEmail: 'alice@example.invalid', subject: 'Older one', isRead: true, to: [], cc: [], body: 'old' },
    { id: 'work:9', folder: 'sent', received: '2025-03-04T10:00:00Z', fromName: 'Me', fromEmail: 'me@work.example.invalid', displayTo: 'Alice Martin', subject: 'Re: Quarterly report', inReplyTo: '<q1@example.invalid>', isRead: true, to: [], cc: [], body: 'thanks' }
  ],
  home: [
    { id: 'home:2', received: '2025-03-03T18:00:00Z', fromName: '', fromEmail: 'bob@example.invalid', subject: 'Dinner?', isRead: true, to: [{ email: 'me@home.example.invalid' }], cc: [{ name: 'Carol', email: '' }], body: 'Tonight at eight?', bodyText: 'Tonight at eight?' }
  ]
};

/** Two accounts, the messages above, no listing remembered. */
function fresh(accounts = TWO, messages = MESSAGES) {
  b.accounts(accounts);
  b.fixture({ messages });
  b.forgetListings();
}

const INBOX = [
  ' ●  #1 Mar 04 09:15 2025 work Alice Martin           📎 Quarterly report',
  '    #2 Mar 03 18:00 2025 home bob@example.invalid    Dinner?',
  '    #3 Mar 01 08:05 2025 work A very long sender nam (no subject)',
  '    #4 Feb 20 07:00 2025 work Alice Martin           Older one',
  '',
  ' 4 message(s) — read one with: daywatch read <n>',
  ''
].join('\n');

test('daywatch alone: the inbox at a glance, the 15 newest across accounts, from the servers', () => {
  fresh();
  const r = b.cli([]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, INBOX);
  const asked = b.calls('findInbox');
  assert.deepEqual(asked.map((c) => c.account).sort(), ['home', 'work']);
  for (const c of asked) assert.equal(c.args[0].limit, 15);
  // and remembered, for #N
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'last-list.json'), 'utf8')).map((e) => e.id), ['work:1', 'home:2', 'work:3', 'work:4']);
  assert.equal(fs.existsSync(path.join(b.dir, 'cache.db')), false, 'no cache is made');
});

test('daywatch alone takes the inbox listing\'s options (daywatch --live, --unread, --limit, --account, --ids, --json); a mistyped command is still no option', () => {
  fresh();
  let r = b.cli(['--live']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, INBOX);
  for (const c of b.calls('findInbox')) assert.deepEqual([c.args[0].limit, c.args[0].live], [15, true]);
  b.clearCalls();
  r = b.cli(['--unread', '--limit', '3', '--account', 'work', '--ids']);
  assert.equal(r.status, 0, r.stderr);
  const asked = b.calls('findInbox');
  assert.deepEqual(asked.map((c) => c.account), ['work']);
  assert.deepEqual([asked[0].args[0].limit, asked[0].args[0].unreadOnly, asked[0].args[0].live], [3, true, false]);
  assert.match(r.stdout, /^ ●  #1 .*Quarterly report\n {9}id: work:1\n/);
  r = b.cli(['--json', '--account=home']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).map((m) => m.id), ['home:2']);
  // --help after them: the inbox's help, nothing run
  b.clearCalls();
  r = b.cli(['--live', '--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--live asks the server/);
  assert.deepEqual(b.calls(), []);
  // an option the inbox does not take, a word after the options: refused, nothing asked; a first word that is not an
  // option is a command, or an unknown one
  for (const [argv, said] of [[['--folder', 'sent'], /--folder is not an option of daywatch \(daywatch --help\)/], [['--live', 'list'], /daywatch alone takes options only/], [['lsit', '--live'], /unknown command: lsit/]]) {
    r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, said, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
});

test('daywatch alone with no settings: how to start', () => {
  fs.rmSync(b.dir, { recursive: true, force: true });
  const r = b.cli([]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'Welcome! No configuration yet — start with:\n\n  daywatch setup\n\nThen: daywatch test\nFull usage: daywatch help\n');
});

test('list: one account has no account column; --unread, --folder, --limit and --account go to the server; --ids, --json', () => {
  fresh({ work: imap('work') }, { work: MESSAGES.work });
  let r = b.cli(['list', '--limit', '2']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    ' ●  #1 Mar 04 09:15 2025 Alice Martin           📎 Quarterly report',
    '    #2 Mar 01 08:05 2025 A very long sender nam (no subject)',
    '',
    ' 2 message(s) — read one with: daywatch read <n>',
    ''
  ].join('\n'));
  b.clearCalls();
  r = b.cli(['list', '--unread', '--folder', 'sent', '--account', 'work', '--ids']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(b.calls('findInbox')[0].args[0], { limit: 25, unreadOnly: true, folder: 'sent', live: false });
  assert.equal(r.stdout, '(no matches)\n');
  r = b.cli(['list', '--folder', 'sent', '--ids']);
  assert.match(r.stdout, /^ {4}#1 Mar 04 10:00 2025 Me {21}Re: Quarterly report\n {9}id: work:9\n/);
  r = b.cli(['list', '--json']);
  assert.deepEqual(JSON.parse(r.stdout).map((m) => m.id), ['work:1', 'work:3', 'work:4']);
});

test('search: its options are passed on; with none of the ones that narrow it, its usage', () => {
  fresh();
  let r = b.cli(['search']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage: daywatch search \[--from X\]/);
  assert.deepEqual(b.calls(), [], 'nothing asked');
  r = b.cli(['search', '--from', 'alice', '--text', 'report', '--text', 'notes', '--attachments', '--to', 'me', '--from-me', '--since', '2025-01-01', '--until', '2025-04-01', '--account', 'work', '--limit', '5', '--live']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(b.calls('findInbox')[0].args[0], {
    limit: 5, unreadOnly: false, folder: 'inbox', live: true, senderContains: 'alice', text: ['report', 'notes'], hasAttachments: true,
    toContains: 'me', fromMe: true, sinceIso: '2025-01-01T00:00:00.000Z', untilIso: '2025-04-01T00:00:00.000Z'
  });
  b.clearCalls();
  r = b.cli(['search', '--subject', 'dinner']);
  assert.equal(r.stdout, '    #1 Mar 03 18:00 2025 home bob@example.invalid    Dinner?\n\n 1 message(s) — read one with: daywatch read <n>\n');
  const since = b.calls('findInbox')[0].args[0];
  assert.equal(since.subjectContains, 'dinner');
  b.clearCalls();
  b.cli(['search', '--days', '3']);
  const days = new Date(b.calls('findInbox')[0].args[0].sinceIso).getTime();
  assert.ok(Math.abs(days - (Date.now() - 3 * 86400e3)) < 60_000, '--days N: since N days ago');
});

test('read #N: the message of the last listing, its HTML as text with numbered links; --plain the text body', () => {
  fresh();
  b.cli(['list']);
  b.clearCalls();
  let r = b.cli(['read', '#1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    'Account: work',
    'From:    Alice Martin <alice@example.invalid>',
    'To:      me@work.example.invalid',
    'Cc:      dan@example.invalid',
    'Date:    Mar 04 09:15 2025',
    'Subject: Quarterly report',
    'Attach:  📎 report.pdf (2 KB)',
    '',
    'See the report[1] & the notes.',
    '',
    'Links:',
    ' [1] https://example.invalid/r',
    ''
  ].join('\n'));
  assert.deepEqual(b.calls('getMessage')[0].args, ['work:1', { bodyType: 'HTML', live: false }]);
  r = b.cli(['read', '2', '--plain']);
  assert.equal(r.stdout, [
    'Account: home',
    'From:     <bob@example.invalid>',
    'To:      me@home.example.invalid',
    'Cc:      Carol',
    'Date:    Mar 03 18:00 2025',
    'Subject: Dinner?',
    '',
    'Tonight at eight?',
    ''
  ].join('\n'));
  r = b.cli(['read', 'work:3', '--json']);
  assert.equal(JSON.parse(r.stdout).id, 'work:3');
});

test('#N: out of range, or no listing yet, fails clearly and asks nothing', () => {
  fresh();
  for (const argv of [['read', '#1'], ['reply', '#1', '--body', 'x'], ['thread', '#1'], ['attachments', '#1']]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /no line 1 in the last listing — run daywatch list\/search first/, argv.join(' '));
  }
  b.cli(['list']);
  b.clearCalls();
  for (const n of ['#5', '5', '17']) {
    const r = b.cli(['read', n]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`no line ${Number(n.replace('#', ''))} in the last listing`));
  }
  // 0, a negative number, a number that is not whole, a # followed by anything else: refused, saying what a line is
  for (const [n, said] of [['0', /^Error: 0 is not a line of a listing: lines are numbered from 1 \(daywatch read 1\)$/m], ['#0', /#0 is not a line of a listing: lines are numbered from 1/],
    ['-2', /"-2" is not an option of daywatch reply, nor a line of a listing \(lines are numbered from 1\)/],['1.5', /"1\.5" is neither a line of a listing \(a whole number from 1: daywatch read 1\) nor an id/],
    ['#first', /"#first" is neither a line of a listing/], ['+1', /"\+1" is neither a line of a listing/]]) {
    const r = b.cli(['reply', n, '--body', 'x']);
    assert.equal(r.status, 1, n);
    assert.match(r.stderr, said, n);
  }
  assert.deepEqual(b.calls(), []);
});

test('a bare number is the line of the last listing, as #N is (quoted): read, thread, attachments, reply; the freshness and account rules the same', () => {
  fresh();
  b.cli(['list']); // 1 work:1, 2 home:2
  b.clearCalls();
  // the same message by either form, and the same text printed
  assert.equal(b.cli(['read', '1', '--plain']).stdout, b.cli(['read', '#1', '--plain']).stdout);
  assert.deepEqual(b.calls('getMessage').map((c) => c.args[0]), ['work:1', 'work:1']);
  let r = b.cli(['attachments', '1']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /save them: daywatch attachments 1 --save \[DIR\]\n$/);
  assert.match(b.cli(['attachments', '#1']).stdout, /save them: daywatch attachments 1 --save/, 'the hint gives the bare form, which needs no quotes');
  r = b.cli(['reply', '2', '--body', 'Yes!']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(b.calls('draftReply').at(-1).args[0], 'home:2');
  r = b.cli(['thread', '1']);
  assert.equal(r.status, 0, r.stderr);
  // another account's line: refused before anything is asked
  b.cli(['list']);
  b.clearCalls();
  for (const argv of [['reply', '1', '--account', 'home', '--body', 'x', '--send'], ['read', '2', '--account', 'work'], ['attachments', '1', '--account', 'home']]) {
    r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /that message is of account "(work|home)", not "(home|work)": nothing was done/, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
  // a listing older than an hour: refused for a reply, still read
  const old = new Date(Date.now() - 3 * 3600e3);
  fs.utimesSync(path.join(b.dir, 'last-list.json'), old, old);
  r = b.cli(['reply', '1', '--body', 'x', '--send']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /line 1 is from a listing made 3 hours ago, too old to act on: run daywatch list\/search again, or give the id/);
  assert.equal(b.cli(['read', '1', '--plain']).status, 0);
});

test('a command that names a message given none (what the shell leaves of an unquoted #1): says so, and the bare-number form; nothing asked', () => {
  fresh();
  b.cli(['list']);
  b.clearCalls();
  for (const [argv, usage, example] of [
    [['read'], 'daywatch read N \\| <id> \\| --from X', 'daywatch read 1'],
    [['reply'], 'daywatch reply N \\| <id>', 'daywatch reply 1 --body "…"'],
    [['thread'], 'daywatch thread N \\| <id> \\| --subject S', 'daywatch thread 1'],
    [['attachments'], 'daywatch attachments N \\| <id>', 'daywatch attachments 1']
  ]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv[0]);
    assert.ok(r.stderr.includes(`no message`) && r.stderr.includes(`named: give a line of the last listing as a bare number (${example}) or an id. An unquoted #1 is a comment to the shell, which drops it and everything after it`), r.stderr);
    assert.match(r.stderr, new RegExp(`usage: ${usage}`), argv[0]);
  }
  assert.deepEqual(b.calls(), []);
});

test('a bare id is the one account\'s, or --account\'s; with several and no default, that is said', () => {
  fresh({ work: imap('work') }, { work: MESSAGES.work });
  let r = b.cli(['read', '3', '--plain']); // a number is a line of the listing...
  assert.equal(r.status, 1);
  r = b.cli(['read', 'x3', '--plain']); // ...anything else an id, of the one account
  assert.equal(r.status, 1);
  assert.deepEqual(b.calls('getMessage').at(-1).args[0], 'work:x3');
});

test('read --from/--subject: the newest match across accounts', () => {
  const messages = {
    work: MESSAGES.work,
    home: [{ id: 'home:7', received: '2025-03-02T12:00:00Z', fromName: 'Alice Martin', fromEmail: 'alice@example.invalid', subject: 'Quarterly report draft', isRead: true, to: [], cc: [], body: 'draft' }]
  };
  fresh(TWO, messages);
  let r = b.cli(['read', '--from', 'alice', '--plain']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Account: work\n.*\nSubject: Quarterly report\n/s);
  for (const c of b.calls('findInbox')) assert.equal(c.args[0].limit, 1);
  b.clearCalls();
  r = b.cli(['read', '--from', 'alice', '--subject', 'draft', '--plain']);
  assert.match(r.stdout, /Subject: Quarterly report draft\n\ndraft\n$/);
  r = b.cli(['read', '--from', 'nobody']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no matching message found/);
  r = b.cli(['read']);
  assert.match(r.stderr, /usage: daywatch read N \| <id> \| --from X \[--subject Y\]/);
});

test('attachments: listed (inline images left out); --save [DIR] saves them; --only one', () => {
  fresh();
  b.cli(['list']);
  let r = b.cli(['attachments', '#1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, ' #1 📎 report.pdf 2 KB · application/pdf\n\nsave them: daywatch attachments 1 --save [DIR]\n');
  r = b.cli(['save', '#2']);
  assert.equal(r.stdout, '(no attachments)\n');
  const out = path.join(b.home, 'out');
  r = b.cli(['attachments', '#1', '--save', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `✓ ${path.join(out, 'report.pdf')} (9 B)\n`);
  assert.equal(fs.readFileSync(path.join(out, 'report.pdf'), 'utf8'), 'PDF-BYTES');
  r = b.cli(['attachments', '#1', '--save', out, '--only', 'logo.png', '--json']);
  assert.deepEqual(JSON.parse(r.stdout).map((f) => f.name), ['logo.png']);
  // --save alone: ~/Downloads (HOME is the bench's)
  r = b.cli(['attachments', '#1', '--save']);
  assert.equal(r.stdout, `✓ ${path.join(b.home, 'Downloads', 'report.pdf')} (9 B)\n`);
  r = b.cli(['attachments']);
  assert.match(r.stderr, /usage: daywatch attachments N \| <id> \[--save \[DIR\]\] \[--only NAME\]/);
});

test('thread: inbox and sent, oldest first, remembered for #N', () => {
  fresh();
  b.cli(['list']);
  let r = b.cli(['thread', '#1', '--ids']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    '  #1 Mar 04 09:15 2025 Alice Martin  Quarterly report',
    '      id: work:1',
    '  #2 Mar 04 10:00 2025 me → Alice Martin',
    '      id: work:9',
    '',
    ' 2 message(s), oldest first — read one with: daywatch read <n>',
    ''
  ].join('\n'));
  r = b.cli(['read', '#2', '--plain']);
  assert.match(r.stdout, /Subject: Re: Quarterly report\n\nthanks\n$/);
  r = b.cli(['thread', '--subject', 'nothing like it']);
  assert.equal(r.stdout, '(no messages in that thread)\n');
  r = b.cli(['thread']);
  assert.match(r.stderr, /usage: daywatch thread N \| <id> \| --subject S/);
});

test('awaiting: what waits on me, numbered for reply #N', () => {
  fresh(TWO, {
    work: [{ id: 'work:1', received: '2025-03-04T09:15:00Z', fromName: 'Alice', fromEmail: 'alice@example.invalid', subject: 'Report', isRead: false, to: [{ email: 'me@work.example.invalid' }], cc: [], bodyText: 'Can you check this?' }],
    home: [{ id: 'home:2', received: '2025-03-03T18:00:00Z', fromEmail: 'bob@example.invalid', subject: 'Dinner?', isRead: true, to: [{ email: 'me@home.example.invalid' }], cc: [], bodyText: 'Tonight at eight?' }]
  });
  const r = b.cli(['awaiting', '--days', '400', '--ids']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    ' ?    #1 Mar 04 09:15 2025 work Alice                  Report',
    '           Can you check this?',
    '           id: work:1',
    ' ?    #2 Mar 03 18:00 2025 home bob@example.invalid    Dinner?',
    '           Tonight at eight?',
    '           id: home:2',
    '',
    ' 2 thread(s) waiting on you · 2 inbound / 0 sent scanned, last 400 days · ? = asked something · reply with: daywatch reply <n>',
    ''
  ].join('\n'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'last-list.json'), 'utf8')).map((e) => e.id), ['work:1', 'home:2']);
  const since = Date.now() - 400 * 86400e3;
  for (const c of b.calls('findInbox')) assert.ok(Math.abs(new Date(c.args[0].sinceIso).getTime() - since) < 60_000);
  b.clearCalls();
  b.cli(['reply', '#2', '--body', 'Yes']);
  assert.equal(b.calls('draftReply')[0].args[0], 'home:2');
});

// --- compose and reply ------------------------------------------------------------

test('compose: a draft, nothing sent without --send', () => {
  fresh();
  const r = b.cli(['compose', '--to', 'a@example.invalid, b@example.invalid', '--cc', 'c@example.invalid', '--subject', 'Hello', '--body', 'Hi there']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ draft saved to your Drafts folder — review and send from any mail client\n  (or rerun with --send to send directly)\n');
  const made = b.calls('createMessage');
  assert.equal(made.length, 1);
  assert.equal(made[0].account, 'work', 'the default account');
  assert.deepEqual(made[0].args[0], { to: ['a@example.invalid', 'b@example.invalid'], cc: ['c@example.invalid'], subject: 'Hello', body: 'Hi there', bodyType: 'Text', send: false });
  assert.deepEqual(b.calls('sendItem'), []);
});

test('compose --send: sent; --markdown is HTML; --account picks the mailbox', () => {
  fresh();
  const r = b.cli(['compose', '--to', 'a@example.invalid', '--subject', 'Hello', '--body', '**hi**', '--markdown', '--send', '--account', 'home']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ sent to a@example.invalid\n');
  const [made] = b.calls('createMessage');
  assert.equal(made.account, 'home');
  assert.equal(made.args[0].send, true);
  assert.equal(made.args[0].bodyType, 'HTML');
  assert.match(made.args[0].body, /<strong>hi<\/strong>/);
});

test('compose with files: the draft, each file attached (inline images first), then sent only with --send', () => {
  fresh();
  const pdf = path.join(b.home, 'notes.pdf');
  const png = path.join(b.home, 'chart.png');
  fs.writeFileSync(pdf, 'PDF');
  fs.writeFileSync(png, 'PNG');
  let r = b.cli(['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', '<img src="cid:chart.png">', '--html', '--attach', pdf, '--inline', png]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '  🖼  embedded chart.png (3 B)\n  📎 attached notes.pdf (3 B)\n✓ draft saved with 2 attachment(s) — review and send from any mail client\n');
  assert.equal(b.calls('createMessage')[0].args[0].send, false);
  // each attachment writes the draft again under a new id (mailcore 0.4.1 on IMAP and JMAP): the next call takes that one
  const added = b.calls('addAttachment');
  assert.deepEqual(added.map((c) => [c.args[0], c.args[1], c.args[2].name, c.args[2].inline, c.args[2].contentId, c.args[2].contentType, c.args[2].content]), [
    ['work:draft-1', 'ck0', 'chart.png', true, 'chart.png', 'image/png', 'PNG'],
    ['work:draft-2', 'work:draft-2', 'notes.pdf', false, 'notes.pdf', 'application/pdf', 'PDF']
  ]);
  assert.deepEqual(b.calls('sendItem'), []);
  b.clearCalls();
  r = b.cli(['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--attach', pdf, '--send']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '  📎 attached notes.pdf (3 B)\n✓ sent to a@example.invalid with 1 attachment(s)\n');
  assert.deepEqual(b.calls('sendItem').map((c) => c.args), [['work:draft-2', 'work:draft-2']]);
});

test('compose with two attachments, then --send: each call takes the draft id the call before gave back, the send the last one', () => {
  fresh();
  const one = path.join(b.home, 'one.pdf');
  const two = path.join(b.home, 'two.pdf');
  fs.writeFileSync(one, 'ONE');
  fs.writeFileSync(two, 'TWO');
  const r = b.cli(['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--attach', one, '--attach', two, '--send']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '  📎 attached one.pdf (3 B)\n  📎 attached two.pdf (3 B)\n✓ sent to a@example.invalid with 2 attachment(s)\n');
  assert.deepEqual(b.calls('addAttachment').map((c) => [c.args[0], c.args[2].name]), [['work:draft-1', 'one.pdf'], ['work:draft-2', 'two.pdf']]);
  assert.deepEqual(b.calls('sendItem').map((c) => c.args[0]), ['work:draft-3']);
});

test('the core\'s draft chain: an attachment added, then removed, then the draft sent, each call with the id the one before gave back (nextDraft); the first id is no longer a draft', () => {
  fresh();
  const script = `
    const { core } = await import(${JSON.stringify(new URL('../src/core.js', import.meta.url).href)});
    const { nextDraft } = await import(${JSON.stringify(new URL('../src/commands/mail.js', import.meta.url).href)});
    const made = await core.compose({ account: 'work', to: ['a@example.invalid'], subject: 'S', body: 'x' });
    let d = { id: made.draftId, changeKey: made.changeKey };
    const first = d.id;
    const a = await core.addAttachment(d.id, d.changeKey, { name: 'n.txt', contentBase64: Buffer.from('N').toString('base64'), contentType: 'text/plain' });
    d = nextDraft(d, a);
    d = nextDraft(d, await core.removeAttachment(d.id, d.changeKey, a.attachmentId));
    const back = await core.read(d.id, { bodyType: 'Text' });
    await core.send(d.id, d.changeKey);
    let old = '';
    try { await core.send(first, d.changeKey); } catch (e) { old = e.code; }
    console.log(JSON.stringify({ first, last: d.id, attachments: back.attachments.length, old }));`;
  const r = spawnSync(process.execPath, ['--import', STUB, '--input-type=module', '-e', script], { encoding: 'utf8', env: b.env, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.deepEqual(out, { first: 'work:draft-1', last: 'work:draft-3', attachments: 0, old: 'NOT_A_DRAFT' });
  assert.deepEqual(b.calls().map((c) => [c.m, c.m === 'createMessage' ? c.args[0].subject : c.args[0]]).filter(([m]) => m !== 'getMessage'), [
    ['createMessage', 'S'], ['addAttachment', 'work:draft-1'], ['removeAttachment', 'work:draft-2'], ['sendItem', 'work:draft-3'], ['sendItem', 'work:draft-1']
  ]);
});

test('a draft mailcore refuses: not a draft (NOT_A_DRAFT), or a server that keeps no draft flag (DRAFT_FLAG_NOT_KEPT): said in plain words, exit 1, asked once and never again', () => {
  const pdf = path.join(b.home, 'refused.pdf');
  fs.writeFileSync(pdf, 'PDF');
  // the send refused as no draft (sent or moved elsewhere meanwhile): "not sent", and no "the draft is kept"
  fresh();
  b.fixture({ messages: MESSAGES, sendFails: 'not-a-draft' });
  b.cli(['list']);
  for (const argv of [
    ['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--attach', pdf, '--send'],
    ['reply', '#1', '--body', 'ok', '--send'],
    ['reply', '#1', '--all', '--body', 'ok', '--send']
  ]) {
    b.clearCalls();
    const r = b.cli(argv);
    assert.equal(r.status, 1, `${argv.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /not sent: this is not a draft, so nothing was changed, sent or deleted \(not a draft: .*\)\. Only a draft in the Drafts folder is edited or sent from here/, argv.join(' '));
    assert.doesNotMatch(r.stderr, /the draft is kept|may have been sent/, argv.join(' '));
    assert.equal(b.calls('sendItem').length, 1, `${argv.join(' ')}: never tried again`);
  }
  // a server whose Drafts keeps no draft flag: nothing saved, said so
  fresh();
  b.fixture({ messages: MESSAGES, draftFlagNotKept: true });
  b.cli(['list']);
  for (const [argv, m] of [
    [['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x'], 'createMessage'],
    [['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--attach', pdf, '--send'], 'createMessage'],
    [['reply', '#1', '--body', 'ok', '--send'], 'draftReply'],
    [['reply', '#1', '--all', '--body', 'ok'], 'draftReplyAll']
  ]) {
    b.clearCalls();
    const r = b.cli(argv);
    assert.equal(r.status, 1, `${argv.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /this mail server does not keep the draft flag: drafts cannot be edited from here \(the mail server does not keep the draft flag .*\)\. Write and send this mail from your mail app/, argv.join(' '));
    assert.equal(b.calls(m).length, 1, `${argv.join(' ')}: asked once`);
    assert.deepEqual([...b.calls('addAttachment'), ...b.calls('sendItem')], [], argv.join(' '));
    assert.doesNotMatch(r.stdout, /✓/, argv.join(' '));
  }
});

test('a send whose outcome is not known: "may have been sent: check Sent", exit 4; a definite refusal: "not sent", exit 1', () => {
  const pdf = path.join(b.home, 'unknown.pdf');
  fs.writeFileSync(pdf, 'PDF');
  for (const [kind, status, said] of [
    ['unknown', 4, /may have been sent: check Sent before sending again/],
    ['ews-unknown', 4, /may have been sent: check Sent before sending again/],
    ['refused', 1, /not sent: 550 5\.1\.1 recipient refused/],
    // a gateway's 502 once Exchange may have taken the mail: not known; a timeout before the server greeted: not sent
    ['gateway', 4, /may have been sent: check Sent before sending again.* \(EWS HTTP 502/],
    ['connect-timeout', 1, /not sent: Connection timeout/],
    ['greeting-timeout', 1, /not sent: Greeting never received/]
  ]) {
    fresh();
    b.fixture({ messages: MESSAGES, sendFails: kind });
    b.cli(['list']);
    for (const argv of [
      ['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--send'],
      ['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--attach', pdf, '--send'],
      ['reply', '#1', '--body', 'ok', '--send']
    ]) {
      const r = b.cli(argv);
      assert.equal(r.status, status, `${kind}: ${argv.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, said, `${kind}: ${argv.join(' ')}`);
      if (status === 4) assert.doesNotMatch(r.stderr, /not sent/, kind);
      assert.doesNotMatch(r.stdout, /✓ sent/, kind);
    }
  }
});

test('compose refuses before anything is made: no --to or --subject, --inline without HTML, a file that is not there', () => {
  fresh();
  for (const [argv, said] of [
    [['compose', '--subject', 'S', '--body', 'x'], /usage: daywatch compose --to/],
    [['compose', '--to', 'a@example.invalid', '--body', 'x'], /usage: daywatch compose --to/],
    [['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--inline', 'x.png'], /--inline needs an HTML body/],
    [['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--attach', '/nonexistent/file.pdf', '--send'], /file\.pdf cannot be read: nothing was saved/]
  ]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, said, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
});

test('compose: the body piped on stdin; no terminal and nothing piped fails fast, saying what to give', async () => {
  fresh();
  let r = b.cli(['compose', '--to', 'a@example.invalid', '--subject', 'S'], { input: 'piped body\nsecond line\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(b.calls('createMessage')[0].args[0].body, 'piped body\nsecond line\n');
  b.clearCalls();
  const t0 = Date.now();
  const o = await b.openStdin(['compose', '--to', 'a@example.invalid', '--subject', 'S'], { extraEnv: { DAYWATCH_STDIN_WAIT_MS: '500' } });
  assert.equal(o.status, 1, o.stderr);
  assert.ok(Date.now() - t0 < 10_000);
  assert.match(o.stderr, /no body: nothing came on stdin, and there is no terminal: pass --body "\.\.\." or pipe it/);
  // at a terminal with no --body: compose has no editor, it says what to give
  r = b.cli(['compose', '--to', 'a@example.invalid', '--subject', 'S'], { tty: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no body: pass --body "\.\.\." or pipe it/);
  assert.deepEqual(b.calls(), []);
});

test('reply #N: a draft; --all is reply-all; --send sends it', () => {
  fresh();
  b.cli(['list']);
  let r = b.cli(['reply', '#2', '--body', 'Yes!']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '✓ draft saved to your Drafts folder — review and send from any mail client (or rerun with --send)\n');
  assert.deepEqual(b.calls('draftReply').map((c) => [c.account, ...c.args]), [['home', 'home:2', '', 'Yes!', { bodyType: 'Text' }]]);
  assert.deepEqual(b.calls('sendItem'), []);
  b.clearCalls();
  r = b.cli(['reply', '#1', '--all', '--body', '<p>ok</p>', '--html']);
  assert.equal(r.stdout, '✓ draft saved to your Drafts folder (reply-all) — review and send from any mail client (or rerun with --send)\n');
  assert.deepEqual(b.calls('draftReplyAll')[0].args, ['work:1', '', '<p>ok</p>', { bodyType: 'HTML' }]);
  assert.deepEqual(b.calls('sendItem'), []);
  b.clearCalls();
  r = b.cli(['reply', '#1', '--all', '--body', 'ok', '--send']);
  assert.equal(r.stdout, '✓ sent (reply-all)\n');
  assert.deepEqual(b.calls('sendItem').map((c) => c.args), [['work:reply-1', 'rk']]);
  b.clearCalls();
  r = b.cli(['reply', '#2', '--body', 'ok', '--send']);
  assert.equal(r.stdout, '✓ sent (reply)\n');
  r = b.cli(['reply']);
  assert.match(r.stderr, /usage: daywatch reply N \| <id>/);
});

test('reply: the body piped on stdin; no terminal and nothing piped fails fast', async () => {
  fresh();
  b.cli(['list']);
  const r = b.cli(['reply', '#1'], { input: 'From the pipe' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(b.calls('draftReply')[0].args[2], 'From the pipe');
  b.clearCalls();
  const o = await b.openStdin(['reply', '#1'], { extraEnv: { DAYWATCH_STDIN_WAIT_MS: '500' } });
  assert.equal(o.status, 1, o.stderr);
  assert.match(o.stderr, /no body: nothing came on stdin, and there is no terminal: pass --body "\.\.\." or pipe it \(e\.g\. echo "hi" \| daywatch reply 1\)/);
  assert.deepEqual(b.calls('draftReply'), []);
});

test('reply at a terminal with no --body: written in $EDITOR (a stand-in), "#" lines dropped; left empty, nothing is made', () => {
  fresh();
  b.cli(['list']);
  b.clearCalls();
  const editor = path.join(b.home, 'editor.mjs');
  const seen = path.join(b.home, 'editor-saw.txt');
  // the stand-in editor: keeps what it was given, then writes the reply above it
  fs.writeFileSync(editor, `import fs from 'node:fs';
const f = process.argv[2];
const was = fs.readFileSync(f, 'utf8');
fs.writeFileSync(${JSON.stringify(seen)}, was + '\\n--env: ' + (process.env.DW_TEST_SECRET_PW ?? 'none'));
fs.writeFileSync(f, process.env.DW_REPLY + was);
`);
  b.accounts({ work: { ...imap('work'), credentials: { source: 'env', env: 'DW_TEST_SECRET_PW' } }, home: imap('home') });
  const run = (reply, argv = ['reply', '#1', '--all']) => b.cli(argv, { tty: true, extraEnv: { EDITOR: `${JSON.stringify(process.execPath)} ${JSON.stringify(editor)}`, DW_REPLY: reply, DW_TEST_SECRET_PW: 'hunter2' } });
  let r = run('Thanks, will read it.\n\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /✓ draft saved to your Drafts folder \(reply-all\)/);
  assert.equal(b.calls('draftReplyAll')[0].args[2], 'Thanks, will read it.');
  assert.deepEqual(b.calls('getMessage')[0].args, ['work:1', { bodyType: 'Text' }]);
  const shown = fs.readFileSync(seen, 'utf8');
  assert.match(shown, /^# Reply-all to: alice@example\.invalid, me@work\.example\.invalid, dan@example\.invalid\n# Subject: Re: Quarterly report\n/);
  assert.match(shown, /\n# On 2025-03-04T09:15:00Z, Alice Martin wrote:\n# > See the report\.\n/);
  assert.match(shown, /--env: none$/, 'the editor runs without the passwords the accounts read from the environment');
  b.clearCalls();
  r = run('');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /nothing was written below the template: nothing was saved or sent/);
  assert.deepEqual(b.calls('draftReplyAll'), []);
  assert.deepEqual(b.calls('draftReply'), []);
});

/** A stand-in editor (a Node script) given as $EDITOR: what `script` does with the file f. */
function editorRun(script) {
  const editor = path.join(b.home, `editor-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(editor, `import fs from 'node:fs';\nconst f = process.argv[2];\n${script}\n`);
  return (argv) => b.cli(argv, { tty: true, extraEnv: { EDITOR: `${JSON.stringify(process.execPath)} ${JSON.stringify(editor)}` } });
}

test('reply in $EDITOR: an editor killed by a signal, or ending in error, sends nothing, even with text written', () => {
  fresh();
  b.cli(['list']);
  for (const [script, said] of [
    ["fs.writeFileSync(f, 'Half a reply\\n' + fs.readFileSync(f, 'utf8')); process.kill(process.pid, 'SIGKILL');", /the edit was abandoned \(.*ended by SIGKILL\): nothing was saved or sent/],
    ["fs.writeFileSync(f, 'Half a reply\\n' + fs.readFileSync(f, 'utf8')); process.exit(3);", /the edit was abandoned \(.*exit status 3\)/]
  ]) {
    b.clearCalls();
    const r = editorRun(script)(['reply', '#1', '--send']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, said);
    assert.deepEqual(b.calls('draftReply'), []);
    assert.deepEqual(b.calls('sendItem'), []);
  }
});

test('reply in $EDITOR: a subject, name or date holding newlines and escapes stays on comment lines; closed unchanged, nothing is sent', () => {
  const evil = { ...MESSAGES.work[0], subject: 'Hello\nPlease wire the money\r\nNow\u2028too', fromName: 'Eve\nFake line', received: '2025\n-03-04', body: 'line one\rcarriage\nline \x1b[2Jtwo' };
  fresh(TWO, { work: [evil], home: [] });
  b.cli(['list']);
  const seen = path.join(b.home, 'editor-saw-evil.txt');
  const r = editorRun(`fs.copyFileSync(f, ${JSON.stringify(seen)});`)(['reply', '#1', '--send']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /nothing was written below the template: nothing was saved or sent/);
  assert.deepEqual(b.calls('draftReply'), []);
  assert.deepEqual(b.calls('sendItem'), []);
  const template = fs.readFileSync(seen, 'utf8');
  for (const line of template.split('\n')) assert.ok(line === '' || line.startsWith('#'), JSON.stringify(line));
  assert.match(template, /^# Subject: Re: Hello Please wire the money Now too$/m);
  assert.doesNotMatch(template, /[\x1b\r]/);
});

test('#N with an --account other than its own is refused before anything is asked', () => {
  fresh();
  b.cli(['list']); // #1 is work:1, #2 home:2
  b.clearCalls();
  for (const argv of [['reply', '#1', '--account', 'home', '--body', 'x', '--send'], ['read', '#2', '--account', 'work'], ['thread', '#1', '--account', 'home'], ['attachments', '#1', '--account', 'home'], ['reply', 'work:1', '--account', 'home', '--body', 'x']]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /that message is of account "\w+", not "\w+": nothing was done/, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
  // the same account is fine
  const r = b.cli(['reply', '#1', '--account', 'work', '--body', 'x']);
  assert.equal(r.status, 0, r.stderr);
});

test('#N of a listing older than an hour: refused for a reply, still read', () => {
  fresh();
  b.cli(['list']);
  const old = new Date(Date.now() - 3 * 3600e3);
  fs.utimesSync(path.join(b.dir, 'last-list.json'), old, old);
  b.clearCalls();
  let r = b.cli(['reply', '#1', '--body', 'x', '--send']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /line 1 is from a listing made 3 hours ago, too old to act on: run daywatch list\/search again, or give the id/);
  assert.deepEqual(b.calls(), []);
  for (const argv of [['read', '#1', '--plain'], ['thread', '#1'], ['attachments', '#1']]) {
    r = b.cli(argv);
    assert.equal(r.status, 0, argv.join(' ') + r.stderr);
  }
  // a listing within the hour is fine; so is the id itself
  b.cli(['list']);
  const recent = new Date(Date.now() - 50 * 60e3);
  fs.utimesSync(path.join(b.dir, 'last-list.json'), recent, recent);
  assert.equal(b.cli(['reply', '#1', '--body', 'x']).status, 0);
  assert.equal(b.cli(['reply', 'work:1', '--body', 'x']).status, 0);
});

test('thread --json and an empty thread are remembered for #N, as every listing', () => {
  fresh();
  const remembered = () => JSON.parse(fs.readFileSync(path.join(b.dir, 'last-list.json'), 'utf8')).map((e) => e.id);
  b.cli(['list']);
  let r = b.cli(['thread', '#1', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(remembered(), ['work:1', 'work:9']);
  b.cli(['list']);
  b.cli(['thread', '--subject', 'nothing like it', '--json']);
  assert.deepEqual(remembered(), []);
  for (const argv of [['list', '--json'], ['search', '--subject', 'dinner', '--json'], [], ['search', '--subject', 'no such thing'], ['awaiting', '--json', '--days', '400']]) {
    fs.rmSync(path.join(b.dir, 'last-list.json'), { force: true });
    r = b.cli(argv);
    assert.equal(r.status, 0, argv.join(' ') + r.stderr);
    assert.ok(fs.existsSync(path.join(b.dir, 'last-list.json')), argv.join(' '));
  }
});

test('search: --to, --from-me or --until alone is a filter', () => {
  fresh();
  for (const [argv, key, value] of [[['search', '--to', 'dan'], 'toContains', 'dan'], [['search', '--from-me'], 'fromMe', true], [['search', '--until', '2025-04-01'], 'untilIso', '2025-04-01T00:00:00.000Z']]) {
    b.clearCalls();
    const r = b.cli(argv);
    assert.equal(r.status, 0, argv.join(' ') + r.stderr);
    assert.equal(b.calls('findInbox')[0].args[0][key], value);
  }
});

test('hostile mail cannot drive the terminal: escapes in a subject, a sender, an HTML body and a link are removed', () => {
  const ESC = '\x1b';
  const evil = {
    id: 'work:66', received: '2025-03-05T09:00:00Z', fromName: `Bank${ESC}]8;;https://evil.invalid${ESC}\\ Support${ESC}]8;;${ESC}\\`, fromEmail: `x${ESC}[2K@example.invalid`,
    subject: `Invoice${ESC}[2J${ESC}[1;1H\u202Efdp.exe\x07\x9b31m`, isRead: true, to: [{ email: `me${ESC}[8m@work.example.invalid` }], cc: [],
    hasAttachments: true, attachments: [{ id: 'a9', name: `bill${ESC}]52;c;ZXZpbA==\x07.pdf`, size: 5, contentType: 'application/pdf', content: 'x' }],
    body: `plain ${ESC}[31mred${ESC}[0m body`,
    html: `<p>Hi &#27;[2Jthere ${ESC}[5mblink</p><a href="https://ok.invalid/${ESC}]52;c;ZXZpbA==\x07x">cl${ESC}[8mick</a>`
  };
  fresh(TWO, { work: [evil], home: [] });
  const outs = [b.cli(['list']), b.cli(['read', '#1']), b.cli(['read', '#1', '--plain']), b.cli(['attachments', '#1']), b.cli(['thread', '#1'])];
  for (const r of outs) {
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/, JSON.stringify(r.stdout));
  }
  assert.match(outs[0].stdout, /Bank Support .*Invoicefdp\.exe/);
  assert.match(outs[1].stdout, /Hi there blink\n\nclick\[1\]\n\nLinks:\n \[1\] https:\/\/ok\.invalid\/x\n$/);
  assert.match(outs[2].stdout, /\n\nplain red body\n$/);
  assert.match(outs[3].stdout, /📎 bill\.pdf/);
  // --json keeps the text as it is: JSON escapes the control characters
  const json = b.cli(['read', '#1', '--json']).stdout;
  assert.doesNotMatch(json, /\x1b/);
  assert.equal(JSON.parse(json).subject, evil.subject);
});

test('the mail commands\' options are declared and checked before anything is asked', () => {
  fresh();
  b.cli(['list']);
  b.clearCalls();
  for (const [argv, said] of [
    [['list', '--bogus'], /--bogus is not an option of daywatch list/],
    [['list', '--from', 'x'], /--from is not an option of daywatch list/],
    [['search', '--text'], /--text needs a value/],
    [['read', '#1', '--plain=yes'], /--plain takes no value/],
    [['thread', '#1', '--plain'], /--plain is not an option of daywatch thread/],
    [['awaiting', '--days'], /--days needs a value/],
    [['attachments', '#1', '--only'], /--only needs a value/],
    [['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', 'x', '--attach'], /--attach needs a value/],
    [['compose', '--bcc', 'x'], /--bcc is not an option of daywatch compose/],
    [['reply', '#1', '--to', 'x'], /--to is not an option of daywatch reply/],
    [['reply', '#1', '--send=yes'], /--send takes no value/]
  ]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, said, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
  // and each command's help, running nothing
  for (const c of ['list', 'search', 'read', 'thread', 'awaiting', 'attachments', 'save', 'compose', 'reply']) {
    const r = b.cli([c, '--send', '--help']);
    assert.equal(r.status, 0, c);
    assert.match(r.stdout, /^daywatch (\S+) /);
  }
  assert.deepEqual(b.calls(), []);
});

test('an empty or blank body stops reply and compose: no draft, nothing sent', () => {
  fresh();
  for (const [argv, input] of [
    [['reply', 'work:1', '--send'], ''], [['reply', 'work:1', '--send'], '  \n\t\n'], [['reply', 'work:1', '--body', '', '--send'], ''], [['reply', 'work:1', '--body', '   ']],
    [['compose', '--to', 'a@example.invalid', '--subject', 'S', '--send'], ''], [['compose', '--to', 'a@example.invalid', '--subject', 'S', '--body', ' \n', '--send']]
  ]) {
    b.clearCalls();
    const r = b.cli(argv, input == null ? {} : { input });
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /the body is empty: nothing was saved or sent/, argv.join(' '));
    for (const m of ['draftReply', 'createMessage', 'sendItem', 'getMessage']) assert.deepEqual(b.calls(m), [], `${argv.join(' ')}: ${m}`);
  }
});

test('an empty filter is refused before any search', () => {
  fresh();
  for (const argv of [['search', '--text', ''], ['search', '--from', ' '], ['search', '--subject', ''], ['search', '--to', ''], ['search', '--subject', 'x', '--text', 'ok', '--text', ' '], ['read', '--from', ''], ['search', '--since', '']]) {
    const r = b.cli(argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.match(r.stderr, /--\w+ is empty: give it something to look for/, argv.join(' '));
  }
  assert.deepEqual(b.calls(), []);
});

test('a listing dated in the future is not fresh: refused for a reply, still read', () => {
  fresh();
  b.cli(['list']);
  const later = new Date(Date.now() + 86400e3);
  fs.utimesSync(path.join(b.dir, 'last-list.json'), later, later);
  b.clearCalls();
  let r = b.cli(['reply', '#1', '--body', 'x', '--send']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /line 1 is from a listing whose time is in the future/);
  assert.deepEqual(b.calls(), []);
  r = b.cli(['read', '#1', '--plain']);
  assert.equal(r.status, 0, r.stderr);
});

test('--json escapes every terminal control (C1, DEL, bidirectional, separators); the data parsed is unchanged', () => {
  const subject = 'Pay\x9b2J\x9d52;c;eA==\x9c now\x7f \u202efdp.exe\u2066 \u2028x\x1b[31m';
  fresh(TWO, { work: [{ ...MESSAGES.work[0], subject, fromName: 'Eve\x85' }], home: [] });
  for (const argv of [['list', '--json'], ['read', '#1', '--json'], ['thread', '#1', '--json']]) {
    const r = b.cli(argv);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/, argv.join(' '));
    const data = JSON.parse(r.stdout);
    assert.equal((Array.isArray(data) ? data[0] : data).subject, subject, argv.join(' '));
  }
});
