// Procedural low-poly 90s car model (owned by CARS). Defines the CarModel contract.
// COORDINATE CONVENTION (whole project): car local +Z = forward, +Y = up, +X = car's LEFT, -X = car's RIGHT
//   (this matches Object3D.lookAt, which points +Z at the target). Wheel order: 0 FL (+x,+z), 1 FR (-x,+z), 2 RL (+x,-z), 3 RR (-x,-z).
//   Model origin = wheel-center height at rest, centered between the axles. Ground is at y = -wheelRadius at rest.
//
// API (contract):
//   createCarModel(spec, {color, number?, decal?, driverSeed?, shirtColor?, quality?}) -> CarModel
//   model.root (THREE.Group) ; model.spec ; model.wheels[i] {pivot, steerGroup, spinGroup}
//   model.setWheelState(i, {steer, spin, compression, suspOffset})   suspOffset = wheel center y offset from rest (negative = droop)
//   model.applyDeformation(localPoint, localDir, strength)            dent body + attached parts; returns array of world positions of glass
//                                                                   panes that shattered from this hit (or null)
//   model.detachPart(name) -> {object, halfExtents, mass} | null    names: hood trunk doorL doorR bumperF bumperR mirrorL mirrorR spoiler
//                                                                   wheelFL wheelFR wheelRL wheelRR. object is world-space, NOT in the car.
//   model.takePendingDetach() -> part name | null                   parts that took enough damage to fall off (VEHICLE may poll + detach)
//   model.partState(name) -> {damage, loose, detached} | null
//   model.shatterGlass(which='windshield'|'rear'|'left'|'right'|'all') -> Vector3[] world positions of panes that broke now
//   model.setDamageLevel(0..1)   grime / rust / cracked windshield ; model.repair()
//   model.setLights({brake, reverse, head}) ; model.setHeadlightReal(bool)
//   model.setDriverVisible(bool) ; model.driverVariant ; model.driverShirt (use these for the ejected Ragdoll)
//   model.ejectDriver(ctx, velocity, {shatter=true}) -> {ragdoll, glass:Vector3[]} | null   (spawns the matching seated Ragdoll)
//   model.update(dt, car?)       loose-part hinge physics, pop-up lights, driver head sway, batched normal recompute
//   model.setColor(color) ; model.dispose()
//   Offsets (car-local): seatOffset (driver hip), windshieldOffset, exhaustOffsets[], headlightOffsets[], taillightOffsets[]
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getStyle } from './styles.js';
import { ATLAS, getLiveryTexture, releaseLiveryTexture, grilleTexture, plateTexture, flareTexture, crackTexture, louverTexture, glassTexture, seededRand } from './textures.js';
import { createSeatedDriver, pickVariant, SEATED_HAND_POS, SEATED_HEAD_TOP } from '../ragdoll/character.js';
import { Ragdoll } from '../ragdoll/Ragdoll.js';

export function createCarModel(spec, opts = {}) { return new CarModel(spec, opts); }

const GRAVITY = -9.81 * 1.25;
const HALF = 12;
// ring points (half ring, bottom center -> top center); crease = split normals there
const RING_CREASE = [true, true, true, true, true, false, true, true, true, true, false, false];
const CAB_ZONES = new Set(['wind', 'roof', 'back', 'cabback', 'step']);
const LIVERIES = ['stripes', 'flames', 'sidestripe', 'checker', 'twotone'];
const SHIRTS = ['#e8402a', '#2a7ae8', '#f2c41a', '#27b24a', '#ff6fb5', '#8a3ad4', '#ff8a1a', '#18c4c4', '#ffffff', '#222222'];

// ------------------------------------------------------------------ shared materials
let SHARED = null;
function shared() {
  if (SHARED) return SHARED;
  SHARED = {
    chrome: new THREE.MeshStandardMaterial({ color: 0xe6e8ee, metalness: 1.0, roughness: 0.16 }),
    chromeVC: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.95, roughness: 0.22, vertexColors: true }),
    paintedVC: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.15, roughness: 0.45, vertexColors: true }),
    rubber: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.0, vertexColors: true }),
    trim: new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 0.65, metalness: 0.1 }),
    glass: new THREE.MeshStandardMaterial({ color: 0xffffff, map: glassTexture(), roughness: 0.34, metalness: 0.15, transparent: true, opacity: 0.84, envMapIntensity: 1.8, depthWrite: false, side: THREE.DoubleSide }),
    glassCracked: new THREE.MeshStandardMaterial({ color: 0x2a3c50, roughness: 0.1, metalness: 0.6, transparent: true, opacity: 0.8, side: THREE.DoubleSide, envMapIntensity: 1.4, map: crackTexture(), depthWrite: false }),
    interior: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05, vertexColors: true }),
    grille: new Map(),
    plate: new Map(),
    louver: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.3, map: louverTexture() }),
  };
  return SHARED;
}
function grilleMat(kind, chrome) {
  const S = shared(), k = kind + chrome;
  if (!S.grille.has(k)) S.grille.set(k, new THREE.MeshStandardMaterial({ color: 0xffffff, map: grilleTexture(kind, chrome), roughness: 0.35, metalness: chrome ? 0.8 : 0.3 }));
  return S.grille.get(k);
}
function plateMat(seed) {
  const S = shared(), k = Math.abs(seed | 0) % 16;
  if (!S.plate.has(k)) S.plate.set(k, new THREE.MeshStandardMaterial({ color: 0xffffff, map: plateTexture(k), roughness: 0.5, metalness: 0.1 }));
  return S.plate.get(k);
}

// paint: physical clearcoat + procedural grime/rust driven by a per-material uniform
function makePaintMaterial(map, quality) {
  const params = { color: 0xffffff, map, vertexColors: true, roughness: 0.42, metalness: 0.22, side: THREE.DoubleSide };
  const m = quality === 'low' ? new THREE.MeshStandardMaterial(params)
    : new THREE.MeshPhysicalMaterial({ ...params, clearcoat: 0.75, clearcoatRoughness: 0.16 });
  m.userData.uGrime = { value: 0 };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uGrime = m.userData.uGrime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCarPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCarPos = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCarPos;\nuniform float uGrime;\nfloat carHash(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,37.719))) * 43758.5453); }')
      .replace('#include <map_fragment>', `#include <map_fragment>
      if (uGrime > 0.001) {
        vec3 cp = floor(vCarPos * 14.0);
        float n = carHash(cp) * 0.6 + carHash(floor(vCarPos * 5.0)) * 0.4;
        float low = 1.0 - smoothstep(-0.25, 0.45, vCarPos.y);
        float g = clamp(uGrime * (0.55 + 0.9 * low) * (0.5 + n), 0.0, 1.0);
        vec3 dirt = mix(vec3(0.33, 0.25, 0.17), vec3(0.45, 0.22, 0.10), step(0.72, n));
        diffuseColor.rgb = mix(diffuseColor.rgb, dirt * (0.7 + 0.3 * n), g * 0.75);
        float scratch = step(0.975 - uGrime * 0.025, carHash(floor(vCarPos * vec3(40.0, 6.0, 9.0))));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.40, 0.38), scratch * uGrime * 0.5);
      }`);
  };
  m.customProgramCacheKey = () => 'wreck-carpaint-' + (quality === 'low' ? 's' : 'p');
  return m;
}

// ------------------------------------------------------------------ small geometry helpers
function setVC(geo, r, g, b) {
  const n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = r; a[i * 3 + 1] = g; a[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function prep(geo, { vc = null, uv = true } = {}) {
  // normalise attribute sets so mergeGeometries works (position, normal, uv, color)
  let g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (uv && !g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!uv && g.attributes.uv) g.deleteAttribute('uv');
  if (vc) setVC(g, vc[0], vc[1], vc[2]);
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
  return g;
}
function hexVC(hex) { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; }
function box(w, h, d, x, y, z, vc, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return prep(g, { vc });
}
function cyl(r0, r1, h, seg, vc, mtx) {
  const g = new THREE.CylinderGeometry(r0, r1, h, seg);
  if (mtx) g.applyMatrix4(mtx);
  return prep(g, { vc });
}
function mergeOrEmpty(list) {
  if (!list.length) return null;
  const m = mergeGeometries(list, false);
  for (const g of list) g.dispose();
  return m;
}
/** Chamfered box (bevelled edges) — used for bumpers, spoilers, mirrors. Non-indexed, with normals. */
function chamferBox(w, h, d, c) {
  const hw = w / 2, hh = h / 2, hd = d / 2;
  c = Math.min(c, hh * 0.9, hd * 0.9);
  const prof = [[-hh + c, hd], [hh - c, hd], [hh, hd - c], [hh, -hd + c], [hh - c, -hd], [-hh + c, -hd], [-hh, -hd + c], [-hh, hd - c]];
  const pos = [], idx = [];
  const rings = [[-hw, 0.6], [-hw + c, 1], [hw - c, 1], [hw, 0.6]];
  for (const [x, s] of rings) for (const [y, z] of prof) pos.push(x, y * s, z * s);
  const n = prof.length;
  for (let r = 0; r < 3; r++) for (let i = 0; i < n; i++) {
    const a = r * n + i, b = r * n + (i + 1) % n, cc = (r + 1) * n + (i + 1) % n, dd = (r + 1) * n + i;
    idx.push(a, dd, b, b, dd, cc);
  }
  const c0 = pos.length / 3; pos.push(-hw, 0, 0); const c1 = pos.length / 3; pos.push(hw, 0, 0);
  for (let i = 0; i < n; i++) { idx.push(c0, i, (i + 1) % n); idx.push(c1, 3 * n + (i + 1) % n, 3 * n + i); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const ng = g.toNonIndexed(); g.dispose();
  ng.computeVertexNormals();
  return ng;
}

// ------------------------------------------------------------------ body template (cached per spec id)
const TEMPLATES = new Map();

function lerpKey(a, b, t) {
  const o = {};
  for (const k of ['yb', 'W', 'belt', 'top', 'gW', 'railX', 'railY', 'topW', 'crown', 'bulge']) o[k] = a[k] + (b[k] - a[k]) * t;
  return o;
}

function buildTemplate(spec) {
  const d = spec.dims, S = getStyle(spec);
  const y0 = -d.wheelRadius, hw = d.width / 2;
  const axles = [d.wheelbase / 2, -d.wheelbase / 2];
  const archR = d.wheelRadius + S.archGap;
  const keys = S.keys;
  const zF = keys[0].z, zR = keys[keys.length - 1].z;
  const roofY = y0 + d.height;

  // ---- stations
  const forced = [];
  forced.push(S.doors[0], S.doors[1]);
  if (S.rearDoor) forced.push(S.rearDoor[1]);
  for (const r of S.sideGlass) forced.push(r[0], r[1]);
  for (const b of S.bPillars) forced.push(b + 0.05, b - 0.05);
  for (const az of axles) for (let j = -5; j <= 5; j++) forced.push(az + (j / 5) * archR * 0.98);
  forced.push(axles[0] + archR + 0.12, axles[0] - archR - 0.12, axles[1] + archR + 0.12, axles[1] - archR - 0.12);
  const stations = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const prev = stations[stations.length - 1];
    const crease = !prev || Math.abs(prev.z - k.z) < 1e-4 || (i > 0 && keys[i - 1].zone !== k.zone && !k.smooth);
    stations.push({ z: k.z, p: k, zone: k.zone, crease });
    if (i < keys.length - 1) {
      const n = keys[i + 1];
      if (n.z < k.z - 1e-4) {
        const span = k.z - n.z, steps = Math.max(1, Math.ceil(span / 0.17));
        let zs = [];
        const fz = forced.filter((f) => f < k.z - 0.02 && f > n.z + 0.02);
        for (let j = 1; j < steps; j++) { const z = k.z - (span * j) / steps; if (!fz.some((f) => Math.abs(f - z) < 0.05)) zs.push(z); }
        zs = zs.concat(fz).sort((a, b) => b - a);
        const ded = [];
        for (const z of zs) if (!ded.length || ded[ded.length - 1] - z > 0.012) ded.push(z);
        for (const z of ded) stations.push({ z, p: lerpKey(k, n, (k.z - z) / span), zone: k.zone, crease: false });
      }
    }
  }
  const NS = stations.length;

  // ---- ring points
  const xi = d.track / 2 - S.tireW / 2 - 0.05;
  const ringX = new Float32Array(NS * HALF), ringY = new Float32Array(NS * HALF);
  for (let s = 0; s < NS; s++) {
    const st = stations[s], p = st.p, z = st.z;
    let ya = p.yb, flare = 0;
    for (const az of axles) {
      const dz = z - az;
      if (Math.abs(dz) < archR) ya = Math.max(ya, Math.sqrt(archR * archR - dz * dz));
      const fr = archR + 0.14;
      if (Math.abs(dz) < fr) flare = Math.max(flare, S.flare * (1 - (dz / fr) * (dz / fr)));
    }
    const cs = S.shoulder, cb = S.sill, belt = p.belt;
    ya = Math.min(ya, belt - cs - 0.09);
    const W = p.W + flare;
    const pts = [
      [0, p.yb], [Math.min(xi, W - cb - 0.02), p.yb], [Math.min(xi, W - cb - 0.02), ya], [W - cb, ya], [W, ya + cb],
      [W + p.bulge + 0.006, (ya + cb + belt - cs) / 2], [W, belt - cs], [W - cs * 0.7, belt],
      [Math.min(p.gW, W - cs * 0.7 - 0.012), belt + 0.006], [p.railX, p.railY], [p.topW, p.top], [0, p.top + p.crown],
    ];
    for (let k = 0; k < HALF; k++) { ringX[s * HALF + k] = pts[k][0]; ringY[s * HALF + k] = pts[k][1]; }
  }

  // ---- atlas layout for the livery texture
  const zone1 = (zn) => stations.find((s) => s.zone === zn);
  const zoneEnd = (zn) => { let last = null; for (let i = 0; i < NS - 1; i++) if (stations[i].zone === zn) last = stations[i + 1]; return last; };
  const windSt = zone1('wind'), roofSt = zone1('roof'), backSt = zone1('back') || zone1('cabback'), deckSt = zone1('deck');
  const yTop = roofY + 0.03, hwMax = hw + 0.08;
  const layout = {
    id: spec.id, zF, zR, yTop, y0, hwMax, sx: ATLAS.W / (zF - zR), sy: (ATLAS.L[1] - ATLAS.L[0]) / (yTop - y0),
    st: (ATLAS.T[1] - ATLAS.T[0]) / (2 * hwMax), scx: 256 / (2 * hwMax), scy: (ATLAS.C[1] - ATLAS.C[0]) / (yTop - y0),
    belt: S.belt, sill: keys[2].yb, doors: S.doors, rearDoor: S.rearDoor, axles, archR,
    hoodZ: [zF, windSt ? windSt.z : 0], roofZ: roofSt ? [roofSt.z, (zoneEnd('roof') || roofSt).z] : null,
    fuelZ: axles[1] + archR + 0.25, style: spec.bodyStyle,
  };
  const uvOf = (proj, x, y, z, out) => {
    let cx, cy;
    if (proj === 0) { cx = (zF - z) * layout.sx; cy = ATLAS.L[0] + (yTop - y) * layout.sy; }
    else if (proj === 1) { cx = (z - zR) * layout.sx; cy = ATLAS.R[0] + (yTop - y) * layout.sy; }
    else if (proj === 2) { cx = (zF - z) * layout.sx; cy = ATLAS.T[0] + (hwMax - x) * layout.st; }
    else if (proj === 3) { cx = (x + hwMax) * layout.scx; cy = ATLAS.C[0] + (yTop - y) * layout.scy; }
    else { cx = 256 + (hwMax - x) * layout.scx; cy = ATLAS.C[0] + (yTop - y) * layout.scy; }
    out[0] = cx / ATLAS.W; out[1] = 1 - cy / ATLAS.H;
  };

  // ---- panel assignment
  const inDoor = (z) => z < S.doors[0] - 1e-4 && z > S.doors[1] + 1e-4;
  const sideGlassAt = (z) => S.sideGlass.some((r) => z < r[0] && z > r[1]) && !S.bPillars.some((b) => Math.abs(z - b) < 0.05);
  const trunkBack = !!(S.trunkZones && S.trunkZones.includes('back'));
  const panelOf = (zone, zm, k, half) => {
    const side = half === 0 ? 'L' : 'R';
    if (k >= 8) {
      switch (zone) {
        case 'hood': return 'hood';
        case 'wind': return k === 8 ? 'body' : 'glassF';
        case 'roof': if (k === 8) return sideGlassAt(zm) ? (inDoor(zm) ? 'glassD' + side : 'glassS' + side) : 'body'; return 'body';
        case 'back': return k === 8 ? 'body' : (trunkBack ? 'glassT' : 'glassB');
        case 'cabback': return k === 8 ? 'body' : 'glassB';
        case 'deck': return 'trunk';
        case 'tail': return trunkBack ? 'trunk' : 'body';
        default: return 'body';
      }
    }
    if (k >= 3 && inDoor(zm) && zone !== 'nose' && zone !== 'tail' && zone !== 'bed') return 'door' + side;
    return 'body';
  };

  // ---- build panels
  const panels = new Map();
  const getPanel = (name) => { let p = panels.get(name); if (!p) { p = { pos: [], uv: [], idx: [], vmap: new Map() }; panels.set(name, p); } return p; };
  const uvTmp = [0, 0];
  const vert = (P, s, k, half, sFront, kLow, proj) => {
    const zs = s * 2 + (stations[s].crease && sFront ? 1 : 0);
    const kk = k * 2 + (RING_CREASE[k] && kLow ? 1 : 0);
    const hh = (k === 11 && !RING_CREASE[11]) ? 0 : half;
    const key = (hh * 4096 + zs) * 64 + kk;
    let vi = P.vmap.get(key);
    if (vi === undefined) {
      const x = ringX[s * HALF + k] * (half === 0 ? 1 : -1), y = ringY[s * HALF + k], z = stations[s].z;
      vi = P.pos.length / 3; P.pos.push(x, y, z);
      uvOf(proj, x, y, z, uvTmp); P.uv.push(uvTmp[0], uvTmp[1]);
      P.vmap.set(key, vi);
    }
    return vi;
  };
  for (let s = 0; s < NS - 1; s++) {
    const zone = stations[s].zone, zm = (stations[s].z + stations[s + 1].z) / 2;
    for (let half = 0; half < 2; half++) {
      for (let k = 0; k < HALF - 1; k++) {
        const pn = panelOf(zone, zm, k, half);
        if (!pn) continue;
        const proj = (k <= 7 || (k === 8 && CAB_ZONES.has(zone))) ? half : 2;
        const P = getPanel(pn);
        const A = vert(P, s, k, half, true, true, proj), B = vert(P, s, k + 1, half, true, false, proj);
        const C = vert(P, s + 1, k + 1, half, false, false, proj), D = vert(P, s + 1, k, half, false, true, proj);
        const ax = P.pos[A * 3], ay = P.pos[A * 3 + 1], bx = P.pos[B * 3], by = P.pos[B * 3 + 1];
        const cx = P.pos[C * 3], cy = P.pos[C * 3 + 1], dx = P.pos[D * 3], dy = P.pos[D * 3 + 1];
        const sameAB = Math.abs(ax - bx) + Math.abs(ay - by) < 1e-5, sameDC = Math.abs(dx - cx) + Math.abs(dy - cy) < 1e-5;
        if (sameAB && sameDC) continue;
        if (half === 0) P.idx.push(A, D, B, B, D, C); else P.idx.push(A, B, D, B, C, D);
      }
    }
  }
  // caps
  const cap = (s, panelName, front) => {
    const P = getPanel(panelName);
    const contour = [];
    for (let k = 0; k < HALF; k++) contour.push([ringX[s * HALF + k], ringY[s * HALF + k]]);
    for (let k = HALF - 2; k >= 1; k--) contour.push([-ringX[s * HALF + k], ringY[s * HALF + k]]);
    const clean = [];
    for (const c of contour) { const l = clean[clean.length - 1]; if (!l || Math.abs(l[0] - c[0]) + Math.abs(l[1] - c[1]) > 1e-4) clean.push(c); }
    if (clean.length > 2) { const f = clean[0], l = clean[clean.length - 1]; if (Math.abs(l[0] - f[0]) + Math.abs(l[1] - f[1]) < 1e-4) clean.pop(); }
    const v2 = clean.map((c) => new THREE.Vector2(c[0], c[1]));
    const tris = THREE.ShapeUtils.triangulateShape(v2, []);
    const base = P.pos.length / 3, z = stations[s].z;
    for (const c of clean) { P.pos.push(c[0], c[1], z); uvOf(front ? 3 : 4, c[0], c[1], z, uvTmp); P.uv.push(uvTmp[0], uvTmp[1]); }
    for (const t of tris) {
      const [a, b, c] = t;
      const cross = (v2[b].x - v2[a].x) * (v2[c].y - v2[a].y) - (v2[b].y - v2[a].y) * (v2[c].x - v2[a].x);
      const ccw = cross > 0;
      if (ccw === front) P.idx.push(base + a, base + b, base + c); else P.idx.push(base + a, base + c, base + b);
    }
  };
  cap(0, 'body', true);
  cap(NS - 1, S.tailCapPanel || 'body', false);

  // ---- pivots for detachable panels
  const pivots = {};
  if (windSt) pivots.hood = new THREE.Vector3(0, windSt.p.top, windSt.z);
  if (trunkBack && backSt) pivots.trunk = new THREE.Vector3(0, backSt.p.top, backSt.z);
  else if (deckSt) pivots.trunk = new THREE.Vector3(0, deckSt.p.top, deckSt.z);
  else if (S.tailCapPanel === 'trunk') pivots.trunk = new THREE.Vector3(0, S.bedFloor ?? keys[keys.length - 1].top, zR);
  const doorW = (() => { const st = stations.find((s) => Math.abs(s.z - S.doors[0]) < 1e-3); return st ? st.p.W : hw; })();
  pivots.doorL = new THREE.Vector3(doorW, S.belt, S.doors[0]);
  pivots.doorR = new THREE.Vector3(-doorW, S.belt, S.doors[0]);
  pivots.glassDL = pivots.doorL; pivots.glassDR = pivots.doorR;
  if (pivots.trunk) pivots.glassT = pivots.trunk;

  const out = {};
  for (const [name, P] of panels) {
    if (!P.idx.length) continue;
    const pv = pivots[name];
    const pos = new Float32Array(P.pos);
    if (pv) for (let i = 0; i < pos.length; i += 3) { pos[i] -= pv.x; pos[i + 1] -= pv.y; pos[i + 2] -= pv.z; }
    out[name] = { pos, uv: new Float32Array(P.uv), idx: P.pos.length / 3 > 65535 ? new Uint32Array(P.idx) : new Uint16Array(P.idx), pivot: pv || null };
  }

  const sampleStation = (z) => {
    let best = 0, bd = 1e9;
    for (let s = 0; s < NS; s++) { const dd = Math.abs(stations[s].z - z); if (dd < bd) { bd = dd; best = s; } }
    return stations[best];
  };
  return { S, layout, panels: out, pivots, stations, ringX, ringY, sampleStation, windSt, roofSt, backSt, deckSt, zF, zR, roofY, y0, hw, axles, archR };
}

function getTemplate(spec) {
  let t = TEMPLATES.get(spec.id);
  if (!t) { t = buildTemplate(spec); TEMPLATES.set(spec.id, t); }
  return t;
}

// ------------------------------------------------------------------ wheels (shared geometry per size/style)
const WHEEL_GEO = new Map();
function wheelGeometries(r, w, rim, whitewall, letters) {
  const key = `${r.toFixed(3)}|${w.toFixed(3)}|${rim}|${whitewall}|${letters}`;
  if (WHEEL_GEO.has(key)) return WHEEL_GEO.get(key);
  const rr = r * 0.64; // rim radius
  const prof = [
    [rr * 0.98, -w * 0.5], [r * 0.80, -w * 0.53], [r * 0.95, -w * 0.48], [r, -w * 0.36], [r, w * 0.36], [r * 0.95, w * 0.48],
    [r * 0.88, w * 0.52], [r * 0.80, w * 0.53], [r * 0.72, w * 0.52], [rr * 0.98, w * 0.5],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  let tire = new THREE.LatheGeometry(prof, 20);
  tire.rotateZ(-Math.PI / 2);
  tire = prep(tire, { uv: false });
  {
    const p = tire.attributes.position, n = p.count, c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = p.getX(i), rad = Math.hypot(p.getY(i), p.getZ(i));
      let k = 0.11;
      if (rad > r * 0.99) k = 0.085;
      if (whitewall && x > w * 0.45 && rad > r * 0.74 && rad < r * 0.9) k = 0.92;
      if (letters && x > w * 0.45 && rad > r * 0.8 && rad < r * 0.9) { const a = Math.atan2(p.getZ(i), p.getY(i)); if (Math.sin(a * 9) > 0.55) k = 0.8; }
      c[i * 3] = k; c[i * 3 + 1] = k; c[i * 3 + 2] = k * 1.02;
    }
    tire.setAttribute('color', new THREE.BufferAttribute(c, 3));
  }
  const parts = [];
  const X = () => new THREE.Matrix4().makeRotationZ(-Math.PI / 2);
  const dark = [0.08, 0.08, 0.09];
  let metal = [1, 1, 1], face = [1, 1, 1];
  let spokes = 5, spokeW = 0.22, hub = 0.28, dish = false, painted = false;
  if (rim === 'mag5') { spokes = 5; spokeW = 0.34; hub = 0.3; }
  else if (rim === 'steelie') { dish = true; metal = [0.62, 0.64, 0.68]; face = [0.62, 0.64, 0.68]; painted = true; }
  else if (rim === 'van') { dish = true; metal = [0.15, 0.15, 0.16]; face = [0.15, 0.15, 0.16]; painted = true; }
  else if (rim === 'turbine') { spokes = 12; spokeW = 0.1; hub = 0.32; metal = [0.82, 0.84, 0.88]; }
  else if (rim === 'spoke8') { spokes = 8; spokeW = 0.16; hub = 0.3; }
  else if (rim === 'dogdish') { dish = true; metal = [0.92, 0.88, 0.78]; face = [0.92, 0.88, 0.78]; painted = true; }
  else if (rim === 'cross4') { spokes = 4; spokeW = 0.42; hub = 0.3; metal = [0.95, 0.95, 0.95]; face = metal; painted = true; }
  else if (rim === 'mesh') { spokes = 14; spokeW = 0.07; hub = 0.26; metal = [1.0, 0.78, 0.32]; }
  const lip = new THREE.LatheGeometry([new THREE.Vector2(rr * 0.9, -w * 0.42), new THREE.Vector2(rr, -w * 0.4), new THREE.Vector2(rr, w * 0.4), new THREE.Vector2(rr * 1.04, w * 0.46), new THREE.Vector2(rr * 0.9, w * 0.44)], 16);
  lip.applyMatrix4(X()); parts.push(prep(lip, { vc: metal, uv: false }));
  const back = new THREE.CircleGeometry(rr * 0.92, 16); back.rotateY(Math.PI / 2); back.translate(w * 0.12, 0, 0); parts.push(prep(back, { vc: dark, uv: false }));
  if (dish) {
    const dg = new THREE.LatheGeometry([new THREE.Vector2(0, w * 0.4), new THREE.Vector2(rr * 0.3, w * 0.38), new THREE.Vector2(rr * 0.45, w * 0.3), new THREE.Vector2(rr * 0.9, w * 0.32), new THREE.Vector2(rr * 0.92, w * 0.42)], 16);
    dg.applyMatrix4(X()); parts.push(prep(dg, { vc: face, uv: false }));
    const holes = rim === 'dogdish' ? 0 : 6;
    for (let i = 0; i < holes; i++) { const a = (i / holes) * Math.PI * 2; parts.push(prep(box(0.01, rr * 0.16, rr * 0.16, w * 0.335, Math.cos(a) * rr * 0.66, Math.sin(a) * rr * 0.66, dark), { uv: false })); }
    const capR = rim === 'dogdish' ? rr * 0.55 : rr * 0.3;
    const cap = new THREE.SphereGeometry(capR, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(1, 0.35, 1); cap.applyMatrix4(X()); cap.translate(w * 0.36, 0, 0);
    parts.push(prep(cap, { vc: [1, 1, 1], uv: false }));
  } else {
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2;
      const len = rr * 0.92 - rr * hub;
      const g = new THREE.BoxGeometry(w * 0.12, len, rr * spokeW);
      g.translate(0, rr * hub + len / 2, 0);
      if (rim === 'turbine' || rim === 'mesh') g.applyMatrix4(new THREE.Matrix4().makeRotationY(rim === 'mesh' ? (i % 2 ? 0.5 : -0.5) : 0.35));
      g.applyMatrix4(new THREE.Matrix4().makeRotationX(a));
      g.translate(w * 0.3, 0, 0);
      parts.push(prep(g, { vc: metal, uv: false }));
    }
    const hubG = new THREE.CylinderGeometry(rr * hub, rr * hub * 1.1, w * 0.14, 12); hubG.applyMatrix4(X()); hubG.translate(w * 0.34, 0, 0);
    parts.push(prep(hubG, { vc: metal, uv: false }));
    const nut = new THREE.CylinderGeometry(rr * 0.09, rr * 0.09, w * 0.06, 6); nut.applyMatrix4(X()); nut.translate(w * 0.42, 0, 0);
    parts.push(prep(nut, { vc: rim === 'cross4' ? [0.85, 0.1, 0.1] : [0.9, 0.9, 0.9], uv: false }));
  }
  const rimGeo = mergeOrEmpty(parts);
  const res = { tire, rim: rimGeo, painted };
  WHEEL_GEO.set(key, res);
  return res;
}

// ------------------------------------------------------------------ temps (no per-frame allocations)
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _q1 = new THREE.Quaternion();
const _f = new THREE.Vector3(), _P = new THREE.Vector3(), _D = new THREE.Vector3();

function hash3(x, y, z) { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); }

// part dynamics presets (angle >= 0 = open; sign maps it onto the hinge axis)
const PART_DYN = {
  hood: { axis: 'x', sign: -1, max: 1.05, rest: 0.1, open: [0, 1, 0], lever: 1.1, wind: 0.022, mass: 18, radius: 0.9 },
  trunk: { axis: 'x', sign: 1, max: 1.15, rest: 0.15, open: [0, 1, 0], lever: 1.1, wind: 0.0, mass: 15, radius: 0.7 },
  tailgate: { axis: 'x', sign: -1, max: 1.55, rest: 0.35, open: [0, -0.5, -1], lever: 1.3, wind: 0.0, mass: 20, radius: 0.8 },
  hatch: { axis: 'x', sign: 1, max: 1.3, rest: 0.2, open: [0, 1, -0.3], lever: 1.0, wind: 0.0, mass: 16, radius: 0.7 },
  doorL: { axis: 'y', sign: -1, max: 1.2, rest: 0.3, open: [1, 0, 0], lever: 1.2, wind: -0.012, mass: 22, radius: 0.8 },
  doorR: { axis: 'y', sign: 1, max: 1.2, rest: 0.3, open: [-1, 0, 0], lever: 1.2, wind: -0.012, mass: 22, radius: 0.8 },
  bumperF: { axis: 'z', sign: 1, max: 0.55, rest: 0.3, open: [0, -1, 0], lever: 1.0, wind: 0.0, mass: 12, radius: 0.7 },
  bumperR: { axis: 'z', sign: -1, max: 0.55, rest: 0.3, open: [0, -1, 0], lever: 1.0, wind: 0.0, mass: 12, radius: 0.7 },
  mirrorL: { mass: 2, radius: 0.25 }, mirrorR: { mass: 2, radius: 0.25 }, spoiler: { mass: 8, radius: 0.6 },
};

function paintUV(geo) {
  // UV pointing at a plain-paint texel of the livery atlas (bottom corner of the front cap region)
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2).fill(0.004), 2));
  if (!geo.attributes.color) geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3).fill(1), 3));
  return geo;
}

// ------------------------------------------------------------------ CarModel
export class CarModel {
  constructor(spec, { color = '#d42a1e', number, decal, driverSeed, shirtColor, quality = 'high' } = {}) {
    this.spec = spec;
    const d = spec.dims;
    const T = getTemplate(spec), S = T.S;
    this.T = T; this.S = S;
    this.root = new THREE.Group();
    this.root.name = 'car:' + spec.id;
    this.color = color;
    const seedStr = spec.id + '|' + color + '|' + (number ?? '');
    const rnd = seededRand(seedStr);
    this.number = number ?? (1 + Math.floor(rnd() * 98));
    this.livery = decal || S.livery[Math.floor(rnd() * S.livery.length)] || LIVERIES[0];
    this.sponsorSeed = Math.floor(rnd() * 100000);
    this.quality = quality;
    this.deformables = [];
    this.rigids = [];
    this.parts = {};
    this.glass = {};
    this._ownGeos = [];
    this._ownMats = [];
    this._normalsDirty = false;
    this._pendingDetach = [];
    this.damageLevel = 0;
    this.detachedParts = new Set();
    this.lights = { brake: false, reverse: false, head: true };

    const SH = shared();
    // ---- materials (per car: paint + light lenses)
    this.paintMap = getLiveryTexture(T.layout, { color, livery: this.livery, number: this.number, sponsorSeed: this.sponsorSeed });
    this.paint = makePaintMaterial(this.paintMap, quality);
    this.headMat = new THREE.MeshStandardMaterial({ color: 0xfff8e8, emissive: 0xfff1cc, emissiveIntensity: 2.4, roughness: 0.15, metalness: 0.1 });
    this.tailMat = new THREE.MeshStandardMaterial({ color: 0x7a0806, emissive: 0xff1608, emissiveIntensity: 0.9, roughness: 0.25 });
    this.revMat = new THREE.MeshStandardMaterial({ color: 0xd8d8d8, emissive: 0xffffff, emissiveIntensity: 0.0, roughness: 0.2 });
    this.flareMat = new THREE.SpriteMaterial({ map: flareTexture(), color: 0xfff0cc, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0.0, fog: false });
    this._ownMats.push(this.paint, this.headMat, this.tailMat, this.revMat, this.flareMat);

    // ---- body panels
    const panelMesh = (name, mat, { cast = true, deform = true } = {}) => {
      const P = T.panels[name]; if (!P) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(P.pos.slice(), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(P.uv, 2));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(P.pos.length).fill(1), 3));
      g.setIndex(new THREE.BufferAttribute(P.idx, 1));
      g.computeVertexNormals();
      g.computeBoundingSphere(); g.boundingSphere.radius += 0.35;
      this._ownGeos.push(g);
      const m = new THREE.Mesh(g, mat);
      m.castShadow = cast; m.receiveShadow = true; m.name = name;
      if (deform) this._registerDeformable(m, P.pivot);
      return m;
    };
    this.body = panelMesh('body', this.paint);
    this.root.add(this.body);

    const makePart = (name, meshName, dynKey) => {
      const m = panelMesh(meshName, this.paint); if (!m) return null;
      const pivot = new THREE.Group(); pivot.name = 'pivot:' + name;
      const pv = T.panels[meshName].pivot; if (pv) pivot.position.copy(pv);
      pivot.add(m); this.root.add(pivot);
      return this._addPart(name, pivot, dynKey, m);
    };
    makePart('hood', 'hood', 'hood');
    const trunkDyn = S.tailCapPanel === 'trunk' && !S.trunkZones ? 'tailgate' : (S.trunkZones ? 'hatch' : 'trunk');
    makePart('trunk', 'trunk', trunkDyn);
    makePart('doorL', 'doorL', 'doorL');
    makePart('doorR', 'doorR', 'doorR');

    // ---- glass
    const glassMesh = (meshName, which, parentPart) => {
      const m = panelMesh(meshName, SH.glass, { cast: false });
      if (!m) return null;
      m.renderOrder = 2;
      if (parentPart && this.parts[parentPart]) this.parts[parentPart].pivot.add(m);
      else this.root.add(m);
      (this.glass[which] ||= []).push(m);
      return m;
    };
    this.windshield = glassMesh('glassF', 'windshield');
    glassMesh('glassB', 'rear');
    glassMesh('glassT', 'rear', 'trunk');
    glassMesh('glassSL', 'left'); glassMesh('glassSR', 'right');
    glassMesh('glassDL', 'left', 'doorL'); glassMesh('glassDR', 'right', 'doorR');

    this._buildDetails(T, S, d, rnd);
    this._buildWheels(T, S, d);
    this._buildInteriorAndDriver(T, S, d, { driverSeed: driverSeed ?? seedStr, shirtColor });

    // ---- offsets used by other modules
    const ws = T.windSt, rs = T.roofSt || T.windSt;
    this.windshieldOffset = new THREE.Vector3(0, ws && rs ? (ws.p.top + rs.p.top) / 2 : T.roofY - 0.2, ws && rs ? (ws.z + rs.z) / 2 : d.length * 0.18);
    this.setLights({ brake: false, reverse: false, head: true });
  }

  // ---------------------------------------------------------------- construction helpers
  _registerDeformable(mesh, pivot) {
    const pos = mesh.geometry.attributes.position.array;
    if (!mesh.geometry.boundingSphere) { mesh.geometry.computeBoundingSphere(); mesh.geometry.boundingSphere.radius += 0.3; }
    const bs = mesh.geometry.boundingSphere;
    this.deformables.push({
      mesh, geo: mesh.geometry, pos, orig: pos.slice(), col: mesh.geometry.attributes.color?.array || null,
      offset: pivot ? pivot.clone() : new THREE.Vector3(), center: bs.center.clone(), radius: bs.radius, dirty: false,
    });
  }

  _addPart(name, pivot, dynKey, mesh) {
    const dyn = PART_DYN[dynKey || name] || { mass: 10, radius: 0.5 };
    const bb = new THREE.Box3();
    if (mesh) { mesh.geometry.computeBoundingBox(); bb.copy(mesh.geometry.boundingBox).translate(mesh.position); } else bb.setFromObject(pivot);
    const center = bb.getCenter(new THREE.Vector3()).add(pivot.position);
    const part = { name, pivot, mesh, dyn, damage: 0, loose: false, detached: false, angle: 0, vel: 0, center, baseRot: pivot.rotation.clone(), requested: false };
    this.parts[name] = part;
    return part;
  }

  _addRigid(obj, anchor) {
    this.rigids.push({ obj, base: obj.position.clone(), anchor: anchor.clone(), off: new THREE.Vector3() });
  }

  _geo(g) { this._ownGeos.push(g); return g; }

  _buildDetails(T, S, d, rnd) {
    const SH = shared();
    const zF = T.zF, zR = T.zR, hw = T.hw;
    const nose = T.stations[0].p, tail = T.stations[T.stations.length - 1].p;
    const chromeParts = [], trimF = [], trimR = [];
    const L = S.lamps;
    this.headlightOffsets = []; this.taillightOffsets = []; this.exhaustOffsets = [];

    // ---- headlights
    const headGeos = [];
    if (L.type === 'popup') {
      this.popups = [];
      const st = T.sampleStation(L.z);
      for (const sx of [1, -1]) {
        const pod = new THREE.Group();
        const shell = new THREE.Mesh(this._geo(paintUV(chamferBox(L.w, L.h, 0.22, 0.02))), this.paint);
        shell.castShadow = true;
        const lens = new THREE.Mesh(this._geo(new THREE.PlaneGeometry(L.w * 0.86, L.h * 0.7)), this.headMat);
        lens.position.set(0, 0, 0.112);
        pod.add(shell, lens);
        const topY = st.p.top - (st.p.top - st.p.belt) * 0.3;
        pod.userData.downY = topY - L.h * 0.5 - 0.004; pod.userData.upY = topY + L.h * 0.45;
        pod.position.set(sx * L.x, pod.userData.upY, L.z);
        this.root.add(pod);
        this.popups.push(pod);
        this._addRigid(pod, pod.position);
        this.headlightOffsets.push(new THREE.Vector3(sx * L.x, pod.userData.upY, L.z + 0.12));
      }
      this._popT = 1;
      for (const sx of [1, -1]) { const g = new THREE.PlaneGeometry(0.24, 0.045); g.translate(sx * (hw - 0.32), nose.belt - 0.06, zF + 0.004); headGeos.push(prep(g)); }
    } else {
      for (const sx of [1, -1]) {
        const x = sx * L.x;
        if (L.type === 'round') {
          const lamps = L.quad ? [[x, L.r], [x - sx * L.r * 2.25, L.r * 0.85]] : [[x, L.r]];
          for (const [lx, r] of lamps) {
            const g = new THREE.CircleGeometry(r, 14); g.translate(lx, L.y, zF + 0.012); headGeos.push(prep(g));
            const bz = new THREE.TorusGeometry(r * 1.08, r * 0.16, 5, 14); bz.translate(lx, L.y, zF + 0.012); trimF.push(prep(bz, { vc: [1, 1, 1] }));
            this.headlightOffsets.push(new THREE.Vector3(lx, L.y, zF + 0.02));
          }
        } else {
          const g = new THREE.PlaneGeometry(L.w, L.h); g.translate(x, L.y, zF + 0.012); headGeos.push(prep(g));
          const fr = new THREE.PlaneGeometry(L.w + 0.045, L.h + 0.045); fr.translate(x, L.y, zF + 0.006); trimF.push(prep(fr, { vc: S.grille.chrome ? [1, 1, 1] : [0.1, 0.1, 0.11] }));
          this.headlightOffsets.push(new THREE.Vector3(x, L.y, zF + 0.02));
        }
      }
    }
    const headGeo = mergeOrEmpty(headGeos);
    if (headGeo) { this.headLens = new THREE.Mesh(this._geo(headGeo), this.headMat); this.root.add(this.headLens); this._addRigid(this.headLens, new THREE.Vector3(0, L.y, zF)); }
    // flares (one per side)
    this.flares = [];
    const flareCheck = (renderer, scene, camera) => this._updateFlares(camera);
    for (const sx of [1, -1]) {
      const o = this.headlightOffsets.find((h) => Math.sign(h.x) === sx); if (!o) continue;
      const sp = new THREE.Sprite(this.flareMat);
      sp.position.copy(o); sp.position.z += 0.06; sp.scale.setScalar(L.type === 'slit' ? 0.7 : 0.85);
      sp.renderOrder = 5;
      sp.onBeforeRender = flareCheck;
      this.root.add(sp); this.flares.push(sp);
      this._addRigid(sp, o);
    }

    // ---- grille
    const G = S.grille;
    {
      const gw = G.x * 2, gh = G.y1 - G.y0;
      const g = new THREE.PlaneGeometry(gw, gh); g.translate(0, (G.y0 + G.y1) / 2, zF + 0.008);
      const gm = new THREE.Mesh(this._geo(g), grilleMat(G.kind, G.chrome));
      this.root.add(gm); this._addRigid(gm, new THREE.Vector3(0, (G.y0 + G.y1) / 2, zF));
      if (G.redline) { const r = new THREE.PlaneGeometry(gw, 0.018); r.translate(0, G.y0 - 0.02, zF + 0.009); trimF.push(prep(r, { vc: [0.9, 0.05, 0.05] })); }
    }
    // ---- plates
    const plateSeed = Math.floor(rnd() * 1000);
    const B = S.bumpers;
    const plateF = new THREE.Mesh(this._geo(new THREE.PlaneGeometry(0.32, 0.16)), plateMat(plateSeed));
    {
      const pr = new THREE.Mesh(this._geo(new THREE.PlaneGeometry(0.32, 0.16)), plateMat(plateSeed));
      pr.rotation.y = Math.PI;
      let py = Math.min(S.tails.y - 0.14, tail.belt - 0.2); if (py < tail.yb + 0.14) py = tail.yb + 0.14;
      pr.position.set(0, py, zR - 0.008);
      if (S.trunkZones && this.parts.trunk) { pr.position.sub(this.parts.trunk.pivot.position); this.parts.trunk.pivot.add(pr); }
      else { this.root.add(pr); this._addRigid(pr, pr.position); }
    }

    // ---- taillights + reverse
    const TL = S.tails, tailGeos = [], revGeos = [];
    const tz = zR - 0.006;
    for (const sx of [1, -1]) {
      if (TL.type === 'strip') {
        const w = TL.x1 - TL.x0; const g = new THREE.PlaneGeometry(TL.x0 === 0 ? TL.x1 : w, TL.h); g.rotateY(Math.PI);
        g.translate(sx * (TL.x0 === 0 ? TL.x1 / 2 : (TL.x0 + TL.x1) / 2), TL.y, tz); tailGeos.push(prep(g));
      } else {
        const w = TL.x1 - TL.x0; const g = new THREE.PlaneGeometry(w, TL.h); g.rotateY(Math.PI); g.translate(sx * (TL.x0 + TL.x1) / 2, TL.y, tz); tailGeos.push(prep(g));
        if (TL.type === 'bar') { const g2 = new THREE.PlaneGeometry(w, TL.h * 0.22); g2.rotateY(Math.PI); g2.translate(sx * (TL.x0 + TL.x1) / 2, TL.y, tz - 0.002); trimR.push(prep(g2, { vc: [1, 1, 1] })); }
      }
      this.taillightOffsets.push(new THREE.Vector3(sx * (TL.x0 + TL.x1) / 2, TL.y, zR));
      const rg = new THREE.PlaneGeometry(0.09, Math.min(0.07, TL.h * 0.6)); rg.rotateY(Math.PI);
      if (TL.type === 'vbar') rg.translate(sx * (TL.x0 + TL.x1) / 2, TL.y - TL.h / 2 - 0.05, tz - 0.001);
      else rg.translate(sx * Math.max(0.2, TL.x0 - 0.08), TL.y, tz - 0.001);
      revGeos.push(prep(rg));
    }
    const onTrunk = !!(S.trunkZones && this.parts.trunk);
    const tailParent = onTrunk ? this.parts.trunk.pivot : this.root;
    const tailOff = onTrunk ? this.parts.trunk.pivot.position : new THREE.Vector3();
    const tailGeo = mergeOrEmpty(tailGeos), revGeo = mergeOrEmpty(revGeos);
    if (tailGeo) { tailGeo.translate(-tailOff.x, -tailOff.y, -tailOff.z); this.tailLens = new THREE.Mesh(this._geo(tailGeo), this.tailMat); tailParent.add(this.tailLens); if (!onTrunk) this._addRigid(this.tailLens, new THREE.Vector3(0, TL.y, zR)); }
    if (revGeo) { revGeo.translate(-tailOff.x, -tailOff.y, -tailOff.z); this.revLens = new THREE.Mesh(this._geo(revGeo), this.revMat); tailParent.add(this.revLens); if (!onTrunk) this._addRigid(this.revLens, new THREE.Vector3(0, TL.y, zR)); }

    // ---- bumpers (detachable)
    const bumperMat = B.kind === 'chrome' ? SH.chrome : B.kind === 'black' ? SH.trim : this.paint;
    const mkBumper = (name, z, wHalf, front) => {
      const g = chamferBox(wHalf * 2, B.h, B.depth, Math.min(0.035, B.h * 0.3));
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), ax = Math.abs(x) / wHalf;
        if (ax > 0.82) { const t = (ax - 0.82) / 0.18; p.setZ(i, p.getZ(i) - (front ? 1 : -1) * t * t * 0.14); p.setX(i, x * (1 - t * 0.04)); }
      }
      g.computeVertexNormals();
      paintUV(g);
      const pivotX = front ? wHalf - 0.06 : -(wHalf - 0.06);
      g.translate(-pivotX, 0, 0);
      g.computeBoundingSphere(); g.boundingSphere.radius += 0.3;
      const m = new THREE.Mesh(this._geo(g), bumperMat);
      m.castShadow = true;
      const pivot = new THREE.Group(); pivot.position.set(pivotX, B.y + B.h / 2, z);
      pivot.add(m); this.root.add(pivot);
      this._registerDeformable(m, pivot.position);
      if (B.guard && front) {
        const gg = [];
        for (const sx of [1, -1]) gg.push(cyl(0.03, 0.03, 0.42, 8, [1, 1, 1], new THREE.Matrix4().makeTranslation(sx * 0.42 - pivotX, 0.22, 0.04)));
        gg.push(cyl(0.03, 0.03, 0.9, 8, [1, 1, 1], new THREE.Matrix4().makeRotationZ(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(-pivotX, 0.43, 0.04))));
        const gm = new THREE.Mesh(this._geo(mergeOrEmpty(gg)), SH.chromeVC); gm.castShadow = true; pivot.add(gm);
      }
      if (front) {
        plateF.position.set(-pivotX, 0, B.depth * 0.5 + 0.006);
        if (B.kind === 'black' && B.h < 0.12) plateF.position.y = -0.01;
        pivot.add(plateF);
      }
      return this._addPart(name, pivot, name, m);
    };
    mkBumper('bumperF', zF + B.depth * 0.5 - 0.035, nose.W + 0.035, true);
    mkBumper('bumperR', zR - B.depth * 0.5 + 0.035, tail.W + 0.035, false);

    // ---- mirrors (detachable)
    {
      const zm = S.mirrorsAt, st = T.sampleStation(zm), big = !!S.bigMirrors;
      for (const sx of [1, -1]) {
        const g = chamferBox(big ? 0.08 : 0.14, big ? 0.24 : 0.09, big ? 0.06 : 0.13, 0.02);
        g.translate(sx * (big ? 0.12 : 0.1), 0, 0);
        const arm = new THREE.BoxGeometry(big ? 0.14 : 0.08, 0.025, 0.03); arm.translate(sx * (big ? 0.05 : 0.03), big ? -0.1 : -0.02, 0);
        const merged = mergeGeometries([prep(g, { vc: [1, 1, 1] }), prep(arm, { vc: [0.15, 0.15, 0.15] })], false);
        const p = merged.attributes.position, c = merged.attributes.color;
        for (let i = 0; i < p.count; i++) if (p.getZ(i) < -(big ? 0.025 : 0.06)) c.setXYZ(i, 0.25, 0.3, 0.38);
        merged.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2).fill(0.004), 2));
        const m = new THREE.Mesh(this._geo(merged), this.paint); m.castShadow = true;
        const pivot = new THREE.Group(); pivot.position.set(sx * (st.p.W - 0.01), st.p.belt + (big ? 0.18 : 0.07), zm);
        pivot.add(m); this.root.add(pivot);
        this._addPart(sx > 0 ? 'mirrorL' : 'mirrorR', pivot, sx > 0 ? 'mirrorL' : 'mirrorR', m);
        this._addRigid(pivot, pivot.position);
      }
    }

    // ---- spoiler / roll bar (detachable "spoiler")
    if (S.spoiler) {
      const sp = S.spoiler; let geo = null, mat = this.paint, extra = null;
      const anchor = new THREE.Vector3();
      if (sp.kind === 'lip') {
        const st = T.sampleStation(zR + 0.12);
        geo = paintUV(chamferBox(2 * (st.p.W - 0.08), 0.05, 0.16, 0.015).rotateX(-0.18));
        anchor.set(0, st.p.top + st.p.crown + 0.03, zR + 0.12);
      } else if (sp.kind === 'roof') {
        const be = T.backSt;
        geo = paintUV(chamferBox(2 * (be.p.topW + 0.06), 0.035, 0.26, 0.015).rotateX(0.22));
        anchor.set(0, be.p.top + be.p.crown + 0.012, be.z - 0.06);
      } else if (sp.kind === 'wing') {
        const st = T.sampleStation(zR + 0.24), span = 2 * (st.p.W - 0.04);
        const parts = [prep(chamferBox(span, 0.045, 0.34, 0.018).rotateX(-0.12), { vc: [1, 1, 1] })];
        for (const sx of [1, -1]) {
          parts.push(box(0.03, 0.30, 0.1, sx * span * 0.33, -0.16, 0.02, [0.1, 0.1, 0.1]));
          parts.push(box(0.025, 0.16, 0.38, sx * span / 2, -0.02, 0, [1, 1, 1]));
        }
        geo = paintUV(mergeOrEmpty(parts));
        anchor.set(0, st.p.top + 0.31, zR + 0.24);
      } else if (sp.kind === 'rollbar') {
        const z = sp.z, yb0 = sp.y0, yt = sp.y1, x = hw - 0.12, H = yt - yb0;
        const dk = [0.12, 0.12, 0.12];
        const parts = [];
        for (const sx of [1, -1]) parts.push(cyl(0.035, 0.035, H, 8, dk, new THREE.Matrix4().makeTranslation(sx * x, H / 2, 0)));
        parts.push(cyl(0.035, 0.035, 2 * x + 0.07, 8, dk, new THREE.Matrix4().makeRotationZ(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(0, H, 0))));
        const diag = Math.hypot(2 * x, H);
        parts.push(cyl(0.03, 0.03, diag, 8, dk, new THREE.Matrix4().makeRotationZ(Math.atan2(2 * x, H)).premultiply(new THREE.Matrix4().makeTranslation(0, H / 2, 0))));
        parts.push(box(1.1, 0.1, 0.12, 0, H + 0.09, 0.02, [0.1, 0.1, 0.1]));
        for (let i = 0; i < 4; i++) { const t = new THREE.TorusGeometry(0.05, 0.01, 4, 10); t.translate(-0.39 + i * 0.26, H + 0.09, 0.081); parts.push(prep(t, { vc: [1, 1, 1] })); }
        geo = paintUV(mergeOrEmpty(parts));
        mat = SH.chromeVC;
        anchor.set(0, yb0, z);
        const lg = [];
        for (let i = 0; i < 4; i++) { const c = new THREE.CircleGeometry(0.045, 10); c.translate(-0.39 + i * 0.26, H + 0.09, 0.082); lg.push(prep(c)); }
        extra = new THREE.Mesh(this._geo(mergeOrEmpty(lg)), this.headMat);
      }
      if (geo) {
        const m = new THREE.Mesh(this._geo(geo), mat); m.castShadow = true;
        const pivot = new THREE.Group(); pivot.position.copy(anchor); pivot.add(m);
        if (extra) pivot.add(extra);
        this.root.add(pivot);
        this._addPart('spoiler', pivot, 'spoiler', m);
        this._addRigid(pivot, anchor);
      }
    }

    // ---- hood scoop (child of the hood)
    if (S.scoop && this.parts.hood) {
      const hp = this.parts.hood.pivot.position;
      const sz = (T.windSt.z + zF) / 2 + 0.1;
      const st = T.sampleStation(sz);
      const g = chamferBox(0.5, 0.1, 0.72, 0.03);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { const z = p.getZ(i); if (p.getY(i) > 0) p.setY(i, p.getY(i) - Math.max(0, z + 0.36) * 0.06); }
      g.computeVertexNormals();
      paintUV(g);
      const m = new THREE.Mesh(this._geo(g), this.paint); m.castShadow = true;
      m.position.set(0, st.p.top + st.p.crown + 0.035 - hp.y, sz - hp.z);
      const opening = new THREE.PlaneGeometry(0.42, 0.055); opening.translate(0, 0.0, 0.362);
      const om = new THREE.Mesh(this._geo(opening), SH.trim); om.position.copy(m.position);
      this.parts.hood.pivot.add(m, om);
      this._registerDeformable(m, hp);
      this.deformables[this.deformables.length - 1].center.add(m.position);
      // fix: deformation works in pivot space, so bake the mesh offset into its geometry instead
      g.translate(m.position.x, m.position.y, m.position.z); m.position.set(0, 0, 0);
      this.deformables[this.deformables.length - 1].orig = g.attributes.position.array.slice();
      g.computeBoundingSphere(); g.boundingSphere.radius += 0.3;
      this.deformables[this.deformables.length - 1].center.copy(g.boundingSphere.center);
      this.deformables[this.deformables.length - 1].radius = g.boundingSphere.radius;
    }
    // ---- louvers on the wedge engine deck (child of trunk)
    if (S.louvers && this.parts.trunk) {
      const tp = this.parts.trunk.pivot.position, st = T.sampleStation(-1.5);
      const g = new THREE.PlaneGeometry(st.p.topW * 1.5, 0.6); g.rotateX(-Math.PI / 2 + 0.07);
      const m = new THREE.Mesh(this._geo(g), SH.louver);
      m.position.set(0, st.p.top + st.p.crown + 0.008 - tp.y, -1.5 - tp.z);
      this.parts.trunk.pivot.add(m);
    }

    // ---- exhausts, roof rack, window trim -> one chrome trim mesh
    const nEx = S.exhausts;
    const exX = nEx === 1 ? [-(tail.W - 0.35)] : nEx === 2 ? [tail.W - 0.3, -(tail.W - 0.3)] : [0.12, 0.24, -0.12, -0.24];
    for (const x of exX) {
      const y = tail.yb + 0.05, z = zR - 0.02;
      const mtx = new THREE.Matrix4().makeRotationX(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(x, y, z + 0.05));
      trimR.push(cyl(0.042, 0.042, 0.2, 10, [1, 1, 1], mtx));
      const inner = new THREE.CircleGeometry(0.033, 10); inner.rotateY(Math.PI); inner.translate(x, y, z - 0.051); trimR.push(prep(inner, { vc: [0.05, 0.05, 0.05] }));
      this.exhaustOffsets.push(new THREE.Vector3(x, y, z - 0.06));
    }
    if (S.roofRack && T.roofSt) {
      const r0 = T.roofSt.z - 0.25, r1 = (T.backSt ? T.backSt.z : zR + 0.4) + 0.1, ry = T.roofSt.p.top + T.roofSt.p.crown + 0.045, rx = T.roofSt.p.topW - 0.02;
      for (const sx of [1, -1]) {
        chromeParts.push(cyl(0.018, 0.018, r0 - r1, 6, [1, 1, 1], new THREE.Matrix4().makeRotationX(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(sx * rx, ry, (r0 + r1) / 2))));
        for (const z of [r0, r1]) chromeParts.push(box(0.04, 0.05, 0.05, sx * rx, ry - 0.025, z, [0.1, 0.1, 0.1]));
      }
      for (const z of [r0 - 0.35, (r0 + r1) / 2, r1 + 0.35]) chromeParts.push(cyl(0.014, 0.014, rx * 2, 6, [0.9, 0.9, 0.9], new THREE.Matrix4().makeRotationZ(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(0, ry + 0.01, z))));
    }
    const tfGeo = mergeOrEmpty(trimF), trGeo = mergeOrEmpty(trimR);
    if (tfGeo) { const m = new THREE.Mesh(this._geo(tfGeo), SH.chromeVC); this.root.add(m); this._addRigid(m, new THREE.Vector3(0, L.y, zF)); }
    if (trGeo) { const m = new THREE.Mesh(this._geo(trGeo), SH.chromeVC); this.root.add(m); this._addRigid(m, new THREE.Vector3(0, S.tails.y, zR)); }
    const chromeGeo = mergeOrEmpty(chromeParts);
    if (chromeGeo) { this.trimMesh = new THREE.Mesh(this._geo(chromeGeo), SH.chromeVC); this.root.add(this.trimMesh); }
  }

  _buildWheels(T, S, d) {
    const SH = shared();
    const r = d.wheelRadius, w = S.tireW;
    const geos = wheelGeometries(r, w, S.rim, S.whitewall, !!S.raisedLetters);
    const rimMat = geos.painted ? SH.paintedVC : SH.chromeVC;
    const hw = d.track / 2, hl = d.wheelbase / 2;
    const mounts = [[hw, hl], [-hw, hl], [hw, -hl], [-hw, -hl]];
    this.wheels = [];
    mounts.forEach(([x, z]) => {
      const pivot = new THREE.Group(); pivot.position.set(x, 0, z);
      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();
      const flip = new THREE.Group(); if (x < 0) flip.rotation.y = Math.PI;
      const tire = new THREE.Mesh(geos.tire, SH.rubber); tire.castShadow = true; tire.receiveShadow = true;
      const rim = new THREE.Mesh(geos.rim, rimMat);
      flip.add(tire, rim); spinGroup.add(flip); steerGroup.add(spinGroup); pivot.add(steerGroup);
      this.root.add(pivot);
      this.wheels.push({ pivot, steerGroup, spinGroup, wheel: spinGroup, baseY: 0, tire, rim, detached: false });
    });
    this._wheelR = r; this._wheelW = w;
  }

  _buildInteriorAndDriver(T, S, d, { driverSeed, shirtColor }) {
    const SH = shared();
    const ws = T.windSt, rs = T.roofSt || T.windSt, be = T.backSt || T.roofSt;
    const roofTop = rs ? rs.p.top : T.roofY;
    const yFloor = T.stations[2].p.yb + 0.09;
    const belt = S.belt;
    // fit the seated driver between the foot well and the roof: feet ~0.33 below the hip, head top SEATED_HEAD_TOP above
    const footY = T.stations[2].p.yb + 0.035, FEET = 0.33;
    const scale = Math.max(0.74, Math.min(1, (roofTop - 0.045 - footY) / (FEET + SEATED_HEAD_TOP)));
    const minHip = footY + FEET * scale, maxHip = roofTop - 0.045 - SEATED_HEAD_TOP * scale;
    const hipY = Math.max(minHip, Math.min(belt - 0.32, maxHip));
    const seatZ = rs ? rs.z - 0.16 * scale - (S.cabRear !== undefined ? 0.05 : 0) : 0;
    const seatX = d.track * 0.235;
    this.seatOffset = new THREE.Vector3(seatX, hipY, seatZ);
    const wheelC = new THREE.Vector3(seatX, hipY + SEATED_HAND_POS.y * scale, seatZ + SEATED_HAND_POS.z * scale);

    const sc = hexVC(S.seatColor), dk = [0.13, 0.13, 0.14], md = [0.24, 0.24, 0.26];
    const parts = [];
    const cabW = (rs ? rs.p.gW : T.hw - 0.1) - 0.05;
    const zFront = ws ? ws.z - 0.05 : 0.5, zBack = be ? be.z + 0.05 : -0.8;
    parts.push(box(cabW * 2, 0.04, zFront - zBack, 0, yFloor, (zFront + zBack) / 2, dk));
    parts.push(box(0.22, 0.14, zFront - zBack, 0, yFloor + 0.07, (zFront + zBack) / 2, md));
    const dashZ = Math.min(zFront - 0.12, wheelC.z + 0.28);
    parts.push(box(cabW * 2, 0.2, 0.36, 0, belt - 0.07, dashZ + 0.06, dk));
    parts.push(box(0.36 * scale, 0.1, 0.04, seatX, belt - 0.02, dashZ - 0.12, [0.05, 0.05, 0.05]));
    for (const sx of [1, -1]) {
      const x = sx * seatX;
      parts.push(box(0.46 * scale, 0.12, 0.48 * scale, x, hipY - 0.07, seatZ + 0.06, sc));
      parts.push(box(0.46 * scale, 0.62 * scale, 0.12, x, hipY + 0.26 * scale, seatZ - 0.2, sc, -0.22));
      parts.push(box(0.26 * scale, 0.16 * scale, 0.1, x, hipY + 0.64 * scale, seatZ - 0.27, sc, -0.22));
    }
    if (be && rs && (seatZ - be.z) > 0.9) {
      const rz = seatZ - 0.85;
      parts.push(box(cabW * 1.9, 0.14, 0.44, 0, hipY - 0.06, rz, sc));
      parts.push(box(cabW * 1.9, 0.5, 0.12, 0, hipY + 0.2, rz - 0.24, sc, -0.2));
    }
    const tilt = new THREE.Matrix4().makeRotationX(-0.35);
    const wr = SEATED_HAND_POS.x * scale;
    const rimG = new THREE.TorusGeometry(wr, 0.022, 5, 16); rimG.applyMatrix4(tilt); rimG.translate(wheelC.x, wheelC.y, wheelC.z); parts.push(prep(rimG, { vc: [0.06, 0.06, 0.06] }));
    const spk = new THREE.BoxGeometry(wr * 2, 0.03, 0.02); spk.applyMatrix4(tilt); spk.translate(wheelC.x, wheelC.y, wheelC.z); parts.push(prep(spk, { vc: [0.5, 0.5, 0.52] }));
    const col = new THREE.CylinderGeometry(0.03, 0.035, 0.4, 6); col.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2 - 0.35)); col.translate(wheelC.x, wheelC.y - 0.06, wheelC.z + 0.19); parts.push(prep(col, { vc: dk }));
    const geo = mergeOrEmpty(parts);
    if (geo) { this.interior = new THREE.Mesh(this._geo(geo), SH.interior); this.interior.receiveShadow = true; this.root.add(this.interior); }

    this.driverVariant = pickVariant(driverSeed);
    this.driverShirt = shirtColor || SHIRTS[Math.floor(seededRand(driverSeed + 'shirt')() * SHIRTS.length) % SHIRTS.length];
    try {
      this.driver = createSeatedDriver({ shirtColor: this.driverShirt, variant: this.driverVariant });
      this.driver.root.position.copy(this.seatOffset);
      this.driver.root.scale.setScalar(scale);
      this.root.add(this.driver.root);
      this._driverHeadBase = this.driver.head ? this.driver.head.rotation.clone() : null;
    } catch (e) { console.error('[cars] driver build failed', e); this.driver = null; }
    this._driverScale = scale;
  }

  // ---------------------------------------------------------------- runtime API
  /** i: 0 FL, 1 FR, 2 RL, 3 RR. steer (rad, + = toward car's left), spin (rad accumulated, + = rolling forward), compression 0..1, suspOffset (m) */
  setWheelState(i, { steer = 0, spin = 0, compression = 0, suspOffset = 0 } = {}) {
    const w = this.wheels[i]; if (!w) return;
    w.steerGroup.rotation.y = Number.isFinite(steer) ? steer : 0;
    w.spinGroup.rotation.x = Number.isFinite(spin) ? spin % (Math.PI * 2) : 0;
    let o = suspOffset; if (!(o > -0.45)) o = -0.45; if (o > 0.32) o = 0.32;
    w.pivot.position.y = w.baseY + o;
    if (i === 3 && this._normalsDirty) this._flushNormals();
  }

  /** Dent the body. localPoint/localDir in car-local space (dir = push direction into the car; flipped if it points outward), strength 0..1+ */
  applyDeformation(localPoint, localDir, strength) {
    try { return this._deform(localPoint, localDir, strength); } catch (e) { console.error('[cars] deform failed', e); return null; }
  }

  _deform(localPoint, localDir, strength) {
    if (!(strength > 0.01) || !localPoint || !Number.isFinite(localPoint.x + localPoint.y + localPoint.z)) return null;
    const s = Math.min(strength, 2.5);
    const d = this.spec.dims;
    _P.copy(localPoint);
    _D.copy(localDir || _v1.set(0, 0, 0)); if (_D.lengthSq() < 1e-8) _D.set(-_P.x, 0, -_P.z);
    _D.normalize();
    if (!Number.isFinite(_D.x + _D.y + _D.z)) _D.set(-Math.sign(_P.x) || 0, 0, -Math.sign(_P.z) || -1).normalize();
    _v1.set(_P.x, _P.y - 0.2, _P.z);
    if (_D.dot(_v1) > 0) _D.negate();
    const cx = Math.abs(_P.x) / (d.width / 2), cz = Math.abs(_P.z) / (d.length / 2);
    const corner = 1 + 0.6 * Math.min(1, Math.max(0, (cx - 0.45) * 2.2)) * Math.min(1, Math.max(0, (cz - 0.55) * 2.6));
    const R = 0.32 + 0.38 * Math.min(s, 1.6);
    const amount = 0.11 * s * corner;
    const maxD = 0.3 * corner;
    const R2 = R * R;
    for (const df of this.deformables) {
      if (!df.mesh.visible) continue;
      if (df.mesh.parent && !df.mesh.parent.visible) continue;
      const px = _P.x - df.offset.x, py = _P.y - df.offset.y, pz = _P.z - df.offset.z;
      const dcx = px - df.center.x, dcy = py - df.center.y, dcz = pz - df.center.z;
      const lim = df.radius + R;
      if (dcx * dcx + dcy * dcy + dcz * dcz > lim * lim) continue;
      const pos = df.pos, orig = df.orig, col = df.col;
      let touched = false;
      for (let i = 0; i < pos.length; i += 3) {
        const dx = pos[i] - px, dy = pos[i + 1] - py, dz = pos[i + 2] - pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R2) continue;
        const t = 1 - d2 / R2, f = t * t;
        const ox = orig[i], oy = orig[i + 1], oz = orig[i + 2];
        const wx = ox + df.offset.x, wy = oy + df.offset.y, wz = oz + df.offset.z;
        const n = 0.5 + 1.0 * hash3(wx * 7.1, wy * 7.3, wz * 6.7);
        const a = amount * f * n;
        // crumple: main push + a little sideways/vertical buckling so panels fold instead of just bending
        const cr = a * 0.28 * (hash3(wz * 5.3, wx * 3.1, wy * 4.7) - 0.5);
        const nx = pos[i] + _D.x * a + _D.z * cr, ny = pos[i + 1] + _D.y * a * 0.8 - a * 0.14 * (hash3(wz, wx, wy) - 0.3), nz = pos[i + 2] + _D.z * a - _D.x * cr;
        let ex = nx - ox, ey = ny - oy, ez = nz - oz;
        const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
        if (el > maxD) { const k = maxD / el; ex *= k; ey *= k; ez *= k; }
        pos[i] = ox + ex; pos[i + 1] = oy + ey; pos[i + 2] = oz + ez;
        if (col) { const c = Math.max(0.5, 1 - Math.min(el, maxD) * 1.9); if (c < col[i]) { col[i] = c; col[i + 1] = c * 0.97; col[i + 2] = c * 0.94; } }
        touched = true;
      }
      if (touched) { df.dirty = true; this._normalsDirty = true; }
    }
    for (const r of this.rigids) {
      const dx = r.anchor.x - _P.x, dy = r.anchor.y - _P.y, dz = r.anchor.z - _P.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= R2) continue;
      const t = 1 - d2 / R2, a = amount * t * t * 0.7;
      r.off.addScaledVector(_D, a);
      if (r.off.length() > maxD) r.off.setLength(maxD);
      r.obj.position.copy(r.base).add(r.off);
    }
    for (const name in this.parts) {
      const p = this.parts[name];
      if (!p || !p.pivot || p.detached || !p.dyn) continue;
      const dist = p.center.distanceTo(_P);
      const k = Math.max(0, 1 - dist / (p.dyn.radius + R));
      if (k <= 0) continue;
      p.damage += s * k * 0.75;
      if (!p.loose && p.damage > 0.35 && p.dyn.axis) { p.loose = true; p.vel += 2.5 * s; }
      if (p.damage > 1.1 && !p.requested) { p.requested = true; this._pendingDetach.push(name); }
    }
    let shattered = null;
    if (s > 0.55) {
      for (const which in this.glass) {
        for (const m of this.glass[which]) {
          if (!m.visible || (m.parent && !m.parent.visible)) continue;
          const df = this.deformables.find((x) => x.mesh === m);
          if (!df) continue;
          _v2.copy(df.center).add(df.offset);
          if (_v2.distanceTo(_P) < df.radius * 0.55 + R * 0.6) {
            m.visible = false;
            (shattered ||= []).push(m.localToWorld(df.center.clone()));
          }
        }
      }
    }
    return shattered;
  }

  _flushNormals() {
    this._normalsDirty = false;
    for (const df of this.deformables) {
      if (!df.dirty) continue;
      df.dirty = false;
      df.geo.computeVertexNormals();
      df.geo.attributes.position.needsUpdate = true;
      if (df.geo.attributes.color) df.geo.attributes.color.needsUpdate = true;
    }
  }

  /** Detach a named part. Returns {object (world-space, removed from the car root), halfExtents, mass} or null if already gone. */
  detachPart(name) {
    try { return this._detach(name); } catch (e) { console.error('[cars] detach failed', e); return null; }
  }

  _detach(name) {
    if (name && name.startsWith('wheel')) {
      const i = { wheelFL: 0, wheelFR: 1, wheelRL: 2, wheelRR: 3 }[name];
      const w = this.wheels[i]; if (!w || w.detached) return null;
      w.detached = true; w.pivot.visible = false;
      this.root.updateMatrixWorld(true);
      const obj = new THREE.Group();
      w.spinGroup.matrixWorld.decompose(obj.position, obj.quaternion, _v1);
      const f = w.spinGroup.children[0];
      const t = new THREE.Mesh(w.tire.geometry, w.tire.material), rm = new THREE.Mesh(w.rim.geometry, w.rim.material);
      t.castShadow = true;
      t.rotation.y = rm.rotation.y = f.rotation.y;
      obj.add(t, rm);
      obj.userData.sharedGeometry = true;
      this.detachedParts.add(name);
      return { object: obj, halfExtents: { x: this._wheelW / 2, y: this._wheelR, z: this._wheelR }, mass: 20 };
    }
    const p = this.parts[name];
    if (!p || p.detached || !p.pivot) return null;
    p.detached = true; p.loose = false;
    p.pivot.visible = false;
    this.detachedParts.add(name);
    this.root.updateMatrixWorld(true);
    const box3 = new THREE.Box3(), tmpB = new THREE.Box3();
    const meshes = [];
    for (const c of p.pivot.children) {
      if (!c.isMesh || !c.visible) continue;
      c.geometry.computeBoundingBox();
      tmpB.copy(c.geometry.boundingBox).applyMatrix4(c.matrix);
      box3.union(tmpB); meshes.push(c);
    }
    if (!meshes.length) return null;
    const center = box3.getCenter(new THREE.Vector3()), size = box3.getSize(new THREE.Vector3());
    const obj = new THREE.Group(); obj.name = 'part:' + name;
    const geos = [];
    for (const c of meshes) {
      const g = c.geometry.clone();
      const m = new THREE.Mesh(g, c.material); m.castShadow = c.castShadow; m.renderOrder = c.renderOrder;
      m.position.copy(c.position).sub(center); m.quaternion.copy(c.quaternion);
      obj.add(m); geos.push(g);
    }
    p.pivot.updateMatrixWorld(true);
    _v1.copy(center).applyMatrix4(p.pivot.matrixWorld);
    p.pivot.matrixWorld.decompose(_v2, _q1, _v3);
    obj.position.copy(_v1); obj.quaternion.copy(_q1);
    obj.userData.ownedGeometries = geos;
    obj.userData.dispose = () => { for (const g of geos) g.dispose(); };
    const half = { x: Math.max(0.03, size.x / 2), y: Math.max(0.03, size.y / 2), z: Math.max(0.03, size.z / 2) };
    return { object: obj, halfExtents: half, mass: p.dyn.mass || 10 };
  }

  /** Parts that took enough damage to fall off since the last call (VEHICLE may poll this and call detachPart). */
  takePendingDetach() { return this._pendingDetach.length ? this._pendingDetach.shift() : null; }

  partState(name) { const p = this.parts[name]; return p && p.pivot ? { damage: p.damage, loose: p.loose, detached: p.detached } : null; }

  /** Shatter glass. which = 'windshield'|'rear'|'left'|'right'|'all'. Returns world positions of panes broken now. */
  shatterGlass(which = 'all') {
    const out = [];
    try {
      const keys = which === 'all' ? Object.keys(this.glass) : [which];
      this.root.updateMatrixWorld(true);
      for (const k of keys) for (const m of this.glass[k] || []) {
        if (!m.visible || (m.parent && !m.parent.visible)) continue;
        m.visible = false;
        out.push(m.localToWorld(m.geometry.boundingSphere.center.clone()));
      }
    } catch (e) { console.error('[cars] shatter failed', e); }
    return out;
  }

  /** 0..1 visual wear (dirt, scratches, rust, cracked windshield); smoke/fire are FX module's job. */
  setDamageLevel(level) {
    const l = Math.max(0, Math.min(1, level || 0));
    this.damageLevel = l;
    this.paint.userData.uGrime.value = l;
    if (this.paint.clearcoat !== undefined) this.paint.clearcoat = 0.75 * (1 - l * 0.8);
    this.paint.roughness = 0.42 + l * 0.3;
    if (this.windshield) this.windshield.material = l >= 0.45 ? shared().glassCracked : shared().glass;
  }

  setLights({ brake = false, reverse = false, head } = {}) {
    if (head !== undefined) this.lights.head = head;
    this.lights.brake = brake; this.lights.reverse = reverse;
    this.tailMat.emissiveIntensity = brake ? 4.5 : 0.9;
    this.revMat.emissiveIntensity = reverse ? 2.8 : 0.0;
    this.headMat.emissiveIntensity = this.lights.head ? 1.9 : 0.15;
  }

  /** Real SpotLights for the local car's headlights (expensive, off by default). */
  setHeadlightReal(on) {
    if (on && !this._spots) {
      this._spots = [];
      for (const sx of [1, -1]) {
        const o = this.headlightOffsets.find((h) => Math.sign(h.x) === sx) || new THREE.Vector3(sx * 0.6, 0, this.T.zF);
        const sl = new THREE.SpotLight(0xfff0d0, 40, 45, 0.5, 0.6, 1.4);
        sl.position.copy(o); sl.target.position.set(o.x * 0.6, o.y - 1.2, o.z + 20);
        this.root.add(sl, sl.target); this._spots.push(sl);
      }
    } else if (!on && this._spots) {
      for (const sl of this._spots) { this.root.remove(sl, sl.target); sl.dispose?.(); }
      this._spots = null;
    }
  }

  _updateFlares(camera) {
    const e = this.root.matrixWorld.elements;
    _v1.set(e[8], e[9], e[10]).normalize();
    _v2.setFromMatrixPosition(this.root.matrixWorld);
    _v3.setFromMatrixPosition(camera.matrixWorld).sub(_v2);
    const dist = _v3.length() || 1;
    const dot = _v1.dot(_v3) / dist;
    const vis = this.lights.head && dot > 0 ? dot * dot : 0;
    this.flareMat.opacity = vis * (this.popups ? Math.max(0, this._popT ?? 1) : 1) * 0.8;
  }

  /**
   * Convenience for Car.ejectDriver: spawns the matching ragdoll at the seat (same character/shirt, seated pose,
   * car-collision grace period), optionally smashes the windshield, hides the seated driver.
   * Returns {ragdoll, glass: Vector3[]} or null. The caller owns the ragdoll (fixedUpdate/update/dispose).
   */
  ejectDriver(ctx, velocity = null, { shatter = true, angularVelocity = null } = {}) {
    try {
      if (this.driver && !this.driver.root.visible) return null;
      this.root.updateMatrixWorld(true);
      const glass = shatter ? this.shatterGlass('windshield') : [];
      const p = this.root.localToWorld(this.seatOffset.clone());
      const q = this.root.getWorldQuaternion(new THREE.Quaternion());
      const ragdoll = new Ragdoll(ctx, { position: p, quaternion: q, velocity: velocity || new THREE.Vector3(), angularVelocity, variant: this.driverVariant, shirtColor: this.driverShirt, pose: 'seated', ignoreCarsFor: 0.6 });
      this.setDriverVisible(false);
      return { ragdoll, glass };
    } catch (e) { console.error('[cars] ejectDriver failed', e); return null; }
  }

  /** Show/hide the driver mesh (hidden after ejection). */
  setDriverVisible(v) { if (this.driver) this.driver.root.visible = !!v; }

  setColor(color) {
    if (color === this.color) return;
    this.color = color;
    const t = getLiveryTexture(this.T.layout, { color, livery: this.livery, number: this.number, sponsorSeed: this.sponsorSeed });
    releaseLiveryTexture(this.paintMap);
    this.paintMap = t; this.paint.map = t; this.paint.needsUpdate = true;
  }

  /** Per-frame: loose part hinge physics, pop-ups, driver sway, batched normals. car = public Car state (optional). */
  update(dt, car) {
    try { this._update(dt, car); } catch (e) { if (!this._warned) { this._warned = true; console.error('[cars] model update failed', e); } }
  }

  _update(dt, car) {
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > 0.05) dt = 0.05;
    const q = car && car.quaternion ? car.quaternion : this.root.quaternion;
    if (!this._prevVel) { this._prevVel = new THREE.Vector3(); this._acc = new THREE.Vector3(); this._lastPos = new THREE.Vector3().copy(this.root.position); this._vel = new THREE.Vector3(); }
    if (car && car.velocity) this._vel.copy(car.velocity);
    else { this._vel.copy(this.root.position).sub(this._lastPos).divideScalar(dt); this._lastPos.copy(this.root.position); }
    _v1.copy(this._vel).sub(this._prevVel).divideScalar(dt);
    if (_v1.lengthSq() > 400 * 400) _v1.setLength(400);
    this._acc.lerp(_v1, Math.min(1, dt * 12));
    this._prevVel.copy(this._vel);
    _q1.copy(q).invert();
    _f.set(0, GRAVITY, 0).sub(this._acc).applyQuaternion(_q1);
    const speed = this._vel.length();

    for (const name in this.parts) {
      const p = this.parts[name];
      if (!p || !p.pivot || !p.loose || p.detached || !p.dyn.axis) continue;
      const dy = p.dyn;
      const tq = (_f.x * dy.open[0] + _f.y * dy.open[1] + _f.z * dy.open[2]) * dy.lever
        + dy.wind * speed * speed + (Math.random() - 0.5) * speed * 1.8;
      const acc = tq - 9 * (p.angle - dy.rest) - 3.2 * p.vel;
      p.vel += acc * dt;
      p.angle += p.vel * dt;
      if (p.angle < 0) { p.angle = 0; if (p.vel < 0) p.vel = -p.vel * 0.3; }
      if (p.angle > dy.max) { p.angle = dy.max; if (p.vel > 0) p.vel = -p.vel * 0.3; }
      const a = p.angle * dy.sign;
      p.pivot.rotation.set(p.baseRot.x + (dy.axis === 'x' ? a : 0), p.baseRot.y + (dy.axis === 'y' ? a : 0), p.baseRot.z + (dy.axis === 'z' ? a : 0));
    }
    if (this.popups) {
      const target = this.lights.head ? 1 : 0;
      const t0 = this._popT;
      this._popT += Math.sign(target - this._popT) * Math.min(Math.abs(target - this._popT), dt * 3);
      if (t0 !== this._popT || !this._popInit) {
        this._popInit = true;
        const e = this._popT * this._popT * (3 - 2 * this._popT);
        for (const r of this.rigids) {
          const pod = r.obj; if (!pod.userData || pod.userData.downY === undefined) continue;
          pod.position.y = pod.userData.downY + (pod.userData.upY - pod.userData.downY) * e + r.off.y;
        }
      }
    }
    if (this.driver && this.driver.head && this._driverHeadBase && this.driver.root.visible) {
      const h = this.driver.head, b = this._driverHeadBase;
      const lat = Math.max(-1, Math.min(1, _f.x / 12)), lon = Math.max(-1, Math.min(1, _f.z / 12));
      h.rotation.z += ((b.z - lat * 0.35) - h.rotation.z) * Math.min(1, dt * 8);
      h.rotation.x += ((b.x - lon * 0.25) - h.rotation.x) * Math.min(1, dt * 8);
    }
    if (this._normalsDirty) this._flushNormals();
  }

  /** Restore deformation, parts, glass, driver. */
  repair() {
    for (const df of this.deformables) {
      df.pos.set(df.orig);
      if (df.col) df.col.fill(1);
      df.dirty = true;
    }
    this._normalsDirty = true; this._flushNormals();
    for (const r of this.rigids) { r.off.set(0, 0, 0); r.obj.position.copy(r.base); }
    for (const name in this.parts) {
      const p = this.parts[name]; if (!p || !p.pivot) continue;
      p.detached = false; p.loose = false; p.damage = 0; p.angle = 0; p.vel = 0; p.requested = false;
      p.pivot.visible = true; p.pivot.rotation.copy(p.baseRot);
    }
    for (const w of this.wheels) { w.detached = false; w.pivot.visible = true; }
    for (const k in this.glass) for (const m of this.glass[k]) m.visible = true;
    this._pendingDetach.length = 0;
    this.detachedParts.clear();
    this.setDamageLevel(0);
    this.setDriverVisible(true);
    if (this.popups) this._popInit = false;
  }

  dispose() {
    this.setHeadlightReal(false);
    for (const g of this._ownGeos) g.dispose();
    for (const m of this._ownMats) m.dispose();
    this._ownGeos.length = 0; this._ownMats.length = 0;
    releaseLiveryTexture(this.paintMap); this.paintMap = null;
    try { this.driver?.dispose?.(); } catch {}
    this.root.removeFromParent();
  }
}
export { getTemplate as _getCarTemplate };
