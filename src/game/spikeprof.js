// Frame-spike profiler + repeatable crash/explosion scenario (FIX-HITCH). Test tooling only: nothing here runs unless
// the flags are given.
//
//   --spikeProf            per-frame timing per subsystem; every frame whose tick work or frame gap exceeds --spikeMs
//                          (default 25) is logged with its breakdown, new shader programs (renderer.info.programs
//                          delta + program names), geometry/texture count deltas and JS heap delta. A summary
//                          (p50/p95/p99/max frame gap, spike counts, top spike causes) is printed just before
//                          --exitAfter quits (or every --profEvery=N s). Long animation frames (>50 ms, LoAF API) are
//                          logged with their script / style+layout split.
//   --spikeMs=25           spike threshold (ms)
//   --profWarm=4           seconds after event load before frames count toward the summary (the event load itself
//                          and the countdown are excluded)
//   --crashTest[=period]   scripted mayhem every `period` s (default 2.5) once the race is running: teleports the local
//                          car into explosive-barrel clusters, walls, a head-on car crash and wrecks an AI car in front
//                          of the camera (it explodes after the wreck fuse). Use with --quick=race --autodrive.
//   --crashOnly=barrels,wall,car,wreck    restrict the action cycle
//   --spikeFinish          gl.finish() after every render, timed as R.gpu (distorts pipelining; diagnosis only)
//   --traceSound=<name>    print the call stack (source modules) of the first plays of one sound
//   --audioBench           time the Web Audio calls one one-shot needs (logged 3 s after load)
//   --propTest[=period]    FIX-PERF3 prop gauntlet (needs --spikeProf; use with --quick=race --autodrive): rows of every
//                          common light/medium prop type (cones, barriers, fence lines, bench rows, bus stops, newsboxes,
//                          mailboxes, hydrants, crates, pallets, tyres, barrels, lamp posts, signs, stands, gnomes...)
//                          are placed ACROSS the road every ~70 m of the lap at track build, and every `period` s (default
//                          3) the local car is put 42 m before the next fresh station at 80 / 120 / 160 km/h (cycled,
//                          full throttle, wheel straight). --hitShots=N screenshots the first N station hits.
//                          The AI cars plough through the stations the player skipped. The summary adds prop event counts
//                          and the frame cost of the first hit / break of every prop type.
//
// Labels: F.* = fixed-step (physics) stages summed over all steps of the frame, U.* = per-frame update, R.* = render,
// ev:<name> = time spent in bus handlers for that event (inclusive, attributed wherever it was emitted),
// h:<event>@<module> = one subscriber's handler (module resolved from the dist/game.js "// src/..." markers),
// play:<sound> = audio.play() per sound. Labels nest (F.mode contains F.cars, F.ai ...), so a breakdown is inclusive,
// not a partition. The summary also prints per-label averages, handler totals (ms/calls/worst frame) and the Rapier
// cost per step binned by the number of live debris pieces (a robust A/B metric on a busy machine).
import * as THREE from 'three';
import { args, nodeRequire } from '../core/env.js';
import { bus } from '../core/events.js';
import { PropSystem } from '../world/props.js';

const MAX_SLOTS = 640;
const RAP_EDGES = [0, 25, 50, 75, 100, 150, 200, 300, 400]; // live-debris bins of the Rapier ms/step summary
const now = () => performance.now();

// ---------------------------------------------------------------- shared slot registry (module level so the bus can be
// instrumented at import time, before AudioSystem / UI subscribe)
const REG = { names: [], index: new Map(), vals: new Float64Array(MAX_SLOTS), counts: new Uint32Array(MAX_SLOTS) };
function regSlot(name) {
  let i = REG.index.get(name);
  if (i === undefined) {
    i = REG.names.length;
    if (i >= MAX_SLOTS - 1) { i = MAX_SLOTS - 1; if (REG.names.length < MAX_SLOTS) REG.names.push('(overflow)'); return i; }
    REG.names.push(name); REG.index.set(name, i);
  }
  return i;
}
function regAdd(i, ms) { REG.vals[i] += ms; REG.counts[i]++; }
// FIX-PERF3 --allocProf: JS heap growth per label (inclusive, summed over the run; needs --enable-precise-memory-info)
const ALLOC = (() => { try { return !!args().allocProf; } catch { return false; } })();
REG.alloc = new Float64Array(MAX_SLOTS);
const heapNow = () => performance.memory.usedJSHeapSize;
function allocAdd(i, h0) { const d = heapNow() - h0; if (d > 0) REG.alloc[i] += d; }

/** Map bundle line numbers (dist/game.js "// src/x/y.js" markers) to source modules for handler attribution. */
let MODMAP = null;
function moduleOfLine(line) {
  if (!MODMAP) {
    MODMAP = [];
    try {
      const fs = nodeRequire('fs'), path = nodeRequire('path');
      const lines = fs.readFileSync(path.resolve('dist/game.js'), 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) { const m = /^ {2}\/\/ ((?:src|node_modules)\/\S+)$/.exec(lines[i]); if (m) MODMAP.push([i + 1, m[1].replace(/^src\//, '').replace(/\.js$/, '')]); }
    } catch { /* packaged build: no attribution */ }
  }
  let lo = 0, hi = MODMAP.length - 1, best = '?';
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (MODMAP[mid][0] <= line) { best = MODMAP[mid][1]; lo = mid + 1; } else hi = mid - 1; }
  return best;
}
function callerModule(skip = /events\.js|spikeprof/) {
  const st = String(new Error().stack || '').split(/\r?\n/);
  for (let k = 2; k < st.length; k++) {
    const m = /game\.js:(\d+):\d+/.exec(st[k]);
    if (!m) continue;
    const mod = moduleOfLine(parseInt(m[1], 10));
    if (!skip.test(mod) && mod !== 'core/events') return mod;
  }
  return '?';
}

function installBusProfiling() {
  // per-subscriber handler timing: h:<event>@<module that subscribed>
  const on = bus.on;
  bus.on = function (type, fn) {
    const mod = callerModule();
    const i = regSlot(`h:${type}@${mod}`);
    const w = ALLOC ? function (p) { const t0 = now(), h0 = heapNow(); try { return fn(p); } finally { regAdd(i, now() - t0); allocAdd(i, h0); } }
      : function (p) { const t0 = now(); try { return fn(p); } finally { regAdd(i, now() - t0); } };
    return on.call(this, type, w);
  };
  // per-event inclusive time: ev:<event>
  const emit = bus.emit, labels = new Map();
  bus.emit = function (type, payload) {
    let i = labels.get(type);
    if (i === undefined) { i = regSlot('ev:' + type); labels.set(type, i); }
    const t0 = now();
    const h0 = ALLOC ? heapNow() : 0;
    try { return emit.call(this, type, payload); } finally { regAdd(i, now() - t0); if (ALLOC) allocAdd(i, h0); }
  };
}
try { if (args().spikeProf) installBusProfiling(); } catch { /* env not ready */ }

// FIX-PERF3 --progCheck: three.js re-runs getProgram() (getParameters + program cache key string) for a material whose
// version changed or when the lights state changed; Material.customProgramCacheKey() is called exactly then. Count it.
const PROGCHK = { on: false, calls: new Map(), frames: 0, total: 0 };
try {
  if (args().progCheck) {
    PROGCHK.on = true;
    const orig = THREE.Material.prototype.customProgramCacheKey;
    THREE.Material.prototype.customProgramCacheKey = function () {
      const k = `${this.type}${this.name ? '(' + this.name + ')' : ''}#${this.id}`;
      PROGCHK.calls.set(k, (PROGCHK.calls.get(k) || 0) + 1); PROGCHK.total++;
      return orig.call(this);
    };
  }
} catch { /* env not ready */ }

export class SpikeProfiler {
  constructor(game) {
    const a = args();
    this.game = game;
    this.thr = parseFloat(a.spikeMs) || 25;
    this.warm = a.profWarm !== undefined ? parseFloat(a.profWarm) : 4;
    this.every = a.profEvery ? parseFloat(a.profEvery) : 0;
    this.names = REG.names;
    this.index = REG.index;
    this.vals = REG.vals;
    this.counts = REG.counts;
    this.spikeTot = new Float64Array(MAX_SLOTS);   // summed over spike frames (for "top causes")
    this.sumAll = new Float64Array(MAX_SLOTS); this.maxAll = new Float64Array(MAX_SLOTS); this.cntAll = new Float64Array(MAX_SLOTS); // over all recorded frames
    this.rapBins = new Float64Array(RAP_EDGES.length * 2);
    this.gaps = []; this.works = [];
    this.spikes = 0; this.spikeLog = [];
    this.loadedAt = null; this.t = 0;
    this.prevBegin = 0; this.prevWork = 0; this.frameNo = 0;
    this.knownPrograms = new Set();
    this.heapPrev = 0;
    this.newProgFrames = 0;
    this._wrapLoop();
    bus.on('game:event-loaded', ({ mode }) => {
      this.loadedAt = this.t; this.mode = mode;
      this.mot = null; this.wake = null;
      if (this.propEv) { for (const k in this.propEv) this.propEv[k] = 0; this._firstSeen.clear(); this._firstLog.length = 0; this._firstNow = null; this._firstPend = null; }
      this.gaps.length = 0; this.works.length = 0; if (this.sims) this.sims.length = 0; if (this.simProp) this.simProp.length = 0; if (this.simNoProp) this.simNoProp.length = 0; if (this.outProp) this.outProp.length = 0; if (this.outNoProp) this.outNoProp.length = 0; this.spikes = 0; this.spikeLog.length = 0; this.spikeTot.fill(0); this.sumAll.fill(0); this.maxAll.fill(0); this.cntAll.fill(0); this.rapBins.fill(0); REG.alloc.fill(0); PROGCHK.calls.clear(); PROGCHK.frames = 0; PROGCHK.total = 0; this.recMs = 0; this.allocB = 0; this.gcN = 0; this.gcFreed = 0; this.gcWorst = 0;
      this.newProgFrames = 0; this.cal.length = 0;
      try { this._instrumentScene(mode); } catch (e) { console.error('[prof] instrument failed', e); }
      if (args().forceSinglePass) { // A/B experiment: transparent DoubleSide materials re-run getProgram twice per object per frame
        let n = 0; const seen = new Set();
        this.game.renderer.scene?.traverse((o) => { const m = o.material; if (m && !Array.isArray(m) && m.transparent && m.side === THREE.DoubleSide && !seen.has(m)) { seen.add(m); m.forceSinglePass = true; n++; } });
        console.log(`[prof] forceSinglePass on ${n} transparent DoubleSide materials`);
      }
      console.log(`[prof] event loaded at t=${this.t.toFixed(2)}s, programs=${this._programs().length}`);
      if (args().audioBench) setTimeout(() => this.audioBench(), 3000);
      if (args().sleepStats) {
        // --sleepStats: every 2 s, how many debris boxes / items / props / other bodies are awake (Rapier cost driver)
        clearInterval(this._sleepIv);
        this._sleepIv = setInterval(() => {
          try {
            const c = this.game.ctx, d = c.debris; let dA = 0, dN = 0, iA = 0, slow = 0;
            for (const i of d.live) { const b = d.boxes[i].body; if (!b) continue; dN++; if (!b.isSleeping()) { dA++; const v = b.linvel(), w = b.angvel(); if (Math.hypot(v.x, v.y, v.z) < 0.3 && Math.hypot(w.x, w.y, w.z) < 0.6) slow++; } }
            for (const it of d.items) if (!it.body.isSleeping()) iA++;
            let all = 0, dis = 0; c.physics.world.bodies.forEach((b) => { if (!b.isEnabled()) dis++; else if (b.isDynamic() && !b.isSleeping()) all++; });
            // FIX-HITCH2: what are the awake debris doing? speed / age histogram
            const sp = [0, 0, 0, 0, 0], ag = [0, 0, 0, 0, 0];
            let ylo = 1e9, yhi = -1e9, fast = '';
            for (const i of d.live) { const bx = d.boxes[i]; const b = bx.body; if (!b || b.isSleeping()) continue; const v = b.linvel(); const s = Math.hypot(v.x, v.y, v.z); sp[s < 0.3 ? 0 : s < 1 ? 1 : s < 3 ? 2 : s < 10 ? 3 : 4]++; const a = bx.age; ag[a < 1 ? 0 : a < 2 ? 1 : a < 4 ? 2 : a < 8 ? 3 : 4]++; const t = b.translation(); ylo = Math.min(ylo, t.y); yhi = Math.max(yhi, t.y); if (s > 10 && fast.length < 200) fast += ` (${t.x.toFixed(0)},${t.y.toFixed(1)},${t.z.toFixed(0)} v=${v.x.toFixed(0)},${v.y.toFixed(0)},${v.z.toFixed(0)})`; }
            console.log(`[sleep] t=${this.rel().toFixed(1)} debrisBoxes awake ${dA}/${dN} (slow-but-awake ${slow}) speed[<.3,<1,<3,<10,10+]=${sp.join('/')} age[<1,<2,<4,<8,8+]=${ag.join('/')} y=${ylo.toFixed(1)}..${yhi.toFixed(1)} items awake ${iA}/${d.items.length} props awake ${this.game.mode?.track?.props?.active?.length ?? '-'} allAwake ${all} disabled ${dis}${fast ? ' fast:' + fast : ''}`);
          } catch (e) { console.warn('[sleep]', e); }
        }, 2000);
      }
    });
    this._observeLoAF();
    this._snapPrograms(true);
    // CPU contention probe: a fixed JS workload timed twice a second (other processes on the PC inflate it). The summary
    // prints its median so runs on a busy machine can be told apart from real regressions.
    this.cal = [];
    setInterval(() => {
      if (this.loadedAt === null) return;
      const t0 = now(); let x = 0;
      for (let i = 0; i < 200000; i++) x += Math.sqrt(i * 1.0001);
      this.cal.push(now() - t0 + (x < 0 ? 1 : 0));
    }, 500);
    for (const ev of ['explosion', 'car:explode', 'car:wrecked', 'driver:ejected', 'mode:go']) {
      bus.on(ev, (e) => { if (this.loadedAt !== null) console.log(`[ev] t=${this.rel().toFixed(2)} ${ev}${e?.source ? ' src=' + (typeof e.source === 'string' ? e.source : e.source.name || 'car') : ''}${e?.car?.name ? ' car=' + e.car.name : ''}`); });
    }
    // FIX-PERF3: prop event counts + the frame cost of the FIRST hit / break of every prop type (first-use costs)
    this.propEv = { hit: 0, broken: 0, hitCar: 0, brokenCar: 0, frames: 0 };
    this._firstSeen = new Set(); this._firstNow = null; this._firstLog = []; this._firstPend = null; this._propEvFrame = 0;
    const onProp = (what) => (e) => {
      if (this.loadedAt === null) return;
      this.propEv[what]++; if (e?.car) this.propEv[what + 'Car']++;
      if (e?.car && e.car === this.game.mode?.localCar) {
        this._localPropT = this.t;
        // --hitShots=N: screenshots 0.1 / 0.35 / 0.7 s after the first prop event of the local car at each of N stations
        const nShots = parseInt(args().hitShots, 10) || 0, dbg = this.game.debug;
        if (nShots && dbg && (this._hitShotN || 0) < nShots && this.t - (this._hitShotT ?? -9) > 1.5) {
          this._hitShotT = this.t; const k = this._hitShotN = (this._hitShotN || 0) + 1;
          const pre = args().shotPrefix || 'scratch/hit';
          for (const d of [0.1, 0.35, 0.7]) dbg.pendingShots.push({ at: dbg.t + d, path: `${pre}_${k}_${e.kind}_${d}.png` });
        }
      }
      this._propEvFrame++;
      const key = what + ':' + (e?.kind || '?');
      if (!this._firstSeen.has(key)) { this._firstSeen.add(key); (this._firstNow ||= []).push(key); }
    };
    bus.on('prop:hit', onProp('hit'));
    bus.on('prop:broken', onProp('broken'));
    // --propTest without --crashTest: the profiler drives the gauntlet (Game.js only creates CrashTest for --crashTest)
    if (a.propTest && !a.crashTest && !game.crashTest) {
      const ct = new CrashTest(game);
      game.crashTest = ct;
      const upd = game.update;
      game.update = (dt, scaledDt) => { upd.call(game, dt, scaledDt); try { ct.update(); } catch (e) { console.error(e); } };
    }
  }

  /** seconds since the event loaded */
  rel() { return this.t - (this.loadedAt || 0); }

  /** FIX-PERF3: one physics step of the local car moved `ratio` x |v|*dt (1 = free motion, < 1 = clamped by CCD). */
  _motion(ratio) {
    const M = this.mot || (this.mot = { steps: 0, c90: 0, c75: 0, c50: 0, nearProp: 0, min: 1, nearMin: 1 });
    if (this.t - this.loadedAt <= this.warm) return;
    M.steps++;
    const near = this.t - (this._localPropT ?? -9) < 0.15;
    if (ratio < 0.9) { M.c90++; if (near) M.nearProp++; }
    if (ratio < 0.75) M.c75++;
    if (ratio < 0.5) M.c50++;
    if (ratio < M.min) M.min = ratio;
    if (near && ratio < M.nearMin) M.nearMin = ratio;
  }

  // ------------------------------------------------------------------ slots
  slot(name) { return regSlot(name); }
  addI(i, ms) { regAdd(i, ms); }

  /** Replace obj[key] by a timed wrapper (fixed arity: no per-call allocation). */
  wrap(obj, key, label) {
    if (!obj) return;
    const orig = obj[key];
    if (typeof orig !== 'function' || orig.__prof) return;
    const self = this, i = this.slot(label);
    const w = function (a, b, c, d, e) {
      const t0 = now(), h0 = ALLOC ? heapNow() : 0;
      try { return orig.call(this, a, b, c, d, e); } finally { self.addI(i, now() - t0); if (ALLOC) allocAdd(i, h0); }
    };
    w.__prof = true;
    obj[key] = w;
  }

  _wrapLoop() {
    const g = this.game, loop = g.loop;
    const tick = loop._tick;
    loop._tick = (t) => { this._begin(); try { tick.call(loop, t); } finally { this._end(); } };
    // top-level stages: wrap the Game's own handlers (loop handlers look them up on `this` each call)
    this.wrap(g, 'fixedUpdate', 'F.total');
    this.wrap(g, 'update', 'U.total');
    this.wrap(g, 'render', 'R.total');
    this.wrap(g.session, 'update', 'U.session');
    this.wrap(g.audio, 'update', 'U.audio');
    if (g.audio && typeof g.audio.play === 'function') {
      const ap = g.audio.play, labels = new Map(), tot = this.slot('audio.play');
      const traceSound = args().traceSound; let traced = 0;
      g.audio.play = function (name, opts) {
        let i = labels.get(name);
        if (i === undefined) { i = regSlot('play:' + name); labels.set(name, i); }
        if (traceSound === name && traced++ < 6) console.log(`[prof] play ${name} from ${new Error().stack.split(/\r?\n/).slice(2, 6).map((l) => { const m = /game\.js:(\d+)/.exec(l); return m ? moduleOfLine(+m[1]) + ':' + m[1] : l.trim(); }).join(' < ')}`);
        const t0 = now();
        try { return ap.call(this, name, opts); } finally { const d = now() - t0; regAdd(i, d); regAdd(tot, d); }
      };
    }
    this.wrap(g.ui, 'update', 'U.ui');
    // FIX-HITCH2: what inside U.ui (HUD state from the mode, HUD DOM update, trick popup)
    if (g.ui?.hud) { this.wrap(g.ui.hud, 'update', 'U.hud'); this.wrap(g.ui.hud, '_setTrickNames', 'ui.trickNames'); this.wrap(g.ui.hud, 'message', 'ui.message'); }
    this.wrap(g.cameraRig, 'update', 'U.camera');
    this.wrap(g.renderer, 'render', 'R.render');
    if (args().spikeFinish) {
      // --spikeFinish: block on gl.finish() after each render so R.gpu = GPU time of the frame (changes pipelining!)
      const rr = g.renderer, rend = rr.render, gi = this.slot('R.gpu');
      rr.render = function (dt) { rend.call(this, dt); const t0 = now(); try { rr.renderer.getContext().finish(); } catch {} regAdd(gi, now() - t0); };
    }
    this.wrap(g.debug, 'update', 'U.debug');
    this.wrap(g.debug, 'afterRender', 'R.shot');
  }

  _instrumentScene(mode) {
    const g = this.game, ctx = g.ctx || mode.ctx;
    if (!ctx) return;
    this.wrap(mode, 'fixedUpdate', 'F.mode');
    this.wrap(mode, 'postPhysics', 'F.post');
    this.wrap(mode, 'update', 'U.mode');
    this.wrap(mode, 'getHudState', 'U.hudState');
    // FIX-PERF3: does the local car advance by |v|*dt every physics step? Full CCD clamps the chassis against a light prop
    // it touches before the smack makes the prop car-transparent: the speedo doesn't drop, but the car visibly hitches.
    try {
      const ph = ctx.physics, stepFn = ph.step, self = this;
      if (typeof stepFn === 'function' && !stepFn.__mot) {
        const f = function (dt) {
          const car = mode.localCar, b = car && car.body;
          let x0 = 0, y0 = 0, z0 = 0;
          if (b) { try { const t = b.translation(); x0 = t.x; y0 = t.y; z0 = t.z; } catch {} }
          const r = stepFn.call(this, dt);
          if (b && self.loadedAt !== null) {
            try {
              const t = b.translation(), v = b.linvel(), sp = Math.hypot(v.x, v.y, v.z);
              if (sp > 12) {
                const ratio = Math.hypot(t.x - x0, t.y - y0, t.z - z0) / (sp * dt);
                self._motion(ratio);
                if (ratio < 0.6 && args().motionLog && (self._motLogN = (self._motLogN || 0) + 1) <= 40) {
                  // what is the chassis touching?
                  const touch = [], pt = mode.track?.props;
                  try {
                    for (let k = 0; k < b.numColliders(); k++) ph.world.contactPairsWith(b.collider(k), (c2) => {
                      const u = ph.userData.get(c2.handle), p = u && u.kind === 'prop' ? u.ref : null;
                      touch.push(p ? `${p.kind}${p.light ? '' : '(H)'}${p.popped ? ' popped' : ''}${p.ghost ? ' ghost' : ''} smack-${pt ? (pt.time - (p.poppedT ?? -99)).toFixed(2) : '?'}s` : (u ? u.kind : '?'));
                    });
                  } catch {}
                  console.log(`[motion] t=${self.rel().toFixed(2)} ratio=${ratio.toFixed(2)} v=${(sp * 3.6).toFixed(0)} km/h touching [${touch.join(', ')}]`);
                }
              }
            } catch {}
          }
          return r;
        };
        f.__mot = true; ph.step = f;
      }
    } catch {}
    this.wrap(ctx.physics, 'step', 'F.physics');
    this.wrap(ctx.physics.world, 'step', 'F.rapier');
    this.wrap(ctx.debris, 'fixedUpdate', 'F.debris');
    this.wrap(ctx.debris, 'update', 'U.debris');
    this.wrap(ctx.debris, 'spawn', 'debris.spawn');
    this.wrap(ctx.debris, 'spawnBox', 'debris.spawnBox');
    this.wrap(ctx.debris, 'blast', 'debris.blast');
    this.wrap(ctx.fx, 'update', 'U.fx');
    this.wrap(ctx.fx, 'explosion', 'fx.explosion');
    this.wrap(ctx.fx, '_onImpact', 'fx.impact');
    this.wrap(ctx.fx, '_onPropBroken', 'fx.propBroken');
    this.wrap(ctx.fx, 'debrisBurst', 'fx.debrisBurst');
    this.wrap(ctx.physics, 'removeBody', 'phys.removeBody');
    this.wrap(ctx.physics, 'raycast', 'phys.raycast');
    // Car.js swept-body prop query (incl. the carHit callbacks); 8 arguments, so not the 5-argument wrap()
    try {
      const w = ctx.physics.world, orig = w.intersectionsWithShape, si = this.slot('car.sweep');
      if (typeof orig === 'function' && !orig.__prof) {
        const f = function (a, b, c, d, e, f6, g, h) { const t0 = now(); try { return orig.call(this, a, b, c, d, e, f6, g, h); } finally { regAdd(si, now() - t0); } };
        f.__prof = true; w.intersectionsWithShape = f;
      }
    } catch {}
    if (g.renderer.post) this.wrap(g.renderer.post, 'render', 'R.post');
    if (mode.scoring) this.wrap(mode.scoring, 'fixedUpdate', 'F.scoring');
    const tr = mode.track;
    if (tr) {
      this.wrap(tr, 'update', 'U.track');
      this.wrap(tr, 'fixedUpdate', 'F.track');
      if (tr.props) {
        this.wrap(tr.props, 'update', 'U.props');
        this.wrap(tr.props, '_break', 'props.break');
        this.wrap(tr.props, '_onExplosion', 'props.blast');
        // FIX-PERF3: the hit path of ordinary props
        this.wrap(tr.props, 'fixedUpdate', 'F.props');
        this.wrap(tr.props, 'carHit', 'props.carHit');
        this.wrap(tr.props, '_onContact', 'props.contact');
        this.wrap(tr.props, '_unpinCars', 'props.unpin');
        this.wrap(tr.props, '_separate', 'props.sep');
        this.wrap(tr.props, '_ghost', 'props.ghost');
        this.wrap(tr.props, '_carSmack', 'props.smack');
        if (args().motionLog) {
          const ps = tr.props, sm = ps._carSmack;
          ps._carSmack = function (p, car, imp) {
            const was = p && p.popped, r = sm.call(this, p, car, imp);
            if (p && !was && p.popped && !p.ghost && car === mode.localCar) { const v = car.velocity; console.log(`[smack] ${p.kind} popped WITHOUT ghost: car v=${v ? Math.hypot(v.x, v.z).toFixed(1) : '?'} m/s imp=${imp}`); }
            return r;
          };
        }
      }
      if (tr.life) this.wrap(tr.life, 'update', 'U.life');
      if (tr.environment) this.wrap(tr.environment, 'update', 'U.env');
    }
    for (const car of mode.cars?.values?.() || []) this._instrumentCar(car);
    for (const ai of mode.ais?.values?.() || []) this.wrap(ai, 'fixedUpdate', 'F.ai');
  }

  _instrumentCar(car) {
    if (!car || car.__prof) return;
    car.__prof = true;
    this.wrap(car, 'fixedUpdate', 'F.cars');
    this.wrap(car, 'postPhysics', 'F.carsPost');
    this.wrap(car, 'update', 'U.cars');
    this.wrap(car, '_dent', 'car.dent');
    this.wrap(car, '_detachPart', 'car.detach');
    this.wrap(car, '_shatter', 'car.shatter');
    this.wrap(car, 'ejectDriver', 'car.eject');
    this.wrap(car, '_onExplosion', 'car.blast');
    const md = car.model;
    if (md) {
      this.wrap(md, 'update', 'U.carModel');
      this.wrap(md, '_flushNormals', 'carModel.normals');
      this.wrap(md, 'setDamageLevel', 'carModel.wear');
    }
  }

  _programs() { try { return this.game.renderer.renderer.info.programs || []; } catch { return []; } }

  /** Returns names of programs created since the last call ("<material type> @ <object path>" when it can be found). */
  _snapPrograms(init = false) {
    const list = this._programs();
    if (list.length === this.knownPrograms.size && !init) return null;
    let fresh = null;
    const cur = new Set();
    for (const p of list) {
      cur.add(p);
      if (!this.knownPrograms.has(p) && !init) (fresh ||= []).push(p);
    }
    this.knownPrograms = cur;
    if (!fresh) return null;
    // find which scene material uses each new program
    const who = new Map();
    try {
      const props = this.game.renderer.renderer.properties;
      const set = new Set(fresh);
      this.game.renderer.scene?.traverse((o) => {
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of mats) {
          const mp = props.get(m);
          const prog = mp && mp.currentProgram;
          if (prog && set.has(prog) && !who.has(prog)) {
            let path = o.name || o.type, q = o.parent, n = 0;
            while (q && n++ < 3) { if (q.name) path += '<' + q.name; q = q.parent; }
            who.set(prog, `${m.type}${m.name ? '(' + m.name + ')' : ''}@${path}${o.isInstancedMesh ? '[inst]' : ''}`);
          }
        }
      });
    } catch { /* best effort */ }
    return fresh.map((p) => who.get(p) || (p.name || p.type || '?') + (/Depth|Distance/.test(p.name || '') ? '(shadow)' : ''));
  }

  // ------------------------------------------------------------------ frame bookkeeping
  _begin() {
    const t = now();
    this.gap = this.prevBegin ? t - this.prevBegin : 16.7;
    this.prevBegin = t;
    this.t0 = t;
    this.vals.fill(0); this.counts.fill(0);
    const info = this.game.renderer?.renderer?.info;
    this.geo0 = info ? info.memory.geometries : 0; this.tex0 = info ? info.memory.textures : 0;
  }

  _end() {
    const t1 = now();
    const work = t1 - this.t0;
    this.frameNo++;
    this.t += this.gap / 1000;
    // late-instrument things created after load (blood system, newly spawned cars / AIs)
    const m = this.game.mode;
    if (m && m === this.mode && (this.frameNo & 31) === 0) {
      if (m.blood && !m.blood.__prof) {
        m.blood.__prof = true; this.wrap(m.blood, 'update', 'U.blood'); this.wrap(m.blood, 'fixedUpdate', 'F.blood');
        // FIX-HITCH2: ragdoll spawn / freeze costs
        this.wrap(m.blood, '_hitWalker', 'blood.hit'); this.wrap(m.blood, '_spawnRag', 'blood.spawnRag'); this.wrap(m.blood, '_freeze', 'blood.freeze'); this.wrap(m.blood, '_bakeCorpse', 'blood.bake');
      }
      for (const car of m.cars?.values?.() || []) this._instrumentCar(car);
    }
    const info = this.game.renderer?.renderer?.info;
    const newProgs = this._snapPrograms();
    const dGeo = info ? info.memory.geometries - this.geo0 : 0, dTex = info ? info.memory.textures - this.tex0 : 0;
    let heap = 0, dHeap = 0;
    if (performance.memory) { heap = performance.memory.usedJSHeapSize; dHeap = this.heapPrev ? heap - this.heapPrev : 0; this.heapPrev = heap; }
    const recording = this.loadedAt !== null && this.t - this.loadedAt > this.warm && this.game.mode && !this.game.paused;
    if (recording) {
      this.gaps.push(this.gap); this.works.push(work);
      // FIX-HITCH2: CPU-side work without the render call (the GPU is shared with other apps on the test PC, which
      // inflates R.* by 2-4x in some frames): the A/B metric for simulation-side hitches
      const rt = this.index.get('R.total');
      const sim = work - (rt !== undefined ? this.vals[rt] : 0);
      (this.sims || (this.sims = [])).push(sim);
      // FIX-PERF3: SIM of frames with prop events (hit / break) vs the frames without: the per-hit cost, robust to load
      if (this._propEvFrame) (this.simProp || (this.simProp = [])).push(sim); else (this.simNoProp || (this.simNoProp = [])).push(sim);
      // ...and the time outside our tick (style/layout/paint of HUD changes, compositor, GPU) of the frame AFTER a prop-event
      // frame vs the others
      const outsideNow = this.gap - this.prevWork;
      if (this._prevPropFrame) (this.outProp || (this.outProp = [])).push(outsideNow); else (this.outNoProp || (this.outNoProp = [])).push(outsideNow);
      this._prevPropFrame = this._propEvFrame > 0;
      for (let i = 0; i < this.names.length; i++) { const v = this.vals[i]; this.sumAll[i] += v; this.cntAll[i] += this.counts[i]; if (v > this.maxAll[i]) this.maxAll[i] = v; }
      if (newProgs) this.newProgFrames++;
      // FIX-PERF3: JS heap: allocation (sum of per-frame growth) and GC drops (performance.memory; run electron with
      // --enable-precise-memory-info for exact numbers)
      this.recMs = (this.recMs || 0) + this.gap; if (PROGCHK.on) PROGCHK.frames++;
      if (dHeap > 0) this.allocB = (this.allocB || 0) + dHeap;
      else if (dHeap < -262144) { this.gcN = (this.gcN || 0) + 1; this.gcFreed = (this.gcFreed || 0) - dHeap; this.gcWorst = Math.max(this.gcWorst || 0, work); }
      // Rapier cost per step vs live debris pieces (robust A/B metric under machine noise)
      const ri = this.index.get('F.rapier');
      if (ri !== undefined && this.counts[ri]) {
        let dc = 0; try { dc = this.game.ctx.debris.count; } catch {}
        let b = 0; while (b < RAP_EDGES.length - 1 && dc >= RAP_EDGES[b + 1]) b++;
        this.rapBins[b * 2] += this.vals[ri] / this.counts[ri]; this.rapBins[b * 2 + 1]++;
      }
    }
    // FIX-PERF3: first hit / break of a prop type: this frame's work + gap and the NEXT frame's gap (GPU side lands there)
    if (this._firstPend) { const f = this._firstPend; this._firstPend = null; f.nextGap = this.gap; this._firstLog.push(f); }
    if (this._firstNow) {
      const rt = this.index.get('R.total');
      this._firstPend = { t: this.rel(), keys: this._firstNow, work, gap: this.gap, sim: work - (rt !== undefined ? this.vals[rt] : 0), nextGap: 0, newProgs: newProgs ? newProgs.length : 0 };
      this._firstNow = null;
    }
    if (this._propEvFrame) { if (recording) this.propEv.frames++; this._propEvFrame = 0; }
    // FIX-PERF3 --wakeCheck: props whose body is awake (moving) but that the PropSystem has not picked up yet, i.e. whose
    // instance still shows the old pose (woken by another prop / debris / a ragdoll). Costs a WASM call per prop per frame.
    if (recording && args().wakeCheck) {
      try {
        const ps = this.game.mode?.track?.props; let n = 0;
        if (ps) for (const p of ps.props) if (!p.awake && !p.broken && p.body && !p.body.isSleeping()) n++;
        const W = this.wake || (this.wake = { frames: 0, lagFrames: 0, propFrames: 0, max: 0 });
        W.frames++; if (n) { W.lagFrames++; W.propFrames += n; if (n > W.max) W.max = n; }
      } catch {}
    }
    const outside = this.gap - this.prevWork; // time between ticks not spent in our own previous tick
    const isSpike = work > this.thr || (this.gap > this.thr && outside > this.thr * 0.6) || (newProgs && work > 8);
    if (isSpike && this.loadedAt !== null) {
      const parts = [];
      for (let i = 0; i < this.names.length; i++) {
        const v = this.vals[i];
        if (recording && work > this.thr) this.spikeTot[i] += v;
        if (v >= 0.5) parts.push([this.names[i], v, this.counts[i]]);
      }
      parts.sort((x, y) => y[1] - x[1]);
      const brk = parts.slice(0, 14).map(([n, v, c]) => `${n}=${v.toFixed(1)}${c > 1 ? 'x' + c : ''}`).join(' ');
      const extra = (newProgs ? ` NEWPROG+${newProgs.length}[${newProgs.join(',')}]` : '') + (dGeo ? ` geo${dGeo > 0 ? '+' : ''}${dGeo}` : '') + (dTex ? ` tex${dTex > 0 ? '+' : ''}${dTex}` : '')
        + (Math.abs(dHeap) > 1.5e6 ? ` heap${dHeap > 0 ? '+' : ''}${(dHeap / 1048576).toFixed(1)}MB` : '');
      let world = '';
      try {
        const c = this.game.ctx, m = this.game.mode;
        world = ` bodies=${c.physics.world.bodies.len()} debris=${c.debris.count} awakeProps=${m?.track?.props?.active?.length ?? '-'}`;
        const ri = this.index.get('F.rapier');
        if (ri !== undefined && this.counts[ri] && this.vals[ri] / this.counts[ri] > 5) {
          // expensive physics step: what is awake?
          let awake = 0, ccd = 0, kin = 0;
          c.physics.world.bodies.forEach((b) => { if (!b.isSleeping() && b.isDynamic()) { awake++; if (b.isCcdEnabled()) ccd++; } else if (b.isKinematic()) kin++; });
          let joints = 0; try { joints = c.physics.world.impulseJoints.len(); } catch {}
          world += ` awake=${awake} ccdAwake=${ccd} joints=${joints} rags=${m?.blood?.rags?.length ?? '-'}`;
        }
      } catch {}
      const line = `[spike] t=${(this.t - (this.loadedAt || 0)).toFixed(2)} gap=${this.gap.toFixed(1)} work=${work.toFixed(1)} outside=${outside.toFixed(1)}${recording ? '' : ' (warmup)'}${extra}${world} | ${brk}`;
      console.log(line);
      if (recording && work > this.thr) this.spikes++;
    }
    this.prevWork = work;
    const dbg = this.game.debug;
    if (!this._summarized && dbg && dbg.exitAt !== undefined && dbg.t >= dbg.exitAt - 0.3) { this._summarized = true; this.summary(); }
    if (this.every && this.loadedAt !== null) {
      this._everyAcc = (this._everyAcc || 0) + this.gap / 1000;
      if (this._everyAcc > this.every) { this._everyAcc = 0; this.summary(); }
    }
  }

  summary() {
    const pct = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
    const g = this.gaps, w = this.works;
    const over = (arr, x) => arr.reduce((n, v) => n + (v > x ? 1 : 0), 0);
    const calMed = pct(this.cal, 0.5);
    console.log(`[prof] SUMMARY cpuCal=${calMed.toFixed(2)}ms frames=${g.length} gap p50=${pct(g, 0.5).toFixed(1)} p95=${pct(g, 0.95).toFixed(1)} p99=${pct(g, 0.99).toFixed(1)} max=${pct(g, 1).toFixed(1)} | >25ms:${over(g, 25)} >33ms:${over(g, 33)} >50ms:${over(g, 50)} | work p50=${pct(w, 0.5).toFixed(1)} p99=${pct(w, 0.99).toFixed(1)} max=${pct(w, 1).toFixed(1)} | newProgFrames=${this.newProgFrames} programs=${this._programs().length}`);
    const s = this.sims || [];
    console.log(`[prof] SIM (work - render) p50=${pct(s, 0.5).toFixed(1)} p95=${pct(s, 0.95).toFixed(1)} p99=${pct(s, 0.99).toFixed(1)} max=${pct(s, 1).toFixed(1)} | >10ms:${over(s, 10)} >16ms:${over(s, 16)} >25ms:${over(s, 25)}`);
    try { const d = this.game.ctx?.debris; if (d?.stats) console.log(`[prof] debris live=${d.live.length} rubble=${d.rubble?.length} stats=${JSON.stringify(d.stats)}`); } catch {}
    const rb = this.rapBins;
    console.log('[prof] rapier ms/step by live debris: ' + RAP_EDGES.map((e, b) => `${e}${b === RAP_EDGES.length - 1 ? '+' : '-' + (RAP_EDGES[b + 1] - 1)}:${rb[b * 2 + 1] ? (rb[b * 2] / rb[b * 2 + 1]).toFixed(2) : '-'}(${rb[b * 2 + 1]})`).join(' '));
    if (ALLOC && this.recMs) {
      const L = []; for (let i = 0; i < this.names.length; i++) if (REG.alloc[i] > 0) L.push([this.names[i], REG.alloc[i]]);
      L.sort((x, y) => y[1] - x[1]);
      console.log('[prof] alloc MB/s by label (inclusive, whole run): ' + L.slice(0, 40).map(([n, v]) => `${n}=${(v / 1048576 / (this.recMs / 1000)).toFixed(2)}`).join(' '));
    }
    if (PROGCHK.on) {
      // which objects share the most re-evaluated materials (instanced + non-instanced, skinned, vertex colours...)
      const top = [...PROGCHK.calls].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => +k.split('#')[1]);
      const who = new Map(top.map((id) => [id, []]));
      const desc = (o) => `${o.name || o.type}${o.isInstancedMesh ? '[inst' + (o.instanceColor ? '+col' : '') + ']' : ''}${o.isSkinnedMesh ? '[skin]' : ''}${o.geometry?.attributes?.color ? '[vcol]' : ''}${o.castShadow ? '' : '[noshadow]'}${o.parent?.name ? '<' + o.parent.name : ''}`;
      try { this.game.renderer.scene?.traverse((o) => { const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []; for (const m of ms) { const L = who.get(m.id); if (L && L.length < 60) L.push(desc(o)); } }); } catch {}
      for (const [id, L] of who) { const uniq = [...new Set(L)]; console.log(`[prof] material #${id} used by ${L.length}${L.length >= 60 ? '+' : ''} objects: ${uniq.slice(0, 30).join(', ')}`); }
    }
    if (PROGCHK.on) console.log(`[prof] getProgram re-evaluations: ${(PROGCHK.total / Math.max(1, PROGCHK.frames)).toFixed(1)} per frame (${PROGCHK.calls.size} materials): ` + [...PROGCHK.calls].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${k}=${v}`).join(' '));
    if (this.recMs) console.log(`[prof] heap: alloc ~${((this.allocB || 0) / 1048576 / (this.recMs / 1000)).toFixed(2)} MB/s, GC drops ${this.gcN || 0} (freed ${((this.gcFreed || 0) / 1048576).toFixed(1)} MB, worst work in a GC frame ${(this.gcWorst || 0).toFixed(1)} ms)`);
    const tops = [];
    for (let i = 0; i < this.names.length; i++) if (this.spikeTot[i] > 1) tops.push([this.names[i], this.spikeTot[i]]);
    tops.sort((x, y) => y[1] - x[1]);
    if (tops.length) console.log('[prof] spike time by label (ms, summed over work spikes): ' + tops.slice(0, 18).map(([n, v]) => `${n}=${v.toFixed(0)}`).join(' '));
    const avg = [];
    for (let i = 0; i < this.names.length; i++) if (g.length && this.sumAll[i] / g.length > 0.05) avg.push([this.names[i], this.sumAll[i] / g.length, this.maxAll[i]]);
    avg.sort((x, y) => y[1] - x[1]);
    console.log('[prof] avg ms/frame (max): ' + avg.slice(0, 26).map(([n, v, mx]) => `${n}=${v.toFixed(2)}(${mx.toFixed(0)})`).join(' '));
    // event-ish labels: total ms over the run, calls, worst single frame
    const ev = [];
    for (let i = 0; i < this.names.length; i++) {
      const n = this.names[i];
      if (/^(h:|play:|ev:|props\.|car\.|debris\.|fx\.|carModel\.|audio\.|blood\.|ui\.|phys\.)/.test(n) && this.sumAll[i] > 1) ev.push([n, this.sumAll[i], this.cntAll[i], this.maxAll[i]]);
    }
    ev.sort((x, y) => y[1] - x[1]);
    console.log('[prof] handlers total ms/calls/maxFrame: ' + ev.slice(0, 60).map(([n, v, c, mx]) => `${n}=${v.toFixed(0)}/${c}/${mx.toFixed(1)}`).join(' '));
    // FIX-PERF3: prop events + first-use frames
    if (this.propEv) {
      const P = this.propEv;
      console.log(`[prof] props: hit=${P.hit} (by car ${P.hitCar}) broken=${P.broken} (by car ${P.brokenCar}) framesWithPropEvents=${P.frames} collisionStartEvents=${this.game.mode?.track?.props?.runStats?.collide ?? "-"}`);
      const sp = this.simProp || [], sn = this.simNoProp || [], avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
      console.log(`[prof] SIM prop-event frames (${sp.length}) avg=${avg(sp).toFixed(2)} p50=${pct(sp, 0.5).toFixed(1)} p95=${pct(sp, 0.95).toFixed(1)} max=${pct(sp, 1).toFixed(1)} | other frames (${sn.length}) avg=${avg(sn).toFixed(2)} p50=${pct(sn, 0.5).toFixed(1)} p95=${pct(sn, 0.95).toFixed(1)} max=${pct(sn, 1).toFixed(1)}`);
      const op = this.outProp || [], on = this.outNoProp || [];
      console.log(`[prof] outside-tick time of the frame after a prop-event frame (${op.length}) avg=${avg(op).toFixed(2)} p95=${pct(op, 0.95).toFixed(1)} max=${pct(op, 1).toFixed(1)} | other frames avg=${avg(on).toFixed(2)} p95=${pct(on, 0.95).toFixed(1)}`);
      const W = this.wake;
      if (W) console.log(`[prof] wake lag: ${W.lagFrames}/${W.frames} frames had moving props not yet synced (prop-frames ${W.propFrames}, max ${W.max} at once)`);
      const M = this.mot;
      if (M) console.log(`[prof] local car motion (steps > 12 m/s): ${M.steps}, moved < 0.9 v*dt: ${M.c90} (${M.nearProp} within 0.15 s of its prop hit), < 0.75: ${M.c75}, < 0.5: ${M.c50}, min ratio ${M.min.toFixed(2)} (near props ${M.nearMin.toFixed(2)})`);
      const F = this._firstLog;
      if (F.length) {
        const mw = Math.max(...F.map((f) => f.work)), mg = Math.max(...F.map((f) => Math.max(f.gap, f.nextGap))), ms = Math.max(...F.map((f) => f.sim));
        console.log(`[prof] first-use frames: ${F.length}, worst work=${mw.toFixed(1)} sim=${ms.toFixed(1)} gap(this/next)=${mg.toFixed(1)} newProgs=${F.reduce((a, f) => a + f.newProgs, 0)} | ` + F.map((f) => `t${f.t.toFixed(1)}[${f.keys.join(',')}] w${f.work.toFixed(1)}/s${f.sim.toFixed(1)}/g${f.gap.toFixed(0)}+${f.nextGap.toFixed(0)}`).join(' '));
      }
    }
  }

  /** --audioBench: cost of the Web Audio calls one audio.play() makes (main thread). */
  audioBench() {
    const ctx = this.game.audio?.ctx; if (!ctx) return;
    const N = 200, T = { gain: 0, panner: 0, biquad: 0, src: 0, connect: 0, start: 0, disconnect: 0 };
    const buf = ctx.createBuffer(1, 4410, ctx.sampleRate);
    const dest = this.game.audio.buses?.sfx || ctx.destination;
    const keep = [];
    for (let i = 0; i < N; i++) {
      let t = now();
      const g = ctx.createGain(); g.gain.value = 0.0001; T.gain += now() - t; t = now();
      const p = ctx.createPanner(); p.panningModel = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = 8; p.positionX.value = i; T.panner += now() - t; t = now();
      const b = ctx.createBiquadFilter(); b.type = 'lowpass'; b.frequency.value = 2000; T.biquad += now() - t; t = now();
      const s = ctx.createBufferSource(); s.buffer = buf; T.src += now() - t; t = now();
      s.connect(g); g.connect(b); b.connect(p); p.connect(dest); T.connect += now() - t; t = now();
      s.start(ctx.currentTime + 0.01); T.start += now() - t;
      keep.push([s, g, b, p]);
    }
    setTimeout(() => {
      const t = now();
      for (const [s, g, b, p] of keep) { try { s.stop(); } catch {} s.disconnect(); g.disconnect(); b.disconnect(); p.disconnect(); }
      T.disconnect = now() - t;
      console.log('[prof] audioBench per call (us): ' + Object.entries(T).map(([k, v]) => `${k}=${(v / N * 1000).toFixed(0)}`).join(' '));
    }, 500);
  }

  _observeLoAF() {
    try {
      if (!PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) return;
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (this.loadedAt === null) continue;
          const scr = (e.scripts || []).filter((s) => s.duration > 5).map((s) => `${s.invoker || s.name}:${s.duration.toFixed(0)}${s.forcedStyleAndLayoutDuration > 1 ? '(fsl' + s.forcedStyleAndLayoutDuration.toFixed(0) + ')' : ''}`).join(' ');
          const render = e.renderStart ? e.startTime + e.duration - e.renderStart : 0;
          const sl = e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0;
          console.log(`[loaf] t=${(this.t - this.loadedAt).toFixed(2)} dur=${e.duration.toFixed(0)} block=${(e.blockingDuration || 0).toFixed(0)} render=${render.toFixed(0)} styleLayout=${sl.toFixed(0)} scripts: ${scr}`);
        }
      });
      po.observe({ type: 'long-animation-frame', buffered: false });
    } catch (e) { console.warn('[prof] LoAF unavailable', e); }
  }
}

// ======================================================================================================================
// Scripted mayhem: deterministic-ish crash / explosion cycle for hitch hunting.
const _q = new THREE.Quaternion(), _fwd = new THREE.Vector3(0, 0, 1), _d = new THREE.Vector3(), _p = new THREE.Vector3();

export class CrashTest {
  constructor(game) {
    const a = args();
    this.game = game;
    this.period = typeof a.crashTest === 'string' ? parseFloat(a.crashTest) || 2.5 : 2.5;
    this.cycle = (a.crashOnly ? String(a.crashOnly).split(',') : ['barrels', 'wall', 'car', 'wreck']);
    if (a.propTest && !a.crashTest) { this.cycle = ['props']; this.period = typeof a.propTest === 'string' ? parseFloat(a.propTest) || 3 : 3; }
    this.step = 0; this.next = 0; this.usedProps = new Set(); this.propN = 0;
    bus.on('game:event-loaded', ({ mode }) => { this.mode = mode; this.next = 0; this.step = 0; this.propN = 0; this.usedProps.clear(); });
  }

  update() {
    const m = this.mode;
    if (!m || m !== this.game.mode || !m.started || !m.localCar || this.game.paused) return;
    // give the AI back the cars we launched (it would steer them away from the target)
    for (const [id, h] of this._held || []) if (m.elapsed >= h.until) { m.ais.set(id, h.ai); this._held.delete(id); }
    if (!this.next) { this.next = m.elapsed + 1.5; return; }
    if (m.elapsed < this.next) return;
    this.next = m.elapsed + this.period;
    const kind = this.cycle[this.step++ % this.cycle.length];
    if (this.game.spikeProf) console.log(`[crash] t=${this.game.spikeProf.rel().toFixed(2)} action ${kind}`);
    try { this[kind]?.(m); } catch (e) { console.error("[crash] action failed", kind, e); }
  }

  _place(car, pos, dir, speed, hold = 1.6) {
    _d.copy(dir).setY(0).normalize();
    _q.setFromUnitVectors(_fwd, _d);
    const tr = this.mode.track;
    const gy = tr?.groundHeightAt ? tr.groundHeightAt(pos.x, pos.z) : pos.y;
    _p.set(pos.x, gy + 0.9, pos.z);
    car.reset(_p, _q, { repair: car.wrecked });
    car.body.setLinvel({ x: _d.x * speed, y: 0, z: _d.z * speed }, true);
    const m = this.mode, ai = m.ais?.get(car.id);
    this._held ||= new Map();
    const h = this._held.get(car.id);
    if (ai || h) {
      this._held.set(car.id, { ai: h ? h.ai : ai, until: m.elapsed + hold });
      m.ais.delete(car.id);
    }
    car.controls.throttle = 1; car.controls.brake = 0; car.controls.steer = 0; car.controls.handbrake = false;
  }

  barrels(m) {
    const car = m.localCar, tr = m.track;
    const props = tr?.props?.props || [];
    // nearest unused explosive (in lap order from the car) that sits close to the road
    let best = null, bestD = Infinity, bestC = null;
    const tp = new THREE.Vector3();
    for (const p of props) {
      if (!p.type?.explosive || p.broken || !p.body || this.usedProps.has(p)) continue;
      const t = p.body.translation();
      tp.set(t.x, t.y, t.z);
      const c = tr.path ? tr.path.getClosest(tp) : null;
      if (c && Math.abs(c.lateral) > (c.width || 14) / 2 + 2) continue; // only explosives on/at the road
      const d = (t.x - car.position.x) ** 2 + (t.z - car.position.z) ** 2;
      if (d < bestD) { bestD = d; best = p; bestC = c; }
    }
    if (!best) { console.log('[crash] no explosives left'); return this.wall(m); }
    // mark its neighbours (same cluster) as used so the next run goes elsewhere
    const bt = best.body.translation();
    const target = new THREE.Vector3(bt.x, bt.y, bt.z);
    for (const p of props) { if (p.type?.explosive && p.body) { const t = p.body.translation(); if ((t.x - bt.x) ** 2 + (t.z - bt.z) ** 2 < 15 * 15) this.usedProps.add(p); } }
    let start;
    if (bestC) {
      const s = tr.path.sample(bestC.t - 26 / tr.path.length);
      start = s.position.clone().addScaledVector(s.right, bestC.lateral);
    } else start = target.clone().add(new THREE.Vector3(0, 0, -26));
    const dir = target.clone().sub(start).setY(0).normalize();
    this._place(car, start, dir, 27);
    console.log(`[crash] barrels -> ${best.kind} at (${bt.x.toFixed(0)},${bt.z.toFixed(0)}) lateral=${bestC ? bestC.lateral.toFixed(1) : '?'}`);
  }

  wall(m) {
    const car = m.localCar, tr = m.track;
    if (!tr?.path) { car.body.setLinvel({ x: car.forward.x * 30, y: 0, z: car.forward.z * 30 }, true); return; }
    const c = tr.path.getClosest(car.position);
    const s = tr.path.sample(c.t + 0.03);
    const side = (this.step & 2) ? 1 : -1;
    const dir = s.tangent.clone().setY(0).normalize().multiplyScalar(0.55).addScaledVector(s.right, side).normalize();
    this._place(car, s.position, dir, 30);
    console.log('[crash] wall');
  }

  car(m) {
    const me = m.localCar;
    const other = this._pickAI(m);
    if (!other) return this.wall(m);
    const tr = m.track;
    let pos = me.position.clone(), dir = me.forward.clone();
    if (tr?.path) { const c = tr.path.getClosest(me.position); const s = tr.path.sample(c.t + 0.02); pos = s.position.clone(); dir = s.tangent.clone(); }
    this._place(me, pos, dir, 20);
    const op = pos.clone().addScaledVector(dir.clone().setY(0).normalize(), 26);
    this._place(other, op, dir.clone().negate(), 20);
    console.log(`[crash] head-on with ${other.name}`);
  }

  wreck(m) {
    const me = m.localCar;
    const other = this._pickAI(m);
    if (!other) return;
    const f = me.forward.clone().setY(0).normalize();
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const op = me.position.clone().addScaledVector(f, 22).addScaledVector(r, 3);
    this._place(other, op, r, 2);
    other.applyDamage?.(5, { point: other.position.clone().addScaledVector(f, -2), dir: f });
    console.log(`[crash] wreck ${other.name} (explodes after fuse)`);
  }

  /** --propTest: put the local car 42 m before the next fresh gauntlet station (even stations first, the AI pack gets
   *  the odd ones), straight down the road at 80 / 120 / 160 km/h; the autodrive takes over again after the station. */
  props(m) {
    const car = m.localCar, tr = m.track, st = tr?.propTestStations;
    if (!st || !st.length || !tr.path) { console.log('[crash] no prop stations'); return this.wall(m); }
    const L = tr.path.length, c = tr.path.getClosest(car.position);
    let best = null, bestScore = Infinity;
    for (const s of st) {
      let ds = (s.t - c.t) * L; if (ds < 0) ds += L;
      if (ds < 70) continue; // the run-up must be ahead of us
      const score = (s.visits || 0) * 1e6 + ((s.k & 1) ? 1e5 : 0) + ds;
      if (score < bestScore) { bestScore = score; best = s; }
    }
    if (!best) return;
    best.visits = (best.visits || 0) + 1;
    const n = this.propN++;
    const speed = [22.2, 33.3, 44.4][n % 3], lat = [0, -3, 3][Math.floor(n / 3) % 3];
    const s0 = tr.path.sample(best.t - 42 / L);
    const start = s0.position.clone().addScaledVector(s0.right, lat);
    this._place(car, start, s0.tangent, speed, 0.4 + 70 / speed);
    // hold full throttle, wheel straight through the station (the player's empty input would coast the car down)
    m.ais.set(car.id, { fixedUpdate() { const c = car.controls; c.throttle = 1; c.brake = 0; c.steer = 0; c.handbrake = false; c.nitro = false; } });
    console.log(`[crash] props -> station ${best.k} (${best.theme}, visit ${best.visits}) at ${(speed * 3.6).toFixed(0)} km/h lateral ${lat}`);
  }

  _pickAI(m) {
    const list = [...m.cars.values()].filter((c) => c !== m.localCar && c.isLocal && !c.wrecked && c.body);
    if (!list.length) return null;
    return list[this.step % list.length];
  }
}

// ======================================================================================================================
// FIX-PERF3 prop gauntlet (--propTest): stations of ordinary light / medium props placed ACROSS the road at track build
// (PropSystem.testHook is called by Track.build right before props.finalize). Items: [kind, lateral m (+ = right of the
// centre line), along m (+ = in the driving direction)]. No explosives (the explosion path is --crashTest's job), no heavy
// props (they stop cars).
const _row = (kind, along, from, to, step, kinds = null) => {
  const out = []; let i = 0;
  for (let x = from; x <= to + 1e-6; x += step) out.push([kinds ? kinds[i++ % kinds.length] : kind, x, along]);
  return out;
};
const GAUNTLET = [
  { theme: 'cones', items: [..._row('cone', 0, -8, 8, 1.6), ..._row('cone', 5, -7.2, 7.2, 1.6), ..._row('barrier', 12, -7.5, 7.5, 2.5)] },
  { theme: 'fences', items: [..._row('woodfence', 0, -7.5, 7.5, 3), ..._row('picket', 9, -7.5, 7.5, 3)] },
  { theme: 'benches', items: [..._row('bench', 0, -7.2, 7.2, 2.4), ..._row('trash', 6, -8, 8, 2)] },
  { theme: 'busstop', items: [['busstop', -4, 0], ['busstop', 4, 0], ..._row('newsbox', -7, -7, 7, 2), ..._row('mailbox', 7, -7.5, 7.5, 2.5), ..._row('hydrant', 12, -6, 6, 4)] },
  { theme: 'yard', items: [..._row('crate', 0, -7.5, 7.5, 2.5), ..._row('pallets', 5, -6, 6, 3), ..._row('tires', 10, -7, 7, 3.5), ..._row(null, 15, -8, 8, 1.6, ['barrel', 'barrel_y', 'barrel_g']), ['hay', -4, 20], ['hay', 0, 20], ['hay', 4, 20], ['cart', -7, 20], ['cart', 7, 20]] },
  { theme: 'poles', items: [..._row('lamp', 0, -6, 6, 4), ..._row('sign', 6, -7, 7, 2), ['traffic', -4, 12], ['traffic', 4, 12], ['phone', 0, 17], ['potty', -5, 17], ['potty', 5, 17]] },
  { theme: 'market', items: [['stand', -5, 0], ['stand', 0, 0], ['stand', 5, 0], ..._row('gnome', 6, -8, 8, 2), ['planter', -6, 11], ['planter', 0, 11], ['planter', 6, 11], ['ball', -3, 16], ['ball', 3, 16], ..._row('cone', 16, -8, 8, 4)] },
];

export function placePropGauntlet(track) {
  if (!track || track.isArena || !track.path || !track.props) return;
  const P = track.path, L = P.length, ps = track.props;
  const spacing = parseFloat(args().propSpacing) || 70;
  const stations = [];
  let added = 0, rejected = 0;
  const _c = new THREE.Vector3(), _r = new THREE.Vector3();
  for (let s = 130, k = 0; s < L - 90; s += spacing) {
    const t = s / L;
    // straight-ish road only (the car is launched 42 m before the station along the tangent), never on a jump
    let maxC = 0; for (let d = -48; d <= 26; d += 4) maxC = Math.max(maxC, P.curvatureAt(t + d / L));
    if (maxC > 1 / 90) continue;
    if ((track.jumps || []).some((j) => t > j.t0 - 60 / L && t < j.t1 + 30 / L)) continue;
    const smp = P.sample(t);
    const g = GAUNTLET[k % GAUNTLET.length];
    _r.copy(smp.right);
    const fwd = smp.tangent.clone().setY(0).normalize();
    const yaw = Math.atan2(-_r.z, _r.x); // local +X along the road's right vector, local +Z back toward the oncoming car
    const hw = (smp.width || 18) / 2 - 0.6;
    for (const [kind, lat, along] of g.items) {
      if (Math.abs(lat) > hw) continue;
      _c.copy(smp.position).addScaledVector(_r, lat).addScaledVector(fwd, along);
      const y = track.groundHeightAt ? track.groundHeightAt(_c.x, _c.z) : _c.y;
      if (ps.add(kind, _c.x, y, _c.z, yaw)) added++; else rejected++;
    }
    stations.push({ k, t, theme: g.theme, visits: 0 });
    k++;
  }
  track.propTestStations = stations;
  console.log(`[proptest] ${stations.length} stations on ${track.def?.id} (${L.toFixed(0)} m lap): ${added} props added, ${rejected} rejected (overlap)`);
}
try { if (args().propTest) PropSystem.testHook = placePropGauntlet; } catch { /* env not ready */ }
