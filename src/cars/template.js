// Car template (owned by CARS): everything about a car model that does not depend on paint/livery/driver, built ONCE
// per spec and shared by every car of that model: merged opaque + glass geometry arrays, bones, part / lamp / pane
// tables and the deformation acceleration structures (vertex grid, vertex->triangle adjacency, per-vertex noise).
import * as THREE from 'three';
import { getStyle } from './styles.js';
import { buildShell } from './shell.js';
import { PieceBuilder, MAT } from './builder.js';
import { buildDetails, buildInterior } from './details.js';
import { nearWheel, farWheel } from './wheels.js';
import { DETAIL_UV, seededRand } from './textures.js';

// Bone order is fixed (skinIndex values). Wheel bones come last: everything below FIRST_WHEEL_BONE deforms.
export const BONE_NAMES = ['root', 'hood', 'trunk', 'doorL', 'doorR', 'bumperF', 'bumperR', 'mirrorL', 'mirrorR', 'spoiler', 'popupL', 'popupR',
  'glassF', 'glassB', 'glassSL', 'glassSR', 'glassDL', 'glassDR', 'glassT',
  'wFL', 'sFL', 'rFL', 'wFR', 'sFR', 'rFR', 'wRL', 'sRL', 'rRL', 'wRR', 'sRR', 'rRR'];
export const BONE = Object.fromEntries(BONE_NAMES.map((n, i) => [n, i]));
export const FIRST_WHEEL_BONE = BONE.wFL;
const PARENT = { glassDL: 'doorL', glassDR: 'doorR', glassT: 'trunk' };
for (const w of ['FL', 'FR', 'RL', 'RR']) { PARENT['s' + w] = 'w' + w; PARENT['r' + w] = 's' + w; }
export const PANE_WHICH = { glassF: 'windshield', glassB: 'rear', glassT: 'rear', glassSL: 'left', glassDL: 'left', glassSR: 'right', glassDR: 'right' };

const TEMPLATES = new Map();
export function getCarTemplate(spec) {
  let t = TEMPLATES.get(spec.id);
  if (!t) { t = buildTemplate(spec); TEMPLATES.set(spec.id, t); }
  return t;
}

function buildTemplate(spec) {
  const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const d = spec.dims;
  const S = getStyle(spec);
  S.style = spec.bodyStyle;
  if (spec.bodyStyle === 'hatch') S.fogLamps = true;
  if (spec.bodyStyle === 'coupe') S.rearLouvers = true;
  const T = buildShell(spec, S);
  const rnd = seededRand('tmpl|' + spec.id);

  // ---- builders
  const B = new PieceBuilder('opaque'), G = new PieceBuilder('glass');
  const panelBone = { body: BONE.root, hood: BONE.hood, trunk: BONE.trunk, doorL: BONE.doorL, doorR: BONE.doorR };
  for (const name in T.panels) {
    const geo = T.panels[name];
    if (name.startsWith('glass')) { G.add(geo, { bone: BONE[name], mat: MAT.mirror, uv: 'atlas', tag: name }); continue; }
    B.add(geo, { bone: panelBone[name] ?? BONE.root, mat: MAT.paint, uv: 'atlas' });
  }
  const out = {};
  const ctx = { B, T, S, d, rnd, bone: BONE, out };
  buildDetails(ctx);
  buildInterior(ctx);

  // ---- wheels: near (detailed) + far (coarse), right side flipped, then moved to the mount
  const r = d.wheelRadius, w = S.tireW;
  const hwT = d.track / 2, hl = d.wheelbase / 2;
  const mounts = [[hwT, hl], [-hwT, hl], [hwT, -hl], [-hwT, -hl]];
  const near = nearWheel(r, w, S.rim, S.whitewall, !!S.raisedLetters);
  const far = farWheel(r, w, S.rim);
  mounts.forEach(([x, z], i) => {
    const key = ['FL', 'FR', 'RL', 'RR'][i];
    for (const [list, lod] of [[near, 'near'], [far, 'far']]) {
      for (const p of list) {
        const g = p.geo.clone();
        if (x < 0) g.rotateY(Math.PI);
        g.translate(x, 0, z);
        B.add(g, { bone: p.spin ? BONE['r' + key] : BONE['s' + key], mat: p.mat, vc: p.vc || null, vcFn: p.vcFn ? wheelLocalFn(p.vcFn, x, z) : null, lod });
      }
    }
  });
  for (const p of near) p.geo.dispose();
  for (const p of far) p.geo.dispose();

  // ---- merge
  const opaque = B.finalize(DETAIL_UV.white);
  const glass = G.finalize(DETAIL_UV.white);

  // ---- bones (rest positions in car space; locals computed from the parent's rest position)
  const restPos = BONE_NAMES.map(() => new THREE.Vector3());
  const pv = T.pivots;
  if (pv.hood) restPos[BONE.hood].copy(pv.hood);
  if (pv.trunk) restPos[BONE.trunk].copy(pv.trunk);
  restPos[BONE.doorL].copy(pv.doorL); restPos[BONE.doorR].copy(pv.doorR);
  const BP = S.bumpers;
  const nose = T.stations[0].p, tail = T.stations[T.stations.length - 1].p;
  const bfW = nose.W + 0.035, brW = tail.W + 0.035;
  restPos[BONE.bumperF].set(bfW - 0.06, BP.y + BP.h / 2, T.zF + BP.depth * 0.5 - 0.035);
  restPos[BONE.bumperR].set(-(brW - 0.06), BP.y + BP.h / 2, T.zR - BP.depth * 0.5 + 0.035);
  if (out.mirrorPivotL) restPos[BONE.mirrorL].copy(out.mirrorPivotL);
  if (out.mirrorPivotR) restPos[BONE.mirrorR].copy(out.mirrorPivotR);
  if (out.spoilerPivot) restPos[BONE.spoiler].copy(out.spoilerPivot);
  if (out.popups) { restPos[BONE.popupL].set(out.popups[0].x, out.popups[0].upY, out.popups[0].z); restPos[BONE.popupR].set(out.popups[1].x, out.popups[1].upY, out.popups[1].z); }
  restPos[BONE.glassDL].copy(pv.doorL); restPos[BONE.glassDR].copy(pv.doorR);
  if (pv.trunk) restPos[BONE.glassT].copy(pv.trunk);
  mounts.forEach(([x, z], i) => { const k = ['FL', 'FR', 'RL', 'RR'][i]; for (const p of ['w', 's', 'r']) restPos[BONE[p + k]].set(x, 0, z); });
  const bones = BONE_NAMES.map((name, i) => {
    const parent = PARENT[name] ? BONE[PARENT[name]] : (i === 0 ? -1 : 0);
    const local = restPos[i].clone(); if (parent >= 0) local.sub(restPos[parent]);
    return { name, parent, rest: restPos[i].clone(), local };
  });
  // glass panes / pane bones also get a pane centre (shatter FX position)
  const panes = [];
  for (const [b, [v0, v1]] of glass.boneRanges) {
    const name = BONE_NAMES[b];
    const c = rangeCenter(glass.position, v0, v1);
    panes.push({ name, bone: b, v0, v1, center: c, which: PANE_WHICH[name] || 'all', radius: rangeRadius(glass.position, v0, v1, c) });
  }

  // ---- parts table (detachable / loose parts)
  const parts = {};
  for (const name of ['hood', 'trunk', 'doorL', 'doorR', 'bumperF', 'bumperR', 'mirrorL', 'mirrorR', 'spoiler']) {
    const b = BONE[name];
    const vr = opaque.boneRanges.get(b);
    if (!vr) continue;
    const bb = new THREE.Box3();
    for (let v = vr[0]; v < vr[1]; v++) bb.expandByPoint(_v.set(opaque.position[v * 3], opaque.position[v * 3 + 1], opaque.position[v * 3 + 2]));
    const glassBones = [];
    for (const [cb, pb] of Object.entries(PARENT)) if (pb === name && glass.boneRanges.has(BONE[cb])) glassBones.push(BONE[cb]);
    parts[name] = { name, bone: b, vRange: vr, tris: opaque.boneTris.get(b) || [], box: bb, center: bb.getCenter(new THREE.Vector3()), glassBones };
  }
  const trunkDyn = S.tailCapPanel === 'trunk' && !S.trunkZones ? 'tailgate' : (S.trunkZones ? 'hatch' : 'trunk');
  if (parts.trunk) parts.trunk.dynKey = trunkDyn;

  // ---- lamps (popped by hard hits): every 'lamp:*' tagged piece
  const lamps = [];
  for (const [tag, list] of opaque.tagRanges) {
    if (!tag.startsWith('lamp:')) continue;
    for (const e of list) lamps.push({ tag, kind: tag.split(':')[1], v0: e.v0, v1: e.v1, center: e.center, bone: opaque.skinIndex[e.v0 * 4] });
  }

  // ---- deformation acceleration (opaque deformable range = bones < FIRST_WHEEL_BONE)
  let nDeform = 0;
  for (const [b, [, v1]] of opaque.boneRanges) if (b < FIRST_WHEEL_BONE) nDeform = Math.max(nDeform, v1);
  const shape = { hx: d.width / 2, hy: d.height / 2, hz: d.length / 2, yc: -d.wheelRadius + d.height * 0.45 };
  const deform = buildDeformData(opaque, nDeform, shape);
  const gdeform = buildDeformData(glass, glass.nV, shape);

  // ---- glass crack coordinates (pane-local 0..1) + crack amount (0)
  const aCrack = new Float32Array(glass.nV * 3);
  for (const pn of panes) {
    const bb = new THREE.Box3();
    for (let v = pn.v0; v < pn.v1; v++) bb.expandByPoint(_v.set(glass.position[v * 3], glass.position[v * 3 + 1], glass.position[v * 3 + 2]));
    const sz = bb.getSize(new THREE.Vector3());
    const axes = [[0, sz.x], [1, sz.y], [2, sz.z]].sort((a, b) => b[1] - a[1]);
    const a0 = axes[0][0], a1 = axes[1][0], s0 = Math.max(0.05, axes[0][1]), s1 = Math.max(0.05, axes[1][1]);
    const mn = [bb.min.x, bb.min.y, bb.min.z], sc = Math.max(s0, s1);
    const off = seededRand(spec.id + pn.name)();
    for (let v = pn.v0; v < pn.v1; v++) {
      aCrack[v * 3 + 1] = (glass.position[v * 3 + a0] - mn[a0]) / sc * 0.9 + off * 0.25;
      aCrack[v * 3 + 2] = (glass.position[v * 3 + a1] - mn[a1]) / sc * 0.9 + 0.1;
    }
  }

  // ---- bounding sphere (generous: open doors, hanging bumpers, popped hood)
  const bb = new THREE.Box3();
  for (let v = 0; v < opaque.nV; v++) bb.expandByPoint(_v.set(opaque.position[v * 3], opaque.position[v * 3 + 1], opaque.position[v * 3 + 2]));
  const sphere = new THREE.Sphere(bb.getCenter(new THREE.Vector3()), bb.getSize(new THREE.Vector3()).length() / 2 + 0.9);

  const ws = T.windSt, rs = T.roofSt || T.windSt;
  out.windshieldOffset = new THREE.Vector3(0, ws && rs ? (ws.p.top + rs.p.top) / 2 : T.roofY - 0.2, ws && rs ? (ws.z + rs.z) / 2 : d.length * 0.18);

  const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    spec, S, T, layout: T.layout, opaque, glass, aCrack, bones, parts, lamps, panes, deform, gdeform, sphere, out, buildMs: ms,
    lodRanges: { near: [opaque.lod.near[0], opaque.lod.shared[1]], far: [opaque.lod.shared[0], opaque.lod.far[1]] },
    stats: { tris: opaque.nTri + glass.nTri, nearTris: (opaque.lod.shared[1] - opaque.lod.near[0]) / 3 + glass.nTri, farTris: (opaque.lod.far[1] - opaque.lod.shared[0]) / 3 + glass.nTri, verts: opaque.nV + glass.nV },
  };
}

const _v = new THREE.Vector3();
function rangeCenter(pos, v0, v1) { const c = new THREE.Vector3(); for (let v = v0; v < v1; v++) { c.x += pos[v * 3]; c.y += pos[v * 3 + 1]; c.z += pos[v * 3 + 2]; } return c.multiplyScalar(1 / Math.max(1, v1 - v0)); }
function rangeRadius(pos, v0, v1, c) { let r = 0; for (let v = v0; v < v1; v++) r = Math.max(r, Math.hypot(pos[v * 3] - c.x, pos[v * 3 + 1] - c.y, pos[v * 3 + 2] - c.z)); return r; }

/** vcFn in wheel-local coordinates (the wheel was flipped/moved before merge). */
function wheelLocalFn(fn, mx, mz) {
  const flip = mx < 0;
  return (x, y, z) => { let lx = x - mx, lz = z - mz; if (flip) { lx = -lx; lz = -lz; } return fn(lx, y, lz); };
}

/**
 * Grid of vertex indices (cell 0.2 m), vertex -> triangle adjacency (CSR) and two per-vertex noise values hashed from
 * the rest position (so coincident vertices of split normals / non-indexed pieces move identically: no cracks).
 */
function buildDeformData(G, nDeform, shape) {
  const pos = G.position, idx = G.index;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < nDeform; v++) for (let k = 0; k < 3; k++) { const x = pos[v * 3 + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x; }
  const cell = 0.2;
  for (let k = 0; k < 3; k++) { min[k] -= 0.01; max[k] += 0.01; }
  const dims = [0, 1, 2].map((k) => Math.max(1, Math.ceil((max[k] - min[k]) / cell)));
  const nc = dims[0] * dims[1] * dims[2];
  const cellOf = new Int32Array(nDeform);
  const count = new Int32Array(nc + 1);
  for (let v = 0; v < nDeform; v++) {
    const cx = Math.min(dims[0] - 1, Math.floor((pos[v * 3] - min[0]) / cell)), cy = Math.min(dims[1] - 1, Math.floor((pos[v * 3 + 1] - min[1]) / cell)), cz = Math.min(dims[2] - 1, Math.floor((pos[v * 3 + 2] - min[2]) / cell));
    const c = (cz * dims[1] + cy) * dims[0] + cx;
    cellOf[v] = c; count[c + 1]++;
  }
  for (let c = 0; c < nc; c++) count[c + 1] += count[c];
  const items = new Int32Array(nDeform), fill = count.slice(0, nc);
  for (let v = 0; v < nDeform; v++) items[fill[cellOf[v]]++] = v;
  // adjacency: triangles touching deformable vertices
  const adjStart = new Int32Array(nDeform + 1);
  for (let i = 0; i < idx.length; i++) { const v = idx[i]; if (v < nDeform) adjStart[v + 1]++; }
  for (let v = 0; v < nDeform; v++) adjStart[v + 1] += adjStart[v];
  const adjTris = new Int32Array(adjStart[nDeform]), af = adjStart.slice(0, nDeform);
  for (let i = 0; i < idx.length; i++) { const v = idx[i]; if (v < nDeform) adjTris[af[v]++] = (i / 3) | 0; }
  // per-vertex noise from the rest position
  const n1 = new Float32Array(nDeform), n2 = new Float32Array(nDeform), n3 = new Float32Array(nDeform);
  for (let v = 0; v < nDeform; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    // smooth value noise (cells of 12-25 cm): neighbouring vertices get similar values -> lumpy crumple, not spikes
    n1[v] = vnoise(x * 6.5, y * 6.5, z * 6.5); n2[v] = vnoise(x * 4.1 + 17.3, y * 4.1, z * 4.1); n3[v] = vnoise(x * 8.3 + 5.1, y * 8.3 + 2.2, z * 8.3);
  }
  // outward direction of a car-sized ellipsoid at the rest position (fold bulge axis; position-only so coincident
  // vertices agree)
  const odir = new Float32Array(nDeform * 3);
  for (let v = 0; v < nDeform; v++) {
    let ox = pos[v * 3] / shape.hx, oy = (pos[v * 3 + 1] - shape.yc) / shape.hy, oz = pos[v * 3 + 2] / shape.hz;
    const l = Math.sqrt(ox * ox + oy * oy + oz * oz) + 1e-6;
    odir[v * 3] = ox / l; odir[v * 3 + 1] = oy / l; odir[v * 3 + 2] = oz / l;
  }
  return { nDeform, grid: { min, cell, dims, start: count, items }, adjStart, adjTris, n1, n2, n3, odir, shape };
}
function h3(x, y, z) { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); }
/** Trilinear value noise (smoothstep-weighted) in 0..1. */
function vnoise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let u = x - xi, v = y - yi, w = z - zi;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
  const c = (a, b, d) => h3(xi + a, yi + b, zi + d);
  const x00 = c(0, 0, 0) + (c(1, 0, 0) - c(0, 0, 0)) * u, x10 = c(0, 1, 0) + (c(1, 1, 0) - c(0, 1, 0)) * u;
  const x01 = c(0, 0, 1) + (c(1, 0, 1) - c(0, 0, 1)) * u, x11 = c(0, 1, 1) + (c(1, 1, 1) - c(0, 1, 1)) * u;
  const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w;
}
