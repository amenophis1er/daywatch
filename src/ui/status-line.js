// The status line: whether the watcher runs (its hello on the events socket, src/ui/live.js), and each account as
// `daywatch status` knows it (its last check, push, a paused sign-in), read from config.json and state.json every few
// seconds, never from a server. With no watcher it says so, once, and what that means.

import { useState, useEffect } from 'react';
import { loadConfig } from '../config.js';
import { accountsState, agoText } from '../commands/status.js';
import { pad2 } from '../commands/shared.js';
import { html } from './h.js';
import { one } from './text.js';

const READ_EVERY_MS = 5000;

/** What the state file says now (nothing when there are no settings). */
export function readStatus(watcherRunning) {
  let cfg = null;
  try { cfg = loadConfig(); } catch { /* no settings: no account */ }
  return accountsState(cfg, { watcherRunning });
}

/** The accounts' state, read again every few seconds and whenever the watcher comes or goes. */
export function useStatus(watcherRunning, read = readStatus) {
  const [st, setSt] = useState(() => read(watcherRunning));
  useEffect(() => {
    const again = () => { try { setSt(read(watcherRunning)); } catch { /* kept as it was */ } };
    again();
    const t = setInterval(again, READ_EVERY_MS);
    return () => clearInterval(t);
  }, [watcherRunning, read]);
  return st;
}

/** What is said when no watcher runs: once, in the status line. */
export const NO_WATCHER = 'no watcher runs: mail is read from the servers, every 30 s and on R, and nothing arrives live (daywatch watch starts one)';

/** What is said when something holds the watcher's socket but does not answer as a watcher (src/ui/live.js). */
export const NOT_ANSWERING = 'the watcher is not answering (its socket is held, but no watcher greets): mail is read from the servers, every 30 s and on R; tried again in a while';

/** Two rows: the watcher (or what its absence means), then each account. */
export function StatusLine({ st, connected, notAnswering = false }) {
  const hm = (iso) => { const d = new Date(iso); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const accounts = st.accounts.map((a, i) => {
    const dot = !connected ? '' : a.push === 'connected' ? html`<Text color="green">● </Text>` : a.push === 'reconnecting' ? html`<Text color="yellow">○ </Text>` : html`<Text dimColor>○ </Text>`;
    const state = a.signIn.paused
      ? html`<Text color="red"> sign-in paused${Date.parse(a.signIn.retryAt) > Date.now() ? ` until ${hm(a.signIn.retryAt)}` : ''}</Text>`
      : html`<Text dimColor> ${a.lastCheck ? `checked ${agoText(Date.parse(a.lastCheck))}` : 'never checked'}</Text>`;
    return html`<Text key=${a.name}>${i ? html`<Text dimColor>  ·  </Text>` : ''}${dot}<Text>${one(a.name)}</Text>${state}</Text>`;
  });
  return html`
    <Box flexDirection="column">
      ${connected
        ? html`<Text wrap="truncate"><Text dimColor>watcher </Text><Text color="green">● running</Text><Text dimColor>  live · last check ${st.lastCheck ? agoText(Date.parse(st.lastCheck)) : 'never'}</Text></Text>`
        : html`<Text wrap="truncate" color="yellow">○ ${notAnswering ? NOT_ANSWERING : NO_WATCHER}</Text>`}
      <Text wrap="truncate">${accounts.length ? accounts : html`<Text dimColor>no account</Text>`}</Text>
    </Box>`;
}
