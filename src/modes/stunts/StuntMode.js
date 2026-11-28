// Stunt events (kind 'stunt', def.stuntId) — PLAYED IN PARALLEL. Owned by MODES agent.
// Every peer runs its own local instance with only the local player's car. Other players' attempts arrive as replicator
// events 'stunt:attempt' {playerId, name, color, attempt, score, landing:[x,z]} and show as colored flags + live leaderboard.
// CPU opponents get deterministic seeded scores (same on every peer); the peer owning them reports their results.
//
// Attempt flow: runup (drive, nitro ok) -> EJECT near the ramp (auto at the lip / time limit) -> aim (slow-mo, up/down sets
// the launch angle) -> flight (steer = body english) -> scored (message, crowd, confetti, flag) -> next attempt / done.
import * as THREE from 'three';
import { Mode } from '../Mode.js';
import { bus } from '../../core/events.js';
import { args } from '../../core/env.js';
import { Car } from '../../vehicle/Car.js';
import { getSpec } from '../../vehicle/specs.js';
import { Ragdoll } from '../../ragdoll/Ragdoll.js';
import { makeRng } from '../../core/rng.js';
import { G, groups } from '../../physics/physics.js';
import { getStadiumBuilder } from './stadiumBridge.js';
import { getStunt } from './events.js';
import { makeChaseCam, makeOrbitCam } from '../cams.js';
import { makeLabelSprite, Disposer } from './art.js';

const ATTEMPTS = 3;
const ATTEMPT_TIME = 25;        // s of run-up before an automatic launch
const AIM_REAL_TIME = 1.8;      // s (real time) of slow-mo aiming
const AIM_SLOWMO = 0.25;
const FLIGHT_TIMEOUT = 14;
const SCORED_HOLD = 3.2;
const EVENT_TIME_LIMIT = 190;
const CAR_FLIGHT_GROUPS = groups(G.CAR, G.STATIC | G.PROP);
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();
const _rayO = { x: 0, y: 0, z: 0 }, _DOWN = { x: 0, y: -1, z: 0 }, GROUND_RAY = groups(G.WHEELRAY, G.STATIC);

export class StuntMode extends Mode {
  constructor(def, ctx) {
    super(def, ctx);
    ctx.allowEjection = false; // crashes don't eject in stunts; ejection happens on purpose
    this.stunt = getStunt(def.stuntId);
    this.attempt = 0;
    this.phase = 'runup';
    this.phaseT = 0;
    this.attemptT = 0;
    this.aimAngle = this.stunt.aim.def;
    this.ragdoll = null; this.ragOwned = false;
    this.R = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), prev: new THREE.Vector3(), t: 0, touchdown: null, touchdownT: 0, restT: 0 };
    this._touch = new THREE.Vector3();
    this.leader = new Map();   // playerId -> {id, name, color, isAI, isLocal, scores:[], best}
    this.aiPlans = [];         // {playerId, at, attempt, score, landing}
    this.markers = [];
    this.lastResult = null;
    this.D = new Disposer();
    this._ejectReq = false; this._launchReq = false;
    this._slowUntil = 0;
    this._lbPool = [];
    this._autoAngle = null;
    this._carGroups = null;
  }

  // ------------------------------------------------------------------ frame helpers (landing frame)
  toWorld(s, lat, y, out) {
    const L = this.L;
    return out.set(L.origin.x + L.dir.x * s + L.right.x * lat, y, L.origin.z + L.dir.z * s + L.right.z * lat);
  }
  /** Landing-frame coords of a world point. Returns a shared object unless `out` is given. */
  frameOf(p, out = null) {
    const L = this.L, dx = p.x - L.origin.x, dz = p.z - L.origin.z;
    const f = out || this._frame || (this._frame = { s: 0, lat: 0 });
    f.s = dx * L.dir.x + dz * L.dir.z; f.lat = dx * L.right.x + dz * L.right.z;
    return f;
  }
  makeLabel(lines, color, scale) { const l = makeLabelSprite(lines, { color, scale }); return l; }
  cheer() { try { this.ctx.audio.play('crowd_cheer', { volume: 0.9 }); } catch {} }
  flashSmall(text) { bus.emit('ui:message', { text, style: 'small', ms: 900 }); }
  ragdollBodies() {
    const r = this.ragdoll; if (!r) return [];
    if (Array.isArray(r.bodies) && r.bodies.length) return r.bodies;
    return r.pelvis ? [r.pelvis] : [];
  }

  async load() {
    const build = getStadiumBuilder();
    this.stadium = await build(this.ctx, { seed: this.def.seed || 1, timeOfDay: this.def.timeOfDay || 'day', variant: this.stunt.variant });
    const st = this.stadium;
    const dir = st.landing.direction.clone().setY(0).normalize();
    this.L = { origin: st.landing.origin.clone(), dir, right: new THREE.Vector3(-dir.z, 0, dir.x) };
    this.lipS = 0; // landing origin == lip (ground projection)
    this.runDir = dir.clone();
    this.startPos = st.start.position.clone();
    this.startQuat = st.start.quaternion.clone();
    // only the local player's car exists physically
    const players = this.ctx.session?.state?.players || {};
    const me = players[this.localId];
    if (me && !me.spectator) {
      const car = new Car({ ctx: this.ctx, spec: getSpec(me.carId), id: me.id, playerId: me.id, name: me.name, color: me.color, position: this.startPos, quaternion: this.startQuat, isLocal: true });
      car.setAuthority?.(true);
      this.cars.set(car.id, car);
      this.localCar = car;
      try { this.ctx.audio.attachCar(car); } catch (e) { console.error(e); }
      try { this.ctx.fx.attachCar(car); } catch (e) { console.error(e); }
      this._cs(car).ownerId = this.localId;
      this.ctx.cameraRig.setTarget(car);
    } else {
      this.spectating = true;
      this.ctx.cameraRig.setOverride(makeOrbitCam(this.toWorld(70, 0, 0, new THREE.Vector3()), { radius: 90, height: 40, speed: 0.06 }));
    }
    this.event = this.stunt.create(this);
    // leaderboard rows for every player
    for (const p of Object.values(players)) {
      if (!p || p.spectator) continue;
      this.leader.set(p.id, { id: p.id, name: p.name, color: p.color || '#ffffff', isAI: !!p.isAI, isLocal: p.id === this.localId, scores: [], best: null });
    }
    this._planAI(players);
    this._offAttempt = this.ctx.replicator?.onEvent?.('stunt:attempt', (d) => this._safe(() => this._onRemoteAttempt(d))) || null;
    this.autoplay = !!args().autodrive;
    this.attempt = 1;
    this._beginAttempt(true);
    console.log(`[mode] stunt: ${this.stunt.id} (${this.stunt.name}) loaded, players=${this.leader.size}, autoplay=${this.autoplay}`);
  }

  _planAI(players) {
    let ais = Object.values(players).filter((p) => p && p.isAI && !p.spectator).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (!ais.length && !this.ctx.session?.isOnline) {
      // solo stunt with no CPU players in the session: invite the house stunt crew (leaderboard only, not session results)
      const crew = [['Daredevil Dale', '#ff9500'], ['Kamikaze Kate', '#ff2d92'], ['Barrel Roll Bob', '#34c759'], ['Hang-Time Hannah', '#00c7be'], ['Ramp Champ Rick', '#af52de']];
      ais = crew.map(([name, color], i) => ({ id: 'house' + i, name, color, isAI: true, house: true }));
      for (const p of ais) this.leader.set(p.id, { id: p.id, name: p.name, color: p.color, isAI: true, isLocal: false, house: true, scores: [], best: null });
    }
    for (const p of ais) {
      const rng = makeRng(`${this.def.seed || 1}:stunt:${this.stunt.id}:${p.id}`);
      const skill = 0.35 + rng.next() * 0.6;
      for (let i = 0; i < ATTEMPTS; i++) {
        const a = this.event.aiAttempt(rng, skill, i);
        const at = 14 + i * 30 + rng.next() * 16;
        const w = this.toWorld(a.s, a.lat, 0, new THREE.Vector3());
        this.aiPlans.push({ playerId: p.id, at, attempt: i + 1, score: a.score, landing: [w.x, w.z], done: false });
      }
    }
    this.aiPlans.sort((a, b) => a.at - b.at);
  }

  // ------------------------------------------------------------------ attempts
  _beginAttempt(first = false) {
    this.phase = 'runup'; this.phaseT = 0; this.attemptT = 0;
    this.aimAngle = this.stunt.aim.def;
    this._ejectReq = false; this._launchReq = false; this._zoneShown = false;
    this._autoAngle = this.stunt.autoAngle[0] + Math.random() * (this.stunt.autoAngle[1] - this.stunt.autoAngle[0]);
    this._disposeRagdoll();
    try { this.event.reset(this.attempt - 1); } catch (e) { console.error('[stunt] reset', e); }
    const car = this.localCar;
    if (car) {
      this._restoreCarGroups();
      try { car.restoreDriver?.(); } catch {}
      car.model?.setDriverVisible?.(true);
      car.reset(this.startPos, this.startQuat, { repair: true });
      car.position.copy(this.startPos); car.quaternion.copy(this.startQuat); car.velocity.set(0, 0, 0); // visual state lags one frame otherwise
      car.controls.throttle = 0; car.controls.brake = 0; car.controls.nitro = false;
      car.nitro = Math.max(car.nitro ?? 0, 0.6);
      this.ctx.cameraRig.setOverride(null);
      this.ctx.cameraRig.setTarget(car);
      if (!first) { this.flash(`ATTEMPT ${this.attempt}/${ATTEMPTS}`, this.stunt.hint, 'big', 1600); bus.emit('car:respawn', { car }); }
    }
    console.log(`[mode] stunt: attempt ${this.attempt} runup`);
  }

  _enterAim(reason) {
    if (this.phase !== 'runup') return;
    this.phase = 'aim'; this.phaseT = 0;
    this._aimStartReal = performance.now();
    this._setSlowmo(AIM_SLOWMO);
    if (reason === 'time') this.flash('TIME!', 'Launching anyway!', 'warn', 1000);
    else this.flash('AIM!', 'UP / DOWN = angle   EJECT = launch', 'small', 1400);
    const car = this.localCar;
    this._aimCam = makeChaseCam(() => car.position, () => car.velocity, { dist: 9, height: 4.5, side: 3.5, lerp: 6, fov: 60, startFrom: this.ctx.camera.position.clone() });
    this.ctx.cameraRig.setOverride(this._aimCam);
    console.log(`[mode] stunt: aim (${reason})`);
  }

  _launch() {
    if (this.phase !== 'aim') return;
    const car = this.localCar;
    // horizontal heading from the car's velocity (or runway direction when slow)
    _v.copy(car.velocity); _v.y = 0;
    const hs = _v.length();
    if (hs < 3) _v.copy(this.runDir); else _v.multiplyScalar(1 / hs);
    const carSpeed = Math.max(hs, car.velocity.length());
    const speed = THREE.MathUtils.clamp(22 + carSpeed * 0.4, 22, 42);
    if (this.autoplay) {
      // autoplay aims at the event's target (with a little human error) so tests exercise the scoring paths
      let tgt = null; try { tgt = this.event.aimTarget?.() || null; } catch {}
      if (tgt) {
        const f = this.frameOf(car.position);
        const ang = this._solveAngle(f.s + 0.6, car.position.y + 2.1, speed, tgt.s, tgt.y);
        if (ang !== null) this.aimAngle = THREE.MathUtils.clamp(ang + (Math.random() - 0.5) * 2.5, this.stunt.aim.min, this.stunt.aim.max);
      }
    }
    const a = THREE.MathUtils.degToRad(this.aimAngle);
    const vel = new THREE.Vector3(_v.x * Math.cos(a) * speed, Math.sin(a) * speed, _v.z * Math.cos(a) * speed);
    let rag = null;
    try { rag = car.ejectDriver?.(vel.clone()) || null; } catch (e) { console.error('[stunt] ejectDriver', e); rag = null; }
    this.ragOwned = !rag;
    if (!rag) {
      _v2.copy(car.position).addScaledVector(car.forward, 0.6); _v2.y += 2.1;
      rag = new Ragdoll(this.ctx, { position: _v2.clone(), quaternion: car.quaternion.clone(), velocity: vel, shirtColor: car.color });
      car.model?.setDriverVisible?.(false);
      bus.emit('driver:ejected', { car, ragdoll: rag, velocity: vel, stunt: true });
    }
    this.ragdoll = rag;
    // through the windshield! glass, crunch, shake
    try {
      _v2.copy(car.position).addScaledVector(car.forward, 1.2); _v2.y += 1.2;
      this.ctx.fx?.glass?.(_v2.clone(), vel.clone().multiplyScalar(0.5));
      this.ctx.audio.play('glass', { position: _v2, volume: 1 });
      bus.emit('camera:shake', { intensity: 0.45, duration: 0.35 });
    } catch {}
    // the car slams on the brakes as the driver leaves; it no longer collides with the ragdoll / targets' flyer
    this._setCarGroups(car);
    try {
      const lv = car.body.linvel();
      car.body.setLinvel({ x: lv.x * 0.45, y: Math.min(lv.y, 2), z: lv.z * 0.45 }, true);
    } catch {}
    car.controls.throttle = 0; car.controls.brake = 1; car.controls.handbrake = true; car.controls.nitro = false;
    this._setSlowmo(1);
    const R = this.R;
    this._readRag(R.pos, R.vel);
    { const lf = this.frameOf(R.pos); console.log(`[mode] stunt: launch at s=${lf.s.toFixed(1)} y=${R.pos.y.toFixed(1)} vel=${R.vel.x.toFixed(1)},${R.vel.y.toFixed(1)},${R.vel.z.toFixed(1)}`); }
    R.prev.copy(R.pos); R.t = 0; R.touchdown = null; R.touchdownT = 0; R.restT = 0;
    try { this.event.onLaunch(); } catch (e) { console.error(e); }
    this.phase = 'flight'; this.phaseT = 0;
    const getP = () => this.R.pos, getV = () => this.R.vel;
    this._flightCam = makeChaseCam(getP, getV, { dist: 10, height: 3.8, side: 3, lerp: 3.2, fov: 66, startFrom: this.ctx.camera.position.clone() });
    this.ctx.cameraRig.setOverride(this._flightCam);
    try { this.ctx.audio.play('crowd_cheer', { volume: 0.5 }); } catch {}
    console.log(`[mode] stunt: launch angle=${this.aimAngle.toFixed(1)} speed=${speed.toFixed(1)} (car ${carSpeed.toFixed(1)} m/s) fallbackRagdoll=${this.ragOwned}`);
  }

  /** Low launch angle (deg) that passes through (s1, y1) from (s0, y0) at speed v, or null. */
  _solveAngle(s0, y0, v, s1, y1) {
    const g = -(this.ctx.physics.gravityY || -12.26), x = s1 - s0, y = y1 - y0;
    if (x <= 1) return null;
    const a = g * x * x / (2 * v * v), disc = x * x - 4 * a * (y + a);
    if (disc < 0) return null;
    return THREE.MathUtils.radToDeg(Math.atan((x - Math.sqrt(disc)) / (2 * a)));
  }

  /** Never get stuck in slow-mo aiming: a failed launch scores 0 and moves on. */
  _safeLaunch() {
    try { this._launch(); } catch (e) {
      console.error('[stunt] launch failed', e && e.stack || e);
      this._setSlowmo(1);
      this.phase = 'scored'; this.phaseT = 0;
      this.lastResult = { score: 0, text: 'NO LAUNCH', sub: '', landing: { x: 0, z: 0 } };
      const row = this.leader.get(this.localId); if (row) { row.scores.push(0); if (row.best === null) row.best = 0; }
      this.ctx.cameraRig.setOverride(null);
    }
  }

  _setCarGroups(car) {
    if (this._carGroups || !car.body) return;
    try {
      this._carGroups = [];
      for (let i = 0; i < car.body.numColliders(); i++) { const c = car.body.collider(i); this._carGroups.push([c, c.collisionGroups()]); c.setCollisionGroups(CAR_FLIGHT_GROUPS); }
    } catch (e) { this._carGroups = null; }
  }
  _restoreCarGroups() {
    if (!this._carGroups) return;
    for (const [c, g] of this._carGroups) { try { c.setCollisionGroups(g); } catch {} }
    this._carGroups = null;
  }

  _readRag(pos, vel) {
    const r = this.ragdoll; if (!r) return;
    const b = r.pelvis;
    if (b) {
      try { const t = b.translation(), v = b.linvel(); pos.set(t.x, t.y, t.z); vel.set(v.x, v.y, v.z); return; } catch {}
    }
    const p = r.getPosition ? r.getPosition() : r.position;
    if (p) pos.copy(p);
    if (r.velocity) vel.copy(r.velocity);
  }

  _groundY(p) {
    _rayO.x = p.x; _rayO.y = p.y + 0.5; _rayO.z = p.z;
    const hit = this.ctx.physics.raycast(_rayO, _DOWN, 80, GROUND_RAY);
    return hit ? hit.point.y : (this.stadium.groundY ?? 0);
  }

  _finishAttempt(reason) {
    if (this.phase !== 'flight') return;
    let res;
    try { res = this.event.result(this.R); } catch (e) { console.error('[stunt] result', e); res = { score: 0, text: 'OOPS', sub: '', landing: { x: this.R.pos.x, z: this.R.pos.z } }; }
    res.score = Math.max(0, Number(res.score) || 0);
    this.lastResult = res;
    this.phase = 'scored'; this.phaseT = 0;
    const row = this.leader.get(this.localId);
    const prevBest = row ? row.best : null;
    if (row) { row.scores.push(res.score); row.best = row.best === null ? res.score : Math.max(row.best, res.score); }
    this._rankFrame = -1;
    const pb = prevBest !== null && res.score > prevBest;
    this.flash(res.text, (pb ? 'NEW PERSONAL BEST!  ' : '') + (res.sub || ''), res.great || pb ? 'good' : 'big', 2800);
    try { this.ctx.audio.play(res.great ? 'crowd_cheer' : res.score > 0 ? 'score' : 'crowd_groan', { volume: 0.9 }); } catch {}
    if (res.great) try { this.ctx.fx?.confetti?.(new THREE.Vector3(res.landing.x, (this.stadium.groundY ?? 0) + 1, res.landing.z)); } catch {}
    const me = this.leader.get(this.localId);
    this._addMarker(me ? me.name : 'YOU', me ? me.color : '#ffffff', res.score, res.landing.x, res.landing.z, true);
    const payload = { playerId: this.localId, name: me ? me.name : 'Player', color: me ? me.color : '#fff', attempt: this.attempt, score: res.score, landing: [res.landing.x, res.landing.z] };
    try { this.ctx.replicator?.sendEvent?.('stunt:attempt', payload); } catch (e) { console.error(e); }
    console.log(`[mode] stunt: attempt ${this.attempt} scored ${res.score} (${res.text}) [${reason}]`);
  }

  _addMarker(name, color, score, x, z, isLocal) {
    const D = this.D;
    if (!this._flagGeo) {
      this._flagGeo = D.add(new THREE.CylinderGeometry(0.15, 0.15, 7, 6)); this._flagGeo.translate(0, 3.5, 0);
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.Float32BufferAttribute([0, 7, 0, 0, 5.2, 0, 0, 6.1, 3.2, 0, 7, 0, 0, 6.1, 3.2, 0, 5.2, 0], 3));
      fg.computeVertexNormals(); this._clothGeo = D.add(fg);
      this._poleMat = D.add(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }));
      this._flagMats = new Map();
    }
    let fm = this._flagMats.get(color);
    if (!fm) { fm = D.add(new THREE.MeshStandardMaterial({ color, roughness: 0.6, side: THREE.DoubleSide, emissive: color, emissiveIntensity: 0.25 })); this._flagMats.set(color, fm); }
    const y = this.stadium.groundY ?? 0;
    const grp = new THREE.Group();
    grp.position.set(x, y, z);
    const pole = new THREE.Mesh(this._flagGeo, this._poleMat); pole.castShadow = true; grp.add(pole);
    const cloth = new THREE.Mesh(this._clothGeo, fm); cloth.castShadow = true; grp.add(cloth);
    const unit = this.stunt.unit === 'm' ? ' M' : '';
    const label = makeLabelSprite([String(name).slice(0, 14).toUpperCase(), `${fmtScore(score, this.stunt.unit)}${unit}`], isLocal ? { color, scale: 7.5 } : { color, scale: 6, width: 320, height: 100 });
    label.sprite.position.set(0, 9.6, 0);
    grp.add(label.sprite);
    this.ctx.scene.add(grp);
    this.markers.push({ grp, label });
    while (this.markers.length > 60) { const m = this.markers.shift(); this.ctx.scene.remove(m.grp); m.label.dispose(); }
  }

  _onRemoteAttempt(d) {
    if (!d || d.playerId === this.localId) return;
    let row = this.leader.get(d.playerId);
    if (!row) { row = { id: d.playerId, name: d.name || 'Player', color: d.color || '#ffffff', isAI: false, isLocal: false, scores: [], best: null }; this.leader.set(d.playerId, row); }
    const sc = Math.max(0, Number(d.score) || 0);
    if (row.scores.length < ATTEMPTS + 2) row.scores.push(sc);
    row.best = row.best === null ? sc : Math.max(row.best, sc);
    this._rankFrame = -1;
    if (Array.isArray(d.landing)) this._addMarker(row.name, row.color, sc, +d.landing[0] || 0, +d.landing[1] || 0, false);
    if (this.localCar && this.phase !== 'flight' && this.time - (this._lastFeedAt ?? -9) > 2) {
      this._lastFeedAt = this.time;
      this.flashSmall(`${row.name}: ${fmtScore(sc, this.stunt.unit)}${this.stunt.unit === 'm' ? ' m' : ''}`);
    }
  }

  _revealAI(all = false) {
    for (const plan of this.aiPlans) {
      if (plan.done || (!all && plan.at > this.elapsed)) continue;
      plan.done = true;
      const row = this.leader.get(plan.playerId);
      if (!row) continue;
      row.scores.push(plan.score);
      row.best = row.best === null ? plan.score : Math.max(row.best, plan.score);
      this._rankFrame = -1;
      this._addMarker(row.name, row.color, plan.score, plan.landing[0], plan.landing[1], false);
    }
  }

  _disposeRagdoll() {
    if (!this.ragdoll) return;
    if (this.ragOwned) { try { this.ragdoll.dispose(); } catch (e) { console.error(e); } }
    this.ragdoll = null; this.ragOwned = false;
  }

  _setSlowmo(scale, realSeconds = 0) {
    const loop = this.ctx.game?.loop;
    if (loop) loop.timeScale = scale;
    try { this.ctx.audio.setSlowmo?.(scale < 1 ? 1 - scale : 0); } catch {}
    this._slowUntil = realSeconds > 0 ? performance.now() + realSeconds * 1000 : 0;
  }

  getRespawnTransform() { return { position: this.startPos, quaternion: this.startQuat }; }
  // the stunt flow owns the car: no automatic wreck/eject respawns (the car is reset + repaired every attempt)
  onCarWrecked(car) { this._cs(car).wrecks++; }
  onDriverEjected(car, ragdoll) {}
  _checkAutoRespawn(car, cs, dt) { if (this.phase === 'runup') super._checkAutoRespawn(car, cs, dt); }

  // ------------------------------------------------------------------ loop
  applyLocalInput(dt) {
    const car = this.localCar; if (!car) return;
    if (this.phase === 'runup') {
      if (this.autoplay) { this._autopilot(car); return; }
      super.applyLocalInput(dt);
      return;
    }
    const inp = this.ctx.input.getDriveInput(dt);
    if (this.phase === 'aim') {
      car.controls.throttle = 1; car.controls.brake = 0; car.controls.handbrake = false;
      car.controls.steer = this.inputEnabled && !this.autoplay ? inp.steer * 0.5 : 0;
      car.controls.nitro = false;
      this._aimInput = this.inputEnabled && !this.autoplay ? inp.aimUp : 0;
    } else if (this.phase === 'flight' && this.ragdoll && this.inputEnabled) {
      // body english: steer left/right, lean forward/back
      const st = this.autoplay ? 0 : inp.steer, fb = this.autoplay ? 0 : (inp.throttle - inp.brake);
      if (st || fb) {
        const L = this.L;
        _v.set(L.right.x * st * 1.4 + L.dir.x * fb * 0.7, 0, L.right.z * st * 1.4 + L.dir.z * fb * 0.7);
        try { this.ragdoll.steer?.(_v, dt); } catch {}
      }
    }
  }

  _autopilot(car) {
    const c = car.controls;
    if (!this.started) { c.throttle = 0; c.brake = 1; c.handbrake = true; return; }
    const L = this.L;
    const lat = (car.position.x - this.startPos.x) * L.right.x + (car.position.z - this.startPos.z) * L.right.z;
    const fr = car.forward.x * L.right.x + car.forward.z * L.right.z;
    c.steer = THREE.MathUtils.clamp(-(lat * 0.12 + fr * 2.8), -1, 1);
    c.throttle = 1; c.brake = 0; c.handbrake = false;
    c.nitro = car.speedKmh > 30;
    const s = this.frameOf(car.position).s;
    if (s > -6) this._ejectReq = true; // eject right at the lip
  }

  fixedUpdate(dt) {
    super.fixedUpdate(dt);
    if (!this.started) return;
    this.phaseT += dt;
    const car = this.localCar;
    if (car && this.phase === 'runup') {
      this.attemptT += dt;
      const f = this.frameOf(car.position);
      const canEject = f.s > -90; // within ~90 m of the lip
      if (canEject && !this._zoneShown && !this.autoplay) { this._zoneShown = true; bus.emit('ui:message', { text: 'EJECT ZONE!', sub: 'Press E / RB to launch yourself', style: 'small', ms: 1500 }); }
      if (this.attemptT < 0.5) this._ejectReq = false; // fresh attempt: ignore stale requests
      if (this._ejectReq && canEject) this._enterAim('button');
      else if (f.s > -0.5 || (car.airborne && f.s > -8)) this._enterAim('lip');
      else if (this.attemptT > ATTEMPT_TIME) this._enterAim('time');
      else if (car.position.y < (this.stadium.groundY ?? 0) - 8) this._enterAim('fell');
      this._ejectReq = false;
    }
  }

  postPhysics(dt) {
    super.postPhysics(dt);
    if (this.phase !== 'flight' || !this.ragdoll) return;
    const R = this.R;
    if (this.ragOwned) { try { this.ragdoll.fixedUpdate(dt); } catch (e) { console.error(e); } }
    R.prev.copy(R.pos);
    this._readRag(R.pos, R.vel);
    R.t += dt;
    const sp = R.vel.length();
    R.restT = sp < 0.8 ? R.restT + dt : 0;
    if (!R.touchdown && R.t > 0.25) {
      const gy = this._groundY(R.pos);
      if (R.pos.y - gy < 0.95 && R.vel.y < 1) {
        R.touchdown = this._touch.copy(R.pos); R.touchdownT = R.t;
        const tf = this.frameOf(R.pos);
        console.log(`[mode] stunt: touchdown s=${tf.s.toFixed(1)} lat=${tf.lat.toFixed(1)} t=${R.t.toFixed(2)} v=${R.vel.length().toFixed(1)}`);
        this._setSlowmo(0.3, 0.8);
        if (this._flightCam) { this._flightCam.state.orbitSpeed = 0.7; this._flightCam.state.lerp = 2; }
        try { this.ctx.audio.play('ragdoll_thud', { position: R.pos, volume: 1 }); } catch {}
        this.ctx.fx?.dust?.(R.pos.clone(), 1);
        bus.emit('camera:shake', { intensity: 0.35, duration: 0.3 });
      }
    }
    try { this.event.step(dt, R); } catch (e) { console.error('[stunt] step', e); }
    let done = false;
    try { done = !!this.event.done(R); } catch (e) { console.error(e); }
    if (done) this._finishAttempt('event');
    else if (R.touchdown && R.restT > 1.0) this._finishAttempt('rest');
    else if (R.t > FLIGHT_TIMEOUT) this._finishAttempt('timeout');
    else if (R.pos.y < -30) this._finishAttempt('fell');
  }

  update(dt, alpha) {
    this._frameNo = (this._frameNo || 0) + 1;
    super.update(dt, alpha);
    // out of event time: wrap up whatever we have so the result gets reported (never hold the session)
    if (this.started && this.localCar && this.phase !== 'done' && this.elapsed > EVENT_TIME_LIMIT - 3) this._enterDone();
    if (this.ctx.game?.paused) { // offline pause: freeze real-time aim timer too
      const realMs = dt / Math.max(0.05, this.ctx.game?.loop?.timeScale || 1) * 1000; // update() gets time-scaled dt
      if (this._aimStartReal) this._aimStartReal += realMs;
      if (this._slowUntil) this._slowUntil += realMs;
      return;
    }
    const inp = this.ctx.input;
    const en = this.inputEnabled;
    this._updateIntro();
    if (this.phase === 'runup' && en && inp.pressed?.('eject') && this.started) {
      this._ejectReq = true;
      if (this.localCar && this.frameOf(this.localCar.position).s <= -90) this.flashSmall('TOO EARLY! Get closer to the ramp');
    }
    if (this.phase === 'aim') {
      const realT = (performance.now() - this._aimStartReal) / 1000;
      const realDt = Math.min(0.1, dt / Math.max(0.05, this.ctx.game?.loop?.timeScale || 1));
      const { min, max } = this.stunt.aim;
      if (this.autoplay) {
        this.aimAngle += (this._autoAngle - this.aimAngle) * Math.min(1, realDt * 6);
        if (realT > 0.7) this._safeLaunch();
      } else {
        this.aimAngle = THREE.MathUtils.clamp(this.aimAngle + (this._aimInput || 0) * 55 * realDt, min, max);
        if ((en && realT > 0.12 && inp.pressed?.('eject')) || realT > AIM_REAL_TIME) this._safeLaunch();
      }
    }
    this._updateArc();
    if (this.stunt.recordLine) this._updateRecordLine();
    if (this._slowUntil && performance.now() > this._slowUntil) this._setSlowmo(1);
    if (this.ragdoll && this.ragOwned) { try { this.ragdoll.update(dt); } catch (e) { console.error(e); } }
    if (this.phase === 'scored' && this.phaseT > SCORED_HOLD) {
      if (this.attempt >= ATTEMPTS) this._enterDone();
      else {
        this.attempt++;
        try { this._beginAttempt(); } catch (e) { console.error('[stunt] beginAttempt failed', e && e.stack || e); this._enterDone(); }
      }
    }
    if (this.started) this._revealAI(this.localFinished && this.phaseT > 1);
    try { this.event?.update(dt); } catch (e) { console.error('[stunt] event.update', e); }
    try { this.stadium?.update(dt, this.ctx.camera); } catch (e) { console.error('[stunt] stadium.update', e); }
  }

  /** Dotted launch-arc preview during aiming (first ~45% of the flight, so it hints without solving). */
  _updateArc() {
    const car = this.localCar;
    const show = this.phase === 'aim' && !!car;
    if (!this._arc) {
      if (!show) return;
      const N = 36;
      const g = this.D.add(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
      const m = this.D.add(new THREE.PointsMaterial({ color: 0xffe14a, size: 0.55, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false, fog: false }));
      this._arc = new THREE.Points(g, m);
      this._arc.frustumCulled = false; this._arc.renderOrder = 5;
      this.ctx.scene.add(this._arc);
    }
    this._arc.visible = show;
    if (!show) return;
    _v.copy(car.velocity); _v.y = 0;
    const hs = _v.length();
    if (hs < 3) _v.copy(this.runDir); else _v.multiplyScalar(1 / hs);
    const speed = THREE.MathUtils.clamp(22 + Math.max(hs, car.velocity.length()) * 0.4, 22, 42);
    const a = THREE.MathUtils.degToRad(this.aimAngle);
    const vx = _v.x * Math.cos(a) * speed, vz = _v.z * Math.cos(a) * speed, vy = Math.sin(a) * speed;
    const g = -(this.ctx.physics.gravityY || -12.26);
    const x0 = car.position.x + car.forward.x * 0.6, y0 = car.position.y + 2.1, z0 = car.position.z + car.forward.z * 0.6;
    const gy = this.stadium.groundY ?? 0;
    const tLand = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * (y0 - gy)))) / g;
    const T = tLand * 0.45;
    const arr = this._arc.geometry.attributes.position.array, N = arr.length / 3;
    for (let i = 0; i < N; i++) {
      const t = (i + 1) / N * T;
      arr[i * 3] = x0 + vx * t; arr[i * 3 + 1] = y0 + vy * t - 0.5 * g * t * t; arr[i * 3 + 2] = z0 + vz * t;
    }
    this._arc.geometry.attributes.position.needsUpdate = true;
  }

  /** "TO BEAT" line across the field at the current leader's distance (distance events). */
  _updateRecordLine() {
    const top = this._ranked()[0];
    const best = top && top.best > 0 ? top.best : null;
    const key = best === null ? '' : `${top.id}:${best}`;
    if (key === this._recordKey) return;
    this._recordKey = key;
    if (!this._record) {
      const g = this.D.add(new THREE.BoxGeometry(this.stadium.landing.width * 0.85 || 100, 0.12, 1.4));
      const m = this.D.add(new THREE.MeshStandardMaterial({ color: 0xff2d92, emissive: 0xff2d92, emissiveIntensity: 0.8, roughness: 0.4 }));
      this._record = { mesh: new THREE.Mesh(g, m), label: null };
      this.ctx.scene.add(this._record.mesh);
    }
    const r = this._record;
    r.mesh.visible = best !== null;
    if (r.label) { this.ctx.scene.remove(r.label.sprite); r.label.dispose(); r.label = null; }
    if (best === null) return;
    const gy = this.stadium.groundY ?? 0;
    this.toWorld(best, 0, gy + 0.08, r.mesh.position);
    r.mesh.rotation.set(0, Math.atan2(this.L.dir.x, this.L.dir.z), 0);
    r.label = makeLabelSprite(['TO BEAT', `${String(top.name).toUpperCase().slice(0, 14)} ${fmtScore(best, this.stunt.unit)} M`], { color: '#ff2d92', scale: 12 });
    this.toWorld(best, -(this.stadium.landing.width * 0.3 || 30), gy + 6, r.label.sprite.position);
    this.ctx.scene.add(r.label.sprite);
  }

  /** Cinematic fly-in during the first countdown: target overview -> behind the car. */
  _updateIntro() {
    const car = this.localCar;
    const rig = this.ctx.cameraRig;
    if (!car || this.started || this.startAt === null) {
      if (this._introCam && this._introActive) { rig.setOverride(null); rig.setTarget(car); }
      this._introCam = null; this._introActive = false;
      return;
    }
    if (!this._introCam) {
      const from = this.toWorld(130, 45, 32, new THREE.Vector3());
      const fromLook = this.toWorld(70, 0, 4, new THREE.Vector3());
      const st = { from, fromLook, pos: new THREE.Vector3(), look: new THREE.Vector3(), to: new THREE.Vector3(), toLook: new THREE.Vector3() };
      this._introCam = (cam) => {
        const cd = this.countdown();
        const k = THREE.MathUtils.smoothstep(1 - Math.min(1, cd / 3.4), 0, 1);
        st.to.copy(car.position).addScaledVector(this.runDir, -8); st.to.y += 3;
        st.toLook.copy(car.position).addScaledVector(this.runDir, 4); st.toLook.y += 1;
        st.pos.lerpVectors(st.from, st.to, k); st.pos.y += Math.sin(k * Math.PI) * 16;
        st.look.lerpVectors(st.fromLook, st.toLook, THREE.MathUtils.smoothstep(Math.min(1, k * 1.7), 0, 1));
        cam.position.copy(st.pos); cam.lookAt(st.look);
        return true;
      };
      rig.setOverride(this._introCam);
      this._introActive = true;
    }
  }

  _enterDone() {
    if (this.phase === 'done') return;
    this._setSlowmo(1);
    this.phase = 'done'; this.phaseT = 0;
    this._disposeRagdoll();
    this.localFinished = true;
    this.spectating = true;
    const row = this.leader.get(this.localId);
    this.flash('ALL DONE!', `Best: ${fmtScore(row?.best ?? 0, this.stunt.unit)}${this.stunt.unit === 'm' ? ' m' : ' pts'}`, 'good', 2500);
    this.setMessage('Waiting for the other stuntmen...', 9999);
    this.ctx.cameraRig.setOverride(makeOrbitCam(this._markerCenter(), { radius: 50, height: 30, speed: 0.08, lookY: 2 }));
    if (this.ctx.session?.isLeader) this._reportAI();
    console.log(`[mode] stunt: done, best=${row?.best}`);
  }

  /** Centroid of the landing flags (where the action was), for the end-of-event orbit cam. */
  _markerCenter() {
    const c = new THREE.Vector3(); let n = 0;
    for (const m of this.markers) { c.add(m.grp.position); n++; }
    if (!n) return this.toWorld(80, 0, 0, c);
    c.multiplyScalar(1 / n); c.y = this.stadium.groundY ?? 0;
    return c;
  }

  _ranked() {
    const rows = this._rankRows || (this._rankRows = []);
    // leaderboard rows only change on attempts; re-sort at most once per frame (HUD + record line both ask)
    if (this._rankFrame === this._frameNo && rows.length === this.leader.size) return rows;
    this._rankFrame = this._frameNo;
    rows.length = 0;
    for (const r of this.leader.values()) rows.push(r);
    rows.sort((a, b) => (b.best ?? -1) - (a.best ?? -1));
    return rows;
  }

  _reportAI() {
    this._revealAI(true);
    const players = this.ctx.session?.state?.players || {};
    const ranked = this._ranked();
    ranked.forEach((row, i) => {
      const p = players[row.id];
      if (!row.isAI || !p || p.ownerId !== this.localId) return;
      this.reportOwnedResult({ playerId: row.id, rank: i + 1, score: row.best ?? 0, dnf: false, detail: { kind: 'stunt', stuntId: this.stunt.id, unit: this.stunt.unit, attempts: row.scores.slice() } });
    });
  }

  getLocalResult() {
    const row = this.leader.get(this.localId);
    if (!row || !this.localCar) return { playerId: this.localId, rank: 99, dnf: true, spectator: true };
    const rank = this._ranked().indexOf(row) + 1;
    return { playerId: this.localId, rank, score: row.best ?? 0, dnf: row.scores.length === 0, detail: { kind: 'stunt', stuntId: this.stunt.id, unit: this.stunt.unit, attempts: row.scores.slice() } };
  }

  isOver() {
    if (!this.started) return false;
    let over = this.elapsed > EVENT_TIME_LIMIT;
    if (!over) {
      const st = this.ctx.session?.state;
      const players = st?.players || {};
      const results = st?.results || [];
      let all = true;
      for (const p of Object.values(players)) {
        if (!p || p.isAI || p.spectator || p.connected === false) continue;
        if (!results.some((r) => r && r.playerId === p.id)) { all = false; break; }
      }
      const localOk = !this.localCar || this.phase === 'done';
      if (all && localOk) { if (this._allAt === undefined) this._allAt = this.elapsed; } else this._allAt = undefined;
      over = this._allAt !== undefined && this.elapsed - this._allAt > 4;
    }
    if (over && !this._finalized) { this._finalized = true; this._reportAI(); console.log('[mode] stunt: over'); }
    return over;
  }

  getHudState() {
    const h = super.getHudState();
    if (this.phase !== 'runup' && this.phase !== 'aim') { h.speedKmh = 0; h.nitroActive = false; } // driverless car tumbling around
    if (!h.stunt) h.stunt = { leaderboard: [] };
    const s = h.stunt;
    const row = this.leader.get(this.localId);
    s.name = this.stunt.name; s.id = this.stunt.id; s.attempt = Math.min(this.attempt, ATTEMPTS); s.attempts = ATTEMPTS;
    s.phase = this.phase; s.aimAngle = this.aimAngle; s.aimMin = this.stunt.aim.min; s.aimMax = this.stunt.aim.max;
    s.lastScore = this.lastResult ? this.lastResult.score : null; s.lastText = this.lastResult ? this.lastResult.text : null;
    s.best = row ? row.best : null; s.unit = this.stunt.unit; s.hint = this.stunt.hint;
    s.attemptTimeLeft = this.phase === 'runup' && this.started ? Math.max(0, ATTEMPT_TIME - this.attemptT) : null;
    s.distanceToRamp = this.localCar && this.phase === 'runup' ? Math.max(0, -this.frameOf(this.localCar.position).s) : null;
    s.canEject = this.phase === 'runup' && s.distanceToRamp !== null && s.distanceToRamp < 90;
    s.label = this.event?.label ? this.event.label() : null;
    s.timeLeft = Math.max(0, EVENT_TIME_LIMIT - this.elapsed);
    const ranked = this._ranked();
    for (let i = 0; i < ranked.length; i++) {
      const r = ranked[i];
      let o = this._lbPool[i]; if (!o) { o = {}; this._lbPool[i] = o; }
      o.name = r.name; o.best = r.best; o.isLocal = r.isLocal; o.isAI = r.isAI; o.color = r.color; o.attempts = r.scores.length; o.id = r.id;
    }
    this._lbPool.length = ranked.length;
    s.leaderboard = this._lbPool;
    h.position = row ? ranked.indexOf(row) + 1 : 0;
    h.total = ranked.length;
    h.score = row && row.best !== null ? row.best : 0;
    return h;
  }

  dispose() {
    this._setSlowmo(1);
    this._restoreCarGroups();
    this._disposeRagdoll();
    try { this._offAttempt?.(); } catch {}
    if (this._arc) { this.ctx.scene.remove(this._arc); this._arc = null; }
    if (this._record) { this.ctx.scene.remove(this._record.mesh); if (this._record.label) { this.ctx.scene.remove(this._record.label.sprite); this._record.label.dispose(); } this._record = null; }
    for (const m of this.markers) { this.ctx.scene.remove(m.grp); m.label.dispose(); }
    this.markers.length = 0;
    try { this.event?.dispose(); } catch (e) { console.error(e); }
    this.D.dispose();
    super.dispose();
    try { this.stadium?.dispose(); } catch (e) { console.error(e); }
    this.ctx.allowEjection = true;
  }
}

function fmtScore(v, unit) {
  if (v === null || v === undefined) return '-';
  return unit === 'm' ? Number(v).toFixed(1) : String(Math.round(v));
}
