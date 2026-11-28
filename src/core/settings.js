// Persistent user settings (JSON in Electron userData dir). Safe defaults; never throws.
import { getEnv, nodeRequire } from './env.js';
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
  gore: true,             // blood splats on ragdolls
  bloodMode: true,        // pedestrians + dogs on the tracks that break apart when hit (src/blood)
};

let data = { ...DEFAULTS };
let filePath = null;

function randomName() {
  const a = ['Rusty', 'Turbo', 'Mad', 'Big', 'Lucky', 'Crash', 'Dusty', 'Slick', 'Wild', 'Iron', 'Speedy', 'Diesel'];
  const b = ['Bob', 'Kenny', 'Sven', 'Tina', 'Duke', 'Rex', 'Lola', 'Moose', 'Vince', 'Dolly', 'Bubba', 'Jonna'];
  return a[Math.floor(Math.random() * a.length)] + ' ' + b[Math.floor(Math.random() * b.length)];
}

export function loadSettings() {
  try {
    const fs = nodeRequire('fs');
    const path = nodeRequire('path');
    const env = getEnv();
    if (env.userDataDir) {
      filePath = path.join(env.userDataDir, 'settings.json');
      if (fs.existsSync(filePath)) data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    }
  } catch (e) { console.warn('settings load failed, using defaults', e); data = { ...DEFAULTS }; }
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

export function saveSettings() {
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
