// SessionCore: replicated lobby/tournament state machine with deterministic leader election (pure JS; all
// environment dependencies are injected so it runs under plain node tests). Session.js wires the real game deps.
//
// Model
//  - Every peer holds the full state. Exactly one peer (the leader) mutates it and publishes versioned snapshots.
//  - Leader = connected human with the earliest joinedAt (tie-break id). Each peer reports its own joinedAt in
//    hello/summary messages, so every peer computes the same leader from the same connectivity. No voting.
//  - When the leader drops, the next peer in line continues from its own copy instantly (same timeouts, same event).
//  - Followers own their own player record (name/car/ready/loaded/results) and re-send it until the leader's state
//    reflects it, so nothing is lost when a leader dies between receiving a request and publishing.
//  - Partition heal: the same rule picks one leader; it merges players it doesn't know and adopts a newer copy of
//    its own session (same id, higher version) from any follower.
//  - All deadlines live in the state, in net.time() milliseconds, so whoever leads enforces them.

export const PHASES = ['lobby', 'loading', 'countdown', 'running', 'results', 'podium'];
export const TIMING = {
  autoStartMs: 5000,        // all humans ready -> start after 5 s
  othersReadyMs: 30000,     // everyone but the (AFK?) leader ready -> start after 30 s anyway (never stuck on an idle host)
  loadTimeoutMs: 20000,     // loading -> start without stragglers
  countdownMs: 4000,        // online countdown (offline 3500)
  resultsMs: 12000,         // results screen auto-advance
  podiumMs: 15000,          // final podium -> lobby
  raceBaseMs: 90000, raceLapMs: 130000, // race limit = 1.5 min + 2:10 per lap (3 laps = 8 min)
  derbyLimitMs: 4 * 60000, stuntLimitMs: 4 * 60000, otherLimitMs: 6 * 60000,
  humansDoneGraceMs: 30000, // all humans finished a race -> AI stragglers get 30 s more
  stuntDoneGraceMs: 1500,   // stunt events: everyone reported -> results
  lobbyGhostMs: 30000,      // disconnected players are removed from the lobby after this
  joinTimeoutMs: 10000,
  summaryMs: 1000,
  publishMinMs: 80,
};

const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const str = (v, max = 32, d = '') => (typeof v === 'string' ? v.slice(0, max) : d);
const isColor = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v);
// CPU driver level (FIX-AIGHOST; src/ai/difficulty.js). Older builds ignore the unknown option.
export const CPU_SKILLS = ['easy', 'normal', 'hard', 'adaptive'];
const cpuSkillOf = (v, d = 'adaptive') => (CPU_SKILLS.includes(v) ? v : d);

/** Points for a finishing position, scaled by field size. DNF = 0. */
export function pointsFor(rank, n, dnf) {
  if (dnf || !(rank >= 1)) return 0;
  const base = Math.max(1, n - rank + 1);
  return base + (rank === 1 ? 3 : rank === 2 ? 2 : rank === 3 ? 1 : 0);
}

export class SessionCore {
  /**
   * @param {object} net   Net-like: {localId, time(), broadcast, send, on, isConnected(id), connectedPeerIds(), hostRoom(), joinRoom(), leaveRoom(), setTimeMaster?, setAdvert?, setName?, inRoom, roomCode}
   * @param {object} deps  {bus, settings, makeRng, carSpecs, carColors, aiNames, catalog():{circuits, arenas, derbies, stunts}, protocol, version, autoTick?:boolean}
   */
  constructor(net, deps) {
    this.net = net;
    this.deps = deps;
    this.bus = deps.bus;
    this.localId = net.localId;
    this.state = null;
    this.isOnline = false;
    this.joinedAt = Infinity;
    this.peerInfo = new Map();      // peerId -> {ja, sid, v, lid, at}
    this._self = null;              // our own player fields we keep re-asserting
    this._myResults = new Map();    // playerId -> {ek, r}  (results we reported, until the leader has them)
    this._reportedLoadedKey = null;
    this._keys = { load: null, start: null, results: null, podium: null };
    this._lastPhase = null;
    this._prevPlayers = null;
    this._prevLeader = null;
    this._dirty = false;
    this._lastPub = -1e15;
    this._lastSum = -1e15;
    this._lastHeal = -1e15;
    this._lastHello = -1e15;
    this._lastSyncReq = -1e15;
    this._joinErr = null;
    this._offs = [];
    this._offs.push(net.on('ses', (m, from) => this._onMsg(m, from)));
    this._offs.push(net.on('chat', (m, from) => this._onChat(m, from)));
    this._offs.push(this.bus.on('net:peer-joined', ({ peerId }) => this._onPeerJoined(peerId)));
    this._offs.push(this.bus.on('net:peer-reset', ({ peerId }) => this._onPeerJoined(peerId)));
    this._offs.push(this.bus.on('net:peer-left', ({ peerId }) => this._onPeerLeft(peerId)));
  }

  dispose() { for (const off of this._offs) { try { off(); } catch {} } this._offs = []; }

  get isLeader() { return !this.state || this.state.leaderId === this.localId; }
  get localPlayer() { return this.state?.players[this.localId]; }
  /** Synchronized time (shared deadlines, joinedAt). Can JUMP at the first clock sync / big corrections. */
  now() { return this.net.time(); }
  /** Local monotonic time for throttles/stopwatches (publish rate, summaries, heal, sync requests). Never net.time():
   *  a joiner whose PC clock is X s ahead used to stop healing/summarizing/resyncing for X s after its first sync. */
  lnow() { try { return this.net.localTime ? this.net.localTime() : this.net.time(); } catch { return Date.now(); } }

  // ================================================================== public API
  _newState() {
    const rid = (this.deps.randomId || (() => Math.random().toString(36).slice(2, 10)))();
    return {
      id: rid, v: 0, leaderId: this.localId, phase: 'lobby', online: this.isOnline, roomCode: this.net.roomCode || null,
      players: {}, playlist: [], eventIndex: -1, event: null, results: null, standings: {},
      // format 'cup' = mixed tournament playlist; 'single' = the one event in options.single {kind, trackId, stuntId, laps}
      // cpuSkill = CPU driver level 'easy'|'normal'|'hard'|'adaptive' (starts from the player's last pick, settings.cpuSkill)
      options: { aiCount: clampInt(this.deps.defaultAiCount ?? 7, 0, 19, 7), fillTo: 0, laps: 3, maxPlayers: 20, tournamentLength: 5, allowedKinds: ['race', 'derby', 'stunt'], format: 'cup', single: null, cpuSkill: cpuSkillOf(this.deps.settings?.cpuSkill) },
      deadline: null, deadlineKind: null, autoStartAt: null, lastFinal: false,
    };
  }

  _makeSelfPlayer(joinedAt, ready) {
    this._nonce = (this.deps.randomId || (() => Math.random().toString(36).slice(2, 10)))() + Math.floor(Math.random() * 1e6).toString(36);
    const st = this.deps.settings || {};
    this._self = { name: str(st.playerName, 24, 'Player') || 'Player', carId: str(st.carId, 24, 'brute'), color: isColor(st.carColor) ? st.carColor : '#d42a1e', ready };
    return {
      id: this.localId, name: this._self.name, carId: this._self.carId, color: this._self.color,
      isAI: false, ownerId: this.localId, connected: true, ready, loaded: false, finished: false, joinedAt, spectator: false, nonce: this._nonce,
    };
  }

  startOffline({ aiCount = 7, playlist } = {}) {
    this._joinToken = (this._joinToken || 0) + 1;
    try {
      if (this.isOnline) this._leaveNet();
      this.isOnline = false;
      this.state = this._newState();
      this.state.options.aiCount = clampInt(aiCount, 0, 19, 7);
      this.joinedAt = this.now();
      this.state.players[this.localId] = this._makeSelfPlayer(this.joinedAt, true);
      if (Array.isArray(playlist)) this.state.playlist = playlist;
      this._resetKeys();
      this._fillAI();
      this._changed();
    } catch (e) { this._err('startOffline', e); }
  }

  async host() {
    this._joinToken = (this._joinToken || 0) + 1;
    try {
      if (this.isOnline || this.net.inRoom) this._leaveNet();
      const code = await this.net.hostRoom();
      if (!code) return { ok: false, error: this.net.statusMessage || 'Could not open a room' };
      this.isOnline = true;
      this.peerInfo.clear();
      this.state = this._newState();
      this.state.roomCode = code;
      this.joinedAt = this.now();
      this.state.players[this.localId] = this._makeSelfPlayer(this.joinedAt, false);
      this._resetKeys();
      this._fillAI();
      this.net.setTimeMaster?.(this.localId);
      this._changed();
      this._rememberRoom(code);
      return { ok: true, roomCode: code };
    } catch (e) { this._err('host', e); return { ok: false, error: 'Could not host: ' + (e && e.message || e) }; }
  }

  async join(code) {
    const token = this._joinToken = (this._joinToken || 0) + 1;
    try {
      if (this.isOnline || this.net.inRoom) this._leaveNet();
      this.state = null;
      this.isOnline = true;
      this.joinedAt = Infinity;
      this.peerInfo.clear();
      this._joinErr = null;
      this._resetKeys();
      this._makeSelfPlayer(Infinity, false);
      const r = await this.net.joinRoom(code);
      if (token !== this._joinToken) return { ok: false, error: 'Join cancelled' };
      if (!r || !r.ok) { this.isOnline = false; return { ok: false, error: (r && r.error) || 'Could not join' }; }
      this._enterJoined();
      const t0 = Date.now();
      while (Date.now() - t0 < TIMING.joinTimeoutMs) {
        await new Promise((res) => setTimeout(res, 50));
        if (this._joinErr) break;
        if (!this.isOnline || token !== this._joinToken) return { ok: false, error: 'Join cancelled' };
        if (this.state && this._isAdmitted(this.state)) { this._rememberRoom(this.net.roomCode); return { ok: true, roomCode: this.net.roomCode }; }
        if (Date.now() - this._lastHello > 1500) this._sendHello(null);
      }
      const error = this._joinErr || 'Found the room, but the host did not let us in (no answer). Try again.';
      if (token !== this._joinToken) return { ok: false, error };
      this._leaveNet();
      this.isOnline = false; this.state = null;
      return { ok: false, error };
    } catch (e) {
      this._err('join', e);
      try { this._leaveNet(); } catch {}
      this.isOnline = false;
      return { ok: false, error: 'Join failed: ' + (e && e.message || e) };
    }
  }

  /** After the transport joined a room: announce ourselves and wait for the leader's state. */
  _enterJoined() {
    this.isOnline = true;
    // already admitted while the transport join was still settling (the leader answered our early hello): keep that
    // state. Resetting it re-sent a hello without joinedAt, which the leader treats as a restarted client (loaded=false,
    // car taken back by its AI until we re-report).
    if (this.state && this._isAdmitted(this.state)) { this._sendHello(null); return; }
    this.state = null;
    this.joinedAt = Infinity;
    if (!this._self) this._makeSelfPlayer(Infinity, false);
    this._sendHello(null);
  }

  leave() {
    this._joinToken = (this._joinToken || 0) + 1;
    try {
      this._leaveNet();
      this.state = null;
      this.isOnline = false;
      this._resetKeys();
      this.bus.emit('session:ended', { reason: 'left' });
    } catch (e) { this._err('leave', e); }
  }

  /** Are we (this process/session instance) in the player list? A same-id record from a previous run doesn't count. */
  _isAdmitted(s) {
    const me = s && s.players[this.localId];
    if (!me) return false;
    if (!this.isOnline || s.leaderId === this.localId) return true;
    return !me.nonce || me.nonce === this._nonce;
  }

  _rememberRoom(code) {
    try { if (code && code !== '*' && this.deps.settings && this.deps.settings.lastRoom !== code) this.deps.settings.lastRoom = code; } catch {}
  }

  _leaveNet() {
    this.isOnline = false; // first: peer-left events fired by leaveRoom() must not trigger migrations/notices
    try { if (this.net.inRoom) this.net.leaveRoom(); } catch {}
    this.peerInfo.clear();
    this.joinedAt = Infinity;
    this._myResults.clear();
  }

  setLocalPlayer(info = {}) {
    try {
      if (!this._self) this._makeSelfPlayer(this.joinedAt, false);
      if (info.name !== undefined) { this._self.name = str(info.name, 24, this._self.name) || this._self.name; this.net.setName?.(this._self.name); }
      if (info.carId !== undefined) this._self.carId = str(info.carId, 24, this._self.carId);
      if (info.color !== undefined && isColor(info.color)) this._self.color = info.color;
      this._pushSelf();
    } catch (e) { this._err('setLocalPlayer', e); }
  }

  setReady(r) {
    try {
      if (!this._self) this._makeSelfPlayer(this.joinedAt, false);
      this._self.ready = !!r;
      this._pushSelf();
    } catch (e) { this._err('setReady', e); }
  }

  _pushSelf() {
    const p = this.localPlayer;
    if (!p || !this._self) return;
    if (this.isLeader) {
      Object.assign(p, { name: this._self.name, carId: this._self.carId, color: this._self.color, ready: this._self.ready });
      this._changed();
    } else {
      Object.assign(p, { name: this._self.name, carId: this._self.carId, color: this._self.color, ready: this._self.ready }); // optimistic
      this._sendToLeader({ t: 'req', op: 'upd', self: this._self });
      this._emitChanged();
    }
  }

  /** Leader: change options (aiCount, fillTo, laps, maxPlayers, tournamentLength, allowedKinds, format, single, cpuSkill). */
  setOptions(o = {}) {
    try {
      const s = this.state; if (!s || !this.isLeader) return false;
      const op = s.options;
      if (o.format === 'cup' || o.format === 'single') op.format = o.format;
      if (o.single && typeof o.single === 'object') {
        const sg = o.single;
        op.single = {
          kind: ['race', 'derby', 'stunt'].includes(sg.kind) ? sg.kind : 'race',
          trackId: typeof sg.trackId === 'string' ? sg.trackId.slice(0, 32) : null,
          stuntId: typeof sg.stuntId === 'string' ? sg.stuntId.slice(0, 32) : null,
          laps: clampInt(sg.laps ?? op.laps, 1, 20, 3),
        };
      }
      if (o.aiCount !== undefined) op.aiCount = clampInt(o.aiCount, 0, 19, op.aiCount);
      if (o.cpuSkill !== undefined) op.cpuSkill = cpuSkillOf(o.cpuSkill, cpuSkillOf(op.cpuSkill));
      if (o.fillTo !== undefined) op.fillTo = clampInt(o.fillTo, 0, 20, op.fillTo);
      if (o.laps !== undefined) op.laps = clampInt(o.laps, 1, 20, op.laps);
      if (o.maxPlayers !== undefined) op.maxPlayers = clampInt(o.maxPlayers, 2, 20, op.maxPlayers);
      if (o.tournamentLength !== undefined) op.tournamentLength = clampInt(o.tournamentLength, 1, 12, op.tournamentLength);
      if (Array.isArray(o.allowedKinds)) { const k = o.allowedKinds.filter((x) => ['race', 'derby', 'stunt'].includes(x)); if (k.length) op.allowedKinds = k; }
      if (s.phase === 'lobby') this._fillAI();
      this._changed();
      return true;
    } catch (e) { this._err('setOptions', e); return false; }
  }

  /** Leader: start a single event right now (quick race / debug). Works from any phase. */
  startEvent(def) {
    try {
      const s = this.state;
      if (!s) return false;
      if (!this.isLeader) { this._notice('Only the host can start the event', 'warn'); return false; }
      const fromLobby = s.phase === 'lobby' || s.phase === 'podium' || s.eventIndex < 0;
      if (!def || typeof def !== 'object') def = { kind: 'race', trackId: 'downtown' };
      const rng = this.deps.makeRng(s.id + ':' + (s.eventIndex + 1) + ':' + this.now());
      const d = { ...def };
      if (!d.seed) d.seed = rng.int(1, 999999999);
      if (!d.kind) d.kind = 'race';
      if (d.kind === 'race' && !d.laps) d.laps = s.options.laps;
      if (fromLobby && !(s.playlist.length && s.playlist.includes(def))) { s.playlist = [d]; s.eventIndex = 0; s.standings = {}; }
      if (fromLobby) this._fillAI();
      const now = this.now();
      for (const p of Object.values(s.players)) { p.loaded = !!p.isAI; p.finished = false; p.spectator = false; }
      const participants = Object.values(s.players).map((p) => p.id);
      s.event = { def: d, index: s.eventIndex, loadAt: now, startAt: null, endBy: null, loadBy: now + TIMING.loadTimeoutMs, participants };
      s.phase = 'loading';
      s.results = null;
      s.deadline = s.event.loadBy; s.deadlineKind = 'loading';
      s.autoStartAt = null;
      this._applyOwnership();
      this._changed();
      return true;
    } catch (e) { this._err('startEvent', e); return false; }
  }

  /** Leader: generate a tournament playlist from a seed and start its first event. */
  startTournament(opts = {}) {
    try {
      const s = this.state;
      if (!s) return false;
      if (!this.isLeader) { this._notice('Only the host can start the tournament', 'warn'); return false; }
      if (opts && typeof opts === 'object') this.setOptions(opts);
      const seed = opts.seed ?? (s.id + ':' + Math.floor(this.now()));
      // lobby set to one specific event (host picked type + track): a one-event "tournament" -> results -> back to lobby
      const single = s.options.format === 'single' ? this.singleEventDef() : null;
      s.playlist = single ? [{ ...single, seed: this.deps.makeRng(seed).int(1, 999999999) }] : this.makePlaylist(seed);
      s.eventIndex = 0;
      s.standings = {};
      for (const p of Object.values(s.players)) s.standings[p.id] = 0;
      this._fillAI();
      for (const p of Object.values(s.players)) s.standings[p.id] = 0;
      this.startEvent(s.playlist[0]);
      return true;
    } catch (e) { this._err('startTournament', e); return false; }
  }

  /** Deterministic playlist (same seed -> same events). */
  makePlaylist(seed) {
    const s = this.state;
    const cat = this._catalog();
    const rng = this.deps.makeRng(seed);
    const allowed = (s?.options.allowedKinds || ['race', 'derby', 'stunt']).filter((k) =>
      (k === 'race' && cat.circuits.length) || (k === 'derby' && cat.derbies.length) || (k === 'stunt' && cat.stunts.length));
    if (!allowed.length) allowed.push('race');
    const n = clampInt(s?.options.tournamentLength ?? 5, 1, 12, 5);
    const kinds = [];
    if (allowed.includes('race')) kinds.push('race');
    for (const k of allowed) if (kinds.length < n && !kinds.includes(k)) kinds.push(k);
    const weights = { race: 0.5, derby: 0.25, stunt: 0.25 };
    const poolSize = { race: cat.circuits.length, derby: cat.derbies.length, stunt: cat.stunts.length };
    const count = (k) => kinds.filter((x) => x === k).length;
    while (kinds.length < n) {
      // variety first: prefer kinds that still have an unused track/stunt (no repeat of the same arena while others are fresh)
      const fresh = allowed.filter((k) => count(k) < poolSize[k]);
      const from = fresh.length ? fresh : allowed;
      const wsum = from.reduce((a, k) => a + weights[k], 0);
      let x = rng.next() * wsum, pick = from[0];
      for (const k of from) { x -= weights[k]; if (x <= 0) { pick = k; break; } }
      kinds.push(pick);
    }
    const head = kinds[0], tail = rng.shuffle(kinds.slice(1));
    const order = [head, ...tail];
    const pools = { race: rng.shuffle([...cat.circuits]), derby: rng.shuffle([...cat.derbies]), stunt: rng.shuffle([...cat.stunts]) };
    const idx = { race: 0, derby: 0, stunt: 0 };
    const laps = s?.options.laps || 3;
    return order.map((k) => {
      const pool = pools[k]; const e = pool[idx[k]++ % pool.length];
      const ev = { kind: k, seed: rng.int(1, 999999999), name: e.name || k };
      if (k === 'race') { ev.trackId = e.id; ev.laps = laps; }
      else if (k === 'derby') { ev.trackId = e.trackId || e.id || cat.arenas[0]?.id; }
      else if (k === 'stunt') { ev.stuntId = e.stuntId || e.id; if (e.trackId) ev.trackId = e.trackId; }
      for (const extra of ['timeLimit', 'desc']) if (e[extra] !== undefined) ev[extra] = e[extra];
      return ev;
    });
  }

  /** The event options.single describes, validated against the catalog (unknown ids fall back to the first entry). */
  singleEventDef() {
    const s = this.state; const sg = s?.options?.single; if (!sg) return null;
    const cat = this._catalog();
    if (sg.kind === 'derby') {
      const a = cat.arenas.find((x) => x.id === sg.trackId) || cat.arenas.find((x) => x.id === cat.derbies[0]?.trackId) || cat.arenas[0];
      const d = cat.derbies.find((x) => x.trackId === a?.id) || cat.derbies[0];
      if (!a && !d) return null;
      const ev = { kind: 'derby', trackId: a?.id || d.trackId, name: a?.name || d?.name || 'Derby' };
      if (d && d.timeLimit !== undefined) ev.timeLimit = d.timeLimit;
      return ev;
    }
    if (sg.kind === 'stunt') {
      const t = cat.stunts.find((x) => x.stuntId === sg.stuntId) || cat.stunts[0];
      if (!t) return null;
      const ev = { kind: 'stunt', stuntId: t.stuntId, name: t.name || 'Stunt' };
      if (t.trackId) ev.trackId = t.trackId;
      return ev;
    }
    const t = cat.circuits.find((x) => x.id === sg.trackId) || cat.circuits[0];
    return { kind: 'race', trackId: t.id, laps: clampInt(sg.laps ?? s.options.laps, 1, 20, 3), name: t.name || t.id };
  }

  _catalog() {
    let c = {};
    try { c = this.deps.catalog() || {}; } catch (e) { this._err('catalog', e); }
    const circuits = Array.isArray(c.circuits) && c.circuits.length ? c.circuits : [{ id: 'downtown', name: 'Neon Downtown' }];
    return { circuits, arenas: Array.isArray(c.arenas) ? c.arenas : [], derbies: Array.isArray(c.derbies) ? c.derbies : [], stunts: Array.isArray(c.stunts) ? c.stunts : [] };
  }

  reportLoaded() {
    try {
      const s = this.state; if (!s || !s.event) return;
      const ek = this._eventKey(s);
      this._reportedLoadedKey = ek;
      const p = this.localPlayer;
      if (this.isLeader) {
        if (p) p.loaded = true;
        this._leaderTick(true);
        this._changed();
      } else {
        if (p) p.loaded = true;
        this._sendToLeader({ t: 'req', op: 'loaded', ek });
      }
    } catch (e) { this._err('reportLoaded', e); }
  }

  reportResult(result) {
    try {
      const s = this.state; if (!s || !result || typeof result !== 'object') return;
      const r = this._sanitizeResult(result);
      if (!r) return;
      const ek = this._eventKey(s);
      if (this.isLeader) { this._acceptResult(r, this.localId, ek); this._changed(); }
      else {
        this._myResults.set(r.playerId, { ek, r });
        if (this._myResults.size > 64) this._myResults.delete(this._myResults.keys().next().value);
        this._sendToLeader({ t: 'req', op: 'result', ek, r });
        // local copy so our own UI can show it immediately
        s.results = (s.results || []).filter((x) => x.playerId !== r.playerId); s.results.push(r);
      }
    } catch (e) { this._err('reportResult', e); }
  }

  /** Leader: the mode says the event is over -> final results. */
  reportFinished() {
    try {
      const s = this.state; if (!s || !this.isLeader) return;
      if (s.phase !== 'running' && s.phase !== 'countdown' && s.phase !== 'loading') return;
      this._finishEvent('finished');
    } catch (e) { this._err('reportFinished', e); }
  }

  /** Leader (or offline): skip the rest of the results/podium wait. */
  advance() {
    try {
      const s = this.state; if (!s || !this.isLeader) return;
      if (s.phase === 'results') this._advanceFromResults();
      else if (s.phase === 'podium') this.returnToLobby();
    } catch (e) { this._err('advance', e); }
  }

  returnToLobby() {
    try {
      const s = this.state; if (!s) return;
      if (!this.isLeader) return;
      s.phase = 'lobby';
      s.event = null;
      s.results = null;
      s.deadline = null; s.deadlineKind = null; s.autoStartAt = null; s.autoStartKind = null;
      for (const p of Object.values(s.players)) { p.spectator = false; p.loaded = false; p.finished = false; if (!p.isAI && this.isOnline) p.ready = false; }
      if (this._self && this.isOnline) this._self.ready = false;
      this._fillAI();
      this._applyOwnership();
      this._changed();
    } catch (e) { this._err('returnToLobby', e); }
  }

  /** Leader: remove a player from the session (they get a clear message and can't rejoin this session). */
  kick(playerId) {
    try {
      const s = this.state;
      if (!s || !this.isLeader || !this.isOnline || playerId === this.localId) return false;
      const p = s.players[playerId];
      if (!p || p.isAI) return false;
      s.banned = Array.isArray(s.banned) ? s.banned : [];
      if (!s.banned.includes(playerId)) s.banned.push(playerId);
      if (s.banned.length > 64) s.banned.shift();
      this.net.send(playerId, 'ses', { t: 'reject', reason: 'kicked', message: 'You were kicked by the host.' }, { reliable: true });
      const inEvent = s.event && ['loading', 'countdown', 'running'].includes(s.phase) && s.event.participants.includes(playerId);
      if (inEvent) { p.connected = false; p.kicked = true; } // its car stays in the event, AI drives it
      else delete s.players[playerId];
      this._notice(`${p.name} was kicked`, 'warn');
      this._applyOwnership();
      this._changed();
      return true;
    } catch (e) { this._err('kick', e); return false; }
  }

  sendChat(text) {
    try {
      const t = String(text ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
      if (!t) return;
      const now = Date.now();
      this._chatTimes = (this._chatTimes || []).filter((x) => now - x < 5000);
      if (this._chatTimes.length >= 8) { this._notice('Slow down! (chat)', 'warn'); return; }
      this._chatTimes.push(now);
      const name = this.localPlayer?.name || this._self?.name || 'Me';
      if (this.isOnline) this.net.broadcast('chat', { name, text: t }, { reliable: true });
      this.bus.emit('net:chat', { from: this.localId, name, text: t });
    } catch (e) { this._err('sendChat', e); }
  }

  /** {ping (ms), via ('lan'|'direct'|'rtc'|'relay'|'local'), connected} for a player as seen from this machine (lobby list). */
  peerStats(id) {
    if (id === this.localId) return { ping: 0, via: 'local', connected: true };
    if (this.state?.players[id]?.isAI) return { ping: 0, via: 'ai', connected: true };
    const p = this.net.peers && this.net.peers.get ? this.net.peers.get(id) : null;
    return p ? { ping: p.rtt, via: p.via, connected: !!p.connected } : { ping: null, via: null, connected: false };
  }

  /** Seconds until the current deadline (results auto-advance, autostart, loading timeout) or null. */
  secondsLeft() {
    const s = this.state; if (!s || !s.deadline) return null;
    return Math.max(0, (s.deadline - this.now()) / 1000);
  }

  update(dt) { this.tick(); }

  /** Periodic work (Session.js also runs this from a 100 ms interval so it never depends on rendering). */
  tick() {
    try {
      const s = this.state;
      if (!s) return;
      const now = this.now(), ln = this.lnow();
      if (this.isOnline) {
        this._checkLeader();
        if (ln - this._lastSum >= TIMING.summaryMs) { this._lastSum = ln; this._sendSummary(); }
      }
      if (this.isLeader) this._leaderTick(false);
      else this._followerTick(now, ln);
      if (this._dirty && ln - this._lastPub >= TIMING.publishMinMs) this._publish();
    } catch (e) { this._err('tick', e); }
  }

  // ================================================================== leader logic
  _fillAI() {
    const s = this.state;
    for (const id of Object.keys(s.players)) if (s.players[id].isAI) delete s.players[id];
    const humans = Object.values(s.players).filter((p) => !p.isAI).length;
    const want = s.options.fillTo > 0 ? Math.max(0, s.options.fillTo - humans) : s.options.aiCount;
    const n = Math.max(0, Math.min(want, s.options.maxPlayers - humans));
    const rng = this.deps.makeRng(s.id);
    const names = rng.shuffle([...(this.deps.aiNames || ['Bot'])]);
    const specs = this.deps.carSpecs || [{ id: 'brute' }], colors = this.deps.carColors || ['#d42a1e'];
    // CPU cars never wear a human's paint (FIX-GHOSTS: "who is who"); same rng draws as before, only the pick is remapped
    const human = new Set(Object.values(s.players).map((p) => String(p.color || '').toLowerCase()));
    const free = colors.filter((c) => !human.has(String(c).toLowerCase()));
    const paint = (c) => (free.length && human.has(String(c).toLowerCase()) ? free[Math.max(0, colors.indexOf(c)) % free.length] : c);
    for (let i = 0; i < n; i++) {
      const id = 'ai' + i;
      s.players[id] = {
        id, name: names[i % names.length] + (i >= names.length ? ' ' + (1 + Math.floor(i / names.length)) : ''), carId: rng.pick(specs).id, color: paint(rng.pick(colors)),
        isAI: true, ownerId: s.leaderId, connected: true, ready: true, loaded: true, finished: false, joinedAt: 0, spectator: false,
      };
      if (s.standings[id] === undefined && s.eventIndex >= 0) s.standings[id] = s.standings[id] || 0;
    }
  }

  /** Connected humans who can simulate right now, sorted so every peer picks the same AI owners.
   *  During an event a peer that has not loaded yet is skipped (its share stays with the others until it has). */
  _simHumans(s) {
    const inEvent = s.event && (s.phase === 'loading' || s.phase === 'countdown' || s.phase === 'running');
    const ids = [];
    for (const p of Object.values(s.players)) {
      if (!p || p.isAI || p.spectator || p.kicked || !p.connected) continue;
      if (inEvent && !p.loaded) continue;
      ids.push(p.id);
    }
    if (!ids.length && s.leaderId) ids.push(s.leaderId);
    ids.sort();
    return ids;
  }

  _ownerFor(p, s) {
    if (p.isAI) {
      const humans = this._aiHumans || this._simHumans(s);
      if (!humans.length) return s.leaderId;
      let i = 0;
      const m = /^ai(\d+)$/.exec(p.id);
      if (m) i = +m[1];
      return humans[i % humans.length];
    }
    if (p.id === s.leaderId) return p.id;
    const inEvent = s.event && (s.phase === 'loading' || s.phase === 'countdown' || s.phase === 'running');
    if (!p.connected) return s.leaderId;
    if (inEvent && !p.spectator && !p.loaded) return s.leaderId; // not loaded yet: AI keeps the car warm
    return p.id;
  }

  _applyOwnership() {
    const s = this.state; let changed = false;
    this._aiHumans = this._simHumans(s);
    for (const p of Object.values(s.players)) {
      const want = this._ownerFor(p, s);
      if (p.ownerId !== want) { p.ownerId = want; changed = true; }
    }
    this._aiHumans = null;
    return changed;
  }

  _leaderTick(force) {
    const s = this.state; if (!s) return;
    const now = this.now();
    let changed = false;
    // connectivity of humans
    if (this.isOnline) {
      const inEvent = s.event && (s.phase === 'loading' || s.phase === 'countdown' || s.phase === 'running');
      for (const p of Object.values(s.players)) {
        if (p.isAI) continue;
        const c = p.id === this.localId ? true : !p.kicked && !!this.net.isConnected(p.id) && this.peerInfo.has(p.id);
        if (p.connected !== c) {
          p.connected = c; p.disconnectedAt = c ? 0 : now; changed = true;
          // gone mid-event: it must (re)confirm it has the event loaded before its car is handed back. A peer that only
          // blipped re-asserts 'loaded' within ~1 s (heal); a restarted one after loading. Before, a restarted client was
          // handed its car on reconnect (stale loaded flag) while it was still loading -> its car froze for everyone.
          if (!c && inEvent) p.loaded = false;
        }
        if (s.phase === 'lobby' && !c && p.id !== this.localId && now - (p.disconnectedAt || now) > TIMING.lobbyGhostMs) {
          delete s.players[p.id]; changed = true;
        }
      }
    }
    if (s.leaderId !== this.localId) { s.leaderId = this.localId; changed = true; }
    if (this._applyOwnership()) changed = true;
    const humans = Object.values(s.players).filter((p) => !p.isAI && p.connected);
    switch (s.phase) {
      case 'lobby': {
        const allReady = this.isOnline && humans.length > 0 && humans.every((p) => p.ready);
        const others = humans.filter((p) => p.id !== this.localId);
        const othersReady = this.isOnline && !allReady && others.length > 0 && others.every((p) => p.ready);
        const want = allReady ? 'all' : othersReady ? 'others' : null;
        if (!want) { if (s.autoStartAt) { s.autoStartAt = null; s.autoStartKind = null; s.deadline = null; s.deadlineKind = null; changed = true; } break; }
        const ms = want === 'all' ? TIMING.autoStartMs : TIMING.othersReadyMs;
        // (re)arm when nothing is armed, the kind changed to a shorter wait, or the armed time is further away than allowed
        if (!s.autoStartAt || s.autoStartKind !== want && s.autoStartAt > now + ms) {
          s.autoStartAt = now + ms; s.autoStartKind = want; s.deadline = s.autoStartAt; s.deadlineKind = 'autostart'; changed = true;
        } else if (s.autoStartKind !== want) { s.autoStartKind = want; changed = true; }
        if (now >= s.autoStartAt) { s.autoStartAt = null; s.autoStartKind = null; this.startTournament(); return; }
        break;
      }
      case 'loading': {
        const ev = s.event;
        const waiting = humans.filter((p) => !p.spectator && !p.loaded);
        if (!ev) { s.phase = 'lobby'; changed = true; break; }
        if (waiting.length === 0 || now >= ev.loadBy) {
          if (waiting.length) this._notice(`Starting without ${waiting.map((p) => p.name).join(', ')} (still loading)`, 'warn');
          ev.startAt = now + (this.isOnline ? TIMING.countdownMs : 3500);
          ev.endBy = ev.startAt + this._limitFor(ev.def);
          s.phase = 'countdown';
          s.deadline = ev.startAt; s.deadlineKind = 'countdown';
          changed = true;
        }
        break;
      }
      case 'countdown':
        if (s.event && now >= s.event.startAt) { s.phase = 'running'; s.deadline = s.event.endBy; s.deadlineKind = 'event'; changed = true; }
        break;
      case 'running': {
        const ev = s.event;
        if (!ev) { s.phase = 'lobby'; changed = true; break; }
        if (now >= ev.endBy) { this._finishEvent('timeout'); return; }
        for (const r of s.results || []) { const rp = s.players[r.playerId]; if (rp && !rp.finished) { rp.finished = true; changed = true; } }
        const racers = humans.filter((p) => !p.spectator && ev.participants.includes(p.id));
        const done = racers.length > 0 && racers.every((p) => p.finished);
        if (done) {
          const grace = ev.def.kind === 'stunt' ? TIMING.stuntDoneGraceMs : ev.def.kind === 'race' ? TIMING.humansDoneGraceMs : null;
          if (grace !== null && ev.endBy > now + grace) { ev.endBy = now + grace; s.deadline = ev.endBy; changed = true; }
        }
        // nobody left to wait for (all humans gone/spectating, no AI) -> wrap up
        if (racers.length === 0 && !Object.values(s.players).some((p) => p.isAI && ev.participants.includes(p.id)) && now > ev.startAt + 3000) { this._finishEvent('empty'); return; }
        break;
      }
      case 'results':
        if (s.deadline && now >= s.deadline) { this._advanceFromResults(); return; }
        break;
      case 'podium':
        if (s.deadline && now >= s.deadline) { this.returnToLobby(); return; }
        break;
      default:
        s.phase = 'lobby'; changed = true;
    }
    if (changed || force) this._changed();
  }

  _limitFor(def) {
    if (def && def.timeLimit > 0) return Math.min(30 * 60000, def.timeLimit * 1000);
    switch (def?.kind) {
      case 'race': return Math.min(20 * 60000, TIMING.raceBaseMs + TIMING.raceLapMs * Math.max(1, def.laps || 3));
      case 'derby': return TIMING.derbyLimitMs;
      case 'stunt': return TIMING.stuntLimitMs;
      default: return TIMING.otherLimitMs;
    }
  }

  _finishEvent(reason) {
    const s = this.state; const ev = s.event; if (!ev) return;
    const got = new Map();
    for (const r of s.results || []) got.set(r.playerId, r);
    const parts = ev.participants.filter((id) => s.players[id]);
    const ok = [], bad = [];
    for (const id of parts) { const r = got.get(id); if (r && !r.dnf) ok.push(r); else bad.push(r || { playerId: id, dnf: true, missing: true }); }
    // race: finish time; stunt (played in parallel): best score; derby/other: the mode's rank (score as tie-break)
    const kind = ev.def?.kind;
    const byTime = (a, b) => { const ta = typeof a.time === 'number' ? a.time : Infinity, tb = typeof b.time === 'number' ? b.time : Infinity; return ta - tb; };
    const byScore = (a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity);
    const byRank = (a, b) => (a.rank ?? 99) - (b.rank ?? 99);
    // derby: players report when knocked out, so their reported rank can be stale -> re-rank here.
    // Last car standing beats everyone; otherwise (time up) most points wins.
    const survivors = ok.filter((r) => r.detail && r.detail.survived).length;
    const bySurvive = (a, b) => (!!(b.detail && b.detail.survived)) - (!!(a.detail && a.detail.survived));
    const order = kind === 'race' ? [byTime, byRank, byScore]
      : kind === 'stunt' ? [byScore, byRank, byTime]
      : kind === 'derby' ? (survivors === 1 ? [bySurvive, byScore, byRank] : [byScore, byRank, byTime])
      : [byRank, byScore, byTime];
    ok.sort((a, b) => { for (const f of order) { const d = f(a, b); if (d) return d; } return a.playerId.localeCompare(b.playerId); });
    bad.sort((a, b) => (!!a.missing - !!b.missing) || ((b.score ?? -Infinity) - (a.score ?? -Infinity)) || ((a.rank ?? 99) - (b.rank ?? 99)) || a.playerId.localeCompare(b.playerId));
    const n = parts.length;
    const final = [...ok, ...bad].map((r, i) => {
      const p = s.players[r.playerId];
      const out = { ...r, rank: i + 1, dnf: !!r.dnf, name: p?.name || r.playerId, isAI: !!p?.isAI };
      delete out.missing;
      out.points = pointsFor(out.rank, n, out.dnf);
      return out;
    });
    for (const r of final) s.standings[r.playerId] = (s.standings[r.playerId] || 0) + r.points;
    s.results = final;
    const isTournament = s.playlist.length > 1;
    const last = !isTournament || s.eventIndex >= s.playlist.length - 1;
    s.lastFinal = last;
    s.phase = 'results';
    s.finishReason = reason;
    const autoAdvance = this.isOnline || (isTournament && !last);
    s.deadline = autoAdvance ? this.now() + TIMING.resultsMs : null;
    s.deadlineKind = autoAdvance ? 'results' : null;
    for (const p of Object.values(s.players)) p.finished = false;
    this._changed();
  }

  _advanceFromResults() {
    const s = this.state;
    if (s.playlist.length > 1 && s.eventIndex < s.playlist.length - 1) {
      s.eventIndex++;
      this.startEvent(s.playlist[s.eventIndex]);
    } else if (s.playlist.length > 1) {
      s.phase = 'podium';
      s.event = null;
      s.deadline = this.isOnline ? this.now() + TIMING.podiumMs : null;
      s.deadlineKind = s.deadline ? 'podium' : null;
      this._changed();
    } else {
      this.returnToLobby();
    }
  }

  _acceptResult(r, from, ek) {
    const s = this.state;
    if (!s.event || (ek && ek !== this._eventKey(s))) return false;
    if (!['loading', 'countdown', 'running'].includes(s.phase)) return false;
    const p = s.players[r.playerId];
    if (!p) return false;
    if (from !== r.playerId && p.ownerId !== from) return false; // only the car's simulator may report for it
    s.results = (s.results || []).filter((x) => x.playerId !== r.playerId);
    s.results.push(r);
    p.finished = true;
    this._log(`result accepted for ${p.name}: ${r.dnf ? 'DNF' : (r.time !== undefined ? 'time ' + r.time.toFixed?.(2) : 'score ' + r.score)}`);
    return true;
  }

  _sanitizeResult(x) {
    const pid = str(x.playerId, 64, this.localId) || this.localId;
    const r = { playerId: pid };
    // keep any small scalar fields the modes add (time, score, bestLap, wrecks, takedowns, ...); leader computes name/points/isAI
    let n = 0;
    for (const k of Object.keys(x)) {
      if (n >= 24 || k === 'playerId' || k === 'name' || k === 'points' || k === 'isAI' || k === 'detail' || k.length > 24) continue;
      const v = x[k];
      if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 64)) { r[k] = v; n++; }
    }
    r.dnf = !!x.dnf;
    if (x.detail !== undefined) { try { const d = JSON.stringify(x.detail); if (d.length < 2000) r.detail = JSON.parse(d); } catch {} }
    return r;
  }

  // ================================================================== leader election / migration
  _computeLeader() {
    const s = this.state;
    let best = null, bestJa = Infinity;
    const consider = (id, ja) => {
      if (!(ja < Infinity)) return;
      if (ja < bestJa || (ja === bestJa && best !== null && id < best)) { best = id; bestJa = ja; }
    };
    consider(this.localId, this.joinedAt);
    for (const id of this.net.connectedPeerIds()) {
      const info = this.peerInfo.get(id);
      // only a peer's own report counts (hello/summary; cleared when it leaves). A restarted client reports Infinity
      // until re-admitted, so a stale record of its previous run in our state can never make it leader.
      consider(id, info && info.ja !== undefined ? info.ja : Infinity);
    }
    return best;
  }

  _checkLeader() {
    const s = this.state; if (!s) return;
    const lid = this._computeLeader();
    if (!lid || lid === s.leaderId) { if (lid) this.net.setTimeMaster?.(lid); return; }
    const old = s.leaderId;
    s.leaderId = lid;
    this._pubParts = null; // next publish from a (new) leader is always a full snapshot
    this.net.setTimeMaster?.(lid);
    if (lid === this.localId) {
      // instant takeover from our own copy: same phase, same deadlines, same event
      this._takeoverBase = s.v | 0;
      this._takeoverAt = this.lnow();
      let best = null, bestV = s.v | 0;
      for (const [id, info] of this.peerInfo) if (info.sid === s.id && (info.v | 0) > bestV && this.net.isConnected(id)) { best = id; bestV = info.v | 0; }
      if (best) this.net.send(best, 'ses', { t: 'req', op: 'copy' }, { reliable: true }); // someone saw a newer version than us
      this._leaderTick(true);
      this._changed();
    } else {
      this._emitChanged();
      // ask the new leader for its state if it doesn't arrive soon
      this._lastStateAt = this.lnow();
    }
    this._log(`leader ${old} -> ${lid}${lid === this.localId ? ' (me)' : ''}`);
    this.bus.emit('session:leader-changed', { leaderId: lid, previous: old });
  }

  _onPeerJoined(peerId) {
    if (!this.isOnline) return;
    this._sendHello(peerId);
    if (this.isLeader && this.state) this._sendFull(peerId);
  }

  _onPeerLeft(peerId) {
    this.peerInfo.delete(peerId); // its reports are stale now (it may come back restarted, with no joinedAt yet)
    if (!this.isOnline || !this.state) return;
    this._checkLeader();
    if (this.isLeader) this._leaderTick(false);
  }

  // ================================================================== messages
  _sendHello(to) {
    this._lastHello = Date.now();
    const self = this._self || this._makeSelfPlayer(this.joinedAt, false) && this._self;
    const msg = {
      t: 'hello', ja: Number.isFinite(this.joinedAt) ? this.joinedAt : null, sid: this.state?.id || null, v: this.state?.v || 0,
      lid: this.state?.leaderId || null, player: { name: self.name, carId: self.carId, color: self.color, ready: self.ready },
      protocol: this.deps.protocol, version: this.deps.version, nonce: this._nonce,
    };
    if (to) this.net.send(to, 'ses', msg, { reliable: true });
    else this.net.broadcast('ses', msg, { reliable: true });
  }

  _sendSummary() {
    const s = this.state;
    this.net.broadcast('ses', { t: 'sum', ja: Number.isFinite(this.joinedAt) ? this.joinedAt : null, sid: s?.id || null, v: s?.v || 0, lid: s?.leaderId || null, ph: s?.phase || null }, { reliable: false });
    if (s && this.isLeader) {
      const humans = Object.values(s.players).filter((p) => !p.isAI && p.connected).length;
      this.net.setAdvert?.({ hostName: this.localPlayer?.name, players: humans, maxPlayers: s.options.maxPlayers, phase: s.phase, isLeader: true });
    } else this.net.setAdvert?.({ isLeader: false });
  }

  _sendToLeader(msg) {
    const lid = this.state?.leaderId;
    if (!lid || lid === this.localId) return;
    this.net.send(lid, 'ses', msg, { reliable: true });
  }

  _notePeer(from, m) {
    let info = this.peerInfo.get(from);
    if (!info) { info = {}; this.peerInfo.set(from, info); if (this.peerInfo.size > 200) this.peerInfo.delete(this.peerInfo.keys().next().value); }
    if (m.ja !== undefined) info.ja = typeof m.ja === 'number' && Number.isFinite(m.ja) ? m.ja : Infinity;
    if (m.sid !== undefined) info.sid = m.sid;
    if (m.v !== undefined) info.v = m.v | 0;
    if (m.lid !== undefined) info.lid = m.lid;
    info.at = this.lnow();
    return info;
  }

  _onMsg(m, from) {
    try {
      if (!m || typeof m !== 'object' || !this.isOnline || typeof from !== 'string') return;
      switch (m.t) {
        case 'hello': {
          this._notePeer(from, m);
          this._checkLeader();
          if (this.state && this.isLeader) this._admit(from, m);
          return;
        }
        case 'sum': {
          const info = this._notePeer(from, m);
          this._checkLeader();
          const s = this.state;
          if (!s) return;
          if (this.isLeader) {
            // a follower has a newer copy of our session (we missed the last update before taking over)
            if (info.sid === s.id && info.v > s.v && this.lnow() - this._lastSyncReq > 1000) { this._lastSyncReq = this.lnow(); this.net.send(from, 'ses', { t: 'req', op: 'copy' }, { reliable: true }); }
            // split-brain heal: someone runs a different session -> pull its players in
            if (info.sid && info.sid !== s.id && this.lnow() - (info.copyReqAt || -1e15) > 3000) { info.copyReqAt = this.lnow(); this.net.send(from, 'ses', { t: 'req', op: 'copy' }, { reliable: true }); }
          } else if (from === s.leaderId && info.sid === s.id && info.v === (s.v | 0)) {
            // the leader's summary confirms we have its current version: our state isn't missing, it just didn't change
            // (before, a follower pulled a full snapshot every ~4 s of a quiet race: ~5 KB JSON per follower at 20 cars)
            this._lastStateAt = this.lnow();
          } else if (from === s.leaderId && info.sid === s.id && info.v > s.v && this.lnow() - this._lastSyncReq > 2000) {
            this._lastSyncReq = this.lnow();
            this.net.send(from, 'ses', { t: 'req', op: 'sync' }, { reliable: true });
          }
          return;
        }
        case 'state': {
          if (!m.s || typeof m.s !== 'object' || !m.s.players) return;
          this._notePeer(from, { sid: m.s.id, v: m.s.v, lid: m.s.leaderId });
          const pl = m.s.players[from];
          if (pl && Number.isFinite(pl.joinedAt) && !Number.isFinite(this.peerInfo.get(from)?.ja)) this.peerInfo.get(from).ja = pl.joinedAt;
          let lid = this._computeLeader();
          if (!this.state && m.s.leaderId === from && (lid === null || lid === from)) lid = from; // joining: trust the claimed leader
          if (lid !== from) return;
          const prev = this.state;
          if (prev && typeof m.tb === 'number' && prev.id === m.s.id && prev.leaderId !== from && (prev.v | 0) > m.tb) {
            this.net.send(from, 'ses', { t: 'copy', s: prev }, { reliable: true }); // we saw a newer version than the new leader
          }
          this._adoptState(m.s, from);
          return;
        }
        case 'delta': {
          const cur = this.state;
          if (!cur || this._computeLeader() !== from) return;
          if (cur.id !== m.sid || (cur.v | 0) !== m.base || !m.top || !m.pl) {
            if ((cur.v | 0) >= m.v && cur.id === m.sid && cur.leaderId === from) return; // old news
            if (this.lnow() - this._lastSyncReq > 500) { this._lastSyncReq = this.lnow(); this.net.send(from, 'ses', { t: 'req', op: 'sync' }, { reliable: true }); }
            return;
          }
          const ns = { ...cur, ...m.top, players: { ...cur.players, ...m.pl }, v: m.v };
          for (const k of Object.keys(m.top)) if (m.top[k] === null && (k === 'event' || k === 'results' || k === 'deadline' || k === 'deadlineKind' || k === 'autoStartAt')) ns[k] = null;
          if (Array.isArray(m.rm)) for (const id of m.rm) delete ns.players[id];
          this._adoptState(ns, from);
          return;
        }
        case 'copy': { // a follower's copy of the session (answer to req copy) — leader merges
          if (!this.isLeader || !this.state || !m.s || !m.s.players) return;
          this._mergeCopy(m.s, from);
          return;
        }
        case 'req': this._onReq(m, from); return;
        case 'reject': {
          if (m.reason === 'kicked' && this.state && this.state.players[this.localId] && from === this.state.leaderId) {
            this._leaveNet(); this.state = null; this._resetKeys();
            this.bus.emit('session:ended', { reason: str(m.message, 200) || 'You were kicked by the host.' });
            return;
          }
          if (this.state && this._isAdmitted(this.state)) return; // already admitted elsewhere
          this._joinErr = str(m.message, 200) || (m.reason === 'full' ? 'Room is full' : 'The host refused the connection');
          return;
        }
        default:
      }
    } catch (e) { this._err('message ' + (m && m.t), e); }
  }

  _onReq(m, from) {
    const s = this.state;
    if (!s) return;
    if (m.op === 'copy') { this.net.send(from, 'ses', { t: 'copy', s }, { reliable: true }); return; }
    if (!this.isLeader) return;
    const p = s.players[from];
    switch (m.op) {
      case 'sync': this._sendFull(from); return;
      case 'upd': {
        if (!p || !m.self) return;
        const x = m.self;
        if (typeof x.name === 'string' && x.name.trim()) p.name = x.name.slice(0, 24);
        if (typeof x.carId === 'string') p.carId = x.carId.slice(0, 24);
        if (isColor(x.color)) p.color = x.color;
        if (typeof x.ready === 'boolean') p.ready = x.ready;
        this._changed();
        return;
      }
      case 'loaded': {
        if (!p || !s.event || m.ek !== this._eventKey(s)) return;
        if (!p.loaded) { p.loaded = true; this._applyOwnership(); this._leaderTick(true); }
        return;
      }
      case 'result': {
        if (!m.r || typeof m.r !== 'object') return;
        const r = this._sanitizeResult(m.r);
        if (this._acceptResult(r, from, m.ek)) this._changed();
        return;
      }
      default:
    }
  }

  _admit(from, m) {
    const s = this.state;
    if (m.protocol !== undefined && this.deps.protocol !== undefined && m.protocol !== this.deps.protocol) {
      this.net.send(from, 'ses', { t: 'reject', reason: 'version', message: `Version mismatch: host has protocol ${this.deps.protocol} (${this.deps.version}), you have ${m.protocol} (${m.version}). Update the game.` }, { reliable: true });
      return;
    }
    if (Array.isArray(s.banned) && s.banned.includes(from)) {
      this.net.send(from, 'ses', { t: 'reject', reason: 'kicked', message: 'The host removed you from this game.' }, { reliable: true });
      return;
    }
    const info = m.player || {};
    let p = s.players[from];
    const now = this.now();
    if (p && !p.isAI) {
      if (!p.connected) p.connected = true;
      p.disconnectedAt = 0;
      if (Number.isFinite(m.ja)) p.joinedAt = m.ja;
      else {
        // restarted client: back of the leader line, and it has to load the running event again before it drives
        if (!(p.joinedAt > s.players[this.localId]?.joinedAt)) p.joinedAt = now;
        p.loaded = false;
      }
    } else {
      const humans = Object.values(s.players).filter((x) => !x.isAI && (x.connected || x.id === this.localId)).length;
      if (humans >= s.options.maxPlayers) {
        this.net.send(from, 'ses', { t: 'reject', reason: 'full', message: `Room is full (${humans}/${s.options.maxPlayers} players).` }, { reliable: true });
        return;
      }
      p = {
        id: from, name: '', carId: 'brute', color: '#d42a1e', isAI: false, ownerId: from, connected: true, ready: false,
        loaded: false, finished: false, joinedAt: Number.isFinite(m.ja) ? m.ja : now, spectator: false,
      };
      s.players[from] = p;
      if (s.standings && s.eventIndex >= 0 && s.standings[from] === undefined) s.standings[from] = 0;
      const inEvent = s.phase !== 'lobby' && s.phase !== 'podium';
      if (inEvent) { p.spectator = !(s.event && s.event.participants.includes(from)); }
      else this._fillAI();
    }
    p.name = (typeof info.name === 'string' && info.name.trim() ? info.name : p.name || 'Player').slice(0, 24);
    if (typeof info.carId === 'string') p.carId = info.carId.slice(0, 24);
    if (isColor(info.color)) p.color = info.color;
    if (typeof info.ready === 'boolean') p.ready = info.ready;
    if (typeof m.nonce === 'string') p.nonce = m.nonce.slice(0, 40);
    this._applyOwnership();
    this._changed();
    this._lastPub = -1e15; // publish right away
    this._publish();
    this._sendFull(from);
  }

  _mergeCopy(copy, from) {
    const s = this.state;
    if (copy.id === s.id) {
      const recent = this._takeoverAt && this.lnow() - this._takeoverAt < 10000;
      const base = recent ? this._takeoverBase : s.v;
      if ((copy.v | 0) <= base) return;
      this._takeoverBase = copy.v | 0;
      this._log(`adopting newer session copy v${copy.v} from ${from} (had base v${base})`);
      // same session, newer version (we missed the last update before taking over): adopt it, keep leading
      const keepLeader = this.localId;
      this.state = JSON.parse(JSON.stringify(copy));
      this.state.leaderId = keepLeader;
      this.state.v = Math.max(copy.v | 0, s.v) + 1;
      this._pubParts = null; // force a full snapshot
      this._leaderTick(true);
      this._changed();
      return;
    }
    // different session (partition heal / room-code collision): pull in its humans we don't know
    let added = 0;
    for (const p of Object.values(copy.players || {})) {
      if (!p || p.isAI || s.players[p.id] || typeof p.id !== 'string') continue;
      const humans = Object.values(s.players).filter((x) => !x.isAI && x.connected).length;
      if (humans >= s.options.maxPlayers) break;
      s.players[p.id] = {
        id: p.id, name: str(p.name, 24, 'Player'), carId: str(p.carId, 24, 'brute'), color: isColor(p.color) ? p.color : '#d42a1e',
        isAI: false, ownerId: p.id, connected: this.net.isConnected(p.id), ready: false, loaded: false, finished: false,
        joinedAt: Number.isFinite(p.joinedAt) ? p.joinedAt : this.now(), spectator: s.phase !== 'lobby' && s.phase !== 'podium',
        nonce: typeof p.nonce === 'string' ? p.nonce : undefined,
      };
      if (copy.standings && typeof copy.standings[p.id] === 'number' && s.eventIndex >= 0) s.standings[p.id] = copy.standings[p.id];
      added++;
    }
    if (added) { if (s.phase === 'lobby') this._fillAI(); this._applyOwnership(); this._changed(); }
  }

  _adoptState(ns, from) {
    const prev = this.state;
    if (prev && prev.id === ns.id && (ns.v | 0) < (prev.v | 0) && prev.leaderId === from) return; // reordered old snapshot
    this.state = ns;
    this.state.leaderId = from;
    this._lastStateAt = this.lnow();
    const me = ns.players[this.localId];
    // our record may be a stale one from a previous run (same playerId): only trust it once the leader re-admitted *us*
    if (me && this._isAdmitted(ns) && Number.isFinite(me.joinedAt)) this.joinedAt = me.joinedAt;
    // keep showing our own pending results locally until the leader has them
    if (ns.event && ['loading', 'countdown', 'running'].includes(ns.phase)) {
      const ek = this._eventKey(ns);
      for (const { ek: k, r } of this._myResults.values()) if (k === ek && !(ns.results || []).some((x) => x.playerId === r.playerId)) { ns.results = ns.results || []; ns.results.push(r); }
    }
    this._emitChanged();
    this._followerHeal(this.lnow(), true);
  }

  /** now: synchronized time (deadlines); ln: local monotonic time (throttles). */
  _followerTick(now, ln = this.lnow()) {
    const s = this.state;
    // local phase prediction so timers feel instant (the leader's next snapshot confirms)
    if (s.phase === 'countdown' && s.event && s.event.startAt && now >= s.event.startAt) { s.phase = 'running'; this._emitChanged(); }
    // state from the leader went missing? ask for it
    if (this._lastStateAt && ln - this._lastStateAt > 4000 && ln - this._lastSyncReq > 3000 && s.leaderId !== this.localId) {
      this._lastSyncReq = ln;
      this._sendToLeader({ t: 'req', op: 'sync' });
    }
    this._followerHeal(ln, false);
  }

  /** Re-assert our own records until the leader's state reflects them (survives leader migration). now = lnow(). */
  _followerHeal(now, immediate) {
    const s = this.state; if (!s || this.isLeader) return;
    if (!immediate && now - this._lastHeal < 1000) return;
    if (immediate && now - this._lastHeal < 300) return;
    this._lastHeal = now;
    const me = s.players[this.localId];
    if (!me || !this._isAdmitted(s)) { if (Date.now() - this._lastHello > 2000) this._sendHello(s.leaderId); return; }
    const sf = this._self;
    if (sf && (me.name !== sf.name || me.carId !== sf.carId || me.color !== sf.color || me.ready !== sf.ready)) {
      this._sendToLeader({ t: 'req', op: 'upd', self: sf });
    }
    if (s.event && ['loading', 'countdown', 'running'].includes(s.phase)) {
      const ek = this._eventKey(s);
      if (this._reportedLoadedKey === ek && !me.loaded) this._sendToLeader({ t: 'req', op: 'loaded', ek });
      for (const { ek: k, r } of this._myResults.values()) {
        if (k !== ek) continue;
        const p = s.players[r.playerId];
        if (p && !p.finished) this._sendToLeader({ t: 'req', op: 'result', ek, r });
      }
    } else if (s.phase === 'lobby') {
      this._myResults.clear();
    }
  }

  // ================================================================== state change plumbing
  _eventKey(s) { return s && s.event ? `${s.event.def?.seed}:${s.event.index}:${Math.round(s.event.loadAt)}` : null; }

  _resetKeys() { this._keys = { load: null, start: null, results: null, podium: null }; this._lastPhase = null; this._prevPlayers = null; this._prevLeader = null; this._reportedLoadedKey = null; }

  /** Leader-side mutation finished: notify locally + publish (coalesced). */
  _changed() {
    const s = this.state; if (!s) return;
    if (this.isLeader && this.isOnline) { this._dirty = true; if (this.lnow() - this._lastPub >= TIMING.publishMinMs) this._publish(); }
    this._emitChanged();
  }

  /** Publish pending changes right now (bypasses the 80 ms throttle). Game calls this before a level load blocks the thread. */
  flushNow() { try { if (this._dirty && this.isLeader && this.state) this._publish(); } catch (e) { this._err('flushNow', e); } }

  /**
   * Publish the state: a delta (changed top-level fields + changed player records) against the previous version when
   * possible, the full snapshot otherwise. Followers that can't apply a delta (version gap) ask for a full sync.
   */
  _publish() {
    const s = this.state; if (!s || !this.isLeader) return;
    this._dirty = false;
    this._lastPub = this.lnow();
    if (!this.isOnline) return;
    s.v = (s.v | 0) + 1;
    s.online = true;
    const parts = { sid: s.id, v: s.v, top: {}, pl: {} };
    for (const k of Object.keys(s)) if (k !== 'players' && k !== 'v') parts.top[k] = JSON.stringify(s[k]);
    for (const id of Object.keys(s.players)) parts.pl[id] = JSON.stringify(s.players[id]);
    const prev = this._pubParts;
    this._pubParts = parts;
    if (prev && prev.sid === s.id && prev.v === s.v - 1) {
      const d = { t: 'delta', sid: s.id, base: prev.v, v: s.v, top: {}, pl: {}, rm: [] };
      let n = 0;
      for (const k of Object.keys(parts.top)) if (prev.top[k] !== parts.top[k]) { d.top[k] = s[k] === undefined ? null : s[k]; n++; }
      for (const k of Object.keys(prev.top)) if (!(k in parts.top)) { d.top[k] = null; n++; }
      for (const id of Object.keys(parts.pl)) if (prev.pl[id] !== parts.pl[id]) { d.pl[id] = s.players[id]; n++; }
      for (const id of Object.keys(prev.pl)) if (!(id in parts.pl)) { d.rm.push(id); n++; }
      this.net.broadcast('ses', d, { reliable: true });
      return;
    }
    this.net.broadcast('ses', { t: 'state', s, tb: this._takeoverBase }, { reliable: true });
  }

  /** Full snapshot to one peer (new peer / resync). */
  _sendFull(to) {
    const s = this.state; if (!s || !this.isLeader || !this.isOnline) return;
    if (this._dirty) this._publish(); // make sure the snapshot and the delta chain line up
    this.net.send(to, 'ses', { t: 'state', s, tb: this._takeoverBase }, { reliable: true });
  }

  _emitChanged() {
    const s = this.state; if (!s) return;
    // not admitted yet (joining / rejected): keep the game out of it until we're in the player list
    if (this.isOnline && !this._isAdmitted(s)) return;
    this._notices(s);
    this.bus.emit('session:changed', { state: s });
    this._emitTransitions(s);
  }

  _emitTransitions(s) {
    const ek = this._eventKey(s);
    const inEvent = s.event && ['loading', 'countdown', 'running'].includes(s.phase);
    if (inEvent && this._keys.load !== ek) {
      this._keys.load = ek; this._keys.start = null;
      this._log(`load-event #${s.eventIndex} ${s.event.def.kind}:${s.event.def.trackId || s.event.def.stuntId} seed=${s.event.def.seed}`);
      this.bus.emit('session:load-event', { event: s.event });
    }
    if (inEvent && (s.phase === 'countdown' || s.phase === 'running') && s.event.startAt && this._keys.start !== ek) {
      this._keys.start = ek;
      this._log(`start-event in ${((s.event.startAt - this.now()) / 1000).toFixed(1)}s`);
      this.bus.emit('session:start-event', { event: s.event });
    }
    if (s.phase === 'results' && s.results && this._keys.results !== ek + ':' + s.eventIndex) {
      this._keys.results = ek + ':' + s.eventIndex;
      this._log(`results (${s.finishReason || '?'}) final=${!!s.lastFinal} winner=${s.results[0]?.name}`);
      this.bus.emit('session:results', { results: s.results, standings: s.standings, final: !!s.lastFinal, deadline: s.deadline });
    }
    if (s.phase === 'podium' && this._keys.podium !== s.id + ':' + s.eventIndex) {
      this._keys.podium = s.id + ':' + s.eventIndex;
      this._log('podium');
      this.bus.emit('session:podium', { standings: s.standings, players: s.players, deadline: s.deadline });
    }
    if (s.phase === 'lobby' && this._lastPhase && this._lastPhase !== 'lobby') {
      this._keys.load = null; this._keys.start = null;
      if (this.isOnline && this._self) this._self.ready = false; // everyone re-readies in the lobby
      this._log('lobby');
      this.bus.emit('session:lobby', {});
    }
    this._lastPhase = s.phase;
  }

  _notices(s) {
    const prev = this._prevPlayers;
    const cur = {};
    for (const p of Object.values(s.players)) if (!p.isAI) cur[p.id] = { connected: p.connected, name: p.name };
    if (prev && this.isOnline) {
      for (const [id, p] of Object.entries(cur)) {
        if (id === this.localId) continue;
        const q = prev[id];
        if (!q) this._notice(`${p.name} joined`, 'good');
        else if (q.connected && !p.connected) this._notice(`${p.name} left`, 'warn', s.phase === 'running' || s.phase === 'countdown' ? 'AI takes the wheel' : undefined);
        else if (!q.connected && p.connected) this._notice(`${p.name} is back`, 'good');
      }
      for (const [id, q] of Object.entries(prev)) if (!cur[id] && id !== this.localId && q.connected) this._notice(`${q.name} left`, 'warn');
      if (this._prevLeader && s.leaderId !== this._prevLeader) {
        const name = s.leaderId === this.localId ? 'You are' : `${s.players[s.leaderId]?.name || 'Someone'} is`;
        this._notice(`${name} the host now`, 'small');
      }
    }
    this._prevPlayers = cur;
    this._prevLeader = s.leaderId;
  }

  _notice(text, style = 'small', sub) {
    try { this.bus.emit('ui:message', { text, sub, style, ms: 3000, source: 'session' }); } catch {}
  }

  _onChat(m, from) {
    if (!m || typeof m !== 'object' || typeof m.text !== 'string') return;
    const text = m.text.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200);
    const name = this.state?.players[from]?.name || str(m.name, 24, 'Player');
    this.bus.emit('net:chat', { from, name, text });
  }

  _log(msg) { if (this.deps.log !== false) { try { console.log('[session] ' + msg); } catch {} } }

  _err(where, e) { try { console.error(`[session] ${where} failed:`, e && e.stack || e); } catch {} }
}
