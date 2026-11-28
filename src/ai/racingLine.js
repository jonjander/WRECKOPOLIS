// Racing line + per-sample track geometry shared by every AIDriver on a track (owned by AI).
//
//   const rl = getRacingLine(track.path)   // computed once per TrackPath, cached (WeakMap)
//   rl.project(x, y, z, hintIndex, out)    // allocation-free closest point: out {i, f, lat, dist2, dy, s}
//   rl.advance(i, f, meters, out)          // walk along the line: out {i, f}
//   arrays (Float32Array, length n): cx/cy/cz centerline, rx/rz right vector (horizontal, +X = car's LEFT so
//   right = (-tz, tx)), halfW, off (racing-line lateral offset, + = right), lim (max |offset| for a 1.0 m half-width
//   car incl. margin), lcurv (signed line curvature, + = right turn), sqrtR (sqrt of line radius), seg (learning segment)
//
// The line is a minimum-curvature "elastic band": each point relaxes towards the midpoint of its neighbours at several
// scales while clamped inside the road width -> natural late-apex-ish outside-inside-outside lines.
// Works with any TrackPath that exposes samples[i].position (+ optional width) — tangents/curvature are recomputed
// from the positions so we don't depend on WORLD's conventions. Elevation (y) is kept for projection.

const CACHE = new WeakMap();

/** Shared racing line for a TrackPath (computed lazily, cached per path object). */
export function getRacingLine(path) {
  if (!path) return null;
  let rl = CACHE.get(path);
  if (!rl) {
    const t0 = performance.now();
    rl = new RacingLine(path);
    CACHE.set(path, rl);
    rl.buildMs = performance.now() - t0;
  }
  return rl;
}

function wrap(i, n) { i %= n; return i < 0 ? i + n : i; }

export class RacingLine {
  constructor(path, { edgeMargin = 0.75 } = {}) {
    let S = path.samples;
    if (!S || S.length < 8) {
      // fallback: sample the path API directly
      S = [];
      const N = Math.max(64, Math.ceil((path.length || 1000) / 2));
      for (let i = 0; i < N; i++) { const s = path.sample(i / N); S.push({ position: s.position.clone(), width: s.width }); }
    }
    const n = this.n = S.length;
    this.path = path;
    const cx = this.cx = new Float32Array(n), cy = this.cy = new Float32Array(n), cz = this.cz = new Float32Array(n);
    const halfW = this.halfW = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = S[i].position;
      cx[i] = p.x; cy[i] = p.y; cz[i] = p.z;
      let w = S[i].width;
      if (!(w > 0)) w = typeof path.width === 'number' ? path.width : 12;
      halfW[i] = Math.max(1.5, w * 0.5);
    }
    // horizontal tangents (central difference) + right vectors
    const tx = this.tx = new Float32Array(n), tz = this.tz = new Float32Array(n);
    const rx = this.rx = new Float32Array(n), rz = this.rz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = wrap(i - 1, n), b = wrap(i + 1, n);
      let dx = cx[b] - cx[a], dz = cz[b] - cz[a];
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      tx[i] = dx; tz[i] = dz; rx[i] = -dz; rz[i] = dx;
    }
    // centerline arc length (3D)
    const sc = this.sc = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const b = wrap(i + 1, n);
      sc[i + 1] = sc[i] + Math.hypot(cx[b] - cx[i], cy[b] - cy[i], cz[b] - cz[i]);
    }
    this.length = sc[n];
    this.ds = this.length / n;

    // ---- racing line (elastic band, multi-scale) ----
    // lim = max |offset| for a reference car of half width 1.0 m; per-car margins are applied by AIDriver.
    const lim = this.lim = new Float32Array(n);
    for (let i = 0; i < n; i++) lim[i] = Math.max(0, halfW[i] - 1.0 - edgeMargin);
    const off = this.off = new Float32Array(n);
    const ds = this.ds;
    const scales = [60, 36, 22, 13, 8, 5, 3];
    for (const m of scales) {
      const st = Math.max(1, Math.round(m / ds));
      const iters = m > 20 ? 40 : 70;
      for (let it = 0; it < iters; it++) {
        for (let i = 0; i < n; i++) {
          const a = wrap(i - st, n), b = wrap(i + st, n);
          const mx = (cx[a] + off[a] * rx[a] + cx[b] + off[b] * rx[b]) * 0.5;
          const mz = (cz[a] + off[a] * rz[a] + cz[b] + off[b] * rz[b]) * 0.5;
          const t = (mx - cx[i]) * rx[i] + (mz - cz[i]) * rz[i];
          let o = off[i] + (t - off[i]) * 0.6;
          const L = lim[i];
          if (o > L) o = L; else if (o < -L) o = -L;
          off[i] = o;
        }
      }
    }
    // light smoothing so clamp transitions don't create kinks
    const tmp = new Float32Array(n);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < n; i++) tmp[i] = (off[wrap(i - 2, n)] + off[wrap(i - 1, n)] * 2 + off[i] * 3 + off[wrap(i + 1, n)] * 2 + off[wrap(i + 2, n)]) / 9;
      for (let i = 0; i < n; i++) { const L = lim[i]; off[i] = Math.max(-L, Math.min(L, tmp[i])); }
    }

    // line positions + arc length
    const lx = this.lx = new Float32Array(n), lz = this.lz = new Float32Array(n);
    for (let i = 0; i < n; i++) { lx[i] = cx[i] + off[i] * rx[i]; lz[i] = cz[i] + off[i] * rz[i]; }
    const dl = this.dl = new Float32Array(n); // length of line segment i -> i+1
    for (let i = 0; i < n; i++) {
      const b = wrap(i + 1, n);
      dl[i] = Math.max(1e-3, Math.hypot(lx[b] - lx[i], cy[b] - cy[i], lz[b] - lz[i]));
    }

    // signed curvature of the racing line (+ = right turn) and of the centerline
    this.lcurv = this._curvature(lx, lz, Math.max(1, Math.round(5 / ds)));
    this.ccurv = this._curvature(cx, cz, Math.max(1, Math.round(5 / ds)));
    const sqrtR = this.sqrtR = new Float32Array(n);
    for (let i = 0; i < n; i++) sqrtR[i] = 1 / Math.sqrt(Math.max(1.2e-4, Math.abs(this.lcurv[i])));

    // grade (dy/ds) and vertical curvature (negative = crest) for jump/crest awareness
    const grade = this.grade = new Float32Array(n), vcurv = this.vcurv = new Float32Array(n);
    const gs = Math.max(1, Math.round(4 / ds));
    for (let i = 0; i < n; i++) {
      const a = wrap(i - gs, n), b = wrap(i + gs, n);
      const h1 = Math.hypot(cx[i] - cx[a], cz[i] - cz[a]) || 1, h2 = Math.hypot(cx[b] - cx[i], cz[b] - cz[i]) || 1;
      const g1 = (cy[i] - cy[a]) / h1, g2 = (cy[b] - cy[i]) / h2;
      grade[i] = (g1 + g2) * 0.5;
      vcurv[i] = (g2 - g1) / ((h1 + h2) * 0.5);
    }

    // learning segments (~12 m) used by AIDriver to adapt per-corner speeds
    this.segLen = Math.max(1, Math.round(12 / ds));
    this.nSeg = Math.ceil(n / this.segLen);

    // arena helpers (center + mean radius of the loop)
    let mx = 0, mz = 0;
    for (let i = 0; i < n; i++) { mx += cx[i]; mz += cz[i]; }
    this.centerX = mx / n; this.centerZ = mz / n;
    let mr = 0;
    for (let i = 0; i < n; i++) mr += Math.hypot(cx[i] - this.centerX, cz[i] - this.centerZ);
    this.meanRadius = mr / n;
  }

  _curvature(px, pz, k) {
    const n = this.n, out = new Float32Array(n), raw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = wrap(i - k, n), b = wrap(i + k, n);
      let ax = px[i] - px[a], az = pz[i] - pz[a];
      let bx = px[b] - px[i], bz = pz[b] - pz[i];
      const la = Math.hypot(ax, az) || 1e-3, lb = Math.hypot(bx, bz) || 1e-3;
      ax /= la; az /= la; bx /= lb; bz /= lb;
      // turning angle (signed): cross of unit tangents; + = towards right vector (-tz, tx)
      // right(a) = (-az, ax); dT . right(a) = -(bx*az) + bz*ax
      const cross = bz * ax - bx * az;
      const dot = ax * bx + az * bz;
      const ang = Math.atan2(cross, dot);
      raw[i] = ang / ((la + lb) * 0.5);
    }
    for (let i = 0; i < n; i++) out[i] = (raw[wrap(i - 2, n)] + raw[wrap(i - 1, n)] * 2 + raw[i] * 3 + raw[wrap(i + 1, n)] * 2 + raw[wrap(i + 2, n)]) / 9;
    return out;
  }

  /**
   * Closest centerline point. hint = previous index (or -1). Writes {i, f, lat (+ = right), dist2, dy, s} into out.
   * Local window + hill-climb, full scan only when the hint is lost (respawn/teleport).
   */
  project(px, py, pz, hint, out) {
    const n = this.n, cx = this.cx, cy = this.cy, cz = this.cz;
    let best = -1, bestD = Infinity;
    if (hint >= 0 && hint < n) {
      for (let k = -12; k <= 20; k++) {
        const i = wrap(hint + k, n);
        const dx = cx[i] - px, dy = cy[i] - py, dz = cz[i] - pz;
        const d = dx * dx + dy * dy * 0.25 + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
      // hill-climb if the minimum sits at the window edge (fast car / low update rate)
      for (let guard = 0; guard < n; guard++) {
        const j = wrap(best + 1, n), h = wrap(best - 1, n);
        const dj = (cx[j] - px) ** 2 + (cy[j] - py) ** 2 * 0.25 + (cz[j] - pz) ** 2;
        const dh = (cx[h] - px) ** 2 + (cy[h] - py) ** 2 * 0.25 + (cz[h] - pz) ** 2;
        if (dj < bestD && dj <= dh) { bestD = dj; best = j; } else if (dh < bestD) { bestD = dh; best = h; } else break;
      }
      const hw = this.halfW[best] + 25;
      if (bestD > hw * hw) best = -1;
    }
    if (best < 0) {
      bestD = Infinity;
      for (let i = 0; i < n; i++) {
        const dx = cx[i] - px, dy = cy[i] - py, dz = cz[i] - pz;
        const d = dx * dx + dy * dy * 0.25 + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    // refine on segment best->best+1 (or best-1->best)
    let i = best, j = wrap(best + 1, n);
    let ex = cx[j] - cx[i], ez = cz[j] - cz[i];
    let f = ((px - cx[i]) * ex + (pz - cz[i]) * ez) / Math.max(1e-6, ex * ex + ez * ez);
    if (f < 0) {
      i = wrap(best - 1, n); j = best;
      ex = cx[j] - cx[i]; ez = cz[j] - cz[i];
      f = ((px - cx[i]) * ex + (pz - cz[i]) * ez) / Math.max(1e-6, ex * ex + ez * ez);
    }
    if (f < 0) f = 0; else if (f > 1) f = 1;
    const qx = cx[i] + ex * f, qz = cz[i] + ez * f, qy = cy[i] + (cy[j] - cy[i]) * f;
    const rxi = this.rx[i] + (this.rx[j] - this.rx[i]) * f, rzi = this.rz[i] + (this.rz[j] - this.rz[i]) * f;
    const rl = Math.hypot(rxi, rzi) || 1;
    out.i = i; out.f = f;
    out.lat = ((px - qx) * rxi + (pz - qz) * rzi) / rl;
    out.dist2 = bestD;
    out.dy = py - qy;
    out.s = this.sc[i] + (this.sc[i + 1] - this.sc[i]) * f;
    return out;
  }

  /** Walk `meters` forward along the racing line from (i, f). Writes {i, f} into out. */
  advance(i, f, meters, out) {
    const n = this.n, dl = this.dl;
    let rem = meters + f * dl[i];
    let guard = n;
    while (rem > dl[i] && guard-- > 0) { rem -= dl[i]; i = i + 1 >= n ? 0 : i + 1; }
    out.i = i; out.f = Math.min(1, rem / dl[i]);
    return out;
  }

  /** Interpolated value of a per-sample array at (i, f). */
  lerpAt(arr, i, f) { const j = i + 1 >= this.n ? 0 : i + 1; return arr[i] + (arr[j] - arr[i]) * f; }

  /** Signed distance from s0 to s1 along the lap, wrapped to [-L/2, L/2]. */
  deltaS(s0, s1) {
    const L = this.length; let d = s1 - s0;
    if (d > L * 0.5) d -= L; else if (d < -L * 0.5) d += L;
    return d;
  }
}
