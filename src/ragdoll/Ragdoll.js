// STUB (owned by CARS agent) — driver ragdoll. Defines the Ragdoll contract used by stunts + crash ejections.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';

export class Ragdoll {
  /**
   * @param {object} ctx  {scene, physics}
   * @param {object} o
   * @param {THREE.Vector3} o.position  spawn (pelvis) position, world
   * @param {THREE.Quaternion} [o.quaternion]
   * @param {THREE.Vector3} [o.velocity] initial linear velocity
   * @param {string} [o.shirtColor]
   */
  constructor(ctx, { position, quaternion = new THREE.Quaternion(), velocity = new THREE.Vector3(), shirtColor = '#3355aa' } = {}) {
    this.ctx = ctx;
    const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(position.x, position.y, position.z).setLinvel(velocity.x, velocity.y, velocity.z).setCcdEnabled(true);
    this.pelvis = ctx.physics.world.createRigidBody(bd);
    const col = ctx.physics.world.createCollider(RAPIER.ColliderDesc.capsule(0.5, 0.25).setMass(75).setRestitution(0.3).setFriction(0.8).setCollisionGroups(DEFAULT_GROUPS.ragdoll), this.pelvis);
    ctx.physics.register(col, { kind: 'ragdoll', ref: this, material: 'flesh' });
    this.bodies = [this.pelvis];
    this.object = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 1.0, 4, 8), new THREE.MeshStandardMaterial({ color: shirtColor }));
    this.object.castShadow = true;
    ctx.scene.add(this.object);
    this.position = new THREE.Vector3().copy(position);
    this.velocity = new THREE.Vector3().copy(velocity);
    this.restTime = 0;
  }
  /** Fixed step (after physics): update rest detection. */
  fixedUpdate(dt) {
    const v = this.pelvis.linvel(); this.velocity.set(v.x, v.y, v.z);
    this.restTime = this.velocity.length() < 0.6 ? this.restTime + dt : 0;
  }
  /** Render frame: sync meshes. */
  update(dt) {
    const t = this.pelvis.translation(), r = this.pelvis.rotation();
    this.position.set(t.x, t.y, t.z);
    this.object.position.copy(this.position); this.object.quaternion.set(r.x, r.y, r.z, r.w);
  }
  /** Mid-air steering ("body english"): dir = world-space vector, small magnitude. */
  steer(dir, dt) { this.pelvis.applyImpulse({ x: dir.x * 60 * dt, y: 0, z: dir.z * 60 * dt }, true); }
  applyImpulse(imp) { this.pelvis.applyImpulse(imp, true); }
  /** True once the body has basically stopped moving for a while. */
  get isResting() { return this.restTime > 1.2; }
  getPosition() { return this.position; }
  dispose() { for (const b of this.bodies) this.ctx.physics.removeBody(b); this.ctx.scene.remove(this.object); }
}
