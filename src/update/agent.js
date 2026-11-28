// UPDATE: peer-to-peer update protocol over the existing mesh (pure JS — no DOM/Electron imports, everything injected,
// so node tests can run it on the NET simulator). See docs/handoff/FIX-AUTOUPDATE.md.
//
// Every peer advertises {running build, best build it can serve, electron version}. A peer that sees a newer,
// servable build with the same Electron version pulls it: signed manifest first (verified by the main process — a
// forged/unsigned manifest gets the peer ignored), then only the files it doesn't already have locally, in compressed
// chunks with a request window + token-bucket pacing on BOTH sides. During a running event everything is throttled
// hard (small chunks, one in flight, ~48 KB/s) so gameplay traffic is never starved; menus/lobby/results go fast.
// Peers re-serve builds they downloaded (the signature travels with the manifest).
//
// Channels (mesh, reliable):  'upd'  JSON control      'updc'  binary chunk: u8 1 | u32 reqId | u32 rawLen | deflate-raw
//   {t:'hi', b, h, e, s, v, q}   b running build, h best servable build (0 = none), e electron, s can serve, q = reply please
//   {t:'mreq', b} -> {t:'man', b, m, g} | {t:'mno', b}             signed manifest (m = exact signed JSON string, g = sig)
//   {t:'creq', id, b, f, o, n} -> binary 'updc' | {t:'cno', id, why}   chunk: file index f (manifest order), offset, length
//   {t:'ccan'}                                                         client gave up: drop its queued requests
//
// backend (async, main process via IPC in the game):
//   info() -> {enabled, build, have, electron, version, canServe, bad:[]}   (sync)
//   manifest(b) -> {manifest, sig}|null      read(b, f, o, n) -> Uint8Array (deflate-raw)|null
//   begin(signed) -> {ok, reason, signatureBad, busy, already, build, need:[{i,size}], needBytes}
//   chunk(b, f, o, n, data) -> {ok, reason}  fileDone(b, f) -> {ok, reason}  finish(b) -> {ok, reason}
export const CH = 'upd';
export const CH_DATA = 'updc';

export const PROFILES = {
  menu: { chunk: 48 * 1024, window: 4, clientRate: 6 * 1024 * 1024, serveRate: 3 * 1024 * 1024, timeout: 15000 },
  event: { chunk: 16 * 1024, window: 1, clientRate: 48 * 1024, serveRate: 48 * 1024, timeout: 30000 },
};
/** Serving cost multiplier per route: internet/relay uplinks are slower and shared with gameplay. */
const ROUTE_COST = { lan: 1, direct: 6, rtc: 6, relay: 12 };
const ROUTE_RANK = { lan: 0, direct: 1, rtc: 2, relay: 3 };
const HI_EVERY_MS = 15000;
const MANIFEST_TIMEOUT_MS = 15000;
const PEER_COOLDOWN_MS = 90000;
const MAX_QUEUE_PER_PEER = 16;
const MAX_QUEUE = 160;
const MAX_CHUNK = 256 * 1024;

const isInt = (v) => Number.isSafeInteger(v) && v >= 0;
/** Build numbers are 12 digits (yyyyMMddHHmm): NEVER `| 0` them (32-bit truncation). */
const bn = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

export class UpdateAgent {
  /**
   * @param {{net:any, backend:any, now?:()=>number, phase?:()=>'menu'|'event', log?:Function, onStatus?:Function,
   *          nameOf?:(id:string)=>string, routeOf?:(id:string)=>string, profiles?:object}} o
   */
  constructor(o) {
    this.net = o.net;
    this.backend = o.backend;
    this.now = o.now || (() => Date.now());
    this.phase = o.phase || (() => 'menu');
    this.log = o.log || (() => {});
    this.onStatus = o.onStatus || (() => {});
    this.nameOf = o.nameOf || ((id) => id);
    this.routeOf = o.routeOf || (() => 'lan');
    this.profiles = o.profiles || PROFILES;
    this.info = { enabled: false, build: 0, have: 0, electron: '', canServe: false, bad: [] };
    this.refreshInfo();
    this.peers = new Map();        // id -> {b, h, e, s, v, at}
    this.dl = null;                // current download
    this.cooldown = new Map();     // `${peer}|${build}` -> until
    this.ignored = new Set();      // peers that sent a forged manifest or bad data: ignored for this session
    this.noticed = new Set();      // builds we already told the player about (electron mismatch)
    this.installed = 0;            // build installed during this run (waiting for a restart)
    this.installedFrom = null;
    this.serveQ = [];
    this.serving = 0;
    this.serveBucket = { tokens: 0, at: this.now() };
    this.clientBucket = { tokens: 0, at: this.now() };
    this.reqSeq = 0;
    this.lastHiAt = 0;
    this.stats = { servedBytes: 0, servedChunks: 0, recvBytes: 0 };
    this._offs = [];
    this.started = false;
  }

  refreshInfo() {
    try { const i = this.backend.info(); if (i && typeof i === 'object') this.info = { ...this.info, ...i, bad: Array.isArray(i.bad) ? i.bad : [] }; } catch (e) { this.log('info failed', e); }
    return this.info;
  }

  get enabled() { return !!this.info.enabled; }
  /** Best build we have (running, installed and waiting for restart). */
  get mine() { return Math.max(bn(this.info.build), bn(this.info.have), bn(this.installed)); }
  /** Best build we can hand out. */
  get servable() { return Math.max(this.info.canServe ? bn(this.info.build) : 0, bn(this.info.have), bn(this.installed)); }

  start() {
    if (this.started || !this.enabled) return;
    this.started = true;
    this._offs.push(this.net.on(CH, (d, from) => { try { this._onCtrl(d, from); } catch (e) { this.log('ctrl handler', e); } }));
    this._offs.push(this.net.on(CH_DATA, (d, from) => { try { this._onData(d, from); } catch (e) { this.log('data handler', e); } }));
    try { for (const id of this.net.connectedPeerIds?.() || []) this._sendHi(id, true); } catch {}
  }

  dispose() { for (const off of this._offs) { try { off(); } catch {} } this._offs = []; this.started = false; }

  onPeerJoined(id) { if (this.started) this._sendHi(id, true); }

  onPeerLeft(id) {
    this.peers.delete(id);
    this.serveQ = this.serveQ.filter((q) => q.peer !== id);
    if (this.dl && this.dl.peer === id) this._fail(`${this.dl.name} left`, { cooldown: 5000 });
  }

  _hi(q) {
    const h = Math.max(this.servable, bn(this.info.advertise)); // advertise: dev-only rejection test (--updEvil=forged)
    return { t: 'hi', b: bn(this.info.build), h, e: this.info.electron, s: h > 0, v: this.info.version || '', q: q ? 1 : 0 };
  }
  _send(id, msg) { try { return this.net.send(id, CH, msg, { reliable: true }); } catch { return false; } }
  _sendHi(id, q) { this._send(id, this._hi(q)); }

  /** Status for UI: lobby tags etc. */
  peerBuild(id) { return this.peers.get(id) || null; }

  // ------------------------------------------------------------------------------------------- control messages
  _onCtrl(d, from) {
    if (!d || typeof d !== 'object' || typeof d.t !== 'string') return;
    switch (d.t) {
      case 'hi': {
        const p = { b: isInt(d.b) ? d.b : 0, h: isInt(d.h) ? d.h : 0, e: String(d.e || '').slice(0, 20), s: !!d.s, v: String(d.v || '').slice(0, 20), at: this.now() };
        const prev = this.peers.get(from);
        this.peers.set(from, p);
        if (!prev || prev.h !== p.h) this.log(`peer ${this.nameOf(from)} runs build ${p.b}${p.h > p.b ? `, has ${p.h} ready` : ''}${p.s ? ', can serve' : ''} (electron ${p.e})`);
        if (d.q) this._sendHi(from, false);
        return;
      }
      case 'mreq': this._serveManifest(d, from); return;
      case 'man': if (this.dl && this.dl.state === 'manifest' && this.dl.peer === from) this._gotManifest(d); return;
      case 'mno': if (this.dl && this.dl.state === 'manifest' && this.dl.peer === from) this._fail(`${this.dl.name} can't serve build ${this.dl.build}`); return;
      case 'creq': this._queueChunk(d, from); return;
      case 'cno':
        if (this.dl && this.dl.peer === from && this.dl.out.has(d.id)) {
          if (d.why === 'busy') {
            const r = this.dl.out.get(d.id);
            this.dl.out.delete(d.id); this.dl.files[r.k].pending--; this.dl.retry.push(r);
            this.dl.backoffUntil = this.now() + 1500;
          }
          else this._fail(`${this.dl.name} refused a chunk (${String(d.why || '?').slice(0, 60)})`);
        }
        return;
      case 'ccan': this.serveQ = this.serveQ.filter((q) => q.peer !== from); return;
      default: return;
    }
  }

  // ------------------------------------------------------------------------------------------- serving side
  async _serveManifest(d, from) {
    const b = d.b;
    let sm = null;
    if (isInt(b) && b > 0 && this.enabled) { try { sm = await this.backend.manifest(b); } catch (e) { this.log('manifest read failed', e); } }
    if (sm && typeof sm.manifest === 'string' && typeof sm.sig === 'string') {
      this.log(`serving manifest of build ${b} to ${this.nameOf(from)}`);
      this._send(from, { t: 'man', b, m: sm.manifest, g: sm.sig });
    } else this._send(from, { t: 'mno', b });
  }

  _queueChunk(d, from) {
    if (!isInt(d.id) || !isInt(d.b) || !isInt(d.f) || !isInt(d.o) || !isInt(d.n) || d.n === 0 || d.n > MAX_CHUNK) return;
    if (!this.enabled) { this._send(from, { t: 'cno', id: d.id, why: 'disabled' }); return; }
    let mine = 0;
    for (const q of this.serveQ) if (q.peer === from) mine++;
    if (mine >= MAX_QUEUE_PER_PEER || this.serveQ.length >= MAX_QUEUE) { this._send(from, { t: 'cno', id: d.id, why: 'busy' }); return; }
    this.serveQ.push({ peer: from, id: d.id, b: d.b, f: d.f, o: d.o, n: d.n, at: this.now() });
    this._pump('serve');
  }

  _serveTick(now, prof) {
    const bk = this.serveBucket;
    const dt = Math.max(0, Math.min(1000, now - bk.at)) / 1000;
    bk.at = now;
    const rate = prof.serveRate;
    bk.tokens = Math.min(rate * 0.25 + prof.chunk, bk.tokens + rate * dt);
    while (this.serveQ.length && this.serving < 2 && bk.tokens > 0) {
      const q = this.serveQ.shift();
      if (this.net.isConnected && !this.net.isConnected(q.peer)) continue;
      this.serving++;
      const cost = ROUTE_COST[this.routeOf(q.peer)] || 6;
      bk.tokens -= q.n * 0.4 * cost; // provisional (typical compression); corrected when the real size is known
      Promise.resolve().then(() => this.backend.read(q.b, q.f, q.o, q.n)).then((buf) => {
        this.serving--;
        if (!buf || !buf.length) { this._send(q.peer, { t: 'cno', id: q.id, why: 'unavailable' }); return; }
        bk.tokens -= Math.max(0, buf.length - q.n * 0.4) * cost;
        const msg = new Uint8Array(9 + buf.length);
        const dv = new DataView(msg.buffer);
        dv.setUint8(0, 1); dv.setUint32(1, q.id, true); dv.setUint32(5, q.n, true);
        msg.set(buf, 9);
        try { this.net.send(q.peer, CH_DATA, msg, { reliable: true }); } catch {}
        this.stats.servedBytes += msg.length; this.stats.servedChunks++;
        this._pump('serve'); // keep the pipe full between ticks (still bounded by the token bucket)
      }).catch((e) => { this.serving--; this.log('chunk read failed', e && e.message || e); this._send(q.peer, { t: 'cno', id: q.id, why: 'error' }); });
    }
  }

  // ------------------------------------------------------------------------------------------- client side
  _pickSource(now) {
    const mine = this.mine;
    let best = null, bestKey = null;
    for (const [id, p] of this.peers) {
      if (!(p.h > mine) || !p.s) continue;
      if (this.net.isConnected && !this.net.isConnected(id)) continue;
      if (this.ignored.has(id) || this.info.bad.includes(p.h)) continue;
      if ((this.cooldown.get(id + '|' + p.h) || 0) > now) continue;
      if (p.e !== this.info.electron) {
        if (!this.noticed.has(p.h)) { this.noticed.add(p.h); this.log(`${this.nameOf(id)} has build ${p.h} but it needs Electron ${p.e} (we run ${this.info.electron}): full download needed`); this.onStatus({ state: 'needs-full', build: p.h, peer: id, name: this.nameOf(id) }); }
        continue;
      }
      const key = [-p.h, ROUTE_RANK[this.routeOf(id)] ?? 2];
      if (!best || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) { best = id; bestKey = key; }
    }
    return best;
  }

  _clientTick(now, prof) {
    if (this.installed) return;
    const dl = this.dl;
    if (!dl) {
      const src = this._pickSource(now);
      if (!src) return;
      const p = this.peers.get(src);
      this.dl = { peer: src, name: this.nameOf(src), build: p.h, state: 'manifest', at: now, out: new Map(), retry: [], files: [], doneBytes: 0, needBytes: 0, backoffUntil: 0 };
      this.log(`newer build ${p.h} at ${this.dl.name} (we have ${this.mine}): requesting manifest`);
      this._send(src, { t: 'mreq', b: p.h });
      this._status();
      return;
    }
    if (dl.state === 'manifest' && now - dl.at > MANIFEST_TIMEOUT_MS) { this._fail(`${dl.name} did not send the manifest`); return; }
    if (dl.state === 'busy' && now >= dl.retryAt) { dl.state = 'verifying'; this._begin(dl, dl.signed); return; }
    if (dl.state !== 'downloading') return;
    for (const r of dl.out.values()) if (now - r.at > prof.timeout) { this._fail(`${dl.name} stopped sending (chunk timeout)`); return; }
    if (now < dl.backoffUntil) return;
    const bk = this.clientBucket;
    const dt = Math.max(0, Math.min(1000, now - bk.at)) / 1000;
    bk.at = now;
    bk.tokens = Math.min(prof.clientRate * 0.25 + prof.chunk, bk.tokens + prof.clientRate * dt);
    while (dl.out.size < prof.window && bk.tokens > 0) {
      const r = this._nextRange(dl, prof.chunk);
      if (!r) break;
      r.id = ++this.reqSeq; r.at = now;
      dl.out.set(r.id, r);
      const file = dl.files[r.k];
      file.pending++;
      bk.tokens -= r.n;
      this._send(dl.peer, { t: 'creq', id: r.id, b: dl.build, f: r.f, o: r.o, n: r.n });
    }
  }

  _nextRange(dl, chunk) {
    if (dl.retry.length) return dl.retry.shift();
    for (let k = 0; k < dl.files.length; k++) {
      const f = dl.files[k];
      if (f.next >= f.size) continue;
      const o = f.next, n = Math.min(chunk, f.size - o);
      f.next += n;
      return { k, f: f.i, o, n };
    }
    return null;
  }

  _gotManifest(d) {
    const dl = this.dl;
    if (typeof d.m !== 'string' || typeof d.g !== 'string') { this._fail(`${dl.name} sent a malformed manifest`, { ignore: true }); return; }
    dl.state = 'verifying';
    dl.signed = { format: 1, manifest: d.m, sig: d.g };
    this._begin(dl, dl.signed);
  }

  async _begin(dl, signed) {
    let r;
    try { r = await this.backend.begin(signed); } catch (e) { r = { ok: false, reason: 'install error: ' + (e && e.message || e) }; }
    if (this.dl !== dl) return;
    if (!r || !r.ok) {
      if (r && r.busy) { dl.state = 'busy'; dl.retryAt = this.now() + 5000; this.log(r.reason); return; }
      if (r && r.signatureBad) { this._fail(`IGNORING ${dl.name}: its update is not validly signed (${r.reason})`, { ignore: true }); return; }
      this._fail(`can't install build ${dl.build} from ${dl.name}: ${r && r.reason}`, { cooldown: 600000 });
      return;
    }
    dl.build = r.build || dl.build;
    if (r.already) { this._installed(dl); return; }
    dl.files = (r.need || []).map((x) => ({ i: x.i, size: x.size, next: 0, pending: 0, written: 0, done: false }));
    dl.needBytes = r.needBytes || 0;
    dl.state = 'downloading';
    dl.startedAt = this.now();
    this.log(`downloading build ${dl.build} from ${dl.name}: ${dl.files.length} files, ${(dl.needBytes / 1048576).toFixed(2)} MB (rest copied locally)`);
    this._status();
    if (!dl.files.length) this._maybeFinish(dl);
  }

  _onData(bytes, from) {
    const dl = this.dl;
    if (!(bytes instanceof Uint8Array) || bytes.length < 9 || !dl || dl.peer !== from || dl.state !== 'downloading') return;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint8(0) !== 1) return;
    const id = dv.getUint32(1, true), rawLen = dv.getUint32(5, true);
    const r = dl.out.get(id);
    if (!r) return;
    dl.out.delete(id);
    if (rawLen !== r.n) { this._fail(`${dl.name} sent a wrong-sized chunk`, { ignore: true }); return; }
    const data = bytes.subarray(9);
    this.stats.recvBytes += bytes.length;
    const file = dl.files[r.k];
    Promise.resolve().then(() => this.backend.chunk(dl.build, r.f, r.o, r.n, data)).then((res) => {
      if (this.dl !== dl) return;
      file.pending--;
      if (!res || !res.ok) { this._fail(`bad chunk from ${dl.name}: ${res && res.reason}`, { ignore: true }); return; }
      file.written += r.n; dl.doneBytes += r.n;
      this._status();
      if (file.written >= file.size && file.pending === 0 && !file.done) this._fileDone(dl, file);
      else this._pump('client'); // request the next chunk right away (window + token bucket still apply)
    }).catch((e) => { if (this.dl === dl) this._fail('chunk write failed: ' + (e && e.message || e)); });
  }

  async _fileDone(dl, file) {
    file.done = true;
    let res;
    try { res = await this.backend.fileDone(dl.build, file.i); } catch (e) { res = { ok: false, reason: e && e.message }; }
    if (this.dl !== dl) return;
    if (!res || !res.ok) { this._fail(`REJECTED data from ${dl.name}: ${res && res.reason}`, { ignore: true }); return; }
    this._maybeFinish(dl);
  }

  async _maybeFinish(dl) {
    if (dl.state !== 'downloading' || !dl.files.every((f) => f.done)) return;
    dl.state = 'finishing';
    let res;
    try { res = await this.backend.finish(dl.build); } catch (e) { res = { ok: false, reason: e && e.message }; }
    if (this.dl !== dl) return;
    if (!res || !res.ok) { this._fail(`install of build ${dl.build} failed: ${res && res.reason}`); return; }
    this._installed(dl);
  }

  _installed(dl) {
    this.installed = dl.build;
    this.installedFrom = { peer: dl.peer, name: dl.name };
    const secs = dl.startedAt ? ((this.now() - dl.startedAt) / 1000).toFixed(1) : '0';
    this.log(`build ${dl.build} from ${dl.name} verified + installed (${(dl.doneBytes / 1048576).toFixed(2)} MB in ${secs} s)`);
    this.dl = null;
    this.refreshInfo();
    this.onStatus({ state: 'installed', build: this.installed, peer: dl.peer, name: dl.name });
    // tell everyone we can re-serve it now
    try { for (const id of this.net.connectedPeerIds?.() || []) this._sendHi(id, false); } catch {}
  }

  _fail(reason, { ignore = false, cooldown = PEER_COOLDOWN_MS } = {}) {
    const dl = this.dl;
    this.log('update: ' + reason);
    if (dl) {
      if (ignore) this.ignored.add(dl.peer);
      this.cooldown.set(dl.peer + '|' + dl.build, this.now() + cooldown);
      if (this.cooldown.size > 200) this.cooldown.delete(this.cooldown.keys().next().value);
      if (dl.state === 'downloading') this._send(dl.peer, { t: 'ccan' });
    }
    this.dl = null;
    this.onStatus({ state: 'failed', reason, build: dl && dl.build, name: dl && dl.name });
  }

  _status() {
    const dl = this.dl;
    if (!dl) return;
    const progress = dl.needBytes ? Math.min(1, dl.doneBytes / dl.needBytes) : 0;
    this.onStatus({ state: dl.state, build: dl.build, peer: dl.peer, name: dl.name, progress });
  }

  /** Event-driven step between ticks: a chunk was served / written -> keep the pipeline moving. */
  _pump(which) {
    if (!this.started) return;
    try {
      const now = this.now();
      const prof = this.profiles[this.phase() === 'event' ? 'event' : 'menu'];
      if (which === 'serve') this._serveTick(now, prof);
      else if (this.dl && this.dl.state === 'downloading') this._clientTick(now, prof);
    } catch (e) { this.log('pump', e); }
  }

  /** Call every ~100 ms (independent of rendering). */
  tick() {
    if (!this.started) return;
    const now = this.now();
    const prof = this.profiles[this.phase() === 'event' ? 'event' : 'menu'];
    // what we can serve changes over time (main-process self-check finishes after startup, another local copy installs
    // a build into the shared dir...): re-read it and re-advertise at once when it changes
    let changed = false;
    if (now - (this.lastInfoAt || 0) > 2000) {
      this.lastInfoAt = now;
      const before = this.servable;
      this.refreshInfo();
      changed = this.servable !== before;
      if (bn(this.info.have) > this.installed && bn(this.info.have) > bn(this.info.build) && !this.dl) {
        // another copy of the game on this PC installed it into the shared updates dir
        this.installed = this.info.have;
        this.log(`build ${this.installed} was installed by another copy of the game`);
        this.onStatus({ state: 'installed', build: this.installed, name: '' });
      }
    }
    if (changed || now - this.lastHiAt > HI_EVERY_MS) {
      this.lastHiAt = now;
      try { for (const id of this.net.connectedPeerIds?.() || []) this._sendHi(id, !this.peers.has(id)); } catch {}
    }
    try { this._serveTick(now, prof); } catch (e) { this.log('serve tick', e); }
    try { this._clientTick(now, prof); } catch (e) { this.log('client tick', e); }
  }
}
