// GPU prewarm at event load (FIX-HITCH): compile every shader program, upload every texture + geometry the event can
// show, while the loading screen is still up — so the first explosion / first nitro / first time a sign, a car's
// driver or a smoke puff comes into view does not stall the frame for 20–100 ms (three.js compiles programs and uploads
// buffers lazily on first draw, and the Electron main process disables Chromium's shader disk cache).
//
//   await prewarmScene(renderer, scene, camera, { extras })
//     renderer  core Renderer wrapper (src/render/renderer.js)
//     extras    Object3Ds for materials that are created lazily during play (nitro flames, cracked glass...). They are
//               parked far below the world for the prewarm and removed again (caller keeps ownership).
//
// Steps: (1) compileAsync of the whole scene with the post pipeline's HDR target bound (programs must match the
// tone-mapping/colour-space of the real render target or they are useless), waiting for KHR_parallel_shader_compile;
// (2) initTexture for every texture referenced by a material or ShaderMaterial uniform; (3) one render through the post
// pipeline with frustum culling disabled on every object, so all geometries upload and every shadow-depth program
// variant is built (renderer.compile does not cover the shadow pass).
import * as THREE from 'three';
import { prewarmCarObjects } from '../cars/CarModel.js';

const TEX_KEYS = ['map', 'alphaMap', 'aoMap', 'bumpMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'emissiveMap',
  'envMap', 'lightMap', 'metalnessMap', 'normalMap', 'roughnessMap', 'specularMap', 'gradientMap', 'displacementMap', 'matcap'];

function collectTextures(material, out) {
  for (const k of TEX_KEYS) { const t = material[k]; if (t && t.isTexture) out.add(t); }
  const u = material.uniforms;
  if (u) for (const k in u) { const v = u[k] && u[k].value; if (v && v.isTexture) out.add(v); }
}

/**
 * FIX-HITCH2: throwaway objects whose materials match ones that modes create lazily mid-event (owned by other modules,
 * so they are mirrored here: only the program-relevant settings matter, colours don't).
 *   - stunts `_updateArc` (StuntMode.js): the launch-arc dots, an InstancedMesh with
 *     MeshBasicMaterial({fog:false, toneMapped:false}), created on the first aim phase (~11 s in) -> one 15 ms compile.
 */
const _keep = []; // recent lazyMaterialExtras: never disposed right away (disposing the material would release its program)
function lazyMaterialExtras() {
  const out = [];
  const arc = new THREE.InstancedMesh(new THREE.SphereGeometry(0.3, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffe14a, fog: false, toneMapped: false }), 1);
  arc.castShadow = false; arc.receiveShadow = false; arc.renderOrder = 5;
  out.push(arc);
  // stunts `_addMarker`: the landing flag's cloth, MeshStandardMaterial side:DoubleSide (no map), casts a shadow; created
  // when the first attempt is scored (~20 s in, a 70 ms frame)
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 0.6, side: THREE.DoubleSide, emissive: 0xff0000, emissiveIntensity: 0.25 }));
  cloth.castShadow = true;
  out.push(cloth);
  // FIX-CARS: car program variants only used after load: detached parts (non-skinned car material + glass) and the
  // translucent respawn ghost (transparent skinned car material). Fresh material instances (safe to dispose later).
  try { out.push(...prewarmCarObjects()); } catch (e) { console.error('[prewarm] car objects', e); }
  return out;
}

export async function prewarmScene(renderer, scene, camera, { extras = [], timeoutMs = 6000, label = 'event' } = {}) {
  const r = renderer?.renderer;
  if (!r || !scene || !camera) return;
  const t0 = performance.now();
  const info = r.info;
  const p0 = info.programs ? info.programs.length : 0, g0 = info.memory.geometries, x0 = info.memory.textures;
  const group = new THREE.Group();
  group.name = 'prewarm';
  const own = lazyMaterialExtras();
  for (const o of [...extras, ...own]) { if (o) { o.position.set(0, -5000, 0); o.visible = true; group.add(o); } }
  scene.add(group);
  scene.updateMatrixWorld(true);
  try {
    // (1) programs, compiled against the HDR scene target the RenderPass draws into
    const target = renderer.post?.composer?.readBuffer || null;
    const prev = r.getRenderTarget();
    let ready;
    r.setRenderTarget(target);
    try { ready = r.compileAsync(scene, camera); } finally { r.setRenderTarget(prev); }
    let timer = null;
    await Promise.race([ready, new Promise((res) => { timer = setTimeout(res, timeoutMs); })]);
    clearTimeout(timer);
    const t1 = performance.now();

    // (2) textures (also those of invisible objects / unused material slots)
    const textures = new Set();
    scene.traverse((o) => {
      const m = o.material;
      if (Array.isArray(m)) for (const mm of m) collectTextures(mm, textures); else if (m) collectTextures(m, textures);
    });
    if (scene.environment?.isTexture) textures.add(scene.environment);
    if (scene.background?.isTexture) textures.add(scene.background);
    for (const t of textures) { try { if (!t.isRenderTargetTexture) r.initTexture(t); } catch { /* unsupported texture type */ } }
    const t2 = performance.now();

    // (3) one full render without culling: geometry uploads + shadow-depth variants + anything (1) missed
    const culled = [];
    scene.traverse((o) => { if (o.frustumCulled) { o.frustumCulled = false; culled.push(o); } });
    try { renderer.render(0); } finally { for (const o of culled) o.frustumCulled = true; }
    const t3 = performance.now();
    console.log(`[prewarm] ${label}: programs ${p0}->${info.programs ? info.programs.length : '?'} (compile ${(t1 - t0).toFixed(0)} ms), `
      + `textures ${x0}->${info.memory.textures} (${textures.size} refs, ${(t2 - t1).toFixed(0)} ms), geometries ${g0}->${info.memory.geometries}, full render ${(t3 - t2).toFixed(0)} ms`);
  } catch (e) {
    console.error('[prewarm] failed', e && e.stack || e);
  } finally {
    scene.remove(group);
    for (const o of extras) if (o && o.parent === group) group.remove(o);
    // own throwaways: three.js releases a program when the last material using it is disposed, so these stay alive
    // until a few loads later (by then the event's own material holds the program)
    for (const o of own) group.remove(o);
    _keep.push(...own); // keep the material alive so its program is not released before the mode creates its own
    while (_keep.length > 16) { const o = _keep.shift(); o.geometry?.dispose(); o.material?.dispose(); o.dispose?.(); }
  }
}
