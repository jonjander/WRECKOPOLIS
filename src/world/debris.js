// WORLD: pooled physical debris (car parts, planks, glass chunks, fruit, bricks...).
// Contract: new DebrisSystem(ctx) ; spawn({object, halfExtents, position, quaternion, velocity, angularVelocity, mass, lifetime, collide}) ;
//   fixedUpdate(dt) ; update(dt) ; dispose()
// `object` is a THREE.Object3D already in world space (it will be re-parented to the scene). If object.userData.disposeOnDespawn
// is true its geometries/materials are disposed when the piece despawns (otherwise the owner keeps them).
// Extra API (WORLD + anyone):
//   spawnBox({halfExtents|size, color, position, quaternion, velocity, angularVelocity, mass, lifetime, material}) -> item|null
//        cheap instanced box piece (planks, bricks, glass shards, fruit chunks). One draw call for all of them.
//   blast(center, radius, force)    radial impulse to all debris within radius (called on bus 'explosion' by the track's PropSystem;
//                                   DebrisSystem also listens to 'explosion' itself when no track is present)
//   count                            live pieces
// Pieces sleep, shrink-fade at end of life, and despawn when far from the camera. Pool size depends on ctx.quality.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { bus } from '../core/events.js';

const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _c = new THREE.Color();
const POOL = { low: 140, medium: 260, high: 420 };

export class DebrisSystem {
  constructor(ctx, { maxPieces } = {}) {
    this.ctx = ctx;
    const q = ctx.quality || 'high';
    this.maxBoxes = maxPieces || POOL[q] || 260;
    this.maxObjects = q === 'low' ? 30 : 70;
    this.items = [];        // object pieces (contract spawn)
    this.boxes = [];        // pooled instanced boxes
    this.free = [];
    this.live = [];         // indices of live boxes in spawn order
    const geo = new THREE.BoxGeometry(1, 1, 1);
    this.mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.05 });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, this.maxBoxes);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true; this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'debrisBoxes';
    for (let i = 0; i < this.maxBoxes; i++) {
      this.mesh.setMatrixAt(i, _zero);
      this.mesh.setColorAt(i, _c.set(0xffffff));
      this.boxes.push({ i, active: false, body: null, age: 0, life: 10, hx: 0.1, hy: 0.1, hz: 0.1, asleep: false });
      this.free.push(this.maxBoxes - 1 - i);
    }
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    ctx.scene?.add(this.mesh);
    this._dirty = true;
    // If a Track's PropSystem exists it calls blast() itself; otherwise react to explosions here.
    this.autoBlast = true;
    this._off = bus.on('explosion', (e) => { if (this.autoBlast && e && e.position) this.blast(e.position, e.radius || 10, e.force || 12); });
  }

  get count() { return this.live.length + this.items.length; }

  spawn({ object, halfExtents = { x: 0.3, y: 0.1, z: 0.3 }, position, quaternion, velocity, angularVelocity, mass = 10, lifetime = 20, collide = 'debris', material = 'metal' }) {
    try {
      const { physics, scene } = this.ctx;
      while (this.items.length >= this.maxObjects) this._removeItem(this.items[0]);
      const pos = position || object.getWorldPosition(new THREE.Vector3());
      const quat = quaternion || object.getWorldQuaternion(new THREE.Quaternion());
      const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
        .setLinearDamping(0.05).setAngularDamping(0.3)
        // one-way contacts (FIX-HANDLING): loose car parts never shove cars (-1, like light props); cosmetic debris yields to props (-2)
        .setDominanceGroup(collide === 'prop' ? -1 : -2);
      if (velocity) bd.setLinvel(velocity.x, velocity.y, velocity.z);
      if (angularVelocity) bd.setAngvel({ x: angularVelocity.x, y: angularVelocity.y, z: angularVelocity.z });
      const body = physics.world.createRigidBody(bd);
      const col = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(Math.max(0.03, halfExtents.x), Math.max(0.03, halfExtents.y), Math.max(0.03, halfExtents.z))
        .setMass(mass).setFriction(0.7).setRestitution(0.2)
        .setCollisionGroups(collide === 'prop' ? DEFAULT_GROUPS.prop : DEFAULT_GROUPS.debris), body);
      const item = { object, body, age: 0, lifetime, baseScale: object.scale.clone() };
      physics.register(col, { kind: 'debris', ref: item, material });
      if (object.parent) object.parent.remove(object);
      object.position.copy(pos); object.quaternion.copy(quat);
      scene.add(object);
      this.items.push(item);
      return item;
    } catch (e) { console.error('[debris] spawn failed', e); return null; }
  }

  /** Cheap instanced box debris piece. */
  spawnBox({ halfExtents, size, color = 0xaaaaaa, position, quaternion, velocity, angularVelocity, mass = 2, lifetime = 9, material = 'wood' }) {
    try {
      const physics = this.ctx.physics;
      let idx;
      if (this.free.length) idx = this.free.pop();
      else { idx = this.live[0]; this._freeBox(this.boxes[idx]); this.free.pop(); }
      const b = this.boxes[idx];
      const hx = halfExtents ? halfExtents.x : size[0] / 2, hy = halfExtents ? halfExtents.y : size[1] / 2, hz = halfExtents ? halfExtents.z : size[2] / 2;
      b.hx = Math.max(0.02, hx); b.hy = Math.max(0.02, hy); b.hz = Math.max(0.02, hz);
      const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(position.x, position.y, position.z).setLinearDamping(0.08).setAngularDamping(0.25)
        .setDominanceGroup(-2); // cosmetic: yields to props (FIX-HANDLING one-way contacts)
      if (quaternion) bd.setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w });
      if (velocity) bd.setLinvel(velocity.x, velocity.y, velocity.z);
      if (angularVelocity) bd.setAngvel({ x: angularVelocity.x, y: angularVelocity.y, z: angularVelocity.z });
      b.body = physics.world.createRigidBody(bd);
      const cd = RAPIER.ColliderDesc.cuboid(Math.max(0.03, b.hx), Math.max(0.03, b.hy), Math.max(0.03, b.hz))
        .setMass(mass).setFriction(0.8).setRestitution(material === 'rubber' ? 0.6 : 0.15).setCollisionGroups(DEFAULT_GROUPS.debris);
      const c = physics.world.createCollider(cd, b.body);
      physics.register(c, { kind: 'debris', ref: b, material });
      b.active = true; b.age = 0; b.life = lifetime * (0.8 + Math.random() * 0.4); b.asleep = false;
      this.mesh.setColorAt(idx, _c.set(color));
      this.mesh.instanceColor.needsUpdate = true;
      this.live.push(idx);
      return b;
    } catch (e) { console.error('[debris] spawnBox failed', e); return null; }
  }

  blast(center, radius = 10, force = 12) {
    const r2 = radius * radius;
    const kick = (body) => {
      const t = body.translation();
      const dx = t.x - center.x, dy = t.y - center.y, dz = t.z - center.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) return;
      const d = Math.sqrt(d2) || 0.01;
      const k = force * (1 - d / radius) * body.mass();
      body.applyImpulse({ x: dx / d * k, y: (Math.max(0, dy / d) + 0.7) * k, z: dz / d * k }, true);
      body.applyTorqueImpulse({ x: (Math.random() - 0.5) * k * 0.2, y: (Math.random() - 0.5) * k * 0.2, z: (Math.random() - 0.5) * k * 0.2 }, true);
    };
    try {
      for (const i of this.live) { const b = this.boxes[i]; if (b.body) { kick(b.body); b.asleep = false; } }
      for (const it of this.items) kick(it.body);
    } catch (e) { console.error('[debris] blast failed', e); }
  }

  fixedUpdate(dt) {
    for (let k = this.live.length - 1; k >= 0; k--) {
      const b = this.boxes[this.live[k]];
      b.age += dt;
      if (b.age > b.life) this._freeBox(b);
    }
    for (let k = this.items.length - 1; k >= 0; k--) {
      const it = this.items[k];
      it.age += dt;
      if (it.age > it.lifetime) this._removeItem(it);
    }
  }

  update(dt) {
    const cam = this.ctx.camera;
    const cx = cam ? cam.position.x : 0, cz = cam ? cam.position.z : 0;
    let dirty = false;
    try {
      for (let k = this.live.length - 1; k >= 0; k--) {
        const idx = this.live[k];
        const b = this.boxes[idx];
        const fadeLeft = b.life - b.age;
        const fading = fadeLeft < 0.8;
        if (b.asleep && !fading) continue;
        const body = b.body;
        const t = body.translation();
        if ((t.x - cx) * (t.x - cx) + (t.z - cz) * (t.z - cz) > 220 * 220 || t.y < -60) { this._freeBox(b); dirty = true; continue; }
        const r = body.rotation();
        const f = fading ? Math.max(0, fadeLeft / 0.8) : 1;
        _p.set(t.x, t.y, t.z); _q.set(r.x, r.y, r.z, r.w); _s.set(b.hx * 2 * f, b.hy * 2 * f, b.hz * 2 * f);
        _m.compose(_p, _q, _s);
        this.mesh.setMatrixAt(idx, _m);
        dirty = true;
        if (!fading && body.isSleeping()) b.asleep = true;
      }
      for (const it of this.items) {
        const t = it.body.translation(), r = it.body.rotation();
        it.object.position.set(t.x, t.y, t.z); it.object.quaternion.set(r.x, r.y, r.z, r.w);
        const left = it.lifetime - it.age;
        if (left < 0.8) it.object.scale.copy(it.baseScale).multiplyScalar(Math.max(0.01, left / 0.8));
      }
    } catch (e) { console.error('[debris] update failed', e); }
    if (dirty || this._dirty) { this.mesh.instanceMatrix.needsUpdate = true; this._dirty = false; }
  }

  _freeBox(b) {
    if (!b.active) return;
    b.active = false;
    if (b.body) { this.ctx.physics.removeBody(b.body); b.body = null; }
    this.mesh.setMatrixAt(b.i, _zero);
    this._dirty = true;
    const k = this.live.indexOf(b.i);
    if (k >= 0) this.live.splice(k, 1);
    this.free.push(b.i);
  }

  _removeItem(it) {
    this.ctx.physics.removeBody(it.body);
    it.object.parent?.remove(it.object);
    if (it.object.userData?.disposeOnDespawn) it.object.traverse((o) => { o.geometry?.dispose?.(); if (o.material && !Array.isArray(o.material)) o.material.dispose?.(); });
    const k = this.items.indexOf(it);
    if (k >= 0) this.items.splice(k, 1);
  }

  dispose() {
    this._off?.();
    for (const it of [...this.items]) this._removeItem(it);
    for (const i of [...this.live]) this._freeBox(this.boxes[i]);
    this.mesh.parent?.remove(this.mesh);
    this.mesh.geometry.dispose(); this.mat.dispose(); this.mesh.dispose?.();
  }
}
