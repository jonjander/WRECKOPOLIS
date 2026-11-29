// Demolition derby in an arena (default 'scrapbowl'). Owned by MODES agent.
// 3:00 limit. Wrecked (or ejected) = out -> spectate. Last car standing wins, otherwise most points:
//   points = damage dealt x1000 + takedowns x500 + survival seconds x5 + trick score / 10
// FIX-DERBY: sets ctx.derby (derby physics in src/vehicle/tuning.js DERBY: walls hurt, faster car wins car-car hits,
// eager low-speed turning). Test flags: --derbyTime=<s>, --stats / --derbyLog (damage report "[derby] ..."),
// --derbyTest=wall|ram|hits|ramps (scripted measurements, see DerbyTest), --derbyOld (old physics, A/B).
// FIX-DERBY2: arenas (tracks.js type 'arena'): scrapbowl, parkinglot, figure8, skydeck. Arena hooks read here:
//   track.arenaTick(elapsed, timeLimit, mode, dt)  per fixed step (Sky Deck: crumbling sectors on the derby clock)
//   track.fallKO / track.fallY                     falling below fallY = OUT ('fell'; the last car that hit you within 3 s gets the takedown)
//   track.isSafeSpawn(pos) / track.extraSpawns     respawn only where the floor still exists
//   track.damageMul                                per-arena pacing (× the damage ramp; Figure 8 0.7: walls everywhere)
import * as THREE from 'three';
import { Mode, quip } from './Mode.js';
import { buildTrack } from '../world/Track.js';
import { getTrackDef } from '../world/tracks.js';
import { bus } from '../core/events.js';
import { ScoreKeeper } from './scoring.js';
import { makeRng } from '../core/rng.js';
import { AIDriver } from '../ai/AIDriver.js';
import { args } from '../core/env.js';

const DERBY_DAMAGE_SCALE = 1.0, DERBY_DAMAGE_END = 1.6, DERBY_BLAST_SCALE = 0.6, DERBY_EJECT_DV_SCALE = 1.75; // (FIX-DERBY2: eject 1.5 -> 1.75: derby cars are faster now)
const _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0);

/** --stats / --derbyLog: damage bookkeeping for tuning (wall hits, car-car hits attacker vs victim, knock-outs, final health). */
class DerbyLog {
  constructor(mode) {
    this.mode = mode;
    this.per = new Map();      // carId -> {name, taken:{kind:amount}, carHits, dealt}
    this.pairs = [];           // recent car-car damage records for pairing
    this.carHits = [];         // {vic, atk, dv, closing}
    this.walls = [];           // {name, v, dv, dmg}
    this.kos = [];
    this.propKinds = {};
    this._pendingWall = new Map();
    this.subs = [
      bus.on('car:damage', (e) => { try { this._onDmg(e); } catch (err) { console.error('[derby] log', err); } }),
      bus.on('car:impact', (e) => { try { this._onImpact(e); } catch (err) { console.error('[derby] log', err); } }),
    ];
  }
  _p(car) {
    let p = this.per.get(car.id);
    if (!p) { p = { name: car.name, spec: car.spec?.id, taken: {}, n: {}, dealt: 0, hitsAsVictim: 0, hitsAsAttacker: 0 }; this.per.set(car.id, p); }
    return p;
  }
  _onImpact(e) {
    const m = this.mode;
    if (!e || !e.car || e.scrape || e.otherKind !== 'static' || m.cars.get(e.car.id) !== e.car || !m.started) return;
    const p = e.point, A = 78, B = 56;
    const u = Math.sqrt((p.x / A) ** 2 + (p.z / B) ** 2);
    const dv = e.relSpeed * 1.15;
    if (dv < 5) return;
    // remember for the matching car:damage (same step); a wall hit without damage is logged with dmg 0
    this.walls.push({ name: e.car.name, id: e.car.id, t: m.elapsed, u, v: e.car.speedKmh, dv, dmg: 0 });
  }
  _onDmg(e) {
    const m = this.mode;
    if (!e || !e.car || m.cars.get(e.car.id) !== e.car || !m.started) return;
    const p = this._p(e.car);
    const k = e.kind || 'other';
    p.taken[k] = (p.taken[k] || 0) + e.amount; p.n[k] = (p.n[k] || 0) + 1;
    if (k === 'prop') { const pk = e.info?.pk || '?'; this.propKinds[pk] = (this.propKinds[pk] || 0) + e.amount; }
    if (k === 'static') {
      const w = this.walls.length ? this.walls[this.walls.length - 1] : null;
      if (w && w.id === e.car.id && m.elapsed - w.t < 0.05) { w.dmg += e.amount; w.dv = e.info?.dv ?? w.dv; w.v = (e.info?.v ?? 0) * 3.6; }
      else this.walls.push({ name: e.car.name, id: e.car.id, t: m.elapsed, u: 0, v: (e.info?.v ?? 0) * 3.6, dv: e.info?.dv ?? 0, dmg: e.amount });
      const wl = this.walls[this.walls.length - 1]; wl.x = e.car.position.x; wl.z = e.car.position.z;
    }
    if (k === 'car' && e.source) {
      const rec = { t: m.elapsed, car: e.car, src: e.source, amount: e.amount, zone: e.zone, dv: e.info?.dv ?? 0, v: (e.info?.s ?? e.info?.v ?? 0) * 3.6, k: e.info?.k ?? 0, mul: e.info?.mul ?? 1 };
      // pair with the other side of the same collision (same or adjacent step)
      const j = this.pairs.findIndex((r) => r.car === e.source && r.src === e.car && m.elapsed - r.t < 0.1);
      if (j >= 0) { const o = this.pairs.splice(j, 1)[0]; this._hit(rec, o); }
      else this.pairs.push(rec);
      while (this.pairs.length && m.elapsed - this.pairs[0].t > 0.2) { const r = this.pairs.shift(); this._hit(r, null); }
    }
  }
  _hit(a, b) {
    // victim = the side that took more damage
    let vic = a, atk = b;
    if (b && b.amount > a.amount) { vic = b; atk = a; }
    this._p(vic.car).hitsAsVictim++;
    if (atk) this._p(atk.car).hitsAsAttacker++;
    this._p(vic.src).dealt += vic.amount;
    if (this.mode.track?.def?.arena === 'figure8' && Math.hypot(vic.car.position.x, vic.car.position.z) < 16) this.crossover = (this.crossover || 0) + 1; // (Figure 8: hits in the crossover)
    this.carHits.push({ t: vic.t, vic: vic.car.name, vd: vic.amount, vz: vic.zone, vdv: vic.dv, vv: vic.v, atkN: vic.src.name, ad: atk ? atk.amount : 0, az: atk ? atk.zone : '-', av: atk ? atk.v : 0 });
    if (vic.amount > 0.03) console.log(`[derby] hit t=${vic.t.toFixed(1)} ${vic.src.name}(${atk ? atk.zone : '-'} ${(atk ? atk.v : 0).toFixed(0)}km/h k=${(atk ? atk.k : 0).toFixed(2)} x${(atk ? atk.mul : 0).toFixed(2)} -${((atk ? atk.amount : 0) * 100).toFixed(1)}%) -> ${vic.car.name}(${vic.zone} ${vic.v.toFixed(0)}km/h k=${vic.k.toFixed(2)} x${vic.mul.toFixed(2)} dv=${vic.dv.toFixed(1)} -${(vic.amount * 100).toFixed(1)}%)`);
  }
  ko(car, why) { this.kos.push({ t: this.mode.elapsed, name: car.name, why }); }
  report(tag) {
    const m = this.mode;
    for (const r of this.pairs.splice(0)) this._hit(r, null);
    const cars = [...m.cars.values()];
    const alive = cars.filter((c) => m.alive(c));
    const hs = cars.map((c) => (m.alive(c) ? c.health : 0)).sort((x, y) => x - y);
    const sum = (o) => Object.values(o).reduce((s, x) => s + x, 0);
    const tot = {};
    for (const p of this.per.values()) for (const [k, v] of Object.entries(p.taken)) tot[k] = (tot[k] || 0) + v;
    console.log(`[derby] REPORT ${tag} t=${m.elapsed.toFixed(1)} alive=${alive.length}/${cars.length} firstKO=${this.kos.length ? this.kos[0].t.toFixed(1) + 's' : '--'} KOs=${this.kos.map((k) => k.t.toFixed(0) + 's ' + k.name + ' ' + k.why).join(', ')}`);
    console.log(`[derby] health (0=out): ${hs.map((h) => (h * 100).toFixed(0)).join(' ')}  aliveMean=${alive.length ? (alive.reduce((s, c) => s + c.health, 0) / alive.length * 100).toFixed(0) : '-'}%`);
    console.log(`[derby] dmg taken by kind: ${Object.entries(tot).map(([k, v]) => `${k}=${(v * 100).toFixed(0)}%`).join(' ')}  props: ${Object.entries(this.propKinds).map(([k, v]) => `${k}=${(v * 100).toFixed(0)}%`).join(' ')}`);
    const big = this.carHits.filter((h) => h.vd > 0.03);
    const avg = (arr, f) => (arr.length ? arr.reduce((s, x) => s + f(x), 0) / arr.length : 0);
    console.log(`[derby] car hits: ${this.carHits.length} total${this.crossover !== undefined ? ` (${this.crossover} in the crossover)` : ''}, ${big.length} with victim >3%: victim avg ${(avg(big, (h) => h.vd) * 100).toFixed(1)}% max ${(Math.max(0, ...big.map((h) => h.vd)) * 100).toFixed(1)}%, attacker avg ${(avg(big, (h) => h.ad) * 100).toFixed(1)}%; victim zones ${['front', 'rear', 'left', 'right'].map((z) => z[0] + '=' + big.filter((h) => h.vz === z).length).join(' ')}`);
    const wl = this.walls.filter((w) => w.dv >= 6);
    const hard = wl.filter((w) => w.dv >= 12);
    console.log(`[derby] wall/static hits dv>=6: ${wl.length}, dmg avg ${(avg(wl, (w) => w.dmg) * 100).toFixed(1)}%; dv>=12: ${hard.length}, dmg avg ${(avg(hard, (w) => w.dmg) * 100).toFixed(1)}% max ${(Math.max(0, ...hard.map((w) => w.dmg)) * 100).toFixed(1)}%; samples ${hard.slice(0, 8).map((w) => `${w.v.toFixed(0)}km/h dv${w.dv.toFixed(0)} ${m.track?.def?.arena ? `@${(w.x ?? 0).toFixed(0)},${(w.z ?? 0).toFixed(0)}` : 'u' + w.u.toFixed(2)} ${(w.dmg * 100).toFixed(1)}%`).join(' | ')}`);
    for (const c of cars) {
      const p = this.per.get(c.id) || { taken: {}, n: {}, dealt: 0, hitsAsVictim: 0, hitsAsAttacker: 0 };
      console.log(`[derby]   ${c.name.padEnd(14)} ${String(c.spec?.id).padEnd(8)} hp=${(c.health * 100).toFixed(0).padStart(3)}% ${m.alive(c) ? 'alive' : 'OUT  '} taken=${(sum(p.taken) * 100).toFixed(0)}% (${Object.entries(p.taken).map(([k, v]) => `${k}:${(v * 100).toFixed(0)}/${p.n[k]}`).join(' ')}) dealt=${(p.dealt * 100).toFixed(0)}% victim=${p.hitsAsVictim} attacker=${p.hitsAsAttacker}`);
    }
  }
  dispose() { for (const off of this.subs) { try { off(); } catch {} } this.subs.length = 0; }
}

/**
 * Scripted damage measurements in the real arena (tuning aid, never in normal play):
 *   --derbyTest=wall --ai=0  [--testV=60]  local car smacks the outer wall at several angles / speeds (repaired between runs)
 *   --derbyTest=ram  --ai=1  [--testV=60]  local car rams a parked car side / front / rear (+ a head-on with both moving)
 *   --derbyTest=hits --ai=1  [--testV=60]  repeated rams (side, side, rear, side, front, ...) on one car until it is wrecked
 * Use --derbyTime=600 so the damage ramp stays ~1.0. Logs "[dtest] ..." lines.
 */
const RAMPS = [[-30, 0], [30, 0], [0, -26], [0, 26], [0, 0], [-6, 0]];
class DerbyTest {
  constructor(mode, kind) {
    this.m = mode; this.kind = kind; this.i = -1; this.phase = 'wait'; this.t = 0;
    const V = parseFloat(args().testV) || 60;
    if (kind === 'wall') this.sc = [90, 60, 35, 15].map((th) => ({ th, v: V })).concat([{ th: 90, v: 40 }, { th: 90, v: 90 }, { th: 45, v: 90 }, { th: 90, v: V, tire: true }, { th: 60, v: V, tire: true }]);
    else if (kind === 'ram') this.sc = [{ hit: 'side', v: V }, { hit: 'front', v: V }, { hit: 'rear', v: V }, { hit: 'side', v: 40 }, { hit: 'side', v: 90 }, { hit: 'headon', v: V }, { hit: 'glance', v: V }];
    else if (kind === 'ramps') { this.sc = []; const n = mode.track.ramps?.length || 0; const only = args().rampOnly !== undefined ? String(args().rampOnly).split(',').map(Number) : null, froms = typeof args().rampFrom === 'string' ? args().rampFrom.split(',') : ['left', 'right', 'back', 'front']; for (let r = 0; r < n; r++) for (const from of froms) if (!only || only.includes(r)) this.sc.push({ r, from, v: parseFloat(args().testV) || 35 }); }
    else this.sc = ['side', 'side', 'rear', 'side', 'front', 'side', 'rear', 'side', 'side', 'rear', 'side', 'side'].map((hit) => ({ hit, v: V, keep: true }));
    this.ev = [];
    this.res = [];
    this.off = bus.on('car:damage', (e) => {
      if (this.phase !== 'run' && this.phase !== 'after') return;
      const c = e.car, u = Math.sqrt((c.position.x / 78) ** 2 + (c.position.z / 56) ** 2);
      this.ev.push({ car: c, amount: e.amount, kind: e.kind, v: (e.info?.v ?? 0) * 3.6, dv: e.info?.dv ?? 0, zone: e.zone, src: e.source });
      if (e.kind === 'car' && e.info) console.log(`[dtest]   car hit: ${c.name}(${c.spec.id}) pre=${(e.info.s * 3.6).toFixed(0)}km/h other=${(e.info.so * 3.6).toFixed(0)}km/h k=${e.info.k.toFixed(2)} zone=${e.zone} mul=x${e.info.mul.toFixed(2)} dv=${e.info.dv.toFixed(1)} -> -${(e.amount * 100).toFixed(1)}%`);
      if (args().dtestVerbose && e.kind !== 'scrape') console.log(`[dtest]   dmg ${c.name} ${e.kind} -${(e.amount * 100).toFixed(1)}% zone=${e.zone} dv=${(e.info?.dv ?? 0).toFixed(1)} sev=${(e.info?.sev ?? 0).toFixed(1)} vPre=${((e.info?.v ?? 0) * 3.6).toFixed(0)} up=${(e.info?.up ?? 0).toFixed(2)} fromBelow=${!!e.info?.fb} u=${u.toFixed(3)} y=${c.position.y.toFixed(2)} spd=${c.speedKmh.toFixed(0)}`);
    });
    this.offI = bus.on('car:impact', (e) => {
      if (!args().dtestVerbose || (this.phase !== 'run' && this.phase !== 'after') || e.scrape || e.car !== this.me) return;
      const c = e.car, u = Math.sqrt((e.point.x / 78) ** 2 + (e.point.z / 56) ** 2);
      console.log(`[dtest]   impact ${e.otherKind}/${e.material} rel=${e.relSpeed.toFixed(1)} pointU=${u.toFixed(3)} pointY=${e.point.y.toFixed(2)} carY=${c.position.y.toFixed(2)} spd=${c.speedKmh.toFixed(0)} nrmY=${e.normal.y.toFixed(2)}`);
    });
  }
  get me() { return this.m.localCar; }
  get vic() { for (const c of this.m.cars.values()) if (c !== this.m.localCar) return c; return null; }
  _blocked(x0, z0, x1, z1, r, skipOuter) {
    const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1;
    const segD = (px, pz) => { const t = clamp01(((px - x0) * dx + (pz - z0) * dz) / L2); return Math.hypot(x0 + dx * t - px, z0 + dz * t - pz); };
    for (const [rx, rz] of RAMPS) if (segD(rx, rz) < r + 7) return true;
    for (const p of this.m.track.props?.props || []) {
      let px = p.x, pz = p.z;
      try { const tr = p.body?.translation(); if (tr) { px = tr.x; pz = tr.z; } } catch {}
      if (skipOuter && Math.sqrt((px / 78) ** 2 + (pz / 56) ** 2) > 0.86 && p.kind !== 'propane' && p.kind !== 'boom') continue;
      const heavy = !p.light || p.kind === 'boom' || p.kind === 'propane';
      if (heavy && segD(px, pz) < r) return true;
    }
    return false;
  }
  _place(car, x, z, yaw, keep) {
    _q.setFromAxisAngle(_Y, yaw);
    car.reset(_v.set(x, 0.9, z), _q, { repair: !keep });
    car.controls.throttle = 0; car.controls.brake = 0; car.controls.steer = 0; car.controls.handbrake = false; car.controls.nitro = false;
  }
  _setup() {
    const s = this.sc[this.i], me = this.me, A = 78, B = 56;
    this.ev.length = 0; this.t = 0; this.hitT = null; this.peak = 0;
    if (this.kind === 'ramps') {
      const f = this.m.track.ramps[s.r];
      const W = (lx, lz) => [f.cx + lx * f.cs + lz * f.sn, f.cz - lx * f.sn + lz * f.cs];
      let st, dirL;
      if (s.from === 'left') { st = [-(f.xr + 24), f.ztop]; dirL = [1, 0]; }
      else if (s.from === 'right') { st = [f.xr + 24, f.ztop]; dirL = [-1, 0]; }
      else if (s.from === 'back') { st = [0, f.z1 + 6]; dirL = [0, -1]; } // (gaps behind the kickers are narrow)
      else { st = [0, f.z0 - 24]; dirL = [0, 1]; }
      const [sx, sz] = W(st[0], st[1]), [tx, tz] = W(0, f.ztop);
      const dx = (tx - sx), dz = (tz - sz), d = Math.hypot(dx, dz);
      this.tgt = { sx, sz, tx, tz, dx: dx / d, dz: dz / d, f };
      this._place(me, sx, sz, Math.atan2(dx, dz), false);
      this.rise = 0; this.onTop = false; this.y0 = null; this.maxRel = 0; void dirL;
      return true;
    }
    if (this.kind === 'wall') {
      // pick the wall point whose straight run-up (60 m) at this incidence angle is clear of ramps / heavy props
      const th = s.th * Math.PI / 180;
      let best = null;
      const tires = s.tire ? (this.m.track.props?.props || []).filter((p) => p.kind === 'tirewall' && !p.broken) : null;
      for (let k = 0; k < (tires ? tires.length : 72) && !best; k++) {
        let phi = (k * 37 % 72) / 72 * Math.PI * 2;
        let wx = Math.cos(phi) * A, wz = Math.sin(phi) * B;
        if (tires) { const p = tires[(k * 7 + this.i * 13) % tires.length]; const tr = p.body?.translation(); wx = tr ? tr.x : p.x; wz = tr ? tr.z : p.z; phi = Math.atan2(wz / B, wx / A); }
        let nx = -Math.cos(phi) / A, nz = -Math.sin(phi) / B; const nl = Math.hypot(nx, nz); nx /= nl; nz /= nl; // inward normal
        const tx = -nz, tz = nx;
        const dx = -nx * Math.sin(th) + tx * Math.cos(th), dz = -nz * Math.sin(th) + tz * Math.cos(th); // toward the wall
        const run = s.v > 70 ? 85 : 60;
        const sx = wx - dx * run, sz = wz - dz * run;
        if (Math.sqrt((sx / A) ** 2 + (sz / B) ** 2) > 0.85) continue;
        if (this._blocked(sx, sz, wx, wz, 3.2, true)) continue;
        best = { sx, sz, wx, wz, dx, dz, phi };
      }
      if (!best) { console.log(`[dtest] wall th=${s.th}: no clear run-up found`); return false; }
      this.tgt = best;
      this._place(me, best.sx, best.sz, Math.atan2(best.dx, best.dz), false);
      return true;
    }
    const vic = this.vic;
    if (!vic) { console.log('[dtest] needs --ai=1'); return false; }
    // free spot + clear approach for the attacker
    let best = null;
    for (let gx = -50; gx <= 50 && !best; gx += 10) for (let gz = -30; gz <= 30 && !best; gz += 10) {
      if (Math.sqrt((gx / A) ** 2 + (gz / B) ** 2) > 0.62) continue;
      for (let a = 0; a < 8 && !best; a++) {
        const al = a * Math.PI / 4, dx = Math.sin(al), dz = Math.cos(al);
        const run = s.v > 70 ? 75 : 55;
        const sx = gx - dx * run, sz = gz - dz * run;
        if (Math.sqrt((sx / A) ** 2 + (sz / B) ** 2) > 0.85) continue;
        if (this._blocked(sx, sz, gx + dx * 12, gz + dz * 12, 4, false)) continue;
        best = { gx, gz, dx, dz, sx, sz, al };
      }
    }
    if (!best) { console.log('[dtest] no free ram spot'); return false; }
    this.tgt = best;
    const { gx, gz, dx, dz, sx, sz, al } = best;
    let vy = al + Math.PI / 2, vx = gx, vz = gz; // side: victim broadside to the attacker
    if (s.hit === 'front') vy = al + Math.PI;
    else if (s.hit === 'rear') vy = al;
    else if (s.hit === 'glance') { vy = al + Math.PI * 0.82; vx = gx + dz * 1.2; vz = gz - dx * 1.2; } // offset nose-to-nose-ish
    if (s.hit === 'headon') { vy = al + Math.PI; vx = gx + dx * 22; vz = gz + dz * 22; }
    this._place(me, sx, sz, al, false); // (attacker first: it may still be parked on the victim's spot)
    this._place(vic, vx, vz, vy, !!s.keep);
    this.h0 = { me: 1, vic: vic.health };
    return true;
  }
  _drive(car, tx, tz, vT, hand = false) {
    const c = car.controls, f = car.forward;
    let dx = tx - car.position.x, dz = tz - car.position.z; const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
    const fl = Math.hypot(f.x, f.z) || 1;
    const cross = (f.x * dz - f.z * dx) / fl;
    c.steer = Math.max(-1, Math.min(1, cross * 2.2));
    const v = car.speed;
    c.throttle = v < vT ? 1 : v < vT + 2 ? 0.3 : 0; c.brake = v > vT + 5 ? 0.6 : 0; c.handbrake = hand; c.nitro = false;
  }
  step(dt) {
    const m = this.m, me = this.me;
    if (!me || !m.started || m.elapsed < 4.5) return;
    if (this.phase === 'done') { me.controls.throttle = 0; me.controls.brake = 1; return; }
    if (this.phase === 'wait') { this.i++; if (this.i >= this.sc.length || (this.kind === 'hits' && this.vic?.wrecked)) { this._report(); this.phase = 'done'; return; } if (!this._setup()) { this.phase = 'wait'; return; } this.phase = 'run'; }
    const s = this.sc[this.i], vic = this.vic;
    this.t += dt;
    const vT = s.v / 3.6;
    if (this.phase === 'run' && this.kind === 'ramps') {
      const g = this.tgt, f = g.f;
      this._drive(me, g.tx + g.dx * 25, g.tz + g.dz * 25, vT);
      if (this.y0 === null && this.t > 0.5) this.y0 = me.position.y;
      const dx = me.position.x - f.cx, dz = me.position.z - f.cz, lx = dx * f.cs - dz * f.sn, lz = dx * f.sn + dz * f.cs;
      if (this.y0 !== null) {
        const rise = me.position.y - this.y0;
        this.rise = Math.max(this.rise, rise);
        if (Math.abs(lx) < f.hw && Math.abs(lz - f.ztop) < 2.5 && rise > f.h * 0.75) this.onTop = true;
      }
      this.peak = Math.max(this.peak, me.speedKmh);
      const along = (me.position.x - g.tx) * g.dx + (me.position.z - g.tz) * g.dz;
      if (along > 14 || this.t > 12) {
        const wall = this._sum(me, ['static']);
        console.log(`[dtest] RAMP #${s.r} (h=${f.h}m) from ${s.from.padEnd(5)} at ${s.v}km/h: ${this.onTop ? 'ON TOP' : 'NOT ON TOP'} rise=${this.rise.toFixed(2)}m peak=${this.peak.toFixed(0)}km/h staticDmg=${(wall * 100).toFixed(1)}% t=${this.t.toFixed(1)}s`);
        this.res.push({ ok: this.onTop });
        this.phase = 'wait';
      }
      return;
    }
    if (this.phase === 'run') {
      if (this.kind === 'wall') { const g = this.tgt; this._drive(me, g.wx + g.dx * 30, g.wz + g.dz * 30, vT); if (this.t > 1 && Math.sqrt((me.position.x / 78) ** 2 + (me.position.z / 56) ** 2) > 0.9) me.controls.steer = 0; }
      else {
        const g = this.tgt;
        if (s.hit === 'headon') { this._drive(me, vic.position.x, vic.position.z, vT); this._drive(vic, me.position.x, me.position.z, 40 / 3.6); }
        else { this._drive(me, vic.position.x + g.dx * 2, vic.position.z + g.dz * 2, vT); vic.controls.throttle = 0; vic.controls.brake = 0; vic.controls.handbrake = true; vic.controls.steer = 0; }
      }
      this.peak = Math.max(this.peak, me.speedKmh);
      const hit = this.ev.some((e) => e.car === me && (e.kind === 'static' || e.kind === 'car' || (e.kind === 'prop' && this.kind === 'wall'))) || (this.kind !== 'wall' && this.ev.some((e) => e.car === vic && e.kind === 'car'));
      if (hit || this.t > 16) { this.hitT = this.t; this.phase = 'after'; }
    } else if (this.phase === 'after') {
      me.controls.throttle = 0; me.controls.brake = 0.5; me.controls.steer = 0;
      if (vic) { vic.controls.throttle = 0; vic.controls.brake = 0.5; vic.controls.handbrake = true; }
      if (this.t - this.hitT > 1.6) { this._record(); this.phase = 'wait'; }
    }
  }
  _sum(car, kinds) { let s = 0; for (const e of this.ev) if (e.car === car && (!kinds || kinds.includes(e.kind))) s += e.amount; return s; }
  _record() {
    const s = this.sc[this.i], me = this.me, vic = this.vic;
    const first = this.ev.find((e) => e.car === me && (e.kind === 'static' || e.kind === 'car')) || this.ev.find((e) => e.kind === 'car');
    const sc = (this.m.ctx.damageScale ?? 1).toFixed(2);
    if (this.kind === 'wall') {
      const r = { th: s.th, v: s.v, impactV: first ? first.v : 0, dv: first ? first.dv : 0, wall: this._sum(me, ['static']), barrier: this._sum(me, ['prop']), other: this._sum(me, ['car', 'blast', 'land', 'ext', 'other']), hp: me.health };
      this.res.push(r);
      // (scrape damage is mostly below the car:damage event threshold: hpLoss - wall - barrier - other ≈ scraping)
      console.log(`[dtest] WALL${s.tire ? '(tirewall)' : ''} th=${s.th}° target=${s.v}km/h peak=${this.peak.toFixed(0)} impact=${r.impactV.toFixed(0)}km/h dv=${r.dv.toFixed(1)} wall=${(r.wall * 100).toFixed(1)}% barrier=${(r.barrier * 100).toFixed(1)}% other=${(r.other * 100).toFixed(1)}% hpLoss=${((1 - me.health) * 100).toFixed(1)}% scale=${sc} car=${me.spec.id} hits=${this.ev.filter((e) => e.car === me && (e.kind === 'static' || e.kind === 'prop')).length}`);
    } else {
      const dv = this._sum(vic, ['car']), dm = this._sum(me, ['car']);
      const vz = this.ev.find((e) => e.car === vic && e.kind === 'car')?.zone || '-', mz = this.ev.find((e) => e.car === me && e.kind === 'car')?.zone || '-';
      const r = { hit: s.hit, v: s.v, impactV: first ? first.v : 0, vic: dv, me: dm, vz, mz, vicHp: vic.health };
      this.res.push(r);
      console.log(`[dtest] RAM ${s.hit.padEnd(6)} target=${s.v}km/h peak=${this.peak.toFixed(0)} impact=${r.impactV.toFixed(0)}km/h victim(${vic.spec.id}) ${vz} -${(dv * 100).toFixed(1)}% attacker(${me.spec.id}) ${mz} -${(dm * 100).toFixed(1)}% victimHp=${(vic.health * 100).toFixed(0)}%${vic.wrecked ? ' WRECKED' : ''} scale=${sc}`);
    }
  }
  _report() {
    if (this.kind === 'ramps') console.log(`[dtest] RAMPS on top ${this.res.filter((r) => r.ok).length}/${this.res.length}`);
    if (this.kind === 'hits') console.log(`[dtest] HITS-TO-WRECK ${this.vic?.wrecked ? this.res.length : '>' + this.res.length} (victim ${this.vic?.spec.id}, attacker ${this.me.spec.id}, ${this.sc[0].v} km/h) attacker avg -${(this.res.reduce((a, r) => a + r.me, 0) / Math.max(1, this.res.length) * 100).toFixed(1)}%/hit`);
    console.log('[dtest] done');
  }
  dispose() { try { this.off(); this.offI(); } catch {} }
}
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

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
    // derby physics (src/vehicle/tuning.js DERBY): grippier arena floor, eager low-speed rotation, harder car-car hits with the
    // "faster car wins" speed rule, walls that hurt. --derbyOld = previous behaviour (A/B tests).
    this.ctx.derby = !args().derbyOld;
    if (args().derbyTest) this.dtest = new DerbyTest(this, String(args().derbyTest));
    this.spawnCars(this.track.spawnPoints);
    this.stats = new Map();
    for (const car of this.cars.values()) this.stats.set(car.id, { survival: 0, outAt: null, outOrder: 0 });
    this.outCount = 0;
    this.endAt = null;
    this.scoring = new ScoreKeeper(this);
    this._lastAliveAnnounce = this.cars.size;
    this.dlog = (args().stats || args().derbyLog) ? new DerbyLog(this) : null;
    this._offOut = this.ctx.replicator?.onEvent?.('mode:out', (d) => { const car = d && this.cars.get(d.carId); if (car && !car.isLocal) this._safe(() => this._knockOut(car, d.why || 'wrecked')); }) || null;
    if (this.localCar) this.ctx.cameraRig.setTarget(this.localCar);
    else this._spectate();
    console.log(`[mode] derby: arena=${td.id} cars=${this.cars.size} limit=${this.timeLimit}s`);
  }

  applyLocalInput(dt) {
    if (this.dtest) { this._safe(() => this.dtest.step(dt)); return; }
    super.applyLocalInput(dt);
  }

  createAI(car, player) {
    if (this.dtest) return null; // --derbyTest drives every car itself
    const r = makeRng(String(this.def.seed || 1) + ':derby:' + car.id);
    const ai = new AIDriver(car, { track: this.track, mode: this, skill: 0.5 + r.next() * 0.5, aggression: 0.6 + r.next() * 0.4, rng: r });
    ai.behavior = 'derby';
    return ai;
  }

  /** Respawn (flip/out of bounds) at the free spawn point farthest from other cars. Damage is kept. */
  getRespawnTransform(car) {
    const tr = this.track;
    let sps = tr.spawnPoints;
    if (tr.isSafeSpawn) { const ok = sps.filter((sp) => tr.isSafeSpawn(sp.position)); sps = ok.length ? ok : (tr.extraSpawns || sps); }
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
    console.log(`[mode] derby: ${car.name} out (${why}), ${left} left, t=${this.elapsed.toFixed(1)}`);
    this.dlog?.ko(car, why);
    if (car === this.localCar) {
      this.flash(why === 'ejected' ? 'EJECTED!' : why === 'fell' ? 'OVERBOARD!' : 'WRECKED!', `You're out! ${left} still smashing. ${quip(why === 'ejected' ? 'ejected' : 'wrecked')}`, 'warn', 2600);
      this.setMessage('OUT! Spectating...', 9999);
      try { this.ctx.audio.play('crowd_groan', { volume: 0.7 }); } catch {}
      setTimeout(() => { if (!this._disposed) this._spectate(); }, 2500);
    } else if (this.localCar && left > 1 && left <= 3 && left !== this._lastAliveAnnounce) {
      this.flash(`${left} CARS LEFT`, `${car.name} is scrap`, 'small', 1500);
    }
    this._lastAliveAnnounce = left;
  }

  /** Sky Deck: off the edge = out (see _fallOut). */
  _checkAutoRespawn(car, cs, dt) {
    const tr = this.track;
    if (tr && tr.fallKO && !cs.out && this.endAt === null && car.position.y < tr.fallY) { this._fallOut(car, cs); return; }
    super._checkAutoRespawn(car, cs, dt);
  }

  /** No escape by respawning in mid-fall (reset key / AI reset / flip timer): a car already over the edge is out. */
  respawnCar(car, opts = {}) {
    const tr = this.track, cs = car && this.carState.get(car.id);
    if (tr?.fallKO && cs && !cs.out && this.started && this.endAt === null
      && (car.position.y < -1.5 || (tr.derbyNav && tr.derbyNav.edgeDist(car.position.x, car.position.z, true) < -1))) { this._fallOut(car, cs); return; }
    return super.respawnCar(car, opts);
  }

  /** Out by falling ('fell'). The last car that hit it gets the TAKEDOWN (scoring treats it like a wreck). The car itself
   *  is not wrecked: no explosion and no black smoke column rising out of the clouds for the rest of the derby. */
  _fallOut(car, cs) {
    cs.fell = true;
    const by = car.lastAttacker && car.lastAttacker !== car ? car.lastAttacker : null;
    this._fellLog = this._fellLog || { pushed: 0, self: 0 };
    if (by) this._fellLog.pushed++; else this._fellLog.self++;
    const le = this.ais.get(car.id)?._lastEdge;
    console.log(`[mode] derby: ${car.name} fell off the edge ${by ? '(pushed by ' + by.name + ')' : '(on its own)'} at t=${this.elapsed.toFixed(1)}${le && (args().stats || args().derbyLog) ? ` [ai edge: here=${le.dHere.toFixed(1)} solid=${le.dSolid.toFixed(1)} th=${le.th.toFixed(1)} br=${le.br.toFixed(1)} stop=${le.dStop.toFixed(1)} v=${le.sp.toFixed(1)} out=${le.out.toFixed(2)} shove=${le.shove} danger=${le.danger} st=${le.state} ${(this.ais.get(car.id).time - le.t).toFixed(2)}s ago]` : ''}`);
    this._knockOut(car, 'fell');
    this._safe(() => this.scoring?.onWrecked(car));
  }

  fixedUpdate(dt) {
    super.fixedUpdate(dt);
    if (this.track?.arenaTick) this._safe(() => this.track.arenaTick(this.elapsed, this.timeLimit, this, dt));
  }

  onCarWrecked(car) { this._cs(car).wrecks++; if (this.started) this._knockOut(car, 'wrecked'); else this._cs(car).wreckRespawnAt = this.time + 0.5; }
  onDriverEjected(car, ragdoll) {
    if (!this.started) return;
    if (this.dlog) console.log(`[derby] eject ${car.name}: ${car.wrecked ? 'wrecked at speed' : 'frontal smack'} hp=${(car.health * 100).toFixed(0)}%`);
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
    else this.ctx.damageScale = (DERBY_DAMAGE_SCALE + (DERBY_DAMAGE_END - DERBY_DAMAGE_SCALE) * Math.min(1, this.elapsed / Math.max(30, this.timeLimit))) * (this.track?.damageMul ?? 1); // (per-arena pacing: track.damageMul)
    super.postPhysics(dt);
    // knocked off the Sky Deck and far below: stop simulating it, hide it, keep the cameras off it
    if (this.track?.fallKO) for (const car of this.cars.values()) {
      if (car.spectator || car.position.y > this.track.fallY - 60) continue;
      const cs = this.carState.get(car.id); if (!cs || !cs.out) continue;
      car.spectator = true;
      try { if (car.isLocal) car.body?.setEnabled?.(false); } catch {}
      if (car.object) car.object.visible = false;
    }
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
      console.log(`[mode] derby: ending (alive=${left}, t=${this.elapsed.toFixed(1)})${this._fellLog ? ` falls: pushed=${this._fellLog.pushed} own=${this._fellLog.self}` : ''}`);
      if (this.dlog) { this.dlog.report('end'); this._dlogDone = true; }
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
    if (this.dtest) { this.dtest.dispose(); this.dtest = null; }
    if (this.dlog) { try { if (!this._dlogDone && this.started) this.dlog.report('dispose'); this.dlog.dispose(); } catch (e) { console.error(e); } this.dlog = null; }
    try { this.ctx.damageScale = undefined; this.ctx.blastDamageScale = undefined; this.ctx.ejectDvScale = undefined; this.ctx.derby = undefined; } catch {}
    super.dispose();
  }
}
