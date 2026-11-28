// Car roster. Shared by vehicle physics (src/vehicle), car models (src/cars), audio and UI.
// Contract fields (do not rename): id, name, desc, bodyStyle, dims.*, stats.*, engine.*
// All original designs. Units: meters, kg, km/h.
//
// dims:   length, width, height (roof), wheelbase, track (wheel spacing L-R), wheelRadius, rideHeight (body bottom to ground)
// stats:  0..10 bars shown in garage UI (speed, accel, handling, strength) — physics tuning lives in vehicle module
// engine: cylinders, idleRpm, redline, gears, character ('v8'|'i4'|'i6'|'v6'|'boxer'|'diesel') — used by audio synth

export const CAR_SPECS = [
  {
    id: 'brute', name: 'Brute Cutlass', desc: '1971 big-block muscle. Heavy, loud, unstoppable.',
    bodyStyle: 'muscle', mass: 1650,
    dims: { length: 4.9, width: 1.95, height: 1.32, wheelbase: 2.9, track: 1.62, wheelRadius: 0.36, rideHeight: 0.22 },
    stats: { speed: 8, accel: 7, handling: 5, strength: 8 },
    engine: { cylinders: 8, idleRpm: 750, redline: 6200, gears: 4, character: 'v8' },
  },
  {
    id: 'vandal', name: 'Vandal 240', desc: 'Boxy 80s rear-drive sedan. Drifts like a dream.',
    bodyStyle: 'sedan', mass: 1380,
    dims: { length: 4.75, width: 1.75, height: 1.42, wheelbase: 2.75, track: 1.48, wheelRadius: 0.33, rideHeight: 0.2 },
    stats: { speed: 6, accel: 6, handling: 8, strength: 6 },
    engine: { cylinders: 4, idleRpm: 850, redline: 6500, gears: 5, character: 'i4' },
  },
  {
    id: 'stallion', name: 'Stallion GT', desc: 'Late-80s sports coupe with pop-up lights. Fast but fragile.',
    bodyStyle: 'coupe', mass: 1250,
    dims: { length: 4.4, width: 1.8, height: 1.22, wheelbase: 2.5, track: 1.52, wheelRadius: 0.33, rideHeight: 0.16 },
    stats: { speed: 9, accel: 8, handling: 8, strength: 4 },
    engine: { cylinders: 6, idleRpm: 900, redline: 7400, gears: 5, character: 'v6' },
  },
  {
    id: 'hauler', name: 'Hauler 4x4', desc: 'Lifted pickup. Rams anything, corners like a fridge.',
    bodyStyle: 'pickup', mass: 2100,
    dims: { length: 5.2, width: 2.0, height: 1.85, wheelbase: 3.1, track: 1.7, wheelRadius: 0.44, rideHeight: 0.42 },
    stats: { speed: 6, accel: 6, handling: 4, strength: 10 },
    engine: { cylinders: 8, idleRpm: 700, redline: 5200, gears: 4, character: 'v8' },
  },
  {
    id: 'mule', name: 'Family Mule', desc: 'Wood-panel station wagon. Dad\'s pride. Surprisingly tough.',
    bodyStyle: 'wagon', mass: 1700,
    dims: { length: 5.1, width: 1.9, height: 1.45, wheelbase: 2.95, track: 1.58, wheelRadius: 0.34, rideHeight: 0.21 },
    stats: { speed: 5, accel: 5, handling: 5, strength: 9 },
    engine: { cylinders: 6, idleRpm: 700, redline: 5500, gears: 3, character: 'i6' },
  },
  {
    id: 'bug', name: 'Zippo Hatch', desc: 'Tiny hot hatch. Quick, nimble, folds like paper.',
    bodyStyle: 'hatch', mass: 950,
    dims: { length: 3.8, width: 1.65, height: 1.38, wheelbase: 2.35, track: 1.42, wheelRadius: 0.3, rideHeight: 0.17 },
    stats: { speed: 6, accel: 8, handling: 9, strength: 3 },
    engine: { cylinders: 4, idleRpm: 950, redline: 7800, gears: 5, character: 'i4' },
  },
  {
    id: 'boxer', name: 'Boxer Van', desc: 'Delivery van. A brick with wheels. Great for derby.',
    bodyStyle: 'van', mass: 2200,
    dims: { length: 5.0, width: 2.0, height: 2.1, wheelbase: 3.0, track: 1.68, wheelRadius: 0.36, rideHeight: 0.24 },
    stats: { speed: 5, accel: 4, handling: 3, strength: 10 },
    engine: { cylinders: 6, idleRpm: 650, redline: 5000, gears: 4, character: 'diesel' },
  },
  {
    id: 'wedge', name: 'Lazer Wedge', desc: '1985 mid-engine wedge supercar. Pure speed, zero survival.',
    bodyStyle: 'wedge', mass: 1300,
    dims: { length: 4.35, width: 1.95, height: 1.12, wheelbase: 2.6, track: 1.6, wheelRadius: 0.34, rideHeight: 0.14 },
    stats: { speed: 10, accel: 9, handling: 7, strength: 3 },
    engine: { cylinders: 12, idleRpm: 1000, redline: 8000, gears: 5, character: 'v12' },
  },
];

export const CAR_BY_ID = Object.fromEntries(CAR_SPECS.map((s) => [s.id, s]));
export function getSpec(id) { return CAR_BY_ID[id] || CAR_SPECS[0]; }

export const CAR_COLORS = [
  '#d42a1e', '#1e5fd4', '#f2c41a', '#1f9e3c', '#f07a12', '#e8e8e8', '#202020', '#8a1fd4',
  '#18c4c4', '#ff4fa3', '#7a4a22', '#9aa4ad', '#b8f21a', '#5a0a0a', '#0a2a5a', '#d4a373',
];
