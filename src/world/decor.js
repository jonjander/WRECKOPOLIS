// WORLD: theme decoration for circuits — buildings, sidewalk furniture, destructible clusters, billboards, landmarks.
// Everything is placed deterministically from the track rng (identical on every peer).
import * as THREE from 'three';
import { addBuilding, addBillboard, addHouse, addContainerStack, addCrane, addStaticTree, TINTS } from './buildings.js';
import { atlasCount, atlasUV, makeLabelTexture } from './textures.js';
import { col, shade, MeshBuilder } from './geom.js';
import { forestLandmarks, decorateForest } from './forest.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/** Occupancy grid (2D) for footprint overlap tests. */
class Occupancy {
  constructor(cell = 3) { this.cell = cell; this.set = new Set(); }
  key(gx, gz) { return gx * 100003 + gz; }
  cellsOf(corners, fn) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const c of corners) { minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x); minZ = Math.min(minZ, c.z); maxZ = Math.max(maxZ, c.z); }
    const cs = this.cell;
    for (let gx = Math.floor(minX / cs); gx <= Math.floor(maxX / cs); gx++) for (let gz = Math.floor(minZ / cs); gz <= Math.floor(maxZ / cs); gz++) {
      const px = (gx + 0.5) * cs, pz = (gz + 0.5) * cs;
      if (pointInQuad(px, pz, corners)) { if (fn(this.key(gx, gz)) === false) return false; }
    }
    return true;
  }
  free(corners) { return this.cellsOf(corners, (k) => !this.set.has(k)); }
  mark(corners) { this.cellsOf(corners, (k) => { this.set.add(k); }); }
}
function pointInQuad(px, pz, c) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4];
    const cr = (b.x - a.x) * (pz - a.z) - (b.z - a.z) * (px - a.x);
    if (cr !== 0) { const s = Math.sign(cr); if (sign === 0) sign = s; else if (s !== sign) return false; }
  }
  return true;
}
function footprint(x, z, yaw, w, d, pad = 0) {
  const cs = Math.cos(yaw), sn = Math.sin(yaw), hw = w / 2 + pad, hd = d / 2 + pad;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([lx, lz]) => ({ x: x + lx * cs + lz * sn, z: z - lx * sn + lz * cs }));
}

const THEMES = {
  downtown: {
    rows: [{ setback: 1.2, wMin: 12, wMax: 28, dMin: 14, dMax: 24, hMin: 10, hMax: 32, shop: 0.85 }, { setback: 26, wMin: 16, wMax: 32, dMin: 16, dMax: 28, hMin: 28, hMax: 90, shop: 0 }],
    styles: [['brick', 3], ['stucco', 2], ['concrete', 2], ['panel', 1], ['office', 2]],
    filler: { hMin: 30, hMax: 120, step: 34, styles: [['office', 4], ['concrete', 2], ['panel', 2], ['brick', 1]] },
    // sparse filler only — contextual props come from placeContextClusters / intersections / landmarks
    sidewalk: ['trash', 'planter', 'newsbox', 'tree'],
    lampEvery: 24,
    clusters: [
      ['busstop', 'bench', 'trash', 'newsbox'],
      ['stand', 'planter', 'bench', 'trash'],
      ['phone', 'newsbox', 'trash'],
      ['hydrant', 'trash', 'planter'],
      ['mailbox', 'trash', 'newsbox'],
      ['bench', 'planter', 'tree'],
    ],
  },
  suburb: {
    houses: true,
    sidewalk: ['trash', 'tree', 'bench'],
    lampEvery: 34,
    clusters: [
      ['mailbox', 'mailbox', 'trash', 'gnome'],
      ['bench', 'trash', 'tree'],
      ['hydrant', 'trash'],
      ['mailbox', 'gnome', 'ball'],
      ['tree', 'planter', 'bench'],
    ],
  },
  industrial: {
    rows: [{ setback: 2, wMin: 24, wMax: 48, dMin: 20, dMax: 34, hMin: 9, hMax: 16, shop: 0, style: 'warehouse' }],
    styles: [['warehouse', 5], ['concrete', 1]],
    filler: { hMin: 8, hMax: 18, step: 46, styles: [['warehouse', 6], ['concrete', 1], ['brick', 1]] },
    sidewalk: ['barrel', 'cone', 'tires'],
    lampEvery: 30,
    clusters: [
      ['crate', 'crate', 'pallets', 'barrel'],
      ['dumpster', 'trash', 'pallets'],
      ['boom', 'barrel_y', 'propane', 'cone'],
      ['forklift', 'crate', 'pallets', 'tires'],
      ['barrel', 'barrel_y', 'tires', 'cone'],
    ],
  },
  beach: {
    rows: [{ setback: 1.5, wMin: 10, wMax: 20, dMin: 10, dMax: 16, hMin: 6, hMax: 14, shop: 0.9 }],
    styles: [['stucco', 5], ['panel', 1]],
    sidewalk: ['trash', 'newsbox'],
    lampEvery: 30,
    clusters: [
      ['bench', 'ball', 'trash'],
      ['stand', 'bench', 'potty'],
      ['palm', 'bench', 'ball'],
      ['newsbox', 'trash', 'bench'],
      ['ball', 'ball', 'trash', 'stand'],
    ],
  },
  // FIX-FOREST: gravel shoulders with reflector posts, trail signs, saplings, firewood, hay (src/world/forest.js)
  forest: {
    sidewalk: ['sapling', 'stump', 'hay'],
    lampEvery: 18, lampKind: 'marker',
    clusters: [
      ['trailsign', 'bench', 'cooler'],
      ['picnic', 'cooler', 'woodpile', 'sapling'],
      ['hay', 'roundbale', 'crate'],
      ['woodpile', 'stump', 'sapling'],
      ['bench', 'sapling', 'cooler'],
    ],
  },
};

function pickWeighted(rng, list) {
  let t = 0; for (const [, w] of list) t += w;
  let r = rng.next() * t;
  for (const [v, w] of list) { r -= w; if (r <= 0) return v; }
  return list[0][0];
}

export function decorateTrack(track, rng) {
  const theme = track.def.theme;
  const L = track.def.layout;
  const cfg = THEMES[theme] || THEMES.downtown;
  const occ = new Occupancy(3);
  track.occupancy = occ;
  const P = track.path, S = P.samples, n = S.length;
  // reserve road corridor in occupancy
  for (let i = 0; i < n; i += 2) {
    const s = S[i];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    const off = Math.max(track.barrierOffset.L[i], track.barrierOffset.R[i]) + 1;
    occ.mark(footprint(s.position.x, s.position.z, yaw, off * 2, 6));
  }
  for (const sc of track.shortcuts || []) {
    for (let k = 0; k < sc.pts.length - 1; k += 2) {
      const a = sc.pts[k], b = sc.pts[k + 1];
      occ.mark(footprint(a.x, a.z, Math.atan2(b.x - a.x, b.z - a.z), sc.width + (sc.style === 'alley' ? 0.8 : 8), 5));
    }
  }
  const ctx = { track, rng, occ, cfg, theme };
  if (L.water) setupWater(ctx);
  placeStartGrandstand(ctx);
  reserveSideStreets(ctx);
  if (cfg.houses) placeHouses(ctx);
  else if (cfg.rows) for (const row of cfg.rows) placeRow(ctx, row);
  placeAlleyBuildings(ctx);
  if (cfg.filler) placeFiller(ctx);
  if (L.landmarks) for (const lm of L.landmarks) placeLandmark(ctx, lm);
  if (theme === 'forest') forestLandmarks(ctx); // FIX-FOREST: bridges, lumber mill, campsite, covered bridge, waterfall ...
  placeSidewalkFurniture(ctx);
  placeShortcutProps(ctx);
  placeCornerClusters(ctx);
  placeJumpObstacles(ctx);
  placeLandmarkPropClusters(ctx);
  placeRunoffs(ctx);
  placeBillboards(ctx);
  placeCrosswalks(ctx);
  if (theme === 'industrial') placeDocks(ctx);
  if (theme === 'suburb') { placeSuburbExtras(ctx); placeSuburbTrees(ctx); }
  if (theme === 'beach') placeBeachExtras(ctx);
  if (theme === 'forest') decorateForest(ctx); // FIX-FOREST: trail crossings, forest props, trees + undergrowth (last: fills free space)
}

// ------------------------------------------------------------------------------------------------ helpers
function sideFrame(track, i, sg, offset) {
  const S = track.path.samples, s = S[i], r = track.rights[i];
  const x = s.position.x + r.x * sg * offset, z = s.position.z + r.z * sg * offset;
  // local +z facing the road
  const fx = -r.x * sg, fz = -r.z * sg;
  return { x, z, yaw: Math.atan2(fx, fz), y: s.position.y, fx, fz };
}

function validFootprint(track, corners, minDist) {
  if (track.waterMask) for (const c of corners) if (track.waterMask(c.x, c.z) || track.waterMask(c.x * 0.5 + corners[0].x * 0.5, c.z * 0.5 + corners[0].z * 0.5)) return false;
  for (const c of corners) {
    const rc = track.roadCoords(c.x, c.z);
    if (!rc) return false;
    const bo = Math.max(track.barrierOffset.L[rc.i], track.barrierOffset.R[rc.i]);
    if (rc.d < Math.max(minDist, bo + 0.8)) return false;
  }
  // edge midpoints too
  for (let k = 0; k < 4; k++) {
    const a = corners[k], b = corners[(k + 1) % 4];
    const rc = track.roadCoords((a.x + b.x) / 2, (a.z + b.z) / 2);
    if (!rc) return false;
    const bo = Math.max(track.barrierOffset.L[rc.i], track.barrierOffset.R[rc.i]);
    if (rc.d < Math.max(minDist, bo + 0.8)) return false;
  }
  return true;
}

function groundRange(track, corners) {
  let lo = Infinity, hi = -Infinity;
  for (const c of corners) { const h = track.groundHeightAt(c.x, c.z); lo = Math.min(lo, h); hi = Math.max(hi, h); }
  return { lo, hi };
}

function tintFor(rng, style) {
  if (style === 'brick') return rng.pick(TINTS.brick);
  if (style === 'office') return rng.pick(TINTS.glass);
  if (style === 'warehouse') return rng.pick(TINTS.industrial);
  if (style === 'stucco') return rng.pick(TINTS.pastel);
  return rng.pick(TINTS.downtown);
}

let signCursor = 0;
function placeRow(ctx, row) {
  const { track, rng, occ, cfg } = ctx;
  const P = track.path, n = P.samples.length, total = P.length;
  const signs = atlasCount('signs');
  for (const sg of [-1, 1]) {
    const side = sg < 0 ? 'L' : 'R';
    let s = rng.range(0, 10);
    while (s < total) {
      let w = Math.round(rng.range(row.wMin, row.wMax) / 4) * 4;
      const d = rng.range(row.dMin, row.dMax);
      const i = Math.floor(((s + w / 2) / total) * n) % n;
      const off = track.barrierOffset[side][i] + row.setback + d / 2;
      const f = sideFrame(track, i, sg, off);
      let ok = false;
      for (let tries = 0; tries < 3 && !ok; tries++) {
        const fp = footprint(f.x, f.z, f.yaw, w, d);
        if (validFootprint(track, fp, track.hw + track.sw + 1) && occ.free(fp)) {
          ok = true;
          occ.mark(fp);
          const gr = groundRange(track, fp);
          const style = row.style || pickWeighted(rng, cfg.styles);
          const h = Math.round(rng.range(row.hMin, row.hMax) / 3.5) * 3.5 + 0.2;
          const front = track.groundHeightAt(f.x + f.fx * d / 2, f.z + f.fz * d / 2);
          const shop = rng.chance(row.shop || 0) && style !== 'office' && style !== 'warehouse';
          addBuilding(track, {
            x: f.x, z: f.z, y: Math.max(gr.lo, front - 0.1), yBase: gr.lo, yaw: f.yaw, w, d, h, style, tint: tintFor(rng, style), rng,
            shop, signIndex: shop ? (signCursor++ % signs) : null, setback: h > 30 && rng.chance(0.5),
            billboard: !shop && h < 30 && rng.chance(0.18) ? rng.int(0, atlasCount('billboards') - 1) : null,
            graffiti: rng.chance(0.3) ? rng.int(0, atlasCount('graffiti') - 1) : null,
            roofSign: (shop || h >= 30) && h >= 14 && rng.chance(0.3) ? rng.int(0, signs - 1) : null,
          });
        } else { w = Math.max(8, w - 4); }
      }
      s += w + rng.range(0.5, 3);
    }
  }
}

function placeFiller(ctx) {
  const { track, rng, occ, cfg } = ctx;
  const F = cfg.filler, f = track.field;
  const step = F.step;
  const x0 = f.x0, z0 = f.z0, x1 = f.x0 + f.nx * f.cell, z1 = f.z0 + f.nz * f.cell;
  for (let x = x0 + step; x < x1 - step; x += step) for (let z = z0 + step; z < z1 - step; z += step) {
    const px = x + rng.range(-5, 5), pz = z + rng.range(-5, 5);
    const rc = track.roadCoords(px, pz);
    if (!rc || rc.d < Math.max(track.barrierOffset.L[rc.i], track.barrierOffset.R[rc.i]) + 6) continue;
    const s = track.path.samples[rc.i];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z) + (rng.chance(0.5) ? 0 : Math.PI / 2);
    const w = Math.round(rng.range(16, 28) / 4) * 4, d = rng.range(16, 28);
    const fp = footprint(px, pz, yaw, w, d);
    if (!validFootprint(track, fp, track.hw + track.sw + 2)) continue;
    if (track.waterMask && fp.some((c) => track.waterMask(c.x, c.z))) continue;
    if (!occ.free(fp)) continue;
    occ.mark(fp);
    const gr = groundRange(track, fp);
    const style = pickWeighted(rng, F.styles);
    const farK = THREE.MathUtils.clamp((rc.d - 50) / 120, 0, 1);
    const h = Math.round(rng.range(F.hMin, F.hMax) * (0.6 + farK * 0.6) / 3.5) * 3.5;
    addBuilding(track, { x: px, z: pz, y: gr.lo, yBase: gr.lo, yaw, w, d, h, style, tint: tintFor(rng, style), rng, shop: false, signIndex: null, setback: rng.chance(0.5), billboard: null, graffiti: null });
  }
}

function placeHouses(ctx) {
  const { track, rng, occ } = ctx;
  const P = track.path, n = P.samples.length, total = P.length;
  const roofs = [0xc0392b, 0x8a4a2a, 0x5a6a7a, 0x3a5a8a, 0x6a3a2a, 0x2a6a4a];
  for (const sg of [-1, 1]) {
    const side = sg < 0 ? 'L' : 'R';
    let s = rng.range(0, 12);
    while (s < total) {
      const lot = rng.range(24, 32);
      const i = Math.floor(((s + lot / 2) / total) * n) % n;
      const w = rng.range(10, 14), d = rng.range(9, 12);
      const garage = rng.chance(0.6);
      const off = track.barrierOffset[side][i] + 1.5 + d / 2;
      const f = sideFrame(track, i, sg, off);
      // shift house so garage fits within lot
      const fp = footprint(f.x, f.z, f.yaw, w + (garage ? 13 : 2), d + 2);
      if (validFootprint(track, fp, track.hw + track.sw + 1) && occ.free(fp)) {
        occ.mark(fp);
        const gr = groundRange(track, fp);
        addHouse(track, { x: f.x, z: f.z, y: gr.lo + 0.1, yBase: gr.lo, yaw: f.yaw, w, d, floors: rng.chance(0.5) ? 2 : 1, tint: rng.pick(TINTS.house), roofColor: rng.pick(roofs), rng, garage });
        // backyard trees
        const back = sideFrame(track, i, sg, off + d / 2 + 6);
        if (rng.chance(0.8)) addStaticTree(track, back.x + rng.range(-5, 5), track.groundHeightAt(back.x, back.z), back.z + rng.range(-5, 5), rng, rng.chance(0.3) ? 'pine' : 'round');
      }
      s += lot;
    }
  }
  // second ring of houses (scenery) + trees
  const f = track.field;
  for (let k = 0; k < 900; k++) {
    const x = f.x0 + rng.next() * f.nx * f.cell, z = f.z0 + rng.next() * f.nz * f.cell;
    const rc = track.roadCoords(x, z);
    if (!rc || rc.d < track.barrierOffset.L[rc.i] + 18 || rc.d > 230) continue;
    if (rng.chance(0.5)) {
      const s = track.path.samples[rc.i];
      const yaw = Math.atan2(s.tangent.x, s.tangent.z) + (rc.lat > 0 ? -Math.PI / 2 : Math.PI / 2);
      const w = rng.range(10, 14), d = rng.range(9, 12);
      const fp = footprint(x, z, yaw, w + 2, d + 2);
      if (!occ.free(fp)) continue;
      occ.mark(fp);
      const gr = groundRange(track, fp);
      addHouse(track, { x, z, y: gr.lo + 0.1, yBase: gr.lo, yaw, w, d, floors: rng.chance(0.5) ? 2 : 1, tint: rng.pick(TINTS.house), roofColor: rng.pick(roofs), rng, garage: false });
    } else {
      const fp = footprint(x, z, 0, 4, 4);
      if (!occ.free(fp)) continue;
      addStaticTree(track, x, track.groundHeightAt(x, z), z, rng, rng.chance(0.35) ? 'pine' : 'round');
    }
  }
}

function placeSuburbTrees(ctx) {
  const { track, rng, occ } = ctx;
  const f = track.field;
  for (let k = 0; k < 900; k++) {
    const x = f.x0 + rng.next() * f.nx * f.cell, z = f.z0 + rng.next() * f.nz * f.cell;
    const rc = track.roadCoords(x, z);
    if (!rc || rc.d < track.barrierOffset.L[rc.i] + 6 || rc.d > 210) continue;
    const fp = footprint(x, z, 0, 4, 4);
    if (!occ.free(fp)) continue;
    occ.mark(fp);
    addStaticTree(track, x, track.groundHeightAt(x, z), z, rng, rng.chance(0.3) ? 'pine' : 'round');
  }
}

// ------------------------------------------------------------------------------------------------ props
function propAt(track, kind, x, z, yaw) {
  const y = track.groundHeightAt(x, z);
  // skip slopes (jump ramps, hills): upright props would start intersecting the ground and topple on wake-up
  const sx = track.groundHeightAt(x + 1, z) - track.groundHeightAt(x - 1, z), sz = track.groundHeightAt(x, z + 1) - track.groundHeightAt(x, z - 1);
  if (Math.abs(sx) > 0.22 || Math.abs(sz) > 0.22) return null;
  return track.props.add(kind, x, y, z, yaw);
}

function placeSidewalkFurniture(ctx) {
  const { track, rng, cfg } = ctx;
  const S = track.path.samples, n = S.length, total = track.path.length;
  const hw = track.hw, sw = track.sw;
  const ds = total / n;
  // lamps stay evenly spaced (street grid rhythm)
  for (const sg of [-1, 1]) {
    const lampKind = cfg.lampKind || (ctx.theme === 'beach' ? 'palm' : 'lamp');
    for (let s = rng.range(0, 10); s < total; s += cfg.lampEvery) {
      const i = Math.floor(s / ds) % n;
      if (S[i].curvature > 0.03) continue;
      const f = sideFrame(track, i, sg, hw + sw - 0.6);
      propAt(track, lampKind, f.x, f.z, f.yaw);
    }
  }
  placeIntersectionProps(ctx);
  placeContextClusters(ctx);
  // sparse filler only — keeps sidewalks from looking empty without re-uniforming everything
  const pool = cfg.sidewalk || [];
  if (!pool.length) return;
  for (const sg of [-1, 1]) {
    for (let s = rng.range(8, 18); s < total; s += rng.range(14, 28)) {
      const i = Math.floor(s / ds) % n;
      if (S[i].curvature > 0.02) continue;
      const kind = rng.pick(pool);
      const inner = kind === 'tree' || kind === 'planter' || kind === 'palm' || kind === 'picnic';
      const off = inner ? hw + sw - 1.4 : hw + rng.range(1.2, Math.max(1.4, sw - 1.0));
      const f = sideFrame(track, i, sg, off);
      propAt(track, kind, f.x, f.z, f.yaw + rng.range(-0.3, 0.3));
    }
  }
}

/** Road signs + hydrants clustered at mid-block intersections (crosswalks). */
function placeIntersectionProps(ctx) {
  const { track, rng } = ctx;
  if (ctx.theme === 'forest' || ctx.theme === 'industrial') return;
  const hw = track.hw, n = track.path.samples.length;
  for (const i of crossingIndices(track)) {
    for (const sg of [-1, 1]) {
      // approach signs a few metres before the crosswalk
      const a = sideFrame(track, (i - 6 + n) % n, sg, hw + 1.1);
      propAt(track, 'sign', a.x, a.z, a.yaw + rng.range(-0.1, 0.1));
      const b = sideFrame(track, (i + 5 + n) % n, sg, hw + 1.1);
      if (rng.chance(0.55)) propAt(track, 'sign', b.x, b.z, b.yaw + Math.PI + rng.range(-0.1, 0.1));
      // hydrant / trash on the corner curb
      const c = sideFrame(track, (i + sg * 2 + n) % n, sg, hw + track.sw - 0.9);
      propAt(track, rng.chance(0.6) ? 'hydrant' : 'trash', c.x, c.z, c.yaw);
    }
  }
}

/** Burst clusters of related props — bus stop kits, mailbox pairs, crate stacks, etc. */
function placeContextClusters(ctx) {
  const { track, rng, cfg } = ctx;
  const recipes = cfg.clusters;
  if (!recipes || !recipes.length) return;
  const S = track.path.samples, n = S.length, total = track.path.length;
  const hw = track.hw, sw = track.sw, ds = total / n;
  for (const sg of [-1, 1]) {
    for (let s = rng.range(12, 28); s < total; s += rng.range(38, 62)) {
      const i0 = Math.floor(s / ds) % n;
      if (S[i0].curvature > 0.018) continue;
      if (track.jumps.some((j) => S[i0].t > j.t0 - 0.02 && S[i0].t < j.t1 + 0.02)) continue;
      const recipe = rng.pick(recipes);
      const baseOff = hw + rng.range(1.3, Math.max(1.6, sw - 0.8));
      for (let k = 0; k < recipe.length; k++) {
        const kind = recipe[k];
        const i = (i0 + k * 2 + (k % 2)) % n;
        const latJitter = (k % 2 ? 0.55 : 0) + rng.range(-0.25, 0.35);
        const inner = kind === 'tree' || kind === 'planter' || kind === 'busstop' || kind === 'phone'
          || kind === 'dumpster' || kind === 'forklift' || kind === 'palm' || kind === 'picnic';
        const off = (inner ? hw + sw - 1.3 : baseOff) + latJitter;
        const f = sideFrame(track, i, sg, off);
        let yaw = f.yaw;
        if (kind === 'bench' || kind === 'busstop' || kind === 'stand' || kind === 'picnic') yaw = f.yaw;
        else if (kind === 'mailbox' || kind === 'sign') yaw = f.yaw + rng.range(-0.15, 0.15);
        else yaw = f.yaw + rng.range(-0.35, 0.35);
        propAt(track, kind, f.x, f.z, yaw);
      }
    }
  }
}

/** Extra props tied to layout landmarks (mailboxes by houses already; fences at construction, park kits, etc.). */
function placeLandmarkPropClusters(ctx) {
  const { track, rng } = ctx;
  const L = track.def.layout, S = track.path.samples, n = S.length;
  for (const lm of L.landmarks || []) {
    if (lm.t == null) continue;
    const i = Math.floor(lm.t * n) % n;
    const sg = lm.side === 'L' ? -1 : lm.side === 'R' ? 1 : rng.sign();
    const side = sg < 0 ? 'L' : 'R';
    if (lm.kind === 'construction') {
      // plywood / wood fences ringing the works + cone approaches
      for (let k = -18; k <= 18; k += 2) {
        const j = (i + k + n) % n;
        const extra = track.barrierOffset[side][j] - (track.hw + track.sw);
        if (extra < 3) continue;
        const f = sideFrame(track, j, sg, track.hw + track.sw + 0.4);
        if (Math.abs(k) > 12 || k % 4 === 0) propAt(track, 'woodfence', f.x, f.z, f.yaw);
        if (Math.abs(k) <= 14 && k % 3 === 0) {
          const c = sideFrame(track, j, sg, track.hw - 1.0);
          propAt(track, 'cone', c.x, c.z, 0);
        }
      }
    } else if (lm.kind === 'park') {
      for (let k = -16; k <= 16; k += 3) {
        const j = (i + k + n) % n;
        const f = sideFrame(track, j, sg, track.barrierOffset[side][j] + rng.range(2, 8));
        propAt(track, rng.pick(['tree', 'tree', 'bench', 'planter', 'trash', 'lamp', 'ball', 'gnome']), f.x, f.z, f.yaw + rng.range(-0.4, 0.4));
      }
    } else if (lm.kind === 'gasstation' || lm.kind === 'stripmall') {
      for (let k = -8; k <= 8; k += 4) {
        const j = (i + k + n) % n;
        const f = sideFrame(track, j, sg, track.hw + track.sw - 0.7);
        propAt(track, rng.pick(['trash', 'newsbox', 'cart', 'planter']), f.x, f.z, f.yaw);
      }
    } else if (lm.kind === 'garage') {
      for (let k = -6; k <= 6; k += 3) {
        const j = (i + k + n) % n;
        const f = sideFrame(track, j, sg, track.hw + 1.2);
        propAt(track, rng.pick(['sign', 'cone', 'barrier']), f.x, f.z, f.yaw);
      }
    }
  }
}

/** Junk piles under elevated jump spans so kickers read as jumps over obstacles. */
function placeJumpObstacles(ctx) {
  const { track, rng } = ctx;
  const S = track.path.samples, n = S.length, hw = track.hw;
  const theme = ctx.theme;
  const piles = theme === 'industrial' ? ['crate', 'pallets', 'barrel', 'dumpster', 'tires', 'boom', 'junkcar2']
    : theme === 'suburb' ? ['hay', 'crate', 'junkcar', 'pallets', 'cone', 'woodfence', 'boom']
    : theme === 'beach' ? ['crate', 'ball', 'barrel_y', 'pallets', 'potty', 'boom']
    : theme === 'forest' ? ['woodpile', 'hay', 'roundbale', 'crate', 'boom', 'sapling']
    : ['crate', 'pallets', 'junkcar', 'barrel', 'tires', 'boom', 'dumpster'];
  for (const j of track.jumps || []) {
    const iTop = Math.floor(j.tTop * n) % n;
    const i0 = Math.floor(j.t0 * n) % n;
    const i1 = Math.floor(j.t1 * n) % n;
    // under/beside the elevated deck on both sides
    for (const sg of [-1, 1]) {
      for (let k = 4; k < Math.floor((((j.t1 - j.t0) + 1) % 1) * n) - 4; k += 3) {
        const i = (i0 + k + n) % n;
        const side = sg < 0 ? 'L' : 'R';
        const bo = track.barrierOffset[side][i];
        const lat = hw + track.sw + rng.range(1.5, Math.max(2.5, bo - hw - track.sw - 1));
        const f = sideFrame(track, i, sg, lat);
        // only where the road is raised enough to clear the pile
        if (S[i].position.y - track.groundHeightAt(f.x, f.z) < 1.6) continue;
        propAt(track, rng.pick(piles), f.x, f.z, rng.next() * 6.28);
      }
      // denser "obstacle" knot at the apex
      for (let k = 0; k < 5; k++) {
        const a = k * 1.2, r = 1.1 + (k % 3) * 0.7;
        const f = sideFrame(track, iTop, sg, hw + track.sw + 3);
        propAt(track, piles[k % piles.length], f.x + Math.cos(a) * r, f.z + Math.sin(a) * r, rng.next() * 6);
      }
    }
    void i1;
  }
}

function placeAlleyBuildings(ctx) {
  const { track, rng, occ } = ctx;
  for (const sc of track.shortcuts || []) {
    if (sc.style !== 'alley') continue;
    const pts = sc.pts, m = pts.length;
    for (const sg of [-1, 1]) {
      for (let k = 4; k < m - 4;) {
        const w = Math.round(rng.range(12, 20) / 4) * 4, dd = rng.range(12, 18);
        const kk = Math.min(m - 2, k + Math.round(w / 4));
        const a = pts[kk], b = pts[Math.min(m - 1, kk + 1)];
        const tx = b.x - a.x, tz = b.z - a.z, tl = Math.hypot(tx, tz) || 1;
        const rx = -tz / tl * sg, rz = tx / tl * sg;
        const off = sc.width / 2 + 0.6 + dd / 2;
        const x = a.x + rx * off, z = a.z + rz * off;
        const yaw = Math.atan2(-rx, -rz);
        const fp = footprint(x, z, yaw, w, dd);
        if (validFootprint(track, fp, track.hw + track.sw + 2) && occ.free(fp)) {
          occ.mark(fp);
          const gr = groundRange(track, fp);
          const style = rng.pick(['brick', 'brick', 'stucco', 'panel']);
          addBuilding(track, { x, z, y: gr.lo, yBase: gr.lo, yaw, w, d: dd, h: Math.round(rng.range(10, 30) / 3.5) * 3.5, style, tint: tintFor(rng, style), rng, shop: false, signIndex: null, setback: false, billboard: null, graffiti: rng.chance(0.5) ? rng.int(0, atlasCount('graffiti') - 1) : null });
        }
        k += Math.max(2, Math.round(w / 2));
      }
    }
  }
}

function placeShortcutProps(ctx) {
  const { track, rng } = ctx;
  for (const sc of track.shortcuts || []) {
    const alley = sc.style === 'alley';
    const kinds = sc.style === 'warehouse' || sc.style === 'tunnel'
      ? ['crate', 'crate', 'crate', 'pallets', 'pallets', 'barrel', 'barrel_y', 'boom', 'boom', 'propane', 'tires']
      : sc.style === 'park'
        ? ['tree', 'bench', 'planter', 'trash', 'ball', 'gnome', 'lamp', 'tree', 'hay']
        : alley ? ['dumpster', 'trash', 'trash', 'crate', 'crate', 'boom', 'cart', 'pallets', 'newsbox', 'tires', 'propane']
          : ['cone', 'cone', 'barrier', 'pallets', 'hay', 'boom', 'propane', 'potty', 'crate', 'tires'];
    const pts = sc.pts, m = pts.length;
    const step = sc.style === 'park' ? rng.int(3, 5) : rng.int(2, 4);
    for (let k = 10; k < m - 10; k += step) {
      const a = pts[k], b = pts[Math.min(m - 1, k + 1)];
      const tx = b.x - a.x, tz = b.z - a.z, tl = Math.hypot(tx, tz) || 1;
      const rx = -tz / tl, rz = tx / tl;
      // park detours: keep the driving lane clear, props on the shoulders
      const lat = sc.style === 'park'
        ? (rng.chance(0.5) ? 1 : -1) * (sc.width / 2 - rng.range(0.8, 1.6))
        : rng.range(-sc.width / 2 + 1.2, sc.width / 2 - 1.2);
      const kind = rng.pick(kinds);
      // keep the jump ramp clear
      if (sc.def.jump) { const f = k / (m - 1); if (f > sc.def.jump.at - 0.06 && f < sc.def.jump.at + 0.25) continue; }
      const x = a.x + rx * lat, z = a.z + rz * lat;
      track.props.add(kind, x, a.y, z, Math.atan2(tx, tz) + (kind === 'dumpster' ? Math.PI / 2 : rng.range(-0.4, 0.4)));
    }
    // construction fence segments across the entries (smash through!)
    if (sc.style === 'construction') {
      for (const k of [8, m - 9]) {
        const a = pts[k], b = pts[Math.min(m - 1, k + 1)];
        const tx = b.x - a.x, tz = b.z - a.z, tl = Math.hypot(tx, tz) || 1;
        const rx = -tz / tl, rz = tx / tl;
        for (let l = -sc.width / 2 + 1.5; l <= sc.width / 2 - 1.5; l += 3) track.props.add('woodfence', a.x + rx * l, a.y, a.z + rz * l, Math.atan2(rx, rz));
        // fence runs along the approach outside the gap
        for (let l = -sc.width / 2 - 4; l <= sc.width / 2 + 4; l += 3) {
          if (Math.abs(l) < sc.width / 2 - 0.5) continue;
          track.props.add('woodfence', a.x + rx * l, a.y, a.z + rz * l, Math.atan2(rx, rz));
        }
      }
    }
  }
}

function placeCornerClusters(ctx) {
  const { track, rng } = ctx;
  const P = track.path, S = P.samples, n = S.length;
  const hw = track.hw;
  // find corner apexes (curvature local maxima)
  const apex = [];
  for (let i = 0; i < n; i++) {
    const c = S[i].curvature;
    if (c < 0.014) continue;
    let isMax = true;
    for (let k = -12; k <= 12; k++) if (S[(i + k + n) % n].curvature > c) { isMax = false; break; }
    if (isMax && (!apex.length || i - apex[apex.length - 1] > 20)) apex.push(i);
  }
  for (const i of apex) {
    const turnRight = S[i].curvatureSigned > 0;
    const outer = turnRight ? -1 : 1; // outer side sign
    // tire stacks + explosive barrels on the outer sidewalk past the apex
    for (let k = -14; k <= 22; k += 3) {
      const j = (i + k + n) % n;
      const f = sideFrame(track, j, outer, hw + track.sw - 1.1);
      propAt(track, rng.chance(0.75) ? (ctx.theme === 'forest' ? 'hay' : 'tires') : 'tirewall', f.x, f.z, f.yaw);
    }
    // a little explosive party
    const j0 = (i + 6) % n;
    const base = sideFrame(track, j0, outer, hw + 2.2);
    const kinds = ['boom', 'boom', 'barrel', 'boom', 'barrel_y', 'propane', 'crate', 'crate'];
    for (let k = 0; k < kinds.length; k++) {
      const a = k * 2.4, r = 0.7 + (k % 3) * 0.75;
      propAt(track, kinds[k], base.x + Math.cos(a) * r, base.z + Math.sin(a) * r, rng.next() * 6);
    }
    // corner-exit JUNK WALL on the outer edge: stacked crates / pallets / barrels / boxes right where a wide line goes,
    // so every corner invites you to plow through something (two staggered rows, some stacked two high)
    {
      const theme = track.def?.theme;
      const junk = theme === 'beach' ? ['crate', 'ball', 'barrel_y', 'crate', 'stand', 'trash', 'ball']
        : theme === 'suburb' ? ['crate', 'hay', 'trash', 'crate', 'mailbox', 'gnome', 'pallets']
        : theme === 'industrial' ? ['crate', 'pallets', 'barrel', 'barrel_g', 'crate', 'pallets', 'barrel']
        : theme === 'forest' ? ['woodpile', 'hay', 'crate', 'sapling', 'pallets', 'cooler', 'hay']
        : ['crate', 'trash', 'newsbox', 'crate', 'pallets', 'barrel', 'cart'];
      for (let k = 10; k <= 30; k += 2) {
        const j = (i + k + n) % n;
        const f = sideFrame(track, j, outer, hw + 0.9);
        const kind = junk[(k / 2 + (rng.next() * 3 | 0)) % junk.length];
        propAt(track, kind, f.x, f.z, f.yaw + rng.range(-0.4, 0.4));
        if (rng.chance(0.55)) { const g = sideFrame(track, j, outer, hw + 2.1); propAt(track, rng.chance(0.25) ? 'boom' : junk[(k + 3) % junk.length], g.x, g.z, rng.next() * 6); }
      }
      // every other corner: a proper red-barrel pyramid for chain reactions
      if (apex.indexOf(i) % 2 === 0) {
        const pb = sideFrame(track, (i + 18) % n, outer, hw + 3.4);
        const tx = -pb.fz, tz = pb.fx; // along the road
        for (let a = -2; a <= 2; a++) propAt(track, a === 0 ? 'propane' : 'boom', pb.x + tx * a * 0.95, pb.z + tz * a * 0.95, rng.next() * 6);
        for (let a = -1; a <= 1; a++) propAt(track, 'boom', pb.x + tx * (a * 0.95 + 0.45) - pb.fx * 0.95, pb.z + tz * (a * 0.95 + 0.45) - pb.fz * 0.95, rng.next() * 6);
      }
    }
    // cones lining the inner apex on the road edge
    const inner = -outer;
    for (let k = -10; k <= 10; k += 2) {
      const j = (i + k + n) % n;
      const f = sideFrame(track, j, inner, hw - 0.6);
      propAt(track, 'cone', f.x, f.z, 0);
    }
  }
  // SPECTACULAR chain-reaction spots: at the exits of the two corners with the longest run-up, a double wall of red
  // barrels with propane cores right on the asphalt edge where a wide line ends -> big multi-barrel chain + shockwave
  {
    const runUp = apex.map((i) => { let k = 1; while (k < 400 && S[(i - k + n) % n].curvature < 0.01) k++; return { i, k }; }).sort((a, b) => b.k - a.k);
    let placed = 0;
    for (const { i } of runUp) {
      if (placed >= 2) break;
      const t = S[i].t;
      if (track.jumps.some((j) => t > j.t0 - 0.03 && t < j.t1 + 0.03)) continue;
      if (track._nearShortcut && track._nearShortcut(S[i].position.x, S[i].position.z, 40)) continue;
      const outer = S[i].curvatureSigned > 0 ? -1 : 1;
      for (let k = 0; k < 7; k++) {
        const j = (i + 10 + k) % n;
        for (const [lat, kind] of [[hw - 1.1, k === 3 ? 'propane' : 'boom'], [hw - 0.1, 'boom'], [hw + 1.0, k % 3 === 1 ? 'propane' : 'boom']]) {
          const f = sideFrame(track, j, outer, lat);
          propAt(track, kind, f.x, f.z, rng.next() * 6);
        }
      }
      placed++;
    }
  }
  // road works chicane on long straights: barriers + cones + crates in one lane, fences on the verge
  let last = -999;
  for (let i = 0; i < n; i += 6) {
    if (i - last < 160) continue;
    let straight = true;
    for (let k = 0; k < 40; k++) if (S[(i + k) % n].curvature > 0.006) { straight = false; break; }
    if (!straight || i < 60 || i > n - 40) continue;
    last = i;
    const sg = rng.sign();
    const fenceKind = ctx.theme === 'suburb' ? 'picket' : 'woodfence';
    for (let k = 0; k < 18; k += 2) {
      const j = (i + k) % n;
      const f = sideFrame(track, j, sg, hw - 2.2);
      propAt(track, k % 4 === 0 ? 'barrier' : 'cone', f.x, f.z, f.yaw + Math.PI / 2);
      // fence / picket cluster on the sidewalk beside the works
      const verge = sideFrame(track, j, sg, hw + track.sw - 0.5);
      if (k % 2 === 0) propAt(track, fenceKind, verge.x, verge.z, verge.yaw);
      if (k === 0 || k === 16) propAt(track, 'sign', verge.x + verge.fx * 0.4, verge.z + verge.fz * 0.4, verge.yaw);
    }
    const c = sideFrame(track, (i + 9) % n, sg, hw - 4.0);
    propAt(track, 'crate', c.x, c.z, rng.next());
    propAt(track, 'pallets', c.x + 1.3, c.z + 0.4, rng.next());
    propAt(track, 'boom', c.x - 1.0, c.z - 1.0, 0);
    propAt(track, 'potty', c.x - 2.2, c.z + 1.4, rng.next());
  }
}

function placeRunoffs(ctx) {
  const { track, rng, theme } = ctx;
  const P = track.path, S = P.samples, n = S.length;
  const fenceKind = theme === 'suburb' ? 'picket' : 'woodfence';
  for (const r of track.runoffs || []) {
    const sides = r.side === 'both' ? [-1, 1] : [r.side === 'L' ? -1 : 1];
    const i0 = Math.floor(r.t0 * n), len = Math.floor((((r.t1 - r.t0) + 1) % 1) * n);
    for (const sg of sides) {
      const side = sg < 0 ? 'L' : 'R';
      // fence line at the normal barrier distance
      for (let k = 4; k < len - 4; k += 1) {
        const i = (i0 + k) % n;
        const extra = track.barrierOffset[side][i] - (track.hw + track.sw);
        if (extra < 4) continue;
        if (k % 2) continue;
        const f = sideFrame(track, i, sg, track.hw + track.sw + 0.2);
        propAt(track, fenceKind, f.x, f.z, f.yaw);
      }
      // lot contents
      const lotKinds = theme === 'suburb' ? ['gnome', 'gnome', 'trash', 'hay', 'cart', 'junkcar', 'ball', 'stand', 'potty']
        : theme === 'industrial' ? ['crate', 'pallets', 'barrel', 'boom', 'propane', 'junkcar2', 'tires', 'dumpster', 'forklift']
          : theme === 'forest' ? ['woodpile', 'hay', 'roundbale', 'sapling', 'sapling', 'boom', 'crate', 'outhouse', 'picnic', 'junkcar', 'cooler', 'propane']
          : ['junkcar', 'junkcar2', 'junkcar3', 'dumpster', 'crate', 'boom', 'cart', 'potty', 'stand', 'tires'];
      for (let k = 6; k < len - 6; k += 4) {
        const i = (i0 + k) % n;
        const extra = track.barrierOffset[side][i] - (track.hw + track.sw);
        if (extra < 8) continue;
        const f = sideFrame(track, i, sg, track.hw + track.sw + rng.range(3, extra - 2));
        propAt(track, rng.pick(lotKinds), f.x, f.z, rng.next() * 6.28);
      }
    }
  }
}

function placeBillboards(ctx) {
  const { track, rng } = ctx;
  const P = track.path, S = P.samples, n = S.length, total = P.length;
  const count = atlasCount('billboards');
  let k = 0;
  for (let s = 80; s < total - 40; s += rng.range(150, 230)) {
    const i = Math.floor((s / total) * n);
    const sg = rng.sign();
    const side = sg < 0 ? 'L' : 'R';
    const f = sideFrame(track, i, sg, track.barrierOffset[side][i] + 2.5);
    const fp = footprint(f.x, f.z, f.yaw, 14, 2);
    if (!track.occupancy.free(fp)) continue;
    track.occupancy.mark(fp);
    addBillboard(track, V(f.x, track.groundHeightAt(f.x, f.z), f.z), f.yaw, (k++) % count, 13, 5.5);
  }
}

/** Grandstand full of fans next to the start/finish line (reserves its footprint before buildings are placed). */
function placeStartGrandstand(ctx) {
  const { track, rng, occ } = ctx;
  const P = track.path, S = P.samples, n = S.length;
  const len = 44, tiers = 7, depth = tiers * 1.5 + 2;
  const iC = (n - Math.round(12 / (P.length / n))) % n; // just before the line
  const s = S[iC], tg = s.tangent;
  for (const sg of [1, -1]) {
    const side = sg < 0 ? 'L' : 'R';
    const off = track.barrierOffset[side][iC] + 1.2;
    const r = track.rights[iC];
    const bx = s.position.x + r.x * sg * off, bz = s.position.z + r.z * sg * off;
    const cx = bx + r.x * sg * depth / 2, cz = bz + r.z * sg * depth / 2;
    const yaw = Math.atan2(r.x * sg, r.z * sg);
    const fp = footprint(cx, cz, yaw, len, depth);
    if (track.waterMask && fp.some((c) => track.waterMask(c.x, c.z))) continue;
    occ.mark(fp);
    const gy = groundRange(track, fp).lo;
    const fl = track.sets.get('flat'), crowd = track.sets.get('crowd'), met = track.sets.get('metal');
    const P0 = (lat, out, y) => V(bx + tg.x * lat + r.x * sg * out, y, bz + tg.z * lat + r.z * sg * out);
    for (let k = 0; k < tiers; k++) {
      const out0 = 1 + k * 1.5, out1 = out0 + 1.5, y = gy + 0.6 + k * 1.1;
      // riser with crowd (faces the road), then the tier floor
      const a = P0(-len / 2, out0, y), b = P0(len / 2, out0, y), c = P0(len / 2, out0, y + 1.1), e = P0(-len / 2, out0, y + 1.1);
      crowd.quad(a, b, c, e, [0, 0, len / 6, 1], [1, 1, 1]);
      const f0 = P0(-len / 2, out0, y + 1.1), f1 = P0(len / 2, out0, y + 1.1), f2 = P0(len / 2, out1, y + 1.1), f3 = P0(-len / 2, out1, y + 1.1);
      if (sg > 0) fl.quad(f1, f0, f3, f2, null, col(k % 2 ? 0x2a58c0 : 0xe0281e)); else fl.quad(f0, f1, f2, f3, null, col(k % 2 ? 0x2a58c0 : 0xe0281e));
    }
    // back wall, side walls, roof on posts
    const backOut = 1 + tiers * 1.5, topY = gy + 0.6 + tiers * 1.1 + 1.1;
    const w0 = P0(-len / 2, backOut, gy - 0.5), w1 = P0(len / 2, backOut, gy - 0.5);
    fl.quad(w0, w1, V(w1.x, topY + 4, w1.z), V(w0.x, topY + 4, w0.z), null, col(0xe8e4dc));
    fl.quad(w1, w0, V(w0.x, topY + 4, w0.z), V(w1.x, topY + 4, w1.z), null, col(0xd8d4cc));
    for (const lat of [-len / 2, len / 2]) {
      const q0 = P0(lat, 1, gy - 0.5), q1 = P0(lat, backOut, gy - 0.5);
      fl.quad(q0, q1, V(q1.x, topY, q1.z), V(q0.x, gy + 0.6, q0.z), null, col(0xd0ccc4));
      fl.quad(q1, q0, V(q0.x, gy + 0.6, q0.z), V(q1.x, topY, q1.z), null, col(0xd0ccc4));
    }
    const rf = [P0(-len / 2 - 1, -0.5, topY + 3.2), P0(len / 2 + 1, -0.5, topY + 3.2), P0(len / 2 + 1, backOut + 0.5, topY + 4.2), P0(-len / 2 - 1, backOut + 0.5, topY + 4.2)];
    if (sg > 0) { fl.quad(rf[1], rf[0], rf[3], rf[2], null, col(0xffd21a)); fl.quad(rf[0], rf[1], rf[2], rf[3], null, col(0xf4f4f4)); }
    else { fl.quad(rf[0], rf[1], rf[2], rf[3], null, col(0xffd21a)); fl.quad(rf[1], rf[0], rf[3], rf[2], null, col(0xf4f4f4)); }
    for (let lat = -len / 2; lat <= len / 2 + 0.1; lat += len / 4) {
      const p = P0(lat, 0.2, 0);
      met.box(p.x, (gy + topY + 3.2) / 2, p.z, 0.3, topY + 3.2 - gy, 0.3, yaw, { color: col(0xe0e0e0) });
      fl.box(p.x, topY + 4.4, p.z, 0.06, 1.4, 1.8, yaw + Math.PI / 2, { color: col(rng.pick([0xff2a2a, 0xffd21a, 0x2a8aff, 0x2ad06a, 0xff7a1a])) });
    }
    track._staticBox(cx, gy + 4, cz, len / 2, 4.5, depth / 2, yaw, 'concrete');
    break;
  }
}

/** Sample indices of mid-block intersections (crosswalk + traffic lights + closed-off side streets). */
export function crossingIndices(track) {
  if (track._crossings) return track._crossings;
  const S = track.path.samples, n = S.length, out = [];
  let last = -999;
  for (let i = 30; i < n - 30; i += 4) {
    if (i - last < 110) continue;
    let straight = true;
    for (let k = -8; k <= 8; k++) if (S[(i + k + n) % n].curvature > 0.006) { straight = false; break; }
    if (!straight) continue;
    const t = i / n;
    if (track.jumps.some((j) => t > j.t0 - 0.02 && t < j.t1 + 0.02)) continue;
    if (track._nearShortcut && track._nearShortcut(S[i].position.x, S[i].position.z, 30)) continue;
    last = i; out.push(i);
  }
  track._crossings = out;
  return out;
}

/** Side streets at each crossing: carve a corridor in the building rows and pave a closed-off street stub (visual). */
function reserveSideStreets(ctx) {
  const { track, occ } = ctx;
  if (ctx.theme === 'industrial' || ctx.theme === 'suburb' || ctx.theme === 'forest') return;
  const S = track.path.samples;
  const lot = track.sets.get('roadPlain'), side = track.sets.get('sidewalk');
  const up = new THREE.Vector3(0, 1, 0);
  for (const i of crossingIndices(track)) {
    const s = S[i], r = track.rights[i], tg = s.tangent;
    for (const sg of [-1, 1]) {
      const sideK = sg < 0 ? 'L' : 'R';
      const b0 = track.barrierOffset[sideK][i] + 0.9, len = 70, W = 10, SW = 3;
      const cx = s.position.x + r.x * sg * (b0 + len / 2), cz = s.position.z + r.z * sg * (b0 + len / 2);
      const yaw = Math.atan2(r.x * sg, r.z * sg);
      occ.mark(footprint(cx, cz, yaw, W + SW * 2 + 1, len));
      for (let k = 0; k < len; k += 5) {
        const pt = (lat, along) => {
          const x = s.position.x + r.x * sg * along + tg.x * lat, z = s.position.z + r.z * sg * along + tg.z * lat;
          return new THREE.Vector3(x, track.groundHeightAt(x, z) + 0.06, z);
        };
        const a0 = b0 + k, a1 = b0 + k + 5;
        const q = (l0, l1, set, c, lift) => {
          const p0 = pt(l0, a0), p1 = pt(l1, a0), p2 = pt(l1, a1), p3 = pt(l0, a1);
          for (const p of [p0, p1, p2, p3]) p.y += lift;
          if (sg < 0) set.quad(p0, p1, p2, p3, [l0 / 8, a0 / 8, l1 / 8, a1 / 8], c, up); else set.quad(p1, p0, p3, p2, [l1 / 8, a0 / 8, l0 / 8, a1 / 8], c, up);
        };
        q(-W / 2, W / 2, lot, [1, 1, 1], 0);
        q(-W / 2 - SW, -W / 2, side, col(0xf0ece4), 0.12);
        q(W / 2, W / 2 + SW, side, col(0xf0ece4), 0.12);
      }
    }
  }
}

function placeCrosswalks(ctx) {
  const { track, rng } = ctx;
  if (ctx.theme === 'industrial' || ctx.theme === 'forest') return; // forest: trail crossings (forest.js)
  const P = track.path, S = P.samples, n = S.length, hw = track.hw;
  const dec = track.sets.get('decal');
  for (const i of crossingIndices(track)) {
    const s = S[i], r = track.rights[i], tg = s.tangent, p = s.position;
    const w = 2.6, y = p.y + 0.025;
    const q = (a, b) => V(p.x + r.x * a + tg.x * b, y, p.z + r.z * a + tg.z * b);
    dec.quad(q(-hw, -w), q(hw, -w), q(hw, w), q(-hw, w), [0, 0, hw * 2 / 6, 1], [1, 1, 1], V(0, 1, 0));
    // traffic lights on both corners
    for (const sg of [-1, 1]) {
      const f = sideFrame(track, (i + sg * 3 + n) % n, sg, hw + 0.9);
      propAt(track, 'traffic', f.x, f.z, f.yaw);
    }
  }
}

// ------------------------------------------------------------------------------------------------ theme specials
function setupWater(ctx) {
  const { track } = ctx;
  const W = track.def.layout.water;
  if (track.waterMask) return;
  track.waterLevel = W.level ?? -1.2;
  // water on one side of the line (a·x + b·z > c) => harbor
  track.waterMask = (x, z) => (x * W.nx + z * W.nz) > W.c;
}

function placeDocks(ctx) {
  const { track, rng, occ } = ctx;
  const f = track.field;
  // container stacks + cranes in free land spots
  let cranes = 0;
  for (let k = 0; k < 1400; k++) {
    const x = f.x0 + rng.next() * f.nx * f.cell, z = f.z0 + rng.next() * f.nz * f.cell;
    const rc = track.roadCoords(x, z);
    if (!rc || rc.d < track.barrierOffset.L[rc.i] + 6 || rc.d > 200) continue;
    if (track.waterMask && track.waterMask(x, z)) {
      // cranes stand on the quay edge
      continue;
    }
    const s = track.path.samples[rc.i];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z) + (rng.chance(0.5) ? 0 : Math.PI / 2);
    const rows = rng.int(1, 3), cols = rng.int(2, 5), lv = rng.int(1, 4);
    const fp = footprint(x, z, yaw, cols * 2.7 + 1, rows * 12.8 + 1);
    if (!occ.free(fp) || !validFootprint(track, fp, 0)) continue;
    occ.mark(fp);
    addContainerStack(track, x, groundRange(track, fp).lo, z, yaw, rows, cols, lv, rng);
  }
  // cranes along the waterline
  const W = track.def.layout.water;
  const S = track.path.samples, n = S.length;
  for (let i = 0; i < n && cranes < 6; i += 37) {
    const s = S[i];
    for (const sg of [-1, 1]) {
      const side = sg < 0 ? 'L' : 'R';
      const fr = sideFrame(track, i, sg, track.barrierOffset[side][i] + 14);
      if (!track.waterMask(fr.x + fr.fx * -14, fr.z + fr.fz * -14)) continue;
      const fp = footprint(fr.x, fr.z, fr.yaw, 20, 14);
      if (!occ.free(fp)) continue;
      occ.mark(fp);
      // boom points away from the road (over water): crane local -z => away from road => yaw = fr.yaw
      addCrane(track, fr.x, groundRange(track, fp).lo, fr.z, fr.yaw, rng.pick([0xe8b020, 0xd8402a, 0x2a8ad8]));
      cranes++;
    }
  }
  void W;
  // moored ship hulls far in the water (scenery)
  const fl = track.sets.get('flat');
  for (let k = 0; k < 3; k++) {
    const x = f.x0 + rng.next() * f.nx * f.cell, z = f.z0 + rng.next() * f.nz * f.cell;
    if (!track.waterMask(x, z)) continue;
    const rc = track.roadCoords(x, z);
    if (rc && rc.d < 60) continue;
    const yaw = rng.next() * 3;
    const y = track.waterLevel;
    fl.box(x, y + 2, z, 18, 8, 90, yaw, { color: col(rng.pick([0xc0302a, 0x2a4a9a, 0x1a8a5a])), top: col(0xb0a090) });
    fl.box(x - Math.sin(yaw) * 30, y + 10, z - Math.cos(yaw) * 30, 14, 9, 14, yaw, { color: col(0xf4f4f4) });
  }
}

function placeSuburbExtras(ctx) {
  const { track, rng } = ctx;
  const S = track.path.samples, n = S.length, hw = track.hw, sw = track.sw;
  // picket fences + mailboxes + gnomes in front of houses (between barrier zone and houses are hedges; lawns behind)
  for (const sg of [-1, 1]) {
    const side = sg < 0 ? 'L' : 'R';
    for (let i = 0; i < n; i += 2) {
      const extra = track.barrierOffset[side][i] - (hw + sw);
      if (extra < 5) continue;
      if (i % 4 === 0) { const f = sideFrame(track, i, sg, hw + sw + 0.3); propAt(track, 'picket', f.x, f.z, f.yaw); }
    }
    // mailbox every ~house lot, with a small curb cluster (trash / gnome) — not evenly sprinkled alone
    for (let i = 7; i < n; i += 11) {
      const extra = track.barrierOffset[side][i] - (hw + sw);
      if (extra < 4) continue;
      const f = sideFrame(track, i, sg, hw + sw - 0.5);
      propAt(track, 'mailbox', f.x, f.z, f.yaw);
      if (rng.chance(0.7)) {
        const g = sideFrame(track, (i + 2) % n, sg, hw + sw - 0.8);
        propAt(track, rng.chance(0.5) ? 'trash' : 'gnome', g.x, g.z, rng.next() * 6);
      }
      if (rng.chance(0.35)) {
        const h = sideFrame(track, (i + 1) % n, sg, hw + sw + 1.2);
        propAt(track, 'gnome', h.x, h.z, rng.next() * 6);
      }
    }
  }
  // lawn goodies inside widened verges — clustered bursts, not every sample
  for (const sg of [-1, 1]) {
    const side = sg < 0 ? 'L' : 'R';
    for (let i = 3; i < n; i += rng.int(9, 16)) {
      const extra = track.barrierOffset[side][i] - (hw + sw);
      if (extra < 6) continue;
      const bunch = rng.pick([
        ['gnome', 'gnome', 'ball'],
        ['hay', 'cart', 'trash'],
        ['tree', 'gnome', 'ball'],
        ['junkcar', 'trash', 'potty'],
        ['stand', 'cart', 'trash'],
      ]);
      for (let k = 0; k < bunch.length; k++) {
        const f = sideFrame(track, (i + k * 2) % n, sg, hw + sw + rng.range(2, extra - 1.5));
        propAt(track, bunch[k], f.x, f.z, rng.next() * 6);
      }
    }
  }
}

function placeBeachExtras(ctx) {
  const { track, rng } = ctx;
  const f = track.field;
  const W = track.def.layout.water;
  if (W) placeBoardwalk(ctx, W);
  for (let k = 0; k < 700; k++) {
    const x = f.x0 + rng.next() * f.nx * f.cell, z = f.z0 + rng.next() * f.nz * f.cell;
    const rc = track.roadCoords(x, z);
    if (!rc || rc.d < track.barrierOffset.L[rc.i] + 4 || rc.d > 160) continue;
    if (track.waterMask && track.waterMask(x, z)) continue;
    const fp = footprint(x, z, 0, 3, 3);
    if (!track.occupancy.free(fp)) continue;
    addStaticTree(track, x, track.groundHeightAt(x, z), z, rng, 'palm');
  }
}

/** Wooden boardwalk along the shoreline + pier + rotating Ferris wheel + surf shacks (beach theme). */
function placeBoardwalk(ctx, W) {
  const { track, rng, occ } = ctx;
  const nx = W.nx, nz = W.nz, c = W.c;
  const p0x = nx * c, p0z = nz * c;          // a point on the shoreline
  const dx = -nz, dz = nx;                    // along the shore
  const yawAlong = Math.atan2(dx, dz);
  const wood = track.sets.get('wood'), fl = track.sets.get('flat');
  const deckY = 0.7;
  const at = (s, off) => ({ x: p0x + dx * s - nx * off, z: p0z + dz * s - nz * off }); // off > 0 = land side
  // deck (8 m wide) along the shore, skipping the road corridor
  for (let s = -420; s < 420; s += 10) {
    const m = at(s + 5, 4);
    const rc = track.roadCoords(m.x, m.z);
    if (rc && rc.d < track.hw + track.sw + 6) continue;
    wood.box(m.x, deckY - 0.15, m.z, 8, 0.3, 10.2, yawAlong, { color: col(0xe8c89a), colors: { px: col(0xa87a50), nx: col(0xa87a50), pz: col(0xa87a50), nz: col(0xa87a50) } });
    for (const o of [0.6, 7.4]) { const q = at(s + 5, o); fl.box(q.x, deckY - 1.6, q.z, 0.35, 2.4, 0.35, yawAlong, { color: col(0x7a5a3a) }); }
    const r = at(s + 5, 0.3);
    fl.box(r.x, deckY + 0.5, r.z, 0.12, 1.0, 10, yawAlong, { color: col(0xffffff) });
    occ.mark(footprint(m.x, m.z, yawAlong, 9, 10));
  }
  // pier into the sea
  const pierS = -70;
  for (let k = 0; k < 9; k++) {
    const q = at(pierS, -k * 10 - 5);
    wood.box(q.x, deckY - 0.15, q.z, 6.5, 0.3, 10.2, Math.atan2(nx, nz), { color: col(0xe0c090) });
    for (const sd of [-3, 3]) fl.box(q.x + dx * sd, deckY - 2, q.z + dz * sd, 0.35, 3.2, 0.35, 0, { color: col(0x7a5a3a) });
  }
  { const q = at(pierS, -88); fl.box(q.x, deckY + 2, q.z, 5, 3.4, 4, yawAlong, { color: col(0xffffff), top: col(0xe0281e) }); }
  // Ferris wheel (separate mesh so it can spin), on the land side of the deck
  const fw = at(60, 20);
  const gy = track.groundHeightAt(fw.x, fw.z);
  const R = 17, hub = new THREE.Vector3(fw.x, gy + R + 4, fw.z);
  const wb = new MeshBuilder();
  const segs = 24;
  const ring = (rad, colr, thick) => {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const x0 = Math.cos(a0) * rad, y0 = Math.sin(a0) * rad, x1 = Math.cos(a1) * rad, y1 = Math.sin(a1) * rad;
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, len = Math.hypot(x1 - x0, y1 - y0);
      const g = new MeshBuilder();
      g.box(0, 0, 0, thick, len + 0.1, thick, 0, { color: colr });
      const m4 = new THREE.Matrix4().makeRotationZ(Math.atan2(y1 - y0, x1 - x0) - Math.PI / 2).setPosition(mx, my, 0);
      wb.append(g, m4);
    }
  };
  ring(R, col(0xff3a8a), 0.45); ring(R - 1.2, col(0xffd21a), 0.25);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const g = new MeshBuilder(); g.box(0, R / 2, 0, 0.2, R, 0.2, 0, { color: col(0xf4f4f4) });
    wb.append(g, new THREE.Matrix4().makeRotationZ(a));
    const gc = [0xe0281e, 0x2a8aff, 0x2ad06a, 0xff7a1a, 0xc02ad0, 0x18b0a8][i % 6];
    const gg = new MeshBuilder(); gg.box(0, -1.2, 0, 1.8, 1.6, 1.6, 0, { color: col(gc), top: col(0xffffff) });
    wb.append(gg, new THREE.Matrix4().makeTranslation(Math.cos(a) * R, Math.sin(a) * R, 0));
  }
  { const g = new MeshBuilder(); g.cylinder(0, -0.8, 0, 1.2, 1.2, 1.6, 10, col(0xffffff)); wb.append(g, new THREE.Matrix4().makeRotationX(Math.PI / 2)); }
  const wheel = new THREE.Mesh(wb.build(), track.materials.flat);
  wheel.position.copy(hub);
  wheel.rotation.y = yawAlong + Math.PI / 2; // wheel plane spans the shore direction and up
  wheel.castShadow = true; wheel.name = 'ferrisWheel';
  track.group.add(wheel);
  let spin = 0;
  track.animated.push((dt) => { spin += dt * 0.12; wheel.rotation.z = spin; });
  // A-frame legs
  for (const sd of [-1.4, 1.4]) for (const lean of [-1, 1]) {
    const foot = { x: fw.x + dx * lean * 9 + nx * sd, z: fw.z + dz * lean * 9 + nz * sd };
    const mx = (foot.x + hub.x + nx * sd) / 2, mz = (foot.z + hub.z + nz * sd) / 2;
    const len = Math.hypot(9, R + 4);
    const g = new MeshBuilder(); g.box(0, 0, 0, 0.6, len, 0.6, 0, { color: col(0xe8e8ee) });
    const m4 = new THREE.Matrix4().makeRotationY(yawAlong).multiply(new THREE.Matrix4().makeRotationX(lean * Math.atan2(9, R + 4)));
    m4.setPosition(mx, gy + (R + 4) / 2, mz);
    track.sets.get('metal').append(g, m4);
  }
  track._staticBox(fw.x, gy + 6, fw.z, 1.5, 6, 1.5, yawAlong, 'metal');
  occ.mark(footprint(fw.x, fw.z, yawAlong, 22, 6));
  // surf shacks with neon signs along the deck (land side)
  const signs = atlasCount('signs');
  for (let s = -360; s < 360; s += rng.range(26, 40)) {
    const q = at(s, 15);
    const rc = track.roadCoords(q.x, q.z);
    if (!rc || rc.d < track.barrierOffset.L[rc.i] + 6) continue;
    const yaw = Math.atan2(nx, nz); // facing the sea
    const fp = footprint(q.x, q.z, yaw, 10, 8);
    if (!occ.free(fp)) continue;
    occ.mark(fp);
    const gr = groundRange(track, fp);
    addBuilding(track, { x: q.x, z: q.z, y: gr.lo, yBase: gr.lo, yaw, w: 8, d: 7, h: 4.2, style: 'stucco', tint: rng.pick(TINTS.pastel), rng, shop: true, signIndex: rng.pick([10, 14, 3, 1, 15, 11]) % signs, setback: false, billboard: null, graffiti: null, roofSign: null });
  }
}

/** Landmarks: overpass, bridge, park, parking garage, gas station, strip mall, construction site (from layout.landmarks). */
function placeLandmark(ctx, lm) {
  const { track, rng, occ } = ctx;
  const P = track.path, S = P.samples, n = S.length;
  const i = Math.floor(lm.t * n) % n;
  const s = S[i], r = track.rights[i], p = s.position;
  const fl = track.sets.get('flat'), met = track.sets.get('metal');
  if (lm.kind === 'watertower') {
    // town water tower with the town name (visible from most of the lap)
    let x = lm.pos[0], z = lm.pos[1];
    for (let k = 0; k < 40; k++) {
      const fp = footprint(x, z, 0, 12, 12);
      const rc = track.roadCoords(x, z);
      if (occ.free(fp) && (!rc || rc.d > track.barrierOffset.L[rc.i] + 12)) break;
      x = lm.pos[0] + rng.range(-60, 60); z = lm.pos[1] + rng.range(-60, 60);
    }
    occ.mark(footprint(x, z, 0, 12, 12));
    const gy = track.groundHeightAt(x, z);
    const legH = 22, R = 6.5, tankH = 7;
    for (const [lx, lz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) met.box(x + lx, gy + legH / 2, z + lz, 0.6, legH, 0.6, 0, { color: col(0xd8dde4) });
    for (const yy of [7, 14]) { met.box(x, gy + yy, z - 4, 8.6, 0.3, 0.3, 0, { color: col(0xc0c6ce) }); met.box(x, gy + yy, z + 4, 8.6, 0.3, 0.3, 0, { color: col(0xc0c6ce) }); met.box(x - 4, gy + yy, z, 0.3, 0.3, 8.6, 0, { color: col(0xc0c6ce) }); met.box(x + 4, gy + yy, z, 0.3, 0.3, 8.6, 0, { color: col(0xc0c6ce) }); }
    fl.cylinder(x, gy + legH, z, R, R, tankH, 16, col(0x8ecbf0), { capColor: col(0x8ecbf0) });
    fl.cylinder(x, gy + legH + tankH, z, 0.4, R + 0.4, 3.2, 16, col(0xe0281e));
    fl.cylinder(x, gy + legH - 0.4, z, R + 0.8, R + 0.8, 0.4, 16, col(0xf4f4f4));
    // name band around the tank (own texture + material, disposed with the track)
    const tex = makeLabelTexture(lm.label || 'MAPLE HEIGHTS', { w: 1024, h: 128, fg: '#ffffff', font: 'bold 96px Impact', stroke: '#1d3a8a', strokeWidth: 10 });
    const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.3, roughness: 0.6, side: THREE.DoubleSide });
    track.disposables.push(tex, mat);
    const band = new MeshBuilder();
    const seg = 24, y0 = gy + legH + 1.6, y1 = y0 + 3.6, rr = R + 0.06;
    for (let half = 0; half < 2; half++) {
      for (let i = 0; i < seg / 2; i++) {
        const a0 = half * Math.PI + (i / seg) * Math.PI * 2, a1 = half * Math.PI + ((i + 1) / seg) * Math.PI * 2;
        const u0 = i / (seg / 2), u1 = (i + 1) / (seg / 2);
        const p0 = V(x + Math.cos(a0) * rr, y0, z + Math.sin(a0) * rr), p1 = V(x + Math.cos(a1) * rr, y0, z + Math.sin(a1) * rr);
        band.quad(V(p1.x, y0, p1.z), V(p0.x, y0, p0.z), V(p0.x, y1, p0.z), V(p1.x, y1, p1.z), [1 - u1, 0, 1 - u0, 1], [1, 1, 1]);
      }
    }
    const bm = new THREE.Mesh(band.build(), mat);
    bm.name = 'waterTowerLabel';
    track.group.add(bm);
    track._staticBox(x, gy + legH / 2, z, 4.3, legH / 2, 4.3, 0, 'metal');
  } else if (lm.kind === 'overpass' || lm.kind === 'bridge') {
    const yaw = Math.atan2(r.x, r.z); // deck runs along the right vector (perpendicular to road)
    const bridge = lm.kind === 'bridge';
    const span = bridge ? 70 : 150, y = p.y + (bridge ? 7.2 : 8.5);
    const fy = Math.atan2(s.tangent.x, s.tangent.z);
    fl.box(p.x, y, p.z, bridge ? 12 : 14, bridge ? 1.1 : 1.4, span, yaw, { color: col(bridge ? 0xc8d0d8 : 0xd8d4cc), top: col(0x8a8a90) });
    const sp = track.sets.get('sponsors');
    // deck side panels with sponsor strip (both faces); bridges get painted railings instead
    for (const sg of [-1, 1]) {
      const c = V(p.x + s.tangent.x * (bridge ? 6.1 : 7.05) * sg, y, p.z + s.tangent.z * (bridge ? 6.1 : 7.05) * sg);
      const a0 = V(c.x - r.x * span / 2, y - 0.7, c.z - r.z * span / 2), a1 = V(c.x + r.x * span / 2, y - 0.7, c.z + r.z * span / 2);
      if (bridge) {
        fl.box(c.x, y + 1.1, c.z, 0.25, 1.4, span, yaw, { color: col(0xffffff) });
        fl.box(c.x, y + 1.7, c.z, 0.2, 0.18, span, yaw, { color: col(0xe0281e) });
      } else {
        const q = [a0, a1, V(a1.x, y + 1.2, a1.z), V(a0.x, y + 1.2, a0.z)];
        if (sg < 0) sp.quad(q[0], q[1], q[2], q[3], [0, 0, span / 16, 1], [1, 1, 1]); else sp.quad(q[1], q[0], q[3], q[2], [0, 0, span / 16, 1], [1, 1, 1]);
      }
    }
    const pierOffs = bridge ? [track.barrierOffset.R[i] + 2, 28] : [track.barrierOffset.R[i] + 3, 40, 65];
    for (const d of [-1, 1]) for (const off of pierOffs) {
      const x = p.x + r.x * off * d, z = p.z + r.z * off * d;
      const gy = track.groundHeightAt(x, z);
      fl.box(x, (gy + y) / 2, z, bridge ? 1.8 : 2.2, y - gy, bridge ? 1.8 : 2.2, fy, { color: col(0xc8c4bc) });
      track._staticBox(x, (gy + y) / 2, z, bridge ? 0.9 : 1.1, (y - gy) / 2, bridge ? 0.9 : 1.1, fy);
    }
    track._staticBox(p.x, y, p.z, bridge ? 6 : 7, bridge ? 0.55 : 0.7, span / 2, yaw);
    if (!bridge) fl.box(p.x + r.x * 20, y + 2.2, p.z + r.z * 20, 2.6, 3, 9, yaw, { color: col(0xf0c020) });
    occ.mark(footprint(p.x, p.z, yaw, bridge ? 14 : 16, span));
  } else if (lm.kind === 'park') {
    // grassy plaza beside the track: trees, benches, planters, a central fountain plinth
    const sg = lm.side === 'L' ? -1 : 1, side = lm.side || 'R';
    const w = 36, d = 28;
    const f = sideFrame(track, i, sg, track.barrierOffset[side][i] + 4 + d / 2);
    const fp = footprint(f.x, f.z, f.yaw, w, d);
    if (!occ.free(fp)) return;
    occ.mark(fp);
    const gy = groundRange(track, fp).lo;
    const grass = track.sets.get('flat');
    grass.box(f.x, gy + 0.08, f.z, w, 0.16, d, f.yaw, { color: col(0x5cc44a), top: col(0x6ad056) });
    // path cross through the park
    const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
    const T = (lx, lz) => ({ x: f.x + lx * cs + lz * sn, z: f.z - lx * sn + lz * cs });
    const lot = track.sets.get('roadPlain');
    {
      const a = T(-2, -d / 2), b = T(2, -d / 2), c2 = T(2, d / 2), d2 = T(-2, d / 2);
      lot.quad(V(a.x, gy + 0.12, a.z), V(d2.x, gy + 0.12, d2.z), V(c2.x, gy + 0.12, c2.z), V(b.x, gy + 0.12, b.z), [0, 0, d / 8, 0.5], col(0xe8e0d0), V(0, 1, 0));
    }
    // fountain / planter plinth in the middle
    const mid = T(0, 0);
    fl.cylinder(mid.x, gy + 0.2, mid.z, 3.2, 3.2, 0.4, 12, col(0xd8d4cc));
    fl.cylinder(mid.x, gy + 0.6, mid.z, 1.4, 1.4, 0.9, 10, col(0x8ecbf0), { capColor: col(0x6ab8e8) });
    track._staticBox(mid.x, gy + 0.8, mid.z, 3.0, 0.9, 3.0, f.yaw, 'concrete');
    for (let k = 0; k < 14; k++) {
      const lx = rng.range(-w / 2 + 3, w / 2 - 3), lz = rng.range(-d / 2 + 3, d / 2 - 3);
      if (Math.hypot(lx, lz) < 5) continue;
      const q = T(lx, lz);
      const kind = rng.pick(['tree', 'tree', 'bench', 'planter', 'lamp', 'trash', 'gnome', 'ball']);
      propAt(track, kind, q.x, q.z, f.yaw + rng.range(-0.5, 0.5));
    }
    // low picket / wood fence along the road edge of the park
    for (let lx = -w / 2 + 2; lx < w / 2 - 2; lx += 3) {
      const q = T(lx, -d / 2 + 1.2);
      propAt(track, ctx.theme === 'suburb' ? 'picket' : 'woodfence', q.x, q.z, f.yaw);
    }
  } else if (lm.kind === 'garage') {
    // multi-storey parking garage beside the track
    const sg = lm.side === 'L' ? -1 : 1, side = lm.side || 'R';
    const w = 40, d = 30;
    const f = sideFrame(track, i, sg, track.barrierOffset[side][i] + 2 + d / 2);
    const fp = footprint(f.x, f.z, f.yaw, w, d);
    if (!occ.free(fp)) return;
    occ.mark(fp);
    const gy = groundRange(track, fp).lo;
    const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
    const T = (lx, lz) => ({ x: f.x + lx * cs + lz * sn, z: f.z - lx * sn + lz * cs });
    for (let lv = 0; lv < 4; lv++) {
      const y = gy + lv * 3.4;
      fl.box(f.x, y + 0.2, f.z, w, 0.4, d, f.yaw, { color: col(0xd0ccc4), top: col(0x9a9aa0) });
      // parapet bands with stripes
      for (const lz of [-d / 2, d / 2]) { const c = T(0, lz); fl.box(c.x, y + 1.0, c.z, w, 1.0, 0.3, f.yaw, { color: lv % 2 ? col(0xf0c020) : col(0xe8e4dc) }); }
      for (const lx of [-w / 2, w / 2]) { const c = T(lx, 0); fl.box(c.x, y + 1.0, c.z, 0.3, 1.0, d, f.yaw, { color: col(0xe8e4dc) }); }
      for (let cx = -w / 2 + 4; cx < w / 2; cx += 8) for (const cz of [-d / 2 + 2, d / 2 - 2]) { const c = T(cx, cz); fl.box(c.x, y + 1.9, c.z, 0.6, 3.0, 0.6, f.yaw, { color: col(0xc0bcb4) }); }
      // parked cars
      for (let cx = -w / 2 + 4; cx < w / 2 - 2; cx += 4.5) {
        if (rng.chance(0.4)) continue;
        const c = T(cx, -d / 2 + 6);
        fl.box(c.x, y + 1.0, c.z, 1.8, 1.2, 4.2, f.yaw, { color: col(rng.pick([0xd03030, 0x3070d0, 0xf0c020, 0x30a050, 0xf0f0f0, 0xff8020])) });
      }
    }
    const c = T(0, 0);
    track._staticBox(c.x, gy + 7, c.z, w / 2, 7, d / 2, f.yaw);
    // big sign on the roof
    const sgn = T(0, d / 2 - 1);
    addBillboard(track, V(sgn.x, gy + 13.6, sgn.z), f.yaw, rng.int(0, atlasCount('billboards') - 1), 16, 1);
  } else if (lm.kind === 'gasstation') {
    const sg = lm.side === 'L' ? -1 : 1, side = lm.side || 'R';
    const f = sideFrame(track, i, sg, track.hw + track.sw + 9);
    const gy = track.groundHeightAt(f.x, f.z);
    const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
    const T = (lx, lz) => ({ x: f.x + lx * cs + lz * sn, z: f.z - lx * sn + lz * cs });
    // canopy
    fl.box(f.x, gy + 5.2, f.z, 22, 0.8, 10, f.yaw, { color: col(0xffffff), colors: { pz: col(0xe0281e), nz: col(0xe0281e), px: col(0xe0281e), nx: col(0xe0281e) } });
    track.sets.get('neon').box(f.x, gy + 4.75, f.z, 21, 0.1, 9, f.yaw, { color: col(0xfff8e0) });
    for (const lx of [-7, 0, 7]) {
      const c = T(lx, 0);
      fl.box(c.x, gy + 2.6, c.z, 0.5, 5.2, 0.5, f.yaw, { color: col(0xf4f4f4) });
      const pmp = T(lx, 2.2);
      propAt(track, 'propane', pmp.x, pmp.z, f.yaw);
      const pmp2 = T(lx + 1.2, -2.2);
      propAt(track, 'boom', pmp2.x, pmp2.z, 0);
    }
    // shop behind
    const sh = T(0, -12);
    addBuilding(track, { x: sh.x, z: sh.z, y: gy, yBase: gy, yaw: f.yaw, w: 16, d: 9, h: 4.2, style: 'stucco', tint: 0xfff4e0, rng, shop: true, signIndex: 15, setback: false, billboard: null, graffiti: null });
    // price sign pole
    const ps = T(12, 4);
    fl.box(ps.x, gy + 4, ps.z, 0.4, 8, 0.4, f.yaw, { color: col(0x808890) });
    track.sets.get('sign').quad(V(ps.x - cs * 2, gy + 7, ps.z + sn * 2), V(ps.x + cs * 2, gy + 7, ps.z - sn * 2), V(ps.x + cs * 2, gy + 8, ps.z - sn * 2), V(ps.x - cs * 2, gy + 8, ps.z + sn * 2), (() => { const u = atlasUV('signs', 7); return [u.u0, u.v0, u.u1, u.v1]; })(), [1, 1, 1]);
    occ.mark(footprint(f.x, f.z, f.yaw, 26, 28));
  } else if (lm.kind === 'construction') {
    // construction site in a runoff lot: scaffolding, dirt mounds, cones, hay, explosive barrels
    const sg = lm.side === 'L' ? -1 : 1;
    for (let k = 0; k < 24; k++) {
      const j = (i + rng.int(-25, 25) + n) % n;
      const side = sg < 0 ? 'L' : 'R';
      const extra = track.barrierOffset[side][j] - (track.hw + track.sw);
      if (extra < 6) continue;
      const f = sideFrame(track, j, sg, track.hw + track.sw + rng.range(2, extra - 2));
      propAt(track, rng.pick(['cone', 'cone', 'barrier', 'hay', 'pallets', 'boom', 'crate', 'potty', 'propane']), f.x, f.z, rng.next() * 6);
    }
    // crane tower (static) behind
    const side = sg < 0 ? 'L' : 'R';
    let f = sideFrame(track, i, sg, track.barrierOffset[side][i] + 10);
    for (let tries = 1; tries < 30 && track._nearShortcut && track._nearShortcut(f.x, f.z, 10); tries++) f = sideFrame(track, (i + tries * 6) % n, sg, track.barrierOffset[side][(i + tries * 6) % n] + 10);
    const gy = track.groundHeightAt(f.x, f.z);
    for (let k = 0; k < 10; k++) met.box(f.x, gy + 2 + k * 4, f.z, 2, 0.3, 2, 0, { color: col(0xf0c020) });
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) met.box(f.x + dx, gy + 20, f.z + dz, 0.25, 40, 0.25, 0, { color: col(0xf0c020) });
    met.box(f.x + Math.sin(f.yaw) * 14, gy + 40.5, f.z + Math.cos(f.yaw) * 14, 1.6, 1.4, 44, f.yaw, { color: col(0xf0c020) });
    track._staticBox(f.x, gy + 20, f.z, 1.2, 20, 1.2, 0, 'metal');
  } else if (lm.kind === 'stripmall') {
    const sg = lm.side === 'L' ? -1 : 1, side = lm.side || 'R';
    const w = 64, d = 16;
    const f = sideFrame(track, i, sg, track.barrierOffset[side][i] + 14 + d / 2);
    const fp = footprint(f.x, f.z, f.yaw, w, d + 26);
    if (!occ.free(fp)) return;
    occ.mark(fp);
    const gy = groundRange(track, fp).lo;
    const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
    const T = (lx, lz) => ({ x: f.x + lx * cs + lz * sn, z: f.z - lx * sn + lz * cs });
    for (let k = 0; k < 4; k++) {
      const c = T(-w / 2 + 8 + k * 16, 0);
      addBuilding(track, { x: c.x, z: c.z, y: gy, yBase: gy, yaw: f.yaw, w: 16, d, h: 5.0, style: 'stucco', tint: rng.pick(TINTS.pastel), rng, shop: true, signIndex: (signCursor++) % atlasCount('signs'), setback: false, billboard: null, graffiti: null });
    }
    // parking lot (plain asphalt) in front with carts + junk cars
    const lot = track.sets.get('roadPlain');
    const a = T(-w / 2, d / 2), b = T(w / 2, d / 2), c2 = T(w / 2, d / 2 + 13), d2 = T(-w / 2, d / 2 + 13);
    lot.quad(V(a.x, gy + 0.06, a.z), V(d2.x, gy + 0.06, d2.z), V(c2.x, gy + 0.06, c2.z), V(b.x, gy + 0.06, b.z), [0, 0, 13 / 8, w / 8], [1, 1, 1], V(0, 1, 0));
  }
}
