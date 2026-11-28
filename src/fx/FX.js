// FX module (owned by FX agent): particles, skidmarks, sparks, smoke, fire, explosions + shockwaves, decals,
// screen-effect driving. One FX instance per loaded scene/event (created by Game in the mode context).
//
// Contract:
//   const fx = new FX({scene, camera, renderer, quality, physics?})   renderer = core Renderer wrapper (renderer.post = post pipeline)
//   fx.attachCar(car) / fx.detachCar(car)   tire smoke, skidmarks, dust, exhaust, backfires, nitro flames, damage smoke/fire,
//                                           scrape sparks — all driven from public Car state
//   fx.setFocusCar(car)                     the car whose state drives screen effects (post.params.boost / damageFlash).
//                                           LEAD: call fx.setFocusCar(localCar). Fallback: the car nearest to the camera.
//   fx.setPhysics(physics)                  optional: enables ground raycasts for decals/floors (auto-picked from car.ctx)
//   fx.update(dt, camera)                   per frame
//   fx.sparks(position, normal, intensity)
//   fx.explosion(position, scale)           fireball + ground shockwave ring + radial dust + screen ripple + flash light + smoke column
//                                           + burning debris arcs + scorch decal; emits 'camera:shake' (no physics impulses)
//   fx.dust(position, intensity, color?)
//   fx.splash(position, intensity)          water
//   fx.glass(position, velocity)            glass shards
//   fx.blood(position, normal, amount)      cartoony splat (respects settings.gore; when off: dust + cartoon stars)
//   fx.confetti(position)                   stunt success
//   fx.debrisBurst(position, color, count)  small sprite debris (paper, leaves, wood chips)
//   fx.fire(position, duration, scale)      a ground fire burning for `duration` s
//   fx.dispose()
// FX also listens to bus events itself: 'car:impact', 'car:explode', 'explosion', 'prop:broken', 'driver:ejected',
// 'ragdoll:impact', 'car:land', 'car:damage', 'car:part', 'car:wrecked', 'race:finish'.
// Emits: 'camera:shake' (explosions), 'car:backfire' {car} (cosmetic exhaust pop, for AUDIO).
import * as THREE from 'three';
import { bus, Subscriptions } from '../core/events.js';
import { settings } from '../core/settings.js';
import { args } from '../core/env.js';
import { G, groups } from '../physics/physics.js';
import { createAtlasTexture, createSkidTexture, F } from './textures.js';
import { ParticlePool, defineRamp } from './particles.js';
import { Skidmarks } from './skidmarks.js';

// ------------------------------------------------------------------ ramps: [t, srgb, intensity, alpha, size]
const R = {
  TIRE: defineRamp([[0, '#ffffff', 1, 0, 0.35], [0.1, '#ffffff', 1, 0.36, 0.8], [0.45, '#f2f2f2', 1, 0.22, 1.6], [1, '#eaeaea', 1, 0, 2.6]]),
  DUST: defineRamp([[0, '#ffffff', 1, 0, 0.4], [0.12, '#ffffff', 1, 0.5, 0.85], [0.5, '#ffffff', 1, 0.3, 1.6], [1, '#ffffff', 1, 0, 2.5]]),
  EXHAUST: defineRamp([[0, '#ffffff', 1, 0, 0.35], [0.15, '#ffffff', 1, 0.3, 0.7], [1, '#ffffff', 1, 0, 2.0]]),
  DMG_SMOKE: defineRamp([[0, '#ffffff', 1, 0, 0.3], [0.12, '#ffffff', 1, 0.75, 0.7], [0.6, '#ffffff', 1, 0.45, 1.5], [1, '#ffffff', 1, 0, 2.3]]),
  FIRE: defineRamp([[0, '#ffe8a0', 3.2, 1, 0.45], [0.2, '#ffb030', 2.6, 1, 1.0], [0.55, '#ff5a10', 1.6, 0.8, 1.1], [1, '#801000', 0.5, 0, 0.7]]),
  FIREBALL: defineRamp([[0, '#fff0c0', 2.8, 1, 0.35], [0.15, '#ffb838', 2.3, 1, 0.85], [0.45, '#ff5a10', 1.5, 0.9, 1.15], [1, '#3a1008', 0.3, 0, 1.3]]),
  EXPLO_SMOKE: defineRamp([[0, '#3a2c22', 1, 0, 0.45], [0.1, '#40342a', 1, 0.9, 0.85], [0.55, '#5e5850', 1, 0.5, 1.6], [1, '#8a8682', 1, 0, 2.4]]),
  BLACK_SMOKE: defineRamp([[0, '#2a2420', 1, 0, 0.35], [0.12, '#2c2824', 1, 0.85, 0.85], [0.55, '#4a4642', 1, 0.42, 1.9], [1, '#6a6662', 1, 0, 3.0]]),
  SPARK: defineRamp([[0, '#ffffff', 10, 1, 1], [0.25, '#ffe890', 7, 1, 1], [0.7, '#ffa030', 4, 0.9, 0.8], [1, '#ff4010', 2, 0, 0.5]]),
  FLASH: defineRamp([[0, '#ffffff', 5, 1, 0.55], [0.25, '#fff2c8', 3, 0.7, 1], [1, '#ffa040', 1, 0, 1.25]]),
  GLOWR: defineRamp([[0, '#fff0c0', 1.6, 0.7, 0.6], [0.3, '#ffc070', 1.0, 0.4, 1], [1, '#ff8030', 0.4, 0, 1.2]]),
  RING: defineRamp([[0, '#fff8e0', 4, 1, 0.08], [0.25, '#fff0c8', 3, 0.7, 0.55], [0.7, '#ffe0b0', 1.5, 0.25, 0.9], [1, '#ffd090', 1, 0, 1.0]]),
  DUST_RING: defineRamp([[0, '#ffffff', 1, 0.75, 0.1], [0.35, '#ffffff', 1, 0.45, 0.65], [1, '#ffffff', 1, 0, 1.0]]),
  AIR_RING: defineRamp([[0, '#ffffff', 1.0, 0.3, 0.1], [0.5, '#fff4e0', 0.7, 0.1, 0.75], [1, '#ffffff', 0.5, 0, 1.0]]),
  DUST_BURST: defineRamp([[0, '#ffffff', 1, 0.0, 0.45], [0.08, '#ffffff', 1, 0.6, 0.75], [0.5, '#ffffff', 1, 0.32, 1.5], [1, '#ffffff', 1, 0, 2.2]]),
  SOLID: defineRamp([[0, '#ffffff', 1, 1, 1], [0.85, '#ffffff', 1, 1, 1], [1, '#ffffff', 1, 0, 0.8]]),
  GLASS: defineRamp([[0, '#ffffff', 1.1, 1, 1], [0.8, '#d8f4ff', 1.0, 0.85, 1], [1, '#d8f4ff', 0.9, 0, 0.8]]),
  GLINT: defineRamp([[0, '#ffffff', 8, 0, 0.3], [0.3, '#ffffff', 8, 1, 1], [1, '#d0f0ff', 4, 0, 0.2]]),
  EMBER: defineRamp([[0, '#ffffff', 9, 1, 1], [0.4, '#ffb040', 6, 1, 0.85], [1, '#ff3000', 2, 0, 0.3]]),
  NITRO_OUTER: defineRamp([[0, '#d8ecff', 3, 0.8, 0.5], [0.3, '#ffb040', 3.5, 0.95, 1], [0.7, '#ff5010', 2, 0.6, 1.2], [1, '#ff2000', 0.8, 0, 1.3]]),
  NITRO_GLOW: defineRamp([[0, '#9fd0ff', 2.2, 0.8, 1], [1, '#5080ff', 1.2, 0, 1.1]]),
  BACKFIRE: defineRamp([[0, '#ffffff', 9, 1, 0.5], [0.3, '#ffb040', 7, 1, 1], [1, '#ff3000', 1, 0, 1.2]]),
  WATER: defineRamp([[0, '#ffffff', 1.0, 0.95, 0.7], [0.6, '#ffffff', 0.95, 0.8, 1], [1, '#ffffff', 0.9, 0, 1.1]]),
  MIST: defineRamp([[0, '#ffffff', 0.95, 0, 0.4], [0.2, '#ffffff', 0.95, 0.3, 0.9], [1, '#ffffff', 0.9, 0, 2.2]]),
  BLOOD: defineRamp([[0, '#ffffff', 1, 1, 0.6], [0.1, '#ffffff', 1, 1, 1], [0.85, '#ffffff', 1, 1, 1], [1, '#ffffff', 1, 0, 0.9]]),
  STAR: defineRamp([[0, '#ffffff', 1.6, 1, 0.2], [0.15, '#ffffff', 1.6, 1, 1.15], [0.75, '#ffffff', 1.4, 1, 1], [1, '#ffffff', 1.2, 0, 0.5]]),
  DECAL: defineRamp([[0, '#ffffff', 1, 0, 0.7], [0.01, '#ffffff', 1, 1, 1], [0.8, '#ffffff', 1, 1, 1], [1, '#ffffff', 1, 0, 1]]),
  COMIC: defineRamp([[0, '#ffffff', 0.8, 1, 0.35], [0.18, '#ffffff', 0.8, 1, 1.05], [0.7, '#ffffff', 0.75, 1, 1.0], [1, '#ffffff', 0.7, 0, 1.15]]),
  BAKED: defineRamp([[0, '#ffffff', 0.85, 1, 1], [0.85, '#ffffff', 0.85, 1, 1], [1, '#ffffff', 0.85, 0, 0.8]]),
  CONFETTI: defineRamp([[0, '#ffffff', 1.25, 1, 1], [0.85, '#ffffff', 1.25, 1, 1], [1, '#ffffff', 1.25, 0, 1]]),
};

// ------------------------------------------------------------------ presets
const P = {
  TIRE_SMOKE: { pool: 'a', frame: F.SMOKE0, frames: 4, life: [1.6, 2.6], size: [1.2, 1.8], ramp: R.TIRE, grav: -0.03, drag: 1.8, spin: 0.9, shade: 0.75 },
  DUST: { pool: 'a', frame: F.SMOKE0, frames: 4, life: [1.1, 2.0], size: [1.0, 1.6], ramp: R.DUST, grav: 0.02, drag: 2.2, spin: 0.7, shade: 0.6 },
  EXHAUST: { pool: 'a', frame: F.SMOKE0, frames: 4, life: [0.6, 1.0], size: [0.22, 0.34], ramp: R.EXHAUST, grav: -0.15, drag: 2.5, spin: 1.2, shade: 0.5 },
  DMG_SMOKE: { pool: 'a', frame: F.SMOKE0, frames: 4, life: [1.4, 2.4], size: [0.6, 1.0], ramp: R.DMG_SMOKE, grav: -0.35, drag: 1.2, spin: 1.0, shade: 0.8 },
  BLACK_SMOKE: { pool: 'a', frame: F.SMOKE0, frames: 4, life: [2.4, 3.8], size: [1.2, 1.8], ramp: R.BLACK_SMOKE, grav: -0.45, drag: 1.1, spin: 0.6, shade: 0.85 },
  SPARK: { pool: 'b', frame: F.SPARK, mode: 1, life: [0.25, 0.6], size: [0.05, 0.085], ramp: R.SPARK, grav: 1, drag: 0.7, stretch: 0.035, bounce: 0.42, rot: false },
  FIRE: { pool: 'a', frame: F.FIRE0, frames: 4, life: [0.35, 0.7], size: [0.6, 1.0], ramp: R.FIRE, grav: -0.4, drag: 2.5, spin: 2.2, shade: -1, addMix: 0.5 },
  FIREBALL: { pool: 'a', frame: F.FIRE0, frames: 4, life: [0.6, 1.1], size: [2.4, 3.6], ramp: R.FIREBALL, grav: -0.3, drag: 3.0, spin: 1.6, addMix: 0.35, shade: -1 },
  EXPLO_SMOKE: { pool: 'a', frame: F.SMOKE0, frames: 4, life: [2.6, 4.4], size: [2.4, 3.6], ramp: R.EXPLO_SMOKE, grav: -0.12, drag: 2.0, spin: 0.5, shade: 0.9 },
  FLASH: { pool: 'b', frame: F.FLASH, life: [0.12, 0.17], size: [7, 8.5], ramp: R.FLASH, rot: false },
  GLOW: { pool: 'b', frame: F.GLOW, life: [0.25, 0.35], size: [5, 6], ramp: R.GLOWR, rot: false },
  RING: { pool: 'b', frame: F.RING, mode: 2, life: [0.55, 0.6], size: [1, 1], ramp: R.RING },
  DUST_RING: { pool: 'a', frame: F.RING, mode: 2, life: [0.6, 0.7], size: [1, 1], ramp: R.DUST_RING },
  AIR_RING: { pool: 'b', frame: F.RING, life: [0.32, 0.36], size: [1, 1], ramp: R.AIR_RING },
  DUST_BURST: { pool: 'a', frame: F.SMOKE0, frames: 5, life: [1.4, 2.4], size: [1.5, 2.3], ramp: R.DUST_BURST, grav: 0.04, drag: 2.6, spin: 0.6, shade: 0.6 },
  CHUNK: { pool: 'a', frame: F.CHUNK0, frames: 2, life: [1.4, 2.4], size: [0.16, 0.36], ramp: R.SOLID, grav: 1, drag: 0.2, spin: 14, bounce: 0.3 },
  EMBER: { pool: 'b', frame: F.EMBER, life: [0.8, 1.7], size: [0.08, 0.15], ramp: R.EMBER, grav: -0.12, drag: 1.0 },
  SPLINTER: { pool: 'a', frame: F.SPLINTER0, frames: 2, life: [1.5, 2.5], size: [0.28, 0.55], ramp: R.SOLID, grav: 1, drag: 0.35, spin: 15, bounce: 0.25 },
  LEAF: { pool: 'a', frame: F.LEAF, life: [2.0, 3.5], size: [0.18, 0.3], ramp: R.SOLID, grav: 0.4, drag: 1.4, spin: 5, flutter: true },
  PAPER: { pool: 'a', frame: F.PAPER, life: [2.6, 4.2], size: [0.28, 0.42], ramp: R.SOLID, grav: 0.35, drag: 1.5, spin: 3.5, flutter: true },
  GLASS: { pool: 'a', frame: F.GLASS, life: [0.9, 1.6], size: [0.07, 0.17], ramp: R.GLASS, grav: 1, drag: 0.3, spin: 16, bounce: 0.35, addMix: 0.35 },
  GLINT: { pool: 'b', frame: F.FLASH, life: [0.18, 0.35], size: [0.3, 0.6], ramp: R.GLINT, grav: 0.6, drag: 0.5, rot: false },
  DROP: { pool: 'a', frame: F.DROP, mode: 1, life: [0.6, 1.2], size: [0.08, 0.15], ramp: R.WATER, grav: 1, drag: 0.3, stretch: 0.055, addMix: 0.25, rot: false },
  MIST: { pool: 'a', frame: F.DUST, life: [0.8, 1.6], size: [0.6, 1.2], ramp: R.MIST, grav: 0.06, drag: 2.2, spin: 0.5, addMix: 0.15 },
  BLOOD: { pool: 'a', frame: F.BLOOD0, frames: 3, life: [0.6, 1.1], size: [0.14, 0.3], ramp: R.BLOOD, grav: 1, drag: 0.5, spin: 6 },
  SPLAT: { pool: 'a', frame: F.SPLAT, life: [0.7, 1.2], size: [0.16, 0.32], ramp: R.BLOOD, grav: 1, drag: 0.5, spin: 6 },
  CONFETTI: { pool: 'a', frame: F.CONFETTI, life: [3.0, 5.0], size: [0.22, 0.32], ramp: R.CONFETTI, grav: 0.3, drag: 1.6, spin: 11, flutter: true },
  STAR: { pool: 'a', frame: F.STAR, life: [0.8, 1.2], size: [0.4, 0.6], ramp: R.STAR, grav: -0.05, drag: 2.6, spin: 5 },
  COMIC: { pool: 'a', frame: F.COMIC, life: [0.22, 0.28], size: [1.7, 2.1], ramp: R.COMIC, spin: 1.5 },
  METAL_BIT: { pool: 'a', frame: F.NUT, frames: 4, life: [1.3, 2.1], size: [0.15, 0.26], ramp: R.BAKED, grav: 1, drag: 0.25, spin: 14, bounce: 0.42 },
  TIRE_BIT: { pool: 'a', frame: F.TIRE, life: [1.4, 2.2], size: [0.2, 0.34], ramp: R.BAKED, grav: 1, drag: 0.3, spin: 10, bounce: 0.5 },
  TOOTH: { pool: 'a', frame: F.TOOTH, life: [1.6, 2.4], size: [0.13, 0.17], ramp: R.BAKED, grav: 1, drag: 0.2, spin: 16, bounce: 0.55 },
  OIL_DECAL: { pool: 'd', frame: F.OILDECAL, mode: 2, life: [40, 45], size: [2.2, 3.0], ramp: R.DECAL },
  PAINT: { pool: 'a', frame: F.CHUNK0, frames: 2, life: [1.0, 1.8], size: [0.06, 0.13], ramp: R.SOLID, grav: 1, drag: 0.4, spin: 18, bounce: 0.3 },
  PLASTIC: { pool: 'a', frame: F.PLASTIC, life: [1.4, 2.4], size: [0.14, 0.3], ramp: R.SOLID, grav: 1, drag: 0.3, spin: 14, bounce: 0.35 },
  NITRO_OUTER: { pool: 'b', frame: F.FLAME, mode: 1, life: [0.08, 0.14], size: [0.36, 0.5], ramp: R.NITRO_OUTER, rot: false },
  NITRO_GLOW: { pool: 'b', frame: F.GLOW, life: [0.035, 0.05], size: [0.9, 1.2], ramp: R.NITRO_GLOW, rot: false },
  BACKFIRE: { pool: 'b', frame: F.FIRE0, frames: 4, life: [0.1, 0.18], size: [0.35, 0.6], ramp: R.BACKFIRE, drag: 4, spin: 3, shade: -1 },
  SCORCH: { pool: 'd', frame: F.SCORCH, mode: 2, life: [28, 32], size: [5, 6], ramp: R.DECAL },
  BLOOD_DECAL: { pool: 'd', frame: F.BLOODDECAL, mode: 2, life: [28, 32], size: [1.3, 2.1], ramp: R.DECAL },
  BLOOD_POOL: { pool: 'd', frame: F.BLOODDECAL, mode: 2, life: [60, 75], size: [2.2, 3.0], ramp: R.DECAL }, // BLOOD MODE corpses
};

const QUALITY = {
  high: { k: 1, alpha: 5200, add: 3600, decals: 160, skids: 3200, lights: 3 },
  medium: { k: 0.65, alpha: 2800, add: 2000, decals: 96, skids: 1800, lights: 2 },
  low: { k: 0.38, alpha: 1400, add: 1000, decals: 48, skids: 900, lights: 1 },
};

const SURF = { // linear-ish sRGB hex tints per surface
  dirt: '#b48a5c', sand: '#e8d29e', gravel: '#b0a898', grass: '#8c7a52', asphalt: '#ffffff', metal: '#ffffff', water: '#ffffff',
};
const SURF_LIN = {}; // cached linear colors (Color.set(string) parses + allocates: keep it out of per-frame code)
for (const k in SURF) SURF_LIN[k] = new THREE.Color(SURF[k]);
const CONFETTI_COLORS = ['#ff2a6d', '#ffd400', '#22d3ee', '#7cfc00', '#ff7f11', '#b14aed', '#ffffff', '#1e90ff'];
const GROUND_FILTER = groups(G.WHEELRAY, G.STATIC);

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _up = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _impP = new THREE.Vector3(), _impN = new THREE.Vector3();
const _c = new THREE.Color();
const _down = { x: 0, y: -1, z: 0 };
const _orig = { x: 0, y: 0, z: 0 };
const rnd = (a, b) => a + Math.random() * (b - a);
const sym = (a) => (Math.random() * 2 - 1) * a;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

function toLinear(color, out = _c) {
  try { out.set(color ?? 0xffffff); } catch { out.setRGB(1, 1, 1); }
  return out;
}

export class FX {
  constructor({ scene, camera, renderer, quality = 'high', physics = null } = {}) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.quality = QUALITY[quality] ? quality : 'high';
    this.Q = QUALITY[this.quality];
    this.physics = physics;
    this.time = 0;
    this.cars = new Map();
    this.focusCar = null;
    this._autoFocus = true;
    this._boost = 0; this._dmgFlash = 0;
    this._recentExplosions = [];
    this._lastComic = -10;
    this._slowmo = 0; this._lastNow = 0; this._drivingSlowmo = false;
    this.autoSlowmo = true; // FX drives post.params.slowmo from loop time-scale; set false if another module owns it
    this.disposed = false;

    this.atlas = createAtlasTexture();
    this.skidTex = createSkidTexture();
    this.alpha = new ParticlePool({ max: this.Q.alpha, texture: this.atlas, additive: false, renderOrder: 20, sort: true });
    this.add = new ParticlePool({ max: this.Q.add, texture: this.atlas, additive: true, renderOrder: 21 });
    this.decals = new ParticlePool({ max: this.Q.decals, texture: this.atlas, additive: false, renderOrder: 3, decal: true });
    this.skids = new Skidmarks({ max: this.Q.skids, texture: this.skidTex });
    this.pools = { a: this.alpha, b: this.add, d: this.decals };
    if (scene) {
      scene.add(this.skids.mesh); scene.add(this.decals.mesh); scene.add(this.alpha.mesh); scene.add(this.add.mesh);
    }

    // flash lights: fixed pool, always in the scene (intensity 0) so the light count never changes (no shader recompiles)
    this.lights = [];
    for (let i = 0; i < this.Q.lights; i++) {
      const l = new THREE.PointLight(0xffa040, 0, 40, 1.2);
      l.castShadow = false;
      l.position.set(0, -1000, 0);
      scene?.add(l);
      this.lights.push({ light: l, t: 1, dur: 1, peak: 0 });
    }

    // timed emitters (smoke columns, ground fires, hydrant fountains) and burning debris trails — preallocated
    this.emitters = [];
    for (let i = 0; i < 40; i++) this.emitters.push({ active: false, type: 0, x: 0, y: 0, z: 0, t: 0, dur: 0, acc: 0, scale: 1, floor: 0 });
    this.trails = [];
    for (let i = 0; i < 64; i++) this.trails.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 0, floor: 0, acc: 0, kind: 0, scale: 1 });

    this._createFlameResources();
    this._lightProbeT = 0;
    this._stats = !!(args().fxstats); this._statT = 0; this._statMs = 0; this._statN = 0;
    this.subs = new Subscriptions();
    this._subscribe();
  }

  // ================================================================== public API
  setPhysics(physics) { this.physics = physics; }

  setFocusCar(car) { this.focusCar = car || null; this._autoFocus = !car; }

  attachCar(car) {
    if (!car || this.cars.has(car)) return;
    if (!this.physics && car.ctx?.physics) this.physics = car.ctx.physics;
    const st = {
      car,
      tracks: [0, 1, 2, 3].map(() => this.skids.createTrack(0.27)),
      smokeAcc: new Float32Array(4), dustAcc: new Float32Array(4),
      exhaustAcc: 0, dmgAcc: 0, fireAcc: 0, nitroAcc: 0, scrapeAcc: 0,
      prevThrottle: 0, backfireCd: 0, backfirePops: 0, backfireT: 0,
      impactLocal: new THREE.Vector3(0, 0, 0), impactNormal: new THREE.Vector3(0, 1, 0), impactT: -10,
      lastImpactFx: -10, wreckBurst: false, lastHealth: car.health ?? 1, nitroLevel: 0, flames: null,
      bloody: new Float32Array(4), btracks: null, // BLOOD MODE: metres of bloody tread left per wheel
    };
    this.cars.set(car, st);
  }

  detachCar(car) {
    const st = this.cars.get(car);
    if (st?.flames) for (const fl of st.flames) { fl.inner.parent?.remove(fl.inner); fl.outer.parent?.remove(fl.outer); }
    this.cars.delete(car);
    if (this.focusCar === car) { this.focusCar = null; this._autoFocus = true; }
  }

  update(dt, camera) {
    if (this.disposed) return;
    const t0 = this._stats ? performance.now() : 0;
    try { this._updateSlowmo(dt); } catch { /* cosmetic */ }
    if (camera) this.camera = camera;
    dt = Math.min(dt, 0.1);
    if (!(dt > 0)) dt = 0;
    this.time += dt;
    try {
      this._updateLightLevel(dt);
      if (this.flameMatInner) { this.flameMatInner.uniforms.uTime.value = this.time; this.flameMatOuter.uniforms.uTime.value = this.time + 3.7; }
      for (const st of this.cars.values()) this._updateCar(st, dt);
      this._updateEmitters(dt);
      this._updateTrails(dt);
      this._updateLights(dt);
      this._updateFocus(dt);
    } catch (e) { if (!this._errLogged) { this._errLogged = true; console.error('[fx] update failed', e && e.stack || e); } }
    try {
      const fog = this.scene?.fog;
      this.alpha.setFog(fog); this.add.setFog(fog); this.decals.setFog(fog);
      this.alpha.update(dt, this.camera); this.add.update(dt); this.decals.update(dt);
      this.skids.update(dt, fog);
      if (this.bloodSkids) this.bloodSkids.update(dt, fog);
    } catch (e) { if (!this._errLogged2) { this._errLogged2 = true; console.error('[fx] particle update failed', e && e.stack || e); } }
    if (this._stats) {
      this._statMs += performance.now() - t0; this._statN++; this._statT += dt;
      if (this._statT > 2) {
        console.log(`[fx] update ${(this._statMs / this._statN).toFixed(3)}ms  alpha=${this.alpha.count} add=${this.add.count} decals=${this.decals.count} cars=${this.cars.size}`);
        this._statT = 0; this._statMs = 0; this._statN = 0;
      }
    }
  }

  sparks(position, normal = null, intensity = 1) {
    if (!position) return;
    const n = Math.round((8 + intensity * 30) * this.Q.k) + 2;
    const nx = normal?.x ?? 0, ny = normal?.y ?? 1, nz = normal?.z ?? 0;
    const floor = this._groundY(position.x, position.y, position.z, 2.5);
    for (let i = 0; i < n; i++) {
      const sp = rnd(4, 14) * (0.6 + intensity * 0.5);
      this._emit(P.SPARK, position.x, position.y, position.z,
        (nx + sym(0.9)) * sp, (ny * 0.6 + rnd(0.1, 0.9)) * sp, (nz + sym(0.9)) * sp, rnd(0.8, 1.3), 1, floor + 0.02);
    }
    if (intensity > 0.5) this._emit(P.GLINT, position.x, position.y, position.z, 0, 0, 0, 2 + intensity * 2);
  }

  explosion(position, scale = 1) {
    if (!position) return;
    scale = clamp(scale || 1, 0.3, 3);
    // merge duplicate events for the same blast (e.g. 'car:explode' + 'explosion')
    for (const e of this._recentExplosions) {
      if (this.time - e.t < 0.2 && Math.abs(e.x - position.x) + Math.abs(e.z - position.z) < 3) return;
    }
    this._recentExplosions.push({ t: this.time, x: position.x, z: position.z });
    if (this._recentExplosions.length > 8) this._recentExplosions.shift();

    const k = this.Q.k, s = scale;
    const x = position.x, y = position.y, z = position.z;
    const gy = this._groundY(x, y, z, 4);
    const by = Math.max(y, gy + 0.6 * s);

    // 1) flash + glow
    this._emit(P.FLASH, x, by + 0.5 * s, z, 0, 0, 0, s);
    this._emit(P.GLOW, x, by + 0.3 * s, z, 0, 0, 0, s * 1.2);
    // 2) fireball: core blobs bursting outward + rising
    const nf = Math.round(22 * k * (0.6 + 0.4 * s)) + 6;
    for (let i = 0; i < nf; i++) {
      _v.set(sym(1), rnd(-0.1, 1), sym(1)).normalize();
      const sp = rnd(4, 12) * s;
      const d = rnd(0.2, 1.0) * s;
      const hot = Math.random();
      this._emit(P.FIREBALL, x + _v.x * d, by + _v.y * d * 0.7, z + _v.z * d,
        _v.x * sp, _v.y * sp * 0.8 + rnd(1, 4) * s, _v.z * sp, s * rnd(0.75, 1.2), rnd(0.85, 1.2), gy + 0.3, rnd(0, 0.1),
        1, 0.75 + 0.25 * hot, 0.6 + 0.4 * hot);
    }
    // secondary rolling fire puffs rising (mushroom feel)
    for (let i = 0; i < Math.round(12 * k) + 3; i++) {
      this._emit(P.FIRE, x + sym(1.2 * s), by + rnd(0.5, 2) * s, z + sym(1.2 * s), sym(2) * s, rnd(5, 9) * s, sym(2) * s, s * 1.8, rnd(1.2, 1.7), gy, rnd(0.05, 0.25));
    }
    // 2b) secondary "popcorn" fire bursts around the blast (fuel pockets going off)
    const pops = 2 + (s > 1.2 ? 1 : 0);
    for (let j = 0; j < pops; j++) {
      const a = Math.random() * Math.PI * 2, r = rnd(1.5, 3) * s, dly = rnd(0.2, 0.55);
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r, py = by + rnd(0.3, 1.6) * s;
      for (let i = 0; i < Math.round(5 * Math.max(0.6, k)); i++) {
        _v.set(sym(1), rnd(0, 1), sym(1)).normalize();
        this._emit(P.FIREBALL, px, py, pz, _v.x * 4 * s, _v.y * 4 * s + 2, _v.z * 4 * s, s * rnd(0.4, 0.6), 0.8, gy + 0.3, dly + rnd(0, 0.05));
      }
      this._emit(P.EXPLO_SMOKE, px, py + 0.5, pz, sym(1), 3, sym(1), s * 0.7, 1, gy + 0.5, dly + 0.15);
      for (let i = 0; i < 6; i++) this._emit(P.SPARK, px, py, pz, sym(12), rnd(3, 12), sym(12), 1.2, 1, gy + 0.02, dly);
    }
    // 3) dark smoke billowing after the fire
    const ns = Math.round(22 * k) + 5;
    for (let i = 0; i < ns; i++) {
      _v.set(sym(1), rnd(0, 1), sym(1)).normalize();
      const sp = rnd(2, 6) * s;
      this._emit(P.EXPLO_SMOKE, x + _v.x * s, by + _v.y * s, z + _v.z * s,
        _v.x * sp, rnd(2, 7) * s, _v.z * sp, s * rnd(0.8, 1.2), rnd(0.9, 1.3), gy + 0.5, rnd(0.05, 0.3));
    }
    // 4) ground shockwave ring + air shock ring
    this._emit(P.RING, x, gy + 0.12, z, 0, 0, 0, 26 * s, 1, -1e9, 0);
    this._emit(P.RING, x, gy + 0.14, z, 0, 0, 0, 15 * s, 1.3, -1e9, 0.05);
    this._emit(P.AIR_RING, x, by + 0.6 * s, z, 0, 0, 0, 16 * s);
    // 5) radial dust burst along the ground
    const nd = Math.round(30 * k * (0.6 + 0.4 * s)) + 6;
    const dr = 0.62, dg = 0.5, db = 0.36; // warm tan dust
    for (let i = 0; i < nd; i++) {
      const a = (i / nd) * Math.PI * 2 + sym(0.15);
      const sp = rnd(12, 24) * s;
      this._emit(P.DUST_BURST, x + Math.cos(a) * 0.8 * s, gy + rnd(0.2, 0.7), z + Math.sin(a) * 0.8 * s,
        Math.cos(a) * sp, rnd(0.5, 2.5), Math.sin(a) * sp, s * rnd(0.8, 1.3), rnd(0.9, 1.3), gy + 0.3, 0.02, dr, dg, db);
    }
    // 6) sparks + embers + chunks
    const nsp = Math.round(50 * k * s) + 8;
    for (let i = 0; i < nsp; i++) {
      _v.set(sym(1), rnd(0.15, 1.2), sym(1)).normalize();
      const sp = rnd(10, 30) * Math.sqrt(s);
      this._emit(P.SPARK, x, by, z, _v.x * sp, _v.y * sp, _v.z * sp, rnd(1, 1.8), rnd(1, 2), gy + 0.02);
    }
    for (let i = 0; i < Math.round(14 * k) + 3; i++) {
      this._emit(P.EMBER, x + sym(1.5 * s), by + rnd(0, 2) * s, z + sym(1.5 * s), sym(5) * s, rnd(3, 10) * s, sym(5) * s, 1, rnd(1.2, 2.2), gy, rnd(0.1, 0.5));
    }
    for (let i = 0; i < Math.round(18 * k) + 4; i++) {
      _v.set(sym(1), rnd(0.4, 1.4), sym(1)).normalize();
      const sp = rnd(8, 18) * Math.sqrt(s);
      this._emit(P.CHUNK, x, by, z, _v.x * sp, _v.y * sp, _v.z * sp, rnd(0.8, 1.6), 1.3, gy + 0.05, 0, 0.25, 0.22, 0.2);
    }
    // 7) burning debris arcs (fire + smoke trails)
    const nt = Math.round(6 * Math.max(0.5, k) * (0.6 + 0.4 * s)) + 2;
    for (let i = 0; i < nt; i++) {
      const a = (i / nt) * Math.PI * 2 + sym(0.5);
      const up = rnd(7, 13) * Math.sqrt(s), out = rnd(5, 11) * Math.sqrt(s);
      this._trail(0, x, by + 0.5, z, Math.cos(a) * out, up, Math.sin(a) * out, gy, rnd(1.0, 1.8), s);
    }
    // 8) lingering smoke column + small ground fire
    this._emitter(1, x, gy, z, 5.5 * (0.7 + 0.3 * s), s, gy);
    this._emitter(2, x, gy, z, 3.5 * (0.7 + 0.3 * s), s * 0.8, gy);
    // 9) scorch decal
    this._emit(P.SCORCH, x, gy + 0.03, z, 0, 0, 0, s * rnd(0.9, 1.15));
    // 10) flash light
    this._flashLight(x, by + 3, z, 16 * s, 0.55, 0xffa548, 18 + 10 * s);
    // 11) camera shake + screen ripple
    const cam = this.camera;
    if (cam) {
      const dist = cam.position.distanceTo(_v.set(x, by, z));
      const shake = clamp(s * (1.25 - dist / 70), 0, 1);
      if (shake > 0.02) bus.emit('camera:shake', { intensity: shake, duration: 0.45 + 0.35 * s });
      _v.set(x, by + 0.5, z).project(cam);
      if (_v.z < 1 && Math.abs(_v.x) < 1.4 && Math.abs(_v.y) < 1.4) {
        const st = clamp(s * (1.25 - dist / 110), 0.15, 1.3);
        try { this.renderer?.post?.pulseShock?.(_v.x, _v.y, st); } catch (e) { /* post optional */ }
      }
    }
  }

  dust(position, intensity = 1, color = null) {
    if (!position) return;
    const c = toLinear(color ?? SURF.dirt, _c);
    const r = 0.6 + 0.4 * c.r, g = 0.6 + 0.4 * c.g, b = 0.6 + 0.4 * c.b;
    const n = Math.round((4 + intensity * 14) * this.Q.k) + 1;
    const floor = this._groundY(position.x, position.y, position.z, 2);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = rnd(1.5, 5) * (0.5 + intensity * 0.6);
      this._emit(P.DUST, position.x + sym(0.4), position.y + rnd(0, 0.3), position.z + sym(0.4),
        Math.cos(a) * sp, rnd(0.4, 2), Math.sin(a) * sp, 0.6 + intensity * 0.5, 1, floor + 0.2, 0, r, g, b);
    }
  }

  splash(position, intensity = 1) {
    if (!position) return;
    const k = this.Q.k;
    const n = Math.round((14 + intensity * 40) * k) + 3;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, out = rnd(1, 5) * (0.6 + intensity * 0.5);
      this._emit(P.DROP, position.x + sym(0.5), position.y, position.z + sym(0.5),
        Math.cos(a) * out, rnd(4, 10) * (0.6 + intensity * 0.5), Math.sin(a) * out, rnd(0.8, 1.6), 1, position.y - 0.2, 0, 0.5, 0.75, 1.0);
    }
    for (let i = 0; i < Math.round((5 + intensity * 8) * k) + 1; i++) {
      this._emit(P.MIST, position.x + sym(1), position.y + rnd(0, 0.8), position.z + sym(1), sym(2), rnd(1, 3), sym(2), 1 + intensity, 1, position.y, 0, 0.7, 0.85, 1.0);
    }
    this._emit(P.DUST_RING, position.x, position.y + 0.05, position.z, 0, 0, 0, 3 + intensity * 4, 1.4, -1e9, 0, 0.75, 0.9, 1.0);
  }

  glass(position, velocity = null) {
    if (!position) return;
    const n = Math.round(34 * this.Q.k) + 6;
    const vx = velocity?.x ?? 0, vy = velocity?.y ?? 0, vz = velocity?.z ?? 0;
    const floor = this._groundY(position.x, position.y, position.z, 3);
    for (let i = 0; i < n; i++) {
      this._emit(P.GLASS, position.x + sym(0.4), position.y + sym(0.2), position.z + sym(0.4),
        vx * rnd(0.3, 0.8) + sym(5), vy * 0.5 + rnd(1, 6), vz * rnd(0.3, 0.8) + sym(5), rnd(0.7, 1.4), 1, floor + 0.02, 0, 0.8, 0.95, 1.0);
    }
    for (let i = 0; i < Math.round(8 * this.Q.k) + 2; i++) {
      this._emit(P.GLINT, position.x + sym(0.6), position.y + sym(0.3), position.z + sym(0.6), vx * 0.4 + sym(3), rnd(1, 4), vz * 0.4 + sym(3), rnd(1, 2), 1, floor, rnd(0, 0.3));
    }
  }

  blood(position, normal = null, amount = 1) {
    if (!position) return;
    amount = clamp(amount, 0.1, 2);
    const nx = normal?.x ?? 0, ny = normal?.y ?? 1, nz = normal?.z ?? 0;
    const floor = this._groundY(position.x, position.y, position.z, 3);
    if (settings.gore === false) {
      this.dust(position, 0.6 * amount, '#d8c8a8');
      this._stars(position, Math.round(4 + amount * 3));
      return;
    }
    const n = Math.round((8 + amount * 18) * this.Q.k) + 3;
    for (let i = 0; i < n; i++) {
      const sp = rnd(2, 7) * (0.6 + amount * 0.4);
      this._emit(P.BLOOD, position.x, position.y, position.z,
        (nx + sym(1)) * sp, (Math.abs(ny) * 0.5 + rnd(0.3, 1.2)) * sp, (nz + sym(1)) * sp, rnd(0.7, 1.4) * (0.7 + amount * 0.3), 1, floor + 0.03, 0, 0.85, 0.02, 0.03);
    }
    if (position.y - floor < 2.0) {
      this._emit(P.BLOOD_DECAL, position.x + sym(0.3), floor + 0.025, position.z + sym(0.3), 0, 0, 0, 0.6 + amount * 0.5, 1, -1e9, 0.15, 0.55, 0.01, 0.015);
    }
  }

  confetti(position) {
    if (!position) return;
    const n = Math.round(110 * Math.max(0.5, this.Q.k)) + 10;
    for (let i = 0; i < n; i++) {
      toLinear(CONFETTI_COLORS[i % CONFETTI_COLORS.length], _c);
      const a = Math.random() * Math.PI * 2, out = rnd(1, 7);
      this._emit(P.CONFETTI, position.x + sym(0.5), position.y + rnd(0, 0.5), position.z + sym(0.5),
        Math.cos(a) * out, rnd(7, 15), Math.sin(a) * out, rnd(0.8, 1.3), 1, position.y - 3, rnd(0, 0.15), _c.r, _c.g, _c.b);
    }
    this._emit(P.FLASH, position.x, position.y + 1, position.z, 0, 0, 0, 0.4);
    for (let i = 0; i < 10; i++) this._emit(P.GLINT, position.x + sym(2), position.y + rnd(1, 4), position.z + sym(2), 0, rnd(0, 2), 0, rnd(2, 4), 1.5, -1e9, rnd(0, 0.5));
  }

  debrisBurst(position, color = 0x8a6a40, count = 12, preset = null) {
    if (!position) return;
    const c = toLinear(color, _c);
    const r = c.r, g = c.g, b = c.b;
    const n = Math.max(1, Math.round(count * this.Q.k));
    const floor = this._groundY(position.x, position.y, position.z, 3);
    const PP = preset || P.CHUNK;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, out = rnd(2, 7);
      this._emit(PP, position.x + sym(0.3), position.y + rnd(0, 0.4), position.z + sym(0.3),
        Math.cos(a) * out, rnd(3, 9), Math.sin(a) * out, rnd(0.8, 1.3), 1, floor + 0.03, 0, r, g, b);
    }
  }

  fire(position, duration = 4, scale = 1) {
    if (!position) return;
    const gy = this._groundY(position.x, position.y, position.z, 3);
    this._emitter(2, position.x, Math.max(gy, position.y - 0.3), position.z, duration, scale, gy);
  }

  // ------------------------------------------------------------------ BLOOD MODE (src/blood) — additive API
  /** Wheel `i` of `car` rolled through blood: it prints dark-red tread marks for the next `meters` (fading). */
  bloodyTyre(car, i, meters = 45) {
    if (settings.gore === false) return;
    const st = this.cars.get(car); if (!st || i < 0 || i > 3) return;
    if (meters > st.bloody[i]) st.bloody[i] = meters;
  }
  /** Big, long-lived blood pool decal on the ground (gore off: nothing). */
  bloodPool(position, scale = 1) {
    if (!position || settings.gore === false) return;
    const floor = this._groundY(position.x, position.y, position.z, 2.5);
    this._emit(P.BLOOD_POOL, position.x + sym(0.2), floor + 0.03, position.z + sym(0.2), 0, 0, 0, scale, 1, -1e9, 0.05, 0.5, 0.008, 0.012);
  }
  /** Directional jet of blood (stumps). Gore off: a few cartoon stars instead. */
  bloodSpurt(position, dir = null, amount = 1) {
    if (!position) return;
    if (settings.gore === false) { if (Math.random() < 0.15) this._stars(position, 1); return; }
    const dx = dir?.x ?? 0, dy = dir?.y ?? 1, dz = dir?.z ?? 0;
    const floor = this._groundY(position.x, position.y, position.z, 3);
    const n = Math.max(1, Math.round((1 + amount * 2) * this.Q.k));
    for (let i = 0; i < n; i++) {
      const sp = rnd(2.5, 5.5) * (0.6 + amount * 0.5);
      this._emit(P.BLOOD, position.x, position.y, position.z, dx * sp + sym(0.8), dy * sp + rnd(0.5, 1.5), dz * sp + sym(0.8),
        rnd(0.4, 0.75) * (0.6 + amount * 0.4), 1, floor + 0.03, 0, 0.85, 0.02, 0.03);
    }
    if (Math.random() < 0.06 * amount && position.y - floor < 1.5) {
      this._emit(P.BLOOD_DECAL, position.x + sym(0.4), floor + 0.025, position.z + sym(0.4), 0, 0, 0, 0.35 + amount * 0.2, 1, -1e9, 0.3, 0.55, 0.01, 0.015);
    }
  }
  _bloodTread(st, i, w, gx, gy, gz, speed, dt) {
    if (!this.bloodSkids) this.bloodSkids = new Skidmarks({ max: Math.round(this.Q.skids * 0.6), texture: this.skidTex });
    if (!this.bloodSkids.mesh.parent && this.scene) {
      this.bloodSkids.uniforms.uFadeStart.value = 35; this.bloodSkids.uniforms.uFadeLen.value = 25;
      this.scene.add(this.bloodSkids.mesh);
    }
    if (!st.btracks) st.btracks = [0, 1, 2, 3].map(() => this.bloodSkids.createTrack(0.26));
    const left = st.bloody[i];
    st.bloody[i] = Math.max(0, left - speed * dt);
    const tr = st.btracks[i];
    if (st.bloody[i] <= 0 || (w.surface || 'asphalt') === 'water') { this.bloodSkids.lift(tr); return; }
    const f = clamp(left / 35, 0, 1);
    this.bloodSkids.mark(tr, gx, gy + 0.03, gz, 0.1 + 0.55 * f, 0.3, 0.006, 0.01);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.subs.dispose();
    for (const car of [...this.cars.keys()]) this.detachCar(car);
    this.cars.clear();
    this.flameGeo?.dispose(); this.flameMatInner?.dispose(); this.flameMatOuter?.dispose();
    this.alpha.dispose(); this.add.dispose(); this.decals.dispose(); this.skids.dispose();
    this.bloodSkids?.dispose(); this.bloodSkids = null;
    for (const l of this.lights) { l.light.parent?.remove(l.light); l.light.dispose?.(); }
    this.lights.length = 0;
    this.atlas.dispose(); this.skidTex.dispose();
    try {
      const p = this.renderer?.post?.params;
      if (p) { p.boost = 0; p.damageFlash = 0; }
    } catch {}
  }

  // ================================================================== internals
  _emit(PR, x, y, z, vx, vy, vz, sizeMul, lifeMul, floorY, delay, r, g, b) {
    return this.pools[PR.pool].spawn(PR, x, y, z, vx, vy, vz, sizeMul, lifeMul, floorY, delay, r, g, b);
  }

  _groundY(x, y, z, maxDown = 3) {
    const ph = this.physics;
    if (ph && ph.world) {
      try {
        _orig.x = x; _orig.y = y + 1.0; _orig.z = z;
        const hit = ph.raycast(_orig, _down, maxDown + 1.0 + 20, GROUND_FILTER);
        if (hit) return hit.point.y;
      } catch { /* physics disposed */ }
    }
    return y - Math.min(maxDown, 0.5);
  }

  _emitter(type, x, y, z, dur, scale, floor) {
    let e = null;
    for (const em of this.emitters) if (!em.active) { e = em; break; }
    if (!e) { e = this.emitters[0]; for (const em of this.emitters) if (em.t / em.dur > e.t / e.dur) e = em; }
    e.active = true; e.type = type; e.x = x; e.y = y; e.z = z; e.t = 0; e.dur = dur; e.acc = 0; e.scale = scale; e.floor = floor;
    return e;
  }

  _trail(kind, x, y, z, vx, vy, vz, floor, life, scale) {
    let t = null;
    for (const tr of this.trails) if (!tr.active) { t = tr; break; }
    if (!t) return null;
    t.active = true; t.kind = kind; t.x = x; t.y = y; t.z = z; t.vx = vx; t.vy = vy; t.vz = vz;
    t.floor = floor; t.life = life; t.age = 0; t.acc = 0; t.scale = scale;
    return t;
  }

  _flashLight(x, y, z, peak, dur, color, distance) {
    if (!this.lights.length) return;
    let best = this.lights[0];
    for (const l of this.lights) if (l.light.intensity < best.light.intensity) best = l;
    best.light.position.set(x, y, z);
    best.light.color.setHex(color);
    best.light.distance = distance;
    best.peak = peak; best.t = 0; best.dur = dur;
  }

  _updateLights(dt) {
    for (const l of this.lights) {
      if (l.t >= l.dur) { if (l.light.intensity !== 0) l.light.intensity = 0; continue; }
      l.t += dt;
      const f = Math.max(0, 1 - l.t / l.dur);
      l.light.intensity = l.peak * f * f * (0.85 + 0.15 * Math.random());
    }
  }

  _stars(position, n) {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      this._emit(P.STAR, position.x, position.y + 0.3, position.z, Math.cos(a) * 3, rnd(2, 4), Math.sin(a) * 3, rnd(0.8, 1.2), 1, -1e9, i * 0.03, 1.0, 0.85, 0.1);
    }
  }

  /** Approximate the scene's light level so unlit smoke/dust sit right in bright daylight (or dusk). */
  _updateLightLevel(dt) {
    this._lightProbeT -= dt;
    if (this._lightProbeT > 0 || !this.scene) return;
    this._lightProbeT = 3;
    let r = 0, g = 0, b = 0;
    const ch = this.scene.children;
    for (let i = 0; i < ch.length; i++) {
      const o = ch[i];
      if (!o.isLight || o.intensity <= 0 || this._isOwnLight(o)) continue;
      if (o.isDirectionalLight) { r += o.color.r * o.intensity * 0.5; g += o.color.g * o.intensity * 0.5; b += o.color.b * o.intensity * 0.5; }
      else if (o.isHemisphereLight) { r += o.color.r * o.intensity * 0.7; g += o.color.g * o.intensity * 0.7; b += o.color.b * o.intensity * 0.7; }
      else if (o.isAmbientLight) { r += o.color.r * o.intensity; g += o.color.g * o.intensity; b += o.color.b * o.intensity; }
    }
    if (r + g + b <= 0.01) { r = g = b = 1.5; }
    // mostly neutral (the sky-blue hemisphere would tint grey smoke blue), slightly warm
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = lum * 1.04 * 0.75 + r * 0.25; g = lum * 0.75 + g * 0.25; b = lum * 0.94 * 0.75 + b * 0.25;
    const m = Math.max(r, g, b);
    const sc = m > 2.4 ? 2.4 / m : m < 0.5 ? 0.5 / m : 1; // keep within a sane range
    this.alpha.uniforms.uLight.value.setRGB(r * sc, g * sc, b * sc);
    this.decals.uniforms.uLight.value.setRGB(r * sc * 0.8, g * sc * 0.8, b * sc * 0.8);
  }

  _isOwnLight(o) { for (const l of this.lights) if (l.light === o) return true; return false; }

  // ------------------------------------------------------------------ per-car effects
  _updateCar(st, dt) {
    const car = st.car;
    if (!car || !car.position || !car.quaternion) return;
    const cam = this.camera;
    const dist = cam ? cam.position.distanceTo(car.position) : 0;
    if (dist > 260) {
      for (const tr of st.tracks) this.skids.lift(tr);
      if (st.btracks) for (const tr of st.btracks) this.bloodSkids.lift(tr);
      if (st.flames) for (const fl of st.flames) { fl.inner.visible = false; fl.outer.visible = false; }
      st.nitroLevel = 0;
      return;
    }
    const lod = clamp(1.25 - dist / 110, 0.12, 1) * this.Q.k;
    const q = car.quaternion;
    _up.set(0, 1, 0).applyQuaternion(q);
    const c = car.controls || {};
    const wr = car.spec?.dims?.wheelRadius ?? 0.34;
    const speed = Math.abs(car.speed || 0);
    const vel = car.velocity;
    const vx = vel?.x || 0, vy = vel?.y || 0, vz = vel?.z || 0;

    // ---- wheels: smoke, dust, spray, skidmarks
    const wheels = car.wheels || [];
    for (let i = 0; i < wheels.length && i < 4; i++) {
      const w = wheels[i];
      const tr = st.tracks[i];
      if (!w || !w.contact || !w.worldPos) { this.skids.lift(tr); if (st.btracks) this.bloodSkids.lift(st.btracks[i]); continue; }
      const gx = w.worldPos.x - _up.x * wr, gy = w.worldPos.y - _up.y * wr, gz = w.worldPos.z - _up.z * wr;
      if (st.bloody[i] > 0) this._bloodTread(st, i, w, gx, gy, gz, speed, dt);
      // slip in m/s of sliding (VEHICLE: slipLat = lateral contact-patch speed, slipLong = wheel surface speed - ground speed)
      let lat = Math.abs(w.slipLat || 0);
      const lon = Math.abs(w.slipLong || 0);
      lat = Math.max(0, lat - 1.2 - speed * 0.04); // ignore the small slip angles of normal cornering
      let slip = Math.max(lat, lon * 0.8);
      if (i >= 2) {
        if (c.handbrake && speed > 4) slip = Math.max(slip, 3 + speed * 0.2);
        if ((c.throttle || 0) > 0.85 && speed < 6 && !car.wrecked && (w.surface || 'asphalt') === 'asphalt' && (car.rpm || 0) > (car.maxRpm || 6000) * 0.55) slip = Math.max(slip, 5 * c.throttle); // launch burnout puff
      }
      const surface = w.surface || 'asphalt';
      const hard = surface === 'asphalt' || surface === 'metal' || surface === 'concrete';
      if (hard) {
        const smoke = clamp((slip - 3) / 7, 0, 1);
        if (smoke > 0) {
          st.smokeAcc[i] += dt * smoke * 34 * lod;
          while (st.smokeAcc[i] >= 1) {
            st.smokeAcc[i] -= 1;
            this._emit(P.TIRE_SMOKE, gx + sym(0.2), gy + 0.25, gz + sym(0.2),
              vx * 0.25 + sym(1.2), rnd(0.4, 1.4), vz * 0.25 + sym(1.2), 0.7 + smoke * 0.6, 0.8 + smoke * 0.5, gy + 0.3);
          }
        } else st.smokeAcc[i] = 0;
        const skid = clamp((slip - 2.5) / 5, 0, 1);
        if (skid > 0.02) this.skids.mark(tr, gx, gy + 0.025, gz, 0.15 + skid * 0.7, 0.02, 0.02, 0.02);
        else this.skids.lift(tr);
      } else if (surface === 'water') {
        const k = clamp(speed / 20, 0, 1) + clamp((slip - 2) / 8, 0, 1);
        if (k > 0.05) {
          st.dustAcc[i] += dt * k * 40 * lod;
          while (st.dustAcc[i] >= 1) {
            st.dustAcc[i] -= 1;
            this._emit(P.DROP, gx, gy + 0.1, gz, vx * 0.4 + sym(2.5), rnd(2, 5) * (0.5 + k), vz * 0.4 + sym(2.5), rnd(0.8, 1.5), 1, gy - 0.2, 0, 0.5, 0.75, 1);
            if (Math.random() < 0.3) this._emit(P.MIST, gx, gy + 0.3, gz, vx * 0.3, rnd(0.5, 1.5), vz * 0.3, 0.8 + k * 0.6, 1, gy, 0, 0.7, 0.85, 1);
          }
        }
        this.skids.lift(tr);
      } else {
        // dirt/sand/gravel/grass: dust from speed and slip, ruts
        const grass = surface === 'grass';
        const k = (clamp((speed - 4) / 22, 0, 1) * (grass ? 0.25 : 0.55) + clamp((slip - 2) / 7, 0, 1)) * (grass ? 0.6 : 1);
        if (k > 0.03) {
          const tint = SURF_LIN[surface] || SURF_LIN.dirt;
          const r = 0.15 + 0.8 * tint.r, g = 0.15 + 0.8 * tint.g, b = 0.15 + 0.8 * tint.b;
          st.dustAcc[i] += dt * k * (surface === 'grass' ? 13 : 26) * lod;
          while (st.dustAcc[i] >= 1) {
            st.dustAcc[i] -= 1;
            this._emit(P.DUST, gx + sym(0.25), gy + 0.3, gz + sym(0.25),
              vx * 0.3 + sym(1.5), rnd(0.6, 2.2), vz * 0.3 + sym(1.5), (0.8 + k * 0.7) * (grass ? 0.75 : 1), (0.9 + k * 0.4) * (grass ? 0.7 : 1), gy + 0.3, 0, r, g, b);
            if (surface === 'grass' && Math.random() < 0.25) {
              this._emit(P.LEAF, gx, gy + 0.2, gz, vx * 0.2 + sym(2), rnd(2, 4), vz * 0.2 + sym(2), 0.5, 0.6, gy + 0.02, 0, 0.25, 0.55, 0.1);
            } else if (surface !== 'grass' && Math.random() < 0.12 * k) {
              this._emit(P.CHUNK, gx, gy + 0.1, gz, vx * 0.2 + sym(2), rnd(2, 5), vz * 0.2 + sym(2), 0.35, 0.6, gy + 0.02, 0, r * 0.7, g * 0.7, b * 0.7);
            }
          }
        }
        const rut = clamp((slip - 1.5) / 6, 0, 1) * 0.55 + (speed > 3 && surface !== 'grass' ? 0.1 : 0);
        if (rut > 0.05) {
          const tint = SURF_LIN[surface] || SURF_LIN.dirt;
          this.skids.mark(tr, gx, gy + 0.025, gz, rut, tint.r * 0.25, tint.g * 0.2, tint.b * 0.15);
        } else this.skids.lift(tr);
      }
    }

    const model = car.model;
    const exhausts = model?.exhaustOffsets;
    const throttle = c.throttle || 0;
    // ---- exhaust puffs + backfires
    if (exhausts && exhausts.length && dist < 60 && !car.wrecked) {
      st.exhaustAcc += dt * (5 + throttle * 16) * lod;
      st.backfireCd -= dt;
      const rpmF = (car.rpm || 0) / (car.maxRpm || 6000);
      if (st.prevThrottle > 0.75 && throttle < 0.25 && rpmF > 0.62 && st.backfireCd <= 0 && Math.random() < 0.75) {
        st.backfirePops = 1 + Math.floor(Math.random() * 3); st.backfireT = 0; st.backfireCd = 1.2;
      }
      if (st.backfirePops > 0) {
        st.backfireT -= dt;
        if (st.backfireT <= 0) {
          st.backfirePops--; st.backfireT = rnd(0.06, 0.14);
          for (let e = 0; e < exhausts.length; e++) this._backfire(car, exhausts[e]);
          bus.emit('car:backfire', { car });
        }
      }
      while (st.exhaustAcc >= 1) {
        st.exhaustAcc -= 1;
        const ex = exhausts[(Math.random() * exhausts.length) | 0];
        this._localToWorld(car, ex, _v);
        _v2.copy(car.forward || _v3.set(0, 0, 1)).multiplyScalar(-rnd(1, 2.5));
        const grey = 0.75 - (1 - (car.engineHealth ?? 1)) * 0.4;
        this._emit(P.EXHAUST, _v.x, _v.y, _v.z, vx * 0.6 + _v2.x + sym(0.3), vy * 0.6 + rnd(0.2, 0.6), vz * 0.6 + _v2.z + sym(0.3), 1 + throttle * 0.4, 1, -1e9, 0, grey, grey, grey);
      }
    }
    st.prevThrottle = throttle;

    // ---- nitro flames: crisp mesh cones (blue-white core + orange outer) + glow sprite + flame licks
    const nitroOn = !!(car.nitroActive && exhausts && exhausts.length && !car.wrecked);
    st.nitroLevel += ((nitroOn ? 1 : 0) - st.nitroLevel) * Math.min(1, dt * (nitroOn ? 18 : 10));
    if (st.nitroLevel > 0.02 && exhausts && exhausts.length) {
      if (!st.flames) st.flames = this._makeFlames(exhausts.length);
      const fw = car.forward || _v3.set(0, 0, 1);
      for (let e = 0; e < exhausts.length && e < st.flames.length; e++) {
        const fl = st.flames[e];
        this._localToWorld(car, exhausts[e], _v);
        const lvl = st.nitroLevel;
        const flick = 0.82 + Math.random() * 0.36;
        fl.inner.visible = fl.outer.visible = true;
        fl.inner.position.copy(_v); fl.outer.position.copy(_v);
        fl.inner.quaternion.copy(car.quaternion); fl.outer.quaternion.copy(car.quaternion);
        const len = (0.9 + Math.min(1, speed / 40) * 0.5) * lvl;
        fl.inner.scale.set(0.85 + Math.random() * 0.3, 0.85 + Math.random() * 0.3, 0.75 * len * flick);
        fl.outer.scale.set(0.9 + Math.random() * 0.25, 0.9 + Math.random() * 0.25, 1.55 * len * (0.8 + Math.random() * 0.4));
        if (nitroOn) {
          this._emit(P.NITRO_GLOW, _v.x - fw.x * 0.12, _v.y - fw.y * 0.12, _v.z - fw.z * 0.12, vx, vy, vz, flick);
          if (Math.random() < 0.6 * Math.max(0.4, lod)) {
            const out = rnd(14, 22);
            const i1 = this._emit(P.NITRO_OUTER, _v.x - fw.x * 0.3, _v.y, _v.z - fw.z * 0.3, vx - fw.x * out * 0.25 + sym(0.6), vy + sym(0.5), vz - fw.z * out * 0.25 + sym(0.6), flick * 0.8);
            this.add.setStretch(i1, -fw.x * out * 0.06 + sym(0.12), -fw.y * out * 0.06 + sym(0.12), -fw.z * out * 0.06 + sym(0.12));
          }
          if (Math.random() < 0.25) this._emit(P.BACKFIRE, _v.x - fw.x * 1.1, _v.y, _v.z - fw.z * 1.1, vx - fw.x * 8 + sym(1), vy + sym(0.6), vz - fw.z * 8 + sym(1), 0.6, 0.8);
          if (Math.random() < 0.3 * lod) this._emit(P.EXHAUST, _v.x - fw.x * 1.6, _v.y, _v.z - fw.z * 1.6, vx * 0.5 - fw.x * 3, vy * 0.5 + 0.5, vz * 0.5 - fw.z * 3, 1.4, 0.7, -1e9, 0, 0.9, 0.92, 1);
        }
      }
    } else if (st.flames && st.flames[0].inner.visible) {
      for (const fl of st.flames) { fl.inner.visible = false; fl.outer.visible = false; }
    }

    // ---- damage smoke / fire from the engine bay
    const h = car.wrecked ? 0 : clamp(car.health ?? 1, 0, 1);
    if (h < 0.7 && dist < 200) {
      this._enginePos(car, _v);
      const sev = clamp((0.7 - h) / 0.7, 0, 1);
      st.dmgAcc += dt * (4 + sev * 18) * Math.max(0.35, lod) * (car.wrecked ? 1.5 : 1);
      while (st.dmgAcc >= 1) {
        st.dmgAcc -= 1;
        // white -> grey -> thick black
        const grey = sev < 0.45 ? 0.95 - sev * 0.5 : Math.max(0.12, 0.75 - (sev - 0.45) * 1.4);
        const PR = sev > 0.7 ? P.BLACK_SMOKE : P.DMG_SMOKE;
        this._emit(PR, _v.x + sym(0.3), _v.y + 0.1, _v.z + sym(0.3), vx * 0.75 + sym(0.6), vy * 0.6 + rnd(1, 2.5), vz * 0.75 + sym(0.6),
          (0.6 + sev * 0.8) * (car.wrecked ? 1.4 : 1), 1, -1e9, 0, grey, grey, grey * 1.02);
      }
      if (h < 0.15 || car.wrecked) {
        st.fireAcc += dt * (car.wrecked ? 34 : 18) * Math.max(0.4, lod);
        while (st.fireAcc >= 1) {
          st.fireAcc -= 1;
          this._emit(P.FIRE, _v.x + sym(0.5), _v.y + rnd(0, 0.3), _v.z + sym(0.5), vx * 0.85 + sym(0.6), vy * 0.6 + rnd(1.5, 3.5), vz * 0.85 + sym(0.6),
            car.wrecked ? rnd(1.0, 1.6) : rnd(0.6, 1.0), 1, -1e9);
          if (Math.random() < 0.15) this._emit(P.EMBER, _v.x, _v.y + 0.3, _v.z, vx * 0.8 + sym(1.5), rnd(2, 5), vz * 0.8 + sym(1.5), 1, 1, -1e9);
        }
      }
    }
    if (car.wrecked && !st.wreckBurst) {
      st.wreckBurst = true;
      this._enginePos(car, _v);
      for (let i = 0; i < 14; i++) this._emit(P.BLACK_SMOKE, _v.x + sym(1), _v.y + rnd(0, 1), _v.z + sym(1), sym(2), rnd(1, 4), sym(2), 1.3, 1);
      const gy = this._groundY(car.position.x, car.position.y, car.position.z, 3);
      this._emit(P.OIL_DECAL, car.position.x, gy + 0.03, car.position.z, 0, 0, 0, 1);
    } else if (!car.wrecked && st.wreckBurst) st.wreckBurst = false;

    // ---- metal scraping sparks
    const scr = car.scraping || 0;
    if (scr > 0.04 && dist < 120) {
      st.scrapeAcc += dt * scr * 140 * Math.max(0.3, lod);
      const recent = this.time - st.impactT < 0.6;
      while (st.scrapeAcc >= 1) {
        st.scrapeAcc -= 1;
        if (recent) this._localToWorld(car, st.impactLocal, _v);
        else { _v3.set(sym(0.6), -wr * 0.6, sym(1.5)); this._localToWorld(car, _v3, _v); }
        const fl = recent ? _v.y - 0.6 : car.position.y - wr - 0.05;
        this._emit(P.SPARK, _v.x, _v.y, _v.z, -vx * 0.15 + sym(4) + st.impactNormal.x * 2, rnd(1, 5), -vz * 0.15 + sym(4) + st.impactNormal.z * 2, rnd(0.8, 1.3), rnd(0.6, 1), fl);
      }
    }
    st.lastHealth = h;
  }

  _backfire(car, local) {
    this._localToWorld(car, local, _v);
    const fw = car.forward || _v3.set(0, 0, 1);
    const vx = car.velocity?.x || 0, vy = car.velocity?.y || 0, vz = car.velocity?.z || 0;
    for (let i = 0; i < 4; i++) {
      const out = rnd(3, 8);
      this._emit(P.BACKFIRE, _v.x - fw.x * 0.15, _v.y, _v.z - fw.z * 0.15, vx - fw.x * out + sym(1), vy + sym(1), vz - fw.z * out + sym(1), rnd(0.7, 1.2));
    }
    for (let i = 0; i < 5; i++) this._emit(P.SPARK, _v.x, _v.y, _v.z, vx - fw.x * rnd(5, 10) + sym(3), vy + rnd(0, 3), vz - fw.z * rnd(5, 10) + sym(3), 0.7, 0.6, car.position.y - 0.5);
    this._emit(P.EXHAUST, _v.x - fw.x * 0.5, _v.y, _v.z - fw.z * 0.5, vx * 0.6 - fw.x * 2, vy + 0.6, vz * 0.6 - fw.z * 2, 2.2, 1.2, -1e9, 0.05, 0.35, 0.35, 0.35);
  }

  _createFlameResources() {
    // unit cone: base (pipe) at origin, tip along -Z (car local backward), length 1
    const g = new THREE.CylinderGeometry(0, 1, 1, 12, 4, true);
    g.translate(0, -0.5, 0);      // base at y=0, tip at y=-1
    g.rotateX(-Math.PI / 2);      // -Y -> -Z ... tip toward -Z
    this.flameGeo = g;
    const mk = (cA, cB, cC, inten, rad) => new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uA: { value: new THREE.Color(cA) }, uB: { value: new THREE.Color(cB) }, uC: { value: new THREE.Color(cC) }, uI: { value: inten }, uR: { value: rad } },
      vertexShader: `
        uniform float uR;
        varying vec2 vUv; varying float vRim;
        void main() {
          vUv = uv;
          vec3 p = position; p.xy *= uR;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vec3 n = normalize(normalMatrix * normal);
          vRim = abs(dot(n, normalize(-mv.xyz)));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uTime, uI; uniform vec3 uA, uB, uC;
        varying vec2 vUv; varying float vRim;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          // clamp: MSAA evaluates edge samples at the pixel centre, extrapolating varyings outside [0,1]
          // -> pow(negative) = NaN, which additive blending would write straight into the HDR buffer.
          float v = clamp(1.0 - vUv.y, 0.0, 1.0); // 0 at the pipe, 1 at the tip
          float n = n2(vec2(vUv.x * 7.0, v * 4.0 - uTime * 16.0)) * 0.6 + n2(vec2(vUv.x * 13.0, v * 9.0 - uTime * 27.0)) * 0.4;
          float a = pow(1.0 - v, 1.3) * smoothstep(0.0, 0.06, v + 0.02) * (0.55 + 0.75 * n) * pow(clamp(vRim, 0.0, 1.0), 1.4);
          vec3 col = v < 0.45 ? mix(uA, uB, v / 0.45) : mix(uB, uC, (v - 0.45) / 0.55);
          gl_FragColor = vec4(max(col * a * uI, vec3(0.0)), 0.0);
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      toneMapped: false, fog: false,
    });
    this.flameMatInner = mk('#f0f8ff', '#62b4ff', '#2a50ff', 3.2, 0.09);
    this.flameMatOuter = mk('#8cc8ff', '#ff9a20', '#ff3008', 2.2, 0.18);
  }

  _makeFlames(n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const inner = new THREE.Mesh(this.flameGeo, this.flameMatInner);
      const outer = new THREE.Mesh(this.flameGeo, this.flameMatOuter);
      for (const m of [inner, outer]) { m.frustumCulled = false; m.visible = false; m.renderOrder = 22; m.name = 'fx:nitro'; this.scene?.add(m); }
      out.push({ inner, outer });
    }
    return out;
  }

  _localToWorld(car, local, out) {
    return out.copy(local).applyQuaternion(car.quaternion).add(car.position);
  }

  _enginePos(car, out) {
    const d = car.spec?.dims;
    const L = d?.length ?? 4.5, H = d?.height ?? 1.3, rh = d?.rideHeight ?? 0.2, wr = d?.wheelRadius ?? 0.34;
    out.set(0, rh - wr + (H - rh) * 0.55, L * 0.33);
    return this._localToWorld(car, out, out);
  }

  // ------------------------------------------------------------------ emitters & trails
  _updateEmitters(dt) {
    const k = this.Q.k;
    for (const e of this.emitters) {
      if (!e.active) continue;
      e.t += dt;
      if (e.t >= e.dur) { e.active = false; continue; }
      const f = 1 - e.t / e.dur;
      const s = e.scale;
      if (e.type === 1) { // smoke column
        e.acc += dt * 14 * k * (0.3 + 0.7 * f);
        while (e.acc >= 1) {
          e.acc -= 1;
          const grey = 0.55 + 0.3 * (1 - f);
          this._emit(P.BLACK_SMOKE, e.x + sym(1.2 * s), e.y + rnd(0.5, 1.5), e.z + sym(1.2 * s), sym(0.8) + 0.6, rnd(2.5, 5) * Math.sqrt(s), sym(0.8) + 0.3,
            s * rnd(1.0, 1.5), rnd(1, 1.4), -1e9, 0, grey, grey, grey);
        }
      } else if (e.type === 2) { // ground fire
        e.acc += dt * 26 * k * (0.35 + 0.65 * f);
        while (e.acc >= 1) {
          e.acc -= 1;
          this._emit(P.FIRE, e.x + sym(1.3 * s), e.y + rnd(0, 0.4), e.z + sym(1.3 * s), sym(0.5), rnd(1.5, 4), sym(0.5), s * rnd(0.8, 1.4) * (0.5 + 0.5 * f), 1, -1e9);
          if (Math.random() < 0.12) this._emit(P.EMBER, e.x + sym(s), e.y + 0.5, e.z + sym(s), sym(1.5), rnd(2, 5), sym(1.5), 1, 1);
        }
      } else if (e.type === 3) { // hydrant fountain
        e.acc += dt * 90 * Math.max(0.4, k) * (f > 0.15 ? 1 : f / 0.15);
        while (e.acc >= 1) {
          e.acc -= 1;
          this._emit(P.DROP, e.x + sym(0.08), e.y + 0.6, e.z + sym(0.08), sym(1.2), rnd(11, 16) * (0.6 + 0.4 * f), sym(1.2), rnd(1.2, 2.0), 1.3, e.floor, 0, 0.5, 0.75, 1.0);
          if (Math.random() < 0.25) this._emit(P.MIST, e.x, e.y + 0.8, e.z, sym(0.4), rnd(8, 12) * f, sym(0.4), rnd(0.5, 0.8), 0.7, e.floor, 0, 0.6, 0.8, 1.0);
          if (Math.random() < 0.18) this._emit(P.MIST, e.x + sym(0.5), e.y + rnd(1, 6), e.z + sym(0.5), sym(1.5), rnd(0.5, 2), sym(1.5), rnd(1, 1.8), 1, e.floor, 0, 0.7, 0.85, 1.0);
        }
      }
    }
  }

  _updateTrails(dt) {
    const g = 9.81 * 1.25;
    for (const t of this.trails) {
      if (!t.active) continue;
      t.age += dt;
      t.vy -= g * dt;
      t.x += t.vx * dt; t.y += t.vy * dt; t.z += t.vz * dt;
      t.acc += dt;
      const f = 1 - t.age / t.life;
      while (t.acc >= 0.022) {
        t.acc -= 0.022;
        this._emit(P.FIRE, t.x, t.y, t.z, t.vx * 0.1, t.vy * 0.1 + 0.5, t.vz * 0.1, 0.75 * t.scale * (0.4 + 0.6 * f), 0.5, -1e9);
        if (Math.random() < 0.8 * this.Q.k) this._emit(P.EXPLO_SMOKE, t.x, t.y, t.z, sym(0.4), 0.6, sym(0.4), 0.5 * t.scale * (0.5 + 0.5 * f), 0.3, -1e9, 0.04, 1.5, 1.5, 1.5);
      }
      if (t.y <= t.floor || t.age >= t.life) {
        t.active = false;
        this._emit(P.FIRE, t.x, Math.max(t.y, t.floor) + 0.2, t.z, 0, 1.5, 0, 0.8 * t.scale, 1.2, -1e9);
        for (let i = 0; i < 5; i++) this._emit(P.SPARK, t.x, Math.max(t.y, t.floor) + 0.05, t.z, sym(5), rnd(1, 5), sym(5), 0.8, 0.7, t.floor + 0.02);
      }
    }
  }

  // ------------------------------------------------------------------ focus car -> post params
  /** Detect loop slow-motion (scaled dt vs real frame time) and drive post.params.slowmo, unless someone else owns it. */
  _updateSlowmo(dt) {
    const now = performance.now();
    const real = (now - (this._lastNow || now)) / 1000;
    this._lastNow = now;
    if (real > 0.0005 && real < 0.1) {
      const target = clamp(1 - dt / real, 0, 1);
      this._slowmo += (target - this._slowmo) * Math.min(1, real * 6);
    }
    const post = this.renderer?.post;
    if (post?.params && this.autoSlowmo) {
      if (this._slowmo > 0.05 || this._drivingSlowmo) { post.params.slowmo = this._slowmo > 0.05 ? this._slowmo : 0; this._drivingSlowmo = this._slowmo > 0.05; }
    }
  }

  _updateFocus(dt) {
    let car = this.focusCar;
    if (this._autoFocus && this.camera) {
      // no explicit focus: follow the camera rig's target (cars carry the mode ctx), never in menu/attract mode
      car = null;
      let ctx = null;
      for (const c of this.cars.keys()) { ctx = c.ctx; break; }
      if (ctx && !ctx.game?.attract && !ctx.def?.attract) {
        const t = ctx.cameraRig?.target;
        if (t && this.cars.has(t)) car = t;
        else {
          let best = 18 * 18;
          for (const c of this.cars.keys()) {
            const d2 = c.position.distanceToSquared(this.camera.position);
            if (d2 < best) { best = d2; car = c; }
          }
        }
      }
    }
    // screen-space nitro FX only make sense from a camera riding with the car (chase/hood); fade them out for
    // spectator / director / TV cameras that look at the car from afar (they read as a blurry, smeared frame)
    let camK = 1;
    if (car && this.camera) { const d = car.position.distanceTo(this.camera.position); camK = d < 14 ? 1 : d > 24 ? 0 : 1 - (d - 14) / 10; }
    const target = car && car.nitroActive && !car.wrecked ? camK : 0;
    this._boost += (target - this._boost) * Math.min(1, dt * (target > this._boost ? 6 : 3));
    this._dmgFlash = Math.max(0, this._dmgFlash - dt * 2.2);
    let pulse = 0;
    if (car && !car.wrecked && (car.health ?? 1) < 0.25) pulse = (0.25 - car.health) * 2.2 * (0.5 + 0.5 * Math.sin(this.time * 7)) * 0.6;
    const post = this.renderer?.post;
    if (post && post.params) {
      post.params.boost = this._boost;
      post.params.damageFlash = Math.max(this._dmgFlash, pulse);
    }
    // heat shimmer behind the focus car's exhausts while the nitro burns
    if (post?.setHeat) {
      const ex = car?.model?.exhaustOffsets;
      const st = car ? this.cars.get(car) : null;
      for (let i = 0; i < 2; i++) {
        const lvl = st ? st.nitroLevel : 0;
        if (ex && ex.length && lvl > 0.05 && this.camera) {
          _v3.copy(ex[Math.min(i, ex.length - 1)]); _v3.z -= 0.9;
          this._localToWorld(car, _v3, _v);
          const d = Math.max(1, this.camera.position.distanceTo(_v));
          _v.project(this.camera);
          if (_v.z < 1) post.setHeat(i, _v.x, _v.y, clamp(1.6 / d, 0.03, 0.3), lvl * (i < ex.length ? 1 : 0));
          else post.setHeat(i, 0, 0, 0.1, 0);
        } else post.setHeat(i, 0, 0, 0.1, 0);
      }
    }
    this._currentFocus = car;
  }

  // ------------------------------------------------------------------ bus events
  _subscribe() {
    const s = this.subs;
    s.on('car:impact', (e) => this._onImpact(e));
    s.on('explosion', (e) => { if (e?.position) this.explosion(e.position, clamp((e.radius || 6) / 6, 0.5, 2.5)); });
    s.on('car:explode', (e) => {
      const p = e?.position || e?.car?.position; if (!p) return;
      this.explosion(p, 1.35);
      this.debrisBurst(p, '#ffffff', 10, P.METAL_BIT);
      this.debrisBurst(p, '#ffffff', 5, P.TIRE_BIT);
    });
    s.on('prop:broken', (e) => this._onPropBroken(e));
    s.on('driver:ejected', (e) => this._onEjected(e));
    s.on('ragdoll:impact', (e) => this._onRagdollImpact(e));
    s.on('car:land', (e) => this._onLand(e));
    s.on('car:damage', (e) => {
      if (!e?.car) return;
      const focus = this._currentFocus || this.focusCar;
      if (e.car === focus) this._dmgFlash = Math.min(1, this._dmgFlash + 0.25 + (e.amount || 0) * 6);
    });
    s.on('car:part', (e) => {
      const o = e?.object; if (!o || !e.car) return;
      o.getWorldPosition?.(_v);
      if (!_v.lengthSq()) _v.copy(e.car.position);
      this.sparks(_v, null, 0.6);
      this.debrisBurst(_v, e.car.color || '#888888', 8, P.PAINT);
      this.debrisBurst(_v, '#ffffff', 5, P.METAL_BIT);
      if (String(e.part || '').toLowerCase().includes('wheel')) this.debrisBurst(_v, '#ffffff', 4, P.TIRE_BIT);
    });
    s.on('car:respawn', (e) => {
      const car = e?.car; if (!car?.position) return;
      // cartoon "poof": white smoke ring + sparkles where the car pops back in
      const p = car.position;
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        this._emit(P.DUST, p.x + Math.cos(a) * 1.2, p.y, p.z + Math.sin(a) * 1.2, Math.cos(a) * 4, rnd(0.5, 2), Math.sin(a) * 4, 0.8, 0.7, p.y - 0.6, 0, 1, 1, 1);
      }
      for (let i = 0; i < 8; i++) this._emit(P.GLINT, p.x + sym(1.5), p.y + rnd(0, 1.5), p.z + sym(1.5), 0, rnd(0.5, 2), 0, rnd(1.5, 2.5), 1.4, -1e9, rnd(0, 0.3));
    });
    s.on('car:nitro', (e) => {
      const car = e?.car; if (!e?.active || !car?.model?.exhaustOffsets || !this.camera) return;
      if (car.position.distanceToSquared(this.camera.position) > 90 * 90) return;
      const fw = car.forward || _v3.set(0, 0, 1);
      for (const ex of car.model.exhaustOffsets) { // ignition kick: flash + blue shock puff out of the pipes
        this._localToWorld(car, ex, _v);
        this._emit(P.NITRO_GLOW, _v.x, _v.y, _v.z, 0, 0, 0, 2, 2.5);
        this._emit(P.AIR_RING, _v.x - fw.x * 0.6, _v.y, _v.z - fw.z * 0.6, -fw.x * 4 + (car.velocity?.x || 0), 0, -fw.z * 4 + (car.velocity?.z || 0), 2.5, 0.8, -1e9, 0, 0.6, 0.8, 1.0);
        this._backfire(car, ex);
      }
    });
    s.on('race:finish', (e) => {
      const focus = this._currentFocus || this.focusCar;
      if (e?.car && e.car === focus) { _v.copy(e.car.position); _v.y += 2.5; this.confetti(_v); }
    });
  }

  _onImpact(e) {
    if (!e || !e.car || !e.point) return;
    const car = e.car, st = this.cars.get(car);
    const rel = e.relSpeed ?? 0;
    const mass = car.spec?.mass || 1500;
    const k = Math.max(clamp((rel - 2) / 16, 0, 1.6), clamp((e.impulse || 0) / mass / 10, 0, 1.6));
    if (st) {
      // remember where the car got hit (local space) for scrape sparks
      _q.copy(car.quaternion).invert();
      st.impactLocal.copy(e.point).sub(car.position).applyQuaternion(_q);
      if (e.normal) st.impactNormal.copy(e.normal);
      st.impactT = this.time;
      if (this.time - st.lastImpactFx < 0.07) return;
      st.lastImpactFx = this.time;
    }
    if (k < 0.05) return;
    const mat = e.material || (e.otherKind === 'car' ? 'metal' : 'concrete');
    const p = e.point;
    // outward direction (car center -> contact); orient the contact normal so sparks fly away from the car
    _v2.set(p.x - car.position.x, 0, p.z - car.position.z);
    const ol = _v2.length();
    if (ol > 1e-3) _v2.multiplyScalar(1 / ol); else _v2.set(0, 0, 0);
    // VEHICLE's normal is the car's velocity-change direction (points away from what it hit): sparks spray back off the obstacle
    if (e.normal) _impN.set(e.normal.x, e.normal.y, e.normal.z); else _impN.set(-_v2.x, 0.3, -_v2.z);
    // puffs/bursts start a bit above the contact so they don't clip through the body or the wall
    _impP.set(p.x, p.y + 0.45, p.z);
    const q = _impP;
    if (mat !== 'flesh' && mat !== 'water') this.sparks(p, _impN, k);
    if (k > 0.35) {
      this.debrisBurst(q, car.color || '#999999', Math.round(4 + k * 8), P.PAINT); // paint chips
      if (mat === 'concrete' || e.otherKind === 'static') this.dust(q, k * 0.8, '#c8c0b0');
    }
    if (k > 0.6 && (e.otherKind === 'car' || mat === 'metal' || mat === 'concrete')) this.debrisBurst(q, '#ffffff', Math.round(1 + k * 3), P.METAL_BIT); // nuts, bolts, gears, springs
    if (k > 1.1 && this.time - this._lastComic > 0.6) { // cartoon "POW" on the really big hits
      this._lastComic = this.time;
      this._emit(P.COMIC, q.x + _impN.x * 0.5, q.y + 0.3, q.z + _impN.z * 0.5, 0, 0.5, 0, Math.min(1.6, 0.7 + k * 0.4));
    }
    if (mat === 'wood') this.debrisBurst(q, '#c89a5a', Math.round(4 + k * 10), P.SPLINTER);
    else if (mat === 'glass') this.glass(q, car.velocity);
    if (k > 1.0) {
      this.glass(q, car.velocity);
      this._emit(P.GLOW, p.x, p.y, p.z, 0, 0, 0, 0.35 * k);
      this._emit(P.DMG_SMOKE, q.x, q.y, q.z, _impN.x * 2 + sym(0.5), 1.5, _impN.z * 2 + sym(0.5), 1.0, 0.8, -1e9, 0, 0.8, 0.8, 0.8);
    }
  }

  _onPropBroken(e) {
    if (!e || !e.position) return;
    const p = e.position;
    const kind = String(e.kind || '').toLowerCase();
    const mat = e.material || 'wood';
    const vel = e.car?.velocity;
    const has = (...w) => w.some((x) => kind.includes(x));
    if (has('hydrant')) {
      const gy = this._groundY(p.x, p.y, p.z, 2);
      this._emitter(3, p.x, gy, p.z, 4.5, 1, gy);
      this.splash(_v.set(p.x, gy + 0.3, p.z), 0.8);
      this.sparks(p, null, 0.4);
      return;
    }
    if (has('fruit', 'melon', 'veg', 'market')) {
      const cols = ['#ff3020', '#ffa010', '#7ad020', '#ffe030'];
      for (let i = 0; i < 4; i++) this.debrisBurst(p, cols[i], 6, P.SPLAT);
      this.debrisBurst(p, '#c89a5a', 6, P.SPLINTER);
      return;
    }
    if (has('bush', 'hedge', 'tree', 'plant', 'palm', 'flower')) {
      this.debrisBurst(p, '#3aa020', 22, P.LEAF);
      this.debrisBurst(p, '#7a5a30', 5, P.SPLINTER);
      return;
    }
    if (has('trash', 'paper', 'news', 'mail', 'box', 'carton', 'bin', 'billboard', 'sign')) {
      this.debrisBurst(p, '#ffffff', 16, P.PAPER);
    }
    switch (mat) {
      case 'wood': this.debrisBurst(p, '#c89a5a', 18, P.SPLINTER); this.dust(p, 0.5, '#d8c0a0'); break;
      case 'glass': this.glass(p, vel); break;
      case 'plastic': this.debrisBurst(p, has('cone') ? '#ff7010' : '#e8e8e8', 14, P.PLASTIC); break;
      case 'metal': this.sparks(p, null, 0.9); this.debrisBurst(p, '#9a9a9a', 8, P.CHUNK); break;
      case 'concrete': this.dust(p, 1.2, '#d0ccc4'); this.debrisBurst(p, '#b8b4ac', 14, P.CHUNK); break;
      case 'water': this.splash(p, 1); break;
      default: this.debrisBurst(p, '#a08060', 10, P.CHUNK);
    }
  }

  _onEjected(e) {
    const car = e?.car; if (!car) return;
    const ws = car.model?.windshieldOffset;
    if (ws) this._localToWorld(car, ws, _v); else _v.copy(car.position).setY(car.position.y + 1);
    const v = e.velocity || car.velocity;
    this.glass(_v, v);
    this.glass(_v, v);
    this._emit(P.GLOW, _v.x, _v.y, _v.z, 0, 0, 0, 0.5);
  }

  _onRagdollImpact(e) {
    if (!e || !e.point) return;
    const rd = e.ragdoll;
    if (rd) {
      const last = rd.__fxLastImpact || -10;
      if (this.time - last < 0.12) return;
      rd.__fxLastImpact = this.time;
    }
    // CARS ragdoll: impulse = N·s summed over all bodies, events start at ~170
    const amt = clamp(0.3 + ((e.impulse || 300) - 170) / 470, 0.2, 1.6);
    if (amt < 0.25) return;
    if (rd && rd.noBlood) { if (amt > 0.6) { this.dust(e.point, 0.4 * amt, '#d8c8a8'); this._stars(e.point, 3); } return; } // BLOOD MODE off: bowled-over pedestrians
    this.blood(e.point, null, amt);
    if (settings.gore !== false && amt > 0.8) this._stars(e.point, 3);
    if (amt > 0.9 && Math.random() < 0.45) { // cartoon teeth fly out
      const floor = this._groundY(e.point.x, e.point.y, e.point.z, 3);
      const n = 1 + (Math.random() < 0.4 ? 1 : 0);
      for (let i = 0; i < n; i++) this._emit(P.TOOTH, e.point.x, e.point.y + 0.2, e.point.z, sym(3), rnd(4, 7), sym(3), 1, 1, floor + 0.04);
    }
  }

  _onLand(e) {
    const car = e?.car; if (!car) return;
    const sp = e.impactSpeed ?? (e.airTime || 0) * 6;
    const k = clamp(sp / 12, 0, 1.4);
    if (k < 0.15) return;
    const wr = car.spec?.dims?.wheelRadius ?? 0.34;
    for (const w of car.wheels || []) {
      if (!w?.worldPos) continue;
      const surf = w.surface || 'asphalt';
      _v.copy(w.worldPos); _v.y -= wr;
      // push the puff out from under the body so it doesn't clip through the car
      _v2.set(_v.x - car.position.x, 0, _v.z - car.position.z);
      const l2 = _v2.length();
      if (l2 > 0.01) _v.addScaledVector(_v2, 0.7 / l2);
      if (surf === 'water') this.splash(_v, k);
      else this.dust(_v, k * 0.9, surf === 'asphalt' || surf === 'metal' ? '#d8d4cc' : SURF[surf] || SURF.dirt);
    }
    if (k > 0.75) {
      _v.copy(car.position); _v.y -= wr * 0.8;
      this.sparks(_v, null, k * 0.8);
      // big landings slam a dust shock ring into the ground
      const gy = car.position.y - wr - 0.05;
      this._emit(P.DUST_RING, car.position.x, gy + 0.1, car.position.z, 0, 0, 0, 7 + k * 5, 1, -1e9, 0, 0.62, 0.5, 0.36);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        this._emit(P.DUST_BURST, car.position.x + Math.cos(a) * 1.5, gy + 0.3, car.position.z + Math.sin(a) * 1.5, Math.cos(a) * 9 * k, 0.6, Math.sin(a) * 9 * k, 0.5 + k * 0.3, 0.8, gy + 0.3, 0, 0.62, 0.5, 0.36);
      }
    }
  }
}
