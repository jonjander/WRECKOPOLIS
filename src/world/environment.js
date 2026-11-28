// STUB (owned by WORLD agent): sky, sun, fog, ambient light for a theme/time of day.
// Contract: createEnvironment(scene, {theme, timeOfDay, renderer, quality}) -> { sun: THREE.DirectionalLight, update(dt, camera), dispose(), fogColor }
import * as THREE from 'three';

const PRESETS = {
  day: { sky: 0x8ec5ff, ground: 0x6b5a45, fog: 0xb8d4f0, sun: 0xfff2dd, sunI: 2.6, hemiI: 1.0, fogNear: 120, fogFar: 700 },
  sunset: { sky: 0xff9a5a, ground: 0x4a3020, fog: 0xe0906a, sun: 0xffb070, sunI: 2.2, hemiI: 0.8, fogNear: 100, fogFar: 600 },
  night: { sky: 0x0a1030, ground: 0x101018, fog: 0x10142a, sun: 0x8090ff, sunI: 0.5, hemiI: 0.45, fogNear: 60, fogFar: 450 },
  dawn: { sky: 0xb0a0d0, ground: 0x40404a, fog: 0xc0b0d0, sun: 0xffd0b0, sunI: 1.6, hemiI: 0.8, fogNear: 90, fogFar: 550 },
  overcast: { sky: 0x9aa4ad, ground: 0x505050, fog: 0xa0a8b0, sun: 0xffffff, sunI: 1.0, hemiI: 1.1, fogNear: 70, fogFar: 450 },
};

export function createEnvironment(scene, { theme = 'downtown', timeOfDay = 'day', renderer = null, quality = 'high' } = {}) {
  const p = PRESETS[timeOfDay] || PRESETS.day;
  scene.background = new THREE.Color(p.sky);
  scene.fog = new THREE.Fog(p.fog, p.fogNear, p.fogFar);
  const hemi = new THREE.HemisphereLight(p.sky, p.ground, p.hemiI);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(p.sun, p.sunI);
  sun.position.set(80, 120, 40);
  sun.castShadow = quality !== 'low';
  sun.shadow.mapSize.set(2048, 2048);
  const s = 60;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 400 });
  sun.shadow.bias = -0.0005;
  scene.add(sun); scene.add(sun.target);
  const offset = new THREE.Vector3(80, 120, 40);
  return {
    sun, hemi, fogColor: new THREE.Color(p.fog),
    update(dt, camera) {
      // keep the shadow frustum centered on the camera
      if (camera) { sun.target.position.copy(camera.position); sun.position.copy(camera.position).add(offset); }
    },
    dispose() { scene.remove(hemi); scene.remove(sun); scene.remove(sun.target); sun.dispose?.(); },
  };
}
