// Debug-only (--nanDebug): scans the scene for geometry that can produce NaN/Inf pixels
// (NaN/Inf positions, zero-length or NaN normals on rendered triangles, NaN material params / uniforms).
import * as THREE from 'three';

const seen = new WeakSet();
export function scanSceneForNaN(scene, { log = console.warn, maxReports = 30 } = {}) {
  let reports = 0;
  scene.traverse((o) => {
    if (reports >= maxReports) return;
    if (!o.visible) return;
    const g = o.geometry;
    if (o.isMesh && g && g.attributes && g.attributes.position) {
      const pos = g.attributes.position, nrm = g.attributes.normal, col = g.attributes.color;
      let badPos = 0, zeroN = 0, nanN = 0, badCol = 0;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (!Number.isFinite(x + y + z)) badPos++;
        if (nrm) {
          const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
          const l = nx * nx + ny * ny + nz * nz;
          if (!Number.isFinite(l)) nanN++; else if (l < 1e-6) zeroN++;
        }
        if (col) { const c = col.getX(i) + col.getY(i) + (col.itemSize > 2 ? col.getZ(i) : 0); if (!Number.isFinite(c) || c < 0) badCol++; }
      }
      // zero normals only matter if they sit on a triangle with area (degenerate triangles never rasterize)
      let zeroOnFace = 0;
      if (zeroN && nrm) {
        const idx = g.index;
        const tri = idx ? idx.count / 3 : pos.count / 3;
        const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
        for (let t = 0; t < tri; t++) {
          const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          let hasZero = false;
          for (const k of [i0, i1, i2]) { const nx = nrm.getX(k), ny = nrm.getY(k), nz = nrm.getZ(k); if (nx * nx + ny * ny + nz * nz < 1e-6) hasZero = true; }
          if (!hasZero) continue;
          a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
          const area = b.sub(a).cross(c.sub(a)).length();
          if (area > 1e-7) zeroOnFace++;
        }
      }
      if (badPos || nanN || zeroOnFace || badCol) {
        const key = g.uuid + ':' + badPos + ':' + nanN + ':' + zeroOnFace;
        if (!seen.has(g) || badPos || nanN) {
          seen.add(g);
          reports++;
          let path = o.name || o.type; let p = o.parent; for (let k = 0; k < 4 && p; k++, p = p.parent) path = (p.name || p.type) + '/' + path;
          log(`[nanprobe] ${path} mat=${o.material?.type}:${o.material?.name || ''} verts=${pos.count} badPos=${badPos} nanNormal=${nanN} zeroNormalOnFace=${zeroOnFace} badColor=${badCol} key=${key}`);
        }
      }
    }
    if (o.isMesh || o.isSprite || o.isPoints || o.isLine) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        for (const k of ['opacity', 'roughness', 'metalness', 'clearcoat', 'clearcoatRoughness', 'emissiveIntensity', 'envMapIntensity']) {
          if (m[k] !== undefined && !Number.isFinite(m[k])) { reports++; log(`[nanprobe] material ${m.type} ${k}=${m[k]} on ${o.name}`); }
        }
        if (m.color && !Number.isFinite(m.color.r + m.color.g + m.color.b)) { reports++; log(`[nanprobe] material color NaN on ${o.name}`); }
      }
      const e = o.matrixWorld.elements;
      let s = 0; for (let i = 0; i < 16; i++) s += e[i];
      if (!Number.isFinite(s)) { reports++; log(`[nanprobe] NaN matrixWorld on ${o.name || o.type}`); }
      // zero scale matrix -> normalMatrix inverse = Inf
      const det = o.matrixWorld.determinant();
      if (o.isMesh && Math.abs(det) < 1e-12) { reports++; log(`[nanprobe] singular matrixWorld (det=${det}) on ${o.name || o.type} parent=${o.parent?.name}`); }
    }
  });
  return reports;
}

// Pixel probe: renders the scene into a float32 target, finds NaN/Inf/half-float-overflow pixels and raycasts
// through them to name the object responsible. Debug only (stalls the GPU).
let _rt = null, _buf = null, _hbuf = null, _probeN = 0;
const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
export function probePixels(glRenderer, scene, camera, { log = console.warn, scale = 1 } = {}) {
  const size = glRenderer.getDrawingBufferSize(new THREE.Vector2());
  const w = Math.max(1, Math.floor(size.x * scale)), h = Math.max(1, Math.floor(size.y * scale));
  if (!_rt || _rt.width !== w || _rt.height !== h) {
    _rt?.dispose();
    _rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true, samples: 4 });
    _buf = new Float32Array(w * h * 4); _hbuf = new Uint16Array(w * h * 4);
  }
  const prev = glRenderer.getRenderTarget();
  glRenderer.setRenderTarget(_rt);
  glRenderer.render(scene, camera);
  glRenderer.readRenderTargetPixels(_rt, 0, 0, w, h, _hbuf);
  for (let i = 0; i < _hbuf.length; i++) _buf[i] = THREE.DataUtils.fromHalfFloat(_hbuf[i]);
  glRenderer.setRenderTarget(prev);
  let nan = 0, inf = 0, over = 0, maxV = 0;
  const hits = [];
  for (let i = 0; i < w * h; i++) {
    const r = _buf[i * 4], g = _buf[i * 4 + 1], b = _buf[i * 4 + 2];
    const m = Math.max(r, g, b);
    let bad = null;
    if (r !== r || g !== g || b !== b) { nan++; bad = 'NaN'; }
    else if (!Number.isFinite(r + g + b)) { inf++; bad = 'Inf'; }
    else if (m > 60000) { over++; bad = 'over:' + m.toFixed(0); }
    else if (m > maxV) maxV = m;
    if (bad && hits.length < 6) hits.push([i % w, Math.floor(i / w), bad]);
  }
  _probeN = (_probeN || 0) + 1;
  if (_probeN % 15 === 1) log(`[pixelprobe] ok maxFinite=${maxV.toFixed(1)} ${w}x${h}`);
  if (nan || inf || over) {
    const names = [];
    for (const [x, y, bad] of hits) {
      _ndc.set((x + 0.5) / w * 2 - 1, (y + 0.5) / h * 2 - 1);
      _ray.setFromCamera(_ndc, camera);
      const res = _ray.intersectObjects(scene.children, true).find((r) => r.object.visible && (r.object.isMesh || r.object.isSprite));
      let path = '?';
      if (res) { const o = res.object; path = (o.name || o.type) + '<' + (o.parent?.name || o.parent?.type || '') + '<' + (o.parent?.parent?.name || '') + ' mat=' + (Array.isArray(o.material) ? 'multi' : o.material?.type) + ' face=' + res.faceIndex + ' d=' + res.distance.toFixed(1); }
      names.push(`${bad}@${x},${y}:${path}`);
    }
    log(`[pixelprobe] NaN=${nan} Inf=${inf} over=${over} maxFinite=${maxV.toFixed(1)} :: ${names.join(' | ')}`);
  }
  return { nan, inf, over, maxV };
}
