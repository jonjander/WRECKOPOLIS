// WORLD: cheap ambient LIFE (cosmetic, local only, not networked — like props).
//   (Walkable/hittable pedestrians and dogs are 3D characters owned by the BLOOD MODE module, not this file.)
//   - Pigeon / seagull flocks: instanced low-poly birds (one draw call) pecking on the sidewalks that burst into the air
//     when a car comes near and come back later.
//   - Waving flag poles at corner apexes, steam vents (city/docks), rotating lawn sprinklers (suburbs/beach).
//   - Explosions scare the birds.
// API: const life = new LifeSystem(track, ctx); life.build(rng); life.update(dt, camera); life.dispose()
import * as THREE from 'three';
import { bus } from '../core/events.js';
import { args } from '../core/env.js';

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
    this.maxBirds = q === 'low' ? 48 : q === 'medium' ? 110 : 190;
    this.flocks = []; this.birds = [];
    this.time = 0;
    this.blasts = [];
    this._stats = !!args().stats;
    this._sub = bus.on('explosion', (e) => { if (e && e.position) this.blasts.push({ x: e.position.x, y: e.position.y, z: e.position.z, r: (e.radius || 8) * 1.8 }); });
  }

  /** Place flocks, flags and vents/sprinklers along the circuit sidewalks (birds also around an arena). */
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
        // lateral room behind the spot before the barrier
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
    if (!T.isArena && T.path && T.rights && theme !== 'forest') { // (no lawn sprinklers in the woods)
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
    for (let i = 0; i < this.birds.length; i++) this._writeBird(i);
    if (this.birdMesh) { this.birdMesh.instanceMatrix.needsUpdate = true; this.birdFlap.needsUpdate = true; }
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
      if (this.birdMesh) this._updateBirds(dt, cam, cl, blasts);
      if (this.puffMesh) this._updatePuffs(dt, cam);
    } catch (e) { console.error('[life] update', e); }
    blasts.length = 0;
    if (this._stats) {
      this._ms = (this._ms || 0) + performance.now() - t0; this._n = (this._n || 0) + 1;
      if (this._n >= 240) { console.log(`[life] update ${(this._ms / this._n).toFixed(3)}ms birds=${this.birds.length} flags=${this.flags?.length ?? 0} vents=${this.emitters?.length ?? 0}`); this._ms = 0; this._n = 0; }
    }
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
    for (const m of [this.birdMesh]) if (m) m.parent?.remove(m);
    this.birdGeo?.dispose(); this.birdMat?.dispose(); this.birdMesh?.dispose?.();
    if (this.puffMesh) this.puffMesh.parent?.remove(this.puffMesh);
    for (const m of [this.poleMesh, this.flagMesh]) if (m) { m.parent?.remove(m); m.dispose?.(); }
    this.poleGeo?.dispose(); this.poleMat?.dispose(); this.flagGeo?.dispose(); this.flagMat?.dispose();
    this._puffBase?.dispose(); this.puffGeo?.dispose(); this.puffMat?.dispose(); this.puffs = [];
    this.birds = []; this.flocks = [];
  }
}
