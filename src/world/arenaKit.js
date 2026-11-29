// WORLD (FIX-DERBY2): shared building blocks for the derby arenas (arena.js = Scrapbowl, arenaParking.js, arenaFigure8.js,
// arenaSky.js). Everything here is deterministic (no Math.random) so every peer builds the same arena.
//
//   makeRampBuilder(track, rampFoot)   -> ramp(cx, cz, yaw, w, l, h, flatTop?, backRun?, y0?)  drivable-from-every-side kicker /
//                                         table-top (FIX-DERBY geometry: wooden incline + top, 21° hazard flanks, 22° back)
//   onRampFn(rampFoot)                 -> (x, z, margin) => bool
//   spawnSafety(spawns)                -> {onSpawn(x, z), unsafeForBoom(x, z, laneLen)}   spawns: [{x, z, fx, fz}]
//   makeBarrier(track, prop)           heavy two-way tire barrier (derby wall rules, see FIX-DERBY.md)
//   canvasTexture(track, w, h, draw)   CanvasTexture owned by the track (disposed with it)
//   ownMesh(track, builder, material, {shadow})  a mesh outside the BuilderSet (own material / no shadow casting)
//   addStand(track, ax, az, bx, bz, y0, tiers, outX, outZ)  straight grandstand segment facing away from (outX, outZ)
//   spreadOrder(n)                     slot order so the first k spawn slots are spread over the whole arena
//   segDist(px, pz, ax, az, bx, bz)    distance point -> segment (XZ)
import * as THREE from 'three';
import { MeshBuilder, col, shade } from './geom.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
export const TIRE_BARRIER_MASS = 1400, TIRE_BARRIER_HARDNESS = 0.8;
const FLANK_DEG = 21, BACK_DEG = 22;

/** Kicker / table-top builder (see arena.js header). Footprints are pushed to rampFoot. */
export function makeRampBuilder(track, rampFoot) {
  const sets = track.sets;
  const FLANK = 1 / Math.tan(FLANK_DEG * Math.PI / 180), BACKR = 1 / Math.tan(BACK_DEG * Math.PI / 180);
  /** Local frame: +z = up the incline; w wide, incline + flat top = l long, h high; backRun = length of the back slope
   *  (default: BACK_DEG); y0 = ground height. Returns the footprint {cx, cz, cs, sn, xr, z0, z1, h, hw, ztop, y0}. */
  return (cx, cz, yaw, w, l, h, flatTop = 0, backRun = null, y0 = 0) => {
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const T = (lx, ly, lz) => V(cx + lx * cs + lz * sn, y0 + ly, cz - lx * sn + lz * cs);
    const hw = w / 2, sx = h * FLANK, zf = -l / 2, zk = l / 2 - Math.max(flatTop, 0.05), zb = l / 2, zz = zb + (backRun ?? h * BACKR);
    const P = {
      f0: T(-hw, 0, zf), f1: T(hw, 0, zf), k0: T(-hw, h, zk), k1: T(hw, h, zk), b0: T(-hw, h, zb), b1: T(hw, h, zb),
      gk0: T(-hw - sx, 0, zk), gk1: T(hw + sx, 0, zk), gb0: T(-hw - sx, 0, zb), gb1: T(hw + sx, 0, zb), gz0: T(-hw, 0, zz), gz1: T(hw, 0, zz),
    };
    const inner = T(0, h * 0.25, (zf + zb) / 2);
    const wood = sets.get('wood'), hz = sets.get('hazard');
    const pb = new MeshBuilder();
    const _n = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
    const face = (set, pts, uv, color) => {
      const [p0, p1, p2, p3 = p2] = pts;
      _a.subVectors(p2, p0); _b.subVectors(p3, p1); _n.crossVectors(_a, _b);
      _c.copy(p0).add(p1).add(p2).add(p3).multiplyScalar(0.25).sub(inner);
      const q = _n.dot(_c) >= 0 ? [p0, p1, p2, p3] : [p3, p2, p1, p0];
      set.quad(q[0], q[1], q[2], q[3], uv, color);
      const base = pb.pos.length / 3;
      for (const p of pts) pb.pos.push(p.x, p.y, p.z);
      if (pts.length === 4) pb.idx.push(base, base + 1, base + 2, base, base + 2, base + 3, base, base + 2, base + 1, base, base + 3, base + 2);
      else pb.idx.push(base, base + 1, base + 2, base, base + 2, base + 1);
    };
    const sideUv = [0, 0, (zz - zf) / 2, h / 2], white = [1, 1, 1];
    face(wood, [P.f1, P.f0, P.k0, P.k1], [0, 0, w / 2, (zk - zf) / 2], col(0xf0d8b0));
    face(wood, [P.k0, P.k1, P.b1, P.b0], [0, 0, w / 2, (zb - zk) / 2 + 0.01], col(0xe8c898));
    face(hz, [P.f0, P.gk0, P.k0], sideUv, white);
    face(hz, [P.f1, P.k1, P.gk1], sideUv, white);
    face(hz, [P.k0, P.gk0, P.gb0, P.b0], sideUv, white);
    face(hz, [P.k1, P.b1, P.gb1, P.gk1], sideUv, white);
    const backSet = backRun ? wood : hz;
    face(backSet, [P.b0, P.b1, P.gz1, P.gz0], backRun ? [0, 0, w / 2, (zz - zb) / 2] : [0, 0, w / 2, h / 2], backRun ? col(0xf0d8b0) : white);
    face(hz, [P.b0, P.gb0, P.gz0], sideUv, white);
    face(hz, [P.b1, P.gz1, P.gb1], sideUv, white);
    const collider = track._trimesh(pb, 'metal', 'wood', 0.9);
    const fp = { cx, cz, cs, sn, xr: hw + sx, z0: zf, z1: zz, zk, zb, h, hw, ztop: (zk + zb) / 2, y0, collider };
    rampFoot.push(fp);
    return fp;
  };
}

/** Local ramp coordinates of (x, z): {lx, lz} */
function rampLocal(f, x, z) { const dx = x - f.cx, dz = z - f.cz; return { lx: dx * f.cs - dz * f.sn, lz: dx * f.sn + dz * f.cs }; }

export function onRampFn(rampFoot) {
  return (x, z, margin = 0) => rampFoot.some((f) => {
    const { lx, lz } = rampLocal(f, x, z);
    return Math.abs(lx) < f.xr + margin && lz > f.z0 - margin && lz < f.z1 + margin;
  });
}

/** Height of the ramp surfaces at (x, z) above their base (0 off every ramp). */
export function rampHeightFn(rampFoot) {
  return (x, z) => {
    let best = 0;
    for (const f of rampFoot) {
      const { lx, lz } = rampLocal(f, x, z);
      if (Math.abs(lx) > f.xr || lz < f.z0 || lz > f.z1) continue;
      let h = lz < f.zk ? f.h * (lz - f.z0) / Math.max(0.1, f.zk - f.z0) : lz <= f.zb ? f.h : f.h * (1 - (lz - f.zb) / Math.max(0.1, f.z1 - f.zb));
      const ax = Math.abs(lx);
      if (ax > f.hw) h = Math.min(h, f.h * (1 - (ax - f.hw) / Math.max(0.1, f.xr - f.hw)));
      if (h > best) best = h;
    }
    return best;
  };
}

/** Spawn safety (FIX-DERBY rule): no explosives near a spawn slot or in the lane in front of it, no props on top of one. */
export function spawnSafety(spawns, { boomR = 14, laneW = 3.4, slotR = 4.5 } = {}) {
  return {
    onSpawn: (x, z) => spawns.some((s) => (x - s.x) ** 2 + (z - s.z) ** 2 < slotR * slotR),
    unsafeForBoom: (x, z, laneLen = 32) => {
      for (const s of spawns) {
        const dx = x - s.x, dz = z - s.z;
        if (dx * dx + dz * dz < boomR * boomR) return true;
        const along = dx * s.fx + dz * s.fz, lat = Math.abs(dx * s.fz - dz * s.fx);
        if (along > 0 && along < laneLen && lat < laneW) return true;
      }
      return false;
    },
  };
}

/** Make a placed prop a heavy derby barrier (a two-way body the car thuds into; Car.js rates it like a wall in derby). */
export function makeBarrier(track, p) {
  if (!p) return p;
  if (!track._barrierTypes) track._barrierTypes = new Map();
  let t = track._barrierTypes.get(p.kind);
  if (!t) { t = { ...p.type, mass: TIRE_BARRIER_MASS }; track._barrierTypes.set(p.kind, t); }
  p.type = t; p.hardness = TIRE_BARRIER_HARDNESS; p.barrier = true;
  return p;
}

/** Canvas texture owned by the track (sRGB, mipmapped; disposed with the track). */
export function canvasTexture(track, w, h, draw, { repeat = false, nearest = false } = {}) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (nearest) { t.magFilter = THREE.NearestFilter; }
  t.anisotropy = 4;
  track.disposables.push(t);
  return t;
}

/** Mesh outside the shared BuilderSet (own material, optional shadow casting). Disposed with the track group/materials. */
export function ownMesh(track, b, material, { castShadow = false, receiveShadow = true, name = 'arena_mesh' } = {}) {
  if (!b || b.isEmpty()) return null;
  const m = new THREE.Mesh(b.build(), material);
  m.castShadow = castShadow; m.receiveShadow = receiveShadow; m.name = name;
  m.matrixAutoUpdate = false; m.updateMatrix();
  track.group.add(m);
  if (!Object.values(track.materials).includes(material) && !track.disposables.includes(material)) track.disposables.push(material);
  return m;
}

/** Road-paint material (white/yellow lines, bay markings): polygon offset so it never z-fights the asphalt. */
export function paintMaterial(track) {
  if (!track.materials.arenaPaint) {
    track.materials.arenaPaint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  }
  return track.materials.arenaPaint;
}

/** Chain-link fence material (alpha-tested diamond mesh on a canvas texture, double sided), one per track. */
export function chainLinkMaterial(track) {
  if (track.materials.arenaLink) return track.materials.arenaLink;
  const tex = canvasTexture(track, 64, 64, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.strokeStyle = 'rgba(205,212,220,1)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.moveTo(-w / 2, h / 2); g.lineTo(w / 2, -h / 2); g.moveTo(w / 2, h * 1.5); g.lineTo(w * 1.5, h / 2);
    g.moveTo(w / 2, -h / 2); g.lineTo(w * 1.5, h / 2); g.moveTo(-w / 2, h / 2); g.lineTo(w / 2, h * 1.5); g.stroke();
  }, { repeat: true });
  track.materials.arenaLink = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.4 });
  return track.materials.arenaLink;
}

/** Rows of parked spectator cars (static low-poly boxes, no colliders) in the rectangle x0..x1, z0..z1 (rows along x). */
export function parkedCars(track, rng, x0, z0, x1, z1, yaw = 0, density = 0.8) {
  const fl = track.sets.get('flat'), gl = track.sets.get('glass');
  const COLS = [0xe8262a, 0x2a6ad8, 0xffd21a, 0x22b85a, 0xffffff, 0xff7a1a, 0x8a3ad0, 0x18a8d8, 0xd8d4cc, 0x30343c];
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  for (let z = z0; z <= z1; z += 6.5) for (let x = x0; x <= x1; x += 2.8) {
    if (rng.next() > density) continue;
    const wx = x * cs + z * sn, wz = -x * sn + z * cs, c = col(rng.pick(COLS)), y = yaw + (rng.next() < 0.5 ? 0 : Math.PI) + rng.range(-0.06, 0.06);
    fl.box(wx, 0.62, wz, 1.8, 0.62, 4.1, y, { color: c });
    fl.box(wx, 1.15, wz, 1.6, 0.5, 2.1, y, { color: shade(c, 0.9) });
    gl.box(wx, 1.17, wz, 1.62, 0.36, 2.0, y, { color: col(0x9fd8ff) });
  }
}

/**
 * Straight grandstand segment from (ax, az) to (bx, bz) at ground y0; rows rise AWAY from the arena side (outX, outZ is a
 * unit vector pointing away from the arena). tiers rows of 1.2 m.
 */
export function addStand(track, ax, az, bx, bz, y0, tiers, outX, outZ, { roof = true, color = 0x3a6ad8, roofColor = 0xe0281e } = {}) {
  const sets = track.sets, fl = sets.get('flat'), crowd = sets.get('crowd');
  const len = Math.hypot(bx - ax, bz - az);
  const step = 1.25, rise = 0.9;
  for (let t = 0; t < tiers; t++) {
    const o0 = t * step, o1 = o0 + step, y = y0 + 0.6 + t * rise;
    const p0 = V(ax + outX * o0, y, az + outZ * o0), p1 = V(bx + outX * o0, y, bz + outZ * o0);
    const q0 = V(ax + outX * o1, y, az + outZ * o1), q1 = V(bx + outX * o1, y, bz + outZ * o1);
    fl.quad(p0, p1, q1, q0, null, t % 2 ? col(color) : shade(col(color), 0.85));
    // riser (seat backs) with the crowd texture, facing the arena
    crowd.quad(V(q1.x, y, q1.z), V(q0.x, y, q0.z), V(q0.x, y + rise, q0.z), V(q1.x, y + rise, q1.z), [0, 0, len / 6, 1], [1, 1, 1]);
    // front face of the step
    fl.quad(V(p1.x, y - rise, p1.z), V(p0.x, y - rise, p0.z), V(p0.x, y, p0.z), V(p1.x, y, p1.z), null, col(0xd8d4cc));
  }
  const ob = tiers * step, top = y0 + 0.6 + tiers * rise, yb = Math.min(-0.1, y0 - 0.5);
  if (y0 > 0.2) fl.quad(V(bx, yb, bz), V(ax, yb, az), V(ax, y0 + 0.3, az), V(bx, y0 + 0.3, bz), null, col(0xc8c4bc)); // plinth (raised stands)
  const b0 = V(ax + outX * ob, yb, az + outZ * ob), b1 = V(bx + outX * ob, yb, bz + outZ * ob);
  fl.quad(b1, b0, V(b0.x, top + 3, b0.z), V(b1.x, top + 3, b1.z), null, col(0xe8e4dc));
  fl.quad(b0, b1, V(b1.x, top + 3, b1.z), V(b0.x, top + 3, b0.z), null, col(0xd8d4cc));
  // side walls
  for (const [sx, sz] of [[ax, az], [bx, bz]]) {
    const a = V(sx, yb, sz), b = V(sx + outX * ob, yb, sz + outZ * ob);
    fl.quad(a, b, V(b.x, top + 3, b.z), V(a.x, y0 + 1.2, a.z), null, col(0xd0ccc4));
    fl.quad(b, a, V(a.x, y0 + 1.2, a.z), V(b.x, top + 3, b.z), null, col(0xd0ccc4));
  }
  if (roof) {
    const r0 = V(ax - outX * 0.5, top + 4.5, az - outZ * 0.5), r1 = V(bx - outX * 0.5, top + 4.5, bz - outZ * 0.5);
    const r2 = V(b1.x, top + 3.4, b1.z), r3 = V(b0.x, top + 3.4, b0.z);
    fl.quad(r1, r0, r3, r2, null, col(roofColor));
    fl.quad(r0, r1, r2, r3, null, col(0xc8c8c8));
    const met = sets.get('metal');
    const n = Math.max(2, Math.round(len / 14));
    for (let i = 0; i <= n; i++) {
      const f = i / n, x = ax + (bx - ax) * f + outX * ob, z = az + (bz - az) * f + outZ * ob;
      met.box(x, (y0 + top + 4) / 2, z, 0.25, top + 4 - y0, 0.25, 0, { color: col(0xb8bec6) });
    }
  }
  return { depth: ob, top };
}

/** Slot order: the first k of n slots are spread over the whole list (van der Corput), then the rest. */
export function spreadOrder(n) {
  const out = [], used = new Set();
  for (let k = 0; out.length < n && k < n * 8; k++) {
    let v = 0, d = 0.5, x = k;
    while (x) { if (x & 1) v += d; d *= 0.5; x >>= 1; }
    const i = Math.floor(v * n);
    if (!used.has(i)) { used.add(i); out.push(i); }
  }
  for (let i = 0; i < n; i++) if (!used.has(i)) out.push(i);
  return out;
}

export function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
  let t = ((px - ax) * dx + (pz - az) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

/** Spawn points facing (cx, cz), ordered with spreadOrder; pts: [[x, z], ...] -> track.spawnPoints + returns safety list */
export function setSpawns(track, pts, cx = 0, cz = 0, y = 0.9, facing = null) {
  const FWD = new THREE.Vector3(0, 0, 1);
  const order = spreadOrder(pts.length);
  const safety = [];
  for (const i of order) {
    const [x, z] = pts[i];
    const yy = typeof y === 'function' ? y(x, z) + 0.9 : y;
    let fx, fz;
    if (facing) { [fx, fz] = facing(x, z, i); } else { fx = cx - x; fz = cz - z; }
    const l = Math.hypot(fx, fz) || 1; fx /= l; fz /= l;
    track.spawnPoints.push({ position: V(x, yy, z), quaternion: new THREE.Quaternion().setFromUnitVectors(FWD, V(fx, 0, fz)) });
    safety.push({ x, z, fx, fz });
  }
  return safety;
}
