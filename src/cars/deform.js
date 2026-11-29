// Cheap, bounded car crumple (owned by CARS).
// One DeformTarget per merged geometry (opaque body, glass). A dent displaces the vertices inside a sphere around the
// impact point (found through a 0.2 m vertex grid, no full-buffer scan): push along the impact direction with a soft
// (1-d²/R²)² falloff, per-vertex noise, accordion folds along the push direction and sideways buckling, and every
// vertex is capped to MAXD from its REST position (accumulates hit after hit but the car stays readable). All terms
// depend only on the rest position, so coincident vertices (split normals, separate pieces lying on the body) move
// together: no cracks. A per-vertex damage value (aDmg) drives scuffed / scorched paint in the shader.
// Normals are NOT recomputed for the whole buffer: displaced vertices mark their 1-ring dirty, and flush(budget)
// recomputes at most `budget` vertex normals per call (area-weighted face normals via precomputed adjacency). GPU
// uploads use attribute update ranges covering only the touched vertex span.
const _up = [0, 1, 0];

export class DeformTarget {
  /**
   * geo: THREE.BufferGeometry (position, normal, aDmg?), data: template deform data, rest: {position, normal}, shape: {hx, hy, hz, yc} car half-extents
   */
  constructor(geo, data, rest, shape) {
    this.geo = geo; this.data = data; this.rest = rest; this.shape = shape;
    this.pos = geo.attributes.position.array;
    this.nrm = geo.attributes.normal.array;
    this.dmgAttr = geo.attributes.aDmg || null;
    this.dmg = this.dmgAttr ? this.dmgAttr.array : null;
    const n = data.nDeform;
    this.mark = new Uint8Array(n);
    this.queue = new Int32Array(n);
    this.qHead = 0; this.qLen = 0;
    // pending upload spans (vertex indices)
    this.pMin = Infinity; this.pMax = -1; this.nMin = Infinity; this.nMax = -1; this.dMin = Infinity; this.dMax = -1;
    this.dirtyAll = false;
    this.frame = 0; this.fullFrame = -1; // frame = render-frame counter set by the model (full-upload bookkeeping)
  }

  /**
   * Displace vertices. P, D: {x,y,z} car-local (D normalized, pointing into the car), R radius, amount (m), maxD cap,
   * strength (scuff). Returns the number of displaced vertices.
   */
  dent(P, D, R, amount, maxD, strength) {
    const d = this.data, g = d.grid, pos = this.pos, rest = this.rest.position, dmg = this.dmg;
    const R2 = R * R, reach = R + maxD;
    const sh = this.shape;
    const i0 = Math.max(0, Math.floor((P.x - reach - g.min[0]) / g.cell)), i1 = Math.min(g.dims[0] - 1, Math.floor((P.x + reach - g.min[0]) / g.cell));
    const j0 = Math.max(0, Math.floor((P.y - reach - g.min[1]) / g.cell)), j1 = Math.min(g.dims[1] - 1, Math.floor((P.y + reach - g.min[1]) / g.cell));
    const k0 = Math.max(0, Math.floor((P.z - reach - g.min[2]) / g.cell)), k1 = Math.min(g.dims[2] - 1, Math.floor((P.z + reach - g.min[2]) / g.cell));
    if (i0 > i1 || j0 > j1 || k0 > k1) return 0;
    // sideways buckling axis = D x up (fallback D x X when D is vertical)
    let bx = D.y * _up[2] - D.z * _up[1], by = D.z * _up[0] - D.x * _up[2], bz = D.x * _up[1] - D.y * _up[0];
    let bl = Math.sqrt(bx * bx + by * by + bz * bz); if (bl < 0.2) { bx = 0; by = D.z; bz = -D.y; bl = Math.sqrt(by * by + bz * bz) || 1; }
    bx /= bl; by /= bl; bz /= bl;
    const FOLD = 22, ihx = 1 / sh.hx, ihy = 1 / sh.hy, ihz = 1 / sh.hz, yc = sh.yc;
    const n1 = d.n1, n2 = d.n2, n3 = d.n3, start = g.start, items = g.items, dims = g.dims;
    let moved = 0, vmin = this.pMin, vmax = this.pMax;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
      const row = (k * dims[1] + j) * dims[0];
      for (let i = i0; i <= i1; i++) {
        const c = row + i;
        for (let q = start[c], qe = start[c + 1]; q < qe; q++) {
          const v = items[q], o = v * 3;
          const dx = pos[o] - P.x, dy = pos[o + 1] - P.y, dz = pos[o + 2] - P.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= R2) continue;
          const t = 1 - d2 / R2, f = t * t;
          const rx = rest[o], ry = rest[o + 1], rz = rest[o + 2];
          const a = amount * f * (0.55 + 0.9 * n1[v]);
          // position-only outward direction (ellipsoid normal) for the fold bulge
          let ox = rx * ihx, oy = (ry - yc) * ihy, oz = rz * ihz;
          const ol = 1 / (Math.sqrt(ox * ox + oy * oy + oz * oz) + 1e-6); ox *= ol; oy *= ol; oz *= ol;
          const fold = Math.sin((rx * D.x + ry * D.y + rz * D.z) * FOLD + n2[v] * 6.283) * a * 0.38;
          const cr = a * 0.3 * (n3[v] - 0.5);
          let ex = pos[o] + D.x * a + ox * fold + bx * cr - rx;
          let ey = pos[o + 1] + D.y * a * 0.85 + oy * fold + by * cr - a * 0.1 * (n2[v] - 0.3) - ry;
          let ez = pos[o + 2] + D.z * a + oz * fold + bz * cr - rz;
          const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
          if (el > maxD) { const s = maxD / el; ex *= s; ey *= s; ez *= s; }
          pos[o] = rx + ex; pos[o + 1] = ry + ey; pos[o + 2] = rz + ez;
          if (dmg) { const sc = Math.min(1, f * strength * 0.85 + Math.min(el, maxD) * 1.8); if (sc > dmg[v]) dmg[v] = sc; }
          if (v < vmin) vmin = v; if (v > vmax) vmax = v;
          this._markRing(v);
          moved++;
        }
      }
    }
    this.pMin = vmin; this.pMax = vmax;
    if (dmg && moved) { if (vmin < this.dMin) this.dMin = vmin; if (vmax > this.dMax) this.dMax = vmax; }
    return moved;
  }

  _markRing(v) {
    const d = this.data, as = d.adjStart, at = d.adjTris, idx = this.geo.index.array, n = d.nDeform, mark = this.mark;
    for (let q = as[v], qe = as[v + 1]; q < qe; q++) {
      const t = at[q] * 3;
      for (let k = 0; k < 3; k++) {
        const u = idx[t + k];
        if (u < n && !mark[u]) { mark[u] = 1; this.queue[(this.qHead + this.qLen) % n] = u; this.qLen++; }
      }
    }
  }

  /** Recompute up to `budget` dirty vertex normals and schedule the GPU uploads. Returns the number processed. */
  flush(budget) {
    const d = this.data, as = d.adjStart, at = d.adjTris, idx = this.geo.index.array, pos = this.pos, nrm = this.nrm, n = d.nDeform;
    let done = 0, nmin = this.nMin, nmax = this.nMax;
    while (this.qLen > 0 && done < budget) {
      const v = this.queue[this.qHead]; this.qHead = (this.qHead + 1) % n; this.qLen--;
      this.mark[v] = 0;
      let sx = 0, sy = 0, sz = 0;
      for (let q = as[v], qe = as[v + 1]; q < qe; q++) {
        const t = at[q] * 3, a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
        const e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
        sx += e1y * e2z - e1z * e2y; sy += e1z * e2x - e1x * e2z; sz += e1x * e2y - e1y * e2x;
      }
      const l = Math.sqrt(sx * sx + sy * sy + sz * sz);
      if (l > 1e-12) { const o = v * 3; nrm[o] = sx / l; nrm[o + 1] = sy / l; nrm[o + 2] = sz / l; }
      if (v < nmin) nmin = v; if (v > nmax) nmax = v;
      done++;
    }
    this.nMin = nmin; this.nMax = nmax;
    this._upload();
    return done;
  }

  get pending() { return this.qLen; }

  _upload() {
    const A = this.geo.attributes;
    if (this.dirtyAll || this.fullFrame === this.frame) {
      // full upload pending this frame: partial ranges would turn it into a partial upload, so add none
      if (this.dirtyAll) for (const k of ['position', 'normal', 'aDmg']) if (A[k]) { A[k].clearUpdateRanges(); A[k].needsUpdate = true; }
      this.dirtyAll = false; this.fullFrame = this.frame;
      this.pMin = this.nMin = this.dMin = Infinity; this.pMax = this.nMax = this.dMax = -1;
      return;
    }
    if (this.pMax >= 0) { range(A.position, this.pMin, this.pMax); this.pMin = Infinity; this.pMax = -1; }
    if (this.nMax >= 0) { range(A.normal, this.nMin, this.nMax); this.nMin = Infinity; this.nMax = -1; }
    if (this.dMax >= 0 && A.aDmg) { range(A.aDmg, this.dMin, this.dMax); this.dMin = Infinity; this.dMax = -1; }
  }

  /** Back to the pristine shape (array copies + one full upload of the touched attributes). */
  reset() {
    this.pos.set(this.rest.position);
    this.nrm.set(this.rest.normal);
    if (this.dmg) this.dmg.fill(0);
    this.mark.fill(0); this.qHead = 0; this.qLen = 0;
    this.dirtyAll = true;
    this._upload();
  }
}

function range(attr, v0, v1) {
  // ranges accumulate until the renderer uploads them (three clears them after the upload)
  const s = attr.itemSize;
  attr.addUpdateRange(v0 * s, (v1 - v0 + 1) * s);
  attr.needsUpdate = true;
}
