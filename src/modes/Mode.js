// Base class for all game modes (race, derby, stunts, attract/demo). Owned by MODES agent.
//
// Lifecycle (driven by Game):
//   const mode = createMode(eventDef, ctx)
//   await mode.load()                 build track/arena, spawn cars for every session player (deterministic from def.seed)
//   mode.start(startAtNetTimeMs)      countdown runs until ctx.net.time() >= startAt, then GO
//   each fixed step:  mode.fixedUpdate(dt) -> physics.step(dt) -> mode.postPhysics(dt)
//   each frame:       mode.update(dt, alpha)
//   mode.localFinished  (bool) -> Game reports session.reportResult(mode.getLocalResult())
//   mode.isOver()       (bool, leader decides event end; mode can compute from session results + timers)
//   mode.getHudState()  -> object consumed by UI HUD (see docs/handoff/MODES.md for the exact shape)
//   mode.dispose()
// Game reads: mode.localFinished, mode.cars, mode.localCar, mode.track, mode.ais, mode.def, mode.elapsed
//
// ctx = { game, renderer, scene, camera, cameraRig, physics, fx, debris, audio, ui, net, session, replicator, input, def, quality }
//
// Shared behavior implemented here (subclasses customize via hooks):
//   - car spawning + AI creation for every car this peer owns that is not the local player's (AI / disconnected humans)
//   - ownership changes on 'session:changed' -> replicator.setOwner + AI takeover / hand-back
//   - countdown beeps + 'mode:go'
//   - respawn on reset key / out of bounds / water / flipped / AI stuck; the car is a GHOST (no car-car collisions, no damage,
//     translucent) for >= 1 s and until no other car overlaps it (setGhost / _updateGhosts / isGhost, FIX-AIGHOST)
//   - wreck -> "WRECKED!" -> repaired respawn after ~3 s (hook: onCarWrecked)
//   - driver ejection -> camera follows the ragdoll (local) -> respawn + car.restoreDriver()
//   - THPS-style scoring (ScoreKeeper) + score sync for remote cars
import * as THREE from 'three';
import { bus, Subscriptions } from '../core/events.js';
import { Car } from '../vehicle/Car.js';
import { getSpec } from '../vehicle/specs.js';
import { AIDriver } from '../ai/AIDriver.js';
import { makeRng } from '../core/rng.js';
import { G, groups } from '../physics/physics.js';
import { makeChaseCam } from './cams.js';
import { args } from '../core/env.js';
import { Ragdoll } from '../ragdoll/Ragdoll.js';
import { BloodSystem } from '../blood/BloodSystem.js';
import { resolveCpuSkill, CpuLog } from '../ai/difficulty.js';
import { setCarGhostLook, ghostPrewarmMesh, needsGhostFallback } from './ghostLook.js';

// Respawn ghost (FIX-AIGHOST): after every respawn the car passes through other cars (it keeps colliding with the static
// world, props and triggers), takes and deals no damage and is drawn translucent. It stays a ghost for at least GHOST_MIN s
// and until no other car has been inside it, within GHOST_MARGIN of it (each side, so ~1 m gap), or about to drive into it
// (relative motion over GHOST_LOOKAHEAD s) for GHOST_CLEAR s. After GHOST_TIGHT_AFTER s only a real overlap keeps it a ghost.
// Remote peers ghost the car too ('mode:respawn' event + the owner's net-state flag car.netGhost) and only turn it solid
// once the owner has AND it is clear in their own view. GHOST_LEGACY = the fixed time of older builds (owner sends no flag).
const GHOST_MIN = 1.0, GHOST_CLEAR = 0.4, GHOST_MARGIN = 0.5, GHOST_LOOKAHEAD = 0.35, GHOST_TIGHT_AFTER = 5, GHOST_LEGACY = 2.2;
const GHOST_GROUPS = groups(G.CAR, G.STATIC | G.PROP | G.TRIGGER); // fallback for cars without setGhost()
const GHOST_LOG = (() => { try { const a = args(); return !!(a.ghostLog || a.ghostTest || a.stats); } catch { return false; } })();
const _gbA = { x: 0, y: 0, z: 0, fx: 0, fz: 1, hx: 1, hy: 0.7, hz: 2.3, vx: 0, vz: 0 };
const _gbB = { x: 0, y: 0, z: 0, fx: 0, fz: 1, hx: 1, hy: 0.7, hz: 2.3, vx: 0, vz: 0 };
/** Car footprint for the ghost overlap test (post-physics body state, horizontal heading). */
function ghostBox(car, o) {
  const p = car._curPos || car.position, q = car._curQuat || car.quaternion;
  if (!p || !q) return null;
  o.x = p.x; o.y = p.y; o.z = p.z;
  let fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const l = Math.hypot(fx, fz);
  const he = car.halfExtents, d = car.spec?.dims;
  o.hx = he ? he.x : (d ? d.width / 2 : 1); o.hy = he ? he.y : (d ? d.height / 2 : 0.7); o.hz = he ? he.z : (d ? d.length / 2 : 2.3);
  if (l > 0.2) { o.fx = fx / l; o.fz = fz / l; } else { o.fx = 0; o.fz = 1; o.hx = o.hz = Math.max(o.hx, o.hz, o.hy); } // on its nose/tail
  const v = car.velocity; o.vx = v ? v.x : 0; o.vz = v ? v.z : 0;
  return o;
}
/** Oriented-box overlap in the ground plane (+ a vertical slab test), both boxes grown by m, B moved by the relative velocity × t. */
function ghostBoxesOverlap(A, B, m, t) {
  if (Math.abs(B.y - A.y) > A.hy + B.hy + m) return false;
  const cx = B.x + (B.vx - A.vx) * t - A.x, cz = B.z + (B.vz - A.vz) * t - A.z;
  for (let k = 0; k < 4; k++) {
    const ax = k === 0 ? A.fx : k === 1 ? A.fz : k === 2 ? B.fx : B.fz;
    const az = k === 0 ? A.fz : k === 1 ? -A.fx : k === 2 ? B.fz : -B.fx;
    const ra = (A.hz + m) * Math.abs(A.fx * ax + A.fz * az) + (A.hx + m) * Math.abs(A.fz * ax - A.fx * az);
    const rb = (B.hz + m) * Math.abs(B.fx * ax + B.fz * az) + (B.hx + m) * Math.abs(B.fz * ax - B.fx * az);
    if (Math.abs(cx * ax + cz * az) > ra + rb) return false;
  }
  return true;
}
const KBD_TEST = (() => { try { return !!args().kbdSteer; } catch { return false; } })();
const WRECK_RESPAWN_DELAY = 3.0;
const EJECT_RESPAWN_DELAY = 3.6;

function upY(q) { return 1 - 2 * (q.x * q.x + q.z * q.z); }

// a little humor for the crash screens (picked with Math.random: cosmetic only)
export const QUIPS = {
  wrecked: ['Insurance premiums: UP', 'That one is going to leave a mark', 'Have you tried the brake pedal?', 'Scrap value: $12.50', 'Dad is NOT going to be happy',
    'Bodywork by Picasso', 'Some assembly required', "It's not a bug, it's a crumple zone"],
  ejected: ['Through the windshield!', 'Seatbelts are for quitters', 'Frequent flyer miles earned', 'Look ma, no car!', 'Unscheduled exit', 'Air bag? What air bag?'],
};
export const quip = (k) => { const a = QUIPS[k] || ['']; return a[Math.floor(Math.random() * a.length)]; };

export class Mode {
  constructor(def, ctx) {
    this.def = def; this.ctx = ctx;
    this.cars = new Map();       // carId -> Car
    this.ais = new Map();        // carId -> AIDriver
    this.localCar = null;
    this.track = null;
    this.startAt = null;
    this.started = false;        // GO has happened
    this.localFinished = false;
    this.subs = new Subscriptions();
    this.rng = makeRng(def.seed || 1);
    this.elapsed = 0;            // seconds since GO
    this.time = 0;               // seconds since load (sim time)
    this.carState = new Map();   // carId -> per-car bookkeeping (see _cs)
    this.scoring = null;
    this.message = null;         // persistent HUD message (string) or null
    this._messageUntil = 0;
    this._resetRequested = false;
    this._lastBeep = 99;
    this._hud = { damage: { front: 0, rear: 0, left: 0, right: 0 } };
    this._minimap = null;
    this._minimapCars = [];
    this._scoreSyncT = 0;
    this._followOverride = null;
    this._disposed = false;
    this.spectating = false;
    this.subs.on('session:changed', ({ state } = {}) => this._safe(() => this._onSessionChanged(state)));
    this.subs.on('driver:ejected', (e) => this._safe(() => this._onDriverEjected(e)));
    // spectacle counters (logged with --stats / --aiLog every 30 s and on unload): how much carnage a race produces
    this.spectacle = { wrecks: 0, explodes: 0, ejections: 0, blasts: 0, blastsBy: {}, respawns: 0, localWrecks: 0, localEjects: 0, localDamage: 0, bigHits: 0 };
    this._specLogT = 0;
    const st = this.spectacle;
    this.subs.on('car:wrecked', (e) => { if (e?.car && this.cars.get(e.car.id) === e.car) { st.wrecks++; if (e.car === this.localCar) st.localWrecks++; } });
    this.subs.on('car:explode', (e) => { if (e?.car && this.cars.get(e.car.id) === e.car) st.explodes++; });
    this.subs.on('explosion', (e) => { st.blasts++; const k = typeof e?.source === 'string' ? e.source : (e?.source?.spec ? 'car' : 'other'); st.blastsBy[k] = (st.blastsBy[k] || 0) + 1; });
    const dmgLog = !!(args().stats || args().aiLog);
    this.subs.on('car:damage', (e) => {
      if (e?.car === this.localCar && e.car) {
        st.localDamage += e.amount || 0;
        if (dmgLog && (e.amount || 0) > 0.06) console.log(`[mode] local dmg ${e.amount.toFixed(3)} zone=${e.zone} by=${e.source?.name || '-'} health=${(e.health ?? 0).toFixed(2)} v=${(e.car.speedKmh || 0).toFixed(0)}km/h`);
      }
      if ((e?.amount || 0) > 0.12) st.bigHits++;
    });
    this._offRespawnEvt = null;
    this._offScoreEvt = null;
    // CPU difficulty (FIX-AIGHOST): session option options.cpuSkill (same on every peer); the menu demo stays lively
    this.cpuSkill = this.isAttract ? 'hard' : resolveCpuSkill(ctx);
    this._cpuLog = !this.isAttract && CpuLog.enabled() ? new CpuLog(this) : null;
  }

  get kind() { return this.def.kind; }
  get isAttract() { return this.def.kind === 'attract' || !!this.def.attract; }
  get localId() { return this.ctx.net.localId; }

  _safe(fn) { try { return fn(); } catch (e) { console.error('[mode]', e && e.stack || e); } }

  async load() {}

  /** Sorted, non-spectator session players (stable order on all peers). */
  sessionPlayers() {
    const ps = this.ctx.session?.state?.players || {};
    return Object.values(ps).filter((p) => p && !p.spectator)
      .sort((a, b) => ((a.isAI ? 1 : 0) - (b.isAI ? 1 : 0)) || ((a.joinedAt || 0) - (b.joinedAt || 0)) || String(a.id).localeCompare(String(b.id)));
  }

  /** Create cars for all session players at the given spawn points (sorted by stable player order). */
  spawnCars(spawnPoints) {
    const { net, replicator, audio, fx } = this.ctx;
    const players = this.sessionPlayers();
    players.forEach((p, i) => {
      const sp = spawnPoints[i % spawnPoints.length];
      const car = new Car({
        ctx: this.ctx, spec: getSpec(p.carId), id: p.id, playerId: p.id, name: p.name, color: p.color,
        position: sp.position, quaternion: sp.quaternion, isLocal: p.ownerId === net.localId,
      });
      this.cars.set(car.id, car);
      try { replicator.addCar(car, p.ownerId); } catch (e) { console.error('[mode] replicator.addCar', e); }
      try { audio.attachCar(car); } catch (e) { console.error(e); }
      try { fx.attachCar(car); } catch (e) { console.error(e); }
      const cs = this._cs(car); cs.ownerId = p.ownerId;
      if (p.id === net.localId) this.localCar = car;
    });
    for (const car of this.cars.values()) this._syncAI(car, this.ctx.session?.state?.players?.[car.playerId]);
    // remote owners tell us when they respawn a car so we can ghost it locally too
    this._offRespawnEvt = this.ctx.replicator?.onEvent?.('mode:respawn', (d) => {
      const car = d && this.cars.get(d.carId);
      if (car && !car.isLocal) this.setGhost(car, GHOST_MIN);
    }) || null;
    this._initGhostTools();
    this._offDmgEvt = this.ctx.replicator?.onEvent?.('mode:dmg', (d) => {
      const a = d && this.cars.get(d.attackerId);
      if (a && a.isLocal && this.scoring) this.scoring.get(a).damageDealt += Math.max(0, Math.min(1, +d.amount || 0));
    }) || null;
    this._offScoreEvt = this.ctx.replicator?.onEvent?.('mode:score', (d) => {
      if (!this.scoring || !d || !Array.isArray(d.list)) return;
      for (const s of d.list) this.scoring.applySnapshot(s);
    }) || null;
    console.log(`[mode] ${this.kind}: spawned ${this.cars.size} cars (local: ${this.localCar ? this.localCar.name : 'spectator'})`);
  }

  /** AI driver factory (subclasses tweak behavior/skill). */
  createAI(car, player) {
    const r = makeRng(String(this.def.seed || 1) + ':' + car.id);
    return new AIDriver(car, { track: this.track, mode: this, skill: 0.55 + r.next() * 0.45, aggression: r.next(), rng: r });
  }

  _syncAI(car, player) {
    if (!car) return;
    if (car === this.localCar && car.playerId === this.localId) return; // own car (incl. debug --autodrive / post-finish AI)
    const owned = car.isLocal;
    const has = this.ais.has(car.id);
    if (owned && !has) {
      try { const ai = this.createAI(car, player); if (ai) this.ais.set(car.id, ai); } catch (e) { console.error('[mode] createAI', e); }
    } else if (!owned && has) {
      try { this.ais.get(car.id).dispose?.(); } catch {}
      this.ais.delete(car.id);
    }
  }

  _onSessionChanged(state) {
    if (!state || !state.players || this._disposed) return;
    if (this.isAttract) return; // the menu demo runs on its own fake session; ignore the real lobby
    for (const car of this.cars.values()) {
      const p = state.players[car.playerId];
      if (!p) continue;
      const cs = this._cs(car);
      if (p.ownerId && p.ownerId !== cs.ownerId) {
        cs.ownerId = p.ownerId;
        try { this.ctx.replicator.setOwner(car.id, p.ownerId); } catch (e) { console.error('[mode] setOwner', e); }
        if (car.isLocal !== (p.ownerId === this.localId)) car.setAuthority?.(p.ownerId === this.localId);
        console.log(`[mode] owner of ${car.name} -> ${p.ownerId === this.localId ? 'me' : p.ownerId}`);
        // inherited a wreck from the previous owner: we are responsible for getting it back on track now
        if (car.isLocal && car.wrecked && !cs.out && !cs.wreckRespawnAt && !cs.ejectRespawnAt) cs.wreckRespawnAt = this.time + 1.5;
      }
      this._syncAI(car, p);
    }
  }

  _cs(car) {
    let cs = this.carState.get(car.id);
    if (!cs) {
      cs = {
        ownerId: null, ghost: false, ghostSince: 0, ghostMinUntil: 0, ghostClearT: 0, ghostOverT: 0, savedGroups: null, wasWrecked: false, wreckRespawnAt: 0, ejectRespawnAt: 0,
        flippedT: 0, waterT: 0, lastRespawn: -99, out: false, wrecks: 0, blink: false,
      };
      this.carState.set(car.id, cs);
    }
    return cs;
  }

  start(startAt) {
    this.startAt = startAt;
    console.log(`[mode] ${this.kind}: start scheduled in ${((startAt - this.ctx.net.time()) / 1000).toFixed(1)}s`);
  }

  /** True when the local player may drive (UI not capturing input). */
  get inputEnabled() { return this.ctx.ui?.wantsGameInput !== false; }

  /** Local player input -> local car controls (respect countdown). */
  applyLocalInput(dt) {
    const car = this.localCar; if (!car || !car.isLocal) return;
    if (this.ais.has(car.id)) { this._resetRequested = false; return; } // autodrive / post-finish autopilot
    const inp = this.ctx.input.getDriveInput(dt);
    const cs0 = this._cs(car);
    if (cs0.ejectRespawnAt || car.driverEjected) { // nobody at the wheel
      car.controls.throttle = 0; car.controls.brake = 0.3; car.controls.steer = 0; car.controls.nitro = false; car.controls.handbrake = false;
      this._resetRequested = false; return;
    }
    const en = this.inputEnabled;
    const go = this.started && en;
    this._startTiming(car, en ? inp.throttle : 0);
    car.controls.throttle = go ? inp.throttle : 0;
    car.controls.brake = en ? inp.brake : 1;
    car.controls.steer = en ? inp.steer : 0;
    car.controls.handbrake = go ? inp.handbrake : true;
    car.controls.nitro = go && inp.nitro;
    if (this._resetRequested) {
      this._resetRequested = false;
      const cs = this._cs(car);
      if (go && !cs.out && !cs.wreckRespawnAt && !cs.ejectRespawnAt) this.respawnCar(car);
    }
    if (this.ctx.cameraRig) this.ctx.cameraRig.lookBack = en && inp.lookBack;
  }

  /** FlatOut-style launch mini-game: hit the throttle in the last ~0.5 s before GO for a PERFECT START (nitro). */
  _startTiming(car, throttle) {
    if (this.isAttract || this.kind === 'stunt' || this._startJudged) return;
    if (this.startAt === null) return;
    const cd = this.countdown();
    const on = throttle > 0.5;
    if (!this.started) {
      if (on && this._throttleSince === undefined) this._throttleSince = cd;
      if (!on) this._throttleSince = undefined;
      return;
    }
    this._startJudged = true;
    const since = this._throttleSince; // countdown value when the throttle went down (undefined = not pressed)
    if (since === undefined) return;
    if (since <= 0.55) {
      car.addNitro?.(0.25);
      this.flash('PERFECT START!', '+NITRO', 'good', 1400);
      this.scoring?.award(car, 'PERFECT START', 250, 'start');
      try { this.ctx.audio.play('nitro_pickup'); } catch {}
    } else if (since > 1.6) this.flash('JUMPED THE GUN!', 'Easy, tiger', 'small', 1000);
  }

  // ------------------------------------------------------------------ respawn / ghost
  /** Where to respawn a car (override per mode). */
  getRespawnTransform(car) {
    if (!this.track) return null;
    const cl = this.track.path.getClosest(car.position);
    return this.track.getRespawn(cl.t);
  }

  respawnCar(car, { repair = false, transform = null } = {}) {
    if (!car || this._disposed) return;
    const cs = this._cs(car);
    if (this.time - cs.lastRespawn < 0.5) return;
    let r = null;
    try { r = transform || this.getRespawnTransform(car); } catch (e) { console.error('[mode] getRespawnTransform', e); }
    if (!r) return;
    cs.lastRespawn = this.time; cs.flippedT = 0; cs.waterT = 0; cs.wreckRespawnAt = 0; cs.ejectRespawnAt = 0;
    const wasWrecked = car.wrecked;
    try {
      if (car.driverEjected) car.restoreDriver?.();
      car.reset(r.position, r.quaternion, { repair: repair || wasWrecked });
      car.position.copy(r.position); car.quaternion.copy(r.quaternion); car.velocity.set(0, 0, 0);
    } catch (e) { console.error('[mode] respawn', e); }
    cs.wasWrecked = !!car.wrecked;
    if (this.spectacle) this.spectacle.respawns++;
    if (car === this.localCar || !this.isAttract) console.log(`[mode] respawn ${car.name}${wasWrecked ? ' (repaired)' : ''}`);
    car.controls.throttle = 0; car.controls.nitro = false;
    this.setGhost(car, GHOST_MIN);
    const ai = this.ais.get(car.id); if (ai) { ai.wantsReset = false; try { ai.onRespawn?.(); } catch {} }
    this.scoring?.bail(car, null);
    this.onCarRespawned(car);
    bus.emit('car:respawn', { car });
    try { this.ctx.replicator?.sendEvent?.('mode:respawn', { carId: car.id }); } catch {}
    if (car === this.localCar && this._followOverride) this._clearFollow();
  }

  onCarRespawned(car) {
    if (this._testRag && car === this.localCar) { try { this._testRag.dispose(); } catch {} this._testRag = null; }
  }

  /**
   * Respawn protection: make the car a ghost (see GHOST_* at the top) for at least `seconds`; it turns solid by itself
   * (_updateGhosts) once no other car overlaps it. Works for local and remote cars.
   */
  setGhost(car, seconds = GHOST_MIN) {
    const cs = this._cs(car);
    if (!cs.ghost) {
      cs.ghost = true; cs.ghostSince = this.time; cs.ghostMinUntil = 0; cs.ghostClearT = 0; cs.ghostOverT = 0;
      cs.ghostHit = null; cs.ghostImpacts = 0; cs.ghostDmg = 0;
      if (typeof car.setGhost === 'function') { try { car.setGhost(true); } catch (e) { console.error('[mode] setGhost', e); } }
      else this._ghostGroupsFallback(car, cs, true);
      if (!setCarGhostLook(car, true)) cs.blink = true;
      if (GHOST_LOG) { const o = this._ghostOverlap(car, GHOST_MARGIN); console.log(`[rghost] ON ${car.name}${car === this.localCar ? ' (player)' : ''} ${car.isLocal ? 'local' : 'remote'} ${car.color} t=${this.elapsed.toFixed(2)}${o ? ' inside ' + o.name : ''} look=${cs.blink ? 'blink' : (car._ghostLook ? car._ghostLook.saved.length / 3 + ' meshes swapped' : 'model.setGhost')}`); }
    }
    cs.ghostMinUntil = Math.max(cs.ghostMinUntil, this.time + seconds);
  }

  _endGhost(car, cs) {
    cs.ghost = false; cs.ghostClearT = 0;
    if (typeof car.setGhost === 'function') { try { car.setGhost(false); } catch (e) { console.error('[mode] endGhost', e); } }
    else this._ghostGroupsFallback(car, cs, false);
    setCarGhostLook(car, false);
    if (cs.blink) { cs.blink = false; if (car.object) car.object.visible = true; }
    if (GHOST_LOG) console.log(`[rghost] OFF ${car.name} ${car.isLocal ? 'local' : 'remote'} after ${(this.time - cs.ghostSince).toFixed(2)}s (overlapped ${cs.ghostOverT.toFixed(2)}s${cs.ghostHit ? ' by ' + cs.ghostHit : ''}, carImpacts=${cs.ghostImpacts}, dmg=${cs.ghostDmg.toFixed(3)}${car.isLocal ? '' : ', ownerFlag=' + car.netGhost})`);
  }

  /** Old collision-group swap for cars without Car.setGhost (stub cars). */
  _ghostGroupsFallback(car, cs, on) {
    const b = car.body; if (!b) return;
    try {
      if (on && !cs.savedGroups) {
        cs.savedGroups = [];
        for (let i = 0, n = b.numColliders(); i < n; i++) {
          const c = b.collider(i), g = c.collisionGroups();
          cs.savedGroups.push([c, g]);
          const member = (g >>> 16) & 0xffff, filter = g & 0xffff;
          c.setCollisionGroups(member & G.CAR ? GHOST_GROUPS : groups(member, filter & ~G.CAR));
        }
      } else if (!on && cs.savedGroups) {
        for (const [c, g] of cs.savedGroups) { try { c.setCollisionGroups(g); } catch {} }
        cs.savedGroups = null;
      }
    } catch (e) { console.error('[mode] ghost groups', e); cs.savedGroups = null; }
  }

  isGhost(car) { const cs = car && this.carState.get(car.id); return !!cs && !!cs.ghost; }

  /** The first other car overlapping `car` (boxes grown by `margin` each, or about to overlap), else null. */
  _ghostOverlap(car, margin) {
    const A = ghostBox(car, _gbA); if (!A) return null;
    for (const o of this.cars.values()) {
      if (o === car) continue;
      const B = ghostBox(o, _gbB); if (!B) continue;
      const dx = B.x - A.x, dz = B.z - A.z;
      if (dx * dx + dz * dz > 900) continue; // > 30 m: nowhere near
      if (ghostBoxesOverlap(A, B, margin, 0) || ghostBoxesOverlap(A, B, Math.min(margin, 0.15), GHOST_LOOKAHEAD)) return o;
    }
    return null;
  }

  /** Per fixed step (postPhysics): start ghosts the owner flagged, end ghosts that have been clear long enough. */
  _updateGhosts(dt) {
    for (const car of this.cars.values()) {
      const cs = this._cs(car);
      if (!car.isLocal) {
        // owner's net flag rising edge = ghost here too (covers a lost/late 'mode:respawn' event and late joiners)
        const ng = car.netGhost ?? null;
        if (ng === true && cs.netGhostPrev !== true && !cs.ghost) this.setGhost(car, GHOST_MIN);
        cs.netGhostPrev = ng;
      }
      if (!cs.ghost) continue;
      const age = this.time - cs.ghostSince;
      const hit = this._ghostOverlap(car, age > GHOST_TIGHT_AFTER ? 0.05 : GHOST_MARGIN);
      if (hit) { cs.ghostClearT = 0; cs.ghostOverT += dt; cs.ghostHit = hit.name; } else cs.ghostClearT += dt;
      if (this.time < cs.ghostMinUntil || cs.ghostClearT < GHOST_CLEAR) continue;
      if (!car.isLocal) {
        const ng = car.netGhost ?? null;
        if (ng === true) continue;                         // the owner still has it as a ghost
        if (ng === null && age < GHOST_LEGACY) continue;    // owner on an older build: its fixed ghost time
      }
      this._endGhost(car, cs);
    }
  }

  /** Ghost shader prewarm + (--ghostLog/--ghostTest) impact/damage bookkeeping while ghost. */
  _initGhostTools() {
    // (CarModel.setGhost precompiles its own ghost shader; the prewarm mesh is only for the fallback material swap)
    if ([...this.cars.values()].some(needsGhostFallback)) { try { this._ghostWarm = ghostPrewarmMesh(); this.ctx.scene?.add(this._ghostWarm); } catch { this._ghostWarm = null; } }
    if (!GHOST_LOG) return;
    this.subs.on('car:impact', (e) => {
      if (!e || e.otherKind !== 'car' || !e.car || !e.other) return;
      for (const c of [e.car, e.other]) { const cs = this.carState.get(c.id); if (cs && cs.ghost) { cs.ghostImpacts++; console.log(`[rghost] IMPACT while ghost: ${e.car.name} x ${e.other.name} relSpeed=${(+e.relSpeed || 0).toFixed(1)}`); } }
    });
    this.subs.on('car:damage', (e) => { const cs = e?.car && this.carState.get(e.car.id); if (cs && cs.ghost) cs.ghostDmg += e.amount || 0; });
  }

  /** --ghostTest[=N] [--ghostTestAt=s]: N times (s=8 s after GO, then every 12 s) respawn the local car inside the nearest
   *  other HUMAN's car (else the nearest car), and an AI car this peer owns inside another car, through the real respawnCar
   *  path; [rghost] lines log ghost -> solid (and on remote peers the remote ghost). */
  _ghostTestStep() {
    const a = args();
    if (!a.ghostTest || !this.started || this.isAttract) return;
    const n = parseInt(a.ghostTest, 10) || 2, t0 = parseFloat(a.ghostTestAt) || 8;
    if ((this._gtDone || 0) >= n || this.elapsed < t0 + (this._gtDone || 0) * 12) return;
    this._gtDone = (this._gtDone || 0) + 1;
    const players = this.ctx.session?.state?.players || {};
    const nearest = (car) => {
      let best = null, bd = Infinity;
      for (const o of this.cars.values()) {
        if (o === car || this._cs(o).out) continue;
        const d = o.position.distanceToSquared(car.position) + (players[o.playerId]?.isAI ? 1e6 : 0); // humans first
        if (d < bd) { bd = d; best = o; }
      }
      return best;
    };
    const into = (car, tgt) => {
      if (!car || !tgt) return;
      const cs = this._cs(car); cs.lastRespawn = -99;
      const pos = (tgt._curPos || tgt.position).clone(); pos.y += 0.25;
      console.log(`[rghost] test#${this._gtDone}: respawning ${car.name} inside ${tgt.name}`);
      this.respawnCar(car, { transform: { position: pos, quaternion: (tgt._curQuat || tgt.quaternion).clone() } });
    };
    const lc = this.localCar;
    let used = null;
    if (lc && lc.isLocal && !this._cs(lc).out && !this.localFinished) { used = nearest(lc); into(lc, used); }
    for (const [id] of this.ais) { // + one AI respawned inside another car (neither of the two above)
      const car = this.cars.get(id);
      if (!car || car === lc || car === used || !car.isLocal || this._cs(car).out || this.isGhost(car)) continue;
      let tgt = null;
      for (const o of this.cars.values()) if (o !== car && o !== lc && o !== used && !this._cs(o).out && !this.isGhost(o)) { tgt = o; break; }
      into(car, tgt);
      break;
    }
  }

  /** Local-authority checks that trigger an automatic respawn. */
  _checkAutoRespawn(car, cs, dt) {
    if (cs.out || cs.wreckRespawnAt || cs.ejectRespawnAt) return;
    const tr = this.track;
    const p = car.position;
    if (tr && tr.bounds) {
      const b = tr.bounds;
      if (p.y < b.min.y || p.x < b.min.x || p.x > b.max.x || p.z < b.min.z || p.z > b.max.z) { this.respawnCar(car); return; }
    }
    if (tr && typeof tr.isInWater === 'function') {
      let wet = false; try { wet = !!tr.isInWater(p); } catch {}
      cs.waterT = wet ? cs.waterT + dt : 0;
      if (cs.waterT > 0.9) {
        if (car === this.localCar) this.flash('SPLASHDOWN!', 'The fish say hi', 'warn', 1200);
        this.respawnCar(car); return;
      }
    }
    let needs = false;
    try { needs = typeof car.needsRespawn === 'function' ? !!car.needsRespawn() : !!car.needsRespawn; } catch {}
    // own flip detection (stub cars have no needsRespawn)
    const flipped = upY(car.quaternion) < 0.3 && car.velocity.lengthSq() < 9;
    cs.flippedT = flipped ? cs.flippedT + dt : 0;
    if (needs || cs.flippedT > 2.6) { this.respawnCar(car); return; }
    const ai = this.ais.get(car.id);
    if (ai && ai.wantsReset && this.time - cs.lastRespawn > 3) this.respawnCar(car); // grace: real AIs keep their own stuck timers
  }

  // ------------------------------------------------------------------ wreck / eject
  /** Hook: a car's wrecked flag went up (all cars, local and remote). Default: repaired respawn after ~3 s. */
  onCarWrecked(car) {
    const cs = this._cs(car);
    cs.wrecks++;
    if (car.isLocal) cs.wreckRespawnAt = this.time + WRECK_RESPAWN_DELAY;
    if (car === this.localCar && !this.isAttract) {
      this.flash('WRECKED!', quip('wrecked'), 'warn', 2400);
      this.setMessage('WRECKED!', WRECK_RESPAWN_DELAY);
      try { this.ctx.audio.play('crowd_groan', { volume: 0.6 }); } catch {}
    }
  }

  _onDriverEjected({ car, ragdoll } = {}) {
    if (!car || this.cars.get(car.id) !== car || this._disposed) return;
    if (this.spectacle) { this.spectacle.ejections++; if (car === this.localCar) this.spectacle.localEjects++; }
    this.scoring?.bail(car, 'EJECTED!');
    this.onDriverEjected(car, ragdoll);
  }

  /** Hook: driver flew out of a car (crash). Default: follow cam for local player, respawn + restore after ~3.6 s. */
  onDriverEjected(car, ragdoll) {
    const cs = this._cs(car);
    if (car.isLocal) { cs.ejectRespawnAt = Math.max(cs.wreckRespawnAt, this.time + EJECT_RESPAWN_DELAY); cs.wreckRespawnAt = 0; }
    if (car === this.localCar && !this.isAttract) {
      this.flash('EJECTED!', quip('ejected'), 'warn', 2200);
      if (ragdoll) this._followRagdoll(ragdoll);
    }
  }

  _followRagdoll(ragdoll) {
    const rig = this.ctx.cameraRig; if (!rig) return;
    const getP = () => (ragdoll.getPosition ? ragdoll.getPosition() : ragdoll.position) || null;
    const getV = () => ragdoll.velocity || null;
    this._followOverride = makeChaseCam(getP, getV, { dist: 8, height: 3, side: 3, lerp: 3, startFrom: this.ctx.camera.position.clone() });
    rig.setOverride(this._followOverride);
  }

  _clearFollow() {
    // don't rely on the rig exposing its current override: if we installed one, we remove it
    if (this._followOverride && this.ctx.cameraRig) this.ctx.cameraRig.setOverride(null);
    this._followOverride = null;
  }

  /** Cinematic slow motion for `realSeconds` (always restored in update/dispose). */
  slowmo(scale, realSeconds) {
    const loop = this.ctx.game?.loop; if (!loop) return;
    loop.timeScale = scale;
    try { this.ctx.audio.setSlowmo?.(1 - scale); } catch {}
    this._slowmoUntil = performance.now() + realSeconds * 1000;
  }
  _updateSlowmo() {
    if (this._slowmoUntil && performance.now() > this._slowmoUntil) {
      this._slowmoUntil = 0;
      if (this.ctx.game?.loop) this.ctx.game.loop.timeScale = 1;
      try { this.ctx.audio.setSlowmo?.(0); } catch {}
    }
  }

  // ------------------------------------------------------------------ messages
  /** Transient big text via UI ('ui:message'). */
  flash(text, sub = undefined, style = 'big', ms = 1500) {
    if (this.isAttract) return;
    bus.emit('ui:message', sub ? { text, sub, style, ms } : { text, style, ms });
  }
  /** Persistent HUD message (getHudState().message) for `seconds`. */
  setMessage(text, seconds = 2) { this.message = text; this._messageUntil = this.time + seconds; }

  // ------------------------------------------------------------------ loop
  /** Hook for AI rubber banding (race). */
  getRaceState() { return undefined; }

  fixedUpdate(dt) {
    try { this.ctx.worldSync?.preStep(dt); } catch (e) { console.error('[mode] worldSync', e); }
    const net = this.ctx.net;
    this.time += dt;
    if (!this.started && this.startAt !== null && net.time() >= this.startAt) {
      this.started = true;
      console.log(`[mode] ${this.kind}: GO`);
      if (!this.isAttract) { try { this.ctx.audio.play('go'); } catch {} bus.emit('mode:go', { mode: this }); }
      this._safe(() => this.onGo());
    }
    if (this.started) this.elapsed += dt;
    this.applyLocalInput(dt);
    const raceState = this.getRaceState();
    const world = this._aiWorld || (this._aiWorld = { cars: this.cars, mode: this, raceState: undefined });
    world.raceState = raceState;
    for (const [id, ai] of this.ais) {
      const car = this.cars.get(id);
      if (!car || !car.isLocal) continue;
      const cs = this._cs(car);
      if (!this.started || cs.out || car.wrecked || cs.ejectRespawnAt || car.driverEjected) { car.controls.throttle = 0; car.controls.brake = 1; car.controls.handbrake = true; car.controls.nitro = false; continue; }
      try { ai.fixedUpdate(dt, world); } catch (e) { console.error('[mode] ai', e && e.stack || e); }
      if (car === this.localCar && KBD_TEST) this._kbdSteer(car, dt);
    }
    for (const car of this.cars.values()) {
      try { car.fixedUpdate(dt); } catch (e) { console.error('[mode] car.fixedUpdate', e && e.stack || e); }
    }
    try { this.ctx.replicator?.fixedUpdate(dt); } catch (e) { console.error('[mode] replicator', e); }
    try { this.track?.fixedUpdate(dt); } catch (e) { console.error('[mode] track.fixedUpdate', e); }
  }

  /** --kbdSteer test: the autodrive car's steering goes through a digital keyboard (PWM taps) + src/core/input.js's
   *  keyboard smoothing, i.e. exactly what a keyboard player can produce. If the AI still laps cleanly, keyboard steering
   *  is controllable on the real tracks. */
  _kbdSteer(car, dt) {
    const k = this._kbd || (this._kbd = { phase: 0, sm: 0 });
    const s = car.controls.steer || 0;
    k.phase = (k.phase + dt / 0.22) % 1;
    const a = Math.abs(s);
    const target = a > 0.85 || k.phase < a ? Math.sign(s) : 0;
    const rate = target === 0 ? 7 : (Math.sign(target) !== Math.sign(k.sm) ? 9 : 4.5); // same rates as input.js
    k.sm += (target - k.sm) * Math.min(1, rate * dt);
    car.controls.steer = k.sm;
  }

  onGo() {}

  postPhysics(dt) {
    for (const car of this.cars.values()) {
      try { car.postPhysics(dt); } catch (e) { console.error('[mode] car.postPhysics', e && e.stack || e); }
    }
    this._safe(() => this._updateGhosts(dt));
    for (const car of this.cars.values()) {
      const cs = this._cs(car);
      if (car.wrecked && !cs.wasWrecked) {
        cs.wasWrecked = true;
        this._safe(() => this.scoring?.onWrecked(car));
        this._safe(() => this.onCarWrecked(car));
      } else if (!car.wrecked && cs.wasWrecked) cs.wasWrecked = false;
      if (!car.isLocal) continue;
      if (cs.wreckRespawnAt && this.time >= cs.wreckRespawnAt) { this.respawnCar(car, { repair: true }); continue; }
      if (cs.ejectRespawnAt && this.time >= cs.ejectRespawnAt) {
        try { car.restoreDriver?.(); } catch (e) { console.error(e); }
        this.respawnCar(car, { repair: car.wrecked });
        continue;
      }
      if (this.started) this._safe(() => this._checkAutoRespawn(car, cs, dt));
    }
    if (this.scoring) {
      this._safe(() => this.scoring.fixedUpdate(dt));
      this._scoreSyncT += dt;
      if (this._scoreSyncT > 1 && this.ctx.session?.isOnline) {
        this._scoreSyncT = 0;
        const list = [];
        for (const car of this.cars.values()) if (car.isLocal) list.push(this.scoring.snapshot(car));
        if (list.length) try { this.ctx.replicator?.sendEvent?.('mode:score', { list }); } catch {}
      }
    }
    if (this.blood) { try { this.blood.fixedUpdate(dt); } catch (e) { console.error('[mode] blood', e); } }
  }

  /** BLOOD MODE street crowd (src/blood): circuits only (no derby arena, no stunt stadium). */
  _bloodFrame(dt) {
    if (!this.blood && !this._bloodOff && this.track) {
      if (this.track.path && !this.track.isArena && this.kind !== 'stunt' && this.kind !== 'derby') {
        try { this.blood = new BloodSystem(this); } catch (e) { console.error('[mode] blood init', e); this._bloodOff = true; }
      } else this._bloodOff = true;
    }
    if (this.blood) { try { this.blood.update(dt); } catch (e) { console.error('[mode] blood', e); } }
  }

  update(dt, alpha) {
    const inp = this.ctx.input;
    if (inp && this.inputEnabled && inp.pressed?.('reset')) this._resetRequested = true;
    if (!this.started && this.startAt !== null && !this.isAttract) {
      const secs = Math.ceil(this.countdown());
      if (secs <= 3 && secs >= 1 && secs !== this._lastBeep) { this._lastBeep = secs; try { this.ctx.audio.play('countdown'); } catch {} }
    }
    if (this.message && this.time > this._messageUntil) this.message = null;
    for (const car of this.cars.values()) {
      try { car.update(dt, alpha); } catch (e) { console.error('[mode] car.update', e && e.stack || e); }
      const cs = this.carState.get(car.id);
      if (cs && cs.ghost) {
        // translucent, gently pulsing (blink only for cars without a mesh tree to restyle)
        if (cs.blink) { if (car.object) car.object.visible = (Math.floor(this.time * 14) & 1) === 0; }
        else setCarGhostLook(car, true, 0.32 + 0.18 * (0.5 + 0.5 * Math.sin(this.time * 7)));
      }
    }
    if (this._ghostWarm && this.started) { this.ctx.scene?.remove(this._ghostWarm); this._ghostWarm.geometry.dispose(); this._ghostWarm = null; }
    try { this.track?.update(dt, this.ctx.camera); } catch (e) { console.error('[mode] track.update', e); }
    this._bloodFrame(dt);
    this._updateSlowmo();
    this._debugHooks(dt);
    this._safe(() => this._ghostTestStep());
    if (this._cpuLog) this._safe(() => this._cpuLog.update(dt));
    if (this.started) {
      this._specLogT += dt;
      if (this._specLogT > 30) { this._specLogT = 0; this._logSpectacle(); }
    }
  }

  _logSpectacle() {
    const a = args();
    if (!(a.stats || a.aiLog) || !this.spectacle) return;
    const s = this.spectacle;
    const by = Object.entries(s.blastsBy).map(([k, v]) => `${k}:${v}`).join(',');
    console.log(`[mode] spectacle t=${this.elapsed.toFixed(0)}s wrecks=${s.wrecks} explodes=${s.explodes} ejections=${s.ejections} blasts=${s.blasts}(${by}) bigHits=${s.bigHits} respawns=${s.respawns} local: wrecks=${s.localWrecks} ejects=${s.localEjects} dmgTaken=${s.localDamage.toFixed(2)}`);
  }

  /** Automated-test hooks: --hudDump=<sec> logs getHudState() once; --modeTest=wreck|eject forces a crash at 6 s. */
  _debugHooks(dt) {
    const a = args();
    if (this._testRag) { try { this._testRag.fixedUpdate?.(dt); this._testRag.update?.(dt); } catch {} }
    if (a.hudDump && !this._hudDumped && this.started && this.elapsed > parseFloat(a.hudDump)) {
      this._hudDumped = true;
      try {
        console.log('[mode] hud ' + JSON.stringify(this.getHudState(), (k, v) => (Array.isArray(v) && v.length > 6 ? [...v.slice(0, 3), `...(${v.length})`] : (typeof v === 'number' ? Math.round(v * 100) / 100 : v))));
      } catch (e) { console.error('[mode] hud dump failed', e); }
    }
    const car = this.localCar;
    if (a.modeTest && car && car.isLocal && this.started && !this._testDone && this.elapsed > 6) {
      this._testDone = true;
      if (a.modeTest === 'wreck') { console.log('[mode] test: wrecking local car'); car.applyDamage?.(5); }
      else if (a.modeTest === 'takeover') {
        // simulate another peer taking over an AI car, then handing it back (ownership migration path)
        const st = this.ctx.session?.state; const ai = st && Object.values(st.players).find((p) => p.isAI);
        if (ai) {
          console.log(`[mode] test: ${ai.name} -> peerX`); ai.ownerId = 'peerX'; bus.emit('session:changed', { state: st });
          console.log(`[mode] test: ais=${this.ais.size} isLocal=${this.cars.get(ai.id)?.isLocal}`);
          setTimeout(() => {
            if (this._disposed) return;
            ai.ownerId = this.localId; ai.connected = true; bus.emit('session:changed', { state: st });
            console.log(`[mode] test: ${ai.name} back -> ais=${this.ais.size} isLocal=${this.cars.get(ai.id)?.isLocal}`);
          }, 3000);
        }
      } else if (a.modeTest === 'eject') {
        console.log('[mode] test: ejecting local driver');
        const vel = car.velocity.clone().add({ x: 0, y: 8, z: 0 });
        let rag = null; try { rag = car.ejectDriver?.(vel) || null; } catch {}
        if (!rag) {
          rag = new Ragdoll(this.ctx, { position: car.position.clone().add({ x: 0, y: 2.2, z: 0 }), velocity: vel, shirtColor: car.color });
          this._testRag = rag;
          bus.emit('driver:ejected', { car, ragdoll: rag, velocity: vel });
        }
      }
    }
  }

  /** Seconds left in countdown (or 0). */
  countdown() { return this.startAt === null ? 99 : Math.max(0, (this.startAt - this.ctx.net.time()) / 1000); }

  // ------------------------------------------------------------------ results / HUD
  getLocalResult() { return { playerId: this.localId }; }
  isOver() { return false; }

  /** Report a result for a car this peer owns that is not the local player's (AI / disconnected humans). */
  reportOwnedResult(result) {
    try { if (!this.isAttract && this.ctx.session?.state) this.ctx.session.reportResult(result); } catch (e) { console.error('[mode] reportResult', e); }
  }

  /** Name of the car the spectator camera currently watches. */
  spectateName() {
    const rig = this.ctx.cameraRig;
    const t = rig?.spectateTarget || rig?.specTarget || rig?.target;
    return t && t.name ? t.name : null;
  }

  getMinimap() {
    if (!this._minimap) {
      let pts = null, bounds = null;
      try {
        const mm = this.track?.getMinimap?.();
        if (Array.isArray(mm)) pts = mm;
        else if (mm && Array.isArray(mm.points)) { pts = mm.points; bounds = mm.bounds || null; }
      } catch (e) { console.error('[mode] getMinimap', e); }
      if (!pts && this.track?.path?.samples) {
        const S = this.track.path.samples; const step = Math.max(1, Math.floor(S.length / 160));
        pts = [];
        for (let i = 0; i < S.length; i += step) pts.push([S[i].position.x, S[i].position.z]);
      }
      if (!pts || !pts.length) return null;
      pts = pts.map((p) => (Array.isArray(p) ? p : [p.x, p.z ?? p.y]));
      if (!bounds) {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const [x, z] of pts) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
        const pad = Math.max(maxX - minX, maxZ - minZ) * 0.06 + 5;
        bounds = { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
      }
      this._minimap = { points: pts, bounds, cars: this._minimapCars };
    }
    const list = this._minimapCars;
    let i = 0;
    for (const car of this.cars.values()) {
      const cs = this.carState.get(car.id);
      if (cs && cs.out) continue;
      let o = list[i]; if (!o) { o = { x: 0, z: 0, color: '#fff', isLocal: false, id: '' }; list[i] = o; }
      o.x = car.position.x; o.z = car.position.z; o.color = car.color; o.isLocal = car === this.localCar; o.id = car.id;
      i++;
    }
    list.length = i;
    return this._minimap;
  }

  /** Common HUD fields (subclasses add theirs). Returns a reused object. */
  getHudState() {
    const h = this._hud;
    const c = this.localCar;
    h.kind = this.kind;
    h.countdown = this.countdown();
    h.started = this.started;
    if (c) {
      h.speedKmh = c.speedKmh || 0; h.rpm = c.rpm; h.maxRpm = c.maxRpm; h.gear = c.gear;
      h.nitro = c.nitro ?? 0; h.nitroActive = !!c.nitroActive; h.health = c.health ?? 1;
      const d = c.damage || {};
      h.damage.front = d.front || 0; h.damage.rear = d.rear || 0; h.damage.left = d.left || 0; h.damage.right = d.right || 0;
    } else {
      h.speedKmh = 0; h.rpm = 0; h.maxRpm = 1; h.gear = 0; h.nitro = 0; h.nitroActive = false; h.health = 1;
    }
    h.spectating = !!this.spectating || !c;
    h.spectateName = h.spectating ? this.spectateName() : null;
    h.combo = this.scoring && c ? this.scoring.getCombo(c) : null;
    h.score = this.scoring && c ? this.scoring.scoreOf(c) : 0;
    h.message = this.message;
    return h;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this.started) this._safe(() => this._logSpectacle());
    try { if (this.ctx.game?.loop) this.ctx.game.loop.timeScale = 1; this.ctx.audio?.setSlowmo?.(0); } catch {}
    this._clearFollow();
    if (this._testRag) { try { this._testRag.dispose(); } catch {} this._testRag = null; }
    this.subs.dispose();
    try { this._cpuLog?.dispose(); } catch {}
    try { this._offRespawnEvt?.(); this._offScoreEvt?.(); this._offDmgEvt?.(); } catch {}
    try { this.scoring?.dispose(); } catch (e) { console.error(e); }
    for (const ai of this.ais.values()) { try { ai.dispose?.(); } catch (e) { console.error(e); } }
    this.ais.clear();
    if (this._ghostWarm) { try { this.ctx.scene?.remove(this._ghostWarm); this._ghostWarm.geometry.dispose(); } catch {} this._ghostWarm = null; }
    for (const car of this.cars.values()) {
      try { this.ctx.audio.detachCar(car); } catch (e) { console.error(e); }
      try { this.ctx.fx.detachCar(car); } catch (e) { console.error(e); }
      try { this.ctx.replicator?.removeCar?.(car.id); } catch {}
      try { setCarGhostLook(car, false); } catch {} // per-car ghost material
      try { car.dispose(); } catch (e) { console.error(e); }
    }
    this.cars.clear();
    this.carState.clear();
    try { this.blood?.dispose(); } catch (e) { console.error(e); }
    this.blood = null;
    try { this.track?.dispose(); } catch (e) { console.error(e); }
  }
}
