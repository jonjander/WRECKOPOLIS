// Post-processing pipeline (owned by FX).
// Contract: createPostPipeline(renderer, scene, camera, {quality}) -> {
//   render(dt), setSize(w,h,pixelRatio), setScene(scene,camera), dispose(),
//   pulseShock(ndcX, ndcY, strength)   screen-space explosion ripple + chromatic punch at an NDC point (FX calls this)
//   setHeat(i, ndcX, ndcY, radius, strength)  heat-shimmer spot i (0..1), strength 0 = off (FX drives it for nitro exhausts)
//   params: {
//     boost 0..1        nitro speed effect: radial blur, speed lines, edge chromatic aberration
//     damageFlash 0..1  red edge pulse
//     slowmo 0..1       slight desaturate + vignette
//     saturation        color grade saturation multiplier (1 = default punchy grade)
//     vignette          base vignette strength (0..1)
//     exposure          multiplier on renderer.toneMappingExposure
//     contrast          S-curve amount (0..1)
//     grain             film grain amplitude (0..0.1)
//     bloom             bloom strength multiplier
//     crt               optional CRT/scanline filter (off by default)
//   }
// }
// Passes: RenderPass into an MSAA HalfFloat target (linear HDR) -> UnrealBloom (not on low) -> one "uber" pass doing
// distortion (shockwaves, boost radial blur), chromatic aberration, ACES tone map, sunny 90s grade, vignette,
// damage/slowmo, grain, optional CRT, sRGB encode -> screen.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { args } from '../core/env.js';

const MAX_SHOCKS = 4;
const SHOCK_DURATION = 0.85;

const UberShader = {
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1920, 1080) },
    uTime: { value: 0 },
    uExposure: { value: 1 },
    uBoost: { value: 0 },
    uDamage: { value: 0 },
    uSlowmo: { value: 0 },
    uSat: { value: 1 },
    uVignette: { value: 0.28 },
    uContrast: { value: 0.32 },
    uGrain: { value: 0.028 },
    uCRT: { value: 0 },
    uShock: { value: Array.from({ length: MAX_SHOCKS }, () => new THREE.Vector4(0.5, 0.5, 1, 0)) },
    uHeat: { value: [new THREE.Vector4(0.5, 0.5, 0.1, 0), new THREE.Vector4(0.5, 0.5, 0.1, 0)] },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    #define MAX_SHOCKS ${MAX_SHOCKS}
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform float uTime, uExposure, uBoost, uDamage, uSlowmo, uSat, uVignette, uContrast, uGrain, uCRT;
    uniform vec4 uShock[MAX_SHOCKS];
    uniform vec4 uHeat[2];
    float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453), b = fract(sin(dot(i + vec2(1, 0), vec2(127.1, 311.7))) * 43758.5453);
      float c = fract(sin(dot(i + vec2(0, 1), vec2(127.1, 311.7))) * 43758.5453), d = fract(sin(dot(i + vec2(1, 1), vec2(127.1, 311.7))) * 43758.5453);
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
    varying vec2 vUv;

    float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }

    vec3 wkRRTODT(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
    vec3 wkACES(vec3 color) {
      const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color = inM * (color / 0.6);
      color = wkRRTODT(color);
      return clamp(outM * color, 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

    vec3 fetchCA(vec2 uv, vec2 caDir) {
      return vec3(texture2D(tDiffuse, uv + caDir).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - caDir).b);
    }

    void main() {
      vec2 uv = vUv;
      vec2 asp = vec2(uRes.x / uRes.y, 1.0);
      if (uCRT > 0.5) { vec2 cc = uv - 0.5; uv = 0.5 + cc * (1.0 + 0.24 * dot(cc, cc)) * 0.985; }

      // --- explosion shockwave ripples
      vec2 offs = vec2(0.0);
      float shockCA = 0.0, shockFlash = 0.0;
      for (int i = 0; i < MAX_SHOCKS; i++) {
        vec4 s = uShock[i];
        if (s.w <= 0.0) continue;
        vec2 d = (uv - s.xy) * asp;
        float dist = length(d);
        float radius = s.z * 1.1;
        float w = 0.035 + 0.07 * s.z;
        float x = (dist - radius) / w;
        float g = exp(-x * x);
        float fade = (1.0 - s.z) * (1.0 - s.z);
        vec2 dir = dist > 1e-4 ? d / dist : vec2(0.0);
        offs += (dir / asp) * (-x * g) * s.w * fade * 0.03;
        shockCA += g * s.w * fade;
        shockFlash += s.w * exp(-dist * dist * 14.0) * (1.0 - smoothstep(0.0, 0.15, s.z));
      }
      uv += offs;
      // heat shimmer (nitro exhausts)
      for (int i = 0; i < 2; i++) {
        vec4 hp = uHeat[i];
        if (hp.w <= 0.0) continue;
        vec2 hd = (uv - hp.xy) * asp / hp.z;
        float hw = (1.0 - smoothstep(0.2, 1.0, length(hd))) * hp.w;
        if (hw > 0.0) {
          vec2 q = uv * uRes / 18.0;
          uv += (vec2(vnoise(q + vec2(0.0, uTime * 9.0)), vnoise(q * 1.3 + vec2(uTime * 7.0, 3.0))) - 0.5) * hw * 0.012;
        }
      }

      // --- radial (nitro) blur + chromatic aberration
      vec2 c = vec2(0.5, 0.47);
      vec2 d = uv - c;
      float r = length(d * asp);
      vec2 rdir = d / max(1e-4, length(d));
      float caAmt = 0.0004 * r * r + uBoost * 0.006 * r * r + shockCA * 0.0035;
      vec2 caDir = rdir * caAmt;
      vec3 col;
      if (uBoost > 0.01) {
        float amt = uBoost * smoothstep(0.2, 0.9, r) * 0.04;
        col = vec3(0.0);
        for (int k = 0; k < 7; k++) {
          float f = float(k) / 6.0;
          col += fetchCA(uv - d * amt * f, caDir);
        }
        col /= 7.0;
      } else {
        col = fetchCA(uv, caDir);
      }
      col += vec3(1.0, 0.8, 0.55) * shockFlash * 0.35;

      // --- tone map + grade (sRGB / display space)
      col = wkACES(col * uExposure);
      col = toSRGB(col);
      // sunny warm balance: warm highlights, slightly cool-teal lifted shadows
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col += (1.0 - l) * vec3(0.004, 0.002, 0.008);
      col *= mix(vec3(1.0), vec3(1.045, 1.0, 0.93), smoothstep(0.3, 1.0, l));
      // saturation (punchy, minus slowmo)
      l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, uSat * 1.22 * (1.0 - 0.6 * uSlowmo));
      // S-curve contrast
      col = clamp(col, 0.0, 1.0);
      col = mix(col, col * col * (3.0 - 2.0 * col), uContrast);

      // --- speed lines (nitro)
      if (uBoost > 0.01) {
        float K = 110.0;
        float a = (atan(d.y, d.x * asp.x) / 6.2832 + 0.5) * K;
        float id = floor(a), fa = fract(a);
        float h = hash11(id * 7.13 + floor(uTime * 14.0) * 3.7);
        float lineMask = step(0.84, h) * (1.0 - smoothstep(0.05, 0.3, abs(fa - 0.5)));
        float seg = fract(r * 1.6 - uTime * 3.2 + h * 13.0); // dashes streaming outward
        lineMask *= smoothstep(0.0, 0.12, seg) * (1.0 - smoothstep(0.3, 0.55, seg));
        float radial = smoothstep(0.42, 1.0, r);
        col += vec3(1.0, 0.97, 0.9) * lineMask * radial * uBoost * 0.2;
      }

      // --- vignette, damage pulse
      vec2 vc = (vUv - 0.5) * vec2(asp.x * 0.62, 1.0);
      float vr = length(vc);
      float vig = smoothstep(0.95, 0.3, vr);
      col *= mix(1.0, vig, clamp(uVignette + uSlowmo * 0.35 + uBoost * 0.12, 0.0, 1.0));
      float edge = smoothstep(0.32, 0.95, vr);
      col = mix(col, vec3(0.9, 0.05, 0.03), edge * uDamage * 0.7);

      // --- CRT (optional)
      if (uCRT > 0.5) {
        float sl = 0.82 + 0.18 * sin(gl_FragCoord.y * 3.14159);
        float m = mod(gl_FragCoord.x, 3.0);
        vec3 mask = m < 1.0 ? vec3(1.0, 0.85, 0.85) : m < 2.0 ? vec3(0.85, 1.0, 0.85) : vec3(0.85, 0.85, 1.0);
        col *= sl * mask * 1.12;
        vec2 bb = abs(uv - 0.5) * 2.0;
        col *= smoothstep(1.0, 0.97, max(bb.x, bb.y));
      }

      // --- grain + dither
      float n = hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 517.0) - 0.5;
      col += n * uGrain * (0.6 + 0.4 * (1.0 - l));
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export function createPostPipeline(renderer, scene, camera, { quality = 'high' } = {}) {
  const size = renderer.getSize(new THREE.Vector2());
  const pr = renderer.getPixelRatio();
  const samples = quality === 'low' ? 0 : quality === 'medium' ? 2 : 4;
  const rt = new THREE.WebGLRenderTarget(Math.max(1, size.x * pr), Math.max(1, size.y * pr), {
    type: THREE.HalfFloatType,
    samples,
  });
  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // Sanitize HDR: a single NaN/Inf pixel (degenerate normal, bad shader math) would be smeared across the whole
  // screen by the bloom blur and turn the frame black. Kill NaN/Inf and clamp extreme HDR before bloom.
  const sanitize = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    // NaN -> average of the valid 4-neighbours (invisible instead of a black speck); +Inf / half-float overflow -> clamped
    // bright (it was "too bright", not "black"); negative -> 0. Real NaN sources should still be fixed at the source.
    fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uTexel; varying vec2 vUv;
      bool isNan3(vec3 c) { return !(c.r == c.r) || !(c.g == c.g) || !(c.b == c.b); }
      vec3 fixV(vec3 c) { return clamp(c, vec3(0.0), vec3(48.0)); }
      void main(){ vec4 c = texture2D(tDiffuse, vUv);
        if (isNan3(c.rgb)) {
          vec3 s = vec3(0.0); float n = 0.0;
          vec3 a = texture2D(tDiffuse, vUv + vec2(uTexel.x, 0.0)).rgb; if (!isNan3(a)) { s += fixV(a); n += 1.0; }
          a = texture2D(tDiffuse, vUv - vec2(uTexel.x, 0.0)).rgb; if (!isNan3(a)) { s += fixV(a); n += 1.0; }
          a = texture2D(tDiffuse, vUv + vec2(0.0, uTexel.y)).rgb; if (!isNan3(a)) { s += fixV(a); n += 1.0; }
          a = texture2D(tDiffuse, vUv - vec2(0.0, uTexel.y)).rgb; if (!isNan3(a)) { s += fixV(a); n += 1.0; }
          gl_FragColor = NANCOLOR;
        } else {
          gl_FragColor = vec4(fixV(c.rgb), (c.a == c.a) ? c.a : 1.0);
        }
      }`,
  });
  const nanDebug = !!args().nanDebug;
  sanitize.material.fragmentShader = sanitize.material.fragmentShader.replace('NANCOLOR', nanDebug ? 'vec4(30.0, 0.0, 30.0, 1.0)' : 'vec4(n > 0.0 ? s / n : vec3(0.0), 1.0)');
  if (quality !== 'low' || nanDebug) composer.addPass(sanitize);

  let bloom = null;
  const BLOOM_STRENGTH = 0.55;
  if (quality !== 'low') {
    bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), BLOOM_STRENGTH, 0.35, 2.0);
    if (quality === 'medium') {
      const base = bloom.setSize.bind(bloom);
      bloom.setSize = (w, h) => base(Math.max(2, Math.round(w * 0.6)), Math.max(2, Math.round(h * 0.6)));
    }
    composer.addPass(bloom);
  }

  const uber = new ShaderPass(UberShader);
  composer.addPass(uber);
  const U = uber.uniforms;

  const params = {
    boost: 0, damageFlash: 0, slowmo: 0, saturation: 1, vignette: 0.28,
    exposure: 1, contrast: 0.32, grain: 0.028, bloom: 1, crt: false,
  };
  const shocks = U.uShock.value;
  const heat = U.uHeat.value;
  let time = 0;

  return {
    params,
    composer,
    setHeat(i, ndcX, ndcY, radius = 0.1, strength = 1) {
      const h = heat[i]; if (!h) return;
      if (!(strength > 0) || !Number.isFinite(ndcX) || !Number.isFinite(ndcY)) { h.w = 0; return; }
      h.set(ndcX * 0.5 + 0.5, ndcY * 0.5 + 0.5, Math.max(0.01, radius), Math.min(1.5, strength));
    },
    pulseShock(ndcX, ndcY, strength = 1) {
      if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return;
      let best = 0, bestAge = -1; // reuse a free or the oldest slot
      for (let i = 0; i < MAX_SHOCKS; i++) {
        const s = shocks[i];
        const age = s.w <= 0 ? 2 : s.z;
        if (age > bestAge) { bestAge = age; best = i; }
      }
      shocks[best].set(ndcX * 0.5 + 0.5, ndcY * 0.5 + 0.5, 0, Math.min(1.5, Math.max(0, strength)));
    },
    render(dt = 1 / 60) {
      time += dt;
      for (let i = 0; i < MAX_SHOCKS; i++) {
        const s = shocks[i];
        if (s.w > 0) { s.z += dt / SHOCK_DURATION; if (s.z >= 1) { s.z = 1; s.w = 0; } }
      }
      U.uTime.value = time % 1000;
      U.uExposure.value = (renderer.toneMappingExposure ?? 1) * params.exposure;
      U.uBoost.value = Math.min(1, Math.max(0, params.boost));
      U.uDamage.value = Math.min(1, Math.max(0, params.damageFlash));
      U.uSlowmo.value = Math.min(1, Math.max(0, params.slowmo));
      U.uSat.value = params.saturation;
      U.uVignette.value = params.vignette;
      U.uContrast.value = params.contrast;
      U.uGrain.value = params.grain;
      U.uCRT.value = params.crt ? 1 : 0;
      if (bloom) bloom.strength = BLOOM_STRENGTH * params.bloom;
      composer.render(dt);
    },
    setSize(w, h, pixelRatio = renderer.getPixelRatio()) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(w, h);
      U.uRes.value.set(Math.max(1, w * pixelRatio), Math.max(1, h * pixelRatio));
      sanitize.uniforms.uTexel.value.set(1 / Math.max(1, w * pixelRatio), 1 / Math.max(1, h * pixelRatio));
    },
    setScene(s, c) { renderPass.scene = s; renderPass.camera = c; },
    dispose() {
      try { bloom?.dispose(); } catch {}
      try { uber.material.dispose(); uber.fsQuad?.dispose?.(); } catch {}
      try { composer.dispose(); } catch {}
      try { rt.dispose(); } catch {}
    },
  };
}
