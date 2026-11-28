// Driver ragdoll (owned by CARS). Used by stunts + crash ejections.
//
// Contract:
//   const rd = new Ragdoll(ctx, { position, quaternion?, velocity?, angularVelocity?, shirtColor?, variant?, ignoreCarsFor?, pose? })
//     ctx = {scene, physics}. position = pelvis (hip centre) world position. The character faces +Z of `quaternion`.
//     pose: 'stand' | 'seated' (same pose as the in-car driver: spawn at the car's seatOffset with the car's quaternion) | 'tuck'
//     ignoreCarsFor: seconds the ragdoll ignores car colliders after spawning (default 0.4; extended while still overlapping a car)
//   rd.fixedUpdate(dt)   call once per fixed step AFTER physics.step (rest detection, impacts, flailing muscles)
//   rd.update(dt)        call once per render frame (syncs meshes, no allocations)
//   rd.steer(dir, dt)    mid-air "body english": dir = world-space vector, |dir| ≈ 0..1
//   rd.applyImpulse(imp, point?)   world impulse (N·s); without point it is spread over all bodies by mass
//   rd.setVelocity(v)    set linear velocity of every body
//   rd.pelvis, rd.torso, rd.head (RigidBody), rd.bodies (RigidBody[]), rd.object (THREE.Group in scene)
//   rd.position / rd.velocity (THREE.Vector3, pelvis), rd.isResting, rd.getPosition(), rd.getVelocity(), rd.mass
//   rd.dispose()
// Events: bus 'ragdoll:impact' {ragdoll, point:Vector3, impulse:N·s, part:'head'|'torso'|'pelvis'|'upperArmL'|...}
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS, G, groups } from '../physics/physics.js';
import { bus } from '../core/events.js';
import { createCharacterParts, restJointOffsets, pickVariant } from './character.js';

// name, parent, joint ('sph'|'rev'), collider, mass, ccd
// collider: { t:'capsule', hh, r, cy } along local Y centred at cy | { t:'ball', r, cy } | { t:'box', hx, hy, hz, cy }
const PART_DEFS = [
  { name: 'pelvis', parent: null, col: { t: 'box', hx: 0.15, hy: 0.09, hz: 0.1, cy: 0.04 }, mass: 12, ccd: true },
  { name: 'torso', parent: 'pelvis', joint: 'sph', col: { t: 'capsule', hh: 0.08, r: 0.15, cy: 0.25 }, mass: 22, ccd: true },
  { name: 'head', parent: 'torso', joint: 'sph', col: { t: 'ball', r: 0.155, cy: 0.16 }, mass: 6, ccd: true },
  { name: 'upperArmL', parent: 'torso', joint: 'sph', col: { t: 'capsule', hh: 0.085, r: 0.06, cy: -0.145 }, mass: 2.5 },
  { name: 'upperArmR', parent: 'torso', joint: 'sph', col: { t: 'capsule', hh: 0.085, r: 0.06, cy: -0.145 }, mass: 2.5 },
  { name: 'lowerArmL', parent: 'upperArmL', joint: 'rev', col: { t: 'capsule', hh: 0.13, r: 0.055, cy: -0.19 }, mass: 2 },
  { name: 'lowerArmR', parent: 'upperArmR', joint: 'rev', col: { t: 'capsule', hh: 0.13, r: 0.055, cy: -0.19 }, mass: 2 },
  { name: 'upperLegL', parent: 'pelvis', joint: 'sph', col: { t: 'capsule', hh: 0.11, r: 0.08, cy: -0.19 }, mass: 8 },
  { name: 'upperLegR', parent: 'pelvis', joint: 'sph', col: { t: 'capsule', hh: 0.11, r: 0.08, cy: -0.19 }, mass: 8 },
  { name: 'lowerLegL', parent: 'upperLegL', joint: 'rev', col: { t: 'capsule', hh: 0.16, r: 0.07, cy: -0.23 }, mass: 5 },
  { name: 'lowerLegR', parent: 'upperLegR', joint: 'rev', col: { t: 'capsule', hh: 0.16, r: 0.07, cy: -0.23 }, mass: 5 },
];
// revolute limits (rad): knee bends backwards (+X rotation), elbow forwards (-X rotation)
const KNEE_LIMITS = [0, 2.4];
const ELBOW_LIMITS = [-2.5, 0];

// In-flight muscles: a LOOSE TUMBLE most of the time (soft, well-damped tone), with an occasional lazy arm windmill and,
// rarely, a short spread-eagle. (The old flail drove every limb at 7-12 rad/s with stiff motors: read as a spasm.)
// Calm = SLOW targets with moderate tone (enough to hold a loose starfish-ish pose: arms out, legs apart, so limbs don't
// sag into each other), not zero tone.
const LIMB_ANG_DAMP = 2.2;         // limb angular damping (was 1.4)
const FLY = {
  armK: 14, armC: 2.6,             // arm tone while tumbling; windmill adds windK on top
  windK: 10, windAmp: 1.5,         // windmill: AngX swing amplitude (rad) at full strength
  legK: 14, legC: 2.6, headK: 14, torsoK: 26,
  speed: [3.4, 4.6],               // rad/s for the windmill / slow limb drift (~0.6 Hz)
  calm: [1.3, 3.2],                // s between windmill / eagle bursts
  burst: [0.9, 1.6],               // s per burst
  eagleChance: 0.22,
};
const IMPACT_THRESHOLD = 170;      // N·s summed over all bodies in one step
const IMPACT_COOLDOWN = 0.15;
const GRACE_GROUPS = groups(G.RAGDOLL, G.STATIC | G.PROP | G.RAGDOLL);
const CAR_QUERY_GROUPS = groups(G.RAGDOLL, G.CAR);

const _q = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _offs = restJointOffsets();
const FIXED_DT = 1 / 60;

// Spawn poses: per-part local X rotation (rad) relative to the character root; positions are chained from the
// joint offsets so every joint anchor coincides. 'seated' matches the in-car driver (spawn at CarModel.seatOffset).
const POSES = {
  stand: {},
  seated: { torso: -0.2, head: 0.2, upperArmL: -1.15, upperArmR: -1.15, lowerArmL: -1.45, lowerArmR: -1.45, upperLegL: -1.45, upperLegR: -1.45, lowerLegL: -0.35, lowerLegR: -0.35 },
  tuck: { torso: 0.35, head: 0.2, upperArmL: -0.6, upperArmR: -0.6, lowerArmL: -2.0, lowerArmR: -2.0, upperLegL: -1.9, upperLegR: -1.9, lowerLegL: 0.1, lowerLegR: 0.1 },
};
const _X = new THREE.Vector3(1, 0, 0);
/** Character-space transforms {pos, quat} per part for a named pose. */
function computePose(name) {
  const rx = POSES[name] || POSES.stand;
  const out = {};
  const q = (k) => new THREE.Quaternion().setFromAxisAngle(_X, rx[k] || 0);
  for (const def of PART_DEFS) {
    const quat = q(def.name);
    let pos;
    if (!def.parent) pos = new THREE.Vector3();
    else {
      const par = out[def.parent];
      pos = _offs[def.name].clone().sub(_offs[def.parent]).applyQuaternion(par.quat).add(par.pos);
    }
    out[def.name] = { pos, quat };
  }
  return out;
}
const _poseCache = {};

export class Ragdoll {
  /**
   * @param {object} ctx  {scene, physics}
   * @param {object} o
   * @param {THREE.Vector3} o.position  spawn (pelvis) position, world
   * @param {THREE.Quaternion} [o.quaternion]
   * @param {THREE.Vector3} [o.velocity] initial linear velocity
   * @param {THREE.Vector3} [o.angularVelocity] initial angular velocity (rad/s) — tumbling launch
   * @param {string} [o.shirtColor]
   * @param {number} [o.variant] character variant (see character.js pickVariant)
   * @param {number} [o.ignoreCarsFor=0.4] seconds without car collisions after spawn (spawned inside a car)
   * @param {'stand'|'seated'|'tuck'} [o.pose='stand'] spawn pose ('seated' = same pose as the in-car driver; position = hip/seat point)
   */
  constructor(ctx, { position, quaternion = new THREE.Quaternion(), velocity = new THREE.Vector3(), angularVelocity = null,
    shirtColor = '#3355aa', variant = null, ignoreCarsFor = 0.4, pose = 'stand' } = {}) {
    this.ctx = ctx;
    this.disposed = false;
    const world = ctx.physics.world;
    this.variant = variant ?? pickVariant(shirtColor + ':' + Math.floor(position.x * 13 + position.z * 7));
    const { parts } = createCharacterParts({ shirtColor, variant: this.variant });

    this.object = new THREE.Group();
    this.object.name = 'ragdoll';
    this.parts = [];          // {name, body, mesh, mass, collider, pv}
    this.byName = {};
    this.bodies = [];
    this.colliders = [];
    this.joints = [];         // {joint, kind, name, side}
    this.mass = 0;

    const spawnQ = { x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w };
    _q.copy(quaternion);
    const startGroups = ignoreCarsFor > 0 ? GRACE_GROUPS : DEFAULT_GROUPS.ragdoll;
    const av = angularVelocity;
    const P = _poseCache[pose] || (_poseCache[pose] = computePose(pose));
    for (const def of PART_DEFS) {
      const pp = P[def.name];
      _v2.copy(pp.pos).applyQuaternion(_q);
      _v.copy(_v2).add(position);
      _qa.copy(_q).multiply(pp.quat);
      // rigid-body velocity = v + w × r so a tumbling launch is consistent across parts
      let lvx = velocity.x, lvy = velocity.y, lvz = velocity.z;
      if (av) { lvx += av.y * _v2.z - av.z * _v2.y; lvy += av.z * _v2.x - av.x * _v2.z; lvz += av.x * _v2.y - av.y * _v2.x; }
      const bd = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(_v.x, _v.y, _v.z).setRotation({ x: _qa.x, y: _qa.y, z: _qa.z, w: _qa.w })
        .setLinvel(lvx, lvy, lvz)
        .setLinearDamping(0.05).setAngularDamping(def.name === 'pelvis' || def.name === 'torso' ? 0.6 : LIMB_ANG_DAMP)
        .setCcdEnabled(!!def.ccd).setCanSleep(true);
      if (av) bd.setAngvel({ x: av.x, y: av.y, z: av.z });
      const body = world.createRigidBody(bd);
      const c = def.col;
      let cd;
      if (c.t === 'capsule') cd = RAPIER.ColliderDesc.capsule(c.hh, c.r);
      else if (c.t === 'ball') cd = RAPIER.ColliderDesc.ball(c.r);
      else cd = RAPIER.ColliderDesc.cuboid(c.hx, c.hy, c.hz);
      cd.setTranslation(0, c.cy, 0).setMass(def.mass).setFriction(0.75).setRestitution(0.18)
        .setCollisionGroups(startGroups);
      const col = world.createCollider(cd, body);
      ctx.physics.register(col, { kind: 'ragdoll', ref: this, material: 'flesh', part: def.name });
      const mesh = parts[def.name];
      this.object.add(mesh);
      const p = { name: def.name, body, mesh, mass: def.mass, collider: col, pv: new Float32Array(3), tf: new Float32Array(14) };
      p.pv[0] = lvx; p.pv[1] = lvy; p.pv[2] = lvz;
      // interpolation buffer: [prev pos(3), prev quat(4), cur pos(3), cur quat(4)]
      p.tf[0] = p.tf[7] = _v.x; p.tf[1] = p.tf[8] = _v.y; p.tf[2] = p.tf[9] = _v.z;
      p.tf[3] = p.tf[10] = _qa.x; p.tf[4] = p.tf[11] = _qa.y; p.tf[5] = p.tf[12] = _qa.z; p.tf[6] = p.tf[13] = _qa.w;
      this.parts.push(p);
      this.byName[def.name] = p;
      this.bodies.push(body);
      this.colliders.push(col);
      this.mass += def.mass;
    }
    // joints
    for (const def of PART_DEFS) {
      if (!def.parent) continue;
      const parent = this.byName[def.parent], child = this.byName[def.name];
      const a1 = _v.copy(_offs[def.name]).sub(_offs[def.parent]);
      const anchor1 = { x: a1.x, y: a1.y, z: a1.z }, anchor2 = { x: 0, y: 0, z: 0 };
      let jd;
      if (def.joint === 'rev') jd = RAPIER.JointData.revolute(anchor1, anchor2, { x: 1, y: 0, z: 0 });
      else jd = RAPIER.JointData.spherical(anchor1, anchor2);
      const joint = world.createImpulseJoint(jd, parent.body, child.body, true);
      try { joint.setContactsEnabled(false); } catch {}
      if (def.joint === 'rev') {
        const lim = def.name.startsWith('lowerLeg') ? KNEE_LIMITS : ELBOW_LIMITS;
        try { joint.setLimits(lim[0], lim[1]); } catch {}
      }
      this.joints.push({ joint, kind: def.joint, name: def.name, side: def.name.endsWith('L') ? 1 : -1 });
    }

    this.pelvis = this.byName.pelvis.body;
    this.torso = this.byName.torso.body;
    this.head = this.byName.head.body;
    this.position = new THREE.Vector3().copy(position);
    this.velocity = new THREE.Vector3().copy(velocity);
    this.restTime = 0;
    this.age = 0;
    this.sinceImpact = 1;
    this._impactCooldown = 0;
    this._graceLeft = ignoreCarsFor;
    this._graceOn = ignoreCarsFor > 0;
    this._muscle = null;          // current muscle mode: 'flail' | 'limp' | 'eagle' | 'rest'
    this._flailT = Math.random() * 10;
    this._flailSpeed = FLY.speed[0] + Math.random() * (FLY.speed[1] - FLY.speed[0]);
    this._burstWait = 0.35 + Math.random() * 0.9; // s until the next windmill / eagle burst
    this._burstLeft = 0; this._burstEagle = false;
    this._wind = 0;                                // smoothed windmill strength 0..1
    this._heightAbove = 0;
    this._rayEvery = 0;
    this._ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this._g = ctx.physics.gravityY ?? -12.26;
    this._sinceFixed = 0;
    this._fixedCalls = 0;
    this._setMuscles('limp', true);
    ctx.scene.add(this.object);
    this.update(0);
  }

  // ------------------------------------------------------------- muscles (joint motors)
  _motorSph(j, x, y, z, k, c) {
    const A = RAPIER.JointAxis;
    j.configureMotorPosition(A.AngX, x, k, c);
    j.configureMotorPosition(A.AngY, y, k * 0.5, c);
    j.configureMotorPosition(A.AngZ, z, k, c);
  }

  _setMuscles(mode, force = false) {
    if (!force && mode === this._muscle && mode !== 'flail') return;
    this._muscle = mode;
    try {
      for (const { joint, kind, name, side } of this.joints) {
        if (mode === 'flail') {
          // loose tumble: soft, slow, well-damped targets; arms windmill (alternating big swings) only during a burst
          const t = this._flailT, s = this._flailSpeed, w = this._wind;
          if (name.startsWith('upperArm')) this._motorSph(joint, (0.25 + FLY.windAmp * w) * Math.sin(t * s + (side > 0 ? 0 : Math.PI)), 0, side * (1.2 + 0.12 * Math.sin(t * 1.3 + side)), FLY.armK + FLY.windK * w, FLY.armC);
          else if (name.startsWith('lowerArm')) joint.configureMotorPosition(-0.45 - 0.25 * Math.sin(t * 1.1 + side), FLY.armK * 0.7, 2);
          else if (name.startsWith('upperLeg')) this._motorSph(joint, -0.2 + 0.25 * Math.sin(t * 1.2 + (side > 0 ? 0 : Math.PI)), 0, side * 0.6, FLY.legK, FLY.legC); // legs apart: thighs rubbing = contact jitter
          else if (name.startsWith('lowerLeg')) joint.configureMotorPosition(0.35 + 0.15 * Math.sin(t * 1.0 + side), FLY.legK * 0.7, 2);
          else if (name === 'head') this._motorSph(joint, 0.1 * Math.sin(t * 1.7), 0.08 * Math.sin(t * 1.1), 0.08 * Math.sin(t * 1.3), FLY.headK, 2.5);
          else this._motorSph(joint, -0.1, 0, 0.05 * Math.sin(t * 0.9), FLY.torsoK, 3);
        } else if (mode === 'eagle') {
          if (name.startsWith('upperArm')) this._motorSph(joint, 0, 0, side * 1.45, 16, 3);
          else if (name.startsWith('lowerArm')) joint.configureMotorPosition(-0.15, 12, 2);
          else if (name.startsWith('upperLeg')) this._motorSph(joint, 0, 0, side * 0.55, 14, 3);
          else if (name.startsWith('lowerLeg')) joint.configureMotorPosition(0.15, 12, 2);
          else this._motorSph(joint, 0.2, 0, 0, 14, 3);
        } else {
          // limp / rest: very weak tone so the pose stays human but floppy
          const k = mode === 'rest' ? 1.5 : 4, c = mode === 'rest' ? 1.2 : 0.8;
          if (kind === 'rev') joint.configureMotorPosition(name.startsWith('lowerLeg') ? 0.15 : -0.3, k, c);
          else if (name.startsWith('upperArm')) this._motorSph(joint, 0, 0, side * 0.35, k, c);
          else if (name === 'torso' || name === 'head') this._motorSph(joint, 0, 0, 0, k * 2.5, c * 1.5);
          else this._motorSph(joint, 0, 0, 0, k, c);
        }
      }
    } catch (e) { /* motor API missing in this Rapier build: stay passive */ }
  }

  // ------------------------------------------------------------- per step
  /** Fixed step (after physics): rest detection, impact events, flailing. */
  fixedUpdate(dt) {
    if (this.disposed) return;
    try {
      this.age += dt;
      this._sinceFixed = 0;
      this._fixedCalls++;
      this.sinceImpact += dt;
      this._impactCooldown -= dt;
      // impacts: per-body velocity change minus gravity
      // external impulse = |sum m·dv| (joint/motor forces are internal and cancel out)
      let sx = 0, sy = 0, sz = 0, best = 0, bestPart = null;
      const gdv = this._g * dt;
      for (let i = 0; i < this.parts.length; i++) {
        const p = this.parts[i];
        const v = p.body.linvel();
        const dx = v.x - p.pv[0], dy = v.y - p.pv[1] - gdv, dz = v.z - p.pv[2];
        p.pv[0] = v.x; p.pv[1] = v.y; p.pv[2] = v.z;
        sx += dx * p.mass; sy += dy * p.mass; sz += dz * p.mass;
        // capture transform for render interpolation
        const tf = p.tf, t = p.body.translation(), r = p.body.rotation();
        for (let k = 0; k < 7; k++) tf[k] = tf[k + 7];
        tf[7] = t.x; tf[8] = t.y; tf[9] = t.z; tf[10] = r.x; tf[11] = r.y; tf[12] = r.z; tf[13] = r.w;
        const imp = (dx * dx + dy * dy + dz * dz) * p.mass;
        if (imp > best) { best = imp; bestPart = p; }
      }
      const total = Math.sqrt(sx * sx + sy * sy + sz * sz);
      this.lastImpulse = total;
      const pv = this.byName.pelvis.pv;
      this.velocity.set(pv[0], pv[1], pv[2]);
      if (total > IMPACT_THRESHOLD && this.age > 0.05) {
        this.sinceImpact = 0;
        if (this._impactCooldown <= 0 && bestPart) {
          this._impactCooldown = IMPACT_COOLDOWN;
          const t = bestPart.body.translation();
          bus.emit('ragdoll:impact', { ragdoll: this, point: new THREE.Vector3(t.x, t.y, t.z), impulse: total, part: bestPart.name });
        }
      }
      // height above ground (every 3rd step)
      if (--this._rayEvery <= 0) {
        this._rayEvery = 3;
        const t = this.pelvis.translation();
        const r = this._ray; r.origin.x = t.x; r.origin.y = t.y; r.origin.z = t.z;
        const hit = this.ctx.physics.world.castRay(r, 6, true, undefined, DEFAULT_GROUPS.wheelRay);
        this._heightAbove = hit ? (hit.timeOfImpact ?? hit.toi) : 6;
      }
      // rest detection
      const tv = this.byName.torso.pv;
      const slow = this.velocity.lengthSq() < 0.36 && (tv[0] * tv[0] + tv[1] * tv[1] + tv[2] * tv[2]) < 0.36;
      this.restTime = slow ? this.restTime + dt : 0;
      // car-collision grace period after spawning inside a car
      if (this._graceOn) {
        this._graceLeft -= dt;
        if (this._graceLeft <= 0) {
          if (this.age > 3 || !this._overlapsCar()) this._restoreGroups();
          else this._graceLeft = 0.1;
        }
      }
      // muscles: loose tumble while flying, a lazy arm windmill / short spread-eagle now and then, limp after hits / on
      // the ground
      const speed2 = this.velocity.lengthSq();
      const flying = this._heightAbove > 0.9 || (speed2 > 64 && this.sinceImpact > 0.3);
      if (flying && this.sinceImpact > 0.25) {
        this._flailT += dt;
        if (this._burstLeft > 0) {
          this._burstLeft -= dt;
          if (this._burstLeft <= 0) this._burstWait = FLY.calm[0] + Math.random() * (FLY.calm[1] - FLY.calm[0]);
        } else if ((this._burstWait -= dt) <= 0) {
          this._burstLeft = FLY.burst[0] + Math.random() * (FLY.burst[1] - FLY.burst[0]);
          this._burstEagle = Math.random() < FLY.eagleChance;
        }
        const windOn = this._burstLeft > 0 && !this._burstEagle ? 1 : 0;
        this._wind += (windOn - this._wind) * Math.min(1, dt * 3.5); // ease in/out: no snapping limbs
        if (this._burstLeft > 0 && this._burstEagle) this._setMuscles('eagle');
        else this._setMuscles('flail');
      } else if (this.restTime > 0.6) this._setMuscles('rest');
      else this._setMuscles('limp');
    } catch (e) { console.error('[ragdoll] fixedUpdate', e); }
  }

  _overlapsCar() {
    const w = this.ctx.physics.world;
    for (const name of ['pelvis', 'torso', 'head']) {
      const c = this.byName[name].collider;
      try {
        const hit = w.intersectionWithShape(c.translation(), c.rotation(), c.shape, undefined, CAR_QUERY_GROUPS);
        if (hit) return true;
      } catch { return false; }
    }
    return false;
  }

  _restoreGroups() {
    this._graceOn = false;
    for (const c of this.colliders) { try { c.setCollisionGroups(DEFAULT_GROUPS.ragdoll); } catch {} }
  }

  /** Render frame: sync meshes, interpolated between the last two fixed steps (no allocations). */
  update(dt) {
    if (this.disposed) return;
    try {
      this._sinceFixed += dt || 0;
      const interp = this._fixedCalls > 1;
      const a = Math.min(1, this._sinceFixed / FIXED_DT);
      for (let i = 0; i < this.parts.length; i++) {
        const p = this.parts[i];
        if (interp) {
          const f = p.tf;
          p.mesh.position.set(f[0] + (f[7] - f[0]) * a, f[1] + (f[8] - f[1]) * a, f[2] + (f[9] - f[2]) * a);
          _qa.set(f[3], f[4], f[5], f[6]); _qb.set(f[10], f[11], f[12], f[13]);
          p.mesh.quaternion.slerpQuaternions(_qa, _qb, a);
        } else {
          // owner never calls fixedUpdate: read bodies directly
          const t = p.body.translation(), r = p.body.rotation();
          p.mesh.position.set(t.x, t.y, t.z);
          p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
        }
      }
      this.position.copy(this.byName.pelvis.mesh.position);
    } catch (e) { console.error('[ragdoll] update', e); }
  }

  /** Mid-air steering ("body english"): dir = world-space vector, small magnitude. */
  steer(dir, dt) {
    if (this.disposed || !dir) return;
    const acc = 6 * dt;
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      p.body.applyImpulse({ x: dir.x * acc * p.mass, y: 0, z: dir.z * acc * p.mass }, true);
    }
    // tumble towards the steer direction (torque around up × dir)
    const k = 25 * dt;
    this.torso.applyTorqueImpulse({ x: dir.z * k, y: 0, z: -dir.x * k }, true);
  }

  /** World impulse (N·s). With a point: half goes into the nearest body at that point, half spread by mass. */
  applyImpulse(imp, point = null) {
    if (this.disposed || !imp) return;
    let share = 1;
    if (point) {
      let best = null, bd = Infinity;
      for (const p of this.parts) {
        const t = p.body.translation();
        const d = (t.x - point.x) ** 2 + (t.y - point.y) ** 2 + (t.z - point.z) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      if (best) { best.body.applyImpulseAtPoint({ x: imp.x * 0.5, y: imp.y * 0.5, z: imp.z * 0.5 }, { x: point.x, y: point.y, z: point.z }, true); share = 0.5; }
    }
    for (const p of this.parts) {
      const f = share * p.mass / this.mass;
      p.body.applyImpulse({ x: imp.x * f, y: imp.y * f, z: imp.z * f }, true);
    }
    this.restTime = 0;
  }

  /** Mass-weighted centre of mass position / velocity (writes into THREE.Vector3s). */
  comInto(pos, vel = null) {
    let x = 0, y = 0, z = 0, vx = 0, vy = 0, vz = 0;
    for (const p of this.parts) {
      const t = p.body.translation(), m = p.mass;
      x += t.x * m; y += t.y * m; z += t.z * m;
      if (vel) { const v = p.body.linvel(); vx += v.x * m; vy += v.y * m; vz += v.z * m; }
    }
    const im = 1 / Math.max(1e-6, this.mass);
    pos.set(x * im, y * im, z * im);
    if (vel) vel.set(vx * im, vy * im, vz * im);
    return pos;
  }

  /** Rigidly shift every body by (dx,dy,dz) and add (dvx,dvy,dvz) to every body's velocity without registering an
   *  impact (used by the stunt "flight carrier" that keeps the centre of mass on an exact ballistic arc). */
  carry(dx, dy, dz, dvx, dvy, dvz) {
    if (this.disposed) return;
    for (const p of this.parts) {
      const t = p.body.translation(), v = p.body.linvel();
      p.body.setTranslation({ x: t.x + dx, y: t.y + dy, z: t.z + dz }, true);
      p.body.setLinvel({ x: v.x + dvx, y: v.y + dvy, z: v.z + dvz }, true);
      p.pv[0] += dvx; p.pv[1] += dvy; p.pv[2] += dvz;
      p.tf[7] += dx; p.tf[8] += dy; p.tf[9] += dz;
    }
  }

  /** Set the linear velocity of every body (e.g. re-launch). */
  setVelocity(v) {
    for (const p of this.parts) { p.body.setLinvel({ x: v.x, y: v.y, z: v.z }, true); p.pv[0] = v.x; p.pv[1] = v.y; p.pv[2] = v.z; }
    this.velocity.copy(v);
    this.restTime = 0;
  }

  /** True once the body has basically stopped moving for a while. */
  get isResting() { return this.restTime > 1.2; }
  get isFlying() { return this._muscle === 'flail' || this._muscle === 'eagle'; }
  getPosition() { return this.position; }
  getVelocity() { return this.velocity; }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const ph = this.ctx.physics;
    for (const c of this.colliders) { try { ph.unregister(c); } catch {} }
    for (const b of this.bodies) { try { ph.removeBody(b); } catch {} }
    this.joints.length = 0;
    this.ctx.scene.remove(this.object);
    // meshes use shared geometries/materials (character.js cache) — nothing else to free
    this.object.clear();
  }

  // ------------------------------------------------------------- BLOOD MODE (src/blood) — additive API
  /**
   * Break a limb: the joint that holds part `name` (e.g. 'lowerLegL', 'lowerArmR', 'upperLegR') loses its muscle tone and
   * its limits, and is held at a cartoon-wrong angle (knees bend forwards, elbows backwards). Returns true if it broke.
   */
  breakLimb(name, bend = 1) {
    if (this.disposed) return false;
    const i = this.joints.findIndex((j) => j.name === name);
    if (i < 0) return false;
    const j = this.joints[i];
    this.joints.splice(i, 1); // out of the muscle loop (_setMuscles only drives this.joints)
    (this.brokenJoints || (this.brokenJoints = [])).push(j);
    (this.broken || (this.broken = new Set())).add(name);
    try {
      if (j.kind === 'rev') {
        j.joint.setLimits(-3.0, 3.0);
        const wrong = name.startsWith('lowerLeg') ? -1.35 * bend : 1.5 * bend;
        j.joint.configureMotorPosition(wrong, 9, 0.6);
      } else {
        const A = RAPIER.JointAxis;
        j.joint.configureMotorPosition?.(A.AngX, 0, 0, 0.2);
        j.joint.configureMotorPosition?.(A.AngZ, 0, 0, 0.2);
      }
    } catch (e) { /* motor API missing: stays floppy */ }
    const p = this.byName[name];
    if (p) p.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * 2 * bend, y: (Math.random() - 0.5), z: (Math.random() - 0.5) * 2 * bend }, true);
    return true;
  }

  /** Rip part `name` off (removes its joint; the part — and anything hanging from it — keeps simulating). Returns the part or null. */
  detachLimb(name) {
    if (this.disposed) return null;
    let list = this.joints, i = list.findIndex((j) => j.name === name);
    if (i < 0 && this.brokenJoints) { list = this.brokenJoints; i = list.findIndex((j) => j.name === name); }
    if (i < 0) return null;
    const j = list[i];
    list.splice(i, 1);
    try { this.ctx.physics.world.removeImpulseJoint(j.joint, true); } catch (e) { console.error('[ragdoll] detachLimb', e); }
    (this.detached || (this.detached = new Set())).add(name);
    return this.byName[name] || null;
  }
}
