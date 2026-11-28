// Camera override helpers used by modes (owned by MODES agent). All functions return fn(camera, dt) -> true
// for cameraRig.setOverride(). They never throw (a broken override would freeze the view).
import * as THREE from 'three';

/**
 * Cinematic chase camera for a moving point (ragdoll, flying car...).
 * getTarget() -> THREE.Vector3|null, getVelocity() -> THREE.Vector3|null (optional)
 * opts: { dist, height, side, lerp, fov, startFrom: Vector3 }
 */
export function makeChaseCam(getTarget, getVelocity = null, opts = {}) {
  const st = {
    pos: new THREE.Vector3(), look: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, 1), desired: new THREE.Vector3(),
    init: false, dist: opts.dist ?? 9, height: opts.height ?? 3.5, side: opts.side ?? 2.5, lerp: opts.lerp ?? 3.5, fov: opts.fov ?? 62,
    orbit: 0, orbitSpeed: 0,
  };
  const fn = (cam, dt) => {
    try {
      const p = getTarget();
      if (!p) return false;
      const v = getVelocity ? getVelocity() : null;
      if (v) {
        const hs = Math.hypot(v.x, v.z);
        if (hs > 2) { st.desired.set(v.x / hs, 0, v.z / hs); st.dir.lerp(st.desired, 1 - Math.exp(-dt * 2)).normalize(); }
      }
      st.orbit += st.orbitSpeed * dt;
      const c = Math.cos(st.orbit), s = Math.sin(st.orbit);
      // rotate the chase direction around Y by the orbit angle
      const dx = st.dir.x * c - st.dir.z * s, dz = st.dir.x * s + st.dir.z * c;
      st.desired.set(p.x - dx * st.dist + dz * st.side, p.y + st.height, p.z - dz * st.dist - dx * st.side);
      if (st.desired.y < 1.2) st.desired.y = 1.2;
      if (!st.init) {
        if (opts.startFrom) st.pos.copy(opts.startFrom); else st.pos.copy(st.desired);
        st.look.copy(p); st.init = true;
      }
      const k = 1 - Math.exp(-dt * st.lerp);
      st.pos.lerp(st.desired, k);
      st.look.lerp(p, 1 - Math.exp(-dt * 10));
      cam.position.copy(st.pos);
      cam.lookAt(st.look);
      if (Math.abs(cam.fov - st.fov) > 0.05) { cam.fov += (st.fov - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
      return true;
    } catch (e) { console.error('[modes] chase cam', e); return false; }
  };
  fn.state = st;
  return fn;
}

/** Slow orbit around a fixed point (spectators in stunt events, results). */
export function makeOrbitCam(center, { radius = 60, height = 25, speed = 0.08, lookY = 0 } = {}) {
  let a = 0;
  const look = new THREE.Vector3();
  return (cam, dt) => {
    a += speed * dt;
    cam.position.set(center.x + Math.cos(a) * radius, center.y + height, center.z + Math.sin(a) * radius);
    look.set(center.x, center.y + lookY, center.z);
    cam.lookAt(look);
    return true;
  };
}
