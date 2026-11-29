// BLAZING HOOPS (ring of fire) — FIX-EJECTSTUNTS. Three burning circus hoops hang high over the stadium field along
// one big arc (seeded small side offsets, same on every peer): fly through as many as you can. Each hoop = 50 + up to
// 50 for a dead-centre pass, all three = +50 HAT TRICK. Brushing the flames singes the driver (blackened, smoking);
// hitting the hot rim (real colliders) = TOASTED and down he goes.
import * as THREE from 'three';
import { makeRng } from '../../core/rng.js';
import { characterMaterial } from '../../ragdoll/character.js';
import { canvasTexture, mergeColored, mat } from './art.js';
import { baseEvent, clamp, landingOf, venueCam } from './ev_common.js';

export const RINGFIRE = { R: 5.5, ARC: { v: 36, deg: 34 }, S: [30, 60, 90], FLAMES: 34 };
const RF = RINGFIRE;
const _v = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _e = new THREE.Euler();
const SINGED = new THREE.Color(0x2a221e), WHITE = new THREE.Color(0xffffff);

function flameGeometry() {
  // two crossed quads, origin at the bottom centre, 1 x 1 (scaled per instance)
  const a = new THREE.PlaneGeometry(1, 1); a.translate(0, 0.5, 0);
  const b = a.clone(); b.rotateY(Math.PI / 2);
  const g = mergeColored([{ geometry: a, color: 0xffffff }, { geometry: b, color: 0xffffff }]);
  a.dispose(); b.dispose();
  return g;
}

export function createRingOfFire(mode) {
  const B = baseEvent(mode);
  const D = B.D, ctx = mode.ctx;
  const g = -(ctx.physics.gravityY || -12.26);
  // ---------------------------------------------------------------- layout: hoops on one reference arc (launch at the lip)
  const rng = makeRng(`${mode.def?.seed || 1}:ringfire`);
  const a0 = RF.ARC.deg * Math.PI / 180, v0 = RF.ARC.v, y0 = 7.3;
  const arcY = (s) => y0 + s * Math.tan(a0) - g * s * s / (2 * v0 * v0 * Math.cos(a0) ** 2);
  const side = rng.next() < 0.5 ? -1 : 1;
  const rings = RF.S.map((s, i) => ({ s, y: Math.round(arcY(s) * 2) / 2, lat: i === 0 ? 0 : side * (i === 1 ? 1 : -1) * (1 + rng.next() * 1.5), passed: null, done: false, rimHit: false }));
  // ---------------------------------------------------------------- visuals
  const hoopMat = D.add(new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff4a00, emissiveIntensity: 0.9, roughness: 0.4, metalness: 0.6 }));
  const hoopGeo = D.add(new THREE.TorusGeometry(RF.R, 0.3, 8, 48));
  const frameParts = [];
  const fireTex = canvasTexture(64, 128, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    const grd = c.createRadialGradient(w / 2, h * 0.78, 2, w / 2, h * 0.7, h * 0.62);
    grd.addColorStop(0, 'rgba(255,255,230,1)'); grd.addColorStop(0.18, 'rgba(255,230,90,1)'); grd.addColorStop(0.45, 'rgba(255,130,20,0.9)');
    grd.addColorStop(0.75, 'rgba(230,40,0,0.45)'); grd.addColorStop(1, 'rgba(160,0,0,0)');
    c.fillStyle = grd;
    c.beginPath(); c.moveTo(w / 2, 2); c.bezierCurveTo(w * 0.95, h * 0.45, w * 0.98, h * 0.98, w / 2, h - 2); c.bezierCurveTo(w * 0.02, h * 0.98, w * 0.05, h * 0.45, w / 2, 2); c.fill();
  }, { disposer: D });
  const flameMat = D.add(new THREE.MeshBasicMaterial({ map: fireTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false }));
  const flameGeo = D.add(flameGeometry());
  const N = RF.FLAMES * rings.length;
  const flames = new THREE.InstancedMesh(flameGeo, flameMat, N);
  flames.frustumCulled = false; flames.renderOrder = 4; flames.castShadow = false; flames.receiveShadow = false;
  const flameInfo = [];
  const glowGeo = D.add(new THREE.RingGeometry(RF.R - 0.9, RF.R + 0.9, 48));
  const glowMat = D.add(new THREE.MeshBasicMaterial({ color: 0xff8a30, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false }));
  for (const [ri, r] of rings.entries()) {
    r.center = mode.toWorld(r.s, r.lat, r.y, new THREE.Vector3());
    const hoop = new THREE.Mesh(hoopGeo, hoopMat); hoop.castShadow = true;
    B.place(hoop, r.s, r.lat, r.y); // torus lies in local XY = the plane across the runway
    const glow = new THREE.Mesh(glowGeo, glowMat); glow.renderOrder = 3;
    B.place(glow, r.s, r.lat, r.y);
    // rim colliders (hot metal)
    const nB = 34;
    for (let k = 0; k < nB; k++) {
      const a = k / nB * Math.PI * 2;
      B.staticBall(0.4, mode.toWorld(r.s, r.lat + Math.cos(a) * RF.R, r.y + Math.sin(a) * RF.R, _v), { restitution: 0.35 });
    }
    // frame: two striped poles + arms holding the hoop at its left/right points
    const px = RF.R + 0.9;
    for (const sg of [-1, 1]) {
      const pole = new THREE.CylinderGeometry(0.35, 0.45, r.y + 1.2, 10);
      frameParts.push({ geometry: pole, matrix: mat(0, (r.y + 1.2) / 2, 0), color: 0xffffff, at: [r.s, r.lat + sg * px] });
      for (let k = 0; k < Math.floor(r.y / 3); k++) frameParts.push({ geometry: new THREE.CylinderGeometry(0.47, 0.47, 1.2, 10), matrix: mat(0, 1.5 + k * 3, 0), color: 0xff2a2a, at: [r.s, r.lat + sg * px] });
      frameParts.push({ geometry: new THREE.ConeGeometry(0.7, 1.4, 10), matrix: mat(0, r.y + 1.9, 0), color: 0xffd21a, at: [r.s, r.lat + sg * px] });
      frameParts.push({ geometry: new THREE.BoxGeometry(1.2, 0.3, 0.3), matrix: mat(sg * 0.45, r.y, 0), color: 0x444455, at: [r.s, r.lat + sg * px] });
      B.staticBox(0.42, (r.y + 1.2) / 2, 0.42, r.s, r.lat + sg * px, (r.y + 1.2) / 2, { material: 'metal', restitution: 0.3 });
    }
    // flames around the hoop: each burns upward from a point of the rim
    for (let k = 0; k < RF.FLAMES; k++) {
      const a = (k + 0.5) / RF.FLAMES * Math.PI * 2;
      const p = mode.toWorld(r.s, r.lat + Math.cos(a) * RF.R, r.y + Math.sin(a) * RF.R, new THREE.Vector3());
      const top = Math.sin(a); // flames on the top half burn taller
      flameInfo.push({ p, base: 2.0 + Math.max(0, top) * 2.2 + Math.random() * 0.6, wid: 1.5 + Math.max(0, top) * 0.6, ph: Math.random() * 10, sp: 7 + Math.random() * 6, ring: ri });
    }
  }
  // merge the frames into one mesh (each part placed at its own landing-frame spot)
  const mparts = frameParts.map((fp) => {
    const w = mode.toWorld(fp.at[0], fp.at[1], 0, new THREE.Vector3());
    const M = new THREE.Matrix4().makeRotationY(B.yaw).setPosition(w.x, 0, w.z).multiply(fp.matrix);
    return { geometry: fp.geometry, matrix: M, color: fp.color };
  });
  const frames = new THREE.Mesh(mergeColored(mparts), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.2 })));
  D.add(frames.geometry); for (const fp of frameParts) fp.geometry.dispose();
  frames.castShadow = true; frames.receiveShadow = true;
  B.group.add(frames);
  B.group.add(flames);
  const sign = mode.makeLabel(['BLAZING HOOPS', 'THROUGH THE FIRE!'], '#ff7a1a', 18);
  B.place(sign.sprite, 128, 0, 14);
  const numLabels = rings.map((r, i) => { const l = mode.makeLabel([`HOOP ${i + 1}`], '#ffd21a', 5); B.place(l.sprite, r.s, r.lat, r.y + RF.R + 3.4); return l; });

  // ---------------------------------------------------------------- singe: tint the driver's part meshes (restored on reset)
  const singedMat = D.add(characterMaterial().clone());
  const swapped = []; // [mesh, originalMaterial]
  const st = { singe: 0, smokeT: 0, smokeLeft: 0, passes: 0, flameT: 0, burnCalled: false };
  const applySinge = (amount, why) => {
    st.singe = clamp(st.singe + amount, 0, 1);
    singedMat.color.copy(WHITE).lerp(SINGED, 0.25 + st.singe * 0.75);
    const rag = mode.ragdoll;
    if (rag && Array.isArray(rag.parts)) for (const p of rag.parts) { if (p.mesh && p.mesh.material !== singedMat) { swapped.push([p.mesh, p.mesh.material]); p.mesh.material = singedMat; } }
    st.smokeLeft = 3.2;
    try { ctx.fx?.fire?.(mode.R.pos.clone(), 0.7, 0.7); } catch {}
    if (why) mode.flashSmall(why);
    try { ctx.audio.play('whoosh', { position: mode.R.pos, volume: 0.9 }); } catch {}
  };
  const unSinge = () => {
    for (const [mesh, m] of swapped) { try { mesh.material = m || characterMaterial(); } catch {} }
    swapped.length = 0; st.singe = 0; st.smokeLeft = 0;
  };
  const fa = { s: 0, lat: 0 }, fb = { s: 0, lat: 0 };
  const totalScore = () => {
    let sc = 0, n = 0;
    for (const r of rings) if (r.passed) { n++; sc += 50 + Math.round(50 * (1 - r.passed.d / RF.R)); }
    if (n === rings.length) sc += 50;
    return { sc, n };
  };

  return {
    reset() {
      unSinge();
      for (const r of rings) { r.passed = null; r.done = false; r.rimHit = false; }
      st.passes = 0; st.burnCalled = false;
    },
    onLaunch() {},
    step(dt, R) {
      const a = mode.frameOf(R.prev, fa), b = mode.frameOf(R.pos, fb);
      for (const [i, r] of rings.entries()) {
        // touching the hot rim (COM within ~0.9 m of the torus core)
        if (!r.rimHit && Math.abs(b.s - r.s) < 1.0) {
          const d = Math.hypot(b.lat - r.lat, R.pos.y - r.y);
          if (Math.abs(d - RF.R) < 0.95) { r.rimHit = true; applySinge(0.6, 'TOASTED!'); try { ctx.audio.play('clang', { position: R.pos, volume: 0.9 }); } catch {} }
        }
        if (r.done || !(a.s < r.s && b.s >= r.s)) continue;
        r.done = true;
        const f = (r.s - a.s) / Math.max(1e-4, b.s - a.s);
        const y = R.prev.y + (R.pos.y - R.prev.y) * f, lat = a.lat + (b.lat - a.lat) * f;
        const d = Math.hypot(lat - r.lat, y - r.y);
        if (d < RF.R - 0.25) {
          r.passed = { d };
          st.passes++;
          const centre = d < RF.R * 0.35;
          mode.flashSmall(st.passes === rings.length ? 'HAT TRICK OF FIRE!' : centre ? `HOOP ${i + 1}: BULLSEYE!` : `HOOP ${i + 1}!`);
          try { ctx.audio.play('crowd_cheer', { volume: 0.5 + st.passes * 0.15 }); mode.stadium.show?.cheer?.(0.4 + st.passes * 0.2); } catch {}
          if (st.passes === rings.length) { try { ctx.fx?.confetti?.(r.center.clone()); } catch {} }
          if (d > RF.R - 1.7) applySinge(0.35, 'SINGED!'); // brushed the flames on the way through
        } else if (d < RF.R + 1.6) applySinge(0.45, 'SINGED!');
      }
      // smoking driver: grey puffs trail behind him for a few seconds
      if (st.smokeLeft > 0) {
        st.smokeLeft -= dt; st.smokeT -= dt;
        if (st.smokeT <= 0) { st.smokeT = 0.07; ctx.fx?.dust?.(_v.copy(R.pos).setY(R.pos.y + 0.4).clone(), 0.3 + st.singe * 0.3, '#404040'); }
      }
    },
    done(R) { return !!R.touchdown && R.t - R.touchdownT > 2.2; },
    result(R) {
      const { sc, n } = totalScore();
      const text = n === 3 ? '3 HOOPS! HAT TRICK!' : n ? `${n} HOOP${n > 1 ? 'S' : ''}` : 'MISSED THE FIRE';
      const crisp = st.singe > 0.8 ? 'Extra crispy.' : st.singe > 0.45 ? 'Well done.' : st.singe > 0 ? 'Medium rare.' : '';
      const sub = n === 3 ? `Circus legend! ${crisp}`.trim() : n ? `${sc} points. ${crisp}`.trim() : st.singe ? `${crisp} And no points.` : 'Not even warm. Aim for the hoops!';
      return { score: sc, text, sub, landing: landingOf(R), great: n >= 3 || sc >= 200 };
    },
    aiAttempt(rng2, skill, idx, info) {
      let sc = 0, n = 0;
      const p = 0.3 + skill * 0.55 + (info && info.nudge ? 0.05 : 0); // (mid-air hops help line up the next hoop)
      let streak = rng2.next() < p;
      for (let i = 0; i < rings.length; i++) {
        if (streak) { n++; sc += 50 + Math.round(50 * clamp(1 - rng2.next() * (1.25 - skill), 0, 1)); }
        streak = rng2.next() < (streak ? p + 0.1 : p * 0.5);
      }
      if (n === rings.length) sc += 50;
      return { score: sc, s: 100 + rng2.next() * 30, lat: rng2.gauss() * 5 };
    },
    aimTarget() { const r = rings[1]; return { s: r.s, y: r.y + (Math.random() - 0.5) * 2 }; },
    label() { return '3 BURNING HOOPS'; },
    liveLabel() {
      const n = rings.filter((r) => r.passed).length;
      if (!n && !st.singe) return null;
      return `HOOPS ${n}/3${st.singe > 0 ? (st.singe > 0.6 ? ' · TOASTED!' : ' · SINGED!') : ''}`;
    },
    update(dt) {
      venueCam(mode);
      st.flameT += dt;
      const t = st.flameT;
      for (let i = 0; i < flameInfo.length; i++) {
        const fi = flameInfo[i];
        const fl = 0.75 + 0.25 * Math.sin(t * fi.sp + fi.ph) + 0.15 * Math.sin(t * fi.sp * 2.3 + fi.ph * 1.7);
        const h = fi.base * fl, w = fi.wid + 0.3 * Math.sin(t * 5 + fi.ph);
        _e.set(0, B.yaw + Math.sin(t * 1.3 + fi.ph) * 0.4, Math.sin(t * 3 + fi.ph) * 0.12);
        _q.setFromEuler(_e); _s.set(w, h, w);
        _m.compose(fi.p, _q, _s);
        flames.setMatrixAt(i, _m);
      }
      flames.instanceMatrix.needsUpdate = true;
      glowMat.opacity = 0.4 + 0.12 * Math.sin(t * 9);
    },
    dispose() {
      unSinge();
      sign.dispose(); for (const l of numLabels) l.dispose();
      flames.dispose?.();
      B.disposeBase();
    },
  };
}
