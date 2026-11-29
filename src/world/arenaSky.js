// WORLD (FIX-DERBY2): "Sky Deck" — a round steel arena deck floating high above a sea of clouds. Fall off the edge and you
// are OUT (DerbyMode: track.fallKO / track.fallY). No rails: push the others over.
// The deck is a core (never crumbles) + 3 rings of sectors that CRUMBLE AWAY during the derby, outermost ring first, so the
// arena shrinks and forces the action: each sector flashes and shakes for WARN s, then its collider is removed and it falls.
// The schedule is a pure function of the derby clock (mode.elapsed / timeLimit) + the seed, so every peer drops the same
// sector at the same moment (DerbyMode calls track.arenaTick(elapsed, timeLimit, mode) every fixed step).
//
// track.derbyNav (AI): drop = true; edgeDist = signed distance to the nearest drop-off given the sectors still standing.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { TrackPath } from './Track.js';
import { MeshBuilder, col, shade } from './geom.js';
import { getTex } from './textures.js';
import { makeRampBuilder, onRampFn, rampHeightFn, spawnSafety, canvasTexture, setSpawns, segDist, ownMesh, paintMaterial } from './arenaKit.js';
import { makeRng } from '../core/rng.js';
import { bus } from '../core/events.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FWD = new THREE.Vector3(0, 0, 1);
const TAU = Math.PI * 2;
const CORE_R = 18;
const RINGS = [{ r0: 18, r1: 30, n: 8 }, { r0: 30, r1: 42, n: 12 }, { r0: 42, r1: 54, n: 16 }];
const R_MAX = 54, SLAB = 1.2;
// crumble schedule as fractions of the derby time limit (outer ring first): [start, end] of the warnings per ring
const PHASES = [[0.78, 0.94], [0.52, 0.74], [0.2, 0.48]];
const WARN = 3.0;          // s of flashing + shaking before a sector falls
export const SKY_FALL_Y = -6;  // a car below this is OUT

const wrapA = (a) => { a %= TAU; return a < 0 ? a + TAU : a; };

/** Signed-ish distance from (x, z) to an annular sector region (0 inside). */
function sectorDist(x, z, s) {
  const r = Math.hypot(x, z), th = wrapA(Math.atan2(z, x));
  let d = wrapA(th - s.a0);
  if (d <= s.da) return r < s.r0 ? s.r0 - r : r > s.r1 ? r - s.r1 : 0;
  const e0 = Math.min(segDist(x, z, Math.cos(s.a0) * s.r0, Math.sin(s.a0) * s.r0, Math.cos(s.a0) * s.r1, Math.sin(s.a0) * s.r1),
    segDist(x, z, Math.cos(s.a0 + s.da) * s.r0, Math.sin(s.a0 + s.da) * s.r0, Math.cos(s.a0 + s.da) * s.r1, Math.sin(s.a0 + s.da) * s.r1));
  return e0;
}
/** Distance from a point INSIDE sector s to its boundary. */
function insideDist(x, z, s) {
  const r = Math.hypot(x, z), th = wrapA(Math.atan2(z, x)), d = wrapA(th - s.a0);
  return Math.min(r - s.r0, s.r1 - r, d * r, (s.da - d) * r);
}

export async function buildSkyDeck(track, rng) {
  const sets = track.sets, ctx = track.ctx, physics = ctx.physics;
  track.width = 20; track.hw = 10; track.sw = 0;
  const fl = sets.get('flat'), met = sets.get('metal');
  // the environment's distant hills would read as "ground" around a sky platform: hide them (clouds stay)
  try { track.environment?.group?.traverse((o) => { if (o.isMesh && o.renderOrder === -9) o.visible = false; }); } catch {}
  // catch floor far below: whatever falls (props, debris, knocked-out cars) comes to rest there instead of falling forever
  const kc = RAPIER.ColliderDesc.cuboid(900, 1, 900).setTranslation(0, -400, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static);
  physics.register(physics.world.createCollider(kc, track.staticBody), { kind: 'static', material: 'concrete', surface: 'grass' });

  // ---------------------------------------------------------------- deck material (steel plates, vertex tinted)
  const deckTex = canvasTexture(track, 128, 128, (g, w, h) => {
    g.fillStyle = '#e8e8ec'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 260; i++) { const x = (i * 37) % w, y = (i * 91 + (i >> 3) * 13) % h; g.fillStyle = i % 3 ? 'rgba(255,255,255,0.35)' : 'rgba(150,150,160,0.25)'; g.fillRect(x, y, 2, 2); }
    g.strokeStyle = 'rgba(90,96,110,0.55)'; g.lineWidth = 2; g.strokeRect(1, 1, w - 2, h - 2); g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    g.fillStyle = 'rgba(80,86,98,0.6)';
    for (const [x, y] of [[6, 6], [w - 6, 6], [6, h - 6], [w - 6, h - 6], [w / 2 - 5, 6], [w / 2 + 5, h - 6], [6, h / 2 + 5], [w - 6, h / 2 - 5]]) { g.beginPath(); g.arc(x, y, 2.2, 0, TAU); g.fill(); }
  }, { repeat: true });
  const deckMat = new THREE.MeshStandardMaterial({ map: deckTex, vertexColors: true, roughness: 0.55, metalness: 0.25 });
  const warnMat = new THREE.MeshStandardMaterial({ map: deckTex, vertexColors: true, roughness: 0.5, metalness: 0.2, emissive: 0xff3010, emissiveIntensity: 0.0 });
  track.materials.skyDeck = deckMat; track.materials.skyWarn = warnMat;
  // (prewarm: the warning material is only put on a sector mid-derby; a tiny always-visible mesh far below the deck gets its
  // shader compiled behind the loading screen like everything else in the scene)
  { const pw = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), warnMat); pw.position.set(0, -390, 0); pw.name = 'skydeck_prewarm'; track.group.add(pw); }
  const underMat = track.materials.metal;
  const hazTex = getTex('hazard');

  // ---------------------------------------------------------------- sectors (core + rings)
  const RING_COL = [[0xfff6e0, 0xffe9b8], [0xffd21a, 0xffb81a], [0x2ac4c8, 0x1aa8c0], [0xff6a3a, 0xff4a5a]];
  const sectors = [];
  const physB = (b, pts, tri) => { const base = b.pos.length / 3; for (const p of pts) b.pos.push(p.x, p.y, p.z); for (const t of tri) b.idx.push(base + t[0], base + t[1], base + t[2]); };
  /** one deck piece: annulus r0..r1, angles a0..a0+da; depth = how far the underside hangs */
  const makePiece = (r0, r1, a0, da, cTop, depth, ringIdx) => {
    const top = new MeshBuilder(), under = new MeshBuilder(), phys = new MeshBuilder();
    const nA = Math.max(2, Math.ceil(da * r1 / 4));
    const P = (r, a, y) => V(Math.cos(a) * r, y, Math.sin(a) * r);
    for (let i = 0; i < nA; i++) {
      const aa = a0 + da * i / nA, ab = a0 + da * (i + 1) / nA;
      const q0 = P(r1, aa, 0), q1 = P(r1, ab, 0), q2 = P(r0, ab, 0), q3 = P(r0, aa, 0);
      // top (normal up: outer edge first, counter-clockwise seen from above)
      const tint = ((i + ringIdx) % 2) ? cTop : shade(cTop, 0.94);
      if (r0 > 0.01) top.quad(q1, q0, q3, q2, [q1.x / 6, q1.z / 6, q0.x / 6, q3.z / 6], tint, V(0, 1, 0));
      else top.quad(q1, q0, q3, q3, null, tint, V(0, 1, 0));
      { // per-vertex planar uvs
        const u = top.uv.length - 8, ps = [q1, q0, q3, r0 > 0.01 ? q2 : q3];
        for (let k = 0; k < 4; k++) { top.uv[u + k * 2] = ps[k].x / 6; top.uv[u + k * 2 + 1] = ps[k].z / 6; }
      }
      physB(phys, [q0, q1, q2, q3], r0 > 0.01 ? [[1, 0, 3], [1, 3, 2]] : [[1, 0, 3]]);
      // outer rim face (hazard stripes) + underside wedge
      const b0 = P(r1, aa, -SLAB), b1 = P(r1, ab, -SLAB);
      under.quad(q0, q1, b1, b0, null, col(0x50565e));
      const d0 = P(r1 * 0.55 + r0 * 0.45, aa, -SLAB - depth), d1 = P(r1 * 0.55 + r0 * 0.45, ab, -SLAB - depth);
      under.quad(b0, b1, d1, d0, null, col(0x7a808c));
      if (r0 > 0.01) { const i0 = P(r0, aa, -SLAB), i1 = P(r0, ab, -SLAB); under.quad(d0, d1, i1, i0, null, col(0x6a707c)); }
      else { const cd = V(0, -SLAB - depth, 0); under.quad(d0, d1, cd, cd, null, col(0x50565e)); }
      physB(phys, [q0, q1, b1, b0], [[0, 1, 2], [0, 2, 3]]);
    }
    // radial side faces (seen when the neighbour has fallen)
    for (const [a, s] of [[a0, 1], [a0 + da, -1]]) {
      const o0 = P(r0, a, 0), o1 = P(r1, a, 0), u1 = P(r1, a, -SLAB), u0 = P(r0, a, -SLAB);
      if (s > 0) under.quad(o0, o1, u1, u0, null, col(0x50565e)); else under.quad(o1, o0, u0, u1, null, col(0x50565e));
    }
    // hazard band along the outer rim on the deck surface + seam lines (painted, so the sector borders are readable)
    const paint = new MeshBuilder();
    for (let i = 0; i < nA; i++) {
      const aa = a0 + da * i / nA, ab = a0 + da * (i + 1) / nA;
      paint.quad(P(r1, ab, 0.02), P(r1, aa, 0.02), P(r1 - 1.1, aa, 0.02), P(r1 - 1.1, ab, 0.02), [ab * r1 / 2, 0, aa * r1 / 2, 1], [1, 1, 1], V(0, 1, 0));
    }
    const seam = new MeshBuilder();
    if (r0 > 0.01) for (const a of [a0, a0 + da]) {
      const c = Math.cos(a), s = Math.sin(a), nx = -s * 0.12, nz = c * 0.12;
      seam.quad(V(c * r1 + nx, 0.021, s * r1 + nz), V(c * r1 - nx, 0.021, s * r1 - nz), V(c * r0 - nx, 0.021, s * r0 - nz), V(c * r0 + nx, 0.021, s * r0 + nz), null, col(0x26283a), V(0, 1, 0));
    }
    const g = new THREE.Group(); g.name = 'skydeck_sector';
    const mTop = new THREE.Mesh(top.build(), deckMat); mTop.receiveShadow = true; mTop.castShadow = false; g.add(mTop);
    const mUnder = new THREE.Mesh(under.build(), underMat); mUnder.castShadow = true; mUnder.receiveShadow = true; g.add(mUnder);
    if (!paint.isEmpty()) { const m = new THREE.Mesh(paint.build(), hazMat); m.receiveShadow = true; g.add(m); }
    if (!seam.isEmpty()) { const m = new THREE.Mesh(seam.build(), paintMaterial(track)); m.receiveShadow = true; g.add(m); }
    track.group.add(g);
    const cd = RAPIER.ColliderDesc.trimesh(new Float32Array(phys.pos), new Uint32Array(phys.idx)).setFriction(1.0).setCollisionGroups(DEFAULT_GROUPS.static);
    const collider = physics.world.createCollider(cd, track.staticBody);
    physics.register(collider, { kind: 'static', material: 'metal', surface: 'metal' });
    return { group: g, top: mTop, collider, r0, r1, a0, da, ring: ringIdx };
  };
  const hazMat = new THREE.MeshStandardMaterial({ map: hazTex, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  track.materials.skyHaz = hazMat;
  const core = makePiece(0, CORE_R, 0, TAU, col(RING_COL[0][0]), 26, 0);
  RINGS.forEach((rg, k) => {
    const off = k * 0.21;
    for (let i = 0; i < rg.n; i++) {
      const s = makePiece(rg.r0, rg.r1, off + i / rg.n * TAU, TAU / rg.n, col(RING_COL[k + 1][i % 2]), 4 + (2 - k) * 4, k + 1);
      s.state = 'solid'; sectors.push(s);
    }
  });
  // core logo: concentric painted rings + a big star
  {
    const lp = new MeshBuilder(), Y = col(0xffd21a), RED = col(0xe8262a), INK = col(0x26283a);
    const ring = (r0, r1, c) => { for (let i = 0; i < 64; i++) { const a = i / 64 * TAU, b = (i + 1) / 64 * TAU; lp.quad(V(Math.cos(b) * r1, 0.022, Math.sin(b) * r1), V(Math.cos(a) * r1, 0.022, Math.sin(a) * r1), V(Math.cos(a) * r0, 0.022, Math.sin(a) * r0), V(Math.cos(b) * r0, 0.022, Math.sin(b) * r0), null, c, V(0, 1, 0)); } };
    ring(16.2, 17.0, RED); ring(12.6, 13.0, INK);
    for (let k = 0; k < 5; k++) { // star points
      const a = k / 5 * TAU - Math.PI / 2, a1 = a + TAU / 10, a2 = a - TAU / 10;
      lp.quad(V(Math.cos(a) * 11, 0.022, Math.sin(a) * 11), V(Math.cos(a) * 11, 0.022, Math.sin(a) * 11), V(Math.cos(a2) * 4.5, 0.022, Math.sin(a2) * 4.5), V(Math.cos(a1) * 4.5, 0.022, Math.sin(a1) * 4.5), null, Y, V(0, 1, 0));
      lp.quad(V(0, 0.022, 0), V(0, 0.022, 0), V(Math.cos(a1) * 4.5, 0.022, Math.sin(a1) * 4.5), V(Math.cos(a2) * 4.5, 0.022, Math.sin(a2) * 4.5), null, Y, V(0, 1, 0));
    }
    ownMesh(track, lp, paintMaterial(track), { name: 'skydeck_logo' });
  }
  // thruster pod under the core (glowing) + support struts
  met.cylinder(0, -SLAB - 34, 0, 5, 1.5, 8, 10, col(0x50565e));
  sets.get('neon').cylinder(0, -SLAB - 37, 0, 4.2, 4.2, 3, 10, col(0x7fe8ff));

  // ---------------------------------------------------------------- centre table-top + spawns + props
  const rampFoot = [];
  const ramp = makeRampBuilder(track, rampFoot);
  ramp(0, 0, 0.5, 9, 10, 1.8, 3.5, 6);
  track.ramps = rampFoot;
  const onRamp = onRampFn(rampFoot), rampH = rampHeightFn(rampFoot);
  const spawnPts = [];
  for (let i = 0; i < 12; i++) { const a = i / 12 * TAU + 0.13; spawnPts.push([Math.cos(a) * 36, Math.sin(a) * 36]); }
  for (let i = 0; i < 12; i++) { const a = (i + 0.5) / 12 * TAU + 0.13; spawnPts.push([Math.cos(a) * 25, Math.sin(a) * 25]); }
  const safety = setSpawns(track, spawnPts, 0, 0, 0.9);
  const { onSpawn, unsafeForBoom } = spawnSafety(safety, { boomR: 12 });
  const EXPLOSIVE = new Set(['boom', 'propane']);
  const addProp = (kind, x, z, yaw = 0) => {
    if (onSpawn(x, z) || onRamp(x, z, 0.6) || Math.hypot(x, z) > R_MAX - 1.5) return null;
    if (EXPLOSIVE.has(kind) && unsafeForBoom(x, z, 22)) kind = kind === 'propane' ? 'barrel' : 'barrel_y';
    return track.props.add(kind, x, 0, z, yaw);
  };
  for (let k = 0; k < 8; k++) { const a = k / 8 * TAU + 0.4; addProp(k % 2 ? 'tires' : 'hay', Math.cos(a) * 14.5, Math.sin(a) * 14.5, -a - Math.PI / 2); }
  for (let k = 0; k < 6; k++) { // explosive barrel clusters on ring 2 / 3 (between the spawn lanes)
    const a = k / 6 * TAU + 0.55, r = k % 2 ? 46 : 31;
    for (let j = 0; j < 4; j++) addProp(j % 2 ? 'boom' : 'barrel_y', Math.cos(a) * r + (j % 2) * 0.9, Math.sin(a) * r + (j >> 1) * 0.9, 0);
  }
  for (let k = 0; k < 10; k++) { const a = rng.next() * TAU, r = rng.range(44, 51); addProp(rng.pick(['wreck', 'junkcar', 'junkcar2', 'junkcar3']), Math.cos(a) * r, Math.sin(a) * r, a + Math.PI / 2); }
  for (let k = 0; k < 40; k++) { const a = rng.next() * TAU, r = rng.range(19, 52); addProp(rng.pick(['cone', 'cone', 'crate', 'pallets', 'tires', 'barrel', 'trash']), Math.cos(a) * r, Math.sin(a) * r, rng.next() * TAU); }
  for (let k = 0; k < 16; k++) { const a = (k + 0.5) / 16 * TAU + 0.42; addProp('jersey', Math.cos(a) * 52.6, Math.sin(a) * 52.6, -a - Math.PI / 2); } // a few low rails on the outer rim

  // ---------------------------------------------------------------- sky decor: cloud sea, floating islands, balloons
  const cloudTex = getTex('cloud');
  const cloudMat = new THREE.MeshBasicMaterial({ map: cloudTex, transparent: true, depthWrite: false, fog: true, side: THREE.DoubleSide, vertexColors: true });
  track.disposables.push(cloudMat);
  const cb = new MeshBuilder();
  const crng = makeRng((track.def.seed || 1) * 17 + 3);
  for (let i = 0; i < 70; i++) { // horizontal puffs far below
    const a = crng.next() * TAU, r = crng.range(40, 520), y = -crng.range(70, 150), s = crng.range(60, 140);
    const x = Math.cos(a) * r, z = Math.sin(a) * r, c = col(0xffffff, crng.range(0.95, 1.1));
    cb.quad(V(x - s, y, z + s * 0.6), V(x + s, y, z + s * 0.6), V(x + s, y, z - s * 0.6), V(x - s, y, z - s * 0.6), [0, 0, 1, 1], c, V(0, 1, 0));
  }
  for (let i = 0; i < 26; i++) { // standing puffs around the horizon at deck height
    const a = crng.next() * TAU, r = crng.range(260, 560), y = crng.range(-60, 30), w = crng.range(70, 160), h = w * 0.5;
    const x = Math.cos(a) * r, z = Math.sin(a) * r, tx = -Math.sin(a), tz = Math.cos(a), c = col(0xffffff);
    cb.quad(V(x - tx * w, y - h, z - tz * w), V(x + tx * w, y - h, z + tz * w), V(x + tx * w, y + h, z + tz * w), V(x - tx * w, y + h, z - tz * w), [0, 0, 1, 1], c);
  }
  { const m = ownMesh(track, cb, cloudMat, { name: 'skydeck_clouds' }); if (m) { m.renderOrder = -5; m.receiveShadow = false; } }
  // floating junk islands (rock cone + grass top + junk), far enough that nobody can reach them
  const grass = sets.get('terrain');
  for (let i = 0; i < 7; i++) {
    const a = i / 7 * TAU + crng.range(-0.2, 0.2), r = crng.range(110, 220), y = crng.range(-35, 25), rad = crng.range(8, 18);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    fl.cylinder(x, y - rad * 1.6, z, rad, 0.5, rad * 1.6, 7, col(0x9a7a58), { capTop: false });
    grass.cylinder(x, y - 0.6, z, rad, rad * 1.02, 0.6, 7, col(0x66c048), { capColor: col(0x6ac84c) });
    for (let k = 0; k < 2; k++) fl.box(x + crng.range(-rad / 2, rad / 2), y + 0.65, z + crng.range(-rad / 2, rad / 2), 1.9, 1.3, 4.2, crng.next() * TAU, { color: col(crng.pick([0x4a8ad0, 0xe0a020, 0xd04848, 0x48b048])) });
  }
  // hot-air balloons (stripy) drifting round the deck
  const bal = new MeshBuilder();
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * TAU + 0.3, r = crng.range(90, 150), y = crng.range(15, 55), x = Math.cos(a) * r, z = Math.sin(a) * r, s = crng.range(6, 9);
    const cs = [[0xff3b5c, 0xffd21a], [0x18a8d8, 0xffffff], [0x22b85a, 0xffd21a], [0x8a3ad0, 0xff9a1a], [0xff6a3a, 0x2a6ad8]][i];
    for (let k = 0; k < 8; k++) bal.sphere(x, y, z, s * (1 - k * 0.002), col(cs[k % 2]), 8, 6);
    bal.box(x, y - s * 1.45, z, 1.6, 1.1, 1.6, 0, { color: col(0x8a5a30) });
  }
  const balMesh = ownMesh(track, bal, track.materials.flat, { name: 'skydeck_balloons', castShadow: false });
  if (balMesh) { balMesh.matrixAutoUpdate = true; let t = 0; track.animated.push((dt) => { t += dt; balMesh.rotation.y = t * 0.012; balMesh.position.y = Math.sin(t * 0.3) * 1.5; }); }

  // ---------------------------------------------------------------- crumble logic
  const order = [];
  const crng2 = makeRng((track.def.seed || 1) + ':crumble');
  for (let k = RINGS.length - 1; k >= 0; k--) {
    const list = sectors.filter((s) => s.ring === k + 1);
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(crng2.next() * (i + 1)); const t = list[i]; list[i] = list[j]; list[j] = t; }
    list.forEach((s, i) => { s.fWarn = PHASES[k][0] + (PHASES[k][1] - PHASES[k][0]) * i / Math.max(1, list.length - 1); order.push(s); });
  }
  const falling = [];
  let warnPulse = 0;
  const removeSector = (s, mode) => {
    s.state = 'gone';
    try { physics.unregister(s.collider); physics.world.removeCollider(s.collider, true); } catch (e) { console.error('[skydeck] remove collider', e); }
    // wake everything resting on it (sleeping props would float in mid-air)
    for (const p of track.props.props) {
      if (p.broken || !p.body) continue;
      const t = p.body.translation();
      if (sectorDist(t.x, t.z, s) < 1.5) { try { p.body.wakeUp(); track.props._activate?.(p); } catch {} }
    }
    s.vy = 0; s.spin = (crng2.next() - 0.5) * 0.6; s.tilt = (crng2.next() - 0.5) * 0.5;
    falling.push(s);
    s.group.position.set(0, 0, 0);
    s.top.material = deckMat;
    const mid = s.a0 + s.da / 2, rm = (s.r0 + s.r1) / 2;
    try { mode?.ctx?.audio?.play?.('impact_heavy', { position: V(Math.cos(mid) * rm, 0, Math.sin(mid) * rm), volume: 1 }); } catch {}
    try { mode?.ctx?.audio?.play?.('crowd_ooh', { volume: 0.6 }); } catch {}
    bus.emit('camera:shake', { intensity: 0.25, duration: 0.5 });
    if (track.ctx?.game?.debug?.a?.stats) console.log(`[skydeck] sector ring${s.ring} @${(mid * 180 / Math.PI).toFixed(0)}° fell at t=${mode?.elapsed?.toFixed(1)}`);
  };
  let lastT = 0;
  /** Called by DerbyMode every fixed step with the derby clock. */
  track.arenaTick = (elapsed, timeLimit, mode, dt = 1 / 60) => {
    const T = Math.max(30, timeLimit || 180);
    warnPulse += dt;
    warnMat.emissiveIntensity = 0.35 + 0.35 * Math.sin(warnPulse * 14);
    for (const s of order) {
      if (s.state === 'gone') continue;
      const tw = s.fWarn * T;
      if (elapsed >= tw + WARN) { removeSector(s, mode); continue; }
      if (elapsed >= tw) {
        if (s.state !== 'warn') {
          s.state = 'warn'; s.top.material = warnMat;
          const mid = s.a0 + s.da / 2, rm = (s.r0 + s.r1) / 2;
          try { mode?.ctx?.audio?.play?.('concrete', { position: V(Math.cos(mid) * rm, 0, Math.sin(mid) * rm), volume: 0.9, pitch: 0.6 }); } catch {}
        }
        const k = (elapsed - tw) / WARN, amp = 0.03 + 0.09 * k;
        s.group.position.set(Math.sin(elapsed * 61 + s.a0 * 7) * amp, Math.sin(elapsed * 47 + s.r0) * amp * 0.6 - k * k * 0.15, Math.cos(elapsed * 53 + s.a0 * 5) * amp);
      }
    }
    lastT = elapsed;
  };
  // sectors falling away (visual only; the collider is already gone)
  track.animated.push((dt) => {
    for (let i = falling.length - 1; i >= 0; i--) {
      const s = falling[i];
      s.vy -= 9.81 * 1.25 * dt;
      s.group.position.y += s.vy * dt;
      const mid = s.a0 + s.da / 2;
      s.group.rotation.x += s.tilt * dt * Math.cos(mid); s.group.rotation.z += s.tilt * dt * Math.sin(mid);
      if (s.group.position.y < -260) { s.group.visible = false; falling.splice(i, 1); }
    }
  });
  void lastT;

  // ---------------------------------------------------------------- nav, path, bounds, minimap, helpers for DerbyMode
  const solidAt = (x, z) => {
    const r = Math.hypot(x, z);
    if (r <= CORE_R) return true;
    if (r > R_MAX) return false;
    for (const s of sectors) if (s.state !== 'gone' && sectorDist(x, z, s) === 0) return true;
    return false;
  };
  /** signed distance to the nearest drop-off (+ = on the deck); warning sectors count as gone unless solidOnly */
  const edgeDist = (x, z, solidOnly = false) => {
    const r = Math.hypot(x, z);
    if (r > R_MAX) return R_MAX - r;
    let d = R_MAX - r;
    for (const s of sectors) {
      if (s.state === 'solid' || (solidOnly && s.state === 'warn')) continue;
      const sd = sectorDist(x, z, s);
      if (sd === 0) return -insideDist(x, z, s);
      if (sd < d) d = sd;
    }
    return d;
  };
  track.derbyNav = {
    kind: 'sky', drop: true, follow: false, center: { x: 0, z: 0 },
    edgeDist,
    clampAim(x, z, out, margin = 7) {
      let ax = x, az = z;
      for (let it = 0; it < 8 && edgeDist(ax, az) < margin; it++) { ax *= 0.8; az *= 0.8; }
      out.x = ax; out.z = az; return out;
    },
    reachable(x0, z0, x1, z1, margin = 2) {
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 3));
      for (let i = 1; i <= n; i++) { const f = i / n; if (edgeDist(x0 + (x1 - x0) * f, z0 + (z1 - z0) * f) < margin) return false; }
      return true;
    },
  };
  track.fallKO = true; track.fallY = SKY_FALL_Y;
  track.isSafeSpawn = (pos) => edgeDist(pos.x, pos.z) > 6 && solidAt(pos.x, pos.z);
  track.extraSpawns = [0, 1, 2, 3, 4, 5].map((k) => { const a = k / 6 * TAU, p = V(Math.cos(a) * 9, 0.9, Math.sin(a) * 9); return { position: p, quaternion: new THREE.Quaternion().setFromUnitVectors(FWD, V(-p.x, 0, -p.z).normalize()) }; });
  track.arenaHeightAt = (x, z) => (solidAt(x, z) ? rampH(x, z) : -50);
  const loop = [];
  for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; loop.push(V(Math.cos(a) * 26, 0, Math.sin(a) * 26)); }
  track.path = new TrackPath(loop, 20);
  track.rights = track.path.samples.map((s) => new THREE.Vector3(-s.tangent.z, 0, s.tangent.x).normalize());
  for (let i = 0; i < 4; i++) {
    const s = track.path.sample(i / 4);
    track.checkpoints.push({ position: s.position.clone(), quaternion: new THREE.Quaternion().setFromUnitVectors(FWD, s.tangent.clone().setY(0).normalize()), width: 24, index: i, t: i / 4 });
  }
  const outline = [];
  for (let i = 0; i < 48; i++) { const a = i / 48 * TAU; outline.push([Math.cos(a) * R_MAX, Math.sin(a) * R_MAX]); }
  track._minimap = { points: outline, bounds: { minX: -R_MAX - 10, maxX: R_MAX + 10, minZ: -R_MAX - 10, maxZ: R_MAX + 10 } };
  track.bounds = { min: V(-900, -380, -900), max: V(900, 400, 900) };
  void core;
}
