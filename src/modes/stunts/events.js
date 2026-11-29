// Stunt event catalog + per-event targets/scoring (owned by MODES agent).
// Each entry: {id, name, desc, unit, variant, aim:{min,max,def}, autoAngle:[lo,hi], hint, create(mode) -> event}
//   optional (FIX-STUNTFLOW, all backward compatible — omit them and you get the defaults):
//     format: {type:'best'|'sum'|'bowling', rounds|frames, noun, tiebreak}  scoring series (./format.js; default best of 3)
//     runways: ['straight','scurve','obstacles']   run-up variants this event allows (default all three, seeded per event)
//     barrier: false                               no crash barrier on the lip (default: the "stopräcke" is there)
//     crashAngle: deg, crashSpeedK: 0..1           how the barrier throws the driver (default 24 deg, 0.8 x release speed)
// event = { reset(attemptIdx, shot), onLaunch(), step(dt, R), done(R) -> bool, result(R) -> {score, text, sub, landing:{x,z}, great},
//           aiAttempt(rng, skill, idx, info) -> {score, s, lat}, label?(), update(dt), dispose() }
//   shot (reset)  = {round, ball, fresh, standing, fill, label, tb?}: which shot of the series this is (bowling: fresh =
//                   full rack, else only the pins left standing; tb = tie-break round). Events that don't care ignore it.
//   info (aiAttempt) = shot info + {runway, runwayK (CPU speed factor of the run-up variant, <= 1), nudge: true}
//   The mid-air hop (StuntMode._nudge, +3.5 m/s up, 2 per flight) and the crash barrier need nothing from events.
// R (ragdoll tracking, updated by StuntMode every fixed step): {pos, vel, prev, t, touchdown: Vector3|null, touchdownT, restT}
// Landing frame helpers on mode: mode.toWorld(s, lat, y, out) / mode.frameOf(pos) -> {s, lat}   (s = distance from ramp lip)
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../../physics/physics.js';
import { Disposer, canvasTexture, drawSignText, mergeColored, mat } from './art.js';
import { createCurling } from './ev_curling.js';
import { createFieldGoal } from './ev_fieldgoal.js';
import { createRingOfFire } from './ev_ringoffire.js';
import { createSkiJump } from './ev_skijump.js';

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------------------------------------------------------------------------- shared helpers
function baseEvent(mode) {
  const D = new Disposer();
  const group = new THREE.Group();
  mode.ctx.scene.add(group);
  const fixed = mode.ctx.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  return {
    D, group, fixed,
    yaw: Math.atan2(mode.L.dir.x, mode.L.dir.z),
    staticBox(hx, hy, hz, s, lat, y, { body = fixed, material = 'concrete', friction = 0.7, restitution = 0.1, local = false } = {}) {
      const p = local ? _v.set(lat, y, s) : mode.toWorld(s, lat, y, _v);
      _q.setFromAxisAngle(_Y, local ? 0 : this.yaw);
      const cd = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(p.x, p.y, p.z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w })
        .setFriction(friction).setRestitution(restitution).setCollisionGroups(DEFAULT_GROUPS.static);
      const c = mode.ctx.physics.world.createCollider(cd, body);
      mode.ctx.physics.register(c, { kind: 'static', material, surface: 'asphalt' });
      return c;
    },
    place(obj, s, lat, y, extraYaw = 0) { mode.toWorld(s, lat, y, obj.position); obj.rotation.set(0, this.yaw + extraYaw, 0); group.add(obj); return obj; },
    disposeBase() {
      mode.ctx.scene.remove(group);
      try { mode.ctx.physics.removeBody(fixed); } catch {}
      D.dispose();
    },
  };
}

function landingOf(R) {
  const p = R.touchdown || R.pos;
  return { x: p.x, z: p.z };
}

// ---------------------------------------------------------------------------- AIR MAIL (long jump)
function createLongJump(mode) {
  const B = baseEvent(mode);
  return {
    reset() {}, onLaunch() {}, step() {},
    done(R) { return !!R.touchdown && R.t - R.touchdownT > 2.4; },
    result(R) {
      const p = R.touchdown || R.pos;
      const d = Math.max(0, mode.frameOf(p).s);
      const score = Math.round(d * 10) / 10;
      return { score, text: `${score.toFixed(1)} M`, sub: d > 120 ? 'POSTAGE PAID!' : d > 95 ? 'Special delivery!' : d > 60 ? 'Return to sender' : 'Insufficient postage', landing: landingOf(R), great: d > 100 };
    },
    liveLabel(R) { const d = Math.max(0, mode.frameOf(R.touchdown || R.pos).s); return R.touchdown ? `LANDED ${d.toFixed(1)} M` : `${d.toFixed(1)} M`; },
    aiAttempt(rng, skill, idx, info) {
      // (no nitro in stunts since 2026-11-28: launches depend on the car's own speed, ~85-135 m typical for a human;
      //  FIX-STUNTFLOW: + up to ~10 m from mid-air hops, x runwayK for S-curve / obstacle run-ups)
      const k = info && info.runwayK ? info.runwayK : 1;
      const d = clamp((85 + skill * 55 + rng.gauss() * 12) * k + (info && info.nudge ? skill * 10 : 0), 30, 168);
      return { score: Math.round(d * 10) / 10, s: d, lat: rng.gauss() * 8 };
    },
    update() {},
    dispose() { B.disposeBase(); },
  };
}

// ---------------------------------------------------------------------------- SKY SCRAPER (high jump bar between two towers)
function createHighJump(mode) {
  const B = baseEvent(mode);
  const S_BAR = 62, HALF_W = 15, TOWER_H = 60, BAR_MAX = 55;
  const st = { barH: 12, crossed: null, cleared: false };
  const fa = { s: 0, lat: 0 }, fb = { s: 0, lat: 0 };
  const towerTex = canvasTexture(128, 768, (g, w, h) => {
    const floors = TOWER_H / 5;
    for (let i = 0; i < floors; i++) {
      const y = h - (i + 1) * (h / floors);
      g.fillStyle = i % 2 ? '#7fb8ff' : '#a9d0ff'; g.fillRect(0, y, w, h / floors);
      g.fillStyle = '#ffffff'; g.fillRect(0, y, w, 4);
      g.fillStyle = 'rgba(255,255,255,0.55)';
      for (let x = 8; x < w - 10; x += 22) g.fillRect(x, y + 30, 12, 18);
      drawSignText(g, `${(i + 1) * 5}M`, w / 2, y + 16, 24, { fill: '#ffcc00', stroke: '#16163a', shadow: null, italic: false });
    }
  }, { disposer: B.D });
  const towerMat = B.D.add(new THREE.MeshStandardMaterial({ map: towerTex, roughness: 0.4, metalness: 0.2 }));
  const towerGeo = B.D.add(new THREE.BoxGeometry(6, TOWER_H, 6));
  const capMats = [B.D.add(new THREE.MeshStandardMaterial({ color: 0xffcc00, roughness: 0.5 })), B.D.add(new THREE.MeshStandardMaterial({ color: 0xff3b30, roughness: 0.5 }))];
  const capGeo = B.D.add(new THREE.ConeGeometry(4.2, 6, 4));
  for (const side of [-1, 1]) {
    const m = new THREE.Mesh(towerGeo, towerMat); m.castShadow = true; m.receiveShadow = true;
    B.place(m, S_BAR, side * (HALF_W + 3), TOWER_H / 2);
    B.staticBox(3, TOWER_H / 2, 3, S_BAR, side * (HALF_W + 3), TOWER_H / 2);
    const cap = new THREE.Mesh(capGeo, capMats[side > 0 ? 1 : 0]); cap.castShadow = true;
    B.place(cap, S_BAR, side * (HALF_W + 3), TOWER_H + 3, Math.PI / 4);
  }
  // pegs live on their own fixed body (moved per attempt); the dynamic crossbar rests on them and falls when hit
  const pegBody = mode.ctx.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  for (const side of [-1, 1]) B.staticBox(0.6, 0.15, 0.6, 0, side * (HALF_W - 0.5), 0, { body: pegBody, material: 'metal', local: true });
  const barTex = canvasTexture(256, 16, (g, w, h) => { for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#ff3b30'; g.fillRect(i * 32, 0, 32, h); } }, { disposer: B.D });
  const barGeo = B.D.add(new THREE.CylinderGeometry(0.35, 0.35, HALF_W * 2 - 0.4, 12)); barGeo.rotateZ(Math.PI / 2);
  const barMesh = new THREE.Mesh(barGeo, B.D.add(new THREE.MeshStandardMaterial({ map: barTex, roughness: 0.4, emissive: 0x331100 })));
  barMesh.castShadow = true;
  B.group.add(barMesh);
  const barBody = mode.ctx.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCanSleep(true));
  const barCol = mode.ctx.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(HALF_W - 0.2, 0.32, 0.32).setMass(40).setFriction(0.5).setCollisionGroups(DEFAULT_GROUPS.prop), barBody);
  mode.ctx.physics.register(barCol, { kind: 'prop', ref: { kind: 'stunt-bar' }, material: 'metal' });
  let label = null;
  const setLabel = () => {
    if (label) { B.group.remove(label.sprite); label.dispose(); }
    label = mode.makeLabel([`BAR ${st.barH.toFixed(1)} M`], '#ffcc00', 9);
    B.place(label.sprite, S_BAR, 0, st.barH + 3.4);
  };
  const placeBar = () => {
    const p = mode.toWorld(S_BAR, 0, st.barH, _v);
    _q.setFromAxisAngle(_Y, B.yaw);
    pegBody.setTranslation({ x: p.x, y: st.barH - 0.47, z: p.z }, true);
    pegBody.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
    barBody.setTranslation({ x: p.x, y: st.barH, z: p.z }, true);
    barBody.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
    barBody.setLinvel({ x: 0, y: 0, z: 0 }, true); barBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    barBody.sleep();
    setLabel();
  };
  placeBar();
  return {
    reset() { st.crossed = null; st.cleared = false; placeBar(); },
    onLaunch() {},
    step(dt, R) {
      if (st.crossed) return;
      const a = mode.frameOf(R.prev, fa), b = mode.frameOf(R.pos, fb);
      if (a.s < S_BAR && b.s >= S_BAR) {
        const f = (S_BAR - a.s) / Math.max(1e-4, b.s - a.s);
        const y = R.prev.y + (R.pos.y - R.prev.y) * f, lat = a.lat + (b.lat - a.lat) * f;
        st.crossed = { y, lat };
        st.cleared = y > st.barH + 0.3 && Math.abs(lat) < HALF_W - 0.5;
        if (st.cleared) { mode.cheer(); mode.ctx.fx?.confetti?.(mode.toWorld(S_BAR, lat, y, new THREE.Vector3())); mode.flashSmall('OVER THE TOP!'); }
      }
    },
    done(R) { return (!!st.crossed && !!R.touchdown && R.t - R.touchdownT > 1.5) || (!!R.touchdown && R.t - R.touchdownT > 2.5); },
    result(R) {
      const c = st.crossed;
      let score = 0, text, sub;
      if (!c) { text = 'SHORT!'; sub = `Didn't reach the towers`; }
      else if (Math.abs(c.lat) >= HALF_W - 0.5) { text = 'WIDE!'; sub = 'Missed the goalposts, champ'; }
      else if (!st.cleared) { text = 'BONK!'; sub = `Under the bar by ${(st.barH - c.y).toFixed(1)} m`; }
      else {
        score = Math.round(c.y * 10) / 10;
        text = `${score.toFixed(1)} M`; sub = c.y > 35 ? 'Penthouse level!' : 'Cleared it! Bar goes up.';
        st.barH = Math.min(BAR_MAX, Math.round((c.y + 1.5) * 2) / 2);
      }
      return { score, text, sub, landing: landingOf(R), great: score > 30 };
    },
    aiAttempt(rng, skill, idx, info) {
      if (rng.next() > 0.45 + skill * 0.35) return { score: 0, s: S_BAR - rng.range(5, 25), lat: rng.gauss() * 6 };
      const h = clamp(14 + skill * 24 + rng.gauss() * 5 + (info && info.nudge ? skill * 3 : 0), 12.5, 52);
      return { score: Math.round(h * 10) / 10, s: S_BAR + rng.range(10, 45), lat: rng.gauss() * 6 };
    },
    label() { return `BAR ${st.barH.toFixed(1)} M`; },
    liveLabel() { return st.crossed ? (st.cleared ? `CLEARED ${st.crossed.y.toFixed(1)} M!` : 'BONK!') : null; },
    aimTarget() { return { s: S_BAR, y: st.barH + 3.4 + Math.random() * 14 }; },
    update() {
      const t = barBody.translation(), r = barBody.rotation();
      barMesh.position.set(t.x, t.y, t.z); barMesh.quaternion.set(r.x, r.y, r.z, r.w);
    },
    dispose() {
      if (label) label.dispose();
      try { mode.ctx.physics.removeBody(barBody); mode.ctx.physics.removeBody(pegBody); } catch {}
      B.disposeBase();
    },
  };
}

// ---------------------------------------------------------------------------- STRIKE KING (bowling)
function pinGeometry(H) {
  const prof = [[0, 0], [0.17, 0], [0.21, 0.05], [0.245, 0.18], [0.25, 0.3], [0.22, 0.43], [0.15, 0.56], [0.11, 0.65], [0.115, 0.74], [0.135, 0.84], [0.12, 0.94], [0.06, 0.995], [0, 1]];
  const pts = prof.map(([r, y]) => new THREE.Vector2(r * H * 0.9, y * H));
  const g = new THREE.LatheGeometry(pts, 14);
  g.translate(0, -H / 2, 0);
  return g;
}

function createBowling(mode) {
  const B = baseEvent(mode);
  const S_PINS = 86, H = 3.8, SP = 2.9;
  const laneTex = canvasTexture(128, 512, (g, w, h) => {
    for (let x = 0; x < w; x += 8) { g.fillStyle = (x / 8) % 2 ? '#e8b878' : '#dcaa68'; g.fillRect(x, 0, 8, h); }
    g.fillStyle = '#c0102a';
    for (let i = 0; i < 5; i++) { const x = 20 + i * 22, y = 300 + Math.abs(2 - i) * 18; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 7, y + 22); g.lineTo(x - 7, y + 22); g.fill(); }
  }, { disposer: B.D });
  const laneLen = 60, laneW = 16, laneS = S_PINS - laneLen / 2 + 8;
  const lane = new THREE.Mesh(B.D.add(new THREE.BoxGeometry(laneW, 0.12, laneLen)), B.D.add(new THREE.MeshStandardMaterial({ map: laneTex, roughness: 0.25, metalness: 0.05 })));
  lane.receiveShadow = true;
  B.place(lane, laneS, 0, 0.06);
  B.staticBox(laneW / 2, 0.06, laneLen / 2, laneS, 0, 0.06, { friction: 0.08, material: 'wood' });
  const gutterParts = [];
  for (const side of [-1, 1]) gutterParts.push({ geometry: new THREE.BoxGeometry(1.2, 0.5, laneLen), matrix: mat(side * (laneW / 2 + 0.6), 0.25, 0), color: 0x2b2f55 });
  gutterParts.push({ geometry: new THREE.BoxGeometry(laneW + 2.4, 5, 1), matrix: mat(0, 2.5, S_PINS + 12 - laneS), color: 0x16163a });
  const gutters = new THREE.Mesh(mergeColored(gutterParts), B.D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 })));
  B.D.add(gutters.geometry); gutters.castShadow = true;
  B.place(gutters, laneS, 0, 0);
  B.staticBox(laneW / 2 + 1.2, 2.5, 0.5, S_PINS + 12, 0, 2.5, { material: 'wood', restitution: 0.3 });
  const sign = mode.makeLabel(['STRIKE KING'], '#ff3b30', 14);
  B.place(sign.sprite, S_PINS + 12, 0, 8);
  const pinTex = canvasTexture(16, 128, (g, w, h) => { g.fillStyle = '#fbfbf5'; g.fillRect(0, 0, w, h); g.fillStyle = '#e0202a'; g.fillRect(0, h * 0.27, w, h * 0.04); g.fillRect(0, h * 0.33, w, h * 0.04); }, { disposer: B.D });
  const pinGeo = B.D.add(pinGeometry(H));
  const pinMat = B.D.add(new THREE.MeshStandardMaterial({ map: pinTex, roughness: 0.3 }));
  const pins = [];
  let k = 0;
  for (let row = 0; row < 4; row++) {
    for (let i = 0; i <= row; i++) {
      const s = S_PINS + row * SP * 0.87, lat = (i - row / 2) * SP;
      const home = mode.toWorld(s, lat, H / 2 + 0.13, new THREE.Vector3());
      const body = mode.ctx.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(home.x, home.y, home.z).setCanSleep(true).setAngularDamping(0.3));
      const col = mode.ctx.physics.world.createCollider(RAPIER.ColliderDesc.cylinder(H / 2, 0.62).setMass(16).setFriction(0.45).setRestitution(0.45).setCollisionGroups(DEFAULT_GROUPS.prop), body);
      mode.ctx.physics.register(col, { kind: 'prop', ref: { kind: 'pin', index: k++ }, material: 'wood' });
      body.sleep();
      const mesh = new THREE.Mesh(pinGeo, pinMat); mesh.castShadow = true; mesh.position.copy(home);
      B.group.add(mesh);
      pins.push({ body, mesh, home, down: false, active: true });
    }
  }
  // FIX-STUNTFLOW frames: knocked pins are swept away before the 2nd ball of a frame (only `active` pins count)
  const setActive = (p, on) => {
    p.active = on; p.mesh.visible = on;
    try { if (typeof p.body.setEnabled === 'function') p.body.setEnabled(on); else if (!on) p.body.setTranslation({ x: p.home.x, y: -400, z: p.home.z }, true); } catch {}
  };
  const countDown = () => {
    let n = 0;
    for (const p of pins) {
      if (!p.active) continue;
      const t = p.body.translation(), r = p.body.rotation();
      const up = 1 - 2 * (r.x * r.x + r.z * r.z);
      const dx = t.x - p.home.x, dz = t.z - p.home.z;
      p.down = up < 0.8 || dx * dx + dz * dz > 1.8 * 1.8 || t.y < p.home.y - 1;
      if (p.down) n++;
    }
    return n;
  };
  const pinsMoving = () => { for (const p of pins) { if (!p.active || p.body.isSleeping()) continue; const v = p.body.linvel(); if (v.x * v.x + v.y * v.y + v.z * v.z > 0.3) return true; } return false; };
  let standing = 10;
  return {
    reset(idx, shot) {
      // fresh rack (1st ball of a frame, tie-breaks, fill balls after a strike/spare) or only the pins left standing
      const fresh = !shot || shot.fresh !== false;
      for (const p of pins) {
        if (fresh) setActive(p, true);
        else if (p.down) setActive(p, false);
        if (!p.active) { p.down = false; continue; }
        p.body.setTranslation(p.home, true); p.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        p.body.setLinvel({ x: 0, y: 0, z: 0 }, true); p.body.setAngvel({ x: 0, y: 0, z: 0 }, true); p.body.sleep(); p.down = false;
        p.mesh.position.copy(p.home); p.mesh.quaternion.identity();
      }
      standing = pins.filter((p) => p.active).length;
    },
    onLaunch() {}, step() {},
    done(R) {
      if (!R.touchdown) return false;
      const since = R.t - R.touchdownT;
      return (since > 2.5 && R.restT > 0.6 && !pinsMoving()) || since > 7;
    },
    result(R) {
      // FIX-STUNTFLOW: real ten-pin scoring over frames (format 'bowling'): a shot = the pins this ball knocked down.
      // StuntMode turns a full rack into "STRIKE!" and cleared leftovers into "SPARE!".
      const n = countDown();
      const all = n === standing && standing > 0;
      const text = n === 0 ? 'GUTTER BALL!' : all && standing < 10 ? 'CLEANED UP!' : `${n} PIN${n > 1 ? 'S' : ''}`;
      const sub = n === 0 ? 'The pins are laughing at you' : n >= 7 ? 'So close to royalty' : standing - n > 0 ? `${standing - n} still standing` : 'Rack cleared';
      return { score: n, text, sub, landing: landingOf(R), great: all && n >= 3 };
    },
    aiAttempt(rng, skill, idx, info) {
      const up = info && info.standing !== undefined ? info.standing : 10;
      const fresh = !info || info.fresh !== false;
      const n = fresh ? clamp(Math.round(skill * 9.6 + rng.gauss() * 3.2), 0, 10) : clamp(Math.round(up * (0.35 + skill * 0.6) + rng.gauss() * 1.6), 0, up);
      return { score: Math.min(up, n), s: S_PINS + rng.gauss() * 6, lat: rng.gauss() * 4 };
    },
    aimTarget() { return { s: S_PINS - 1.5, y: 2.2 }; },
    liveLabel(R) { if (!R.touchdown) return null; const n = countDown(); return n ? `PINS DOWN: ${n}` : 'ROLLING...'; },
    update() {
      for (const p of pins) {
        if (!p.active || p.body.isSleeping()) continue;
        const t = p.body.translation(), r = p.body.rotation();
        p.mesh.position.set(t.x, t.y, t.z); p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      }
    },
    dispose() {
      sign.dispose();
      for (const p of pins) { try { mode.ctx.physics.removeBody(p.body); } catch {} }
      B.disposeBase();
    },
  };
}

// ---------------------------------------------------------------------------- BULLSEYE BLAST (darts)
const DART_ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const DART_R = { bull: 1.5, outerBull: 3.2, trebleIn: 8.4, trebleOut: 10.0, doubleIn: 14.2, doubleOut: 15.8, board: 19 };

function dartScore(ds, dl) {
  const r = Math.hypot(ds, dl);
  if (r <= DART_R.bull) return { score: 50, label: 'BULLSEYE!' };
  if (r <= DART_R.outerBull) return { score: 25, label: 'OUTER BULL' };
  if (r > DART_R.doubleOut) return { score: 0, label: 'MISSED THE BOARD' };
  let a = Math.atan2(dl, ds); // clockwise from "top" (far end); right of the runway = clockwise
  if (a < 0) a += Math.PI * 2;
  const idx = Math.floor(((a + Math.PI / 20) % (Math.PI * 2)) / (Math.PI / 10)) % 20;
  const n = DART_ORDER[idx];
  if (r >= DART_R.trebleIn && r <= DART_R.trebleOut) return { score: n * 3, label: `TREBLE ${n}` };
  if (r >= DART_R.doubleIn) return { score: n * 2, label: `DOUBLE ${n}` };
  return { score: n, label: `${n}` };
}

function createDarts(mode) {
  const B = baseEvent(mode);
  // FIX-EJECTSTUNTS: the board now leans back at TILT facing the runway (was flat on the grass: invisible from the run-up,
  // and you scored wherever you happened to land). The driver flies INTO it; the hit point on the board face scores and
  // he sticks in the cork. Aim higher = hit higher on the board.
  const S_C = 84, TILT = 28 * Math.PI / 180, ct = Math.cos(TILT), stt = Math.sin(TILT);
  const Y_C = DART_R.board * stt + 0.4;                   // bottom rim just above the grass
  const toBoard = (p, out) => { const f = mode.frameOf(p); const ds = f.s - S_C, dy = p.y - Y_C; out.v = ds * ct + dy * stt; out.u = f.lat; out.n = -ds * stt + dy * ct; return out; };
  const tex = canvasTexture(1024, 1024, (g, w, h) => {
    const cx = w / 2, cy = h / 2, k = (w / 2) / DART_R.board;
    g.fillStyle = '#16163a'; g.beginPath(); g.arc(cx, cy, w / 2, 0, Math.PI * 2); g.fill();
    const ring = (r0, r1, colA, colB) => {
      for (let i = 0; i < 20; i++) {
        const a0 = (i * 18 - 9) * Math.PI / 180 - Math.PI / 2, a1 = a0 + Math.PI / 10;
        g.fillStyle = i % 2 ? colB : colA;
        g.beginPath(); g.arc(cx, cy, r1 * k, a0, a1); g.arc(cx, cy, r0 * k, a1, a0, true); g.closePath(); g.fill();
      }
    };
    ring(DART_R.outerBull, DART_R.doubleOut, '#151515', '#f4e6c4');
    ring(DART_R.trebleIn, DART_R.trebleOut, '#e0202a', '#1f9e3c');
    ring(DART_R.doubleIn, DART_R.doubleOut, '#e0202a', '#1f9e3c');
    g.fillStyle = '#1f9e3c'; g.beginPath(); g.arc(cx, cy, DART_R.outerBull * k, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#e0202a'; g.beginPath(); g.arc(cx, cy, DART_R.bull * k, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#c8c8d0'; g.lineWidth = 3;
    for (const r of [DART_R.outerBull, DART_R.trebleIn, DART_R.trebleOut, DART_R.doubleIn, DART_R.doubleOut]) { g.beginPath(); g.arc(cx, cy, r * k, 0, Math.PI * 2); g.stroke(); }
    for (let i = 0; i < 20; i++) {
      const a = (i * 18 - 9) * Math.PI / 180 - Math.PI / 2;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * DART_R.outerBull * k, cy + Math.sin(a) * DART_R.outerBull * k); g.lineTo(cx + Math.cos(a) * DART_R.doubleOut * k, cy + Math.sin(a) * DART_R.doubleOut * k); g.stroke();
      const am = i * 18 * Math.PI / 180 - Math.PI / 2, rn = (DART_R.doubleOut + DART_R.board) / 2 * k;
      g.save(); g.translate(cx + Math.cos(am) * rn, cy + Math.sin(am) * rn); g.rotate(am + Math.PI / 2);
      drawSignText(g, String(DART_ORDER[i]), 0, 0, 58, { fill: '#ffffff', stroke: '#000000', shadow: null, italic: false });
      g.restore();
    }
  }, { disposer: B.D });
  // board: a disc on an easel, its face (texture "up" = far end) tilted up toward the runway
  const pivot = new THREE.Group();
  const geo = B.D.add(new THREE.CircleGeometry(DART_R.board, 80)); geo.rotateX(-Math.PI / 2);
  const board = new THREE.Mesh(geo, B.D.add(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 })));
  board.rotation.y = Math.PI; board.position.y = 0.32; board.receiveShadow = true;
  pivot.add(board);
  const rimGeo = B.D.add(new THREE.CylinderGeometry(DART_R.board + 0.6, DART_R.board + 0.6, 0.6, 64, 1, true));
  const rimMat = B.D.add(new THREE.MeshStandardMaterial({ color: 0x2a3a8a, roughness: 0.5, metalness: 0.3, side: THREE.DoubleSide }));
  const rim = new THREE.Mesh(rimGeo, rimMat); rim.position.y = 0.05; rim.castShadow = true; pivot.add(rim);
  const back = new THREE.Mesh(B.D.add(new THREE.CircleGeometry(DART_R.board + 0.6, 48)), rimMat);
  back.rotation.x = Math.PI / 2; back.position.y = -0.26; pivot.add(back);
  B.place(pivot, S_C, 0, Y_C);
  pivot.rotation.order = 'YXZ'; pivot.rotation.x = -TILT; // -X tilt raises the far (downfield) edge: the face looks at the runway
  // easel legs behind the board
  const legGeo = B.D.add(new THREE.BoxGeometry(1.2, 1, 1.2)), legMat = B.D.add(new THREE.MeshStandardMaterial({ color: 0xffcc00, roughness: 0.5 }));
  for (const sg of [-1, 1]) {
    const topS = S_C + DART_R.board * 0.55 * ct, topY = Y_C + DART_R.board * 0.55 * stt, footS = topS + 9;
    const len = Math.hypot(footS - topS, topY);
    const leg = new THREE.Mesh(legGeo, legMat); leg.scale.set(1, len, 1); leg.castShadow = true;
    B.place(leg, (topS + footS) / 2, sg * DART_R.board * 0.55, topY / 2);
    leg.rotation.order = 'YXZ'; leg.rotation.x = -Math.atan2(footS - topS, topY);
  }
  // collider: a thin disc (cylinder) with its axis along the board normal; cork-ish friction so the dart sticks
  {
    const c = mode.toWorld(S_C, 0, Y_C, new THREE.Vector3());
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-TILT, B.yaw, 0, 'YXZ'));
    const cd = RAPIER.ColliderDesc.cylinder(0.3, DART_R.board + 0.6).setTranslation(c.x, c.y, c.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setFriction(1.2).setRestitution(0.02).setCollisionGroups(DEFAULT_GROUPS.static);
    const col = mode.ctx.physics.world.createCollider(cd, B.fixed);
    mode.ctx.physics.register(col, { kind: 'static', material: 'wood', surface: 'asphalt' });
  }
  const sign = mode.makeLabel(['BULLSEYE BLAST'], '#1f9e3c', 16);
  B.place(sign.sprite, S_C + DART_R.board * ct + 4, 0, Y_C + DART_R.board * stt + 6);
  const st = { stuck: false, stickT: 0, hit: null, bd: { u: 0, v: 0, n: 0 } };
  const scoreHit = () => (st.hit ? dartScore(st.hit.v, st.hit.u) : { score: 0, label: 'MISSED THE BOARD' });
  return {
    reset() { st.stuck = false; st.stickT = 0; st.hit = null; }, onLaunch() {},
    step(dt, R) {
      if (!st.hit && !R.touchdown) {
        // first contact with the board face (COM within ~1.3 m of the plane, inside the disc)
        const b = toBoard(R.pos, st.bd);
        if (Math.abs(b.n) < 1.3 && Math.hypot(b.u, b.v) < DART_R.board + 0.8 && R.t > 0.3) {
          st.hit = { u: b.u, v: b.v };
          if (Math.hypot(b.u, b.v) <= DART_R.doubleOut + 0.6) {
            st.stuck = true; st.stickT = 0;
            mode.flashSmall('THUNK!');
            try { mode.ctx.audio.play('thump', { position: R.pos, volume: 1 }); mode.ctx.audio.play('wood', { position: R.pos, volume: 0.8 }); } catch {}
            mode.ctx.fx?.dust?.(R.pos.clone(), 0.5, '#f4e6c4');
            if (dartScore(b.v, b.u).score >= 50) { mode.cheer(); mode.ctx.fx?.confetti?.(R.pos.clone()); }
          }
        }
      }
      if (st.stuck) {
        st.stickT += dt;
        // stuck in the cork: kill the motion (gravity included) so the dart stays where it hit
        if (st.stickT < 2.5) for (const b of mode.ragdollBodies()) { try { const v = b.linvel(); b.setLinvel({ x: v.x * 0.35, y: v.y * 0.35 + 0.18, z: v.z * 0.35 }, true); } catch {} }
      }
    },
    done(R) { return (st.stuck && st.stickT > 2.0) || (!!R.touchdown && R.t - R.touchdownT > 2.0); },
    result(R) {
      const d = scoreHit();
      const p = R.touchdown || R.pos;
      const sub = d.score >= 50 ? 'Pub legend status!' : d.score >= 40 ? 'Treble trouble!' : d.score ? `${d.score} points` : st.hit ? 'Off the edge of the board' : 'The board is the big round thing, champ';
      return { score: d.score, text: d.score ? d.label : 'MISS!', sub, landing: { x: p.x, z: p.z }, great: d.score >= 40 };
    },
    aiAttempt(rng, skill) {
      const sig = 9.5 - skill * 6; // (FIX-STUNTFLOW: hops let humans correct the line a little)
      const ds = rng.gauss() * sig, dl = rng.gauss() * sig;
      return { score: dartScore(ds, dl).score, s: S_C + ds * ct, lat: dl };
    },
    aimTarget() { const v = (Math.random() - 0.5) * 6; return { s: S_C + v * ct, y: Y_C + v * stt }; },
    liveLabel() { if (!st.hit) return null; const d = scoreHit(); return d.score ? d.label : 'MISS!'; },
    update() {},
    dispose() { sign.dispose(); B.disposeBase(); },
  };
}

// ---------------------------------------------------------------------------- SLAM DUNK (hoops)
function createHoops(mode) {
  const B = baseEvent(mode);
  const S_H = 88, RIM_Y = 9, RIM_R = 4.5, BALLS = 24;
  const st = { dunk: false, dunkD: 0, minD: 1e9, rimHit: false };
  const center = mode.toWorld(S_H, 0, RIM_Y, new THREE.Vector3());
  const rim = new THREE.Mesh(B.D.add(new THREE.TorusGeometry(RIM_R, 0.22, 8, 40)), B.D.add(new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.35, metalness: 0.5, emissive: 0x401800 })));
  rim.rotation.x = Math.PI / 2; rim.position.copy(center); rim.castShadow = true; B.group.add(rim);
  for (let i = 0; i < BALLS; i++) {
    const a = i / BALLS * Math.PI * 2;
    const cd = RAPIER.ColliderDesc.ball(0.24).setTranslation(center.x + Math.cos(a) * RIM_R, RIM_Y, center.z + Math.sin(a) * RIM_R).setRestitution(0.4).setCollisionGroups(DEFAULT_GROUPS.static);
    const c = mode.ctx.physics.world.createCollider(cd, B.fixed);
    mode.ctx.physics.register(c, { kind: 'static', material: 'metal' });
  }
  const netGeo = B.D.add(new THREE.CylinderGeometry(RIM_R, RIM_R * 0.62, 3.6, 16, 4, true));
  const net = new THREE.Mesh(netGeo, B.D.add(new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.85 })));
  net.position.set(center.x, RIM_Y - 1.8, center.z); B.group.add(net);
  const bbTex = canvasTexture(512, 320, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#ff3b30'; g.lineWidth = 18; g.strokeRect(9, 9, w - 18, h - 18);
    g.lineWidth = 12; g.strokeRect(w / 2 - 80, h - 150, 160, 110);
    drawSignText(g, 'SLAM DUNK', w / 2, 70, 64, { fill: '#ffcc00', stroke: '#16163a', shadow: '#ff3b30' });
  }, { disposer: B.D });
  const grey = B.D.add(new THREE.MeshStandardMaterial({ color: 0xdddddd })), face = B.D.add(new THREE.MeshStandardMaterial({ map: bbTex, roughness: 0.3, emissive: 0xffffff, emissiveMap: bbTex, emissiveIntensity: 0.45 }));
  const bb = new THREE.Mesh(B.D.add(new THREE.BoxGeometry(14, 8.5, 0.5)), [grey, grey, grey, grey, face, face]);
  bb.castShadow = true;
  B.place(bb, S_H + RIM_R + 0.9, 0, RIM_Y + 3.2, Math.PI);
  B.staticBox(7, 4.25, 0.25, S_H + RIM_R + 0.9, 0, RIM_Y + 3.2, { material: 'wood', restitution: 0.5 });
  const pole = new THREE.Mesh(B.D.add(new THREE.CylinderGeometry(0.6, 0.8, RIM_Y + 7, 10)), B.D.add(new THREE.MeshStandardMaterial({ color: 0x1e5fd4, roughness: 0.5, metalness: 0.4 })));
  pole.castShadow = true;
  B.place(pole, S_H + RIM_R + 3.5, 0, (RIM_Y + 7) / 2);
  B.staticBox(0.7, (RIM_Y + 7) / 2, 0.7, S_H + RIM_R + 3.5, 0, (RIM_Y + 7) / 2, { material: 'metal' });
  const courtTex = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#ff9a3c'; g.beginPath(); g.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = 8; g.beginPath(); g.arc(w / 2, h / 2, w / 2 - 6, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(w / 2, h / 2, w / 5, 0, Math.PI * 2); g.stroke();
  }, { disposer: B.D });
  const courtGeo = B.D.add(new THREE.CircleGeometry(14, 48)); courtGeo.rotateX(-Math.PI / 2);
  const court = new THREE.Mesh(courtGeo, B.D.add(new THREE.MeshStandardMaterial({ map: courtTex, transparent: true, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 })));
  B.place(court, S_H, 0, 0.04);
  return {
    reset() { st.dunk = false; st.minD = 1e9; st.rimHit = false; },
    onLaunch() {},
    step(dt, R) {
      const dx = R.pos.x - center.x, dy = R.pos.y - center.y, dz = R.pos.z - center.z;
      const d3 = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d3 < st.minD) st.minD = d3;
      if (Math.abs(Math.hypot(dx, dz) - RIM_R) < 0.8 && Math.abs(dy) < 0.8) st.rimHit = true;
      if (!st.dunk && R.prev.y >= RIM_Y && R.pos.y < RIM_Y) {
        const f = (R.prev.y - RIM_Y) / Math.max(1e-4, R.prev.y - R.pos.y);
        const x = R.prev.x + (R.pos.x - R.prev.x) * f, z = R.prev.z + (R.pos.z - R.prev.z) * f;
        const hd = Math.hypot(x - center.x, z - center.z);
        if (hd < RIM_R - 0.2) {
          st.dunk = true; st.dunkD = hd;
          mode.cheer(); mode.ctx.fx?.confetti?.(center.clone());
          mode.flashSmall('SWOOSH!');
        }
      }
    },
    done(R) { return (st.dunk && !!R.touchdown && R.t - R.touchdownT > 1.2) || (!!R.touchdown && R.t - R.touchdownT > 2.5); },
    result(R) {
      if (st.dunk) {
        const swish = st.dunkD < RIM_R * 0.4 && !st.rimHit;
        const score = 100 + Math.round((1 - st.dunkD / RIM_R) * 50) + (swish ? 25 : 0);
        return { score, text: swish ? 'NOTHING BUT NET!' : 'SLAM DUNK!', sub: st.rimHit ? 'Off the rim and in!' : `${score} points`, landing: landingOf(R), great: true };
      }
      const score = Math.max(0, Math.round(40 - st.minD * 2.5));
      return { score, text: 'AIR BALL!', sub: `Missed by ${Math.max(0, st.minD - RIM_R).toFixed(1)} m`, landing: landingOf(R), great: false };
    },
    aiAttempt(rng, skill) {
      // (FIX-STUNTFLOW: a bit more dunks — humans can now hop up to the rim)
      if (rng.next() < 0.28 + skill * 0.4) { const d = rng.next() * RIM_R * 0.9; return { score: 100 + Math.round((1 - d / RIM_R) * 50), s: S_H + rng.range(-3, 3), lat: rng.gauss() * 2 }; }
      const md = rng.range(4, 20);
      return { score: Math.max(0, Math.round(40 - md * 2.5)), s: S_H + rng.gauss() * 18, lat: rng.gauss() * 6 };
    },
    aimTarget() { return { s: S_H + 0.4, y: RIM_Y + 0.6 }; },
    liveLabel() { return st.dunk ? 'SWOOSH!' : null; },
    update() {},
    dispose() { B.disposeBase(); },
  };
}

// ---------------------------------------------------------------------------- STONE COLD SKIP (skipping on the lake)
function createSkipping(mode) {
  const B = baseEvent(mode);
  const st = { skips: 0, sunk: false, sunkAt: 0, sinkPos: new THREE.Vector3(), lastSkipT: -9, landedDry: false };
  const water = mode.stadium.water || null;
  const level = water && typeof water.level === 'number' ? water.level : 0;
  const inLake = (p) => {
    if (typeof mode.stadium.isInWater === 'function') {
      _v.set(p.x, level - 0.1, p.z); // probe just below the surface
      try { return !!mode.stadium.isInWater(_v); } catch { return false; }
    }
    const f = mode.frameOf(p); return f.s > 8 && f.s < 260 && Math.abs(f.lat) < 60;
  };
  const sign = mode.makeLabel(['STONE COLD SKIP'], '#00c7be', 16);
  B.place(sign.sprite, 30, 0, 10);
  const setAllVel = (vx, vy, vz) => {
    for (const b of mode.ragdollBodies()) { try { b.setLinvel({ x: vx, y: vy, z: vz }, true); } catch {} }
  };
  return {
    reset() { st.skips = 0; st.sunk = false; st.sunkAt = 0; st.lastSkipT = -9; st.landedDry = false; },
    carryStop(p) { return p.y < level + 2; },
    liveLabel() { return st.skips ? `SKIPS x${st.skips}` : null; },
    aimTarget() { return null; },
    onLaunch() {},
    step(dt, R) {
      if (st.sunk) {
        for (const b of mode.ragdollBodies()) {
          try { const v = b.linvel(); if (b.translation().y < level + 0.2) b.setLinvel({ x: v.x * 0.9, y: Math.max(v.y * 0.85, -1.2), z: v.z * 0.9 }, true); } catch {}
        }
        return;
      }
      if (R.touchdown && !inLake(R.touchdown)) { st.landedDry = true; st.sunk = true; st.sunkAt = R.t; st.sinkPos.copy(R.touchdown); return; }
      if (R.pos.y > level + 0.45 || R.vel.y >= 0 || R.t - st.lastSkipT < 0.12) return;
      if (!inLake(R.pos)) return;
      const h = Math.hypot(R.vel.x, R.vel.z);
      const ang = Math.atan2(-R.vel.y, Math.max(0.01, h)) * 180 / Math.PI;
      if (h > 9 && ang < 28) {
        st.skips++; st.lastSkipT = R.t;
        const k = clamp(0.97 - ang * 0.013, 0.6, 0.93);
        setAllVel(R.vel.x * k, Math.max(1.8, -R.vel.y * 0.5), R.vel.z * k);
        if (ang < 9 && st.skips > 1) mode.flashSmall('BUTTER SMOOTH!');
        mode.ctx.fx?.splash?.(R.pos.clone(), 0.5);
        try { mode.ctx.audio.play('water', { position: R.pos, volume: 0.7 }); } catch {}
        mode.flashSmall(st.skips === 1 ? 'SKIP!' : `SKIP x${st.skips}!`);
      } else {
        st.sunk = true; st.sunkAt = R.t; st.sinkPos.copy(R.pos);
        mode.ctx.fx?.splash?.(R.pos.clone(), 1.2);
        try { mode.ctx.audio.play('water', { position: R.pos, volume: 1 }); } catch {}
      }
    },
    done(R) { return st.sunk && R.t - st.sunkAt > 1.6; },
    result(R) {
      const p = st.sunk ? st.sinkPos : R.pos;
      const d = Math.max(0, mode.frameOf(p).s);
      const score = Math.round(st.skips * d);
      const text = st.skips ? `${st.skips} SKIP${st.skips > 1 ? 'S' : ''} x ${d.toFixed(0)} M` : 'PLOP!';
      const sub = st.skips >= 6 ? 'Stone cold legend!' : st.skips ? `${score} points` : st.landedDry ? 'Missed the lake. Somehow.' : 'Sank like a brick. Go flatter!';
      return { score, text, sub, landing: { x: p.x, z: p.z }, great: st.skips >= 5 };
    },
    aiAttempt(rng, skill, idx, info) {
      const skips = clamp(Math.round(2 + skill * 8 + rng.gauss() * 2), 0, 12);
      const d = clamp((110 + skips * 9 + rng.gauss() * 15) * (info && info.runwayK ? info.runwayK : 1), 20, 240);
      return { score: Math.round(skips * d), s: d, lat: rng.gauss() * 10 };
    },
    update() {},
    dispose() { sign.dispose(); B.disposeBase(); },
  };
}

export const STUNTS = [
  { id: 'longjump', name: 'AIR MAIL', desc: 'Launch yourself through the windshield. Farthest landing wins.', unit: 'm', variant: 'field', aim: { min: 5, max: 60, def: 30 }, autoAngle: [32, 44], hint: 'Fast run-up, ~40 degree launch', recordLine: true, create: createLongJump },
  { id: 'highjump', name: 'SKY SCRAPER', desc: 'Clear the bar between two towers. It goes up every time you make it.', unit: 'm', variant: 'field', aim: { min: 5, max: 70, def: 45 }, autoAngle: [48, 58], hint: 'Steep angle, max speed', create: createHighJump },
  // FIX-STUNTFLOW: events where everybody maxes out play a series: bowling = 3 real frames (strikes + spares), darts and
  // hoops = 3 rounds that add up; every event gets sudden-death tie-breaks when the top total is shared (./format.js)
  { id: 'bowling', name: 'STRIKE KING', desc: 'You are the bowling ball. Ten giant pins, three frames, real bowling rules.', unit: 'pts', variant: 'field', aim: { min: 3, max: 50, def: 16 }, autoAngle: [14, 19], hint: 'Low and fast, slide into the pins', format: { type: 'bowling', frames: 3 }, create: createBowling },
  { id: 'darts', name: 'BULLSEYE BLAST', desc: 'A dartboard the size of a parking lot. You are the dart. Three darts, total score.', unit: 'pts', variant: 'field', aim: { min: 5, max: 60, def: 28 }, autoAngle: [26, 34], hint: 'Fly INTO the board · bullseye = 50, treble x3', format: { type: 'sum', rounds: 3, noun: 'DART' }, create: createDarts },
  { id: 'hoops', name: 'SLAM DUNK', desc: 'Fly through a giant basketball hoop. Three shots, total score. Nothing but net!', unit: 'pts', variant: 'field', aim: { min: 5, max: 60, def: 20 }, autoAngle: [17, 23], hint: 'Drop through the rim from above', format: { type: 'sum', rounds: 3, noun: 'SHOT' }, create: createHoops },
  { id: 'skipping', name: 'STONE COLD SKIP', desc: 'Skip across the lake like a pebble. Skips x distance.', unit: 'pts', variant: 'water', aim: { min: 2, max: 45, def: 8 }, autoAngle: [5, 11], hint: 'Flat angle + big speed = skips', create: createSkipping },
  // FIX-EJECTSTUNTS (event code in ev_*.js). Catalog keys follow FIX-STUNTFLOW's (ignored by older StuntModes):
  // format = scoring series (./format.js), runways = allowed run-up variants, crashAngle/crashSpeedK = crash-barrier throw.
  { id: 'curling', name: 'BROOM BROOM', desc: 'Human curling! Skip onto the ice, slide into the house. Closest to the button wins.', unit: 'pts', variant: 'field', aim: { min: 2, max: 32, def: 8 }, autoAngle: [4, 10], hint: 'Launch low · HOLD GAS while sliding = SWEEP', format: { type: 'sum', rounds: 3, noun: 'STONE' }, create: createCurling },
  { id: 'fieldgoal', name: 'SPLIT THE UPRIGHTS', desc: 'Human field goal! Over the bar, between the posts. The posts move back every kick.', unit: 'pts', variant: 'field', aim: { min: 10, max: 65, def: 35 }, autoAngle: [36, 46], hint: 'Over the crossbar · posts at 60 / 85 / 110 m', format: { type: 'sum', rounds: 3, noun: 'KICK' }, create: createFieldGoal },
  { id: 'ringoffire', name: 'BLAZING HOOPS', desc: 'Three burning circus hoops high above the field. Fly through the fire, try not to get singed.', unit: 'pts', variant: 'field', aim: { min: 8, max: 60, def: 32 }, autoAngle: [30, 38], hint: 'Mid angle · steer LEFT/RIGHT in the air', create: createRingOfFire },
  { id: 'skijump', name: 'SNOW WAY!', desc: 'A real ski-jump hill. Roll down the inrun, eject at the table, fly past the K-point. Distance + style.', unit: 'pts', variant: 'skijump', aim: { min: 0, max: 22, def: 6 }, autoAngle: [4, 9], hint: 'Low launch at the table · HOLD GAS in the air = V-STYLE', format: { type: 'sum', rounds: 2, noun: 'JUMP' }, runways: ['straight'], crashAngle: 3, crashSpeedK: 0.72, create: createSkiJump },
];

export const STUNT_BY_ID = Object.fromEntries(STUNTS.map((s) => [s.id, s]));
export function getStunt(id) { return STUNT_BY_ID[id] || STUNTS[0]; }
export { dartScore };
