// WORLD (FIX-DERBY2): "Mega Mall Lot" derby arena — a big sunny supermarket / strip-mall parking lot.
// Painted bays in four rows, curbed planter islands with light poles and trees, shopping carts everywhere, parked junk cars,
// a store front (MEGA MART anchor + strip mall), a raised LOADING DOCK with a ramp up from the lot (drive off its edge),
// fences all round (concrete base + chain-link: static walls, derby wall damage applies). Asphalt floor (derby grip, tuning.js).
//
// Layout (m): lot interior x -70..70, z -50 (store fronts) .. 50 (south fence). Rows A/B/C (double, 11 m deep) at z -28.5,
// -3.5, 21.5, row D (single) along the south strip, aisles 14 m, side lanes 16 m. Dock: x 44..70, z -50..-40, 1.4 m high,
// ramp from x 30 (z -50..-42).
// track.derbyNav (AI): rectangle, open floor (curbs are drivable), the dock face is a wall.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { TrackPath } from './Track.js';
import { MeshBuilder, col, shade } from './geom.js';
import { addBuilding, addBillboard, addStaticTree, TINTS } from './buildings.js';
import { atlasCount } from './textures.js';
import { makeRampBuilder, onRampFn, rampHeightFn, spawnSafety, canvasTexture, ownMesh, paintMaterial, setSpawns } from './arenaKit.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FWD = new THREE.Vector3(0, 0, 1);
const X0 = -70, X1 = 70, Z0 = -50, Z1 = 50;   // lot interior
const CURB = 0.15;                              // island / sidewalk curb height
const DOCK = { x0: 44, x1: 70, z0: -50, z1: -40, h: 1.4 };
const ROWS = [{ zc: -28.5, double: true }, { zc: -3.5, double: true }, { zc: 21.5, double: true }, { zc: 43.75, double: false }];
const BAY_W = 2.9, BAY_D = 5.5, ROW_X = 50, MID = 3, END = 4;

/** Horizontal quad x0<x1, z0<z1, normal +Y. */
function hquad(set, x0, z0, x1, z1, y, uv, c) { set.quad(V(x0, y, z1), V(x1, y, z1), V(x1, y, z0), V(x0, y, z0), uv, c, V(0, 1, 0)); }
/** Vertical quad from a to b (faces the right-hand side of a->b). */
function vquad(set, ax, az, bx, bz, y0, y1, uv, c) { set.quad(V(ax, y0, az), V(bx, y0, bz), V(bx, y1, bz), V(ax, y1, az), uv, c); }

export async function buildParkingLot(track, rng) {
  const sets = track.sets, ctx = track.ctx;
  track.width = 14; track.hw = 7; track.sw = 0;
  const fl = sets.get('flat');
  const raised = []; // [{x0, x1, z0, z1, h}] curbed areas (heightAt)
  // ---------------------------------------------------------------- ground
  const G = 420;
  hquad(sets.get('terrain'), -G, -G, G, G, -0.03, [0, 0, G / 3, G / 3], col(0x7cc456));
  const gc = RAPIER.ColliderDesc.cuboid(G, 0.5, G).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static);
  ctx.physics.register(ctx.physics.world.createCollider(gc, track.staticBody), { kind: 'static', material: 'concrete', surface: 'asphalt' });
  const asph = sets.get('roadPlain');
  // lot asphalt (slightly warm grey) + street ring outside the fence
  for (let x = X0 - 3; x < X1 + 3; x += 20) for (let z = Z0 - 40; z < Z1 + 3; z += 20) {
    const xa = x, xb = Math.min(X1 + 3, x + 20), za = z, zb = Math.min(Z1 + 3, z + 20);
    hquad(asph, xa, za, xb, zb, 0, [xa / 8, za / 8, xb / 8, zb / 8], col(0xfff6ea, 1.45)); // sun-bleached asphalt (bright look)
  }
  // sidewalk + street around the outside (south / west / east)
  const sw = sets.get('sidewalk'), road = sets.get('roadPlain');
  const ringOut = [[X0 - 7, Z1 + 3, X1 + 7, Z1 + 7], [X0 - 7, Z0 - 40, X0 - 3, Z1 + 3], [X1 + 3, Z0 - 40, X1 + 7, Z1 + 3]];
  for (const [a, b, c2, d] of ringOut) hquad(sw, a, b, c2, d, 0.02, [a / 4, b / 4, c2 / 4, d / 4], col(0xffffff));
  const streets = [[X0 - 21, Z1 + 7, X1 + 21, Z1 + 21], [X0 - 21, Z0 - 60, X0 - 7, Z1 + 7], [X1 + 7, Z0 - 60, X1 + 21, Z1 + 7]];
  for (const [a, b, c2, d] of streets) hquad(road, a, b, c2, d, 0.01, [a / 8, b / 8, c2 / 8, d / 8], col(0x9a968e));
  const paint = new MeshBuilder();
  for (let x = X0 - 14; x < X1 + 14; x += 6) hquad(paint, x, Z1 + 13.85, x + 3, Z1 + 14.15, 0.02, null, col(0xffd21a));
  for (let z = Z0 - 56; z < Z1 + 7; z += 6) { hquad(paint, X0 - 14.15, z, X0 - 13.85, z + 3, 0.02, null, col(0xffd21a)); hquad(paint, X1 + 13.85, z, X1 + 14.15, z + 3, 0.02, null, col(0xffd21a)); }

  // ---------------------------------------------------------------- curbed strips + islands (static boxes 0.15 m)
  const curbBox = (x0, x1, z0, z1, top, tint, curbColor = col(0xd8d4cc)) => {
    raised.push({ x0, x1, z0, z1, h: CURB });
    track._staticBox((x0 + x1) / 2, CURB / 2, (z0 + z1) / 2, (x1 - x0) / 2, CURB / 2, (z1 - z0) / 2, 0, 'concrete');
    hquad(top, x0 + 0.25, z0 + 0.25, x1 - 0.25, z1 - 0.25, CURB, [x0 / 4, z0 / 4, x1 / 4, z1 / 4], tint);
    // curb ring (top + faces)
    const cb = curbColor;
    for (const [a, b, c2, d] of [[x0, z0, x1, z0 + 0.25], [x0, z1 - 0.25, x1, z1], [x0, z0 + 0.25, x0 + 0.25, z1 - 0.25], [x1 - 0.25, z0 + 0.25, x1, z1 - 0.25]]) hquad(fl, a, b, c2, d, CURB + 0.005, null, cb);
    vquad(fl, x0, z1, x1, z1, 0, CURB, null, shade(cb, 0.9)); vquad(fl, x1, z0, x0, z0, 0, CURB, null, shade(cb, 0.9));
    vquad(fl, x0, z0, x0, z1, 0, CURB, null, shade(cb, 0.85)); vquad(fl, x1, z1, x1, z0, 0, CURB, null, shade(cb, 0.85));
  };
  const grass = sets.get('terrain');
  // store-front sidewalk (red fire-lane curb) and the south landscaping strip
  curbBox(X0, 30, Z0, Z0 + 3.5, sw, col(0xffffff), col(0xe0402a));
  curbBox(X0, X1, Z1 - 3.5, Z1, grass, col(0x6ac04a), col(0xe8e4dc));
  // planter islands: row ends + middle
  const islands = [];
  for (const r of ROWS) {
    const d = r.double ? BAY_D * 2 + 0.3 : BAY_D;
    const z0 = r.double ? r.zc - d / 2 : Z1 - 3.5 - BAY_D, z1 = z0 + d;
    for (const [x0, x1, kind] of [[-ROW_X - END, -ROW_X, 'end'], [ROW_X, ROW_X + END, 'end'], [-MID, MID, 'mid']]) {
      curbBox(x0, x1, z0, z1, grass, col(0x5cb840), col(0xffd21a));
      islands.push({ x0, x1, z0, z1, kind, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 });
    }
  }

  // ---------------------------------------------------------------- bay markings, arrows, crosswalks
  const W = col(0xf4f4ee), Y = col(0xffd21a), BLUE = col(0x2a6ad8);
  const bays = []; // parking spots {x, z, yaw}
  for (const r of ROWS) {
    const sides = r.double ? [[-1, r.zc - 0.15 - BAY_D, r.zc - 0.15], [1, r.zc + 0.15, r.zc + 0.15 + BAY_D]] : [[1, Z1 - 3.5 - BAY_D, Z1 - 3.5]];
    if (r.double) hquad(paint, -ROW_X, r.zc - 0.08, ROW_X, r.zc + 0.08, 0.012, null, W);
    for (const [side, za, zb] of sides) {
      for (const [xa, xb] of [[-ROW_X, -MID], [MID, ROW_X]]) {
        const n = Math.floor((xb - xa) / BAY_W);
        for (let i = 0; i <= n; i++) { const x = xa + i * BAY_W; hquad(paint, x - 0.06, za, x + 0.06, zb, 0.012, null, W); }
        for (let i = 0; i < n; i++) {
          const x = xa + (i + 0.5) * BAY_W;
          // handicap bays: the row in front of the MEGA MART doors
          if (r === ROWS[0] && side === -1 && Math.abs(x) < 12) hquad(paint, x - BAY_W / 2 + 0.12, za + 0.4, x + BAY_W / 2 - 0.12, zb - 0.4, 0.011, null, BLUE);
          bays.push({ x, z: (za + zb) / 2, yaw: side < 0 ? 0 : Math.PI, row: r });
        }
      }
    }
  }
  // aisle arrows (one-way flow painted, ignored by derby drivers)
  const arrow = (x, z, s) => {
    hquad(paint, Math.min(x - 2.2 * s, x + 0.6 * s), z - 0.18, Math.max(x - 2.2 * s, x + 0.6 * s), z + 0.18, 0.012, null, W);
    const tip = x + 2.0 * s, back = x + 0.4 * s;
    if (s > 0) paint.quad(V(back, 0.012, z + 0.9), V(tip, 0.012, z), V(tip, 0.012, z), V(back, 0.012, z - 0.9), null, W, V(0, 1, 0));
    else paint.quad(V(back, 0.012, z - 0.9), V(tip, 0.012, z), V(tip, 0.012, z), V(back, 0.012, z + 0.9), null, W, V(0, 1, 0));
  };
  for (const [z, d] of [[-40.5, 1], [-16, -1], [9, 1], [34, -1]]) for (const x of [-30, 30]) arrow(x, z, d);
  // zebra crosswalk from the MEGA MART doors across the fire lane
  for (let k = 0; k < 7; k++) { const x = -6.5 + k * 2; hquad(paint, x, Z0 + 3.6, x + 1.0, Z0 + 15.5, 0.013, null, W); }
  // fire lane stencil band + stop bars
  hquad(paint, X0 + 1, Z0 + 3.9, 28, Z0 + 4.15, 0.012, null, col(0xe0402a));
  for (const x of [-ROW_X - END - 1.5, ROW_X + END + 1.5]) for (const r of ROWS.slice(0, 3)) hquad(paint, x - 0.3, r.zc - 6, x + 0.3, r.zc + 6, 0.012, null, W);
  // big derby circle in the middle aisle (centre spot)
  for (let k = 0; k < 48; k++) {
    const a0 = (k / 48) * Math.PI * 2, a1 = ((k + 1) / 48) * Math.PI * 2, r0 = 7.6, r1 = 8.0;
    paint.quad(V(Math.cos(a0) * r0, 0.012, 9 + Math.sin(a0) * r0), V(Math.cos(a1) * r0, 0.012, 9 + Math.sin(a1) * r0), V(Math.cos(a1) * r1, 0.012, 9 + Math.sin(a1) * r1), V(Math.cos(a0) * r1, 0.012, 9 + Math.sin(a0) * r1), null, Y, V(0, 1, 0));
  }

  // ---------------------------------------------------------------- buildings: strip mall, MEGA MART, warehouse + dock
  const nSigns = atlasCount('signs');
  addBuilding(track, { x: -48, z: Z0 - 11, y: 0, yBase: 0, yaw: 0, w: 44, d: 22, h: 7.5, style: 'stucco', tint: 0xffd8b0, shop: true, signIndex: 3 % nSigns, rng, roof: 'flat' });
  addBuilding(track, { x: 2, z: Z0 - 17, y: 0, yBase: 0, yaw: 0, w: 56, d: 34, h: 12, style: 'panel', tint: 0xfff4e0, shop: true, signIndex: null, rng, roof: 'flat' });
  addBuilding(track, { x: 50, z: Z0 - 13, y: 0, yBase: 0, yaw: 0, w: 40, d: 26, h: 9, style: 'warehouse', tint: 0x8ec0dc, shop: false, signIndex: null, rng, roof: 'flat' });
  // canopy over the store-front sidewalk (no posts: cars may hit the curb, never a pillar)
  fl.box(-21, 3.9, Z0 + 1.6, 98, 0.35, 3.2, 0, { color: col(0xe0281e), top: col(0xd8d8d8) });
  for (let x = -69; x < 28; x += 6) fl.box(x + 1.5, 3.65, Z0 + 3.15, 3, 0.18, 0.1, 0, { color: col(x % 12 ? 0xffffff : 0xffd21a) });
  // the MEGA MART sign (canvas text, emissive)
  const signTex = canvasTexture(track, 1024, 512, (g, w, h) => {
    const row = (y, hh, bg, txt, fg, size) => {
      g.fillStyle = bg; g.fillRect(0, y, w, hh);
      g.font = `900 ${size}px Bungee, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = size * 0.12; g.strokeStyle = '#16163a'; g.strokeText(txt, w / 2, y + hh / 2 + 4); g.fillStyle = fg; g.fillText(txt, w / 2, y + hh / 2 + 4);
    };
    row(0, 192, '#e8262a', 'MEGA MART', '#ffd21a', 150);
    row(192, 64, '#16163a', 'LOW LOW PRICES * OPEN 24/7', '#ffffff', 44);
    row(256, 128, '#2a6ad8', 'LOADING DOCK', '#ffffff', 96);
    row(384, 128, '#ffd21a', 'DERBY TODAY!', '#e8262a', 104);
  });
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0.35, roughness: 0.5 });
  track.materials.arenaSign = signMat;
  const sb = new MeshBuilder();
  const signQ = (x0, x1, y0, y1, z, v0, v1) => sb.quad(V(x0, y0, z), V(x1, y0, z), V(x1, y1, z), V(x0, y1, z), [0, v0, 1, v1], [1, 1, 1]);
  fl.box(2, 10.4, Z0 + 0.35, 31, 6.4, 0.5, 0, { color: col(0x16163a) });
  signQ(-13, 17, 8.4, 12.9, Z0 + 0.62, 1 - 192 / 512, 1);
  signQ(-13, 17, 7.4, 8.4, Z0 + 0.62, 1 - 256 / 512, 1 - 192 / 512);
  fl.box(57, 7.2, Z0 + 0.25, 16.4, 2.4, 0.3, 0, { color: col(0x16163a) });
  signQ(49, 65, 6.2, 8.2, Z0 + 0.42, 1 - 384 / 512, 1 - 256 / 512);
  ownMesh(track, sb, signMat, { name: 'arena_signs' });
  // loading dock: platform + ramp up from the lot + roll-up doors + bumpers
  raised.push({ x0: DOCK.x0, x1: DOCK.x1, z0: DOCK.z0, z1: DOCK.z1, h: DOCK.h });
  track._staticBox((DOCK.x0 + DOCK.x1) / 2, DOCK.h / 2, (DOCK.z0 + DOCK.z1) / 2, (DOCK.x1 - DOCK.x0) / 2, DOCK.h / 2, (DOCK.z1 - DOCK.z0) / 2, 0, 'concrete');
  hquad(sw, DOCK.x0, DOCK.z0, DOCK.x1, DOCK.z1, DOCK.h, [0, 0, 6, 2.5], col(0xe8e2d6));
  vquad(fl, DOCK.x0, DOCK.z1, DOCK.x1, DOCK.z1, 0, DOCK.h - 0.3, null, col(0xc8c0b4));
  vquad(sets.get('hazard'), DOCK.x0, DOCK.z1 + 0.01, DOCK.x1, DOCK.z1 + 0.01, DOCK.h - 0.3, DOCK.h, [0, 0, (DOCK.x1 - DOCK.x0) / 2, 0.15], [1, 1, 1]);
  vquad(fl, DOCK.x0, DOCK.z1 - 2, DOCK.x0, DOCK.z1, 0, DOCK.h, null, col(0xb8b0a4));
  for (let x = DOCK.x0 + 3; x < DOCK.x1 - 1; x += 4.3) fl.box(x, 0.75, DOCK.z1 + 0.15, 0.5, 0.6, 0.3, 0, { color: col(0x1c1c20) });
  const gar = sets.get('garage');
  for (const x of [50, 57.5, 65]) gar.quad(V(x - 2.6, DOCK.h, Z0 + 0.05), V(x + 2.6, DOCK.h, Z0 + 0.05), V(x + 2.6, DOCK.h + 4.2, Z0 + 0.05), V(x - 2.6, DOCK.h + 4.2, Z0 + 0.05), [0, 0, 1, 1], col(0xffffff));
  const rampFoot = [];
  const ramp = makeRampBuilder(track, rampFoot);
  ramp(37, Z0 + 4, Math.PI / 2, 8, 14, DOCK.h, 0.05);
  track.ramps = rampFoot;
  const onRamp = onRampFn(rampFoot), rampH = rampHeightFn(rampFoot);

  // ---------------------------------------------------------------- fences: concrete base + chain-link (static walls)
  const linkTex = canvasTexture(track, 64, 64, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.strokeStyle = 'rgba(205,212,220,1)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.moveTo(-w / 2, h / 2); g.lineTo(w / 2, -h / 2); g.moveTo(w / 2, h * 1.5); g.lineTo(w * 1.5, h / 2);
    g.moveTo(w / 2, -h / 2); g.lineTo(w * 1.5, h / 2); g.moveTo(-w / 2, h / 2); g.lineTo(w / 2, h * 1.5); g.stroke();
  }, { repeat: true });
  const linkMat = new THREE.MeshStandardMaterial({ map: linkTex, alphaTest: 0.45, transparent: false, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.4 });
  track.materials.arenaLink = linkMat;
  const lb = new MeshBuilder(), met = sets.get('metal');
  const BASE_H = 0.9, FENCE_H = 3.0;
  const fence = (ax, az, bx, bz) => {
    const len = Math.hypot(bx - ax, bz - az), yaw = Math.atan2(bx - ax, bz - az);
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    track._staticBox(mx, FENCE_H / 2, mz, 0.3, FENCE_H / 2, len / 2 + 0.3, yaw, 'concrete');
    fl.box(mx, BASE_H / 2, mz, 0.5, BASE_H, len, yaw, { color: col(0xe4e0d8), top: col(0xffd21a) });
    vquad(lb, ax, az, bx, bz, BASE_H, FENCE_H, [0, 0, len / 0.9, (FENCE_H - BASE_H) / 0.9], [1, 1, 1]);
    const n = Math.ceil(len / 3);
    for (let i = 0; i <= n; i++) { const f = i / n; met.box(ax + (bx - ax) * f, (BASE_H + FENCE_H + 0.1) / 2, az + (bz - az) * f, 0.09, FENCE_H + 0.1 - BASE_H, 0.09, 0, { color: col(0xb8bec6) }); }
    met.box(mx, FENCE_H, mz, 0.07, 0.07, len, yaw, { color: col(0xb8bec6) });
  };
  fence(X0 - 0.4, Z0, X0 - 0.4, Z1 + 0.4);
  fence(X0 - 0.4, Z1 + 0.4, X1 + 0.4, Z1 + 0.4);
  fence(X1 + 0.4, Z1 + 0.4, X1 + 0.4, Z0);
  ownMesh(track, lb, linkMat, { name: 'arena_chainlink' });

  // ---------------------------------------------------------------- outside: city blocks, billboards, trees, pylon sign
  const tints = TINTS.downtown;
  const styles = ['brick', 'stucco', 'office', 'concrete', 'panel'];
  const block = (x, z, yaw, w, d) => addBuilding(track, { x, z, y: 0, yBase: 0, yaw, w, d, h: Math.round(rng.range(8, 28) / 3.5) * 3.5, style: rng.pick(styles), tint: rng.pick(tints), shop: rng.chance(0.6), signIndex: rng.int(0, nSigns - 1), rng, roof: 'flat', graffiti: null });
  for (let x = -96; x <= 96; x += 24) block(x + rng.range(-2, 2), Z1 + 36, Math.PI, rng.range(16, 22), 18);
  for (let z = -40; z <= 40; z += 26) { block(X0 - 36, z + rng.range(-2, 2), Math.PI / 2, rng.range(18, 24), 18); block(X1 + 36, z + rng.range(-2, 2), -Math.PI / 2, rng.range(18, 24), 18); }
  const nb = atlasCount('billboards');
  addBillboard(track, V(-40, 0, Z1 + 25), Math.PI, 1 % nb, 14, 8);
  addBillboard(track, V(X1 + 25, 0, 10), -Math.PI / 2, 4 % nb, 14, 8);
  addBillboard(track, V(X0 - 25, 0, -10), Math.PI / 2, 6 % nb, 14, 8);
  for (let x = X0 - 4; x <= X1 + 4; x += 9) addStaticTree(track, x, 0, Z1 + 5, rng, 'round');
  for (let z = Z0 + 6; z <= Z1; z += 10) { addStaticTree(track, X0 - 5, 0, z, rng, 'round'); addStaticTree(track, X1 + 5, 0, z, rng, 'round'); }
  // mall pylon sign (south-west corner, outside the fence)
  met.box(X0 - 5, 9, Z1 + 5, 0.8, 18, 0.8, 0, { color: col(0xb8bec6) });
  fl.box(X0 - 5, 16.5, Z1 + 5, 9.4, 5.4, 1.2, Math.PI / 4, { color: col(0x16163a) });
  const pb = new MeshBuilder();
  const cs = Math.cos(Math.PI / 4), sn = Math.sin(Math.PI / 4);
  for (const s of [1, -1]) {
    const ox = (X0 - 5) + s * 0.62 * sn, oz = Z1 + 5 + s * 0.62 * cs;
    const ax = ox - s * 4.5 * cs, az = oz + s * 4.5 * sn, bx = ox + s * 4.5 * cs, bz = oz - s * 4.5 * sn;
    pb.quad(V(ax, 14.3, az), V(bx, 14.3, bz), V(bx, 18.7, bz), V(ax, 18.7, az), [0, 1 - 192 / 512, 1, 1], [1, 1, 1]);
  }
  ownMesh(track, pb, signMat, { name: 'arena_pylon' });

  // ---------------------------------------------------------------- spawns (aisles, facing the middle)
  const spawnPts = [];
  for (const x of [-50, -35, -20, -5, 10, 25]) spawnPts.push([x, -40.5]);
  for (const x of [-50, -35, -20, -5, 10, 25, 40]) spawnPts.push([x, 34]);
  for (const x of [-45, -15, 15, 45]) { spawnPts.push([x, -16]); spawnPts.push([x, 9]); }
  spawnPts.push([-62, -10], [62, -10], [62, 22]);
  // circulating like traffic (alternate aisles run opposite ways), never nose-to-nose down an aisle: first hits are T-bones
  // in the middle, not a 70 km/h head-on ejection 3 s after GO
  const flow = (x, z) => (Math.abs(x) > 55 ? [0, x < 0 ? 1 : -1] : z < -30 ? [1, 0] : z < 0 ? [-1, 0] : z < 20 ? [1, 0] : [-1, 0]);
  const safety = setSpawns(track, spawnPts, 0, 0, 0.9, flow);
  const { onSpawn, unsafeForBoom } = spawnSafety(safety);
  const heightAt = (x, z) => {
    let h = 0;
    for (const r of raised) if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1 && r.h > h) h = r.h;
    return Math.max(h, rampH(x, z));
  };
  track.arenaHeightAt = heightAt;
  const EXPLOSIVE = new Set(['boom', 'propane']);
  const addProp = (kind, x, z, yaw = 0) => {
    if (onSpawn(x, z) || onRamp(x, z, 0.6)) return null;
    if (EXPLOSIVE.has(kind) && unsafeForBoom(x, z)) kind = kind === 'propane' ? 'barrel' : 'barrel_y';
    return track.props.add(kind, x, heightAt(x, z), z, yaw);
  };

  // ---------------------------------------------------------------- props
  // light poles + trees + bins on the islands
  for (const is of islands) {
    if (is.kind === 'mid') { addProp('lamp', is.cx, is.cz, 0); addProp('tree', is.cx, is.z0 + 1.6, 0); addProp('tree', is.cx, is.z1 - 1.6, 0); }
    else { addProp('lamp', is.cx, is.cz + (is.z1 - is.z0 > 8 ? 2.5 : 0), 0); addProp(rng.chance(0.5) ? 'trash' : 'gnome', is.cx, is.cz - 3, rng.next() * 6.28); }
  }
  // parked junk cars nose-in in the bays (heavy: real obstacles to smash into)
  const junk = ['junkcar', 'junkcar2', 'junkcar3', 'wreck', 'junkcar', 'junkcar2'];
  const pool = bays.slice();
  for (let k = 0; k < 18 && pool.length; k++) {
    const i = rng.int(0, pool.length - 1), b = pool.splice(i, 1)[0];
    addProp(junk[k % junk.length], b.x, b.z + (b.yaw === 0 ? 0.3 : -0.3), b.yaw + rng.range(-0.08, 0.08));
  }
  // shopping carts: trains at the row ends + strays all over the lot
  for (const r of ROWS.slice(0, 3)) for (const sx of [-1, 1]) {
    const x0 = sx * (ROW_X + END + 2.5);
    for (let k = 0; k < 5; k++) addProp('cart', x0, r.zc - 2.2 + k * 1.05, Math.PI / 2 * sx);
  }
  for (let k = 0; k < 34; k++) addProp('cart', rng.range(X0 + 4, X1 - 4), rng.range(Z0 + 6, Z1 - 6), rng.next() * 6.28);
  // store front: benches, bins, news boxes, phone, vending, kiddie-ride potty, fruit stand, propane cage (safe spots only)
  for (let x = X0 + 4; x < 28; x += 7) {
    addProp(rng.pick(['bench', 'trash', 'newsbox', 'bench', 'stand', 'phone']), x + rng.range(-1, 1), Z0 + 1.9, 0);
  }
  for (let k = 0; k < 5; k++) addProp('propane', -60 + k * 1.4, Z0 + 1.8, 0);
  // loading dock: pallets, crates, barrels (explosive rows), a forklift, dumpsters beside it
  addProp('forklift', 52, Z0 + 5.5, Math.PI / 2);
  for (let k = 0; k < 6; k++) addProp(k % 2 ? 'crate' : 'pallets', 58 + (k % 3) * 1.4, Z0 + 2 + Math.floor(k / 3) * 1.4, 0);
  for (let k = 0; k < 5; k++) addProp(k % 2 ? 'boom' : 'barrel_y', 66 + (k % 2) * 0.8, Z0 + 1.2 + k * 0.9, 0);
  addProp('dumpster', 40.5, Z0 + 1.2, 0); addProp('dumpster', 25, Z0 + 1.2, 0);
  // south-west corner: road works (barriers, cones, tyres, a jersey row)
  for (let k = 0; k < 6; k++) addProp('barrier', -64 + k * 1.7, 38.5, 0);
  for (let k = 0; k < 8; k++) addProp('cone', -66 + rng.range(0, 12), rng.range(30, 37), 0);
  for (let k = 0; k < 4; k++) addProp('tires', -67 + (k % 2) * 1.1, 26 + Math.floor(k / 2) * 1.1, 0);
  // south-east corner: fireworks tent (explosive cluster, far from the spawn lanes) + hay bales
  for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; addProp('boom', 62 + Math.cos(a) * 1.1, 39 + Math.sin(a) * 1.1, a); }
  addProp('propane', 62, 39, 0);
  for (let k = 0; k < 4; k++) addProp('hay', 55 + k * 1.3, 36, 0);
  // the derby circle: a ring of cones + a tyre stack in the centre spot
  for (let k = 0; k < 10; k++) { const a = k / 10 * Math.PI * 2; addProp('cone', Math.cos(a) * 6, 9 + Math.sin(a) * 6, 0); }
  addProp('tires', 0, 9, 0);
  // scattered cones / trash / crates in the aisles
  for (let k = 0; k < 24; k++) addProp(rng.pick(['cone', 'cone', 'trash', 'crate', 'barrel', 'tires']), rng.range(X0 + 4, X1 - 4), rng.pick([-40.5, -16, 9, 34]) + rng.range(-4, 4), rng.next() * 6.28);

  // ---------------------------------------------------------------- AI path / checkpoints / bounds / minimap / nav
  const loop = [[-62, -38], [-30, -41], [0, -41], [28, -37], [58, -30], [62, -16], [62, 9], [60, 34], [30, 35], [0, 34], [-30, 35], [-60, 34], [-62, 9], [-62, -16]];
  track.path = new TrackPath(loop.map(([x, z]) => V(x, 0, z)), 14);
  track.rights = track.path.samples.map((s) => new THREE.Vector3(-s.tangent.z, 0, s.tangent.x).normalize());
  for (let i = 0; i < 4; i++) {
    const s = track.path.sample(i / 4);
    track.checkpoints.push({ position: s.position.clone(), quaternion: new THREE.Quaternion().setFromUnitVectors(FWD, s.tangent.clone().setY(0).normalize()), width: 20, index: i, t: i / 4 });
  }
  track.bounds = { min: V(-260, -25, -260), max: V(260, 200, 260) };
  const outline = [];
  for (let x = X0; x <= X1; x += 10) outline.push([x, Z0]);
  for (let z = Z0; z <= Z1; z += 10) outline.push([X1, z]);
  for (let x = X1; x >= X0; x -= 10) outline.push([x, Z1]);
  for (let z = Z1; z >= Z0; z -= 10) outline.push([X0, z]);
  track._minimap = { points: outline, bounds: { minX: X0 - 12, maxX: X1 + 12, minZ: Z0 - 12, maxZ: Z1 + 12 } };
  track.derbyNav = makeRectNav({ x0: X0 + 1, x1: X1 - 1, z0: Z0 + 4, z1: Z1 - 4, block: [{ x0: DOCK.x0 - 2, x1: DOCK.x1, z0: Z0, z1: DOCK.z1 + 3 }] });
  ownMesh(track, paint, paintMaterial(track), { name: 'arena_paint' });
}

/** Rectangle nav for the AI: signed distance to the rectangle edge (+ inside), aim clamp, blocked boxes (dock face). */
export function makeRectNav({ x0, x1, z0, z1, block = [] }) {
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  return {
    kind: 'rect', drop: false, follow: false, center: { x: cx, z: cz },
    edgeDist(x, z) {
      let d = Math.min(x - x0, x1 - x, z - z0, z1 - z);
      for (const b of block) if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) d = Math.min(d, -Math.min(x - b.x0, b.x1 - x, z - b.z0, b.z1 - z));
      return d;
    },
    clampAim(x, z, out, margin = 4) {
      let ax = Math.min(x1 - margin, Math.max(x0 + margin, x)), az = Math.min(z1 - margin, Math.max(z0 + margin, z));
      for (const b of block) if (ax > b.x0 && ax < b.x1 && az > b.z0 && az < b.z1) az = b.z1 + 1;
      out.x = ax; out.z = az; return out;
    },
    reachable() { return true; },
  };
}
