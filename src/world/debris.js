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
//
// FIX-HITCH2 (physics cost of a full debris pool, chain reactions):
//  - box pieces keep their Rapier body for the whole event: a free slot's body is DISABLED, not removed, and re-enabled
//    (moved, resized, re-massed) by the next spawnBox. Removing a body cost ~100 us (25-110 us measured), creating one
//    ~30 us; disable/enable cost ~1 / ~16 us. A 14-piece break into a full pool used to remove 14 + create 14 bodies.
//  - a piece settles into rubble as soon as it has really stopped (asleep, or moved < SLOW_V m/s and turned < SLOW_W
//    rad/s for SETTLE_SLOW s, once it is SETTLE_AGE s old) instead of staying a live body for its whole 8-12 s life.
//    Awake debris on the ground is what costs Rapier time (~4 ms/step for 420 sliding pieces); a resting piece looks the
//    same as rubble.
//  - blast(): a piece kicked by one explosion of a chain is not kicked again for KICK_COOLDOWN s (a 10-barrel chain
//    used to re-kick, i.e. re-wake, every piece within 12 m ten times), positions come from the per-frame cache (no WASM
//    call per live piece), and at most RUBBLE_KICK_MAX rubble pieces (within RUBBLE_KICK_R of the radius) fly again
//    per blast (it used to be "as many as the pool has room for", i.e. up to 400 spawns in one step).
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { bus } from '../core/events.js';
import { args as cliArgs } from '../core/env.js';

const LOG = (() => { try { const a = cliArgs(); return !!(a.propScan || a.stats); } catch { return false; } })();

const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _sv = new THREE.Vector3();
const _c = new THREE.Color();
// scratch {x,y,z(,w)} for Rapier setters (read synchronously, never retained)
const _T = { x: 0, y: 0, z: 0 }, _R = { x: 0, y: 0, z: 0, w: 1 }, _I = { x: 0, y: 0, z: 0 }, _J = { x: 0, y: 0, z: 0 };
const _t3 = (x, y, z) => { _T.x = x; _T.y = y; _T.z = z; return _T; };
const _r4 = (x, y, z, w) => { _R.x = x; _R.y = y; _R.z = z; _R.w = w; return _R; };
const POOL = { low: 140, medium: 260, high: 420 };
const RUBBLE = { low: 1500, medium: 2500, high: 4000 }; // static instances only (12 tris each, no bodies, uploaded on change)
const SETTLE_AGE = 1.2;      // s: youngest age at which a stopped piece becomes rubble (the flight is never cut short)
const SETTLE_SLOW = 0.3;     // s: it must have been "stopped" this long
const SLOW_V = 0.3;          // m/s: "stopped" = slower than this...
const SLOW_W = 1.2;          // rad/s: ...and turning slower than this
const KICK_COOLDOWN = 0.35;  // s: a piece is kicked once per chain burst, not once per explosion of the chain
const RUBBLE_KICK_MAX = 24;  // rubble pieces a single blast turns back into flying debris
const RUBBLE_KICK_R = 0.8;   // ...only within this fraction of the blast radius (outer ones would just hop and re-settle)
// Speed caps. Measured before: a barrel chain / car explosion stacked kicks on top of the spawn velocity and threw ~300
// pieces to 100-700 m (v up to ~130 m/s): awake bodies for 10-20 s, far out of view. 32 m/s still reaches ~40 m.
const BLAST_VMAX = 32;       // m/s after a blast kick
const SPAWN_VMAX = 40;       // m/s at spawn (a car smashing a crate at 50 m/s throws the planks at <= 40)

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
      // body/col/ud persist once created (pooled, disabled while the slot is free); x..qw = last known transform (per
      // frame), slowT = time spent "stopped", kickT = last blast kick (this.time)
      this.boxes.push({ i, active: false, body: null, col: null, ud: null, age: 0, life: 10, hx: 0.1, hy: 0.1, hz: 0.1, asleep: false,
        x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, tT: 0, slowT: 0, kickT: -9, rest: 0.15, color: 0xaaaaaa });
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
    this.stats = { toRubble: 0, rubbleRecycled: 0, rubbleKicked: 0, early: 0, kicks: 0, kickSkips: 0, created: 0, reused: 0 };
    this.time = 0;           // s, advanced per fixed step (kick cooldowns)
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
      const item = { object, body, age: 0, lifetime, baseScale: object.scale.clone(), kickT: -9 };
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
      const rest = material === 'rubber' ? 0.6 : 0.15;
      const qx = quaternion ? quaternion.x : 0, qy = quaternion ? quaternion.y : 0, qz = quaternion ? quaternion.z : 0, qw = quaternion ? quaternion.w : 1;
      if (velocity) { const s2 = velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z; if (s2 > SPAWN_VMAX * SPAWN_VMAX) velocity = _sv.copy(velocity).multiplyScalar(SPAWN_VMAX / Math.sqrt(s2)); }
      if (!b.body) {
        const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(position.x, position.y, position.z).setLinearDamping(0.08).setAngularDamping(0.25)
          .setDominanceGroup(-2); // cosmetic: yields to props (FIX-HANDLING one-way contacts)
        bd.setRotation({ x: qx, y: qy, z: qz, w: qw });
        if (velocity) bd.setLinvel(velocity.x, velocity.y, velocity.z);
        if (angularVelocity) bd.setAngvel({ x: angularVelocity.x, y: angularVelocity.y, z: angularVelocity.z });
        b.body = physics.world.createRigidBody(bd);
        const cd = RAPIER.ColliderDesc.cuboid(Math.max(0.03, b.hx), Math.max(0.03, b.hy), Math.max(0.03, b.hz))
          .setMass(mass).setFriction(0.8).setRestitution(rest).setCollisionGroups(DEFAULT_GROUPS.debris);
        b.col = physics.world.createCollider(cd, b.body);
        b.ud = { kind: 'debris', ref: b, material };
        physics.register(b.col, b.ud);
        this.stats.created++;
      } else {
        // FIX-HITCH2: re-use the slot's disabled body (no create/remove churn). The new collider mass reaches the body's
        // mass properties at the next step; kicks before that scale by body.mass() (Rapier's current value), so the
        // velocity change is still right.
        const body = b.body, col = b.col;
        body.setTranslation(_t3(position.x, position.y, position.z), false);
        body.setRotation(_r4(qx, qy, qz, qw), false);
        body.setLinvel(velocity ? _t3(velocity.x, velocity.y, velocity.z) : _t3(0, 0, 0), false);
        body.setAngvel(angularVelocity ? _t3(angularVelocity.x, angularVelocity.y, angularVelocity.z) : _t3(0, 0, 0), false);
        col.setHalfExtents(_t3(Math.max(0.03, b.hx), Math.max(0.03, b.hy), Math.max(0.03, b.hz)));
        col.setMass(mass);
        if (b.rest !== rest) col.setRestitution(rest);
        body.setEnabled(true);
        body.wakeUp();
        b.ud.material = material;
        this.stats.reused++;
      }
      b.rest = rest;
      b.x = position.x; b.y = position.y; b.z = position.z; b.qx = qx; b.qy = qy; b.qz = qz; b.qw = qw;
      b.slowT = 0; b.kickT = -9; b.tT = this.time;
      b.active = true; b.age = 0; b.life = lifetime * (0.8 + Math.random() * 0.4); b.asleep = false;
      this.mesh.setColorAt(idx, _c.set(color));
      b.color = _c.getHex();
      this.mesh.instanceColor.needsUpdate = true;
      this.live.push(idx);
      return b;
    } catch (e) { console.error('[debris] spawnBox failed', e); return null; }
  }

  blast(center, radius = 10, force = 12) {
    const r2 = radius * radius, T = this.time;
    // radial + upward velocity change (same as the old mass-scaled impulse), capped at BLAST_VMAX, and a random spin
    const kick = (body, x, y, z) => {
      const dx = x - center.x, dy = y - center.y, dz = z - center.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) return false;
      const d = Math.sqrt(d2) || 0.01;
      const dv = force * (1 - d / radius);
      const v = body.linvel();
      let vx = v.x + dx / d * dv, vy = v.y + (Math.max(0, dy / d) + 0.7) * dv, vz = v.z + dz / d * dv;
      const s2 = vx * vx + vy * vy + vz * vz;
      if (s2 > BLAST_VMAX * BLAST_VMAX) { const f = BLAST_VMAX / Math.sqrt(s2); vx *= f; vy *= f; vz *= f; }
      _I.x = vx; _I.y = vy; _I.z = vz;
      body.setLinvel(_I, true);
      const k = dv * body.mass();
      _J.x = (Math.random() - 0.5) * k * 0.2; _J.y = (Math.random() - 0.5) * k * 0.2; _J.z = (Math.random() - 0.5) * k * 0.2;
      body.applyTorqueImpulse(_J, true);
      return true;
    };
    try {
      // FIX-HITCH2: cached positions (per frame) instead of a translation() call per live piece, and once per chain burst
      for (let n = 0; n < this.live.length; n++) {
        const b = this.boxes[this.live[n]];
        if (!b.body) continue;
        if (T - b.kickT < KICK_COOLDOWN) { this.stats.kickSkips++; continue; }
        if (kick(b.body, b.x, b.y, b.z)) { b.kickT = T; b.asleep = false; b.slowT = 0; this.stats.kicks++; }
      }
      for (const it of this.items) {
        if (T - it.kickT < KICK_COOLDOWN) continue;
        const p = it.object.position;
        if (kick(it.body, p.x, p.y, p.z)) it.kickT = T;
      }
      // rubble close to the blast flies again: the nearest RUBBLE_KICK_MAX pieces (as many as the live pool has room for)
      if (this.rubble.length && this.free.length) {
        const rr = radius * RUBBLE_KICK_R, rr2 = rr * rr, cand = this._cand || (this._cand = []);
        cand.length = 0;
        for (let k = 0; k < this.rubble.length; k++) {
          const r = this.rubble[k];
          const dx = r.x - center.x, dy = r.y - center.y, dz = r.z - center.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 <= rr2) cand.push(k + d2 / (rr2 + 1) * 0.999); // integer part = index, fraction = distance rank
        }
        if (cand.length) {
          const max = Math.min(RUBBLE_KICK_MAX, this.free.length);
          if (cand.length > max) { cand.sort((a, b) => (a % 1) - (b % 1)); cand.length = max; }
          cand.sort((a, b) => b - a); // splice from the back
          for (const c of cand) {
            const r = this.rubble.splice(Math.floor(c), 1)[0];
            this._rubbleClear(r);
            const b = this.spawnBox({ halfExtents: { x: r.hx, y: r.hy, z: r.hz }, color: r.color, position: _p.set(r.x, r.y, r.z), quaternion: _q.set(r.qx, r.qy, r.qz, r.qw), mass: Math.max(0.3, r.hx * r.hy * r.hz * 8 * 300), lifetime: 9 });
            if (b && b.body && kick(b.body, r.x, r.y, r.z)) b.kickT = T;
            this.stats.rubbleKicked++;
          }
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

  /** Settle a box piece into static rubble at its body's transform (or at t/r when the caller just read them). */
  _toRubble(b, t = null, r = null) {
    const body = b.body;
    if (!body || !this.rmesh) { this._freeBox(b); return; }
    if (!t || !r) { try { t = body.translation(); r = body.rotation(); } catch { this._freeBox(b); return; } }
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
    this.time += dt;
    for (let i = 0; i < this.postStep.length; i++) { try { this.postStep[i](dt); } catch (e) { console.error('[debris] postStep', e); } }
    if (LOG && (this._n = (this._n || 0) + 1) % 600 === 0) { const S = this.stats; console.log(`[debris] live=${this.live.length} rubble=${this.rubble.length}/${this.maxRubble} settled=${S.toRubble} (early ${S.early}) recycled=${S.rubbleRecycled} kicked=${S.rubbleKicked} kicks=${S.kicks} cooldownSkips=${S.kickSkips} bodies created=${S.created} reused=${S.reused} objects=${this.items.length}`); }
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
        if (b.asleep && !fading) {
          // FIX-HITCH2: Rapier put it to sleep = it is resting -> static rubble now (no body until a blast kicks it again)
          if (this.rmesh) { this._toRubble(b); this.stats.early++; dirty = true; }
          continue;
        }
        const body = b.body;
        const t = body.translation();
        // far from the camera: keep simulating (it becomes rubble where it lands); only the old pool mode despawns
        if ((!this.rmesh && (t.x - cx) * (t.x - cx) + (t.z - cz) * (t.z - cz) > 220 * 220) || t.y < -60) { this._freeBox(b); dirty = true; continue; }
        const r = body.rotation();
        // FIX-HITCH2: "stopped" detection from the frame-to-frame motion (no extra WASM calls): moved < SLOW_V m/s and
        // turned < SLOW_W rad/s (1 - |q0.q1| ~ angle^2 / 8) for SETTLE_SLOW s -> rubble
        const sdt = this.time - b.tT; // simulated time since the last read (0 on render frames without a physics step)
        if (sdt > 1e-6) {
          const dx = t.x - b.x, dy = t.y - b.y, dz = t.z - b.z;
          const dq = 1 - Math.abs(b.qx * r.x + b.qy * r.y + b.qz * r.z + b.qw * r.w);
          const lv = SLOW_V * sdt, la = SLOW_W * sdt;
          if (dx * dx + dy * dy + dz * dz < lv * lv && dq < la * la * 0.125) b.slowT += sdt; else b.slowT = 0;
          b.tT = this.time;
          b.x = t.x; b.y = t.y; b.z = t.z; b.qx = r.x; b.qy = r.y; b.qz = r.z; b.qw = r.w;
        }
        if (this.rmesh && b.slowT >= SETTLE_SLOW && b.age >= SETTLE_AGE) { this._toRubble(b, t, r); this.stats.early++; dirty = true; continue; }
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
    // FIX-HITCH2: keep the body for the next spawnBox of this slot (disable ~1 us vs remove ~25-110 us)
    if (b.body) { try { b.body.setEnabled(false); } catch { this.ctx.physics.removeBody(b.body); b.body = null; b.col = null; } }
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
    // pooled (disabled) bodies: the physics world is freed right after (Game._disposeCtx); just drop the references
    for (const b of this.boxes) { if (b.col) this.ctx.physics.unregister?.(b.col); b.body = null; b.col = null; b.ud = null; }
    this.mesh.parent?.remove(this.mesh);
    if (this.rmesh) { this.rmesh.parent?.remove(this.rmesh); this.rmesh.dispose?.(); this.rmesh = null; }
    this.rubble.length = 0; this.rubbleFree.length = 0; this.postStep.length = 0;
    this.mesh.geometry.dispose(); this.mat.dispose(); this.mesh.dispose?.();
  }
}
