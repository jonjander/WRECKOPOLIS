// MOUNT MAYHEM (hill climb driving challenge; owned by MODES / FIX-DRIVESTUNTS). First an obstacle course — hay-bale
// chicanes, three whoops (small jumps), a see-saw that tips under the car, a MUD BATH, a narrow plank bridge over the
// gator pond — then THE HILL: 200 m of road getting gently steeper at first, then sharply steeper near the end
// (3° -> ~65°) up to a summit ~98 m high. Score = 10 points per metre of height reached up the hill; reaching the
// summit = height + 400 + a time bonus. Flipping over, rolling back down or stalling on the hill ends the attempt
// (the height you reached counts). Drivable with the current handling + default FULL CCD (soft CCD can't climb > 25°,
// see FIX-DERBY.md).
//
// Course frame = world: start at z=0 driving +Z, lane x in [-6, 6]. World +X is the driver's LEFT (car convention).
import * as THREE from 'three';
import { makeRng } from '../../../core/rng.js';
import { args } from '../../../core/env.js';
import { col } from '../../../world/geom.js';
import { MeshBuilder } from '../../../world/geom.js';
import { PropSystem } from '../../../world/props.js';
import { canvasTexture, drawSignText } from '../art.js';
import { createVenue, V3 } from './venue.js';

const W = 6;                    // lane half width
const CHICANES = [[50, 1], [80, -1], [110, 1], [140, -1]]; // z, side the hay wall comes from (+1 = left/+x)
const CHI_COVER = 6.4;          // m of the 12 m lane the hay wall blocks
const WHOOPS = [160, 172, 184], WH_L = 10, WH_H = 0.7;
const TT = { z: 231, half: 9, hw: 2.5, hy: 0.2, pivotY: 1.55 };   // see-saw plank
const FUNNEL0 = 200, FUNNEL1 = 216, NARROW = 2.75;
const MUD0 = 262, MUD1 = 292;
const BR = { z0: 298, z1: 308, z2: 346, z3: 356, y: 1.2, hw: 1.8 };  // bridge ramp up z0..z1, deck z1..z2, ramp down z2..z3
const POND0 = 296, POND1 = 358;
const ARG = (k, d, lo, hi) => { try { const v = parseFloat(args()[k]); return v >= lo && v <= hi ? v : d; } catch { return d; } };
const HZ = 388, CREST = 12, PLAT = 26;
const HL = ARG('hillLen', 200, 60, 400);     // (test flags --hillLen/--hillMax/--hillExp tune the profile)
const TH0 = 3;
// Steep finish: mild early grades, then a hard ramp near the summit. AWD may still summit on a perfect run; RWD/FWD struggle.
const TH1 = ARG('hillMax', 65, 5, 80);
const TH_EXP = ARG('hillExp', 2.6, 0.5, 4);
const Z_SUMMIT = HZ + HL + CREST, Z_TOP_END = Z_SUMMIT + PLAT;
const SECTIONS = [[0, 'START'], [42, 'CHICANES'], [150, 'WHOOPS'], [198, 'SEE-SAW'], [258, 'MUD BATH'], [294, 'NARROW BRIDGE'], [358, 'FINAL CLIMB AHEAD'], [HZ, 'THE HILL']];
const DLOG = (() => { try { return !!(args().driveLog || args().stats); } catch { return false; } })();
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const smooth = (t) => t * t * (3 - 2 * t);

// ---- hill profile (precomputed table, 0.5 m steps)
const STEP = 0.5;
const PROFILE = (() => {
  const n = Math.ceil((HL + CREST) / STEP) + 1, y = new Float32Array(n), th = new Float32Array(n);
  let h = 0;
  for (let i = 0; i < n; i++) {
    const d = i * STEP;
    const deg = d <= HL ? TH0 + (TH1 - TH0) * Math.pow(d / HL, TH_EXP) : TH1 * Math.max(0, 1 - (d - HL) / CREST);
    th[i] = deg; y[i] = h;
    h += Math.tan(deg * Math.PI / 180) * STEP;
  }
  return { y, th, n, H: y[n - 1] };
})();
const H_TOP = PROFILE.H;
export function hillY(z) {
  if (z <= HZ) return 0;
  const d = (z - HZ) / STEP;
  if (d >= PROFILE.n - 1) return H_TOP;
  const i = Math.floor(d), f = d - i;
  return PROFILE.y[i] + (PROFILE.y[i + 1] - PROFILE.y[i]) * f;
}
function slopeDeg(z) { if (z <= HZ || z >= Z_SUMMIT) return 0; return PROFILE.th[Math.min(PROFILE.n - 1, Math.floor((z - HZ) / STEP))]; }
function zOfHeight(h) {
  if (h <= 0) return HZ; if (h >= H_TOP) return Z_SUMMIT;
  let lo = HZ, hi = Z_SUMMIT;
  for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (hillY(m) < h) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
function whoopY(z) {
  for (const z0 of WHOOPS) if (z >= z0 && z <= z0 + WH_L) { const s = Math.sin(Math.PI * (z - z0) / WH_L); return WH_H * s * s; }
  return 0;
}
function bridgeY(z) {
  if (z <= BR.z0 || z >= BR.z3) return 0;
  if (z < BR.z1) return BR.y * smooth((z - BR.z0) / (BR.z1 - BR.z0));
  if (z <= BR.z2) return BR.y;
  return BR.y * smooth(1 - (z - BR.z2) / (BR.z3 - BR.z2));
}
/** Road surface height on the centre line (whoops, bridge, hill). */
function roadY(x, z) {
  if (z >= HZ) return hillY(z);
  if (z > BR.z0 && z < BR.z3 && Math.abs(x) <= BR.hw) return bridgeY(z);
  return whoopY(z);
}

export function createHillClimb(mode) {
  const ctx = mode.ctx;
  const seed = mode.def.seed || 1;
  let V = null, props = null, plank = null, plankBody = null, recordLine = null;
  const st = {
    maxZ: 0, maxH: 0, onHill: false, backT: 0, flipT: 0, stillT: 0, stuckT: 0, summitT: -1, section: -1, mudFx: 0,
    tt: { a: 0, w: 0, tipped: false, landed: false }, ap: { hold: 0 }, apErr: 0, enteredHill: false, lastH10: 0, inMud: false,
  };
  const TH_TT = Math.asin((TT.pivotY + TT.hy - 0.25) / TT.half);
  const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3();

  function buildProps() {
    try { props?.dispose(); } catch {}
    props = new PropSystem(ctx);
    // cones on the chicane wall tips + around the bridge entry, tyre stacks at the funnel, summit "fireworks"
    for (const [z, side] of CHICANES) {
      const tip = side > 0 ? W - CHI_COVER : -W + CHI_COVER;
      props.add('cone', tip - side * 0.7, 0, z - 1.6, 0); props.add('cone', tip - side * 0.7, 0, z + 1.6, 0);
      props.add('cone', tip - side * 1.6, 0, z - 4, 0);
    }
    for (const x of [-2.6, -1.9, 1.9, 2.6]) props.add('cone', x, 0, BR.z0 - 3, 0);
    for (const x of [-4.8, 4.8]) props.add('tires', x, 0, FUNNEL0 - 4, 0);
    for (let k = 0; k < 7; k++) props.add('boom', -4.2 + k * 1.4, H_TOP, Z_TOP_END - 1.6, 0);
    props.finalize(V.group);
  }

  function buildRecordLine() {
    const g = new THREE.BoxGeometry(W * 2 - 0.4, 0.1, 0.9);
    const m = new THREE.MeshStandardMaterial({ color: 0xff2d92, emissive: 0xff2d92, emissiveIntensity: 0.9, roughness: 0.4 });
    recordLine = { mesh: new THREE.Mesh(g, m), key: '' };
    recordLine.mesh.visible = false;
    V.group.add(recordLine.mesh);
  }

  const ch = {
    maxTime: 66,
    damageScale: 0.4,
    get venue() { return V; },
    start: { position: V3(0, 0.9, ARG('hillStart', 0, 0, 1) ? 364 : 2), quaternion: new THREE.Quaternion() },

    async build() {
      V = createVenue(ctx, { seed, theme: 'suburb' });
      const fl = V.fl, met = V.met, road = V.sets.get('road'), lines = V.sets.get('lines'), sp = V.sets.get('sponsors'), terrain = V.sets.get('terrain');
      const physRoad = new MeshBuilder();
      const Zs = -30;
      // ---- ground pieces (top y = 0): asphalt lane, mud, pond, grass around
      V.groundRect(-W, Zs, W, MUD0, 'asphalt', { mat: 'road', color: 0xd8d8dc, uvScale: 8 });
      V.groundRect(-W, MUD0, W, MUD1, 'grass', { visual: false });                  // MUD BATH: slippery
      V.groundRect(-W, MUD1, W, POND0, 'asphalt', { mat: 'road', color: 0xd8d8dc, uvScale: 8 });
      V.groundRect(-W, POND0, W, POND1, 'sand', { visual: false });                 // GATOR POND: slow + splashy
      V.groundRect(-W, POND1, W, HZ, 'asphalt', { mat: 'road', color: 0xd8d8dc, uvScale: 8 });
      // Side grass stops at the hill base — climb flanks own the mountain sides (avoids flat grass showing through hull gaps)
      V.groundRect(W, Zs - 400, 800, HZ, 'grass');
      V.groundRect(-800, Zs - 400, -W, HZ, 'grass');
      V.groundRect(-W, Zs - 400, W, Zs, 'grass');
      // Under the climb: collider only (no flat visual — that was the see-through grass when looking into flank gaps)
      V.groundRect(-W, HZ, W, Z_TOP_END + 500, 'grass', { visual: false });
      // Far past the summit plateau: flat grass again
      V.groundRect(W, Z_TOP_END, 800, Z_TOP_END + 500, 'grass');
      V.groundRect(-800, Z_TOP_END, -W, Z_TOP_END + 500, 'grass');
      // mud + pond visuals
      const mud = V.sets.get('mud'), water = V.sets.get('water');
      mud.quad(V3(W, 0.03, MUD0), V3(-W, 0.03, MUD0), V3(-W, 0.03, MUD1), V3(W, 0.03, MUD1), [0, MUD0 / 6, 2, MUD1 / 6], col(0xc08848), V3(0, 1, 0));
      water.quad(V3(W, 0.07, POND0), V3(-W, 0.07, POND0), V3(-W, 0.07, POND1), V3(W, 0.07, POND1), [W / 8, POND0 / 8, -W / 8, POND1 / 8], [1, 1, 1], V3(0, 1, 0));
      lines.quad(V3(W, 0.02, POND0 - 1.2), V3(-W, 0.02, POND0 - 1.2), V3(-W, 0.02, POND0), V3(W, 0.02, POND0), null, col(0xd8b878), V3(0, 1, 0));
      lines.quad(V3(W, 0.02, POND1), V3(-W, 0.02, POND1), V3(-W, 0.02, POND1 + 1.2), V3(W, 0.02, POND1 + 1.2), null, col(0xd8b878), V3(0, 1, 0));
      // ---- lane walls (sponsor boards) from the start to the hill base; the hill has its own walls.
      // Leave short gaps at arch z so the gantry posts seat in the barrier line instead of floating through a continuous wall.
      const ARCH_ZS = [10, MUD0 - 2, 372];
      const wallGap = 1.7;
      const wallSpans = [];
      {
        let z = Zs;
        const zEnd = HZ + 2;
        const cuts = ARCH_ZS.filter((az) => az > z && az < zEnd).sort((a, b) => a - b);
        for (const az of cuts) {
          if (az - wallGap / 2 > z + 0.5) wallSpans.push([z, az - wallGap / 2]);
          z = az + wallGap / 2;
        }
        if (zEnd > z + 0.5) wallSpans.push([z, zEnd]);
      }
      for (const sg of [-1, 1]) {
        const xw = sg * (W + 0.25);
        for (const [z0, z1] of wallSpans) {
          const q = sg < 0 ? [V3(sg * W, 0, z0), V3(sg * W, 0, z1), V3(sg * W, 1.1, z1), V3(sg * W, 1.1, z0)] : [V3(sg * W, 0, z1), V3(sg * W, 0, z0), V3(sg * W, 1.1, z0), V3(sg * W, 1.1, z1)];
          sp.quad(q[0], q[1], q[2], q[3], [0, 0, (z1 - z0) / 16, 1], [1, 1, 1]);
          fl.box(xw, 0.55, (z0 + z1) / 2, 0.5, 1.1, z1 - z0, 0, { color: col(0xf0ece4), faces: 4 | (sg < 0 ? 2 : 1) });
          V.box(xw, 0.75, (z0 + z1) / 2, 0.25, 0.75, (z1 - z0) / 2, { friction: 0.3 });
        }
      }
      V.box(0, 1, Zs - 0.5, W + 0.5, 1, 0.5); fl.box(0, 0.9, Zs - 0.5, W * 2 + 1, 1.8, 1, 0, { color: col(0x2a62d8) });
      // ---- chicanes: hay-bale walls alternating sides
      for (const [z, side] of CHICANES) {
        const x0 = side > 0 ? W - CHI_COVER : -W, x1 = side > 0 ? W : -W + CHI_COVER;
        V.box((x0 + x1) / 2, 0.6, z, (x1 - x0) / 2, 0.6, 0.7, { material: 'wood', friction: 0.5 });
        for (let r = 0; r < 2; r++) for (let x = x0 + 0.6; x < x1; x += 1.2) {
          const c = (Math.floor(x * 3) + r) % 2 ? 0xe8c050 : 0xd8b040;
          fl.box(x, 0.3 + r * 0.6, z, 1.15, 0.58, 1.35, 0, { color: col(c) });
          fl.box(x, 0.3 + r * 0.6, z, 1.17, 0.08, 1.37, 0, { color: col(0xa07828), faces: 1 | 2 | 16 | 32 });
        }
        // red/white marker board on the wall tip
        const tip = side > 0 ? x0 : x1;
        V.sets.get('hazard').box(tip, 1.6, z, 0.3, 1.2, 0.3, 0, { color: [1, 1, 1], uvScale: 0.6 });
      }
      // painted arrows on the road between chicanes (where to go)
      for (const [z, side] of CHICANES) {
        const gx = side > 0 ? -(W - (W * 2 - CHI_COVER) / 2) : (W - (W * 2 - CHI_COVER) / 2);
        lines.quad(V3(gx + 0.25, 0.025, z - 9), V3(gx - 0.25, 0.025, z - 9), V3(gx - 0.25, 0.025, z - 5), V3(gx + 0.25, 0.025, z - 5), null, col(0xffd21a), V3(0, 1, 0));
        lines.quad(V3(gx + 0.9, 0.025, z - 5), V3(gx - 0.9, 0.025, z - 5), V3(gx, 0.025, z - 3.2), V3(gx, 0.025, z - 3.2), null, col(0xffd21a), V3(0, 1, 0));
      }
      // ---- whoops (trimesh humps across the lane)
      for (const z0 of WHOOPS) {
        const n = 10;
        for (let k = 0; k < n; k++) {
          const za = z0 + k * WH_L / n, zb = za + WH_L / n, ya = whoopY(za), yb = whoopY(zb);
          const c = col(k < n / 2 ? 0xe8e8ec : 0xd8d8dc);
          road.quad(V3(W, ya + 0.01, za), V3(-W, ya + 0.01, za), V3(-W, yb + 0.01, zb), V3(W, yb + 0.01, zb), [0, za / 8, 1.5, zb / 8], c);
          const b = physRoad.pos.length / 3;
          physRoad.pos.push(W, ya, za, -W, ya, za, -W, yb, zb, W, yb, zb); physRoad.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
          for (const sg of [-1, 1]) { const x = sg * W; V.sets.get('hazard').quad(sg < 0 ? V3(x, 0, za) : V3(x, 0, zb), sg < 0 ? V3(x, 0, zb) : V3(x, 0, za), sg < 0 ? V3(x, yb, zb) : V3(x, ya, za), sg < 0 ? V3(x, ya, za) : V3(x, yb, zb), [0, 0, 1, 0.5], [1, 1, 1]); }
        }
        lines.quad(V3(W, WH_H + 0.03, z0 + WH_L / 2 - 0.3), V3(-W, WH_H + 0.03, z0 + WH_L / 2 - 0.3), V3(-W, WH_H + 0.03, z0 + WH_L / 2 + 0.3), V3(W, WH_H + 0.03, z0 + WH_L / 2 + 0.3), null, col(0xff2d3c), V3(0, 1, 0));
      }
      // ---- see-saw: funnel walls, entry wedge, kinematic plank
      for (const sg of [-1, 1]) {
        const ax = sg * W, bx = sg * NARROW, len = Math.hypot(ax - bx, FUNNEL1 - FUNNEL0), yaw = Math.atan2(bx - ax, FUNNEL1 - FUNNEL0);
        const cx = (ax + bx) / 2 + sg * 0.25, cz = (FUNNEL0 + FUNNEL1) / 2;
        V.box(cx, 0.6, cz, 0.25, 0.6, len / 2, { yaw, friction: 0.3 });
        V.sets.get('hazard').box(cx, 0.55, cz, 0.5, 1.1, len, yaw, { color: [1, 1, 1], uvScale: 1 });
        // straight walls along the first half of the plank (no driving around it), low enough to fall over later
        const z0 = FUNNEL1, z1 = TT.z + 1;
        V.box(sg * (NARROW + 0.25), 0.45, (z0 + z1) / 2, 0.25, 0.45, (z1 - z0) / 2, { friction: 0.3 });
        V.sets.get('hazard').box(sg * (NARROW + 0.25), 0.45, (z0 + z1) / 2, 0.5, 0.9, z1 - z0, 0, { color: [1, 1, 1], uvScale: 1 });
      }
      {
        const za = TT.z - TT.half - 3, zb = TT.z - TT.half + 0.2, yb = 0.27, wood = V.sets.get('wood');
        wood.quad(V3(TT.hw, 0.01, za), V3(-TT.hw, 0.01, za), V3(-TT.hw, yb, zb), V3(TT.hw, yb, zb), [0, 0, 2, 1], col(0xf0d8b0));
        const b = physRoad.pos.length / 3;
        physRoad.pos.push(TT.hw, 0, za, -TT.hw, 0, za, -TT.hw, yb, zb, TT.hw, yb, zb); physRoad.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
        // pivot block (A-frame) under the middle
        fl.box(0, TT.pivotY / 2, TT.z, TT.hw * 2 - 0.6, TT.pivotY, 1.2, 0, { color: col(0xff2d3c) });
        met.box(0, TT.pivotY - 0.1, TT.z, TT.hw * 2 + 0.4, 0.3, 0.3, 0, { color: col(0xb8bec6) });
      }
      plankBody = V.body(true);
      const pc = V.box(0, 0, 0, TT.hw, TT.hy, TT.half, { body: plankBody, material: 'wood', surface: 'asphalt', friction: 1.0 });
      void pc;
      {
        const b = new MeshBuilder();
        b.box(0, 0, 0, TT.hw * 2, TT.hy * 2, TT.half * 2, 0, { color: col(0xd8a868) });
        for (let k = -4; k <= 4; k++) b.box(0, TT.hy + 0.005, k * 2, TT.hw * 2, 0.02, 0.12, 0, { color: col(0x9a6a38), faces: 4 });
        b.box(TT.hw - 0.15, TT.hy + 0.01, 0, 0.3, 0.03, TT.half * 2, 0, { color: col(0xffd21a), faces: 4 });
        b.box(-TT.hw + 0.15, TT.hy + 0.01, 0, 0.3, 0.03, TT.half * 2, 0, { color: col(0xffd21a), faces: 4 });
        plank = new THREE.Mesh(b.build(), V.materials.wood);
        plank.castShadow = true; plank.receiveShadow = true; plank.name = 'seesaw';
        V.group.add(plank);
      }
      // ---- mud bath edges (hay) and sign
      // ---- bridge (trimesh deck + ramps), wood visuals, pond posts
      {
        const wood = V.sets.get('wood');
        const zs = [];
        for (let z = BR.z0; z <= BR.z3; z += 1) zs.push(z);
        for (let k = 0; k < zs.length - 1; k++) {
          const za = zs[k], zb = zs[k + 1], ya = bridgeY(za) + 0.02, yb = bridgeY(zb) + 0.02;
          wood.quad(V3(BR.hw, ya, za), V3(-BR.hw, ya, za), V3(-BR.hw, yb, zb), V3(BR.hw, yb, zb), [0, za / 2, BR.hw, zb / 2], col(0xf0d0a0));
          const b = physRoad.pos.length / 3;
          physRoad.pos.push(BR.hw, ya - 0.02, za, -BR.hw, ya - 0.02, za, -BR.hw, yb - 0.02, zb, BR.hw, yb - 0.02, zb); physRoad.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
          for (const sg of [-1, 1]) {
            const x = sg * BR.hw;
            const q = sg < 0 ? [V3(x, -0.1, za), V3(x, -0.1, zb), V3(x, yb, zb), V3(x, ya, za)] : [V3(x, -0.1, zb), V3(x, -0.1, za), V3(x, ya, za), V3(x, yb, zb)];
            wood.quad(q[0], q[1], q[2], q[3], [za / 2, 0, zb / 2, 0.6], col(0xa87848));
            lines.quad(V3(x - sg * 0.12, ya + 0.012, za), V3(x - sg * 0.12, yb + 0.012, zb), V3(x - sg * 0.32, yb + 0.012, zb), V3(x - sg * 0.32, ya + 0.012, za), null, col(0xffd21a));
          }
        }
        for (let z = BR.z1; z <= BR.z2; z += 5) for (const sg of [-1, 1]) met.box(sg * (BR.hw - 0.3), BR.y / 2, z, 0.3, BR.y, 0.3, 0, { color: col(0x8a5a30) });
        for (let z = POND0 + 4; z < POND1 - 2; z += 9) for (const sg of [-1, 1]) { fl.cylinder(sg * (W - 1.2), 0, z, 0.25, 0.25, 1.4, 6, col(0x8a5a30)); V.fl.sphere(sg * (W - 1.2), 1.5, z, 0.32, col(0xff3b30), 6, 4); }
        // the gators (cartoon heads peeking out of the pond, eyeing the bridge)
        for (const [gxp, gzp] of [[3.9, 312], [-4.1, 327], [3.6, 341], [-3.5, 351]]) {
          // local +z (snout) points at the bridge (world -sign(x)), local x runs along world z
          const s = Math.sign(gxp), yaw = -s * Math.PI / 2;
          const box = (lx, y, lz, sx, sy, sz, c) => fl.box(gxp - s * lz, y, gzp + lx, sx, sy, sz, yaw, { color: col(c) });
          box(0, 0.08, 0.2, 0.9, 0.22, 1.6, 0x3aa83a);      // head
          box(0, 0.12, 1.15, 0.6, 0.16, 0.6, 0x48b848);     // snout
          for (const ex of [-0.28, 0.28]) { box(ex, 0.3, -0.2, 0.26, 0.26, 0.26, 0xffffff); box(ex, 0.34, -0.06, 0.12, 0.14, 0.04, 0x16163a); }
          for (const tx of [-0.22, -0.07, 0.07, 0.22]) box(tx, 0.06, 1.42, 0.06, 0.1, 0.06, 0xffffff); // teeth
        }
      }
      // ---- the hill: road + walls (trimesh), sealed flanks (visual), height lines + boards
      const hz = V.sets.get('hazard');
      const zsH = [];
      for (let z = HZ; z < Z_TOP_END; ) {
        zsH.push(z);
        const steep = slopeDeg(z);
        // denser rings on the steep finish so flank quads stay near-planar (no convex-hull gaps)
        z += steep > 45 ? 0.35 : steep > 28 ? 0.7 : (z > Z_SUMMIT - 14 && z < Z_SUMMIT + 2) ? 0.8 : 1.5;
      }
      zsH.push(Z_TOP_END);
      const WALL = 1.25, FL = Math.tan(38 * Math.PI / 180);
      const FLANK_COLS = 6; // radial subdivisions wall-top -> ground (keeps quads near-planar)
      const physWall = new MeshBuilder();
      // t=0 at outer wall top, t=1 at ground outboard — berm sealed to the wall lip
      const flankPoint = (sg, z, yRoad, t) => {
        const xo = sg * (W + 0.55);
        const yTop = yRoad + WALL;
        const outer = xo + sg * yTop / FL;
        const x = xo * (1 - t) + outer * t;
        // slight outward bias on Y so adjacent rings overlap and hide convex-hull seam gaps
        const y = yTop * (1 - t) + 0.04 * (1 - t);
        return V3(x, y, z);
      };
      const flankColor = (yMid) => {
        const band = Math.floor(yMid / 9);
        if (yMid > H_TOP - 20) return col(band % 2 ? 0xffffff : 0xe4eefa);
        if (yMid > H_TOP - 34) return col(0xb8c4a8);
        return col(band % 2 ? 0x7ed458 : 0x64be44);
      };
      for (let k = 0; k < zsH.length - 1; k++) {
        const za = zsH[k], zb = zsH[k + 1], ya = hillY(za), yb = hillY(zb);
        const steep = slopeDeg((za + zb) / 2);
        const rc = col(steep > 35 ? 0xc8c4bc : 0xd8d8dc);
        road.quad(V3(W, ya + 0.015, za), V3(-W, ya + 0.015, za), V3(-W, yb + 0.015, zb), V3(W, yb + 0.015, zb), [0, za / 8, 1.5, zb / 8], rc);
        // underside seal — hides the hollow when looking into any residual flank gap
        terrain.quad(V3(-W, ya - 0.12, za), V3(W, ya - 0.12, za), V3(W, yb - 0.12, zb), V3(-W, yb - 0.12, zb), [0, za / 6, 1.5, zb / 6], col(0x2f4a22));
        const b = physRoad.pos.length / 3;
        physRoad.pos.push(W, ya, za, -W, ya, za, -W, yb, zb, W, yb, zb); physRoad.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
        for (const sg of [-1, 1]) {
          const x = sg * W, xo = sg * (W + 0.55);
          // inner wall face (hazard stripes on the steep part, sponsor boards lower down)
          const tgt = steep > 18 ? hz : sp;
          const q = sg < 0 ? [V3(x, ya, za), V3(x, yb, zb), V3(x, yb + WALL, zb), V3(x, ya + WALL, za)] : [V3(x, yb, zb), V3(x, ya, za), V3(x, ya + WALL, za), V3(x, yb + WALL, zb)];
          tgt.quad(q[0], q[1], q[2], q[3], tgt === hz ? [za / 1.5, 0, zb / 1.5, 1] : [za / 16, 0, zb / 16, 1], [1, 1, 1]);
          // outer wall face — closes the hollow between barrier and berm (the see-through hull gaps)
          const qo = sg < 0
            ? [V3(xo, ya, za), V3(xo, ya + WALL, za), V3(xo, yb + WALL, zb), V3(xo, yb, zb)]
            : [V3(xo, yb, zb), V3(xo, yb + WALL, zb), V3(xo, ya + WALL, za), V3(xo, ya, za)];
          fl.quad(qo[0], qo[1], qo[2], qo[3], null, col(0xd8d4cc));
          // wall top
          fl.quad(sg < 0 ? V3(x, ya + WALL, za) : V3(xo, ya + WALL, za), sg < 0 ? V3(x, yb + WALL, zb) : V3(xo, yb + WALL, zb), sg < 0 ? V3(xo, yb + WALL, zb) : V3(x, yb + WALL, zb), sg < 0 ? V3(xo, ya + WALL, za) : V3(x, ya + WALL, za), null, col(0xf4f0e8));
          // deck under the wall from road edge to outer face (no cliff into the hollow mountain)
          if (sg < 0) terrain.quad(V3(x, ya, za), V3(x, yb, zb), V3(xo, yb, zb), V3(xo, ya, za), [za / 6, 0, zb / 6, 0.4], flankColor((ya + yb) / 2));
          else terrain.quad(V3(x, yb, zb), V3(x, ya, za), V3(xo, ya, za), V3(xo, yb, zb), [zb / 6, 0, za / 6, 0.4], flankColor((ya + yb) / 2));
          // physics wall face
          const pb = physWall.pos.length / 3;
          physWall.pos.push(x, ya - 0.3, za, x, yb - 0.3, zb, x, yb + WALL, zb, x, ya + WALL, za); physWall.idx.push(pb, pb + 1, pb + 2, pb, pb + 2, pb + 3);
          // multi-column berm from wall top down to ground (quadFan avoids convex-hull seam holes)
          const fc = flankColor((ya + yb) / 2);
          for (let c = 0; c < FLANK_COLS; c++) {
            const t0 = c / FLANK_COLS, t1 = (c + 1) / FLANK_COLS;
            const a0 = flankPoint(sg, za, ya, t0), a1 = flankPoint(sg, za, ya, t1);
            const b0 = flankPoint(sg, zb, yb, t0), b1 = flankPoint(sg, zb, yb, t1);
            const uv = [za / 6, t0 * ((ya + WALL) / 3 + 1), zb / 6, t1 * ((yb + WALL) / 3 + 1)];
            if (sg < 0) terrain.quadFan(a0, b0, b1, a1, uv, fc);
            else terrain.quadFan(b0, a0, a1, b1, uv, fc);
          }
        }
      }
      // grassy skirts beside the mountain (fill where side groundRect stops at HZ)
      {
        const z0 = HZ, z1 = Z_TOP_END;
        const outer = (W + 0.55) + (H_TOP + WALL) / FL + 8;
        for (const sg of [-1, 1]) {
          const rows = 14;
          for (let i = 0; i < rows; i++) {
            const u0 = i / rows, u1 = (i + 1) / rows;
            const za = z0 + (z1 - z0) * u0, zb = z0 + (z1 - z0) * u1;
            const ya = hillY(za), yb = hillY(zb);
            const xa0 = flankPoint(sg, za, ya, 1).x, xa1 = flankPoint(sg, zb, yb, 1).x;
            const xFar = sg * Math.max(Math.abs(xa0), Math.abs(xa1), outer);
            const fc = flankColor((ya + yb) / 2);
            if (sg < 0) terrain.quad(V3(xa0, 0, za), V3(xa1, 0, zb), V3(xFar, 0, zb), V3(xFar, 0, za), [za / 6, 0, zb / 6, 2], fc);
            else terrain.quad(V3(xa1, 0, zb), V3(xa0, 0, za), V3(xFar, 0, za), V3(xFar, 0, zb), [zb / 6, 0, za / 6, 2], fc);
          }
        }
      }
      // summit back face + end wall
      {
        const z = Z_TOP_END, y = H_TOP, back = (y + WALL) / FL;
        const xo = W + 0.55, wa = xo + (y + WALL) / FL;
        terrain.quad(V3(-wa, 0, z + back), V3(wa, 0, z + back), V3(xo, y + WALL, z + 0.6), V3(-xo, y + WALL, z + 0.6), [0, 0, 8, 6], col(0x6cc04a));
        V.box(0, y + 1.5, z + 0.4, W + 0.8, 1.5 + 0.3, 0.5);
        fl.box(0, y + 1.3, z + 0.4, W * 2 + 1.6, 2.6, 1, 0, { color: col(0xff3b30) });
        for (let x = -W + 0.8; x <= W - 0.8; x += 1.6) V.tyres(x, z - 0.4, 4, y, (Math.round(x) & 1) ? 0x2a62d8 : 0xffd21a);
      }
      V.trimesh(physRoad, { surface: 'asphalt', friction: 1.0 });
      V.trimesh(physWall, { surface: 'asphalt', friction: 0.3 });
      // height lines across the road every 10 m + boards on the walls
      const hTex = canvasTexture(512, 512, (g, w, h) => {
        for (let i = 0; i < 8; i++) {
          const cx = (i % 2) * 256, cy = Math.floor(i / 2) * 128;
          g.fillStyle = i % 2 ? '#ff2d92' : '#19a3ff'; g.fillRect(cx + 4, cy + 4, 248, 120);
          drawSignText(g, `${(i + 1) * 10} M`, cx + 128, cy + 66, 78, { fill: '#ffffff', stroke: '#16163a', shadow: '#16163a' });
        }
      });
      V.materials.heights = new THREE.MeshStandardMaterial({ map: hTex, emissive: 0xffffff, emissiveMap: hTex, emissiveIntensity: 0.28, roughness: 0.6, side: THREE.DoubleSide });
      V.materials.heights.userData.ownTex = hTex;
      const hb = V.sets.get('heights');
      for (let hm = 10; hm < H_TOP - 1; hm += 10) {
        const z = zOfHeight(hm), y0 = hillY(z - 0.35), y1 = hillY(z + 0.35);
        lines.quad(V3(W, y0 + 0.03, z - 0.35), V3(-W, y0 + 0.03, z - 0.35), V3(-W, y1 + 0.03, z + 0.35), V3(W, y1 + 0.03, z + 0.35), null, col(hm % 50 ? 0xffffff : 0xffd21a));
        const i = Math.min(7, hm / 10 - 1), u0 = (i % 2) / 2, u1 = u0 + 0.5, v1 = 1 - Math.floor(i / 2) / 4, v0 = v1 - 0.25;
        for (const sg of [-1, 1]) {
          const x = sg * (W + 0.28);
          const yRoad = hillY(z);
          const yBoard = yRoad + WALL + 0.15;
          hb.quad(V3(x + 1.4, yBoard, z), V3(x - 1.4, yBoard, z), V3(x - 1.4, yBoard + 1.4, z), V3(x + 1.4, yBoard + 1.4, z), [u0, v0, u1, v1], [1, 1, 1], V3(0, 0, -1));
          // pole seated in the barrier: from just above the road through the wall into the board
          const poleBot = yRoad + 0.05, poleTop = yBoard + 0.25, poleH = poleTop - poleBot;
          met.box(x, (poleBot + poleTop) / 2, z + 0.05, 0.16, poleH, 0.16, 0, { color: col(0xf0f0f0) });
        }
      }
      // ---- arches, start box, summit flags, spectators, scenery
      // Posts sit on the barrier centreline (W+0.25) with seat plinths so they don't float beside the walls
      const ARCH_W = W + 0.25;
      V.arch(10, ARCH_W, 'MOUNT MAYHEM', { bg: '#19a3ff', fg: '#ffd21a', sub: 'OBSTACLE COURSE  ·  THEN THE HILL', seatH: 1.1 });
      V.arch(MUD0 - 2, ARCH_W, 'MUD BATH', { bg: '#8a5a30', fg: '#ffffff', sub: 'KEEP IT STRAIGHT', seatH: 1.1 });
      V.arch(372, ARCH_W, 'FINAL CLIMB', { bg: '#ff2d3c', fg: '#ffd21a', sub: `${Math.round(H_TOP)} M TO THE TOP  ·  GO FLAT OUT`, seatH: 1.1 });
      V.arch(Z_SUMMIT + 3, ARCH_W, 'SUMMIT!', { y: H_TOP, bg: '#16163a', fg: '#ffd21a', sub: 'KING OF THE HILL', seatH: 1.1 });
      const chk = V.sets.get('checker');
      chk.quad(V3(W, H_TOP + 0.03, Z_SUMMIT - 1), V3(-W, H_TOP + 0.03, Z_SUMMIT - 1), V3(-W, H_TOP + 0.03, Z_SUMMIT + 1), V3(W, H_TOP + 0.03, Z_SUMMIT + 1), [0, 0, 4, 1], [1, 1, 1], V3(0, 1, 0));
      lines.quad(V3(1.6, 0.025, -1), V3(1.6, 0.025, 6), V3(1.3, 0.025, 6), V3(1.3, 0.025, -1), null, col(0xffd21a), V3(0, 1, 0));
      lines.quad(V3(-1.3, 0.025, -1), V3(-1.3, 0.025, 6), V3(-1.6, 0.025, 6), V3(-1.6, 0.025, -1), null, col(0xffd21a), V3(0, 1, 0));
      const drng = makeRng(seed * 13 + 3);
      for (const [z0, z1] of [[-12, 40], [60, 150], [196, 256], [300, 360]]) { V.grandstand(W + 6, z0, z1, 1, drng); V.grandstand(-W - 6, z0, z1, -1, drng); }
      V.flagRow(W + 2.4, 20, HZ - 4, 16, drng); V.flagRow(-W - 2.4, 20, HZ - 4, 16, drng);
      // Hill flags sit in the barrier line (not on the berm at wall-top height — that left poles hanging in the air)
      V.flagRow(W + 0.35, HZ + 6, Z_TOP_END - 4, 12, drng, (z) => hillY(z)); V.flagRow(-W - 0.35, HZ + 6, Z_TOP_END - 4, 12, drng, (z) => hillY(z));
      for (let k = 0; k < 4; k++) { const sg = k % 2 ? 1 : -1; V.billboard(sg * (W + 30), 60 + k * 90, sg < 0 ? Math.PI / 2 : -Math.PI / 2, k + 1, 16, 5); }
      V.billboard(-34, HZ + 20, Math.PI / 2, 6, 18, 6); V.billboard(34, HZ + 20, -Math.PI / 2, 2, 18, 6);
      const hillHalf = (z) => (z >= HZ - 4 ? W + 0.55 + (hillY(z) + WALL) / FL + 4 : 0);
      V.trees(drng, 320, (tx, tz) => (Math.abs(tx) < W + 26 && tz > Zs - 20 && tz < HZ) || (tz >= HZ - 6 && tz < Z_TOP_END + (H_TOP + WALL) / FL + 6 && Math.abs(tx) < hillHalf(Math.min(tz, Z_TOP_END)) + 2), { x0: -330, x1: 330, z0: -220, z1: Z_TOP_END + 320 });
      buildRecordLine();
      V.finish({ shadowless: ['heights'] });
      buildProps();
      ch._placePlank();
      console.log(`[drive] MOUNT MAYHEM: hill ${HL + CREST} m long, ${H_TOP.toFixed(1)} m high, max slope ${TH1} deg (exp ${TH_EXP})`);
    },

    _placePlank() {
      if (!plankBody) return;
      _e.set(st.tt.a, 0, 0); _q.setFromEuler(_e);
      _p.set(0, TT.pivotY, TT.z);
      plankBody.setNextKinematicTranslation({ x: _p.x, y: _p.y, z: _p.z });
      plankBody.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
      if (plank) { plank.position.copy(_p); plank.quaternion.copy(_q); }
    },

    resetAttempt(idx) {
      Object.assign(st, { maxZ: 0, maxH: 0, onHill: false, backT: 0, flipT: 0, stillT: 0, stuckT: 0, summitT: -1, section: -1, mudFx: 0, enteredHill: false, lastH10: 0, inMud: false });
      st.tt.a = -TH_TT; st.tt.w = 0; st.tt.tipped = false; st.tt.landed = false;
      if (plankBody) { try { _e.set(st.tt.a, 0, 0); _q.setFromEuler(_e); plankBody.setTranslation({ x: 0, y: TT.pivotY, z: TT.z }, true); plankBody.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true); } catch {} }
      ch._placePlank();
      if (idx > 0) { const t0 = performance.now(); buildProps(); if (args().stats) console.log(`[drive] props rebuilt in ${(performance.now() - t0).toFixed(1)} ms`); }
      st.apErr = (Math.random() - 0.5) * 0.8; // autopilot: a little line error per attempt
      st.ap.hillThrottle = 0.88 + Math.random() * 0.12;
    },

    onStart() {},

    autopilot(car, dt) {
      void dt;
      const c = car.controls, p = car.position, v = Math.max(0, car.speed || 0);
      // racing line through the chicane gaps, centre elsewhere
      const lineX = (z) => {
        const gap = W - (W * 2 - CHI_COVER) / 2;
        let x = 0;
        for (const [cz, side] of CHICANES) { const d = (z - cz) / 13; x += -side * gap * Math.exp(-d * d * 1.2); }
        return x + st.apErr * 0.4;
      };
      // speed plan (m/s) per section
      const z = p.z;
      let vT = 30;
      if (z < 150) vT = 13; else if (z < 196) vT = 17; else if (z < TT.z + TT.half + 4) vT = 7.5; else if (z < MUD1) vT = 14; else if (z < BR.z3 + 2) vT = 11; else vT = 40;
      const L = 3.5 + v * 0.35, zl = z + L, xl = lineX(zl);
      const f = car.forward, fl = Math.hypot(f.x, f.z) || 1, fx = f.x / fl, fz = f.z / fl;
      const dx = xl - p.x, dz = zl - p.z;
      const alpha = Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz);
      c.steer = Math.max(-1, Math.min(1, alpha * 2.4));
      const e = vT - v;
      c.throttle = e > 0 ? Math.min(1, 0.4 + e * 0.3) : 0.1;
      if (z >= BR.z3 + 2) c.throttle = st.ap.hillThrottle || 1;
      c.brake = e < -2.5 ? Math.min(1, -e * 0.15) : 0;
      if (c.brake > 0) c.throttle = 0;
      c.handbrake = false;
    },

    step(dt, car) {
      const b = car.body; if (!b) return null;
      const t = b.translation(), lv = b.linvel(), q = b.rotation();
      const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
      const sp = Math.hypot(lv.x, lv.y, lv.z);
      st.flipT = upY < 0.25 ? st.flipT + dt : Math.max(0, st.flipT - dt);
      if (st.flipT > (st.onHill ? 0.7 : 1.3)) return 'flip';
      if (t.z > st.maxZ) st.maxZ = t.z;
      // section callouts
      let sec = 0; for (let i = 0; i < SECTIONS.length; i++) if (t.z >= SECTIONS[i][0]) sec = i;
      if (sec > st.section) { st.section = sec; if (sec > 0 && sec < SECTIONS.length - 1) mode.flashSmall(SECTIONS[sec][1], 900); if (DLOG) console.log(`[drive] section ${SECTIONS[sec][1]} t=${mode.attemptT.toFixed(1)} v=${(sp * 3.6).toFixed(0)}km/h`); mode.testShot('s' + sec, 500); }
      // mud / pond: slippery + messy
      const inMud = t.z > MUD0 && t.z < MUD1 && t.y < 1.2;
      const inPond = t.z > POND0 && t.z < POND1 && Math.abs(t.x) > BR.hw - 0.2 && t.y < 0.9;
      if ((inMud || inPond) && sp > 2.5) {
        st.mudFx -= dt;
        if (st.mudFx <= 0) {
          st.mudFx = 0.07;
          try {
            for (const wi of [2, 3]) { const w = car.wheels?.[wi]; if (!w) continue; if (inPond) ctx.fx?.splash?.(w.worldPos.clone(), Math.min(1, sp / 14)); else ctx.fx?.dust?.(w.worldPos.clone(), Math.min(1, sp / 12), 0x7a5230); }
          } catch {}
        }
      }
      if (inPond && !st.inMud) { st.inMud = true; mode.flashSmall('SPLASHDOWN!  THE GATORS SAY HI', 1100); try { ctx.audio.play('water', { position: t, volume: 1 }); } catch {} }
      if (!inPond) st.inMud = false;
      // the hill
      if (t.z >= HZ && t.y > hillY(t.z) - 2.5) {
        if (!st.enteredHill) { st.enteredHill = true; mode.flash('THE HILL!', 'FLOOR IT!', 'good', 900); }
        st.onHill = true;
        const h = hillY(st.maxZ);
        if (h > st.maxH) {
          st.maxH = h;
          const h10 = Math.floor(h / 10);
          if (h10 > st.lastH10 && h10 > 0) { st.lastH10 = h10; mode.flashSmall(`${h10 * 10} M!`, 700); try { ctx.audio.play('checkpoint', { volume: 0.55 }); } catch {} if (DLOG) console.log(`[drive] height ${h10 * 10} m t=${mode.attemptT.toFixed(1)} v=${(sp * 3.6).toFixed(0)}km/h slope=${slopeDeg(t.z).toFixed(1)}`); if (h10 === 3) mode.testShot('h30', 0); }
        }
        if (t.z >= Z_SUMMIT - 0.5) return 'summit';
        const sl = slopeDeg(t.z) * Math.PI / 180, along = lv.z * Math.cos(sl) + lv.y * Math.sin(sl);
        st.backT = along < -0.7 ? st.backT + dt : Math.max(0, st.backT - dt * 2);
        if (st.backT > 1.0 && st.maxZ - t.z > 0.6) return 'rollback';
        st.stillT = sp < 0.6 ? st.stillT + dt : 0;
        if (st.stillT > 2.5) return 'stall';
      } else if (t.z < HZ) {
        st.stuckT = sp < 1.0 ? st.stuckT + dt : Math.max(0, st.stuckT - dt);
        if (st.stuckT > 7) return 'stuck';
      }
      return null;
    },

    fixedUpdate(dt) {
      // see-saw: tips once the car is past the pivot on top of the plank, then bounces to rest
      const T = st.tt, car = mode.localCar;
      if (car && !T.tipped && car.body) {
        const t = car.body.translation();
        if (t.z > TT.z + 0.4 && t.z < TT.z + TT.half && Math.abs(t.x) < TT.hw + 0.3 && t.y > 1.0) { T.tipped = true; T.w = 0.25; }
      }
      if (T.tipped && !T.landed) {
        T.w += 2.4 * dt; T.a += T.w * dt;
        if (T.a >= TH_TT) {
          T.a = TH_TT; T.landed = true; T.w = 0;
          try {
            ctx.audio.play('wood', { position: { x: 0, y: 0.3, z: TT.z + TT.half }, volume: 1 }); ctx.audio.play('thump', { volume: 0.8 });
            ctx.fx?.dust?.(new THREE.Vector3(0, 0.2, TT.z + TT.half - 0.5), 1.2, 0xc8a878);
          } catch {}
          if (car && Math.abs(car.position.z - TT.z) < TT.half + 2) bus_shake(0.25);
          if (mode.phase === 'drive') mode.flashSmall('SEE-SAW!', 600);
        }
      }
      ch._placePlank();
      try { props?.fixedUpdate(dt); } catch (e) { console.error(e); }
    },

    update(dt) {
      try { props?.update(dt, ctx.camera); } catch (e) { console.error(e); }
      // TO BEAT line at the leader's height
      if (recordLine) {
        const top = mode._ranked()[0];
        const best = top && top.best > 0 ? top.best : 0;
        const key = best ? `${top.id}:${best}` : '';
        if (key !== recordLine.key) {
          recordLine.key = key;
          const h = Math.min(H_TOP, best >= 1000 ? H_TOP : best / 10);
          recordLine.mesh.visible = h > 2;
          if (h > 2) { const z = zOfHeight(h); const s = slopeDeg(z) * Math.PI / 180; recordLine.mesh.position.set(0, hillY(z) + 0.06, z); recordLine.mesh.rotation.set(-s, 0, 0); }
        }
      }
    },

    result(reason) {
      const car = mode.localCar, p = car ? car.position : V3(0, 0, 0);
      const h = st.maxH;
      const pick = (a) => a[Math.floor(Math.random() * a.length)];
      let score = Math.round(h * 10), text, sub, title = '', great = false;
      const posZ = st.onHill ? zOfHeight(h) : Math.min(p.z, HZ - 1);
      if (reason === 'summit') {
        const tb = Math.max(0, Math.round((72 - mode.attemptT) * 12));
        score = Math.round(H_TOP * 10) + 400 + tb;
        text = 'SUMMIT!'; sub = `${fmtT(mode.attemptT)}  ·  ${score} points`; great = true;
        title = mode.attemptT < 45 ? 'MOUNTAIN GOAT' : mode.attemptT < 55 ? 'KING OF THE HILL' : 'SLOW BUT GLORIOUS';
        try { for (let i = 0; i < 4; i++) ctx.fx?.confetti?.(V3((i - 1.5) * 3, H_TOP + 2, Z_SUMMIT + 2)); } catch {}
        return { score, text, sub, title, great, pos: { x: p.x, z: Z_SUMMIT + 4 } };
      }
      text = st.onHill ? `${h.toFixed(1)} M UP` : 'NOT EVEN THE HILL';
      const why = { rollback: 'GRAVITY WINS', stall: 'OUT OF PUFF', flip: 'WRONG SIDE UP', stuck: 'STUCK', time: "TIME'S UP", retire: 'RETIRED', fell: 'OFF THE MOUNTAIN' }[reason] || 'OVER';
      sub = `${why}  ·  ${score} points`;
      if (!st.onHill) title = pick(['THE HILL IS THAT WAY', 'OBSTACLES: 1  YOU: 0', 'MOM IS NOT PROUD']);
      else if (h > H_TOP * 0.85) { title = pick(['SO CLOSE TO GLORY', 'ONE MORE HORSEPOWER!']); great = true; }
      else if (reason === 'flip') title = pick(['BACKFLIP DOWN THE MOUNTAIN', 'HEAD OVER WHEELS']);
      else if (reason === 'rollback') title = pick(['NEWTON SAYS NO', 'REVERSE GEAR: UNLOCKED', 'DOWN IS EASIER']);
      else if (h > H_TOP * 0.6) title = 'HALFWAY HERO';
      return { score, text, sub, title, great, pos: { x: Math.max(-W + 1, Math.min(W - 1, p.x)), z: posZ } };
    },

    label() { return st.onHill ? `HEIGHT ${st.maxH.toFixed(1)} M` : (SECTIONS[Math.max(0, st.section)]?.[1] || 'GO!'); },

    progressOf(score) { const h = score >= 1000 ? H_TOP : score / 10; return Math.min(1, zOfHeight(h) / Z_SUMMIT); },

    hud(d) {
      const car = mode.localCar;
      d.key = 'HEIGHT';
      d.value = `${(st.onHill ? st.maxH : 0).toFixed(1)} M`;
      const secName = SECTIONS[Math.max(0, st.section)]?.[1] || 'START';
      d.sub = st.onHill ? `SLOPE <b>${Math.round(slopeDeg(car ? car.position.z : 0))}°</b> · SUMMIT ${Math.round(H_TOP)} M` : `<b>${secName}</b> · THE HILL IN ${Math.max(0, Math.round(HZ - (car ? car.position.z : 0)))} M`;
      d.progress = Math.min(1, st.maxZ / Z_SUMMIT);
      d.time = fmtT(mode.attemptT);
      d.timeLow = mode.attemptT > ch.maxTime - 10;
      d.speed = car ? Math.max(0, car.speedKmh || 0) : null;
      d.speedUnit = 'KM/H';
      d.locked = false;
    },

    aiAttempt(r, skill) {
      const frac = Math.max(0.12, Math.min(1.08, 0.3 + skill * 0.62 + r.gauss() * 0.12));
      if (frac >= 1) {
        const t = 44 + (1 - skill) * 16 + Math.abs(r.gauss()) * 3;
        return { score: Math.round(H_TOP * 10) + 400 + Math.max(0, Math.round((72 - t) * 12)), pos: [r.range(-4, 4), Z_SUMMIT + 4] };
      }
      const h = frac * H_TOP;
      return { score: Math.round(h * 10), pos: [r.range(-4.5, 4.5), zOfHeight(h)] };
    },

    groundY(x, z) { return roadY(x, z); },
    overview() { return { center: V3(0, 22, (HZ + Z_SUMMIT) / 2 - 90), radius: 300, height: 55, angle0: 0, sweep: 0.75 }; },
    intro() { return { from: V3(36, H_TOP + 30, Z_SUMMIT + 30), look: V3(0, 0, 200) }; },

    dispose() {
      try { props?.dispose(); } catch (e) { console.error(e); }
      props = null;
      if (plank) { plank.geometry.dispose(); plank = null; }
      if (recordLine) { recordLine.mesh.geometry.dispose(); recordLine.mesh.material.dispose(); recordLine = null; }
      try { V?.materials?.heights?.userData?.ownTex?.dispose(); } catch {}
      try { V?.dispose(); } catch (e) { console.error(e); }
      V = null;
    },
  };

  function bus_shake(i) { try { mode.ctx.cameraRig?.shake?.(i, 0.35); } catch {} }
  return ch;
}
