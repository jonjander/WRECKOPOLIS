// Runtime environment info from the Electron main process + node module access.
// The renderer runs with nodeIntegration, so `nodeRequire('fs')` etc. work.
let _env = null;

export const nodeRequire = (typeof window !== 'undefined' && window.require) ? window.require : null;

export function getEnv() {
  if (_env) return _env;
  try {
    const { ipcRenderer } = nodeRequire('electron');
    _env = ipcRenderer.sendSync('env');
  } catch (e) {
    _env = { version: 'dev', isPackaged: false, args: {}, musicDir: null, userDataDir: null, baseDir: null, pid: 0 };
  }
  // Allow URL query overrides too (?mode=race&track=x) for quick testing
  try {
    const q = new URLSearchParams(location.search);
    for (const [k, v] of q) _env.args[k] = v === '' ? true : v;
  } catch {}
  return _env;
}

/** Command line args (--key=value). */
export function args() { return getEnv().args; }

export function ipcSend(channel, ...a) {
  try { nodeRequire('electron').ipcRenderer.send(channel, ...a); } catch {}
}
export function ipcSendSync(channel, ...a) {
  try { return nodeRequire('electron').ipcRenderer.sendSync(channel, ...a); } catch { return null; }
}

export function quitApp(code = 0) {
  ipcSend('quit', code);
  setTimeout(() => { try { window.close(); } catch {} }, 500);
}

export const GAME_VERSION = typeof __GAME_VERSION__ !== 'undefined' ? __GAME_VERSION__ : 'dev';
// Network protocol version — bump whenever the wire format changes incompatibly.
export const PROTOCOL_VERSION = 1;
