// STUB (owned by FX agent): post-processing pipeline.
// Contract: createPostPipeline(renderer, scene, camera, {quality}) -> {
//   render(dt), setSize(w,h,pixelRatio), setScene(scene,camera), dispose(),
//   params: { boost: 0..1 (radial blur/FOV punch while nitro), damageFlash: 0..1, slowmo: 0..1, saturation, vignette }
// }
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export function createPostPipeline(renderer, scene, camera, { quality = 'high' } = {}) {
  const size = renderer.getSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType,
    samples: quality === 'low' ? 0 : 4,
  });
  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.35, 0.6, 0.9);
  if (quality !== 'low') composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const params = { boost: 0, damageFlash: 0, slowmo: 0, saturation: 1, vignette: 0.3 };
  return {
    params,
    render(dt) { composer.render(dt); },
    setSize(w, h, pr) { composer.setPixelRatio(pr); composer.setSize(w, h); },
    setScene(s, c) { renderPass.scene = s; renderPass.camera = c; },
    dispose() { composer.dispose(); rt.dispose(); },
  };
}
