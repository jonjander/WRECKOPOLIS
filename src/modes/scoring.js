// THPS-style trick + combo scoring for all driving modes (owned by MODES agent).
//
//   const sk = new ScoreKeeper(mode)        mode: { cars: Map, localCar, elapsed }
//   sk.fixedUpdate(dt)                      after physics (called from mode.postPhysics)
//   sk.onWrecked(car) / sk.bail(car, why)   mode tells the scorer about wrecks / respawns / ejections
//   sk.get(car) -> entry {score, damageDealt, takedowns, wrecks, ...}
//   sk.getCombo(car) -> {name, points, multiplier, total} | null     (HUD)
//   sk.dispose()
//
// Tricks (only computed for cars simulated on this machine, car.isLocal):
//   BIG AIR (airtime), BARREL ROLL / FLIP / 360 (rotation integrated while airborne, awarded on a clean landing),
//   DRIFT (sustained slip angle at speed), NEAR MISS (close pass at speed, emits 'car:nearmiss'), SLAM / T-BONE / ...
//   (hard hit on another car), TAKEDOWN (victim wrecks within 3 s of your hit), DEMOLITION / DESTRUCTION SPREE
//   ('prop:broken'), BLAST RADIUS (things wrecked by an explosion you caused), PINBALL WIZARD (wall hits in a row).
// Multiplier grows with trick variety; a combo banks 2.5 s after the last trick. Crash/wreck/respawn = BAILED!
// Bus events (local player's car only): 'score:trick' {car, name, points, combo, multiplier}, 'score:combo-end' {car, total, bailed?}
import * as THREE from 'three';
import { bus, Subscriptions } from '../core/events.js';

const COMBO_TIMEOUT = 2.5;
const RAD2DEG = 180 / Math.PI;
const _w = new THREE.Vector3(), _qi = new THREE.Quaternion(), _d = new THREE.Vector3(), _hv = new THREE.Vector3(), _hf = new THREE.Vector3();

const PROP_NAMES = {
  mailbox: 'MAILBOX BASEBALL', hydrant: 'HYDRANT HAVOC', fence: 'FENCE FLATTENER', lamp: 'LIGHTS OUT', streetlight: 'LIGHTS OUT',
  barrel: 'BARREL BUSTER', crate: 'CRATE EXPECTATIONS', box: 'CRATE EXPECTATIONS', cone: 'CONE ZONE', bench: 'BENCH PRESS',
  sign: 'SIGN OFF', billboard: 'AD BLOCKER', glass: 'WINDOW SHOPPER', window: 'WINDOW SHOPPER', tire: 'TIRE TOSS', tires: 'TIRE TOSS',
  trash: 'TRASH TALK', bin: 'TRASH TALK', dumpster: 'DUMPSTER DIVE', phonebooth: 'WRONG NUMBER', booth: 'WRONG NUMBER',
  tree: 'LUMBERJACK', palm: 'COCONUT DROP', shack: 'HOME WRECKER', wall: 'WALL BUSTER', pole: 'POLE POSITION', bollard: 'BOLLARD BOWLING',
  hay: 'HAY RIDE', haybale: 'HAY RIDE', car: 'PARKING TICKET', parked: 'PARKING TICKET', cart: 'CLEANUP AISLE 5', pallet: 'PALLET CLEANSER',
};

function upY(q) { return 1 - 2 * (q.x * q.x + q.z * q.z); }

function rollName(n) { return n >= 3 ? `${n}x BARREL ROLL` : n === 2 ? 'DOUBLE BARREL' : 'BARREL ROLL'; }
function flipName(n, back) { const b = back ? 'BACKFLIP' : 'FRONT FLIP'; return n >= 3 ? `${n}x ${b}` : n === 2 ? `DOUBLE ${b}` : b; }
function spinName(deg) {
  if (deg >= 1000) return `${Math.round(deg / 180) * 180} WASHING MACHINE`;
  if (deg >= 860) return '900 TUMBLE DRYER';
  if (deg >= 620) return '720 TORNADO';
  if (deg >= 440) return '540 TWISTER';
  return '360 HELICOPTER';
}
function airName(t) { return t > 3.5 ? 'MOON SHOT' : t > 2.4 ? 'FREQUENT FLYER' : t > 1.6 ? 'HUGE AIR' : 'BIG AIR'; }
function driftName(t) { return t > 7 ? 'SMOKE MACHINE' : t > 4.5 ? 'TIRE SHREDDER' : t > 2.6 ? 'SIDEWAYS SUNDAY' : 'DRIFT'; }

export class ScoreKeeper {
  constructor(mode) {
    this.mode = mode;
    this.entries = new Map();
    this.time = 0;
    this.explosions = [];            // {car, x, y, z, r, time}
    this.propCredit = new WeakMap(); // prop -> {car, time}
    this._step = 0;
    this._combo = { name: '', points: 0, multiplier: 1, total: 0 };
    this.subs = new Subscriptions();
    this.subs.on('car:impact', (e) => this._safe(() => this._onImpact(e)));
    this.subs.on('car:damage', (e) => this._safe(() => this._onDamage(e)));
    this.subs.on('prop:hit', (e) => this._safe(() => this._onPropHit(e)));
    this.subs.on('prop:broken', (e) => this._safe(() => this._onPropBroken(e)));
    this.subs.on('explosion', (e) => this._safe(() => this._onExplosion(e)));
  }

  _safe(fn) { try { fn(); } catch (err) { console.error('[scoring]', err && err.stack || err); } }

  _isOurCar(c) { return !!c && typeof c === 'object' && this.mode.cars.get(c.id) === c; }
  _reports(car) { return car === this.mode.localCar && !this.mode.isAttract; }

  get(car) {
    let e = this.entries.get(car.id);
    if (!e) {
      e = {
        car, score: 0, damageDealt: 0, takedowns: 0, wrecks: 0, bestCombo: 0, tricks: 0,
        comboActive: false, pending: 0, kinds: new Set(), count: 0, multiplier: 1, lastTrickAt: -99, lastName: '', lastPoints: 0,
        trickList: [], trickN: 0, comboName: '', comboNameDirty: false, // collapsed trick names of the running combo ("DEMOLITION x6 + BIG AIR")
        props: 0, spreeLevel: 0, propEmitAt: -99, propAccum: 0,
        airT: 0, groundT: 0, rot: new THREE.Vector3(),
        driftT: 0, driftCool: 0, driftAngleAcc: 0,
        wallHits: [-99, -99, -99, -99], wallIdx: 0, lastWallAt: -99,
        lastHit: null, lastHitAt: -99,
        pairs: new Map(), // other car -> {close, minD, maxRel, contactAt, cooldown}
      };
      this.entries.set(car.id, e);
    }
    return e;
  }

  /** Add a trick to the car's running combo. */
  award(car, name, points, kind) {
    if (!car || (this.mode && this.mode.started === false)) return; // nothing scores before GO (props settling, spawn bumps)
    const e = this.get(car);
    points = Math.max(1, Math.round(points));
    if (!e.comboActive) { e.comboActive = true; e.pending = 0; e.kinds.clear(); e.count = 0; e.props = 0; e.spreeLevel = 0; e.trickN = 0; }
    e.pending += points; e.kinds.add(kind); e.tricks++;
    // collapse repeats: "DEMOLITION + DEMOLITION + ..." -> "DEMOLITION x6"
    let rep = null;
    for (let i = 0; i < e.trickN; i++) if (e.trickList[i].name === name) { rep = e.trickList[i]; break; }
    if (rep) rep.n++;
    else {
      if (e.trickN >= e.trickList.length) e.trickList.push({ name: '', n: 0 });
      rep = e.trickList[e.trickN++]; rep.name = name; rep.n = 1;
    }
    e.comboNameDirty = true;
    e.count += kind === 'demolition' ? 0.25 : 1; // smashing 30 fence planks shouldn't max the multiplier
    e.multiplier = Math.min(12, e.kinds.size + Math.max(0, Math.floor((e.count - e.kinds.size) / 2)));
    e.lastTrickAt = this.time; e.lastName = name; e.lastPoints = points;
    if (car.isLocal) car.addNitro?.(Math.min(0.06, 0.01 + points / 8000));
    // repeats of a trick already in this combo are reported with an empty `name` (+ `trick`/`count`) so the HUD's
    // event list stays "DEMOLITION + BIG AIR" (it ignores nameless tricks) while audio still dings; the live HUD panel
    // shows getCombo().name = "DEMOLITION x6 + BIG AIR".
    if (this._reports(car)) bus.emit('score:trick', { car, name: rep.n > 1 ? '' : name, trick: name, count: rep.n, points, combo: Math.round(e.pending * e.multiplier), multiplier: e.multiplier, comboName: this._comboName(e) });
  }

  /** "DEMOLITION x6 + BIG AIR + DRIFT" (cached; rebuilt only when the combo changes). Shows the last 5 distinct tricks. */
  _comboName(e) {
    if (!e.comboNameDirty) return e.comboName;
    e.comboNameDirty = false;
    let s = '';
    const first = Math.max(0, e.trickN - 5);
    for (let i = first; i < e.trickN; i++) {
      const t = e.trickList[i];
      if (s) s += ' + ';
      s += t.n > 1 ? `${t.name} x${t.n}` : t.name;
    }
    e.comboName = s;
    return s;
  }

  _bank(e) {
    const total = Math.round(e.pending * e.multiplier);
    const comboName = this._comboName(e);
    e.score += total; e.bestCombo = Math.max(e.bestCombo, total);
    e.comboActive = false; e.pending = 0; e.count = 0; e.kinds.clear(); e.multiplier = 1; e.props = 0; e.spreeLevel = 0;
    e.trickN = 0; e.comboNameDirty = true;
    if (this._reports(e.car)) bus.emit('score:combo-end', { car: e.car, total, name: comboName });
  }

  /** Lose the pending combo (crash, wreck, respawn, ejection, bad landing). */
  bail(car, text = 'BAILED!') {
    const e = this.entries.get(car.id); if (!e) return;
    e.airT = 0; e.groundT = 0; e.rot.set(0, 0, 0); e.driftT = 0; e.driftCool = 0; e.driftAngleAcc = 0;
    if (!e.comboActive) return;
    const lost = Math.round(e.pending * e.multiplier);
    e.comboActive = false; e.pending = 0; e.count = 0; e.kinds.clear(); e.multiplier = 1; e.props = 0; e.spreeLevel = 0;
    e.trickN = 0; e.comboNameDirty = true;
    if (this._reports(car)) {
      bus.emit('score:combo-end', { car, total: 0, bailed: true, lost });
      if (lost > 0 && text) bus.emit('ui:message', { text, sub: `-${lost} combo`, style: 'warn', ms: 1400 });
    }
  }

  /** Called by the mode when a car's wrecked flag goes up. Credits the takedown to the last attacker. */
  onWrecked(victim) {
    const v = this.get(victim);
    v.wrecks++;
    let attacker = null, how = 'TAKEDOWN!';
    if (v.lastHit && this.time - v.lastHitAt < 3 && v.lastHit !== victim && this._isOurCar(v.lastHit)) attacker = v.lastHit;
    if (!attacker) {
      const ex = this._explosionNear(victim.position, 1.6);
      if (ex && ex.car !== victim) { attacker = ex.car; how = 'BLAST RADIUS'; }
    }
    if (attacker) {
      const a = this.get(attacker);
      a.takedowns++;
      if (attacker.isLocal) {
        if (how === 'BLAST RADIUS') this.award(attacker, 'BLAST RADIUS', 450, 'blast');
        this.award(attacker, a.takedowns > 1 && this.time - (a._lastTakedownAt ?? -99) < 10 ? 'SCRAP DELIVERY' : 'TAKEDOWN!', 600, 'takedown');
        a._lastTakedownAt = this.time;
      }
    }
    this.bail(victim, null);
  }

  _explosionNear(pos, maxAge) {
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const x = this.explosions[i];
      if (this.time - x.time > maxAge) break;
      const dx = pos.x - x.x, dy = pos.y - x.y, dz = pos.z - x.z;
      if (dx * dx + dy * dy + dz * dz < x.r * x.r * 1.3) return x;
    }
    return null;
  }

  _resolveCar(src, depth = 0) {
    if (!src || typeof src !== 'object' || depth > 3) return null;
    if (this._isOurCar(src)) return src;
    if (src.car) return this._resolveCar(src.car, depth + 1);
    const pc = this.propCredit.get(src);
    if (pc && this.time - pc.time < 6) return pc.car;
    if (src.prop) return this._resolveCar(src.prop, depth + 1);
    return null;
  }

  // ------------------------------------------------------------------ bus handlers
  _onImpact({ car, other, otherKind, relSpeed = 0, normal }) {
    if (!this._isOurCar(car)) return;
    const e = this.get(car);
    if (otherKind === 'car' && this._isOurCar(other)) {
      const pa = this._pair(e, other), now = this.time;
      pa.contactAt = now;
      this._pair(this.get(other), car).contactAt = now;
      if (relSpeed < 7) return;
      if (now - (pa.slamAt ?? -99) < 0.6) return;
      pa.slamAt = now;
      this._pair(this.get(other), car).slamAt = now;
      // who is the attacker? the car whose velocity points more toward the other
      _d.subVectors(other.position, car.position); _d.y = 0;
      const len = _d.length() || 1; _d.multiplyScalar(1 / len);
      const va = car.velocity.dot(_d), vb = -other.velocity.dot(_d);
      const attacker = va >= vb ? car : other, victim = attacker === car ? other : car;
      const ve = this.get(victim);
      ve.lastHit = attacker; ve.lastHitAt = now;
      if (!attacker.isLocal) return;
      // classify the hit by the victim's orientation relative to the hit direction
      _d.subVectors(victim.position, attacker.position); _d.y = 0; _d.normalize();
      _hf.copy(victim.forward); _hf.y = 0; _hf.normalize();
      const along = _hf.dot(_d);
      let name = 'SLAM';
      if (relSpeed > 9) {
        if (Math.abs(along) < 0.45) name = 'T-BONE';
        else if (along > 0.55) name = 'REAR-ENDER';
        else if (along < -0.55) name = 'HEAD-ON HUG';
        else name = 'SIDESWIPE';
      }
      if (relSpeed > 24) name = 'MEGA ' + name;
      this.award(attacker, name, relSpeed * 14, 'slam');
      return;
    }
    if (otherKind === 'static') {
      if (relSpeed > 27) { this.bail(car, 'BAILED!'); return; }
      if (relSpeed < 6 || this.time - e.lastWallAt < 0.35) return;
      e.lastWallAt = this.time;
      e.wallHits[e.wallIdx] = this.time; e.wallIdx = (e.wallIdx + 1) % e.wallHits.length;
      let n = 0; for (const t of e.wallHits) if (this.time - t < 3) n++;
      if (n >= 3) { for (let i = 0; i < e.wallHits.length; i++) e.wallHits[i] = -99; this.award(car, 'PINBALL WIZARD', 300, 'pinball'); }
    }
  }

  _onDamage({ car, amount = 0 }) {
    // damage is authoritative on the victim's owner: count it there (once) and forward it to a remote attacker's owner
    if (!this._isOurCar(car) || !(amount > 0) || !car.isLocal) return;
    const v = this.get(car);
    const a = v.lastHit;
    if (!a || a === car || this.time - v.lastHitAt >= 1.2) return;
    if (a.isLocal) this.get(a).damageDealt += amount;
    else { try { this.mode.ctx?.replicator?.sendEvent?.('mode:dmg', { attackerId: a.id, amount }); } catch {} }
  }

  _onPropHit({ prop, car }) {
    if (prop && typeof prop === 'object' && this._isOurCar(car)) this.propCredit.set(prop, { car, time: this.time });
  }

  _onPropBroken({ prop, car, position, kind, value }) {
    let credited = this._isOurCar(car) ? car : null;
    let blast = false;
    if (!credited && position) { const ex = this._explosionNear(position, 1.5); if (ex) { credited = ex.car; blast = true; } }
    if (!credited && prop && typeof prop === 'object') { const pc = this.propCredit.get(prop); if (pc && this.time - pc.time < 2) credited = pc.car; }
    if (prop && typeof prop === 'object' && credited) this.propCredit.set(prop, { car: credited, time: this.time });
    if (!credited || !credited.isLocal) return;
    const pts = Math.max(20, Math.min(500, Number(value) || 50));
    const e = this.get(credited);
    if (blast) { this.award(credited, 'BLAST RADIUS', pts + 120, 'blast'); return; }
    // throttle callouts for bursts (a fence breaking into 10 planks is one trick)
    if (this.time - e.propEmitAt < 0.2 && e.comboActive) { e.pending += pts; e.lastTrickAt = this.time; e.props++; return; }
    e.propEmitAt = this.time;
    const k = String(kind || '').toLowerCase();
    this.award(credited, PROP_NAMES[k] || 'DEMOLITION', pts, 'demolition');
    e.props++;
    if (e.props >= 12 && e.spreeLevel < 2) { e.spreeLevel = 2; this.award(credited, 'ONE-CAR APOCALYPSE', 700, 'spree'); }
    else if (e.props >= 5 && e.spreeLevel < 1) { e.spreeLevel = 1; this.award(credited, 'DESTRUCTION SPREE', 300, 'spree'); }
  }

  _onExplosion({ position, radius = 8, source }) {
    if (!position) return;
    const car = this._resolveCar(source);
    if (!car) return;
    this.explosions.push({ car, x: position.x, y: position.y, z: position.z, r: Math.max(4, radius), time: this.time });
    if (this.explosions.length > 24) this.explosions.shift();
  }

  _pair(e, other) {
    let p = e.pairs.get(other);
    if (!p) { p = { close: false, minD: 99, maxRel: 0, contactAt: -99, cooldown: -99, slamAt: -99, closeAt: 0 }; e.pairs.set(other, p); }
    return p;
  }

  // ------------------------------------------------------------------ per-step analysis
  fixedUpdate(dt) {
    this.time += dt;
    this._step++;
    const doNear = (this._step % 3) === 0;
    for (const car of this.mode.cars.values()) {
      if (!car.isLocal) continue;
      const e = this.get(car);
      try {
        this._air(car, e, dt);
        this._drift(car, e, dt);
        if (doNear) this._nearMiss(car, e);
      } catch (err) { console.error('[scoring] analyze', err && err.stack || err); }
      if (e.comboActive && this.time - e.lastTrickAt > COMBO_TIMEOUT && e.airT < 0.3 && e.driftT === 0) this._bank(e);
    }
  }

  _air(car, e, dt) {
    if (car.wrecked || car.driverEjected) { e.airT = 0; e.rot.set(0, 0, 0); return; }
    if (car.airborne) {
      e.airT += dt; e.groundT = 0;
      const av = car.body?.angvel?.();
      if (av) {
        _qi.copy(car.quaternion).invert();
        _w.set(av.x, av.y, av.z).applyQuaternion(_qi);
        e.rot.x += _w.x * dt; e.rot.y += _w.y * dt; e.rot.z += _w.z * dt;
      }
      return;
    }
    if (e.airT <= 0) return;
    e.groundT += dt;
    if (e.groundT < 0.12) return;
    const air = e.airT;
    const pitch = Math.abs(e.rot.x) * RAD2DEG, yaw = Math.abs(e.rot.y) * RAD2DEG, roll = Math.abs(e.rot.z) * RAD2DEG;
    const back = e.rot.x < 0;
    e.airT = 0; e.groundT = 0; e.rot.set(0, 0, 0);
    if (air < 0.65) return;
    if (upY(car.quaternion) < 0.45) { this.bail(car, 'BAILED!'); return; }
    this.award(car, airName(air), 80 + air * 160, 'air');
    if (roll > 300) { const n = Math.max(1, Math.round(roll / 360)); this.award(car, rollName(n), 450 * n, 'roll'); }
    if (pitch > 300) { const n = Math.max(1, Math.round(pitch / 360)); this.award(car, flipName(n, back), 550 * n, 'flip'); }
    if (yaw > 300) this.award(car, spinName(yaw), 250 + yaw * 0.8, 'spin');
  }

  _drift(car, e, dt) {
    _hv.copy(car.velocity); _hv.y = 0;
    const sp = _hv.length();
    let drifting = false, ang = 0;
    if (!car.airborne && !car.wrecked && sp > 12) {
      _hf.copy(car.forward); _hf.y = 0;
      const fl = _hf.length();
      if (fl > 0.3) {
        const c = _hv.dot(_hf) / (sp * fl);
        ang = Math.acos(Math.max(-1, Math.min(1, c))) * RAD2DEG;
        drifting = ang > 17 && ang < 115;
      }
    }
    if (drifting) { e.driftT += dt; e.driftCool = 0; e.driftAngleAcc += ang * dt; if (e.driftT > 0.8) e.lastTrickAt = this.time; return; }
    if (e.driftT <= 0) return;
    e.driftCool += dt;
    if (e.driftCool < 0.35) return;
    const t = e.driftT, avgAng = e.driftAngleAcc / Math.max(0.01, t);
    e.driftT = 0; e.driftCool = 0; e.driftAngleAcc = 0;
    if (t < 1.1) return;
    if (upY(car.quaternion) < 0.4) return;
    this.award(car, driftName(t), t * 110 * (0.7 + avgAng / 60), 'drift');
  }

  _nearMiss(car, e) {
    const sp = car.velocity.length();
    for (const other of this.mode.cars.values()) {
      if (other === car) continue;
      const p = this._pair(e, other);
      if (this.mode.isGhost?.(other) || this.mode.isGhost?.(car)) { p.close = false; continue; } // passing through a respawn ghost is no near miss
      const dx = other.position.x - car.position.x, dz = other.position.z - car.position.z, dy = other.position.y - car.position.y;
      if (Math.abs(dy) > 3) { p.close = false; continue; }
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < 4.6) {
        if (!p.close) { p.close = true; p.minD = d; p.maxRel = 0; p.closeAt = this.time; }
        p.minD = Math.min(p.minD, d);
        _d.subVectors(car.velocity, other.velocity);
        p.maxRel = Math.max(p.maxRel, _d.length());
      } else if (p.close && d > 7) {
        p.close = false;
        const clean = p.contactAt < p.closeAt - 0.2;
        if (clean && p.minD < 3.7 && p.maxRel > 13 && sp > 14 && this.time > p.cooldown && !car.wrecked) {
          p.cooldown = this.time + 3;
          const name = p.minD < 2.6 ? 'PAINT SWAP' : 'NEAR MISS';
          this.award(car, name, 120 + p.maxRel * 6, 'nearmiss');
          if (car === this.mode.localCar || other === this.mode.localCar) bus.emit('car:nearmiss', { car, other, distance: p.minD, speed: p.maxRel });
        }
      }
    }
  }

  /** Live combo for the HUD (reused object), or null. */
  getCombo(car) {
    const e = car && this.entries.get(car.id);
    if (!e) return null;
    const c = this._combo;
    if (e.driftT > 0.8 && !e.comboActive) {
      c.name = driftName(e.driftT); c.points = Math.round(e.driftT * 110); c.multiplier = 1; c.total = c.points; c.timeLeft = null; return c;
    }
    if (!e.comboActive) return null;
    const cn = this._comboName(e);
    if (e.driftT > 0.8) {
      const dn = driftName(e.driftT);
      if (e._dLblSrc !== cn || e._dLblName !== dn) { e._dLblSrc = cn; e._dLblName = dn; e._dLbl = cn ? cn + ' + ' + dn : dn; }
      c.name = e._dLbl;
    } else c.name = cn || e.lastName;
    c.points = e.pending; c.multiplier = e.multiplier; c.total = Math.round(e.pending * e.multiplier);
    c.timeLeft = Math.max(0, COMBO_TIMEOUT - (this.time - e.lastTrickAt));
    return c;
  }

  scoreOf(car) { const e = car && this.entries.get(car.id); return e ? e.score : 0; }

  /** Compact snapshot for network sync of cars this machine simulates. */
  snapshot(car) { const e = this.get(car); return { id: car.id, s: e.score, d: Math.round(e.damageDealt * 1000) / 1000, k: e.takedowns, w: e.wrecks }; }
  applySnapshot(snap) {
    const car = snap && this.mode.cars.get(snap.id);
    if (!car || car.isLocal) return;
    const e = this.get(car);
    e.score = snap.s | 0; e.damageDealt = +snap.d || 0; e.takedowns = snap.k | 0; e.wrecks = snap.w | 0;
  }

  dispose() { this.subs.dispose(); this.entries.clear(); this.explosions.length = 0; }
}
