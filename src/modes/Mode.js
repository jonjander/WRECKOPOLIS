// STUB/BASE (owned by MODES agent): base class for all game modes (race, derby, stunts, attract/demo).
//
// Lifecycle (driven by Game):
//   const mode = createMode(eventDef, ctx)
//   await mode.load()                 build track/arena, spawn cars for every session player (deterministic from def.seed)
//   mode.start(startAtNetTimeMs)      countdown runs until ctx.net.time() >= startAt, then GO
//   each fixed step:  mode.fixedUpdate(dt) -> physics.step(dt) -> mode.postPhysics(dt)
//   each frame:       mode.update(dt, alpha)
//   mode.localFinished  (bool) -> Game reports session.reportResult(mode.getLocalResult())
//   mode.isOver()       (bool, leader decides event end; mode can compute from session results + timers)
//   mode.getHudState()  -> object consumed by UI HUD (see UI contract)
//   mode.dispose()
//
// ctx = { game, renderer, scene, camera, cameraRig, physics, fx, debris, audio, ui, net, session, replicator, input, def, quality }
import * as THREE from 'three';
import { bus, Subscriptions } from '../core/events.js';
import { Car } from '../vehicle/Car.js';
import { getSpec } from '../vehicle/specs.js';
import { AIDriver } from '../ai/AIDriver.js';
import { makeRng } from '../core/rng.js';

export class Mode {
  constructor(def, ctx) {
    this.def = def; this.ctx = ctx;
    this.cars = new Map();       // carId -> Car
    this.ais = new Map();        // carId -> AIDriver
    this.localCar = null;
    this.track = null;
    this.startAt = null;
    this.started = false;        // GO has happened
    this.localFinished = false;
    this.subs = new Subscriptions();
    this.rng = makeRng(def.seed || 1);
    this.elapsed = 0;            // seconds since GO
  }

  get kind() { return this.def.kind; }

  async load() {}

  /** Create cars for all session players at the given spawn points (sorted by stable player order). */
  spawnCars(spawnPoints) {
    const { session, net, replicator, scene, audio, fx } = this.ctx;
    const players = Object.values(session.state.players).filter((p) => !p.spectator)
      .sort((a, b) => (a.isAI - b.isAI) || (a.joinedAt - b.joinedAt) || a.id.localeCompare(b.id));
    players.forEach((p, i) => {
      const sp = spawnPoints[i % spawnPoints.length];
      const car = new Car({
        ctx: this.ctx, spec: getSpec(p.carId), id: p.id, playerId: p.id, name: p.name, color: p.color,
        position: sp.position, quaternion: sp.quaternion, isLocal: p.ownerId === net.localId,
      });
      this.cars.set(car.id, car);
      replicator.addCar(car, p.ownerId);
      audio.attachCar(car);
      fx.attachCar(car);
      if (p.isAI) this.ais.set(car.id, new AIDriver(car, { track: this.track, mode: this, skill: 0.5 + this.rng.next() * 0.5, aggression: this.rng.next(), rng: this.rng.fork(p.id) }));
      if (p.id === net.localId) this.localCar = car;
    });
  }

  start(startAt) { this.startAt = startAt; }

  /** Local player input -> local car controls (respect countdown). */
  applyLocalInput(dt) {
    const car = this.localCar; if (!car || !car.isLocal) return;
    const inp = this.ctx.input.getDriveInput(dt);
    const go = this.started;
    car.controls.throttle = go ? inp.throttle : 0;
    car.controls.brake = go ? inp.brake : inp.brake;
    car.controls.steer = inp.steer;
    car.controls.handbrake = go ? inp.handbrake : true;
    car.controls.nitro = go && inp.nitro;
    if (inp.reset && go) this.respawnCar(car);
    this.ctx.cameraRig.lookBack = inp.lookBack;
  }

  respawnCar(car) {
    if (!this.track) return;
    const cl = this.track.path.getClosest(car.position);
    const r = this.track.getRespawn(cl.t);
    car.reset(r.position, r.quaternion);
    bus.emit('car:respawn', { car });
  }

  fixedUpdate(dt) {
    const net = this.ctx.net;
    if (!this.started && this.startAt !== null && net.time() >= this.startAt) { this.started = true; bus.emit('mode:go', { mode: this }); }
    if (this.started) this.elapsed += dt;
    this.applyLocalInput(dt);
    for (const [id, ai] of this.ais) {
      const car = this.cars.get(id);
      if (!car || !car.isLocal) continue;
      if (!this.started) { car.controls.throttle = 0; car.controls.brake = 1; car.controls.handbrake = true; continue; }
      ai.fixedUpdate(dt, { cars: this.cars, mode: this });
      if (ai.wantsReset) { this.respawnCar(car); ai.wantsReset = false; ai._stuck = 0; }
    }
    for (const car of this.cars.values()) {
      car.fixedUpdate(dt);
      if (car.isLocal && this.track && car.position.y < this.track.bounds.min.y) this.respawnCar(car);
    }
    this.ctx.replicator.fixedUpdate(dt);
    this.track?.fixedUpdate(dt);
  }

  postPhysics(dt) { for (const car of this.cars.values()) car.postPhysics(dt); }

  update(dt, alpha) {
    for (const car of this.cars.values()) car.update(dt, alpha);
    this.track?.update(dt, this.ctx.camera);
  }

  /** Seconds left in countdown (or 0). */
  countdown() { return this.startAt === null ? 99 : Math.max(0, (this.startAt - this.ctx.net.time()) / 1000); }

  getLocalResult() { return { playerId: this.ctx.net.localId }; }
  isOver() { return false; }
  getHudState() {
    const c = this.localCar;
    return { kind: this.kind, countdown: this.countdown(), started: this.started, speedKmh: c ? c.speedKmh : 0, rpm: c?.rpm, maxRpm: c?.maxRpm, gear: c?.gear, nitro: c?.nitro ?? 0, health: c?.health ?? 1 };
  }

  dispose() {
    this.subs.dispose();
    for (const ai of this.ais.values()) ai.dispose();
    for (const car of this.cars.values()) { this.ctx.audio.detachCar(car); this.ctx.fx.detachCar(car); car.dispose(); }
    this.cars.clear();
    this.track?.dispose();
  }
}
