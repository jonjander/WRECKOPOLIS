// Touch / phone support (FIX-TOUCH, owned by UI): detection, <html> state classes, iOS gesture guards, the on-screen
// keyboard, safe areas and the "rotate your phone" card. The drive overlay itself lives in touchControls.js.
//
//   touchEnv.device    a phone / tablet (coarse pointer, no hover), or forced: --touch / ?touch=1 / --touchSim
//   touchEnv.active    touch UI on = input.usingTouch (a phone starts with it on; any touch turns it on, keyboard / gamepad
//                      use turns it off again) -> drive overlay, BACK button, tap-friendly menus
//   touchEnv.compact   small landscape screen (phone, height <= 600 CSS px): compact menu / HUD layout + rem scale
//   <html> classes:    wk-touch (active), wk-compact, wk-touchdev (device), wk-kbd (on-screen keyboard open),
//                      wk-portrait (device held upright -> rotate card)
// The Windows exe on a desktop never gets any of this unless the player actually touches a touch screen.
import { args, nodeRequire } from '../core/env.js';
import { input } from '../core/input.js';
import { bus } from '../core/events.js';

const mm = (q) => { try { return !!(window.matchMedia && window.matchMedia(q).matches); } catch { return false; } };
const flag = (v) => v !== undefined && v !== null && !(v === '0' || v === 'false' || v === false);

export const touchEnv = { device: false, web: false, ios: false, active: false, compact: false, kbd: false, portrait: false, lastTouch: -1e9 };

/** A touch happened in the last `ms` (ignore the emulated mouse events that follow a tap). */
export function touchRecently(ms = 900) { return performance.now() - touchEnv.lastTouch < ms; }

/** Key names in gameplay text -> what the touch player sees (stunt eject = the EJECT button). */
export function touchKeyText(s) {
  if (!touchEnv.active || typeof s !== 'string') return s;
  return s.replace(/\bCTRL\b/g, 'EJECT').replace(/\bPRESS ESC\b/gi, 'TAP BACK').replace(/\bESC\b/g, 'BACK');
}

let _ui = null, _stick = false;
const cls = (name, on) => { const c = document.documentElement.classList; if (c.contains(name) !== !!on) c.toggle(name, !!on); };

function isScrollable(t) {
  // menu columns / lists that scroll by touch on compact screens, text fields
  return !!(t && t.closest && t.closest('.wk-tscroll, input, textarea'));
}

export function initTouchEnv(ui) {
  _ui = ui;
  const a = args();
  const ua = navigator.userAgent || '';
  touchEnv.web = !nodeRequire;
  touchEnv.ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1);
  // a phone/tablet: touch is the primary input. A Windows laptop with a touch screen reports pointer:fine + hover, so the
  // exe keeps the desktop UI there until the screen is actually touched.
  const forced = a.touch !== undefined ? flag(a.touch) : null;
  touchEnv.device = forced !== null ? forced : (!!a.touchSim || (mm('(pointer: coarse)') && mm('(hover: none)')));
  if (touchEnv.device) input.usingTouch = true;
  _stick = !!a.touchStick;
  // test override for the safe-area insets (when the protocol can't emulate them): --safeArea=top,right,bottom,left
  if (a.safeArea) {
    const v = String(a.safeArea).split(',').map((x) => (parseInt(x, 10) || 0) + 'px');
    const st = document.documentElement.style;
    st.setProperty('--sat', v[0] || '0px'); st.setProperty('--sar', v[1] || '0px'); st.setProperty('--sab', v[2] || '0px'); st.setProperty('--sal', v[3] || '0px');
  }
  // phones: 1 CSS px = 1 device-independent px, no zoom (incl. iOS focus-zoom on text fields), content under the notch
  // (the safe-area box keeps the UI clear of it). Without it mobile browsers lay the page out 980 px wide.
  if (touchEnv.web || touchEnv.device) ensureViewportMeta();

  // --- every touch: remember it, switch the touch UI on
  window.addEventListener('touchstart', () => { touchEnv.lastTouch = performance.now(); input.usingTouch = true; }, { capture: true, passive: true });
  // --- iOS gesture guards (only while the touch UI is on): no rubber-band / page scroll, no pinch or double-tap zoom,
  //     no long-press callout / context menu, no text selection
  document.addEventListener('touchmove', (e) => {
    if (!touchEnv.active && !touchEnv.device) return;
    if (e.touches && e.touches.length > 1) { e.preventDefault(); return; } // pinch
    if (!isScrollable(e.target)) e.preventDefault();
  }, { passive: false });
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => { if (touchEnv.active || touchEnv.device) e.preventDefault(); }, { passive: false });
  window.addEventListener('contextmenu', (e) => { if ((touchEnv.active || touchEnv.device) && !(e.target && e.target.tagName === 'INPUT')) e.preventDefault(); });
  document.addEventListener('dblclick', (e) => { if (touchEnv.active || touchEnv.device) e.preventDefault(); }, { passive: false });
  document.addEventListener('selectstart', (e) => { if ((touchEnv.active || touchEnv.device) && !(e.target && e.target.closest && e.target.closest('input, textarea'))) e.preventDefault(); });

  // --- on-screen keyboard: track the visual viewport while a text field has focus (lobby chat, names, room codes)
  const vv = window.visualViewport;
  const syncVV = () => {
    const st = document.documentElement.style;
    const h = vv ? vv.height : window.innerHeight, top = vv ? vv.offsetTop : 0;
    st.setProperty('--vvh', Math.round(h) + 'px'); st.setProperty('--vvt', Math.round(top) + 'px');
    const focused = document.activeElement && document.activeElement.tagName === 'INPUT';
    const kbd = !!(focused && (touchEnv.active || touchEnv.device) && (h < window.innerHeight * 0.82 || a.kbdSim));
    if (kbd !== touchEnv.kbd) { touchEnv.kbd = kbd; cls('wk-kbd', kbd); }
  };
  if (vv) { vv.addEventListener('resize', syncVV); vv.addEventListener('scroll', syncVV); }
  document.addEventListener('focusin', () => setTimeout(syncVV, 50));
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      syncVV();
      // iOS pans the page to show the focused field; put it back once the keyboard is gone
      if ((touchEnv.active || touchEnv.device) && !(document.activeElement && document.activeElement.tagName === 'INPUT')) { try { window.scrollTo(0, 0); } catch {} }
    }, 60);
  });
  touchEnv.syncVV = syncVV;
  syncVV();

  // --- phone sent to the background (call, home swipe): drop held touches, pause an offline event
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    input.touchClear();
    try {
      const g = ui.game;
      if ((touchEnv.active || touchEnv.device) && ui.screen === 'hud' && g.mode && !g.attract && !g.session?.isOnline) ui.show('pause');
    } catch (e) { console.error('[touch] background pause', e); }
  });

  // --- rotate card (phones are landscape-only); the web build's index.html may already bring its own (#wk-rotate)
  if (!document.getElementById('wk-rotate')) {
    const rot = document.createElement('div');
    rot.className = 'wk-rotate';
    rot.innerHTML = '<div class="ph"><i></i></div><div class="tx">TURN YOUR PHONE SIDEWAYS</div><div class="sb">WRECKOPOLIS IS A LANDSCAPE GAME</div>';
    ui.root.appendChild(rot);
  }
  // --- a page that already insets #ui-root by the safe areas (web index.html) must not get a second inset from .wk-safe
  const syncRootInset = () => {
    try {
      const r = ui.root.getBoundingClientRect();
      const inset = r.left > 0.5 || r.top > 0.5 || window.innerWidth - r.right > 0.5 || window.innerHeight - r.bottom > 0.5;
      cls('wk-rootinset', inset);
    } catch {}
  };
  window.addEventListener('resize', syncRootInset);
  touchEnv.syncRootInset = syncRootInset;
  syncRootInset();

  updateTouchEnv(true);
  console.log(`[touch] device=${touchEnv.device} web=${touchEnv.web} ios=${touchEnv.ios} coarse=${mm('(pointer: coarse)')} hoverNone=${mm('(hover: none)')} maxTouch=${navigator.maxTouchPoints || 0} vp=${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`);
}

/** Per frame (cheap): sync touchEnv + <html> classes with the current input device and screen size. */
export function updateTouchEnv(force = false) {
  if (_stick) input.usingTouch = true; // --touchStick (tests): synthetic key presses must not switch the touch UI off
  const active = !!input.usingTouch;
  const portrait = touchEnv.device && window.innerHeight > window.innerWidth * 1.05;
  const compact = (active || touchEnv.device) && Math.min(window.innerHeight, window.innerWidth) <= 600;
  let changed = force;
  if (active !== touchEnv.active) { touchEnv.active = active; changed = true; if (!active) input.touchClear(); }
  if (compact !== touchEnv.compact) { touchEnv.compact = compact; changed = true; }
  if (portrait !== touchEnv.portrait) { touchEnv.portrait = portrait; changed = true; }
  if (!changed) return;
  cls('wk-touch', active); cls('wk-compact', compact); cls('wk-touchdev', touchEnv.device); cls('wk-portrait', portrait);
  try { _ui?._resize?.(); } catch {}
  bus.emit('touch:mode', { active, compact });
}

function ensureViewportMeta() {
  try {
    let m = document.querySelector('meta[name="viewport"]');
    if (!m) { m = document.createElement('meta'); m.name = 'viewport'; document.head.appendChild(m); }
    const want = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
    if (!/viewport-fit=cover/.test(m.content || '') || !/user-scalable=no/.test(m.content || '')) m.content = want;
  } catch {}
}
