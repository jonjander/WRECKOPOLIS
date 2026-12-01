// WORLD: builds a playable track from a TrackDef (see tracks.js). Defines the Track contract.
//
// Contract:
//   const track = await buildTrack(def, ctx)   // ctx: {scene, physics, renderer, quality, debris}
//   track.def
//   track.environment          (from createEnvironment)
//   track.spawnPoints          [{position: Vector3, quaternion: Quaternion}] >= 24 grid slots, slot 0 = pole
//   track.checkpoints          [{position, quaternion, width, index, t}] ordered along the lap; index 0 = start/finish line
//   track.path                 TrackPath (centerline) — see class below. For arenas: a loop around the arena (AI wander path)
//   track.isArena              bool
//   track.bounds               {min: Vector3, max: Vector3}  (respawn if a car leaves these / falls below min.y)
//   track.getRespawn(t)        {position, quaternion} on the centerline at lap fraction t (0..1), safely above road
//   track.fixedUpdate(dt)      (props physics bookkeeping)
//   track.update(dt, camera)   (sync visual props, animate signs, environment.update)
//   track.dispose()
// Extra API (WORLD):
//   track.isInWater(pos) -> bool         true if pos is below the water surface (docks harbor, stadium lake). Modes respawn such cars.
//   track.waterLevel                     number|null
//   track.getMinimap() -> {points: [[x,z],...], bounds:{minX,maxX,minZ,maxZ}}
//   track.path.samples[i].curvature      |1/m| ; .curvatureSigned (+ = turning right) ; track.path.curvatureAt(t)
//   track.groundHeightAt(x, z)           ground/road height (analytic, matches the meshes)
//   track.props                          PropSystem (destructibles) ; track.jumps [{t0, t1, tTop}] lap fractions of jump ramps
//   track.width                          road width (m)
//   track.crossings                      [{position, dir, width, halfWidth, curb, sidewalkOuter, t, index, kind:'crosswalk'|'jaywalk'}] pedestrian crossing points
//   track.sidewalks                      [{side:'L'|'R', offset, points: Vector3[] (closed loop), ts}] sidewalk centre polylines
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { createEnvironment } from './environment.js';
import { makeRng, valueNoise2D } from '../core/rng.js';
import { getTex } from './textures.js';
import { MeshBuilder, BuilderSet, col, shade } from './geom.js';
import { PropSystem } from './props.js';
import { decorateTrack, crossingIndices } from './decor.js';
import { LifeSystem } from './life.js';
import { buildArena } from './arena.js';
import { forestMaterials, forestRoadSections, forestTerrainColor, forestBarrierSegment, forestSkirt, FOREST_SHADOWLESS } from './forest.js';
import { makeWaterField } from './forestWater.js';

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();
const FWD = new THREE.Vector3(0, 0, 1);

/** Closed centerline path with arc-length parameterization. */
export class TrackPath {
  /** @param {THREE.Vector3[]} points closed loop control points @param {number|number[]} width road width (m) */
  constructor(points, width = 14) {
    this.curve = new THREE.CatmullRomCurve3(points, true, 'centripetal');
    this.length = this.curve.getLength();
    this.samples = [];
    const n = Math.max(200, Math.ceil(this.length / 2));
    const pts = this.curve.getSpacedPoints(n);
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const p = pts[i];
      const tan = this.curve.getTangentAt(t);
      this.samples.push({ t, position: p, tangent: tan, width: Array.isArray(width) ? width[i % width.length] : width, curvature: 0, curvatureSigned: 0 });
    }
    // curvature (horizontal), smoothed over ±6 m
    const S = this.samples;
    for (let i = 0; i < n; i++) {
      const a = S[(i - 3 + n) % n].tangent, b = S[(i + 3) % n].tangent;
      const ang = Math.atan2(a.x * b.z - a.z * b.x, a.x * b.x + a.z * b.z); // + = turning toward +right? (see sign fix below)
      const ds = (this.length / n) * 6;
      S[i].curvatureSigned = ang / ds; // + = turning right (toward right = (-tz, 0, tx))
      S[i].curvature = Math.abs(ang / ds);
    }
  }
  /** {position, tangent, width, right} at lap fraction t (wraps). right = horizontal right-hand vector. */
  sample(t) {
    t = ((t % 1) + 1) % 1;
    const p = this.curve.getPointAt(t), tan = this.curve.getTangentAt(t);
    const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize(); // forward x up = right (+X = left convention)
    const i = Math.floor(t * this.samples.length) % this.samples.length;
    return { position: p, tangent: tan, width: this.samples[i].width, right };
  }
  /** |curvature| (1/m) at lap fraction t. */
  curvatureAt(t) {
    t = ((t % 1) + 1) % 1;
    const n = this.samples.length, f = t * n, i = Math.floor(f) % n, j = (i + 1) % n, k = f - Math.floor(f);
    return this.samples[i].curvature * (1 - k) + this.samples[j].curvature * k;
  }
  /** Closest point on the centerline. hintT speeds up the search (local window). Returns {t, distance, position, tangent, lateral (signed, + = right of centerline)} */
  getClosest(pos, hintT = null) {
    const S = this.samples, n = S.length;
    let best = -1, bestD = Infinity;
    const scan = (i0, i1) => {
      for (let k = i0; k <= i1; k++) {
        const i = ((k % n) + n) % n;
        const p = S[i].position;
        const dx = p.x - pos.x, dy = p.y - pos.y, dz = p.z - pos.z;
        const d = dx * dx + dy * dy * 0.25 + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
    };
    if (hintT !== null && hintT !== undefined) { const c = Math.floor(hintT * n); scan(c - 30, c + 30); }
    if (hintT === null || hintT === undefined || bestD > 900) scan(0, n - 1);
    const a = S[best], b = S[(best + 1) % n];
    const ab = new THREE.Vector3().subVectors(b.position, a.position);
    const ap = new THREE.Vector3().subVectors(pos, a.position);
    const f = THREE.MathUtils.clamp(ap.dot(ab) / Math.max(1e-6, ab.lengthSq()), 0, 1);
    const position = a.position.clone().addScaledVector(ab, f);
    const t = (a.t + f / n) % 1;
    const tangent = a.tangent;
    const right = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
    const off = new THREE.Vector3().subVectors(pos, position);
    return { t, distance: Math.sqrt(off.x * off.x + off.z * off.z), position, tangent, lateral: off.dot(right), width: a.width };
  }
}

/** Build dense centerline points from corner list [[x,z,y,r?],...] with filleted corners; starts at `startFrac` along the first edge. */
export function filletLoop(corners, defaultR = 32, startFrac = 0.6) {
  const n = corners.length;
  const P = corners.map((c) => new THREE.Vector2(c[0], c[1]));
  const Y = corners.map((c) => c[2] || 0);
  const pts = []; // {x,z,y}
  const segs = [];
  for (let i = 0; i < n; i++) {
    const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n];
    const d1 = b.clone().sub(a), d2 = c.clone().sub(b);
    const l1 = d1.length(), l2 = d2.length(); d1.normalize(); d2.normalize();
    const cosT = THREE.MathUtils.clamp(d1.dot(d2), -1, 1);
    const theta = Math.acos(cosT);
    let r = corners[i][3] || defaultR;
    let L = r * Math.tan(theta / 2);
    const maxL = Math.min(l1, l2) * 0.48;
    if (L > maxL) { L = maxL; r = L / Math.max(1e-3, Math.tan(theta / 2)); }
    segs.push({ b, d1, d2, L, r, theta, y: Y[i] });
  }
  // walk: for corner i: arc from (b - d1 L) to (b + d2 L); then straight to next corner's arc start
  const arcPts = (s) => {
    const out = [];
    const p0 = s.b.clone().addScaledVector(s.d1, -s.L);
    if (s.theta < 0.02) { out.push(s.b.clone()); return out; }
    const cross = s.d1.x * s.d2.y - s.d1.y * s.d2.x;
    const nrm = new THREE.Vector2(-s.d1.y, s.d1.x).multiplyScalar(Math.sign(cross));
    const center = p0.clone().addScaledVector(nrm, s.r);
    const a0 = Math.atan2(p0.y - center.y, p0.x - center.x);
    const steps = Math.max(2, Math.ceil(s.theta / 0.12));
    for (let k = 0; k <= steps; k++) {
      const a = a0 + Math.sign(cross) * s.theta * (k / steps);
      out.push(new THREE.Vector2(center.x + Math.cos(a) * s.r, center.y + Math.sin(a) * s.r));
    }
    return out;
  };
  // start point on edge 0->1
  const e0a = segs[0].b.clone().addScaledVector(segs[0].d2, segs[0].L);
  const e0b = segs[1].b.clone().addScaledVector(segs[1].d1, -segs[1].L);
  const start = e0a.clone().lerp(e0b, startFrac);
  const flat = [start];
  const pushStraight = (from, to) => {
    const len = from.distanceTo(to);
    const steps = Math.max(1, Math.floor(len / 10));
    for (let k = 1; k <= steps; k++) flat.push(from.clone().lerp(to, k / steps));
  };
  pushStraight(start, e0b);
  for (let k = 1; k <= n; k++) {
    const i = k % n;
    const arc = arcPts(segs[i]);
    for (let j = 1; j < arc.length; j++) flat.push(arc[j]);
    const endArc = arc[arc.length - 1];
    if (k < n) {
      const nextStart = segs[(i + 1) % n].b.clone().addScaledVector(segs[(i + 1) % n].d1, -segs[(i + 1) % n].L);
      pushStraight(endArc, nextStart);
    } else {
      // back to start
      const len = endArc.distanceTo(start);
      const steps = Math.max(1, Math.floor(len / 10));
      for (let q = 1; q < steps; q++) flat.push(endArc.clone().lerp(start, q / steps));
    }
  }
  // drop near-duplicates
  const clean = [];
  for (const p of flat) if (!clean.length || clean[clean.length - 1].distanceTo(p) > 2.5) clean.push(p);
  if (clean.length > 2 && clean[clean.length - 1].distanceTo(clean[0]) < 2.5) clean.pop();
  // elevation: interpolate corner heights by nearest-corner arc distance (cosine)
  const cum = [0];
  for (let i = 1; i < clean.length; i++) cum.push(cum[i - 1] + clean[i].distanceTo(clean[i - 1]));
  const total = cum[cum.length - 1] + clean[clean.length - 1].distanceTo(clean[0]);
  // corner positions along the loop
  const cornerS = segs.map((s) => { let best = 0, bd = Infinity; for (let i = 0; i < clean.length; i++) { const d = clean[i].distanceTo(s.b); if (d < bd) { bd = d; best = i; } } return cum[best]; });
  const order = cornerS.map((s, i) => ({ s, y: segs[i].y })).sort((a, b) => a.s - b.s);
  const yAt = (s) => {
    for (let k = 0; k < order.length; k++) {
      const A = order[k], B = order[(k + 1) % order.length];
      const sa = A.s, sb = k + 1 < order.length ? B.s : B.s + total;
      let ss = s; if (ss < sa) ss += total;
      if (ss >= sa && ss <= sb) { const f = (ss - sa) / Math.max(1e-3, sb - sa); return A.y + (B.y - A.y) * (0.5 - 0.5 * Math.cos(Math.PI * f)); }
    }
    return order[0].y;
  };
  return { points: clean.map((p, i) => ({ x: p.x, z: p.y, s: cum[i], y: yAt(cum[i]) })), total };
}

export async function buildTrack(def, ctx) {
  const t = new Track(def, ctx);
  try { await t.build(); } catch (e) { console.error('[world] track build failed', e && e.stack || e); throw e; }
  return t;
}

class Track {
  constructor(def, ctx) {
    this.def = def; this.ctx = ctx;
    this.group = new THREE.Group(); this.group.name = 'track_' + def.id;
    this.isArena = def.type === 'arena';
    this.checkpoints = [];
    this.spawnPoints = [];
    this.materials = {};
    this.disposables = [];
    this.animated = [];
    this.jumps = [];
    this.crossings = [];   // filled for circuits (see _exposeCrossings)
    this.sidewalks = [];
    this.waterLevel = null;
    this.waterMask = null;
    this.bodies = [];
  }

  async build() {
    const { scene, physics } = this.ctx;
    const def = this.def;
    const rng = makeRng(def.seed || 1);
    this.rng = rng;
    this.environment = createEnvironment(scene, { theme: def.theme, timeOfDay: def.timeOfDay, renderer: this.ctx.renderer, quality: this.ctx.quality, seed: def.seed });
    scene.add(this.group);
    this._makeMaterials();
    this.props = new PropSystem(this.ctx);
    // neon signs pulse + rare flicker (one material uniform, zero allocations)
    { let tt = 0, flick = 0; const M = this.materials;
      this.animated.push((dt) => {
        tt += dt;
        if (flick > 0) flick -= dt; else if (Math.random() < dt * 0.15) flick = 0.12;
        M.sign.emissiveIntensity = flick > 0 ? 0.35 : 0.85 + 0.15 * Math.sin(tt * 2.4);
        M.banner.emissiveIntensity = 0.22 + 0.06 * Math.sin(tt * 3.1);
        // water drift + bouncing crowds (shared cached textures, offset only)
        const w = M.water.map; if (w) { w.offset.x = (tt * 0.012) % 1; w.offset.y = (tt * 0.007) % 1; }
        const c = M.crowd.map; if (c) c.offset.y = 0; // seats only (the bouncing 2D crowd was removed)
      }); }
    this.staticBody = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.bodies.push(this.staticBody);
    this.sets = new BuilderSet();

    if (this.isArena) {
      await buildArena(this, rng);
    } else {
      this._buildCircuit(rng);
    }
    this.sets.buildInto(this.group, this.materials, { shadowless: ['road', 'sidewalk', 'terrain', 'decal', 'water', 'sign', 'crowd', ...FOREST_SHADOWLESS] });
    if (PropSystem.testHook) { try { PropSystem.testHook(this); } catch (e) { console.error('[track] prop test hook', e); } } // --propTest (src/game/spikeprof.js)
    this.props.finalize(this.group);
    try { this.life = new LifeSystem(this, this.ctx); this.life.build(makeRng((def.seed || 1) * 7 + 3)); } catch (e) { console.error('[track] life failed', e); this.life = null; }
    this.group.updateMatrixWorld(true);
  }

  // -------------------------------------------------------------------------------- materials
  _makeMaterials() {
    const M = this.materials;
    const std = (o) => { const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.0, ...o }); return m; };
    M.road = std({ map: getTex('road'), roughness: 0.9 });
    M.roadPlain = std({ map: getTex('road_plain'), roughness: 0.9, vertexColors: true });
    M.dirt = std({ map: getTex('road_dirt'), roughness: 1, vertexColors: true });
    M.sidewalk = std({ map: getTex('sidewalk'), vertexColors: true });
    M.terrain = std({ map: getTex('terrain_detail'), vertexColors: true, roughness: 1 });
    M.flat = std({ vertexColors: true, roughness: 0.7 });
    M.metal = std({ vertexColors: true, roughness: 0.4, metalness: 0.5 });
    M.roof = std({ map: getTex('roof'), vertexColors: true });
    M.wood = std({ map: getTex('wood'), vertexColors: true, side: THREE.DoubleSide });
    M.hazard = std({ map: getTex('hazard'), vertexColors: true, side: THREE.DoubleSide });
    M.sponsors = std({ map: getTex('sponsors'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('sponsors'), emissiveIntensity: 0.15 });
    M.container = std({ map: getTex('container'), vertexColors: true, roughness: 0.6, metalness: 0.2 });
    for (const f of ['office', 'brick', 'stucco', 'concrete', 'panel', 'warehouse', 'siding']) {
      M['f_' + f] = std({ map: getTex('facade_' + f), vertexColors: true, roughness: f === 'office' ? 0.35 : 0.85, metalness: f === 'office' ? 0.25 : 0 });
    }
    M.garage = std({ map: getTex('garage_door'), vertexColors: true });
    M.storefront = std({ map: getTex('storefront'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('storefront'), emissiveIntensity: 0.12 });
    M.sign = std({ map: getTex('signs'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('signs'), emissiveIntensity: 0.9, roughness: 0.5 });
    M.billboard = std({ map: getTex('billboards'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('billboards'), emissiveIntensity: 0.18 });
    M.graffiti = std({ map: getTex('graffiti'), vertexColors: true, transparent: false, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    M.decal = std({ map: getTex('crosswalk'), vertexColors: true, alphaTest: 0.4, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, roughness: 0.8 });
    M.checker = std({ map: getTex('checker'), vertexColors: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    M.banner = std({ map: getTex('banner'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('banner'), emissiveIntensity: 0.25, side: THREE.DoubleSide });
    M.crowd = std({ map: getTex('crowd'), vertexColors: true, alphaTest: 0.3, side: THREE.DoubleSide });
    M.glass = std({ color: 0x9fd8ff, vertexColors: true, roughness: 0.1, metalness: 0.6, transparent: true, opacity: 0.55 });
    M.neon = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    M.water = std({ map: getTex('water'), vertexColors: true, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.9 });
    M.leaves = std({ vertexColors: true, roughness: 0.9 });
    M.crowdTex = M.crowd;
    if (this.def.theme === 'forest') forestMaterials(this, std); // FIX-FOREST: shoulder gravel, foliage, bark ...
  }

  _staticBox(x, y, z, hx, hy, hz, yaw = 0, material = 'concrete', surface) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const cd = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setFriction(0.35).setCollisionGroups(DEFAULT_GROUPS.static);
    const c = this.ctx.physics.world.createCollider(cd, this.staticBody);
    this.ctx.physics.register(c, { kind: 'static', material, surface });
    return c;
  }

  _trimesh(builderOrArrays, surface, material = 'concrete', friction = 1.0) {
    const pos = builderOrArrays.pos, idx = builderOrArrays.idx;
    const cd = RAPIER.ColliderDesc.trimesh(new Float32Array(pos), new Uint32Array(idx)).setFriction(friction).setCollisionGroups(DEFAULT_GROUPS.static);
    const c = this.ctx.physics.world.createCollider(cd, this.staticBody);
    this.ctx.physics.register(c, { kind: 'static', material, surface });
    return c;
  }

  // -------------------------------------------------------------------------------- circuit
  _buildCircuit(rng) {
    const def = this.def, L = def.layout;
    const width = L.width || 18;
    this.width = width;
    const hw = width / 2, sw = L.sidewalk ?? 4.5;
    this.hw = hw; this.sw = sw;
    const loop = filletLoop(L.corners, L.radius || 34, L.startFrac ?? 0.6);
    // jumps: add ramp profiles along arc length
    const total = loop.total;
    const nearestS = (pos) => { let best = 0, bd = Infinity; for (const p of loop.points) { const d = (p.x - pos[0]) ** 2 + (p.z - pos[1]) ** 2; if (d < bd) { bd = d; best = p.s; } } return best; };
    const jumpDefs = (L.jumps || []).map((j) => { const up = j.up || 38; let s0 = j.pos ? nearestS(j.pos) - up : j.at * total; if (s0 < 0) s0 += total; return { s0, up, down: j.down || 55, h: j.h || 5.5 }; });
    for (const p of loop.points) {
      for (const j of jumpDefs) {
        let ds = p.s - j.s0; if (ds < -total / 2) ds += total;
        if (ds >= 0 && ds <= j.up) { const f = ds / j.up; p.y += j.h * f * f; }
        else if (ds > j.up && ds <= j.up + j.down) { const f = (ds - j.up) / j.down; p.y += j.h * (1 - (f < 0.5 ? 0 : 0) - (0.5 - 0.5 * Math.cos(Math.PI * f))); }
      }
    }
    const pts = loop.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    this.path = new TrackPath(pts, width);
    const P = this.path, S = P.samples, n = S.length;
    for (const j of jumpDefs) this.jumps.push({ t0: j.s0 / total, tTop: (j.s0 + j.up) / total, t1: (j.s0 + j.up + j.down) / total });
    // per-sample right vectors + barrier offsets
    this.rights = S.map((s) => new THREE.Vector3(-s.tangent.z, 0, s.tangent.x).normalize());
    const bo = { L: new Float32Array(n), R: new Float32Array(n) }; // barrier offset left/right (positive distances)
    const base = hw + sw;
    const nearestI = (pos) => { let best = 0, bd = Infinity; for (let i = 0; i < n; i++) { const p = S[i].position; const dd = (p.x - pos[0]) ** 2 + (p.z - pos[1]) ** 2; if (dd < bd) { bd = dd; best = i; } } return best; };
    const ds = P.length / n;
    const runoffs = (L.runoffs || []).map((r) => {
      if (!r.pos) return r;
      const i = nearestI(r.pos), half = (r.len || 100) / 2 / ds;
      let side = r.side;
      if (side === 'outer') side = S[i].curvatureSigned > 0 ? 'L' : 'R';
      return { t0: (((i - half) / n) + 1) % 1, t1: (((i + half) / n) + 1) % 1, side, depth: r.depth };
    });
    this.runoffs = runoffs;
    for (const lm of L.landmarks || []) if (lm.pos) lm.t = nearestI(lm.pos) / n;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      let extraL = 0, extraR = 0;
      for (const r of runoffs) {
        let d = t - r.t0; if (d < 0) d += 1;
        const len = (r.t1 - r.t0 + 1) % 1;
        if (d <= len) {
          const ramp = 30 / P.length;
          const k = Math.min(1, d / ramp, (len - d) / ramp);
          const e = (0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, k))) * (r.depth || 16);
          if (r.side === 'L' || r.side === 'both') extraL = Math.max(extraL, e);
          if (r.side === 'R' || r.side === 'both') extraR = Math.max(extraR, e);
        }
      }
      bo.L[i] = base + (L.extraL || 0) + extraL; bo.R[i] = base + (L.extraR || 0) + extraR;
    }
    this.barrierOffset = bo;
    if (L.water && (L.water.lakes || L.water.rivers)) { // FIX-FOREST: natural lakes / rivers (signed distance field)
      this.waterField = makeWaterField(L.water); this.waterLevel = this.waterField.level; this.waterMask = this.waterField.mask;
    } else if (L.water) { const W = L.water; this.waterLevel = W.level ?? -1.2; this.waterMask = (x, z) => (x * W.nx + z * W.nz) > W.c; }
    if (def.theme === 'forest' || L.gravel) forestRoadSections(this); // FIX-FOREST: this.gravel (loose-surface sections) + this.bridge (road over water)
    this._buildField();
    this._planShortcuts();
    this._buildRoad();
    this._buildTerrain(rng);
    this._buildBarriers();
    this._buildShortcuts();
    try { this._buildJumpWings(); } catch (e) { console.error('[track] jump wings failed', e); }
    this._buildStartGantry();
    // checkpoints
    const CP = 16;
    for (let i = 0; i < CP; i++) {
      let tc = i / CP;
      // never put a checkpoint inside a shortcut span (players taking the shortcut must still hit every checkpoint)
      for (const sc of this.shortcuts) { if (i > 0 && this._inSpan(tc, sc.tA, sc.tB)) tc = (sc.tB + 6 / P.length) % 1; }
      const s = P.sample(tc);
      const q = new THREE.Quaternion().setFromUnitVectors(FWD, s.tangent.clone().setY(0).normalize());
      this.checkpoints.push({ position: s.position.clone(), quaternion: q, width: width + 6, index: i, t: tc });
    }
    this.checkpoints.sort((a, b) => (a.index === 0 ? -1 : b.index === 0 ? 1 : a.t - b.t));
    this.checkpoints.forEach((c, k) => { c.index = k; });
    // starting grid: 2 wide, staggered, behind the line
    for (let i = 0; i < 24; i++) {
      const back = 10 + i * 4.2 + Math.floor(i / 2) * 3.5;
      const tt = 1 - back / P.length;
      const s = P.sample(tt);
      const lateral = (i % 2 === 0 ? -1 : 1) * width * 0.23;
      const pos = s.position.clone().addScaledVector(s.right, lateral); pos.y += 0.9;
      const q = new THREE.Quaternion().setFromUnitVectors(FWD, s.tangent.clone().setY(0).normalize());
      this.spawnPoints.push({ position: pos, quaternion: q });
    }
    decorateTrack(this, rng);
    try { this._exposeCrossings(); } catch (e) { console.error('[track] crossings failed', e); this.crossings = []; this.sidewalks = []; }
    // bounds
    const bb = new THREE.Box3();
    for (const s of S) bb.expandByPoint(s.position);
    // with water: min.y sits just below the surface so the base Mode respawn check also catches cars that sank into the harbor
    const minY = this.waterLevel !== null ? Math.min(bb.min.y - 3, this.waterLevel - 4.5) : bb.min.y - 25;
    this.bounds = { min: new THREE.Vector3(bb.min.x - 260, minY, bb.min.z - 260), max: new THREE.Vector3(bb.max.x + 260, bb.max.y + 300, bb.max.z + 260) };
  }

  /**
   * track.crossings: pedestrian crossing points (deterministic from the seed, for walking pedestrians / dogs):
   *   [{position: Vector3 road centre, dir: unit horizontal Vector3 across the road (points to the track's RIGHT side),
   *     width: road width (m), halfWidth, curb: distance centre->kerb (= halfWidth), sidewalkOuter: centre->outer sidewalk edge,
   *     t: lap fraction, index: path sample index, kind: 'crosswalk' (painted, traffic lights) | 'jaywalk' (mid-block)}]
   * track.sidewalks: [{side: 'L'|'R', offset (m from centre), points: Vector3[] (closed loop, every 4th path sample ~8 m apart, sidewalk top), ts: lap fractions}]
   */
  _exposeCrossings() {
    const S = this.path.samples, n = S.length, hw = this.hw, sw = this.sw || 3;
    const mk = (i, kind) => {
      const s = S[i], r = this.rights[i];
      const dir = new THREE.Vector3(r.x, 0, r.z).normalize();
      return { position: s.position.clone(), dir, width: hw * 2, halfWidth: hw, curb: hw, sidewalkOuter: hw + sw, t: s.t, index: i, kind };
    };
    const out = [];
    const cw = this.def.theme === 'industrial' ? [] : crossingIndices(this);
    for (const i of cw) out.push(mk(i, 'crosswalk'));
    // mid-block jaywalking spots: straight-ish road, away from crosswalks, jumps and shortcuts (own rng -> decor untouched)
    const rng = makeRng((this.def.seed || 1) * 13 + 9);
    const want = this.def.theme === 'industrial' ? 6 : 4;
    const taken = [...cw];
    for (let tries = 0; tries < 1500 && out.length < cw.length + want; tries++) {
      const i = 20 + Math.floor(rng.next() * (n - 40));
      if (taken.some((j) => Math.min(Math.abs(i - j), n - Math.abs(i - j)) < 40)) continue;
      let straight = true;
      for (let k = -5; k <= 5; k++) if (S[(i + k + n) % n].curvature > 0.012) { straight = false; break; }
      if (!straight) continue;
      const t = S[i].t;
      if (this.jumps.some((j) => t > j.t0 - 0.02 && t < j.t1 + 0.02)) continue;
      if (this._nearShortcut && this._nearShortcut(S[i].position.x, S[i].position.z, 25)) continue;
      if (this.isInWater && this.isInWater(S[i].position)) continue;
      taken.push(i); out.push(mk(i, 'jaywalk'));
    }
    out.sort((a, b) => a.t - b.t);
    this.crossings = out;
    // sidewalk polylines (closed loops) along both sides
    const off = hw + sw * 0.5;
    this.sidewalks = ['L', 'R'].map((side) => {
      const sg = side === 'R' ? 1 : -1, pts = [], ts = [];
      for (let i = 0; i < n; i += 4) {
        const s = S[i], r = this.rights[i];
        pts.push(new THREE.Vector3(s.position.x + r.x * sg * off, s.position.y + 0.16, s.position.z + r.z * sg * off));
        ts.push(s.t);
      }
      return { side, offset: off, points: pts, ts };
    });
  }

  /** Rasterize nearest-centerline-sample field on a grid (for heights, building placement, distance queries). */
  _buildField() {
    const S = this.path.samples, n = S.length;
    const bb = new THREE.Box3();
    for (const s of S) bb.expandByPoint(s.position);
    const margin = 240, cell = 4;
    const x0 = Math.floor((bb.min.x - margin) / cell) * cell, z0 = Math.floor((bb.min.z - margin) / cell) * cell;
    const nx = Math.ceil((bb.max.x + margin - x0) / cell) + 1, nz = Math.ceil((bb.max.z + margin - z0) / cell) + 1;
    const dist = new Float32Array(nx * nz).fill(1e9), idx = new Int32Array(nx * nz).fill(-1);
    const R = 110;
    const rc = Math.ceil(R / cell);
    for (let i = 0; i < n; i++) {
      const p = S[i].position;
      const cx = Math.round((p.x - x0) / cell), cz = Math.round((p.z - z0) / cell);
      for (let dz = -rc; dz <= rc; dz++) {
        const gz = cz + dz; if (gz < 0 || gz >= nz) continue;
        for (let dx = -rc; dx <= rc; dx++) {
          const gx = cx + dx; if (gx < 0 || gx >= nx) continue;
          const wx = x0 + gx * cell - p.x, wz = z0 + gz * cell - p.z;
          const d = wx * wx + wz * wz;
          const k = gz * nx + gx;
          if (d < dist[k]) { dist[k] = d; idx[k] = i; }
        }
      }
    }
    for (let k = 0; k < dist.length; k++) dist[k] = dist[k] < 1e8 ? Math.sqrt(dist[k]) : 1e4;
    this.field = { x0, z0, cell, nx, nz, dist, idx };
  }

  /** Nearest centerline sample index for a world xz (via field + local refinement). */
  nearestSample(x, z) {
    const f = this.field;
    const gx = Math.round((x - f.x0) / f.cell), gz = Math.round((z - f.z0) / f.cell);
    if (gx < 0 || gz < 0 || gx >= f.nx || gz >= f.nz) return -1;
    let i = f.idx[gz * f.nx + gx];
    if (i < 0) return -1;
    const S = this.path.samples, n = S.length;
    let best = i, bd = Infinity;
    for (let k = -4; k <= 4; k++) { const j = (i + k + n) % n; const p = S[j].position; const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = j; } }
    return best;
  }

  /** {i, lat (signed, + right), d (abs lateral), y (road y)} for world xz. */
  roadCoords(x, z) {
    const i = this.nearestSample(x, z);
    if (i < 0) return null;
    const s = this.path.samples[i], r = this.rights[i];
    const dx = x - s.position.x, dz = z - s.position.z;
    const lat = dx * r.x + dz * r.z;
    return { i, lat, d: Math.abs(lat), y: s.position.y, along: dx * s.tangent.x + dz * s.tangent.z };
  }

  /** Analytic ground height used for placing things (matches road / sidewalk / terrain). */
  groundHeightAt(x, z) {
    if (this.isArena && this.arenaHeightAt) return this.arenaHeightAt(x, z);
    const rc = this.roadCoords(x, z);
    if (!rc) return 0;
    const hw = this.hw, sw = this.sw;
    if (rc.d <= hw) return rc.y;
    if (rc.d <= hw + 0.35) return rc.y + 0.16 * ((rc.d - hw) / 0.35);
    if (rc.d <= hw + sw) return rc.y + 0.16;
    if (this.shortcuts && this.shortcuts.length) {
      for (const sc of this.shortcuts) {
        let bd = Infinity, by = 0;
        for (const q of sc.pts) { const d = (q.x - x) ** 2 + (q.z - z) ** 2; if (d < bd) { bd = d; by = q.y; } }
        if (bd < (sc.width / 2) ** 2) return by;
      }
    }
    return this._terrainH(x, z);
  }

  _terrainH(x, z) {
    const T = this.terrain; if (!T) return 0;
    const fx = (x - T.x0) / T.cell, fz = (z - T.z0) / T.cell;
    const gx = Math.max(0, Math.min(T.nx - 2, Math.floor(fx))), gz = Math.max(0, Math.min(T.nz - 2, Math.floor(fz)));
    const tx = THREE.MathUtils.clamp(fx - gx, 0, 1), tz = THREE.MathUtils.clamp(fz - gz, 0, 1);
    const h = T.h, nx = T.nx;
    const a = h[gz * nx + gx], b = h[gz * nx + gx + 1], c = h[(gz + 1) * nx + gx], d = h[(gz + 1) * nx + gx + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }

  _buildRoad() {
    const P = this.path, S = P.samples, n = S.length, hw = this.hw, sw = this.sw;
    const theme = this.def.theme, forest = theme === 'forest';
    // FIX-FOREST: forest shoulders are gravel footpaths; layout.gravel sections use the dirt road material + 'gravel' surface
    const road = this.sets.get('road'), side = this.sets.get(forest ? 'shoulder' : 'sidewalk'), curbB = this.sets.get('flat');
    const G = this.gravel || null, roadG = G ? this.sets.get('dirt') : null;
    const phys = new MeshBuilder(), physG = G ? new MeshBuilder() : null;
    const white = [1, 1, 1], gravelTint = forest ? col(0xfff6ea) : white;
    const skirt = forest ? forestSkirt : 0.8;
    const swCol = forest ? col(0xeadcb8) : theme === 'industrial' ? col(0xd8d0c4) : theme === 'suburb' ? col(0xf2efe8) : col(0xf0ece4);
    let s = 0;
    const cross = []; // per sample cross-section points
    for (let i = 0; i <= n; i++) {
      const k = i % n;
      const sp = S[k], r = this.rights[k], p = sp.position;
      if (i > 0) s += S[k].position.distanceTo(S[i - 1].position);
      const kerb = sp.curvature > 0.012; // red/white racing kerbs in corners
      const off = (lat, dy) => new THREE.Vector3(p.x + r.x * lat, p.y + dy, p.z + r.z * lat);
      cross.push({ s, kerb, pts: {
        Lo: off(-this.barrierOffset.L[k] + 0.0, 0.16), Ls: off(-hw - sw, 0.16), Lc: off(-hw - 0.35, 0.16), Le: off(-hw, 0.0),
        Re: off(hw, 0.0), Rc: off(hw + 0.35, 0.16), Rs: off(hw + sw, 0.16), Ro: off(this.barrierOffset.R[k], 0.16),
        LsD: off(-hw - sw, -skirt), RsD: off(hw + sw, -skirt),
      } });
    }
    const upN = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < n; i++) {
      const A = cross[i], B = cross[i + 1];
      const v0 = A.s / 16, v1 = B.s / 16;
      const loose = !!(G && G[i]);
      const rb = loose ? roadG : road;
      // road surface (u: 0 at left edge -> 1 right edge)
      rb.quad(A.pts.Le, A.pts.Re, B.pts.Re, B.pts.Le, null, loose ? gravelTint : white, upN);
      // fix uvs of last quad (quad() maps u along p0->p1) => we want u across, v along
      const uvBase = rb.uv.length - 8;
      rb.uv[uvBase] = 0; rb.uv[uvBase + 1] = v0; rb.uv[uvBase + 2] = 1; rb.uv[uvBase + 3] = v0;
      rb.uv[uvBase + 4] = 1; rb.uv[uvBase + 5] = v1; rb.uv[uvBase + 6] = 0; rb.uv[uvBase + 7] = v1;
      // kerbs (curb slope) colored
      const kc = loose ? col(0xc8a878) : (A.kerb && B.kerb) ? ((Math.floor(A.s / 3) % 2) ? col(0xe8262a) : white) : shade(swCol, 0.85);
      curbB.quad(A.pts.Lc, A.pts.Le, B.pts.Le, B.pts.Lc, null, kc);
      curbB.quad(A.pts.Re, A.pts.Rc, B.pts.Rc, B.pts.Re, null, kc);
      // sidewalks (texture 2 m)
      const sv0 = A.s / 2, sv1 = B.s / 2;
      const swq = (a, b, c, d, w) => { side.quad(a, b, c, d, null, swCol, upN); const u = side.uv.length - 8; side.uv[u] = 0; side.uv[u + 1] = sv0; side.uv[u + 2] = w / 2; side.uv[u + 3] = sv0; side.uv[u + 4] = w / 2; side.uv[u + 5] = sv1; side.uv[u + 6] = 0; side.uv[u + 7] = sv1; };
      swq(A.pts.Ls, A.pts.Lc, B.pts.Lc, B.pts.Ls, sw);
      swq(A.pts.Rc, A.pts.Rs, B.pts.Rs, B.pts.Rc, sw);
      // skirts (outer vertical faces) so no gaps toward terrain
      curbB.quad(A.pts.LsD, A.pts.Ls, B.pts.Ls, B.pts.LsD, null, shade(swCol, 0.7));
      curbB.quad(B.pts.RsD, B.pts.Rs, A.pts.Rs, A.pts.RsD, null, shade(swCol, 0.7));
      // physics strip: Ls..Rs (+ skirts not needed)
      const pa = [A.pts.Ls, A.pts.Lc, A.pts.Le, A.pts.Re, A.pts.Rc, A.pts.Rs];
      const pb = [B.pts.Ls, B.pts.Lc, B.pts.Le, B.pts.Re, B.pts.Rc, B.pts.Rs];
      const ph = loose ? physG : phys;
      const base = ph.pos.length / 3;
      for (const q of pa) ph.pos.push(q.x, q.y, q.z);
      for (const q of pb) ph.pos.push(q.x, q.y, q.z);
      for (let j = 0; j < 5; j++) ph.idx.push(base + j, base + 6 + j, base + j + 1, base + j + 1, base + 6 + j, base + 6 + j + 1);
    }
    this._trimesh(phys, 'asphalt', 'concrete', 1.0);
    if (physG && physG.idx.length) this._trimesh(physG, 'gravel', 'concrete', 1.0);
    this.cross = cross;
  }

  _buildTerrain(rng) {
    const f = this.field, hw = this.hw, sw = this.sw, S = this.path.samples;
    const noise = valueNoise2D((this.def.seed || 1) + 99);
    const cell = 8;
    const x0 = f.x0, z0 = f.z0;
    const nx = Math.ceil((f.nx - 1) * f.cell / cell) + 1, nz = Math.ceil((f.nz - 1) * f.cell / cell) + 1;
    const h = new Float32Array(nx * nz);
    const colors = new Float32Array(nx * nz * 3);
    const theme = this.def.theme;
    const grass = col(theme === 'industrial' ? 0x9aa86a : theme === 'suburb' ? 0x5cc44a : 0x7cc456);
    const grass2 = col(theme === 'industrial' ? 0xb8a878 : 0x8fd860);
    const paved = col(theme === 'industrial' ? 0xcfc4b0 : 0xd8d2c8);
    const dirt = col(0xc8a070);
    const sand = col(0xf0dca0);
    const lotC = col(0x9c9ca4);
    const tm = this.def.layout.terrain || {};
    for (let gz = 0; gz < nz; gz++) for (let gx = 0; gx < nx; gx++) {
      const x = x0 + gx * cell, z = z0 + gz * cell;
      const k = gz * nx + gx;
      const rc = this.roadCoords(x, z);
      const nz0 = noise(x * 0.01, z * 0.01), nz1 = noise(x * 0.05 + 7, z * 0.05 + 3);
      let roadY = rc ? rc.y : 0;
      const d = rc ? rc.d : 1e4;
      const edge = hw + sw;
      const hills = (tm.hills || 0) * (nz0 - 0.4) * 2;
      const far = (tm.baseY ?? 0) + hills;
      let y;
      if (d < edge - 0.5) {
        y = roadY - 0.35;
        // steep road (kickers): sink deeper so the planar 8 m terrain triangles never bulge through the asphalt
        // between their vertices (same rule FIX-FOREST uses for forest tracks)
        const S = this.path.samples, n = S.length, pa = S[(rc.i + n - 2) % n].position, pb = S[(rc.i + 2) % n].position;
        const slope = Math.abs(pb.y - pa.y) / (Math.hypot(pb.x - pa.x, pb.z - pa.z) || 1);
        if (slope > 0.04) y -= (slope - 0.04) * 5;
      } else {
        const k2 = THREE.MathUtils.smoothstep(d, edge + 8, edge + 90);
        y = THREE.MathUtils.lerp(roadY + 0.08, far, k2);
        for (const sc of this.shortcuts) {
          let bd = Infinity, by = 0;
          for (const q of sc.pts) { const dd = (q.x - x) ** 2 + (q.z - z) ** 2; if (dd < bd) { bd = dd; by = q.y; } }
          bd = Math.sqrt(bd);
          if (bd < sc.width / 2 + 3) { y = Math.min(y, by - 0.4); }
          else if (bd < sc.width / 2 + 16) { const kk = (bd - sc.width / 2 - 3) / 13; y = THREE.MathUtils.lerp(by - 0.1, y, kk * kk * (3 - 2 * kk)); }
        }
      }
      let c = (tm.paved === 'all' || (d < edge + 30 && tm.paved !== false)) ? (tm.paved === 'all' && d > edge + 30 ? shade(paved, 0.9 + nz0 * 0.12) : paved) : (nz1 > 0.55 ? grass2 : grass);
      if (tm.paved === 'near' && d > edge + 30) c = nz1 > 0.55 ? grass2 : grass;
      if (rc && d > edge + 0.5) { const bo2 = rc.lat < 0 ? this.barrierOffset.L[rc.i] : this.barrierOffset.R[rc.i]; if (bo2 > edge + 4 && d < bo2 + 1 && this.def.theme !== 'suburb') c = this.def.theme === 'beach' ? dirt : lotC; }
      if (this.waterMask && !this.waterField && this.waterMask(x, z) && d > edge + 3) { y = (this.waterLevel ?? -2) - 7; c = sand; }
      if (tm.sandy) c = d < edge + 22 ? paved : nz0 > 0.74 ? (nz1 > 0.5 ? grass2 : grass) : shade(sand, 0.94 + nz1 * 0.1);
      if (theme === 'forest' || this.waterField) { const o = forestTerrainColor(this, x, z, rc, d, edge, y, c, nz0, nz1); y = o.y; c = o.c; } // FIX-FOREST: forest floor + lake/river banks
      h[k] = y;
      const j = 0.92 + nz1 * 0.16;
      colors[k * 3] = c[0] * j; colors[k * 3 + 1] = c[1] * j; colors[k * 3 + 2] = c[2] * j;
    }
    this.terrain = { x0, z0, cell, nx, nz, h };
    // mesh
    const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
    for (let gz = 0; gz < nz; gz++) for (let gx = 0; gx < nx; gx++) {
      const k = gz * nx + gx;
      pos[k * 3] = x0 + gx * cell; pos[k * 3 + 1] = h[k]; pos[k * 3 + 2] = z0 + gz * cell;
      uv[k * 2] = gx * cell / 6; uv[k * 2 + 1] = gz * cell / 6;
    }
    const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    let q = 0;
    for (let gz = 0; gz < nz - 1; gz++) for (let gx = 0; gx < nx - 1; gx++) {
      const a = gz * nx + gx, b = a + 1, c = a + nx, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, this.materials.terrain);
    mesh.receiveShadow = true; mesh.name = 'terrain';
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    const cd = RAPIER.ColliderDesc.trimesh(pos, idx).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static);
    const c = this.ctx.physics.world.createCollider(cd, this.staticBody);
    this.ctx.physics.register(c, { kind: 'static', material: 'concrete', surface: this.def.theme === 'industrial' ? 'dirt' : 'grass' });
    // water plane
    if (this.waterLevel !== null && this.waterMask) {
      const wb = this.sets.get('water');
      const W = 1400;
      const cx = (this.field.x0 + (this.field.nx * this.field.cell) / 2), cz = (this.field.z0 + (this.field.nz * this.field.cell) / 2);
      const y = this.waterLevel;
      if (this.waterField) { // FIX-FOREST: lakes/rivers: only over the water bodies, never past the terrain edge (no endless sea)
        const b = this.waterField.bounds(30), tx1 = x0 + (nx - 1) * cell, tz1 = z0 + (nz - 1) * cell;
        const ax = Math.max(b.x0, x0), bx = Math.min(b.x1, tx1), az = Math.max(b.z0, z0), bz = Math.min(b.z1, tz1);
        if (bx > ax && bz > az) wb.quad(new THREE.Vector3(ax, y, bz), new THREE.Vector3(bx, y, bz), new THREE.Vector3(bx, y, az), new THREE.Vector3(ax, y, az), [ax / 12, az / 12, bx / 12, bz / 12], [1, 1, 1]);
      } else wb.quad(new THREE.Vector3(cx - W, y, cz + W), new THREE.Vector3(cx + W, y, cz + W), new THREE.Vector3(cx + W, y, cz - W), new THREE.Vector3(cx - W, y, cz - W), [0, 0, W / 12, W / 12], [1, 1, 1]);
    }
  }

  _buildBarriers() {
    const S = this.path.samples, n = S.length;
    const style = this.def.layout.barrier || 'jersey';
    const fl = this.sets.get('flat'), spons = this.sets.get('sponsors');
    const step = 4;
    for (const side of ['L', 'R']) {
      const sg = side === 'L' ? -1 : 1;
      const offs = this.barrierOffset[side];
      for (let i = 0; i < n; i += step) {
        const j = (i + step) % n;
        const pa = S[i].position, pb = S[j].position, ra = this.rights[i], rb = this.rights[j];
        const a = new THREE.Vector3(pa.x + ra.x * sg * (offs[i] + 0.4), pa.y, pa.z + ra.z * sg * (offs[i] + 0.4));
        const b = new THREE.Vector3(pb.x + rb.x * sg * (offs[j] + 0.4), pb.y, pb.z + rb.z * sg * (offs[j] + 0.4));
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len < 0.1) continue;
        const yaw = Math.atan2(b.x - a.x, b.z - a.z);
        const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, my = Math.min(a.y, b.y);
        if (this._nearShortcut(mx, mz, 2.5) || this._nearShortcut(a.x, a.z, 1.0) || this._nearShortcut(b.x, b.z, 1.0)) continue;
        this._staticBox(mx, my + 1.6, mz, 0.4, 2.2, len / 2 + 0.25, yaw, style === 'timber' ? 'wood' : 'concrete');
        // visible barrier (follows the slope a->b)
        const yA = a.y + 0.16, yB = b.y + 0.16;
        const nrm = new THREE.Vector3(-sg * Math.cos(yaw), 0, sg * Math.sin(yaw)); // facing the road
        const off = (p, d) => new THREE.Vector3(p.x + nrm.x * d, p.y, p.z + nrm.z * d);
        const A0 = new THREE.Vector3(a.x, yA - 0.4, a.z), B0 = new THREE.Vector3(b.x, yB - 0.4, b.z);
        if (style === 'jersey' || style === 'concrete') {
          const hgt = style === 'jersey' ? 1.15 : 1.4;
          const fA = off(A0, 0.38), fB = off(B0, 0.38);
          const front = [fA, fB, new THREE.Vector3(fB.x, yB + hgt, fB.z), new THREE.Vector3(fA.x, yA + hgt, fA.z)];
          if (sg > 0) front.reverse();
          // sponsor band on the upper face, white concrete below
          const mid = 0.45;
          const fm = (p, y) => new THREE.Vector3(p.x, y, p.z);
          const q0 = [fm(fA, yA - 0.4), fm(fB, yB - 0.4), fm(fB, yB + mid), fm(fA, yA + mid)];
          const q1 = [fm(fA, yA + mid), fm(fB, yB + mid), fm(fB, yB + hgt), fm(fA, yA + hgt)];
          const sU0 = (i * 2) / 64, sU1 = ((i + step) * 2) / 64;
          if (sg < 0) { fl.quad(q0[0], q0[1], q0[2], q0[3], null, col(0xf2f0ea)); spons.quad(q1[0], q1[1], q1[2], q1[3], [sU0, 0, sU1, 1], [1, 1, 1]); }
          else { fl.quad(q0[1], q0[0], q0[3], q0[2], null, col(0xf2f0ea)); spons.quad(q1[1], q1[0], q1[3], q1[2], [-sU1, 0, -sU0, 1], [1, 1, 1]); }
          // top
          const tA = off(A0, -0.38), tB = off(B0, -0.38);
          const top = [fm(fA, yA + hgt), fm(fB, yB + hgt), fm(tB, yB + hgt), fm(tA, yA + hgt)];
          if (sg < 0) fl.quad(top[0], top[1], top[2], top[3], null, col(0xd8d4cc)); else fl.quad(top[1], top[0], top[3], top[2], null, col(0xd8d4cc));
          const back = [fm(tB, yB - 0.4), fm(tA, yA - 0.4), fm(tA, yA + hgt), fm(tB, yB + hgt)];
          if (sg < 0) fl.quad(back[0], back[1], back[2], back[3], null, col(0xb8b4ac)); else fl.quad(back[1], back[0], back[3], back[2], null, col(0xb8b4ac));
        } else if (style === 'hedge') {
          const hb = this.sets.get('leaves');
          const c0 = col(0x3f9e38), c1 = col(0x56b848);
          hb.box(mx, my + 0.7, mz, 1.3, 1.8, len + 0.3, yaw, { color: (i / step) % 2 ? c0 : c1, colors: { py: c1 } });
        } else if (style === 'timber') { // FIX-FOREST: log-rail fence on wooden posts (bridge spans: painted railing)
          forestBarrierSegment(this, { a, b, A0, B0, yA, yB, yaw, sg, i, off, len });
        } else if (style === 'guardrail') {
          const fA = off(A0, 0.2), fB = off(B0, 0.2);
          const fm = (p, y) => new THREE.Vector3(p.x, y, p.z);
          const gq = [fm(fA, yA + 0.45), fm(fB, yB + 0.45), fm(fB, yB + 0.85), fm(fA, yA + 0.85)];
          const met = this.sets.get('metal');
          if (sg < 0) met.quad(gq[0], gq[1], gq[2], gq[3], null, col(0xd8dde2)); else met.quad(gq[1], gq[0], gq[3], gq[2], null, col(0xd8dde2));
          met.box(a.x, a.y + 0.4, a.z, 0.12, 0.9, 0.12, yaw, { color: col(0x9aa0a6) });
          // low concrete curb behind
          fl.box(mx, my + 0.05, mz, 0.6, 0.5, len, yaw, { color: col(0xd0ccc4) });
        }
      }
    }
  }

  _buildStartGantry() {
    const s = this.path.sample(0);
    const hw = this.hw, p = s.position, r = s.right, yaw = Math.atan2(s.tangent.x, s.tangent.z);
    const fl = this.sets.get('flat'), met = this.sets.get('metal');
    const span = hw + 2.2;
    for (const sg of [-1, 1]) {
      const x = p.x + r.x * span * sg, z = p.z + r.z * span * sg;
      met.box(x, p.y + 4.5, z, 0.9, 9, 0.9, yaw, { color: col(0xe8e8ec) });
      fl.box(x, p.y + 0.4, z, 1.6, 0.8, 1.6, yaw, { color: col(0xe0281e) });
      this._staticBox(x, p.y + 4.5, z, 0.45, 4.5, 0.45, yaw, 'metal');
    }
    // truss beam + banner
    met.box(p.x, p.y + 8.7, p.z, 0.6, 0.6, 1, yaw, { color: col(0xe8e8ec) });
    const beam = new THREE.Vector3(r.x * span, 0, r.z * span);
    const bl = this.sets.get('banner');
    for (const fz of [-0.35, 0.35]) {
      const c = new THREE.Vector3(p.x + s.tangent.x * fz, p.y + 7.6, p.z + s.tangent.z * fz);
      const a0 = c.clone().sub(beam), a1 = c.clone().add(beam);
      const h = 2.0;
      const q = [new THREE.Vector3(a0.x, c.y - h / 2, a0.z), new THREE.Vector3(a1.x, c.y - h / 2, a1.z), new THREE.Vector3(a1.x, c.y + h / 2, a1.z), new THREE.Vector3(a0.x, c.y + h / 2, a0.z)];
      if (fz < 0) bl.quad(q[0], q[1], q[2], q[3], [0, 0, 1, 1], [1, 1, 1]); else bl.quad(q[1], q[0], q[3], q[2], [0, 0, 1, 1], [1, 1, 1]);
    }
    const bm = new MeshBuilder();
    met.box(p.x, p.y + 8.85, p.z, span * 2 + 1, 0.5, 1.0, yaw, { color: col(0xd0d4da) });
    // checkered start line decal across the road
    const ck = this.sets.get('checker');
    const t = s.tangent, w = 1.6;
    const y = p.y + 0.03;
    const L0 = new THREE.Vector3(p.x - r.x * hw - t.x * w, y, p.z - r.z * hw - t.z * w), R0 = new THREE.Vector3(p.x + r.x * hw - t.x * w, y, p.z + r.z * hw - t.z * w);
    const R1 = new THREE.Vector3(p.x + r.x * hw + t.x * w, y, p.z + r.z * hw + t.z * w), L1 = new THREE.Vector3(p.x - r.x * hw + t.x * w, y, p.z - r.z * hw + t.z * w);
    ck.quad(L0, R0, R1, L1, [0, 0, 4, 1], [1, 1, 1], new THREE.Vector3(0, 1, 0));
    void bm;
  }

  _inSpan(t, a, b) { return a <= b ? (t >= a && t <= b) : (t >= a || t <= b); }

  _nearShortcut(x, z, pad = 0) {
    for (const sc of this.shortcuts || []) {
      const r = sc.width / 2 + pad;
      for (const q of sc.pts) if ((q.x - x) ** 2 + (q.z - z) ** 2 < r * r) return sc;
    }
    return null;
  }

  /** Shortcut centerlines (alleys / dirt roads) branching off the road and rejoining later (layout.shortcuts). */
  _planShortcuts() {
    this.shortcuts = [];
    const L = this.def.layout, P = this.path, S = P.samples, n = S.length, hw = this.hw, sw = this.sw;
    for (const def of L.shortcuts || []) {
      const near = (pos) => { let best = 0, bd = Infinity; for (let i = 0; i < n; i++) { const p = S[i].position; const d = (p.x - pos[0]) ** 2 + (p.z - pos[1]) ** 2; if (d < bd) { bd = d; best = i; } } return best; };
      const iA = near(def.from), iB = near(def.to);
      const side = def.side === 'L' ? -1 : 1;
      const edge = (i, k) => { const p = S[i].position, r = this.rights[i]; return new THREE.Vector3(p.x + r.x * side * k, p.y + 0.16, p.z + r.z * side * k); };
      const ctrl = [edge(iA, hw - 2), edge(iA, hw + sw + 4), ...def.via.map((v) => new THREE.Vector3(v[0], 0, v[1])), edge(iB, hw + sw + 4), edge(iB, hw - 2)];
      const tA = S[iA].tangent, tB = S[iB].tangent;
      ctrl[1].addScaledVector(tA, 10); ctrl[ctrl.length - 2].addScaledVector(tB, -10);
      const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal');
      const len = curve.getLength();
      const m = Math.max(20, Math.ceil(len / 2));
      const raw = curve.getSpacedPoints(m);
      const y0 = ctrl[0].y, y1 = ctrl[ctrl.length - 1].y;
      const pts = raw.map((p, k) => {
        const f = k / m;
        let y = y0 + (y1 - y0) * f;
        if (def.jump) {
          const s2 = f * len, s0 = def.jump.at * len, up = def.jump.up || 16, dn = def.jump.down || 22, h = def.jump.h || 2.6;
          if (s2 >= s0 && s2 <= s0 + up) { const u = (s2 - s0) / up; y += h * u * u; }
          else if (s2 > s0 + up && s2 <= s0 + up + dn) { const u = (s2 - s0 - up) / dn; y += h * (0.5 + 0.5 * Math.cos(Math.PI * u)); }
        }
        return new THREE.Vector3(p.x, y, p.z);
      });
      this.shortcuts.push({ def, pts, width: def.width || 9, len, tA: iA / n, tB: iB / n, surface: def.surface || 'asphalt', style: def.style || 'alley', side });
    }
  }

  /**
   * Kickers must not drop off at the sides (a car hitting one half-on used to flip):
   *  - main-road jumps raise road + sidewalk into a causeway. Where a verge lies between the sidewalk and the barrier
   *    (barrier follows the raised profile) the verge is raised into a deck up to the barrier, and outside the barrier a
   *    slope runs down to the terrain so nothing floats.
   *  - shortcut kickers (narrow dirt ramps) get sloped side wings down to the terrain on both sides.
   * Visual + physics (static trimesh).
   */
  _buildJumpWings() {
    const S = this.path.samples, n = S.length, hw = this.hw, sw = this.sw;
    const theme = this.def.theme;
    const verge = theme === 'suburb' ? col(0x5cc44a) : theme === 'beach' ? col(0xf0dca0) : theme === 'forest' ? col(0x74c454) : col(0xd8d2c8);
    const fl = this.sets.get('flat');
    const phys = new MeshBuilder();
    const quadUp = (a, b, c, d, color) => {
      // keep faces pointing up (flip winding if needed), push visual + physics
      const nx = (c.y - a.y) * (d.z - b.z) - (c.z - a.z) * (d.y - b.y);
      const ny = (c.z - a.z) * (d.x - b.x) - (c.x - a.x) * (d.z - b.z);
      if (ny < 0 || (ny === 0 && nx < 0)) { const t = b; b = d; d = t; }
      fl.quad(a, b, c, d, null, color);
      const k = phys.pos.length / 3;
      for (const q of [a, b, c, d]) phys.pos.push(q.x, q.y, q.z);
      phys.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
    };
    const tH = (x, z) => { const y = this._terrainH(x, z); return Number.isFinite(y) ? y : 0; };
    // --- main-road jumps
    if (this.cross) {
      for (const j of this.jumps) {
        const i0 = Math.floor(j.t0 * n) - 6, i1 = Math.ceil(j.t1 * n) + 6;
        for (const side of ['L', 'R']) {
          const sg = side === 'R' ? 1 : -1;
          const rows = [];
          for (let ii = i0; ii <= i1; ii++) {
            const i = ((ii % n) + n) % n;
            const p = S[i].position, rgt = this.rights[i], bo = this.barrierOffset[side][i];
            const at = (lat, y) => new THREE.Vector3(p.x + rgt.x * sg * lat, y, p.z + rgt.z * sg * lat);
            const edgeY = p.y + 0.16;
            const hasVerge = bo > hw + sw + 0.6;
            const inner = hasVerge ? hw + sw : bo + 0.6;           // deck starts at the sidewalk edge (verge) or behind the barrier
            const deckEnd = hasVerge ? bo + 0.9 : inner;           // raised deck runs to just behind the barrier
            const gOut = tH(p.x + rgt.x * sg * (deckEnd + 4), p.z + rgt.z * sg * (deckEnd + 4));
            const drop = edgeY - gOut;
            const W = Math.min(12, Math.max(0, drop) * 1.7);
            const outY = tH(p.x + rgt.x * sg * (deckEnd + W), p.z + rgt.z * sg * (deckEnd + W)) - 0.15;
            rows.push({ ok: drop > 0.2, deck: hasVerge, a: at(inner, Math.max(edgeY, tH(p.x + rgt.x * sg * inner, p.z + rgt.z * sg * inner) + 0.05)),
              b: at(deckEnd, Math.max(edgeY, gOut + 0.05)), c: at(deckEnd + W, outY) });
          }
          for (let k = 0; k < rows.length - 1; k++) {
            const A = rows[k], B = rows[k + 1];
            if (!A.ok && !B.ok) continue;
            if (A.deck && B.deck) quadUp(A.a, A.b, B.b, B.a, verge);
            quadUp(A.b, A.c, B.c, B.b, shade(verge, 0.9));
          }
        }
      }
    }
    // --- shortcut kickers
    for (const sc of this.shortcuts || []) {
      if (!sc.def.jump) continue;
      const pts = sc.pts, m = pts.length, half = sc.width / 2;
      const color = sc.surface === 'dirt' ? col(0xb88a58) : shade(verge, 0.95);
      for (const sg of [-1, 1]) {
        const rows = [];
        for (let k = 0; k < m; k++) {
          const a = pts[Math.max(0, k - 1)], b = pts[Math.min(m - 1, k + 1)];
          const tx = b.x - a.x, tz = b.z - a.z, tl = Math.hypot(tx, tz) || 1;
          const rx = -tz / tl * sg, rz = tx / tl * sg;
          const e = new THREE.Vector3(pts[k].x + rx * half, pts[k].y, pts[k].z + rz * half);
          const g = tH(e.x + rx * 3, e.z + rz * 3);
          const drop = e.y - g;
          const W = Math.min(9, Math.max(0, drop) * 2.6);
          rows.push({ ok: drop > 0.2, e, o: new THREE.Vector3(e.x + rx * W, tH(e.x + rx * W, e.z + rz * W) - 0.1, e.z + rz * W) });
        }
        for (let k = 0; k < rows.length - 1; k++) {
          const A = rows[k], B = rows[k + 1];
          if (!A.ok && !B.ok) continue;
          quadUp(A.e, A.o, B.o, B.e, color);
        }
      }
    }
    if (phys.idx.length) this._trimesh(phys, theme === 'suburb' || theme === 'forest' ? 'grass' : 'asphalt', 'concrete', 0.9);
  }

  _buildShortcuts() {
    for (const sc of this.shortcuts) {
      const dirt = sc.surface === 'dirt' || sc.style === 'park';
      const tunnel = sc.style === 'tunnel' || sc.style === 'warehouse';
      const park = sc.style === 'park';
      const rb = this.sets.get(dirt ? 'dirt' : 'roadPlain');
      const fl = this.sets.get('flat');
      const wallSet = this.sets.get(sc.style === 'alley' ? 'f_brick' : sc.style === 'warehouse' ? 'f_warehouse' : sc.style === 'tunnel' ? 'f_concrete' : 'wood');
      const phys = new MeshBuilder();
      const pts = sc.pts, m = pts.length, hw = sc.width / 2;
      let sAcc = 0;
      const lefts = [], rights = [];
      for (let k = 0; k < m; k++) {
        const a = pts[Math.max(0, k - 1)], b = pts[Math.min(m - 1, k + 1)];
        const tx = b.x - a.x, tz = b.z - a.z, tl = Math.hypot(tx, tz) || 1;
        const rx = -tz / tl, rz = tx / tl;
        lefts.push(new THREE.Vector3(pts[k].x - rx * hw, pts[k].y, pts[k].z - rz * hw));
        rights.push(new THREE.Vector3(pts[k].x + rx * hw, pts[k].y, pts[k].z + rz * hw));
      }
      const up = new THREE.Vector3(0, 1, 0);
      const tint = park ? col(0xb8d878) : dirt ? col(0xffffff) : col(0xd8d8dc);
      const wallTint = sc.style === 'alley' ? col(0xc86048) : sc.style === 'warehouse' ? col(0x8ec0dc) : sc.style === 'tunnel' ? col(0x9aa4ae) : col(0xe8d0a0);
      for (let k = 0; k < m - 1; k++) {
        const ds = pts[k].distanceTo(pts[k + 1]);
        const v0 = sAcc / 8, v1 = (sAcc + ds) / 8; sAcc += ds;
        rb.quad(lefts[k], rights[k], rights[k + 1], lefts[k + 1], [0, v0, sc.width / 8, v1], tint, up);
        const u = rb.uv.length - 8; rb.uv[u] = 0; rb.uv[u + 1] = v0; rb.uv[u + 2] = sc.width / 8; rb.uv[u + 3] = v0; rb.uv[u + 4] = sc.width / 8; rb.uv[u + 5] = v1; rb.uv[u + 6] = 0; rb.uv[u + 7] = v1;
        const b = phys.pos.length / 3;
        for (const q of [lefts[k], rights[k], rights[k + 1], lefts[k + 1]]) phys.pos.push(q.x, q.y, q.z);
        phys.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
        fl.quad(new THREE.Vector3(lefts[k + 1].x, lefts[k + 1].y - 1.5, lefts[k + 1].z), new THREE.Vector3(lefts[k].x, lefts[k].y - 1.5, lefts[k].z), lefts[k], lefts[k + 1], null, col(park ? 0x5a8a40 : 0x8a7a66));
        fl.quad(new THREE.Vector3(rights[k].x, rights[k].y - 1.5, rights[k].z), new THREE.Vector3(rights[k + 1].x, rights[k + 1].y - 1.5, rights[k + 1].z), rights[k + 1], rights[k], null, col(park ? 0x5a8a40 : 0x8a7a66));
      }
      this._trimesh(phys, park ? 'grass' : sc.surface, 'concrete', 1.0);
      // open park detours: no walls (hedge posts only); tunnels/alleys/construction keep walls
      if (!park) {
        const wallH = sc.style === 'alley' ? 6 : tunnel ? (sc.style === 'tunnel' ? 7 : 9) : 2.4;
        const stepK = 3;
        for (const side of [lefts, rights]) {
          for (let k = 0; k < m - stepK; k += stepK) {
            const a = side[k], b = side[k + stepK];
            const mid = new THREE.Vector3((a.x + b.x) / 2, 0, (a.z + b.z) / 2);
            const rc = this.roadCoords(mid.x, mid.z);
            if (rc && rc.d < this.hw + this.sw + 1.5) continue;
            const len = Math.hypot(b.x - a.x, b.z - a.z);
            const yaw = Math.atan2(b.x - a.x, b.z - a.z);
            const yb = Math.min(a.y, b.y) - 1.2;
            const q = [new THREE.Vector3(a.x, yb, a.z), new THREE.Vector3(b.x, yb, b.z), new THREE.Vector3(b.x, b.y + wallH, b.z), new THREE.Vector3(a.x, a.y + wallH, a.z)];
            const uvW = sc.style !== 'construction' ? [0, 0, len / 16, (wallH + 1.2) / 14] : [0, 0, len / 2, (wallH + 1.2) / 2];
            wallSet.quad(q[0], q[1], q[2], q[3], uvW, wallTint);
            wallSet.quad(q[1], q[0], q[3], q[2], uvW, shade(wallTint, 0.85));
            this._staticBox(mid.x, (a.y + b.y) / 2 + 1.0, mid.z, 0.3, 2.6, len / 2 + 0.3, yaw, sc.style === 'alley' || tunnel ? 'concrete' : 'wood');
          }
        }
        if (tunnel) {
          const met = this.sets.get('metal');
          const roofH = sc.style === 'tunnel' ? 7 : 9;
          for (let k = 8; k < m - 9; k++) {
            const yl = lefts[k].y + roofH, yr = rights[k].y + roofH, yl2 = lefts[k + 1].y + roofH, yr2 = rights[k + 1].y + roofH;
            const A = new THREE.Vector3(lefts[k].x, yl, lefts[k].z), B = new THREE.Vector3(rights[k].x, yr, rights[k].z), C2 = new THREE.Vector3(rights[k + 1].x, yr2, rights[k + 1].z), D = new THREE.Vector3(lefts[k + 1].x, yl2, lefts[k + 1].z);
            const roofCol = sc.style === 'tunnel' ? (k % 8 < 1 ? 0xfff0a0 : 0x6a7078) : (k % 6 < 1 ? 0xfff6c0 : 0x9aa4ae);
            met.quad(A, B, C2, D, null, col(roofCol));
            this.sets.get('neon').quad(B, A, D, C2, null, col(sc.style === 'tunnel' ? (k % 8 < 1 ? 0xffe8a0 : 0x788088) : (k % 6 < 1 ? 0xfff4c8 : (k % 2 ? 0x9eb0c0 : 0x95a8b8))));
          }
          // portal lips at both mouths
          for (const k of [6, m - 8]) {
            const a = pts[k], b = pts[Math.min(m - 1, k + 1)];
            const ey = Math.atan2(b.x - a.x, b.z - a.z);
            this.sets.get('hazard').box(a.x, a.y + roofH * 0.55, a.z, sc.width + 1.4, roofH * 0.9, 0.5, ey, { color: [1, 1, 1] });
          }
        }
      } else {
        // low hedge posts / planters mark the open park cut without boxing the car in
        for (const side of [lefts, rights]) {
          for (let k = 10; k < m - 10; k += 5) {
            const a = side[k];
            fl.box(a.x, a.y + 0.55, a.z, 0.45, 1.1, 0.45, 0, { color: col(0x3a9e34) });
          }
        }
      }
      const e = pts[Math.min(m - 1, 6)], e2 = pts[Math.min(m - 1, 7)];
      const ey = Math.atan2(e2.x - e.x, e2.z - e.z);
      this.sets.get('hazard').box(e.x, e.y + (park ? 2.4 : 5.2), e.z, sc.width + 1, 0.8, 0.3, ey, { color: [1, 1, 1] });
    }
  }

  getRespawn(t) {
    t = ((t % 1) + 1) % 1;
    for (const j of this.jumps) {
      const len = (j.t1 - j.t0 + 1) % 1;
      let d = t - j.t0; if (d < 0) d += 1;
      if (d <= len) { t = (j.t1 + 0.004) % 1; break; }
    }
    const s = this.path.sample(t);
    const pos = s.position.clone(); pos.y += 1.2;
    const q = new THREE.Quaternion().setFromUnitVectors(FWD, s.tangent.clone().setY(0).normalize());
    return { position: pos, quaternion: q };
  }

  isInWater(pos) {
    if (this.waterLevel === null || !pos) return false;
    if (pos.y > this.waterLevel + 0.2) return false;
    if (this.isInWaterXZ) return this.isInWaterXZ(pos.x, pos.z);
    if (!this.waterMask) return false;
    const rc = this.roadCoords(pos.x, pos.z);
    if (rc && rc.d < this.hw + this.sw + 2) return false;
    return this.waterMask(pos.x, pos.z);
  }

  getMinimap() {
    if (this._minimap) return this._minimap;
    const S = this.path.samples;
    const points = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < S.length; i += 2) {
      const p = S[i].position; points.push([p.x, p.z]);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    const pad = 20;
    const shortcuts = (this.shortcuts || []).map((sc) => sc.pts.filter((_, i) => i % 2 === 0).map((q) => [q.x, q.z]));
    this._minimap = { points, shortcuts, bounds: { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad } };
    return this._minimap;
  }

  fixedUpdate(dt) {
    try { this.props?.fixedUpdate(dt); } catch (e) { console.error('[track] fixedUpdate', e); }
  }

  update(dt, camera) {
    try {
      this.props?.update(dt, camera);
      for (const a of this.animated) a(dt, camera);
      this.life?.update(dt, camera);
      this.environment?.update(dt, camera);
    } catch (e) { console.error('[track] update', e); }
  }

  dispose() {
    try { this.props?.dispose(); } catch (e) { console.error(e); }
    try { this.life?.dispose(); } catch (e) { console.error(e); }
    const physics = this.ctx.physics;
    for (const b of this.bodies) { try { physics.removeBody(b); } catch {} }
    this.bodies = [];
    this.ctx.scene.remove(this.group);
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    for (const m of Object.values(this.materials)) { try { m.dispose(); } catch {} }
    for (const d of this.disposables) { try { d.dispose(); } catch {} }
    this.environment?.dispose();
  }
}
