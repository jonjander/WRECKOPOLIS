// LAN / direct-IP UDP transport (Electron renderer via nodeRequire('dgram')). Never throws to callers.
//
// - Game socket: UDP port 47810 (fallback 47811..47829, then ephemeral). All game traffic + beacons are sent from it,
//   so a beacon's source address IS the game address of that peer.
// - Discovery socket: port 47800 with reuseAddr (several local instances share it; fallback 47801..47809).
//   Receives broadcast/multicast beacons and 'discover' queries (used by direct "ip" joins).
// - Beacons go to 255.255.255.255, every interface's directed broadcast address, a multicast group (loopback on), and
//   127.0.0.1 — so instances on the same PC and on the LAN all find each other.
import { classifyIp } from './proto.js';

export const DISCOVERY_PORT = 47800;
export const DISCOVERY_PORT_COUNT = 10;
export const GAME_PORT = 47810;
export const GAME_PORT_COUNT = 20;
export const MCAST_GROUP = '239.255.47.80';
const BEACON_TAG = 'WRKB1';
const QUERY_TAG = 'WRKQ1';

export class UdpTransport {
  /**
   * @param {{dgram:any, os:any, log?:Function, onPacket:(bytes:Uint8Array, addr:string, via:string)=>void,
   *          onBeacon?:(beacon:object, addr:string)=>void, onQuery?:(addr:string)=>void}} o
   */
  constructor(o) {
    this.name = 'udp';
    this.shareable = true;
    this.dgram = o.dgram; this.os = o.os;
    this.log = o.log || (() => {});
    this.onPacket = o.onPacket; this.onBeacon = o.onBeacon || (() => {}); this.onQuery = o.onQuery || (() => {});
    this.game = null; this.disc = null;
    this.gamePort = 0; this.discPort = 0;
    this.ok = false;
    this.error = null;
    this._bcast = null; this._bcastAt = 0;
  }

  async start() {
    if (this.ok) return true;
    if (!this.dgram) { this.error = 'UDP not available'; return false; }
    try {
      this.game = await this._bindRange(GAME_PORT, GAME_PORT_COUNT, false, true);
      this.gamePort = this.game.address().port;
      this.game.on('message', (msg, rinfo) => this._onMessage(msg, rinfo, true));
      try { this.game.setBroadcast(true); } catch {}
      try { this.game.setMulticastLoopback(true); this.game.setMulticastTTL(2); } catch {}
    } catch (e) {
      this.error = 'Could not open a UDP port: ' + (e && e.message);
      this.log('[net] udp game socket failed', e);
      return false;
    }
    try {
      this.disc = await this._bindRange(DISCOVERY_PORT, DISCOVERY_PORT_COUNT, true, false);
      this.discPort = this.disc.address().port;
      this.disc.on('message', (msg, rinfo) => this._onMessage(msg, rinfo, false));
      try { this.disc.setBroadcast(true); } catch {}
      try { this.disc.addMembership(MCAST_GROUP); this.disc.setMulticastLoopback(true); } catch (e) { this.log('[net] multicast unavailable', e && e.message); }
    } catch (e) {
      this.log('[net] discovery socket failed (LAN browsing disabled, direct join still works)', e && e.message);
    }
    this.ok = true;
    return true;
  }

  _bindRange(base, count, reuse, ephemeralFallback) {
    const tryPort = (port) => new Promise((resolve, reject) => {
      let s;
      try { s = this.dgram.createSocket({ type: 'udp4', reuseAddr: reuse }); } catch (e) { reject(e); return; }
      const onErr = (e) => { try { s.close(); } catch {} reject(e); };
      s.once('error', onErr);
      try {
        s.bind(port, () => {
          s.removeListener('error', onErr);
          s.on('error', (e) => this.log('[net] udp socket error', e && e.message));
          resolve(s);
        });
      } catch (e) { onErr(e); }
    });
    return (async () => {
      for (let i = 0; i < count; i++) {
        try { return await tryPort(base + i); } catch {}
      }
      if (ephemeralFallback) return tryPort(0);
      throw new Error('no free port in ' + base + '..' + (base + count - 1));
    })();
  }

  _onMessage(msg, rinfo, fromGame) {
    try {
      const addr = rinfo.address + ':' + rinfo.port;
      if (msg.length && msg[0] === 0xb7) {
        if (fromGame) this.onPacket(new Uint8Array(msg.buffer, msg.byteOffset, msg.length), addr, classifyIp(rinfo.address));
        return;
      }
      if (msg.length > 5 && msg.length < 4096) {
        const tag = msg.toString('latin1', 0, 5);
        if (tag === BEACON_TAG) {
          const b = JSON.parse(msg.toString('utf8', 5));
          if (b && typeof b === 'object') this.onBeacon(b, addr, rinfo.address);
        } else if (tag === QUERY_TAG) {
          this.onQuery(addr);
        }
      }
    } catch (e) { /* malformed datagram: ignore */ }
  }

  send(addr, bytes) {
    if (!this.game) return;
    const i = addr.lastIndexOf(':');
    if (i < 0) return;
    const host = addr.slice(0, i), port = parseInt(addr.slice(i + 1), 10);
    if (!(port > 0)) return;
    try { this.game.send(bytes, port, host, (err) => { if (err) this._sendErr(err); }); } catch (e) { this._sendErr(e); }
  }

  _sendErr(e) {
    const now = Date.now();
    if (now - (this._lastErrLog || 0) > 5000) { this._lastErrLog = now; this.log('[net] udp send error', e && (e.code || e.message)); }
  }

  /** Directed broadcast addresses of all IPv4 interfaces (cached 10 s). */
  broadcastAddrs() {
    const now = Date.now();
    if (this._bcast && now - this._bcastAt < 10000) return this._bcast;
    const out = new Set(['255.255.255.255']);
    try {
      for (const list of Object.values(this.os.networkInterfaces() || {})) {
        for (const a of list || []) {
          if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !a.netmask) continue;
          const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
          if (ip.length !== 4 || m.length !== 4) continue;
          out.add(ip.map((x, k) => (x & m[k]) | (~m[k] & 255)).join('.'));
        }
      }
    } catch {}
    this._bcast = [...out]; this._bcastAt = now;
    return this._bcast;
  }

  localAddrs() {
    const out = [];
    try {
      for (const list of Object.values(this.os.networkInterfaces() || {})) for (const a of list || []) {
        if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
      }
    } catch {}
    return out;
  }

  sendBeacon(obj) {
    if (!this.game) return;
    let buf;
    try { buf = Buffer.from(BEACON_TAG + JSON.stringify(obj), 'utf8'); } catch { return; }
    const targets = this.broadcastAddrs();
    for (let p = DISCOVERY_PORT; p < DISCOVERY_PORT + DISCOVERY_PORT_COUNT; p++) {
      // 47800 is shared by all local instances; the others only matter if 47800 was taken by another program
      const tl = p === DISCOVERY_PORT ? targets : targets.slice(0, 1);
      for (const host of tl) this._raw(buf, p, host);
      this._raw(buf, p, '127.0.0.1');
    }
    this._raw(buf, DISCOVERY_PORT, MCAST_GROUP);
  }

  /** Unicast beacon (answer to a discover query). */
  sendBeaconTo(addr, obj) {
    const i = addr.lastIndexOf(':');
    try { this._raw(Buffer.from(BEACON_TAG + JSON.stringify(obj), 'utf8'), parseInt(addr.slice(i + 1), 10), addr.slice(0, i)); } catch {}
  }

  /** Ask a host at `ip` for its beacon (direct join by IP without knowing the game port). */
  query(ip) {
    const buf = Buffer.from(QUERY_TAG, 'latin1');
    for (let p = DISCOVERY_PORT; p < DISCOVERY_PORT + DISCOVERY_PORT_COUNT; p++) this._raw(buf, p, ip);
  }

  _raw(buf, port, host) {
    try { this.game.send(buf, port, host, (err) => { if (err) this._sendErr(err); }); } catch (e) { this._sendErr(e); }
  }

  close() {
    try { this.game?.close(); } catch {}
    try { this.disc?.close(); } catch {}
    this.game = null; this.disc = null; this.ok = false;
  }
}
