// STUB (owned by WORLD agent): pooled physical debris (car parts, planks, glass chunks...).
// Contract: new DebrisSystem(ctx) ; spawn({object, halfExtents, position, quaternion, velocity, angularVelocity, mass, lifetime, collide}) ;
//   fixedUpdate(dt) ; update(dt) ; dispose()
// `object` is a THREE.Object3D already in world space (it will be re-parented to the scene).
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';

export class DebrisSystem {
  constructor(ctx, { maxPieces = 250 } = {}) {
    this.ctx = ctx; this.items = []; this.maxPieces = maxPieces;
  }
  spawn({ object, halfExtents = { x: 0.3, y: 0.1, z: 0.3 }, position, quaternion, velocity = new THREE.Vector3(), angularVelocity = new THREE.Vector3(), mass = 10, lifetime = 20, collide = 'debris' }) {
    const { physics, scene } = this.ctx;
    while (this.items.length >= this.maxPieces) this._remove(this.items[0]);
    const pos = position || object.getWorldPosition(new THREE.Vector3());
    const quat = quaternion || object.getWorldQuaternion(new THREE.Quaternion());
    const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z).setRotation(quat)
      .setLinvel(velocity.x, velocity.y, velocity.z).setAngvel(angularVelocity));
    const col = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z)
      .setMass(mass).setFriction(0.7).setRestitution(0.2)
      .setCollisionGroups(collide === 'prop' ? DEFAULT_GROUPS.prop : DEFAULT_GROUPS.debris), body);
    physics.register(col, { kind: 'debris', ref: null, material: 'metal' });
    if (object.parent) object.parent.remove(object);
    scene.add(object);
    const item = { object, body, age: 0, lifetime };
    this.items.push(item);
    return item;
  }
  fixedUpdate(dt) {
    for (const it of [...this.items]) { it.age += dt; if (it.age > it.lifetime) this._remove(it); }
  }
  update(dt) {
    for (const it of this.items) {
      const t = it.body.translation(), r = it.body.rotation();
      it.object.position.set(t.x, t.y, t.z); it.object.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }
  _remove(it) {
    this.ctx.physics.removeBody(it.body);
    this.ctx.scene.remove(it.object);
    this.items.splice(this.items.indexOf(it), 1);
  }
  dispose() { for (const it of [...this.items]) this._remove(it); }
}
