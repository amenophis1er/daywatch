// The mail commands: the inbox at a glance (daywatch alone), list, search, read, thread, awaiting, attachments,
// compose and reply. Each listing is remembered (src/listings.js) so that a number (daywatch read 1) names one of its lines.
//
// Nothing is sent unless --send is given: compose and reply save a draft otherwise.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_PATH, HOME_DIR, loadConfig, accountNames, getAccount } from '../config.js';
import { ownAttachmentsDir } from '../attachment-path.js';
import { withAuthRetry, findAcross, readMessage, saveAttachments, replyTo, sendDraft, prepareBody, awaitingReply, getThread, splitId } from '../core.js';
import { rememberList, rememberThreads, resolveId } from '../listings.js';
import { safeText, printJson, shown, joinShown, say } from '../safe-text.js';
import { fmtDate, fmtSize, spin, warnAccount, fetching, readStdinBody, mimeFor, sameAccount, requireBody, noReference } from './shared.js';
import { sendOutcomeUnknown, unknownSend, draftRefused } from '../send-outcome.js';

// Every piece of a mail that is printed goes through safeText (src/safe-text.js) before daywatch's own formatting and
// colours; --json goes through printJson, which escapes every control character instead (the data is kept whole).

/** Every configured account's name (none: no settings yet). */
function configuredAccounts() {
  try { return accountNames(loadConfig()); } catch { return []; }
}

/**
 * An id with its account: a bare one is the --account's, or the only (default) account's. An id of another account
 * than --account's (a line of a listing of another account) is refused before anything is asked of a server.
 */
function withAccount(ctx, id) {
  if (!splitId(id).account) return `${getAccount(loadConfig(), ctx.flag('account')).name}:${id}`;
  sameAccount(id, ctx.flag('account'), 'message');
  return id;
}

/** A reference as a hint repeats it: a line as a bare number (a quoted "#1" shown as 1, which needs no quotes), else as given. */
const asTyped = (token) => (/^#\d+$/.test(token) ? token.slice(1) : token);

/** The filters of search and read: each given must say something (an empty one would leave the search unrestricted). */
const FILTERS = ['from', 'subject', 'text', 'to', 'since', 'until', 'days', 'folder'];

function searchOpts(ctx) {
  const { flag, flagAll, has } = ctx;
  for (const name of FILTERS) {
    if (ctx.options.has(name) && flagAll(name).some((v) => !v.trim())) throw new Error(`--${name} is empty: give it something to look for`);
  }
  const days = flag('days');
  return {
    limit: Number(flag('limit')) || 25,
    unreadOnly: has('unread'),
    folder: flag('folder') || 'inbox',
    live: has('live'),
    senderContains: flag('from') || undefined,
    subjectContains: flag('subject') || undefined,
    text: flagAll('text').length ? flagAll('text') : undefined,
    hasAttachments: has('attachments') || undefined,
    toContains: flag('to') || undefined,
    fromMe: has('from-me') || undefined,
    sinceIso: flag('since') ? new Date(flag('since')).toISOString() : days ? new Date(Date.now() - Number(days) * 86400e3).toISOString() : undefined,
    untilIso: flag('until') ? new Date(flag('until')).toISOString() : undefined
  };
}

/** A listing, one line a message, numbered for `daywatch read N`; remembered first (with --json too). */
export function printItems(ctx, items) {
  const { dim, bold, cyan, green, yellow } = ctx;
  rememberList(items);

  if (ctx.asJson) return printJson(items);
  if (items.length === 0) return say(dim('(no matches)'));

  const width = process.stdout.columns || 120;
  const showIds = ctx.has('ids');
  // an account column whenever several accounts are configured (even if this listing comes from one of them)
  const accounts = configuredAccounts();
  const acctWidth = accounts.length > 1 ? Math.min(10, Math.max(...accounts.map((a) => a.length))) + 1 : 0;
  items.forEach((m, idx) => {
    const dot = m.isRead ? ' ' : green('●');
    const n = dim(('#' + (idx + 1)).padStart(3));
    const date = dim(fmtDate(m.received).padEnd(13));
    const fromRaw = safeText(m.fromName || m.fromEmail || (m.displayTo ? '→ ' + m.displayTo : '?')).replace(/[\n\t]/g, ' ').slice(0, 22);
    const from = cyan(fromRaw.padEnd(22));
    const acct = acctWidth ? yellow(String(m.account || '').slice(0, acctWidth - 1).padEnd(acctWidth)) : '';
    const prefix = 3 + 4 + 14 + 23 + acctWidth; // visible width before the subject
    let subject = safeText(m.subject).replace(/[\n\t]/g, ' ') || dim('(no subject)');
    const room = Math.max(20, width - prefix - (m.hasAttachments ? 4 : 1));
    if (subject.length > room) subject = subject.slice(0, room - 1) + '…';
    if (!m.isRead) subject = bold(subject);
    if (m.hasAttachments) subject = shown`📎 ${subject}`;
    say` ${dot} ${n} ${date} ${acct}${from} ${subject}`;
    if (showIds) say(dim(shown`         id: ${m.id}`));
  });
  const cached = items.length && items.every((m) => m.cached);
  say(dim(`\n ${items.length} message(s)${cached ? ' · from local cache (--live for the server)' : ''} — read one with: daywatch read <n>`));
}

// --- the inbox, list, search ------------------------------------------------------

/**
 * daywatch alone: the 15 newest messages of the inbox across accounts (or how to start, with no settings yet); the
 * options of a listing of the inbox, given after it (--unread, --limit, --account, --live, --ids, --json).
 */
export async function inbox(ctx) {
  const { yellow, bold, dim } = ctx;
  if (ctx.positionals.length) throw new Error(`daywatch alone takes options only (daywatch --unread --live …): "${safeText(ctx.positional(0)).slice(0, 40)}" is not one of them`);
  if (!fs.existsSync(CONFIG_PATH)) {
    say`${yellow('Welcome!')} No configuration yet — start with:\n`;
    say`  ${bold('daywatch setup')}\n`;
    say(dim('Then: daywatch test'));
    say(dim('Full usage: daywatch help'));
    return;
  }
  const account = ctx.flag('account');
  const opts = { limit: Number(ctx.flag('limit')) || 15, live: ctx.has('live'), ...(ctx.has('unread') ? { unreadOnly: true } : {}) };
  printItems(ctx, await spin(ctx, fetching(account), findAcross(account, opts, warnAccount(ctx))));
}

export async function list(ctx) {
  const { flag, has } = ctx;
  const opts = {
    limit: Number(flag('limit')) || 25,
    unreadOnly: has('unread'),
    folder: flag('folder') || 'inbox',
    live: has('live')
  };
  printItems(ctx, await spin(ctx, fetching(flag('account')), findAcross(flag('account'), opts, warnAccount(ctx))));
}

export async function search(ctx) {
  const opts = searchOpts(ctx);
  // any filter alone is enough (--folder, --limit and --live only say where and how many)
  const filters = ['senderContains', 'subjectContains', 'text', 'hasAttachments', 'unreadOnly', 'toContains', 'fromMe', 'sinceIso', 'untilIso'];
  if (!filters.some((k) => opts[k])) {
    throw new Error('usage: daywatch search [--from X] [--subject Y] [--text Z]... [--to X] [--from-me] [--since D] [--until D] [--attachments] [--days N] [--unread] [--folder F] [--limit N]');
  }
  printItems(ctx, await spin(ctx, fetching(ctx.flag('account')), findAcross(ctx.flag('account'), opts, warnAccount(ctx))));
}

// --- read, attachments --------------------------------------------------------------

export async function read(ctx) {
  const { flag, has, dim, bold, cyan, yellow } = ctx;
  const token = ctx.positional(0);
  let id;
  if (token) {
    id = resolveId(token);
  } else {
    const opts = { ...searchOpts(ctx), limit: 1 };
    if (!opts.senderContains && !opts.subjectContains) {
      throw noReference('message', 'daywatch read N | <id> | --from X [--subject Y]', 'daywatch read 1');
    }
    const items = await spin(ctx, fetching(flag('account')), findAcross(flag('account'), opts, warnAccount(ctx)));
    if (items.length === 0) throw new Error('no matching message found');
    id = items[0].id;
  }
  id = withAccount(ctx, id); // a bare id: the one account's, or --account's
  if (ctx.asJson) {
    const m = await spin(ctx, 'reading…', readMessage(id, { live: has('live') }));
    return printJson(m);
  }

  // the HTML body, flattened to text (layout tables as blocks, images left out, wrapped to the terminal, links
  // numbered and listed at the end); --plain: the mail's own text body
  const m = await spin(ctx, `reading from ${splitId(id).account}…`, readMessage(id, { bodyType: has('plain') ? 'Text' : 'HTML', live: has('live') }));
  let body = safeText(m.body);
  if (m.bodyType === 'HTML') {
    const { renderHtml } = await import('../render.js');
    body = renderHtml(m.body, { width: (process.stdout.columns || 100) - 2 });
  }

  if (configuredAccounts().length > 1) say`${dim('Account:')} ${yellow(m.account)}`;
  say`${dim('From:')}    ${cyan(safeText(`${m.fromName} <${m.fromEmail}>`))}`;
  say`${dim('To:')}      ${safeText(m.to.map((r) => r.email || r.name).join(', '))}`;
  if (m.cc.length) say`${dim('Cc:')}      ${safeText(m.cc.map((r) => r.email || r.name).join(', '))}`;
  say`${dim('Date:')}    ${fmtDate(m.received)}`;
  say`${dim('Subject:')} ${bold(safeText(m.subject))}${m.cached ? dim('  (cached)') : ''}`;
  const realAtts = (m.attachments || []).filter((a) => !a.inline);
  if (realAtts.length) {
    say`${dim('Attach:')}  📎 ${joinShown(realAtts.map((a) => shown`${a.name} ${dim('(' + fmtSize(a.size) + ')')}`))}`;
  }
  say();
  say(body);
}

/** Where a mail's attachments are saved: the folder given, else ~/Downloads (also the inbox's `s`, src/ui/app.js). */
export const attachmentsDir = (given) => path.resolve(given || path.join(os.homedir(), 'Downloads'));

/** Whether `dir` names daywatch's own attachments folder: by its path, or as the "attachments" of a folder that is daywatch's home. */
function isOwnAttachmentsDir(dir) {
  const own = path.join(HOME_DIR, 'attachments');
  if (path.resolve(dir) === path.resolve(own)) return true;
  if (path.basename(dir).toLowerCase() !== 'attachments') return false;
  try {
    const a = fs.statSync(path.dirname(path.resolve(dir)));
    const h = fs.statSync(HOME_DIR);
    return a.dev === h.dev && a.ino === h.ino;
  } catch { return false; }
}

/** A mail's attachments: listed, or saved with --save [DIR] (~/Downloads by default; --only NAME for one). */
export async function attachments(ctx) {
  const { flag, has, dim, bold, green } = ctx;
  const token = ctx.positional(0);
  if (!token) throw noReference('message', 'daywatch attachments N | <id> [--save [DIR]] [--only NAME]', 'daywatch attachments 1');
  const id = withAccount(ctx, resolveId(token));
  if (!has('save')) {
    const m = await spin(ctx, 'reading…', readMessage(id, { bodyType: 'Text' }));
    const found = (m.attachments || []).filter((a) => !a.inline);
    if (ctx.asJson) return printJson(found);
    if (found.length === 0) return say(dim('(no attachments)'));
    found.forEach((a, i) => say` ${dim('#' + (i + 1))} 📎 ${bold(safeText(a.name))} ${dim(fmtSize(a.size) + (a.contentType ? ' · ' + safeText(a.contentType) : ''))}`);
    say(dim(`\nsave them: daywatch attachments ${asTyped(token)} --save [DIR]`));
    return;
  }
  const dir = attachmentsDir(flag('save'));
  // daywatch's own attachments folder (the MCP server's): a real folder, the person's, in daywatch's home, or refused
  if (isOwnAttachmentsDir(dir)) ownAttachmentsDir(path.join(HOME_DIR, 'attachments'));
  const saved = await spin(ctx, 'downloading…', saveAttachments(id, dir, { only: flag('only') || undefined }));
  if (ctx.asJson) return printJson(saved);
  for (const f of saved) say`${green('✓')} ${safeText(f.path)} ${dim('(' + fmtSize(f.size) + ')')}`;
}

// --- thread, awaiting ---------------------------------------------------------------

export async function thread(ctx) {
  const { flag, has, dim, cyan, green } = ctx;
  const token = ctx.positional(0);
  const subject = flag('subject');
  if (!token && !subject) throw noReference('message', 'daywatch thread N | <id> | --subject S [--days 14] [--account A]', 'daywatch thread 1');
  const id = token ? withAccount(ctx, resolveId(token)) : undefined;
  const items = await spin(ctx, 'collecting the thread…', getThread({ id, subject, days: Number(flag('days')) || 14, account: flag('account'), onError: warnAccount(ctx) }));
  rememberList(items); // first: --json and an empty thread are listings too
  if (ctx.asJson) return printJson(items);
  if (!items.length) return say(dim('(no messages in that thread)'));
  items.forEach((m, idx) => {
    const n = dim(('#' + (idx + 1)).padStart(3));
    const who = m.folder === 'sent' ? green('me → ' + safeText(m.displayTo || '?')) : cyan(safeText(m.fromName || m.fromEmail || '?'));
    say` ${n} ${dim(fmtDate(m.received).padEnd(13))} ${who}${m.folder === 'sent' ? '' : shown`  ${dim(m.subject)}`}`;
    if (has('ids')) say(dim(shown`      id: ${m.id}`));
  });
  say(dim(`\n ${items.length} message(s), oldest first — read one with: daywatch read <n>`));
}

/** Threads where the last word is theirs and I never answered. */
export async function awaiting(ctx) {
  const { flag, has, dim, bold, cyan, yellow, paint } = ctx;
  const days = Number(flag('days')) || 28;
  const r = await spin(ctx, 'sweeping inbox and sent items…', awaitingReply({
    days, account: flag('account'), limit: Number(flag('limit')) || 50,
    includeCc: !has('no-cc'), since: flag('since') || undefined, onError: warnAccount(ctx)
  }));
  rememberThreads(r.threads);
  if (ctx.asJson) return printJson(r);
  if (!r.threads.length) return say(dim(`nothing waiting on you (${r.scanned.inbound} inbound, ${r.scanned.sent} sent, last ${days} days)`));
  const width = process.stdout.columns || 120;
  const accounts = configuredAccounts();
  const acctWidth = accounts.length > 1 ? Math.min(10, Math.max(...accounts.map((a) => a.length))) + 1 : 0;
  r.threads.forEach((t, idx) => {
    const n = dim(('#' + (idx + 1)).padStart(3));
    const date = dim(fmtDate(t.received).padEnd(13));
    const from = cyan(safeText(t.from || '?').replace(/[\n\t]/g, ' ').slice(0, 22).padEnd(22));
    const acct = acctWidth ? yellow(String(t.account).slice(0, acctWidth - 1).padEnd(acctWidth)) : '';
    const marks = shown`${t.askedSomething ? paint('35', '?') : ' '}${t.addressed === 'cc' ? dim('cc') : t.addressed === 'unknown' ? dim('??') : '  '}`;
    const room = Math.max(20, width - (3 + 4 + 14 + 23 + acctWidth + 6));
    let subject = safeText(t.subject).replace(/[\n\t]/g, ' ');
    if (subject.length > room) subject = subject.slice(0, room - 1) + '…';
    if (!t.isRead) subject = bold(subject);
    say` ${marks} ${n} ${date} ${acct}${from} ${subject}`;
    const extra = [];
    if (t.myLastReplyAt) extra.push(`you replied ${fmtDate(t.myLastReplyAt)}, ${t.theirsSinceMyLast} since`);
    else if (t.messages > 1) extra.push(`${t.messages} messages, none from you`);
    if (t.snippet) extra.push(safeText(t.snippet).replace(/[\n\t]/g, ' ').slice(0, Math.max(30, width - 14)));
    if (extra.length) say(dim(`           ${extra.join(' · ')}`));
    if (has('ids')) say(dim(shown`           id: ${t.lastMessageId}`));
  });
  say(dim(shown`\n ${r.threads.length} thread(s) waiting on you · ${r.scanned.inbound} inbound / ${r.scanned.sent} sent scanned, last ${days} days · ${paint('35', '?')} = asked something · reply with: daywatch reply <n>`));
}

// --- compose, reply -------------------------------------------------------------------

function bodyFormat(ctx) {
  if (ctx.has('html')) return 'html';
  if (ctx.has('markdown') || ctx.has('md')) return 'markdown';
  return 'text';
}

const MAX_ATTACHMENT = 35 * 1024 * 1024;

/**
 * A step that sends (`sends`: --send given): a send whose outcome is not known (src/send-outcome.js) is said as "may
 * have been sent", exit code 4, never as a failure to try again; a definite refusal says "not sent" (exit 1).
 * `draft`: a draft was saved first, and is kept (not when mailcore refused it as no draft: its message says why).
 */
async function sendStep(sends, promise, { draft = false } = {}) {
  try {
    return await promise;
  } catch (e) {
    if (!sends) throw e;
    if (sendOutcomeUnknown(e)) throw unknownSend(`may have been sent: check Sent before sending again${draft ? ' (its draft may still be in Drafts: sending it from there may produce a duplicate)' : ''}`, e);
    e.message = `not sent: ${e.message}${draft && !draftRefused(e) ? ' — the draft is kept in your Drafts folder' : ''}`;
    throw e;
  }
}

/**
 * Where a draft is after a call that changed it: mailcore (0.4.1) gives back the id to use next (`draftId`: IMAP and
 * JMAP write the draft again under a new id, and the one before is gone) and its changeKey. Every call that follows
 * takes these, never the first id. → { id, changeKey }.
 */
export function nextDraft(draft, r) {
  return { id: r?.draftId || draft.id, changeKey: r?.changeKey || draft.changeKey };
}

/** A new mail: saved as a draft, or sent with --send. Files with --attach, images in an HTML body with --inline. */
export async function compose(ctx) {
  const { flag, flagAll, has, dim, green } = ctx;
  const to = (flag('to') || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  const cc = (flag('cc') || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  const subject = flag('subject') || '';
  let body = flag('body');
  const send = has('send');
  const format = bodyFormat(ctx);

  if (to.length === 0 || !subject) {
    throw new Error('usage: daywatch compose --to a@b[,c@d] --subject S [--cc ...] [--body "..."] [--markdown|--html] [--attach F]... [--inline IMG]... [--send]\n(body can also be piped on stdin; --inline embeds an image for an HTML body as <img src="cid:FILENAME">)');
  }
  const inlinePaths = flagAll('inline');
  if (inlinePaths.length && format === 'text') throw new Error('--inline needs an HTML body: add --markdown or --html (reference the image as ![alt](cid:FILENAME) or <img src="cid:FILENAME">)');
  const attachPaths = [...inlinePaths.map((p) => ({ p, inline: true })), ...flagAll('attach').map((p) => ({ p, inline: false }))];
  // every file is there and small enough before anything is made of the mail
  for (const { p } of attachPaths) {
    const abs = path.resolve(p);
    let size;
    try { size = fs.statSync(abs).size; } catch { throw new Error(`${abs} cannot be read: nothing was saved`); }
    if (size > MAX_ATTACHMENT) throw new Error(`${abs} is ${fmtSize(size)} — too large to attach`);
  }
  if (body == null) {
    if (process.stdin.isTTY) {
      throw new Error('no body: pass --body "..." or pipe it (e.g. echo "hi" | daywatch compose ...)');
    }
    body = await readStdinBody('pass --body "..." or pipe it (e.g. echo "hi" | daywatch compose ...)');
  }
  requireBody(body);

  const account = flag('account');
  const prepared = prepareBody(body, format);
  body = prepared.body;
  const bodyType = prepared.bodyType;
  if (attachPaths.length === 0) {
    await spin(ctx, send ? 'sending…' : 'saving draft…', sendStep(send, withAuthRetry((c) => c.createMessage({ to, cc, subject, body, bodyType, send }), null, account)));
    if (send) {
      say`${green('✓ sent')} to ${to.join(', ')}${cc.length ? ' (cc ' + cc.join(', ') + ')' : ''}`;
    } else {
      say`${green('✓ draft saved')} to your Drafts folder — review and send from any mail client`;
      say(dim('  (or rerun with --send to send directly)'));
    }
    return;
  }

  // With attachments: the draft first, each file attached to it, then sent if asked (Exchange cannot create and send
  // with attachments in a single call). Each attachment writes the draft again on IMAP and JMAP, under a new id: the
  // id (and changeKey) each call gives back is the one the next call takes (nextDraft).
  const made = await withAuthRetry((c) => c.createMessage({ to, cc, subject, body, bodyType, send: false }), null, account);
  let draft = { id: made.draftId, changeKey: made.changeKey };
  for (const { p, inline } of attachPaths) {
    const abs = path.resolve(p);
    const data = fs.readFileSync(abs);
    if (data.length > MAX_ATTACHMENT) throw new Error(`${abs} is ${fmtSize(data.length)} — too large to attach`);
    const { id, changeKey } = draft;
    const r = await withAuthRetry((c) =>
      c.addAttachment(id, changeKey, {
        name: path.basename(abs),
        contentBase64: data.toString('base64'),
        contentType: mimeFor(abs),
        inline,
        contentId: path.basename(abs)
      }), null, id
    );
    draft = nextDraft(draft, r);
    say`  ${inline ? '🖼  embedded' : '📎 attached'} ${path.basename(abs)} ${dim('(' + fmtSize(data.length) + ')')}`;
  }
  if (send) {
    const { id, changeKey } = draft;
    await spin(ctx, 'sending…', sendStep(true, withAuthRetry((c) => c.sendItem(id, changeKey), null, id), { draft: true }));
    say`${green('✓ sent')} to ${to.join(', ')}${cc.length ? ' (cc ' + cc.join(', ') + ')' : ''} with ${attachPaths.length} attachment(s)`;
  } else {
    say`${green('✓ draft saved')} with ${attachPaths.length} attachment(s) — review and send from any mail client`;
  }
}

/** A reply (--all: to everyone): a draft, or sent with --send. The body: --body, stdin, or $EDITOR at a terminal. */
export async function reply(ctx) {
  const { flag, has, dim, green } = ctx;
  const token = ctx.positional(0);
  if (!token) throw noReference('message', 'daywatch reply N | <id> [--all] [--body "..."] [--markdown|--html] [--send]   (body: --body, piped stdin, or $EDITOR)', 'daywatch reply 1 --body "…"');
  const id = withAccount(ctx, resolveId(token, { fresh: true }));
  const all = has('all');
  const send = has('send');
  let body = flag('body');
  if (body == null && !process.stdin.isTTY) {
    body = await readStdinBody(`pass --body "..." or pipe it (e.g. echo "hi" | daywatch reply ${asTyped(token)})`);
  }
  if (body == null) {
    const { composeInEditor } = await import('../compose-editor.js');
    const m = await spin(ctx, 'reading…', readMessage(id, { bodyType: 'Text' }));
    body = composeInEditor(m, { all }); // throws (nothing saved or sent) when the edit is abandoned or left empty
  }
  requireBody(body);
  const prepared = prepareBody(body, bodyFormat(ctx));
  // the draft saved first, then (--send) sent: only the send's failure is judged sent or not (src/send-outcome.js), a
  // failure to save the draft is one where nothing was sent
  let r = await spin(ctx, 'saving draft…', replyTo(id, prepared.body, { all, send: false, bodyType: prepared.bodyType }));
  if (send) {
    await spin(ctx, 'sending…', sendStep(true, sendDraft(r.draftId, r.changeKey), { draft: true }));
    r = { ...r, sent: true };
  }
  if (r.sent) say`${green('✓ sent')}${(all ? ' (reply-all)' : ' (reply)')}`;
  else say`${green('✓ draft saved')} to your Drafts folder${all ? ' (reply-all)' : ''} — review and send from any mail client ${dim('(or rerun with --send)')}`;
}
