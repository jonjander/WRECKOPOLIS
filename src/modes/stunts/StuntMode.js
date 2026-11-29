// Stunt events (kind 'stunt', def.stuntId) — PLAYED IN PARALLEL. Owned by MODES agent.
// Every peer runs its own local instance with only the local player's car. Other players' attempts arrive as replicator
// events 'stunt:attempt' {playerId, name, color, attempt, score, landing:[x,z]} and show as colored flags + live leaderboard.
// Other HUMANS' runs are also shown live as GHOSTS (./ghosts.js: translucent car + ragdoll + name tag, streamed poses on
// the 'gst' channel; visual only, never physics/score/camera). While the local player waits (all attempts done, or
// spectating) the camera glances at the most interesting live ghost (_updateGlance).
// CPU opponents get deterministic seeded scores (same on every peer); the peer owning them reports their results.
//
// Attempt flow: runup (drive; NO NITRO in stunts — only the throttle moves the car, so each car's own speed counts) -> HOLD the eject key (the NITRO key: Ctrl / N / pad A, or
// E / pad RB) in the eject zone = slow-mo + the angle meter ping-pongs min<->max -> RELEASE = launch at the angle shown
// -> flight (steer = body english; TAP the eject key = a small upward HOP, NUDGE_MAX per flight) -> scored (message,
// crowd, confetti, flag) -> next shot / done.
// FIX-STUNTFLOW: there is NO automatic launch any more. A solid crash barrier ("stopräcke", ./runway.js CrashBarrier)
// sits on the kicker lip: a car that still has its driver when its nose reaches it stops dead and the driver is thrown
// out by the crash (CRASH_ANGLE, CRASH_SPEED_K of a normal launch: always clearly worse than a good release). A run-up
// that never reaches the barrier ends with "TIME!" after ATTEMPT_TIME (0 points). The run-up itself can be straight, an
// S-curve or an obstacle slalom (seeded per event, ./runway.js). Scoring formats + sudden-death tie-breaks: ./format.js
// (best of 3 / sum of rounds / bowling frames); tied leaders play extra rounds while the others watch their ghosts.
import * as THREE from 'three';
import { Mode } from '../Mode.js';
import { bus } from '../../core/events.js';
import { args, ipcSendSync } from '../../core/env.js';
import { Car } from '../../vehicle/Car.js';
import { getSpec } from '../../vehicle/specs.js';
import { Ragdoll } from '../../ragdoll/Ragdoll.js';
import { makeRng } from '../../core/rng.js';
import { G, groups, DEFAULT_GROUPS } from '../../physics/physics.js';
import { getStadiumBuilder } from './stadiumBridge.js';
import { getStunt } from './events.js';
import { makeChaseCam, makeOrbitCam } from '../cams.js';
import { makeLabelSprite, Disposer } from './art.js';
import { StuntGhosts } from './ghosts.js';
import { getFormat, nextShot, total as fmtTotal, maxShots, scoreLabel, isComplete, tieState, compareRows, bowlScores, frameMarks, shotCall } from './format.js';
import { pickRunway, runwayCpuK, RunwayLine, ObstacleCourse, CrashBarrier, BARRIER_FACE_S } from './runway.js';
import { stuntCpuSkill, StuntCpuAdapter } from '../../ai/difficulty.js';

const ATTEMPT_TIME = 25;        // s of run-up; never reached the barrier by then -> "TIME!" (0 points)
const AIM_SWEEP = 1.45;         // s (real time) for the angle meter to sweep min -> max (then back: ping-pong)
const AIM_HOLD_MAX = 9;         // s (real time) safety: held that long (car stuck?) -> launch at the current angle
const NUDGE_MAX = 2;            // mid-air hops per flight (tap the eject key while the driver flies)
const NUDGE_DV = 3.5;           // m/s added straight up to the flyer's centre of mass per hop
const NUDGE_GAP = 0.3;          // s minimum between two hops
const CRASH_ANGLE = 24;         // deg: the barrier throws the driver out at this angle (+-3)...
const CRASH_SPEED_K = 0.8;      // ...with this fraction of the launch speed a release would have had (no PERFECT bonus)
const TB_ANNOUNCE = 2.6;        // s between "TIE-BREAK!" and the tie-break run-up
const EJECT_ZONE = 90;          // m before the lip where holding the eject key starts the slow-mo aim
const PERFECT_BONUS = 2.5;      // m/s extra launch speed for a PERFECT TIMING release
const AIM_SLOWMO = 0.25;
const FLIGHT_TIMEOUT = 14;
const SCORED_HOLD = 2.9;
const PERFECT_EJECT = 14;      // m before the lip: ejecting inside this window = PERFECT TIMING speed bonus
const CARRY_STEER = 6;         // m/s^2 body-english acceleration
const CRASH_CALLS = ['CRASH LAUNCH!', 'BUFFER STOP BUFFET!', 'SEATBELT? NEVER HEARD OF IT', 'HUMAN SLINGSHOT!', 'WALL SAYS NO!'];
const HOP_CALLS = ['HOP!', 'BOING!', 'AIR JUMP!', 'DOUBLE JUMP!', 'NUDGE!'];
const PAIN = ['OUCH!', "THAT'S GONNA LEAVE A MARK", 'CHIROPRACTOR ON LINE 2', 'FACE, MEET GRASS', 'WALK IT OFF!', 'INSURANCE DENIED', 'HE FELT THAT ONE', 'TOTAL YARD SALE', 'SPINE? OPTIONAL', 'SOMEBODY CALL HIS MOM'];
const HEAD = ['HEADBUTT!', 'BRAIN FREEZE', 'HELMET? WHAT HELMET?', 'CONCUSSION COMBO'];
const EVENT_TIME_LIMIT = 190;   // s after GO for a 3-shot event; longer series get more (load(): max 232 < session 240)
const CAR_FLIGHT_GROUPS = groups(G.CAR, G.STATIC | G.PROP);
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();
const _rayO = { x: 0, y: 0, z: 0 }, _DOWN = { x: 0, y: -1, z: 0 }, GROUND_RAY = groups(G.WHEELRAY, G.STATIC);
const CAM_RAY = groups(G.WHEELRAY, G.STATIC | G.PROP);
const RAG_GHOST_GROUPS = groups(G.RAGDOLL, G.PROP | G.RAGDOLL); // ragdoll that passes through statics (the kicker)
const NO_TAGS = [];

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
    this.markers = [];
    this.lastResult = null;
    this.D = new Disposer();
    this._holdPrev = false;     // eject key held last frame (edge detection: down = start aim, up = launch)
    this._needRelease = false;  // key still held from an auto-launch: ignore it until it is released once
    this._aimHeld = false; this._aimRealT = 0; this._meterT = 0;
    this._autoKey = false;      // autoplay's virtual eject key
    this._lp = { dx: 0, dz: 0, speed: 0, carSpeed: 0 };
    this._slowUntil = 0;
    this._lbPool = [];
    this._autoAngle = null;
    this._carGroups = null;
    this._carry = null;
    this._steerDir = new THREE.Vector3();
    this._painT = -9; this._maxImpact = 0; this._headHits = 0;
    this._popups = [];
    this._camTarget = new THREE.Vector3();
    this._perfect = false;
    // FIX-STUNTFLOW
    this.fmt = getFormat(this.stunt);
    this.shot = null;           // current shot info (format.nextShot or a tie-break descriptor)
    this.tbRound = 0;           // > 0 while the local player plays / has played tie-break round N
    this.timeLimit = EVENT_TIME_LIMIT;
    this.cpu = new Map();       // CPU playerId -> {skill, shots:[{at, score, landing, attempt}], tb:{round: {score, at, landing}}}
    this._nudges = NUDGE_MAX; this._nudgeT = -9; this._nudgeCount = 0;
    this._crash = null;         // {at} after a crash launch (HUD/log)
    this._tbAnnounced = 0; this._tbStartAt = null; this._tbDone = null;
    this._puff = null;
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
    // run-up variant (seeded per event: same on every peer and for every attempt)
    this.rw = pickRunway(this.def, this.stunt);
    this.stadium = await build(this.ctx, { seed: this.def.seed || 1, timeOfDay: this.def.timeOfDay || 'day', variant: this.stunt.variant, runway: this.rw.kind === 'scurve' ? { kind: 'scurve', amp: this.rw.amp, dir: this.rw.dir } : null });
    const st = this.stadium;
    const dir = st.landing.direction.clone().setY(0).normalize();
    this.L = { origin: st.landing.origin.clone(), dir, right: new THREE.Vector3(-dir.z, 0, dir.x) };
    this.lipS = 0; // landing origin == lip (ground projection)
    this.runDir = dir.clone();
    this.startPos = st.start.position.clone();
    this.startQuat = st.start.quaternion.clone();
    this._buildRunway();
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
    this._makePuff();
    // leaderboard rows for every player
    for (const p of Object.values(players)) {
      if (!p || p.spectator) continue;
      this.leader.set(p.id, this._newRow(p.id, p.name, p.color, !!p.isAI));
    }
    // longer series (bowling frames) get more time; the session's own hard limit for stunts is 240 s
    this.timeLimit = Math.max(EVENT_TIME_LIMIT, Math.min(232, 60 + maxShots(this.fmt) * 24));
    this._planAI(players);
    try { this.ghosts = new StuntGhosts(this); } catch (e) { console.error('[stunt] ghosts init failed', e); this.ghosts = null; }
    this._offAttempt = this.ctx.replicator?.onEvent?.('stunt:attempt', (d) => this._safe(() => this._onRemoteAttempt(d))) || null;
    this.autoplay = !!args().autodrive;
    this.subs.on('ragdoll:impact', (e) => this._safe(() => this._onRagImpact(e)));
    this.flash(this.stunt.name, this.stunt.desc, 'big', 3200);
    try { this.stadium.show?.setScreen?.([this.stunt.name, 'STUNT SHOW', String(this.stunt.hint || '').toUpperCase()]); } catch {}
    this.attempt = 1;
    this._beginAttempt(true);
    console.log(`[mode] stunt: ${this.stunt.id} (${this.stunt.name}) loaded, players=${this.leader.size}, autoplay=${this.autoplay}, runway=${this.runway.kind}, format=${this.fmt.type}${this.fmt.type === 'bowling' ? ' frames=' + this.fmt.frames : ' rounds=' + this.fmt.rounds}, timeLimit=${this.timeLimit}s, barrier=${!!this.barrier}`);
  }

  /** Run-up variant (S-curve built by the stadium / obstacle course / straight), the autopilot line and the crash barrier. */
  _buildRunway() {
    const st = this.stadium, sr = st.runway || null;
    const hw = sr && sr.halfWidth > 0 ? sr.halfWidth : 8;
    let kind = this.rw.kind;
    if (kind === 'scurve' && !(sr && sr.kind === 'scurve')) kind = 'straight'; // stadium without S-curve support
    this.runway = { kind, halfWidth: hw, line: new RunwayLine(), hint: '' };
    try {
      if (kind === 'scurve') {
        this.runway.line.setCurve((s) => sr.center(s), sr.amp, hw);
        this.runway.hint = 'S-CURVE RUN-UP! HOLD A CLEAN LINE';
      } else if (kind === 'obstacles') {
        this.obstacles = new ObstacleCourse(this, this.rw, hw, (s, lat, w) => this._heightAt(w));
        this.runway.line.setPoints(this.obstacles.line);
        this.runway.hint = 'OBSTACLES! WEAVE THROUGH THE GAPS';
      }
    } catch (e) { console.error('[stunt] runway variant failed, straight run-up', e && e.stack || e); this.runway.kind = 'straight'; this.obstacles = null; }
    if (this.stunt.barrier !== false) {
      try {
        const w = this.toWorld(BARRIER_FACE_S - 0.15, 0, 0, new THREE.Vector3());
        const y = this._heightAt(w, st.rampTop?.position?.y ?? 6);
        // width: the stadium's runway description, else probe the deck edges (venues with a narrower inrun, e.g. ski jump)
        let bhw = sr && sr.halfWidth > 0 ? sr.halfWidth : 0;
        if (!bhw && typeof st.groundHeightAt === 'function') {
          for (let lat = 1; lat <= 12; lat += 0.5) { const p = this.toWorld(BARRIER_FACE_S - 0.15, lat, 0, _v2); if (this._heightAt(p, y) < y - 1.2 || this._heightAt(p, y) > y + 1.2) { bhw = lat - 0.25; break; } }
        }
        this.barrier = new CrashBarrier(this, y, bhw > 2 ? bhw : hw);
      } catch (e) { console.error('[stunt] crash barrier failed', e && e.stack || e); this.barrier = null; }
    }
  }

  /** Surface height under a world point at load time. Scene queries (raycasts) only see colliders after the first
   *  physics step, so the stadium's own height function is preferred; then a raycast; then `fallback`. */
  _heightAt(w, fallback = 0) {
    const st = this.stadium;
    if (typeof st.groundHeightAt === 'function') { try { const h = st.groundHeightAt(w.x, w.z); if (Number.isFinite(h)) return h; } catch {} }
    _rayO.x = w.x; _rayO.y = 80; _rayO.z = w.z;
    const hit = this.ctx.physics.raycast(_rayO, _DOWN, 160, GROUND_RAY);
    return hit ? hit.point.y : fallback;
  }

  _newRow(id, name, color, isAI, house = false) {
    const shots = [];
    // (scores = the same array: src/ai/difficulty.js StuntCpuAdapter reads the humans' rows as `scores`)
    return { id, name: name || 'Player', color: color || '#ffffff', isAI, isLocal: id === this.localId, house, shots, scores: shots, tb: [], total: null, best: null };
  }

  /** Recompute a row's series total + best single shot (format.js). */
  _rowUpdate(row) {
    row.total = fmtTotal(this.fmt, row.shots);
    let b = null; for (const s of row.shots) b = b === null ? s : Math.max(b, s);
    row.best = b;
    this._rankFrame = -1;
  }

  /** Store one scored shot (regular attempt number `attempt`, or tie-break round `tb`). */
  _recordShot(row, score, attempt, tb = 0) {
    if (!row) return;
    const sc = Math.max(0, Number(score) || 0);
    if (tb > 0) { if (tb <= 12) row.tb[tb - 1] = sc; this._rankFrame = -1; return; }
    const i = Math.max(0, Math.min(40, (attempt | 0) - 1));
    while (row.shots.length < i) row.shots.push(0);
    row.shots[i] = sc;
    this._rowUpdate(row);
  }

  /** CPU stuntmen: every regular shot is decided now from the seed (same on every peer) and revealed over time. */
  _planAI(players) {
    let ais = Object.values(players).filter((p) => p && p.isAI && !p.spectator).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (!ais.length && !this.ctx.session?.isOnline) {
      // solo stunt with no CPU players in the session: invite the house stunt crew (leaderboard only, not session results)
      const crew = [['Daredevil Dale', '#ff9500'], ['Kamikaze Kate', '#ff2d92'], ['Barrel Roll Bob', '#34c759'], ['Hang-Time Hannah', '#00c7be'], ['Ramp Champ Rick', '#af52de']];
      ais = crew.map(([name, color], i) => ({ id: 'house' + i, name, color, isAI: true, house: true }));
      for (const p of ais) this.leader.set(p.id, this._newRow(p.id, p.name, p.color, true, true));
    }
    const forced = args().cpuScore !== undefined ? Number(args().cpuScore) : null; // test hook: every CPU shot scores this
    for (const p of ais) {
      const rng = makeRng(`${this.def.seed || 1}:stunt:${this.stunt.id}:${p.id}`);
      const skill = stuntCpuSkill(0.35 + rng.next() * 0.6, this.cpuSkill); // CPU level (FIX-AIGHOST, src/ai/difficulty.js)
      const c = { skill, shots: [], tb: {}, scores: [] };
      for (let k = 0; k < 40; k++) {
        const info = nextShot(this.fmt, c.scores);
        if (!info) break;
        const a = this._cpuShot(rng, skill, k, info);
        if (forced !== null && Number.isFinite(forced)) a.score = forced;
        c.scores.push(a.score);
        const at = 12 + k * 20 + rng.next() * 8;
        const w = this.toWorld(a.s, a.lat, 0, new THREE.Vector3());
        c.shots.push({ at, attempt: k + 1, score: a.score, base: a.score, landing: [w.x, w.z], done: false, s: a.s, lat: a.lat });
      }
      c.total = fmtTotal(this.fmt, c.scores);
      this.cpu.set(p.id, c);
    }
    // ADAPTIVE CPU level (FIX-AIGHOST): CPU shot k is pulled toward the humans' best of their shots < k (deterministic,
    // see StuntCpuAdapter). Not for bowling: its frames (fresh rack / pins left) were generated from the seeded shots.
    this.cpuAdapt = this.fmt.type === 'bowling' ? null : new StuntCpuAdapter(this.cpuSkill, `${this.def.seed || 1}:${this.stunt.id}`);
  }

  /** A CPU shot's score now (seeded base, or adapted to the humans' earlier shots); null = the adapter still waits. */
  _cpuScore(id, sh, all) {
    if (!this.cpuAdapt) return sh.base ?? sh.score;
    return this.cpuAdapt.score({ playerId: id, attempt: sh.attempt, score: sh.base ?? sh.score, at: sh.at, s: sh.s, lat: sh.lat }, this.leader.values(), all, this.elapsed);
  }

  /** Every human's regular series is complete: settle the (adaptive) CPU scores with the full data, the same on every
   *  peer, so the tie-break decision uses identical totals everywhere. */
  _settleCpu() {
    if (!this.cpuAdapt || this._cpuSettled) return;
    this._cpuSettled = true;
    for (const [id, c] of this.cpu) {
      const row = this.leader.get(id);
      c.shots.forEach((sh, k) => {
        const sc = this._cpuScore(id, sh, true);
        if (sc === null || sc === undefined) return;
        if (sc !== sh.score && Math.abs((sh.s ?? 0) - sh.score) < 1) { const w = this.toWorld(sc, sh.lat ?? 0, 0, new THREE.Vector3()); sh.landing = [w.x, w.z]; }
        sh.score = sc; c.scores[k] = sc;
        if (sh.done && row) this._recordShot(row, sc, sh.attempt, 0);
      });
      c.total = fmtTotal(this.fmt, c.scores);
    }
  }

  /** One seeded CPU shot via the event's aiAttempt (info: format shot info + the run-up variant). */
  _cpuShot(rng, skill, idx, info) {
    const inf = { ...info, runway: this.runway.kind, runwayK: runwayCpuK(this.runway.kind), nudge: true };
    let a = null;
    try { a = this.event.aiAttempt(rng, skill, idx, inf); } catch (e) { console.error('[stunt] aiAttempt', e); }
    if (!a) a = { score: 0, s: 60, lat: 0 };
    a.score = Math.max(0, Number(a.score) || 0);
    if (info && info.standing !== undefined && this.fmt.type === 'bowling') a.score = Math.min(info.standing, Math.round(a.score));
    return a;
  }

  // ------------------------------------------------------------------ attempts
  _beginAttempt(first = false) {
    this.phase = 'runup'; this.phaseT = 0; this.attemptT = 0;
    this.aimAngle = this.stunt.aim.def;
    this._zoneShown = false; this._nowShown = false; this._earlyShown = false;
    this._aimHeld = false; this._aimRealT = 0; this._meterT = 0; this._aimReason = null;
    this._needRelease = this._holdPrev; // still holding from the last attempt: let go first
    this._autoAngle = this.stunt.autoAngle[0] + Math.random() * (this.stunt.autoAngle[1] - this.stunt.autoAngle[0]);
    // autoplay: where it presses, how sloppy its release is, and now and then it holds straight into the barrier
    // (crash launch) or never presses at all (crash at full speed) — every path gets exercised through the real flow
    this._autoKey = false;
    this._autoHoldAt = 25 + Math.random() * 55;
    this._autoErr = (Math.random() - 0.5) * (Math.random() < 0.3 ? 5 : 2.5);
    // --autoCrash: every attempt holds into the barrier; --autoCrash=never: never presses (crash at full speed)
    const ac = args().autoCrash, ar = ac === 'never' ? 0.12 : ac !== undefined ? 0 : Math.random();
    this._autoToLip = ar < 0.1;                 // holds through: crash in slow-mo
    this._autoNever = ar >= 0.1 && ar < 0.17;   // never presses: crash at full speed
    this._autoRelD = 14 + Math.random() * 24; // only lets go (on a meter crossing) once this close to the barrier
    this._autoTgt = null;
    this._autoNudgeAt = null;
    this._disposeRagdoll();
    this._clearPopups();
    this._carry = null; this._flightCam = null; this._ghost = false;
    this._nudges = NUDGE_MAX; this._nudgeT = -9; this._crash = null;
    // what this shot is: the next regular shot of the format (bowling: frame/ball, leftover pins) or a tie-break round
    const me = this.leader.get(this.localId);
    this.shot = this.tbRound > 0
      ? { tb: this.tbRound, round: 0, ball: 1, fresh: true, standing: 10, label: `TIE-BREAK ${this.tbRound} · SUDDEN DEATH` }
      : (nextShot(this.fmt, me ? me.shots : []) || { round: this.attempt, ball: 1, fresh: true, standing: 10, label: `ATTEMPT ${this.attempt}` });
    try { this.event.reset(this.attempt - 1, this.shot); } catch (e) { console.error('[stunt] reset', e); }
    try { this.obstacles?.reset(); } catch (e) { console.error('[stunt] obstacles reset', e); }
    const car = this.localCar;
    if (car) {
      this.spectating = false; // (a tie-break attempt after the 'done' wait)
      this._restoreCarGroups();
      try { car.restoreDriver?.(); } catch {}
      car.model?.setDriverVisible?.(true);
      car.reset(this.startPos, this.startQuat, { repair: true });
      car.position.copy(this.startPos); car.quaternion.copy(this.startQuat); car.velocity.set(0, 0, 0); // visual state lags one frame otherwise
      car.controls.throttle = 0; car.controls.brake = 0; car.controls.nitro = false;
      car.nitro = 0; // stunts: no nitro (owner 2026-11-28: no push without throttle, no extra speed; the nitro key = eject)
      this.ctx.cameraRig.setOverride(null);
      this.ctx.cameraRig.setTarget(car);
      if (!first) {
        const sub = this.shot.tb ? 'HIGHEST SCORE WINS · ONE SHOT' : this.shot.fresh === false ? `${this.shot.standing} PIN${this.shot.standing === 1 ? '' : 'S'} LEFT · GO FOR THE SPARE!` : this.stunt.hint;
        this.flash(this.shot.tb ? 'TIE-BREAK!' : this.shot.label, sub, 'big', 1700);
        bus.emit('car:respawn', { car });
      }
    }
    console.log(`[mode] stunt: attempt ${this.attempt} runup (${this.shot.label}) t=${this.elapsed.toFixed(1)}`);
  }

  /** Name of the eject key for prompts (the NITRO key: there is no nitro in stunts). */
  _keyName() { return this.ctx.input?.usingPad ? 'A' : 'CTRL'; }

  /** reason: 'hold' (player holds the eject key; the only way in since FIX-STUNTFLOW — no automatic aim/launch). */
  _enterAim(reason) {
    if (this.phase !== 'runup') return;
    this.phase = 'aim'; this.phaseT = 0;
    this._aimReason = reason;
    this._aimHeld = reason === 'hold';
    this._aimRealT = 0;
    this._meterT = 0; // meter starts at the minimum angle, sweeping up
    this.aimAngle = this.stunt.aim.min;
    this._ejectLipD = this.localCar ? -this.frameOf(this.localCar.position).s : 99;
    this._setSlowmo(AIM_SLOWMO);
    if (this.autoplay && !this._autoTgt) { try { this._autoTgt = this.event.aimTarget?.() || null; } catch { this._autoTgt = null; } }
    this._aimCam = this._makeAimCam();
    this.ctx.cameraRig.setOverride(this._aimCam);
    console.log(`[mode] stunt: aim (${reason}) at ${this._ejectLipD.toFixed(1)} m before the lip`);
  }

  /** Aim camera: further back + higher than the run-up chase cam and looking ahead/up the runway, so the car, the ramp
   *  and the first part of the yellow launch arc are all in frame (the old 9 m chase cam put the arc above the screen).
   *  Fixed look height: the view doesn't bob with the ping-ponging meter. Runs on real dt (smooth in slow-mo). */
  _makeAimCam() {
    const car = this.localCar, d = this.runDir, r = this.L.right, side = this.attempt % 2 ? 1 : -1;
    const st = { pos: this.ctx.camera.position.clone(), look: new THREE.Vector3(), want: new THREE.Vector3(), lookWant: new THREE.Vector3(), init: false };
    return (cam, dt) => {
      try {
        dt = Math.min(0.1, dt || 0.016);
        const p = car.position;
        st.want.set(p.x - d.x * 11 + r.x * side * 3, p.y + 4.8, p.z - d.z * 11 + r.z * side * 3);
        st.lookWant.set(p.x + d.x * 12, p.y + 2.6, p.z + d.z * 12);
        if (!st.init) { st.init = true; st.look.copy(p); }
        st.pos.lerp(st.want, 1 - Math.exp(-dt * 7));
        st.look.lerp(st.lookWant, 1 - Math.exp(-dt * 4));
        cam.position.copy(st.pos); cam.lookAt(st.look);
        if (Math.abs(cam.fov - 66) > 0.05) { cam.fov += (66 - cam.fov) * Math.min(1, dt * 4); cam.updateProjectionMatrix(); }
        return true;
      } catch (e) { console.error('[stunt] aim cam', e); return false; }
    };
  }

  /** True while releasing the key right now would earn PERFECT TIMING (player-held aim, last 14 m before the lip). */
  _perfectNow() {
    if (this.phase !== 'aim' || this._aimReason !== 'hold' || !this.localCar) return false;
    const d = -this.frameOf(this.localCar.position).s;
    return d < PERFECT_EJECT && d > -3;
  }

  /** Launch heading (horizontal unit dx/dz) + speed if the driver left the car right now. Shared by the launch, the aim
   *  preview arc and the autoplay solver, so all three always agree. */
  _launchParams(car, perfect) {
    const o = this._lp;
    _v.copy(car.velocity); _v.y = 0;
    const hs = _v.length();
    if (hs < 3) _v.copy(this.runDir); else _v.multiplyScalar(1 / hs);
    o.dx = _v.x; o.dz = _v.z;
    o.carSpeed = Math.max(hs, car.velocity.length());
    o.speed = THREE.MathUtils.clamp(22 + o.carSpeed * 0.4, 22, 42) + (perfect ? PERFECT_BONUS : 0);
    return o;
  }

  /** how: 'release' (player let go) | 'crash' (the car hit the barrier with the driver still in it: opt.angle/speed)
   *  | 'timeout' (held for AIM_HOLD_MAX real seconds) | 'fell' (dropped off the runway while aiming). */
  _launch(how = 'release', opt = null) {
    if (this.phase !== 'aim' && !(how === 'crash' && this.phase === 'runup')) return;
    const car = this.localCar;
    this._perfect = how === 'release' && this._perfectNow();
    const P = this._launchParams(car, this._perfect);
    let speed = P.speed;
    const carSpeed = P.carSpeed;
    if (opt && opt.speed !== undefined) speed = opt.speed;
    if (opt && opt.angle !== undefined) this.aimAngle = opt.angle;
    _v.set(P.dx, 0, P.dz);
    if (opt && opt.dir) _v.set(opt.dir.x, 0, opt.dir.z).normalize();
    this._autoKey = false;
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
    this._spinRagdoll(rag);
    // through the windshield! glass, crunch, shake
    try {
      _v2.copy(car.position).addScaledVector(car.forward, 1.2); _v2.y += 1.2;
      this.ctx.fx?.glass?.(_v2.clone(), vel.clone().multiplyScalar(0.5));
      this.ctx.audio.play('glass', { position: _v2, volume: 1 });
      bus.emit('camera:shake', { intensity: 0.45, duration: 0.35 });
    } catch {}
    // the car slams on the brakes as the driver leaves (a crashed car already stands at the barrier); it no longer
    // collides with the ragdoll / targets' flyer
    this._setCarGroups(car);
    if (how !== 'crash') {
      try {
        const lv = car.body.linvel();
        car.body.setLinvel({ x: lv.x * 0.45, y: Math.min(lv.y, 2), z: lv.z * 0.45 }, true);
      } catch {}
    }
    car.controls.throttle = 0; car.controls.brake = 1; car.controls.handbrake = true; car.controls.nitro = false;
    this._setSlowmo(1);
    const R = this.R;
    this._readRag(R.pos, R.vel);
    { const oy = R.pos.y - car.position.y, os = this.frameOf(R.pos).s - this.frameOf(car.position).s; if (Math.abs(oy) < 4 && Math.abs(os) < 4) { this._lOffY = oy; this._lOffS = os; } }
    { const lf = this.frameOf(R.pos); console.log(`[mode] stunt: launch at s=${lf.s.toFixed(1)} y=${R.pos.y.toFixed(1)} vel=${R.vel.x.toFixed(1)},${R.vel.y.toFixed(1)},${R.vel.z.toFixed(1)}`); }
    R.prev.copy(R.pos); R.t = 0; R.touchdown = null; R.touchdownT = 0; R.restT = 0;
    // released before the lip: the driver passes through the kicker until past the lip, so a flat launch (skipping,
    // bowling) flies the arc the preview showed instead of face-planting into the ramp
    this._ghost = this.frameOf(R.pos).s < 2;
    try { this.event.onLaunch(); } catch (e) { console.error(e); }
    this.phase = 'flight'; this.phaseT = 0;
    this._maxImpact = 0; this._headHits = 0;
    this._nudges = NUDGE_MAX; this._nudgeT = -9; this._nudgeCount = 0;
    // flight carrier: keeps the ragdoll's centre of mass on the exact ballistic arc the preview showed (flailing limbs and
    // joint solving otherwise bleed ~20% of the distance) until the first real impact / ground approach.
    this._carry = null;
    if (typeof rag.comInto === 'function' && typeof rag.carry === 'function') {
      const C = rag.comInto(new THREE.Vector3());
      this._carry = { on: true, C, V: vel.clone(), A: new THREE.Vector3(), Av: new THREE.Vector3() };
    }
    // camera framing target (event's target, else the leader's mark / 100 m)
    let ft = null; try { ft = this.event.aimTarget?.() || null; } catch {}
    if (ft) this.toWorld(ft.s, 0, ft.y, this._camTarget);
    else {
      const g = -(this.ctx.physics.gravityY || -12.26), gy = this.stadium.water ? (this.stadium.water.level ?? 0) : (this.stadium.groundY ?? 0);
      const y0 = R.pos.y - gy, tl = (vel.y + Math.sqrt(Math.max(0, vel.y * vel.y + 2 * g * y0))) / g;
      this._camTarget.set(R.pos.x + vel.x * tl, gy + 1, R.pos.z + vel.z * tl);
    }
    this._flightCam = this._makeFlightCam();
    this.ctx.cameraRig.setOverride(this._flightCam);
    if (this._perfect) this.flash('PERFECT TIMING!', '+SPEED BONUS', 'good', 1100);
    try { this.ctx.audio.play('crowd_cheer', { volume: 0.5 }); this.ctx.audio.play('whoosh', { volume: 0.8 }); } catch {}
    console.log(`[mode] stunt: launch angle=${this.aimAngle.toFixed(1)} (hud showed ${(this._hudShownAngle ?? NaN).toFixed(1)}) how=${how} perfect=${this._perfect} speed=${speed.toFixed(1)} (car ${carSpeed.toFixed(1)} m/s) lipD=${(-this.frameOf(car.position).s).toFixed(1)} aimReal=${this._aimRealT.toFixed(2)}s fallbackRagdoll=${this.ragOwned} t=${this.elapsed.toFixed(1)}`);
  }

  /** Front of the local car in the landing frame (s of its nose). */
  _noseS(car) {
    const f = this.frameOf(car.position);
    const hl = car.halfExtents ? car.halfExtents.z : (car.spec?.dims?.length || 4.4) / 2;
    const fwd = car.forward ? car.forward.x * this.L.dir.x + car.forward.z * this.L.dir.z : 1;
    return f.s + hl * Math.max(0.3, fwd);
  }

  /** Crash barrier check (fixed step, BEFORE the physics step): the nose would reach the barrier face this step -> crash. */
  _checkBarrier(car, dt) {
    if (!this.barrier || !car || car.driverEjected) return false;
    const vAlong = car.velocity.x * this.L.dir.x + car.velocity.z * this.L.dir.z;
    const nose = this._noseS(car);
    const face = this.barrier.faceS;
    // the solid collider stops the car anyway; this catches it one step early so the stop + throw are scripted
    if (nose + Math.max(0, vAlong) * dt * 1.05 >= face - 0.06 || this.frameOf(car.position).s > face) { this._crashLaunch(car, vAlong); return true; }
    return false;
  }

  /** The car hit the stopräcke with the driver still inside: dead stop, big crash, the driver is thrown out over it. */
  _crashLaunch(car, vAlong) {
    const v0 = Math.max(0, vAlong);
    const wasAim = this.phase === 'aim';
    this._needRelease = this._holdPrev; // a key still held must be released before it can hop
    this._setSlowmo(1);
    // driver: CRASH_ANGLE (+-3), CRASH_SPEED_K of what a release would have given, scaled down for slow bumps
    const P = this._launchParams(car, false);
    const k = THREE.MathUtils.clamp(v0 / 20, 0.25, 1);
    const ang = (this.stunt.crashAngle ?? CRASH_ANGLE) + (Math.random() - 0.5) * 6;
    const speed = P.speed * (this.stunt.crashSpeedK ?? CRASH_SPEED_K) * k;
    this._crash = { at: this.time, v0, wasAim };
    this._launch('crash', { angle: ang, speed, dir: this.runDir });
    // the car stops dead against the barrier: tiny bounce back, rear kicks up a little
    try {
      const d = this.runDir, r = this.L.right, back = Math.min(3, v0 * 0.06);
      car.body.setLinvel({ x: -d.x * back, y: Math.min(2, 0.5 + v0 * 0.03), z: -d.z * back }, true);
      const w = Math.min(2.2, v0 * 0.05);
      car.body.setAngvel({ x: r.x * w, y: 0, z: r.z * w }, true);
      car.velocity?.set?.(-d.x * back, 0, -d.z * back);
    } catch {}
    // crumple the nose (no wreck: the car is repaired every attempt anyway)
    try {
      const fp = new THREE.Vector3().copy(car.position).addScaledVector(this.runDir, 2); fp.y += 0.6;
      if (v0 > 6) car.applyDamage?.(Math.min(0.32, 0.05 + v0 * 0.0065), { point: fp, dir: this.runDir.clone().negate() });
    } catch (e) { console.error('[stunt] crash damage', e); }
    // big crash: sparks along the barrier, dust, foam chunks, sound, camera shake, cushions squash
    try {
      const fx = this.ctx.fx, gy = this.barrier ? this.barrier.rampH : car.position.y, lat = this.frameOf(car.position).lat;
      const k2 = THREE.MathUtils.clamp(v0 / 35, 0.3, 1.3);
      for (let i = -1; i <= 1; i++) {
        const p = this.toWorld(this.barrier.faceS - 0.2, lat + i * 1.1, gy + 0.9, new THREE.Vector3());
        fx?.sparks?.(p, new THREE.Vector3(-this.runDir.x, 0.4, -this.runDir.z), 0.8 + k2);
      }
      const pc = this.toWorld(this.barrier.faceS - 0.6, lat, gy + 0.6, new THREE.Vector3());
      fx?.dust?.(pc, 1.4 * k2, '#e8dcc0');
      fx?.debrisBurst?.(pc.clone().setY(gy + 1.2), 0xffd21a, Math.round(10 + 14 * k2));
      fx?.debrisBurst?.(pc.clone().setY(gy + 0.8), 0x9aa0a8, Math.round(6 + 8 * k2));
      const au = this.ctx.audio;
      au.play('crunch_heavy', { position: pc, volume: 1 });
      au.play('clang', { position: pc, volume: 0.9 });
      if (v0 > 18) au.play('wrecked', { position: pc, volume: 0.7 });
      au.play('crowd_ooh', { volume: 0.8 });
      bus.emit('camera:shake', { intensity: Math.min(0.9, 0.35 + v0 * 0.014), duration: 0.6 });
      this.barrier.hit(k2);
      this.stadium.show?.cheer?.(0.6);
    } catch (e) { console.error('[stunt] crash fx', e); }
    this.flash(CRASH_CALLS[Math.floor(Math.random() * CRASH_CALLS.length)], `RELEASE ${this._keyName()} BEFORE THE WALL = WAY FARTHER`, 'warn', 1700);
    // a beat of slow motion on the impact (the flight cam already frames the flyer)
    this._setSlowmo(0.35, 0.45);
    this._debugShot('crash', [0.05, 0.3, 0.7, 1.4]);
    console.log(`[mode] stunt: CRASH into the barrier at ${v0.toFixed(1)} m/s (${wasAim ? 'held through' : 'never pressed'}) -> thrown at ${ang.toFixed(1)} deg ${speed.toFixed(1)} m/s t=${this.elapsed.toFixed(1)}`);
  }

  /** --stuntShots=<prefix>: screenshots of the FIX-STUNTFLOW moments (crash, hop, tie-break, scorecard) at real-time
   *  delays after they happen: <prefix>_<tag>_<n>.png. Test tooling only. */
  _debugShot(tag, delays = [0]) {
    const pre = args().stuntShots;
    if (!pre || typeof pre !== 'string') return;
    this._shotTags = this._shotTags || {};
    const n = (this._shotTags[tag] = (this._shotTags[tag] || 0) + 1);
    if (n > 3) return;
    for (const d of delays) {
      setTimeout(() => {
        try { const p = `${pre}_${tag}${n}_${Math.round(d * 1000)}.png`; const r = ipcSendSync('capture', p); console.log(`[stuntshot] ${tag} #${n} +${d}s ${r === true ? 'saved' : 'FAILED ' + r}: ${p}`); } catch (e) { console.error(e); }
      }, d * 1000);
    }
  }

  /** Run-up never reached the barrier in ATTEMPT_TIME: the attempt scores 0 ("TIME!"). */
  _timeUp() {
    if (this.phase !== 'runup' && this.phase !== 'aim') return;
    this._setSlowmo(1);
    const car = this.localCar;
    const p = car ? car.position : this.toWorld(-50, 0, 0, new THREE.Vector3());
    this.phase = 'flight'; // _finishAttempt only scores from flight
    this.R.touchdown = null; this.R.pos.copy(p);
    this._forcedResult = { score: 0, text: 'TIME!', sub: 'Floor it to the ramp next time', landing: { x: p.x, z: p.z }, great: false };
    this._finishAttempt('time');
    if (car) { car.controls.throttle = 0; car.controls.brake = 1; }
    this.ctx.cameraRig.setOverride(null);
  }

  /** Mid-air hop: +NUDGE_DV straight up on the flyer's centre of mass (NUDGE_MAX per flight). */
  _nudge(auto = false) {
    const R = this.R, rag = this.ragdoll;
    if (this.phase !== 'flight' || !rag || R.touchdown || this._nudges <= 0 || R.t < 0.12 || this.time - this._nudgeT < NUDGE_GAP) return false;
    this._nudges--; this._nudgeT = this.time; this._nudgeCount++;
    const vyBefore = R.vel.y;
    const K = this._carry;
    if (K && K.on) K.V.y += NUDGE_DV;   // the carrier owns the arc: shift the arc (it moves the bodies next step)
    else for (const b of this.ragdollBodies()) { try { const v = b.linvel(); b.setLinvel({ x: v.x, y: v.y + NUDGE_DV, z: v.z }, true); } catch {} }
    // whoosh + white puff ring under the flyer
    try {
      const p = R.pos.clone(); p.y -= 0.7;
      this.ctx.fx?.dust?.(p, 0.7, '#ffffff');
      this._puffAt(p);
      this.ctx.audio.play('whoosh', { position: R.pos, volume: 0.9 });
      this.ctx.audio.play('nitro_burst', { position: R.pos, volume: 0.35 });
      bus.emit('camera:shake', { intensity: 0.12, duration: 0.15 });
    } catch {}
    this.flashSmall(`${HOP_CALLS[(this._nudgeCount - 1 + this.attempt) % HOP_CALLS.length]} ${'●'.repeat(this._nudges)}${'○'.repeat(NUDGE_MAX - this._nudges)}`);
    this._debugShot('hop', [0.05, 0.25]);
    console.log(`[mode] stunt: nudge #${this._nudgeCount}${auto ? ' (auto)' : ''} at t=${R.t.toFixed(2)} y=${R.pos.y.toFixed(1)} s=${this.frameOf(R.pos).s.toFixed(1)} vy ${vyBefore.toFixed(1)} -> ${(vyBefore + NUDGE_DV).toFixed(1)} carrier=${!!(K && K.on)} left=${this._nudges}`);
    return true;
  }

  /** Expanding white ring for the hop (one reused mesh, created at load so the prewarm compiles it). */
  _makePuff() {
    const g = this.D.add(new THREE.RingGeometry(0.42, 0.62, 28)); g.rotateX(-Math.PI / 2);
    const m = this.D.add(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    const mesh = new THREE.Mesh(g, m);
    mesh.renderOrder = 6; mesh.position.set(0, -5000, 0); // parked far below = culled (no draw call) until a hop
    this.ctx.scene.add(mesh);
    this._puff = { mesh, t: 9 };
  }
  _puffAt(p) { if (!this._puff) return; this._puff.mesh.position.copy(p); this._puff.t = 0; }
  _updatePuff(dt) {
    const P = this._puff; if (!P || P.t > 0.5) return;
    P.t += Math.min(0.05, dt);
    const k = Math.min(1, P.t / 0.35), sc = 1 + k * 3.2;
    P.mesh.scale.set(sc, 1, sc);
    // rides along under the flyer (a "jump pad" burst), sinking a little as it spreads
    if (this.R && this.R.pos && this.ragdoll) P.mesh.position.set(this.R.pos.x, this.R.pos.y - 0.8 - k * 0.6, this.R.pos.z);
    P.mesh.material.opacity = Math.max(0, 0.75 * (1 - k * k));
    if (P.t > 0.35) { P.mesh.position.y = -5000; P.mesh.material.opacity = 0; P.t = 9; }
  }

  /** Autoplay hops: short of the target (or a distance event past the apex) -> hop, like a decent human would. */
  _autoNudgeStep() {
    if (!this.autoplay || this.phase !== 'flight' || this._nudges <= 0 || this.R.touchdown || this.R.t < 0.4) return;
    const R = this.R;
    let want = false;
    const tgt = this._autoTgt;
    if (tgt) {
      // ballistic landing estimate at the target's height vs the target distance (or: the arc never gets that high)
      const g = -(this.ctx.physics.gravityY || -12.26), dy = R.pos.y - tgt.y;
      const sNow = this.frameOf(R.pos).s, vS = R.vel.x * this.L.dir.x + R.vel.z * this.L.dir.z;
      const apex = R.pos.y + Math.max(0, R.vel.y) ** 2 / (2 * g);
      if (sNow < tgt.s - 3 && apex < tgt.y + 0.3) want = R.vel.y < 6;
      else if (dy > 0) {
        const t = (R.vel.y + Math.sqrt(R.vel.y * R.vel.y + 2 * g * dy)) / g;
        want = sNow + vS * t < tgt.s - 2.5 && R.vel.y < 4;
      }
    } else if (this.stunt.unit === 'm') want = R.vel.y < 1;
    if (want && this._autoNudgeAt === null) this._autoNudgeAt = this.time + 0.05 + Math.random() * 0.25;
    if (this._autoNudgeAt !== null && this.time >= this._autoNudgeAt) { this._autoNudgeAt = null; this._nudge(true); }
  }

  /** A slow, loose somersault (0.5-1.1 rad/s, mostly head-over-heels, a little roll) so the calmer ragdoll tumbles through
   *  the air instead of floating stiffly. Adds w x r about the centre of mass to every body: total momentum (and so the
   *  ballistic arc / flight carrier) is unchanged, and the impact detector sees no net impulse. */
  _spinRagdoll(rag) {
    try {
      if (!rag || !Array.isArray(rag.parts) || typeof rag.comInto !== 'function') return;
      const C = rag.comInto(new THREE.Vector3());
      const mag = (0.5 + Math.random() * 0.6) * (Math.random() < 0.75 ? 1 : -1);
      const R = this.L.right, D = this.runDir, roll = (Math.random() - 0.5) * 0.5;
      const wx = R.x * mag + D.x * roll, wy = (Math.random() - 0.5) * 0.3, wz = R.z * mag + D.z * roll;
      for (const p of rag.parts) {
        const t = p.body.translation(), v = p.body.linvel();
        const rx = t.x - C.x, ry = t.y - C.y, rz = t.z - C.z;
        const dvx = wy * rz - wz * ry, dvy = wz * rx - wx * rz, dvz = wx * ry - wy * rx;
        p.body.setAngvel({ x: wx, y: wy, z: wz }, true);
        p.body.setLinvel({ x: v.x + dvx, y: v.y + dvy, z: v.z + dvz }, true);
        if (p.pv) { p.pv[0] += dvx; p.pv[1] += dvy; p.pv[2] += dvz; }
      }
    } catch (e) { console.error('[stunt] spin', e); }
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
  _safeLaunch(how) {
    try { this._launch(how); } catch (e) {
      console.error('[stunt] launch failed', e && e.stack || e);
      this._setSlowmo(1);
      this.phase = 'scored'; this.phaseT = 0;
      this.lastResult = { score: 0, text: 'NO LAUNCH', sub: '', landing: { x: 0, z: 0 } };
      this._recordShot(this.leader.get(this.localId), 0, this.attempt, this.shot && this.shot.tb ? this.shot.tb : 0);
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
    if (typeof r.comInto === 'function') { try { r.comInto(pos, vel); return; } catch {} }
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
    if (this._forcedResult) { res = this._forcedResult; this._forcedResult = null; }
    else { try { res = this.event.result(this.R); } catch (e) { console.error('[stunt] result', e); res = { score: 0, text: 'OOPS', sub: '', landing: { x: this.R.pos.x, z: this.R.pos.z } }; } }
    res.score = Math.max(0, Number(res.score) || 0);
    const tb = this.shot && this.shot.tb ? this.shot.tb : 0;
    // test hook (tie-break tests): --stuntScore=N makes every REGULAR shot score N (the run itself is played for real)
    const forced = args().stuntScore;
    if (!tb && forced !== undefined && Number.isFinite(Number(forced))) { res.score = Number(forced); res.text = `${res.text} -> ${forced} (TEST)`; }
    if (this.fmt.type === 'bowling' && this.shot) res.score = Math.min(this.shot.standing ?? 10, Math.round(res.score));
    this.lastResult = res;
    this.phase = 'scored'; this.phaseT = 0;
    const row = this.leader.get(this.localId);
    const prevBest = row ? row.best : null;
    // bowling: STRIKE! / SPARE! in the context of the frame
    const call = !tb && row ? shotCall(this.fmt, row.shots, res.score) : null;
    if (call) { res.text = call; res.great = true; res.sub = call === 'STRIKE!' ? 'All ten! Bonus: your next two balls' : 'Cleaned up! Bonus: your next ball'; }
    if (tb && this.fmt.type === 'bowling' && res.score >= 10) { res.text = 'STRIKE!'; res.great = true; }
    this._recordShot(row, res.score, this.attempt, tb);
    const pb = !tb && this.fmt.type === 'best' && prevBest !== null && res.score > prevBest;
    const title = this._funnyTitle(res);
    let sub = (pb ? 'NEW PERSONAL BEST!  ' : '') + (title ? title + '  ' : '') + (res.sub || '');
    if (tb) sub = `TIE-BREAK ${tb} · ${title || res.sub || ''}`;
    else if (this.fmt.type !== 'best' && row && row.total !== null) sub = `${this.fmt.type === 'bowling' ? 'PINS' : 'TOTAL'} ${Math.round(row.total)}  ·  ${title || res.sub || ''}`;
    this.flash(res.text, sub, res.great || pb ? 'good' : 'big', 2800);
    try { this.ctx.audio.play(res.great ? 'crowd_cheer' : res.score > 0 ? 'score' : 'crowd_groan', { volume: 0.9 }); } catch {}
    if (res.great) {
      try { const gy = (this.stadium.groundY ?? 0); for (let i = 0; i < 3; i++) this.ctx.fx?.confetti?.(new THREE.Vector3(res.landing.x + (i - 1) * 3, gy + 1 + i, res.landing.z)); } catch {}
      bus.emit('camera:shake', { intensity: 0.25, duration: 0.4 });
    }
    this._popup(res, title, pb);
    try {
      const show = this.stadium.show;
      if (show) {
        show.cheer?.(res.great ? 1 : res.score > 0 ? 0.45 : 0.15);
        const me = this.leader.get(this.localId);
        show.setScreen?.([String(me ? me.name : 'YOU').toUpperCase(), String(res.text).toUpperCase(), title || (pb ? 'NEW PERSONAL BEST!' : String(res.sub || '').toUpperCase())]);
      }
    } catch (e) { console.error('[stunt] show', e); }
    if (this._flightCam) { this._flightCam.state.mode = 'replay'; this._flightCam.state.orbitSpeed = 0.45; }
    const me = this.leader.get(this.localId);
    this._addMarker(me ? me.name : 'YOU', me ? me.color : '#ffffff', res.score, res.landing.x, res.landing.z, true);
    if (this.fmt.type !== 'best') this._debugShot('scored', [0.9]);
    // (tb / total: extra fields, older builds ignore them)
    const payload = { playerId: this.localId, name: me ? me.name : 'Player', color: me ? me.color : '#fff', attempt: this.attempt, score: res.score, landing: [res.landing.x, res.landing.z], tb, total: me ? me.total : null };
    try { this.ctx.replicator?.sendEvent?.('stunt:attempt', payload); } catch (e) { console.error(e); }
    console.log(`[mode] stunt: attempt ${this.attempt} scored ${res.score} (${res.text}) [${reason}] ${tb ? 'tiebreak=' + tb : (this.shot?.label || '')} total=${me ? me.total : '-'} shots=[${me ? me.shots.join(',') : ''}] nudges=${this._nudgeCount} t=${this.elapsed.toFixed(1)}`);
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
    label.sprite.position.set(0, 9.6 + (this.markers.length % 4) * 2.3, 0);
    grp.add(label.sprite);
    this.ctx.scene.add(grp);
    this.markers.push({ grp, label });
    while (this.markers.length > 60) { const m = this.markers.shift(); this.ctx.scene.remove(m.grp); m.label.dispose(); }
  }

  _onRemoteAttempt(d) {
    if (!d || d.playerId === this.localId) return;
    let row = this.leader.get(d.playerId);
    if (!row) { row = this._newRow(d.playerId, d.name, d.color, false); this.leader.set(d.playerId, row); }
    const sc = Math.max(0, Number(d.score) || 0);
    const tb = Math.max(0, Math.min(12, d.tb | 0));
    this._recordShot(row, sc, d.attempt | 0 || row.shots.length + 1, tb);
    if (Array.isArray(d.landing)) this._addMarker(row.name, row.color, sc, +d.landing[0] || 0, +d.landing[1] || 0, false);
    if (this.localCar && this.phase !== 'flight' && this.time - (this._lastFeedAt ?? -9) > 2) {
      this._lastFeedAt = this.time;
      this.flashSmall(`${tb ? 'TIE-BREAK · ' : ''}${row.name}: ${fmtScore(sc, this.stunt.unit)}${this.stunt.unit === 'm' ? ' m' : ''}`);
    }
  }

  /** CPU shots whose time has come (all=true: every regular shot now) + revealed tie-break shots. */
  _revealAI(all = false) {
    for (const [id, c] of this.cpu) {
      const row = this.leader.get(id);
      if (!row) continue;
      for (const sh of c.shots) {
        if (sh.done || (!all && sh.at > this.elapsed)) continue;
        if (!this._cpuSettled) {
          const sc = this._cpuScore(id, sh, all);
          if (sc === null || sc === undefined) continue; // adaptive: waits for the humans' earlier shots
          if (sc !== sh.score && Math.abs((sh.s ?? 0) - sh.score) < 1) { const w = this.toWorld(sc, sh.lat ?? 0, 0, new THREE.Vector3()); sh.landing = [w.x, w.z]; }
          sh.score = sc;
        }
        sh.done = true;
        this._recordShot(row, sh.score, sh.attempt, 0);
        this._addMarker(row.name, row.color, sh.score, sh.landing[0], sh.landing[1], false);
      }
      for (const k in c.tb) {
        const t = c.tb[k];
        if (t.done || (t.at > this.elapsed && !t.now)) continue;
        t.done = true;
        this._recordShot(row, t.score, 0, +k);
        this._addMarker(row.name, row.color, t.score, t.landing[0], t.landing[1], false);
        if (this.localCar && this.phase !== 'flight' && !t.now) this.flashSmall(`TIE-BREAK · ${row.name}: ${fmtScore(t.score, this.stunt.unit)}${this.stunt.unit === 'm' ? ' m' : ''}`);
        console.log(`[mode] stunt: tie-break ${k} CPU ${row.name} scored ${t.score}`);
      }
    }
  }

  /** Seeded CPU tie-break shot for round k (same on every peer); revealed after `delay` s (0 = now). */
  _planCpuTb(id, k, delay) {
    const c = this.cpu.get(id); if (!c || c.tb[k]) return;
    const rng = makeRng(`${this.def.seed || 1}:stunt:${this.stunt.id}:${id}:tb:${k}`);
    // idx continues the attempt numbering like a human's tie-break attempt (field goal moves its posts back per attempt)
    const a = this._cpuShot(rng, c.skill, c.scores.length + k - 1, { tb: k, round: 0, ball: 1, fresh: true, standing: 10 });
    const fc = args().cpuTbScore; if (fc !== undefined && Number.isFinite(Number(fc))) a.score = Number(fc); // test hook
    const w = this.toWorld(a.s, a.lat, 0, new THREE.Vector3());
    c.tb[k] = { score: a.score, landing: [w.x, w.z], at: this.elapsed + delay, now: delay <= 0, done: false };
  }

  /** Contenders for the win: every non-spectator player still connected (CPUs always), with complete regular series. */
  _contenders() {
    const players = this.ctx.session?.state?.players || {};
    const out = this._cont || (this._cont = []);
    out.length = 0;
    let waiting = 0;
    for (const row of this.leader.values()) {
      const p = players[row.id];
      let eligible = true, totalV = row.total;
      if (row.isAI) {
        const c = this.cpu.get(row.id);
        if (c) totalV = c.total;                       // full seeded series (revealed or not)
      } else if (row.isLocal) {
        eligible = !!this.localCar && isComplete(this.fmt, row.shots);
        if (this.localCar && !eligible) waiting++;
      } else {
        if (!p || p.spectator || p.connected === false) eligible = false;
        else if (!isComplete(this.fmt, row.shots)) { eligible = false; waiting++; }
      }
      out.push({ id: row.id, total: totalV, tb: row.tb, eligible, best: row.best, isAI: row.isAI, isLocal: row.isLocal, name: row.name });
    }
    return { rows: out, waiting };
  }

  /** Series bookkeeping while the local player has nothing to shoot: wait for the others, start tie-breaks, finish. */
  _updateSeries(dt = 0.1) {
    if (!this.started || this.localFinished) return;
    if (this.localCar && this.phase !== 'done') return;
    if ((this._seriesT = (this._seriesT || 0) + dt) < 0.1) return; // 10 Hz is plenty (rows only change on attempts)
    this._seriesT = 0;
    if (this.elapsed > this.timeLimit - 3) { this._finalize('time limit'); return; }
    const { rows, waiting } = this._contenders();
    if (waiting) { if (this.phase === 'done' && !this._glance) this.setMessage('Waiting for the other stuntmen...', 9999); return; }
    if (this.cpuAdapt && !this._cpuSettled) { this._settleCpu(); this._contenders(); } // rows[] hold the settled CPU totals
    this._revealAI(true);
    let ts = this.fmt.tiebreak ? tieState(rows) : { state: 'none', group: [], need: [] };
    const humansIn = (t) => t.group.some((id) => { const r = this.leader.get(id); return r && !r.isAI; });
    // CPU-only tie-break rounds are settled at once (nobody to watch): plan + reveal every round now
    for (let g = 0; g < 4 && ts.state === 'pending' && !humansIn(ts); g++) {
      for (const id of ts.need) this._planCpuTb(id, ts.round, 0);
      this._revealAI(false);
      ts = tieState(rows);
    }
    this._ts = ts;
    if (ts.state === 'pending') {
      const k = ts.round;
      for (const id of ts.need) if (this.cpu.has(id)) this._planCpuTb(id, k, 8 + Math.random() * 9);
      if (this._tbAnnounced !== k) {
        this._tbAnnounced = k;
        const names = ts.group.map((id) => (id === this.localId ? 'YOU' : String(this.leader.get(id)?.name || '?').toUpperCase()));
        const vs = names.length > 3 ? `${names.slice(0, 3).join(' vs ')} +${names.length - 3}` : names.join(' vs ');
        {
          this.flash(k === 1 ? 'TIE-BREAK!' : `STILL TIED! TIE-BREAK ${k}`, `SUDDEN DEATH: ${vs}`, 'warn', 2600);
          try { this.ctx.audio.play('crowd_ooh', { volume: 0.8 }); this.stadium.show?.cheer?.(0.7); this.stadium.show?.setScreen?.(['TIE-BREAK!', `ROUND ${k}`, vs]); } catch {}
        }
        this._debugShot('tb', [0.6, 2.2]);
        console.log(`[mode] stunt: TIE-BREAK round ${k}: group=[${ts.group.join(',')}] need=[${ts.need.join(',')}] t=${this.elapsed.toFixed(1)}`);
      }
      this._revealAI(false);
      if (ts.need.includes(this.localId) && this.localCar) {
        if (this._tbStartAt === null) { this._tbStartAt = this.time + TB_ANNOUNCE; this.setMessage(null, 0); } // (the HUD prompt says it)
        if (this.time >= this._tbStartAt) {
          this._tbStartAt = null;
          this.tbRound = k;
          this.attempt++;
          try { this._beginAttempt(); } catch (e) { console.error('[stunt] tie-break attempt failed', e && e.stack || e); this._finalize('tb error'); }
        }
        return;
      }
      if (ts.group.includes(this.localId)) {
        if (!this._glance) this.setMessage(`TIE-BREAK ${k} · WAITING FOR ${ts.need.map((id) => String(this.leader.get(id)?.name || '?').toUpperCase()).join(', ')}`, 9999);
        return;
      }
      this._finalize('not in the tie-break');
      return;
    }
    if (ts.state === 'done' && this._tbDone !== ts.round) {
      this._tbDone = ts.round;
      const w = ts.winner ? this.leader.get(ts.winner) : null;
      const mine = ts.group.includes(this.localId);
      if (w) this.flash(w.isLocal ? 'YOU WIN THE TIE-BREAK!' : `${String(w.name).toUpperCase()} WINS THE TIE-BREAK`, mine && !w.isLocal ? 'So close. The crowd loved it anyway.' : 'SUDDEN DEATH SETTLED IT', w.isLocal ? 'good' : 'big', 2600);
      else this.flash('DEAD HEAT!', 'Still tied after the tie-breaks: shared win', 'big', 2600);
      try { this.stadium.show?.setScreen?.(['TIE-BREAK', w ? String(w.name).toUpperCase() : 'DEAD HEAT', w ? 'WINS!' : 'SHARED WIN']); this.stadium.show?.cheer?.(1); } catch {}
      this._debugShot('tbdone', [0.6]);
      console.log(`[mode] stunt: TIE-BREAK decided in round ${ts.round}: winner=${ts.winner || 'shared'} group=[${ts.group.join(',')}]`);
    }
    this._finalize(ts.state === 'done' ? 'tie-break decided' : 'no tie');
  }

  /** The local player's result is final: report it (Game -> session) and, on the leader, the CPU results. */
  _finalize(why) {
    if (this.localFinished || this._finalOnce) return;
    this._finalOnce = true; // (spectators never set localFinished: run once)
    if (this.localCar) this.localFinished = true;
    this._revealAI(true);
    for (const c of this.cpu.values()) for (const k in c.tb) c.tb[k].now = true;
    this._revealAI(true);
    if (this.ctx.session?.isLeader) this._reportAI();
    const row = this.leader.get(this.localId);
    if (this.localCar) {
      const rank = this._ranked().indexOf(row) + 1;
      this._finalMsg = `${rank}${rank === 1 ? 'ST' : rank === 2 ? 'ND' : rank === 3 ? 'RD' : 'TH'} PLACE · waiting for the results...`;
      this._finalMsgAt = this.time + 2.8; // after the tie-break / ALL DONE callouts
    }
    console.log(`[mode] stunt: final (${why}) total=${row ? row.total : '-'} rank=${row ? this._ranked().indexOf(row) + 1 : '-'} t=${this.elapsed.toFixed(1)}`);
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

  /** Keep the ragdoll's centre of mass on the ideal ballistic arc until something real happens. */
  _carryStep(dt) {
    const K = this._carry, rag = this.ragdoll;
    if (!K || !K.on || !rag) return;
    try {
      const g = this.ctx.physics.gravityY || -12.26;
      K.V.y += g * dt;
      K.V.addScaledVector(this._steerDir, CARRY_STEER * dt);
      K.C.addScaledVector(K.V, dt);
      rag.comInto(K.A, K.Av);
      const gy = Math.max(this._groundY(K.A), this.stadium.water ? this.stadium.water.level ?? -99 : -99);
      const err = K.A.distanceTo(K.C);
      let stop = false;
      if ((rag.lastImpulse || 0) > 140 || rag.sinceImpact < 0.05) stop = true;          // hit something for real
      else if (!this._ghost && K.A.y - gy < 1.15 && K.V.y < 0) stop = true;                 // about to land: physics takes over
      else if (err > 3) stop = true;                                                       // something is pushing us around
      else { try { if (this.event.carryStop?.(K.A)) stop = true; } catch {} }
      if (stop) { K.on = false; return; }
      rag.carry(K.C.x - K.A.x, K.C.y - K.A.y, K.C.z - K.A.z, K.V.x - K.Av.x, K.V.y - K.Av.y, K.V.z - K.Av.z);
    } catch (e) { K.on = false; console.error('[stunt] carry', e); }
  }

  _onRagImpact(e) {
    if (!e || !this.ragdoll || e.ragdoll !== this.ragdoll || (this.phase !== 'flight' && this.phase !== 'scored')) return;
    const imp = e.impulse || 0;
    this._maxImpact = Math.max(this._maxImpact, imp);
    if (e.part === 'head' && imp > 260) this._headHits++;
    const now = this.time;
    if (imp > 520 && now - this._painT > 1.4) {
      this._painT = now;
      const list = e.part === 'head' ? HEAD : PAIN;
      this.flashSmall(list[Math.floor(Math.random() * list.length)]);
      try { this.stadium.show?.cheer?.(0.5); } catch {}
      try { this.ctx.audio.play(imp > 1100 ? 'crowd_ooh' : 'oof', { volume: 0.9, position: e.point }); } catch {}
      bus.emit('camera:shake', { intensity: Math.min(0.6, imp / 2500), duration: 0.3 });
    }
  }

  /** Announcer title for an attempt ("FREQUENT FLYER", "HUMAN CANNONBALL"...). */
  _funnyTitle(res) {
    const air = this.R.touchdown ? this.R.touchdownT : this.R.t;
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    if (res.score <= 0) return pick(['THE CROWD WANTS A REFUND', 'MOM IS NOT PROUD', 'PHYSICS: 1  YOU: 0', 'WELL... YOU TRIED', 'NICE FORM. NO POINTS.']);
    if (this._headHits >= 2) return 'HEAD FIRST, ALWAYS';
    if (this._maxImpact > 1600) return "THAT'S GONNA LEAVE A MARK";
    if (res.great && this._perfect) return pick(['HUMAN CANNONBALL', 'LIVING LEGEND', 'SEND IT!']);
    if (air > 4.2) return 'FREQUENT FLYER';
    if (res.great) return pick(['HUMAN CANNONBALL', 'CROWD GOES WILD', 'HALL OF PAIN']);
    if (this._perfect) return 'PERFECT EJECT';
    return '';
  }

  _popup(res, title, pb) {
    try {
      const color = res.great ? '#ffd21a' : res.score > 0 ? '#ffffff' : '#ff5a4a';
      const lines = [String(res.text).toUpperCase()];
      if (title) lines.push(title); else if (pb) lines.push('NEW PERSONAL BEST!');
      const lb = makeLabelSprite(lines, { color, scale: 7.5, width: 720, height: lines.length > 1 ? 220 : 140, bg: res.great ? 'rgba(200,20,60,0.88)' : 'rgba(16,16,48,0.85)' });
      const gy = this.stadium.groundY ?? 0;
      const p = this.R.pos;
      lb.sprite.position.set(p.x, Math.max(gy, p.y) + 3.2, p.z);
      lb.material.depthTest = false;
      lb.base = lb.sprite.scale.clone();
      lb.sprite.scale.set(0.01, 0.01, 1);
      lb.t = 0;
      this.ctx.scene.add(lb.sprite);
      this._popups.push(lb);
    } catch (e) { console.error('[stunt] popup', e); }
  }

  _updatePopups(dt) {
    for (const lb of this._popups) {
      lb.t += Math.min(0.1, dt);
      const t = lb.t;
      const k = t < 0.18 ? t / 0.18 * 1.25 : t < 0.32 ? 1.25 - (t - 0.18) / 0.14 * 0.25 : 1 + Math.sin(t * 4) * 0.03;
      lb.sprite.scale.set(lb.base.x * k, lb.base.y * k, 1);
      lb.sprite.position.y += dt * 0.35;
      // follow the ragdoll a little while it's still sliding
      if (this.ragdoll && t < 1.5) { lb.sprite.position.x += (this.R.pos.x - lb.sprite.position.x) * Math.min(1, dt * 3); lb.sprite.position.z += (this.R.pos.z - lb.sprite.position.z) * Math.min(1, dt * 3); }
    }
  }

  _clearPopups() {
    for (const lb of this._popups) { try { this.ctx.scene.remove(lb.sprite); lb.dispose(); } catch {} }
    this._popups.length = 0;
  }

  /** Stunt flight camera: smooths the OFFSET to the ragdoll (never lags behind a 40 m/s flyer), frames the target while
   *  flying, orbits the impact in slow-mo, then a slow "replay" orbit while the score shows. */
  _makeFlightCam() {
    const L = this.L;
    const side = this.attempt % 2 ? 1 : -1;
    const st = { off: new THREE.Vector3(), want: new THREE.Vector3(), look: new THREE.Vector3(), focus: new THREE.Vector3(), pos: new THREE.Vector3(), init: false, orbit: 0, orbitSpeed: 0, mode: 'flight' };
    const fn = (cam, dt) => {
      try {
        const p = this.R.pos;
        if (!p) return false;
        dt = Math.min(0.1, dt || 0.016);
        st.orbit += st.orbitSpeed * dt;
        const flying = st.mode === 'flight';
        const sp = this.R.vel.length();
        const wide = this.stunt.id === 'bowling';
        const back = flying ? 5 + Math.min(2.5, sp * 0.05) : st.mode === 'impact' ? (wide ? 15 : 7.5) : (wide ? 18 : 12);
        const lat = flying ? 2.2 : 5;
        const bx = -L.dir.x * back + L.right.x * side * lat, bz = -L.dir.z * back + L.right.z * side * lat;
        const c = Math.cos(st.orbit), s = Math.sin(st.orbit);
        st.want.set(bx * c - bz * s, flying ? 1.4 + Math.min(2, Math.max(0, this.R.vel.y) * 0.08) : st.mode === 'impact' ? (wide ? 8 : 2.8) : (wide ? 10 : 5), bx * s + bz * c);
        if (!st.init) { st.off.copy(cam.position).sub(p); st.look.copy(p); st.init = true; }
        st.off.lerp(st.want, 1 - Math.exp(-dt * (flying ? 3.2 : 1.6)));
        st.pos.copy(p).add(st.off);
        const gy = this.stadium.groundY ?? 0;
        if (st.pos.y < gy + 1.3) st.pos.y = gy + 1.3;
        if (!flying) {
          const dx = st.pos.x - p.x, dy = st.pos.y - p.y, dz = st.pos.z - p.z, len = Math.hypot(dx, dy, dz);
          if (len > 0.5) {
            _rayO.x = p.x; _rayO.y = p.y + 0.3; _rayO.z = p.z;
            const dir = st.rayDir || (st.rayDir = { x: 0, y: 0, z: 0 });
            dir.x = dx / len; dir.y = dy / len; dir.z = dz / len;
            const hit = this.ctx.physics.raycast(_rayO, dir, len, CAM_RAY);
            const want = hit ? Math.max(2.2, hit.toi - 0.6) : len;
            st.clip = st.clip === undefined ? want : (want < st.clip ? want : st.clip + (want - st.clip) * Math.min(1, dt * 2));
            if (st.clip < len) st.pos.set(p.x + dir.x * st.clip, p.y + 0.3 + dir.y * st.clip, p.z + dir.z * st.clip);
          }
        }
        st.focus.copy(p);
        if (flying) {
          const ahead = (this._camTarget.x - p.x) * L.dir.x + (this._camTarget.z - p.z) * L.dir.z;
          if (ahead > 4) st.focus.lerp(this._camTarget, Math.min(0.18, (ahead - 4) * 0.01));
        }
        st.look.lerp(st.focus, 1 - Math.exp(-dt * 7));
        cam.position.copy(st.pos);
        cam.lookAt(st.look);
        const fov = flying ? 68 : st.mode === 'impact' ? 55 : 60;
        if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
        return true;
      } catch (e) { console.error('[stunt] flight cam', e); return false; }
    };
    fn.state = st;
    return fn;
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
      if (this.autoplay) this._autopilot(car);
      else super.applyLocalInput(dt);
      // NO NITRO in stunts: the player's nitro key is the eject key (see update()), so whatever the base input mapping
      // wrote into controls.nitro is cleared here. Only the throttle drives the car -> every car runs at its own speed.
      car.controls.nitro = false; car.nitro = 0;
      return;
    }
    const inp = this.ctx.input.getDriveInput(dt);
    if (this.phase === 'aim') {
      // the player's own throttle keeps driving through the slow-mo aim (no gas = the car rolls, nothing pushes it)
      const manual = this.inputEnabled && !this.autoplay;
      car.controls.throttle = manual ? inp.throttle : 1; car.controls.brake = 0; car.controls.handbrake = false;
      car.controls.steer = manual ? inp.steer * 0.5 : (this.autoplay ? this._pathSteer(car) * 0.5 : 0);
      car.controls.nitro = false; car.nitro = 0;
    } else if (this.phase === 'flight' && this.ragdoll && this.inputEnabled) {
      // body english: steer left/right, lean forward/back
      const st = this.autoplay ? 0 : inp.steer, fb = this.autoplay ? 0 : (inp.throttle - inp.brake);
      this._steerDir.set(0, 0, 0);
      if (st || fb) {
        const L = this.L;
        // (forward lean is subtle: players now still hold W from the run-up when they let go of the eject key, and the
        //  old 0.7 added ~60 m to a long jump)
        _v.set(L.right.x * st * 1.4 + L.dir.x * fb * 0.25, 0, L.right.z * st * 1.4 + L.dir.z * fb * 0.25);
        this._steerDir.copy(_v);
        try { this.ragdoll.steer?.(_v, dt); } catch {}
      }
    }
  }

  _autopilot(car) {
    const c = car.controls;
    if (!this.started) { c.throttle = 0; c.brake = 1; c.handbrake = true; return; }
    c.steer = this._pathSteer(car);
    // lift in bends tighter than the car can take flat out (S-curve / slalom), like a decent driver would
    const vmax = this._lineSpeed(car);
    const sp = car.velocity.length();
    c.throttle = sp > vmax * 1.04 ? 0 : 1; c.brake = sp > vmax * 1.18 ? 0.35 : 0; c.handbrake = false;
    // hold the (virtual) eject key once inside this attempt's chosen press distance; update() releases it on the meter
    const d = -this.frameOf(car.position).s;
    if (d < EJECT_ZONE && d <= this._autoHoldAt && !this._autoNever) {
      if (!this._autoKey && args().keyDebug) console.log(`[keydbg] autoplay presses at d=${d.toFixed(1)} attempt=${this.attempt} en=${this.inputEnabled} needRelease=${this._needRelease} holdPrev=${this._holdPrev}`);
      this._autoKey = true;
    }
  }

  /** Pure pursuit along the run-up line (runway.line: centre / S-curve racing line / slalom through the gaps). */
  _pathSteer(car) {
    const L = this.L, f = this.frameOf(car.position);
    const sp = Math.max(6, car.velocity.length());
    const look = 8 + sp * 0.42;
    const ds = look, dl = this.runway.line.lat(f.s + look) - f.lat;
    const hs = car.forward.x * L.dir.x + car.forward.z * L.dir.z, hl = car.forward.x * L.right.x + car.forward.z * L.right.z;
    const ang = Math.atan2(hs * dl - hl * ds, hs * ds + hl * dl); // > 0: the target is to the right (steer +1 = right)
    return THREE.MathUtils.clamp(ang * 2.4, -1, 1);
  }

  /** Corner speed of the line ahead (m/s): sqrt(a_lat / curvature) over the next ~40 m. */
  _lineSpeed(car) {
    const s0 = this.frameOf(car.position).s, line = this.runway.line;
    if (this.runway.kind === 'straight') return 999;
    let kmax = 0;
    for (let s = s0 + 4; s < s0 + 44; s += 4) {
      const a = line.lat(s - 3), b = line.lat(s), c = line.lat(s + 3);
      kmax = Math.max(kmax, Math.abs(a - 2 * b + c) / 9);
    }
    return kmax > 1e-5 ? Math.sqrt(13 / kmax) : 999;
  }

  /** Autoplay's wanted launch angle right now (solver toward the event's target + this attempt's human error). */
  _autoDesired() {
    const car = this.localCar, { min, max } = this.stunt.aim;
    let ang = null;
    const tgt = this._autoTgt;
    this._autoReach = true;
    if (tgt && car) {
      const P = this._launchParams(car, this._perfectNow());
      const f = this.frameOf(car.position);
      ang = this._solveAngle(f.s + (this._lOffS ?? 0.6), car.position.y + (this._lOffY ?? 1.3), P.speed, tgt.s, tgt.y);
      if (ang === null) { this._autoReach = false; ang = 42; } // target out of reach from here: keep holding (closer = higher, faster)
    }
    if (ang === null) ang = this._autoAngle;
    return THREE.MathUtils.clamp(ang + this._autoErr, min, max);
  }

  /** One real-time frame of the aim phase: release = launch at the angle on screen, else advance the ping-pong meter. */
  _aimStep(realDt, down, up) {
    this._aimRealT += realDt;
    if (this._aimHeld) {
      // the angle used is the one the HUD showed this frame (the meter only advances below, after the release check)
      if (up) { this._safeLaunch('release'); return; }
      if (this._aimRealT > AIM_HOLD_MAX) { this._safeLaunch('timeout'); return; } // car stuck while held
    } else if (down) this._aimHeld = true;
    // ping-pong meter, driven by REAL time so the slow-mo doesn't slow it down
    const { min, max } = this.stunt.aim;
    this._meterT = (this._meterT + realDt / AIM_SWEEP) % 2;
    const k = this._meterT <= 1 ? this._meterT : 2 - this._meterT;
    const prev = this.aimAngle;
    this.aimAngle = min + (max - min) * k;
    if (this.autoplay && this._aimHeld && !this._autoToLip && this._aimRealT > 0.3 && this.localCar && -this.frameOf(this.localCar.position).s < this._autoRelD) {
      // let go when the meter crosses the wanted angle; the launch happens next frame at exactly the angle shown now
      const want = this._autoDesired();
      const close = !!this.barrier && this._noseS(this.localCar) > this.barrier.faceS - 12; // out of reach: wait until close
      if ((this._autoReach || close) && ((prev - want) * (this.aimAngle - want) <= 0 || Math.abs(this.aimAngle - want) < 0.3)) this._autoKey = false;
    }
    // a human lets go before the wall even when the meter is off (only the "hold through" autoplay attempts crash)
    if (this.autoplay && this._aimHeld && !this._autoToLip && this.localCar && this.barrier && this._noseS(this.localCar) > this.barrier.faceS - 2.2) this._autoKey = false;
  }

  fixedUpdate(dt) {
    super.fixedUpdate(dt);
    if (!this.started) return;
    this.phaseT += dt;
    const car = this.localCar;
    if (car && this.phase === 'runup') {
      this.attemptT += dt;
      const f = this.frameOf(car.position);
      const canEject = f.s > -EJECT_ZONE;
      if (f.s > -PERFECT_EJECT && !this._nowShown && !this.autoplay) { this._nowShown = true; bus.emit('ui:message', { text: 'NOW!', sub: `HOLD ${this._keyName()}! WALL AHEAD!`, style: 'good', ms: 600 }); }
      if (canEject && !this._zoneShown && !this.autoplay) { this._zoneShown = true; bus.emit('ui:message', { text: 'EJECT ZONE!', sub: `HOLD ${this._keyName()}!`, style: 'small', ms: 1000 }); }
      // (holding the key starts the aim from update(), where key edges are read once per frame)
      // NO automatic launch: the crash barrier on the lip throws the driver out if they're still in the car
      if (this._checkBarrier(car, dt)) { /* crash launch */ }
      else if (this.attemptT > ATTEMPT_TIME) this._timeUp();
      else if (car.position.y < (this.stadium.groundY ?? 0) - 8) { this.flash('OFF THE RUNWAY!', 'Back to the top: the clock is still running!', 'warn', 1400); this.respawnCar(car); }
    } else if (car && this.phase === 'aim') {
      // held into the barrier = crash launch (no auto-launch at the lip any more); dropped off the runway = launch now
      if (this._checkBarrier(car, dt)) { /* crash launch */ }
      else if (car.position.y < (this.stadium.groundY ?? 0) - 8) {
        this._needRelease = this._holdPrev; // the key is still down: don't let it start anything until released
        this._safeLaunch('fell');
      }
    }
    if (this.obstacles) this.obstacles.fixedStep(car);
  }

  postPhysics(dt) {
    super.postPhysics(dt);
    if (this.phase !== 'flight' || !this.ragdoll) return;
    const R = this.R;
    if (this.ragOwned) { try { this.ragdoll.fixedUpdate(dt); } catch (e) { console.error(e); } }
    if (this._ghost) {
      // re-applied every step (the ragdoll's own spawn-grace logic rewrites its groups at ~0.4 s)
      const past = this.frameOf(R.pos).s > 2.5 || R.t > 1.2;
      const cols = this.ragdoll.colliders || [];
      for (const c of cols) { try { c.setCollisionGroups(past ? DEFAULT_GROUPS.ragdoll : RAG_GHOST_GROUPS); } catch {} }
      if (past) this._ghost = false;
    }
    this._autoNudgeStep();
    this._carryStep(dt);
    R.prev.copy(R.pos);
    this._readRag(R.pos, R.vel);
    R.t += dt;
    if (args().flightLog && Math.floor(R.t * 8) !== Math.floor((R.t - dt) * 8)) this._logFlight(R);
    const sp = R.vel.length();
    R.restT = sp < 0.8 ? R.restT + dt : 0;
    if (!R.touchdown && R.t > 0.25 && !this._ghost) { // (not while passing through the kicker: the ray would hit the ramp)
      const gy = this._groundY(R.pos);
      if (R.pos.y - gy < 0.95 && R.vel.y < 1) {
        R.touchdown = this._touch.copy(R.pos); R.touchdownT = R.t;
        if (R.vel.y < -1) { const th = Math.min(0.3, Math.max(0, R.pos.y - gy - 0.25) / -R.vel.y); R.touchdown.x += R.vel.x * th; R.touchdown.z += R.vel.z * th; R.touchdown.y = gy + 0.25; }
        const tf = this.frameOf(R.pos);
        console.log(`[mode] stunt: touchdown s=${tf.s.toFixed(1)} lat=${tf.lat.toFixed(1)} t=${R.t.toFixed(2)} v=${R.vel.length().toFixed(1)}`);
        this._setSlowmo(0.3, 0.8);
        if (this._carry) this._carry.on = false;
        if (this._flightCam) { this._flightCam.state.mode = 'impact'; this._flightCam.state.orbitSpeed = 0.75; }
        if (R.vel.length() > 24) { try { this.ctx.audio.play('crowd_ooh', { volume: 0.85 }); } catch {} }
        try { this.ctx.audio.play('ragdoll_thud', { position: R.pos, volume: 1 }); } catch {}
        this.ctx.fx?.dust?.(R.pos.clone(), 0.55);
        bus.emit('camera:shake', { intensity: 0.35, duration: 0.3 });
      }
    }
    try { this.event.step(dt, R); } catch (e) { console.error('[stunt] step', e); }
    let done = false;
    try { done = !!this.event.done(R); } catch (e) { console.error(e); }
    if (done) this._finishAttempt('event');
    else if (R.touchdown && R.restT > 1.0) this._finishAttempt('rest');
    else if (!R.touchdown && R.restT > 1.5 && R.t > 2) this._finishAttempt('stuck');
    else if (R.t > FLIGHT_TIMEOUT) this._finishAttempt('timeout');
    else if (R.pos.y < -30) this._finishAttempt('fell');
  }

  /** --stuntKeyTest[=shot.png]: drives the REAL input path with synthetic DOM key events (ControlLeft = nitro key).
   *  Attempt 1: press in the zone, hold ~2.6 s real (meter must ping-pong), release -> launch at the shown angle; then
   *  TAP twice in the air -> two mid-air hops (FIX-STUNTFLOW nudge, real key path).
   *  Attempt 2: press and keep holding -> crash launch at the barrier (key still held: must not hop); release in the air,
   *  tap -> one hop. Attempt 3: never press -> crash launch at full speed. */
  _keyTest(realDt) {
    const T = this._kt || (this._kt = { att: 0, down: false, t: 0, flips: 0, dir: 0, prevA: null, lo: 1e9, hi: -1e9, shot: false, logT: 0 });
    const key = (type) => { window.dispatchEvent(new KeyboardEvent(type, { code: 'ControlLeft', key: 'Control', ctrlKey: type === 'keydown' })); T.down = type === 'keydown'; console.log(`[keytest] ${type} ControlLeft (attempt ${this.attempt}, phase ${this.phase})`); };
    if (T.att !== this.attempt) { if (T.down) key('keyup'); Object.assign(T, { att: this.attempt, t: 0, flips: 0, dir: 0, prevA: null, lo: 1e9, hi: -1e9, logT: 0, reported: false, pressedAt: null, slowLogged: false, releaseAt: null, flS: 0, flN: 0, twS: 0, flLogged: false, tapN: 0, tapUp: false, tapLogged: false }); }
    const car = this.localCar; if (!car || !this.started) return;
    if (!T.w) { T.w = true; window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w' })); } // throttle (held all test long)
    const d = -this.frameOf(car.position).s;
    if (this.phase === 'runup' && !T.down && this.attempt <= 2 && d < 70 && this.attemptT > 0.6) { key('keydown'); T.pressedAt = d; }
    if (this.phase === 'aim') {
      T.t += realDt;
      if (T.t > 0.05 && !T.slowLogged) { T.slowLogged = true; console.log(`[keytest] aim: timeScale=${this.ctx.game?.loop?.timeScale} reason=${this._aimReason} held=${this._aimHeld} d=${d.toFixed(1)}`); }
      const a = this.aimAngle;
      if (T.prevA !== null && Math.abs(a - T.prevA) > 1e-4) { const dir = Math.sign(a - T.prevA); if (T.dir && dir !== T.dir) { T.flips++; console.log(`[keytest] meter turned at ${T.prevA.toFixed(1)} deg (t=${T.t.toFixed(2)}s real)`); } T.dir = dir; }
      T.prevA = a; T.lo = Math.min(T.lo, a); T.hi = Math.max(T.hi, a);
      if ((T.logT += realDt) > 0.2) { T.logT = 0; console.log(`[keytest] t=${T.t.toFixed(2)}s angle=${a.toFixed(1)} timeScale=${this.ctx.game?.loop?.timeScale} d=${d.toFixed(1)}`); }
      const shot = args().stuntKeyTest;
      if (this.attempt === 1 && T.t > 1.0 && !T.shot && typeof shot === 'string' && shot.endsWith('.png')) {
        T.shot = true;
        if (this._arc) {
          const m = new THREE.Matrix4(), p = new THREE.Vector3(), out = [];
          for (const i of [0, 5, 10, 20]) { this._arc.getMatrixAt(i, m); p.setFromMatrixPosition(m); const w = p.clone(); p.project(this.ctx.camera); out.push(`#${i} w=${w.x.toFixed(1)},${w.y.toFixed(1)},${w.z.toFixed(1)} ndc=${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(3)}`); }
          console.log(`[keytest] arc visible=${this._arc.visible} parent=${this._arc.parent?.type} cam=${this.ctx.camera.position.toArray().map((x) => x.toFixed(1))} ${out.join(' | ')}`);
        }
        try { const r = ipcSendSync('capture', shot); console.log(`[keytest] aim screenshot ${r === true ? 'saved' : 'FAILED ' + r}: ${shot}`); } catch (e) { console.error(e); }
      }
      if (this.attempt === 1 && T.down && T.t > 2.6) key('keyup');
    } else if (this.phase === 'flight' && !T.reported) {
      T.reported = true;
      console.log(`[keytest] attempt ${this.attempt} RESULT: pressedAt=${T.pressedAt === null ? 'never' : T.pressedAt.toFixed(1) + ' m'} meterRange=${T.lo.toFixed(1)}..${T.hi.toFixed(1)} (aim ${this.stunt.aim.min}..${this.stunt.aim.max}) turns=${T.flips} aimTime=${T.t.toFixed(2)}s real launchAngle=${this.aimAngle.toFixed(1)} hudShown=${(this._hudShownAngle ?? NaN).toFixed(1)}`);
      if (T.down && this.attempt === 2) T.releaseAt = this.R.t + 0.5;
    }
    if (T.down && this.attempt === 2 && this.phase === 'flight' && this.R.t > (T.releaseAt ?? 9)) key('keyup');
    // mid-air hops through the real key path: attempt 1 taps at 0.7 s and 1.3 s of flight, attempt 2 at 1.2 s
    if (this.phase === 'flight' && !this.R.touchdown) {
      const taps = this.attempt === 1 ? [0.7, 1.3] : this.attempt === 2 ? [1.2] : [];
      T.tapN = T.tapN || 0;
      if (T.tapUp) { T.tapUp = false; key('keyup'); }
      else if (!T.down && T.tapN < taps.length && this.R.t > taps[T.tapN]) { T.tapN++; key('keydown'); T.tapUp = true; console.log(`[keytest] hop tap #${T.tapN} at flight t=${this.R.t.toFixed(2)} nudgesLeft(before)=${this._nudges}`); }
    }
    if (this.phase === 'scored' && T.tapN !== undefined && !T.tapLogged) { T.tapLogged = true; console.log(`[keytest] attempt ${this.attempt} HOPS: taps=${T.tapN} nudgesUsed=${this._nudgeCount} crash=${!!this._crash}`); }
    // flail metric: mean limb angular speed relative to the torso while airborne (before touchdown)
    if (this.phase === 'flight' && this.ragdoll?.parts && !this.R.touchdown && this.R.t > 0.3) {
      try {
        const tw = this.ragdoll.torso.angvel(); let sum = 0, n = 0;
        for (const pp of this.ragdoll.parts) { if (!/Arm|Leg|head/.test(pp.name)) continue; const w = pp.body.angvel(); sum += Math.hypot(w.x - tw.x, w.y - tw.y, w.z - tw.z); n++; }
        T.flS = (T.flS || 0) + sum / n; T.flN = (T.flN || 0) + 1;
        const tws = Math.hypot(tw.x, tw.y, tw.z); T.twS = (T.twS || 0) + tws;
        if (args().stuntKeyTest && this.attempt === 1 && this.R.t > 1.0 && !T.fshot && typeof args().stuntKeyTest === 'string') { T.fshot = true; const fp = args().stuntKeyTest.replace(/\.png$/, '_flight.png'); try { ipcSendSync('capture', fp); console.log(`[keytest] flight screenshot: ${fp}`); } catch {} }
      } catch {}
    } else if (this.phase === 'scored' && T.flN && !T.flLogged) { T.flLogged = true; console.log(`[keytest] attempt ${this.attempt} FLAIL: mean limb angvel rel. torso=${(T.flS / T.flN).toFixed(2)} rad/s, torso tumble=${(T.twS / T.flN).toFixed(2)} rad/s over ${T.flN} frames`); }
  }

  _logFlight(R) {
    let m = 0, cz = 0, vz = 0;
    for (const pp of (this.ragdoll.parts || [])) { const t = pp.body.translation(), v = pp.body.linvel(); m += pp.mass; cz += t.z * pp.mass; vz += v.z * pp.mass; }
    const f = this.frameOf(R.pos);
    console.log(`[flt] t=${R.t.toFixed(2)} s=${f.s.toFixed(1)} y=${R.pos.y.toFixed(1)} comZ=${(cz / m).toFixed(2)} comVz=${(vz / m).toFixed(1)} pelvVz=${R.vel.z.toFixed(1)} sleep=${(this.ragdoll.parts || []).filter((pp) => pp.body.isSleeping()).length}`);
  }

  update(dt, alpha) {
    this._frameNo = (this._frameNo || 0) + 1;
    super.update(dt, alpha);
    // out of event time: wrap up whatever we have so the result gets reported (never hold the session)
    if (this.started && this.localCar && this.phase !== 'done' && this.elapsed > this.timeLimit - 3) this._enterDone();
    const realDt = Math.min(0.1, dt / Math.max(0.05, this.ctx.game?.loop?.timeScale || 1)); // update() gets time-scaled dt
    if (this.ctx.game?.paused) { // offline pause: the aim timers run on accumulated real dt, so they freeze by themselves
      if (this._slowUntil) this._slowUntil += realDt * 1000;
      return;
    }
    const inp = this.ctx.input;
    const en = this.inputEnabled;
    this._updateIntro();
    if (args().stuntKeyTest) this._keyTest(realDt);
    // EJECT KEY = the NITRO key (Ctrl / N / pad A; there is no nitro in stunts) or E / pad RB.
    // KEY DOWN (in the eject zone) = slow-mo + ping-pong angle meter; KEY UP = launch at the angle shown.
    const car = this.localCar;
    let held = false;
    if (car && this.started && en) held = this.autoplay ? !!this._autoKey : !!(inp.held?.('nitro') || inp.held?.('eject'));
    const down = held && !this._holdPrev, up = !held && this._holdPrev;
    this._holdPrev = held;
    if (!held) this._needRelease = false;
    if (args().keyDebug && this.phase === 'runup' && this.autoplay && this._autoKey && !(held && !this._needRelease) && (this._kdT = (this._kdT || 0) + realDt) > 0.5) { this._kdT = 0; console.log(`[keydbg] key held but no aim: held=${held} en=${en} started=${this.started} car=${!!car} needRelease=${this._needRelease}`); }
    if (this.phase === 'runup' && held && !this._needRelease && car) {
      if (-this.frameOf(car.position).s < EJECT_ZONE) this._enterAim('hold');
      else if (down) this.flashSmall(`TOO EARLY! HOLD ${this._keyName()} IN THE EJECT ZONE`);
    } else if (this.phase === 'aim') this._aimStep(realDt, down, up);
    else if (this.phase === 'flight' && down && !this._needRelease && !this.autoplay) this._nudge(false); // mid-air hop
    this._updateArc();
    this._updatePopups(dt);
    this._updatePuff(realDt);
    try { this.barrier?.update(dt); } catch (e) { console.error('[stunt] barrier', e); }
    try { this.obstacles?.sync(); } catch (e) { console.error('[stunt] obstacles', e); }
    if (this.stunt.recordLine) this._updateRecordLine();
    if (this._slowUntil && performance.now() > this._slowUntil) this._setSlowmo(1);
    if (this.ragdoll && this.ragOwned) { try { this.ragdoll.update(dt); } catch (e) { console.error(e); } }
    if (this.phase === 'scored' && this.phaseT > SCORED_HOLD) {
      const me = this.leader.get(this.localId);
      if (this.tbRound > 0 || !me || isComplete(this.fmt, me.shots)) this._enterDone();
      else {
        this.attempt++;
        try { this._beginAttempt(); } catch (e) { console.error('[stunt] beginAttempt failed', e && e.stack || e); this._enterDone(); }
      }
    }
    if (this.phase === 'done' && this.phaseT > 3 && this._popups.length) this._clearPopups();
    if (this._finalMsgAt && this.time > this._finalMsgAt) { this._finalMsgAt = 0; if (!this._glance) this.setMessage(this._finalMsg, 9999); }
    if (this.started) this._revealAI((this.phase === 'done' || !this.localCar) && this.phaseT > 1);
    if (this.started) { try { this._updateSeries(realDt); } catch (e) { console.error('[stunt] series', e && e.stack || e); this._finalize('error'); } }
    try { this.event?.update(dt); } catch (e) { console.error('[stunt] event.update', e); }
    try { this.stadium?.update(dt, this.ctx.camera); } catch (e) { console.error('[stunt] stadium.update', e); }
    if (this.ghosts) {
      try { this.ghosts.sendStep(); } catch (e) { console.error('[stunt] ghost send', e); }
      try { this.ghosts.update(realDt); } catch (e) { console.error('[stunt] ghosts', e); }
      try { this._updateGlance(realDt); } catch (e) { console.error('[stunt] glance', e); }
    }
  }

  /** Name tags over the other humans' ghosts (read by src/ui/nametags.js every frame). */
  nameTagTargets() { return this.ghosts ? this.ghosts.nameTagTargets() : NO_TAGS; }

  /** Spectator glance: while the local player waits (all attempts done / spectating), the camera follows the most
   *  interesting live ghost (flight > aim > runup) and returns to the overview orbit 2.5 s after the last one went quiet.
   *  --ghostFollow=<s> (tests): glance from s seconds after GO in any phase. */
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
        const cam = makeChaseCam(() => tr.watchPos, () => tr.watchVel, { dist: 7.5, height: 2.8, side: 2.5, lerp: 6, fov: 62, startFrom: this.ctx.camera.position.clone() });
        this._glance = { tr, cam, idle: 0 };
        this.ctx.cameraRig.setOverride(cam);
        if (this.phase === 'done') this.setMessage(`WATCHING ${tr.name.toUpperCase()}`, 9999);
        console.log(`[stunt] glance: watching ghost ${tr.name}`);
      } else if (forced && this.ctx.cameraRig.override !== G.cam) this.ctx.cameraRig.setOverride(G.cam); // test: the attempt flow re-set its cams
    } else if (G && (G.idle += realDt) > 2.5) this._endGlance();
  }

  _endGlance() {
    this._glance = null;
    const rig = this.ctx.cameraRig;
    if (this.phase === 'done') {
      this.setMessage('Waiting for the other stuntmen...', 9999);
      rig.setOverride(makeOrbitCam(this._markerCenter(), { radius: 50, height: 30, speed: 0.08, lookY: 2 }));
    } else if (!this.localCar) rig.setOverride(makeOrbitCam(this.toWorld(70, 0, 0, new THREE.Vector3()), { radius: 90, height: 40, speed: 0.06 }));
    else if (this.phase === 'flight' && this._flightCam) rig.setOverride(this._flightCam);
    else if (this.phase === 'aim' && this._aimCam) rig.setOverride(this._aimCam);
    else { rig.setOverride(null); rig.setTarget(this.localCar); }
  }

  spectateName() { return this._glance ? this._glance.tr.name : super.spectateName(); }

  /** Dotted launch-arc preview during aiming (first ~45% of the flight, so it hints without solving). */
  _updateArc() {
    const car = this.localCar;
    const show = this.phase === 'aim' && !!car;
    if (!this._arc) {
      if (!show) return;
      // instanced little spheres (THREE.Points rendered as 1-px dots in this renderer: the arc was invisible)
      const N = 30;
      const g = this.D.add(new THREE.SphereGeometry(0.3, 8, 6));
      const m = this.D.add(new THREE.MeshBasicMaterial({ color: 0xffe14a, fog: false, toneMapped: false }));
      this._arc = new THREE.InstancedMesh(g, m, N);
      this._arc.frustumCulled = false; this._arc.renderOrder = 5; this._arc.castShadow = false; this._arc.receiveShadow = false;
      this._arcM = new THREE.Matrix4();
      this.ctx.scene.add(this._arc);
    }
    this._arc.visible = show;
    if (!show) return;
    // same heading/speed the launch will use if released now (incl. the PERFECT TIMING bonus) and the meter's angle
    const P = this._launchParams(car, this._perfectNow()), speed = P.speed;
    const a = THREE.MathUtils.degToRad(this.aimAngle);
    const vx = P.dx * Math.cos(a) * speed, vz = P.dz * Math.cos(a) * speed, vy = Math.sin(a) * speed;
    const g = -(this.ctx.physics.gravityY || -12.26);
    const so = this._lOffS ?? 0.6, x0 = car.position.x + P.dx * so, y0 = car.position.y + (this._lOffY ?? 1.3), z0 = car.position.z + P.dz * so;
    this._arc.material.color.setHex(this._perfectNow() ? 0x5dff3a : 0xffe14a);
    const gy = this.stadium.groundY ?? 0;
    const tLand = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * (y0 - gy)))) / g;
    const T = tLand * 0.45;
    const A = this._arc, M = this._arcM, N = A.count;
    for (let i = 0; i < N; i++) {
      const t = (i + 1) / N * T;
      const sc = 1 + i / N * 0.8; // a bit bigger far away so the end of the hint still reads
      M.makeScale(sc, sc, sc);
      M.setPosition(x0 + vx * t, y0 + vy * t - 0.5 * g * t * t, z0 + vz * t);
      A.setMatrixAt(i, M);
    }
    A.instanceMatrix.needsUpdate = true;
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
    // (localFinished = the result is final: set by _updateSeries once nobody can tie us any more / the tie-break is over)
    this.spectating = true;
    const row = this.leader.get(this.localId);
    const v = this.fmt.type === 'best' ? row?.best : row?.total;
    if (this.tbRound > 0) this.flashSmall(`TIE-BREAK SHOT: ${fmtScore(row?.tb[this.tbRound - 1] ?? 0, this.stunt.unit)}${this.stunt.unit === 'm' ? ' M' : ''}`);
    else this.flash('ALL DONE!', `${scoreLabel(this.fmt)}: ${fmtScore(v ?? 0, this.stunt.unit)}${this.stunt.unit === 'm' ? ' m' : ' pts'}`, 'good', 1800);
    this.setMessage('Waiting for the other stuntmen...', 9999);
    this.ctx.cameraRig.setOverride(makeOrbitCam(this._markerCenter(), { radius: 50, height: 30, speed: 0.08, lookY: 2 }));
    console.log(`[mode] stunt: done, best=${row?.best} total=${row?.total} tb=[${row ? row.tb.join(',') : ''}] t=${this.elapsed.toFixed(1)}`);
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
    rows.sort(compareRows); // format total, then tie-break rounds, then best single shot, then id (same on every peer)
    return rows;
  }

  /** Result detail shared by the local + CPU reports (results screen: detail.scoreLabel, detail.tbWon). */
  _detail(row, rank) {
    const won = !!(this._ts && this._ts.state === 'done' && this._ts.winner === row.id);
    return { kind: 'stunt', stuntId: this.stunt.id, unit: this.stunt.unit, attempts: row.shots.slice(), format: this.fmt.type, scoreLabel: scoreLabel(this.fmt), tb: row.tb.slice(), tbWon: won || (rank === 1 && row.tb.length > 0), best: row.best ?? 0 };
  }

  _reportAI() {
    this._revealAI(true);
    const players = this.ctx.session?.state?.players || {};
    const ranked = this._ranked();
    ranked.forEach((row, i) => {
      const p = players[row.id];
      if (!row.isAI || !p || p.ownerId !== this.localId) return;
      this.reportOwnedResult({ playerId: row.id, rank: i + 1, score: row.total ?? 0, dnf: false, detail: this._detail(row, i + 1) });
    });
  }

  getLocalResult() {
    const row = this.leader.get(this.localId);
    if (!row || !this.localCar) return { playerId: this.localId, rank: 99, dnf: true, spectator: true };
    const rank = this._ranked().indexOf(row) + 1;
    // score = the format's series score (best / sum / bowling pins); equal scores are ordered by `rank` (incl. tie-breaks)
    return { playerId: this.localId, rank, score: row.total ?? 0, dnf: row.shots.length === 0, detail: this._detail(row, rank) };
  }

  isOver() {
    if (!this.started) return false;
    let over = this.elapsed > this.timeLimit;
    if (!over) {
      const st = this.ctx.session?.state;
      const players = st?.players || {};
      const results = st?.results || [];
      let all = true;
      for (const p of Object.values(players)) {
        if (!p || p.isAI || p.spectator || p.connected === false) continue;
        if (!results.some((r) => r && r.playerId === p.id)) { all = false; break; }
      }
      const localOk = !this.localCar || this.localFinished;
      if (all && localOk) { if (this._allAt === undefined) this._allAt = this.elapsed; } else this._allAt = undefined;
      over = this._allAt !== undefined && this.elapsed - this._allAt > 4;
    }
    if (over && !this._finalized) { this._finalized = true; this._reportAI(); console.log('[mode] stunt: over'); }
    return over;
  }

  getHudState() {
    const h = super.getHudState();
    if (this.phase !== 'runup' && this.phase !== 'aim') h.speedKmh = 0; // driverless car tumbling around
    h.nitro = undefined; h.nitroActive = false; // no nitro in stunts: hide the nitro bar
    if (!h.stunt) h.stunt = { leaderboard: [] };
    const s = h.stunt;
    const row = this.leader.get(this.localId);
    const sh = this.shot, nR = this.fmt.type === 'bowling' ? this.fmt.frames : this.fmt.rounds;
    s.name = this.stunt.name; s.id = this.stunt.id; s.attempts = nR;
    s.attempt = this.phase === 'done' || (sh && sh.tb) ? nR : Math.min(nR, sh && sh.round ? sh.round : this.attempt);
    // FIX-STUNTFLOW: series format, round label, totals, bowling card, tie-break, mid-air hops, run-up variant
    s.format = this.fmt.type; s.scoreLabel = scoreLabel(this.fmt); s.total = row ? row.total : null;
    const ts = this._ts;
    if (ts && ts.state === 'pending') {
      // (cached: rebuilt only when the tie-break state changes)
      const tk = ts.round * 1000 + ts.group.length;
      if (this._tieHudKey !== tk || !this._tieHud) { this._tieHudKey = tk; this._tieHud = { round: ts.round, names: ts.group.map((id) => (id === this.localId ? 'YOU' : String(this.leader.get(id)?.name || '?'))), mine: ts.group.includes(this.localId), playing: false }; }
      this._tieHud.playing = !!(sh && sh.tb === ts.round && this.phase !== 'done');
      s.tie = this._tieHud;
    } else s.tie = null;
    s.roundLabel = sh && this.phase !== 'done' ? sh.label : s.tie ? `TIE-BREAK ${s.tie.round}` : this.localFinished ? 'FINISHED' : this.phase === 'done' ? 'SERIES COMPLETE' : (sh ? sh.label : '');
    s.card = this.fmt.type === 'bowling' && row ? this._bowlCard(row) : null;
    s.nudges = this._nudges; s.nudgeMax = NUDGE_MAX;
    s.canNudge = this.phase === 'flight' && !!this.ragdoll && !this.R.touchdown && this._nudges > 0;
    s.runway = this.runway ? this.runway.kind : 'straight'; s.runwayHint = this.runway ? this.runway.hint : '';
    s.obstacleHits = this.obstacles ? this.obstacles.hits : 0;
    s.crashed = !!this._crash && (this.phase === 'flight' || this.phase === 'scored');
    s.barrier = !!this.barrier;
    s.phase = this.phase; s.aimAngle = this.aimAngle; s.aimMin = this.stunt.aim.min; s.aimMax = this.stunt.aim.max;
    s.lastScore = this.lastResult ? this.lastResult.score : null; s.lastText = this.lastResult ? this.lastResult.text : null;
    s.best = row ? row.best : null; s.unit = this.fmt.type === 'bowling' ? 'pins' : this.stunt.unit; s.hint = this.stunt.hint;
    s.attemptTimeLeft = this.phase === 'runup' && this.started ? Math.max(0, ATTEMPT_TIME - this.attemptT) : null;
    s.distanceToRamp = this.localCar && (this.phase === 'runup' || this.phase === 'aim') ? Math.max(0, -this.frameOf(this.localCar.position).s) : null;
    s.canEject = this.phase === 'runup' && this.started && s.distanceToRamp !== null && s.distanceToRamp < EJECT_ZONE;
    // hold-to-aim / release-to-launch prompt data
    s.ejectKey = this._keyName();               // 'CTRL' (keyboard) | 'A' (pad) — the nitro key; E / RB also work
    s.ejectZone = EJECT_ZONE; s.perfectWindow = PERFECT_EJECT;
    s.aimHeld = this.phase === 'aim' && !!this._aimHeld;   // true: RELEASE launches
    s.aimAuto = false; s.aimAutoLeft = null; // (no automatic aim since FIX-STUNTFLOW: the crash barrier replaced it)
    s.perfectNow = this._perfectNow();
    s.holdingEarly = this.phase === 'runup' && this._holdPrev && !this._needRelease && !s.canEject;
    this._hudShownAngle = this.aimAngle; // (launch log: the angle the HUD showed vs the angle launched)
    let lab = null;
    if ((this.phase === 'flight' || this.phase === 'scored') && this.event?.liveLabel && this.ragdoll) { try { lab = this.event.liveLabel(this.R); } catch {} }
    if (!lab && this.event?.label) { try { lab = this.event.label(); } catch {} }
    s.label = lab;
    s.timeLeft = Math.max(0, this.timeLimit - this.elapsed);
    const ranked = this._ranked();
    const useTotal = this.fmt.type !== 'best';
    for (let i = 0; i < ranked.length; i++) {
      const r = ranked[i];
      let o = this._lbPool[i]; if (!o) { o = {}; this._lbPool[i] = o; }
      // `best` = the value the board shows (best shot, or the series total for sum / bowling formats)
      o.name = r.name; o.best = useTotal ? r.total : r.best; o.isLocal = r.isLocal; o.isAI = r.isAI; o.color = r.color; o.attempts = r.shots.length; o.id = r.id;
      o.tb = r.tb.length; o.total = r.total;
    }
    this._lbPool.length = ranked.length;
    s.leaderboard = this._lbPool;
    h.position = row ? ranked.indexOf(row) + 1 : 0;
    h.total = ranked.length;
    h.score = row && row.total !== null ? row.total : 0;
    return h;
  }

  /** Bowling scorecard for the HUD: [{m:'X'|'7 /'|'8 1', t: running total|null}] (rebuilt only when a ball is added). */
  _bowlCard(row) {
    const key = row.shots.length;
    if (this._cardKey === key && this._card) return this._card;
    this._cardKey = key;
    const fr = bowlScores(this.fmt, row.shots);
    this._card = fr.map((f) => ({ m: frameMarks(f), t: f.cum }));
    return this._card;
  }

  dispose() {
    try { this.ghosts?.dispose(); } catch (e) { console.error(e); }
    this.ghosts = null; this._glance = null;
    this._clearPopups();
    this._setSlowmo(1);
    this._restoreCarGroups();
    this._disposeRagdoll();
    try { this._offAttempt?.(); } catch {}
    try { this.barrier?.dispose(); } catch (e) { console.error(e); }
    try { this.obstacles?.dispose(); } catch (e) { console.error(e); }
    if (this._puff) { this.ctx.scene.remove(this._puff.mesh); this._puff = null; }
    this.barrier = null; this.obstacles = null;
    if (this._arc) { this.ctx.scene.remove(this._arc); try { this._arc.dispose?.(); } catch {} this._arc = null; }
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
