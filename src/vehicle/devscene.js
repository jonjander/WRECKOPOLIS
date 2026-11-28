// Dev/test scene for the VEHICLE module. Run with:
//   node_modules\electron\dist\electron.exe . --dev=vehicle [--car=vandal] [--autodrive] [--stats] [--shots=4,7,12 --shotPrefix=scratch/veh] --exitAfter=20 --timeout=60
// A bright handling test ground: asphalt pad with painted oval + grid, slalom cones, jump ramps, a concrete wall, crate stacks and
// parked target cars. Keyboard drives the car (W/S/A/D, Space handbrake, Ctrl nitro, R respawn, X explosion next to the car).
// --autodrive runs scripted autopilot routes (--route=N picks the first): 0 ramp jump + drift, 1 slalom + drift + wall, 2 straight
// nitro wall crash (ejection), 3 T-bone a parked van, 4 big air off the steep kicker, 5 skidpad (full lock at speed).
// Each ends with an explosion + respawn.
// --netghost adds a REMOTE proxy of your car fed by getNetState() 120 ms late (tests net smoothing + remote parts/ejection).
// --booms[=sec] periodic explosions beside the autopilot car; --closeup[=side|front|chase] trackside camera; --stack car-on-car;
// --dyno[=nitro|brake|slalom] all 8 cars on a 3 km strip (0-100, top speed, braking, high-speed lane-change stability).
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

  // ---------------------------------------------------------------- rumble-strip curbs (14 cm steps) — curb stability test
  const curbRed = track(new THREE.MeshStandardMaterial({ color: 0xe8402a, roughness: 0.7 }));
  const curbWhite = track(new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.7 }));
  const curbGeo = track(new THREE.BoxGeometry(1.4, 0.14, 2));
  for (let i = 0; i < 80; i++) {
    const z = -190 + i * 2;
    physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(0.7, 0.07, 1).setTranslation(32, 0.07, z).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
      { kind: 'static', material: 'concrete', surface: 'asphalt' });
    const m = new THREE.Mesh(curbGeo, i % 2 ? curbWhite : curbRed);
    m.position.set(32, 0.07, z); m.receiveShadow = true; group.add(m);
  }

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
  let local = new Car({ ctx, spec: getSpec(carId), id: 'local', name: 'You', color: '#e8402a', position: startPos, quaternion: startQ, isLocal: true });
  cars.set(local.id, local);
  const parked = [];
  const parkedDefs = args['dev-car-all']
    ? CAR_SPECS.map((s, i) => ({ id: s.id, x: -60 + i * 8, z: -120, yaw: 0 }))
    : [{ id: 'boxer', x: 12, z: 160, yaw: Math.PI / 2 }, { id: 'bug', x: -50, z: 160, yaw: -Math.PI / 2 }, { id: 'brute', x: 60, z: 120, yaw: 0.4 }];
  // --stack: drop a hatch onto the van's roof (wheels-on-cars + reaction forces test)
  if (args.stack) parkedDefs.push({ id: 'bug', x: 12, z: 160, yaw: Math.PI / 2, y: 3.6 });
  parkedDefs.forEach((p, i) => {
    const c = new Car({ ctx, spec: getSpec(p.id), id: 'parked' + i, name: p.id, color: CAR_COLORS[(i + 1) % CAR_COLORS.length], position: new THREE.Vector3(p.x, p.y || 0.8, p.z), quaternion: yawQ(p.yaw), isLocal: true });
    c.controls.handbrake = true;
    c._home = { pos: new THREE.Vector3(p.x, p.y || 0.8, p.z), quat: yawQ(p.yaw) };
    cars.set(c.id, c); parked.push(c);
  });
  // --netghost: a REMOTE proxy of the local car fed with its own getNetState() snapshots, 25 Hz, ~120 ms late, offset 6 m
  // to the side — exercises getNetState/applyNetTarget smoothing, remote part detachment and ejection visuals.
  let ghost = null;
  const ghostBuf = [];
  if (args.netghost) {
    ghost = new Car({ ctx, spec: local.spec, id: 'ghost', name: 'ghost', color: '#3fd1ff', position: startPos.clone().add(new THREE.Vector3(6, 0, 0)), quaternion: startQ, isLocal: false });
    cars.set(ghost.id, ghost);
  }
  // --dyno: every car on a 3 km asphalt strip, full throttle in a straight line (or --dyno=nitro); logs 0-100 time,
  // speeds at 5/10/20 s and top speed for each — balance check that all 8 cars are distinct and viable.
  const dyno = [];
  if (args.dyno) {
    physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(70, 0.5, 1600).setTranslation(0, -0.5, 1300).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
      { kind: 'static', material: 'concrete', surface: 'asphalt' });
    const strip = new THREE.Mesh(track(new THREE.PlaneGeometry(140, 3200)), padMat);
    strip.rotation.x = -Math.PI / 2; strip.position.set(0, 0.005, 1300); strip.receiveShadow = true; group.add(strip);
    for (const p of parked) { cars.delete(p.id); p.dispose(); }
    parked.length = 0;
    cars.delete(local.id); local.dispose();
    CAR_SPECS.forEach((s, i) => {
      const x = -56 + i * 16;
      const car = new Car({ ctx, spec: s, id: 'dyno' + i, name: s.id, color: CAR_COLORS[i % CAR_COLORS.length], position: new THREE.Vector3(x, 0.8, 200), quaternion: startQ, isLocal: true });
      cars.set(car.id, car);
      dyno.push({ car, x, t100: 0, v5: 0, v10: 0, v20: 0, vmax: 0, t: 0 });
    });
    local = dyno[0].car;
  }
  const camCar = local;
  for (const c of cars.values()) { try { ctx.audio.attachCar?.(c); } catch {} try { ctx.fx.attachCar?.(c); } catch {} }
  ctx.cameraRig.setTarget(camCar);
  // --closeup[=side|front|chase]: low trackside camera that follows the car (suspension/roll/damage visuals); follows the
  // ejected ragdoll while it flies
  if (args.closeup) {
    const mode = typeof args.closeup === 'string' ? args.closeup : 'side';
    const camPos = new THREE.Vector3(), look = new THREE.Vector3(), off = new THREE.Vector3();
    let init = false;
    ctx.cameraRig.setOverride((cam, dt) => {
      const car = local;
      const tgt = car.ragdoll ? car.ragdoll.position : car.position;
      const f = car.forward;
      if (mode === 'front') off.set(f.x * 7, 1.4, f.z * 7).add(new THREE.Vector3(-f.z * 2.5, 0, f.x * 2.5));
      else if (mode === 'chase') off.set(-f.x * 6, 2.2, -f.z * 6);
      else off.set(-f.z * 7 + f.x * 1.5, 1.6, f.x * 7 + f.z * 1.5); // car's right side
      const desired = look.copy(tgt).add(off);
      if (!init) { camPos.copy(desired); init = true; }
      camPos.lerp(desired, 1 - Math.exp(-dt * 6));
      cam.position.copy(camPos);
      cam.lookAt(tgt.x, tgt.y + 0.4, tgt.z);
      cam.fov = 55; cam.updateProjectionMatrix();
      return true;
    });
  }
  const kmh0 = (c) => c.speedKmh;
  const dynoStep = (dt) => {
    for (const d of dyno) {
      const c = d.car, k = c.controls;
      d.t += dt;
      const head = Math.atan2(c.forward.x, c.forward.z);
      const braking = args.dyno === 'brake' && d.t > 14;
      k.throttle = braking ? 0 : 1; k.brake = braking ? 1 : 0; k.handbrake = false; k.nitro = args.dyno === 'nitro' && c.nitro > 0;
      if (braking) {
        if (!d.b0 && c.speedKmh <= 100) d.b0 = c.position.clone();
        if (d.b0 && !d.bDist && c.speedKmh < 1) d.bDist = c.position.distanceTo(d.b0);
      }
      k.steer = THREE.MathUtils.clamp(head * 3 + (c.position.x - d.x) * 0.05, -1, 1); // +X is the car's left
      // --dyno=slalom: keyboard-style full-lock lane changes at top speed (high-speed stability check)
      if (args.dyno === 'slalom' && d.t > 16) {
        k.steer = Math.sin((d.t - 16) * 2.2) > 0 ? 1 : -1;
        d.maxDrift = Math.max(d.maxDrift || 0, Math.abs(c.driftAngle));
        d.minUp = Math.min(d.minUp ?? 1, new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion).y);
        if (!d.slalomV) d.slalomV = kmh0(c);
      }
      const kmh = c.speedKmh;
      if (!d.t100 && kmh >= 100) d.t100 = d.t;
      if (d.t <= 5) d.v5 = kmh; if (d.t <= 10) d.v10 = kmh; if (d.t <= 20) d.v20 = kmh;
      d.vmax = Math.max(d.vmax, kmh);
    }
    if (dyno.length && !dyno.reported && dyno[0].t > (parseFloat(args.dynoTime) || 38)) {
      dyno.reported = true;
      for (const d of dyno) log(`DYNO ${d.car.spec.id.padEnd(9)} 0-100=${d.t100 ? d.t100.toFixed(1) + 's' : '--'} v5=${d.v5.toFixed(0)} v10=${d.v10.toFixed(0)} v20=${d.v20.toFixed(0)} vmax=${d.vmax.toFixed(0)} target=${d.car.tune.topSpeed} gear=${d.car.gear} hp=${(d.car.health * 100).toFixed(0)}${d.bDist ? ' brake100=' + d.bDist.toFixed(1) + 'm' : ''}${d.slalomV ? ` slalom@${d.slalomV.toFixed(0)}: maxDrift=${(d.maxDrift * 57.3).toFixed(0)}deg minUp=${d.minUp.toFixed(2)}` : ''}`);
    }
  };

  // ---------------------------------------------------------------- telemetry + event log
  const subs = [];
  const log = (...a) => console.log('[veh]', ...a);
  Car.debug = !!args.stats;
  if (args.stats) {
    subs.push(bus.on('car:impact', (e) => { if (e.car === local && !e.scrape) log(`impact ${e.otherKind}/${e.material} relSpeed=${e.relSpeed.toFixed(1)} imp=${e.impulse.toFixed(0)}`); }));
    subs.push(bus.on('car:damage', (e) => { if (e.amount > 0.01) log(`damage ${e.car.name} ${e.zone} -${(e.amount * 100).toFixed(1)}% -> ${(e.health * 100).toFixed(0)}%`); }));
    subs.push(bus.on('car:part', (e) => log(`part ${e.car.name} ${e.part} ${e.object ? 'mesh' : '(no mesh)'}`)));
    subs.push(bus.on('car:land', (e) => { if (e.car === local) log(`land air=${e.airTime.toFixed(2)}s impact=${e.impactSpeed.toFixed(1)}m/s pitch=${(e.pitch * 57.3).toFixed(0)} roll=${(e.roll * 57.3).toFixed(0)} yaw=${(e.yaw * 57.3).toFixed(0)} flips=${e.flips} rolls=${e.rolls} spins=${e.spins} clean=${e.clean}`); }));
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
  // route A: launch + nitro -> ramp jump -> handbrake drift -> T-bone the parked van
  // route B: slalom through the cones -> drift -> full-nitro run into the concrete wall (driver ejection)
  const ROUTES = [
    { start: new THREE.Vector3(0, 0.8, -150), yaw: 0, wp: [
      { x: 0, z: -75, v: 30, nitro: true },
      { x: 0, z: 0, v: 36, nitro: true },
      { x: 0, z: 45, v: 32 },
      { x: 30, z: 95, v: 24, hb: 0.5 },
      { x: 14, z: 128, v: 26 },
      { x: 12, z: 166, v: 30, crash: true },
    ] },
    { start: new THREE.Vector3(40, 0.8, -175), yaw: 0, wp: [
      { x: 42, z: -140, v: 18 }, { x: 38, z: -124, v: 18 }, { x: 42, z: -108, v: 18 }, { x: 38, z: -92, v: 18 }, { x: 42, z: -76, v: 20 },
      { x: 20, z: -20, v: 26, hb: 0.45 },
      { x: -30, z: 20, v: 30, hb: 0.45 },
      { x: -30, z: 60, v: 40, nitro: true },
      { x: -30, z: 200, v: 45, nitro: true, crash: true },
    ] },
    // route 2: straight nitro run into the concrete wall (ejection / heavy damage test)
    { start: new THREE.Vector3(-30, 0.8, -160), yaw: 0, wp: [{ x: -30, z: 220, v: 60, nitro: true, crash: true }] },
    // route 3: T-bone the parked van at ~110 km/h (car-vs-car mass-ratio damage test)
    { start: new THREE.Vector3(12, 0.8, 10), yaw: 0, wp: [{ x: 12, z: 160, v: 34, nitro: true, crash: true }] },
    // route 4: big air off the steep 20° kicker with nitro, then a hard landing
    { start: new THREE.Vector3(-70, 0.8, 230), yaw: Math.PI, wp: [{ x: -70, z: 60, v: 45, nitro: true }, { x: -70, z: -60, v: 40 }, { x: -70, z: -170, v: 20, crash: true }] },
    // route 5: skidpad script — keyboard-style full lock at speed, then flick the other way (spin-out resistance test)
    { start: new THREE.Vector3(-150, 0.8, -200), yaw: 0, script: [
      { t: 6, steer: 0, thr: 1 }, { t: 9.5, steer: 1, thr: 1 }, { t: 11.5, steer: -1, thr: 1 }, { t: 13, steer: 0, thr: 1 },
      { t: 15, steer: 1, thr: 1, hb: true }, { t: 15.6, steer: 1, thr: 1 }, { t: 18, steer: 0, thr: 0.5 }, { t: 99, steer: 0, thr: 0, brk: 1 },
    ] },
    // route 6: left wheels riding the rumble-strip curb at speed, then zig-zagging across it (no flips on curbs)
    { start: new THREE.Vector3(32.4, 0.8, -215), yaw: 0, wp: [
      { x: 32.4, z: -120, v: 36 }, { x: 31.8, z: -90, v: 36 }, { x: 36, z: -75, v: 30 }, { x: 28, z: -60, v: 30 }, { x: 36, z: -45, v: 30 }, { x: 28, z: -30, v: 30 },
      { x: 32, z: 40, v: 20, crash: true },
    ] },
  ];
  let route = args.route ? (parseInt(args.route, 10) || 0) % ROUTES.length : 0;
  let WP = ROUTES[route].wp;
  const auto = { on: !!args.autodrive, i: 0, t: 0, phase: 'drive', wait: 0, boomT: 0 };
  if (auto.on) local.reset(ROUTES[route].start, yawQ(ROUTES[route].yaw), { repair: true });
  const _to = new THREE.Vector3();
  const autopilot = (dt) => {
    const c = local.controls, car = local;
    auto.t += dt;
    // --booms[=sec]: periodic blast a few metres beside the car while driving (explosion response test)
    if (args.booms) {
      auto.boomT += dt;
      const every = parseFloat(args.booms) > 0 ? parseFloat(args.booms) : 6;
      if (auto.boomT > every) { auto.boomT = 0; boom(car.position.clone().addScaledVector(car.forward, 4).add(new THREE.Vector3(car.forward.z * 4, 0, -car.forward.x * 4))); }
    }
    if (auto.phase === 'crashed') {
      c.throttle = 0; c.brake = 1; c.steer = 0; c.nitro = false; c.handbrake = false;
      auto.wait += dt;
      if (auto.wait > 1.2 && !auto.boomed) { auto.boomed = true; boom(car.position.clone().addScaledVector(car.forward, -2).add(new THREE.Vector3(3, 0, 0))); }
      if (auto.wait > 5) {
        route = (route + 1) % ROUTES.length; WP = ROUTES[route].wp;
        car.reset(ROUTES[route].start, yawQ(ROUTES[route].yaw), { repair: true });
        for (const p of parked) if (p.wrecked || p.health < 0.5) p.reset(p._home.pos, p._home.quat, { repair: true });
        auto.i = 0; auto.phase = 'drive'; auto.wait = 0; auto.boomed = false; auto.t = 0;
      }
      return;
    }
    const sc = ROUTES[route].script;
    if (sc) {
      const s = sc.find((x) => auto.t < x.t) || sc[sc.length - 1];
      c.steer = s.steer; c.throttle = s.thr; c.brake = s.brk || 0; c.handbrake = !!s.hb; c.nitro = false;
      if (auto.t > 22) { auto.phase = 'crashed'; auto.wait = 0; }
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
    if (!wp.crash && dist < 12) auto.i++;
    if (wp.crash) { if (dist < 70) auto.crashT = (auto.crashT || 0) + dt; if ((car.speed < 3 && auto.crashT > 1.5) || car.wrecked || auto.crashT > 9) { auto.phase = 'crashed'; auto.wait = 0; auto.crashT = 0; } }
    if (auto.i >= WP.length) { auto.phase = 'crashed'; auto.wait = 0; }
    if (car.needsRespawn) { car.reset(ROUTES[route].start, yawQ(ROUTES[route].yaw), { repair: true }); auto.i = 0; auto.t = 0; }
  };

  let statT = 0, keyX = false, netT = 0, simT = 0;
  return {
    def: { kind: 'dev' }, cars, ais: new Map(), localCar: local, localFinished: false, track: null,
    fixedUpdate(dt) {
      if (dyno.length) dynoStep(dt);
      else if (auto.on) autopilot(dt);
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
      if (ghost) {
        netT += dt;
        if (netT >= 0.04) { netT = 0; const s = JSON.parse(JSON.stringify(local.getNetState())); s.p[0] += 6; ghostBuf.push({ at: simT, s }); }
        simT += dt;
        while (ghostBuf.length > 1 && ghostBuf[1].at <= simT - 0.12) ghostBuf.shift();
        if (ghostBuf.length) ghost.applyNetTarget(ghostBuf[0].s);
      }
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
          if (args.stack) { const s = parked[parked.length - 1]; log(`stack y=${s.position.y.toFixed(2)} contacts=${s.wheels.map((x) => (x.contact ? (x.ud?.kind || '?')[0] : '-')).join('')} comp=${s.wheels.map((x) => x.compression.toFixed(2)).join('/')} vanY=${parked[0].position.y.toFixed(2)} vanComp=${parked[0].wheels.map((x) => x.compression.toFixed(2)).join('/')}`); }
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
      Car.debug = false;
      if (args.closeup) ctx.cameraRig.setOverride(null);
      for (const off of subs) off();
      for (const c of cars.values()) { try { ctx.audio.detachCar?.(c); } catch {} try { ctx.fx.detachCar?.(c); } catch {} c.dispose(); }
      cars.clear();
      scene.remove(group);
      for (const d of disposables) d.dispose?.();
      env.dispose();
    },
  };
}
