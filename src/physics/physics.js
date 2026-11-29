// Rapier physics wrapper. One PhysicsWorld per loaded event/scene.
//
// Collision groups (16-bit membership << 16 | 16-bit filter) — use `groups(member, ...collidesWith)`.
// Every collider should be registered with `physics.register(collider, userData)` so contact
// handlers can find the owning object: userData = { kind: 'car'|'prop'|'static'|'ragdoll'|'debris'|'trigger', ref, material }
import RAPIER from '@dimforge/rapier3d-compat';

export { RAPIER };

export const G = {
  STATIC: 1 << 0,
  CAR: 1 << 1,
  PROP: 1 << 2,
  DEBRIS: 1 << 3,     // small cosmetic debris: collides with static only (cheap)
  RAGDOLL: 1 << 4,
  TRIGGER: 1 << 5,
  WHEELRAY: 1 << 6,   // used as query filter
  GHOST: 1 << 7,      // non-colliding visual proxies
  ALL: 0xffff,
};

/** Build an InteractionGroups value: membership bits + filter bits. */
export function groups(member, filter) {
  return ((member & 0xffff) << 16) | (filter & 0xffff);
}

export const DEFAULT_GROUPS = {
  static: groups(G.STATIC, G.ALL),
  car: groups(G.CAR, G.STATIC | G.CAR | G.PROP | G.RAGDOLL | G.TRIGGER),
  prop: groups(G.PROP, G.STATIC | G.CAR | G.PROP | G.RAGDOLL),
  debris: groups(G.DEBRIS, G.STATIC | G.PROP),
  ragdoll: groups(G.RAGDOLL, G.STATIC | G.CAR | G.PROP | G.RAGDOLL),
  trigger: groups(G.TRIGGER, G.CAR | G.RAGDOLL),
  ghost: groups(G.GHOST, 0),
  // ray filter for wheels/suspension: hits static + props (not cars/debris/ragdoll)
  wheelRay: groups(G.WHEELRAY, G.STATIC | G.PROP),
};

let initialized = false;
export async function initPhysics() {
  if (initialized) return;
  await RAPIER.init();
  initialized = true;
}

/**
 * FIX-PERF3: rapier.js 0.21's World.step() ends with mapNewSoftBodies(), which re-syncs the JS handle maps with the WASM
 * sets after EVERY step: one WASM->JS callback per rigid body and per collider, one contains() call per body, collider
 * and joint, and three temporary arrays. In a race world (~1700 bodies, ~4000 colliders) that is ~0.6 ms of every step
 * plus ~1 MB of garbage per step (a young-generation GC every ~0.5 s). The sync only matters when Rapier itself adds or
 * removes objects (soft-body topology changes, joints of a removed body); everything the game creates or removes goes
 * through the JS API, which updates the maps right away. So the full sync now only runs when a count disagrees.
 */
function cheapHandleSync(world) {
  const full = world.mapNewSoftBodies;
  if (typeof full !== 'function') return;
  world.mapNewSoftBodies = function () {
    try {
      const b = this.bodies, c = this.colliders, j = this.impulseJoints, s = this.softBodies;
      if (b.raw.len() === b.map.len() && c.raw.len() === c.map.len() && (!j || j.raw.len() === j.map.len()) && (!s || s.raw.len() === s.map.len())) return;
    } catch { /* unknown rapier.js layout: fall back to the full sync */ }
    full.call(this);
  };
}

export class PhysicsWorld {
  constructor({ gravity = -9.81 * 1.25 } = {}) {
    // Slightly heavier than real gravity: arcade racers feel better with snappier jumps.
    this.world = new RAPIER.World({ x: 0, y: gravity, z: 0 });
    this.world.timestep = 1 / 60;
    cheapHandleSync(this.world);
    this.eventQueue = new RAPIER.EventQueue(true);
    this.userData = new Map();       // collider handle -> userData
    this.contactForceHandlers = [];  // fn(evt) — evt: {c1, c2, u1, u2, force, forceDir, maxForce}
    this.collisionHandlers = [];     // fn(evt) — evt: {c1, c2, u1, u2, started}
    this.time = 0;
  }

  get gravityY() { return this.world.gravity.y; }

  /** Associate gameplay data with a collider (see header). */
  register(collider, userData) {
    this.userData.set(collider.handle, userData);
    return collider;
  }
  unregister(collider) { if (collider) this.userData.delete(collider.handle); }
  getUserData(colliderOrHandle) {
    const h = typeof colliderOrHandle === 'number' ? colliderOrHandle : colliderOrHandle?.handle;
    return this.userData.get(h);
  }

  /** Subscribe to contact force events (requires collider.setActiveEvents(CONTACT_FORCE_EVENTS)). Returns unsubscribe. */
  onContactForce(fn) { this.contactForceHandlers.push(fn); return () => { this.contactForceHandlers = this.contactForceHandlers.filter((f) => f !== fn); }; }
  /** Subscribe to collision start/stop events (requires ActiveEvents.COLLISION_EVENTS). */
  onCollision(fn) { this.collisionHandlers.push(fn); return () => { this.collisionHandlers = this.collisionHandlers.filter((f) => f !== fn); }; }

  step(dt) {
    this.world.timestep = dt;
    this.world.step(this.eventQueue);
    this.time += dt;
    if (this.contactForceHandlers.length) {
      this.eventQueue.drainContactForceEvents((e) => {
        const c1 = e.collider1(), c2 = e.collider2();
        const evt = {
          c1, c2,
          u1: this.userData.get(c1), u2: this.userData.get(c2),
          force: e.totalForceMagnitude(),
          forceDir: e.maxForceDirection(),
          maxForce: e.maxForceMagnitude(),
        };
        for (const fn of this.contactForceHandlers) { try { fn(evt); } catch (err) { console.error(err); } }
      });
    } else {
      this.eventQueue.drainContactForceEvents(() => {});
    }
    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      if (!this.collisionHandlers.length) return;
      const evt = { c1: h1, c2: h2, u1: this.userData.get(h1), u2: this.userData.get(h2), started };
      for (const fn of this.collisionHandlers) { try { fn(evt); } catch (err) { console.error(err); } }
    });
  }

  /** First contact point (world) between two collider handles, or null. */
  contactPoint(h1, h2) {
    const c1 = this.world.getCollider(h1), c2 = this.world.getCollider(h2);
    if (!c1 || !c2) return null;
    let pt = null, normal = null;
    this.world.contactPair(c1, c2, (manifold, flipped) => {
      if (pt) return;
      if (manifold.numSolverContacts() > 0) {
        const p = manifold.solverContactPoint(0);
        const n = manifold.normal();
        pt = { x: p.x, y: p.y, z: p.z };
        normal = flipped ? { x: -n.x, y: -n.y, z: -n.z } : { x: n.x, y: n.y, z: n.z };
      }
    });
    return pt ? { point: pt, normal } : null;
  }

  /**
   * Raycast. Returns {toi, point:{x,y,z}, normal:{x,y,z}, collider, userData} or null.
   * @param {{x,y,z}} origin @param {{x,y,z}} dir (normalized) @param {number} maxDist
   * @param {number} [filterGroups] InteractionGroups @param {RAPIER.RigidBody} [excludeBody]
   */
  raycast(origin, dir, maxDist, filterGroups = DEFAULT_GROUPS.wheelRay, excludeBody = undefined) {
    const ray = new RAPIER.Ray(origin, dir);
    const hit = this.world.castRayAndGetNormal(ray, maxDist, true, undefined, filterGroups, undefined, excludeBody);
    if (!hit) return null;
    const toi = hit.timeOfImpact ?? hit.toi;
    return {
      toi,
      point: { x: origin.x + dir.x * toi, y: origin.y + dir.y * toi, z: origin.z + dir.z * toi },
      normal: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z },
      collider: hit.collider,
      userData: this.userData.get(hit.collider.handle),
    };
  }

  /** Apply a radial explosion impulse to all dynamic bodies within radius. */
  explode(center, radius, strength, filter = null) {
    const r2 = radius * radius;
    this.world.bodies.forEach((b) => {
      if (!b.isDynamic()) return;
      const t = b.translation();
      const dx = t.x - center.x, dy = t.y - center.y, dz = t.z - center.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) return;
      if (filter && !filter(b)) return;
      const d = Math.sqrt(d2) || 0.001;
      const k = strength * (1 - d / radius) * b.mass();
      b.applyImpulse({ x: (dx / d) * k, y: (dy / d) * k + k * 0.6, z: (dz / d) * k }, true);
    });
  }

  removeBody(body) {
    if (!body) return;
    try {
      for (let i = 0; i < body.numColliders(); i++) this.userData.delete(body.collider(i).handle);
      this.world.removeRigidBody(body);
    } catch (e) { /* already removed */ }
  }

  dispose() {
    try { this.eventQueue.free(); } catch {}
    try { this.world.free(); } catch {}
    this.userData.clear();
    this.contactForceHandlers = [];
    this.collisionHandlers = [];
  }
}
