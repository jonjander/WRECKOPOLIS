// Dev/test scene for the AI module (owned by AI). Run with:
//   electron . --dev=ai [--track=downtown] [--n=12] [--cars=brute,bug,...] [--aiMode=race|derby|runup] [--pers=Pro]
//               [--laps=3] [--follow=<carIndex>] [--shot=scratch/x.png --shotAt=5] [--exitAfter=60] [--aiTrace=<name|spec|#>]
// Spawns AI-only cars on a real track (no countdown, GO immediately), respawns on wantsReset like a mode,
// and logs per-car lap times / stuck / resets / collisions via telemetry (always enabled here).
// When the event finishes (--laps) it prints the final table and, with --exitAfter, the app quits as usual.
import * as THREE from 'three';
import { buildTrack } from '../world/Track.js';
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
  const track = await buildTrack(def, ctx);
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
    const ai = new AIDriver(car, { track, mode: null, rng: rng.fork(car.id), personality: args.pers ? String(args.pers) : null });
    if (aiMode === 'derby') ai.behavior = 'derby';
    if (aiMode === 'runup') {
      ai.behavior = 'stunt-runup';
      const s = track.path.sample(0.02);
      ai.setLine(sp.position, s.tangent);
    }
    ais.set(car.id, ai);
    list.push(car);
    console.log(`[aidev] ${car.name} -> ${ai.personality.name} skill=${ai.skill.toFixed(2)} aggr=${ai.aggression.toFixed(2)}`);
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
