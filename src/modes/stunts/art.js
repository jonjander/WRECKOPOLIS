// Small procedural-art helpers for stunt stadium/targets (owned by MODES agent). Everything is tracked in a
// Disposer so events can be loaded/unloaded many times without leaks.
import * as THREE from 'three';

export class Disposer {
  constructor() { this.items = []; }
  add(x) { if (x) this.items.push(x); return x; }
  dispose() {
    for (const x of this.items) { try { x.dispose?.(); } catch {} }
    this.items.length = 0;
  }
}

/** Canvas texture. draw(ctx2d, w, h). */
export function canvasTexture(w, h, draw, { nearest = false, repeat = null, disposer = null } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (nearest) { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestMipmapLinearFilter; }
  t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  disposer?.add(t);
  return t;
}

/** Chunky 90s sign text with outline + drop shadow. */
export function drawSignText(g, text, x, y, size, { fill = '#ffd21a', stroke = '#1a1a40', shadow = '#c0102a', font = 'Impact, "Arial Black", sans-serif', align = 'center', italic = true } = {}) {
  g.font = `${italic ? 'italic ' : ''}900 ${size}px ${font}`;
  g.textAlign = align; g.textBaseline = 'middle';
  g.lineJoin = 'round';
  if (shadow) { g.fillStyle = shadow; g.fillText(text, x + size * 0.07, y + size * 0.07); }
  if (stroke) { g.lineWidth = Math.max(2, size * 0.12); g.strokeStyle = stroke; g.strokeText(text, x, y); }
  g.fillStyle = fill; g.fillText(text, x, y);
}

/** Billboard sprite with a text label (name + score etc.). Returns {sprite, texture, material}. */
export function makeLabelSprite(lines, { color = '#ffffff', bg = 'rgba(16,16,48,0.82)', width = 512, height = 160, scale = 6 } = {}) {
  const tex = canvasTexture(width, height, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.fillStyle = bg;
    const r = 26; g.beginPath(); g.moveTo(r, 6); g.lineTo(w - r, 6); g.quadraticCurveTo(w - 6, 6, w - 6, r); g.lineTo(w - 6, h - r);
    g.quadraticCurveTo(w - 6, h - 6, w - r, h - 6); g.lineTo(r, h - 6); g.quadraticCurveTo(6, h - 6, 6, h - r); g.lineTo(6, r); g.quadraticCurveTo(6, 6, r, 6); g.fill();
    g.lineWidth = 8; g.strokeStyle = color; g.stroke();
    const n = lines.length;
    lines.forEach((ln, i) => drawSignText(g, ln, w / 2, h * (i + 0.5) / n + 2, i === 0 ? h * 0.36 : h * 0.3, { fill: i === 0 ? color : '#ffffff', stroke: '#000', shadow: null }));
  });
  const mat = new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true, fog: false, toneMapped: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scale, scale * height / width, 1);
  sprite.renderOrder = 10;
  return { sprite, texture: tex, material: mat, dispose() { tex.dispose(); mat.dispose(); } };
}

/** Merge a list of {geometry, matrix?, color} into one vertex-colored BufferGeometry (non-indexed). */
export function mergeColored(parts) {
  let count = 0;
  const prepared = parts.map((p) => {
    let g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    if (p.matrix) g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    count += g.attributes.position.count;
    return { g, color: new THREE.Color(p.color ?? 0xffffff) };
  });
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), col = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  let o = 0;
  for (const { g, color } of prepared) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2);
    for (let i = 0; i < n; i++) { col[(o + i) * 3] = color.r; col[(o + i) * 3 + 1] = color.g; col[(o + i) * 3 + 2] = color.b; }
    o += n;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1), _p = new THREE.Vector3(), _e = new THREE.Euler();
/** Matrix helper: position + yaw/pitch/roll (radians) + scale. */
export function mat(x, y, z, ry = 0, rx = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e); _p.set(x, y, z); _s.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_p, _q, _s);
}

export const PALETTE = ['#ff3b30', '#ffcc00', '#34c759', '#007aff', '#ff9500', '#af52de', '#ff2d92', '#00c7be', '#ffffff'];
