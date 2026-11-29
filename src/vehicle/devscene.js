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
// Handling measurements (FIX-HANDLING), all 8 cars at once, one line per car in the log:
//   --dyno=turn [--turnV=60,100,150]  hold speed, then a keyboard step steer (through input.js smoothing): time to 20° of
//                                     heading, yaw rate after 1 s, steady radius, max slide angle, spins
//   --dyno=nitroturn [--turnV=100]    same, but full throttle + nitro through the turn (stability / steerability on boost)
//   --dyno=props                      100 km/h coast (no steering) through fence line / cone row / barrels / lamp post /
//                                     hydrant+mailbox / bench+trash / tyres+crate+pallets / fruit stand / planter; speed loss
//                                     (net of a clean coast) and heading/lateral deviation per zone. --propsTwoWay = old physics
//   --kbdOld                          old keyboard steering rates (4.5 / 9 / 7) for before/after comparisons
import * as THREE from 'three';
import { createEnvironment } from '../world/environment.js';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { Car } from './Car.js';
import { CAR_SPECS, getSpec, CAR_COLORS } from './specs.js';
import { bus } from '../core/events.js';
import { smoothKeySteer, KBD_STEER_RATES } from '../core/input.js';
import { PropSystem } from '../world/props.js';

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
  const hd = setupHandlingDyno(ctx, args, { world, fixed, cars, parked, local, log: (...a) => console.log('[veh]', ...a) });
  if (hd) local = hd.local;
  if (args.dyno && !hd) {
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
      if (hd) hd.step(dt);
      else if (dyno.length) dynoStep(dt);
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
    postPhysics(dt) { for (const car of cars.values()) car.postPhysics(dt); if (hd) hd.post(dt); },
    update(dt, alpha) {
      for (const car of cars.values()) car.update(dt, alpha);
      if (hd) hd.update(dt);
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
      if (hd) hd.dispose();
      scene.remove(group);
      for (const d of disposables) d.dispose?.();
      env.dispose();
    },
  };
}

// ------------------------------------------------------------------------------------------------------------------
// CCD tunnel test (FIX-DERBY, soft vs full CCD): --dyno=tunnel [--ccd=full|<m>] [--car=id]
// Cars launched at 250 / 320 / 400 km/h (set velocity, full throttle) into: a 0.6 m and a 1.2 m static box wall, a zero-thickness
// trimesh wall, a 21° trimesh ramp flank (like the derby ramps), a 1400 kg dynamic tire barrier, and a landing on a trimesh
// floor (vertical speed = half the horizontal speed). Logs one line per lane: THROUGH = the car ended up beyond / below.
function setupTunnelDyno(ctx, args, { world, fixed, cars, parked, local, log }) {
  const { physics } = ctx;
  physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(1500, 0.5, 1500).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
    { kind: 'static', material: 'concrete', surface: 'asphalt' });
  for (const p of parked) { cars.delete(p.id); p.dispose(); }
  parked.length = 0;
  cars.delete(local.id); local.dispose();
  const tri = (pts, idx, material = 'concrete', surface) => physics.register(world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(pts), new Uint32Array(idx)).setFriction(0.6).setCollisionGroups(DEFAULT_GROUPS.static), fixed), { kind: 'static', material, surface });
  const box = (x, y, z, hx, hy, hz) => physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.35).setCollisionGroups(DEFAULT_GROUPS.static), fixed), { kind: 'static', material: 'concrete' });
  const OBST = typeof args.tunnelObst === 'string' ? args.tunnelObst.split(',') : ['box0.6', 'box1.2', 'triWall', 'flank21', 'barrier', 'landTri'];
  const SPEEDS = typeof args.tunnelV === 'string' || typeof args.tunnelV === 'number' ? String(args.tunnelV).split(',').map(Number) : [250, 320, 400];
  const spec = getSpec(typeof args.car === 'string' ? args.car : 'vandal');
  const W = 25; // obstacle plane z (cars start at z = 0)
  const lanes = [];
  let k = 0;
  for (const ob of OBST) for (const v of SPEEDS) {
    const x = -1200 + k++ * 70;
    const L = { ob, v, x, through: false, minRel: Infinity, maxZ: -Infinity, peakKmh: 0, t: 0, started: false };
    if (ob === 'box0.6') box(x, 1.5, W + 0.3, 12, 1.5, 0.3);
    else if (ob === 'box1.2') box(x, 1.5, W + 0.6, 12, 1.5, 0.6);
    else if (ob === 'triWall') tri([x - 12, 0, W, x + 12, 0, W, x + 12, 3, W, x - 12, 3, W], [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2]);
    else if (ob.startsWith('slope')) { const ang = parseFloat(ob.slice(5)) || 27; const run = 2 / Math.tan(ang * Math.PI / 180); const h = 2; void run; tri([x - 12, 0, W, x + 12, 0, W, x + 12, h, W + run, x - 12, h, W + run], [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2], 'wood', 'metal'); box(x, h / 2, W + run + 5, 12, h / 2, 5); L.top = h; L.run = run; }
    else if (ob === 'flank21') { const h = Math.tan(21 * Math.PI / 180) * 12; tri([x - 12, 0, W, x + 12, 0, W, x + 12, h, W + 12, x - 12, h, W + 12], [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2], 'wood', 'metal'); L.slope = Math.tan(21 * Math.PI / 180); }
    else if (ob === 'landTri') tri([x - 15, 0.02, -10, x + 15, 0.02, -10, x + 15, 0.02, 120, x - 15, 0.02, 120], [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2], 'concrete', 'dirt');
    else if (ob === 'barrier') {
      const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 0.36, W + 0.42).setLinearDamping(0.4).setAngularDamping(0.8));
      const c = world.createCollider(RAPIER.ColliderDesc.cuboid(1.3, 0.32, 0.42).setMass(1400).setFriction(0.9).setRestitution(0.15).setCollisionGroups(DEFAULT_GROUPS.prop), b);
      L.prop = { kind: 'tirewall', type: { mass: 1400 }, barrier: true, hardness: 0.8, body: b };
      physics.register(c, { kind: 'prop', ref: L.prop, material: 'rubber' });
    }
    const y0 = ob === 'landTri' ? 25 : 0.8;
    L.car = new Car({ ctx, spec, id: 'tn' + k, name: `${ob}@${v}`, color: CAR_COLORS[k % CAR_COLORS.length], position: new THREE.Vector3(x, y0, ob.startsWith('slope') ? W - 6 - v / 10 : 0), quaternion: yawQ(0), isLocal: true });
    cars.set(L.car.id, L.car);
    lanes.push(L);
  }
  let T = 0, reported = false;
  const step = (dt) => {
    T += dt;
    for (const L of lanes) {
      const c = L.car, kc = c.controls;
      kc.throttle = 1; kc.brake = 0; kc.steer = 0; kc.handbrake = false; kc.nitro = false;
      if (!L.started && T > 0.6 && L.ob.startsWith('slope')) { L.started = true; }
      if (!L.started && T > 0.6) {
        L.started = true;
        const vz = L.v / 3.6;
        c.body.setLinvel({ x: 0, y: L.ob === 'landTri' ? -vz * 0.5 : 0, z: L.ob === 'landTri' ? vz : vz }, true);
      }
      if (!L.started) continue;
      L.t += dt;
      const p = c.body.translation();
      L.peakKmh = Math.max(L.peakKmh, c.speedKmh);
      L.maxZ = Math.max(L.maxZ, p.z);
      if (L.ob === 'box0.6' && p.z > W + 0.6 + 1.5) L.through = true;
      if (L.ob === 'box1.2' && p.z > W + 1.2 + 1.5) L.through = true;
      if (L.ob === 'triWall' && p.z > W + 1.5) L.through = true;
      if (L.ob === 'flank21' && p.z > W + 1 && p.z < W + 11) { const rel = p.y - (p.z - W) * L.slope; L.minRel = Math.min(L.minRel, rel); if (rel < -0.6) L.through = true; }
      if (L.ob === 'barrier') { const bt = L.prop.body.translation(); if (p.z > bt.z + 1.6 && Math.abs(p.x - bt.x) < 1.2) L.through = true; L.bz = bt.z; }
      if (L.ob.startsWith('slope')) { L.minRel = Math.min(L.minRel, -p.y); if (p.y > L.top + 0.2 && p.z > W + L.run) L.onTop = true; L.through = !L.onTop; }
      if (L.ob === 'landTri') { L.minRel = Math.min(L.minRel, p.y); if (p.y < -0.6) L.through = true; }
    }
    if (!reported && T > 4.5) {
      reported = true;
      for (const L of lanes) log(`TUNNEL ${L.ob.padEnd(8)} @${L.v}km/h ${L.through ? 'THROUGH' : 'held  '} peak=${L.peakKmh.toFixed(0)}km/h maxZ=${L.maxZ.toFixed(1)} (wall at ${W})${Number.isFinite(L.minRel) ? ' minRel=' + L.minRel.toFixed(2) : ''}${L.bz !== undefined ? ' barrierZ=' + L.bz.toFixed(1) : ''} hp=${(L.car.health * 100).toFixed(0)}`);
      log(`TUNNEL-SUM ccd=${args.ccd ?? 'default'} through=${lanes.filter((L) => L.through).length}/${lanes.length}`);
    }
  };
  return { local: lanes[0].car, step, post() {}, update() {}, dispose() {} };
}

// ------------------------------------------------------------------------------------------------------------------
// Derby manoeuvring dyno (FIX-DERBY): --dyno=derbyturn [--surface=dirt|asphalt] [--derby]  (--derby = derby handling, ctx.derby)
// Every car runs 6 tests at once on a flat slab (default: dirt = the Scrapbowl floor), keyboard steering through input.js:
//   c20 / c35 / c50  full lock at a held 20 / 35 / 50 km/h: time to 90°, yaw rate after 1 s, radius (1.5-4 s), max slide, spins
//   hb               40 km/h, then full lock + handbrake 0.8 s (throttle off), then half throttle: time to 90° / 180°, speed and
//                    sideways offset (= turn diameter) at 180°
//   st               from standstill: full throttle + full lock: time to 90° / 180°, diameter
//   rv               from standstill: hold brake (reverse) + full lock: time to 90°, radius, top reverse speed
// FIX-DERBY2 ("too slippery, more speed"):
//   acc              from standstill, full throttle straight: time to 50 / 80 / 100 km/h, speed after 60 m / 120 m, after 8 s
//   sl               50 km/h, then FULL THROTTLE + full lock for 1.2 s, then wheel straight (throttle stays on): peak slide,
//                    average slide while turning, recovery time (|slide| < 3° and yaw rate < 8°/s for 0.2 s)
//   ft               30 km/h, then full throttle + full lock for 4 s (what derby drivers do): avg/max slide, radius, spins
//   (c20/c35/c50 also report the average slide 1.5-4 s and the lateral acceleration v²/R in g)
function setupDerbyTurnDyno(ctx, args, { world, fixed, cars, parked, local, log }) {
  const { physics } = ctx;
  if (args.derby) ctx.derby = true;
  const surface = typeof args.surface === 'string' ? args.surface : 'dirt';
  physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(1500, 0.5, 1500).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
    { kind: 'static', material: 'concrete', surface });
  for (const p of parked) { cars.delete(p.id); p.dispose(); }
  parked.length = 0;
  cars.delete(local.id); local.dispose();
  const D = 180 / Math.PI;
  const headOf = (c) => Math.atan2(c.forward.x, c.forward.z);
  const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  const TESTS = ['c20', 'c35', 'c50', 'hb', 'st', 'rv', 'acc', 'sl', 'ft'];
  const only = typeof args.tests === 'string' ? args.tests.split(',') : TESTS;
  const DUR = { acc: 9, sl: 4.5, ft: 4 };
  const entries = [];
  let k = 0;
  for (const test of TESTS) {
    if (!only.includes(test)) continue;
    CAR_SPECS.forEach((s, i) => {
      if (typeof args.car === 'string' && args.car !== s.id) return;
      const x = -1400 + (k % 40) * 70, z = -1200 + Math.floor(k / 40) * 400; k++;
      const car = new Car({ ctx, spec: s, id: 'dt' + k, name: s.id, color: CAR_COLORS[i % CAR_COLORS.length], position: new THREE.Vector3(x, 0.8, z), quaternion: yawQ(0), isLocal: true });
      cars.set(car.id, car);
      const vT = test === 'c20' ? 20 : test === 'c35' ? 35 : test === 'c50' ? 50 : test === 'hb' ? 40 : test === 'sl' ? 50 : test === 'ft' ? 30 : 0;
      entries.push({ car, test, x, vT: vT / 3.6, vKmh: vT, phase: vT > 0 ? 'accel' : 'settle', t: 0, hold: 0, sm: 0 });
    });
  }
  const speedCtl = (c, vT) => {
    const v = c.speed;
    c.controls.throttle = v < vT - 1.5 ? 1 : Math.max(0, Math.min(1, 0.35 + (vT - v) * 0.4));
    c.controls.brake = v > vT + 3 ? 0.6 : 0;
  };
  let T = 0, reported = false;
  const step = (dt) => {
    T += dt;
    for (const e of entries) {
      const c = e.car, kc = c.controls;
      e.t += dt; kc.handbrake = false; kc.nitro = false;
      if (e.phase === 'settle') { kc.throttle = 0; kc.brake = 0; kc.steer = 0; if (e.t > 1.5) e.phase = 'start'; }
      if (e.phase === 'accel') {
        speedCtl(c, e.vT); kc.steer = THREE.MathUtils.clamp(headOf(c) * 3 + (c.position.x - e.x) * 0.05, -1, 1);
        if (Math.abs(c.speed - e.vT) < 0.6) e.hold += dt; else e.hold = 0;
        if (e.hold > 1.0 || e.t > 20) e.phase = 'start';
      }
      if (e.phase === 'start') {
        e.phase = 'turn'; e.t0 = e.t; e.h0 = headOf(c); e.prevH = e.h0; e.dh = 0; e.p0 = c.position.clone();
        e.f0 = c.forward.clone().setY(0).normalize(); e.maxB = 0; e.rs = 0; e.vs = 0; e.n = 0; e.sm = 0; e.vMin = 0;
        e.bs = 0; e.bn = 0; e.calmT = 0;
      }
      if (e.phase !== 'turn') { if (e.phase === 'done') { kc.throttle = 0; kc.brake = 1; kc.steer = 0; } continue; }
      const tt = e.t - e.t0;
      const steerT = e.test === 'acc' ? 0 : e.test === 'sl' && tt >= 1.2 ? 0 : 1;
      e.sm = smoothKeySteer(e.sm, steerT, dt); kc.steer = e.test === 'acc' ? THREE.MathUtils.clamp(headOf(c) * 3 + (c.position.x - e.x) * 0.05, -1, 1) : e.sm;
      if (e.test === 'acc' || e.test === 'sl' || e.test === 'ft') { kc.throttle = 1; kc.brake = 0; }
      if (e.test === 'acc') {
        const v = c.speedKmh, d = Math.hypot(c.position.x - e.p0.x, c.position.z - e.p0.z);
        if (!e.t50 && v >= 50) e.t50 = tt; if (!e.t80 && v >= 80) e.t80 = tt; if (!e.t100 && v >= 100) e.t100 = tt;
        if (!e.v60 && d >= 60) e.v60 = v; if (!e.v120 && d >= 120) e.v120 = v; if (!e.v8 && tt >= 8) e.v8 = v;
      }
      if (e.test === 'sl') {
        const b = Math.abs(c.driftAngle), yr = Math.abs(c.angularVelocity.y);
        if (tt < 1.2) { e.bs += b; e.bn++; }
        else if (e.tRec === undefined) {
          if (b < 0.052 && yr < 0.14) e.calmT += dt; else e.calmT = 0;
          if (e.calmT >= 0.2) e.tRec = tt - 1.2 - 0.2;
        }
      }
      if (e.test === 'hb') { kc.throttle = tt < 0.8 ? 0 : 0.5; kc.brake = 0; kc.handbrake = tt < 0.8; }
      else if (e.test === 'st') { kc.throttle = 1; kc.brake = 0; }
      else if (e.test === 'rv') { kc.throttle = 0; kc.brake = 1; }
      else if (e.test[0] === 'c') speedCtl(c, e.vT);
      const h = headOf(c); e.dh += wrap(h - e.prevH); e.prevH = h;
      const adh = Math.abs(e.dh);
      if (!e.t90 && adh >= Math.PI / 2) e.t90 = tt;
      if (!e.t180 && adh >= Math.PI) {
        e.t180 = tt; e.v180 = c.speedKmh;
        const d = c.position.clone().sub(e.p0); d.y = 0;
        e.diam = Math.abs(d.x * e.f0.z - d.z * e.f0.x); // sideways offset relative to the start heading
      }
      if (!e.r1 && tt >= 1) e.r1 = Math.abs(c.angularVelocity.y);
      e.maxB = Math.max(e.maxB, Math.abs(c.driftAngle));
      e.vMin = Math.min(e.vMin, c.speed);
      if (tt >= 1.5 && tt < 4) { e.rs += Math.abs(c.angularVelocity.y); e.vs += Math.abs(c.speed); e.n++; if (e.test !== 'sl') { e.bs += Math.abs(c.driftAngle); e.bn++; } }
      if ((e.test[0] === 'c' || e.test === 'ft' || e.test === 'sl') && Math.abs(c.driftAngle) > 1.2) e.spun = true;
      if (e.test === 'hb' && tt < 3 && adh > 1.75 * Math.PI) e.spun = true; // past 315° in 3 s = lost it
      if (tt >= (DUR[e.test] || 5)) { e.phase = 'done'; e.adh = adh; }
    }
    if (!reported && (entries.every((e) => e.phase === 'done') || T > 38)) {
      reported = true;
      const f = (x, d = 2) => (x ? x.toFixed(d) : '--');
      const GG = 9.81 * 1.25;
      const avgB = (e) => (e.bn ? e.bs / e.bn * D : 0);
      const latG = (e) => { const v = e.n ? e.vs / e.n : 0, r = e.n ? e.rs / e.n : 0; return r > 0.01 ? v * r / GG : 0; };
      for (const e of entries) {
        const R = e.n && e.rs > 0.01 ? (e.vs / e.n) / (e.rs / e.n) : 0;
        if (e.test === 'acc') { log(`DTURN acc ${e.car.spec.id.padEnd(9)} t50=${f(e.t50)} t80=${f(e.t80)} t100=${f(e.t100)} v@60m=${f(e.v60, 0)} v@120m=${f(e.v120, 0)} v@8s=${f(e.v8, 0)}`); continue; }
        log(`DTURN ${e.test.padEnd(3)} ${e.car.spec.id.padEnd(9)} t90=${f(e.t90)} t180=${f(e.t180)} r1=${((e.r1 || 0) * D).toFixed(0)}deg/s R=${R ? R.toFixed(1) : '--'}m maxSlide=${(e.maxB * D).toFixed(0)} avgSlide=${avgB(e).toFixed(1)} latG=${latG(e).toFixed(2)} rec=${e.test === 'sl' ? f(e.tRec) : '-'} v180=${f(e.v180, 0)} diam=${f(e.diam, 1)} vRev=${(-e.vMin * 3.6).toFixed(0)} turned=${((e.adh || 0) * D).toFixed(0)}${e.spun ? ' SPUN' : ''}`);
      }
      for (const test of TESTS) {
        const es = entries.filter((e) => e.test === test);
        if (!es.length) continue;
        const avg = (fn) => es.reduce((a, e) => a + fn(e), 0) / es.length;
        const Rof = (e) => (e.n && e.rs > 0.01 ? (e.vs / e.n) / (e.rs / e.n) : 0);
        const tag = `[${surface}${args.derby ? ' derby' : ''}]`;
        if (test === 'acc') { log(`DTURN-AVG acc ${tag} t50=${avg((e) => e.t50 || 9).toFixed(2)}s t80=${avg((e) => e.t80 || 9).toFixed(2)}s t100=${avg((e) => e.t100 || 9).toFixed(2)}s v@60m=${avg((e) => e.v60 || 0).toFixed(0)} v@120m=${avg((e) => e.v120 || 0).toFixed(0)} v@8s=${avg((e) => e.v8 || 0).toFixed(0)}km/h`); continue; }
        if (test === 'sl') { log(`DTURN-AVG sl  ${tag} peakSlide=${avg((e) => e.maxB * D).toFixed(1)}deg avgSlideTurning=${avg(avgB).toFixed(1)}deg recovery=${avg((e) => e.tRec ?? 3.3).toFixed(2)}s (unrecovered ${es.filter((e) => e.tRec === undefined).length}) turned=${avg((e) => (e.adh || 0) * D).toFixed(0)}deg spins=${es.filter((e) => e.spun).length}/${es.length}`); continue; }
        log(`DTURN-AVG ${test.padEnd(3)} [${surface}${args.derby ? ' derby' : ''}] t90=${avg((e) => e.t90 || 5).toFixed(2)}s t180=${avg((e) => e.t180 || 5).toFixed(2)}s r1=${avg((e) => (e.r1 || 0) * D).toFixed(0)}deg/s R=${avg(Rof).toFixed(1)}m maxSlide=${avg((e) => e.maxB * D).toFixed(0)}deg avgSlide=${avg(avgB).toFixed(1)}deg latG=${avg(latG).toFixed(2)} diam=${avg((e) => e.diam || 0).toFixed(1)}m v180=${avg((e) => e.v180 || 0).toFixed(0)} vRev=${avg((e) => -e.vMin * 3.6).toFixed(0)} spins=${es.filter((e) => e.spun).length}/${es.length}`);
      }
    }
  };
  return { local: entries[0].car, step, post() {}, update() {}, dispose() {} };
}

// ------------------------------------------------------------------------------------------------------------------
// Handling dyno (FIX-HANDLING): --dyno=turn | nitroturn | props. Returns null for other modes.
function setupHandlingDyno(ctx, args, { world, fixed, cars, parked, local, log }) {
  const mode = args.dyno;
  if (mode === 'derbyturn') return setupDerbyTurnDyno(ctx, args, { world, fixed, cars, parked, local, log });
  if (mode === 'tunnel') return setupTunnelDyno(ctx, args, { world, fixed, cars, parked, local, log });
  if (mode !== 'turn' && mode !== 'nitroturn' && mode !== 'props' && mode !== 'blast') return null;
  const { physics, scene } = ctx;
  if (args.kbdOld) Object.assign(KBD_STEER_RATES, { press: 4.5, reverse: 9, release: 7 });
  if (args.derby) ctx.derby = true;
  // huge flat slab (asphalt; --surface=dirt for the derby arena floor)
  physics.register(world.createCollider(RAPIER.ColliderDesc.cuboid(1500, 0.5, 2000).setTranslation(0, -0.5, 1500).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), fixed),
    { kind: 'static', material: 'concrete', surface: typeof args.surface === 'string' ? args.surface : 'asphalt' });
  for (const p of parked) { cars.delete(p.id); p.dispose(); }
  parked.length = 0;
  cars.delete(local.id); local.dispose();
  const entries = [];
  const D = 180 / Math.PI;
  const headOf = (c) => Math.atan2(c.forward.x, c.forward.z);
  const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  let props = null;
  const group = new THREE.Group(); scene.add(group);
  // two zone sets (each car class runs both, in separate lanes) so a run fits in ~25 s; zone k sits at z = 330 + k * 90
  const ZA = [
    { name: 'clean', items: [] },
    { name: 'fence', items: [['woodfence', -1.5, 0], ['woodfence', 1.5, 0]] },
    { name: 'cones', items: [['cone', 0.3, 0], ['cone', -0.3, 4], ['cone', 0.3, 8], ['cone', -0.3, 12], ['cone', 0.3, 16]] },
    { name: 'barrels', items: [['barrel', -0.6, 0], ['barrel', 0.6, 1.5], ['barrel_y', 0, 3]] },
    { name: 'lamp(off-c)', items: [['lamp', 0.7, 0]] },
  ];
  const ZB = [
    { name: 'clean', items: [] },
    { name: 'hydr+mail', items: [['hydrant', -0.6, 0], ['mailbox', 0.8, 4]] },
    { name: 'bench+trash', items: [['bench', 0, 0], ['trash', 1.2, 3]] },
    { name: 'tyre+crate', items: [['tires', -0.5, 0], ['crate', 0.7, 2], ['pallets', 0, 5]] },
    { name: 'stand', items: [['stand', 0, 0]] },
    { name: 'planter', items: [['planter', 0.5, 0]] },
  ];
  for (const zs of [ZA, ZB]) zs.forEach((zn, k) => { zn.z = 330 + k * 90; });
  if (mode === 'blast') {
    // parked vandals, one explosion each at t = 2 s: barrel force 14 / car-wreck force 24 at 0 / 2 / 4 / 6 m
    const cfg = [[0, 14], [2, 14], [4, 14], [6, 14], [0, 24], [2, 24], [4, 24], [6, 24]];
    cfg.forEach(([d, f], i) => {
      const x = -300 + i * 80;
      const car = new Car({ ctx, spec: getSpec(args.car || 'vandal'), id: 'bd' + i, name: 'blast' + i, color: CAR_COLORS[i % CAR_COLORS.length], position: new THREE.Vector3(x, 0.8, 100), quaternion: yawQ(0), isLocal: true });
      cars.set(car.id, car);
      entries.push({ car, d, f, done: false, rise: 0, upMin: 1, hv: 0 });
    });
    let t = 0, rep = false;
    return {
      local: entries[0].car,
      step(dt) {
        t += dt;
        for (const e of entries) {
          const c = e.car; c.controls.throttle = 0; c.controls.brake = 0; c.controls.steer = 0; c.controls.handbrake = true;
          if (!e.done && t > 2) {
            e.done = true; e.y0 = c.position.y; e.h0 = c.health;
            bus.emit('explosion', { position: new THREE.Vector3(c.position.x + e.d, 0.45, c.position.z), radius: 10, force: e.f, source: null });
          }
          if (e.done) {
            e.rise = Math.max(e.rise, c.position.y - e.y0);
            e.upMin = Math.min(e.upMin, new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion).y);
            e.hv = Math.max(e.hv, Math.hypot(c.velocity.x, c.velocity.z));
          }
        }
        if (!rep && t > 8) {
          rep = true;
          for (const e of entries) log(`BLAST force=${e.f} dist=${e.d}m rise=${e.rise.toFixed(2)}m shove=${e.hv.toFixed(1)}m/s minUp=${e.upMin.toFixed(2)} dmg=${((e.h0 - e.car.health) * 100).toFixed(2)}%${e.car.wrecked ? ' WRECKED' : ''}`);
        }
      },
      post() {}, update() {}, dispose() { scene.remove(group); },
    };
  }
  if (mode === 'props') {
    props = new PropSystem({ scene, physics, debris: ctx.debris, quality: ctx.quality || 'high', camera: ctx.camera });
    const lanes = [];
    CAR_SPECS.forEach((s, i) => { lanes.push({ s, i, zs: ZA, x: -290 + i * 24 }); lanes.push({ s, i, zs: ZB, x: 20 + i * 24 }); });
    for (const L of lanes) for (const zn of L.zs) for (const [k, dx, dz] of zn.items) props.add(k, L.x + dx, 0, zn.z + dz, 0);
    props.finalize(group);
    lanes.forEach((L, j) => {
      const car = new Car({ ctx, spec: L.s, id: 'pd' + j, name: L.s.id, color: CAR_COLORS[L.i % CAR_COLORS.length], position: new THREE.Vector3(L.x, 0.8, 120), quaternion: yawQ(0), isLocal: true });
      cars.set(car.id, car);
      entries.push({ car, x: L.x, zs: L.zs, vT: 100 / 3.6, zi: 0, res: [], t: 0 });
    });
  } else {
    const speeds = (typeof args.turnV === 'string' || typeof args.turnV === 'number' ? String(args.turnV) : (mode === 'nitroturn' ? '100' : '60,100,150')).split(',').map(Number);
    let k = 0;
    speeds.forEach((v) => CAR_SPECS.forEach((s, i) => {
      const x = -1300 + k++ * 110;
      const car = new Car({ ctx, spec: s, id: 'td' + k, name: s.id, color: CAR_COLORS[i % CAR_COLORS.length], position: new THREE.Vector3(x, 0.8, 100), quaternion: yawQ(0), isLocal: true });
      cars.set(car.id, car);
      entries.push({ car, x, vT: v / 3.6, vKmh: v, phase: 'accel', t: 0, hold: 0, sm: 0 });
    }));
  }
  let reported = false, T = 0;
  const propEv = { hit: 0, broken: 0, kinds: {} };
  const offs = [
    bus.on('prop:hit', (e) => { if (e.car) propEv.hit++; }),
    bus.on('prop:broken', (e) => { if (e.car) { propEv.broken++; propEv.kinds[e.kind] = (propEv.kinds[e.kind] || 0) + 1; } }),
  ];
  const speedCtl = (c, vT) => {
    const v = c.speed;
    c.controls.throttle = v < vT - 1.5 ? 1 : Math.max(0, Math.min(1, 0.35 + (vT - v) * 0.4));
    c.controls.brake = v > vT + 3 ? 0.6 : 0;
  };
  const laneKeep = (c, x) => THREE.MathUtils.clamp(headOf(c) * 3 + (c.position.x - x) * 0.05, -1, 1);
  const step = (dt) => {
    T += dt;
    for (const e of entries) {
      const c = e.car, k = c.controls;
      e.t += dt; k.handbrake = false; k.nitro = false;
      if (mode === 'props') {
        const zn = e.zs[e.zi];
        const z = c.position.z;
        if (!zn) { k.throttle = 0; k.brake = 1; k.steer = 0; continue; }
        if (z < zn.z - 25) { speedCtl(c, e.vT); k.steer = laneKeep(c, e.x); continue; }
        // in the zone: coast straight, no steering
        k.throttle = 0; k.brake = 0; k.steer = 0;
        if (!e.cur) e.cur = { v0: c.speedKmh, h0: headOf(c), x0: c.position.x, maxH: 0, maxR: 0 };
        e.cur.maxH = Math.max(e.cur.maxH, Math.abs(wrap(headOf(c) - e.cur.h0)));
        e.cur.maxR = Math.max(e.cur.maxR, Math.abs(c.angularVelocity.y));
        if (z > zn.z + 30) {
          e.res.push({ name: zn.name, dv: e.cur.v0 - c.speedKmh, dh: e.cur.maxH * D, dl: c.position.x - e.cur.x0, r: e.cur.maxR * D });
          e.cur = null; e.zi++;
        }
        continue;
      }
      // turn tests
      if (e.phase === 'accel') {
        speedCtl(c, e.vT); k.steer = laneKeep(c, e.x);
        if (Math.abs(c.speed - e.vT) < 0.5) e.hold += dt; else e.hold = 0;
        if (e.hold > 1.2 || e.t > 27) { e.phase = 'turn'; e.t0 = e.t; e.h0 = headOf(c); e.prevH = e.h0; e.dh = 0; e.v0 = c.speedKmh; e.maxB = 0; e.rs = 0; e.vs = 0; e.n = 0; e.sm = 0; if (mode === 'nitroturn') c.nitro = 1; }
        continue;
      }
      if (e.phase === 'turn') {
        const tt = e.t - e.t0;
        e.sm = smoothKeySteer(e.sm, 1, dt);
        k.steer = e.sm;
        if (mode === 'nitroturn') { k.throttle = 1; k.brake = 0; k.nitro = true; } else speedCtl(c, e.vT);
        const h = headOf(c); e.dh += wrap(h - e.prevH); e.prevH = h;
        if (!e.t20 && Math.abs(e.dh) >= 20 / D) e.t20 = tt;
        if (!e.r1 && tt >= 1) e.r1 = Math.abs(c.angularVelocity.y);
        e.maxB = Math.max(e.maxB, Math.abs(c.driftAngle));
        if (tt >= 1.5 && tt < 3) { e.rs += Math.abs(c.angularVelocity.y); e.vs += Math.abs(c.speed); e.n++; }
        if (Math.abs(c.driftAngle) > 1.2) e.spun = true;
        if (tt >= 3) { e.phase = 'done'; e.vEnd = c.speedKmh; e.upMin = Math.min(e.upMin ?? 1, new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion).y); }
        continue;
      }
      k.throttle = 0; k.brake = 1; k.steer = 0;
    }
    if (!reported && (entries.every((e) => (mode === 'props' ? e.zi >= e.zs.length : e.phase === 'done')) || T > 31)) {
      reported = true;
      if (mode === 'props') {
        for (const e of entries) {
          const clean = e.res.find((r) => r.name === 'clean');
          const base = clean ? clean.dv : 0;
          log(`PROPS ${e.car.spec.id.padEnd(9)} coast-base=${base.toFixed(1)}km/h ` + e.res.filter((r) => r.name !== 'clean').map((r) => `${r.name}: dv=${(r.dv - base).toFixed(1)} dh=${r.dh.toFixed(1)}° lat=${r.dl.toFixed(2)}m`).join(' | ') + ` hp=${(e.car.health * 100).toFixed(0)}`);
        }
        const all = entries.flatMap((e) => { const b = e.res.find((r) => r.name === 'clean')?.dv || 0; return e.res.filter((r) => r.name !== 'clean').map((r) => ({ ...r, dv: r.dv - b })); });
        const by = {};
        for (const r of all) { const s = by[r.name] || (by[r.name] = { n: 0, dv: 0, dh: 0, dhMax: 0, dl: 0 }); s.n++; s.dv += r.dv; s.dh += r.dh; s.dhMax = Math.max(s.dhMax, r.dh); s.dl += Math.abs(r.dl); }
        log(`PROPS events: prop:hit=${propEv.hit} prop:broken=${propEv.broken} (${Object.entries(propEv.kinds).map(([k, n]) => k + ':' + n).join(' ')})`);
        for (const [n, s] of Object.entries(by)) log(`PROPS-AVG ${n.padEnd(12)} dv=${(s.dv / s.n).toFixed(1)}km/h heading avg=${(s.dh / s.n).toFixed(1)}° max=${s.dhMax.toFixed(1)}° lat=${(s.dl / s.n).toFixed(2)}m`);
      } else {
        for (const e of entries) {
          const r = e.n ? e.rs / e.n : 0, v = e.n ? e.vs / e.n : 0;
          log(`${mode.toUpperCase()} ${e.car.spec.id.padEnd(9)} @${e.vKmh} v0=${(e.v0 || 0).toFixed(0)} t20=${e.t20 ? e.t20.toFixed(2) + 's' : '--'} r1=${((e.r1 || 0) * D).toFixed(0)}deg/s R=${r > 0.01 ? (v / r).toFixed(0) : '--'}m maxSlide=${(e.maxB * D).toFixed(0)}deg vEnd=${(e.vEnd || 0).toFixed(0)}${e.spun ? ' SPUN' : ''} hp=${(e.car.health * 100).toFixed(0)}`);
        }
        const sp = [...new Set(entries.map((e) => e.vKmh))];
        for (const s of sp) {
          const es = entries.filter((e) => e.vKmh === s);
          const avg = (f) => es.reduce((a, e) => a + f(e), 0) / es.length;
          log(`${mode.toUpperCase()}-AVG @${s}: t20=${avg((e) => e.t20 || 3).toFixed(2)}s r1=${avg((e) => (e.r1 || 0) * D).toFixed(0)}deg/s R=${avg((e) => (e.n ? (e.vs / e.n) / Math.max(0.01, e.rs / e.n) : 0)).toFixed(0)}m maxSlide=${avg((e) => e.maxB * D).toFixed(0)}deg spins=${es.filter((e) => e.spun).length}`);
        }
      }
    }
  };
  return {
    local: entries[0].car,
    step,
    post(dt) { try { props?.fixedUpdate(dt); } catch (e) { console.error(e); } },
    update(dt) { try { props?.update(dt, ctx.camera); } catch (e) { console.error(e); } },
    dispose() { for (const off of offs) off(); try { props?.dispose(); } catch {} scene.remove(group); },
  };
}
