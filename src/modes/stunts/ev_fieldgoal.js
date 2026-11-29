// SPLIT THE UPRIGHTS (human field goal) — FIX-EJECTSTUNTS. Giant yellow goal posts on the stadium field; fling the driver
// OVER the crossbar and BETWEEN the uprights. The posts move back every round (60 / 85 / 110 m; round 3 needs a fast,
// well-timed launch). Score = the kick distance + up to 25 for splitting the uprights dead centre. Crossbar / upright /
// gooseneck are real colliders: DOINK! (bonk and drop, or bonk and still sneak in).
import * as THREE from 'three';
import { canvasTexture, drawSignText, mergeColored, mat } from './art.js';
import { baseEvent, clamp, landingOf, venueCam } from './ev_common.js';

export const FIELDGOAL = { ROUNDS: [60, 85, 110], H_BAR: 10, HALF_W: 9, UP_H: 22 };
const F = FIELDGOAL;
const roundDist = (idx) => (idx < F.ROUNDS.length ? F.ROUNDS[idx] : Math.min(130, F.ROUNDS[F.ROUNDS.length - 1] + 10 * (idx - F.ROUNDS.length + 1)));
const _v = new THREE.Vector3();

function postGeometry() {
  const { H_BAR: H, HALF_W: W, UP_H } = F;
  const parts = [];
  const Y = 0xffd21a, BLUE = 0x1f6bff, WHITE = 0xffffff;
  const bar = new THREE.CylinderGeometry(0.36, 0.36, W * 2 + 0.6, 12); bar.rotateZ(Math.PI / 2);
  parts.push({ geometry: bar, matrix: mat(0, H, 0), color: Y });
  for (const sg of [-1, 1]) parts.push({ geometry: new THREE.CylinderGeometry(0.3, 0.34, UP_H, 10), matrix: mat(sg * W, H + UP_H / 2, 0), color: Y });
  // gooseneck: base post behind the bar, angled neck up to the crossbar's middle
  const NECK_Z = 2.6, BASE_H = H - 2.2;
  parts.push({ geometry: new THREE.CylinderGeometry(0.5, 0.56, BASE_H, 12), matrix: mat(0, BASE_H / 2, NECK_Z), color: Y });
  const neckLen = Math.hypot(NECK_Z, H - BASE_H);
  parts.push({ geometry: new THREE.CylinderGeometry(0.42, 0.48, neckLen, 10), matrix: mat(0, (H + BASE_H) / 2, NECK_Z / 2, 0, -Math.atan2(NECK_Z, H - BASE_H)), color: Y });
  parts.push({ geometry: new THREE.CylinderGeometry(1.0, 1.0, 2.8, 14), matrix: mat(0, 1.4, NECK_Z), color: BLUE });
  parts.push({ geometry: new THREE.CylinderGeometry(1.04, 1.04, 0.3, 14), matrix: mat(0, 2.4, NECK_Z), color: WHITE });
  // caps on the uprights
  for (const sg of [-1, 1]) parts.push({ geometry: new THREE.SphereGeometry(0.42, 10, 6), matrix: mat(sg * W, H + UP_H, 0), color: 0xff3b30 });
  const g = mergeColored(parts);
  for (const p of parts) p.geometry.dispose();
  return g;
}

export function createFieldGoal(mode) {
  const B = baseEvent(mode);
  const D = B.D, ctx = mode.ctx;
  const { H_BAR: H, HALF_W: W, UP_H } = F;
  // ---------------------------------------------------------------- the posts (one movable assembly)
  const asm = new THREE.Group();
  const posts = new THREE.Mesh(D.add(postGeometry()), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.25, emissive: 0x302000 })));
  posts.castShadow = true;
  asm.add(posts);
  // streamers on the uprights (wind!)
  const ribbonGeo = D.add(new THREE.PlaneGeometry(3.2, 0.7)); ribbonGeo.translate(1.6, 0, 0);
  const ribbonMat = D.add(new THREE.MeshStandardMaterial({ color: 0xff2d92, side: THREE.DoubleSide, roughness: 0.6, emissive: 0xff2d92, emissiveIntensity: 0.25 }));
  const ribbons = [];
  for (const sg of [-1, 1]) { const r = new THREE.Mesh(ribbonGeo, ribbonMat); r.position.set(sg * W, H + UP_H - 0.6, 0); asm.add(r); ribbons.push(r); }
  // end-zone paint behind the posts
  const ezTex = canvasTexture(1024, 512, (g, w, h) => {
    g.fillStyle = '#e0281e'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, 16); g.fillRect(0, h - 16, w, 16);
    for (let i = 0; i < 9; i++) { g.fillStyle = i % 2 ? '#c41e16' : '#e0281e'; g.fillRect(i * w / 9, 16, w / 9, h - 32); }
    drawSignText(g, 'SPLIT THE UPRIGHTS', w / 2, h / 2, 104, { fill: '#ffd21a', stroke: '#16163a', shadow: '#16163a' });
  }, { disposer: D });
  const ezGeo = D.add(new THREE.PlaneGeometry(W * 2 + 22, 18)); ezGeo.rotateX(-Math.PI / 2); ezGeo.rotateY(Math.PI);
  const ez = new THREE.Mesh(ezGeo, D.add(new THREE.MeshStandardMaterial({ map: ezTex, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })));
  ez.position.set(0, 0.05, 12); ez.receiveShadow = true;
  asm.add(ez);
  // goal line in front of the posts
  const glGeo = D.add(new THREE.PlaneGeometry(W * 2 + 22, 1.0)); glGeo.rotateX(-Math.PI / 2);
  const gl = new THREE.Mesh(glGeo, D.add(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })));
  gl.position.set(0, 0.05, 2.2); asm.add(gl);
  B.group.add(asm);
  // colliders on their own fixed body, moved with the assembly every round
  const postBody = B.newFixedBody();
  const opts = { body: postBody, local: true, material: 'metal', restitution: 0.45, friction: 0.4 };
  B.staticBox(W + 0.3, 0.36, 0.36, 0, 0, H, opts);                                   // crossbar
  for (const sg of [-1, 1]) B.staticBox(0.32, UP_H / 2, 0.32, 0, sg * W, H + UP_H / 2, opts); // uprights
  B.staticBox(0.55, (H - 2.2) / 2, 0.55, 2.6, 0, (H - 2.2) / 2, opts);               // base post
  B.staticBox(0.45, 0.45, 1.7, 1.3, 0, H - 1.1, { ...opts, pitch: 0.70 });            // neck
  let label = null;
  const st = { idx: 0, S: roundDist(0), crossed: null, bonk: null, bonkShown: false, minBar: 1e9, minUp: 1e9, wind: 0 };
  const placePosts = () => {
    const p = mode.toWorld(st.S, 0, 0, _v);
    asm.position.copy(p); asm.rotation.set(0, B.yaw, 0);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), B.yaw);
    postBody.setTranslation({ x: p.x, y: 0, z: p.z }, true);
    postBody.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    if (label) { B.group.remove(label.sprite); label.dispose(); }
    label = mode.makeLabel([`ROUND ${st.idx + 1}`, `${st.S} M`], '#ffd21a', 10);
    B.place(label.sprite, st.S, 0, H + UP_H + 4);
  };
  placePosts();
  const sign = mode.makeLabel(['SPLIT THE UPRIGHTS'], '#ffd21a', 16);
  B.place(sign.sprite, 30, -40, 9);
  const fa = { s: 0, lat: 0 }, fb = { s: 0, lat: 0 };

  return {
    reset(idx = 0) {
      st.idx = idx; st.S = roundDist(idx);
      st.crossed = null; st.bonk = null; st.bonkShown = false; st.minBar = 1e9; st.minUp = 1e9;
      placePosts();
    },
    onLaunch() {},
    step(dt, R) {
      const a = mode.frameOf(R.prev, fa), b = mode.frameOf(R.pos, fb);
      // bonk proximity (COM within ~1.5 m of a post = a limb hit it)
      if (Math.abs(b.s - st.S) < 2.2) {
        const dBar = Math.hypot(b.s - st.S, R.pos.y - H) + Math.max(0, Math.abs(b.lat) - W);
        const dUp = Math.min(Math.hypot(b.s - st.S, Math.abs(b.lat) - W) + Math.max(0, H - R.pos.y), 99);
        st.minBar = Math.min(st.minBar, dBar); st.minUp = Math.min(st.minUp, dUp);
        if (!st.bonk && (dBar < 1.45 || dUp < 1.3)) {
          st.bonk = dUp < dBar ? 'upright' : 'bar';
          if (!st.bonkShown) { st.bonkShown = true; mode.flashSmall(st.bonk === 'upright' ? 'DOINK!' : 'CLANG! CROSSBAR!'); try { ctx.audio.play('clang', { position: R.pos, volume: 1 }); } catch {} }
        }
      }
      if (!st.crossed && a.s < st.S && b.s >= st.S) {
        const f = (st.S - a.s) / Math.max(1e-4, b.s - a.s);
        const y = R.prev.y + (R.pos.y - R.prev.y) * f, lat = a.lat + (b.lat - a.lat) * f;
        const good = y > H + 0.3 && Math.abs(lat) < W - 0.4;
        st.crossed = { y, lat, good };
        if (good) {
          mode.cheer(); mode.flashSmall(st.bonk ? 'OFF THE POST AND IN!' : "IT'S GOOD!");
          try { ctx.fx?.confetti?.(mode.toWorld(st.S, lat, y, new THREE.Vector3())); ctx.fx?.confetti?.(mode.toWorld(st.S, -W, H + UP_H, new THREE.Vector3())); ctx.fx?.confetti?.(mode.toWorld(st.S, W, H + UP_H, new THREE.Vector3())); } catch {}
          try { mode.stadium.show?.cheer?.(0.9); } catch {}
        }
      }
    },
    done(R) { return (!!st.crossed && !!R.touchdown && R.t - R.touchdownT > 1.5) || (!!R.touchdown && R.t - R.touchdownT > 2.5); },
    result(R) {
      const c = st.crossed, S = st.S;
      let score = 0, text, sub;
      if (c && c.good) {
        const centre = 1 - Math.abs(c.lat) / W;
        score = S + Math.round(25 * centre);
        text = `IT'S GOOD! ${S} M`;
        sub = st.bonk ? 'Off the upright and IN! Ugly counts.' : centre > 0.8 ? 'Right down the middle! The crowd loses it.' : `Centre bonus +${Math.round(25 * centre)}`;
      } else if (c && Math.abs(c.lat) >= W - 0.4) {
        text = c.lat > 0 ? 'WIDE RIGHT!' : 'WIDE LEFT!';
        sub = st.bonk === 'upright' ? 'DOINK! The upright wins again.' : 'Steer in the air: LEFT / RIGHT = body english';
      } else if (c) {
        text = st.bonk === 'bar' ? 'OFF THE CROSSBAR!' : 'UNDER THE BAR!';
        sub = `${Math.max(0, H - c.y).toFixed(1)} m too low. Launch steeper.`;
      } else if (st.bonk) {
        text = 'DOINK!'; sub = st.bonk === 'upright' ? 'Hugged the upright. It did not hug back.' : 'Face, meet crossbar.';
      } else {
        const ls = mode.frameOf(R.touchdown || R.pos, fa).s;
        text = 'SHORT!'; sub = `Came down ${Math.max(0, S - ls).toFixed(0)} m short. More speed, steeper angle.`;
      }
      return { score, text, sub, landing: landingOf(R), great: score >= 90 };
    },
    // info (FIX-STUNTFLOW): runwayK < 1 on S-curve / obstacle run-ups (slower launch), nudge = mid-air hops exist
    aiAttempt(rng, skill, idx = 0, info = null) {
      const S = roundDist(idx);
      const p = clamp((0.95 - idx * 0.24 + (skill - 0.6) * 0.6 + (info && info.nudge ? 0.08 : 0)) * (info && info.runwayK ? info.runwayK : 1), 0.05, 0.97);
      if (rng.next() < p) {
        const lat = clamp(rng.gauss() * W * (0.55 - skill * 0.35), -W + 0.5, W - 0.5);
        return { score: S + Math.round(25 * (1 - Math.abs(lat) / W)), s: S + 12 + rng.next() * 25, lat };
      }
      return { score: 0, s: S - 3 - rng.next() * 18, lat: rng.gauss() * W * 0.8 };
    },
    aimTarget() { return { s: st.S, y: H + 2.5 + Math.random() * 7 }; },
    label() { return `ROUND ${st.idx + 1} · POSTS ${st.S} M`; },
    liveLabel() { return st.crossed ? (st.crossed.good ? "IT'S GOOD!" : 'NO GOOD!') : st.bonk ? 'DOINK!' : null; },
    update(dt) {
      venueCam(mode);
      st.wind += dt;
      for (let i = 0; i < ribbons.length; i++) { const r = ribbons[i]; r.rotation.y = 0.5 + Math.sin(st.wind * 3.1 + i) * 0.35; r.rotation.x = Math.sin(st.wind * 5.3 + i * 2) * 0.25; }
    },
    dispose() {
      if (label) label.dispose();
      sign.dispose();
      B.disposeBase();
    },
  };
}
