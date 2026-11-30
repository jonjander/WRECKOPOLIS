// NSFW crowd orchestrator (settings.nsfw, default OFF). Created lazily by Mode for circuit tracks (not derby/stunts).
// Off: people and dogs stand outside the barriers and sprint clear of a car that flies over — they cannot be run over,
// and there is no blood. On: they cross the road, break apart when hit, and leave blood.
//
//   const blood = new BloodSystem(mode)
//   blood.fixedUpdate(dt)   from Mode.postPhysics (after physics.step): car-vs-walker hits, ragdoll steps, second hits,
//                           corpse squishes, bloody tyres
//   blood.update(dt)        from Mode.update: crowd (spawn/AI/animation), ragdoll meshes, stump spurts, corpse cleanup
//   blood.dispose()
//
// Flow: a car touches a living walker (kinematic, instanced) -> the walker turns into a pooled physics ragdoll (person:
// src/ragdoll/Ragdoll.js with the same character; dog: src/blood/dog.js) launched with the car's momentum, with broken
// limbs (knees/elbows bend the wrong way). A second hit (or a brutal first one) rips limbs/head off (joint removed, the
// part flies on its own with a blood spurt). Resting / old ragdolls freeze into static corpse meshes (capped, fade out).
// Wheels rolling through blood get bloody (fx.bloodyTyre) and print red tread marks for ~45 m.
// Events: 'gore:hit' {car, victim, kind:'person'|'dog', severity, position}, 'gore:dismember' {car, victim, kind, part, position}
//
// FIX-NORESPAWN — the world remembers: a killed individual (stable roster id, see walkers.js) never comes back during the
// event, its corpse stays where it fell (no time fade; generous cap, evicting only far-away corpses out of view), the
// blood under it stays (persistent splats, decals.js) and keeps making tyres bloody. Kills are synced to every peer
// (replicator event 'blood:kill' {e, i, p, v, c} + a periodic full list 'blood:dead' {e, l}), so a person run over on
// peer A is dead on peer B too (B launches its copy as a ragdoll, or spawns it at the sent position).
import * as THREE from 'three';
import { bus, Subscriptions } from '../core/events.js';
import { nsfwOn, settings } from '../core/settings.js';
import { args } from '../core/env.js';
import { hashString } from '../core/rng.js';
import { G, groups } from '../physics/physics.js';
import { Ragdoll } from '../ragdoll/Ragdoll.js';
import { restJointOffsets, characterMaterial } from '../ragdoll/character.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DogRagdoll, dogDims } from './dog.js';
import { WalkerCrowd } from './walkers.js';
import { BloodDecals } from './decals.js';

// corpses: 1 merged draw each, frustum + distance culled; soft cap (evict far + out of view only), hard cap = 1.3x
const QUALITY = {
  high: { rags: 12, corpses: 120 },
  medium: { rags: 9, corpses: 80 },
  low: { rags: 6, corpses: 48 },
};
const CORPSE_VIEW = 170;           // m: corpses beyond this are hidden (they stay in the world)
const CORPSE_BLOOD_R2 = 1.4 * 1.4; // a corpse's pool makes tyres bloody for the rest of the event
const SPOT_MAX = 96;
const DEAD_SYNC_EVERY = 15;        // s: full dead-list broadcast (online), covers peers that missed a 'blood:kill'
const GROUND_RAY = groups(G.WHEELRAY, G.STATIC);
const SPURT_MAX = 20;
const LAUNCH_PER_FRAME = 2;        // FIX-HITCH2: blast victims turned into ragdolls per rendered frame (rest queued)
const BLAST_Q_MAX = 16;
const PERSON_LIMBS_BREAK = ['lowerLegL', 'lowerLegR', 'lowerArmL', 'lowerArmR'];
const PERSON_DETACH = ['upperArmL', 'upperArmR', 'lowerLegL', 'lowerLegR', 'upperLegL', 'upperLegR', 'lowerArmL', 'lowerArmR'];
const DOG_DETACH = ['legFL', 'legFR', 'legRL', 'legRR', 'tail'];
const PARENT = { head: 'torso', upperArmL: 'torso', upperArmR: 'torso', lowerArmL: 'upperArmL', lowerArmR: 'upperArmR', upperLegL: 'pelvis', upperLegR: 'pelvis', lowerLegL: 'upperLegL', lowerLegR: 'upperLegR' };
const OFFS = restJointOffsets();

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _av = new THREE.Vector3(), _L = new THREE.Vector3();
const _d = new THREE.Vector3(), _qi = new THREE.Quaternion(), _w = new THREE.Vector3(), _m4 = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export class BloodSystem {
  constructor(mode) {
    this.mode = mode;
    this.ctx = mode.ctx;
    this.track = mode.track;
    const q = this.ctx.quality || settings.quality || 'high';
    this.quality = QUALITY[q] ? q : 'high';
    this.Q = QUALITY[this.quality];
    this.seed = hashString(String(mode.def?.seed ?? 1) + ':' + (mode.def?.trackId || mode.def?.track || this.track?.def?.id || ''));
    this.crowd = null;
    this.rags = [];       // {rd, kind, hits, born, lastCar, lastHitT, variant, shirt, breed, spotT}
    this.corpses = [];    // {group, x, y, z, born, squishT, kind}
    this.spots = [];      // {x, z, r2, until}
    for (let i = 0; i < SPOT_MAX; i++) this.spots.push({ x: 0, z: 0, r2: 0, until: -1 });
    this.spurts = [];
    for (let i = 0; i < SPURT_MAX; i++) this.spurts.push({ active: false, rag: null, body: null, ox: 0, oy: 0, oz: 0, dirSign: 1, t: 0, life: 0, acc: 0 });
    this.carList = [];
    this._carK = new Float32Array(64 * 16);
    this.time = 0;
    this._step = 0;
    this._lastVictim = new Map(); // car -> {t, n}
    this._blastQ = [];            // FIX-HITCH2: queued blast victims {w, entry, kind, type, px, pz, R, F, car, t}
    this._bakeQ = [];             // FIX-HITCH2: frozen ragdolls waiting for their corpse bake (see _freeze)
    this._launchLeft = LAUNCH_PER_FRAME;
    this.stats = { hits: 0, dogs: 0, dismember: 0, heads: 0, squish: 0, bloodyWheels: 0, msFixed: 0, msFrame: 0, n: 0 };
    this._statT = 0;
    this._log = !!(args().stats || args().bloodStats);
    this._test = args().bloodTest ? parseFloat(args().bloodTest) || 1 : 0;
    this._cam = !!args().bloodCam; // debug: follow-cam on each fresh victim (screenshots)
    this._testT = 2;
    this.subs = new Subscriptions();
    this.subs.on('ragdoll:impact', (e) => { try { this._onRagImpact(e); } catch (err) { console.error('[blood]', err); } });
    this.subs.on('explosion', (e) => { try { this._onExplosion(e); } catch (err) { console.error('[blood] explosion', err); } });
    this._lapNow = 1;
    this.subs.on('race:lap', (e) => { try { if (e?.car && e.car === this.mode.localCar) { this._lapNow = (e.lap | 0) + 1; if (this._log) this._logLap(e.lap); } } catch {} });
    // persistent blood splats (1 draw)
    this.decals = null;
    try { this.decals = new BloodDecals({ scene: this.ctx.scene, physics: this.ctx.physics, quality: this.quality }); this.decals.camera = this.ctx.camera; } catch (e) { console.error('[blood] decals', e); }
    // FIX-HITCH2: pre-built ragdoll kits (bodies/joints/meshes) so a blast victim / hit pedestrian is a cheap re-use, not a
    // 1+ ms build in the crash frame (BloodSystem is created by the prewarm update behind the loading screen)
    { const t0 = performance.now(); Ragdoll.prewarmPool(this.ctx, this.Q.rags + 4); DogRagdoll.prewarmPool(this.ctx, 5); this._poolMs = performance.now() - t0; }
    // kill sync (online events only; the menu attract race runs on the real net but must never talk to it)
    this.evKey = this.seed | 0;
    this.killLog = [];          // [{id, t, src:'local'|'remote'}] (debug / proof)
    this._pendingKills = [];    // remote kills that arrived before the crowd existed
    this._deadSyncT = DEAD_SYNC_EVERY * 0.5;
    this._offs = [];
    const rep = this.ctx.replicator;
    if (rep?.onEvent && !mode.isAttract) {
      const k = rep.onEvent('blood:kill', (d, from) => { try { this._onRemoteKill(d, from); } catch (err) { console.error('[blood] remote kill', err); } });
      const l = rep.onEvent('blood:dead', (d, from) => { try { this._onRemoteDeadList(d, from); } catch (err) { console.error('[blood] dead list', err); } });
      if (k) this._offs.push(k); if (l) this._offs.push(l);
    }
    console.log(`[blood] blood mode ready (${this.quality}) on ${this.track?.def?.id || '?'} (ragdoll kits ${this._poolMs.toFixed(1)} ms)`);
  }

  /** Online + a real event (not the menu demo): kills are broadcast. */
  get netOn() { return !this.mode.isAttract && !!this.ctx.session?.isOnline && !!this.ctx.replicator?.sendEvent; }

  /** The 3D street crowd exists on every circuit (it replaced the sprite pedestrians); --noBlood removes it (A/B perf). */
  get enabled() { return !args().noBlood; }
  /** NSFW on: crossings, dismemberment, blood, and cars can run the crowd over. Off: they stay outside the barriers. */
  get gore() { return nsfwOn(); }

  /** Shared event clock (s): peers agree on net.time() and startAt, so crowd schedules match. */
  get T() {
    const m = this.mode;
    if (m.startAt !== null && m.startAt !== undefined) { try { return (m.ctx.net.time() - m.startAt) / 1000; } catch {} }
    return m.time;
  }

  _ensureCrowd() {
    if (this.crowd) return;
    const t0 = performance.now();
    this.crowd = new WalkerCrowd({ scene: this.ctx.scene, track: this.track, seed: this.seed, quality: this.quality });
    this.crowd.onAfterStep = (c, dt) => { try { this.ctx.worldSync?.correctWalkers(c, dt); } catch (e) { console.error('[blood] walker sync', e); } };
    console.log(`[blood] crowd: ${this.crowd.crossings.length} crossings (${this.crowd.crossList.length} crossers), ${this.crowd.side.length} sidewalk walkers, max ${this.crowd.max} alive (${(performance.now() - t0).toFixed(1)} ms)`);
    if (this._pendingKills.length) { const L = this._pendingKills; this._pendingKills = []; for (const d of L) this._onRemoteKill(d); }
  }

  _refreshCars() {
    const L = this.carList; let i = 0;
    for (const car of this.mode.cars.values()) { if (car && car.position && car.quaternion) L[i++] = car; }
    L.length = i;
  }

  // ------------------------------------------------------------------ per fixed step (after physics)
  fixedUpdate(dt) {
    const t0 = performance.now();
    this.time += dt; this._step++;
    if ((this._step & 31) === 1 || this.carList.length !== this.mode.cars.size) this._refreshCars();
    const on = this.enabled;
    try {
      if (this.crowd) this.crowd.safe = !this.gore;
      if (on && this.crowd && this.crowd.count) { this._prepCars(); this._hitWalkers(); }
      else if (this.rags.length || this.corpses.length) this._prepCars();
      if (this._blastQ.length) this._drainBlastQ();
      this._stepRags(dt);
      if ((this._step & 1) === 0) this._tyres();
      if ((this._step & 3) === 2) this._squishCorpses();
    } catch (e) { console.error('[blood] fixedUpdate', e && e.stack || e); }
    this.stats.msFixed += performance.now() - t0;
  }

  /** Cache per-car transform data used by the overlap tests (inverse rotation, half extents). */
  _prepCars() {
    const K = this._carK, L = this.carList;
    for (let i = 0; i < L.length && i < 64; i++) {
      const c = L[i], o = i * 16, d = c.spec?.dims || {};
      _qi.copy(c.quaternion).invert();
      // inverse rotation matrix rows (from quaternion)
      const x = _qi.x, y = _qi.y, z = _qi.z, w = _qi.w;
      K[o] = 1 - 2 * (y * y + z * z); K[o + 1] = 2 * (x * y - z * w); K[o + 2] = 2 * (x * z + y * w);
      K[o + 3] = 2 * (x * y + z * w); K[o + 4] = 1 - 2 * (x * x + z * z); K[o + 5] = 2 * (y * z - x * w);
      K[o + 6] = 2 * (x * z - y * w); K[o + 7] = 2 * (y * z + x * w); K[o + 8] = 1 - 2 * (x * x + y * y);
      K[o + 9] = (d.width || 1.9) / 2; K[o + 10] = (d.length || 4.4) / 2;
      const v = c.velocity; K[o + 11] = v ? Math.hypot(v.x, v.y, v.z) : 0;
      K[o + 12] = c.position.x; K[o + 13] = c.position.y; K[o + 14] = c.position.z;
    }
  }

  /** Point (x,y,z) inside car i's box grown by r? Writes local coords into _w. */
  _inCar(i, x, y, z, r, yLo = -1.4, yHi = 2.4) {
    const K = this._carK, o = i * 16;
    const dx = x - K[o + 12], dy = y - K[o + 13], dz = z - K[o + 14];
    const hl = K[o + 10] + r;
    if (dx * dx + dz * dz > (hl + K[o + 9]) * (hl + K[o + 9])) return false;
    const lx = K[o] * dx + K[o + 1] * dy + K[o + 2] * dz;
    const ly = K[o + 3] * dx + K[o + 4] * dy + K[o + 5] * dz;
    const lz = K[o + 6] * dx + K[o + 7] * dy + K[o + 8] * dz;
    if (Math.abs(lx) > K[o + 9] + r || Math.abs(lz) > hl || ly < yLo || ly > yHi) return false;
    _w.set(lx, ly, lz);
    return true;
  }

  _hitWalkers() {
    const crowd = this.crowd, L = this.carList, K = this._carK;
    for (let wi = crowd.count - 1; wi >= 0; wi--) {
      const w = crowd.walkers[wi];
      const dog = w.kind === 'dog';
      const r = dog ? 0.3 : 0.28, my = w.y + (dog ? 0.35 : 0.8);
      for (let ci = 0; ci < L.length && ci < 64; ci++) {
        if (!this._inCar(ci, w.x, my, w.z, r)) continue;
        if (!this.gore) { crowd.shoveClear(w); break; } // outside the fence, and clear of a car that still reaches them
        const car = L[ci], sp = K[ci * 16 + 11];
        if (sp < 3.5) { // a gentle bump: shove the walker aside, no damage
          const s = Math.sign(_w.x) || 1;
          _L.set(1, 0, 0).applyQuaternion(car.quaternion).multiplyScalar(s * 0.12);
          w.x += _L.x; w.z += _L.z;
          if (w.state === 0) { w.runX = _L.x / 0.12; w.runZ = _L.z / 0.12; w.state = 2; w.stateT = 1.5; w.panic = 1; w.free = true; }
          continue;
        }
        this._hitWalker(w, car, ci, sp, _w.x, _w.z);
        break;
      }
    }
  }

  _hitWalker(w, car, ci, sp, lx, lz) {
    const crowd = this.crowd, ctx = this.ctx;
    const K = this._carK, o = ci * 16, hw = K[o + 9], hl = K[o + 10];
    crowd.pelvisTransform(w, _p, _q);
    const dog = w.kind === 'dog';
    const v = car.velocity;
    // launch: mostly with the car, glancing hits throw sideways, always up
    _L.set(1, 0, 0).applyQuaternion(car.quaternion); // car's left
    const side = clamp(lx / hw, -1, 1), front = clamp(lz / hl, -1, 1);
    const up = Math.min(9.5, 2.4 + sp * 0.17) * (dog ? 1.1 : 1);
    _v.copy(v).multiplyScalar(0.72 + 0.28 * Math.max(0, front));
    _v.addScaledVector(_L, Math.sign(side || 1) * sp * (0.12 + 0.38 * Math.abs(side)));
    _v.y = Math.max(_v.y, 0) + up;
    _d.set(v.x, 0, v.z).normalize();
    _av.crossVectors(UP, _d).multiplyScalar(-(2 + sp * 0.35)); // tumble head-over-heels forwards
    _av.y += (Math.random() - 0.5) * 6;
    let rd = null;
    try {
      if (dog) rd = new DogRagdoll(ctx, { position: _p.clone(), quaternion: _q.clone(), velocity: _v.clone(), angularVelocity: _av.clone(), breed: w.type, ignoreCarsFor: 0.45 });
      else {
        const T = crowd.types[w.type];
        rd = new Ragdoll(ctx, { position: _p.clone(), quaternion: _q.clone(), velocity: _v.clone(), angularVelocity: _av.clone(), variant: T.variant, shirtColor: T.shirt, ignoreCarsFor: 0.45, pose: 'stand' });
      }
    } catch (e) { console.error('[blood] ragdoll spawn failed', e); }
    if (rd && !this.gore) rd.noBlood = true; // FX: dust + stars instead of blood on its impacts
    if (rd) for (const p of rd.parts) if (!/^(pelvis|torso|head)$/.test(p.name)) p.mesh.castShadow = false; // pileups: halve shadow draws
    const jay = w.jay, onRoad = w.onRoad, crossing = w.mode === 1, wtype = w.type;
    const gore0 = this.gore;
    const id = crowd.kill(w, gore0);   // BLOOD MODE: dead for the rest of the event (off: knocked over, gets back up)
    if (gore0 && id >= 0) { this._noteKill(id, 'local'); this._sendKill(id, _p, _v, car, sp); }
    if (!rd) return;
    while (this.rags.length >= this.Q.rags) this._freeze(this._oldestRag());
    const rag = { rd, kind: dog ? 'dog' : 'person', type: wtype, id, hits: 1, born: this.time, lastCar: car, lastHitT: this.time, spotT: 0, t0: performance.now() };
    this.rags.push(rag);
    this.stats.hits++; if (dog) this.stats.dogs++;
    // ---- break bones / rip limbs (BLOOD MODE only; otherwise they just get bowled over)
    const pos = _p.clone();
    const gore = this.gore;
    if (!gore) { /* intact ragdoll */ }
    else if (dog) {
      rd.breakLimb(pick(DOG_DETACH), 1); rd.breakLimb(pick(DOG_DETACH), 1);
      if (sp > 26) this._dismember(rag, car, sp, 1);
    } else {
      const n = sp < 9 ? 1 : sp < 16 ? 2 : sp < 24 ? 3 : 4;
      const order = Math.random() < 0.7 ? [0, 1, 2, 3] : [2, 3, 0, 1];
      if (Math.random() < 0.5) { const t = order[0]; order[0] = order[1]; order[1] = t; }
      for (let i = 0; i < n; i++) rd.breakLimb(PERSON_LIMBS_BREAK[order[i]], 0.8 + Math.random() * 0.4);
      if (sp > 31) this._dismember(rag, car, sp, sp > 40 ? 2 : 1);
    }
    // ---- fx / audio / events / score
    const fx = ctx.fx, audio = ctx.audio;
    try {
      if (gore) fx.blood(pos, null, clamp(0.5 + sp / 22, 0.6, 1.8));
      else { fx.dust(pos, 0.8, '#d8c8a8'); fx._stars?.(pos, 5); }
    } catch {}
    this._addSpot(pos.x, pos.z, 1.8, 150);
    if (gore) this.decals?.add(pos.x, pos.y, pos.z, 1.3 + Math.min(0.8, sp / 40));
    try {
      audio.play('ragdoll_thud', { position: pos, volume: 1 });
      if (gore) { audio.play('splat', { position: pos, volume: 0.9 }); audio.play('bonecrack', { position: pos, volume: 0.8 }); }
      if (dog) audio.play('yelp', { position: pos, volume: 1, pitch: 0.9 + Math.random() * 0.3 });
      else audio.play('scream', { position: pos, volume: 1, pitch: 0.95 + Math.random() * 0.25 });
    } catch {}
    crowd.panic(pos.x, pos.z, 30);
    this._panicScream(pos);
    if (car === this.mode.localCar && !this.mode.isAttract) { try { audio.play('crowd_ooh', { volume: 0.35 }); } catch {} }
    const cam = ctx.camera?.position;
    if (car === this.mode.localCar || (cam && cam.distanceToSquared(pos) < 400)) { try { bus.emit('camera:shake', { intensity: clamp(sp / 60, 0.05, 0.25), duration: 0.2 }); } catch {} }
    bus.emit('gore:hit', { car, victim: rd, kind: rag.kind, severity: sp, position: pos });
    let name, pts;
    if (!gore) { name = dog ? 'FETCH!' : 'PEDESTRIAN BOWLING'; pts = 150; }
    else if (dog) { name = sp > 30 ? 'HOT DOG' : 'DOG GONE'; pts = 300; }
    else if (!onRoad) { name = 'SIDEWALK SURFER'; pts = 450; }
    else if (jay) { name = 'JAYWALKER JUSTICE'; pts = 400; }
    else if (crossing) { name = 'RIGHT OF WAY'; pts = 350; }
    else { name = 'ROADKILL'; pts = 300; }
    this._award(car, name, pts + Math.round(sp * 4));
    if (sp > 33) this._award(car, 'HOME RUN', 250);
    const lv = this._lastVictim.get(car);
    if (lv && this.time - lv.t < 1.6) {
      lv.n++;
      this._award(car, lv.n >= 3 ? 'STRIKE!' : 'TWO FOR ONE', lv.n >= 3 ? 800 : 500);
    } else this._lastVictim.set(car, { t: this.time, n: 1 });
    if (lv && this.time - lv.t < 1.6) lv.t = this.time;
    if (this._cam && !this._camRag && this.time - (this._camT || -9) > 4) { this._camRag = rag; this._camT = this.time; try { this.mode._followRagdoll(rd); } catch {} }
    if (this._log) console.log(`[blood] HIT ${rag.kind} id=${id} by ${car.name || car.id} at ${(sp * 3.6).toFixed(0)} km/h (${name}) spawn ${(performance.now() - rag.t0).toFixed(2)} ms`);
  }

  // ------------------------------------------------------------------ kill sync (FIX-NORESPAWN)
  _noteKill(id, src) {
    if (this.killLog.length < 2000) this.killLog.push({ id, t: +this.time.toFixed(2), src });
  }

  /** Broadcast a kill: roster id, pelvis position, launch velocity, car id. Receivers ignore ids that are already dead. */
  _sendKill(id, pos, vel, car, severity) {
    if (!this.netOn) return;
    const r = (x) => Math.round(x * 100) / 100;
    try {
      this.ctx.replicator.sendEvent('blood:kill', {
        e: this.evKey, i: id, p: [r(pos.x), r(pos.y), r(pos.z)], v: vel ? [r(vel.x), r(vel.y), r(vel.z)] : null,
        c: car?.id ?? null, s: r(severity || 10),
      });
    } catch (e) { console.error('[blood] sendKill', e); }
  }

  /** Remote peer killed roster id d.i: our copy dies too (launched as a ragdoll if it is here, else spawned at d.p). */
  _onRemoteKill(d) {
    if (!d || d.e !== this.evKey || this.mode.isAttract || !this.enabled || !this.gore) return;
    const id = d.i | 0;
    if (!this.crowd) { if (this._pendingKills.length < 512) this._pendingKills.push(d); return; }
    const crowd = this.crowd;
    if (crowd.isDead(id) || !crowd.byId.has(id)) return;
    const car = d.c != null ? this.mode.cars.get(d.c) || null : null;
    const v = Array.isArray(d.v) ? _av.set(+d.v[0] || 0, +d.v[1] || 0, +d.v[2] || 0) : _av.set(0, 3, 0);
    const sev = +d.s || v.length();
    this._noteKill(id, 'remote');
    const w = crowd.killId(id);
    if (w) { this._launchWalker(w, v.clone(), sev, car && car.isLocal ? car : null, 'remote', true); }
    else if (Array.isArray(d.p)) {
      const e = crowd.byId.get(id);
      const dog = e.cross ? e.kind === 'dog' : !!e.dog;
      const type = e.cross ? e.type : (e.dog ? e.breed : e.type);
      _p.set(+d.p[0] || 0, +d.p[1] || 0, +d.p[2] || 0);
      _q.setFromAxisAngle(UP, Math.atan2(v.x, v.z) + Math.PI);
      this._spawnRag(dog, type, _p.clone(), _q.clone(), v.clone(), sev, null, 'remote', id);
    }
    if (this._log) console.log(`[blood] REMOTE KILL id=${id} ${w ? '(was walking here)' : '(spawned at sent position)'} dead=${crowd.deadIds.size}`);
  }

  /** Periodic full list: any id we still have alive dies (no position known: a live copy just drops dead). */
  _onRemoteDeadList(d) {
    if (!d || d.e !== this.evKey || !Array.isArray(d.l) || this.mode.isAttract || !this.enabled || !this.gore || !this.crowd) return;
    let n = 0;
    for (const raw of d.l) {
      const id = raw | 0, crowd = this.crowd;
      if (crowd.isDead(id) || !crowd.byId.has(id)) continue;
      n++;
      this._noteKill(id, 'list');
      const w = crowd.killId(id);
      if (w) this._launchWalker(w, _av.set((Math.random() - 0.5) * 2, 2.5, (Math.random() - 0.5) * 2).clone(), 4, null, 'remote', true);
    }
    if (n && this._log) console.log(`[blood] dead-list sync: ${n} more dead (total ${this.crowd.deadIds.size})`);
  }

  _syncDeadList(dt) {
    this._deadSyncT -= dt;
    if (this._deadSyncT > 0) return;
    this._deadSyncT = DEAD_SYNC_EVERY;
    if (!this.netOn || !this.crowd || !this.crowd.deadIds.size || !this.gore) return;
    try { this.ctx.replicator.sendEvent('blood:dead', { e: this.evKey, l: [...this.crowd.deadIds] }); } catch (e) { console.error('[blood] dead list', e); }
  }

  /** --stats/--bloodStats: per local lap, what the world remembers (proof for FIX-NORESPAWN). */
  _logLap(lap) {
    const c = this.crowd;
    const byLap = {};
    for (const k of this.corpses) byLap[k.lap] = (byLap[k.lap] || 0) + 1;
    console.log(`[blood] LAP ${lap}: corpses=${this.corpses.length} byLapKilled=${JSON.stringify(byLap)} dead=${c ? c.deadIds.size : 0} aliveRoster=${c ? c.aliveRoster : 0}/${c ? c.rosterSize : 0} deadSpawnViolations=${c ? c.violations : 0} decals=${this.decals?.count || 0}`);
    if (c && c.deadIds.size) console.log(`[blood] dead ids: ${[...c.deadIds].join(',')}`);
  }

  /** Lap the local car is driving (1-based; race:lap carries completed laps). */
  _curLap() { return this._lapNow || 1; }

  /** Shockwaves: walkers near the blast become flying ragdolls (radial + up kick), live ragdolls get thrown again.
   *  FIX-HITCH2: the walkers are queued (_blastQ) and launched at most LAUNCH_PER_FRAME per rendered frame (a chain of
   *  barrels next to a sidewalk used to spawn 5 ragdolls per explosion inside one physics step). */
  _onExplosion(e) {
    const p = e?.position; if (!p) return;
    if (e.remote && this.gore) return; // owner sends the kills and the body poses; don't simulate the blast twice
    const R = e.radius || 10, F = e.force || 14;
    const crowd = this.crowd;
    if (crowd && this.enabled) {
      if (!this.gore) {
        // stay on the safe side of the fence: a blast scatters them further out, it does not throw them into the road
        for (let i = 0; i < crowd.count; i++) {
          const w = crowd.walkers[i];
          const dx = w.x - p.x, dz = w.z - p.z;
          if (dx * dx + dz * dz > (R * 1.4) * (R * 1.4)) continue;
          crowd._fleeOut(w);
        }
      } else {
        let n = 0;
        for (let i = crowd.count - 1; i >= 0 && n < 5; i--) {
          const w = crowd.walkers[i];
          const dx = w.x - p.x, dz = w.z - p.z, d = Math.hypot(dx, dz);
          if (d > R * 0.8) continue;
          if (this._blastQ.some((q) => q.w === w)) continue; // already flagged by an earlier blast of the chain
          if (this._blastQ.length >= BLAST_Q_MAX) break;
          this._blastQ.push({ w, entry: w.entry, kind: w.kind, type: w.type, px: p.x, pz: p.z, R, F, car: e.car && e.car.isLocal !== undefined ? e.car : null, t: this.time });
          n++;
        }
        crowd.panic(p.x, p.z, R * 2.2);
      }
    }
    for (const r of this.rags) {
      const t = r.rd.torso.translation();
      const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
      if (d > R) continue;
      const k = F * Math.sqrt(1 - d / R), m = r.rd.mass;
      r.rd.applyImpulse({ x: (dx / (d || 1)) * k * m, y: (k * 0.8 + 3) * m, z: (dz / (d || 1)) * k * m });
      if (this.gore && d < R * 0.4 && Math.random() < 0.6) this._dismember(r, null, 30, 1);
    }
  }

  /** FIX-HITCH2: launch queued blast victims, LAUNCH_PER_FRAME per rendered frame (the frame share is reset in update()).
   *  The kick is computed from where the walker is NOW (it was panicking for a step or two), with the same formula. */
  _drainBlastQ() {
    const Q = this._blastQ, crowd = this.crowd;
    if (!Q.length) return;
    if (!crowd || !this.enabled) { Q.length = 0; return; }
    while (Q.length && this._launchLeft > 0) {
      const q = Q.shift();
      const w = q.w;
      // still the same living individual? (slots are recycled: entry/kind/type must match and it must still be alive)
      const idx = crowd.walkers.indexOf(w);
      if (idx < 0 || idx >= crowd.count || w.entry !== q.entry || w.kind !== q.kind || w.type !== q.type) continue;
      if (this.time - q.t > 0.5) continue; // stale (should not happen: drained every frame)
      const dx = w.x - q.px, dz = w.z - q.pz, d = Math.hypot(dx, dz);
      const k = q.F * 1.25 * Math.sqrt(Math.max(0, 1 - d / q.R)) + 3;
      const ix = d > 0.01 ? dx / d : Math.random() - 0.5, iz = d > 0.01 ? dz / d : Math.random() - 0.5;
      _v.set(ix * k, k * 0.85 + 4, iz * k);
      this._launchLeft--;
      this._launchWalker(w, _v, k, q.car, 'blast');
    }
  }

  /** Turn a walker into a flying ragdoll with an explicit launch velocity (explosions). */
  _launchWalker(w, vel, severity, car, cause, remote = false) {
    const crowd = this.crowd;
    crowd.pelvisTransform(w, _p, _q);
    const dog = w.kind === 'dog', type = w.type;
    const pos = _p.clone(), quat = _q.clone();
    const gore0 = this.gore;
    const id = crowd.kill(w, gore0);
    if (gore0 && id >= 0 && !remote) { this._noteKill(id, 'local'); this._sendKill(id, pos, vel, car, severity); }
    this._spawnRag(dog, type, pos, quat, vel, severity, car, cause, id);
  }

  /** Ragdoll for a person/dog of `type` at pos/quat flying with vel (blasts, remote kills). */
  _spawnRag(dog, type, pos, quat, vel, severity, car, cause, id = -1) {
    const crowd = this.crowd, ctx = this.ctx;
    _av.set((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 10);
    let rd = null;
    try {
      if (dog) rd = new DogRagdoll(ctx, { position: pos.clone(), quaternion: quat.clone(), velocity: vel.clone(), angularVelocity: _av.clone(), breed: type, ignoreCarsFor: 0.2 });
      else { const T = crowd.types[type] || crowd.types[0]; rd = new Ragdoll(ctx, { position: pos.clone(), quaternion: quat.clone(), velocity: vel.clone(), angularVelocity: _av.clone(), variant: T.variant, shirtColor: T.shirt, ignoreCarsFor: 0.2, pose: 'stand' }); }
    } catch (e) { console.error('[blood] ragdoll spawn failed', e); }
    if (!rd) return;
    if (!this.gore) rd.noBlood = true;
    for (const pp of rd.parts) if (!/^(pelvis|torso|head)$/.test(pp.name)) pp.mesh.castShadow = false;
    while (this.rags.length >= this.Q.rags) this._freeze(this._oldestRag());
    const rag = { rd, kind: dog ? 'dog' : 'person', type, id, hits: 1, born: this.time, lastCar: null, lastHitT: this.time, spotT: 0, remote: cause === 'remote' };
    this.rags.push(rag);
    this.stats.hits++; if (dog) this.stats.dogs++;
    if (this.gore) {
      if (dog) rd.breakLimb(pick(DOG_DETACH), 1);
      else { rd.breakLimb(pick(PERSON_LIMBS_BREAK), 1); rd.breakLimb(pick(PERSON_LIMBS_BREAK), 1); }
      if (severity > 18 && Math.random() < 0.5) this._dismember(rag, car, severity, 1);
    }
    try {
      if (dog) ctx.audio.play('yelp', { position: pos, volume: 1, pitch: 1 + Math.random() * 0.3 });
      else ctx.audio.play('scream', { position: pos, volume: 1, pitch: 1 + Math.random() * 0.3 });
    } catch {}
    if (this.gore && cause === 'remote') { try { ctx.fx.blood(pos, null, clamp(0.5 + severity / 22, 0.6, 1.6)); } catch {} this._addSpot(pos.x, pos.z, 1.8, 150); this.decals?.add(pos.x, pos.y, pos.z, 1.5); }
    bus.emit('gore:hit', { car, victim: rd, kind: rag.kind, severity, position: pos.clone(), cause });
    if (car) {
      if (cause === 'blast') this._award(car, dog ? 'FLYING FIDO' : 'HUMAN CANNONBALL', 300);
      else this._award(car, dog ? 'DOG GONE' : 'ROADKILL', 300 + Math.round(severity * 4)); // our car's hit, seen first by a peer
    }
    if (this._log) console.log(`[blood] ${cause === 'blast' ? 'BLAST' : 'LAUNCH'} ${rag.kind} id=${id} at ${severity.toFixed(1)} m/s (${cause})`);
  }

  _panicScream(pos) {
    const c = this.crowd; if (!c) return;
    let best = null, bd = 900;
    for (let i = 0; i < c.count; i++) {
      const w = c.walkers[i]; if (w.kind !== 'person') continue;
      const d = (w.x - pos.x) ** 2 + (w.z - pos.z) ** 2;
      if (d < bd && d > 9) { bd = d; best = w; }
    }
    if (best) { try { this.ctx.audio.play('scream', { position: _v.set(best.x, best.y + 1.5, best.z), volume: 0.75, pitch: 1.05 + Math.random() * 0.3 }); } catch {} }
  }

  _award(car, name, pts) {
    const sk = this.mode.scoring;
    if (!sk || !car || !car.isLocal) return;
    try { sk.award(car, name, pts, 'gore:' + name); car.addNitro?.(0.02); } catch (e) { console.error('[blood] award', e); }
  }

  /** Rip `count` limbs (or the head) off a ragdoll. */
  _dismember(rag, car, sp, count = 1) {
    const rd = rag.rd;
    const det = rd.detached || null;
    for (let k = 0; k < count; k++) {
      let name = null;
      if (rag.kind === 'dog') {
        const opts = DOG_DETACH.filter((n) => !(det && det.has(n)));
        if ((rag.hits >= 3 || (sp > 24 && Math.random() < 0.3)) && !(det && det.has('head'))) name = 'head';
        else if (opts.length) name = pick(opts);
      } else {
        const headOK = !(det && det.has('head'));
        if (headOK && (rag.hits >= 3 || (sp > 22 && Math.random() < 0.28))) name = 'head';
        else {
          // prefer limbs that are already broken, skip parts that hang from something already gone
          const broken = rd.broken ? [...rd.broken] : [];
          const avail = (n) => !(det && (det.has(n) || det.has(PARENT[n]))) && (rd.joints.some((j) => j.name === n) || (rd.brokenJoints || []).some((j) => j.name === n));
          const cand = broken.filter(avail);
          const all = PERSON_DETACH.filter(avail);
          name = cand.length && Math.random() < 0.6 ? pick(cand) : (all.length ? pick(all) : null);
          if (!name && headOK) name = 'head';
        }
      }
      if (!name) return;
      const part = rd.detachLimb(name);
      if (!part) continue;
      const t = part.body.translation();
      _p.set(t.x, t.y, t.z);
      // fling the part away with a spin
      const m = part.mass || 2;
      const v = car?.velocity;
      part.body.applyImpulse({ x: ((v?.x || 0) * 0.15 + (Math.random() - 0.5) * 6) * m, y: (4 + Math.random() * 4) * m, z: ((v?.z || 0) * 0.15 + (Math.random() - 0.5) * 6) * m }, true);
      part.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * m * 0.6, y: (Math.random() - 0.5) * m * 0.6, z: (Math.random() - 0.5) * m * 0.6 }, true);
      this._spurt(rag, part.body, 0, 0, 0, 1.4 + Math.random() * 0.8);       // from the torn end of the limb
      const parentName = rag.kind === 'dog' ? 'torso' : PARENT[name];
      const pp = rd.byName[parentName];
      if (pp) {
        let ox, oy, oz;
        if (rag.kind === 'dog') { const dd = dogDims(rd.breed || 0); const off = name === 'head' ? [0, dd.neck.y, dd.neck.z] : name === 'tail' ? [0, dd.tail.y, dd.tail.z] : [name.endsWith('L') ? dd.hipX : -dd.hipX, dd.hipY, name.startsWith('legF') ? dd.hipZ : -dd.hipZ]; [ox, oy, oz] = off; }
        else { const a = OFFS[name], b = OFFS[parentName]; ox = a.x - b.x; oy = a.y - b.y; oz = a.z - b.z; }
        this._spurt(rag, pp.body, ox, oy, oz, 1.8 + Math.random());          // and from the stump
      }
      this.stats.dismember++;
      if (name === 'head') this.stats.heads++;
      try {
        this.ctx.fx.blood(_p, null, 1.6);
        this.ctx.audio.play('splat', { position: _p, volume: 1, pitch: 0.8 + Math.random() * 0.3 });
        this.ctx.audio.play('bonecrack', { position: _p, volume: 0.9, pitch: 0.8 });
      } catch {}
      this._addSpot(_p.x, _p.z, 1.5, 150);
      if (this.gore) this.decals?.add(_p.x, _p.y, _p.z, 1.1);
      bus.emit('gore:dismember', { car, victim: rd, kind: rag.kind, part: name, position: _p.clone() });
      if (car) this._award(car, name === 'head' ? 'HEADS UP!' : 'LIMB-O', name === 'head' ? 600 : 350);
    }
  }

  _spurt(rag, body, ox, oy, oz, life) {
    let s = null;
    for (const x of this.spurts) if (!x.active) { s = x; break; }
    if (!s) return;
    s.active = true; s.rag = rag; s.body = body; s.ox = ox; s.oy = oy; s.oz = oz; s.t = 0; s.life = life; s.acc = 0;
  }

  _oldestRag() {
    let best = this.rags[0];
    for (const r of this.rags) if (r.rd.isResting && !best.rd.isResting) best = r; else if (r.born < best.born && (r.rd.isResting === best.rd.isResting)) best = r;
    return best;
  }

  _stepRags(dt) {
    const K = this._carK, L = this.carList, cam = this.ctx.camera?.position;
    for (let i = this.rags.length - 1; i >= 0; i--) {
      const rag = this.rags[i], rd = rag.rd;
      if (rag.remote) {
        if (!rag._parked) {
          rag._parked = true;
          try { const bs = rd.bodies || []; for (const b of bs) b.setEnabled(false); } catch {}
        }
        const pose = this.ctx.worldSync?.ragPose(rag.id);
        if (pose && rd.bodies) {
          try {
            const origin = rd.torso || rd.pelvis;
            const t = origin.translation();
            const dx = pose.x - t.x, dy = pose.y - t.y, dz = pose.z - t.z;
            if (dx * dx + dy * dy + dz * dz > 1e-6) {
              for (const b of rd.bodies) {
                const p0 = b.translation();
                b.setTranslation({ x: p0.x + dx, y: p0.y + dy, z: p0.z + dz }, true);
              }
            }
          } catch {}
          if (pose.settle) { this._freeze(rag); continue; }
        }
        if (this.time - rag.born > 8) this._freeze(rag);
        continue;
      }
      rd.fixedUpdate(dt);
      if (rag.kind === 'dog' && rd.impactPending > 0) { this._dogImpact(rag, rd.impactPending); rd.impactPending = 0; }
      const age = this.time - rag.born;
      // second (third...) hits: a fast car ploughs through the body again
      if (age > 0.25) {
        const t = rd.torso.translation();
        const tv = rd.velocity;
        for (let ci = 0; ci < L.length && ci < 64; ci++) {
          const car = L[ci];
          if (car === rag.lastCar && this.time - rag.lastHitT < 0.7) continue;
          if (this.time - rag.lastHitT < 0.25) break;
          const v = car.velocity; if (!v) continue;
          const rel = Math.hypot(v.x - tv.x, v.y - tv.y, v.z - tv.z);
          if (rel < 6) continue;
          if (!this._inCar(ci, t.x, t.y, t.z, 0.45, -1.2, 2.0)) continue;
          rag.hits++; rag.lastCar = car; rag.lastHitT = this.time;
          rd.applyImpulse({ x: (v.x - tv.x) * rd.mass * 0.35, y: rd.mass * (2 + rel * 0.08), z: (v.z - tv.z) * rd.mass * 0.35 });
          if (this.gore) this._dismember(rag, car, rel, rel > 22 ? 2 : 1);
          try { this.ctx.audio.play('ragdoll_thud', { position: _p.set(t.x, t.y, t.z), volume: 1 }); } catch {}
          if (rag.kind === 'person' && rd.detached && !rd.detached.has('head')) { try { this.ctx.audio.play('scream', { position: _p, volume: 0.9, pitch: 1.2 }); } catch {} }
          bus.emit('gore:hit', { car, victim: rd, kind: rag.kind, severity: rel, position: _p.clone() });
          break;
        }
      }
      // freeze resting / old / far ragdolls into corpses
      let far = false;
      // far: only once it had time to fall (remote kills spawn far from our camera; frozen mid-air = floating corpse)
      if (cam) { const p = rd.position; far = age > 4 && (p.x - cam.x) ** 2 + (p.z - cam.z) ** 2 > 220 * 220; }
      if ((rd.isResting && age > 2.5) || age > 14 || far || rd.position.y < (this.track.bounds?.min?.y ?? -50)) this._freeze(rag);
    }
  }

  _dogImpact(rag, imp) {
    const rd = rag.rd;
    if (this.time - (rag.spotT || 0) < 0.25) return;
    rag.spotT = this.time;
    const p = rd.lastImpactPoint;
    try {
      if (this.gore) this.ctx.fx.blood(p, null, clamp(imp / 160, 0.3, 1.4)); else if (imp > 120) this.ctx.fx.dust(p, 0.4, '#d8c8a8');
      this.ctx.audio.play('ragdoll_thud', { position: p, volume: clamp(imp / 200, 0.3, 1) });
      if (imp > 90 && Math.random() < 0.5) this.ctx.audio.play('yelp', { position: p, volume: 0.7, pitch: 1.1 + Math.random() * 0.3 });
    } catch {}
    this._addSpot(p.x, p.z, 1.0, 90);
  }

  _onRagImpact(e) {
    const rd = e?.ragdoll; if (!rd || !e.point) return;
    let rag = null;
    for (const r of this.rags) if (r.rd === rd) { rag = r; break; }
    if (!rag) return;
    if (this.time - (rag.spotT || 0) < 0.3) return;
    rag.spotT = this.time;
    this._addSpot(e.point.x, e.point.z, 1.1, 90);
  }

  _freeze(rag) {
    const i = this.rags.indexOf(rag);
    if (i < 0) return;
    this.rags.splice(i, 1);
    for (const s of this.spurts) if (s.active && s.rag === rag) { s.active = false; s.rag = null; s.body = null; }
    const rd = rag.rd;
    // BLOOD MODE off: bowled-over (intact) pedestrians shake it off, get back up and stagger away
    if (rd.noBlood && !rd.detached && rag.type !== undefined && this.crowd && !rd.disposed) {
      const c0 = this.crowd;
      if (c0.count >= c0.max) { if (rag.id >= 0) c0.unout(rag.id); try { rd.dispose(); } catch {} return; } // back on its schedule later
      try {
        const t = rd.torso.translation();
        const c = this.crowd, w = c._alloc();
        if (w) {
          if (rag.id >= 0) c.relink(rag.id, w); // the same individual, not a new one
          w.kind = rag.kind; w.type = rag.type; w.mode = 0; w.free = true; w.idle = false;
          w.x = t.x; w.z = t.z; w.y = t.y; w.ref = this.track.path.getClosest(_p.set(t.x, t.y, t.z)).t * c.n | 0;
          c._ground(w);
          w.yaw = Math.random() * Math.PI * 2; w.runX = Math.sin(w.yaw); w.runZ = Math.cos(w.yaw);
          w.speed = 1.1; w.sdir = Math.random() < 0.5 ? 1 : -1; w.latTarget = Math.sign(w.lat || 1) * (c.hw + Math.min(c.sw * 0.5, 2.2));
          w.alert = 0.6; w.seed = (Math.random() * 1e6) | 0; w.phase = 0;
          w.state = 4; w.stateT = 0.5; w.pitch = 1.5; // S_DOWN -> S_GETUP -> run off
          try { this.ctx.fx._stars?.(_p.set(t.x, t.y + 0.6, t.z), 4); } catch {}
          try { rd.dispose(); } catch {}
          return;
        }
      } catch (e) { console.error('[blood] getup', e); }
    }
    if (rd.noBlood && rag.id >= 0 && this.crowd) this.crowd.unout(rag.id); // (gore off, getup failed)
    // FIX-HITCH2: physics stops now (bodies disabled, meshes stay in the last pose); the corpse bake (11 geometry clones +
    // merge + ground ray, ~0.5-3 ms) runs from update(), 1 per frame. Freezes come in bursts exactly in the crash frames
    // (the ragdoll cap is hit when a blast launches several walkers).
    try { rd.update(0); rd.halt?.(); } catch {}
    this._bakeQ.push(rag);
  }

  /** Deferred second half of _freeze: corpse mesh (one merged geometry), blood pool, eviction. */
  _bakeCorpse(rag) {
    const rd = rag.rd;
    if (rd.disposed) return;
    try {
      const t = rd.torso.translation();
      // sank in the harbour / sea: no corpse (it would sit on the bed forever)
      let sunk = false;
      try { sunk = !!this.track.isInWater?.(_p.set(t.x, t.y, t.z)) && t.y < (this.track.waterLevel ?? -1e9) + 0.25; } catch {}
      if (sunk || t.y < (this.track.bounds?.min?.y ?? -50)) { try { rd.dispose(); } catch {} return; }
      // frozen before it came to rest (pool full / old / far): drop it onto the ground so no corpse floats mid-air
      const groundY = this._groundBelow(t.x, t.y, t.z);
      if (!rd.isResting) this._dropToGround(rd, groundY);
      const tp = (rd.byName?.torso?.mesh?.position) || _w.set(t.x, t.y, t.z); // torso after the drop = corpse origin
      const ox = tp.x, oy = tp.y, oz = tp.z;
      const g = new THREE.Group(); g.name = 'blood:corpse';
      g.position.set(ox, oy, oz);
      // bake the final pose into ONE geometry (1 draw per corpse instead of 7-11); freed in _removeCorpse
      let geo = null;
      try {
        const list = [];
        for (const p of rd.parts) {
          const m = p.mesh; m.updateMatrix();
          const gg = m.geometry.clone();
          _m4.makeTranslation(-ox, -oy, -oz).multiply(m.matrix);
          gg.applyMatrix4(_m4);
          list.push(gg);
        }
        geo = mergeGeometries(list, false);
        for (const gg of list) gg.dispose();
      } catch (e) { geo = null; }
      if (geo) { geo.computeBoundingSphere(); const mesh = new THREE.Mesh(geo, characterMaterial()); mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); g.add(mesh); }
      else for (const p of rd.parts) { const m = p.mesh; m.position.sub(g.position); m.castShadow = false; g.add(m); }
      this.ctx.scene.add(g);
      // blood under it: persistent splat + a permanent bloody-tyre source (corpses persist for the whole event)
      const bloody = this.gore;
      this.corpses.push({ group: g, geo, x: ox, y: oy, z: oz, born: this.time, squishT: -9, kind: rag.kind, squished: 0, id: rag.id ?? -1, lap: this._curLap(), bloody });
      if (bloody) this.decals?.add(ox, oy, oz, rag.kind === 'dog' ? 1.9 : 2.7, { pool: true });
    } catch (e) { console.error('[blood] freeze', e); }
    try { rd.dispose(); } catch {}
    this._evictCorpses();
  }

  /** Static ground height under (x, z) (first static surface below y + 1.2), or null. */
  _groundBelow(x, y, z) {
    try {
      const h = this.ctx.physics.raycast({ x, y: y + 1.2, z }, { x: 0, y: -1, z: 0 }, 40, GROUND_RAY);
      return h ? h.point.y : null;
    } catch { return null; }
  }

  /** Move a not-yet-resting ragdoll's meshes down onto the ground: attached parts as one piece (by the lowest part),
   *  torn-off limbs each on their own. Meshes are re-baked right after, so only mesh positions change. */
  _dropToGround(rd, groundY) {
    if (groundY === null) return;
    const det = rd.detached;
    let low = Infinity;
    for (const p of rd.parts) { if (det && det.has(p.name)) continue; low = Math.min(low, p.mesh.position.y); }
    const drop = low - (groundY + 0.12);
    if (drop > 0.15) for (const p of rd.parts) if (!(det && det.has(p.name))) p.mesh.position.y -= drop;
    if (det) for (const p of rd.parts) {
      if (!det.has(p.name)) continue;
      const m = p.mesh.position, gy = this._groundBelow(m.x, m.y, m.z) ?? groundY;
      if (m.y - (gy + 0.08) > 0.15) m.y = gy + 0.08;
    }
  }

  /** Soft cap: evict the farthest corpse that is > 60 m away AND outside the camera frustum. Only above the hard cap
   *  (1.3x) the farthest one goes regardless. Corpses never fade with time. */
  _evictCorpses() {
    const cap = this.Q.corpses, hard = Math.round(cap * 1.3);
    if (this.corpses.length <= cap) return;
    const camObj = this.ctx.camera, cam = camObj?.position;
    if (!cam) { while (this.corpses.length > hard) this._removeCorpse(0); return; }
    const fr = this._frustum || (this._frustum = new THREE.Frustum());
    const sph = this._sph || (this._sph = new THREE.Sphere());
    try { camObj.updateMatrixWorld(); _m4.multiplyMatrices(camObj.projectionMatrix, camObj.matrixWorldInverse); fr.setFromProjectionMatrix(_m4); } catch {}
    while (this.corpses.length > cap) {
      let bi = -1, bd = 60 * 60, fi = 0, fd = -1;
      for (let i = 0; i < this.corpses.length; i++) {
        const c = this.corpses[i], d = (c.x - cam.x) ** 2 + (c.z - cam.z) ** 2;
        if (d > fd) { fd = d; fi = i; }
        if (d <= bd) continue;
        sph.center.set(c.x, c.y, c.z); sph.radius = 2.5;
        if (fr.intersectsSphere(sph)) continue;
        bd = d; bi = i;
      }
      if (bi >= 0) this._removeCorpse(bi);
      else if (this.corpses.length > hard) this._removeCorpse(fi);
      else break;
    }
  }

  _removeCorpse(i) {
    const c = this.corpses[i];
    this.corpses.splice(i, 1);
    c.group.parent?.remove(c.group);
    c.group.clear(); // material is shared; part meshes share cached geometry
    if (c.geo) { c.geo.dispose(); c.geo = null; }
  }

  _squishCorpses() {
    if (!this.gore) return;
    const L = this.carList, K = this._carK;
    for (const c of this.corpses) {
      if (this.time - c.squishT < 1.2) continue;
      for (let ci = 0; ci < L.length && ci < 64; ci++) {
        if (K[ci * 16 + 11] < 6) continue;
        if (!this._inCar(ci, c.x, c.y, c.z, 0.2, -1.5, 1.5)) continue;
        c.squishT = this.time; c.squished++;
        const s = Math.max(0.3, 1 - 0.3 * c.squished);
        c.group.scale.set(1 + (1 - s) * 0.4, s, 1 + (1 - s) * 0.4);
        _p.set(c.x, c.y, c.z);
        try { this.ctx.fx.blood(_p, null, 0.9); this.ctx.audio.play('splat', { position: _p, volume: 0.8, pitch: 0.7 + Math.random() * 0.3 }); } catch {}
        this._addSpot(c.x, c.z, 1.4, 150);
        if (this.gore) this.decals?.add(c.x, c.y, c.z, 1.2);
        this.stats.squish++;
        this._award(L[ci], 'SPEED BUMP', 150);
        break;
      }
    }
  }

  _addSpot(x, z, r, life) {
    if (!this.gore) return;
    let s = null, oldest = null;
    for (const sp of this.spots) { if (sp.until < this.time) { s = sp; break; } if (!oldest || sp.until < oldest.until) oldest = sp; }
    s = s || oldest;
    s.x = x; s.z = z; s.r2 = r * r; s.until = this.time + life;
  }

  _tyres() {
    if (!this.gore) return;
    const fx = this.ctx.fx; if (!fx?.bloodyTyre) return;
    const L = this.carList, S = this.spots, now = this.time, CS = this.corpses;
    let any = false;
    for (const s of S) if (s.until > now) { any = true; break; }
    if (!any && !CS.length) return;
    for (let ci = 0; ci < L.length; ci++) {
      const car = L[ci], p = car.position;
      // corpse pools: permanent blood sources
      for (let k = 0; k < CS.length; k++) {
        const s = CS[k]; if (!s.bloody) continue;
        const dx = p.x - s.x, dz = p.z - s.z;
        if (dx * dx + dz * dz > 25) continue;
        const ws = car.wheels; if (!ws) break;
        for (let i = 0; i < ws.length && i < 4; i++) {
          const wp = ws[i].worldPos; if (!wp || !ws[i].contact) continue;
          const ex = wp.x - s.x, ez = wp.z - s.z;
          if (ex * ex + ez * ez < CORPSE_BLOOD_R2) { fx.bloodyTyre(car, i, 40 + Math.random() * 20); this.stats.bloodyWheels++; }
        }
      }
      if (!any) continue;
      for (let k = 0; k < S.length; k++) {
        const s = S[k]; if (s.until < now) continue;
        const dx = p.x - s.x, dz = p.z - s.z;
        if (dx * dx + dz * dz > 25) continue;
        const ws = car.wheels; if (!ws) break;
        for (let i = 0; i < ws.length && i < 4; i++) {
          const wp = ws[i].worldPos; if (!wp || !ws[i].contact) continue;
          const ex = wp.x - s.x, ez = wp.z - s.z;
          if (ex * ex + ez * ez < s.r2) { fx.bloodyTyre(car, i, 40 + Math.random() * 20); this.stats.bloodyWheels++; }
        }
      }
    }
  }

  // ------------------------------------------------------------------ per render frame
  update(dt) {
    const t0 = performance.now();
    this._launchLeft = LAUNCH_PER_FRAME; // FIX-HITCH2: new frame -> new share of blast launches
    try {
      const on = this.enabled;
      if (on) this._ensureCrowd();
      if (this.crowd) {
        if (!on) { if (this.crowd.count) this.crowd.clear(); this.crowd.group.visible = false; }
        else {
          this.crowd.group.visible = true;
          this.crowd.allowCross = this.gore;
          this.crowd.safe = !this.gore;
          if (this._test) this._bloodTest(dt);
          if (args().bloodPose) this._bloodPose();
          if (args().bloodRevisit) this._bloodRevisit();
          this.crowd.update(dt, this.T, this.ctx.camera?.position, this.carList);
        }
      }
      for (const r of this.rags) r.rd.update(dt);
      if (this._bakeQ.length) { let n = this._bakeQ.length > 6 ? 2 : 1; while (n-- > 0 && this._bakeQ.length) this._bakeCorpse(this._bakeQ.shift()); }
      if (this._camRag && this.time - this._camT > 3) { this._camRag = null; try { this.mode._clearFollow(); } catch {} }
      this._updateSpurts(dt);
      // corpses stay for the whole event (FIX-NORESPAWN): only distance-hidden (1 draw each, frustum-culled by three)
      const cam = this.ctx.camera?.position;
      if (cam) {
        const V2 = CORPSE_VIEW * CORPSE_VIEW;
        for (let i = 0; i < this.corpses.length; i++) { const c = this.corpses[i]; c.group.visible = (c.x - cam.x) ** 2 + (c.z - cam.z) ** 2 < V2; }
      }
      this._syncDeadList(dt);
    } catch (e) { console.error('[blood] update', e && e.stack || e); }
    const st = this.stats;
    st.msFrame += performance.now() - t0; st.n++;
    if (this._log) {
      this._statT += dt;
      if (this._statT > 3) {
        let ims = 0, sh = 0; if (this.crowd) for (const im of this.crowd._allIM) if (im.visible) { ims++; if (im.castShadow) sh++; }
        console.log(`[blood] ims=${ims} shadowIms=${sh} ragMeshes=${this.rags.reduce((a, r) => a + r.rd.parts.length, 0)}`);
        const cr = this.crowd;
        console.log(`[blood] frame ${(st.msFrame / st.n).toFixed(3)}ms fixed ${(st.msFixed / st.n).toFixed(3)}ms alive=${cr?.count || 0} spawned=${cr?.spawnedTotal || 0} rags=${this.rags.length} corpses=${this.corpses.length} hits=${st.hits} dogs=${st.dogs} dismember=${st.dismember} heads=${st.heads} squish=${st.squish} bloodyWheels=${st.bloodyWheels} dead=${cr?.deadIds.size || 0} roster=${cr?.aliveRoster || 0}/${cr?.rosterSize || 0} deadSpawnViolations=${cr?.violations || 0} decals=${this.decals?.count || 0}`);
        this._statT = 0; st.msFrame = 0; st.msFixed = 0; st.n = 0;
        if (cr && cr.deadIds.size && (this._statN = (this._statN || 0) + 1) % 5 === 0) console.log(`[blood] dead ids: ${[...cr.deadIds].sort((a, b) => a - b).join(',')}`);
      }
    }
  }

  _updateSpurts(dt) {
    const fx = this.ctx.fx;
    for (const s of this.spurts) {
      if (!s.active) continue;
      s.t += dt;
      if (s.t > s.life || !s.body || s.rag?.rd?.disposed) { s.active = false; s.rag = null; s.body = null; continue; }
      s.acc += dt * 20 * (1 - s.t / s.life * 0.6);
      if (s.acc < 1) continue;
      s.acc -= Math.floor(s.acc);
      let tr, rr;
      try { tr = s.body.translation(); rr = s.body.rotation(); } catch { s.active = false; continue; }
      _q.set(rr.x, rr.y, rr.z, rr.w);
      _v.set(s.ox, s.oy, s.oz).applyQuaternion(_q);
      _p.set(tr.x + _v.x, tr.y + _v.y, tr.z + _v.z);
      if (s.ox === 0 && s.oy === 0 && s.oz === 0) _d.set(0, 1, 0).applyQuaternion(_q); // torn end of a limb points +Y
      else _d.copy(_v).normalize();
      // pulsing jet (heartbeat): stronger every ~0.3 s
      const pulse = 0.6 + 0.6 * Math.max(0, Math.sin(s.t * 20));
      try { fx.bloodSpurt?.(_p, _d, pulse * (1 - s.t / s.life * 0.5)); } catch {}
    }
  }

  /** --bloodRevisit=<lap>: once the local car is on that lap, park a camera for 10 s on the oldest corpse killed on an
   *  earlier lap (FIX-NORESPAWN proof screenshots: the lap-1 victim still lies there, blood and all). */
  _bloodRevisit() {
    const want = parseInt(args().bloodRevisit, 10) || 2;
    if (this._revisitDone || this._curLap() < want || !this.corpses.length) {
      if (this._revisitT && this.time > this._revisitT) { this._revisitT = 0; try { this.mode.ctx.cameraRig?.setOverride(null); } catch {} }
      return;
    }
    const c = this.corpses.find((k) => k.lap < want);
    if (!c) return;
    this._revisitDone = true; this._revisitT = this.time + 10;
    const target = new THREE.Vector3(c.x, c.y, c.z);
    console.log(`[blood] REVISIT corpse id=${c.id} killed on lap ${c.lap} at t=${c.born.toFixed(1)}s, now lap ${this._curLap()} t=${this.time.toFixed(1)}s (age ${(this.time - c.born).toFixed(0)} s) @${c.x.toFixed(1)},${c.z.toFixed(1)}`);
    import('../modes/cams.js').then(({ makeChaseCam }) => {
      this.mode.ctx.cameraRig?.setOverride(makeChaseCam(() => target, null, { dist: 5.5, height: 2.6, side: 2.5, lerp: 30, fov: 55 }));
    }).catch(() => {});
  }

  /** --bloodPose: during the countdown drop a broken person + dog right in front of the local car (close-up check). */
  _bloodPose() {
    const car = this.mode.localCar; if (!car || !this.crowd) return;
    const t = this.mode.time;
    if (!this._poseA && t > 1.5) {
      this._poseA = true;
      _d.set(0, 0, 1).applyQuaternion(car.quaternion); _L.set(1, 0, 0).applyQuaternion(car.quaternion);
      const T = this.crowd.types[0];
      _p.copy(car.position).addScaledVector(_d, 7).addScaledVector(_L, 1.2); _p.y += 1.4;
      _q.copy(car.quaternion);
      const rd = new Ragdoll(this.ctx, { position: _p.clone(), quaternion: _q.clone(), velocity: new THREE.Vector3(0, 1, 0), variant: T.variant, shirtColor: T.shirt, ignoreCarsFor: 0 });
      for (const n of PERSON_LIMBS_BREAK) rd.breakLimb(n, 1);
      this.rags.push({ rd, kind: 'person', hits: 1, born: this.time, lastCar: null, lastHitT: this.time, spotT: 0 });
      _p.copy(car.position).addScaledVector(_d, 7).addScaledVector(_L, -1.8); _p.y += 1;
      const dg = new DogRagdoll(this.ctx, { position: _p.clone(), quaternion: _q.clone(), velocity: new THREE.Vector3(0, 1, 0), breed: 1, ignoreCarsFor: 0 });
      this.rags.push({ rd: dg, kind: 'dog', hits: 1, born: this.time, lastCar: null, lastHitT: this.time, spotT: 0 });
      const mid = _w.copy(car.position).addScaledVector(_d, 7).addScaledVector(_L, -0.3).clone();
      import('../modes/cams.js').then(({ makeChaseCam }) => {
        this.mode.ctx.cameraRig?.setOverride(makeChaseCam(() => mid, null, { dist: 4.5, height: 1.8, side: 0.5, lerp: 8, fov: 50 }));
      }).catch(() => {});
    }
    if (!this._poseB && t > 3.3 && this.rags.length >= 2) {
      this._poseB = true;
      for (const r of this.rags) { r.hits = 3; r.born = this.time; this._dismember(r, null, 25, 2); }
    }
  }

  /** --bloodTest: keep sending a little crowd across the road ~45 m ahead of the local car (screenshots / tuning). */
  _bloodTest(dt) {
    this._testT -= dt;
    const car = this.mode.localCar, c = this.crowd;
    if (this._testT > 0 || !car || !c || !this.mode.started) return;
    this._testT = 3.2 / this._test;
    const cl = this.track.path.getClosest(car.position);
    const n = c.n, i0 = Math.round(cl.t * n) + Math.round(45 / c.ds);
    const i = ((i0 % n) + n) % n;
    for (let g = 0; g < 4; g++) {
      const w = c._alloc(); if (!w) break;
      const dog = g === 3;
      w.kind = dog ? 'dog' : 'person'; w.type = dog ? Math.floor(Math.random() * 5) : Math.floor(Math.random() * c.types.length);
      w.mode = 1; w.jay = true; w.speed = dog ? 2.6 : 1.4;
      const dir = Math.random() < 0.5 ? 1 : -1;
      w.dx = -c.tz[i] * dir; w.dz = c.tx[i] * dir;
      const lat0 = (g - 1.5) * 2.2 - dir * 1.5, along = (Math.random() - 0.5) * 3;
      w.x = c.sx[i] + c.tx[i] * along + w.dx * lat0 * dir * dir; w.z = c.sz[i] + c.tz[i] * along + w.dz * lat0 * dir * dir;
      w.x = c.sx[i] - c.tz[i] * lat0 + c.tx[i] * along; w.z = c.sz[i] + c.tx[i] * lat0 + c.tz[i] * along;
      w.ref = i; w.latTarget = dir * (c.hw + 1.6); w.sdir = 1; w.alert = Math.random() * 0.4; w.phase = Math.random() * 6; w.seed = (Math.random() * 1e6) | 0;
      w.yaw = Math.atan2(w.dx, w.dz); w.vx = w.dx * w.speed; w.vz = w.dz * w.speed;
      c._ground(w);
    }
  }

  dispose() {
    if (this._log && this.crowd) { try { this._logLap('end'); } catch {} }
    this.subs.dispose();
    for (const off of this._offs) { try { off(); } catch {} }
    this._offs.length = 0;
    try { this.decals?.dispose(); } catch (e) { console.error('[blood] decals dispose', e); }
    this.decals = null;
    for (const r of this.rags) { try { r.rd.dispose(); } catch {} }
    this.rags.length = 0;
    for (const r of this._bakeQ) { try { r.rd.dispose(); } catch {} }
    this._bakeQ.length = 0;
    while (this.corpses.length) this._removeCorpse(this.corpses.length - 1);
    for (const s of this.spurts) { s.active = false; s.rag = null; s.body = null; }
    try { this.crowd?.dispose(); } catch (e) { console.error('[blood] dispose', e); }
    this.crowd = null;
    this.carList.length = 0;
    this._lastVictim.clear();
  }
}
