// Shared low-poly cartoon 90s character (owned by CARS). Used by the in-car driver (src/cars/CarModel.js)
// and by the ragdoll (src/ragdoll/Ragdoll.js) so an ejected driver looks exactly like the one in the seat.
//
// API:
//   pickVariant(seed) -> int 0..VARIANT_COUNT-1     (style = v % STYLE_COUNT, skin tone = floor(v / STYLE_COUNT))
//   createCharacterParts({shirtColor, variant}) -> { parts, dims }
//      parts: pelvis, torso, head, upperArmL, lowerArmL, upperArmR, lowerArmR, upperLegL, lowerLegL, upperLegR, lowerLegR
//      Each part is an Object3D whose ORIGIN is its proximal joint. Limbs extend along local -Y, torso origin = waist
//      extending +Y to the neck, head origin = neck extending +Y, pelvis origin = hip-joint centre.
//      Character faces +Z, its LEFT is +X.  dims = segment lengths / joint offsets (see DIMS below).
//   createSeatedDriver({shirtColor, variant}) -> { root, head, dispose() }   sitting pose, origin = hip/seat point,
//      facing +Z, hands on a steering wheel rim at (±SEATED_HAND_POS.x, SEATED_HAND_POS.y, SEATED_HAND_POS.z).
//   SEATED_HAND_POS, SEATED_HEAD_TOP, STYLE_COUNT, VARIANT_COUNT, DIMS
//
// Every geometry and material is cached at module level (shirt / pants materials by colour), so instances only create
// Groups + Meshes. Instance dispose() just detaches; shared GPU assets live for the whole session (tiny).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------- dimensions (meters)
export const DIMS = {
  height: 1.76,
  hipHeight: 0.84,          // ground -> hip joints when standing
  hipX: 0.1,                // hip joints at ±hipX from pelvis origin
  waistY: 0.1,              // pelvis origin -> waist joint (torso origin)
  torsoLen: 0.46,           // waist -> neck joint
  neckY: 0.49,              // torso origin -> neck joint (head origin)
  shoulderX: 0.215, shoulderY: 0.4,   // torso origin -> shoulder joints
  headH: 0.3,               // neck -> top of head
  upperArm: 0.29, lowerArm: 0.27, handOffset: 0.06,   // hand centre at lowerArm + handOffset below the elbow
  upperLeg: 0.38, lowerLeg: 0.38,     // lowerLeg = knee -> ankle; the boot sits below
  limbR: 0.065, legR: 0.078, torsoR: 0.17,
};

export const STYLE_COUNT = 6;
const SKINS = ['#f2c08f', '#d99a66', '#b06f42', '#7a4b2c'];
export const VARIANT_COUNT = STYLE_COUNT * SKINS.length;

export const SEATED_HAND_POS = { x: 0.19, y: 0.34, z: 0.42 };
const SEAT_RECLINE = 0.2;   // torso lean back (rad)
export const SEATED_HEAD_TOP = DIMS.waistY + (DIMS.neckY) * Math.cos(SEAT_RECLINE) + DIMS.headH;

/** Deterministic variant from any seed (string or number). */
export function pickVariant(seed) {
  let h = 2166136261 >>> 0;
  const s = String(seed ?? 0);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995) >>> 0; h ^= h >>> 15;
  return h % VARIANT_COUNT;
}

// ---------------------------------------------------------------- shared caches
const _geo = new Map();
const _mat = new Map();

function geo(key, make) {
  let g = _geo.get(key);
  if (!g) { g = make(); g.computeVertexNormals(); _geo.set(key, g); }
  return g;
}
function mat(key, opts) {
  let m = _mat.get(key);
  if (!m) { m = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0, flatShading: true, ...opts }); _mat.set(key, m); }
  return m;
}
function colorMat(hex, extra = {}) { return mat('c:' + hex + JSON.stringify(extra), { color: hex, ...extra }); }

/** box with slightly tapered top (scaleTop) — chunky low-poly look. Origin at bottom face centre unless centered. */
function taperBox(w, h, d, topScaleX = 1, topScaleZ = 1, centered = false) {
  const g = new THREE.BoxGeometry(w, h, d);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0) { p.setX(i, p.getX(i) * topScaleX); p.setZ(i, p.getZ(i) * topScaleZ); }
  }
  if (!centered) g.translate(0, h / 2, 0);
  return g;
}
/** limb segment along -Y from origin: tapered hexagonal prism. */
function limbGeo(rTop, rBot, len, seg = 6) {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, seg, 1);
  g.translate(0, -len / 2, 0);
  return g;
}

function mesh(g, m, parent, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const o = new THREE.Mesh(g, m);
  o.position.set(x, y, z); o.rotation.set(rx, ry, rz);
  o.castShadow = true; o.receiveShadow = false;
  parent.add(o);
  return o;
}

// style tables
const STYLE = [
  { name: 'mullet',   pants: '#3d5f9e', shoes: '#f4f4f4', sole: '#e0302a', hair: '#6b3d1c' },
  { name: 'helmet',   pants: null,      shoes: '#222222', sole: '#222222', hair: null, helmet: '#f5f5f0', stripe: '#e8261c', gloves: '#1a1a1a' },
  { name: 'dudette',  pants: '#e84a9a', shoes: '#ffffff', sole: '#28b8e8', hair: '#f3cd52' },
  { name: 'baldy',    pants: '#c9a868', shoes: '#4a2c18', sole: '#2a1a10', hair: '#3a2414', band: '#e8261c' },
  { name: 'capper',   pants: '#2f4a7a', shoes: '#f4f4f4', sole: '#20a040', hair: '#2a1a10', cap: '#1fb04a' },
  { name: 'punk',     pants: '#c4202e', shoes: '#151515', sole: '#e0e0e0', hair: '#38e030' },
];

// ---------------------------------------------------------------- parts
function buildHead(style, skin, shirtHex) {
  const D = DIMS;
  const head = new THREE.Group();
  const skinM = colorMat(skin);
  const dark = colorMat('#1b1b1f');
  const white = colorMat('#ffffff');
  // neck
  mesh(geo('neck', () => limbGeo(0.055, 0.06, 0.07)), skinM, head, 0, 0.06, 0);
  // skull: low-poly sphere, slightly tall, big cartoon head
  const skull = geo('skull', () => { const g = new THREE.SphereGeometry(0.145, 8, 6); g.scale(0.95, 1.08, 1.0); return g; });
  mesh(skull, skinM, head, 0, 0.16, 0.0);
  // jaw/chin block (cartoon lantern jaw)
  mesh(geo('jaw', () => taperBox(0.2, 0.09, 0.2, 1.15, 1.1, true)), skinM, head, 0, 0.075, 0.025);
  // nose + ears
  mesh(geo('nose', () => { const g = new THREE.ConeGeometry(0.03, 0.07, 4); g.rotateX(Math.PI / 2); return g; }), skinM, head, 0, 0.14, 0.155);
  const ear = geo('ear', () => new THREE.BoxGeometry(0.03, 0.06, 0.045));
  mesh(ear, skinM, head, 0.14, 0.15, 0); mesh(ear, skinM, head, -0.14, 0.15, 0);
  // grin
  mesh(geo('mouth', () => new THREE.BoxGeometry(0.085, 0.018, 0.02)), dark, head, 0.01, 0.085, 0.125, 0, 0, -0.12);

  const shades = (frameHex, lensHex) => {
    const lens = mat('lens:' + lensHex, { color: lensHex, roughness: 0.15, metalness: 0.6, emissive: lensHex, emissiveIntensity: 0.25, flatShading: true });
    mesh(geo('shades', () => taperBox(0.27, 0.055, 0.05, 1, 1, true)), lens, head, 0, 0.18, 0.125);
    mesh(geo('shadesArm', () => new THREE.BoxGeometry(0.015, 0.02, 0.15)), colorMat(frameHex), head, 0.135, 0.185, 0.05);
    mesh(geo('shadesArm', null), colorMat(frameHex), head, -0.135, 0.185, 0.05);
  };
  const eyes = () => {
    const eye = geo('eye', () => new THREE.BoxGeometry(0.05, 0.05, 0.02));
    const pupil = geo('pupil', () => new THREE.BoxGeometry(0.022, 0.03, 0.02));
    mesh(eye, white, head, 0.055, 0.185, 0.132); mesh(eye, white, head, -0.055, 0.185, 0.132);
    mesh(pupil, dark, head, 0.05, 0.18, 0.142); mesh(pupil, dark, head, -0.06, 0.18, 0.142);
    const brow = geo('brow', () => new THREE.BoxGeometry(0.06, 0.016, 0.02));
    mesh(brow, dark, head, 0.055, 0.225, 0.135, 0, 0, -0.15); mesh(brow, dark, head, -0.055, 0.225, 0.135, 0, 0, 0.15);
  };
  const hairM = style.hair ? colorMat(style.hair) : null;
  const hairCap = geo('hairCap', () => { const g = new THREE.SphereGeometry(0.155, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.45); g.scale(0.97, 1.1, 1.04); return g; });

  switch (style.name) {
    case 'mullet': {
      mesh(hairCap, hairM, head, 0, 0.17, -0.01);
      // business in front... party in the back
      mesh(geo('mullet', () => taperBox(0.24, 0.2, 0.08, 1.15, 1.3)), hairM, head, 0, 0.0, -0.12, 0.25, 0, 0);
      mesh(geo('quiff', () => taperBox(0.16, 0.06, 0.1, 0.8, 0.9, true)), hairM, head, 0, 0.3, 0.07, -0.4, 0, 0);
      shades('#111111', '#ff3fa0');
      mesh(geo('stache', () => taperBox(0.12, 0.03, 0.03, 0.7, 1, true)), hairM, head, 0, 0.112, 0.14);
      break;
    }
    case 'helmet': {
      const hm = mat('helmet:' + style.helmet, { color: style.helmet, roughness: 0.3, metalness: 0.1, flatShading: true });
      mesh(geo('helmet', () => { const g = new THREE.SphereGeometry(0.19, 10, 7); g.scale(0.95, 1.0, 1.05); return g; }), hm, head, 0, 0.165, 0);
      // racing stripe over the crown, front to back (two half-meridian bands)
      const stripeG = geo('helmetStripe', () => { const g = new THREE.SphereGeometry(0.193, 10, 7, -0.22, 0.44, 0, Math.PI * 0.62); g.rotateY(Math.PI / 2); g.scale(0.95, 1.0, 1.05); return g; });
      mesh(stripeG, colorMat(style.stripe), head, 0, 0.165, 0, 0, 0, 0);
      mesh(stripeG, colorMat(style.stripe), head, 0, 0.165, 0, 0, Math.PI, 0);
      const visor = mat('visor', { color: '#ff9a1a', roughness: 0.12, metalness: 0.85, emissive: '#ff7a00', emissiveIntensity: 0.35, flatShading: true });
      mesh(geo('visor', () => taperBox(0.26, 0.09, 0.08, 0.95, 1, true)), visor, head, 0, 0.18, 0.15, -0.08, 0, 0);
      mesh(geo('chinbar', () => taperBox(0.24, 0.07, 0.1, 1, 1, true)), hm, head, 0, 0.08, 0.13);
      break;
    }
    case 'dudette': {
      // big 80s hair + ponytail
      mesh(geo('bigHair', () => { const g = new THREE.SphereGeometry(0.19, 8, 6); g.scale(1.08, 0.92, 1.0); return g; }), hairM, head, 0, 0.22, -0.035);
      mesh(geo('bangs', () => taperBox(0.24, 0.07, 0.08, 1.1, 1, true)), hairM, head, 0, 0.27, 0.11, -0.3, 0, 0);
      mesh(geo('pony', () => { const g = new THREE.ConeGeometry(0.07, 0.3, 6); g.translate(0, -0.15, 0); return g; }), hairM, head, 0, 0.26, -0.18, 0.7, 0, 0);
      mesh(geo('scrunchie', () => new THREE.TorusGeometry(0.05, 0.02, 4, 8)), colorMat('#28d0e8'), head, 0, 0.26, -0.18, 0.7 + Math.PI / 2, 0, 0);
      shades('#ffffff', '#20c8ff');
      mesh(geo('lips', () => new THREE.BoxGeometry(0.07, 0.025, 0.025)), colorMat('#e0203a'), head, 0, 0.088, 0.128);
      const earring = geo('earring', () => new THREE.TorusGeometry(0.025, 0.007, 3, 8));
      mesh(earring, mat('gold', { color: '#ffcf3a', roughness: 0.3, metalness: 1, flatShading: true }), head, 0.15, 0.1, 0.0, 0, Math.PI / 2, 0);
      break;
    }
    case 'baldy': {
      eyes();
      mesh(geo('band', () => { const g = new THREE.CylinderGeometry(0.152, 0.152, 0.045, 10, 1, true); return g; }), mat('band:' + style.band, { color: style.band, side: THREE.DoubleSide, flatShading: true }), head, 0, 0.262, 0);
      mesh(geo('bandTail', () => new THREE.BoxGeometry(0.03, 0.12, 0.012)), colorMat(style.band), head, 0.03, 0.2, -0.155, 0.2, 0, 0.3);
      mesh(geo('bigStache', () => taperBox(0.17, 0.045, 0.04, 0.6, 1, true)), hairM, head, 0, 0.11, 0.145);
      mesh(geo('stubbleSides', () => new THREE.BoxGeometry(0.29, 0.05, 0.14)), hairM, head, 0, 0.17, -0.04);
      break;
    }
    case 'capper': {
      eyes();
      const cm = colorMat(style.cap);
      mesh(geo('capDome', () => { const g = new THREE.SphereGeometry(0.158, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.42); g.scale(1, 0.95, 1.05); return g; }), cm, head, 0, 0.19, 0);
      mesh(geo('capBrim', () => taperBox(0.18, 0.02, 0.13, 1, 1, true)), cm, head, 0, 0.215, -0.19, 0.15, 0, 0);   // backwards!
      mesh(geo('capButton', () => new THREE.BoxGeometry(0.03, 0.02, 0.03)), colorMat('#ffffff'), head, 0, 0.345, 0);
      mesh(geo('goatee', () => taperBox(0.06, 0.06, 0.04, 1.4, 1, true)), hairM, head, 0, 0.045, 0.125);
      break;
    }
    case 'punk': {
      eyes();
      mesh(geo('mohawk', () => { const g = new THREE.BoxGeometry(0.04, 0.16, 0.3); const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setZ(i, p.getZ(i) * 0.6 - 0.02); return g; }), hairM, head, 0, 0.33, -0.01);
      mesh(geo('stud', () => new THREE.OctahedronGeometry(0.018, 0)), mat('silver', { color: '#e8e8f0', roughness: 0.2, metalness: 1, flatShading: true }), head, -0.145, 0.12, 0.02);
      break;
    }
  }
  return head;
}

function buildTorso(style, skin, shirtHex) {
  const D = DIMS;
  const torso = new THREE.Group();
  const shirt = colorMat(shirtHex);
  const accent = style.name === 'helmet' ? colorMat('#ffffff') : colorMat('#f4f4f4');
  // chest: tapered hex prism, wider at the shoulders (heroic V shape)
  mesh(geo('chest', () => { const g = new THREE.CylinderGeometry(0.205, 0.155, D.torsoLen - 0.04, 6, 1); g.scale(1, 1, 0.66); g.translate(0, (D.torsoLen - 0.04) / 2, 0); return g; }), shirt, torso, 0, 0, 0);
  // shoulder yoke
  mesh(geo('yoke', () => { const g = taperBox(0.44, 0.07, 0.2, 0.8, 0.8, true); return g; }), shirt, torso, 0, D.torsoLen - 0.07, 0);
  // collar / neck skin
  mesh(geo('collar', () => limbGeo(0.075, 0.085, 0.05)), colorMat(skin), torso, 0, D.torsoLen + 0.02, 0);
  // chest emblem / racing stripe
  if (style.name === 'helmet') {
    mesh(geo('suitStripe', () => new THREE.BoxGeometry(0.07, D.torsoLen - 0.06, 0.02)), accent, torso, 0, (D.torsoLen - 0.06) / 2 + 0.01, 0.13);
  } else if (style.name === 'mullet' || style.name === 'capper') {
    // open denim/leather vest over the tee
    const vest = colorMat(style.name === 'mullet' ? '#2b3f6c' : '#2a2a2a');
    const panel = geo('vestPanel', () => taperBox(0.1, D.torsoLen - 0.08, 0.03, 1.3, 1, false));
    mesh(panel, vest, torso, 0.1, 0.02, 0.125, 0, 0, -0.04); mesh(panel, vest, torso, -0.1, 0.02, 0.125, 0, 0, 0.04);
    mesh(geo('vestBack', () => taperBox(0.36, D.torsoLen - 0.1, 0.03, 1.15, 1, false)), vest, torso, 0, 0.02, -0.125);
  } else {
    // lightning bolt print
    const bolt = geo('bolt', () => {
      const s = new THREE.Shape();
      s.moveTo(0.02, 0.09); s.lineTo(-0.05, -0.005); s.lineTo(0.0, -0.005); s.lineTo(-0.025, -0.09); s.lineTo(0.05, 0.015); s.lineTo(0.0, 0.015); s.closePath();
      return new THREE.ShapeGeometry(s);
    });
    mesh(bolt, mat('bolt', { color: '#ffd21a', emissive: '#ffb000', emissiveIntensity: 0.15, flatShading: true }), torso, 0, 0.27, 0.137);
  }
  return torso;
}

function buildPelvis(style, shirtHex) {
  const pelvis = new THREE.Group();
  const pants = colorMat(style.pants || shirtHex);
  mesh(geo('hips', () => taperBox(0.32, 0.19, 0.2, 0.95, 0.95, true)), pants, pelvis, 0, 0.04, 0);
  mesh(geo('belt', () => new THREE.BoxGeometry(0.33, 0.045, 0.21)), colorMat('#3a2416'), pelvis, 0, 0.12, 0);
  mesh(geo('buckle', () => new THREE.BoxGeometry(0.07, 0.05, 0.02)), mat('gold', { color: '#ffcf3a', roughness: 0.3, metalness: 1, flatShading: true }), pelvis, 0, 0.12, 0.11);
  return pelvis;
}

function buildUpperArm(style, skin, shirtHex) {
  const D = DIMS;
  const g = new THREE.Group();
  const sleeveLong = style.name === 'helmet';
  mesh(geo('sleeve', () => limbGeo(0.085, 0.075, 0.15)), colorMat(shirtHex), g, 0, 0.01, 0);
  mesh(geo('upperArm', () => limbGeo(0.062, 0.055, D.upperArm)), colorMat(sleeveLong ? shirtHex : skin), g, 0, 0, 0);
  return g;
}

function buildLowerArm(style, skin, shirtHex) {
  const D = DIMS;
  const g = new THREE.Group();
  const sleeveLong = style.name === 'helmet';
  mesh(geo('lowerArm', () => limbGeo(0.055, 0.048, D.lowerArm)), colorMat(sleeveLong ? shirtHex : skin), g, 0, 0, 0);
  // big cartoon fist
  const handM = style.gloves ? colorMat(style.gloves) : colorMat(skin);
  mesh(geo('fist', () => { const h = new THREE.BoxGeometry(0.1, 0.11, 0.1); return h; }), handM, g, 0, -D.lowerArm - D.handOffset + 0.01, 0.005);
  mesh(geo('thumb', () => new THREE.BoxGeometry(0.035, 0.05, 0.04)), handM, g, 0, -D.lowerArm - 0.03, 0.055);
  // wristband (sweatband, very 80s)
  mesh(geo('wristband', () => limbGeo(0.058, 0.058, 0.04)), colorMat(style.name === 'helmet' ? '#1a1a1a' : '#ffffff'), g, 0, -D.lowerArm + 0.05, 0);
  return g;
}

function buildUpperLeg(style, shirtHex) {
  const D = DIMS;
  const g = new THREE.Group();
  mesh(geo('thigh', () => limbGeo(0.088, 0.072, D.upperLeg + 0.02)), colorMat(style.pants || shirtHex), g, 0, 0.02, 0);
  return g;
}

function buildLowerLeg(style, shirtHex) {
  const D = DIMS;
  const g = new THREE.Group();
  mesh(geo('shin', () => limbGeo(0.07, 0.062, D.lowerLeg)), colorMat(style.pants || shirtHex), g, 0, 0, 0);
  // chunky high-top sneaker / boot
  const shoe = colorMat(style.shoes), sole = colorMat(style.sole);
  mesh(geo('shoeTop', () => taperBox(0.13, 0.11, 0.24, 0.9, 0.75, false)), shoe, g, 0, -D.lowerLeg - 0.03, 0.045);
  mesh(geo('shoeSole', () => new THREE.BoxGeometry(0.14, 0.035, 0.26)), sole, g, 0, -D.lowerLeg - 0.045, 0.05);
  return g;
}

// ---------------------------------------------------------------- baking (1 draw call per part)
// Parts are authored as groups of small primitives with flat colours, then baked ONCE into a single vertex-coloured
// geometry per (part, variant, shirt) and shared by every instance: a ragdoll = 11 draws, a seated driver = 2 draws.
const _baked = new Map();
let _vcMat = null;
/** Shared vertex-colour material used by every character mesh. */
export function characterMaterial() {
  return _vcMat || (_vcMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.02, flatShading: true }));
}
const _m4 = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
/** Merge every mesh under root (in root space) into one geometry with position/normal/color. */
function bakeTree(root, skip = null) {
  root.updateMatrixWorld(true);
  _inv.copy(root.matrixWorld).invert();
  const geos = [];
  root.traverse((o) => {
    if (!o.isMesh || (skip && skip(o))) return;
    const src = o.geometry;
    const g = src.index ? src.toNonIndexed() : src.clone();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    g.applyMatrix4(_m4.multiplyMatrices(_inv, o.matrixWorld));
    if (!g.attributes.color) {
      const n = g.attributes.position.count, col = new Float32Array(n * 3);
      const c = o.material.color, e = o.material.emissive, ei = o.material.emissiveIntensity || 0;
      const r = c.r + (e ? e.r * ei : 0), gg = c.g + (e ? e.g * ei : 0), b = c.b + (e ? e.b * ei : 0);
      for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    geos.push(g);
  });
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  merged.computeBoundingSphere();
  return merged;
}

const BUILDERS = {
  pelvis: (st, sk, sh) => buildPelvis(st, sh),
  torso: (st, sk, sh) => buildTorso(st, sk, sh),
  head: (st, sk, sh) => buildHead(st, sk, sh),
  upperArm: (st, sk, sh) => buildUpperArm(st, sk, sh),
  lowerArm: (st, sk, sh) => buildLowerArm(st, sk, sh),
  upperLeg: (st, sk, sh) => buildUpperLeg(st, sh),
  lowerLeg: (st, sk, sh) => buildLowerLeg(st, sh),
};
const PART_BUILDER = {
  pelvis: 'pelvis', torso: 'torso', head: 'head', upperArmL: 'upperArm', lowerArmL: 'lowerArm', upperArmR: 'upperArm', lowerArmR: 'lowerArm',
  upperLegL: 'upperLeg', lowerLegL: 'lowerLeg', upperLegR: 'upperLeg', lowerLegR: 'lowerLeg',
};
export const PART_NAMES = Object.keys(PART_BUILDER);

function normVariant(variant) { return ((variant | 0) % VARIANT_COUNT + VARIANT_COUNT) % VARIANT_COUNT; }
function partGeometry(builder, v, shirtHex) {
  const key = builder + '|' + v + '|' + shirtHex;
  let g = _baked.get(key);
  if (!g) {
    const style = STYLE[v % STYLE_COUNT];
    const skin = SKINS[Math.floor(v / STYLE_COUNT) % SKINS.length];
    g = bakeTree(BUILDERS[builder](style, skin, shirtHex));
    _baked.set(key, g);
  }
  return g;
}

const _hexCache = new Map();
function shirtHexOf(shirtColor) {
  let h = _hexCache.get(shirtColor);
  if (h === undefined) { h = '#' + new THREE.Color(shirtColor).getHexString(); if (_hexCache.size < 512) _hexCache.set(shirtColor, h); }
  return h;
}

/** FIX-HITCH2 (ragdoll pool): give existing part meshes (from createCharacterParts) another character's look in place:
 *  only the shared baked geometries are swapped, no new Mesh/Object3D. */
export function retargetCharacterParts(parts, { shirtColor = '#3355aa', variant = 0 } = {}) {
  const v = normVariant(variant);
  const shirtHex = shirtHexOf(shirtColor);
  for (const name of PART_NAMES) { const m = parts[name]; if (m) { m.geometry = partGeometry(PART_BUILDER[name], v, shirtHex); m.castShadow = true; m.visible = true; } }
  return parts;
}

/** All body parts for one character (see header for origin conventions). Each part is a single Mesh. */
export function createCharacterParts({ shirtColor = '#3355aa', variant = 0 } = {}) {
  const v = normVariant(variant);
  const shirtHex = shirtHexOf(shirtColor);
  const parts = {};
  for (const name of PART_NAMES) {
    const m = new THREE.Mesh(partGeometry(PART_BUILDER[name], v, shirtHex), characterMaterial());
    m.name = name; m.castShadow = true;
    parts[name] = m;
  }
  return { parts, dims: DIMS, style: STYLE[v % STYLE_COUNT].name };
}

/** Joint positions of the standing rest pose, relative to the pelvis origin (character space). */
export function restJointOffsets(out = {}) {
  const D = DIMS;
  const set = (k, x, y, z) => { (out[k] || (out[k] = new THREE.Vector3())).set(x, y, z); };
  set('pelvis', 0, 0, 0);
  set('torso', 0, D.waistY, 0);
  set('head', 0, D.waistY + D.neckY, 0);
  set('upperArmL', D.shoulderX, D.waistY + D.shoulderY, 0);
  set('upperArmR', -D.shoulderX, D.waistY + D.shoulderY, 0);
  set('lowerArmL', D.shoulderX, D.waistY + D.shoulderY - D.upperArm, 0);
  set('lowerArmR', -D.shoulderX, D.waistY + D.shoulderY - D.upperArm, 0);
  set('upperLegL', D.hipX, 0, 0);
  set('upperLegR', -D.hipX, 0, 0);
  set('lowerLegL', D.hipX, -D.upperLeg, 0);
  set('lowerLegR', -D.hipX, -D.upperLeg, 0);
  return out;
}

// ---------------------------------------------------------------- seated driver
const _down = new THREE.Vector3(0, -1, 0);
const _up = new THREE.Vector3(0, 1, 0);

function aimLimb(obj, from, to) {
  const d = new THREE.Vector3().subVectors(to, from).normalize();
  obj.position.copy(from);
  obj.quaternion.setFromUnitVectors(_down, d);
}

/** Two-bone IK: returns elbow/knee position. pole = preferred bend direction. */
function solveTwoBone(s, h, a, b, pole) {
  const sh = new THREE.Vector3().subVectors(h, s);
  let d = sh.length();
  d = Math.min(d, a + b - 1e-4);
  const dir = sh.normalize();
  const x = (a * a - b * b + d * d) / (2 * d);
  const hh = Math.sqrt(Math.max(0, a * a - x * x));
  const perp = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
  return new THREE.Vector3().copy(s).addScaledVector(dir, x).addScaledVector(perp, hh);
}

/**
 * Sitting driver, origin = hip/seat point, facing +Z, hands on the steering-wheel rim at 10-and-2.
 * @returns {{root: THREE.Group, head: THREE.Object3D, dispose: Function}}
 */
export function createSeatedDriver({ shirtColor = '#3355aa', variant = 0 } = {}) {
  const v = normVariant(variant);
  const shirtHex = '#' + new THREE.Color(shirtColor).getHexString();
  const key = 'seated|' + v + '|' + shirtHex;
  let entry = _baked.get(key);
  if (!entry) {
    const posed = poseSeated(createCharacterParts({ shirtColor: shirtHex, variant: v }).parts);
    entry = {
      body: bakeTree(posed.root, (o) => o.name === 'head'),
      headPos: posed.head.position.clone(), headQuat: posed.head.quaternion.clone(),
    };
    _baked.set(key, entry);
  }
  const root = new THREE.Group();
  root.name = 'driver';
  const body = new THREE.Mesh(entry.body, characterMaterial());
  body.castShadow = true; body.name = 'driverBody';
  const head = new THREE.Mesh(partGeometry('head', v, shirtHex), characterMaterial());
  head.castShadow = true; head.name = 'head';
  head.position.copy(entry.headPos); head.quaternion.copy(entry.headQuat);
  root.add(body, head);
  return { root, head, body, dispose() { root.parent?.remove(root); } };
}

/** Pose character parts into the sitting pose (helper for baking). */
function poseSeated(parts) {
  const D = DIMS;
  const root = new THREE.Group();
  for (const k in parts) root.add(parts[k]);

  // pelvis at origin, upright
  parts.pelvis.position.set(0, 0, 0);
  // torso leaning back
  const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -SEAT_RECLINE);
  parts.torso.position.set(0, D.waistY, 0);
  parts.torso.quaternion.copy(lean);
  const torsoUp = new THREE.Vector3(0, 1, 0).applyQuaternion(lean);
  // head: counter the recline so the eyes look at the road
  const neck = new THREE.Vector3(0, D.waistY, 0).addScaledVector(torsoUp, D.neckY);
  parts.head.position.copy(neck);
  parts.head.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.06);

  // arms -> steering wheel rim
  const hp = SEATED_HAND_POS;
  for (const side of [1, -1]) {
    const sh = new THREE.Vector3(side * D.shoulderX, D.shoulderY, 0).applyQuaternion(lean).add(new THREE.Vector3(0, D.waistY, 0));
    const hand = new THREE.Vector3(side * hp.x, hp.y, hp.z);
    const a = D.upperArm, b = D.lowerArm + D.handOffset;
    const elbow = solveTwoBone(sh, hand, a, b, new THREE.Vector3(side * 0.8, -1, -0.2));
    const ua = side > 0 ? parts.upperArmL : parts.upperArmR;
    const la = side > 0 ? parts.lowerArmL : parts.lowerArmR;
    aimLimb(ua, sh, elbow);
    aimLimb(la, elbow, hand);
    // roll the forearm so the thumb points up/inwards over the rim
    const fdir = new THREE.Vector3().subVectors(hand, elbow).normalize();
    la.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(fdir, side * 0.4));
  }
  // legs: thighs forward, shins down to the pedals
  for (const side of [1, -1]) {
    const hip = new THREE.Vector3(side * D.hipX, 0, 0);
    const knee = new THREE.Vector3(side * (D.hipX + 0.02), 0.07, D.upperLeg - 0.01);
    const ankle = new THREE.Vector3(side * (D.hipX + 0.03), 0.07 - D.lowerLeg * 0.86, knee.z + D.lowerLeg * 0.5);
    const ul = side > 0 ? parts.upperLegL : parts.upperLegR;
    const ll = side > 0 ? parts.lowerLegL : parts.lowerLegR;
    aimLimb(ul, hip, knee);
    aimLimb(ll, knee, ankle);
  }
  return { root, head: parts.head };
}

/** Assemble parts into a standing pose (used by dev scenes / podiums). Returns a Group with origin on the ground. */
export function createStandingCharacter({ shirtColor = '#3355aa', variant = 0, armsOut = 0.35 } = {}) {
  const { parts } = createCharacterParts({ shirtColor, variant });
  const offs = restJointOffsets();
  const root = new THREE.Group();
  const body = new THREE.Group();
  body.position.y = DIMS.hipHeight;
  root.add(body);
  for (const k in parts) { body.add(parts[k]); parts[k].position.copy(offs[k]); }
  // arms slightly out (A-pose), elbows following the upper arms
  for (const side of [1, -1]) {
    const ua = side > 0 ? parts.upperArmL : parts.upperArmR;
    const la = side > 0 ? parts.lowerArmL : parts.lowerArmR;
    ua.rotation.z = side * armsOut;
    const elbow = new THREE.Vector3(0, -DIMS.upperArm, 0).applyEuler(ua.rotation).add(ua.position);
    la.position.copy(elbow); la.rotation.z = side * armsOut * 0.7; la.rotation.x = -0.25;
  }
  return { root, parts, dispose() { root.parent?.remove(root); } };
}
