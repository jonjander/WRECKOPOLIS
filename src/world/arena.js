// WORLD: "The Scrapbowl" derby arena — oval dirt bowl with banked concrete edges, central kicker ramps,
// junk piles full of destructibles, grandstands with crowds, floodlights and sponsor walls.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { TrackPath } from './Track.js';
import { MeshBuilder, col, shade } from './geom.js';
import { addBillboard } from './buildings.js';
import { atlasCount } from './textures.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FWD = new THREE.Vector3(0, 0, 1);
// FIX-DERBY: ring tire walls are heavy barriers (a 60 kg light prop elsewhere) with an impact hardness between rubber and concrete
const TIRE_BARRIER_MASS = 1400, TIRE_BARRIER_HARDNESS = 0.8;

export async function buildArena(track, rng) {
  const A = 78, B = 56;            // floor ellipse radii
  const BANK = 0.16, BANK_H = 4.2; // bank width (fraction of radius) and height
  const WALL_H = 3.2;
  track.width = 22; track.hw = 11; track.sw = 0;
  const sets = track.sets;
  const fl = sets.get('flat');
  const dirtB = sets.get('dirt');
  const SEG = 96, RINGS = 10;
  const heightAtU = (u) => (u <= 1 ? 0 : u >= 1 + BANK ? BANK_H : BANK_H * Math.pow((u - 1) / BANK, 1.6));
  track.arenaHeightAt = (x, z) => heightAtU(Math.sqrt((x / A) ** 2 + (z / B) ** 2));
  // floor + bank mesh (polar grid)
  const phys = new MeshBuilder();
  const us = [];
  for (let k = 0; k <= RINGS; k++) us.push((k / RINGS));
  for (let k = 1; k <= 6; k++) us.push(1 + BANK * (k / 6));
  const dirtC = col(0xc89a62), bankC = col(0xaaa59c);
  // painted 90s stadium banking: concrete with big colour blocks (keeps the white-hot sunlit bank from blowing out)
  const bankPaint = [col(0xff3b5c), col(0xffc21a), col(0x18a8d8), col(0x8a3ad0), col(0x22b85a)];
  const grid = [];
  for (let j = 0; j < us.length; j++) {
    const row = [];
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      const u = us[j];
      row.push(V(Math.cos(a) * A * u, heightAtU(u), Math.sin(a) * B * u));
    }
    grid.push(row);
  }
  for (let j = 0; j < us.length - 1; j++) for (let i = 0; i < SEG; i++) {
    const p00 = grid[j][i], p01 = grid[j][i + 1], p10 = grid[j + 1][i], p11 = grid[j + 1][i + 1];
    const onBank = us[j] >= 1;
    const tgt = onBank ? fl : dirtB;
    const c = onBank ? ((Math.floor(i / 2) % 2) ? bankC : col(0xe8262a)) : dirtC;
    if (onBank && j === RINGS) tgt.quad(p00, p01, p11, p10, null, (Math.floor(i / 2) % 2) ? col(0x2a6ad8) : col(0xffd21a));
    else if (onBank && j < us.length - 2) {
      const blk = Math.floor(i / 6);
      const painted = blk % 3 === 0 && j > RINGS + 1 && j < us.length - 3;
      const bc = painted ? bankPaint[(blk / 3) % bankPaint.length | 0] : (i % 2) ? bankC : shade(bankC, 0.93);
      tgt.quad(p00, p01, p11, p10, null, shade(bc, 1 - ((i * 7 + j * 3) % 5) * 0.02));
    }
    else if (onBank) tgt.quad(p00, p01, p11, p10, null, c);
    else tgt.quad(p00, p01, p11, p10, null, shade(c, 0.95 + ((i + j) % 2) * 0.05));
    const base = phys.pos.length / 3;
    for (const p of [p00, p01, p10, p11]) phys.pos.push(p.x, p.y, p.z);
    phys.idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  }
  // fix dirt uvs: planar
  const db = sets.get('dirt');
  for (let k = 0; k < db.pos.length / 3; k++) { db.uv[k * 2] = db.pos[k * 3] / 10; db.uv[k * 2 + 1] = db.pos[k * 3 + 2] / 10; }
  track._trimesh(phys, 'dirt', 'concrete', 0.95);
  // outer ground (parking lot / grass) as one big box collider + quad
  const G = 400;
  const gr = sets.get('terrain');
  gr.quad(V(-G, -0.02, G), V(G, -0.02, G), V(G, -0.02, -G), V(-G, -0.02, -G), [0, 0, G / 3, G / 3], col(0x78c050), V(0, 1, 0));
  const gc = RAPIER.ColliderDesc.cuboid(G, 0.5, G).setTranslation(0, -0.52, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static);
  track.ctx.physics.register(track.ctx.physics.world.createCollider(gc, track.staticBody), { kind: 'static', material: 'concrete', surface: 'grass' });
  // wall ring: concrete with sponsor band, colliders
  const uW = 1 + BANK;
  const sp = sets.get('sponsors');
  for (let i = 0; i < SEG; i++) {
    const a0 = (i / SEG) * Math.PI * 2, a1 = ((i + 1) / SEG) * Math.PI * 2;
    const p0 = V(Math.cos(a0) * A * uW, BANK_H, Math.sin(a0) * B * uW), p1 = V(Math.cos(a1) * A * uW, BANK_H, Math.sin(a1) * B * uW);
    // inner face (facing center): sponsor band + top
    const q = [p0, p1, V(p1.x, BANK_H + WALL_H, p1.z), V(p0.x, BANK_H + WALL_H, p0.z)];
    sp.quad(q[0], q[1], q[2], q[3], [i * 0.25, 0, i * 0.25 + 0.25, 1], [1, 1, 1]);
    const o0 = V(p0.x * 1.012, 0, p0.z * 1.012), o1 = V(p1.x * 1.012, 0, p1.z * 1.012);
    fl.quad(V(p0.x, BANK_H + WALL_H, p0.z), V(p1.x, BANK_H + WALL_H, p1.z), V(o1.x, BANK_H + WALL_H, o1.z), V(o0.x, BANK_H + WALL_H, o0.z), null, col(0xe8e4dc));
    fl.quad(V(o1.x, -0.5, o1.z), V(o0.x, -0.5, o0.z), V(o0.x, BANK_H + WALL_H, o0.z), V(o1.x, BANK_H + WALL_H, o1.z), null, col(0xc8c4bc));
    const mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2, len = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);
    track._staticBox(mx * 1.01, BANK_H + 1.5, mz * 1.01, 0.6, 4.5, len / 2 + 0.3, yaw, 'concrete');
  }
  // central ramps: two big kickers facing the centre, two small ones, and a centre table-top.
  // FIX-DERBY (owner): every ramp can be driven onto from the SIDES (and from behind): the old vertical hazard walls are now
  // sloped flanks (FLANK_DEG) and a sloped back (BACK_DEG, or a mirrored down-ramp for the table-top). The collider is built
  // from exactly the same faces as the visual. Footprints (rampFoot) keep props off the slopes.
  const FLANK_DEG = 21, BACK_DEG = 22; // (back was 27°: steeper than the car nose chamfer, see Car.js CCD notes)
  const FLANK = 1 / Math.tan(FLANK_DEG * Math.PI / 180), BACKR = 1 / Math.tan(BACK_DEG * Math.PI / 180);
  const rampFoot = [];
  /** Kicker / table-top. Local frame: +z = up the incline; w wide, incline + flat top = l long, h high; backRun = length of
   *  the back slope (default: BACK_DEG). Returns the footprint {cx, cz, cs, sn, xr, z0, z1} (local box incl. flanks). */
  const ramp = (cx, cz, yaw, w, l, h, flatTop = 0, backRun = null) => {
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const T = (lx, ly, lz) => V(cx + lx * cs + lz * sn, ly, cz - lx * sn + lz * cs);
    const hw = w / 2, sx = h * FLANK, zf = -l / 2, zk = l / 2 - Math.max(flatTop, 0.05), zb = l / 2, zz = zb + (backRun ?? h * BACKR);
    const P = {
      f0: T(-hw, 0, zf), f1: T(hw, 0, zf), k0: T(-hw, h, zk), k1: T(hw, h, zk), b0: T(-hw, h, zb), b1: T(hw, h, zb),
      gk0: T(-hw - sx, 0, zk), gk1: T(hw + sx, 0, zk), gb0: T(-hw - sx, 0, zb), gb1: T(hw + sx, 0, zb), gz0: T(-hw, 0, zz), gz1: T(hw, 0, zz),
    };
    const inner = T(0, h * 0.25, (zf + zb) / 2);
    const wood = sets.get('wood'), hz = sets.get('hazard');
    const pb = new MeshBuilder();
    const _n = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
    // one planar face (3 or 4 points), wound so its normal points out of the ramp; same face goes into the collider
    const face = (set, pts, uv, color) => {
      const [p0, p1, p2, p3 = p2] = pts;
      _a.subVectors(p2, p0); _b.subVectors(p3, p1); _n.crossVectors(_a, _b);
      _c.copy(p0).add(p1).add(p2).add(p3).multiplyScalar(0.25).sub(inner);
      const q = _n.dot(_c) >= 0 ? [p0, p1, p2, p3] : [p3, p2, p1, p0];
      set.quad(q[0], q[1], q[2], q[3], uv, color);
      const base = pb.pos.length / 3;
      for (const p of pts) pb.pos.push(p.x, p.y, p.z);
      if (pts.length === 4) pb.idx.push(base, base + 1, base + 2, base, base + 2, base + 3, base, base + 2, base + 1, base, base + 3, base + 2);
      else pb.idx.push(base, base + 1, base + 2, base, base + 2, base + 1);
    };
    const sideUv = [0, 0, (zz - zf) / 2, h / 2], white = [1, 1, 1];
    face(wood, [P.f1, P.f0, P.k0, P.k1], [0, 0, w / 2, (zk - zf) / 2], col(0xf0d8b0));       // incline
    face(wood, [P.k0, P.k1, P.b1, P.b0], [0, 0, w / 2, (zb - zk) / 2 + 0.01], col(0xe8c898)); // flat top
    face(hz, [P.f0, P.gk0, P.k0], sideUv, white);                                             // flanks along the incline
    face(hz, [P.f1, P.k1, P.gk1], sideUv, white);
    face(hz, [P.k0, P.gk0, P.gb0, P.b0], sideUv, white);                                      // flanks along the flat top
    face(hz, [P.k1, P.b1, P.gb1, P.gk1], sideUv, white);
    const backSet = backRun ? wood : hz;                                                       // table-top: wooden down-ramp
    face(backSet, [P.b0, P.b1, P.gz1, P.gz0], backRun ? [0, 0, w / 2, (zz - zb) / 2] : [0, 0, w / 2, h / 2], backRun ? col(0xf0d8b0) : white);
    face(hz, [P.b0, P.gb0, P.gz0], sideUv, white);                                            // back corners
    face(hz, [P.b1, P.gz1, P.gb1], sideUv, white);
    track._trimesh(pb, 'metal', 'wood', 0.9);
    const fp = { cx, cz, cs, sn, xr: hw + sx, z0: zf, z1: zz, h, hw, ztop: (zk + zb) / 2 };
    rampFoot.push(fp);
    return fp;
  };
  track.ramps = rampFoot; // (tests / AI: footprints of the drivable ramps)
  /** true if (x,z) lies on a ramp footprint grown by `margin` m */
  const onRamp = (x, z, margin = 0) => rampFoot.some((f) => {
    const dx = x - f.cx, dz = z - f.cz, lx = dx * f.cs - dz * f.sn, lz = dx * f.sn + dz * f.cs;
    return Math.abs(lx) < f.xr + margin && lz > f.z0 - margin && lz < f.z1 + margin;
  });
  const kickers = [
    ramp(-30, 0, Math.PI / 2, 8, 12, 2.6, 2),
    ramp(30, 0, -Math.PI / 2, 8, 12, 2.6, 2),
    ramp(0, -26, 0, 7, 10, 2.0, 0),
    ramp(0, 26, Math.PI, 7, 10, 2.0, 0),
  ];
  // centre table-top (x -12 .. 6): 7 m up, 4 m flat, 7 m down, flanks both sides
  ramp(-6.5, 0, Math.PI / 2, 10, 11, 2.2, 4, 7);
  // ---- spawn safety: no explosives near the spawn ring or in the lane in front of each slot (they used to chain-react
  // in the first seconds and flip half the field); no props at all on top of a spawn slot
  const spawnXZ = [];
  for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2, u = i % 2 ? 0.84 : 0.74; spawnXZ.push([Math.cos(a) * A * u, Math.sin(a) * B * u]); }
  const EXPLOSIVE = new Set(['boom', 'propane']);
  const unsafeForBoom = (x, z, laneLen = 32) => {
    for (const [sx, sz] of spawnXZ) {
      const dx = x - sx, dz = z - sz;
      if (dx * dx + dz * dz < 14 * 14) return true;
      const L = Math.hypot(sx, sz) || 1, fx = -sx / L, fz = -sz / L;
      const along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      if (along > 0 && along < laneLen && lat < 3.4) return true;
    }
    return false;
  };
  const onSpawn = (x, z) => spawnXZ.some(([sx, sz]) => (x - sx) ** 2 + (z - sz) ** 2 < 4.5 * 4.5);
  const addProp = (kind, x, y, z, yaw) => {
    if (onSpawn(x, z) || onRamp(x, z, 0.8)) return null; // (props would sit inside the sloped ramps)
    if (EXPLOSIVE.has(kind) && unsafeForBoom(x, z)) kind = kind === 'propane' ? 'barrel' : 'barrel_y';
    return track.props.add(kind, x, y, z, yaw);
  };
  // junk piles (props!) around the bowl
  const piles = [[-50, -28], [50, 28], [-48, 30], [48, -30], [0, -44], [0, 44], [-62, 0], [62, 0]];
  for (const [px, pz] of piles) {
    for (let k = 0; k < 30; k++) {
      const a = rng.next() * Math.PI * 2, r = rng.range(0.5, 7.5);
      const kind = rng.pick(['tires', 'tires', 'barrel', 'barrel_y', 'boom', 'boom', 'crate', 'tirewall', 'pallets', 'propane', 'cone']);
      addProp(kind, px + Math.cos(a) * r, 0, pz + Math.sin(a) * r, rng.next() * 6.28);
    }
    addProp(rng.pick(['wreck', 'junkcar', 'junkcar2', 'junkcar3']), px + rng.range(-3, 3), 0, pz + rng.range(-3, 3), rng.next() * 6.28);
  }
  // tire walls lining the bank foot. FIX-DERBY: these are BARRIERS, not one-way light props — a heavy two-way body (the car
  // thuds into it and shoves it a little instead of flinging it untouched), with its own hardness; Car.js rates a hit on a
  // `barrier` prop like a wall hit in derby. (The junk-pile tire walls stay light.) Per-prop type copy: PROP_TYPES unchanged.
  let barrierType = null;
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    if (i % 4 === 0) continue;
    const x = Math.cos(a) * A * 0.97, z = Math.sin(a) * B * 0.97;
    const p = track.props.add('tirewall', x, 0, z, -a + Math.PI / 2);
    if (p) {
      if (!barrierType) barrierType = { ...p.type, mass: TIRE_BARRIER_MASS };
      p.type = barrierType; p.hardness = TIRE_BARRIER_HARDNESS; p.barrier = true;
    }
  }
  // cones scattered
  for (let k = 0; k < 90; k++) { const a = rng.next() * Math.PI * 2, u = rng.range(0.25, 0.85); const x = Math.cos(a) * A * u, z = Math.sin(a) * B * u; if (!onRamp(x, z, 0.5)) track.props.add('cone', x, 0, z, 0); }
  // explosive barrel rows guarding the kicker ramps (in front of the incline) + crate walls behind the back slope
  [[-30, 0, Math.PI / 2], [30, 0, -Math.PI / 2], [0, -26, 0], [0, 26, Math.PI]].forEach(([cx, cz, yaw], i) => {
    const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    for (let k = -3; k <= 3; k++) addProp(k % 2 ? 'boom' : 'barrel_y', cx - fx * 9 + rx * k * 0.9, 0, cz - fz * 9 + rz * k * 0.9, 0);
    const back = kickers[i].z1 + 1.6;
    for (let k = -2; k <= 2; k++) { track.props.add('crate', cx + fx * back + rx * k * 1.15, 0, cz + fz * back + rz * k * 1.15, yaw); }
  });
  // hay bale chicane + potties + stands near the walls for comedy
  for (let k = 0; k < 24; k++) { const a = (k / 24) * Math.PI * 2 + 0.13; addProp(rng.pick(['hay', 'potty', 'stand', 'pallets', 'propane', 'trash', 'gnome']), Math.cos(a) * A * 0.9, 0, Math.sin(a) * B * 0.9, -a); }
  // chain-reaction spots further in (mid-fight territory around the centre ramps): red-barrel pyramids with a propane core,
  // only where no spawn lane reaches (deterministic, no rng)
  {
    const chosen = [];
    for (let ring = 12; ring <= 36 && chosen.length < 5; ring += 3) {
      for (let k = 0; k < 36 && chosen.length < 5; k++) {
        const a = (k / 36) * Math.PI * 2 + ring * 0.37;
        const x = Math.cos(a) * ring * (A / B), z = Math.sin(a) * ring;
        if (onRamp(x, z, 6)) continue; // keep the ramps (incl. their sloped flanks) and their run-ups clear
        let ok = true;
        for (let dx = -2; dx <= 2 && ok; dx += 2) for (let dz = -2; dz <= 2 && ok; dz += 2) if (unsafeForBoom(x + dx, z + dz, 24)) ok = false;
        if (!ok || chosen.some(([cx, cz]) => (cx - x) ** 2 + (cz - z) ** 2 < 18 * 18)) continue;
        chosen.push([x, z]);
      }
    }
    for (const [x, z] of chosen) {
      for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; track.props.add('boom', x + Math.cos(a) * 1.0, 0, z + Math.sin(a) * 1.0, a); }
      track.props.add('propane', x, 0, z, 0);
      for (let k = 0; k < 4; k++) { const a = k / 4 * Math.PI * 2 + 0.4; track.props.add(k % 2 ? 'barrel_y' : 'boom', x + Math.cos(a) * 2.1, 0, z + Math.sin(a) * 2.1, a); }
    }
    track.boomSpots = chosen.map(([x, z]) => new THREE.Vector3(x, 0, z));
    if (track.ctx?.game?.debug?.a?.stats || !chosen.length) console.log('[world] scrapbowl inner chain-reaction spots: ' + chosen.map(([x, z]) => x.toFixed(0) + ',' + z.toFixed(0)).join(' '));
  }
  // grandstands outside the wall
  const crowd = sets.get('crowd');
  const standSeg = 24;
  for (let i = 0; i < standSeg; i++) {
    if (i % 6 === 0) continue; // gaps for entrances
    const a0 = (i / standSeg) * Math.PI * 2, a1 = ((i + 1) / standSeg) * Math.PI * 2;
    for (let tier = 0; tier < 7; tier++) {
      const u = uW * 1.03 + tier * 0.035;
      const y = BANK_H + WALL_H - 1 + tier * 1.4;
      const p0 = V(Math.cos(a0) * A * u, y, Math.sin(a0) * B * u), p1 = V(Math.cos(a1) * A * u, y, Math.sin(a1) * B * u);
      const u2 = u + 0.035;
      const q0 = V(Math.cos(a0) * A * u2, y, Math.sin(a0) * B * u2), q1 = V(Math.cos(a1) * A * u2, y, Math.sin(a1) * B * u2);
      fl.quad(p0, p1, q1, q0, null, col(tier % 2 ? 0x3a6ad8 : 0x2a58c0));
      // riser with crowd
      const len = p0.distanceTo(p1);
      crowd.quad(V(q1.x, y, q1.z), V(q0.x, y, q0.z), V(q0.x, y + 1.4, q0.z), V(q1.x, y + 1.4, q1.z), [0, 0, len / 6, 1], [1, 1, 1]);
    }
    // back wall of the stand
    const u3 = uW * 1.03 + 7 * 0.035;
    const b0 = V(Math.cos(a0) * A * u3, 0, Math.sin(a0) * B * u3), b1 = V(Math.cos(a1) * A * u3, 0, Math.sin(a1) * B * u3);
    fl.quad(b0, b1, V(b1.x, BANK_H + WALL_H + 9, b1.z), V(b0.x, BANK_H + WALL_H + 9, b0.z), null, col(0xd8d4cc));
    fl.quad(b1, b0, V(b0.x, BANK_H + WALL_H + 9, b0.z), V(b1.x, BANK_H + WALL_H + 9, b1.z), null, col(0xe8e4dc));
    // roof
    const r0 = V(Math.cos(a0) * A * uW * 1.05, BANK_H + WALL_H + 11, Math.sin(a0) * B * uW * 1.05), r1 = V(Math.cos(a1) * A * uW * 1.05, BANK_H + WALL_H + 11, Math.sin(a1) * B * uW * 1.05);
    const r2 = V(b1.x * 1.01, BANK_H + WALL_H + 10, b1.z * 1.01), r3 = V(b0.x * 1.01, BANK_H + WALL_H + 10, b0.z * 1.01);
    fl.quad(r1, r0, r3, r2, null, col(i % 2 ? 0xf0f0f0 : 0xe0281e));
    fl.quad(r0, r1, r2, r3, null, col(0xc0c0c0));
    // flags on the roof
    const m = V((r0.x + r1.x) / 2, r0.y, (r0.z + r1.z) / 2);
    sets.get('metal').box(m.x, m.y + 2, m.z, 0.12, 4, 0.12, 0, { color: col(0xe0e0e0) });
    fl.box(m.x + 0.8, m.y + 3.4, m.z, 1.6, 1.0, 0.05, a0, { color: col(rng.pick([0xff2a2a, 0xffd21a, 0x2a8aff, 0x2ad06a, 0xff7a1a])) });
  }
  // floodlight towers
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + k * Math.PI / 2;
    const x = Math.cos(a) * A * 1.5, z = Math.sin(a) * B * 1.55;
    const met = sets.get('metal');
    met.box(x, 15, z, 1.0, 30, 1.0, 0, { color: col(0xb8bec6) });
    met.box(x, 30.5, z, 6, 3, 1, -a + Math.PI / 2, { color: col(0x50565e) });
    sets.get('neon').box(x - Math.cos(a) * 0.55, 30.5, z - Math.sin(a) * 0.55, 5.6, 2.6, 0.1, -a + Math.PI / 2, { color: col(0xfffbe8) });
  }
  // sponsor billboards behind stands
  const nb = atlasCount('billboards');
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.26;
    const x = Math.cos(a) * A * 1.75, z = Math.sin(a) * B * 1.8;
    addBillboard(track, V(x, 0, z), Math.atan2(-x, -z), k % nb, 16, 14);
  }
  // start banner arch over the entrance at angle 0
  const ban = sets.get('banner');
  const ex = A * (uW + 0.02);
  ban.quad(V(ex, BANK_H + WALL_H + 2, 9), V(ex, BANK_H + WALL_H + 2, -9), V(ex, BANK_H + WALL_H + 4.2, -9), V(ex, BANK_H + WALL_H + 4.2, 9), [0, 0, 1, 1], [1, 1, 1]);
  // AI wander path (ellipse) + checkpoints + spawn ring
  const pts = [];
  for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; pts.push(V(Math.cos(a) * A * 0.66, 0, Math.sin(a) * B * 0.66)); }
  track.path = new TrackPath(pts, 22);
  track.rights = track.path.samples.map((s) => new THREE.Vector3(-s.tangent.z, 0, s.tangent.x).normalize());
  for (let i = 0; i < 4; i++) {
    const s = track.path.sample(i / 4);
    track.checkpoints.push({ position: s.position.clone(), quaternion: new THREE.Quaternion().setFromUnitVectors(FWD, s.tangent.clone().setY(0).normalize()), width: 26, index: i, t: i / 4 });
  }
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const u = i % 2 ? 0.84 : 0.74;
    const pos = V(Math.cos(a) * A * u, 0.9, Math.sin(a) * B * u);
    const dir = V(-pos.x, 0, -pos.z).normalize();
    track.spawnPoints.push({ position: pos, quaternion: new THREE.Quaternion().setFromUnitVectors(FWD, dir) });
  }
  // place props at proper heights (floor is flat 0 inside, so only bank ones adjust)
  for (const p of track.props.props) p.y = track.arenaHeightAt(p.x, p.z);
  track.bounds = { min: V(-A * 2.2, -25, -B * 2.4), max: V(A * 2.2, 200, B * 2.4) };
}
