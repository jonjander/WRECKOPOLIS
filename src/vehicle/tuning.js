// Vehicle physics tuning (owned by VEHICLE). Keyed by car id from specs.js.
import { args } from '../core/env.js';
// Everything here is *physics*; specs.js holds the shared roster data (dims/stats/engine) read by other modules.
//
// Derived values (gear ratios, final drive, peak torque, aero drag, spring rates) are computed once per car by
// getTuning(spec) so that every car reaches its intended top speed and launch acceleration regardless of mass.
//
// Fields (all SI):
//   drive          'RWD' | 'FWD' | 'AWD'      awdFront: torque share to front axle for AWD
//   topSpeed       km/h (aero-limited, without nitro)
//   launchAccel    m/s^2 of wheel force / mass in 1st gear at peak torque (traction may limit it -> wheelspin)
//   gearSpread     1st/top overall ratio
//   grip           base tire friction coefficient on asphalt (gravity is 1.25 g, so 1.0 = 1.25 g)
//   gripRear       rear grip multiplier (<1 = tail-happy)
//   slipPeak       lateral slip (tan alpha) where the tire peaks; larger = softer, more progressive
//   slideTail      fraction of peak grip kept deep in a slide (higher = more controllable drifts)
//   maxSteer       rad at standstill;  steerSpeedRef: m/s where steering lock halves
//   suspFreq       Hz;  suspDamping: damping ratio;  suspBump: m of bump travel above rest
//   antiRoll       anti-roll bar stiffness as a fraction of the axle spring rate (front, rear)
//   comY / comZ    centre of mass offset in car local space (origin = wheel centres at rest)
//   tireHeight     where tire lateral forces act between contact patch (0) and CoM height (1): higher = less body roll
//   inertia        multipliers on box inertia [pitch(x), yaw(y), roll(z)]
//   brakeAccel     m/s^2 of total brake force at full pedal (grip limited);  brakeFront: front bias
//   yawDamp        1/s extra yaw damping (keyboard friendliness);  csAssist: countersteer assist gain
//   airControl     rad/s^2 of air pitch/yaw/roll authority;  airLevel: auto-level stiffness
//   nitroAccel     m/s^2 forward thrust while boosting;  nitroTop: top speed multiplier while boosting
//   downforce      N per (m/s)^2
//   engineZone     damage zone housing the engine ('front' | 'rear')

const BASE = {
  drive: 'RWD', awdFront: 0.4, topSpeed: 190, launchAccel: 7.0, gearSpread: 3.1,
  grip: 1.0, gripRear: 1.0, slipPeak: 0.15, slideTail: 0.74,
  maxSteer: 0.58, steerSpeedRef: 21,
  suspFreq: 1.45, suspDamping: 0.42, suspBump: 0.17, antiRoll: [0.55, 0.35],
  comY: 0.02, comZ: 0.0, tireHeight: 0.5, inertia: [1.25, 1.1, 1.4],
  brakeAccel: 15, brakeFront: 0.62,
  yawDamp: 1.1, csAssist: 0.45, rotAssist: 1.0, powerSlide: 0.25,
  airControl: 2.6, airLevel: 3.2,
  nitroAccel: 6.5, nitroTop: 1.2,
  downforce: 0.9,
  engineZone: 'front',
};

export const TUNING = {
  // big-block muscle: torque monster, lazy steering, smoky RWD launches
  brute: { drive: 'RWD', topSpeed: 208, launchAccel: 8.6, gearSpread: 2.8, grip: 0.99, gripRear: 0.97, slideTail: 0.76,
    maxSteer: 0.54, steerSpeedRef: 20, suspFreq: 1.3, suspDamping: 0.38, antiRoll: [0.6, 0.25], comY: 0.04, comZ: 0.03,
    tireHeight: 0.45, inertia: [1.3, 1.15, 1.35], yawDamp: 1.0, csAssist: 0.5, rotAssist: 1.15, powerSlide: 0.38, nitroAccel: 6.5 },
  // 80s RWD sedan: the drift king — tail-happy, progressive, big countersteer assist
  vandal: { drive: 'RWD', topSpeed: 188, launchAccel: 7.0, gearSpread: 3.2, grip: 1.0, gripRear: 0.88, slipPeak: 0.17, slideTail: 0.82,
    maxSteer: 0.64, steerSpeedRef: 22, suspFreq: 1.45, antiRoll: [0.65, 0.25], comZ: 0.06,
    tireHeight: 0.5, inertia: [1.25, 1.0, 1.4], yawDamp: 0.85, csAssist: 0.6, rotAssist: 1.5, powerSlide: 0.42, nitroAccel: 6.8 },
  // sports coupe: quick, grippy, fragile
  stallion: { drive: 'RWD', topSpeed: 218, launchAccel: 7.8, gearSpread: 3.2, grip: 1.08, gripRear: 0.96, slipPeak: 0.14,
    maxSteer: 0.58, steerSpeedRef: 23, suspFreq: 1.65, suspDamping: 0.48, antiRoll: [0.6, 0.4], comY: -0.02, comZ: 0.02,
    tireHeight: 0.55, inertia: [1.2, 1.05, 1.4], yawDamp: 1.1, csAssist: 0.45, rotAssist: 1.1, powerSlide: 0.28, nitroAccel: 7.0, downforce: 1.4 },
  // lifted 4x4 pickup: heavy, tall, AWD traction, body roll, rams through anything
  hauler: { drive: 'AWD', awdFront: 0.42, topSpeed: 178, launchAccel: 6.6, gearSpread: 2.8, grip: 0.95, gripRear: 1.0, slipPeak: 0.17, slideTail: 0.72,
    maxSteer: 0.55, steerSpeedRef: 19, suspFreq: 1.2, suspDamping: 0.4, suspBump: 0.24, antiRoll: [0.75, 0.55], comY: 0.12, comZ: 0.1,
    tireHeight: 0.38, inertia: [1.4, 1.2, 1.6], brakeAccel: 13.5, yawDamp: 1.35, csAssist: 0.4, rotAssist: 0.75, powerSlide: 0.15, nitroAccel: 6.0, airLevel: 3.8 },
  // wood-panel wagon: soft, wallowy, unkillable
  mule: { drive: 'RWD', topSpeed: 172, launchAccel: 6.2, gearSpread: 2.4, grip: 0.97, gripRear: 0.95, slipPeak: 0.17, slideTail: 0.78,
    maxSteer: 0.57, steerSpeedRef: 20, suspFreq: 1.2, suspDamping: 0.36, antiRoll: [0.55, 0.3], comY: 0.04, comZ: 0.08,
    tireHeight: 0.45, inertia: [1.35, 1.2, 1.45], yawDamp: 1.15, csAssist: 0.5, rotAssist: 0.95, powerSlide: 0.3, nitroAccel: 6.4 },
  // FWD hot hatch: nimble, grippy front, lift-off oversteer via light rear
  bug: { drive: 'FWD', topSpeed: 178, launchAccel: 7.6, gearSpread: 3.3, grip: 1.06, gripRear: 0.97, slipPeak: 0.14, slideTail: 0.74,
    maxSteer: 0.66, steerSpeedRef: 22, suspFreq: 1.75, suspDamping: 0.5, antiRoll: [0.45, 0.6], comY: 0.0, comZ: 0.18,
    tireHeight: 0.55, inertia: [1.15, 0.95, 1.35], yawDamp: 1.05, csAssist: 0.45, rotAssist: 1.2, powerSlide: 0, nitroAccel: 7.2 },
  // delivery van: a brick. Tall CoM handled with strong anti-roll and high tire force height
  boxer: { drive: 'RWD', topSpeed: 162, launchAccel: 5.8, gearSpread: 2.8, grip: 0.93, gripRear: 0.98, slipPeak: 0.18, slideTail: 0.72,
    maxSteer: 0.52, steerSpeedRef: 19, suspFreq: 1.3, suspDamping: 0.45, antiRoll: [0.85, 0.6], comY: 0.1, comZ: 0.05,
    tireHeight: 0.32, inertia: [1.45, 1.25, 1.7], brakeAccel: 13, yawDamp: 1.4, csAssist: 0.4, rotAssist: 0.75, powerSlide: 0.2, nitroAccel: 6.2, airLevel: 4.0 },
  // mid-engine wedge supercar: fastest, sharpest, snappy at the limit
  wedge: { drive: 'RWD', topSpeed: 232, launchAccel: 8.2, gearSpread: 3.4, grip: 1.12, gripRear: 0.98, slipPeak: 0.13, slideTail: 0.7,
    maxSteer: 0.56, steerSpeedRef: 24, suspFreq: 1.8, suspDamping: 0.5, suspBump: 0.14, antiRoll: [0.55, 0.45], comY: -0.04, comZ: -0.12,
    tireHeight: 0.6, inertia: [1.15, 1.0, 1.3], brakeAccel: 16, yawDamp: 1.1, csAssist: 0.42, rotAssist: 1.2, powerSlide: 0.3, nitroAccel: 7.4, downforce: 2.2, engineZone: 'rear' },
};

/** Surface properties keyed by collider userData.surface. grip multiplies tire friction; roll = rolling resistance coeff; drag = extra speed-proportional drag (deep sand/grass). */
export const SURFACES = {
  asphalt: { grip: 1.0, roll: 0.012, drag: 0.0 },
  metal: { grip: 0.9, roll: 0.012, drag: 0.0 },
  dirt: { grip: 0.75, roll: 0.025, drag: 0.03 },
  gravel: { grip: 0.7, roll: 0.03, drag: 0.05 },
  grass: { grip: 0.6, roll: 0.035, drag: 0.05 },
  sand: { grip: 0.5, roll: 0.09, drag: 0.22 },
  water: { grip: 0.4, roll: 0.15, drag: 0.6 },
};

/**
 * Derby-only physics (FIX-DERBY, FIX-DERBY2). Active while ctx.derby is truthy (DerbyMode sets it, clears it in dispose);
 * races and stunts never see these numbers. See docs/handoff/FIX-DERBY.md and FIX-DERBY2.md for the measurements.
 * FIX-DERBY2 (owner: "too slippery, more speed"): grip on every arena surface, traction control, slide catch, punchier
 * engine, no soft-surface drag. Test-only override: --derbyTune=key=val,surfaceGrip.dirt=val,...
 */
export const DERBY = {
  // ---- handling (arenas: Scrapbowl 'dirt', Parking Lot / Figure 8 'asphalt', Sky Platform 'metal'; lots of 20-60 km/h
  // turning, handbrake turns, reversing)
  surfaceGrip: { dirt: 1.1, asphalt: 1.1, metal: 1.1, gravel: 1.0, grass: 0.9, sand: 0.8 }, // surface grip override (race: dirt 0.75, asphalt 1.0, metal 0.9)
  surfaceRoll: { dirt: 0.013, gravel: 0.015, grass: 0.018 },  // rolling resistance override (race dirt 0.025: arena floors roll like asphalt)
  surfaceDrag: { dirt: 0, gravel: 0.01, grass: 0.015 },       // soft-surface drag override (race dirt 0.03)
  maxSteerMul: 1.15,             // standstill / parking-speed steering lock × this
  rotAssistMul: 1.4,             // rotation assist gain × this ... (FIX-DERBY 1.6: with the old grip it yawed the car into slides)
  rotAssistV0: 2, rotAssistV1: 9, // ... and it fades in from 2 m/s, full at 9 m/s (race: 5 -> 20 m/s)
  yawDampMul: 1.0,               // base yaw damping × this while gripping (FIX-DERBY 0.55)
  frontLat: 1.05, rearLat: 1.12, // lateral grip × this per axle (a planted rear: no tail-happy slides off the handbrake)
  powerSlideMul: 0.25,           // power oversteer (throttle + steering loosens a driven rear) × this
  tcsSlip: 0.1, tcsMin: 0.6,     // traction control: driven wheels slip at most max(tcsMin m/s, tcsSlip × speed) (not on the handbrake)
  spinB0: 0.15,                  // anti-spin yaw damping starts at this slide angle (rad; race 0.3)
  slideB0: 0.09, slideCatch: 12, // slide catch: past slideB0 rad of slide, yaw back toward the travel direction (rad/s² per rad)
  torqueMul: 1.3,                // engine torque × this in the forward gears (quicker launches, more speed in the arena)
  dragMul: 0.85,                 // aero drag × this (a bit more top speed)
  handRearLat: 0.55,             // handbrake: rear lateral grip × this (race 0.85; FIX-DERBY 0.6)
  launchSlip: 0.12,              // steering at low speed: front driven wheels may slip at most this ratio (FWD/AWD launch understeer)
  // ---- car-car damage
  carDmgMul: 1.9,                // car-car impact damage × this
  carDeadZone: 1.5,              // m/s of Δv forgiven (race 3)
  speedDiffFull: 10,             // m/s (36 km/h) of pre-impact speed difference for the full speed multiplier (owner: faster car wins)
  fastTakes: 0.6,                // faster car takes × (1 - fastTakes·k), k = clamp(Δspeed / speedDiffFull, 0..1)  -> ×0.4 at full
  slowTakes: 1.0,                // slower / parked car takes × (1 + slowTakes·k)                                    -> ×2.0 at full
  zoneMul: { front: 0.75, rear: 1.15, left: 1.25, right: 1.25 }, // "hit them with your front": noses are reinforced
  hitCap: 0.55,                  // one car-car / wall impact never takes more than this (no one-shot wreck from full health)
  // ---- walls
  wallDmgMul: 1.3,               // static (concrete wall) + arena tire-barrier hits × this, severity = approach speed into the wall
  wallApproachCap: 1.8,          // approach-speed severity is capped at this × the measured Δv
  scrapeMul: 2.5,                // scraping along walls (car-car scrapes × (1 + (scrapeMul - 1) / 3))
};

/** How hard an object is to hit, by collider material (multiplies impact damage). */
export const MATERIAL_HARDNESS = {
  concrete: 1.0, metal: 0.95, wood: 0.45, glass: 0.3, plastic: 0.12, rubber: 0.1, flesh: 0.05, water: 0.05,
};

// --derbyTune=key=val,obj.key=val (tuning runs only): overrides DERBY numbers at load
try {
  const t = args()?.derbyTune;
  if (typeof t === 'string') for (const kv of t.split(',')) {
    const [k, v] = kv.split('='); const path = k.split('.'); const val = parseFloat(v);
    if (!Number.isFinite(val)) continue;
    let o = DERBY; for (let i = 0; i < path.length - 1; i++) o = o[path[i]] || (o[path[i]] = {});
    o[path[path.length - 1]] = val;
  }
  if (typeof t === 'string') console.log('[veh] derbyTune ' + t);
} catch { /* no env (node tests) */ }

const G = 9.81 * 1.25;
const cache = new Map();

/** Merged + derived tuning for a spec (cached per car id). */
export function getTuning(spec) {
  const hit = cache.get(spec.id);
  if (hit) return hit;
  const t = { ...BASE, ...(TUNING[spec.id] || {}) };
  const d = spec.dims, e = spec.engine;
  const R = d.wheelRadius, m = spec.mass;
  t.mass = m;
  t.nGears = Math.max(3, e.gears | 0);
  t.redline = e.redline; t.idleRpm = e.idleRpm;
  // --- gearing: top gear reaches topSpeed at ~96% redline; geometric spread with slight progression
  const vTop = t.topSpeed / 3.6;
  const redRad = e.redline * Math.PI / 30;
  const rTop = (redRad * 0.96 * R) / vTop;
  const r1 = rTop * t.gearSpread;
  t.finalDrive = 3.4;
  t.gears = [];
  for (let i = 0; i < t.nGears; i++) {
    const f = t.nGears === 1 ? 0 : i / (t.nGears - 1);
    const fp = Math.pow(f, 0.88); // progression: tighter spacing in the upper gears
    t.gears.push((r1 * Math.pow(rTop / r1, fp)) / t.finalDrive);
  }
  t.reverseRatio = t.gears[0] * 1.1;
  t.efficiency = 0.85;
  // --- engine: peak torque that produces launchAccel in 1st gear
  t.peakTorque = (m * t.launchAccel * R) / (r1 * t.efficiency) * 1.75;
  t.engineInertia = 0.05 + m / 40000;
  // --- aero drag so that top gear tops out at vTop
  const rpmAtTop = 0.96;
  const fTop = t.peakTorque * torqueCurve(rpmAtTop) * rTop * t.efficiency / R;
  const fRoll = m * G * 0.012;
  t.dragK = Math.max(0.15, (fTop - fRoll) / (vTop * vTop * 1.09)); // equilibrium ~4% above topSpeed so it is actually reached
  // --- suspension (per-wheel), leveled for weight distribution
  const wFront = THREE_clamp(0.5 + t.comZ / d.wheelbase, 0.3, 0.7);
  t.frontWeight = wFront;
  const omega = 2 * Math.PI * t.suspFreq;
  const kBase = (m / 4) * omega * omega;
  t.springF = kBase * 2 * wFront;
  t.springR = kBase * 2 * (1 - wFront);
  t.damperF = 2 * t.suspDamping * Math.sqrt(t.springF * m / 4);
  t.damperR = 2 * t.suspDamping * Math.sqrt(t.springR * m / 4);
  t.sag = G / (omega * omega);              // static compression
  t.suspTravel = t.sag + t.suspBump;        // full travel (droop at full extension = sag)
  t.durability = 0.55 + (spec.stats?.strength ?? 5) * 0.09;
  // inertia of a box (body-only) scaled by the per-axis multipliers
  const w = d.width, h = Math.max(0.6, d.height - d.rideHeight), l = d.length;
  t.inertiaVec = {
    x: (m / 12) * (h * h + l * l) * t.inertia[0],
    y: (m / 12) * (w * w + l * l) * t.inertia[1],
    z: (m / 12) * (w * w + h * h) * t.inertia[2],
  };
  cache.set(spec.id, t);
  return t;
}

/** Normalized engine torque at rpm fraction x = rpm / redline. Broad mid-range, peak ~0.6. */
export function torqueCurve(x) {
  if (x <= 0.15) return 0.55;
  if (x < 0.6) return 0.55 + 0.45 * Math.sin(((x - 0.15) / 0.45) * Math.PI / 2);
  if (x <= 1.0) return 1.0 - 0.22 * ((x - 0.6) / 0.4) * ((x - 0.6) / 0.4);
  return 0.78;
}

function THREE_clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
