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
//   postStep                         [fn(dt)] called at the start of fixedUpdate = right after physics.step + postPhysics
//                                    (PropSystem uses it to clamp separation speeds)
// Box pieces simulate for their lifetime, then (FIX-NORESPAWN) settle into static RUBBLE instead of fading away: no
// physics body, one extra instanced draw for all of it, kept for the whole event so smashed stuff is still lying there
// on the next lap. Rubble is capped per quality (the oldest piece far from the camera is recycled) and an explosion
// kicks nearby rubble back into flying debris. Object pieces (car parts, spawn()) keep the old fade-out.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { bus } from '../core/events.js';
import { args as cliArgs } from '../core/env.js';

const LOG = (() => { try { const a = cliArgs(); return !!(a.propScan || a.stats); } catch { return false; } })();

const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _c = new THREE.Color();
const POOL = { low: 140, medium: 260, high: 420 };
const RUBBLE = { low: 1500, medium: 2500, high: 4000 }; // static instances only (12 tris each, no bodies, uploaded on change)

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
    this.postStep = [];
    // static rubble (settled box pieces): same geometry/material, its own instanced mesh, uploaded per changed instance
    this.maxRubble = RUBBLE[q] ?? 900;
    this.rubble = [];        // {i, x, y, z, qx, qy, qz, qw, hx, hy, hz, color} oldest first
    this.rubbleFree = [];
    if (this.maxRubble > 0) {
      this.rmesh = new THREE.InstancedMesh(geo, this.mat, this.maxRubble);
      this.rmesh.name = 'debrisRubble';
      this.rmesh.castShadow = q === 'high'; this.rmesh.receiveShadow = false; this.rmesh.frustumCulled = false;
      for (let i = 0; i < this.maxRubble; i++) { this.rmesh.setMatrixAt(i, _zero); this.rmesh.setColorAt(i, _c.set(0xffffff)); this.rubbleFree.push(this.maxRubble - 1 - i); }
      this.rmesh.count = 0;
      ctx.scene?.add(this.rmesh);
      this.rubbleHigh = 0;
    }
    this.stats = { toRubble: 0, rubbleRecycled: 0, rubbleKicked: 0 };
    // If a Track's PropSystem exists it calls blast() itself; otherwise react to explosions here.
    this.autoBlast = true;
    this._off = bus.on('explosion', (e) => { if (this.autoBlast && e && e.position) this.blast(e.position, e.radius || 10, e.force || 12); });
  }

  get count() { return this.live.length + this.items.length; }
  get rubbleCount() { return this.rubble.length; }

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
      else { idx = this.live[0]; this._retire(this.boxes[idx], true); idx = this.free.pop(); }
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
      b.color = _c.getHex();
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
      // rubble inside the blast flies again (as many as the live pool has room for)
      if (this.rubble.length) {
        for (let k = this.rubble.length - 1; k >= 0 && this.free.length; k--) {
          const r = this.rubble[k];
          const dx = r.x - center.x, dy = r.y - center.y, dz = r.z - center.z;
          if (dx * dx + dy * dy + dz * dz > r2) continue;
          this.rubble.splice(k, 1);
          this._rubbleClear(r);
          const b = this.spawnBox({ halfExtents: { x: r.hx, y: r.hy, z: r.hz }, color: r.color, position: _p.set(r.x, r.y, r.z), quaternion: _q.set(r.qx, r.qy, r.qz, r.qw), mass: Math.max(0.3, r.hx * r.hy * r.hz * 8 * 300), lifetime: 9 });
          if (b && b.body) kick(b.body);
          this.stats.rubbleKicked++;
        }
      }
    } catch (e) { console.error('[debris] blast failed', e); }
  }

  /** End of a box piece's physics life: settle into rubble if it is (nearly) at rest, else free it. */
  _retire(b, allowFree = true) {
    if (!b.active) return;
    let slow = true;
    if (b.body) { try { const v = b.body.linvel(); slow = b.body.isSleeping() || v.x * v.x + v.y * v.y + v.z * v.z < 1.5; } catch { slow = false; } }
    if (this.rmesh && (slow || !allowFree)) this._toRubble(b);
    else this._freeBox(b);
  }

  _toRubble(b) {
    const body = b.body;
    if (!body || !this.rmesh) { this._freeBox(b); return; }
    let t, r;
    try { t = body.translation(); r = body.rotation(); } catch { this._freeBox(b); return; }
    if (t.y < -60) { this._freeBox(b); return; }
    let ri;
    if (this.rubbleFree.length) ri = this.rubbleFree.pop();
    else {
      // full: recycle the oldest piece that is far from the camera (else the oldest)
      const cam = this.ctx.camera?.position;
      let k = 0;
      if (cam) for (let j = 0; j < Math.min(64, this.rubble.length); j++) { const o = this.rubble[j]; if ((o.x - cam.x) ** 2 + (o.z - cam.z) ** 2 > 80 * 80) { k = j; break; } }
      const old = this.rubble.splice(k, 1)[0];
      ri = old.i;
      this.stats.rubbleRecycled++;
    }
    const it = { i: ri, x: t.x, y: t.y, z: t.z, qx: r.x, qy: r.y, qz: r.z, qw: r.w, hx: b.hx, hy: b.hy, hz: b.hz, color: b.color ?? 0xaaaaaa };
    _p.set(t.x, t.y, t.z); _q.set(r.x, r.y, r.z, r.w); _s.set(b.hx * 2, b.hy * 2, b.hz * 2);
    _m.compose(_p, _q, _s);
    this.rmesh.setMatrixAt(ri, _m);
    this.rmesh.setColorAt(ri, _c.set(it.color));
    if (ri + 1 > this.rubbleHigh) { this.rubbleHigh = ri + 1; this.rmesh.count = this.rubbleHigh; }
    this.rmesh.instanceMatrix.addUpdateRange(ri * 16, 16); this.rmesh.instanceMatrix.needsUpdate = true;
    this.rmesh.instanceColor.addUpdateRange(ri * 3, 3); this.rmesh.instanceColor.needsUpdate = true;
    this.rubble.push(it);
    this.stats.toRubble++;
    this._freeBox(b);
  }

  _retireIfSlow(b) {
    if (!b.body) { this._freeBox(b); return; }
    try { const v = b.body.linvel(); if (b.body.isSleeping() || v.x * v.x + v.y * v.y + v.z * v.z < 0.6) this._toRubble(b); } catch { this._freeBox(b); }
  }

  _rubbleClear(r) {
    this.rmesh.setMatrixAt(r.i, _zero);
    this.rmesh.instanceMatrix.addUpdateRange(r.i * 16, 16); this.rmesh.instanceMatrix.needsUpdate = true;
    this.rubbleFree.push(r.i);
  }

  fixedUpdate(dt) {
    for (let i = 0; i < this.postStep.length; i++) { try { this.postStep[i](dt); } catch (e) { console.error('[debris] postStep', e); } }
    if (LOG && (this._n = (this._n || 0) + 1) % 600 === 0) console.log(`[debris] live=${this.live.length} rubble=${this.rubble.length}/${this.maxRubble} settled=${this.stats.toRubble} recycled=${this.stats.rubbleRecycled} kicked=${this.stats.rubbleKicked} objects=${this.items.length}`);
    for (let k = this.live.length - 1; k >= 0; k--) {
      const b = this.boxes[this.live[k]];
      b.age += dt;
      // settled -> rubble; still tumbling -> a few more seconds, then rubble anyway (or freed if it is still flying)
      if (b.age > b.life) { if (this.rmesh) { if (b.age > b.life + 8) this._retire(b, true); else if (b.asleep || b.age > b.life + 0.5) this._retireIfSlow(b); } else this._freeBox(b); }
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
        const fading = !this.rmesh && fadeLeft < 0.8; // with rubble, pieces never fade: they settle and stay
        if (b.asleep && !fading) continue;
        const body = b.body;
        const t = body.translation();
        // far from the camera: keep simulating (it becomes rubble where it lands); only the old pool mode despawns
        if ((!this.rmesh && (t.x - cx) * (t.x - cx) + (t.z - cz) * (t.z - cz) > 220 * 220) || t.y < -60) { this._freeBox(b); dirty = true; continue; }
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
    if (this.rmesh) { this.rmesh.parent?.remove(this.rmesh); this.rmesh.dispose?.(); this.rmesh = null; }
    this.rubble.length = 0; this.rubbleFree.length = 0; this.postStep.length = 0;
    this.mesh.geometry.dispose(); this.mat.dispose(); this.mesh.dispose?.();
  }
}
