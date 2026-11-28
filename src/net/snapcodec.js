// Compact binary car snapshots (pure JS). ~50 bytes per car instead of ~350 bytes of JSON.
//
// Known getNetState() fields are quantized:
//   p  f32 x3 (m)                 q  i16 x4 (normalized, x32767)
//   v  i16 x3 (0.01 m/s)          w  i16 x3 (0.01 rad/s)
//   c  [throttle u8, brake u8, steer i8, bits u8 (handbrake|nitro<<1)]
//   h  u8 (0..1)  n u8 (0..1)  rpm u16  wr bit
// Any other fields VEHICLE adds later travel as JSON "extras", sent only when they change (+ a 1 s keyframe).
import { Writer, Reader } from './proto.js';

export const SNAP_VERSION = 1;
const KNOWN = new Set(['p', 'q', 'v', 'w', 'c', 'h', 'n', 'rpm', 'wr']);
const F_EXTRAS = 1, F_WRECKED = 2;

const clamp01 = (x) => (x > 1 ? 1 : x < 0 ? 0 : x || 0);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

/** Split extra (unknown) fields out of a net state; returns JSON string or ''. */
export function extrasOf(s) {
  let out = null;
  for (const k in s) {
    if (KNOWN.has(k)) continue;
    const v = s[k];
    if (v === undefined || typeof v === 'function') continue;
    (out || (out = {}))[k] = v;
  }
  if (!out) return '';
  try { return JSON.stringify(out); } catch { return ''; }
}

/**
 * Encode snapshots. cars: [{id, s: netState, extras: string|''}] (extras '' = don't send).
 */
export function encodeSnapshots(t, cars) {
  const w = new Writer(64 + cars.length * 64);
  w.u8(SNAP_VERSION);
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
    w.i16(num(v[0]) * 100); w.i16(num(v[1]) * 100); w.i16(num(v[2]) * 100);
    w.i16(num(av[0]) * 100); w.i16(num(av[1]) * 100); w.i16(num(av[2]) * 100);
    w.u8(Math.round(clamp01(c[0]) * 255)); w.u8(Math.round(clamp01(c[1]) * 255)); w.i8(Math.max(-1, Math.min(1, num(c[2]))) * 127);
    w.u8((c[3] ? 1 : 0) | (c[4] ? 2 : 0));
    w.u8(Math.round(clamp01(s.h) * 255)); w.u8(Math.round(clamp01(s.n) * 255)); w.u16(Math.max(0, Math.min(65535, num(s.rpm))));
    if (extras) {
      const b = new TextEncoder().encode(extras);
      const n = Math.min(b.length, 65535);
      w.u16(n); w.bytes(b.subarray(0, n));
    }
  }
  return w.finish();
}

/** Decode -> {t, cars:[{id, s, extras: object|null}]} ; throws on garbage (caller catches). */
export function decodeSnapshots(bytes) {
  const r = new Reader(bytes);
  const ver = r.u8();
  if (ver !== SNAP_VERSION) throw new Error('snapshot version ' + ver);
  const t = r.f64();
  const n = r.u8();
  const cars = new Array(n);
  for (let i = 0; i < n; i++) {
    const id = r.str8();
    const f = r.u8();
    const p = [r.f32(), r.f32(), r.f32()];
    const q = [r.i16() / 32767, r.i16() / 32767, r.i16() / 32767, r.i16() / 32767];
    const v = [r.i16() / 100, r.i16() / 100, r.i16() / 100];
    const w = [r.i16() / 100, r.i16() / 100, r.i16() / 100];
    const thr = r.u8() / 255, brk = r.u8() / 255, steer = r.i8() / 127, bits = r.u8();
    const h = r.u8() / 255, nn = r.u8() / 255, rpm = r.u16();
    const s = { p, q, v, w, c: [thr, brk, steer, bits & 1, (bits >> 1) & 1], h, n: nn, rpm, wr: f & F_WRECKED ? 1 : 0 };
    let extras = null;
    if (f & F_EXTRAS) {
      const len = r.u16();
      try { extras = JSON.parse(new TextDecoder().decode(r.bytes(len))); } catch { extras = null; }
    }
    cars[i] = { id, s, extras };
  }
  return { t, cars };
}
