// The rules and quiet hours of rules.yaml: how the watcher reads them (loadRulesDoc, at every new mail: a change of the
// file applies at the next check, with no restart) and how the rules commands change them (makeRules over the file the
// host gives: src/host/rules-file.js). Edits go through YAML.parseDocument, so comments and formatting in rules.yaml
// survive a change made with `daywatch rules`. Which rule matches a mail is mailcore's (ruleMatches, accountOk).

import crypto from 'node:crypto';
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import { RULES_PATH } from './config.js';

const TEMPLATE = `# daywatch rules — manage with \`daywatch rules\` or edit by hand.
quietHours:
  enabled: false
  start: "18:00"
  end: "08:00"

rules: []
`;

export const SOUNDS = ['alarm', 'chime', 'ding', 'message'];

/** The rules as the watcher uses them, from the file's content: the enabled ones, and the quiet hours. */
export function rulesDocOf(doc) {
  return {
    rules: (Array.isArray(doc?.rules) ? doc.rules : []).filter((r) => r && r.enabled !== false),
    quietHours: doc?.quietHours || { enabled: false }
  };
}

/** rules.yaml as the watcher uses it; no file: no rules, quiet hours off. */
export function loadRulesDoc() {
  if (!fs.existsSync(RULES_PATH)) return rulesDocOf({});
  return rulesDocOf(resolveRules(fs.readFileSync(RULES_PATH, 'utf8')));
}

/** What a rule runs. An edit of anything else must leave these as they were, in every rule. */
export const RUNS = ['wake', 'webhook', 'exec'];
export const CHANGED = 'the rules were changed elsewhere — reload them and try again';
const runsOf = (rules) => rules.map((r) => JSON.stringify(RUNS.map((k) => r?.[k] ?? null)));
const rulesOf = (doc) => { const r = doc.toJS()?.rules; return Array.isArray(r) ? r : []; };

/** The rule runs something (exec, webhook, wake), as the watcher reads it (a field that is set). */
const runs = (r) => !!r && typeof r === 'object' && RUNS.some((k) => r[k]);

export const RUNNERS_CHANGED = 'this change would add or enable a rule that runs something (exec, webhook, wake): the user does that, in rules.yaml or with `daywatch rules`. Nothing was changed';
export const SHARED = 'rules.yaml shares values between fields (YAML anchors and aliases, merge keys, tags) and this change would alter more than the one rule asked for: the user edits the file by hand. Nothing was changed';

/** rules.yaml's text as the watcher reads it (loadRulesDoc): plain values, aliases followed, tags applied. */
export const resolveRules = (text) => YAML.parse(text) || {};

/** A rule as it stands in the file, in a few characters: what an editor shows back to say "the one I was looking at". */
export const revOf = (rule) => crypto.createHash('sha256').update(JSON.stringify(rule ?? null)).digest('hex').slice(0, 16);

/**
 * The rules over `file` (src/host/rules-file.js is this computer's):
 *   read()        the text, or null when there is none yet
 *   create(text)  a first one, when there is none
 *   write(text)   the text, whole or not at all
 *   locked(fn)    fn() run while no other process changes the file (every change is read, checked and written in it)
 */
export function makeRules(file) {
  /** The file as a YAML document, and its text. */
  function readDoc() {
    let text = file.read();
    if (text == null) { file.create(TEMPLATE); text = file.read() ?? TEMPLATE; } // (another may have made it meanwhile: its own is read)
    const doc = YAML.parseDocument(text);
    // half a rule list is worse than none: the watcher refuses this file too (a key given twice in a map is one of these)
    if (doc.errors.length) throw new Error(`rules.yaml has a syntax error — fix it by hand: ${doc.errors[0].message.split('\n')[0]}`);
    return { doc, text };
  }
  const loadDoc = () => readDoc().doc;

  /**
   * Write the edited document. `runs` is what every rule must run afterwards (see runsOf): YAML anchors make one value
   * stand in several places, so a change of a rule's senders could otherwise rewrite another field's command.
   */
  function saveDoc(doc, runs) {
    let text;
    let after;
    try { after = runsOf(rulesOf(doc)); text = doc.toString(); } catch { after = null; }
    if (!after || (runs && after.join('\n') !== runs.join('\n'))) {
      throw new Error('rules.yaml shares values between fields (YAML anchors) and this change would alter them — edit the file by hand');
    }
    // whole or not at all: the watcher reads this file at every new mail
    file.write(text);
  }

  /** `expect` (a revOf) names the rule the caller was shown: another one at that position is refused. */
  function guard(rules, i, expect) {
    if (expect !== undefined && revOf(rules[i]) !== expect) throw new Error(CHANGED);
  }

  function checkName(name) {
    if (/^#?\d+$/.test(String(name).trim())) throw new Error('a rule name cannot be a number: numbers select a rule by its position');
  }

  /** The comment above the first rule is held by the list, not the rule: hand it to the rule, so it moves and goes with it. */
  function ownComments(doc) {
    const seq = doc.get('rules');
    const first = seq?.items?.[0];
    if (seq?.commentBefore && first && typeof first === 'object') {
      first.commentBefore = first.commentBefore ? `${seq.commentBefore}\n${first.commentBefore}` : seq.commentBefore;
      seq.commentBefore = undefined;
    }
    return seq;
  }

  function listRules() {
    const plain = loadDoc().toJS() || {};
    return {
      rules: Array.isArray(plain.rules) ? plain.rules : [],
      quietHours: plain.quietHours || { enabled: false }
    };
  }

  function findIndex(rules, sel) {
    const s = String(sel).replace(/^#/, '');
    if (/^\d+$/.test(s)) {
      const i = Number(s) - 1;
      if (!rules[i]) throw new Error(`no rule #${s} (have ${rules.length})`);
      return i;
    }
    const i = rules.findIndex((r) => (r?.name || '').toLowerCase() === s.toLowerCase());
    if (i < 0) throw new Error(`no rule named "${sel}" — use \`daywatch rules\` to see names/numbers`);
    return i;
  }

  function checkNewRule(rule, rules) {
    if (!rule.name) throw new Error('rule needs a name');
    checkName(rule.name);
    if (!rule.senders && !rule.subjects) throw new Error('rule needs senders and/or subjects to match on');
    if (rule.sound && rule.sound !== false && !SOUNDS.includes(rule.sound)) {
      throw new Error(`sound must be one of: ${SOUNDS.join(', ')} (or false)`);
    }
    if (rules.some((r) => (r?.name || '').toLowerCase() === rule.name.toLowerCase())) {
      throw new Error(`a rule named "${rule.name}" already exists`);
    }
  }
  const addTo = (doc, rule) => {
    if (!doc.get('rules')) doc.set('rules', doc.createNode([]));
    doc.addIn(['rules'], doc.createNode(rule));
  };
  const removeFrom = (doc, i) => { ownComments(doc); doc.deleteIn(['rules', i]); };

  function addRule(rule) {
    if (!rule.name) throw new Error('rule needs a name');
    const doc = loadDoc();
    const rules = rulesOf(doc);
    checkNewRule(rule, rules);
    addTo(doc, rule);
    saveDoc(doc, runsOf([...rules, rule]));
    return rules.length + 1;
  }

  function removeRule(sel, { expect } = {}) {
    const doc = loadDoc();
    const rules = rulesOf(doc);
    const i = findIndex(rules, sel);
    guard(rules, i, expect);
    removeFrom(doc, i);
    saveDoc(doc, runsOf(rules.filter((_, j) => j !== i)));
    return rules[i];
  }

  function setRuleEnabled(sel, enabled) {
    const doc = loadDoc();
    const rules = rulesOf(doc);
    const i = findIndex(rules, sel);
    doc.setIn(['rules', i, 'enabled'], enabled);
    saveDoc(doc, runsOf(rules));
    return { ...rules[i], enabled };
  }

  function setQuietHours({ enabled, start, end }) {
    const doc = loadDoc();
    const rules = rulesOf(doc);
    if (!doc.get('quietHours')) doc.set('quietHours', doc.createNode({ enabled: false, start: '18:00', end: '08:00' }));
    if (enabled !== undefined) doc.setIn(['quietHours', 'enabled'], enabled);
    if (start) doc.setIn(['quietHours', 'start'], start);
    if (end) doc.setIn(['quietHours', 'end'], end);
    saveDoc(doc, runsOf(rules));
    return loadDoc().toJS().quietHours;
  }

  // each change reads, checks and writes under the file's lock: two at once would otherwise both start from the same
  // text, and the second to write would drop the first one's edit
  const locked = (fn) => (...a) => file.locked(() => fn(...a));
  // An agent's changes (the MCP server's tools), each under the lock as one whole: the file read RESOLVED (what the
  // watcher reads: aliases, tags followed) before the change; the one change asked for made on those plain values (a
  // rule added at the end, one rule's `enabled` set, one rule removed): the expectation; the edit made on the YAML
  // document as the commands make it; the text it would write resolved again; and written only when that is
  // deep-equal to the expectation. Anything else that moved (quiet hours, another rule's field, the order: an anchor
  // shared with an alias elsewhere, a merge key) writes nothing and is refused (SHARED). On top of that, no agent adds
  // or enables a rule that runs something (RUNNERS_CHANGED), and, rules being first-match, none takes away (removes,
  // disables) an enabled rule above one that runs something: that rule would be handed the mail the first one caught.
  // A file with a key given twice (a syntax error: readDoc) or a rule whose `enabled` is not true or false is refused
  // rather than guessed at.
  function agentChange(plan) {
    const { doc, text } = readDoc();
    const before = resolveRules(text);
    if (typeof before !== 'object' || Array.isArray(before)) throw new Error(SHARED);
    if (before.rules != null && !Array.isArray(before.rules)) throw new Error('rules.yaml\'s rules are not a list: the user fixes it by hand. Nothing was changed');
    const rules = before.rules || [];
    const odd = rules.findIndex((r) => r && typeof r === 'object' && Object.hasOwn(r, 'enabled') && typeof r.enabled !== 'boolean');
    if (odd >= 0) throw new Error(`rule #${odd + 1} of rules.yaml has an \`enabled\` that is neither true nor false: the user fixes it by hand. Nothing was changed`);
    const expected = structuredClone(before);
    const { edit, result } = plan(rules, expected);
    let out;
    let after;
    try { edit(doc); out = doc.toString(); after = resolveRules(out); } catch { throw new Error(SHARED); }
    if (!isDeepStrictEqual(after, expected)) throw new Error(SHARED);
    // whole or not at all: the watcher reads this file at every new mail
    file.write(out);
    return result;
  }
  function notAbove(rules, i) {
    if (!rules[i] || rules[i].enabled === false) return; // (off already: it catches nothing now)
    const below = rules.slice(i + 1).find((r) => r && r.enabled !== false && runs(r));
    if (below) {
      throw new Error(`rule "${String(rules[i].name || `#${i + 1}`).slice(0, 80)}" sits above "${String(below.name || 'a rule').slice(0, 80)}", which runs something (exec, webhook or wake): rules are first-match, so removing or disabling it would let that rule catch the mail it catches now. The user does that, in rules.yaml or with \`daywatch rules\`. Nothing was changed`);
    }
  }
  const agent = {
    addRule: (rule) => file.locked(() => agentChange((rules, expected) => {
      checkNewRule(rule, rules);
      if (RUNS.some((k) => rule[k] !== undefined)) throw new Error(RUNNERS_CHANGED);
      expected.rules = [...rules, structuredClone(rule)];
      return { edit: (doc) => addTo(doc, rule), result: rules.length + 1 };
    })),
    removeRule: (sel) => file.locked(() => agentChange((rules, expected) => {
      const i = findIndex(rules, sel);
      notAbove(rules, i);
      expected.rules.splice(i, 1);
      return { edit: (doc) => removeFrom(doc, i), result: rules[i] };
    })),
    setRuleEnabled: (sel, enabled) => file.locked(() => agentChange((rules, expected) => {
      const i = findIndex(rules, sel);
      if (enabled && runs(rules[i])) throw new Error(RUNNERS_CHANGED);
      if (!enabled) notAbove(rules, i);
      expected.rules[i] = { ...expected.rules[i], enabled };
      return { edit: (doc) => doc.setIn(['rules', i, 'enabled'], enabled), result: { ...rules[i], enabled } };
    }))
  };
  return { listRules, addRule: locked(addRule), removeRule: locked(removeRule), setRuleEnabled: locked(setRuleEnabled), setQuietHours: locked(setQuietHours), agent };
}
