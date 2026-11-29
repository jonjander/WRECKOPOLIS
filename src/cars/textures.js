// Procedural canvas textures for cars (owned by CARS): livery atlas (paint + decals + panel lines),
// grilles, license plates, light flares, cracked glass. Everything is cached by key and shared.
import * as THREE from 'three';

const cache = new Map();
function cached(key, make) {
  let t = cache.get(key);
  if (!t) { t = make(); cache.set(key, t); }
  return t;
}
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function tex(c, { nearest = false, srgb = true, repeat = false } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (nearest) { t.magFilter = THREE.NearestFilter; }
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.needsUpdate = true;
  return t;
}

function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function seededRand(seed) { let s = (typeof seed === 'number' ? seed : hash(String(seed))) || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; }; }
function lum(hex) { const c = new THREE.Color(hex); return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b; }
function shade(hex, k) { const c = new THREE.Color(hex); c.multiplyScalar(k); return '#' + c.getHexString(); }

// Livery atlas: side L/R, top T, caps C (front 0-256 / rear 256-512) + a detail strip D (y 512-640) with flat texels
// (white, paint, dark) and small pictures shared by the merged car mesh: grille, plate, louver, gauges, seat fabric,
// model badge, vent mesh. One texture per car = the whole opaque car is ONE material / ONE draw call.
export const ATLAS = { W: 512, H: 640, L: [0, 140], R: [140, 280], T: [280, 440], C: [440, 512], D: [512, 640] };
const DR = {
  white: [2, 514, 30, 542], paint: [2, 546, 30, 574], dark: [2, 578, 30, 606],
  grille: [34, 514, 162, 578], plate: [166, 514, 294, 578], louver: [298, 514, 362, 578], gauges: [366, 514, 462, 562],
  seat: [466, 514, 510, 558], badge: [34, 582, 162, 614], vent: [166, 582, 230, 614],
};
/** uv of the detail strip: flat texels -> [u, v]; pictures -> [u0, v0(bottom), u1, v1(top)] (1 px inset). */
export const DETAIL_UV = {};
for (const k in DR) {
  const [x0, y0, x1, y1] = DR[k];
  if (k === 'white' || k === 'paint' || k === 'dark') DETAIL_UV[k] = [(x0 + x1) / 2 / ATLAS.W, 1 - (y0 + y1) / 2 / ATLAS.H];
  else DETAIL_UV[k] = [(x0 + 1) / ATLAS.W, 1 - (y1 - 1) / ATLAS.H, (x1 - 1) / ATLAS.W, 1 - (y0 + 1) / ATLAS.H];
}

// ---------------------------------------------------------------- sponsors (original, humorous 90s brands)
const SPONSORS = [
  { t: 'GUZZOLINE', bg: '#ffd21a', fg: '#d0161b', font: 'italic 900', em: 'drop' },
  { t: 'KRAKK COLA', bg: '#d0161b', fg: '#ffffff', font: 'italic 900', em: 'wave' },
  { t: "RUSTY'S TIRES", bg: '#1a1a1a', fg: '#ff8a1a', font: '900', em: 'tire' },
  { t: 'MEGA BURGER', bg: '#ff8a1a', fg: '#5a2a0a', font: '900', em: 'star' },
  { t: 'TURBO WAX', bg: '#1e5fd4', fg: '#ffffff', font: 'italic 900', em: 'bolt' },
  { t: 'SKULLCRUSH', bg: '#141414', fg: '#b8f21a', font: '900', em: 'skull' },
  { t: 'DYNAMO PLUGS', bg: '#ffffff', fg: '#1e3fae', font: 'italic 900', em: 'bolt' },
  { t: 'LUCKY DUCK INS.', bg: '#ffe23a', fg: '#111111', font: '900', em: 'star' },
  { t: 'HOT ROD HAIRSPRAY', bg: '#ff4fa3', fg: '#111111', font: 'italic 900', em: 'wave' },
  { t: 'BONEYARD PARTS', bg: '#9aa4ad', fg: '#ffffff', font: '900', em: 'skull' },
  { t: 'NITRO-NUTS', bg: '#18c4c4', fg: '#111111', font: 'italic 900', em: 'drop' },
  { t: 'CHUG ENERGY', bg: '#8a1fd4', fg: '#ffe23a', font: 'italic 900', em: 'bolt' },
];
export function sponsorList() { return SPONSORS; }

function emblem(g, kind, x, y, s, color) {
  g.save(); g.fillStyle = color; g.strokeStyle = color; g.lineWidth = s * 0.15;
  g.beginPath();
  if (kind === 'drop') { g.moveTo(x, y - s); g.quadraticCurveTo(x + s, y + s * 0.2, x, y + s * 0.7); g.quadraticCurveTo(x - s, y + s * 0.2, x, y - s); g.fill(); }
  else if (kind === 'star') { for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? s * 0.45 : s; g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } g.closePath(); g.fill(); }
  else if (kind === 'bolt') { g.moveTo(x + s * 0.3, y - s); g.lineTo(x - s * 0.5, y + s * 0.1); g.lineTo(x, y + s * 0.1); g.lineTo(x - s * 0.3, y + s); g.lineTo(x + s * 0.5, y - s * 0.15); g.lineTo(x, y - s * 0.15); g.closePath(); g.fill(); }
  else if (kind === 'tire') { g.arc(x, y, s * 0.8, 0, Math.PI * 2); g.stroke(); g.beginPath(); g.arc(x, y, s * 0.3, 0, Math.PI * 2); g.fill(); }
  else if (kind === 'skull') { g.arc(x, y - s * 0.15, s * 0.7, 0, Math.PI * 2); g.fill(); g.fillRect(x - s * 0.4, y + s * 0.3, s * 0.8, s * 0.5); g.fillStyle = '#000'; g.beginPath(); g.arc(x - s * 0.28, y - s * 0.15, s * 0.2, 0, 7); g.arc(x + s * 0.28, y - s * 0.15, s * 0.2, 0, 7); g.fill(); }
  else { g.lineWidth = s * 0.25; g.moveTo(x - s, y); g.quadraticCurveTo(x - s * 0.5, y - s * 0.8, x, y); g.quadraticCurveTo(x + s * 0.5, y + s * 0.8, x + s, y); g.stroke(); }
  g.restore();
}

/** Draw a sponsor badge centered at 0,0 in the current transform, size w x h (meters in the caller frame). */
function sponsorBadge(g, sp, w, h) {
  g.save();
  g.fillStyle = sp.bg; g.strokeStyle = '#111'; g.lineWidth = h * 0.08;
  const r = h * 0.25;
  g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, r); g.fill(); g.stroke();
  const ew = h * 0.75;
  emblem(g, sp.em, -w / 2 + ew * 0.62, 0, h * 0.3, sp.fg);
  g.fillStyle = sp.fg;
  g.font = `${sp.font} ${h * 0.62}px Impact, "Arial Black", sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const tw = g.measureText(sp.t).width, avail = w - ew * 1.2;
  g.save(); g.translate(ew * 0.3, h * 0.03); if (tw > avail) g.scale(avail / tw, 1); g.fillText(sp.t, 0, 0); g.restore();
  g.restore();
}

function roundel(g, num, r, ring = '#111') {
  g.save();
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill();
  g.lineWidth = r * 0.12; g.strokeStyle = ring; g.stroke();
  g.fillStyle = '#111';
  g.font = `900 ${r * 1.25}px Impact, "Arial Black", sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const s = String(num), tw = g.measureText(s).width;
  g.save(); if (tw > r * 1.5) g.scale(r * 1.5 / tw, 1); g.fillText(s, 0, r * 0.06); g.restore();
  g.restore();
}

function flamePath(g, len, h, n, rnd) {
  // flames licking backwards (+x) from x=0, centered on y=0, height h
  g.beginPath(); g.moveTo(0, -h / 2);
  for (let i = 0; i < n; i++) {
    const y0 = -h / 2 + (i / n) * h, y1 = -h / 2 + ((i + 1) / n) * h, ym = (y0 + y1) / 2;
    const l = len * (0.55 + 0.45 * rnd());
    g.quadraticCurveTo(l * 0.55, y0 - h * 0.05, l, ym - h * 0.06);
    g.quadraticCurveTo(l * 0.45, ym + h * 0.03, 0.0 + len * 0.12 * rnd(), y1);
  }
  g.lineTo(0, h / 2); g.lineTo(-0.01, h / 2); g.lineTo(-0.01, -h / 2); g.closePath();
}

/**
 * Livery atlas. layout comes from the body builder: { zF, zR, yTop, y0, hwMax, sx, sy, st, scx, scy, belt, sill, doors:[zf,zr], rearDoor, axles:[zf,zr], archR, hoodZ:[a,b], deckZ, style }
 */
const liveries = new Map(); // key -> {tex, refs}
export function getLiveryTexture(layout, { color, livery, number, accent, sponsorSeed }) {
  const key = `liv|${layout.id}|${color}|${livery}|${number}|${accent}|${sponsorSeed}`;
  let e = liveries.get(key);
  if (!e) { e = { tex: paintLivery(layout, { color, livery, number, accent, sponsorSeed }), refs: 0 }; e.tex.userData.liveryKey = key; liveries.set(key, e); }
  e.refs++;
  return e.tex;
}
/** Reference-counted: the texture is disposed when no car uses it any more. */
export function releaseLiveryTexture(tex) {
  const key = tex && tex.userData && tex.userData.liveryKey; if (!key) return;
  const e = liveries.get(key); if (!e) return;
  if (--e.refs <= 0) { e.tex.dispose(); liveries.delete(key); }
}

function paintLivery(L, { color, livery, number, accent, sponsorSeed }) {
  const c = canvas(ATLAS.W, ATLAS.H), g = c.getContext('2d');
  const rnd = seededRand(sponsorSeed + '|' + color);
  const dark = lum(color) < 0.35;
  const contrast = accent || (dark ? '#e4e2da' : (lum(color) > 0.7 ? '#1a1a1a' : '#ebe9e2'));
  // very bright paints are toned down a touch so they don't bloom into a glow in full sun
  g.fillStyle = lum(color) > 0.68 ? shade(color, 0.84) : color; g.fillRect(0, 0, ATLAS.W, ATLAS.H);

  // frames: side L/R: x = reading dir (m), y = down (m) ; origin at given (z, y)
  const side = (s, z, y) => {
    if (s === 'L') g.setTransform(L.sx, 0, 0, L.sy, (L.zF - z) * L.sx, ATLAS.L[0] + (L.yTop - y) * L.sy);
    else g.setTransform(L.sx, 0, 0, L.sy, (z - L.zR) * L.sx, ATLAS.R[0] + (L.yTop - y) * L.sy);
  };
  const sideBoth = (z, y, fn) => { for (const s of ['L', 'R']) { g.save(); side(s, z, y); fn(s); g.restore(); } };
  // top frame: x = lateral to the car's right (m), y = toward rear (m); origin at (z, x)
  const top = (z, x) => g.setTransform(0, L.st, L.sx, 0, (L.zF - z) * L.sx, ATLAS.T[0] + (L.hwMax - x) * L.st);
  // along-car top frame for stripes: x = toward rear (m), y = toward car's right (m)
  const topAlong = (z, x) => g.setTransform(L.sx, 0, 0, L.st, (L.zF - z) * L.sx, ATLAS.T[0] + (L.hwMax - x) * L.st);
  const capF = (x, y) => g.setTransform(L.scx, 0, 0, L.scy, (x + L.hwMax) * L.scx, ATLAS.C[0] + (L.yTop - y) * L.scy);
  const capR = (x, y) => g.setTransform(L.scx, 0, 0, L.scy, 256 + (L.hwMax - x) * L.scx, ATLAS.C[0] + (L.yTop - y) * L.scy);
  const len = L.zF - L.zR;
  const midSideY = (L.belt + L.sill) / 2;

  // subtle shading: lighter top band near the beltline, darker toward the sill (fake AO / dirt)
  for (const s of ['L', 'R']) {
    g.save(); side(s, L.zF, L.belt);
    const gr = g.createLinearGradient(0, 0, 0, L.belt - L.sill + 0.05);
    gr.addColorStop(0, 'rgba(255,255,255,0.10)'); gr.addColorStop(0.55, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(40,25,10,0.32)');
    g.fillStyle = gr; g.fillRect(-0.2, 0, len + 0.4, L.belt - L.sill + 0.1);
    g.restore();
  }

  // ---- livery
  if (livery === 'stripes' || livery === 'flames') {
    // twin racing stripes over the whole top + caps
    const sc = livery === 'flames' ? null : contrast;
    if (sc) {
      g.save(); topAlong(L.zF, 0); g.fillStyle = sc;
      for (const sgn of [-1, 1]) { g.fillRect(-0.2, sgn > 0 ? 0.06 : -0.06 - 0.17, len + 0.4, 0.17); }
      g.fillStyle = dark ? 'rgba(0,0,0,0.35)' : 'rgba(0,0,0,0.6)';
      for (const sgn of [-1, 1]) { const y = sgn > 0 ? 0.06 : -0.23; g.fillRect(-0.2, y - 0.012, len + 0.4, 0.012); g.fillRect(-0.2, y + 0.17, len + 0.4, 0.012); }
      g.restore();
      for (const cap of [capF, capR]) { g.save(); cap(0, L.yTop); g.fillStyle = sc; g.fillRect(-0.23, 0, 0.17, 3); g.fillRect(0.06, 0, 0.17, 3); g.restore(); }
    }
  }
  if (livery === 'flames') {
    const grad = (x0, x1) => { const gr = g.createLinearGradient(x0, 0, x1, 0); gr.addColorStop(0, '#fff36a'); gr.addColorStop(0.35, '#ffb21a'); gr.addColorStop(0.75, '#f04a12'); gr.addColorStop(1, '#c0160e'); return gr; };
    // hood flames (top): licking from the nose backwards
    g.save(); topAlong(L.zF, 0);
    const fl = Math.min(1.6, (L.zF - L.hoodZ[1]) * 0.95);
    g.translate(0.02, 0); flamePath(g, fl, (L.hwMax - 0.12) * 2, 7, rnd);
    g.fillStyle = grad(0, fl); g.fill(); g.lineWidth = 0.02; g.strokeStyle = '#3a0a00'; g.stroke();
    g.restore();
    sideBoth(L.zF, midSideY + 0.04, () => {
      g.translate(0.02, 0); const fl2 = Math.min(1.9, len * 0.42);
      flamePath(g, fl2, (L.belt - L.sill) * 0.85, 4, rnd);
      g.fillStyle = grad(0, fl2); g.fill(); g.lineWidth = 0.02; g.strokeStyle = '#3a0a00'; g.stroke();
    });
    for (const s of ['L']) { g.save(); capF(0, L.yTop); g.fillStyle = '#ffb21a'; g.restore(); }
  }
  if (livery === 'sidestripe') {
    const cols = dark ? ['#ff8a1a', '#ff3b2a', '#ffd21a'] : (lum(color) > 0.7 ? ['#e01e5a', '#ff8a1a', '#1e5fd4'] : ['#ffffff', '#111111', '#ffffff']);
    const y = L.belt - 0.11;
    for (const s of ['L', 'R']) {
      g.save(); side(s, L.zF, y);
      for (let i = 0; i < 3; i++) {
        g.fillStyle = cols[i];
        g.beginPath(); const yy = i * 0.045;
        g.moveTo(-0.2, yy); g.lineTo(len * 0.62, yy); g.lineTo(len * 0.62 + 0.25, yy - 0.18); g.lineTo(len + 0.3, yy - 0.18);
        g.lineTo(len + 0.3, yy - 0.18 + 0.032); g.lineTo(len * 0.62 + 0.27, yy - 0.18 + 0.032); g.lineTo(len * 0.62 + 0.02, yy + 0.032); g.lineTo(-0.2, yy + 0.032); g.closePath(); g.fill();
      }
      g.restore();
    }
    g.save(); capR(0, L.belt - 0.11); g.fillStyle = cols[0]; g.fillRect(-2, 0, 4, 0.03); g.restore();
  }
  if (livery === 'twotone') {
    const lower = shade(color, 0.45);
    for (const s of ['L', 'R']) { g.save(); side(s, L.zF, L.sill + 0.22); g.fillStyle = lower; g.fillRect(-0.2, 0, len + 0.4, 1); g.fillStyle = contrast; g.fillRect(-0.2, -0.03, len + 0.4, 0.022); g.restore(); }
    g.save(); capF(0, L.sill + 0.22); g.fillStyle = lower; g.fillRect(-2, 0, 4, 1); g.restore();
    g.save(); capR(0, L.sill + 0.22); g.fillStyle = lower; g.fillRect(-2, 0, 4, 1); g.restore();
  }
  if (livery === 'checker') {
    for (const s of ['L', 'R']) {
      g.save(); side(s, L.zF, L.sill + 0.2);
      const q = 0.06;
      for (let i = 0; i * q < len + 0.2; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#111' : '#fff'; g.fillRect(i * q - 0.1, j * q, q, q); }
      g.restore();
    }
    g.save(); topAlong(L.zF, 0); g.fillStyle = contrast; g.fillRect(-0.2, -0.12, len + 0.4, 0.24); g.restore();
  }
  if (livery === 'wood') {
    for (const s of ['L', 'R']) {
      g.save(); side(s, L.zF - 0.55, L.belt - 0.05);
      const wlen = len - 0.75, wh = L.belt - L.sill - 0.17;
      const gr = g.createLinearGradient(0, 0, 0, wh); gr.addColorStop(0, '#9a5a2a'); gr.addColorStop(1, '#6e3a18');
      g.fillStyle = gr; g.fillRect(0, 0, wlen, wh);
      g.strokeStyle = 'rgba(50,20,5,0.55)'; g.lineWidth = 0.008;
      for (let i = 0; i < 26; i++) { const y = rnd() * wh; g.beginPath(); g.moveTo(0, y); for (let x = 0; x < wlen; x += 0.25) g.lineTo(x, y + Math.sin(x * 3 + i) * 0.012); g.stroke(); }
      g.fillStyle = 'rgba(255,210,150,0.18)'; for (let i = 0; i < 9; i++) { g.beginPath(); g.ellipse(rnd() * wlen, rnd() * wh, 0.06, 0.018, 0, 0, 7); g.fill(); }
      g.lineWidth = 0.035; g.strokeStyle = '#e8d6a8'; g.strokeRect(0, 0, wlen, wh);
      g.restore();
    }
  }
  if (livery === 'van') {
    // giant sponsor billboard on the slab sides
    const sp = SPONSORS[Math.floor(rnd() * SPONSORS.length)];
    const z0 = L.doors[1] - 0.15, z1 = L.zR + 0.2, w = z0 - z1;
    const yTopS = L.yTop - 0.16, yBot = L.belt - 0.05, h = yTopS - yBot;
    sideBoth((z0 + z1) / 2, (yTopS + yBot) / 2, () => {
      g.fillStyle = contrast; g.fillRect(-w / 2, -h / 2, w, 0.05); g.fillRect(-w / 2, h / 2 - 0.05, w, 0.05);
      sponsorBadge(g, sp, w * 0.9, Math.min(h * 0.62, w * 0.22));
    });
    // rear doors with little windows on the tail
    g.save(); capR(0, L.yTop - 0.25); g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(-0.012, 0, 0.024, L.yTop - L.sill - 0.3);
    g.fillStyle = '#1c2a3a'; g.fillRect(-0.72, 0.05, 0.6, 0.38); g.fillRect(0.12, 0.05, 0.6, 0.38);
    g.strokeStyle = '#111'; g.lineWidth = 0.04; g.strokeRect(-0.72, 0.05, 0.6, 0.38); g.strokeRect(0.12, 0.05, 0.6, 0.38);
    g.fillStyle = 'rgba(255,255,255,0.25)'; g.beginPath(); g.moveTo(-0.6, 0.4); g.lineTo(-0.45, 0.08); g.lineTo(-0.38, 0.08); g.lineTo(-0.53, 0.4); g.fill();
    g.restore();
    for (const s of ['L', 'R']) { g.save(); side(s, L.zF, L.sill + 0.16); g.fillStyle = shade(color, 0.5); g.fillRect(-0.2, 0, len + 0.4, 0.06); g.restore(); }
  }

  // ---- panel lines, handles, fuel cap
  g.lineCap = 'round';
  for (const s of ['L', 'R']) {
    const zz = (z) => (s === 'L' ? L.zF - z : z - L.zR);
    g.save(); g.setTransform(L.sx, 0, 0, L.sy, 0, (s === 'L' ? ATLAS.L[0] : ATLAS.R[0]) + L.yTop * L.sy);
    // in this frame: x = zz(z), y = -y (car up = negative)
    g.strokeStyle = 'rgba(10,10,10,0.65)'; g.lineWidth = 0.012;
    const doorEdges = [L.doors[0], L.doors[1]]; if (L.rearDoor) doorEdges.push(L.rearDoor[1]);
    for (const z of doorEdges) { g.beginPath(); g.moveTo(zz(z), -(L.sill + 0.05)); g.lineTo(zz(z), -(L.belt - 0.005)); g.stroke(); }
    // handles
    g.fillStyle = 'rgba(20,20,20,0.85)';
    const hz = L.doors[1] + 0.16; g.fillRect(zz(hz) - 0.07, -(L.belt - 0.06), 0.14, 0.028);
    if (L.rearDoor) { const hz2 = L.rearDoor[1] + 0.14; g.fillRect(zz(hz2) - 0.07, -(L.belt - 0.06), 0.14, 0.028); }
    // fuel cap on the rear quarter
    if (s === 'L' && L.fuelZ !== undefined) { g.beginPath(); g.arc(zz(L.fuelZ), -(L.belt - 0.12), 0.055, 0, 7); g.stroke(); }
    g.restore();
  }

  // ---- race numbers
  if (number !== undefined && number !== null && number !== '') {
    const dz = (L.doors[0] + L.doors[1]) / 2;
    const r = Math.min(0.2, (L.belt - L.sill) * 0.36);
    if (livery !== 'van') sideBoth(dz, midSideY + 0.02, () => roundel(g, number, r));
    else sideBoth(L.doors[1] - 0.4, L.belt - 0.22, () => roundel(g, number, r * 0.9));
    // roof number
    if (L.roofZ) { g.save(); top((L.roofZ[0] + L.roofZ[1]) / 2, 0); roundel(g, number, Math.min(0.3, (L.roofZ[0] - L.roofZ[1]) * 0.42)); g.restore(); }
  }

  // ---- sponsor stickers (front fender behind the arch + rear quarter)
  if (livery !== 'van') {
    const picks = [Math.floor(rnd() * SPONSORS.length), Math.floor(rnd() * SPONSORS.length)];
    if (picks[1] === picks[0]) picks[1] = (picks[0] + 3) % SPONSORS.length;
    const zFront = (L.axles[0] - L.archR - 0.02 + L.doors[0]) / 2;
    const fw = Math.max(0.28, Math.min(0.55, (L.axles[0] - L.archR) - L.doors[0] - 0.02));
    sideBoth(zFront, L.sill + 0.13, () => sponsorBadge(g, SPONSORS[picks[0]], fw, fw * 0.24));
    const zRear = (L.doors[1] + (L.axles[1] + L.archR)) / 2;
    const rw = Math.max(0.28, Math.min(0.6, L.doors[1] - (L.axles[1] + L.archR) - 0.04));
    sideBoth(zRear, L.belt - 0.1, () => sponsorBadge(g, SPONSORS[picks[1]], rw, rw * 0.26));
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  paintDetailStrip(g, L, lum(color) > 0.68 ? shade(color, 0.84) : color, sponsorSeed);
  const t = tex(c);
  return t;
}

/** Detail strip (y 512..640): flat texels + per-car pictures (grille of this model, joke plate, gauges, badge...). */
function paintDetailStrip(g, L, paint, sponsorSeed) {
  const at = (k, fn) => { const [x0, y0, x1, y1] = DR[k]; g.save(); g.translate(x0, y0); fn(x1 - x0, y1 - y0); g.restore(); };
  g.fillStyle = '#2a2a2c'; g.fillRect(0, ATLAS.D[0], ATLAS.W, ATLAS.D[1] - ATLAS.D[0]);
  at('white', (w, h) => { g.fillStyle = '#ffffff'; g.fillRect(-2, -2, w + 4, h + 4); });
  at('paint', (w, h) => { g.fillStyle = paint; g.fillRect(-2, -2, w + 4, h + 4); });
  at('dark', (w, h) => { g.fillStyle = '#0b0b0c'; g.fillRect(-2, -2, w + 4, h + 4); });
  const G = L.grille || { kind: 'bars', chrome: true };
  at('grille', (w, h) => { g.scale(w / 128, h / 64); paintGrille(g, G.kind, G.chrome); });
  at('plate', (w, h) => { g.scale(w / 128, h / 64); paintPlate(g, PLATES[Math.abs(sponsorSeed | 0) % PLATES.length]); });
  at('louver', (w, h) => { g.scale(w / 64, h / 64); paintLouver(g); });
  at('vent', (w, h) => { g.fillStyle = '#060606'; g.fillRect(0, 0, w, h); g.strokeStyle = '#2c2c30'; g.lineWidth = 1; for (let x = -h; x < w; x += 5) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + h, h); g.stroke(); g.beginPath(); g.moveTo(x + h, 0); g.lineTo(x, h); g.stroke(); } });
  at('gauges', (w, h) => {
    g.fillStyle = '#0c0c0e'; g.fillRect(0, 0, w, h);
    const dial = (cx, cy, r, ang) => {
      g.fillStyle = '#16161a'; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fill();
      g.strokeStyle = '#e8e8e0'; g.lineWidth = 1;
      for (let i = 0; i <= 10; i++) { const a = Math.PI * 0.75 + (i / 10) * Math.PI * 1.5; g.beginPath(); g.moveTo(cx + Math.cos(a) * r * 0.78, cy + Math.sin(a) * r * 0.78); g.lineTo(cx + Math.cos(a) * r * 0.95, cy + Math.sin(a) * r * 0.95); g.stroke(); }
      g.strokeStyle = '#ff4020'; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(ang) * r * 0.8, cy + Math.sin(ang) * r * 0.8); g.stroke();
      g.strokeStyle = '#8a8a90'; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke();
    };
    dial(w * 0.27, h * 0.52, h * 0.42, 2.9); dial(w * 0.73, h * 0.52, h * 0.42, 4.6);
    g.fillStyle = '#ffb21a'; g.fillRect(w * 0.47, h * 0.25, 5, 4); g.fillStyle = '#20e060'; g.fillRect(w * 0.47, h * 0.62, 5, 4);
  });
  at('seat', (w, h) => {
    g.fillStyle = '#d4d0c8'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#a8a49c'; for (let x = 3; x < w; x += 7) g.fillRect(x, 0, 2, h);
    g.fillStyle = 'rgba(255,255,255,0.25)'; for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 1);
  });
  at('badge', (w, h) => {
    g.fillStyle = paint; g.fillRect(-2, -2, w + 4, h + 4);
    const text = String(L.badge || L.id || '').toUpperCase();
    g.font = `italic 900 ${h * 0.7}px Impact, "Arial Black", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const tw = g.measureText(text).width; g.save(); g.translate(w / 2, h / 2 + 1); if (tw > w - 8) g.scale((w - 8) / tw, 1);
    g.lineWidth = 3; g.strokeStyle = '#141414'; g.strokeText(text, 0, 0);
    const gr = g.createLinearGradient(0, -h / 2, 0, h / 2); gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.5, '#b8bcc4'); gr.addColorStop(1, '#f0f0f4');
    g.fillStyle = gr; g.fillText(text, 0, 0); g.restore();
  });
}

// ---------------------------------------------------------------- small shared textures
function paintGrille(g, kind, chrome) {
  g.fillStyle = '#0c0c0c'; g.fillRect(0, 0, 128, 64);
  const metal = chrome ? '#e8e8f0' : '#3a3a3e';
  g.fillStyle = metal; g.strokeStyle = metal;
  if (kind === 'bars') { for (let y = 6; y < 60; y += 9) { g.fillRect(4, y, 120, 4); } g.fillRect(62, 4, 4, 56); }
  else if (kind === 'egg') { g.lineWidth = 2; for (let x = 4; x < 128; x += 10) { g.beginPath(); g.moveTo(x, 4); g.lineTo(x, 60); g.stroke(); } for (let y = 6; y < 62; y += 14) { g.beginPath(); g.moveTo(2, y); g.lineTo(126, y); g.stroke(); } }
  else if (kind === 'cross') { g.fillRect(4, 28, 120, 8); g.fillRect(58, 4, 12, 56); g.lineWidth = 2; for (let y = 8; y < 60; y += 6) { g.beginPath(); g.moveTo(4, y); g.lineTo(124, y); g.stroke(); } }
  else if (kind === 'slats') { for (let y = 5; y < 60; y += 7) g.fillRect(3, y, 122, 3); }
  else { for (let y = 10; y < 56; y += 14) g.fillRect(8, y, 112, 5); }
  g.lineWidth = 5; g.strokeStyle = chrome ? '#f4f4ff' : '#202022'; g.strokeRect(2, 2, 124, 60);
}
export function grilleTexture(kind, chrome) {
  return cached('grille|' + kind + chrome, () => { const c = canvas(128, 64); paintGrille(c.getContext('2d'), kind, chrome); return tex(c); });
}

const PLATES = ['WRECK 1', 'DNT HIT', 'CRSH4FUN', 'NO BRKS', 'U R NEXT', 'BENT', 'DENTED', 'OOPS', 'TOTALED', 'MAD MAX?', 'KABOOM', 'BUMP ME', 'JUNKER', 'SMASH', 'RAD 4 U', 'LOL DENT'];
function paintPlate(g, text) {
  g.fillStyle = '#f6efd2'; g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#e8b21a'; g.fillRect(0, 0, 128, 14);
  g.fillStyle = '#7a1010'; g.font = '900 11px "Arial Black", Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('WRECKOPOLIS', 64, 8);
  g.fillStyle = '#1a2a6a'; g.font = '900 30px Impact, "Arial Black", sans-serif';
  const tw = g.measureText(text).width; g.save(); g.translate(64, 39); if (tw > 116) g.scale(116 / tw, 1); g.fillText(text, 0, 0); g.restore();
  g.lineWidth = 4; g.strokeStyle = '#333'; g.strokeRect(2, 2, 124, 60);
}
export function plateTexture(seed) {
  const text = PLATES[Math.abs(seed | 0) % PLATES.length];
  return cached('plate|' + text, () => { const c = canvas(128, 64); paintPlate(c.getContext('2d'), text); return tex(c); });
}

export function flareTexture() {
  return cached('flare', () => {
    const c = canvas(128, 128), g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.12, 'rgba(255,250,225,0.9)'); gr.addColorStop(0.35, 'rgba(255,230,170,0.25)'); gr.addColorStop(1, 'rgba(255,220,150,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    const h = g.createLinearGradient(0, 0, 128, 0);
    h.addColorStop(0, 'rgba(255,240,210,0)'); h.addColorStop(0.5, 'rgba(255,245,225,0.7)'); h.addColorStop(1, 'rgba(255,240,210,0)');
    g.fillStyle = h; g.fillRect(0, 61, 128, 6);
    const t = tex(c); return t;
  });
}

export function crackTexture() {
  return cached('crack', () => {
    const c = canvas(256, 256), g = c.getContext('2d');
    g.clearRect(0, 0, 256, 256);
    const rnd = seededRand(7);
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 1.6;
    const cx = 150, cy = 120;
    for (let i = 0; i < 16; i++) {
      let a = (i / 16) * Math.PI * 2 + rnd() * 0.3, x = cx, y = cy;
      g.beginPath(); g.moveTo(x, y);
      const n = 6 + Math.floor(rnd() * 5);
      for (let k = 0; k < n; k++) { a += (rnd() - 0.5) * 0.5; const l = 10 + rnd() * 22; x += Math.cos(a) * l; y += Math.sin(a) * l; g.lineTo(x, y); }
      g.stroke();
    }
    g.lineWidth = 1.1;
    for (let r = 14; r < 90; r += 18 + rnd() * 10) {
      g.beginPath();
      for (let i = 0; i <= 20; i++) { const a = (i / 20) * Math.PI * 2, rr = r + (rnd() - 0.5) * 8; const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr; if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); }
      g.stroke();
    }
    g.fillStyle = 'rgba(255,255,255,0.8)'; g.beginPath(); g.arc(cx, cy, 6, 0, 7); g.fill();
    return tex(c, { srgb: true });
  });
}

/** Window glass: dark tint with 90s diagonal sky streaks (mapped through the body atlas UVs). */
export function glassTexture() {
  return cached('glass', () => {
    const c = canvas(256, 256), g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, '#5a7896'); gr.addColorStop(0.5, '#2c4258'); gr.addColorStop(1, '#3c5670');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
    g.fillStyle = 'rgba(255,255,255,0.22)';
    const band = (x, w) => { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + w, 0); g.lineTo(x + w - 140, 256); g.lineTo(x - 140, 256); g.closePath(); g.fill(); };
    band(60, 38); band(118, 12); band(250, 30); band(300, 10); band(380, 40);
    const t = tex(c, { repeat: true }); t.repeat.set(3, 3);
    return t;
  });
}

/** Louver/vent texture for engine decks and the like (dark slats over transparent). */
function paintLouver(g) {
  g.fillStyle = '#151515'; g.fillRect(0, 0, 64, 64);
  for (let y = 2; y < 64; y += 8) { g.fillStyle = '#3c3c40'; g.fillRect(0, y, 64, 4); g.fillStyle = '#5a5a60'; g.fillRect(0, y, 64, 1); }
}
export function louverTexture() {
  return cached('louver', () => { const c = canvas(64, 64); paintLouver(c.getContext('2d')); return tex(c); });
}

export function disposeCarTextures() { for (const t of cache.values()) t.dispose(); cache.clear(); }
