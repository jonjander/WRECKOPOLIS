// BLOOD MODE: persistent blood on the road (FIX-NORESPAWN). One InstancedMesh (1 draw) of flat splat quads that stay for
// the whole event, so lap 2 shows the aftermath of lap 1 (FX's own blood decals fade after 30-75 s; these do not).
//
//   const d = new BloodDecals({scene, physics, quality})
//   d.add(x, y, z, size, {pool})   raycasts the static ground below (x, y+1.5, z) and lays a splat on it (oriented to
//                                  the surface normal); returns false if there is no ground
//   d.count / d.dispose()
// Capacity per quality; when full, the oldest splat that is far from the camera is recycled (never one right next to it).
import * as THREE from 'three';
import { G, groups } from '../physics/physics.js';

const CAP = { high: 360, medium: 240, low: 140 };
const RAY = groups(G.WHEELRAY, G.STATIC);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _n = new THREE.Vector3(), _qs = new THREE.Quaternion(), _z = new THREE.Vector3(0, 0, 1);
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _o = { x: 0, y: 0, z: 0 }, _down = { x: 0, y: -1, z: 0 };

let _tex = null;
/** Procedural cartoon splat (pooled blob + drips + satellite drops), cached for the session (fixed size). */
function splatTexture() {
  if (_tex) return _tex;
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const blob = (x, y, r, col) => {
    g.fillStyle = col; g.beginPath();
    const n = 14;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2, rr = r * (0.78 + rnd() * 0.36);
      const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.closePath(); g.fill();
  };
  // satellite drops + streaks
  for (let i = 0; i < 16; i++) {
    const a = rnd() * Math.PI * 2, d = 30 + rnd() * 28;
    blob(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, 2 + rnd() * 5, 'rgba(150,8,14,0.95)');
  }
  for (let i = 0; i < 7; i++) {
    const a = rnd() * Math.PI * 2, d0 = 18, d1 = 34 + rnd() * 20;
    g.strokeStyle = 'rgba(150,8,14,0.95)'; g.lineWidth = 3 + rnd() * 4; g.lineCap = 'round';
    g.beginPath(); g.moveTo(64 + Math.cos(a) * d0, 64 + Math.sin(a) * d0); g.lineTo(64 + Math.cos(a) * d1, 64 + Math.sin(a) * d1); g.stroke();
  }
  // main pool: dark rim, wet red body, glossy highlight
  blob(64, 64, 36, 'rgba(120,6,10,0.97)');
  blob(62, 63, 31, 'rgba(176,12,20,0.97)');
  blob(58, 58, 13, 'rgba(214,40,46,0.55)');
  _tex = new THREE.CanvasTexture(c);
  _tex.colorSpace = THREE.SRGBColorSpace;
  _tex.anisotropy = 4;
  return _tex;
}

export class BloodDecals {
  constructor({ scene, physics, quality = 'high' }) {
    this.scene = scene; this.physics = physics;
    this.cap = CAP[quality] || CAP.high;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.mat = new THREE.MeshStandardMaterial({
      map: splatTexture(), transparent: true, depthWrite: false, roughness: 0.28, metalness: 0.0,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, this.cap);
    this.mesh.name = 'blood:decals';
    this.mesh.frustumCulled = false; this.mesh.castShadow = false; this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.cap; i++) this.mesh.setMatrixAt(i, _zero);
    this.mesh.count = 0;
    scene.add(this.mesh);
    this.items = [];      // {x, z, i} in insertion order (oldest first)
    this.free = [];
    for (let i = this.cap - 1; i >= 0; i--) this.free.push(i);
    this.high = 0;        // highest used index + 1 (mesh.count)
    this.camera = null;
  }

  get count() { return this.items.length; }

  /** Lay a splat of `size` m on the static ground under (x, z). */
  add(x, y, z, size = 1.5, { pool = false } = {}) {
    if (!this.physics) return false;
    // dedupe: a splat already (almost) here -> just grow it a little instead of stacking alpha
    for (let k = this.items.length - 1, n = 0; k >= 0 && n < 40; k--, n++) {
      const it = this.items[k];
      if ((it.x - x) ** 2 + (it.z - z) ** 2 < (size * 0.35) ** 2 && it.size >= size * 0.8) return true;
    }
    let hit = null;
    try { _o.x = x; _o.y = y + 1.5; _o.z = z; hit = this.physics.raycast(_o, _down, 6, RAY); } catch { hit = null; }
    if (!hit) return false;
    let i;
    if (this.free.length) i = this.free.pop();
    else i = this._recycle(x, z);
    if (i === undefined) return false;
    _n.set(hit.normal.x, hit.normal.y, hit.normal.z);
    if (_n.y < 0.5) _n.set(0, 1, 0);
    _q.setFromUnitVectors(_z, _n);
    _qs.setFromAxisAngle(_z, Math.random() * Math.PI * 2);
    _q.multiply(_qs);
    const sx = size * (0.85 + Math.random() * 0.3), sy = size * (0.85 + Math.random() * 0.3) * (pool ? 0.9 : 1);
    _p.set(hit.point.x + _n.x * 0.02, hit.point.y + _n.y * 0.02, hit.point.z + _n.z * 0.02);
    _m.compose(_p, _q, _s.set(sx, sy, 1));
    this.mesh.setMatrixAt(i, _m);
    if (i + 1 > this.high) { this.high = i + 1; this.mesh.count = this.high; }
    this.mesh.instanceMatrix.addUpdateRange(i * 16, 16); // ranges accumulate until the next upload (three clears them)
    this.mesh.instanceMatrix.needsUpdate = true;
    this.items.push({ x, z, i, size });
    return true;
  }

  /** Full: reuse the oldest splat that is not near the camera (scan the 64 oldest), else the oldest. */
  _recycle(x, z) {
    if (!this.items.length) return undefined;
    const cam = this.camera?.position;
    let k = 0;
    if (cam) {
      for (let j = 0; j < Math.min(64, this.items.length); j++) {
        const it = this.items[j];
        if ((it.x - cam.x) ** 2 + (it.z - cam.z) ** 2 > 90 * 90) { k = j; break; }
      }
    }
    const it = this.items.splice(k, 1)[0];
    return it.i;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose(); this.mat.dispose(); this.mesh.dispose?.();
    this.items.length = 0; this.free.length = 0;
  }
}
