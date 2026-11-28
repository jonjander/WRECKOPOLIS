// Circuit race: laps, checkpoints, positions, wrong-way, DNF timer, results. Owned by MODES agent.
//
// Progress tracking: every car has an unwrapped centerline progress `dist` (laps, 0 = start line) from TrackPath.getClosest
// with a hint (continuity window). Checkpoints are passed in order when `dist` reaches the checkpoint's lap fraction, so
// shortcuts / wide lines / missed gates never break lap counting, and driving backwards never counts.
import * as THREE from 'three';
import { Mode } from './Mode.js';
import { buildTrack } from '../world/Track.js';
import { getTrackDef } from '../world/tracks.js';
import { bus } from '../core/events.js';
import { ScoreKeeper } from './scoring.js';
import { AIDriver } from '../ai/AIDriver.js';

const DNF_TIME = 45;
const wrap01 = (x) => ((x % 1) + 1) % 1;
const wrapHalf = (x) => { x = wrap01(x); return x > 0.5 ? x - 1 : x; };
const ORD = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? 'ST' : n % 10 === 2 && n % 100 !== 12 ? 'ND' : n % 10 === 3 && n % 100 !== 13 ? 'RD' : 'TH');

const PLAYER_DAMAGE_SCALE = 0.55, AI_DAMAGE_SCALE = 1.35;

export class RaceMode extends Mode {
  async load() {
    this.trackDef = getTrackDef(this.def.trackId);
    this.track = await buildTrack(this.trackDef, this.ctx);
    this.laps = Math.max(1, this.def.laps || this.trackDef.laps || 3);
    this._initCheckpoints();
    this.spawnCars(this.track.spawnPoints);
    this.progress = new Map();
    for (const car of this.cars.values()) this.progress.set(car.id, this._newProgress(car));
    this.order = [...this.cars.values()];
    this.cpFirstTime = [];          // global checkpoint index -> elapsed time the leader passed it
    this.firstFinishAt = null;
    this.dnfDeadline = null;
    this.finishOrder = 0;
    // hard cap so an event can never hang (e.g. everybody parked)
    this.timeLimit = this.def.timeLimit || Math.max(240, this.laps * (this.track.path.length / 14) + 120);
    this.scoring = new ScoreKeeper(this);
    this._raceState = { progress: new Map(), leaderProgress: 0 };
    this._reportedOwned = new Set();
    if (this.localCar) this.ctx.cameraRig.setTarget(this.localCar);
    else if (!this.isAttract) this._enterSpectator();
    // player protection: ordinary racing contact must not wreck the local player (AIs keep full damage for the spectacle)
    // ...and the AI field is a bit more fragile than the player so a 3-lap race reliably produces a few wrecks/explosions
    for (const car of this.cars.values()) car.damageTakenScale = car === this.localCar && !this.isAttract ? PLAYER_DAMAGE_SCALE : AI_DAMAGE_SCALE;
    console.log(`[mode] race: track=${this.trackDef.id} laps=${this.laps} checkpoints=${this.nCp} length=${this.track.path.length.toFixed(0)}m`);
  }

  _initCheckpoints() {
    const path = this.track.path;
    let cps = Array.isArray(this.track.checkpoints) && this.track.checkpoints.length >= 2 ? this.track.checkpoints : null;
    if (!cps) {
      cps = [];
      for (let i = 0; i < 8; i++) { const s = path.sample(i / 8); cps.push({ position: s.position.clone(), width: s.width + 4, index: i, t: i / 8 }); }
    }
    const tOf = (cp) => (typeof cp.t === 'number' ? cp.t : path.getClosest(cp.position).t);
    this.t0 = tOf(cps[0]);
    const rel = cps.map((cp) => wrap01(tOf(cp) - this.t0));
    rel[0] = 0;
    // keep strictly increasing (defensive against odd checkpoint data)
    for (let i = 1; i < rel.length; i++) if (rel[i] <= rel[i - 1]) rel[i] = Math.min(0.999, rel[i - 1] + 0.001);
    this.cpRel = rel;
    this.nCp = rel.length;
    this.checkpoints = cps;
  }

  _newProgress(car) {
    const cl = this.track.path.getClosest(car.position);
    return {
      t: cl.t, dist: wrapHalf(cl.t - this.t0), maxDist: -1, cpCount: 0, lap: 0, finished: false, finishTime: null, finishOrder: 0,
      lapStart: 0, lastLap: null, bestLap: null, lastCpTime: 0, lastCpK: -1, wrongT: 0, rightT: 0, wrongWay: false, dnf: false,
    };
  }

  getRaceState() {
    const rs = this._raceState;
    let lead = -1e9;
    for (const [id, pr] of this.progress) { const d = pr.finished ? this.laps + 1 : pr.dist; rs.progress.set(id, d); if (d > lead) lead = d; }
    rs.leaderProgress = lead;
    rs.laps = this.laps;
    return rs;
  }

  getRespawnTransform(car) {
    const pr = this.progress?.get(car.id);
    const t = pr ? pr.t : this.track.path.getClosest(car.position).t;
    return this.track.getRespawn(t);
  }

  onGo() { for (const pr of this.progress.values()) pr.lapStart = 0; }

  postPhysics(dt) {
    super.postPhysics(dt);
    if (!this.progress) return;
    const path = this.track.path;
    for (const car of this.cars.values()) {
      const pr = this.progress.get(car.id);
      if (!pr || pr.finished) continue;
      let cl;
      try { cl = path.getClosest(car.position, pr.t); } catch (e) { continue; }
      const delta = wrapHalf(cl.t - pr.t);
      pr.t = cl.t;
      if (Math.abs(delta) < 0.2) pr.dist += delta;
      if (pr.dist > pr.maxDist) pr.maxDist = pr.dist;
      if (!this.started) continue;
      // checkpoints in order
      let guard = 0;
      while (!pr.finished && guard++ < 4) {
        const k = pr.cpCount;
        const need = Math.floor(k / this.nCp) + this.cpRel[k % this.nCp];
        if (pr.dist < need) break;
        pr.cpCount++;
        this._onCheckpoint(car, pr, k);
      }
      // wrong way: moving backwards along the centerline
      const along = car.velocity.x * cl.tangent.x + car.velocity.z * cl.tangent.z;
      if (along < -4 && !car.wrecked) { pr.wrongT += dt; pr.rightT = 0; } else if (along > 2 || car.wrecked) { pr.rightT += dt; if (pr.rightT > 0.5) pr.wrongT = 0; }
      const ww = pr.wrongT > 1.2;
      if (ww && !pr.wrongWay && car === this.localCar) this.flash('WRONG WAY!', 'Turn it around, hotshot', 'warn', 1800);
      pr.wrongWay = ww;
    }
    if (this.started) {
      this._sortStandings();
      const lc = this.localCar;
      if (lc && this.order[0] === lc && this._leaderWas !== lc && this.elapsed > 8 && !this.progress.get(lc.id).finished && this.time - (this._leadMsgAt ?? -99) > 8) {
        this._leadMsgAt = this.time; this.flash('TAKING THE LEAD!', null, 'small', 1200);
      }
      this._leaderWas = this.order[0];
    }
  }

  _onCheckpoint(car, pr, k) {
    const t = this.elapsed;
    if (this.cpFirstTime[k] === undefined) this.cpFirstTime[k] = t;
    pr.lastCpK = k; pr.lastCpTime = t;
    const idx = k % this.nCp;
    if (idx === 0 && k > 0) {
      pr.lap = k / this.nCp;
      const lapTime = t - pr.lapStart;
      pr.lastLap = lapTime; pr.lapStart = t;
      const best = pr.bestLap === null || lapTime < pr.bestLap;
      if (best) pr.bestLap = lapTime;
      const position = this.positionOf(car);
      bus.emit('race:lap', { car, lap: pr.lap, time: lapTime, position, best });
      if (pr.lap >= this.laps) { this._finish(car, pr); return; }
      if (car === this.localCar) {
        try { this.ctx.audio.play('lap'); } catch {}
        const left = this.laps - pr.lap;
        this.flash(left === 1 ? 'FINAL LAP!' : `LAP ${pr.lap + 1}/${this.laps}`, `${fmtTime(lapTime)}${best && pr.lap > 1 ? '  BEST LAP!' : ''}`, left === 1 ? 'good' : 'small', 1800);
      }
    } else if (k > 0 && car === this.localCar) {
      try { this.ctx.audio.play('checkpoint', { volume: 0.5 }); } catch {}
      bus.emit('race:checkpoint', { car, lap: pr.lap + 1, time: t, position: this.positionOf(car), index: idx });
    }
  }

  _finish(car, pr) {
    const prevFinish = this._lastFinishTime;
    pr.finished = true; pr.finishTime = this.elapsed; pr.finishOrder = ++this.finishOrder;
    this._lastFinishTime = this.elapsed;
    const photo = prevFinish !== undefined && this.elapsed - prevFinish < 0.3;
    if (this.firstFinishAt === null) { this.firstFinishAt = this.elapsed; this.dnfDeadline = this.elapsed + DNF_TIME; }
    this._sortStandings();
    const position = this.positionOf(car);
    bus.emit('race:finish', { car, lap: pr.lap, time: pr.finishTime, position });
    console.log(`[mode] race: ${car.name} finished P${position} in ${pr.finishTime.toFixed(2)}s`);
    if (car === this.localCar) {
      this.localFinished = true;
      try { this.ctx.audio.play('finish'); this.ctx.audio.play(position <= 3 ? 'crowd_cheer' : 'crowd_groan', { volume: 0.7 }); } catch {}
      this.flash(position === 1 ? 'WINNER!' : `${ORD(position)} PLACE`, photo ? 'PHOTO FINISH!' : position === 1 ? 'Champagne & scrap metal for everyone!' : `Time ${fmtTime(pr.finishTime)}`, position <= 3 ? 'good' : 'big', 3500);
      this._enterSpectator();
      // autopilot cruises the car off the line (FlatOut style)
      if (!this.ais.has(car.id) && car.isLocal) {
        try { const ai = new AIDriver(car, { track: this.track, mode: this, skill: 0.4, aggression: 0 }); this.ais.set(car.id, ai); } catch (e) { console.error(e); }
      }
    } else if (car.isLocal && !this._reportedOwned.has(car.id)) {
      this._reportedOwned.add(car.id);
      this.reportOwnedResult(this._resultFor(car));
    }
  }

  _enterSpectator() {
    this.spectating = true;
    this._clearFollow();
    try { this.ctx.cameraRig.setSpectator(true, { cars: this.cars, track: this.track, mode: this }); } catch (e) { console.error(e); }
  }

  _sortStandings() {
    if (!this._cmp) {
      const P = this.progress;
      this._cmp = (a, b) => {
        const pa = P.get(a.id), pb = P.get(b.id);
        if (pa.finished !== pb.finished) return pa.finished ? -1 : 1;
        if (pa.finished) return pa.finishOrder - pb.finishOrder;
        return pb.dist - pa.dist;
      };
    }
    this.order.sort(this._cmp);
  }

  positionOf(car) { return this.order.indexOf(car) + 1; }

  /** Gap (s) behind the leader based on checkpoint split times. */
  gapOf(car, leader) {
    const pr = this.progress.get(car.id);
    if (car === leader) return 0;
    if (pr.finished) { const lp = this.progress.get(leader.id); return lp.finished ? pr.finishTime - lp.finishTime : 0; }
    if (pr.lastCpK < 0) return 0;
    const ref = this.cpFirstTime[pr.lastCpK];
    return ref === undefined ? 0 : Math.max(0, pr.lastCpTime - ref);
  }

  _resultFor(car) {
    const pr = this.progress.get(car.id);
    const sc = this.scoring?.get(car);
    return {
      playerId: car.playerId, rank: this.positionOf(car), time: pr.finished ? pr.finishTime : null, bestLap: pr.bestLap,
      laps: pr.lap, wrecks: this._cs(car).wrecks, takedowns: sc ? sc.takedowns : 0, score: sc ? sc.score : 0, dnf: !pr.finished,
    };
  }

  getLocalResult() {
    if (!this.localCar) return { playerId: this.localId, rank: 99, dnf: true, spectator: true };
    return this._resultFor(this.localCar);
  }

  _deadlinePassed() { return this.elapsed >= this.timeLimit || (this.dnfDeadline !== null && this.elapsed >= this.dnfDeadline); }

  update(dt, alpha) {
    super.update(dt, alpha);
    // every peer (not just the leader) reports a DNF result when the clock runs out
    if (this.progress && this.started && this.localCar && !this.localFinished && !this.isAttract && this._deadlinePassed()) {
      this.localFinished = true;
      const pr = this.progress.get(this.localCar.id); if (pr) pr.dnf = true;
      this.flash('TIME!', 'Did not finish. The scrapyard awaits.', 'warn', 2500);
      this._enterSpectator();
    }
  }

  _playerGone(car) {
    const p = this.ctx.session?.state?.players?.[car.playerId];
    return !!p && p.connected === false && !p.isAI;
  }

  isOver() {
    if (this.isAttract || !this.progress) return false;
    if (!this.started) return false;
    let over = this._deadlinePassed();
    if (!over) {
      over = true;
      for (const car of this.cars.values()) {
        const pr = this.progress.get(car.id);
        if (!pr.finished && !this._playerGone(car)) { over = false; break; }
      }
    }
    if (over && !this._finalized) {
      this._finalized = true;
      this._sortStandings();
      for (const car of this.cars.values()) {
        const pr = this.progress.get(car.id);
        if (!pr.finished) pr.dnf = true;
        if (car.isLocal && car !== this.localCar && !this._reportedOwned.has(car.id)) { this._reportedOwned.add(car.id); this.reportOwnedResult(this._resultFor(car)); }
        // leader: make sure every remote car that never reported (lagging/dropped peer) still gets a result
        else if (!car.isLocal && this.ctx.session?.isLeader && !(this.ctx.session.state?.results || []).some((r) => r && r.playerId === car.playerId)) this.reportOwnedResult(this._resultFor(car));
      }
      console.log(`[mode] race: over (elapsed ${this.elapsed.toFixed(1)}s)`);
    }
    return over;
  }

  getHudState() {
    const h = super.getHudState();
    h.laps = this.laps;
    h.raceTime = this.elapsed;
    h.total = this.cars.size;
    h.dnfTimer = this.dnfDeadline !== null ? Math.max(0, this.dnfDeadline - this.elapsed) : null;
    const c = this.localCar;
    const pr = c && this.progress.get(c.id);
    if (pr) {
      h.lap = Math.min(this.laps, pr.lap + 1);
      h.position = this.positionOf(c);
      h.lapTime = pr.finished ? pr.lastLap : (this.started ? this.elapsed - pr.lapStart : 0);
      h.bestLap = pr.bestLap; h.lastLap = pr.lastLap;
      h.wrongWay = pr.wrongWay && !pr.finished;
    } else {
      h.lap = 0; h.position = 0; h.lapTime = 0; h.bestLap = null; h.lastLap = null; h.wrongWay = false;
    }
    h.standings = this._standingsHud();
    h.minimap = this.getMinimap();
    return h;
  }

  _standingsHud() {
    if (!this._stPool) this._stPool = [];
    const pool = this._stPool;
    const leader = this.order[0];
    const players = this.ctx.session?.state?.players || {};
    for (let i = 0; i < this.order.length; i++) {
      const car = this.order[i];
      let o = pool[i]; if (!o) { o = {}; pool[i] = o; }
      const pr = this.progress.get(car.id);
      const p = players[car.playerId];
      o.id = car.id; o.name = car.name; o.position = i + 1;
      o.gap = Math.max(this.gapOf(car, leader), i > 0 ? pool[i - 1].gap : 0); // monotonic down the order
      o.finished = pr.finished; o.wrecked = !!car.wrecked; o.isLocal = car === this.localCar;
      o.isAI = !!(p && p.isAI); o.disconnected = !!(p && p.connected === false); o.color = car.color;
      o.lap = Math.min(this.laps, pr.lap + 1); o.time = pr.finishTime;
    }
    pool.length = this.order.length;
    return pool;
  }
}

export function fmtTime(t) {
  if (t === null || t === undefined || !isFinite(t)) return '--:--.--';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}
