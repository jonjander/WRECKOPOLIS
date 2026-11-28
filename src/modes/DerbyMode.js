// Demolition derby in an arena (default 'scrapbowl'). Owned by MODES agent.
// 3:00 limit. Wrecked (or ejected) = out -> spectate. Last car standing wins, otherwise most points:
//   points = damage dealt x1000 + takedowns x500 + survival seconds x5 + trick score / 10
import * as THREE from 'three';
import { Mode, quip } from './Mode.js';
import { buildTrack } from '../world/Track.js';
import { getTrackDef } from '../world/tracks.js';
import { bus } from '../core/events.js';
import { ScoreKeeper } from './scoring.js';
import { makeRng } from '../core/rng.js';
import { AIDriver } from '../ai/AIDriver.js';
import { args } from '../core/env.js';

const DERBY_DAMAGE_SCALE = 1.0, DERBY_DAMAGE_END = 1.8, DERBY_BLAST_SCALE = 0.6, DERBY_EJECT_DV_SCALE = 1.5;
const _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0);

export class DerbyMode extends Mode {
  async load() {
    let td = getTrackDef(this.def.trackId || 'scrapbowl');
    if (td.type !== 'arena') td = getTrackDef('scrapbowl');
    this.trackDef = td;
    this.track = await buildTrack(td, this.ctx);
    this.timeLimit = this.def.timeLimit || (args().derbyTime ? parseFloat(args().derbyTime) : 180); // --derbyTime=<s> for tests
    // pacing: constant hits for the full 3 minutes instead of half the field gone in 30 s. Head-ons are the point of a derby,
    // so a frontal smack doesn't throw the driver out (wrecks still eject); barrel chains hurt less than on the street.
    this.ctx.damageScale = DERBY_DAMAGE_SCALE;
    this.ctx.blastDamageScale = DERBY_BLAST_SCALE;
    this.ctx.ejectDvScale = DERBY_EJECT_DV_SCALE;
    this.spawnCars(this.track.spawnPoints);
    this.stats = new Map();
    for (const car of this.cars.values()) this.stats.set(car.id, { survival: 0, outAt: null, outOrder: 0 });
    this.outCount = 0;
    this.endAt = null;
    this.scoring = new ScoreKeeper(this);
    this._lastAliveAnnounce = this.cars.size;
    this._offOut = this.ctx.replicator?.onEvent?.('mode:out', (d) => { const car = d && this.cars.get(d.carId); if (car && !car.isLocal) this._safe(() => this._knockOut(car, d.why || 'wrecked')); }) || null;
    if (this.localCar) this.ctx.cameraRig.setTarget(this.localCar);
    else this._spectate();
    console.log(`[mode] derby: arena=${td.id} cars=${this.cars.size} limit=${this.timeLimit}s`);
  }

  createAI(car, player) {
    const r = makeRng(String(this.def.seed || 1) + ':derby:' + car.id);
    const ai = new AIDriver(car, { track: this.track, mode: this, skill: 0.5 + r.next() * 0.5, aggression: 0.6 + r.next() * 0.4, rng: r });
    ai.behavior = 'derby';
    return ai;
  }

  /** Respawn (flip/out of bounds) at the free spawn point farthest from other cars. Damage is kept. */
  getRespawnTransform(car) {
    const sps = this.track.spawnPoints;
    let best = sps[0], bestD = -1;
    for (const sp of sps) {
      let minD = Infinity;
      for (const o of this.cars.values()) { if (o === car) continue; const d = o.position.distanceToSquared(sp.position); if (d < minD) minD = d; }
      if (minD > bestD) { bestD = minD; best = sp; }
    }
    return { position: _v.copy(best.position).setY(best.position.y + 0.4).clone(), quaternion: best.quaternion };
  }

  alive(car) { const cs = this.carState.get(car.id); return !!cs && !cs.out && !car.wrecked; }
  aliveCount() { let n = 0; for (const c of this.cars.values()) if (this.alive(c)) n++; return n; }

  _knockOut(car, why) {
    const cs = this._cs(car);
    if (cs.out) return;
    cs.out = true; cs.wreckRespawnAt = 0; cs.ejectRespawnAt = 0;
    const st = this.stats.get(car.id);
    st.outAt = this.elapsed; st.outOrder = ++this.outCount;
    if (car.isLocal) { try { this.ctx.replicator?.sendEvent?.('mode:out', { carId: car.id, why }); } catch {} }
    const left = this.aliveCount();
    console.log(`[mode] derby: ${car.name} out (${why}), ${left} left`);
    if (car === this.localCar) {
      this.flash(why === 'ejected' ? 'EJECTED!' : 'WRECKED!', `You're out! ${left} still smashing. ${quip(why === 'ejected' ? 'ejected' : 'wrecked')}`, 'warn', 2600);
      this.setMessage('OUT! Spectating...', 9999);
      try { this.ctx.audio.play('crowd_groan', { volume: 0.7 }); } catch {}
      setTimeout(() => { if (!this._disposed) this._spectate(); }, 2500);
    } else if (this.localCar && left > 1 && left <= 3 && left !== this._lastAliveAnnounce) {
      this.flash(`${left} CARS LEFT`, `${car.name} is scrap`, 'small', 1500);
    }
    this._lastAliveAnnounce = left;
  }

  onCarWrecked(car) { this._cs(car).wrecks++; if (this.started) this._knockOut(car, 'wrecked'); else this._cs(car).wreckRespawnAt = this.time + 0.5; }
  onDriverEjected(car, ragdoll) {
    if (!this.started) return;
    this._knockOut(car, 'ejected');
    if (car === this.localCar && ragdoll) this._followRagdoll(ragdoll);
  }

  _spectate() {
    this.spectating = true;
    this._clearFollow();
    try { this.ctx.cameraRig.setSpectator(true, { cars: this.cars, track: this.track, mode: this }); } catch (e) { console.error(e); }
  }

  pointsOf(car) {
    const e = this.scoring?.get(car);
    const st = this.stats.get(car.id);
    if (!e || !st) return 0;
    return Math.round(e.damageDealt * 1000 + e.takedowns * 500 + Math.floor(st.survival) * 5 + e.score / 10);
  }

  postPhysics(dt) {
    // rising stakes: damage ramps up over the 3 minutes so the survivors keep dropping in the second half
    // spawn protection: no damage before GO and for the first 3 s after it (cars start among junk/barrels)
    if (!this.started || this.elapsed < 3) this.ctx.damageScale = 0;
    else this.ctx.damageScale = DERBY_DAMAGE_SCALE + (DERBY_DAMAGE_END - DERBY_DAMAGE_SCALE) * Math.min(1, this.elapsed / Math.max(30, this.timeLimit));
    super.postPhysics(dt);
    if (!this.started || this.endAt !== null) return;
    for (const car of this.cars.values()) if (this.alive(car)) this.stats.get(car.id).survival += dt;
    const left = this.aliveCount();
    const tl = this.timeLimit - this.elapsed;
    if (tl <= 30 && !this._warned30) { this._warned30 = true; this.flash('30 SECONDS!', 'Make it count', 'warn', 1500); }
    if ((left <= 1 && this.cars.size >= 2) || tl <= 0) {
      this.endAt = this.elapsed + 3;
      const winner = this.ranking()[0];
      if (left <= 1 && winner) {
        this.slowmo(0.35, 1.6);
        this.flash(winner === this.localCar ? 'LAST CAR STANDING!' : `${winner.name.toUpperCase()} WINS!`, 'Demolition complete', 'good', 3000);
        if (winner === this.localCar) try { this.ctx.audio.play('crowd_cheer'); } catch {}
      } else this.flash('TIME!', winner ? `${winner.name} takes it on points` : '', 'big', 3000);
      if (this.localCar && !this._cs(this.localCar).out) this.localFinished = true;
      console.log(`[mode] derby: ending (alive=${left}, t=${this.elapsed.toFixed(1)})`);
    }
  }

  ranking() {
    const lastStanding = this.aliveCount() === 1;
    return [...this.cars.values()].sort((a, b) => {
      if (lastStanding) { const aa = this.alive(a), ab = this.alive(b); if (aa !== ab) return aa ? -1 : 1; }
      return (this.pointsOf(b) - this.pointsOf(a)) || ((this.stats.get(b.id).outOrder || 999) - (this.stats.get(a.id).outOrder || 999));
    });
  }

  _resultFor(car, rank) {
    const e = this.scoring?.get(car); const st = this.stats.get(car.id);
    return {
      playerId: car.playerId, rank, score: this.pointsOf(car), wrecks: this._cs(car).wrecks, takedowns: e ? e.takedowns : 0,
      time: st.outAt ?? this.elapsed, dnf: false, detail: { survived: this.alive(car), damage: e ? Math.round(e.damageDealt * 100) : 0 },
    };
  }

  getLocalResult() {
    if (!this.localCar) return { playerId: this.localId, rank: 99, dnf: true, spectator: true };
    const r = this.ranking();
    return this._resultFor(this.localCar, r.indexOf(this.localCar) + 1);
  }

  update(dt, alpha) {
    super.update(dt, alpha);
    // the local player is done as soon as they are out (results reported early so others don't wait)
    if (this.localCar && !this.localFinished && this._cs(this.localCar).out) this.localFinished = true;
  }

  isOver() {
    if (!this.started) return false;
    const over = (this.endAt !== null && this.elapsed >= this.endAt) || this.elapsed >= this.timeLimit + 5;
    if (over && !this._finalized) {
      this._finalized = true;
      const r = this.ranking();
      r.forEach((car, i) => { if (car.isLocal && car !== this.localCar) this.reportOwnedResult(this._resultFor(car, i + 1)); });
      console.log('[mode] derby: over');
    }
    return over;
  }

  /** Ranking cached for ~0.2 s (HUD polls every frame). */
  rankingCached() {
    if (!this._rank || this.time - this._rankT > 0.2) { this._rank = this.ranking(); this._rankT = this.time; }
    return this._rank;
  }

  getHudState() {
    const h = super.getHudState();
    const c = this.localCar;
    const r = this.rankingCached();
    if (!h.derby) h.derby = { alive: 0, timeLeft: 0, points: 0 };
    h.derby.alive = this.aliveCount();
    h.derby.timeLeft = Math.max(0, this.timeLimit - this.elapsed);
    h.derby.points = c ? this.pointsOf(c) : 0;
    h.derby.total = this.cars.size;
    h.derby.out = c ? this._cs(c).out : true;
    h.position = c ? r.indexOf(c) + 1 : 0;
    h.total = this.cars.size;
    h.raceTime = this.elapsed;
    if (!this._stPool) this._stPool = [];
    const players = this.ctx.session?.state?.players || {};
    for (let i = 0; i < r.length; i++) {
      const car = r[i];
      let o = this._stPool[i]; if (!o) { o = {}; this._stPool[i] = o; }
      const p = players[car.playerId];
      o.id = car.id; o.name = car.name; o.position = i + 1; o.gap = this.pointsOf(car); o.points = o.gap;
      o.finished = false; o.wrecked = !this.alive(car); o.isLocal = car === c; o.isAI = !!(p && p.isAI);
      o.disconnected = !!(p && p.connected === false); o.color = car.color;
    }
    this._stPool.length = r.length;
    h.standings = this._stPool;
    h.minimap = this.getMinimap();
    return h;
  }

  dispose() {
    try { this._offOut?.(); } catch {}
    try { this.ctx.damageScale = undefined; this.ctx.blastDamageScale = undefined; this.ctx.ejectDvScale = undefined; } catch {}
    super.dispose();
  }
}
