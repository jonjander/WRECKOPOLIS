// Spectator / attract-mode auto director (owned by UI/CAMERA agent). Driven by CameraRig.
// "TV broadcast" logic: scores every car for interest (battles, leader, air, crashes, low health), cuts between
// shot types (chase, heli orbit, trackside TV cams, low tracking, fly-by, in-car, crane intro, crash orbit,
// ragdoll follow) every few seconds or on big events, with brief slow-mo on the biggest moments.
import * as THREE from 'three';
import { bus } from '../core/events.js';
import { args } from '../core/env.js';
import { CAM_RAY, UP, clamp, lerp, smoothstep, easeInOut, expK, noise1, objPos, flatForward, flatSpeed, ChaseState, springTo } from './camUtil.js';

const TV_CHASE = { name: 'TV CHASE', dist: 7.4, height: 2.4, lookH: 1.0, fov: 58, speedDist: 2.8, speedFov: 9, yawK: 8, posK: 38, vK: 18 };
const LOW_CHASE = { name: 'LOW CHASE', dist: 5.2, height: 0.95, lookH: 0.85, fov: 62, speedDist: 2.0, speedFov: 10, yawK: 11, posK: 55, vK: 24 };

const LABELS = {
  chase: 'CHASE CAM', lowchase: 'LOW CHASE', heli: 'HELI CAM', trackside: 'TRACKSIDE', tracking: 'TRACKING CAM',
  flyby: 'FLY-BY', bumper: 'BUMPER CAM', hood: 'IN-CAR', crane: 'WRECK-TV LIVE', crash: 'CRASH CAM', ragdoll: 'AIR MAIL CAM',
  boom: 'BOOM CAM',
};

// scratch
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _f = new THREE.Vector3(), _r = new THREE.Vector3();
const _dir = new THREE.Vector3(), _p = new THREE.Vector3();
const ZERO = new THREE.Vector3();
const rand = Math.random;
const pickSign = () => (rand() < 0.5 ? -1 : 1);

export class Director {
  constructor(rig) {
    this.rig = rig;
    this.active = false;
    this.opts = {};
    this.offs = [];
    this.shot = null;
    this.chase = new ChaseState();
    this.mountState = new ChaseState();
    this.list = [];
    this.interest = new Map();
    this.hot = new Map();        // car -> {score, until}
    this.pending = [];
    this.time = 0;
  }

  // ------------------------------------------------------------------ lifecycle
  start(opts) {
    this.stop();
    this.opts = opts || {};
    this.active = true;
    this.time = 0;
    this.lastCut = -99;
    this.lastType = '';
    this.shot = null;
    this.shotCount = 0;
    this.manualTarget = null;
    this.manualUntil = 0;
    this.pending.length = 0;
    this.hot.clear();
    this.interest.clear();
    this._scoreT = 0;
    this._lastListT = -1;
    this._prevTarget = null;
    // every spectate session opens with the broadcast crane over the pack; attract mode gets the full TV intro
    this.attract = !!(this.opts.mode?.def?.attract || this.opts.attract);
    this.intro = true;
    const on = (ev, fn) => this.offs.push(bus.on(ev, (p) => { try { fn(p || {}); } catch (e) { console.error('[director]', ev, e); } }));
    on('car:wrecked', (p) => this._event('wrecked', 4, p.car, null, objPos(p.car)));
    on('car:explode', (p) => this._event('explode', 5, p.car, null, p.position || objPos(p.car)));
    on('explosion', (p) => { if (p.position) this._event('explosion', 4, this._nearestCar(p.position, 18), null, p.position); });
    on('driver:ejected', (p) => { if (p.ragdoll && objPos(p.ragdoll)) this._event('ejected', 6, p.car, p.ragdoll, objPos(p.ragdoll)); });
    on('car:impact', (p) => {
      const rs = +p.relSpeed || 0;
      if (rs < 13 || !p.car) return;
      this._heat(p.car, Math.min(6, rs / 4), 4);
      if (p.other && p.other.position) this._heat(p.other, Math.min(4, rs / 5), 3);
      if (rs > 24) this._event('impact', 3, p.car, null, p.point || objPos(p.car));
    });
    on('car:land', (p) => { if (p.car && (p.airTime || 0) > 0.9) this._heat(p.car, 3, 2); });
    on('race:finish', (p) => { if (p.car) this._heat(p.car, 5, 3); });
  }

  stop() {
    for (const off of this.offs) try { off(); } catch {}
    this.offs.length = 0;
    this.active = false;
    this.shot = null;
    this.list.length = 0;
    this.pending.length = 0;
    this.hot.clear();
    this.interest.clear();
    this.chase.reset(); this.mountState.reset();
  }

  // ------------------------------------------------------------------ car bookkeeping
  _refreshList() {
    const src = this.opts.cars;
    const L = this.list; L.length = 0;
    if (!src) return;
    const it = typeof src.values === 'function' ? src.values() : src;
    for (const c of it) if (c && objPos(c) && !c.disposed && !c.spectator) L.push(c);
  }

  _valid(car) { return !!(car && objPos(car) && this.list.includes(car)); }

  _nearestCar(pos, maxD = Infinity) {
    let best = null, bd = maxD * maxD;
    for (const c of this.list) { const d = objPos(c).distanceToSquared(pos); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  _heat(car, score, secs) {
    const h = this.hot.get(car);
    const until = this.time + secs;
    if (!h) this.hot.set(car, { score, until });
    else { h.score = Math.max(h.score * (h.until > this.time ? 1 : 0), score); h.until = Math.max(h.until, until); }
  }

  _event(type, pri, car, ragdoll, position) {
    if (!this.active) return;
    if (car) this._heat(car, pri * 1.5, 6);
    if (this.pending.length > 8) this.pending.shift();
    this.pending.push({ type, pri, car: car || null, ragdoll: ragdoll || null, position: position ? new THREE.Vector3(position.x, position.y, position.z) : null, time: this.time });
  }

  _standingsOrder() {
    const m = this.opts.mode;
    if (!m || typeof m.standings !== 'function') return null;
    try {
      const st = m.standings();
      if (!Array.isArray(st)) return null;
      const out = [];
      for (const s of st) { const c = s && (s.car || (s.id && this.opts.cars?.get?.(s.id))); if (c) out.push(c); }
      return out.length ? out : null;
    } catch { return null; }
  }

  _score() {
    const L = this.list, I = this.interest;
    I.clear();
    const order = this._standingsOrder();
    const leader = order ? order[0] : null;
    const local = this.rig.g?.mode?.localCar || null;
    for (let i = 0; i < L.length; i++) {
      const c = L[i], p = objPos(c);
      const spd = flatSpeed(c);
      let s = 1 + Math.min(1.5, spd / 30);
      if (c === leader) s += 1.6;
      if (order) { const idx = order.indexOf(c); if (idx >= 0 && idx < 3) s += 0.6 * (3 - idx) / 3; }
      if (c.airborne && !c.wrecked) s += 3.5;
      const hp = Number.isFinite(c.health) ? c.health : 1;
      if (c.wrecked) s -= 1.5; else if (hp < 0.3) s += 1.2;
      if (c.driverEjected) s -= 1.5; // driverless husk (the ragdoll gets its own shot via the ejection event)
      if (c.nitroActive) s += 0.6;
      // battles: nearby fast cars
      let best = Infinity;
      for (let j = 0; j < L.length; j++) { if (j === i) continue; const d = objPos(L[j]).distanceToSquared(p); if (d < best) best = d; }
      best = Math.sqrt(best);
      if (best < 12 && spd > 8) s += 3 * (1 - best / 12);
      const h = this.hot.get(c);
      if (h && h.until > this.time) s += h.score;
      if (c === local) s += 0.4;
      I.set(c, Math.max(0.05, s));
      // parked / stuck / turtled cars are boring (unless something just happened to them)
      if (spd < 2.5 && !c.airborne && !(h && h.until > this.time)) I.set(c, Math.max(0.05, s * (this._upright(c) ? 0.3 : 0.08)));
    }
    for (const [c, h] of this.hot) if (h.until < this.time) this.hot.delete(c);
  }

  _pickTarget() {
    if (this.manualTarget && this.time < this.manualUntil && this._valid(this.manualTarget)) return this.manualTarget;
    this.manualTarget = null;
    const L = this.list;
    if (!L.length) return null;
    const cur = this.shot?.car || null;
    // weighted pick among the top candidates; discourage staying on the same car forever
    const cands = L.map((c) => ({ c, s: (this.interest.get(c) || 0.5) * (c === cur ? 0.55 : 1) }))
      .sort((x, y) => y.s - x.s).slice(0, 4);
    let tot = 0; for (const x of cands) tot += x.s * x.s;
    let r = rand() * tot;
    for (const x of cands) { r -= x.s * x.s; if (r <= 0) return x.c; }
    return cands[0].c;
  }

  _crowded(car, r) {
    const p = objPos(car); let n = 0;
    for (const c of this.list) if (c !== car && objPos(c).distanceToSquared(p) < r * r) n++;
    return n;
  }

  _upright(c) {
    const q = c.quaternion; if (!q) return true;
    // y component of the car's local up vector
    return 1 - 2 * (q.x * q.x + q.z * q.z) > 0.4;
  }

  _pickType(car) {
    if (this._forceType === undefined) { try { this._forceType = args().camShot ? String(args().camShot) : null; } catch { this._forceType = null; } }
    if (this._forceType) return this._forceType;
    const w = { chase: 3, lowchase: 1.2, heli: 2.2, trackside: 0, tracking: 1.5, flyby: 1.6, bumper: 0, hood: 0 };
    const path = this.opts.track?.path;
    if (path && typeof path.sample === 'function' && typeof path.getClosest === 'function') w.trackside = 3.2;
    const spd = flatSpeed(car);
    if (spd > 12 && !car.airborne && !car.wrecked) { w.bumper = 0.7; w.hood = 0.5; }
    if (spd < 10) { w.flyby = 0; w.tracking = 0; w.lowchase = 0; w.trackside *= spd < 3 ? 0 : 0.2; w.heli += 1.5; }
    if (this._crowded(car, 7) >= 2) { w.tracking = 0; w.lowchase *= 0.3; w.bumper = 0; w.flyby *= 0.5; w.heli += 1; }
    if (car.airborne) { w.heli += 2; w.trackside += 1; }
    const battle = (this.interest.get(car) || 0) > 4;
    if (battle) { w.chase += 1.5; w.tracking += 1; w.lowchase += 0.8; }
    if (this.manualTarget) { w.chase += 3; w.flyby *= 0.5; }
    if (w[this.lastType] !== undefined) w[this.lastType] *= 0.15;
    let tot = 0; for (const k in w) tot += w[k];
    let r = rand() * tot;
    for (const k in w) { r -= w[k]; if (r <= 0) return k; }
    return 'chase';
  }

  // ------------------------------------------------------------------ manual control
  manualStep(dir) {
    if (!this.active) return;
    this._refreshList();
    const order = this._standingsOrder() || this.list;
    const L = order.filter((c) => this.list.includes(c));
    if (!L.length) return;
    const cur = this.shot?.car || this.rig.spectateTarget;
    let i = L.indexOf(cur);
    i = i < 0 ? 0 : (i + dir + L.length) % L.length;
    this.manualTarget = L[i];
    this.manualUntil = this.time + 10;
    this._startShot(rand() < 0.75 ? 'chase' : 'lowchase', L[i]);
  }

  // ------------------------------------------------------------------ shots
  _startShot(type, car, ev = null) {
    const s = {
      type, car, ev, age: 0, dur: 6, label: LABELS[type] || 'CAM',
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), look: new THREE.Vector3(), center: new THREE.Vector3(),
      fov: 55, occl: Infinity, init: false,
    };
    this.shot = s;
    this.lastCut = this.time;
    this.lastType = type;
    this.shotCount++;
    const ok = this._initShot(s);
    if (!ok) { if (type !== 'chase' && car) return this._startShot('chase', car, null); this.shot = null; return null; }
    const rig = this.rig;
    rig.shotLabel = s.label;
    rig.shotSerial++;
    rig.spectateTarget = car || null;
    try { bus.emit('camera:shot', { label: s.label, target: car || null, type }); } catch {}
    if (this._debug === undefined) { try { this._debug = !!args().camDebug; } catch { this._debug = false; } }
    if (this._debug) console.log(`[director] t=${this.time.toFixed(1)} cut -> ${s.label} (${type}) target=${car?.name || "-"} spd=${car ? flatSpeed(car).toFixed(1) : 0}`);
    return s;
  }

  _initShot(s) {
    const car = s.car;
    const cp = car ? objPos(car) : (s.ev?.position || null);
    if (!cp) return false;
    s.look.copy(cp);
    switch (s.type) {
      case 'chase': s.dur = (this.attract ? 4.5 : 5) + rand() * 2.5; this.chase.reset(); return true;
      case 'lowchase': s.dur = 3.5 + rand() * 2.5; this.chase.reset(); return true;
      case 'bumper': case 'hood': s.dur = 3.5 + rand() * 1.5; this.mountState.reset(); return true;
      case 'heli': {
        s.dur = 5 + rand() * 2.5;
        s.ang = rand() * Math.PI * 2; s.angVel = pickSign() * (0.14 + rand() * 0.14);
        s.r = 17 + rand() * 9; s.h = 8 + rand() * 7;
        s.center.copy(cp);
        return true;
      }
      case 'tracking': {
        s.dur = 4 + rand() * 2;
        s.side = this._openSide(car, cp); s.long0 = -3.5 - rand() * 2; s.long1 = 1.5 + rand() * 2.5;
        s.lat = 4.0 + rand() * 1.5; s.h = 0.6 + rand() * 0.6;
        s.init = false;
        return true;
      }
      case 'trackside': return this._initTrackside(s, cp);
      case 'flyby': return this._initFlyby(s, cp);
      case 'crane': {
        s.dur = 7.5; s.ang = rand() * Math.PI * 2; s.label = LABELS.crane;
        this._centroid(s.center);
        return true;
      }
      case 'crash': case 'boom': {
        s.dur = s.type === 'boom' ? 3.6 : 3.8;
        s.center.copy(s.ev?.position || cp);
        s.ang = rand() * Math.PI * 2; s.angVel = pickSign() * 0.32;
        s.r = s.type === 'boom' ? 24 : 11 + rand() * 3; s.h = s.type === 'boom' ? 9 : 3.8 + rand() * 1.5;
        // pick the orbit start angle with a clear view (city blocks would otherwise pull the lens into the fireball/smoke)
        if (this.rig.getPhysics()) {
          _c.copy(s.center); _c.y += 1.2;
          let bestA = s.ang, bestClear = -1;
          for (let k = 0; k < 8; k++) {
            const a = s.ang + k * Math.PI / 4;
            let clear = 0;
            for (let m = -1; m <= 1; m++) { // the arc it will sweep must be clear too
              const aa = a + m * s.angVel * 1.5;
              _a.set(s.center.x + Math.sin(aa) * s.r, s.center.y + s.h, s.center.z + Math.cos(aa) * s.r);
              if (this._los(_a, _c, 0)) clear++;
            }
            if (clear > bestClear) { bestClear = clear; bestA = a; if (clear === 3) break; }
          }
          s.ang = bestA;
          if (bestClear < 3) s.angVel *= 0.25; // tight street: hold the clear angle instead of sweeping into a wall
        }
        return true;
      }
      case 'ragdoll': {
        const rag = s.ev?.ragdoll; const rp = objPos(rag);
        if (!rp) return false;
        s.rag = rag; s.dur = 4.2;
        const v = rag.velocity && Number.isFinite(rag.velocity.x) ? rag.velocity : (car?.velocity || ZERO);
        _dir.set(v.x, 0, v.z);
        if (_dir.lengthSq() < 0.5) { if (car) flatForward(car, _dir); else _dir.set(0, 0, 1); }
        _dir.normalize();
        const side = pickSign();
        s.offset = new THREE.Vector3(-_dir.x * 7 + -_dir.z * side * 5, 2.6, -_dir.z * 7 + _dir.x * side * 5);
        s.pos.copy(rp).add(s.offset);
        s.look.copy(rp);
        return true;
      }
    }
    return false;
  }

  /** Which side of the car (+1 = car's right) has more room: towards the track centerline. */
  _openSide(car, cp) {
    const path = this.opts.track?.path;
    if (!path || typeof path.getClosest !== 'function') return pickSign();
    try {
      const cl = path.getClosest(cp);
      flatForward(car, _f); _r.set(-_f.z, 0, _f.x);
      _a.subVectors(cl.position, cp); _a.y = 0;
      if (_a.lengthSq() < 1.0) return pickSign();
      return _a.dot(_r) >= 0 ? 1 : -1;
    } catch { return pickSign(); }
  }

  _travelSign(path, car, t) {
    const smp = path.sample(t);
    const v = car.velocity && Number.isFinite(car.velocity.x) && (car.velocity.x * car.velocity.x + car.velocity.z * car.velocity.z) > 4 ? car.velocity : (flatForward(car, _f), _f);
    return (v.x * smp.tangent.x + v.z * smp.tangent.z) >= 0 ? 1 : -1;
  }

  _initTrackside(s, cp) {
    const path = this.opts.track?.path, car = s.car;
    if (!path || !car) return false;
    let cl;
    try { cl = path.getClosest(cp); } catch { return false; }
    if (!cl || !Number.isFinite(cl.t)) return false;
    const len = Math.max(50, path.length || 500);
    const sign = this._travelSign(path, car, cl.t);
    const spd = flatSpeed(car);
    const ahead = clamp(40 + spd * 1.1 + rand() * 20, 35, 110);
    const tA = cl.t + sign * ahead / len;
    const smp = path.sample(tA);
    const w = smp.width || 14;
    // approach point (half way) used for the line-of-sight test
    const sApp = path.sample(cl.t + sign * ahead * 0.45 / len);
    const side0 = pickSign();
    // TV camera towers: just behind the barrier, high enough to see the whole road surface over it
    const candidates = [
      [side0, w * 0.5 + 3.5, 5.5], [-side0, w * 0.5 + 3.5, 5.5], [side0, w * 0.5 + 6, 7.5], [-side0, w * 0.5 + 6, 7.5],
      [side0, w * 0.5 + 9, 10], [-side0, w * 0.5 + 9, 10], [side0, w * 0.5 - 1.2, 3.0], [-side0, w * 0.5 - 1.2, 3.0],
    ];
    let chosen = null;
    for (const [side, off, h] of candidates) {
      _a.copy(smp.position).addScaledVector(smp.right, side * off); _a.y = smp.position.y + h;
      this.rig.groundClamp(_a, 1.2, smp.position.y + 1.5);
      // the near road edge (most likely hidden by the barrier) must be visible at wheel height, here and on the approach
      _p.copy(smp.position).addScaledVector(smp.right, side * (w * 0.5 - 1.5));
      if (!this._los(_a, _p, 0.35)) continue;
      _p.copy(sApp.position).addScaledVector(sApp.right, side * (w * 0.5 - 1.5));
      if (!this._los(_a, _p, 0.35) || !this._los(_a, sApp.position, 0.5)) continue;
      chosen = { side, off, h }; s.pos.copy(_a); break;
    }
    if (!chosen) {
      if (this.rig.getPhysics()) return false; // every spot blocked
      s.pos.copy(smp.position).addScaledVector(smp.right, side0 * (w * 0.5 + 6)); s.pos.y = smp.position.y + 4;
    }
    s.camNo = 1 + Math.floor((((tA % 1) + 1) % 1) * 16);
    s.label = `TRACKSIDE ${s.camNo}`;
    s.travel = new THREE.Vector3(smp.tangent.x * sign, 0, smp.tangent.z * sign).normalize();
    s.dur = 9;
    s.look.copy(cp); s.look.y += 0.7;
    s.fov = 30;
    s.passed = false;
    s.seed = rand() * 100;
    return true;
  }

  _initFlyby(s, cp) {
    const car = s.car;
    if (!car) return false;
    const spd = flatSpeed(car);
    const path = this.opts.track?.path;
    const ahead = clamp(spd * 2.0, 16, 70);
    let placed = false;
    if (path && typeof path.getClosest === 'function') {
      try {
        const cl = path.getClosest(cp);
        const len = Math.max(50, path.length || 500);
        const sign = this._travelSign(path, car, cl.t);
        const smp = path.sample(cl.t + sign * ahead / len);
        const w = smp.width || 14;
        const side = pickSign();
        s.pos.copy(smp.position).addScaledVector(smp.right, side * (w * 0.5 - 0.6));
        s.pos.y = smp.position.y + 0.75 + rand() * 0.6;
        s.travel = new THREE.Vector3(smp.tangent.x * sign, 0, smp.tangent.z * sign).normalize();
        placed = true;
      } catch { placed = false; }
    }
    if (!placed) {
      const v = car.velocity && Number.isFinite(car.velocity.x) && spd > 3 ? _dir.set(car.velocity.x, 0, car.velocity.z).normalize() : (flatForward(car, _dir), _dir);
      _r.set(-v.z, 0, v.x);
      s.pos.copy(cp).addScaledVector(v, ahead).addScaledVector(_r, pickSign() * 4);
      s.pos.y = cp.y + 0.9;
      s.travel = v.clone();
    }
    this.rig.groundClamp(s.pos, 0.5, cp.y);
    if (this.rig.getPhysics() && !this._los(s.pos, cp, 0.8)) {
      // blocked: try the middle of the road instead (cars will whoosh right past/over the lens)
      return false;
    }
    s.dur = 4.5;
    s.look.copy(cp);
    s.passed = false;
    s.fov = clamp(2 * Math.atan(4.0 / Math.max(1, s.pos.distanceTo(cp))) * 180 / Math.PI, 20, 66);
    return true;
  }

  /** Line of sight from a to b (+ yOff on b) against static geometry. True when no physics (can't tell). */
  _los(a, b, yOff = 0) {
    if (!this.rig.getPhysics()) return true;
    _c.copy(b); _c.y += yOff;
    _b.subVectors(_c, a);
    const L = _b.length();
    if (L < 0.1) return true;
    _b.multiplyScalar(1 / L);
    // raw ray: a hit at toi 0 means the camera point itself is INSIDE a building/wall collider -> blocked
    // (the rig's ray() treats toi 0 as "no hit", which let trackside towers spawn inside downtown buildings)
    let toi = -1;
    try { const h = this.rig.getPhysics().raycast(a, _b, L, CAM_RAY); if (h) toi = h.toi; } catch { toi = this.rig.ray(a, _b, L); }
    return toi < 0 || toi > L - 1.0;
  }

  _centroid(out) {
    const L = this.list;
    out.set(0, 0, 0);
    if (!L.length) return out;
    // the pack = cars near the leader (ignore stragglers on the other side of the map)
    const order = this._standingsOrder();
    const ref = order && order[0] ? objPos(order[0]) : objPos(L[0]);
    let n = 0;
    for (const c of L) { const p = objPos(c); if (p.distanceToSquared(ref) < 60 * 60) { out.add(p); n++; } }
    if (n) out.multiplyScalar(1 / n); else out.copy(ref);
    return out;
  }

  _avgVel(out) {
    out.set(0, 0, 0); let n = 0;
    for (const c of this.list) if (c.velocity && Number.isFinite(c.velocity.x)) { out.add(c.velocity); n++; }
    if (n) out.multiplyScalar(1 / n);
    return out;
  }

  // ------------------------------------------------------------------ per frame
  /** @returns {boolean} true if the director produced a camera pose this frame (rig.out filled). */
  update(dt, sdt) {
    if (!this.active) return false;
    this.time += dt;
    if (this.time - this._lastListT > 0.5 || !this.list.length) { this._refreshList(); this._lastListT = this.time; }
    if (!this.list.length) return false;
    this._scoreT -= dt;
    if (this._scoreT <= 0) { this._scoreT = 0.5; try { this._score(); } catch (e) { console.error('[director] score failed', e); } }

    // debug: --camTestEvents fires a fake explosion at a random car every ~7 s (tests crash cams + slow-mo)
    if (this._testEv === undefined) { try { this._testEv = !!args().camTestEvents; } catch { this._testEv = false; } this._testT = 9; }
    if (this._testEv && (this._testT -= dt) <= 0) {
      this._testT = 7;
      const c = this.list[Math.floor(rand() * this.list.length)];
      this._testN = (this._testN || 0) + 1;
      if (c && this._testN % 2 === 1) { const p = objPos(c); console.log('[director] test explosion at', c.name); bus.emit('explosion', { position: new THREE.Vector3(p.x, p.y, p.z), radius: 8, force: 1, source: 'camTest' }); bus.emit('camera:shake', { intensity: 0.8, duration: 0.8 }); }
      else if (c) {
        // fake ballistic "ragdoll" launched out of the car (exercises the AIR MAIL cam)
        const p0 = objPos(c).clone(); p0.y += 1.2; flatForward(c, _f);
        const v0 = new THREE.Vector3(_f.x * 18, 11, _f.z * 18), t0 = this.time, self = this, pos = new THREE.Vector3();
        const rag = { velocity: v0, restTime: 0, get position() { const t = Math.min(self.time - t0, 2.2); return pos.copy(p0).addScaledVector(v0, t).setY(Math.max(p0.y - 1, p0.y + v0.y * t - 0.5 * 12.3 * t * t)); } };
        console.log('[director] test ejection from', c.name);
        bus.emit('driver:ejected', { car: c, ragdoll: rag, velocity: v0 });
      }
    }

    // event cuts
    if (this.pending.length) { try { this._processEvents(); } catch (e) { console.error('[director] event cut failed', e); this.pending.length = 0; } }

    let s = this.shot;
    if (s && s.car && !this._valid(s.car) && s.type !== 'ragdoll' && s.type !== 'boom') s = this.shot = null;
    if (!s) {
      if (this.intro && this.shotCount === 0) s = this._startShot('crane', this._pickTarget() || this.list[0]);
      else { const car = this._pickTarget(); if (!car) return false; s = this._startShot(this._pickType(car), car); }
      if (!s) return false;
    }
    s.age += dt;
    let alive = true;
    try { alive = this._runShot(s, dt, sdt); } catch (e) { console.error('[director] shot failed', s.type, e); alive = false; }
    if (!alive || s.age > s.dur) {
      // chain: next shot (normally a new target); after an event, stay with the victim a bit
      const victim = s.ev && s.car && this._valid(s.car) ? s.car : null;
      const car = victim && rand() < 0.5 ? victim : this._pickTarget();
      s = car ? this._startShot(this._pickType(car), car) : null;
      if (!s) return alive;
      s.age += dt;
      try { this._runShot(s, dt, sdt); } catch {}
    }
    return true;
  }

  _processEvents() {
    // pick the highest priority recent event
    // events stay pending for a moment so a cut that just happened doesn't swallow them
    const P = this.pending;
    for (let i = P.length - 1; i >= 0; i--) if (this.time - P[i].time > 1.6) P.splice(i, 1);
    let best = null;
    for (const e of P) if (!best || e.pri > best.pri) best = e;
    if (!best) return;
    const s = this.shot;
    if (this.manualTarget && this.time < this.manualUntil && best.car !== this.manualTarget) { P.length = 0; return; }
    const since = this.time - this.lastCut;
    if (since < (best.pri >= 5 ? 0.6 : 1.0)) return;
    if (s && s.ev && s.ev.pri >= best.pri && s.age < 2.8) return;
    if (this.intro && this.shotCount <= 1 && s?.type === 'crane' && s.age < 3 && best.pri < 5) return;
    // routine big hits only steal the shot now and then (derbies are one long series of big hits)
    if (best.pri <= 3 && (this.time - (this.lastEventCut ?? -99) < 8 || (s && s.age < 2))) { if (this.time - best.time > 1) P.length = 0; return; }
    P.length = 0;
    this.lastEventCut = this.time;
    let type = 'crash';
    if (best.type === 'ejected') type = 'ragdoll';
    else if ((best.type === 'explosion' || best.type === 'explode') && !best.car) type = 'boom';
    const car = best.car && this._valid(best.car) ? best.car : (best.position ? this._nearestCar(best.position, 25) : null);
    if (!car && !best.position) return;
    const shot = this._startShot(type, car, best);
    if (shot && shot.type !== 'chase' && best.pri >= 4) this.rig.requestSlowmo(best.pri >= 5 ? 1.3 : 1.1, 0.33);
  }

  _runShot(s, dt, sdt) {
    const rig = this.rig, out = rig.out, car = s.car;
    const cp = car ? objPos(car) : null;
    out.roll = 0; out.shakeScale = 1;
    switch (s.type) {
      case 'chase': case 'lowchase': {
        rig.computeChase(car, dt, s.type === 'chase' ? TV_CHASE : LOW_CHASE, this.chase, false, car.nitroActive ? 0.8 : 0);
        // squeezed against a wall: cut away (low chase quickly, normal chase after a moment)
        const lim = s.type === 'chase' ? 3.2 : 3.8;
        s._tight = this.chase.occl < lim ? (s._tight || 0) + dt : 0;
        if (s._tight > (s.type === 'chase' ? 1.2 : 0.3) && s.age > 0.5) return false;
        return true;
      }
      case 'bumper': case 'hood':
        if (car.wrecked) return false;
        rig.computeMount(car, s.type, dt, this.mountState, false, car.nitroActive ? 0.8 : 0, s.type === 'hood' ? 72 : 76, 10);
        return true;
      case 'heli': {
        const v = car.velocity && Number.isFinite(car.velocity.x) ? car.velocity : ZERO;
        _a.copy(cp).addScaledVector(v, 0.55);
        s.center.lerp(_a, expK(3, dt));
        s.ang += s.angVel * sdt;
        out.pos.set(s.center.x + Math.sin(s.ang) * s.r, s.center.y + s.h, s.center.z + Math.cos(s.ang) * s.r);
        _b.copy(cp); _b.y += 0.6;
        s.look.lerp(_b, expK(7, dt));
        _c.copy(cp); _c.y += 1.5;
        rig.occlude(_c, out.pos, s, dt, 4);
        rig.groundClamp(out.pos, 2.0, cp.y + 2);
        out.look.copy(s.look);
        out.fov = lerp(48, 40, smoothstep(s.age / s.dur));
        return true;
      }
      case 'tracking': {
        flatForward(car, _f);
        _r.set(-_f.z, 0, _f.x);
        const p = smoothstep(s.age / s.dur);
        const lon = lerp(s.long0, s.long1, p);
        _a.copy(cp).addScaledVector(_r, s.lat * s.side).addScaledVector(_f, lon); _a.y += s.h;
        const v = car.velocity && Number.isFinite(car.velocity.x) ? car.velocity : ZERO;
        if (!s.init) { s.pos.copy(_a); s.vel.copy(v); s.init = true; }
        else springTo(s.pos, s.vel, _a, v, 30, 20, dt);
        out.pos.copy(s.pos);
        _c.copy(cp); _c.y += 0.8;
        rig.occlude(_c, out.pos, s, dt, 1.5);
        rig.groundClamp(out.pos, 0.35, cp.y - 0.1);
        rig.carLift(out.pos, this.list, car, s, dt);
        // squeezed against a wall: this shot doesn't work here
        s._tight = s.occl < 2.6 ? (s._tight || 0) + dt : 0;
        if (s._tight > 0.35) return false;
        _b.copy(cp).addScaledVector(_f, 1.2); _b.y += 0.45;
        s.look.lerp(_b, expK(12, dt));
        out.look.copy(s.look);
        out.fov = 50;
        out.roll = noise1(this.time * 0.8, 2) * 0.012;
        return true;
      }
      case 'trackside': case 'flyby': {
        out.pos.copy(s.pos);
        // handheld wobble on long lenses
        if (s.type === 'trackside') { out.pos.x += noise1(this.time * 0.9, s.seed) * 0.05; out.pos.y += noise1(this.time * 0.7, s.seed + 3) * 0.04; }
        rig.carLift(out.pos, this.list, null, s, dt);
        _b.copy(cp); _b.y += 0.65;
        s.look.lerp(_b, expK(s.type === 'flyby' ? 18 : 9, dt));
        out.look.copy(s.look);
        const d = out.pos.distanceTo(cp);
        _a.subVectors(cp, s.pos); _a.y = 0;
        const along = _a.dot(s.travel);
        if (along > 0) s.passed = true;
        if (s.type === 'trackside') {
          // TV zoom: keep the car at a roughly constant screen size, widen as it comes close
          const target = clamp(2 * Math.atan(5.5 / Math.max(1, d)) * 180 / Math.PI, 13, 58);
          // widen fast (a car closing at 150 km/h used to fill the whole telephoto frame), zoom in slowly
          s.fov += (target - s.fov) * expK(target > s.fov ? 7 : 2.2, dt);
          out.fov = s.fov;
          if (s.passed && (along > 30 || d > 70)) return false;
          if (!s.passed && d > 160 && s.age > 3) return false; // car went elsewhere
          s._slow = flatSpeed(car) < 3 ? (s._slow || 0) + dt : 0;
          if (!s.passed && s._slow > 1.5) return false;        // car stopped short of the camera
        } else {
          // starts zoomed on the approaching car, snaps wide as it whooshes past the lens
          const target = clamp(2 * Math.atan(4.0 / Math.max(1, d)) * 180 / Math.PI, 20, 66);
          s.fov += (target - s.fov) * expK(s.passed ? 6 : 3, dt);
          out.fov = s.fov;
          if (s.passed && along > 18 && s.age > 1.2) return false;
          if (!s.passed && s.age > 3.5) return false;
        }
        if (!this._losCheck(s, cp, dt)) return false;
        return true;
      }
      case 'crane': {
        _c.set(0, 0, 0);
        this._centroid(_a);
        this._avgVel(_b);
        _a.addScaledVector(_b, 0.4);
        if (!s.init) { s.center.copy(_a); s.init = true; }
        s.center.lerp(_a, expK(2, dt));
        const p = easeInOut(s.age / s.dur);
        const r = lerp(80, 19, p), h = lerp(52, 6.5, p), ang = s.ang + p * 1.5;
        out.pos.set(s.center.x + Math.sin(ang) * r, s.center.y + h, s.center.z + Math.cos(ang) * r);
        rig.groundClamp(out.pos, 2, s.center.y + 2);
        _c.copy(s.center); _c.y += 0.8;
        s.look.lerp(_c, expK(5, dt));
        out.look.copy(s.look);
        out.fov = lerp(60, 46, p);
        return true;
      }
      case 'crash': case 'boom': {
        if (cp && car) s.center.lerp(cp, expK(1.5, dt));
        s.ang += s.angVel * Math.max(sdt, dt * 0.25);
        out.pos.set(s.center.x + Math.sin(s.ang) * s.r, s.center.y + s.h, s.center.z + Math.cos(s.ang) * s.r);
        _c.copy(s.center); _c.y += 0.9;
        rig.occlude(_c, out.pos, s, dt, 2.5);
        rig.groundClamp(out.pos, 1.0, s.center.y + 1);
        rig.carLift(out.pos, this.list, null, s, dt);
        s.look.lerp(_c, expK(6, dt));
        out.look.copy(s.look);
        // a blast fills a long lens with fireball/bloom: frame booms wide, crashes tighter
        out.fov = s.type === 'boom' ? lerp(70, 58, smoothstep(s.age / s.dur)) : lerp(54, 46, smoothstep(s.age / s.dur));
        return true;
      }
      case 'ragdoll': {
        const rp = objPos(s.rag);
        if (!rp || s.rag.disposed) return false;
        _a.copy(rp).add(s.offset);
        s.pos.lerp(_a, expK(3.2, dt));
        out.pos.copy(s.pos);
        rig.occlude(rp, out.pos, s, dt, 2);
        rig.groundClamp(out.pos, 0.8, rp.y);
        s.look.lerp(rp, expK(10, dt));
        out.look.copy(s.look);
        out.fov = 52;
        if (s.age > 2.2 && (s.rag.restTime || 0) > 0.8) return false;
        return true;
      }
    }
    return false;
  }

  /** Fixed cameras: abort when something static blocks the view for a while. */
  _losCheck(s, cp, dt) {
    s._losT = (s._losT || 0) - dt;
    if (s._losT > 0) return s._losBlockedFor === undefined || s._losBlockedFor < 0.6;
    s._losT = 0.15;
    const vis = this._los(s.pos, cp, 0.7);
    s._losBlockedFor = vis ? 0 : (s._losBlockedFor || 0) + 0.15;
    return s._losBlockedFor < 0.6;
  }
}
