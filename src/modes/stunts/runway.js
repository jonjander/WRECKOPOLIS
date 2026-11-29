// Stunt run-up features (FIX-STUNTFLOW), generic for EVERY stunt event (StuntMode owns them, events never have to):
//   * pickRunway(def, stunt)  seeded runway variant: 'straight' | 'scurve' (the stadium bends the run-up) | 'obstacles'
//                             (cones / barrels / hay / water barriers in staggered gates; hitting one costs speed).
//                             Same on every peer and for every attempt of the event (makeRng(seed:runway:stuntId)).
//                             A stunt can restrict it: STUNTS entry `runways: ['straight', 'scurve']`; `--runway=<kind>` forces.
//   * RunwayLine              the line the --autodrive autopilot steers along (S-curve racing line / slalom through the gaps)
//   * ObstacleCourse          the obstacles (dominance -1 dynamic bodies: they can't push the car; Car.js' swept-body query
//                             calls ref.sys.carHit -> we knock them clear + queue a speed penalty)
//   * CrashBarrier            the "stopräcke": a solid buffer stop on the kicker lip. A car that still has its driver when
//                             its nose reaches the barrier stops dead and the driver is thrown out (StuntMode._crashLaunch).
// Everything is placed in StuntMode's landing frame (s = distance from the lip along landing.direction, lat = along the
// landing right), so any stadium orientation works; the fallback stadium simply gets a straight run-up.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS, G, groups } from '../../physics/physics.js';
import { makeRng } from '../../core/rng.js';
import { args } from '../../core/env.js';
import { canvasTexture, drawSignText, mergeColored, mat } from './art.js';

export const RUNWAY_KINDS = ['straight', 'scurve', 'obstacles'];
const RUNWAY_WEIGHTS = { straight: 0.4, scurve: 0.3, obstacles: 0.3 };
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0), _m4 = new THREE.Matrix4(), _s1 = new THREE.Vector3(1, 1, 1);
const OB_GHOST = groups(G.PROP, G.STATIC);   // a knocked obstacle ignores cars for a moment (no CCD clamp on the car)

/** Seeded runway choice for this event: {kind, amp, dir, seed}. */
export function pickRunway(def, stunt) {
  const rng = makeRng(`${def.seed || 1}:runway:${stunt.id}`);
  const allowed = (Array.isArray(stunt.runways) && stunt.runways.length ? stunt.runways : RUNWAY_KINDS).filter((k) => RUNWAY_KINDS.includes(k));
  const pool = allowed.length ? allowed : ['straight'];
  let tot = 0; for (const k of pool) tot += RUNWAY_WEIGHTS[k] || 0.3;
  let r = rng.next() * tot, kind = pool[pool.length - 1];
  for (const k of pool) { r -= RUNWAY_WEIGHTS[k] || 0.3; if (r <= 0) { kind = k; break; } }
  const amp = 12 + rng.next() * 4, dir = rng.next() < 0.5 ? -1 : 1, seed = Math.floor(rng.next() * 1e9);
  const forced = args().runway;
  if (typeof forced === 'string' && RUNWAY_KINDS.includes(forced)) kind = forced;
  return { kind, amp, dir, seed };
}

/** Speed the run-up variant costs a CPU stuntman (they "drive" it too): multiplies CPU distances, see events.js aiAttempt. */
export function runwayCpuK(kind) { return kind === 'scurve' ? 0.96 : kind === 'obstacles' ? 0.95 : 1; }

/** The line the autopilot follows: lat(s) in the landing frame (smooth, inside the runway / through the gaps). */
export class RunwayLine {
  constructor() { this.pts = null; this.centerFn = null; }
  /** S-curve: the stadium's centreline, flattened toward the inside of each bend (uses the 16 m of road width). */
  setCurve(centerFn, amp, halfWidth) {
    const k = Math.max(0, 1 - Math.max(0, halfWidth - 2.2) / Math.max(1, Math.abs(amp)));
    this.centerFn = (s) => centerFn(s) * k;
  }
  /** Slalom: smooth (cosine) interpolation through [s, lat] points (sorted by s). */
  setPoints(pts) { this.pts = pts; }
  lat(s) {
    if (this.centerFn) return this.centerFn(s);
    const P = this.pts; if (!P || !P.length) return 0;
    if (s <= P[0][0]) return P[0][1];
    for (let i = 1; i < P.length; i++) {
      if (s <= P[i][0]) { const a = P[i - 1], b = P[i], u = (s - a[0]) / Math.max(1e-3, b[0] - a[0]); return a[1] + (b[1] - a[1]) * (0.5 - 0.5 * Math.cos(Math.PI * u)); }
    }
    return P[P.length - 1][1];
  }
}

// ---------------------------------------------------------------------------------------------- obstacle course
const OB_TYPES = {
  cone:    { shape: 'cyl', r: 0.32, h: 0.8, mass: 7, spacing: 1.15, pen: 0.035, mat: 'plastic', sfx: 'plastic', color: [0xff7a1a, 0xff5a10], call: ['CONE ZONE!', 'CONED!', 'TRAFFIC CONTROL!'] },
  barrel:  { shape: 'cyl', r: 0.46, h: 1.15, mass: 40, spacing: 1.08, pen: 0.07, mat: 'metal', sfx: 'clang', color: [0x1e7bff, 0xff2d55, 0xffcc00, 0x34c759], call: ['BARREL BONK!', 'DRUM SOLO!', 'OIL CHANGE!'] },
  hay:     { shape: 'box', hx: 0.8, hy: 0.5, hz: 0.55, mass: 110, spacing: 1.7, pen: 0.1, mat: 'wood', sfx: 'wood', color: [0xf2c14e, 0xe8b23a], call: ['HAY THERE!', 'STRAW-BERRY JAM!', 'FARM FRESH!'] },
  barrier: { shape: 'box', hx: 1.0, hy: 0.5, hz: 0.3, mass: 140, spacing: 2.1, pen: 0.1, mat: 'plastic', sfx: 'plastic', color: [0xff2d3c, 0xffffff], call: ['BARRIER BREAKER!', 'ROAD WORKS!', 'DETOUR!'] },
};
const THEMES = [['cone'], ['barrel'], ['hay'], ['barrier'], ['cone', 'barrel'], ['hay', 'cone'], ['barrier', 'barrel']];

export class ObstacleCourse {
  /** mode: StuntMode (ctx, toWorld, frameOf, L, flashSmall); rw: pickRunway() result; halfWidth: runway half width;
   *  heightAt(s, lat, worldPos) -> surface height (scene queries don't see colliders before the first physics step). */
  constructor(mode, rw, halfWidth = 8, heightAt = () => 0) {
    this.mode = mode;
    this.items = [];
    this.hits = 0; this.slowTotal = 0;
    this.pending = 0;           // speed fraction to take off the car next fixed step
    this._calls = 0;
    const rng = makeRng(`${rw.seed}:obstacles`);
    const yaw = Math.atan2(mode.L.dir.x, mode.L.dir.z);
    const hw = halfWidth;
    // ---- layout: 6 staggered gates between the tower top and the eject zone; each leaves one gap off the centre line
    const gates = [], line = [[-330, 0]];
    const N = 6, S0 = -270, S1 = -104;
    let side = rng.next() < 0.5 ? -1 : 1;
    for (let g = 0; g < N; g++) {
      const s = S0 + (S1 - S0) * g / (N - 1) + (rng.next() - 0.5) * 6;
      const gapW = 5.8 + rng.next() * 0.7, gc = side * (3.0 + rng.next() * 0.7);
      const theme = THEMES[Math.floor(rng.next() * THEMES.length)];
      gates.push({ s, gc, gapW, theme });
      // racing line: the inner part of the gap (least swing), car half width + margin from the obstacles
      line.push([s, gc - side * (gapW / 2 - 2.05)]);
      side = -side;
    }
    line.push([S1 + 40, 0]); line.push([0, 0]);
    this.line = line; this.gates = gates;
    for (const gt of gates) {
      const lo = gt.gc - gt.gapW / 2, hi = gt.gc + gt.gapW / 2;
      // fill [-hw, lo] and [hi, hw] with this gate's obstacles
      for (const [a, b] of [[-hw + 0.2, lo], [hi, hw - 0.2]]) {
        let lat = a, k = 0;
        while (true) {
          const tn = gt.theme[k % gt.theme.length], T = OB_TYPES[tn];
          const w = T.shape === 'box' ? T.hx * 2 : T.r * 2;
          if (lat + w > b + 0.05) break;
          const c = lat + w / 2;
          const s = gt.s + (rng.next() - 0.5) * 0.6 + (T.shape === 'cyl' ? (k % 2) * 0.5 : 0);
          this.items.push({ tn, T, s, lat: c, yawJ: T.shape === 'box' ? (rng.next() - 0.5) * 0.18 : rng.next() * 6.28, colorIx: k });
          lat += T.spacing * (T.shape === 'box' ? 1 : 1) + (T.shape === 'box' ? 0.08 : 0);
          k++;
        }
      }
    }
    // ---- bodies + instanced visuals (one InstancedMesh per type: 4 draw calls for the whole course)
    const phys = mode.ctx.physics, world = phys.world;
    const geos = {
      cone: (() => { const g = new THREE.CylinderGeometry(0.06, OB_TYPES.cone.r, OB_TYPES.cone.h, 10); return g; })(),
      barrel: new THREE.CylinderGeometry(OB_TYPES.barrel.r, OB_TYPES.barrel.r, OB_TYPES.barrel.h, 12),
      hay: new THREE.BoxGeometry(OB_TYPES.hay.hx * 2, OB_TYPES.hay.hy * 2, OB_TYPES.hay.hz * 2),
      barrier: new THREE.BoxGeometry(OB_TYPES.barrier.hx * 2, OB_TYPES.barrier.hy * 2, OB_TYPES.barrier.hz * 2),
    };
    const coneTex = canvasTexture(64, 64, (g, w, h) => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffffff'; g.fillRect(0, h * 0.35, w, h * 0.18); g.fillStyle = '#f4f4f4'; g.fillRect(0, h * 0.62, w, h * 0.12); });
    const stripeTex = canvasTexture(64, 64, (g, w, h) => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, h * 0.2, w, h * 0.08); g.fillRect(0, h * 0.72, w, h * 0.08); });
    const hayTex = canvasTexture(64, 64, (g, w, h) => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.strokeStyle = 'rgba(150,100,20,0.35)'; g.lineWidth = 2; for (let i = 0; i < 40; i++) { const x = (i * 37) % w, y = (i * 23) % h; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 8, y + 3); g.stroke(); } g.fillStyle = 'rgba(120,70,20,0.5)'; g.fillRect(w * 0.3, 0, 3, h); g.fillRect(w * 0.68, 0, 3, h); });
    const barTex = canvasTexture(64, 32, (g, w, h) => { for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#e8e8e8'; g.fillRect(i * 16, 0, 16, h); } });
    this._tex = [coneTex, stripeTex, hayTex, barTex];
    const mats = {
      cone: new THREE.MeshStandardMaterial({ map: coneTex, roughness: 0.55, emissive: 0x401000, emissiveIntensity: 0.25 }),
      barrel: new THREE.MeshStandardMaterial({ map: stripeTex, roughness: 0.4, metalness: 0.35 }),
      hay: new THREE.MeshStandardMaterial({ map: hayTex, roughness: 0.95 }),
      barrier: new THREE.MeshStandardMaterial({ map: barTex, roughness: 0.5 }),
    };
    this._geos = geos; this._mats = mats;
    this.meshes = {};
    const counts = {}; for (const it of this.items) counts[it.tn] = (counts[it.tn] || 0) + 1;
    const col = new THREE.Color();
    for (const tn of Object.keys(OB_TYPES)) {
      if (!counts[tn]) continue;
      const im = new THREE.InstancedMesh(geos[tn], mats[tn], counts[tn]);
      im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; im.name = 'obstacles-' + tn;
      mode.ctx.scene.add(im);
      this.meshes[tn] = { im, n: 0 };
    }
    for (const it of this.items) {
      const T = it.T;
      const w = mode.toWorld(it.s, it.lat, 0, new THREE.Vector3());
      const gy = heightAt(it.s, it.lat, w);
      const cy = T.shape === 'box' ? T.hy : T.h / 2;
      it.home = new THREE.Vector3(w.x, gy + cy + 0.03, w.z);
      it.homeQ = new THREE.Quaternion().setFromAxisAngle(_Y, yaw + it.yawJ);
      const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(it.home.x, it.home.y, it.home.z).setRotation({ x: it.homeQ.x, y: it.homeQ.y, z: it.homeQ.z, w: it.homeQ.w })
        .setLinearDamping(0.15).setAngularDamping(0.4).setCanSleep(true).setDominanceGroup(-1);
      const body = world.createRigidBody(bd);
      const cd = (T.shape === 'box' ? RAPIER.ColliderDesc.cuboid(T.hx, T.hy, T.hz) : RAPIER.ColliderDesc.cylinder(T.h / 2, T.r))
        .setMass(T.mass).setFriction(0.6).setRestitution(0.25).setCollisionGroups(DEFAULT_GROUPS.prop);
      const c = world.createCollider(cd, body);
      // kind 'prop' + light + sys: Car.js' swept-body query calls carHit(ref, car). No `type` field: WORLD's PropSystem
      // ignores refs without one (it never touches our obstacles).
      it.ref = { kind: 'obstacle', light: true, sys: this, popped: false, item: it };
      phys.register(c, { kind: 'prop', ref: it.ref, material: T.mat });
      body.sleep();
      it.body = body; it.col = c;
      const M = this.meshes[it.tn]; it.ix = M.n++;
      col.setHex(T.color[it.colorIx % T.color.length]);
      M.im.setColorAt(it.ix, col);
    }
    for (const M of Object.values(this.meshes)) if (M.im.instanceColor) M.im.instanceColor.needsUpdate = true;
    this.reset();
    console.log(`[mode] stunt: obstacle course: ${this.items.length} obstacles in ${gates.length} gates (${Object.entries(counts).map(([k, v]) => k + '=' + v).join(' ')}) gates at s=${gates.map((g) => g.s.toFixed(0) + (g.gc > 0 ? 'R' : 'L')).join(',')} first home=${this.items[0] ? this.items[0].home.toArray().map((x) => x.toFixed(1)).join(',') : '-'}`);
  }

  /** Back to the start positions (every attempt). */
  reset() {
    for (const it of this.items) {
      try {
        it.body.setTranslation(it.home, true); it.body.setRotation(it.homeQ, true);
        it.body.setLinvel({ x: 0, y: 0, z: 0 }, true); it.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        it.col.setCollisionGroups(DEFAULT_GROUPS.prop);
        it.body.sleep();
      } catch {}
      it.ref.popped = false; it.ref._thudBy = null; it.ghostUntil = 0; it.awake = true; // one matrix write below
    }
    this.hits = 0; this.slowTotal = 0; this.pending = 0;
    if (this._q) this._q.length = 0;
    this.sync(true);
  }

  /** Car.js swept-body query: the car is about to hit this obstacle. Knock it clear, queue the speed loss, make noise. */
  carHit(ref, car) {
    // called from inside Car.js' Rapier shape query: only queue it (FIX-PERF3 rule: no Rapier writes inside the
    // query); fixedStep() smacks it later in the same step, before the physics step
    if (!ref || ref.popped || !car || car !== this.mode.localCar) return;
    ref.popped = true;
    (this._q || (this._q = [])).push(ref, car);
  }

  _smack(ref, car) {
    const it = ref.item; if (!it || !it.body) return;
    const T = it.T, cv = car.velocity, sp = Math.hypot(cv.x, cv.z);
    try {
      const t = it.body.translation(), cp = car.position;
      let ox = t.x - cp.x, oz = t.z - cp.z; const ol = Math.hypot(ox, oz) || 1; ox /= ol; oz /= ol;
      const k = T.mass > 60 ? 0.85 : 1.1;
      it.body.setLinvel({ x: cv.x * k + ox * sp * 0.35, y: Math.max(0, cv.y) + 2 + sp * (T.mass > 60 ? 0.08 : 0.16), z: cv.z * k + oz * sp * 0.35 }, true);
      it.body.setAngvel({ x: (Math.random() - 0.5) * 9, y: (Math.random() - 0.5) * 5, z: (Math.random() - 0.5) * 9 }, true);
      it.col.setCollisionGroups(OB_GHOST); it.ghostUntil = this.mode.time + 0.3;
    } catch {}
    it.awake = true;
    if (sp > 4) {
      this.pending = Math.min(0.3, this.pending + T.pen);
      this.hits++; this.slowTotal += T.pen;
      const m = this.mode, now = m.time;
      try {
        const p = it.home;
        m.ctx.audio.play(T.sfx, { position: p, volume: 0.9 });
        if (T.tn === 'hay' || it.tn === 'hay') m.ctx.fx?.debrisBurst?.(p, 0xf2c14e, 14);
        else if (it.tn === 'cone') m.ctx.fx?.debrisBurst?.(p, 0xff7a1a, 6);
        m.ctx.fx?.dust?.(p, 0.5, it.tn === 'hay' ? '#f2d27a' : null);
        if (it.tn === 'barrel') m.ctx.fx?.sparks?.(p, null, 0.6);
      } catch {}
      if (now - (this._callT ?? -9) > 1.2) { this._callT = now; m.flashSmall?.(`${T.call[this._calls++ % T.call.length]} -${Math.round(T.pen * 100)}% SPEED`); }
      console.log(`[mode] stunt: obstacle hit ${it.tn} at s=${it.s.toFixed(0)} car ${sp.toFixed(1)} m/s (hits=${this.hits})`);
    }
  }

  /** Fixed step: apply the queued speed loss to the car (before the physics step), restore ghosted obstacles. */
  fixedStep(car) {
    if (this._q && this._q.length) { const q = this._q; for (let i = 0; i < q.length; i += 2) { try { this._smack(q[i], q[i + 1]); } catch (e) { console.error('[stunt] obstacle', e); } } q.length = 0; }
    if (this.pending > 0 && car && car.body) {
      try { const v = car.body.linvel(), k = 1 - this.pending; car.body.setLinvel({ x: v.x * k, y: v.y, z: v.z * k }, true); } catch {}
      this.pending = 0;
    }
    const now = this.mode.time;
    for (const it of this.items) if (it.ghostUntil && now > it.ghostUntil) { it.ghostUntil = 0; try { it.col.setCollisionGroups(DEFAULT_GROUPS.prop); } catch {} }
  }

  /** Render frame: copy moving bodies into the instance matrices. */
  sync(all = false) {
    const dirty = new Set();
    for (const it of this.items) {
      if (!all && !it.awake) continue;
      let sleeping = false;
      try { sleeping = it.body.isSleeping(); } catch {}
      const t = it.body.translation(), r = it.body.rotation();
      _v.set(t.x, t.y, t.z); _q.set(r.x, r.y, r.z, r.w);
      _m4.compose(_v, _q, _s1);
      const M = this.meshes[it.tn];
      M.im.setMatrixAt(it.ix, _m4);
      dirty.add(M);
      if (sleeping && !all) it.awake = false;
      if (all) it.awake = false;
    }
    for (const M of dirty) M.im.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    const ctx = this.mode.ctx;
    for (const it of this.items) { try { ctx.physics.unregister?.(it.col); ctx.physics.removeBody(it.body); } catch {} }
    for (const M of Object.values(this.meshes)) { ctx.scene.remove(M.im); try { M.im.dispose(); } catch {} }
    for (const g of Object.values(this._geos)) g.dispose();
    for (const m of Object.values(this._mats)) m.dispose();
    for (const t of this._tex) t.dispose();
    this.items.length = 0;
  }
}

// ---------------------------------------------------------------------------------------------- crash barrier
export const BARRIER_FACE_S = -1.4;   // landing-frame s of the barrier face (the car's nose stops here)

export class CrashBarrier {
  /** Built on the kicker lip: rampH = height of the lip surface above the field; hw = runway half width. */
  constructor(mode, rampH, hw = 8) {
    this.mode = mode;
    const ctx = mode.ctx, phys = ctx.physics;
    this.group = new THREE.Group(); this.group.name = 'crashBarrier';
    this.pad = new THREE.Group();   // the foam cushions (squash on impact)
    this.group.add(this.pad);
    this.pad.position.z = BARRIER_FACE_S + 0.45; // cushion front = the collider face
    this.faceS = BARRIER_FACE_S;
    this.rampH = rampH;
    this.squash = 0;
    const yaw = Math.atan2(mode.L.dir.x, mode.L.dir.z);
    const W = hw * 2 + 1.6, H = 2.2, D = 1.1;
    const s0 = this.faceS;
    // local frame: x = across (+x = landing left), y up from the field, z = along the run (0 = lip)
    const parts = [];
    // steel frame: two big posts down to the field + the main beam + a top rail
    for (const sg of [-1, 1]) {
      // posts reach down to the field on a normal kicker (~6 m); on a high deck (ski-jump table) they stop 7 m below it
      const below = Math.min(Math.max(0, rampH), 7), PL = below + H + 1.3;
      parts.push({ geometry: new THREE.BoxGeometry(0.9, PL, 0.9), matrix: mat(sg * (W / 2 + 0.2), rampH - below + PL / 2, s0 + D / 2 + 0.2), color: 0x2b2f55 });
      parts.push({ geometry: new THREE.BoxGeometry(1.0, 0.3, 1.0), matrix: mat(sg * (W / 2 + 0.2), rampH + H + 1.45, s0 + D / 2 + 0.2), color: 0xffcc00 });
    }
    parts.push({ geometry: new THREE.BoxGeometry(W, 0.9, D * 0.7), matrix: mat(0, rampH + 0.75, s0 + D * 0.55), color: 0xe8e8ec });
    parts.push({ geometry: new THREE.BoxGeometry(W, 0.45, D * 0.6), matrix: mat(0, rampH + H - 0.1, s0 + D * 0.6), color: 0xe8e8ec });
    const frameGeo = mergeColored(parts);
    this._frameMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.4 });
    const frame = new THREE.Mesh(frameGeo, this._frameMat); frame.castShadow = true; frame.receiveShadow = true;
    this.group.add(frame);
    // red/white chevron band across the beam (faces the runway)
    this._chevTex = canvasTexture(512, 64, (g, w, h) => {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#ff2d3c';
      for (let x = -64; x < w + 64; x += 64) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 32, 0); g.lineTo(x + 64, h); g.lineTo(x + 32, h); g.closePath(); g.fill(); }
    });
    this._chevTex.wrapS = THREE.RepeatWrapping; this._chevTex.repeat.set(3, 1);
    this._chevMat = new THREE.MeshStandardMaterial({ map: this._chevTex, roughness: 0.5, emissive: 0xffffff, emissiveMap: this._chevTex, emissiveIntensity: 0.18 });
    const band = new THREE.Mesh(new THREE.PlaneGeometry(W, 0.85), this._chevMat);
    band.position.set(0, rampH + H - 0.1, s0 + 0.28); band.rotation.y = Math.PI;
    this.group.add(band);
    // yellow foam crash cushions with black bands (they squash when hit)
    this._padMat = new THREE.MeshStandardMaterial({ color: 0xffd21a, roughness: 0.75, emissive: 0x3a2a00, emissiveIntensity: 0.3 });
    this._padGeo = new THREE.BoxGeometry(1.0, 1.4, 0.9);
    this._bandMat = new THREE.MeshStandardMaterial({ color: 0x16163a, roughness: 0.6 });
    this._bandGeo = new THREE.BoxGeometry(1.02, 0.14, 0.92);
    const n = Math.floor(W / 1.08);
    for (let i = 0; i < n; i++) {
      const x = (i - (n - 1) / 2) * 1.08;
      const p = new THREE.Mesh(this._padGeo, this._padMat); p.position.set(x, rampH + 0.8, 0); p.castShadow = true; this.pad.add(p);
      const b = new THREE.Mesh(this._bandGeo, this._bandMat); b.position.set(x, rampH + 1.15, 0); this.pad.add(b);
    }
    // sign on top: "EJECT BEFORE THE WALL!"
    this._signTex = canvasTexture(1024, 160, (g, w, h) => {
      g.fillStyle = '#ffcc00'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#16163a'; g.fillRect(0, 0, w, 12); g.fillRect(0, h - 12, w, 12);
      drawSignText(g, 'EJECT BEFORE THE WALL!', w / 2, h / 2 + 4, 92, { fill: '#ff2d3c', stroke: '#16163a' });
    });
    this._signMat = new THREE.MeshBasicMaterial({ map: this._signTex, toneMapped: false, side: THREE.DoubleSide });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.86, W * 0.86 * 160 / 1024), this._signMat);
    sign.position.set(0, rampH + H + 1.75, s0 + D / 2 + 0.2); sign.rotation.y = Math.PI;
    this.group.add(sign);
    this._geos = [frameGeo, band.geometry, sign.geometry, this._padGeo, this._bandGeo];
    // place in the landing frame
    const o = mode.toWorld(0, 0, 0, new THREE.Vector3());
    this.group.position.copy(o); this.group.rotation.y = yaw;
    ctx.scene.add(this.group);
    this.group.updateMatrixWorld(true);
    // solid collider (static): the car can never pass, whatever the detection does
    this.body = phys.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const c = mode.toWorld(s0 + D / 2, 0, 0, new THREE.Vector3());
    _q.setFromAxisAngle(_Y, yaw);
    const cd = RAPIER.ColliderDesc.cuboid(W / 2 + 0.6, (H + 1.0) / 2, D / 2).setTranslation(c.x, rampH + (H + 1.0) / 2 - 0.5, c.z)
      .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }).setFriction(0.6).setRestitution(0.05).setCollisionGroups(DEFAULT_GROUPS.static);
    this.collider = phys.world.createCollider(cd, this.body);
    phys.register(this.collider, { kind: 'static', material: 'metal' });
  }

  /** Impact animation (cushions squash + spring back). */
  hit(k = 1) { this.squash = Math.min(1, Math.max(this.squash, k)); this._t = 0; }

  update(dt) {
    if (this.squash <= 0 && !this._t) return;
    this._t = (this._t || 0) + Math.min(0.1, dt);
    const t = this._t, k = this.squash;
    // squash in 0.06 s, wobble back over ~0.6 s
    const sq = t < 0.06 ? (t / 0.06) * k : k * Math.exp(-(t - 0.06) * 6) * Math.cos((t - 0.06) * 22);
    this.pad.scale.set(1, 1 - 0.08 * sq, 1 - 0.45 * sq);
    if (t > 1) { this.squash = 0; this._t = 0; this.pad.scale.set(1, 1, 1); }
  }

  dispose() {
    const ctx = this.mode.ctx;
    ctx.scene.remove(this.group);
    try { ctx.physics.unregister?.(this.collider); ctx.physics.removeBody(this.body); } catch {}
    for (const g of this._geos) g.dispose();
    for (const m of [this._frameMat, this._chevMat, this._padMat, this._bandMat, this._signMat]) m.dispose();
    for (const t of [this._chevTex, this._signTex]) t.dispose();
  }
}
