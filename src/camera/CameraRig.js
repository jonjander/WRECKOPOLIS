// Player cameras + spectator director (owned by UI/CAMERA agent).
//
// Contract:
//   const rig = new CameraRig(camera)
//   rig.setTarget(car)                  follow this car (local player usually)
//   rig.cycleMode()                     chase near / chase far / hood / bumper (player input 'camera'); persists settings.cameraMode
//   rig.lookBack = bool
//   rig.setSpectator(on, { cars, track, mode })   auto-director: picks interesting cars + cinematic angles
//   rig.spectateNext() / rig.spectatePrev()       manual override in spectator (holds that car ~10 s)
//   rig.setOverride(fn|null)            modes can take over the camera (e.g. stunt ragdoll follow cam, podium): fn(camera, dt) -> bool handled
//   rig.shake(intensity, duration)      (also listens to bus 'camera:shake')
//   rig.fovKick                         extra FOV (nitro), set by game each frame from car.nitroActive (0..1)
//   rig.update(dt)                      dt = REAL (unscaled) frame time
//
// Extras (UI/camera integration):
//   rig.attachGame(game)                gives the rig access to game.loop (slow-mo), game.ctx.physics (camera collision),
//                                       game.session, game.audio. Called by the UI constructor. rig.physics may also be set directly.
//   rig.spectator (bool) · rig.spectateTarget (Car|null featured car) · rig.shotLabel ('HELI CAM'...; '' when not spectating)
//   rig.shotSerial (increments on every director cut) · rig.modeName ('CHASE NEAR'|'CHASE FAR'|'HOOD'|'BUMPER') · rig.slowmo (bool)
//   rig.requestSlowmo(seconds, scale)   brief slow motion (only while spectating / attract; never while the local player drives online)
// Bus out: 'camera:mode' {name} on cycleMode, 'camera:shot' {label, target} on director cuts.
// Bus in:  'camera:shake' {intensity 0..1, duration s}, 'settings:changed' {key:'cameraMode'}.
import * as THREE from 'three';
import { bus } from '../core/events.js';
import { settings } from '../core/settings.js';
import { args } from '../core/env.js';
import { Director } from './Director.js';
import {
  CAM_RAY, UP, DOWN, clamp, lerp, wrapAngle, expK, noise1, flatForward, flatSpeed, ChaseState, springTo,
} from './camUtil.js';

export const CAM_MODES = [
  // speed sensation comes from FOV widening + a slight drop/close-in + road rumble (pulling the camera back at speed kills it)
  { name: 'CHASE NEAR', kind: 'chase', dist: 6.2, height: 2.3, lookH: 1.05, fov: 64, speedDist: 0.7, speedH: -0.3, speedFov: 19, rumble: 1, yawK: 16, posK: 70, vK: 30 },
  { name: 'CHASE FAR', kind: 'chase', dist: 9.2, height: 3.3, lookH: 1.2, fov: 62, speedDist: 1.6, speedH: -0.2, speedFov: 16, rumble: 0.8, yawK: 13, posK: 60, vK: 26 },
  { name: 'HOOD', kind: 'mount', mount: 'hood', fov: 74, speedFov: 10 },
  { name: 'BUMPER', kind: 'mount', mount: 'bumper', fov: 78, speedFov: 12 },
];

// scratch (never escape these objects)
const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _v = new THREE.Vector3(), _d = new THREE.Vector3();
const _desired = new THREE.Vector3(), _look = new THREE.Vector3(), _pivot = new THREE.Vector3(), _o = new THREE.Vector3();
const _q = new THREE.Quaternion(), _m = new THREE.Vector3(), _e = new THREE.Euler();
const ZERO = new THREE.Vector3();

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.target = null;
    this.lookBack = false;
    this.override = null;
    this.spectator = false;
    this.specOpts = {};
    this.fovKick = 0;
    this.game = null;
    this.physics = null;
    this.mode = clamp((settings.cameraMode | 0) || 0, 0, CAM_MODES.length - 1);
    try { const a = args(); if (a.camMode !== undefined) this.mode = clamp(parseInt(a.camMode, 10) || 0, 0, CAM_MODES.length - 1); } catch {} // test flag --camMode=0..3
    this.spectateTarget = null;
    this.shotLabel = '';
    this.shotSerial = 0;
    this.slowmo = false;
    // horizontal framing bias for director shots (-1..1, + = subject drawn right of center). null = auto
    // (attract mode frames the action on the right third so the main menu on the left stays readable).
    this.frameBias = null;
    this._bias = 0;
    this.out = { pos: new THREE.Vector3(), look: new THREE.Vector3(0, 0, 1), fov: 70, roll: 0, shakeScale: 1 };
    this._chase = new ChaseState();
    this._mountState = new ChaseState();
    this._time = 0;
    this._trauma = 0; this._traumaDecay = 1;
    this._slowT = 0; this._slowScale = 0.35; this._slowCool = 0;
    this._errLogged = false;
    this._lastLookBack = false;
    this.director = new Director(this);
    this._offs = [
      bus.on('camera:shake', (p) => { const o = p || {}; this.shake(o.intensity ?? 0.5, o.duration ?? 0.4); }),
      bus.on('car:impact', (p) => { try { this._onTargetImpact(p); } catch {} }),
      bus.on('car:land', (p) => { try { this._onTargetLand(p); } catch {} }),
      bus.on('settings:changed', (p) => {
        if (p && p.key === 'cameraMode') { const m = clamp((p.value | 0) || 0, 0, CAM_MODES.length - 1); if (m !== this.mode) { this.mode = m; this._chase.reset(); this._mountState.reset(); } }
      }),
    ];
  }

  get modeName() { return CAM_MODES[this.mode]?.name || 'CHASE NEAR'; }

  attachGame(game) { this.game = game || null; }
  /** Game handle (falls back to the window.__game debug handle if attachGame was never called). */
  get g() { return this.game || (typeof window !== 'undefined' ? window.__game : null) || null; }

  setTarget(car) {
    if (car === this.target) return;
    this.target = car || null;
    this._chase.reset(); this._mountState.reset();
  }

  cycleMode() {
    this.mode = (this.mode + 1) % CAM_MODES.length;
    this._chase.reset(); this._mountState.reset();
    try { settings.cameraMode = this.mode; } catch {}
    bus.emit('camera:mode', { name: this.modeName, index: this.mode });
  }

  setSpectator(on, opts = {}) {
    on = !!on;
    if (on) {
      this.spectator = true;
      this.specOpts = opts || {};
      this.director.start(this.specOpts);
    } else {
      const was = this.spectator;
      this.spectator = false;
      this.specOpts = {};
      this.director.stop();
      this.spectateTarget = null;
      this.shotLabel = '';
      this._endSlowmo();
      if (was) this._chase.reset();
    }
  }

  spectateNext() { if (this.spectator) this.director.manualStep(1); }
  spectatePrev() { if (this.spectator) this.director.manualStep(-1); }

  setOverride(fn) { this.override = typeof fn === 'function' ? fn : null; }

  shake(intensity = 0.5, duration = 0.4) {
    const i = clamp(+intensity || 0, 0, 1.5), d = Math.max(0.05, +duration || 0.4);
    const t = Math.min(1, Math.max(this._trauma, i) + i * 0.25);
    // decay so that the strongest shake lasts about `duration`
    const decay = t / d;
    if (t >= this._trauma || decay < this._traumaDecay) this._traumaDecay = decay;
    this._trauma = t;
  }

  // ------------------------------------------------------------------ physics helpers
  getPhysics() { return this.g?.ctx?.physics || this.physics || null; }

  /** Static-world ray. Returns time of impact (distance) or -1. */
  ray(origin, dir, maxDist) {
    const ph = this.getPhysics();
    if (!ph || typeof ph.raycast !== 'function') return -1;
    try {
      const h = ph.raycast(origin, dir, maxDist, CAM_RAY);
      return h && h.toi > 0.001 ? h.toi : -1;
    } catch { return -1; }
  }

  /** Pull `pos` toward `pivot` if static geometry is in between. state.occl smooths the release. */
  occlude(pivot, pos, state, dt, minDist = 0.9) {
    _d.subVectors(pos, pivot);
    const len = _d.length();
    if (len < 0.05) return 1;
    _d.multiplyScalar(1 / len);
    let toi = this.ray(pivot, _d, len + 0.35);
    // second ray a bit lower: keeps the lens from skimming just over wall tops / fences
    _o.set(pos.x, pos.y - 0.5, pos.z).sub(pivot);
    const l2 = _o.length();
    if (l2 > 0.05) {
      _o.multiplyScalar(1 / l2);
      const t2 = this.ray(pivot, _o, l2 + 0.2);
      if (t2 >= 0) { const proj = t2 * (len / l2); if (toi < 0 || proj < toi) toi = proj; }
    }
    const allowed = toi >= 0 ? Math.max(minDist, toi - 0.4) : len;
    if (!Number.isFinite(state.occl) || state.occl > len) state.occl = len;
    if (allowed < state.occl) state.occl = allowed;
    else state.occl = Math.min(len, state.occl + (len - state.occl) * expK(2.2, dt) + dt * 0.6);
    if (state.occl < len - 0.01) pos.copy(pivot).addScaledVector(_d, state.occl);
    return clamp(state.occl / len, 0, 1);
  }

  /**
   * Lift the camera over other cars it would otherwise sit inside (grid starts, pile-ups).
   * state.lift is smoothed: rises fast, settles slowly. `cars` = Map|Array|null, `exclude` = featured car.
   */
  carLift(pos, cars, exclude, state, dt) {
    let need = 0;
    if (cars) {
      const it = typeof cars.values === 'function' ? cars.values() : cars;
      for (const c of it) {
        if (!c || c === exclude) continue;
        const p = c.position; if (!p) continue;
        const dx = p.x - pos.x, dz = p.z - pos.z;
        const r = 2.4 + (c.spec?.dims?.length || 4.5) * 0.35;
        const d2 = dx * dx + dz * dz;
        if (d2 > r * r) continue;
        const top = p.y + (c.spec?.dims?.height || 1.4) + 0.9;
        const k = 1 - Math.sqrt(d2) / r;
        const lift = (top - pos.y) * Math.min(1, k * 2.2);
        if (lift > need) need = lift;
      }
    }
    if (!Number.isFinite(state.lift)) state.lift = 0;
    state.lift += (need - state.lift) * expK(need > state.lift ? 10 : 1.5, dt);
    if (state.lift > 0.01) pos.y += state.lift;
  }

  /** Keep `pos` at least `clear` meters above the static ground under it (fallbackY used without physics). */
  groundClamp(pos, clear, fallbackY) {
    _o.set(pos.x, pos.y + 3, pos.z);
    const toi = this.ray(_o, DOWN, 60);
    if (toi >= 0) { const gy = _o.y - toi; if (pos.y < gy + clear) pos.y = gy + clear; }
    else if (Number.isFinite(fallbackY) && pos.y < fallbackY) pos.y = fallbackY;
  }

  // ------------------------------------------------------------------ slow-mo
  _slowmoAllowed() {
    if (!this.spectator) return false;
    const g = this.g; if (!g || !g.loop) return false;
    if (g.attract) return true;
    const s = g.session;
    if (s && s.isOnline) {
      // Never slow the shared simulation while we drive or simulate AI for others.
      const lc = g.mode?.localCar;
      if (s.isLeader) return false;
      if (lc && !lc.wrecked && !g.mode?.localFinished) return false;
    }
    return true;
  }

  requestSlowmo(seconds = 1.2, scale = 0.35) {
    if (this.slowmo || this._slowCool > 0 || !this._slowmoAllowed()) return false;
    this.slowmo = true;
    this._slowT = seconds; this._slowScale = clamp(scale, 0.1, 1);
    this._slowCool = seconds + 5;
    try { this.g.loop.timeScale = this._slowScale; } catch {}
    try { this.g.audio?.setSlowmo?.(1); } catch {}
    try { if (args().camDebug) console.log('[camera] slow-mo', seconds, scale); } catch {}
    return true;
  }

  _updateSlowmo(dt) {
    if (this._slowCool > 0) this._slowCool -= dt;
    if (!this.slowmo) return;
    this._slowT -= dt;
    if (this._slowT <= 0 || !this._slowmoAllowed()) { this._endSlowmo(); return; }
    const ease = this._slowT < 0.35 ? this._slowT / 0.35 : 1; // ramp back to real time
    try { if (this.g?.loop) this.g.loop.timeScale = lerp(1, this._slowScale, ease); } catch {}
    try { if (ease < 1) this.g?.audio?.setSlowmo?.(ease); } catch {}
  }

  _endSlowmo() {
    if (!this.slowmo) return;
    this.slowmo = false; this._slowT = 0;
    try { if (this.g?.loop) this.g.loop.timeScale = 1; } catch {}
    try { this.g?.audio?.setSlowmo?.(0); } catch {}
  }

  get timeScale() { const ts = this.g?.loop?.timeScale; return Number.isFinite(ts) ? ts : 1; }

  // ------------------------------------------------------------------ chase camera (also used by the director)
  /**
   * Weighty chase follow. Writes this.out. P = preset (see CAM_MODES), S = ChaseState.
   * @param {boolean} flip  look back (camera in front of the car looking backwards)
   */
  computeChase(car, dt, P, S, flip = false, fovKick = 0) {
    const cp = car.position;
    const scale = clamp((car.spec?.dims?.length || 4.6) / 4.6, 0.85, 1.25);
    const hscale = clamp((car.spec?.dims?.height || 1.35) / 1.35, 0.9, 1.45);
    const vel = car.velocity && Number.isFinite(car.velocity.x) ? car.velocity : ZERO;
    const hasF = flatForward(car, _f);
    const carYaw = hasF ? Math.atan2(_f.x, _f.z) : S.yaw;
    const spd = flatSpeed(car);
    const sp = clamp(spd / 55, 0, 1);
    const airborne = !!car.airborne && !car.wrecked;

    // heading the camera wants: car heading, nudged toward the travel direction while drifting
    let targetYaw = carYaw;
    const signed = Number.isFinite(car.speed) ? car.speed : spd;
    if (spd > 4 && signed > -1) {
      const velYaw = Math.atan2(vel.x, vel.z);
      const blend = clamp((spd - 4) / 18, 0, 1) * 0.32;
      targetYaw = carYaw + wrapAngle(velYaw - carYaw) * blend;
    }
    if (flip) targetYaw += Math.PI;

    const teleport = S.init && (S.car !== car || S.lastPos.distanceToSquared(cp) > 25 * 25);
    if (!S.init || teleport || S.flip !== flip) {
      S.yaw = targetYaw; S.yawVel = 0; S.lastTargetYaw = targetYaw; S.air = airborne ? 1 : 0; S.occl = Infinity;
      S.fov = P.fov; S.car = car; S.flip = flip;
    }

    // --- yaw spring (rotational lag) ---
    const targetRate = clamp(wrapAngle(targetYaw - S.lastTargetYaw) / Math.max(dt, 1e-4), -6, 6);
    S.lastTargetYaw = targetYaw;
    const k = (P.yawK || 14) * (airborne ? 0.25 : 1);
    const c = 2 * Math.sqrt(k) * 0.9;
    const steps = Math.max(1, Math.ceil(dt / (1 / 90))), h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const diff = wrapAngle(targetYaw - S.yaw);
      S.yawVel += (k * diff + c * (targetRate - S.yawVel)) * h;
      S.yaw += S.yawVel * h;
    }
    // never let the camera swing too far off the car's tail
    const maxOff = 0.5;
    const off = wrapAngle(S.yaw - targetYaw);
    if (off > maxOff) S.yaw = targetYaw + maxOff; else if (off < -maxOff) S.yaw = targetYaw - maxOff;
    if (!hasF) { const y = S.yaw - (flip ? Math.PI : 0); _f.set(Math.sin(y), 0, Math.cos(y)); } // car pointing up/down: use our own heading

    S.air += ((airborne ? 1 : 0) - S.air) * expK(airborne ? 2.5 : 1.6, dt);

    // --- desired position ---
    const dist = P.dist * scale + (P.speedDist || 0) * sp + 2.2 * S.air;
    const height = P.height * hscale + (P.speedH ?? 0.25) * sp + 1.3 * S.air;
    _d.set(Math.sin(S.yaw), 0, Math.cos(S.yaw));
    _desired.copy(cp).addScaledVector(_d, -dist);
    _desired.y += height;

    if (!S.init || teleport || S._snap) {
      S.pos.copy(_desired); S.vel.copy(vel); S.look.copy(cp); S.init = true; S._snap = false;
    } else {
      springTo(S.pos, S.vel, _desired, vel, P.posK || 60, (P.vK || 28) * (airborne ? 0.6 : 1), dt);
    }
    S.lastPos.copy(cp);

    // keep a minimum distance from the car (crash stops)
    _v.subVectors(S.pos, cp); _v.y = 0;
    const hd = _v.length(), minD = 2.6 * scale;
    if (hd < minD) { if (hd > 1e-3) _v.multiplyScalar(minD / hd); else _v.copy(_d).multiplyScalar(-minD); S.pos.x = cp.x + _v.x; S.pos.z = cp.z + _v.z; }

    // --- look point: ahead along the CAR's heading (swings into turns before the camera follows) ---
    const dirSign = flip ? -1 : 1;
    const ahead = (1.6 + sp * 5.5) * dirSign;
    _look.copy(cp).addScaledVector(_f, ahead);
    _look.y += P.lookH * hscale + 0.25 * S.air;
    const steer = car.controls && Number.isFinite(car.controls.steer) ? car.controls.steer : 0;
    _r.set(-_f.z, 0, _f.x); // car's right
    _look.addScaledVector(_r, steer * sp * 1.4 * dirSign);
    S.look.lerp(_look, expK(14, dt));

    // --- collision: walls between car and camera, then ground ---
    const out = this.out;
    out.pos.copy(S.pos);
    _pivot.copy(cp); _pivot.y += 1.1 * hscale;
    const vis = this.occlude(_pivot, out.pos, S, dt, 1.2);
    // pulled in by a wall: crane up so we look over the car instead of into its bumper
    S.squeeze = (S.squeeze || 0) + ((1 - vis) - (S.squeeze || 0)) * expK(vis < 1 - (S.squeeze || 0) ? 8 : 2, dt);
    if (S.squeeze > 0.01) out.pos.y += S.squeeze * 2.2;
    this.groundClamp(out.pos, 0.55, cp.y + 0.3);
    this.carLift(out.pos, this.spectator ? this.director.list : this.g?.mode?.cars, car, S, dt);
    out.look.copy(S.look);

    // --- FOV & roll ---
    const targetFov = P.fov + (P.speedFov || 0) * sp + fovKick * 11 + S.air * 4;
    S.fov += (targetFov - S.fov) * expK(3, dt);
    out.fov = S.fov;
    S.roll += (clamp(S.yawVel * 0.025, -0.05, 0.05) * sp - S.roll) * expK(4, dt);
    out.roll = S.roll;
    out.shakeScale = 1;
    // road rumble: tiny high-frequency jitter that grows with speed (rougher off the asphalt), none in the air
    if (P.rumble && !airborne && !this.spectator && sp > 0.3) {
      const w = car.wheels && car.wheels[2];
      const rough = w && w.surface && w.surface !== 'asphalt' ? 2.2 : 1;
      const a = P.rumble * (sp - 0.3) * 0.022 * rough;
      const t = this._time * 31;
      out.pos.x += noise1(t, 2.1) * a; out.pos.y += noise1(t, 4.3) * a; out.pos.z += noise1(t, 6.7) * a;
    }
  }

  /** Crash / landing shake for the followed car (player cams only; the director handles its own targets). */
  _onTargetImpact(p) {
    const car = this.target;
    if (!p || !car || this.spectator || p.scrape) return;
    if (p.car !== car && p.other !== car) return;
    const m = car.spec?.mass || 1400;
    const dv = (p.car === car ? (+p.impulse || 0) / m : (+p.relSpeed || 0) * 0.5);
    if (!(dv > 3.5)) return;
    const k = clamp((dv - 3.5) / 15, 0, 1);
    this.shake(0.12 + 0.75 * k, 0.22 + 0.4 * k);
  }

  _onTargetLand(p) {
    if (!p || p.car !== this.target || this.spectator) return;
    const v = +p.impactSpeed || 0;
    if (v < 4.5 || (p.airTime || 0) < 0.25) return;
    this.shake(clamp((v - 4.5) / 12, 0.08, 0.6), 0.3);
  }

  /** Hood / bumper camera rigidly mounted (slightly smoothed) to the car. Writes this.out. */
  computeMount(car, kind, dt, S, flip = false, fovKick = 0, baseFov = 74, speedFov = 10) {
    const d = car.spec?.dims || { length: 4.5, height: 1.35, wheelRadius: 0.34, rideHeight: 0.2 };
    const q = car.quaternion || car.object?.quaternion;
    const cp = car.position;
    const teleport = S.init && (S.car !== car || S.lastPos.distanceToSquared(cp) > 25 * 25);
    if (!S.init || teleport) { if (q) S.q.copy(q); S.init = true; S.car = car; S.fov = baseFov; }
    if (q) S.q.slerp(q, expK(kind === 'bumper' ? 26 : 18, dt));
    S.lastPos.copy(cp);
    if (kind === 'bumper') _m.set(0, (d.rideHeight || 0.2) - (d.wheelRadius || 0.34) + 0.32, flip ? -(d.length * 0.5 + 0.1) : d.length * 0.5 + 0.12);
    else _m.set(0, ((d.height || 1.35) - (d.wheelRadius || 0.34)) * 0.84 + 0.06, flip ? -d.length * 0.32 : d.length * 0.27);
    _m.applyQuaternion(S.q);
    const out = this.out;
    out.pos.copy(cp).add(_m);
    _f.set(0, 0, flip ? -1 : 1).applyQuaternion(S.q);
    _f.y = clamp(_f.y, -0.25, 0.25) - (kind === 'hood' ? 0.025 : 0.01);
    out.look.copy(out.pos).addScaledVector(_f, 20);
    const sp = clamp(flatSpeed(car) / 55, 0, 1);
    const tf = baseFov + speedFov * sp + fovKick * 10;
    S.fov += (tf - S.fov) * expK(3, dt);
    out.fov = S.fov;
    // roll with the car body (horizon tilts with body roll, like a real mounted camera)
    _e.setFromQuaternion(S.q, 'YXZ');
    out.roll = clamp(_e.z, -0.5, 0.5) * (flip ? -1 : 1);
    out.shakeScale = 0.35;
  }

  // ------------------------------------------------------------------ frame
  update(dt) {
    try {
      dt = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0, 0.1);
      this._time += dt;
      this._updateSlowmo(dt);
      const cam = this.camera;
      if (!cam) return;

      if (this.override) {
        let handled = false;
        try { handled = !!this.override(cam, dt); } catch (e) { this._logErr(e, 'override'); this.override = null; }
        if (handled) { this._applyShake(cam, dt, 0.6, true); return; }
      }

      let ok = false;
      if (this.spectator) {
        try { ok = this.director.update(dt, dt * this.timeScale); } catch (e) { this._logErr(e, 'director'); ok = false; }
        if (!ok) { this.spectateTarget = null; }
      }
      if (!ok && this.target && this.target.position) {
        const P = CAM_MODES[this.mode] || CAM_MODES[0];
        const flip = !!this.lookBack;
        if (flip !== this._lastLookBack) { this._chase.reset(); this._lastLookBack = flip; }
        if (P.kind === 'mount') this.computeMount(this.target, P.mount, dt, this._mountState, flip, this.fovKick || 0, P.fov, P.speedFov);
        else this.computeChase(this.target, dt, P, this._chase, flip, this.fovKick || 0);
        ok = true;
      }
      if (!ok) { this._applyShake(cam, dt, 1, true); return; } // nothing to follow: keep pose

      this._apply(cam, dt);
    } catch (e) { this._logErr(e, 'update'); }
  }

  _apply(cam, dt) {
    const o = this.out;
    if (!Number.isFinite(o.pos.x) || !Number.isFinite(o.look.x)) return;
    cam.position.copy(o.pos);
    cam.up.copy(UP);
    if (o.pos.distanceToSquared(o.look) > 1e-6) cam.lookAt(o.look);
    const fov = clamp(Number.isFinite(o.fov) ? o.fov : 70, 8, 110);
    // rule-of-thirds bias (spectator shots only): yaw the lens so the subject sits off-center
    const wantBias = this.spectator ? (this.frameBias ?? (this.g?.attract ? 0.3 : 0)) : 0;
    this._bias += (clamp(+wantBias || 0, -1, 1) - this._bias) * expK(3, dt);
    if (Math.abs(this._bias) > 0.002) {
      const hHalf = Math.atan(Math.tan((fov * Math.PI) / 360) * (cam.aspect || 1.78));
      cam.rotateY(this._bias * hHalf * 0.85);
    }
    if (o.roll) cam.rotateZ(o.roll);
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    this._applyShake(cam, dt, o.shakeScale ?? 1, false);
  }

  _applyShake(cam, dt, scale, rotOnly) {
    if (this._trauma <= 0) return;
    this._trauma = Math.max(0, this._trauma - this._traumaDecay * dt);
    const a = this._trauma * this._trauma * scale;
    if (a < 1e-4) return;
    const t = this._time * 22;
    if (!rotOnly) {
      _v.set(noise1(t, 1.3), noise1(t, 7.1) * 0.8, 0).multiplyScalar(0.32 * a).applyQuaternion(cam.quaternion);
      cam.position.add(_v);
    }
    cam.rotateX(noise1(t, 3.7) * 0.035 * a);
    cam.rotateY(noise1(t, 5.9) * 0.035 * a);
    cam.rotateZ(noise1(t * 0.7, 9.2) * 0.05 * a);
  }

  _logErr(e, where) {
    if (this._errLogged) return;
    this._errLogged = true;
    console.error(`[camera] ${where} failed:`, e && e.stack || e);
  }

  dispose() {
    this.setSpectator(false);
    for (const off of this._offs) try { off(); } catch {}
    this._offs.length = 0;
  }
}
