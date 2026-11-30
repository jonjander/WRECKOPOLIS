// BLOOD MODE: the living crowd — low-poly people (same baked parts as the ragdoll, src/ragdoll/character.js) and dogs
// (src/blood/dog.js) walking the sidewalks and crossing the road. Purely kinematic + instanced (no physics bodies):
// one InstancedMesh per (person type, body part) and per (dog breed, part), ~57 draws total however many walk.
//
//   const crowd = new WalkerCrowd({scene, track, seed, quality})
//   crowd.update(dt, T, camPos, cars)   T = shared event clock (s); spawns/despawns, reactions, animation, instance upload
//   crowd.walkers / crowd.count          pool (only [0, count) are alive), walker fields: x, y, z, yaw, vx, vz, kind, ...
//   crowd.kill(w, permanent=true)        remove a walker (it becomes a ragdoll); returns its roster id (-1 = no roster entry)
//   crowd.killId(id)                     remote kill: marks the roster entry dead, returns the live walker (or null)
//   crowd.panic(x, z, radius)            everyone nearby runs away screaming
//   crowd.clear() / crowd.dispose()
//
// FIX-NORESPAWN: the crowd is a PERSISTENT POPULATION (the world remembers). Every individual is a roster entry with a
// stable id that is identical on every peer: sidewalk strollers (id = 2*i [+1 for a dog walker's owner]) and a fixed
// seeded set of people/dogs per road crossing (id = 100000 + 64*crossing + j) that shuttle back and forth across the
// road, waiting at the curb in between. Only entries near the camera are instantiated; a killed entry is `dead` for the
// rest of the event and is never instantiated again (no endless stream of fresh people at the same spot).
//
// Determinism: roster schedules are pure functions of (event seed, T) via hash3(), so peers see the same crowd.
// Reactions to cars are predicted locally and pulled onto the bubble master's pose (WorldSync) when online.
// Kills are synced by BloodSystem ('blood:kill').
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
// max = how many roster entries are instantiated (alive near the camera) at once: a render/CPU budget, the only thing
// quality changes. The ROSTER (who exists, ids, schedules) is quality-independent (FIX-WEB cross-play audit): a phone
// on low and a PC on high must agree on every individual, or kills/crowds differ between peers.
const QUALITY = { high: { max: 84 }, medium: { max: 56 }, low: { max: 30 } };
const SIDE_DENSITY = 1 / 7;   // sidewalk strollers per metre of track (same on every peer)
const R_SPAWN = 130, R_DESPAWN = 150;
const R_NEAR = 70;            // entries this close to the camera get a slot first (evicting far strollers when the pool is full)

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
function setCount(im, cnt) {
  im.count = cnt; im.visible = cnt > 0;
  if (cnt > 0) { im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, cnt * 16); im.instanceMatrix.needsUpdate = true; }
}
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
    // FIX-FOREST: hikers on the forest trails bring their dogs (more dogs on 'forest' circuits)
    this.dogP = track.def?.theme === 'forest' ? 0.3 : 0.16;
    this.safe = false; // NSFW off: stand outside the barriers and dodge cars that fly over (set each frame by BloodSystem)
    // ---- person types / dog breeds (deterministic from seed)
    // fixed set (not seeded): the baked part geometries are cached for the whole session, so every event reuses them
    this.types = PERSON_LOOKS;
    this._buildMeshes();
    // ---- walkers pool
    this.walkers = [];
    for (let i = 0; i < this.max; i++) this.walkers.push(this._newWalker());
    this.count = 0;
    this.byId = new Map();       // roster id -> entry (sidewalk slot or crossing member)
    this.deadIds = new Set();    // ids killed this event (never instantiated again)
    this.violations = 0;         // debug: instantiations of a dead id (must stay 0)
    this._buildCrossings();
    this._buildSidewalk();
    this._buildCrossRoster();
    this._frame = 0;
    this.spawnedTotal = 0;
  }

  /** Roster size (sidewalk + crossing individuals) and how many are still alive. */
  get rosterSize() { return this.byId.size; }
  get aliveRoster() { return this.byId.size - this.deadIds.size; }

  _newWalker() {
    return {
      id: 0, entry: null, kind: 'person', type: 0, mode: 0 /* 0 side, 1 cross */, state: S_WALK, stateT: 0,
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
      list.push({ idx: i, jay, rx: -this.tz[i], rz: this.tx[i], members: [] });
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
    // NOTE: slot i depends only on (seed, i) and N only on the track (never on quality/platform), so the ids (2*i, owner
    // 2*i+1) mean the same individual on every peer.
    const N = this.sw >= 2 ? Math.round(this.len * SIDE_DENSITY) : 0;
    const L = [];
    for (let i = 0; i < N; i++) {
      const h = (k) => hash3(this.seed, 300 + i, k);
      const side = h(1) < 0.5 ? -1 : 1;
      L.push({
        id: i * 2, cross: false,
        s0: h(0) * this.len, lat: side * (this.hw + 0.9 + h(2) * Math.max(0.2, this.sw - 1.8)), speed: h(8) < 0.3 ? 0 : 0.9 + h(3) * 0.6,
        sdir: h(4) < 0.5 ? -1 : 1, dog: h(5) < this.dogP, type: Math.floor(h(6) * PERSON_TYPES), breed: Math.floor(h(7) * DOG_BREEDS),
        walker: null, suppressUntil: -1e9, leash: -1, dead: false, out: false, gen: i,
      });
      const e = L[L.length - 1];
      if (e.dog && h(9) < 0.55) { // dog walker: owner strolls right next to the dog, same pace
        if (e.speed === 0) e.speed = 0.9 + h(3) * 0.5;
        e.leash = L.length;
        L.push({ id: i * 2 + 1, cross: false, s0: e.s0 - e.sdir * 1.1, lat: e.lat + Math.sign(e.lat) * 0.7, speed: e.speed, sdir: e.sdir, dog: false, type: Math.floor(h(10) * PERSON_TYPES), breed: 0, walker: null, suppressUntil: -1e9, leash: L.length - 1, owner: true, dead: false, out: false, gen: i });
      }
    }
    for (let k = 0; k < L.length; k++) { L[k].si = k; this.byId.set(L[k].id, L[k]); }
    this.side = L;
  }

  /** Fixed seeded population per crossing: 1-3 groups of 1-3 people/dogs who shuttle across and back forever
   *  (wait at the curb, cross together, wait, cross back). Positions are analytic in T (see _crossPos). */
  _buildCrossRoster() {
    const start0 = this.hw + 1.3;
    this.crossList = [];
    for (let ci = 0; ci < this.crossings.length; ci++) {
      const c = this.crossings[ci];
      const h = (a, q) => hash3(this.seed + ci * 7919, 5000 + a, q);
      // busy enough that a crosswalk always has someone on the road or at the curb (the old endless stream had 3-5
      // groups on a crosswalk at once); every individual is persistent, so kills thin the crowd out for good
      const G = c.jay ? 2 + (h(0, 0) < 0.4 ? 1 : 0) : 4 + Math.floor(h(0, 0) * 2.99);
      let j = 0;
      for (let g = 0; g < G; g++) {
        const r = h(1 + g, 0);
        const n = r < 0.5 ? 1 : r < 0.82 ? 2 : 3;
        const wait = c.jay ? 5 + h(1 + g, 1) * 10 : 1.5 + h(1 + g, 1) * 6;   // seconds at the curb between crossings
        const dir0 = h(1 + g, 2) < 0.5 ? 1 : -1;
        const alongG = (g - (G - 1) / 2) * (c.jay ? 2.6 : 1.5) + (h(1 + g, 3) - 0.5) * (c.jay ? 2.5 : 1.0);
        const members = [];
        let maxDur = 0;
        for (let m = 0; m < n && j < 64; m++, j++) {
          const q = (k) => h(20 + j, k);
          const dog = q(0) < this.dogP + 0.1;
          const speed = dog ? 2.0 + q(1) * 1.4 : (q(1) < 0.1 ? 2.6 : 1.0 + q(2) * 0.5);
          const start = start0 + q(3) * 0.8;          // curb waiting spot (lateral, m from the centre line)
          const delay = m * 0.5;
          const e = {
            id: 100000 + ci * 64 + j, cross: true, ci, kind: dog ? 'dog' : 'person',
            type: dog ? Math.floor(q(4) * DOG_BREEDS) : Math.floor(q(4) * PERSON_TYPES),
            speed, start, delay, along: alongG + m * 0.9 + (q(5) - 0.5) * 0.4, dir0, H: 0, P: 0, phase: 0,
            alert: q(6), phaseA: q(7) * 6.28, seed: (q(8) * 1e6) | 0, jay: c.jay,
            walker: null, suppressUntil: -1e9, dead: false, out: false,
          };
          maxDur = Math.max(maxDur, delay + (2 * start) / speed);
          members.push(e);
        }
        const H = maxDur + wait, P = 2 * H, phase = h(1 + g, 4) * P;
        for (const e of members) { e.H = H; e.P = P; e.phase = phase; c.members.push(e); this.crossList.push(e); this.byId.set(e.id, e); }
      }
    }
  }

  /** Analytic state of crossing member e at time T into this._cp: {lat, along, vlat (m/s), waiting, face (+1/-1 across)}. */
  _crossPos(e, T) {
    const cp = this._cp || (this._cp = { lat: 0, along: 0, vlat: 0, waiting: true, face: 1 });
    let u = (T - e.phase) % e.P; if (u < 0) u += e.P;
    const leg = u < e.H ? 0 : 1;
    const ds = leg === 0 ? e.dir0 : -e.dir0;   // +1: walking from lat -start to +start
    const t = u - leg * e.H - e.delay;
    const tot = 2 * e.start;
    cp.along = e.along;
    if (t < 0) { cp.lat = -ds * e.start; cp.vlat = 0; cp.waiting = true; cp.face = ds; }
    else {
      const d = t * e.speed;
      if (d < tot) { cp.lat = -ds * e.start + ds * d; cp.vlat = ds * e.speed; cp.waiting = false; cp.face = ds; }
      else { cp.lat = ds * e.start; cp.vlat = 0; cp.waiting = true; cp.face = -ds; }
    }
    return cp;
  }

  // ------------------------------------------------------------------ helpers
  _sampleIdx(s) { let i = Math.floor(s / this.ds) % this.n; if (i < 0) i += this.n; return i; }

  /** Signed lateral position just outside the barrier on `side` (-1 left, +1 right) at sample i. */
  _outLat(i, side) {
    const s = side < 0 ? -1 : 1;
    const i2 = ((i % this.n) + this.n) % this.n;
    const bar = s < 0 ? (this.boL ? this.boL[i2] : this.hw + this.sw) : (this.boR ? this.boR[i2] : this.hw + this.sw);
    return s * (bar + 1.4);
  }

  /** Sprint straight away from the road (further outside the barrier). */
  _fleeOut(w) {
    const side = Math.sign(w.lat || 1) || 1;
    const i = ((w.ref % this.n) + this.n) % this.n;
    w.runX = -this.tz[i] * side;
    w.runZ = this.tx[i] * side;
    w.free = true;
    w.mode = 0;
    w.panic = 1;
    w.scream = false;
    if (w.state !== S_RUN) { w.state = S_RUN; w.stateT = 1.15; }
    else w.stateT = Math.max(w.stateT, 0.65);
  }

  /** A car still overlaps someone who should be untouchable: shove them clear and send them running. */
  shoveClear(w) {
    this._fleeOut(w);
    const side = Math.sign(w.lat || 1) || 1;
    const i = ((w.ref % this.n) + this.n) % this.n;
    w.x += -this.tz[i] * side * 2.4;
    w.z += this.tx[i] * side * 2.4;
    w.vx = w.runX * 14;
    w.vz = w.runZ * 14;
  }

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
    if (this.safe) {
      // other side of the fence: never pulled back onto the road, only pushed out if they drifted inside
      const side = lat < 0 ? -1 : 1;
      const minA = Math.abs(this._outLat(best, side)) - 0.25;
      if (Math.abs(lat) < minA) {
        const c = side * minA - lat;
        w.x += rx * c; w.z += rz * c;
        lat = side * minA;
      }
    } else {
      const lim = lat < 0 ? (this.boL ? this.boL[best] : this.hw + this.sw) - 0.7 : (this.boR ? this.boR[best] : this.hw + this.sw) - 0.7;
      if (Math.abs(lat) > lim) { const c = Math.sign(lat) * lim - lat; w.x += rx * c; w.z += rz * c; lat += c; }
    }
    w.lat = lat;
    const a = Math.abs(lat), hw = this.hw;
    w.onRoad = this.safe ? false : a < hw;
    w.y = sx.length ? this.sy[best] + (a <= hw ? 0 : a <= hw + 0.35 ? 0.16 * (a - hw) / 0.35 : 0.16) : 0;
  }

  _alloc() {
    if (this.count >= this.max) return null;
    const w = this.walkers[this.count++];
    w.state = S_WALK; w.stateT = 0; w.free = false; w.panic = 0; w.scream = false; w.pitch = 0; w.diveH = 0; w.look = 0;
    w.crossIdx = -1; w.sideIdx = -1; w.zig = 0; w.groupLead = false; w.idle = false; w.cheer = 0; w.entry = null; w.id = -1;
    this.spawnedTotal++;
    return w;
  }

  _release(idx) {
    const w = this.walkers[idx];
    const e = w.entry;
    if (e && e.walker === w) {
      e.walker = null;
      // a walker that left its schedule (fled, panicked) returns to it later, out of sight
      if (w.free) e.suppressUntil = this._T + 20;
    }
    w.entry = null;
    const last = this.count - 1;
    if (idx !== last) { this.walkers[idx] = this.walkers[last]; this.walkers[last] = w; }
    this.count--;
  }

  /** Remove a live walker (hit -> ragdoll). permanent=false (BLOOD MODE off): knocked over, may get back up
   *  (see relink). Returns the roster id of the individual (-1 if it had none). */
  kill(w, permanent = true) {
    const idx = this.walkers.indexOf(w);
    if (idx < 0 || idx >= this.count) return -1;
    const e = w.entry;
    let id = -1;
    if (e) {
      id = e.id;
      if (permanent) this._markDead(e);
      else e.out = true;
    }
    this._release(idx);
    return id;
  }

  _markDead(e) {
    if (e.dead) return false;
    e.dead = true; e.out = false;
    this.deadIds.add(e.id);
    return true;
  }

  /** Remote/synced kill of roster id. Returns the live walker of that individual (caller turns it into a ragdoll and
   *  must call kill(w)), or null if it is not instantiated here. Marks the entry dead either way. */
  killId(id) {
    const e = this.byId.get(id);
    if (!e || e.dead) return null;
    const w = e.walker;
    if (w && this.walkers.indexOf(w) < this.count) return w;
    this._markDead(e);
    return null;
  }

  isDead(id) { return this.deadIds.has(id); }

  /** BLOOD MODE off: a knocked-over individual got back up as walker w (free) -> it is that roster entry again. */
  relink(id, w) {
    const e = this.byId.get(id);
    if (!e || e.dead) return;
    e.out = false;
    if (w) { w.entry = e; w.id = e.id; e.walker = w; if (!e.cross) w.sideIdx = e.si; }
  }

  /** The individual could not get back up here (pool full): back on its schedule after a while, out of sight. */
  unout(id, delay = 20) {
    const e = this.byId.get(id);
    if (!e || e.dead) return;
    e.out = false; e.suppressUntil = this._T + delay;
  }

  clear() {
    while (this.count > 0) this._release(this.count - 1);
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
  /** Instantiate crossing member e (roster) at its scheduled spot. */
  _spawnCross(e, T) {
    if (e.dead) { this.violations++; return; }
    const w = this._alloc(); if (!w) return;
    const c = this.crossings[e.ci];
    w.entry = e; w.id = e.id; e.walker = w;
    w.kind = e.kind; w.type = e.type;
    w.mode = 1; w.crossIdx = e.ci; w.jay = e.jay; w.speed = e.speed;
    w.alert = e.alert; w.phase = e.phaseA; w.seed = e.seed;
    w.ref = c.idx; w.sdir = (e.seed & 1) ? 1 : -1;
    this._placeCross(w, e, T, 1);
    w.yaw = w.idle ? Math.atan2(w.dx, w.dz) : Math.atan2(w.vx, w.vz);
  }

  /** Put a scheduled crossing walker where its schedule says (k = yaw smoothing 0..1). Sets x, z, vx, vz, dx/dz, idle. */
  _placeCross(w, e, T, k) {
    const c = this.crossings[e.ci], i = c.idx;
    const cp = this._crossPos(e, T);
    w.x = this.sx[i] + this.tx[i] * cp.along + c.rx * cp.lat;
    w.z = this.sz[i] + this.tz[i] * cp.along + c.rz * cp.lat;
    w.vx = c.rx * cp.vlat; w.vz = c.rz * cp.vlat;
    w.dx = c.rx * cp.face; w.dz = c.rz * cp.face;
    w.latTarget = cp.face * e.start;
    w.idle = cp.waiting;
    if (k < 1) {
      const ty = Math.atan2(w.dx, w.dz);
      w.yaw = angLerp(w.yaw, ty, k);
    }
  }

  _spawnSide(i, sp, T) {
    if (sp.dead) { this.violations++; return; }
    const w = this._alloc(); if (!w) return;
    w.entry = sp; w.id = sp.id;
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
    // crossing populations (priority): the same seeded individuals every time the camera comes back; dead ones never
    for (let ci = 0; ci < this.crossings.length; ci++) {
      const c = this.crossings[ci], i = c.idx;
      const dx = this.sx[i] - cx, dz = this.sz[i] - cz;
      if (!allowCross || dx * dx + dz * dz > R2) continue;
      for (const e of c.members) {
        if (e.walker || e.dead || e.out || e.suppressUntil > T) continue;
        if (this.count >= this.max) this._evictFarthestSide(cx, cz);
        if (this.count >= this.max) break;
        this._spawnCross(e, T);
      }
    }
    // sidewalk walkers (analytic positions): near ring first (a small low-quality pool still holds the people next to the
    // camera/car: far strollers are evicted for them), then the rest of the spawn radius fills what is left
    const sxA = this.sx, szA = this.sz, RN2 = R_NEAR * R_NEAR;
    for (let pass = 0; pass < 2; pass++) {
      const lim = pass ? R2 : RN2;
      for (let i = 0; i < this.side.length; i++) {
        const sp = this.side[i];
        if (sp.walker || sp.dead || sp.out || sp.suppressUntil > T) continue;
        let s = (sp.s0 + sp.sdir * sp.speed * T) % this.len; if (s < 0) s += this.len;
        const k = this._sampleIdx(s);
        const dx = sxA[k] - cx, dz = szA[k] - cz;
        if (dx * dx + dz * dz >= lim) continue;
        if (this.count >= this.max && !(pass === 0 && this._evictFarthestSide(cx, cz, RN2))) { if (pass) break; continue; }
        this._spawnSide(i, sp, T);
      }
    }
  }

  _evictFarthestSide(cx, cz, minD2 = -1) {
    let bi = -1, bd = minD2;
    for (let i = 0; i < this.count; i++) {
      const w = this.walkers[i]; if (w.mode !== 0) continue;
      const d = (w.x - cx) ** 2 + (w.z - cz) ** 2;
      if (d > bd) { bd = d; bi = i; }
    }
    if (bi >= 0) this._release(bi);
    return bi >= 0;
  }

  // ------------------------------------------------------------------ behaviour
  /** NSFW off: only a car that is airborne (or already past the fence on our side) makes them bolt outward. */
  _thinkSafe(w, cars) {
    if (w.state === S_DIVE || w.state === S_DOWN || w.state === S_GETUP) return;
    const i = ((w.ref % this.n) + this.n) % this.n;
    const rx = -this.tz[i], rz = this.tx[i];
    const side = Math.sign(w.lat) || 1;
    const bar = Math.abs(this._outLat(i, side)) - 1.4;
    for (let c = 0; c < cars.length; c++) {
      const car = cars[c], v = car.velocity;
      if (!v || !car.position) continue;
      const dx = w.x - car.position.x, dz = w.z - car.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 1600) continue;
      const sp = Math.hypot(v.x, v.z);
      const air = !!(car.airborne || (car.airTime > 0.05) || v.y > 2.5);
      const clat = (car.position.x - this.sx[i]) * rx + (car.position.z - this.sz[i]) * rz;
      const past = Math.abs(clat) > bar - 0.3 && Math.sign(clat || 1) === side;
      if (past && d2 < 64) { this._fleeOut(w); return; }
      if (!air) continue;
      const t = sp > 1 ? Math.max(0, Math.min(1.05, (dx * v.x + dz * v.z) / (sp * sp))) : 0;
      const miss = Math.hypot(dx - v.x * t, dz - v.z * t);
      if (miss < 5.2 && (t < 1.05 || d2 < 36)) { this._fleeOut(w); return; }
    }
  }

  _think(w, cars, dt) {
    if (this.safe) { this._thinkSafe(w, cars); return; }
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
    if (this.safe && w.mode === 1) {
      w.mode = 0;
      w.latTarget = this._outLat(w.ref, Math.sign(w.lat) || 1);
    }
    w.stateT -= dt;
    let tvx = 0, tvz = 0, anim = 1, sched = false;
    switch (w.state) {
      case S_WALK: {
        if (w.mode === 1 && w.entry && w.entry.cross && !w.free) {
          // roster crosser on its schedule: kinematic, exactly where the shared clock says (same on every peer)
          sched = true;
          this._placeCross(w, w.entry, T, Math.min(1, dt * 7));
          if (w.idle) anim = 0;
        } else if (w.mode === 1) {
          tvx = w.dx * w.speed; tvz = w.dz * w.speed;
          if (Math.sign(w.lat) === Math.sign(w.latTarget) && Math.abs(w.lat) >= Math.abs(w.latTarget)) {
            // reached the far sidewalk: become a sidewalk stroller
            w.mode = 0; w.latTarget = Math.sign(w.latTarget) * (this.hw + Math.min(this.sw * 0.5, 2.2));
          }
        } else if (w.idle) {
          tvx = 0; tvz = 0; anim = 0;
        } else {
          const r = w.ref;
          if (this.safe) w.latTarget = this._outLat(r, Math.sign(w.latTarget || w.lat || 1) || 1);
          const k = clamp((w.latTarget - w.lat) * 0.6, -0.8, 0.8);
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
        const sp = this.safe ? (w.kind === 'dog' ? 16 : 14) : (w.kind === 'dog' ? 8 : 5.2);
        let rx = w.runX, rz = w.runZ;
        if (w.kind === 'dog' && !this.safe) { w.zig += dt * 9; const a = Math.sin(w.zig) * 0.9, c = Math.cos(a), s = Math.sin(a); const x = rx * c - rz * s; rz = rx * s + rz * c; rx = x; }
        tvx = rx * sp; tvz = rz * sp;
        if (w.stateT <= 0) {
          w.state = S_WALK; w.panic = 0; w.scream = false; w.mode = 0; w.idle = false;
          const side = Math.sign(w.lat || 1) || 1;
          w.latTarget = this.safe ? this._outLat(w.ref, side) : side * (this.hw + Math.min(this.sw * 0.5, 2.2));
          w.sdir = (w.seed & 1) ? 1 : -1;
        }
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
    if (!sched) {
      const k = Math.min(1, dt * (w.state === S_DIVE ? 20 : 6));
      w.vx += (tvx - w.vx) * k; w.vz += (tvz - w.vz) * k;
      w.x += w.vx * dt; w.z += w.vz * dt;
    }
    const spd = Math.hypot(w.vx, w.vz);
    if (sched) { /* yaw set by _placeCross (faces the road while waiting, walking direction while crossing) */ }
    else if (w.state === S_DIVE || w.state === S_DOWN || w.state === S_GETUP) w.yaw = angLerp(w.yaw, Math.atan2(w.runX, w.runZ), Math.min(1, dt * 12));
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
      if (this.safe || ((this._frame + i) % 3) === 0) this._think(w, cars, dt);
      this._step(w, dt, T);
      this._ground(w);
    }
    if (this.onAfterStep) this.onAfterStep(this, dt);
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
      for (let j = 0; j < PART_KEYS.length; j++) { const k = PART_KEYS[j]; setCount(o[k], PAIRED[k] ? c * 2 : c); }
    }
    this._renderLeashes();
    for (let b = 0; b < DOG_BREEDS; b++) {
      const o = this.dogIM[b], c = dogCount[b];
      setCount(o.full, c); setCount(o.leg, c * 4); setCount(o.tail, c);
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
