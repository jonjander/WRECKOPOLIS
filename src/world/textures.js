// WRECKOPOLIS procedural canvas textures (WORLD module).
// Everything is drawn at runtime on 2D canvases with a deterministic per-texture PRNG, so textures are
// identical every run. API:
//   getTex(name) -> cached THREE.CanvasTexture        disposeTextures()
//   atlasUV(name, index) -> {u0,v0,u1,v1}              atlasCount(name)
//   TEXTURE_NAMES, SIGN_NAMES, BILLBOARD_NAMES, GRAFFITI_NAMES, makeLabelTexture(text, opts)
// Facade textures are 256x256 = 4 bays (4 m) x 4 floors (3.5 m); walls are near-white so per-building
// vertex colors tint them.
import * as THREE from 'three';

// ---------------------------------------------------------------- utilities
const TAU = Math.PI * 2;
function hashStr(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = (rng, a, b) => a + (b - a) * rng();
const RI = (rng, a, b) => Math.floor(a + (b - a + 1) * rng());
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
function shuffle(rng, arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return { c, g: c.getContext('2d', { willReadFrequently: true }) }; }
function hex2rgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function shade(h, f) {
  const [r, g, b] = hex2rgb(h);
  const m = f >= 0 ? (c) => c + (255 - c) * f : (c) => c * (1 + f);
  return `rgb(${m(r) | 0},${m(g) | 0},${m(b) | 0})`;
}
function rgba(h, a) { const [r, g, b] = hex2rgb(h); return `rgba(${r},${g},${b},${a})`; }

function pixels(g, w, h, fn) {
  const id = g.getImageData(0, 0, w, h); const d = id.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) fn(d, (y * w + x) * 4, x, y);
  g.putImageData(id, 0, 0);
}
function grain(g, w, h, rng, amt, chroma = 0) {
  pixels(g, w, h, (d, i) => {
    if (d[i + 3] === 0) return;
    const n = (rng() - 0.5) * 2 * amt, c = chroma ? (rng() - 0.5) * chroma : 0;
    d[i] += n + c; d[i + 1] += n; d[i + 2] += n - c;
  });
}
// periodic value noise: returns f(x, y) with x, y in "texture units" (period 1)
function makeNoise(rng, cells) {
  const v = new Float32Array(cells * cells);
  for (let i = 0; i < v.length; i++) v[i] = rng();
  return (x, y) => {
    const fx = (((x % 1) + 1) % 1) * cells, fy = (((y % 1) + 1) % 1) * cells;
    const x0 = Math.floor(fx) % cells, y0 = Math.floor(fy) % cells, tx = fx - Math.floor(fx), ty = fy - Math.floor(fy);
    const x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const a = v[y0 * cells + x0], b = v[y0 * cells + x1], c = v[y1 * cells + x0], d = v[y1 * cells + x1];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}
function fbm(rng, octaves, base) {
  const ns = []; for (let o = 0; o < octaves; o++) ns.push(makeNoise(rng, base << o));
  return (x, y) => { let s = 0, a = 0.5, t = 0; for (const n of ns) { s += n(x, y) * a; t += a; a *= 0.5; } return s / t; };
}
// draw fn() 9 times shifted by the texture size so anything crossing an edge tiles seamlessly
function wrapped(g, w, h, fn) {
  for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) { g.save(); g.translate(dx, dy); fn(); g.restore(); }
}
// erode the alpha of a canvas (worn paint)
function wear(c, rng, strength = 0.5, speck = 0.05, cells = 8) {
  const g = c.getContext('2d'); const n = fbm(rng, 3, cells); const w = c.width, h = c.height;
  pixels(g, w, h, (d, i, x, y) => {
    if (!d[i + 3]) return;
    const v = n(x / w, y / h);
    let a = 1 - strength * Math.max(0, (v - 0.42) * 2.4);
    if (rng() < speck) a *= R(rng, 0.1, 0.6);
    d[i + 3] *= Math.max(0, Math.min(1, a));
  });
}
function fitFont(g, text, maxW, size, family, weight = 'bold') {
  let s = size;
  for (; s > 6; s--) { g.font = `${weight} ${s}px ${family}`; if (g.measureText(text).width <= maxW) break; }
  return s;
}
function rrect(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function starPath(g, cx, cy, r1, r2, n = 5, rot = -Math.PI / 2) {
  g.beginPath();
  for (let i = 0; i < n * 2; i++) { const r = i % 2 ? r2 : r1; const a = rot + (i * Math.PI) / n; g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
  g.closePath();
}
function boltPath(g, x, y, s) {
  g.beginPath();
  g.moveTo(x + 0.58 * s, y); g.lineTo(x + 0.12 * s, y + 0.58 * s); g.lineTo(x + 0.44 * s, y + 0.58 * s);
  g.lineTo(x + 0.3 * s, y + s); g.lineTo(x + 0.88 * s, y + 0.38 * s); g.lineTo(x + 0.56 * s, y + 0.38 * s); g.lineTo(x + 0.78 * s, y);
  g.closePath();
}
function outlinedText(g, text, x, y, { fill = '#fff', stroke = '#000', lw = 6, shadow = null, sx = 4, sy = 4 } = {}) {
  g.lineJoin = 'round'; g.miterLimit = 2;
  if (shadow) { g.fillStyle = shadow; g.strokeStyle = shadow; g.lineWidth = lw; g.strokeText(text, x + sx, y + sy); g.fillText(text, x + sx, y + sy); }
  if (stroke && lw) { g.strokeStyle = stroke; g.lineWidth = lw; g.strokeText(text, x, y); }
  g.fillStyle = fill; g.fillText(text, x, y);
}
function sunburst(g, cx, cy, r, n, c1, c2, rot = 0) {
  g.fillStyle = c1; g.fillRect(cx - r, cy - r, r * 2, r * 2);
  g.fillStyle = c2;
  for (let i = 0; i < n; i++) {
    const a0 = rot + (i / n) * TAU, a1 = rot + ((i + 0.5) / n) * TAU;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r); g.lineTo(cx + Math.cos(a1) * r, cy + Math.sin(a1) * r); g.closePath(); g.fill();
  }
}
// near-white wall with grain + soft periodic blotches
function wallBase(g, w, h, rng, base = [240, 238, 232], grainAmt = 5, blotch = 6, cells = 4) {
  const n = fbm(rng, 3, cells);
  pixels(g, w, h, (d, i, x, y) => {
    const v = (n(x / w, y / h) - 0.5) * 2 * blotch + (rng() - 0.5) * 2 * grainAmt;
    d[i] = base[0] + v; d[i + 1] = base[1] + v; d[i + 2] = base[2] + v; d[i + 3] = 255;
  });
}
function diagBands(g, W, H, bands) { // stripes over (x + y) mod W, seamless when W === H
  for (const bd of bands) {
    g.fillStyle = bd.color;
    for (let k = -1; k <= 2; k++) {
      const o = k * W; g.beginPath();
      g.moveTo(bd.a + o, 0); g.lineTo(bd.b + o, 0); g.lineTo(bd.b + o - H, H); g.lineTo(bd.a + o - H, H); g.closePath(); g.fill();
    }
  }
}

// ---------------------------------------------------------------- windows
const CURTAINS = ['#ff6fa3', '#ffb03a', '#4fc3f7', '#9b6bff', '#ff5a4f', '#5fd38a', '#ffe14d', '#ffffff'];
function windowStates(rng, n, litFrac = 0.2) {
  const others = ['blinds', 'blindsHalf', 'curtains', 'curtains', 'plant', 'plain', 'plain', 'plain', 'dark', 'curtains', 'blinds', 'plain'];
  const arr = [];
  const lit = Math.round(n * litFrac);
  for (let i = 0; i < n; i++) arr.push(i < lit ? (i % 3 === 2 ? 'litBlinds' : 'lit') : others[(i * 7 + RI(rng, 0, 11)) % others.length]);
  return shuffle(rng, arr);
}
function drawGlass(g, rng, x, y, w, h, state, streak = true) {
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  const lit = state === 'lit' || state === 'litBlinds';
  if (lit) {
    const gr = g.createLinearGradient(x, y, x, y + h);
    gr.addColorStop(0, '#fff7cf'); gr.addColorStop(0.55, '#ffd76a'); gr.addColorStop(1, '#f5a443');
    g.fillStyle = gr; g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(170,92,30,0.42)';
    const k = RI(rng, 0, 2);
    if (k === 0) { // lamp
      const lx = x + R(rng, 0.3, 0.7) * w;
      g.fillRect(lx - 0.7, y + h * 0.42, 1.4, h * 0.6);
      g.beginPath(); g.moveTo(lx - h * 0.16, y + h * 0.44); g.lineTo(lx + h * 0.16, y + h * 0.44); g.lineTo(lx + h * 0.09, y + h * 0.26); g.lineTo(lx - h * 0.09, y + h * 0.26); g.fill();
      g.fillStyle = 'rgba(255,255,230,0.6)'; g.beginPath(); g.arc(lx, y + h * 0.4, h * 0.2, 0, TAU); g.fill();
    } else if (k === 1) { // bookshelf
      const bw = w * 0.55, bx = x + (rng() < 0.5 ? 1 : w - bw - 1);
      for (let i = 0; i < 3; i++) {
        const sy = y + h * (0.32 + i * 0.22);
        g.fillRect(bx, sy, bw, 1.2);
        for (let b = bx + 1; b < bx + bw - 2; b += 2.2) g.fillRect(b, sy - R(rng, 3, 5), 1.4, R(rng, 3, 5));
      }
    } else { // person
      const px = x + R(rng, 0.3, 0.7) * w;
      g.beginPath(); g.arc(px, y + h * 0.46, h * 0.1, 0, TAU); g.fill();
      rrect(g, px - h * 0.15, y + h * 0.58, h * 0.3, h * 0.6, 3); g.fill();
    }
  } else {
    const dark = state === 'dark';
    const gr = g.createLinearGradient(x, y, x + w * 0.7, y + h);
    gr.addColorStop(0, dark ? '#55739a' : '#9cc5e8'); gr.addColorStop(0.45, dark ? '#3a5677' : '#6890ba'); gr.addColorStop(1, dark ? '#2e4664' : '#4d719a');
    g.fillStyle = gr; g.fillRect(x, y, w, h);
    if (state === 'plant') {
      const px = x + w * R(rng, 0.3, 0.7), py = y + h;
      g.fillStyle = '#2f9a45';
      for (let i = 0; i < 9; i++) { g.beginPath(); g.ellipse(px + R(rng, -w * 0.25, w * 0.25), py - h * R(rng, 0.25, 0.55), w * 0.1, h * 0.08, R(rng, 0, 3), 0, TAU); g.fill(); }
      g.fillStyle = '#5fd06a';
      for (let i = 0; i < 5; i++) { g.beginPath(); g.ellipse(px + R(rng, -w * 0.2, w * 0.2), py - h * R(rng, 0.3, 0.55), w * 0.07, h * 0.05, R(rng, 0, 3), 0, TAU); g.fill(); }
      g.fillStyle = '#d9653a'; g.beginPath(); g.moveTo(px - w * 0.17, py - h * 0.2); g.lineTo(px + w * 0.17, py - h * 0.2); g.lineTo(px + w * 0.12, py); g.lineTo(px - w * 0.12, py); g.fill();
    }
  }
  if (state === 'blinds' || state === 'litBlinds' || state === 'blindsHalf') {
    const bh = h * (state === 'blinds' ? R(rng, 0.55, 0.95) : R(rng, 0.25, 0.5));
    g.fillStyle = state === 'litBlinds' ? '#fff2c0' : '#efe9da'; g.fillRect(x, y, w, bh);
    g.fillStyle = 'rgba(110,95,70,0.35)';
    for (let yy = y + 2; yy < y + bh - 1; yy += 2.5) g.fillRect(x, yy, w, 0.9);
    g.fillStyle = '#a99f88'; g.fillRect(x, y + bh - 1.5, w, 1.5);
  }
  if (state === 'curtains') {
    const col = pick(rng, CURTAINS), cw = w * R(rng, 0.22, 0.4);
    for (const cx of [x, x + w - cw]) {
      g.fillStyle = col; g.fillRect(cx, y, cw, h);
      g.fillStyle = 'rgba(0,0,0,0.18)';
      for (let fx = cx + 1.5; fx < cx + cw; fx += 3) g.fillRect(fx, y, 1, h);
    }
    g.fillStyle = shade(col, -0.15); g.fillRect(x, y, w, Math.max(2, h * 0.1));
  }
  if (streak && !lit) {
    g.fillStyle = 'rgba(235,248,255,0.55)';
    const s0 = x + w * R(rng, 0.0, 0.45);
    g.beginPath(); g.moveTo(s0, y); g.lineTo(s0 + w * 0.22, y); g.lineTo(s0 + w * 0.22 - h * 0.7, y + h); g.lineTo(s0 - h * 0.7, y + h); g.fill();
    g.fillStyle = 'rgba(235,248,255,0.28)';
    g.beginPath(); g.moveTo(s0 + w * 0.32, y); g.lineTo(s0 + w * 0.4, y); g.lineTo(s0 + w * 0.4 - h * 0.7, y + h); g.lineTo(s0 + w * 0.32 - h * 0.7, y + h); g.fill();
  } else if (streak) {
    g.fillStyle = 'rgba(255,255,255,0.25)';
    const s0 = x + w * 0.2;
    g.beginPath(); g.moveTo(s0, y); g.lineTo(s0 + w * 0.18, y); g.lineTo(s0 + w * 0.18 - h * 0.7, y + h); g.lineTo(s0 - h * 0.7, y + h); g.fill();
  }
  // frame shadow inside the glass (top + left)
  g.fillStyle = 'rgba(20,30,50,0.3)'; g.fillRect(x, y, w, 2); g.fillRect(x, y, 1.5, h);
  g.restore();
}
// window with frame, mullions, sill, soft shadow
function windowUnit(g, rng, x, y, w, h, state, o = {}) {
  const { frame = '#fdfcf8', fw = 2, mull = 'sash', sill = true, reveal = true } = o;
  if (reveal) { g.fillStyle = 'rgba(80,70,60,0.28)'; g.fillRect(x - fw - 1, y - fw - 1, w + fw * 2 + 2, h + fw * 2 + 2); }
  drawGlass(g, rng, x, y, w, h, state);
  g.fillStyle = frame;
  g.fillRect(x - fw, y - fw, w + fw * 2, fw); g.fillRect(x - fw, y + h, w + fw * 2, fw);
  g.fillRect(x - fw, y, fw, h); g.fillRect(x + w, y, fw, h);
  if (mull === 'sash') { g.fillRect(x, y + h * 0.48, w, Math.max(1.5, fw * 0.8)); }
  else if (mull === 'cross') { g.fillRect(x, y + h * 0.42, w, 1.5); g.fillRect(x + w / 2 - 0.75, y, 1.5, h); }
  else if (mull === 'vert') { g.fillRect(x + w / 2 - 0.75, y, 1.5, h); }
  else if (mull === 'grid') { g.fillRect(x, y + h * 0.48, w, 2); for (let i = 1; i < 3; i++) { g.fillRect(x + (w * i) / 3 - 0.5, y, 1, h); } g.fillRect(x, y + h * 0.24, w, 1); g.fillRect(x, y + h * 0.74, w, 1); }
  g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(x - fw, y + h + fw - 0.5, w + fw * 2, 0.8);
  if (sill) {
    g.fillStyle = 'rgba(60,50,40,0.22)'; g.fillRect(x - fw - 2, y + h + fw + 3, w + fw * 2 + 4, 3);
    g.fillStyle = '#fefdfa'; g.fillRect(x - fw - 2, y + h + fw, w + fw * 2 + 4, 3);
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(x - fw - 2, y + h + fw + 2, w + fw * 2 + 4, 1);
  }
}
function acUnit(g, rng, x, y) {
  g.fillStyle = 'rgba(40,40,40,0.22)'; g.fillRect(x + 1.5, y + 1.5, 14, 9);
  g.fillStyle = '#ecebe6'; g.fillRect(x, y, 14, 9);
  g.fillStyle = '#a9a9a2'; for (let i = 0; i < 3; i++) g.fillRect(x + 2, y + 2 + i * 2.2, 10, 1);
  g.fillStyle = '#ffffff'; g.fillRect(x, y, 14, 1);
  g.fillStyle = 'rgba(110,100,80,0.14)'; g.fillRect(x + 6, y + 9, 2, R(rng, 6, 16));
}

// ---------------------------------------------------------------- facades
function facadeOffice(g, rng, W, H) {
  wallBase(g, W, H, rng, [238, 238, 236], 3, 3);
  const states = windowStates(rng, 64, 0.14).map((s) => (s === 'plant' || s === 'curtains' ? 'plain' : s));
  const glass = [];
  for (let fy = 0; fy < 4; fy++) {
    const y0 = fy * 64;
    // spandrel: two thin grooves
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, y0 + 5, W, 1);
    g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(0, y0 + 6, W, 1);
    for (let p = 0; p < 16; p++) {
      const x = p * 16 + 1, y = y0 + 14, w = 14, h = 50;
      const st = states[fy * 16 + p];
      const gr = g.createLinearGradient(x, y, x, y + h);
      if (st === 'lit' || st === 'litBlinds') { drawGlass(g, rng, x, y, w, h, st, false); }
      else {
        const d = st === 'dark' ? 0.75 : 1;
        gr.addColorStop(0, `rgb(${70 * d | 0},${108 * d | 0},${150 * d | 0})`); gr.addColorStop(0.7, `rgb(${112 * d | 0},${160 * d | 0},${206 * d | 0})`); gr.addColorStop(1, `rgb(${92 * d | 0},${136 * d | 0},${182 * d | 0})`);
        g.fillStyle = gr; g.fillRect(x, y, w, h);
        if (st === 'blinds' || st === 'blindsHalf') drawGlass(g, rng, x, y, w, h, st, false);
      }
      glass.push([x, y, w, h]);
    }
  }
  // global sky reflections, seamless
  g.save(); g.beginPath(); for (const r of glass) g.rect(...r); g.clip();
  diagBands(g, W, H, [
    { a: 30, b: 70, color: 'rgba(225,245,255,0.22)' }, { a: 40, b: 62, color: 'rgba(235,250,255,0.3)' },
    { a: 150, b: 158, color: 'rgba(235,250,255,0.35)' }, { a: 196, b: 236, color: 'rgba(200,230,255,0.15)' },
  ]);
  // cloud blobs reflected (wrapped)
  const clouds = []; for (let i = 0; i < 7; i++) clouds.push([R(rng, 0, W), R(rng, 0, H), R(rng, 8, 18)]);
  wrapped(g, W, H, () => { g.fillStyle = 'rgba(255,255,255,0.13)'; for (const [cx, cy, r] of clouds) { g.beginPath(); g.ellipse(cx, cy, r * 1.8, r * 0.7, 0, 0, TAU); g.fill(); } });
  g.restore();
  // mullions + transoms
  for (let fy = 0; fy < 4; fy++) {
    const y0 = fy * 64;
    g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(0, y0 + 14, W, 1.5);
    g.fillStyle = '#f7f7f5'; g.fillRect(0, y0 + 12, W, 2);
    for (let p = 0; p < 16; p++) {
      const x = p * 16;
      g.fillStyle = (p % 4 === 0) ? '#ffffff' : '#e9ecef'; g.fillRect(x - (p % 4 === 0 ? 1 : 0.5), y0 + 13, p % 4 === 0 ? 2 : 1.2, 51);
      g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x + (p % 4 === 0 ? 1 : 0.7), y0 + 14, 0.8, 50);
    }
    g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillRect(0, y0 + 46, W, 1);
  }
  grain(g, W, H, rng, 2);
}

function facadeBrick(g, rng, W, H) {
  g.fillStyle = '#f7f5f0'; g.fillRect(0, 0, W, H);
  const rows = 48, cols = 16;
  const tone = []; for (let i = 0; i < rows * cols; i++) tone.push([R(rng, 196, 230), R(rng, -5, 5)]);
  for (let r = 0; r < rows; r++) {
    const y0 = Math.round((r * H) / rows), y1 = Math.round(((r + 1) * H) / rows);
    const off = (r % 2) * 8;
    for (let i = -1; i <= cols; i++) {
      const [l, wv] = tone[r * cols + (((i % cols) + cols) % cols)];
      const x0 = i * 16 + off;
      g.fillStyle = `rgb(${(l + 6 + wv) | 0},${l | 0},${(l - 7) | 0})`; g.fillRect(x0, y0, 15, y1 - y0 - 1);
      g.fillStyle = 'rgba(255,255,255,0.22)'; g.fillRect(x0, y0, 15, 1);
      g.fillStyle = 'rgba(0,0,0,0.08)'; g.fillRect(x0, y1 - 2, 15, 1);
    }
  }
  grain(g, W, H, rng, 7);
  const states = windowStates(rng, 16);
  for (let fy = 0; fy < 4; fy++) for (let bx = 0; bx < 4; bx++) {
    const x = bx * 64 + 20, y = fy * 64 + 15, w = 24, h = 32;
    // stone lintel with keystone
    g.fillStyle = 'rgba(60,40,30,0.25)'; g.fillRect(x - 5, y - 6, 34, 7);
    g.fillStyle = '#fbf8f1'; g.fillRect(x - 6, y - 8, 36, 6);
    g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(x + 8, y - 10); g.lineTo(x + 16, y - 10); g.lineTo(x + 14.5, y - 2); g.lineTo(x + 9.5, y - 2); g.fill();
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(x - 6, y - 3, 36, 1);
    windowUnit(g, rng, x, y, w, h, states[fy * 4 + bx], { fw: 3, mull: 'sash' });
    if ((fy + bx) % 3 === 1 && bx !== 0) acUnit(g, rng, x + R(rng, 2, 10), y + h + 7);
  }
  // fire escape in bay 0
  const iron = '#3f4652';
  wrapped(g, W, H, () => {
    for (let fy = 0; fy < 4; fy++) {
      const py = fy * 64 + 52, x0 = 4, x1 = 58;
      g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x0, py + 3, x1 - x0, 4);
      g.fillStyle = iron; g.fillRect(x0, py, x1 - x0, 2.5); g.fillRect(x0, py - 12, x1 - x0, 1.5); g.fillRect(x0, py - 6, x1 - x0, 1);
      for (let bx = x0; bx <= x1; bx += 3.6) g.fillRect(bx, py - 12, 1, 12);
      // ladder down to the next floor
      g.strokeStyle = iron; g.lineWidth = 1.4; g.beginPath();
      g.moveTo(x1 - 6, py + 2); g.lineTo(x0 + 10, py + 64 - 12); g.moveTo(x1 - 1, py + 2); g.lineTo(x0 + 15, py + 64 - 12); g.stroke();
      g.lineWidth = 1;
      for (let t = 0.08; t < 1; t += 0.1) { const lx = x1 - 6 + (x0 + 10 - (x1 - 6)) * t, ly = py + 2 + (62 - 12) * t; g.beginPath(); g.moveTo(lx, ly); g.lineTo(lx + 5, ly); g.stroke(); }
    }
  });
}

function facadeStucco(g, rng, W, H) {
  wallBase(g, W, H, rng, [244, 241, 235], 4, 7, 6);
  const states = windowStates(rng, 16);
  const SH = ['#2ec4b6', '#ff7eb6', '#ffd23f', '#4aa8ff', '#ff9f43', '#ffffff', '#2ec4b6', '#a77bff'];
  const balc = new Set([1, 6, 11, 12]);
  for (let fy = 0; fy < 4; fy++) {
    // deco grooves at the floor line
    const yl = fy * 64 + 58;
    g.fillStyle = 'rgba(0,0,0,0.13)'; g.fillRect(0, yl, W, 1); g.fillRect(0, yl + 3, W, 1);
    g.fillStyle = 'rgba(255,255,255,0.8)'; g.fillRect(0, yl + 1, W, 1); g.fillRect(0, yl + 4, W, 1);
    for (let bx = 0; bx < 4; bx++) {
      const i = fy * 4 + bx, cx = bx * 64, cy = fy * 64;
      if (i === 9) { // porthole
        g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.arc(cx + 33, cy + 31, 13, 0, TAU); g.fill();
        g.save(); g.beginPath(); g.arc(cx + 32, cy + 30, 11, 0, TAU); g.clip(); drawGlass(g, rng, cx + 20, cy + 18, 24, 24, 'plain'); g.restore();
        g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.beginPath(); g.arc(cx + 32, cy + 30, 11.5, 0, TAU); g.stroke();
        continue;
      }
      const isB = balc.has(i);
      const x = cx + 19, y = cy + (isB ? 13 : 16), w = 26, h = isB ? 38 : 28;
      // eyebrow ledge
      g.fillStyle = 'rgba(70,50,40,0.22)'; g.fillRect(x - 6, y - 4, w + 12, 5);
      g.fillStyle = '#ffffff'; g.fillRect(x - 7, y - 7, w + 14, 3);
      const sh = SH[(i * 5 + 3) % SH.length], hasSh = !isB && i % 3 !== 2;
      windowUnit(g, rng, x, y, w, h, states[i], { fw: 2, mull: isB ? 'vert' : 'cross', sill: !isB });
      if (hasSh) for (const sx of [x - 11, x + w + 2]) {
        g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(sx + 1, y + 1, 9, h);
        g.fillStyle = sh; g.fillRect(sx, y - 1, 9, h + 2);
        g.fillStyle = 'rgba(0,0,0,0.2)'; for (let yy = y + 1; yy < y + h; yy += 2.4) g.fillRect(sx + 1, yy, 7, 0.9);
        g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(sx, y - 1, 1, h + 2);
      }
      if (isB) {
        const by = y + h + 2;
        g.fillStyle = 'rgba(60,40,30,0.25)'; g.fillRect(x - 9, by + 3, w + 18, 4);
        g.fillStyle = '#ffffff'; g.fillRect(x - 10, by, w + 20, 3);
        g.fillStyle = '#ffffff'; g.fillRect(x - 10, by - 14, w + 20, 2);
        for (let px = x - 9; px < x + w + 10; px += 3) g.fillRect(px, by - 13, 1.2, 13);
        g.fillStyle = 'rgba(0,0,0,0.15)'; g.fillRect(x - 10, by - 12, w + 20, 0.8);
        if (i % 2 === 0) { g.fillStyle = '#e06a3a'; g.fillRect(x + w + 2, by - 6, 5, 6); g.fillStyle = '#3fbf5a'; g.beginPath(); g.arc(x + w + 4.5, by - 8, 4, 0, TAU); g.fill(); }
      }
      if (i === 3 || i === 14) acUnit(g, rng, x + 6, y + h + 6);
    }
  }
}

function facadeConcrete(g, rng, W, H) {
  wallBase(g, W, H, rng, [236, 235, 231], 6, 7, 8);
  const states = windowStates(rng, 32).map((s) => (s === 'plant' ? 'plain' : s));
  const glass = [];
  for (let fy = 0; fy < 4; fy++) {
    const y0 = fy * 64, wy = y0 + 26, wh = 28;
    // formwork lines + tie holes on the band
    g.fillStyle = 'rgba(0,0,0,0.07)'; g.fillRect(0, y0 + 12, W, 1);
    for (let x = 8; x < W; x += 32) { g.fillStyle = 'rgba(0,0,0,0.18)'; g.beginPath(); g.arc(x, y0 + 6, 1, 0, TAU); g.arc(x, y0 + 18, 1, 0, TAU); g.fill(); }
    // band bottom shadow + recess
    g.fillStyle = 'rgba(40,40,50,0.35)'; g.fillRect(0, wy - 3, W, 3);
    for (let p = 0; p < 8; p++) {
      const x = p * 32 + 1, st = states[fy * 8 + p];
      drawGlass(g, rng, x, wy, 30, wh, st, false);
      glass.push([x, wy, 30, wh]);
    }
    // sill band
    g.fillStyle = '#f8f7f3'; g.fillRect(0, wy + wh, W, 4);
    g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, wy + wh + 4, W, 2);
    g.fillStyle = 'rgba(0,0,0,0.06)'; g.fillRect(0, wy + wh + 6, W, 3);
    // rain streaks below
    for (let s = 0; s < 6; s++) { const sx = R(rng, 0, W); g.fillStyle = 'rgba(120,110,95,0.08)'; g.fillRect(sx, wy + wh + 6, R(rng, 1, 3), R(rng, 6, 20)); }
  }
  g.save(); g.beginPath(); for (const r of glass) g.rect(...r); g.clip();
  diagBands(g, W, H, [{ a: 20, b: 60, color: 'rgba(230,248,255,0.28)' }, { a: 70, b: 78, color: 'rgba(230,248,255,0.3)' }, { a: 160, b: 200, color: 'rgba(230,248,255,0.16)' }]);
  g.restore();
  for (let fy = 0; fy < 4; fy++) {
    const wy = fy * 64 + 26;
    for (let p = 0; p <= 8; p++) {
      const x = p * 32;
      g.fillStyle = '#d9dde2'; g.fillRect(x - 1, wy, 2, 28);
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x + 1, wy, 0.8, 28);
      g.fillStyle = '#e4e7ea'; g.fillRect(x + 15.5, wy, 1, 28);
    }
  }
}

function facadePanel(g, rng, W, H) {
  wallBase(g, W, H, rng, [244, 239, 228], 4, 5, 4);
  const states = windowStates(rng, 16);
  for (let fy = 0; fy < 4; fy++) for (let bx = 0; bx < 4; bx++) {
    const cx = bx * 64, cy = fy * 64, i = fy * 4 + bx;
    // panel tone variation
    g.fillStyle = `rgba(${i % 2 ? '255,250,235' : '200,190,170'},${R(rng, 0.04, 0.12)})`; g.fillRect(cx, cy, 64, 64);
    // joints
    g.fillStyle = 'rgba(80,70,55,0.35)'; g.fillRect(cx, cy, 64, 1.5); g.fillRect(cx, cy, 1.5, 64); g.fillRect(cx, cy + 46, 64, 1);
    g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillRect(cx, cy + 1.5, 64, 1); g.fillRect(cx + 1.5, cy, 1, 64); g.fillRect(cx, cy + 47, 64, 1);
    const balcony = i === 2 || i === 9 || i === 15;
    const x = cx + 18, y = cy + 10, w = 28, h = 28;
    windowUnit(g, rng, x, y, w, h, states[i], { fw: 2, mull: 'vert', frame: '#f4f2ec', sill: !balcony });
    if (balcony) {
      const by = cy + 34, col = ['#ff8a5c', '#4fc3c8', '#ffd84d'][i % 3];
      g.fillStyle = 'rgba(40,30,20,0.3)'; g.fillRect(cx + 7, by - 2, 50, 3);
      g.fillStyle = col; g.fillRect(cx + 6, by, 52, 16);
      g.fillStyle = 'rgba(0,0,0,0.12)'; for (let k = cx + 9; k < cx + 58; k += 5) g.fillRect(k, by, 1.5, 16);
      g.fillStyle = '#ffffff'; g.fillRect(cx + 5, by - 1, 54, 2);
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(cx + 6, by + 16, 52, 2);
      if (i === 9) { // laundry line
        g.strokeStyle = '#ffffff'; g.lineWidth = 0.7; g.beginPath(); g.moveTo(cx + 8, by - 9); g.lineTo(cx + 56, by - 9); g.stroke();
        const cols = ['#ff4f7a', '#ffffff', '#4fa3ff', '#ffd23f', '#7be07b'];
        for (let k = 0; k < 6; k++) { g.fillStyle = cols[k % cols.length]; g.fillRect(cx + 10 + k * 7.5, by - 9, 5, R(rng, 5, 8)); }
      }
    }
    if (i === 5) { // satellite dish
      g.fillStyle = '#fafafa'; g.beginPath(); g.ellipse(cx + 54, cy + 22, 6, 7, -0.4, 0, TAU); g.fill();
      g.strokeStyle = '#9aa0a6'; g.lineWidth = 1; g.beginPath(); g.ellipse(cx + 54, cy + 22, 6, 7, -0.4, 0, TAU); g.stroke();
      g.beginPath(); g.moveTo(cx + 54, cy + 22); g.lineTo(cx + 50, cy + 18); g.stroke();
    }
    if (i === 7 || i === 12) acUnit(g, rng, cx + 24, cy + 50);
  }
}

function facadeWarehouse(g, rng, W, H) {
  const prof = [1.0, 1.03, 1.03, 1.0, 0.86, 0.74, 0.78, 0.86, 0.92, 0.93, 0.93, 0.92, 0.96, 1.05, 1.08, 1.04];
  const n = fbm(rng, 3, 4);
  pixels(g, W, H, (d, i, x, y) => {
    const v = 236 * prof[x % 16] + (n(x / W, y / H) - 0.5) * 12 + (rng() - 0.5) * 5;
    d[i] = v; d[i + 1] = v; d[i + 2] = v - 2; d[i + 3] = 255;
  });
  for (let fy = 0; fy < 4; fy++) {
    const y0 = fy * 64;
    // girt fastener row + sheet lap
    for (let x = 2; x < W; x += 16) { g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(x, y0 + 32, 1.5, 1.5); }
    if (fy % 2 === 0) { g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(0, y0, W, 1.5); g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(0, y0 + 1.5, W, 1); }
  }
  // streaks
  for (let s = 0; s < 14; s++) { const x = R(rng, 0, W), y = R(rng, 0, H), l = R(rng, 15, 60); const gr = g.createLinearGradient(0, y, 0, y + l); gr.addColorStop(0, 'rgba(150,120,90,0.14)'); gr.addColorStop(1, 'rgba(150,120,90,0)'); g.fillStyle = gr; g.fillRect(x, y, R(rng, 1, 3), l); }
  // high strip windows (top floor) + vents
  for (let bx = 0; bx < 4; bx++) {
    const cx = bx * 64;
    if (bx % 2 === 0) {
      const x = cx + 8, y = 18, w = 48, h = 12;
      g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(x - 3, y - 3, w + 6, h + 6);
      drawGlass(g, rng, x, y, w, h, bx === 2 ? 'lit' : 'plain');
      g.fillStyle = 'rgba(255,255,255,0.35)'; for (let k = x; k < x + w; k += 4) g.fillRect(k, y, 0.6, h); for (let k = y; k < y + h; k += 4) g.fillRect(x, k, w, 0.6);
      g.fillStyle = '#f2f2ee'; g.fillRect(x - 2, y - 2, w + 4, 2); g.fillRect(x - 2, y + h, w + 4, 2); g.fillRect(x - 2, y, 2, h); g.fillRect(x + w, y, 2, h); g.fillRect(x + w / 2 - 1, y, 2, h);
      for (let k = 0; k < 3; k++) { g.fillStyle = 'rgba(140,110,80,0.15)'; g.fillRect(x + R(rng, 0, w), y + h + 2, 2, R(rng, 8, 22)); }
    } else {
      const x = cx + 22, y = 64 + 14, w = 20, h = 14;
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(x - 1, y - 1, w + 2, h + 2);
      g.fillStyle = '#5a6068'; g.fillRect(x, y, w, h);
      for (let k = 0; k < 5; k++) { g.fillStyle = '#e8e8e4'; g.fillRect(x, y + k * 2.8, w, 1.6); g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(x, y + k * 2.8 + 1.6, w, 0.6); }
    }
  }
  // wall lamp + sign plate on floor 3
  g.fillStyle = '#ffd84d'; g.beginPath(); g.arc(160, 64 * 3 + 12, 4, Math.PI, 0); g.fill();
  g.fillStyle = '#4a4f57'; g.fillRect(155, 64 * 3 + 12, 10, 2);
  g.fillStyle = '#fafafa'; g.fillRect(22, 64 * 2 + 36, 22, 10); g.fillStyle = '#e53935'; g.font = 'bold 7px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('BAY 4', 33, 64 * 2 + 41.5);
}

function facadeSiding(g, rng, W, H) {
  const n = fbm(rng, 2, 4);
  pixels(g, W, H, (d, i, x, y) => {
    const t = y % 8;
    let v = t === 0 ? 252 : t === 7 ? 196 : t === 6 ? 222 : 240 - t * 1.2;
    v += (n(x / W, y / H) - 0.5) * 8 + (rng() - 0.5) * 4;
    d[i] = v + 1; d[i + 1] = v; d[i + 2] = v - 3; d[i + 3] = 255;
  });
  for (let r = 0; r < 32; r++) for (let k = 0; k < 2; k++) { const x = R(rng, 0, W); g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x, r * 8 + 1, 1, 6); }
  const states = windowStates(rng, 16);
  const SH = ['#2e7d32', '#1565c0', '#c62828', '#283593', '#00897b', '#6d4c41'];
  for (let fy = 0; fy < 4; fy++) for (let bx = 0; bx < 4; bx++) {
    const i = fy * 4 + bx, cx = bx * 64, cy = fy * 64;
    const x = cx + 21, y = cy + 15, w = 22, h = 30, sh = SH[(i * 7) % SH.length];
    g.fillStyle = 'rgba(0,0,0,0.15)'; g.fillRect(x - 5, y - 4, w + 11, h + 10);
    g.fillStyle = '#ffffff'; g.fillRect(x - 5, y - 6, w + 10, h + 11);
    g.fillStyle = '#ffffff'; g.fillRect(x - 7, y - 8, w + 14, 3);
    windowUnit(g, rng, x, y, w, h, states[i], { fw: 1.5, mull: 'grid', reveal: false, sill: true });
    for (const sx of [x - 13, x + w + 5]) {
      g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(sx + 1, y - 2, 8, h + 4);
      g.fillStyle = sh; g.fillRect(sx, y - 3, 8, h + 4);
      g.fillStyle = 'rgba(255,255,255,0.22)'; for (let yy = y - 1; yy < y + h; yy += 2.6) g.fillRect(sx + 1, yy, 6, 1);
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(sx + 1, y + h / 2 - 1, 6, 1.5);
    }
    if (i % 3 !== 1) { // flower box
      const fyb = y + h + 6;
      g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x - 3, fyb + 6, w + 7, 2);
      const fl = ['#ff3d6e', '#ffd93d', '#ff8fd0', '#ffffff', '#ff7a2f', '#b388ff'];
      g.fillStyle = '#4caf50'; for (let k = 0; k < 9; k++) { g.beginPath(); g.arc(x - 1 + k * 3, fyb - 1 + R(rng, -1, 1), 2.4, 0, TAU); g.fill(); }
      for (let k = 0; k < 8; k++) { g.fillStyle = pick(rng, fl); g.beginPath(); g.arc(x + R(rng, -1, w + 1), fyb - R(rng, 1, 4), 1.6, 0, TAU); g.fill(); }
      g.fillStyle = '#9c5b32'; g.fillRect(x - 3, fyb, w + 6, 6);
      g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(x - 3, fyb, w + 6, 1);
    }
  }
}

function garageDoor(g, rng, W, H) {
  wallBase(g, W, H, rng, [238, 237, 233], 3, 3);
  for (let p = 0; p < 4; p++) {
    const y0 = p * 32;
    g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(0, y0 + 30, W, 2);
    g.fillStyle = 'rgba(255,255,255,0.8)'; g.fillRect(0, y0, W, 1.5);
    g.fillStyle = 'rgba(0,0,0,0.06)'; g.fillRect(0, y0 + 24, W, 6);
    for (let k = 0; k < 4; k++) {
      const x = 6 + k * 30, y = y0 + 6, w = 26, h = 19;
      if (p === 0) {
        g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(x - 1, y - 1, w + 2, h + 2);
        drawGlass(g, rng, x, y, w, h, k === 1 ? 'dark' : 'plain');
        g.fillStyle = '#ffffff'; g.fillRect(x - 1, y + h, w + 2, 1);
      } else {
        g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillRect(x, y, w, 1.5); g.fillRect(x, y, 1.5, h);
        g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x, y + h - 1.5, w, 1.5); g.fillRect(x + w - 1.5, y, 1.5, h);
        g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x + 3, y + 3, w - 6, h - 6);
      }
    }
  }
  g.fillStyle = '#7a7f87'; rrect(g, 56, 116, 16, 5, 2); g.fill(); g.fillStyle = '#c9ced4'; g.fillRect(58, 117, 12, 1.5);
  grain(g, W, H, rng, 3);
}

// ---------------------------------------------------------------- storefront atlas
const SHOPS = [
  { goods: 'tv', awn: ['#e8262b', '#ffffff'], frame: '#1e5bd8', wall: '#ffcf3a', kick: '#1e5bd8' },
  { goods: 'donut', awn: ['#ff5fa8', '#fff3f9'], frame: '#ff5fa8', wall: '#8fe3ff', kick: '#7a3b1e' },
  { goods: 'records', awn: ['#7a2cff', '#20d6c7'], frame: '#2b2b2b', wall: '#ff8a3a', kick: '#7a2cff' },
  { goods: 'clothes', awn: ['#14b37d', '#ffffff'], frame: '#14b37d', wall: '#fff0d6', kick: '#e91e63' },
  { goods: 'pizza', awn: ['#e8262b', '#ffffff', '#2aa84a', '#ffffff'], frame: '#b51d1d', wall: '#fff3c4', kick: '#2aa84a' },
  { goods: 'arcade', awn: ['#1d1d6b', '#ff2fd0'], frame: '#ff2fd0', wall: '#3b3bb0', kick: '#00e5ff' },
  { goods: 'surf', awn: ['#ffb000', '#00b3e6'], frame: '#00a0d0', wall: '#ffe8a8', kick: '#ff6f3c' },
  { goods: 'flowers', awn: ['#ff7aa0', '#ffffff'], frame: '#3cae5c', wall: '#e2ffd8', kick: '#3cae5c' },
];
function tvSet(g, x, y, w, h, rng) {
  g.fillStyle = pick(rng, ['#3a3a3a', '#8b5a2b', '#555c66']); rrect(g, x, y, w, h, 2); g.fill();
  const sx = x + 2, sy = y + 2, sw = w * 0.72, sh = h - 4;
  const k = RI(rng, 0, 2);
  if (k === 0) { const bars = ['#ffffff', '#ffeb3b', '#00e5ff', '#00e676', '#ff4081', '#ff1744', '#2979ff']; bars.forEach((c, i) => { g.fillStyle = c; g.fillRect(sx + (i * sw) / 7, sy, sw / 7 + 0.5, sh); }); }
  else { const gr = g.createRadialGradient(sx + sw / 2, sy + sh / 2, 1, sx + sw / 2, sy + sh / 2, sw * 0.7); gr.addColorStop(0, k === 1 ? '#b3f5ff' : '#c8ffb0'); gr.addColorStop(1, k === 1 ? '#1e88e5' : '#2e7d32'); g.fillStyle = gr; rrect(g, sx, sy, sw, sh, 3); g.fill(); if (k === 1) { g.fillStyle = '#ffeb3b'; g.beginPath(); g.arc(sx + sw / 2, sy + sh / 2, sh * 0.25, 0, TAU); g.fill(); } }
  g.fillStyle = '#ddd'; for (let i = 0; i < 2; i++) { g.beginPath(); g.arc(x + w - 4, y + 5 + i * 5, 1.3, 0, TAU); g.fill(); }
}
function drawGoods(g, rng, kind, x, y, w, h) {
  if (kind === 'tv') {
    g.fillStyle = '#c98b4a'; g.fillRect(x, y + h * 0.52, w, 3); g.fillRect(x, y + h - 4, w, 4);
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) tvSet(g, x + 3 + c * 24, y + 10 + r * 30, 21, 19, rng);
    g.strokeStyle = '#333'; g.lineWidth = 1; g.beginPath(); g.moveTo(x + 14, y + 10); g.lineTo(x + 9, y + 2); g.moveTo(x + 14, y + 10); g.lineTo(x + 19, y + 2); g.stroke();
  } else if (kind === 'donut') {
    for (let r = 0; r < 3; r++) {
      const sy = y + 18 + r * 20;
      g.fillStyle = '#ffffff'; g.fillRect(x, sy + 6, w, 2.5);
      for (let c = 0; c < 6; c++) {
        const cx = x + 7 + c * 12.5, cy = sy;
        g.fillStyle = '#d9954a'; g.beginPath(); g.arc(cx, cy, 5.5, 0, TAU); g.fill();
        g.fillStyle = pick(rng, ['#ff6fb5', '#6b3a1e', '#ffffff', '#7ec8ff', '#ffe066']); g.beginPath(); g.arc(cx, cy - 0.6, 4.6, 0, TAU); g.fill();
        g.fillStyle = '#ffc56b'; g.beginPath(); g.arc(cx, cy, 1.6, 0, TAU); g.fill();
        for (let s = 0; s < 4; s++) { g.fillStyle = pick(rng, ['#ff1744', '#00e5ff', '#ffff00', '#76ff03', '#ffffff']); g.fillRect(cx + R(rng, -3.5, 3), cy + R(rng, -3.5, 2), 1.4, 0.8); }
      }
    }
  } else if (kind === 'records') {
    const covers = ['#ff1744', '#00e5ff', '#ffea00', '#d500f9', '#00e676', '#ff9100', '#2979ff', '#ffffff'];
    for (let c = 0; c < 4; c++) for (let r = 0; r < 2; r++) {
      const cx = x + 4 + c * 18, cy = y + 6 + r * 19;
      g.fillStyle = pick(rng, covers); g.fillRect(cx, cy, 15, 15);
      g.fillStyle = pick(rng, covers); const k = RI(rng, 0, 2);
      if (k === 0) { g.beginPath(); g.arc(cx + 7.5, cy + 7.5, 5, 0, TAU); g.fill(); } else if (k === 1) { g.fillRect(cx, cy + 5, 15, 3); g.fillRect(cx, cy + 10, 15, 2); } else { starPath(g, cx + 7.5, cy + 7.5, 6, 2.5); g.fill(); }
    }
    g.fillStyle = '#5d3a1a'; g.fillRect(x, y + h - 22, w, 22);
    for (let k = 0; k < 14; k++) { g.fillStyle = pick(rng, covers); g.fillRect(x + 2 + k * 5.2, y + h - 30 + R(rng, 0, 3), 4.5, 12); }
    g.fillStyle = '#111'; g.beginPath(); g.arc(x + w - 14, y + h - 34, 11, 0, TAU); g.fill();
    g.fillStyle = '#ff1744'; g.beginPath(); g.arc(x + w - 14, y + h - 34, 3.5, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 0.6; g.beginPath(); g.arc(x + w - 14, y + h - 34, 7.5, 0, TAU); g.stroke();
  } else if (kind === 'clothes') {
    g.fillStyle = '#9e9e9e'; g.fillRect(x + 22, y + 12, w - 24, 1.5);
    const cols = ['#ff4081', '#40c4ff', '#ffeb3b', '#7c4dff', '#69f0ae', '#ff6e40', '#ffffff'];
    for (let k = 0; k < 6; k++) {
      const cx = x + 28 + k * 8.5, c = pick(rng, cols);
      g.strokeStyle = '#777'; g.lineWidth = 0.8; g.beginPath(); g.moveTo(cx, y + 13); g.lineTo(cx, y + 16); g.stroke();
      g.fillStyle = c; g.beginPath(); g.moveTo(cx - 6, y + 17); g.lineTo(cx + 6, y + 17); g.lineTo(cx + 5, y + 21); g.lineTo(cx + 4, y + 40); g.lineTo(cx - 4, y + 40); g.lineTo(cx - 5, y + 21); g.closePath(); g.fill();
      g.fillStyle = 'rgba(0,0,0,0.15)'; g.fillRect(cx + 2, y + 18, 2, 22);
    }
    // mannequin
    const mx = x + 12;
    g.fillStyle = '#f5d5b5'; g.beginPath(); g.arc(mx, y + 14, 4, 0, TAU); g.fill();
    g.fillStyle = '#e91e63'; g.beginPath(); g.moveTo(mx - 7, y + 19); g.lineTo(mx + 7, y + 19); g.lineTo(mx + 9, y + 44); g.lineTo(mx - 9, y + 44); g.closePath(); g.fill();
    g.fillStyle = '#ffeb3b'; g.fillRect(mx - 7, y + 26, 14, 2);
    g.fillStyle = '#555'; g.fillRect(mx - 1, y + 44, 2, h - 48); g.fillRect(mx - 6, y + h - 4, 12, 2);
    g.fillStyle = '#ffffff'; g.fillRect(x + 28, y + h - 14, 44, 10); g.fillStyle = '#e91e63'; g.font = 'bold 8px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('50% OFF', x + 50, y + h - 8.5);
  } else if (kind === 'pizza') {
    g.fillStyle = '#1b5e20'; g.fillRect(x + 6, y + 4, w - 12, 22);
    g.fillStyle = '#ffffff'; for (let k = 0; k < 4; k++) g.fillRect(x + 10, y + 8 + k * 4.5, R(rng, 20, 50), 1.5);
    g.fillStyle = '#ffeb3b'; g.fillRect(x + w - 22, y + 8, 10, 1.5);
    const cx = x + w * 0.5, cy = y + h - 22;
    g.fillStyle = '#c47a2c'; g.beginPath(); g.arc(cx, cy, 17, 0, TAU); g.fill();
    g.fillStyle = '#ffcf40'; g.beginPath(); g.arc(cx, cy, 14.5, 0, TAU); g.fill();
    g.fillStyle = '#ff9a2e'; for (let k = 0; k < 6; k++) { g.beginPath(); g.arc(cx + R(rng, -10, 10), cy + R(rng, -10, 10), 3, 0, TAU); g.fill(); }
    g.fillStyle = '#d32f2f'; for (let k = 0; k < 9; k++) { const a = R(rng, 0, TAU), rr = R(rng, 3, 11); g.beginPath(); g.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 2.2, 0, TAU); g.fill(); }
    g.strokeStyle = 'rgba(120,60,10,0.6)'; g.lineWidth = 0.8; for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 4; g.beginPath(); g.moveTo(cx - Math.cos(a) * 15, cy - Math.sin(a) * 15); g.lineTo(cx + Math.cos(a) * 15, cy + Math.sin(a) * 15); g.stroke(); }
    for (let r = 0; r < 2; r++) for (let c = 0; c < 10; c++) { g.fillStyle = (r + c) % 2 ? '#e53935' : '#ffffff'; g.fillRect(x + c * (w / 10), y + h - 5 + r * 2.5, w / 10 + 0.5, 2.5); }
  } else if (kind === 'arcade') {
    g.fillStyle = 'rgba(40,0,80,0.55)'; g.fillRect(x, y, w, h);
    g.fillStyle = '#ff2fd0'; g.fillRect(x, y + 4, w, 1.5); g.fillStyle = '#00e5ff'; g.fillRect(x, y + 8, w, 1.5);
    const body = ['#e53935', '#1e88e5', '#fdd835', '#8e24aa'];
    for (let k = 0; k < 3; k++) {
      const cx = x + 4 + k * 24, cy = y + 14, cw = 20, ch = h - 14;
      g.fillStyle = body[(k + 1) % 4]; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + cw, cy); g.lineTo(cx + cw, cy + ch); g.lineTo(cx, cy + ch); g.lineTo(cx, cy + ch * 0.55); g.lineTo(cx + 3, cy + ch * 0.45); g.lineTo(cx, cy + ch * 0.4); g.closePath(); g.fill();
      g.fillStyle = '#fffde7'; g.fillRect(cx + 2, cy + 2, cw - 4, 6);
      g.fillStyle = pick(rng, ['#ff1744', '#2979ff', '#00c853']); g.fillRect(cx + 4, cy + 4, cw - 8, 2);
      const gr = g.createLinearGradient(cx, cy + 10, cx, cy + 26); gr.addColorStop(0, '#76ff03'); gr.addColorStop(1, '#00b0ff'); g.fillStyle = gr; g.fillRect(cx + 3, cy + 10, cw - 6, 15);
      g.fillStyle = '#ffff00'; g.fillRect(cx + 6 + R(rng, 0, 6), cy + 15, 2, 2); g.fillStyle = '#ff4081'; g.fillRect(cx + 9, cy + 19 + R(rng, 0, 3), 3, 2);
      g.fillStyle = '#222'; g.fillRect(cx + 2, cy + 28, cw - 4, 4); g.fillStyle = '#ff1744'; g.beginPath(); g.arc(cx + 6, cy + 28, 1.6, 0, TAU); g.fill(); g.fillStyle = '#ffeb3b'; g.beginPath(); g.arc(cx + 12, cy + 29, 1.2, 0, TAU); g.fill();
    }
  } else if (kind === 'surf') {
    const cols = [['#ff4081', '#ffffff'], ['#00e5ff', '#ffeb3b'], ['#ffeb3b', '#ff5722'], ['#76ff03', '#2979ff'], ['#ffffff', '#e91e63']];
    for (let k = 0; k < 5; k++) {
      const cx = x + 10 + k * 14.5, cy = y + h * 0.52, rw = 6, rh = h * 0.46;
      g.save(); g.translate(cx, cy); g.rotate(R(rng, -0.12, 0.12));
      g.fillStyle = cols[k][0]; g.beginPath(); g.ellipse(0, 0, rw, rh, 0, 0, TAU); g.fill();
      g.save(); g.beginPath(); g.ellipse(0, 0, rw, rh, 0, 0, TAU); g.clip(); g.fillStyle = cols[k][1]; g.fillRect(-rw, -rh * 0.15, rw * 2, 4); g.fillRect(-0.8, -rh, 1.6, rh * 2); g.restore();
      g.restore();
    }
    g.fillStyle = '#ffb300'; g.beginPath(); g.arc(x + w - 10, y + 10, 6, 0, TAU); g.fill();
  } else if (kind === 'flowers') {
    for (let t = 0; t < 2; t++) {
      const sy = y + 30 + t * 28;
      g.fillStyle = '#8d6e63'; g.fillRect(x, sy + 8, w, 3);
      for (let k = 0; k < 5; k++) {
        const bx = x + 4 + k * 15;
        g.fillStyle = '#2e7d32'; for (let s = 0; s < 4; s++) g.fillRect(bx + 2 + s * 2.5, sy - 8, 1, 10);
        const fc = pick(rng, ['#ff1744', '#ffea00', '#ff80ab', '#ffffff', '#d500f9', '#ff9100']);
        for (let f = 0; f < 6; f++) { g.fillStyle = f % 3 === 0 ? shade(fc, -0.2) : fc; g.beginPath(); g.arc(bx + 6 + R(rng, -4.5, 4.5), sy - 9 + R(rng, -5, 3), 2.6, 0, TAU); g.fill(); }
        g.fillStyle = pick(rng, ['#90a4ae', '#4fc3f7', '#cfd8dc']); g.fillRect(bx, sy, 12, 8);
        g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(bx + 1, sy, 2, 8);
      }
    }
  }
}
function drawShop(g, rng, s) {
  g.fillStyle = s.wall; g.fillRect(0, 0, 128, 128);
  const vg = g.createLinearGradient(0, 0, 0, 128); vg.addColorStop(0, 'rgba(255,255,255,0.12)'); vg.addColorStop(1, 'rgba(0,0,0,0.1)'); g.fillStyle = vg; g.fillRect(0, 0, 128, 128);
  // fascia band
  g.fillStyle = shade(s.wall, -0.18); g.fillRect(0, 0, 128, 4); g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(0, 4, 128, 1);
  // pilasters
  for (const px of [0, 123]) { g.fillStyle = shade(s.wall, -0.1); g.fillRect(px, 0, 5, 128); g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(px, 0, 1, 128); g.fillStyle = 'rgba(0,0,0,0.15)'; g.fillRect(px + 4, 0, 1, 128); }
  const wx = 9, wy = 40, ww = 78, wh = 68;
  // display interior
  g.save(); g.beginPath(); g.rect(wx, wy, ww, wh); g.clip();
  const ig = g.createLinearGradient(0, wy, 0, wy + wh); ig.addColorStop(0, '#fff6d0'); ig.addColorStop(0.6, '#ffe08a'); ig.addColorStop(1, '#f2b25c'); g.fillStyle = ig; g.fillRect(wx, wy, ww, wh);
  g.fillStyle = 'rgba(255,255,255,0.5)'; for (let k = 0; k < 3; k++) { g.beginPath(); g.ellipse(wx + 14 + k * 26, wy + 1, 7, 2.5, 0, 0, TAU); g.fill(); }
  drawGoods(g, rng, s.goods, wx, wy, ww, wh);
  g.fillStyle = 'rgba(255,255,255,0.32)'; g.beginPath(); g.moveTo(wx + 10, wy); g.lineTo(wx + 34, wy); g.lineTo(wx - 10, wy + wh); g.lineTo(wx - 34, wy + wh); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(wx + 44, wy); g.lineTo(wx + 52, wy); g.lineTo(wx + 8, wy + wh); g.lineTo(wx, wy + wh); g.fill();
  g.restore();
  // window frame
  g.strokeStyle = s.frame; g.lineWidth = 3; g.strokeRect(wx - 1.5, wy - 1.5, ww + 3, wh + 3);
  g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(wx - 3, wy - 3, ww + 6, 1);
  // kick plate
  g.fillStyle = s.kick; g.fillRect(wx - 3, wy + wh + 2, ww + 6, 122 - (wy + wh + 2));
  g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(wx - 3, wy + wh + 2, ww + 6, 1.5);
  g.fillStyle = 'rgba(0,0,0,0.2)'; for (let k = wx + 6; k < wx + ww; k += 12) g.fillRect(k, wy + wh + 5, 1, 9);
  // door
  const dx = 93, dy = 38, dw = 26, dh = 86;
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(dx - 2, dy - 2, dw + 4, dh + 2);
  g.fillStyle = s.frame; g.fillRect(dx, dy, dw, dh);
  const dg = g.createLinearGradient(0, dy + 4, 0, dy + dh - 14); dg.addColorStop(0, '#fff3c4'); dg.addColorStop(1, '#f0b060'); g.fillStyle = dg; g.fillRect(dx + 4, dy + 4, dw - 8, dh - 22);
  g.fillStyle = 'rgba(255,255,255,0.35)'; g.beginPath(); g.moveTo(dx + 8, dy + 4); g.lineTo(dx + 14, dy + 4); g.lineTo(dx + 4, dy + 30); g.lineTo(dx + 4, dy + 16); g.fill();
  g.fillStyle = '#e53935'; rrect(g, dx + 4, dy + 25, 18, 9, 2); g.fill(); g.fillStyle = '#ffffff'; g.font = 'bold 7px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('OPEN', dx + 13, dy + 29.8);
  g.fillStyle = '#e0e0e0'; g.fillRect(dx + dw - 8, dy + dh * 0.55, 3, 10); g.fillStyle = '#ffffff'; g.fillRect(dx + dw - 8, dy + dh * 0.55, 1, 10);
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(dx + 4, dy + dh - 16, dw - 8, 1);
  // awning
  const ay = 10, ah = 26;
  const stripes = s.awn; const sw = 10;
  // shadow cast by the awning onto window / door
  const sg = g.createLinearGradient(0, ay + ah, 0, ay + ah + 18); sg.addColorStop(0, 'rgba(40,20,0,0.4)'); sg.addColorStop(1, 'rgba(40,20,0,0)'); g.fillStyle = sg; g.fillRect(3, ay + ah, 122, 18);
  g.save(); g.beginPath(); g.rect(3, ay, 122, ah + 8); g.clip();
  for (let k = 0; k < 13; k++) {
    const sx = 3 + k * sw;
    g.fillStyle = stripes[k % stripes.length]; g.fillRect(sx, ay, sw, ah);
    g.beginPath(); g.arc(sx + sw / 2, ay + ah, sw / 2, 0, Math.PI); g.fill(); // scalloped valance
    g.fillStyle = 'rgba(0,0,0,0.2)'; g.beginPath(); g.arc(sx + sw / 2, ay + ah, sw / 2, 0, Math.PI); g.fill();
  }
  const shadeG = g.createLinearGradient(0, ay, 0, ay + ah); shadeG.addColorStop(0, 'rgba(255,255,255,0.35)'); shadeG.addColorStop(0.45, 'rgba(255,255,255,0)'); shadeG.addColorStop(1, 'rgba(0,0,0,0.12)');
  g.fillStyle = shadeG; g.fillRect(3, ay, 122, ah);
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(3, ay + ah - 1, 122, 1);
  g.restore();
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(3, ay - 2, 122, 2);
  // sidewalk lip
  g.fillStyle = '#d6d2c8'; g.fillRect(0, 124, 128, 4); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, 124, 128, 1);
}
function drawStorefronts(g, rng) {
  SHOPS.forEach((s, i) => {
    const cx = (i % 4) * 128, cy = Math.floor(i / 4) * 128;
    g.save(); g.translate(cx, cy); g.beginPath(); g.rect(0, 0, 128, 128); g.clip(); drawShop(g, rng, s); g.restore();
  });
}

// ---------------------------------------------------------------- signs atlas
export const SIGN_NAMES = [
  'VIDEO VORTEX', 'DISCO DONUTS', 'CASSETTE CASTLE', 'TOTALLY TACOS', 'ARCADE INFERNO', 'PAGER PALACE', 'NEON NOODLE', 'GNARLY GARAGE',
  'PERM PARADISE', 'LASER LANES', 'HOT WAX SURF', 'CHROME DINER', 'BIG HAIR SALON', 'MULLET MART', 'RAD RENTALS', 'BURGER BLAST',
];
const SIGN_STYLES = [
  { kind: 'neon', bg: ['#22054a', '#4a0b8c'], neon: '#ff3df2', icon: 'tv', font: 'Impact', tag: 'BE KIND REWIND' },
  { kind: 'neon', bg: ['#3a0631', '#7a0d5e'], neon: '#ffd23f', icon: 'donut', font: 'Arial Black', tag: '24 HRS' },
  { kind: 'painted', bg: ['#1565c0', '#0d47a1'], fill: '#ffeb3b', icon: 'cassette', font: 'Impact', tag: 'MIXTAPES  ·  WALKMANS' },
  { kind: 'painted', bg: ['#ff6d00', '#e64a19'], fill: '#fffde7', icon: 'taco', font: 'Arial Black', tag: '¡MUY RADICAL!' },
  { kind: 'marquee', bg: ['#b71c1c', '#7f0000'], fill: '#ffea00', icon: 'bolt', font: 'Impact' },
  { kind: 'neon', bg: ['#002b36', '#00505e'], neon: '#3dffd0', icon: 'pager', font: 'Arial Black', tag: 'BEEP BEEP!' },
  { kind: 'neon', bg: ['#1a0033', '#3d0066'], neon: '#ff5ec4', icon: 'bowl', font: 'Trebuchet MS', tag: 'SLURP RESPONSIBLY' },
  { kind: 'painted', bg: ['#263238', '#37474f'], fill: '#ff9100', icon: 'wrench', font: 'Impact', tag: 'WE FIX WHAT YOU WRECK' },
  { kind: 'neon', bg: ['#4a0040', '#880e4f'], neon: '#ff9cf0', icon: 'heart', font: 'Comic Sans MS', tag: 'VOLUME IS LIFE' },
  { kind: 'marquee', bg: ['#0d1b6e', '#1a237e'], fill: '#00e5ff', icon: 'pin', font: 'Impact' },
  { kind: 'painted', bg: ['#00acc1', '#00838f'], fill: '#fff176', icon: 'wave', font: 'Arial Black', tag: 'BOARDS · WAX · TANS' },
  { kind: 'neon', bg: ['#0a2a4a', '#123e6b'], neon: '#7fdbff', icon: 'star', font: 'Georgia', tag: 'OPEN ALL NITE' },
  { kind: 'painted', bg: ['#ff4f9a', '#d81b60'], fill: '#ffffff', icon: 'scissors', font: 'Comic Sans MS', tag: 'THE HIGHER THE BETTER' },
  { kind: 'painted', bg: ['#2e7d32', '#1b5e20'], fill: '#ffeb3b', icon: 'star', font: 'Impact', tag: 'BUSINESS UP FRONT' },
  { kind: 'neon', bg: ['#1b1b4b', '#2c2c7a'], neon: '#b4ff3d', icon: 'bolt', font: 'Impact', tag: 'VHS · SKATES · JETSKIS' },
  { kind: 'marquee', bg: ['#e53935', '#c62828'], fill: '#ffffff', icon: 'burger', font: 'Arial Black' },
];
function drawIcon(g, kind, cx, cy, s, col, col2 = '#ffffff') {
  g.save(); g.translate(cx, cy); g.fillStyle = col; g.strokeStyle = col; g.lineWidth = s * 0.12; g.lineCap = 'round'; g.lineJoin = 'round';
  const r = s / 2;
  switch (kind) {
    case 'star': starPath(g, 0, 0, r, r * 0.45); g.fill(); break;
    case 'bolt': boltPath(g, -r * 0.8, -r, s); g.fill(); break;
    case 'donut': g.beginPath(); g.arc(0, 0, r, 0, TAU); g.arc(0, 0, r * 0.38, 0, TAU, true); g.fill('evenodd'); g.fillStyle = col2; for (let i = 0; i < 6; i++) { const a = i * 1.1; g.fillRect(Math.cos(a) * r * 0.68 - 1, Math.sin(a) * r * 0.68 - 1, 2.5, 1.5); } break;
    case 'cassette': rrect(g, -r, -r * 0.65, s, r * 1.3, 3); g.fill(); g.fillStyle = col2; g.beginPath(); g.arc(-r * 0.4, -r * 0.1, r * 0.2, 0, TAU); g.arc(r * 0.4, -r * 0.1, r * 0.2, 0, TAU); g.fill(); g.fillRect(-r * 0.5, r * 0.3, r, r * 0.18); break;
    case 'taco': g.beginPath(); g.arc(0, r * 0.3, r, Math.PI, 0); g.closePath(); g.fill(); g.fillStyle = '#76ff03'; for (let i = -2; i <= 2; i++) { g.beginPath(); g.arc(i * r * 0.32, -r * 0.55 + Math.abs(i) * 2, r * 0.2, 0, TAU); g.fill(); } g.fillStyle = '#ff1744'; g.beginPath(); g.arc(-r * 0.2, -r * 0.6, r * 0.14, 0, TAU); g.arc(r * 0.35, -r * 0.5, r * 0.14, 0, TAU); g.fill(); break;
    case 'pager': rrect(g, -r * 0.7, -r, r * 1.4, s, 3); g.fill(); g.fillStyle = col2; g.fillRect(-r * 0.5, -r * 0.75, r, r * 0.6); g.fillStyle = col; g.font = `bold ${r * 0.45}px Arial`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('143', 0, -r * 0.45); g.fillStyle = col2; g.beginPath(); g.arc(0, r * 0.45, r * 0.22, 0, TAU); g.fill(); break;
    case 'bowl': g.beginPath(); g.arc(0, 0, r, 0, Math.PI); g.closePath(); g.fill(); g.lineWidth = s * 0.07; g.beginPath(); g.moveTo(-r * 0.2, 0); g.lineTo(r * 0.6, -r * 1.1); g.moveTo(r * 0.05, 0); g.lineTo(r * 0.9, -r * 0.95); g.stroke(); g.beginPath(); for (let i = -2; i <= 2; i++) { g.moveTo(i * r * 0.25, -r * 0.1); g.quadraticCurveTo(i * r * 0.25 + 3, -r * 0.4, i * r * 0.25, -r * 0.6); } g.stroke(); break;
    case 'wrench': g.rotate(-0.7); g.fillRect(-r * 0.15, -r * 0.5, r * 0.3, r * 1.5); g.beginPath(); g.arc(0, -r * 0.6, r * 0.42, 0, TAU); g.fill(); g.fillStyle = 'rgba(0,0,0,0.85)'; g.fillRect(-r * 0.14, -r * 1.1, r * 0.28, r * 0.5); break;
    case 'heart': g.beginPath(); g.moveTo(0, r * 0.9); g.bezierCurveTo(-r * 1.5, -r * 0.1, -r * 0.6, -r * 1.2, 0, -r * 0.4); g.bezierCurveTo(r * 0.6, -r * 1.2, r * 1.5, -r * 0.1, 0, r * 0.9); g.fill(); break;
    case 'pin': g.beginPath(); g.ellipse(0, -r * 0.6, r * 0.28, r * 0.38, 0, 0, TAU); g.fill(); g.beginPath(); g.ellipse(0, r * 0.3, r * 0.42, r * 0.62, 0, 0, TAU); g.fill(); g.fillStyle = '#ff1744'; g.fillRect(-r * 0.25, -r * 0.3, r * 0.5, r * 0.1); break;
    case 'wave': g.beginPath(); g.moveTo(-r, r * 0.6); g.bezierCurveTo(-r, -r * 0.6, r * 0.2, -r * 1.1, r, -r * 0.3); g.bezierCurveTo(r * 0.3, -r * 0.5, 0, 0, r * 0.3, r * 0.6); g.closePath(); g.fill(); break;
    case 'scissors': g.lineWidth = s * 0.1; g.beginPath(); g.arc(-r * 0.4, r * 0.55, r * 0.28, 0, TAU); g.moveTo(r * 0.68, r * 0.55); g.arc(r * 0.4, r * 0.55, r * 0.28, 0, TAU); g.stroke(); g.beginPath(); g.moveTo(-r * 0.25, r * 0.3); g.lineTo(r * 0.5, -r); g.moveTo(r * 0.25, r * 0.3); g.lineTo(-r * 0.5, -r); g.stroke(); break;
    case 'burger': g.beginPath(); g.arc(0, -r * 0.1, r, Math.PI, 0); g.fill(); g.fillStyle = '#76ff03'; g.fillRect(-r, -r * 0.05, s, r * 0.2); g.fillStyle = '#6d3a1a'; g.fillRect(-r, r * 0.15, s, r * 0.3); g.fillStyle = col; rrect(g, -r, r * 0.45, s, r * 0.4, 3); g.fill(); g.fillStyle = col2; for (let i = 0; i < 4; i++) g.fillRect(-r * 0.6 + i * r * 0.35, -r * 0.6, 2, 1.2); break;
    case 'tv': rrect(g, -r, -r * 0.6, s, r * 1.4, 3); g.fill(); g.fillStyle = col2; rrect(g, -r * 0.8, -r * 0.42, r * 1.25, r, 3); g.fill(); g.beginPath(); g.moveTo(-r * 0.4, -r * 0.6); g.lineTo(-r * 0.8, -r * 1.1); g.moveTo(r * 0.2, -r * 0.6); g.lineTo(r * 0.6, -r * 1.1); g.stroke(); break;
    default: g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill();
  }
  g.restore();
}
function drawSign(g, rng, w, h, text, st) {
  const bg = g.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, st.bg[0]); bg.addColorStop(1, st.bg[1]);
  g.fillStyle = '#0b0b12'; g.fillRect(0, 0, w, h);
  rrect(g, 3, 3, w - 6, h - 6, 6); g.fillStyle = bg; g.fill();
  // subtle diagonal pattern
  g.save(); rrect(g, 3, 3, w - 6, h - 6, 6); g.clip(); g.fillStyle = 'rgba(255,255,255,0.05)'; for (let x = -h; x < w; x += 10) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + 4, h); g.lineTo(x + 4 + h, 0); g.lineTo(x + h, 0); g.fill(); } g.restore();
  const col = st.kind === 'neon' ? st.neon : st.fill;
  const iconS = 30, tagH = st.tag ? 11 : 0;
  // border
  if (st.kind === 'neon') {
    g.save(); g.shadowColor = col; g.shadowBlur = 8; g.strokeStyle = col; g.lineWidth = 2.5; rrect(g, 8, 8, w - 16, h - 16, 8); g.stroke(); g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 0.8; rrect(g, 8, 8, w - 16, h - 16, 8); g.stroke();
  } else if (st.kind === 'marquee') {
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 6; rrect(g, 7, 7, w - 14, h - 14, 4); g.stroke();
    let k = 0;
    const bulb = (x, y) => { g.save(); g.shadowColor = '#ffd54f'; g.shadowBlur = 5; g.fillStyle = k++ % 2 ? '#fff59d' : '#ffffff'; g.beginPath(); g.arc(x, y, 2.1, 0, TAU); g.fill(); g.restore(); };
    for (let x = 10; x <= w - 10; x += 9.2) { bulb(x, 7); bulb(x, h - 7); }
    for (let y = 16; y <= h - 14; y += 9) { bulb(7, y); bulb(w - 7, y); }
  } else {
    g.strokeStyle = '#ffffff'; g.lineWidth = 2.5; rrect(g, 7, 7, w - 14, h - 14, 6); g.stroke();
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1; rrect(g, 10, 10, w - 20, h - 20, 4); g.stroke();
  }
  // icons
  const iy = h / 2;
  for (const ix of [30, w - 30]) {
    g.save();
    if (st.kind === 'neon') { g.shadowColor = col; g.shadowBlur = 10; }
    else { g.shadowColor = 'rgba(0,0,0,0.6)'; g.shadowOffsetX = 2; g.shadowOffsetY = 2; }
    drawIcon(g, st.icon, ix, iy, iconS, col, st.kind === 'neon' ? '#ffffff' : st.bg[1]);
    g.restore();
  }
  // main text
  const maxW = w - 2 * 52, ty = h / 2 - tagH / 2 + 1;
  const isItalic = st.font === 'Georgia' || st.font === 'Trebuchet MS';
  const weight = isItalic ? 'italic bold' : 'bold';
  const size = fitFont(g, text, maxW, st.tag ? 30 : 36, st.font, weight);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  if (st.kind === 'neon') {
    g.save(); g.shadowColor = col; g.shadowBlur = 12; g.fillStyle = col; g.fillText(text, w / 2, ty); g.restore();
    g.lineJoin = 'round'; g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,0.55)'; g.strokeText(text, w / 2, ty);
    g.lineWidth = 2; g.strokeStyle = col; g.strokeText(text, w / 2, ty);
    const tg = g.createLinearGradient(0, ty - size / 2, 0, ty + size / 2); tg.addColorStop(0, shade(col, 0.6)); tg.addColorStop(1, shade(col, 0.2)); g.fillStyle = tg; g.fillText(text, w / 2, ty);
  } else {
    g.save(); g.shadowColor = 'rgba(0,0,0,0.0)'; outlinedText(g, text, w / 2, ty, { fill: col, stroke: '#111', lw: 4, shadow: 'rgba(0,0,0,0.55)', sx: 2.5, sy: 2.5 }); g.restore();
    g.fillStyle = 'rgba(255,255,255,0.45)'; g.save(); g.beginPath(); g.rect(0, ty - size * 0.5, w, size * 0.3); g.clip(); g.fillText(text, w / 2, ty); g.restore();
  }
  if (st.tag) {
    g.font = `bold 9px Arial`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = st.kind === 'neon' ? '#ffffff' : 'rgba(255,255,255,0.95)';
    if (st.kind === 'neon') { g.save(); g.shadowColor = col; g.shadowBlur = 6; g.fillText(st.tag, w / 2, h - 16.5); g.restore(); }
    else g.fillText(st.tag, w / 2, h - 16.5);
  }
}
function drawSigns(g, rng) {
  SIGN_NAMES.forEach((name, i) => {
    const x = (i % 2) * 256, y = Math.floor(i / 2) * 64;
    g.save(); g.translate(x, y); g.beginPath(); g.rect(0, 0, 256, 64); g.clip(); drawSign(g, rng, 256, 64, name, SIGN_STYLES[i]); g.restore();
  });
}

// ---------------------------------------------------------------- billboards atlas
export const BILLBOARD_NAMES = ['FIZZ COLA', 'CRASHCO INSURANCE', "BIG BOB'S USED CARS", 'TURBO TIRES', 'MAX VOLT BATTERIES', 'DR. CHOMP DENTAL', 'ROCKET OIL', 'WRECKOPOLIS DERBY'];
function car2d(g, x, y, s, col, { crumpled = false, flip = false } = {}) {
  g.save(); g.translate(x, y); g.scale(flip ? -s : s, s);
  g.lineJoin = 'round';
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.ellipse(0, 22, 62, 6, 0, 0, TAU); g.fill();
  g.strokeStyle = '#111'; g.lineWidth = 4;
  g.beginPath();
  if (crumpled) { g.moveTo(-60, 14); g.lineTo(-58, -4); g.lineTo(-30, -8); g.lineTo(-18, -30); g.lineTo(2, -24); g.lineTo(10, -34); g.lineTo(30, -26); g.lineTo(38, -10); g.lineTo(48, -4); g.lineTo(42, 4); g.lineTo(56, 8); g.lineTo(54, 16); }
  else { g.moveTo(-60, 14); g.lineTo(-58, -4); g.lineTo(-30, -8); g.lineTo(-18, -30); g.lineTo(24, -30); g.lineTo(38, -8); g.lineTo(58, -4); g.lineTo(60, 14); }
  g.closePath(); g.fillStyle = col; g.fill(); g.stroke();
  g.fillStyle = '#bfe9ff'; g.beginPath();
  if (crumpled) { g.moveTo(-14, -26); g.lineTo(0, -21); g.lineTo(0, -10); g.lineTo(-24, -10); g.closePath(); g.moveTo(6, -21); g.lineTo(12, -29); g.lineTo(28, -23); g.lineTo(32, -10); g.lineTo(6, -10); g.closePath(); }
  else { g.moveTo(-14, -26); g.lineTo(0, -26); g.lineTo(0, -10); g.lineTo(-24, -10); g.closePath(); g.moveTo(6, -26); g.lineTo(21, -26); g.lineTo(31, -10); g.lineTo(6, -10); g.closePath(); }
  g.fill(); g.lineWidth = 2.5; g.stroke();
  g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(-56, -2, 110, 4);
  g.fillStyle = '#ffeb3b'; g.fillRect(52, -2, 6, 5);
  for (const wx of [-36, 36]) { g.fillStyle = '#1a1a1a'; g.beginPath(); g.arc(wx, 14, 12, 0, TAU); g.fill(); g.fillStyle = '#cfd8dc'; g.beginPath(); g.arc(wx, 14, 5, 0, TAU); g.fill(); }
  g.restore();
}
function adBase(g, w, h, c1, c2) {
  const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, c1); gr.addColorStop(1, c2); g.fillStyle = gr; g.fillRect(0, 0, w, h);
}
function headline(g, text, x, y, maxW, size, font, opts, align = 'center') {
  g.textAlign = align; g.textBaseline = 'middle';
  fitFont(g, text, maxW, size, font, opts.weight ?? 'bold');
  outlinedText(g, text, x, y, opts);
}
const BILLBOARD_DRAW = [
  (g, w, h, rng) => { // FIZZ COLA
    adBase(g, w, h, '#ff2a3d', '#c4001d');
    g.fillStyle = 'rgba(255,255,255,0.95)'; g.beginPath(); g.moveTo(0, h * 0.72); g.bezierCurveTo(w * 0.3, h * 0.55, w * 0.5, h * 0.95, w, h * 0.7); g.lineTo(w, h * 0.8); g.bezierCurveTo(w * 0.5, h * 1.05, w * 0.3, h * 0.65, 0, h * 0.82); g.fill();
    for (let i = 0; i < 26; i++) { g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 2; g.beginPath(); g.arc(R(rng, 330, 500), R(rng, 20, 230), R(rng, 3, 10), 0, TAU); g.stroke(); }
    // bottle
    g.save(); g.translate(420, 128); g.rotate(0.15);
    g.fillStyle = '#4a1a0a'; g.strokeStyle = '#111'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(-10, -105); g.lineTo(10, -105); g.lineTo(12, -70); g.bezierCurveTo(34, -50, 34, -20, 30, 10); g.bezierCurveTo(26, 40, 36, 70, 32, 100); g.lineTo(-32, 100); g.bezierCurveTo(-36, 70, -26, 40, -30, 10); g.bezierCurveTo(-34, -20, -34, -50, -12, -70); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#ff2a3d'; g.fillRect(-31, 0, 62, 40); g.strokeRect(-31, 0, 62, 40);
    g.fillStyle = '#ffffff'; g.font = 'bold 18px Impact'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('FIZZ', 0, 20);
    g.fillStyle = '#ffd600'; g.fillRect(-12, -116, 24, 12); g.strokeRect(-12, -116, 24, 12);
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(-22, -50, 6, 140);
    g.restore();
    headline(g, 'FIZZ COLA', 190, 92, 340, 104, 'Impact', { fill: '#ffffff', stroke: '#7a0010', lw: 10, shadow: '#5a0008', sx: 6, sy: 6 });
    g.save(); g.translate(180, 172); g.rotate(-0.06); headline(g, 'Taste the Fizz!', 0, 0, 300, 44, 'Georgia', { fill: '#ffeb3b', stroke: '#7a0010', lw: 6, weight: 'italic bold' }); g.restore();
  },
  (g, w, h, rng) => { // CRASHCO
    adBase(g, w, h, '#2a7bff', '#0d3fa8');
    g.fillStyle = 'rgba(255,255,255,0.08)'; for (let i = 0; i < 12; i++) g.fillRect(0, i * 22, w, 10);
    car2d(g, 400, 150, 1.25, '#ffcf1f', { crumpled: true });
    g.fillStyle = '#ffffff'; for (let i = 0; i < 5; i++) { starPath(g, 340 + i * 30, 50 + (i % 2) * 14, 9, 4); g.fill(); }
    g.fillStyle = '#ffffff'; g.strokeStyle = '#111'; g.lineWidth = 3; rrect(g, 360, 186, 120, 40, 14); g.fill(); g.stroke();
    g.fillStyle = '#111'; g.font = 'italic bold 22px Georgia'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('*sigh*', 420, 206);
    headline(g, 'CRASHCO', 170, 70, 310, 92, 'Impact', { fill: '#ffffff', stroke: '#0a2a6b', lw: 9, shadow: '#061a45', sx: 5, sy: 5 });
    headline(g, 'INSURANCE', 170, 130, 300, 40, 'Arial Black', { fill: '#ffd600', stroke: '#0a2a6b', lw: 6 });
    headline(g, 'You wreck it. We sigh.', 170, 192, 310, 30, 'Georgia', { fill: '#ffffff', stroke: '#0a2a6b', lw: 4, weight: 'italic bold' });
  },
  (g, w, h, rng) => { // BIG BOB'S
    sunburst(g, 150, 300, 700, 24, '#ffd400', '#ffe95c');
    for (let i = 0; i < 18; i++) { g.fillStyle = ['#e53935', '#1e88e5', '#ffffff'][i % 3]; g.beginPath(); g.moveTo(i * 30, 0); g.lineTo(i * 30 + 30, 0); g.lineTo(i * 30 + 15, 22); g.fill(); }
    g.strokeStyle = '#555'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, 1); g.lineTo(w, 1); g.stroke();
    // Bob
    const bx = 100, by = 150;
    g.strokeStyle = '#111'; g.lineWidth = 4;
    g.fillStyle = '#1e88e5'; g.beginPath(); g.moveTo(bx - 70, h); g.quadraticCurveTo(bx, by + 20, bx + 70, h); g.fill(); g.stroke();
    g.fillStyle = '#ffcc99'; g.beginPath(); g.arc(bx, by, 48, 0, TAU); g.fill(); g.stroke();
    g.fillStyle = '#ffffff'; g.beginPath(); g.ellipse(bx - 6, by - 66, 64, 12, 0, 0, TAU); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(bx - 40, by - 66); g.quadraticCurveTo(bx - 34, by - 118, bx, by - 112); g.quadraticCurveTo(bx + 34, by - 118, bx + 30, by - 66); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#e53935'; g.fillRect(bx - 38, by - 82, 68, 10);
    g.fillStyle = '#111'; g.beginPath(); g.arc(bx - 17, by - 12, 5, 0, TAU); g.arc(bx + 17, by - 12, 5, 0, TAU); g.fill();
    g.fillStyle = '#5d3a1a'; g.beginPath(); g.moveTo(bx - 34, by + 14); g.quadraticCurveTo(bx, by - 6, bx + 34, by + 14); g.quadraticCurveTo(bx, by + 4, bx - 34, by + 14); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(bx, by + 24, 14, 0, Math.PI); g.fill(); g.stroke();
    headline(g, "BIG BOB'S", 330, 64, 300, 76, 'Impact', { fill: '#e53935', stroke: '#111', lw: 8, shadow: '#7a1d1d', sx: 4, sy: 4 });
    headline(g, 'USED CARS', 330, 128, 300, 58, 'Arial Black', { fill: '#1e88e5', stroke: '#111', lw: 7 });
    headline(g, 'No questions.', 288, 176, 250, 30, 'Arial Black', { fill: '#111', stroke: '#fff', lw: 5 });
    headline(g, 'No refunds.', 288, 210, 250, 30, 'Arial Black', { fill: '#e53935', stroke: '#fff', lw: 5 });
    g.save(); g.translate(452, 200); g.rotate(-0.2); starPath(g, 0, 0, 40, 28, 14); g.fillStyle = '#e53935'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#111'; g.stroke();
    g.font = 'bold 24px Impact'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#ffeb3b'; g.fillText('$499!', 0, 1); g.restore();
  },
  (g, w, h, rng) => { // TURBO TIRES
    adBase(g, w, h, '#1a1a2a', '#000010');
    for (let i = 0; i < 14; i++) { const y = R(rng, 30, 230), l = R(rng, 80, 260); const gr = g.createLinearGradient(0, 0, l, 0); gr.addColorStop(0, 'rgba(255,120,0,0)'); gr.addColorStop(1, i % 2 ? 'rgba(255,200,0,0.9)' : 'rgba(255,80,0,0.9)'); g.fillStyle = gr; g.fillRect(300 - l, y, l, R(rng, 3, 9)); }
    const tx = 380, ty = 128;
    g.fillStyle = '#222'; g.beginPath(); g.arc(tx, ty, 100, 0, TAU); g.fill();
    g.fillStyle = '#3a3a3a'; for (let i = 0; i < 24; i++) { g.save(); g.translate(tx, ty); g.rotate((i / 24) * TAU); g.fillRect(84, -6, 16, 12); g.restore(); }
    g.fillStyle = '#111'; g.beginPath(); g.arc(tx, ty, 70, 0, TAU); g.fill();
    const rg = g.createRadialGradient(tx - 15, ty - 15, 5, tx, ty, 58); rg.addColorStop(0, '#ffffff'); rg.addColorStop(1, '#8a9aa8'); g.fillStyle = rg; g.beginPath(); g.arc(tx, ty, 56, 0, TAU); g.fill();
    g.fillStyle = '#5a6670'; for (let i = 0; i < 5; i++) { g.save(); g.translate(tx, ty); g.rotate((i / 5) * TAU); g.beginPath(); g.moveTo(-8, -10); g.lineTo(8, -10); g.lineTo(12, -48); g.lineTo(-12, -48); g.fill(); g.restore(); }
    g.fillStyle = '#ff6d00'; g.beginPath(); g.arc(tx, ty, 12, 0, TAU); g.fill();
    g.save(); g.translate(150, 90); g.transform(1, 0, -0.2, 1, 0, 0);
    headline(g, 'TURBO', 0, 0, 280, 96, 'Impact', { fill: '#ffb300', stroke: '#ff3d00', lw: 6, shadow: '#000', sx: 5, sy: 5 });
    headline(g, 'TIRES', 0, 84, 280, 70, 'Impact', { fill: '#ffffff', stroke: '#ff3d00', lw: 5 });
    g.restore();
    headline(g, 'Grip it & rip it!', 150, 222, 280, 28, 'Arial Black', { fill: '#ffeb3b', stroke: '#000', lw: 4 });
  },
  (g, w, h, rng) => { // MAX VOLT
    adBase(g, w, h, '#8e24ff', '#3d0a91');
    sunburst(g, 120, 128, 400, 18, 'rgba(255,255,255,0)', 'rgba(255,255,255,0.08)');
    g.save(); g.translate(120, 128); g.rotate(-0.25);
    g.strokeStyle = '#111'; g.lineWidth = 5;
    g.fillStyle = '#111'; rrect(g, -45, -70, 90, 160, 10); g.fill(); g.stroke();
    g.fillStyle = '#ff9800'; rrect(g, -45, -70, 90, 60, 10); g.fill(); g.stroke();
    g.fillStyle = '#cfd8dc'; g.fillRect(-16, -86, 32, 16); g.strokeRect(-16, -86, 32, 16);
    g.fillStyle = '#ffeb3b'; boltPath(g, -30, -20, 70); g.fill(); g.lineWidth = 3; g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.3)'; g.fillRect(-36, -60, 8, 140);
    g.restore();
    g.fillStyle = '#ffeb3b'; for (const [x, y, s] of [[30, 40, 26], [200, 30, 22], [210, 200, 30], [40, 210, 20]]) { boltPath(g, x, y, s); g.fill(); }
    headline(g, 'MAX VOLT', 360, 80, 290, 92, 'Impact', { fill: '#ffeb3b', stroke: '#111', lw: 9, shadow: '#1a0040', sx: 5, sy: 5 });
    headline(g, 'BATTERIES', 360, 142, 280, 42, 'Arial Black', { fill: '#ffffff', stroke: '#111', lw: 6 });
    headline(g, 'Charged to the MAX!', 360, 196, 290, 30, 'Arial Black', { fill: '#00e5ff', stroke: '#111', lw: 5 });
  },
  (g, w, h, rng) => { // DR. CHOMP
    adBase(g, w, h, '#7dffd0', '#2fd6b0');
    g.fillStyle = 'rgba(255,255,255,0.35)'; for (let i = 0; i < 9; i++) { g.beginPath(); g.arc(R(rng, 0, w), R(rng, 0, h), R(rng, 10, 40), 0, TAU); g.fill(); }
    const tx = 410, ty = 120;
    g.strokeStyle = '#0b3d3a'; g.lineWidth = 5; g.fillStyle = '#ffffff';
    g.beginPath(); g.moveTo(tx - 60, ty - 40); g.bezierCurveTo(tx - 60, ty - 90, tx - 10, ty - 80, tx, ty - 66); g.bezierCurveTo(tx + 10, ty - 80, tx + 60, ty - 90, tx + 60, ty - 40);
    g.bezierCurveTo(tx + 60, ty + 10, tx + 44, ty + 30, tx + 40, ty + 90); g.bezierCurveTo(tx + 36, ty + 110, tx + 16, ty + 110, tx + 12, ty + 70); g.quadraticCurveTo(tx, ty + 46, tx - 12, ty + 70);
    g.bezierCurveTo(tx - 16, ty + 110, tx - 36, ty + 110, tx - 40, ty + 90); g.bezierCurveTo(tx - 44, ty + 30, tx - 60, ty + 10, tx - 60, ty - 40); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#0b3d3a'; g.beginPath(); g.arc(tx - 20, ty - 26, 7, 0, TAU); g.arc(tx + 20, ty - 26, 7, 0, TAU); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(tx - 18, ty - 28, 2.5, 0, TAU); g.arc(tx + 22, ty - 28, 2.5, 0, TAU); g.fill();
    g.lineWidth = 4; g.beginPath(); g.arc(tx, ty - 6, 22, 0.2, Math.PI - 0.2); g.stroke();
    g.fillStyle = '#ff80ab'; g.beginPath(); g.ellipse(tx - 38, ty - 6, 8, 5, 0, 0, TAU); g.ellipse(tx + 38, ty - 6, 8, 5, 0, 0, TAU); g.fill();
    g.fillStyle = '#ffffff'; for (const [x, y, s] of [[tx + 70, ty - 70, 16], [tx - 80, ty - 60, 11], [tx + 80, ty + 20, 10]]) { starPath(g, x, y, s, s * 0.3, 4); g.fill(); }
    headline(g, 'DR. CHOMP', 180, 70, 320, 82, 'Impact', { fill: '#ffffff', stroke: '#0b3d3a', lw: 9, shadow: '#0b3d3a', sx: 5, sy: 5 });
    headline(g, 'DENTAL', 180, 132, 250, 46, 'Arial Black', { fill: '#ff4f9a', stroke: '#0b3d3a', lw: 6 });
    headline(g, 'We fix smiles you broke.', 180, 196, 320, 30, 'Arial Black', { fill: '#0b3d3a', stroke: '#ffffff', lw: 5 });
  },
  (g, w, h, rng) => { // ROCKET OIL
    adBase(g, w, h, '#00c2d1', '#007f9e');
    g.fillStyle = '#ffffff'; for (let i = 0; i < 40; i++) { g.globalAlpha = R(rng, 0.3, 1); g.beginPath(); g.arc(R(rng, 0, w), R(rng, 0, h), R(rng, 1, 2.5), 0, TAU); g.fill(); } g.globalAlpha = 1;
    g.save(); g.translate(400, 130); g.rotate(0.6);
    g.fillStyle = '#ffeb3b'; g.beginPath(); g.moveTo(-18, 70); g.quadraticCurveTo(0, 150, 18, 70); g.fill();
    g.fillStyle = '#ff6d00'; g.beginPath(); g.moveTo(-12, 70); g.quadraticCurveTo(0, 125, 12, 70); g.fill();
    g.strokeStyle = '#111'; g.lineWidth = 5; g.fillStyle = '#ffffff';
    g.beginPath(); g.moveTo(0, -95); g.bezierCurveTo(40, -60, 36, 20, 28, 70); g.lineTo(-28, 70); g.bezierCurveTo(-36, 20, -40, -60, 0, -95); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#ff3d00'; g.beginPath(); g.moveTo(-28, 30); g.lineTo(-56, 80); g.lineTo(-28, 70); g.closePath(); g.moveTo(28, 30); g.lineTo(56, 80); g.lineTo(28, 70); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#00b8d4'; g.beginPath(); g.arc(0, -25, 14, 0, TAU); g.fill(); g.stroke();
    g.fillStyle = '#111'; g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(12, 18, 10, 34, 0, 36); g.bezierCurveTo(-10, 34, -12, 18, 0, 0); g.fill();
    g.restore();
    g.save(); g.translate(170, 86); g.transform(1, 0, -0.15, 1, 0, 0);
    headline(g, 'ROCKET', 0, 0, 300, 90, 'Impact', { fill: '#ffeb3b', stroke: '#111', lw: 9, shadow: '#ff3d00', sx: 6, sy: 6 });
    headline(g, 'OIL', 0, 78, 300, 70, 'Impact', { fill: '#ffffff', stroke: '#111', lw: 8, shadow: '#ff3d00', sx: 5, sy: 5 });
    g.restore();
    headline(g, 'Smells like victory. Also oil.', 175, 222, 320, 26, 'Arial Black', { fill: '#ffffff', stroke: '#06323d', lw: 5 });
  },
  (g, w, h, rng) => { // WRECKOPOLIS DERBY
    sunburst(g, w / 2, h * 0.6, 600, 28, '#ff2d6f', '#ff6a3d');
    g.fillStyle = 'rgba(255,230,0,0.25)'; g.fillRect(0, 0, w, h);
    car2d(g, 110, 200, 0.9, '#00c8ff', { crumpled: true });
    car2d(g, 400, 200, 0.9, '#7cff4f', { flip: true });
    g.save(); g.translate(256, 196); starPath(g, 0, 0, 46, 22, 10); g.fillStyle = '#ffeb3b'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#111'; g.stroke(); g.font = 'bold 24px Impact'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#e53935'; g.fillText('BAM!', 0, 1); g.restore();
    g.save(); g.translate(256, 58); g.rotate(-0.04);
    headline(g, 'WRECKOPOLIS', 0, 0, 470, 84, 'Impact', { fill: '#ffeb3b', stroke: '#111', lw: 10, shadow: '#5b0a8a', sx: 6, sy: 6 });
    g.restore();
    headline(g, 'DEMOLITION DERBY', 256, 112, 330, 34, 'Arial Black', { fill: '#ffffff', stroke: '#111', lw: 6 });
    headline(g, 'THIS SUNDAY! SUNDAY! SUNDAY!', 256, 148, 460, 30, 'Impact', { fill: '#00e5ff', stroke: '#111', lw: 6 });
  },
];
function drawBillboards(g, rng) {
  BILLBOARD_DRAW.forEach((fn, i) => {
    const x = (i % 2) * 512, y = Math.floor(i / 2) * 256;
    g.save(); g.translate(x, y); g.beginPath(); g.rect(0, 0, 512, 256); g.clip();
    fn(g, 512, 256, rng);
    // frame
    g.strokeStyle = '#ffffff'; g.lineWidth = 8; g.strokeRect(4, 4, 504, 248);
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 2; g.strokeRect(9, 9, 494, 238);
    g.restore();
  });
}

// ---------------------------------------------------------------- graffiti atlas
export const GRAFFITI_NAMES = ['WRECK', 'BOOM!', 'RAD', 'SMASH', 'KRASH KREW', 'NO BRAKES', 'smiley', 'skull'];
function bubbleText(g, rng, text, cx, cy, maxW, size, o) {
  const { f1, f2, outline = '#141414', inner = '#ffffff', font = 'Arial Black', extrude = '#141414', drips = 3, sp = 0.86 } = o;
  g.font = `bold ${size}px ${font}`;
  let tw = 0; for (const ch of text) tw += g.measureText(ch).width * sp;
  if (tw > maxW) { size = (size * maxW) / tw; g.font = `bold ${size}px ${font}`; tw = 0; for (const ch of text) tw += g.measureText(ch).width * sp; }
  const L = []; let x = cx - tw / 2;
  for (const ch of text) { const lw = g.measureText(ch).width * sp; L.push({ ch, x: x + lw / 2, y: cy + R(rng, -size * 0.07, size * 0.07), r: R(rng, -0.14, 0.14), s: R(rng, 0.94, 1.1) }); x += lw; }
  const each = (fn) => { for (const l of L) { if (l.ch === ' ') continue; g.save(); g.translate(l.x, l.y); g.rotate(l.r); g.scale(l.s, l.s); fn(l); g.restore(); } };
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineCap = 'round';
  const dr = []; for (let i = 0; i < drips; i++) { const l = L[RI(rng, 0, L.length - 1)]; if (l.ch !== ' ') dr.push([l.x + R(rng, -size * 0.2, size * 0.2), l.y + size * 0.28, R(rng, 0.18, 0.45) * size]); }
  each((l) => { g.strokeStyle = extrude; g.lineWidth = size * 0.26; g.strokeText(l.ch, size * 0.07, size * 0.08); });
  g.strokeStyle = outline; g.lineWidth = size * 0.1 + 5; for (const [dx, dy, len] of dr) { g.beginPath(); g.moveTo(dx, dy); g.lineTo(dx, dy + len); g.stroke(); g.beginPath(); g.arc(dx, dy + len, size * 0.07 + 2.5, 0, TAU); g.fillStyle = outline; g.fill(); }
  each((l) => { g.strokeStyle = outline; g.lineWidth = size * 0.24; g.strokeText(l.ch, 0, 0); });
  each((l) => { g.strokeStyle = inner; g.lineWidth = size * 0.11; g.strokeText(l.ch, 0, 0); });
  g.strokeStyle = f2; g.lineWidth = size * 0.1; for (const [dx, dy, len] of dr) { g.beginPath(); g.moveTo(dx, dy); g.lineTo(dx, dy + len); g.stroke(); g.beginPath(); g.arc(dx, dy + len, size * 0.07, 0, TAU); g.fillStyle = f2; g.fill(); }
  each((l) => { const gr = g.createLinearGradient(0, -size * 0.38, 0, size * 0.38); gr.addColorStop(0, f1); gr.addColorStop(1, f2); g.fillStyle = gr; g.fillText(l.ch, 0, 0); });
  each((l) => { g.save(); g.beginPath(); g.rect(-size, -size * 0.42, size * 2, size * 0.22); g.clip(); g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillText(l.ch, 0, 0); g.restore(); });
  // sparkles
  g.fillStyle = '#ffffff';
  for (let i = 0; i < 2; i++) { const l = L[RI(rng, 0, L.length - 1)]; starPath(g, l.x + R(rng, -size * 0.3, size * 0.3), l.y - size * R(rng, 0.25, 0.45), size * 0.12, size * 0.03, 4, 0); g.fill(); }
  return size;
}
function blob(g, rng, cx, cy, rw, rh, fill, outline) {
  const pts = []; for (let i = 0; i < 14; i++) { const a = (i / 14) * TAU; pts.push([cx + Math.cos(a) * rw * R(rng, 0.85, 1.05), cy + Math.sin(a) * rh * R(rng, 0.85, 1.05), R(rng, 0.25, 0.4)]); }
  const draw = (extra) => { for (const [x, y, rr] of pts) { g.beginPath(); g.arc(x, y, Math.min(rw, rh) * rr + extra, 0, TAU); g.fill(); } g.beginPath(); g.ellipse(cx, cy, rw + extra * 0.5, rh + extra * 0.5, 0, 0, TAU); g.fill(); };
  g.fillStyle = outline; draw(4); g.fillStyle = fill; draw(0);
}
const GRAFFITI_DRAW = [
  (g, rng, w, h) => bubbleText(g, rng, 'WRECK', w / 2, h / 2 - 4, w - 30, 76, { f1: '#ffef3a', f2: '#ff6a00', drips: 4 }),
  (g, rng, w, h) => {
    g.save(); g.translate(w / 2, h / 2); starPath(g, 0, 0, 62, 36, 12, 0.1); g.fillStyle = '#141414'; g.fill(); g.scale(0.88, 0.88); starPath(g, 0, 0, 62, 36, 12, 0.1); g.fillStyle = '#ffe14d'; g.fill(); g.restore();
    bubbleText(g, rng, 'BOOM!', w / 2, h / 2 - 2, w - 40, 64, { f1: '#ff5ccf', f2: '#d1006f', drips: 3 });
  },
  (g, rng, w, h) => { blob(g, rng, w / 2, h / 2, 100, 46, '#3dffb8', '#141414'); bubbleText(g, rng, 'RAD', w / 2, h / 2 - 4, w - 70, 84, { f1: '#7fd8ff', f2: '#2962ff', drips: 3 }); },
  (g, rng, w, h) => bubbleText(g, rng, 'SMASH', w / 2, h / 2 - 4, w - 24, 76, { f1: '#b2ff59', f2: '#00a83a', inner: '#ffeb3b', drips: 4 }),
  (g, rng, w, h) => {
    bubbleText(g, rng, 'KRASH', w / 2, 38, w - 40, 50, { f1: '#ffab91', f2: '#e53935', drips: 0, sp: 0.9 });
    bubbleText(g, rng, 'KREW', w / 2 + 12, 88, w - 70, 48, { f1: '#e1bee7', f2: '#8e24aa', drips: 3, sp: 0.9 });
  },
  (g, rng, w, h) => {
    blob(g, rng, w / 2, h / 2, 112, 48, '#ff4fa3', '#141414');
    bubbleText(g, rng, 'NO', 50, h / 2, 54, 48, { f1: '#ffee58', f2: '#ff9800', drips: 1, sp: 0.92 });
    bubbleText(g, rng, 'BRAKES', 164, h / 2, 146, 48, { f1: '#b2ff59', f2: '#00a83a', drips: 3, sp: 0.9 });
  },
  (g, rng, w, h) => { // smiley
    const cx = 72, cy = 60, r = 44;
    g.lineCap = 'round';
    g.strokeStyle = '#141414'; g.lineWidth = 7; g.beginPath(); g.moveTo(cx - 14, cy + r); g.lineTo(cx - 14, cy + r + 18); g.moveTo(cx + 20, cy + r - 4); g.lineTo(cx + 20, cy + r + 10); g.stroke();
    g.fillStyle = '#141414'; g.beginPath(); g.arc(cx + 3, cy + 3, r + 5, 0, TAU); g.fill();
    g.fillStyle = '#ffe600'; g.beginPath(); g.arc(cx, cy, r, 0, TAU); g.fill();
    g.strokeStyle = '#ffe600'; g.lineWidth = 3.5; g.beginPath(); g.moveTo(cx - 14, cy + r); g.lineTo(cx - 14, cy + r + 18); g.moveTo(cx + 20, cy + r - 4); g.lineTo(cx + 20, cy + r + 10); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.beginPath(); g.ellipse(cx - 16, cy - 22, 14, 7, -0.5, 0, TAU); g.fill();
    g.fillStyle = '#141414'; g.beginPath(); g.ellipse(cx - 15, cy - 10, 5, 9, 0, 0, TAU); g.fill();
    g.strokeStyle = '#141414'; g.lineWidth = 4.5; g.beginPath(); g.moveTo(cx + 9, cy - 18); g.lineTo(cx + 21, cy - 4); g.moveTo(cx + 21, cy - 18); g.lineTo(cx + 9, cy - 4); g.stroke();
    g.lineWidth = 5; g.beginPath(); g.arc(cx, cy + 6, 26, 0.25, Math.PI - 0.25); g.stroke();
    g.fillStyle = '#ff4f7a'; g.beginPath(); g.ellipse(cx + 10, cy + 32, 7, 6, 0, 0, Math.PI); g.fill();
    bubbleText(g, rng, 'HAVE A', 186, 34, 110, 26, { f1: '#80d8ff', f2: '#0091ea', drips: 0, sp: 0.98 });
    bubbleText(g, rng, 'NICE', 186, 64, 110, 30, { f1: '#ff80ab', f2: '#f50057', drips: 0, sp: 0.95 });
    bubbleText(g, rng, 'CRASH', 186, 97, 124, 34, { f1: '#ffea00', f2: '#ff6d00', drips: 2, sp: 0.93 });
  },
  (g, rng, w, h) => { // skull + crossed wrenches
    const cx = w / 2, cy = h / 2 - 6;
    const wrench = (rot) => {
      g.save(); g.translate(cx, cy + 8); g.rotate(rot);
      for (const pass of [0, 1]) {
        g.fillStyle = pass ? '#cfd8dc' : '#141414'; const e = pass ? 0 : 4;
        rrect(g, -6 - e, -58, 12 + 2 * e, 116, 6); g.fill();
        for (const s of [-1, 1]) { g.beginPath(); g.arc(0, s * 58, 15 + e, 0, TAU); g.fill(); }
      }
      g.fillStyle = 'rgba(0,0,0,1)'; g.globalCompositeOperation = 'destination-out';
      for (const s of [-1, 1]) g.fillRect(-6, s * 58 + (s > 0 ? 2 : -18), 12, 16);
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(-3, -50, 2.5, 100);
      g.restore();
    };
    wrench(0.85); wrench(-0.85);
    g.fillStyle = '#141414'; g.beginPath(); g.arc(cx, cy - 6, 40, 0, TAU); g.fill(); rrect(g, cx - 26, cy + 10, 52, 36, 10); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(cx, cy - 6, 35, 0, TAU); g.fill(); rrect(g, cx - 21, cy + 12, 42, 30, 8); g.fill();
    g.fillStyle = '#ff3df2'; g.beginPath(); g.ellipse(cx - 14, cy - 2, 10, 12, 0.2, 0, TAU); g.ellipse(cx + 14, cy - 2, 10, 12, -0.2, 0, TAU); g.fill();
    g.fillStyle = '#141414'; g.beginPath(); g.ellipse(cx - 14, cy, 7, 9, 0.2, 0, TAU); g.ellipse(cx + 14, cy, 7, 9, -0.2, 0, TAU); g.fill();
    g.beginPath(); g.moveTo(cx, cy + 12); g.lineTo(cx - 5, cy + 21); g.lineTo(cx + 5, cy + 21); g.fill();
    g.fillRect(cx - 14, cy + 27, 28, 2); for (let i = -2; i <= 2; i++) g.fillRect(cx + i * 6 - 1, cy + 25, 2, 15);
    g.fillStyle = 'rgba(255,255,255,0.0)';
    bubbleText(g, rng, 'PIT', 42, 30, 64, 30, { f1: '#ffea00', f2: '#ff6d00', drips: 1, sp: 0.95 });
    bubbleText(g, rng, 'CREW', w - 46, h - 26, 80, 28, { f1: '#76ff03', f2: '#00c853', drips: 1, sp: 0.95 });
  },
];
function drawGraffiti(g, rng) {
  GRAFFITI_DRAW.forEach((fn, i) => {
    const x = (i % 2) * 256, y = Math.floor(i / 2) * 128;
    g.save(); g.translate(x, y); g.beginPath(); g.rect(4, 4, 248, 120); g.clip(); fn(g, rng, 256, 128); g.restore();
  });
}

// ---------------------------------------------------------------- crowd
function drawCrowd(g, rng, W, H) {
  g.imageSmoothingEnabled = false;
  // back wall with colored banner band
  const bands = ['#ff3d7f', '#ffd23f', '#3dd6ff', '#7cff4f'];
  for (let x = 0; x < W; x += 32) { g.fillStyle = bands[(x / 32) % 4]; g.fillRect(x, 0, 32, 6); }
  g.fillStyle = '#ffffff'; g.fillRect(0, 6, W, 1);
  const SKIN = ['#ffdbb4', '#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#5c3a1e', '#ffe0c4'];
  const SHIRT = ['#ff1744', '#2979ff', '#ffea00', '#00e676', '#ff9100', '#d500f9', '#00e5ff', '#ffffff', '#ff4081', '#76ff03', '#ff6e40', '#536dfe'];
  const HAIR = ['#2b1a0e', '#5a3a1a', '#f5d06f', '#111111', '#a0522d', '#ff7043', '#e0e0e0', '#ff4fd8', '#40c4ff'];
  const PANTS = ['#3949ab', '#283593', '#455a64', '#5d4037', '#1e88e5'];
  for (let t = 0; t < 3; t++) {
    const seat = 44 + t * 40; // seat line
    // riser
    g.fillStyle = t % 2 ? '#d7e3ee' : '#c9d8e6'; g.fillRect(0, seat - 36, W, 36);
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(0, seat - 36, W, 1);
    const people = [];
    for (let x = R(rng, 0, 3); x < W - 4; x += R(rng, 9, 12)) {
      if (rng() < 0.06) continue; // empty seat
      people.push({
        x: Math.round(x), skin: pick(rng, SKIN), shirt: pick(rng, SHIRT), hair: pick(rng, HAIR), pants: pick(rng, PANTS),
        raise: rng() < 0.32, sign: rng() < 0.07, flag: rng() < 0.06, hat: rng() < 0.15 ? pick(rng, ['#ff1744', '#2979ff', '#ffea00', '#111']) : null,
        stand: rng() < 0.25 ? 3 : 0, sc: pick(rng, ['#ff1744', '#2979ff', '#00c853', '#d500f9']), hairStyle: RI(rng, 0, 3),
      });
    }
    for (const p of people) {
      const draw = (ox) => {
        const x = p.x + ox, y = seat - p.stand;
        g.fillStyle = p.pants; g.fillRect(x + 1, y, 6, 4); g.fillRect(x + 1, y + 4, 2, 3); g.fillRect(x + 5, y + 4, 2, 3);
        g.fillStyle = p.shirt; g.fillRect(x, y - 10, 8, 10);
        g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x + 6, y - 10, 2, 10);
        g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(x, y - 10, 8, 1);
        if (p.raise || p.sign || p.flag) { g.fillStyle = p.skin; g.fillRect(x - 2, y - 18, 2, 9); g.fillRect(x + 8, y - 18, 2, 9); g.fillStyle = p.shirt; g.fillRect(x - 2, y - 10, 2, 2); g.fillRect(x + 8, y - 10, 2, 2); }
        else { g.fillStyle = p.shirt; g.fillRect(x - 1, y - 10, 1, 4); g.fillRect(x + 8, y - 10, 1, 4); g.fillStyle = p.skin; g.fillRect(x - 1, y - 6, 1, 3); g.fillRect(x + 8, y - 6, 1, 3); }
        g.fillStyle = p.skin; g.fillRect(x + 1, y - 17, 6, 7);
        g.fillStyle = '#1a1a1a'; g.fillRect(x + 2, y - 14, 1, 1); g.fillRect(x + 5, y - 14, 1, 1);
        if (p.raise) { g.fillStyle = '#7a1f1f'; g.fillRect(x + 3, y - 12, 2, 1); }
        g.fillStyle = p.hair;
        if (p.hat) { g.fillStyle = p.hat; g.fillRect(x + 1, y - 19, 6, 3); g.fillRect(x + 5, y - 17, 3, 1); }
        else if (p.hairStyle === 0) g.fillRect(x + 1, y - 18, 6, 2);
        else if (p.hairStyle === 1) { g.fillRect(x, y - 19, 8, 3); g.fillRect(x, y - 16, 1, 5); g.fillRect(x + 7, y - 16, 1, 5); }
        else if (p.hairStyle === 2) { g.fillRect(x + 3, y - 21, 2, 4); g.fillRect(x + 1, y - 18, 6, 1); }
        else { g.fillRect(x + 1, y - 18, 6, 2); g.fillRect(x + 6, y - 16, 2, 6); }
        if (p.sign) {
          g.fillStyle = '#ffffff'; g.fillRect(x - 4, y - 28, 16, 10);
          g.fillStyle = p.sc; g.fillRect(x - 2, y - 26, 3, 6); g.fillRect(x + 2, y - 26, 3, 6); g.fillRect(x + 6, y - 26, 4, 2); g.fillRect(x + 6, y - 22, 4, 2);
          g.fillStyle = '#111'; g.fillRect(x - 4, y - 19, 16, 1);
        } else if (p.flag) {
          g.fillStyle = '#5d4037'; g.fillRect(x + 9, y - 30, 1, 14);
          for (let fy = 0; fy < 4; fy++) for (let fx = 0; fx < 6; fx++) { g.fillStyle = (fx + fy) % 2 ? '#111' : '#fff'; g.fillRect(x + 10 + fx * 1.5, y - 30 + fy * 1.5, 1.5, 1.5); }
        }
      };
      draw(0); if (p.x > W - 14) draw(-W); if (p.x < 6) draw(W);
    }
    // bench plank (in front of legs)
    g.fillStyle = t === 1 ? '#ff5252' : '#2f8cff'; g.fillRect(0, seat + 3, W, 4);
    g.fillStyle = 'rgba(255,255,255,0.45)'; g.fillRect(0, seat + 3, W, 1);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, seat + 7, W, 1);
  }
  g.fillStyle = '#9fb3c4'; g.fillRect(0, 124, W, 4);
}

// ---------------------------------------------------------------- ground / road
function asphalt(g, w, h, rng, base = 92) {
  const n = fbm(rng, 4, 4);
  pixels(g, w, h, (d, i, x, y) => {
    let v = base + (n(x / w, y / h) - 0.5) * 18 + (rng() - 0.5) * 20;
    const r = rng(); if (r < 0.03) v += 22; else if (r < 0.06) v -= 16;
    d[i] = v; d[i + 1] = v + 2; d[i + 2] = v + 5; d[i + 3] = 255;
  });
}
function roadDamage(g, w, h, rng, { cracks = 5, patches = 2, stains = 4 } = {}) {
  const P = [];
  for (let i = 0; i < patches; i++) P.push({ x: R(rng, 0, w), y: R(rng, 0, h), w: R(rng, 20, 50), h: R(rng, 18, 60), t: R(rng, -10, -4) });
  const S = []; for (let i = 0; i < stains; i++) S.push({ x: R(rng, 0, w), y: R(rng, 0, h), r: R(rng, 6, 18), a: R(rng, 0.15, 0.3) });
  const C = [];
  for (let i = 0; i < cracks; i++) { let x = R(rng, 0, w), y = R(rng, 0, h), a = R(rng, 0, TAU); const pts = [[x, y]]; const n = RI(rng, 5, 12); for (let k = 0; k < n; k++) { a += R(rng, -0.8, 0.8); x += Math.cos(a) * R(rng, 4, 10); y += Math.sin(a) * R(rng, 4, 10); pts.push([x, y]); } C.push(pts); }
  wrapped(g, w, h, () => {
    for (const p of P) { g.fillStyle = `rgba(40,42,48,${0.08 + p.t * -0.008})`; g.fillRect(p.x, p.y, p.w, p.h); g.strokeStyle = 'rgba(25,25,28,0.28)'; g.lineWidth = 1; g.strokeRect(p.x, p.y, p.w, p.h); }
    for (const s of S) { const gr = g.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r); gr.addColorStop(0, `rgba(20,18,30,${s.a})`); gr.addColorStop(0.7, `rgba(40,30,60,${s.a * 0.6})`); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.beginPath(); g.ellipse(s.x, s.y, s.r, s.r * 0.7, 0, 0, TAU); g.fill(); }
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const pts of C) {
      g.strokeStyle = 'rgba(25,25,28,0.65)'; g.lineWidth = 1.2; g.beginPath(); pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
      g.strokeStyle = 'rgba(160,160,165,0.25)'; g.lineWidth = 0.8; g.beginPath(); pts.forEach(([x, y], k) => (k ? g.lineTo(x + 0.8, y + 0.8) : g.moveTo(x + 0.8, y + 0.8))); g.stroke();
    }
  });
}
function drawRoad(g, rng, W, H) {
  asphalt(g, W, H, rng);
  roadDamage(g, W, H, rng, { cracks: 7, patches: 2, stains: 6 });
  // tire wear darkening in the wheel paths
  for (const u of [0.13, 0.37, 0.63, 0.87]) { const gr = g.createLinearGradient(u * W - 12, 0, u * W + 12, 0); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.5, 'rgba(30,30,35,0.12)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(u * W - 12, 0, 24, H); }
  const { c, g: m } = makeCanvas(W, H);
  m.fillStyle = '#f6f6f0'; m.fillRect(5, 0, 8, H); m.fillRect(243, 0, 8, H);
  m.fillStyle = '#ffcf1a'; m.fillRect(121, 0, 5, H); m.fillRect(130, 0, 5, H);
  m.fillStyle = '#f6f6f0';
  const period = H / 3, dash = period / 2;
  for (let k = 0; k < 3; k++) { const y = Math.round(k * period); m.fillRect(61, y, 6, Math.round(dash)); m.fillRect(189, y, 6, Math.round(dash)); }
  wear(c, rng, 0.55, 0.08, 8);
  g.drawImage(c, 0, 0);
}
function drawRoadPlain(g, rng, W, H) { asphalt(g, W, H, rng); roadDamage(g, W, H, rng, { cracks: 5, patches: 2, stains: 5 }); }
function drawDirt(g, rng, W, H) {
  const n = fbm(rng, 4, 4), n2 = fbm(rng, 2, 8);
  pixels(g, W, H, (d, i, x, y) => {
    const u = x / W;
    const rut = Math.exp(-(((u - 0.3) / 0.06) ** 2)) + Math.exp(-(((u - 0.7) / 0.06) ** 2));
    let v = (n(x / W, y / H) - 0.5) * 34 + (rng() - 0.5) * 18 - rut * 22 + (n2(x / W, y / H) - 0.5) * 12;
    d[i] = 200 + v; d[i + 1] = 152 + v * 0.85; d[i + 2] = 98 + v * 0.6; d[i + 3] = 255;
  });
  // tread marks in the ruts
  for (const u of [0.3, 0.7]) for (let y = 0; y < H; y += 6) { g.fillStyle = 'rgba(90,55,25,0.22)'; g.fillRect(u * W - 9, y, 7, 2); g.fillRect(u * W + 2, y + 3, 7, 2); }
  const peb = []; for (let i = 0; i < 90; i++) peb.push([R(rng, 0, W), R(rng, 0, H), R(rng, 1, 3.2), RI(rng, 0, 2)]);
  wrapped(g, W, H, () => {
    for (const [x, y, r, k] of peb) {
      g.fillStyle = 'rgba(70,40,15,0.35)'; g.beginPath(); g.ellipse(x + 0.8, y + 0.8, r, r * 0.75, 0, 0, TAU); g.fill();
      g.fillStyle = ['#e8d2b0', '#b89a7a', '#d9c0a0'][k]; g.beginPath(); g.ellipse(x, y, r, r * 0.75, 0, 0, TAU); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(x - r * 0.4, y - r * 0.4, r * 0.5, r * 0.3);
    }
  });
}
function drawSidewalk(g, rng, W, H) {
  const n = fbm(rng, 3, 4); const tone = [R(rng, -6, 6), R(rng, -6, 6), R(rng, -6, 6), R(rng, -6, 6)];
  pixels(g, W, H, (d, i, x, y) => {
    const s = (x < 64 ? 0 : 1) + (y < 64 ? 0 : 2);
    let v = 224 + tone[s] + (n(x / W, y / H) - 0.5) * 12 + (rng() - 0.5) * 12;
    if (rng() < 0.02) v -= 25;
    d[i] = v; d[i + 1] = v - 1; d[i + 2] = v - 5; d[i + 3] = 255;
  });
  const st = []; for (let i = 0; i < 4; i++) st.push([R(rng, 0, W), R(rng, 0, H), R(rng, 6, 16), R(rng, 0.05, 0.12)]);
  const gum = []; for (let i = 0; i < 9; i++) gum.push([R(rng, 0, W), R(rng, 0, H), R(rng, 1.2, 2.4)]);
  wrapped(g, W, H, () => {
    for (const [x, y, r, a] of st) { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(110,100,85,${a})`); gr.addColorStop(1, 'rgba(110,100,85,0)'); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
    for (const [x, y, r] of gum) { g.fillStyle = 'rgba(70,70,75,0.55)'; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.fillStyle = 'rgba(255,255,255,0.25)'; g.beginPath(); g.arc(x - r * 0.3, y - r * 0.3, r * 0.4, 0, TAU); g.fill(); }
  });
  for (const p of [0, 64]) {
    g.fillStyle = 'rgba(90,85,78,0.55)'; g.fillRect(p, 0, 1.5, H); g.fillRect(0, p, W, 1.5);
    g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(p + 1.5, 0, 1, H); g.fillRect(0, p + 1.5, W, 1);
  }
}
function drawCrosswalk(g, rng, W, H) {
  g.clearRect(0, 0, W, H);
  const { c, g: m } = makeCanvas(W, H);
  m.fillStyle = '#fbfbf7';
  for (let k = 0; k < 4; k++) m.fillRect(k * 64 + 10, 0, 44, H);
  wear(c, rng, 0.2, 0.03, 16);
  // chipped bar edges
  m.globalCompositeOperation = 'destination-out';
  for (let k = 0; k < 4; k++) for (let i = 0; i < 26; i++) { const x = k * 64 + 10 + (rng() < 0.5 ? R(rng, -1, 3) : 44 - R(rng, -1, 3)), y = R(rng, 0, H); m.beginPath(); m.ellipse(x, y, R(rng, 1, 3), R(rng, 2, 6), 0, 0, TAU); m.fill(); }
  g.drawImage(c, 0, 0);
}
function drawChecker(g, rng, W, H) {
  for (let y = 0; y < 4; y++) for (let x = 0; x < 16; x++) { g.fillStyle = (x + y) % 2 ? '#141416' : '#f6f6f2'; g.fillRect(x * 16, y * 16, 16, 16); }
  grain(g, W, H, rng, 8);
}
function drawTerrain(g, rng, W, H) {
  const n = fbm(rng, 4, 4);
  pixels(g, W, H, (d, i, x, y) => {
    let v = 0.86 + (n(x / W, y / H) - 0.5) * 0.14 + (rng() - 0.5) * 0.08;
    v = Math.max(0.76, Math.min(1, v)) * 255;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  });
  const bl = []; for (let i = 0; i < 420; i++) bl.push([R(rng, 0, W), R(rng, 0, H), R(rng, 2, 5), R(rng, -0.5, 0.5), rng() < 0.6]);
  wrapped(g, W, H, () => {
    g.lineWidth = 1; g.lineCap = 'round';
    for (const [x, y, l, a, dark] of bl) { g.strokeStyle = dark ? 'rgba(190,190,190,0.9)' : 'rgba(255,255,255,0.9)'; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(a) * l, y - Math.cos(a) * l); g.stroke(); }
  });
}
function drawRoof(g, rng, W, H) {
  const n = fbm(rng, 3, 4);
  pixels(g, W, H, (d, i, x, y) => {
    let v = 205 + (n(x / W, y / H) - 0.5) * 16 + (rng() - 0.5) * 30;
    if (rng() < 0.05) v -= 35;
    d[i] = v; d[i + 1] = v; d[i + 2] = v - 3; d[i + 3] = 255;
  });
  for (const y of [0, 64]) { g.fillStyle = 'rgba(70,70,75,0.45)'; g.fillRect(0, y, W, 2); g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(0, y + 2, W, 1); }
  g.fillStyle = 'rgba(60,60,65,0.4)'; g.fillRect(40, 0, 1.5, 64); g.fillRect(100, 64, 1.5, 64);
  const px = R(rng, 0, W), py = R(rng, 0, H);
  wrapped(g, W, H, () => { g.fillStyle = 'rgba(90,90,95,0.25)'; g.fillRect(px, py, 26, 18); });
}
function drawWood(g, rng, W, H) {
  const n = fbm(rng, 3, 4); const tone = [R(rng, -10, 10), R(rng, -10, 10), R(rng, -10, 10), R(rng, -10, 10)];
  const ph = [R(rng, 0, 6), R(rng, 0, 6), R(rng, 0, 6), R(rng, 0, 6)];
  pixels(g, W, H, (d, i, x, y) => {
    const b = Math.floor(x / 32), lx = x % 32;
    const wob = Math.sin((y / H) * TAU * 2 + ph[b]) * 3 + (n(x / W, y / H) - 0.5) * 10;
    const gr = Math.sin((lx + wob) * 1.3 + ph[b]) * 0.5 + 0.5;
    const v = tone[b] + gr * 14 + (rng() - 0.5) * 8;
    d[i] = 228 + v; d[i + 1] = 186 + v * 0.9; d[i + 2] = 128 + v * 0.7; d[i + 3] = 255;
  });
  const knots = []; for (let i = 0; i < 4; i++) knots.push([RI(rng, 0, 3) * 32 + R(rng, 8, 24), R(rng, 0, H), R(rng, 2.5, 4.5)]);
  wrapped(g, W, H, () => { for (const [x, y, r] of knots) { g.strokeStyle = 'rgba(130,80,35,0.5)'; g.lineWidth = 1; for (let k = 1; k <= 3; k++) { g.beginPath(); g.ellipse(x, y, r * k * 0.6, r * k * 1.3, 0, 0, TAU); g.stroke(); } g.fillStyle = 'rgba(110,60,25,0.8)'; g.beginPath(); g.ellipse(x, y, r * 0.6, r, 0, 0, TAU); g.fill(); } });
  for (let b = 0; b < 4; b++) {
    const x = b * 32;
    g.fillStyle = 'rgba(80,45,15,0.75)'; g.fillRect(x, 0, 1.5, H);
    g.fillStyle = 'rgba(255,240,210,0.45)'; g.fillRect(x + 1.5, 0, 1, H);
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(x + 30, 0, 2, H);
    for (const ny of [14, 78]) { g.fillStyle = '#6d6d6d'; g.beginPath(); g.arc(x + 10, ny, 1.4, 0, TAU); g.arc(x + 22, ny, 1.4, 0, TAU); g.fill(); g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(x + 9.5, ny - 1, 0.8, 0.8); g.fillRect(x + 21.5, ny - 1, 0.8, 0.8); }
  }
}
function drawHazard(g, rng, W, H) {
  g.fillStyle = '#ffcc00'; g.fillRect(0, 0, W, H);
  diagBands(g, W, H, [0, 1, 2, 3].map((k) => ({ a: k * 32, b: k * 32 + 16, color: '#1c1c1c' })));
  grain(g, W, H, rng, 10);
  const sc = []; for (let i = 0; i < 18; i++) sc.push([R(rng, 0, W), R(rng, 0, H), R(rng, 4, 16), R(rng, -0.4, 0.4)]);
  const ch = []; for (let i = 0; i < 14; i++) ch.push([R(rng, 0, W), R(rng, 0, H), R(rng, 1, 3)]);
  wrapped(g, W, H, () => {
    g.strokeStyle = 'rgba(200,200,190,0.55)'; g.lineWidth = 0.8; for (const [x, y, l, a] of sc) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); }
    for (const [x, y, r] of ch) { g.fillStyle = 'rgba(150,150,150,0.8)'; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
  });
}
function drawContainer(g, rng, W, H) {
  const prof = [1.04, 1.04, 1.03, 1.02, 1.0, 0.86, 0.8, 0.84, 0.94, 0.95, 0.95, 0.95, 0.94, 0.98, 1.08, 1.06];
  const n = fbm(rng, 3, 4);
  pixels(g, W, H, (d, i, x, y) => {
    let v = 228 * prof[x % 16] + (n(x / W, y / H) - 0.5) * 12 + (rng() - 0.5) * 6;
    if (y < 8 || y >= H - 8) v = 210 + (y === 0 || y === H - 8 ? 30 : 0) + (rng() - 0.5) * 6;
    d[i] = v; d[i + 1] = v; d[i + 2] = v - 3; d[i + 3] = 255;
  });
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(0, 8, W, 1.5); g.fillRect(0, H - 9.5, W, 1.5);
  // rust streaks
  for (let i = 0; i < 16; i++) { const x = R(rng, 0, W), y = rng() < 0.6 ? 9 : R(rng, 10, H - 30), l = R(rng, 10, 50); const gr = g.createLinearGradient(0, y, 0, y + l); gr.addColorStop(0, 'rgba(170,80,30,0.45)'); gr.addColorStop(1, 'rgba(170,80,30,0)'); g.fillStyle = gr; g.fillRect(x, y, R(rng, 1, 3.5), l); }
  for (let i = 0; i < 10; i++) { const x = R(rng, 0, W); const gr = g.createLinearGradient(0, H - 9, 0, H - 22); gr.addColorStop(0, 'rgba(150,70,25,0.5)'); gr.addColorStop(1, 'rgba(150,70,25,0)'); g.fillStyle = gr; g.fillRect(x, H - 22, R(rng, 3, 12), 13); }
  // stencil
  const { c, g: m } = makeCanvas(W, H);
  m.fillStyle = '#2a2a2a'; m.textAlign = 'left'; m.textBaseline = 'middle';
  fitFont(m, 'OCEANIC BOX CO.', 200, 30, 'Arial Black', 'bold'); m.fillText('OCEANIC BOX CO.', 16, 50);
  m.font = 'bold 11px Courier New'; m.fillText('OBXU 471982 3', 18, 78); m.fillText('MAX GROSS 30480 KG', 18, 92);
  m.font = 'bold 9px Courier New'; m.fillText('22G1  RUSTWATER LINES', 18, 106);
  m.globalCompositeOperation = 'destination-out'; for (let x = 12; x < W; x += 13) m.fillRect(x, 0, 1.2, 64);
  wear(c, rng, 0.55, 0.08, 8);
  g.globalAlpha = 0.78; g.drawImage(c, 0, 0); g.globalAlpha = 1;
  // corner castings hint
  for (const x of [0, W - 10]) for (const y of [0, H - 8]) { g.fillStyle = '#b8b8b2'; g.fillRect(x, y, 10, 8); g.fillStyle = '#555'; rrect(g, x + 3, y + 2, 4, 4, 1); g.fill(); }
}
function checkerFlag(g, x, y, w, h, cells, phase, dir = 1) {
  // waving checkered flag, columns offset by a sine
  const cw = w / cells, chh = h / Math.round(cells * h / w);
  const rows = Math.round(h / chh);
  for (let cx = 0; cx < cells; cx++) {
    const off = Math.sin(phase + cx * 0.7 * dir) * 5;
    for (let r = 0; r < rows; r++) { g.fillStyle = (cx + r) % 2 ? '#111' : '#ffffff'; g.fillRect(x + cx * cw, y + off + r * chh, cw + 0.6, chh + 0.6); }
    g.fillStyle = `rgba(0,0,0,${0.15 + 0.15 * Math.sin(phase + cx * 0.7 * dir + 1.2)})`; g.fillRect(x + cx * cw, y + off, cw + 0.6, h);
  }
}
function drawBanner(g, rng, W, H) {
  const gr = g.createLinearGradient(0, 0, W, 0); gr.addColorStop(0, '#ff1e8c'); gr.addColorStop(0.5, '#ff6a00'); gr.addColorStop(1, '#ff1e8c'); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,255,255,0.12)'; for (let x = -H; x < W; x += 36) { g.beginPath(); g.moveTo(x, H); g.lineTo(x + 16, H); g.lineTo(x + 16 + H, 0); g.lineTo(x + H, 0); g.fill(); }
  // halftone dots
  g.fillStyle = 'rgba(255,240,0,0.25)'; for (let y = 6; y < H; y += 10) for (let x = 6; x < W; x += 10) { const r = 1.8 * Math.abs(Math.sin(x * 0.01)); g.beginPath(); g.arc(x + (y % 20 ? 5 : 0), y, r, 0, TAU); g.fill(); }
  g.fillStyle = '#111'; g.fillRect(0, 0, W, 8); g.fillRect(0, H - 8, W, 8);
  for (let x = 0; x < W; x += 16) { g.fillStyle = (x / 16) % 2 ? '#ffffff' : '#111'; g.fillRect(x, 2, 8, 4); g.fillRect(x + 8, H - 6, 8, 4); }
  // flags
  for (const [fx, dir] of [[20, 1], [W - 150, -1]]) {
    g.fillStyle = '#d0d0d0'; g.fillRect(dir > 0 ? fx : fx + 128, 14, 5, 104);
    checkerFlag(g, dir > 0 ? fx + 5 : fx, 20, 124, 76, 10, dir > 0 ? 0 : 2, dir);
  }
  g.fillStyle = '#ffeb3b'; for (const x of [190, W - 190]) { starPath(g, x, 64, 22, 9); g.fill(); g.strokeStyle = '#111'; g.lineWidth = 3; g.stroke(); }
  g.save(); g.translate(W / 2, H / 2 + 4); g.transform(1, 0, -0.18, 1, 0, 0);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  fitFont(g, 'WRECKOPOLIS', 600, 104, 'Impact', 'bold');
  g.lineJoin = 'round';
  g.fillStyle = '#5b0a8a'; g.strokeStyle = '#5b0a8a'; g.lineWidth = 12; for (let k = 1; k <= 7; k++) { g.strokeText('WRECKOPOLIS', k, k); }
  g.strokeStyle = '#111'; g.lineWidth = 12; g.strokeText('WRECKOPOLIS', 0, 0);
  g.strokeStyle = '#ffffff'; g.lineWidth = 5; g.strokeText('WRECKOPOLIS', 0, 0);
  const tg = g.createLinearGradient(0, -44, 0, 44); tg.addColorStop(0, '#fff9a8'); tg.addColorStop(0.5, '#ffd600'); tg.addColorStop(0.52, '#ffb300'); tg.addColorStop(1, '#ff7a00'); g.fillStyle = tg; g.fillText('WRECKOPOLIS', 0, 0);
  g.restore();
}
const SPONSORS = [
  { t: 'FIZZ COLA', bg: '#e8102a', fg: '#ffffff', st: '#7a0010', f: 'Impact', icon: 'star', ic: '#ffeb3b' },
  { t: 'TURBO TIRES', bg: '#111111', fg: '#ffb300', st: '#ff3d00', f: 'Impact', icon: 'bolt', ic: '#ff6d00' },
  { t: 'ROCKET OIL', bg: '#00b8d4', fg: '#ffeb3b', st: '#111', f: 'Impact', icon: 'star', ic: '#ffffff' },
  { t: 'CRASHCO', bg: '#1565c0', fg: '#ffffff', st: '#0a2a6b', f: 'Arial Black', icon: 'heart', ic: '#ffeb3b' },
  { t: 'MAX VOLT', bg: '#7b1fff', fg: '#ffeb3b', st: '#111', f: 'Impact', icon: 'bolt', ic: '#ffeb3b' },
  { t: "BIG BOB'S", bg: '#ffd400', fg: '#e53935', st: '#111', f: 'Impact', icon: 'star', ic: '#1e88e5' },
  { t: 'DR. CHOMP', bg: '#2fe0b8', fg: '#ffffff', st: '#0b3d3a', f: 'Impact', icon: 'heart', ic: '#ff4f9a' },
  { t: 'WRECK TV', bg: '#ff2d8a', fg: '#ffffff', st: '#111', f: 'Arial Black', icon: 'tv', ic: '#111' },
];
function drawSponsors(g, rng, W, H) {
  SPONSORS.forEach((s, i) => {
    const x = i * 128;
    g.save(); g.translate(x, 0); g.beginPath(); g.rect(0, 0, 128, H); g.clip();
    g.fillStyle = s.bg; g.fillRect(0, 0, 128, H);
    const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, 'rgba(255,255,255,0.25)'); gr.addColorStop(0.5, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.15)'); g.fillStyle = gr; g.fillRect(0, 0, 128, H);
    drawIcon(g, s.icon, 16, H / 2, 20, s.ic, s.bg);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    fitFont(g, s.t, 92, 30, s.f, 'bold');
    outlinedText(g, s.t, 74, H / 2 + 1, { fill: s.fg, stroke: s.st, lw: 4 });
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(126, 0, 2, H);
    g.restore();
  });
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(0, 0, W, 2); g.fillRect(0, H - 2, W, 2);
}
function drawCloud(g, rng, W, H) {
  g.clearRect(0, 0, W, H);
  const { c, g: m } = makeCanvas(W, H);
  m.fillStyle = '#ffffff';
  m.beginPath(); m.ellipse(64, 82, 48, 18, 0, 0, TAU); m.fill();
  const puffs = [[34, 74, 20], [56, 58, 26], [82, 62, 22], [100, 76, 16], [70, 76, 22], [44, 84, 16], [90, 84, 14]];
  for (const [x, y, r] of puffs) { m.beginPath(); m.arc(x, y, r, 0, TAU); m.fill(); }
  m.globalCompositeOperation = 'source-atop';
  const sg = m.createLinearGradient(0, 40, 0, 100); sg.addColorStop(0, 'rgba(255,255,255,0)'); sg.addColorStop(0.55, 'rgba(225,232,245,0.5)'); sg.addColorStop(1, 'rgba(175,190,215,0.95)'); m.fillStyle = sg; m.fillRect(0, 0, W, H);
  m.fillStyle = 'rgba(255,255,255,0.8)'; for (const [x, y, r] of puffs.slice(0, 4)) { m.beginPath(); m.arc(x - r * 0.25, y - r * 0.3, r * 0.55, 0, TAU); m.fill(); }
  g.filter = 'blur(2.5px)'; g.drawImage(c, 0, 0); g.filter = 'none';
}
function drawWater(g, rng, W, H) {
  const n = fbm(rng, 3, 4);
  pixels(g, W, H, (d, i, x, y) => {
    const u = x / W, v = y / H;
    const w1 = Math.sin(TAU * (2 * u + v) + 1.4 * Math.sin(TAU * (u - 2 * v)));
    const w2 = Math.sin(TAU * (-u + 3 * v) + 1.2 * Math.sin(TAU * (3 * u + v) + 0.5));
    const w3 = Math.sin(TAU * (4 * u + 2 * v) + 0.9 * Math.sin(TAU * (-2 * u + 3 * v)));
    const ridge = Math.pow(Math.max(0, 1 - Math.abs(w1 + 0.8 * w2 + 0.5 * w3) * 0.9), 5);
    const t = n(u, v);
    let r = 24 + t * 40, gg = 176 + t * 50, b = 196 + t * 30;
    r += ridge * 170; gg += ridge * 70; b += ridge * 55;
    const sp = (rng() - 0.5) * 6;
    d[i] = r + sp; d[i + 1] = gg + sp; d[i + 2] = b + sp; d[i + 3] = 255;
  });
  const gl = []; for (let i = 0; i < 26; i++) gl.push([R(rng, 0, W), R(rng, 0, H), R(rng, 4, 10)]);
  wrapped(g, W, H, () => { g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 1.4; g.lineCap = 'round'; for (const [x, y, l] of gl) { g.beginPath(); g.moveTo(x - l, y); g.quadraticCurveTo(x, y - 2.5, x + l, y); g.stroke(); } });
}

// ---------------------------------------------------------------- registry
const REP = 'repeat', CLAMP = 'clamp';
const DEFS = {
  facade_office: { w: 256, h: 256, wrap: REP, draw: facadeOffice },
  facade_brick: { w: 256, h: 256, wrap: REP, draw: facadeBrick },
  facade_stucco: { w: 256, h: 256, wrap: REP, draw: facadeStucco },
  facade_concrete: { w: 256, h: 256, wrap: REP, draw: facadeConcrete },
  facade_panel: { w: 256, h: 256, wrap: REP, draw: facadePanel },
  facade_warehouse: { w: 256, h: 256, wrap: REP, draw: facadeWarehouse },
  facade_siding: { w: 256, h: 256, wrap: REP, draw: facadeSiding },
  garage_door: { w: 128, h: 128, wrap: REP, draw: garageDoor },
  storefront: { w: 512, h: 256, wrap: CLAMP, atlas: [4, 2], draw: drawStorefronts },
  signs: { w: 512, h: 512, wrap: CLAMP, atlas: [2, 8], draw: drawSigns },
  billboards: { w: 1024, h: 1024, wrap: CLAMP, atlas: [2, 4], draw: drawBillboards },
  graffiti: { w: 512, h: 512, wrap: CLAMP, atlas: [2, 4], draw: drawGraffiti },
  crowd: { w: 512, h: 128, wrap: 'repeatX', nearest: true, aniso: 1, draw: drawCrowd }, // aniso 1: distant grandstands read as a calm colourful blur instead of TV static
  road: { w: 256, h: 512, wrap: REP, draw: drawRoad },
  road_plain: { w: 256, h: 256, wrap: REP, draw: drawRoadPlain },
  road_dirt: { w: 256, h: 256, wrap: REP, draw: drawDirt },
  sidewalk: { w: 128, h: 128, wrap: REP, draw: drawSidewalk },
  crosswalk: { w: 256, h: 256, wrap: REP, draw: drawCrosswalk },
  checker: { w: 256, h: 64, wrap: REP, draw: drawChecker },
  terrain_detail: { w: 256, h: 256, wrap: REP, draw: drawTerrain },
  roof: { w: 128, h: 128, wrap: REP, draw: drawRoof },
  wood: { w: 128, h: 128, wrap: REP, draw: drawWood },
  hazard: { w: 128, h: 128, wrap: REP, draw: drawHazard },
  container: { w: 256, h: 128, wrap: REP, draw: drawContainer },
  banner: { w: 1024, h: 128, wrap: CLAMP, draw: drawBanner },
  sponsors: { w: 1024, h: 64, wrap: 'repeatX', draw: drawSponsors },
  cloud: { w: 128, h: 128, wrap: CLAMP, draw: drawCloud },
  water: { w: 256, h: 256, wrap: REP, draw: drawWater },
};
export const TEXTURE_NAMES = Object.keys(DEFS);

const cache = new Map();
function finishTexture(c, name, def = {}) {
  const t = new THREE.CanvasTexture(c);
  t.name = name;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = def.aniso ?? 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = def.nearest ? THREE.NearestFilter : THREE.LinearFilter;
  const rep = THREE.RepeatWrapping, cl = THREE.ClampToEdgeWrapping;
  t.wrapS = def.wrap === REP || def.wrap === 'repeatX' ? rep : cl;
  t.wrapT = def.wrap === REP ? rep : cl;
  t.needsUpdate = true;
  return t;
}
function fallback() {
  let t = cache.get('__fallback__');
  if (!t) {
    const { c, g } = makeCanvas(1, 1); g.fillStyle = '#ff40c0'; g.fillRect(0, 0, 1, 1);
    t = finishTexture(c, '__fallback__', { wrap: REP }); cache.set('__fallback__', t);
  }
  return t;
}
export function getTex(name) {
  const hit = cache.get(name);
  if (hit) return hit;
  const def = DEFS[name];
  if (!def) { console.warn(`[textures] unknown texture "${name}"`); return fallback(); }
  const { c, g } = makeCanvas(def.w, def.h);
  try { def.draw(g, mulberry32(hashStr(name) ^ 0x9e3779b9), def.w, def.h); }
  catch (e) { console.error(`[textures] failed drawing "${name}"`, e); }
  const t = finishTexture(c, name, def);
  cache.set(name, t);
  return t;
}
export function disposeTextures() { for (const t of cache.values()) t.dispose(); cache.clear(); }
export function atlasCount(name) { const a = DEFS[name]?.atlas; return a ? a[0] * a[1] : 1; }
export function atlasUV(name, index) {
  const def = DEFS[name];
  const a = def?.atlas || [1, 1];
  const n = a[0] * a[1];
  const i = (((Math.floor(index) || 0) % n) + n) % n;
  const col = i % a[0], row = Math.floor(i / a[0]);
  // half-texel inset so bilinear filtering never samples the neighbouring cell
  const iu = def ? 0.5 / def.w : 0, iv = def ? 0.5 / def.h : 0;
  return { u0: col / a[0] + iu, u1: (col + 1) / a[0] - iu, v0: 1 - (row + 1) / a[1] + iv, v1: 1 - row / a[1] - iv };
}
export function makeLabelTexture(text, { w = 256, h = 64, fg = '#fff', bg = null, font = 'bold 48px Impact', stroke = null, strokeWidth = 0 } = {}) {
  const { c, g } = makeCanvas(w, h);
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, h); }
  g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
  const tw = g.measureText(text).width, maxW = w - 8 - strokeWidth * 2;
  if (tw > maxW) { const m = font.match(/(\d+(?:\.\d+)?)px/); if (m) { const s = Math.max(6, (parseFloat(m[1]) * maxW) / tw); g.font = font.replace(m[0], `${s.toFixed(1)}px`); } }
  g.lineJoin = 'round';
  if (stroke && strokeWidth > 0) { g.strokeStyle = stroke; g.lineWidth = strokeWidth; g.strokeText(text, w / 2, h / 2); }
  g.fillStyle = fg; g.fillText(text, w / 2, h / 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
