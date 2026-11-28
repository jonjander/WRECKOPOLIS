// Ragdoll test scene (owned by CARS). Run with:
//   electron . --dev=cars --ragdolltest [--cam=wide|close|seat|follow] [--rdInterval=1.5] [--rdMax=10] [--rdBurst] [--rdLog]
// Sunny lot with a ramp + crates; ragdolls are launched every ~1.5 s, a row of standing characters and seated drivers
// shows every character variant.
import * as THREE from 'three';
import { createEnvironment } from '../world/environment.js';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { Subscriptions } from '../core/events.js';
import { Ragdoll } from './Ragdoll.js';
import { createSeatedDriver, createStandingCharacter, STYLE_COUNT, SEATED_HAND_POS } from './character.js';

const SHIRTS = ['#e8261c', '#1e6fe8', '#f2c41a', '#1f9e3c', '#ff4fa3', '#18c4c4', '#f07a12', '#8a1fd4'];

export async function run(ctx, args) {
  const { scene, physics } = ctx;
  const env = createEnvironment(scene, { timeOfDay: 'day' });
  const disposables = [];
  const own = (x) => { disposables.push(x); return x; };
  const subs = new Subscriptions();

  // ---- ground: grass + asphalt pad with stripes
  const grass = new THREE.Mesh(own(new THREE.PlaneGeometry(400, 400)), own(new THREE.MeshStandardMaterial({ color: 0x6cc24a, roughness: 0.95 })));
  grass.rotation.x = -Math.PI / 2; grass.receiveShadow = true; scene.add(grass);
  const pad = new THREE.Mesh(own(new THREE.PlaneGeometry(44, 26)), own(new THREE.MeshStandardMaterial({ color: 0x5a5d66, roughness: 0.9 })));
  pad.rotation.x = -Math.PI / 2; pad.position.y = 0.01; pad.receiveShadow = true; scene.add(pad);
  const stripeM = own(new THREE.MeshStandardMaterial({ color: 0xffd21a, roughness: 0.8 }));
  const stripeG = own(new THREE.PlaneGeometry(0.25, 6));
  for (let i = -5; i <= 5; i++) {
    const s = new THREE.Mesh(stripeG, stripeM); s.rotation.x = -Math.PI / 2; s.position.set(i * 3.5, 0.02, 9); s.receiveShadow = true; scene.add(s);
  }
  const groundBody = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const gcol = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.5, 200).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), groundBody);
  physics.register(gcol, { kind: 'static', ref: null, material: 'concrete', surface: 'asphalt' });

  // ---- static boxes + ramp
  const crateM = own(new THREE.MeshStandardMaterial({ color: 0xc8873a, roughness: 0.8 }));
  const rampM = own(new THREE.MeshStandardMaterial({ color: 0xe8261c, roughness: 0.6 }));
  const seatM = own(new THREE.MeshStandardMaterial({ color: 0x2a2a30, roughness: 0.7 }));
  const wheelM = own(new THREE.MeshStandardMaterial({ color: 0x18181c, roughness: 0.5 }));
  const statics = [];
  const addBox = (hx, hy, hz, x, y, z, mat, rotZ = 0, rotX = 0) => {
    const m = new THREE.Mesh(own(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2)), mat);
    m.position.set(x, y, z); m.rotation.set(rotX, 0, rotZ); m.castShadow = true; m.receiveShadow = true; scene.add(m);
    const q = m.quaternion;
    const b = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }));
    const c = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setFriction(0.8).setCollisionGroups(DEFAULT_GROUPS.static), b);
    physics.register(c, { kind: 'static', ref: null, material: 'wood', surface: 'asphalt' });
    statics.push(b);
    return m;
  };
  addBox(3, 0.15, 2, -3, 1.0, 4, rampM, 0.35);
  addBox(0.6, 0.6, 0.6, 4, 0.6, 3, crateM);
  addBox(0.6, 0.6, 0.6, 4.2, 1.8, 3.1, crateM);
  addBox(0.6, 0.6, 0.6, 6, 0.6, 5, crateM);
  addBox(0.25, 1.5, 3, 12, 1.5, 4, crateM);         // wall at the end to splat against

  // ---- character showcase: standing row + seated drivers (all styles)
  const showcase = [];
  for (let i = 0; i < STYLE_COUNT; i++) {
    const x = (i - (STYLE_COUNT - 1) / 2) * 1.6;
    const st = createStandingCharacter({ shirtColor: SHIRTS[i], variant: i + STYLE_COUNT * (i % 4) });
    st.root.position.set(x, 0, -4); scene.add(st.root); showcase.push(st);
    // seat box + driver + steering wheel
    const seatH = 0.5;
    addBox(0.3, seatH / 2, 0.3, x, seatH / 2, -7.5, seatM);
    const drv = createSeatedDriver({ shirtColor: SHIRTS[(i + 3) % SHIRTS.length], variant: (i + 2) % STYLE_COUNT + STYLE_COUNT * ((i + 1) % 4) });
    drv.root.position.set(x, seatH + 0.08, -7.5); scene.add(drv.root); showcase.push(drv);
    const wheel = new THREE.Mesh(own(new THREE.TorusGeometry(0.19, 0.022, 6, 16)), wheelM);
    wheel.position.set(x, seatH + 0.08 + SEATED_HAND_POS.y, -7.5 + SEATED_HAND_POS.z); wheel.rotation.x = -0.35;
    scene.add(wheel); showcase.push({ root: wheel, dispose() { scene.remove(wheel); } });
  }

  // ---- ragdolls
  const ragdolls = [];
  const maxRd = parseInt(args.rdMax || 10, 10);
  const interval = parseFloat(args.rdInterval || 1.5);
  let spawnT = 0.3, spawnIdx = 0, impacts = 0, logT = 0;
  subs.on('ragdoll:impact', (e) => { impacts++; if (args.rdLog) console.log(`[ragdoll] impact ${e.part} ${e.impulse.toFixed(0)}`); });
  const _p = new THREE.Vector3(), _vel = new THREE.Vector3(), _av = new THREE.Vector3(), _q = new THREE.Quaternion();
  const _yAxis = new THREE.Vector3(0, 1, 0);
  const spawn = (pos = null) => {
    while (ragdolls.length >= maxRd) ragdolls.shift().dispose();
    const k = spawnIdx++;
    const speed = 10 + ((k * 7) % 5) * 5;            // 10..30 m/s
    const yaw = ((k * 3) % 5 - 2) * 0.12;
    const up = 0.35 + ((k * 5) % 4) * 0.12;
    if (pos) _p.copy(pos); else _p.set(-14, 1.3, 4 + ((k % 3) - 1) * 1.2);
    _vel.set(Math.cos(yaw) * speed, speed * up, Math.sin(yaw) * speed);
    _av.set((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 8);
    _q.setFromAxisAngle(_yAxis, Math.PI / 2);  // facing +X (launch direction)
    ragdolls.push(new Ragdoll({ scene, physics }, { position: _p, quaternion: _q, velocity: _vel, angularVelocity: _av, shirtColor: SHIRTS[k % SHIRTS.length], variant: k }));
  };
  // ejection test: ragdoll spawned INSIDE a dynamic car-group box must not explode it
  let carBox = null, ejectT = 1.0;
  if (args.ejectTest) {
    const m = new THREE.Mesh(own(new THREE.BoxGeometry(1.8, 1.0, 4.4)), own(new THREE.MeshStandardMaterial({ color: 0x1e6fe8, roughness: 0.4, transparent: true, opacity: 0.5 })));
    m.castShadow = true; scene.add(m);
    const b = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(-9, 0.6, -0.5).setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }));
    const c = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.5, 2.2).setMass(1500).setCollisionGroups(DEFAULT_GROUPS.car), b);
    physics.register(c, { kind: 'car', ref: null, material: 'metal' });
    carBox = { mesh: m, body: b }; statics.push(b);
  }
  if (args.rdBurst) for (let i = 0; i < maxRd; i++) spawn(new THREE.Vector3(-14 + (i % 5) * 0.8, 1.3 + Math.floor(i / 5) * 2, 2 + (i % 5) * 1.2));

  // ---- camera
  const camMode = String(args.cam || 'wide');
  const look = new THREE.Vector3();
  let t = 0;
  ctx.cameraRig?.setOverride?.((cam) => {
    if (camMode === 'face') { cam.position.set(0, 1.62, -1.6); look.set(0, 1.45, -4); }
    else if (camMode === 'close') { cam.position.set(0.6, 1.5, 0.2); look.set(0, 1.0, -5); }
    else if (camMode === 'seat') { cam.position.set(1.2, 1.9, -4.2); look.set(0, 0.9, -7.5); }
    else if (camMode === 'follow' && ragdolls.length) {
      const r = ragdolls[ragdolls.length - 1].position;
      look.lerp(r, 0.25); cam.position.set(look.x - 2.5, look.y + 1.2, look.z + 4.5);
    } else { cam.position.set(-1, 6, 19); look.set(0, 1.5, 1); }
    cam.lookAt(look);
    cam.fov = 55; cam.updateProjectionMatrix();
    return true;
  });

  return {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false,
    ragdolls,
    fixedUpdate(dt) {
      spawnT -= dt;
      if (spawnT <= 0 && !args.rdBurst && !args.ejectTest) { spawnT = interval; spawn(); }
      if (carBox) {
        ejectT -= dt;
        if (ejectT <= 0) {
          ejectT = 2.5;
          const t = carBox.body.translation();
          while (ragdolls.length >= maxRd) ragdolls.shift().dispose();
          _q.setFromAxisAngle(_yAxis, Math.PI / 2);
          ragdolls.push(new Ragdoll({ scene, physics }, { position: new THREE.Vector3(t.x + 0.4, t.y + 0.2, t.z + 0.3), quaternion: _q, velocity: new THREE.Vector3(args.ejectSpeed ? parseFloat(args.ejectSpeed) : 14, 6, 0), shirtColor: SHIRTS[spawnIdx % 8], variant: spawnIdx++, pose: 'seated' }));
        }
      }
    },
    postPhysics(dt) { for (const r of ragdolls) r.fixedUpdate(dt); },
    update(dt, alpha) {
      t += dt;
      for (const r of ragdolls) r.update(dt);
      if (carBox) {
        const t = carBox.body.translation(), q = carBox.body.rotation(), v = carBox.body.linvel();
        carBox.mesh.position.set(t.x, t.y, t.z); carBox.mesh.quaternion.set(q.x, q.y, q.z, q.w);
        if (Math.hypot(v.x, v.y, v.z) > 0.5) console.log('[ragdolltest] car box moving! v=' + Math.hypot(v.x, v.y, v.z).toFixed(2));
      }
      env.update(dt, ctx.camera);
      logT += dt;
      if (logT > 2) {
        logT = 0;
        console.log(`[ragdolltest] alive=${ragdolls.length} impacts=${impacts} resting=${ragdolls.filter((r) => r.isResting).length}`);
        if (args.rdLog) {
          // joint sanity: lower limb direction in the parent's frame (knee: z<=0 heel back, elbow: z>=0 hand forward)
          const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), d = new THREE.Vector3();
          const rel = (pa, pb) => { const a = pa.body.rotation(), b = pb.body.rotation(); qa.set(a.x, a.y, a.z, a.w); qb.set(b.x, b.y, b.z, b.w); d.set(0, -1, 0).applyQuaternion(qb).applyQuaternion(qa.invert()); return d.z.toFixed(2); };
          for (const r of ragdolls) if (r.isResting) { const n = r.byName; console.log(`[ragdolltest] kneeZ ${rel(n.upperLegL, n.lowerLegL)} ${rel(n.upperLegR, n.lowerLegR)} elbowZ ${rel(n.upperArmL, n.lowerArmL)} ${rel(n.upperArmR, n.lowerArmR)}`); }
        }
      }
    },
    isOver() { return false; },
    dispose() {
      ctx.cameraRig?.setOverride?.(null);
      subs.dispose();
      for (const r of ragdolls) r.dispose();
      ragdolls.length = 0;
      for (const s of showcase) s.dispose();
      for (const b of statics) physics.removeBody(b);
      physics.removeBody(groundBody);
      for (const d of disposables) d.dispose?.();
      env.dispose();
    },
  };
}
