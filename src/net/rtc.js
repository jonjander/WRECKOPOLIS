// Internet transport: WebRTC data channels with zero-config signaling through trystero (nostr relays, public STUN).
// trystero is loaded lazily (dynamic import) so a missing/broken module or no internet never affects offline/LAN play.
// trystero 0.27 ships only the nostr strategy; it already races several relays in parallel (redundancy).
export class RtcTransport {
  /**
   * @param {{log?:Function, onPacket:(bytes:Uint8Array, addr:string)=>void, onPeer?:(addr:string)=>void,
   *          onPeerLeave?:(addr:string)=>void, onStatus?:(state:'connecting'|'online'|'offline'|'error', text:string)=>void}} o
   */
  constructor(o) {
    this.name = 'rtc';
    this.shareable = false;
    this.log = o.log || (() => {});
    this.onPacket = o.onPacket; this.onPeer = o.onPeer || (() => {}); this.onPeerLeave = o.onPeerLeave || (() => {});
    this.onStatus = o.onStatus || (() => {});
    this.room = null; this.action = null; this.roomName = null;
    this.mod = null;
    this._statusTimer = null;
    this._token = 0;
    this.state = 'idle';
  }

  async _load() {
    if (this.mod) return this.mod;
    if (typeof RTCPeerConnection === 'undefined' || typeof WebSocket === 'undefined') throw new Error('WebRTC not available');
    this.mod = await import('trystero');
    return this.mod;
  }

  async join(roomName) {
    this.leave();
    const token = ++this._token;
    this.roomName = roomName;
    this._setState('connecting', 'Contacting internet matchmaking…');
    let mod;
    try { mod = await this._load(); } catch (e) {
      this.log('[net] trystero unavailable', e && e.message);
      this._setState('error', 'Internet play unavailable (' + (e && e.message || e) + ') — LAN / direct IP still work');
      return false;
    }
    if (token !== this._token) return false;
    try {
      const room = mod.joinRoom({
        appId: 'wreckopolis-p2p',
        rtcConfig: { iceServers: [
          { urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:global.stun.twilio.com:3478' },
        ] },
        relayConfig: { warnOnRelayFailure: false },
      }, roomName);
      this.room = room;
      const action = room.makeAction('pkt');
      this.action = action;
      action.onMessage((data, ctx) => {
        try {
          const peerId = ctx && ctx.peerId; if (!peerId) return;
          let bytes = null;
          if (data instanceof Uint8Array) bytes = data;
          else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
          else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          if (bytes) this.onPacket(bytes, peerId);
        } catch (e) { this.log('[net] rtc message error', e); }
      });
      room.onPeerJoin((ctx) => { try { if (ctx?.peerId) this.onPeer(ctx.peerId); } catch {} });
      room.onPeerLeave((ctx) => { try { if (ctx?.peerId) this.onPeerLeave(ctx.peerId); } catch {} });
      room.onError?.((err) => { this.log('[net] rtc room error', err && (err.code + ': ' + err.message)); });
      this._pollStatus(token);
      return true;
    } catch (e) {
      this.log('[net] trystero join failed', e);
      this._setState('error', 'Internet matchmaking failed — LAN / direct IP still work');
      return false;
    }
  }

  _pollStatus(token) {
    const started = Date.now();
    const check = () => {
      if (token !== this._token) return;
      let open = 0, total = 0;
      try {
        const socks = this.mod.getRelaySockets ? this.mod.getRelaySockets() : {};
        for (const s of Object.values(socks || {})) { total++; if (s && s.readyState === 1) open++; }
      } catch {}
      if (open > 0) this._setState('online', `Internet matchmaking online (${open} relay${open > 1 ? 's' : ''})`);
      else if (Date.now() - started > 12000) this._setState('offline', 'No internet matchmaking reachable — LAN / direct IP only');
      this._statusTimer = setTimeout(check, open > 0 ? 5000 : 2000);
    };
    this._statusTimer = setTimeout(check, 1500);
  }

  _setState(state, text) {
    if (this.state === state) return;
    this.state = state;
    try { this.onStatus(state, text); } catch {}
  }

  send(addr, bytes) {
    if (!this.action) return;
    try {
      const p = this.action.send(bytes, { target: addr });
      if (p && p.catch) p.catch(() => {});
    } catch { /* peer gone */ }
  }

  leave() {
    this._token++;
    if (this._statusTimer) { clearTimeout(this._statusTimer); this._statusTimer = null; }
    const room = this.room;
    this.room = null; this.action = null;
    if (room) { try { const p = room.leave(); if (p && p.catch) p.catch(() => {}); } catch {} }
    this.state = 'idle';
  }
}
