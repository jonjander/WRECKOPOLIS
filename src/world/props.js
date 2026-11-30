// WORLD: destructible props ("hysterically much stuff that breaks").
// PropSystem: instanced visuals per prop type, sleeping dynamic Rapier bodies that wake on contact, break into pooled debris
// when the contact impulse exceeds the type's threshold, explosive props (red barrels, propane) detonate with shockwaves and
// chain-react. Listens to bus 'explosion' and blasts every prop + debris piece in the radius.
//
//   const ps = new PropSystem(ctx)          ctx: {scene, physics, debris, quality, camera}
//   ps.add(kind, x, y, z, yaw)              during track build (deterministic placement by the caller); y = ground height
//   ps.finalize(group)                      creates instanced meshes + bodies
//   ps.fixedUpdate(dt) / ps.update(dt, camera) / ps.dispose()
//   ps.props                                [{kind, type, body, index, broken, ...}]
//   ps.detonate(prop, car?)                 force-break (explosives detonate) ; ps.queryRadius(pos, r, out?) -> props nearby
// Events emitted: 'prop:hit' {prop, car, point, impulse, material, kind, value?}, 'prop:broken' {prop, car, position, material, kind, value, nitro},
//                 'explosion' {position, radius, force, source:'barrel'|'propane', car}
// Explosion force semantics: `force` ≈ velocity change (m/s) applied at the center, falling off linearly to 0 at `radius`.
//
// FIX-NORESPAWN:
//  - placement: oriented-footprint (OBB / circle) overlap test against other props (was a loose circle test), and at
//    finalize a Rapier contact test against every static cuboid collider (barriers, buildings, walls, ramps): an
//    overlapping prop is nudged out by the minimum translation (<= 0.8 m, re-checked) or dropped. Deterministic, so
//    every peer drops/nudges the same props. --propScan logs the counts and an independent post-check (0 = clean).
//  - runtime safety net: props pushed into each other / into walls are separated gently (kinematic nudge of a few cm
//    per step, ejection speed clamped after the step) instead of Rapier's depenetration launching them.
//  - light props never pin a car: a local car whose CCD keeps clamping it against light props (moving < 45 % of its
//    velocity for 3 steps with a light prop touching it) gets those props made car-transparent for 0.6 s.
//  - smashed stays smashed: breaks are synced to every peer (replicator 'prop:brk' {e, l:[prop index...]}; prop
//    indices are the deterministic placement order), so a lamp post smashed on peer A is gone on peer B as well.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS, G, groups } from '../physics/physics.js';
import { bus } from '../core/events.js';
import { args as cliArgs } from '../core/env.js';
import { MeshBuilder, col, shade } from './geom.js';
import { FOREST_PROP_TYPES } from './forestProps.js'; // FIX-FOREST

const PLACE_TOL = 0.03;          // m of footprint interpenetration tolerated at placement (fence joints on curves)
const NUDGE_MAX = 0.8;           // m: farther than that from where decor wanted it -> drop the prop instead
const SEP_DEPTH = 0.06;          // m: runtime penetration (prop-prop / prop-static) that triggers gentle separation
const SEP_STEP = 0.025;          // m per fixed step of kinematic separation
const SEP_VMAX = 2.5;            // m/s: max separation speed after a deep-penetration step (no physics explosions)
const GHOST_GROUPS = groups(G.PROP, G.STATIC | G.PROP | G.RAGDOLL); // light prop that let a CCD-stalled car through
const OLD_PLACE = (() => { try { return !!cliArgs().propsOldPlace; } catch { return false; } })();
const UNPIN_OFF = (() => { try { return !!cliArgs().propsNoUnpin; } catch { return false; } })(); // A/B: old light-prop smack, no unpin
const _sv = new THREE.Vector3();

const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1);
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _v = new THREE.Vector3(), _e = new THREE.Euler();
// debris spawn args of _break (DebrisSystem.spawnBox reads them synchronously and never keeps them)
const _spawn = { size: null, color: new THREE.Color(), position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), velocity: new THREE.Vector3(), angularVelocity: new THREE.Vector3(), mass: 1, lifetime: 9, material: 'wood' };
const UP = new THREE.Vector3(0, 1, 0);

// ------------------------------------------------------------------------------------------------ geometry builders
const C = {
  orange: col(0xff6a10), white: col(0xf4f4f0), red: col(0xe0281e), darkred: col(0xa01810), yellow: col(0xffcc1a), blue: col(0x2a62d8),
  navy: col(0x1d3a8a), green: col(0x2f9e44), dkgreen: col(0x1f6b30), gray: col(0x9aa0a6), dkgray: col(0x4a4e54), black: col(0x1c1c20),
  wood: col(0xc89458), dkwood: col(0x8a5a30), steel: col(0xb8bec6), glass: col(0x9fd8ff), brown: col(0x7a4a24), pink: col(0xff7fb0),
  teal: col(0x18b0a8), purple: col(0x8a3ad0), skin: col(0xf0c090), hay: col(0xe8c050), cream: col(0xfff2c8), lime: col(0x9adf2a),
};

function gCone(b) { b.box(0, 0.03, 0, 0.5, 0.06, 0.5, 0, { color: C.orange }); b.cylinder(0, 0.06, 0, 0.03, 0.2, 0.64, 8, C.orange); b.cylinder(0, 0.3, 0, 0.11, 0.14, 0.14, 8, C.white, { capTop: false }); }
function gBarrier(b) {
  for (const s of [-0.7, 0.7]) { b.box(s, 0.5, 0.18, 0.08, 1.0, 0.08, 0, { color: C.white }); b.box(s, 0.5, -0.18, 0.08, 1.0, 0.08, 0, { color: C.white }); }
  for (let i = 0; i < 5; i++) b.box(-0.6 + i * 0.3, 0.8, 0, 0.3, 0.22, 0.06, 0, { color: i % 2 ? C.white : C.orange });
  b.box(0, 1.0, 0, 0.12, 0.12, 0.12, 0, { color: C.yellow });
}
function gPicket(b) {
  b.box(0, 0.45, 0, 3, 0.08, 0.05, 0, { color: C.white }); b.box(0, 0.85, 0, 3, 0.08, 0.05, 0, { color: C.white });
  for (let i = 0; i < 10; i++) { const x = -1.35 + i * 0.3; b.box(x, 0.55, 0.04, 0.12, 1.1, 0.04, 0, { color: C.white }); }
}
function gWoodFence(b) {
  b.box(0, 0.5, 0, 3, 0.1, 0.06, 0, { color: C.dkwood }); b.box(0, 1.2, 0, 3, 0.1, 0.06, 0, { color: C.dkwood });
  for (let i = 0; i < 8; i++) b.box(-1.31 + i * 0.375, 0.8, 0.05, 0.34, 1.6, 0.04, 0, { color: i % 2 ? C.wood : shade(C.wood, 0.9) });
}
function gCrate(b) {
  b.box(0, 0.5, 0, 1, 1, 1, 0, { color: C.wood });
  for (const y of [0.06, 0.94]) for (const s of [0.505, -0.505]) { b.box(0, y, s, 1.02, 0.12, 0.02, 0, { color: C.dkwood }); b.box(s, y, 0, 0.02, 0.12, 1.02, 0, { color: C.dkwood }); }
  b.box(0, 0.5, 0.51, 0.12, 1.0, 0.02, 0.7, { color: C.dkwood }); b.box(0, 0.5, -0.51, 0.12, 1.0, 0.02, -0.7, { color: C.dkwood });
}
function gBarrel(color, stripe) {
  return (b) => {
    b.cylinder(0, 0, 0, 0.3, 0.3, 0.9, 10, color, { capColor: shade(color, 0.8) });
    b.cylinder(0, 0.28, 0, 0.31, 0.31, 0.05, 10, stripe, { capTop: false }); b.cylinder(0, 0.6, 0, 0.31, 0.31, 0.05, 10, stripe, { capTop: false });
  };
}
function gExplosive(b) {
  b.cylinder(0, 0, 0, 0.3, 0.3, 0.9, 10, C.red, { capColor: C.darkred });
  b.cylinder(0, 0.38, 0, 0.305, 0.305, 0.16, 10, C.yellow, { capTop: false });
  b.box(0, 0.46, 0.3, 0.16, 0.13, 0.02, 0, { color: C.black });
}
function gPropane(b) {
  b.cylinder(0, 0, 0, 0.22, 0.25, 0.06, 10, C.dkgray);
  b.cylinder(0, 0.06, 0, 0.25, 0.25, 0.95, 10, C.white, { capTop: false });
  b.cylinder(0, 1.01, 0, 0.08, 0.25, 0.18, 10, C.white);
  b.cylinder(0, 1.19, 0, 0.05, 0.05, 0.08, 6, C.steel);
  b.cylinder(0, 0.5, 0, 0.255, 0.255, 0.1, 10, C.red, { capTop: false });
}
function gTires(b) { for (let i = 0; i < 4; i++) { b.cylinder(0, i * 0.25, 0, 0.42, 0.42, 0.24, 10, C.black, { capColor: col(0x2a2a2e) }); } b.cylinder(0, 1.0, 0, 0.2, 0.2, 0.01, 8, col(0x111111)); }
function gTrash(b) { b.cylinder(0, 0, 0, 0.27, 0.24, 0.85, 10, C.steel, { capTop: false }); b.cylinder(0, 0.85, 0, 0.29, 0.29, 0.06, 10, shade(C.steel, 0.85)); b.box(0, 0.96, 0, 0.2, 0.05, 0.05, 0, { color: C.dkgray }); for (let i = 0; i < 4; i++) b.cylinder(0, 0.15 + i * 0.2, 0, 0.275, 0.275, 0.03, 10, shade(C.steel, 0.75), { capTop: false }); }
function gDumpster(b) { b.box(0, 0.75, 0, 2, 1.3, 1.3, 0, { color: C.green }); b.box(0, 1.45, -0.1, 2.05, 0.1, 1.15, 0.0, { color: C.dkgreen }); b.box(0, 0.1, 0, 2.1, 0.2, 1.35, 0, { color: C.dkgray }); for (const s of [-0.7, 0.7]) b.box(s, 0.75, 0.66, 0.1, 1.3, 0.04, 0, { color: C.dkgreen }); }
function gMailbox(b) { b.box(0, 0.2, 0, 0.1, 0.4, 0.1, 0, { color: C.dkgray }); for (const s of [-0.18, 0.18]) b.box(s, 0.25, 0, 0.06, 0.5, 0.42, 0, { color: C.navy }); b.box(0, 0.8, 0, 0.5, 0.6, 0.45, 0, { color: C.blue }); b.cylinder(0, 1.1, 0, 0.0, 0.0, 0.0, 3, C.blue); b.box(0, 1.12, 0, 0.5, 0.08, 0.45, 0, { color: C.navy }); b.box(0, 0.95, 0.23, 0.3, 0.06, 0.02, 0, { color: C.white }); }
function gHydrant(b) { b.cylinder(0, 0, 0, 0.2, 0.2, 0.08, 8, C.red); b.cylinder(0, 0.08, 0, 0.14, 0.15, 0.5, 8, C.red, { capTop: false }); b.cylinder(0, 0.58, 0, 0.06, 0.15, 0.14, 8, C.yellow); b.box(0, 0.4, 0, 0.42, 0.1, 0.1, 0, { color: C.yellow }); b.box(0, 0.4, 0, 0.1, 0.1, 0.36, 0, { color: C.red }); }
function gNewsbox(b) { b.box(0, 0.25, 0, 0.12, 0.5, 0.12, 0, { color: C.dkgray }); b.box(0, 0.8, 0, 0.5, 0.6, 0.42, 0, { color: C.yellow }); b.box(0, 0.86, 0.215, 0.38, 0.3, 0.01, 0, { color: C.glass }); b.box(0, 1.12, 0, 0.52, 0.06, 0.44, 0, { color: C.red }); }
function gPhone(b) {
  b.box(0, 0.05, 0, 1.0, 0.1, 1.0, 0, { color: C.dkgray }); b.box(0, 2.25, 0, 1.05, 0.25, 1.05, 0, { color: C.red });
  for (const [x, z] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]]) b.box(x, 1.15, z, 0.1, 2.1, 0.1, 0, { color: C.red });
  b.box(0, 1.2, -0.45, 0.8, 1.9, 0.04, 0, { color: C.red }); b.box(0, 1.25, 0.45, 0.8, 1.6, 0.03, 0, { color: C.glass }); b.box(0.45, 1.25, 0, 0.03, 1.6, 0.8, 0, { color: C.glass }); b.box(-0.45, 1.25, 0, 0.03, 1.6, 0.8, 0, { color: C.glass });
  b.box(0, 2.25, 0.53, 0.7, 0.16, 0.02, 0, { color: C.white }); b.box(0, 1.4, -0.38, 0.25, 0.4, 0.1, 0, { color: C.dkgray });
}
function gBench(b) { for (const s of [-0.75, 0.75]) b.box(s, 0.22, 0, 0.08, 0.44, 0.5, 0, { color: C.dkgray }); for (let i = 0; i < 3; i++) b.box(0, 0.46, -0.18 + i * 0.16, 1.8, 0.05, 0.12, 0, { color: C.dkgreen }); for (let i = 0; i < 2; i++) b.box(0, 0.65 + i * 0.16, -0.3, 1.8, 0.11, 0.04, 0, { color: C.dkgreen }); }
function gLamp(b) { b.cylinder(0, 0, 0, 0.16, 0.2, 0.5, 8, C.dkgray); b.cylinder(0, 0.5, 0, 0.07, 0.1, 5.7, 6, col(0x5a6068)); b.box(0, 6.1, 0.7, 0.1, 0.1, 1.5, 0, { color: col(0x5a6068) }); b.box(0, 6.0, 1.4, 0.35, 0.16, 0.6, 0, { color: C.dkgray }); b.box(0, 5.91, 1.4, 0.28, 0.03, 0.5, 0, { color: C.cream }); }
function gTraffic(b) {
  b.cylinder(0, 0, 0, 0.12, 0.14, 4.6, 6, C.dkgray); b.box(0, 4.5, 1.4, 0.1, 0.1, 2.9, 0, { color: C.dkgray });
  b.box(0, 3.9, 2.6, 0.4, 1.1, 0.35, 0, { color: C.yellow });
  b.box(0, 4.25, 2.79, 0.22, 0.22, 0.04, 0, { color: C.red }); b.box(0, 3.92, 2.79, 0.22, 0.22, 0.04, 0, { color: col(0xffa000) }); b.box(0, 3.59, 2.79, 0.22, 0.22, 0.04, 0, { color: C.lime });
}
function gSign(b) { b.box(0, 1.2, 0, 0.07, 2.4, 0.07, 0, { color: C.steel }); b.cylinder(0, 2.1, 0.05, 0.38, 0.38, 0.04, 8, C.red, { capTop: false }); b.box(0, 2.3, 0.05, 0.7, 0.7, 0.04, Math.PI / 8, { color: C.red }); b.box(0, 2.3, 0.075, 0.5, 0.13, 0.01, 0, { color: C.white }); }
function gBusStop(b) {
  b.box(0, 2.45, 0, 3.2, 0.1, 1.4, 0, { color: C.steel }); for (const x of [-1.5, 1.5]) b.box(x, 1.2, -0.6, 0.1, 2.4, 0.1, 0, { color: C.steel });
  b.box(0, 1.3, -0.62, 2.9, 2.0, 0.04, 0, { color: C.glass }); b.box(-1.5, 1.3, 0, 0.04, 2.0, 1.1, 0, { color: C.glass });
  b.box(1.5, 1.4, 0, 0.12, 2.0, 1.2, 0, { color: C.pink }); b.box(0, 0.48, -0.4, 2.2, 0.08, 0.35, 0, { color: C.dkgray });
}
function gStand(b) {
  b.box(0, 0.5, 0, 2, 1.0, 1.0, 0, { color: C.white }); b.box(0, 0.35, 0.51, 2, 0.3, 0.02, 0, { color: C.red });
  for (const x of [-0.95, 0.95]) for (const z of [-0.45, 0.45]) b.box(x, 1.55, z, 0.06, 1.1, 0.06, 0, { color: C.steel });
  for (let i = 0; i < 6; i++) b.box(-0.84 + i * 0.335, 2.15, 0.05, 0.335, 0.12, 1.3, 0, { color: i % 2 ? C.white : C.red });
  const fruit = [C.orange, C.yellow, C.lime, C.red, col(0x7a2ad0)];
  for (let i = 0; i < 10; i++) b.sphere(-0.8 + (i % 5) * 0.4, 1.12, -0.15 + Math.floor(i / 5) * 0.3, 0.13, fruit[i % 5], 5, 3);
}
function gPotty(b) { b.box(0, 1.1, 0, 1.1, 2.2, 1.1, 0, { color: C.blue }); b.box(0, 2.25, 0, 1.15, 0.1, 1.15, 0, { color: C.white }); b.box(0, 1.1, 0.56, 0.8, 1.9, 0.02, 0, { color: shade(C.blue, 0.85) }); b.box(0.2, 1.7, 0.575, 0.2, 0.08, 0.01, 0, { color: C.red }); }
function gCart(b) { b.box(0, 0.75, 0, 0.55, 0.45, 0.85, 0, { color: C.steel }); b.box(0, 1.05, -0.48, 0.55, 0.05, 0.05, 0, { color: C.red }); for (const x of [-0.22, 0.22]) for (const z of [-0.35, 0.35]) b.box(x, 0.08, z, 0.05, 0.16, 0.12, 0, { color: C.black }); b.box(0, 0.35, 0, 0.5, 0.05, 0.8, 0, { color: C.steel }); }
function gPallets(b) { for (let i = 0; i < 4; i++) { const y = i * 0.15; b.box(0, y + 0.03, 0, 1.2, 0.04, 1.2, 0, { color: C.wood }); for (const x of [-0.5, 0, 0.5]) b.box(x, y + 0.09, 0, 0.12, 0.08, 1.2, 0, { color: C.dkwood }); } }
function gHay(b) { b.box(0, 0.45, 0, 1.2, 0.9, 0.9, 0, { color: C.hay }); b.box(0, 0.45, 0, 1.22, 0.06, 0.92, 0, { color: col(0xb08a30) }); }
function gBall(b) { const cs = [C.red, C.white, C.blue, C.yellow]; for (let i = 0; i < 4; i++) b.box(0, 0.5, 0, 0.9 - i * 0.01, 0.9 - i * 0.01, 0.9 - i * 0.01, i * Math.PI / 8, { color: cs[i] }); }
function gGnome(b) { b.box(0, 0.12, 0, 0.26, 0.24, 0.2, 0, { color: C.blue }); b.box(0, 0.32, 0, 0.24, 0.2, 0.18, 0, { color: C.green }); b.box(0, 0.48, 0, 0.16, 0.14, 0.15, 0, { color: C.skin }); b.box(0, 0.44, 0.06, 0.14, 0.1, 0.06, 0, { color: C.white }); b.cylinder(0, 0.55, 0, 0.0, 0.11, 0.22, 6, C.red); }
function gJunkCar(color) {
  return (b) => {
    b.box(0, 0.62, 0, 1.85, 0.6, 4.2, 0, { color }); b.box(0, 1.12, -0.25, 1.6, 0.5, 2.0, 0, { color: shade(color, 0.92) });
    b.box(0, 1.15, 0.77, 1.5, 0.42, 0.04, 0, { color: C.glass }); b.box(0, 1.15, -1.26, 1.5, 0.4, 0.04, 0, { color: C.glass });
    for (const x of [-0.85, 0.85]) for (const z of [-1.35, 1.35]) b.box(x, 0.33, z, 0.25, 0.62, 0.62, 0, { color: C.black });
    b.box(0, 0.5, 2.12, 1.8, 0.18, 0.08, 0, { color: C.steel }); b.box(0, 0.5, -2.12, 1.8, 0.18, 0.08, 0, { color: C.steel });
    b.box(0.6, 0.72, 2.11, 0.3, 0.14, 0.04, 0, { color: C.cream }); b.box(-0.6, 0.72, 2.11, 0.3, 0.14, 0.04, 0, { color: C.cream });
  };
}
function gPlanter(b) { b.box(0, 0.3, 0, 1.2, 0.6, 1.2, 0, { color: col(0xd8cfc0) }); b.box(0, 0.62, 0, 1.0, 0.06, 1.0, 0, { color: C.brown }); b.sphere(0, 0.95, 0, 0.45, col(0x3fae3a), 6, 4); b.sphere(0.25, 0.85, 0.2, 0.18, C.pink, 5, 3); b.sphere(-0.25, 0.85, -0.15, 0.16, C.yellow, 5, 3); }
function gTree(b) { b.cylinder(0, 0, 0, 0.14, 0.2, 2.6, 6, C.brown); b.sphere(0, 3.4, 0, 1.5, col(0x48b83c), 7, 5); b.sphere(0.7, 2.9, 0.3, 0.9, col(0x3a9e34), 6, 4); b.sphere(-0.6, 3.1, -0.4, 1.0, col(0x56c445), 6, 4); }
function gPalm(b) {
  for (let i = 0; i < 6; i++) b.cylinder(Math.sin(i * 0.35) * 0.25 * i / 6, i * 1.1, 0, 0.16, 0.2, 1.12, 6, i % 2 ? col(0x9a7448) : col(0x86643c), { capTop: false });
  const leaf = col(0x2fb84a);
  for (let k = 0; k < 7; k++) { const a = k / 7 * Math.PI * 2; b.box(Math.cos(a) * 1.3 + 0.25, 6.4, Math.sin(a) * 1.3, 2.6, 0.08, 0.6, -a, { color: k % 2 ? leaf : shade(leaf, 0.85) }); }
}
function gForklift(b) {
  b.box(0, 0.75, 0, 1.2, 1.0, 2.0, 0, { color: C.yellow }); b.box(0, 1.9, -0.2, 1.1, 0.08, 1.2, 0, { color: C.dkgray });
  for (const x of [-0.5, 0.5]) for (const z of [-0.6, 0.4]) b.box(x, 1.35, z, 0.07, 1.1, 0.07, 0, { color: C.dkgray });
  for (const x of [-0.25, 0.25]) b.box(x, 1.5, 1.08, 0.08, 2.6, 0.12, 0, { color: C.dkgray });
  for (const x of [-0.25, 0.25]) b.box(x, 0.12, 1.6, 0.12, 0.06, 1.0, 0, { color: C.dkgray });
  for (const x of [-0.62, 0.62]) for (const z of [-0.65, 0.6]) b.box(x, 0.3, z, 0.22, 0.6, 0.6, 0, { color: C.black });
  b.box(0, 0.75, -1.1, 1.1, 0.8, 0.3, 0, { color: C.dkgray });
}
function gWreck(b) { gJunkCar(col(0x8a6a4a))(b); b.box(0, 1.5, -0.25, 1.4, 0.06, 1.6, 0.2, { color: col(0x6a4a30) }); }
function gTireWall(b) { for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) b.cylinder(-0.85 + i * 0.85, j * 0.32, 0, 0.42, 0.42, 0.3, 9, j % 2 ? C.black : col(0x2a2a2e), { capColor: col(0x18181a) }); }
function gJersey(b) { b.box(0, 0.12, 0, 2.0, 0.24, 0.6, 0, { color: C.white }); b.box(0, 0.55, 0, 2.0, 0.65, 0.3, 0, { color: C.white }); b.box(0, 0.55, 0, 2.01, 0.22, 0.31, 0, { color: C.red }); }

// ------------------------------------------------------------------------------------------------ prop type table
// shape: ['box', hx, hy, hz] (centered at y=hy) | ['cyl', halfHeight, radius] | ['ball', r]
// brk: impulse (N·s) needed to break (Infinity = never breaks, only gets knocked around)
// pieces: debris pieces [{n, s:[x,y,z], c:color array, m:mass}]
export const PROP_TYPES = {
  cone: { geo: gCone, shape: ['cyl', 0.36, 0.22], mass: 4, brk: Infinity, mat: 'plastic', score: 5, nitro: 0.004, maxPer: 400 },
  barrier: { geo: gBarrier, shape: ['box', 0.8, 0.55, 0.22], mass: 14, brk: 30, mat: 'wood', score: 15, nitro: 0.01, pieces: [{ n: 5, s: [0.3, 0.2, 0.06], c: [C.orange, C.white] }, { n: 3, s: [0.08, 1, 0.08], c: [C.white] }] },
  picket: { geo: gPicket, shape: ['box', 1.5, 0.55, 0.06], mass: 18, brk: 25, mat: 'wood', score: 10, nitro: 0.01, pieces: [{ n: 7, s: [0.12, 1.1, 0.04], c: [C.white] }, { n: 2, s: [1.4, 0.08, 0.05], c: [C.white] }] },
  woodfence: { geo: gWoodFence, shape: ['box', 1.5, 0.85, 0.06], mass: 30, brk: 40, mat: 'wood', score: 12, nitro: 0.012, pieces: [{ n: 7, s: [0.34, 1.6, 0.04], c: [C.wood, C.dkwood] }] },
  crate: { geo: gCrate, shape: ['box', 0.5, 0.5, 0.5], mass: 25, brk: 60, mat: 'wood', score: 20, nitro: 0.015, pieces: [{ n: 8, s: [1.0, 0.14, 0.04], c: [C.wood, C.dkwood] }] },
  barrel: { geo: gBarrel(C.blue, C.navy), shape: ['cyl', 0.45, 0.3], mass: 28, brk: Infinity, mat: 'metal', score: 10, nitro: 0.008 },
  barrel_y: { geo: gBarrel(C.yellow, C.dkgray), shape: ['cyl', 0.45, 0.3], mass: 28, brk: Infinity, mat: 'metal', score: 10, nitro: 0.008 },
  barrel_g: { geo: gBarrel(C.green, C.dkgreen), shape: ['cyl', 0.45, 0.3], mass: 28, brk: Infinity, mat: 'metal', score: 10, nitro: 0.008 },
  boom: { geo: gExplosive, shape: ['cyl', 0.45, 0.3], mass: 28, brk: 45, mat: 'metal', score: 60, nitro: 0.05, explosive: 'barrel', pieces: [{ n: 6, s: [0.4, 0.5, 0.05], c: [C.red, C.darkred, C.black] }, { n: 4, s: [0.62, 0.06, 0.62], c: [C.darkred, C.yellow], m: 3 }] },
  propane: { geo: gPropane, shape: ['cyl', 0.62, 0.25], mass: 30, brk: 40, mat: 'metal', score: 60, nitro: 0.05, explosive: 'propane', pieces: [{ n: 5, s: [0.35, 0.5, 0.05], c: [C.white, C.red] }] },
  tires: { geo: gTires, shape: ['cyl', 0.5, 0.42], mass: 40, brk: 90, mat: 'rubber', score: 15, nitro: 0.01, pieces: [{ n: 4, s: [0.8, 0.24, 0.8], c: [C.black], m: 8, mat: 'rubber' }] },
  trash: { geo: gTrash, shape: ['cyl', 0.48, 0.28], mass: 12, brk: 45, mat: 'metal', score: 15, nitro: 0.01, pieces: [{ n: 1, s: [0.58, 0.06, 0.58], c: [C.steel] }, { n: 7, s: [0.18, 0.12, 0.14], c: [C.white, C.lime, C.brown, C.yellow] }] },
  dumpster: { geo: gDumpster, shape: ['box', 1.05, 0.78, 0.68], mass: 380, brk: Infinity, mat: 'metal', score: 25, nitro: 0.01 },
  mailbox: { geo: gMailbox, shape: ['box', 0.26, 0.6, 0.24], mass: 35, brk: 90, mat: 'metal', score: 25, nitro: 0.015, pieces: [{ n: 3, s: [0.5, 0.3, 0.05], c: [C.blue, C.navy] }, { n: 8, s: [0.22, 0.01, 0.12], c: [C.white, C.cream] }] },
  hydrant: { geo: gHydrant, shape: ['cyl', 0.36, 0.2], mass: 60, brk: 120, mat: 'metal', score: 40, nitro: 0.03, pieces: [{ n: 4, s: [0.18, 0.2, 0.18], c: [C.red, C.yellow] }] },
  newsbox: { geo: gNewsbox, shape: ['box', 0.26, 0.58, 0.23], mass: 22, brk: 55, mat: 'metal', score: 20, nitro: 0.012, pieces: [{ n: 2, s: [0.5, 0.3, 0.05], c: [C.yellow, C.red] }, { n: 10, s: [0.3, 0.01, 0.22], c: [C.white, col(0xdedede)] }] },
  phone: { geo: gPhone, shape: ['box', 0.52, 1.18, 0.52], mass: 110, brk: 200, mat: 'glass', score: 50, nitro: 0.03, pieces: [{ n: 6, s: [0.4, 0.5, 0.02], c: [C.glass] }, { n: 4, s: [0.1, 1.0, 0.1], c: [C.red] }, { n: 1, s: [1.0, 0.25, 1.0], c: [C.red] }] },
  bench: { geo: gBench, shape: ['box', 0.9, 0.45, 0.3], mass: 40, brk: 100, mat: 'wood', score: 20, nitro: 0.012, pieces: [{ n: 5, s: [0.9, 0.05, 0.12], c: [C.dkgreen] }, { n: 2, s: [0.08, 0.44, 0.5], c: [C.dkgray] }] },
  lamp: { geo: gLamp, shape: ['box', 0.16, 3.1, 0.16], mass: 110, brk: Infinity, mat: 'metal', score: 30, nitro: 0.02, tall: true },
  traffic: { geo: gTraffic, shape: ['box', 0.16, 2.4, 0.16], mass: 130, brk: Infinity, mat: 'metal', score: 40, nitro: 0.02, tall: true },
  sign: { geo: gSign, shape: ['box', 0.08, 1.3, 0.08], mass: 14, brk: Infinity, mat: 'metal', score: 15, nitro: 0.01, tall: true },
  busstop: { geo: gBusStop, shape: ['box', 1.6, 1.25, 0.7], mass: 180, brk: 260, mat: 'glass', score: 70, nitro: 0.04, pieces: [{ n: 9, s: [0.6, 0.6, 0.02], c: [C.glass] }, { n: 3, s: [0.1, 2.4, 0.1], c: [C.steel] }, { n: 1, s: [3.0, 0.1, 1.3], c: [C.steel] }] },
  stand: { geo: gStand, shape: ['box', 1.0, 1.1, 0.6], mass: 70, brk: 90, mat: 'wood', score: 50, nitro: 0.03, pieces: [{ n: 4, s: [1.0, 0.5, 0.04], c: [C.white, C.red] }, { n: 14, s: [0.22, 0.22, 0.22], c: [C.orange, C.yellow, C.lime, C.red, col(0x7a2ad0)], m: 0.5, mat: 'rubber' }] },
  potty: { geo: gPotty, shape: ['box', 0.56, 1.15, 0.56], mass: 60, brk: 120, mat: 'plastic', score: 45, nitro: 0.03, pieces: [{ n: 5, s: [1.0, 1.0, 0.05], c: [C.blue, shade(C.blue, 0.8)] }, { n: 1, s: [1.1, 0.1, 1.1], c: [C.white] }, { n: 6, s: [0.25, 0.01, 0.12], c: [C.white] }] },
  cart: { geo: gCart, shape: ['box', 0.3, 0.55, 0.45], mass: 18, brk: Infinity, mat: 'metal', score: 10, nitro: 0.008 },
  pallets: { geo: gPallets, shape: ['box', 0.6, 0.3, 0.6], mass: 30, brk: 50, mat: 'wood', score: 12, nitro: 0.01, pieces: [{ n: 8, s: [1.2, 0.04, 0.14], c: [C.wood, C.dkwood] }] },
  hay: { geo: gHay, shape: ['box', 0.6, 0.45, 0.45], mass: 70, brk: 110, mat: 'wood', score: 15, nitro: 0.01, pieces: [{ n: 8, s: [0.4, 0.3, 0.3], c: [C.hay, col(0xd0a840)], m: 4 }] },
  ball: { geo: gBall, shape: ['ball', 0.45], mass: 1.5, brk: Infinity, mat: 'rubber', score: 5, nitro: 0.004, bouncy: true },
  gnome: { geo: gGnome, shape: ['box', 0.14, 0.33, 0.12], mass: 6, brk: 18, mat: 'concrete', score: 35, nitro: 0.02, pieces: [{ n: 5, s: [0.14, 0.14, 0.12], c: [C.red, C.blue, C.green, C.skin] }] },
  junkcar: { geo: gJunkCar(col(0x4a8ad0)), shape: ['box', 0.93, 0.7, 2.1], mass: 950, brk: Infinity, mat: 'metal', score: 40, nitro: 0.02 },
  junkcar2: { geo: gJunkCar(col(0xe0a020)), shape: ['box', 0.93, 0.7, 2.1], mass: 950, brk: Infinity, mat: 'metal', score: 40, nitro: 0.02 },
  junkcar3: { geo: gJunkCar(col(0xd04848)), shape: ['box', 0.93, 0.7, 2.1], mass: 950, brk: Infinity, mat: 'metal', score: 40, nitro: 0.02 },
  wreck: { geo: gWreck, shape: ['box', 0.93, 0.75, 2.1], mass: 800, brk: Infinity, mat: 'metal', score: 30, nitro: 0.02 },
  planter: { geo: gPlanter, shape: ['box', 0.6, 0.45, 0.6], mass: 260, brk: 700, mat: 'concrete', score: 35, nitro: 0.02, pieces: [{ n: 6, s: [0.4, 0.3, 0.3], c: [col(0xd8cfc0)], m: 20, mat: 'concrete' }, { n: 4, s: [0.3, 0.3, 0.3], c: [col(0x3fae3a), C.pink], m: 2 }] },
  tree: { geo: gTree, shape: ['box', 0.2, 2.0, 0.2], mass: 160, brk: Infinity, mat: 'wood', score: 25, nitro: 0.015, tall: true },
  palm: { geo: gPalm, shape: ['box', 0.2, 3.2, 0.2], mass: 160, brk: Infinity, mat: 'wood', score: 25, nitro: 0.015, tall: true },
  forklift: { geo: gForklift, shape: ['box', 0.62, 0.95, 1.1], mass: 1200, brk: Infinity, mat: 'metal', score: 40, nitro: 0.02 },
  tirewall: { geo: gTireWall, shape: ['box', 1.3, 0.32, 0.42], mass: 60, brk: Infinity, mat: 'rubber', score: 8, nitro: 0.005 },
  jersey: { geo: gJersey, shape: ['box', 1.0, 0.45, 0.3], mass: 500, brk: Infinity, mat: 'concrete', score: 10, nitro: 0.005 },
  ...FOREST_PROP_TYPES, // FIX-FOREST: log, woodpile, picnic, outhouse, tent(2), trailsign, sapling, marker, cooler, canoe, roundbale, stump, fueldrum
};

const MAX_PIECES_PER_BREAK = { low: 5, medium: 9, high: 14 };
const BREAK_BUDGET = 7; // FIX-HITCH: prop breaks per physics step (explosive = 3 units), see fixedUpdate
// FIX-HITCH2: ...and per rendered frame. A slow frame is followed by 2-5 catch-up steps in ONE frame, so a per-step budget
// alone let a chain break 3-5x as much in exactly the frames that were already late (spiral). Steps of one frame share it.
const BREAK_BUDGET_FRAME = 7;
const BREAK_MS_FRAME = 2.5; // FIX-PERF3: ms of breaks per rendered frame once 2 breaks are done (see fixedUpdate)
// FIX-PERF3 neighbour wake watch (see PropSystem._watchAround)
const WATCH_R = 4.5;  // m around a prop that wakes
const WATCH_S = 1.5;  // s a neighbour stays on the watch list
const WATCH_MAX = 200; // cap (the round-robin scan still covers the rest)

// FIX-HANDLING: props up to this mass are "light" — they get Rapier dominance group -1, so in a car contact the car acts as
// an infinitely heavy body: the prop is flung away at the car's speed while the car's velocity, line and heading are
// untouched by the solver (Car.js applies a tiny along-velocity "thud" instead, see Car._propThud). Heavier props
// (dumpsters, jersey barriers, junk cars, forklifts) keep full two-way physics. Light props still collide normally with
// each other, with heavy props and with the world. Debris uses -2 (yields to props), loose car parts -1.
export const LIGHT_PROP_MAX = 300;
// --propsTwoWay: old behaviour (full two-way prop contacts) for A/B tests
const ONE_WAY = (() => { try { return !cliArgs().propsTwoWay; } catch { return true; } })();

export class PropSystem {
  constructor(ctx) {
    this.ctx = ctx;
    this.props = [];
    this.byType = new Map();     // kind -> {type, list:[prop], mesh}
    this.active = [];            // props currently awake (visual sync)
    this.pendingBreaks = [];
    this.pendingBlasts = [];     // delayed chain detonations {prop, at}
    this.time = 0;
    this.scan = 0;
    this.maxPieces = MAX_PIECES_PER_BREAK[ctx.quality || 'high'] || 9;
    this.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.08 });
    this.colliderToProp = new Map();
    this.hash = new Map();
    this._offs = [];
    this.placeStats = { added: 0, rejected: 0, staticNudged: 0, staticDropped: 0, postPropOverlaps: 0, postStaticOverlaps: 0 };
    this.runStats = { separations: 0, clamps: 0, stalls: 0, ghosted: 0, remoteBreaks: 0, sentBreaks: 0 };
    this._sepRR = 0;             // round-robin cursor of _separate
    this._ghosts = [];           // {p, until} light props temporarily transparent to cars
    this._carTrack = new Map();  // car -> {x, y, z, stall}
    this._outBreaks = [];        // prop indices broken locally this step (net)
    this._smackQ = [];           // [prop, car, ...] light props found by a car's swept-body query this step (carHit)
    this._parked = [];           // disabled bodies of broken props (removed in dispose)
    this._frameBrkMs = 0; this._frameBrkN = 0;
    this._grid = null;           // resting props in 4 m cells (neighbour wake watch, see _watchAround)
    this._watch = [];            // props watched for a wake every frame
  }

  // -------------------------------------------------------------- placement footprints (XZ OBB / circle + Y range)
  _footprint(type, x, y, z, yaw) {
    const sh = type.shape;
    const f = { x, z, y0: y, y1: y, box: sh[0] === 'box', hx: 0, hz: 0, r: 0, c: Math.cos(yaw), s: Math.sin(yaw), br: 0 };
    if (f.box) { f.hx = sh[1]; f.hz = sh[3]; f.y1 = y + sh[2] * 2; f.br = Math.hypot(sh[1], sh[3]); }
    else if (sh[0] === 'cyl') { f.r = sh[2]; f.y1 = y + sh[1] * 2; f.br = f.r; }
    else { f.r = sh[1]; f.y1 = y + sh[1] * 2; f.br = f.r; }
    return f;
  }

  /** Penetration depth of two footprints (<= 0: apart). Writes the separation direction for `a` into _sv (x, z). */
  _penetration(a, b) {
    if (a.y1 <= b.y0 + 0.01 || b.y1 <= a.y0 + 0.01) return 0;
    const dx = b.x - a.x, dz = b.z - a.z;
    if (dx * dx + dz * dz > (a.br + b.br) ** 2) return 0;
    if (!a.box && !b.box) {
      const d = Math.hypot(dx, dz) || 1e-4;
      _sv.set(-dx / d, 0, -dz / d);
      return a.r + b.r - d;
    }
    if (a.box && b.box) {
      // SAT on the 4 face normals; yaw rotates local +X to (c, -s) and local +Z to (s, c) in XZ (THREE Y rotation)
      let best = Infinity, bx = 0, bz = 0;
      const axes = [[a.c, -a.s], [a.s, a.c], [b.c, -b.s], [b.s, b.c]];
      for (const [ax, az] of axes) {
        const ra = a.hx * Math.abs(a.c * ax - a.s * az) + a.hz * Math.abs(a.s * ax + a.c * az);
        const rb = b.hx * Math.abs(b.c * ax - b.s * az) + b.hz * Math.abs(b.s * ax + b.c * az);
        const dist = dx * ax + dz * az;
        const o = ra + rb - Math.abs(dist);
        if (o <= 0) return 0;
        if (o < best) { best = o; const sg = dist > 0 ? -1 : 1; bx = ax * sg; bz = az * sg; }
      }
      _sv.set(bx, 0, bz);
      return best;
    }
    // box vs circle
    const bo = a.box ? a : b, ci = a.box ? b : a;
    const rx = ci.x - bo.x, rz = ci.z - bo.z;
    const lx = rx * bo.c - rz * bo.s, lz = rx * bo.s + rz * bo.c;           // circle centre in box space
    const qx = Math.max(-bo.hx, Math.min(bo.hx, lx)), qz = Math.max(-bo.hz, Math.min(bo.hz, lz));
    let nx, nz, depth;
    if (qx === lx && qz === lz) {                                             // centre inside the box
      const ex = bo.hx - Math.abs(lx), ez = bo.hz - Math.abs(lz);
      if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; depth = ex + ci.r; } else { nx = 0; nz = Math.sign(lz) || 1; depth = ez + ci.r; }
    } else {
      const ddx = lx - qx, ddz = lz - qz, d = Math.hypot(ddx, ddz);
      depth = ci.r - d; nx = ddx / (d || 1); nz = ddz / (d || 1);
    }
    if (depth <= 0) return 0;
    // box-space normal (box -> circle) back to world
    const wx = nx * bo.c + nz * bo.s, wz = -nx * bo.s + nz * bo.c;
    if (a === ci) _sv.set(wx, 0, wz); else _sv.set(-wx, 0, -wz);
    return depth;
  }

  _cellsAround(f, fn) {
    const R = f.br + 2.4; // 2.4 >= largest prop footprint radius (junk cars)
    const x0 = Math.floor((f.x - R) / 4), x1 = Math.floor((f.x + R) / 4), z0 = Math.floor((f.z - R) / 4), z1 = Math.floor((f.z + R) / 4);
    for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
      const cell = this.hash.get(gx * 73856093 ^ gz * 19349663);
      if (cell) for (const q of cell) if (fn(q) === false) return false;
    }
    return true;
  }

  _hashAdd(p) {
    const key = Math.floor(p.x / 4) * 73856093 ^ Math.floor(p.z / 4) * 19349663;
    let cell = this.hash.get(key); if (!cell) { cell = []; this.hash.set(key, cell); }
    cell.push(p);
  }
  _hashRemove(p) {
    const key = Math.floor(p.x / 4) * 73856093 ^ Math.floor(p.z / 4) * 19349663;
    const cell = this.hash.get(key); if (!cell) return;
    const i = cell.indexOf(p); if (i >= 0) cell.splice(i, 1);
  }

  /** Max penetration of footprint f against already placed props (except `self`). */
  _propOverlap(f, self = null) {
    let worst = 0;
    this._cellsAround(f, (q) => { if (q === self || q.dropped) return; const d = this._penetration(f, q.fp); if (d > worst) worst = d; });
    return worst;
  }

  add(kind, x, y, z, yaw = 0) {
    const type = PROP_TYPES[kind];
    if (!type) { console.warn('[props] unknown kind', kind); return null; }
    // reject overlapping placements (overlapping sleeping bodies would explode apart when woken)
    const sh = type.shape;
    const r = sh[0] === 'box' ? Math.max(sh[1], sh[3]) : sh[0] === 'cyl' ? sh[2] : sh[1];
    const fp = this._footprint(type, x, y, z, yaw);
    if (OLD_PLACE) { // --propsOldPlace: the pre-fix loose circle test (A/B for the placement scan)
      let bad = false;
      this._cellsAround(fp, (q) => { const lim = (r + q.r) * 0.85; if ((q.x - x) ** 2 + (q.z - z) ** 2 < lim * lim && Math.abs(q.y - y) < 3) { bad = true; return false; } });
      if (bad) { this.placeStats.rejected++; return null; }
    } else if (this._propOverlap(fp) > PLACE_TOL) { this.placeStats.rejected++; return null; }
    const p = { kind, type, x, y, z, yaw, r, fp, body: null, collider: null, index: -1, broken: false, awake: false, hitBy: null, lastHit: -9, knocked: false, armed: false };
    this._hashAdd(p);
    this.props.push(p);
    this.placeStats.added++;
    return p;
  }

  // -------------------------------------------------------------- finalize-time static check
  /** Static cuboid colliders (barriers, buildings, walls, arena ramps) in an 8 m grid. Built before the first physics
   *  step, so Rapier scene queries are not available yet: candidates come from this grid and the exact test is
   *  collider.contactShape (works without the broad phase). */
  _collectStatics() {
    const physics = this.ctx.physics, list = [], grid = new Map(), global = [], meshes = [];
    try {
      physics.world.forEachCollider((c) => {
        const ud = physics.userData.get(c.handle);
        if (!ud || ud.kind !== 'static' || c.isSensor()) return;
        if (c.shapeType() === RAPIER.ShapeType.TriMesh) { meshes.push(c); return; } // ground surfaces (props sit on them)
        if (c.shapeType() !== RAPIER.ShapeType.Cuboid) return;
        const he = c.halfExtents(), t = c.translation(), r = c.rotation();
        _q.set(r.x, r.y, r.z, r.w); _m.makeRotationFromQuaternion(_q);
        const e = _m.elements;
        const ax = Math.abs(e[0]) * he.x + Math.abs(e[4]) * he.y + Math.abs(e[8]) * he.z;
        const ay = Math.abs(e[1]) * he.x + Math.abs(e[5]) * he.y + Math.abs(e[9]) * he.z;
        const az = Math.abs(e[2]) * he.x + Math.abs(e[6]) * he.y + Math.abs(e[10]) * he.z;
        const s = { c, x0: t.x - ax, x1: t.x + ax, y0: t.y - ay, y1: t.y + ay, z0: t.z - az, z1: t.z + az };
        list.push(s);
        const gx0 = Math.floor(s.x0 / 8), gx1 = Math.floor(s.x1 / 8), gz0 = Math.floor(s.z0 / 8), gz1 = Math.floor(s.z1 / 8);
        if ((gx1 - gx0 + 1) * (gz1 - gz0 + 1) > 400) { global.push(s); return; }
        for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
          const k = gx * 73856093 ^ gz * 19349663;
          let cell = grid.get(k); if (!cell) { cell = []; grid.set(k, cell); } cell.push(s);
        }
      });
    } catch (e) { console.error('[props] static scan failed', e); }
    return { list, grid, global, meshes };
  }

  /** Ground surface (static trimeshes) under (x, z) closest to yHint (within ±0.6 m), or null. */
  _groundAt(st, x, z, yHint) {
    let best = null;
    try {
      const ray = new RAPIER.Ray({ x, y: yHint + 0.6, z }, { x: 0, y: -1, z: 0 });
      for (const c of st.meshes) {
        const toi = c.castRay(ray, 1.2, true);
        if (toi === null || toi === undefined || toi < 0) continue;
        const y = yHint + 0.6 - toi;
        if (best === null || Math.abs(y - yHint) < Math.abs(best - yHint)) best = y;
      }
    } catch { best = null; }
    return best;
  }

  _propShape(type) {
    const sh = type.shape;
    return sh[0] === 'box' ? new RAPIER.Cuboid(sh[1], sh[2], sh[3]) : sh[0] === 'cyl' ? new RAPIER.Cylinder(sh[1], sh[2]) : new RAPIER.Ball(sh[1]);
  }

  /** Deepest penetration of prop p (at p.x/y/z/yaw) into a static cuboid: {depth, nx, nz, ny} or null. */
  _staticOverlap(p, st, shape) {
    const t = p.type, sh = t.shape, cy = sh[0] === 'box' ? sh[2] : sh[1];
    const px = p.x, py = p.y + cy + 0.04, pz = p.z;
    _q.setFromAxisAngle(UP, p.yaw);
    const rot = { x: _q.x, y: _q.y, z: _q.z, w: _q.w }, pos = { x: px, y: py, z: pz };
    const R = p.fp.br + 0.05, y0 = p.y, y1 = p.fp.y1;
    let worst = null;
    const test = (s) => {
      if (s.x1 < px - R || s.x0 > px + R || s.z1 < pz - R || s.z0 > pz + R || s.y1 < y0 || s.y0 > y1) return;
      let ct = null;
      try { ct = s.c.contactShape(shape, pos, rot, 0); } catch { ct = null; }
      if (!ct || ct.distance >= -PLACE_TOL) return;
      const d = -ct.distance;
      if (!worst || d > worst.depth) worst = { depth: d, nx: ct.normal1.x, ny: ct.normal1.y, nz: ct.normal1.z };
    };
    const gx0 = Math.floor((px - R) / 8), gx1 = Math.floor((px + R) / 8), gz0 = Math.floor((pz - R) / 8), gz1 = Math.floor((pz + R) / 8);
    const seen = this._seen || (this._seen = new Set()); seen.clear();
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
      const cell = st.grid.get(gx * 73856093 ^ gz * 19349663);
      if (cell) for (const s of cell) { if (seen.has(s)) continue; seen.add(s); test(s); }
    }
    for (const s of st.global) test(s);
    return worst;
  }

  /** Nudge props out of static cuboids (min translation, horizontal, <= NUDGE_MAX, re-checked vs statics + props) or drop them. */
  _fixStaticOverlaps() {
    const st = this._collectStatics();
    if (!st.list.length) return st;
    const shapes = new Map();
    for (const p of this.props) {
      let shape = shapes.get(p.kind); if (!shape) { shape = this._propShape(p.type); shapes.set(p.kind, shape); }
      let ov = this._staticOverlap(p, st, shape);
      if (!ov) continue;
      const ox = p.x, oz = p.z;
      let ok = false;
      for (let it = 0; it < 4 && ov; it++) {
        const hl = Math.hypot(ov.nx, ov.nz);
        if (hl < 0.3) break; // pushed up/down by the static (it sits inside a box top): no horizontal way out
        const k = (ov.depth + 0.03) / hl;
        this._hashRemove(p);
        p.x += ov.nx / hl * k; p.z += ov.nz / hl * k;
        p.fp = this._footprint(p.type, p.x, p.y, p.z, p.yaw);
        this._hashAdd(p);
        if (Math.hypot(p.x - ox, p.z - oz) > NUDGE_MAX) break;
        ov = this._staticOverlap(p, st, shape);
        if (!ov) { ok = this._propOverlap(p.fp, p) <= PLACE_TOL; break; }
      }
      if (ok) { // stand it on the ground where it ended up (it may have moved off/onto a curb)
        const gy = this._groundAt(st, p.x, p.z, p.y);
        if (gy !== null && Math.abs(gy - p.y) > 0.02) {
          p.y = gy; p.fp = this._footprint(p.type, p.x, p.y, p.z, p.yaw);
          ok = !this._staticOverlap(p, st, shape) && this._propOverlap(p.fp, p) <= PLACE_TOL;
        }
      }
      if (ok) { this.placeStats.staticNudged++; continue; }
      p.dropped = true; this._hashRemove(p); this.placeStats.staticDropped++;
    }
    if (this.placeStats.staticDropped) this.props = this.props.filter((p) => !p.dropped);
    return st;
  }

  /** Independent post-check (--propScan): pairwise footprints + Rapier contact against statics. */
  _postCheck(st) {
    let pp = 0, ps = 0, worstPP = 0, worstPS = 0;
    const shapes = new Map(), verbose = cliArgs().propScan === 'v', L = [];
    for (const p of this.props) {
      this._cellsAround(p.fp, (q) => { if (q === p || q.dropped || q.gi < p.gi) return; const d = this._penetration(p.fp, q.fp); if (d > PLACE_TOL) { pp++; worstPP = Math.max(worstPP, d); if (verbose) L.push(`${p.kind}+${q.kind} ${d.toFixed(2)}m @${p.x.toFixed(1)},${p.z.toFixed(1)}`); } });
      let shape = shapes.get(p.kind); if (!shape) { shape = this._propShape(p.type); shapes.set(p.kind, shape); }
      const ov = st && st.list.length ? this._staticOverlap(p, st, shape) : null;
      if (ov) { ps++; worstPS = Math.max(worstPS, ov.depth); if (verbose) L.push(`${p.kind}+STATIC ${ov.depth.toFixed(2)}m @${p.x.toFixed(1)},${p.z.toFixed(1)}`); }
    }
    if (verbose && L.length) console.log('[props] overlaps: ' + L.join(' | '));
    this.placeStats.postPropOverlaps = pp; this.placeStats.postStaticOverlaps = ps;
    return { pp, ps, worstPP, worstPS };
  }

  finalize(group) {
    const t0 = performance.now();
    // footprints from the final positions (arena.js re-heights props after placing them), then static overlaps
    for (const p of this.props) p.fp = this._footprint(p.type, p.x, p.y, p.z, p.yaw);
    let st = null;
    try { st = OLD_PLACE ? this._collectStatics() : this._fixStaticOverlaps(); } catch (e) { console.error('[props] static overlap fix failed', e); }
    this._meshHandles = new Set((st?.meshes || []).map((c) => c.handle)); // ground trimeshes (skipped by _separate)
    for (let i = 0; i < this.props.length; i++) this.props[i].gi = i; // stable index (net sync: same on every peer)
    const scan = !!(cliArgs().propScan || cliArgs().stats);
    if (scan) {
      const r = this._postCheck(st);
      const S = this.placeStats;
      console.log(`[props] placement: ${this.props.length} props (added ${S.added}, rejected overlapping ${S.rejected}), static overlaps nudged ${S.staticNudged} dropped ${S.staticDropped}; post-check overlaps: prop-prop ${r.pp} (worst ${r.worstPP.toFixed(3)} m) prop-static ${r.ps} (worst ${r.worstPS.toFixed(3)} m); ${st ? st.list.length : 0} static boxes; ${(performance.now() - t0).toFixed(0)} ms`);
    }
    this.hash.clear();
    this._grid = new Map();
    for (const p of this.props) this._gridPut(p, p.x, p.z);
    const { physics } = this.ctx;
    // group by kind
    for (const p of this.props) {
      let e = this.byType.get(p.kind);
      if (!e) { e = { type: p.type, list: [] }; this.byType.set(p.kind, e); }
      p.index = e.list.length; e.list.push(p);
    }
    for (const [kind, e] of this.byType) {
      const b = new MeshBuilder();
      e.type.geo(b);
      const geo = b.build();
      const mesh = new THREE.InstancedMesh(geo, this.material, e.list.length);
      mesh.name = 'props_' + kind;
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      e.mesh = mesh;
      for (const p of e.list) {
        _q.setFromAxisAngle(UP, p.yaw);
        _p.set(p.x, p.y, p.z);
        _m.compose(_p, _q, _s);
        mesh.setMatrixAt(p.index, _m);
      }
      mesh.computeBoundingSphere();
      // generous bounds so moved props never get culled wrongly
      if (mesh.boundingSphere) mesh.boundingSphere.radius += 40;
      group.add(mesh);
    }
    // bodies
    for (const p of this.props) this._createBody(p);
    this._offs.push(physics.onContactForce((evt) => this._onContact(evt)));
    this._offs.push(physics.onCollision((evt) => this._onCollide(evt)));
    this._offs.push(bus.on('explosion', (e) => this._onExplosion(e)));
    if (this.ctx.debris) this.ctx.debris.autoBlast = false;
    // post-physics hook (DebrisSystem runs after mode.postPhysics every fixed step): separation speed clamp
    this._post = (dt) => this._postStep(dt);
    try { this.ctx.debris?.postStep?.push(this._post); } catch {}
    // break sync (real online events only: never the menu attract race, never parallel stunt instances)
    const def = this.ctx.def, rep = this.ctx.replicator;
    this._evKey = `${def?.seed ?? 0}:${def?.trackId || def?.track || ''}:${this.props.length}`;
    this._netOk = !!(rep?.onEvent && rep?.sendEvent && def && !def.attract && def.kind !== 'attract' && def.kind !== 'stunt' && def.kind !== 'dev');
    if (this._netOk) {
      const off = rep.onEvent('prop:brk', (d) => { try { this._onRemoteBreaks(d); } catch (e) { console.error('[props] remote breaks', e); } });
      if (off) this._offs.push(off);
    }
  }

  get _netOn() { return this._netOk && !!this.ctx.session?.isOnline; }

  _onRemoteBreaks(d) {
    if (!d || d.e !== this._evKey || !Array.isArray(d.l)) return;
    for (const raw of d.l) {
      const p = this.props[raw | 0];
      if (!p || p.broken || p.queued || !p.body) continue;
      p.queued = true;
      this.pendingBreaks.push({ p, car: null, impulse: 1e9, carBody: null, remote: true });
      this.runStats.remoteBreaks++;
    }
  }

  // -------------------------------------------------------------- runtime safety nets
  /** Pre-step: awake props that interpenetrate another prop or a wall by > SEP_DEPTH are moved apart kinematically
   *  (a few cm per step) and flagged for the post-step speed clamp. */
  _separate() {
    const ph = this.ctx.physics, world = ph.world, UD = ph.userData, meshes = this._meshHandles;
    // bounded cost: a round-robin slice of the awake props per call (a deep overlap persists, so it is caught within a
    // few calls); props already separating are always re-checked
    const A = this.active, nA = A.length, budget = Math.min(nA, 10);
    const i0 = (this._sepRR = ((this._sepRR || 0) + budget) % Math.max(1, nA));
    for (let n = 0; n < nA; n++) {
      const p = A[(i0 + n) % nA];
      if (n >= budget && !(p.sepUntil > this.time)) continue;
      if (p.remote || p.broken || !p.body || !p.collider) continue;
      let best = 0, nx = 0, nz = 0, other = null;
      try {
        world.contactPairsWith(p.collider, (c2) => {
          const u = UD.get(c2.handle);
          if (!u || (u.kind !== 'static' && u.kind !== 'prop')) return;
          if (meshes && meshes.has(c2.handle)) return; // ground trimesh: Rapier handles resting contacts fine
          world.contactPair(p.collider, c2, (m, flipped) => {
            const n = m.numContacts(); if (!n) return;
            let d = 0; for (let k = 0; k < n; k++) { const cd = m.contactDist(k); if (-cd > d) d = -cd; }
            if (d <= best) return;
            const nn = m.normal(), s = flipped ? -1 : 1;     // world normal from p toward the other collider
            if (Math.abs(nn.y) > 0.7) return;                // ground / stacked contacts: Rapier handles those fine
            const hl = Math.hypot(nn.x, nn.z) || 1;
            best = d; nx = nn.x * s / hl; nz = nn.z * s / hl; other = u.kind === 'prop' ? u.ref : null;
          });
        });
      } catch { continue; }
      if (best <= SEP_DEPTH) continue;
      // static: p moves; prop vs prop: same class -> half each, else the light one moves
      let mp = 1, mo = 0;
      if (other && other.body && !other.broken) {
        if (p.light === other.light) { mp = 0.5; mo = 0.5; } else if (p.light) { mp = 1; mo = 0; } else { mp = 0; mo = 1; }
      }
      const step = Math.min(SEP_STEP * 2, best); // runs every 2nd step
      try {
        if (mp) { const t = p.body.translation(); p.body.setTranslation({ x: t.x - nx * step * mp, y: t.y, z: t.z - nz * step * mp }, true); if (!(p.sepUntil > this.time)) { const v0 = p.body.linvel(); p.sepSpeed = Math.hypot(v0.x, v0.y, v0.z); } p.sepUntil = this.time + 0.35; }
        if (mo) { const o = other.body.translation(); other.body.setTranslation({ x: o.x + nx * step * mo, y: o.y, z: o.z + nz * step * mo }, true); if (!other.awake) this._activate(other); if (!(other.sepUntil > this.time)) { const v1 = other.body.linvel(); other.sepSpeed = Math.hypot(v1.x, v1.y, v1.z); } other.sepUntil = this.time + 0.35; }
      } catch { continue; }
      this.runStats.separations++;
    }
  }

  /** Post-step: props that were deep in something must not be launched by the solver's depenetration. */
  _postStep() {
    if (this._smackQ.length) this._flushSmacks();
    const A = this.active, now = this.time;
    for (let i = 0; i < A.length; i++) {
      const p = A[i];
      if (!(p.sepUntil > now) || p.broken || !p.body) continue;
      if (now - p.lastHit < 0.3 || now - (p.blastT ?? -9) < 0.4) continue; // a real smack / blast: keep it
      try {
        const v = p.body.linvel(), s = Math.hypot(v.x, v.y, v.z);
        // only a sudden kick (depenetration launch) is clamped; a prop that was already moving keeps its speed
        const prev = p.sepSpeed ?? 0;
        if (s > SEP_VMAX && s > prev + 1.5) {
          const lim = Math.max(SEP_VMAX, prev), k = lim / s;
          p.body.setLinvel({ x: v.x * k, y: v.y * k, z: v.z * k }, true);
          const w = p.body.angvel(); p.body.setAngvel({ x: w.x * 0.5, y: w.y * 0.5, z: w.z * 0.5 }, true);
          p.sepSpeed = lim; this.runStats.clamps++;
        } else p.sepSpeed = s;
      } catch {}
    }
  }

  /** Make light prop p transparent to cars for `secs` (still collides with the world, props and ragdolls). */
  _ghost(p, secs) {
    if (!p.collider || p.broken) return;
    const until = this.time + secs;
    if (p.ghost) { const g = this._ghosts.find((x) => x.p === p); if (g) g.until = Math.max(g.until, until); return; }
    try { p.collider.setCollisionGroups(GHOST_GROUPS); } catch { return; }
    p.ghost = true;
    this._ghosts.push({ p, until });
    this.runStats.ghosted++;
  }

  /** Light props can't push a car (dominance), but the car's CCD still clamps its motion against them: a car wedged
   *  on light props (e.g. squeezed against a wall or each other) crawls at a fraction of its speed = "stuck". Detect
   *  that per local car and make the props involved car-transparent for a moment (they get the car's speed + a hop). */
  _unpinCars() {
    const m = this.ctx.game?.mode;
    const cars = m && m.ctx === this.ctx ? m.cars : null;
    // restore ghosts
    for (let i = this._ghosts.length - 1; i >= 0; i--) {
      const g = this._ghosts[i];
      if (this.time < g.until) continue;
      if (g.p.collider && !g.p.broken) { try { g.p.collider.setCollisionGroups(DEFAULT_GROUPS.prop); } catch {} }
      g.p.ghost = false;
      this._ghosts.splice(i, 1);
    }
    if (!cars) return;
    const dt = 1 / 60;
    for (const car of cars.values()) {
      if (!car || !car.isLocal || !car.body) continue;
      let tr = this._carTrack.get(car);
      let t; try { t = car.body.translation(); } catch { continue; }
      if (!tr) { tr = { x: t.x, y: t.y, z: t.z, stall: 0 }; this._carTrack.set(car, tr); continue; }
      const moved = Math.hypot(t.x - tr.x, t.y - tr.y, t.z - tr.z);
      tr.x = t.x; tr.y = t.y; tr.z = t.z;
      const v = car.velocity, sp = v ? Math.hypot(v.x, v.y, v.z) : 0;
      const stalled = !(sp < 8 || moved > 0.45 * sp * dt || moved > 3);
      // stall bookkeeping (any cause) for the runtime log: how long cars crawl with a high velocity reading
      if (stalled) tr.run = (tr.run || 0) + 1;
      else if (tr.run) { if (tr.run >= 3) { this.runStats.stallRuns = (this.runStats.stallRuns || 0) + 1; this.runStats.stallSteps = (this.runStats.stallSteps || 0) + tr.run; this.runStats.stallMax = Math.max(this.runStats.stallMax || 0, tr.run); } tr.run = 0; }
      if (!stalled) { tr.stall = 0; continue; }
      // which light props touch this car? (inside its body box grown by the prop radius; a car that hit a wall next
      // to a row of cones must not send the cones flying)
      const near = this._near || (this._near = []); near.length = 0;
      const d = car.spec?.dims || {}, hw = (d.width || 1.9) / 2, hl = (d.length || 4.4) / 2;
      let r; try { r = car.body.rotation(); } catch { continue; }
      _q.set(r.x, r.y, r.z, r.w).invert();
      for (let i = 0; i < this.active.length; i++) {
        const p = this.active[i];
        if (!p.light || p.broken || !p.body || p.ghost) continue;
        const q = p.body.translation();
        if ((q.x - t.x) ** 2 + (q.z - t.z) ** 2 > 16) continue;
        _v.set(q.x - t.x, q.y - t.y, q.z - t.z).applyQuaternion(_q);
        const pr = p.r + 0.25;
        if (Math.abs(_v.x) < hw + pr && Math.abs(_v.z) < hl + pr && _v.y > -1.5 && _v.y < 2.5) near.push(p);
      }
      if (!near.length) { tr.stall = 0; continue; }
      if (++tr.stall < 2) continue;
      tr.stall = 0;
      this.runStats.stalls++;
      if (UNPIN_OFF) continue; // A/B
      for (const p of near) {
        try {
          this._ghost(p, 0.6);
          p.body.setLinvel({ x: v.x * 1.05, y: Math.max(0, v.y) + 3.5, z: v.z * 1.05 }, true);
        } catch {}
      }
      if (cliArgs().propScan === 'v') {
        // what is the car actually touching? (diagnostics: light props vs static/heavy)
        const touch = [];
        try {
          const ph = this.ctx.physics, n = car.body.numColliders();
          for (let k = 0; k < n; k++) ph.world.contactPairsWith(car.body.collider(k), (c2) => { const u = ph.userData.get(c2.handle); touch.push(u ? (u.kind === 'prop' ? (u.ref?.light ? 'L:' : 'H:') + u.ref?.kind : u.kind) : '?'); });
        } catch {}
        console.log(`[props] unpinned ${car.name || car.id} at ${(sp * 3.6).toFixed(0)} km/h (moved ${(moved / dt).toFixed(1)} m/s): ${near.length} light prop(s) ${near.map((p) => p.kind).join(',')} made car-transparent; touching [${touch.join(',')}]`);
      }
    }
  }

  _createBody(p) {
    const { physics } = this.ctx;
    const t = p.type, sh = t.shape;
    _q.setFromAxisAngle(UP, p.yaw);
    let cy;
    let cd;
    if (sh[0] === 'box') { cd = RAPIER.ColliderDesc.cuboid(sh[1], sh[2], sh[3]); cy = sh[2]; }
    else if (sh[0] === 'cyl') { cd = RAPIER.ColliderDesc.cylinder(sh[1], sh[2]); cy = sh[1]; }
    else { cd = RAPIER.ColliderDesc.ball(sh[1]); cy = sh[1]; }
    p.cy = cy;
    const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y + cy + 0.04, p.z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w })
      .setLinearDamping(t.mass > 300 ? 0.4 : 0.08).setAngularDamping(t.mass > 300 ? 0.8 : 0.3).setCanSleep(true);
    p.light = ONE_WAY && t.mass <= LIGHT_PROP_MAX;
    if (p.light) bd.setDominanceGroup(-1);
    const body = physics.world.createRigidBody(bd);
    cd.setMass(t.mass).setFriction(t.mat === 'rubber' ? 0.9 : 0.6).setRestitution(t.bouncy ? 0.8 : 0.15)
      .setCollisionGroups(DEFAULT_GROUPS.prop)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS | RAPIER.ActiveEvents.COLLISION_EVENTS) // FIX-PERF3: collision start = wake (see _onCollide)
      .setContactForceEventThreshold(Math.max(200, Math.min(isFinite(t.brk) ? t.brk : 1e9, t.mass * 3) * 60 * 0.5));
    // collider offset: body origin is at collider center
    const c = physics.world.createCollider(cd, body);
    physics.register(c, { kind: 'prop', ref: p, material: t.mat });
    body.sleep();
    p.body = body; p.collider = c; p.sys = this;
    this.colliderToProp.set(c.handle, p);
  }

  /** FIX-PERF3: a resting prop that something (another prop, debris, a ragdoll) starts touching is picked up the same
   *  step instead of by the round-robin scan up to ~14 frames later (its body moved while its instance did not). */
  _onCollide(evt) {
    if (!evt.started) return;
    const u1 = evt.u1, u2 = evt.u2;
    if (u1 && u1.kind === 'prop') { const p = u1.ref; if (p && !p.awake && !p.broken && p.body) this._activate(p); }
    if (u2 && u2.kind === 'prop') { const p = u2.ref; if (p && !p.awake && !p.broken && p.body) this._activate(p); }
    this.runStats.collide = (this.runStats.collide || 0) + 1;
  }

  _onContact(evt) {
    let p, other;
    if (evt.u1 && evt.u1.kind === 'prop') { p = evt.u1.ref; other = evt.u2; }
    else if (evt.u2 && evt.u2.kind === 'prop') { p = evt.u2.ref; other = evt.u1; }
    if (!p || p.broken || !p.type) return;
    const impulse = evt.force / 60;
    const car = other && other.kind === 'car' ? other.ref : null;
    if (!p.awake) this._activate(p);
    if (car) { this._carSmack(p, car, impulse); return; }
    let eff = impulse * (other && other.kind === 'static' ? (this.time < 3 ? 0 : 0.4) : (this.time < 3 ? 0.2 : 0.9));
    if (eff > p.type.brk && !p.queued) {
      p.queued = true;
      this.pendingBreaks.push({ p, car: p.hitBy, impulse: eff, carBody: null });
    }
  }

  /** Car.js swept-body query found light prop `p` in the car's path. Rapier's contact-force events miss many dominance
   *  contacts, so this is the reliable trigger for knock/score/break on light props (same path as a contact event). */
  carHit(p, car) {
    if (!p || p.broken || !p.body || !p.light || p.popped || p.smackQ) return;
    // FIX-PERF3: this runs INSIDE Car.js's world.intersectionsWithShape callback, i.e. while Rapier's world is borrowed by
    // the query. Every body/collider mutation in there throws ("recursive use of an object detected which would lead to
    // unsafe aliasing in rust") and _carSmack swallowed it: the designed kick-clear + car-transparency never happened,
    // the car's CCD then clamped the chassis against the prop it was ploughing through (0-50 % of the step's travel
    // for 1-3 steps per hit at 80-160 km/h = the visible hitch "when you drive into objects"; the stall detector freed
    // it 2 steps later). Queue it; _flushSmacks() runs at the start of fixedUpdate, which every mode calls after the
    // cars' fixedUpdate (= after the sweeps) and before physics.step, i.e. in the same step as before.
    p.smackQ = true;
    this._smackQ.push(p, car);
  }

  /** Smacks queued by carHit (see there). Also called from the post-step hook in case a host steps props before cars. */
  _flushSmacks() {
    const Q = this._smackQ;
    if (!Q.length) return;
    for (let i = 0; i < Q.length; i += 2) {
      const p = Q[i], car = Q[i + 1];
      p.smackQ = false;
      if (p.broken || !p.body || p.popped || !car) continue;
      try {
        if (!p.awake) this._activate(p);
        this._carSmack(p, car, 0);
      } catch (e) { console.error('[props] smack failed', e); }
    }
    Q.length = 0;
  }

  _carSmack(p, car, impulse) {
    // light prop smacked by a car: a little extra lift + spin so it flies up and away instead of getting wedged under the
    // bumper (the car itself is unaffected: dominance, see LIGHT_PROP_MAX)
    if (p.light && !p.popped && p.body) {
      const cv = car.velocity, sp = cv ? Math.hypot(cv.x, cv.z) : 0;
      if (sp > 4) {
        p.popped = true; p.poppedT = this.time;
        // the solver may spread a dominance contact over several steps (nose rides over it): rate the first smack by
        // what a solid hit at this speed delivers (m·Δv), so light props still break reliably (score / nitro / debris)
        impulse = Math.max(impulse, p.type.mass * sp * 0.6);
        const m = p.type.mass, k = Math.min(1, sp / 30);
        try {
          if (sp > 8 && !UNPIN_OFF) {
            // FIX-NORESPAWN: kick it clear of the car (faster than the car, away from its centre line, up). Left in the
            // car's path, the car's CCD clamps its motion against the prop every step = car crawls "stuck" on a cone
            // (measured: up to 11 s). Car-transparent for a moment so the first steps can't clamp either.
            const t = p.body.translation(), cp = car.position;
            let ox = t.x - cp.x, oz = t.z - cp.z; const ol = Math.hypot(ox, oz) || 1; ox /= ol; oz /= ol;
            const up = (1.5 + sp * 0.12) * (p.type.tall ? 0.5 : 1);
            p.body.setLinvel({ x: cv.x * 1.1 + ox * sp * 0.3, y: Math.max(0, cv.y) + up, z: cv.z * 1.1 + oz * sp * 0.3 }, true);
            this._ghost(p, 0.25);
          } else p.body.applyImpulse({ x: cv.x * 0.12 * m, y: (1.5 + sp * 0.16) * m * (p.type.tall ? 0.5 : 1), z: cv.z * 0.12 * m }, true);
          const I = m * (p.type.tall ? 2 : 0.3) * k;
          p.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * I * 6, y: (Math.random() - 0.5) * I * 3, z: (Math.random() - 0.5) * I * 6 }, true);
        } catch (err) { if (!this._smackErr) { this._smackErr = true; console.warn('[props] smack failed', err && err.message); } }
      }
    }
    if (this.time - p.lastHit > 0.35 && impulse > 15 && p.body) {
      p.lastHit = this.time;
      const first = !p.knocked;
      p.knocked = true;
      p.hitBy = car;
      const t = p.body.translation();
      bus.emit('prop:hit', { prop: p, car, point: new THREE.Vector3(t.x, t.y, t.z), impulse, material: p.type.mat, kind: p.kind, value: first ? Math.round(p.type.score * 0.3) : 0, nitro: first ? p.type.nitro * 0.3 : 0 });
    }
    if (impulse > p.type.brk && !p.queued) {
      p.queued = true;
      this.pendingBreaks.push({ p, car, impulse, carBody: car.body });
    }
  }

  _activate(p, watch = true) {
    if (p.awake || p.broken) return;
    p.awake = true; p.moved = true;
    this.active.push(p);
    if (watch) this._watchAround(p);
  }

  // ---------------------------------------------------------- FIX-PERF3: neighbour wake watch
  // A prop woken by ANOTHER prop (a kicked cone flying into the next row), by debris or a ragdoll is only found by the
  // round-robin isSleeping() scan in update() (96 props per frame = a full pass every ~14 frames): its body was already
  // moving while its instance still showed the old pose, then it jumped (gauntlet, --wakeCheck: ~180 such frames per
  // 45 s). Now every prop that wakes puts its resting neighbours (WATCH_R) on a short watch list that is checked every
  // frame, so chains (row after row of cones, a fence line, a stack of pallets) are picked up the frame they move.
  _gridKey(x, z) { return Math.floor(x / 4) * 73856093 ^ Math.floor(z / 4) * 19349663; }
  _gridPut(p, x, z) {
    const k = this._gridKey(x, z);
    if (p._gk === k) return;
    if (p._gk !== undefined) { const c = this._grid.get(p._gk); const i = c ? c.indexOf(p) : -1; if (i >= 0) { c[i] = c[c.length - 1]; c.pop(); } }
    let c = this._grid.get(k); if (!c) { c = []; this._grid.set(k, c); }
    c.push(p); p._gk = k; p._gx = x; p._gz = z;
  }
  _watchAround(p) {
    const G = this._grid, W = this._watch;
    if (!G || p._gx === undefined || W.length >= WATCH_MAX) return;
    const x0 = Math.floor((p._gx - WATCH_R) / 4), x1 = Math.floor((p._gx + WATCH_R) / 4), z0 = Math.floor((p._gz - WATCH_R) / 4), z1 = Math.floor((p._gz + WATCH_R) / 4);
    const until = this.time + WATCH_S;
    for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
      const c = G.get(gx * 73856093 ^ gz * 19349663); if (!c) continue;
      for (let i = 0; i < c.length; i++) {
        const q = c[i];
        if (q === p || q.awake || q.broken || !q.body) continue;
        q.watchT = until;
        if (!q.watching) { q.watching = true; W.push(q); if (W.length >= WATCH_MAX) return; }
      }
    }
  }

  _onExplosion(e) {
    if (!e || !e.position) return;
    if (e.remote) return; // the owner's world simulates the blast; breaks and poses are replicated
    try {
      const c = e.position, R = e.radius || 10, F = e.force || 14;
      const r2 = R * R, far2 = (R + 6) * (R + 6);
      for (const p of this.props) {
        if (p.broken || !p.body) continue;
        // FIX-HITCH: a prop that never woke still sits at its placement -> skip far ones without a WASM translation() call
        if (!p.moved && (p.x - c.x) * (p.x - c.x) + (p.z - c.z) * (p.z - c.z) > far2) continue;
        const t = p.body.translation();
        const dx = t.x - c.x, dy = t.y - c.y, dz = t.z - c.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) continue;
        const d = Math.sqrt(d2) || 0.05;
        const fall = 1 - d / R;
        if (p.type.explosive && !p.armed) {
          p.armed = true;
          this.pendingBlasts.push({ p, at: this.time + 0.1 + Math.random() * 0.2, car: e.car || null });
          continue;
        }
        if (isFinite(p.type.brk) && fall > 0.35 && p.type.brk < 400 && !p.queued) {
          p.queued = true;
          this.pendingBreaks.push({ p, car: e.car || null, impulse: p.type.brk * 2, blast: { c, F: F * fall } });
          continue;
        }
        this._activate(p, false); // (a blast wakes everything in its radius itself; what flies further is caught by _onCollide)
        p.blastT = this.time;
        const m = p.body.mass();
        // spectacle: sqrt falloff keeps mid-range props flying, strong upward kick so the blast reads as a dome of junk
        const k = F * 1.35 * Math.sqrt(fall) * m;
        p.body.applyImpulse({ x: dx / d * k, y: (Math.max(0, dy / d) * 0.5 + 1.0) * k, z: dz / d * k }, true);
        p.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * k * 0.3, y: (Math.random() - 0.5) * k * 0.2, z: (Math.random() - 0.5) * k * 0.3 }, true);
      }
      this.ctx.debris?.blast(c, R * 1.2, F);
    } catch (err) { console.error('[props] explosion failed', err); }
  }

  _break(job) {
    const p = job.p;
    if (p.broken || !p.body) return;
    const { physics, debris } = this.ctx;
    const body = p.body;
    const t = body.translation(), r = body.rotation(), lv = body.linvel();
    const pos = new THREE.Vector3(t.x, t.y, t.z);
    _q.set(r.x, r.y, r.z, r.w);
    // impact velocity: blend of the hitting car's velocity and the prop's own
    let vx = lv.x, vy = lv.y, vz = lv.z;
    if (job.carBody) { try { const cv = job.carBody.linvel(); vx = vx * 0.3 + cv.x * 0.8; vy = Math.max(vy, 0) + 2.5; vz = vz * 0.3 + cv.z * 0.8; } catch { /* body gone */ } }
    p.broken = true;
    if (!job.remote && p.gi !== undefined) this._outBreaks.push(p.gi); // smashed here -> smashed on every peer
    this.colliderToProp.delete(p.collider.handle);
    // FIX-PERF3: park the body (disabled: out of the simulation, the broad phase and every query) instead of removing it
    // mid-race. removeRigidBody cost 0.25 ms on average in the race world (0.7 ms worst, 1600 bodies), disabling ~2 us.
    // Parked bodies are removed in dispose() (the world is freed with the event anyway).
    physics.unregister(p.collider);
    try { body.setEnabled(false); this._parked.push(body); } catch { physics.removeBody(body); }
    p.body = null;
    if (p.ghost) { p.ghost = false; const gi = this._ghosts.findIndex((g) => g.p === p); if (gi >= 0) this._ghosts.splice(gi, 1); }
    const e = this.byType.get(p.kind);
    e.mesh.setMatrixAt(p.index, _zero);
    e.mesh.instanceMatrix.needsUpdate = true;
    const ai = this.active.indexOf(p); if (ai >= 0) this.active.splice(ai, 1);
    if (p.type.explosive && !job.blast) job.blast = { c: new THREE.Vector3(t.x, t.y - p.cy - 0.3, t.z), F: 15 };
    // debris (FIX-PERF3: scratch objects, spawnBox copies the values: was 5 allocations + a spread per piece)
    if (debris && p.type.pieces && !job.remote) {
      let budget = this.maxPieces;
      const S = _spawn;
      for (const pc of p.type.pieces) {
        const n = Math.min(pc.n, budget); budget -= n;
        for (let i = 0; i < n; i++) {
          _v.set((Math.random() - 0.5) * 0.8, Math.random() * p.cy * 1.6, (Math.random() - 0.5) * 0.8).applyQuaternion(_q);
          const ppos = S.position.set(t.x + _v.x, t.y - p.cy + 0.15 + Math.abs(_v.y), t.z + _v.z);
          let bvx = vx, bvy = vy, bvz = vz;
          if (job.blast) {
            const dx = ppos.x - job.blast.c.x, dz = ppos.z - job.blast.c.z, dl = Math.hypot(dx, dz) || 1;
            bvx += dx / dl * job.blast.F; bvz += dz / dl * job.blast.F; bvy += job.blast.F * 0.9;
          }
          const sp = 3.5, c = pc.c[i % pc.c.length];
          S.size = pc.s; S.color.setRGB(c[0], c[1], c[2]);
          S.quaternion.setFromEuler(_e.set(Math.random() * 6, Math.random() * 6, Math.random() * 6));
          S.velocity.set(bvx + (Math.random() - 0.5) * sp, bvy + Math.random() * sp * 1.2, bvz + (Math.random() - 0.5) * sp);
          S.angularVelocity.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
          S.mass = pc.m || Math.max(0.3, p.type.mass / 12); S.lifetime = 8 + Math.random() * 4; S.material = pc.mat || p.type.mat;
          debris.spawnBox(S);
        }
        if (budget <= 0) break;
      }
    }
    bus.emit('prop:broken', { prop: p, car: job.car || null, position: pos, material: p.type.mat, kind: p.kind, value: p.type.score, nitro: p.type.nitro });
    if (p.type.explosive && !job.remote) {
      bus.emit('explosion', { position: pos.clone(), radius: p.kind === 'propane' ? 11 : 10, force: 14, source: p.type.explosive, car: job.car || null });
    }
  }

  fixedUpdate(dt) {
    this.time += dt;
    this._stepN = (this._stepN || 0) + 1;
    this._flushSmacks();
    try {
      // FIX-HITCH: a chain reaction used to break 15-25 props (+10 explosions, each fanning out to FX/audio/cars/blood/
      // debris) inside ONE physics step = a 20-45 ms frame. Spread it: at most BREAK_BUDGET units per step (explosive = 3),
      // the rest stays queued for the next steps (a 25-prop chain now ripples out over ~0.1 s instead of one frame).
      // frame share (update() resets it; a host that never calls update() gets it back after 6 steps)
      this._stepsNoUpd = (this._stepsNoUpd | 0) + 1;
      if (this._stepsNoUpd > 6) { this._frameUsed = 0; this._stepsNoUpd = 0; this._frameBrkMs = 0; this._frameBrkN = 0; }
      let budget = Math.min(BREAK_BUDGET, BREAK_BUDGET_FRAME - (this._frameUsed || 0));
      const budget0 = budget;
      if (budget > 0 && this.pendingBreaks.length) {
        const jobs = this.pendingBreaks; this.pendingBreaks = [];
        let k = 0;
        for (; k < jobs.length && budget > 0; k++) {
          const j = jobs[k];
          // FIX-PERF3: and a time budget per rendered frame: once 2 breaks are done this frame and they took more than
          // BREAK_MS_FRAME, the rest waits for the next frame (a car through a fence line / bench row breaks 5-7 props in
          // one step; a late frame on a busy PC was made later still). Chains keep their pace (2 explosives per frame).
          if (this._frameBrkN >= 2 && this._frameBrkMs > BREAK_MS_FRAME) break;
          if (!j.p.broken && j.p.body) { budget -= j.p.type.explosive ? 3 : 1; const t0 = performance.now(); this._break(j); this._frameBrkMs += performance.now() - t0; this._frameBrkN++; }
        }
        if (k < jobs.length) this.pendingBreaks = jobs.slice(k).concat(this.pendingBreaks);
      }
      if (this.pendingBlasts.length) {
        for (let i = this.pendingBlasts.length - 1; i >= 0 && budget > 0; i--) {
          const b = this.pendingBlasts[i];
          if (this.time >= b.at) { this.pendingBlasts.splice(i, 1); if (!b.p.broken) { budget -= 3; this._break({ p: b.p, car: b.car, impulse: 1e9 }); } }
        }
      }
      this._frameUsed = (this._frameUsed || 0) + Math.max(0, budget0 - budget);
    } catch (e) { console.error('[props] fixedUpdate failed', e); }
    // a light prop smacked once must be smackable again (another car, or the same one later): Car.js only calls carHit
    // for !popped props, and a knocked cone left lying in the road otherwise CCD-stalls every car that runs into it
    for (let i = 0; i < this.active.length; i++) { const p = this.active[i]; if (p.popped && this.time - (p.poppedT ?? 0) > 0.5) p.popped = false; }
    const tNet0 = performance.now();
    try { if (this.active.length && (this._stepN & 1) === 0) this._separate(); } catch (e) { console.error('[props] separate failed', e); }
    const tNet1 = performance.now(); this.runStats.msSep = (this.runStats.msSep || 0) + tNet1 - tNet0;
    try { this._unpinCars(); } catch (e) { console.error('[props] unpin failed', e); }
    this.runStats.ms = (this.runStats.ms || 0) + performance.now() - tNet0; this.runStats.steps = (this.runStats.steps || 0) + 1;
    if (this._outBreaks.length) {
      const l = this._outBreaks; this._outBreaks = [];
      if (this._netOn) { try { this.ctx.replicator.sendEvent('prop:brk', { e: this._evKey, l }); this.runStats.sentBreaks += l.length; } catch (e) { console.error('[props] send breaks', e); } }
    }
    if ((cliArgs().propScan || cliArgs().stats) && this._stepN % 1800 === 0) {
      const R = this.runStats;
      console.log(`[props] runtime: broken=${this.props.reduce((a, p) => a + (p.broken ? 1 : 0), 0)} active=${this.active.length} separations=${R.separations} speedClamps=${R.clamps} carStalls=${R.stalls} ghosted=${R.ghosted} crawlRuns=${R.stallRuns || 0} crawlSteps=${R.stallSteps || 0} crawlMax=${R.stallMax || 0} sentBreaks=${R.sentBreaks} remoteBreaks=${R.remoteBreaks} safetyNetMs/step=${((R.ms || 0) / Math.max(1, R.steps || 0)).toFixed(3)} (separate ${((R.msSep || 0) / Math.max(1, R.steps || 0)).toFixed(3)})`);
    }
  }

  update(dt, camera) {
    this._frameUsed = 0; this._stepsNoUpd = 0; // FIX-HITCH2: new frame -> fresh break budget
    this._frameBrkMs = 0; this._frameBrkN = 0; // FIX-PERF3: break time budget per frame
    try {
      // FIX-PERF3: neighbours of props that just woke (see _watchAround): checked every frame for WATCH_S seconds
      const W = this._watch;
      for (let i = W.length - 1; i >= 0; i--) {
        const q = W[i];
        const drop = q.awake || q.broken || !q.body || this.time > q.watchT;
        if (!drop && q.body.isSleeping()) continue;
        q.watching = false; W[i] = W[W.length - 1]; W.pop();
        if (!drop) this._activate(q);
      }
      // round-robin scan for props woken by other props (prop-prop chains). FIX-PERF3: a safety net now (props are picked
      // up by their collision-start event, see _onCollide, or watched as neighbours of a prop that woke), so 48 instead of
      // 96 isSleeping() calls per frame
      const n = this.props.length;
      if (n) {
        const k = Math.min(n, 48);
        for (let i = 0; i < k; i++) {
          this.scan = (this.scan + 1) % n;
          const p = this.props[this.scan];
          if (!p.awake && !p.broken && p.body && !p.body.isSleeping()) this._activate(p);
        }
      }
      for (let i = this.active.length - 1; i >= 0; i--) {
        const p = this.active[i];
        if (p.broken || !p.body) { this.active.splice(i, 1); continue; }
        const body = p.body;
        const t = body.translation(), r = body.rotation();
        if (t.y < -80) { // fell out of the world: remove quietly
          p.queued = true; this._break({ p, car: null, impulse: 0 }); continue;
        }
        _q.set(r.x, r.y, r.z, r.w);
        // body origin = collider center; visual origin = base
        _v.set(0, -p.cy, 0).applyQuaternion(_q);
        _p.set(t.x + _v.x, t.y + _v.y, t.z + _v.z);
        _m.compose(_p, _q, _s);
        const e = this.byType.get(p.kind);
        e.mesh.setMatrixAt(p.index, _m);
        e.dirty = true;
        if (body.isSleeping()) { p.awake = false; p.popped = false; this.active.splice(i, 1); if (this._grid) this._gridPut(p, t.x, t.z); }
      }
      for (const e of this.byType.values()) if (e.dirty) { e.mesh.instanceMatrix.needsUpdate = true; e.dirty = false; }
    } catch (err) { console.error('[props] update failed', err); }
  }

  /** Force-break a prop (explosive ones detonate). Safe to call any time; processed next fixed step. */
  detonate(p, car = null) { if (!p || p.broken || p.queued) return; p.queued = true; this.pendingBreaks.push({ p, car, impulse: 1e9 }); }

  /** Props within radius of a point (for modes/fx). */
  queryRadius(pos, radius, out = []) {
    out.length = 0;
    const r2 = radius * radius;
    for (const p of this.props) {
      if (p.broken) continue;
      const t = p.body ? p.body.translation() : p;
      const dx = t.x - pos.x, dz = t.z - pos.z;
      if (dx * dx + dz * dz <= r2) out.push(p);
    }
    return out;
  }

  get drawCalls() { return this.byType.size; }

  dispose() {
    for (const off of this._offs) { try { off(); } catch {} }
    this._offs = [];
    try { const ps = this.ctx.debris?.postStep; const i = ps ? ps.indexOf(this._post) : -1; if (i >= 0) ps.splice(i, 1); } catch {}
    this._ghosts.length = 0; this._carTrack.clear(); this._outBreaks.length = 0; this._smackQ.length = 0; this._watch.length = 0; this._grid = null;
    const physics = this.ctx.physics;
    for (const p of this.props) if (p.body) { physics.removeBody(p.body); p.body = null; }
    for (const b of this._parked) physics.removeBody(b);
    this._parked.length = 0;
    for (const e of this.byType.values()) { e.mesh.parent?.remove(e.mesh); e.mesh.geometry.dispose(); e.mesh.dispose?.(); }
    this.byType.clear();
    this.material.dispose();
    this.props = []; this.active = []; this.pendingBreaks = []; this.pendingBlasts = [];
    if (this.ctx.debris) this.ctx.debris.autoBlast = true;
  }
}
