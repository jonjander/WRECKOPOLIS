// SNOW WAY! (ski jump) — FIX-EJECTSTUNTS. Own venue (stadium variant 'skijump', routed by stadiumBridge.js): a big snowy
// ski-jump hill in a sunny valley. The car starts on top of the inrun tower, rolls down the 35 deg inrun, and the driver is
// ejected at the takeoff table; he flies down a landing hill shaped like a real one (knoll, K-point, hill size, outrun).
//   Score = distance points (60 at the K-point, +-1.8 per metre) + style points (5 judges x 0..20, best and worst dropped):
//   steady flight (little tumbling), landing upright and soft, not over the hill size.
//   In the air: HOLD GAS = V-STYLE (a little lift + steadier body), LEFT/RIGHT = body english as usual.
// World layout: +Z = downhill, takeoff edge at (0, Y_EDGE, 0), the outrun is at y = 0 (= stadium.groundY), so every place
// StuntMode clamps to groundY stays sane; flags/cameras that assume flat ground are patched by the event (update()).
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../../physics/physics.js';
import { createEnvironment } from '../../world/environment.js';
import { getTex } from '../../world/textures.js';
import { MeshBuilder, BuilderSet, col } from '../../world/geom.js';
import { makeRng } from '../../core/rng.js';
import { canvasTexture, drawSignText } from './art.js';
import { baseEvent, clamp, landingOf, makeCrowd, heldAction, venueCam } from './ev_common.js';

const D2R = Math.PI / 180;
export const SKI = {
  K: 125, HS: 145,                        // K-point / hill size (horizontal metres from the takeoff edge)
  VN: 41, AN: 6, GAP: 30,                 // nominal flight the landing hill is shaped around (launch speed, angle) + how far
                                          // below it the hill runs mid-flight (bigger = smoother distance per degree)
  TABLE_DEG: 10.5, TABLE_LEN: 8, RT: 220, INRUN_DEG: 30, STRAIGHT: 55, RTOP: 60, START_LEN: 26, // (RT: a big transition radius so cars don't bottom out at 40 m/s)
  RW: 10,                                 // inrun width
  HW: 24,                                 // half width of the prepared landing hill
  LEN: 80,                                // K -> flat outrun transition length
  OUT_END: 300,                           // end of the outrun (barrier + grandstand)
};
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const smooth = (t) => t * t * (3 - 2 * t);

/** Landing-hill + inrun profile (pure math, shared by the venue and the event). */
export function skiProfile(G = 12.26) {
  const { K, VN, AN, LEN } = SKI;
  const a = AN * D2R, kq = G / (2 * VN * VN * Math.cos(a) ** 2), ta = Math.tan(a);
  const traj = (z) => 1.3 + z * ta - kq * z * z;
  // (a linear taper keeps the hill ~10 deg flatter than the flight path at K: ~6 m of distance per degree of launch
  //  angle instead of a cliff where flights skim the slope, and landings near K stay soft enough)
  const gap = (z) => { const u = z / K; return (1 - u) * (4.3 + SKI.GAP * u); };
  const rel0 = (z) => traj(z) - gap(z);
  const sK = (rel0(K) - rel0(K - 0.01)) / 0.01;
  const STEP = 0.5, tbl = [];
  { let y = rel0(K); for (let z = K; z <= SKI.OUT_END + 400; z += STEP) { tbl.push(y); const t = Math.min(1, (z - K) / LEN); y += sK * (1 - smooth(t)) * STEP; } }
  const hillRel = (z) => {
    if (z <= 0) return rel0(0);
    if (z <= K) return rel0(z);
    const f = (z - K) / STEP, i = Math.min(tbl.length - 2, Math.floor(f));
    return tbl[i] + (tbl[i + 1] - tbl[i]) * (f - i);
  };
  const yEdge = -hillRel(K + LEN + 1);
  // inrun: walk uphill from the edge along the arc length
  const segs = [];
  const t1 = SKI.TABLE_DEG * D2R, t2 = SKI.INRUN_DEG * D2R;
  const L1 = SKI.TABLE_LEN / Math.cos(t1), L2 = SKI.RT * (t2 - t1), L3 = SKI.STRAIGHT / Math.cos(t2), L4 = SKI.RTOP * t2, L5 = SKI.START_LEN;
  const angAt = (s) => {
    if (s < L1) return t1;
    if (s < L1 + L2) return t1 + (t2 - t1) * (s - L1) / L2;
    if (s < L1 + L2 + L3) return t2;
    if (s < L1 + L2 + L3 + L4) return t2 * (1 - (s - L1 - L2 - L3) / L4);
    return 0;
  };
  const total = L1 + L2 + L3 + L4 + L5;
  let z = 0, y = 0;
  segs.push({ z, y, arc: 0 });
  for (let s = 0; s < total - 1e-6;) {
    const ds = Math.min(1, total - s), th = angAt(s + ds / 2);
    z -= Math.cos(th) * ds; y += Math.sin(th) * ds; s += ds;
    segs.push({ z, y, arc: s });
  }
  segs.reverse(); // ascending z
  const inrunRel = (zz) => {
    if (zz >= 0) return 0;
    if (zz <= segs[0].z) return segs[0].y;
    let lo = 0, hi = segs.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (segs[m].z <= zz) lo = m; else hi = m; }
    const A = segs[lo], B = segs[hi], f = (zz - A.z) / Math.max(1e-6, B.z - A.z);
    return A.y + (B.y - A.y) * f;
  };
  return { traj, hillRel, yEdge, inrun: segs, inrunRel, zTop: segs[0].z, yTopRel: segs[0].y, startFlat: L5 };
}

// ================================================================== VENUE (stadium-compatible return shape)
export async function buildSkiJumpVenue(ctx, { seed = 1, timeOfDay = 'day' } = {}) {
  const { scene, physics } = ctx;
  const rng = makeRng((seed | 0) + 4242);
  const group = new THREE.Group(); group.name = 'skiJumpVenue';
  scene.add(group);
  const environment = createEnvironment(scene, { theme: 'stadium', timeOfDay, renderer: ctx.renderer, quality: ctx.quality, seed });
  const P = skiProfile(-(physics.gravityY || -12.26));
  const YE = P.yEdge, K = SKI.K, HS = SKI.HS, HW = SKI.HW, RW = SKI.RW, hw = RW / 2;
  const hillY = (z) => YE + P.hillRel(z);                 // prepared landing hill / outrun surface (absolute)
  const slopeTerrain = (z) => YE - 3 + 0.22 * (-z);       // natural mountain slope under the inrun (z < 0)
  const baseY = (z) => (z < 0 ? slopeTerrain(z) : Math.max(0, hillY(z)));
  const wall = (x) => Math.max(0, Math.abs(x) - 62) * 0.34; // valley sides
  const bump = (z, x) => (Math.abs(x) > 70 ? (Math.sin(z * 0.045 + x * 0.03) * 2.2 + Math.sin(z * 0.11 - x * 0.07) * 1.1) * Math.min(1, (Math.abs(x) - 70) / 40) : 0);
  const terrainY = (z, x) => baseY(z) + wall(x) + bump(z, x);
  const inrunY = (z) => YE + P.inrunRel(z);
  const D = [];
  const own = (x) => { D.push(x); return x; };
  const staticBody = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const trimesh = (pos, idx, surface, friction, material = 'concrete') => {
    const cd = RAPIER.ColliderDesc.trimesh(new Float32Array(pos), new Uint32Array(idx)).setFriction(friction).setCollisionGroups(DEFAULT_GROUPS.static);
    physics.register(physics.world.createCollider(cd, staticBody), { kind: 'static', material, surface });
  };
  const box = (x, y, z, hx, hy, hz, pitch = 0, opts = {}) => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, opts.yaw || 0, 0, 'YXZ'));
    const cd = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setFriction(opts.friction ?? 0.4).setRestitution(opts.restitution ?? 0.1).setCollisionGroups(DEFAULT_GROUPS.static);
    physics.register(physics.world.createCollider(cd, staticBody), { kind: 'static', material: opts.material || 'concrete', surface: opts.surface });
  };
  // ---------------------------------------------------------------- textures + materials
  const snowTex = own(canvasTexture(128, 128, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) { const v = 205 + Math.floor(Math.random() * 45); g.fillStyle = `rgb(${v},${Math.min(255, v + 6)},255)`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
  }, { repeat: [1, 1] }));
  snowTex.wrapS = snowTex.wrapT = THREE.RepeatWrapping;
  const inrunTex = own(canvasTexture(128, 256, (g, w, h) => {
    g.fillStyle = '#f4f8ff'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 300; i++) { g.fillStyle = 'rgba(200,220,245,0.6)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    g.fillStyle = '#7fc4ff'; g.fillRect(w * 0.27, 0, w * 0.1, h); g.fillRect(w * 0.63, 0, w * 0.1, h); // the two ice tracks
    g.fillStyle = '#4aa8ff'; g.fillRect(w * 0.3, 0, w * 0.04, h); g.fillRect(w * 0.66, 0, w * 0.04, h);
    g.fillStyle = '#ff3b30'; g.fillRect(0, 0, w * 0.05, h); g.fillRect(w * 0.95, 0, w * 0.05, h);
  }));
  inrunTex.wrapS = inrunTex.wrapT = THREE.RepeatWrapping;
  const numTex = own(canvasTexture(1024, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 18; i++) {
      const x = (i % 4) * 256, y = Math.floor(i / 4) * 64;
      const isK = i === 16, isHS = i === 17, n = isK ? K : isHS ? HS : 50 + i * 10;
      g.fillStyle = isK ? '#ff2a2a' : isHS ? '#18b84a' : '#1f6bff'; g.fillRect(x + 4, y + 4, 248, 56);
      g.fillStyle = '#ffffff'; g.fillRect(x + 4, y + 4, 248, 6);
      drawSignText(g, isK ? `K ${n}` : isHS ? `HS ${n}` : `${n}`, x + 128, y + 34, 46, { fill: '#ffffff', stroke: '#101030', shadow: null, italic: false });
    }
  }));
  const std = (o) => own(new THREE.MeshStandardMaterial({ roughness: 0.85, ...o }));
  const materials = {
    snow: std({ map: snowTex, vertexColors: true, roughness: 0.93 }),
    inrun: std({ map: inrunTex, vertexColors: true, roughness: 0.35 }),
    flat: std({ vertexColors: true, roughness: 0.7 }),
    metal: std({ vertexColors: true, roughness: 0.4, metalness: 0.45 }),
    lines: std({ vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    numbers: std({ map: numTex, vertexColors: true, roughness: 0.6, emissive: 0xffffff, emissiveMap: numTex, emissiveIntensity: 0.2 }),
    sponsors: std({ map: getTex('sponsors'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('sponsors'), emissiveIntensity: 0.15, side: THREE.DoubleSide }),
    glass: std({ color: 0x9fd8ff, roughness: 0.1, metalness: 0.3, emissive: 0x204060, emissiveIntensity: 0.3 }),
    leaves: std({ vertexColors: true, roughness: 0.8 }),
  };
  const sets = new BuilderSet();
  const snowB = sets.get('snow'), flat = sets.get('flat'), met = sets.get('metal'), lines = sets.get('lines');
  const SNOW = col(0xedf3fc), SNOW_B = col(0xdde7f5), SNOW_SH = col(0xdfe9f6), SNOW_DARK = col(0xcbd8ec);
  // ---------------------------------------------------------------- landing hill (prepared strip, fine rows) + collider
  const zsH = [];
  for (let z = 0; z < 40; z += 1) zsH.push(z);
  for (let z = 40; z <= SKI.OUT_END + 60; z += 2) zsH.push(z);
  const colX = [-260, -150, -90, -62, -HW, HW, 62, 90, 150, 260];
  const cpos = [], cidx = [];
  for (let i = 0; i < zsH.length - 1; i++) {
    const za = zsH[i], zb = zsH[i + 1], ya = hillY(za), yb = hillY(zb);
    // groomed corduroy: stripes down the fall line
    for (let k = 0; k < 12; k++) {
      const xa = -HW + k * (2 * HW / 12), xb = xa + 2 * HW / 12;
      snowB.quad(V3(xb, Math.max(0, ya), za), V3(xa, Math.max(0, ya), za), V3(xa, Math.max(0, yb), zb), V3(xb, Math.max(0, yb), zb), [xb / 6, za / 6, xa / 6, zb / 6], k % 2 ? SNOW : SNOW_B);
    }
  }
  // knoll drop face under the table edge + inrun-side terrain + valley terrain (coarser), all into one collider
  const zsT = [];
  for (let z = -230; z < 0; z += 6) zsT.push(z);
  for (const z of zsH) zsT.push(z);
  for (let z = SKI.OUT_END + 66; z <= 620; z += 12) zsT.push(z);
  const visX = [-280, -220, -170, -130, -100, -80, -62, -45, -HW, HW, 45, 62, 80, 100, 130, 170, 220, 280];
  for (let i = 0; i < zsT.length - 1; i++) {
    const za = zsT[i], zb = zsT[i + 1];
    for (let j = 0; j < visX.length - 1; j++) {
      const xa = visX[j], xb = visX[j + 1];
      if (za >= 0 && xa === -HW) continue; // prepared strip already built
      const p = [V3(xb, terrainY(za, xb), za), V3(xa, terrainY(za, xa), za), V3(xa, terrainY(zb, xa), zb), V3(xb, terrainY(zb, xb), zb)];
      const shade = (Math.abs(xa) > 70 ? SNOW_DARK : SNOW_SH);
      snowB.quad(p[0], p[1], p[2], p[3], [xb / 6, za / 6, xa / 6, zb / 6], shade);
    }
    // collider rows (no visual bumps: |x| <= 62 is exact, beyond only the walls)
    for (let j = 0; j < colX.length - 1; j++) {
      const xa = colX[j], xb = colX[j + 1];
      const h = (z, x) => baseY(z) + wall(x);
      const b = cpos.length / 3;
      cpos.push(xb, h(za, xb), za, xa, h(za, xa), za, xa, h(zb, xa), zb, xb, h(zb, xb), zb);
      cidx.push(b, b + 2, b + 1, b, b + 3, b + 2); // (same winding as WORLD's stadium runway)
    }
  }
  trimesh(cpos, cidx, 'dirt', 0.45);
  // safety ground under everything at the outrun level
  box(0, -0.5, 200, 900, 0.5, 900, 0, { friction: 0.8, surface: 'dirt' });
  // knoll front face under the table (between the edge and the hill below)
  snowB.quad(V3(-hw - 1, hillY(0) - 0.2, 0.02), V3(hw + 1, hillY(0) - 0.2, 0.02), V3(hw + 1, YE, 0.02), V3(-hw - 1, YE, 0.02), [0, 0, 1, 1], col(0xd8e6f8), V3(0, 0, 1));
  // ---------------------------------------------------------------- marker lines on the hill: every 10 m, K (red), HS (green)
  const hillLine = (z, w, c) => {
    const ya = hillY(z - w / 2) + 0.04, yb = hillY(z + w / 2) + 0.04;
    lines.quad(V3(HW, ya, z - w / 2), V3(-HW, ya, z - w / 2), V3(-HW, yb, z + w / 2), V3(HW, yb, z + w / 2), null, c);
  };
  for (let z = 50; z <= 180; z += 10) if (Math.abs(z - K) > 2 && Math.abs(z - HS) > 2) hillLine(z, 0.35, col(0x4aa8ff));
  hillLine(K, 1.3, col(0xff2a2a)); hillLine(HS, 1.3, col(0x18c050));
  // side lines (blue edge of the prepared strip) + spruce-green distance twigs
  for (const sg of [-1, 1]) for (let i = 0; i < zsH.length - 1; i += 1) {
    const za = zsH[i], zb = zsH[i + 1]; if (za < 4 || za > 215) continue;
    const x0 = sg * (HW - 0.6), x1 = sg * (HW - 1.4);
    const ya = Math.max(0, hillY(za)) + 0.04, yb = Math.max(0, hillY(zb)) + 0.04;
    lines.quad(sg > 0 ? V3(x0, ya, za) : V3(x1, ya, za), sg > 0 ? V3(x1, ya, za) : V3(x0, ya, za), sg > 0 ? V3(x1, yb, zb) : V3(x0, yb, zb), sg > 0 ? V3(x0, yb, zb) : V3(x1, yb, zb), null, col(0x2e9e4a));
  }
  // ---------------------------------------------------------------- distance boards along both sides (number atlas)
  const nums = sets.get('numbers');
  const boardsAt = [];
  for (let n = 50; n <= 200; n += 10) if (Math.abs(n - K) > 4 && Math.abs(n - HS) > 4) boardsAt.push([n, (n - 50) / 10]);
  boardsAt.push([K, 16], [HS, 17]);
  for (const [n, i] of boardsAt) {
    const u0 = (i % 4) * 0.25, v1 = 1 - Math.floor(i / 4) * 0.125, v0 = v1 - 0.125;
    for (const sg of [-1, 1]) {
      const x = sg * (HW + 3.5), y = Math.max(0, hillY(n)) + 1.6, W = n === K || n === HS ? 4.2 : 3.2, H = W * 0.25;
      // board faces the hill centre-line, tilted toward the jumpers coming down
      const dx = -sg * 0.7, dz = -0.7;
      const rx = dz, rz = -dx; // right vector of the board face
      const p0 = V3(x - rx * W, y, n - rz * W), p1 = V3(x + rx * W, y, n + rz * W);
      nums.quad(p0, p1, V3(p1.x, y + H * 2, p1.z), V3(p0.x, y + H * 2, p0.z), [u0, v0, u0 + 0.25, v1], [1, 1, 1]);
      met.box(x, y - 0.8, n, 0.25, 1.6, 0.25, 0, { color: col(0xdde3ea) });
    }
  }
  // sponsor boards along the hill edges (follow the slope)
  const sp = sets.get('sponsors');
  for (const sg of [-1, 1]) for (let z = 8; z < 290; z += 6) {
    const za = z, zb = z + 6, x = sg * (HW + 0.6);
    const ya = Math.max(0, hillY(za)), yb = Math.max(0, hillY(zb));
    const q = sg < 0 ? [V3(x, ya, za), V3(x, yb, zb), V3(x, yb + 1.2, zb), V3(x, ya + 1.2, za)] : [V3(x, yb, zb), V3(x, ya, za), V3(x, ya + 1.2, za), V3(x, yb + 1.2, zb)];
    sp.quad(q[0], q[1], q[2], q[3], [za / 16, 0, zb / 16, 1], [1, 1, 1]);
  }
  // ---------------------------------------------------------------- inrun deck + walls + tower
  const inr = sets.get('inrun');
  const dpos = [], didx = [];
  const segs = P.inrun;
  for (let i = 0; i < segs.length - 1; i++) {
    const A = segs[i], B = segs[i + 1];
    const ya = YE + A.y, yb = YE + B.y;
    inr.quad(V3(hw, ya, A.z), V3(-hw, ya, A.z), V3(-hw, yb, B.z), V3(hw, yb, B.z), [1, A.arc / 12, 0, B.arc / 12], [1, 1, 1]);
    // deck sides (white/red) + underside
    for (const sg of [-1, 1]) {
      const x = sg * hw;
      const q = sg < 0 ? [V3(x, ya - 1.4, A.z), V3(x, yb - 1.4, B.z), V3(x, yb, B.z), V3(x, ya, A.z)] : [V3(x, yb - 1.4, B.z), V3(x, ya - 1.4, A.z), V3(x, ya, A.z), V3(x, yb, B.z)];
      flat.quad(q[0], q[1], q[2], q[3], null, col(0xe0281e));
    }
    flat.quad(V3(-hw, ya - 1.4, A.z), V3(hw, ya - 1.4, A.z), V3(hw, yb - 1.4, B.z), V3(-hw, yb - 1.4, B.z), null, col(0xc81e18));
    const b = dpos.length / 3;
    dpos.push(hw, ya, A.z, -hw, ya, A.z, -hw, yb, B.z, hw, yb, B.z);
    didx.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
  trimesh(dpos, didx, 'asphalt', 1.0);
  // guard walls (visual sponsor strip + colliders every ~4 m of arc)
  for (let i = 0; i < segs.length - 1; i += 4) {
    const A = segs[i], B = segs[Math.min(segs.length - 1, i + 4)];
    const ya = YE + A.y, yb = YE + B.y, len = Math.hypot(B.z - A.z, yb - ya);
    const pitch = -Math.atan2(yb - ya, B.z - A.z);
    for (const sg of [-1, 1]) {
      const x = sg * (hw + 0.3);
      box(x, (ya + yb) / 2 + 0.7, (A.z + B.z) / 2, 0.3, 1.4, len / 2 + 0.05, pitch, { friction: 0.2 });
      const q = sg < 0 ? [V3(x, ya, A.z), V3(x, yb, B.z), V3(x, yb + 1.3, B.z), V3(x, ya + 1.3, A.z)] : [V3(x, yb, B.z), V3(x, ya, A.z), V3(x, ya + 1.3, A.z), V3(x, yb + 1.3, B.z)];
      sp.quad(q[0], q[1], q[2], q[3], [A.arc / 16, 0, B.arc / 16, 1], [1, 1, 1]);
    }
  }
  // tower legs + cross beams under the inrun (red/white lattice)
  for (let z = -8; z > P.zTop; z -= 8) {
    const y = inrunY(z) - 1.4, gy = terrainY(z, 0);
    if (y - gy < 1.5) continue;
    for (const sg of [-1, 1]) met.box(sg * (hw - 0.6), (y + gy) / 2, z, 0.8, y - gy, 0.8, 0, { color: col(0xffffff) });
    for (let yy = gy + 6; yy < y - 1; yy += 7) met.box(0, yy, z, RW - 0.8, 0.4, 0.4, 0, { color: col(0xe0281e) });
  }
  // start house + gate on the top platform
  const yTop = YE + P.yTopRel, zT = P.zTop;
  flat.box(0, yTop + 4, zT - 3, RW + 6, 8, 6, 0, { color: col(0x1f6bff) });
  flat.box(0, yTop + 8.4, zT - 3, RW + 7, 0.8, 7, 0, { color: col(0xffffff) });
  for (const sg of [-1, 1]) met.box(sg * (hw + 0.5), yTop + 3.5, zT + 10, 0.4, 7, 0.4, 0, { color: col(0xffd21a) });
  flat.box(0, yTop + 6.8, zT + 10, RW + 1.4, 1.6, 0.3, 0, { color: col(0xff2d92) });
  box(0, yTop + 4, zT - 3, hw + 3, 4, 3);
  // takeoff edge: red line + small judges' tower near the K-point
  lines.quad(V3(hw, YE + 0.03, -0.5), V3(-hw, YE + 0.03, -0.5), V3(-hw, YE + 0.03, 0), V3(hw, YE + 0.03, 0), null, col(0xff2a2a), V3(0, 1, 0));
  {
    const jx = -(HW + 16), jz = 96, jy = terrainY(jz, jx);
    flat.box(jx, jy + 7, jz, 10, 14, 12, 0, { color: col(0xf2f2f2) });
    flat.box(jx, jy + 14.4, jz, 11, 0.8, 13, 0, { color: col(0xe0281e) });
    sets.get('glass').box(jx + 5.05, jy + 10.5, jz, 0.1, 3.2, 10, 0, { color: [1, 1, 1] });
  }
  // ---------------------------------------------------------------- outrun: barrier, grandstands, flags, scoreboard
  const OE = SKI.OUT_END;
  flat.box(0, 0.8, OE, 2 * HW + 30, 1.6, 1.2, 0, { color: col(0xff3b30) });
  box(0, 1, OE, HW + 15, 1.5, 0.6, 0, { restitution: 0.3 });
  const crowdRows = [];
  for (const sg of [-1, 1]) {
    const x0 = sg * (HW + 12);
    for (let tier = 0; tier < 7; tier++) {
      const x = x0 + sg * tier * 1.7, y = tier * 1.25;
      flat.box(x + sg * 0.85, y + 0.6, 248, 1.7, 1.2, 84, 0, { color: col(tier % 2 ? 0x3a6ad8 : 0xffd21a) });
      crowdRows.push({ x0: x, z0: 208, x1: x, z1: 288, y: y + 1.2 });
    }
    flat.box(x0 + sg * 13, 12, 248, 0.6, 2, 86, 0, { color: col(0xff2d92) });
    for (let k = 0; k < 6; k++) met.box(x0 + sg * 12.5, 6, 208 + k * 16, 0.4, 12, 0.4, 0, { color: col(0xdddddd) });
  }
  for (let tier = 0; tier < 6; tier++) {
    const z = OE + 6 + tier * 1.7, y = tier * 1.25;
    flat.box(0, y + 0.6, z + 0.85, 70, 1.2, 1.7, 0, { color: col(tier % 2 ? 0xffffff : 0xff3b30) });
    crowdRows.push({ x0: -34, z0: z, x1: 34, z1: z, y: y + 1.2 });
  }
  // flags along the outrun (cheerful colours)
  const FLAG = [0xff3b30, 0xffcc00, 0x34c759, 0x007aff, 0xff9500, 0xaf52de, 0xff2d92, 0x00c7be];
  for (const sg of [-1, 1]) for (let k = 0; k < 9; k++) {
    const z = 150 + k * 16, x = sg * (HW + 6), y = Math.max(0, hillY(z));
    met.box(x, y + 4, z, 0.15, 8, 0.15, 0, { color: col(0xeeeeee) });
    flat.box(x, y + 7.2, z + 1, 0.06, 1.4, 2, 0, { color: col(FLAG[(k + (sg > 0 ? 3 : 0)) % FLAG.length]) });
  }
  // ---------------------------------------------------------------- snowy pines all over the valley
  const lv = sets.get('leaves');
  for (let k = 0; k < 260; k++) {
    const x = (rng.next() < 0.5 ? -1 : 1) * (34 + rng.next() * 240), z = -220 + rng.next() * 760;
    if (Math.abs(x) < HW + 30 && z > 180 && z < OE + 25) continue; // keep the stands clear
    if (Math.abs(x) < 40 && z < 10 && z > P.zTop - 20) continue;    // and the inrun
    const y = terrainY(z, x), h = 5 + rng.next() * 6;
    flat.cylinder(x, y, z, 0.3, 0.4, h * 0.3, 5, col(0x7a5030));
    const g = col(rng.next() < 0.5 ? 0x2f8f46 : 0x3aa652);
    lv.cylinder(x, y + h * 0.25, z, 0, h * 0.42, h * 0.55, 7, g, { capTop: false });
    lv.cylinder(x, y + h * 0.55, z, 0, h * 0.3, h * 0.45, 7, g, { capTop: false });
    lv.cylinder(x, y + h * 0.82, z, 0, h * 0.16, h * 0.22, 7, SNOW, { capTop: false });
  }
  sets.buildInto(group, materials, { shadowless: ['snow', 'lines', 'numbers', 'sponsors'] });
  // crowd + scoreboard (the "show" StuntMode talks to)
  const crowd = makeCrowd(scene, crowdRows, rng, { perMeter: 0.75, disposer: { add: own } });
  let screenLines = ['SNOW WAY!', 'SKI JUMP', `K ${K} · HS ${HS}`];
  const sbCanvas = document.createElement('canvas'); sbCanvas.width = 1024; sbCanvas.height = 512;
  const sbTex = own(new THREE.CanvasTexture(sbCanvas)); sbTex.colorSpace = THREE.SRGBColorSpace;
  const drawBoard = () => {
    const g = sbCanvas.getContext('2d');
    g.fillStyle = '#101848'; g.fillRect(0, 0, 1024, 512);
    g.strokeStyle = '#ffd21a'; g.lineWidth = 16; g.strokeRect(8, 8, 1008, 496);
    screenLines.slice(0, 3).forEach((ln, i) => drawSignText(g, String(ln).slice(0, 26), 512, 110 + i * 150, i === 0 ? 96 : 76, { fill: i === 0 ? '#ffd21a' : '#ffffff', stroke: '#000', shadow: i === 0 ? '#ff2d92' : null }));
    sbTex.needsUpdate = true;
  };
  drawBoard();
  const sbMat = own(new THREE.MeshBasicMaterial({ map: sbTex, toneMapped: false }));
  const board = new THREE.Mesh(own(new THREE.PlaneGeometry(26, 13)), sbMat);
  board.position.set(0, 22, OE + 18); board.rotation.y = Math.PI; group.add(board);
  const boardBack = new THREE.Mesh(own(new THREE.BoxGeometry(27, 14, 1)), materials.flat);
  boardBack.position.set(0, 22, OE + 18.6); group.add(boardBack);
  const leg = new THREE.Mesh(own(new THREE.BoxGeometry(1.2, 16, 1.2)), materials.metal);
  leg.position.set(0, 8, OE + 19); group.add(leg);
  group.updateMatrixWorld(true);
  let animT = 0;
  const st = {
    group, environment,
    start: { position: V3(0, yTop + 0.9, zT + 7), quaternion: new THREE.Quaternion() },
    runwayLength: -zT,
    rampTop: { position: V3(0, YE, 0), direction: V3(0, -Math.sin(SKI.TABLE_DEG * D2R), Math.cos(SKI.TABLE_DEG * D2R)) },
    landing: { origin: V3(0, YE, 0), direction: V3(0, 0, 1), width: 2 * HW, length: 220 },
    lake: null, water: null, waterLevel: null, groundY: 0,
    isInWater() { return false; },
    groundHeightAt(x, z) { if (Math.abs(x) <= hw && z < 0 && z >= P.zTop) return inrunY(z); return z >= 0 ? Math.max(0, hillY(z)) + wall(x) : terrainY(z, x); },
    bounds: { min: V3(-500, -40, -400), max: V3(500, 400, 900) },
    /** ski-jump specifics for the event */
    skijump: { K, HS, yEdge: YE, hillY: (s) => Math.max(0, hillY(s)), terrainY, inrunY, zTop: P.zTop },
    show: {
      cheer(k = 1) { crowd.cheer(k); },
      setScreen(linesIn) { if (Array.isArray(linesIn)) { screenLines = linesIn.map(String); drawBoard(); } },
    },
    fixedUpdate() {},
    update(dt, camera) {
      try { animT += dt; crowd.update(dt); environment.update(dt, camera); } catch (e) { console.error('[skijump] update', e); }
    },
    dispose() {
      try { crowd.dispose(); } catch {}
      try { physics.removeBody(staticBody); } catch {}
      scene.remove(group);
      group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      for (const x of D) { try { x.dispose?.(); } catch {} }
      try { environment.dispose(); } catch {}
    },
  };
  console.log(`[skijump] venue: edge y=${YE.toFixed(1)} top y=${yTop.toFixed(1)} z=${zT.toFixed(1)} K=${K} HS=${HS} hill(K)=${hillY(K).toFixed(1)}`);
  return st;
}

// ================================================================== EVENT
export function createSkiJump(mode) {
  const B = baseEvent(mode);
  const ctx = mode.ctx;
  const SJ = mode.stadium?.skijump || { K: 100, HS: 120, yEdge: 6, hillY: () => 0, terrainY: () => 0 };
  const { K, HS } = SJ;
  const hillAt = (s) => SJ.hillY(Math.max(0, s));
  const groundAt = (s, lat) => (s >= 0 ? hillAt(s) : SJ.terrainY(s, lat));
  const fa = { s: 0, lat: 0 };
  const st = { rot: 0, vT: 0, vHint: false, land: null, flyT: 0, lastD: 0, judges: null, tv: null, upPrev: new THREE.Vector3(), upT: 0, upInit: false };
  const _q = new THREE.Quaternion(), _up = new THREE.Vector3();
  const distPts = (d) => Math.max(0, 60 + (d - K) * 1.8);
  // ---------------------------------------------------------------- cameras patched for the sloped venue
  const rig = ctx.cameraRig;
  const tv = { off: new THREE.Vector3(), look: new THREE.Vector3(), init: false, side: 1 };
  const tvCam = (cam, dt) => {
    try {
      const fc = mode._flightCam;
      const R = mode.R;
      if (!R) return false;
      dt = Math.min(0.1, dt || 0.016);
      const phase = fc?.state?.mode || 'flight';
      if (phase === 'flight') {
        // broadcast-style side camera running alongside the jumper, a bit behind and above, never inside the hill
        // (smooths the OFFSET to the flyer, so it never trails a 45 m/s jumper)
        const L = mode.L, p = R.pos;
        const ox = L.right.x * tv.side * 9 - L.dir.x * 6, oz = L.right.z * tv.side * 9 - L.dir.z * 6;
        if (!tv.init) { tv.off.copy(cam.position).sub(p); tv.look.copy(p); tv.init = true; }
        const k = 1 - Math.exp(-dt * 3);
        tv.off.x += (ox - tv.off.x) * k; tv.off.y += (2.6 - tv.off.y) * k; tv.off.z += (oz - tv.off.z) * k;
        cam.position.copy(p).add(tv.off);
        const f = mode.frameOf(cam.position, fa), gy = groundAt(f.s, f.lat) + 2.2;
        if (cam.position.y < gy) cam.position.y = gy;
        const lx = p.x + R.vel.x * 0.25, lz = p.z + R.vel.z * 0.25, ly = p.y + R.vel.y * 0.2 - 0.8;
        tv.look.x += (lx - tv.look.x) * Math.min(1, dt * 10); tv.look.y += (ly - tv.look.y) * Math.min(1, dt * 10); tv.look.z += (lz - tv.look.z) * Math.min(1, dt * 10);
        cam.lookAt(tv.look);
        if (Math.abs(cam.fov - 62) > 0.05) { cam.fov += (62 - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
        return true;
      }
      // impact / replay: StuntMode's own orbit, kept above the snow
      const ok = fc ? fc(cam, dt) : false;
      const f = mode.frameOf(cam.position, fa);
      const gy = groundAt(f.s, f.lat) + 1.8;
      if (cam.position.y < gy) { cam.position.y = gy; if (fc?.state?.look) cam.lookAt(fc.state.look); }
      return ok;
    } catch (e) { console.error('[skijump] tv cam', e); return false; }
  };
  const makeHillOrbit = (centerS, radius, height, speed) => {
    let a = 0;
    const c = mode.toWorld(centerS, 0, hillAt(centerS), new THREE.Vector3()), look = new THREE.Vector3();
    return (cam, dt) => {
      a += speed * Math.min(0.1, dt || 0.016);
      const x = c.x + Math.cos(a) * radius, z = c.z + Math.sin(a) * radius;
      const f = mode.frameOf({ x, z }, fa);
      cam.position.set(x, Math.max(c.y + height, groundAt(f.s, f.lat) + 12), z);
      look.set(c.x, c.y + 2, c.z); cam.lookAt(look);
      return true;
    };
  };
  let doneCam = null, introCam = null, specCam = null;
  const makeIntro = () => {
    const from = mode.toWorld(175, -70, hillAt(175) + 40, new THREE.Vector3());
    const fromLook = mode.toWorld(0, 0, SJ.yEdge + 10, new THREE.Vector3());
    const pos = new THREE.Vector3(), look = new THREE.Vector3(), to = new THREE.Vector3(), toLook = new THREE.Vector3();
    return (cam) => {
      const car = mode.localCar; if (!car) return false;
      const k = THREE.MathUtils.smoothstep(1 - Math.min(1, mode.countdown() / 3.4), 0, 1);
      to.copy(car.position).addScaledVector(mode.runDir, -8); to.y += 3.5;
      toLook.copy(car.position).addScaledVector(mode.runDir, 6); toLook.y -= 1;
      pos.lerpVectors(from, to, k); pos.y += Math.sin(k * Math.PI) * 30;
      look.lerpVectors(fromLook, toLook, THREE.MathUtils.smoothstep(Math.min(1, k * 1.6), 0, 1));
      cam.position.copy(pos); cam.lookAt(look);
      return true;
    };
  };
  // flags: StuntMode plants them at groundY (= the outrun); lift them onto the hill
  const fixMarkers = () => {
    for (const m of mode.markers || []) {
      const gp = m.grp; if (!gp || gp.userData.skiY) continue;
      const f = mode.frameOf(gp.position, fa);
      gp.position.y = groundAt(f.s, f.lat);
      gp.userData.skiY = true;
    }
  };
  const sign = mode.makeLabel(['SNOW WAY!', `K ${K} · HS ${HS}`], '#1f6bff', 18);
  B.place(sign.sprite, 30, -(SKI.HW + 26), hillAt(30) + 16);

  return {
    reset() { st.rot = 0; st.vT = 0; st.land = null; st.flyT = 0; st.lastD = 0; st.judges = null; st.upT = 0; st.upInit = false; tv.init = false; tv.side = mode.attempt % 2 ? 1 : -1; },
    onLaunch() { if (!mode.autoplay) mode.flashSmall('HOLD GAS = V-STYLE!'); },
    step(dt, R) {
      const rag = mode.ragdoll;
      if (!R.touchdown) {
        st.flyT += dt;
        st.lastD = Math.max(0, mode.frameOf(R.pos, fa).s);
        // tumbling costs style: NET somersault angle of the spine (pelvis->head) in the flight plane, unwrapped (flailing
        // jitter cancels out; the raw angular velocity is mostly joint-solver noise)
        try {
          const h = rag.head.translation(), pv = rag.pelvis.translation(), Ld = mode.L.dir;
          const sx = h.x - pv.x, sy = h.y - pv.y, sz = h.z - pv.z, sd = sx * Ld.x + sz * Ld.z;
          // (skip samples where the spine points sideways: its angle in the flight plane is meaningless there)
          if (Math.hypot(sd, sy) > 0.45 * Math.hypot(sx, sy, sz)) {
            const a = Math.atan2(sd, sy);
            if (!st.upInit) { st.pitch0 = a; st.pitch = a; st.upInit = true; }
            else { let da = a - st.pitchPrev; if (da > Math.PI) da -= 2 * Math.PI; else if (da < -Math.PI) da += 2 * Math.PI; st.pitch += da; }
            st.pitchPrev = a; st.rot = Math.abs(st.pitch - st.pitch0);
          }
        } catch {}
        // V-STYLE: hold GAS in the air (autoplay: most of the flight) -> steadier body + a little lift on the flight carrier
        const v = mode.autoplay ? st.flyT > 0.35 && st.flyT < 2.6 : heldAction(mode, 'throttle');
        if (v && st.flyT > 0.15) {
          st.vT += dt;
          if (!st.vHint && !mode.autoplay) { st.vHint = true; mode.flashSmall('V-STYLE!'); }
          for (const b of mode.ragdollBodies()) { try { const w = b.angvel(); b.setAngvel({ x: w.x * 0.93, y: w.y * 0.93, z: w.z * 0.93 }, true); } catch {} }
          const K2 = mode._carry; if (K2 && K2.on && K2.V) K2.V.y += 0.6 * dt;
        }
        return;
      }
      if (!st.land) {
        // judge the landing: posture, softness (speed into the slope), where
        const d = Math.max(0, mode.frameOf(R.touchdown, fa).s);
        let upY = 0, headUp = 0;
        try { const q = rag.torso.rotation(); _q.set(q.x, q.y, q.z, q.w); _up.set(0, 1, 0).applyQuaternion(_q); upY = _up.y; headUp = rag.head.translation().y - rag.pelvis.translation().y; } catch {}
        const sl = (hillAt(d + 0.5) - hillAt(d - 0.5)); // dy/ds of the hill
        const nl = Math.hypot(1, sl), vn = Math.abs((R.vel.y - sl * (R.vel.x * mode.L.dir.x + R.vel.z * mode.L.dir.z)) / nl);
        st.land = { d, upY, headUp, vn };
        const msg = d >= HS ? 'OVER THE HILL SIZE!' : d >= K ? 'PAST THE K-POINT!' : null;
        if (msg) { mode.flashSmall(msg); mode.cheer(); try { mode.stadium.show?.cheer?.(1); } catch {} }
        console.log(`[stunt] skijump: landed d=${d.toFixed(1)} upY=${upY.toFixed(2)} headUp=${headUp.toFixed(2)} vn=${vn.toFixed(1)} rot=${st.rot.toFixed(2)} vstyle=${st.vT.toFixed(2)}s`);
      }
    },
    done(R) { return !!R.touchdown && R.t - R.touchdownT > 2.8; },
    result(R) {
      const L = st.land || { d: Math.max(0, mode.frameOf(R.pos, fa).s), upY: 0, headUp: 0, vn: 20 };
      const d = Math.round(L.d * 2) / 2;
      // style deductions (each judge then adds a little personal taste)
      let ded = Math.min(6, Math.max(0, st.rot - 0.7) * 1.4);
      let note = '';
      if (L.upY < -0.2 || L.headUp < -0.35) { ded += 5; note = 'Landed on his head. Classic.'; }
      else if (L.upY < 0.45) { ded += 2.5; note = 'A sideways landing. Bold choice.'; }
      else if (L.headUp > 0.35) { ded -= 0.5; note = 'Landed upright! Telemark-ish!'; }
      if (L.vn > 20) { ded += 4; note = note || 'That landing registered on the Richter scale.'; }
      else if (L.vn > 14) ded += 2;
      else if (L.vn < 9) ded -= 0.5;
      if (d > HS) ded += 2;
      if (d < K - 45) ded += 1.5;
      // FIX-STUNTFLOW's mid-air hops (mode._nudgeCount, absent on older StuntModes) buy distance; the judges hate them
      const hops = Number(mode._nudgeCount) || 0;
      if (hops > 0) { ded += hops * 1.5; note = note || 'Air-hopping on a ski jump? The judges frown.'; }
      const judges = [];
      for (let i = 0; i < 5; i++) judges.push(clamp(Math.round((19.5 - ded + (Math.random() - 0.5) * 1.6) * 2) / 2, 0, 20));
      const sorted = judges.slice().sort((a, b) => a - b);
      const style = sorted[1] + sorted[2] + sorted[3];
      const total = Math.round((distPts(d) + style) * 10) / 10;
      st.judges = judges;
      const great = d >= K || total >= 120;
      const quip = d >= HS ? 'Over the hill size! Somebody call the hill doctor.' : d >= K ? 'Past the K-point! Hero of the valley.' : d < K - 40 ? 'Knuckle landing. The crowd is polite.' : '';
      return {
        score: total,
        text: `${d.toFixed(1)} M · ${total.toFixed(1)} PTS`,
        sub: `JUDGES ${judges.map((j) => j.toFixed(1)).join(' ')}  ${quip || note}`.trim(),
        landing: landingOf(R), great,
      };
    },
    aiAttempt(rng, skill, idx, info) {
      const d = clamp(K - 22 + skill * 36 + rng.gauss() * 9 + (info && info.nudge ? skill * 6 : 0), 45, HS + 12);
      const style = clamp(36 + skill * 16 + rng.gauss() * 4, 18, 58.5);
      return { score: Math.round((distPts(Math.round(d * 2) / 2) + style) * 10) / 10, s: d, lat: rng.gauss() * 3 };
    },
    aimTarget() { const s = K + (Math.random() - 0.5) * 34; return { s, y: hillAt(s) + 1.2 }; },
    label() { return `K ${K} · HS ${HS}`; },
    liveLabel(R) {
      if (st.land) return `LANDED ${st.land.d.toFixed(1)} M`;
      return `${st.lastD.toFixed(1)} M${st.vT > 0 && st.flyT - st.vT < 0.5 ? ' · V-STYLE' : ''}`;
    },
    update(dt) {
      venueCam(mode);
      fixMarkers();
      if (mode._venueCamFn && rig.override === mode._venueCamFn) return;
      // countdown fly-in: from the outrun up to the start tower
      if (!mode.started && mode._introActive && mode._introCam && rig.override === mode._introCam) { introCam = introCam || makeIntro(); rig.setOverride(introCam); }
      // flight: TV side camera (+ ground clamp for the impact orbit)
      if (mode.phase === 'flight' && mode._flightCam && rig.override === mode._flightCam) rig.setOverride(tvCam);
      // waiting / spectating: orbit over the K-point, above the snow (StuntMode's assumes flat ground)
      const glance = mode._glance?.cam;
      if (mode.phase === 'done' && rig.override && rig.override !== glance && rig.override !== doneCam) { doneCam = makeHillOrbit(K, 75, 34, 0.07); rig.setOverride(doneCam); }
      if (!mode.localCar && mode.spectating && rig.override && rig.override !== glance && rig.override !== specCam && rig.override !== doneCam) { specCam = makeHillOrbit(70, 110, 45, 0.05); rig.setOverride(specCam); }
    },
    dispose() {
      sign.dispose();
      if ([tvCam, doneCam, introCam, specCam].includes(rig.override)) rig.setOverride(null);
      B.disposeBase();
    },
  };
}
