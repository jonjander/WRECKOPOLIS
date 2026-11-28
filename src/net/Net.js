// STUB (owned by NET agent): peer-to-peer mesh transport. This stub is offline-only (no peers).
//
// Contract (all methods safe to call in any state; never throw to callers):
//   net.localId                       persistent player id (settings.playerId)
//   net.peers                         Map<peerId, {id, name, rtt, connected, via:'lan'|'rtc'|'direct'|'relay'}>
//   await net.start({name})            start LAN discovery listener etc. (idempotent)
//   await net.hostRoom()               -> roomCode (string) ; advertises on LAN + internet signaling
//   await net.joinRoom(codeOrAddress)  -> {ok, error?}  (room code, or "ip[:port]" for direct)
//   net.leaveRoom()
//   net.inRoom, net.roomCode
//   net.getLanRooms()                  -> [{roomCode, hostName, players, maxPlayers, phase, address, version}]
//   net.broadcast(channel, data, {reliable})   send to all peers
//   net.send(peerId, channel, data, {reliable})
//   net.on(channel, (data, fromPeerId) => {}) -> off()
//   net.time()                         synchronized clock in ms (same value on all peers, +-~10ms)
//   net.stats()                        {peers, upKbps, downKbps, avgRtt}
// Bus events: 'net:peer-joined' {peerId}, 'net:peer-left' {peerId, reason}, 'net:status' {status, message}
import { settings } from '../core/settings.js';

export class Net {
  constructor() {
    this.localId = settings.playerId || 'local';
    this.peers = new Map();
    this.inRoom = false;
    this.roomCode = null;
    this.handlers = new Map();
    this._t0 = performance.now();
  }
  async start({ name } = {}) { this.name = name; }
  async hostRoom() { this.inRoom = true; this.roomCode = 'OFFLINE'; return this.roomCode; }
  async joinRoom(code) { return { ok: false, error: 'Multiplayer not available in this build' }; }
  leaveRoom() { this.inRoom = false; this.roomCode = null; this.peers.clear(); }
  getLanRooms() { return []; }
  broadcast(channel, data, opts) {}
  send(peerId, channel, data, opts) {}
  on(channel, fn) {
    let s = this.handlers.get(channel); if (!s) { s = new Set(); this.handlers.set(channel, s); }
    s.add(fn); return () => s.delete(fn);
  }
  time() { return performance.now() - this._t0 + 1e6; }
  stats() { return { peers: 0, upKbps: 0, downKbps: 0, avgRtt: 0 }; }
}
