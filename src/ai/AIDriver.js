// STUB (owned by AI agent): computer-controlled driver. Writes car.controls each fixed step.
//
// Contract:
//   const ai = new AIDriver(car, { track, mode, skill: 0..1, aggression: 0..1, personality?, rng })
//   ai.fixedUpdate(dt, { cars, raceState })   only called when car.isLocal (owner simulates AI)
//      raceState (race): { progress: Map<carId, totalProgress>, leaderProgress }  -> rubber banding
//   ai.behavior = 'race' | 'derby' | 'stunt-runup' | 'idle' | 'autopilot'
//   ai.wantsReset  (bool) — set when stuck/flipped for a while; the mode performs the respawn
//   ai.dispose()
import * as THREE from 'three';

export class AIDriver {
  constructor(car, { track, mode = null, skill = 0.7, aggression = 0.5, rng = null } = {}) {
    this.car = car; this.track = track; this.mode = mode; this.skill = skill; this.aggression = aggression;
    this.behavior = 'race';
    this.wantsReset = false;
    this._t = null; this._stuck = 0;
  }
  fixedUpdate(dt, world = {}) {
    const car = this.car, c = car.controls;
    if (this.behavior === 'idle') { c.throttle = 0; c.brake = 1; c.steer = 0; return; }
    const cl = this.track.path.getClosest(car.position, this._t);
    this._t = cl.t;
    const look = 0.012 + Math.min(0.03, Math.abs(car.speed) / 2500);
    const target = this.track.path.sample(cl.t + look).position;
    const toT = new THREE.Vector3().subVectors(target, car.position); toT.y = 0; toT.normalize();
    const fwd = car.forward.clone(); fwd.y = 0; fwd.normalize();
    const cross = fwd.x * toT.z - fwd.z * toT.x; // < 0 means target is to the LEFT (+X = left convention)
    const dot = fwd.dot(toT);
    c.steer = THREE.MathUtils.clamp(cross * 2.5, -1, 1);
    if (dot < 0) c.steer = cross < 0 ? -1 : 1;
    c.throttle = 0.6 + 0.4 * this.skill;
    c.brake = 0; c.handbrake = false;
    c.nitro = car.nitro > 0.3 && dot > 0.98 && car.speedKmh > 60;
    this._stuck = car.speedKmh < 3 ? this._stuck + dt : 0;
    this.wantsReset = this._stuck > 3;
  }
  dispose() {}
}
