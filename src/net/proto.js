// Wire protocol helpers (pure JS, no browser/electron imports — usable from plain node tests).
//
// Packet layout (little endian):
//   u8 MAGIC, u8 protocol, u8 type, u8 hop, u8 lflags (LF_SYN), u32 seq (per-link packet counter)
//   str8 room, str8 from, str8 to ('' = addressed to whoever receives it)
//   u32 epoch (sender process incarnation), u32 myLink, u32 yourLink (end-to-end link ids, see link.js)
//   u8 nAcks, nAcks * u32 reliable message ids
//   u8 nMsgs, messages:
//     u8 flags (F_RELIABLE | F_FRAG | F_BINARY), str8 channel
//     [reliable] u32 id, u32 cseq      [frag] u32 fid, u16 idx, u16 cnt
//     u32 len, bytes
// type T_DATA = normal packet; T_REJECT = protocol mismatch notice (only the first 4 bytes are meaningful + u8 theirProtocol).

export const MAGIC = 0xb7;
export const T_DATA = 0;
export const T_REJECT = 1;
export const F_RELIABLE = 1;
export const F_FRAG = 2;
export const F_BINARY = 4;
export const LF_SYN = 1;

/** Max UDP payload we build (safe for internet paths incl. VPN overhead). */
export const MTU = 1180;
/** Max single message payload before fragmentation. */
export const FRAG_SIZE = 1000;

// Unambiguous room code alphabet: no 0/O, 1/I/L, 2/Z, 5/S, 8/B, U/V.
export const ROOM_ALPHABET = 'ACDEFGHJKMNPQRTWXY3479';
export const ROOM_CODE_LEN = 5;

export function makeRoomCode(rand = Math.random) {
  let s = '';
  for (let i = 0; i < ROOM_CODE_LEN; i++) s += ROOM_ALPHABET[Math.floor(rand() * ROOM_ALPHABET.length) % ROOM_ALPHABET.length];
  return s;
}

const LOOKALIKE = { O: 'Q', '0': 'Q', I: 'T', '1': 'T', L: 'T', Z: '7', '2': '7', S: '9', '5': '9', B: '3', '8': '3', U: 'W', V: 'W' };
/** Normalize user input ("abc-de", " a b c d e ") -> 'ABCDE' or null when it can't be a room code. */
export function normalizeRoomCode(input) {
  if (typeof input !== 'string') return null;
  const raw = input.toUpperCase().replace(/[\s\-_.]/g, '');
  if (raw.length !== ROOM_CODE_LEN) return null;
  let out = '';
  for (const ch of raw) {
    if (ROOM_ALPHABET.includes(ch)) out += ch;
    else if (LOOKALIKE[ch] !== undefined) out += LOOKALIKE[ch];
    else return null;
  }
  return out;
}

/** "1.2.3.4", "1.2.3.4:5000", "host.name:5000" -> {host, port|null} or null. */
export function parseAddress(input, defaultPort = null) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}|[a-zA-Z0-9][a-zA-Z0-9\-.]*\.[a-zA-Z0-9\-]+|localhost)(?::(\d{1,5}))?$/.exec(s);
  if (!m) return null;
  if (/^\d/.test(m[1]) && m[1].split('.').some((x) => +x > 255)) return null;
  const port = m[2] ? parseInt(m[2], 10) : defaultPort;
  if (port !== null && (port < 1 || port > 65535)) return null;
  return { host: m[1], port };
}

const te = new TextEncoder();
const td = new TextDecoder();
export const utf8 = (s) => te.encode(s);
export const fromUtf8 = (b) => td.decode(b);

/** Growable byte writer. */
export class Writer {
  constructor(size = 1400) { this.buf = new Uint8Array(size); this.dv = new DataView(this.buf.buffer); this.o = 0; }
  _ensure(n) {
    if (this.o + n <= this.buf.length) return;
    let ns = this.buf.length * 2; while (ns < this.o + n) ns *= 2;
    const nb = new Uint8Array(ns); nb.set(this.buf.subarray(0, this.o));
    this.buf = nb; this.dv = new DataView(nb.buffer);
  }
  u8(v) { this._ensure(1); this.dv.setUint8(this.o, v & 255); this.o += 1; }
  i8(v) { this._ensure(1); this.dv.setInt8(this.o, Math.max(-128, Math.min(127, Math.round(v)))); this.o += 1; }
  u16(v) { this._ensure(2); this.dv.setUint16(this.o, v & 0xffff, true); this.o += 2; }
  i16(v) { this._ensure(2); this.dv.setInt16(this.o, Math.max(-32768, Math.min(32767, Math.round(v))), true); this.o += 2; }
  u32(v) { this._ensure(4); this.dv.setUint32(this.o, v >>> 0, true); this.o += 4; }
  f32(v) { this._ensure(4); this.dv.setFloat32(this.o, v, true); this.o += 4; }
  f64(v) { this._ensure(8); this.dv.setFloat64(this.o, v, true); this.o += 8; }
  bytes(b) { this._ensure(b.length); this.buf.set(b, this.o); this.o += b.length; }
  str8(s) { const b = te.encode(s || ''); const n = Math.min(255, b.length); this.u8(n); this.bytes(n === b.length ? b : b.subarray(0, n)); }
  finish() { return this.buf.slice(0, this.o); }
}

export class Reader {
  constructor(bytes) {
    this.buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength); this.o = 0;
  }
  _need(n) { if (this.o + n > this.buf.length) throw new Error('short packet'); }
  u8() { this._need(1); return this.dv.getUint8(this.o++); }
  i8() { this._need(1); return this.dv.getInt8(this.o++); }
  u16() { this._need(2); const v = this.dv.getUint16(this.o, true); this.o += 2; return v; }
  i16() { this._need(2); const v = this.dv.getInt16(this.o, true); this.o += 2; return v; }
  u32() { this._need(4); const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  f32() { this._need(4); const v = this.dv.getFloat32(this.o, true); this.o += 4; return v; }
  f64() { this._need(8); const v = this.dv.getFloat64(this.o, true); this.o += 8; return v; }
  bytes(n) { this._need(n); const b = this.buf.subarray(this.o, this.o + n); this.o += n; return b; }
  str8() { const n = this.u8(); return td.decode(this.bytes(n)); }
  get left() { return this.buf.length - this.o; }
}

/** Header size estimate for MTU accounting. */
export function headerSize(room, from, to) { return 9 + 3 + room.length + from.length + to.length + 12 + 2; }
export function msgOverhead(m) { return 1 + 1 + m.channel.length + (m.reliable ? 8 : 0) + (m.frag ? 8 : 0) + 4; }

/**
 * Encode a packet. p = {type, hop, room, from, to, epoch, myLink, yourLink, acks:number[], msgs:[{channel, reliable, id, cseq, frag:{fid,idx,cnt}|null, binary, payload:Uint8Array}]}
 */
export function encodePacket(p, protocol) {
  const w = new Writer(MTU + 64);
  w.u8(MAGIC); w.u8(protocol); w.u8(p.type || T_DATA); w.u8(p.hop || 0); w.u8(p.lflags || 0); w.u32(p.seq || 0);
  w.str8(p.room || ''); w.str8(p.from || ''); w.str8(p.to || '');
  w.u32(p.epoch || 0); w.u32(p.myLink || 0); w.u32(p.yourLink || 0);
  const acks = p.acks || [];
  w.u8(Math.min(255, acks.length));
  for (let i = 0; i < Math.min(255, acks.length); i++) w.u32(acks[i]);
  const msgs = p.msgs || [];
  w.u8(Math.min(255, msgs.length));
  for (let i = 0; i < Math.min(255, msgs.length); i++) {
    const m = msgs[i];
    w.u8((m.reliable ? F_RELIABLE : 0) | (m.frag ? F_FRAG : 0) | (m.binary ? F_BINARY : 0));
    w.str8(m.channel);
    if (m.reliable) { w.u32(m.id); w.u32(m.cseq); }
    if (m.frag) { w.u32(m.frag.fid); w.u16(m.frag.idx); w.u16(m.frag.cnt); }
    w.u32(m.payload.length); w.bytes(m.payload);
  }
  return w.finish();
}

export function encodeReject(protocol, theirProtocol) {
  return new Uint8Array([MAGIC, protocol & 255, T_REJECT, 0, theirProtocol & 255]);
}

/** Peek at the protocol byte without decoding; null if not one of ours. */
export function peekHeader(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== MAGIC) return null;
  return { protocol: bytes[1], type: bytes[2], hop: bytes[3] };
}

/** Decode a T_DATA packet; throws on malformed input (caller catches). */
export function decodePacket(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== MAGIC) throw new Error('bad magic');
  const protocol = r.u8(), type = r.u8(), hop = r.u8();
  const p = { protocol, type, hop, hopOffset: 3 };
  if (type === T_REJECT) { p.theirProtocol = r.left ? r.u8() : 0; return p; }
  p.lflags = r.u8(); p.seq = r.u32();
  p.room = r.str8(); p.from = r.str8(); p.to = r.str8();
  p.epoch = r.u32(); p.myLink = r.u32(); p.yourLink = r.u32();
  const na = r.u8(); p.acks = new Array(na);
  for (let i = 0; i < na; i++) p.acks[i] = r.u32();
  const nm = r.u8(); p.msgs = new Array(nm);
  for (let i = 0; i < nm; i++) {
    const f = r.u8();
    const m = { channel: r.str8(), reliable: !!(f & F_RELIABLE), binary: !!(f & F_BINARY), frag: null, id: 0, cseq: 0 };
    if (m.reliable) { m.id = r.u32(); m.cseq = r.u32(); }
    if (f & F_FRAG) m.frag = { fid: r.u32(), idx: r.u16(), cnt: r.u16() };
    const len = r.u32();
    m.payload = r.bytes(len);
    p.msgs[i] = m;
  }
  return p;
}

/** Serialize an arbitrary payload for a message: Uint8Array/ArrayBuffer -> binary, else JSON. */
export function packPayload(data) {
  if (data instanceof Uint8Array) return { binary: true, payload: data };
  if (data instanceof ArrayBuffer) return { binary: true, payload: new Uint8Array(data) };
  if (ArrayBuffer.isView(data)) return { binary: true, payload: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  let s;
  try { s = JSON.stringify(data === undefined ? null : data); } catch { s = 'null'; }
  return { binary: false, payload: te.encode(s) };
}

export function unpackPayload(binary, bytes) {
  if (binary) return bytes.slice();
  try { return JSON.parse(td.decode(bytes)); } catch { return undefined; }
}

/** RFC1918 / loopback / link-local / CGNAT(tailscale) -> 'lan', else 'direct'. */
export function classifyIp(ip) {
  const m = /^(\d+)\.(\d+)\./.exec(ip || '');
  if (!m) return 'direct';
  const a = +m[1], b = +m[2];
  if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'lan';
  return 'direct';
}
