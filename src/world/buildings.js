// WORLD: procedural low-poly buildings (merged per material into the track's BuilderSet).
// Facade textures tile 4 bays x 4 floors per texture unit: 1 u = 16 m, 1 v = 14 m (3.5 m floors).
import * as THREE from 'three';
import { atlasUV, atlasCount } from './textures.js';
import { col, shade } from './geom.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

export const TINTS = {
  downtown: [0xf6d6c8, 0xbfe3f0, 0xf8eebc, 0xd8f0d0, 0xf4c8d8, 0xffffff, 0xe8dcc8, 0xc8d4f8, 0xffd8a8, 0xd0f4ec],
  brick: [0xc8553c, 0xb84a34, 0xd06848, 0xa84030, 0xc87050, 0xd88a60],
  glass: [0x7fc8f8, 0x60b0e8, 0x88e0d8, 0x9cc0ff, 0x70d0c0, 0xb0d8ff],
  pastel: [0xffc8d8, 0xb8f0e0, 0xfff0b0, 0xc8e0ff, 0xffd8b0, 0xe8c8ff, 0xc0f0c0, 0xffffff],
  house: [0xfff4d8, 0xc8e8ff, 0xffe0e0, 0xd8f4d0, 0xfff8f0, 0xf0e0c0, 0xe0e8ff, 0xffe8b8],
  industrial: [0xe8b080, 0x8ec0dc, 0xd87a5a, 0xa8d4b0, 0xf0c868, 0xe8e4dc, 0x9ab0e0, 0xf09a70],
};

/** World-space corner helper for a building frame: local +z = front (facing road). */
function frame(x, z, yaw) {
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  return (lx, ly, lz) => V(x + lx * cs + lz * sn, ly, z - lx * sn + lz * cs);
}

/**
 * Generic city building.
 * o: {x, z, y (ground at front), yBase (lowest ground), yaw, w, d, h, style:'office'|'brick'|'stucco'|'concrete'|'panel'|'warehouse',
 *     tint, shop:boolean, signIndex, rng, roof:'flat'|'none', setback:boolean, billboard:index|null, graffiti:index|null}
 */
export function addBuilding(track, o) {
  const sets = track.sets, rng = o.rng;
  const T = frame(o.x, o.z, o.yaw);
  const w = o.w, d = o.d, h = o.h, y0 = o.y, yb = o.yBase - 0.6;
  const hw = w / 2, hd = d / 2;
  const fkey = 'f_' + o.style;
  const fb = sets.get(fkey);
  const tint = col(o.tint);
  const top = y0 + h;
  const uoff = Math.floor(rng.next() * 4) * 0.25;
  const shopH = o.shop ? 3.5 : 0;
  // walls: front(+z), right(+x), back(-z), left(-x)
  const walls = [
    { a: [-hw, hd], b: [hw, hd], len: w, front: true },
    { a: [hw, hd], b: [hw, -hd], len: d },
    { a: [hw, -hd], b: [-hw, -hd], len: w },
    { a: [-hw, -hd], b: [-hw, hd], len: d },
  ];
  for (const wl of walls) {
    const sh = wl.front ? 1.0 : (wl === walls[2] ? 0.86 : 0.93);
    const c = shade(tint, sh);
    const yStart = wl.front && o.shop ? y0 + shopH : yb;
    const v0 = (yStart - y0) / 14, v1 = (top - y0) / 14;
    fb.quad(T(wl.a[0], yStart, wl.a[1]), T(wl.b[0], yStart, wl.b[1]), T(wl.b[0], top, wl.b[1]), T(wl.a[0], top, wl.a[1]), [uoff, v0, uoff + wl.len / 16, v1], c);
  }
  if (o.shop) {
    // storefront bays across the front
    const sf = sets.get('storefront');
    const bays = Math.max(1, Math.round(w / 4));
    const bw = w / bays;
    const cells = atlasCount('storefront');
    for (let i = 0; i < bays; i++) {
      const uv = atlasUV('storefront', Math.floor(rng.next() * cells));
      const xa = -hw + i * bw, xb = xa + bw;
      sf.quad(T(xa, y0, hd), T(xb, y0, hd), T(xb, y0 + shopH, hd), T(xa, y0 + shopH, hd), [uv.u0, uv.v0, uv.u1, uv.v1], [1, 1, 1]);
    }
    // plinth below storefronts (hides slope)
    sets.get('flat').quad(T(-hw, yb, hd), T(hw, yb, hd), T(hw, y0, hd), T(-hw, y0, hd), null, col(0x8a8580));
    // band between shop and facade
    sets.get('flat').box(...xyz(T(0, y0 + shopH + 0.12, hd + 0.12)), w + 0.2, 0.25, 0.3, o.yaw, { color: shade(tint, 0.75) });
    // shop sign (neon atlas)
    if (o.signIndex !== null && o.signIndex !== undefined) {
      const sw = Math.min(w * 0.8, 11), shh = sw / 4;
      const uv = atlasUV('signs', o.signIndex);
      const sy = y0 + shopH + 0.35;
      const sg = sets.get('sign');
      sg.quad(T(-sw / 2, sy, hd + 0.35), T(sw / 2, sy, hd + 0.35), T(sw / 2, sy + shh, hd + 0.35), T(-sw / 2, sy + shh, hd + 0.35), [uv.u0, uv.v0, uv.u1, uv.v1], [1, 1, 1]);
      sets.get('flat').box(...xyz(T(0, sy + shh / 2, hd + 0.17)), sw + 0.3, shh + 0.3, 0.3, o.yaw, { color: col(0x303038) });
    }
  }
  // roof
  if (o.roof !== 'none') {
    const rb = sets.get('roof');
    rb.quad(T(-hw, top, hd), T(hw, top, hd), T(hw, top, -hd), T(-hw, top, -hd), [0, 0, w / 8, d / 8], shade(tint, 0.9));
    // parapet
    const pc = shade(tint, 0.8);
    const fl = sets.get('flat');
    fl.box(...xyz(T(0, top + 0.35, hd - 0.15)), w, 0.7, 0.3, o.yaw, { color: pc });
    fl.box(...xyz(T(0, top + 0.35, -hd + 0.15)), w, 0.7, 0.3, o.yaw, { color: pc });
    fl.box(...xyz(T(hw - 0.15, top + 0.35, 0)), 0.3, 0.7, d, o.yaw, { color: pc });
    fl.box(...xyz(T(-hw + 0.15, top + 0.35, 0)), 0.3, 0.7, d, o.yaw, { color: pc });
    // rooftop clutter
    const n = rng.int(1, 3);
    for (let i = 0; i < n; i++) {
      const lx = rng.range(-hw + 2, hw - 2), lz = rng.range(-hd + 2, hd - 2);
      if (Math.abs(lx) > hw - 1.5 || Math.abs(lz) > hd - 1.5) continue;
      fl.box(...xyz(T(lx, top + 0.7, lz)), rng.range(1.5, 3), 1.4, rng.range(1.5, 3), o.yaw, { color: col(0xc8ccd0), top: col(0xe0e4e8) });
    }
    if (o.style === 'brick' && rng.chance(0.4) && w > 8) {
      const p = T(rng.range(-hw + 3, hw - 3), top, rng.range(-hd + 3, hd - 3));
      fl.cylinder(p.x, top + 2.5, p.z, 1.6, 1.6, 2.8, 8, col(0x9a6a40), { capColor: col(0x6a4a30) });
      fl.cylinder(p.x, top + 5.3, p.z, 0.0, 1.8, 1.2, 8, col(0x7a5030));
      for (const [lx, lz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) fl.box(p.x + lx, top + 1.25, p.z + lz, 0.15, 2.5, 0.15, 0, { color: col(0x5a4030) });
    }
    if (h > 40 && rng.chance(0.6)) {
      const p = T(0, top, 0);
      sets.get('metal').box(p.x, top + 6, p.z, 0.25, 12, 0.25, 0, { color: col(0xd0d0d8) });
      sets.get('neon').box(p.x, top + 12.2, p.z, 0.5, 0.5, 0.5, 0, { color: col(0xff3030) });
    }
  }
  // big neon roof sign (90s skyline flavor) on taller buildings
  if (o.roofSign !== null && o.roofSign !== undefined && w >= 12) {
    const sw = Math.min(16, w - 2), shh = sw / 4;
    const uv = atlasUV('signs', o.roofSign);
    const sy = top + 2.2;
    const met = sets.get('metal');
    for (const lx of [-sw * 0.35, sw * 0.35]) { const p = T(lx, 0, hd - 2.2); met.box(p.x, top + 1.3, p.z, 0.3, 2.6, 0.3, o.yaw, { color: col(0x70767e) }); }
    const fr = T(0, 0, hd - 2.0);
    sets.get('flat').box(fr.x, sy + shh / 2, fr.z, sw + 0.4, shh + 0.4, 0.3, o.yaw, { color: col(0x5a6274) });
    sets.get('sign').quad(T(-sw / 2, sy, hd - 1.83), T(sw / 2, sy, hd - 1.83), T(sw / 2, sy + shh, hd - 1.83), T(-sw / 2, sy + shh, hd - 1.83), [uv.u0, uv.v0, uv.u1, uv.v1], [1, 1, 1]);
  }
  // billboard on the roof facing the road
  if (o.billboard !== null && o.billboard !== undefined && w >= 12) addBillboard(track, T(0, top + 0.5, hd - 2), o.yaw, o.billboard, Math.min(14, w - 1), 0.5);
  // graffiti on the side wall near ground
  if (o.graffiti !== null && o.graffiti !== undefined && d > 8) {
    const uv = atlasUV('graffiti', o.graffiti);
    const gw = Math.min(d - 2, 7), gh = gw / 2;
    const gzc = rng.range(-hd + gw / 2 + 0.5, hd - gw / 2 - 0.5);
    const side = rng.chance(0.5) ? 1 : -1;
    const x = side * (hw + 0.04);
    const gb = sets.get('graffiti');
    const a = T(x, y0 + 0.4, gzc + side * gw / 2), b = T(x, y0 + 0.4, gzc - side * gw / 2), c = T(x, y0 + 0.4 + gh, gzc - side * gw / 2), e = T(x, y0 + 0.4 + gh, gzc + side * gw / 2);
    gb.quad(a, b, c, e, [uv.u0, uv.v0, uv.u1, uv.v1], [1, 1, 1]);
  }
  // setback tower
  if (o.setback && h > 28) {
    const w2 = Math.max(8, Math.round(w * 0.65 / 4) * 4), d2 = Math.max(8, d * 0.65), h2 = Math.round(rng.range(8, 24) / 3.5) * 3.5;
    const c = T(0, 0, -d * 0.1);
    addBuilding(track, { ...o, x: c.x, z: c.z, y: top, yBase: top, w: w2, d: d2, h: h2, shop: false, signIndex: null, setback: false, billboard: null, graffiti: null, roofSign: null });
  }
  // collider
  const c = T(0, 0, 0);
  track._staticBox(c.x, (yb + top) / 2, c.z, hw, (top - yb) / 2, hd, o.yaw, 'concrete');
}

function xyz(v) { return [v.x, v.y, v.z]; }

/** Billboard on two posts. base = bottom-center world point, faces local +z of yaw. */
export function addBillboard(track, base, yaw, index, width = 12, postH = 5) {
  const sets = track.sets;
  const T = frame(base.x, base.z, yaw);
  const hgt = width / 2;
  const y0 = base.y + postH;
  const met = sets.get('metal');
  for (const lx of [-width * 0.3, width * 0.3]) { const p = T(lx, 0, -0.3); met.box(p.x, base.y + (postH + hgt) / 2, p.z, 0.35, postH + hgt, 0.35, yaw, { color: col(0x8a9098) }); }
  const fr = T(0, 0, -0.1);
  sets.get('flat').box(fr.x, y0 + hgt / 2, fr.z, width + 0.6, hgt + 0.6, 0.3, yaw, { color: col(0xf4f4f4) });
  const uv = atlasUV('billboards', index);
  const bb = sets.get('billboard');
  bb.quad(T(-width / 2, y0, 0.06), T(width / 2, y0, 0.06), T(width / 2, y0 + hgt, 0.06), T(-width / 2, y0 + hgt, 0.06), [uv.u0, uv.v0, uv.u1, uv.v1], [1, 1, 1]);
  // catwalk + lamps
  const cw = T(0, 0, 0.6);
  met.box(cw.x, y0 - 0.1, cw.z, width, 0.12, 1.0, yaw, { color: col(0x70767e) });
  for (const lx of [-width * 0.33, 0, width * 0.33]) { const p = T(lx, 0, 1.0); met.box(p.x, y0 + 0.2, p.z, 0.25, 0.25, 0.5, yaw, { color: col(0x50565e) }); }
}

/** Suburban house with pitched roof, optional garage. o: {x,z,y,yBase,yaw,w,d,floors,tint,roofColor,rng,garage} */
export function addHouse(track, o) {
  const sets = track.sets, rng = o.rng;
  const T = frame(o.x, o.z, o.yaw);
  const w = o.w, d = o.d, hw = w / 2, hd = d / 2, y0 = o.y, yb = o.yBase - 0.6;
  const h = o.floors * 3.2;
  const top = y0 + h;
  const tint = col(o.tint);
  const fb = sets.get('f_siding');
  const walls = [[[-hw, hd], [hw, hd], w], [[hw, hd], [hw, -hd], d], [[hw, -hd], [-hw, -hd], w], [[-hw, -hd], [-hw, hd], d]];
  const uoff = Math.floor(rng.next() * 4) * 0.25;
  walls.forEach(([a, b, len], i) => {
    const c = shade(tint, i === 0 ? 1 : i === 2 ? 0.86 : 0.93);
    fb.quad(T(a[0], yb, a[1]), T(b[0], yb, b[1]), T(b[0], top, b[1]), T(a[0], top, a[1]), [uoff, (yb - y0) / 12.8, uoff + len / 16, h / 12.8], c);
  });
  // gable roof along x (ridge parallel to the front)
  const rh = Math.min(3.2, d * 0.32), ov = 0.5;
  const rc = col(o.roofColor);
  const fl = sets.get('flat');
  const ridgeA = T(-hw - ov, top + rh, 0), ridgeB = T(hw + ov, top + rh, 0);
  fl.quad(T(-hw - ov, top - 0.2, hd + ov), T(hw + ov, top - 0.2, hd + ov), ridgeB, ridgeA, null, rc);
  fl.quad(T(hw + ov, top - 0.2, -hd - ov), T(-hw - ov, top - 0.2, -hd - ov), ridgeA, ridgeB, null, shade(rc, 0.8));
  // gables
  const gc = shade(tint, 0.95);
  fl.quad(T(hw, top, hd), T(hw, top, -hd), T(hw, top + rh, 0), T(hw, top + rh, 0), null, gc);
  fl.quad(T(-hw, top, -hd), T(-hw, top, hd), T(-hw, top + rh, 0), T(-hw, top + rh, 0), null, gc);
  // chimney
  if (rng.chance(0.6)) { const p = T(hw * 0.5, 0, -hd * 0.3); fl.box(p.x, top + rh * 0.7, p.z, 0.9, rh * 1.4 + 1, 0.9, o.yaw, { color: col(0xb05a40) }); }
  // door + porch
  const dp = T(rng.range(-hw * 0.4, hw * 0.4), 0, hd + 0.05);
  fl.box(dp.x, y0 + 1.05, dp.z, 1.1, 2.1, 0.12, o.yaw, { color: col(rng.pick([0xc03030, 0x2a5ab0, 0x2a8a4a, 0xf0c020, 0x6a3a20])) });
  const pp = T(0, 0, hd + 1.0);
  fl.box(pp.x, y0 + 0.15, pp.z, w * 0.6, 0.3, 2.0, o.yaw, { color: col(0xd8d0c0) });
  // garage
  if (o.garage) {
    const gw = 6, gd = 6.5, gx = hw + gw / 2;
    const gp = T(gx, 0, hd - gd / 2);
    const gh = 3.0;
    const gT = frame(gp.x, gp.z, o.yaw);
    const fs = sets.get('f_siding');
    const gwalls = [[[gw / 2, gd / 2], [gw / 2, -gd / 2], gd], [[gw / 2, -gd / 2], [-gw / 2, -gd / 2], gw]];
    gwalls.forEach(([a, b, len]) => fs.quad(gT(a[0], yb, a[1]), gT(b[0], yb, b[1]), gT(b[0], y0 + gh, b[1]), gT(a[0], y0 + gh, a[1]), [0, 0, len / 16, gh / 12.8], shade(tint, 0.9)));
    const fq = [gT(-gw / 2, yb, gd / 2), gT(gw / 2, yb, gd / 2), gT(gw / 2, y0 + gh, gd / 2), gT(-gw / 2, y0 + gh, gd / 2)];
    fs.quad(fq[0], fq[1], fq[2], fq[3], [0, 0, gw / 16, gh / 12.8], tint);
    sets.get('garage').quad(gT(-2.4, y0, gd / 2 + 0.03), gT(2.4, y0, gd / 2 + 0.03), gT(2.4, y0 + 2.5, gd / 2 + 0.03), gT(-2.4, y0 + 2.5, gd / 2 + 0.03), [0, 0, 1, 1], col(0xffffff));
    fl.box(gp.x, y0 + gh + 0.1, gp.z, gw + 0.6, 0.25, gd + 0.6, o.yaw, { color: shade(rc, 0.9) });
    track._staticBox(gp.x, (yb + y0 + gh) / 2, gp.z, gw / 2, (y0 + gh - yb) / 2, gd / 2, o.yaw);
  }
  const c = T(0, 0, 0);
  track._staticBox(c.x, (yb + top) / 2, c.z, hw, (top - yb) / 2, hd, o.yaw, 'wood');
}

/** Stack of shipping containers (static). */
export function addContainerStack(track, x, y, z, yaw, rows, cols, levels, rng) {
  const sets = track.sets;
  const T = frame(x, z, yaw);
  const L = 12.2, W = 2.45, H = 2.6;
  const colors = [0xd8402a, 0x2a6ad8, 0x2ab06a, 0xf0a020, 0x1aa8b8, 0xe8e0d0, 0x9a3ad0, 0xd86a2a];
  const cb = sets.get('container');
  const fl = sets.get('flat');
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const lv = Math.max(1, levels - (rng.chance(0.35) ? rng.int(0, levels - 1) : 0));
    for (let l = 0; l < lv; l++) {
      const p = T((c - (cols - 1) / 2) * (W + 0.25), 0, (r - (rows - 1) / 2) * (L + 0.6));
      const tint = col(rng.pick(colors));
      const yy = y + l * H;
      const cT = frame(p.x, p.z, yaw);
      // long sides with container texture
      const hx = W / 2, hz = L / 2;
      cb.quad(cT(hx, yy, hz), cT(hx, yy, -hz), cT(hx, yy + H, -hz), cT(hx, yy + H, hz), [0, 0, 2, 1], tint);
      cb.quad(cT(-hx, yy, -hz), cT(-hx, yy, hz), cT(-hx, yy + H, hz), cT(-hx, yy + H, -hz), [0, 0, 2, 1], shade(tint, 0.88));
      fl.quad(cT(-hx, yy, hz), cT(hx, yy, hz), cT(hx, yy + H, hz), cT(-hx, yy + H, hz), null, shade(tint, 0.8));
      fl.quad(cT(hx, yy, -hz), cT(-hx, yy, -hz), cT(-hx, yy + H, -hz), cT(hx, yy + H, -hz), null, shade(tint, 0.75));
      fl.quad(cT(-hx, yy + H, hz), cT(hx, yy + H, hz), cT(hx, yy + H, -hz), cT(-hx, yy + H, -hz), null, shade(tint, 0.95));
    }
    const p = T((c - (cols - 1) / 2) * (W + 0.25), 0, (r - (rows - 1) / 2) * (L + 0.6));
    track._staticBox(p.x, y + lv * H / 2, p.z, W / 2, lv * H / 2, L / 2, yaw, 'metal');
  }
}

/** Big harbor gantry crane (static, decorative + leg colliders). */
export function addCrane(track, x, y, z, yaw, color = 0xe8b020) {
  const sets = track.sets, T = frame(x, z, yaw), met = sets.get('metal');
  const c = col(color), dk = shade(c, 0.75);
  const legH = 26, span = 18, depth = 12;
  for (const lx of [-span / 2, span / 2]) for (const lz of [-depth / 2, depth / 2]) {
    const p = T(lx, 0, lz); met.box(p.x, y + legH / 2, p.z, 1.2, legH, 1.2, yaw, { color: c });
    track._staticBox(p.x, y + legH / 2, p.z, 0.6, legH / 2, 0.6, yaw, 'metal');
  }
  for (const lz of [-depth / 2, depth / 2]) { const p = T(0, 0, lz); met.box(p.x, y + legH, p.z, span + 1.2, 1.6, 1.2, yaw, { color: dk }); }
  for (const lx of [-span / 2, span / 2]) { const p = T(lx, 0, 0); met.box(p.x, y + legH * 0.45, p.z, 0.8, 0.8, depth, yaw, { color: dk }); }
  // boom (extends over the water toward -z local)
  const bp = T(0, 0, -14);
  met.box(bp.x, y + legH + 2.2, bp.z, 3, 2.2, depth + 40, yaw, { color: c });
  const cab = T(0, 0, -6);
  met.box(cab.x, y + legH - 1.5, cab.z, 3.5, 3, 3.5, yaw, { color: col(0xf4f4f4) });
  const back = T(0, 0, 12);
  met.box(back.x, y + legH + 3, back.z, 5, 4, 5, yaw, { color: dk });
  // cables
  const hook = T(0, 0, -22);
  met.box(hook.x, y + legH - 6, hook.z, 0.12, 16, 0.12, yaw, { color: col(0x303030) });
  met.box(hook.x, y + legH - 14, hook.z, 1.2, 0.8, 1.2, yaw, { color: col(0xd8402a) });
}

/** Simple tree (static) into the leaves/flat sets. */
export function addStaticTree(track, x, y, z, rng, kind = 'round') {
  const fl = track.sets.get('flat'), lv = track.sets.get('leaves');
  if (kind === 'palm') {
    const h = rng.range(7, 10);
    fl.cylinder(x, y, z, 0.22, 0.3, h, 6, col(0x8a6a44));
    for (let k = 0; k < 7; k++) { const a = k / 7 * Math.PI * 2 + rng.next(); lv.box(x + Math.cos(a) * 1.6, y + h - 0.2, z + Math.sin(a) * 1.6, 3.4, 0.12, 0.8, -a, { color: col(k % 2 ? 0x2fb84a : 0x45c85a) }); }
    return;
  }
  if (kind === 'pine') {
    const h = rng.range(6, 10);
    fl.cylinder(x, y, z, 0.2, 0.3, h * 0.3, 5, col(0x6a4a2a));
    lv.cylinder(x, y + h * 0.25, z, 0, h * 0.28, h * 0.75, 7, col(0x2f8a3a));
    return;
  }
  const h = rng.range(2.4, 3.6), r = rng.range(1.8, 3.0);
  fl.cylinder(x, y, z, 0.18, 0.28, h, 6, col(0x7a5030));
  const g = rng.pick([0x48b83c, 0x5ac848, 0x3aa83a, 0x6ad050]);
  lv.sphere(x, y + h + r * 0.6, z, r, col(g), 7, 5);
  lv.sphere(x + r * 0.5, y + h + r * 0.3, z + r * 0.2, r * 0.6, col(g, 0.9), 6, 4);
}
