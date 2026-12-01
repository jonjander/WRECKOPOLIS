// Lightweight geometry accumulator used by the WORLD module to build merged, vertex-colored static meshes
// (one draw call per material) without allocating thousands of intermediate BufferGeometries.
import * as THREE from 'three';

const _m = new THREE.Matrix4(), _n = new THREE.Matrix3(), _v = new THREE.Vector3(), _w = new THREE.Vector3();
const _c = new THREE.Color();

export class MeshBuilder {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; this.col = []; this.idx = []; }
  get vertCount() { return this.pos.length / 3; }
  isEmpty() { return this.idx.length === 0; }

  /** Append one vertex. color: THREE.Color or [r,g,b] */
  v(x, y, z, nx, ny, nz, u, vv, c) {
    this.pos.push(x, y, z); this.nrm.push(nx, ny, nz); this.uv.push(u, vv);
    if (c.isColor) this.col.push(c.r, c.g, c.b); else this.col.push(c[0], c[1], c[2]);
    return this.pos.length / 3 - 1;
  }

  /** Quad p0..p3 (counter-clockwise seen from the front). uv = [u0,v0,u1,v1] mapped p0=(u0,v0) p1=(u1,v0) p2=(u1,v1) p3=(u0,v1). */
  quad(p0, p1, p2, p3, uv, c, normal = null) {
    let nx, ny, nz;
    if (normal) { nx = normal.x; ny = normal.y; nz = normal.z; } else {
      _v.subVectors(p2, p0); _w.subVectors(p3, p1); _v.cross(_w);
      const l = _v.length();
      if (l > 1e-9) { nx = _v.x / l; ny = _v.y / l; nz = _v.z / l; } else { nx = 0; ny = 1; nz = 0; }
    }
    const u0 = uv ? uv[0] : 0, v0 = uv ? uv[1] : 0, u1 = uv ? uv[2] : 1, v1 = uv ? uv[3] : 1;
    const a = this.v(p0.x, p0.y, p0.z, nx, ny, nz, u0, v0, c);
    this.v(p1.x, p1.y, p1.z, nx, ny, nz, u1, v0, c);
    this.v(p2.x, p2.y, p2.z, nx, ny, nz, u1, v1, c);
    this.v(p3.x, p3.y, p3.z, nx, ny, nz, u0, v1, c);
    this.idx.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }

  /**
   * Ruled strip between two polylines of equal length (a[i] ↔ b[i]).
   * uvRow: optional (i) => [u0, v0, u1, v1] per segment; otherwise 0..1 along the strip.
   */
  ruledStrip(a, b, c, uvRow = null) {
    const n = Math.min(a.length, b.length);
    if (n < 2) return;
    for (let i = 0; i < n - 1; i++) {
      const uv = uvRow ? uvRow(i) : [i / (n - 1), 0, (i + 1) / (n - 1), 1];
      this.quadFan(a[i], a[i + 1], b[i + 1], b[i], uv, c);
    }
  }

  /**
   * Non-planar-safe quad: a centre vertex + 4 triangles so hillside berms don't leave
   * convex-hull gaps when the four corners aren't coplanar.
   */
  quadFan(p0, p1, p2, p3, uv, c, normal = null) {
    const mx = (p0.x + p1.x + p2.x + p3.x) * 0.25;
    const my = (p0.y + p1.y + p2.y + p3.y) * 0.25;
    const mz = (p0.z + p1.z + p2.z + p3.z) * 0.25;
    const mid = { x: mx, y: my, z: mz };
    let nx, ny, nz;
    if (normal) { nx = normal.x; ny = normal.y; nz = normal.z; } else {
      _v.subVectors(p2, p0); _w.subVectors(p3, p1); _v.cross(_w);
      const l = _v.length();
      if (l > 1e-9) { nx = _v.x / l; ny = _v.y / l; nz = _v.z / l; } else { nx = 0; ny = 1; nz = 0; }
    }
    const u0 = uv ? uv[0] : 0, v0 = uv ? uv[1] : 0, u1 = uv ? uv[2] : 1, v1 = uv ? uv[3] : 1;
    const um = (u0 + u1) * 0.5, vm = (v0 + v1) * 0.5;
    const i0 = this.v(p0.x, p0.y, p0.z, nx, ny, nz, u0, v0, c);
    const i1 = this.v(p1.x, p1.y, p1.z, nx, ny, nz, u1, v0, c);
    const i2 = this.v(p2.x, p2.y, p2.z, nx, ny, nz, u1, v1, c);
    const i3 = this.v(p3.x, p3.y, p3.z, nx, ny, nz, u0, v1, c);
    const im = this.v(mid.x, mid.y, mid.z, nx, ny, nz, um, vm, c);
    this.idx.push(im, i0, i1, im, i1, i2, im, i2, i3, im, i3, i0);
  }

  /**
   * Oriented box. center (x,y,z) is the box CENTER, size (sx,sy,sz), yaw around Y.
   * opts: {color, top, bottom, uvScale (m per texture unit; null = 0..1 per face), faces: bitmask 1=+x 2=-x 4=+y 8=-y 16=+z 32=-z, colors:{px,nx,py,ny,pz,nz}}
   */
  box(x, y, z, sx, sy, sz, yaw = 0, opts = {}) {
    const c = opts.color || [1, 1, 1];
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const T = (lx, ly, lz) => new THREE.Vector3(x + lx * cs + lz * sn, y + ly, z - lx * sn + lz * cs);
    const faces = opts.faces ?? 63;
    const us = opts.uvScale || 0;
    const fc = opts.colors || {};
    const uvf = (w, h) => (us ? [0, 0, w / us, h / us] : [0, 0, 1, 1]);
    // +Z face
    if (faces & 16) this.quad(T(-hx, -hy, hz), T(hx, -hy, hz), T(hx, hy, hz), T(-hx, hy, hz), uvf(sx, sy), fc.pz || c);
    if (faces & 32) this.quad(T(hx, -hy, -hz), T(-hx, -hy, -hz), T(-hx, hy, -hz), T(hx, hy, -hz), uvf(sx, sy), fc.nz || c);
    if (faces & 1) this.quad(T(hx, -hy, hz), T(hx, -hy, -hz), T(hx, hy, -hz), T(hx, hy, hz), uvf(sz, sy), fc.px || c);
    if (faces & 2) this.quad(T(-hx, -hy, -hz), T(-hx, -hy, hz), T(-hx, hy, hz), T(-hx, hy, -hz), uvf(sz, sy), fc.nx || c);
    if (faces & 4) this.quad(T(-hx, hy, hz), T(hx, hy, hz), T(hx, hy, -hz), T(-hx, hy, -hz), uvf(sx, sz), fc.py || opts.top || c);
    if (faces & 8) this.quad(T(-hx, -hy, -hz), T(hx, -hy, -hz), T(hx, -hy, hz), T(-hx, -hy, hz), uvf(sx, sz), fc.ny || opts.bottom || c);
  }

  /** Vertical cylinder (low poly), base center at (x,y,z). */
  cylinder(x, y, z, rTop, rBot, h, seg, c, opts = {}) {
    const top = opts.capTop !== false, bot = !!opts.capBottom;
    const base = this.vertCount;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const slope = (rBot - rTop) / h;
      const nl = Math.hypot(1, slope);
      this.v(x + ca * rBot, y, z + sa * rBot, ca / nl, slope / nl, sa / nl, i / seg, 0, c);
      this.v(x + ca * rTop, y + h, z + sa * rTop, ca / nl, slope / nl, sa / nl, i / seg, 1, c);
    }
    for (let i = 0; i < seg; i++) {
      const a = base + i * 2;
      this.idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
    if (top && rTop > 0) {
      const cc = this.v(x, y + h, z, 0, 1, 0, 0.5, 0.5, opts.capColor || c);
      const s = this.vertCount;
      for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2; this.v(x + Math.cos(a) * rTop, y + h, z + Math.sin(a) * rTop, 0, 1, 0, 0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5, opts.capColor || c); }
      for (let i = 0; i < seg; i++) this.idx.push(cc, s + i + 1, s + i);
    }
    if (bot && rBot > 0) {
      const cc = this.v(x, y, z, 0, -1, 0, 0.5, 0.5, c);
      const s = this.vertCount;
      for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2; this.v(x + Math.cos(a) * rBot, y, z + Math.sin(a) * rBot, 0, -1, 0, 0.5, 0.5, c); }
      for (let i = 0; i < seg; i++) this.idx.push(cc, s + i, s + i + 1);
    }
  }

  /** Low-poly sphere-ish (icosahedron-like via lat/long). */
  sphere(x, y, z, r, c, seg = 6, rings = 4) {
    const base = this.vertCount;
    for (let j = 0; j <= rings; j++) {
      const p = (j / rings) * Math.PI, sp = Math.sin(p), cp = Math.cos(p);
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        const nx = Math.cos(a) * sp, ny = cp, nz = Math.sin(a) * sp;
        this.v(x + nx * r, y + ny * r, z + nz * r, nx, ny, nz, i / seg, j / rings, c);
      }
    }
    for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
      const a = base + j * (seg + 1) + i, b = a + seg + 1;
      this.idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  /** Append another builder transformed by a Matrix4. */
  append(other, matrix = null) {
    const base = this.vertCount;
    if (matrix) _n.getNormalMatrix(matrix);
    for (let i = 0; i < other.pos.length; i += 3) {
      if (matrix) {
        _v.set(other.pos[i], other.pos[i + 1], other.pos[i + 2]).applyMatrix4(matrix);
        _w.set(other.nrm[i], other.nrm[i + 1], other.nrm[i + 2]).applyMatrix3(_n).normalize();
        this.pos.push(_v.x, _v.y, _v.z); this.nrm.push(_w.x, _w.y, _w.z);
      } else {
        this.pos.push(other.pos[i], other.pos[i + 1], other.pos[i + 2]); this.nrm.push(other.nrm[i], other.nrm[i + 1], other.nrm[i + 2]);
      }
    }
    for (const u of other.uv) this.uv.push(u);
    for (const c of other.col) this.col.push(c);
    for (const i of other.idx) this.idx.push(i + base);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    const n = this.pos.length / 3;
    g.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

/** Hex/number/string -> [r,g,b] linear-ish array (THREE.Color handles sRGB conversion). */
export function col(hex, mul = 1) {
  _c.set(hex);
  return [_c.r * mul, _c.g * mul, _c.b * mul];
}

/** Multiplies an [r,g,b] by a scalar (new array). */
export function shade(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }

/** Group of MeshBuilders keyed by material name, built into meshes at the end. */
export class BuilderSet {
  constructor() { this.map = new Map(); }
  get(key) { let b = this.map.get(key); if (!b) { b = new MeshBuilder(); this.map.set(key, b); } return b; }
  /** materials: {key: THREE.Material}; returns array of meshes added to group. */
  buildInto(group, materials, { castShadow = true, receiveShadow = true, shadowless = [] } = {}) {
    const out = [];
    for (const [key, b] of this.map) {
      if (b.isEmpty()) continue;
      const mat = materials[key];
      if (!mat) { console.warn('[world] no material for', key); continue; }
      const mesh = new THREE.Mesh(b.build(), mat);
      mesh.castShadow = castShadow && !shadowless.includes(key);
      mesh.receiveShadow = receiveShadow;
      mesh.name = 'static_' + key;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      group.add(mesh); out.push(mesh);
    }
    this.map.clear();
    return out;
  }
}
