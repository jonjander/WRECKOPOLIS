// Runtime environment info from the Electron main process + node module access.
// The renderer runs with nodeIntegration, so `nodeRequire('fs')` etc. work.
//
// Browser / PWA build (`node build.mjs --web`, docs/handoff/FIX-WEB.md): the same sources run in a plain browser where
// there is no `window.require` (nodeRequire === null) and no Electron IPC. IS_WEB is a compile-time constant (esbuild
// define __WEB__), so the exe bundle keeps every Electron code path exactly as before.
//   platform = { isWeb, isElectron, isTouch, isIOS, isAndroid, isMobile, isStandalone, isSafari }   (runtime detection,
//              test overrides ?touch=1 ?mobile=1 ?standalone=1 / --touch=1 ...)
//   WEB_BUILD = build number stamped into the web bundle (the exe's electron/build-info.json number; 0 = dev build)
let _env = null;

export const nodeRequire = (typeof window !== 'undefined' && window.require) ? window.require : null;

/** True only in the browser/PWA bundle (esbuild define __WEB__). The exe bundle and node tests: false. */
export const IS_WEB = typeof __WEB__ !== 'undefined' ? !!__WEB__ : false;
/** Build number of the web bundle (release.ps1 stamps the exe's build number into both). 0 = dev build. */
export const WEB_BUILD = typeof __WEB_BUILD__ !== 'undefined' ? (Number(__WEB_BUILD__) || 0) : 0;

function detectPlatform() {
  const p = { isWeb: IS_WEB, isElectron: !!nodeRequire, isTouch: false, isIOS: false, isAndroid: false, isMobile: false, isStandalone: false, isSafari: false };
  try {
    if (typeof navigator === 'undefined' || typeof window === 'undefined') return p;
    const ua = navigator.userAgent || '';
    const mtp = navigator.maxTouchPoints || 0;
    const mm = (q) => { try { return !!window.matchMedia && window.matchMedia(q).matches; } catch { return false; } };
    // iPadOS 13+ reports itself as a Mac: a "Mac" with a touch screen is an iPad
    p.isIOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && mtp > 1);
    p.isAndroid = /Android/i.test(ua);
    p.isSafari = /Safari\//.test(ua) && !/Chrome\/|Chromium\/|CriOS\/|FxiOS\/|Edg\//.test(ua);
    p.isTouch = mm('(pointer: coarse)') || mtp > 0 || 'ontouchstart' in window;
    const small = Math.min(screen.width || 9999, screen.height || 9999) < 900;
    p.isMobile = p.isIOS || p.isAndroid || /Mobi/i.test(ua) || (p.isTouch && mm('(pointer: coarse)') && small);
    p.isStandalone = navigator.standalone === true || mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)');
  } catch {}
  return p;
}

/** Platform flags (computed once at load; getEnv() applies the test overrides). */
export const platform = detectPlatform();

export function getEnv() {
  if (_env) return _env;
  try {
    const { ipcRenderer } = nodeRequire('electron');
    _env = ipcRenderer.sendSync('env');
  } catch (e) {
    _env = { version: 'dev', isPackaged: false, args: {}, musicDir: null, userDataDir: null, baseDir: null, pid: 0 };
    if (IS_WEB) Object.assign(_env, { version: GAME_VERSION, isPackaged: WEB_BUILD > 0, isWeb: true, build: WEB_BUILD, musicList: null });
  }
  // Allow URL query overrides too (?mode=race&track=x) for quick testing
  try {
    const q = new URLSearchParams(location.search);
    for (const [k, v] of q) _env.args[k] = v === '' ? true : v;
  } catch {}
  // test overrides of the detected platform (browser emulation runs, exe touch tests)
  const a = _env.args || {};
  const flag = (v) => !(v === '0' || v === 'false' || v === false);
  if (a.touch !== undefined) platform.isTouch = flag(a.touch);
  if (a.mobile !== undefined) platform.isMobile = flag(a.mobile);
  if (a.standalone !== undefined) platform.isStandalone = flag(a.standalone);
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
  if (IS_WEB) { console.log('[web] quit requested (code ' + code + '): a web page cannot close itself'); return; }
  ipcSend('quit', code);
  setTimeout(() => { try { window.close(); } catch {} }, 500);
}

/** Can the game toggle fullscreen itself? exe: always. Browser: Fullscreen API (iPhone Safari has none; a home-screen
 *  PWA is fullscreen already). */
export function canFullscreen() {
  if (!IS_WEB) return true;
  try { return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled); } catch { return false; }
}

/** Enter/leave fullscreen. Browser: only works inside a user gesture (key/click), otherwise silently refused. */
export function setFullscreen(on) {
  if (!IS_WEB) { ipcSend('set-fullscreen', !!on); return; }
  try {
    const d = document, el = d.documentElement;
    const cur = d.fullscreenElement || d.webkitFullscreenElement;
    if (on && !cur) { const p = (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el, { navigationUI: 'hide' }); p?.catch?.(() => {}); }
    else if (!on && cur) { const p = (d.exitFullscreen || d.webkitExitFullscreen)?.call(d); p?.catch?.(() => {}); }
  } catch {}
}

export const GAME_VERSION = typeof __GAME_VERSION__ !== 'undefined' ? __GAME_VERSION__ : 'dev';
// Network protocol version — bump whenever the wire format changes incompatibly.
export const PROTOCOL_VERSION = 1;
