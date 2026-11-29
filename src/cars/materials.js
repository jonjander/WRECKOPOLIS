// Car materials (owned by CARS). ALL car material creation goes through this file:
//   makeCarMaterial(liveryMap, quality)  per car: the ONE material of the merged opaque car (paint, chrome, rubber,
//                                        lamps, grille, interior, wheels). Per-vertex aMat = (roughness, metalness,
//                                        clearcoat, kind) and aDmg (scuffs) drive the look; uniforms: uGrime (wear),
//                                        uLamp (head, tail/brake, reverse, amber intensities).
//   carGlassMaterial()                    shared: tinted streaky glass + per-vertex cracks (aCrack = amount, u, v).
//   setCarMaterialGhost(mat, alpha)       translucent "ghost" mode (respawn ghosts): alpha < 1 -> transparent, no depth
//                                        write; alpha >= 1 -> back to opaque. Program variants are prewarmed
//                                        (carPrewarmObjects), so toggling never compiles mid-race.
//   carPrewarmObjects()                   throwaway objects with every lazily used program variant (detached parts =
//                                        non-skinned, ghost = transparent skinned, detached door glass) for prewarm.js.
import * as THREE from 'three';
import { glassTexture, crackTexture } from './textures.js';

const PARS_V = `#include <common>
attribute vec4 aMat;
attribute float aDmg;
varying vec4 vMat;
varying float vDmg;
varying vec3 vCarPos;`;
const PARS_F = `#include <common>
varying vec4 vMat;
varying float vDmg;
varying vec3 vCarPos;
uniform float uGrime;
uniform vec4 uLamp;
float carHash(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,37.719))) * 43758.5453); }`;

const DIFFUSE = `#include <map_fragment>
float cKind = floor(vMat.w * 255.0 + 0.5);
float cPaint = (cKind > 0.5 && cKind < 1.5) ? 1.0 : 0.0;
float cDirty = cPaint + ((cKind > 5.5 && cKind < 6.5) ? 0.55 : 0.0);
if (uGrime > 0.001 && cDirty > 0.0) {
  vec3 cp = floor(vCarPos * 14.0);
  float n = carHash(cp) * 0.6 + carHash(floor(vCarPos * 5.0)) * 0.4;
  float low = 1.0 - smoothstep(-0.25, 0.45, vCarPos.y);
  float g = clamp(uGrime * (0.55 + 0.9 * low) * (0.5 + n), 0.0, 1.0) * cDirty;
  vec3 dirt = mix(vec3(0.33, 0.25, 0.17), vec3(0.45, 0.22, 0.10), step(0.72, n));
  diffuseColor.rgb = mix(diffuseColor.rgb, dirt * (0.7 + 0.3 * n), g * 0.75);
  float scratch = step(0.975 - uGrime * 0.055, carHash(floor(vCarPos * vec3(40.0, 6.0, 9.0))));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.6, 0.58, 0.55), scratch * uGrime * 0.6 * cPaint);
  float scuff = step(0.9 - uGrime * 0.12, carHash(floor(vCarPos * vec3(9.0, 11.0, 4.0)) + 3.7));
  diffuseColor.rgb *= 1.0 - scuff * uGrime * 0.35 * cDirty;
}
float cDmg = 0.0;
if (vDmg > 0.01 && cKind < 1.5) {
  // impact scuffs: dark scorched blotches + bare-metal scrape streaks around dents
  float nz = carHash(floor(vCarPos * vec3(23.0, 17.0, 21.0)));
  cDmg = smoothstep(0.12, 0.85, vDmg + (nz - 0.5) * 0.4);
  float streak = step(0.6, carHash(floor(vCarPos * vec3(55.0, 7.0, 13.0)) + 1.3)) * cPaint;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.075, 0.07, 0.065), cDmg * 0.5);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.66, 0.64, 0.61), streak * cDmg * 0.75);
}`;
const ROUGH = `float roughnessFactor = clamp(vMat.x + uGrime * 0.3 * cPaint + cDmg * 0.3, 0.04, 1.0);`;
const METAL = `float metalnessFactor = vMat.y * (1.0 - cDmg * 0.4);`;
const COAT = `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
material.clearcoat *= vMat.z * (1.0 - cDmg) * (1.0 - uGrime * 0.8);
#endif`;
const EMIS = `#include <emissivemap_fragment>
if (cKind > 1.5 && cKind < 5.5) {
  float li = cKind < 2.5 ? uLamp.x : (cKind < 3.5 ? uLamp.y : (cKind < 4.5 ? uLamp.z : uLamp.w));
  vec3 lc = cKind < 2.5 ? vec3(1.0, 0.88, 0.62) : (cKind < 3.5 ? vec3(1.0, 0.02, 0.006) : (cKind < 4.5 ? vec3(1.0) : vec3(1.0, 0.36, 0.015)));
  totalEmissiveRadiance += lc * li;
}`;

/** The per-car material of the merged opaque car mesh. Hook point for other modules (one helper creates all car materials). */
export function makeCarMaterial(map, quality = 'high') {
  const params = { color: 0xffffff, map, vertexColors: true, roughness: 1, metalness: 1, side: THREE.DoubleSide };
  const m = quality === 'low' ? new THREE.MeshStandardMaterial(params)
    : new THREE.MeshPhysicalMaterial({ ...params, clearcoat: 1.0, clearcoatRoughness: 0.16 });
  m.userData.uGrime = { value: 0 };
  m.userData.uLamp = { value: new THREE.Vector4(1.9, 0.9, 0, 0.35) };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uGrime = m.userData.uGrime;
    sh.uniforms.uLamp = m.userData.uLamp;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', PARS_V)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMat = aMat; vDmg = aDmg; vCarPos = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', PARS_F)
      .replace('#include <map_fragment>', DIFFUSE)
      .replace('#include <roughnessmap_fragment>', ROUGH)
      .replace('#include <metalnessmap_fragment>', METAL)
      .replace('#include <lights_physical_fragment>', COAT)
      .replace('#include <emissivemap_fragment>', EMIS);
  };
  m.customProgramCacheKey = () => 'wreck-car3-' + (quality === 'low' ? 's' : 'p');
  return m;
}

let GLASS = null;
/** Shared glass material (vertex colours tint cracked panes; aCrack.x = crack amount, .yz = crack texture coords). */
export function carGlassMaterial() {
  if (!GLASS) GLASS = makeGlassMaterial();
  return GLASS;
}
function makeGlassMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, map: glassTexture(), vertexColors: true, roughness: 0.3, metalness: 0.15, transparent: true, opacity: 0.74, envMapIntensity: 1.8, depthWrite: false, side: THREE.DoubleSide });
  const crack = { value: crackTexture() };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uCrack = crack;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aCrack;\nvarying vec3 vCrack;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCrack = aCrack;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uCrack;\nvarying vec3 vCrack;')
      .replace('#include <map_fragment>', `#include <map_fragment>
      if (vCrack.x > 0.01) {
        vec4 ck = texture2D(uCrack, vCrack.yz);
        float c = ck.a * vCrack.x;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.22, 0.3), vCrack.x * 0.35) + vec3(c * 0.75);
        diffuseColor.a = max(diffuseColor.a, min(1.0, c * 1.1 + vCrack.x * 0.08));
      }`);
  };
  m.customProgramCacheKey = () => 'wreck-carglass3';
  m.userData.crack = crack;
  return m;
}

/** Translucent ghost mode on a car material (alpha >= 1 restores the opaque material). */
export function setCarMaterialGhost(mat, alpha) {
  const on = alpha < 0.999;
  if (mat.transparent !== on) { mat.transparent = on; mat.depthWrite = !on; mat.needsUpdate = true; }
  mat.opacity = on ? Math.max(0, alpha) : 1;
}

/** Geometry with every attribute the car shaders read (tiny triangle). */
function dummyGeometry(withSkin, glass) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
  if (glass) g.setAttribute('aCrack', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  else {
    g.setAttribute('aMat', new THREE.BufferAttribute(new Uint8Array([128, 0, 128, 1, 128, 0, 128, 1, 128, 0, 128, 1]), 4, true));
    g.setAttribute('aDmg', new THREE.BufferAttribute(new Float32Array(3), 1));
  }
  if (withSkin) {
    g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array(12), 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]), 4, true));
  }
  return g;
}

let _dummyMap = null;
function dummyMap() {
  if (_dummyMap) return _dummyMap;
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
  _dummyMap = t;
  return t;
}

const _pwMats = new Map();
/** Materials (cached, never disposed) whose NON-skinned variants detached pieces use: Game._prewarm wraps them in meshes. */
export function carPrewarmMaterials(quality = 'high') {
  let m = _pwMats.get(quality);
  if (!m) { m = [makeCarMaterial(dummyMap(), quality), carGlassMaterial()]; _pwMats.set(quality, m); }
  return m;
}

/**
 * Objects for the event-load prewarm (prewarm.js keeps them alive): the program variants cars only use after load.
 * Their materials are kept alive by prewarm.js for a few loads (three releases a program with its last material).
 */
export function carPrewarmObjects(quality = 'high') {
  const out = [];
  // detached part: non-skinned car material, casts a shadow
  const part = new THREE.Mesh(dummyGeometry(false, false), makeCarMaterial(dummyMap(), quality));
  part.castShadow = true; part.receiveShadow = true;
  out.push(part);
  // detached door glass: non-skinned glass (own material instance: prewarm.js disposes these after a few loads)
  const gl = new THREE.Mesh(dummyGeometry(false, true), makeGlassMaterial());
  gl.renderOrder = 2;
  out.push(gl);
  // ghost: transparent skinned car material
  const bone = new THREE.Bone();
  bone.updateMatrixWorld(true);
  const skel = new THREE.Skeleton([bone]);
  const gm = makeCarMaterial(dummyMap(), quality);
  setCarMaterialGhost(gm, 0.5);
  const ghost = new THREE.SkinnedMesh(dummyGeometry(true, false), gm);
  ghost.bindMode = THREE.DetachedBindMode;
  ghost.bind(skel, new THREE.Matrix4());
  ghost.frustumCulled = false;
  out.push(ghost);
  // skinned opaque + glass too (the scene's cars normally cover these; harmless duplicates when they do)
  const skinned = new THREE.SkinnedMesh(dummyGeometry(true, false), makeCarMaterial(dummyMap(), quality));
  skinned.bindMode = THREE.DetachedBindMode; skinned.bind(skel, new THREE.Matrix4()); skinned.castShadow = true; skinned.frustumCulled = false;
  out.push(skinned);
  const sg = new THREE.SkinnedMesh(dummyGeometry(true, true), makeGlassMaterial());
  sg.bindMode = THREE.DetachedBindMode; sg.bind(skel, new THREE.Matrix4()); sg.frustumCulled = false; sg.renderOrder = 2;
  out.push(sg);
  return out;
}
