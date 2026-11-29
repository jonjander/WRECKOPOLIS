// WORLD (FIX-DERBY2): "Crossover Speedway" — a figure-8 derby track. Two banked lobes joined by two straights that cross in
// the middle at 90°: the crossover is where cars T-bone each other. Concrete outer walls with sponsor bands, red/white
// inner walls around the two infield islands, grandstands watching the crossover and both lobe ends.
//
// Geometry (analytic, shared by the floor mesh, walls, prop heights and the AI nav):
//   lobe centres (0, ±D), centreline radius R = D·sin45° (the straights through the origin are tangent to both lobes),
//   track half-width HW, lobes banked up to BANK_H at the outer edge (fading out toward the tangent points).
//   Centreline ≈ 4 × 35.4 m straights + 2 × 270° arcs of R ≈ 475 m.
// track.derbyNav (AI): corridor (edge distance = HW - distance to the centreline), follow = drive around the 8.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { TrackPath } from './Track.js';
import { MeshBuilder, col } from './geom.js';
import { addBillboard, addStaticTree } from './buildings.js';
import { atlasCount } from './textures.js';
import { spawnSafety, ownMesh, paintMaterial, addStand, setSpawns, chainLinkMaterial, parkedCars } from './arenaKit.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FWD = new THREE.Vector3(0, 0, 1);
const TAU = Math.PI * 2, S45 = Math.SQRT1_2;
const D = 50, R = D * S45, HW = 9, BANK_H = 2.8;
const TP = D / 2;                                // tangent points at (±TP, ±TP)
const NOTCH = HW / S45;                          // where the corridor edges meet at the crossover: (±NOTCH, 0) and (0, ±NOTCH)
const CAP = 19;                                  // the wall corners there are cut back to flat caps at this distance
const OUTER_WALL_H = 1.7, INNER_WALL_H = 1.1;
const BANK_FADE = 50 * Math.PI / 180;

const wrap0 = (a) => { a %= TAU; return a < 0 ? a + TAU : a; };
const smooth01 = (x) => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };
/** Arc parameter of angle th on a lobe: 0..270° from the first tangent point, -1 in the gap toward the crossover.
 *  Top lobe arc: -45° counter-clockwise to 225°; bottom lobe mirrored. */
function lobeU(th, top) { const a = top ? wrap0(th + Math.PI / 4) : wrap0(-th + Math.PI / 4); return a <= Math.PI * 1.5 ? a : -1; }

/** Nearest centreline point of (x, z): {d, px, pz, lobe (1 top / -1 bottom / 0 straight), lat (+ = outside of the lobe)} */
const _q = { d: 0, px: 0, pz: 0, lobe: 0, lat: 0 };
function query(x, z) {
  _q.d = Infinity; _q.lobe = 0; _q.lat = 0;
  for (const sg of [1, -1]) { // straights (-TP, -sg TP) -> (TP, sg TP) through the origin
    const dx = 2 * TP, dz = 2 * TP * sg, L2 = dx * dx + dz * dz;
    let t = ((x + TP) * dx + (z + TP * sg) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = -TP + dx * t, pz = -TP * sg + dz * t, d = Math.hypot(x - px, z - pz);
    if (d < _q.d) { _q.d = d; _q.px = px; _q.pz = pz; }
  }
  for (const top of [true, false]) {
    const cz = top ? D : -D, dx = x, dz = z - cz, r = Math.hypot(dx, dz) || 1e-6;
    if (lobeU(Math.atan2(dz, dx), top) < 0) continue;
    const d = Math.abs(r - R);
    if (d < _q.d) { _q.d = d; _q.px = dx / r * R; _q.pz = cz + dz / r * R; _q.lobe = top ? 1 : -1; _q.lat = r - R; }
  }
  return _q;
}

/** Floor height: banked lobes rise toward the outer wall (flat infield, flat crossover). */
export function fig8Height(x, z) {
  let h = 0;
  for (const top of [true, false]) {
    const cz = top ? D : -D, dz = z - cz, r = Math.hypot(x, dz);
    if (r < R - HW) continue;
    const u = lobeU(Math.atan2(dz, x), top);
    if (u < 0) continue;
    const bf = smooth01(u / BANK_FADE) * smooth01((Math.PI * 1.5 - u) / BANK_FADE);
    h = Math.max(h, bf * BANK_H * Math.pow(Math.min(1, (r - (R - HW)) / (2 * HW)), 1.3));
  }
  return h;
}

/** Centreline points of the 8 in driving order, ~step m apart. */
function centreline(step = 3) {
  const pts = [];
  const line = (ax, az, bx, bz) => { const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / step)); for (let i = 0; i < n; i++) pts.push([ax + (bx - ax) * i / n, az + (bz - az) * i / n]); };
  const arc = (cz, a0, a1) => { const n = Math.max(2, Math.round(Math.abs(a1 - a0) * R / step)); for (let i = 0; i < n; i++) { const a = a0 + (a1 - a0) * i / n; pts.push([Math.cos(a) * R, cz + Math.sin(a) * R]); } };
  line(0, 0, TP, TP);                       // origin -> top-right tangent point
  arc(D, -Math.PI / 4, Math.PI * 1.25);     // top lobe (counter-clockwise seen from above)
  line(-TP, TP, TP, -TP);                   // top-left -> through the crossover -> bottom-right
  arc(-D, Math.PI / 4, -Math.PI * 1.25);    // bottom lobe (clockwise)
  line(-TP, -TP, 0, 0);                     // bottom-left -> origin
  return pts;
}
const arcPts = (cz, r, a0, a1, step = 4) => { const n = Math.max(2, Math.round(Math.abs(a1 - a0) * r / step)); const out = []; for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; out.push([Math.cos(a) * r, cz + Math.sin(a) * r]); } return out; };
/** Up-facing quad from 4 points in any winding. */
function upQuad(b, q, c) {
  const ny = (q[2].z - q[0].z) * (q[3].x - q[1].x) - (q[2].x - q[0].x) * (q[3].z - q[1].z);
  if (ny > 0) b.quad(q[0], q[1], q[2], q[3], null, c); else b.quad(q[3], q[2], q[1], q[0], null, c);
}

export async function buildFigure8(track, rng) {
  const sets = track.sets, ctx = track.ctx;
  track.width = HW * 2; track.hw = HW; track.sw = 0;
  const fl = sets.get('flat'), met = sets.get('metal');
  // ---------------------------------------------------------------- ground + floor (one grid surface: no overlap at the X)
  const G = 420;
  sets.get('terrain').quad(V(-G, -0.06, G), V(G, -0.06, G), V(G, -0.06, -G), V(-G, -0.06, -G), [0, 0, G / 3, G / 3], col(0x7cc456), V(0, 1, 0));
  const gc = RAPIER.ColliderDesc.cuboid(G, 0.5, G).setTranslation(0, -0.56, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static);
  ctx.physics.register(ctx.physics.world.createCollider(gc, track.staticBody), { kind: 'static', material: 'concrete', surface: 'grass' });
  const CELL = 2, XM = 48, ZM = 98;
  const nx = Math.round(2 * XM / CELL), nz = Math.round(2 * ZM / CELL);
  const vid = new Int32Array((nx + 1) * (nz + 1)).fill(-1);
  const floor = sets.get('roadPlain'), phys = new MeshBuilder();
  const tint = col(0xfff6ea, 1.45);
  const base0 = floor.vertCount;
  const vIndex = (i, j) => {
    const k = j * (nx + 1) + i;
    if (vid[k] >= 0) return vid[k];
    const x = -XM + i * CELL, z = -ZM + j * CELL;
    // (vertices behind the walls drop below the ground, so no banked floor ledge pokes out behind the outer wall)
    const y = query(x, z).d > HW + 0.9 && (Math.abs(x) > CAP + 1 || Math.abs(z) > CAP + 1) ? -0.4 : fig8Height(x, z);
    const hx = fig8Height(x + 0.5, z) - fig8Height(x - 0.5, z), hz = fig8Height(x, z + 0.5) - fig8Height(x, z - 0.5), l = Math.hypot(hx, 1, hz);
    vid[k] = floor.v(x, y, z, -hx / l, 1 / l, -hz / l, x / 8, z / 8, tint);
    phys.pos.push(x, y, z);
    return vid[k];
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const cx = -XM + (i + 0.5) * CELL, cz = -ZM + (j + 0.5) * CELL;
    if (query(cx, cz).d > HW + 2.6 && (Math.abs(cx) > CAP + 2 || Math.abs(cz) > CAP + 2)) continue;
    const a = vIndex(i, j + 1), b = vIndex(i + 1, j + 1), c = vIndex(i + 1, j), e = vIndex(i, j);
    floor.idx.push(a, b, c, a, c, e);
    phys.idx.push(a - base0, b - base0, c - base0, a - base0, c - base0, e - base0);
  }
  track._trimesh(phys, 'asphalt', 'concrete', 1.0);

  // ---------------------------------------------------------------- walls
  const sp = sets.get('sponsors'), link = new MeshBuilder();
  let spU = 0;
  /** wall along a polyline; the track is on the right-hand side of the walking direction */
  const wall = (pts, h, inner) => {
    for (let k = 0; k < pts.length - 1; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[k + 1];
      const len = Math.hypot(bx - ax, bz - az); if (len < 0.05) continue;
      const ya = fig8Height(ax, az), yb = fig8Height(bx, bz);
      const nxr = -(bz - az) / len, nzr = (bx - ax) / len; // right-hand normal = track side
      const A = V(ax, ya - 0.3, az), B = V(bx, yb - 0.3, bz), B2 = V(bx, yb + h, bz), A2 = V(ax, ya + h, az);
      if (inner) fl.quad(A, B, B2, A2, null, (k % 2) ? col(0xffffff) : col(0xe8262a));
      else { sp.quad(A, B, B2, A2, [spU, 0, spU + len / 16, 1], [1, 1, 1]); spU += len / 16; }
      const t = 0.5, oa = V(ax - nxr * t, 0, az - nzr * t), ob = V(bx - nxr * t, 0, bz - nzr * t);
      fl.quad(A2, B2, V(ob.x, yb + h, ob.z), V(oa.x, ya + h, oa.z), null, col(0xe8e4dc));
      fl.quad(V(ob.x, -0.3, ob.z), V(oa.x, -0.3, oa.z), V(oa.x, ya + h, oa.z), V(ob.x, yb + h, ob.z), null, col(0xd0ccc4));
      const yl = Math.min(ya, yb), yh = Math.max(ya, yb);
      track._staticBox((ax + bx) / 2 - nxr * 0.35, (yl - 1 + yh + h) / 2, (az + bz) / 2 - nzr * 0.35, 0.4, (yh + h - yl + 1) / 2, len / 2 + 0.25, Math.atan2(bx - ax, bz - az), 'concrete');
      if (!inner && (ya > 0.8 || yb > 0.8)) { // catch fence on the banking
        if (k % 2 === 0) met.box(ax - nxr * 0.25, ya + h + 1.2, az - nzr * 0.25, 0.09, 2.4, 0.09, 0, { color: col(0xb8bec6) });
        const fa = V(ax - nxr * 0.25, ya + h, az - nzr * 0.25), fb = V(bx - nxr * 0.25, yb + h, bz - nzr * 0.25);
        link.quad(fa, fb, V(fb.x, fb.y + 2.4, fb.z), V(fa.x, fa.y + 2.4, fa.z), [0, 0, len / 0.9, 2.4 / 0.9], [1, 1, 1]);
      }
    }
  };
  /** orient a closed polyline so the track is on its right */
  const orient = (pts) => {
    const k = Math.floor(pts.length / 3), [ax, az] = pts[k], [bx, bz] = pts[k + 1], L = Math.hypot(bx - ax, bz - az) || 1;
    const rx = -(bz - az) / L * 3, rz = (bx - ax) / L * 3;
    const dR = query(ax + rx, az + rz).d, dL = query(ax - rx, az - rz).d;
    return dR > dL ? pts.slice().reverse() : pts;
  };
  // the four wall corners that point into the crossover are cut back to flat caps CAP m from the centre (sharp V tips
  // there were where most of the hard wall hits happened)
  const o = HW + 0.3, RO = R + o, RI = R - o, on = o / S45, cw = CAP - on;
  wall(orient([[CAP, cw], [CAP, -cw], ...arcPts(-D, RO, Math.PI / 4, -Math.PI * 1.25), [-CAP, -cw], [-CAP, cw], ...arcPts(D, RO, Math.PI * 1.25, -Math.PI / 4), [CAP, cw]]), OUTER_WALL_H, false);
  for (const top of [true, false]) {
    const cz = top ? D : -D, s = top ? 1 : -1;
    const arc = arcPts(cz, RI, top ? -Math.PI / 4 : Math.PI / 4, top ? Math.PI * 1.25 : -Math.PI * 1.25);
    wall(orient([[cw, s * CAP], ...arc, [-cw, s * CAP], [cw, s * CAP]]), INNER_WALL_H, true);
  }

  ownMesh(track, link, chainLinkMaterial(track), { name: 'arena_catchfence' });

  // ---------------------------------------------------------------- paint: edge lines, rumble curbs, crossover box, start line
  const paint = new MeshBuilder();
  const W = col(0xf4f4ee), Y = col(0xffd21a), RED = col(0xe8262a), INK = col(0x16163a);
  const cl = centreline(2), n = cl.length;
  const P = (x, z, dy = 0.02) => V(x, fig8Height(x, z) + dy, z);
  const stripe = (k, off0, off1, c) => {
    const [ax, az] = cl[k], [bx, bz] = cl[(k + 1) % n];
    const L = Math.hypot(bx - ax, bz - az) || 1, rx = -(bz - az) / L, rz = (bx - ax) / L;
    upQuad(paint, [P(ax + rx * off0, az + rz * off0), P(bx + rx * off0, bz + rz * off0), P(bx + rx * off1, bz + rz * off1), P(ax + rx * off1, az + rz * off1)], c);
  };
  for (let k = 0; k < n; k++) {
    const [x, z] = cl[k];
    if (Math.hypot(x, z) < HW * 1.9) continue; // no edge lines through the crossover
    stripe(k, -HW + 0.5, -HW + 0.75, W); stripe(k, HW - 0.75, HW - 0.5, W);
    const q = query(x, z);
    const u = q.lobe ? lobeU(Math.atan2(z - q.lobe * D, x), q.lobe > 0) : -1;
    if (u > BANK_FADE * 0.6 && u < Math.PI * 1.5 - BANK_FADE * 0.6) {
      stripe(k, -HW + 0.9, -HW + 1.9, (k >> 1) % 2 ? RED : W); // rumble curbs on the banked part of the lobes
      stripe(k, HW - 1.9, HW - 0.9, (k >> 1) % 2 ? RED : W);
    }
  }
  const box = (x0, z0, x1, z1, c) => paint.quad(V(x0, 0.021, z1), V(x1, 0.021, z1), V(x1, 0.021, z0), V(x0, 0.021, z0), null, c, V(0, 1, 0));
  for (let k = -3; k <= 3; k++) { box(-8, k * 2.6 - 0.15, 8, k * 2.6 + 0.15, Y); box(k * 2.6 - 0.15, -8, k * 2.6 + 0.15, 8, Y); }
  const SL = { x: TP * 0.62, z: TP * 0.62 }; // start / finish line on the top-right arm
  for (let i = -6; i < 6; i++) for (let j = 0; j < 2; j++) {
    const a = i * 1.5, b = a + 1.5, c0 = j * 1.5 - 1.5, c1 = c0 + 1.5;
    const Q = (lat, lon) => V(SL.x - S45 * lat + S45 * lon, 0.022, SL.z + S45 * lat + S45 * lon);
    upQuad(paint, [Q(a, c0), Q(b, c0), Q(b, c1), Q(a, c1)], (i + j) % 2 ? INK : W);
  }
  ownMesh(track, paint, paintMaterial(track), { name: 'arena_paint' });

  // ---------------------------------------------------------------- infield islands: grass, sponsor tower, flags, trees
  const grass = sets.get('terrain');
  for (const top of [true, false]) {
    const cz = top ? D : -D, r = RI - 1.2;
    for (let i = 0; i < 40; i++) {
      const a0 = i / 40 * TAU, a1 = (i + 1) / 40 * TAU;
      grass.quad(V(0, 0.05, cz), V(0, 0.05, cz), V(Math.cos(a1) * r, 0.05, cz + Math.sin(a1) * r), V(Math.cos(a0) * r, 0.05, cz + Math.sin(a0) * r), [0, 0, 4, 4], col(0x66c048), V(0, 1, 0));
    }
    met.box(-4, 9, cz, 0.6, 18, 0.6, 0, { color: col(0xb8bec6) }); met.box(4, 9, cz, 0.6, 18, 0.6, 0, { color: col(0xb8bec6) });
    addBillboard(track, V(0, 9, cz + 0.4), 0, (top ? 2 : 5) % atlasCount('billboards'), 12, 0.2);
    addBillboard(track, V(0, 9, cz - 0.4), Math.PI, (top ? 3 : 7) % atlasCount('billboards'), 12, 0.2);
    for (let k = 0; k < 6; k++) { const a = k / 6 * TAU + 0.3; addStaticTree(track, Math.cos(a) * 15, 0, cz + Math.sin(a) * 15, rng, 'round'); }
    for (let k = 0; k < 8; k++) {
      const a = k / 8 * TAU, x = Math.cos(a) * 9, z = cz + Math.sin(a) * 9;
      met.box(x, 3.5, z, 0.1, 7, 0.1, 0, { color: col(0xe0e0e0) });
      fl.box(x + 0.7, 6.4, z, 1.4, 0.9, 0.05, 0, { color: col([0xff2a2a, 0xffd21a, 0x2a8aff, 0x2ad06a][k % 4]) });
    }
  }

  // ---------------------------------------------------------------- grandstands (crossover sides + lobe ends), lights, boards
  const stand = (ax, az, bx, bz, outX, outZ, tiers, y0 = 0.2) => addStand(track, ax, az, bx, bz, y0, tiers, outX, outZ, { color: 0x3a6ad8 });
  stand(36, -14, 36, 14, 1, 0, 9);    // right: watching the crossover
  stand(-36, 14, -36, -14, -1, 0, 9); // left
  for (const s of [1, -1]) {
    const z = s * (D + RO + 3.5);
    stand(-26 * s, z, 26 * s, z, 0, s, 8, 2.2);
    stand(30 * s, z - s * 6, 44 * s, z - s * 26, s * 0.8, s * 0.6, 6, 1.6);
    stand(-44 * s, z - s * 26, -30 * s, z - s * 6, -s * 0.8, s * 0.6, 6, 1.6);
  }
  for (const [x, z] of [[54, 52], [-54, 52], [54, -52], [-54, -52]]) {
    met.box(x, 15, z, 1.0, 30, 1.0, 0, { color: col(0xb8bec6) });
    const a = Math.atan2(z, x);
    met.box(x, 30.5, z, 6, 3, 1, -a + Math.PI / 2, { color: col(0x50565e) });
    sets.get('neon').box(x - Math.cos(a) * 0.55, 30.5, z - Math.sin(a) * 0.55, 5.6, 2.6, 0.1, -a + Math.PI / 2, { color: col(0xfffbe8) });
  }
  const nb = atlasCount('billboards');
  addBillboard(track, V(96, 0, 0), -Math.PI / 2, 1 % nb, 18, 10);
  addBillboard(track, V(-96, 0, 0), Math.PI / 2, 6 % nb, 18, 10);
  for (let k = 0; k < 34; k++) { const a = rng.next() * TAU, r = rng.range(125, 190); addStaticTree(track, Math.cos(a) * r * 0.7, 0, Math.sin(a) * r, rng, 'round'); }
  // spectator parking on both sides (static boxes) + a few RVs with flags
  parkedCars(track, rng, 54, -40, 86, 40, 0, 0.75);
  parkedCars(track, rng, -86, -40, -54, 40, 0, 0.75);
  for (const [x, z] of [[62, 58], [-62, -58], [66, -60], [-66, 60]]) {
    fl.box(x, 1.6, z, 2.6, 2.8, 8, 0.3, { color: col(0xfff4e0), top: col(0xe8e4dc) });
    fl.box(x, 1.2, z, 2.62, 0.4, 8.02, 0.3, { color: col(0xe8262a) });
    met.box(x, 4.5, z, 0.08, 3, 0.08, 0, { color: col(0xe0e0e0) }); fl.box(x + 0.6, 5.6, z, 1.2, 0.8, 0.05, 0, { color: col(0xffd21a) });
  }
  {
    const w = HW + 1.5, ban = sets.get('banner');
    for (const s of [-1, 1]) met.box(SL.x - S45 * w * s, 3.6, SL.z + S45 * w * s, 0.35, 7.2, 0.35, 0, { color: col(0xb8bec6) });
    const a = V(SL.x + S45 * w, 5.4, SL.z - S45 * w), b = V(SL.x - S45 * w, 5.4, SL.z + S45 * w);
    ban.quad(a, b, V(b.x, 7.2, b.z), V(a.x, 7.2, a.z), [0, 0, 1, 1], [1, 1, 1]);
    ban.quad(b, a, V(a.x, 7.2, a.z), V(b.x, 7.2, b.z), [0, 0, 1, 1], [1, 1, 1]);
  }

  // ---------------------------------------------------------------- path, spawns, props
  track.path = new TrackPath(centreline(4).map(([x, z]) => V(x, fig8Height(x, z), z)), HW * 2);
  track.rights = track.path.samples.map((s) => new THREE.Vector3(-s.tangent.z, 0, s.tangent.x).normalize());
  for (let i = 0; i < 4; i++) {
    const t = i / 4 + 0.03, s = track.path.sample(t);
    track.checkpoints.push({ position: s.position.clone(), quaternion: new THREE.Quaternion().setFromUnitVectors(FWD, s.tangent.clone().setY(0).normalize()), width: HW * 2 + 4, index: i, t });
  }
  // 24 slots along the 8 (two lanes), never within 26 m of the crossover, facing the driving direction
  const spawnPts = [], facing = [];
  for (let k = 0; spawnPts.length < 24 && k < 600; k++) {
    const s = track.path.sample((k * 0.6180339887) % 1), p = s.position;
    if (Math.hypot(p.x, p.z) < 26) continue;
    const lane = (spawnPts.length % 2 ? 1 : -1) * 3.6, x = p.x + s.right.x * lane, z = p.z + s.right.z * lane;
    if (spawnPts.some(([qx, qz]) => (qx - x) ** 2 + (qz - z) ** 2 < 12 * 12)) continue;
    spawnPts.push([x, z]); facing.push([s.tangent.x, s.tangent.z]);
  }
  const safety = setSpawns(track, spawnPts, 0, 0, fig8Height, (x, z, i) => facing[i]);
  const { onSpawn, unsafeForBoom } = spawnSafety(safety, { laneW: 4 });
  const EXPLOSIVE = new Set(['boom', 'propane']);
  const addProp = (kind, x, z, yaw = 0) => {
    if (onSpawn(x, z)) return null;
    if (EXPLOSIVE.has(kind) && unsafeForBoom(x, z, 40)) kind = kind === 'propane' ? 'barrel' : 'barrel_y';
    return track.props.add(kind, x, fig8Height(x, z), z, yaw);
  };
  // tyre stacks in front of the four wall caps at the crossover (light: they fly when hit)
  for (const [x, z] of [[CAP - 1.2, 3], [CAP - 1.2, -3], [-CAP + 1.2, 3], [-CAP + 1.2, -3], [3, CAP - 1.2], [-3, CAP - 1.2], [3, -CAP + 1.2], [-3, -CAP + 1.2]]) addProp('tires', x, z, 0);
  // hay bales on the inside of the lobes, tyres / barrels / crates up the banking, a parked wreck at each lobe end
  for (const top of [true, false]) {
    const cz = top ? D : -D;
    for (let k = 0; k < 9; k++) {
      const u = (0.15 + 0.7 * k / 8) * Math.PI * 1.5, a = top ? u - Math.PI / 4 : -(u - Math.PI / 4);
      const ri = R - HW + 1.4, ro = R + HW - 1.6;
      addProp(k % 3 === 1 ? 'tires' : 'hay', Math.cos(a) * ri, cz + Math.sin(a) * ri, -a);
      if (k % 2 === 0) addProp(rng.pick(['tires', 'barrel', 'boom', 'barrel_y', 'crate']), Math.cos(a) * ro, cz + Math.sin(a) * ro, rng.next() * TAU);
    }
    const a = top ? Math.PI / 2 : -Math.PI / 2, r0 = R + HW - 2.6;
    addProp('wreck', Math.cos(a) * r0, cz + Math.sin(a) * r0, a + Math.PI / 2);
  }
  // cones along the outer edge of the four straights
  for (const [dx, dz, ox, oz] of [[S45, S45, S45, -S45], [-S45, S45, -S45, -S45], [S45, -S45, S45, S45], [-S45, -S45, -S45, S45]]) {
    for (let k = 0; k < 3; k++) { const s = 2 * TP * S45 * (0.5 + k * 0.15); addProp('cone', dx * s + ox * (HW - 1.3), dz * s + oz * (HW - 1.3), 0); }
  }
  track.ramps = [];
  track.arenaHeightAt = fig8Height;
  track.damageMul = 0.7; // pacing (DerbyMode): fast same-way traffic + walls everywhere wrecked half the field in 20 s at 1.0
  track.bounds = { min: V(-260, -25, -300), max: V(260, 200, 300) };
  track.derbyNav = {
    kind: 'fig8', drop: false, follow: true, center: { x: 0, z: 0 },
    edgeDist: (x, z) => HW - query(x, z).d,
    clampAim(x, z, out, margin = 2.5) {
      const q = query(x, z), lim = HW - margin;
      if (q.d <= lim) { out.x = x; out.z = z; return out; }
      const f = lim / q.d;
      out.x = q.px + (x - q.px) * f; out.z = q.pz + (z - q.pz) * f; return out;
    },
    reachable(x0, z0, x1, z1, margin = 1.5) {
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 3));
      for (let i = 1; i <= n; i++) { const f = i / n; if (query(x0 + (x1 - x0) * f, z0 + (z1 - z0) * f).d > HW - margin) return false; }
      return true;
    },
  };
}
