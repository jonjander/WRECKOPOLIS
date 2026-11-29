// Input: keyboard + gamepads (standard mapping). Provides analog drive input and
// edge-triggered actions. Call input.update() once per rendered frame (Game does this).
//
// Drive controls (keyboard):  W/Up throttle, S/Down brake+reverse, A/D or Left/Right steer,
//   Space handbrake, Ctrl or N nitro, R reset/respawn, C camera, B or Q look back,
//   E eject/launch driver (stunts), Esc pause, Enter confirm, Tab scoreboard.
// Gamepad: RT throttle, LT brake, left stick steer, A nitro, X handbrake, B look back,
//   Y reset, RB eject, Back/View camera, R-stick click scoreboard, Start pause, LB/RB also used in menus.
// Touch (FIX-TOUCH, src/ui/touchControls.js): the on-screen controls write into input.touch -> same actions / drive input:
//   touch.throttle / touch.brake (0..1), touch.steer (-1..1, used while touch.steerOn), touchHold(action, on) for held
//   buttons (nitro = stunt eject, handbrake, lookBack...), touchTap(action) for one-frame presses (reset, camera, pause,
//   back, confirm). input.usingTouch = the player is on the touch screen (cleared again by keyboard / gamepad use).

import { settings } from './settings.js';

const KEYMAP = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  nitro: ['ControlLeft', 'ControlRight', 'KeyN'],
  reset: ['KeyR'],
  camera: ['KeyC'],
  lookBack: ['KeyB', 'KeyQ'],
  eject: ['KeyE'],
  pause: ['Escape', 'KeyP'],
  confirm: ['Enter', 'NumpadEnter', 'Space'],
  back: ['Escape', 'Backspace'],
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
  menuLeft: ['ArrowLeft', 'KeyA'],
  menuRight: ['ArrowRight', 'KeyD'],
  scoreboard: ['Tab'],
  fullscreen: ['F11'],
  debug: ['F3'],
  chat: ['KeyT'],
};

// Standard gamepad button indices
// Keyboard steering ramp (1/s exponential rates): press toward a side, reverse through centre, release to centre.
// Shared with the vehicle dev dyno (src/vehicle/devscene.js --dyno=turn). FIX-HANDLING: quicker turn-in than the old
// 4.5 / 9 / 7 (90 % lock after 0.33 s instead of 0.51 s) without making a tap twitchy.
export const KBD_STEER_RATES = { press: 7, reverse: 11, release: 8 };
/** One step of the keyboard steering smoother: returns the new smoothed value (-1..1). */
export function smoothKeySteer(cur, target, dt) {
  const R = KBD_STEER_RATES;
  const rate = target === 0 ? R.release : (Math.sign(target) !== Math.sign(cur) ? R.reverse : R.press);
  let v = cur + (target - cur) * Math.min(1, rate * dt);
  if (Math.abs(v) < 0.001) v = 0;
  return v;
}

const PAD = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, LS: 10, RS: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
const PADMAP = {
  nitro: [PAD.A], handbrake: [PAD.X], lookBack: [PAD.B], reset: [PAD.Y], eject: [PAD.RB],
  camera: [PAD.BACK], pause: [PAD.START], confirm: [PAD.A], back: [PAD.B],
  up: [PAD.UP], down: [PAD.DOWN], menuLeft: [PAD.LEFT, PAD.LB], menuRight: [PAD.RIGHT, PAD.RB], scoreboard: [PAD.RS],
};

class Input {
  constructor() {
    this.keys = new Set();
    this.prevActions = new Set();
    this.actions = new Set();
    this.padState = { lx: 0, ly: 0, lt: 0, rt: 0, buttons: [] };
    this.usingPad = false;
    this.enabled = true;       // set false while a text field is focused
    this.driveEnabled = true;  // Game sets false while a menu is open (online the sim keeps running)
    this._steerSmooth = 0;
    this.lastActivity = performance.now();
    // touch source (FIX-TOUCH): held = buttons down, taps = latched presses (a tap shorter than one frame still counts)
    this.touch = { steer: 0, steerOn: false, throttle: 0, brake: 0, held: new Set(), taps: new Set() };
    this.usingTouch = false;
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return; // let text fields work
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      // Ctrl is the nitro key: swallow Ctrl+<key> browser shortcuts (select-all, print, find...) while driving.
      // Ctrl+Shift+I (devtools) is handled by its own listener in main.js and still works.
      if (e.ctrlKey && !(e.shiftKey && e.code === 'KeyI')) e.preventDefault();
      this.keys.add(e.code);
      this.usingPad = false;
      this.usingTouch = false;
      this.lastActivity = performance.now();
    });
    window.addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    // Ctrl + mouse wheel would zoom the whole page while boosting
    window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
    window.addEventListener('blur', () => this.keys.clear());
  }

  _readPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const st = { lx: 0, ly: 0, lt: 0, rt: 0, buttons: [] };
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const dz = (v) => (Math.abs(v) < 0.12 ? 0 : (v - Math.sign(v) * 0.12) / 0.88);
      st.lx = st.lx || dz(p.axes[0] || 0);
      st.ly = st.ly || dz(p.axes[1] || 0);
      const b = p.buttons;
      st.lt = Math.max(st.lt, b[PAD.LT] ? b[PAD.LT].value : 0);
      st.rt = Math.max(st.rt, b[PAD.RT] ? b[PAD.RT].value : 0);
      for (let i = 0; i < b.length; i++) st.buttons[i] = st.buttons[i] || b[i].pressed;
      if (b.some((x) => x.pressed) || Math.abs(st.lx) > 0.3) { this.usingPad = true; this.usingTouch = false; this.lastActivity = performance.now(); }
    }
    this.padState = st;
  }

  /** Call once per frame. */
  update() {
    this._readPad();
    this.prevActions = this.actions;
    this.actions = new Set();
    if (!this.enabled) return;
    for (const [action, codes] of Object.entries(KEYMAP)) {
      if (codes.some((c) => this.keys.has(c))) this.actions.add(action);
    }
    for (const [action, btns] of Object.entries(PADMAP)) {
      if (btns.some((i) => this.padState.buttons[i])) this.actions.add(action);
    }
    // stick as menu nav
    if (this.padState.ly < -0.6) this.actions.add('up');
    if (this.padState.ly > 0.6) this.actions.add('down');
    if (this.padState.lx < -0.6) this.actions.add('menuLeft');
    if (this.padState.lx > 0.6) this.actions.add('menuRight');
    // touch buttons (held) + latched taps (each tap counts for exactly one frame)
    const t = this.touch;
    if (t.held.size) for (const a of t.held) this.actions.add(a);
    if (t.taps.size) { for (const a of t.taps) this.actions.add(a); t.taps.clear(); }
  }

  /** Touch button down / up (held actions: nitro (= stunt eject), handbrake, lookBack...). */
  touchHold(action, on) {
    if (on) { this.touch.held.add(action); this.touch.taps.add(action); this.usingTouch = true; this.lastActivity = performance.now(); }
    else this.touch.held.delete(action);
  }
  /** One-frame press from the touch screen (reset, camera, pause, back, confirm...). */
  touchTap(action) { this.touch.taps.add(action); this.usingTouch = true; this.lastActivity = performance.now(); }
  /** Drop every touch input (overlay hidden, touch cancelled, app sent to the background). */
  touchClear() {
    const t = this.touch;
    t.held.clear(); t.throttle = 0; t.brake = 0; t.steerOn = false; t.steer = 0;
  }

  held(action) { return this.actions.has(action); }
  pressed(action) { return this.actions.has(action) && !this.prevActions.has(action); }
  released(action) { return !this.actions.has(action) && this.prevActions.has(action); }

  /**
   * Analog driving input for the local player.
   * @returns {{throttle:number, brake:number, steer:number, handbrake:boolean, nitro:boolean, reset:boolean, lookBack:boolean, eject:boolean, ejectHeld:boolean, aimUp:number}}
   */
  getDriveInput(dt = 1 / 60) {
    if (!this.enabled || !this.driveEnabled) return { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false, reset: false, lookBack: false, eject: false, ejectHeld: false, aimUp: 0 };
    const k = (a) => KEYMAP[a].some((c) => this.keys.has(c));
    const p = this.padState;
    let throttle = k('throttle') ? 1 : 0;
    let brake = k('brake') ? 1 : 0;
    const t = this.touch;
    throttle = Math.max(throttle, p.rt, t.throttle);
    brake = Math.max(brake, p.lt, t.brake);
    // keyboard steering is smoothed so it is not twitchy; pad is direct; touch / tilt comes pre-smoothed from the overlay
    // (when the thumb lets go, the keyboard smoother brings the wheel back to centre from wherever it was)
    const keySteer = (k('right') ? 1 : 0) - (k('left') ? 1 : 0);
    if (t.steerOn && keySteer === 0) {
      this._steerSmooth = Math.max(-1, Math.min(1, t.steer));
    } else if (keySteer !== 0 || Math.abs(p.lx) < 0.01) {
      this._steerSmooth = smoothKeySteer(this._steerSmooth, keySteer, dt);
    } else {
      this._steerSmooth = p.lx;
    }
    const inv = settings.invertSteer ? -1 : 1;
    return {
      throttle,
      brake,
      steer: Math.max(-1, Math.min(1, this._steerSmooth * inv)),
      handbrake: this.held('handbrake'),
      nitro: this.held('nitro'),
      reset: this.pressed('reset'),
      lookBack: this.held('lookBack'),
      eject: this.pressed('eject'),
      ejectHeld: this.held('eject'),
      // used for stunt launch angle aiming: +1 = aim up
      aimUp: (k('throttle') ? 1 : 0) - (k('brake') ? 1 : 0) || -p.ly,
    };
  }

  /** Rumble on all pads (intensity 0..1, ms). */
  rumble(strong = 0.5, weak = 0.5, ms = 150) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      try { p?.vibrationActuator?.playEffect('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak }); } catch {}
    }
  }
}

export const input = new Input();
