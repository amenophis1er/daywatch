// Which daywatch this running program is: the version package.json says, read once, when the program starts.
import fs from 'node:fs';

export const VERSION = (() => {
  try {
    const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof version === 'string' ? version : '';
  } catch { return ''; }
})();
