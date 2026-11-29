// WORLD (FIX-FOREST): the 'forest' circuit theme — sunny pine forest and bright autumn woods.
//
// Hooks (called from Track.js / decor.js, everything deterministic from the track seed):
//   forestMaterials(track, std)        extra materials (gravel shoulder, flat-shaded foliage)          [Track._makeMaterials]
//   forestRoadSections(track)          track.gravel / track.bridge per-sample flags                     [Track._buildCircuit]
//   forestTerrainColor(track, ...)     forest floor colours, clearings, lake/river banks + beds         [Track._buildTerrain]
//   forestBarrierSegment(track, o)     'timber' barrier style: log rails on posts, railings on bridges  [Track._buildBarriers]
//   forestLandmarks(ctx)               bridges, lumber mill, lakeside, campsite, ranger tower, covered bridge, waterfall,
//                                      farm, entrance sign (reserve their footprints before props/trees) [decorateTrack]
//   decorateForest(ctx)                trail crossings, forest props, then trees/bushes/rocks in the free space [decorateTrack, last]
//
// Trees: chunked merged meshes (128 m tiles, one flat-shaded vertex-coloured material) so frustum culling works for the
// main view and the 150 m shadow frustum; templates are stamped straight into typed arrays (no per-tree objects).
// Trees in the first band behind the barrier get trunk colliders (identical on every peer); far trees are thinned on
// quality 'low' (cosmetic only, separate random stream).
import * as THREE from 'three';
import { makeRng, valueNoise2D } from '../core/rng.js';
import { col, shade, MeshBuilder } from './geom.js';
import { getTex, makeLabelTexture } from './textures.js';
import { crossingIndices } from './decor.js';
import { addBillboard } from './buildings.js';

export const forestSkirt = 2.6;                        // m: shoulder skirts reach down to the embankment terrain
export const FOREST_SHADOWLESS = ['shoulder', 'dirt']; // flat ground ribbons never cast shadows

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const sstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// ------------------------------------------------------------------------------------------------ palettes (BRIGHT)
const PALETTES = {
  pine: {
    meadow: col(0x74cc52), meadow2: col(0x92d85a), floor: col(0x5cb848), floor2: col(0x7ac24e), needles: col(0xb8a860),
    verge: col(0x7ccc58), lot: col(0xd2b88a), sand: col(0xead49c), bed: col(0x8fb89a), flowers: [0xffffff, 0xffe14a, 0xc88aff, 0xff7ab0],
  },
  autumn: {
    meadow: col(0xa8c84c), meadow2: col(0xc4cc52), floor: col(0xe0a040), floor2: col(0xd8b048), needles: col(0xd07a34),
    verge: col(0x9cc850), lot: col(0xd8b884), sand: col(0xe8d098), bed: col(0x98b48a), flowers: [0xffffff, 0xffd21a, 0xff8a3a, 0xff5a5a],
  },
};
export function forestPalette(track) { return PALETTES[track.def.layout?.foliage] || PALETTES.pine; }

function noiseOf(track) {
  if (!track._fNoise) { const s = (track.def.seed || 1); track._fNoise = valueNoise2D(s * 3 + 777); track._fNoise2 = valueNoise2D(s * 5 + 31); }
  return track._fNoise;
}
/** 0..1 tree density at (x, z): sunny clearings / meadows where the low-frequency noise dips. */
export function forestDensity(track, x, z) {
  const n = noiseOf(track);
  const a = n(x * 0.0085 + 11, z * 0.0085 - 7), b = track._fNoise2(x * 0.03, z * 0.03);
  return sstep(0.27, 0.47, a * 0.85 + b * 0.15);
}

// ------------------------------------------------------------------------------------------------ Track.js hooks
export function forestMaterials(track, std) {
  const M = track.materials;
  M.shoulder = std({ map: getTex('road_dirt'), vertexColors: true, roughness: 1 });
  M.foliage = std({ vertexColors: true, roughness: 0.82, flatShading: true });
}

/** track.gravel (Uint8Array per path sample: loose-surface sections) and track.bridge (road crosses water). */
export function forestRoadSections(track) {
  const S = track.path.samples, n = S.length, L = track.def.layout;
  const near = (pos) => { let best = 0, bd = Infinity; for (let i = 0; i < n; i++) { const p = S[i].position; const d = (p.x - pos[0]) ** 2 + (p.z - pos[1]) ** 2; if (d < bd) { bd = d; best = i; } } return best; };
  if (L.gravel && L.gravel.length) {
    const G = new Uint8Array(n);
    for (const g of L.gravel) { const a = near(g.from), b = near(g.to); for (let k = 0, i = a; k < n; k++, i = (i + 1) % n) { G[i] = 1; if (i === b) break; } }
    track.gravel = G;
  }
  const wf = track.waterField;
  if (wf) {
    const B = new Uint8Array(n), hw = track.hw, sw = track.sw;
    for (let i = 0; i < n; i++) {
      const p = S[i].position, r = track.rights[i];
      for (const lat of [0, -hw, hw, -(hw + sw + 2), hw + sw + 2]) if (wf.sdf(p.x + r.x * lat, p.z + r.z * lat) > -1.5) { B[i] = 1; break; }
    }
    const D = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (B[i]) for (let k = -4; k <= 4; k++) D[(i + k + n) % n] = 1;
    track.bridge = D;
    // contiguous runs [i0, i1] (i1 may wrap)
    const runs = [];
    for (let i = 0; i < n; i++) if (D[i] && !D[(i - 1 + n) % n]) { let j = i; while (D[(j + 1) % n] && j - i < n) j++; runs.push([i, j]); }
    track.bridgeRuns = runs;
  }
}

const _tc = { y: 0, c: null };
/** Forest floor colour + water banks for one terrain vertex (Track._buildTerrain). */
export function forestTerrainColor(track, x, z, rc, d, edge, y, c, n0, n1) {
  const forest = track.def.theme === 'forest';
  if (forest) {
    const P = forestPalette(track);
    const dens = forestDensity(track, x, z);
    const patch = track._fNoise2 ? track._fNoise2(x * 0.045 + 3, z * 0.045 - 9) : n1;
    let g = mix(patch > 0.5 ? P.meadow2 : P.meadow, patch > 0.6 ? P.floor2 : P.floor, dens);
    if (dens > 0.6 && patch < 0.28) g = mix(g, P.needles, 0.55);
    if (d < edge + 9) g = mix(P.verge, g, sstep(edge + 2, edge + 9, d));
    if (rc && d > edge + 0.5) {
      const bo = rc.lat < 0 ? track.barrierOffset.L[rc.i] : track.barrierOffset.R[rc.i];
      if (bo > edge + 4 && d < bo + 1.5) g = patch > 0.62 ? P.lot : mix(P.meadow, P.lot, 0.25); // runoff lots: mown grass, dirt patches
    }
    c = g;
    // under the road: sink the terrain more where the road is steep (kickers), otherwise the planar 8 m terrain
    // triangles bulge through the asphalt between their vertices
    if (rc && d < edge - 0.5) {
      const S = track.path.samples, n = S.length, a = S[(rc.i + n - 2) % n].position, b = S[(rc.i + 2) % n].position;
      const slope = Math.abs(b.y - a.y) / (Math.hypot(b.x - a.x, b.z - a.z) || 1);
      if (slope > 0.04) y = Math.min(y, rc.y - 0.35 - (slope - 0.04) * 5);
    }
  }
  const wf = track.waterField;
  if (wf) {
    const P = forestPalette(track), lv = wf.level, sd = wf.sdf(x, z);
    const BANK = 18;
    if (sd > 0) { y = lv - Math.min(4.2, 0.55 + sd * 0.4); c = sd < 3 ? P.sand : mix(P.sand, P.bed, Math.min(1, (sd - 3) / 8)); }
    else if (d > edge - 0.5) {
      if (sd > -BANK) {
        const k = sstep(0, BANK, -sd);
        y = THREE.MathUtils.lerp(lv + 0.3, Math.max(y, lv + 0.3), k);
        if (sd > -3.5) c = P.sand; else if (sd > -7) c = mix(P.sand, c, (-sd - 3.5) / 3.5);
      } else y = Math.max(y, lv + 0.45);
    }
  }
  _tc.y = y; _tc.c = c;
  return _tc;
}

/** Facing-corrected quad (flips the winding so the face normal points along `dir`). */
function quadF(set, p0, p1, p2, p3, dir, color, uv = null) {
  const ax = p2.x - p0.x, ay = p2.y - p0.y, az = p2.z - p0.z, bx = p3.x - p1.x, by = p3.y - p1.y, bz = p3.z - p1.z;
  const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  if (nx * dir.x + ny * dir.y + nz * dir.z < 0) set.quad(p1, p0, p3, p2, uv, color); else set.quad(p0, p1, p2, p3, uv, color);
}

/** 'timber' barrier segment a -> b (Track._buildBarriers, inside its loop). Log rails on posts; bridges: white railing. */
export function forestBarrierSegment(track, o) {
  const { a, b, yA, yB, yaw, sg, i } = o;
  const fl = track.sets.get('flat');
  const toRoad = V(-sg * Math.cos(yaw), 0, sg * Math.sin(yaw));
  const up = V(0, 1, 0);
  const onBridge = !!(track.bridge && track.bridge[i]);
  const P = (p, y, d) => V(p.x + toRoad.x * d, y, p.z + toRoad.z * d);
  const rail = (h, t, cFront, cTop) => {
    const a0 = P(a, yA + h - t / 2, t / 2), b0 = P(b, yB + h - t / 2, t / 2), b1 = P(b, yB + h + t / 2, t / 2), a1 = P(a, yA + h + t / 2, t / 2);
    quadF(fl, a0, b0, b1, a1, toRoad, cFront);
    const a2 = P(a, yA + h + t / 2, -t / 2), b2 = P(b, yB + h + t / 2, -t / 2);
    quadF(fl, a1, b1, b2, a2, up, cTop);
    const a3 = P(a, yA + h - t / 2, -t / 2), b3 = P(b, yB + h - t / 2, -t / 2);
    quadF(fl, a2, b2, b3, a3, V(-toRoad.x, 0, -toRoad.z), shade(cFront, 0.8));
  };
  if (onBridge) {
    // painted bridge railing: white posts, red top rail, white mid rail; solid kick plate
    fl.box(a.x, yA + 0.5, a.z, 0.18, 1.2, 0.18, yaw, { color: col(0xf4f4f0) });
    rail(1.05, 0.16, col(0xe0281e), col(0xf05040));
    rail(0.6, 0.1, col(0xf4f4f0), col(0xffffff));
    rail(0.12, 0.3, col(0xd8d4cc), col(0xe8e4dc));
    return;
  }
  const post = (i / 4) % 2 ? col(0x9a6236) : col(0x8a5630);
  fl.box(a.x, yA - 0.5, a.z, 0.26, 3.1, 0.26, yaw, { color: post, top: col(0xd8a868) });
  // reflector cap on every other post (white/red, reads at speed)
  if ((i / 4) % 2 === 0) { const r = P(a, yA + 0.95, 0.14); fl.box(r.x, r.y, r.z, 0.1, 0.18, 0.04, yaw, { color: col(0xffffff), colors: { pz: col(0xff3020), nz: col(0xff3020) } }); }
  rail(0.42, 0.24, col(0xc88a50), col(0xe0a868));
  rail(0.84, 0.26, col(0xb87a44), col(0xeab070));
}

// ------------------------------------------------------------------------------------------------ helpers (decor-side)
function footprint(x, z, yaw, w, d, pad = 0) {
  const cs = Math.cos(yaw), sn = Math.sin(yaw), hw = w / 2 + pad, hd = d / 2 + pad;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([lx, lz]) => ({ x: x + lx * cs + lz * sn, z: z - lx * sn + lz * cs }));
}
function sideFrame(track, i, sg, offset) {
  const S = track.path.samples, s = S[i], r = track.rights[i];
  const x = s.position.x + r.x * sg * offset, z = s.position.z + r.z * sg * offset;
  const fx = -r.x * sg, fz = -r.z * sg;
  return { x, z, yaw: Math.atan2(fx, fz), y: s.position.y, fx, fz };
}
function propAt(track, kind, x, z, yaw, dy = 0) {
  if (track.waterMask && track.waterMask(x, z)) return null;
  const y = track.groundHeightAt(x, z);
  const sx = track.groundHeightAt(x + 1, z) - track.groundHeightAt(x - 1, z), sz = track.groundHeightAt(x, z + 1) - track.groundHeightAt(x, z - 1);
  if (Math.abs(sx) > 0.24 || Math.abs(sz) > 0.24) return null;
  return track.props.add(kind, x, y + dy, z, yaw);
}
function nearestIdx(track, pos) {
  const S = track.path.samples; let best = 0, bd = Infinity;
  for (let i = 0; i < S.length; i++) { const p = S[i].position; const d = (p.x - pos[0]) ** 2 + (p.z - pos[1]) ** 2; if (d < bd) { bd = d; best = i; } }
  return best;
}
function groundLo(track, fp) { let lo = Infinity; for (const c of fp) lo = Math.min(lo, track.groundHeightAt(c.x, c.z)); return lo; }
/** Local frame T(lx, lz) -> world {x, z} for (x, z, yaw): local +z = yaw direction. */
function frame(x, z, yaw) { const cs = Math.cos(yaw), sn = Math.sin(yaw); return (lx, lz) => ({ x: x + lx * cs + lz * sn, z: z - lx * sn + lz * cs }); }
/** Box with its own yaw placed via a local frame. */
function lbox(set, T, gy, lx, ly, lz, sx, sy, sz, yaw, opts) { const p = T(lx, lz); set.box(p.x, gy + ly, p.z, sx, sy, sz, yaw, opts); }
/** Stacked log pile (props, pyramid) at (x, z) along yaw. */
function logPile(track, x, z, yaw, rows = 3) {
  const y = track.groundHeightAt(x, z);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  for (let r = 0; r < rows; r++) {
    const cnt = rows + 1 - r;
    for (let k = 0; k < cnt; k++) {
      const off = (k - (cnt - 1) / 2) * 0.6;
      // logs run along local x (yaw), the pile spreads along local z
      track.props.add('log', x + sn * off, y + r * 0.6 + 0.02 * r, z + cs * off, yaw);
    }
  }
}
function lyingCylB(b, x, y, z, len, r, seg, c, capC, yaw) {
  const g = new MeshBuilder();
  const base = g.vertCount;
  for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a); g.v(-len / 2, sa * r, ca * r, 0, sa, ca, 0, 0, c); g.v(len / 2, sa * r, ca * r, 0, sa, ca, 1, 0, c); }
  for (let i = 0; i < seg; i++) { const a = base + i * 2; g.idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  for (const sx of [-1, 1]) {
    const cc = g.v(sx * len / 2, 0, 0, sx, 0, 0, 0, 0, capC); const s = g.vertCount;
    for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2; g.v(sx * len / 2, Math.sin(a) * r, Math.cos(a) * r, sx, 0, 0, 0, 0, capC); }
    for (let i = 0; i < seg; i++) { if (sx > 0) g.idx.push(cc, s + i + 1, s + i); else g.idx.push(cc, s + i, s + i + 1); }
  }
  b.append(g, new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
}
function labelBoard(track, text, x, y, z, yaw, w, h, { fg = '#ffe14a', bg = '#7a3e1a', stroke = '#3a1a08' } = {}) {
  const tex = makeLabelTexture(text, { w: 1024, h: 192, fg, bg, font: 'bold 120px Impact', stroke, strokeWidth: 10 });
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 });
  track.disposables.push(tex, mat);
  const b = new MeshBuilder();
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const L = (lx, ly) => V(x + lx * cs, y + ly, z - lx * sn);
  b.quad(L(-w / 2, -h / 2), L(w / 2, -h / 2), L(w / 2, h / 2), L(-w / 2, h / 2), [0, 0, 1, 1], [1, 1, 1]);
  const fz = 0.03, back = (p) => V(p.x - sn * fz, p.y, p.z - cs * fz);
  b.quad(back(L(w / 2, -h / 2)), back(L(-w / 2, -h / 2)), back(L(-w / 2, h / 2)), back(L(w / 2, h / 2)), [0, 0, 1, 1], [1, 1, 1]);
  const m = new THREE.Mesh(b.build(), mat); m.castShadow = true; m.name = 'forestLabel';
  track.group.add(m);
  return m;
}
function marker(track, name, x, y, z) { const o = new THREE.Object3D(); o.name = name; o.position.set(x, y, z); track.group.add(o); return o; }

// ------------------------------------------------------------------------------------------------ landmarks
export function forestLandmarks(ctx) {
  const { track } = ctx;
  try { buildBridges(ctx); } catch (e) { console.error('[forest] bridges', e); }
  for (const lm of track.def.layout.landmarks || []) {
    try {
      const fn = LANDMARKS[lm.kind];
      if (fn) fn(ctx, lm);
    } catch (e) { console.error('[forest] landmark ' + lm.kind, e); }
  }
}

/** Road over water: girders under the deck, piers down to the river bed. (The barrier draws the railing.) */
function buildBridges(ctx) {
  const { track, occ } = ctx;
  if (!track.bridgeRuns || !track.waterField) return;
  const S = track.path.samples, n = S.length, hw = track.hw, sw = track.sw;
  const fl = track.sets.get('flat'), met = track.sets.get('metal');
  const lv = track.waterLevel;
  const covered = (track.def.layout.landmarks || []).filter((l) => l.kind === 'coveredbridge').map((l) => nearestIdx(track, l.pos));
  track._bridgeSpans = [];
  for (const [i0, i1raw] of track.bridgeRuns) {
    const len = (i1raw - i0 + n) % n;
    const isCovered = covered.some((c) => ((c - i0 + n) % n) <= len);
    track._bridgeSpans.push({ i0, i1: (i0 + len) % n, len, covered: isCovered });
    { const m = S[(i0 + (len >> 1)) % n].position; marker(track, 'bridge' + (track._bridgeSpans.length - 1), m.x, m.y, m.z); }
    for (let k = 0; k < len; k++) {
      const i = (i0 + k) % n, j = (i + 1) % n;
      const A = S[i].position, B = S[j].position, rA = track.rights[i], rB = track.rights[j];
      const W = hw + sw;
      // underside slab + edge girders (painted): visible from the banks
      const at = (p, r, lat, dy) => V(p.x + r.x * lat, p.y + dy, p.z + r.z * lat);
      quadF(fl, at(A, rA, -W, -forestSkirt), at(A, rA, W, -forestSkirt), at(B, rB, W, -forestSkirt), at(B, rB, -W, -forestSkirt), V(0, -1, 0), col(0x8a8680));
      for (const sg of [-1, 1]) {
        const g0 = at(A, rA, sg * (W + 0.05), -forestSkirt + 0.1), g1 = at(B, rB, sg * (W + 0.05), -forestSkirt + 0.1);
        const g2 = at(B, rB, sg * (W + 0.05), -0.9), g3 = at(A, rA, sg * (W + 0.05), -0.9);
        quadF(met, g0, g1, g2, g3, V(rA.x * sg, 0, rA.z * sg), isCovered ? col(0x9a3a2a) : col(0x2a6ad8));
      }
      // piers every ~12 m where the bed is below
      if (k % 6 === 3) {
        for (const lat of [-W + 1.2, W - 1.2]) {
          const p = at(A, rA, lat, 0);
          const bed = track.waterField.sdf(p.x, p.z) > 0 ? lv - 4 : track.groundHeightAt(p.x, p.z) - 1;
          const top = A.y - forestSkirt;
          if (top - bed > 0.5) fl.box(p.x, (top + bed) / 2, p.z, 1.3, top - bed, 1.3, Math.atan2(rA.x, rA.z), { color: col(0xc8c4bc), top: col(0xb0aca4) });
        }
      }
      occ.mark(footprint(A.x, A.z, Math.atan2(S[i].tangent.x, S[i].tangent.z), (W + 6) * 2, 4));
    }
    void met;
  }
}

const LANDMARKS = {
  /** Lumber mill: open saw shed with a spinning blade, sawdust silo, log truck, label sign; the runoff lot in front is the
   *  log yard (stacked log piles that tumble, firewood, pallets, fuel drums + propane for a big chain reaction). */
  lumbermill(ctx, lm) {
    const { track, rng, occ } = ctx;
    const S = track.path.samples, n = S.length;
    const i = nearestIdx(track, lm.pos), sg = lm.side === 'L' ? -1 : 1, side = sg < 0 ? 'L' : 'R';
    const bo = track.barrierOffset[side][i];
    const w = 36, d = 20;
    const f = sideFrame(track, i, sg, bo + 3 + d / 2);
    const fp = footprint(f.x, f.z, f.yaw, w + 6, d + 6);
    occ.mark(fp);
    const gy = groundLo(track, fp);
    const T = frame(f.x, f.z, f.yaw);
    const fl = track.sets.get('flat'), met = track.sets.get('metal'), wood = track.sets.get('wood'), roof = track.sets.get('roof');
    // concrete pad
    fl.box(f.x, gy + 0.15, f.z, w + 4, 0.5, d + 4, f.yaw, { color: col(0xd8d2c4) });
    // posts + back wall (plank texture) + side walls (half height)
    for (let x = -w / 2; x <= w / 2 + 0.1; x += w / 6) for (const z of [-d / 2, d / 2]) lbox(fl, T, gy, x, 3.6, z, 0.5, 7.2, 0.5, f.yaw, { color: col(0x8a5630) });
    { const a = T(-w / 2, -d / 2), b = T(w / 2, -d / 2);
      quadF(wood, V(a.x, gy, a.z), V(b.x, gy, b.z), V(b.x, gy + 7, b.z), V(a.x, gy + 7, a.z), V(f.fx, 0, f.fz), col(0xd8a060), [0, 0, w / 4, 7 / 4]); }
    for (const sx of [-1, 1]) { const a = T(sx * w / 2, -d / 2), b = T(sx * w / 2, d / 2);
      quadF(wood, V(a.x, gy, a.z), V(b.x, gy, b.z), V(b.x, gy + 3.2, b.z), V(a.x, gy + 3.2, a.z), V(Math.cos(f.yaw) * sx, 0, -Math.sin(f.yaw) * sx), col(0xc89050), [0, 0, d / 4, 0.8]); }
    // gable roof (red corrugated) + white fascia
    { const ridge = 11, eave = 7.2;
      const pA = T(-w / 2 - 1, -d / 2 - 1.5), pB = T(w / 2 + 1, -d / 2 - 1.5), pC = T(w / 2 + 1, 0), pD = T(-w / 2 - 1, 0);
      const pE = T(w / 2 + 1, d / 2 + 1.5), pF = T(-w / 2 - 1, d / 2 + 1.5);
      quadF(roof, V(pA.x, gy + eave, pA.z), V(pB.x, gy + eave, pB.z), V(pC.x, gy + ridge, pC.z), V(pD.x, gy + ridge, pD.z), V(0, 1, 0), col(0xe0483a), [0, 0, w / 3, 4]);
      quadF(roof, V(pF.x, gy + eave, pF.z), V(pE.x, gy + eave, pE.z), V(pC.x, gy + ridge, pC.z), V(pD.x, gy + ridge, pD.z), V(0, 1, 0), col(0xe85040), [0, 0, w / 3, 4]);
      quadF(roof, V(pA.x, gy + eave - 0.02, pA.z), V(pB.x, gy + eave - 0.02, pB.z), V(pC.x, gy + ridge - 0.02, pC.z), V(pD.x, gy + ridge - 0.02, pD.z), V(0, -1, 0), col(0x9a5a3a), [0, 0, 1, 1]);
      quadF(roof, V(pF.x, gy + eave - 0.02, pF.z), V(pE.x, gy + eave - 0.02, pE.z), V(pC.x, gy + ridge - 0.02, pC.z), V(pD.x, gy + ridge - 0.02, pD.z), V(0, -1, 0), col(0x9a5a3a), [0, 0, 1, 1]);
      for (const sx of [-1, 1]) { const g0 = T(sx * (w / 2 + 1), -d / 2 - 1.5), g1 = T(sx * (w / 2 + 1), d / 2 + 1.5), g2 = T(sx * (w / 2 + 1), 0);
        quadF(fl, V(g0.x, gy + eave, g0.z), V(g1.x, gy + eave, g1.z), V(g2.x, gy + ridge, g2.z), V(g2.x, gy + ridge, g2.z), V(Math.cos(f.yaw) * sx, 0, -Math.sin(f.yaw) * sx), col(0xf4f0e6)); } }
    // saw line inside: bench, conveyor with a log, the blade (separate spinning mesh)
    lbox(fl, T, gy, 0, 1.0, 1, 18, 0.9, 1.6, f.yaw, { color: col(0x6a7078), top: col(0x9aa0a6) });
    for (let x = -8; x <= 8; x += 2) lbox(met, T, gy, x, 1.5, 1, 0.3, 0.2, 1.7, f.yaw, { color: col(0x404448) });
    lyingCylB(fl, T(-4, 1).x, gy + 1.95, T(-4, 1).z, 7, 0.45, 8, col(0x8a5a32), col(0xf0d098), f.yaw);
    const bladeB = new MeshBuilder();
    bladeB.cylinder(0, -0.06, 0, 1.6, 1.6, 0.12, 20, col(0xd8dde2), { capBottom: true, capColor: col(0xe8ecf0) });
    for (let k = 0; k < 20; k++) { const a = (k / 20) * Math.PI * 2; bladeB.box(Math.cos(a) * 1.65, 0, Math.sin(a) * 1.65, 0.22, 0.1, 0.12, -a, { color: col(0xff3a1a) }); }
    const blade = new THREE.Mesh(bladeB.build(), track.materials.metal);
    const bp = T(3, 1);
    blade.position.set(bp.x, gy + 2.2, bp.z);
    blade.rotation.set(Math.PI / 2, 0, 0, 'YXZ'); blade.rotation.y = f.yaw + Math.PI / 2;
    blade.castShadow = true; blade.name = 'sawBlade';
    track.group.add(blade);
    { let a = 0; track.animated.push((dt) => { a += dt * 9; blade.rotation.z = a; }); }
    // sawdust silo + chute, smokestack with red/white bands
    { const p = T(w / 2 + 6, -d / 2 + 4); fl.cylinder(p.x, gy, p.z, 3.4, 3.4, 12, 12, col(0xe8dcc0), { capColor: col(0xd0c4a8) }); fl.cylinder(p.x, gy + 12, p.z, 0.4, 3.6, 2.4, 12, col(0xc0302a)); occ.mark(footprint(p.x, p.z, 0, 8, 8)); track._staticBox(p.x, gy + 6, p.z, 3.2, 6, 3.2, 0, 'metal'); }
    { const p = T(-w / 2 + 4, -d / 2 + 2); for (let k = 0; k < 6; k++) fl.cylinder(p.x, gy + 7 + k * 2, p.z, 0.7, 0.75, 2, 10, col(k % 2 ? 0xf4f4f4 : 0xe0281e), { capTop: k === 5 }); }
    // log truck parked beside the shed (cab + trailer with a log load)
    { const tY = f.yaw + Math.PI / 2, base = T(-w / 2 - 6, 2);
      const TT = frame(base.x, base.z, tY);
      lbox(fl, TT, gy, 0, 1.6, 6.5, 2.5, 2.4, 3.0, tY, { color: col(0xe0281e), top: col(0xc02018) });
      lbox(fl, TT, gy, 0, 2.2, 7.2, 2.3, 0.9, 0.06, tY, { color: col(0x9fd8ff) });
      lbox(fl, TT, gy, 0, 0.9, 0, 2.5, 0.4, 11, tY, { color: col(0x404448) });
      for (const z of [-4, -1, 5.5]) for (const s of [-1, 1]) lbox(fl, TT, gy, s * 1.2, 0.55, z, 0.4, 1.1, 1.1, tY, { color: col(0x1c1c20) });
      for (let r = 0; r < 3; r++) for (let k = 0; k < 4 - r; k++) { const p = TT((k - (3 - r) / 2) * 0.62, -1.5); lyingCylB(fl, p.x, gy + 1.45 + r * 0.56, p.z, 9.5, 0.3, 7, col(0x8a5a32), col(0xf0d098), tY + Math.PI / 2); }
      occ.mark(footprint(base.x, base.z, tY, 4, 16)); track._staticBox(base.x, gy + 1.6, base.z, 1.4, 1.6, 7, tY, 'metal'); }
    // label board on the roof ridge facing the road
    { const p = T(0, d / 2 + 1.6); labelBoard(track, lm.label || 'LUMBER CO.', p.x, gy + 9.4, p.z, f.yaw, 16, 3, { fg: '#ffffff', bg: '#2f7a3e', stroke: '#173d1f' }); }
    track._staticBox(f.x, gy + 4, f.z, w / 2 + 0.5, 4, d / 2 + 0.5, f.yaw, 'wood');
    marker(track, 'lumberMill', f.x, gy + 4, f.z);
    // ---- the log yard: everything between the shoulder and the (pushed back) barrier, along +-60 m of the mill
    const hw = track.hw, sw = track.sw;
    for (let k = -34; k <= 34; k += 5) {
      const j = (i + k + n) % n;
      const extra = track.barrierOffset[side][j] - (hw + sw);
      if (extra < 8) continue;
      const lat = hw + sw + rng.range(3, extra - 3);
      const q = sideFrame(track, j, sg, lat);
      const roll = rng.next();
      if (roll < 0.42) logPile(track, q.x, q.z, Math.atan2(S[j].tangent.x, S[j].tangent.z) + Math.PI / 2 + rng.range(-0.2, 0.2), rng.chance(0.5) ? 3 : 2);
      else if (roll < 0.62) { for (let m = 0; m < 5; m++) propAt(track, m === 2 ? 'propane' : m % 2 ? 'fueldrum' : 'boom', q.x + Math.cos(m * 1.26) * 0.9, q.z + Math.sin(m * 1.26) * 0.9, rng.next() * 6); }
      else if (roll < 0.78) propAt(track, 'woodpile', q.x, q.z, q.yaw + rng.range(-0.3, 0.3));
      else if (roll < 0.88) propAt(track, 'pallets', q.x, q.z, rng.next() * 6);
      else propAt(track, 'forklift', q.x, q.z, rng.next() * 6);
    }
  },

  /** Lake shore: wooden pier + boat house + canoes on the beach, benches and picnic tables. */
  lakeside(ctx, lm) {
    const { track, rng, occ } = ctx;
    const wf = track.waterField; if (!wf) return;
    const i = nearestIdx(track, lm.pos);
    const S = track.path.samples, n = S.length;
    const fl = track.sets.get('flat'), wood = track.sets.get('wood');
    // find the shore direction (side where water is) and the shore point
    let best = null;
    for (const sg of [-1, 1]) for (let lat = track.hw + track.sw + 3; lat < 90; lat += 1.5) {
      const q = sideFrame(track, i, sg, lat);
      if (wf.sdf(q.x, q.z) > 0.5) { if (!best || lat < best.lat) best = { sg, lat }; break; }
    }
    if (!best) return;
    const lv = wf.level;
    const shore = sideFrame(track, i, best.sg, best.lat);
    const out = { x: -shore.fx, z: -shore.fz };                  // from the road towards the lake
    const yawOut = Math.atan2(out.x, out.z);
    // pier: 3 m wide, 34 m long, on posts
    for (let k = -2; k < 17; k++) {
      const x = shore.x + out.x * k * 2, z = shore.z + out.z * k * 2;
      wood.box(x, lv + 1.0, z, 3, 0.22, 2.05, yawOut, { color: col(0xe8c89a), colors: { px: col(0xa87a50), nx: col(0xa87a50) } });
      if (k % 2 === 0) for (const s of [-1.4, 1.4]) { const px = x + Math.cos(yawOut) * s, pz = z - Math.sin(yawOut) * s; fl.box(px, lv - 1.2, pz, 0.28, 4.6, 0.28, 0, { color: col(0x7a5a3a) }); }
    }
    { const e = { x: shore.x + out.x * 34, z: shore.z + out.z * 34 }; fl.box(e.x, lv + 1.5, e.z, 0.12, 1, 0.12, 0, { color: col(0xf4f4f4) }); fl.box(e.x, lv + 2.1, e.z, 0.5, 0.5, 0.5, 0, { color: col(0xff3a2a) }); }
    // boat house on stilts next to the pier
    { const T = frame(shore.x, shore.z, yawOut);
      const c = T(9, 8), gy = lv + 1.0;
      wood.box(c.x, gy + 1.8, c.z, 7, 3.6, 8, yawOut, { color: col(0xc0402e), uvScale: 4 });
      const r0 = T(9 - 4.2, 8), r1 = T(9 + 4.2, 8);
      fl.box(c.x, gy + 4.0, c.z, 8.6, 0.25, 9, yawOut, { color: col(0x3a4a5a) });
      fl.box(c.x, gy + 4.6, c.z, 5.0, 0.9, 9.2, yawOut, { color: col(0x34424e) });
      void r0; void r1;
      for (const [lx, lz] of [[-3, -3.6], [3, -3.6], [-3, 3.6], [3, 3.6]]) { const p = T(9 + lx, 8 + lz); fl.box(p.x, lv - 1, p.z, 0.3, 4.2, 0.3, 0, { color: col(0x7a5a3a) }); }
      fl.box(T(9, 8 - 4.02).x, gy + 1.5, T(9, 8 - 4.02).z, 2.2, 2.6, 0.06, yawOut, { color: col(0xf4f0e6) });
      occ.mark(footprint(c.x, c.z, yawOut, 9, 10));
      marker(track, 'lakeside', shore.x, lv + 2, shore.z);
    }
    occ.mark(footprint(shore.x + out.x * 17, shore.z + out.z * 17, yawOut, 4, 40));
    // canoes, benches, picnic tables along the beach strip between the barrier and the water
    for (let k = -22; k <= 22; k += 4) {
      const j = (i + k + n) % n;
      for (let lat = track.hw + track.sw + 3; lat < best.lat + 12; lat += 3) {
        const q = sideFrame(track, j, best.sg, lat);
        const sd = wf.sdf(q.x, q.z);
        if (sd > -1.5) break;
        if (sd > -6 && rng.chance(0.35)) { propAt(track, 'canoe', q.x, q.z, q.yaw + Math.PI / 2 + rng.range(-0.4, 0.4)); break; }
        if (sd < -6 && rng.chance(0.12)) { propAt(track, rng.pick(['picnic', 'cooler', 'bench']), q.x, q.z, q.yaw + rng.range(-0.3, 0.3)); }
      }
    }
  },

  /** Campground in the runoff lot: tents, picnic tables, coolers, outhouses, firewood; behind the barrier a camper van,
   *  a ranger cabin, a campfire ring with an animated fire and a CAMPGROUND sign. */
  campsite(ctx, lm) {
    const { track, rng, occ } = ctx;
    const S = track.path.samples, n = S.length;
    const i = nearestIdx(track, lm.pos), sg = lm.side === 'L' ? -1 : 1, side = sg < 0 ? 'L' : 'R';
    const hw = track.hw, sw = track.sw;
    const kinds = ['tent', 'tent2', 'tent', 'picnic', 'cooler', 'picnic', 'outhouse', 'woodpile', 'tent2', 'cooler', 'canoe'];
    for (let k = -30; k <= 30; k += 3) {
      const j = (i + k + n) % n;
      const extra = track.barrierOffset[side][j] - (hw + sw);
      if (extra < 9) continue;
      for (let lat = hw + sw + 4; lat < hw + sw + extra - 2.5; lat += rng.range(3.4, 5.5)) {
        if (!rng.chance(0.55)) continue;
        const q = sideFrame(track, j, sg, lat + rng.range(-0.6, 0.6));
        const kind = kinds[(k + 30 + Math.floor(lat)) % kinds.length];
        propAt(track, kind, q.x, q.z, q.yaw + (kind === 'tent' || kind === 'tent2' ? Math.PI / 2 + rng.range(-0.5, 0.5) : rng.range(-0.6, 0.6)));
      }
    }
    // behind the barrier
    const bo = track.barrierOffset[side][i];
    const f = sideFrame(track, i, sg, bo + 12);
    const fp = footprint(f.x, f.z, f.yaw, 44, 18);
    occ.mark(fp);
    const gy = groundLo(track, fp);
    const T = frame(f.x, f.z, f.yaw);
    const fl = track.sets.get('flat'), wood = track.sets.get('wood');
    // camper van (cream + orange stripe)
    { const p = T(-12, 0); const y = f.yaw + Math.PI / 2;
      fl.box(p.x, gy + 1.7, p.z, 2.6, 2.6, 7.5, y, { color: col(0xfff0d0), top: col(0xf4e8c8) });
      fl.box(p.x, gy + 1.6, p.z, 2.66, 0.45, 7.56, y, { color: col(0xff7a1a) });
      fl.box(p.x, gy + 2.3, p.z, 2.66, 0.7, 5.5, y, { color: col(0x9fd8ff) });
      for (const z of [-2.3, 2.3]) for (const s of [-1, 1]) { const w = frame(p.x, p.z, y)(s * 1.15, z); fl.box(w.x, gy + 0.45, w.z, 0.35, 0.9, 0.9, y, { color: col(0x1c1c20) }); }
      track._staticBox(p.x, gy + 1.6, p.z, 1.3, 1.6, 3.8, y, 'metal'); }
    // ranger cabin (log walls, green roof)
    { const p = T(12, -1); const y = f.yaw;
      for (let r = 0; r < 7; r++) { lyingCylB(fl, frame(p.x, p.z, y)(0, -3).x, gy + 0.25 + r * 0.42, frame(p.x, p.z, y)(0, -3).z, 8.4, 0.22, 6, col(r % 2 ? 0x9a6236 : 0x8a5630), col(0xe8c890), y); lyingCylB(fl, frame(p.x, p.z, y)(0, 3).x, gy + 0.25 + r * 0.42, frame(p.x, p.z, y)(0, 3).z, 8.4, 0.22, 6, col(r % 2 ? 0x9a6236 : 0x8a5630), col(0xe8c890), y);
        for (const s of [-1, 1]) { const q = frame(p.x, p.z, y)(s * 4, 0); lyingCylB(fl, q.x, gy + 0.46 + r * 0.42, q.z, 6.4, 0.22, 6, col(r % 2 ? 0x8a5630 : 0x9a6236), col(0xe8c890), y + Math.PI / 2); } }
      const R = frame(p.x, p.z, y);
      for (const s of [-1, 1]) { const a = R(-4.6, s * 3.8), b = R(4.6, s * 3.8), c = R(4.6, 0), d = R(-4.6, 0); quadF(fl, V(a.x, gy + 3.0, a.z), V(b.x, gy + 3.0, b.z), V(c.x, gy + 5.0, c.z), V(d.x, gy + 5.0, d.z), V(0, 1, 0), col(0x2f8a4a)); }
      for (const s of [-1, 1]) { const a = R(s * 4.1, -3.2), b = R(s * 4.1, 3.2), c = R(s * 4.1, 0); quadF(fl, V(a.x, gy + 3.0, a.z), V(b.x, gy + 3.0, b.z), V(c.x, gy + 4.9, c.z), V(c.x, gy + 4.9, c.z), V(Math.cos(y) * s, 0, -Math.sin(y) * s), col(0x9a6236)); }
      const door = R(0, 3.25); fl.box(door.x, gy + 1.1, door.z, 1.1, 2.1, 0.08, y, { color: col(0x5a3418) });
      for (const s of [-1, 1]) { const wdw = R(s * 2.4, 3.25); fl.box(wdw.x, gy + 1.7, wdw.z, 1.2, 0.9, 0.06, y, { color: col(0x9fd8ff) }); }
      track._staticBox(p.x, gy + 1.6, p.z, 4.3, 1.6, 3.3, y, 'wood'); }
    // campfire ring with logs to sit on + animated flame
    { const p = T(0, 2);
      for (let k = 0; k < 9; k++) { const a = (k / 9) * Math.PI * 2; fl.box(p.x + Math.cos(a) * 1.1, gy + 0.2, p.z + Math.sin(a) * 1.1, 0.5, 0.4, 0.45, a, { color: col(0x9a9a94), top: col(0xb8b8b0) }); }
      for (let k = 0; k < 3; k++) { const a = (k / 3) * Math.PI * 2 + 0.4; lyingCylB(fl, p.x + Math.cos(a) * 3.2, gy + 0.3, p.z + Math.sin(a) * 3.2, 2.6, 0.28, 7, col(0x8a5a32), col(0xf0d098), -a + Math.PI / 2); }
      const fb = new MeshBuilder();
      fb.cylinder(0, 0, 0, 0, 0.75, 1.6, 6, col(0xffa020)); fb.cylinder(0.25, 0, 0.1, 0, 0.42, 1.1, 5, col(0xffe040)); fb.cylinder(-0.25, 0, -0.15, 0, 0.4, 1.0, 5, col(0xff5a10));
      const fire = new THREE.Mesh(fb.build(), track.materials.neon);
      fire.position.set(p.x, gy + 0.25, p.z); fire.name = 'campfire';
      track.group.add(fire);
      { let t = 0; track.animated.push((dt) => { t += dt; const s = 0.85 + 0.15 * Math.sin(t * 11) + 0.08 * Math.sin(t * 23.7); fire.scale.set(1 + 0.06 * Math.sin(t * 7), s, 1 + 0.06 * Math.cos(t * 9)); fire.rotation.y = t * 0.8; }); }
      marker(track, 'campsite', p.x, gy + 2, p.z); }
    // CAMPGROUND sign facing the road
    { const p = T(0, 8); for (const s of [-3.3, 3.3]) { const q = frame(p.x, p.z, f.yaw)(s, 0); fl.cylinder(q.x, gy, q.z, 0.18, 0.2, 3.6, 7, col(0x8a5630)); }
      labelBoard(track, 'CAMPGROUND', p.x, gy + 2.7, p.z, f.yaw, 6.6, 1.3, { fg: '#fff2c8', bg: '#2f6a3a', stroke: '#173d1f' }); }
  },

  /** Ranger lookout tower on the hill: braced timber legs, cabin with windows, pyramid roof and a flag. */
  rangertower(ctx, lm) {
    const { track, occ } = ctx;
    let x = lm.pos[0], z = lm.pos[1];
    for (let k = 0; k < 40; k++) { if (occ.free(footprint(x, z, 0, 9, 9))) break; x = lm.pos[0] + (k % 7 - 3) * 6; z = lm.pos[1] + Math.floor(k / 7 - 3) * 6; }
    occ.mark(footprint(x, z, 0, 10, 10));
    const gy = track.groundHeightAt(x, z) - 0.3;
    const fl = track.sets.get('flat'), wood = track.sets.get('wood');
    const H = 15, Lg = 3.4, top = 2.2;
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      // legs lean in: from (Lg) at the ground to (top) at the top -> boxes per 3 m segment
      for (let s = 0; s < 5; s++) { const k0 = s / 5, k1 = (s + 1) / 5, r0 = Lg + (top - Lg) * k0, r1 = Lg + (top - Lg) * k1; fl.box(x + sx * (r0 + r1) / 2, gy + (k0 + k1) / 2 * H, z + sz * (r0 + r1) / 2, 0.36, H / 5 + 0.05, 0.36, 0, { color: col(0x8a5630) }); }
    }
    for (let s = 1; s < 5; s++) { const k = s / 5, r = Lg + (top - Lg) * k, y = gy + k * H;
      for (const sz of [-1, 1]) fl.box(x, y, z + sz * r, r * 2, 0.22, 0.22, 0, { color: col(0xa06a3a) });
      for (const sx of [-1, 1]) fl.box(x + sx * r, y, z, 0.22, 0.22, r * 2, 0, { color: col(0xa06a3a) }); }
    // cabin
    const cy = gy + H;
    fl.box(x, cy + 0.15, z, 5.6, 0.3, 5.6, 0, { color: col(0x9a6236) });
    wood.box(x, cy + 0.85, z, 5.2, 1.1, 5.2, 0, { color: col(0xc8884a), uvScale: 2 });
    for (const [dx, dz, w, d] of [[0, 2.6, 5.2, 0.1], [0, -2.6, 5.2, 0.1], [2.6, 0, 0.1, 5.2], [-2.6, 0, 0.1, 5.2]]) fl.box(x + dx, cy + 2.05, z + dz, w, 1.3, d, 0, { color: col(0x9fd8ff) });
    for (const [dx, dz] of [[-2.5, -2.5], [2.5, -2.5], [-2.5, 2.5], [2.5, 2.5]]) fl.box(x + dx, cy + 2.05, z + dz, 0.25, 1.4, 0.25, 0, { color: col(0x8a5630) });
    fl.cylinder(x, cy + 2.75, z, 0.2, 4.3, 2.2, 4, col(0xd83a2a));
    fl.box(x, cy + 6.0, z, 0.08, 2.4, 0.08, 0, { color: col(0xe0e0e0) });
    fl.box(x + 0.6, cy + 6.8, z, 1.2, 0.7, 0.03, 0, { color: col(0xffd21a) });
    track._staticBox(x, gy + H / 2, z, Lg, H / 2, Lg, 0, 'wood');
    marker(track, 'rangerTower', x, cy, z);
  },

  /** Red covered bridge over the creek: plank walls with windows on both sides of the road and a gable roof. */
  coveredbridge(ctx, lm) {
    const { track } = ctx;
    const span = (track._bridgeSpans || []).find((s) => s.covered);
    if (!span) return;
    const S = track.path.samples, n = S.length, hw = track.hw, sw = track.sw;
    const fl = track.sets.get('flat'), wood = track.sets.get('wood'), roof = track.sets.get('roof');
    const k0 = -3, k1 = span.len + 3, H = 5.6, ridgeH = 10.2;
    const W = Math.max(track.barrierOffset.L[span.i0], track.barrierOffset.R[span.i0]) + 0.9;
    const red = col(0xc8342a), white = col(0xf4f0e6);
    let mid = null;
    for (let k = k0; k < k1; k++) {
      const i = (span.i0 + k + n) % n, j = (i + 1) % n;
      const A = S[i].position, B = S[j].position, rA = track.rights[i], rB = track.rights[j];
      const at = (p, r, lat, y) => V(p.x + r.x * lat, p.y + y, p.z + r.z * lat);
      for (const sg of [-1, 1]) {
        const inward = V(-rA.x * sg, 0, -rA.z * sg), outward = V(rA.x * sg, 0, rA.z * sg);
        const a0 = at(A, rA, sg * W, 0.1), b0 = at(B, rB, sg * W, 0.1), b1 = at(B, rB, sg * W, H), a1 = at(A, rA, sg * W, H);
        const win = (k % 4 === 1) && k > k0 + 1 && k < k1 - 2;
        if (win) {
          // window opening: lower and upper wall strips + white frame
          quadF(wood, a0, b0, at(B, rB, sg * W, 1.6), at(A, rA, sg * W, 1.6), inward, red, [0, 0, 0.5, 0.4]);
          quadF(wood, a0, b0, at(B, rB, sg * W, 1.6), at(A, rA, sg * W, 1.6), outward, red, [0, 0, 0.5, 0.4]);
          quadF(wood, at(A, rA, sg * W, 3.2), at(B, rB, sg * W, 3.2), b1, a1, inward, red, [0, 0, 0.5, 0.6]);
          quadF(wood, at(A, rA, sg * W, 3.2), at(B, rB, sg * W, 3.2), b1, a1, outward, red, [0, 0, 0.5, 0.6]);
          fl.box((A.x + B.x) / 2 + rA.x * sg * W, A.y + 1.6, (A.z + B.z) / 2 + rA.z * sg * W, 0.2, 0.12, A.distanceTo(B), Math.atan2(B.x - A.x, B.z - A.z), { color: white });
        } else {
          quadF(wood, a0, b0, b1, a1, inward, red, [0, 0, 0.5, H / 4]);
          quadF(wood, a0, b0, b1, a1, outward, shade(red, 0.92), [0, 0, 0.5, H / 4]);
        }
      }
      // gable roof
      const lA = at(A, rA, -W - 0.8, H), lB = at(B, rB, -W - 0.8, H), cA = at(A, rA, 0, ridgeH), cB = at(B, rB, 0, ridgeH), qA = at(A, rA, W + 0.8, H), qB = at(B, rB, W + 0.8, H);
      quadF(roof, lA, lB, cB, cA, V(0, 1, 0), col(0x5a3a2e), [0, 0, 1, 1]);
      quadF(roof, qA, qB, cB, cA, V(0, 1, 0), col(0x62402f), [0, 0, 1, 1]);
      quadF(fl, lA, lB, cB, cA, V(0, -1, 0), col(0x9a5a3a));
      quadF(fl, qA, qB, cB, cA, V(0, -1, 0), col(0x9a5a3a));
      if (k === Math.floor((k0 + k1) / 2)) mid = A;
      // portals: white trim + gable end walls at both ends
      if (k === k0 || k === k1 - 1) {
        const P = k === k0 ? A : B, R = k === k0 ? rA : rB, tg = S[i].tangent, dir = V(k === k0 ? -tg.x : tg.x, 0, k === k0 ? -tg.z : tg.z);
        const g0 = at(P, R, -W - 0.8, H), g1 = at(P, R, W + 0.8, H), g2 = at(P, R, 0, ridgeH);
        quadF(fl, g0, g1, g2, g2, dir, red);
        quadF(fl, at(P, R, -W - 0.2, H - 0.6), at(P, R, W + 0.2, H - 0.6), at(P, R, W + 0.2, H), at(P, R, -W - 0.2, H), dir, white);
        for (const sg of [-1, 1]) fl.box(P.x + R.x * sg * W, P.y + H / 2, P.z + R.z * sg * W, 0.5, H, 0.5, Math.atan2(tg.x, tg.z), { color: white });
      }
    }
    if (mid) { marker(track, 'coveredBridge', mid.x, mid.y + 3, mid.z); }
    void hw; void sw;
  },

  /** Waterfall: rock cliff behind the pool with an animated falling-water sheet, foam and spray. */
  waterfall(ctx, lm) {
    const { track, occ } = ctx;
    const wf = track.waterField; if (!wf) return;
    // the lake (pool) closest to the marker; cliff on the side facing away from the road
    let pool = wf.lakes[0], bd = Infinity;
    for (const l of wf.lakes) { const d = (l.x - lm.pos[0]) ** 2 + (l.z - lm.pos[1]) ** 2; if (d < bd) { bd = d; pool = l; } }
    const rc = track.roadCoords(pool.x, pool.z);
    const S = track.path.samples, rp = rc ? S[rc.i].position : { x: pool.x - 1, z: pool.z };
    let ax = pool.x - rp.x, az = pool.z - rp.z; const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;   // road -> pool -> cliff
    const lv = wf.level, rx = Math.max(pool.rx, pool.rz);
    const cx = pool.x + ax * (rx + 2), cz = pool.z + az * (rx + 2);
    const topY = lv + 13;
    const fl = track.sets.get('flat');
    const yaw = Math.atan2(ax, az);
    const T = frame(cx, cz, yaw);
    // rock cliff: an arc of chunky boulders, stacked
    const rng = makeRng((track.def.seed || 1) * 17 + 5);
    const rockCols = [0xa8a49c, 0x9a968e, 0xb4b0a6, 0x8e8a84];
    const rocks = track.sets.get('foliage');
    const rockC = (base) => (h) => (h > 0.8 ? col(0x7cc454) : col(base));
    for (let row = 0; row < 5; row++) for (let k = -7; k <= 7; k++) {
      const a = k * 0.19, rr = rng.range(-0.8, 0.8);
      const p = T(Math.sin(a) * (rx * 0.85 + 5 - row * 0.4), Math.cos(a) * 3 + rr + row * 1.1);
      const s = rng.range(2.6, 3.8) - row * 0.2;
      if (Math.abs(k) <= 1 && row < 4) continue; // the notch the water pours through
      ico(rocks, p.x, lv - 0.5 + row * 2.8 + s * 0.4, p.z, s * 1.1, s * 0.85, s, null, (row * 31 + k + 99) | 0, 0.25, rockC(rng.pick(rockCols)));
    }
    for (const k of [-1, 0, 1]) { const p = T(k * 2.4, 3.6); ico(rocks, p.x, topY - 1.4, p.z, 2.2, 1.4, 2.6, null, 7 + k, 0.2, rockC(0x9a968e)); }
    track._staticBox(cx + ax * 4, lv + 6, cz + az * 4, rx * 0.9, 7, 4, yaw, 'concrete');
    void fl;
    // falling sheet (own material: scrolling water texture, bright, slightly emissive)
    const tex = getTex('water').clone(); tex.needsUpdate = true; tex.repeat.set(1, 2.5);
    const mat = new THREE.MeshStandardMaterial({ map: tex, color: 0xe8f8ff, emissive: 0x6fb8d8, emissiveIntensity: 0.35, roughness: 0.2, transparent: true, opacity: 0.88, side: THREE.DoubleSide });
    track.disposables.push(tex, mat);
    const b = new MeshBuilder();
    const steps = 8;
    for (let s = 0; s < steps; s++) {
      const f0 = s / steps, f1 = (s + 1) / steps;
      const y0 = topY - 0.6 - f0 * (topY - lv), y1 = topY - 0.6 - f1 * (topY - lv);
      const o0 = 2.2 - Math.pow(f0, 0.5) * 3.0, o1 = 2.2 - Math.pow(f1, 0.5) * 3.0;   // pours outwards, then straight down
      const w0 = 2.4 + f0 * 1.6, w1 = 2.4 + f1 * 1.6;
      const p0 = T(-w0, o0), p1 = T(w0, o0), p2 = T(w1, o1), p3 = T(-w1, o1);
      b.quad(V(p3.x, y1, p3.z), V(p2.x, y1, p2.z), V(p1.x, y0, p1.z), V(p0.x, y0, p0.z), [0, f1, 1, f0], [1, 1, 1]);
    }
    const sheet = new THREE.Mesh(b.build(), mat); sheet.name = 'waterfall';
    track.group.add(sheet);
    // foam + spray at the bottom (white puffs, bob up and down)
    const fb = new MeshBuilder();
    for (let k = 0; k < 9; k++) { const p = T(rng.range(-3.5, 3.5), rng.range(-2.5, 0.5)); fb.sphere(p.x - cx, rng.range(0, 0.5), p.z - cz, rng.range(0.7, 1.4), col(0xffffff), 6, 4); }
    const foam = new THREE.Mesh(fb.build(), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, emissive: 0xbfe8ff, emissiveIntensity: 0.25, transparent: true, opacity: 0.85, flatShading: true }));
    track.disposables.push(foam.material);
    foam.position.set(cx, lv, cz); foam.name = 'waterfallFoam';
    track.group.add(foam);
    { let t = 0; track.animated.push((dt) => { t += dt; tex.offset.y = (tex.offset.y - dt * 1.4) % 1; foam.scale.set(1 + 0.06 * Math.sin(t * 5), 1 + 0.2 * Math.sin(t * 7.3), 1 + 0.06 * Math.cos(t * 6)); }); }
    occ.mark(footprint(cx, cz, yaw, rx * 2 + 16, 14));
    marker(track, 'waterfallView', cx, lv + 5, cz);
  },

  /** Farm clearing: red barn, silo, tractor, round bales; pumpkins + hay in the runoff lot. */
  farm(ctx, lm) {
    const { track, rng, occ } = ctx;
    const S = track.path.samples, n = S.length;
    const i = nearestIdx(track, lm.pos), sg = lm.side === 'L' ? -1 : 1, side = sg < 0 ? 'L' : 'R';
    const hw = track.hw, sw = track.sw;
    for (let k = -26; k <= 26; k += 3) {
      const j = (i + k + n) % n;
      const extra = track.barrierOffset[side][j] - (hw + sw);
      if (extra < 8) continue;
      for (let lat = hw + sw + 3; lat < hw + sw + extra - 2; lat += rng.range(2.6, 4.2)) {
        if (!rng.chance(0.6)) continue;
        const q = sideFrame(track, j, sg, lat);
        const r = rng.next();
        propAt(track, r < 0.3 ? 'roundbale' : r < 0.55 ? 'hay' : r < 0.62 ? 'boom' : 'pumpkin', q.x, q.z, rng.next() * 6);
      }
    }
    const bo = track.barrierOffset[side][i];
    const f = sideFrame(track, i, sg, bo + 14);
    const fp = footprint(f.x, f.z, f.yaw, 34, 20);
    occ.mark(fp);
    const gy = groundLo(track, fp);
    const T = frame(f.x, f.z, f.yaw);
    const fl = track.sets.get('flat'), wood = track.sets.get('wood'), roof = track.sets.get('roof');
    // barn: walls, gambrel-ish roof, white X doors facing the road
    { const c = T(-4, 0), W = 14, D = 12, Hw = 6;
      wood.box(c.x, gy + Hw / 2, c.z, W, Hw, D, f.yaw, { color: col(0xd0342a), uvScale: 4 });
      const R = frame(c.x, c.z, f.yaw);
      for (const s of [-1, 1]) {
        const a = R(-W / 2 - 0.5, s * (D / 2 + 0.6)), b = R(W / 2 + 0.5, s * (D / 2 + 0.6)), cc = R(W / 2 + 0.5, s * 2.4), d = R(-W / 2 - 0.5, s * 2.4);
        quadF(roof, V(a.x, gy + Hw - 0.2, a.z), V(b.x, gy + Hw - 0.2, b.z), V(cc.x, gy + Hw + 3.2, cc.z), V(d.x, gy + Hw + 3.2, d.z), V(0, 1, 0), col(0x6a6a72), [0, 0, 4, 2]);
        const e = R(-W / 2 - 0.5, 0), g = R(W / 2 + 0.5, 0);
        quadF(roof, V(d.x, gy + Hw + 3.2, d.z), V(cc.x, gy + Hw + 3.2, cc.z), V(g.x, gy + Hw + 4.4, g.z), V(e.x, gy + Hw + 4.4, e.z), V(0, 1, 0), col(0x76767e), [0, 0, 4, 1]);
      }
      for (const s of [-1, 1]) { const a = R(s * W / 2, -D / 2), b = R(s * W / 2, D / 2), m1 = R(s * W / 2, -2.4), m2 = R(s * W / 2, 2.4), top = R(s * W / 2, 0);
        const dir = V(Math.cos(f.yaw) * s, 0, -Math.sin(f.yaw) * s);
        quadF(fl, V(a.x, gy + Hw, a.z), V(b.x, gy + Hw, b.z), V(m2.x, gy + Hw + 3.2, m2.z), V(m1.x, gy + Hw + 3.2, m1.z), dir, col(0xc8302a));
        quadF(fl, V(m1.x, gy + Hw + 3.2, m1.z), V(m2.x, gy + Hw + 3.2, m2.z), V(top.x, gy + Hw + 4.4, top.z), V(top.x, gy + Hw + 4.4, top.z), dir, col(0xc8302a)); }
      const dp = R(0, D / 2 + 0.04);
      fl.box(dp.x, gy + 2.2, dp.z, 5, 4.4, 0.08, f.yaw, { color: col(0xb02a22) });
      for (const s of [-1, 1]) fl.box(dp.x, gy + 2.2, dp.z, 0.25, 6.2, 0.1, f.yaw + s * 0.85, { color: col(0xffffff) });
      fl.box(dp.x, gy + 4.5, dp.z, 5.3, 0.25, 0.1, f.yaw, { color: col(0xffffff) });
      track._staticBox(c.x, gy + 3, c.z, W / 2, 3, D / 2, f.yaw, 'wood'); }
    // silo
    { const p = T(7, -3); fl.cylinder(p.x, gy, p.z, 2.8, 2.8, 13, 14, col(0xe8e4dc), { capTop: false }); for (let k = 1; k < 6; k++) fl.cylinder(p.x, gy + k * 2.4, p.z, 2.85, 2.85, 0.2, 14, col(0xb8b4ac), { capTop: false }); fl.sphere(p.x, gy + 13, p.z, 2.85, col(0x4a7ac8), 10, 5); track._staticBox(p.x, gy + 6.5, p.z, 2.6, 6.5, 2.6, 0, 'metal'); }
    // tractor (green, big yellow rear wheels)
    { const p = T(9, 5), y = f.yaw + 0.7, R = frame(p.x, p.z, y);
      fl.box(p.x, gy + 1.3, p.z, 1.4, 1.1, 3.0, y, { color: col(0x2aa84a) });
      const cab = R(0, -0.6); fl.box(cab.x, gy + 2.5, cab.z, 1.5, 1.4, 1.4, y, { color: col(0x9fd8ff), top: col(0x2aa84a) });
      for (const s of [-1, 1]) { const w = R(s * 1.0, -0.8); lyingCylB(fl, w.x, gy + 0.9, w.z, 0.5, 0.9, 10, col(0x1c1c20), col(0xffd21a), y); const fw = R(s * 0.85, 1.1); lyingCylB(fl, fw.x, gy + 0.5, fw.z, 0.35, 0.5, 8, col(0x1c1c20), col(0xffd21a), y); }
      occ.mark(footprint(p.x, p.z, y, 3, 4)); track._staticBox(p.x, gy + 1.3, p.z, 1.1, 1.3, 1.7, y, 'metal'); }
    marker(track, 'farm', f.x, gy + 4, f.z);
  },

  /** Carved wooden welcome sign on two log posts beside the road (outside the barrier), facing the traffic. */
  entrance(ctx, lm) {
    const { track, occ } = ctx;
    const i = nearestIdx(track, lm.pos);
    for (const sg of [-1, 1]) {
      const side = sg < 0 ? 'L' : 'R';
      const f = sideFrame(track, i, sg, track.barrierOffset[side][i] + 5);
      const fp = footprint(f.x, f.z, f.yaw, 12, 3);
      if (!occ.free(fp)) continue;
      occ.mark(fp);
      const gy = groundLo(track, fp);
      // face oncoming traffic: turn the board towards the start of the lap a bit
      const S = track.path.samples, tg = S[i].tangent;
      const yaw = Math.atan2(-tg.x, -tg.z) * 0.35 + f.yaw * 0.65;
      const fl = track.sets.get('flat');
      const T = frame(f.x, f.z, yaw);
      for (const s of [-5, 5]) { const p = T(s, 0); fl.cylinder(p.x, gy - 0.5, p.z, 0.32, 0.36, 5.4, 8, col(0x8a5630), { capColor: col(0xe8c890) }); }
      const b = T(0, 0); fl.box(b.x, gy + 3.2, b.z, 10.6, 2.6, 0.3, yaw, { color: col(0x7a3e1a) });
      const lp = T(0, 0.17); labelBoard(track, lm.label || 'WELCOME', lp.x, gy + 3.2, lp.z, yaw, 10, 2.2);
      fl.box(b.x, gy + 4.7, b.z, 11.4, 0.3, 0.9, yaw, { color: col(0x2f8a4a) });
      track._staticBox(b.x, gy + 2, b.z, 5.4, 2, 0.4, yaw, 'wood');
      marker(track, 'entranceSign', b.x, gy + 3, b.z);
      break;
    }
  },
};

// ------------------------------------------------------------------------------------------------ decorate (late)
export function decorateForest(ctx) {
  const { track } = ctx;
  try { trailCrossings(ctx); } catch (e) { console.error('[forest] trail crossings', e); }
  try { forestRoadside(ctx); } catch (e) { console.error('[forest] roadside', e); }
  try { buildForest(ctx); } catch (e) { console.error('[forest] trees', e); }
  void track;
}

/** Hiking trail crossings (where the walkers cross): dirt trails into the woods on both sides, stiles over the fence,
 *  hiker signs on the shoulder before each crossing, a wooden direction post. */
function trailCrossings(ctx) {
  const { track, rng, occ } = ctx;
  const S = track.path.samples, n = S.length, hw = track.hw, sw = track.sw;
  const trail = track.sets.get('shoulder'), fl = track.sets.get('flat');
  const P = forestPalette(track);
  const up = V(0, 1, 0);
  for (const i of crossingIndices(track)) {
    if (track.bridge && track.bridge[i]) continue; // walkers still cross on bridges; no trail into the river
    for (const sg of [-1, 1]) {
      const side = sg < 0 ? 'L' : 'R';
      const bo = track.barrierOffset[side][i];
      const r = track.rights[i], tg = S[i].tangent, p0 = S[i].position;
      // winding trail from the shoulder edge out into the woods
      let px = p0.x + r.x * sg * (hw + sw), pz = p0.z + r.z * sg * (hw + sw);
      let dx = r.x * sg, dz = r.z * sg;
      const wob = rng.range(-0.5, 0.5);
      const W = 1.6;
      for (let k = 0; k < 16; k++) {
        const ang = Math.sin(k * 0.45 + wob * 6) * 0.25;
        const ndx = dx * Math.cos(ang) - dz * Math.sin(ang), ndz = dx * Math.sin(ang) + dz * Math.cos(ang);
        const qx = px + ndx * 4, qz = pz + ndz * 4;
        if (track.waterMask && track.waterMask(qx, qz)) break;
        const lx = -dz * W, lz = dx * W, mx = -ndz * W, mz = ndx * W;
        const y0 = track.groundHeightAt(px, pz) + 0.07, y1 = track.groundHeightAt(qx, qz) + 0.07;
        const a = V(px - lx, y0, pz - lz), b = V(px + lx, y0, pz + lz), c = V(qx + mx, y1, qz + mz), d = V(qx - mx, y1, qz - mz);
        quadF(trail, a, b, c, d, up, mix(P.lot, col(0xffffff), 0.1), [0, k / 2, 0.8, (k + 1) / 2]);
        occ.mark(footprint((px + qx) / 2, (pz + qz) / 2, Math.atan2(ndx, ndz), W * 2 + 2.5, 5));
        px = qx; pz = qz; dx = ndx; dz = ndz;
      }
      // stile over the fence (two step blocks + a hand post)
      const st = sideFrame(track, i, sg, bo + 0.4), yaw = Math.atan2(tg.x, tg.z);
      const gy = track.groundHeightAt(st.x, st.z);
      for (const s of [-1, 1]) { const q = { x: st.x + st.fx * s * 0.7, z: st.z + st.fz * s * 0.7 }; fl.box(q.x, gy + 0.3, q.z, 1.3, 0.16, 0.5, yaw, { color: col(0xd8a868) }); fl.box(q.x, gy + 0.12, q.z, 1.2, 0.24, 0.36, yaw, { color: col(0x8a5630) }); }
      fl.box(st.x + tg.x * 0.7, gy + 0.8, st.z + tg.z * 0.7, 0.14, 1.6, 0.14, 0, { color: col(0x8a5630) });
      // direction post with arrow boards (outside the barrier)
      const dp = sideFrame(track, (i + 3) % n, sg, bo + 2.2);
      const dgy = track.groundHeightAt(dp.x, dp.z);
      fl.box(dp.x, dgy + 1.3, dp.z, 0.16, 2.6, 0.16, 0, { color: col(0x8a5630) });
      fl.box(dp.x, dgy + 2.2, dp.z, 1.4, 0.3, 0.06, dp.yaw + 0.4, { color: col(0xffd21a) });
      fl.box(dp.x, dgy + 1.8, dp.z, 1.2, 0.3, 0.06, dp.yaw - 0.5, { color: col(0xff7a1a) });
      // hiker warning signs on the shoulder ~25 m before the crossing (both directions)
      const k = Math.round(25 / (track.path.length / n));
      const w1 = sideFrame(track, (i - sg * k + n) % n, sg, hw + sw - 0.7);
      propAt(track, 'trailsign', w1.x, w1.z, sg < 0 ? w1.yaw + Math.PI / 2 : w1.yaw - Math.PI / 2);
    }
  }
}

/** Roadside dressing along the whole lap: rally hay walls before the jumps, firewood + saplings on the verges, little
 *  explosive "fuel depots" (forestry fuel drums + propane) on long straights, stacked log piles on wide corners. */
function forestRoadside(ctx) {
  const { track, rng } = ctx;
  const S = track.path.samples, n = S.length, hw = track.hw, sw = track.sw;
  // jumps: hay bale chicane lines on the shoulder up to the kicker + saplings at the landing
  for (const j of track.jumps) {
    const i0 = Math.floor(j.t0 * n), iT = Math.floor(j.tTop * n);
    for (let i = i0 - 24; i < iT; i += 2) for (const sg of [-1, 1]) { const f = sideFrame(track, (i + n) % n, sg, hw + 1.0); propAt(track, i % 4 ? 'hay' : 'roundbale', f.x, f.z, f.yaw + Math.PI / 2); }
  }
  // verge strip between the shoulder and the barrier (1.5 m extra): saplings + stumps + firewood
  for (const sg of [-1, 1]) {
    const side = sg < 0 ? 'L' : 'R';
    for (let i = 0; i < n; i += 3) {
      const extra = track.barrierOffset[side][i] - (hw + sw);
      if (extra < 1.2 || extra > 6) continue;
      if (!rng.chance(0.22)) continue;
      const f = sideFrame(track, i, sg, hw + sw + Math.min(extra - 0.5, 0.9));
      propAt(track, rng.pick(['sapling', 'sapling', 'stump', 'marker', 'woodpile']), f.x, f.z, f.yaw + rng.range(-0.3, 0.3));
    }
  }
  // fuel depots on straights: a ring of explosive drums on the road edge (chain reaction bait)
  let last = -999;
  for (let i = 40; i < n - 20; i += 8) {
    if (i - last < 140) continue;
    let straight = true;
    for (let k = -10; k <= 10; k++) if (S[(i + k + n) % n].curvature > 0.008) { straight = false; break; }
    if (!straight) continue;
    const t = S[i].t;
    if (track.jumps.some((jj) => t > jj.t0 - 0.03 && t < jj.t1 + 0.03)) continue;
    if (track.bridge && track.bridge[i]) continue;
    last = i;
    const sg = rng.sign();
    const c = sideFrame(track, i, sg, hw + 1.6);
    const tx = -c.fz, tz = c.fx;
    for (let k = -2; k <= 2; k++) propAt(track, k === 0 ? 'propane' : k % 2 ? 'fueldrum' : 'boom', c.x + tx * k * 0.75, c.z + tz * k * 0.75, rng.next() * 6);
    propAt(track, 'woodpile', c.x + tx * 3 - c.fx * 0.8, c.z + tz * 3 - c.fz * 0.8, c.yaw + Math.PI / 2);
    propAt(track, 'crate', c.x - tx * 3, c.z - tz * 3, rng.next());
  }
  // a billboard or two (80s sponsor boards) at the long straights
  let bb = 0;
  for (let i = 60; i < n && bb < 3; i += 211) {
    const sg = rng.sign(), side = sg < 0 ? 'L' : 'R';
    const f = sideFrame(track, i, sg, track.barrierOffset[side][i] + 3);
    const fp = footprint(f.x, f.z, f.yaw, 14, 2);
    if (!track.occupancy.free(fp) || (track.waterMask && track.waterMask(f.x, f.z))) continue;
    track.occupancy.mark(footprint(f.x, f.z, f.yaw, 18, 9)); // keep tree crowns off the board
    addBillboard(track, V(f.x, track.groundHeightAt(f.x, f.z), f.z), f.yaw, (bb++ * 3) % 8, 12, 4.5);
  }
}

// ------------------------------------------------------------------------------------------------ trees
/** Tree templates (merged into tile meshes). Each: {pos, nrm, col, tint(Uint8: 1 = foliage, recoloured per tree), idx} */
function makeTemplate(build) {
  const b = new MeshBuilder();
  const tintFlags = [];
  build(b, (from) => { while (tintFlags.length < b.vertCount) tintFlags.push(from); });
  while (tintFlags.length < b.vertCount) tintFlags.push(0);
  return { pos: new Float32Array(b.pos), nrm: new Float32Array(b.nrm), col: new Float32Array(b.col), tint: Uint8Array.from(tintFlags), idx: Uint32Array.from(b.idx), nv: b.vertCount };
}
// lean primitives for the merged forest (low triangle counts; the foliage material is flat-shaded)
const ICO_V = (() => { const t = (1 + Math.sqrt(5)) / 2; return [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(([x, y, z]) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; }); })();
const ICO_F = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
/** Low-poly blob (icosahedron, 12 verts / 20 tris), radial jitter from `seed`; colorFn(y01) optional per-vertex colour. */
function ico(b, x, y, z, rx, ry, rz, c, seed = 1, jit = 0.18, colorFn = null) {
  const rr = makeRng(seed), base = b.vertCount;
  for (const [vx, vy, vz] of ICO_V) {
    const k = 1 - jit + rr.next() * jit * 2;
    b.v(x + vx * rx * k, y + vy * ry * k, z + vz * rz * k, vx, vy, vz, 0, 0, colorFn ? colorFn((vy + 1) / 2) : c);
  }
  for (let i = 0; i < ICO_F.length; i++) b.idx.push(base + ICO_F[i]);
}
/** Cone (apex fan): seg side triangles (+ seg bottom cap triangles). */
function cone(b, x, y, z, r, h, seg, c, cap = false, capC = null) {
  const base = b.vertCount;
  for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2 + 0.3; const ca = Math.cos(a), sa = Math.sin(a); b.v(x + ca * r, y, z + sa * r, ca, r / h, sa, 0, 0, c); }
  const ap = b.v(x, y + h, z, 0, 1, 0, 0, 0, c);
  for (let i = 0; i < seg; i++) b.idx.push(base + i, ap, base + (i + 1) % seg);
  if (cap) { const cc = b.v(x, y, z, 0, -1, 0, 0, 0, capC || c); for (let i = 0; i < seg; i++) b.idx.push(cc, base + i, base + (i + 1) % seg); }
}
/** Open prism (trunk): seg sides, no caps. */
function prism(b, x, y, z, rTop, rBot, h, seg, c) { b.cylinder(x, y, z, rTop, rBot, h, seg, c, { capTop: false }); }

function treeTemplates(style) {
  const T = {};
  const W = col(0xffffff);
  // pine: 3 stacked cones (lighter towards the top), short trunk
  T.pine = makeTemplate((b, flag) => {
    prism(b, 0, 0, 0, 0.16, 0.26, 2.0, 4, col(0x7a4e2c)); flag(0);
    cone(b, 0, 1.5, 0, 2.3, 3.6, 6, shade(W, 0.8), true, shade(W, 0.55));
    cone(b, 0, 3.4, 0, 1.8, 3.2, 6, shade(W, 0.92));
    cone(b, 0, 5.2, 0, 1.25, 2.9, 6, W); flag(1);
  });
  // spruce: tall + narrow, 4 tiers
  T.spruce = makeTemplate((b, flag) => {
    prism(b, 0, 0, 0, 0.14, 0.22, 1.5, 4, col(0x6e4426)); flag(0);
    for (let k = 0; k < 4; k++) cone(b, 0, 1.2 + k * 1.9, 0, 1.75 - k * 0.32, 3.0, 6, shade(W, 0.8 + k * 0.07), k === 0, shade(W, 0.55));
    flag(1);
  });
  // round broadleaf (maple / oak): trunk + two jittered blobs
  T.round = makeTemplate((b, flag) => {
    prism(b, 0, 0, 0, 0.17, 0.27, 3.2, 4, col(0x7a5030)); flag(0);
    ico(b, 0, 4.4, 0, 2.4, 2.1, 2.4, shade(W, 0.94), 11);
    ico(b, 1.0, 3.6, 0.5, 1.5, 1.3, 1.5, W, 12); flag(1);
  });
  T.round2 = makeTemplate((b, flag) => {
    prism(b, 0, 0, 0, 0.16, 0.25, 2.6, 4, col(0x7a5030)); flag(0);
    ico(b, 0, 3.8, 0, 2.0, 1.8, 2.0, W, 21);
    ico(b, -0.9, 4.6, -0.4, 1.4, 1.3, 1.4, shade(W, 1.06), 22);
    ico(b, 0.8, 3.2, 0.7, 1.2, 1.0, 1.2, shade(W, 0.9), 23); flag(1);
  });
  // birch: white trunk with black marks, taller oval crown
  T.birch = makeTemplate((b, flag) => {
    prism(b, 0, 0, 0, 0.12, 0.17, 4.4, 4, col(0xf4f0e8));
    for (let k = 0; k < 2; k++) prism(b, 0, 1.0 + k * 1.5, 0, 0.165, 0.17, 0.14, 4, col(0x2a2a2a));
    flag(0);
    ico(b, 0, 5.6, 0, 1.6, 2.2, 1.6, W, 31);
    ico(b, 0.3, 4.6, -0.2, 1.3, 1.2, 1.3, shade(W, 0.9), 32); flag(1);
  });
  T.bush = makeTemplate((b, flag) => { ico(b, 0, 0.45, 0, 1.0, 0.75, 1.0, W, 41); ico(b, 0.7, 0.35, 0.35, 0.65, 0.5, 0.65, shade(W, 0.9), 42); flag(1); });
  T.rock = makeTemplate((b, flag) => {
    ico(b, 0, 0.35, 0, 1.25, 0.8, 1.0, null, 51, 0.3, (h) => (h > 0.78 ? col(0x8ac860) : col(0xb0aca2)));
    flag(0);
  });
  T.flowers = makeTemplate((b, flag) => {
    const rr = makeRng(7);
    for (let k = 0; k < 6; k++) {
      const x = rr.range(-1.2, 1.2), z = rr.range(-1.2, 1.2), y = 0.22 + rr.next() * 0.1, r = 0.16;
      const p = (dx, dz) => V(x + dx, y, z + dz);
      b.quad(p(-r, r), p(r, r), p(r, -r), p(-r, -r), null, W, V(0, 1, 0));
    }
    flag(1);
  });
  T.mushroom = makeTemplate((b, flag) => { prism(b, 0, 0, 0, 0.07, 0.09, 0.22, 4, col(0xfff4e0)); flag(0); cone(b, 0, 0.2, 0, 0.26, 0.16, 6, W, true, col(0xfff4e0)); flag(1); });
  T.fallen = makeTemplate((b, flag) => { lyingCylB(b, 0, 0.3, 0, 5.5, 0.3, 6, col(0x8a5a32), col(0xf0d098), 0); ico(b, 1.5, 0.6, 0.1, 0.45, 0.3, 0.45, col(0x7ac454), 61); flag(0); });
  void style;
  return T;
}

/** Fill the free land with forest: trees (density field + clearings), bushes, rocks, flowers, mushrooms, fallen logs.
 *  Tile meshes (128 m). First-row trees behind the barrier get trunk colliders. */
function buildForest(ctx) {
  const { track, occ } = ctx;
  const t0 = performance.now();
  const f = track.field, S = track.path.samples;
  const style = track.def.layout.foliage || 'pine';
  const autumn = style === 'autumn';
  const TPL = treeTemplates(style);
  const rng = makeRng((track.def.seed || 1) * 101 + 17);           // placement (identical on every peer: colliders)
  const low = track.ctx.quality === 'low', med = track.ctx.quality === 'medium';
  const wf = track.waterField;
  const TILE = 160;
  const tiles = new Map();
  const add = (tpl, x, y, z, yaw, s, sy, tint) => {
    const key = Math.floor(x / TILE) * 1000 + Math.floor(z / TILE);
    let t = tiles.get(key); if (!t) { t = { list: [], nv: 0, ni: 0 }; tiles.set(key, t); }
    t.list.push({ tpl, x, y, z, yaw, s, sy, tint }); t.nv += tpl.nv; t.ni += tpl.idx.length;
  };
  const C = (h) => col(h);
  const pinePal = [C(0x2f9e48), C(0x37aa4e), C(0x45b654), C(0x2a9450), C(0x4cbc5a)];
  const sprucePal = [C(0x24885a), C(0x2c9a62), C(0x36a46a)];
  const roundPal = autumn ? [C(0xff7a1a), C(0xf05a1e), C(0xffa82a), C(0xe8401e), C(0xffc23a), C(0xd8781e)] : [C(0x5ac848), C(0x6ad050), C(0x4ab840), C(0x7ad85a)];
  const birchPal = autumn ? [C(0xffd21e), C(0xf8e04a), C(0xffc01e), C(0xfff07a)] : [C(0x86d84e), C(0x9ae05a), C(0x78cc48)];
  const bushPal = autumn ? [C(0xe8501e), C(0xffa030), C(0xc8c040), C(0x6ab848), C(0xff7a2a)] : [C(0x4ab848), C(0x5cc450), C(0x3ea844), C(0x6ccc5a)];
  const P = forestPalette(track);
  const flowerPal = P.flowers.map((h) => C(h));
  const mushPal = [C(0xff2a1a), C(0xff6a1a), C(0xe8c040)];
  const pickTree = (r) => autumn
    ? (r < 0.34 ? 'round' : r < 0.62 ? 'birch' : r < 0.84 ? 'round2' : 'pine')
    : (r < 0.48 ? 'pine' : r < 0.76 ? 'spruce' : r < 0.9 ? 'birch' : r < 0.95 ? 'round' : 'round2');
  let nTrees = 0, nColl = 0, nSmall = 0;
  const x0 = f.x0, z0 = f.z0, x1 = f.x0 + (f.nx - 1) * f.cell, z1 = f.z0 + (f.nz - 1) * f.cell;
  const CELL = 7.0;
  for (let gx = x0; gx < x1; gx += CELL) for (let gz = z0; gz < z1; gz += CELL) {
    const x = gx + rng.next() * CELL, z = gz + rng.next() * CELL;
    const r1 = rng.next(), r2 = rng.next(), r3 = rng.next(), r4 = rng.next(), keep = rng.next();
    const rc = track.roadCoords(x, z);
    let dRoad = 1e4, bo = 0;
    if (rc) { bo = rc.lat < 0 ? track.barrierOffset.L[rc.i] : track.barrierOffset.R[rc.i]; dRoad = rc.d - bo; }
    if (dRoad < 2.2) continue;                                           // inside the barrier / on the road
    if (rc === null && (x - x0 < 30 || x1 - x < 30 || z - z0 < 30 || z1 - z < 30)) continue;
    if (wf && wf.sdf(x, z) > -2.5) continue;
    const dens = forestDensity(track, x, z);
    // keep the first metres behind the barrier lighter (sun on the road), the far woods dense
    const near = sstep(2.2, 16, dRoad);
    const want = dens * (0.35 + 0.65 * near) * (dRoad > 110 ? 0.7 : 1);
    if (!occ.free(footprint(x, z, 0, 2.4, 2.4))) continue;
    const y = track.groundHeightAt(x, z);
    if (r1 < want) {
      const kind = pickTree(r2);
      const collide = dRoad < 14;
      if (!collide && (low ? keep < 0.45 : med ? keep < 0.25 : false)) continue;
      const big = 0.85 + r3 * 0.5 + Math.min(0.35, dRoad / 400);
      const yaw = r4 * Math.PI * 2;
      let tpl, tint, sy = big * (0.9 + r3 * 0.25);
      if (kind === 'pine') { tpl = TPL.pine; tint = pinePal[Math.floor(r4 * 97) % pinePal.length]; }
      else if (kind === 'spruce') { tpl = TPL.spruce; tint = sprucePal[Math.floor(r4 * 97) % sprucePal.length]; sy *= 1.12; }
      else if (kind === 'birch') { tpl = TPL.birch; tint = birchPal[Math.floor(r4 * 97) % birchPal.length]; }
      else { tpl = kind === 'round2' ? TPL.round2 : TPL.round; tint = roundPal[Math.floor(r4 * 97) % roundPal.length]; }
      add(tpl, x, y - 0.15, z, yaw, big, sy, tint);
      nTrees++;
      if (collide) { track._staticBox(x, y + 2.5, z, 0.32 * big, 2.5, 0.32 * big, yaw, 'wood'); nColl++; }
    } else if (r1 < want + 0.12 + (1 - dens) * 0.06) {
      // undergrowth / clearing dressing (cosmetic: thinned on low)
      if (low && keep < 0.5) continue;
      const yaw = r4 * Math.PI * 2;
      if (dens < 0.4 && r2 < 0.55) add(TPL.flowers, x, y, z, yaw, 1, 1, flowerPal[Math.floor(r3 * 97) % flowerPal.length]);
      else if (r2 < 0.62) add(TPL.bush, x, y - 0.1, z, yaw, 0.8 + r3 * 0.8, 0.7 + r3 * 0.6, bushPal[Math.floor(r3 * 97) % bushPal.length]);
      else if (r2 < 0.8) add(TPL.rock, x, y - 0.25, z, yaw, 0.6 + r3 * 1.4, 0.6 + r3 * 1.2, C(0xffffff));
      else if (r2 < 0.9 && dRoad > 6) add(TPL.fallen, x, y, z, yaw, 0.8 + r3 * 0.4, 1, C(0xffffff));
      else add(TPL.mushroom, x, y, z, yaw, 0.9 + r3 * 0.8, 0.9 + r3 * 0.8, mushPal[Math.floor(r3 * 97) % mushPal.length]);
      nSmall++;
    }
  }
  // build tile meshes
  const mat = track.materials.foliage || track.materials.leaves;
  let tris = 0;
  const tileMeshes = [];
  for (const t of tiles.values()) {
    const pos = new Float32Array(t.nv * 3), nrm = new Float32Array(t.nv * 3), cl = new Float32Array(t.nv * 3);
    const idx = t.nv > 65535 ? new Uint32Array(t.ni) : new Uint16Array(t.ni);
    let vo = 0, io = 0;
    for (const it of t.list) {
      const T = it.tpl, cs = Math.cos(it.yaw), sn = Math.sin(it.yaw), s = it.s, sy = it.sy;
      const tr = it.tint[0], tg = it.tint[1], tb = it.tint[2];
      for (let k = 0; k < T.nv; k++) {
        const px = T.pos[k * 3] * s, py = T.pos[k * 3 + 1] * sy, pz = T.pos[k * 3 + 2] * s;
        const o = (vo + k) * 3;
        pos[o] = it.x + px * cs + pz * sn; pos[o + 1] = it.y + py; pos[o + 2] = it.z - px * sn + pz * cs;
        const nx = T.nrm[k * 3], nz = T.nrm[k * 3 + 2];
        nrm[o] = nx * cs + nz * sn; nrm[o + 1] = T.nrm[k * 3 + 1]; nrm[o + 2] = -nx * sn + nz * cs;
        if (T.tint[k]) { cl[o] = T.col[k * 3] * tr; cl[o + 1] = T.col[k * 3 + 1] * tg; cl[o + 2] = T.col[k * 3 + 2] * tb; }
        else { cl[o] = T.col[k * 3]; cl[o + 1] = T.col[k * 3 + 1]; cl[o + 2] = T.col[k * 3 + 2]; }
      }
      for (let k = 0; k < T.idx.length; k++) idx[io + k] = T.idx[k] + vo;
      vo += T.nv; io += T.idx.length;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('color', new THREE.BufferAttribute(cl, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat);
    m.castShadow = true; m.receiveShadow = true; m.name = 'forestTile';
    m.matrixAutoUpdate = false; m.updateMatrix();
    track.group.add(m);
    tileMeshes.push(m);
    tris += t.ni / 3;
  }
  // far tiles (beyond the fogged distance where the pine-ridge silhouettes take over) are skipped entirely
  { const FAR = low ? 470 : 720; let acc = 1;
    track.animated.push((dt, camera) => {
      if (!camera) return; acc += dt; if (acc < 0.25) return; acc = 0;
      const cp = camera.position;
      for (const m of tileMeshes) { const bs = m.geometry.boundingSphere; m.visible = Math.hypot(bs.center.x - cp.x, bs.center.z - cp.z) - bs.radius < FAR; }
    }); }
  track.forestStats = { trees: nTrees, colliders: nColl, small: nSmall, tiles: tiles.size, tris: Math.round(tris), ms: Math.round(performance.now() - t0) };
  console.log(`[forest] ${track.def.id}: ${nTrees} trees (${nColl} with trunk colliders), ${nSmall} bushes/rocks/flowers, ${tiles.size} tiles, ${(tris / 1000).toFixed(0)}k tris, ${track.forestStats.ms} ms`);
}
