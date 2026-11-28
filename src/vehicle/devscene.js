// Dev/test scene for the VEHICLE module. Run with:
//   node_modules\electron\dist\electron.exe . --dev=vehicle [--car=vandal] [--autodrive] [--stats] [--shots=4,7,12 --shotPrefix=scratch/veh] --exitAfter=20 --timeout=60
// A bright handling test ground: asphalt pad with painted oval + grid, slalom cones, jump ramps, a concrete wall, crate stacks and
// parked target cars. Keyboard drives the car (W/S/A/D, Space handbrake, Shift nitro, R respawn, X explosion next to the car).
// --autodrive runs a scripted autopilot lap (launch -> nitro -> ramp jump -> handbrake drift -> slalom -> wall crash -> explosion).
// --stats logs vehicle telemetry every 0.5 s.  --dev-car-all spawns one of every car in a row (handling comparison).
import * as THREE from 'three';
import { createEnvironment } from '../world/environment.js';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { Car } from './Car.js';
import { CAR_SPECS, getSpec, CAR_COLORS } from './specs.js';
import { bus } from '../core/events.js';

const yawQ = (yaw) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

function makeAsphaltTexture() {
  const s = 256;
  const cv = document.createElement('canvas'); cv.width = cv.height = s;
  const g = cv.getContext('2d');
  g.fillStyle = '#6d7077'; g.fillRect(0, 0, s, s);
  const img = g.getImageData(0, 0, s, s);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 26;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n + 2;
  }
  g.putImageData(img, 0, 0);
  // faint grid lines every tile edge (tile = 10 m)
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.fillRect(0, 0, s, 3); g.fillRect(0, 0, 3, s);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeStripeTexture(a, b, n = 8) {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 32;
  const g = cv.getContext('2d');
  for (let i = 0; i < n; i++) { g.fillStyle = i % 2 ? b : a; g.beginPath(); const w = 128 / n; g.moveTo(i * w, 0); g.lineTo(i * w + w, 0); g.lineTo(i * w + w - 12, 32); g.lineTo(i * w - 12, 32); g.fill(); }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.NearestFilter;
  return tex;
}

export async function run(ctx, args) {
  const { scene, physics } = ctx;
  const env = createEnvironment(scene, { timeOfDay: 'day', quality: ctx.quality });
  const disposables = [];
  const track = (o) => { disposables.push(o); return o; };
  const group = new THREE.Group(); scene.add(group);
  const world = physics.world;
  const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());

  // ---------------------------------------------------------------- ground pad
  const tex = track(makeAsphaltTexture()); tex.repeat.set(60, 60);
  const padMat = track(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0 }));
  const pad = new THREE.Mesh(track(new THREE.PlaneGeometry(600, 600)), padMat);
  pad.rotation.x = -Math.PI / 2; pad.receiveShadow = true; group.add(pad);
  const grassMat = track(new THREE.MeshStandardMaterial({ color: 0x5fb83a, roughness: 1 }));
  const grass = new THREE.Mesh(track(new THREE.PlaneGeometry(3000, 3000)), grassMat);
  grass.rotation.x = -Math.PI / 2; grass.position.y = -0.02; group.add(grass);
  physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(300, 0.5, 300).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
    { kind: 'static', material: 'concrete', surface: 'asphalt' });
  physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(1500, 0.5, 1500).setTranslation(0, -0.52, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
    { kind: 'static', material: 'concrete', surface: 'grass' });

  // painted oval (visual) + start line
  const lineMat = track(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const yellowMat = track(new THREE.MeshBasicMaterial({ color: 0xffd21a }));
  for (const [rx, rz, mat] of [[95, 175, lineMat], [80, 160, yellowMat]]) {
    const pts = [];
    for (let i = 0; i <= 128; i++) { const a = (i / 128) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * rx, 0.03, Math.sin(a) * rz)); }
    const curve = new THREE.CatmullRomCurve3(pts, true);
    const tube = new THREE.Mesh(track(new THREE.TubeGeometry(curve, 256, 0.25, 3, true)), mat);
    tube.scale.y = 0.05; group.add(tube);
  }

  // ---------------------------------------------------------------- ramps (static kickers)
  const rampTop = track(makeStripeTexture('#ffd21a', '#1a1a1a', 8));
  const rampSide = track(new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.7 }));
  rampTop.repeat.set(1, 3);
  const rampMats = [rampSide, rampSide, track(new THREE.MeshStandardMaterial({ map: rampTop, roughness: 0.7 })), rampSide, rampSide, rampSide];
  const addRamp = (x, z, yaw, len, angleDeg, width) => {
    const th = THREE.MathUtils.degToRad(angleDeg);
    const ht = 0.6;
    const lc = len * Math.cos(th), h = len * Math.sin(th);
    const q = yawQ(yaw).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -th));
    const n = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const mid = new THREE.Vector3(0, h / 2, lc / 2).applyQuaternion(yawQ(yaw)).add(new THREE.Vector3(x, 0, z));
    const c = mid.clone().addScaledVector(n, -ht);
    physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(width / 2, ht, len / 2).setTranslation(c.x, c.y, c.z).setRotation(q).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
      { kind: 'static', material: 'metal', surface: 'asphalt' });
    const mesh = new THREE.Mesh(track(new THREE.BoxGeometry(width, ht * 2, len)), rampMats);
    mesh.position.copy(c); mesh.quaternion.copy(q); mesh.castShadow = true; mesh.receiveShadow = true;
    group.add(mesh);
    // support block under the lip so it reads as solid
    const sup = new THREE.Mesh(track(new THREE.BoxGeometry(width, h, 1.2)), rampMats[0]);
    sup.position.copy(new THREE.Vector3(0, h / 2, lc - 0.6).applyQuaternion(yawQ(yaw)).add(new THREE.Vector3(x, 0, z)));
    sup.quaternion.copy(yawQ(yaw)); sup.castShadow = true; group.add(sup);
  };
  addRamp(0, -40, 0, 13, 15, 9);          // main kicker on the start straight
  addRamp(-70, 60, Math.PI, 11, 20, 8);   // steep kicker (flips if you're careless)
  addRamp(70, -90, Math.PI / 2, 16, 11, 10);

  // ---------------------------------------------------------------- concrete wall
  const wallTex = track(makeStripeTexture('#e8e8e8', '#e8402a', 10)); wallTex.repeat.set(12, 1);
  const wallMat = track(new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.85 }));
  const wallTopMat = track(new THREE.MeshStandardMaterial({ color: 0xbfc3c8, roughness: 0.9 }));
  const addWall = (x, z, yaw, len, h = 2.6, t = 1.6) => {
    const q = yawQ(yaw);
    physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(len / 2, h / 2, t / 2).setTranslation(x, h / 2, z).setRotation(q).setFriction(0.3).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
      { kind: 'static', material: 'concrete' });
    const m = new THREE.Mesh(track(new THREE.BoxGeometry(len, h, t)), [wallMat, wallMat, wallTopMat, wallTopMat, wallMat, wallMat]);
    m.position.set(x, h / 2, z); m.quaternion.copy(q); m.castShadow = true; m.receiveShadow = true; group.add(m);
  };
  addWall(-30, 175, 0, 70);
  addWall(105, 30, Math.PI / 2, 60);

  // ---------------------------------------------------------------- dynamic props: cones + crates
  const props = [];
  const coneMat = track(new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.6 }));
  const coneGeo = track(new THREE.ConeGeometry(0.28, 0.75, 8)); coneGeo.translate(0, 0, 0);
  for (let i = 0; i < 12; i++) {
    const x = 40 + (i % 2 ? 2.5 : -2.5), z = -140 + i * 16;
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 0.38, z).setCanSleep(true));
    const col = world.createCollider(RAPIER.ColliderDesc.cone(0.375, 0.28).setMass(4).setFriction(0.8).setRestitution(0.3).setCollisionGroups(DEFAULT_GROUPS.prop), body);
    const mesh = new THREE.Mesh(coneGeo, coneMat); mesh.castShadow = true; group.add(mesh);
    const prop = { body, mesh, kind: 'cone' };
    physics.register(col, { kind: 'prop', ref: prop, material: 'plastic' });
    props.push(prop);
  }
  const crateMat = track(new THREE.MeshStandardMaterial({ color: 0xc8843e, roughness: 0.8 }));
  const crateGeo = track(new THREE.BoxGeometry(1.2, 1.2, 1.2));
  for (let s = 0; s < 2; s++) {
    for (let i = 0; i < 10; i++) {
      const row = i < 4 ? 0 : i < 7 ? 1 : i < 9 ? 2 : 3;
      const idx = i < 4 ? i : i < 7 ? i - 4 : i < 9 ? i - 7 : 0;
      const x = (s ? -45 : -15) + (idx - (3 - row) / 2) * 1.25, y = 0.6 + row * 1.2, z = 100;
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setCanSleep(true));
      const col = world.createCollider(RAPIER.ColliderDesc.cuboid(0.6, 0.6, 0.6).setMass(35).setFriction(0.7).setCollisionGroups(DEFAULT_GROUPS.prop), body);
      const mesh = new THREE.Mesh(crateGeo, crateMat); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh);
      const prop = { body, mesh, kind: 'crate' };
      physics.register(col, { kind: 'prop', ref: prop, material: 'wood' });
      props.push(prop);
    }
  }
  const syncProps = () => {
    for (const p of props) {
      const t = p.body.translation(), r = p.body.rotation();
      p.mesh.position.set(t.x, t.y, t.z); p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  };
  syncProps();

  // ---------------------------------------------------------------- cars
  const cars = new Map();
  const carId = typeof args.car === 'string' ? args.car : 'vandal';
  const startPos = new THREE.Vector3(0, 0.8, -150), startQ = yawQ(0);
  const local = new Car({ ctx, spec: getSpec(carId), id: 'local', name: 'You', color: '#e8402a', position: startPos, quaternion: startQ, isLocal: true });
  cars.set(local.id, local);
  const parked = [];
  const parkedDefs = args['dev-car-all']
    ? CAR_SPECS.map((s, i) => ({ id: s.id, x: -60 + i * 8, z: -120, yaw: 0 }))
    : [{ id: 'boxer', x: 12, z: 160, yaw: Math.PI / 2 }, { id: 'bug', x: -50, z: 160, yaw: -Math.PI / 2 }, { id: 'brute', x: 60, z: 120, yaw: 0.4 }];
  parkedDefs.forEach((p, i) => {
    const c = new Car({ ctx, spec: getSpec(p.id), id: 'parked' + i, name: p.id, color: CAR_COLORS[(i + 1) % CAR_COLORS.length], position: new THREE.Vector3(p.x, 0.8, p.z), quaternion: yawQ(p.yaw), isLocal: true });
    c.controls.handbrake = true;
    cars.set(c.id, c); parked.push(c);
  });
  for (const c of cars.values()) { try { ctx.audio.attachCar?.(c); } catch {} try { ctx.fx.attachCar?.(c); } catch {} }
  ctx.cameraRig.setTarget(local);

  // ---------------------------------------------------------------- telemetry + event log
  const subs = [];
  const log = (...a) => console.log('[veh]', ...a);
  if (args.stats) {
    subs.push(bus.on('car:impact', (e) => { if (e.car === local && !e.scrape) log(`impact ${e.otherKind}/${e.material} relSpeed=${e.relSpeed.toFixed(1)} imp=${e.impulse.toFixed(0)}`); }));
    subs.push(bus.on('car:damage', (e) => { if (e.amount > 0.01) log(`damage ${e.car.name} ${e.zone} -${(e.amount * 100).toFixed(1)}% -> ${(e.health * 100).toFixed(0)}%`); }));
    subs.push(bus.on('car:part', (e) => log(`part ${e.car.name} ${e.part} ${e.object ? 'mesh' : '(no mesh)'}`)));
    subs.push(bus.on('car:land', (e) => { if (e.car === local) log(`land air=${e.airTime.toFixed(2)}s impact=${e.impactSpeed.toFixed(1)}m/s`); }));
    subs.push(bus.on('car:wrecked', (e) => log(`WRECKED ${e.car.name}`)));
    subs.push(bus.on('car:explode', (e) => log(`EXPLODE ${e.car.name}`)));
    subs.push(bus.on('driver:ejected', (e) => log(`EJECTED ${e.car.name} v=${e.velocity.length().toFixed(1)}`)));
    subs.push(bus.on('car:shift', (e) => { if (e.car === local) log(`shift -> ${e.gear}`); }));
  }

  // ---------------------------------------------------------------- explosion helper
  const boom = (pos) => {
    try { ctx.fx.explosion?.(pos.clone(), 1); } catch {}
    bus.emit('explosion', { position: pos.clone(), radius: 10, force: 20, source: null });
    bus.emit('camera:shake', { intensity: 0.6, duration: 0.5 });
  };

  // ---------------------------------------------------------------- autopilot
  const WP = [
    { x: 0, z: -75, v: 30, nitro: true },
    { x: 0, z: 0, v: 36, nitro: true },
    { x: 0, z: 45, v: 32 },
    { x: 30, z: 95, v: 24, hb: 0.5 },
    { x: 75, z: 70, v: 24 },
    { x: 60, z: -20, v: 26 },
    { x: 40, z: -150, v: 24 },
    { x: -10, z: -170, v: 16 },
    { x: -40, z: -100, v: 28 },
    { x: -30, z: 60, v: 34, nitro: true },
    { x: -30, z: 200, v: 40, crash: true },
  ];
  const auto = { on: !!args.autodrive, i: 0, t: 0, phase: 'drive', wait: 0, boomT: 0 };
  const _to = new THREE.Vector3();
  const autopilot = (dt) => {
    const c = local.controls, car = local;
    auto.t += dt;
    if (auto.phase === 'crashed') {
      c.throttle = 0; c.brake = 1; c.steer = 0; c.nitro = false; c.handbrake = false;
      auto.wait += dt;
      if (auto.wait > 1.2 && !auto.boomed) { auto.boomed = true; boom(car.position.clone().addScaledVector(car.forward, -2).add(new THREE.Vector3(3, 0, 0))); }
      if (auto.wait > 5) { car.reset(startPos, startQ, { repair: true }); auto.i = 0; auto.phase = 'drive'; auto.wait = 0; auto.boomed = false; }
      return;
    }
    const wp = WP[auto.i];
    _to.set(wp.x - car.position.x, 0, wp.z - car.position.z);
    const dist = _to.length(); _to.multiplyScalar(1 / Math.max(dist, 1e-3));
    const f = car.forward;
    const fl = Math.hypot(f.x, f.z) || 1;
    const cross = (f.x * _to.z - f.z * _to.x) / fl, dot = (f.x * _to.x + f.z * _to.z) / fl;
    c.steer = THREE.MathUtils.clamp(cross * 2.2, -1, 1); if (dot < 0) c.steer = cross < 0 ? -1 : 1;
    const v = car.speed;
    const vt = wp.crash ? wp.v : wp.v * (0.45 + 0.55 * Math.max(0, dot));
    c.throttle = v < vt ? 1 : v < vt + 3 ? 0.3 : 0;
    c.brake = v > vt + 6 ? 0.8 : 0;
    c.nitro = !!wp.nitro && dot > 0.95;
    c.handbrake = !!wp.hb && Math.abs(cross) > (wp.hb || 0.5) && v > 12;
    if (dist < (wp.crash ? 4 : 12)) { auto.i++; }
    if (wp.crash && (car.speed < 3 && auto.t > 2 && dist < 40 || car.wrecked)) { auto.phase = 'crashed'; auto.wait = 0; }
    if (auto.i >= WP.length) { auto.phase = 'crashed'; auto.wait = 0; }
    if (car.needsRespawn) { car.reset(startPos, startQ, { repair: true }); auto.i = 0; }
  };

  let statT = 0, keyX = false;
  return {
    def: { kind: 'dev' }, cars, ais: new Map(), localCar: local, localFinished: false, track: null,
    fixedUpdate(dt) {
      if (auto.on) autopilot(dt);
      else {
        const inp = ctx.input.getDriveInput(dt);
        const c = local.controls;
        c.throttle = inp.throttle; c.brake = inp.brake; c.steer = inp.steer; c.handbrake = inp.handbrake; c.nitro = inp.nitro;
        if (inp.reset || local.needsRespawn) local.reset(local.needsRespawn ? startPos : local.position.clone().setY(local.position.y + 1.2), local.needsRespawn ? startQ : yawQ(Math.atan2(local.forward.x, local.forward.z)), { repair: local.wrecked });
        const x = ctx.input.keys?.has?.('KeyX');
        if (x && !keyX) boom(local.position.clone().add(new THREE.Vector3(3, 0, 2)));
        keyX = x;
        if (ctx.input.keys?.has?.('KeyE') && !local.driverEjected) local.ejectDriver(local.velocity.clone().addScaledVector(local.forward, 6).add(new THREE.Vector3(0, 8, 0)));
      }
      for (const p of parked) { p.controls.handbrake = true; p.controls.brake = 0; if (p.needsRespawn && !p.wrecked) p.reset(p.position.clone().setY(1.5), yawQ(0)); }
      for (const car of cars.values()) car.fixedUpdate(dt);
    },
    postPhysics(dt) { for (const car of cars.values()) car.postPhysics(dt); },
    update(dt, alpha) {
      for (const car of cars.values()) car.update(dt, alpha);
      syncProps();
      env.update(dt, ctx.camera);
      if (args.stats) {
        statT += dt;
        if (statT > 0.5) {
          statT = 0;
          const c = local, w = c.wheels;
          log(`v=${c.speedKmh.toFixed(0)}km/h g=${c.gear} rpm=${c.rpm.toFixed(0)} thr=${c.controls.throttle.toFixed(1)} st=${c.controls.steer.toFixed(2)} ` +
            `slipLat F=${((w[0].slipLat + w[1].slipLat) / 2).toFixed(1)} R=${((w[2].slipLat + w[3].slipLat) / 2).toFixed(1)} spinR=${((w[2].slipLong + w[3].slipLong) / 2).toFixed(1)} ` +
            `drift=${(c.driftAngle * 57.3).toFixed(0)}deg comp=${w.map((x) => x.compression.toFixed(2)).join('/')} air=${c.airborne ? 1 : 0} ` +
            `hp=${(c.health * 100).toFixed(0)} n=${(c.nitro * 100).toFixed(0)}${c.nitroActive ? '!' : ''} y=${c.position.y.toFixed(2)} up=${new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion).y.toFixed(2)}`);
        }
      }
    },
    getHudState() { const c = local; return { kind: 'dev', countdown: 0, started: true, speedKmh: c.speedKmh, rpm: c.rpm, maxRpm: c.maxRpm, gear: c.gear, nitro: c.nitro, health: c.health }; },
    isOver() { return false; },
    dispose() {
      for (const off of subs) off();
      for (const c of cars.values()) { try { ctx.audio.detachCar?.(c); } catch {} try { ctx.fx.detachCar?.(c); } catch {} c.dispose(); }
      cars.clear();
      scene.remove(group);
      for (const d of disposables) d.dispose?.();
      env.dispose();
    },
  };
}
