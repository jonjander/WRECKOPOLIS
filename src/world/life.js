// WORLD: cheap ambient LIFE (cosmetic, local only, not networked — like props).
//   - Cartoon pedestrians: camera-facing sprites (one instanced draw call). Some cheer and wave at passing cars, everyone
//     panics when a car comes close: screaming, arms flailing, sprinting away, comic dives; a car that actually hits one
//     launches them spinning through the air (then they get up, dust themselves off and walk back).
//   - Pigeon / seagull flocks: instanced low-poly birds (one draw call) pecking on the sidewalks that burst into the air
//     when a car comes near and come back later.
//   - Explosions scare / launch everything nearby.
// API: const life = new LifeSystem(track, ctx); life.build(rng); life.update(dt, camera); life.dispose()
import * as THREE from 'three';
import { bus } from '../core/events.js';
import { args } from '../core/env.js';

const PED_COLS = 8, PED_ROWS = 4, CELL_W = 64, CELL_H = 96;
let PED_TEX = null;

function pedTexture() {
  if (PED_TEX) return PED_TEX;
  const cv = document.createElement('canvas');
  cv.width = PED_COLS * CELL_W; cv.height = PED_ROWS * CELL_H;
  const g = cv.getContext('2d');
  const skins = ['#f3c69a', '#d9a06e', '#a8693e', '#7a4a2a', '#ffd8b0'];
  const shirts = ['#ff3b5c', '#2a8cff', '#ffd21a', '#22c55e', '#ff8a1a', '#b04aff', '#16d0c8', '#ffffff'];
  const pants = ['#1f3a8a', '#2b2b33', '#6b4a2a', '#3a6b2a', '#d0c8a8', '#202a5a', '#8a1a3a', '#444'];
  const hairs = ['#2a1a10', '#f0c040', '#8a3a10', '#111', '#c8c8c8', '#ff4fa0', '#5a2a10', '#e05010'];
  const ink = '#141018';
  for (let ch = 0; ch < 8; ch++) {
    for (let fr = 0; fr < 4; fr++) {
      const ox = ((ch % 2) * 4 + fr) * CELL_W, oy = (ch >> 1) * CELL_H;
      g.save(); g.translate(ox, oy);
      g.lineCap = 'round'; g.lineJoin = 'round';
      const skin = skins[(ch * 3) % skins.length], shirt = shirts[ch], pant = pants[ch], hair = hairs[ch];
      const panic = fr >= 2, wave = fr === 1;
      const run = fr === 2 ? 1 : fr === 3 ? -1 : 0;
      const limb = (x0, y0, x1, y1, w, c) => {
        g.strokeStyle = ink; g.lineWidth = w + 4; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      };
      // legs
      const hipY = 60, footY = 90;
      if (run) {
        limb(28, hipY, 32 - 14 * run, footY - 2, 8, pant); limb(36, hipY, 32 + 14 * run, footY - 6, 8, pant);
        g.fillStyle = ink; g.fillRect(32 - 14 * run - 6, footY - 6, 12, 6); g.fillRect(32 + 14 * run - 6, footY - 10, 12, 6);
      } else {
        limb(27, hipY, 26, footY - 3, 8, pant); limb(37, hipY, 38, footY - 3, 8, pant);
        g.fillStyle = ink; g.fillRect(19, footY - 6, 12, 6); g.fillRect(33, footY - 6, 12, 6);
      }
      // arms (behind / in front of torso)
      const shY = 38;
      if (panic) { limb(22, shY, 10 - 4 * run, 12 + 4 * run, 6, skin); limb(42, shY, 54 - 4 * run, 12 - 4 * run, 6, skin); }
      else if (wave) { limb(22, shY, 14, 58, 6, skin); limb(42, shY, 56, 14, 6, skin); }
      else { limb(22, shY, 17, 60, 6, skin); limb(42, shY, 47, 60, 6, skin); }
      // torso
      g.fillStyle = ink; g.beginPath(); g.roundRect(17, 31, 30, 33, 7); g.fill();
      g.fillStyle = shirt; g.beginPath(); g.roundRect(19, 33, 26, 29, 6); g.fill();
      if (ch % 3 === 0) { g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillRect(19, 44, 26, 4); }
      if (ch % 3 === 1) { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(30, 33, 4, 29); }
      // head
      g.fillStyle = ink; g.beginPath(); g.arc(32, 20, 13, 0, Math.PI * 2); g.fill();
      g.fillStyle = skin; g.beginPath(); g.arc(32, 20, 11, 0, Math.PI * 2); g.fill();
      // hair styles
      g.fillStyle = hair;
      const hs = ch % 4;
      if (hs === 0) { g.beginPath(); g.arc(32, 16, 11, Math.PI, 0); g.fill(); }
      else if (hs === 1) { g.beginPath(); g.arc(32, 15, 12, Math.PI * 0.9, Math.PI * 0.1); g.fill(); g.fillRect(20, 14, 5, 16); g.fillRect(39, 14, 5, 16); }
      else if (hs === 2) { g.fillRect(29, 2, 6, 12); }
      else { g.beginPath(); g.arc(32, 14, 11, Math.PI, 0); g.fill(); g.fillRect(31, 7, 16, 4); }
      // face: shades on some, eyes, mouth (screaming O when panicking)
      if (ch === 3 || ch === 6) { g.fillStyle = ink; g.fillRect(23, 17, 18, 5); }
      else { g.fillStyle = ink; g.beginPath(); g.arc(28, 19, panic ? 2.4 : 1.6, 0, 7); g.arc(36, 19, panic ? 2.4 : 1.6, 0, 7); g.fill(); }
      g.fillStyle = panic ? '#6a0a10' : ink;
      if (panic) { g.beginPath(); g.ellipse(32, 26.5, 3.4, 4, 0, 0, 7); g.fill(); }
      else { g.fillRect(28, 25, 8, 2); }
      g.restore();
    }
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4;
  PED_TEX = t;
  return t;
}

function makePedMaterial() {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uMap: { value: null }, uBright: { value: 1.0 }, uTint: { value: new THREE.Color(1, 1, 1) } }]);
  uniforms.uMap.value = pedTexture();
  return new THREE.ShaderMaterial({
    uniforms, fog: true, side: THREE.DoubleSide, transparent: false,
    vertexShader: /* glsl */`
      attribute vec4 iPos;   // xyz, scale
      attribute vec4 iData;  // frame cell x, cell y, roll (rad), mirror (+-1)
      varying vec2 vUv;
      #include <fog_pars_vertex>
      void main() {
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 r = normalize(vec3(camRight.x, 0.0, camRight.z) + vec3(1e-5, 0.0, 0.0));
        float c = cos(iData.z), s = sin(iData.z);
        vec2 q = vec2(position.x * iData.w, position.y);
        q = vec2(q.x * c - q.y * s, q.x * s + q.y * c) * iPos.w;
        vec3 wp = iPos.xyz + r * q.x + vec3(0.0, q.y, 0.0);
        vUv = vec2((iData.x + uv.x) / ${PED_COLS}.0, 1.0 - (iData.y + 1.0 - uv.y) / ${PED_ROWS}.0);
        vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap; uniform float uBright; uniform vec3 uTint;
      varying vec2 vUv;
      #include <fog_pars_fragment>
      void main() {
        vec4 t = texture2D(uMap, vUv);
        if (t.a < 0.5) discard;
        gl_FragColor = vec4(t.rgb * uTint * uBright, 1.0);
        #include <fog_fragment>
      }`,
  });
}

// blob shadows under the pedestrian sprites (ground them; one instanced draw)
function makeBlobMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uMap: { value: puffTexture() } }, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: /* glsl */`
      attribute vec4 iShadow; // x, groundY, z, size
      varying vec2 vUv; varying float vA;
      void main() {
        vUv = uv; vA = clamp(iShadow.w / 0.9, 0.0, 1.0);
        vec3 wp = vec3(iShadow.x + position.x * iShadow.w, iShadow.y, iShadow.z + position.y * iShadow.w * 0.75);
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap; varying vec2 vUv; varying float vA;
      void main() { float a = texture2D(uMap, vUv).a * 0.42 * vA; if (a < 0.01) discard; gl_FragColor = vec4(0.05, 0.04, 0.08, a); }`,
  });
}

// ---- birds
function birdGeometry() {
  // chunky cartoon bird ~0.55 m wingspan; attribute 'wing' = flap weight (0 body .. 1 wing tip)
  const P = [], W = [], C = [];
  const tri = (a, b, c, wa, wb, wc, col) => { P.push(...a, ...b, ...c); W.push(wa, wb, wc); for (let i = 0; i < 3; i++) C.push(...col); };
  const body = [0.55, 0.57, 0.62], dark = [0.32, 0.34, 0.4], beak = [1.0, 0.62, 0.1], wing = [0.45, 0.47, 0.54];
  // body: elongated diamond (z forward)
  const f = [0, 0.1, 0.2], b = [0, 0.08, -0.2], l = [0.07, 0.08, 0], r = [-0.07, 0.08, 0], t = [0, 0.16, 0], d = [0, 0.02, 0];
  for (const [p, q] of [[l, t], [t, r], [r, d], [d, l]]) { tri(f, p, q, 0, 0, 0, body); tri(b, q, p, 0, 0, 0, dark); }
  // head + beak
  const h = [0, 0.18, 0.2];
  tri(f, h, l, 0, 0, 0, body); tri(f, r, h, 0, 0, 0, body);
  tri(h, [0, 0.15, 0.3], [0.02, 0.17, 0.22], 0, 0, 0, beak); tri(h, [-0.02, 0.17, 0.22], [0, 0.15, 0.3], 0, 0, 0, beak);
  // wings (double sided via material)
  for (const sx of [1, -1]) {
    tri([sx * 0.05, 0.11, 0.08], [sx * 0.05, 0.11, -0.08], [sx * 0.3, 0.12, -0.02], 0, 0, 1, wing);
    tri([sx * 0.05, 0.11, 0.08], [sx * 0.3, 0.12, -0.02], [sx * 0.26, 0.12, 0.06], 0, 1, 1, wing);
  }
  // tail
  tri([0, 0.09, -0.18], [0.06, 0.1, -0.3], [-0.06, 0.1, -0.3], 0, 0, 0, dark);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('wing', new THREE.Float32BufferAttribute(W, 1));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.computeVertexNormals();
  return g;
}

function makeBirdMaterial(white) {
  const m = new THREE.MeshLambertMaterial({ color: white ? 0xffffff : 0xdfe3ea, vertexColors: true, side: THREE.DoubleSide });
  m.userData.uTime = { value: 0 };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = m.userData.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float wing;\nattribute vec2 iFlap;\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float fl = iFlap.x > 0.5 ? sin(uTime * 26.0 + iFlap.y) : sin(uTime * 2.0 + iFlap.y) * 0.15 - 0.35;
        transformed.y += wing * fl * 0.2;
        transformed.x *= 1.0 - wing * abs(fl) * 0.25;`);
  };
  m.customProgramCacheKey = () => 'wreck-bird';
  if (white) m.color.setRGB(1.25, 1.25, 1.25);
  return m;
}

// ---- soft puffs (steam vents, sprinkler water): one instanced camera-facing draw call
let PUFF_TEX = null;
function puffTexture() {
  if (PUFF_TEX) return PUFF_TEX;
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  PUFF_TEX = new THREE.CanvasTexture(cv); PUFF_TEX.colorSpace = THREE.SRGBColorSpace;
  return PUFF_TEX;
}
function makePuffMaterial() {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uMap: { value: null } }]);
  uniforms.uMap.value = puffTexture();
  return new THREE.ShaderMaterial({
    uniforms, fog: true, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute vec4 iPos;   // xyz, size
      attribute vec4 iCol;   // rgb, alpha
      varying vec2 vUv; varying vec4 vCol;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv; vCol = iCol;
        vec4 mvPosition = viewMatrix * vec4(iPos.xyz, 1.0);
        mvPosition.xy += position.xy * iPos.w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap;
      varying vec2 vUv; varying vec4 vCol;
      #include <fog_pars_fragment>
      void main() {
        float a = texture2D(uMap, vUv).a * vCol.a;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vCol.rgb, a);
        #include <fog_fragment>
      }`,
  });
}

const _v = new THREE.Vector3(), _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3();

export class LifeSystem {
  constructor(track, ctx) {
    this.track = track; this.ctx = ctx;
    const q = ctx.quality || 'high';
    this.maxPeds = q === 'low' ? 70 : q === 'medium' ? 180 : 320;
    this.maxBirds = q === 'low' ? 48 : q === 'medium' ? 110 : 190;
    this.peds = []; this.flocks = []; this.birds = [];
    this.time = 0;
    this.blasts = [];
    this._stats = !!args().stats;
    this._sub = bus.on('explosion', (e) => { if (e && e.position) this.blasts.push({ x: e.position.x, y: e.position.y, z: e.position.z, r: (e.radius || 8) * 1.8 }); });
  }

  /** Place pedestrians + flocks along the circuit sidewalks (or around an arena). */
  build(rng) {
    const T = this.track;
    const spots = [];
    if (!T.isArena && T.path && T.rights) {
      const S = T.path.samples, n = S.length;
      const off = T.hw + Math.max(1.2, (T.sw || 3) * 0.6);
      const jumpAt = (i) => (T.jumps || []).some((j) => { const t = S[i].t; return t > j.t0 - 0.01 && t < j.t1 + 0.01; });
      for (let i = 0; i < n; i += 1) {
        if (rng.next() > 0.3) continue;
        if (jumpAt(i)) continue;
        const sg = rng.next() < 0.5 ? 1 : -1;
        const r = T.rights[i], s = S[i];
        const o = off + rng.range(-0.6, 0.8);
        // lateral room behind the spot before the barrier (pedestrians must not flee through walls / into buildings)
        const bo = T.barrierOffset ? (sg > 0 ? T.barrierOffset.R[i] : T.barrierOffset.L[i]) : o + 3;
        spots.push({ x: s.position.x + r.x * sg * o, z: s.position.z + r.z * sg * o, ax: r.x * sg, az: r.z * sg, room: Math.max(0, (bo > T.hw ? bo : T.hw + (T.sw || 3)) - o - 0.6) });
      }
    } else {
      const R = 52;
      for (let k = 0; k < 80; k++) { const a = rng.next() * Math.PI * 2, rr = R * Math.sqrt(rng.next()); spots.push({ x: Math.cos(a) * rr, z: Math.sin(a) * rr, ax: Math.cos(a), az: Math.sin(a), arena: true }); }
    }
    // shuffle deterministically
    for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); const t = spots[i]; spots[i] = spots[j]; spots[j] = t; }
    let si = 0;
    const gy = (x, z) => { const y = T.groundHeightAt ? T.groundHeightAt(x, z) : 0; return Number.isFinite(y) ? y : 0; };
    if (!T.isArena) {
      for (; si < spots.length && this.peds.length < this.maxPeds; si++) {
        const sp = spots[si];
        // little groups of 1-3
        const k = 1 + Math.floor(rng.next() * 2.4);
        for (let m = 0; m < k && this.peds.length < this.maxPeds; m++) {
          const x = sp.x + rng.range(-1.5, 1.5) + sp.ax * m * 0.6, z = sp.z + rng.range(-1.5, 1.5) + sp.az * m * 0.6;
          this.peds.push({
            hx: x, hz: z, x, y: 0, gy: gy(x, z), z, ax: sp.ax, az: sp.az, room: sp.room ?? 3, ch: Math.floor(rng.next() * 8), scale: rng.range(1.65, 1.95),
            state: 0, t: rng.next() * 5, vx: 0, vy: 0, vz: 0, roll: 0, spin: 0, mirror: rng.next() < 0.5 ? 1 : -1,
            fan: rng.next() < 0.45, phase: rng.next() * 6, calm: 0,
          });
        }
      }
    }
    for (const p of this.peds) p.y = p.gy;
    const theme = this.track.def?.theme;
    this.white = theme === 'beach' || theme === 'industrial';
    for (; si < spots.length && this.birds.length < this.maxBirds; si++) {
      const sp = spots[si];
      if (!T.isArena && rng.next() < 0.35) continue;
      const fx = sp.x + sp.ax * rng.range(-1, 1.5), fz = sp.z + sp.az * rng.range(-1, 1.5);
      const flock = { x: fx, z: fz, y: gy(fx, fz), state: 0, t: 0, birds: [] };
      const nb = 5 + Math.floor(rng.next() * 6);
      for (let b = 0; b < nb && this.birds.length < this.maxBirds; b++) {
        const a = rng.next() * Math.PI * 2, rr = rng.range(0.3, 2.2);
        const bx = fx + Math.cos(a) * rr, bz = fz + Math.sin(a) * rr;
        const bird = { flock, hx: bx, hz: bz, hy: gy(bx, bz), x: bx, y: 0, z: bz, vx: 0, vy: 0, vz: 0, yaw: rng.next() * 6.28, phase: rng.next() * 6.28, fly: 0, scale: rng.range(0.9, 1.25), vis: 1 };
        bird.y = bird.hy;
        flock.birds.push(bird); this.birds.push(bird);
      }
      this.flocks.push(flock);
    }
    // steam vents (city / docks) and lawn sprinklers (suburbs / beach)
    this.emitters = [];
    if (!T.isArena && T.path && T.rights) {
      const S = T.path.samples, n = S.length;
      const vents = theme === 'downtown' || theme === 'industrial';
      const step = Math.max(40, Math.floor(n / (vents ? 14 : 18)));
      for (let i = Math.floor(rng.next() * step); i < n; i += step) {
        const sg = rng.next() < 0.5 ? 1 : -1, r0 = T.rights[i], s = S[i];
        const off = vents ? T.hw - rng.range(2, 4) : T.hw + (T.sw || 3) + rng.range(2.5, 5);
        const x = s.position.x + r0.x * sg * off, z = s.position.z + r0.z * sg * off;
        this.emitters.push({ kind: vents ? 0 : 1, x, y: gy(x, z) + (vents ? 0.05 : 0.15), z, acc: 0, ang: rng.next() * 6.28, phase: rng.next() * 6 });
      }
    }
    // waving flag poles at every corner apex (outer side) + a few along the lap: colour + motion at the braking points
    this.flags = [];
    if (!T.isArena && T.path && T.rights) {
      const S = T.path.samples, n = S.length;
      const apex = [];
      for (let i = 0; i < n; i++) {
        const c = S[i].curvature; if (c < 0.014) continue;
        let isMax = true; for (let k = -12; k <= 12; k++) if (S[(i + k + n) % n].curvature > c) { isMax = false; break; }
        if (isMax && (!apex.length || i - apex[apex.length - 1] > 20)) apex.push(i);
      }
      const spots = [];
      for (const i of apex) { const outer = S[i].curvatureSigned > 0 ? -1 : 1; for (const k of [-16, -4, 8, 20]) spots.push([(i + k + n) % n, outer]); }
      for (let i = 0; i < n; i += Math.max(60, Math.floor(n / 10))) spots.push([i, rng.next() < 0.5 ? 1 : -1]);
      for (const [i, sg] of spots) {
        const s = S[i], r0 = T.rights[i];
        // mounted in the barrier line (cars can't drive through the pole; buildings sit right behind it downtown)
        const bo = T.barrierOffset ? (sg > 0 ? T.barrierOffset.R[i] : T.barrierOffset.L[i]) : 0;
        const off = bo > T.hw ? bo : T.hw + (T.sw || 3);
        const x = s.position.x + r0.x * sg * off, z = s.position.z + r0.z * sg * off;
        this.flags.push({ x, y: gy(x, z), z, yaw: Math.atan2(-s.tangent.x, -s.tangent.z) - Math.PI / 2, c: this.flags.length });
      }
    }
    this.maxPuffs = this.emitters.length ? (this.ctx.quality === 'low' ? 160 : 420) : 0;
    this._buildMeshes();
  }

  _buildMeshes() {
    const group = this.track.group;
    if (this.peds.length) {
      const base = new THREE.PlaneGeometry(1.0 * (CELL_W / CELL_H), 1.0);
      base.translate(0, 0.5, 0);
      const g = new THREE.InstancedBufferGeometry();
      g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('uv', base.attributes.uv);
      const n = this.peds.length;
      this.pedPos = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4); this.pedPos.setUsage(THREE.DynamicDrawUsage);
      this.pedData = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4); this.pedData.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('iPos', this.pedPos); g.setAttribute('iData', this.pedData);
      g.instanceCount = n;
      this.pedGeo = g; this._pedBase = base;
      this.pedMat = makePedMaterial();
      this.pedMesh = new THREE.Mesh(g, this.pedMat);
      this.pedMesh.frustumCulled = false; this.pedMesh.name = 'life:peds';
      group.add(this.pedMesh);
      const sb = new THREE.PlaneGeometry(1, 1);
      const sg = new THREE.InstancedBufferGeometry();
      sg.index = sb.index; sg.setAttribute('position', sb.attributes.position); sg.setAttribute('uv', sb.attributes.uv);
      this.pedShadow = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4); this.pedShadow.setUsage(THREE.DynamicDrawUsage);
      sg.setAttribute('iShadow', this.pedShadow); sg.instanceCount = n;
      this.blobGeo = sg; this._blobBase = sb; this.blobMat = makeBlobMaterial();
      this.blobMesh = new THREE.Mesh(sg, this.blobMat); this.blobMesh.frustumCulled = false; this.blobMesh.renderOrder = 1; this.blobMesh.name = 'life:pedShadows';
      group.add(this.blobMesh);
      const sun = this.track.environment?.preset?.sun;
      if (sun !== undefined) { const c = new THREE.Color(sun); this.pedMat.uniforms.uTint.value.setRGB(0.72 + 0.28 * c.r, 0.72 + 0.28 * c.g, 0.72 + 0.28 * c.b); }
    }
    if (this.birds.length) {
      this.birdGeo = birdGeometry();
      this.birdFlap = new THREE.InstancedBufferAttribute(new Float32Array(this.birds.length * 2), 2); this.birdFlap.setUsage(THREE.DynamicDrawUsage);
      this.birdGeo.setAttribute('iFlap', this.birdFlap);
      this.birdMat = makeBirdMaterial(this.white);
      this.birdMesh = new THREE.InstancedMesh(this.birdGeo, this.birdMat, this.birds.length);
      this.birdMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.birdMesh.frustumCulled = false; this.birdMesh.name = 'life:birds';
      group.add(this.birdMesh);
    }
    if (this.flags && this.flags.length) {
      const n = this.flags.length;
      const COLS = [0xff2a4a, 0xffd21a, 0x1e7bff, 0x22c55e, 0xff6ad5, 0xff8a1a, 0x16d0c8, 0xffffff];
      this.poleGeo = new THREE.CylinderGeometry(0.06, 0.09, 7.2, 6); this.poleGeo.translate(0, 3.6, 0);
      this.poleMat = new THREE.MeshLambertMaterial({ color: 0xe8e8ee });
      this.poleMesh = new THREE.InstancedMesh(this.poleGeo, this.poleMat, n);
      this.flagGeo = new THREE.PlaneGeometry(2.1, 1.25, 10, 1); this.flagGeo.translate(1.05, 6.45, 0);
      this.flagMat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
      this.flagMat.userData.uTime = { value: 0 };
      this.flagMat.onBeforeCompile = (sh) => {
        sh.uniforms.uTime = this.flagMat.userData.uTime;
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            float fx = clamp(position.x / 2.1, 0.0, 1.0);
            #ifdef USE_INSTANCING
              float ph = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
            #else
              float ph = 0.0;
            #endif
            transformed.z += sin(uTime * 7.0 - position.x * 2.4 + ph) * 0.22 * fx;
            transformed.y -= fx * fx * 0.12 * (1.0 + 0.5 * sin(uTime * 3.0 + ph));`);
      };
      this.flagMat.customProgramCacheKey = () => 'wreck-flag';
      this.flagMesh = new THREE.InstancedMesh(this.flagGeo, this.flagMat, n);
      const col = new THREE.Color();
      for (let i = 0; i < n; i++) {
        const f = this.flags[i];
        _q.setFromEuler(_e.set(0, f.yaw, 0)); _s.set(1, 1, 1);
        _m4.compose(_v.set(f.x, f.y, f.z), _q, _s);
        this.poleMesh.setMatrixAt(i, _m4); this.flagMesh.setMatrixAt(i, _m4);
        this.flagMesh.setColorAt(i, col.setHex(COLS[f.c % COLS.length]));
      }
      this.poleMesh.castShadow = true; this.flagMesh.castShadow = true;
      this.poleMesh.name = 'life:poles'; this.flagMesh.name = 'life:flags';
      this.poleMesh.computeBoundingSphere(); this.flagMesh.computeBoundingSphere();
      group.add(this.poleMesh, this.flagMesh);
    }
    if (this.maxPuffs) {
      const base = new THREE.PlaneGeometry(1, 1);
      const g = new THREE.InstancedBufferGeometry();
      g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('uv', base.attributes.uv);
      this.puffPos = new THREE.InstancedBufferAttribute(new Float32Array(this.maxPuffs * 4), 4); this.puffPos.setUsage(THREE.DynamicDrawUsage);
      this.puffCol = new THREE.InstancedBufferAttribute(new Float32Array(this.maxPuffs * 4), 4); this.puffCol.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('iPos', this.puffPos); g.setAttribute('iCol', this.puffCol);
      g.instanceCount = 0;
      this.puffGeo = g; this._puffBase = base; this.puffMat = makePuffMaterial();
      this.puffMesh = new THREE.Mesh(g, this.puffMat); this.puffMesh.frustumCulled = false; this.puffMesh.renderOrder = 3; this.puffMesh.name = 'life:puffs';
      group.add(this.puffMesh);
      this.puffs = []; // {x,y,z,vx,vy,vz,t,life,size,kind}
    }
    this._writeAll();
  }

  _writeAll() {
    for (let i = 0; i < this.peds.length; i++) this._writePed(i);
    if (this.pedPos) { this.pedPos.needsUpdate = true; this.pedData.needsUpdate = true; this.pedShadow.needsUpdate = true; }
    for (let i = 0; i < this.birds.length; i++) this._writeBird(i);
    if (this.birdMesh) { this.birdMesh.instanceMatrix.needsUpdate = true; this.birdFlap.needsUpdate = true; }
  }

  _writePed(i) {
    const p = this.peds[i], a = this.pedPos.array, d = this.pedData.array;
    a[i * 4] = p.x; a[i * 4 + 1] = p.y; a[i * 4 + 2] = p.z; a[i * 4 + 3] = p.scale;
    const frame = p.frame || 0;
    d[i * 4] = (p.ch % 2) * 4 + frame; d[i * 4 + 1] = p.ch >> 1; d[i * 4 + 2] = p.roll; d[i * 4 + 3] = p.mirror;
    const s = this.pedShadow.array, h = Math.max(0, p.y - p.gy);
    s[i * 4] = p.x; s[i * 4 + 1] = p.gy + 0.03; s[i * 4 + 2] = p.z; s[i * 4 + 3] = (Math.abs(p.roll) > 1 ? 1.5 : 0.95) / (1 + h * 0.35);
  }

  _writeBird(i) {
    const b = this.birds[i];
    _e.set(b.fly ? Math.max(-0.5, Math.min(0.6, -b.vy * 0.08)) : 0, b.yaw, 0);
    _q.setFromEuler(_e);
    const s = b.scale * b.vis;
    _s.set(s, s, s);
    _m4.compose(_v.set(b.x, b.y, b.z), _q, _s);
    this.birdMesh.setMatrixAt(i, _m4);
    this.birdFlap.array[i * 2] = b.fly; this.birdFlap.array[i * 2 + 1] = b.phase;
  }

  _cars() {
    const m = this.ctx.game?.mode;
    const cars = m && m.cars;
    if (!cars) return null;
    return cars.values ? cars.values() : cars;
  }

  update(dt, camera) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.05);
    this.time += dt;
    if (this.birdMat) this.birdMat.userData.uTime.value = this.time % 1000;
    if (this.flagMat) this.flagMat.userData.uTime.value = this.time % 1000;
    const cam = camera ? camera.position : null;
    // gather car positions once (no allocation: reuse array)
    const cl = this._carList || (this._carList = []);
    cl.length = 0;
    const it = this._cars();
    if (it) for (const c of it) { if (c && c.position && Number.isFinite(c.position.x)) cl.push(c); }
    const blasts = this.blasts;
    const t0 = this._stats ? performance.now() : 0;
    try {
      if (this.pedMesh) this._updatePeds(dt, cam, cl, blasts);
      if (this.birdMesh) this._updateBirds(dt, cam, cl, blasts);
      if (this.puffMesh) this._updatePuffs(dt, cam);
    } catch (e) { console.error('[life] update', e); }
    blasts.length = 0;
    if (this._stats) {
      this._ms = (this._ms || 0) + performance.now() - t0; this._n = (this._n || 0) + 1;
      if (this._n >= 240) { console.log(`[life] update ${(this._ms / this._n).toFixed(3)}ms peds=${this.peds.length} birds=${this.birds.length}`); this._ms = 0; this._n = 0; }
    }
  }

  _updatePeds(dt, cam, cars, blasts) {
    const G = -9.81 * 1.25, T = this.track;
    let dirty = false;
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      if (cam) { const dx = p.x - cam.x, dz = p.z - cam.z; if (dx * dx + dz * dz > 170 * 170 && p.state < 3) continue; }
      p.t += dt;
      // nearest car threat
      let threat = null, td2 = 1e9;
      for (const c of cars) {
        const dx = c.position.x - p.x, dz = c.position.z - p.z, dy = c.position.y - p.y;
        const d2 = dx * dx + dz * dz;
        if (d2 < td2 && Math.abs(dy) < 6) { td2 = d2; threat = c; }
      }
      const spd = threat ? (threat.speed ?? threat.velocity?.length?.() ?? 0) : 0;
      // explosions launch / scare
      for (const b of blasts) {
        const dx = p.x - b.x, dz = p.z - b.z, d2 = dx * dx + dz * dz;
        if (d2 < b.r * b.r) {
          const d = Math.sqrt(d2) || 1, k = 1 - d / b.r;
          if (k > 0.45 && p.state !== 3) { this._launch(p, dx / d * 9 * k, 7 + 8 * k, dz / d * 9 * k); }
          else if (p.state < 2) { p.state = 1; p.t = 0; p.fx = dx / d; p.fz = dz / d; }
        }
      }
      if (p.state === 3) { // launched (ballistic, spinning)
        p.vy += G * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.roll += p.spin * dt;
        const gy = p.gy;
        if (p.y <= gy && p.vy < 0) {
          p.y = gy;
          if (Math.abs(p.vy) > 6) { p.vy = -p.vy * 0.3; p.vx *= 0.5; p.vz *= 0.5; p.spin *= 0.4; this.ctx.fx?.dust?.(_v.set(p.x, gy + 0.2, p.z), 0.5); }
          else { p.state = 4; p.t = 0; p.roll = p.roll % (Math.PI * 2); p.roll = (p.roll > Math.PI ? p.roll - Math.PI * 2 : p.roll < -Math.PI ? p.roll + Math.PI * 2 : p.roll) > 0 ? Math.PI / 2 : -Math.PI / 2; p.frame = 2; }
        }
        dirty = true; this._writePed(i); continue;
      }
      if (p.state === 4) { // lying flat, then get up
        if (p.t > 1.8) { p.roll *= Math.max(0, 1 - dt * 6); if (Math.abs(p.roll) < 0.05) { p.roll = 0; p.state = 5; p.t = 0; } }
        dirty = true; this._writePed(i); continue;
      }
      // hit by a car?
      if (threat && td2 < 2.2 * 2.2 && spd > 5) {
        const v = threat.velocity || _v.set(0, 0, 0);
        this._launch(p, v.x * 0.85 + (p.x - threat.position.x) * 2, 6 + Math.min(10, spd * 0.35), v.z * 0.85 + (p.z - threat.position.z) * 2);
        bus.emit('life:ped-hit', { car: threat, position: _v.set(p.x, p.y + 1, p.z).clone() });
        this.ctx.fx?.dust?.(_v.set(p.x, p.y + 0.4, p.z), 0.6);
        dirty = true; this._writePed(i); continue;
      }
      const near = threat && td2 < (spd > 4 ? 15 * 15 : 5 * 5);
      if (p.state === 0 || p.state === 5) { // idle / walking home
        if (near) {
          p.state = 1; p.t = 0;
          const dx = p.x - threat.position.x, dz = p.z - threat.position.z, d = Math.hypot(dx, dz) || 1;
          // run away from the car, biased away from the road
          let fx = dx / d + p.ax * 1.2, fz = dz / d + p.az * 1.2; const fl = Math.hypot(fx, fz) || 1;
          p.fx = fx / fl; p.fz = fz / fl;
          p.dive = Math.random() < 0.45 ? 0.25 + Math.random() * 0.5 : -1; p.dived = false; p.diving = false; p.vy = 0; p.calm = 0;
        } else if (p.state === 5) {
          const dx = p.hx - p.x, dz = p.hz - p.z, d = Math.hypot(dx, dz);
          if (d < 0.2) { p.state = 0; p.frame = 0; }
          else { const s = Math.min(d, 1.6 * dt); p.x += dx / d * s; p.z += dz / d * s; p.mirror = dx * (cam ? 1 : 1) > 0 ? 1 : -1; p.frame = 2 + (Math.floor(p.t * 5) & 1); p.y = p.gy; }
        } else {
          // fans wave at nearby fast cars, others idle with a little bob
          const cheer = p.fan && threat && td2 < 40 * 40 && spd > 8;
          p.frame = cheer ? ((Math.floor((p.t + p.phase) * 4) & 1) ? 1 : 0) : (Math.sin(p.t * 0.7 + p.phase) > 0.93 ? 1 : 0);
          if (cheer) p.y = p.gy + Math.max(0, Math.sin((p.t + p.phase) * 9)) * 0.18;
        }
        dirty = true; this._writePed(i); continue;
      }
      if (p.state === 1) { // panic run (+ optional dive)
        const run = 6.2;
        if (p.dive > 0 && p.t > p.dive && !p.dived) { p.dived = true; p.vy = 3.2; p.diving = true; }
        if (p.diving) {
          p.vy += G * dt; p.y += p.vy * dt;
          p.roll += (-(p.fx * (cam ? 1 : 1)) >= 0 ? 1 : -1) * dt * 9; if (Math.abs(p.roll) > Math.PI / 2) p.roll = Math.sign(p.roll) * Math.PI / 2;
          const gy = p.gy;
          if (p.y <= gy) { p.y = gy; p.vy = 0; p.diving = false; p.state = 4; p.t = 0.6; p.roll = Math.sign(p.roll || 1) * Math.PI / 2; }
        }
        const dh = Math.hypot(p.x - p.hx, p.z - p.hz);
        const sp = dh > 7 ? 0 : run;
        p.x += p.fx * sp * dt; p.z += p.fz * sp * dt;
        { // stay between the kerb and the barrier: clamp the lateral offset from home
          const lat = (p.x - p.hx) * p.ax + (p.z - p.hz) * p.az;
          const cl = lat > p.room ? lat - p.room : lat < -1.2 ? lat + 1.2 : 0;
          if (cl) { p.x -= cl * p.ax; p.z -= cl * p.az; }
        }
        if (!p.diving) p.y = p.gy;
        p.mirror = p.fx >= 0 ? 1 : -1;
        p.frame = sp > 0 ? 2 + (Math.floor(p.t * 10) & 1) : 2 + (Math.floor(p.t * 4) & 1);
        if (!near) { p.calm += dt; if (p.calm > 3 && !p.diving) { p.state = 5; p.t = 0; p.calm = 0; } } else p.calm = 0;
        dirty = true; this._writePed(i); continue;
      }
    }
    if (dirty) { this.pedPos.needsUpdate = true; this.pedData.needsUpdate = true; this.pedShadow.needsUpdate = true; }
  }

  _launch(p, vx, vy, vz) {
    p.state = 3; p.t = 0; p.vx = vx; p.vy = vy; p.vz = vz; p.diving = false;
    p.spin = (Math.random() < 0.5 ? -1 : 1) * (7 + Math.random() * 8);
    p.frame = 2;
  }

  _updateBirds(dt, cam, cars, blasts) {
    let dirty = false;
    for (const f of this.flocks) {
      if (cam && f.state === 0) { const dx = f.x - cam.x, dz = f.z - cam.z; if (dx * dx + dz * dz > 160 * 160) continue; }
      f.t += dt;
      let scare = null;
      if (f.state === 0) {
        for (const c of cars) { const dx = c.position.x - f.x, dz = c.position.z - f.z; if (dx * dx + dz * dz < 16 * 16 && Math.abs(c.position.y - f.y) < 8) { scare = c; break; } }
        for (const b of blasts) { const dx = f.x - b.x, dz = f.z - b.z; if (dx * dx + dz * dz < b.r * b.r * 1.5) scare = scare || { position: _v.set(b.x, b.y, b.z) }; }
        if (scare) {
          f.state = 1; f.t = 0;
          const sx = scare.position.x, sz = scare.position.z;
          for (const b of f.birds) {
            const dx = b.x - sx, dz = b.z - sz, d = Math.hypot(dx, dz) || 1;
            const a = Math.atan2(dx / d, dz / d) + (Math.random() - 0.5) * 1.4;
            const hs = 5 + Math.random() * 4;
            b.vx = Math.sin(a) * hs; b.vz = Math.cos(a) * hs; b.vy = 4 + Math.random() * 3.5;
            b.yaw = Math.atan2(b.vx, b.vz); b.fly = 1; b.delay = Math.random() * 0.25;
          }
        }
      }
      for (const b of f.birds) {
        if (f.state === 0) { // pecking
          const peck = Math.sin(this.time * 3 + b.phase) > 0.8;
          b.y = b.hy + (peck ? -0.02 : 0);
          if (Math.random() < dt * 0.3) b.yaw += (Math.random() - 0.5) * 2;
        } else if (f.state === 1) { // fleeing
          if (b.delay > 0) { b.delay -= dt; continue; }
          b.vy = Math.max(b.vy - dt * 1.5, 1.2);
          b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
          b.yaw += Math.sin(this.time * 1.3 + b.phase) * dt * 0.6;
          if (f.t > 6) b.vis = Math.max(0, b.vis - dt * 0.8);
        } else { // returning: pop back home (scale in)
          b.x = b.hx; b.z = b.hz; b.y = b.hy; b.fly = 0; b.vis = Math.min(1, b.vis + dt * 1.5);
        }
        dirty = true;
      }
      if (f.state === 1 && f.t > 8) {
        // come back only when no car is around
        let clear = true;
        for (const c of cars) { const dx = c.position.x - f.x, dz = c.position.z - f.z; if (dx * dx + dz * dz < 40 * 40) { clear = false; break; } }
        if (clear && f.t > 14) { f.state = 2; f.t = 0; for (const b of f.birds) { b.vis = 0; b.fly = 0; } }
      } else if (f.state === 2 && f.t > 1) { f.state = 0; f.t = 0; for (const b of f.birds) b.vis = 1; }
    }
    if (dirty) {
      for (let i = 0; i < this.birds.length; i++) this._writeBird(i);
      this.birdMesh.instanceMatrix.needsUpdate = true; this.birdFlap.needsUpdate = true;
    }
  }

  _updatePuffs(dt, cam) {
    const P = this.puffs, G = -9.81;
    for (const e of this.emitters) {
      if (cam) { const dx = e.x - cam.x, dz = e.z - cam.z; if (dx * dx + dz * dz > 140 * 140) continue; }
      e.acc += dt * (e.kind === 0 ? 7 : 26);
      e.ang += dt * 1.6;
      while (e.acc >= 1 && P.length < this.maxPuffs) {
        e.acc -= 1;
        if (e.kind === 0) { // steam: slow rising, growing, drifting puffs (pulsing vent)
          const pulse = 0.6 + 0.4 * Math.sin(this.time * 1.7 + e.phase);
          P.push({ x: e.x + (Math.random() - 0.5) * 0.5, y: e.y, z: e.z + (Math.random() - 0.5) * 0.5, vx: 0.25 + (Math.random() - 0.5) * 0.4, vy: 1.6 + Math.random() * 1.2 * pulse, vz: (Math.random() - 0.5) * 0.4, t: 0, life: 2.4 + Math.random(), size: 0.7, kind: 0 });
        } else { // sprinkler: rotating water jet arcs
          const a = Math.sin(e.ang) * 1.3 + e.phase, sp = 5.5 + Math.random() * 1.2;
          P.push({ x: e.x, y: e.y + 0.3, z: e.z, vx: Math.cos(a) * sp, vy: 3.6 + Math.random() * 0.8, vz: Math.sin(a) * sp, t: 0, life: 1.0, size: 0.22, kind: 1, y0: e.y });
        }
      }
      if (e.acc > 1) e.acc = 1;
    }
    const pa = this.puffPos.array, ca = this.puffCol.array;
    let w = 0;
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      p.t += dt;
      if (p.t >= p.life) continue;
      if (p.kind === 1) { p.vy += G * dt; if (p.y < p.y0 - 0.1) continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.kind === 0) { p.vy *= 1 - dt * 0.35; p.size += dt * 1.6; }
      const k = p.t / p.life;
      P[w++] = p;
      const j = (w - 1) * 4;
      pa[j] = p.x; pa[j + 1] = p.y; pa[j + 2] = p.z; pa[j + 3] = p.size;
      if (p.kind === 0) { ca[j] = 1; ca[j + 1] = 1; ca[j + 2] = 1; ca[j + 3] = 0.3 * Math.min(1, k * 6) * (1 - k); }
      else { ca[j] = 0.75; ca[j + 1] = 0.9; ca[j + 2] = 1; ca[j + 3] = 0.75 * (1 - k * k); }
    }
    P.length = w;
    this.puffGeo.instanceCount = w;
    if (w) { this.puffPos.needsUpdate = true; this.puffCol.needsUpdate = true; }
  }

  dispose() {
    try { this._sub?.(); } catch {}
    if (typeof this._sub === 'object') try { bus.off?.('explosion', this._sub); } catch {}
    for (const m of [this.pedMesh, this.birdMesh, this.blobMesh]) if (m) m.parent?.remove(m);
    this._pedBase?.dispose(); this.pedGeo?.dispose(); this.pedMat?.dispose();
    this._blobBase?.dispose(); this.blobGeo?.dispose(); this.blobMat?.dispose();
    this.birdGeo?.dispose(); this.birdMat?.dispose(); this.birdMesh?.dispose?.();
    if (this.puffMesh) this.puffMesh.parent?.remove(this.puffMesh);
    for (const m of [this.poleMesh, this.flagMesh]) if (m) { m.parent?.remove(m); m.dispose?.(); }
    this.poleGeo?.dispose(); this.poleMat?.dispose(); this.flagGeo?.dispose(); this.flagMat?.dispose();
    this._puffBase?.dispose(); this.puffGeo?.dispose(); this.puffMat?.dispose(); this.puffs = [];
    this.peds = []; this.birds = []; this.flocks = [];
  }
}
