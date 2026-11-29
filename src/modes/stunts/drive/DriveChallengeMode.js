// DRIVING challenges (kind 'stunt', flow 'drive'; owned by MODES / FIX-DRIVESTUNTS) — PLAYED IN PARALLEL like every
// stunt event: each peer runs its own instance with only the local player's car. Unlike the eject-style StuntMode the
// driver keeps his seat: the attempt IS the drive (MOUNT MAYHEM hill climb, TIGHT SQUEEZE precision gates).
//
// Reused from the stunt plumbing (unchanged wire format): 'stunt:attempt' replicator events {playerId, name, color,
// attempt, score, landing:[x,z]} -> flags + live leaderboard on every peer; StuntGhosts (live translucent cars of the
// other humans, 'gst' channel); deterministic seeded CPU scores (same on every peer; the leader reports them);
// results {playerId, rank, score, dnf, detail:{kind:'stunt', stuntId, unit, attempts}}; the shared stunt HUD panel.
//
// Attempt flow (3 attempts, best counts): ready (car held on the start line; first attempt = the event countdown,
// later ones a 3-2-1) -> drive (the challenge runs: player or --autodrive autopilot) -> over (crash / roll-back /
// summit / last gate: score message, flag, orbit cam, ~3.4 s) -> next attempt | done (orbit / ghost glance, wait).
//
// challenge = stunt.create(mode) contract:
//   await build()                         venue + course (static colliders, meshes); sets challenge.start {position, quaternion}
//   resetAttempt(idx)                     put the course back (props, see-saw...) before attempt idx (0-based)
//   onStart()                             the drive begins (GO)
//   control(car, dt, manual)              post-process car.controls each fixed step of the drive (e.g. speed lock)
//   autopilot(car, dt)                    --autodrive: write car.controls (test player)
//   step(dt, car) -> null | reason        per fixed step of the drive; a string ends the attempt
//   result(reason) -> {score, text, sub, great, pos:{x,z}, title?}
//   hud(out)                              fill the overlay fields (see driveHud.js)
//   aiAttempt(rng, skill, idx) -> {score, pos:[x,z]}   seeded CPU attempt (same on every peer)
//   groundY(x, z)                         surface height for flags
//   overview() -> {center:Vector3, radius, height}    end-of-event orbit
//   intro() -> {from:Vector3, look:Vector3}            first-countdown fly-in start
//   maxTime (s per attempt), damageScale?, update(dt), fixedUpdate(dt), dispose()
import * as THREE from 'three';
import { Mode } from '../../Mode.js';
import { bus } from '../../../core/events.js';
import { args, ipcSendSync } from '../../../core/env.js';
import { Car } from '../../../vehicle/Car.js';
import { getSpec } from '../../../vehicle/specs.js';
import { makeRng } from '../../../core/rng.js';
import { makeChaseCam, makeOrbitCam } from '../../cams.js';
import { makeLabelSprite, Disposer } from '../art.js';
import { StuntGhosts } from '../ghosts.js';
import { getDriveStunt } from './catalog.js';
import { DriveHud } from './driveHud.js';

const ATTEMPTS = 3;
const READY_TIME = 2.4;          // s on the start line before attempts 2 and 3 (3-2-1)
const OVER_HOLD = 3.4;           // s the attempt result is shown
const EVENT_TIME_LIMIT = 222;    // s after GO (session stunt limit is 240 s)
const NO_TAGS = [];
const KBD_STEER = (() => { try { return !!args().kbdSteer; } catch { return false; } })();
const GHOST_PHASE = { ready: 'runup', drive: 'runup', over: 'scored' };

export class DriveChallengeMode extends Mode {
  constructor(def, ctx) {
    super(def, ctx);
    ctx.allowEjection = false; // you keep your seat in a driving challenge
    this.stunt = getDriveStunt(def.stuntId);
    this.attempt = 0;
    this.phase = 'ready';
    this.phaseT = 0;
    this.attemptT = 0;
    this.leader = new Map();   // playerId -> {id, name, color, isAI, isLocal, scores:[], best}
    this.aiPlans = [];
    this.markers = [];
    this.lastResult = null;
    this.D = new Disposer();
    this._lbPool = [];
    this._popups = [];
    this._hudData = { show: false };
    this.ragdoll = null; this.R = null; // (StuntGhosts reads these through the facade)
  }

  /** --driveShots=<prefix>: test screenshots at interesting moments (once per tag; challenge sections + attempt ends). */
  testShot(tag, delayMs = 0) {
    const pre = args().driveShots; if (!pre || typeof pre !== 'string') return;
    const key = `${this.attempt}:${tag}`; this._shots = this._shots || new Set();
    if (this._shots.has(key) || this._shots.size > 40) return; this._shots.add(key);
    const path = `${pre}_a${this.attempt}_${tag}.png`;
    setTimeout(() => { if (this._disposed) return; try { const r = ipcSendSync('capture', path); console.log(`[drive] shot ${r === true ? 'saved' : 'FAILED ' + r}: ${path}`); } catch (e) { console.error(e); } }, delayMs);
  }

  cheer() { try { this.ctx.audio.play('crowd_cheer', { volume: 0.9 }); } catch {} }
  flashSmall(text, ms = 900) { bus.emit('ui:message', { text, style: 'small', ms }); }
  fmt(v) { return v === null || v === undefined ? '-' : this.stunt.unit === 'm' ? Number(v).toFixed(1) : String(Math.round(v)); }

  async load() {
    this.ch = this.stunt.create(this);
    await this.ch.build();
    this.startPos = this.ch.start.position.clone();
    this.startQuat = this.ch.start.quaternion.clone();
    if (this.ch.damageScale !== undefined) this.ctx.damageScale = this.ch.damageScale;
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
      this.ctx.cameraRig.setOverride(this._overviewCam());
    }
    try { this.ch.onCar?.(this.localCar); } catch (e) { console.error('[drive] onCar', e); }
    for (const p of Object.values(players)) {
      if (!p || p.spectator) continue;
      this.leader.set(p.id, { id: p.id, name: p.name, color: p.color || '#ffffff', isAI: !!p.isAI, isLocal: p.id === this.localId, scores: [], best: null });
    }
    this._planAI(players);
    // ghosts read phase/attempt/localCar: map our phases onto the stunt ones they stream
    const self = this;
    this._ghostView = {
      get ctx() { return self.ctx; }, get localId() { return self.localId; }, get phase() { return GHOST_PHASE[self.phase] || 'done'; },
      get localCar() { return self.localCar; }, get attempt() { return self.attempt; }, get started() { return self.started; },
      get phaseT() { return self.phaseT; }, ragdoll: null, R: null,
    };
    try { this.ghosts = new StuntGhosts(this._ghostView); } catch (e) { console.error('[drive] ghosts init failed', e); this.ghosts = null; }
    this._offAttempt = this.ctx.replicator?.onEvent?.('stunt:attempt', (d) => this._safe(() => this._onRemoteAttempt(d))) || null;
    this.autoplay = !!args().autodrive;
    this.hudEl = new DriveHud(this.ctx.ui);
    // label sprite + flag materials exist from the start (the GPU prewarm compiles them behind the loading screen)
    this._warmLabel = makeLabelSprite(['READY'], { color: '#ffd21a', scale: 0.01 });
    this._warmLabel.sprite.position.set(0, -500, 0); this.ctx.scene.add(this._warmLabel.sprite);
    this._initMarkerAssets();
    this.flash(this.stunt.name, this.stunt.desc, 'big', 3600);
    this.attempt = 1;
    this._beginAttempt(true);
    console.log(`[mode] drive: ${this.stunt.id} (${this.stunt.name}) loaded, players=${this.leader.size}, autoplay=${this.autoplay}`);
  }

  _planAI(players) {
    let ais = Object.values(players).filter((p) => p && p.isAI && !p.spectator).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (!ais.length && !this.ctx.session?.isOnline) {
      // solo with no CPU players in the session: the house crew shows up for the leaderboard (not in session results)
      const crew = [['Hillbilly Hal', '#ff9500'], ['Steady Eddie', '#ff2d92'], ['Gravel Gertie', '#34c759'], ['Lead-Foot Lou', '#00c7be'], ['Captain Clutch', '#af52de']];
      ais = crew.map(([name, color], i) => ({ id: 'house' + i, name, color, isAI: true, house: true }));
      for (const p of ais) this.leader.set(p.id, { id: p.id, name: p.name, color: p.color, isAI: true, isLocal: false, house: true, scores: [], best: null });
    }
    for (const p of ais) {
      const rng = makeRng(`${this.def.seed || 1}:drive:${this.stunt.id}:${p.id}`);
      const skill = 0.3 + rng.next() * 0.65;
      for (let i = 0; i < ATTEMPTS; i++) {
        const a = this.ch.aiAttempt(rng, skill, i);
        const at = 22 + i * 58 + rng.next() * 22;
        this.aiPlans.push({ playerId: p.id, at, attempt: i + 1, score: Math.max(0, Math.round(a.score)), landing: a.pos, done: false });
      }
    }
    this.aiPlans.sort((a, b) => a.at - b.at);
  }

  // ------------------------------------------------------------------ attempts
  _beginAttempt(first = false) {
    this.phase = 'ready'; this.phaseT = 0; this.attemptT = 0;
    this._clearPopups();
    this._cdLast = null;
    try { this.ch.resetAttempt(this.attempt - 1); } catch (e) { console.error('[drive] resetAttempt', e); }
    const car = this.localCar;
    if (car) {
      try { car.restoreDriver?.(); } catch {}
      car.reset(this.startPos, this.startQuat, { repair: true });
      car.position.copy(this.startPos); car.quaternion.copy(this.startQuat); car.velocity.set(0, 0, 0);
      car.controls.throttle = 0; car.controls.brake = 1; car.controls.nitro = false; car.controls.handbrake = true;
      car.nitro = 0;
      this.ctx.cameraRig.setOverride(null);
      this.ctx.cameraRig.setTarget(car);
      if (!first) { this.flash(`ATTEMPT ${this.attempt}/${ATTEMPTS}`, this.stunt.hint, 'big', 1500); bus.emit('car:respawn', { car }); }
    }
    console.log(`[mode] drive: attempt ${this.attempt} ready`);
  }

  _startDrive() {
    if (this.phase !== 'ready') return;
    this.phase = 'drive'; this.phaseT = 0; this.attemptT = 0;
    try { this.ch.onStart(); } catch (e) { console.error('[drive] onStart', e); }
    if (this.attempt > 1) { this.flash('GO!', null, 'good', 700); try { this.ctx.audio.play('go'); } catch {} }
    if (this.localCar && !this._glance) { this.ctx.cameraRig.setOverride(null); this.ctx.cameraRig.setTarget(this.localCar); }
    console.log(`[mode] drive: attempt ${this.attempt} GO`);
  }

  _endAttempt(reason) {
    if (this.phase !== 'drive') return;
    let res;
    try { res = this.ch.result(reason); } catch (e) { console.error('[drive] result', e); res = null; }
    if (!res) { const p = this.localCar ? this.localCar.position : this.startPos; res = { score: 0, text: 'OOPS', sub: '', pos: { x: p.x, z: p.z } }; }
    res.score = Math.max(0, Math.round(Number(res.score) || 0));
    this.lastResult = res;
    this.phase = 'over'; this.phaseT = 0;
    const row = this.leader.get(this.localId);
    const prevBest = row ? row.best : null;
    if (row) { row.scores.push(res.score); row.best = row.best === null ? res.score : Math.max(row.best, res.score); }
    this._rankFrame = -1;
    const pb = prevBest !== null && res.score > prevBest;
    const title = res.title || '';
    this.flash(res.text, (pb ? 'NEW PERSONAL BEST!  ' : '') + (title ? title + '  ' : '') + (res.sub || ''), res.great || pb ? 'good' : 'big', 2900);
    try { this.ctx.audio.play(res.great ? 'crowd_cheer' : res.score > 0 ? 'score' : 'crowd_groan', { volume: 0.9 }); } catch {}
    const car = this.localCar;
    if (res.great && car) {
      try { for (let i = 0; i < 3; i++) this.ctx.fx?.confetti?.(new THREE.Vector3(car.position.x + (i - 1) * 3, car.position.y + 1 + i, car.position.z)); } catch {}
      bus.emit('camera:shake', { intensity: 0.2, duration: 0.4 });
    }
    this._popup(res, title, pb);
    if (car) {
      const cam = makeChaseCam(() => car.position, null, { dist: 10, height: 4, side: 4, lerp: 2.2, fov: 58, startFrom: this.ctx.camera.position.clone() });
      cam.state.orbitSpeed = 0.42; cam.state.dir.copy(car.forward).setY(0).normalize();
      if (!this._glance) this.ctx.cameraRig.setOverride(cam);
      this._overCam = cam;
    }
    const me = this.leader.get(this.localId);
    this._addMarker(me ? me.name : 'YOU', me ? me.color : '#ffffff', res.score, res.pos.x, res.pos.z, true);
    const payload = { playerId: this.localId, name: me ? me.name : 'Player', color: me ? me.color : '#fff', attempt: this.attempt, score: res.score, landing: [res.pos.x, res.pos.z] };
    try { this.ctx.replicator?.sendEvent?.('stunt:attempt', payload); } catch (e) { console.error(e); }
    this.testShot('end', 350); this.testShot('end2', 1800);
    console.log(`[mode] drive: attempt ${this.attempt} scored ${res.score} (${res.text}) [${reason}] t=${this.attemptT.toFixed(1)}s`);
  }

  _enterDone() {
    if (this.phase === 'done') return;
    if (this.phase === 'drive') this._endAttempt('time');
    this.phase = 'done'; this.phaseT = 0;
    this.localFinished = true;
    this.spectating = true;
    const row = this.leader.get(this.localId);
    this.flash('ALL DONE!', `Best: ${this.fmt(row?.best ?? 0)} ${this.stunt.unit === 'm' ? 'M' : 'PTS'}`, 'good', 2500);
    this.setMessage('Waiting for the other drivers...', 9999);
    if (!this._glance) this.ctx.cameraRig.setOverride(this._overviewCam());
    if (this.ctx.session?.isLeader) this._reportAI();
    console.log(`[mode] drive: done, best=${row?.best} attempts=${row ? row.scores.join(',') : '-'}`);
  }

  /** End-of-event / spectator view: a slow side-on sweep (angle0 ± sweep around the venue centre) so the whole course
   *  stays in frame (a full orbit would fly over the mountain and look away from it). */
  _overviewCam() {
    let o = null; try { o = this.ch.overview(); } catch {}
    if (!o) return makeOrbitCam(this.startPos.clone(), { radius: 80, height: 40, speed: 0.05 });
    const c = o.center, look = new THREE.Vector3(c.x, c.y + (o.lookY || 0), c.z);
    let t = 0;
    return (cam, dt) => {
      t += Math.min(0.1, dt || 0.016);
      const a = (o.angle0 || 0) + Math.sin(t * (o.speed || 0.07)) * (o.sweep ?? 0.6);
      cam.position.set(c.x + Math.cos(a) * o.radius, c.y + o.height, c.z + Math.sin(a) * o.radius);
      cam.lookAt(look);
      if (Math.abs(cam.fov - 60) > 0.05) { cam.fov += (60 - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
      return true;
    };
  }

  // ------------------------------------------------------------------ markers / popups / remote
  _initMarkerAssets() {
    const D = this.D;
    this._flagGeo = D.add(new THREE.CylinderGeometry(0.15, 0.15, 7, 6)); this._flagGeo.translate(0, 3.5, 0);
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute([0, 7, 0, 0, 5.2, 0, 0, 6.1, 3.2, 0, 7, 0, 0, 6.1, 3.2, 0, 5.2, 0], 3));
    fg.computeVertexNormals(); this._clothGeo = D.add(fg);
    this._poleMat = D.add(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }));
    this._flagMats = new Map();
    // one parked flag so the cloth/pole programs are compiled by the load prewarm
    const warm = new THREE.Group(); warm.position.set(0, -480, 0);
    warm.add(new THREE.Mesh(this._flagGeo, this._poleMat), new THREE.Mesh(this._clothGeo, this._flagMat('#ffffff')));
    this.ctx.scene.add(warm); this._warmFlag = warm;
  }

  _flagMat(color) {
    let fm = this._flagMats.get(color);
    if (!fm) { fm = this.D.add(new THREE.MeshStandardMaterial({ color, roughness: 0.6, side: THREE.DoubleSide, emissive: color, emissiveIntensity: 0.25 })); this._flagMats.set(color, fm); }
    return fm;
  }

  _addMarker(name, color, score, x, z, isLocal) {
    try {
      let y = 0; try { y = this.ch.groundY(x, z); } catch {}
      const grp = new THREE.Group();
      grp.position.set(x, y, z);
      const pole = new THREE.Mesh(this._flagGeo, this._poleMat); pole.castShadow = true; grp.add(pole);
      const cloth = new THREE.Mesh(this._clothGeo, this._flagMat(color)); cloth.castShadow = true; grp.add(cloth);
      const label = makeLabelSprite([String(name).slice(0, 14).toUpperCase(), `${this.fmt(score)}${this.stunt.unit === 'm' ? ' M' : ''}`], isLocal ? { color, scale: 7 } : { color, scale: 5.5, width: 320, height: 100 });
      label.sprite.position.set(0, 9.4 + (this.markers.length % 4) * 2.2, 0);
      grp.add(label.sprite);
      this.ctx.scene.add(grp);
      this.markers.push({ grp, label });
      while (this.markers.length > 60) { const m = this.markers.shift(); this.ctx.scene.remove(m.grp); m.label.dispose(); }
    } catch (e) { console.error('[drive] marker', e); }
  }

  _popup(res, title, pb) {
    try {
      const car = this.localCar; if (!car) return;
      const color = res.great ? '#ffd21a' : res.score > 0 ? '#ffffff' : '#ff5a4a';
      const lines = [String(res.text).toUpperCase()];
      if (title) lines.push(title); else if (pb) lines.push('NEW PERSONAL BEST!');
      const lb = makeLabelSprite(lines, { color, scale: 7, width: 720, height: lines.length > 1 ? 220 : 140, bg: res.great ? 'rgba(200,20,60,0.88)' : 'rgba(16,16,48,0.85)' });
      lb.sprite.position.set(car.position.x, car.position.y + 3.6, car.position.z);
      lb.material.depthTest = false;
      lb.base = lb.sprite.scale.clone();
      lb.sprite.scale.set(0.01, 0.01, 1);
      lb.t = 0;
      this.ctx.scene.add(lb.sprite);
      this._popups.push(lb);
    } catch (e) { console.error('[drive] popup', e); }
  }

  _updatePopups(dt) {
    const car = this.localCar;
    for (const lb of this._popups) {
      lb.t += Math.min(0.1, dt);
      const t = lb.t;
      const k = t < 0.18 ? t / 0.18 * 1.25 : t < 0.32 ? 1.25 - (t - 0.18) / 0.14 * 0.25 : 1 + Math.sin(t * 4) * 0.03;
      lb.sprite.scale.set(lb.base.x * k, lb.base.y * k, 1);
      if (car && t < 2) { lb.sprite.position.x += (car.position.x - lb.sprite.position.x) * Math.min(1, dt * 3); lb.sprite.position.z += (car.position.z - lb.sprite.position.z) * Math.min(1, dt * 3); lb.sprite.position.y += (car.position.y + 3.6 + t * 0.4 - lb.sprite.position.y) * Math.min(1, dt * 3); }
    }
  }

  _clearPopups() {
    for (const lb of this._popups) { try { this.ctx.scene.remove(lb.sprite); lb.dispose(); } catch {} }
    this._popups.length = 0;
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
    if (this.localCar && this.phase !== 'drive' && this.time - (this._lastFeedAt ?? -9) > 2) {
      this._lastFeedAt = this.time;
      this.flashSmall(`${row.name}: ${this.fmt(sc)}${this.stunt.unit === 'm' ? ' m' : ' pts'}`);
    }
    console.log(`[mode] drive: remote attempt ${row.name} #${d.attempt} = ${sc}`);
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
      if (Array.isArray(plan.landing)) this._addMarker(row.name, row.color, plan.score, plan.landing[0], plan.landing[1], false);
    }
  }

  // ------------------------------------------------------------------ mode hooks
  getRespawnTransform() { return { position: this.startPos, quaternion: this.startQuat }; }
  onCarWrecked(car) { this._cs(car).wrecks++; } // the attempt flow owns the car (reset + repaired every attempt)
  onDriverEjected() {}
  _checkAutoRespawn() {} // a flip / stall / fall ends the attempt instead (challenge.step)

  applyLocalInput(dt) {
    const car = this.localCar; if (!car) return;
    const c = car.controls;
    if (this._resetRequested) {
      this._resetRequested = false;
      if (this.phase === 'drive' && this.attemptT > 1.5 && this.inputEnabled) this._retire = true; // reset key = give up this attempt
    }
    if (this.phase === 'drive') {
      if (this.autoplay) {
        try { this.ch.autopilot(car, dt); } catch (e) { console.error('[drive] autopilot', e); }
        if (KBD_STEER) this._kbdSteer(car, dt); // --kbdSteer: the autopilot steers through a digital keyboard (Mode._kbdSteer)
      }
      else {
        const inp = this.ctx.input.getDriveInput(dt);
        const en = this.inputEnabled;
        c.throttle = en ? inp.throttle : 0; c.brake = en ? inp.brake : 0; c.steer = en ? inp.steer : 0; c.handbrake = en && inp.handbrake;
        if (this.ctx.cameraRig) this.ctx.cameraRig.lookBack = en && inp.lookBack;
      }
      try { this.ch.control?.(car, dt, !this.autoplay); } catch (e) { console.error('[drive] control', e); }
      c.nitro = false; car.nitro = 0; // no nitro in stunt events: only the car's own engine counts
      return;
    }
    c.nitro = false; car.nitro = 0;
    if (this.phase === 'over' || this.phase === 'done') { c.throttle = 0; c.brake = 0.7; c.handbrake = false; c.steer = 0; return; }
    c.throttle = 0; c.brake = 1; c.handbrake = true; c.steer = 0; // ready: held on the line
  }

  fixedUpdate(dt) {
    super.fixedUpdate(dt);
    try { this.ch.fixedUpdate?.(dt); } catch (e) { console.error('[drive] ch.fixedUpdate', e); }
    if (!this.started) return;
    this.phaseT += dt;
    const car = this.localCar;
    if (this.phase === 'ready' && car && (this.attempt === 1 || this.phaseT >= READY_TIME)) this._startDrive();
    else if (this.phase === 'drive' && car) {
      this.attemptT += dt;
      let end = null;
      try { end = this.ch.step(dt, car); } catch (e) { console.error('[drive] step', e && e.stack || e); end = 'error'; }
      if (!end && this._retire) end = 'retire';
      if (!end && this.attemptT > this.ch.maxTime) end = 'time';
      if (!end && car.position.y < -25) end = 'fell';
      this._retire = false;
      if (end) this._endAttempt(end);
    }
  }

  update(dt, alpha) {
    this._frameNo = (this._frameNo || 0) + 1;
    super.update(dt, alpha);
    if (this.started && this.localCar && this.phase !== 'done' && this.elapsed > EVENT_TIME_LIMIT - 3) this._enterDone();
    const realDt = Math.min(0.1, dt / Math.max(0.05, this.ctx.game?.loop?.timeScale || 1));
    try { this.venueUpdate(dt); } catch (e) { console.error('[drive] venue', e); }
    if (this.ctx.game?.paused) { this._updateHud(); return; } // (the overlay hides itself off the 'hud' screen)
    this._updateIntro();
    this._updatePopups(dt);
    if (this.phase === 'ready' && this.attempt > 1 && this.started) {
      const n = Math.ceil(READY_TIME - this.phaseT);
      if (n !== this._cdLast && n >= 1 && n <= 3) { this._cdLast = n; try { this.ctx.audio.play('countdown'); } catch {} }
    }
    if (this.phase === 'over' && this.phaseT > OVER_HOLD) {
      if (this.attempt >= ATTEMPTS) this._enterDone();
      else { this.attempt++; try { this._beginAttempt(); } catch (e) { console.error('[drive] beginAttempt failed', e && e.stack || e); this._enterDone(); } }
    }
    if (this.phase === 'done' && this.phaseT > 3 && this._popups.length) this._clearPopups();
    if (this.started) this._revealAI(this.localFinished && this.phaseT > 1);
    try { this.ch.update?.(dt, realDt); } catch (e) { console.error('[drive] ch.update', e); }
    if (this.ghosts) {
      try { this.ghosts.sendStep(); } catch (e) { console.error('[drive] ghost send', e); }
      try { this.ghosts.update(realDt); } catch (e) { console.error('[drive] ghosts', e); }
      try { this._updateGlance(realDt); } catch (e) { console.error('[drive] glance', e); }
    }
    this._updateHud();
  }

  venueUpdate(dt) { this.ch.venue?.update(dt, this.ctx.camera); }

  _updateHud() {
    const d = this._hudData;
    d.show = !!this.localCar && this.started && (this.phase === 'drive' || this.phase === 'ready' || this.phase === 'over');
    d.countdown = null; d.countdownSub = null;
    if (!d.show) { if (this.hudEl) this.hudEl.update(d); return; }
    try { this.ch.hud(d); } catch (e) { if (!this._hudErr) { this._hudErr = true; console.error('[drive] ch.hud', e); } }
    if (this.phase === 'ready' && this.attempt > 1) {
      const n = Math.ceil(READY_TIME - this.phaseT);
      d.countdown = n >= 1 ? String(Math.min(3, n)) : 'GO!';
      d.countdownSub = null;
    }
    const row = this.leader.get(this.localId);
    const top = this._ranked()[0];
    try { d.best = row && row.best ? this.ch.progressOf?.(row.best) ?? null : null; d.lead = top && top.best && top !== row ? this.ch.progressOf?.(top.best) ?? null : null; } catch { d.best = d.lead = null; }
    if (this.hudEl) this.hudEl.update(d);
  }

  /** Cinematic fly-in during the first countdown: course overview -> behind the car. */
  _updateIntro() {
    const car = this.localCar, rig = this.ctx.cameraRig;
    if (!car || this.started || this.startAt === null) {
      if (this._introCam && this._introActive) { rig.setOverride(null); rig.setTarget(car); }
      this._introCam = null; this._introActive = false;
      return;
    }
    if (!this._introCam) {
      let I = null; try { I = this.ch.intro(); } catch {}
      if (!I) I = { from: this.startPos.clone().add(new THREE.Vector3(30, 40, 120)), look: this.startPos.clone().add(new THREE.Vector3(0, 0, 60)) };
      const st = { pos: new THREE.Vector3(), look: new THREE.Vector3(), to: new THREE.Vector3(), toLook: new THREE.Vector3(), fwd: new THREE.Vector3() };
      this._introCam = (cam) => {
        const cd = this.countdown();
        const k = THREE.MathUtils.smoothstep(1 - Math.min(1, cd / 3.6), 0, 1);
        st.fwd.copy(car.forward).setY(0).normalize();
        st.to.copy(car.position).addScaledVector(st.fwd, -7); st.to.y += 2.8;
        st.toLook.copy(car.position).addScaledVector(st.fwd, 6); st.toLook.y += 1;
        st.pos.lerpVectors(I.from, st.to, k); st.pos.y += Math.sin(k * Math.PI) * 14;
        st.look.lerpVectors(I.look, st.toLook, THREE.MathUtils.smoothstep(Math.min(1, k * 1.6), 0, 1));
        cam.position.copy(st.pos); cam.lookAt(st.look);
        return true;
      };
      rig.setOverride(this._introCam);
      this._introActive = true;
    }
  }

  /** Name tags over the other humans' ghosts (src/ui/nametags.js). */
  nameTagTargets() { return this.ghosts ? this.ghosts.nameTagTargets() : NO_TAGS; }

  /** While waiting (all attempts done / spectating) the camera follows the most interesting live ghost. */
  _updateGlance(realDt) {
    const a = args();
    const forced = a.ghostFollow !== undefined && this.started && this.elapsed > (parseFloat(a.ghostFollow) || 0);
    const waiting = this.started && (this.phase === 'done' || (!this.localCar && this.spectating));
    const G = this._glance;
    if (!waiting && !forced) { if (G) this._endGlance(); return; }
    const tr = this.ghosts.pickWatch(G ? G.tr : null);
    if (tr) {
      if (G) G.idle = 0;
      if (!G || G.tr !== tr) {
        const cam = makeChaseCam(() => tr.watchPos, () => tr.watchVel, { dist: 8, height: 3, side: 2.5, lerp: 6, fov: 62, startFrom: this.ctx.camera.position.clone() });
        this._glance = { tr, cam, idle: 0 };
        this.ctx.cameraRig.setOverride(cam);
        if (this.phase === 'done') this.setMessage(`WATCHING ${tr.name.toUpperCase()}`, 9999);
        console.log(`[drive] glance: watching ghost ${tr.name}`);
      } else if (forced && this.ctx.cameraRig.override !== G.cam) this.ctx.cameraRig.setOverride(G.cam);
    } else if (G && (G.idle += realDt) > 2.5) this._endGlance();
  }

  _endGlance() {
    this._glance = null;
    const rig = this.ctx.cameraRig;
    if (this.phase === 'done' || !this.localCar) {
      if (this.phase === 'done') this.setMessage('Waiting for the other drivers...', 9999);
      rig.setOverride(this._overviewCam());
    } else if (this.phase === 'over' && this._overCam) rig.setOverride(this._overCam);
    else { rig.setOverride(null); rig.setTarget(this.localCar); }
  }

  spectateName() { return this._glance ? this._glance.tr.name : super.spectateName(); }

  // ------------------------------------------------------------------ results
  _ranked() {
    const rows = this._rankRows || (this._rankRows = []);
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
    let over = this.elapsed > EVENT_TIME_LIMIT + 2;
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
    if (over && !this._finalized) { this._finalized = true; this._reportAI(); console.log('[mode] drive: over'); }
    return over;
  }

  getHudState() {
    const h = super.getHudState();
    h.nitro = undefined; h.nitroActive = false;
    if (!h.stunt) h.stunt = { leaderboard: [] };
    const s = h.stunt;
    const row = this.leader.get(this.localId);
    s.name = this.stunt.name; s.id = this.stunt.id; s.attempt = Math.min(Math.max(1, this.attempt), ATTEMPTS); s.attempts = ATTEMPTS;
    s.phase = this.phase === 'done' ? 'done' : 'drive'; // (not 'runup'/'aim': no eject prompt, no aim meter)
    s.aimAngle = undefined;
    s.lastScore = this.lastResult ? this.lastResult.score : null; s.lastText = this.lastResult ? this.lastResult.text : null;
    s.best = row ? row.best : null; s.unit = this.stunt.unit; s.hint = this.stunt.hint;
    s.attemptTimeLeft = null; s.distanceToRamp = null; s.canEject = false; s.holdingEarly = false; s.aimHeld = false; s.aimAuto = false; s.perfectNow = false;
    s.label = this.phase === 'ready' ? 'GET READY' : this.phase === 'drive' ? (this.ch.label?.() || 'GO GO GO!') : this.phase === 'over' ? (this.lastResult ? String(this.lastResult.text) : 'OVER') : null;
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
    try { this.ghosts?.dispose(); } catch (e) { console.error(e); }
    this.ghosts = null; this._glance = null;
    this._clearPopups();
    try { this._offAttempt?.(); } catch {}
    try { this.hudEl?.dispose(); } catch {}
    for (const m of this.markers) { this.ctx.scene.remove(m.grp); m.label.dispose(); }
    this.markers.length = 0;
    if (this._warmLabel) { this.ctx.scene.remove(this._warmLabel.sprite); this._warmLabel.dispose(); this._warmLabel = null; }
    if (this._warmFlag) { this.ctx.scene.remove(this._warmFlag); this._warmFlag = null; }
    try { this.ch?.dispose(); } catch (e) { console.error(e); }
    this.D.dispose();
    super.dispose();
    this.ctx.allowEjection = true;
    this.ctx.damageScale = undefined;
  }
}
