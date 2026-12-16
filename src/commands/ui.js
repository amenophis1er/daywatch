// `daywatch ui` (alias tui): the interactive inbox and agenda (src/ui/). It needs a terminal on stdin and stdout, and
// says so at once without one (nothing is loaded, nothing asked of a server); --account starts on one account.

import fs from 'node:fs';
import { CONFIG_PATH, loadConfig, getAccount } from '../config.js';

export async function ui(ctx) {
  if (ctx.positionals.length) throw new Error('usage: daywatch ui [--account A]');
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('daywatch ui is interactive: it needs a terminal on stdin and stdout (for a listing: daywatch list; to wait for new mail: daywatch events --wait)');
  }
  if (!fs.existsSync(CONFIG_PATH)) throw new Error('no settings yet: add an account first with daywatch setup');
  // (an unknown account stops here, saying so)
  const account = ctx.flag('account') ? getAccount(loadConfig(), ctx.flag('account')).name : null;
  await (await import('../ui/run.js')).runUi({ account });
}
