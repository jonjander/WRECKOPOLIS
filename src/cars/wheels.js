// Wheel geometry (owned by CARS). Built in wheel-local space: axis = X, outer face at +x, centre at the origin.
// near(): treaded 28-segment tyre (raised letters / whitewalls via vertex colour), deep rim barrel with a lip flange,
//         per-style face (mag5, steelie, van, turbine, spoke8, dogdish, cross4, mesh), lug nuts, centre cap, brake disc,
//         and a caliper that does NOT spin (returned separately: it rides on the steer bone).
// far():  12-segment tyre + flat rim disc (~110 tris), slightly smaller so it hides inside the near wheel.
// Every function returns [{geo, mat, vc?, vcFn?, spin:boolean}] lists; template.js adds them to the builder.
import * as THREE from 'three';
import { MAT, latheX, discX, chamferBox, cyl, box } from './builder.js';

const RIMS = {
  mag5: { spokes: 5, spokeW: 0.34, hub: 0.3, metal: [1, 1, 1], mat: MAT.alloy },
  steelie: { dish: true, metal: [0.62, 0.64, 0.68], mat: MAT.steel, holes: 6 },
  van: { dish: true, metal: [0.16, 0.16, 0.17], mat: MAT.steel, holes: 6, hubcap: true },
  turbine: { spokes: 12, spokeW: 0.1, hub: 0.32, metal: [0.82, 0.84, 0.88], mat: MAT.alloy, twist: 0.35 },
  spoke8: { spokes: 8, spokeW: 0.16, hub: 0.3, metal: [1, 1, 1], mat: MAT.chrome },
  dogdish: { dish: true, metal: [0.92, 0.88, 0.78], mat: MAT.steel, holes: 0, dome: true },
  cross4: { spokes: 4, spokeW: 0.42, hub: 0.3, metal: [0.95, 0.95, 0.95], mat: MAT.gloss, redNut: true },
  mesh: { spokes: 16, spokeW: 0.07, hub: 0.26, metal: [1.0, 0.78, 0.32], mat: MAT.alloy, mesh: true },
};

function tireColorFn(r, w, rr, whitewall, letters) {
  return (x, y, z) => {
    const rad = Math.hypot(y, z);
    let k = 0.1;
    if (rad > r * 0.995) {
      // tread blocks: alternate shade by angle so the tread reads at speed
      const a = Math.atan2(z, y);
      k = (Math.floor((a / (Math.PI * 2)) * 28 + 100) % 2) ? 0.075 : 0.105;
    }
    if (whitewall && x > w * 0.44 && rad > r * 0.73 && rad < r * 0.885) k = 0.93;
    if (letters && x > w * 0.44 && rad > r * 0.79 && rad < r * 0.9) { const a = Math.atan2(z, y); if (Math.sin(a * 9) > 0.55 && Math.sin(a * 61) > -0.3) k = 0.82; }
    return [k, k, k * 1.02];
  };
}

export function nearWheel(r, w, rimKind, whitewall, letters) {
  const R = RIMS[rimKind] || RIMS.mag5;
  const rr = r * 0.64;
  const out = [];
  const SEG = 24;
  // ---- tyre: 13-point profile, staggered tread (alternate tread rings sink 1.2 % on alternate segments)
  const prof = [
    [rr * 0.98, -w * 0.47], [r * 0.8, -w * 0.52], [r * 0.965, -w * 0.45], [r, -w * 0.3], [r, -w * 0.1],
    [r, w * 0.1], [r, w * 0.3], [r * 0.965, w * 0.45], [r * 0.88, w * 0.52], [r * 0.76, w * 0.515], [rr * 1.0, w * 0.465],
  ];
  const tire = latheX(prof, SEG);
  {
    const p = tire.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), rad = Math.hypot(y, z);
      if (rad > r * 0.999) {
        const a = Math.atan2(z, y), seg = Math.round((a / (Math.PI * 2)) * SEG + SEG * 4);
        const stagger = x > 0 ? 1 : 0;
        if ((seg + stagger) % 2 === 0 && Math.abs(x) < w * 0.3) { const k = 0.986; p.setY(i, y * k); p.setZ(i, z * k); }
      }
    }
    tire.computeVertexNormals();
  }
  out.push({ geo: tire, mat: MAT.rubber, vcFn: tireColorFn(r, w, rr, whitewall, letters), spin: true });
  // ---- rim barrel + lip flange
  const lip = latheX([[rr * 0.9, -w * 0.42], [rr, -w * 0.4], [rr, w * 0.34], [rr * 1.055, w * 0.43], [rr * 1.03, w * 0.475], [rr * 0.95, w * 0.455], [rr * 0.9, w * 0.38]], 20);
  out.push({ geo: lip, mat: R.mat, vc: R.metal, spin: true });
  out.push({ geo: discX(rr * 0.9, 16, -w * 0.05), mat: MAT.dark, vc: [0.05, 0.05, 0.055], spin: true });
  // ---- brake disc (spins) + hub carrier
  const disc = cyl(rr * 0.74, rr * 0.74, w * 0.06, 14, { r: [0, 0, Math.PI / 2], t: [w * 0.02, 0, 0], open: true });
  out.push({ geo: disc, mat: MAT.steel, vc: [0.52, 0.5, 0.48], spin: true });
  // ---- face
  const face = [];
  if (R.dish) {
    const dg = latheX([[0.001, w * 0.4], [rr * 0.32, w * 0.385], [rr * 0.46, w * 0.3], [rr * 0.84, w * 0.32], [rr * 0.93, w * 0.42]], 20);
    face.push({ geo: dg, mat: R.mat, vc: R.metal });
    for (let i = 0; i < (R.holes || 0); i++) {
      const a = (i / R.holes) * Math.PI * 2;
      face.push({ geo: box(0.012, rr * 0.18, rr * 0.13, w * 0.315, Math.cos(a) * rr * 0.65, Math.sin(a) * rr * 0.65, [a, 0, 0]), mat: MAT.dark, vc: [0.04, 0.04, 0.045] });
    }
    if (R.dome) {
      const cap = new THREE.SphereGeometry(rr * 0.56, 14, 3, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(1, 0.32, 1); cap.rotateZ(-Math.PI / 2); cap.translate(w * 0.37, 0, 0);
      face.push({ geo: cap, mat: MAT.chrome, vc: [1, 1, 1] });
      const ring = new THREE.TorusGeometry(rr * 0.56, rr * 0.035, 3, 14); ring.rotateY(Math.PI / 2); ring.translate(w * 0.37, 0, 0);
      face.push({ geo: ring, mat: MAT.chrome, vc: [0.9, 0.9, 0.9] });
    } else {
      const cap = new THREE.SphereGeometry(rr * 0.27, 10, 2, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(1, 0.42, 1); cap.rotateZ(-Math.PI / 2); cap.translate(w * 0.39, 0, 0);
      face.push({ geo: cap, mat: R.hubcap ? MAT.chrome : R.mat, vc: R.hubcap ? [0.95, 0.95, 0.95] : R.metal });
      for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2 + 0.3; face.push({ geo: cyl(rr * 0.055, rr * 0.055, w * 0.08, 6, { r: [0, 0, Math.PI / 2], t: [w * 0.38, Math.cos(a) * rr * 0.4, Math.sin(a) * rr * 0.4] }), mat: MAT.chrome, vc: [0.85, 0.85, 0.85] }); }
    }
  } else {
    const len = rr * 0.93 - rr * R.hub;
    for (let i = 0; i < R.spokes; i++) {
      const a = (i / R.spokes) * Math.PI * 2;
      let g;
      if (R.mesh) {
        g = new THREE.BoxGeometry(w * 0.07, len * 1.05, rr * R.spokeW);
        g.translate(0, rr * R.hub + len / 2, 0);
        g.rotateY(i % 2 ? 0.55 : -0.55);
      } else {
        // x = thickness (axle direction, bevelled faces), y = radial length, z = tangential width
        g = new THREE.BoxGeometry(w * 0.13, len, rr * R.spokeW);
        // taper: spokes narrower at the rim, slightly concave face
        const p = g.attributes.position;
        for (let k = 0; k < p.count; k++) { const y = p.getY(k), t = (y + len / 2) / len; p.setZ(k, p.getZ(k) * (1 - 0.35 * t)); p.setX(k, p.getX(k) - t * w * 0.05); }
        g.computeVertexNormals();
        g.translate(0, rr * R.hub + len / 2, 0);
        if (R.twist) g.rotateY(R.twist);
      }
      g.rotateX(a);
      g.translate(w * 0.3, 0, 0);
      face.push({ geo: g, mat: R.mat, vc: R.metal });
    }
    const hub = cyl(rr * R.hub, rr * R.hub * 1.12, w * 0.15, 12, { r: [0, 0, -Math.PI / 2], t: [w * 0.33, 0, 0] });
    face.push({ geo: hub, mat: R.mat, vc: R.metal });
    const nNuts = R.spokes === 4 ? 4 : 5;
    for (let i = 0; i < nNuts; i++) { const a = (i / nNuts) * Math.PI * 2 + Math.PI / nNuts; face.push({ geo: cyl(rr * 0.05, rr * 0.05, w * 0.06, 6, { r: [0, 0, Math.PI / 2], t: [w * 0.415, Math.cos(a) * rr * R.hub * 0.62, Math.sin(a) * rr * R.hub * 0.62] }), mat: MAT.chrome, vc: [0.88, 0.88, 0.9] }); }
    const cap = cyl(rr * 0.11, rr * 0.13, w * 0.07, 8, { r: [0, 0, Math.PI / 2], t: [w * 0.43, 0, 0] });
    face.push({ geo: cap, mat: R.redNut ? MAT.gloss : MAT.chrome, vc: R.redNut ? [0.85, 0.08, 0.06] : [0.95, 0.95, 0.95] });
  }
  for (const f of face) { f.spin = true; out.push(f); }
  // ---- caliper (steer bone: does not spin) — top-rear of the disc, inside the barrel
  const cal = new THREE.BoxGeometry(w * 0.16, rr * 0.2, rr * 0.42);
  cal.rotateX(-0.75);
  cal.translate(w * 0.1, Math.cos(-0.75) * rr * 0.62, Math.sin(-0.75) * rr * 0.62);
  out.push({ geo: cal, mat: MAT.gloss, vc: [0.78, 0.07, 0.05], spin: false });
  return out;
}

export function farWheel(r, w, rimKind) {
  const R = RIMS[rimKind] || RIMS.mag5;
  const rr = r * 0.64, k = 0.985;
  const tire = latheX([[rr * k, -w * 0.46], [r * 0.95 * k, -w * 0.5], [r * k, -w * 0.3], [r * k, w * 0.3], [r * 0.95 * k, w * 0.5], [rr * k, w * 0.46]], 12);
  const out = [{ geo: tire, mat: MAT.rubber, vc: [0.095, 0.095, 0.1], spin: true }];
  out.push({ geo: discX(rr * k, 12, w * 0.4), mat: R.mat, vc: R.metal.map((c) => c * 0.8), spin: true });
  out.push({ geo: discX(rr * 0.3, 8, w * 0.405), mat: MAT.chrome, vc: [0.9, 0.9, 0.9], spin: true });
  return out;
}
