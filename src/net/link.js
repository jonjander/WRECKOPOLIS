// Per-peer reliability layer (pure JS; no browser/electron deps).
//
// - Reliable messages: global message id (for acks) + per-channel sequence (ordering). Unacked messages are resent
//   with an RTT-based RTO and exponential backoff. Acks are piggybacked on every outgoing packet.
// - Per-channel in-order delivery with a bounded reorder buffer; big messages are fragmented and reassembled.
// - Unreliable messages: fire-and-forget (fragmented best-effort if large).
// - Stream identity: each side has a random link id (L). A fresh stream announces itself with LF_SYN until the peer
//   echoes it back. A receiver that sees an unknown non-SYN stream refuses it (echoes yourLink=0) so the sender
//   restarts cleanly. This makes the link self-heal after restarts, timeouts and half-open states.
import { FRAG_SIZE, MTU, LF_SYN, headerSize, msgOverhead } from './proto.js';

const rand32 = () => ((Math.random() * 0xfffffffe) >>> 0) + 1;

export class Link {
  /** @param {{maxUnacked?:number, maxUnackedBytes?:number, maxBuffered?:number, burstBytes?:number}} [o] */
  constructor(o = {}) {
    this.maxUnacked = o.maxUnacked ?? 4096;
    this.maxUnackedBytes = o.maxUnackedBytes ?? 8 * 1024 * 1024;
    this.maxBuffered = o.maxBuffered ?? 2048;
    this.burstBytes = o.burstBytes ?? 96 * 1024; // max reliable bytes (re)sent per build call
    this.L = rand32();
    this.R = 0;
    this.retired = [];
    this.synced = false;      // peer has echoed our L -> our stream is established on their side
    this.refusing = false;    // we saw a non-SYN unknown stream from them -> ask them to restart (yourLink=0)
    this.lastPeerSeq = -1;
    this.seq = 0;
    this.srtt = 0; this.rttvar = 0;
    this.overflow = false;
    this.resets = 0;
    this._resetOut();
    this._resetIn();
  }

  _resetOut() {
    this.nextId = 1;
    this.chanOut = new Map();
    this.unacked = new Map();
    this.unackedBytes = 0;
    this.unrel = [];
    this.nextFid = 1;
  }

  _resetIn() {
    this.chanIn = new Map();
    this.ackQueue = [];
    this.ackSet = new Set();
    this.fragIn = new Map();
  }

  /** Restart our outgoing stream (new L, SYN until echoed). */
  restartOut() {
    this._resetOut();
    this.L = rand32();
    this.synced = false;
    this.overflow = false;
    this.resets++;
  }

  setRtt(rtt) {
    if (!(rtt >= 0) || rtt > 30000) return;
    if (!this.srtt) { this.srtt = rtt; this.rttvar = rtt / 2; return; }
    this.rttvar = 0.75 * this.rttvar + 0.25 * Math.abs(this.srtt - rtt);
    this.srtt = 0.875 * this.srtt + 0.125 * rtt;
  }

  rto() {
    if (!this.srtt) return 250;
    return Math.max(60, Math.min(1500, this.srtt + 4 * this.rttvar + 25));
  }

  get pendingReliable() { return this.unacked.size; }

  /** Queue a message. payload: Uint8Array. */
  queue(channel, payload, binary, reliable) {
    const n = payload.length;
    const cnt = n > FRAG_SIZE ? Math.ceil(n / FRAG_SIZE) : 1;
    if (cnt > 65535) return false;
    const fid = cnt > 1 ? this.nextFid++ : 0;
    for (let i = 0; i < cnt; i++) {
      const part = cnt > 1 ? payload.subarray(i * FRAG_SIZE, Math.min(n, (i + 1) * FRAG_SIZE)) : payload;
      const m = { channel, binary, payload: part, reliable, frag: cnt > 1 ? { fid, idx: i, cnt } : null, id: 0, cseq: 0 };
      if (reliable) {
        m.id = this.nextId++;
        const cs = this.chanOut.get(channel) || 0;
        m.cseq = cs; this.chanOut.set(channel, cs + 1);
        m.lastSent = -1e15; m.sends = 0; m.backoff = 0;
        this.unacked.set(m.id, m);
        this.unackedBytes += part.length + 16;
      } else {
        this.unrel.push(m);
      }
    }
    if (reliable && (this.unacked.size > this.maxUnacked || this.unackedBytes > this.maxUnackedBytes)) this.overflow = true;
    if (this.unrel.length > 4096) this.unrel.splice(0, this.unrel.length - 4096); // never grow unbounded
    return true;
  }

  /** Does this link have anything to send right now (acks, new/due messages)? */
  hasWork(now) {
    if (this.ackQueue.length || this.unrel.length) return true;
    const rto = this.rto();
    for (const m of this.unacked.values()) if (now - m.lastSent >= (m.backoff || rto)) return true;
    return false;
  }

  /**
   * Build packets (header link fields + acks + msgs). Caller adds room/from/to/epoch and encodes.
   * @returns {Array<{myLink, yourLink, lflags, seq, acks, msgs}>}
   */
  build(now, base = headerSize('XXXXX', 'xxxxxxxxxxxxxxxxxxxx', ''), force = false) {
    const out = [];
    let cur = null, size = 0;
    const start = () => { cur = { acks: [], msgs: [] }; size = base; };
    const push = () => {
      if (!cur) return;
      cur.myLink = this.L; cur.yourLink = this.refusing ? 0 : this.R; cur.lflags = this.synced ? 0 : LF_SYN; cur.seq = ++this.seq;
      out.push(cur); cur = null;
    };
    start();
    // acks first (bounded per packet)
    while (this.ackQueue.length) {
      if (cur.acks.length >= 120) { push(); start(); }
      cur.acks.push(this.ackQueue.shift()); size += 4;
    }
    this.ackSet.clear();
    // reliable (new + due resends), bounded burst
    const rto = this.rto();
    let burst = 0;
    for (const m of this.unacked.values()) {
      const wait = m.sends === 0 ? 0 : (m.backoff || rto);
      if (now - m.lastSent < wait) continue;
      const need = msgOverhead(m) + m.payload.length;
      if (burst + need > this.burstBytes && burst > 0) break;
      if (size + need > MTU && cur.msgs.length) { push(); start(); }
      cur.msgs.push(m); size += need; burst += need;
      m.lastSent = now; m.sends++;
      m.backoff = m.sends === 1 ? rto : Math.min(3000, (m.backoff || rto) * 1.6);
      if (cur.msgs.length >= 250) { push(); start(); }
    }
    // unreliable
    for (const m of this.unrel) {
      const need = msgOverhead(m) + m.payload.length;
      if (size + need > MTU && cur.msgs.length) { push(); start(); }
      cur.msgs.push(m); size += need;
      if (cur.msgs.length >= 250) { push(); start(); }
    }
    this.unrel.length = 0;
    if (cur.msgs.length || cur.acks.length || force) push();
    return out;
  }

  /**
   * Process a decoded packet from this peer.
   * @returns {{drop:boolean, delivered:Array<{channel, binary, payload}>, resetIn:boolean, resetOut:boolean, synced:boolean}}
   */
  receive(p, now) {
    const res = { drop: false, delivered: [], resetIn: false, resetOut: false, accepted: true };
    if (!p.myLink) { // link-less probe packet: unreliable payload only, never touches stream state
      for (const m of p.msgs || []) if (!m.reliable) this._deliverUnreliable(m, now, res.delivered);
      return res;
    }
    // ---- stream identity
    let accepted = true;
    if (p.myLink !== this.R) {
      if (this.retired.includes(p.myLink)) { res.drop = true; return res; }
      if (p.lflags & LF_SYN) {
        const had = this.R !== 0;
        if (this.R) { this.retired.push(this.R); if (this.retired.length > 8) this.retired.shift(); }
        this.R = p.myLink;
        this._resetIn();
        this.refusing = false;
        this.lastPeerSeq = -1;
        res.resetIn = had;
      } else {
        accepted = false;
        this.refusing = true;
      }
    } else {
      this.refusing = false;
    }
    res.accepted = accepted;
    // ---- their view of our stream (only from newest packets, to ignore reordered stale info)
    if (p.seq > this.lastPeerSeq || p.seq < this.lastPeerSeq - 0x7fffffff) {
      this.lastPeerSeq = p.seq;
      if (p.yourLink === this.L) this.synced = true;
      else if (p.yourLink === 0 && this.synced && accepted) { this.restartOut(); res.resetOut = true; }
    }
    // ---- acks for our stream
    if (p.yourLink === this.L && p.acks) {
      for (const id of p.acks) {
        const m = this.unacked.get(id);
        if (!m) continue;
        this.unacked.delete(id);
        this.unackedBytes -= m.payload.length + 16;
      }
      if (this.unacked.size === 0) this.unackedBytes = 0;
    }
    // ---- messages
    for (const m of p.msgs || []) {
      if (!m.reliable) { this._deliverUnreliable(m, now, res.delivered); continue; }
      if (!accepted) continue; // can't place it in a stream we don't know the start of
      this._receiveReliable(m, res.delivered);
    }
    // expire stale unreliable fragments
    if (this.fragIn.size) for (const [fid, f] of this.fragIn) if (now - f.t > 3000) this.fragIn.delete(fid);
    return res;
  }

  _ack(id) {
    if (this.ackSet.has(id)) return;
    this.ackSet.add(id); this.ackQueue.push(id);
    if (this.ackQueue.length > 4096) this.ackQueue.splice(0, this.ackQueue.length - 4096);
  }

  _receiveReliable(m, delivered) {
    let ch = this.chanIn.get(m.channel);
    if (!ch) { ch = { expected: 0, buf: new Map(), partial: null }; this.chanIn.set(m.channel, ch); }
    if (m.cseq < ch.expected) { this._ack(m.id); return; } // duplicate
    if (m.cseq === ch.expected) {
      this._ack(m.id);
      this._inOrder(ch, m, delivered);
      ch.expected++;
      while (ch.buf.has(ch.expected)) {
        const nx = ch.buf.get(ch.expected); ch.buf.delete(ch.expected);
        this._inOrder(ch, nx, delivered);
        ch.expected++;
      }
      return;
    }
    if (ch.buf.has(m.cseq)) { this._ack(m.id); return; }
    if (ch.buf.size >= this.maxBuffered || m.cseq - ch.expected > 100000) return; // no ack -> sender retries later
    ch.buf.set(m.cseq, { channel: m.channel, binary: m.binary, frag: m.frag, payload: m.payload.slice() });
    this._ack(m.id);
  }

  _inOrder(ch, m, delivered) {
    if (!m.frag) { delivered.push({ channel: m.channel, binary: m.binary, payload: m.payload }); return; }
    const f = m.frag;
    if (f.idx === 0) ch.partial = { fid: f.fid, cnt: f.cnt, parts: [] };
    if (!ch.partial || ch.partial.fid !== f.fid) { ch.partial = null; return; }
    ch.partial.parts.push(m.payload.slice());
    if (f.idx === f.cnt - 1) {
      const whole = concat(ch.partial.parts);
      ch.partial = null;
      delivered.push({ channel: m.channel, binary: m.binary, payload: whole });
    }
  }

  _deliverUnreliable(m, now, delivered) {
    if (!m.frag) { delivered.push({ channel: m.channel, binary: m.binary, payload: m.payload }); return; }
    const f = m.frag;
    let e = this.fragIn.get(f.fid);
    if (!e) {
      if (this.fragIn.size >= 64) { const k = this.fragIn.keys().next().value; this.fragIn.delete(k); }
      e = { cnt: f.cnt, parts: new Array(f.cnt), got: 0, t: now }; this.fragIn.set(f.fid, e);
    }
    if (e.cnt !== f.cnt || f.idx >= e.cnt || e.parts[f.idx]) return;
    e.parts[f.idx] = m.payload.slice(); e.got++;
    if (e.got === e.cnt) { this.fragIn.delete(f.fid); delivered.push({ channel: m.channel, binary: m.binary, payload: concat(e.parts) }); }
  }
}

function concat(parts) {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
