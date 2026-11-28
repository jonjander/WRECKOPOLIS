// Pooled skidmark ribbons (owned by FX). One draw call for all marks.
// A fixed ring buffer of quads; each wheel extends its own strip while it slides. Marks fade out over time
// in the shader (per-vertex birth time), and the oldest quads are recycled when the pool wraps.
import * as THREE from 'three';

const VERT = /* glsl */`
attribute vec4 aCol;   // rgb, alpha
attribute float aBirth;
uniform float uTime, uFadeStart, uFadeLen;
uniform float uFogNear, uFogFar;
varying vec2 vUv;
varying vec4 vCol;
varying float vFog;
void main() {
  vUv = uv;
  float age = uTime - aBirth;
  float fade = 1.0 - clamp((age - uFadeStart) / uFadeLen, 0.0, 1.0);
  vCol = vec4(aCol.rgb, aCol.a * fade);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vFog = smoothstep(uFogNear, uFogFar, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = /* glsl */`
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vCol;
varying float vFog;
void main() {
  float a = texture2D(map, vUv).a * vCol.a * (1.0 - vFog);
  if (a < 0.004) discard;
  gl_FragColor = vec4(vCol.rgb * a, a);
}`;

const _d = new THREE.Vector3(), _s = new THREE.Vector3();

export class Skidmarks {
  constructor({ max = 3000, texture }) {
    this.max = max;
    this.cursor = 0;
    this.time = 0;
    const nv = max * 4;
    this.posArr = new Float32Array(nv * 3);
    this.uvArr = new Float32Array(nv * 2);
    this.colArr = new Float32Array(nv * 4);
    this.birthArr = new Float32Array(nv).fill(-1e6);
    const idx = new Uint32Array(max * 6);
    for (let q = 0; q < max; q++) {
      const v = q * 4, o = q * 6;
      idx[o] = v; idx[o + 1] = v + 2; idx[o + 2] = v + 1; idx[o + 3] = v + 1; idx[o + 4] = v + 2; idx[o + 5] = v + 3;
    }
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage);
    this.aUv = new THREE.BufferAttribute(this.uvArr, 2).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.colArr, 4).setUsage(THREE.DynamicDrawUsage);
    this.aBirth = new THREE.BufferAttribute(this.birthArr, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos);
    geo.setAttribute('uv', this.aUv);
    geo.setAttribute('aCol', this.aCol);
    geo.setAttribute('aBirth', this.aBirth);
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geometry = geo;
    this.uniforms = {
      map: { value: texture }, uTime: { value: 0 }, uFadeStart: { value: 18 }, uFadeLen: { value: 10 },
      uFogNear: { value: 1e5 }, uFogFar: { value: 2e5 },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.name = 'fx:skidmarks';
    this.dirtyMin = Infinity; this.dirtyMax = -1;
    this._attrs = [this.aPos, 12, this.aUv, 8, this.aCol, 16, this.aBirth, 4];
  }

  /** Per-wheel strip state. */
  createTrack(width = 0.26) {
    return { active: false, x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0, rx: 0, ry: 0, rz: 0, v: 0, a: 0, width };
  }

  /** Break the strip (wheel stopped sliding / lost contact). */
  lift(tr) { tr.active = false; }

  /**
   * Extend a wheel's strip to (x,y,z) (ground point) with opacity alpha and color (linear rgb).
   * Only adds geometry every ~0.3 m of travel.
   */
  mark(tr, x, y, z, alpha, r, g, b) {
    if (!tr.active) {
      tr.active = true; tr.x = x; tr.y = y; tr.z = z; tr.a = alpha; tr.hasEdge = false;
      return;
    }
    _d.set(x - tr.x, 0, z - tr.z);
    const len = _d.length();
    if (len < 0.3) return;
    if (len > 4) { tr.x = x; tr.y = y; tr.z = z; tr.hasEdge = false; return; } // teleport / respawn
    _d.multiplyScalar(1 / len);
    _s.set(-_d.z, 0, _d.x).multiplyScalar(tr.width * 0.5);
    const q = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const v = q * 4;
    const P = this.posArr, U = this.uvArr, C = this.colArr, B = this.birthArr;
    // start edge (reuse previous end edge for a continuous ribbon)
    if (tr.hasEdge) {
      P[v * 3] = tr.lx; P[v * 3 + 1] = tr.ly; P[v * 3 + 2] = tr.lz;
      P[v * 3 + 3] = tr.rx; P[v * 3 + 4] = tr.ry; P[v * 3 + 5] = tr.rz;
    } else {
      P[v * 3] = tr.x + _s.x; P[v * 3 + 1] = tr.y; P[v * 3 + 2] = tr.z + _s.z;
      P[v * 3 + 3] = tr.x - _s.x; P[v * 3 + 4] = tr.y; P[v * 3 + 5] = tr.z - _s.z;
    }
    const lx = x + _s.x, lz = z + _s.z, rx = x - _s.x, rz = z - _s.z;
    P[v * 3 + 6] = lx; P[v * 3 + 7] = y; P[v * 3 + 8] = lz;
    P[v * 3 + 9] = rx; P[v * 3 + 10] = y; P[v * 3 + 11] = rz;
    const v0 = tr.v, v1 = tr.v + len / 1.2;
    U[v * 2] = 0; U[v * 2 + 1] = v0; U[v * 2 + 2] = 1; U[v * 2 + 3] = v0;
    U[v * 2 + 4] = 0; U[v * 2 + 5] = v1; U[v * 2 + 6] = 1; U[v * 2 + 7] = v1;
    tr.v = v1 > 512 ? v1 - 512 : v1; // integer wrap keeps the repeating tread continuous
    const a0 = tr.hasEdge ? tr.a : 0;
    for (let k = 0; k < 4; k++) {
      const c = (v + k) * 4;
      C[c] = r; C[c + 1] = g; C[c + 2] = b; C[c + 3] = k < 2 ? a0 : alpha;
      B[v + k] = this.time;
    }
    tr.lx = lx; tr.ly = y; tr.lz = lz; tr.rx = rx; tr.ry = y; tr.rz = rz;
    tr.x = x; tr.y = y; tr.z = z; tr.a = alpha; tr.hasEdge = true;
    if (q < this.dirtyMin) this.dirtyMin = q;
    if (q > this.dirtyMax) this.dirtyMax = q;
  }

  update(dt, fog) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    if (fog && fog.isFog) { this.uniforms.uFogNear.value = fog.near; this.uniforms.uFogFar.value = fog.far; }
    if (this.dirtyMax >= 0) {
      const q0 = this.dirtyMin, n = this.dirtyMax - this.dirtyMin + 1;
      const A = this._attrs;
      for (let k = 0; k < A.length; k += 2) {
        const attr = A[k], comp = A[k + 1];
        attr.clearUpdateRanges();
        attr.addUpdateRange(q0 * comp, n * comp);
        attr.needsUpdate = true;
      }
      this.dirtyMin = Infinity; this.dirtyMax = -1;
    }
  }

  dispose() {
    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
