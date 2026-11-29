// AUDIO: per-car sound. A small pool of full CarVoices (engine worklet + tire/road/wind/scrape/nitro/fire loops +
// two PannerNodes) is assigned to the most relevant cars (focus car first, then nearest). Cars without a voice are
// silent apart from their one-shots (impacts etc. go through the shared SFX path).
// FIX-AUDIO (render cost): all panner/filter params are k-rate (see nodes.js); an unassigned voice is disconnected from
// the buses once faded (nothing in it is processed); each loop layer is disconnected while silent (a skid loop only
// runs while the car skids); params are only re-automated when their value really changes, and far voices update
// every 2nd/3rd frame (fewer automation events for the audio thread to chew through).
import { ENGINE_PROCESSOR_NAME } from './engineWorklet.js';
import { kRate, makePanner as mkPanner, makeFilter } from './nodes.js';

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

function makePanner(ctx, ref) { return mkPanner(ctx, ref, 1.1); }
function setP(param, v, now, tc) { if (v - v !== 0) return; try { param.setTargetAtTime(v, now, tc); } catch { try { param.value = v; } catch {} } }
/** setTargetAtTime only when the value moved (relative eps); cache keyed per voice slot. */
function setPc(vo, k, param, v, now, tc, eps = 0.004) {
  if (v - v !== 0) return;
  const last = vo.pv[k];
  if (last !== undefined) { const d = v - last; if ((d < 0 ? -d : d) <= eps * (last < 0 ? -last : last) + 1e-5) return; }
  vo.pv[k] = v;
  try { param.setTargetAtTime(v, now, tc); } catch { try { param.value = v; } catch {} }
}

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
    this.pv = {};          // last automated value per param (setPc)
    this.live = false;     // outputs connected to the buses
    this.offAt = 0;
    this.eqLs = makeFilter(ctx, 'lowshelf', 180, 0.707);
    this.eqP1 = makeFilter(ctx, 'peaking', 340, 1);
    this.eqP2 = makeFilter(ctx, 'peaking', 2600, 1);
    this.engPan = makePanner(ctx, 9);
    // exhaust is at the back: louder behind the car
    this.engPan.coneInnerAngle = 220; this.engPan.coneOuterAngle = 360; this.engPan.coneOuterGain = 0.55;
    // air absorption: distant cars lose their top end
    this.distLP = makeFilter(ctx, 'lowpass', 18000, 0.5);
    this.engine.connect(this.eqLs); this.eqLs.connect(this.eqP1); this.eqP1.connect(this.eqP2); this.eqP2.connect(this.distLP); this.distLP.connect(this.engPan);

    this.fxSum = ctx.createGain();
    this.fxPan = makePanner(ctx, 7);
    // straight-cut gearbox / drivetrain whine (90s racing staple), pitch follows road speed
    this.whine = ctx.createOscillator(); this.whine.type = 'triangle'; this.whine.frequency.value = 100;
    kRate(this.whine.frequency, this.whine.detune);
    this.whineG = ctx.createGain(); this.whineG.gain.value = 0;
    this.whine.connect(this.whineG); this.whineG.connect(this.distLP); this.whine.start();
    this.fxLP = makeFilter(ctx, 'lowpass', 18000, 0.5);
    this.fxSum.connect(this.fxLP); this.fxLP.connect(this.fxPan);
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
    const fl = makeFilter(ctx, type, f, q);
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(fl); g.connect(this.fxSum);   // fl -> g is connected only while the layer is audible (setLoop)
    src.start(ctx.currentTime + Math.random() * 0.05, Math.random() * buffer.duration * 0.9);
    return { src, f: fl, g, on: false, offAt: 0, k: 'L' + (this._nLoops = (this._nLoops || 0) + 1) };
  }

  /** Loop layer gain; the layer is wired in while audible and unplugged ~6 time constants after it went silent. */
  setLoop(l, v, now, tc) {
    if (v > 1e-4) {
      if (!l.on) { try { l.f.connect(l.g); } catch {} l.on = true; }
      l.offAt = 0;
    } else if (l.on) {
      if (!l.offAt) l.offAt = now + 6 * tc + 0.05;
      else if (now > l.offAt) { this._unplug(l, now); return; }
    } else return; // off and silent: nothing to automate
    setPc(this, l.k, l.g.gain, v, now, tc);
  }
  _unplug(l, now) {
    try { l.f.disconnect(); } catch {}
    l.on = false; l.offAt = 0; this.pv[l.k] = 0;
    try { l.g.gain.cancelScheduledValues(now); l.g.gain.setValueAtTime(0, now); } catch {}
  }

  _connect() {
    if (this.live) return;
    try { this.engPan.connect(this.sys.buses.engine); this.fxPan.connect(this.sys.buses.sfx); this.live = true; } catch {}
  }
  /** Called every frame by AudioSystem: unplug a released voice once its fade is over (zero render cost while idle). */
  tick(now) {
    if (!this.car && this.live && now > this.offAt) {
      try { this.engPan.disconnect(); this.fxPan.disconnect(); } catch {}
      this.live = false;
      for (const l of this.loops) if (l.on) this._unplug(l, now);
    }
  }

  assign(car) {
    this.car = car;
    this.extLimiter = undefined;
    this.pv = {};
    this._connect();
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
    this.offAt = now + 0.35;
    this.pv = {};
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
    this.live = false;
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
    this.lodVoice = null; this.justAssigned = true; this.lodPhase = (Math.random() * 6) | 0;
  }

  onShift(up) {
    const car = this.car;
    this.shiftLen = up ? 0.11 : 0.06;
    this.shiftT = this.shiftLen;
    const rN = (car.rpm || 0) / (car.maxRpm || 6500);
    if (up && this.voice && rN > 0.68 && Math.random() < 0.55) this.voice.pop(0.35 + Math.random() * 0.4);
  }

  /** Called every frame. */
  update(dt, now, L, focus, slowRate, frameNo = 0) {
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
    // LOD: far voices re-automate every 2nd (> 60 m) / 3rd (> 150 m) frame; the setTargetAtTime smoothing hides it
    if (vo !== this.lodVoice || vo.pv.gain === undefined) { this.lodVoice = vo; this.justAssigned = true; }
    if (!isFocus && d > 60 && !this.justAssigned) { const k = d > 150 ? 3 : 2; if ((frameNo + this.lodPhase) % k !== 0) return; }
    this.justAssigned = false;
    const tc = 0.035;
    // ---- spatial
    const fw = car.forward;
    setPc(vo, 'ex', vo.engPan.positionX, p.x, now, 0.02, 0); setPc(vo, 'ey', vo.engPan.positionY, p.y + 0.4, now, 0.02, 0); setPc(vo, 'ez', vo.engPan.positionZ, p.z, now, 0.02, 0);
    setPc(vo, 'fx', vo.fxPan.positionX, p.x, now, 0.02, 0); setPc(vo, 'fy', vo.fxPan.positionY, p.y, now, 0.02, 0); setPc(vo, 'fz', vo.fxPan.positionZ, p.z, now, 0.02, 0);
    if (fw && num(fw.x, NaN) === fw.x && num(fw.y, NaN) === fw.y && num(fw.z, NaN) === fw.z) { vo.engPan.orientationX.value = -fw.x; vo.engPan.orientationY.value = -fw.y; vo.engPan.orientationZ.value = -fw.z; }
    const absorb = Math.max(900, Math.min(18000, 18000 * Math.exp(-d / 90)));
    setPc(vo, 'abs', vo.distLP.frequency, absorb, now, 0.1, 0.02);
    setPc(vo, 'abs2', vo.fxLP.frequency, absorb, now, 0.1, 0.02);
    const refE = isFocus ? 12 : 8, refF = isFocus ? 9 : 6;
    if (vo.engPan.refDistance !== refE) vo.engPan.refDistance = refE;
    if (vo.fxPan.refDistance !== refF) vo.fxPan.refDistance = refF;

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
    setPc(vo, 'rpm', vo.p.rpm, Math.max(60, this.rpmS * this.doppler * slowRate), now, 0.02, 0.002);
    setPc(vo, 'thr', vo.p.throttle, thr, now, 0.02, 0.01);
    setPc(vo, 'gain', vo.p.gain, gain, now, 0.05);
    const nit = car.nitroActive ? 1 : 0, det = isFocus || d < 30 ? 1 : 0, dm = num(dmg);
    if (vo.pv.cut !== cut) { vo.pv.cut = cut; vo.p.cut.value = cut; }
    if (vo.pv.nit !== nit) { vo.pv.nit = nit; vo.p.nitro.value = nit; }
    if (vo.pv.dmg === undefined || Math.abs(vo.pv.dmg - dm) > 0.01) { vo.pv.dmg = dm; vo.p.damage.value = dm; }
    if (vo.pv.det !== det) { vo.pv.det = det; vo.p.detail.value = det; }

    // ---- drivetrain whine
    const spd = Math.abs(num(car.speed));
    // FIX-AUDIO layer LOD: rolling road noise / gearbox whine / gravel of OTHER cars are inaudible past a few dozen metres
    const nearL = isFocus || d < 45, midL = isFocus || d < 70;
    const wg = car.wrecked || !nearL ? 0 : 0.022 * Math.min(1, spd / 18) * (0.35 + 0.65 * thr) * (isFocus ? 1 : 0.5);
    setPc(vo, 'whG', vo.whineG.gain, wg, now, 0.08);
    if (wg > 1e-4) setPc(vo, 'whF', vo.whine.frequency, Math.max(20, spd * 31 * this.doppler * slowRate), now, 0.05, 0.005);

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
    vo.setLoop(vo.squeal, sq * 0.5 * fxF, now, tc);
    if (vo.squeal.on) {
      setPc(vo, 'sqR', vo.squeal.src.playbackRate, (0.82 + 0.3 * this.squealS + 0.05 * Math.sin(now * 13 + this.sys.carSeed(car))) * this.doppler * slowRate, now, 0.05, 0.003);
      setPc(vo, 'sqF', vo.squeal.f.frequency, 900 + 600 * this.squealS, now, 0.05, 0.01);
    }
    const scrub = (1 - looseF) * cf * smooth(1.0, 4.5, latMax) * Math.min(1, sp / 8) * 0.25; // tyre scrub texture on asphalt
    const crunch = looseF * cf * Math.min(1, sp / 22 * 0.7 + slipAmt * 0.8) + scrub;
    vo.setLoop(vo.gravel, midL ? crunch * 0.32 * fxF : 0, now, tc);
    if (vo.gravel.on) setPc(vo, 'grR', vo.gravel.src.playbackRate, (0.7 + Math.min(0.6, sp / 40)) * slowRate, now, 0.1, 0.01);
    const roadAmt = cf * Math.min(1, sp / 35);
    vo.setLoop(vo.road, nearL ? roadAmt * (looseF > 0.5 ? 0.25 : 0.5) * (isFocus ? 1 : 0.6) : 0, now, tc);
    if (vo.road.on) setPc(vo, 'rdF', vo.road.f.frequency, 160 + sp * 9, now, 0.1, 0.01);
    // wind: only for the camera car (air rushing past the camera)
    const windAmt = isFocus ? Math.min(1, (sp / 45) * (sp / 45)) : 0;
    vo.setLoop(vo.wind, windAmt * 0.32 * (car.airborne ? 1.4 : 1), now, 0.08);
    if (vo.wind.on) setPc(vo, 'wdF', vo.wind.f.frequency, 350 + sp * 22, now, 0.1, 0.01);
    // scrape
    const scr = clamp01(num(car.scraping)) * (0.35 + 0.65 * Math.min(1, sp / 12));
    vo.setLoop(vo.scrape, scr * 0.7, now, 0.03);
    if (vo.scrape.on) setPc(vo, 'scR', vo.scrape.src.playbackRate, (0.75 + Math.min(0.6, sp / 30)) * slowRate, now, 0.05, 0.01);
    // nitro roar
    vo.setLoop(vo.nitro, nit * 0.33, now, nit ? 0.05 : 0.15);
    vo.setLoop(vo.nitroLow, nit * 0.45, now, nit ? 0.05 : 0.2);
    if (vo.nitro.on) setPc(vo, 'niF', vo.nitro.f.frequency, 1500 + Math.min(2500, sp * 40), now, 0.1, 0.01);
    // fire
    const burning = car.onFire !== undefined ? !!car.onFire : car.burning !== undefined ? !!car.burning : (car.wrecked || (car.health ?? 1) < 0.12);
    vo.setLoop(vo.fire, burning ? 0.45 : 0, now, 0.4);
  }
}
