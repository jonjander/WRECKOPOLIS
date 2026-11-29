// Dev/test scene for the CARS module (owned by that module's agent). Run with:
//   npx electron . --dev=cars [--shot=scratch/x.png --shotAt=5 --exitAfter=7]
//   --cam=orbit|front|rear|side|close|top|row|rowrear|low   camera preset (default orbit)
//   --car=<id>        focus one car (close-ups use it)          --demo=0   no damage demo (clean beauty shots)
//   --wear=0.6        apply wear/grime to all cars               --lights=0 headlights off
//   --color=<hex>     paint for the focused car                   --livery=<name> force a livery
//   --night / --tod=sunset   time of day (night also turns on real headlight SpotLights on the focused car)
//   --ragdolltest     runs the ragdoll test scene (src/ragdoll/devtest.js) instead of the showroom
// run(ctx, args) is called with a fresh scene context ({scene, physics, fx, debris, audio, camera, cameraRig, renderer, input, net, session, replicator, game}).
// Return a mode-like object: { def, cars?: Map, localCar?, ais?: Map, fixedUpdate(dt), postPhysics(dt), update(dt, alpha), getHudState?(), isOver(){return false}, localFinished:false, dispose() }
import * as THREE from 'three';
import { createEnvironment } from '../world/environment.js';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { CAR_SPECS, CAR_COLORS } from '../vehicle/specs.js';
import { createCarModel } from './CarModel.js';
import * as ragdollTest from '../ragdoll/devtest.js';
import { nodeRequire } from '../core/env.js';

function lotTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#4c4f57'; g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 9000; i++) { const v = 60 + Math.random() * 40; g.fillStyle = `rgba(${v},${v},${v + 6},0.4)`; g.fillRect(Math.random() * 512, Math.random() * 512, 2, 2); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(10, 10); t.anisotropy = 8;
  return t;
}

/** Outdoor reflection environment: blue sky gradient, bright horizon, soft sun, grey-green ground (no hot spots). */
function skyEnvScene() {
  const sc = new THREE.Scene();
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { sun: { value: new THREE.Vector3(0.55, 0.75, 0.35).normalize() } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec3 vDir; uniform vec3 sun;
      void main(){
        float y = vDir.y;
        vec3 top = vec3(0.18, 0.42, 0.85), hor = vec3(0.85, 0.90, 0.95), gnd = vec3(0.30, 0.31, 0.30);
        vec3 c = y > 0.0 ? mix(hor, top, pow(y, 0.6)) : mix(hor * 0.8, gnd, pow(-y, 0.4));
        float s = max(dot(normalize(vDir), sun), 0.0);
        c += vec3(1.0, 0.95, 0.85) * (pow(s, 64.0) * 2.5 + pow(s, 8.0) * 0.25);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  sc.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), mat));
  return sc;
}

/** Count what one car costs to draw: visible meshes/sprites (= main-pass draw calls), shadow casters, triangles. */
function countVisible(root) {
  let draws = 0, shadow = 0, tris = 0, verts = 0;
  const walk = (o) => {
    if (!o.visible) return;
    if (o.isMesh || o.isSprite) {
      draws++;
      if (o.isMesh && o.castShadow) shadow++;
      if (o.isMesh && o.geometry) {
        const g = o.geometry, n = g.index ? g.index.count : g.attributes.position.count;
        const dr = g.drawRange; const c = Math.min(n, dr && dr.count !== Infinity ? dr.count : n);
        tris += Math.floor(c / 3); verts += g.attributes.position.count;
      }
    }
    for (const c of o.children) walk(c);
  };
  walk(root);
  return { draws, shadow, tris, verts };
}
function modelStats(root) {
  const m = root.userData && root.userData.carModel;
  const near = countVisible(root);
  if (m && m.setLodLevel) {
    const prev = m.lodLevel;
    m.setLodLevel(1, true);
    const far = countVisible(root);
    m.setLodLevel(prev, true);
    near.far = far;
  }
  return near;
}

export async function run(ctx, args) {
  if (args.ragdolltest) return ragdollTest.run(ctx, args);
  const { scene, physics, camera } = ctx;
  const env = createEnvironment(scene, { timeOfDay: args.night ? 'night' : (typeof args.tod === 'string' ? args.tod : 'day'), renderer: ctx.renderer?.renderer });
  const own = [];
  const keep = (x) => { own.push(x); return x; };

  // reflections: bright room environment (WORLD sets scene.environment in real tracks)
  let envTex = null;
  try {
    const r = ctx.renderer.renderer;
    const pm = new THREE.PMREMGenerator(r);
    envTex = pm.fromScene(skyEnvScene(), 0.02).texture;
    pm.dispose();
    if (!scene.environment) scene.environment = envTex;
    scene.environmentIntensity = 0.65;
  } catch (e) { console.error('[cars dev] env failed', e); }

  // ---- lot: asphalt + painted bays + a little sunny backdrop
  const lotTex = keep(lotTexture());
  const ground = new THREE.Mesh(keep(new THREE.PlaneGeometry(240, 240)), keep(new THREE.MeshStandardMaterial({ map: lotTex, roughness: 0.92 })));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const grass = new THREE.Mesh(keep(new THREE.RingGeometry(60, 400, 32)), keep(new THREE.MeshStandardMaterial({ color: 0x74c94e, roughness: 1 })));
  grass.rotation.x = -Math.PI / 2; grass.position.y = 0.01; scene.add(grass);
  const lineM = keep(new THREE.MeshStandardMaterial({ color: 0xbdb8a8, roughness: 0.9 }));
  const lineG = keep(new THREE.PlaneGeometry(0.14, 6.2));
  const spacing = 3.6, n = CAR_SPECS.length;
  for (let i = 0; i <= n; i++) { const l = new THREE.Mesh(lineG, lineM); l.rotation.x = -Math.PI / 2; l.position.set((i - n / 2) * spacing, 0.012, 0); l.receiveShadow = true; scene.add(l); }
  const curbM = keep(new THREE.MeshStandardMaterial({ color: 0xffd21a, roughness: 0.7 }));
  const curb = new THREE.Mesh(keep(new THREE.BoxGeometry(n * spacing + 2, 0.15, 0.3)), curbM); curb.position.set(0, 0.075, -3.4); curb.castShadow = true; scene.add(curb);
  const bbM = [0xff4fa3, 0x18c4c4, 0xffd21a, 0x1e5fd4].map((c) => keep(new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 })));
  for (let i = 0; i < 4; i++) { const b = new THREE.Mesh(keep(new THREE.BoxGeometry(9, 4, 0.3)), bbM[i]); b.position.set((i - 1.5) * 11, 4.5, -16); b.castShadow = true; scene.add(b); const p = new THREE.Mesh(keep(new THREE.BoxGeometry(0.3, 2.5, 0.3)), bbM[(i + 1) % 4]); p.position.set((i - 1.5) * 11, 1.25, -16); scene.add(p); }

  const gb = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const gc = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(120, 0.5, 120).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), gb);
  physics.register(gc, { kind: 'static', ref: null, material: 'concrete', surface: 'asphalt' });

  // ---- the cars
  const focusId = typeof args.car === 'string' ? args.car : null;
  const entries = [];
  const solo = !!args.solo && focusId;
  CAR_SPECS.forEach((spec, i) => {
    if (solo && spec.id !== focusId) return;
    const color = (focusId === spec.id && args.color) ? '#' + args.color : CAR_COLORS[(i * 3 + 1) % CAR_COLORS.length];
    const model = createCarModel(spec, { color, number: (i * 7 + 3) % 99, decal: typeof args.livery === 'string' ? args.livery : undefined });
    const x = solo ? 0 : (i - (n - 1) / 2) * spacing;
    model.root.position.set(x, spec.dims.wheelRadius, 0);
    scene.add(model.root);
    if (args.lights === '0' || args.lights === 0) model.setLights({ head: false });
    if (args.wear) model.setDamageLevel(parseFloat(args.wear));
    const d = spec.dims;
    const b = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, spec.dims.wheelRadius, 0));
    const c = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(d.width / 2, (d.height - d.rideHeight) / 2 * 0.8, d.length / 2)
      .setTranslation(0, d.rideHeight + (d.height - d.rideHeight) * 0.4 - d.wheelRadius, 0).setCollisionGroups(DEFAULT_GROUPS.static), b);
    physics.register(c, { kind: 'static', ref: null, material: 'metal' });
    entries.push({ spec, model, x, body: b, bounce: 0, fake: { velocity: new THREE.Vector3(), quaternion: new THREE.Quaternion() } });
  });
  // --many=N : extra parked cars behind the row (perf test: 20 cars on screen)
  const many = args.many ? parseInt(args.many, 10) : 0;
  for (let i = 0; i < many; i++) {
    const spec = CAR_SPECS[i % n];
    const model = createCarModel(spec, { color: CAR_COLORS[(i * 5 + 2) % CAR_COLORS.length], number: 10 + i });
    model.root.position.set(((i % 6) - 2.5) * 3.6, spec.dims.wheelRadius, 7 + Math.floor(i / 6) * 6.5);
    model.root.rotation.y = Math.PI;
    scene.add(model.root);
    entries.push({ spec, model, x: model.root.position.x, body: null, bounce: i, fake: { velocity: new THREE.Vector3(), quaternion: new THREE.Quaternion() }, extra: true });
  }
  if (args.carStats) {
    // per-car draw calls (main pass), shadow-caster draws and triangles of what is currently visible
    let sumD = 0, sumS = 0, sumT = 0, cnt = 0;
    for (const e of entries) {
      if (e.extra) continue;
      const st = modelStats(e.model.root);
      sumD += st.draws; sumS += st.shadow; sumT += st.tris; cnt++;
      console.log(`[carStats] ${e.spec.id.padEnd(9)} draws=${st.draws} shadowDraws=${st.shadow} tris=${st.tris} verts=${st.verts}` + (st.far ? ` | far: draws=${st.far.draws} shadowDraws=${st.far.shadow} tris=${st.far.tris}` : ''));
      if (args.carStats === 'verbose' && e === entries[0]) {
        e.model.root.traverseVisible((o) => {
          if (!o.isMesh && !o.isSprite) return;
          const g = o.geometry, n = g ? (g.index ? g.index.count : g.attributes.position.count) : 0;
          const path = []; for (let p = o; p && p !== e.model.root; p = p.parent) path.unshift(p.name || p.type);
          console.log(`[carStats]    ${path.join('/')} tris=${Math.floor(n / 3)} mat=${o.material?.type} cast=${o.castShadow}`);
        });
      }
    }
    console.log(`[carStats] AVG draws=${(sumD / cnt).toFixed(1)} shadowDraws=${(sumS / cnt).toFixed(1)} tris=${(sumT / cnt).toFixed(0)}`);
  }
  // --lod=0|1: lock every car to one LOD (close-up inspection of the far LOD)
  if (args.lod !== undefined) for (const e of entries) e.model.lockLod?.(parseInt(args.lod, 10) ? 1 : 0);
  // --dentDemo[=level]: deterministic crash damage on every car (front-left corner, right door, rear, roof) for close-ups
  if (args.dentDemo) {
    const lvl = parseFloat(args.dentDemo) || 1;
    const t0 = performance.now();
    for (const e of entries) {
      const d = e.spec.dims, m = e.model;
      m.update(1 / 60);
      m.applyDeformation(new THREE.Vector3(d.width * 0.42, 0.05, d.length * 0.49), new THREE.Vector3(-0.5, -0.1, -1), 1.4 * lvl);
      m.applyDeformation(new THREE.Vector3(-d.width * 0.5, 0.15, 0.1), new THREE.Vector3(1, 0, 0), 1.0 * lvl);
      m.applyDeformation(new THREE.Vector3(-d.width * 0.2, 0.1, -d.length * 0.5), new THREE.Vector3(0, -0.1, 1), 1.1 * lvl);
      m.applyDeformation(new THREE.Vector3(0.2, d.height - d.wheelRadius, -0.2), new THREE.Vector3(0.1, -1, 0), 0.8 * lvl);
      m.setDamageLevel(0.4 * lvl);
      for (let i = 0; i < 4; i++) m.update(1 / 60);
    }
    console.log(`[cars dev] dentDemo: ${entries.length} cars x 4 dents in ${(performance.now() - t0).toFixed(1)} ms`);
  }
  // --dentBench: time applyDeformation / normal flush / detach / repair on the real models (browser JIT)
  if (args.dentBench) {
    const res = { dent: [], flush: [], detach: [], repair: [], moved: [] };
    const rnd = (() => { let s = 12345; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();
    for (let round = 0; round < 6; round++) {
      for (const e of entries) {
        const d = e.spec.dims, m = e.model;
        for (let k = 0; k < 6; k++) {
          const side = Math.floor(rnd() * 4);
          const p = side === 0 ? new THREE.Vector3((rnd() - 0.5) * d.width, 0.1, d.length / 2) : side === 1 ? new THREE.Vector3((rnd() - 0.5) * d.width, 0.1, -d.length / 2) : new THREE.Vector3((side === 2 ? 1 : -1) * d.width / 2, 0.1 + rnd() * 0.3, (rnd() - 0.5) * d.length * 0.8);
          const t0 = performance.now();
          m.applyDeformation(p, p.clone().negate(), 0.4 + rnd() * 1.1);
          const t1 = performance.now();
          m.update(1 / 60);
          const t2 = performance.now();
          if (round > 0) { res.dent.push(t1 - t0); res.flush.push(t2 - t1); }
        }
        const t3 = performance.now();
        for (const part of ['hood', 'doorL', 'bumperF', 'trunk', 'mirrorL', 'wheelFL']) { const r = m.detachPart(part); r?.object?.userData?.dispose?.(); }
        const t4 = performance.now();
        m.repair();
        const t5 = performance.now();
        if (round > 0) { res.detach.push((t4 - t3) / 6); res.repair.push(t5 - t4); }
      }
    }
    const st = (a) => { const s = [...a].sort((x, y) => x - y); return `avg ${(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3)} p50 ${s[s.length >> 1].toFixed(3)} max ${s[s.length - 1].toFixed(3)} ms (n=${a.length})`; };
    for (const k of ['dent', 'flush', 'detach', 'repair']) console.log(`[dentBench] ${k}: ${st(res[k])}`);
  }
  const focus = entries.find((e) => e.spec.id === focusId) || entries[Math.floor(n / 2)];
  if (args.night) focus.model.setHeadlightReal(true);
  if (args.dumpTex) {
    try { const img = focus.model.paintMap.image; const url = img.toDataURL('image/png'); nodeRequire('fs').writeFileSync('scratch/livery_' + focus.spec.id + '.png', Buffer.from(url.split(',')[1], 'base64')); } catch (e) { console.error('dumpTex failed', e); }
  }

  // ---- camera
  const camMode = typeof args.cam === 'string' ? args.cam : 'orbit';
  const look = new THREE.Vector3();
  let t = 0;
  const fov0 = camera.fov;
  const fov = args.fov ? parseFloat(args.fov) : (camMode === 'orbit' || camMode.startsWith('row') ? 50 : 38);
  ctx.cameraRig?.setOverride?.((cam) => {
    if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
    let fe = focus;
    let mode = camMode;
    if (camMode === 'tour') mode = ['front', 'rear', 'side', 'top', 'low'][Math.min(4, Math.floor(t / 1.0))];
    // gallery: every car gets 2 s (front 3/4 then rear 3/4); screenshot with --shots=1.5,2.5,3.5,... (one per second)
    if (camMode === 'gallery') { const slot = Math.floor(t / 1.0); fe = entries[Math.floor(slot / 2) % n]; mode = slot % 2 ? 'rear' : 'front'; }
    if (camMode === 'gallerySide') { fe = entries[Math.floor(t / 1.0) % n]; mode = 'side'; }
    const f = fe.model.root.position, L = fe.spec.dims.length;
    switch (mode) {
      case 'front': cam.position.set(f.x + 2.6, 2.3, f.z + L * 0.5 + 3.6); look.set(f.x, 0.55, f.z + 0.2); break;
      case 'rear': cam.position.set(f.x - 2.6, 2.3, f.z - L * 0.5 - 3.6); look.set(f.x, 0.55, f.z - 0.2); break;
      case 'side': cam.position.set(f.x + 7.5, 1.2, f.z + 0.2); look.set(f.x, 0.7, f.z); break;
      case 'close': cam.position.set(f.x + 1.6, 1.25, f.z + L * 0.5 + 1.9); look.set(f.x + 0.2, 0.55, f.z + L * 0.3); break;
      case 'top': cam.position.set(f.x + 4.5, 7.5, f.z + 3.5); look.set(f.x, 0.3, f.z); break;
      case 'topdown': cam.position.set(f.x, 10, f.z); cam.up.set(0, 0, 1); look.set(f.x, 0, f.z); cam.lookAt(look); cam.up.set(0, 1, 0); return true;
      // LOD check: dolly straight back from 10 m to ~130 m over 9 s (LOD switch logged by --lodLog)
      case 'dolly': { const dd = 10 + Math.min(9, t) * 13.5; cam.position.set(f.x + dd * 0.45, 1.6 + dd * 0.08, f.z + dd * 0.9); look.set(f.x, 0.5, f.z); break; }
      case 'low': cam.position.set(f.x + 4.0, 0.45, f.z + L * 0.7 + 1.0); look.set(f.x, 0.8, f.z); break;
      case 'row': cam.position.set(-3, 5.5, 13.5); look.set(0, 0.4, 0); break;
      case 'rowrear': cam.position.set(3, 5.0, -12.5); look.set(0, 0.4, 0); break;
      default: { const a = t * 0.25; cam.position.set(Math.sin(a) * 15, 4.2, Math.cos(a) * 12); look.set(0, 0.5, 0); }
    }
    cam.lookAt(look);
    return true;
  });

  // ---- demo: dents, flapping/detaching parts, glass, ragdolls
  const demo = !(args.demo === '0' || args.demo === 0 || args.demo === 'false');
  const ragdolls = [];
  let nextEvent = 1.2, step = 0, repairedAt = -1, remoteStep = -1;
  const partsOrder = ['hood', 'doorL', 'bumperF', 'trunk', 'mirrorL', 'spoiler', 'doorR', 'bumperR', 'mirrorR'];
  const doEvent = () => {
    const e = entries[step % n];
    if (!e || e.extra) { step++; return; }
    const m = e.model, d = e.spec.dims;
    const kind = step % 4;
    step++;
    const spots = [
      [d.width * 0.45, 0.1, d.length * 0.47, -0.6, 0, -1], [d.width * 0.5, 0.15, 0.2, -1, 0, 0], [-d.width * 0.45, 0.1, -d.length * 0.47, 0.5, 0, 1],
      [0, d.height - d.wheelRadius, -0.3, 0, -1, 0], [-d.width * 0.5, 0.2, 0.8, 1, 0, 0], [0, 0.2, d.length * 0.5, 0, 0, -1],
    ];
    const s = spots[(step * 5) % spots.length];
    const shattered = m.applyDeformation(new THREE.Vector3(s[0], s[1], s[2]), new THREE.Vector3(s[3], s[4], s[5]), 0.8 + Math.random() * 0.9);
    if (shattered) ctx.fx?.glass?.(shattered[0], new THREE.Vector3(0, 2, 0));
    m.setDamageLevel(Math.min(1, m.damageLevel + 0.18));
    if (kind === 1 || kind === 3) {
      let name = m.takePendingDetach();
      if (!name) for (const p of partsOrder) { const st = m.partState(p); if (st && !st.detached) { name = p; break; } }
      const res = name && m.detachPart(name);
      if (res && ctx.debris) {
        const v = new THREE.Vector3((Math.random() - 0.5) * 6, 6 + Math.random() * 4, (Math.random() - 0.5) * 6);
        ctx.debris.spawn({ object: res.object, halfExtents: res.halfExtents, position: res.object.position, quaternion: res.object.quaternion, velocity: v, angularVelocity: new THREE.Vector3(Math.random() * 6 - 3, Math.random() * 6 - 3, Math.random() * 6 - 3), mass: res.mass, lifetime: 14 });
      }
    }
    if (kind === 2) m.shatterGlass(Math.random() < 0.5 ? 'windshield' : 'all');
    if (kind === 0 || kind === 2) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 4, 9 + Math.random() * 5, 12 + Math.random() * 6);
      const ej = m.ejectDriver(ctx, v, { shatter: kind === 2 });
      if (ej) { ragdolls.push({ rd: ej.ragdoll, model: m }); if (ej.glass.length) ctx.fx?.glass?.(ej.glass[0], v); }
      while (ragdolls.length > 8) { const o = ragdolls.shift(); o.rd.dispose(); o.model.setDriverVisible(true); }
    }
    if (step % (n * 3) === 0 && repairedAt !== step) { repairedAt = step; for (const en of entries) en.model.repair(); }
  };

  return {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false,
    fixedUpdate() {},
    postPhysics(dt) { for (const r of ragdolls) { try { r.rd.fixedUpdate(dt); } catch (e) { console.error(e); } } },
    update(dt) {
      t += dt;
      env.update(dt, camera);
      if (demo) { nextEvent -= dt; if (nextEvent <= 0) { nextEvent = 1.6; try { doEvent(); } catch (e) { console.error('[cars dev] event failed', e && e.stack || e); } } }
      const headOn = !(args.lights === '0' || args.lights === 0);
      // --remoteTest: cars behave like REMOTE multiplayer cars (isLocal=false) whose replicated zone damage (Car.damage,
      // from the net 'dz' field) rises in steps: front, rear, left, right, ... -> CarModel derives deterministic dents
      if (args.remoteTest) {
        const step = Math.floor(t / 0.35);
        if (step !== remoteStep && step < 12) {
          remoteStep = step;
          for (const e of entries) {
            e.fake.isLocal = false;
            e.fake.damage ||= { front: 0, rear: 0, left: 0, right: 0 };
            const zn = ['front', 'left', 'rear', 'right'][step % 4];
            e.fake.damage[zn] = Math.min(1, e.fake.damage[zn] + 0.22);
          }
        }
      }
      for (const e of entries) {
        e.bounce += dt;
        e.fake.velocity.set(0, Math.sin(e.bounce * 7 + e.x) * 1.6, Math.sin(e.bounce * 1.3) * 3);
        e.fake.quaternion.copy(e.model.root.quaternion);
        const steer = demo ? Math.sin(t * 0.8 + e.x) * 0.35 : 0;
        for (let i = 0; i < 4; i++) e.model.setWheelState(i, { steer: i < 2 ? steer : 0, spin: t * 2, compression: 0.3, suspOffset: 0 });
        e.model.update(dt, e.fake);
        e.model.setLights({ brake: demo && Math.floor(t / 4) % 2 === 1, head: headOn });
        if (args.lodLog && e.model.lodLevel !== e.lastLod) { if (e.lastLod !== undefined) console.log(`[lod] t=${t.toFixed(2)} ${e.spec.id} -> ${e.model.lodLevel} (cam dist ${camera.position.distanceTo(e.model.root.position).toFixed(1)} m)`); e.lastLod = e.model.lodLevel; }
      }
      for (const r of ragdolls) { try { r.rd.update(dt); } catch (e) { console.error(e); } }
    },
    isOver() { return false; },
    dispose() {
      ctx.cameraRig?.setOverride?.(null);
      camera.fov = fov0; camera.updateProjectionMatrix();
      for (const r of ragdolls) r.rd.dispose();
      for (const e of entries) { e.model.dispose(); if (e.body) physics.removeBody(e.body); }
      physics.removeBody(gb);
      if (scene.environment === envTex) scene.environment = null;
      envTex?.dispose();
      for (const o of own) o.dispose?.();
      env.dispose();
    },
  };
}
