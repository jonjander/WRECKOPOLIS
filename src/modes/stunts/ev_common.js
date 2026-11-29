// Shared helpers for the FIX-EJECTSTUNTS events (ev_curling / ev_fieldgoal / ev_ringoffire / ev_skijump).
// Same contract as events.js (header there): an event = { reset(attemptIdx), onLaunch(), step(dt, R), done(R),
// result(R), aiAttempt(rng, skill, idx), aimTarget(), label(), liveLabel(R), update(dt), dispose() }.
// (A copy of events.js' private baseEvent so the new events live in their own files without touching events.js.)
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../../physics/physics.js';
import { Disposer } from './art.js';
import { args } from '../../core/env.js';

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0);
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Group + fixed body + disposer for one event, placed in the landing frame (s = distance from the lip, lat = right). */
export function baseEvent(mode) {
  const D = new Disposer();
  const group = new THREE.Group();
  group.name = 'stuntEvent';
  mode.ctx.scene.add(group);
  const fixed = mode.ctx.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const bodies = [];
  return {
    D, group, fixed,
    yaw: Math.atan2(mode.L.dir.x, mode.L.dir.z),
    /** Static cuboid in the landing frame (or local coords of `body` with local:true). Extra opts: combine:'min' = slippery. */
    staticBox(hx, hy, hz, s, lat, y, { body = fixed, material = 'concrete', friction = 0.7, restitution = 0.1, local = false, combine = null, surface = 'asphalt', pitch = 0, roll = 0 } = {}) {
      const p = local ? _v.set(lat, y, s) : mode.toWorld(s, lat, y, _v);
      const e = new THREE.Euler(pitch, local ? 0 : this.yaw, roll, 'YXZ');
      _q.setFromEuler(e);
      const cd = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(p.x, p.y, p.z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w })
        .setFriction(friction).setRestitution(restitution).setCollisionGroups(DEFAULT_GROUPS.static);
      if (combine === 'min') cd.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min);
      const c = mode.ctx.physics.world.createCollider(cd, body);
      mode.ctx.physics.register(c, { kind: 'static', material, surface });
      return c;
    },
    /** Static ball collider at a WORLD position (rims, flaming rings). */
    staticBall(r, p, { body = fixed, material = 'metal', restitution = 0.4 } = {}) {
      const cd = RAPIER.ColliderDesc.ball(r).setTranslation(p.x, p.y, p.z).setRestitution(restitution).setCollisionGroups(DEFAULT_GROUPS.static);
      const c = mode.ctx.physics.world.createCollider(cd, body);
      mode.ctx.physics.register(c, { kind: 'static', material });
      return c;
    },
    /** A fixed body of its own (e.g. goal posts that move between rounds). Removed in disposeBase. */
    newFixedBody() { const b = mode.ctx.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed()); bodies.push(b); return b; },
    trackBody(b) { bodies.push(b); return b; },
    place(obj, s, lat, y, extraYaw = 0) { mode.toWorld(s, lat, y, obj.position); obj.rotation.set(0, this.yaw + extraYaw, 0); group.add(obj); return obj; },
    disposeBase() {
      mode.ctx.scene.remove(group);
      for (const b of bodies) { try { mode.ctx.physics.removeBody(b); } catch {} }
      bodies.length = 0;
      try { mode.ctx.physics.removeBody(fixed); } catch {}
      D.dispose();
    },
  };
}

export function landingOf(R) {
  const p = R.touchdown || R.pos;
  return { x: p.x, z: p.z };
}

/** Scale the horizontal velocity of every body by k (vertical kept). */
export function scaleHorizontal(bodies, k, keepY = true) {
  for (const b of bodies) {
    try { const v = b.linvel(); b.setLinvel({ x: v.x * k, y: keepY ? v.y : v.y * k, z: v.z * k }, true); } catch {}
  }
}

/** Add a world velocity to every body. */
export function addVelocity(bodies, dx, dy, dz) {
  for (const b of bodies) {
    try { const v = b.linvel(); b.setLinvel({ x: v.x + dx, y: v.y + dy, z: v.z + dz }, true); } catch {}
  }
}

/** Live input of the local player for in-flight / sliding controls (never for autoplay). */
export function heldAction(mode, action) {
  if (mode.autoplay || !mode.inputEnabled) return false;
  try { return !!mode.ctx.input?.held?.(action); } catch { return false; }
}

/** Steer input (-1..1, +1 = right) of the local player, keyboard or pad. */
export function steerInput(mode) {
  if (mode.autoplay || !mode.inputEnabled) return 0;
  const inp = mode.ctx.input;
  if (!inp) return 0;
  let s = (inp.held?.('right') ? 1 : 0) - (inp.held?.('left') ? 1 : 0);
  const lx = inp.padState?.lx || 0;
  if (Math.abs(lx) > 0.2 && !s) s = lx;
  return clamp(s, -1, 1);
}

/** Simple vertical-cylinder-ish crowd: InstancedMesh of little people (body + head) with random shirt colours.
 *  rows: [{x0,z0,x1,z1,y}] in world space (people placed along each row). Returns {mesh, cheer(k), update(dt), dispose()}. */
export function makeCrowd(scene, rows, rng, { perMeter = 0.9, disposer } = {}) {
  const shirts = [0xff3b30, 0xffcc00, 0x34c759, 0x007aff, 0xff9500, 0xaf52de, 0xff2d92, 0x00c7be, 0xffffff, 0x5ac8fa];
  const body = new THREE.CylinderGeometry(0.28, 0.34, 1.1, 6); body.translate(0, 0.55, 0);
  const head = new THREE.SphereGeometry(0.24, 6, 4); head.translate(0, 1.36, 0);
  const geo = mergeTwo(body, head);
  body.dispose(); head.dispose();
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, vertexColors: false });
  const pts = [];
  for (const r of rows) {
    const len = Math.hypot(r.x1 - r.x0, r.z1 - r.z0);
    const n = Math.max(1, Math.floor(len * perMeter));
    for (let i = 0; i < n; i++) {
      const f = (i + rng.next() * 0.6) / n;
      pts.push({ x: r.x0 + (r.x1 - r.x0) * f + (rng.next() - 0.5) * 0.3, y: r.y, z: r.z0 + (r.z1 - r.z0) * f + (rng.next() - 0.5) * 0.3, ph: rng.next() * 6.28, c: shirts[Math.floor(rng.next() * shirts.length)], s: 0.9 + rng.next() * 0.25 });
    }
  }
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, pts.length));
  const m = new THREE.Matrix4(), c = new THREE.Color();
  pts.forEach((p, i) => { m.makeScale(p.s, p.s, p.s); m.setPosition(p.x, p.y, p.z); mesh.setMatrixAt(i, m); mesh.setColorAt(i, c.setHex(p.c)); });
  mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = false; mesh.receiveShadow = false;
  mesh.computeBoundingSphere?.();
  scene.add(mesh);
  disposer?.add(geo); disposer?.add(mat);
  let hype = 0, t = 0, acc = 0;
  return {
    mesh,
    cheer(k = 1) { hype = Math.max(hype, clamp(k, 0, 1)); },
    update(dt) {
      t += dt;
      if (hype <= 0.01) return;
      hype = Math.max(0, hype - dt * 0.35);
      acc += dt; if (acc < 1 / 30) return; acc = 0; // 30 Hz is plenty for hopping fans
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const hop = Math.max(0, Math.sin(t * 9 + p.ph)) * hype * 0.6;
        m.makeScale(p.s, p.s, p.s); m.setPosition(p.x, p.y + hop, p.z); mesh.setMatrixAt(i, m);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
    dispose() { scene.remove(mesh); mesh.dispose?.(); },
  };
}

function mergeTwo(a, b) {
  const A = a.index ? a.toNonIndexed() : a, B = b.index ? b.toNonIndexed() : b;
  const pos = new Float32Array(A.attributes.position.count * 3 + B.attributes.position.count * 3);
  const nor = new Float32Array(pos.length);
  pos.set(A.attributes.position.array, 0); pos.set(B.attributes.position.array, A.attributes.position.array.length);
  nor.set(A.attributes.normal.array, 0); nor.set(B.attributes.normal.array, A.attributes.normal.array.length);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (A !== a) A.dispose(); if (B !== b) B.dispose();
  return g;
}

/** Test helper: --venueCam=s,lat,y,lookS,lookLat,lookY[,fromSec] parks the camera at a fixed landing-frame pose (venue
 *  screenshots). Call from an event's update(). No-op without the flag. */
export function venueCam(mode) {
  let a; try { a = args().venueCam; } catch { return; }
  if (!a || typeof a !== 'string') return;
  const n = a.split(',').map(Number);
  if (n.length < 6 || n.some((x) => !Number.isFinite(x))) return;
  if ((mode.elapsed || 0) < (n[6] || 0) && mode.started) return;
  const rig = mode.ctx.cameraRig;
  if (!mode._venueCamFn) {
    const p = mode.toWorld(n[0], n[1], n[2], new THREE.Vector3()), l = mode.toWorld(n[3], n[4], n[5], new THREE.Vector3());
    mode._venueCamFn = (cam) => { cam.position.copy(p); cam.lookAt(l); if (Math.abs(cam.fov - 60) > 0.1) { cam.fov = 60; cam.updateProjectionMatrix(); } return true; };
  }
  if (rig.override !== mode._venueCamFn) rig.setOverride(mode._venueCamFn);
}
