// Computer-controlled driver (owned by AI). Writes car.controls each fixed step.
//
// Contract:
//   const ai = new AIDriver(car, { track, mode, skill: 0..1, aggression: 0..1, personality?, rng, difficulty? })
//      difficulty: explicit CPU level ('easy'|'normal'|'hard'|'adaptive'); default = mode.cpuSkill for CPU players
//   ai.fixedUpdate(dt, { cars, raceState })   only called when car.isLocal (owner simulates AI)
//      raceState (race): { progress: Map<carId, totalProgress>, leaderProgress }  -> rubber banding
//      (falls back to mode.progress.get(id).total when raceState is absent)
//   ai.behavior = 'race' | 'derby' | 'stunt-runup' | 'idle' | 'autopilot'
//   ai.setLine(origin: Vector3, direction: Vector3)   stunt run-up line (behavior 'stunt-runup')
//   ai.wantsReset  (bool) — set when stuck/flipped for a while; the mode performs the respawn
//   ai.personality {name, skill, aggression, ...}  (see personalities.js) ; ai.skill / ai.aggression mirror it
//   ai.rubberBand = true   set false to disable rubber banding (e.g. time trials)
//   ai.diff / ai.cpuLevel  CPU difficulty preset (difficulty.js) from mode.cpuSkill; only for CPU players (session isAI),
//                          an AI driving a human's car (autodrive, dropped player, autopilot) stays NEUTRAL (= HARD)
//   ai._adapt              ADAPTIVE race term (-0.14..+0.08 grip use), smoothed; 0 on fixed levels
//   ai.dispose()
//
// Design (all allocation-free per step):
//   * racingLine.js — shared min-curvature line, signed curvature, per-sample radius, projection with index hint.
//   * Speed: v(s) = sqrt(aLat * R) over a braking-distance look-ahead (v_allowed = sqrt(v_c^2 + 2 a_brake d)).
//     aLat / aBrake / steering gain are MEASURED online from the car's real response, and per-corner speed factors
//     are learned from overshoots (running wide / hitting walls) and clean passes -> adapts to any handling model.
//   * Steering: pure pursuit on the line (speed-scaled look-ahead) -> desired curvature -> learned steer gain,
//     plus yaw-rate damping (counter-steers slides, no oscillation at speed), rate-limited by skill.
//   * Traffic: shared per-step track-space projections of all cars -> follow / overtake (lane offset) /
//     side-by-side avoidance / aggressive nudges & T-bones; start-grid lane spreading; raycast obstacle whiskers
//     (static + heavy props; light props are driven through).
//   * Recovery: reverse-out when stuck, wantsReset when flipped / no progress / far off track / long wrong-way.
//   * Derby: target scoring (distance, health, grudges), predictive ramming, facing incoming attackers, nitro hits.
//     FIX-DERBY2: arenas may expose track.derbyNav {edgeDist(x,z), clampAim(x,z,out,margin?), reachable(x0,z0,x1,z1),
//     center, drop, follow}: aim points are kept inside, the Figure 8 is driven around (follow: corner speeds from the line,
//     only targets reachable in a straight line inside the corridor), the Sky Deck's drop-offs are avoided by an edge guard
//     (drop) while cars near the edge become favourite targets and get pushed outward.
import { bus, Subscriptions } from '../core/events.js';
import { G, groups } from '../physics/physics.js';
import { makeRng } from '../core/rng.js';
import { getRacingLine } from './racingLine.js';
import { resolvePersonality } from './personalities.js';
import { telemetry } from './telemetry.js';
import { args as cliArgs } from '../core/env.js';
import { presetFor, NEUTRAL, raceAdapt, derbyTargetBias, derbyAim, normCpuSkill } from './difficulty.js';

const GRAV = 9.81 * 1.25;
const PLOW_TEST = (() => { try { const a = cliArgs(); return a.aiPlow !== undefined ? (parseFloat(a.aiPlow) || 2) : null; } catch { return null; } })();
const RAY_FILTER = groups(G.WHEELRAY, G.STATIC | G.PROP);
const KC_BIN = 4, KC_BINS = 28;   // steering-gain table: bins of 4 m/s

// ---- shared scratch (single-threaded, never retained) ----
const _p = { i: 0, f: 0, lat: 0, dist2: 0, dy: 0, s: 0 };
const _p2 = { i: 0, f: 0, lat: 0, dist2: 0, dy: 0, s: 0 };
const _adv = { i: 0, f: 0 };
const _ro = { x: 0, y: 0, z: 0 }, _rd = { x: 0, y: 0, z: 0 };
const _aim = { x: 0, z: 0 };

// ---- per-step track-space state of every car (shared by all AIs; computed once per car per physics step) ----
const STATE = new WeakMap(); // Car -> entry
function carState(car, rl, stamp) {
  let e = STATE.get(car);
  if (!e) { e = { stamp: -1, rl: null, i: -1, f: 0, lat: 0, s: 0, dist2: 0, dy: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, hx: 0, hz: 1, vAlong: 0, vLat: 0, speed: 0, halfW: 1, halfL: 2.3 }; STATE.set(car, e); }
  if (e.stamp === stamp && e.rl === rl) return e;
  if (e.rl !== rl) e.i = -1;
  e.stamp = stamp; e.rl = rl;
  const b = car.body;
  if (b && typeof b.translation === 'function') { const t = b.translation(); e.x = t.x; e.y = t.y; e.z = t.z; }
  else { e.x = car.position.x; e.y = car.position.y; e.z = car.position.z; }
  const v = car.velocity; e.vx = v.x; e.vy = v.y; e.vz = v.z;
  const f = car.forward; let hl = Math.hypot(f.x, f.z);
  if (hl > 1e-3) { e.hx = f.x / hl; e.hz = f.z / hl; }
  e.speed = Math.hypot(v.x, v.z);
  const d = car.spec?.dims; e.halfW = d ? d.width * 0.5 : 1; e.halfL = d ? d.length * 0.5 : 2.3;
  if (rl) {
    rl.project(e.x, e.y, e.z, e.i, _p);
    e.i = _p.i; e.f = _p.f; e.lat = _p.lat; e.s = _p.s; e.dist2 = _p.dist2; e.dy = _p.dy;
    const tx = rl.tx[e.i], tz = rl.tz[e.i];
    e.vAlong = e.vx * tx + e.vz * tz;
    e.vLat = e.vx * -tz + e.vz * tx;
  }
  return e;
}

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function wrapPi(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
function sgn(x) { return x < 0 ? -1 : 1; }

let _instances = 0;

export class AIDriver {
  constructor(car, { track, mode = null, skill, aggression, personality = null, rng = null, difficulty = null } = {}) {
    telemetry.init();
    this.car = car; this.track = track; this.mode = mode;
    this.rng = rng || makeRng('ai:' + (car?.id ?? _instances));
    this.personality = resolvePersonality(personality, rng, skill, aggression);
    // CPU difficulty (FIX-AIGHOST): CPU players get the session level (mode.cpuSkill); humans' cars driven by an AI stay neutral
    const pl = mode?.ctx?.session?.state?.players?.[car?.playerId];
    this.cpuLevel = difficulty ? normCpuSkill(difficulty) : (pl && pl.isAI && mode?.cpuSkill ? mode.cpuSkill : null);
    const D = this.diff = this.cpuLevel ? presetFor(this.cpuLevel) : NEUTRAL;
    this.skill = clamp(this.personality.skill + D.skill, 0.15, 1); this.aggression = clamp(this.personality.aggression * D.aggr, 0, 1);
    this._mist = this.personality.mistakes * D.mistakes;     // blunder rate multiplier
    this._nitroHappy = this.personality.nitroHappy * D.nitro;
    this._adapt = 0; this._adaptInit = false;
    this.behavior = (track?.isArena || mode?.kind === 'derby') ? 'derby' : 'race';
    this.wantsReset = false;
    this.rubberBand = true;
    this._idx = _instances++;
    this._stuck = 0; // legacy field (Mode resets it)
    this.rl = track?.path ? getRacingLine(track.path) : null;
    this.me = null;

    const P = this.personality, s = this.skill;
    // ---- tuning derived from personality ----
    this.cornerFrac = (0.8 + 0.18 * s + P.brakeRisk) * D.pace; // fraction of the measured grip used in corners
    this.brakeFrac = (0.7 + 0.22 * s + P.brakeRisk * 0.5) * D.brake; // fraction of measured braking decel used for planning
    this.lineScale = 0.78 + 0.22 * s;                          // how much of the racing line width is used
    this.steerRate = 3.5 + 4.5 * s;                            // steer units per second
    this.trafficEvery = s > 0.8 ? 2 : s > 0.55 ? 3 : 4;        // traffic scan interval (reaction time)
    this.lookScale = 1.08 - 0.12 * s;
    this.edgeMargin = 0.45 + (1 - s) * 0.6;
    this.kMaxScale = 1.3;                                      // curvature demand cap vs. measured grip (0 = off)

    // ---- learned vehicle model (online) ----
    const dims = car?.spec?.dims;
    this.halfW = dims ? dims.width * 0.5 : 1;
    this.halfL = dims ? dims.length * 0.5 : 2.3;
    const wb = dims?.wheelbase || 2.7;
    this.kc = new Float32Array(KC_BINS);
    for (let b = 0; b < KC_BINS; b++) { const v = b * KC_BIN; this.kc[b] = Math.tan(0.5) / wb / (1 + (v / 28) ** 2); }
    // lateral limit prior from geometry: rollover threshold ~ g * track / (2 * h_cg) (static stability factor),
    // capped by a typical tyre mu; refined online by measurement + corner outcomes
    let ssf = 1.25;
    if (dims && dims.track && dims.height) { const h = (dims.rideHeight || 0.2) + (dims.height - (dims.rideHeight || 0.2)) * 0.4; ssf = dims.track / (2 * h); }
    this.aLat = clamp(Math.min(0.92, 0.62 * ssf) * GRAV, 5, 12.5);   // measured lateral grip (m/s^2)
    this.aBrake = 0.75 * GRAV;    // measured braking decel (m/s^2)
    this.gripScale = 1;           // global correction learned from corner outcomes
    this.segF = this.rl ? new Float32Array(this.rl.nSeg).fill(1) : new Float32Array(1);
    // kicker jumps: [sStart, sEnd] along the line (with a run-up); the car keeps to the middle of the ramp there
    // (the racing line hugs the road edge and a ramp's side drop-off/curb flips the car)
    this._initShortcuts(track);
    this._avoidBoom = this.personality.name === 'Pro' || this.personality.name === 'Grandma' || (this.skill > 0.8 && this.aggression < 0.6);
    this._jumpS = [];
    try { for (const j of (this.rl && track?.jumps) || []) { const L = this.rl.length; this._jumpS.push(((j.t0 * L) - 35 + L) % L, (j.t1 * L + 5) % L); } } catch {}

    // ---- runtime state ----
    this.time = 0; this._steps = 0;
    this._yawPrev = null; this._yawRate = 0; this._vPrev = 0; this._vxPrev = 0; this._vzPrev = 0;
    this._lastSteer = 0; this._lastBrake = 0; this._lastThrottle = 0; this._steerI = 0;
    this._rd = 0; this._lastColl = -10;
    this.laneOff = 0; this.laneTarget = 0; this._passSide = 0; this._passUntil = 0;
    this._follow = Infinity; this._sidePush = 0;
    this._ramCar = null; this._ramUntil = 0; this._ramCooldown = 6 + this.rng.next() * 6;
    this._grudgeCar = null; this._grudgeUntil = 0;
    this._obst = [{ s: 0, lat: 0, until: -1 }, { s: 0, lat: 0, until: -1 }, { s: 0, lat: 0, until: -1 }, { s: 0, lat: 0, until: -1 }];
    this._obstIdx = 0;
    this._near = []; // reusable list of nearby car entries
    this._nitroUntil = 0; this._hbUntil = 0; this._hbCooldown = 0;
    this._noise = 0; this._noiseT = 0;
    this._mistakeSeg = -1; this._mistakeType = 0; this._mistakeAmt = 0; this._lastBindSeg = -1;
    this._cornerSeg = -1; this._cornerMaxDev = 0; this._cornerOvershoot = false; this._cornerMaxSteer = 0; this._overCool = 0;
    this._rb = 0; this._rbT = 0; this._blockedT = 0; this._lastSideBySide = -10; this._lastOver = 0; this._upY = 1; this._roll = 0; this._rollPrev = 0; this._rollRate = 0; this._rolling = false; this._rollT = 0; this._aPerp = 0; this._aReq = 0;
    this._startLat = null;
    // recovery
    this.state = 'drive'; this._revT = 0; this._revDur = 1.2; this._revSteer = 0; this._graceT = 1.5;
    this._stuckT = 0; this._flipT = 0; this._offT = 0; this._wrongT = 0; this._stuckCount = 0; this._stuckWindow = 0;
    this._progS = null; this._progAcc = 0; this._progBest = 0; this._progT = 0;
    this._resetCool = 0;
    // laps (telemetry)
    this._lapS = null; this._lapStart = null; this._laps = 0; this._lapDebt = 0;
    this._angToTarget = 0; this._bindR = 1e4; this._bindI = 0; this._nitroClear = 0; this._noiseTarget = 0; this._lastAttacker = null;
    // derby
    this._target = null; this._targetT = 0; this._derbyRev = 0; this._targetDist = Infinity;
    // stunt run-up line
    this._lineO = { x: 0, y: 0, z: 0 }; this._lineD = { x: 0, y: 0, z: 1 }; this._hasLine = false;

    this.subs = new Subscriptions();
    this.subs.on('car:respawn', (e) => { if (e?.car === this.car) this._onRespawn(); });
    this.subs.on('car:impact', (e) => this._onImpact(e));
  }

  /** Stunt run-up: drive straight down origin + direction * s at max speed with nitro. */
  setLine(origin, direction) {
    this._lineO.x = origin.x; this._lineO.y = origin.y; this._lineO.z = origin.z;
    const l = Math.hypot(direction.x, direction.z) || 1;
    this._lineD.x = direction.x / l; this._lineD.y = 0; this._lineD.z = direction.z / l;
    this._hasLine = true;
  }

  fixedUpdate(dt, world = {}) {
    const car = this.car, c = car?.controls;
    if (!c) return;
    const t0 = performance.now();
    try {
      if (!(Number.isFinite(car.speed) && Number.isFinite(car.velocity?.x) && Number.isFinite(car.forward?.x))) {
        c.throttle = 0; c.brake = 0; c.steer = 0; c.handbrake = false; c.nitro = false; // bad physics state: stay neutral
      } else {
        this._update(dt, world);
        // final sanity: valid ranges only, never NaN into the vehicle
        c.throttle = Number.isFinite(c.throttle) ? clamp(c.throttle, 0, 1) : 0;
        c.brake = Number.isFinite(c.brake) ? clamp(c.brake, 0, 1) : 0;
        c.steer = Number.isFinite(c.steer) ? clamp(c.steer, -1, 1) : 0;
        if (!Number.isFinite(this._lastSteer)) this._lastSteer = 0;
        c.handbrake = !!c.handbrake; c.nitro = !!c.nitro;
      }
    } catch (e) {
      if (!this._errLogged) { this._errLogged = true; console.error('[ai] driver error', e && e.stack || e); }
      c.throttle = 0.5; c.brake = 0; c.handbrake = false; c.nitro = false;
    }
    if (telemetry.enabled) telemetry.cost(car.ctx?.physics?.time ?? this._steps, performance.now() - t0, dt);
  }

  // ------------------------------------------------------------------ core
  _update(dt, world) {
    const car = this.car, c = car.controls;
    this.time += dt; this._steps++;
    // idle: hold still (brake at standstill would mean reverse) 
    if (this.behavior === 'idle') { c.throttle = 0; c.brake = Math.abs(car.speed) > 0.5 ? 1 : 0; c.steer = 0; c.handbrake = true; c.nitro = false; return; }
    const rl = this.rl;
    const stamp = car.ctx?.physics?.time ?? this._steps;
    const me = this.me = carState(car, rl, stamp);
    this._sense(dt, me);
    if (car.needsRespawn) this._requestReset('needsRespawn');
    if (car.wrecked) { c.throttle = 0; c.brake = car.speed > 1 ? 0.3 : 0; c.handbrake = car.speed <= 1; c.nitro = false; c.steer *= 0.9; return; }

    const beh = this.behavior;
    if (beh === 'derby') this._derby(dt, world, me);
    else if (beh === 'stunt-runup' && this._hasLine) this._runup(dt, me);
    else if (rl) this._race(dt, world, me, beh === 'autopilot');
    else { c.throttle = 0.4; c.brake = 0; c.steer = 0; }

    if (beh !== 'stunt-runup') this._recovery(dt, me, !this._sc);
    if (beh === 'derby' && this.track?.derbyNav?.drop) this._edgeGuard(dt, me);
    if (car.airborne) this._airborne(dt);

    // steering rate limit (applied last so recovery/airborne also stay smooth)
    const maxD = this.steerRate * dt * (this.state === 'reverse' ? 2 : 1);
    const ds = clamp(c.steer - this._lastSteer, -maxD, maxD);
    c.steer = clamp(this._lastSteer + ds, -1, 1);
    this._lastSteer = c.steer; this._lastBrake = c.brake; this._lastThrottle = c.throttle;
    if (telemetry.enabled) {
      const s = telemetry.stat(this); if (car.speedKmh > s.maxKmh) s.maxKmh = car.speedKmh;
      if (telemetry.trace !== null && telemetry.traceMatch(this) && this._steps % (telemetry.traceEvery || 15) === 0) {
        const q = car.quaternion, upY = 1 - 2 * (q.x * q.x + q.z * q.z);
        console.log(`[ai:trace] ${car.name} t=${this.time.toFixed(1)} flipT=${this._flipT.toFixed(1)} rc=${this._resetCool.toFixed(1)} wr=${this.wantsReset?1:0} i=${me.i} lat=${me.lat.toFixed(1)} line=${rl ? (rl.off[me.i] * this.lineScale + this.laneOff).toFixed(1) : '-'} v=${car.speed.toFixed(1)} vt=${(this._vt ?? 0).toFixed(1)} R=${(this._bindR ?? 0).toFixed(0)} st=${c.steer.toFixed(2)} th=${c.throttle.toFixed(2)} br=${c.brake.toFixed(2)} hb=${c.handbrake ? 1 : 0} n=${c.nitro ? 1 : 0} yaw=${this._yawRate.toFixed(2)}/${this._rd.toFixed(2)} kc=${this._kcAt(Math.max(0, car.speed)).toFixed(3)} aLat=${this.aLat.toFixed(1)} aBr=${this.aBrake.toFixed(1)} grip=${this.gripScale.toFixed(2)} up=${upY.toFixed(2)} roll=${this._roll.toFixed(2)} air=${car.airborne ? 1 : 0} st8=${this.state}`);
      }
    }
  }

  /** Measure yaw rate, accelerations, learn steer gain / grip / braking from the car's actual response. */
  _sense(dt, me) {
    const car = this.car;
    const yaw = Math.atan2(me.hx, me.hz); // + = towards car's left
    if (this._yawPrev === null) this._yawPrev = yaw;
    const r = -wrapPi(yaw - this._yawPrev) / dt; // + = turning right
    this._yawPrev = yaw;
    this._yawRate += (r - this._yawRate) * 0.5;
    const v = Math.max(0, car.speed);
    // collision detection from velocity jumps (works even if VEHICLE doesn't emit car:impact)
    const dvx = me.vx - this._vxPrev, dvz = me.vz - this._vzPrev;
    if (me.speed > 3) { const aPerp = Math.abs(dvx * -me.vz + dvz * me.vx) / (me.speed * dt); if (aPerp < 60) this._aPerp += (aPerp - this._aPerp) * 0.25; }
    const jump = Math.hypot(dvx, dvz);
    this._vxPrev = me.vx; this._vzPrev = me.vz;
    if (jump > 3.2 && this._steps > 2) { this._lastColl = this.time; if (telemetry.enabled) telemetry.event(this, 'collision'); }
    const grounded = !car.airborne && this.time - this._lastColl > 0.4;
    // body roll: world-up tilt + one side's wheels unloaded (robust to banked roads)
    const q = car.quaternion;
    this._upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    const W = car.wheels;
    let twoWheel = false;
    if (W && W.length >= 4) {
      const left = (W[0].contact ? 1 : 0) + (W[2].contact ? 1 : 0), right = (W[1].contact ? 1 : 0) + (W[3].contact ? 1 : 0);
      twoWheel = (left === 0 && right === 2) || (right === 0 && left === 2);
    }
    // lateral tilt only (pitch from braking must not count): sin(roll) = carUp . horizontalRight
    const upX = 2 * (q.x * q.y - q.w * q.z), upZ = 2 * (q.y * q.z + q.w * q.x);
    const roll = Math.abs(upX * -me.hz + upZ * me.hx);
    const dRoll = (roll - this._rollPrev) / dt; this._rollPrev = roll;
    this._rollRate += (dRoll - this._rollRate) * 0.3;
    this._roll = roll;
    this._rolling = v > 6 && this._aPerp > 2.5 && (roll > 0.38 || twoWheel || (roll > 0.18 && this._rollRate > 0.12));
    if (grounded && v > 4) {
      // slip angle (velocity vs heading)
      const vh = me.speed || 1;
      const sinB = (me.vx * me.hz - me.vz * me.hx) / vh;
      const st = this._lastSteer;
      const aMeas = this._aPerp;
      // steering gain: curvature per unit steer at this speed
      if (Math.abs(st) > 0.06 && Math.abs(st) < 0.8 && Math.abs(sinB) < 0.09 && Math.abs(this._yawRate) > 0.01) {
        const kcm = (this._yawRate / v) / st;
        if (kcm > 0.002 && kcm < 1) {
          const fb = v / KC_BIN, b0 = Math.min(KC_BINS - 1, Math.floor(fb)), b1 = Math.min(KC_BINS - 1, b0 + 1), w = fb - b0;
          const k = Math.min(1, dt * 2.5);
          this.kc[b0] += (kcm - this.kc[b0]) * k * (1 - w);
          this.kc[b1] += (kcm - this.kc[b1]) * k * w;
        }
      }
      // lateral grip: saturated (understeer, big slide, or body rolling / two-wheeling) -> this is the limit
      const rolling = this._rolling;
      const sat = (Math.abs(st) > 0.9 && Math.abs(this._yawRate) < 0.75 * Math.abs(this._rd) && v > 10) || Math.abs(sinB) > 0.2;
      const demand = v * Math.abs(this._rd);
      // rolling only ever lowers the estimate (a roll at a high reading means something else shoved us)
      if (rolling && v > 8 && aMeas > 0.6 * this.aLat) { const tgt = clamp(aMeas * 0.9, 4, 30); if (tgt < this.aLat) this.aLat += (tgt - this.aLat) * Math.min(1, dt * 1.5); }
      else if (sat && v > 10 && demand > 0.7 * this.aLat && aMeas > 0.5 * this.aLat) this.aLat += (clamp(aMeas * 1.03, 4, 30) - this.aLat) * Math.min(1, dt * 0.6);
      else if (aMeas > this.aLat && Math.abs(sinB) < 0.12 && this._roll < 0.15) this.aLat += (Math.min(30, aMeas) - this.aLat) * Math.min(1, dt * 0.3);
      // braking decel
      if (this._lastBrake > 0.75 && this._lastThrottle < 0.05 && v > 5 && this._vPrev > v) {
        const dec = (this._vPrev - v) / dt;
        if (dec < 40) this.aBrake += (clamp(dec, 3, 30) - this.aBrake) * Math.min(1, dt * 2);
      }
    }
    this._vPrev = v;
  }

  _kcAt(v) {
    const fb = clamp(v, 0, (KC_BINS - 1) * KC_BIN) / KC_BIN, b0 = Math.min(KC_BINS - 2, Math.floor(fb)), w = fb - b0;
    return Math.max(0.003, this.kc[b0] * (1 - w) + this.kc[b0 + 1] * w);
  }

  /** Allowed |lateral| for this car at sample i (road half width minus car half width and margin). */
  _limAt(i) { return Math.max(0, this.rl.halfW[i] - this.halfW - this.edgeMargin); }

  // ------------------------------------------------------------------ race
  _race(dt, world, me, autopilot) {
    const car = this.car, c = car.controls, rl = this.rl, P = this.personality;
    const v = Math.max(0, car.speed);
    const n = rl.n;
    const elapsed = this.mode?.elapsed ?? this.time;
    if (this._startLat === null) {
      // grid spread: hold our grid lane and blend into the racing line over the first seconds
      this._startLat = me.lat - rl.off[me.i] * this.lineScale;
      this.laneOff = this.laneTarget = this._startLat;
    }

    // lap timing (telemetry)
    if (this._lapS !== null) {
      const L = rl.length;
      if (this._lapS > L * 0.75 && me.s < L * 0.25) {
        if (this._lapDebt > 0) this._lapDebt--;  // re-crossing after backing over the line
        else {
          if (this._lapStart !== null) { this._laps++; telemetry.lap(this, this.time - this._lapStart, this._laps); }
          this._lapStart = this.time;
        }
      } else if (this._lapS < L * 0.25 && me.s > L * 0.75) this._lapDebt++;
    }
    this._lapS = me.s;

    // rubber banding (cheap, ~2 Hz)
    this._rbT -= dt;
    if (this._rbT <= 0) { this._rbT = 0.5; this._rb = (this.rubberBand && !autopilot) ? this._rubberBand(world) : 0; this._updateAdapt(world, autopilot); }

    // traffic + obstacles
    if ((this._steps + this._idx) % this.trafficEvery === 0) this._scanTraffic(world, me, elapsed, autopilot, dt * this.trafficEvery);
    if ((this._steps + this._idx) % 3 === 0) this._scanObstacles(me, v);

    // lane offset: start spread decays, pass/avoid targets from traffic
    let target = this.laneTarget;
    if (elapsed < 9 && this._startLat !== null && this._passUntil < this.time && !this._ramCar) {
      const k = clamp(1 - elapsed / 9, 0, 1);
      target = this._startLat * k;
    }
    target += this._sidePush;
    if (this._mistakeSeg >= 0 && this._mistakeType === 2) target += this._mistakeAmt;
    const slew = (this._ramCar ? 4.5 : 2.2 + 1.8 * this.skill) * dt;
    this.laneOff += clamp(target - this.laneOff, -slew, slew);

    // ---- shortcuts (alleys / dirt roads): aggressive & pro drivers sometimes take them ----
    if (this._scList.length && !autopilot) {
      if (!this._sc) this._shortcutDecide(me, v, elapsed);
      if (this._sc && this._shortcutDrive(dt, me, v)) return;
    }

    // ---- pure pursuit target ----
    const Ld = clamp(5 + v * 0.5, 7, 60) * this.lookScale;
    rl.advance(me.i, me.f, Ld, _adv);
    const ti = _adv.i, tf = _adv.f;
    const tj = ti + 1 >= n ? 0 : ti + 1;
    let off = rl.lerpAt(rl.off, ti, tf) * this.lineScale + this.laneOff;
    let lim = this._limAt(ti);
    if (this._jumpS.length) {
      const sT = rl.sc[ti];
      for (let k = 0; k < this._jumpS.length; k += 2) {
        const a = this._jumpS[k], b = this._jumpS[k + 1];
        if (a <= b ? (sT >= a && sT <= b) : (sT >= a || sT <= b)) { lim = Math.min(lim, rl.halfW[ti] * 0.3); break; }
      }
    }
    off = clamp(off, -lim, lim);
    if (PLOW_TEST !== null && this.car === this.mode?.localCar) off = sgn(PLOW_TEST) * (rl.halfW[ti] + Math.abs(PLOW_TEST)); // debug: drive along the sidewalk through the props
    const px = rl.cx[ti] + (rl.cx[tj] - rl.cx[ti]) * tf + off * rl.rx[ti];
    const pz = rl.cz[ti] + (rl.cz[tj] - rl.cz[ti]) * tf + off * rl.rz[ti];
    this._steerTo(px, pz, me, v, dt);
    // anti-roll reflex: tipping over -> unwind the wheel (it cuts lateral load) and lift
    if (this._rolling && !car.airborne) { this._rollT = 0.25; }
    if (this._rollT > 0) {
      // severity: big lean or fast roll-rate -> unwind hard; mild two-wheeling -> ease off a bit
      this._rollT -= dt;
      const sev = Math.max(0.4, clamp((this._roll - 0.15) * 4, 0, 1), this._rollRate > 0.25 ? 1 : 0);
      c.steer *= 1 - 0.85 * sev;
    }

    // ---- target speed ----
    let vt = this._plan(me, v, autopilot);
    // CPU difficulty: cap the target speed at a share of the car's top speed (ADAPTIVE: lower while easing off, back up
    // to the full top speed while catching up). HARD has no cap.
    const topF = this.diff.top * (1 + this._adapt);
    if (topF < 1 && !autopilot) { const cap = (this.car.tune?.topSpeed || 190) / 3.6 * topF; if (vt > cap) vt = cap; }
    if (this._follow < vt) vt = Math.max(0, this._follow);
    const angAhead = this._angToTarget;
    if (Math.abs(angAhead) > 1.6) vt = Math.min(vt, 9); // target behind us: turn around slowly
    this._vt = vt;
    this._speedControl(vt, v, dt);

    // handbrake for hairpins (sparingly)
    this._hbCooldown -= dt;
    if (this._hbUntil > this.time) c.handbrake = true;
    else {
      c.handbrake = false;
      if (this._hbCooldown <= 0 && v > 9 && this._bindR < 22 && Math.abs(angAhead) > 0.55 && Math.abs(c.steer) > 0.8 && (this.skill > 0.6 || this.aggression > 0.6)) {
        this._hbUntil = this.time + 0.18 + 0.15 * this.aggression; this._hbCooldown = 2.0; c.handbrake = true;
      }
    }

    // nitro
    this._nitro(v, vt, autopilot);
    if (this._rollT > 0) { c.throttle *= 0.3; c.nitro = false; c.handbrake = false; }

    // learning per corner
    this._learnCorner(me, v, dt);
  }

  /** Pure pursuit -> desired curvature -> steer via learned gain + yaw-rate damping. */
  _steerTo(px, pz, me, v, dt) {
    const c = this.car.controls;
    // reference heading: blend of nose heading and velocity direction (stable when sliding)
    let hx = me.hx, hz = me.hz;
    if (me.speed > 4 && this.car.speed > 0) {
      const w = clamp((me.speed - 4) / 8, 0, 1) * 0.5;
      hx = hx * (1 - w) + (me.vx / me.speed) * w; hz = hz * (1 - w) + (me.vz / me.speed) * w;
      const l = Math.hypot(hx, hz) || 1; hx /= l; hz /= l;
    }
    const dx = px - me.x, dz = pz - me.z;
    const ahead = dx * hx + dz * hz, right = dx * -hz + dz * hx;
    const d2 = Math.max(1, ahead * ahead + right * right);
    this._angToTarget = Math.atan2(right, ahead);
    let kd;
    if (ahead > 0.5) kd = 2 * right / d2;
    else kd = sgn(right) * 0.25;               // target beside/behind: full lock towards it
    // never ask for more curvature than the tyres (or the roll limit) can deliver: rejoin the line gradually
    if (v > 6 && this.kMaxScale > 0) {
      const kMax = this.kMaxScale * this.aLat * this.gripScale * this.cornerFrac / (v * v);
      if (kd > kMax) kd = kMax; else if (kd < -kMax) kd = -kMax;
    }
    const kc = this._kcAt(v);
    const vv = Math.max(v, 3);
    this._rd = kd * vv;
    let steer = kd / kc;
    // yaw-rate damping (counter-steer slides, kill oscillation)
    const yErr = this._rd - this._yawRate;
    steer += 0.35 * yErr / (kc * vv);
    // integral yaw-rate trim: the car's steering response is non-linear (speed-sensitive lock, rotation/countersteer
    // assists), so a purely learned linear gain under-rotates in tight city corners and runs wide into the wall.
    // Only while grounded, driving forwards and not sliding much; bleeds off on straights; anti-windup clamp.
    const car = this.car;
    if (!car.airborne && car.speed > 4 && Math.abs(this._rd) > 0.12 && this.state === 'drive') {
      if (yErr * this._rd > 0 || yErr * this._steerI < 0) this._steerI += yErr / (kc * vv) * 2.2 * dt;
      this._steerI = clamp(this._steerI, -0.45, 0.45);
    } else this._steerI *= Math.max(0, 1 - dt * 3);
    if (this._rd * this._steerI < 0) this._steerI *= Math.max(0, 1 - dt * 6); // corner direction changed
    steer += this._steerI;
    // human-ish wobble for low skill
    this._noiseT -= dt;
    if (this._noiseT <= 0) { this._noiseT = 0.4 + this.rng.next() * 0.6; this._noiseTarget = (this.rng.next() - 0.5) * 2 * (1 - this.skill) * 0.08 * this._mist; }
    this._noise += ((this._noiseTarget || 0) - this._noise) * Math.min(1, dt * 3);
    c.steer = clamp(steer + this._noise, -1, 1);
  }

  /** Braking-distance look-ahead over the racing line -> target speed (m/s). */
  _plan(me, v, autopilot) {
    const rl = this.rl, n = rl.n, sqrtR = rl.sqrtR, lc = rl.lcurv, dl = rl.dl, segF = this.segF, segLen = rl.segLen, vcv = rl.vcurv;
    const rb = this._rb;
    // first ~12 s: whole field bunched up -> a bit of first-corner caution (no permanent pileups)
    const early = (this.mode?.elapsed ?? this.time) < 12 ? 0.92 : 1;
    const ad = this._adapt;
    const aLat = this.aLat * this.gripScale * this.cornerFrac * (1 + rb + ad) * (autopilot ? 0.92 : 1) * early;
    const aBr = Math.max(2.5, this.aBrake * this.brakeFrac * (1 + ad * 0.6));
    const horizon = Math.min(rl.length * 0.5, v * v / (2 * aBr) + v * 0.5 + 25);
    const nitroH = v * 2.2 + 30;
    let best2 = Infinity, bindI = me.i, nitro2 = Infinity, bindVc2 = 0, bindD = 0;
    let i = me.i, d = -me.f * dl[me.i];
    const lane = this.laneOff;
    const mSeg = this._mistakeSeg, mType = this._mistakeType, mAmt = this._mistakeAmt;
    for (let guard = 0; guard < n && d < horizon; guard++) {
      const sr = sqrtR[i];
      let R = sr * sr;
      if (R < 400) R = Math.max(4, R - lane * sgn(lc[i])); // inside lane = tighter radius
      const seg = (i / segLen) | 0;
      let f = segF[seg];
      if (seg === mSeg && mType === 1) f *= mAmt;
      let vc2 = R * aLat * f;
      // crest inside a corner: the car goes light (less grip). Straight crests/jumps are taken flat out.
      if (vcv[i] < -0.002 && R < 300) vc2 = vc2 / (1 - vc2 * vcv[i] / GRAV);
      const a2 = vc2 + 2 * aBr * Math.max(0, d);
      if (a2 < best2) { best2 = a2; bindI = i; bindVc2 = vc2; bindD = d; }
      if (d < nitroH && vc2 < nitro2) nitro2 = vc2;
      d += dl[i];
      i = i + 1 >= n ? 0 : i + 1;
    }
    const sr = sqrtR[bindI];
    this._bindR = sr * sr; this._bindI = bindI;
    this._aReq = bindD > 0.5 ? (v * v - bindVc2) / (2 * bindD) : (v * v > bindVc2 ? 99 : 0); // decel needed for the binding corner
    this._nitroClear = Math.sqrt(nitro2);
    // mistakes: roll once per new corner
    const bseg = (bindI / segLen) | 0;
    if (bseg !== this._lastBindSeg && this._bindR < 150) {
      this._lastBindSeg = bseg;
      if (this._mistakeSeg >= 0 && rl.deltaS(me.s, rl.sc[this._mistakeSeg * segLen]) < -30) this._mistakeSeg = -1;
      const p = 0.1 * this._mist * (1.15 - this.skill);
      if (this._mistakeSeg < 0 && !autopilot && this.rng.next() < p) {
        this._mistakeSeg = bseg;
        this._mistakeType = this.rng.next() < 0.6 ? 1 : 2;
        this._mistakeAmt = this._mistakeType === 1 ? 1.12 + this.rng.next() * 0.18 : -sgn(lc[bindI]) * (1.2 + this.rng.next() * 1.5);
      }
    }
    if (this._mistakeSeg >= 0 && rl.deltaS(rl.sc[Math.min(n - 1, this._mistakeSeg * segLen)], me.s) > 45) this._mistakeSeg = -1;
    let vt = Math.sqrt(best2);
    // leader rubber band: soft cap on straights
    if (rb < 0) vt = Math.min(vt, Math.max(25, v + 2));
    return vt;
  }

  _speedControl(vt, v, dt) {
    const c = this.car.controls;
    const pb = this._lastBrake, pt = this._lastThrottle;
    const err = vt - v;
    // feed-forward braking: decel the binding corner needs / measured max decel, plus feedback on the speed error
    const ff = this._aReq > 0 && err < 0.8 ? this._aReq / Math.max(2, this.aBrake) : 0;
    if (err > 1.5 && ff < 0.15) { c.throttle = 1; c.brake = 0; }
    else if (err > -0.5 && ff < 0.3) { c.throttle = clamp(0.35 + err * 0.4, 0, 1); c.brake = 0; }
    else { c.throttle = 0; c.brake = clamp(Math.max(ff, 0.2) + Math.max(0, -err - 0.5) * 0.15, 0, 1); }
    // understeer: lift to let the nose bite
    if (v > 10 && Math.abs(c.steer) > 0.95 && Math.abs(this._yawRate) < 0.6 * Math.abs(this._rd)) c.throttle *= 0.5;
    // traction control: spinning the driven tyres out of slow corners (smoke show in 2nd gear) is slower and slides the
    // car wide into the wall. Watch the driven wheels' longitudinal slip and feather the throttle; also squeeze less
    // throttle while the wheel is still wound in.
    const W = this.car.wheels;
    if (W && W.length >= 4 && c.throttle > 0.2 && v > 2 && this.behavior !== 'stunt-runup') {
      const drive = this.car.tune?.drive || 'RWD';
      let sl = 0;
      if (drive !== 'FWD') sl = Math.max(Math.abs(W[2].slipLong || 0), Math.abs(W[3].slipLong || 0));
      if (drive !== 'RWD') sl = Math.max(sl, Math.abs(W[0].slipLong || 0), Math.abs(W[1].slipLong || 0));
      const lim = 2.2 + v * 0.06;
      this._tc = clamp((this._tc || 0) + (sl > lim ? dt * 5 : -dt * 2.5), 0, 0.65);
      c.throttle *= 1 - this._tc;
      const as = Math.abs(c.steer);
      if (as > 0.45 && v < 30) c.throttle = Math.min(c.throttle, 1 - (as - 0.45) * 0.8);
    } else if (this._tc) this._tc = Math.max(0, this._tc - dt * 2.5);
    // leader rubber band: ease off throttle a touch
    if (this._rb < 0 && c.throttle > 0) c.throttle *= 1 + this._rb * 1.5;
    // CPU difficulty: throttle cap (acceleration + top speed); ADAPTIVE easing off lowers it a little more
    const tcap = this.diff.throttle * (this._adapt < 0 ? 1 + this._adapt * 0.5 : 1);
    if (c.throttle > tcap && this.behavior !== 'stunt-runup') c.throttle = tcap;
    if (this.car.speed < -1 && this.state === 'drive') { c.brake = 0; c.throttle = Math.max(c.throttle, 0.6); }
    // pedal smoothing (kills throttle/brake chatter on the limit curve); releases are faster than applies
    const kb = Math.min(1, dt * (c.brake > pb ? 14 : 20)), kt = Math.min(1, dt * (c.throttle > pt ? 10 : 20));
    c.brake = pb + (c.brake - pb) * kb; if (c.brake < 0.02) c.brake = 0;
    c.throttle = pt + (c.throttle - pt) * kt; if (c.throttle < 0.02) c.throttle = 0;
  }

  _nitro(v, vt, autopilot) {
    const car = this.car, c = car.controls, P = this.personality;
    const tank = car.nitro ?? 0;
    if (tank <= 0.02 || car.airborne || this.state !== 'drive') { c.nitro = false; return; }
    if (this._nitroUntil > this.time) {
      // keep burning while it's still clear ahead
      c.nitro = this._nitroClear > v + 2 && Math.abs(c.steer) < 0.45 && c.brake === 0;
      if (!c.nitro) this._nitroUntil = 0;
      return;
    }
    c.nitro = false;
    if (v < 10 || Math.abs(c.steer) > 0.25 || c.brake > 0 || this.mode?.elapsed < 1.5) return;
    const comeback = this._rb > 0.02 || this._adapt > 0.02 ? 1 : 0;
    const nh = this._nitroHappy;
    const margin = 1.35 - 0.25 * nh - 0.1 * comeback;
    const reserve = (1 - nh) * 0.35 * (1 - comeback);
    if (this._nitroClear > v * margin + 6 && tank > reserve + 0.05 && Math.abs(this._angToTarget) < 0.2) {
      c.nitro = true; this._nitroUntil = this.time + 0.8 + nh * 1.5;
    } else if (this._ramCar && this.aggression > 0.7 && tank > 0.2 && Math.abs(this._angToTarget) < 0.25) {
      c.nitro = true; this._nitroUntil = this.time + 0.6;
    }
  }

  /** Learn per-corner speed factors: running wide/hitting walls -> slower; clean -> slightly faster. */
  _learnCorner(me, v, dt) {
    const rl = this.rl, i = me.i, k = rl.lcurv[i];
    this._overCool -= dt;
    const inCorner = Math.abs(k) > 1 / 160 && v > 8 && !this.car.airborne;
    const seg = (i / rl.segLen) | 0;
    if (inCorner) {
      if (this._cornerSeg < 0) { this._cornerSeg = seg; this._cornerMaxDev = 0; this._cornerOvershoot = false; this._cornerMaxSteer = 0; this._cornerStart = i; }
      const lineLat = rl.off[i] * this.lineScale + this.laneOff;
      const dev = -(me.lat - lineLat) * sgn(k); // + = drifted to the outside
      if (dev > this._cornerMaxDev) this._cornerMaxDev = dev;
      const as = Math.abs(this.car.controls.steer); if (as > this._cornerMaxSteer) this._cornerMaxSteer = as;
      const lim = this._limAt(i);
      const nearWall = -me.lat * sgn(k) > lim + 0.3; // beyond usable width on the outside
      if ((dev > 1.4 + (1 - this.skill) * 1.2 || nearWall || this._rolling) && v > 12 && this._overCool <= 0 && this.time - this._lastColl > 1.0 && this.time - this._lastSideBySide > 0.6 && Math.abs(this.laneOff) < 1.2 && this._passUntil < this.time && !this._ramCar) {
        this._overCool = 0.35; this._cornerOvershoot = true;
        this._adjustSegs(this._cornerStart, i, (nearWall || this._rolling) ? 0.95 : 0.97);
        this.gripScale = Math.max(0.55, this.gripScale * 0.993);
        this._lastOver = this.time;
        if (telemetry.enabled) { telemetry.event(this, 'overshoot'); if (telemetry._traceAi === this) console.log(`[ai:over] i=${i} dev=${dev.toFixed(2)} wall=${nearWall} roll=${this._rolling} up=${this._upY.toFixed(2)} v=${v.toFixed(1)} k=${k.toFixed(4)}`); }
      }
    } else if (this._cornerSeg >= 0) {
      // corner finished
      // (ADAPTIVE easing off: no upward learning, or the learner would simply drive the easing back out)
      if (!this._cornerOvershoot && this._cornerMaxDev < 0.7 && this._cornerMaxSteer < 0.92 && this.time - this._lastColl > 1.5 && this._adapt > -0.02) {
        const L = this.diff.learn; // CPU difficulty: share of the learned speed-up this driver may use
        const cap = 1 + (0.15 + 0.15 * this.aggression + this.personality.brakeRisk) * L;
        this._adjustSegs(this._cornerStart, i, 1.035, cap);
        // probe upwards quickly while nothing has gone wrong for a while, slowly otherwise
        this.gripScale = Math.min(1 + 0.5 * L, this.gripScale * (this.time - this._lastOver > 15 ? 1.015 : 1.004));
      }
      this._cornerSeg = -1;
    }
  }

  _adjustSegs(i0, i1, mul, cap = 2) {
    const rl = this.rl, n = rl.n, sl = rl.segLen, ns = rl.nSeg;
    // include the braking zone before the corner
    let s0 = ((i0 / sl) | 0) - 2, s1 = (i1 / sl) | 0;
    if (s1 < s0 + 2) s1 += ns; // wrapped
    for (let s = s0; s <= s1 && s - s0 < ns; s++) {
      const q = ((s % ns) + ns) % ns;
      this.segF[q] = clamp(this.segF[q] * mul, 0.45, cap);
    }
  }

  /** ADAPTIVE CPU level: ease off well ahead of the best human / catch up far behind the last human (difficulty.js). */
  _updateAdapt(world, autopilot) {
    if (!this.diff.adaptive || autopilot || !this.rl) { this._adapt = 0; return; }
    const mode = this.mode;
    const progress = world.raceState?.progress || mode?.progress;
    const players = mode?.ctx?.session?.state?.players;
    const tgt = raceAdapt(this.car.id, progress, players, this.rl.length, mode?.elapsed ?? this.time) * (0.6 + 0.4 * this.personality.rubber);
    // smoothed (max 0.03 per second) so it never shows as a sudden change of pace; the first sample (also right after an
    // ownership change: a fresh AIDriver on the new owner) starts at the target
    if (!this._adaptInit) { this._adaptInit = true; this._adapt = tgt; return; }
    this._adapt += clamp(tgt - this._adapt, -0.015, 0.015);
  }

  _rubberBand(world) {
    const mode = this.mode, rl = this.rl;
    const progress = world.raceState?.progress || mode?.progress;
    if (!progress || typeof progress.get !== 'function') return 0;
    const val = (x) => (typeof x === 'number' ? x : x?.total);
    const mine = val(progress.get(this.car.id));
    if (typeof mine !== 'number') return 0;
    let leader = -Infinity, second = -Infinity, bestHuman = -Infinity;
    for (const [id, pr] of progress) {
      const t = val(pr); if (typeof t !== 'number') continue;
      if (pr?.finished) continue;
      if (t > leader) { second = leader; leader = t; } else if (t > second) second = t;
      if (mode?.ais && !mode.ais.has(id) && t > bestHuman) bestHuman = t;
    }
    const L = rl.length, strength = this.personality.rubber;
    let rb = 0;
    const gap = (leader - mine) * L;
    if (gap > 25) rb = Math.min(0.07, (gap - 25) / 500 * 0.07);
    else if (mine >= leader && second > -Infinity) {
      const lead = (mine - second) * L;
      if (lead > 40) rb = -Math.min(0.04, (lead - 40) / 400 * 0.04);
    }
    if (bestHuman > -Infinity && !this.diff.adaptive) { // (ADAPTIVE: _updateAdapt handles the humans)
      const ahead = (mine - bestHuman) * L;
      if (ahead > 120) rb -= Math.min(0.04, (ahead - 120) / 400 * 0.04);
      else if (ahead < -120) rb += Math.min(0.03, (-ahead - 120) / 400 * 0.03);
    }
    return clamp(rb * strength, -0.06, 0.09);
  }

  // ------------------------------------------------------------------ traffic
  _scanTraffic(world, me, elapsed, autopilot, dtScan) {
    const cars = world.cars || this.mode?.cars;
    const rl = this.rl, car = this.car, n = rl.n, time = this.time;
    this._follow = Infinity; this._sidePush = 0;
    if (this._passUntil < time) { this._passSide = 0; this.laneTarget = 0; }
    if (this._ramCar && (this._ramUntil < time)) { this._ramCar = null; this._ramCooldown = (4 + 8 * (1 - this.aggression)) * (0.7 + this.rng.next() * 0.6); }
    this._ramCooldown -= dtScan;
    if (!cars) return;
    const stamp = car.ctx?.physics?.time ?? this._steps;
    const v = Math.max(0, car.speed);
    const look = 12 + v * 1.6;
    const near = this._near; near.length = 0;
    let block = null, blockT = Infinity, blockDS = 0, draft = null, draftDS = Infinity;
    const myPlanLat = (i) => clamp(rl.off[i] * this.lineScale + this.laneOff, -this._limAt(i), this._limAt(i));
    const ghostMe = this._ghostCar(car);
    for (const o of cars.values()) {
      if (o === car || !o || this._ghostCar(o)) continue; // respawn ghosts don't collide: no blocking, no ramming
      const e = carState(o, rl, stamp);
      const dS = rl.deltaS(me.s, e.s);
      if (dS < -15 || dS > look + 10) continue;
      if (Math.abs(e.dy) > 6 && Math.abs(me.dy - e.dy) > 4) continue; // other level (bridge)
      const dLat = e.lat - me.lat;
      if (Math.abs(dLat) > 14) continue;
      if (near.length < 12) near.push(e);
      const gapW = this.halfW + e.halfW + 0.5;
      // side by side: keep apart (unless we're the one doing the shoving)
      if (Math.abs(dS) < this.halfL + e.halfL + 0.8 && Math.abs(dLat) < gapW + 0.6) {
        this._lastSideBySide = this.time;
        if (o !== this._ramCar) this._sidePush += -sgn(dLat) * (gapW + 0.6 - Math.abs(dLat)) * (1 - 0.6 * this.aggression);
        // aggressive nudge into the wall: rival between us and the edge
        if (!autopilot && !ghostMe && !this._ramCar && this._ramCooldown <= 0 && elapsed > 10) {
          const edge = this._limAt(e.i) + 1.2 - sgn(dLat) * e.lat;
          const grudge = this._grudgeCar === o && this._grudgeUntil > time ? 3 * this.personality.grudge : 0;
          const rate = this.aggression > 0.45 ? this.aggression * this.aggression * (edge < 3 ? 0.3 : 0.08) * (1 + grudge) : 0; // rams per second alongside
          if (this.rng.next() < rate * dtScan) this._startRam(o);
        }
        continue;
      }
      if (dS <= 0) continue;
      // ahead: in our planned corridor?
      const pl = myPlanLat(e.i);
      const closing = me.vAlong - e.vAlong;
      // spun/perpendicular car ahead: wreckers T-bone it, everyone else avoids
      const crossways = Math.abs(e.hx * rl.tx[e.i] + e.hz * rl.tz[e.i]) < 0.5 && e.speed < 15;
      if (crossways && !autopilot && !ghostMe && !this._ramCar && this._ramCooldown <= 0 && dS < 30 && elapsed > 6 && this.aggression > 0.6 && this.rng.next() < this.aggression * 0.5 * dtScan) { this._startRam(o); continue; }
      // slipstream candidate: a fast car straight ahead we're not (yet) closing on
      if (dS > 6 && dS < 30 && dS < draftDS && e.speed > 15 && Math.abs(dLat) < 3 && closing > -2 && closing < 3) { draft = e; draftDS = dS; }
      if (Math.abs(e.lat - pl) < gapW) {
        const ttc = (dS - this.halfL - e.halfL) / Math.max(0.1, closing);
        if ((closing > 0.3 && ttc < 3.0) || dS < this.halfL + e.halfL + 3) {
          if (ttc < blockT) { blockT = ttc; block = e; blockDS = dS; }
        }
      }
    }
    // obstacles from the whiskers behave like parked cars
    for (const ob of this._obst) {
      if (ob.until < time) continue;
      const dS = rl.deltaS(me.s, ob.s);
      if (dS < 0 || dS > look) { if (dS < -5) ob.until = -1; continue; }
      const i = this._indexAtS(ob.s);
      if (Math.abs(ob.lat - myPlanLat(i)) < this.halfW + 1.4) {
        const ttc = dS / Math.max(0.5, me.vAlong);
        if (ttc < blockT) { blockT = ttc; block = ob; blockDS = dS; }
      }
    }
    if (this._ramCar) {
      const e = carState(this._ramCar, rl, stamp);
      const dS = rl.deltaS(me.s, e.s);
      if (dS > 14 || dS < -8 || v < 6 || this._ramCar.wrecked || ghostMe || this._ghostCar(this._ramCar)) { this._ramUntil = 0; }
      else {
        // aim through them
        const i = e.i;
        this.laneTarget = clamp(e.lat + sgn(e.lat - me.lat) * 0.8, -this._limAt(i) - 0.6, this._limAt(i) + 0.6) - rl.off[i] * this.lineScale;
        this._passUntil = time + 0.2;
        return;
      }
    }
    // seek the tow on straights (the pass logic pulls out once we start closing in)
    if (!block && draft && !autopilot && this._nitroClear > v * 1.15 + 5 && elapsed > 6) {
      const L = this._limAt(draft.i);
      this.laneTarget = clamp(draft.lat, -L, L) - rl.off[draft.i] * this.lineScale;
      this._passUntil = time + 0.3; this._drafting = true;
    } else this._drafting = false;
    if (block) {
      const isCar = block.halfW !== undefined;
      const bi = isCar ? block.i : this._indexAtS(block.s);
      const bw = isCar ? block.halfW : 1.2;
      const bv = isCar ? block.vAlong : 0;
      const need = this.halfW + bw + 0.9;
      const L = this._limAt(bi);
      const leftLat = block.lat - need, rightLat = block.lat + need;
      let leftOK = leftLat >= -L, rightOK = rightLat <= L;
      // other cars occupying the passing lanes?
      for (const e of near) {
        if (e === block) continue;
        const dS = rl.deltaS(me.s, e.s);
        if (dS < -4 || dS > blockDS + 12) continue;
        if (Math.abs(e.lat - leftLat) < this.halfW + e.halfW + 0.3) leftOK = false;
        if (Math.abs(e.lat - rightLat) < this.halfW + e.halfW + 0.3) rightOK = false;
      }
      // stuck behind something slow/parked for a while: squeeze past on the roomier side, else shove it
      if (bv < 3 && blockDS < 16) this._blockedT += dtScan; else this._blockedT = Math.max(0, this._blockedT - dtScan * 2);
      if (!leftOK && !rightOK && this._blockedT > 1.0) {
        const roomL = leftLat + L + 0.8, roomR = L + 0.8 - rightLat;
        if (roomL > 0 || roomR > 0) { if (roomL >= roomR) leftOK = true; else rightOK = true; }
      }
      let side = this._passSide;
      if ((side === -1 && !leftOK) || (side === 1 && !rightOK)) side = 0;
      if (side === 0 && (leftOK || rightOK)) {
        if (leftOK && rightOK) {
          // prefer the inside of the upcoming corner, else the closer lane
          const k = rl.lcurv[(bi + Math.round(15 / rl.ds)) % n];
          if (Math.abs(k) > 1 / 200) side = k > 0 ? 1 : -1;
          else side = Math.abs(me.lat - leftLat) < Math.abs(me.lat - rightLat) ? -1 : 1;
        } else side = leftOK ? -1 : 1;
        if (telemetry.enabled && isCar) telemetry.event(this, 'pass');
      }
      if (side !== 0) {
        this._passSide = side; this._passUntil = time + 1.2;
        const lat = side < 0 ? leftLat : rightLat;
        this.laneTarget = lat - rl.off[bi] * this.lineScale;
        // still blocked laterally right now -> ease off until the lane opens
        if (Math.abs(me.lat - lat) > need * 0.7 && blockDS < this.halfL * 2 + 4) this._follow = bv + 1;
      } else {
        // nowhere to go: follow (aggressive drivers bump-draft)
        const gap = this.halfL * 2 + 1.5 + v * 0.22 * (1 - this.aggression * 0.8);
        this._follow = bv + clamp((blockDS - gap) * 0.6, -6, 8);
        if (this._blockedT > 2.5) this._follow = Math.max(this._follow, 6); // shove the obstacle out of the way
        if (!autopilot && isCar && this.aggression > 0.75 && elapsed > 10 && this._ramCooldown <= 0 && this.rng.next() < 0.03) this._follow = bv + 4; // shove from behind
      }
    }
  }

  _startRam(o) {
    this._ramCar = o; this._ramUntil = this.time + 0.7 + this.aggression * 0.8;
    if (telemetry.enabled) telemetry.event(this, 'ram', o.name ?? '');
  }

  _indexAtS(s) {
    const rl = this.rl;
    const i = Math.floor((s / rl.length) * rl.n);
    return ((i % rl.n) + rl.n) % rl.n;
  }

  /** Whiskers: static obstacles / heavy props inside the road become "parked cars" for the pass logic. */
  _scanObstacles(me, v) {
    const car = this.car, phys = car.ctx?.physics, rl = this.rl;
    if (!phys || typeof phys.raycast !== 'function' || car.airborne) return;
    const len = clamp(10 + v * 1.3, 12, 55);
    const g = rl.grade[me.i];
    // alternate a high and a low whisker fan (low one sees knee-high junk: barrels, crates, tire stacks)
    this._whiskLow = !this._whiskLow;
    _ro.x = me.x + me.hx * (this.halfL + 0.3); _ro.y = me.y + (this._whiskLow ? 0.2 : 0.55); _ro.z = me.z + me.hz * (this.halfL + 0.3);
    const myMass = car.spec?.mass || 1400;
    for (let k = -1; k <= 1; k++) {
      const a = k * 0.16;
      const ca = Math.cos(a), sa = Math.sin(a);
      // rotate heading by a (towards right for +a): right = (-hz, hx)
      let dx = me.hx * ca + -me.hz * sa, dz = me.hz * ca + me.hx * sa;
      const dy = clamp(g, -0.4, 0.4);
      const l = Math.hypot(dx, dy, dz); _rd.x = dx / l; _rd.y = dy / l; _rd.z = dz / l;
      let hit = null;
      try { hit = phys.raycast(_ro, _rd, len, RAY_FILTER, car.body); } catch { hit = null; }
      if (!hit || hit.normal.y > 0.6) continue;
      const ud = hit.userData;
      if (ud?.kind === 'car' || ud?.kind === 'ragdoll' || ud?.kind === 'debris' || ud?.kind === 'trigger') continue;
      if (ud?.kind === 'prop') {
        // explosive barrels / propane tanks: careful drivers (pros, grandmas) steer around them; the rest of the field
        // ploughs straight through and blows itself up now and then (most race-day wrecks come from these chains)
        const boom = !!ud.ref?.type?.explosive && !ud.ref?.broken && this._avoidBoom;
        if (!boom) {
          let mass = ud.mass ?? ud.ref?.mass ?? ud.ref?.type?.mass;
          if (mass === undefined) { try { const b = hit.collider?.parent?.(); mass = b && b.isDynamic?.() ? b.mass() : Infinity; } catch { mass = Infinity; } }
          if (mass < Math.max(300, myMass * 0.35)) continue; // light destructible: plough through it
        }
      }
      rl.project(hit.point.x, hit.point.y, hit.point.z, me.i, _p2);
      if (Math.abs(_p2.lat) > rl.halfW[_p2.i] - 0.6) continue; // road edge / wall, the line handles that
      // merge with an existing obstacle nearby
      let slot = null;
      for (const ob of this._obst) if (ob.until > this.time && Math.abs(rl.deltaS(ob.s, _p2.s)) < 3 && Math.abs(ob.lat - _p2.lat) < 2) { slot = ob; break; }
      if (!slot) { slot = this._obst[this._obstIdx]; this._obstIdx = (this._obstIdx + 1) % this._obst.length; }
      slot.s = _p2.s; slot.lat = _p2.lat; slot.until = this.time + 1.0;
    }
  }

  // ------------------------------------------------------------------ recovery
  _recovery(dt, me, trackChecks = true) {
    const car = this.car, c = car.controls, rl = this.rl;
    const q = car.quaternion;
    const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    const spd = me.speed;
    this._resetCool -= dt;
    this._graceT -= dt;

    // flipped / on its side
    if (upY < 0.35 && spd < 4) this._flipT += dt; else this._flipT = Math.max(0, this._flipT - dt);
    if (this._flipT > 2.5) { this._requestReset('flipped'); return; }

    if (rl && trackChecks) {
      // far off track
      const hw = rl.halfW[me.i] + 22;
      if (me.dist2 > hw * hw || Math.abs(me.dy) > 14) this._offT += dt; else this._offT = 0;
      if (this._offT > 3 && this.behavior !== 'derby') { this._requestReset('offtrack'); return; }
      // progress watchdog
      if (this.behavior !== 'derby') {
        if (this._progS === null) this._progS = me.s;
        this._progAcc += rl.deltaS(this._progS, me.s); this._progS = me.s;
        if (this._progAcc > this._progBest + 4) { this._progBest = this._progAcc; this._progT = 0; }
        else this._progT += dt;
        if (this._progT > 8) { this._requestReset('noprogress', `v=${spd.toFixed(1)} st8=${this.state} th=${c.throttle.toFixed(2)} br=${c.brake.toFixed(2)} follow=${this._follow.toFixed(1)} blockedT=${this._blockedT.toFixed(1)} lat=${me.lat.toFixed(1)} up=${upY.toFixed(2)}`); return; }
        // wrong way
        const dot = me.hx * rl.tx[me.i] + me.hz * rl.tz[me.i];
        if (dot < -0.3 && spd > 2) this._wrongT += dt; else this._wrongT = Math.max(0, this._wrongT - dt * 2);
        if (this._wrongT > 10) { this._requestReset('wrongway'); return; }
      }
    }

    // stuck against something while trying to drive
    if (this.state === 'drive') {
      const trying = c.throttle > 0.3 && !car.airborne;
      // derby: shoving the target is the point -> only back off after a few seconds of pushing
      const pushing = this.behavior === 'derby' && this._targetDist < this.halfL * 2 + 2.5;
      if (trying && spd < 1.3 && this._graceT <= 0) this._stuckT += dt * (pushing ? 0.3 : 1); else this._stuckT = Math.max(0, this._stuckT - dt * 2);
      this._stuckWindow -= dt; if (this._stuckWindow <= 0) this._stuckCount = 0;
      if (this._stuckT > 0.8) {
        this._stuckT = 0; this._stuckCount++; this._stuckWindow = 12;
        if (this._stuckCount >= (this.behavior === 'derby' ? 7 : 4)) { this._requestReset('stuck'); return; }
        this.state = 'reverse'; this._revT = 0; this._revDur = 0.9 + this.rng.next() * 0.6;
        // reverse with opposite lock so the nose swings towards where we want to go
        const want = Math.abs(this._angToTarget || 0) > 0.05 ? sgn(this._angToTarget) : (this.rng.next() < 0.5 ? -1 : 1);
        this._revSteer = -want;
        if (telemetry.enabled) telemetry.event(this, 'stuck', `count=${this._stuckCount}`);
      }
    }
    if (this.state === 'reverse') {
      this._revT += dt;
      c.throttle = 0; c.brake = 1; c.handbrake = false; c.nitro = false; c.steer = this._revSteer;
      // blocked while reversing too: try forward with full lock instead
      if (this._revT > 0.6 && spd < 0.4 && car.speed > -0.5) { this._revSteer = -this._revSteer; this._revT = this._revDur; }
      if (this._revT >= this._revDur || car.speed < -6) { this.state = 'drive'; this._graceT = 1.2; }
    }
  }

  _airborne(dt) {
    const c = this.car.controls;
    // don't thrash in the air: centre the wheel, keep the engine on, no handbrake
    c.steer *= 0.85; c.handbrake = false; c.brake = 0;
    if (this.behavior !== 'stunt-runup') c.nitro = false;
  }

  _requestReset(reason, detail = '') {
    if (this._resetCool > 0) return;
    this._resetCool = 2.5;
    this.wantsReset = true;
    if (telemetry.enabled) { telemetry.event(this, 'reset', reason); if (detail && telemetry.verbose) console.log('[ai]   reset detail ' + detail); }
    this._clearRecovery();
  }

  _clearRecovery() {
    this.state = 'drive'; this._stuckT = 0; this._flipT = 0; this._offT = 0; this._wrongT = 0; this._graceT = 1.5;
    this._progS = null; this._progAcc = 0; this._progBest = 0; this._progT = 0; this._stuck = 0;
    this.laneOff = 0; this.laneTarget = 0; this._ramCar = null; this._hbUntil = 0; this._steerI = 0; this._sc = null;
  }

  // ------------------------------------------------------------------ shortcuts
  _initShortcuts(track) {
    this._scList = []; this._sc = null; this._scK = 0; this._scRolled = -1;
    const rl = this.rl;
    if (!rl || !Array.isArray(track?.shortcuts)) return;
    const P = this.personality, L = rl.length;
    // who cuts: pros know the alley, hotheads/wreckers/speed demons gamble; grandmas and rookies stay on the road
    const base = { Pro: 0.3, Hothead: 0.28, 'Speed Demon': 0.22, Wrecker: 0.2, Bully: 0.1, Rookie: 0.03, Grandma: 0 }[P.name];
    this._scChance = base ?? clamp(0.03 + (this.aggression - 0.5) * 0.4, 0, 0.25);
    try { if (cliArgs().aiCut) this._scChance = 1; } catch {} // test flag: everybody cuts
    for (const sc of track.shortcuts) {
      const pts = sc?.pts; if (!pts || pts.length < 8 || !Number.isFinite(sc.tA) || !Number.isFinite(sc.tB)) continue;
      const n = pts.length, cum = new Float32Array(n), R = new Float32Array(n).fill(999);
      for (let k = 1; k < n; k++) cum[k] = cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z);
      for (let k = 2; k < n - 2; k++) { // radius from 3 points 2 apart
        const a = pts[k - 2], b = pts[k], c2 = pts[k + 2];
        const abx = b.x - a.x, abz = b.z - a.z, bcx = c2.x - b.x, bcz = c2.z - b.z, acx = c2.x - a.x, acz = c2.z - a.z;
        const cross = Math.abs(abx * bcz - abz * bcx);
        if (cross > 1e-4) R[k] = Math.min(999, Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(acx, acz) / (2 * cross));
      }
      this._scList.push({ pts, n, cum, R, sA: sc.tA * L, sB: sc.tB * L, hw: (sc.width || 9) * 0.5, dirt: sc.surface === 'dirt', jump: !!sc.def?.jump });
    }
  }

  _shortcutDecide(me, v, elapsed) {
    const rl = this.rl;
    for (let i = 0; i < this._scList.length; i++) {
      const e = this._scList[i];
      const d = rl.deltaS(me.s, e.sA);
      if (d < 12 || d > 40) continue;
      const key = this._laps * 16 + i;
      if (this._scRolled === key) return;
      this._scRolled = key;
      if (elapsed < 15 || v < 8 || this._ramCar || (this.car.health ?? 1) < 0.35 || this._passUntil > this.time) return;
      // chasing/trailing makes it more tempting (rubber band > 0 = we're behind)
      const p = this._scChance * (this._rb > 0.01 ? 1.4 : 1);
      if (this.rng.next() >= p) return;
      this._sc = e; this._scK = 0; this._scT = 0;
      if (telemetry.enabled) { telemetry.event(this, 'shortcut'); if (telemetry.verbose) console.log(`[ai] ${this.car.name} takes a shortcut`); }
      return;
    }
  }

  /** Follow the shortcut centerline. Returns false (and ends the shortcut) once back on the circuit. */
  _shortcutDrive(dt, me, v) {
    const e = this._sc, pts = e.pts, n = e.n, c = this.car.controls;
    this._scT += dt;
    // closest point (monotonic search forward from the last index)
    let k = this._scK, bd = Infinity;
    for (let j = Math.max(0, k - 2); j < Math.min(n, k + 14); j++) {
      const dx = pts[j].x - me.x, dz = pts[j].z - me.z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; k = j; }
    }
    this._scK = k;
    const lost = k > 3 && bd > (e.hw + 6) * (e.hw + 6); // shoved off the alley
    if (k >= n - 4 || lost || this._scT > 25) {
      if (telemetry.verbose) console.log(`[ai] ${this.car.name} shortcut ${lost ? 'ABORTED (off path)' : this._scT > 25 ? 'ABORTED (timeout)' : 'done'} in ${this._scT.toFixed(1)}s`);
      this._sc = null; this._progS = null; this._startLat = me.lat; this.laneOff = this.laneTarget = 0;
      return false;
    }
    // pure pursuit along the polyline
    const Ld = clamp(4 + v * 0.45, 6, 24);
    let j = k; while (j < n - 1 && e.cum[j] - e.cum[k] < Ld) j++;
    this._steerTo(pts[j].x, pts[j].z, me, v, dt);
    // speed: radius look-ahead with braking distance (narrow alley: use a bit less grip than on the road)
    const aLat = this.aLat * this.gripScale * 0.8 * (e.dirt ? 0.8 : 1);
    const aBr = Math.max(2.5, this.aBrake * this.brakeFrac * (e.dirt ? 0.75 : 1));
    const horizon = v * v / (2 * aBr) + 15;
    let vt2 = 32 * 32;
    for (let a = k; a < n - 2 && e.cum[a] - e.cum[k] < horizon; a++) {
      const vc2 = e.R[a] * aLat + 2 * aBr * (e.cum[a] - e.cum[k]);
      if (vc2 < vt2) vt2 = vc2;
    }
    let vt = Math.sqrt(vt2);
    if (this._follow < vt) vt = Math.max(0, this._follow);
    this._vt = vt; this._aReq = 0;
    this._speedControl(vt, v, dt);
    c.handbrake = false; c.nitro = false;
    return true;
  }

  _onRespawn() {
    this._clearRecovery();
    this._yawPrev = null; this._lastColl = this.time;
    const e = STATE.get(this.car); if (e) e.i = -1;
    this._lapS = null;
  }

  _onImpact(e) {
    if (!e || (e.car !== this.car && e.other !== this.car)) return;
    const other = e.car === this.car ? e.other : e.car;
    this._lastColl = this.time;
    if (e.otherKind === 'static' && e.car === this.car) {
      if (telemetry.enabled) telemetry.event(this, 'wall');
      // wall hit in a corner -> brake earlier there next time
      if (this.rl && this.me && Math.abs(this.rl.lcurv[this.me.i]) > 1 / 200 && (e.relSpeed ?? 10) > 4) this._adjustSegs(this.me.i - this.rl.segLen * 2, this.me.i, 0.95);
    } else if (other && other !== this.car && other.controls && other.velocity && (e.relSpeed ?? 0) > 4) {
      // grudge only if THEY hit US: their velocity points at us more than ours points at them
      const me = this.car, dx = me.position.x - other.position.x, dz = me.position.z - other.position.z;
      const theirs = other.velocity.x * dx + other.velocity.z * dz, ours = -(me.velocity.x * dx + me.velocity.z * dz);
      if (theirs > ours) {
        this._grudgeCar = other; this._grudgeUntil = this.time + 8 + 10 * this.personality.grudge;
        this._lastAttacker = other;
      }
    }
  }

  // ------------------------------------------------------------------ derby
  /** Knocked-out (wrecked / driver ejected / mode says out) cars are no longer derby targets. */
  _isOut(o) { return o.wrecked || o.driverEjected || !!this.mode?.carState?.get?.(o.id)?.out; }
  /** Respawn ghost (Mode.isGhost): passes through cars, takes no damage -> not a target, not a threat, not an obstacle. */
  _ghostCar(o) { return !!(o && this.mode?.isGhost?.(o)); }

  _derby(dt, world, me) {
    const car = this.car, c = car.controls, rl = this.rl, P = this.personality;
    this._targetDist = Infinity;
    const cars = world.cars || this.mode?.cars;
    const time = this.time;
    const stamp = car.ctx?.physics?.time ?? this._steps;
    const v = car.speed;
    // (re)select target
    this._targetT -= dt;
    const nav = this.track?.derbyNav || null;
    // a respawn ghost itself cruises instead of hunting: driving through its target would keep it a ghost forever
    const ghostMe = this._ghostCar(car);
    if (ghostMe) { this._target = null; this._targetT = 0; }
    else if (this._targetT <= 0 || !this._target || this._isOut(this._target) || this._ghostCar(this._target)) {
      this._targetT = 0.6 + this.rng.next() * 0.6;
      let best = null, bestScore = Infinity;
      if (cars) for (const o of cars.values()) {
        if (o === car || !o || this._isOut(o) || this._ghostCar(o)) continue;
        const e = carState(o, rl, stamp);
        const dx = e.x - me.x, dz = e.z - me.z;
        const dist = Math.hypot(dx, dz);
        const ang = Math.acos(clamp((dx * me.hx + dz * me.hz) / (dist || 1), -1, 1));
        let score = dist / 25 + ang * 0.6 + (o.health ?? 1) * 1.5 * P.bullyWeak;
        if (nav) {
          if (nav.drop && nav.edgeDist(e.x, e.z) < -0.5) continue;              // already going over the edge
          if (nav.follow) {                                                       // figure 8: only what we can reach
            if (dist > 14 && !nav.reachable(me.x, me.z, e.x, e.z, 3)) continue;
            if (rl && rl.deltaS(me.s, e.s) < -12 && dist > 16) continue;          // behind us: it comes round again
          }
          if (nav.drop) score -= 1.4 * this.aggression * clamp((16 - nav.edgeDist(e.x, e.z)) / 16, 0, 1); // push it off
        }
        if (o === this._target) score -= 0.6; // stickiness
        if (o === this._lastAttacker && this._grudgeUntil > time) score -= 2.5 * P.grudge;
        score += derbyTargetBias(this, o, this.mode); // CPU difficulty: humans less / no ganging up (0 on HARD)
        if (score < bestScore) { bestScore = score; best = o; }
      }
      this._target = best;
      // aim accuracy vs this target (CPU difficulty); a miss offset that changes with every target pick for imperfect aim
      this._aim = best ? derbyAim(this, best, this.mode) : 1;
      this._aimErr = this._aim < 1 ? (this.rng.next() * 2 - 1) * (1 - this._aim) * 3 : 0;
    }
    // incoming attacker? (face it so the hit lands on our nose, not our door)
    let threat = null, threatT = Infinity;
    if (cars) for (const o of cars.values()) {
      if (o === car || !o || o.wrecked || this._ghostCar(o)) continue;
      const e = carState(o, rl, stamp);
      const dx = me.x - e.x, dz = me.z - e.z, dist = Math.hypot(dx, dz);
      if (dist > 30 || e.speed < 8) continue;
      const toward = (e.vx * dx + e.vz * dz) / (dist * e.speed);
      if (toward < 0.85) continue;
      const tti = dist / e.speed;
      if (tti < 1.6 && tti < threatT) { threatT = tti; threat = e; }
    }
    let ax, az, wantNitro = false;
    if (threat && threat !== (this._target && STATE.get(this._target)) && this.rng.next() < 0.9) {
      // where does it hit us? side hits are bad: turn into it (aggressive) or accelerate out of the way
      const dx = threat.x - me.x, dz = threat.z - me.z, d = Math.hypot(dx, dz) || 1;
      const sideDot = Math.abs((dx * me.hx + dz * me.hz) / d);
      if (sideDot < 0.6) {
        if (this.aggression > 0.5) { ax = threat.x; az = threat.z; }
        else { ax = me.x + me.hx * 20; az = me.z + me.hz * 20; wantNitro = true; }
      }
    }
    if (ax === undefined && this._target) {
      const e = carState(this._target, rl, stamp);
      const dx = e.x - me.x, dz = e.z - me.z, dist = Math.hypot(dx, dz);
      this._targetDist = dist;
      // predictive intercept
      const closing = Math.max(8, Math.max(0, v) + 4);
      const aim = this._aim ?? 1;
      const tHit = clamp(dist / closing, 0, 1.5) * (0.5 + 0.5 * this.skill) * (0.4 + 0.6 * aim);
      ax = e.x + e.vx * tHit; az = e.z + e.vz * tHit;
      if (this._aimErr) { const sp = e.speed || 1; ax += (e.vz / sp) * this._aimErr; az -= (e.vx / sp) * this._aimErr; } // lateral miss
      if (nav?.drop && dist < 30) { // aim through it, away from the middle of the deck: the hit shoves it toward the edge
        const ox = e.x - nav.center.x, oz = e.z - nav.center.z, ol = Math.hypot(ox, oz) || 1;
        ax += ox / ol * 2; az += oz / ol * 2;
      }
      const ang = Math.atan2((ax - me.x) * -me.hz + (az - me.z) * me.hx, (ax - me.x) * me.hx + (az - me.z) * me.hz);
      wantNitro = Math.abs(ang) < 0.18 && dist < 35 && dist > 6 && v > 8;
    }
    let cruise = false;
    if (ax !== undefined && nav?.follow && !nav.reachable(me.x, me.z, ax, az, 2.5)) ax = undefined; // around a bend: follow the 8
    if (ax === undefined) {
      // nobody to hit: cruise the arena loop
      cruise = true;
      if (rl) { rl.advance(me.i, me.f, nav?.follow ? clamp(8 + Math.max(0, v) * 0.6, 10, 30) : 15, _adv); ax = rl.lx[_adv.i]; az = rl.lz[_adv.i]; }
      else { ax = me.x + me.hx * 10; az = me.z + me.hz * 10; }
    }
    // keep inside the arena: pull the aim back towards the centre near the bounds
    if (nav) { nav.clampAim(ax, az, _aim, nav.drop && !cruise ? 2 : undefined); ax = _aim.x; az = _aim.z; }
    else if (rl) {
      const cxA = rl.centerX, czA = rl.centerZ, R = rl.meanRadius + rl.halfW[0];
      const dc = Math.hypot(me.x - cxA, me.z - czA);
      if (dc > R * 0.95) { const w = clamp((dc - R * 0.95) / (R * 0.2), 0, 1); ax = ax * (1 - w) + cxA * w; az = az * (1 - w) + czA * w; }
    }
    const b = this.track?.bounds;
    if (b) { ax = clamp(ax, b.min.x + 8, b.max.x - 8); az = clamp(az, b.min.z + 8, b.max.z - 8); }

    this._steerTo(ax, az, me, Math.max(0, v), dt);
    const ang = this._angToTarget;
    // big angle at low speed: reverse-turn (swing the nose round) instead of circling
    this._derbyRev -= dt;
    if (this._derbyRev > 0) { c.throttle = 0; c.brake = 1; c.steer = -sgn(ang); c.nitro = false; c.handbrake = false; return; }
    if (Math.abs(ang) > 2.2 && Math.abs(v) < 6 && this.rng.next() < 0.02) { this._derbyRev = 0.9; }
    // shoving match (nose against the target, going nowhere): back off for a run-up and come again — big hits beat
    // endless low-speed pushing, which is what the second half of a derby used to turn into
    const shoving = this._targetDist < this.halfL * 2 + 3 && Math.abs(v) < 4;
    this._shoveT = shoving ? (this._shoveT || 0) + dt : Math.max(0, (this._shoveT || 0) - dt * 2);
    if (this._shoveT > 0.8 + (1 - this.aggression) * 0.8) { this._shoveT = 0; this._derbyBack = 0.8 + this.rng.next() * 0.7; }
    this._derbyBack = (this._derbyBack || 0) - dt;
    if (this._derbyBack > 0) { c.throttle = 0; c.brake = 1; c.steer = -sgn(ang) * 0.5; c.nitro = false; c.handbrake = false; return; }
    const hairpin = Math.abs(ang) > 1.2;
    c.throttle = (hairpin ? 0.7 : 1) * this.diff.throttle; c.brake = 0; // (CPU difficulty: softer hits on EASY/NORMAL)
    c.handbrake = hairpin && v > 10 && this.aggression > 0.4;
    if (nav?.follow && rl) { // corner speeds round the 8 (a little over them when going for a hit)
      const vt = this._plan(me, Math.max(0, v), false) * (cruise ? 1 : 1.2) + (cruise ? 0 : 2);
      this._vt = vt;
      if (cruise || v > vt) this._speedControl(vt, v, dt);
      c.handbrake = false; // (no handbrake flicks in the narrow corridor: they ended in the wall)
    }
    if (nav && !nav.drop && !nav.follow && v > 14 && me.speed > 1) {
      // open lots (flat walls, no banking to bleed speed): don't arrive at the fence at 100+ km/h unless a car is in the way
      const look = v * 0.4 + v * v / 18;
      if (nav.edgeDist(me.x + me.vx / me.speed * look, me.z + me.vz / me.speed * look) < 0 && !(this._targetDist < look && Math.abs(ang) < 0.4)) {
        c.throttle = 0; c.brake = clamp((v - 12) / 10, 0.3, 1); c.handbrake = false; wantNitro = false;
      }
    }
    c.nitro = wantNitro && (car.nitro ?? 0) > 0.15 && this.rng.next() < (0.5 + 0.5 * P.nitroHappy) * this.diff.nitro;
  }

  /**
   * Drop-off arenas (Sky Deck): where would we stop if we braked now? If that point (or where we are) is near the edge,
   * brake (or drive against a backward roll) and steer for the middle. Still lets a car finish a shove when its own wheels
   * are well clear of the edge.
   */
  _edgeGuard(dt, me) {
    const nav = this.track.derbyNav, car = this.car, c = car.controls;
    const sp = me.speed, fwdMove = car.speed >= 0, hx = me.hx, hz = me.hz;
    const dx = sp > 0.6 ? me.vx / sp : hx * (fwdMove ? 1 : -1), dz = sp > 0.6 ? me.vz / sp : hz * (fwdMove ? 1 : -1);
    let stop = sp * 0.3 + sp * sp / (2 * 8) + this.halfL + 1.5;
    // ramming a car that stands between us and the edge: the hit takes about half our speed, so we stop sooner
    if (this._target && this._targetDist < 16 && Math.abs(this._angToTarget) < 0.45) stop = Math.min(stop, this._targetDist + (sp * sp * 0.25) / 16 + 1.5);
    const sx = me.x + dx * stop, sz = me.z + dz * stop;
    const dHere = nav.edgeDist(me.x, me.z), dSolid = nav.edgeDist(me.x, me.z, true); // (warning sectors count as gone / as solid)
    const dStop = nav.edgeDist(sx, sz), dStopSolid = nav.edgeDist(sx, sz, true);
    const cx = nav.center.x - me.x, cz = nav.center.z - me.z, cl = Math.hypot(cx, cz) || 1;
    const outward = -(dx * cx + dz * cz) / cl;          // > 0: moving away from the middle
    const facingIn = (hx * cx + hz * cz) / cl;           // > 0: nose toward the middle
    const margin = this.halfL + 1.2;
    const shoving = this._targetDist < this.halfL * 2 + 2 && dSolid > margin + 1 + sp * sp / 40;
    const onWarn = dHere < 0.5 && dSolid > 0.5;          // standing on a sector that is about to fall
    const danger = onWarn || dHere < margin || (dStop < 3 && outward > -0.2 && !shoving);
    if (dHere > 0.3 && me.y > -0.4) { // (diagnostics for --stats: the last state while still on the deck)
      const le = this._lastEdge || (this._lastEdge = {}); le.dHere = dHere; le.dSolid = dSolid; le.dStop = dStop; le.sp = sp; le.out = outward; le.shove = shoving; le.danger = danger; le.state = this.state; le.t = this.time; le.th = c.throttle; le.br = c.brake;
    }
    this._edgeT = danger ? 0.5 : Math.max(0, (this._edgeT || 0) - dt);
    if (this._edgeT <= 0) return;
    const ang = Math.atan2(cx * -hz + cz * hx, cx * hx + cz * hz); // nose -> middle (+ = to the right)
    const steerIn = clamp(ang * 2, -1, 1);
    if (onWarn && dStopSolid > 2) {
      // get off the falling sector fast: drive for the middle (or reverse toward it when facing away)
      if (Math.abs(ang) < 2.2) { c.throttle = 1; c.brake = 0; c.steer = steerIn; } else { c.throttle = 0; c.brake = 1; c.steer = -steerIn; }
    } else if (sp > 1.2 && outward > -0.3) {
      // heading for the edge: stop (rolling forward -> brake, rolling backward -> throttle)
      if (car.speed > 0.4) { c.throttle = 0; c.brake = 1; } else if (car.speed < -0.4) { c.brake = 0; c.throttle = 1; }
      c.steer = car.speed < -0.5 ? -steerIn : steerIn;
    } else if (facingIn > 0.1) { c.brake = 0; c.throttle = 0.8; c.steer = steerIn; }   // nose to the middle: drive back in
    else { c.throttle = 0; c.brake = 1; c.steer = -steerIn; }                          // nose to the edge: reverse away, swinging round
    c.handbrake = false; c.nitro = false;
    if (this.state === 'reverse') { this.state = 'drive'; this._graceT = 1; } // the guard owns the pedals near the edge
    this._derbyRev = 0; this._derbyBack = 0;
  }

  // ------------------------------------------------------------------ stunt run-up
  _runup(dt, me) {
    const c = this.car.controls, O = this._lineO, D = this._lineD;
    const v = Math.max(0, this.car.speed);
    const proj = (me.x - O.x) * D.x + (me.z - O.z) * D.z;
    const Ld = clamp(8 + v * 0.6, 10, 60);
    const px = O.x + D.x * (proj + Ld), pz = O.z + D.z * (proj + Ld);
    this._steerTo(px, pz, me, v, dt);
    c.throttle = 1; c.brake = 0; c.handbrake = false;
    c.nitro = !this.car.airborne && Math.abs(this._angToTarget) < 0.25 && (this.car.nitro ?? 0) > 0;
    // still need to get unstuck on a run-up
    this._recovery(dt, me, false);
  }

  dispose() {
    this.subs.dispose();
    STATE.delete(this.car);
  }
}

