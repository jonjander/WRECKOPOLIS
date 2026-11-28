// AUDIO: procedural engine synthesizer (AudioWorkletProcessor source, loaded via Blob URL).
//
// Model (per sample):
//   cylinder firing events at rpm/60 * cyl/2 with fixed per-cylinder timing/amplitude offsets (character) + random jitter
//   -> each firing injects an impulse into two cascaded one-pole "alpha" pulse shapers (blowdown pulse minus a slower
//      scavenging lobe = zero-DC exhaust pressure pulse), plus a combustion-noise burst
//   -> two fractional-delay waveguides (header + tailpipe, inverted open-end reflection, damped) = exhaust resonances
//   + intake roar (band-passed noise gated by the firing envelope, throttle dependent)
//   + mechanical valvetrain ticks, diesel combustion clatter, damaged-engine rattle, turbo whine
//   + backfire pops / crackles on lift-off at high rpm, rev-limiter ignition cut, shift cut
//   -> load-dependent soft saturation (growl) -> brightness low-pass -> DC blocker
// The main thread adds a per-character EQ (body resonances) and spatialization.
export const ENGINE_PROCESSOR_NAME = 'wreck-engine';

export const ENGINE_WORKLET_SOURCE = String.raw`
const PRESETS = {
  v8: { tw: 0.45, cyl: 8,  irr: 0.075, amp: 0.30, jit: 0.07, kOn: 0.075, kOff: 0.15, noise: 0.10, intake: 0.22, mech: 0.05, clatter: 0.0, p1: 0.95, p2: 2.7, g1: -0.62, g2: -0.52, mD: 0.45, m1: 0.75, m2: 0.65, drive: 2.1, damp: 0.30, crackle: 1.0, off: 0.42, turbo: 0.0, lp: 1.0, h: [0.8, 0.45, 0.2] },
  i4: { tw: 0.15, cyl: 4,  irr: 0.02,  amp: 0.08, jit: 0.05, kOn: 0.040, kOff: 0.09, noise: 0.30, intake: 0.38, mech: 0.12, clatter: 0.0, p1: 0.45, p2: 1.35, g1: -0.55, g2: -0.40, mD: 0.55, m1: 0.70, m2: 0.45, drive: 3.0, damp: 0.45, crackle: 0.75, off: 0.40, turbo: 0.0, lp: 1.25, h: [0.3, 0.5, 0.1] },
  v6: { tw: 0.3, cyl: 6,  irr: 0.045, amp: 0.16, jit: 0.05, kOn: 0.055, kOff: 0.12, noise: 0.16, intake: 0.30, mech: 0.08, clatter: 0.0, p1: 0.62, p2: 1.9,  g1: -0.58, g2: -0.46, mD: 0.5,  m1: 0.72, m2: 0.55, drive: 2.4, damp: 0.38, crackle: 0.9, off: 0.42, turbo: 0.0, lp: 1.1, h: [0.6, 0.35, 0.2] },
  i6: { tw: 0.1, cyl: 6,  irr: 0.01,  amp: 0.05, jit: 0.03, kOn: 0.060, kOff: 0.11, noise: 0.08, intake: 0.30, mech: 0.07, clatter: 0.0, p1: 0.72, p2: 2.1,  g1: -0.56, g2: -0.44, mD: 0.5,  m1: 0.72, m2: 0.6,  drive: 1.8, damp: 0.34, crackle: 0.5, off: 0.45, turbo: 0.0, lp: 0.95, h: [0.2, 0.3, 0.1] },
  v12: { tw: 0.1, cyl: 12, irr: 0.012, amp: 0.06, jit: 0.03, kOn: 0.034, kOff: 0.08, noise: 0.14, intake: 0.45, mech: 0.10, clatter: 0.0, p1: 0.34, p2: 1.15, g1: -0.6,  g2: -0.42, mD: 0.55, m1: 0.75, m2: 0.45, drive: 2.7, damp: 0.55, crackle: 0.8, off: 0.40, turbo: 0.0, lp: 1.4, h: [0.2, 0.4, 0.3] },
  boxer: { tw: 0.4, cyl: 4,  irr: 0.09,  amp: 0.26, jit: 0.06, kOn: 0.050, kOff: 0.12, noise: 0.18, intake: 0.32, mech: 0.09, clatter: 0.0, p1: 0.55, p2: 1.7,  g1: -0.6,  g2: -0.48, mD: 0.5,  m1: 0.75, m2: 0.55, drive: 2.4, damp: 0.36, crackle: 0.9, off: 0.42, turbo: 0.25, lp: 1.05, h: [0.9, 0.3, 0.1] },
  diesel: { tw: 0.25, cyl: 6,  irr: 0.025, amp: 0.12, jit: 0.08, kOn: 0.085, kOff: 0.14, noise: 0.18, intake: 0.20, mech: 0.16, clatter: 0.95, p1: 0.8, p2: 2.3,  g1: -0.5,  g2: -0.45, mD: 0.6,  m1: 0.65, m2: 0.55, drive: 1.7, damp: 0.25, crackle: 0.0, off: 0.55, turbo: 0.6, lp: 0.8, h: [0.4, 0.3, 0.2] },
};
const BUF = 8192, MASK = BUF - 1;

class WreckEngine extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 800, minValue: 0, maxValue: 30000, automationRate: 'k-rate' },
      { name: 'throttle', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'gain', defaultValue: 0, minValue: 0, maxValue: 8, automationRate: 'k-rate' },
      { name: 'cut', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'nitro', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'damage', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'detail', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.fs = sampleRate; this.invFs = 1 / sampleRate;
    this.seed = ((o.seed || 0x9e3779b9) >>> 0) || 1;
    this.alive = true; this.extLimiter = false;
    this.buf1 = new Float32Array(BUF); this.buf2 = new Float32Array(BUF); this.w1 = 0; this.w2 = 0;
    this.ampK = new Float32Array(16); this.irrK = new Float32Array(16); this.wK = new Float32Array(16);
    this.reset();
    this.setChar(o.character || 'v8', o.cylinders || 0, o.redline || 6500, o.idle || 800);
    this.port.onmessage = (e) => { try { this.onMsg(e.data); } catch (err) {} };
  }

  reset() {
    this.rpm = 800; this.thr = 0; this.g = 0; this.cutS = 0; this.nit = 0; this.dmg = 0;
    this.toNext = 0.5; this.next = 0; this.carry = 0;
    this.s1a = 0; this.s1b = 0; this.s2a = 0; this.s2b = 0; this.s3a = 0; this.s3b = 0; this.s4a = 0; this.s4b = 0; this.carryB = 0;
    this.nEnv = 0; this.fEnv = 0; this.popEnv = 0; this.popBudget = 0; this.tick = 0; this.clk = 0; this.rattle = 0;
    this.lp1 = 0; this.lp2 = 0; this.nlp = 0;
    this.iLow = 0; this.iBand = 0; this.cLow = 0; this.cBand = 0; this.rLow = 0; this.rBand = 0; this.tHp = 0; this.tPrev = 0;
    this.outLp = 0; this.dcX = 0; this.dcY = 0; this.limPh = 0; this.limCut = 0; this.limSm = 0;
    this.wander = 0; this.wanderT = 0;
    this.prevThr = 0; this.turboPh = 0; this.turboSpool = 0; this.bov = 0; this.whinePh = 0;
    this.buf1.fill(0); this.buf2.fill(0);
  }

  rnd() { // xorshift32 -> [-1, 1)
    let x = this.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.seed = x >>> 0;
    return (this.seed / 2147483648) - 1;
  }
  rnd01() { return (this.rnd() + 1) * 0.5; }

  setChar(name, cylinders, redline, idle) {
    const p = PRESETS[name] || PRESETS.v8;
    this.c = p; this.charName = name;
    this.cyl = Math.max(1, Math.min(16, cylinders | 0 || p.cyl));
    this.redline = redline > 1000 ? redline : 6500;
    this.idle = idle > 200 ? idle : 800;
    const N = this.cyl;
    // Fixed per-cylinder timing + amplitude offsets: harmonics of the engine cycle (rpm/120) -> lumpy character.
    const ph1 = this.rnd01() * 6.283, ph2 = this.rnd01() * 6.283, ph3 = this.rnd01() * 6.283;
    for (let k = 0; k < N; k++) {
      const x = (k / N) * 6.283185307;
      const pat = p.h[0] * Math.cos(x + ph1) + p.h[1] * Math.cos(2 * x + ph2) + p.h[2] * Math.cos(3 * x + ph3);
      this.ampK[k] = Math.max(0.2, 1 + p.amp * (pat + 0.35 * this.rnd()));
      this.irrK[k] = p.irr * (0.7 * Math.sin(x * 2 + ph3) + 0.6 * this.rnd());
      // per-cylinder exhaust runner timbre: share of the pulse that goes to the sharp vs. the soft shaper
      this.wK[k] = Math.max(0, Math.min(1, 0.6 + p.tw * (0.8 * Math.cos(x + ph2) + 0.5 * this.rnd())));
    }
    this.irrK[0] = 0;
    // waveguide lengths (seconds of round trip): L meters, c ~ 400 m/s hot exhaust gas
    this.d1Base = (2 * p.p1 / 400) * this.fs;
    this.d2Base = (2 * p.p2 / 400) * this.fs;
    this.lp1 = 0; this.lp2 = 0;
  }

  onMsg(m) {
    if (!m) return;
    if (m.type === 'char') { if (m.seed) this.seed = (m.seed >>> 0) || 1; this.setChar(m.character, m.cylinders, m.redline, m.idle); if (m.reset) { this.reset(); if (m.rpm) this.rpm = m.rpm; } }
    else if (m.type === 'pop') { this.popEnv = Math.max(this.popEnv, m.amount || 1); this.carry += (m.amount || 1) * 0.8; }
    else if (m.type === 'crackle') { this.popBudget = Math.max(this.popBudget, m.amount || 1); }
    else if (m.type === 'extLimiter') { this.extLimiter = !!m.on; }
    else if (m.type === 'kill') { this.alive = false; }
  }

  readFrac(buf, w, d) {
    const di = d | 0, fr = d - di;
    const i0 = (w - di) & MASK, i1 = (w - di - 1) & MASK;
    return buf[i0] + (buf[i1] - buf[i0]) * fr;
  }

  process(inputs, outputs, params) {
    const outCh = outputs[0];
    if (!outCh || !outCh.length) return this.alive;
    const out = outCh[0];
    const n = out.length;
    const gainT = params.gain[0];
    if (gainT <= 0.00001 && this.g <= 0.00001) {
      out.fill(0);
      for (let ch = 1; ch < outCh.length; ch++) outCh[ch].fill(0);
      this.g = 0;
      return this.alive;
    }
    const c = this.c, N = this.cyl, fs = this.fs, invFs = this.invFs;
    const rpmT = Math.max(60, params.rpm[0]);
    const thrT = Math.min(1, Math.max(0, params.throttle[0]));
    const cutT = params.cut[0], nitT = params.nitro[0], dmgT = params.damage[0];
    const detail = params.detail[0];
    const full = detail > 0.5;
    // per-block smoothing coefficients
    const kR = 1 - Math.exp(-invFs / 0.012), kT = 1 - Math.exp(-invFs / 0.03), kG = 1 - Math.exp(-invFs / 0.02);
    const rpmN0 = Math.min(1.2, this.rpm / this.redline);

    // Lift-off detection -> crackle budget (backfire window)
    if (this.prevThr > 0.45 && thrT < 0.15 && rpmN0 > 0.5) { this.popBudget = Math.min(1.3, this.popBudget + 0.6 + rpmN0 * 0.6); this.bov = c.turbo * Math.min(1, this.turboSpool * 1.5); }
    this.prevThr = thrT;
    this.popBudget *= Math.exp(-n * invFs / 0.9);
    if (thrT > 0.3) this.popBudget *= 0.5;

    // Rev limiter: ignition cut toggling at ~14 Hz when banging the limiter
    const atLimit = !this.extLimiter && this.rpm > this.redline * 0.975 && thrT > 0.5;
    this.limPh += n * invFs * 13;
    if (this.limPh >= 1) this.limPh -= 1;
    const limGate = atLimit && this.limPh < 0.45 ? 1 : 0;

    // pulse shaper coefficients (depend on firing period and throttle)
    const fire = Math.max(1, this.rpm) / 60 * N / 2;
    const period = 1 / fire;
    const k = c.kOff + (c.kOn - c.kOff) * Math.min(1, this.thr * 1.2 + this.nit * 0.3);
    // pulse width follows the firing period but is capped so idle keeps crisp, individual exhaust "putts"
    const tauMax = 0.0006 + 0.0008 * (1 - Math.min(1, this.thr));
    const tau1 = Math.max(1.3 * invFs, Math.min(tauMax, k * period)), tau2 = tau1 * 3.2;
    const a1 = Math.exp(-invFs / tau1), a2 = Math.exp(-invFs / tau2);
    const norm = 2.718 * tau1 * fs;
    const tau3 = tau1 * 2.2, tau4 = tau3 * 3.2, a3 = Math.exp(-invFs / tau3), a4 = Math.exp(-invFs / tau4), normB = 2.718 * tau3 * fs;
    const dN = Math.exp(-invFs / Math.max(0.0004, period * 0.32));
    const dF = Math.exp(-invFs / Math.max(0.0006, period * 0.55));
    const dPop = Math.exp(-invFs / 0.018), dTick = Math.exp(-invFs / 0.00035), dClk = Math.exp(-invFs / 0.0022), dRat = Math.exp(-invFs / 0.02);
    // waveguides: delay grows slightly cooler (longer) off-throttle; gas temperature
    const temp = 1 - 0.06 * this.thr - 0.03 * rpmN0;
    const d1 = Math.min(BUF - 4, Math.max(2, this.d1Base * temp)), d2 = Math.min(BUF - 4, Math.max(2, this.d2Base * temp));
    const damp = c.damp, g1 = c.g1, g2 = c.g2;
    // intake band-pass (SVF) center follows rpm
    const fI = Math.min(0.45 * fs, 450 + this.rpm * 0.28 * (1 + this.nit * 0.3));
    const fIc = 2 * Math.sin(Math.PI * fI / fs), qI = 0.7;
    const fCl = 2 * Math.sin(Math.PI * 2300 / fs), qCl = 0.22;
    const fRa = 2 * Math.sin(Math.PI * (520 + 300 * this.dmg) / fs), qRa = 0.18;
    // output brightness
    const lpF = Math.min(0.45 * fs, (1300 + 3800 * Math.pow(this.thr, 0.8) + 1800 * rpmN0 + 2500 * this.nit) * c.lp * (full ? 1 : 0.6));
    const aLp = 1 - Math.exp(-2 * Math.PI * lpF / fs);
    const dcR = 1 - 2 * Math.PI * 22 / fs;
    const drive = c.drive * (0.5 + 0.7 * this.thr) * (1 + 0.6 * this.nit) * (1 + 0.25 * this.dmg);
    const outNorm = 0.55 / (0.35 + 0.45 * drive);
    const offLvl = c.off;
    // turbo
    this.turboSpool += ((this.thr * rpmN0) - this.turboSpool) * Math.min(1, n * invFs * 1.6);
    const turboF = 1800 + 5200 * this.turboSpool, turboA = c.turbo * 0.05 * this.turboSpool * this.turboSpool;
    const dBov = Math.exp(-invFs / 0.18);

    // idle hunting: the idle-speed controller makes rpm wander slowly around the target
    if (this.rnd01() < n * invFs / 0.35) this.wanderT = this.rnd() * 0.018 * (1 + 2 * this.dmg);
    this.wander += (this.wanderT - this.wander) * Math.min(1, n * invFs * 4);
    const idleness = Math.max(0, 1 - Math.abs(this.rpm - this.idle) / (this.idle * 0.6)) * (1 - this.thr);
    const asym = 0.12 + 0.18 * this.thr; // a touch of even-harmonic grit, more under load
    for (let i = 0; i < n; i++) {
      this.rpm += (rpmT - this.rpm) * kR;
      this.thr += (thrT - this.thr) * kT;
      this.g += (gainT - this.g) * kG;
      this.cutS += (Math.max(cutT, limGate) - this.cutS) * 0.004;
      this.nit += (nitT - this.nit) * 0.0005;
      this.dmg += (dmgT - this.dmg) * 0.0005;

      const rpmEff = this.rpm * (1 - 0.03 * this.cutS) * (1 + this.wander * idleness);
      const du = rpmEff / 60 * N / 2 * invFs; // firing intervals per sample
      let exc = this.carry; this.carry = 0;
      let excB = this.carryB; this.carryB = 0;
      this.toNext -= du;
      if (this.toNext <= 0) {
        const frac = Math.min(1, -this.toNext / du);
        const kk = this.next;
        const rN = Math.min(1.2, this.rpm / this.redline);
        let lvl = offLvl + (1 - offLvl) * this.thr;
        lvl *= 1 + 0.35 * this.nit;
        // misfires: off-throttle burble, damage
        const pm = this.dmg * 0.22 + (this.thr < 0.12 ? 0.05 * rN : 0);
        if (this.rnd01() < pm) lvl *= 0.15;
        lvl *= 1 - 0.85 * this.cutS;
        const lump = 1 - 0.55 * Math.min(1, rN);       // lumpy at idle, smoother at high revs
        const A = (1 + (this.ampK[kk] - 1) * lump) * (1 + c.jit * this.rnd() * (1 + this.dmg * 2)) * lvl;
        const w = this.wK[kk], Ab = A * (1 - w) * 1.25, Aa = A * w;
        exc += Aa * (1 - frac); this.carry += Aa * frac;
        excB += Ab * (1 - frac); this.carryB += Ab * frac;
        this.nEnv = A; this.fEnv = 1;
        if (full) {
          this.tick = c.mech * (0.35 + 0.8 * rN) * (0.6 + 0.4 * this.rnd01());
          if (c.clatter > 0) this.clk = c.clatter * (0.55 + 0.45 * this.rnd01()) * (1.1 - 0.5 * rN) * (0.6 + 0.4 * this.thr);
          if (this.dmg > 0.25 && this.rnd01() < this.dmg * 0.25) this.rattle = this.dmg * (0.5 + 0.5 * this.rnd01());
        }
        // backfire pops / crackle on overrun
        if (c.crackle > 0 && this.thr < 0.2 && this.popBudget > 0.02 && rN > 0.25 && this.rnd01() < this.popBudget * c.crackle * 0.32) {
          let pa = 0.25 + 0.75 * this.rnd01() * this.popBudget;
          if (this.rnd01() < 0.1 * this.popBudget) pa *= 2.4;
          this.popEnv = Math.max(this.popEnv, pa);
          exc += pa * 1.2;
        }
        // advance to next cylinder with fixed + random timing irregularity
        const nk = (kk + 1) % N;
        this.next = nk;
        this.toNext += Math.max(0.3, 1 + (this.irrK[nk] - this.irrK[kk]) * lump + c.jit * 0.25 * this.rnd() * (1 + this.dmg * 3));
      }

      // exhaust pulse: blowdown (fast alpha) minus scavenging lobe (slow alpha) -> zero DC
      const e = exc * norm;
      this.s1a = a1 * this.s1a + (1 - a1) * e; this.s1b = a1 * this.s1b + (1 - a1) * this.s1a;
      this.s2a = a2 * this.s2a + (1 - a2) * e; this.s2b = a2 * this.s2b + (1 - a2) * this.s2a;
      const eB = excB * normB;
      this.s3a = a3 * this.s3a + (1 - a3) * eB; this.s3b = a3 * this.s3b + (1 - a3) * this.s3a;
      this.s4a = a4 * this.s4a + (1 - a4) * eB; this.s4b = a4 * this.s4b + (1 - a4) * this.s4a;
      const pulse = this.s1b - this.s2b + this.s3b - this.s4b;

      // combustion noise burst (rasp)
      this.nEnv *= dN; this.fEnv *= dF;
      const wn = this.rnd();
      this.nlp += (wn - this.nlp) * 0.55;
      let src = pulse + this.nlp * this.nEnv * c.noise * (0.35 + 0.65 * this.thr) * 1.6;
      // backfire pop: sharp noise crack
      if (this.popEnv > 0.0005) { src += this.rnd() * this.popEnv * 1.4; this.popEnv *= dPop; }

      // waveguide 1 (header) + 2 (tailpipe)
      const r1 = this.readFrac(this.buf1, this.w1, d1);
      this.lp1 += (r1 - this.lp1) * damp;
      const y1 = src + g1 * this.lp1;
      this.buf1[this.w1] = y1; this.w1 = (this.w1 + 1) & MASK;
      let mix = c.mD * src + c.m1 * y1;
      if (full) {
        const r2 = this.readFrac(this.buf2, this.w2, d2);
        this.lp2 += (r2 - this.lp2) * damp * 0.8;
        const y2 = y1 * 0.8 + g2 * this.lp2;
        this.buf2[this.w2] = y2; this.w2 = (this.w2 + 1) & MASK;
        mix += c.m2 * y2;

        // intake roar: SVF band-pass noise gated by firing envelope
        const xin = this.rnd();
        this.iLow += fIc * this.iBand; const iHigh = xin - this.iLow - qI * this.iBand; this.iBand += fIc * iHigh;
        mix += this.iBand * c.intake * (0.12 + 0.88 * this.fEnv) * (0.15 + Math.pow(this.thr, 1.4)) * (1 + this.nit) * 0.9;

        // valvetrain tick (high-passed noise click)
        if (this.tick > 0.0005) {
          const tn = this.rnd() * this.tick; this.tHp = 0.7 * (this.tHp + tn - this.tPrev); this.tPrev = tn;
          mix += this.tHp * 0.5; this.tick *= dTick;
        }
        // diesel clatter (resonant knock)
        if (this.clk > 0.0005) {
          const xc = this.rnd() * this.clk;
          this.cLow += fCl * this.cBand; const cH = xc - this.cLow - qCl * this.cBand; this.cBand += fCl * cH;
          mix += this.cBand * 0.5; this.clk *= dClk;
        }
        // damaged engine rattle
        if (this.rattle > 0.0005) {
          const xr = this.rnd() * this.rattle;
          this.rLow += fRa * this.rBand; const rH = xr - this.rLow - qRa * this.rBand; this.rBand += fRa * rH;
          mix += this.rBand * 0.45; this.rattle *= dRat;
        }
        // turbo whine + blow-off hiss
        if (turboA > 0.00005 || this.bov > 0.001) {
          this.turboPh += turboF * invFs; if (this.turboPh > 1) this.turboPh -= 1;
          mix += Math.sin(this.turboPh * 6.283185307) * turboA;
          if (this.bov > 0.001) { mix += this.rnd() * this.bov * 0.12; this.bov *= dBov; }
        }
      }

      // load-dependent saturation -> growl
      let y = mix * drive;
      y += asym * y * y * (y > -2 && y < 2 ? 1 : 0);
      y = y / (1 + Math.abs(y)) * 1.5;
      y = Math.tanh(y);
      // brightness + DC block
      this.outLp += (y - this.outLp) * aLp;
      const dc = this.outLp - this.dcX + dcR * this.dcY; this.dcX = this.outLp; this.dcY = dc;
      out[i] = dc * outNorm * this.g * (0.42 + 0.58 * this.thr + 0.3 * this.popEnv) * (0.78 + 0.3 * Math.min(1, this.rpm / this.redline));
    }
    // guard against NaN blowups
    if (!(this.outLp === this.outLp) || !(this.s3b === this.s3b) || !(this.lp1 === this.lp1) || !(this.lp2 === this.lp2) || !(this.dcY === this.dcY)) { this.reset(); out.fill(0); }
    for (let ch = 1; ch < outCh.length; ch++) outCh[ch].set(out);
    return this.alive;
  }
}
registerProcessor('wreck-engine', WreckEngine);

// Debug recorder (--audioRecord): forwards stereo blocks of its input to the main thread.
class WreckRecorder extends AudioWorkletProcessor {
  constructor() { super(); this.on = true; this.port.onmessage = (e) => { if (e.data === 'stop') this.on = false; }; }
  process(inputs) {
    const inp = inputs[0];
    if (this.on && inp && inp.length) {
      const l = inp[0], r = inp[1] || inp[0];
      this.port.postMessage([l.slice(0), r.slice(0)]);
    }
    return this.on;
  }
}
registerProcessor('wreck-recorder', WreckRecorder);
`;
