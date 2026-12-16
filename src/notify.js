// Sounds and desktop notifications: the Mac's afplay and osascript; on Linux PipeWire's pw-play (else PulseAudio's
// paplay) and notify-send, where there is a desktop (else nothing is played or shown: the watcher's log says it).
//
// A rule names an alert sound (alarm, chime, ding, message); config.json's "sounds" may map one to a sound of the
// person's own, e.g. "sounds": { "alarm": "Sosumi:2", "chime": "/path/to/my.wav" }. A value is, in order: an absolute
// path; a file in ~/.daywatch/sounds/ (extension optional); a sound of the system by its name (the Mac's
// /System/Library/Sounds, the freedesktop theme's on Linux). ":N" repeats it N times (5 at most). daywatch ships no
// sound file: each alert is a system sound unless mapped.
//
// What a notification says may come from a mail or an event: it is made safe (safeText) before it is shown.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CONFIG_PATH, SOUNDS_DIR, childEnv } from './config.js';
import { safeText } from './safe-text.js';

const SYSTEM = process.platform === 'darwin'
  ? { dir: '/System/Library/Sounds', ext: '.aiff', fallback: 'Glass', sounds: { alarm: 'Sosumi', chime: 'Glass', ding: 'Ping', message: 'Pop' } }
  : { dir: '/usr/share/sounds/freedesktop/stereo', ext: '.oga', fallback: 'bell', sounds: { alarm: 'alarm-clock-elapsed', chime: 'complete', ding: 'bell', message: 'message-new-instant' } };
export const SYSTEM_SOUNDS = SYSTEM.sounds;
const EXTENSIONS = ['', '.wav', '.mp3', '.m4a', '.aiff', '.aif', '.caf', '.oga', '.ogg'];

/**
 * The program that plays a sound file here: the Mac's afplay; on Linux PipeWire's pw-play (Ubuntu's desktop has no
 * paplay any more), else PulseAudio's paplay; null where there is neither (a server with no sound: nothing played).
 */
let player;
export function soundPlayer({ platform = process.platform, has = onPath } = {}) {
  if (platform === 'darwin') return 'afplay';
  if (player === undefined || has !== onPath) {
    const found = ['pw-play', 'paplay'].find((p) => has(p)) ?? null;
    if (has !== onPath) return found;
    player = found;
  }
  return player;
}
export function onPath(name) {
  return (process.env.PATH || '').split(path.delimiter).some((d) => { try { fs.accessSync(path.join(d, name), fs.constants.X_OK); return true; } catch { return false; } });
}

/** The file an alert plays, and how many times: { file, repeats, name }. */
export function resolveSound(alert, config) {
  const map = { ...SYSTEM.sounds, ...(config?.sounds || {}) };
  const spec = String(map[alert] || map.chime);
  const m = spec.match(/^(.*?)(?::(\d+))?$/);
  const base = m[1];
  const repeats = Math.min(5, Math.max(1, Number(m[2]) || 1));
  const candidates = [];
  if (path.isAbsolute(base)) candidates.push(base);
  else {
    for (const ext of EXTENSIONS) candidates.push(path.join(SOUNDS_DIR, base + ext));
    candidates.push(path.join(SYSTEM.dir, base + SYSTEM.ext));
  }
  const file = candidates.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || path.join(SYSTEM.dir, SYSTEM.fallback + SYSTEM.ext);
  return { file, repeats, name: base };
}

export function playSound(alert = 'chime', config = null) {
  if (!config) {
    // read here, raw and optional: keeps callers simple
    try { config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { config = null; }
  }
  const { file, repeats } = resolveSound(alert, config);
  let i = 0;
  const playOnce = () => {
    const prog = soundPlayer();
    if (!prog) return;
    let p;
    try { p = spawn(prog, [file], { stdio: 'ignore', env: childEnv() }); } catch { return; } // (nothing played: nothing more to do)
    p.on('error', () => {});
    p.on('exit', () => { if (++i < repeats) playOnce(); });
  };
  playOnce();
}

/** A desktop notification; its title and text made safe to show. */
export function notifyMac(title, message) {
  const t = safeText(title);
  const m = safeText(message);
  // a program that cannot be started (now, or once spawned) shows nothing, and ends nothing else
  try {
    if (process.platform !== 'darwin') { spawn('notify-send', ['--', t.slice(0, 200), m.slice(0, 500)], { stdio: 'ignore', env: childEnv() }).on('error', () => {}); return; }
    const script = `display notification ${js(m)} with title ${js(t)}`;
    spawn('osascript', ['-e', script], { stdio: 'ignore', env: childEnv() }).on('error', () => {});
  } catch { /* nothing shown */ }
}

function js(s) {
  return JSON.stringify(String(s).slice(0, 500));
}
