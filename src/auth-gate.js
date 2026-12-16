// Back off from an account whose sign-in is rejected. Every attempt is a failed login on the server (up to 3 per
// check: a retry, then the password read again from where it comes from), and retrying every 30 s can lock the
// account out. After a rejection the watcher's checks, push stream and calendar refresh all pause for that account on
// a growing schedule, or until what it signs in with changes (another daywatch command read the password again,
// `daywatch setup` stored a new one, a Microsoft sign-in was made again). The person is told once, and again when
// sign-in works. mailcore's watcher asks the gate (its authGate option, one per account).

import crypto from 'node:crypto';
import { keychainGet, loadState, updateState } from './config.js';
import { notifyMac } from './notify.js';

const SCHEDULE_MIN = [2, 5, 15, 30, 60];

export function createAuthGate(account, { log, hint, notify = notifyMac }) {
  let s = null; // { since, failures, retryAt, fp, message }

  // what the next attempt would sign in with — no 1Password call here
  const fingerprint = () => {
    try {
      const c = loadState().creds?.[account] || {};
      // (a Microsoft sign-in made again is a new attempt too: its tokens are part of what it signs in with)
      const ms = keychainGet(`microsoft:${account}`);
      return crypto.createHash('sha256').update(`${c.username}|${c.domain}|${keychainGet(account) || ''}|${ms ? JSON.parse(ms).signed_in_at ?? '' : ''}`).digest('hex');
    } catch {
      return '';
    }
  };
  // state.json's "auth": this account's pause, changed under the state's lock (what else is noted there is kept)
  const persist = () => {
    try {
      updateState((st) => {
        const auth = { ...(st.auth || {}) };
        if (s) auth[account] = { since: s.since, failures: s.failures, retryAt: s.retryAt, message: s.message };
        else if (!Object.hasOwn(auth, account)) return false;
        else delete auth[account];
        st.auth = auth;
      });
    } catch {}
  };
  persist(); // a restarted watcher starts unpaused

  return {
    /** True while sign-in for this account is paused. */
    blocked() {
      if (!s || Date.now() >= s.retryAt) return false;
      if (fingerprint() === s.fp) return true;
      log(`[${account}] credentials changed — retrying sign-in now`);
      s.retryAt = 0;
      return false;
    },
    /** An auth error survived the retry and the password read again. */
    failed(e) {
      const now = Date.now();
      if (s && now < s.retryAt) return; // another path already reported this round
      const failures = (s?.failures || 0) + 1;
      const wait = SCHEDULE_MIN[Math.min(failures, SCHEDULE_MIN.length) - 1];
      s = { since: s?.since || now, failures, retryAt: now + wait * 60e3, fp: fingerprint(), message: e.message };
      persist();
      log(`[${account}] sign-in rejected (${failures}×) — pausing checks for ${wait} min so the account does not get locked out`);
      if (failures === 1) {
        notify('daywatch ⚠️ sign-in rejected', `${account}: checks paused. ${hint} Then run daywatch test to retry at once.`);
      }
    },
    /** A sign-in succeeded. */
    ok() {
      if (!s) return;
      log(`[${account}] sign-in works again`);
      notify('daywatch ✅', `${account}: sign-in works again — checks resumed`);
      s = null;
      persist();
    }
  };
}
