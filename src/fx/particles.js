// Instanced billboard particle pools (owned by FX).
//
// One ParticlePool = one draw call (InstancedBufferGeometry + custom ShaderMaterial, premultiplied blending).
// FX uses two pools: 'alpha' (smoke, dust, debris, blood, confetti; drawn first) and 'add' (fire, sparks,
// flashes, nitro; drawn on top), plus a long-lived ground 'decal' pool.
//
// Simulation runs on the CPU over struct-of-arrays typed buffers (zero allocations per frame); alive particles
// are kept dense ([0, count)) by swap-remove, so only count*16 floats are uploaded per frame.
// Per particle: position, velocity, gravity, drag, ground floor + bounce, rotation/spin, atlas frame,
// orientation mode (0 billboard, 1 velocity-stretched streak, 2 ground-flat), color/alpha/size over life
// through shared 4-stop ramps, tint, fake top-light shading and additive mix.
import * as THREE from 'three';

export const GRAVITY = 9.81 * 1.25;

// ------------------------------------------------------------------ shared ramps (color/alpha/size over life)
const RAMP_STRIDE = 24; // 4 stops x (t, r, g, b, a, s)
let rampData = new Float32Array(RAMP_STRIDE * 64);
let rampCount = 0;

function srgbToLinear(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }

/**
 * Define a ramp. stops: [[t, '#rrggbb' | [r,g,b] (linear), intensity, alpha, sizeMul], ...] (1..4 stops, t ascending).
 * Hex colors are sRGB and converted to linear (the scene renders in linear HDR); intensity > 1 = HDR (glows/blooms).
 */
export function defineRamp(stops) {
  if (rampCount * RAMP_STRIDE >= rampData.length) {
    const n = new Float32Array(rampData.length * 2); n.set(rampData); rampData = n;
  }
  const id = rampCount++;
  const o = id * RAMP_STRIDE;
  for (let k = 0; k < 4; k++) {
    const s = stops[Math.min(k, stops.length - 1)];
    let r, g, b;
    if (typeof s[1] === 'string') {
      const h = parseInt(s[1].slice(1), 16);
      r = srgbToLinear(((h >> 16) & 255) / 255); g = srgbToLinear(((h >> 8) & 255) / 255); b = srgbToLinear((h & 255) / 255);
    } else { [r, g, b] = s[1]; }
    const I = s[2] ?? 1;
    rampData[o + k * 6] = k < stops.length ? s[0] : 1 + k; // padded stops sit beyond t=1
    rampData[o + k * 6 + 1] = r * I; rampData[o + k * 6 + 2] = g * I; rampData[o + k * 6 + 3] = b * I;
    rampData[o + k * 6 + 4] = s[3] ?? 1; rampData[o + k * 6 + 5] = s[4] ?? 1;
  }
  return id;
}

// ------------------------------------------------------------------ shader
const VERT = /* glsl */`
precision highp float;
attribute vec4 iA; // pos.xyz, size
attribute vec4 iB; // rgb, alpha
attribute vec4 iC; // stretch velocity.xyz (mode 1), rotation
attribute vec4 iD; // frame + mode*64, floorY (soft ground fade), shade, addMix
uniform float uFogNear, uFogFar;
uniform float uNearFade;
varying vec2 vUv;
varying vec4 vCol;
varying float vShade, vAdd, vQy, vFog, vGround;
void main() {
  vec4 vp = viewMatrix * vec4(iA.xyz, 1.0);
  float size = iA.w;
  float modeF = floor(iD.x / 64.0 + 0.001);
  int mode = int(modeF + 0.5);
  float frame = iD.x - modeF * 64.0;
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float wy = iA.y;
  vec2 c = position.xy;
  if (mode == 1) {
    vec3 vv = (viewMatrix * vec4(iC.xyz, 0.0)).xyz;
    float L = length(vv.xy);
    vec2 dir = L > 1e-5 ? vv.xy / L : vec2(1.0, 0.0);
    vec2 perp = vec2(-dir.y, dir.x);
    float len = size + L;
    vec2 o2 = dir * (c.x * len - 0.5 * L) + perp * (c.y * size);
    vp.xy += o2;
    wy += o2.x * camR.y + o2.y * camU.y;
  } else if (mode == 2) {
    float cs = cos(iC.w), sn = sin(iC.w);
    vec2 r = vec2(cs * c.x - sn * c.y, sn * c.x + cs * c.y) * size;
    vp = viewMatrix * vec4(iA.x + r.x, iA.y, iA.z - r.y, 1.0); // -r.y keeps CCW winding facing up
  } else {
    float cs = cos(iC.w), sn = sin(iC.w);
    vec2 o2 = vec2(cs * c.x - sn * c.y, sn * c.x + cs * c.y) * size;
    vp.xy += o2;
    wy += o2.x * camR.y + o2.y * camU.y;
  }
  gl_Position = projectionMatrix * vp;
  float col = mod(frame, 8.0), row = floor(frame / 8.0 + 0.001);
  vec2 q = vec2(uv.x, 1.0 - uv.y) * 0.984 + 0.008;
  vUv = (vec2(col, row) + q) / vec2(8.0, 6.0);
  float nearF = mode == 2 ? 1.0 : smoothstep(uNearFade * 0.25, uNearFade, -vp.z);
  vCol = vec4(iB.rgb, iB.a * nearF);
  vShade = iD.z;
  vAdd = iD.w;
  vQy = uv.y;
  vFog = smoothstep(uFogNear, uFogFar, -vp.z);
  // soft ground intersection: fade the lower part of billboards that dip below the particle's floor
  vGround = mode == 2 ? 1.0 : (wy - iD.y) / max(0.05, size * 0.3);
}`;

const FRAG = /* glsl */`
precision highp float;
uniform sampler2D map;
uniform vec3 uFogColor;
uniform vec3 uLight;
uniform float uAdditive;
varying vec2 vUv;
varying vec4 vCol;
varying float vShade, vAdd, vQy, vFog, vGround;
void main() {
  vec4 t = texture2D(map, vUv);
  float a = vCol.a * t.a * clamp(vGround, 0.0, 1.0);
  if (a < 0.003) discard;
  float add = max(uAdditive, vAdd);
  vec3 lit = mix(uLight, vec3(1.0), add);
  vec3 col;
  if (vShade < 0.0) {
    // fire gradient: luminance picks between a deep red-orange rim and the (ramp/tint) core color
    float lum = t.r;
    col = vCol.rgb * mix(vec3(1.0, 0.3, 0.07) * 0.5, vec3(1.0), smoothstep(0.3, 0.95, lum)) * lit;
  } else {
    float shade = mix(1.0, 0.5 + 0.7 * vQy, vShade);
    col = vCol.rgb * t.rgb * shade * lit;
    // thin smoke edges scatter light: lift them toward a lit grey so dark smoke doesn't go inky-blue over the sky
    float edgeA = 1.0 - t.a;
    col = mix(col, lit * 0.5, vShade * edgeA * edgeA * 0.45);
  }
  col = mix(col, uFogColor * (1.0 - add), vFog * 0.85);
  gl_FragColor = vec4(col * a, a * (1.0 - add));
}`;

// ------------------------------------------------------------------ pool
export class ParticlePool {
  /**
   * @param {object} o
   * @param {number} o.max
   * @param {THREE.Texture} o.texture atlas
   * @param {boolean} [o.additive]
   * @param {number} [o.renderOrder]
   * @param {boolean} [o.decal] ground decals: polygon offset, no near fade
   */
  constructor({ max, texture, additive = false, renderOrder = 10, decal = false, sort = false }) {
    this.max = max;
    this.count = 0;
    const n = max;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.tint = new Float32Array(n * 3);
    this.svec = new Float32Array(n * 3); // fixed stretch vector (flag 2), e.g. car-relative nitro flames
    this.age = new Float32Array(n);
    this.life = new Float32Array(n);
    this.size = new Float32Array(n);
    this.rot = new Float32Array(n);
    this.rotV = new Float32Array(n);
    this.grav = new Float32Array(n);
    this.drag = new Float32Array(n);
    this.floor = new Float32Array(n);
    this.bounce = new Float32Array(n);
    this.stretch = new Float32Array(n);
    this.shade = new Float32Array(n);
    this.addMix = new Float32Array(n);
    this.frame = new Float32Array(n);
    this.mode = new Uint8Array(n);
    this.ramp = new Uint16Array(n);
    this.flags = new Uint8Array(n);
    this.cursor = 0;

    this.data = new Float32Array(n * 16);
    // optional back-to-front sorting (alpha pool): simulate into a staging buffer, radix-sort by view depth, copy in order
    this.sortEnabled = sort;
    if (sort) {
      this.stage = new Float32Array(n * 16);
      this.keys = new Uint32Array(n);
      this.keysTmp = new Uint32Array(n);
      this.counts = new Uint32Array(256);
      this._cp = new THREE.Vector3();
      this._cd = new THREE.Vector3(0, 0, -1);
    }
    const ib = new THREE.InstancedInterleavedBuffer(this.data, 16, 1);
    ib.setUsage(THREE.DynamicDrawUsage);
    this.ib = ib;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('iA', new THREE.InterleavedBufferAttribute(ib, 4, 0));
    geo.setAttribute('iB', new THREE.InterleavedBufferAttribute(ib, 4, 4));
    geo.setAttribute('iC', new THREE.InterleavedBufferAttribute(ib, 4, 8));
    geo.setAttribute('iD', new THREE.InterleavedBufferAttribute(ib, 4, 12));
    geo.instanceCount = 0;
    this.geometry = geo;
    this.uniforms = {
      map: { value: texture },
      uFogColor: { value: new THREE.Color(0xb8d4f0) },
      uFogNear: { value: 1e5 }, uFogFar: { value: 2e5 },
      uLight: { value: new THREE.Color(1.6, 1.58, 1.52) },
      uAdditive: { value: additive ? 1 : 0 },
      uNearFade: { value: decal ? 0 : 3.2 },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: decal, polygonOffsetFactor: decal ? -2 : 0, polygonOffsetUnits: decal ? -4 : 0,
      fog: false, toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.name = decal ? 'fx:decals' : additive ? 'fx:additive' : 'fx:alpha';
  }

  /**
   * Spawn one particle from a preset. Returns index or -1.
   * preset: {frame, frames?, mode?, life:[a,b], size:[a,b], ramp, grav?, drag?, spin?, rot?, stretch?, bounce?, shade?, addMix?, flutter?}
   */
  spawn(P, x, y, z, vx, vy, vz, sizeMul = 1, lifeMul = 1, floorY = -1e9, delay = 0, r = 1, g = 1, b = 1) {
    let i;
    if (this.count < this.max) i = this.count++;
    else { i = this.cursor; this.cursor = (this.cursor + 1) % this.max; } // pool full: recycle (oldest-ish)
    const i3 = i * 3;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.tint[i3] = r; this.tint[i3 + 1] = g; this.tint[i3 + 2] = b;
    this.age[i] = -delay;
    const L = P.life;
    this.life[i] = (L[0] + Math.random() * (L[1] - L[0])) * lifeMul;
    const S = P.size;
    this.size[i] = (S[0] + Math.random() * (S[1] - S[0])) * sizeMul;
    this.rot[i] = P.rot === false ? 0 : Math.random() * 6.2832;
    const sp = P.spin || 0;
    this.rotV[i] = (Math.random() * 2 - 1) * sp;
    this.grav[i] = P.grav || 0;
    this.drag[i] = P.drag || 0;
    this.floor[i] = floorY;
    this.bounce[i] = P.bounce || 0;
    this.stretch[i] = P.stretch || 0;
    this.shade[i] = P.shade || 0;
    this.addMix[i] = P.addMix || 0;
    this.frame[i] = P.frame + (P.frames > 1 ? Math.floor(Math.random() * P.frames) : 0);
    this.mode[i] = P.mode || 0;
    this.ramp[i] = P.ramp;
    this.flags[i] = P.flutter ? 1 : 0;
    return i;
  }

  /** Give particle i a fixed (world) stretch vector instead of velocity*stretch (mode 1). */
  setStretch(i, x, y, z) {
    if (i < 0) return;
    const i3 = i * 3;
    this.svec[i3] = x; this.svec[i3 + 1] = y; this.svec[i3 + 2] = z;
    this.flags[i] |= 2;
  }

  _kill(i) {
    const j = --this.count;
    if (i === j) return;
    const i3 = i * 3, j3 = j * 3;
    this.pos[i3] = this.pos[j3]; this.pos[i3 + 1] = this.pos[j3 + 1]; this.pos[i3 + 2] = this.pos[j3 + 2];
    this.vel[i3] = this.vel[j3]; this.vel[i3 + 1] = this.vel[j3 + 1]; this.vel[i3 + 2] = this.vel[j3 + 2];
    this.tint[i3] = this.tint[j3]; this.tint[i3 + 1] = this.tint[j3 + 1]; this.tint[i3 + 2] = this.tint[j3 + 2];
    this.svec[i3] = this.svec[j3]; this.svec[i3 + 1] = this.svec[j3 + 1]; this.svec[i3 + 2] = this.svec[j3 + 2];
    this.age[i] = this.age[j]; this.life[i] = this.life[j]; this.size[i] = this.size[j];
    this.rot[i] = this.rot[j]; this.rotV[i] = this.rotV[j]; this.grav[i] = this.grav[j]; this.drag[i] = this.drag[j];
    this.floor[i] = this.floor[j]; this.bounce[i] = this.bounce[j]; this.stretch[i] = this.stretch[j];
    this.shade[i] = this.shade[j]; this.addMix[i] = this.addMix[j]; this.frame[i] = this.frame[j];
    this.mode[i] = this.mode[j]; this.ramp[i] = this.ramp[j]; this.flags[i] = this.flags[j];
  }

  update(dt, camera = null) {
    const sorting = this.sortEnabled && camera && this.count > 1;
    const D = sorting ? this.stage : this.data;
    const pos = this.pos, vel = this.vel, age = this.age, life = this.life, R = rampData;
    let cx = 0, cy = 0, cz = 0, dx = 0, dy = 0, dz = -1;
    if (sorting) {
      camera.getWorldDirection(this._cd);
      cx = camera.position.x; cy = camera.position.y; cz = camera.position.z;
      dx = this._cd.x; dy = this._cd.y; dz = this._cd.z;
    }
    const keys = this.keys;
    const gdt = GRAVITY * dt;
    let i = 0;
    while (i < this.count) {
      const a = age[i] + dt;
      if (a >= life[i]) { this._kill(i); continue; }
      age[i] = a;
      const o = i * 16;
      if (a < 0) { // delayed spawn: invisible
        D[o + 3] = 0; D[o + 7] = 0;
        if (sorting) keys[i] = i;
        i++; continue;
      }
      const i3 = i * 3;
      const dk = 1 / (1 + this.drag[i] * dt);
      let vx = vel[i3] * dk, vy = vel[i3 + 1] * dk - this.grav[i] * gdt, vz = vel[i3 + 2] * dk;
      if (this.flags[i] & 1) { // flutter (paper/leaves/confetti): lateral sway, terminal fall speed
        const ph = this.rotV[i] * 3 + a * 5.5;
        vx += Math.sin(ph) * 9 * dt; vz += Math.cos(ph * 0.8) * 9 * dt;
        if (vy < -2.2) vy = -2.2;
      }
      let px = pos[i3] + vx * dt, py = pos[i3 + 1] + vy * dt, pz = pos[i3 + 2] + vz * dt;
      const fl = this.floor[i];
      if (py < fl) {
        py = fl;
        if (vy < 0) {
          const bo = this.bounce[i];
          vy = -vy * bo;
          if (vy < 0.6) vy = 0;
          vx *= 0.55; vz *= 0.55;
          this.rotV[i] *= 0.5;
        }
      }
      pos[i3] = px; pos[i3 + 1] = py; pos[i3 + 2] = pz;
      vel[i3] = vx; vel[i3 + 1] = vy; vel[i3 + 2] = vz;
      const rot = this.rot[i] + this.rotV[i] * dt;
      this.rot[i] = rot;
      // ramp
      const t = a / life[i];
      const ro = this.ramp[i] * RAMP_STRIDE;
      let k = 0;
      if (t >= R[ro + 6]) k = t >= R[ro + 12] ? (t >= R[ro + 18] ? 3 : 2) : 1;
      let cr, cg, cb, ca, cs;
      const s0 = ro + k * 6;
      if (k === 3 || t <= R[s0]) {
        cr = R[s0 + 1]; cg = R[s0 + 2]; cb = R[s0 + 3]; ca = R[s0 + 4]; cs = R[s0 + 5];
      } else {
        const s1 = s0 + 6;
        const t0 = R[s0], t1 = R[s1];
        if (t1 > 1.0001) { cr = R[s0 + 1]; cg = R[s0 + 2]; cb = R[s0 + 3]; ca = R[s0 + 4]; cs = R[s0 + 5]; }
        else {
          const f = (t - t0) / Math.max(1e-5, t1 - t0);
          cr = R[s0 + 1] + (R[s1 + 1] - R[s0 + 1]) * f;
          cg = R[s0 + 2] + (R[s1 + 2] - R[s0 + 2]) * f;
          cb = R[s0 + 3] + (R[s1 + 3] - R[s0 + 3]) * f;
          ca = R[s0 + 4] + (R[s1 + 4] - R[s0 + 4]) * f;
          cs = R[s0 + 5] + (R[s1 + 5] - R[s0 + 5]) * f;
        }
      }
      D[o] = px; D[o + 1] = py; D[o + 2] = pz; D[o + 3] = this.size[i] * cs;
      D[o + 4] = cr * this.tint[i3]; D[o + 5] = cg * this.tint[i3 + 1]; D[o + 6] = cb * this.tint[i3 + 2]; D[o + 7] = ca;
      if (this.flags[i] & 2) {
        D[o + 8] = this.svec[i3]; D[o + 9] = this.svec[i3 + 1]; D[o + 10] = this.svec[i3 + 2];
      } else {
        const st = this.stretch[i];
        D[o + 8] = vx * st; D[o + 9] = vy * st; D[o + 10] = vz * st;
      }
      D[o + 11] = rot;
      D[o + 12] = this.frame[i] + this.mode[i] * 64; D[o + 13] = fl > -1e8 ? fl - 0.15 : -1e6; D[o + 14] = this.shade[i]; D[o + 15] = this.addMix[i];
      if (sorting) {
        let q = ((px - cx) * dx + (py - cy) * dy + (pz - cz) * dz + 10) * 20; // 5 cm steps
        q = q < 0 ? 0 : q > 65535 ? 65535 : q | 0;
        keys[i] = (65535 - q) * 65536 + i; // ascending key = far first
      }
      i++;
    }
    const c = this.count;
    if (sorting && c > 1) this._sortAndCopy(c);
    else if (sorting) this.data.set(this.stage.subarray(0, 16));
    this.geometry.instanceCount = c;
    this.mesh.visible = c > 0;
    if (c > 0) {
      const ib = this.ib;
      ib.clearUpdateRanges();
      ib.addUpdateRange(0, c * 16);
      ib.needsUpdate = true;
    }
  }

  _sortAndCopy(c) {
    // LSD radix sort on the upper 16 bits (depth) of the keys: 2 passes x 8 bits
    let src = this.keys, dst = this.keysTmp;
    const cnt = this.counts;
    for (let shift = 16; shift <= 24; shift += 8) {
      cnt.fill(0);
      for (let k = 0; k < c; k++) cnt[(src[k] >>> shift) & 255]++;
      let sum = 0;
      for (let b = 0; b < 256; b++) { const t = cnt[b]; cnt[b] = sum; sum += t; }
      for (let k = 0; k < c; k++) { const key = src[k]; dst[cnt[(key >>> shift) & 255]++] = key; }
      const tmp = src; src = dst; dst = tmp;
    }
    const S = this.stage, D = this.data;
    for (let k = 0; k < c; k++) {
      const so = (src[k] & 0xffff) * 16, d0 = k * 16;
      D[d0] = S[so]; D[d0 + 1] = S[so + 1]; D[d0 + 2] = S[so + 2]; D[d0 + 3] = S[so + 3];
      D[d0 + 4] = S[so + 4]; D[d0 + 5] = S[so + 5]; D[d0 + 6] = S[so + 6]; D[d0 + 7] = S[so + 7];
      D[d0 + 8] = S[so + 8]; D[d0 + 9] = S[so + 9]; D[d0 + 10] = S[so + 10]; D[d0 + 11] = S[so + 11];
      D[d0 + 12] = S[so + 12]; D[d0 + 13] = S[so + 13]; D[d0 + 14] = S[so + 14]; D[d0 + 15] = S[so + 15];
    }
  }

  setFog(fog) {
    const u = this.uniforms;
    if (fog && fog.isFog) { u.uFogColor.value.copy(fog.color); u.uFogNear.value = fog.near; u.uFogFar.value = fog.far; }
    else if (fog && fog.isFogExp2) { u.uFogColor.value.copy(fog.color); u.uFogNear.value = 0; u.uFogFar.value = 2.5 / Math.max(1e-4, fog.density); }
    else { u.uFogNear.value = 1e5; u.uFogFar.value = 2e5; }
  }

  clear() { this.count = 0; this.geometry.instanceCount = 0; this.mesh.visible = false; }

  dispose() {
    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
