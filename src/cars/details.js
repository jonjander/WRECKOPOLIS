// Car detail pieces (owned by CARS): lamps + housings, grille, bumpers + plates, mirrors, door handles, window trim and
// gaskets, wipers, antenna, exhausts, spoilers / roof racks / bull bars per style, hood scoop, louvers, interior.
// Everything is added to the PieceBuilder `B` (opaque) in CAR-LOCAL space with the bone of the part it rides on.
// lod: 'shared' = drawn near and far, 'near' = near LOD only (small details), 'far' = far LOD only.
import * as THREE from 'three';
import { MAT, hexVC, box, cyl, chamferBox, roundBox, sweep, quad } from './builder.js';
import { DETAIL_UV } from './textures.js';
import { SEATED_HAND_POS, SEATED_HEAD_TOP } from '../ragdoll/character.js';

const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const CHROME = [0.95, 0.95, 0.97], BLACK = [0.045, 0.045, 0.05], DARK = [0.025, 0.025, 0.03];
const HEAD_VC = [1.0, 0.97, 0.9], TAIL_VC = [0.62, 0.035, 0.025], REV_VC = [0.85, 0.85, 0.85], AMBER_VC = [1.0, 0.5, 0.06];

/** Mirror a geometry to the car's right side (x -> -x) keeping winding. */
function mirrorX(g) { g.scale(-1, 1, 1); const idx = g.index; if (idx) { const a = idx.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; } } else { const p = g.attributes.position; for (let i = 0; i < p.count; i += 3) for (const k of ['position', 'normal', 'uv']) { const at = g.attributes[k]; if (!at) continue; for (let c = 0; c < at.itemSize; c++) { const t = at.getComponent(i + 1, c); at.setComponent(i + 1, c, at.getComponent(i + 2, c)); at.setComponent(i + 2, c, t); } } } g.computeVertexNormals(); return g; }

export function buildDetails(ctx) {
  const { B, T, S, d, rnd, bone, out } = ctx;
  const zF = T.zF, zR = T.zR, hw = T.hw;
  const nose = T.stations[0].p, tail = T.stations[T.stations.length - 1].p;
  const L = S.lamps, TL = S.tails, G = S.grille, BP = S.bumpers;
  const UVP = DETAIL_UV.paint, UVW = DETAIL_UV.white;
  const chromeTrim = !!G.chrome;
  const trimVC = chromeTrim ? CHROME : BLACK, trimMat = chromeTrim ? MAT.chrome : MAT.trim;
  out.headlightOffsets = []; out.taillightOffsets = []; out.exhaustOffsets = [];
  const add = (g, o) => B.add(g, o);

  // ================================================================= headlights
  if (L.type === 'popup') {
    out.popups = [];
    const st = T.sampleStation(L.z);
    const topY = st.p.top - (st.p.top - st.p.belt) * 0.3;
    for (const sx of [1, -1]) {
      const b = sx > 0 ? bone.popupL : bone.popupR;
      const upY = topY + L.h * 0.45, downY = topY - L.h * 0.5 - 0.004;
      const x = sx * L.x;
      add(xf(chamferBox(L.w, L.h, 0.24, 0.022, 3), x, upY, L.z), { bone: b, mat: MAT.paint, uv: UVP });
      add(xf(chamferBox(L.w * 0.9, L.h * 0.76, 0.02, 0.01), x, upY, L.z + 0.115), { bone: b, mat: MAT.trim, vc: BLACK });
      add(xf(chamferBox(L.w * 0.82, L.h * 0.62, 0.02, 0.008), x, upY, L.z + 0.124), { bone: b, mat: MAT.head, vc: HEAD_VC, tag: 'lamp:head:' + (sx > 0 ? 'L' : 'R') });
      add(xf(box(0.008, L.h * 0.62, 0.006), x, upY, L.z + 0.136), { bone: b, mat: MAT.chrome, vc: CHROME, lod: 'near' });
      out.popups.push({ bone: b, upY, downY, x, z: L.z });
      out.headlightOffsets.push(V3(x, upY, L.z + 0.13));
    }
    // front corner indicators + low "running" lights in the nose
    for (const sx of [1, -1]) {
      add(xf(chamferBox(0.26, 0.05, 0.03, 0.01), sx * (hw - 0.34), nose.belt - 0.06, zF + 0.004), { mat: MAT.amber, vc: AMBER_VC, tag: 'lamp:amber:F' + (sx > 0 ? 'L' : 'R') });
    }
  } else {
    for (const sx of [1, -1]) {
      const side = sx > 0 ? 'L' : 'R';
      const x = sx * L.x;
      if (L.type === 'round') {
        const lamps = L.quad ? [[x, L.r], [x - sx * L.r * 2.25, L.r * 0.85]] : [[x, L.r]];
        for (const [lx, r] of lamps) {
          const z = zF + 0.01;
          const bucket = cyl(r * 1.05, r * 1.12, 0.05, 12, { r: [Math.PI / 2, 0, 0], t: [lx, L.y, z - 0.02], open: true });
          add(bucket, { mat: MAT.chrome, vc: chromeTrim ? CHROME : [0.3, 0.3, 0.32], lod: 'near' });
          const bz = new THREE.TorusGeometry(r * 1.1, r * 0.13, 3, 14); bz.translate(lx, L.y, z + 0.004);
          add(bz, { mat: trimMat, vc: chromeTrim ? CHROME : [0.08, 0.08, 0.09] });
          const lens = new THREE.SphereGeometry(r, 12, 3, 0, Math.PI * 2, 0, Math.PI * 0.5); lens.scale(1, 0.24, 1); lens.rotateX(Math.PI / 2); lens.translate(lx, L.y, z - 0.012);
          add(lens, { mat: MAT.head, vc: HEAD_VC, tag: 'lamp:head:' + side });
          add(xf(box(r * 1.4, 0.006, 0.004), lx, L.y, z + 0.014), { mat: MAT.chrome, vc: [0.8, 0.8, 0.8], lod: 'near' });
          out.headlightOffsets.push(V3(lx, L.y, z + 0.02));
        }
        // amber indicator under the outer lamp
        add(xf(chamferBox(0.13, 0.045, 0.03, 0.01), x, BP.y + BP.h + 0.05, zF + 0.0), { mat: MAT.amber, vc: AMBER_VC, tag: 'lamp:amber:F' + side });
      } else {
        // rect / slit: recessed housing frame + lens + chrome divider (80s look)
        const w = L.w, h = L.h, z = zF + 0.008;
        add(xf(chamferBox(w + 0.05, h + 0.045, 0.05, 0.012), x, L.y, z - 0.012), { mat: trimMat, vc: chromeTrim ? CHROME : [0.07, 0.07, 0.08] });
        add(xf(chamferBox(w, h, 0.03, Math.min(0.012, h * 0.2)), x, L.y, z + 0.006), { mat: MAT.head, vc: HEAD_VC, tag: 'lamp:head:' + side });
        if (L.type !== 'slit') add(xf(box(0.008, h * 0.92, 0.008), x - sx * w * 0.18, L.y, z + 0.022), { mat: MAT.chrome, vc: [0.75, 0.75, 0.78], lod: 'near' });
        out.headlightOffsets.push(V3(x, L.y, z + 0.02));
        // wrap-around amber corner lamp
        const ax = sx * (Math.abs(x) + w / 2 + 0.07);
        if (Math.abs(ax) < hw - 0.04) add(xf(chamferBox(0.07, h * 0.9, 0.035, 0.01), ax, L.y, z), { mat: MAT.amber, vc: AMBER_VC, tag: 'lamp:amber:F' + side });
        else add(xf(chamferBox(0.16, 0.04, 0.03, 0.008), x, L.y - h / 2 - 0.045, z), { mat: MAT.amber, vc: AMBER_VC, tag: 'lamp:amber:F' + side });
      }
    }
  }
  // side marker lamps on the front fenders (70s/80s US look), near only
  {
    const zm = T.axles[0] + T.archR + 0.12;
    if (zm < zF - 0.08) for (const sx of [1, -1]) {
      const p = T.ringAt(zm, 7);
      const g = chamferBox(0.012, 0.035, 0.1, 0.004); g.translate(sx * (p.x + 0.004), p.y - 0.02, zm);
      add(g, { mat: MAT.amber, vc: AMBER_VC, lod: 'near' });
    }
  }

  // ================================================================= grille
  {
    const gw = G.x * 2, gh = G.y1 - G.y0, gy = (G.y0 + G.y1) / 2;
    const z = zF + 0.004;
    add(quad(gw, gh, 0, gy, z - 0.012), { mat: G.chrome ? MAT.grille : MAT.trim, uv: { rect: DETAIL_UV.grille } });
    // surround frame
    const fr = 0.022;
    add(xf(chamferBox(gw + fr * 2, fr, 0.04, 0.008), 0, G.y1 + fr / 2, z), { mat: trimMat, vc: G.chrome ? CHROME : BLACK, lod: 'near' });
    add(xf(chamferBox(gw + fr * 2, fr, 0.04, 0.008), 0, G.y0 - fr / 2, z), { mat: trimMat, vc: G.chrome ? CHROME : BLACK, lod: 'near' });
    for (const sx of [1, -1]) add(xf(chamferBox(fr, gh, 0.04, 0.008), sx * (G.x + fr / 2), gy, z), { mat: trimMat, vc: G.chrome ? CHROME : BLACK, lod: 'near' });
    // 3D bars
    if (G.kind === 'bars' || G.kind === 'slats' || G.kind === 'cross') {
      const nb = G.kind === 'slats' ? Math.max(3, Math.round(gh / 0.045)) : Math.max(2, Math.round(gh / 0.07));
      for (let i = 1; i < nb; i++) add(xf(box(gw - 0.01, 0.012, 0.018), 0, G.y0 + gh * i / nb, z - 0.004), { mat: G.chrome ? MAT.chrome : MAT.trim, vc: G.chrome ? [0.88, 0.88, 0.9] : [0.12, 0.12, 0.13], lod: 'near' });
      if (G.kind !== 'slats') add(xf(box(0.018, gh - 0.01, 0.02), 0, gy, z - 0.002), { mat: G.chrome ? MAT.chrome : MAT.trim, vc: G.chrome ? CHROME : BLACK, lod: 'near' });
    }
    // centre emblem
    if (G.kind !== 'slot') {
      const em = new THREE.CylinderGeometry(0.035, 0.035, 0.012, 12); em.rotateX(Math.PI / 2); em.translate(0, gy, z + 0.01);
      add(em, { mat: MAT.chrome, vc: [1, 0.85, 0.3], lod: 'near' });
    }
    if (G.redline) add(xf(box(gw, 0.016, 0.006), 0, G.y0 - 0.03, z + 0.002), { mat: MAT.gloss, vc: [0.85, 0.05, 0.05] });
  }

  // ================================================================= taillights
  {
    const tz = zR - 0.004;
    const lens = (w, h, x, y, mat, vc, tag, dz = 0) => add(xf(chamferBox(w, h, 0.03, Math.min(0.01, h * 0.2)), x, y, tz - dz), { mat, vc, tag });
    for (const sx of [1, -1]) {
      const side = sx > 0 ? 'L' : 'R';
      const xc = sx * (TL.x0 + TL.x1) / 2, w = TL.x1 - TL.x0;
      if (TL.type === 'strip') {
        const ww = TL.x0 === 0 ? TL.x1 : w, xx = sx * (TL.x0 === 0 ? TL.x1 / 2 : (TL.x0 + TL.x1) / 2);
        add(xf(chamferBox(ww + 0.02, TL.h + 0.03, 0.03, 0.01), xx, TL.y, tz + 0.01), { mat: MAT.trim, vc: BLACK });
        lens(ww * 0.62, TL.h, xx + sx * ww * 0.19, TL.y, MAT.tail, TAIL_VC, 'lamp:tail:' + side);
        lens(ww * 0.14, TL.h, xx - sx * ww * 0.1, TL.y, MAT.rev, REV_VC, 'lamp:rev:' + side);
        lens(ww * 0.18, TL.h, xx - sx * ww * 0.4, TL.y, MAT.amber, AMBER_VC, 'lamp:amber:R' + side);
        // ribbed lens (80s): dark horizontal ribs
        for (let i = 1; i < 3; i++) add(xf(box(ww, 0.005, 0.006), xx, TL.y - TL.h / 2 + TL.h * i / 3, tz - 0.02), { mat: MAT.trim, vc: [0.05, 0.02, 0.02], lod: 'near' });
      } else if (TL.type === 'vbar') {
        add(xf(chamferBox(w + 0.025, TL.h + 0.03, 0.03, 0.01), xc, TL.y, tz + 0.01), { mat: trimMat, vc: chromeTrim ? CHROME : BLACK });
        lens(w, TL.h * 0.55, xc, TL.y + TL.h * 0.225, MAT.tail, TAIL_VC, 'lamp:tail:' + side);
        lens(w, TL.h * 0.2, xc, TL.y - TL.h * 0.15, MAT.amber, AMBER_VC, 'lamp:amber:R' + side);
        lens(w, TL.h * 0.22, xc, TL.y - TL.h * 0.39, MAT.rev, REV_VC, 'lamp:rev:' + side);
      } else if (TL.type === 'bar') {
        add(xf(chamferBox(w + 0.03, TL.h + 0.03, 0.035, 0.01), xc, TL.y, tz + 0.012), { mat: MAT.chrome, vc: CHROME });
        lens(w * 0.78, TL.h, xc + sx * w * 0.11, TL.y, MAT.tail, TAIL_VC, 'lamp:tail:' + side);
        lens(w * 0.18, TL.h, xc - sx * w * 0.4, TL.y, MAT.rev, REV_VC, 'lamp:rev:' + side);
        for (let i = 1; i < 4; i++) add(xf(box(0.008, TL.h + 0.01, 0.01), xc - sx * w * 0.5 + sx * w * i / 4, TL.y, tz - 0.022), { mat: MAT.chrome, vc: CHROME, lod: 'near' });
      } else {
        // block cluster: red / amber / white bands with a frame
        add(xf(chamferBox(w + 0.03, TL.h + 0.03, 0.03, 0.01), xc, TL.y, tz + 0.01), { mat: MAT.trim, vc: BLACK });
        lens(w, TL.h * 0.55, xc, TL.y + TL.h * 0.225, MAT.tail, TAIL_VC, 'lamp:tail:' + side);
        lens(w * 0.5, TL.h * 0.4, xc + sx * w * 0.25, TL.y - TL.h * 0.28, MAT.amber, AMBER_VC, 'lamp:amber:R' + side);
        lens(w * 0.46, TL.h * 0.4, xc - sx * w * 0.27, TL.y - TL.h * 0.28, MAT.rev, REV_VC, 'lamp:rev:' + side);
      }
      out.taillightOffsets.push(V3(xc, TL.y, zR));
    }
  }

  // ================================================================= bumpers (detachable) + plates
  const plateUV = { rect: DETAIL_UV.plate };
  const bumperMat = BP.kind === 'chrome' ? MAT.chrome : BP.kind === 'black' ? MAT.trim : MAT.paint;
  const bumperVC = BP.kind === 'chrome' ? CHROME : BP.kind === 'black' ? [0.07, 0.07, 0.075] : null;
  const mkBumper = (front) => {
    const b = front ? bone.bumperF : bone.bumperR;
    const wHalf = (front ? nose.W : tail.W) + 0.035;
    const z = front ? zF + BP.depth * 0.5 - 0.035 : zR - BP.depth * 0.5 + 0.035;
    const g = chamferBox(wHalf * 2, BP.h, BP.depth, Math.min(0.035, BP.h * 0.3), 6);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), ax = Math.abs(x) / wHalf;
      if (ax > 0.8) { const t = (ax - 0.8) / 0.2; p.setZ(i, p.getZ(i) - (front ? 1 : -1) * t * t * 0.15); p.setX(i, x * (1 - t * 0.04)); }
    }
    g.computeVertexNormals();
    const y = BP.y + BP.h / 2;
    g.translate(0, y, z);
    add(g, { bone: b, mat: bumperMat, vc: bumperVC, uv: bumperMat === MAT.paint ? UVP : null });
    // rubber rub strip along the face
    const fz = z + (front ? 1 : -1) * (BP.depth / 2 + 0.004);
    if (BP.h > 0.1) add(xf(chamferBox(wHalf * 1.5, Math.min(0.04, BP.h * 0.32), 0.016, 0.006, 2), 0, y, fz), { bone: b, mat: MAT.rubber, vc: [0.06, 0.06, 0.065], lod: 'near' });
    // overriders on chrome bumpers
    if (BP.kind === 'chrome') for (const sx of [1, -1]) add(xf(chamferBox(0.06, BP.h * 1.25, BP.depth * 0.5, 0.015), sx * wHalf * 0.42, y + BP.h * 0.08, fz), { bone: b, mat: MAT.chrome, vc: CHROME, lod: 'near' });
    // plate + frame
    const onTrunk = !front && S.trunkZones;
    if (!onTrunk) {
      const pz = fz + (front ? 0.01 : -0.01), py = front && BP.kind === 'black' && BP.h < 0.12 ? y - 0.01 : y;
      add(quad(0.32, 0.16, 0, py, pz, front ? 0 : Math.PI), { bone: b, mat: MAT.plate, uv: plateUV });
      add(xf(chamferBox(0.34, 0.18, 0.012, 0.004), 0, py, pz - (front ? 0.008 : -0.008)), { bone: b, mat: MAT.chrome, vc: [0.6, 0.6, 0.62] });
    }
    if (front && BP.guard) {
      // push-bar / bull bar on the pickup
      const tube = (pts, r = 0.032) => add(sweep(pts, circle(r, 8)), { bone: b, mat: MAT.chrome, vc: CHROME });
      for (const sx of [1, -1]) tube([V3(sx * 0.42, y - 0.02, z + 0.04), V3(sx * 0.42, y + 0.32, z + 0.06), V3(sx * 0.36, y + 0.46, z + 0.02)]);
      tube([V3(-0.38, y + 0.44, z + 0.03), V3(0.38, y + 0.44, z + 0.03)]);
      tube([V3(-0.55, y + 0.12, z + 0.08), V3(0.55, y + 0.12, z + 0.08)], 0.026);
    }
    if (front && S.fogLamps) {
      for (const sx of [1, -1]) {
        const fx = sx * wHalf * 0.55;
        add(xf(cyl(0.065, 0.07, 0.07, 14, { r: [Math.PI / 2, 0, 0] }), fx, y + BP.h * 0.5 + 0.075, z + 0.02), { bone: b, mat: MAT.trim, vc: BLACK });
        const ln = new THREE.CircleGeometry(0.058, 14); ln.translate(fx, y + BP.h * 0.5 + 0.075, z + 0.056);
        add(ln, { bone: b, mat: MAT.amber, vc: [1, 0.85, 0.25], tag: 'lamp:fog:' + (sx > 0 ? 'L' : 'R') });
      }
    }
  };
  mkBumper(true); mkBumper(false);
  // rear plate on the hatch / tailgate
  if (S.trunkZones) {
    let py = Math.min(S.tails.y - 0.14, tail.belt - 0.2); if (py < tail.yb + 0.14) py = tail.yb + 0.14;
    add(quad(0.32, 0.16, 0, py, zR - 0.012, Math.PI), { bone: bone.trunk, mat: MAT.plate, uv: plateUV });
    add(xf(chamferBox(0.34, 0.18, 0.012, 0.004), 0, py, zR - 0.004), { bone: bone.trunk, mat: MAT.chrome, vc: [0.6, 0.6, 0.62] });
  }
  // model badge on the tail
  {
    const by = Math.min(TL.y + TL.h / 2 + 0.07, tail.top - 0.06);
    add(quad(0.26, 0.065, sx0(TL) * 0, by, zR - 0.008, Math.PI), { bone: S.trunkZones || S.tailCapPanel === 'trunk' ? bone.trunk : bone.root, mat: MAT.chrome, uv: { rect: DETAIL_UV.badge }, lod: 'near' });
  }

  // ================================================================= mirrors (detachable)
  {
    const zm = S.mirrorsAt, st = T.sampleStation(zm), big = !!S.bigMirrors;
    for (const sx of [1, -1]) {
      const b = sx > 0 ? bone.mirrorL : bone.mirrorR;
      const px = sx * (st.p.W - 0.01), py = st.p.belt + (big ? 0.18 : 0.07), pz = zm;
      out['mirrorPivot' + (sx > 0 ? 'L' : 'R')] = V3(px, py, pz);
      if (big) {
        add(xf(chamferBox(0.06, 0.28, 0.08, 0.015), px + sx * 0.14, py, pz), { bone: b, mat: MAT.trim, vc: BLACK });
        add(xf(box(0.004, 0.24, 0.06), px + sx * 0.14, py, pz - 0.042), { bone: b, mat: MAT.mirror, vc: [0.55, 0.62, 0.7] });
        for (const yy of [-0.1, 0.1]) add(xf(cyl(0.012, 0.012, 0.16, 6, { r: [0, 0, Math.PI / 2] }), px + sx * 0.07, py + yy, pz), { bone: b, mat: MAT.chrome, vc: CHROME });
      } else {
        const hsg = roundBox(0.15, 0.095, 0.12, 0.035, 2, 2);
        const p = hsg.attributes.position;
        for (let i = 0; i < p.count; i++) { const z = p.getZ(i); if (z > 0) p.setX(i, p.getX(i) * (1 - z * 1.6)); } // tapered aero housing
        hsg.computeVertexNormals();
        hsg.translate(px + sx * 0.11, py, pz);
        add(hsg, { bone: b, mat: MAT.paint, uv: UVP });
        add(xf(box(0.12, 0.072, 0.004), px + sx * 0.11, py, pz - 0.062), { bone: b, mat: MAT.mirror, vc: [0.55, 0.62, 0.7] });
        add(xf(box(0.07, 0.03, 0.05), px + sx * 0.03, py - 0.03, pz), { bone: b, mat: MAT.trim, vc: BLACK });
      }
    }
  }

  // ================================================================= door handles, fuel cap, side details
  for (const sx of [1, -1]) {
    const db = sx > 0 ? bone.doorL : bone.doorR;
    const hz = S.doors[1] + 0.16, p = T.ringAt(hz, 9), y = S.belt - 0.065;
    const hx = sx * (T.ringAt(hz, 8).x + 0.006);
    add(xf(chamferBox(0.016, 0.03, 0.15, 0.006), hx, y, hz), { bone: db, mat: MAT.chrome, vc: chromeTrim ? CHROME : [0.15, 0.15, 0.16], lod: 'near' });
    void p;
    if (S.rearDoor) {
      const hz2 = S.rearDoor[1] + 0.14, hx2 = sx * (T.ringAt(hz2, 8).x + 0.006);
      add(xf(chamferBox(0.016, 0.03, 0.15, 0.006), hx2, y, hz2), { mat: MAT.chrome, vc: chromeTrim ? CHROME : [0.15, 0.15, 0.16], lod: 'near' });
    }
    // door cards (inside of the door) so an open door shows an inner panel
    const z0 = S.doors[0] - 0.03, z1 = S.doors[1] + 0.03, inX = sx * (T.ringAt((z0 + z1) / 2, 7).x - 0.05);
    const cy0 = T.stations[2].p.yb + 0.12, cy1 = S.belt - 0.02;
    add(xf(box(0.03, cy1 - cy0, z0 - z1), inX, (cy0 + cy1) / 2, (z0 + z1) / 2), { bone: db, mat: MAT.interior, vc: hexVC(S.seatColor).map((c) => c * 0.8), lod: 'near' });
  }
  if (T.layout.fuelZ < T.axles[1] + T.archR + 0.6) {
    const fz = T.layout.fuelZ, fp = T.ringAt(fz, 8);
    const fc = new THREE.CylinderGeometry(0.055, 0.055, 0.012, 12); fc.rotateZ(Math.PI / 2); fc.translate(fp.x + 0.005, S.belt - 0.12, fz);
    add(fc, { mat: MAT.chrome, vc: chromeTrim ? CHROME : [0.25, 0.25, 0.27], lod: 'near' });
  }

  // ================================================================= window trim: beltline strips, drip rails, pillars, gaskets
  {
    const cabZones = new Set(['wind', 'roof', 'back', 'cabback']);
    const cab = T.stations.filter((s) => cabZones.has(s.zone));
    const sideCab = T.stations.filter((s) => s.zone === 'roof' || (s.zone === 'back' && false));
    void sideCab;
    const winZ0 = T.windSt ? T.windSt.z : null;
    const backEnd = (() => { let last = null; for (let i = 0; i < T.stations.length - 1; i++) if (cabZones.has(T.stations[i].zone)) last = T.stations[i + 1]; return last; })();
    if (cab.length && backEnd) {
      const z0 = winZ0, z1 = backEnd.z;
      const beltProf = [[0.0, -0.009], [0.011, -0.006], [0.013, 0.005], [0.0, 0.009]];
      for (const sx of [1, -1]) {
        // beltline: split by the door so it moves with it
        const segs = [[z0, S.doors[0], bone.root], [S.doors[0], S.doors[1], sx > 0 ? bone.doorL : bone.doorR], [S.doors[1], z1, bone.root]];
        for (const [a, b, bn] of segs) {
          const za = Math.min(a, z0), zb = Math.max(b, z1);
          if (za - zb < 0.05) continue;
          const pts = [];
          const n = Math.max(2, Math.ceil((za - zb) / 0.15));
          for (let i = 0; i <= n; i++) { const z = za - (za - zb) * i / n; const p = T.ringAt(z, 12); pts.push(V3(sx * (p.x + 0.004), p.y + 0.004, z)); }
          const prof = beltProf.map(([u, v]) => [-sx * u, v]);
          add(sweep(pts, sx > 0 ? prof.slice().reverse() : prof, V3(0, 1, 0)), { bone: bn, mat: trimMat, vc: trimVC, lod: 'near' });
        }
        // drip rail along the roof rail (body colour), only over the roof span
        if (T.roofSt) {
          const r0 = T.roofSt.z + 0.02, r1 = (T.backSt ? T.backSt.z : z1) - 0.02;
          if (r0 - r1 > 0.2) {
            const pts = []; const n = Math.max(2, Math.ceil((r0 - r1) / 0.18));
            for (let i = 0; i <= n; i++) { const z = r0 - (r0 - r1) * i / n; const p = T.ringAt(z, 14); pts.push(V3(sx * (p.x + 0.006), p.y + 0.004, z)); }
            const prof = [[0, -0.008], [0.012, -0.004], [0.012, 0.008], [0, 0.01]].map(([u, v]) => [-sx * u, v]);
            add(sweep(pts, sx > 0 ? prof.slice().reverse() : prof, V3(0, 1, 0)), { mat: chromeTrim ? MAT.chrome : MAT.paint, vc: chromeTrim ? CHROME : null, uv: chromeTrim ? null : UVP, lod: 'near' });
          }
        }
        // pillars / window dividers (black): B pillars and the rear edge of the front door glass
        const posts = new Set(S.bPillars);
        posts.add(S.doors[1] + 0.012);
        for (const r of S.sideGlass) { posts.add(r[1] + 0.012); }
        for (const pz of posts) {
          if (T.roofSt && (pz > T.roofSt.z || pz < z1)) continue;
          const a = T.ringAt(pz, 12), c = T.ringAt(pz, 14);
          const mid = a.clone().lerp(c, 0.5);
          const len = a.distanceTo(c);
          const g = box(0.012, len, 0.05);
          g.rotateZ(sx * -Math.atan2(c.x - a.x, c.y - a.y));
          g.translate(sx * (mid.x + 0.007), mid.y, pz);
          const onDoor = Math.abs(pz - (S.doors[1] + 0.012)) < 0.02;
          add(g, { bone: onDoor ? (sx > 0 ? bone.doorL : bone.doorR) : bone.root, mat: MAT.trim, vc: BLACK, lod: 'near' });
        }
      }
      // rubber gaskets around the windshield (bottom + top edge) and the rear glass top
      const gasket = (st, kFrom, kTo, bn = bone.root) => {
        if (!st) return;
        const s = T.stationIndex(st.z);
        const pts = [];
        for (let k = kFrom; k <= kTo; k++) { const p = T.ringPt(s, k); pts.push(V3(p.x, p.y, p.z)); }
        for (let k = kTo - 1; k >= kFrom; k--) { const p = T.ringPt(s, k); pts.push(V3(-p.x, p.y, p.z)); }
        const clean = []; for (const p of pts) if (!clean.length || clean[clean.length - 1].distanceTo(p) > 0.004) clean.push(p);
        if (clean.length < 2) return;
        for (const p of clean) p.y += 0.006;
        add(sweep(clean, circle(0.011, 4), V3(0, 0, 1)), { bone: bn, mat: MAT.rubber, vc: [0.04, 0.04, 0.045], lod: 'near' });
      };
      if (T.windSt) gasket(T.windSt, 14, 18);
      if (T.roofSt) gasket(T.roofSt, 14, 18);
    }
  }

  // ================================================================= wipers + antenna
  if (T.windSt) {
    const s = T.stationIndex(T.windSt.z), p = T.ringPt(s, 16);
    for (const sx of [0.42, -0.08]) {
      const g = box(0.55, 0.012, 0.02); g.rotateY(-0.12); g.rotateZ(0.06);
      g.translate(sx * p.x * 1.4 - 0.12, p.y + 0.03, T.windSt.z - 0.07);
      add(g, { mat: MAT.trim, vc: [0.03, 0.03, 0.03], lod: 'near' });
    }
  }
  {
    const az = S.antennaZ ?? (T.windSt ? T.windSt.z + 0.12 : zF - 0.6);
    const ap = T.ringAt(az, 12);
    add(cyl(0.004, 0.006, 0.75, 4, { t: [-(ap.x - 0.06), ap.y + 0.37, az] }), { mat: MAT.chrome, vc: [0.2, 0.2, 0.2], lod: 'near' });
  }

  // ================================================================= exhausts
  {
    const nEx = S.exhausts;
    const exX = nEx === 1 ? [-(tail.W - 0.35)] : nEx === 2 ? [tail.W - 0.3, -(tail.W - 0.3)] : [0.27, 0.38, -0.27, -0.38];
    for (const x of exX) {
      // tip (flared, dark inside) ~9 cm behind the tail, under the bumper; the pipe runs forward into the body
      const y = tail.yb + 0.05, tipZ = zR - 0.09;
      const pipe = new THREE.LatheGeometry([new THREE.Vector2(0.034, 0.3), new THREE.Vector2(0.036, 0.1), new THREE.Vector2(0.044, 0.02), new THREE.Vector2(0.046, 0.0), new THREE.Vector2(0.04, 0.004), new THREE.Vector2(0.034, 0.03)], 10);
      pipe.rotateX(Math.PI / 2); pipe.translate(x, y, tipZ);
      add(pipe, { mat: MAT.chrome, vc: CHROME, lod: 'near' });
      const inner = new THREE.CircleGeometry(0.035, 10); inner.rotateY(Math.PI); inner.translate(x, y, tipZ + 0.02);
      add(inner, { mat: MAT.dark, vc: [0.03, 0.025, 0.02], lod: 'near' });
      out.exhaustOffsets.push(V3(x, y, tipZ - 0.02));
    }
  }

  // ================================================================= style extras
  if (S.spoiler) spoiler(ctx);
  if (S.scoop) {
    const sz = (T.windSt.z + zF) / 2 + 0.1, st = T.sampleStation(sz);
    const g = chamferBox(0.5, 0.1, 0.72, 0.03, 3);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const z = p.getZ(i); if (p.getY(i) > 0) p.setY(i, p.getY(i) - Math.max(0, z + 0.36) * 0.06); }
    g.computeVertexNormals();
    const yy = st.p.top + st.p.crown + 0.035;
    g.translate(0, yy, sz);
    add(g, { bone: bone.hood, mat: MAT.paint, uv: UVP });
    add(quad(0.42, 0.055, 0, yy, sz + 0.362), { bone: bone.hood, mat: MAT.dark, uv: { rect: DETAIL_UV.vent } });
    // hood pins
    for (const sx of [1, -1]) {
      const hz = zF - 0.18, hp = T.ringAt(hz, 16);
      add(xf(cyl(0.022, 0.022, 0.012, 10), sx * hp.x * 0.9, hp.y + 0.006, hz), { bone: bone.hood, mat: MAT.chrome, vc: CHROME, lod: 'near' });
    }
  }
  if (S.louvers) {
    const st = T.sampleStation(-1.5), y = st.p.top + st.p.crown + 0.008, wl = st.p.topW * 1.5;
    add(quad(wl, 0.6, 0, y, -1.5, 0, -Math.PI / 2 + 0.07), { bone: bone.trunk, mat: MAT.trim, uv: { rect: DETAIL_UV.louver } });
    for (let i = 0; i < 6; i++) add(xf(box(wl, 0.012, 0.05, 0, 0, 0, [0.5, 0, 0]), 0, y + 0.012, -1.26 - i * 0.095), { bone: bone.trunk, mat: MAT.trim, vc: [0.1, 0.1, 0.11], lod: 'near' });
    // NACA side intakes (dark) in front of the rear arches
    for (const sx of [1, -1]) {
      const iz = T.axles[1] + T.archR + 0.32, ip = T.ringAt(iz, 7);
      add(quad(0.34, 0.11, sx * (ip.x + 0.006), ip.y + 0.04, iz, sx * Math.PI / 2), { mat: MAT.dark, uv: { rect: DETAIL_UV.vent } });
    }
    // chin spoiler
    add(xf(chamferBox(nose.W * 1.9, 0.025, 0.12, 0.008, 4), 0, nose.yb - 0.005, zF - 0.02), { bone: bone.bumperF, mat: MAT.trim, vc: BLACK });
  }
  if (S.rearLouvers && T.backSt) {
    // 80s rear window louvers on the coupe
    const s0 = T.stationIndex(T.backSt.z);
    let s1 = s0; while (s1 < T.stations.length - 1 && T.stations[s1].zone === 'back') s1++;
    const za = T.stations[s0].z, zb = T.stations[s1].z;
    for (let i = 1; i < 6; i++) {
      const z = za + (zb - za) * i / 6, p = T.ringAt(z, 16);
      add(xf(box(p.x * 2 * 0.9, 0.012, 0.045, 0, 0, 0, [0.35, 0, 0]), 0, p.y + 0.02, z), { mat: MAT.trim, vc: BLACK, lod: 'near' });
    }
    add(xf(box(0.02, 0.02, za - zb), T.ringAt((za + zb) / 2, 16).x * 0.5, T.ringAt((za + zb) / 2, 16).y + 0.024, (za + zb) / 2), { mat: MAT.trim, vc: BLACK, lod: 'near' });
    add(xf(box(0.02, 0.02, za - zb), -T.ringAt((za + zb) / 2, 16).x * 0.5, T.ringAt((za + zb) / 2, 16).y + 0.024, (za + zb) / 2), { mat: MAT.trim, vc: BLACK, lod: 'near' });
  }
  if (S.roofRack && T.roofSt) {
    const r0 = T.roofSt.z - 0.25, r1 = (T.backSt ? T.backSt.z : zR + 0.4) + 0.1, ry = T.roofSt.p.top + T.roofSt.p.crown + 0.05, rx = T.roofSt.p.topW - 0.02;
    for (const sx of [1, -1]) {
      add(sweep([V3(sx * rx, ry, r0 + 0.04), V3(sx * rx, ry + 0.012, r0 - 0.1), V3(sx * rx, ry + 0.012, r1 + 0.1), V3(sx * rx, ry, r1 - 0.04)], circle(0.02, 8)), { mat: MAT.chrome, vc: CHROME });
      for (const z of [r0, r1, (r0 + r1) / 2]) add(xf(chamferBox(0.05, 0.06, 0.07, 0.012), sx * rx, ry - 0.03, z), { mat: MAT.trim, vc: BLACK });
    }
    for (const z of [r0 - 0.3, (r0 + r1) / 2 + 0.25, (r0 + r1) / 2 - 0.25, r1 + 0.3]) add(sweep([V3(rx, ry + 0.02, z), V3(-rx, ry + 0.02, z)], circle(0.015, 6), V3(0, 1, 0)), { mat: MAT.chrome, vc: [0.88, 0.88, 0.9] });
  }
  if (S.style === 'van') {
    // roof vent hatch, side door track, rear step bumper
    const ry = T.roofY - 0.012;
    add(xf(chamferBox(0.6, 0.08, 0.55, 0.025, 2), 0, ry + 0.04, -0.6), { mat: MAT.trim, vc: [0.85, 0.85, 0.82] });
    add(xf(box(0.5, 0.012, 0.03), 0, ry + 0.085, -0.82), { mat: MAT.trim, vc: BLACK, lod: 'near' });
    for (const sx of [1, -1]) {
      const p = T.ringAt(0.0, 11);
      add(xf(box(0.016, 0.022, 2.2), sx * (p.x + 0.008), p.y - 0.02, -0.6), { mat: MAT.trim, vc: BLACK, lod: 'near' });
    }
  }
  if (S.style === 'pickup') {
    // bed rails, tailgate handle, spare tyre in the bed, mud flaps
    const bw = hw - 0.08, by = S.belt + 0.03, b0 = S.cabRear - 0.08, b1 = zR + 0.04;
    for (const sx of [1, -1]) add(sweep([V3(sx * bw, by, b0), V3(sx * bw, by, b1)], [[-0.025, -0.01], [0.025, -0.01], [0.025, 0.012], [-0.025, 0.012]]), { mat: MAT.trim, vc: BLACK });
    add(xf(chamferBox(0.22, 0.04, 0.02, 0.008), 0, S.belt - 0.08, zR - 0.012), { bone: bone.trunk, mat: MAT.chrome, vc: CHROME, lod: 'near' });
    const tr = new THREE.TorusGeometry(0.27, 0.1, 6, 16); tr.rotateX(Math.PI / 2); tr.translate(0, S.bedFloor + 0.1, S.cabRear - 0.55);
    add(tr, { mat: MAT.rubber, vc: [0.08, 0.08, 0.085], lod: 'near' });
    add(xf(cyl(0.18, 0.18, 0.1, 10), 0, S.bedFloor + 0.1, S.cabRear - 0.55), { mat: MAT.steel, vc: [0.7, 0.7, 0.72], lod: 'near' });
    for (const sx of [1, -1]) for (const az of T.axles) {
      const fz = az - T.archR - 0.04;
      add(xf(box(0.2, 0.26, 0.012), sx * (d.track / 2), -d.wheelRadius + 0.2, fz), { mat: MAT.rubber, vc: [0.05, 0.05, 0.05], lod: 'near' });
    }
  }
  // wheel-arch lips (rubber flares on the 4x4 and the hatch, body-colour lips otherwise)
  {
    const flared = S.flare >= 0.025;
    for (const az of T.axles) for (const sx of [1, -1]) {
      const pts = [];
      const R0 = T.archR + 0.004;
      for (let i = 0; i <= 10; i++) {
        const a = Math.PI * (i / 10);
        const z = az + Math.cos(a) * R0, yy = Math.sin(a) * R0;
        const st = T.sampleStation(z);
        const ya = Math.min(yy, st.p.belt - S.shoulder - 0.1);
        const pp = T.ringAt(z, 4);
        pts.push(V3(sx * (pp.x + 0.006), ya + 0.004, z));
      }
      const prof = (flared ? [[0, 0], [0.04, -0.01], [0.045, 0.035], [0, 0.045]] : [[0, 0], [0.018, -0.004], [0.02, 0.02], [0, 0.026]]).map(([u, v]) => [-sx * u, v]);
      // profile frame: u = outward (x), v = radial outward of the arch (approx. world up/out)
      const g = sweep(pts, sx > 0 ? prof.slice().reverse() : prof, V3(sx, 0, 0));
      add(g, flared ? { mat: MAT.rubber, vc: [0.06, 0.06, 0.065] } : { mat: MAT.paint, uv: UVP, lod: 'near' });
    }
  }
}

// ------------------------------------------------------------------ spoilers
function spoiler(ctx) {
  const { B, T, S, bone, out } = ctx;
  const zR = T.zR, hw = T.hw, sp = S.spoiler;
  const UVP = DETAIL_UV.paint;
  const b = bone.spoiler;
  let anchor = null;
  if (sp.kind === 'lip') {
    const st = T.sampleStation(zR + 0.12);
    const y = st.p.top + st.p.crown + 0.03;
    const g = chamferBox(2 * (st.p.W - 0.08), 0.05, 0.16, 0.015, 6); g.rotateX(-0.18); g.translate(0, y, zR + 0.12);
    B.add(g, { bone: b, mat: MAT.paint, uv: UVP });
    for (const sx of [1, -1]) B.add(xf(chamferBox(0.02, 0.07, 0.17, 0.006), sx * (st.p.W - 0.09), y - 0.01, zR + 0.12), { bone: b, mat: MAT.paint, uv: UVP, lod: 'near' });
    anchor = V3(0, y, zR + 0.12);
  } else if (sp.kind === 'roof') {
    const be = T.backSt;
    const y = be.p.top + be.p.crown + 0.012, z = be.z - 0.06;
    const g = chamferBox(2 * (be.p.topW + 0.06), 0.035, 0.26, 0.015, 6); g.rotateX(0.22); g.translate(0, y, z);
    B.add(g, { bone: b, mat: MAT.paint, uv: UVP });
    for (const sx of [1, -1]) B.add(xf(chamferBox(0.025, 0.06, 0.26, 0.008), sx * (be.p.topW + 0.05), y - 0.012, z), { bone: b, mat: MAT.paint, uv: UVP });
    // third brake light
    B.add(xf(chamferBox(0.32, 0.022, 0.012, 0.004, 2), 0, y - 0.01, z - 0.135), { bone: b, mat: MAT.tail, vc: TAIL_VC, tag: 'lamp:tail:C' });
    anchor = V3(0, y, z);
  } else if (sp.kind === 'wing') {
    const st = T.sampleStation(zR + 0.24), span = 2 * (st.p.W - 0.04);
    const y = st.p.top + 0.31, z = zR + 0.24;
    const blade = chamferBox(span, 0.045, 0.34, 0.018, 8);
    const p = blade.attributes.position; for (let i = 0; i < p.count; i++) { const zz = p.getZ(i); p.setY(i, p.getY(i) + (0.17 - Math.abs(zz)) * 0.12 * (p.getY(i) > 0 ? 1 : 0.4)); } // airfoil camber
    blade.computeVertexNormals(); blade.rotateX(-0.12); blade.translate(0, y, z);
    B.add(blade, { bone: b, mat: MAT.paint, uv: UVP });
    for (const sx of [1, -1]) {
      B.add(xf(chamferBox(0.035, 0.3, 0.12, 0.01), sx * span * 0.33, y - 0.16, z + 0.02), { bone: b, mat: MAT.trim, vc: [0.1, 0.1, 0.1] });
      const ep = chamferBox(0.028, 0.17, 0.42, 0.01, 1); ep.translate(sx * span / 2, y - 0.02, z);
      B.add(ep, { bone: b, mat: MAT.paint, uv: UVP });
    }
    B.add(xf(box(span - 0.04, 0.03, 0.012, 0, 0, 0, [-0.12, 0, 0]), 0, y + 0.03, z - 0.17), { bone: b, mat: MAT.trim, vc: BLACK, lod: 'near' });
    anchor = V3(0, y, z);
  } else if (sp.kind === 'rollbar') {
    const z = sp.z, yb0 = sp.y0, yt = sp.y1, x = hw - 0.12, H = yt - yb0;
    const dk = [0.12, 0.12, 0.12];
    const tube = (pts, r = 0.035) => B.add(sweep(pts, circle(r, 10)), { bone: b, mat: MAT.satin, vc: dk });
    for (const sx of [1, -1]) tube([V3(sx * x, yb0, z), V3(sx * x, yb0 + H - 0.08, z), V3(sx * (x - 0.05), yb0 + H, z), V3(sx * (x - 0.12), yb0 + H + 0.01, z)]);
    tube([V3(x - 0.1, yb0 + H + 0.01, z), V3(-(x - 0.1), yb0 + H + 0.01, z)]);
    tube([V3(x, yb0 + 0.05, z), V3(-(x - 0.1), yb0 + H, z)], 0.03);
    B.add(xf(chamferBox(1.1, 0.1, 0.12, 0.02, 4), 0, yb0 + H + 0.09, z + 0.02), { bone: b, mat: MAT.trim, vc: [0.1, 0.1, 0.1] });
    for (let i = 0; i < 4; i++) {
      const lx = -0.39 + i * 0.26;
      const t = new THREE.TorusGeometry(0.05, 0.012, 4, 12); t.translate(lx, yb0 + H + 0.09, z + 0.081); B.add(t, { bone: b, mat: MAT.chrome, vc: CHROME });
      const c = new THREE.CircleGeometry(0.045, 12); c.translate(lx, yb0 + H + 0.09, z + 0.083);
      B.add(c, { bone: b, mat: MAT.head, vc: HEAD_VC, tag: 'lamp:bar:' + i });
    }
    anchor = V3(0, yb0, z);
  }
  out.spoilerPivot = anchor;
}

// ------------------------------------------------------------------ interior (near) + far-LOD cabin block
export function buildInterior(ctx) {
  const { B, T, S, d, bone, out } = ctx;
  const ws = T.windSt, rs = T.roofSt || T.windSt, be = T.backSt || T.roofSt;
  const roofTop = rs ? rs.p.top : T.roofY;
  const yFloor = T.stations[2].p.yb + 0.09;
  const belt = S.belt;
  const footY = T.stations[2].p.yb + 0.035, FEET = 0.33;
  const scale = Math.max(0.74, Math.min(1, (roofTop - 0.045 - footY) / (FEET + SEATED_HEAD_TOP)));
  const minHip = footY + FEET * scale, maxHip = roofTop - 0.045 - SEATED_HEAD_TOP * scale;
  const hipY = Math.max(minHip, Math.min(belt - 0.32, maxHip));
  const seatZ = rs ? rs.z - 0.16 * scale - (S.cabRear !== undefined ? 0.05 : 0) : 0;
  const seatX = d.track * 0.235;
  out.seatOffset = V3(seatX, hipY, seatZ);
  out.driverScale = scale;
  const wheelC = V3(seatX, hipY + SEATED_HAND_POS.y * scale, seatZ + SEATED_HAND_POS.z * scale);

  const sc = hexVC(S.seatColor), dk = [0.11, 0.11, 0.12], md = [0.22, 0.22, 0.24];
  const seatUV = { rect: DETAIL_UV.seat };
  const I = (g, vc, o = {}) => B.add(g, { mat: MAT.interior, vc, lod: 'near', ...o });
  const cabW = (rs ? rs.p.gW : T.hw - 0.1) - 0.05;
  const zFront = ws ? ws.z - 0.05 : 0.5, zBack = be ? be.z + 0.05 : -0.8;
  I(box(cabW * 2, 0.04, zFront - zBack, 0, yFloor, (zFront + zBack) / 2), dk);
  I(xf(chamferBox(zFront - zBack - 0.1, 0.16, 0.24, 0.04).rotateY(Math.PI / 2), 0, yFloor + 0.08, (zFront + zBack) / 2), md);
  // dashboard: padded top + lower fascia + gauge binnacle
  const dashZ = Math.min(zFront - 0.12, wheelC.z + 0.28);
  I(xf(roundBox(cabW * 2, 0.14, 0.4, 0.05, 2, 1), 0, belt - 0.03, dashZ + 0.08), dk);
  I(xf(chamferBox(cabW * 2 - 0.04, 0.2, 0.22, 0.03, 2), 0, belt - 0.19, dashZ), [0.16, 0.16, 0.17]);
  I(xf(chamferBox(0.42 * scale, 0.13, 0.12, 0.03), seatX, belt + 0.02, dashZ - 0.1), [0.05, 0.05, 0.055]);
  B.add(quad(0.36 * scale, 0.09, seatX, belt + 0.02, dashZ - 0.162, Math.PI, 0.12), { mat: MAT.gloss, uv: { rect: DETAIL_UV.gauges }, lod: 'near' });
  // centre console radio
  I(xf(box(0.2, 0.06, 0.02), 0, belt - 0.14, dashZ - 0.115), [0.04, 0.04, 0.04]);
  // seats with side bolsters + headrests (fabric texture tinted by the seat colour)
  for (const sx of [1, -1]) {
    const x = sx * seatX;
    I(xf(roundBox(0.46 * scale, 0.11, 0.48 * scale, 0.04, 2, 1), x, hipY - 0.07, seatZ + 0.06), sc, { uv: seatUV });
    for (const bx of [1, -1]) I(box(0.07, 0.1, 0.46 * scale, x + bx * 0.21 * scale, hipY - 0.02, seatZ + 0.06), sc.map((c) => c * 0.85));
    const back = roundBox(0.46 * scale, 0.62 * scale, 0.11, 0.04, 2, 1); back.rotateX(-0.22); back.translate(x, hipY + 0.26 * scale, seatZ - 0.2);
    I(back, sc, { uv: seatUV });
    for (const bx of [1, -1]) { const bb = new THREE.BoxGeometry(0.07, 0.56 * scale, 0.14); bb.rotateX(-0.22); bb.translate(x + bx * 0.21 * scale, hipY + 0.26 * scale, seatZ - 0.19); I(bb, sc.map((c) => c * 0.85)); }
    const hr = roundBox(0.26 * scale, 0.16 * scale, 0.1, 0.04, 2, 1); hr.rotateX(-0.22); hr.translate(x, hipY + 0.66 * scale, seatZ - 0.29);
    I(hr, sc.map((c) => c * 0.9));
  }
  if (be && rs && (seatZ - be.z) > 0.9) {
    const rz = seatZ - 0.85;
    I(xf(roundBox(cabW * 1.9, 0.13, 0.44, 0.04, 2, 2), 0, hipY - 0.06, rz), sc, { uv: seatUV });
    const rb = roundBox(cabW * 1.9, 0.5, 0.11, 0.04, 2, 2); rb.rotateX(-0.2); rb.translate(0, hipY + 0.2, rz - 0.24); I(rb, sc, { uv: seatUV });
  }
  // gear lever
  I(cyl(0.008, 0.01, 0.2, 5, { r: [-0.25, 0, 0], t: [0, yFloor + 0.24, seatZ + 0.28] }), [0.6, 0.6, 0.62]);
  I(xf(new THREE.SphereGeometry(0.025, 8, 5), 0, yFloor + 0.34, seatZ + 0.255), [0.05, 0.05, 0.05]);
  // steering wheel: rim, 3 spokes, hub, column
  const tilt = new THREE.Matrix4().makeRotationX(-0.35);
  const wr = SEATED_HAND_POS.x * scale;
  const rim = new THREE.TorusGeometry(wr, 0.02, 4, 14); rim.applyMatrix4(tilt); rim.translate(wheelC.x, wheelC.y, wheelC.z);
  I(rim, [0.05, 0.05, 0.05]);
  for (const a of [0, Math.PI * 0.85, -Math.PI * 0.85]) {
    const sp = box(0.025, wr * 0.95, 0.012); sp.translate(0, -wr * 0.47, 0); sp.rotateZ(a); sp.applyMatrix4(tilt); sp.translate(wheelC.x, wheelC.y, wheelC.z);
    I(sp, [0.45, 0.45, 0.48]);
  }
  const hub = new THREE.CylinderGeometry(0.05, 0.055, 0.04, 10); hub.rotateX(Math.PI / 2); hub.applyMatrix4(tilt); hub.translate(wheelC.x, wheelC.y, wheelC.z);
  I(hub, [0.08, 0.08, 0.09]);
  const col = new THREE.CylinderGeometry(0.03, 0.035, 0.4, 6); col.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2 - 0.35)); col.translate(wheelC.x, wheelC.y - 0.06, wheelC.z + 0.19);
  I(col, dk);
  // rear-view mirror
  if (ws && rs) {
    const mz = (ws.z + rs.z) / 2 - 0.08, my = rs.p.top - 0.09;
    I(xf(chamferBox(0.2, 0.05, 0.02, 0.008), 0, my, mz), [0.05, 0.05, 0.05]);
  }
  // far LOD: a dark cabin block so the windows read as tinted glass with something behind
  if (ws && be) {
    const y0 = yFloor, y1 = roofTop - 0.06;
    B.add(box(cabW * 1.9, y1 - y0, zFront - zBack - 0.1, 0, (y0 + y1) / 2, (zFront + zBack) / 2), { mat: MAT.interior, vc: [0.07, 0.07, 0.08], lod: 'far' });
  }
}

// ------------------------------------------------------------------ helpers
function xf(g, x, y, z) { g.translate(x, y, z); return g; }
function circle(r, n) { const o = []; for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; o.push([Math.cos(a) * r, Math.sin(a) * r]); } return o; }
function sx0() { return 0; }
export { mirrorX };
