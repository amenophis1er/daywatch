// The rules of the watcher, in rules.yaml (src/rules-doc.js): listed, added, removed, turned on and off, edited in
// $EDITOR, and quiet hours. `daywatch watch` reads the file at every new mail: a change applies at its next check.
//
// What a rule may do beyond a sound and a notification (wake an agent, call a webhook, run a command) is the person's
// own file: `rules add` sets a sound, a notification, an agent and the accounts; the rest is written in the file.

import { spawnSync } from 'node:child_process';
import { RULES_PATH, childEnv } from '../config.js';
import { safeText, printJson, shown, joinShown, say, warn } from '../safe-text.js';

/** Each subcommand's options (`rules` alone is `list`); one of another subcommand stops it before anything is changed. */
const OPTIONS = {
  list: ['json'],
  add: ['name', 'senders', 'subjects', 'sound', 'no-notify', 'wake', 'model', 'disabled', 'account'],
  rm: [], enable: [], disable: [], edit: [],
  quiet: ['start', 'end']
};
const ALIASES = { remove: 'rm', delete: 'rm' };
export const RULES_OPTIONS = { json: false, name: true, senders: true, subjects: true, sound: true, 'no-notify': false, wake: false, model: true, disabled: false, account: true, start: true, end: true };

export async function rules(ctx) {
  const { flag, has, dim, bold, green, cyan, yellow } = ctx;
  const given = ctx.positional(0) || 'list';
  const sub = ALIASES[given] || given;
  if (!OPTIONS[sub]) throw new Error(`unknown rules subcommand "${safeText(given).slice(0, 40)}" — use: list, add, rm, enable, disable, edit, quiet`);
  const odd = [...ctx.options.keys()].find((k) => !OPTIONS[sub].includes(k));
  if (odd) throw new Error(`--${odd} is not an option of daywatch rules ${sub} (daywatch rules --help)`);
  const store = await import('../rules-store.js');
  const target = ctx.positional(1);

  const printRules = () => {
    const { rules: all, quietHours } = store.listRules();
    if (ctx.asJson) return printJson({ rules: all, quietHours });
    const q = quietHours.enabled ? `on (${safeText(quietHours.start)}–${safeText(quietHours.end)})` : 'off';
    say`${dim('Quiet hours: ')}${q}\n`;
    if (all.length === 0) {
      say(dim('(no rules — add one with: daywatch rules add --name "Boss" --senders boss@example.com)'));
      return;
    }
    all.forEach((r, i) => {
      const on = r?.enabled !== false;
      const mark = on ? green('✓') : dim('✗');
      const bits = [];
      if (r?.senders) bits.push(shown`senders: ${cyan(String(r.senders))}`);
      if (r?.subjects) bits.push(shown`subjects: ${cyan(String(r.subjects))}`);
      if (r?.account) bits.push(shown`account: ${String(r.account)}`);
      bits.push(r?.sound === false ? dim('silent') : shown`♪ ${r?.sound || 'chime'}`);
      if (r?.notify === false) bits.push(dim('no notification'));
      if (r?.wake) bits.push(yellow(`wake agent${r.wake.model ? ` (${safeText(r.wake.model)})` : ''}`));
      if (r?.webhook) bits.push(yellow('webhook'));
      if (r?.exec) bits.push(yellow('runs a command'));
      const label = safeText(r?.name || '(unnamed)').padEnd(28);
      say` ${mark} ${dim('#' + (i + 1))} ${on ? bold(label) : dim(label)} ${joinShown(bits, dim('  ·  '))}`;
    });
    say(dim(`\n file: ${RULES_PATH} — a running daywatch watch uses a change at its next check`));
  };

  switch (sub) {
    case 'list':
      if (target) throw new Error('usage: daywatch rules [--json]');
      return printRules();
    case 'add': {
      const rule = { name: flag('name') };
      if (flag('senders')) rule.senders = flag('senders');
      if (flag('subjects')) rule.subjects = flag('subjects');
      rule.sound = flag('sound') || 'chime';
      if (has('no-notify')) rule.notify = false;
      if (has('wake')) rule.wake = { model: flag('model') || 'sonnet' };
      if (has('disabled')) rule.enabled = false;
      if (flag('account')) rule.account = flag('account');
      if (!rule.name || target) throw new Error('usage: daywatch rules add --name N --senders "a,b" [--subjects "x"] [--sound alarm|chime|ding|message] [--no-notify] [--wake [--model M]] [--disabled] [--account A]');
      if (has('model') && !has('wake')) throw new Error('--model is the woken agent\'s: give it with --wake');
      const count = store.addRule(rule);
      return say`${green('✓')} rule "${safeText(rule.name)}" added (${count} total)`;
    }
    case 'rm': {
      if (!target) throw new Error('usage: daywatch rules rm <N|name>  (N: the rule\'s number in daywatch rules, bare: rules rm 2)');
      const removed = store.removeRule(target);
      return say`${green('✓')} removed rule "${safeText(removed?.name || target)}"`;
    }
    case 'enable': case 'disable': {
      if (!target) throw new Error(`usage: daywatch rules ${sub} <N|name>  (N: the rule's number in daywatch rules, bare: rules ${sub} 2)`);
      const r = store.setRuleEnabled(target, sub === 'enable');
      return say`${green('✓')} "${safeText(r.name || target)}" ${sub}d`;
    }
    case 'edit': {
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`rules edit needs a terminal (there is none here): edit ${RULES_PATH} directly, or use daywatch rules add / rm / enable / disable`);
      store.listRules(); // the file made when there is none, and refused when it cannot be read
      const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
      const r = spawnSync('/bin/sh', ['-c', `${editor} "$1"`, 'sh', RULES_PATH], { stdio: 'inherit', env: childEnv() });
      if (r.error || r.signal || r.status !== 0) warn`${yellow('note:')} the editor did not end well (${r.error ? r.error.message : r.signal || `exit status ${r.status}`}): the file is as it was left`;
      return printRules(); // (a file left unreadable is said here)
    }
    case 'quiet': {
      if (target !== 'on' && target !== 'off') throw new Error('usage: daywatch rules quiet on|off [--start HH:MM] [--end HH:MM]');
      for (const k of ['start', 'end']) if (flag(k) && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(flag(k))) throw new Error(`--${k} is a time of day, HH:MM`);
      const q = store.setQuietHours({ enabled: target === 'on', start: flag('start'), end: flag('end') });
      return say`${green('✓')} quiet hours ${q.enabled ? `on (${safeText(q.start)}–${safeText(q.end)})` : 'off'}`;
    }
  }
}
