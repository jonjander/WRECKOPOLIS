// Lofted car body shell (owned by CARS). Per-style cross-section keys (styles.js) are interpolated into dense stations;
// each station is a half ring of RING points mirrored to the other side. The ring has a rolled sill, a 3-point side
// bulge, a rounded shoulder, a 2-segment glass/pillar band, a rounded roof rail and a crowned top, plus real wheel-arch
// cut-outs (the ring bottom steps up around each wheel). Panels (body, hood, trunk, doors, glass panes) come out as
// separate indexed geometries in CAR-LOCAL space (no pivot offsets: the skinned mesh's bones do the hinging).
import * as THREE from 'three';
import { ATLAS } from './textures.js';

export const RING = 19;
// split normals at ring point k (crease between segment k-1 and k)
const RING_CREASE = [true, true, true, true, false, false, false, false, false, true, false, true, true, false, true, false, false, false, false];
// segment index ranges (segment k = point k -> k+1)
export const SEG = { SIDE_LAST: 11, PILLAR0: 12, PILLAR1: 13, TOP0: 14 };
const CAB_ZONES = new Set(['wind', 'roof', 'back', 'cabback', 'step']);

function lerpKey(a, b, t) {
  const o = {};
  for (const k of ['yb', 'W', 'belt', 'top', 'gW', 'railX', 'railY', 'topW', 'crown', 'bulge']) o[k] = a[k] + (b[k] - a[k]) * t;
  return o;
}

export function buildShell(spec, S) {
  const d = spec.dims;
  const y0 = -d.wheelRadius, hw = d.width / 2;
  const axles = [d.wheelbase / 2, -d.wheelbase / 2];
  const archR = d.wheelRadius + S.archGap;
  const keys = S.keys;
  const zF = keys[0].z, zR = keys[keys.length - 1].z;
  const roofY = y0 + d.height;

  // ---- stations (denser than the old 0.17 m; 13 forced stations per arch for round wheel arches)
  const forced = [];
  forced.push(S.doors[0], S.doors[1]);
  if (S.rearDoor) forced.push(S.rearDoor[1]);
  for (const r of S.sideGlass) forced.push(r[0], r[1]);
  for (const b of S.bPillars) forced.push(b + 0.05, b - 0.05);
  for (const az of axles) for (let j = -6; j <= 6; j++) forced.push(az + (j / 6) * archR * 0.985);
  forced.push(axles[0] + archR + 0.1, axles[0] - archR - 0.1, axles[1] + archR + 0.1, axles[1] - archR - 0.1);
  const stations = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const prev = stations[stations.length - 1];
    const crease = !prev || Math.abs(prev.z - k.z) < 1e-4 || (i > 0 && keys[i - 1].zone !== k.zone && !k.smooth);
    stations.push({ z: k.z, p: k, zone: k.zone, crease });
    if (i < keys.length - 1) {
      const n = keys[i + 1];
      if (n.z < k.z - 1e-4) {
        const span = k.z - n.z, steps = Math.max(1, Math.ceil(span / 0.145));
        let zs = [];
        const fz = forced.filter((f) => f < k.z - 0.02 && f > n.z + 0.02);
        for (let j = 1; j < steps; j++) { const z = k.z - (span * j) / steps; if (!fz.some((f) => Math.abs(f - z) < 0.04)) zs.push(z); }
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
  const ringX = new Float32Array(NS * RING), ringY = new Float32Array(NS * RING);
  const archAt = new Float32Array(NS); // wheel-arch height at the station (y of the side's bottom edge)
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
    archAt[s] = ya;
    const W = p.W + flare;
    const xin = Math.min(xi, W - cb - 0.02);
    const sideLo = ya + cb, sideHi = belt - cs;
    const bul = p.bulge + 0.006;
    const gx = Math.min(p.gW, W - cs * 0.7 - 0.012), gy = belt + 0.006;
    const rx = p.railX, ry = p.railY;
    const pts = [
      [0, p.yb], [xin, p.yb], [xin, ya], [W - cb, ya],
      [W - cb * 0.22, ya + cb * 0.32],                              // rolled sill
      [W, sideLo],
      [W + bul * 0.6, sideLo + (sideHi - sideLo) * 0.22],
      [W + bul, sideLo + (sideHi - sideLo) * 0.5],
      [W + bul * 0.6, sideLo + (sideHi - sideLo) * 0.78],
      [W, sideHi],
      [W - cs * 0.24, sideHi + cs * 0.68],                           // rounded shoulder
      [W - cs * 0.7, belt],
      [gx, gy],                                                       // glass base / hood edge start
      [gx + (rx - gx) * 0.55, gy + (ry - gy) * 0.55],
      [rx, ry],                                                       // roof rail
      [p.topW + (rx - p.topW) * 0.38, p.top - (p.top - ry) * 0.12],  // rounded roof edge
      [p.topW, p.top],
      [p.topW * 0.5, p.top + p.crown * 0.78],
      [0, p.top + p.crown],
    ];
    for (let k = 0; k < RING; k++) { ringX[s * RING + k] = pts[k][0]; ringY[s * RING + k] = pts[k][1]; }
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
    grille: S.grille, badge: String(spec.name || spec.id).split(' ')[0],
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
    if (k >= SEG.PILLAR0) {
      const pillar = k <= SEG.PILLAR1;
      switch (zone) {
        case 'hood': return 'hood';
        case 'wind': return pillar ? 'body' : 'glassF';
        case 'roof': if (pillar) return sideGlassAt(zm) ? (inDoor(zm) ? 'glassD' + side : 'glassS' + side) : 'body'; return 'body';
        case 'back': return pillar ? 'body' : (trunkBack ? 'glassT' : 'glassB');
        case 'cabback': return pillar ? 'body' : 'glassB';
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
    const hh = (k === RING - 1 && !RING_CREASE[RING - 1]) ? 0 : half;
    const key = ((hh * 4096 + zs) * 64 + kk) * 8 + proj;
    let vi = P.vmap.get(key);
    if (vi === undefined) {
      const x = ringX[s * RING + k] * (half === 0 ? 1 : -1), y = ringY[s * RING + k], z = stations[s].z;
      vi = P.pos.length / 3; P.pos.push(x, y, z);
      uvOf(proj, x, y, z, uvTmp); P.uv.push(uvTmp[0], uvTmp[1]);
      P.vmap.set(key, vi);
    }
    return vi;
  };
  for (let s = 0; s < NS - 1; s++) {
    const zone = stations[s].zone, zm = (stations[s].z + stations[s + 1].z) / 2;
    for (let half = 0; half < 2; half++) {
      for (let k = 0; k < RING - 1; k++) {
        const pn = panelOf(zone, zm, k, half);
        if (!pn) continue;
        const proj = (k <= SEG.SIDE_LAST || (k <= SEG.PILLAR1 && CAB_ZONES.has(zone))) ? half : 2;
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
    for (let k = 0; k < RING; k++) contour.push([ringX[s * RING + k], ringY[s * RING + k]]);
    for (let k = RING - 2; k >= 1; k--) contour.push([-ringX[s * RING + k], ringY[s * RING + k]]);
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

  // ---- pivots for detachable panels (hinge positions, car-local)
  const pivots = {};
  if (windSt) pivots.hood = new THREE.Vector3(0, windSt.p.top, windSt.z);
  if (trunkBack && backSt) pivots.trunk = new THREE.Vector3(0, backSt.p.top, backSt.z);
  else if (deckSt) pivots.trunk = new THREE.Vector3(0, deckSt.p.top, deckSt.z);
  else if (S.tailCapPanel === 'trunk') pivots.trunk = new THREE.Vector3(0, S.bedFloor ?? keys[keys.length - 1].top, zR);
  const doorW = (() => { const st = stations.find((s) => Math.abs(s.z - S.doors[0]) < 1e-3); return st ? st.p.W : hw; })();
  pivots.doorL = new THREE.Vector3(doorW, S.belt, S.doors[0]);
  pivots.doorR = new THREE.Vector3(-doorW, S.belt, S.doors[0]);

  const geos = {};
  for (const [name, P] of panels) {
    if (!P.idx.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(P.uv, 2));
    g.setIndex(P.idx);
    g.computeVertexNormals();
    geos[name] = g;
  }

  const sampleStation = (z) => {
    let best = 0, bd = 1e9;
    for (let s = 0; s < NS; s++) { const dd = Math.abs(stations[s].z - z); if (dd < bd) { bd = dd; best = s; } }
    return stations[best];
  };
  const stationIndex = (z) => { let best = 0, bd = 1e9; for (let s = 0; s < NS; s++) { const dd = Math.abs(stations[s].z - z); if (dd < bd) { bd = dd; best = s; } } return best; };
  /** Ring point k of station s (car's left side, +x). */
  const ringPt = (s, k, out = new THREE.Vector3()) => out.set(ringX[s * RING + k], ringY[s * RING + k], stations[s].z);
  /** Ring point k interpolated at any z (left side). */
  const ringAt = (z, k, out = new THREE.Vector3()) => {
    let i = 0; while (i < NS - 2 && stations[i + 1].z > z) i++;
    const a = stations[i], b = stations[i + 1];
    const t = Math.abs(a.z - b.z) < 1e-6 ? 0 : Math.max(0, Math.min(1, (a.z - z) / (a.z - b.z)));
    return out.set(ringX[i * RING + k] + (ringX[(i + 1) * RING + k] - ringX[i * RING + k]) * t, ringY[i * RING + k] + (ringY[(i + 1) * RING + k] - ringY[i * RING + k]) * t, z);
  };
  return { layout, panels: geos, pivots, stations, ringX, ringY, archAt, sampleStation, stationIndex, ringPt, ringAt, windSt, roofSt, backSt, deckSt, zF, zR, roofY, y0, hw, axles, archR, uvOf };
}
