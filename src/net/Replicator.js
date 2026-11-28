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
// All replication timing (snapshot stamps, arrival times, playout) runs on each machine's MONOTONIC local clock
// (net.localTime()), never on the synchronized net.time(): that one jumps by the PCs' clock difference at the first
// sync / big corrections, which used to drop or freeze every remote car for seconds (FIX-NETVIS root cause #1).
//
// Diagnostics: --netStats (or --stats) logs every 2 s
//   [net] peers= cars= remoteCars= visible= stale= frozen= never= hidden= off= missing= dropped= kbps in/out= rep in/out= ...
//         humans: <name>=ok(...)|BAD:<why>(...)   (why: never | stale<ms> | frozen(lag,acc) | hidden | off<m> | MISSING)
import { bus } from '../core/events.js';
import { args } from '../core/env.js';
import { encodeSnapshots, decodeSnapshots, extrasOf, slowKey, KNOWN2 } from './snapcodec.js';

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
    this._gen = (Math.random() * 256) | 0; // snapcodec v2: handles below are only valid for this generation
    this._handles = new Map();     // carId -> u8 handle (v2 sender side)
    this._idMaps = new Map();      // peerId -> {gen, ids: handle -> carId} (v2 receiver side)
    this._offs = [];
    this._rx = 0; this._tx = 0; this._kbps = 0;
    this._logAt = 0;
    let a = {};
    try { a = args() || {}; } catch {}
    this._log = !!(a.netlog || a.host || a.join);
    this._follow = a.netFollow ? { at: parseFloat(a.netFollow) || 6, t0: 0, done: false } : null; // debug: chase cam on a remote car
    // --netStats / --stats: periodic '[net] ...' visibility + bandwidth + CPU line (automated multiplayer tests grep it)
    this._statsOn = !!(a.netStats || a.stats);
    this._st = { t0: 0, steps: 0, cpu: 0, rxMsgs: 0, rxBytes: 0, txBytes: 0, dropped: 0, exBytes: 0, vis: new Map() };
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
      car, ownerId: ownerId || this.localId, buf: [], lastFrom: null, lastRecvAt: 0, ownerSince: this._now(),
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
    e.ownerId = ownerId; e.ownerSince = this._now();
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

  /** Monotonic local ms clock for all replication timing (never the synchronized net.time(), which can jump). */
  _now() {
    try { return this.net.localTime ? this.net.localTime() : this.net.time(); } catch { return performance.now(); }
  }

  // ------------------------------------------------------------------ per fixed step
  fixedUpdate(dt) {
    const c0 = this._statsOn ? performance.now() : 0;
    try {
      const now = this._now();
      const online = this.net.inRoom && this.session && this.session.isOnline !== false; // attract/demo sessions never send
      // Step clock: advances one fixed step per call (catch-up steps of one render frame get consecutive times instead of
      // the same wall-clock instant), never ahead of the wall clock, never more than 5 steps behind it; lag beyond 2 steps
      // (left by slow-mo or by the loop dropping time after a long stall) is slewed away gently.
      // Used as the playout clock for remote cars (no heading/position judder at low fps or after a hitch) AND as the
      // stamp of the snapshots we send: after a hitch on OUR side the loop runs several steps at once, and stamping
      // those snapshots with the wall clock made them look simultaneous to every peer (positions 40 ms apart with ~0 ms
      // between them -> stutter on their screens).
      const dms = dt * 1000;
      let pt = this._playT;
      if (!(pt > now - 250 && pt <= now + 250)) pt = now;
      else {
        pt += dms;
        if (pt < now - 2 * dms) pt += (now - 2 * dms - pt) * 0.02;
        if (pt > now) pt = now; else if (pt < now - 5 * dms) pt = now - 5 * dms;
      }
      this._playT = pt;
      if (online) {
        // snapshot stamp clock: same idea with a wider window (catch-up after hitches up to 250 ms keeps exact step spacing)
        let st = this._stampT;
        if (!(st > now - 400 && st <= now)) st = now;
        else {
          st += dms;
          if (st < now - 2 * dms) st += (now - 2 * dms - st) * 0.02;
          if (st > now) st = now; else if (st < now - 250) st = now - 250;
        }
        this._stampT = st;
        this._acc += dt;
        if (this._acc >= 1 / this.hz) { this._acc %= 1 / this.hz; this._send(st); }
      }
      for (const e of this.cars.values()) {
        if (e.ownerId === this.localId || !e.buf.length) continue;
        // jitter-buffer changes are time-stretched instead of jumping the sample time: the buffer grows at half playback
        // speed (a stall must not run it dry), shrinks at 10% faster playback
        const want = this._delayFor(e.lastFrom);
        let delay = e.delay;
        if (!(delay > 0) || Math.abs(want - delay) > 400) delay = want;
        else delay += Math.max(-0.1 * dms, Math.min(0.5 * dms, want - delay));
        e.delay = delay;
        const t = this._sample(e, pt - delay);
        if (t) { if (this._log) this._headingCheck(e, t); e.car.applyNetTarget(t); }
        if (this._statsOn && e.buf.length) { const lag = e.buf[e.buf.length - 1].tl - (pt - delay); if (Math.abs(lag) > Math.abs(e.maxLag || 0)) e.maxLag = lag; }
      }
      if (this._follow) this._followRemote(now);
      if (this._log && online && now - this._logAt > 3000) { this._logAt = now; this._debugLog(now); }
      if (now - (this._aiCheckAt || 0) > 1000) { this._aiCheckAt = now; this._fallbackAI(); }
      if (this._statsOn && online) this._statsStep(now, c0);
    } catch (e) { console.error('[rep] fixedUpdate failed', e); }
  }

  _send(now) {
    const ids = this.net.connectedPeerIds ? this.net.connectedPeerIds() : null;
    const peers = ids ? ids.length : 1;
    if (!peers) return;
    // compact v2 snapshots only when EVERY connected peer decodes them (a peer on an older build would drop the cars)
    let v2 = !!(ids && this.net.peerCaps);
    if (v2) for (const id of ids) { const c = this.net.peerCaps(id); if (!c || !(c.sv >= 2)) { v2 = false; break; } }
    const list = this._list || (this._list = []);
    list.length = 0;
    for (const [id, e] of this.cars) {
      if (e.ownerId !== this.localId) continue;
      let s;
      try { s = e.car.getNetState(); } catch { continue; }
      if (!s) continue;
      let ex = extrasOf(s, v2 ? KNOWN2 : undefined);
      if (ex && (ex !== e.lastExtras || now - e.lastExtrasAt > 1000)) { e.lastExtras = ex; e.lastExtrasAt = now; this._st.exBytes += (ex.length + 2) * peers; } else ex = '';
      const item = { id, s, extras: ex, handle: 0, sendId: false, slow: false };
      if (v2) {
        let h = this._handles.get(id);
        if (h === undefined) { h = this._handles.size & 255; this._handles.set(id, h); }
        item.handle = h;
        // id string + slow block: on change and as 0.5 s keyframes (peers that join late / lost packets catch up)
        if (!(now - (e.idAt ?? -1e9) < 500)) { item.sendId = true; e.idAt = now; }
        const sk = slowKey(s);
        if (sk !== e.slowK || !(now - (e.slowAt ?? -1e9) < 500)) { item.slow = true; e.slowK = sk; e.slowAt = now; }
      }
      list.push(item);
    }
    if (!list.length) return;
    let bytes = 0;
    for (let i = 0; i < list.length; i += CARS_PER_MSG) {
      const msg = encodeSnapshots(now, list.length <= CARS_PER_MSG ? list : list.slice(i, i + CARS_PER_MSG), v2 ? { v: 2, gen: this._gen } : undefined);
      bytes += msg.length + 40; // + packet header estimate
      this.net.broadcast('rep', msg, { reliable: false });
    }
    this._tx += bytes * peers;
    this._st.txBytes += bytes * peers;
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
      const { t, v, gen, cars } = decodeSnapshots(data);
      let idm = null;
      if (v === 2) {
        idm = this._idMaps.get(from);
        if (!idm || idm.gen !== gen) { idm = { gen, ids: [] }; this._idMaps.set(from, idm); if (this._idMaps.size > 64) this._idMaps.delete(this._idMaps.keys().next().value); }
      }
      this._rx++;
      this._st.rxMsgs++; this._st.rxBytes += data.length + 40;
      // per-sender timeline: tl = t + minOff (minOff ~ one-way latency + clock offset), jitter from the spread
      let sd = this._senders.get(from);
      if (!sd) { sd = { minOff: arr - t, jit: 10, interval: 40, lastT: t }; this._senders.set(from, sd); if (this._senders.size > 64) this._senders.delete(this._senders.keys().next().value); }
      const off = arr - t;
      // the sender's clock went backwards by > 1 s (restarted process with the same id / older build stamping
      // net.time()): no reordering is that large -> rebase this sender's timeline on the arrival time
      if (t < sd.lastT - 1000) { sd.minOff = off; sd.lastT = t; }
      if (off < sd.minOff) sd.minOff = off; else sd.minOff += (off - sd.minOff) * 0.01;
      sd.jit += (Math.abs(off - sd.minOff) - sd.jit) * 0.1;
      if (t > sd.lastT) { const iv = t - sd.lastT; if (iv < 1000) sd.interval += (iv - sd.interval) * 0.1; sd.lastT = t; }
      const tl = t + sd.minOff;
      for (const c of cars) {
        let cid = c.id;
        if (idm) { if (cid) idm.ids[c.handle] = cid; else cid = idm.ids[c.handle]; } // v2: id only in keyframes
        const e = cid ? this.cars.get(cid) : null;
        if (!e || e.ownerId === this.localId) continue;
        // only the current owner drives a car; tolerate a lagging ownership view for 0.5 s
        if (from !== e.ownerId && e.lastFrom === e.ownerId && arr - e.lastRecvAt < 500) continue;
        if (c.extras) e.extras = c.extras;
        if (e.extras) Object.assign(c.s, e.extras);
        // v2 slow block (gear, damage, detached parts, exploded/ejected) is sent on change: keep the last one per car
        if (v === 2) { if (c.slow) e.slow = c.slow; if (e.slow) Object.assign(c.s, e.slow); } else e.slow = null;
        if (e.lastFrom !== from) e.buf.length = 0; // new simulator -> new timeline
        e.lastFrom = from; e.lastRecvAt = arr;
        if (!e.firstRecvAt) e.firstRecvAt = arr;
        if (this._push(e, { tl, s: c.s, t })) e.lastAcceptAt = arr; else this._st.dropped++;
      }
    } catch (e) { /* malformed snapshot: ignore */ }
  }

  _push(e, snap) {
    const b = e.buf;
    if (b.length && snap.tl <= b[b.length - 1].tl) {
      if (snap.tl < b[b.length - 1].tl - 1000) return false;
      // late/reordered: insert in order (dupes dropped)
      let i = b.length - 1;
      while (i >= 0 && b[i].tl > snap.tl) i--;
      if (i >= 0 && b[i].tl === snap.tl) {
        // same timeline slot: a backlog burst processed after a stall (all arrive "now"). Keep the NEWEST data, not the
        // oldest (the car used to show a ~1.5 s old position first, then cut).
        if (snap.t > b[i].t) { b[i] = snap; return true; }
        return false;
      }
      b.splice(i + 1, 0, snap);
    } else b.push(snap);
    if (b.length > MAX_BUF) b.splice(0, b.length - MAX_BUF);
    return true;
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
      extrapolate(T, a.s, Math.max(0, rt - a.tl));
      return T;
    }
    const c = b[1];
    if (rt >= c.tl) { // late: extrapolate from newest (bounded)
      extrapolate(T, c.s, rt - c.tl);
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

  /** --netStats: per-step visibility sampling of remote cars (+ CPU time of fixedUpdate), logged every 2 s. */
  _statsStep(now, c0) {
    const st = this._st;
    if (!st.t0) st.t0 = now;
    st.steps++;
    for (const [id, e] of this.cars) {
      if (e.ownerId === this.localId) continue;
      let v = st.vis.get(id);
      if (!v) { v = { n: 0, drawn: 0, off: 0, maxErr: 0 }; st.vis.set(id, v); }
      v.n++;
      if (isDrawn(e.car.object)) v.drawn++;
      const p = e.car.position;
      if (p && e.buf.length && now - e.firstRecvAt > 1000) { // (1 s to converge from the spawn grid after the first snapshot)
        const T = e.target.p, d = Math.hypot(p.x - T[0], p.y - T[1], p.z - T[2]);
        if (!(d < 6)) v.off++;
        if (d > v.maxErr || !(d === d)) v.maxErr = d === d ? d : 1e9;
      }
    }
    st.cpu += performance.now() - c0;
    if (now - st.t0 >= 2000) { try { this._statsLog(now); } catch (err) { console.error('[net] stats failed', err); } }
  }

  _statsLog(now) {
    const st = this._st, secs = Math.max(0.001, (now - st.t0) / 1000);
    const s = this.session?.state;
    const players = s?.players || {};
    const parts = s?.event?.participants || Object.keys(players);
    let remote = 0, ok = 0, stale = 0, never = 0, hidden = 0, off = 0, frozen = 0;
    const bad = [], humans = [];
    const verdict = (e, v) => {
      // stale: nothing arrives; frozen: packets arrive but are dropped / played back far in the past (timeline broken);
      // hidden: not drawn; off: proxy far from the replicated target (physics fights it)
      const age = e.lastRecvAt ? now - e.lastRecvAt : Infinity, acc = e.lastAcceptAt ? now - e.lastAcceptAt : Infinity;
      const fresh = now - (e.ownerSince || 0) < 2000; // just handed over: the new owner's first snapshots are on their way
      if (!e.lastRecvAt) return fresh ? '' : 'never';
      if (age > 1000) return fresh ? '' : 'stale' + Math.round(age);
      if (acc > 1000 || Math.abs(e.maxLag || 0) > 1500) return 'frozen(lag' + Math.round(e.maxLag || 0) + ',acc' + Math.round(Math.min(acc, 99999)) + ')';
      if (v.n && v.drawn < v.n * 0.4) return 'hidden';
      if (v.n && v.off > v.n * 0.2) return 'off' + v.maxErr.toFixed(1) + 'm';
      return '';
    };
    for (const [id, e] of this.cars) {
      if (e.ownerId === this.localId) continue;
      remote++;
      const v = st.vis.get(id) || { n: 0, drawn: 0, off: 0, maxErr: 0 };
      const why = verdict(e, v);
      e.why = why;
      if (!why) ok++;
      else if (why === 'never') never++;
      else if (why.startsWith('stale')) stale++;
      else if (why.startsWith('frozen')) frozen++;
      else if (why === 'hidden') hidden++;
      else off++;
      if (why) bad.push(`${id.slice(0, 12)}:${why}`);
    }
    // every human taking part in the event must have a car here, and remote ones must be replicated + drawn
    // (stunt events are played in parallel: by design every peer only has its own car)
    let missing = 0;
    const parallel = s?.event?.def?.kind === 'stunt';
    if (parallel) humans.push('parallel-event');
    else for (const pid of parts) {
      const p = players[pid];
      if (!p || p.isAI || p.spectator || pid === this.localId) continue;
      const e = this.cars.get(pid);
      let tag;
      if (!e) { missing++; tag = 'MISSING'; }
      else if (e.ownerId === this.localId) tag = 'local-ai';
      else {
        const age = e.lastRecvAt ? Math.round(now - e.lastRecvAt) : -1;
        const v = st.vis.get(pid) || { n: 0, drawn: 0, off: 0, maxErr: 0 };
        tag = `${e.why ? 'BAD:' + e.why : 'ok'}(age${age},lag${Math.round(e.maxLag || 0)},err${v.maxErr.toFixed(1)}m,drawn${v.n ? Math.round(100 * v.drawn / v.n) : 0}%${inView(e.car) ? ',inView' : ''})`;
      }
      humans.push(`${String(p.name || pid).replace(/\s+/g, '_').slice(0, 16)}=${tag}`);
    }
    let ns = {};
    try { ns = this.net.stats() || {}; } catch {}
    const cpu = this.net.cpuStats ? this.net.cpuStats() : null;
    const ch = this.net.channelStats ? this.net.channelStats() : null;
    const chs = ch ? ` wire up/down=${ch.upKbps}/${ch.downKbps}kbps pkt/s=${ch.pktUp} tx[${Object.entries(ch.tx).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => k + '=' + v).join(' ')}]` : '';
    for (const e of this.cars.values()) e.maxLag = 0;
    console.log(`[net] peers=${ns.peers ?? '?'} cars=${this.cars.size} remoteCars=${remote} visible=${ok} stale=${stale} frozen=${frozen} never=${never} hidden=${hidden} off=${off} missing=${missing} dropped=${st.dropped}` +
      ` kbps in/out=${ns.downKbps ?? '?'}/${ns.upKbps ?? '?'} rep in/out=${(st.rxBytes * 8 / 1000 / secs).toFixed(1)}/${(st.txBytes * 8 / 1000 / secs).toFixed(1)}` +
      ` snapHz=${this.hz} rx=${(st.rxMsgs / secs).toFixed(1)}/s delay=${this.stats().delayMs}ms${jitInfo(this._senders)} cpu rep=${(st.cpu / Math.max(1, st.steps)).toFixed(3)}ms/step` +
      (cpu ? ` net=${cpu.pct.toFixed(2)}%` : '') + chs + ` extras=${(st.exBytes * 8 / 1000 / secs).toFixed(1)}kbps` + clockInfo(this.net) + ` phase=${s?.phase || '-'} humans: ${humans.join(' ') || '-'}${bad.length ? ' bad: ' + bad.slice(0, 8).join(' ') : ''}`);
    st.t0 = now; st.steps = 0; st.cpu = 0; st.rxMsgs = 0; st.rxBytes = 0; st.txBytes = 0; st.dropped = 0; st.exBytes = 0; st.vis.clear();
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
    // heading check of remote proxies over the last window: yaw error max/mean (deg), steps > 3 deg / total, full rotation
    // max, rendered (interpolated visual) yaw max, and the current snapshot/target/rendered yaws
    const hd = [];
    for (const [id, e] of this.cars) {
      const h = e.hdg;
      if (!h || !h.n || e.ownerId === this.localId) continue;
      hd.push(`${id.slice(0, 10)}:${h.max.toFixed(1)}/${(h.sum / h.n).toFixed(2)} >3:${h.big}/${h.n} rot${h.rot.toFixed(1)} vis${h.vis.toFixed(1)} [${h.sy.toFixed(0)},${h.ty.toFixed(0)},${h.ry.toFixed(0)}]${h.air ? ' air' + h.air : ''}${h.big ? ' near' + h.near.toFixed(1) : ''}`);
      h.n = 0; h.sum = 0; h.max = 0; h.big = 0; h.rot = 0; h.vis = 0; h.air = 0; h.near = 99;
    }
    if (hd.length) console.log(`[rep] hdg ${hd.join(' ')}`);
  }

  /**
   * Debug (--netlog): time-aligned heading error of a remote proxy. The car's last post-physics pose represents the previous
   * sample time + one step = this step's sample time, so it is compared with the target sampled now.
   */
  _headingCheck(e, T) {
    const c = e.car, q = c._curQuat, vq = c.quaternion;
    if (!q || !T.q) return;
    const h = e.hdg || (e.hdg = { n: 0, sum: 0, max: 0, big: 0, rot: 0, vis: 0, air: 0, sy: 0, ty: 0, ry: 0, near: 99 });
    const tq = T.q, tl = Math.hypot(tq[0], tq[1], tq[2], tq[3]) || 1;
    const dot = Math.abs(q.x * tq[0] + q.y * tq[1] + q.z * tq[2] + q.w * tq[3]) / tl;
    const rot = 2 * Math.acos(Math.min(1, dot)) * RAD2DEG;
    const ty = yawOfQ(tq[0], tq[1], tq[2], tq[3]), ry = yawOfQ(q.x, q.y, q.z, q.w);
    const nb = e.buf[e.buf.length - 1].s.q;
    h.ty = ty * RAD2DEG; h.ry = ry * RAD2DEG; h.sy = yawOfQ(nb[0], nb[1], nb[2], nb[3]) * RAD2DEG;
    if (rot > h.rot) h.rot = rot;
    // heading is undefined with the nose pointing (nearly) straight up/down (tumbling): count those separately
    const fy = 2 * (tq[1] * tq[2] - tq[3] * tq[0]) / (tl * tl);
    if (Math.abs(fy) > 0.9) { h.air++; return; }
    const err = Math.abs(wrapPi(ry - ty)) * RAD2DEG;
    h.n++; h.sum += err; if (err > h.max) h.max = err;
    if (err > 3) {
      h.big++;
      // nearest other car (contacts between proxies are resolved by our physics too and push them off their targets)
      const p = c.position;
      if (p) for (const o of this.cars.values()) {
        if (o === e || !o.car.position) continue;
        const d = p.distanceTo ? p.distanceTo(o.car.position) : 99;
        if (d < h.near) h.near = d;
      }
    }
    if (vq) { const ve = Math.abs(wrapPi(yawOfQ(vq.x, vq.y, vq.z, vq.w) - ty)) * RAD2DEG; if (ve > h.vis) h.vis = ve; }
  }

  /** Debug (--netFollow=<s>): N s after the first remote snapshot, point the chase cam at the leader's (else any) remote car. */
  _followRemote(now) {
    const f = this._follow;
    if (f.done) return;
    let pick = null;
    const leader = this.session?.state?.leaderId;
    for (const [id, e] of this.cars) {
      if (e.ownerId === this.localId || !e.buf.length) continue;
      if (!pick || id === leader || e.car.playerId === leader) pick = e;
    }
    if (!pick) return;
    if (!f.t0) f.t0 = now;
    if (now - f.t0 < f.at * 1000) return;
    try {
      const rig = (typeof window !== 'undefined' && window.__game?.cameraRig) || pick.car.ctx?.cameraRig;
      if (rig) { rig.setTarget(pick.car); f.done = true; console.log('[rep] camera follows remote car ' + pick.car.id); }
    } catch (err) { f.done = true; console.error('[rep] netFollow', err); }
  }

  dispose() {
    for (const off of this._offs) { try { off(); } catch {} }
    this._offs = [];
    this.cars.clear(); this.handlers.clear(); this.ownerFns.clear(); this._senders.clear(); this._idMaps.clear(); this._handles.clear();
  }
}

function copyState(T, s) {
  for (let i = 0; i < 3; i++) { T.p[i] = s.p[i]; T.v[i] = s.v[i]; T.w[i] = s.w[i]; }
  for (let i = 0; i < 4; i++) T.q[i] = s.q[i];
  for (let i = 0; i < 5; i++) T.c[i] = s.c[i];
  T.h = s.h; T.n = s.n; T.rpm = s.rpm; T.wr = s.wr;
  copyExtras(T, s);
}

/**
 * Bounded extrapolation from snapshot s by ms: position by velocity (<= 250 ms), rotation by angular velocity (<= 120 ms:
 * covers a lost packet or two without a turning car's heading freezing, but limits overshoot when a crash reverses the spin
 * during a stall). Past 250 ms the target is held still: velocities are zeroed, otherwise the proxy's velocity feed-forward
 * would park it off the held target (v/kp ahead, w/kr rotated) until the owner comes back or the car is handed over.
 */
function extrapolate(T, s, ms) {
  copyState(T, s);
  if (!(ms > 0)) return;
  const dt = Math.min(250, ms) / 1000;
  for (let i = 0; i < 3; i++) T.p[i] += s.v[i] * dt;
  rotateByAngVel(T.q, s.w, Math.min(0.12, dt));
  if (ms > 250) for (let i = 0; i < 3; i++) { T.v[i] = 0; T.w[i] = 0; }
}

/** q (x,y,z,w array, in place) <- exp(w * dt / 2) * q : rotate by a WORLD-frame angular velocity w (rad/s) for dt s. */
function rotateByAngVel(q, w, dt) {
  if (!w || !(dt > 0)) return;
  const wx = w[0] * dt, wy = w[1] * dt, wz = w[2] * dt;
  const ang = Math.hypot(wx, wy, wz);
  if (!(ang > 1e-9) || !Number.isFinite(ang)) return;
  const s = Math.sin(ang / 2) / ang, dx = wx * s, dy = wy * s, dz = wz * s, dw = Math.cos(ang / 2);
  const [x, y, z, qw] = q;
  q[0] = dw * x + dx * qw + dy * z - dz * y;
  q[1] = dw * y - dx * z + dy * qw + dz * x;
  q[2] = dw * z + dx * y - dy * x + dz * qw;
  q[3] = dw * qw - dx * x - dy * y - dz * z;
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l;
}

function jitInfo(senders) {
  let s = '';
  for (const sd of senders.values()) s += `(iv${Math.round(sd.interval)},jit${Math.round(sd.jit)})`;
  return s;
}

function clockInfo(net) {
  const c = net && net.core && net.core.clock;
  return c ? ` clock=${c.isMaster ? 'master' : c.synced ? 'synced' : 'unsynced'}(${Math.round(c.offset)}ms)` : '';
}

/** Object is in a scene and it and all its ancestors are visible (what the renderer would draw, before frustum culling). */
function isDrawn(o) {
  if (!o) return false;
  let n = o, top = o;
  while (n) { if (!n.visible) return false; top = n; n = n.parent; }
  return !!top.isScene;
}

/** Car position inside the camera frustum (diagnostics only). */
function inView(car) {
  const cam = car && car.ctx && car.ctx.camera, p = car && car.position;
  if (!cam || !p || !cam.projectionMatrix || !cam.matrixWorldInverse) return false;
  const v = cam.matrixWorldInverse.elements, m = cam.projectionMatrix.elements;
  const x = v[0] * p.x + v[4] * p.y + v[8] * p.z + v[12], y = v[1] * p.x + v[5] * p.y + v[9] * p.z + v[13], z = v[2] * p.x + v[6] * p.y + v[10] * p.z + v[14];
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const cz = m[2] * x + m[6] * y + m[10] * z + m[14], cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  return cw > 0 && Math.abs(cx) <= cw * 1.05 && Math.abs(cy) <= cw * 1.05 && cz <= cw;
}

const RAD2DEG = 180 / Math.PI;
/** Heading (rad) of the car's local +Z (forward) axis in the world XZ plane; 0 = world +Z, + = toward world +X. */
function yawOfQ(x, y, z, w) { return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)); }
function wrapPi(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }

const KNOWN_T = new Set(['p', 'q', 'v', 'w', 'c', 'h', 'n', 'rpm', 'wr']);
function copyExtras(T, s) { for (const k in s) if (!KNOWN_T.has(k)) T[k] = s[k]; }
