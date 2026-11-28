// Shared camera math helpers (owned by UI/CAMERA agent). Zero-allocation where it matters.
import * as THREE from 'three';
import { G, groups } from '../physics/physics.js';

/** Camera rays only collide with static world geometry (walls, buildings, ground) — never cars/props/debris. */
export const CAM_RAY = groups(G.WHEELRAY, G.STATIC);

export const UP = new THREE.Vector3(0, 1, 0);
export const DOWN = new THREE.Vector3(0, -1, 0);
const _fq = new THREE.Vector3();

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
export const easeInOut = (t) => { t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };

/** Wrap an angle to [-PI, PI]. */
export function wrapAngle(a) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

/** Frame-rate independent exponential smoothing factor. */
export function expK(rate, dt) { return 1 - Math.exp(-rate * dt); }

/** Smooth value noise in ~[-1,1] built from incommensurate sines (cheap, continuous). */
export function noise1(t, seed = 0) {
  return Math.sin(t * 1.0 + seed) * 0.5 + Math.sin(t * 2.131 + seed * 1.71) * 0.3 + Math.sin(t * 4.377 + seed * 2.39) * 0.2;
}

/** World position of a car-like / ragdoll-like object (defensive). Returns a Vector3-like or null. */
export function objPos(o) {
  if (!o) return null;
  const p = o.position;
  if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) return p;
  const r = o.root?.position || o.object?.position || o.pelvisPosition;
  if (r && Number.isFinite(r.x)) return r;
  if (typeof o.getPosition === 'function') { try { const g = o.getPosition(); if (g && Number.isFinite(g.x)) return g; } catch {} }
  return null;
}

/**
 * Flattened (y=0) normalized forward of a car into `out`. Returns false if degenerate (car pointing straight up/down).
 */
export function flatForward(car, out) {
  const f = car && car.forward;
  if (f && Number.isFinite(f.x) && (Math.abs(f.x) + Math.abs(f.z)) > 1e-5) out.set(f.x, 0, f.z);
  else if (car && car.quaternion) { _fq.set(0, 0, 1).applyQuaternion(car.quaternion); out.set(_fq.x, 0, _fq.z); }
  else { out.set(0, 0, 1); return false; }
  const l = Math.hypot(out.x, out.z);
  if (l < 0.15) { out.set(0, 0, 1); return false; }
  out.x /= l; out.z /= l;
  return true;
}

/** Horizontal speed (m/s) from car.velocity, or from speedKmh as fallback. */
export function flatSpeed(car) {
  const v = car && car.velocity;
  if (v && Number.isFinite(v.x)) return Math.hypot(v.x, v.z);
  return car && Number.isFinite(car.speedKmh) ? car.speedKmh / 3.6 : 0;
}

/** Per-follow spring state (chase cams, tracking cams). */
export class ChaseState {
  constructor() {
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.lastPos = new THREE.Vector3();
    this.yaw = 0; this.yawVel = 0; this.lastTargetYaw = 0;
    this.fov = 65; this.air = 0; this.occl = Infinity; this.roll = 0;
    this.init = false; this.car = null; this.flip = false;
    this.q = new THREE.Quaternion();
  }
  reset() { this.init = false; this.car = null; this.occl = Infinity; this.yawVel = 0; this.vel.set(0, 0, 0); }
}

/**
 * Critically-damped-ish spring of `pos`/`vel` toward `target`, with damping relative to the target's velocity
 * (so there's no steady-state lag at constant speed: the camera "rides" with the car and only lags on changes).
 */
export function springTo(pos, vel, target, targetVel, kH, kV, dt) {
  const n = Math.max(1, Math.ceil(dt / (1 / 90)));
  const h = dt / n;
  const cH = 2 * Math.sqrt(kH) * 0.92, cV = 2 * Math.sqrt(kV) * 0.95;
  const tvx = targetVel ? targetVel.x : 0, tvy = targetVel ? targetVel.y : 0, tvz = targetVel ? targetVel.z : 0;
  for (let i = 0; i < n; i++) {
    vel.x += (kH * (target.x - pos.x) + cH * (tvx - vel.x)) * h;
    vel.y += (kV * (target.y - pos.y) + cV * (tvy - vel.y)) * h;
    vel.z += (kH * (target.z - pos.z) + cH * (tvz - vel.z)) * h;
    pos.x += vel.x * h; pos.y += vel.y * h; pos.z += vel.z * h;
  }
}
