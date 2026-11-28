// AUDIO: per-car sound. A small pool of full CarVoices (engine worklet + tire/road/wind/scrape/nitro/fire loops +
// two PannerNodes) is assigned to the most relevant cars (focus car first, then nearest). Cars without a voice are
// silent apart from their one-shots (impacts etc. go through the shared SFX path).
import { ENGINE_PROCESSOR_NAME } from './engineWorklet.js';

// Character EQ (body / exhaust resonances): [lowshelfHz, dB], [peakHz, dB, Q], [peak2Hz, dB, Q], level
export const CHAR_EQ = {
  v8: { ls: [180, 5], p1: [340, 3, 1.0], p2: [2600, -2, 0.8], level: 1.0 },
  i4: { ls: [150, 2], p1: [1400, 4, 1.2], p2: [3600, 2, 1.0], level: 1.2 },
  v6: { ls: [160, 3], p1: [900, 3, 1.0], p2: [3000, 1, 1.0], level: 1.05 },
  i6: { ls: [170, 3], p1: [620, 2, 1.0], p2: [2800, -1, 1.0], level: 0.95 },
  v12: { ls: [200, 2], p1: [1800, 4, 1.0], p2: [4200, 3, 1.0], level: 1.1 },
  boxer: { ls: [160, 4], p1: [520, 3, 1.0], p2: [2000, 1, 1.0], level: 0.95 },
  diesel: { ls: [140, 5], p1: [300, 2, 1.0], p2: [2400, 3, 1.2], level: 1.0 },
};
const LOOSE = { dirt: 1, gravel: 1, sand: 1, grass: 1 };
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** finite number or default — a NaN from physics must never reach an AudioParam (that throws) */
const num = (x, d = 0) => ((typeof x === 'number' && x - x === 0) ? x : d);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

function makePanner(ctx, ref) {
  const p = ctx.createPanner();
  p.panningModel = 'equalpower';
  p.distanceModel = 'inverse';
  p.refDistance = ref; p.rolloffFactor = 1.1; p.maxDistance = 10000;
  return p;
}
function setP(param, v, now, tc) { if (v - v !== 0) return; try { param.setTargetAtTime(v, now, tc); } catch { try { param.value = v; } catch {} } }

export class CarVoice {
  constructor(sys, idx) {
    const ctx = sys.ctx;
    this.sys = sys; this.ctx = ctx; this.idx = idx;
    this.car = null; this.releaseUntil = 0;
    this.engine = new AudioWorkletNode(ctx, ENGINE_PROCESSOR_NAME, {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { character: 'v8', redline: 6000, idle: 800, seed: (Math.random() * 1e9) | 0 },
    });
    this.p = {};
    for (const k of ['rpm', 'throttle', 'gain', 'cut', 'nitro', 'damage', 'detail']) this.p[k] = this.engine.parameters.get(k);
    this.eqLs = ctx.createBiquadFilter(); this.eqLs.type = 'lowshelf';
    this.eqP1 = ctx.createBiquadFilter(); this.eqP1.type = 'peaking';
    this.eqP2 = ctx.createBiquadFilter(); this.eqP2.type = 'peaking';
    this.engPan = makePanner(ctx, 9);
    // exhaust is at the back: louder behind the car
    this.engPan.coneInnerAngle = 220; this.engPan.coneOuterAngle = 360; this.engPan.coneOuterGain = 0.55;
    // air absorption: distant cars lose their top end
    this.distLP = ctx.createBiquadFilter(); this.distLP.type = 'lowpass'; this.distLP.frequency.value = 18000; this.distLP.Q.value = 0.5;
    this.engine.connect(this.eqLs); this.eqLs.connect(this.eqP1); this.eqP1.connect(this.eqP2); this.eqP2.connect(this.distLP); this.distLP.connect(this.engPan);
    this.engPan.connect(sys.buses.engine);

    this.fxSum = ctx.createGain();
    this.fxPan = makePanner(ctx, 7);
    // straight-cut gearbox / drivetrain whine (90s racing staple), pitch follows road speed
    this.whine = ctx.createOscillator(); this.whine.type = 'triangle'; this.whine.frequency.value = 100;
    this.whineG = ctx.createGain(); this.whineG.gain.value = 0;
    this.whine.connect(this.whineG); this.whineG.connect(this.distLP); this.whine.start();
    this.fxLP = ctx.createBiquadFilter(); this.fxLP.type = 'lowpass'; this.fxLP.frequency.value = 18000; this.fxLP.Q.value = 0.5;
    this.fxSum.connect(this.fxLP); this.fxLP.connect(this.fxPan); this.fxPan.connect(sys.buses.sfx);
    const L = sys.loops;
    this.squeal = this._loop(L.squeal, 'bandpass', 1100, 0.9);
    this.gravel = this._loop(L.gravel, 'lowpass', 2500, 0.7);
    this.road = this._loop(L.brown, 'lowpass', 300, 0.8);
    this.wind = this._loop(L.pink, 'bandpass', 600, 0.6);
    this.scrape = this._loop(L.scrape, 'highpass', 300, 0.7);
    this.nitro = this._loop(L.pink, 'bandpass', 1800, 0.5);
    this.nitroLow = this._loop(L.brown, 'lowpass', 220, 0.7);
    this.fire = this._loop(L.fire, 'lowpass', 5000, 0.5);
    this.loops = [this.squeal, this.gravel, this.road, this.wind, this.scrape, this.nitro, this.nitroLow, this.fire];
  }

  _loop(buffer, type, f, q) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = buffer; src.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(fl); fl.connect(g); g.connect(this.fxSum);
    src.start(ctx.currentTime + Math.random() * 0.05, Math.random() * buffer.duration * 0.9);
    return { src, f: fl, g };
  }

  assign(car) {
    this.car = car;
    this.extLimiter = undefined;
    const e = car.spec?.engine || {};
    const ch = CHAR_EQ[e.character] ? e.character : 'v8';
    // deterministic per car id: the same car always has the same engine "fingerprint" even after voice re-assignment
    let seed = 2166136261;
    const sid = String(car.id ?? car.name ?? 'car') + ':' + (car.spec?.id || '');
    for (let i = 0; i < sid.length; i++) { seed ^= sid.charCodeAt(i); seed = Math.imul(seed, 16777619) >>> 0; }
    this.engine.port.postMessage({ type: 'char', character: ch, cylinders: e.cylinders || 0, redline: car.maxRpm || e.redline || 6500, idle: e.idleRpm || 800, seed: seed || 1, reset: true, rpm: car.rpm || e.idleRpm || 800 });
    const q = CHAR_EQ[ch];
    const now = this.ctx.currentTime;
    this.eqLs.frequency.setValueAtTime(q.ls[0], now); this.eqLs.gain.setValueAtTime(q.ls[1], now);
    this.eqP1.frequency.setValueAtTime(q.p1[0], now); this.eqP1.gain.setValueAtTime(q.p1[1], now); this.eqP1.Q.setValueAtTime(q.p1[2], now);
    this.eqP2.frequency.setValueAtTime(q.p2[0], now); this.eqP2.gain.setValueAtTime(q.p2[1], now); this.eqP2.Q.setValueAtTime(q.p2[2], now);
    this.level = q.level;
    this.p.gain.cancelScheduledValues(now); this.p.gain.setValueAtTime(0, now);
    this.p.rpm.cancelScheduledValues(now); this.p.rpm.setValueAtTime(car.rpm || 800, now);
    const pos = car.position;
    if (pos) for (const pan of [this.engPan, this.fxPan]) { pan.positionX.setValueAtTime(pos.x, now); pan.positionY.setValueAtTime(pos.y, now); pan.positionZ.setValueAtTime(pos.z, now); }
  }

  release(now) {
    this.car = null;
    this.releaseUntil = now + 0.2;
    try {
      setP(this.p.gain, 0, now, 0.04);
      setP(this.whineG.gain, 0, now, 0.04);
      for (const l of this.loops) setP(l.g.gain, 0, now, 0.04);
    } catch {}
  }

  pop(amount) { try { this.engine.port.postMessage({ type: 'pop', amount }); } catch {} }
  crackle(amount) { try { this.engine.port.postMessage({ type: 'crackle', amount }); } catch {} }

  dispose() {
    try { this.engine.port.postMessage({ type: 'kill' }); } catch {}
    try { this.engine.disconnect(); } catch {}
    for (const l of this.loops) { try { l.src.stop(); } catch {} try { l.src.disconnect(); l.g.disconnect(); } catch {} }
    try { this.whine.stop(); this.whine.disconnect(); this.whineG.disconnect(); } catch {}
    try { this.engPan.disconnect(); this.fxPan.disconnect(); this.fxSum.disconnect(); this.fxLP.disconnect(); this.distLP.disconnect(); } catch {}
  }
}

/** Per attached car: state tracking (cheap) + driving its voice when it has one. */
export class CarSound {
  constructor(sys, car) {
    this.sys = sys; this.car = car;
    this.voice = null;
    this.dist = 1e9;
    this.gear = car.gear;
    this.shiftT = 0; this.shiftLen = 0.1;
    this.lastImpact = -1; this.lastImpactI = 0; this.lastPart = -1;
    this.rpmS = car.rpm || 800;
    this.deadT = 0;      // seconds since wrecked
    this.doppler = 1;
    this.prevDist = null;
    this.squealS = 0; this.lastNitro = false;
    this.spinCal = 1; this.spinOk = true; this.spinSamples = 0;
  }

  onShift(up) {
    const car = this.car;
    this.shiftLen = up ? 0.11 : 0.06;
    this.shiftT = this.shiftLen;
    const rN = (car.rpm || 0) / (car.maxRpm || 6500);
    if (up && this.voice && rN > 0.68 && Math.random() < 0.55) this.voice.pop(0.35 + Math.random() * 0.4);
  }

  /** Called every frame. */
  update(dt, now, L, focus, slowRate) {
    const car = this.car, sys = this.sys;
    // gear change fallback (if VEHICLE does not emit car:shift)
    if (car.gear !== this.gear) {
      if (now - (this.lastShiftEvt || -9) > 0.15 && this.gear !== undefined && car.gear !== undefined) this.onShift(car.gear > this.gear);
      this.gear = car.gear;
    }
    if (this.shiftT > 0) this.shiftT -= dt;
    // distance + doppler (relative radial velocity)
    const p = car.position;
    if (!p || num(p.x, NaN) !== p.x || num(p.y, NaN) !== p.y || num(p.z, NaN) !== p.z) return;
    const dx = p.x - L.x, dy = p.y - L.y, dz = p.z - L.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.001;
    this.dist = d;
    const v = car.velocity;
    let radial = 0;
    if (v) radial = num(((v.x - L.vx) * dx + (v.y - L.vy) * dy + (v.z - L.vz) * dz) / d); // + moving away
    let dop = 343 / (343 + Math.max(-150, Math.min(150, radial)));
    dop = Math.max(0.7, Math.min(1.4, dop));
    this.doppler += (dop - this.doppler) * Math.min(1, dt * 8);
    if (car.wrecked) this.deadT += dt; else this.deadT = 0;

    const vo = this.voice;
    if (!vo) return;
    const isFocus = car === focus;
    const ctx = sys.ctx;
    const tc = 0.035;
    // ---- spatial
    const fw = car.forward;
    vo.engPan.positionX.setTargetAtTime(p.x, now, 0.02); vo.engPan.positionY.setTargetAtTime(p.y + 0.4, now, 0.02); vo.engPan.positionZ.setTargetAtTime(p.z, now, 0.02);
    vo.fxPan.positionX.setTargetAtTime(p.x, now, 0.02); vo.fxPan.positionY.setTargetAtTime(p.y, now, 0.02); vo.fxPan.positionZ.setTargetAtTime(p.z, now, 0.02);
    if (fw && num(fw.x, NaN) === fw.x && num(fw.y, NaN) === fw.y && num(fw.z, NaN) === fw.z) { vo.engPan.orientationX.value = -fw.x; vo.engPan.orientationY.value = -fw.y; vo.engPan.orientationZ.value = -fw.z; }
    const absorb = Math.max(900, Math.min(18000, 18000 * Math.exp(-d / 90)));
    vo.distLP.frequency.setTargetAtTime(absorb, now, 0.1);
    vo.fxLP.frequency.setTargetAtTime(absorb, now, 0.1);
    vo.engPan.refDistance = isFocus ? 12 : 8;
    vo.fxPan.refDistance = isFocus ? 9 : 6;

    // ---- engine
    const spec = car.spec || {}; const e = spec.engine || {};
    const idle = e.idleRpm || 800, red = car.maxRpm || e.redline || 6500;
    let rpm = num(car.rpm, idle) || idle, thr = clamp01(car.controls ? num(car.controls.throttle) : 0);
    if (car.nitroActive) thr = 1;
    let gain = vo.level * (isFocus ? 1.0 : 0.8);
    if (car.wrecked) {
      // engine dies: rpm sags, sputters out
      rpm = Math.max(0, idle * (1 - this.deadT * 0.6));
      thr = 0;
      gain *= Math.max(0, 1 - this.deadT / 1.6);
    }
    this.rpmS += (rpm - this.rpmS) * Math.min(1, dt * 30);
    // gear-shift torque cut / rev limiter: prefer the vehicle's own flags when it exposes them
    const extLim = typeof car.revLimiter === 'boolean';
    if (extLim !== vo.extLimiter) { vo.extLimiter = extLim; try { vo.engine.port.postMessage({ type: 'extLimiter', on: extLim }); } catch {} }
    const cut = (this.shiftT > 0 || car.shifting === true || car.revLimiter === true) ? 1 : 0;
    const hp = Math.min(num(car.engineHealth, 1), num(car.health, 1));
    const dmg = clamp01((0.6 - hp) / 0.6);
    setP(vo.p.rpm, Math.max(60, this.rpmS * this.doppler * slowRate), now, 0.02);
    setP(vo.p.throttle, thr, now, 0.02);
    setP(vo.p.gain, gain, now, 0.05);
    vo.p.cut.value = cut;
    vo.p.nitro.value = car.nitroActive ? 1 : 0;
    vo.p.damage.value = num(dmg);
    vo.p.detail.value = isFocus || d < 30 ? 1 : 0;

    // ---- drivetrain whine
    const spd = Math.abs(num(car.speed));
    vo.whine.frequency.setTargetAtTime(Math.max(20, spd * 31 * this.doppler * slowRate), now, 0.05);
    setP(vo.whineG.gain, car.wrecked ? 0 : 0.022 * Math.min(1, spd / 18) * (0.35 + 0.65 * thr) * (isFocus ? 1 : 0.5), now, 0.08);

    // ---- tires / surface
    const ws = car.wheels || [];
    let latMax = 0, lonMax = 0, contacts = 0, loose = 0;
    const r = spec.dims ? spec.dims.wheelRadius : 0.33;
    const sp = Math.abs(num(car.speed));
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i];
      if (!w || !w.contact) continue;
      contacts++;
      if (LOOSE[w.surface]) loose++;
      const sl = Math.abs(num(w.slipLat));
      let sg = Math.abs(num(w.slipLong));
      if (w.spinSpeed !== undefined && this.spinOk) { const ds = Math.abs(Math.abs(num(w.spinSpeed) * r) / this.spinCal - sp); if (ds > sg) sg = ds; }
      if (sl > latMax) latMax = sl;
      if (sg > lonMax) lonMax = sg;
    }
    // self-calibrate the wheel spin units while free-rolling (no throttle/brake): |spin*r| should equal speed
    const ctl = car.controls || {};
    if (contacts === ws.length && sp > 6 && (ctl.throttle || 0) < 0.05 && (ctl.brake || 0) < 0.05 && !ctl.handbrake && ws[2] && ws[2].spinSpeed !== undefined) {
      const ratio = Math.abs(ws[2].spinSpeed * r) / sp;
      if (isFinite(ratio)) this.spinCal += (Math.max(0.05, Math.min(20, ratio)) - this.spinCal) * 0.05;
      this.spinSamples++;
    }
    this.spinOk = this.spinCal > 0.4 && this.spinCal < 2.5;
    const cf = ws.length ? contacts / ws.length : 0;
    const looseF = contacts ? loose / contacts : 0;
    const slipAmt = Math.max(smooth(2.2, 8, latMax) * smooth(1.5, 5, sp + lonMax), smooth(3, 10, lonMax));
    this.squealS += (slipAmt - this.squealS) * Math.min(1, dt * 12);
    const sq = this.squealS * (1 - looseF) * cf;
    const fxF = isFocus ? 1 : 0.65; // other cars' tyres sit further back in the mix
    setP(vo.squeal.g.gain, sq * 0.5 * fxF, now, tc);
    vo.squeal.src.playbackRate.setTargetAtTime((0.82 + 0.3 * this.squealS + 0.05 * Math.sin(now * 13 + this.sys.carSeed(car))) * this.doppler * slowRate, now, 0.05);
    vo.squeal.f.frequency.setTargetAtTime(900 + 600 * this.squealS, now, 0.05);
    const scrub = (1 - looseF) * cf * smooth(1.0, 4.5, latMax) * Math.min(1, sp / 8) * 0.25; // tyre scrub texture on asphalt
    const crunch = looseF * cf * Math.min(1, sp / 22 * 0.7 + slipAmt * 0.8) + scrub;
    setP(vo.gravel.g.gain, crunch * 0.32 * fxF, now, tc);
    vo.gravel.src.playbackRate.setTargetAtTime((0.7 + Math.min(0.6, sp / 40)) * slowRate, now, 0.1);
    const roadAmt = cf * Math.min(1, sp / 35);
    setP(vo.road.g.gain, roadAmt * (looseF > 0.5 ? 0.25 : 0.5) * (isFocus ? 1 : 0.6), now, tc);
    vo.road.f.frequency.setTargetAtTime(160 + sp * 9, now, 0.1);
    // wind: only for the camera car (air rushing past the camera)
    const windAmt = isFocus ? Math.min(1, (sp / 45) * (sp / 45)) : 0;
    setP(vo.wind.g.gain, windAmt * 0.32 * (car.airborne ? 1.4 : 1), now, 0.08);
    vo.wind.f.frequency.setTargetAtTime(350 + sp * 22, now, 0.1);
    // scrape
    const scr = clamp01(num(car.scraping)) * (0.35 + 0.65 * Math.min(1, sp / 12));
    setP(vo.scrape.g.gain, scr * 0.7, now, 0.03);
    vo.scrape.src.playbackRate.setTargetAtTime((0.75 + Math.min(0.6, sp / 30)) * slowRate, now, 0.05);
    // nitro roar
    const nit = car.nitroActive ? 1 : 0;
    setP(vo.nitro.g.gain, nit * 0.33, now, nit ? 0.05 : 0.15);
    setP(vo.nitroLow.g.gain, nit * 0.45, now, nit ? 0.05 : 0.2);
    vo.nitro.f.frequency.setTargetAtTime(1500 + Math.min(2500, sp * 40), now, 0.1);
    // fire
    const burning = car.onFire !== undefined ? !!car.onFire : car.burning !== undefined ? !!car.burning : (car.wrecked || (car.health ?? 1) < 0.12);
    setP(vo.fire.g.gain, burning ? 0.45 : 0, now, 0.4);
  }
}
