// TIGHT SQUEEZE (precision driving challenge; owned by MODES / FIX-DRIVESTUNTS). The car's speed is LOCKED (automatic
// throttle/brake + a gentle speed-lock assist, stepping up per section), the player only steers through 18 HARD gates:
// a low wall across the whole lane with an opening between two solid striped posts. The openings shrink from car width
// + 3.6 m to car width + 0.3 m (15 cm each side: "as wide as the car"). Touching a post or a wall = CRASH, attempt over.
// Score = 100 per gate + up to 50 centre bonus per gate (+500 for all 18). Layout (gate centres) is seeded by
// makeRng(seed) so every peer drives the same course; widths are relative to the LOCAL car's width (fair for every car).
//
// Course frame = world: start at z=0 driving +Z, lane x in [-17, 17]. World +X is the driver's LEFT (car convention).
import * as THREE from 'three';
import { makeRng } from '../../../core/rng.js';
import { getSpec } from '../../../vehicle/specs.js';
import { col } from '../../../world/geom.js';
import { canvasTexture, drawSignText } from '../art.js';
import { createVenue, V3 } from './venue.js';
import { args } from '../../../core/env.js';

const N = 18;               // gates
const Z0 = 110;             // first gate
const SP = 40;              // gate spacing (m)
const HALF = 17;            // lane half width
const POST_R = 0.2;         // post half size (square collider, round visual)
const SLAB = 0.25;          // half thickness of a gate (posts + walls)
const SECTION = [6, 12];    // gate index where the speed steps up
const SPEEDS = [55, 70, 85];// km/h per section
const MARGIN0 = 3.6, MARGIN1 = 0.3;
const Z_FINISH = Z0 + (N - 1) * SP + 45;
const Z_END = Z_FINISH + 150;
const LOCK_ACCEL = 3.2;     // m/s^2 the speed-lock assist may add/remove
const CRASH_QUIPS = ['THE GATE WON', 'MEASURE TWICE, DRIVE ONCE', 'TOO WIDE, BUDDY', 'POST-IMPACT STRESS', 'SO CLOSE. NOT REALLY.', 'THAT POST HAD A FAMILY', 'INSURANCE: DENIED'];
const _corners = [0, 0, 0, 0, 0, 0, 0, 0];
const DLOG = (() => { try { return !!(args().driveLog || args().stats); } catch { return false; } })();

const sectionOf = (i) => (i < SECTION[0] ? 0 : i < SECTION[1] ? 1 : 2);
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function createPrecision(mode) {
  const ctx = mode.ctx;
  const seed = mode.def.seed || 1;
  // ---- seeded layout (same on every peer)
  const rng = makeRng(`${seed}:precision`);
  const gx = [], gz = [];
  let x = 0;
  for (let i = 0; i < N; i++) {
    // 55 km/h: wide slalom; 70: smaller offsets; 85 (the needle): one small step, then the last 5 gates in a line
    // (keyboard-steering test, --kbdSteer: lateral steps at 85 km/h overshoot by 0.3-0.4 m, more than the 15 cm room)
    const amp = i < 6 ? 6 : i < 12 ? 4.5 : 1.6;
    const step = i < 6 ? 7.5 : i < 12 ? 5.5 : 2;
    if (i >= 13) x = gx[12];
    else { const want = rng.range(-amp, amp); x = Math.max(x - step, Math.min(x + step, want)); if (Math.abs(x - (gx[i - 1] ?? 0)) < 1.2 && i < 12) x += x >= 0 ? -2.4 : 2.4; }
    gx.push(Math.max(-HALF + 5, Math.min(HALF - 5, x)));
    gz.push(Z0 + i * SP);
  }
  // ---- widths relative to the local car (spectators: a mid-size car)
  const me = ctx.session?.state?.players?.[mode.localId];
  const spec = getSpec(me?.carId);
  const carW = spec?.dims?.width || 1.9, carL = spec?.dims?.length || 4.6;
  const margin = []; const halfOpen = [];
  for (let i = 0; i < N; i++) { const m = MARGIN0 * Math.pow(MARGIN1 / MARGIN0, i / (N - 1)); margin.push(m); halfOpen.push((carW + m) / 2); }

  const st = {
    next: 0, passed: 0, points: 0, offs: [], lastOff: 0, crossedAt: -1, vTarget: 0, I: 0, end: null, crashGate: -1, centreSum: 0,
    prevZ: 0, flipT: 0, stillT: 0, crashT: 0, perfects: 0, failGate: -1, failSide: 1,
  };
  let V = null;

  /** Smooth autopilot line through the gate centres (zero slope at every gate: the car is straight in each opening). */
  function lineX(z) {
    if (z <= gz[0] - 70) return 0;
    if (z <= gz[0]) { const t = (z - (gz[0] - 70)) / 70, s = t * t * (3 - 2 * t); return gx[0] * s; }
    if (z >= gz[N - 1]) return gx[N - 1];
    const i = Math.min(N - 2, Math.floor((z - Z0) / SP));
    const t = (z - gz[i]) / SP, s = t * t * (3 - 2 * t);
    return gx[i] + (gx[i + 1] - gx[i]) * s;
  }

  const ch = {
    maxTime: 75,
    damageScale: 1,
    get venue() { return V; },
    start: { position: V3(0, 0.9, 2), quaternion: new THREE.Quaternion() },

    async build() {
      V = createVenue(ctx, { seed, theme: 'suburb' });
      const fl = V.fl, met = V.met, road = V.sets.get('road'), lines = V.sets.get('lines'), hz = V.sets.get('hazard'), sp = V.sets.get('sponsors');
      const Zs = -40, Ze = Z_END + 12;
      // ground: asphalt lane + grass outside
      V.groundRect(-HALF - 1, Zs, HALF + 1, Ze, 'asphalt', { mat: 'road', color: 0xd8d8dc, uvScale: 8 });
      V.groundRect(HALF + 1, Zs - 300, 700, Ze + 300, 'grass');
      V.groundRect(-700, Zs - 300, -HALF - 1, Ze + 300, 'grass');
      V.groundRect(-HALF - 1, Zs - 300, HALF + 1, Zs, 'grass');
      V.groundRect(-HALF - 1, Ze, HALF + 1, Ze + 300, 'grass');
      // lane edge lines + walls with sponsor boards (static)
      for (const sg of [-1, 1]) {
        const xe = sg * (HALF - 0.6);
        lines.quad(V3(xe - 0.18, 0.02, Zs), V3(xe - 0.18, 0.02, Ze), V3(xe + 0.18, 0.02, Ze), V3(xe + 0.18, 0.02, Zs), null, col(0xffffff), V3(0, 1, 0));
        const xw = sg * (HALF + 0.4);
        const q = sg < 0 ? [V3(xw, 0, Zs), V3(xw, 0, Ze), V3(xw, 1.2, Ze), V3(xw, 1.2, Zs)] : [V3(xw, 0, Ze), V3(xw, 0, Zs), V3(xw, 1.2, Zs), V3(xw, 1.2, Ze)];
        sp.quad(q[0], q[1], q[2], q[3], [0, 0, (Ze - Zs) / 16, 1], [1, 1, 1]);
        fl.box(xw + sg * 0.3, 0.6, (Zs + Ze) / 2, 0.5, 1.2, Ze - Zs, 0, { color: col(0xe8e4dc), faces: 4 | (sg < 0 ? 2 : 1) });
        V.box(xw + sg * 0.25, 0.8, (Zs + Ze) / 2, 0.3, 0.8, (Ze - Zs) / 2);
      }
      // end wall + tyre stacks, back wall behind the start
      V.box(0, 1.2, Ze + 0.6, HALF + 1, 1.2, 0.6);
      fl.box(0, 0.9, Ze + 0.6, HALF * 2 + 2, 1.8, 1.2, 0, { color: col(0xff3b30) });
      for (let xx = -HALF + 1; xx <= HALF - 1; xx += 1.7) V.tyres(xx, Ze - 0.4, 3, 0, (xx | 0) % 2 ? 0xffd21a : 0x2a62d8);
      V.box(0, 1.2, Zs - 0.6, HALF + 1, 1.2, 0.6);
      fl.box(0, 0.9, Zs - 0.6, HALF * 2 + 2, 1.8, 1.2, 0, { color: col(0x2a62d8) });

      // ---- gates
      const numTex = canvasTexture(1024, 512, (g, w, h) => {
        for (let i = 0; i < N; i++) {
          const cx = (i % 6) * (w / 6), cy = Math.floor(i / 6) * (h / 3), cw = w / 6, chh = h / 3;
          g.fillStyle = sectionOf(i) === 0 ? '#ffd21a' : sectionOf(i) === 1 ? '#ff8a1a' : '#ff2d3c';
          g.fillRect(cx + 4, cy + 4, cw - 8, chh - 8);
          g.fillStyle = '#16163a'; g.fillRect(cx + 4, cy + chh - 34, cw - 8, 30);
          drawSignText(g, String(i + 1), cx + cw / 2, cy + chh * 0.4, chh * 0.56, { fill: '#ffffff', stroke: '#16163a', shadow: '#16163a' });
          drawSignText(g, `+${margin[i].toFixed(1)}M`, cx + cw / 2, cy + chh - 19, 24, { fill: '#ffd21a', stroke: null, shadow: null, italic: false });
        }
      });
      V.materials.gatenums = new THREE.MeshStandardMaterial({ map: numTex, emissive: 0xffffff, emissiveMap: numTex, emissiveIntensity: 0.3, roughness: 0.6, side: THREE.DoubleSide });
      V.materials.gatenums.userData.ownTex = numTex;
      const nums = V.sets.get('gatenums');
      for (let i = 0; i < N; i++) {
        const z = gz[i], c = gx[i], ho = halfOpen[i];
        const pl = c + ho + POST_R, pr = c - ho - POST_R; // post centres (+x = left)
        for (const px of [pl, pr]) {
          V.box(px, 1.6, z, POST_R, 1.6, POST_R, { material: 'metal', friction: 0.3 });
          for (let k = 0; k < 8; k++) fl.cylinder(px, k * 0.4, z, 0.2, 0.2, 0.4, 10, col(k % 2 ? 0xffffff : 0xe0281e), { capTop: k === 7 });
          fl.cylinder(px, 3.2, z, 0.3, 0.3, 0.12, 10, col(0xffd21a));
        }
        // walls from the posts to the lane edges (hazard stripes, both faces)
        for (const [a, b] of [[pl + POST_R, HALF + 0.2], [-HALF - 0.2, pr - POST_R]]) {
          if (b - a < 0.05) continue;
          V.box((a + b) / 2, 0.45, z, (b - a) / 2, 0.45, SLAB, { material: 'concrete', friction: 0.3 });
          hz.box((a + b) / 2, 0.45, z, b - a, 0.9, SLAB * 2, 0, { color: [1, 1, 1], uvScale: 1.2 });
          fl.box((a + b) / 2, 0.92, z, b - a, 0.06, SLAB * 2 + 0.06, 0, { color: col(0xffffff), faces: 4 });
        }
        // gate number board above the opening (faces the driver) on a crossbar
        const bw = 2.3, y0 = 3.45;
        met.box(c, y0 - 0.1, z, ho * 2 + POST_R * 4, 0.16, 0.16, 0, { color: col(0xf2f2f2) });
        const u0 = (i % 6) / 6, u1 = u0 + 1 / 6, v1 = 1 - Math.floor(i / 6) / 3, v0 = v1 - 1 / 3;
        nums.quad(V3(c + bw / 2, y0, z - 0.1), V3(c - bw / 2, y0, z - 0.1), V3(c - bw / 2, y0 + bw * 0.62, z - 0.1), V3(c + bw / 2, y0 + bw * 0.62, z - 0.1), [u0, v0, u1, v1], [1, 1, 1], V3(0, 0, -1));
        nums.quad(V3(c - bw / 2, y0, z + 0.1), V3(c + bw / 2, y0, z + 0.1), V3(c + bw / 2, y0 + bw * 0.62, z + 0.1), V3(c - bw / 2, y0 + bw * 0.62, z + 0.1), [u1, v0, u0, v1], [1, 1, 1], V3(0, 0, 1));
        // white line on the road across the opening, red/white kerbs along the wall bases, yellow aim chevrons
        lines.quad(V3(c + ho, 0.025, z - 0.12), V3(c + ho, 0.025, z + 0.12), V3(c - ho, 0.025, z + 0.12), V3(c - ho, 0.025, z - 0.12), null, col(0xffffff), V3(0, 1, 0));
        for (const [a, b2] of [[pl + POST_R, HALF - 0.6], [-HALF + 0.6, pr - POST_R]]) {
          for (let xx = a; xx < b2 - 0.01; xx += 1.5) {
            const xe = Math.min(b2, xx + 1.5);
            lines.quad(V3(xe, 0.026, z - SLAB - 0.9), V3(xx, 0.026, z - SLAB - 0.9), V3(xx, 0.026, z - SLAB), V3(xe, 0.026, z - SLAB), null, col(Math.round((xx - a) / 1.5) % 2 ? 0xffffff : 0xff2d3c), V3(0, 1, 0));
          }
        }
        const cw = Math.min(1.3, ho * 0.8);
        for (const dz of [9, 15]) {
          const zc = z - dz;
          lines.quad(V3(c + cw, 0.027, zc - 1.2), V3(c + cw - 0.35, 0.027, zc - 1.2), V3(c, 0.027, zc), V3(c, 0.027, zc + 0.45), null, col(0xffd21a), V3(0, 1, 0));
          lines.quad(V3(c - cw + 0.35, 0.027, zc - 1.2), V3(c - cw, 0.027, zc - 1.2), V3(c, 0.027, zc + 0.45), V3(c, 0.027, zc), null, col(0xffd21a), V3(0, 1, 0));
        }
      }
      // section arches + start/finish
      V.arch(14, HALF + 0.8, 'TIGHT SQUEEZE', { bg: '#ff2d92', fg: '#ffd21a', sub: `SPEED LOCKED ${SPEEDS[0]} KM/H  ·  STEER ONLY` });
      V.arch(gz[SECTION[0]] - 22, HALF + 0.8, `${SPEEDS[1]} KM/H`, { bg: '#ff8a1a', fg: '#ffffff', sub: 'SPEED UP!  GATES GET TIGHTER' });
      V.arch(gz[SECTION[1]] - 22, HALF + 0.8, `${SPEEDS[2]} KM/H`, { bg: '#ff2d3c', fg: '#ffd21a', sub: 'THE NEEDLE  ·  CAR WIDTH + 30 CM' });
      const fin = V.arch(Z_FINISH, HALF + 0.8, 'FINISH', { bg: '#16163a', fg: '#ffffff', sub: 'YOU MADE IT. SHOW-OFF.' });
      void fin;
      // checkered finish line
      const chk = V.sets.get('checker');
      chk.quad(V3(HALF - 0.6, 0.03, Z_FINISH - 1.5), V3(HALF - 0.6, 0.03, Z_FINISH + 1.5), V3(-HALF + 0.6, 0.03, Z_FINISH + 1.5), V3(-HALF + 0.6, 0.03, Z_FINISH - 1.5), [0, 0, 8, 1], [1, 1, 1], V3(0, 1, 0));
      // start grid box
      lines.quad(V3(1.6, 0.025, -1), V3(1.6, 0.025, 6), V3(1.3, 0.025, 6), V3(1.3, 0.025, -1), null, col(0xffd21a), V3(0, 1, 0));
      lines.quad(V3(-1.3, 0.025, -1), V3(-1.3, 0.025, 6), V3(-1.6, 0.025, 6), V3(-1.6, 0.025, -1), null, col(0xffd21a), V3(0, 1, 0));
      // spectators: grandstands along both sides, flags, billboards, trees
      const drng = makeRng(seed * 7 + 11);
      for (const [z0, z1] of [[-10, 60], [gz[4] - 10, gz[8]], [gz[11], gz[15]], [Z_FINISH - 40, Z_FINISH + 40]]) { V.grandstand(HALF + 7, z0, z1, 1, drng); V.grandstand(-HALF - 7, z0, z1, -1, drng); }
      V.flagRow(HALF + 3.2, 70, Z_END, 18, drng); V.flagRow(-HALF - 3.2, 70, Z_END, 18, drng);
      for (let k = 0; k < 6; k++) { const sg = k % 2 ? 1 : -1; V.billboard(sg * (HALF + 26), 110 + k * 140, sg < 0 ? Math.PI / 2 : -Math.PI / 2, k, 16, 5); }
      V.billboard(-24, Z_END + 40, Math.PI, 3, 18, 4); V.billboard(24, Z_END + 40, Math.PI, 5, 18, 4);
      V.trees(drng, 260, (tx, tz) => Math.abs(tx) < HALF + 34 && tz > -60 && tz < Z_END + 30, { x0: -320, x1: 320, z0: -200, z1: Z_END + 260 });
      V.finish();
    },

    onCar(car) { void car; },

    resetAttempt(idx) {
      Object.assign(st, { backT: 0, next: 0, passed: 0, points: 0, lastOff: 0, crossedAt: -1, vTarget: 0, I: 0, end: null, crashGate: -1, centreSum: 0, prevZ: 0, flipT: 0, stillT: 0, crashT: 0, perfects: 0 });
      st.offs.length = 0;
      // autopilot plan for this attempt (test player; cosmetic randomness is fine here)
      const r = Math.random();
      st.failGate = idx === 2 ? (r < 0.75 ? -1 : 13 + Math.floor(Math.random() * 5)) : idx === 1 ? (r < 0.4 ? -1 : 9 + Math.floor(Math.random() * 8)) : (r < 0.3 ? -1 : 5 + Math.floor(Math.random() * 9));
      st.failSide = Math.random() < 0.5 ? -1 : 1;
      if (args().apClean) st.failGate = -1; // test: no planned mistake
    },

    onStart() { st.vTarget = 0; },

    /** SPEED LOCK: the player only steers. Throttle/brake follow the locked speed, plus a gentle direct assist. */
    control(car, dt) {
      const c = car.controls;
      const want = SPEEDS[sectionOf(Math.min(N - 1, st.next))] / 3.6;
      st.vTarget = Math.min(want, st.vTarget + 6 * dt); if (st.vTarget > want) st.vTarget = want;
      const v = car.speed || 0, e = st.vTarget - v;
      st.I = Math.max(-2, Math.min(4, st.I + e * dt));
      c.throttle = Math.max(0, Math.min(1, 0.3 + e * 0.55 + st.I * 0.15));
      c.brake = e < -1.0 ? Math.min(1, -e * 0.35) : 0;
      if (c.brake > 0) c.throttle = 0;
      c.handbrake = false;
      // assist: hold the lock within a few tenths (only with wheels on the ground, never adds sideways speed)
      if (Math.abs(e) > 0.25 && car.body && car.wheels?.some((w) => w.contact)) {
        try {
          const lv = car.body.linvel(), f = car.forward;
          const k = Math.max(-LOCK_ACCEL * dt, Math.min(LOCK_ACCEL * dt, e * 0.8 * dt * 4));
          car.body.setLinvel({ x: lv.x + f.x * k, y: lv.y, z: lv.z + f.z * k }, true);
        } catch {}
      }
    },

    autopilot(car, dt) {
      void dt;
      const c = car.controls;
      const p = car.position, v = Math.max(3, car.speed || 0);
      const L = 3.5 + v * 0.3;
      const zl = p.z + L;
      let xl = lineX(zl);
      if (st.failGate >= 0) { const d = (zl - gz[st.failGate]) / 9; xl += st.failSide * (halfOpen[st.failGate] + 0.7) * Math.exp(-d * d); }
      const f = car.forward, fx = f.x, fz = f.z, fl = Math.hypot(fx, fz) || 1;
      const dx = xl - p.x, dz = zl - p.z;
      // right vector = (-fz, 0, fx): + = target on the right = steer right (+)
      const alpha = Math.atan2(dx * (-fz / fl) + dz * (fx / fl), dx * (fx / fl) + dz * (fz / fl));
      c.steer = Math.max(-1, Math.min(1, alpha * 2.6));
      c.throttle = 1; c.brake = 0; c.handbrake = false;
    },

    step(dt, car) {
      const b = car.body; if (!b) return null;
      const t = b.translation(), q = b.rotation();
      // car footprint (XZ OBB) from the physics body (car.position is the interpolated visual)
      const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
      const fl = Math.hypot(fx, fz) || 1, ux = fx / fl, uz = fz / fl;      // forward
      const lx = uz, lz = -ux;                                             // left (+x local)
      const hl = carL / 2, hw = carW / 2;
      const C = _corners;
      C[0] = t.x + ux * hl + lx * hw; C[1] = t.z + uz * hl + lz * hw;
      C[2] = t.x + ux * hl - lx * hw; C[3] = t.z + uz * hl - lz * hw;
      C[4] = t.x - ux * hl - lx * hw; C[5] = t.z - uz * hl - lz * hw;
      C[6] = t.x - ux * hl + lx * hw; C[7] = t.z - uz * hl + lz * hw;
      let minZ = Infinity, maxZ = -Infinity;
      for (let k = 1; k < 8; k += 2) { if (C[k] < minZ) minZ = C[k]; if (C[k] > maxZ) maxZ = C[k]; }
      // off the lane / flipped / stopped
      if (Math.abs(t.x) > HALF - 0.15 - hw * 0.4) return 'wall';
      const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
      st.flipT = upY < 0.35 ? st.flipT + dt : 0;
      if (st.flipT > 0.6) return 'flip';
      st.backT = uz < -0.2 ? (st.backT || 0) + dt : 0; // spun round: the speed lock would drive you back to the start
      if (st.backT > 1.2) return 'spun';
      if (st.next < N) {
        const i = st.next, z = gz[i];
        if (st.prevZ < z && t.z >= z) { st.lastOff = t.x - gx[i]; st.crossedAt = i; }
        if (maxZ > z - SLAB && minZ < z + SLAB) {
          // x-extent of the footprint inside the gate slab [z - SLAB, z + SLAB]
          let xmin = Infinity, xmax = -Infinity;
          const z0 = z - SLAB, z1 = z + SLAB;
          for (let k = 0; k < 4; k++) {
            const ax = C[k * 2], az = C[k * 2 + 1], bx = C[((k + 1) % 4) * 2], bz = C[((k + 1) % 4) * 2 + 1];
            if (az >= z0 && az <= z1) { if (ax < xmin) xmin = ax; if (ax > xmax) xmax = ax; }
            for (const zc of [z0, z1]) {
              if ((az - zc) * (bz - zc) < 0) { const s = (zc - az) / (bz - az), xc = ax + (bx - ax) * s; if (xc < xmin) xmin = xc; if (xc > xmax) xmax = xc; }
            }
          }
          const ho = halfOpen[i];
          if (xmax > gx[i] + ho || xmin < gx[i] - ho) {
            st.crashGate = i;
            if (DLOG) console.log(`[drive] crash gate ${i + 1} x=${t.x.toFixed(2)} centre=${gx[i].toFixed(2)} half=${ho.toFixed(2)} ext=[${xmin.toFixed(2)},${xmax.toFixed(2)}] failPlan=${st.failGate + 1}`);
            try {
              const sx = xmax > gx[i] + ho ? gx[i] + ho : gx[i] - ho;
              ctx.fx?.sparks?.(new THREE.Vector3(sx, 0.8, z), new THREE.Vector3(0, 0.4, -1), 1.5);
              ctx.audio.play('crowd_ooh', { volume: 0.9 }); ctx.audio.play('clang', { position: t, volume: 1 });
            } catch {}
            mode.slowmo(0.35, 0.9);
            return 'crash';
          }
        }
        if (minZ > z + SLAB) {
          // cleared the gate
          const off = st.crossedAt === i ? st.lastOff : t.x - gx[i];
          const room = Math.max(0.05, margin[i] / 2);
          const bonus = Math.max(0, 1 - Math.abs(off) / room);
          const pts = 100 + Math.round(50 * bonus);
          st.points += pts; st.passed++; st.centreSum += bonus; st.offs.push(off);
          st.next++;
          const perfect = bonus > 0.8;
          if (perfect) st.perfects++;
          if (DLOG) console.log(`[drive] gate ${i + 1} off=${off.toFixed(2)} room=${room.toFixed(2)} pts=${pts} v=${((car.speed || 0) * 3.6).toFixed(1)}km/h lock=${SPEEDS[sectionOf(i)]}`);
          mode.flashSmall(`GATE ${i + 1}  +${pts}${perfect ? '  PERFECT!' : bonus < 0.2 ? '  CLOSE SHAVE!' : ''}`, 800);
          try { ctx.audio.play('checkpoint', { volume: 0.7 }); } catch {}
          if (st.next === SECTION[0] || st.next === SECTION[1]) { mode.flash('SPEED UP!', `${SPEEDS[sectionOf(st.next)]} KM/H LOCKED`, 'good', 1100); try { ctx.audio.play('whoosh', { volume: 0.7 }); } catch {} }
          if (st.next >= N) return 'finish';
        }
      }
      st.prevZ = t.z;
      st.stillT = (car.speed || 0) < 1.5 ? st.stillT + dt : 0;
      if (st.stillT > 4 && mode.attemptT > 6) return 'stuck';
      return null;
    },

    result(reason) {
      const car = mode.localCar, p = car ? car.position : V3(0, 0, 0);
      const avg = st.passed ? st.centreSum / st.passed : 0;
      const pick = (a) => a[Math.floor(Math.random() * a.length)];
      let score = st.points, text, sub, title = '', great = false;
      if (reason === 'finish') {
        score += 500; great = true;
        text = `ALL ${N} GATES!`;
        sub = `${score} points · ${st.perfects} perfect`;
        title = avg > 0.75 ? "SURGEON'S HANDS" : avg > 0.5 ? 'THREADED THE NEEDLE' : 'UGLY BUT CLEAN';
      } else if (reason === 'crash') {
        text = `CRASH AT GATE ${st.crashGate + 1}`;
        sub = st.passed ? `${st.passed} gate${st.passed > 1 ? 's' : ''} · ${score} points` : 'Not a single gate. Bold.';
        title = st.passed === 0 ? 'THE CROWD WANTS A REFUND' : pick(CRASH_QUIPS);
        great = st.passed >= 14;
      } else if (reason === 'wall' || reason === 'flip' || reason === 'spun') {
        text = reason === 'flip' ? 'WRONG SIDE UP' : reason === 'spun' ? 'WRONG WAY!' : 'INTO THE WALL';
        sub = `${st.passed} gates · ${score} points`;
        title = pick(['THE ROAD IS THAT WAY', 'GPS SAYS NO', 'CREATIVE LINE CHOICE']);
      } else {
        text = reason === 'retire' ? 'RETIRED' : reason === 'stuck' ? 'STUCK' : "TIME'S UP";
        sub = `${st.passed} gates · ${score} points`;
      }
      return { score, text, sub, title, great, pos: { x: p.x, z: Math.min(p.z, Z_FINISH) } };
    },

    label() { return `GATE ${Math.min(st.next + 1, N)}/${N} · ${st.points} PTS`; },

    progressOf(score) { return Math.min(1, (score > 2000 ? score - 500 : score) / (N * 125)); },

    hud(d) {
      const car = mode.localCar;
      const i = Math.min(st.next, N - 1);
      d.key = st.next >= N ? 'ALL GATES' : 'GATE';
      d.value = st.next >= N ? `${N}/${N}` : `${st.next + 1}/${N}`;
      d.sub = `GAP <b>+${margin[i].toFixed(2)} M</b> · ${st.points} PTS`;
      d.progress = st.passed / N;
      d.time = fmtT(mode.attemptT);
      d.timeLow = false;
      d.speed = car ? Math.max(0, car.speedKmh || 0) : null;
      d.speedUnit = mode.phase === 'drive' ? `LOCKED ${SPEEDS[sectionOf(i)]} KM/H` : 'KM/H';
      d.locked = mode.phase === 'drive';
    },

    aiAttempt(r, skill) {
      const gates = Math.max(1, Math.min(N, Math.round(4 + skill * 14 + r.gauss() * 3.2)));
      let score = 0;
      for (let k = 0; k < gates; k++) score += 100 + Math.round(50 * Math.max(0, Math.min(1, 0.3 + skill * 0.5 + r.gauss() * 0.18)));
      if (gates >= N) score += 500;
      const g = Math.min(N - 1, gates);
      return { score, pos: [gx[g] + r.gauss() * 1.5, gates >= N ? Z_FINISH + 10 + r.next() * 20 : gz[g] - 2.5] };
    },

    groundY() { return 0; },
    overview() { return { center: V3(0, 0, (Z0 + gz[N - 1]) / 2), radius: 260, height: 75, angle0: 0, sweep: 0.8 }; },
    intro() { return { from: V3(28, 40, gz[N - 1] + 30), look: V3(0, 0, gz[8]) }; },

    fixedUpdate() {},
    update() {},
    dispose() {
      try { V?.materials?.gatenums?.userData?.ownTex?.dispose(); } catch {}
      try { V?.dispose(); } catch (e) { console.error(e); }
      V = null;
    },
  };
  return ch;
}
