// REPLICATOR (owned by NET agent): owner-authoritative car replication between peers during an event.
//
// Contract:
//   const rep = new Replicator(net, session)
//   rep.addCar(car, ownerId)          ownerId === net.localId -> car simulated locally (car.setAuthority(true))
//   rep.removeCar(carId)
//   rep.setOwner(carId, ownerId)      (on leader migration / player disconnect AI takeover) — also applied automatically
//                                     from session.state.players[carId].ownerId on every 'session:changed'
//   rep.isLocal(carId)
//   rep.fixedUpdate(dt)               sends local car snapshots (~25Hz, adaptive) and feeds remote cars car.applyNetTarget(interpolatedState)
//   rep.sendEvent(type, data)         reliable gameplay events to all peers (e.g. 'hit', 'stunt:attempt', 'race:finish')
//   rep.onEvent(type, fn(data, fromId)) -> off
//   rep.onOwnerChange(fn(car, ownerId, isLocal)) -> off   (MODES: attach/detach an AIDriver when we start/stop simulating a car we don't drive)
//   rep.stats() -> {cars, local, remote, hz, delayMs, kbps}
//   rep.dispose()
// Bus: 'replicator:owner-changed' {carId, car, ownerId, isLocal}
//
// Remote cars: snapshot interpolation with an adaptive jitter buffer (~70-300 ms), cubic Hermite position
// interpolation using the sent velocities, quaternion nlerp, bounded extrapolation (250 ms) when snapshots are late.
// Timelines are built from arrival times (per sender), so interpolation works even before clocks are synchronized.
import { bus } from '../core/events.js';
import { args } from '../core/env.js';
import { encodeSnapshots, decodeSnapshots, extrasOf } from './snapcodec.js';

const MAX_BUF = 32;
const CARS_PER_MSG = 12;
const UPLOAD_BUDGET_KBPS = 2400;

export class Replicator {
  constructor(net, session) {
    this.net = net; this.session = session;
    this.cars = new Map();         // carId -> entry
    this.handlers = new Map();
    this.ownerFns = new Set();
    this.hz = 25;
    this._acc = 0;
    this._senders = new Map();     // peerId -> {minOff, jit, interval, lastT, lastArr}
    this._offs = [];
    this._rx = 0; this._tx = 0; this._kbps = 0;
    this._logAt = 0;
    let a = {};
    try { a = args() || {}; } catch {}
    this._log = !!(a.netlog || a.host || a.join);
    try {
      this._offs.push(net.on('rep', (data, from) => this._onSnap(data, from)));
      this._offs.push(net.on('rev', (m, from) => this._onEvent(m, from)));
      this._offs.push(bus.on('session:changed', ({ state } = {}) => this._syncOwners(state)));
    } catch (e) { console.error('[rep] init failed', e); }
  }

  get localId() { return this.net.localId; }

  addCar(car, ownerId) {
    if (!car) return;
    const e = {
      car, ownerId: ownerId || this.localId, buf: [], lastFrom: null, lastRecvAt: 0,
      target: { p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], c: [0, 0, 0, 0, 0], h: 1, n: 0, rpm: 0, wr: 0, dm: 0 },
      extras: null, lastExtras: '', lastExtrasAt: -1e9,
    };
    this.cars.set(car.id, e);
    try { car.setAuthority(e.ownerId === this.localId); } catch (err) { console.error('[rep] setAuthority', err); }
    // ownership may already differ in the session state (e.g. we load late)
    this._syncOwners(this.session?.state);
  }

  removeCar(carId) { this.cars.delete(carId); }

  setOwner(carId, ownerId) {
    const e = this.cars.get(carId);
    if (!e || !ownerId || e.ownerId === ownerId) return;
    const wasLocal = e.ownerId === this.localId;
    e.ownerId = ownerId;
    const isLocal = ownerId === this.localId;
    if (wasLocal !== isLocal) {
      e.buf.length = 0;
      if (!isLocal) {
        // seed the buffer with where the car is now so the hand-over doesn't snap
        try { const s = e.car.getNetState(); this._push(e, { tl: this._now(), s, t: 0 }); } catch {}
      }
      try { e.car.setAuthority(isLocal); } catch (err) { console.error('[rep] setAuthority', err); }
    }
    bus.emit('replicator:owner-changed', { carId, car: e.car, ownerId, isLocal });
    for (const fn of [...this.ownerFns]) { try { fn(e.car, ownerId, isLocal); } catch (err) { console.error('[rep] owner handler', err); } }
  }

  isLocal(carId) { return this.cars.get(carId)?.ownerId === this.localId; }

  /**
   * Fallback for modes that don't handle ownership themselves: when we simulate a car that nobody drives on this
   * machine (orphaned human car after a disconnect / late loader), give it an AI driver of the same class the mode
   * uses for its AI cars. Modes that implement createAI() (MODES' Mode base) are left alone.
   */
  _fallbackAI() {
    for (const e of this.cars.values()) {
      if (e.ownerId !== this.localId || e.car.id === this.localId || e.car.playerId === this.localId) continue;
      const mode = e.car.ctx?.game?.mode;
      if (!mode || !mode.ais || typeof mode.createAI === 'function' || mode.ais.has(e.car.id) || !mode.cars?.get || mode.cars.get(e.car.id) !== e.car) continue;
      let Cls = null;
      for (const ai of mode.ais.values()) { Cls = ai && ai.constructor; if (Cls) break; }
      if (!Cls) continue;
      try { mode.ais.set(e.car.id, new Cls(e.car, { track: mode.track, mode, skill: 0.75, aggression: 0.5 })); console.log('[rep] AI took over ' + e.car.id); } catch (err) { console.error('[rep] fallback AI failed', err); }
    }
  }

  onOwnerChange(fn) { this.ownerFns.add(fn); return () => this.ownerFns.delete(fn); }

  _syncOwners(state) {
    try {
      if (!state || !this.session || state !== this.session.state || !state.players) return;
      for (const [id, e] of this.cars) {
        const p = state.players[id];
        if (p && p.ownerId && p.ownerId !== e.ownerId) this.setOwner(id, p.ownerId);
      }
    } catch (e) { console.error('[rep] owner sync failed', e); }
  }

  _now() { try { return this.net.time(); } catch { return performance.now(); } }

  // ------------------------------------------------------------------ per fixed step
  fixedUpdate(dt) {
    try {
      const now = this._now();
      const online = this.net.inRoom && this.session && this.session.isOnline !== false; // attract/demo sessions never send
      if (online) {
        this._acc += dt;
        if (this._acc >= 1 / this.hz) { this._acc %= 1 / this.hz; this._send(now); }
      }
      for (const e of this.cars.values()) {
        if (e.ownerId === this.localId || !e.buf.length) continue;
        const delay = this._delayFor(e.lastFrom);
        const t = this._sample(e, now - delay);
        if (t) e.car.applyNetTarget(t);
      }
      if (this._log && online && now - this._logAt > 3000) { this._logAt = now; this._debugLog(now); }
      if (now - (this._aiCheckAt || 0) > 1000) { this._aiCheckAt = now; this._fallbackAI(); }
    } catch (e) { console.error('[rep] fixedUpdate failed', e); }
  }

  _send(now) {
    const peers = this.net.connectedPeerIds ? this.net.connectedPeerIds().length : 1;
    if (!peers) return;
    const list = [];
    for (const [id, e] of this.cars) {
      if (e.ownerId !== this.localId) continue;
      let s;
      try { s = e.car.getNetState(); } catch { continue; }
      if (!s) continue;
      let ex = extrasOf(s);
      if (ex && (ex !== e.lastExtras || now - e.lastExtrasAt > 1000)) { e.lastExtras = ex; e.lastExtrasAt = now; } else ex = '';
      list.push({ id, s, extras: ex });
    }
    if (!list.length) return;
    let bytes = 0;
    for (let i = 0; i < list.length; i += CARS_PER_MSG) {
      const msg = encodeSnapshots(now, list.slice(i, i + CARS_PER_MSG));
      bytes += msg.length + 40; // + packet header estimate
      this.net.broadcast('rep', msg, { reliable: false });
    }
    this._tx += bytes * peers;
    // adapt rate to stay within a home upload budget
    const kbps = bytes * peers * this.hz * 8 / 1000;
    this._kbps = kbps;
    if (kbps > UPLOAD_BUDGET_KBPS && this.hz > 12) this.hz = Math.max(12, Math.floor(this.hz * UPLOAD_BUDGET_KBPS / kbps));
    else if (kbps < UPLOAD_BUDGET_KBPS * 0.6 && this.hz < 25) this.hz++;
  }

  _onSnap(data, from) {
    try {
      if (!(data instanceof Uint8Array) || (this.session && this.session.isOnline === false)) return;
      const arr = this._now();
      const { t, cars } = decodeSnapshots(data);
      this._rx++;
      // per-sender timeline: tl = t + minOff (minOff ~ one-way latency + clock offset), jitter from the spread
      let sd = this._senders.get(from);
      if (!sd) { sd = { minOff: arr - t, jit: 10, interval: 40, lastT: t }; this._senders.set(from, sd); if (this._senders.size > 64) this._senders.delete(this._senders.keys().next().value); }
      const off = arr - t;
      if (off < sd.minOff) sd.minOff = off; else sd.minOff += (off - sd.minOff) * 0.01;
      sd.jit += (Math.abs(off - sd.minOff) - sd.jit) * 0.1;
      if (t > sd.lastT) { const iv = t - sd.lastT; if (iv < 1000) sd.interval += (iv - sd.interval) * 0.1; sd.lastT = t; }
      const tl = t + sd.minOff;
      for (const c of cars) {
        const e = this.cars.get(c.id);
        if (!e || e.ownerId === this.localId) continue;
        // only the current owner drives a car; tolerate a lagging ownership view for 0.5 s
        if (from !== e.ownerId && e.lastFrom === e.ownerId && arr - e.lastRecvAt < 500) continue;
        if (c.extras) e.extras = c.extras;
        if (e.extras) Object.assign(c.s, e.extras);
        if (e.lastFrom !== from) e.buf.length = 0; // new simulator -> new timeline
        e.lastFrom = from; e.lastRecvAt = arr;
        this._push(e, { tl, s: c.s, t });
      }
    } catch (e) { /* malformed snapshot: ignore */ }
  }

  _push(e, snap) {
    const b = e.buf;
    if (b.length && snap.tl <= b[b.length - 1].tl) {
      if (snap.tl < b[b.length - 1].tl - 1000) return;
      // late/reordered: insert in order (dupes dropped)
      let i = b.length - 1;
      while (i >= 0 && b[i].tl > snap.tl) i--;
      if (i >= 0 && b[i].tl === snap.tl) return;
      b.splice(i + 1, 0, snap);
    } else b.push(snap);
    if (b.length > MAX_BUF) b.splice(0, b.length - MAX_BUF);
  }

  _delayFor(peerId) {
    const sd = this._senders.get(peerId);
    if (!sd) return 100;
    return Math.max(70, Math.min(300, sd.interval * 1.5 + sd.jit * 2.5));
  }

  _sample(e, rt) {
    const b = e.buf, T = e.target;
    while (b.length > 2 && b[1].tl <= rt) b.shift();
    const a = b[0];
    if (rt <= a.tl || b.length === 1) { // too early (hold first) or only one snapshot (bounded extrapolation)
      const dt = Math.max(0, Math.min(250, rt - a.tl)) / 1000;
      copyState(T, a.s);
      if (dt > 0) for (let i = 0; i < 3; i++) T.p[i] += a.s.v[i] * dt;
      return T;
    }
    const c = b[1];
    if (rt >= c.tl) { // late: extrapolate from newest (bounded)
      const dt = Math.min(250, rt - c.tl) / 1000;
      copyState(T, c.s);
      for (let i = 0; i < 3; i++) T.p[i] += c.s.v[i] * dt;
      return T;
    }
    const span = Math.max(1, c.tl - a.tl);
    const k = (rt - a.tl) / span, ds = span / 1000;
    // teleport (respawn/reset) between snapshots: hard cut instead of sweeping through the world
    const jx = c.s.p[0] - a.s.p[0], jy = c.s.p[1] - a.s.p[1], jz = c.s.p[2] - a.s.p[2];
    const sp = Math.hypot(a.s.v[0], a.s.v[1], a.s.v[2]) + Math.hypot(c.s.v[0], c.s.v[1], c.s.v[2]);
    if (jx * jx + jy * jy + jz * jz > (8 + sp * ds) ** 2) { copyState(T, a.s); return T; }
    const k2 = k * k, k3 = k2 * k;
    const h00 = 2 * k3 - 3 * k2 + 1, h10 = k3 - 2 * k2 + k, h01 = -2 * k3 + 3 * k2, h11 = k3 - k2;
    const as = a.s, cs = c.s;
    for (let i = 0; i < 3; i++) {
      T.p[i] = h00 * as.p[i] + h10 * ds * as.v[i] + h01 * cs.p[i] + h11 * ds * cs.v[i];
      T.v[i] = as.v[i] + (cs.v[i] - as.v[i]) * k;
      T.w[i] = as.w[i] + (cs.w[i] - as.w[i]) * k;
    }
    // quaternion nlerp (shortest path)
    let dot = as.q[0] * cs.q[0] + as.q[1] * cs.q[1] + as.q[2] * cs.q[2] + as.q[3] * cs.q[3];
    const sgn = dot < 0 ? -1 : 1;
    let l = 0;
    for (let i = 0; i < 4; i++) { T.q[i] = as.q[i] + (cs.q[i] * sgn - as.q[i]) * k; l += T.q[i] * T.q[i]; }
    l = Math.sqrt(l) || 1;
    for (let i = 0; i < 4; i++) T.q[i] /= l;
    const src = k < 0.5 ? as : cs;
    for (let i = 0; i < 5; i++) T.c[i] = src.c[i];
    T.c[2] = as.c[2] + (cs.c[2] - as.c[2]) * k;
    T.h = cs.h; T.n = as.n + (cs.n - as.n) * k; T.rpm = as.rpm + (cs.rpm - as.rpm) * k; T.wr = cs.wr;
    copyExtras(T, cs);
    return T;
  }

  // ------------------------------------------------------------------ gameplay events
  sendEvent(type, data) {
    try { this.net.broadcast('rev', { k: String(type), d: data === undefined ? null : data }, { reliable: true }); } catch (e) { console.error('[rep] sendEvent', e); }
  }

  onEvent(type, fn) {
    let s = this.handlers.get(type); if (!s) { s = new Set(); this.handlers.set(type, s); }
    s.add(fn); return () => s.delete(fn);
  }

  _onEvent(m, from) {
    if (!m || typeof m !== 'object' || typeof m.k !== 'string') return;
    const s = this.handlers.get(m.k);
    if (!s) return;
    for (const fn of [...s]) { try { fn(m.d, from); } catch (e) { console.error(`[rep] event handler "${m.k}" threw`, e); } }
  }

  stats() {
    let local = 0, remote = 0;
    for (const e of this.cars.values()) (e.ownerId === this.localId ? local++ : remote++);
    let d = 0, n = 0; for (const id of this._senders.keys()) { d += this._delayFor(id); n++; }
    return { cars: this.cars.size, local, remote, hz: this.hz, delayMs: n ? Math.round(d / n) : 0, kbps: Math.round(this._kbps) };
  }

  _debugLog(now) {
    const parts = [];
    for (const [id, e] of this.cars) {
      const p = e.car.position;
      if (!p) continue;
      const tag = e.ownerId === this.localId ? 'L' : 'R';
      const age = e.ownerId === this.localId ? '' : `/${e.lastRecvAt ? Math.round(this._now() - e.lastRecvAt) : -1}ms`;
      parts.push(`${id.slice(0, 10)}:${tag}(${p.x.toFixed(0)},${p.z.toFixed(0)})${age}`);
    }
    const st = this.stats();
    console.log(`[rep] t=${Math.round(now % 1e6)} hz=${st.hz} delay=${st.delayMs} rx=${this._rx} owner=${this.session?.state?.leaderId?.slice(0, 10)} ${parts.join(' ')}`);
    this._rx = 0;
  }

  dispose() {
    for (const off of this._offs) { try { off(); } catch {} }
    this._offs = [];
    this.cars.clear(); this.handlers.clear(); this.ownerFns.clear(); this._senders.clear();
  }
}

function copyState(T, s) {
  for (let i = 0; i < 3; i++) { T.p[i] = s.p[i]; T.v[i] = s.v[i]; T.w[i] = s.w[i]; }
  for (let i = 0; i < 4; i++) T.q[i] = s.q[i];
  for (let i = 0; i < 5; i++) T.c[i] = s.c[i];
  T.h = s.h; T.n = s.n; T.rpm = s.rpm; T.wr = s.wr;
  copyExtras(T, s);
}

const KNOWN_T = new Set(['p', 'q', 'v', 'w', 'c', 'h', 'n', 'rpm', 'wr']);
function copyExtras(T, s) { for (const k in s) if (!KNOWN_T.has(k)) T[k] = s[k]; }
