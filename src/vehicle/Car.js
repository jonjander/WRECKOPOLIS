// STUB (owned by VEHICLE agent) — a minimal but drivable raycast car that defines the Car contract.
// The vehicle agent replaces the internals with the real FlatOut-style handling, damage and nitro model,
// keeping every public field/method below (other modules read them).
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { createCarModel } from '../cars/CarModel.js';
import { bus } from '../core/events.js';

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(), _fwd = new THREE.Vector3(), _right = new THREE.Vector3();

export class Car {
  /**
   * @param {object} o
   * @param {object} o.ctx        mode context ({scene, physics, fx, debris, ...})
   * @param {object} o.spec       entry from CAR_SPECS
   * @param {string} o.id         unique car id (usually the owning player's id)
   * @param {string} o.playerId   session player id driving this car (AI players have ids too)
   * @param {string} o.name       display name
   * @param {string} o.color      hex paint color
   * @param {THREE.Vector3} o.position
   * @param {THREE.Quaternion} o.quaternion
   * @param {boolean} [o.isLocal=true] true = simulated authoritatively on this machine
   */
  constructor({ ctx, spec, id, playerId, name, color, position, quaternion, isLocal = true }) {
    this.ctx = ctx; this.spec = spec; this.id = id; this.playerId = playerId ?? id; this.name = name ?? id; this.color = color;
    this.isLocal = isLocal;

    // ---- public state (read by audio/fx/ui/ai/modes) ----
    this.controls = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
    this.position = new THREE.Vector3().copy(position);   // visual (interpolated) position
    this.quaternion = new THREE.Quaternion().copy(quaternion);
    this.velocity = new THREE.Vector3();
    this.forward = new THREE.Vector3(0, 0, 1);
    this.speed = 0;            // m/s along forward (signed)
    this.speedKmh = 0;
    this.rpm = spec.engine.idleRpm;
    this.maxRpm = spec.engine.redline;
    this.gear = 1;
    this.nitro = 0.5;          // 0..1 tank
    this.nitroActive = false;
    this.health = 1;           // 0..1 overall
    this.engineHealth = 1;
    this.damage = { front: 0, rear: 0, left: 0, right: 0 };
    this.wrecked = false;
    this.airborne = false;
    this.airTime = 0;
    this.driverEjected = false;
    this.scraping = 0;         // 0..1 intensity of current metal scrape
    this.wheels = [];          // [{contact, slipLat, slipLong, compression, worldPos, surface, spinSpeed, steer}]

    // ---- physics ----
    const d = spec.dims;
    this.halfExtents = { x: d.width / 2, y: (d.height - d.rideHeight) / 2 * 0.8, z: d.length / 2 };
    const bd = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w })
      .setLinearDamping(0.02).setAngularDamping(0.8).setCcdEnabled(true).setCanSleep(false);
    this.body = ctx.physics.world.createRigidBody(bd);
    const cd = RAPIER.ColliderDesc.cuboid(this.halfExtents.x, this.halfExtents.y, this.halfExtents.z)
      .setTranslation(0, d.rideHeight + this.halfExtents.y - d.wheelRadius, 0)
      .setMass(spec.mass).setFriction(0.4).setRestitution(0.1)
      .setCollisionGroups(DEFAULT_GROUPS.car)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(spec.mass * 15);
    this.collider = ctx.physics.world.createCollider(cd, this.body);
    ctx.physics.register(this.collider, { kind: 'car', ref: this, material: 'metal' });
    // lower center of mass for stability
    this.body.setAdditionalMassProperties(0, { x: 0, y: -0.25, z: 0 }, { x: spec.mass * 0.6, y: spec.mass * 0.8, z: spec.mass * 0.4 }, { x: 0, y: 0, z: 0, w: 1 }, true);

    const hw = d.track / 2, hl = d.wheelbase / 2;
    this.wheelMounts = [
      new THREE.Vector3(hw, 0, hl), new THREE.Vector3(-hw, 0, hl),   // FL, FR  (+Z forward, +X = car's left)
      new THREE.Vector3(hw, 0, -hl), new THREE.Vector3(-hw, 0, -hl), // RL, RR
    ];
    this.suspRest = 0.35;
    for (let i = 0; i < 4; i++) this.wheels.push({ contact: false, slipLat: 0, slipLong: 0, compression: 0, worldPos: new THREE.Vector3(), surface: 'asphalt', spinSpeed: 0, steer: 0, prevDist: this.suspRest, spin: 0 });

    // ---- visuals ----
    this.model = createCarModel(spec, { color });
    this.object = this.model.root;
    ctx.scene.add(this.object);
    this._prevPos = new THREE.Vector3().copy(position);
    this._prevQuat = new THREE.Quaternion().copy(quaternion);
    this._curPos = new THREE.Vector3().copy(position);
    this._curQuat = new THREE.Quaternion().copy(quaternion);
    this._netTarget = null;
  }

  /** Switch between authoritative local simulation and network-driven proxy. */
  setAuthority(isLocal) { this.isLocal = isLocal; }

  /** Fixed-step update BEFORE physics.step. Applies suspension/tire/engine forces for local cars. */
  fixedUpdate(dt) {
    this._prevPos.copy(this._curPos); this._prevQuat.copy(this._curQuat);
    if (!this.isLocal) { this._applyNetTarget(dt); return; }
    const b = this.body, spec = this.spec, d = spec.dims;
    const t = b.translation(), r = b.rotation();
    _q.set(r.x, r.y, r.z, r.w);
    _up.set(0, 1, 0).applyQuaternion(_q);
    _fwd.set(0, 0, 1).applyQuaternion(_q);
    _right.set(1, 0, 0).applyQuaternion(_q);
    const lv = b.linvel();
    this.velocity.set(lv.x, lv.y, lv.z);
    this.speed = this.velocity.dot(_fwd);
    this.speedKmh = Math.abs(this.speed) * 3.6;
    const c = this.controls;
    const steerAngle = -c.steer * 0.55 * (1 - Math.min(0.6, Math.abs(this.speed) / 70));
    const engineForce = spec.mass * 9 * (c.throttle - (this.speed < 1 ? c.brake * 0.6 : 0)) * (this.wrecked ? 0 : 1);
    const nitroOn = c.nitro && this.nitro > 0 && !this.wrecked;
    this.nitroActive = nitroOn;
    if (nitroOn) this.nitro = Math.max(0, this.nitro - dt * 0.25);
    let grounded = 0;
    const k = spec.mass * 9.81 * 1.25 / 4 / 0.12, cdamp = 2 * Math.sqrt(k * spec.mass / 4) * 0.5;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const mount = _v.copy(this.wheelMounts[i]).applyQuaternion(_q).add(t);
      const hit = this.ctx.physics.raycast(mount, { x: -_up.x, y: -_up.y, z: -_up.z }, this.suspRest + d.wheelRadius, DEFAULT_GROUPS.wheelRay, b);
      w.steer = i < 2 ? steerAngle : 0;
      if (!hit) { w.contact = false; w.compression = 0; w.prevDist = this.suspRest; w.worldPos.copy(mount).addScaledVector(_up, -this.suspRest); continue; }
      grounded++;
      w.contact = true;
      w.surface = hit.userData?.surface || 'asphalt';
      const dist = hit.toi - d.wheelRadius;
      const comp = this.suspRest - dist;
      w.compression = Math.max(0, Math.min(1, comp / this.suspRest));
      const vel = (w.prevDist - dist) / dt; w.prevDist = dist;
      let fs = k * comp + cdamp * vel; if (fs < 0) fs = 0;
      w.worldPos.set(hit.point.x, hit.point.y + d.wheelRadius, hit.point.z);
      const p = { x: hit.point.x, y: hit.point.y, z: hit.point.z };
      b.applyImpulseAtPoint({ x: _up.x * fs * dt, y: _up.y * fs * dt, z: _up.z * fs * dt }, p, true);
      // tire frame
      const wf = _fwd.clone().applyAxisAngle(_up, w.steer);
      const wr = new THREE.Vector3().crossVectors(wf, _up);
      const av = b.angvel();
      const rel = new THREE.Vector3(p.x - t.x, p.y - t.y, p.z - t.z);
      const pv = new THREE.Vector3(av.x, av.y, av.z).cross(rel).add(this.velocity);
      const vLat = pv.dot(wr), vLong = pv.dot(wf);
      w.slipLat = vLat; w.slipLong = 0;
      const grip = (c.handbrake && i >= 2 ? 0.35 : 1.1) * fs;
      const fLat = THREE.MathUtils.clamp(-vLat * spec.mass * 0.25 / dt / 4, -grip, grip);
      let fLong = 0;
      if (i >= 2) fLong += engineForce / 2 * (nitroOn ? 1.8 : 1);
      if (c.brake > 0 && this.speed > 1) fLong -= Math.sign(vLong) * c.brake * fs * 0.9;
      fLong -= vLong * 30; // rolling resistance
      b.applyImpulseAtPoint({ x: (wr.x * fLat + wf.x * fLong) * dt, y: (wr.y * fLat + wf.y * fLong) * dt, z: (wr.z * fLat + wf.z * fLong) * dt }, p, true);
      w.spinSpeed = vLong / d.wheelRadius;
    }
    this.airborne = grounded === 0;
    this.airTime = this.airborne ? this.airTime + dt : 0;
    const gearRatio = Math.min(1, Math.abs(this.speed) / 50);
    this.rpm = spec.engine.idleRpm + (spec.engine.redline - spec.engine.idleRpm) * (c.throttle > 0 ? Math.max(gearRatio, 0.3 * c.throttle) : gearRatio);
  }

  /** After physics.step: capture transform for interpolation. */
  postPhysics(dt) {
    const t = this.body.translation(), r = this.body.rotation();
    this._curPos.set(t.x, t.y, t.z); this._curQuat.set(r.x, r.y, r.z, r.w);
    this.forward.set(0, 0, 1).applyQuaternion(this._curQuat);
  }

  /** Per render frame: interpolate visuals. alpha = fraction between last two physics steps. */
  update(dt, alpha = 1) {
    this.position.lerpVectors(this._prevPos, this._curPos, alpha);
    this.quaternion.slerpQuaternions(this._prevQuat, this._curQuat, alpha);
    this.object.position.copy(this.position);
    this.object.quaternion.copy(this.quaternion);
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.spin += w.spinSpeed * dt;
      this.model.setWheelState(i, { steer: w.steer, spin: w.spin, compression: w.compression, suspOffset: -Math.max(0, this.suspRest - w.compression * this.suspRest) });
    }
    this.model.setLights({ brake: this.controls.brake > 0.1, reverse: this.speed < -0.5 });
  }

  /** Teleport/reset (respawn). Clears velocities, keeps damage unless repair=true. */
  reset(position, quaternion, { repair = false } = {}) {
    this.body.setTranslation(position, true);
    this.body.setRotation(quaternion, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this._prevPos.copy(position); this._curPos.copy(position);
    this._prevQuat.copy(quaternion); this._curQuat.copy(quaternion);
    if (repair) { this.health = 1; this.engineHealth = 1; this.wrecked = false; this.damage = { front: 0, rear: 0, left: 0, right: 0 }; }
  }

  addNitro(amount) { this.nitro = Math.min(1, this.nitro + amount); }

  /** Apply damage (0..1 scale of total health) from an external source (explosions, network hit events). */
  applyDamage(amount, { point = null, dir = null } = {}) {
    if (this.wrecked) return;
    this.health = Math.max(0, this.health - amount);
    if (this.health <= 0) { this.wrecked = true; bus.emit('car:wrecked', { car: this }); }
  }

  /** Eject the driver through the windshield. Returns the Ragdoll (or null). Implemented by vehicle agent with src/ragdoll. */
  ejectDriver(launchVelocity = null) { return null; }

  /** Compact network snapshot (owner -> peers). Keep small: called ~20-30x/s. */
  getNetState() {
    const t = this.body.translation(), r = this.body.rotation(), v = this.body.linvel(), w = this.body.angvel();
    const c = this.controls;
    return {
      p: [t.x, t.y, t.z], q: [r.x, r.y, r.z, r.w], v: [v.x, v.y, v.z], w: [w.x, w.y, w.z],
      c: [c.throttle, c.brake, c.steer, c.handbrake ? 1 : 0, this.nitroActive ? 1 : 0],
      h: this.health, n: this.nitro, rpm: this.rpm | 0, wr: this.wrecked ? 1 : 0, dm: 0,
    };
  }

  /** Called by the Replicator each fixed step for REMOTE cars with an interpolated target state (same shape as getNetState()). */
  applyNetTarget(target) { this._netTarget = target; }

  _applyNetTarget(dt) {
    const s = this._netTarget; if (!s) return;
    const b = this.body;
    const t = b.translation();
    // velocity-tracking toward target (keeps collisions physical on this machine)
    const k = 10;
    b.setLinvel({ x: s.v[0] + (s.p[0] - t.x) * k, y: s.v[1] + (s.p[1] - t.y) * k, z: s.v[2] + (s.p[2] - t.z) * k }, true);
    const dx = s.p[0] - t.x, dy = s.p[1] - t.y, dz = s.p[2] - t.z;
    if (dx * dx + dy * dy + dz * dz > 25) b.setTranslation({ x: s.p[0], y: s.p[1], z: s.p[2] }, true);
    b.setRotation({ x: s.q[0], y: s.q[1], z: s.q[2], w: s.q[3] }, true);
    b.setAngvel({ x: s.w[0], y: s.w[1], z: s.w[2] }, true);
    this.controls.throttle = s.c[0]; this.controls.brake = s.c[1]; this.controls.steer = s.c[2]; this.controls.handbrake = !!s.c[3];
    this.nitroActive = !!s.c[4]; this.health = s.h; this.nitro = s.n; this.rpm = s.rpm; this.wrecked = !!s.wr;
    const lv = b.linvel(); this.velocity.set(lv.x, lv.y, lv.z);
    this.speed = this.velocity.dot(this.forward); this.speedKmh = Math.abs(this.speed) * 3.6;
  }

  dispose() {
    this.ctx.physics.removeBody(this.body);
    this.ctx.scene.remove(this.object);
    this.model.dispose();
  }
}
