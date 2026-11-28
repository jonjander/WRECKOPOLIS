// STUB (owned by UI/CAMERA agent): player cameras + spectator director.
//
// Contract:
//   const rig = new CameraRig(camera)
//   rig.setTarget(car)                  follow this car (local player usually)
//   rig.cycleMode()                     chase near / chase far / hood / bumper (player input 'camera')
//   rig.lookBack = bool
//   rig.setSpectator(on, { cars, track, mode })   auto-director: picks interesting cars + cinematic angles
//   rig.spectateNext() / rig.spectatePrev()       manual override in spectator
//   rig.setOverride(fn|null)            modes can take over the camera (e.g. stunt ragdoll follow cam, podium): fn(camera, dt) -> bool handled
//   rig.shake(intensity, duration)      (also listens to bus 'camera:shake')
//   rig.fovKick                         extra FOV (nitro), set by game each frame from car.nitroActive
//   rig.update(dt)
import * as THREE from 'three';
import { bus } from '../core/events.js';

export class CameraRig {
  constructor(camera) {
    this.camera = camera; this.target = null; this.mode = 0; this.lookBack = false; this.override = null;
    this.spectator = false; this.fovKick = 0;
    this._pos = new THREE.Vector3(); this._look = new THREE.Vector3(); this._init = false;
    this._shake = 0;
    this._off = bus.on('camera:shake', ({ intensity = 0.5, duration = 0.4 } = {}) => this.shake(intensity, duration));
  }
  setTarget(car) { this.target = car; this._init = false; }
  cycleMode() { this.mode = (this.mode + 1) % 2; }
  setSpectator(on, opts = {}) { this.spectator = on; this.specOpts = opts; }
  spectateNext() {} spectatePrev() {}
  setOverride(fn) { this.override = fn; }
  shake(intensity = 0.5, duration = 0.4) { this._shake = Math.max(this._shake, intensity); }
  update(dt) {
    const cam = this.camera;
    if (this.override && this.override(cam, dt)) return;
    const car = this.target; if (!car) return;
    const fwd = car.forward.clone(); fwd.y = 0; fwd.normalize();
    const dist = this.mode === 0 ? 7 : 10, h = this.mode === 0 ? 2.6 : 3.5;
    const dir = this.lookBack ? -1 : 1;
    const desired = car.position.clone().addScaledVector(fwd, -dist * dir); desired.y += h;
    if (!this._init) { this._pos.copy(desired); this._init = true; }
    this._pos.lerp(desired, 1 - Math.exp(-dt * 8));
    cam.position.copy(this._pos);
    if (this._shake > 0) { cam.position.x += (Math.random() - 0.5) * this._shake; cam.position.y += (Math.random() - 0.5) * this._shake; this._shake = Math.max(0, this._shake - dt * 2); }
    this._look.copy(car.position).addScaledVector(fwd, 3 * dir); this._look.y += 1;
    cam.lookAt(this._look);
    cam.fov = 70 + this.fovKick * 15; cam.updateProjectionMatrix();
  }
  dispose() { this._off(); }
}
