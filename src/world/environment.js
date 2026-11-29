// WORLD: sky, sun, fog, ambient light, clouds, distant silhouettes and PMREM environment for a theme/time of day.
// Contract: createEnvironment(scene, {theme, timeOfDay, renderer, quality}) -> { sun: THREE.DirectionalLight, update(dt, camera), dispose(), fogColor }
//   extra: env.hemi, env.preset, env.sunDirection (unit Vector3 pointing TO the sun), env.skyColor(top), env.horizonColor
// USER REQUIREMENT: bright + cheerful. All presets (even night) are tuned to stay readable and saturated.
import * as THREE from 'three';
import { getTex } from './textures.js';
import { makeRng } from '../core/rng.js';

const PRESETS = {
  day: {
    top: 0x1f6fe8, mid: 0x6aaef8, horizon: 0xc4e4ff, bottom: 0xdcebf5, sun: 0xfff0d2, sunI: 3.3, sunEl: 52, sunAz: 38,
    hemiSky: 0xcfe4ff, hemiGround: 0x9a8a66, hemiI: 1.35, fog: 0xc9e3fb, fogNear: 160, fogFar: 1100, exposure: 1.0,
    cloud: 0xffffff, cloudShade: 0xdfe8f5, silhouette: 0x9fbedc, envI: 0.75, glow: 0xfff3c4,
  },
  sunset: {
    // golden hour, punchy (not hazy/beige): saturated warm key light + cool blue sky fill -> readable warm/cool contrast
    top: 0x1a62e0, mid: 0xffb877, horizon: 0xff9440, bottom: 0xffbc80, sun: 0xffc47c, sunI: 4.2, sunEl: 24, sunAz: 250,
    hemiSky: 0xc4d8ff, hemiGround: 0x9a6c48, hemiI: 1.3, fog: 0xffc38c, fogNear: 340, fogFar: 1750, exposure: 1.04,
    cloud: 0xfff0e0, cloudShade: 0xf5a878, silhouette: 0xc0907e, envI: 0.8, glow: 0xffa040, grade: { saturation: 1.18, contrast: 0.48 },
  },
  dawn: {
    top: 0x4a86e8, mid: 0xfff0f0, horizon: 0xffd2c4, bottom: 0xf3dcd2, sun: 0xffe2c4, sunI: 2.9, sunEl: 16, sunAz: 100,
    hemiSky: 0xf0dcff, hemiGround: 0x8a7a70, hemiI: 1.35, fog: 0xf1d8d4, fogNear: 140, fogFar: 950, exposure: 1.05,
    cloud: 0xfff4f4, cloudShade: 0xe6b9c8, silhouette: 0xb9a7c4, envI: 0.75, glow: 0xffc4a0,
  },
  // FIX-FOREST: autumn golden afternoon — warm key light but a high sun (no long shadows over forest roads), blue sky
  autumn: {
    top: 0x2470e0, mid: 0x86bcf4, horizon: 0xffe2b8, bottom: 0xf2dcc0, sun: 0xffdcaa, sunI: 3.7, sunEl: 40, sunAz: 225,
    hemiSky: 0xd8e6ff, hemiGround: 0xa88454, hemiI: 1.45, fog: 0xf6e0bc, fogNear: 240, fogFar: 1350, exposure: 1.03,
    cloud: 0xfff8ee, cloudShade: 0xf2cfa8, silhouette: 0xc0a888, envI: 0.8, glow: 0xffcc80, grade: { saturation: 1.12, contrast: 0.4 },
  },
  overcast: {
    top: 0x8fa8c4, horizon: 0xe4eaf0, bottom: 0xe8ecf0, sun: 0xffffff, sunI: 1.6, sunEl: 60, sunAz: 30,
    hemiSky: 0xeef3fa, hemiGround: 0x8a8a80, hemiI: 2.1, fog: 0xdfe5ec, fogNear: 110, fogFar: 750, exposure: 1.08,
    cloud: 0xf4f6f8, cloudShade: 0xc4ccd6, silhouette: 0xb4bec8, envI: 0.9, glow: 0xffffff,
  },
  night: {
    top: 0x0c1d55, horizon: 0x4462a8, bottom: 0x22305a, sun: 0xb4c4ff, sunI: 1.3, sunEl: 40, sunAz: 140,
    hemiSky: 0x7f92d8, hemiGround: 0x403a50, hemiI: 1.25, fog: 0x34477e, fogNear: 120, fogFar: 800, exposure: 1.25,
    cloud: 0x8090c0, cloudShade: 0x40507a, silhouette: 0x26346a, envI: 0.7, glow: 0xdfe8ff, stars: true,
  },
};

const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * p;
  gl_Position.z = gl_Position.w * 0.99999;
}`;
const SKY_FRAG = /* glsl */`
uniform vec3 uTop, uMid, uHorizon, uBottom, uSunDir, uSunColor, uGlow;
uniform float uStars;
varying vec3 vDir;
float hash(vec3 p){ p = fract(p*0.3183099+.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col;
  if (h > 0.0) {
    float t = pow(clamp(h, 0.0, 1.0), 0.6);
    col = t < 0.22 ? mix(uHorizon, uMid, t / 0.22) : mix(uMid, uTop, smoothstep(0.0, 1.0, (t - 0.22) / 0.78));
  } else {
    col = mix(uHorizon, uBottom, clamp(-h * 4.0, 0.0, 1.0));
  }
  float sd = max(dot(d, uSunDir), 0.0);
  col += uGlow * (pow(sd, 6.0) * 0.35 + pow(sd, 64.0) * 0.6);
  col += uGlow * 0.18 * pow(sd, 2.0) * (1.0 - clamp(abs(h) * 3.0, 0.0, 1.0));
  float disc = smoothstep(0.9993, 0.9996, sd);
  col = mix(col, uSunColor * 3.0, disc);
  if (uStars > 0.5 && h > 0.05) {
    vec3 q = floor(d * 380.0);
    float s = step(0.9975, hash(q));
    col += vec3(s) * 0.9 * clamp(h * 3.0, 0.0, 1.0);
  }
  gl_FragColor = vec4(col, 1.0);
}`;

function makeSkyMaterial(p, sunDir) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTop: { value: new THREE.Color(p.top) }, uMid: { value: new THREE.Color(p.mid ?? new THREE.Color(p.top).lerp(new THREE.Color(p.horizon), 0.5).getHex()) }, uHorizon: { value: new THREE.Color(p.horizon) }, uBottom: { value: new THREE.Color(p.bottom) },
      uSunDir: { value: sunDir.clone() }, uSunColor: { value: new THREE.Color(p.sun) }, uGlow: { value: new THREE.Color(p.glow) },
      uStars: { value: p.stars ? 1 : 0 },
    },
    vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
  });
}

/** Distant silhouettes (city skyline / hills / cranes) as one merged mesh. */
function buildSilhouettes(theme, p, rng) {
  const pos = [], colArr = [], idx = [];
  const base = new THREE.Color(p.silhouette), far = new THREE.Color(p.horizon);
  const pushBox = (cx, cz, w, h, d, yaw, c) => {
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const corners = [];
    for (const [lx, lz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]) corners.push([cx + lx * cs + lz * sn, cz - lx * sn + lz * cs]);
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4];
      const k = pos.length / 3;
      const sh = (i % 2) ? 1 : 0.9;
      pos.push(a[0], -20, a[1], b[0], -20, b[1], b[0], h, b[1], a[0], h, a[1]);
      for (let j = 0; j < 4; j++) colArr.push(c.r * sh, c.g * sh, c.b * sh);
      idx.push(k, k + 1, k + 2, k, k + 2, k + 3, k, k + 2, k + 1, k, k + 3, k + 2);
    }
  };
  const pushHill = (cx, cz, r, h, c) => {
    const seg = 7;
    const k0 = pos.length / 3;
    pos.push(cx, h, cz); colArr.push(c.r * 1.05, c.g * 1.05, c.b * 1.05);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const rr = r * (0.8 + 0.4 * rng.next());
      pos.push(cx + Math.cos(a) * rr, -20, cz + Math.sin(a) * rr); colArr.push(c.r * 0.92, c.g * 0.92, c.b * 0.92);
    }
    for (let i = 0; i < seg; i++) idx.push(k0, k0 + 1 + i + 1, k0 + 1 + i, k0, k0 + 1 + i, k0 + 1 + i + 1);
  };
  const R0 = 1250;
  const hillCol = base.clone().lerp(far, 0.45);
  const forestHill = theme === 'forest' ? new THREE.Color(0x5a9a6a).lerp(far, 0.5) : null;
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2 + rng.range(-0.05, 0.05);
    const r = R0 + rng.range(80, 220);
    pushHill(Math.cos(a) * r, Math.sin(a) * r, rng.range(150, 320), rng.range(60, theme === 'suburb' ? 190 : theme === 'forest' ? 230 : 140), forestHill || hillCol);
  }
  if (theme === 'forest') {
    // FIX-FOREST: a ragged treeline of pine silhouettes in front of the hills (crossed triangles, hazed towards the horizon)
    const pine = new THREE.Color(0x3f8a58);
    const pushPine = (cx, cz, w, h, c) => {
      for (const [ux, uz] of [[1, 0], [0, 1]]) {
        const k = pos.length / 3;
        pos.push(cx - ux * w, -20, cz - uz * w, cx + ux * w, -20, cz + uz * w, cx, h, cz);
        for (let j = 0; j < 3; j++) colArr.push(c.r * (j === 2 ? 1.08 : 0.92), c.g * (j === 2 ? 1.08 : 0.92), c.b * (j === 2 ? 1.08 : 0.92));
        idx.push(k, k + 1, k + 2, k, k + 2, k + 1);
      }
    };
    for (let i = 0; i < 900; i++) {
      const a = rng.next() * Math.PI * 2, r = rng.range(880, 1180);
      const c = pine.clone().lerp(far, 0.25 + (r - 880) / 300 * 0.35 + rng.range(0, 0.1));
      pushPine(Math.cos(a) * r, Math.sin(a) * r, rng.range(9, 16), rng.range(26, 58), c);
    }
  }
  if (theme === 'downtown' || theme === 'beach' || theme === 'industrial') {
    const n = theme === 'downtown' ? 120 : 60;
    for (let i = 0; i < n; i++) {
      const a = rng.next() * Math.PI * 2;
      const r = R0 - rng.range(0, 160);
      const c = base.clone().lerp(far, rng.range(0.05, 0.4));
      const h = theme === 'downtown' ? rng.range(40, 220) : rng.range(20, 70);
      pushBox(Math.cos(a) * r, Math.sin(a) * r, rng.range(25, 60), h, rng.range(25, 60), a, c);
    }
  }
  if (theme === 'industrial') {
    for (let i = 0; i < 10; i++) {
      const a = rng.next() * Math.PI * 2, r = R0 - rng.range(20, 120);
      const cx = Math.cos(a) * r, cz = Math.sin(a) * r, c = base.clone().lerp(far, 0.2);
      pushBox(cx, cz, 6, 90, 6, a, c); pushBox(cx + Math.cos(a + 1.57) * 30, cz + Math.sin(a + 1.57) * 30, 70, 8, 6, a + 1.57, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
  m.frustumCulled = false; m.renderOrder = -9;
  return m;
}

function buildClouds(p, rng, count) {
  const pos = [], uv = [], colArr = [], idx = [];
  const ct = new THREE.Color(p.cloud), cb = new THREE.Color(p.cloudShade);
  for (let i = 0; i < count; i++) {
    const a = rng.next() * Math.PI * 2;
    const r = rng.range(500, 1150);
    const y = rng.range(130, 330) * (r / 900);
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r;
    const puffs = rng.int(3, 6);
    const w0 = rng.range(90, 200);
    for (let k = 0; k < puffs; k++) {
      const w = w0 * rng.range(0.55, 1.0), h = w * rng.range(0.45, 0.65);
      const off = (k - puffs / 2) * w0 * 0.38 + rng.range(-15, 15);
      const tx = -Math.sin(a), tz = Math.cos(a);
      const px = cx + tx * off, pz = cz + tz * off, py = y + rng.range(-12, 18);
      const k0 = pos.length / 3;
      pos.push(px - tx * w / 2, py - h / 2, pz - tz * w / 2, px + tx * w / 2, py - h / 2, pz + tz * w / 2,
        px + tx * w / 2, py + h / 2, pz + tz * w / 2, px - tx * w / 2, py + h / 2, pz - tz * w / 2);
      uv.push(0, 0, 1, 0, 1, 1, 0, 1);
      for (const c of [cb, cb, ct, ct]) colArr.push(c.r, c.g, c.b);
      idx.push(k0, k0 + 1, k0 + 2, k0, k0 + 2, k0 + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
  g.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ map: getTex('cloud'), vertexColors: true, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide });
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false; m.renderOrder = -8;
  return m;
}

export function createEnvironment(scene, { theme = 'downtown', timeOfDay = 'day', renderer = null, quality = 'high', seed = 7 } = {}) {
  const p = PRESETS[timeOfDay] || PRESETS.day;
  const rng = makeRng(seed * 31 + 5);
  const glr = renderer ? (renderer.isWebGLRenderer ? renderer : renderer.renderer) : null;
  const root = new THREE.Group(); root.name = 'environment';
  scene.add(root);

  const el = THREE.MathUtils.degToRad(p.sunEl), az = THREE.MathUtils.degToRad(p.sunAz);
  const sunDir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).normalize();

  const skyGeo = new THREE.SphereGeometry(1800, 32, 16);
  const skyMat = makeSkyMaterial(p, sunDir);
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.frustumCulled = false; sky.renderOrder = -10;
  root.add(sky);
  scene.background = new THREE.Color(p.horizon);
  scene.fog = new THREE.Fog(p.fog, p.fogNear, p.fogFar);

  const far = new THREE.Group(); root.add(far);
  const silhouettes = buildSilhouettes(theme, p, rng); far.add(silhouettes);
  const clouds = buildClouds(p, rng, quality === 'low' ? 14 : 26); far.add(clouds);

  const hemi = new THREE.HemisphereLight(p.hemiSky, p.hemiGround, p.hemiI);
  root.add(hemi);
  const sun = new THREE.DirectionalLight(p.sun, p.sunI);
  sun.castShadow = quality !== 'low';
  const mapSize = quality === 'high' ? 2048 : 1024;
  sun.shadow.mapSize.set(mapSize, mapSize);
  const S = quality === 'high' ? 75 : 60;
  Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 700 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
  root.add(sun); root.add(sun.target);

  let envRT = null;
  if (glr) {
    try {
      const pm = new THREE.PMREMGenerator(glr);
      const envScene = new THREE.Scene();
      const envSky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), makeSkyMaterial(p, sunDir));
      envScene.add(envSky);
      const gnd = new THREE.Mesh(new THREE.CircleGeometry(90, 24), new THREE.MeshBasicMaterial({ color: new THREE.Color(p.hemiGround).multiplyScalar(0.9) }));
      gnd.rotation.x = -Math.PI / 2; gnd.position.y = -3; envScene.add(gnd);
      envRT = pm.fromScene(envScene, 0.02);
      scene.environment = envRT.texture;
      if ('environmentIntensity' in scene) scene.environmentIntensity = p.envI;
      envSky.geometry.dispose(); envSky.material.dispose(); gnd.geometry.dispose(); gnd.material.dispose();
      pm.dispose();
    } catch (e) { console.error('[world] PMREM failed', e); }
  }
  let prevExposure = null;
  if (glr) { prevExposure = glr.toneMappingExposure; glr.toneMappingExposure = p.exposure; }
  // per-preset colour grade (post.params); reapplied each frame so a pipeline rebuild (quality change) keeps it
  const grade = Object.assign({ saturation: 1, contrast: 0.32 }, p.grade || {});
  const postOf = () => (renderer && !renderer.isWebGLRenderer ? renderer.post : null);
  const applyGrade = () => { const pp = postOf()?.params; if (pp) { pp.saturation = grade.saturation; pp.contrast = grade.contrast; } };
  applyGrade();

  const _lp = new THREE.Vector3(), _fw = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3();
  _right.crossVectors(new THREE.Vector3(0, 1, 0), sunDir).normalize();
  _up.crossVectors(sunDir, _right).normalize();
  const texel = (2 * S) / mapSize;
  let time = 0;

  return {
    sun, hemi, preset: p, sunDirection: sunDir, fogColor: new THREE.Color(p.fog), horizonColor: new THREE.Color(p.horizon), skyColor: new THREE.Color(p.top),
    timeOfDay, group: root,
    update(dt, camera) {
      time += dt;
      applyGrade();
      if (!camera) return;
      const cp = camera.position;
      sky.position.copy(cp);
      far.position.set(cp.x, 0, cp.z);
      clouds.rotation.y = time * 0.002;
      camera.getWorldDirection(_fw); _fw.y = 0;
      if (_fw.lengthSq() > 1e-6) _fw.normalize();
      _lp.copy(cp).addScaledVector(_fw, S * 0.45);
      const r = Math.round(_lp.dot(_right) / texel) * texel;
      const u = Math.round(_lp.dot(_up) / texel) * texel;
      const f = _lp.dot(sunDir);
      _lp.set(0, 0, 0).addScaledVector(_right, r).addScaledVector(_up, u).addScaledVector(sunDir, f);
      sun.target.position.copy(_lp);
      sun.position.copy(_lp).addScaledVector(sunDir, 300);
      sun.target.updateMatrixWorld();
    },
    dispose() {
      scene.remove(root);
      skyGeo.dispose(); skyMat.dispose();
      silhouettes.geometry.dispose(); silhouettes.material.dispose();
      clouds.geometry.dispose(); clouds.material.dispose();
      sun.shadow?.map?.dispose?.(); sun.dispose?.();
      if (envRT) { if (scene.environment === envRT.texture) scene.environment = null; envRT.dispose(); }
      if (glr && prevExposure !== null) glr.toneMappingExposure = prevExposure;
      { const pp = postOf()?.params; if (pp) { pp.saturation = 1; pp.contrast = 0.32; } }
      scene.fog = null;
    },
  };
}

export const TIME_OF_DAY_PRESETS = Object.keys(PRESETS);
