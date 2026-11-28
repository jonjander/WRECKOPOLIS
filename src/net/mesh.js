// NetCore: transport-agnostic full-mesh peer layer (pure JS; transports and clock are injected so it runs in plain node).
//
// Responsibilities: peer identity (persistent playerId), route management across transports (LAN UDP, direct UDP,
// WebRTC) with best-route selection, automatic relaying through a common neighbour when two peers have no direct
// link, reliability (link.js), heartbeats/RTT, clock sync (clock.js), peer join/leave detection, bandwidth stats.
//
// Transport contract: { name: string, shareable?: boolean, send(addr: string, bytes: Uint8Array): void }
// and the transport calls core.receive(bytes, transport, addr, via) for every datagram ('lan'|'direct'|'rtc').
import {
  T_DATA, T_REJECT, encodePacket, decodePacket, encodeReject, peekHeader, packPayload, unpackPayload, headerSize,
} from './proto.js';
import { Link } from './link.js';
import { ClockSync } from './clock.js';

const VIA_RANK = { lan: 0, direct: 1, rtc: 2, relay: 5 };
const rand32 = () => ((Math.random() * 0xfffffffe) >>> 0) + 1;

export class NetCore {
  /**
   * @param {{localId:string, name?:string, protocol:number, now?:()=>number, emit?:(type:string,payload:any)=>void,
   *          log?:(...a:any[])=>void, autoFlush?:boolean, timeoutMs?:number, heartbeatMs?:number}} o
   */
  constructor(o) {
    this.localId = String(o.localId || 'local');
    this.name = o.name || this.localId;
    this.protocol = o.protocol | 0;
    this.localNow = o.now || (() => (typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now()));
    this._emit = o.emit || (() => {});
    this.log = o.log || (() => {});
    this.autoFlush = o.autoFlush !== false;
    this.timeoutMs = o.timeoutMs ?? 5000;
    this.heartbeatMs = o.heartbeatMs ?? 250;
    this.routeLiveMs = 2500;
    this.epoch = rand32();
    this.room = null;           // room code; '*' = direct join, adopt the first room that answers
    this.clock = new ClockSync(this.localNow);
    this.handlers = new Map();
    this._peers = new Map();    // id -> internal peer
    this.peers = new Map();     // id -> public {id, name, rtt, connected, via}
    this.probes = new Map();    // key -> {t, addr, via, until, nextAt}
    this._flushQueued = false;
    this._lastGossip = 0;
    this._rejectSentAt = new Map();
    this.counters = { up: 0, down: 0, pktUp: 0, pktDown: 0, relayed: 0, upRate: 0, downRate: 0, t0: this.localNow() };
    this.chBytes = { tx: Object.create(null), rx: Object.create(null), t0: this.localNow(), up: 0, down: 0, pktUp: 0 }; // per-channel payload bytes (diagnostics)
    this.extraGossip = null;    // optional fn -> object merged into gossip (e.g. session summary)
    this.caps = null;           // optional small object advertised in pings (feature flags, e.g. {sv: 2}); peers read it via peerCaps(id)
  }

  emit(type, payload) { try { this._emit(type, payload); } catch (e) { this.log('emit failed', type, e); } }

  // ------------------------------------------------------------------ room
  setRoom(code) {
    if (code === this.room) return;
    this.room = code;
    this.clock.setMaster(null, this.localId);
  }

  clearRoom() {
    // say goodbye so peers drop us immediately instead of waiting for the timeout
    if (this.room && this.room !== '*') {
      for (let i = 0; i < 3; i++) {
        for (const p of this._peers.values()) if (p.connected) p.link.queue('~b', packPayload({ r: 'left' }).payload, false, false);
        this.flush(true);
      }
    }
    this.room = null;
    for (const p of this._peers.values()) if (p.connected) this.emit('net:peer-left', { peerId: p.id, reason: 'left-room' });
    this._peers.clear();
    this.peers.clear();
    this.probes.clear();
    this.clock.setMaster(null, this.localId);
  }

  /** Keep pinging an endpoint whose identity we don't know yet (direct join, LAN host, fresh WebRTC peer). */
  addProbe(t, addr, via, durationMs = 15000) {
    if (!t || !addr) return;
    const key = t.name + '|' + addr;
    const now = this.localNow();
    const pr = this.probes.get(key);
    if (pr) { pr.until = Math.max(pr.until, now + durationMs); return; }
    this.probes.set(key, { t, addr, via: via || t.name, until: now + durationMs, nextAt: now });
    if (this.probes.size > 256) this.probes.delete(this.probes.keys().next().value);
  }

  // ------------------------------------------------------------------ messaging API
  on(channel, fn) {
    let s = this.handlers.get(channel);
    if (!s) { s = new Set(); this.handlers.set(channel, s); }
    s.add(fn);
    return () => s.delete(fn);
  }

  send(peerId, channel, data, opts = {}) {
    try {
      const p = this._peers.get(peerId);
      if (!p || !this.room) return false;
      if (!p.connected && !opts.force) {
        if (!opts.reliable) return false;
      }
      this._queue(p, channel, data, !!opts.reliable);
      return true;
    } catch (e) { this.log('send failed', e); return false; }
  }

  broadcast(channel, data, opts = {}) {
    try {
      if (!this.room) return 0;
      const packed = packPayload(data);
      let n = 0;
      for (const p of this._peers.values()) {
        if (!p.connected) continue;
        p.link.queue(channel, packed.payload, packed.binary, !!opts.reliable);
        n++;
        this.chBytes.tx[channel] = (this.chBytes.tx[channel] || 0) + packed.payload.length;
      }
      if (n) this._scheduleFlush();
      return n;
    } catch (e) { this.log('broadcast failed', e); return 0; }
  }

  _queue(p, channel, data, reliable) {
    const packed = packPayload(data);
    this.chBytes.tx[channel] = (this.chBytes.tx[channel] || 0) + packed.payload.length;
    p.link.queue(channel, packed.payload, packed.binary, reliable);
    this._scheduleFlush();
  }

  _scheduleFlush() {
    if (!this.autoFlush || this._flushQueued) return;
    this._flushQueued = true;
    queueMicrotask(() => { this._flushQueued = false; this.flush(); });
  }

  time() { return this.clock.now(); }

  setTimeMaster(peerId) { this.clock.setMaster(peerId, this.localId); }

  connectedPeerIds() { const out = []; for (const p of this._peers.values()) if (p.connected) out.push(p.id); return out; }

  isConnected(id) { return id === this.localId || !!this._peers.get(id)?.connected; }

  /** Feature flags a peer advertised in its pings (null = none yet / older build). */
  peerCaps(id) { return this._peers.get(id)?.caps || null; }

  /** Per-channel payload kbps since the last call + total wire kbps and packets/s (diagnostics; resets). */
  channelStats() {
    const c = this.chBytes, now = this.localNow(), secs = Math.max(0.001, (now - c.t0) / 1000);
    const kb = (o) => { const r = {}; for (const k in o) r[k] = Math.round(o[k] * 8 / secs / 100) / 10; return r; };
    const out = { tx: kb(c.tx), rx: kb(c.rx), upKbps: Math.round(c.up * 8 / secs / 100) / 10, downKbps: Math.round(c.down * 8 / secs / 100) / 10, pktUp: Math.round(c.pktUp / secs) };
    this.chBytes = { tx: Object.create(null), rx: Object.create(null), t0: now, up: 0, down: 0, pktUp: 0 };
    return out;
  }

  stats() {
    let n = 0, rtt = 0;
    for (const p of this._peers.values()) if (p.connected) { n++; rtt += p.rtt || 0; }
    return {
      peers: n, upKbps: Math.round(this.counters.upRate * 8 / 100) / 10, downKbps: Math.round(this.counters.downRate * 8 / 100) / 10,
      avgRtt: n ? Math.round(rtt / n) : 0, relayed: this.counters.relayed,
    };
  }

  // ------------------------------------------------------------------ receive path
  _peer(id) {
    let p = this._peers.get(id);
    if (!p) {
      p = {
        id, name: id, epoch: 0, link: new Link(), routes: new Map(), candidates: new Map(),
        lastHeard: 0, created: this.localNow(), connected: false, rtt: 0, neighbors: new Set(), neighborsAt: 0,
        lastPingAt: 0, everConnected: false, disconnectedAt: 0, via: null,
      };
      this._peers.set(id, p);
    }
    return p;
  }

  receive(bytes, t, addr, via) {
    try { this._receive(bytes, t, addr, via || t.name); } catch (e) { this.log('bad packet from', addr, e && e.message); }
  }

  _receive(bytes, t, addr, via) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const now = this.localNow();
    this.counters.down += bytes.length; this.counters.pktDown++; this.chBytes.down += bytes.length;
    const h = peekHeader(bytes);
    if (!h) return;
    if (h.protocol !== this.protocol) {
      if (h.type === T_REJECT) { this.emit('net:version-mismatch', { theirProtocol: h.protocol, ourProtocol: this.protocol, addr }); return; }
      const last = this._rejectSentAt.get(addr) || 0;
      if (now - last > 1000) {
        this._rejectSentAt.set(addr, now);
        if (this._rejectSentAt.size > 64) this._rejectSentAt.delete(this._rejectSentAt.keys().next().value);
        try { t.send(addr, encodeReject(this.protocol, h.protocol)); } catch {}
      }
      this.emit('net:version-mismatch', { theirProtocol: h.protocol, ourProtocol: this.protocol, addr, incoming: true });
      return;
    }
    if (h.type === T_REJECT) return; // same protocol: stale/irrelevant
    const p = decodePacket(bytes);
    if (p.type !== T_DATA || p.from === this.localId || !p.from) return;
    if (!this.room) return;
    if (p.room !== this.room) {
      if (this.room === '*' && p.room && p.room !== '*') {
        // direct join: adopt the room of whoever answers our probe
        this.room = p.room;
        this.emit('net:room-adopted', { room: p.room, from: p.from, addr });
      } else {
        if ((p.room === '' || p.room === '*') && this.room !== '*') this._answerRoomless(t, addr, p.from);
        return;
      }
    }
    if (p.to && p.to !== this.localId) { this._relay(bytes, p, now); return; }

    let peer = this._peers.get(p.from);
    if (peer && peer.epoch && p.epoch !== peer.epoch) {
      // the peer restarted (new process): treat as leave + rejoin with fresh link state
      if (peer.connected) this._disconnect(peer, 'restarted');
      peer.link = new Link();
    }
    peer = this._peer(p.from);
    peer.epoch = p.epoch;
    if (p.hop === 0) {
      const key = t.name + '|' + addr;
      let r = peer.routes.get(key);
      if (!r) { r = { t, addr, via, lastHeard: 0, key }; peer.routes.set(key, r); if (peer.routes.size > 8) this._pruneRoutes(peer, now); }
      r.lastHeard = now;
      peer.candidates.delete(key);
      this.probes.delete(key);
    }
    const res = peer.link.receive(p, now);
    if (res.drop) return;
    peer.lastHeard = now;
    if (!peer.connected) {
      peer.connected = true; peer.everConnected = true; peer.disconnectedAt = 0; peer.lastJoinAt = now;
      this._updatePublic(peer, now);
      this.emit('net:peer-joined', { peerId: peer.id });
    } else if (res.resetOut || (res.resetIn && peer._established)) {
      this.emit('net:peer-reset', { peerId: peer.id });
    }
    peer._established = true;
    if (peer.link.ackQueue.length) this._scheduleFlush();
    for (const d of res.delivered) this._dispatch(peer, d, now);
  }

  _answerRoomless(t, addr, from) {
    const pkt = encodePacket({ type: T_DATA, room: this.room, from: this.localId, to: from, epoch: this.epoch, acks: [], msgs: [{ channel: '~r', reliable: false, ...packPayload({ room: this.room }) }] }, this.protocol);
    try { t.send(addr, pkt); this.counters.up += pkt.length; } catch {}
  }

  _relay(bytes, p, now) {
    if (p.hop >= 2) return;
    const target = this._peers.get(p.to);
    if (!target) return;
    const r = this._bestDirect(target, now);
    if (!r) return;
    bytes[p.hopOffset] = p.hop + 1;
    try { r.t.send(r.addr, bytes); this.counters.up += bytes.length; this.counters.relayed++; } catch {}
  }

  _dispatch(peer, d, now) {
    const ch = d.channel;
    this.chBytes.rx[ch] = (this.chBytes.rx[ch] || 0) + d.payload.length;
    if (ch.charCodeAt(0) === 126 /* ~ */) {
      const m = unpackPayload(d.binary, d.payload);
      if (!m || typeof m !== 'object') return;
      switch (ch) {
        case '~p': // ping
          this._queue(peer, '~q', { t: m.t, r: this.time() }, false);
          if (m.n) peer.name = String(m.n).slice(0, 32);
          // route confirmation: the transports on which this peer hears US ('' = none). Older builds don't send it.
          if (typeof m.hv === 'string') { peer.hearsUs = m.hv; peer.hearsUsAt = now; }
          if (m.c && typeof m.c === 'object' && !Array.isArray(m.c)) peer.caps = m.c; // feature flags (unknown keys ignored)
          // busy hint: the peer is about to block its main thread (loading a level) -> don't time it out meanwhile
          if (typeof m.b === 'number') peer.graceUntil = m.b > 0 ? now + Math.min(m.b, 30000) : 0;
          return;
        case '~q': { // pong
          const rtt = now - m.t;
          if (rtt >= 0 && rtt < 10000) {
            peer.rtt = peer.rtt ? peer.rtt * 0.8 + rtt * 0.2 : rtt;
            peer.link.setRtt(rtt);
            if (this.clock.masterId === peer.id) this.clock.addSample(m.t, m.r, now);
          }
          return;
        }
        case '~g': this._onGossip(peer, m, now); return;
        case '~b': if (peer.connected) this._disconnect(peer, 'left'); return;
        default: return;
      }
    }
    const set = this.handlers.get(ch);
    if (!set || !set.size) return;
    const data = unpackPayload(d.binary, d.payload);
    for (const fn of [...set]) {
      try { fn(data, peer.id); } catch (e) { this.log(`handler for "${ch}" threw`, e && e.stack || e); }
    }
  }

  _onGossip(peer, m, now) {
    if (m.name) peer.name = String(m.name).slice(0, 32);
    if (Array.isArray(m.n)) { peer.neighbors = new Set(m.n.slice(0, 64).map(String)); peer.neighborsAt = now; }
    if (m.x !== undefined) peer.extra = m.x;
    // learn about peers we don't know yet (mesh completion) + candidate addresses for hole punching
    if (Array.isArray(m.a)) {
      for (const e of m.a.slice(0, 64)) {
        if (!Array.isArray(e) || e.length < 3) continue;
        const [id, tname, addr] = e.map(String);
        if (id === this.localId) continue;
        const t = this._transports?.get(tname);
        const q = this._peer(id);
        if (!t || !addr) continue;
        const key = tname + '|' + addr;
        if (q.routes.has(key) || q.candidates.has(key)) { const c = q.candidates.get(key); if (c) c.until = now + 20000; continue; }
        if (q.candidates.size >= 6) continue;
        q.candidates.set(key, { t, addr, via: e[3] || tname, until: now + 20000, nextAt: now });
      }
    }
    if (Array.isArray(m.n)) for (const id of m.n) if (id !== this.localId) this._peer(String(id));
  }

  registerTransport(t) {
    if (!this._transports) this._transports = new Map();
    this._transports.set(t.name, t);
  }

  // ------------------------------------------------------------------ routing
  _bestDirect(p, now) {
    let best = null, bestScore = Infinity;
    for (const r of p.routes.values()) {
      if (now - r.lastHeard > this.routeLiveMs) continue;
      const s = (VIA_RANK[r.via] ?? 3) * 1000 + (now - r.lastHeard) / 10;
      if (s < bestScore) { bestScore = s; best = r; }
    }
    return best;
  }

  /** Transport names (comma list) on which we heard peer p within routeLiveMs: sent to p in pings (route confirmation). */
  _heardOn(p, now) {
    let s = '';
    for (const r of p.routes.values()) if (now - r.lastHeard <= this.routeLiveMs && !s.split(',').includes(r.t.name)) s = s ? s + ',' + r.t.name : r.t.name;
    return s;
  }

  _route(p, now) {
    const direct = this._bestDirect(p, now);
    // Route confirmation (per transport): the peer tells us in its pings on which transports it hears us. Hearing THEM
    // on a route doesn't mean they hear US on it (Windows firewall blocking inbound UDP on one PC, LAN + WebRTC both up):
    // keep using a transport they confirm, even if our own receive side prefers another one.
    const conf = p.hearsUsAt && now - p.hearsUsAt < 3500 ? p.hearsUs : null; // null = unknown (older build / no report yet)
    if (conf) {
      if (direct && conf.split(',').includes(direct.t.name)) return { r: direct, via: direct.via };
      let best = null;
      for (const r of p.routes.values()) if (conf.split(',').includes(r.t.name) && (!best || r.lastHeard > best.lastHeard)) best = r;
      if (best) return { r: best, via: best.via };
    }
    // asymmetric link check: if they recently told us whom they hear and we're not in it, our direct packets don't arrive
    const theyMissUs = conf === '' || (p.neighborsAt && now - p.neighborsAt < 3000 && !p.neighbors.has(this.localId) && now - p.created > 3000);
    if (direct && !theyMissUs) return { r: direct, via: direct.via };
    // relay through the best connected neighbour that hears the target directly
    let relay = null, relayRtt = Infinity;
    for (const b of this._peers.values()) {
      if (b === p || !b.connected || !b.neighbors.has(p.id) || now - b.neighborsAt > 3500) continue;
      const br = this._bestDirect(b, now);
      if (!br) continue;
      const score = (b.rtt || 100) + (VIA_RANK[br.via] ?? 3) * 20;
      if (score < relayRtt) { relayRtt = score; relay = br; }
    }
    if (relay) return { r: relay, via: 'relay' };
    // they don't hear us and nobody can relay: also try every other route we know (other transport / address) until
    // their pings confirm one (costs extra bandwidth only while the link is broken one way)
    if (direct) return { r: direct, via: direct.via, spray: theyMissUs ? this._sprayRoutes(p, direct, now) : null };
    // last resort: most recently heard route, even if stale
    let last = null;
    for (const r of p.routes.values()) if (!last || r.lastHeard > last.lastHeard) last = r;
    return last ? { r: last, via: last.via, spray: theyMissUs ? this._sprayRoutes(p, last, now) : null } : null;
  }

  _sprayRoutes(p, except, now) {
    let out = null;
    for (const r of p.routes.values()) {
      if (r === except || now - r.lastHeard > 60000) continue;
      (out || (out = [])).push(r);
      if (out.length >= 3) break;
    }
    return out;
  }

  _pruneRoutes(p, now) {
    const list = [...p.routes.values()].sort((a, b) => b.lastHeard - a.lastHeard);
    for (const r of list.slice(4)) p.routes.delete(r.key);
  }

  // ------------------------------------------------------------------ send path
  _sendPacket(p, pkt, route, now) {
    // 'to' (~17 B) is only needed when the packet may land elsewhere: relayed, sprayed, or on a route we haven't heard
    // from lately (the address may belong to someone else by now). On a connected peer's live direct route it's omitted
    // ('' = for whoever receives it; every build accepts that).
    const to = p.connected && !route.spray && route.via !== 'relay' && now - route.r.lastHeard < 1000 && !this.alwaysTo ? '' : p.id;
    const bytes = encodePacket({
      type: T_DATA, hop: 0, room: this.room, from: this.localId, to, epoch: this.epoch,
      lflags: pkt.lflags, seq: pkt.seq, myLink: pkt.myLink, yourLink: pkt.yourLink, acks: pkt.acks, msgs: pkt.msgs,
    }, this.protocol);
    try { route.r.t.send(route.r.addr, bytes); } catch (e) { this.log('transport send failed', e && e.message); }
    this.counters.up += bytes.length; this.counters.pktUp++; this.chBytes.up += bytes.length; this.chBytes.pktUp++;
    if (route.spray) for (const r of route.spray) {
      try { r.t.send(r.addr, bytes); } catch {}
      this.counters.up += bytes.length; this.counters.pktUp++; this.chBytes.up += bytes.length; this.chBytes.pktUp++;
    }
  }

  /** Send everything queued (called on a microtask after sends, and from tick()). */
  flush(force = false) {
    if (!this.room) return;
    const now = this.localNow();
    const base = headerSize(this.room, this.localId, 'x'.repeat(24));
    for (const p of this._peers.values()) {
      if (!force && !p.link.hasWork(now)) continue;
      const route = this._route(p, now);
      if (!route) { p.link.unrel.length = 0; continue; } // reliable stays queued until a route appears
      p.via = route.via;
      const pkts = p.link.build(now, base);
      for (const pkt of pkts) this._sendPacket(p, pkt, route, now);
    }
  }

  _sendProbe(t, addr, to, now) {
    const msgs = [{ channel: '~p', reliable: false, ...packPayload({ t: now, n: this.name }) }];
    const room = this.room === '*' ? '' : this.room;
    const bytes = encodePacket({ type: T_DATA, room, from: this.localId, to: to || '', epoch: this.epoch, acks: [], msgs }, this.protocol);
    try { t.send(addr, bytes); } catch {}
    this.counters.up += bytes.length; this.counters.pktUp++; this.chBytes.up += bytes.length; this.chBytes.pktUp++;
  }

  _disconnect(p, reason) {
    if (!p.connected) return;
    p.connected = false;
    p.disconnectedAt = this.localNow();
    p.link = new Link();           // drop all queued state -> bounded memory; peer re-syncs via SYN if it returns
    p.neighbors = new Set();       // routes are kept (stale) so we keep knocking: heals partitions / NAT rebinding
    this._updatePublic(p, p.disconnectedAt);
    this.emit('net:peer-left', { peerId: p.id, reason });
  }

  _updatePublic(p, now) {
    let pub = this.peers.get(p.id);
    if (!pub) { pub = { id: p.id, name: p.name, rtt: 0, connected: false, via: null }; this.peers.set(p.id, pub); }
    pub.name = p.name; pub.rtt = Math.round(p.rtt || 0); pub.connected = p.connected; pub.via = p.connected ? (p.via || this._route(p, now)?.via || null) : null;
  }

  /**
   * Tell peers we're about to stall (level loading blocks the JS thread for seconds): they extend our liveness
   * timeout by up to `ms` (max 30 s). setBusy(0) when done. Without this, a slow load looks like a crash and
   * triggers a needless leader migration / AI takeover.
   */
  setBusy(ms) {
    try {
      const now = this.localNow();
      this._busyUntil = ms > 0 ? now + ms : 0;
      if (!this.room) return;
      for (const p of this._peers.values()) if (p.connected) { p.lastPingAt = now; this._queue(p, '~p', { t: now, n: this.name, b: ms > 0 ? ms : 0, hv: this._heardOn(p, now) }, false); }
      this.flush();
    } catch (e) { this.log('setBusy failed', e); }
  }

  /** Periodic work: heartbeats, timeouts, gossip, probes, resends. Call every ~20ms. */
  tick() {
    if (!this.room) return;
    const now = this.localNow();
    const gossipDue = now - this._lastGossip >= 1000;
    if (gossipDue) this._lastGossip = now;
    let gossip = null;
    if (gossipDue) gossip = this._makeGossip(now);
    for (const p of [...this._peers.values()]) {
      if (p.connected && now - p.lastHeard > this.timeoutMs && !(p.graceUntil > now)) { this._disconnect(p, 'timeout'); continue; }
      if (!p.connected) {
        // forget peers nobody has mentioned for a while (bounded memory)
        const mentioned = [...this._peers.values()].some((b) => b.connected && b.neighbors.has(p.id) && now - b.neighborsAt < 5000);
        const age = p.disconnectedAt ? now - p.disconnectedAt : now - p.created;
        if (!mentioned && age > (p.everConnected ? 60000 : 15000)) { this._peers.delete(p.id); this.peers.delete(p.id); continue; }
      }
      if (p.link.overflow) { this.log('link overflow, restarting stream to', p.id); p.link.restartOut(); this.emit('net:peer-reset', { peerId: p.id }); }
      // heartbeat: 4 Hz while idle; 1 Hz while other traffic flows (liveness comes from any packet)
      const busy = p.connected && now - p.lastHeard < 100 && now - (p.lastJoinAt || 0) > 5000;
      if (now - p.lastPingAt >= (!p.connected ? 1000 : busy ? 1000 : this.heartbeatMs)) {
        p.lastPingAt = now;
        // hv: transports we hear this peer on (route confirmation for its side, see _route)
        const hv = this._heardOn(p, now);
        const ping = { t: now, n: this.name, hv };
        if (this._busyUntil > now) ping.b = this._busyUntil - now;
        if (this.caps) ping.c = this.caps;
        this._queue(p, '~p', ping, false);
      }
      if (gossip && p.connected) this._queue(p, '~g', gossip, false);
      // while relaying, keep knocking on known direct routes so we switch back as soon as the path recovers
      if (p.connected && p.via === 'relay' && p.routes.size && now - (p.lastDirectProbe || 0) > 1000) {
        p.lastDirectProbe = now;
        for (const r of p.routes.values()) if (now - r.lastHeard < 60000) this._sendProbe(r.t, r.addr, p.id, now);
      }
      // candidate routes (addresses learned via gossip): punch until heard
      if (p.candidates.size) {
        for (const [key, c] of p.candidates) {
          if (now > c.until) { p.candidates.delete(key); continue; }
          if (now >= c.nextAt) { c.nextAt = now + 500; this._sendProbe(c.t, c.addr, p.id, now); }
        }
      }
      this._updatePublic(p, now);
    }
    for (const [key, pr] of this.probes) {
      if (now > pr.until) { this.probes.delete(key); continue; }
      if (now >= pr.nextAt) { pr.nextAt = now + 400; this._sendProbe(pr.t, pr.addr, '', now); }
    }
    this.flush();
    const dt = now - this.counters.t0;
    if (dt >= 1000) {
      this.counters.upRate = this.counters.up * 1000 / dt; this.counters.downRate = this.counters.down * 1000 / dt;
      this.counters.up = 0; this.counters.down = 0; this.counters.t0 = now;
    }
  }

  _makeGossip(now) {
    const n = [], a = [];
    for (const p of this._peers.values()) {
      if (!p.connected) continue;
      const r = this._bestDirect(p, now);
      if (!r) continue;
      n.push(p.id);
      for (const rr of p.routes.values()) if (rr.t.shareable && now - rr.lastHeard < this.routeLiveMs) a.push([p.id, rr.t.name, rr.addr, rr.via]);
    }
    // addresses are only needed to complete the mesh: send them when the neighbour set changes + every 5 s
    const key = n.slice().sort().join(',');
    const withAddrs = key !== this._lastGossipKey || now - (this._lastAddrGossip || 0) > 5000;
    if (withAddrs) { this._lastGossipKey = key; this._lastAddrGossip = now; }
    const g = withAddrs ? { name: this.name, n, a } : { n };
    if (this.extraGossip) { try { g.x = this.extraGossip(); } catch {} }
    return g;
  }
}
