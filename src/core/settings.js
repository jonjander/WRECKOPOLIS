// Persistent user settings (JSON in Electron userData dir; browser/PWA build: localStorage). Safe defaults; never throws.
import { args, getEnv, nodeRequire, IS_WEB, platform } from './env.js';
import { bus } from './events.js';

const DEFAULTS = {
  playerName: '',
  carId: 'brute',
  carColor: '#d42a1e',
  masterVolume: 0.9,
  sfxVolume: 0.9,
  musicVolume: 0.6,
  engineVolume: 0.9,
  quality: 'high',        // 'low' | 'medium' | 'high'
  fullscreen: false,
  cameraMode: 0,
  showFps: false,
  invertSteer: false,
  lastRoom: '',
  playerId: '',           // persistent random id so reconnects can reclaim their slot
  nsfw: false,            // blood, gore, and running people/dogs over. Off: they stay outside the barriers.
};

// phones/tablets (web build) start on medium quality: lower resolution, cheaper post, smaller shadow maps. Cosmetic only:
// nothing that must match across peers depends on quality (FIX-WEB.md, determinism audit).
if (IS_WEB && platform.isMobile) DEFAULTS.quality = 'medium';

let data = { ...DEFAULTS };
let filePath = null;
let storageKey = null; // browser build: localStorage key

function randomName() {
  const a = ['Rusty', 'Turbo', 'Mad', 'Big', 'Lucky', 'Crash', 'Dusty', 'Slick', 'Wild', 'Iron', 'Speedy', 'Diesel'];
  const b = ['Bob', 'Kenny', 'Sven', 'Tina', 'Duke', 'Rex', 'Lola', 'Moose', 'Vince', 'Dolly', 'Bubba', 'Jonna'];
  return a[Math.floor(Math.random() * a.length)] + ' ' + b[Math.floor(Math.random() * b.length)];
}

export function loadSettings() {
  if (IS_WEB) loadWeb(); else try {
    const fs = nodeRequire('fs');
    const path = nodeRequire('path');
    const env = getEnv();
    if (env.userDataDir) {
      filePath = path.join(env.userDataDir, 'settings.json');
      if (fs.existsSync(filePath)) data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    }
  } catch (e) { console.warn('settings load failed, using defaults', e); data = { ...DEFAULTS }; }
  scrubLegacy();
  if (!data.playerName) data.playerName = randomName();
  if (!data.playerId) data.playerId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const a = getEnv().args;
  if (a.name) data.playerName = String(a.name);
  // strip any legacy '-N' instance suffixes that older builds persisted
  data.playerId = String(data.playerId).replace(/(-\d+)+$/, '') || data.playerId;
  basePlayerId = data.playerId;
  saveSettings();
  if (a.instance) data.playerId = basePlayerId + '-' + a.instance; // unique per test instance (memory only, never saved)
  return data;
}

let basePlayerId = null;

/** Drop the old split gore / bloodMode toggles. Missing nsfw stays off (does not inherit the old ON defaults). */
function scrubLegacy() {
  delete data.gore;
  delete data.bloodMode;
  if (typeof data.nsfw !== 'boolean') data.nsfw = false;
}

/** NSFW on for this run. --nsfw= / --bloodMode= override the saved toggle (0/false forces off). Default off. */
export function nsfwOn() {
  const a = args();
  const v = a.nsfw !== undefined ? a.nsfw : a.bloodMode;
  if (v !== undefined) return !(v === '0' || v === 'false' || v === false || v === 0);
  return settings.nsfw === true;
}

/** Browser build: settings live in localStorage (one key per ?instance= so two tabs on one origin can be two players). */
function loadWeb() {
  try {
    const inst = getEnv().args.instance;
    storageKey = 'wreckopolis.settings' + (inst ? '.' + String(inst).replace(/[^\w-]/g, '').slice(0, 16) : '');
    const raw = window.localStorage.getItem(storageKey);
    if (raw) data = { ...DEFAULTS, ...JSON.parse(raw) };
  } catch (e) { console.warn('settings load failed, using defaults', e); data = { ...DEFAULTS }; }
}

export function saveSettings() {
  if (storageKey) {
    try { window.localStorage.setItem(storageKey, JSON.stringify(basePlayerId ? { ...data, playerId: basePlayerId } : data)); } catch (e) { console.warn('settings save failed', e); }
    return;
  }
  if (!filePath) return;
  try {
    const out = basePlayerId ? { ...data, playerId: basePlayerId } : data;
    nodeRequire('fs').writeFileSync(filePath, JSON.stringify(out, null, 2));
  } catch (e) { console.warn('settings save failed', e); }
}

export const settings = new Proxy({}, {
  get: (_t, k) => data[k],
  set: (_t, k, v) => { data[k] = v; saveSettings(); bus.emit('settings:changed', { key: k, value: v }); return true; },
});
