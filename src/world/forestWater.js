// WORLD (FIX-FOREST): natural water for circuits — lakes (ellipses) and rivers/creeks (smoothed polylines) as a signed
// distance field. Pure math (no THREE), deterministic, cheap enough to be called per terrain vertex / prop footprint.
//
//   const wf = makeWaterField({level, lakes:[{x, z, rx, rz, rot?}], rivers:[{pts:[[x,z],...], width}]})
//   wf.sdf(x, z)    metres INSIDE the water (> 0 = water, < 0 = land, distance to the shore)
//   wf.mask(x, z)   sdf > 0
//   wf.level        water surface height
//
// layout.water with `lakes` / `rivers` (instead of the harbor half-plane {nx, nz, c}) selects this field in Track.js.

function catmull(pts, perSeg = 8) {
  // open Catmull-Rom through the control points (centripetal-ish uniform; rivers are gentle)
  const out = [];
  const n = pts.length;
  if (n < 3) return pts.map((p) => [p[0], p[1]]);
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    for (let k = 0; k < perSeg; k++) {
      const t = k / perSeg, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push([pts[n - 1][0], pts[n - 1][1]]);
  return out;
}

export function makeWaterField(W) {
  const level = W.level ?? -1.6;
  const lakes = (W.lakes || []).map((l) => ({ x: l.x, z: l.z, rx: l.rx, rz: l.rz, c: Math.cos(l.rot || 0), s: Math.sin(l.rot || 0), r: Math.min(l.rx, l.rz) }));
  const rivers = (W.rivers || []).map((r) => {
    const pts = catmull(r.pts, 10);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    return { pts, hw: (r.width || 14) / 2, x0, x1, z0, z1 };
  });
  const sdf = (x, z) => {
    let best = -1e9;
    for (const l of lakes) {
      const dx = x - l.x, dz = z - l.z;
      const lx = dx * l.c + dz * l.s, lz = -dx * l.s + dz * l.c;
      const q = Math.hypot(lx / l.rx, lz / l.rz);
      const d = (1 - q) * l.r;
      if (d > best) best = d;
    }
    for (const r of rivers) {
      const m = r.hw + 60;
      if (x < r.x0 - m || x > r.x1 + m || z < r.z0 - m || z > r.z1 + m) { best = Math.max(best, -m); continue; }
      let bd = Infinity;
      const P = r.pts;
      for (let i = 0; i < P.length - 1; i++) {
        const ax = P[i][0], az = P[i][1], bx = P[i + 1][0], bz = P[i + 1][1];
        const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez || 1;
        let t = ((x - ax) * ex + (z - az) * ez) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + ex * t - x, qz = az + ez * t - z, d2 = qx * qx + qz * qz;
        if (d2 < bd) bd = d2;
      }
      const d = r.hw - Math.sqrt(bd);
      if (d > best) best = d;
    }
    return best;
  };
  /** XZ bounding box of all water bodies grown by `pad` metres. */
  const bounds = (pad = 0) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const l of lakes) { const r = Math.max(l.rx, l.rz); x0 = Math.min(x0, l.x - r); x1 = Math.max(x1, l.x + r); z0 = Math.min(z0, l.z - r); z1 = Math.max(z1, l.z + r); }
    for (const r of rivers) { x0 = Math.min(x0, r.x0 - r.hw); x1 = Math.max(x1, r.x1 + r.hw); z0 = Math.min(z0, r.z0 - r.hw); z1 = Math.max(z1, r.z1 + r.hw); }
    return { x0: x0 - pad, x1: x1 + pad, z0: z0 - pad, z1: z1 + pad };
  };
  return { level, sdf, mask: (x, z) => sdf(x, z) > 0, lakes, rivers, bounds };
}
