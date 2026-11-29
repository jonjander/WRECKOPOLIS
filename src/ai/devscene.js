// Dev/test scene for the AI module (owned by AI). Run with:
//   electron . --dev=ai [--track=downtown] [--n=12] [--cars=brute,bug,...] [--aiMode=race|derby|runup] [--pers=Pro]
//               [--aiTrack=twisty] (narrow city-style test circuit: 90-degree corners, hairpin, 8-11 m wide)
//               [--laps=3] [--follow=<carIndex>] [--shot=scratch/x.png --shotAt=5] [--exitAfter=60] [--aiTrace=<name|spec|#>]
//               [--cpu=easy|normal|hard|adaptive] (CPU difficulty preset for every car; same roster for A/B lap times)
// Spawns AI-only cars on a real track (no countdown, GO immediately), respawns on wantsReset like a mode,
// and logs per-car lap times / stuck / resets / collisions via telemetry (always enabled here).
// When the event finishes (--laps) it prints the final table and, with --exitAfter, the app quits as usual.
import * as THREE from 'three';
import { buildTrack, TrackPath } from '../world/Track.js';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { createEnvironment } from '../world/environment.js';
import { getTrackDef } from '../world/tracks.js';
import { Car } from '../vehicle/Car.js';
import { CAR_SPECS, getSpec, CAR_COLORS } from '../vehicle/specs.js';
import { makeRng } from '../core/rng.js';
import { bus } from '../core/events.js';
import { AIDriver } from './AIDriver.js';
import { telemetry } from './telemetry.js';

export async function run(ctx, args) {
  telemetry.init(); telemetry.enabled = true; telemetry.reset();
  const aiMode = String(args.aiMode || 'race');
  const def = getTrackDef(args.track || (aiMode === 'derby' ? 'scrapbowl' : 'downtown'));
  ctx.def = { kind: 'dev', seed: def.seed };
  const track = args.aiTrack === 'twisty' ? buildTwisty(ctx) : await buildTrack(def, ctx);
  const n = Math.max(1, parseInt(args.n || (aiMode === 'runup' ? 1 : 12), 10));
  const specList = args.cars ? String(args.cars).split(',') : CAR_SPECS.map((s) => s.id);
  const rng = makeRng(String(args.seed || 'aidev'));
  const cars = new Map(), ais = new Map();
  const list = [];
  for (let i = 0; i < n; i++) {
    const sp = track.spawnPoints[i % track.spawnPoints.length];
    const spec = getSpec(specList[i % specList.length]);
    const car = new Car({ ctx, spec, id: 'dev' + i, playerId: 'dev' + i, name: `${spec.id}${i}`, color: CAR_COLORS[i % CAR_COLORS.length], position: sp.position, quaternion: sp.quaternion, isLocal: true });
    try { ctx.fx?.attachCar?.(car); } catch {}
    cars.set(car.id, car);
    const ai = new AIDriver(car, { track, mode: null, rng: rng.fork(car.id), personality: args.pers ? String(args.pers) : null, difficulty: args.cpu ? String(args.cpu) : null });
    if (aiMode === 'derby') ai.behavior = 'derby';
    if (aiMode === 'runup') {
      ai.behavior = 'stunt-runup';
      const s = track.path.sample(0.02);
      ai.setLine(sp.position, s.tangent);
    }
    ais.set(car.id, ai);
    list.push(car);
    console.log(`[aidev] ${car.name} -> ${ai.personality.name} skill=${ai.skill.toFixed(2)} aggr=${ai.aggression.toFixed(2)} cpu=${ai.cpuLevel || 'neutral'}`);
  }
  const followIdx = args.follow !== undefined ? parseInt(args.follow, 10) : 0;
  ctx.cameraRig.setTarget(list[Math.min(list.length - 1, followIdx)]);
  if (args.spectate) ctx.cameraRig.setSpectator(true, { cars, track, mode: null });

  const scene = {
    def: ctx.def, cars, ais, localCar: null, localFinished: false, track, elapsed: 0, started: true,
    progress: new Map(),
    respawn(car) {
      const cl = track.path.getClosest(car.position);
      const r = track.getRespawn(cl.t);
      car.reset(r.position, r.quaternion);
      bus.emit('car:respawn', { car });
    },
    fixedUpdate(dt) {
      this.elapsed += dt;
      for (const [id, ai] of ais) {
        const car = cars.get(id);
        ai.fixedUpdate(dt, { cars, mode: this });
        if (ai.wantsReset) { this.respawn(car); ai.wantsReset = false; }
      }
      for (const car of cars.values()) {
        car.fixedUpdate(dt);
        if (car.position.y < track.bounds.min.y) this.respawn(car);
      }
      track.fixedUpdate(dt);
    },
    postPhysics(dt) { for (const car of cars.values()) car.postPhysics(dt); },
    update(dt, alpha) {
      for (const car of cars.values()) car.update(dt, alpha);
      track.update(dt, ctx.camera);
    },
    getHudState() { return { kind: 'dev', started: true, countdown: 0 }; },
    isOver() { return false; },
    dispose() {
      telemetry.summary(true);
      for (const ai of ais.values()) ai.dispose();
      for (const car of cars.values()) { try { ctx.fx?.detachCar?.(car); } catch {} car.dispose(); }
      track.dispose();
    },
  };
  return scene;
}

/** Narrow, twisty test circuit (AI robustness: 90-degree city corners, hairpin, chicane, varying width). */
function buildTwisty(ctx) {
  const { scene, physics } = ctx;
  const P = [[0, 0], [70, 0], [86, 4], [94, 18], [94, 60], [88, 74], [72, 80], [56, 84], [48, 98], [48, 126], [40, 140], [24, 146], [8, 140], [2, 126],
    [-6, 112], [-22, 108], [-36, 116], [-48, 126], [-62, 122], [-66, 106], [-60, 90], [-46, 80], [-40, 64], [-46, 46], [-58, 34], [-62, 16], [-50, 2], [-26, -2]];
  const pts = P.map(([x, z]) => new THREE.Vector3(x * 1.4, 0, z * 1.4));
  const widths = pts.map((_, i) => (i % 5 === 0 ? 8 : i % 3 === 0 ? 11 : 9.5));
  const path = new TrackPath(pts, 10);
  for (let i = 0; i < path.samples.length; i++) { const f = i / path.samples.length * widths.length; const a = Math.floor(f) % widths.length, b = (a + 1) % widths.length; path.samples[i].width = widths[a] + (widths[b] - widths[a]) * (f - Math.floor(f)); }
  const group = new THREE.Group(); scene.add(group);
  const env = createEnvironment(scene, { timeOfDay: 'day' });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), new THREE.MeshStandardMaterial({ color: 0x5a6a4a }));
  ground.rotation.x = -Math.PI / 2; group.add(ground);
  const gb = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  physics.register(physics.world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), gb), { kind: 'static', material: 'concrete', surface: 'asphalt' });
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xd8c070 });
  const S = path.samples, n = S.length, step = 3;
  for (let i = 0; i < n; i += step) {
    const s0 = path.sample(i / n), s1 = path.sample(((i + step) % n) / n);
    const w0 = S[i].width / 2 + 0.5, w1 = S[(i + step) % n].width / 2 + 0.5;
    for (const side of [-1, 1]) {
      const a = s0.position.clone().addScaledVector(s0.right, side * w0), b = s1.position.clone().addScaledVector(s1.right, side * w1);
      const mid = a.clone().add(b).multiplyScalar(0.5), len = a.distanceTo(b);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(b.x - a.x, b.z - a.z));
      physics.register(physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.4, 1, len / 2 + 0.25).setTranslation(mid.x, 1, mid.z).setRotation(q).setFriction(0.3).setCollisionGroups(DEFAULT_GROUPS.static), gb), { kind: 'static', material: 'concrete' });
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2, len + 0.5), wallMat); m.position.copy(mid); m.position.y = 1; m.quaternion.copy(q); group.add(m);
    }
  }
  const spawnPoints = [];
  for (let i = 0; i < 24; i++) {
    const s = path.sample(1 - (8 + i * 5.5) / path.length);
    const pos = s.position.clone().addScaledVector(s.right, (i % 2 ? 1 : -1) * 2.2); pos.y = 1;
    spawnPoints.push({ position: pos, quaternion: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.tangent.clone().setY(0).normalize()) });
  }
  return {
    def: { id: 'twisty' }, path, isArena: false, spawnPoints, checkpoints: [],
    bounds: { min: new THREE.Vector3(-500, -20, -500), max: new THREE.Vector3(500, 200, 500) },
    getRespawn(t) { const s = path.sample(t); const p = s.position.clone(); p.y += 1.2; return { position: p, quaternion: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.tangent.clone().setY(0).normalize()) }; },
    fixedUpdate() {}, update(dt, cam) { env.update(dt, cam); },
    dispose() { scene.remove(group); env.dispose(); group.traverse((o) => o.geometry?.dispose?.()); },
  };
}
