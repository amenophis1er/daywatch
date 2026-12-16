// The rules commands' rules: the core's (src/rules-doc.js) over rules.yaml (src/host/rules-file.js). agentRules: the
// changes an agent may ask for (the MCP server's tools), checked whole under the lock.

import { makeRules } from './rules-doc.js';
import { rulesFile } from './host/rules-file.js';

export { SOUNDS, RUNS } from './rules-doc.js';
export const { listRules, addRule, removeRule, setRuleEnabled, setQuietHours, agent: agentRules } = makeRules(rulesFile());
