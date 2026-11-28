// Per-bodyStyle shape definitions for the procedural car builder (owned by CARS).
// A style is a function of spec.dims returning a list of cross-section KEYS from the front (+z) to the rear (-z)
// plus feature flags. The builder lofts rings between keys (see CarModel.js / buildBody).
//
// Key fields (absolute, car-local meters; ground at y0 = -wheelRadius):
//   z      station position           zone   zone of the span from this key to the next one
//   yb     body bottom                W      side half-width (at the sill/side)
//   belt   shoulder/beltline height   top    height of the top surface at the centerline (hood/roof/deck)
//   gW     half-width where the top surface starts (glass base for cabins, hood edge otherwise)
//   railX/railY  roof-rail (cabin top edge) point      topW   half-width of the flat top
//   crown  extra height at the centerline              bulge  side bulge at mid height
// Zones: nose | hood | wind | roof | back | deck | tail | bed | cabback | step
//   wind = windshield glass, back = rear glass, roof = side glass area (segment 8), deck = trunk lid.

function base(d) {
  const y0 = -d.wheelRadius;
  return { y0, yb: y0 + d.rideHeight, hw: d.width / 2, roofY: y0 + d.height };
}

// helpers to create keys
function hoodKey(z, zone, { yb, W, belt, top, crown = 0.012, gIn = 0.06, bulge = 0.0, flat = 0.55 }) {
  return { z, zone, yb, W, belt, top, gW: W - gIn, railX: W - gIn - 0.1, railY: belt + (top - belt) * 0.7, topW: W * flat, crown, bulge };
}
function cabKey(z, zone, { yb, W, belt, roof, gW, roofW, crown = 0.015, rail = 0.05, bulge = 0.0 }) {
  return { z, zone, yb, W, belt, top: roof, gW, railX: roofW + rail * 0.9, railY: roof - rail, topW: roofW, crown, bulge };
}

export const STYLES = {
  // 1971 big-block coupe: long hood with scoop, fastback-ish roof, short deck with ducktail, coke-bottle hips.
  muscle(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 1.05, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 0.80, roof = roofY - 0.015;
    const keys = [
      hoodKey(zF, 'nose', { yb: yb + 0.07, W: hw - 0.09, belt: belt - 0.11, top: belt - 0.10, crown: 0.0 }),
      hoodKey(zF - 0.05, 'hood', { yb: yb + 0.04, W: hw - 0.05, belt: belt - 0.05, top: belt - 0.035 }),
      hoodKey(zF - 0.30, 'hood', { yb, W: hw - 0.02, belt: belt - 0.01, top: belt + 0.02 }),
      hoodKey(d.wheelbase / 2, 'hood', { yb, W: hw - 0.01, belt, top: belt + 0.035 }),
      hoodKey(0.45, 'wind', { yb, W: hw - 0.015, belt: belt + 0.005, top: belt + 0.045 }),
      cabKey(-0.28, 'roof', { yb, W: hw - 0.02, belt: belt + 0.01, roof, gW: hw - 0.12, roofW: hw - 0.31 }),
      cabKey(-0.88, 'back', { yb, W: hw - 0.005, belt: belt + 0.015, roof: roof - 0.01, gW: hw - 0.12, roofW: hw - 0.32, bulge: 0.02 }),
      hoodKey(-1.62, 'deck', { yb, W: hw, belt: belt + 0.02, top: belt + 0.06, bulge: 0.02 }),
      hoodKey(-2.18, 'deck', { yb, W: hw - 0.02, belt: belt + 0.03, top: belt + 0.07 }),
      hoodKey(zR + 0.07, 'tail', { yb: yb + 0.03, W: hw - 0.04, belt: belt + 0.04, top: belt + 0.075, crown: 0.0 }),
      hoodKey(zR, 'tail', { yb: yb + 0.06, W: hw - 0.07, belt: belt - 0.01, top: belt + 0.02, crown: 0.0 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.045, sill: 0.05, flare: 0.015, archGap: 0.07,
      doors: [0.42, -0.72], sideGlass: [[-0.28, -0.86]], bPillars: [],
      lamps: { type: 'round', y: belt - 0.21, x: hw - 0.27, r: 0.085, quad: true },
      tails: { type: 'bar', y: belt - 0.06, h: 0.09, x0: 0.18, x1: hw - 0.12 },
      grille: { y0: yb + 0.16, y1: belt - 0.13, x: hw - 0.12, kind: 'bars', chrome: true },
      bumpers: { kind: 'chrome', y: yb + 0.12, h: 0.11, depth: 0.12 },
      scoop: true, spoiler: null, exhausts: 2, rim: 'mag5', tireW: 0.27, whitewall: false, raisedLetters: true,
      livery: ['stripes', 'flames', 'stripes'], seatColor: '#2a2a2a', mirrorsAt: 0.40,
    };
  },

  // Boxy 80s RWD sedan: three-box, upright greenhouse, rectangular lights, black rubber bumpers.
  sedan(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 0.95, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 0.80, roof = roofY - 0.012;
    const keys = [
      hoodKey(zF, 'nose', { yb: yb + 0.05, W: hw - 0.05, belt: belt - 0.06, top: belt - 0.055, crown: 0, flat: 0.7 }),
      hoodKey(zF - 0.035, 'hood', { yb: yb + 0.02, W: hw - 0.02, belt: belt - 0.02, top: belt - 0.012, flat: 0.7 }),
      hoodKey(d.wheelbase / 2, 'hood', { yb, W: hw - 0.005, belt, top: belt + 0.012, flat: 0.72 }),
      hoodKey(0.72, 'wind', { yb, W: hw - 0.005, belt: belt + 0.005, top: belt + 0.02, flat: 0.72 }),
      cabKey(0.12, 'roof', { yb, W: hw - 0.005, belt: belt + 0.008, roof, gW: hw - 0.09, roofW: hw - 0.20, rail: 0.035 }),
      cabKey(-1.02, 'back', { yb, W: hw - 0.005, belt: belt + 0.01, roof, gW: hw - 0.09, roofW: hw - 0.20, rail: 0.035 }),
      hoodKey(-1.42, 'deck', { yb, W: hw - 0.005, belt: belt + 0.012, top: belt + 0.03, flat: 0.75 }),
      hoodKey(zR + 0.04, 'tail', { yb: yb + 0.02, W: hw - 0.02, belt: belt + 0.01, top: belt + 0.03, crown: 0, flat: 0.75 }),
      hoodKey(zR, 'tail', { yb: yb + 0.05, W: hw - 0.045, belt: belt - 0.02, top: belt + 0.005, crown: 0, flat: 0.75 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.03, sill: 0.04, flare: 0.0, archGap: 0.06,
      doors: [0.70, -0.30], rearDoor: [-0.30, -1.15], sideGlass: [[0.12, -1.0]], bPillars: [-0.30],
      lamps: { type: 'rect', y: belt - 0.15, x: hw - 0.24, w: 0.30, h: 0.13 },
      tails: { type: 'block', y: belt - 0.12, h: 0.16, x0: hw - 0.42, x1: hw - 0.06 },
      grille: { y0: yb + 0.20, y1: belt - 0.09, x: hw - 0.42, kind: 'egg', chrome: false },
      bumpers: { kind: 'black', y: yb + 0.12, h: 0.13, depth: 0.12 },
      scoop: false, spoiler: null, exhausts: 1, rim: 'steelie', tireW: 0.22, whitewall: false,
      livery: ['sidestripe', 'twotone', 'checker'], seatColor: '#6b4a2a', mirrorsAt: 0.66,
    };
  },

  // Late-80s sports coupe: low nose with pop-up headlights, long raked windshield, hatch glass, lip spoiler.
  coupe(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 1.0, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 0.70, roof = roofY - 0.012;
    const keys = [
      hoodKey(zF, 'nose', { yb: yb + 0.06, W: hw - 0.10, belt: y0 + 0.50, top: y0 + 0.51, crown: 0, flat: 0.6 }),
      hoodKey(zF - 0.06, 'hood', { yb: yb + 0.03, W: hw - 0.05, belt: y0 + 0.555, top: y0 + 0.565, flat: 0.62 }),
      hoodKey(zF - 0.5, 'hood', { yb, W: hw - 0.01, belt: y0 + 0.64, top: y0 + 0.64, flat: 0.62 }),
      hoodKey(0.55, 'wind', { yb, W: hw, belt: belt + 0.01, top: belt + 0.02, flat: 0.62 }),
      cabKey(-0.32, 'roof', { yb, W: hw - 0.005, belt: belt + 0.02, roof, gW: hw - 0.12, roofW: hw - 0.29 }),
      cabKey(-0.80, 'back', { yb, W: hw, belt: belt + 0.025, roof: roof - 0.01, gW: hw - 0.12, roofW: hw - 0.30 }),
      hoodKey(-1.78, 'deck', { yb, W: hw - 0.01, belt: belt + 0.035, top: belt + 0.06, flat: 0.65 }),
      hoodKey(zR + 0.05, 'tail', { yb: yb + 0.03, W: hw - 0.04, belt: belt + 0.035, top: belt + 0.06, crown: 0, flat: 0.65 }),
      hoodKey(zR, 'tail', { yb: yb + 0.06, W: hw - 0.07, belt: belt, top: belt + 0.02, crown: 0, flat: 0.65 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.04, sill: 0.05, flare: 0.01, archGap: 0.06,
      doors: [0.52, -0.62], sideGlass: [[-0.32, -0.78]], bPillars: [],
      lamps: { type: 'popup', y: y0 + 0.60, x: hw - 0.32, w: 0.34, h: 0.11, z: zF - 0.32 },
      tails: { type: 'strip', y: belt - 0.06, h: 0.09, x0: 0.0, x1: hw - 0.06 },
      grille: { y0: yb + 0.10, y1: yb + 0.20, x: hw - 0.35, kind: 'slot', chrome: false },
      bumpers: { kind: 'body', y: yb + 0.07, h: 0.12, depth: 0.10 },
      scoop: false, spoiler: { kind: 'lip' }, exhausts: 2, rim: 'turbine', tireW: 0.23, whitewall: false,
      livery: ['sidestripe', 'stripes', 'checker'], seatColor: '#1c1c22', mirrorsAt: 0.48,
    };
  },

  // Lifted 4x4 pickup: tall nose, upright cab, open bed, roll bar with a light bar, fender flares.
  pickup(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 0.95, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 1.24, roof = roofY - 0.012;
    const bedFloor = y0 + 1.0, bedWall = belt + 0.02;
    const cabRear = -0.52;
    const bed = (z, zone, o = {}) => ({ z, zone, yb, W: hw - 0.01, belt: bedWall, top: bedFloor, gW: hw - 0.04, railX: hw - 0.08, railY: bedWall, topW: hw - 0.09, crown: 0, bulge: 0, ...o });
    const keys = [
      hoodKey(zF, 'nose', { yb: yb + 0.06, W: hw - 0.06, belt: belt - 0.05, top: belt - 0.045, crown: 0, flat: 0.75 }),
      hoodKey(zF - 0.04, 'hood', { yb: yb + 0.03, W: hw - 0.03, belt: belt - 0.015, top: belt, flat: 0.75 }),
      hoodKey(d.wheelbase / 2, 'hood', { yb, W: hw - 0.02, belt, top: belt + 0.03, flat: 0.72 }),
      hoodKey(0.92, 'wind', { yb, W: hw - 0.02, belt: belt + 0.005, top: belt + 0.035, flat: 0.72 }),
      cabKey(0.42, 'roof', { yb, W: hw - 0.02, belt: belt + 0.01, roof, gW: hw - 0.10, roofW: hw - 0.22, rail: 0.04 }),
      cabKey(cabRear, 'cabback', { yb, W: hw - 0.02, belt: belt + 0.01, roof, gW: hw - 0.10, roofW: hw - 0.22, rail: 0.04 }),
      cabKey(cabRear, 'step', { yb, W: hw - 0.02, belt: belt + 0.01, roof: belt + 0.03, gW: hw - 0.10, roofW: hw - 0.22, rail: 0.01 }),
      bed(cabRear, 'step', { W: hw - 0.02 }),
      bed(cabRear - 0.08, 'bed'),
      bed(zR + 0.04, 'bed', { W: hw - 0.02 }),
      bed(zR, 'tail', { W: hw - 0.04, yb: yb + 0.04 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.03, sill: 0.06, flare: 0.05, archGap: 0.08,
      doors: [0.90, -0.48], sideGlass: [[0.42, -0.50]], bPillars: [],
      lamps: { type: 'rect', y: belt - 0.17, x: hw - 0.25, w: 0.28, h: 0.16 },
      tails: { type: 'vbar', y: belt - 0.14, h: 0.24, x0: hw - 0.10, x1: hw - 0.02 },
      grille: { y0: yb + 0.26, y1: belt - 0.08, x: hw - 0.42, kind: 'cross', chrome: true },
      bumpers: { kind: 'chrome', y: yb + 0.10, h: 0.17, depth: 0.16, guard: true },
      scoop: false, spoiler: { kind: 'rollbar', z: cabRear - 0.18, y0: bedWall, y1: roof + 0.10 }, exhausts: 1, rim: 'spoke8', tireW: 0.34, whitewall: false, raisedLetters: true,
      tailCapPanel: 'trunk', livery: ['flames', 'stripes', 'checker'], seatColor: '#5a3a24', mirrorsAt: 0.86, bedFloor, cabRear,
    };
  },

  // Wood-panel station wagon: long roof, D-pillar, steep tailgate, whitewalls, roof rack.
  wagon(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 1.0, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 0.82, roof = roofY - 0.06; // roof rack adds height on top
    const keys = [
      hoodKey(zF, 'nose', { yb: yb + 0.06, W: hw - 0.06, belt: belt - 0.07, top: belt - 0.065, crown: 0, flat: 0.7 }),
      hoodKey(zF - 0.04, 'hood', { yb: yb + 0.03, W: hw - 0.03, belt: belt - 0.025, top: belt - 0.015, flat: 0.7 }),
      hoodKey(d.wheelbase / 2, 'hood', { yb, W: hw - 0.01, belt, top: belt + 0.015, flat: 0.7 }),
      hoodKey(0.82, 'wind', { yb, W: hw - 0.01, belt: belt + 0.005, top: belt + 0.025, flat: 0.7 }),
      cabKey(0.18, 'roof', { yb, W: hw - 0.01, belt: belt + 0.01, roof, gW: hw - 0.10, roofW: hw - 0.22, rail: 0.04 }),
      cabKey(zR + 0.30, 'back', { yb, W: hw - 0.01, belt: belt + 0.01, roof: roof - 0.005, gW: hw - 0.10, roofW: hw - 0.22, rail: 0.04 }),
      hoodKey(zR + 0.14, 'tail', { yb, W: hw - 0.015, belt: belt + 0.01, top: belt + 0.03, flat: 0.75 }),
      hoodKey(zR + 0.03, 'tail', { yb: yb + 0.02, W: hw - 0.03, belt: belt, top: belt + 0.02, crown: 0, flat: 0.75 }),
      hoodKey(zR, 'tail', { yb: yb + 0.05, W: hw - 0.05, belt: belt - 0.02, top: belt, crown: 0, flat: 0.75 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.035, sill: 0.05, flare: 0.0, archGap: 0.07,
      doors: [0.80, -0.32], rearDoor: [-0.32, -1.25], sideGlass: [[0.18, -1.24], [-1.32, zR + 0.36]], bPillars: [-0.32],
      lamps: { type: 'round', y: belt - 0.17, x: hw - 0.24, r: 0.09, quad: false },
      tails: { type: 'vbar', y: belt - 0.13, h: 0.22, x0: hw - 0.14, x1: hw - 0.04 },
      grille: { y0: yb + 0.17, y1: belt - 0.10, x: hw - 0.36, kind: 'bars', chrome: true },
      bumpers: { kind: 'chrome', y: yb + 0.11, h: 0.12, depth: 0.13 },
      scoop: false, spoiler: null, roofRack: true, exhausts: 1, rim: 'dogdish', tireW: 0.23, whitewall: true,
      trunkZones: ['back'], livery: ['wood', 'wood', 'wood'], seatColor: '#8a5a32', mirrorsAt: 0.78,
    };
  },

  // Tiny hot hatch: short nose, tall glassy cabin, near-vertical hatch, roof spoiler, white rims.
  hatch(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 0.75, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 0.80, roof = roofY - 0.012;
    const keys = [
      hoodKey(zF, 'nose', { yb: yb + 0.05, W: hw - 0.07, belt: y0 + 0.62, top: y0 + 0.625, crown: 0, flat: 0.65 }),
      hoodKey(zF - 0.05, 'hood', { yb: yb + 0.02, W: hw - 0.03, belt: y0 + 0.67, top: y0 + 0.68, flat: 0.65 }),
      hoodKey(0.92, 'wind', { yb, W: hw - 0.005, belt: belt - 0.01, top: belt + 0.005, flat: 0.65 }),
      cabKey(0.22, 'roof', { yb, W: hw - 0.005, belt, roof, gW: hw - 0.09, roofW: hw - 0.21, rail: 0.04 }),
      cabKey(-1.40, 'back', { yb, W: hw - 0.005, belt: belt + 0.01, roof: roof - 0.005, gW: hw - 0.09, roofW: hw - 0.21, rail: 0.04 }),
      hoodKey(-1.70, 'tail', { yb, W: hw - 0.01, belt: belt + 0.01, top: belt + 0.03, flat: 0.7 }),
      hoodKey(zR + 0.03, 'tail', { yb: yb + 0.02, W: hw - 0.025, belt: belt - 0.01, top: belt + 0.01, crown: 0, flat: 0.7 }),
      hoodKey(zR, 'tail', { yb: yb + 0.05, W: hw - 0.045, belt: belt - 0.04, top: belt - 0.02, crown: 0, flat: 0.7 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.035, sill: 0.04, flare: 0.025, archGap: 0.06,
      doors: [0.90, -0.42], sideGlass: [[0.22, -1.38]], bPillars: [-0.42],
      lamps: { type: 'round', y: y0 + 0.50, x: hw - 0.22, r: 0.085, quad: false },
      tails: { type: 'block', y: belt - 0.12, h: 0.16, x0: hw - 0.30, x1: hw - 0.05 },
      grille: { y0: y0 + 0.44, y1: y0 + 0.58, x: hw - 0.34, kind: 'slot', chrome: false, redline: true },
      bumpers: { kind: 'black', y: yb + 0.10, h: 0.13, depth: 0.11 },
      scoop: false, spoiler: { kind: 'roof' }, exhausts: 1, rim: 'cross4', tireW: 0.21, whitewall: false,
      trunkZones: ['back'], livery: ['checker', 'sidestripe', 'stripes'], seatColor: '#b81e1e', mirrorsAt: 0.86,
    };
  },

  // Boxy delivery van: stubby nose, big upright windshield, slab sides (huge sponsor space).
  van(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 0.85, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 1.06, roof = roofY - 0.012;
    const keys = [
      hoodKey(zF, 'nose', { yb: yb + 0.06, W: hw - 0.06, belt: y0 + 0.92, top: y0 + 0.93, crown: 0, flat: 0.75 }),
      hoodKey(zF - 0.05, 'hood', { yb: yb + 0.03, W: hw - 0.03, belt: y0 + 0.97, top: y0 + 0.985, flat: 0.75 }),
      hoodKey(1.88, 'wind', { yb, W: hw - 0.01, belt: belt, top: belt + 0.02, flat: 0.75 }),
      cabKey(1.30, 'roof', { yb, W: hw - 0.01, belt: belt + 0.005, roof, gW: hw - 0.06, roofW: hw - 0.12, rail: 0.05 }),
      cabKey(zR + 0.05, 'tail', { yb, W: hw - 0.01, belt: belt + 0.005, roof, gW: hw - 0.06, roofW: hw - 0.12, rail: 0.05 }),
      cabKey(zR, 'tail', { yb: yb + 0.04, W: hw - 0.04, belt: belt - 0.02, roof: roof - 0.03, gW: hw - 0.08, roofW: hw - 0.14, rail: 0.05 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.03, sill: 0.05, flare: 0.0, archGap: 0.07,
      doors: [1.86, 0.80], sideGlass: [[1.30, 0.82]], bPillars: [],
      lamps: { type: 'rect', y: y0 + 0.80, x: hw - 0.24, w: 0.26, h: 0.15 },
      tails: { type: 'vbar', y: belt - 0.25, h: 0.30, x0: hw - 0.12, x1: hw - 0.03 },
      grille: { y0: y0 + 0.60, y1: y0 + 0.86, x: hw - 0.40, kind: 'slats', chrome: false },
      bumpers: { kind: 'black', y: yb + 0.12, h: 0.16, depth: 0.14 },
      scoop: false, spoiler: null, exhausts: 1, rim: 'van', tireW: 0.25, whitewall: false,
      livery: ['van', 'van', 'van'], seatColor: '#3a3a3a', mirrorsAt: 1.80, bigMirrors: true,
    };
  },

  // 1985 mid-engine wedge supercar: knife nose, raked glass, louvered engine deck, big wing.
  wedge(d) {
    const { y0, yb, hw, roofY } = base(d);
    const fo = 1.0, zF = d.wheelbase / 2 + fo, zR = -(d.length - d.wheelbase - fo) - d.wheelbase / 2;
    const belt = y0 + 0.74, roof = roofY - 0.01;
    const keys = [
      // knife nose rising into raised front fenders (the tyres need ~0.75 m of fender), hood dips between them
      hoodKey(zF, 'nose', { yb: yb + 0.06, W: hw - 0.14, belt: y0 + 0.40, top: y0 + 0.405, crown: 0, flat: 0.6 }),
      hoodKey(zF - 0.05, 'hood', { yb: yb + 0.03, W: hw - 0.07, belt: y0 + 0.45, top: y0 + 0.445, flat: 0.6 }),
      hoodKey(zF - 0.45, 'hood', { yb, W: hw - 0.02, belt: y0 + 0.64, top: y0 + 0.58, flat: 0.5 }),
      hoodKey(d.wheelbase / 2, 'hood', { yb, W: hw - 0.005, belt: y0 + 0.79, top: y0 + 0.69, flat: 0.45 }),
      hoodKey(0.50, 'wind', { yb, W: hw, belt: y0 + 0.78, top: y0 + 0.73, flat: 0.5 }),
      cabKey(-0.42, 'roof', { yb, W: hw, belt: belt + 0.03, roof, gW: hw - 0.15, roofW: hw - 0.34, rail: 0.04 }),
      cabKey(-0.82, 'back', { yb, W: hw, belt: belt + 0.04, roof: roof - 0.01, gW: hw - 0.15, roofW: hw - 0.34, rail: 0.04 }),
      hoodKey(-1.12, 'deck', { yb, W: hw, belt: y0 + 0.81, top: y0 + 0.83, flat: 0.62, gIn: 0.12 }),
      hoodKey(-1.65, 'deck', { yb, W: hw, belt: y0 + 0.82, top: y0 + 0.82, flat: 0.62, gIn: 0.12 }),
      hoodKey(zR + 0.06, 'tail', { yb: yb + 0.03, W: hw - 0.02, belt: y0 + 0.78, top: y0 + 0.79, flat: 0.65, crown: 0 }),
      hoodKey(zR, 'tail', { yb: yb + 0.06, W: hw - 0.05, belt: y0 + 0.73, top: y0 + 0.73, crown: 0, flat: 0.65 }),
    ];
    return {
      keys, zF, zR, belt, shoulder: 0.03, sill: 0.06, flare: 0.0, archGap: 0.05,
      doors: [0.45, -0.75], sideGlass: [[-0.42, -0.80]], bPillars: [],
      lamps: { type: 'slit', y: y0 + 0.36, x: hw - 0.30, w: 0.36, h: 0.05 },
      tails: { type: 'strip', y: belt - 0.15, h: 0.08, x0: 0.0, x1: hw - 0.06 },
      grille: { y0: yb + 0.08, y1: yb + 0.16, x: hw - 0.40, kind: 'slot', chrome: false },
      bumpers: { kind: 'black', y: yb + 0.05, h: 0.09, depth: 0.08 },
      scoop: false, spoiler: { kind: 'wing' }, louvers: true, exhausts: 4, rim: 'mesh', tireW: 0.28, whitewall: false,
      livery: ['sidestripe', 'stripes', 'checker'], seatColor: '#c8b48a', mirrorsAt: 0.44,
    };
  },
};

export function getStyle(spec) {
  const f = STYLES[spec.bodyStyle] || STYLES.sedan;
  return f(spec.dims);
}
