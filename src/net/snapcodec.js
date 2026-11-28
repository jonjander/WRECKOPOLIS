// Compact binary car snapshots (pure JS).
//
// v1 (~45 B + id per car; still decoded, and sent when any peer runs an older build):
//   p  f32 x3 (m)                 q  i16 x4 (normalized, x32767)
//   v  i16 x3 (0.01 m/s)          w  i16 x3 (0.01 rad/s)
//   c  [throttle u8, brake u8, steer i8, bits u8 (handbrake|nitro<<1)]
//   h  u8 (0..1)  n u8 (0..1)  rpm u16  wr bit
//   Any other getNetState() field travels as JSON "extras", sent only when it changes (+ a 1 s keyframe).
//
// v2 (FIX-NETVIS, ~38 B per car): header u8 2, f64 t, u8 gen (sender's replicator generation), u8 n; per car:
//   u8 handle (per sender + gen; the id string rides along in keyframes: flag ID), u8 flags
//   flags: 1 EXTRAS(json) | 2 WRECKED | 4 ID (str8 id follows) | 8 SLOW (slow block follows) | 16 PF32 (f32 position)
//          | bits 5-6: index of the quaternion's largest component (smallest-three encoding)
//   p  i24 x3 (1/512 m = 2 mm, +-16 km; f32 x3 with PF32)      q  i16 x3 smallest three (x32767*sqrt2)
//   v, w, c, h, n, rpm as v1; sc u8 (scraping 0..1)
//   SLOW block (on change + 0.5 s keyframe): g i8, bits u8 (ex | de<<1), dm u16, eh u8, dz u8 x4
//   EXTRAS: u16 len + JSON of fields unknown to v2 (future VEHICLE additions), on change + 1 s keyframe
import { Writer, Reader } from './proto.js';

export const SNAP_VERSION = 2;            // newest version this build encodes/decodes (v1 still decoded)
const KNOWN = new Set(['p', 'q', 'v', 'w', 'c', 'h', 'n', 'rpm', 'wr']);
export const KNOWN2 = new Set([...KNOWN, 'sc', 'g', 'ex', 'de', 'dm', 'eh', 'dz']);
const F_EXTRAS = 1, F_WRECKED = 2, F_ID = 4, F_SLOW = 8, F_PF32 = 16;
const QS = 32767 * Math.SQRT2;            // smallest-three component scale (|c| <= 1/sqrt2)
const P_SCALE = 512, P_MAX = 16000;

const clamp01 = (x) => (x > 1 ? 1 : x < 0 ? 0 : x || 0);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const u8f = (x) => Math.round(clamp01(x) * 255);

/** Split extra (unknown) fields out of a net state; returns JSON string or ''. known: field set the codec carries. */
export function extrasOf(s, known = KNOWN) {
  let out = null;
  for (const k in s) {
    if (known.has(k)) continue;
    const v = s[k];
    if (v === undefined || typeof v === 'function') continue;
    (out || (out = {}))[k] = v;
  }
  if (!out) return '';
  try { return JSON.stringify(out); } catch { return ''; }
}

/** Quantized key of the v2 slow fields (change detection: equal key = same bytes on the wire). */
export function slowKey(s) {
  const z = Array.isArray(s.dz) ? s.dz : [];
  return ((num(s.g) | 0) & 255) + '|' + (s.ex ? 1 : 0) + (s.de ? 2 : 0) + '|' + ((num(s.dm) | 0) & 0xffff) + '|' + u8f(s.eh ?? 1) + '|' + u8f(z[0]) + ',' + u8f(z[1]) + ',' + u8f(z[2]) + ',' + u8f(z[3]);
}

const te = new TextEncoder(), td = new TextDecoder();

/**
 * Encode snapshots.
 *   v1: cars [{id, s, extras}]                                      encodeSnapshots(t, cars)
 *   v2: cars [{id, s, extras, handle, sendId, slow}], {v: 2, gen}   encodeSnapshots(t, cars, {v: 2, gen})
 * extras '' = don't send.
 */
export function encodeSnapshots(t, cars, opts) {
  if (opts && opts.v === 2) return encodeV2(t, cars, opts.gen | 0);
  const w = new Writer(64 + cars.length * 64);
  w.u8(1);
  w.f64(t);
  w.u8(cars.length);
  for (const { id, s, extras } of cars) {
    w.str8(id);
    w.u8((extras ? F_EXTRAS : 0) | (s.wr ? F_WRECKED : 0));
    const p = s.p || [0, 0, 0], q = s.q || [0, 0, 0, 1], v = s.v || [0, 0, 0], av = s.w || [0, 0, 0], c = s.c || [];
    w.f32(num(p[0])); w.f32(num(p[1])); w.f32(num(p[2]));
    let qx = num(q[0]), qy = num(q[1]), qz = num(q[2]), qw = num(q[3]);
    const ql = Math.hypot(qx, qy, qz, qw) || 1; qx /= ql; qy /= ql; qz /= ql; qw /= ql;
    w.i16(qx * 32767); w.i16(qy * 32767); w.i16(qz * 32767); w.i16(qw * 32767);
    writeCommon(w, s, v, av, c);
    if (extras) writeJson(w, extras);
  }
  return w.finish();
}

function writeCommon(w, s, v, av, c) {
  w.i16(num(v[0]) * 100); w.i16(num(v[1]) * 100); w.i16(num(v[2]) * 100);
  w.i16(num(av[0]) * 100); w.i16(num(av[1]) * 100); w.i16(num(av[2]) * 100);
  w.u8(u8f(c[0])); w.u8(u8f(c[1])); w.i8(Math.max(-1, Math.min(1, num(c[2]))) * 127);
  w.u8((c[3] ? 1 : 0) | (c[4] ? 2 : 0));
  w.u8(u8f(s.h)); w.u8(u8f(s.n)); w.u16(Math.max(0, Math.min(65535, num(s.rpm))));
}

function writeJson(w, json) {
  const b = te.encode(json);
  const n = Math.min(b.length, 65535);
  w.u16(n); w.bytes(b.subarray(0, n));
}

function i24(w, x) {
  const v = Math.max(-8388608, Math.min(8388607, Math.round(x * P_SCALE))) & 0xffffff;
  w.u8(v & 255); w.u8((v >> 8) & 255); w.u8((v >> 16) & 255);
}
function ri24(r) { let v = r.u8() | (r.u8() << 8) | (r.u8() << 16); if (v & 0x800000) v -= 0x1000000; return v / P_SCALE; }

function encodeV2(t, cars, gen) {
  const w = new Writer(32 + cars.length * 48);
  w.u8(2);
  w.f64(t);
  w.u8(gen & 255);
  w.u8(cars.length);
  for (const { id, s, extras, handle, sendId, slow } of cars) {
    const p = s.p || [0, 0, 0], q = s.q || [0, 0, 0, 1], v = s.v || [0, 0, 0], av = s.w || [0, 0, 0], c = s.c || [];
    const px = num(p[0]), py = num(p[1]), pz = num(p[2]);
    const pf32 = !(Math.abs(px) < P_MAX && Math.abs(py) < P_MAX && Math.abs(pz) < P_MAX);
    // smallest three: drop the largest component (sign-normalized to +), send the other three
    let qa = [num(q[0]), num(q[1]), num(q[2]), num(q[3])];
    const ql = Math.hypot(qa[0], qa[1], qa[2], qa[3]);
    if (!(ql > 1e-6)) qa = [0, 0, 0, 1]; else for (let i = 0; i < 4; i++) qa[i] /= ql;
    let big = 0;
    for (let i = 1; i < 4; i++) if (Math.abs(qa[i]) > Math.abs(qa[big])) big = i;
    const sg = qa[big] < 0 ? -1 : 1;
    w.u8(handle & 255);
    w.u8((extras ? F_EXTRAS : 0) | (s.wr ? F_WRECKED : 0) | (sendId ? F_ID : 0) | (slow ? F_SLOW : 0) | (pf32 ? F_PF32 : 0) | (big << 5));
    if (sendId) w.str8(id);
    if (pf32) { w.f32(px); w.f32(py); w.f32(pz); } else { i24(w, px); i24(w, py); i24(w, pz); }
    for (let i = 0; i < 4; i++) if (i !== big) w.i16(qa[i] * sg * QS);
    writeCommon(w, s, v, av, c);
    w.u8(u8f(s.sc));
    if (slow) {
      const z = Array.isArray(s.dz) ? s.dz : [];
      w.i8(num(s.g) | 0); w.u8((s.ex ? 1 : 0) | (s.de ? 2 : 0)); w.u16((num(s.dm) | 0) & 0xffff);
      w.u8(u8f(s.eh ?? 1)); w.u8(u8f(z[0])); w.u8(u8f(z[1])); w.u8(u8f(z[2])); w.u8(u8f(z[3]));
    }
    if (extras) writeJson(w, extras);
  }
  return w.finish();
}

function readCommon(r, f, p, q) {
  const v = [r.i16() / 100, r.i16() / 100, r.i16() / 100];
  const w = [r.i16() / 100, r.i16() / 100, r.i16() / 100];
  const thr = r.u8() / 255, brk = r.u8() / 255, steer = r.i8() / 127, bits = r.u8();
  const h = r.u8() / 255, nn = r.u8() / 255, rpm = r.u16();
  return { p, q, v, w, c: [thr, brk, steer, bits & 1, (bits >> 1) & 1], h, n: nn, rpm, wr: f & F_WRECKED ? 1 : 0 };
}

function readJson(r) {
  const len = r.u16();
  try { return JSON.parse(td.decode(r.bytes(len))); } catch { return null; }
}

/**
 * Decode -> {t, v, gen, cars:[{id, handle, s, extras: object|null, slow: object|null}]} ; throws on garbage (caller catches).
 * v1: id always set, handle -1. v2: id only in keyframes (null otherwise: resolve per sender+gen from handle).
 */
export function decodeSnapshots(bytes) {
  const r = new Reader(bytes);
  const ver = r.u8();
  if (ver === 2) return decodeV2(r);
  if (ver !== 1) throw new Error('snapshot version ' + ver);
  const t = r.f64();
  const n = r.u8();
  const cars = new Array(n);
  for (let i = 0; i < n; i++) {
    const id = r.str8();
    const f = r.u8();
    const p = [r.f32(), r.f32(), r.f32()];
    const q = [r.i16() / 32767, r.i16() / 32767, r.i16() / 32767, r.i16() / 32767];
    const s = readCommon(r, f, p, q);
    cars[i] = { id, handle: -1, s, extras: f & F_EXTRAS ? readJson(r) : null, slow: null };
  }
  return { t, v: 1, gen: 0, cars };
}

function decodeV2(r) {
  const t = r.f64();
  const gen = r.u8();
  const n = r.u8();
  const cars = new Array(n);
  for (let i = 0; i < n; i++) {
    const handle = r.u8();
    const f = r.u8();
    const id = f & F_ID ? r.str8() : null;
    const p = f & F_PF32 ? [r.f32(), r.f32(), r.f32()] : [ri24(r), ri24(r), ri24(r)];
    const big = (f >> 5) & 3;
    const q = [0, 0, 0, 0];
    let ss = 0;
    for (let k = 0; k < 4; k++) if (k !== big) { const c = r.i16() / QS; q[k] = c; ss += c * c; }
    q[big] = Math.sqrt(Math.max(0, 1 - ss));
    const s = readCommon(r, f, p, q);
    s.sc = r.u8() / 255;
    let slow = null;
    if (f & F_SLOW) {
      const g = r.i8(), bits = r.u8(), dm = r.u16(), eh = r.u8() / 255;
      slow = { g, ex: bits & 1, de: (bits >> 1) & 1, dm, eh, dz: [r.u8() / 255, r.u8() / 255, r.u8() / 255, r.u8() / 255] };
    }
    cars[i] = { id, handle, s, extras: f & F_EXTRAS ? readJson(r) : null, slow };
  }
  return { t, v: 2, gen, cars };
}
