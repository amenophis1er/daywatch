// Loaded with `node --import` by test/mcp.test.js: another daywatch changing rules.yaml at the worst moment. Right
// after this process first reads DW_RACE_FILE, that file is rewritten with DW_RACE_TEXT, as `daywatch rules` would
// write it: honouring the rules' lock (<file>.lock), so while this process holds it the write waits until it is let go.
// A server that checks a change before taking the lock is given the new text between its check and its write.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const target = process.env.DW_RACE_FILE;
const text = process.env.DW_RACE_TEXT;
const readFileSync = fs.readFileSync;
const writeFileSync = fs.writeFileSync;
const existsSync = fs.existsSync;
let reads = 0;

function rewrite() {
  if (existsSync(`${target}.lock`)) { setTimeout(rewrite, 5); return; }
  writeFileSync(target, text);
}

if (target && text) {
  fs.readFileSync = function (p, ...rest) {
    const out = readFileSync.call(this, p, ...rest);
    if (p === target && ++reads === 1) rewrite();
    return out;
  };
  syncBuiltinESMExports();
}
