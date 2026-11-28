// Deterministic seeded RNG. ALL procedural generation that must match across
// network peers (tracks, prop placement, playlists, AI names...) MUST use this, never Math.random.

/** 32-bit string hash (FNV-1a). */
export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32-based RNG with helpers. */
export function makeRng(seed) {
  let s = (typeof seed === 'string' ? hashString(seed) : (seed >>> 0)) || 0x9e3779b9;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    /** float in [a,b) */
    range: (a, b) => a + (b - a) * next(),
    /** int in [a,b] inclusive */
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
    sign: () => (next() < 0.5 ? -1 : 1),
    /** gaussian-ish (sum of 3) in about [-1,1] */
    gauss: () => (next() + next() + next()) / 1.5 - 1,
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    },
    /** derive an independent child rng */
    fork: (label = '') => makeRng((Math.floor(next() * 4294967296) ^ hashString(String(label))) >>> 0),
  };
}

/** Simple deterministic 2D value noise in [0,1], for terrain/texture variation. */
export function valueNoise2D(seed) {
  const perm = new Uint8Array(512);
  const r = makeRng(seed);
  const p = [...Array(256).keys()];
  r.shuffle(p);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const fade = (t) => t * t * (3 - 2 * t);
  const val = (x, y) => perm[(perm[x & 255] + y) & 255] / 255;
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const a = val(xi, yi), b = val(xi + 1, yi), c = val(xi, yi + 1), d = val(xi + 1, yi + 1);
    const u = fade(xf), v = fade(yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}
