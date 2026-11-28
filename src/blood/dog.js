// BLOOD MODE: low-poly cartoon dogs (geometry for the living instanced crowd + a small 7-body Rapier ragdoll).
//
//   dogGeometries(breed) -> { full, torso, head, leg, tail }   cached, vertex-coloured, shared (never dispose)
//     full  = torso + head merged at rest (living dog, 1 instance), origin = body centre
//     torso = body only (ragdoll), head = origin at the neck joint, leg = origin at the hip/shoulder extending -Y,
//     tail = origin at the base extending +Y (tilted back at runtime). Dog faces +Z, its LEFT is +X.
//   DOG_BREEDS (count), dogDims(breed) -> {leg, bodyY, hipX, hipZ, neck:{y,z}, tail:{y,z}}
//   new DogRagdoll(ctx, {position, quaternion, velocity, angularVelocity, breed, ignoreCarsFor})
//     same surface as Ragdoll: fixedUpdate(dt), update(dt), applyImpulse, setVelocity, parts[{name, body, mesh, mass}],
//     byName, joints[{joint, name}], isResting, position, velocity, object, dispose(), detachLimb(name), breakLimb(name)
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RAPIER, DEFAULT_GROUPS, G, groups } from '../physics/physics.js';
import { characterMaterial } from '../ragdoll/character.js';

export const BREEDS = [
  { name: 'mutt', coat: '#a8692e', belly: '#e8c690', ear: '#5a3416', collar: '#e8261c', spots: null, leg: 0.34 },
  { name: 'dalmatian', coat: '#f4f2ec', belly: '#ffffff', ear: '#1a1a1a', collar: '#1f6fe0', spots: '#151515', leg: 0.38 },
  { name: 'golden', coat: '#e2a646', belly: '#f6d89a', ear: '#b87a28', collar: '#22b04a', spots: null, leg: 0.36 },
  { name: 'corgi', coat: '#e07a26', belly: '#fff4e4', ear: '#c05a14', collar: '#ffd21a', spots: null, leg: 0.2 },
  { name: 'lab', coat: '#2c2622', belly: '#3c342e', ear: '#1a1614', collar: '#ff3fa0', spots: null, leg: 0.36 },
];
export const DOG_BREEDS = BREEDS.length;
/** Big cartoon dogs: everything (meshes, joints, colliders) is authored at 1.0 and scaled by this, so they read at chase distance. */
export const DOG_SCALE = 1.3;
const S = DOG_SCALE;

const _dims = [];
/** Cached per breed (do not mutate). */
export function dogDims(breed) {
  const b = ((breed | 0) % BREEDS.length + BREEDS.length) % BREEDS.length;
  if (_dims[b]) return _dims[b];
  const leg = BREEDS[b].leg;
  return (_dims[b] = { leg: leg * S, bodyY: (leg + 0.13) * S, hipX: 0.1 * S, hipZ: 0.21 * S, hipY: -0.07 * S, neck: { y: 0.1 * S, z: 0.29 * S }, tail: { y: 0.09 * S, z: -0.3 * S } });
}

const _geo = new Map();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

function colored(g, hex, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  let geo = g.index ? g.toNonIndexed() : g.clone();
  g.dispose();
  for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal') geo.deleteAttribute(k);
  _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
  geo.applyMatrix4(_m);
  geo.computeVertexNormals();
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function box(w, h, d) { return new THREE.BoxGeometry(w, h, d); }

function buildTorso(B, out) {
  out.push(colored(box(0.3, 0.26, 0.6), B.coat, 0, 0, 0));
  out.push(colored(box(0.24, 0.06, 0.5), B.belly, 0, -0.13, 0));
  out.push(colored(box(0.32, 0.27, 0.12), B.coat, 0, 0.01, 0.26, 0, 0, 0, 1, 1, 1)); // chest
  out.push(colored(box(0.2, 0.08, 0.1), B.collar, 0, 0.1, 0.3, -0.5));
  if (B.spots) {
    const sp = [[0.151, 0.05, 0.1], [-0.151, -0.02, -0.12], [0.151, -0.04, -0.2], [-0.151, 0.06, 0.15], [0.05, 0.131, -0.05], [-0.07, 0.131, 0.18]];
    for (const [x, y, z] of sp) out.push(colored(box(Math.abs(x) > 0.1 ? 0.01 : 0.08, Math.abs(x) > 0.1 ? 0.07 : 0.01, 0.08), B.spots, x, y, z));
  }
}
function buildHead(B, out) {
  // origin at the neck joint; head sits up/forward
  out.push(colored(box(0.22, 0.22, 0.24), B.coat, 0, 0.12, 0.1));
  out.push(colored(box(0.13, 0.11, 0.17), B.belly, 0, 0.06, 0.28));            // snout
  out.push(colored(box(0.07, 0.05, 0.05), '#151515', 0, 0.1, 0.37));           // nose
  out.push(colored(box(0.04, 0.02, 0.09), '#ff6f9a', 0.025, 0.0, 0.33, 0.35));  // goofy tongue
  out.push(colored(box(0.05, 0.05, 0.02), '#ffffff', 0.055, 0.17, 0.22));
  out.push(colored(box(0.05, 0.05, 0.02), '#ffffff', -0.055, 0.17, 0.22));
  out.push(colored(box(0.025, 0.03, 0.02), '#111111', 0.05, 0.165, 0.232));
  out.push(colored(box(0.025, 0.03, 0.02), '#111111', -0.06, 0.165, 0.232));
  const floppy = B.name !== 'corgi';
  if (floppy) {
    out.push(colored(box(0.04, 0.14, 0.09), B.ear, 0.125, 0.14, 0.06, 0, 0, 0.25));
    out.push(colored(box(0.04, 0.14, 0.09), B.ear, -0.125, 0.14, 0.06, 0, 0, -0.25));
  } else {
    out.push(colored(new THREE.ConeGeometry(0.06, 0.16, 4), B.ear, 0.07, 0.29, 0.07, 0, Math.PI / 4, -0.2));
    out.push(colored(new THREE.ConeGeometry(0.06, 0.16, 4), B.ear, -0.07, 0.29, 0.07, 0, Math.PI / 4, 0.2));
  }
}
function buildLeg(B, out) {
  const L = B.leg;
  out.push(colored(box(0.085, L, 0.085), B.coat, 0, -L / 2 + 0.02, 0));
  out.push(colored(box(0.1, 0.06, 0.13), B.belly, 0, -L + 0.01, 0.02));          // paw
}
function buildTail(B, out) {
  out.push(colored(box(0.05, 0.22, 0.05), B.coat, 0, 0.1, 0));
  out.push(colored(box(0.055, 0.06, 0.055), B.belly, 0, 0.22, 0));
}

function merge(list) {
  const g = mergeGeometries(list, false);
  for (const x of list) x.dispose();
  g.computeBoundingSphere();
  return g;
}

/** Cached geometries for one breed (shared; never dispose). */
export function dogGeometries(breed) {
  const b = ((breed | 0) % BREEDS.length + BREEDS.length) % BREEDS.length;
  let e = _geo.get(b);
  if (e) return e;
  const B = BREEDS[b];
  const t = [], h = [], l = [], tl = [];
  buildTorso(B, t); buildHead(B, h); buildLeg(B, l); buildTail(B, tl);
  const torso = merge(t.map((g) => g.clone()));
  const head = merge(h.map((g) => g.clone()));
  // full = torso + head at rest (neck offset)
  const hf = h.map((g) => { const c = g.clone(); c.translate(0, 0.1, 0.29); return c; }); // unscaled neck offset
  const full = merge([...t, ...hf]);
  for (const g of h) g.dispose();
  e = { torso, head, full, leg: merge(l), tail: merge(tl) };
  for (const k in e) { e[k].scale(S, S, S); e[k].computeBoundingSphere(); }
  _geo.set(b, e);
  return e;
}

// ------------------------------------------------------------------ dog ragdoll
const IMPACT_THRESHOLD = 60;
const GRACE_GROUPS = groups(G.RAGDOLL, G.STATIC | G.PROP | G.RAGDOLL);
const FIXED_DT = 1 / 60;
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _q0 = new THREE.Quaternion();
const _tailQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.9);

// FIX-HITCH2 — kit pool, same idea as Ragdoll.js: a disposed dog's 7 bodies (disabled) + colliders + 6 joints + meshes are
// re-used by the next dog of the same breed in the same physics world (the skeleton depends on the breed).
const DOG_KIT_MAX = 4;                 // free kits per breed and world
const _dogKits = new WeakMap();        // RAPIER.World -> kit[][] (index = breed)
const _Z3 = { x: 0, y: 0, z: 0 }, _LV = { x: 0, y: 0, z: 0 };
const _DEAD_OBJ = new THREE.Group();
export const dogPoolStats = { created: 0, reused: 0 };
const breedIndex = (breed) => ((breed | 0) % BREEDS.length + BREEDS.length) % BREEDS.length;
function dogKitPool(world, breed) {
  let m = _dogKits.get(world);
  if (!m) { m = BREEDS.map(() => []); _dogKits.set(world, m); }
  return m[breedIndex(breed)];
}
function deadBody(pos, quat) {
  const noop = () => {};
  const T = { x: pos.x, y: pos.y, z: pos.z }, R = { x: quat.x, y: quat.y, z: quat.z, w: quat.w };
  return {
    translation: () => ({ x: T.x, y: T.y, z: T.z }), rotation: () => ({ x: R.x, y: R.y, z: R.z, w: R.w }),
    linvel: () => ({ x: 0, y: 0, z: 0 }), angvel: () => ({ x: 0, y: 0, z: 0 }), mass: () => 0, isSleeping: () => true, isEnabled: () => false,
    numColliders: () => 0, applyImpulse: noop, applyTorqueImpulse: noop, applyImpulseAtPoint: noop, setLinvel: noop, setAngvel: noop,
    setTranslation: noop, setRotation: noop, wakeUp: noop, sleep: noop,
  };
}

export class DogRagdoll {
  /** FIX-HITCH2: pre-build `n` dog kits (round-robin over the breeds) for this physics world. */
  static prewarmPool(ctx, n = 4) {
    try {
      const tmp = [];
      for (let i = 0; i < n; i++) { const b = i % BREEDS.length; if (dogKitPool(ctx.physics.world, b).length + tmp.filter((d) => breedIndex(d.breed) === b).length < DOG_KIT_MAX) tmp.push(new DogRagdoll(ctx, { position: new THREE.Vector3(i * 3, -1010, 0), breed: b, ignoreCarsFor: 0 })); }
      for (const d of tmp) d.dispose();
    } catch (e) { console.error('[dog] prewarmPool', e); }
  }

  constructor(ctx, { position, quaternion = new THREE.Quaternion(), velocity = new THREE.Vector3(), angularVelocity = null, breed = 0, ignoreCarsFor = 0.35 } = {}) {
    this.ctx = ctx;
    this.isDog = true;
    this.breed = breed;
    this.disposed = false;
    const world = ctx.physics.world;
    const D = dogDims(breed), Gm = dogGeometries(breed), L = D.leg;
    const mat = characterMaterial();
    let kit = dogKitPool(world, breed).pop() || null;
    if (kit) dogPoolStats.reused++;
    else { kit = { fresh: true, bodies: [], colliders: [], uds: [], meshes: [], joints: {}, object: new THREE.Group(), missing: null, breed: breedIndex(breed) }; kit.object.name = 'dogRagdoll'; dogPoolStats.created++; }
    const reuse = !kit.fresh;
    this._kit = kit;
    this.object = kit.object;
    this.parts = []; this.byName = {}; this.bodies = []; this.colliders = []; this.joints = []; this.mass = 0;
    // name, parent, local offset of the joint in the parent frame, collider, mass, geometry, rest rotation
    const defs = [
      { name: 'torso', parent: null, off: [0, 0, 0], col: ['box', 0.15 * S, 0.13 * S, 0.3 * S, 0, 0, 0], mass: 18, geo: Gm.torso },
      { name: 'head', parent: 'torso', off: [0, D.neck.y, D.neck.z], col: ['ball', 0.13 * S, 0, 0.11 * S, 0.12 * S], mass: 4, geo: Gm.head },
      { name: 'legFL', parent: 'torso', off: [D.hipX, D.hipY, D.hipZ], col: ['cap', Math.max(0.02, L / 2 - 0.05 * S), 0.045 * S, 0, -L / 2, 0], mass: 1.8, geo: Gm.leg },
      { name: 'legFR', parent: 'torso', off: [-D.hipX, D.hipY, D.hipZ], col: ['cap', Math.max(0.02, L / 2 - 0.05 * S), 0.045 * S, 0, -L / 2, 0], mass: 1.8, geo: Gm.leg },
      { name: 'legRL', parent: 'torso', off: [D.hipX, D.hipY, -D.hipZ], col: ['cap', Math.max(0.02, L / 2 - 0.05 * S), 0.045 * S, 0, -L / 2, 0], mass: 1.8, geo: Gm.leg },
      { name: 'legRR', parent: 'torso', off: [-D.hipX, D.hipY, -D.hipZ], col: ['cap', Math.max(0.02, L / 2 - 0.05 * S), 0.045 * S, 0, -L / 2, 0], mass: 1.8, geo: Gm.leg },
      { name: 'tail', parent: 'torso', off: [0, D.tail.y, D.tail.z], col: ['cap', 0.09 * S, 0.03 * S, 0, 0.11 * S, 0], mass: 0.5, geo: Gm.tail, rest: _tailQ },
    ];
    const startGroups = ignoreCarsFor > 0 ? GRACE_GROUPS : DEFAULT_GROUPS.ragdoll;
    const av = angularVelocity;
    for (let di = 0; di < defs.length; di++) {
      const d = defs[di];
      _v2.set(d.off[0], d.off[1], d.off[2]).applyQuaternion(quaternion);
      _v.copy(_v2).add(position);
      _qa.copy(quaternion); if (d.rest) _qa.multiply(d.rest);
      let lvx = velocity.x, lvy = velocity.y, lvz = velocity.z;
      if (av) { lvx += av.y * _v2.z - av.z * _v2.y; lvy += av.z * _v2.x - av.x * _v2.z; lvz += av.x * _v2.y - av.y * _v2.x; }
      let body, col, ud, mesh;
      if (reuse) {
        body = kit.bodies[di]; col = kit.colliders[di]; ud = kit.uds[di]; mesh = kit.meshes[di];
        body.setTranslation(_v, false); body.setRotation(_qa, false);
        _LV.x = lvx; _LV.y = lvy; _LV.z = lvz;
        body.setLinvel(_LV, false); body.setAngvel(av || _Z3, false);
        body.setEnabled(true); body.wakeUp();
        col.setCollisionGroups(startGroups);
        ud.ref = this;
        mesh.castShadow = true; mesh.visible = true;
      } else {
        const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(_v.x, _v.y, _v.z).setRotation({ x: _qa.x, y: _qa.y, z: _qa.z, w: _qa.w })
          .setLinvel(lvx, lvy, lvz).setLinearDamping(0.05).setAngularDamping(d.name === 'torso' ? 0.6 : 1.2).setCcdEnabled(d.name === 'torso').setCanSleep(true);
        if (av) bd.setAngvel({ x: av.x, y: av.y, z: av.z });
        body = world.createRigidBody(bd);
        const c = d.col;
        let cd;
        if (c[0] === 'box') cd = RAPIER.ColliderDesc.cuboid(c[1], c[2], c[3]).setTranslation(c[4], c[5], c[6]);
        else if (c[0] === 'ball') cd = RAPIER.ColliderDesc.ball(c[1]).setTranslation(c[2], c[3], c[4]);
        else cd = RAPIER.ColliderDesc.capsule(c[1], c[2]).setTranslation(c[3], c[4], c[5]);
        cd.setMass(d.mass).setFriction(0.8).setRestitution(0.2).setCollisionGroups(startGroups);
        col = world.createCollider(cd, body);
        ud = { kind: 'ragdoll', ref: this, material: 'flesh', part: d.name };
        mesh = new THREE.Mesh(d.geo, mat); mesh.castShadow = true; mesh.name = d.name;
        kit.bodies.push(body); kit.colliders.push(col); kit.uds.push(ud); kit.meshes.push(mesh);
      }
      ctx.physics.register(col, ud);
      if (mesh.parent !== this.object) this.object.add(mesh);
      mesh.position.copy(_v); mesh.quaternion.copy(_qa);
      const p = { name: d.name, body, mesh, mass: d.mass, collider: col, pv: new Float32Array(3), tf: new Float32Array(14) };
      p.pv[0] = lvx; p.pv[1] = lvy; p.pv[2] = lvz;
      p.tf[0] = p.tf[7] = _v.x; p.tf[1] = p.tf[8] = _v.y; p.tf[2] = p.tf[9] = _v.z;
      p.tf[3] = p.tf[10] = _qa.x; p.tf[4] = p.tf[11] = _qa.y; p.tf[5] = p.tf[12] = _qa.z; p.tf[6] = p.tf[13] = _qa.w;
      this.parts.push(p); this.byName[d.name] = p; this.bodies.push(body); this.colliders.push(col); this.mass += d.mass;
      if (d.parent) {
        let rec = reuse && !(kit.missing && kit.missing.has(d.name)) ? kit.joints[d.name] : null;
        if (!rec) {
          const parent = this.byName[d.parent];
          // anchor2: the child's frame origin is the joint, but the tail's rest rotation is part of its frame
          const jd = RAPIER.JointData.spherical({ x: d.off[0], y: d.off[1], z: d.off[2] }, { x: 0, y: 0, z: 0 });
          const joint = world.createImpulseJoint(jd, parent.body, body, true);
          try { joint.setContactsEnabled(false); } catch {}
          rec = { joint, kind: 'sph', name: d.name };
          kit.joints[d.name] = rec;
        }
        this.joints.push(rec);
      }
    }
    kit.missing = null; kit.fresh = false;
    this.pelvis = this.torso = this.byName.torso.body;
    this.head = this.byName.head.body;
    this.position = new THREE.Vector3().copy(position);
    this.velocity = new THREE.Vector3().copy(velocity);
    this.restTime = 0; this.age = 0; this._graceLeft = ignoreCarsFor; this._graceOn = ignoreCarsFor > 0;
    this._sinceFixed = 0; this._fixedCalls = 0; this._g = ctx.physics.gravityY ?? -12.26;
    this.lastImpulse = 0; this.lastImpactPoint = new THREE.Vector3(); this.impactPending = 0;
    ctx.scene.add(this.object);
    // (meshes already sit at the spawn pose)
  }

  fixedUpdate(dt) {
    if (this.disposed) return;
    try {
      this.age += dt; this._sinceFixed = 0; this._fixedCalls++;
      let sx = 0, sy = 0, sz = 0;
      const gdv = this._g * dt;
      for (let i = 0; i < this.parts.length; i++) {
        const p = this.parts[i];
        const v = p.body.linvel();
        const dx = v.x - p.pv[0], dy = v.y - p.pv[1] - gdv, dz = v.z - p.pv[2];
        p.pv[0] = v.x; p.pv[1] = v.y; p.pv[2] = v.z;
        sx += dx * p.mass; sy += dy * p.mass; sz += dz * p.mass;
        const tf = p.tf, t = p.body.translation(), r = p.body.rotation();
        for (let k = 0; k < 7; k++) tf[k] = tf[k + 7];
        tf[7] = t.x; tf[8] = t.y; tf[9] = t.z; tf[10] = r.x; tf[11] = r.y; tf[12] = r.z; tf[13] = r.w;
      }
      const total = Math.sqrt(sx * sx + sy * sy + sz * sz);
      this.lastImpulse = total;
      if (total > IMPACT_THRESHOLD && this.age > 0.05) {
        const t = this.torso.translation();
        this.lastImpactPoint.set(t.x, t.y, t.z);
        this.impactPending = Math.max(this.impactPending, total);
      }
      const tv = this.byName.torso.pv;
      this.velocity.set(tv[0], tv[1], tv[2]);
      this.restTime = this.velocity.lengthSq() < 0.3 ? this.restTime + dt : 0;
      if (this._graceOn) {
        this._graceLeft -= dt;
        if (this._graceLeft <= 0) { this._graceOn = false; for (const c of this.colliders) { try { c.setCollisionGroups(DEFAULT_GROUPS.ragdoll); } catch {} } }
      }
    } catch (e) { console.error('[dog] fixedUpdate', e); }
  }

  update(dt) {
    if (this.disposed) return;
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
        const t = p.body.translation(), r = p.body.rotation();
        p.mesh.position.set(t.x, t.y, t.z); p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      }
    }
    this.position.copy(this.byName.torso.mesh.position);
  }

  applyImpulse(imp, point = null) {
    if (this.disposed || !imp) return;
    for (const p of this.parts) { const f = p.mass / this.mass; p.body.applyImpulse({ x: imp.x * f, y: imp.y * f, z: imp.z * f }, true); }
    if (point) this.torso.applyImpulseAtPoint({ x: imp.x * 0.1, y: imp.y * 0.1, z: imp.z * 0.1 }, { x: point.x, y: point.y, z: point.z }, true);
    this.restTime = 0;
  }
  setVelocity(v) { for (const p of this.parts) { p.body.setLinvel({ x: v.x, y: v.y, z: v.z }, true); p.pv[0] = v.x; p.pv[1] = v.y; p.pv[2] = v.z; } this.velocity.copy(v); this.restTime = 0; }

  /** Dogs have passive joints already: a "break" just gives the limb a sick twist. */
  breakLimb(name, bend = 1) {
    const p = this.byName[name]; if (!p || this.disposed) return false;
    p.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * 0.6 * bend, y: (Math.random() - 0.5) * 0.4, z: (Math.random() - 0.5) * 0.6 * bend }, true);
    (this.broken || (this.broken = new Set())).add(name);
    return true;
  }
  /** Remove the joint holding `name`; the part keeps simulating as loose debris. Returns the part or null. */
  detachLimb(name) {
    const i = this.joints.findIndex((j) => j.name === name);
    if (i < 0 || this.disposed) return null;
    const j = this.joints[i];
    this.joints.splice(i, 1);
    try { this.ctx.physics.world.removeImpulseJoint(j.joint, true); } catch (e) { console.error('[dog] detach', e); }
    if (this._kit) (this._kit.missing || (this._kit.missing = new Set())).add(name);
    (this.detached || (this.detached = new Set())).add(name);
    return this.byName[name];
  }
  get isResting() { return this.restTime > 1.2; }
  getPosition() { return this.position; }
  getVelocity() { return this.velocity; }

  /** FIX-HITCH2: stop simulating (bodies disabled) until dispose() (deferred corpse bake). */
  halt() {
    if (this.disposed || this._halted) return;
    this._halted = true;
    for (const b of this.bodies) { try { b.setEnabled(false); } catch {} }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const ph = this.ctx.physics;
    for (const c of this.colliders) { try { ph.unregister(c); } catch {} }
    this.ctx.scene.remove(this.object);
    // FIX-HITCH2: back to the breed's kit pool unless a mesh was taken away or the pool is full
    const kit = this._kit;
    let pooled = false;
    if (kit) {
      const pool = dogKitPool(ph.world, kit.breed);
      let intact = pool.length < DOG_KIT_MAX;
      for (let i = 0; intact && i < this.parts.length; i++) if (this.parts[i].mesh.parent !== this.object) intact = false;
      if (intact) { try { for (const b of this.bodies) b.setEnabled(false); pool.push(kit); pooled = true; } catch { pooled = false; } }
    }
    if (!pooled) {
      for (const b of this.bodies) { try { ph.removeBody(b); } catch {} }
      this.object.clear();
    }
    const t = this.byName.torso, h = this.byName.head;
    if (t && h) { this.pelvis = this.torso = deadBody(t.mesh.position, t.mesh.quaternion); this.head = deadBody(h.mesh.position, h.mesh.quaternion); }
    this._kit = null; this.object = _DEAD_OBJ;
    this.parts = []; this.bodies = []; this.colliders = []; this.joints = []; this.byName = {};
  }
}
