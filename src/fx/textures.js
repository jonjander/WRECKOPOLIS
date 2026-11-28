// Procedural FX textures (owned by FX). Everything is painted once into canvases at startup and cached
// at module level (the canvases are reused by every FX instance; each FX creates/disposes its own
// THREE textures from them).
//
// Particle atlas: 8 x 6 cells of 128 px (1024 x 768). Frames are greyscale+alpha (tinted in the shader)
// unless noted. Frame ids are exported as F.*.
import * as THREE from 'three';

export const ATLAS_COLS = 8, ATLAS_ROWS = 6, CELL = 128;

export const F = {
  SMOKE0: 0, SMOKE1: 1, SMOKE2: 2, SMOKE3: 3, DUST: 4, GLOW: 5, RING: 6, FLASH: 7,
  FIRE0: 8, FIRE1: 9, FIRE2: 10, FIRE3: 11, SPARK: 12, EMBER: 13, FLAME: 14, STAR: 15,
  CHUNK0: 16, CHUNK1: 17, SPLINTER0: 18, SPLINTER1: 19, LEAF: 20, PAPER: 21, GLASS: 22, DROP: 23,
  BLOOD0: 24, BLOOD1: 25, BLOOD2: 26, CONFETTI: 27, PLASTIC: 28, SPLAT: 29, SCORCH: 30, BLOODDECAL: 31,
  // cartoon extras (colors baked in: use white tint)
  COMIC: 32, NUT: 33, GEAR: 34, SPRING: 35, BOLT: 36, TIRE: 37, TOOTH: 38, OILDECAL: 39,
};

// ------------------------------------------------------------------ noise helpers
function makeNoise(seed) {
  const perm = new Uint8Array(512);
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const val = new Float32Array(256);
  for (let i = 0; i < 256; i++) val[i] = rnd();
  const fade = (t) => t * t * (3 - 2 * t);
  // periodic value noise (period = per) so frames tile nicely when needed
  function noise(x, y, per = 256) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const x0 = ((xi % per) + per) % per & 255, y0 = ((yi % per) + per) % per & 255;
    const x1 = (((xi + 1) % per) + per) % per & 255, y1 = (((yi + 1) % per) + per) % per & 255;
    const a = val[perm[x0 + perm[y0]]], b = val[perm[x1 + perm[y0]]];
    const c = val[perm[x0 + perm[y1]]], d = val[perm[x1 + perm[y1]]];
    const u = fade(xf), v = fade(yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbm(x, y, oct = 5) {
    let sum = 0, amp = 0.5, f = 1, norm = 0;
    for (let i = 0; i < oct; i++) { sum += amp * noise(x * f, y * f); norm += amp; amp *= 0.5; f *= 2.03; }
    return sum / norm;
  }
  return { noise, fbm, rnd };
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Paint a cell pixel-by-pixel. fn(u, v) -> [lum 0..1, alpha 0..1] where u,v in -1..1 (v up). */
function paintCell(ctx, col, row, fn) {
  const img = ctx.createImageData(CELL, CELL);
  const d = img.data;
  const out = [0, 0, 0, 0];
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const u = (x + 0.5) / CELL * 2 - 1, v = 1 - (y + 0.5) / CELL * 2;
      out[0] = 1; out[1] = 1; out[2] = 1; out[3] = 0;
      fn(u, v, out);
      const i = (y * CELL + x) * 4;
      d[i] = clamp01(out[0]) * 255; d[i + 1] = clamp01(out[1]) * 255; d[i + 2] = clamp01(out[2]) * 255; d[i + 3] = clamp01(out[3]) * 255;
    }
  }
  ctx.putImageData(img, col * CELL, row * CELL);
}

function cellCtx(ctx, f) {
  const col = f % ATLAS_COLS, row = Math.floor(f / ATLAS_COLS);
  ctx.save();
  ctx.beginPath(); ctx.rect(col * CELL, row * CELL, CELL, CELL); ctx.clip();
  ctx.translate(col * CELL + CELL / 2, row * CELL + CELL / 2);
  return ctx;
}

// ------------------------------------------------------------------ frames
function smokeFrame(ctx, f, seed, soft = false) {
  const N = makeNoise(seed);
  const col = f % ATLAS_COLS, row = Math.floor(f / ATLAS_COLS);
  // a puff = union of a few overlapping lumps -> cauliflower silhouette
  const lumps = [];
  const nl = soft ? 3 : 6;
  for (let i = 0; i < nl; i++) {
    const a = N.rnd() * Math.PI * 2, r = (soft ? 0.15 : 0.32) * Math.sqrt(N.rnd());
    lumps.push([Math.cos(a) * r, Math.sin(a) * r, (soft ? 0.62 : 0.42) + N.rnd() * 0.18]);
  }
  paintCell(ctx, col, row, (u, v, o) => {
    let dens = 0, shade = 0;
    for (const [lx, ly, lr] of lumps) {
      const dx = u - lx, dy = v - ly;
      const d = Math.sqrt(dx * dx + dy * dy) / lr;
      if (d < 1.4) {
        const w = Math.max(0, 1 - d * d);
        dens = Math.max(dens, w);
        // ball-lit shading: brighter toward upper-left of each lump
        const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, d * d)));
        shade = Math.max(shade, w * (0.55 + 0.45 * clamp01((-dx * 0.5 + dy * 0.8) / lr + nz * 0.6)));
      }
    }
    const n = N.fbm(u * 3.1 + 7, v * 3.1 + 3, 5);
    const n2 = N.fbm(u * 7.3 + 1, v * 7.3 + 9, 3);
    let a = smooth(0.02, soft ? 0.85 : 0.7, dens * (0.7 + 0.55 * n));
    const edge = 1 - smooth(0.82, 1.0, Math.sqrt(u * u + v * v));
    a *= edge * (soft ? 0.8 : 1);
    const lum = soft ? 0.86 + 0.14 * n2 : 0.6 + 0.3 * shade + 0.2 * (n2 - 0.5);
    o[0] = o[1] = o[2] = lum; o[3] = a;
  });
}

function fireFrame(ctx, f, seed) {
  const N = makeNoise(seed);
  const col = f % ATLAS_COLS, row = Math.floor(f / ATLAS_COLS);
  paintCell(ctx, col, row, (u, v, o) => {
    const r = Math.sqrt(u * u + v * v);
    const n = N.fbm(u * 2.6 + 11, v * 2.6 - 4, 5);
    const n2 = N.fbm(u * 6.0 + 3, v * 6.0 + 1, 4);
    // turbulent ball with licking tongues
    const ang = Math.atan2(v, u);
    const tongue = 0.12 * Math.sin(ang * 5 + n * 6) + 0.18 * (n - 0.5);
    const rr = r - tongue;
    const core = 1 - smooth(0.0, 0.85, rr);
    const a = smooth(0.0, 0.35, core) * (0.7 + 0.5 * n2);
    const lum = 0.35 + 0.65 * Math.pow(core, 0.7) * (0.75 + 0.5 * n2);
    o[0] = o[1] = o[2] = lum; o[3] = clamp01(a) * (1 - smooth(0.85, 1, r));
  });
}

function radialFrame(ctx, f, fn) {
  const col = f % ATLAS_COLS, row = Math.floor(f / ATLAS_COLS);
  paintCell(ctx, col, row, (u, v, o) => fn(Math.sqrt(u * u + v * v), u, v, o));
}

function drawPoly(c, pts, fill, stroke, lw = 3) {
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.lineWidth = lw; c.strokeStyle = stroke; c.lineJoin = 'round'; c.stroke(); }
}

function paintAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_COLS * CELL; canvas.height = ATLAS_ROWS * CELL;
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  smokeFrame(ctx, F.SMOKE0, 11); smokeFrame(ctx, F.SMOKE1, 29); smokeFrame(ctx, F.SMOKE2, 47); smokeFrame(ctx, F.SMOKE3, 83);
  smokeFrame(ctx, F.DUST, 131, true);
  radialFrame(ctx, F.GLOW, (r, u, v, o) => { const a = Math.pow(clamp01(1 - r), 2.2); o[0] = o[1] = o[2] = 1; o[3] = a; });
  radialFrame(ctx, F.RING, (r, u, v, o) => {
    // shockwave ring: sharp outer edge, soft inner trail
    const outer = 1 - smooth(0.9, 0.97, r);
    const inner = smooth(0.45, 0.9, r);
    o[0] = o[1] = o[2] = 1; o[3] = outer * inner * inner;
  });
  radialFrame(ctx, F.FLASH, (r, u, v, o) => {
    const au = Math.abs(u), av = Math.abs(v);
    const streak = Math.max(Math.exp(-av * 26) * (1 - au), Math.exp(-au * 26) * (1 - av));
    const diag = Math.exp(-Math.abs(au - av) * 18) * clamp01(1 - r * 1.3) * 0.45;
    const core = Math.pow(clamp01(1 - r * 1.6), 2.5);
    o[0] = o[1] = o[2] = 1; o[3] = clamp01(streak + diag + core);
  });
  fireFrame(ctx, F.FIRE0, 7); fireFrame(ctx, F.FIRE1, 19); fireFrame(ctx, F.FIRE2, 37); fireFrame(ctx, F.FIRE3, 61);
  radialFrame(ctx, F.SPARK, (r, u, v, o) => {
    // horizontal hot streak (stretched along velocity in the shader): white core, soft glow
    const ex = Math.abs(u), ey = Math.abs(v);
    const body = Math.exp(-ey * ey * 60) * (1 - smooth(0.55, 1.0, ex));
    const core = Math.exp(-ey * ey * 400) * (1 - smooth(0.3, 0.9, ex));
    o[0] = o[1] = o[2] = 0.75 + 0.25 * core; o[3] = clamp01(body * 0.8 + core);
  });
  radialFrame(ctx, F.EMBER, (r, u, v, o) => { const a = Math.exp(-r * r * 9) + Math.exp(-r * r * 60); o[0] = o[1] = o[2] = 1; o[3] = clamp01(a); });
  radialFrame(ctx, F.FLAME, (r, u, v, o) => {
    // teardrop flame: thick round head at +x... tail toward -x
    const x = (u + 1) * 0.5; // 0 tail .. 1 head
    const width = 0.55 * Math.pow(clamp01(x), 0.55) * (1 - smooth(0.82, 1.0, x));
    const d = Math.abs(v) / Math.max(0.001, width);
    const a = (1 - smooth(0.5, 1.0, d)) * smooth(0.0, 0.25, x);
    const core = (1 - smooth(0.0, 0.5, d)) * smooth(0.35, 0.8, x);
    o[0] = o[1] = o[2] = 0.55 + 0.45 * core; o[3] = clamp01(a);
  });
  // cartoon star (yellow fill + dark outline, tinted in shader)
  {
    const c = cellCtx(ctx, F.STAR);
    const pts = [];
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5; const rr = i % 2 ? 22 : 54; pts.push([Math.cos(a) * rr, Math.sin(a) * rr + 4]); }
    drawPoly(c, pts, '#ffffff', '#3a3a3a', 8);
    c.beginPath(); c.arc(-14, -10, 7, 0, Math.PI * 2); c.fillStyle = 'rgba(255,255,255,1)'; c.fill();
    c.restore();
  }
  // debris chunks: irregular shaded polygons
  for (const [f, seed] of [[F.CHUNK0, 3], [F.CHUNK1, 9]]) {
    const N = makeNoise(seed);
    const c = cellCtx(ctx, f);
    const pts = [];
    const n = 6 + Math.floor(N.rnd() * 3);
    for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2 + N.rnd() * 0.4; const rr = 30 + N.rnd() * 26; pts.push([Math.cos(a) * rr, Math.sin(a) * rr]); }
    drawPoly(c, pts, '#9a9a9a', '#3c3c3c', 5);
    // facet highlight
    c.beginPath(); c.moveTo(pts[0][0] * 0.8, pts[0][1] * 0.8); c.lineTo(pts[1][0] * 0.8, pts[1][1] * 0.8); c.lineTo(0, 0); c.closePath();
    c.fillStyle = '#d8d8d8'; c.fill();
    c.beginPath(); c.moveTo(pts[3][0] * 0.85, pts[3][1] * 0.85); c.lineTo(pts[4][0] * 0.85, pts[4][1] * 0.85); c.lineTo(0, 0); c.closePath();
    c.fillStyle = '#6a6a6a'; c.fill();
    c.restore();
  }
  // wood splinters: long jagged shards with grain lines (tint brown/yellow)
  for (const [f, seed] of [[F.SPLINTER0, 5], [F.SPLINTER1, 13]]) {
    const N = makeNoise(seed);
    const c = cellCtx(ctx, f);
    c.rotate(-0.5 + N.rnd());
    const L = 50 + N.rnd() * 8, W = 10 + N.rnd() * 6;
    const pts = [[-L, -W * 0.3], [-L * 0.5, -W], [L * 0.6, -W * 0.8], [L, -W * 0.1], [L * 0.75, W * 0.4], [L * 0.2, W], [-L * 0.7, W * 0.7]];
    drawPoly(c, pts, '#e8e8e8', '#5a5a5a', 4);
    c.strokeStyle = 'rgba(120,120,120,0.9)'; c.lineWidth = 2;
    for (let i = -2; i <= 2; i++) { c.beginPath(); c.moveTo(-L * 0.8, i * W * 0.3); c.lineTo(L * 0.8, i * W * 0.25 + (N.rnd() - 0.5) * 4); c.stroke(); }
    c.restore();
  }
  // leaf
  {
    const c = cellCtx(ctx, F.LEAF);
    c.rotate(0.6);
    c.beginPath(); c.moveTo(-52, 0); c.quadraticCurveTo(-10, -38, 50, 0); c.quadraticCurveTo(-10, 38, -52, 0); c.closePath();
    c.fillStyle = '#e0e0e0'; c.fill(); c.lineWidth = 4; c.strokeStyle = '#707070'; c.stroke();
    c.beginPath(); c.moveTo(-52, 0); c.lineTo(46, 0); c.lineWidth = 3; c.stroke();
    for (let i = -3; i <= 3; i++) { if (!i) continue; c.beginPath(); c.moveTo(i * 10, 0); c.lineTo(i * 10 + 12, i > 0 ? 18 : -18); c.lineWidth = 2; c.stroke(); }
    c.restore();
  }
  // paper sheet with text lines
  {
    const c = cellCtx(ctx, F.PAPER);
    c.rotate(0.15);
    drawPoly(c, [[-38, -48], [30, -48], [40, -38], [38, 48], [-38, 46]], '#ffffff', '#8a8a8a', 3);
    c.fillStyle = '#9a9a9a';
    for (let i = 0; i < 8; i++) c.fillRect(-28, -36 + i * 10, 40 + ((i * 37) % 17), 4);
    c.restore();
  }
  // glass shard: bright facets with sparkle
  {
    const c = cellCtx(ctx, F.GLASS);
    drawPoly(c, [[-12, -56], [34, -20], [18, 50], [-30, 26], [-40, -10]], 'rgba(255,255,255,0.55)', 'rgba(255,255,255,1)', 4);
    drawPoly(c, [[-12, -56], [34, -20], [0, 0]], 'rgba(255,255,255,0.95)');
    drawPoly(c, [[-30, 26], [-40, -10], [0, 0]], 'rgba(255,255,255,0.25)');
    c.restore();
  }
  // droplet
  radialFrame(ctx, F.DROP, (r, u, v, o) => {
    const d = Math.sqrt(u * u + (v + 0.15) * (v + 0.15) * 1.0) / 0.55;
    const a = 1 - smooth(0.85, 1.0, d);
    const hl = Math.exp(-((u + 0.18) ** 2 + (v - 0.05) ** 2) * 60);
    o[0] = o[1] = o[2] = clamp01(0.65 + 0.35 * (1 - d) + hl); o[3] = a * 0.95;
  });
  // blood blobs (cartoony: glossy round blobs with satellites)
  for (const [f, seed] of [[F.BLOOD0, 17], [F.BLOOD1, 23], [F.BLOOD2, 31]]) {
    const N = makeNoise(seed);
    const col = f % ATLAS_COLS, row = Math.floor(f / ATLAS_COLS);
    const blobs = [[0, 0, 0.5]];
    for (let i = 0; i < 4; i++) { const a = N.rnd() * 6.28, rr = 0.45 + N.rnd() * 0.3; blobs.push([Math.cos(a) * rr, Math.sin(a) * rr, 0.1 + N.rnd() * 0.14]); }
    paintCell(ctx, col, row, (u, v, o) => {
      let fld = 0;
      for (const [bx, by, br] of blobs) { const dx = u - bx, dy = v - by; fld += (br * br) / (dx * dx + dy * dy + 1e-4); }
      const a = smooth(0.9, 1.1, fld);
      const hl = Math.exp(-((u + 0.15) ** 2 + (v - 0.18) ** 2) * 30) * 0.6;
      o[0] = o[1] = o[2] = clamp01(0.75 + hl); o[3] = a;
    });
  }
  // confetti: white rectangle with a fold shade
  {
    const c = cellCtx(ctx, F.CONFETTI);
    c.fillStyle = '#ffffff'; c.fillRect(-26, -40, 52, 80);
    c.fillStyle = '#c8c8c8'; c.fillRect(0, -40, 26, 80);
    c.restore();
  }
  // plastic bits: rounded chunk with gloss
  {
    const c = cellCtx(ctx, F.PLASTIC);
    drawPoly(c, [[-40, -20], [-10, -44], [36, -26], [44, 18], [6, 42], [-38, 22]], '#d0d0d0', '#555555', 5);
    c.beginPath(); c.ellipse(-8, -14, 16, 7, -0.5, 0, Math.PI * 2); c.fillStyle = '#ffffff'; c.fill();
    c.restore();
  }
  // juicy splat (fruit / paint): star-burst blob
  {
    const N = makeNoise(41);
    const col = F.SPLAT % ATLAS_COLS, row = Math.floor(F.SPLAT / ATLAS_COLS);
    paintCell(ctx, col, row, (u, v, o) => {
      const r = Math.sqrt(u * u + v * v), ang = Math.atan2(v, u);
      const spikes = 0.52 + 0.22 * Math.pow(Math.abs(Math.sin(ang * 4.5 + 0.7)), 6) + 0.08 * N.noise(ang * 3 + 10, 1);
      const a = 1 - smooth(spikes - 0.05, spikes + 0.02, r);
      o[0] = o[1] = o[2] = 0.8 + 0.2 * (1 - r); o[3] = a;
    });
  }
  // scorch decal: dark burnt blast pattern with radial streaks
  {
    const N = makeNoise(53);
    const col = F.SCORCH % ATLAS_COLS, row = Math.floor(F.SCORCH / ATLAS_COLS);
    paintCell(ctx, col, row, (u, v, o) => {
      const r = Math.sqrt(u * u + v * v), ang = Math.atan2(v, u);
      const streak = 0.75 + 0.25 * N.noise(ang * 9 + 50, 0.5);
      const n = N.fbm(u * 4 + 2, v * 4 + 5, 4);
      const a = (1 - smooth(0.3 * streak, 0.95 * streak, r)) * (0.65 + 0.5 * n);
      o[0] = o[1] = o[2] = 0.05 + 0.1 * n; o[3] = clamp01(a);
    });
  }
  // blood decal: big splat + droplets
  {
    const N = makeNoise(67);
    const col = F.BLOODDECAL % ATLAS_COLS, row = Math.floor(F.BLOODDECAL / ATLAS_COLS);
    const drops = [];
    for (let i = 0; i < 9; i++) { const a = N.rnd() * 6.28, rr = 0.5 + N.rnd() * 0.4; drops.push([Math.cos(a) * rr, Math.sin(a) * rr, 0.04 + N.rnd() * 0.07]); }
    paintCell(ctx, col, row, (u, v, o) => {
      const r = Math.sqrt(u * u + v * v), ang = Math.atan2(v, u);
      const edge = 0.42 + 0.1 * N.noise(ang * 2.5 + 20, 3) + 0.08 * Math.pow(Math.abs(Math.sin(ang * 3.5)), 8);
      let a = 1 - smooth(edge - 0.03, edge + 0.01, r);
      for (const [dx, dy, dr] of drops) { const d = Math.hypot(u - dx, v - dy); if (d < dr) a = 1; }
      o[0] = o[1] = o[2] = 0.7 + 0.3 * N.fbm(u * 5, v * 5, 3); o[3] = a;
    });
  }
  // ---- cartoon extras (baked colors) ----
  // comic "POW" burst: spiky yellow star with orange core, red + dark outline
  {
    const c = cellCtx(ctx, F.COMIC);
    const spikes = (r0, r1, n, jitter) => { const pts = []; for (let i = 0; i < n * 2; i++) { const a = i / (n * 2) * Math.PI * 2 + 0.2; const rr = (i % 2 ? r0 : r1) * (1 + (((i * 37) % 7) / 7 - 0.5) * jitter); pts.push([Math.cos(a) * rr, Math.sin(a) * rr]); } return pts; };
    drawPoly(c, spikes(28, 50, 11, 0.3), '#ffe14d', '#1a1a1a', 7);
    drawPoly(c, spikes(15, 30, 9, 0.3), '#ff8a1c', null);
    drawPoly(c, spikes(8, 18, 7, 0.2), '#fff6c8', null);
    c.restore();
  }
  // hex nut
  {
    const c = cellCtx(ctx, F.NUT);
    const pts = []; for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; pts.push([Math.cos(a) * 46, Math.sin(a) * 46]); }
    drawPoly(c, pts, '#b8bcc4', '#2a2a2e', 6);
    c.beginPath(); c.arc(0, 0, 18, 0, Math.PI * 2); c.fillStyle = '#4a4c52'; c.fill(); c.lineWidth = 4; c.strokeStyle = '#2a2a2e'; c.stroke();
    c.beginPath(); c.moveTo(-30, -26); c.lineTo(0, -40); c.lineWidth = 6; c.strokeStyle = '#ffffff'; c.stroke();
    c.restore();
  }
  // gear
  {
    const c = cellCtx(ctx, F.GEAR);
    const pts = []; const n = 10;
    for (let i = 0; i < n * 4; i++) { const a = i / (n * 4) * Math.PI * 2; const rr = (i % 4 < 2) ? 52 : 38; pts.push([Math.cos(a) * rr, Math.sin(a) * rr]); }
    drawPoly(c, pts, '#d8a838', '#3a2a10', 5);
    c.beginPath(); c.arc(0, 0, 14, 0, Math.PI * 2); c.fillStyle = '#3a2a10'; c.fill();
    c.beginPath(); c.arc(0, 0, 28, Math.PI * 1.1, Math.PI * 1.6); c.lineWidth = 5; c.strokeStyle = '#fff2b0'; c.stroke();
    c.restore();
  }
  // coil spring
  {
    const c = cellCtx(ctx, F.SPRING);
    c.rotate(-0.6);
    c.lineCap = 'round';
    for (const [w, col] of [[14, '#2a2a2e'], [8, '#c8ccd4']]) {
      c.beginPath();
      for (let i = 0; i <= 60; i++) { const t = i / 60; const x = -50 + t * 100; const y = Math.sin(t * Math.PI * 12) * 22; if (!i) c.moveTo(x, y); else c.lineTo(x, y); }
      c.lineWidth = w; c.strokeStyle = col; c.stroke();
    }
    c.restore();
  }
  // bolt
  {
    const c = cellCtx(ctx, F.BOLT);
    c.rotate(0.7);
    drawPoly(c, [[-12, -50], [12, -50], [12, 36], [-12, 36]], '#b8bcc4', '#2a2a2e', 5);
    c.strokeStyle = '#6a6c72'; c.lineWidth = 3;
    for (let y = -40; y < 30; y += 9) { c.beginPath(); c.moveTo(-12, y); c.lineTo(12, y + 5); c.stroke(); }
    drawPoly(c, [[-26, 30], [26, 30], [26, 52], [-26, 52]], '#c8ccd4', '#2a2a2e', 5);
    c.restore();
  }
  // tire chunk (rubber)
  {
    const c = cellCtx(ctx, F.TIRE);
    drawPoly(c, [[-46, -18], [-20, -40], [30, -36], [48, -6], [36, 30], [-10, 40], [-44, 18]], '#2c2c30', '#0e0e10', 5);
    c.fillStyle = '#4a4a50';
    for (let i = -2; i <= 2; i++) c.fillRect(i * 16 - 5, -26, 9, 52);
    c.restore();
  }
  // cartoon tooth
  {
    const c = cellCtx(ctx, F.TOOTH);
    c.beginPath();
    c.moveTo(-34, -30); c.quadraticCurveTo(0, -52, 34, -30); c.quadraticCurveTo(40, 0, 26, 22);
    c.quadraticCurveTo(20, 50, 10, 48); c.quadraticCurveTo(4, 20, 0, 18); c.quadraticCurveTo(-4, 20, -10, 48);
    c.quadraticCurveTo(-20, 50, -26, 22); c.quadraticCurveTo(-40, 0, -34, -30); c.closePath();
    c.fillStyle = '#fffdf0'; c.fill(); c.lineWidth = 6; c.strokeStyle = '#2a2a2a'; c.stroke();
    c.beginPath(); c.ellipse(-14, -24, 9, 5, -0.4, 0, Math.PI * 2); c.fillStyle = '#ffffff'; c.fill();
    c.restore();
  }
  // oil / scorch-lite decal (dark glossy puddle)
  {
    const N = makeNoise(71);
    const col = F.OILDECAL % ATLAS_COLS, row = Math.floor(F.OILDECAL / ATLAS_COLS);
    paintCell(ctx, col, row, (u, v, o) => {
      const r = Math.sqrt(u * u + v * v), ang = Math.atan2(v, u);
      const edge = 0.55 + 0.18 * N.noise(ang * 2 + 4, 2) + 0.1 * N.noise(ang * 5 + 9, 7);
      const a = 1 - smooth(edge - 0.06, edge, r);
      const hl = Math.exp(-((u + 0.2) ** 2 + (v - 0.15) ** 2) * 14) * 0.5;
      o[0] = o[1] = o[2] = 0.06 + hl; o[3] = a * 0.9;
    });
  }
  return canvas;
}

function paintSkid() {
  // tread pattern strip: u across the tire (0..1), v along (repeats)
  const c = document.createElement('canvas');
  c.width = 32; c.height = 64;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(32, 64);
  const N = makeNoise(99);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 32; x++) {
      const u = x / 31;
      const edge = smooth(0.0, 0.18, u) * smooth(1.0, 0.82, u);
      const tread = 0.72 + 0.28 * (((Math.floor(y / 4) + (u > 0.5 ? 1 : 0)) % 2) ? 1 : 0.4);
      const n = 0.75 + 0.25 * N.noise(x * 0.5, y * 0.5, 32);
      const i = (y * 32 + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = clamp01(edge * tread * n) * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

let _atlasCanvas = null, _skidCanvas = null;

/** Create a new THREE texture for the particle atlas (caller disposes it). */
export function createAtlasTexture() {
  if (!_atlasCanvas) _atlasCanvas = paintAtlas();
  const t = new THREE.CanvasTexture(_atlasCanvas);
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace; // greyscale masks, used as linear multipliers
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.premultiplyAlpha = false;
  t.needsUpdate = true;
  return t;
}

export function createSkidTexture() {
  if (!_skidCanvas) _skidCanvas = paintSkid();
  const t = new THREE.CanvasTexture(_skidCanvas);
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** Debug: the raw atlas canvas (e.g. to dump it to a PNG). */
export function getAtlasCanvas() { if (!_atlasCanvas) _atlasCanvas = paintAtlas(); return _atlasCanvas; }
