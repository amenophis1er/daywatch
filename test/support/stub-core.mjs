// Loaded with `node --import` by the mail, calendar and watcher tests: daywatch's mailcore instance (src/core.js) is
// given a stand-in for the client of each account, so that no server is reached and everything above the client
// (mailcore's merging, threads, attachments, replies, calendar, its watcher and cache; daywatch's commands) runs as it
// does. The stand-in answers from DW_STUB (a JSON file: { messages: { <account>: [...] }, events: { <account>: [...] },
// calendars, freebusy }, read again at each call) and notes each call in DW_STUB_LOG, one JSON line each:
// { m: <method>, account, args, pid } (pid: which process asked, a command or the watcher). There is no push stream (the watcher polls), and a request (a rule's webhook) is
// noted as { m: 'fetch' }, never sent. An event whose id holds "slow" is read only once a file named "release" is in
// DAYWATCH_HOME (a test switches a setting while the read waits); with `eventsHeld` in the fixture, a listing of events
// answers only once a file named "release-events" is there (the agenda filled after it is on screen). An event whose id holds "flip" is an appointment
// the first time it is read and a meeting after (a tool reads it once, then the calendar function again). A reply
// draft is kept (in this process) and read back like a message: addressed as a server would address it (reply: the
// sender; reply-all: the sender and every To and Cc, the account's own address left out). A send (sendItem,
// createMessage with send) fails as the fixture's `sendFails` says: 'unknown' (JMAP's SEND_UNKNOWN), 'ews-unknown'
// (Exchange's words for a send that may have gone), 'refused' (an SMTP 550), 'gateway' (the HTTP 502 a gateway in
// front of Exchange answers, mailcore's words), 'connect-timeout' and 'greeting-timeout' (nodemailer's, before anything
// was handed over), 'not-a-draft' (mailcore's NOT_A_DRAFT: the draft was sent or moved elsewhere); a calendar change that notifies fails as `calendarFails` says: 'reset' (the connection broke once
// the request was sent), 'refused' (a 403), 'gateway', 'google-5xx' (Google's 503, mailcore's words). The drafts
// folder lists the fixture's messages of folder "drafts" and the drafts made in this process.
//
// Drafts behave as mailcore 0.4.1 says IMAP and JMAP do. A draft is a message of the drafts folder that is not
// `draft: false` (a mail filed in Drafts by hand carries no draft flag). updateDraft, addAttachment, removeAttachment,
// sendItem and deleteDraft act on a draft only and refuse anything else as mailcore's notADraft does (code
// NOT_A_DRAFT, sentNothing: true, nothing done); a changeKey is never taken for an id. updateDraft, addAttachment and
// removeAttachment write the draft again under a NEW id, returned as draftId (and as its changeKey, as IMAP does), and
// the id from before is no longer a draft (nor there): a caller that keeps the first id is refused at its next call.
// A sent or deleted draft is gone too (a send whose outcome is not known keeps it). With `draftFlagNotKept` in the
// fixture, every draft written (made, replied, rewritten) fails as mailcore's DRAFT_FLAG_NOT_KEPT, nothing saved.
import fs from 'node:fs';

const core = await import(new URL('../../src/core.js', import.meta.url).href);
const fixture = () => JSON.parse(fs.readFileSync(process.env.DW_STUB, 'utf8'));
const note = (m, account, args) => fs.appendFileSync(process.env.DW_STUB_LOG, JSON.stringify({ m, account, args, pid: process.pid }) + '\n');

const lc = (s) => String(s || '').toLowerCase();
/** The failure a fixture asks of a send or a calendar change that notifies, thrown (none: nothing). */
function failAs(kind) {
  if (kind === 'not-a-draft') throw notADraft('(the draft)');
  if (kind === 'unknown') throw Object.assign(new Error('the server may have sent it: check Sent before sending again'), { code: 'SEND_UNKNOWN' });
  if (kind === 'ews-unknown') throw new Error('SendItem failed: ErrorInternalServerError. It may still have been sent: look in Sent before trying again.');
  if (kind === 'reset') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  if (kind === 'refused') throw Object.assign(new Error('550 5.1.1 recipient refused'), { responseCode: 550, code: 'EENVELOPE' });
  if (kind === 'gateway') throw new Error('EWS HTTP 502: <html><body>502 Bad Gateway</body></html>');
  if (kind === 'google-5xx') throw new Error('Google answered 503 for that change (backendError): The service is currently unavailable.');
  if (kind === 'connect-timeout') throw Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT', command: 'CONN' });
  if (kind === 'greeting-timeout') throw Object.assign(new Error('Greeting never received'), { code: 'ETIMEDOUT', timeoutType: 'GREETING_TIMEOUT', command: 'CONN' });
}
/** How many times each "flip" event was read, in this process. */
const flips = new Map();
/** The drafts made (or written again) in this process, by id. */
const drafts = new Map();
/** The fixture's drafts written again, sent or deleted in this process: no longer there. */
const gone = new Set();
/** How many drafts were written in this process (each gets a new id). */
let made = 0;
let replies = 0;
/** mailcore's refusal of a draft-only call on what is not a draft (client.js notADraft). */
const notADraft = (id) => Object.assign(new Error(`not a draft: ${id}`), { code: 'NOT_A_DRAFT', sentNothing: true });
/** A message as a listing gives it: without its bodies. */
const listed = ({ body, html, ...m }) => m;

function client(account) {
  const f = new Proxy({}, { get: (_, k) => fixture()[k] }); // (read again at each call: a kept client sees a fixture changed since)
  const mail = () => (f.messages?.[account] || []).map((m) => ({ account, folder: 'inbox', ...m })).filter((m) => !gone.has(m.id));
  const events = () => (f.events?.[account] || []).map((e) => ({ account, ...e }));
  /** A server whose Drafts keeps no draft flag (the fixture's draftFlagNotKept): nothing is written, as mailcore says. */
  const flagKept = () => {
    if (fixture().draftFlagNotKept) throw Object.assign(new Error('the mail server does not keep the draft flag (\\Draft) in its Drafts folder (Drafts): no draft was saved, and an existing one is left as it was'), { code: 'DRAFT_FLAG_NOT_KEPT' });
  };
  /** A draft id not given before in this process, nor the fixture's. */
  const newId = () => {
    const taken = (id) => drafts.has(id) || gone.has(id) || (f.messages?.[account] || []).some((m) => m.id === id);
    let id;
    do id = `${account}:draft-${++made}`; while (taken(id));
    return id;
  };
  /** The draft `id` names (made here, or the fixture's), else mailcore's NOT_A_DRAFT. */
  const draftOf = (id) => {
    const d = drafts.get(id) || mail().find((m) => m.id === id);
    if (!d || d.account !== account || d.folder !== 'drafts' || d.draft === false) throw notADraft(id);
    return d;
  };
  /** The draft written again with `change` made to it, under a new id; the one before is gone. → the new id. */
  const rewrite = (id, change) => {
    const d = draftOf(id);
    flagKept();
    const next = newId();
    const copy = { ...d, id: next, changeKey: next, to: [...(d.to || [])], cc: [...(d.cc || [])], attachments: [...(d.attachments || [])] };
    change(copy);
    drafts.delete(id);
    gone.add(id);
    drafts.set(next, copy);
    return next;
  };
  /** A reply draft of message `id`, kept to be read back. */
  const keepDraft = (id, body, all) => {
    flagKept();
    const m = mail().find((x) => x.id === id) || {};
    const self = `me@${account}.example.invalid`;
    const people = (list) => (list || []).filter((r) => r.email && r.email !== self);
    const to = [{ name: m.fromName, email: m.fromEmail }, ...(all ? people(m.to) : [])];
    const draftId = `${account}:reply-${++replies}`;
    drafts.set(draftId, { id: draftId, changeKey: 'rk', account, folder: 'drafts', received: new Date().toISOString(), subject: `Re: ${m.subject || ''}`, fromEmail: self, to, cc: all ? people(m.cc) : [], body, isRead: true, attachments: [] });
    return { draftId, changeKey: 'rk' };
  };
  return {
    async findInbox(o = {}) {
      note('findInbox', account, [o]);
      // (the drafts folder: the fixture's, and the drafts made in this process)
      let items = [...mail(), ...[...drafts.values()].filter((d) => d.account === account)].filter((m) => m.folder === (o.folder || 'inbox'));
      if (o.senderContains) items = items.filter((m) => lc(m.fromName).includes(lc(o.senderContains)) || lc(m.fromEmail).includes(lc(o.senderContains)));
      if (o.subjectContains) items = items.filter((m) => lc(m.subject).includes(lc(o.subjectContains)));
      if (o.unreadOnly) items = items.filter((m) => !m.isRead);
      if (o.hasAttachments) items = items.filter((m) => m.hasAttachments);
      for (const t of o.text || []) items = items.filter((m) => lc(m.subject + ' ' + m.body).includes(lc(t)));
      items.sort((a, b) => new Date(b.received) - new Date(a.received));
      return items.slice(o.offset || 0, (o.offset || 0) + (o.limit || 25)).map(listed);
    },
    async getMessage(id, o = {}) {
      note('getMessage', account, [id, o]);
      const m = mail().find((x) => x.id === id) || drafts.get(id);
      if (!m) throw new Error(`no message ${id}`);
      const { html, ...rest } = m;
      return o.bodyType === 'HTML' && html ? { ...rest, body: html, bodyType: 'HTML' } : { ...rest, bodyType: 'Text' };
    },
    async getAttachment(attachmentId, messageId) {
      note('getAttachment', account, [attachmentId, messageId]);
      const a = mail().find((x) => x.id === messageId).attachments.find((x) => x.id === attachmentId);
      return { name: a.name, contentType: a.contentType, content: Buffer.from(a.content) };
    },
    async selfEmail() { return `me@${account}.example.invalid`; },
    async bulkFlags(ids) { return new Map(ids.map((id) => [id, !!mail().find((m) => m.id === id)?.isBulk])); },
    async createMessage(o) {
      note('createMessage', account, [o]);
      if (o.send) { failAs(fixture().sendFails); return { sent: true, draftId: null, changeKey: null }; }
      flagKept();
      const id = newId();
      drafts.set(id, { id, changeKey: 'ck0', account, folder: 'drafts', received: new Date().toISOString(), subject: o.subject, fromEmail: `me@${account}.example.invalid`, to: (o.to || []).map((email) => ({ email })), cc: (o.cc || []).map((email) => ({ email })), body: o.body, isRead: true, attachments: [] });
      return { draftId: id, changeKey: 'ck0' };
    },
    async addAttachment(draftId, changeKey, a) {
      note('addAttachment', account, [draftId, changeKey, { ...a, contentBase64: undefined, content: Buffer.from(a.contentBase64, 'base64').toString('utf8') }]);
      const attachmentId = `att-${draftId.replace(/\W/g, '')}-${a.name}`;
      const next = rewrite(draftId, (d) => d.attachments.push({ id: attachmentId, name: a.name, contentType: a.contentType, inline: !!a.inline, size: Buffer.from(a.contentBase64, 'base64').length }));
      return { attachmentId, changeKey: next, draftId: next };
    },
    async removeAttachment(draftId, changeKey, attachmentId) {
      note('removeAttachment', account, [draftId, changeKey, attachmentId]);
      const next = rewrite(draftId, (d) => { d.attachments = d.attachments.filter((x) => x.id !== attachmentId); });
      return { changeKey: next, draftId: next };
    },
    async sendItem(draftId, changeKey) {
      note('sendItem', account, [draftId, changeKey]);
      draftOf(draftId);
      failAs(fixture().sendFails);
      drafts.delete(draftId);
      gone.add(draftId);
      return true;
    },
    async updateDraft(o) {
      note('updateDraft', account, [o]);
      const next = rewrite(o.id, (d) => {
        for (const k of ['subject', 'body']) if (o[k] !== undefined) d[k] = o[k];
        for (const k of ['to', 'cc', 'bcc']) if (o[k] !== undefined) d[k] = o[k].map((email) => ({ email }));
      });
      return { draftId: next, changeKey: next };
    },
    async deleteDraft(id, changeKey) { note('deleteDraft', account, [id, changeKey]); draftOf(id); drafts.delete(id); gone.add(id); return true; },
    async deleteItem(id, changeKey) { note('deleteItem', account, [id, changeKey]); return true; },
    async markRead(id, changeKey, isRead) { note('markRead', account, [id, changeKey, isRead]); return true; },
    async draftReply(id, changeKey, body, o) { note('draftReply', account, [id, changeKey, body, o]); return keepDraft(id, body, false); },
    async draftReplyAll(id, changeKey, body, o) { note('draftReplyAll', account, [id, changeKey, body, o]); return keepDraft(id, body, true); },
    async findCalendars(o) { note('findCalendars', account, [o]); return f.calendars?.[account] || []; },
    async findEvents(o) {
      note('findEvents', account, [o]);
      while (fixture().eventsHeld && !fs.existsSync(`${process.env.DAYWATCH_HOME}/release-events`)) await new Promise((r) => setTimeout(r, 20));
      return events();
    },
    async getEvent(id) {
      note('getEvent', account, [id]);
      while (/slow/.test(id) && !fs.existsSync(`${process.env.DAYWATCH_HOME}/release`)) await new Promise((r) => setTimeout(r, 20));
      const e = events().find((x) => x.id === id);
      if (!e) throw new Error(`no event ${id}`);
      // an event whose id holds "flip" reads as an appointment the first time, as a meeting every time after
      if (/flip/.test(id)) { const n = (flips.get(id) || 0) + 1; flips.set(id, n); return { ...e, isMeeting: n > 1 }; }
      return e;
    },
    async createEvent(o) { note('createEvent', account, [o]); if (o.notify) failAs(fixture().calendarFails); return { id: `${account}:new-1`, invitationsSent: !!(o.notify && o.attendees?.length) }; },
    async updateEvent(o) { note('updateEvent', account, [o]); if (o.notify) failAs(fixture().calendarFails); return { id: o.id }; },
    async deleteEvent(id, changeKey, o) { note('deleteEvent', account, [id, changeKey, o]); if (o?.notify) failAs(fixture().calendarFails); return true; },
    async respondToEvent(id, changeKey, response, o) { note('respondToEvent', account, [id, changeKey, response, o]); if (o?.notify) failAs(fixture().calendarFails); return true; },
    async getFreeBusy(o) { note('getFreeBusy', account, [o]); return f.freebusy || []; },
    async close() {}
  };
}

core.core.client = async (name) => client(core.core.account(name).name);
core.core.stream = async (name) => { note('stream', name, []); throw new Error('no push in tests'); };
globalThis.fetch = async (url, init = {}) => { note('fetch', null, [String(url), { method: init.method, body: init.body }]); return { ok: true, status: 200 }; };
