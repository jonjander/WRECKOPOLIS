// BLOOD MODE: the living crowd — low-poly people (same baked parts as the ragdoll, src/ragdoll/character.js) and dogs
// (src/blood/dog.js) walking the sidewalks and crossing the road. Purely kinematic + instanced (no physics bodies):
// one InstancedMesh per (person type, body part) and per (dog breed, part), ~57 draws total however many walk.
//
//   const crowd = new WalkerCrowd({scene, track, seed, quality})
//   crowd.update(dt, T, camPos, cars)   T = shared event clock (s); spawns/despawns, reactions, animation, instance upload
//   crowd.walkers / crowd.count          pool (only [0, count) are alive), walker fields: x, y, z, yaw, vx, vz, kind, ...
//   crowd.kill(w)                        remove a walker (it becomes a ragdoll); returns nothing
//   crowd.panic(x, z, radius)            everyone nearby runs away screaming
//   crowd.clear() / crowd.dispose()
//
// Determinism: crossing schedules and sidewalk walkers are pure functions of (event seed, T) via hash3(), so peers see
// roughly the same crowd. Reactions to cars are local (cosmetic), like props.
import * as THREE from 'three';
import { createCharacterParts, characterMaterial, DIMS, STYLE_COUNT } from '../ragdoll/character.js';
import { dogGeometries, dogDims, DOG_BREEDS } from './dog.js';

export function hash3(a, b, c) {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35) ^ Math.imul((c | 0) + 0x27d4eb2f, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// variant = style + STYLE_COUNT * skin (styles: 0 mullet, 2 80s dudette, 3 baldy+headband, 4 backwards cap, 5 punk; 1 = racer helmet: skipped)
const PERSON_LOOKS = [
  { variant: 0 + STYLE_COUNT * 0, shirt: '#ff3b3b' },
  { variant: 2 + STYLE_COUNT * 2, shirt: '#2bb3ff' },
  { variant: 3 + STYLE_COUNT * 1, shirt: '#ffd21a' },
  { variant: 4 + STYLE_COUNT * 3, shirt: '#38d16a' },
  { variant: 5 + STYLE_COUNT * 0, shirt: '#ff7ad9' },
  { variant: 2 + STYLE_COUNT * 0, shirt: '#8a5cff' },
];
const PERSON_TYPES = PERSON_LOOKS.length;
const PART_KEYS = ['pelvis', 'torso', 'head', 'upperArm', 'lowerArm', 'upperLeg', 'lowerLeg'];
const PAIRED = { upperArm: true, lowerArm: true, upperLeg: true, lowerLeg: true };
const QUALITY = { high: { max: 84, side: 1 / 7 }, medium: { max: 56, side: 1 / 11 }, low: { max: 30, side: 1 / 22 } };
const R_SPAWN = 130, R_DESPAWN = 150;

const S_WALK = 0, S_ALARM = 1, S_RUN = 2, S_DIVE = 3, S_DOWN = 4, S_GETUP = 5;
export const WALKER_STATES = { S_WALK, S_ALARM, S_RUN, S_DIVE, S_DOWN, S_GETUP };

const _m = new THREE.Matrix4(), _root = new THREE.Matrix4(), _pel = new THREE.Matrix4(), _tor = new THREE.Matrix4();
const _ua = new THREE.Matrix4(), _ul = new THREE.Matrix4(), _out = new THREE.Matrix4();
const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);
const D = DIMS;

function local(out, x, y, z, rx, ry, rz) {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  return out.compose(_p.set(x, y, z), _q, _one);
}
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
function angLerp(a, b, k) { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return a + d * k; }

export class WalkerCrowd {
  constructor({ scene, track, seed = 1, quality = 'high' }) {
    this.scene = scene;
    this.track = track;
    this.seed = (seed | 0) || 1;
    this.Q = QUALITY[quality] || QUALITY.high;
    this.max = this.Q.max;
    this.group = new THREE.Group(); this.group.name = 'blood:walkers';
    scene.add(this.group);
    // ---- path tables
    const P = track.path, S = P.samples, n = S.length;
    this.n = n; this.len = P.length; this.ds = P.length / n;
    this.sx = new Float32Array(n); this.sy = new Float32Array(n); this.sz = new Float32Array(n);
    this.tx = new Float32Array(n); this.tz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = S[i]; this.sx[i] = s.position.x; this.sy[i] = s.position.y; this.sz[i] = s.position.z;
      const tl = Math.hypot(s.tangent.x, s.tangent.z) || 1; this.tx[i] = s.tangent.x / tl; this.tz[i] = s.tangent.z / tl;
    }
    this.hw = track.hw ?? (track.width || 18) / 2;
    this.sw = track.sw ?? 4.5;
    const bo = track.barrierOffset;
    this.boL = bo?.L || null; this.boR = bo?.R || null;
    // ---- person types / dog breeds (deterministic from seed)
    // fixed set (not seeded): the baked part geometries are cached for the whole session, so every event reuses them
    this.types = PERSON_LOOKS;
    this._buildMeshes();
    // ---- walkers pool
    this.walkers = [];
    for (let i = 0; i < this.max; i++) this.walkers.push(this._newWalker());
    this.count = 0;
    this._buildCrossings();
    this._buildSidewalk();
    this._frame = 0;
    this.spawnedTotal = 0;
  }

  _newWalker() {
    return {
      id: 0, kind: 'person', type: 0, mode: 0 /* 0 side, 1 cross */, state: S_WALK, stateT: 0,
      x: 0, y: 0, z: 0, vx: 0, vz: 0, yaw: 0, speed: 1.3, phase: 0, ref: 0, lat: 0,
      // cross: direction across, lateral target; side: along-direction sign and lateral target
      dx: 0, dz: 0, latTarget: 0, sdir: 1, crossIdx: -1, sideIdx: -1, onRoad: false, jay: false,
      alert: 0.5, threatX: 0, threatZ: 0, runX: 0, runZ: 0, look: 0, zig: 0, free: false, panic: 0, scream: false,
      diveH: 0, pitch: 0, slot: 0, seed: 0, groupLead: false, idle: false, cheer: 0,
    };
  }

  _buildMeshes() {
    const mat = characterMaterial();
    const cap = this.max;
    const mk = (geo, n) => {
      const im = new THREE.InstancedMesh(geo, mat, n);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false; im.castShadow = true; im.receiveShadow = false; im.count = 0; im.visible = false;
      im.name = 'blood:walker';
      this.group.add(im);
      return im;
    };
    this.personIM = this.types.map((t) => {
      const { parts } = createCharacterParts({ shirtColor: t.shirt, variant: t.variant });
      const o = {};
      for (const k of PART_KEYS) {
        const src = parts[k] || parts[k + 'L'];
        o[k] = mk(src.geometry, PAIRED[k] ? cap * 2 : cap);
        if (k === 'head' || k === 'upperArm' || k === 'lowerArm') o[k].castShadow = false; // body + legs carry the shadow
      }
      return o;
    });
    this.dogIM = [];
    for (let b = 0; b < DOG_BREEDS; b++) {
      const g = dogGeometries(b);
      this.dogIM.push({ full: mk(g.full, cap), leg: mk(g.leg, cap * 4), tail: mk(g.tail, cap) });
      this.dogIM[b].tail.castShadow = false;
    }
    // leashes: one LineSegments for every dog walker pair
    this.leashPos = new Float32Array(cap * 6);
    const lg = new THREE.BufferGeometry();
    this.leashAttr = new THREE.BufferAttribute(this.leashPos, 3).setUsage(THREE.DynamicDrawUsage);
    lg.setAttribute('position', this.leashAttr); lg.setDrawRange(0, 0);
    this.leashMat = new THREE.LineBasicMaterial({ color: 0x8a1020 });
    this.leash = new THREE.LineSegments(lg, this.leashMat); this.leash.frustumCulled = false; this.leash.name = 'blood:leashes';
    this.group.add(this.leash);
    this._allIM = [];
    for (const o of this.personIM) for (const k of PART_KEYS) this._allIM.push(o[k]);
    for (const o of this.dogIM) this._allIM.push(o.full, o.leg, o.tail);
  }

  // ------------------------------------------------------------------ population plans
  _buildCrossings() {
    const tr = this.track, n = this.n, list = [];
    const add = (i, jay) => {
      i = ((i % n) + n) % n;
      for (const c of list) { let d = Math.abs(c.idx - i); d = Math.min(d, n - d); if (d * this.ds < 40) return; }
      const k = list.length;
      list.push({
        idx: i, jay, rx: -this.tz[i], rz: this.tx[i],
        period: jay ? 5 + 4 * hash3(this.seed, 11, k) : 3 + 2.5 * hash3(this.seed, 11, k),
        nextK: null, active: false,
      });
    };
    const avoidStart = (i) => { const d = Math.min(i, n - i) * this.ds; return d < 70; };
    const nearJump = (i) => { const t = i / n; return (tr.jumps || []).some((j) => t > j.t0 - 0.02 && t < j.t1 + 0.02); };
    if (Array.isArray(tr.crossings) && tr.crossings.length) {
      for (const c of tr.crossings) {
        let i = c.t !== undefined ? Math.round(c.t * n) : null;
        if (i === null && c.position) { const cl = tr.path.getClosest(c.position); i = Math.round(cl.t * n); }
        if (i !== null && !avoidStart(i)) add(i, !!c.jaywalk);
      }
    } else if (Array.isArray(tr._crossings)) {
      for (const i of tr._crossings) if (!avoidStart(i)) add(i, false);
    }
    // jaywalking spots on straights (seeded)
    const S = tr.path.samples;
    let i = Math.floor(hash3(this.seed, 12, 0) * 40) + 20, k = 0;
    while (i < n - 10) {
      let ok = !avoidStart(i) && !nearJump(i);
      for (let q = -6; q <= 6 && ok; q += 3) if (S[(i + q + n) % n].curvature > 0.012) ok = false;
      if (ok) add(i, true);
      i += Math.round((60 + 70 * hash3(this.seed, 13, k++)) / this.ds);
    }
    this.crossings = list;
  }

  _buildSidewalk() {
    const N = this.sw >= 2 ? Math.round(this.len * this.Q.side) : 0;
    const L = [];
    for (let i = 0; i < N; i++) {
      const h = (k) => hash3(this.seed, 300 + i, k);
      const side = h(1) < 0.5 ? -1 : 1;
      L.push({
        s0: h(0) * this.len, lat: side * (this.hw + 0.9 + h(2) * Math.max(0.2, this.sw - 1.8)), speed: h(8) < 0.3 ? 0 : 0.9 + h(3) * 0.6,
        sdir: h(4) < 0.5 ? -1 : 1, dog: h(5) < 0.16, type: Math.floor(h(6) * PERSON_TYPES), breed: Math.floor(h(7) * DOG_BREEDS),
        walker: null, suppressUntil: -1e9, leash: -1,
      });
      const e = L[L.length - 1];
      if (e.dog && h(9) < 0.55) { // dog walker: owner strolls right next to the dog, same pace
        if (e.speed === 0) e.speed = 0.9 + h(3) * 0.5;
        e.leash = L.length;
        L.push({ s0: e.s0 - e.sdir * 1.1, lat: e.lat + Math.sign(e.lat) * 0.7, speed: e.speed, sdir: e.sdir, dog: false, type: Math.floor(h(10) * PERSON_TYPES), breed: 0, walker: null, suppressUntil: -1e9, leash: L.length - 1, owner: true });
      }
    }
    this.side = L;
  }

  // ------------------------------------------------------------------ helpers
  _sampleIdx(s) { let i = Math.floor(s / this.ds) % this.n; if (i < 0) i += this.n; return i; }

  /** Update w.ref (nearest sample, local search), w.lat, clamp inside the barriers, set w.y. */
  _ground(w) {
    const n = this.n, sx = this.sx, sz = this.sz;
    let best = w.ref, bd = Infinity;
    for (let k = -2; k <= 2; k++) {
      const i = (w.ref + k + n) % n;
      const dx = w.x - sx[i], dz = w.z - sz[i], d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    w.ref = best;
    const rx = -this.tz[best], rz = this.tx[best];
    let lat = (w.x - sx[best]) * rx + (w.z - sz[best]) * rz;
    const lim = lat < 0 ? (this.boL ? this.boL[best] : this.hw + this.sw) - 0.7 : (this.boR ? this.boR[best] : this.hw + this.sw) - 0.7;
    if (Math.abs(lat) > lim) { const c = Math.sign(lat) * lim - lat; w.x += rx * c; w.z += rz * c; lat += c; }
    w.lat = lat;
    const a = Math.abs(lat), hw = this.hw;
    w.onRoad = a < hw;
    w.y = sx.length ? this.sy[best] + (a <= hw ? 0 : a <= hw + 0.35 ? 0.16 * (a - hw) / 0.35 : 0.16) : 0;
  }

  _alloc() {
    if (this.count >= this.max) return null;
    const w = this.walkers[this.count++];
    w.state = S_WALK; w.stateT = 0; w.free = false; w.panic = 0; w.scream = false; w.pitch = 0; w.diveH = 0; w.look = 0;
    w.crossIdx = -1; w.sideIdx = -1; w.zig = 0; w.groupLead = false; w.idle = false; w.cheer = 0;
    this.spawnedTotal++;
    return w;
  }

  _release(idx) {
    const w = this.walkers[idx];
    if (w.sideIdx >= 0) { const sp = this.side[w.sideIdx]; if (sp.walker === w) { sp.walker = null; if (w.free) sp.suppressUntil = this._T + 45; } }
    const last = this.count - 1;
    if (idx !== last) { this.walkers[idx] = this.walkers[last]; this.walkers[last] = w; }
    this.count--;
  }

  kill(w) {
    const idx = this.walkers.indexOf(w);
    if (idx < 0 || idx >= this.count) return;
    if (w.sideIdx >= 0) { const sp = this.side[w.sideIdx]; sp.suppressUntil = this._T + 60; }
    this._release(idx);
  }

  clear() {
    while (this.count > 0) this._release(this.count - 1);
    for (const c of this.crossings) { c.active = false; c.nextK = null; }
  }

  panic(x, z, radius) {
    const r2 = radius * radius;
    for (let i = 0; i < this.count; i++) {
      const w = this.walkers[i];
      const dx = w.x - x, dz = w.z - z, d2 = dx * dx + dz * dz;
      if (d2 > r2 || w.state === S_DIVE || w.state === S_DOWN) continue;
      const d = Math.sqrt(d2) || 1;
      w.runX = dx / d; w.runZ = dz / d;
      w.state = S_RUN; w.stateT = 3 + w.alert * 2; w.panic = 1; w.free = true;
      w.scream = w.kind === 'person';
    }
  }

  // ------------------------------------------------------------------ spawning
  _spawnCrossing(c, ci, k, T) {
    const h = (q) => hash3(this.seed + ci * 7919, k + 100000, q);
    if (h(0) > (c.jay ? 0.78 : 0.9)) return;
    const n = Math.min(h(1) < 0.14 ? 3 : h(1) < 0.3 ? 2 : 1, this.max - this.count);
    const t0 = (k + h(2) * 0.6) * c.period;
    const dir = h(3) < 0.5 ? 1 : -1;
    const start = this.hw + 1.6, total = start * 2;
    for (let g = 0; g < n; g++) {
      const dog = h(10 + g) < 0.26;
      const speed = dog ? 2.0 + h(20 + g) * 1.4 : (h(20 + g) < 0.1 ? 2.6 : 1.0 + h(30 + g) * 0.5);
      const tStart = t0 + g * 0.5;
      const u = (T - tStart) * speed;
      if (u < 0 || u > total + 3) continue;
      const w = this._alloc(); if (!w) return;
      w.kind = dog ? 'dog' : 'person';
      w.type = dog ? Math.floor(h(40 + g) * DOG_BREEDS) : Math.floor(h(40 + g) * PERSON_TYPES);
      w.mode = 1; w.crossIdx = ci; w.jay = c.jay; w.speed = speed;
      w.dx = c.rx * dir; w.dz = c.rz * dir;
      const along = (h(50 + g) - 0.5) * (c.jay ? 3 : 2.4) + g * 0.9;
      const i = c.idx;
      w.x = this.sx[i] + this.tx[i] * along + w.dx * (u - start);
      w.z = this.sz[i] + this.tz[i] * along + w.dz * (u - start);
      w.ref = i; w.latTarget = dir * start; w.sdir = h(60 + g) < 0.5 ? -1 : 1;
      w.alert = h(70 + g); w.phase = h(80 + g) * 6.28; w.seed = (h(90 + g) * 1e6) | 0;
      w.yaw = Math.atan2(w.dx, w.dz);
      w.vx = w.dx * speed; w.vz = w.dz * speed;
      this._ground(w);
    }
  }

  _spawnSide(i, sp, T) {
    const w = this._alloc(); if (!w) return;
    w.kind = sp.dog ? 'dog' : 'person'; w.type = sp.dog ? sp.breed : sp.type;
    w.mode = 0; w.sideIdx = i; w.speed = sp.speed * (sp.dog && sp.leash < 0 ? 1.6 : 1); w.sdir = sp.sdir; w.latTarget = sp.lat;
    w.idle = sp.speed === 0;
    let s = (sp.s0 + sp.sdir * sp.speed * T) % this.len; if (s < 0) s += this.len;
    const k = this._sampleIdx(s);
    w.x = this.sx[k] - this.tz[k] * sp.lat; w.z = this.sz[k] + this.tx[k] * sp.lat; w.ref = k;
    w.alert = hash3(this.seed, 400 + i, 1); w.phase = hash3(this.seed, 400 + i, 2) * 6.28; w.seed = i;
    w.yaw = w.idle ? Math.atan2(this.tz[k] * Math.sign(sp.lat), -this.tx[k] * Math.sign(sp.lat)) + (hash3(this.seed, 400 + i, 3) - 0.5) * 1.2 : Math.atan2(this.tx[k] * w.sdir, this.tz[k] * w.sdir);
    w.vx = 0; w.vz = 0;
    this._ground(w);
    sp.walker = w;
  }

  _populate(T, cam) {
    const allowCross = this.allowCross !== false;
    const cx = cam.x, cz = cam.z, R2 = R_SPAWN * R_SPAWN, RD2 = R_DESPAWN * R_DESPAWN;
    // despawn far walkers (and crossers that are long done)
    for (let i = this.count - 1; i >= 0; i--) {
      const w = this.walkers[i];
      const dx = w.x - cx, dz = w.z - cz;
      if (dx * dx + dz * dz > RD2) this._release(i);
    }
    // crossings (priority)
    for (let ci = 0; ci < this.crossings.length; ci++) {
      const c = this.crossings[ci], i = c.idx;
      const dx = this.sx[i] - cx, dz = this.sz[i] - cz;
      const near = allowCross && dx * dx + dz * dz < R2;
      if (!near) { c.active = false; c.nextK = null; continue; }
      if (!c.active) { c.active = true; c.nextK = Math.floor(T / c.period) - Math.ceil(30 / c.period); }
      let guard = 0;
      while ((c.nextK + 0.6) * c.period <= T && guard++ < 16) {
        if (this.count >= this.max) this._evictFarthestSide(cx, cz);
        this._spawnCrossing(c, ci, c.nextK, T);
        c.nextK++;
      }
    }
    // sidewalk walkers (analytic positions)
    const sxA = this.sx, szA = this.sz;
    for (let i = 0; i < this.side.length; i++) {
      const sp = this.side[i];
      if (sp.walker || sp.suppressUntil > T || this.count >= this.max) continue;
      let s = (sp.s0 + sp.sdir * sp.speed * T) % this.len; if (s < 0) s += this.len;
      const k = this._sampleIdx(s);
      const dx = sxA[k] - cx, dz = szA[k] - cz;
      if (dx * dx + dz * dz < R2) this._spawnSide(i, sp, T);
    }
  }

  _evictFarthestSide(cx, cz) {
    let bi = -1, bd = -1;
    for (let i = 0; i < this.count; i++) {
      const w = this.walkers[i]; if (w.mode !== 0) continue;
      const d = (w.x - cx) ** 2 + (w.z - cz) ** 2;
      if (d > bd) { bd = d; bi = i; }
    }
    if (bi >= 0) this._release(bi);
  }

  // ------------------------------------------------------------------ behaviour
  _think(w, cars, dt) {
    // threat detection: a fast car heading at us
    if (w.state !== S_WALK && w.state !== S_RUN) return;
    let threat = null, tBest = 9;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i], v = car.velocity; if (!v) continue;
      const dx = w.x - car.position.x, dz = w.z - car.position.z;
      const d2 = dx * dx + dz * dz; if (d2 > 2500) continue;
      const sp = Math.sqrt(v.x * v.x + v.z * v.z); if (sp < 7) continue;
      const ahead = (dx * v.x + dz * v.z) / sp; if (ahead < -1) continue;
      const lateral = Math.abs(dx * v.z - dz * v.x) / sp;
      if (lateral > 4.2) continue;
      const tti = ahead / sp;
      if (tti < tBest) { tBest = tti; threat = car; }
    }
    if (w.idle && w.kind === 'person' && !threat) {
      for (let i = 0; i < cars.length; i++) { const p = cars[i].position; if ((p.x - w.x) ** 2 + (p.z - w.z) ** 2 < 300) { w.cheer = 1.2; break; } }
    }
    if (!threat || tBest > 1.7) return;
    if (w.state === S_RUN && w.panic > 0.5) return;
    if (w.alert < 0.18 && w.kind === 'person') return; // walkman on, eyes on the comic book: never sees it coming
    const v = threat.velocity, sp = Math.hypot(v.x, v.z) || 1;
    w.threatX = v.x / sp; w.threatZ = v.z / sp;
    // dodge side: away from the car's line
    const dx = w.x - threat.position.x, dz = w.z - threat.position.z;
    const cross = dx * w.threatZ - dz * w.threatX;
    const side = cross >= 0 ? 1 : -1;
    w.runX = w.threatZ * side; w.runZ = -w.threatX * side;
    w.free = true;
    w.state = S_ALARM;
    // low alertness = deer in the headlights (comedy: some react far too late)
    w.stateT = w.kind === 'dog' ? 0.08 + w.alert * 0.25 : 0.12 + (1 - w.alert) * 0.9;
  }

  _step(w, dt, T) {
    w.stateT -= dt;
    let tvx = 0, tvz = 0, anim = 1;
    switch (w.state) {
      case S_WALK: {
        if (w.mode === 1) {
          tvx = w.dx * w.speed; tvz = w.dz * w.speed;
          if (Math.sign(w.lat) === Math.sign(w.latTarget) && Math.abs(w.lat) >= Math.abs(w.latTarget)) {
            // reached the far sidewalk: become a sidewalk stroller
            w.mode = 0; w.latTarget = Math.sign(w.latTarget) * (this.hw + Math.min(this.sw * 0.5, 2.2));
          }
        } else if (w.idle) {
          tvx = 0; tvz = 0; anim = 0;
        } else {
          const r = w.ref, k = clamp((w.latTarget - w.lat) * 0.6, -0.8, 0.8);
          tvx = (this.tx[r] * w.sdir) * w.speed + (-this.tz[r]) * k; tvz = (this.tz[r] * w.sdir) * w.speed + this.tx[r] * k;
        }
        break;
      }
      case S_ALARM: tvx = 0; tvz = 0; anim = 0;
        if (w.stateT <= 0) {
          const dive = w.kind === 'person' && (w.alert > 0.35 ? (w.seed % 3) !== 0 : false);
          if (dive) { w.state = S_DIVE; w.stateT = 0.55; }
          else { w.state = S_RUN; w.stateT = 2.2 + w.alert * 1.5; w.panic = 1; w.scream = w.kind === 'person'; }
        }
        break;
      case S_RUN: {
        const sp = w.kind === 'dog' ? 8 : 5.2;
        let rx = w.runX, rz = w.runZ;
        if (w.kind === 'dog') { w.zig += dt * 9; const a = Math.sin(w.zig) * 0.9, c = Math.cos(a), s = Math.sin(a); const x = rx * c - rz * s; rz = rx * s + rz * c; rx = x; }
        tvx = rx * sp; tvz = rz * sp;
        if (w.stateT <= 0) { w.state = S_WALK; w.panic = 0; w.scream = false; w.mode = 0; w.idle = false; w.latTarget = Math.sign(w.lat || 1) * (this.hw + Math.min(this.sw * 0.5, 2.2)); w.sdir = (w.seed & 1) ? 1 : -1; }
        break;
      }
      case S_DIVE: {
        const f = 1 - clamp(w.stateT / 0.55, 0, 1);
        w.pitch = 1.45 * Math.min(1, f * 1.6);
        w.diveH = Math.sin(Math.PI * f) * 0.55;
        tvx = w.runX * 6.5; tvz = w.runZ * 6.5;
        if (w.stateT <= 0) { w.state = S_DOWN; w.stateT = 0.9 + w.alert; w.diveH = 0; }
        break;
      }
      case S_DOWN: tvx = 0; tvz = 0; anim = 0; w.pitch = 1.5;
        if (w.stateT <= 0) { w.state = S_GETUP; w.stateT = 0.45; }
        break;
      case S_GETUP: tvx = 0; tvz = 0; anim = 0; w.pitch = 1.5 * clamp(w.stateT / 0.45, 0, 1);
        if (w.stateT <= 0) { w.pitch = 0; w.state = S_RUN; w.stateT = 1.6; w.panic = 1; w.scream = false; }
        break;
    }
    const k = Math.min(1, dt * (w.state === S_DIVE ? 20 : 6));
    w.vx += (tvx - w.vx) * k; w.vz += (tvz - w.vz) * k;
    w.x += w.vx * dt; w.z += w.vz * dt;
    const spd = Math.hypot(w.vx, w.vz);
    if (w.state === S_DIVE || w.state === S_DOWN || w.state === S_GETUP) w.yaw = angLerp(w.yaw, Math.atan2(w.runX, w.runZ), Math.min(1, dt * 12));
    else if (w.state === S_ALARM) w.yaw = angLerp(w.yaw, Math.atan2(-w.threatX, -w.threatZ), Math.min(1, dt * 6));
    else if (spd > 0.3) w.yaw = angLerp(w.yaw, Math.atan2(w.vx, w.vz), Math.min(1, dt * 7));
    const rate = w.kind === 'dog' ? 9 : 5.2;
    w.phase += dt * anim * (spd * rate / (w.kind === 'dog' ? 2.2 : 1.6) + (anim ? 0.5 : 0));
    w.look = w.state === S_ALARM ? Math.min(1, w.look + dt * 6) : Math.max(0, w.look - dt * 3);
    if (w.cheer > 0) { w.cheer -= dt; w.phase += dt * 9; }
    else if (w.idle && w.state === S_WALK) w.phase += dt * 1.3;
    if (w.panic > 0 && w.state !== S_RUN) w.panic = Math.max(0, w.panic - dt);
  }

  // ------------------------------------------------------------------ per frame
  update(dt, T, camPos, cars) {
    this._T = T;
    this._frame++;
    if (!camPos) return;
    if ((this._frame & 7) === 1) this._populate(T, camPos);
    const ws = this.walkers;
    for (let i = 0; i < this.count; i++) {
      const w = ws[i];
      if (((this._frame + i) % 3) === 0) this._think(w, cars, dt);
      this._step(w, dt, T);
      this._ground(w);
    }
    this._render();
  }

  _render() {
    const typeCount = this._typeCount || (this._typeCount = new Int32Array(PERSON_TYPES));
    const dogCount = this._dogCount || (this._dogCount = new Int32Array(DOG_BREEDS));
    typeCount.fill(0); dogCount.fill(0);
    for (let i = 0; i < this.count; i++) {
      const w = this.walkers[i];
      if (w.kind === 'dog') this._poseDog(w, this.dogIM[w.type], dogCount[w.type]++);
      else this._posePerson(w, this.personIM[w.type], typeCount[w.type]++);
    }
    for (let t = 0; t < PERSON_TYPES; t++) {
      const o = this.personIM[t], c = typeCount[t];
      for (const k of PART_KEYS) {
        const im = o[k]; const cnt = PAIRED[k] ? c * 2 : c;
        im.count = cnt; im.visible = cnt > 0;
        if (cnt > 0) { im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, cnt * 16); im.instanceMatrix.needsUpdate = true; }
      }
    }
    this._renderLeashes();
    for (let b = 0; b < DOG_BREEDS; b++) {
      const o = this.dogIM[b], c = dogCount[b];
      const set = (im, cnt) => { im.count = cnt; im.visible = cnt > 0; if (cnt > 0) { im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, cnt * 16); im.instanceMatrix.needsUpdate = true; } };
      set(o.full, c); set(o.leg, c * 4); set(o.tail, c);
    }
  }

  _renderLeashes() {
    const P = this.leashPos; let n = 0;
    for (let i = 0; i < this.count; i++) {
      const d = this.walkers[i];
      if (d.kind !== 'dog' || d.sideIdx < 0 || d.free) continue;
      const sp = this.side[d.sideIdx]; if (!sp || sp.leash < 0) continue;
      const o = this.side[sp.leash].walker;
      if (!o || o.free || (o.x - d.x) ** 2 + (o.z - d.z) ** 2 > 9) continue;
      const Dd = dogDims(d.type), fy = Math.sin(d.yaw), fz = Math.cos(d.yaw);
      const oy = Math.sin(o.yaw), oz = Math.cos(o.yaw);
      // owner's right hand (character right = -X local) -> dog collar
      P[n++] = o.x - oz * 0.27 + oy * 0.12; P[n++] = o.y + 0.86; P[n++] = o.z + oy * 0.27 + oz * 0.12;
      P[n++] = d.x + fy * 0.3; P[n++] = d.y + Dd.bodyY + 0.12; P[n++] = d.z + fz * 0.3;
    }
    this.leash.geometry.setDrawRange(0, n / 3);
    if (n) { this.leashAttr.clearUpdateRanges(); this.leashAttr.addUpdateRange(0, n); this.leashAttr.needsUpdate = true; }
  }

  /** Pelvis world transform of a walker (for spawning the matching ragdoll). */
  pelvisTransform(w, outPos, outQuat) {
    if (w.kind === 'dog') {
      const Dd = dogDims(w.type);
      outPos.set(w.x, w.y + Dd.bodyY + w.diveH, w.z);
      outQuat.setFromEuler(_e.set(0, w.yaw, 0, 'YXZ'));
      return;
    }
    local(_root, w.x, w.y + w.diveH, w.z, 0, w.yaw, 0);
    local(_m, 0, D.hipHeight * (1 - w.pitch / 1.5 * 0.68) + this._bob(w), 0, w.pitch, 0, 0);
    _pel.multiplyMatrices(_root, _m);
    _pel.decompose(outPos, outQuat, _p);
  }

  _bob(w) { return w.state === S_WALK || w.state === S_RUN ? Math.abs(Math.cos(w.phase)) * (w.state === S_RUN ? 0.07 : 0.035) - 0.02 : 0; }

  _posePerson(w, o, slot) {
    const run = w.state === S_RUN, ph = w.phase, s = Math.sin(ph), c = Math.cos(ph);
    const down = w.state === S_DIVE || w.state === S_DOWN || w.state === S_GETUP;
    const amp = run ? 0.95 : w.state === S_WALK ? 0.42 : 0.05;
    const lean = run ? 0.28 : w.state === S_ALARM ? -0.18 : 0.04;
    local(_root, w.x, w.y + w.diveH, w.z, 0, w.yaw, 0);
    const hip = D.hipHeight * (down ? 1 - w.pitch / 1.5 * 0.7 : 1) + (down ? 0 : this._bob(w));
    local(_m, 0, hip, 0, w.pitch, 0, 0); _pel.multiplyMatrices(_root, _m);
    o.pelvis.setMatrixAt(slot, _pel);
    local(_m, 0, D.waistY, 0, down ? 0 : lean, run ? s * 0.25 : s * 0.08, 0); _tor.multiplyMatrices(_pel, _m);
    o.torso.setMatrixAt(slot, _tor);
    // head: alarm -> look up at the car
    local(_m, 0, D.neckY, 0, -0.45 * w.look + (down ? -0.9 : 0), Math.sin(ph * 0.5) * 0.08, 0); _out.multiplyMatrices(_tor, _m);
    o.head.setMatrixAt(slot, _out);
    const panicArms = (run && w.panic > 0) || w.state === S_ALARM;
    const cheer = w.cheer > 0 && w.state === S_WALK;
    for (let side = 0; side < 2; side++) {
      const sg = side === 0 ? 1 : -1;            // +1 = left (+X)
      const sw = side === 0 ? s : -s;
      let ax, az, el;
      if (down) { ax = -2.7; az = sg * 0.25; el = -0.2; }
      else if (cheer) { ax = -0.3 + Math.sin(ph + side * 3) * 0.3; az = sg * (2.7 + Math.sin(ph * 1.5 + side) * 0.3); el = -0.6; }
      else if (w.idle && w.state === S_WALK) { ax = 0.05; az = sg * (0.12 + 0.04 * Math.sin(ph + side)); el = side === 0 && (w.seed & 2) ? -1.9 : -0.35; }
      else if (panicArms) { ax = Math.sin(ph * 2.3 + side * 2) * 0.6; az = sg * (2.5 + Math.sin(ph * 3 + side) * 0.35); el = -0.5 - 0.4 * Math.sin(ph * 2 + side); }
      else { ax = sw * amp * 0.9; az = sg * 0.12; el = run ? -1.5 : -0.25 - Math.max(0, -sw) * 0.3; }
      local(_m, sg * D.shoulderX, D.shoulderY, 0, ax, 0, az); _ua.multiplyMatrices(_tor, _m);
      o.upperArm.setMatrixAt(slot * 2 + side, _ua);
      local(_m, 0, -D.upperArm, 0, el, 0, 0); _out.multiplyMatrices(_ua, _m);
      o.lowerArm.setMatrixAt(slot * 2 + side, _out);
      let lx, kn, lz = sg * 0.04;
      if (down) { lx = 0.15 + (w.state === S_DOWN ? Math.sin(ph * 6 + side * 3) * 0.25 : 0); kn = 0.3; }
      else { const legS = side === 0 ? -s : s; lx = legS * amp; kn = (run ? 0.25 + 1.3 * Math.max(0, side === 0 ? c : -c) : 0.08 + 0.55 * Math.max(0, side === 0 ? c : -c) * (amp / 0.42)); }
      local(_m, sg * D.hipX, 0, 0, lx, 0, lz); _ul.multiplyMatrices(_pel, _m);
      o.upperLeg.setMatrixAt(slot * 2 + side, _ul);
      local(_m, 0, -D.upperLeg, 0, kn, 0, 0); _out.multiplyMatrices(_ul, _m);
      o.lowerLeg.setMatrixAt(slot * 2 + side, _out);
    }
  }

  _poseDog(w, o, slot) {
    const Dd = dogDims(w.type), ph = w.phase;
    const run = w.state === S_RUN, moving = w.state === S_WALK || run;
    const amp = run ? 0.75 : moving ? 0.45 : 0;
    const bob = moving ? Math.abs(Math.sin(ph)) * (run ? 0.06 : 0.025) : 0;
    const alarmUp = w.state === S_ALARM ? -0.25 : 0;
    local(_root, w.x, w.y + Dd.bodyY + bob, w.z, alarmUp + (run ? Math.sin(ph * 2) * 0.08 : 0), w.yaw, 0);
    o.full.setMatrixAt(slot, _root);
    for (let k = 0; k < 4; k++) {
      const lx = (k & 1) ? -Dd.hipX : Dd.hipX, lz = k < 2 ? Dd.hipZ : -Dd.hipZ, off = (k === 1 || k === 2) ? Math.PI : 0;
      const a = run ? Math.sin(ph + (k < 2 ? 0 : 0.9) + (k & 1) * 0.35) * amp : Math.sin(ph + off) * amp;
      local(_m, lx, Dd.hipY, lz, a, 0, 0); _out.multiplyMatrices(_root, _m);
      o.leg.setMatrixAt(slot * 4 + k, _out);
    }
    const wag = Math.sin(ph * (run ? 1 : 3) + 1.3) * (run ? 0.3 : 0.7);
    local(_m, 0, Dd.tail.y, Dd.tail.z, -0.8 - (run ? 0.6 : 0), 0, wag); _out.multiplyMatrices(_root, _m);
    o.tail.setMatrixAt(slot, _out);
  }

  dispose() {
    this.clear();
    this.scene.remove(this.group);
    for (const im of this._allIM) im.dispose(); // instance buffers only: geometries/material are shared caches
    this.leash.geometry.dispose(); this.leashMat.dispose();
    this.group.clear();
    this._allIM.length = 0;
  }
}
