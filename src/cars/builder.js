// Piece builder for the merged, skinned car meshes (owned by CARS).
// Every car is assembled from many small "pieces" (shell panels, bumpers, lamps, wheels, interior...). Each piece
// carries per-vertex material parameters, a bone (the part it moves with), a LOD set and a UV mode. finalize() merges
// all pieces into ONE indexed geometry description (plain typed arrays, cached per car spec):
//   - vertices are ordered by bone (each bone/part = one contiguous vertex range; wheel bones last = not deformable)
//   - triangles are ordered by LOD set: [near-only | shared | far-only], so near LOD = drawRange(0, near+shared) and far
//     LOD = drawRange(nearOnly, shared+far) of the same buffers (switching LOD costs nothing, dents apply to both)
// Attributes: position, normal, uv (livery atlas), color (linear rgb), skinIndex/skinWeight (rigid: one bone, weight 1),
// aMat (u8 x4 normalized: roughness, metalness, clearcoat, kind/255; kind 1 = paint (grime), 2 head, 3 tail/brake,
// 4 reverse, 5 amber indicator, 6 chrome/trim that gets a little grime).
import * as THREE from 'three';

export const KIND = { NONE: 0, PAINT: 1, HEAD: 2, TAIL: 3, REV: 4, AMBER: 5, DIRTY: 6 };
// material presets: [roughness, metalness, clearcoat, kind]
export const MAT = {
  paint: [0.42, 0.22, 0.75, KIND.PAINT],
  paintSatin: [0.55, 0.2, 0.35, KIND.PAINT],
  chrome: [0.14, 1.0, 0.0, KIND.DIRTY],
  satin: [0.3, 0.92, 0.0, KIND.DIRTY],
  alloy: [0.26, 0.85, 0.0, KIND.DIRTY],
  steel: [0.42, 0.55, 0.25, KIND.DIRTY],
  trim: [0.62, 0.08, 0.0, KIND.DIRTY],
  gloss: [0.3, 0.05, 0.5, KIND.DIRTY],
  rubber: [0.92, 0.0, 0.0, KIND.NONE],
  interior: [0.85, 0.04, 0.0, KIND.NONE],
  head: [0.12, 0.1, 0.6, KIND.HEAD],
  tail: [0.22, 0.05, 0.6, KIND.TAIL],
  rev: [0.18, 0.05, 0.6, KIND.REV],
  amber: [0.2, 0.05, 0.6, KIND.AMBER],
  mirror: [0.05, 1.0, 0.0, KIND.NONE],
  grille: [0.4, 0.55, 0.0, KIND.DIRTY],
  plate: [0.45, 0.1, 0.3, KIND.NONE],
  dark: [0.75, 0.0, 0.0, KIND.NONE],
};

export function hexVC(hex) { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; }

/** Copy a geometry's attributes into plain arrays (index kept if present, normals computed if missing). */
function extract(geo) {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const p = geo.attributes.position, n = geo.attributes.normal, u = geo.attributes.uv;
  const nv = p.count;
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
  for (let i = 0; i < nv; i++) {
    pos[i * 3] = p.getX(i); pos[i * 3 + 1] = p.getY(i); pos[i * 3 + 2] = p.getZ(i);
    nrm[i * 3] = n.getX(i); nrm[i * 3 + 1] = n.getY(i); nrm[i * 3 + 2] = n.getZ(i);
    if (u) { uv[i * 2] = u.getX(i); uv[i * 2 + 1] = u.getY(i); }
  }
  let idx;
  if (geo.index) { idx = new Uint32Array(geo.index.count); for (let i = 0; i < idx.length; i++) idx[i] = geo.index.getX(i); }
  else { idx = new Uint32Array(nv); for (let i = 0; i < nv; i++) idx[i] = i; }
  const vcSrc = geo.attributes.color ? new Float32Array(nv * 3) : null;
  if (vcSrc) { const c = geo.attributes.color; for (let i = 0; i < nv; i++) { vcSrc[i * 3] = c.getX(i); vcSrc[i * 3 + 1] = c.getY(i); vcSrc[i * 3 + 2] = c.getZ(i); } }
  return { pos, nrm, uv, idx, vcSrc, hasUv: !!u };
}

/**
 * Collects pieces. add(geo, opts):
 *   bone   bone index (rigid skinning)          mat   MAT preset array            vc   [r,g,b] linear (default white)
 *   uv     'atlas' (keep geo uv) | [u,v] fixed texel | {rect:[u0,v0,u1,v1]} remap geo uv (0..1) into the rect
 *   lod    'shared' | 'near' | 'far'            tag   optional label (lamps/panes register vertex ranges by tag)
 * The geometry is consumed (disposed).
 */
export class PieceBuilder {
  constructor(name) { this.name = name; this.pieces = []; }

  add(geo, { bone = 0, mat = MAT.paint, vc = null, uv = null, lod = 'shared', tag = null, vcFn = null } = {}) {
    if (!geo) return null;
    const e = extract(geo);
    geo.dispose();
    if (!e.idx.length) return null;
    const piece = { bone, mat, vc, uvMode: uv, lod, tag, ...e, vcFn };
    this.pieces.push(piece);
    return piece;
  }

  /**
   * Merge: returns {position, normal, uv, color, skinIndex, skinWeight, aMat, index, nV, nTri, lod:{near,shared,far},
   *   boneRanges: Map(bone -> [v0, v1)), tagRanges: Map(tag -> [{v0, v1, center}]), triBones (bone per triangle, by final order)}
   * whiteUV: texel used for non-atlas pieces without an explicit uv.
   */
  finalize(whiteUV) {
    const order = this.pieces.map((p, i) => i).sort((a, b) => (this.pieces[a].bone - this.pieces[b].bone) || (a - b));
    let nV = 0, nI = 0;
    for (const p of this.pieces) { nV += p.pos.length / 3; nI += p.idx.length; }
    const position = new Float32Array(nV * 3), normal = new Float32Array(nV * 3), uv = new Float32Array(nV * 2), color = new Float32Array(nV * 3);
    const skinIndex = new Uint8Array(nV * 4), skinWeight = new Uint8Array(nV * 4), aMat = new Uint8Array(nV * 4);
    const base = new Array(this.pieces.length);
    const boneRanges = new Map(), tagRanges = new Map();
    let v = 0;
    for (const pi of order) {
      const p = this.pieces[pi], n = p.pos.length / 3;
      base[pi] = v;
      position.set(p.pos, v * 3); normal.set(p.nrm, v * 3);
      const m = p.mat, r = Math.round(m[0] * 255), mt = Math.round(m[1] * 255), cc = Math.round(m[2] * 255), k = m[3];
      let u0 = whiteUV[0], v0 = whiteUV[1], rect = null, keep = false;
      if (p.uvMode === 'atlas') keep = true;
      else if (Array.isArray(p.uvMode)) { u0 = p.uvMode[0]; v0 = p.uvMode[1]; }
      else if (p.uvMode && p.uvMode.rect) rect = p.uvMode.rect;
      for (let i = 0; i < n; i++) {
        const o = v + i;
        if (keep) { uv[o * 2] = p.uv[i * 2]; uv[o * 2 + 1] = p.uv[i * 2 + 1]; }
        else if (rect) { uv[o * 2] = rect[0] + (rect[2] - rect[0]) * p.uv[i * 2]; uv[o * 2 + 1] = rect[1] + (rect[3] - rect[1]) * p.uv[i * 2 + 1]; }
        else { uv[o * 2] = u0; uv[o * 2 + 1] = v0; }
        if (p.vcFn) { const c = p.vcFn(p.pos[i * 3], p.pos[i * 3 + 1], p.pos[i * 3 + 2], p.nrm[i * 3], p.nrm[i * 3 + 1], p.nrm[i * 3 + 2]); color[o * 3] = c[0]; color[o * 3 + 1] = c[1]; color[o * 3 + 2] = c[2]; }
        else if (p.vc) { color[o * 3] = p.vc[0]; color[o * 3 + 1] = p.vc[1]; color[o * 3 + 2] = p.vc[2]; }
        else if (p.vcSrc) { color[o * 3] = p.vcSrc[i * 3]; color[o * 3 + 1] = p.vcSrc[i * 3 + 1]; color[o * 3 + 2] = p.vcSrc[i * 3 + 2]; }
        else { color[o * 3] = 1; color[o * 3 + 1] = 1; color[o * 3 + 2] = 1; }
        skinIndex[o * 4] = p.bone; skinWeight[o * 4] = 255;
        aMat[o * 4] = r; aMat[o * 4 + 1] = mt; aMat[o * 4 + 2] = cc; aMat[o * 4 + 3] = k;
      }
      const br = boneRanges.get(p.bone); if (br) br[1] = v + n; else boneRanges.set(p.bone, [v, v + n]);
      if (p.tag) {
        let cx = 0, cy = 0, cz = 0;
        for (let i = 0; i < n; i++) { cx += p.pos[i * 3]; cy += p.pos[i * 3 + 1]; cz += p.pos[i * 3 + 2]; }
        const ent = { v0: v, v1: v + n, center: new THREE.Vector3(cx / n, cy / n, cz / n), piece: p };
        const l = tagRanges.get(p.tag); if (l) l.push(ent); else tagRanges.set(p.tag, [ent]);
      }
      v += n;
    }
    // triangles: by LOD set, then bone
    const sets = { near: [], shared: [], far: [] };
    for (const pi of order) { const p = this.pieces[pi]; (sets[p.lod] || sets.shared).push(pi); }
    const index = nV > 65535 ? new Uint32Array(nI) : new Uint16Array(nI);
    const triBone = new Uint8Array(nI / 3);
    let ii = 0;
    const lod = {};
    for (const s of ['near', 'shared', 'far']) {
      const start = ii;
      for (const pi of sets[s]) {
        const p = this.pieces[pi], b = base[pi];
        for (let k = 0; k < p.idx.length; k++) { index[ii + k] = p.idx[k] + b; }
        triBone.fill(p.bone, ii / 3, (ii + p.idx.length) / 3);
        ii += p.idx.length;
      }
      lod[s] = [start, ii];
    }
    // per bone triangle ranges per set (triangles inside one set are sorted by bone because pieces are in bone order)
    const boneTris = new Map();
    for (const s of ['near', 'shared', 'far']) {
      const [a, b] = lod[s];
      for (let t = a / 3; t < b / 3; t++) {
        const bn = triBone[t];
        let e = boneTris.get(bn); if (!e) { e = []; boneTris.set(bn, e); }
        const last = e[e.length - 1];
        if (last && last[1] === t * 3) last[1] = t * 3 + 3; else e.push([t * 3, t * 3 + 3, s]);
      }
    }
    for (const p of this.pieces) { p.pos = p.nrm = p.uv = p.idx = null; }
    return { position, normal, uv, color, skinIndex, skinWeight, aMat, index, nV, nTri: nI / 3, lod, boneRanges, tagRanges, boneTris };
  }
}

// ------------------------------------------------------------------ primitive helpers (all return BufferGeometry)
const _m = new THREE.Matrix4();
export function xform(g, { t = null, r = null, s = null } = {}) {
  if (s) g.scale(s[0], s[1], s[2]);
  if (r) g.applyMatrix4(_m.makeRotationFromEuler(new THREE.Euler(r[0], r[1], r[2], r[3] || 'XYZ')));
  if (t) g.translate(t[0], t[1], t[2]);
  return g;
}
export function box(w, h, d, x = 0, y = 0, z = 0, r = null) { return xform(new THREE.BoxGeometry(w, h, d), { r, t: [x, y, z] }); }
export function cyl(r0, r1, h, seg, opts = {}) { return xform(new THREE.CylinderGeometry(r0, r1, h, seg, 1, !!opts.open), opts); }

/** Chamfered box (bevelled edges): non-indexed (flat facets) with normals. segX splits along x for dents. */
export function chamferBox(w, h, d, c, segX = 1) {
  const hw = w / 2, hh = h / 2, hd = d / 2;
  c = Math.min(c, hh * 0.9, hd * 0.9, hw * 0.45);
  const prof = [[-hh + c, hd], [hh - c, hd], [hh, hd - c], [hh, -hd + c], [hh - c, -hd], [-hh + c, -hd], [-hh, -hd + c], [-hh, hd - c]];
  const pos = [], idx = [];
  const rings = [[-hw, 0.62], [-hw + c, 1]];
  for (let i = 1; i < segX; i++) rings.push([-hw + c + (w - 2 * c) * i / segX, 1]);
  rings.push([hw - c, 1], [hw, 0.62]);
  for (const [x, s] of rings) for (const [y, z] of prof) pos.push(x, y * s, z * s);
  const n = prof.length, nr = rings.length;
  for (let r = 0; r < nr - 1; r++) for (let i = 0; i < n; i++) {
    const a = r * n + i, b = r * n + (i + 1) % n, cc = (r + 1) * n + (i + 1) % n, dd = (r + 1) * n + i;
    idx.push(a, dd, b, b, dd, cc);
  }
  const c0 = pos.length / 3; pos.push(-hw, 0, 0); const c1 = pos.length / 3; pos.push(hw, 0, 0);
  for (let i = 0; i < n; i++) { idx.push(c0, i, (i + 1) % n); idx.push(c1, (nr - 1) * n + (i + 1) % n, (nr - 1) * n + i); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const ng = g.toNonIndexed(); g.dispose();
  ng.computeVertexNormals();
  return ng;
}

/** Rounded (smooth-shaded) box made of a lathe-like superellipse profile extruded along x. Indexed, smooth normals. */
export function roundBox(w, h, d, rad, segR = 3, segX = 1) {
  const hw = w / 2, hh = h / 2, hd = d / 2;
  rad = Math.min(rad, hh * 0.95, hd * 0.95);
  const prof = [];
  // corner centres in (y,z); angles sweep each quarter
  const cs = [[hh - rad, hd - rad, Math.PI / 2, 0], [hh - rad, -hd + rad, 0, -Math.PI / 2], [-hh + rad, -hd + rad, -Math.PI / 2, -Math.PI], [-hh + rad, hd - rad, Math.PI, Math.PI / 2]];
  for (const [cy, cz, a0, a1] of cs) for (let i = 0; i <= segR; i++) { const a = a0 + (a1 - a0) * i / segR; prof.push([cy + Math.sin(a) * rad, cz + Math.cos(a) * rad]); }
  const n = prof.length;
  const pos = [], idx = [];
  const xs = []; for (let i = 0; i <= segX; i++) xs.push(-hw + w * i / segX);
  for (const x of xs) for (const [y, z] of prof) pos.push(x, y, z);
  for (let r = 0; r < xs.length - 1; r++) for (let i = 0; i < n; i++) {
    const a = r * n + i, b = r * n + (i + 1) % n, c = (r + 1) * n + (i + 1) % n, dd = (r + 1) * n + i;
    idx.push(a, dd, b, b, dd, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // caps (flat, separate verts)
  const capPos = [], capIdx = [];
  for (const [x, sgn] of [[-hw, -1], [hw, 1]]) {
    const b = capPos.length / 3;
    capPos.push(x, 0, 0);
    for (const [y, z] of prof) capPos.push(x, y, z);
    for (let i = 0; i < n; i++) { const a = b + 1 + i, c = b + 1 + (i + 1) % n; if (sgn > 0) capIdx.push(b, c, a); else capIdx.push(b, a, c); }
  }
  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
  cg.setIndex(capIdx); cg.computeVertexNormals();
  const m = mergeIndexed([g, cg]);
  return m;
}

/** Merge indexed/non-indexed geometries keeping position+normal(+uv) and indices (no attribute normalisation needed). */
export function mergeIndexed(list) {
  let nv = 0, ni = 0, hasUv = true;
  for (const g of list) { if (!g.attributes.normal) g.computeVertexNormals(); nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; if (!g.attributes.uv) hasUv = false; }
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = hasUv ? new Float32Array(nv * 2) : null, idx = new Uint32Array(ni);
  let v = 0, i = 0;
  for (const g of list) {
    const p = g.attributes.position, n = g.attributes.normal, c = p.count;
    pos.set(p.array.length === c * 3 ? p.array : Float32Array.from({ length: c * 3 }, (_, k) => p.getComponent(Math.floor(k / 3), k % 3)), v * 3);
    nrm.set(n.array.length === c * 3 ? n.array : Float32Array.from({ length: c * 3 }, (_, k) => n.getComponent(Math.floor(k / 3), k % 3)), v * 3);
    if (uv) uv.set(g.attributes.uv.array, v * 2);
    if (g.index) { for (let k = 0; k < g.index.count; k++) idx[i + k] = g.index.getX(k) + v; i += g.index.count; }
    else { for (let k = 0; k < c; k++) idx[i + k] = v + k; i += c; }
    v += c;
    g.dispose();
  }
  const m = new THREE.BufferGeometry();
  m.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  m.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  if (uv) m.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  m.setIndex(new THREE.BufferAttribute(idx, 1));
  return m;
}

/**
 * Sweep a closed 2D profile (in the local plane perpendicular to the path) along a 3D polyline. Smooth normals along
 * the path, profile creases where flat=true. path: Vector3[]; prof: [[u,v],...] (u = along `side`, v = along `up`);
 * up: Vector3 reference up. Returns indexed geometry (open ends unless caps).
 */
export function sweep(path, prof, up = new THREE.Vector3(0, 1, 0), { closed = true, caps = false, flat = false } = {}) {
  const pos = [], idx = [];
  const n = prof.length;
  const T = new THREE.Vector3(), S = new THREE.Vector3(), U = new THREE.Vector3();
  for (let i = 0; i < path.length; i++) {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
    T.subVectors(b, a).normalize();
    S.crossVectors(up, T); if (S.lengthSq() < 1e-8) S.set(1, 0, 0); S.normalize();
    U.crossVectors(T, S).normalize();
    for (const [u, v] of prof) pos.push(path[i].x + S.x * u + U.x * v, path[i].y + S.y * u + U.y * v, path[i].z + S.z * u + U.z * v);
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < path.length - 1; i++) for (let k = 0; k < segs; k++) {
    const a = i * n + k, b = i * n + (k + 1) % n, c = (i + 1) * n + (k + 1) % n, d = (i + 1) * n + k;
    idx.push(a, b, d, b, c, d);
  }
  if (caps) {
    for (const [i, flip] of [[0, true], [path.length - 1, false]]) {
      const cIdx = pos.length / 3; pos.push(path[i].x, path[i].y, path[i].z);
      for (let k = 0; k < n; k++) { const a = i * n + k, b = i * n + (k + 1) % n; if (flip) idx.push(cIdx, b, a); else idx.push(cIdx, a, b); }
    }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  if (flat) { const ng = g.toNonIndexed(); g.dispose(); g = ng; }
  g.computeVertexNormals();
  return g;
}

/** Lathe around the X axis (wheel axis). prof [[radius, x], ...]. */
export function latheX(prof, seg, phase = 0) {
  const g = new THREE.LatheGeometry(prof.map(([r, x]) => new THREE.Vector2(r, x)), seg, phase);
  g.rotateZ(-Math.PI / 2);
  return g;
}

/** Flat disc facing +x (or -x when back=true) at x, radius r, seg segments. */
export function discX(r, seg, x, back = false) {
  const g = new THREE.CircleGeometry(r, seg);
  g.rotateY(back ? -Math.PI / 2 : Math.PI / 2);
  g.translate(x, 0, 0);
  return g;
}

/** Plane facing +z centred at (x,y,z), optionally rotated about Y (ry) — uv 0..1. */
export function quad(w, h, x, y, z, ry = 0, rx = 0) {
  const g = new THREE.PlaneGeometry(w, h);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}
