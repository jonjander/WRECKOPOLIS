// Stunt ghost pose codec (owned by MODES). Pure functions, no THREE / DOM: node-testable (ghosts.test.mjs).
//
// Stunt events are played in parallel (every peer runs its own instance of the same seeded layout), so a remote
// player's run maps 1:1 onto our stadium. While a player is in runup / aim / flight (and the first seconds of the
// scored hold) its peer streams this compact pose on the mesh channel GHOST_CHANNEL ('gst', unreliable, binary).
// Peers on older builds have no handler for that channel and drop it (mesh._dispatch ignores unknown channels), so
// neither the packet format nor PROTOCOL_VERSION changes.
//
// Layout v1 (little endian):
//   0  u8   version (1)
//   1  u8   flags: bits 0-1 phase (0 runup, 1 aim, 2 flight, 3 scored), bit 2 ragdoll block present,
//                  bit 3 driver seated (draw the driver inside the ghost car)
//   2  u8   attempt (1..)
//   3  u8   sender's current send rate (Hz), a hint for the receiver's jitter buffer
//   4  u32  t: sender ms since its stunt event loaded (monotonic local clock; only differences matter)
//   8  car: pos f32 x3 | quat u32 (smallest three, 10 bits each) | vel i16 x3 (cm/s)                     = 22 B
//  30  ragdoll (flag bit 2): pelvis pos f32 x3 | pelvis vel i16 x3 (cm/s) | 11 world quats u32 (RAG_PARTS) = 62 B
// Total: 30 B (car only) / 92 B (car + ragdoll). Unknown versions are ignored by the receiver.

export const GHOST_CHANNEL = 'gst';
export const GHOST_VERSION = 1;
export const PHASES = ['runup', 'aim', 'flight', 'scored'];
/** Ragdoll parts in stream order, with their parent (forward kinematics on the receiver). Matches Ragdoll.js PART_DEFS. */
export const RAG_PARTS = [
  ['pelvis', null], ['torso', 'pelvis'], ['head', 'torso'],
  ['upperArmL', 'torso'], ['upperArmR', 'torso'], ['lowerArmL', 'upperArmL'], ['lowerArmR', 'upperArmR'],
  ['upperLegL', 'pelvis'], ['upperLegR', 'pelvis'], ['lowerLegL', 'upperLegL'], ['lowerLegR', 'upperLegR'],
];
export const RAG_N = RAG_PARTS.length;
export const CAR_BYTES = 22;
export const RAG_BYTES = 12 + 6 + RAG_N * 4;
export const HEADER_BYTES = 8;
export const MAX_BYTES = HEADER_BYTES + CAR_BYTES + RAG_BYTES;

const FLAG_RAG = 4, FLAG_SEATED = 8;
const QK = 1023 / Math.SQRT2; // 10-bit smallest-three scale (each dropped-component magnitude <= 1/sqrt2)

/**
 * Pose record shared by encoder and decoder (reuse one per sender / receiver: no allocations per message).
 * cp/cq/cv: car position, quaternion (x,y,z,w), velocity. rp/rv: pelvis position / velocity. rq: RAG_N quats (x,y,z,w).
 */
export function makePose() {
  return {
    phase: 0, rag: false, seated: true, attempt: 0, hz: 0, t: 0,
    cp: new Float64Array(3), cq: new Float64Array([0, 0, 0, 1]), cv: new Float64Array(3),
    rp: new Float64Array(3), rv: new Float64Array(3), rq: new Float64Array(RAG_N * 4),
  };
}

/** Encode pose into buf (Uint8Array >= MAX_BYTES, with its DataView dv). Returns the byte length. */
export function encodePose(pose, buf, dv) {
  dv.setUint8(0, GHOST_VERSION);
  dv.setUint8(1, (pose.phase & 3) | (pose.rag ? FLAG_RAG : 0) | (pose.seated ? FLAG_SEATED : 0));
  dv.setUint8(2, pose.attempt & 255);
  dv.setUint8(3, Math.max(0, Math.min(255, Math.round(pose.hz || 0))));
  dv.setUint32(4, Math.max(0, Math.floor(pose.t)) >>> 0, true);
  let o = 8;
  for (let i = 0; i < 3; i++) { dv.setFloat32(o, pose.cp[i], true); o += 4; }
  dv.setUint32(o, packQuat(pose.cq, 0), true); o += 4;
  for (let i = 0; i < 3; i++) { dv.setInt16(o, cms(pose.cv[i]), true); o += 2; }
  if (pose.rag) {
    for (let i = 0; i < 3; i++) { dv.setFloat32(o, pose.rp[i], true); o += 4; }
    for (let i = 0; i < 3; i++) { dv.setInt16(o, cms(pose.rv[i]), true); o += 2; }
    for (let k = 0; k < RAG_N; k++) { dv.setUint32(o, packQuat(pose.rq, k * 4), true); o += 4; }
  }
  return o;
}

/** Decode bytes (Uint8Array) into pose. Returns false for unknown versions / truncated or corrupt data. */
export function decodePose(bytes, pose, scratch = null) {
  if (!bytes || bytes.length < HEADER_BYTES + CAR_BYTES || bytes[0] !== GHOST_VERSION) return false;
  const flags = bytes[1];
  const rag = !!(flags & FLAG_RAG);
  if (rag && bytes.length < MAX_BYTES) return false;
  // copy into an aligned scratch buffer (DataView over the scratch: no allocation per message)
  let dv;
  if (scratch && scratch.buf.length >= bytes.length) { scratch.buf.set(bytes.subarray(0, Math.min(bytes.length, MAX_BYTES))); dv = scratch.dv; }
  else dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  pose.phase = flags & 3; pose.rag = rag; pose.seated = !!(flags & FLAG_SEATED);
  pose.attempt = dv.getUint8(2); pose.hz = dv.getUint8(3); pose.t = dv.getUint32(4, true);
  let o = 8;
  for (let i = 0; i < 3; i++) { pose.cp[i] = dv.getFloat32(o, true); o += 4; }
  unpackQuat(dv.getUint32(o, true), pose.cq, 0); o += 4;
  for (let i = 0; i < 3; i++) { pose.cv[i] = dv.getInt16(o, true) / 100; o += 2; }
  if (rag) {
    for (let i = 0; i < 3; i++) { pose.rp[i] = dv.getFloat32(o, true); o += 4; }
    for (let i = 0; i < 3; i++) { pose.rv[i] = dv.getInt16(o, true) / 100; o += 2; }
    for (let k = 0; k < RAG_N; k++) { unpackQuat(dv.getUint32(o, true), pose.rq, k * 4); o += 4; }
  }
  for (let i = 0; i < 3; i++) if (!Number.isFinite(pose.cp[i]) || (rag && !Number.isFinite(pose.rp[i]))) return false;
  return true;
}

export function makeScratch() { const buf = new Uint8Array(MAX_BYTES); return { buf, dv: new DataView(buf.buffer) }; }

function cms(v) { const x = Math.round((v || 0) * 100); return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }

/** Smallest-three quaternion in 32 bits: 2 bits index of the largest component, 3 x 10 bits for the others. */
export function packQuat(q, o) {
  let x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3];
  const l = Math.hypot(x, y, z, w);
  if (!(l > 1e-9) || !Number.isFinite(l)) { x = 0; y = 0; z = 0; w = 1; } else { x /= l; y /= l; z /= l; w /= l; }
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z), aw = Math.abs(w);
  let i = 3, m = aw;
  if (ax > m) { i = 0; m = ax; }
  if (ay > m) { i = 1; m = ay; }
  if (az > m) { i = 2; m = az; }
  const big = i === 0 ? x : i === 1 ? y : i === 2 ? z : w;
  const s = big < 0 ? -1 : 1;
  let a, b, c;
  if (i === 0) { a = y; b = z; c = w; } else if (i === 1) { a = x; b = z; c = w; } else if (i === 2) { a = x; b = y; c = w; } else { a = x; b = y; c = z; }
  const enc = (v) => { const n = Math.round((v * s + Math.SQRT1_2) * QK); return n < 0 ? 0 : n > 1023 ? 1023 : n; };
  return ((i << 30) | (enc(a) << 20) | (enc(b) << 10) | enc(c)) >>> 0;
}

export function unpackQuat(u, out, o) {
  const i = u >>> 30;
  const dec = (n) => n / QK - Math.SQRT1_2;
  const a = dec((u >>> 20) & 1023), b = dec((u >>> 10) & 1023), c = dec(u & 1023);
  const big = Math.sqrt(Math.max(0, 1 - a * a - b * b - c * c));
  if (i === 0) { out[o] = big; out[o + 1] = a; out[o + 2] = b; out[o + 3] = c; }
  else if (i === 1) { out[o] = a; out[o + 1] = big; out[o + 2] = b; out[o + 3] = c; }
  else if (i === 2) { out[o] = a; out[o + 1] = b; out[o + 2] = big; out[o + 3] = c; }
  else { out[o] = a; out[o + 1] = b; out[o + 2] = c; out[o + 3] = big; }
}

// ------------------------------------------------------------------ sender rate policy
export const GHOST_BUDGET_KBPS = 128;   // ghost upload budget per sender (all peers together)
export const PACKET_OVERHEAD = 40;      // bytes per packet on the wire (mesh header + UDP/IP), same estimate as the Replicator
export const MAX_HZ = 15, MIN_HZ = 4;
/** Send rate (Hz) so that bytes x peers x rate stays within the upload budget (decimated for big rooms). */
export function ghostRate(bytes, peers, budgetKbps = GHOST_BUDGET_KBPS) {
  if (!(peers > 0)) return 0;
  const hz = Math.floor(budgetKbps * 1000 / ((bytes + PACKET_OVERHEAD) * 8 * peers));
  return Math.max(MIN_HZ, Math.min(MAX_HZ, hz));
}

// ------------------------------------------------------------------ receiver timeline (per sender)
/**
 * Arrival-based playout timeline for one sender (same idea as the Replicator): tl = t + minOff, where minOff tracks the
 * smallest (arrival - stamp) seen (one-way latency + clock offset), with a jitter estimate from the spread.
 * Everything runs on the receiver's monotonic local clock (net.localTime()), never on the synchronized net.time().
 */
export function makeTimeline() { return { minOff: NaN, jit: 15, interval: 70, lastT: NaN }; }
export function timelineArrive(tl, t, arr) {
  const off = arr - t;
  if (!Number.isFinite(tl.minOff) || t < tl.lastT - 1000) { tl.minOff = off; tl.lastT = t; } // first / sender restarted
  if (off < tl.minOff) tl.minOff = off; else tl.minOff += (off - tl.minOff) * 0.01;
  tl.jit += (Math.abs(off - tl.minOff) - tl.jit) * 0.1;
  if (t > tl.lastT) { const iv = t - tl.lastT; if (iv < 1000) tl.interval += (iv - tl.interval) * 0.15; tl.lastT = t; }
  return t + tl.minOff;
}
/** Playout delay (ms): ~1.5 intervals + jitter margin, 90..400 ms. */
export function timelineDelay(tl) { return Math.max(90, Math.min(400, tl.interval * 1.5 + tl.jit * 2.5 + 20)); }
