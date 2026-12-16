// The 1Password CLI (`op`): secret references read with `op read`, items
// looked up (never revealed) with `op item get` / `op item list`.
//
// Two ways in: the desktop app's integration (the app asks for Touch ID when
// needed: Settings → Developer → Integrate with 1Password CLI), or a service
// account, whose token is handed to `op` in its environment
// (OP_SERVICE_ACCOUNT_TOKEN) for that one call: never in its arguments, never
// in a message. A secret read here is returned, never logged; what `op`
// says when it fails is turned into a reason of our own (OpError.code).
//
// A secret reference: op://<vault>/<item>[/<section>]/<field>. Kept by IDs
// (op://<vaultId>/<itemId>/password), it survives the item or the vault being
// renamed; one pasted with names (1Password's "Copy Secret Reference") is
// resolved to IDs once, when it is saved.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from './config.js';

/** DAYWATCH_OP_BIN: the one `op` to run (tests point it at a stand-in); otherwise PATH's, then Homebrew's. */
const candidates = () => (process.env.DAYWATCH_OP_BIN ? [process.env.DAYWATCH_OP_BIN] : ['op', '/opt/homebrew/bin/op', '/usr/local/bin/op']);
/**
 * Whether the 1Password CLI is on this computer at all (found, as runOp would look for it; not run: running it may
 * ask for Touch ID). Not there, a 1Password item is not offered as where a password comes from.
 */
export function opInstalled() {
  return candidates().some((c) => {
    const where = c.includes('/') ? [c] : (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d || '.', c));
    return where.some((f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } });
  });
}
const TIMEOUT_MS = 120_000; // a Touch ID prompt waits for the person
/** A 1Password ID (vault, item): 26 lowercase letters and digits. */
export const OP_ID = /^[a-z0-9]{26}$/;

export class OpError extends Error {
  constructor(code, message) { super(message); this.code = code; this.name = 'OpError'; }
}

// what to do about each reason, said once
export const OP_FIX = {
  NOT_INSTALLED: 'install the 1Password CLI: brew install 1password-cli',
  LOCKED: 'unlock 1Password (and allow the request when it asks)',
  UNAVAILABLE: 'open and unlock 1Password; Settings → Developer → Integrate with 1Password CLI',
  NOT_FOUND: 'the item, its vault or its field is gone or was moved: link the item again (daywatch setup)',
  NO_TOKEN: 'store the service account token: daywatch op-token set',
  TOKEN: 'the service account token was refused: store a valid one with daywatch op-token set',
  BAD_REF: 'a secret reference reads op://<vault>/<item>/<field>',
  TIMEOUT: '1Password did not answer in time (a prompt left open?): try again',
  ERROR: 'run: daywatch test'
};

// what each reason is said as: op's own words are never repeated (they can quote what it was given)
export const OP_SAID = {
  NOT_INSTALLED: 'the 1Password CLI (op) is not installed',
  LOCKED: '1Password is locked, or the request was not allowed',
  UNAVAILABLE: '1Password could not be reached',
  NOT_FOUND: 'the item, its vault or its field was not found',
  NO_TOKEN: 'no service account token is stored',
  TOKEN: 'the service account token was refused',
  BAD_REF: 'that is not a secret reference',
  TIMEOUT: '1Password did not answer in time',
  ERROR: 'op failed'
};
/** The reasons that mean 1Password is out of reach for now: a password kept from before may stand in meanwhile. */
export const OP_TRANSIENT = ['LOCKED', 'UNAVAILABLE', 'TIMEOUT', 'NOT_INSTALLED'];

/**
 * Why op failed, from what it printed. What is quoted in it (an item's title,
 * a reference) is taken out first: a title with "locked" in it says nothing.
 * Not found is looked for before anything said in free text.
 */
export function classify(stderr) {
  const s = String(stderr || '').replace(/"[^"\n]*"|'[^'\n]*'|“[^”\n]*”/g, '""');
  if (/isn'?t (an item|a vault|a field)|\bnot found\b|\bno item\b|could(?: not|n'?t) find|does not exist|no such|more than one item/i.test(s)) return 'NOT_FOUND';
  if (/parsing secret reference|invalid secret reference|not a valid secret reference/i.test(s)) return 'BAD_REF';
  if (/OP_SERVICE_ACCOUNT_TOKEN|service account|invalid token|token is invalid|DecodeSACredentials|unauthori[sz]ed|\b401\b/i.test(s)) return 'TOKEN';
  if (/authoriz\w*(?: prompt)? (?:was )?(?:dismissed|denied|timeout|timed out)|\bapp is locked\b|\b1Password is locked\b|\bvault is locked\b/i.test(s)) return 'LOCKED';
  if (/desktop app|not currently signed in|no accounts? (configured|found)|couldn'?t connect|cannot connect|could not connect|connection (reset|refused)|integrat/i.test(s)) return 'UNAVAILABLE';
  return 'ERROR';
}

/** An error of a reason, in fixed words. */
export const opError = (code) => new OpError(code, `${OP_SAID[code] || OP_SAID.ERROR} — ${OP_FIX[code] || OP_FIX.ERROR}`);

/**
 * Run op with these arguments. `token`: a service account's (its environment,
 * this call only); without one, the desktop app's integration is used, and a
 * token set in this process's environment is not passed on. Resolves to stdout.
 */
export function runOp(args, { token = null, timeout = TIMEOUT_MS } = {}) {
  const env = childEnv({ opToken: token }); // no account's password variable either
  const bins = candidates();
  return new Promise((resolve, reject) => {
    const tryBin = (i) => {
      if (i >= bins.length) return reject(opError('NOT_INSTALLED'));
      // stdin closed at once: op reads item specifiers from a piped stdin, and must never wait on one
      const child = execFile(bins[i], args, { env, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if (err.code === 'ENOENT') return tryBin(i + 1);
        if (err.killed || err.signal) return reject(opError('TIMEOUT'));
        reject(opError(classify(stderr)));
      });
      child.stdin?.on('error', () => {}).end();
    };
    tryBin(0);
  });
}

const badRef = () => opError('BAD_REF');

/** op://vault/item[/section]/field[?query] → its parts; throws (BAD_REF) when it is not one. */
export function parseRef(ref) {
  const m = /^op:\/\/([^?]+)(?:\?(.*))?$/.exec(String(ref ?? '').trim());
  if (!m) throw badRef(ref);
  const parts = m[1].split('/');
  if (parts.length < 3 || parts.length > 4 || parts.some((p) => !p.trim() || /[\x00-\x1f]/.test(p))) throw badRef(ref);
  const [vault, item, ...rest] = parts;
  return { vault, item, section: rest.length === 2 ? rest[0] : null, field: rest[rest.length - 1], query: m[2] ?? null };
}

export const formatRef = ({ vault, item, section = null, field, query = null }) => `op://${vault}/${item}/${section ? `${section}/` : ''}${field}${query ? `?${query}` : ''}`;

/** A reference whose vault and item are IDs: what is stored. */
export const isIdRef = (ref) => { try { const r = parseRef(ref); return OP_ID.test(r.vault) && OP_ID.test(r.item); } catch { return false; } };

/** The secret a reference names, exactly (--no-newline: op adds nothing to it, so nothing is taken off). Never logged. */
export async function opRead(ref, { token = null } = {}) {
  parseRef(ref);
  return runOp(['read', '--no-newline', ref], { token });
}

/** What is kept of an item: no field values, only whether a field holds one. */
function summary(it) {
  return {
    id: String(it?.id || ''),
    title: String(it?.title || ''),
    category: String(it?.category || '').toUpperCase(),
    vault: { id: String(it?.vault?.id || ''), name: String(it?.vault?.name || '') },
    urls: (Array.isArray(it?.urls) ? it.urls : []).map((u) => String(u?.href || '')).filter(Boolean),
    ...(Array.isArray(it?.fields) ? {
      fields: it.fields.map((f) => ({ id: String(f?.id || ''), label: String(f?.label || ''), purpose: String(f?.purpose || ''), section: f?.section?.id || null, filled: typeof f?.value === 'string' && f.value !== '' }))
    } : {})
  };
}

const unreadable = () => new OpError('ERROR', '1Password: its answer could not be read');

/**
 * One item by its IDs, revealed, as one snapshot: what it is (as getItem) and
 * the value of its password field. For linking: the websites checked and the
 * password used are the same item's at the same moment. The value is never logged.
 */
export async function getItemRevealed(itemId, vaultId) {
  const out = await runOp(['item', 'get', String(itemId), '--vault', String(vaultId), '--reveal', '--format', 'json']);
  let it;
  try { it = JSON.parse(out); } catch { throw unreadable(); }
  const fields = Array.isArray(it?.fields) ? it.fields : [];
  const pw = fields.find((f) => (f?.id === 'password' || f?.purpose === 'PASSWORD' || String(f?.label || '').toLowerCase() === 'password') && !f?.section)
    || fields.find((f) => f?.id === 'password' || f?.purpose === 'PASSWORD' || String(f?.label || '').toLowerCase() === 'password');
  // another field's value of the same snapshot (a username reference's), by its ID or label
  const value = (name) => { const f = fields.find((x) => x?.id === name || String(x?.label || '').toLowerCase() === String(name).toLowerCase()); return typeof f?.value === 'string' ? f.value : ''; };
  return { item: summary(it), password: typeof pw?.value === 'string' ? pw.value : '', value };
}

/** One item, by ID or title (in a vault, by ID or name): its IDs, title, vault, websites and fields, no secret. */
export async function getItem(item, { vault = null, token = null } = {}) {
  const args = ['item', 'get', String(item), '--format', 'json'];
  if (vault) args.push('--vault', String(vault));
  const out = await runOp(args, { token });
  try { return summary(JSON.parse(out)); } catch { throw unreadable(); }
}

/** The Login and Password items (no field, no secret): IDs, title, vault, websites. */
export async function listItems({ token = null, categories = ['Login', 'Password'] } = {}) {
  const out = await runOp(['item', 'list', '--categories', categories.join(','), '--format', 'json'], { token });
  let list;
  try { list = JSON.parse(out || '[]'); } catch { throw unreadable(); }
  return (Array.isArray(list) ? list : []).map((it) => { const { fields: _f, ...rest } = summary(it); return rest; });
}

/** Whether an item (looked up with its fields) has a field of this name or ID. */
export const hasField = (item, name) => !item.fields || item.fields.some((f) => fieldIs(f, name));
const fieldIs = (f, name) => f.id === name || f.label.toLowerCase() === name.toLowerCase() || f.purpose === name.toUpperCase();
/** The name of a field in a reference: its ID when it is a plain one, else its label. */
const fieldName = (f) => (/^[\w-]+$/.test(f.id) ? f.id : f.label);

/**
 * The references of an item's password (and, `username: true`, of its
 * username when it holds one), by IDs. Throws NOT_FOUND when it has no password.
 */
export function itemRefs(item, { username = true } = {}) {
  const fields = item.fields || [];
  const pw = fields.find((f) => fieldIs(f, 'password') && !f.section) || fields.find((f) => fieldIs(f, 'password'));
  if (!pw) throw new OpError('NOT_FOUND', `the 1Password item "${item.title}" has no password field`);
  const user = username ? fields.find((f) => fieldIs(f, 'username') && f.filled) : null;
  const ref = (f) => formatRef({ vault: item.vault.id, item: item.id, section: f.section && /^[\w-]+$/.test(f.section) ? f.section : null, field: fieldName(f) });
  return { password: ref(pw), ...(user ? { username: ref(user) } : {}) };
}

/**
 * A reference as typed or pasted (names or IDs), checked against 1Password
 * (the item is looked up, never revealed): the same reference by IDs, and the
 * item it names. { ref, item }
 */
export async function resolveRef(ref, { token = null } = {}) {
  const r = parseRef(ref);
  const it = await getItem(r.item, { vault: r.vault, token });
  if (!it.id || !it.vault.id) throw new OpError('NOT_FOUND', `1Password did not say which item "${r.item}" is`);
  if (!hasField(it, r.field)) throw new OpError('NOT_FOUND', `the 1Password item "${it.title}" has no field "${r.field}"`);
  return { ref: formatRef({ ...r, vault: it.vault.id, item: it.id }), item: it };
}

/** What to show for a linked item: { item, vault } (a reference by names says them; by IDs, nothing more is known). */
export function refLabel(ref) {
  try {
    const r = parseRef(ref);
    return { item: OP_ID.test(r.item) ? '' : r.item, vault: OP_ID.test(r.vault) ? '' : r.vault };
  } catch { return { item: '', vault: '' }; }
}
