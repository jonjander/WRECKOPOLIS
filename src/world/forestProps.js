// WORLD (FIX-FOREST): destructible prop types for the forest circuits. Spread into PROP_TYPES (props.js) — same table
// format (see the comment above PROP_TYPES): shape ['box', hx, hy, hz] | ['cyl', halfHeight, r] | ['ball', r], brk = break
// impulse (N·s, Infinity = only knocked around), pieces = debris boxes. Geometry is built once per type (instanced).
import { col, shade } from './geom.js';

const C = {
  wood: col(0xc89458), dkwood: col(0x8a5a30), bark: col(0x8a5a32), bark2: col(0x6e4426), ring: col(0xf0d098), white: col(0xf4f4f0),
  black: col(0x1c1c20), red: col(0xe0281e), yellow: col(0xffcc1a), orange: col(0xff7a1a), blue: col(0x2a62d8), green: col(0x2f9e44),
  pine: col(0x2f9a3e), pine2: col(0x45b84e), hay: col(0xe8c050), hay2: col(0xc89a38), steel: col(0xb8bec6), teal: col(0x18b0a8),
  cream: col(0xfff2c8), brown: col(0x7a4a24), moss: col(0x6aa84a),
};

/** Lying cylinder along local X (log, round bale on its side), resting on y = 0. */
function lyingCyl(b, len, r, seg, c, capC, x = 0, y = 0, z = 0) {
  const base = b.vertCount;
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    b.v(x - len / 2, y + r + sa * r, z + ca * r, 0, sa, ca, 0, i / seg, c);
    b.v(x + len / 2, y + r + sa * r, z + ca * r, 0, sa, ca, 1, i / seg, c);
  }
  for (let i = 0; i < seg; i++) { const a = base + i * 2; b.idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  for (const sx of [-1, 1]) {
    const cc = b.v(x + sx * len / 2, y + r, z, sx, 0, 0, 0.5, 0.5, capC);
    const s = b.vertCount;
    for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2; b.v(x + sx * len / 2, y + r + Math.sin(a) * r, z + Math.cos(a) * r, sx, 0, 0, 0, 0, capC); }
    for (let i = 0; i < seg; i++) { if (sx > 0) b.idx.push(cc, s + i + 1, s + i); else b.idx.push(cc, s + i, s + i + 1); }
  }
}

function gLog(b) { lyingCyl(b, 3.2, 0.29, 8, C.bark, C.ring); b.box(0.6, 0.52, 0.12, 0.5, 0.06, 0.1, 0.3, { color: C.bark2 }); b.box(-0.9, 0.5, -0.1, 0.4, 0.06, 0.12, -0.2, { color: C.bark2 }); }
function gWoodpile(b) {
  // firewood stack between two posts, small tin roof
  for (const x of [-0.85, 0.85]) b.box(x, 0.55, 0, 0.1, 1.1, 0.1, 0, { color: C.dkwood });
  let k = 0;
  for (let row = 0; row < 4; row++) for (let i = 0; i < 6; i++) {
    const x = -0.68 + i * 0.27 + (row % 2) * 0.12;
    if (x > 0.72) continue;
    lyingCyl(b, 0.9, 0.12, 6, (k++ % 3) ? C.bark : C.bark2, (k % 2) ? C.ring : shade(C.ring, 0.9), 0, row * 0.235, 0);
    // rotate this last log 90 deg about Y so it runs along z (rotation, not a mirror: keeps the winding)
    const n = 2 * 7 + 2 * (1 + 7);
    for (let v = b.vertCount - n; v < b.vertCount; v++) {
      const px = b.pos[v * 3], pz = b.pos[v * 3 + 2], nx = b.nrm[v * 3], nz = b.nrm[v * 3 + 2];
      b.pos[v * 3] = pz + x; b.pos[v * 3 + 2] = -px; b.nrm[v * 3] = nz; b.nrm[v * 3 + 2] = -nx;
    }
  }
  b.box(0, 1.14, 0, 1.9, 0.06, 1.1, 0, { color: col(0xc03a2a) });
}
function gPicnic(b) {
  b.box(0, 0.74, 0, 1.8, 0.07, 0.8, 0, { color: C.wood });
  for (const z of [-0.62, 0.62]) b.box(0, 0.44, z, 1.8, 0.06, 0.3, 0, { color: shade(C.wood, 0.92) });
  for (const x of [-0.7, 0.7]) { b.box(x, 0.37, 0.2, 0.08, 0.76, 0.08, 0.0, { color: C.dkwood }); b.box(x, 0.37, -0.2, 0.08, 0.76, 0.08, 0, { color: C.dkwood }); b.box(x, 0.3, 0, 0.08, 0.06, 1.5, 0, { color: C.dkwood }); }
  b.box(0.3, 0.8, 0.1, 0.36, 0.05, 0.36, 0.2, { color: col(0xe8483a) }); // red checked cloth corner
  b.box(-0.4, 0.84, -0.1, 0.12, 0.14, 0.12, 0, { color: C.white });
}
function gOuthouse(b) {
  b.box(0, 1.05, 0, 1.15, 2.1, 1.15, 0, { color: col(0xb07840) });
  for (let i = 0; i < 5; i++) b.box(-0.46 + i * 0.23, 1.05, 0.585, 0.02, 2.05, 0.02, 0, { color: C.dkwood });
  b.box(0, 2.22, 0, 1.4, 0.12, 1.4, 0, { color: col(0x3a8a4a) }); b.box(0, 2.36, 0, 1.0, 0.16, 1.0, 0, { color: col(0x2f7a3e) });
  b.box(0, 1.05, 0.6, 0.86, 1.9, 0.04, 0, { color: col(0xc8884a) });
  b.box(0, 1.65, 0.625, 0.2, 0.2, 0.01, Math.PI / 4, { color: C.black }); b.box(0.06, 1.68, 0.63, 0.17, 0.17, 0.01, Math.PI / 4, { color: col(0xc8884a) }); // crescent moon
  b.box(0.32, 1.0, 0.63, 0.06, 0.1, 0.04, 0, { color: C.steel });
}
function gTent(color, trim) {
  return (b) => {
    // A-frame ridge tent along local X: two sloped flaps + front/back gables (as boxes rotated about X via quads)
    const L = 2.0, W = 1.25, H = 1.2;
    const P = (x, y, z) => ({ x, y, z });
    const q = (a, bb, c, d, cc) => b.quad(P(...a), P(...bb), P(...c), P(...d), null, cc);
    q([-L / 2, 0, W], [L / 2, 0, W], [L / 2, H, 0], [-L / 2, H, 0], color);
    q([L / 2, 0, -W], [-L / 2, 0, -W], [-L / 2, H, 0], [L / 2, H, 0], shade(color, 0.86));
    // gables (triangles as degenerate quads)
    q([L / 2, 0, W], [L / 2, 0, -W], [L / 2, H, 0], [L / 2, H, 0], trim);
    q([-L / 2, 0, -W], [-L / 2, 0, W], [-L / 2, H, 0], [-L / 2, H, 0], shade(trim, 0.9));
    b.box(L / 2 + 0.005, 0.42, 0, 0.01, 0.8, 0.5, 0, { color: shade(trim, 0.5) }); // door
    b.box(0, H + 0.03, 0, L + 0.2, 0.05, 0.05, 0, { color: C.steel });
  };
}
function gTrailSign(b) {
  b.box(0, 0.9, 0, 0.12, 1.8, 0.12, 0, { color: C.dkwood });
  b.box(0, 1.75, 0.07, 0.62, 0.62, 0.04, Math.PI / 4, { color: C.yellow });
  b.box(0, 1.75, 0.09, 0.5, 0.5, 0.01, Math.PI / 4, { color: col(0x2a2a2a) }); b.box(0, 1.75, 0.1, 0.44, 0.44, 0.01, Math.PI / 4, { color: C.yellow });
  // hiker pictogram
  b.box(0, 1.84, 0.11, 0.07, 0.07, 0.01, 0, { color: C.black }); b.box(0, 1.73, 0.11, 0.06, 0.15, 0.01, 0, { color: C.black });
  b.box(-0.04, 1.6, 0.11, 0.04, 0.12, 0.01, 0.3, { color: C.black }); b.box(0.04, 1.6, 0.11, 0.04, 0.12, 0.01, -0.3, { color: C.black });
  b.box(0.08, 1.72, 0.11, 0.02, 0.24, 0.01, -0.2, { color: C.black });
  b.box(0, 1.25, 0.07, 0.5, 0.18, 0.03, 0, { color: col(0x3a7a3a) }); b.box(0, 1.25, 0.09, 0.4, 0.05, 0.01, 0, { color: C.white });
}
function gSapling(b) {
  b.cylinder(0, 0, 0, 0.06, 0.09, 0.7, 5, C.bark);
  b.cylinder(0, 0.45, 0, 0, 0.62, 0.9, 7, C.pine, { capBottom: true });
  b.cylinder(0, 0.95, 0, 0, 0.48, 0.8, 7, shade(C.pine2, 0.95), { capBottom: true });
  b.cylinder(0, 1.45, 0, 0, 0.32, 0.75, 7, C.pine2, { capBottom: true });
}
function gMarker(b) { // Scandinavian-style roadside reflector post
  b.box(0, 0.55, 0, 0.1, 1.1, 0.1, 0, { color: C.white });
  b.box(0, 0.95, 0.052, 0.1, 0.16, 0.01, 0, { color: C.black }); b.box(0, 0.95, 0.058, 0.05, 0.1, 0.01, 0, { color: col(0xffb020) });
  b.box(0, 0.95, -0.052, 0.1, 0.16, 0.01, 0, { color: C.black }); b.box(0, 0.95, -0.058, 0.05, 0.1, 0.01, 0, { color: col(0xff3020) });
}
function gCooler(b) {
  b.box(0, 0.2, 0, 0.66, 0.4, 0.42, 0, { color: col(0xe0281e) }); b.box(0, 0.42, 0, 0.7, 0.06, 0.46, 0, { color: C.white });
  b.box(0, 0.47, 0, 0.36, 0.04, 0.06, 0, { color: C.white }); b.box(0, 0.22, 0.212, 0.4, 0.1, 0.01, 0, { color: C.white });
}
function gCanoe(b) {
  // pointed hull along X: a box + two tapered ends
  b.box(0, 0.2, 0, 2.6, 0.36, 0.78, 0, { color: col(0xe8402a), top: col(0x8a3a20) });
  for (const s of [-1, 1]) {
    const P = (x, y, z) => ({ x, y, z });
    const x0 = s * 1.3, x1 = s * 2.25;
    b.quad(P(x0, 0.02, s * 0.39), P(x1, 0.38, 0), P(x1, 0.38, 0), P(x0, 0.38, s * 0.39), null, col(0xe8402a));
    b.quad(P(x0, 0.02, -s * 0.39), P(x0, 0.38, -s * 0.39), P(x1, 0.38, 0), P(x1, 0.38, 0), null, col(0xd8382a));
    b.quad(P(x0, 0.02, s * 0.39), P(x0, 0.02, -s * 0.39), P(x1, 0.38, 0), P(x1, 0.38, 0), null, col(0xa8301e));
  }
  b.box(0, 0.36, 0, 2.0, 0.04, 0.82, 0, { color: C.yellow });
  b.box(0.5, 0.3, 0, 0.12, 0.05, 0.7, 0, { color: C.wood }); b.box(-0.5, 0.3, 0, 0.12, 0.05, 0.7, 0, { color: C.wood });
}
function gRoundBale(b) {
  b.cylinder(0, 0, 0, 0.78, 0.78, 1.25, 12, C.hay, { capColor: col(0xf0d070) });
  for (const y of [0.3, 0.9]) b.cylinder(0, y, 0, 0.79, 0.79, 0.05, 12, C.hay2, { capTop: false });
  b.cylinder(0, 1.25, 0, 0.35, 0.35, 0.01, 10, C.hay2);
}
function gStump(b) { b.cylinder(0, 0, 0, 0.42, 0.55, 0.55, 9, C.bark, { capColor: C.ring }); b.cylinder(0, 0.55, 0, 0.2, 0.2, 0.01, 8, shade(C.ring, 0.85)); }
function gPumpkin(b) {
  for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; b.sphere(Math.cos(a) * 0.12, 0.24, Math.sin(a) * 0.12, 0.24, k % 2 ? col(0xff8a1a) : col(0xff7a10), 6, 4); }
  b.cylinder(0, 0.44, 0, 0.03, 0.05, 0.14, 5, col(0x4a8a2a));
}
function gFuelDrum(b) { // green forestry fuel drum (explosive): reads differently from the red city barrels but still screams "boom"
  b.cylinder(0, 0, 0, 0.3, 0.3, 0.9, 10, col(0x2aa84a), { capColor: col(0x1d7a35) });
  b.cylinder(0, 0.36, 0, 0.305, 0.305, 0.2, 10, col(0xffd21a), { capTop: false });
  b.box(0, 0.46, 0.302, 0.18, 0.14, 0.02, 0, { color: C.black }); b.box(0, 0.46, 0.31, 0.08, 0.08, 0.01, Math.PI / 4, { color: col(0xff3a1a) });
}

const wood = (n, s, cs, m) => ({ n, s, c: cs, m });
export const FOREST_PROP_TYPES = {
  log: { geo: gLog, shape: ['box', 1.6, 0.29, 0.29], mass: 140, brk: Infinity, mat: 'wood', score: 15, nitro: 0.01 },
  woodpile: { geo: gWoodpile, shape: ['box', 0.95, 0.6, 0.5], mass: 120, brk: 70, mat: 'wood', score: 30, nitro: 0.02, pieces: [wood(12, [0.9, 0.2, 0.2], [C.bark, C.bark2, C.ring], 3), wood(1, [1.9, 0.06, 1.1], [col(0xc03a2a)])] },
  picnic: { geo: gPicnic, shape: ['box', 0.9, 0.42, 0.78], mass: 70, brk: 80, mat: 'wood', score: 30, nitro: 0.02, pieces: [wood(5, [1.8, 0.07, 0.3], [C.wood]), wood(4, [0.08, 0.76, 0.08], [C.dkwood]), wood(1, [0.36, 0.05, 0.36], [col(0xe8483a)])] },
  outhouse: { geo: gOuthouse, shape: ['box', 0.6, 1.15, 0.6], mass: 90, brk: 110, mat: 'wood', score: 55, nitro: 0.03, pieces: [wood(6, [1.0, 1.0, 0.05], [col(0xb07840), col(0xc8884a)]), wood(1, [1.4, 0.12, 1.4], [col(0x3a8a4a)]), wood(6, [0.25, 0.01, 0.12], [C.white])] },
  tent: { geo: gTent(col(0xff7a1a), col(0xffd21a)), shape: ['box', 1.0, 0.6, 1.2], mass: 25, brk: 35, mat: 'plastic', score: 35, nitro: 0.02, pieces: [wood(5, [1.0, 0.6, 0.02], [col(0xff7a1a), col(0xffd21a)], 1), wood(2, [2.0, 0.05, 0.05], [C.steel])] },
  tent2: { geo: gTent(col(0x2a8aff), col(0x9adf2a)), shape: ['box', 1.0, 0.6, 1.2], mass: 25, brk: 35, mat: 'plastic', score: 35, nitro: 0.02, pieces: [wood(5, [1.0, 0.6, 0.02], [col(0x2a8aff), col(0x9adf2a)], 1), wood(2, [2.0, 0.05, 0.05], [C.steel])] },
  trailsign: { geo: gTrailSign, shape: ['box', 0.08, 1.0, 0.08], mass: 18, brk: 35, mat: 'wood', score: 20, nitro: 0.012, tall: true, pieces: [wood(3, [0.12, 0.6, 0.12], [C.dkwood]), wood(1, [0.6, 0.6, 0.04], [C.yellow]), wood(1, [0.5, 0.18, 0.03], [col(0x3a7a3a)])] },
  sapling: { geo: gSapling, shape: ['box', 0.12, 1.05, 0.12], mass: 30, brk: 45, mat: 'wood', score: 20, nitro: 0.015, tall: true, pieces: [wood(5, [0.6, 0.5, 0.6], [C.pine, C.pine2], 2), wood(1, [0.12, 0.7, 0.12], [C.bark])] },
  marker: { geo: gMarker, shape: ['box', 0.06, 0.56, 0.06], mass: 4, brk: 14, mat: 'plastic', score: 5, nitro: 0.004, pieces: [wood(2, [0.1, 0.55, 0.1], [C.white, C.black], 0.6)] },
  cooler: { geo: gCooler, shape: ['box', 0.35, 0.25, 0.23], mass: 9, brk: 22, mat: 'plastic', score: 20, nitro: 0.012, pieces: [wood(2, [0.66, 0.2, 0.05], [col(0xe0281e), C.white], 1), wood(8, [0.08, 0.14, 0.08], [C.red, C.blue, C.yellow, col(0x38d16a)], 0.3)] },
  canoe: { geo: gCanoe, shape: ['box', 2.0, 0.2, 0.4], mass: 35, brk: Infinity, mat: 'plastic', score: 15, nitro: 0.01 },
  roundbale: { geo: gRoundBale, shape: ['cyl', 0.63, 0.78], mass: 230, brk: 150, mat: 'wood', score: 30, nitro: 0.015, pieces: [wood(9, [0.5, 0.4, 0.4], [C.hay, C.hay2, col(0xf0d070)], 6)] },
  stump: { geo: gStump, shape: ['cyl', 0.28, 0.5], mass: 260, brk: Infinity, mat: 'wood', score: 10, nitro: 0.005 },
  pumpkin: { geo: gPumpkin, shape: ['ball', 0.3], mass: 8, brk: 12, mat: 'plastic', score: 25, nitro: 0.012, pieces: [wood(7, [0.22, 0.18, 0.2], [col(0xff8a1a), col(0xff7a10), col(0xffd890)], 0.6)] },
  fueldrum: { geo: gFuelDrum, shape: ['cyl', 0.45, 0.3], mass: 28, brk: 45, mat: 'metal', score: 60, nitro: 0.05, explosive: 'barrel', pieces: [wood(6, [0.4, 0.5, 0.05], [col(0x2aa84a), col(0x1d7a35), C.yellow]), wood(4, [0.62, 0.06, 0.62], [col(0x1d7a35), C.yellow], 3)] },
};
