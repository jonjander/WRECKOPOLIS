// Car (owned by VEHICLE) — FlatOut-style raycast vehicle: suspension, tire model, drivetrain, nitro, damage, ejection, net sync.
//
// PUBLIC CONTRACT (read by audio, fx, ui, ai, modes, camera — do not rename):
//   id, playerId, name, spec, color, isLocal, controls{throttle 0..1, brake 0..1, steer -1..1 (+1 = RIGHT), handbrake, nitro}
//   position, quaternion (interpolated visual transform), velocity (m/s, world), forward (unit, world), speed (m/s signed along forward),
//   speedKmh, rpm, maxRpm, gear (-1 reverse, 1..n), nitro (0..1 tank), nitroActive, health 0..1, engineHealth 0..1,
//   damage{front,rear,left,right} 0..1, wrecked, airborne, airTime (s), driverEjected, scraping 0..1,
//   wheels[i] (0 FL, 1 FR, 2 RL, 3 RR) {contact, slipLat (m/s lateral sliding speed), slipLong (m/s, wheel surface speed - ground speed;
//     + = wheelspin, - = braking/locking), compression 0..1, worldPos (wheel centre, world), surface, spinSpeed (rad/s, + = rolling forward),
//     steer (rad, rotation about car +Y as applied to the model: + = wheel points LEFT), load (N), slip (normalized combined slip, >1 = sliding),
//     normal (ground normal)}
//   body (Rapier RigidBody), collider (main chassis collider), model (CarModel), object (THREE root)
// EXTRA PUBLIC STATE (added by VEHICLE):
//   angularVelocity, driftAngle (rad, body slip angle; + = velocity toward the car's right = nose left of travel, tail out right: a left-hand drift), drifting (bool), shifting (bool), revLimiter (bool), exploded (bool),
//   needsRespawn (bool: flipped/stuck >2.5 s — MODES should respawn and then call reset()), ragdoll (Ragdoll|null while ejected),
//   detachedParts (Set of part names), lastAttacker (Car|null, the car that last damaged us; cleared after 6 s), tune (physics tuning),
//   airSpin {pitch, roll, yaw} (rad rotated since takeoff: + = nose down / right side down / yaw left)
// METHODS:
//   setAuthority(local), fixedUpdate(dt), postPhysics(dt), update(dt, alpha),
//   reset(pos, quat, {repair=false, keepRagdoll=false})   respawn/teleport; repair restores health, parts, dents (model.repair?.())
//   addNitro(x), applyDamage(amount, {point, dir, source}), ejectDriver(launchVelocity?) -> Ragdoll|null, restoreDriver(),
//   getNetState(), applyNetTarget(state), dispose()
// RAGDOLL LIFETIME: an ejected ragdoll is owned by the car: the car calls ragdoll.fixedUpdate(dt) in postPhysics and ragdoll.update(dt)
//   in update. Modes may read/steer car.ragdoll (and the return value of ejectDriver) but must not dispose it — call car.restoreDriver()
//   (or car.reset(), which restores the driver unless {keepRagdoll:true}).
// EVENTS EMITTED: car:impact {…, scrape?}, car:damage {…, source}, car:part, car:wrecked {car, by}, car:explode, explosion, car:nitro,
//   car:land {car, airTime, impactSpeed, pitch, roll, yaw, flips, rolls, spins, clean}, car:shift {car, gear, up}, driver:ejected.
//   LISTENS: 'explosion' (radial blast on LOCAL cars), 'prop:broken' (nitro reward).
// EXPLOSION CONVENTION: payload.force = velocity change (m/s) at the epicentre (same unit as PhysicsWorld.explode strength);
//   values > 120 are treated as an impulse in N·s for a 1500 kg car. Car explosions use force 24, radius 10.
import * as THREE from 'three';
import { RAPIER, groups, G } from '../physics/physics.js';
import { args as cliArgs } from '../core/env.js';
import { createCarModel } from '../cars/CarModel.js';
import { Ragdoll } from '../ragdoll/Ragdoll.js';
import { bus } from '../core/events.js';
import { getTuning, torqueCurve, SURFACES, MATERIAL_HARDNESS, DERBY } from './tuning.js';

export const PART_NAMES = ['bumperF', 'bumperR', 'hood', 'trunk', 'doorL', 'doorR', 'mirrorL', 'mirrorR', 'spoiler', 'wheelFL', 'wheelFR', 'wheelRL', 'wheelRR'];
const WHEEL_PART = { wheelFL: 0, wheelFR: 1, wheelRL: 2, wheelRR: 3 };
const GLASS_NAMES = { front: 'windshield', rear: 'rear', left: 'left', right: 'right' };
const PART_BIT = Object.fromEntries(PART_NAMES.map((n, i) => [n, 1 << i]));
const SHIRTS = ['#e8402a', '#2a7de8', '#f2c41a', '#21b04b', '#ff7f1e', '#b04ad8', '#18c4c4', '#ff4fa3'];

const RPM_K = 30 / Math.PI;      // rad/s -> rpm
const KAPPA_PEAK = 0.11;          // longitudinal slip ratio at peak force
const V_DEN = 2.5;                // low-speed slip denominator (m/s) — keeps forces viscous & jitter-free at rest
const WHEEL_I = 1.1;              // wheel+brake inertia (kg m^2)
const NITRO_BURN = 1 / 4.0;       // full tank lasts 4 s
const WRECK_FUSE = 1.5;           // s from wreck to explosion
const EXPLOSION_FORCE = 24, EXPLOSION_RADIUS = 10;
// FIX-HANDLING tuning knobs
const PROP_THUD = 0.22;            // speed fraction lost per (light prop mass / car mass)
const STEER_PEAK_MARGIN = 1.6;     // speed-sensitive lock: kinematic angle + this × tire slipPeak (was 1.2)
const STEER_REF_K = 3.0;           // lock halves at steerSpeedRef × this (was 2.2)
const STEER_RATE = 7.0;            // rad/s steering rack speed (was 4.5)
const CS_DEADZONE = 0.07;          // rad of slide before the countersteer assist kicks in (was 0: it fought normal grip cornering)
const FRONT_LAT = 1.1;             // front lateral grip multiplier (turn-in)
const LAT_GRIP_BOOST = 0.25;       // extra lateral grip (both axles) from ~30 km/h, full at ~100 km/h
const BLAST_MAX_LIFT = 2.0;        // m: an explosion lifts a car at most this high above the ground (owner request)
const BLAST_MAX_SHOVE = 4.5;       // m/s: max horizontal Δv from a blast
const BLAST_DAMAGE_FRACTION = 0.02; // blast damage = 2 % of the old curve (owner request)
// FIX-DERBY (all modes): reversing used to spin the leading (rear) wheels so the car could hardly turn (R ≈ 20 m), and FWD
// cars spun out (front = trailing axle). Reverse now has traction control and a speed cap.
const REV_VMAX = 26 / 3.6;          // m/s: drive torque fades out above this in reverse
const REV_SLIP = 0.12;              // max driven-wheel slip ratio in reverse
const BLAST_RAY_GROUPS = groups(G.WHEELRAY, G.STATIC);
const SWEEP_GROUPS = groups(G.CAR, G.PROP);
// wheels ride on static geometry AND on other cars (cars can climb/land on each other); our car colliders opt in to wheel rays
const WHEEL_GROUPS = groups(G.WHEELRAY, G.STATIC | G.PROP | G.CAR);
const CAR_GROUPS = groups(G.CAR, G.STATIC | G.CAR | G.PROP | G.RAGDOLL | G.TRIGGER | G.WHEELRAY);
const EJECT_RAY_GROUPS = groups(G.WHEELRAY, G.STATIC | G.CAR);
const DEFAULT_UD = { kind: 'static', material: 'concrete' };
const Z3 = Object.freeze([0, 0, 0]);

// scratch (used synchronously only)
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3(), _v7 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _worldUp = new THREE.Vector3(0, 1, 0);

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const r4 = (x) => Math.round(x * 10000) / 10000;

/** Normalized combined-slip curve: rises to 1 at s=1, then falls off to `tail`. */
function slipCurve(s, tail) {
  if (s <= 1) return s * (2 - s);
  const f = 1 - (s - 1) * 0.22;
  return f > tail ? f : tail;
}

// One contact-force handler per physics world routes events to cars (instead of 20 handlers each filtering everything).
const routers = new WeakMap();
function attachRouter(physics, car) {
  let r = routers.get(physics);
  if (!r) {
    r = { cars: new Set(), off: null };
    r.off = physics.onContactForce((e) => {
      const u1 = e.u1, u2 = e.u2;
      if (u1 && u1.kind === 'car' && u1.ref && u1.ref._onContact) u1.ref._onContact(e.c1, e.c2, u2, e.force);
      if (u2 && u2.kind === 'car' && u2.ref && u2.ref._onContact) u2.ref._onContact(e.c2, e.c1, u1, e.force);
    });
    routers.set(physics, r);
  }
  r.cars.add(car);
}
function detachRouter(physics, car) {
  const r = routers.get(physics); if (!r) return;
  r.cars.delete(car);
  if (!r.cars.size) { try { r.off?.(); } catch {} routers.delete(physics); }
}

// --stats: log the total vehicle simulation cost per fixed step every ~4 s
const VEH_LOG = !!cliArgs().vehLog;
// Continuous collision detection for the chassis (FIX-DERBY, request from FIX-NORESPAWN): full (shape-cast) CCD clamped the
// car's motion against one-way light props every step (a car shoving a cone crawled while its speed read 60-110 km/h).
// DEFAULT STAYS FULL CCD. Opt-in hybrid (--ccd=hybrid): Rapier soft CCD (predictive contacts, they respect dominance) of
// SOFT_CCD m always + full CCD while faster than CCD_FULL_KMH (switched per step, hysteresis). It removes the light-prop
// stalls (12-car downtown race, 60 s: 25 -> 0 stalls, 52 -> 0 ghosted props) and never tunnelled through static walls,
// ramps or trimesh floors (120-400 km/h), BUT (measured, FIX-DERBY.md, --dyno=tunnel):
//  - soft CCD (any distance >= 0.12 m) stops a car climbing slopes steeper than ~25° (its nose chamfer) from low speed
//    (27°: 3/5 runs fail, 32°: 5/5; <= 24°: fine), and the concave Scrapbowl bank foot grabs the nose (60 km/h wall smack
//    arrives at 52 instead of 59 km/h);
//  - soft alone tunnelled through a 1400 kg barrier at >= 200 km/h (hence full CCD above 115 km/h);
//  - no CCD at all below 115 km/h (--ccd=nosoft) lets cars ride over low heavy props untouched.
// --ccd=hybrid | <m> (hybrid with that soft distance) | nosoft (hybrid without soft CCD) | soft (soft 0.5 only, never full).
const CCD_FULL_KMH = 115;
const CCD_ARG = (() => { try { return cliArgs().ccd; } catch { return undefined; } })();
const SOFT_CCD = 0.5;
const CCD_MODE = (CCD_ARG === 'hybrid' || CCD_ARG === 'soft') ? SOFT_CCD : CCD_ARG === 'nosoft' ? 0 : (parseFloat(CCD_ARG) > 0 ? parseFloat(CCD_ARG) : -1); // -1 = full (default); >= 0: hybrid with that soft distance
const CCD_FULL_V = CCD_ARG === 'soft' ? Infinity : CCD_FULL_KMH / 3.6;
const PERF = { on: undefined, ms: 0, steps: 0, cars: 0, lastT: -1, maxStep: 0, stepMs: 0, lastLog: 0 };
function perfSample(car, ms) {
  const t = car.ctx.physics.time;
  if (t !== PERF.lastT) {
    if (PERF.lastT >= 0) { PERF.steps++; if (PERF.stepMs > PERF.maxStep) PERF.maxStep = PERF.stepMs; PERF.lastCars = PERF.cars; }
    PERF.lastT = t; PERF.stepMs = 0; PERF.cars = 0;
  }
  PERF.ms += ms; PERF.stepMs += ms; PERF.cars++;
  const now = performance.now();
  if (now - PERF.lastLog > 4000 && PERF.steps > 0) {
    console.log(`[veh] perf: ${PERF.lastCars} cars, ${(PERF.ms / PERF.steps).toFixed(3)} ms/step avg, ${PERF.maxStep.toFixed(3)} ms max`);
    PERF.lastLog = now; PERF.ms = 0; PERF.steps = 0; PERF.maxStep = 0;
  }
}

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

export class Car {
  /**
   * @param {object} o
   * @param {object} o.ctx        mode context ({scene, physics, fx, debris, ...}); optional ctx.allowEjection (default true), ctx.damageScale (default 1)
   * @param {object} o.spec       entry from CAR_SPECS
   * @param {string} o.id         unique car id (usually the owning player's id)
   * @param {string} o.playerId   session player id driving this car (AI players have ids too)
   * @param {string} o.name       display name
   * @param {string} o.color      hex paint color
   * @param {THREE.Vector3} o.position
   * @param {THREE.Quaternion} o.quaternion
   * @param {boolean} [o.isLocal=true] true = simulated authoritatively on this machine
   */
  constructor({ ctx, spec, id, playerId, name, color, position, quaternion, isLocal = true }) {
    this.ctx = ctx; this.spec = spec; this.id = id; this.playerId = playerId ?? id; this.name = name ?? id; this.color = color;
    this.isLocal = isLocal;
    if (PERF.on === undefined) { try { PERF.on = !!cliArgs().stats; } catch { PERF.on = false; } }
    const T = this.tune = getTuning(spec);
    const d = spec.dims;

    // ---- public state ----
    this.controls = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
    this.position = new THREE.Vector3().copy(position);
    this.quaternion = new THREE.Quaternion().copy(quaternion);
    this.velocity = new THREE.Vector3();
    this.angularVelocity = new THREE.Vector3();
    this.forward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quaternion);
    this.speed = 0; this.speedKmh = 0;
    this.rpm = spec.engine.idleRpm; this.maxRpm = spec.engine.redline;
    this.gear = 1;
    this.nitro = 0.5; this.nitroActive = false;
    this.health = 1; this.engineHealth = 1;
    this.damage = { front: 0, rear: 0, left: 0, right: 0 };
    this.wrecked = false; this.exploded = false;
    this.airborne = false; this.airTime = 0;
    this.driverEjected = false; this.ragdoll = null;
    this.scraping = 0;
    this.driftAngle = 0; this.drifting = false;
    this.shifting = false; this.revLimiter = false;
    this.needsRespawn = false;
    this.airSpin = { pitch: 0, roll: 0, yaw: 0 };
    this.detachedParts = new Set();
    this.lastAttacker = null;
    this.damageTakenScale = 1;   // per-car damage multiplier (modes set < 1 for the local human player in races)
    this.ghost = false;          // respawn ghost (setGhost, driven by Mode): no car-car collisions, no damage
    this.wheels = [];

    // ---- physics body: compound rounded chassis (lower body + cabin), explicit low CoM & tuned inertia ----
    const world = ctx.physics.world;
    const bd = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w })
      .setLinearDamping(0).setAngularDamping(0.05).setCcdEnabled(CCD_MODE < 0).setCanSleep(false)
      .setAdditionalMassProperties(T.mass, { x: 0, y: T.comY, z: T.comZ }, T.inertiaVec, { x: 0, y: 0, z: 0, w: 1 });
    if (CCD_MODE > 0) { try { bd.setSoftCcdPrediction(CCD_MODE); } catch { bd.setCcdEnabled(true); } }
    this.body = world.createRigidBody(bd);
    const R = d.wheelRadius;
    const rr = 0.07;
    const bodyBottom = d.rideHeight - R + 0.04;
    const roof = d.height - R;
    const lowerH = Math.max(0.3, (roof - bodyBottom) * (spec.bodyStyle === 'van' ? 0.5 : 0.55));
    const hx = d.width / 2 - rr, hz = d.length / 2 - rr, hy = lowerH / 2 - rr;
    this.halfExtents = { x: d.width / 2, y: (roof - bodyBottom) / 2, z: d.length / 2 };
    const thr = T.mass * 1.2;
    const mk = (desc) => {
      desc.setDensity(0).setFriction(0.35).setRestitution(0.12)
        .setCollisionGroups(CAR_GROUPS)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(thr);
      const c = world.createCollider(desc, this.body);
      ctx.physics.register(c, { kind: 'car', ref: this, material: 'metal' });
      return c;
    };
    // lower body: convex hull with chamfered bottom edges front & rear (approach/departure angle ~25°) so the
    // overhangs ride up ramps and curbs instead of snagging on them
    const y0 = bodyBottom + rr, y1 = bodyBottom + lowerH - rr;
    const ch = Math.min(0.24, (y1 - y0) * 0.5);
    const ohF = Math.max(0.2, d.length / 2 - d.wheelbase / 2);
    const zb = Math.min(hz - 0.1, d.wheelbase / 2 + ohF * 0.3);
    const pts = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) pts.push(sx * hx, y0, sz * zb, sx * hx, y0 + ch, sz * hz, sx * hx, y1, sz * hz);
    let lowerDesc = null;
    try { lowerDesc = RAPIER.ColliderDesc.roundConvexHull(new Float32Array(pts), rr); } catch { lowerDesc = null; }
    if (!lowerDesc) lowerDesc = RAPIER.ColliderDesc.roundCuboid(Math.max(0.1, hx), Math.max(0.08, hy), Math.max(0.2, hz), rr).setTranslation(0, bodyBottom + lowerH / 2, 0);
    this.collider = mk(lowerDesc);
    const cab = this._cabinShape(d, spec.bodyStyle);
    const cabH = roof - (bodyBottom + lowerH);
    this.cabinCollider = cabH > 0.15 ? mk(RAPIER.ColliderDesc.roundCuboid(Math.max(0.1, cab.w / 2 - rr), Math.max(0.05, cabH / 2 - rr), Math.max(0.1, cab.l / 2 - rr), rr)
      .setTranslation(0, bodyBottom + lowerH + cabH / 2, cab.z)) : null;
    this._myHandles = [this.collider.handle, this.cabinCollider ? this.cabinCollider.handle : -1];
    this._ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    // swept-body query for light props (FIX-HANDLING): a box over the whole body, 0.8 m longer to cover one step of travel.
    // Rapier's contact-force events miss many dominance contacts, so this is what reliably knocks/breaks/scores light props.
    this._sweepY = bodyBottom + this.halfExtents.y;
    this._sweepShape = new RAPIER.Cuboid(this.halfExtents.x + 0.08, this.halfExtents.y, this.halfExtents.z + 0.4);
    this._sweepPos = { x: 0, y: 0, z: 0 };
    this._sweepCb = (col) => {
      const ud = this.ctx.physics.userData.get(col.handle);
      const p = ud && ud.kind === 'prop' ? ud.ref : null;
      if (p && p.light && !p.popped && p.sys) { p.sys.carHit(p, this); this._propThud(p); }
      return true;
    };

    // ---- wheels ----
    const hw = d.track / 2, hl = d.wheelbase / 2;
    const mounts = [[hw, hl], [-hw, hl], [hw, -hl], [-hw, -hl]];
    const g = 9.81 * 1.25;
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      let share = 0;
      if (T.drive === 'RWD') share = front ? 0 : 0.5;
      else if (T.drive === 'FWD') share = front ? 0.5 : 0;
      else share = front ? T.awdFront / 2 : (1 - T.awdFront) / 2;
      const axleW = front ? T.frontWeight : 1 - T.frontWeight;
      this.wheels.push({
        contact: false, slipLat: 0, slipLong: 0, compression: 0, worldPos: new THREE.Vector3(), surface: 'asphalt', spinSpeed: 0, steer: 0,
        load: 0, slip: 0, normal: new THREE.Vector3(0, 1, 0),
        mount: new THREE.Vector3(mounts[i][0], T.suspBump, mounts[i][1]), front, driven: share > 0, share,
        side: i % 2 === 0 ? 1 : -1, staticLoad: T.mass * g * axleW / 2,
        x: 0, len: T.suspTravel, centerY: -T.sag, omega: 0, spin: 0, visY: -T.sag + T.suspBump * 0,
        hitPoint: new THREE.Vector3(), vp: new THREE.Vector3(), ud: null, groundBody: null,
      });
    }

    // ---- internal state ----
    this._pos = new THREE.Vector3().copy(position);
    this._q = new THREE.Quaternion().copy(quaternion);
    this._com = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0); this._fwd = new THREE.Vector3(0, 0, 1); this._right = new THREE.Vector3(-1, 0, 0);
    this._upNow = new THREE.Vector3(0, 1, 0);
    this._wheelState = { steer: 0, spin: 0, compression: 0, suspOffset: 0 };
    this._lights = { brake: null, reverse: null };
    this._imp = new THREE.Vector3(); this._tq = new THREE.Vector3();
    this._vPre = new THREE.Vector3(); this._impPre = new THREE.Vector3();
    this._preImpactVel = new THREE.Vector3();
    this._velHist = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    this._velHistI = 0;
    // horizontal body speed at the start of the last 4 fixed steps, local AND remote cars (derby speed rule: both sides of a
    // car-car hit compare the same pre-impact speeds)
    this._spdHist = [0, 0, 0, 0]; this._spdHistI = 0;
    this._pairK = { other: null, k: 0, t: -1 };
    this._steerAngle = 0; this._steerPull = 0; this._wobbleT = 0;
    this._wheelTorque = 0; this._driveInertia = 0; this._shiftT = 0; this._limiterT = 0; this._revHold = 0;
    this._sinceShift = 10; this._lastShiftUp = true;
    this._rpmTarget = this.rpm;
    this._flipT = 0; this._wreckT = 0;
    this._chaosT = 0; // > 0: stabilizers mostly off (after big hits / blasts)
    this._bodyTouchT = -10; // last time the chassis touched the world (tumbling vs. flying)
    this._ignoreDv = 2;
    this._landPending = false; this._airVel = new THREE.Vector3(); this._groundN = new THREE.Vector3(0, 1, 0);
    this._contacts = [0, 1, 2, 3].map(() => ({ mine: -1, other: -1, ud: null, force: 0 }));
    this._nContacts = 0;
    this._thudMass = 0;   // kg of light props smacked since the last step (Car._propThud)
    this._restH = 0.45;   // CoM height above the ground at rest (measured while all 4 wheels touch; blast lift cap)
    this._scrapeTarget = 0; this._scrapeEvtT = 0; this._impactEvtT = 0;
    this._lastAttackerT = 0;
    this._dmgInfoObj = { dv: 0, v: 0, atk: 0, mat: '' }; this._dmgInfo = null; // car:damage `info` (impacts; read it synchronously)
    this._detachedMask = 0;
    this._detachedObjs = [];
    this._lastDamageLevel = -1;
    this._errLogged = false;
    this._time = 0;
    this._remoteFlags = { de: 0, ex: 0, dm: 0 };
    this._netTarget = null;
    this._alive = true;
    this._shirt = SHIRTS[hashStr(String(id)) % SHIRTS.length];

    // ---- visuals ----
    this.model = createCarModel(spec, { color });
    this.object = this.model.root;
    this.object.position.copy(position); this.object.quaternion.copy(quaternion);
    ctx.scene.add(this.object);
    this._prevPos = new THREE.Vector3().copy(position);
    this._prevQuat = new THREE.Quaternion().copy(quaternion);
    this._curPos = new THREE.Vector3().copy(position);
    this._curQuat = new THREE.Quaternion().copy(quaternion);

    // ---- events ----
    attachRouter(ctx.physics, this);
    this._offs = [
      bus.on('explosion', (e) => { try { this._onExplosion(e); } catch (err) { console.error('[car] explosion handler', err); } }),
      // smashing stuff fills the tank (WORLD suggests e.nitro per prop; boosted so destruction is a real nitro source)
      bus.on('prop:broken', (e) => { if (e && e.car === this && this.isLocal) this.addNitro(typeof e.nitro === 'number' ? Math.min(0.15, e.nitro * 2.5) : Math.min(0.1, 0.012 + (Number(e.value) || 0) * 0.0004)); }),
    ];
    this.setAuthority(isLocal);
  }

  _cabinShape(d, style) {
    switch (style) {
      case 'van': return { w: d.width * 0.94, l: d.length * 0.86, z: -d.length * 0.04 };
      case 'pickup': return { w: d.width * 0.9, l: d.length * 0.3, z: d.length * 0.06 };
      case 'wagon': return { w: d.width * 0.86, l: d.length * 0.62, z: -d.length * 0.1 };
      case 'hatch': return { w: d.width * 0.86, l: d.length * 0.55, z: -d.length * 0.08 };
      case 'wedge': return { w: d.width * 0.78, l: d.length * 0.36, z: -d.length * 0.04 };
      case 'coupe': return { w: d.width * 0.82, l: d.length * 0.42, z: -d.length * 0.06 };
      default: return { w: d.width * 0.84, l: d.length * 0.46, z: -d.length * 0.05 };
    }
  }

  /** Switch between authoritative local simulation and network-driven proxy.
   *  A remote car is a visual body: it does not collide with props or ragdolls (the owner simulates
   *  those and WorldSync shows the result), and it does not run CCD. */
  setAuthority(isLocal) {
    this.isLocal = isLocal;
    try { this.body.setGravityScale(isLocal ? 1 : 0, true); } catch {}
    try {
      this.body.enableCcd(!!isLocal && CCD_MODE < 0);
      this.body.setSoftCcdPrediction(isLocal && CCD_MODE > 0 ? CCD_MODE : 0);
    } catch {}
    this._applyDriveCollision();
    this._ignoreDv = 2;
  }

  _applyDriveCollision() {
    const mask = this.isLocal ? CAR_GROUPS : groups(G.CAR, G.STATIC | G.CAR | G.TRIGGER | G.WHEELRAY);
    if (this.ghost && this._ghostSaved) {
      for (let i = 1; i < this._ghostSaved.length; i += 2) this._ghostSaved[i] = mask;
      return;
    }
    const b = this.body;
    try {
      for (let i = 0, n = b.numColliders(); i < n; i++) b.collider(i).setCollisionGroups(mask);
    } catch (e) { console.error('[car] collision mask', e); }
  }

  // =====================================================================================================================
  // FIXED STEP
  // =====================================================================================================================
  /** Fixed-step update BEFORE physics.step. Applies suspension/tire/engine forces for local cars. */
  fixedUpdate(dt) {
    if (!this._alive) return;
    this._prevPos.copy(this._curPos); this._prevQuat.copy(this._curQuat);
    this._time += dt;
    const t0 = PERF.on ? performance.now() : 0;
    try {
      const lv0 = this.body.linvel();
      this._spdHist[this._spdHistI] = Math.sqrt(lv0.x * lv0.x + lv0.z * lv0.z); this._spdHistI = (this._spdHistI + 1) & 3;
      if (this.isLocal) this._simulate(dt);
      else this._remoteStep(dt);
    } catch (e) {
      if (!this._errLogged) { this._errLogged = true; console.error('[car] fixedUpdate error', e && e.stack || e); }
    }
    if (PERF.on) perfSample(this, performance.now() - t0);
  }

  _readBody() {
    const b = this.body;
    const tr = b.translation(), ro = b.rotation(), lv = b.linvel(), av = b.angvel(), cm = b.worldCom();
    this._pos.set(tr.x, tr.y, tr.z);
    this._q.set(ro.x, ro.y, ro.z, ro.w);
    this.velocity.set(lv.x, lv.y, lv.z);
    this.angularVelocity.set(av.x, av.y, av.z);
    this._com.set(cm.x, cm.y, cm.z);
    this._up.set(0, 1, 0).applyQuaternion(this._q);
    this._fwd.set(0, 0, 1).applyQuaternion(this._q);
    this._right.set(-1, 0, 0).applyQuaternion(this._q);
  }

  /** Cast the 4 suspension rays; fills wheel x/len/contact/normal/hitPoint/vp. Returns number of wheels in contact. */
  _castWheels(computeLoads) {
    const T = this.tune, R = this.spec.dims.wheelRadius, travel = T.suspTravel;
    const world = this.ctx.physics.world, ud = this.ctx.physics.userData;
    const up = this._up, q = this._q, pos = this._pos, vel = this.velocity, w = this.angularVelocity, com = this._com;
    const ray = this._ray;
    ray.dir.x = -up.x; ray.dir.y = -up.y; ray.dir.z = -up.z;
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const wh = this.wheels[i];
      const mw = _v1.copy(wh.mount).applyQuaternion(q).add(pos);
      ray.origin.x = mw.x; ray.origin.y = mw.y; ray.origin.z = mw.z;
      const hit = wh.lost ? null : world.castRayAndGetNormal(ray, travel + R, true, undefined, WHEEL_GROUPS, undefined, this.body);
      if (hit) {
        const toi = hit.timeOfImpact ?? hit.toi;
        let len = toi - R; if (len < 0) len = 0;
        wh.contact = true; n++;
        wh.x = travel - len; wh.len = len;
        const hn = hit.normal;
        wh.normal.set(hn.x, hn.y, hn.z);
        if (wh.normal.dot(up) < 0.2) wh.normal.copy(up); // ray grazed a vertical face: treat as flat
        wh.ud = ud.get(hit.collider.handle) || DEFAULT_UD;
        wh.surface = wh.ud.surface || 'asphalt';
        wh.hitPoint.copy(mw).addScaledVector(up, -toi);
        _v2.subVectors(wh.hitPoint, com);
        wh.vp.crossVectors(w, _v2).add(vel);
        // standing on another car (or a dynamic body): tire velocities are relative to it, and it gets the reaction force
        wh.groundBody = null;
        if (wh.ud.kind === 'car' || wh.ud.kind === 'prop') {
          const gb = hit.collider.parent();
          if (gb && gb.isDynamic()) {
            wh.groundBody = gb;
            const glv = gb.linvel(), gav = gb.angvel(), gcm = gb.worldCom();
            _v3.set(wh.hitPoint.x - gcm.x, wh.hitPoint.y - gcm.y, wh.hitPoint.z - gcm.z);
            _v4.set(gav.x, gav.y, gav.z).cross(_v3);
            wh.vp.x -= glv.x + _v4.x; wh.vp.y -= glv.y + _v4.y; wh.vp.z -= glv.z + _v4.z;
          }
        }
        if (computeLoads) {
          const xdot = -wh.vp.dot(up);
          const k = wh.front ? T.springF : T.springR;
          const cd = (wh.front ? T.damperF : T.damperR) * (xdot > 0 ? 0.85 : 1.2);
          const sl = wh.staticLoad;
          let fd = cd * xdot;
          if (fd > 3.5 * sl) fd = 3.5 * sl; else if (fd < -2.5 * sl) fd = -2.5 * sl;
          let f = k * wh.x + fd;
          const bs = travel * 0.86;
          if (wh.x > bs) f += k * 9 * (wh.x - bs);
          if (f < 0) f = 0; else if (f > 9 * sl) f = 9 * sl;
          wh.load = f;
        }
      } else {
        wh.contact = false; wh.x = 0; wh.len = travel; wh.load = 0; wh.ud = null; wh.groundBody = null;
        wh.normal.copy(up);
      }
      wh.centerY = T.suspBump - wh.len;
      wh.compression = wh.x / travel;
      wh.worldPos.copy(mw).addScaledVector(up, -wh.len);
    }
    return n;
  }

  _simulate(dt) {
    const T = this.tune, spec = this.spec, d = spec.dims, R = d.wheelRadius;
    const b = this.body;
    this._readBody();
    const vel = this.velocity, w = this.angularVelocity, com = this._com;
    const up = this._up, fwd = this._fwd, right = this._right;
    const m = T.mass, g = -this.ctx.physics.gravityY;
    this._vPre.copy(vel);
    const speed = vel.dot(fwd), speedAbs = Math.abs(speed);
    this.speed = speed; this.speedKmh = speedAbs * 3.6;
    this.forward.copy(fwd);
    const imp = this._imp.set(0, 0, 0), tq = this._tq.set(0, 0, 0);
    // velocity history (for pre-impact velocity used by ejection)
    this._velHist[this._velHistI].copy(vel); this._velHistI = (this._velHistI + 1) % this._velHist.length;
    // light props in our path this step (box shifted 0.4 m toward the direction of travel)
    if (speedAbs > 4) {
      const s = speed >= 0 ? 0.4 : -0.4, sp = this._sweepPos, sy = this._sweepY;
      sp.x = this._pos.x + up.x * sy + fwd.x * s; sp.y = this._pos.y + up.y * sy + fwd.y * s; sp.z = this._pos.z + up.z * sy + fwd.z * s;
      try { this.ctx.physics.world.intersectionsWithShape(sp, this._q, this._sweepShape, this._sweepCb, undefined, SWEEP_GROUPS, undefined, b); } catch { /* query unsupported */ }
    }

    // ---------------- controls / gear selection ----------------
    const c = this.controls, alive = !this.wrecked;
    const thr = alive ? clamp(+c.throttle || 0, 0, 1) : 0;
    const brk = alive ? clamp(+c.brake || 0, 0, 1) : 0;
    const steerIn = alive ? clamp(+c.steer || 0, -1, 1) : 0;
    const hand = alive ? !!c.handbrake : false;
    if (alive) {
      if (this.gear > 0) {
        // (never while the handbrake is held: modes hold brake+handbrake on the grid during the countdown)
        if (brk > 0.3 && thr < 0.1 && speed < 0.8 && !hand) { this._revHold += dt; if (this._revHold > 0.22) { this.gear = -1; this._revHold = 0; this._shiftT = 0; } }
        else this._revHold = 0;
      } else if (thr > 0.1 && speed > -0.8) { this.gear = 1; this._shiftT = 0; }
    }
    let driveIn = this.gear > 0 ? thr : brk;
    let brakeIn = this.gear > 0 ? brk : thr;
    if (!alive) { driveIn = 0; brakeIn = 0.25; }
    // auto-hold at standstill (no creeping on slopes)
    if (speedAbs < 0.4 && driveIn < 0.05 && !hand) brakeIn = Math.max(brakeIn, 0.5);

    // ---------------- nitro ----------------
    const wantN = alive && !!c.nitro && this.nitro > 0.002 && this.gear > 0;
    if (wantN !== this.nitroActive) { this.nitroActive = wantN; bus.emit('car:nitro', { car: this, active: wantN }); }
    if (wantN) this.nitro = Math.max(0, this.nitro - NITRO_BURN * dt);

    // ---------------- suspension ----------------
    const nContact = this._castWheels(true);
    const grounded = nContact >= 2;
    // anti-roll bars
    for (let a = 0; a < 2; a++) {
      const L = this.wheels[a * 2], Rr = this.wheels[a * 2 + 1];
      const kar = T.antiRoll[a] * (a === 0 ? T.springF : T.springR);
      const f = (L.x - Rr.x) * kar;
      if (L.contact) L.load = Math.max(0, L.load + f);
      if (Rr.contact) Rr.load = Math.max(0, Rr.load - f);
    }

    // ---------------- drivetrain ----------------
    this._updateDrivetrain(dt, driveIn, grounded, speedAbs);

    // ---------------- steering ----------------
    const DZ = this.ctx.derby ? DERBY : null; // derby-only handling + damage (tuning.js DERBY)
    const vLatBody = vel.dot(right);
    const beta = speedAbs > 2 ? Math.atan2(vLatBody, Math.max(speedAbs, 0.5)) : 0;
    this.driftAngle = grounded && speed > 0 ? beta : 0;
    // speed-sensitive lock: kinematic angle for the grip-limited radius + about the tire's peak slip (never far past the peak)
    const vv2 = Math.max(speedAbs * speedAbs, 1);
    const latBoost = 1 + LAT_GRIP_BOOST * clamp((speedAbs - 8) / 20, 0, 1);
    const limK = Math.atan(spec.dims.wheelbase * T.grip * latBoost * g / vv2) + T.slipPeak * STEER_PEAK_MARGIN;
    // derby: extra lock at parking speeds (fades out by ~30 km/h) for tight manoeuvring in the bowl
    const maxSteer = DZ ? T.maxSteer * (1 + (DZ.maxSteerMul - 1) * clamp(1 - speedAbs / 8, 0, 1)) : T.maxSteer;
    const lim = Math.min(maxSteer, limK, maxSteer / (1 + speedAbs / (T.steerSpeedRef * STEER_REF_K)));
    let target = steerIn * Math.max(lim, 0.09);
    // countersteer assist only once the car is really sliding (inside the deadzone it just fought normal grip cornering)
    const betaEx = beta > CS_DEADZONE ? beta - CS_DEADZONE : beta < -CS_DEADZONE ? beta + CS_DEADZONE : 0;
    if (grounded && speed > 3 && this.gear > 0) target += clamp(betaEx * T.csAssist, -T.maxSteer * 0.7, T.maxSteer * 0.7);
    if (this._steerPull !== 0 && speedAbs > 2) {
      this._wobbleT += dt * (2 + speedAbs * 0.25);
      target += this._steerPull * (0.6 + 0.4 * Math.sin(this._wobbleT)) * Math.min(1, speedAbs / 15);
    }
    target = clamp(target, -maxSteer, maxSteer);
    const sRate = STEER_RATE * dt;
    this._steerAngle += clamp(target - this._steerAngle, -sRate, sRate);
    const steerAngle = this._steerAngle;

    // ---------------- tires ----------------
    const nitroOn = this.nitroActive;
    const tcs = speedAbs > 12 && this.gear > 0 && Math.abs(steerIn) < 0.35 && !hand && Math.abs(beta) < 0.15;
    const brakeForce = m * T.brakeAccel * brakeIn;
    const tqBrakeF = brakeForce * T.brakeFront * 0.5 * R, tqBrakeR = brakeForce * (1 - T.brakeFront) * 0.5 * R;
    const tqHand = hand ? m * g * 0.5 * R * 1.6 : 0;
    const gripMul = (0.8 + 0.2 * this.health);
    const mw = m * 0.25;
    let hcSum = 0;
    for (let i = 0; i < 4; i++) {
      const wh = this.wheels[i];
      const rear = !wh.front;
      if (!wh.contact) {
        // free wheel: drive torque spins it up, brakes stop it, bearings slow it
        const I = WHEEL_I + (wh.driven ? this._driveInertia * wh.share : 0);
        let om = wh.omega + (wh.driven ? this._wheelTorque * wh.share : 0) / I * dt;
        const tb = (wh.front ? tqBrakeF : tqBrakeR + tqHand);
        if (tb > 0) { const dOm = tb * dt / I; om = Math.abs(om) <= dOm ? 0 : om - Math.sign(om) * dOm; }
        om *= 1 - 0.4 * dt;
        wh.omega = clamp(om, -250, 250);
        wh.spinSpeed = wh.omega; wh.slipLat = 0; wh.slipLong = 0; wh.slip = 0;
        wh.steer = wh.front ? -steerAngle : 0;
        continue;
      }
      const n = wh.normal;
      const sa = wh.front ? steerAngle : 0;
      const cs = Math.cos(sa), sn = Math.sin(sa);
      const fw = _v3.copy(fwd).multiplyScalar(cs).addScaledVector(right, sn);
      const rw = _v4.copy(right).multiplyScalar(cs).addScaledVector(fwd, -sn);
      fw.addScaledVector(n, -fw.dot(n)).normalize();
      rw.addScaledVector(n, -rw.dot(n)).normalize();
      const vLong = wh.vp.dot(fw), vLat = wh.vp.dot(rw);
      const surf = SURFACES[wh.surface] || SURFACES.asphalt;
      const sGrip = DZ && DZ.surfaceGrip[wh.surface] !== undefined ? DZ.surfaceGrip[wh.surface] : surf.grip;
      let mu = T.grip * sGrip * (rear ? T.gripRear : 1) * gripMul;
      let Fz = Math.min(wh.load, 3 * wh.staticLoad);
      // arcade lateral grip boost that grows with speed (tighter lines at 100-150 km/h), a bit more on the front axle
      let latMul = (wh.front ? FRONT_LAT : 1) * latBoost;
      // nitro (FIX-HANDLING): the car stays planted and steerable on boost — front bites a little harder, the rear is only a
      // touch looser for fun (was: front load ×0.85 / grip ×0.9 and rear grip ×0.72 = heavy understeer, then snap)
      if (nitroOn) { if (wh.front) latMul *= 1.06; else latMul *= 0.93; }
      if (hand && rear) latMul *= DZ ? DZ.handRearLat : 0.85;
      // derby (FIX-DERBY2): planted — a bit more side grip, most of all on the rear axle (no tail-happy slides off the handbrake)
      if (DZ) latMul *= wh.front ? DZ.frontLat : DZ.rearLat;
      // power oversteer: throttle + steering at speed loosens a driven rear axle (big controllable powerslides; halved on nitro)
      if (rear && wh.driven && T.drive !== 'FWD') latMul *= 1 - T.powerSlide * (DZ ? DZ.powerSlideMul : 1) * (nitroOn ? 0.5 : 1) * driveIn * Math.abs(steerIn) * clamp((speedAbs - 6) / 14, 0, 1) * clamp(1 - Math.abs(beta) / 0.5, 0, 1);
      // lift-off oversteer on FWD: off throttle while turning lightens the rear
      if (rear && T.drive === 'FWD') latMul *= 1 - 0.15 * (1 - driveIn) * Math.abs(steerIn) * clamp((speedAbs - 10) / 15, 0, 1);
      // ---- wheel spin (implicit in the grip regime, explicit when sliding) ----
      const vd = Math.max(Math.abs(vLong), V_DEN);
      const fmax = mu * Fz;
      const Ck = 2 * fmax / KAPPA_PEAK;
      const Td = wh.driven ? this._wheelTorque * wh.share : 0;
      const I = WHEEL_I + (wh.driven ? this._driveInertia * wh.share : 0);
      const om0 = wh.omega;
      let om = (om0 + dt * (Td + R * Ck * vLong / vd) / I) / (1 + dt * R * R * Ck / (I * vd));
      const fxLin = Ck * (om * R - vLong) / vd;
      if (Math.abs(fxLin) > fmax) {
        const fs = Math.sign(fxLin) * fmax * 0.9;
        const omS = om0 + dt * (Td - R * fs) / I;
        om = (omS * R - vLong) * fs < 0 ? vLong / R : omS;
      }
      const tb = (wh.front ? tqBrakeF : tqBrakeR) + (rear ? tqHand : 0);
      if (tb > 0) {
        const dOm = tb * dt / I;
        om = Math.abs(om) <= dOm ? 0 : om - Math.sign(om) * dOm;
        if (!(hand && rear) && Math.abs(vLong) > 1.5) { // soft ABS on the foot brake
          const minOm = (vLong / R) * 0.86;
          if (vLong > 0 ? om < minOm : om > minOm) om = minOm;
        }
      }
      // straight-line traction control at speed: no smoky wheelspin cruising down a straight at 90 km/h (burnouts on launch
      // and powerslides with steering/handbrake are untouched)
      if (tcs && wh.driven && vLong > 0) {
        const maxOm = (vLong + Math.max(1.5, vLong * 0.07)) / R;
        if (om > maxOm) om = maxOm;
      }
      // reverse traction control (all modes): spinning the leading axle in reverse killed its lateral grip
      if (this.gear < 0 && wh.driven && vLong < 0.5) {
        // (front driven wheels trail in reverse: half the slip, or FWD cars pirouette)
        const minOm = (vLong - Math.max(wh.front ? 0.2 : 0.35, -vLong * REV_SLIP * (wh.front ? 0.5 : 1))) / R;
        if (om < minOm) om = minOm;
      }
      // derby (FIX-DERBY2): traction control on the driven wheels (not with the handbrake): full-throttle turns spun the rear
      // tyres past the peak, which killed their side grip — the car kept sliding for seconds after the wheel was straight
      if (DZ && wh.driven && this.gear > 0 && !hand && vLong > -0.5) {
        const vl = vLong > 0 ? vLong : 0;
        const maxOm = (vl + Math.max(DZ.tcsMin, vl * DZ.tcsSlip)) / R;
        if (om > maxOm) om = maxOm;
      }
      // derby: steering at low speed keeps front driven wheels near peak slip (FWD/AWD launch turns used to plough straight on)
      if (DZ && wh.front && wh.driven && this.gear > 0 && Math.abs(steerIn) > 0.3 && speedAbs < 15 && vLong > -0.5) {
        const maxOm = (Math.max(0, vLong) + Math.max(0.35, Math.max(0, vLong) * DZ.launchSlip)) / R;
        if (om > maxOm) om = maxOm;
      }
      om = clamp(om, -250, 250);
      wh.omega = om;
      // ---- combined slip ----
      const sx = (om * R - vLong) / vd, sy = vLat / vd;
      const nx = sx / KAPPA_PEAK, ny = sy / T.slipPeak;
      const sig = Math.sqrt(nx * nx + ny * ny);
      let fx = 0, fy = 0;
      if (sig > 1e-5) {
        // longitudinal slip falls off much less past the peak than lateral slip (spinning tyres still push)
        const lf = (nx * nx) / (sig * sig);
        const F = fmax * slipCurve(sig, T.slideTail + (1 - T.slideTail) * 0.75 * lf);
        fx = F * nx / sig; fy = -F * ny / sig * latMul;
      }
      const maxFy = Math.abs(vLat) * mw / dt;
      if (Math.abs(fy) > maxFy) fy = Math.sign(fy) * maxFy;
      if (om * vLong >= 0 && Math.abs(om * R) < Math.abs(vLong)) {
        const maxFx = Math.abs(vLong) * mw / dt;
        if (Math.abs(fx) > maxFx) fx = Math.sign(fx) * maxFx;
      }
      // rolling resistance + soft-surface drag
      const sRoll = DZ && DZ.surfaceRoll[wh.surface] !== undefined ? DZ.surfaceRoll[wh.surface] : surf.roll;
      const sDrag = DZ && DZ.surfaceDrag[wh.surface] !== undefined ? DZ.surfaceDrag[wh.surface] : surf.drag;
      let frr = (sRoll + sDrag * Math.min(1, Math.abs(vLong) / 12)) * Fz;
      const frrMax = Math.abs(vLong) * mw / dt;
      if (frr > frrMax) frr = frrMax;
      fx -= Math.sign(vLong) * frr;
      // public wheel state
      wh.slipLat = vLat; wh.slipLong = om * R - vLong; wh.spinSpeed = om; wh.slip = sig;
      wh.steer = wh.front ? -steerAngle : 0;
      // ---- apply: suspension along body up at the contact, tire force raised toward CoM (roll-centre trick) ----
      _v5.copy(up).multiplyScalar(wh.load * dt);
      _v6.subVectors(wh.hitPoint, com);
      imp.add(_v5); tq.add(_v7.crossVectors(_v6, _v5));
      const hc = -_v6.dot(up);
      hcSum += hc;
      // longitudinal force near the contact patch (real squat/dive & load transfer: RWD traction, braking front grip),
      // lateral force raised toward the CoM (weighty roll without flipping)
      _v5.copy(fw).multiplyScalar(fx * dt);
      _v6.addScaledVector(up, hc * 0.15);
      imp.add(_v5); tq.add(_v7.crossVectors(_v6, _v5));
      _v5.copy(rw).multiplyScalar(fy * dt);
      _v6.addScaledVector(up, hc * (T.tireHeight - 0.15));
      imp.add(_v5); tq.add(_v7.crossVectors(_v6, _v5));
      // Newton's third law for cars/props we're standing on
      if (wh.groundBody) {
        try {
          _v5.copy(up).multiplyScalar(-wh.load * dt).addScaledVector(fw, -fx * dt).addScaledVector(rw, -fy * dt);
          wh.groundBody.applyImpulseAtPoint(_v5, wh.hitPoint, true);
        } catch { wh.groundBody = null; }
      }
    }

    if (nContact === 4) this._restH += (hcSum / 4 - this._restH) * 0.05;
    // light props smacked last step: a small "thud" straight along the velocity (heading and line unchanged):
    // ~2 % of speed for a 110 kg lamp post on a 1.3 t car, ~0.1 % for a cone; capped at 6 % per step
    if (this._thudMass > 0) {
      const frac = Math.min(0.06, (this._thudMass / m) * PROP_THUD);
      imp.x -= vel.x * frac * m; imp.z -= vel.z * frac * m;
      this._thudMass = 0;
    }

    // ---------------- aero / nitro / downforce ----------------
    const vv = vel.length();
    const dragK = T.dragK * (nitroOn ? 1 / (T.nitroTop * T.nitroTop) : 1) * (this.wrecked ? 1.5 : 1) * (DZ ? DZ.dragMul : 1);
    imp.addScaledVector(vel, -dragK * vv * dt);
    if (nContact > 0) imp.addScaledVector(up, -T.downforce * speed * speed * dt);
    if (nitroOn) {
      const dir = _v1.copy(fwd);
      if (grounded) { _v2.set(0, 0, 0); for (const wh of this.wheels) if (wh.contact) _v2.add(wh.normal); _v2.normalize(); dir.addScaledVector(_v2, -dir.dot(_v2)).normalize(); }
      const vTopB = T.topSpeed / 3.6 * T.nitroTop;
      const sp = Math.max(0, speed) / vTopB;
      const taper = Math.max(0.15, 1 - sp * sp);
      imp.addScaledVector(dir, m * T.nitroAccel * taper * (grounded ? 1 : 0.55) * dt);
      // (FIX-HANDLING: no more nose-lift torque — it unloaded the front and made boosting understeer)
    }

    // ---------------- assists ----------------
    const I = T.inertiaVec;
    const left = _v1.copy(right).negate();
    if (grounded) {
      // yaw: base damping + extra resistance to yaw that grows an already big slide (anti spin-out for keyboard players)
      const yawRate = w.dot(up);
      const ba = Math.abs(beta);
      // (FIX-HANDLING) base damping is halved while the car is gripping (it resisted every turn-in = understeer) and comes
      // back in full as a slide develops
      const dBase = DZ ? 0.5 * DZ.yawDampMul : 0.5;
      let damp = T.yawDamp * (hand ? 0.35 : 1) * clamp(speedAbs / 8, 0, 1) * (dBase + (1 - dBase) * clamp(ba / 0.18, 0, 1));
      const spinB0 = DZ ? DZ.spinB0 : 0.3;
      if (!hand && ba > spinB0 && yawRate * beta > 0) damp += (ba - spinB0) * 14;
      tq.addScaledVector(up, -I.y * damp * yawRate * dt);
      // derby (FIX-DERBY2): slide catch — off the handbrake a slide past slideB0 is yawed back toward the direction of travel
      // (the tyres bite again instead of the car skating on), stronger the deeper it gets
      if (DZ && !hand && speedAbs > 3 && this.gear > 0 && ba > DZ.slideB0) {
        tq.addScaledVector(up, -I.y * DZ.slideCatch * Math.sign(beta) * (ba - DZ.slideB0) * clamp(speedAbs / 10, 0, 1) * dt);
      }
      // rotation assist: steering at speed adds a yaw torque so the car rotates into slides (FlatOut-style)
      // (derby: stronger and from walking pace — most derby turning happens at 20-50 km/h)
      const rv0 = DZ ? DZ.rotAssistV0 : 5, rv1 = DZ ? DZ.rotAssistV1 : 20;
      if (speedAbs > rv0 && this.gear > 0) {
        // fades out as the slide grows (and reverses into a catch when the car is already rotating past ~30°)
        const fade = hand ? 1 : clamp(1 - Math.abs(beta) / 0.45, -0.3, 1);
        const rot = T.rotAssist * (DZ ? DZ.rotAssistMul : 1) * steerIn * clamp((speedAbs - rv0) / (rv1 - rv0), 0, 1) * (hand ? 1.8 : 1) * (0.6 + 0.4 * driveIn) * fade;
        tq.addScaledVector(up, -I.y * rot * dt);
      }
      // roll & pitch rate damping (keeps curbs and landings from flicking the car)
      const rollRate = w.dot(fwd), pitchRate = w.dot(left);
      // (mostly suspended for a moment after a big hit / blast so crashes can roll the car spectacularly)
      const stab = this._chaosT > 0 ? 0.12 : 1;
      tq.addScaledVector(fwd, -I.z * 2.2 * stab * rollRate * dt);
      tq.addScaledVector(left, -I.x * 0.9 * stab * pitchRate * dt);
      // anti-flip: strong roll correction beyond ~40 degrees while wheels are on the ground
      const rollS = right.y; // >0 means right side is up (rolling left)
      if (Math.abs(rollS) > 0.62) tq.addScaledVector(fwd, -Math.sign(rollS) * I.z * 6 * stab * (Math.abs(rollS) - 0.62) * dt * 10);
    } else if (nContact === 0) {
      this._airControl(dt, thr, brk, steerIn, hand, tq, left);
    }

    // ---------------- flipped / stuck ----------------
    const upY = up.y;
    if (upY < 0.3 && speedAbs < 4 && vv < 4) {
      this._flipT += dt;
      if (upY > -0.35 && this._flipT > 0.9 && !this.wrecked) {
        // on its side: roll it back onto the wheels
        const axis = _v2.crossVectors(up, _worldUp);
        const s = axis.length();
        if (s > 1e-3) {
          axis.multiplyScalar(1 / s);
          tq.addScaledVector(axis, I.z * 9 * dt);
          imp.addScaledVector(_worldUp, m * 4 * dt);
        }
      }
      if (this._flipT > 2.5 && !this.wrecked) this.needsRespawn = true;
    } else this._flipT = Math.max(0, this._flipT - dt * 2);

    // ---------------- airtime / landing ----------------
    if (nContact === 0) {
      // tumbling along the ground on the roof/side is not air: airTime / tricks / air nitro only count free flight
      const tumbling = this._time - this._bodyTouchT < 0.12;
      if (!this.airborne || tumbling) { this.airSpin.pitch = 0; this.airSpin.roll = 0; this.airSpin.yaw = 0; }
      if (tumbling) { this.airTime = 0; this._landPending = false; }
      else this.airTime += dt;
      this.airborne = true;
      this._airVel.copy(vel);
      // accumulate rotation about the car's own axes (for trick scoring): pitch + = nose down, roll + = right side down, yaw + = left
      this.airSpin.pitch += w.dot(left) * dt; this.airSpin.roll += w.dot(fwd) * dt; this.airSpin.yaw += w.dot(up) * dt;
      if (this.airTime > 0.3) { this._landPending = true; this.addNitro(0.07 * dt); }
    } else {
      if (this._landPending && nContact >= 2) {
        this._landPending = false;
        _v2.set(0, 0, 0); for (const wh of this.wheels) if (wh.contact) _v2.add(wh.normal); _v2.normalize();
        const impactSpeed = Math.max(0, -this._airVel.dot(_v2));
        const TAU = Math.PI * 2, s = this.airSpin;
        bus.emit('car:land', {
          car: this, airTime: this.airTime, impactSpeed,
          pitch: s.pitch, roll: s.roll, yaw: s.yaw,
          flips: Math.floor((Math.abs(s.pitch) + 0.6) / TAU), rolls: Math.floor((Math.abs(s.roll) + 0.6) / TAU), spins: Math.floor((Math.abs(s.yaw) + 0.8) / TAU),
          clean: up.y > 0.8,
        });
        if (impactSpeed > 14) {
          const dmg = Math.pow((impactSpeed - 14) / 18, 1.5) * 0.22 / T.durability;
          this._damage(dmg, this._fwd.y < -0.1 ? 'front' : 'rear', null, null, null, 0, false, 'land');
        }
      }
      this.airborne = false;
      if (nContact >= 2) this.airTime = 0;
    }

    // ---------------- drift detection & nitro reward ----------------
    const ba = Math.abs(this.driftAngle);
    this.drifting = grounded && speed > 10 && ba > 0.22;
    if (this.drifting) this.addNitro(dt * 0.05 * clamp((ba - 0.22) / 0.35, 0.3, 1) * clamp(speed / 25, 0.4, 1.2));

    if (this._chaosT > 0) this._chaosT -= dt;

    // ---------------- wreck fuse ----------------
    if (this.wrecked && !this.exploded) {
      this._wreckT += dt;
      if (this._wreckT >= WRECK_FUSE) this._explode();
    }
    if (this.lastAttacker && this._time - this._lastAttackerT > 6) this.lastAttacker = null;

    // ---------------- apply ----------------
    this._impPre.copy(imp);
    b.applyImpulse(imp, true);
    b.applyTorqueImpulse(tq, true);
    // hybrid CCD (see CCD_FULL_KMH): full shape-cast CCD only while fast enough to tunnel
    if (CCD_MODE >= 0) {
      const fast = vv > (this._ccdFull ? CCD_FULL_V * 0.9 : CCD_FULL_V);
      if (fast !== !!this._ccdFull) { this._ccdFull = fast; try { b.enableCcd(fast); } catch {} }
    }
  }

  _airControl(dt, thr, brk, steerIn, hand, tq, left) {
    const T = this.tune, I = T.inertiaVec, up = this._up, fwd = this._fwd, w = this.angularVelocity;
    // throttle/brake give a gentle nose down/up (auto-level still wins, so held throttle never nose-plants);
    // with the handbrake held they become full-authority flips and the leveling backs off (stunts)
    const pitchIn = hand ? thr - brk : (thr - brk) * 0.22;
    const stunt = hand ? Math.min(1, Math.abs(thr - brk) + Math.abs(steerIn)) : 0;
    // player torques (local axes): +X(left) = nose down, -Y = yaw right, +Z = roll right
    tq.addScaledVector(left, I.x * T.airControl * pitchIn * dt);
    tq.addScaledVector(up, -I.y * T.airControl * 0.8 * steerIn * dt * (hand ? 0.3 : 1));
    if (hand) tq.addScaledVector(fwd, I.z * T.airControl * 1.6 * steerIn * dt);
    // auto-level toward the ground below (or world up)
    let tn = _worldUp;
    if (((this._time * 60) | 0) % 3 === 0 || this._groundN.lengthSq() < 0.5) {
      const ray = this._ray;
      ray.origin.x = this._com.x; ray.origin.y = this._com.y; ray.origin.z = this._com.z;
      ray.dir.x = 0; ray.dir.y = -1; ray.dir.z = 0;
      const hit = this.ctx.physics.world.castRayAndGetNormal(ray, 30, true, undefined, WHEEL_GROUPS, undefined, this.body);
      if (hit && hit.normal.y > 0.5) this._groundN.set(hit.normal.x, hit.normal.y, hit.normal.z); else this._groundN.copy(_worldUp);
    }
    tn = this._groundN;
    const axis = _v2.crossVectors(up, tn);
    const s = axis.length(), cdot = up.dot(tn);
    const angle = Math.atan2(s, cdot);
    const chaos = this._chaosT > 0 ? 0.15 : 1; // blasted / crashed into the air: let it tumble for a moment
    const gain = T.airLevel * (1 - 0.8 * stunt) * (this.wrecked ? 0.2 : 1) * chaos;
    const alpha = _v3.set(0, 0, 0);
    if (s > 1e-4) alpha.addScaledVector(axis, (angle / s) * gain);
    // damp tumbling (not yaw)
    const wn = w.dot(tn);
    const dampK = 1.3 * (1 - 0.75 * stunt) * chaos;
    alpha.addScaledVector(w, -dampK).addScaledVector(tn, wn * dampK);
    // world angular accel -> torque using local principal inertia
    const right = this._right;
    const ax = alpha.dot(left), ay = alpha.dot(up), az = alpha.dot(fwd);
    tq.addScaledVector(left, ax * I.x * dt).addScaledVector(up, ay * I.y * dt).addScaledVector(fwd, az * I.z * dt);
    void right;
  }

  _updateDrivetrain(dt, driveIn, grounded, speedAbs) {
    const T = this.tune, R = this.spec.dims.wheelRadius;
    const gear = this.gear;
    const gr = gear > 0 ? T.gears[Math.min(gear, T.nGears) - 1] : T.reverseRatio;
    const ratio = gr * T.finalDrive;
    let omAvg = 0;
    for (const wh of this.wheels) if (wh.driven) omAvg += wh.omega * wh.share;
    const rpmWheel = Math.abs(omAvg) * ratio * RPM_K;
    const rpmGround = (speedAbs / R) * ratio * RPM_K;
    // shifting
    if (this._shiftT > 0) this._shiftT -= dt;
    this._sinceShift += dt;
    if (this._shiftT <= 0 && gear > 0 && grounded && !this.wrecked) {
      if (gear < T.nGears && driveIn > 0.1 && (rpmGround > T.redline * 0.93 || (rpmWheel > T.redline * 0.995 && rpmGround > T.redline * 0.84))
        && (this._lastShiftUp || this._sinceShift > 0.9)) {
        this.gear = gear + 1; this._shiftT = 0.16; this._sinceShift = 0; this._lastShiftUp = true;
        bus.emit('car:shift', { car: this, gear: this.gear, up: true });
      } else if (gear > 1 && (!this._lastShiftUp || this._sinceShift > 1.0)) {
        const lower = T.gears[gear - 2] * T.finalDrive;
        const rpmLower = rpmGround * lower / ratio;
        const thrK = driveIn > 0.7 ? 0.5 : 0.38;
        if (rpmGround < T.redline * thrK && rpmLower < T.redline * 0.85) {
          this.gear = gear - 1; this._shiftT = 0.1; this._sinceShift = 0; this._lastShiftUp = false;
          bus.emit('car:shift', { car: this, gear: this.gear, up: false });
        }
      }
    }
    this.shifting = this._shiftT > 0;
    // engine speed: clutch slips below launch rpm
    const launchRpm = T.idleRpm + (T.redline * 0.52 - T.idleRpm) * driveIn;
    let rpm = Math.max(rpmWheel, T.idleRpm);
    if (rpmWheel < launchRpm) rpm = launchRpm;
    if (this.shifting) rpm = Math.max(T.idleRpm, rpmWheel * 0.92);
    let te = 0;
    if (this.wrecked) rpm = 0;
    else if (!this.shifting) {
      if (driveIn > 0.02) {
        if (rpm >= T.redline) this._limiterT = 0.07;
        if (this._limiterT <= 0) {
          te = T.peakTorque * torqueCurve(rpm / T.redline) * driveIn;
          te *= (0.4 + 0.6 * this.engineHealth) * (this.nitroActive ? 1.2 : 1);
          if (this.ctx.derby && gear > 0) te *= DERBY.torqueMul; // (FIX-DERBY2: punchier in the arena)
          if (gear < 0 && speedAbs > REV_VMAX * 0.8) te *= clamp((REV_VMAX - speedAbs) / (REV_VMAX * 0.2), 0, 1); // reverse speed cap
        }
      }
    }
    this.revLimiter = this._limiterT > 0;
    if (this._limiterT > 0) this._limiterT -= dt;
    const sgn = gear > 0 ? 1 : -1;
    let wheelT = te * ratio * T.efficiency * sgn;
    // engine braking (throttle off, in gear)
    if (!this.wrecked && !this.shifting && driveIn <= 0.02 && rpmWheel > T.idleRpm * 1.25) {
      const eb = T.peakTorque * 0.22 * Math.min(1, (rpmWheel - T.idleRpm) / (T.redline - T.idleRpm)) * ratio * T.efficiency;
      wheelT -= Math.sign(omAvg) * eb;
    }
    this._wheelTorque = wheelT;
    this._driveInertia = this.wrecked || this.shifting ? 0 : T.engineInertia * ratio * ratio;
    this._rpmTarget = rpm;
    this.rpm += (rpm - this.rpm) * Math.min(1, dt * 16);
  }

  // =====================================================================================================================
  // POST PHYSICS — contacts, damage, scraping
  // =====================================================================================================================
  /** Called by the router during physics.step for every contact-force event on one of our colliders. */
  _onContact(myHandle, otherHandle, otherUd, force) {
    // light props (dominance -1, see world/props.js LIGHT_PROP_MAX) and loose debris can't push the car: they are not
    // impacts/scrapes at all — light props just give a small along-velocity thud (once per prop)
    if (otherUd && (otherUd.kind === 'debris' || (otherUd.kind === 'prop' && otherUd.ref && otherUd.ref.light))) {
      if (otherUd.kind === 'prop') this._propThud(otherUd.ref);
      return;
    }
    const cs = this._contacts;
    for (let i = 0; i < this._nContacts; i++) {
      if (cs[i].other === otherHandle) { if (force > cs[i].force) { cs[i].force = force; cs[i].mine = myHandle; } return; }
    }
    if (this._nContacts < cs.length) {
      const r = cs[this._nContacts++];
      r.mine = myHandle; r.other = otherHandle; r.ud = otherUd || DEFAULT_UD; r.force = force;
    } else {
      let k = 0; for (let i = 1; i < cs.length; i++) if (cs[i].force < cs[k].force) k = i;
      if (force > cs[k].force) { const r = cs[k]; r.mine = myHandle; r.other = otherHandle; r.ud = otherUd || DEFAULT_UD; r.force = force; }
    }
  }

  /** A light prop was smacked: queue a small speed loss along the velocity (no deflection, no yaw). Once per prop per car. */
  _propThud(p) {
    if (!this.isLocal || p._thudBy === this) return;
    p._thudBy = this;
    const pm = p.type && p.type.mass;
    if (pm > 0) this._thudMass += pm;
  }

  /** After physics.step: capture transform for interpolation, resolve impacts. */
  postPhysics(dt) {
    if (!this._alive) return;
    try {
      const b = this.body;
      const t = b.translation(), r = b.rotation(), lv = b.linvel();
      if (!Number.isFinite(t.x + t.y + t.z + r.x + r.y + r.z + r.w + lv.x + lv.y + lv.z)) {
        // NaN watchdog (should never happen): put the car back where it last was, at rest
        console.error('[car] non-finite body state, recovering', this.id);
        this.reset(this._prevPos, this._prevQuat);
        this._nContacts = 0;
        return;
      }
      this._curPos.set(t.x, t.y, t.z); this._curQuat.set(r.x, r.y, r.z, r.w);
      this.forward.set(0, 0, 1).applyQuaternion(this._curQuat);
      this._upNow.set(0, 1, 0).applyQuaternion(this._curQuat);
      const vPost = _v1.set(lv.x, lv.y, lv.z);
      if (this.isLocal) { this._resolveContacts(dt, vPost); this._pollPendingDetach(); }
      else this._resolveRemoteContacts(dt, vPost);
      this.velocity.set(lv.x, lv.y, lv.z);
      this.speed = this.velocity.dot(this.forward); this.speedKmh = Math.abs(this.speed) * 3.6;
      this._nContacts = 0;
      if (this.ragdoll) { try { this.ragdoll.fixedUpdate(dt); } catch (e) { console.error('[car] ragdoll fixedUpdate', e); } }
    } catch (e) {
      if (!this._errLogged) { this._errLogged = true; console.error('[car] postPhysics error', e && e.stack || e); }
      this._nContacts = 0;
    }
  }

  _pickContact() {
    const cs = this._contacts;
    let best = null;
    for (let i = 0; i < this._nContacts; i++) {
      const c = cs[i];
      if (c.ud && (c.ud.kind === 'ragdoll' && c.ud.ref === this.ragdoll)) continue;
      if (!best || c.force > best.force) best = c;
    }
    return best;
  }

  _otherMass(c) {
    const ud = c.ud;
    if (ud.kind === 'car' && ud.ref && ud.ref.spec) return ud.ref.spec.mass;
    if (ud.kind === 'static') return Infinity;
    try {
      const col = this.ctx.physics.world.getCollider(c.other);
      const pb = col && col.parent();
      if (!pb || !pb.isDynamic()) return Infinity;
      return pb.mass();
    } catch { return Infinity; }
  }

  _resolveContacts(dt, vPost) {
    const T = this.tune, m = T.mass;
    // scraping decays unless refreshed
    let scrapeTarget = 0;
    if (this._nContacts > 0) {
      for (let i = 0; i < this._nContacts; i++) { const k = this._contacts[i].ud?.kind; if (k === 'static' || k === 'car' || k === 'prop') { this._bodyTouchT = this._time; break; } }
      if (this._ignoreDv > 0) { this._ignoreDv--; }
      else {
        const c = this._pickContact();
        if (c) {
          // collision velocity change = measured change - what our own forces + gravity did
          const dv = _v2.copy(vPost).sub(this._vPre).addScaledVector(this._impPre, -1 / m);
          dv.y -= this.ctx.physics.gravityY * dt;
          const dvMag = dv.length();
          const ud = c.ud, kind = ud.kind || 'static';
          const otherCar = kind === 'car' ? ud.ref : null;
          const tang = vPost.length();
          if (dvMag > 1.6) this._impact(c, dv, dvMag, otherCar, dt);
          else if (tang > 4 && kind !== 'ragdoll' && kind !== 'debris') scrapeTarget = clamp((tang - 3) / 22, 0.15, 1);
          if (scrapeTarget > 0) this._scrape(c, dt, scrapeTarget, tang);
        }
      }
    } else if (this._ignoreDv > 0) this._ignoreDv--;
    const k = scrapeTarget > this.scraping ? 20 : 5;
    this.scraping += (scrapeTarget - this.scraping) * Math.min(1, dt * k);
    if (this.scraping < 0.01) this.scraping = 0;
  }

  _contactPointLocal(c, dvDirLocal, outWorld) {
    // world contact point -> car local; fallback: the side of the body facing the impact
    let cp = null;
    try { cp = this.ctx.physics.contactPoint(c.mine, c.other); } catch {}
    const lp = _v6;
    if (cp && cp.point) {
      outWorld.set(cp.point.x, cp.point.y, cp.point.z);
      _q2.copy(this._curQuat).invert();
      lp.copy(outWorld).sub(this._curPos).applyQuaternion(_q2);
    } else {
      const he = this.halfExtents;
      lp.copy(dvDirLocal).multiplyScalar(-1);
      lp.set(lp.x * he.x, 0.2, lp.z * he.z);
      outWorld.copy(lp).applyQuaternion(this._curQuat).add(this._curPos);
    }
    return lp;
  }

  _impact(c, dv, dvMag, otherCar, dt) {
    const T = this.tune, m = T.mass;
    const ud = c.ud, kind = ud.kind || 'static';
    const dvDir = _v3.copy(dv).multiplyScalar(1 / dvMag);
    _q1.copy(this._curQuat).invert();
    const dvLocal = _v4.copy(dvDir).applyQuaternion(_q1);
    const pointW = _v5;
    const lp = this._contactPointLocal(c, dvLocal, pointW);
    // zone: from the push direction (robust), falling back to the contact point for glancing hits
    let zone;
    if (Math.abs(dvLocal.z) >= Math.abs(dvLocal.x)) zone = dvLocal.z < 0 ? 'front' : 'rear';
    else zone = dvLocal.x < 0 ? 'left' : 'right';
    if (dvMag < 4) {
      const ax = Math.abs(lp.x) / (this.halfExtents.x || 1), az = Math.abs(lp.z) / (this.halfExtents.z || 1);
      zone = az >= ax * 0.85 ? (lp.z > 0 ? 'front' : 'rear') : (lp.x > 0 ? 'left' : 'right');
    }
    const material = otherCar ? 'metal' : (ud.material || 'concrete');
    const mOther = this._otherMass(c);
    if (VEH_LOG && kind === 'prop' && this.isLocal) console.log(`[veh] prop ${this.name} ${ud.ref?.kind ?? '?'} m=${Number.isFinite(mOther) ? mOther.toFixed(0) : 'inf'} dv=${dvMag.toFixed(1)} vPre=${this._vPre.length().toFixed(1)}`);
    // relative closing speed (approx.): our Δv scaled by the mass ratio
    const relSpeed = Number.isFinite(mOther) ? dvMag * (m + mOther) / mOther / 1.15 : dvMag / 1.15;
    const impulse = dvMag * m;
    // event (throttled for tiny repeated bumps)
    if (dvMag > 4 || this._time - this._impactEvtT > 0.12) {
      this._impactEvtT = this._time;
      bus.emit('car:impact', {
        car: this, other: ud.ref ?? null, otherKind: kind === 'debris' ? 'prop' : kind,
        point: new THREE.Vector3().copy(pointW), normal: new THREE.Vector3().copy(dvDir),
        impulse, relSpeed, material,
      });
    }
    // damage: our own Δv (captures the mass ratio: a van hitting a hatch hurts the hatch more) × hardness of what we hit
    // collider userData.hardness (or prop.hardness) overrides; breakable props (lamp posts, signs) default to moderate
    const hOverride = ud.hardness ?? ud.ref?.hardness;
    let hard = otherCar ? 0.85 : (typeof hOverride === 'number' ? hOverride : (MATERIAL_HARDNESS[material] ?? 0.8));
    if (kind === 'prop' && typeof hOverride !== 'number') hard = Math.min(hard, 0.6);
    if (kind === 'ragdoll') hard = 0.03; else if (kind === 'debris') hard = Math.min(hard, 0.15);
    // hits from below (ramp transitions, bottoming out on landings, curbs) are mostly forgiven — sparks, not damage
    const upness = dvDir.x * this._upNow.x + dvDir.y * this._upNow.y + dvDir.z * this._upNow.z;
    const fromBelow = !otherCar && upness > 0.6;
    // pre-impact velocity: biggest sample in the short history (before the solver stopped us)
    const pre = this._preImpactVel.copy(this._vPre);
    for (const h of this._velHist) if (h.lengthSq() > pre.lengthSq()) pre.copy(h);
    // derby (FIX-DERBY): car-car hits hurt more, with the owner's speed rule (faster car takes less, slower/parked car more)
    // and reinforced noses; wall hits are rated by the approach speed into the wall (the solver's per-step Δv undercounts
    // a car smacking the arena wall while pitched up on the bank)
    const DZ = this.ctx.derby ? DERBY : null;
    let sev = dvMag, dead = fromBelow ? 8 : 3, mul = 1, spdK = 0;
    if (DZ && !fromBelow) {
      if (otherCar) {
        dead = DZ.carDeadZone;
        spdK = this._speedK(otherCar);
        mul = DZ.carDmgMul * (spdK >= 0 ? 1 - DZ.fastTakes * spdK : 1 + DZ.slowTakes * -spdK) * (DZ.zoneMul[zone] ?? 1);
      } else if (kind === 'static' || ud.ref?.barrier) {
        // only for wall-like pushes (not the nose touching a ramp foot or the bank): full below upness 0.25, none above 0.45
        const wallish = clamp((0.45 - upness) / 0.2, 0, 1);
        if (wallish > 0) {
          const approach = -(pre.x * dvDir.x + pre.y * dvDir.y + pre.z * dvDir.z);
          if (approach > sev) sev += (Math.min(approach, dvMag * DZ.wallApproachCap) - sev) * wallish;
          mul = 1 + (DZ.wallDmgMul - 1) * wallish;
        }
      }
    }
    // curve: ~6% at a 10 m/s smack, ~20% at 20 m/s, ~60% for a 150 km/h head-on into concrete (mid durability)
    const e = Math.max(0, sev - dead) / 30;
    const scale = this.ctx.damageScale ?? 1;
    let dmg = hard * Math.pow(e, 1.4) * 0.5 / T.durability * scale * (fromBelow ? 0.35 : 1) * mul;
    if (DZ && mul !== 1 && dmg > DZ.hitCap) dmg = DZ.hitCap;
    if (otherCar) {
      this.lastAttacker = otherCar; this._lastAttackerT = this._time;
      // nitro reward for damage dealt (estimated from the other car's Δv)
      const dvO = dvMag * m / otherCar.spec.mass;
      const dmgO = 0.85 * Math.pow(Math.max(0, dvO - 3) / 30, 1.4) * 0.5 / (otherCar.tune?.durability || 1);
      if (dmgO > 0.002) this.addNitro(Math.min(0.25, dmgO * 1.1 + 0.02));
    }
    if (dvMag > 12 && !fromBelow) this._chaosT = Math.max(this._chaosT, Math.min(1.4, (dvMag - 12) / 10 + 0.5));
    // arcade crash exaggeration: car-on-car (and prop) hits spin the car about the contact point and pop it up a little,
    // so T-bones and PIT taps send cars twirling like in the 90s classics
    if (!fromBelow && (otherCar || kind === 'prop') && dvMag > 5) this._crashKick(pointW, dv, dvMag);
    if (dmg > 0.004) {
      const inf = this._dmgInfoObj; inf.dv = dvMag; inf.v = pre.length(); inf.atk = 0; inf.mat = material; inf.up = upness; inf.fb = fromBelow;
      inf.pk = kind === 'prop' ? (ud.ref?.kind || '') : ''; inf.sev = sev; inf.mul = mul; inf.k = spdK; inf.s = this._preSpeed(); inf.so = otherCar ? otherCar._preSpeed?.() ?? 0 : 0;
      this._dmgInfo = inf;
      this._damage(dmg, zone, lp, dvLocal, otherCar, Math.min(1.5, dvMag / 18), false, kind);
      // signature move: brutal frontal stop -> driver through the windshield
      const fwdPre = pre.dot(this.forward);
      if (Car.debug && dmg > 0.03) console.log(`[veh] hit ${this.name} dv=${dvMag.toFixed(1)} zone=${zone} fwdPre=${fwdPre.toFixed(1)} dmg=${dmg.toFixed(3)} kind=${kind}`);
      if (!this.driverEjected && this.ctx.allowEjection !== false && zone === 'front' && dvMag > 17 * (this.ctx.ejectDvScale ?? 1) * (this.damageTakenScale < 1 ? 1.3 : 1) && fwdPre > 19.4) this.ejectDriver();
    } else if (dvMag > 2.5) {
      this._dent(lp, dvLocal, Math.min(0.3, dvMag / 30));
    }
  }

  /** Highest horizontal body speed at the start of the last 4 fixed steps (pre-impact speed; local and remote cars). */
  _preSpeed() { const h = this._spdHist; return Math.max(h[0], h[1], h[2], h[3]); }

  /**
   * Derby speed rule: k in -1..1, + = we were faster than `other` before the impact (k = Δspeed / DERBY.speedDiffFull).
   * Antisymmetric by construction: if the other car already rated this collision (same or previous step) we take -its k,
   * so both sides of one hit always agree even when they register it one step apart.
   */
  _speedK(other) {
    const now = this.ctx.physics.time ?? this._time;
    const pk = other._pairK;
    let k;
    if (pk && pk.other === this && now - pk.t < 0.04) k = -pk.k;
    else k = clamp((this._preSpeed() - (other._preSpeed ? other._preSpeed() : other.velocity.length())) / DERBY.speedDiffFull, -1, 1);
    const mk = this._pairK; mk.other = other; mk.k = k; mk.t = now;
    return k;
  }

  _crashKick(pointW, dv, dvMag) {
    try {
      const b = this.body, T = this.tune, I = T.inertiaVec, m = T.mass;
      const cm = b.worldCom();
      const rx = pointW.x - cm.x, rz = pointW.z - cm.z;
      const k = Math.min(dvMag, 25);
      // yaw impulse from the horizontal lever arm (r × Δv) = +45 % of the natural spin, capped to ~2.5 rad/s extra
      const tauY = (rz * dv.x - rx * dv.z) * m * 0.45;
      const maxTau = I.y * 2.5;
      b.applyTorqueImpulse({ x: 0, y: clamp(tauY, -maxTau, maxTau), z: 0 }, true);
      b.applyImpulse({ x: 0, y: m * k * 0.09, z: 0 }, true);
      this._ignoreDv = Math.max(this._ignoreDv, 1);
    } catch {}
  }

  _scrape(c, dt, target, tang) {
    const T = this.tune;
    const ud = c.ud;
    const material = ud.kind === 'car' ? 'metal' : (ud.material || 'concrete');
    const DZ = this.ctx.derby ? DERBY : null;
    const hOv = DZ ? (ud.hardness ?? ud.ref?.hardness) : undefined; // derby: arena tire barriers carry their own hardness
    const hard = ud.kind === 'car' ? 0.6 : (typeof hOv === 'number' ? hOv : (MATERIAL_HARDNESS[material] ?? 0.8));
    if (hard < 0.3) return; // brushing plastic cones/foliage doesn't scrape
    // derby: grinding along the wall (or another car) wears the car down noticeably
    const sMul = DZ ? (ud.kind === 'car' ? 1 + (DZ.scrapeMul - 1) / 3 : DZ.scrapeMul) : 1;
    // which side is scraping
    const dvLocal = _v4.set(0, 0, 0);
    if (this._time - this._scrapeEvtT > 0.11 || this.scraping > 0.3) {
      // continuous light damage on the side touching
      const pointW = _v5;
      const lp = this._contactPointLocal(c, dvLocal, pointW);
      const ax = Math.abs(lp.x) / (this.halfExtents.x || 1), az = Math.abs(lp.z) / (this.halfExtents.z || 1);
      const zone = az >= ax ? (lp.z > 0 ? 'front' : 'rear') : (lp.x > 0 ? 'left' : 'right');
      const dmg = target * 0.014 * hard * sMul * (this.ctx.damageScale ?? 1) / T.durability * clamp(this._time - this._scrapeEvtT, dt, 0.2);
      if (this._time - this._scrapeEvtT > 0.11) {
        this._scrapeEvtT = this._time;
        const nrm = new THREE.Vector3().copy(pointW).sub(this._curPos); nrm.y = 0;
        if (nrm.lengthSq() > 1e-6) nrm.normalize().negate(); else nrm.set(0, 1, 0);
        bus.emit('car:impact', {
          car: this, other: ud.ref ?? null, otherKind: ud.kind === 'debris' ? 'prop' : (ud.kind || 'static'),
          point: new THREE.Vector3().copy(pointW), normal: nrm, impulse: tang * 20, relSpeed: tang * 0.15, material, scrape: true,
        });
        if (dmg > 0) this._damage(dmg, zone, null, null, ud.kind === 'car' ? ud.ref : null, 0, true, 'scrape');
      }
    }
  }

  _resolveRemoteContacts(dt, vPost) {
    // remote cars: no damage (their owner computes it) — only cosmetic impact events for collisions not involving our local cars
    if (!this._nContacts) { this.scraping *= 0.9; return; }
    const c = this._pickContact();
    if (!c) return;
    if (c.ud.kind === 'car' && c.ud.ref && c.ud.ref.isLocal) return; // the local car reports it
    const dv = _v2.copy(vPost).sub(this._vPre);
    const dvMag = dv.length();
    if (dvMag > 4 && this._time - this._impactEvtT > 0.2) {
      this._impactEvtT = this._time;
      const dvDir = _v3.copy(dv).multiplyScalar(1 / dvMag);
      _q1.copy(this._curQuat).invert();
      const dvLocal = _v4.copy(dvDir).applyQuaternion(_q1);
      const pointW = _v5;
      this._contactPointLocal(c, dvLocal, pointW);
      bus.emit('car:impact', {
        car: this, other: c.ud.ref ?? null, otherKind: c.ud.kind || 'static', point: new THREE.Vector3().copy(pointW),
        normal: new THREE.Vector3().copy(dvDir), impulse: dvMag * this.tune.mass, relSpeed: dvMag, material: c.ud.material || 'metal', remote: true,
      });
    }
  }

  // =====================================================================================================================
  // DAMAGE
  // =====================================================================================================================
  /** Internal damage application. lp/dirLocal: car-local contact point & push direction (for dents). */
  _damage(amount, zone, lp, dirLocal, source, dentStrength = 0, silent = false, kind = 'other') {
    const info = this._dmgInfo; this._dmgInfo = null; // (set by _impact just before this call)
    if (!(amount > 0) || !this.isLocal || this.ghost) return; // respawn ghosts take no damage
    amount *= this.damageTakenScale; // modes protect the local human player a little (race: ordinary contact never wrecks you)
    if (this.wrecked) {
      if (lp && dirLocal && dentStrength > 0) { this._dent(lp, dirLocal, dentStrength); }
      return;
    }
    const T = this.tune;
    this.health = Math.max(0, this.health - amount);
    const z = this.damage;
    z[zone] = Math.min(1, (z[zone] || 0) + amount * 2.4);
    if (source && source !== this) { this.lastAttacker = source; this._lastAttackerT = this._time; }
    // engine health follows the engine bay zone and overall health
    const ez = z[T.engineZone] || 0;
    this.engineHealth = clamp(1 - ez * 0.65 - (1 - this.health) * 0.35, 0.05, 1);
    // bent front suspension -> steering pull & wobble
    if (z.front > 0.35) {
      if (this._steerPull === 0) this._pullSign = (hashStr(this.id + ':' + Math.floor(this._time)) & 1) ? 1 : -1;
      this._steerPull = (this._pullSign || 1) * Math.min(0.09, (z.front - 0.35) * 0.18);
    }
    if (lp && dirLocal && dentStrength > 0) this._dent(lp, dirLocal, dentStrength);
    if (!silent || amount > 0.01) bus.emit('car:damage', { car: this, amount, zone, health: this.health, source: source || null, kind, info });
    this._checkParts(zone, amount);
    if (this.health <= 0) this._wreck();
  }

  _checkParts(zone, amount) {
    const z = this.damage;
    const big = amount > 0.12;
    if (zone === 'front') {
      if (z.front > 0.26 || big) this._detachPart('bumperF');
      if (z.front > 0.38) this._shatter('front');
      if (z.front > 0.55) this._detachPart('hood');
    } else if (zone === 'rear') {
      if (z.rear > 0.26 || big) this._detachPart('bumperR');
      if (z.rear > 0.4) { this._detachPart('spoiler'); this._shatter('rear'); }
      if (z.rear > 0.55) this._detachPart('trunk');
    } else if (zone === 'left') {
      if (z.left > 0.15 || big) this._detachPart('mirrorL');
      if (z.left > 0.4) this._shatter('left');
      if (z.left > 0.6) this._detachPart('doorL');
    } else if (zone === 'right') {
      if (z.right > 0.15 || big) this._detachPart('mirrorR');
      if (z.right > 0.4) this._shatter('right');
      if (z.right > 0.6) this._detachPart('doorR');
    }
  }

  /** Dent the model; glass panes the model reports as shattered by the hit get glass FX. */
  _dent(lp, dirLocal, strength) {
    let panes = null;
    try { panes = this.model.applyDeformation?.(lp, dirLocal, strength); } catch (e) { console.error('[car] applyDeformation', e); }
    if (Array.isArray(panes) && panes.length) this._glassFx(panes);
  }

  _glassFx(points) {
    const fx = this.ctx.fx;
    if (!fx || !fx.glass) return;
    try { for (let i = 0; i < points.length && i < 4; i++) { const p = points[i]; fx.glass(new THREE.Vector3(p.x, p.y, p.z), new THREE.Vector3().copy(this.velocity)); } } catch {}
  }

  /** which: 'front'|'rear'|'left'|'right' (model names the front pane 'windshield'). */
  _shatter(which) {
    const key = 'glass:' + which;
    if (this.detachedParts.has(key)) return;
    this.detachedParts.add(key);
    let panes = null;
    try { panes = this.model.shatterGlass?.(GLASS_NAMES[which] || which); } catch (e) { console.error(e); }
    if (Array.isArray(panes)) { if (panes.length) this._glassFx(panes); return; }
    // model without pane positions: one burst at the windshield
    try {
      const p = _v7.copy(this.model.windshieldOffset || _v7.set(0, 0.6, 0)).applyQuaternion(this._curQuat).add(this._curPos);
      this._glassFx([p]);
    } catch {}
  }

  /** Poll parts the model decided should fall off (CarModel.takePendingDetach). Wheels only come off wrecked cars. */
  _pollPendingDetach() {
    const md = this.model;
    if (!md.takePendingDetach) return;
    for (let i = 0; i < 3; i++) {
      const name = md.takePendingDetach();
      if (!name) break;
      if (WHEEL_PART[name] !== undefined && !this.wrecked) continue;
      this._detachPart(name);
    }
  }

  /** Detach a body part: hand the model's detached mesh to the debris system with the car's velocity + random spin. */
  _detachPart(name, spawn = true) {
    if (!name || this.detachedParts.has(name)) return null;
    this.detachedParts.add(name);
    this._detachedMask |= PART_BIT[name] || 0;
    let res = null;
    try { res = this.model.detachPart?.(name) || null; } catch (e) { console.error('[car] detachPart', e); }
    if (res && res.object) this._detachedObjs.push(res.object); // geometry freed in dispose() (debris despawn doesn't own it)
    if (res && res.object && spawn && this.ctx.debris) {
      const v = new THREE.Vector3().copy(this.velocity).multiplyScalar(0.85);
      v.x += (Math.random() - 0.5) * 4; v.y += 2 + Math.random() * 3; v.z += (Math.random() - 0.5) * 4;
      const av = new THREE.Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      try {
        this.ctx.debris.spawn({ object: res.object, halfExtents: res.halfExtents || { x: 0.4, y: 0.06, z: 0.3 }, mass: res.mass || 12, velocity: v, angularVelocity: av, lifetime: 25 });
      } catch (e) { console.error('[car] debris spawn', e); }
    }
    // a lost wheel takes its suspension corner with it (only ever happens to wrecks)
    const wi = WHEEL_PART[name];
    if (wi !== undefined && this.wheels[wi]) this.wheels[wi].lost = true;
    bus.emit('car:part', { car: this, part: name, object: res ? res.object : null });
    return res;
  }

  _wreck() {
    if (this.wrecked) return;
    this.wrecked = true; this.health = 0; this.engineHealth = 0; this._wreckT = 0;
    if (this.nitroActive) { this.nitroActive = false; bus.emit('car:nitro', { car: this, active: false }); }
    bus.emit('car:wrecked', { car: this, by: this.lastAttacker || null });
    const sp = this._preImpactVel.length();
    if (!this.driverEjected && this.ctx.allowEjection !== false && sp > 16) this.ejectDriver();
  }

  _explode() {
    if (this.exploded) return;
    this.exploded = true;
    const pos = new THREE.Vector3().copy(this._com.lengthSq() ? this._com : this._curPos);
    try { const cm = this.body.worldCom(); pos.set(cm.x, cm.y, cm.z); } catch {}
    bus.emit('car:explode', { car: this, position: pos });
    bus.emit('explosion', { position: new THREE.Vector3().copy(pos), radius: EXPLOSION_RADIUS, force: EXPLOSION_FORCE, source: this });
    // blow off whatever is still attached
    for (const p of ['hood', 'trunk', 'doorL', 'doorR', 'bumperF', 'bumperR', 'spoiler']) this._detachPart(p);
    for (const g of ['front', 'rear', 'left', 'right']) this._shatter(g);
    // two wheels fly off the husk (deterministic per car so remote peers mirror it via the part bitmask anyway)
    const h = hashStr(String(this.id));
    this._detachPart(['wheelFL', 'wheelFR', 'wheelRL', 'wheelRR'][h % 4]);
    this._detachPart(['wheelRR', 'wheelRL', 'wheelFR', 'wheelFL'][(h >>> 3) % 4]);
    try { this.model.setDamageLevel?.(1); } catch {}
  }

  _onExplosion(e) {
    if (!e || !e.position || !this._alive) return;
    const p = e.position;
    const r = e.radius || 10;
    const b = this.body;
    const cm = b.worldCom();
    const dx = cm.x - p.x, dy = cm.y - p.y, dz = cm.z - p.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist > r * 1.15) return;
    if (!this.isLocal) return; // owners apply blasts to their own cars
    if (this.ghost) return;    // respawn ghost: blasts pass through it
    const force = Number(e.force) || 20;
    const dv0 = clamp(force <= 120 ? force : force / 1500, 0, 45);
    const fall = Math.pow(clamp(1 - dist / (r * 1.15), 0, 1), 0.8);
    const self = e.source === this;
    const m = this.tune.mass;
    const dir = _v2.set(dx, 0, dz);
    const hl = dir.length();
    if (hl > 0.05 && !self) dir.multiplyScalar(1 / hl); else dir.set(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();
    const dvMag = dv0 * (self ? 0.55 : fall);
    const upK = self ? 1.0 : 0.85 + Math.random() * 0.25;
    // (FIX-HANDLING, owner request) a blast lifts a car at most BLAST_MAX_LIFT m above the ground and shoves it modestly
    // sideways; the impulse goes through the CoM with only a small random wobble, so blasts no longer flip/tumble cars.
    // Before: barrel at the car ≈ 11 m/s up (≈ 5 m), wreck explosion ≈ 19 m/s up (≈ 15 m) + a tumbling torque.
    const g = -this.ctx.physics.gravityY;
    let h = 0; // height of the car above its resting ride height
    if (!this.wheels.some((w) => w.contact)) {
      try {
        const hit = this.ctx.physics.world.castRay(new RAPIER.Ray({ x: cm.x, y: cm.y, z: cm.z }, { x: 0, y: -1, z: 0 }), 30, true, undefined, BLAST_RAY_GROUPS, undefined, b);
        h = hit ? Math.max(0, (hit.timeOfImpact ?? hit.toi) - this._restH) : 30;
      } catch { h = 0; }
    }
    const lv = b.linvel();
    const vyMax = Math.sqrt(Math.max(0, 2 * g * (BLAST_MAX_LIFT - h)));
    const dvUp = clamp(Math.min(dvMag * upK * 0.8, vyMax - Math.max(0, lv.y)), 0, vyMax);
    const dvSide = Math.min(dvMag * (self ? 0.2 : 0.6), BLAST_MAX_SHOVE);
    b.applyImpulse({ x: dir.x * dvSide * m, y: dvUp * m, z: dir.z * dvSide * m }, true);
    const I = this.tune.inertiaVec;
    const spin = Math.min(dvMag, 14) * 0.03;
    b.applyTorqueImpulse({ x: (Math.random() - 0.5) * I.x * spin, y: (Math.random() - 0.5) * I.y * spin * 2, z: (Math.random() - 0.5) * I.z * spin }, true);
    this._ignoreDv = 2;
    if (self) return;
    const src = e.source && e.source !== this && e.source.spec ? e.source : (e.car && e.car !== this && e.car.spec ? e.car : null);
    let dmg = 0.8 * fall * fall * (dv0 / 24) / this.tune.durability * (this.ctx.damageScale ?? 1) * (this.ctx.blastDamageScale ?? 1) * BLAST_DAMAGE_FRACTION;
    // one blast never wrecks a healthy car on its own (cars still fly): stops a wreck -> car explosion -> wreck runaway
    // through a whole pack (7 wrecks in 30 s on docks); protected player cars take even less
    dmg = Math.min(dmg, this.damageTakenScale < 1 ? 0.22 : 0.45);
    // protected player car: blasts (usually AI wrecks cooking off next to you) never deliver the final blow
    if (this.damageTakenScale < 1) dmg = Math.min(dmg, Math.max(0, this.health - 0.1) / this.damageTakenScale);
    _q1.copy(this._curQuat).invert();
    const dl = _v4.copy(dir).negate().applyQuaternion(_q1); // direction toward the blast in local space
    const zone = Math.abs(dl.z) >= Math.abs(dl.x) ? (dl.z > 0 ? 'front' : 'rear') : (dl.x > 0 ? 'left' : 'right');
    const lp = _v6.set(dl.x * this.halfExtents.x, 0.2, dl.z * this.halfExtents.z);
    const push = _v7.copy(dl).negate();
    this._preImpactVel.set(0, 0, 0);
    this._damage(dmg, zone, lp, push, src, Math.min(0.6, fall * 0.5), false, 'blast');
    if (fall > 0.6) this._shatter(zone);
  }

  // =====================================================================================================================
  // RENDER FRAME
  // =====================================================================================================================
  /** Per render frame: interpolate visuals. alpha = fraction between last two physics steps. */
  update(dt, alpha = 1) {
    if (!this._alive) return;
    try {
      this.position.lerpVectors(this._prevPos, this._curPos, alpha);
      this.quaternion.slerpQuaternions(this._prevQuat, this._curQuat, alpha);
      this.object.position.copy(this.position);
      this.object.quaternion.copy(this.quaternion);
      const md = this.model;
      const k = Math.min(1, dt * 30);
      for (let i = 0; i < 4; i++) {
        const w = this.wheels[i];
        w.spin += w.spinSpeed * dt;
        if (w.spin > 1000 || w.spin < -1000) w.spin %= Math.PI * 2;
        w.visY += (w.centerY - w.visY) * k;
        const ws = this._wheelState; // reused (no per-frame allocation); models must read it immediately
        ws.steer = w.steer; ws.spin = w.spin; ws.compression = w.compression; ws.suspOffset = w.visY;
        md.setWheelState(i, ws);
      }
      const brakeOn = (this.gear > 0 ? this.controls.brake : this.controls.throttle) > 0.1 && !this.wrecked;
      const revOn = this.gear < 0 && !this.wrecked;
      if (brakeOn !== this._lights.brake || revOn !== this._lights.reverse) {
        this._lights.brake = brakeOn; this._lights.reverse = revOn;
        md.setLights(this._lights);
      }
      const dl = Math.round((1 - this.health) * 50) / 50;
      if (dl !== this._lastDamageLevel) { this._lastDamageLevel = dl; try { md.setDamageLevel(dl); } catch {} }
      md.update?.(dt, this);
      if (this.ragdoll) this.ragdoll.update(dt);
    } catch (e) {
      if (!this._errLogged) { this._errLogged = true; console.error('[car] update error', e && e.stack || e); }
    }
  }

  // =====================================================================================================================
  // PUBLIC API
  // =====================================================================================================================
  /**
   * Respawn ghost (FIX-AIGHOST; Mode decides when): no collisions with other cars or ragdolls and other cars' wheels can't
   * ride on it (static world, props and triggers still collide, so it can't fall through anything), no damage, no blasts,
   * no crash ejection. Restores exactly the collision groups it replaced. Replicated as the net-state extra `gh`
   * (1 while ghost, 0 for 2.5 s afterwards so the peers' sticky extras clear; no wire-format change).
   */
  setGhost(on) {
    on = !!on;
    if (on === this.ghost) return;
    this.ghost = on;
    const b = this.body;
    try {
      if (on) {
        const saved = this._ghostSaved = [];
        for (let i = 0, n = b.numColliders(); i < n; i++) {
          const c = b.collider(i), g = c.collisionGroups();
          saved.push(c, g);
          c.setCollisionGroups(groups((g >>> 16) & 0xffff, (g & 0xffff) & ~(G.CAR | G.RAGDOLL | G.WHEELRAY)));
        }
      } else {
        const s = this._ghostSaved || [];
        for (let i = 0; i < s.length; i += 2) { try { s[i].setCollisionGroups(s[i + 1]); } catch {} }
        this._ghostSaved = null;
        this._ghostOffT = this._time;
      }
    } catch (e) { console.error('[car] setGhost', e); }
  }

  /** Remote car: the owner's ghost flag from the net state (true/false); null = never sent (owner on an older build). */
  get netGhost() { const t = this._netTarget; return t && t.gh !== undefined && t.gh !== null ? !!t.gh : null; }

  /** Teleport/reset (respawn). Clears velocities; keeps damage unless repair=true. Restores the driver unless keepRagdoll. */
  reset(position, quaternion, { repair = false, keepRagdoll = false } = {}) {
    const b = this.body;
    b.setTranslation({ x: position.x, y: position.y, z: position.z }, true);
    b.setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w }, true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    try { b.resetForces(true); b.resetTorques(true); } catch {}
    this._prevPos.copy(position); this._curPos.copy(position); this.position.copy(position);
    this._prevQuat.copy(quaternion); this._curQuat.copy(quaternion); this.quaternion.copy(quaternion);
    this.object.position.copy(position); this.object.quaternion.copy(quaternion);
    this.forward.set(0, 0, 1).applyQuaternion(quaternion);
    this.velocity.set(0, 0, 0); this.angularVelocity.set(0, 0, 0); this.speed = 0; this.speedKmh = 0;
    for (const w of this.wheels) { w.omega = 0; w.spinSpeed = 0; w.contact = false; w.x = 0; w.slipLat = 0; w.slipLong = 0; w.slip = 0; }
    for (const h of this._velHist) h.set(0, 0, 0);
    this.airborne = false; this.airTime = 0; this._landPending = false; this._flipT = 0; this.needsRespawn = false;
    this._ignoreDv = 3; this._shiftT = 0; this._steerAngle = 0; this.gear = 1; this._revHold = 0; this.scraping = 0; this._chaosT = 0;
    if (this.nitroActive) { this.nitroActive = false; bus.emit('car:nitro', { car: this, active: false }); }
    if (repair) {
      this.health = 1; this.engineHealth = 1; this.wrecked = false; this.exploded = false; this._wreckT = 0;
      this.damage.front = 0; this.damage.rear = 0; this.damage.left = 0; this.damage.right = 0;
      this._steerPull = 0; this.lastAttacker = null;
      this.detachedParts.clear(); this._detachedMask = 0;
      for (const w of this.wheels) w.lost = false;
      try { this.model.repair?.(); } catch (e) { console.error(e); }
      try { this.model.setDamageLevel(0); } catch {}
      this._lastDamageLevel = -1;
      this._lights.brake = null;
    }
    if (!keepRagdoll) this.restoreDriver();
  }

  addNitro(amount) { if (amount > 0 && !this.wrecked) this.nitro = Math.min(1, this.nitro + amount); }

  /** Apply damage (0..1 scale of total health) from an external source (explosions, network hit events, modes). point/dir in world space. */
  applyDamage(amount, { point = null, dir = null, source = null } = {}) {
    if (!(amount > 0)) return;
    let zone = 'front', lp = null, dl = null;
    _q1.copy(this._curQuat).invert();
    if (point) {
      lp = new THREE.Vector3(point.x, point.y, point.z).sub(this._curPos).applyQuaternion(_q1);
      const ax = Math.abs(lp.x) / (this.halfExtents.x || 1), az = Math.abs(lp.z) / (this.halfExtents.z || 1);
      zone = az >= ax ? (lp.z > 0 ? 'front' : 'rear') : (lp.x > 0 ? 'left' : 'right');
      dl = dir ? new THREE.Vector3(dir.x, dir.y, dir.z).normalize().applyQuaternion(_q1) : lp.clone().negate().normalize();
    }
    this._damage(amount, zone, lp, dl, source, lp ? Math.min(1.2, amount * 5) : 0, false, 'ext');
  }

  /** Eject the driver through the windshield. Returns the Ragdoll (or null). launchVelocity (world, m/s) overrides the crash velocity. */
  ejectDriver(launchVelocity = null, crashVelocity = null) {
    if (this.driverEjected && this.ragdoll) return this.ragdoll;
    if (this.driverEjected) return null;
    if (this.ghost && !launchVelocity && !crashVelocity) return null; // no crash ejection while a respawn ghost
    const q = this._curQuat;
    const fwd = _v1.set(0, 0, 1).applyQuaternion(q), up = _v2.set(0, 1, 0).applyQuaternion(q);
    const d = this.spec.dims;
    const wo = this.model.windshieldOffset || _v3.set(0, d.height * 0.5, d.length * 0.15);
    // spawn just above the windshield/roof line so the body clears the cabin
    const roofY = d.height - d.wheelRadius;
    const ly = Math.max(wo.y + 0.45, roofY + 0.3);
    const pos = new THREE.Vector3(wo.x, ly, wo.z + 0.6).applyQuaternion(q).add(this._curPos);
    const vel = new THREE.Vector3();
    if (launchVelocity) vel.set(launchVelocity.x || 0, launchVelocity.y || 0, launchVelocity.z || 0);
    else {
      // crashVelocity: remote peers pass their recent-velocity estimate so the same arc logic runs everywhere
      const pre = crashVelocity || (this._preImpactVel.lengthSq() > this.velocity.lengthSq() ? this._preImpactVel : this.velocity);
      const sp = pre.length();
      vel.copy(pre).multiplyScalar(0.82).addScaledVector(_worldUp, 5 + sp * 0.24 + Math.random() * 2);
      // whatever stopped the car is probably right in front: pop the driver up and over it in a big arc
      const hv = _v4.set(vel.x, 0, vel.z);
      const hs = hv.length();
      if (hs > 2) {
        hv.multiplyScalar(1 / hs);
        const ray = this._ray;
        ray.origin.x = pos.x; ray.origin.y = pos.y; ray.origin.z = pos.z;
        ray.dir.x = hv.x; ray.dir.y = 0; ray.dir.z = hv.z;
        let blocked = false;
        try { blocked = !!this.ctx.physics.world.castRay(ray, 6, true, undefined, EJECT_RAY_GROUPS, undefined, this.body); } catch {}
        if (blocked) {
          const fwdS = Math.min(hs * 0.38, 14);
          vel.set(hv.x * fwdS, 8 + sp * 0.3, hv.z * fwdS);
        }
      }
    }
    // Full ragdolls (CARS) can spawn in the seated pose right where the driver sits and ignore car colliders while they
    // leave the cabin -> the driver visibly goes through the windshield. Simple ragdolls spawn above the roof line instead.
    const seated = typeof Ragdoll.prototype.setVelocity === 'function' && this.model.seatOffset;
    if (seated) pos.copy(this.model.seatOffset).applyQuaternion(q).add(this._curPos);
    const spin = new THREE.Vector3(4 + Math.random() * 4, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3).applyQuaternion(q); // head-first tumble (+X = pitch forward)
    let rd = null;
    try {
      rd = new Ragdoll(this.ctx, {
        position: pos, quaternion: new THREE.Quaternion().copy(q), velocity: vel, angularVelocity: spin,
        shirtColor: this.model.driverShirt || this._shirt, variant: this.model.driverVariant, pose: seated ? 'seated' : 'tuck', ignoreCarsFor: 0.45,
      });
    } catch (e) { console.error('[car] ragdoll spawn failed', e && e.stack || e); return null; }
    this.ragdoll = rd;
    this.driverEjected = true;
    try { this.model.setDriverVisible(false); } catch {}
    this._shatter('front');
    bus.emit('driver:ejected', { car: this, ragdoll: rd, velocity: vel });
    return rd;
  }

  /** Put the driver back in the seat (disposes the ejected ragdoll). Called by reset() unless keepRagdoll. */
  restoreDriver() {
    if (this.ragdoll) { try { this.ragdoll.dispose(); } catch (e) { console.error(e); } }
    this.ragdoll = null;
    this.driverEjected = false;
    try { this.model.setDriverVisible(true); } catch {}
  }

  /** Compact network snapshot (owner -> peers). Called ~20-30x/s. */
  getNetState() {
    const b = this.body;
    const t = b.translation(), r = b.rotation(), v = b.linvel(), w = b.angvel();
    const c = this.controls, z = this.damage;
    const s = {
      p: [r3(t.x), r3(t.y), r3(t.z)], q: [r4(r.x), r4(r.y), r4(r.z), r4(r.w)], v: [r2(v.x), r2(v.y), r2(v.z)], w: [r2(w.x), r2(w.y), r2(w.z)],
      c: [r2(c.throttle || 0), r2(c.brake || 0), r2(c.steer || 0), c.handbrake ? 1 : 0, this.nitroActive ? 1 : 0],
      h: r3(this.health), n: r3(this.nitro), rpm: this.rpm | 0, g: this.gear, wr: this.wrecked ? 1 : 0, ex: this.exploded ? 1 : 0,
      dm: this._detachedMask, de: this.driverEjected ? 1 : 0, sc: Math.round(this.scraping * 10) / 10, eh: r2(this.engineHealth),
      dz: [r2(z.front), r2(z.rear), r2(z.left), r2(z.right)],
    };
    // respawn ghost flag (unknown to the snapshot codec -> travels as a JSON extra, only on change + 1 s keyframes)
    if (this.ghost) s.gh = 1; else if (this._time - (this._ghostOffT ?? -99) < 2.5) s.gh = 0;
    return s;
  }

  /** Called by the Replicator each fixed step for REMOTE cars with an interpolated target state (same shape as getNetState()). */
  applyNetTarget(target) { this._netTarget = target; }

  _remoteStep(dt) {
    let s = this._netTarget;
    const b = this.body;
    this._readBody();
    if (s && s.p && s.q && !Number.isFinite(s.p[0] + s.p[1] + s.p[2] + s.q[0] + s.q[1] + s.q[2] + s.q[3])) s = null; // corrupt snapshot
    if (s && s.p && s.q) {
      const dx = s.p[0] - this._pos.x, dy = s.p[1] - this._pos.y, dz = s.p[2] - this._pos.z;
      const err2 = dx * dx + dy * dy + dz * dz;
      const tq = _q1.set(s.q[0], s.q[1], s.q[2], s.q[3]);
      if (tq.lengthSq() < 0.5) tq.identity(); else tq.normalize();
      // rotation error (world frame) from the proxy's current orientation to the target: qErr = tq * q^-1.
      // (Must not reuse one scratch quaternion for both operands: `_q2.copy(tq).multiply(_q2.copy(q).invert())` evaluates
      // the argument first and yields q^-2 — target ignored, proxies locked to the world ±Z axis.)
      const qErr = _q2.copy(this._q).invert().premultiply(tq);
      if (qErr.w < 0) { qErr.x = -qErr.x; qErr.y = -qErr.y; qErr.z = -qErr.z; qErr.w = -qErr.w; }
      const ang = 2 * Math.acos(clamp(qErr.w, -1, 1));
      let sv = s.v || Z3, sw = s.w || Z3;
      if (!Number.isFinite(sv[0] + sv[1] + sv[2])) sv = Z3;
      if (!Number.isFinite(sw[0] + sw[1] + sw[2])) sw = Z3;
      if (err2 > 16 || ang > 1.2) {
        b.setTranslation({ x: s.p[0], y: s.p[1], z: s.p[2] }, true);
        b.setRotation({ x: tq.x, y: tq.y, z: tq.z, w: tq.w }, true);
        b.setLinvel({ x: sv[0], y: sv[1], z: sv[2] }, true);
        b.setAngvel({ x: sw[0], y: sw[1], z: sw[2] }, true);
        this._curPos.set(s.p[0], s.p[1], s.p[2]); this._prevPos.copy(this._curPos);
        this._curQuat.copy(tq); this._prevQuat.copy(tq);
        this._vPre.set(sv[0], sv[1], sv[2]);
      } else {
        const kp = 9;
        const lv = { x: sv[0] + dx * kp, y: sv[1] + dy * kp, z: sv[2] + dz * kp };
        b.setLinvel(lv, true);
        this._vPre.set(lv.x, lv.y, lv.z);
        const sinH = Math.sqrt(Math.max(0, 1 - qErr.w * qErr.w));
        const kr = 8;
        let ax = 0, ay = 0, az = 0;
        if (sinH > 1e-5) { ax = qErr.x / sinH * ang * kr; ay = qErr.y / sinH * ang * kr; az = qErr.z / sinH * ang * kr; }
        b.setAngvel({ x: sw[0] + ax, y: sw[1] + ay, z: sw[2] + az }, true);
      }
      const c = this.controls, sc = s.c || [];
      c.throttle = sc[0] || 0; c.brake = sc[1] || 0; c.steer = sc[2] || 0; c.handbrake = !!sc[3];
      const nOn = !!sc[4];
      if (nOn !== this.nitroActive) { this.nitroActive = nOn; bus.emit('car:nitro', { car: this, active: nOn }); }
      if (s.h !== undefined) {
        const h = +s.h;
        if (h > 0.99 && this.health < 0.9 && !(s.dm | 0)) this._remoteRepair();
        this.health = h;
      }
      if (s.n !== undefined) this.nitro = +s.n;
      if (s.rpm !== undefined) this.rpm = +s.rpm;
      if (s.g !== undefined) this.gear = s.g | 0;
      if (s.eh !== undefined) this.engineHealth = +s.eh;
      if (s.sc !== undefined) this.scraping = +s.sc;
      if (Array.isArray(s.dz)) { this.damage.front = +s.dz[0] || 0; this.damage.rear = +s.dz[1] || 0; this.damage.left = +s.dz[2] || 0; this.damage.right = +s.dz[3] || 0; }
      const wr = !!s.wr;
      if (wr && !this.wrecked) { this.wrecked = true; bus.emit('car:wrecked', { car: this, by: null, remote: true }); }
      else if (!wr && this.wrecked) { this.wrecked = false; this.exploded = false; }
      // one-shot visual state changes
      const dm = s.dm | 0;
      if (dm & ~this._detachedMask) {
        for (let i = 0; i < PART_NAMES.length; i++) if ((dm & (1 << i)) && !this.detachedParts.has(PART_NAMES[i])) this._detachPart(PART_NAMES[i]);
      }
      if (s.ex && !this.exploded) {
        this.exploded = true;
        const pos = new THREE.Vector3(s.p[0], s.p[1], s.p[2]);
        bus.emit('car:explode', { car: this, position: pos, remote: true });
        bus.emit('explosion', { position: pos.clone(), radius: EXPLOSION_RADIUS, force: EXPLOSION_FORCE, source: this, remote: true });
      }
      if (s.de && !this.driverEjected) {
        let best = this._velHist[0];
        for (const h of this._velHist) if (h.lengthSq() > best.lengthSq()) best = h;
        this.ejectDriver(null, this._preImpactVel.copy(best));
      }
      else if (!s.de && this.driverEjected) this.restoreDriver();
    }
    // visuals: wheels follow the ground, spin from ground speed
    const lv = b.linvel();
    this.velocity.set(lv.x, lv.y, lv.z);
    this.speed = this.velocity.dot(this._fwd); this.speedKmh = Math.abs(this.speed) * 3.6;
    this.forward.copy(this._fwd);
    this._velHist[this._velHistI].copy(this.velocity); this._velHistI = (this._velHistI + 1) % this._velHist.length;
    this._remN = (this._remN + 1) | 0;
    let cast = (this._remN & 1) === 0;
    const cam = this.ctx.camera?.position;
    if (cam) {
      const dx = cam.x - this._pos.x, dz = cam.z - this._pos.z;
      if (dx * dx + dz * dz > 8100) cast = (this._remN & 3) === 0; // far remote: suspension rays every 4th step
    }
    const n = cast ? this._castWheels(false) : (this._wheelN || 0);
    this._wheelN = n;
    this.airborne = n === 0;
    this.airTime = this.airborne ? this.airTime + dt : 0;
    const R = this.spec.dims.wheelRadius, T = this.tune;
    const sa = this.controls.steer * T.maxSteer / (1 + Math.abs(this.speed) / T.steerSpeedRef);
    for (const wh of this.wheels) {
      const vl = wh.contact ? wh.vp.dot(this._fwd) : this.speed;
      const spinning = wh.driven && this.controls.throttle > 0.5 && Math.abs(this.speed) < 8 ? 20 : 0;
      wh.omega = vl / R + spinning; wh.spinSpeed = wh.omega;
      wh.slipLat = wh.contact ? wh.vp.dot(this._right) : 0;
      wh.slipLong = spinning * R;
      wh.steer = wh.front ? -sa : 0;
    }
    this.driftAngle = Math.abs(this.speed) > 2 ? Math.atan2(this.velocity.dot(this._right), Math.abs(this.speed)) : 0;
    this.drifting = !this.airborne && this.speed > 10 && Math.abs(this.driftAngle) > 0.22;
  }

  _remoteRepair() {
    this.detachedParts.clear(); this._detachedMask = 0; this.wrecked = false; this.exploded = false;
    for (const w of this.wheels) w.lost = false;
    try { this.model.repair?.(); } catch {}
  }

  dispose() {
    if (!this._alive) return;
    this._alive = false;
    for (const off of this._offs) { try { off(); } catch {} }
    this._offs.length = 0;
    detachRouter(this.ctx.physics, this);
    if (this.ragdoll) { try { this.ragdoll.dispose(); } catch {} this.ragdoll = null; }
    try { this.ctx.physics.removeBody(this.body); } catch {}
    this.ctx.scene.remove(this.object);
    try { this.model.dispose(); } catch (e) { console.error(e); }
    for (const o of this._detachedObjs) { try { o.parent?.remove(o); o.userData?.dispose?.(); } catch {} }
    this._detachedObjs.length = 0;
  }
}
