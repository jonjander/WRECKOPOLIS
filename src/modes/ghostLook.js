// Respawn-ghost look (FIX-AIGHOST). Uses CarModel.setGhost(alpha) (FIX-CARS: translucent paint, no shadow, glass + driver
// hidden, shader precompiled at load). Fallback for a model without setGhost (stub cars): every mesh under car.object gets
// one translucent per-car material while the car is a ghost and its own material back afterwards; ghostPrewarmMesh() puts
// that program in front of the event-load GPU prewarm.
import * as THREE from 'three';

let TEMPLATE = null;
const TINT = new THREE.Color(0xa8e6ff), _e = new THREE.Color();
function template() {
  if (!TEMPLATE) TEMPLATE = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x000000, roughness: 0.35, metalness: 0.1, transparent: true, opacity: 0.4, depthWrite: false });
  return TEMPLATE;
}

/** True if this car needs the fallback material swap (its model has no setGhost). */
export function needsGhostFallback(car) { return !(car?.model && typeof car.model.setGhost === 'function'); }

/** A tiny mesh with the fallback ghost material: add it to the scene while loading so the prewarm compiles the program. */
export function ghostPrewarmMesh() {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), template());
  m.name = 'ghost-prewarm'; m.frustumCulled = false; m.position.set(0, -50, 0);
  return m;
}

/**
 * Ghost look on/off. on=true again just updates the opacity (cheap: one uniform). Meshes whose material someone else
 * replaced while the car was a ghost keep that new material when the ghost ends.
 */
export function setCarGhostLook(car, on, opacity = 0.42) {
  const md = car?.model;
  if (md && typeof md.setGhost === 'function') {
    try { md.setGhost(on ? opacity : 1); return true; } catch (e) { console.error('[mode] model.setGhost', e); return false; }
  }
  const root = car?.object || md?.root;
  if (!root) return false;
  let st = car._ghostLook;
  if (on) {
    if (!st) {
      const mat = template().clone();
      const col = new THREE.Color();
      try { col.set(car.color || '#ffffff'); } catch { col.set(0xffffff); }
      mat.color.copy(col).lerp(TINT, 0.5);                       // paint colour, pushed toward a cool ghostly cyan-white
      mat.emissive.copy(col).multiplyScalar(0.22).add(_e.copy(TINT).multiplyScalar(0.12));
      st = car._ghostLook = { mat, saved: [] };
      root.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        st.saved.push(o, o.material, o.castShadow);
        o.material = mat; o.castShadow = false;
      });
    }
    st.mat.opacity = opacity;
    return true;
  }
  if (st) {
    const s = st.saved;
    for (let i = 0; i < s.length; i += 3) { const o = s[i]; if (o.material === st.mat) o.material = s[i + 1]; o.castShadow = s[i + 2]; }
    st.mat.dispose();
    car._ghostLook = null;
  }
  return true;
}
