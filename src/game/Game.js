// Game orchestrator (owned by LEAD/integration). Wires session <-> modes <-> UI and runs the loop.
import * as THREE from 'three';
import { bus } from '../core/events.js';
import { GameLoop } from '../core/loop.js';
import { input } from '../core/input.js';
import { settings } from '../core/settings.js';
import { args, quitApp, setFullscreen, IS_WEB } from '../core/env.js';
import { initPhysics, PhysicsWorld } from '../physics/physics.js';
import { Renderer } from '../render/renderer.js';
import { FX } from '../fx/FX.js';
import { DebrisSystem } from '../world/debris.js';
import { WorldSync } from '../net/WorldSync.js';
import { AudioSystem } from '../audio/Audio.js';
import { Net } from '../net/Net.js';
import { Session } from '../net/Session.js';
import { Replicator } from '../net/Replicator.js';
import { createMode } from '../modes/index.js';
import { CameraRig } from '../camera/CameraRig.js';
import { UI } from '../ui/UI.js';
import { DebugTools } from './debug.js';
import { Updater } from '../update/Updater.js';
import { SpikeProfiler, CrashTest } from './spikeprof.js';
import { prewarmScene } from '../render/prewarm.js';
import { prewarmCarMaterials } from '../cars/CarModel.js';
import { createCharacterParts } from '../ragdoll/character.js';
import { Ragdoll } from '../ragdoll/Ragdoll.js';

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.input = input;
    this.mode = null;
    this.ctx = null;
    this.paused = false;
    this.loadingToken = 0;
    this.reportedLocalResult = false;
    this.reportedFinished = false;
  }

  async init() {
    await initPhysics();
    this.renderer = new Renderer(this.canvas);
    this.camera = this.renderer.camera;
    this.cameraRig = new CameraRig(this.camera);
    this.audio = new AudioSystem();
    try { await this.audio.init(); } catch (e) { console.error('audio init failed', e); }
    this.audio.setVolumes({ master: settings.masterVolume, sfx: settings.sfxVolume, music: settings.musicVolume, engine: settings.engineVolume });
    this.net = new Net();
    try { await this.net.start({ name: settings.playerName }); } catch (e) { console.error('net start failed', e); }
    this.session = new Session(this.net);
    this.ui = new UI(this);
    this.debug = new DebugTools(this);
    this.updater = new Updater(this); // peer-to-peer auto-update (src/update); never throws

    bus.on('session:load-event', ({ event }) => this.loadEvent(event));
    bus.on('session:start-event', ({ event }) => { if (this.mode && this.mode.def.seed === event.def.seed) this.mode.start(event.startAt); else this._pendingStart = event; });
    bus.on('session:results', (r) => this.onResults(r));
    bus.on('session:lobby', () => {
      // offline there is no lobby: a finished single event / cup goes straight back to the main menu
      if (!this.session.isOnline) { this.returnToMenu(); return; }
      this.unloadEvent(); this.ui.show('lobby'); this.startAttract();
    });
    bus.on('session:ended', ({ reason } = {}) => { this.returnToMenu(); if (reason && reason !== 'left') this.ui.toast(reason, { type: 'warn' }); });

    this.loop = new GameLoop({
      fixedUpdate: (dt) => this.fixedUpdate(dt),
      update: (dt, scaledDt) => this.update(dt, scaledDt),
      render: (alpha, dt) => this.render(alpha, dt),
    });
    this.loop.start();
    // test tooling (FIX-HITCH): frame-spike profiler + scripted crash/explosion scenario, see src/game/spikeprof.js
    if (args().spikeProf) this.spikeProf = new SpikeProfiler(this);
    if (args().crashTest) {
      this.crashTest = new CrashTest(this);
      const upd = this.update;
      this.update = (dt, scaledDt) => { upd.call(this, dt, scaledDt); try { this.crashTest.update(); } catch (e) { console.error(e); } };
    }

    window.addEventListener('keydown', (e) => {
      if (e.code === 'F11') { e.preventDefault(); settings.fullscreen = !settings.fullscreen; this._fs = !!settings.fullscreen; setFullscreen(this._fs); }
    });
    this._fs = !!settings.fullscreen;
    if (settings.fullscreen && !IS_WEB) setFullscreen(true); // browser: only from a user gesture (F11 / options)

    if (!this.debug.handleStartupArgs()) {
      this.ui.show('main');
      this.startAttract();
      this.audio.music.start();
    }
  }

  // ---------------------------------------------------------------- UI actions
  quickRace(opts = {}) {
    this.cup = null;
    this.session.startOffline({ aiCount: opts.aiCount ?? 7 });
    this.session.startEvent({ kind: opts.kind || 'race', trackId: opts.trackId || 'downtown', laps: opts.laps || 3, stuntId: opts.stuntId, name: opts.name || 'Quick Race', ...(opts.seed ? { seed: opts.seed } : {}) });
  }
  /** Single-player WRECK CUP: an offline tournament (mixed playlist) vs CPU drivers, same Session machinery as online. */
  startCup(opts = {}) {
    const events = Math.max(3, Math.min(8, opts.events || 5));
    const aiCount = Math.max(1, Math.min(19, opts.aiCount ?? 7));
    this.cup = { name: opts.name || 'WRECK CUP', events, aiCount, laps: opts.laps || 3 };
    this.session.startOffline({ aiCount });
    this.session.startTournament({ aiCount, laps: opts.laps || 3, tournamentLength: events, allowedKinds: opts.allowedKinds || ['race', 'derby', 'stunt'], seed: opts.seed });
  }
  get inCup() { return !this.session.isOnline && (this.session.state?.playlist?.length || 0) > 1; }
  startStunt(stuntId) { this.quickRace({ kind: 'stunt', stuntId, aiCount: 0, name: 'Stunt' }); }
  async hostGame() { return this.session.host(); }
  async joinGame(code) { return this.session.join(code); }
  startTournament() { this.session.startTournament(); }
  leaveSession() { this.session.leave(); }
  returnToMenu() {
    this.unloadEvent();
    this.paused = false; this._pausedAt = null;
    try { this.audio.setPaused(false); } catch {}
    if (this.session.state && !this.session.isOnline) this.session.state = null;
    this.cup = null;
    this._pendingStart = null;
    this.ui.show('main');
    this.startAttract();
  }
  setPaused(p) {
    // In multiplayer the simulation never pauses; only local input/menus do.
    const was = this.paused;
    this.paused = !!p && !this.session.isOnline;
    try { this.audio.setPaused(!!p); } catch {}
    // offline: session deadlines are wall-clock (net.time) -> update() pushes them back every frame while paused, so a
    // long pause never times the event out, skips the countdown, or makes the HUD countdown run on
    this._pausedAt = this.paused ? performance.now() : null;
    void was;
  }
  _shiftDeadlines(ms) {
    const s = this.session.state;
    if (!s || this.session.isOnline || !(ms > 0)) return;
    if (s.deadline) s.deadline += ms;
    if (s.autoStartAt) s.autoStartAt += ms;
    const ev = s.event;
    if (ev) {
      if (ev.endBy) ev.endBy += ms;
      if (ev.loadBy) ev.loadBy += ms;
      if (ev.startAt && s.phase !== 'running') {
        ev.startAt += ms;
        if (this.mode && !this.mode.started && this.mode.startAt !== null && this.mode.startAt !== undefined) this.mode.startAt += ms;
      }
    }
  }
  quit() { quitApp(0); }
  applySettings() {
    this.audio.setVolumes({ master: settings.masterVolume, sfx: settings.sfxVolume, music: settings.musicVolume, engine: settings.engineVolume });
    try { if (this.renderer.quality !== settings.quality) this.renderer.applyQuality(settings.quality); } catch (e) { console.error('[game] quality', e); }
    if (this._fs !== !!settings.fullscreen) { this._fs = !!settings.fullscreen; setFullscreen(this._fs); }
  }

  // ---------------------------------------------------------------- event lifecycle
  _makeScene() {
    const scene = new THREE.Scene();
    const physics = new PhysicsWorld();
    this.renderer.setScene(scene, this.camera);
    const ctx = {
      game: this, renderer: this.renderer, scene, camera: this.camera, cameraRig: this.cameraRig, physics,
      audio: this.audio, ui: this.ui, net: this.net, session: this.session, input: this.input, quality: this.renderer.quality,
    };
    ctx.fx = new FX({ scene, camera: this.camera, renderer: this.renderer, quality: this.renderer.quality, physics });
    ctx.debris = new DebrisSystem(ctx);
    ctx.worldSync = new WorldSync(ctx);
    return ctx;
  }

  async loadEvent(event) {
    this.unloadEvent();
    const token = ++this.loadingToken;
    this.attract = false;
    this.ui.show('loading', { name: event.def.name || event.def.trackId, def: event.def });
    // the leader must get the new event out to everyone BEFORE the load blocks the thread (else followers start ~5 s late)
    try { this.session.flushNow?.(); } catch {}
    this.net.setBusy?.(10000); // loading blocks the thread: peers extend our liveness timeout instead of declaring us gone
    await new Promise((r) => setTimeout(r, 30)); // let the loading screen paint
    let ctx = null, mode = null;
    try {
      ctx = this._makeScene();
      ctx.def = event.def;
      ctx.replicator = new Replicator(this.net, this.session);
      mode = createMode(event.def, ctx);
      await mode.load();
      if (token !== this.loadingToken) { mode.dispose(); this._disposeCtx(ctx); return; }
      // FIX-HITCH: compile every shader + upload every texture/geometry while the loading screen is still up
      await this._prewarm(ctx, mode);
      if (token !== this.loadingToken) { mode.dispose(); this._disposeCtx(ctx); return; }
      this.ctx = ctx; this.mode = mode;
      this.reportedLocalResult = false; this.reportedFinished = false;
      this.audio.setListener(this.camera);
      this.ui.show('hud');
      this.session.reportLoaded();
      if (this._pendingStart && this._pendingStart.def.seed === event.def.seed) { mode.start(this._pendingStart.startAt); this._pendingStart = null; }
      else if (event.startAt) mode.start(event.startAt);
      bus.emit('game:event-loaded', { mode, def: event.def });
      this.net.setBusy?.(0);
    } catch (e) {
      this.net.setBusy?.(0);
      console.error('failed to load event', e && e.stack || e);
      this.ui.toast('Failed to load event: ' + (e.message || e), { type: 'error' });
      if (this.mode !== mode) { try { mode?.dispose(); } catch (err) { console.error(err); } }
      if (ctx && this.ctx !== ctx) { try { this._disposeCtx(ctx); } catch (err) { console.error(err); } }
      if (this.mode === mode) { this.mode = null; this.ctx = null; }
      // Never get stuck: report loaded + finished so the session can move on.
      this.session.reportLoaded();
      this.session.reportResult({ playerId: this.net.localId, rank: 99, dnf: true });
      // offline nobody else can finish the event -> skip it (DNF) instead of sitting on the loading screen until the hard limit
      if (!this.session.isOnline && token === this.loadingToken) setTimeout(() => { if (token === this.loadingToken && !this.mode) this.session.reportFinished(); }, 1500);
    }
  }

  /** FIX-HITCH: first-use GPU work (program compiles, texture/geometry uploads) moved into the loading phase. */
  async _prewarm(ctx, mode) {
    if (args().noPrewarm) return;
    // one zero-dt update first: systems that build themselves on the first frame (blood crowd, car visuals) join the scene
    try { mode.update?.(0, 1); } catch (e) { console.error('[game] warm-up update', e); }
    const extras = [];
    let box = null;
    try { extras.push(...(ctx.fx?.prewarmObjects?.() || [])); } catch {}
    try { box = new THREE.BoxGeometry(0.1, 0.1, 0.1); for (const m of prewarmCarMaterials()) extras.push(new THREE.Mesh(box, m)); } catch {}
    // ragdoll body parts are baked per (variant, shirt) on the first ejection / blast launch (~1-3 ms + GPU upload in the
    // crash frame): bake + upload them now for every driver and every street-crowd look
    try {
      const looks = new Map();
      for (const car of mode.cars?.values?.() || []) { const md = car.model; if (md && md.driverVariant !== undefined) looks.set(md.driverVariant + '|' + md.driverShirt, { variant: md.driverVariant, shirtColor: md.driverShirt }); }
      for (const t of mode.blood?.crowd?.types || []) looks.set(t.variant + '|' + t.shirt, { variant: t.variant, shirtColor: t.shirt });
      for (const look of looks.values()) { const { parts } = createCharacterParts(look); for (const k in parts) extras.push(parts[k]); }
    } catch (e) { console.error('[game] prewarm characters', e); }
    Ragdoll.prewarmPool(ctx, 4); // FIX-HITCH2: pre-built ragdoll kits for the first driver ejections (no-op if blood made more)
    try { await prewarmScene(this.renderer, ctx.scene, this.camera, { extras, label: `${ctx.def?.kind || 'scene'} (+${extras.length} extras)` }); } catch (e) { console.error('[game] prewarm', e); }
    box?.dispose();
    this._warmPhysics(ctx, mode);
  }

  /**
   * FIX-HITCH: Rapier's first steps of a fresh world are very expensive (broadphase build + ~120 clustered props waking
   * and settling: 180 ms for the first frame, then 25-45 ms frames for ~1 s of the countdown). Run those steps now,
   * behind the loading screen, with the cars disabled (they stay exactly where they were spawned) and no gameplay
   * handlers (contact events are drained and dropped). Props that moved get re-synced visually by the PropSystem.
   */
  _warmPhysics(ctx, mode) {
    if (args().noPhysWarm) return;
    const ph = ctx.physics, w = ph?.world;
    if (!w || !ph.eventQueue) return;
    const t0 = performance.now();
    const disabled = [];
    try {
      for (const car of mode.cars?.values?.() || []) { const b = car.body; if (b && b.isEnabled?.() !== false) { b.setEnabled(false); disabled.push(b); } }
      let n = 0, awake = 0;
      const countAwake = () => { let a = 0; w.bodies.forEach((b) => { if (b.isDynamic() && !b.isSleeping()) a++; }); return a; };
      const a0 = countAwake();
      while (n < 60 && performance.now() - t0 < 350) {
        w.step(ph.eventQueue);
        ph.eventQueue.drainContactForceEvents(() => {});
        ph.eventQueue.drainCollisionEvents(() => {});
        n++;
        if ((n & 7) === 0) { awake = countAwake(); if (awake === 0) break; }
      }
      // props whose bodies moved while settling: let the PropSystem pick them up (it syncs the instance matrix)
      const ps = mode.track?.props;
      if (ps && ps._activate) {
        for (const p of ps.props) {
          if (!p.body || p.broken) continue;
          const t = p.body.translation();
          if (Math.abs(t.x - p.x) + Math.abs(t.z - p.z) + Math.abs(t.y - (p.y + (p.cy || 0) + 0.04)) > 0.01) ps._activate(p);
        }
      }
      console.log(`[prewarm] physics: ${n} steps in ${(performance.now() - t0).toFixed(0)} ms, awake ${a0} -> ${countAwake()}`);
    } catch (e) { console.error('[prewarm] physics', e); }
    for (const b of disabled) { try { b.setEnabled(true); } catch {} }
  }

  unloadEvent() {
    this.loadingToken++;
    this._audioFocus = undefined; this._fxFocus = undefined;
    if (this.mode) { try { this.mode.dispose(); } catch (e) { console.error(e); } this.mode = null; }
    if (this.ctx) { this._disposeCtx(this.ctx); this.ctx = null; }
    // never carry a slow-mo (stunt aim, crash cam, director) over into the next scene
    try { if (this.loop) this.loop.timeScale = 1; this.audio.setSlowmo?.(0); } catch {}
    this.cameraRig.setOverride(null);
    this.cameraRig.setSpectator(false);
    this.cameraRig.setTarget(null);
    this.audio.clearScene();
  }

  _disposeCtx(ctx) {
    try { ctx.worldSync?.dispose(); } catch (e) { console.error(e); }
    try { ctx.replicator?.dispose(); } catch (e) { console.error(e); }
    try { ctx.debris?.dispose(); } catch (e) { console.error(e); }
    try { ctx.fx?.dispose(); } catch (e) { console.error(e); }
    try { ctx.physics?.dispose(); } catch (e) { console.error(e); }
    try { ctx.scene.traverse((o) => { o.geometry?.dispose?.(); }); } catch {}
  }

  /** Menu background: AI-only race with the spectator director. */
  async startAttract() {
    if (args().noAttract) return;
    this.unloadEvent();
    const token = ++this.loadingToken;
    const online = this.session.isOnline;
    if (online) this.net.setBusy?.(8000);
    try {
      const ctx = this._makeScene();
      const fakeSession = {
        state: { players: {} }, isLeader: true, localId: this.net.localId, isOnline: false,
        reportLoaded() {}, reportResult() {}, reportFinished() {}, update() {},
      };
      const names = ['Dirk Dynamo', 'Vicky Vroom', 'Big Earl', 'Tex Torque', 'Rita Rampage', 'Moe Mangle'];
      const cars = ['brute', 'vandal', 'stallion', 'hauler', 'bug', 'wedge'];
      const colors = ['#d42a1e', '#1e5fd4', '#f2c41a', '#1f9e3c', '#f07a12', '#e8e8e8'];
      names.forEach((n, i) => { fakeSession.state.players['ai' + i] = { id: 'ai' + i, name: n, carId: cars[i], color: colors[i], isAI: true, ownerId: this.net.localId, joinedAt: i }; });
      ctx.session = fakeSession;
      ctx.replicator = new Replicator(this.net, fakeSession);
      ctx.def = { kind: 'attract', trackId: 'downtown', laps: 99, seed: 777, attract: true };
      const mode = createMode(ctx.def, ctx);
      await mode.load();
      if (token !== this.loadingToken) { mode.dispose(); this._disposeCtx(ctx); return; }
      await this._prewarm(ctx, mode);
      if (token !== this.loadingToken) { mode.dispose(); this._disposeCtx(ctx); return; }
      this.ctx = ctx; this.mode = mode; this.attract = true;
      mode.start(this.net.time() - 1);
      this.cameraRig.setSpectator(true, { cars: mode.cars, track: mode.track, mode });
      if (!this.cameraRig.target && mode.cars.size) this.cameraRig.setTarget([...mode.cars.values()][0]);
      this.audio.setListener(this.camera);
    } catch (e) { console.error('attract mode failed', e && e.stack || e); }
    if (online) this.net.setBusy?.(0);
  }

  onResults({ results, standings, final }) {
    this.ui.show('results', { results, standings, final });
  }

  // ---------------------------------------------------------------- loop
  fixedUpdate(dt) {
    if (this.paused || !this.mode || !this.ctx) return;
    // each stage isolated: one broken subsystem must never freeze the menus/UI or the session
    try { this.mode.fixedUpdate(dt); } catch (e) { this._loopErr('mode.fixedUpdate', e); }
    try { this.ctx.physics.step(dt); } catch (e) { this._loopErr('physics.step', e); }
    try { this.mode.postPhysics(dt); } catch (e) { this._loopErr('mode.postPhysics', e); }
    try { this.ctx.debris.fixedUpdate(dt); } catch (e) { this._loopErr('debris.fixedUpdate', e); }
    try { this.ctx.worldSync?.postStep(dt); } catch (e) { this._loopErr('worldSync', e); }
  }

  _loopErr(where, e) {
    this._errCounts = this._errCounts || {};
    const n = (this._errCounts[where] = (this._errCounts[where] || 0) + 1);
    if (n <= 3 || n % 600 === 0) console.error(`[game] ${where} threw (x${n}):`, e && e.stack || e);
  }

  update(dt, scaledDt) {
    try { this.input.update(); } catch (e) { this._loopErr('input', e); }
    this.input.driveEnabled = !!this.ui.wantsGameInput;
    if (this.input.pressed('debug')) this.debug.toggleOverlay();
    if (this.paused && this._pausedAt) {
      const now = performance.now();
      try { this._shiftDeadlines(now - this._pausedAt); } catch (e) { this._loopErr('pause shift', e); }
      this._pausedAt = now;
    }
    try { this.session.update(dt); } catch (e) { this._loopErr('session.update', e); }
    if (this.mode && this.ctx) { try { this._updateMode(dt, scaledDt); } catch (e) { this._loopErr('mode.update', e); } }
    try { this.audio.update(dt); } catch (e) { this._loopErr('audio.update', e); }
    try { this.ui.update(dt); } catch (e) { this._loopErr('ui.update', e); }
    try { this.debug.update(dt); } catch (e) { this._loopErr('debug.update', e); }
  }

  _updateMode(dt, scaledDt) {
    {
      const m = this.mode;
      m.update(scaledDt, this.loop.accumulator / (1 / 60));
      this.ctx.debris.update(scaledDt);
      if (this.input.pressed('camera') && this.ui.wantsGameInput) this.cameraRig.cycleMode();
      if (m.localCar) this.cameraRig.fovKick += ((m.localCar.nitroActive ? 1 : 0) - this.cameraRig.fovKick) * Math.min(1, dt * 4);
      this.cameraRig.update(dt);
      // focus car: audio follows whatever the camera shows; screen FX (nitro blur, damage flash) only for our own car
      const rig = this.cameraRig;
      const camCar = rig.spectator ? (rig.spectateTarget || rig.target) : (rig.target || m.localCar);
      if (camCar !== this._audioFocus) { this._audioFocus = camCar; try { this.audio.setFocusCar?.(camCar || null); } catch {} }
      const fxCar = rig.spectator || this.attract ? null : (m.localCar || null);
      if (fxCar !== this._fxFocus) { this._fxFocus = fxCar; try { this.ctx.fx.setFocusCar?.(fxCar); } catch {} }
      this.ctx.fx.update(scaledDt, this.camera);
      if (!this.attract && this.session.state) {
        if (m.localFinished && !this.reportedLocalResult) {
          this.reportedLocalResult = true;
          this.session.reportResult(m.getLocalResult());
        }
        if (this.session.isLeader && !this.reportedFinished && m.isOver()) {
          this.reportedFinished = true;
          if (!this.reportedLocalResult) { this.reportedLocalResult = true; this.session.reportResult(m.getLocalResult()); }
          this.session.reportFinished();
        }
      }
    }
  }

  render(alpha, dt) {
    try { this.renderer.render(dt); } catch (e) { this._loopErr('render', e); }
    try { this.debug.afterRender(); } catch (e) { this._loopErr('debug.afterRender', e); }
  }
}
