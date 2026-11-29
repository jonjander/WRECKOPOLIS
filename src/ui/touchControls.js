// On-screen driving controls for phones / touch screens (FIX-TOUCH, owned by UI). Built once by UI, shown only while
// the touch UI is on (touch.js: touchEnv.active) and the local player is in an event (screen 'hud'). Writes into
// input.touch (src/core/input.js) so modes, stunts and menus see exactly the same actions as keyboard / gamepad.
//
// Layout (landscape, two thumbs, inside the safe area; sizes in CSS px x settings.touchSize):
//   left 42 %     STEER zone. Put the thumb down anywhere = a slider centred under it; slide +-62 px = full lock
//                 (6 % dead zone, mild expo, smoothing; past full lock the centre follows the thumb so reversing reacts at
//                 once). TILT mode (OPTIONS > STEERING): the phone is the wheel; touching the zone still steers.
//   bottom right  GAS (tall pedal) with NITRO above it (NITRO = gas + boost, so the right thumb just slides up), BRAKE /
//                 REVERSE with HANDBRAKE above it. The right thumb can slide between these four without lifting.
//                 Stunt events: NITRO becomes EJECT (= gas + the nitro key): hold = slow-mo aim with the ping-pong meter,
//                 release = launch, tap in the air = hop. Drive challenges (hill climb / precision) use the normal pedals.
//   top right     LOOK BACK (hold), RESET, CAMERA, TABLE (scoreboard toggle), PAUSE.
import { input } from '../core/input.js';
import { settings } from '../core/settings.js';
import { bus } from '../core/events.js';
import { h, setText, toggleCls } from './menu.js';
import { touchEnv } from './touch.js';

const STEER_RANGE = 62;   // px (x size) of thumb travel from centre to full lock
const STEER_DEAD = 0.06;  // fraction of the range
const STEER_EXPO = 1.25;  // >1 = finer near the centre
const STEER_RATE = 24;    // 1/s smoothing toward the thumb
const GROUP = ['gas', 'brake', 'nitro', 'hand']; // right-thumb controls you can slide between
const SIZES = { s: 0.85, m: 1, l: 1.15 };
const TILT_DEG = { low: 32, normal: 24, high: 17 }; // tilt for full lock

// ------------------------------------------------------------------ tilt steering (DeviceOrientation)
export const tilt = {
  listening: false, granted: null, rel: null, lastT: 0, value: 0,
  /** iOS 13+: must be called from a tap (user gesture). Resolves true when motion access is granted. */
  request() {
    try {
      const DOE = window.DeviceOrientationEvent;
      if (DOE && typeof DOE.requestPermission === 'function') {
        return DOE.requestPermission().then((r) => { this.granted = r === 'granted'; if (this.granted) this.start(); return this.granted; }).catch(() => { this.granted = false; return false; });
      }
    } catch {}
    this.granted = true; this.start();
    return Promise.resolve(true);
  },
  needsGesture() { try { return typeof window.DeviceOrientationEvent?.requestPermission === 'function' && this.granted !== true; } catch { return false; } },
  start() {
    if (this.listening) return;
    this.listening = true;
    this._h = (e) => this._on(e);
    window.addEventListener('deviceorientation', this._h);
  },
  stop() { if (!this.listening) return; this.listening = false; window.removeEventListener('deviceorientation', this._h); this.rel = null; },
  _on(e) {
    if (e.beta === null || e.gamma === null || e.beta === undefined) return;
    const D = Math.PI / 180;
    const b = e.beta * D, gm = e.gamma * D;
    // gravity in device coordinates (from the Z-X'-Y'' Euler angles; alpha does not affect it), screen-plane part only
    const gx = Math.cos(b) * Math.sin(gm), gy = -Math.sin(b);
    if (Math.hypot(gx, gy) < 0.22) return; // phone lying flat: no usable wheel angle, keep the last one
    const th = Math.atan2(gx, -gy) / D; // device roll vs gravity in the screen plane, 0 = upright portrait, + = clockwise
    let ang = 0;
    try { ang = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : (window.orientation || 0); } catch {}
    this.rel = wrap180(th + ang); // 0 = level in the current landscape orientation, + = turned clockwise (right)
    this.lastT = performance.now();
  },
  /** Raw steer -1..1 from the current tilt (null = no sensor data). */
  read() {
    if (this.rel === null || performance.now() - this.lastT > 1500) return null;
    const max = TILT_DEG[settings.tiltSens] || TILT_DEG.normal;
    const d = wrap180(this.rel - (Number(settings.tiltCalib) || 0));
    const a = Math.abs(d) < 1.5 ? 0 : (Math.abs(d) - 1.5) * Math.sign(d);
    return Math.max(-1, Math.min(1, a / max));
  },
  /** Current tilt becomes "straight ahead". */
  calibrate() { if (this.rel === null) return false; settings.tiltCalib = Math.round(this.rel * 10) / 10; return true; },
};
function wrap180(d) { d = ((d + 180) % 360 + 360) % 360 - 180; return d; }

// ------------------------------------------------------------------ overlay
export class TouchControls {
  constructor(ui) {
    this.ui = ui;
    this.game = ui.game;
    this.visible = false;
    this.touches = new Map(); // identifier -> { ctl, x, y, ox }
    this.held = new Set();    // input actions currently held by the overlay
    this.steer = 0;
    this.prevKey = '';
    this._build();
    this.el.addEventListener('touchstart', (e) => this._start(e), { passive: false });
    this.el.addEventListener('touchmove', (e) => this._move(e), { passive: false });
    this.el.addEventListener('touchend', (e) => this._end(e), { passive: false });
    this.el.addEventListener('touchcancel', (e) => this._end(e, true), { passive: false });
    // desktop touch screens without touch events (pointer only) still get the mouse-free path via touch events in Chromium
    window.addEventListener('blur', () => this.releaseAll());
    this._onSet = ({ key } = {}) => { if (key === 'touchSize' || key === 'touchAlpha' || key === 'touchSteer') this._applySettings(); };
    bus.on('settings:changed', this._onSet);
    this._applySettings();
  }

  _build() {
    const el = this.el = h('div', 'wk-tc');
    el.innerHTML = `
      <div class="wk-tc-steer" data-tc="steer">
        <div class="wk-tc-slider"><div class="trk"><i class="fl"></i><i class="ct"></i></div><div class="knob"><span>◀</span><span>▶</span></div><div class="lb">STEER</div></div>
        <div class="wk-tc-tilt"><div class="whl"><i></i></div><div class="lb">TILT</div></div>
      </div>
      <div class="wk-tc-btn pedal gas" data-tc="gas"><b>GAS</b><small>▲</small></div>
      <div class="wk-tc-btn pedal brake" data-tc="brake"><b>BRAKE</b><small>▼ REV</small></div>
      <div class="wk-tc-btn round nitro" data-tc="nitro"><i class="ring"></i><b>NITRO</b><small class="pc"></small></div>
      <div class="wk-tc-btn hand" data-tc="hand"><b>HAND</b><small>BRAKE</small></div>
      <div class="wk-tc-top">
        <div class="wk-tc-btn sm look" data-tc="look"><b>◉</b><small>LOOK</small></div>
        <div class="wk-tc-btn sm reset" data-tc="reset"><b>↺</b><small>RESET</small></div>
        <div class="wk-tc-btn sm cam" data-tc="cam"><b>▣</b><small>CAM</small></div>
        <div class="wk-tc-btn sm board" data-tc="board"><b>≡</b><small>TABLE</small></div>
        <div class="wk-tc-btn sm pause" data-tc="pause"><b>❚❚</b><small>PAUSE</small></div>
      </div>`;
    const q = (s) => el.querySelector(s);
    this.b = { steer: q('.wk-tc-steer'), gas: q('.gas'), brake: q('.brake'), nitro: q('.nitro'), hand: q('.hand'), look: q('.look'), reset: q('.reset'), cam: q('.cam'), board: q('.board'), pause: q('.pause') };
    this.slider = q('.wk-tc-slider'); this.knob = q('.knob'); this.fill = q('.trk .fl');
    this.tiltEl = q('.wk-tc-tilt'); this.tiltWhl = q('.wk-tc-tilt .whl'); this.tiltLb = q('.wk-tc-tilt .lb');
    this.nitroLb = q('.nitro b'); this.nitroPc = q('.nitro .pc');
  }

  _applySettings() {
    const s = SIZES[settings.touchSize] || 1;
    const a = Math.max(0.25, Math.min(1, settings.touchAlpha ?? 0.8));
    document.documentElement.style.setProperty('--tcs', String(s)); // HUD relayout (minimap under the top buttons) reads it too
    this.el.style.setProperty('--tca', a.toFixed(2));
    if (settings.touchSteer === 'tilt' && touchEnv.active) { if (!tilt.needsGesture()) tilt.start(); } else tilt.stop();
  }

  // ---------------------------------------------------------------- touch handling
  _ctlAt(t) {
    const e = t.target && t.target.closest ? t.target.closest('[data-tc]') : null;
    return e && this.el.contains(e) && !e.classList.contains('off') ? e.dataset.tc : null;
  }

  _start(e) {
    e.preventDefault(); // no emulated mouse / click, no scroll, no double-tap zoom, no magnifier
    touchEnv.lastTouch = performance.now(); input.usingTouch = true;
    for (const t of e.changedTouches) {
      const ctl = this._ctlAt(t);
      if (!ctl) continue;
      const rec = { ctl, x: t.clientX, y: t.clientY, ox: t.clientX };
      if (ctl === 'steer') {
        // floating centre under the thumb, kept far enough from the zone edges that full lock stays reachable
        const zr = this.b.steer.getBoundingClientRect(), R = this._range();
        rec.ox = Math.max(zr.left + R * 0.9, Math.min(zr.right - R * 0.9, t.clientX));
        rec.zr = zr;
      } else if (GROUP.includes(ctl)) rec.rects = this._groupRects();
      this.touches.set(t.identifier, rec);
      this._tap(ctl);
    }
    this._sync();
  }

  _move(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      const rec = this.touches.get(t.identifier); if (!rec) continue;
      rec.x = t.clientX; rec.y = t.clientY;
      if (rec.ctl === 'steer') {
        const R = this._range();
        if (rec.x < rec.ox - R) rec.ox = rec.x + R; else if (rec.x > rec.ox + R) rec.ox = rec.x - R; // centre follows past full lock
      } else if (rec.rects) {
        // right thumb slides between GAS / NITRO / BRAKE / HANDBRAKE (stays on the last one when it slides off into nothing)
        for (const [c, r] of rec.rects) {
          if (c !== rec.ctl && t.clientX >= r.left && t.clientX <= r.right && t.clientY >= r.top && t.clientY <= r.bottom) { rec.ctl = c; break; }
        }
      }
    }
    this._sync();
  }

  _end(e) {
    e.preventDefault();
    // iOS (and newer Chromium): motion access for TILT can only be asked from a tap -> touchend is a user activation
    if (settings.touchSteer === 'tilt' && tilt.needsGesture() && tilt.granted === null) tilt.request();
    for (const t of e.changedTouches) this.touches.delete(t.identifier);
    this._sync();
  }

  _groupRects() {
    const out = [];
    for (const c of GROUP) {
      const b = this.b[c]; if (b.classList.contains('off')) continue;
      const r = b.getBoundingClientRect(); if (!r.width) continue;
      out.push([c, { left: r.left - 6, right: r.right + 6, top: r.top - 6, bottom: r.bottom + 6 }]);
    }
    return out;
  }

  _range() { return STEER_RANGE * (SIZES[settings.touchSize] || 1); }

  /** One-shot buttons fire on touch-down (snappy); TABLE toggles the scoreboard. */
  _tap(ctl) {
    if (ctl === 'reset') input.touchTap('reset');
    else if (ctl === 'cam') input.touchTap('camera');
    else if (ctl === 'pause') input.touchTap('pause');
    else if (ctl === 'board') { const hud = this.ui.hud; hud.forceBoard = !hud.forceBoard; this._board = hud.forceBoard; }
  }
  /** Close the scoreboard if the TABLE button opened it (new event / overlay hidden). */
  _boardOff() { if (this._board && this.ui.hud) this.ui.hud.forceBoard = false; this._board = false; }

  /** Held actions / pedals from the current touches. */
  _sync() {
    const n = { gas: 0, brake: 0, nitro: 0, hand: 0, look: 0 };
    let steerRec = null;
    for (const rec of this.touches.values()) {
      if (rec.ctl === 'steer') { if (!steerRec) steerRec = rec; } else if (rec.ctl in n) n[rec.ctl]++;
    }
    this._steerRec = steerRec;
    const want = new Set();
    if (n.nitro) want.add('nitro');
    if (n.hand) want.add('handbrake');
    if (n.look) want.add('lookBack');
    for (const a of this.held) if (!want.has(a)) input.touchHold(a, false);
    for (const a of want) if (!this.held.has(a)) input.touchHold(a, true);
    this.held = want;
    const t = input.touch;
    // NITRO / EJECT also keep the gas down (one thumb: slide up from GAS onto NITRO and keep accelerating)
    t.throttle = n.gas || (n.nitro && this._nitroGas) ? 1 : 0;
    t.brake = n.brake ? 1 : 0;
    for (const c of ['gas', 'brake', 'nitro', 'hand', 'look']) toggleCls(this.b[c], 'down', n[c] > 0);
    toggleCls(this.b.steer, 'down', !!steerRec);
  }

  releaseAll() {
    this.touches.clear();
    for (const a of this.held) input.touchHold(a, false);
    this.held.clear();
    input.touchClear();
    this.steer = 0; this._steerRec = null;
    for (const c of ['gas', 'brake', 'nitro', 'hand', 'look', 'steer']) toggleCls(this.b[c], 'down', false);
    this._drawSteer(0, false);
  }

  // ---------------------------------------------------------------- per frame
  update(dt, hs) {
    const g = this.game, ui = this.ui;
    hs = hs || {};
    const on = touchEnv.active && ui.screen === 'hud' && !!g.mode && !g.attract;
    if (on !== this.visible) {
      this.visible = on;
      toggleCls(this.el, 'on', on);
      if (!on) { this.releaseAll(); this._boardOff(); }
    }
    if (!on) return;
    if (g.mode !== this._mode) { this._mode = g.mode; this._driveCh = false; this.releaseAll(); this._boardOff(); }
    const rig = g.cameraRig;
    const kind = hs.kind || g.mode?.def?.kind || 'race';
    const s = hs.stunt;
    if (kind === 'stunt' && s && s.phase === 'drive') this._driveCh = true; // FIX-DRIVESTUNTS challenges: normal pedals
    const ejectStunt = kind === 'stunt' && !!s && !this._driveCh;
    const spectating = !!(hs.spectating || rig?.spectator);
    const lc = g.mode.localCar;
    const meDone = Array.isArray(hs.standings) && hs.standings.some((x) => x.isLocal && x.finished);
    const phase = s?.phase;
    const drive = !spectating && !!lc && !(meDone && kind !== 'stunt') && (!ejectStunt || phase === 'runup' || phase === 'aim' || phase === 'flight');
    const nitroOn = drive && (ejectStunt ? true : (hs.nitro !== undefined && kind !== 'stunt'));
    this._nitroGas = ejectStunt ? (phase === 'runup' || phase === 'aim') : true;
    const tiltMode = settings.touchSteer === 'tilt';
    // which buttons exist right now
    const vis = {
      steer: drive, gas: drive && phase !== 'flight', brake: drive && phase !== 'flight', nitro: nitroOn, hand: drive && !ejectStunt,
      look: drive && !ejectStunt, reset: drive && phase !== 'flight', cam: drive && phase !== 'flight',
      board: kind !== 'stunt' && Array.isArray(hs.standings) && hs.standings.length > 1, pause: true,
    };
    const key = Object.entries(vis).map(([k, v]) => (v ? k : '')).join(',') + '|' + ejectStunt + '|' + tiltMode;
    if (key !== this.prevKey) {
      this.prevKey = key;
      for (const [k, v] of Object.entries(vis)) toggleCls(this.b[k], 'off', !v);
      toggleCls(this.el, 'eject', ejectStunt);
      toggleCls(this.el, 'tilt', tiltMode);
      // a button that vanished under a thumb lets go of it
      for (const [id, rec] of this.touches) if (!vis[rec.ctl]) this.touches.delete(id);
      this._sync();
      if (ejectStunt) setText(this.nitroLb, 'EJECT'); else setText(this.nitroLb, 'NITRO');
    }
    // NITRO: fill ring = tank; EJECT: what the button does right now
    if (nitroOn && !ejectStunt) {
      const lvl = Math.max(0, Math.min(1, hs.nitro || 0));
      const k = Math.round(lvl * 100);
      if (this._lvl !== k) { this._lvl = k; this.b.nitro.style.setProperty('--lvl', (k / 100).toFixed(2)); setText(this.nitroPc, k + '%'); }
      toggleCls(this.b.nitro, 'full', lvl >= 0.995 && !hs.nitroActive);
      toggleCls(this.b.nitro, 'act', !!hs.nitroActive);
      toggleCls(this.b.nitro, 'hot', false);
    } else if (ejectStunt) {
      let lb = 'EJECT', sub = 'HOLD', hot = false;
      if (phase === 'aim') { lb = s.aimHeld ? 'LET GO!' : 'TAP!'; sub = 'LAUNCH'; hot = true; }
      else if (phase === 'flight') { lb = s.canNudge ? 'HOP!' : 'EJECT'; sub = s.canNudge ? '●'.repeat(s.nudges || 0) + '○'.repeat(Math.max(0, (s.nudgeMax || 2) - (s.nudges || 0))) : ''; hot = !!s.canNudge; }
      else if (s.canEject) { sub = 'HOLD NOW!'; hot = true; }
      else if (s.holdingEarly) sub = 'KEEP HOLDING';
      setText(this.nitroLb, lb); setText(this.nitroPc, sub);
      toggleCls(this.b.nitro, 'hot', hot);
      toggleCls(this.b.nitro, 'full', false); toggleCls(this.b.nitro, 'act', false);
      if (this._lvl !== -1) { this._lvl = -1; this.b.nitro.style.setProperty('--lvl', '1'); }
    }
    toggleCls(this.b.board, 'down', !!ui.hud?.forceBoard);

    // steering: thumb (always wins) or tilt
    const t = input.touch;
    let target = null, thumb = false;
    const rec = this._steerRec;
    if (rec && vis.steer) {
      const R = this._range();
      const raw = Math.max(-1, Math.min(1, (rec.x - rec.ox) / R));
      const a = Math.abs(raw) <= STEER_DEAD ? 0 : (Math.abs(raw) - STEER_DEAD) / (1 - STEER_DEAD);
      target = Math.sign(raw) * Math.pow(a, STEER_EXPO);
      thumb = true;
    } else if (tiltMode && vis.steer) {
      if (!tilt.listening && !tilt.needsGesture()) tilt.start();
      const v = tilt.read();
      if (v !== null) target = v;
    }
    if (target !== null) {
      this.steer += (target - this.steer) * Math.min(1, dt * STEER_RATE);
      if (Math.abs(this.steer) < 0.002 && target === 0) this.steer = 0;
      t.steer = this.steer; t.steerOn = true;
    } else {
      this.steer = 0;
      t.steerOn = false; t.steer = 0;
    }
    this._drawSteer(thumb ? this.steer : 0, thumb, rec);
    if (tiltMode) {
      const v = target !== null && !thumb ? this.steer : 0;
      const ang = Math.round(v * 60);
      if (this._tiltAng !== ang) { this._tiltAng = ang; this.tiltWhl.style.transform = `rotate(${ang}deg)`; }
      const lbl = tilt.read() !== null ? 'TILT' : tilt.needsGesture() ? 'TAP FOR TILT' : 'NO TILT SENSOR';
      setText(this.tiltLb, lbl);
    }
  }

  /** Slider visual: centred under the thumb while touching, resting at its home spot otherwise. */
  _drawSteer(v, touching, rec) {
    const R = this._range();
    let pos = 'home';
    if (touching && rec && rec.zr) {
      const zr = rec.zr;
      pos = `${Math.round(rec.ox - zr.left)}|${Math.round(rec.y - zr.top)}`;
    }
    if (pos !== this._sPos) {
      this._sPos = pos;
      toggleCls(this.slider, 'float', pos !== 'home');
      if (pos !== 'home') { const [x, y] = pos.split('|'); this.slider.style.left = x + 'px'; this.slider.style.top = y + 'px'; }
      else { this.slider.style.left = ''; this.slider.style.top = ''; }
    }
    const k = Math.round(v * 100);
    if (k !== this._sK) {
      this._sK = k;
      this.knob.style.transform = `translate(calc(-50% + ${(v * R).toFixed(1)}px), -50%)`;
      // fill from the centre toward the knob
      const w = Math.abs(v) * R;
      this.fill.style.width = w.toFixed(1) + 'px';
      this.fill.style.left = v < 0 ? `calc(50% - ${w.toFixed(1)}px)` : '50%';
    }
  }

  dispose() {
    bus.off?.('settings:changed', this._onSet);
    this.releaseAll();
    tilt.stop();
    this.el.remove();
  }
}
