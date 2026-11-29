// BROOM BROOM (human curling) — FIX-EJECTSTUNTS. Launched LOW off the stadium kicker, the driver lands on a 220 m ice
// sheet and slides like a curling stone toward the HOUSE (target rings). Closest to the BUTTON wins.
// While sliding: HOLD GAS = SWEEP (less ice drag, the slide carries further — two brooms appear), LEFT/RIGHT = curl.
// You can only extend a slide (like real sweeping), never brake it: under-hit and sweep it home.
// Three granite "guard" stones (seeded layout, same on every peer, reset every attempt) can be knocked around.
// Score = 100 on the button, falling linearly to 1 at the house edge, 0 outside (integer, so ties are possible).
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../../physics/physics.js';
import { makeRng } from '../../core/rng.js';
import { canvasTexture, drawSignText, mergeColored, mat } from './art.js';
import { baseEvent, clamp, scaleHorizontal, addVelocity, heldAction, steerInput, venueCam } from './ev_common.js';

export const CURLING = {
  ICE_S0: 10, ICE_S1: 214, ICE_HW: 14,          // ice sheet (landing frame): s range + half width
  HOUSE_S: 160, R: [9, 6, 3.4, 1.4],            // house centre + ring radii (outer blue, white, red, button)
  HOG_S: 124,                                    // stop short of this = HOG LINE!
  ICE_DECEL: 3.2, SWEEP_DECEL: 1.8,              // m/s^2 slide drag on the ice (normal / sweeping); the ragdoll's own
                                                 // linear damping (0.05/s) + contact friction add ~1-2 m/s^2 on top
  CURL: 2.2,                                     // m/s^2 lateral "curl" from steering while sliding
};
const C = CURLING;
const _v = new THREE.Vector3();

function scoreFor(r) {
  if (r > C.R[0]) return 0;
  return Math.max(1, Math.round(100 - (r / C.R[0]) * 99));
}
function ringName(r) {
  if (r <= C.R[3]) return 'BUTTON!';
  if (r <= C.R[2]) return 'RED RING';
  if (r <= C.R[1]) return 'WHITE RING';
  if (r <= C.R[0]) return 'BLUE RING';
  return null;
}

function stoneGeometry(handleColor) {
  const prof = [[0, 0], [1.05, 0], [1.3, 0.12], [1.38, 0.32], [1.38, 0.62], [1.3, 0.86], [1.05, 1.0], [0, 1.02]];
  const lathe = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 18);
  const band = new THREE.CylinderGeometry(1.395, 1.395, 0.16, 18, 1, true);
  const post = new THREE.CylinderGeometry(0.16, 0.2, 0.36, 8);
  const grip = new THREE.BoxGeometry(0.34, 0.26, 1.5);
  const g = mergeColored([
    { geometry: lathe, color: 0x8d93a0 },
    { geometry: band, matrix: mat(0, 0.47, 0), color: handleColor },
    { geometry: post, matrix: mat(0, 1.18, 0), color: handleColor },
    { geometry: grip, matrix: mat(0, 1.42, 0.35), color: handleColor },
  ]);
  for (const x of [lathe, band, post, grip]) x.dispose();
  g.translate(0, -0.55, 0); // body origin at the centre of the collider
  return g;
}

function broomGeometry(headColor) {
  const stick = new THREE.CylinderGeometry(0.05, 0.05, 2.3, 6);
  const head = new THREE.BoxGeometry(0.95, 0.16, 0.3);
  const brush = new THREE.BoxGeometry(0.9, 0.14, 0.26);
  const g = mergeColored([
    { geometry: stick, matrix: mat(0, 1.25, 0), color: 0xf2c94c },
    { geometry: head, matrix: mat(0, 0.16, 0), color: headColor },
    { geometry: brush, matrix: mat(0, 0.05, 0), color: 0x2b2b3a },
  ]);
  for (const x of [stick, head, brush]) x.dispose();
  return g;
}

export function createCurling(mode) {
  const B = baseEvent(mode);
  const D = B.D, ctx = mode.ctx;
  const len = C.ICE_S1 - C.ICE_S0, midS = (C.ICE_S0 + C.ICE_S1) / 2;
  // ---------------------------------------------------------------- ice sheet (bright, shiny, a little blue)
  const iceTex = canvasTexture(256, 256, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, w, 0);
    grd.addColorStop(0, '#9fd2ff'); grd.addColorStop(0.18, '#cfeaff'); grd.addColorStop(0.5, '#e4f4ff'); grd.addColorStop(0.82, '#cfeaff'); grd.addColorStop(1, '#9fd2ff');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    // pebble + skate scratches
    for (let i = 0; i < 1400; i++) { g.fillStyle = `rgba(255,255,255,${0.35 + Math.random() * 0.5})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    g.lineWidth = 1.5;
    for (let i = 0; i < 40; i++) { g.strokeStyle = i % 3 ? 'rgba(120,170,225,0.45)' : 'rgba(255,255,255,0.8)'; g.beginPath(); const x = Math.random() * w, y = Math.random() * h; g.moveTo(x, y); g.quadraticCurveTo(x + (Math.random() - 0.5) * 50, y + 40, x + (Math.random() - 0.5) * 70, y + 50 + Math.random() * 80); g.stroke(); }
  }, { repeat: [1, Math.round(len / 28)], disposer: D });
  // (polygonOffset: the stadium's field stripes/decals use -2/-3 and would win at grazing angles otherwise)
  const iceMat = D.add(new THREE.MeshStandardMaterial({ map: iceTex, roughness: 0.1, metalness: 0.08, color: 0xdcefff, envMapIntensity: 1.0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
  const ice = new THREE.Mesh(D.add(new THREE.BoxGeometry(C.ICE_HW * 2, 0.12, len)), iceMat);
  ice.receiveShadow = true;
  B.place(ice, midS, 0, 0.06);
  // slippery collider: friction combine MIN -> the ragdoll (0.75) slides at 0.02; the event applies its own drag model
  B.staticBox(C.ICE_HW, 0.06, len / 2, midS, 0, 0.06, { friction: 0.02, restitution: 0.05, combine: 'min', material: 'concrete' });
  // ---------------------------------------------------------------- the house (rings under the ice)
  const houseTex = canvasTexture(512, 512, (g, w, h) => {
    const cx = w / 2, cy = h / 2, k = (w / 2 - 2) / C.R[0];
    g.clearRect(0, 0, w, h);
    const ring = (r, col) => { g.fillStyle = col; g.beginPath(); g.arc(cx, cy, r * k, 0, Math.PI * 2); g.fill(); };
    ring(C.R[0], '#1f6bff'); ring(C.R[1], '#ffffff'); ring(C.R[2], '#ff2a2a'); ring(C.R[3], '#ffffff');
    g.fillStyle = '#1f6bff'; g.beginPath(); g.arc(cx, cy, 0.25 * k, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 3;
    for (const r of C.R) { g.beginPath(); g.arc(cx, cy, r * k, 0, Math.PI * 2); g.stroke(); }
  }, { disposer: D });
  const houseGeo = D.add(new THREE.CircleGeometry(C.R[0], 72)); houseGeo.rotateX(-Math.PI / 2);
  const house = new THREE.Mesh(houseGeo, D.add(new THREE.MeshStandardMaterial({ map: houseTex, transparent: true, opacity: 0.93, roughness: 0.15, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 })));
  house.receiveShadow = true;
  B.place(house, C.HOUSE_S, 0, 0.125);
  // lines: hog lines (red), tee line + back line (blue), centre line (dark)
  const lineParts = [];
  const across = (s, w, color) => lineParts.push({ geometry: new THREE.BoxGeometry(C.ICE_HW * 2 - 0.2, 0.01, w), matrix: mat(0, 0, s - midS), color });
  across(C.HOG_S, 0.5, 0xe0202a); across(C.ICE_S0 + 30, 0.5, 0xe0202a);
  across(C.HOUSE_S, 0.16, 0x16308a); across(C.HOUSE_S + C.R[0], 0.16, 0x16308a);
  lineParts.push({ geometry: new THREE.BoxGeometry(0.14, 0.01, C.HOUSE_S + C.R[0] + 8 - C.HOG_S), matrix: mat(0, 0, (C.HOG_S + C.HOUSE_S + C.R[0] + 8) / 2 - midS), color: 0x16308a });
  const lines = new THREE.Mesh(mergeColored(lineParts), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 })));
  D.add(lines.geometry); for (const p of lineParts) p.geometry.dispose();
  B.place(lines, midS, 0, 0.128);
  // centre-ice logo (painted under the ice, like a rink) so the long slide has something to read
  const logoTex = canvasTexture(1024, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(31,107,255,0.85)'; g.beginPath(); g.ellipse(w / 2, h / 2, w * 0.48, h * 0.44, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = 14; g.stroke();
    drawSignText(g, 'BROOM BROOM', w / 2, h * 0.42, 128, { fill: '#ffd21a', stroke: '#16163a', shadow: '#ff2d92' });
    drawSignText(g, 'WRECKOPOLIS CURLING CLUB', w / 2, h * 0.72, 54, { fill: '#ffffff', stroke: '#16163a', shadow: null, italic: false });
  }, { disposer: D });
  const logoGeo = D.add(new THREE.PlaneGeometry(22, 11)); logoGeo.rotateX(-Math.PI / 2); logoGeo.rotateY(Math.PI);
  const logo = new THREE.Mesh(logoGeo, D.add(new THREE.MeshStandardMaterial({ map: logoTex, transparent: true, opacity: 0.9, roughness: 0.15, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 })));
  B.place(logo, 88, 0, 0.125);
  // ---------------------------------------------------------------- side boards + back board (bouncy, keep you on the sheet)
  const boardParts = [];
  const BS0 = C.ICE_S0 + 24, blen = C.ICE_S1 - BS0;
  for (const sg of [-1, 1]) {
    boardParts.push({ geometry: new THREE.BoxGeometry(0.4, 0.7, blen), matrix: mat(sg * (C.ICE_HW + 0.2), 0.35, (BS0 + C.ICE_S1) / 2 - midS), color: 0x1f6bff });
    boardParts.push({ geometry: new THREE.BoxGeometry(0.44, 0.12, blen), matrix: mat(sg * (C.ICE_HW + 0.2), 0.74, (BS0 + C.ICE_S1) / 2 - midS), color: 0xffffff });
    B.staticBox(0.2, 0.6, blen / 2, (BS0 + C.ICE_S1) / 2, sg * (C.ICE_HW + 0.2), 0.6, { material: 'wood', restitution: 0.35, friction: 0.2 });
  }
  boardParts.push({ geometry: new THREE.BoxGeometry(C.ICE_HW * 2 + 0.8, 1.2, 0.5), matrix: mat(0, 0.6, C.ICE_S1 + 0.25 - midS), color: 0xff3b30 });
  B.staticBox(C.ICE_HW + 0.4, 0.9, 0.25, C.ICE_S1 + 0.25, 0, 0.9, { material: 'wood', restitution: 0.3, friction: 0.2 });
  const boards = new THREE.Mesh(mergeColored(boardParts), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 })));
  D.add(boards.geometry); for (const p of boardParts) p.geometry.dispose();
  boards.castShadow = true; boards.receiveShadow = true;
  B.place(boards, midS, 0, 0);
  // ---------------------------------------------------------------- stones: decor along the sides + 3 dynamic guards
  const stoneMat = D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.05 }));
  const stoneGeos = [D.add(stoneGeometry(0xff3b30)), D.add(stoneGeometry(0xffcc00))];
  for (let i = 0; i < 12; i++) {
    const sg = i % 2 ? 1 : -1, s = C.ICE_S0 + 40 + Math.floor(i / 2) * 30;
    const m = new THREE.Mesh(stoneGeos[(i >> 1) % 2], stoneMat); m.castShadow = true;
    B.place(m, s, sg * (C.ICE_HW + 3.2), 0.55, i * 0.7);
  }
  const rng = makeRng(`${mode.def?.seed || 1}:curling`);
  const layout = [
    { s: C.HOUSE_S - 24 - rng.next() * 6, lat: (rng.next() - 0.5) * 6, col: 0 },
    { s: C.HOUSE_S - 13 - rng.next() * 4, lat: (rng.next() < 0.5 ? -1 : 1) * (4 + rng.next() * 3), col: 1 },
  ];
  { const a = rng.next() * Math.PI * 2, r = 3 + rng.next() * 4; layout.push({ s: C.HOUSE_S + Math.cos(a) * r, lat: Math.sin(a) * r, col: 0 }); }
  const stones = layout.map((L) => {
    const home = mode.toWorld(L.s, L.lat, 0.12 + 0.56, new THREE.Vector3());
    const body = ctx.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(home.x, home.y, home.z).setCanSleep(true).setAngularDamping(2.5).setLinearDamping(0.05));
    const col = ctx.physics.world.createCollider(RAPIER.ColliderDesc.cylinder(0.55, 1.36).setMass(170).setFriction(0.05).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setRestitution(0.5).setCollisionGroups(DEFAULT_GROUPS.prop), body);
    ctx.physics.register(col, { kind: 'prop', ref: { kind: 'curling-stone' }, material: 'concrete' });
    body.sleep();
    B.trackBody(body);
    const mesh = new THREE.Mesh(stoneGeos[L.col], stoneMat); mesh.castShadow = true; mesh.position.copy(home);
    B.group.add(mesh);
    return { body, mesh, home, hit: false };
  });
  // ---------------------------------------------------------------- brooms (decor + the two sweepers)
  const broomMat = D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }));
  const broomGeo = D.add(broomGeometry(0xff2d92)), broomGeo2 = D.add(broomGeometry(0x00c7be));
  for (let i = 0; i < 6; i++) {
    const sg = i % 2 ? 1 : -1;
    const m = new THREE.Mesh(i % 4 < 2 ? broomGeo : broomGeo2, broomMat); m.scale.setScalar(3.2); m.castShadow = true;
    B.place(m, C.ICE_S0 + 55 + Math.floor(i / 2) * 55, sg * (C.ICE_HW + 1.6), 0, 0);
    m.rotation.z = -sg * 0.32;
  }
  const sweepers = new THREE.Group(); sweepers.visible = false;
  const sw = [new THREE.Mesh(broomGeo, broomMat), new THREE.Mesh(broomGeo2, broomMat)];
  for (const m of sw) { m.castShadow = true; sweepers.add(m); }
  ctx.scene.add(sweepers);
  // ---------------------------------------------------------------- signs
  const sign = mode.makeLabel(['BROOM BROOM', 'CLOSEST TO THE BUTTON'], '#1f6bff', 20);
  B.place(sign.sprite, C.ICE_S1 + 6, 0, 9);
  const hogSign = mode.makeLabel(['HOG LINE'], '#ff3b30', 6);
  B.place(hogSign.sprite, C.HOG_S, -(C.ICE_HW + 3), 3);
  const houseSign = mode.makeLabel(['THE HOUSE'], '#ffcc00', 8);
  B.place(houseSign.sprite, C.HOUSE_S, C.ICE_HW + 4, 4.5);

  const fA = { s: 0, lat: 0 };
  const onIce = (p) => { const f = mode.frameOf(p, fA); return f.s > C.ICE_S0 && f.s < C.ICE_S1 && Math.abs(f.lat) < C.ICE_HW + 0.3 && p.y < 2.2; };
  const st = { landed: false, onIce: false, sweeping: false, sweepT: 0, puffT: 0, minR: 1e9, takeout: false, autoTgt: C.HOUSE_S, autoLat: 0, wig: 0, slideT: 0, hint: false };
  const resetStones = () => {
    for (const s of stones) {
      s.body.setTranslation(s.home, true); s.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      s.body.setLinvel({ x: 0, y: 0, z: 0 }, true); s.body.setAngvel({ x: 0, y: 0, z: 0 }, true); s.body.sleep();
      s.mesh.position.copy(s.home); s.mesh.quaternion.identity(); s.hit = false;
    }
  };
  const finalFrame = (R) => mode.frameOf(R.pos, { s: 0, lat: 0 });

  return {
    reset() {
      Object.assign(st, { landed: false, onIce: false, sweeping: false, sweepT: 0, puffT: 0, minR: 1e9, takeout: false, slideT: 0, hint: false });
      // autoplay: a slightly sloppy "skip" picks where it wants to stop + how it curls
      st.autoTgt = C.HOUSE_S + (Math.random() - 0.5) * 9;
      st.autoLat = (Math.random() - 0.5) * 5;
      sweepers.visible = false;
      resetStones();
    },
    onLaunch() {},
    step(dt, R) {
      const bodies = mode.ragdollBodies();
      if (!st.landed && R.touchdown) {
        st.landed = true;
        if (onIce(R.touchdown)) { mode.flashSmall('ON THE ICE!'); try { ctx.audio.play('whoosh', { position: R.touchdown, volume: 0.8 }); } catch {} }
      }
      if (!st.landed) return;
      st.slideT += dt;
      const sp = Math.hypot(R.vel.x, R.vel.z);
      const f = mode.frameOf(R.pos, fA);
      const r = Math.hypot(f.s - C.HOUSE_S, f.lat);
      if (r < st.minR) st.minR = r;
      st.onIce = onIce(R.pos);
      if (!st.onIce || sp < 0.05) { st.sweeping = false; sweepers.visible = false; return; }
      // sweeping: the local player holds GAS; autoplay sweeps while its no-sweep stopping point is short of its target
      let sweep = heldAction(mode, 'throttle');
      if (mode.autoplay) { const stopS = f.s + (sp * sp) / (2 * C.ICE_DECEL) * (R.vel.x * mode.L.dir.x + R.vel.z * mode.L.dir.z) / Math.max(0.01, sp); sweep = stopS < st.autoTgt && st.slideT > 0.4; }
      if (sweep && !st.hint && !mode.autoplay) { st.hint = true; mode.flashSmall('SWEEP! SWEEP!'); }
      if (!sweep && !st.hint && !mode.autoplay && st.slideT > 0.5 && sp > 6) { st.hint = true; mode.flashSmall('HOLD GAS TO SWEEP!'); }
      st.sweeping = sweep;
      const a = sweep ? C.SWEEP_DECEL : C.ICE_DECEL;
      const k = Math.max(0, sp - a * dt) / sp;
      scaleHorizontal(bodies, k);
      // curl: steering pushes sideways while there is enough speed (autoplay curls toward its chosen line)
      let s = steerInput(mode);
      if (mode.autoplay) s = clamp((st.autoLat - f.lat) * 0.25, -1, 1);
      if (s && sp > 1.5) { const R2 = mode.L.right, cv = s * C.CURL * dt; addVelocity(bodies, R2.x * cv, 0, R2.z * cv); }
      // the body settles into a slide instead of cartwheeling forever on frictionless ice
      for (const b of bodies) { try { const w = b.angvel(); b.setAngvel({ x: w.x * 0.985, y: w.y * 0.97, z: w.z * 0.985 }, true); } catch {} }
      if (sweep) {
        st.sweepT += dt; st.puffT -= dt;
        if (st.puffT <= 0) { st.puffT = 0.12; _v.set(R.pos.x + R.vel.x * 0.12, 0.25, R.pos.z + R.vel.z * 0.12); ctx.fx?.dust?.(_v.clone(), 0.25, '#ffffff'); }
      }
      // stones knocked around: callout once
      if (!st.takeout) for (const sn of stones) {
        if (sn.body.isSleeping()) continue;
        const t = sn.body.translation(); const dx = t.x - sn.home.x, dz = t.z - sn.home.z;
        if (dx * dx + dz * dz > 1.5) { st.takeout = true; mode.flashSmall('TAKE-OUT!'); try { ctx.audio.play('clang', { position: t, volume: 0.8 }); } catch {} break; }
      }
    },
    // the generic "at rest" finish (restT > 1 s) ends a slide; a stuck/slow creep ends here
    done(R) { return st.landed && R.t - R.touchdownT > 1.0 && Math.hypot(R.vel.x, R.vel.z) < 0.35 && R.restT > 0.6; },
    result(R) {
      const f = finalFrame(R);
      const r = Math.hypot(f.s - C.HOUSE_S, f.lat);
      const score = scoreFor(r);
      console.log(`[stunt] curling: stopped s=${f.s.toFixed(1)} lat=${f.lat.toFixed(1)} r=${r.toFixed(2)} sweepT=${st.sweepT.toFixed(1)} -> ${score}`);
      let text, sub;
      const name = ringName(r);
      if (score > 0) {
        text = name === 'BUTTON!' ? 'BUTTON!' : `${name} · ${r.toFixed(1)} M`;
        sub = name === 'BUTTON!' ? 'Dead centre. The broom crew weeps with joy.' : score >= 60 ? 'In the house! Somebody hand this guy a broom.' : 'In the house. Barely. Still counts!';
        if (st.sweepT > 1.5) sub += ' Great sweeping!';
      } else if (Math.abs(f.lat) > C.ICE_HW) { text = 'OFF THE SHEET!'; sub = 'The ice is the shiny part, champ'; }
      else if (f.s < C.HOG_S) { text = 'HOG LINE!'; sub = `Stopped ${Math.max(0, C.HOUSE_S - C.R[0] - f.s).toFixed(0)} m short. Hold GAS to SWEEP!`; }
      else if (f.s < C.HOUSE_S - C.R[0] * 0.7 && Math.abs(f.lat) < C.R[0]) { text = 'TOO LIGHT!'; sub = `${(C.HOUSE_S - C.R[0] - f.s).toFixed(1)} m short of the house. SWEEP harder!`; }
      else if (f.s > C.HOUSE_S + C.R[0]) { text = 'THROUGH THE HOUSE!'; sub = 'Way too much weight. Ease off the gas or launch steeper.'; }
      else { text = 'WIDE!'; sub = `Missed the house by ${(r - C.R[0]).toFixed(1)} m`; }
      return { score, text, sub, landing: { x: R.pos.x, z: R.pos.z }, great: score >= 75 };
    },
    aiAttempt(rng2, skill /* , idx, info: the slide is decided on the ice, run-up variants barely matter */) {
      const sig = 8.5 - skill * 5.5;
      let r = Math.abs(rng2.gauss()) * sig;
      if (rng2.next() < 0.18 - skill * 0.1) r += 8 + rng2.next() * 20; // blunder: through the house / hog line
      const a = rng2.next() * Math.PI * 2;
      return { score: scoreFor(r), s: C.HOUSE_S + Math.cos(a) * r, lat: clamp(Math.sin(a) * r, -C.ICE_HW + 1, C.ICE_HW - 1) };
    },
    // low, flat skip onto the ice (the slide does the rest); the flight cam frames the landing spot
    aimTarget() { return { s: 44 + Math.random() * 18, y: 0.6 }; },
    label() { return `THE HOUSE: ${C.HOUSE_S} M`; },
    liveLabel(R) {
      if (!st.landed) return 'SKIP IT ONTO THE ICE!';
      const f = mode.frameOf(R.pos, fA);
      const r = Math.hypot(f.s - C.HOUSE_S, f.lat);
      if (st.sweeping) return `SWEEP! SWEEP! · ${r.toFixed(1)} M TO THE BUTTON`;
      return `${r.toFixed(1)} M TO THE BUTTON`;
    },
    update(dt) {
      venueCam(mode);
      for (const sn of stones) {
        if (sn.body.isSleeping()) continue;
        const t = sn.body.translation(), q = sn.body.rotation();
        sn.mesh.position.set(t.x, t.y, t.z); sn.mesh.quaternion.set(q.x, q.y, q.z, q.w);
        // granite on pebbled ice: a gentle drag so knocked stones glide and stop (the collider itself is frictionless)
        const v = sn.body.linvel(), sp = Math.hypot(v.x, v.z);
        if (sp > 0.02) { const k = Math.max(0, sp - 2.2 * Math.min(0.05, dt)) / sp; sn.body.setLinvel({ x: v.x * k, y: v.y, z: v.z * k }, true); }
      }
      // sweepers: two brooms scrubbing the ice just ahead of the sliding driver
      const R = mode.R;
      if (st.sweeping && mode.ragdoll && R) {
        sweepers.visible = true;
        st.wig += dt * 13;
        const sp = Math.max(0.01, Math.hypot(R.vel.x, R.vel.z));
        const dx = R.vel.x / sp, dz = R.vel.z / sp, rx = -dz, rz = dx;
        const yaw = Math.atan2(dx, dz);
        for (let i = 0; i < 2; i++) {
          const side = i ? 1 : -1, wig = Math.sin(st.wig + i * Math.PI) * 0.45;
          const ahead = 1.6 + i * 0.7;
          sw[i].position.set(R.pos.x + dx * ahead + rx * (side * 0.7 + wig), 0.12, R.pos.z + dz * ahead + rz * (side * 0.7 + wig));
          sw[i].rotation.set(-0.55, yaw, 0, 'YXZ');
        }
      } else sweepers.visible = false;
    },
    dispose() {
      ctx.scene.remove(sweepers);
      sign.dispose(); hogSign.dispose(); houseSign.dispose();
      B.disposeBase();
    },
  };
}
