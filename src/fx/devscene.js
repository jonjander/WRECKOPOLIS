// Dev/test scene for the FX module: an effect gallery on a bright test lot. Run with:
//   node_modules\electron\dist\electron.exe . --dev=fx [--fxcam=wide|car|dirt|boom|wreck|props] [--fxcycle=14]
//                                            [--fxcrt] [--shot=scratch/x.png --shotAt=5 --exitAfter=7]
// Two scripted cars doing donuts (asphalt: tire smoke + skids + nitro; dirt: dust + ruts), a burning wreck, and a
// looping timeline of barrel explosions with shockwaves, spark showers, glass, wood, blood, confetti and a hydrant.
import * as THREE from 'three';
import { createEnvironment } from '../world/environment.js';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { Car } from '../vehicle/Car.js';
import { getSpec } from '../vehicle/specs.js';
import { bus } from '../core/events.js';
import { nodeRequire } from '../core/env.js';
import { getAtlasCanvas } from './textures.js';
import { FX } from './FX.js';

const CAMS = {
  wide: { pos: [0, 15, 36], look: [0, 0, -2] },
  car: { pos: [-8, 4.5, 15], look: [-8, 0.5, 1] },
  dirt: { pos: [22, 5, 16], look: [22, 0.5, 1] },
  boom: { pos: [10, 6, 12], look: [10, 2, -9] },
  wreck: { pos: [-2, 3.5, -1], look: [-2, 1, -11] },
  props: { pos: [-8, 5, 22], look: [-8, 1, 8] },
  nitro: { pos: [-26.5, 1.4, 25.5], look: [-25.5, 0.4, 20] },
  blood: { pos: [5, 2.8, 11], look: [4, 0.4, 5] },
  hydrant: { pos: [-22, 3.5, 20], look: [-24, 2.5, 10] },
};

export async function run(ctx, args) {
  if (args.fxq && ctx.fx) { // recreate the FX instance at another particle quality (low|medium|high)
    try { ctx.fx.dispose(); } catch (e) { console.error(e); }
    ctx.fx = new FX({ scene: ctx.scene, camera: ctx.camera, renderer: ctx.renderer, quality: String(args.fxq), physics: ctx.physics });
  }
  const { scene, physics, fx, camera } = ctx;
  const env = createEnvironment(scene, { timeOfDay: 'day', quality: ctx.quality });
  fx.setPhysics?.(physics);
  if (args.fxatlas) { // dump the particle atlas for inspection
    try {
      const url = getAtlasCanvas().toDataURL('image/png');
      nodeRequire('fs').writeFileSync(String(args.fxatlas === true ? 'scratch/atlas.png' : args.fxatlas), Buffer.from(url.split(',')[1], 'base64'));
    } catch (e) { console.error('[fxdev] atlas dump failed', e); }
  }
  if (args.fxquality && ctx.renderer?.applyQuality) ctx.renderer.applyQuality(String(args.fxquality)); // post pipeline only (FX quality is fixed at creation)
  if (args.fxcrt && ctx.renderer?.post?.params) ctx.renderer.post.params.crt = true;

  // ---------------------------------------------------------------- the lot
  const group = new THREE.Group();
  scene.add(group);
  const mats = [];
  const mat = (color, rough = 0.9) => { const m = new THREE.MeshStandardMaterial({ color, roughness: rough }); mats.push(m); return m; };
  const geos = [];
  const box = (w, h, d, m, x, y, z, shadow = true) => {
    const g = new THREE.BoxGeometry(w, h, d); geos.push(g);
    const mesh = new THREE.Mesh(g, m); mesh.position.set(x, y, z); mesh.castShadow = shadow; mesh.receiveShadow = true; group.add(mesh); return mesh;
  };
  const ground = (x0, x1, z0, z1, color, surface) => {
    const w = x1 - x0, d = z1 - z0;
    const g = new THREE.PlaneGeometry(w, d); geos.push(g);
    const m = new THREE.Mesh(g, mat(color, 1)); m.rotation.x = -Math.PI / 2; m.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2); m.receiveShadow = true; group.add(m);
    const b = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const c = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, 0.5, d / 2).setTranslation((x0 + x1) / 2, -0.5, (z0 + z1) / 2).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), b);
    physics.register(c, { kind: 'static', material: 'concrete', surface });
  };
  ground(-60, 12, -40, 40, 0x5a5c66, 'asphalt');
  ground(12, 60, -40, 40, 0xc49a62, 'dirt');
  ground(-200, -60, -200, 200, 0x5cb83a, 'grass');
  ground(60, 200, -200, 200, 0x5cb83a, 'grass');
  ground(-60, 60, 40, 200, 0x5cb83a, 'grass');
  ground(-60, 60, -200, -40, 0x5cb83a, 'grass');
  // parking lines
  const lineM = mat(0xf5d020, 0.7);
  for (let i = 0; i < 9; i++) box(0.18, 0.02, 5, lineM, -40 + i * 4, 0.011, -24, false);
  for (let i = 0; i < 6; i++) box(5, 0.02, 0.18, lineM, -8 + Math.cos(i) * 0, 0.011, 18 + i * 0, false);
  // backdrop: colorful shop fronts + a billboard
  const cols = [0xff5a3c, 0x2fa8ff, 0xffd23f, 0x3ccf6e, 0xff7ab6, 0x9b6bff];
  for (let i = 0; i < 8; i++) {
    const h = 8 + (i % 3) * 3;
    box(10, h, 8, mat(cols[i % cols.length], 0.8), -42 + i * 12, h / 2, -36);
    box(9, 1.2, 0.4, mat(0xffffff, 0.5), -42 + i * 12, h - 2, -31.8);
  }
  // concrete block (spark wall), crate pile, barrels, hydrant, bus-stop glass
  const wall = box(8, 2.2, 1.2, mat(0xb8b2a8), -20, 1.1, -6);
  const crateM = mat(0xc8873e, 0.85);
  const crates = [box(1.2, 1.2, 1.2, crateM, 2, 0.6, 12), box(1.2, 1.2, 1.2, crateM, 3.3, 0.6, 12.2), box(1.2, 1.2, 1.2, crateM, 2.6, 1.8, 12.1)];
  const barrelG = new THREE.CylinderGeometry(0.42, 0.42, 1.2, 14); geos.push(barrelG);
  const barrelM = mat(0xe02a1a, 0.5);
  const barrelSpots = [[6, -8], [10, -12], [14, -6], [8, -15]];
  const barrels = barrelSpots.map(([x, z]) => { const m = new THREE.Mesh(barrelG, barrelM); m.position.set(x, 0.6, z); m.castShadow = true; group.add(m); return m; });
  const hydrant = box(0.4, 0.9, 0.4, mat(0xffd000, 0.5), -24, 0.45, 10);
  const glassM = new THREE.MeshStandardMaterial({ color: 0xaee8ff, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.45 }); mats.push(glassM);
  const glassPane = box(3, 2.2, 0.08, glassM, -14, 1.3, 9);

  // ---------------------------------------------------------------- cars
  const cars = new Map();
  const mk = (id, carId, color, x, z, yaw) => {
    const car = new Car({ ctx, spec: getSpec(carId), id, name: id, color, position: new THREE.Vector3(x, 1.0, z), quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw) });
    cars.set(id, car); fx.attachCar(car); return car;
  };
  const donut = mk('donut', 'brute', '#e8261c', -8, 6, Math.PI / 2);
  const dirt = mk('dirt', 'hauler', '#1e6fff', 22, 6, -Math.PI / 2);
  const wreck = mk('wreck', 'vandal', '#ffd23f', -2, -11, 0.4);
  wreck.health = 0.02; wreck.wrecked = true;
  const smoker = mk('smoker', 'stallion', '#28c050', -30, -14, 1.2);
  smoker.health = 0.32;
  const nitroCar = mk('nitro', 'wedge', '#ff4fa3', -22, 20, Math.PI / 2);
  // screen effects (boost blur, damage pulse) follow the donut car only in the chase cams
  fx.setFocusCar?.(args.fxcam === 'chase' || args.fxcam === 'side' ? donut : wreck);

  // ---------------------------------------------------------------- camera (own override + shake)
  const camKey = typeof args.fxcam === 'string' && (CAMS[args.fxcam] || args.fxcam === 'chase' || args.fxcam === 'side') ? args.fxcam : 'wide';
  const cam = CAMS[camKey] || CAMS.wide;
  const camPos = new THREE.Vector3(...cam.pos), camLook = new THREE.Vector3(...cam.look);
  let shake = 0, t = 0;
  const offShake = bus.on('camera:shake', ({ intensity = 0.5 } = {}) => { shake = Math.max(shake, intensity); });
  ctx.cameraRig.setOverride((c, dt) => {
    if (camKey === 'chase' || camKey === 'side') { // follow the donut car
      const f = donut.forward;
      const side = camKey === 'side';
      c.position.set(donut.position.x - f.x * (side ? 1.5 : 6.5) + (side ? f.z * 6 : 0), donut.position.y + (side ? 1.6 : 2.4), donut.position.z - f.z * (side ? 1.5 : 6.5) - (side ? f.x * 6 : 0));
      c.lookAt(donut.position.x, donut.position.y + 0.5, donut.position.z);
      c.fov = 65; c.updateProjectionMatrix();
      return true;
    }
    const sway = Math.sin(t * 0.25) * (camKey === 'wide' ? 3 : 1);
    c.position.copy(camPos); c.position.x += sway;
    if (shake > 0) { c.position.x += (Math.random() - 0.5) * shake * 0.8; c.position.y += (Math.random() - 0.5) * shake * 0.8; shake = Math.max(0, shake - dt * 1.6); }
    c.lookAt(camLook);
    c.fov = 60; c.updateProjectionMatrix();
    return true;
  });

  // ---------------------------------------------------------------- timeline
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const cycle = parseFloat(args.fxcycle) || 14;
  const events = [
    { at: 0.8, fn: () => { bus.emit('explosion', { position: V(6, 0.6, -8), radius: 7, force: 1, source: 'fxdev' }); barrels[0].visible = false; } },
    { at: 2.0, fn: () => fx.glass(V(-14, 1.4, 9), V(6, 1, 4)) },
    { at: 2.6, fn: () => bus.emit('prop:broken', { prop: null, car: null, position: V(2.6, 1, 12), material: 'wood', kind: 'crate', value: 10 }) },
    { at: 3.4, fn: () => bus.emit('ragdoll:impact', { ragdoll: { id: 'dummy' }, point: V(4, 0.6, 5), impulse: 280 }) },
    { at: 4.2, fn: () => bus.emit('prop:broken', { prop: null, car: null, position: V(-24, 0.5, 10), material: 'metal', kind: 'hydrant', value: 25 }) },
    { at: 5.0, fn: () => { bus.emit('explosion', { position: V(10, 0.6, -12), radius: 9, force: 1, source: 'fxdev' }); barrels[1].visible = false; } },
    { at: 5.6, fn: () => { bus.emit('explosion', { position: V(14, 0.6, -6), radius: 6, force: 1, source: 'fxdev' }); barrels[2].visible = false; } },
    { at: 6.5, fn: () => fx.confetti(V(-2, 2.5, 4)) },
    { at: 7.5, fn: () => bus.emit('prop:broken', { prop: null, car: null, position: V(-10, 0.8, 14), material: 'plastic', kind: 'bush', value: 5 }) },
    { at: 8.0, fn: () => bus.emit('prop:broken', { prop: null, car: null, position: V(-6, 0.8, 14), material: 'wood', kind: 'fruitstand', value: 5 }) },
    { at: 8.6, fn: () => bus.emit('prop:broken', { prop: null, car: null, position: V(-2, 0.8, 14), material: 'plastic', kind: 'trash', value: 5 }) },
    { at: 9.4, fn: () => { bus.emit('car:explode', { car: wreck, position: V(-2, 0.8, -11) }); } },
    { at: 11.0, fn: () => { bus.emit('explosion', { position: V(8, 0.6, -15), radius: 12, force: 1, source: 'fxdev' }); barrels[3].visible = false; } },
    // exercise the remaining bus paths on the donut car (impact + scrape, landing, ejection, part loss, damage, finish)
    { at: 1.5, fn: () => { const p = donut.position.clone(); p.y += 0.3; p.addScaledVector(donut.forward, 2.2); bus.emit('car:impact', { car: donut, other: null, otherKind: 'static', point: p, normal: donut.forward.clone().negate(), impulse: 30000, relSpeed: 18, material: 'concrete' }); scrapeT = 1.2; } },
    { at: 6.0, fn: () => bus.emit('car:land', { car: dirt, airTime: 1.2, impactSpeed: 11 }) },
    { at: 7.0, fn: () => bus.emit('driver:ejected', { car: smoker, ragdoll: null, velocity: V(0, 6, 12) }) },
    { at: 7.2, fn: () => { const o = new THREE.Object3D(); o.position.copy(smoker.position); bus.emit('car:part', { car: smoker, part: 'hood', object: o }); } },
    { at: 8.8, fn: () => bus.emit('car:damage', { car: donut, amount: 0.08, zone: 'front', health: 0.9 }) },
    { at: 12.0, fn: () => bus.emit('race:finish', { car: donut, time: 60 }) },
    { at: 12.6, fn: () => bus.emit('car:respawn', { car: smoker }) },
    // slow-mo crash cam moment around the wreck blast (post grade follows loop.timeScale automatically)
    { at: 9.3, fn: () => { if (ctx.game?.loop && !args.fxnoslowmo) ctx.game.loop.timeScale = 0.35; } },
    { at: 10.3, fn: () => { if (ctx.game?.loop) ctx.game.loop.timeScale = 1; } },
  ];
  events.sort((a, b) => a.at - b.at);
  let scrapeT = 0, nitroWas = false;
  let cycleT = 0, nextIdx = 0;
  let sparkAcc = 0;

  const mode = {
    def: { kind: 'dev' }, cars, ais: new Map(), localCar: null, localFinished: false,
    fixedUpdate(dt) {
      // donut car: full lock + throttle, handbrake bursts, periodic nitro
      const ph = (t % 6) / 6;
      donut.controls.throttle = 1; donut.controls.steer = 1; donut.controls.handbrake = ph > 0.1 && ph < 0.75;
      donut.controls.brake = 0; donut.controls.nitro = ph > 0.45 && ph < 0.8; donut.nitro = 1;
      dirt.controls.throttle = 1; dirt.controls.steer = -1; dirt.controls.handbrake = (t % 4) < 2.8; dirt.controls.brake = 0;
      wreck.controls.throttle = 0; wreck.controls.brake = 1; wreck.controls.handbrake = true;
      smoker.controls.throttle = 0; smoker.controls.brake = 1; smoker.controls.handbrake = true;
      nitroCar.controls.throttle = 0; nitroCar.controls.brake = 0; nitroCar.controls.handbrake = true; nitroCar.controls.nitro = (t % 3) < 2.2; nitroCar.nitro = 1;
      for (const c of cars.values()) c.fixedUpdate(dt);
      // keep the donut cars inside the lot
      for (const [c, x, z] of [[donut, -8, 4], [dirt, 24, 4]]) {
        if (Math.hypot(c.position.x - x, c.position.z - z) > 16 || c.position.y < -2) {
          c.reset(new THREE.Vector3(x, 1, z), c.quaternion);
        }
      }
    },
    postPhysics(dt) { for (const c of cars.values()) c.postPhysics(dt); },
    update(dt, alpha) {
      t += dt;
      scrapeT = Math.max(0, scrapeT - dt);
      donut.scraping = scrapeT > 0 ? 0.8 : 0;
      for (const c of cars.values()) c.update(dt, alpha);
      wreck.health = 0.02; wreck.wrecked = true; // keep burning
      if (nitroCar.nitroActive && !nitroWas) bus.emit('car:nitro', { car: nitroCar, active: true });
      nitroWas = nitroCar.nitroActive;
      env.update(dt, camera);
      // continuous grinder spark shower at the concrete block
      sparkAcc += dt;
      if ((t % 5) > 3.2 && sparkAcc > 0.05) {
        sparkAcc = 0;
        fx.sparks(V(-17 + Math.sin(t * 3) * 1.5, 1.0 + Math.random() * 0.4, -5.35), V(0, 0.3, 1), 0.7);
      }
      cycleT += dt;
      while (nextIdx < events.length && cycleT >= events[nextIdx].at) {
        try { events[nextIdx].fn(); } catch (e) { console.error('[fxdev] event failed', e); }
        nextIdx++;
      }
      if (cycleT >= cycle) {
        cycleT = 0; nextIdx = 0;
        for (const b of barrels) b.visible = true;
      }
    },
    getHudState() { return { kind: 'dev', countdown: 0, started: true, speedKmh: donut.speedKmh, nitro: donut.nitro, health: 1 }; },
    isOver() { return false; },
    dispose() {
      offShake();
      if (ctx.game?.loop) ctx.game.loop.timeScale = 1;
      ctx.cameraRig.setOverride(null);
      for (const c of cars.values()) { fx.detachCar(c); c.dispose(); }
      cars.clear();
      scene.remove(group);
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
      env.dispose();
    },
  };
  return mode;
}
