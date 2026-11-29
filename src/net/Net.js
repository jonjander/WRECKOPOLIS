// NET: peer-to-peer full-mesh transport (owned by NET agent).
//
// Contract (all methods safe to call in any state; never throw to callers):
//   net.localId                       persistent player id (settings.playerId)
//   net.peers                         Map<peerId, {id, name, rtt, connected, via:'lan'|'rtc'|'direct'|'relay'}>
//   await net.start({name})            start LAN discovery listener etc. (idempotent)
//   await net.hostRoom()               -> roomCode (string) ; advertises on LAN + internet signaling
//   await net.joinRoom(codeOrAddress)  -> {ok, error?, roomCode?}  (room code, 'lan' = first LAN room, or "ip[:port]" for direct)
//   net.leaveRoom()
//   net.inRoom, net.roomCode
//   net.getLanRooms()                  -> [{roomCode, hostName, players, maxPlayers, phase, address, version, protocol, compatible}]
//   net.broadcast(channel, data, {reliable})   send to all peers (data: JSON-able object, or Uint8Array for binary)
//   net.send(peerId, channel, data, {reliable})
//   net.on(channel, (data, fromPeerId) => {}) -> off()
//   net.time()                         synchronized clock in ms (same value on all peers, +-~10ms; may JUMP once at the
//                                      first sync after joining / on big corrections: never use it for local timing)
//   (extra) net.localTime()            this machine's monotonic ms clock (not synchronized, never jumps)
//   net.stats()                        {peers, upKbps, downKbps, avgRtt}
//   (extra) net.setAdvert({hostName, players, maxPlayers, phase, isLeader}) LAN beacon info (Session keeps it fresh)
//   (extra) net.setTimeMaster(peerId)  whose clock net.time() follows (Session: the leader)
// Test flags: --netNoLan (internet/WebRTC only), --netNoRtc (LAN/direct only), --netlog (log replication).
//   (extra) net.setName(name), net.status, net.statusMessage, net.internetStatus, net.isConnected(id), net.connectedPeerIds()
// Bus events: 'net:peer-joined' {peerId}, 'net:peer-left' {peerId, reason}, 'net:status' {status, message},
//             'net:peer-reset' {peerId} (link state was rebuilt: re-sync app state), 'net:lan-rooms' {rooms}
//
// Transports: LAN/direct UDP (udp.js), WebRTC via trystero (rtc.js). Mesh/routing/reliability/clock: mesh.js.
// Browser/PWA build (IS_WEB): no UDP in a browser -> WebRTC (room code) only; LAN status is 'off' and hidden from the
// status text; exe peers always join the same trystero room for every room, so exe <-> web works both ways (FIX-WEB.md).
import { settings } from '../core/settings.js';
import { bus } from '../core/events.js';
import { nodeRequire, PROTOCOL_VERSION, GAME_VERSION, args, IS_WEB } from '../core/env.js';
import { NetCore } from './mesh.js';
import { UdpTransport, GAME_PORT } from './udp.js';
import { RtcTransport } from './rtc.js';
import { makeRoomCode, normalizeRoomCode, parseAddress } from './proto.js';
import { SNAP_VERSION } from './snapcodec.js';

// browser: WebRTC only (relay signalling + ICE over mobile networks can take a while) -> wait longer for the first peer
const JOIN_TIMEOUT_MS = IS_WEB ? 20000 : 12000;

/** settings.js appends '-<instance>' on every launch with --instance; collapse repeats and bound the length. */
function sanitizeId(id) {
  if (typeof id !== 'string' || !id) return '';
  const m = /^(.*?)((?:-\d+)+)$/.exec(id);
  const out = m ? m[1] + '-' + m[2].split('-').pop() : id;
  return out.replace(/[^\w\-]/g, '').slice(0, 40);
}
const LAN_ROOM_TTL_MS = 4000;

/**
 * Test-only network impairment (flags): --netClockSkew=<ms> (this PC's wall clock is off by ms, like two real PCs),
 * --netLoss=<0..1> (drop outgoing datagrams), --netLag=<ms> --netJitter=<ms> (delay outgoing), --netBlackout=<s>:<dur>
 * (drop ALL outgoing traffic for dur seconds starting s seconds after launch: one-way outage, we still hear them).
 */
function impairment(a) {
  const loss = Math.max(0, Math.min(1, parseFloat(a.netLoss) || 0)), lag = Math.max(0, parseFloat(a.netLag) || 0), jit = Math.max(0, parseFloat(a.netJitter) || 0);
  let bo = null;
  if (typeof a.netBlackout === 'string') { const [s, d] = a.netBlackout.split(':').map(parseFloat); if (s >= 0 && d > 0) bo = { from: s * 1000, to: (s + d) * 1000 }; }
  if (!loss && !lag && !jit && !bo) return null;
  const t0 = performance.now();
  console.warn(`[net] TEST impairment: loss=${loss} lag=${lag} jitter=${jit} blackout=${a.netBlackout || '-'}`);
  return (t) => {
    const send = t.send.bind(t);
    t.send = (addr, bytes) => {
      const el = performance.now() - t0;
      if (bo && el >= bo.from && el < bo.to) return;
      if (loss && Math.random() < loss) return;
      const d = lag + Math.random() * jit;
      if (d > 0) { const copy = bytes.slice(); setTimeout(() => send(addr, copy), d); } else send(addr, bytes);
    };
    return t;
  };
}

export class Net {
  constructor() {
    this.localId = sanitizeId(settings.playerId) || ('p' + Math.random().toString(36).slice(2, 10));
    this.name = settings.playerName || 'Player';
    let a = {};
    try { a = args() || {}; } catch {}
    const skew = parseFloat(a.netClockSkew) || 0;
    if (skew) console.warn('[net] TEST clock skew ' + skew + ' ms');
    this._impair = impairment(a);
    this.core = new NetCore({
      localId: this.localId, name: this.name, protocol: PROTOCOL_VERSION,
      now: skew ? () => performance.timeOrigin + performance.now() + skew : undefined,
      emit: (t, p) => this._onCoreEvent(t, p),
      log: (...a) => console.warn('[net]', ...a),
    });
    // peers send us compact v2 car snapshots only once every peer advertises sv>=2. --netCompat (test): behave like an
    // older build on the wire (no caps -> everyone sends v1 snapshots; 'to' always set)
    if (!a.netCompat) this.core.caps = { sv: SNAP_VERSION }; else { this.core.alwaysTo = true; console.warn('[net] TEST compat wire format (v1 snapshots, full headers)'); }
    this.core.clock.onJump = (d, why) => console.log(`[net] clock ${why}: ${d >= 0 ? '+' : ''}${Math.round(d)} ms (master ${this.core.clock.masterId})`);
    this.peers = this.core.peers;
    this.handlers = this.core.handlers;
    this.inRoom = false;
    this.roomCode = null;
    this.status = 'idle';
    this.statusMessage = 'Offline';
    this.internetStatus = 'idle';
    this.internetMessage = '';
    this.lanStatus = 'starting';
    this.advert = { hostName: this.name, players: 1, maxPlayers: 20, phase: 'lobby', isLeader: true };
    this._lanRooms = new Map();   // key: roomCode|id -> beacon
    this._started = false;
    this._startP = null;
    this._timer = null;
    this._lastBeacon = 0;
    this._mismatch = null;
    this.udp = null;
    this.rtc = null;
    this._cpu = { t0: 0, ms: 0, depth: 0 };   // main-thread time spent in the net layer (receive/tick/flush), for --netStats
    const flush = this.core.flush.bind(this.core);
    this.core.flush = (force) => this._timed(flush, force);
  }

  _timed(fn, a) {
    const c = this._cpu;
    if (c.depth) return fn(a);
    c.depth++;
    const c0 = performance.now();
    try { return fn(a); } finally { c.depth--; c.ms += performance.now() - c0; }
  }

  _recv(bytes, t, addr, via) {
    const c = this._cpu, c0 = performance.now();
    c.depth++;
    try { this.core.receive(bytes, t, addr, via); } finally { c.depth--; if (!c.depth) c.ms += performance.now() - c0; }
  }

  /** {pct} share of the main thread spent in the net layer since the last call (receive + tick + flush). */
  cpuStats() {
    const now = performance.now(), c = this._cpu;
    const pct = c.t0 ? c.ms / Math.max(1, now - c.t0) * 100 : 0;
    c.t0 = now; c.ms = 0;
    return { pct };
  }

  // ------------------------------------------------------------------ lifecycle
  async start({ name } = {}) {
    if (name) this.setName(name);
    if (this._startP) return this._startP;
    let a = {};
    try { a = args() || {}; } catch {}
    this._startP = (async () => {
      if (!a.netNoLan && !IS_WEB) try {
        const dgram = nodeRequire ? nodeRequire('dgram') : null;
        const os = nodeRequire ? nodeRequire('os') : null;
        this.udp = new UdpTransport({
          dgram, os, log: (...a) => console.warn(...a),
          onPacket: (bytes, addr, via) => this._recv(bytes, this.udp, addr, via),
          onBeacon: (b, addr) => this._onBeacon(b, addr),
          onQuery: (addr) => { if (this.inRoom && this.roomCode && this.roomCode !== '*') this.udp.sendBeaconTo(addr, this._beacon()); },
        });
        const ok = await this.udp.start();
        if (ok && this._impair) this._impair(this.udp);
        this.lanStatus = ok ? 'ok' : 'error';
        if (ok) this.core.registerTransport(this.udp);
        else console.warn('[net] LAN unavailable:', this.udp.error);
      } catch (e) { this.lanStatus = 'error'; console.warn('[net] LAN start failed', e); }
      else this.lanStatus = 'off';
      if (!a.netNoRtc) try {
        this.rtc = new RtcTransport({
          log: (...a) => console.warn(...a),
          onPacket: (bytes, addr) => this._recv(bytes, this.rtc, addr, 'rtc'),
          onPeer: (addr) => this.core.addProbe(this.rtc, addr, 'rtc', 30000),
          onStatus: (state, text) => { this.internetStatus = state; this.internetMessage = text; console.log('[net] internet: ' + text); this._refreshStatus(); },
        });
        if (this._impair) this._impair(this.rtc);
        this.core.registerTransport(this.rtc);
      } catch (e) { console.warn('[net] rtc init failed', e); }
      this._timer = setInterval(() => this._tick(), 20);
      try { window.addEventListener('beforeunload', () => { try { this.leaveRoom(); } catch {} }); } catch {}
      this._started = true;
      return true;
    })();
    return this._startP;
  }

  /** About to block the thread (loading) for up to ms: peers won't time us out meanwhile. setBusy(0) when done. */
  setBusy(ms) { try { this.core?.setBusy?.(ms); } catch (e) { console.error('[net] setBusy', e); } }

  setName(name) {
    if (!name) return;
    this.name = String(name).slice(0, 24);
    this.core.name = this.name;
  }

  _tick() {
    try { this._timed(this._coreTick || (this._coreTick = () => this.core.tick())); } catch (e) { console.error('[net] tick failed', e); }
    const now = Date.now();
    if (this.inRoom && this.roomCode && this.roomCode !== '*' && this.udp?.ok && now - this._lastBeacon > 1000) {
      this._lastBeacon = now;
      try { this.udp.sendBeacon(this._beacon()); } catch {}
    }
    if (this.status === 'connected' || this.status === 'hosting') {
      if (now - (this._lastStatusAt || 0) > 2000) this._refreshStatus();
    }
  }

  // ------------------------------------------------------------------ rooms
  async hostRoom() {
    try {
      await this.start();
      this._joinToken = (this._joinToken || 0) + 1; // cancels a pending join
      if (this.inRoom) this.leaveRoom();
      const code = makeRoomCode();
      this.core.setRoom(code);
      this.inRoom = true; this.roomCode = code;
      this._lastBeacon = 0;
      this._setStatus('hosting', `Hosting room ${code}`);
      if (this.rtc) this.rtc.join(this._rtcRoomName(code)).catch(() => {});
      return code;
    } catch (e) {
      console.error('[net] hostRoom failed', e);
      this._setStatus('error', 'Could not host: ' + (e && e.message || e));
      return null;
    }
  }

  async joinRoom(input) {
    try {
      await this.start();
      const s = String(input ?? '').trim();
      if (!s) return { ok: false, error: 'Enter a room code or an IP address' };
      let code = null, direct = null, lanAddr = null;
      if (s.toLowerCase() === 'lan') {
        const rooms = this.getLanRooms();
        const room = rooms.find((r) => r.compatible && r.players < r.maxPlayers) || rooms.find((r) => r.compatible);
        if (!room) {
          const inc = rooms.find((r) => !r.compatible);
          if (inc) return { ok: false, error: `Found a LAN game (${inc.roomCode}) but it runs a different game version (${inc.version}). Update both games to the same version.` };
          return { ok: false, error: 'No LAN games found yet — still searching…' };
        }
        code = room.roomCode; lanAddr = room.address;
      } else if (normalizeRoomCode(s)) {
        code = normalizeRoomCode(s);
      } else if (parseAddress(s, GAME_PORT)) {
        direct = parseAddress(s, GAME_PORT);
      } else {
        return { ok: false, error: 'That is not a room code (5 letters, e.g. KM7QX) or an IP address (e.g. 192.168.1.20:47810)' };
      }
      if (this.inRoom) this.leaveRoom();
      const token = this._joinToken = (this._joinToken || 0) + 1;
      this._mismatch = null;
      this.inRoom = true;
      if (code) {
        this.core.setRoom(code); this.roomCode = code;
        this._setStatus('joining', `Looking for room ${code}…`);
        if (lanAddr && this.udp?.ok) this.core.addProbe(this.udp, lanAddr, 'lan', JOIN_TIMEOUT_MS + 5000);
        for (const b of this._lanRooms.values()) if (b.roomCode === code && this.udp?.ok) this.core.addProbe(this.udp, b.address, 'lan', JOIN_TIMEOUT_MS + 5000);
        if (this.rtc) this.rtc.join(this._rtcRoomName(code)).catch(() => {});
      } else {
        if (!this.udp?.ok) { this.inRoom = false; return { ok: false, error: IS_WEB ? 'Direct IP needs the PC version: in the browser, join with the 5-letter room code' : 'Direct IP join needs UDP networking, which is unavailable on this PC' }; }
        this.core.setRoom('*'); this.roomCode = '*';
        this._direct = direct;
        this._setStatus('joining', `Contacting ${direct.host}…`);
        this.core.addProbe(this.udp, `${direct.host}:${direct.port}`, undefined, JOIN_TIMEOUT_MS + 5000);
        this.udp.query(direct.host);
      }
      const t0 = Date.now();
      while (Date.now() - t0 < JOIN_TIMEOUT_MS) {
        await new Promise((r) => setTimeout(r, 100));
        if (!this.inRoom || token !== this._joinToken) return { ok: false, error: 'Join cancelled' };
        if (this.core.connectedPeerIds().length > 0 && this.roomCode !== '*') {
          this._setStatus('connected', `Connected to room ${this.roomCode}`);
          return { ok: true, roomCode: this.roomCode };
        }
        if (this._mismatch) break;
      }
      const err = this._mismatch
        ? `Version mismatch: that game uses network protocol ${this._mismatch.theirProtocol}, you have ${PROTOCOL_VERSION}. Both players need the same game version.`
        : code
          ? `Room ${code} not found. Check the code — the host may be offline, or behind a strict firewall (try LAN or direct IP).`
          : `No game answered at ${direct.host}:${direct.port}. Check the address, and that UDP port ${GAME_PORT} is open/forwarded on the host.`;
      if (token === this._joinToken) { this.leaveRoom(); this._setStatus('error', err); }
      return { ok: false, error: err };
    } catch (e) {
      console.error('[net] joinRoom failed', e);
      try { this.leaveRoom(); } catch {}
      const err = 'Join failed: ' + (e && e.message || e);
      this._setStatus('error', err);
      return { ok: false, error: err };
    }
  }

  leaveRoom() {
    try { this.core.clearRoom(); } catch (e) { console.warn('[net] clearRoom', e); }
    try { this.rtc?.leave(); } catch {}
    const was = this.inRoom;
    this.inRoom = false; this.roomCode = null; this._direct = null;
    if (was) this._setStatus('idle', 'Offline');
  }

  _rtcRoomName(code) { return 'wreckopolis-' + code + '-' + PROTOCOL_VERSION; }

  // ------------------------------------------------------------------ LAN discovery
  setAdvert(info = {}) { Object.assign(this.advert, info); }

  _beacon() {
    const a = this.advert;
    return {
      app: 'wreckopolis', roomCode: this.roomCode, hostName: String(a.hostName || this.name).slice(0, 24),
      players: a.players | 0, maxPlayers: a.maxPlayers | 0 || 20, phase: a.phase || 'lobby', leader: !!a.isLeader,
      version: GAME_VERSION, protocol: PROTOCOL_VERSION, port: this.udp?.gamePort || 0, id: this.localId,
    };
  }

  _onBeacon(b, addr) {
    if (!b || b.app !== 'wreckopolis' || !b.roomCode || b.id === this.localId) return;
    const code = String(b.roomCode).slice(0, 8);
    const entry = {
      roomCode: code, hostName: String(b.hostName || '?').slice(0, 24), players: b.players | 0, maxPlayers: b.maxPlayers | 0 || 20,
      phase: String(b.phase || 'lobby'), version: String(b.version || '?'), protocol: b.protocol | 0, leader: !!b.leader,
      address: addr, id: String(b.id || ''), seenAt: Date.now(),
    };
    entry.compatible = entry.protocol === PROTOCOL_VERSION;
    const key = code + '|' + entry.id;
    const isNew = !this._lanRooms.has(key);
    this._lanRooms.set(key, entry);
    if (this._lanRooms.size > 200) this._lanRooms.delete(this._lanRooms.keys().next().value);
    if (this.inRoom && this.udp?.ok) {
      if (this.roomCode === code && !this.core.isConnected(entry.id)) this.core.addProbe(this.udp, addr, 'lan', 5000);
      if (this.roomCode === '*' && this._direct && addr.startsWith(this._direct.host + ':')) this.core.addProbe(this.udp, addr, 'lan', 8000);
    }
    if (!entry.compatible && this.inRoom && this.roomCode === code && this.status === 'joining') this._mismatch = { theirProtocol: entry.protocol };
    if (isNew) bus.emit('net:lan-rooms', { rooms: this.getLanRooms() });
  }

  getLanRooms() {
    try {
      const now = Date.now();
      const byCode = new Map();
      for (const [k, e] of this._lanRooms) {
        if (now - e.seenAt > LAN_ROOM_TTL_MS) { this._lanRooms.delete(k); continue; }
        if (this.inRoom && e.roomCode === this.roomCode) continue;
        const cur = byCode.get(e.roomCode);
        if (!cur || (e.leader && !cur.leader) || (e.leader === cur.leader && e.players > cur.players)) byCode.set(e.roomCode, e);
      }
      return [...byCode.values()]
        .sort((a, b) => (b.compatible - a.compatible) || ((a.phase === 'lobby' ? 0 : 1) - (b.phase === 'lobby' ? 0 : 1)) || b.players - a.players)
        .map(({ roomCode, hostName, players, maxPlayers, phase, address, version, protocol, compatible }) => ({ roomCode, hostName, players, maxPlayers, phase, address, version, protocol, compatible }));
    } catch { return []; }
  }

  // ------------------------------------------------------------------ messaging
  broadcast(channel, data, opts = {}) { try { return this.core.broadcast(channel, data, opts); } catch { return 0; } }
  send(peerId, channel, data, opts = {}) { try { return this.core.send(peerId, channel, data, opts); } catch { return false; } }
  on(channel, fn) { try { return this.core.on(channel, fn); } catch { return () => {}; } }
  time() { try { return this.core.time(); } catch { return performance.now(); } }
  /** This machine's monotonic clock in ms (never jumps; NOT synchronized). For local timing such as replication timelines. */
  localTime() { try { return this.core.localNow(); } catch { return performance.timeOrigin + performance.now(); } }
  setTimeMaster(peerId) { try { this.core.setTimeMaster(peerId); } catch {} }
  isConnected(id) { return this.core.isConnected(id); }
  /** Feature flags a peer advertised (null = none yet / older build). */
  peerCaps(id) { try { return this.core.peerCaps(id); } catch { return null; } }
  connectedPeerIds() { return this.core.connectedPeerIds(); }
  stats() {
    try { return this.core.stats(); } catch { return { peers: 0, upKbps: 0, downKbps: 0, avgRtt: 0 }; }
  }
  /** (diagnostics) per-channel payload kbps + wire kbps since the last call. */
  channelStats() { try { return this.core.channelStats(); } catch { return null; } }

  // ------------------------------------------------------------------ status/events
  _onCoreEvent(type, payload) {
    if (type === 'net:version-mismatch') {
      if (!payload.incoming) this._mismatch = payload;
      return;
    }
    if (type === 'net:room-adopted') {
      this.roomCode = payload.room;
      if (this.rtc) this.rtc.join(this._rtcRoomName(payload.room)).catch(() => {});
      return;
    }
    bus.emit(type, payload);
    if (type === 'net:peer-joined' || type === 'net:peer-left') this._refreshStatus();
  }

  _setStatus(status, message) {
    this.status = status;
    this.statusMessage = message;
    this._lastStatusAt = Date.now();
    if (message !== this._lastLogged) { this._lastLogged = message; console.log('[net] status ' + status + ': ' + message); }
    bus.emit('net:status', { status, message, internet: this.internetStatus, lan: this.lanStatus, roomCode: this.roomCode });
  }

  _refreshStatus() {
    if (!this.inRoom) return;
    const n = this.core.connectedPeerIds().length;
    const inet = this.internetStatus === 'online' ? 'internet ✓' : this.internetStatus === 'connecting' ? 'internet…' : this.internetStatus === 'idle' ? '' : 'internet ✗';
    const lan = IS_WEB && this.lanStatus === 'off' ? '' : this.lanStatus === 'ok' ? 'LAN ✓' : 'LAN ✗';
    const parts = [lan, inet].filter(Boolean).join(' · ');
    if (this.status === 'hosting' || (this.status === 'connected' && n === 0 && this._wasHost)) {
      this._setStatus('hosting', `Hosting room ${this.roomCode} · ${n + 1} player${n ? 's' : ''} · ${parts}`);
    } else if (this.status === 'connected') {
      this._setStatus('connected', `Room ${this.roomCode} · ${n + 1} players · ${parts}`);
    } else if (this.status === 'joining') {
      this._setStatus('joining', `Looking for room ${this.roomCode}… · ${parts}`);
    }
  }
}
