// AUDIO: procedural one-shot synthesis + loop buffer generators.
// Every one-shot is a function (ctx, out, t, R, p) that builds a node graph on ANY BaseAudioContext
// (live AudioContext or OfflineAudioContext). The SfxBank pre-renders variants offline at boot so runtime
// playback is just an AudioBufferSourceNode (cheap, no CPU spikes in 20-car pileups); until the bank is ready
// the same function is run live.
//   R = seeded random () => [0,1)    p = optional params

// ------------------------------------------------------------------ helpers
const NOISE = new WeakMap();
export function noiseBuf(ctx) {
  let b = NOISE.get(ctx);
  if (!b) {
    const len = Math.floor(ctx.sampleRate * 2);
    b = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = b.getChannelData(0);
    let s = 22222;
    for (let i = 0; i < len; i++) { s = (s * 1664525 + 1013904223) >>> 0; d[i] = s / 2147483648 - 1; }
    NOISE.set(ctx, b);
  }
  return b;
}
const CURVES = new Map();
function shaperCurve(amount) {
  const key = Math.round(amount * 10);
  let c = CURVES.get(key);
  if (!c) {
    c = new Float32Array(1024);
    const k = Math.max(0.1, amount);
    for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(x * k) / Math.tanh(k); }
    CURVES.set(key, c);
  }
  return c;
}
export function shaper(ctx, amount) { const w = ctx.createWaveShaper(); w.curve = shaperCurve(amount); w.oversample = '2x'; return w; }
function noise(ctx, t, dur, R) {
  const s = ctx.createBufferSource(); s.buffer = noiseBuf(ctx); s.loop = true;
  s.start(t, R() * 1.8); s.stop(t + dur + 0.05); return s;
}
function osc(ctx, type, f, t, dur) {
  const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); o.start(t); o.stop(t + dur + 0.05); return o;
}
function filt(ctx, type, f, q = 0.707) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
/** Gain with percussive envelope; decay = time to -60 dB. */
function env(ctx, t, peak, attack, decay, hold = 0) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + Math.max(0.0005, attack));
  if (hold > 0) g.gain.setValueAtTime(peak, t + attack + hold);
  g.gain.setTargetAtTime(0, t + attack + hold, Math.max(0.001, decay / 6.9));
  return g;
}
function chain(...n) { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; }
const rr = (R, a, b) => a + (b - a) * R();

// ------------------------------------------------------------------ building blocks
function thump(ctx, out, t, R, amp = 1, f = 70, decay = 0.35) {
  const o = osc(ctx, 'sine', f * 2.2, t, decay + 0.1);
  o.frequency.exponentialRampToValueAtTime(f, t + 0.04);
  o.frequency.exponentialRampToValueAtTime(f * 0.7, t + decay);
  chain(o, env(ctx, t, amp, 0.002, decay), out);
  const n = noise(ctx, t, 0.08, R);
  chain(n, filt(ctx, 'lowpass', 900), env(ctx, t, amp * 0.6, 0.001, 0.06), out);
}
function metalResonators(ctx, out, t, R, amp, decay, base = 1, count = 6) {
  const modes = [1, 2.31, 3.17, 4.53, 5.9, 7.62, 9.2, 11.4];
  const f0 = rr(R, 380, 560) * base;
  const n = noise(ctx, t, decay + 0.1, R);
  const exc = env(ctx, t, 1, 0.001, Math.min(0.12, decay * 0.4));
  n.connect(exc);
  const sum = ctx.createGain(); sum.gain.value = amp;
  for (let i = 0; i < count; i++) {
    const f = f0 * modes[i] * rr(R, 0.94, 1.06);
    if (f > 12000) break;
    const b = filt(ctx, 'bandpass', f, rr(R, 18, 40));
    const g = env(ctx, t, 6.5 / (1 + i * 0.35), 0.001, decay * (1.2 - i * 0.1));
    exc.connect(b); chain(b, g, sum);
  }
  sum.connect(out);
}
function crumple(ctx, out, t, R, amp, dur, density = 40, fLo = 900, fHi = 4200) {
  // granular crunch: many short noise grains through random band-passes -> metal tearing/crumpling texture
  const bus = ctx.createGain(); bus.gain.value = amp;
  const sh = shaper(ctx, 3); chain(bus, sh, out);
  const n = Math.max(3, Math.floor(density * dur));
  for (let i = 0; i < n; i++) {
    const tt = t + Math.pow(R(), 1.6) * dur;
    const s = noise(ctx, tt, 0.04, R);
    chain(s, filt(ctx, 'bandpass', rr(R, fLo, fHi), rr(R, 2, 7)), env(ctx, tt, rr(R, 0.2, 1) * (1 - (tt - t) / (dur * 1.3)), 0.0008, rr(R, 0.012, 0.05)), bus);
  }
}
function pings(ctx, out, t, R, amp, count, spread, fLo, fHi, decLo = 0.04, decHi = 0.15, type = 'sine') {
  for (let i = 0; i < count; i++) {
    const tt = t + Math.pow(R(), 1.4) * spread;
    const f = rr(R, fLo, fHi);
    const o = osc(ctx, type, f, tt, decHi + 0.05);
    const a = amp * rr(R, 0.25, 1) * (1 - 0.6 * (tt - t) / spread);
    chain(o, env(ctx, tt, a, 0.0005, rr(R, decLo, decHi)), out);
  }
}

// ------------------------------------------------------------------ formant voices (screams, grunts, crowd)
const VOWELS = {
  a: [[800, 1], [1150, 0.5], [2900, 0.25]],
  e: [[400, 1], [1600, 0.45], [2700, 0.3]],
  i: [[300, 1], [2300, 0.4], [3000, 0.3]],
  o: [[450, 1], [800, 0.6], [2830, 0.15]],
  u: [[325, 1], [700, 0.35], [2530, 0.1]],
  aw: [[570, 1], [840, 0.6], [2410, 0.2]],
  uh: [[600, 1], [1170, 0.5], [2390, 0.2]],
  n: [[250, 1], [1800, 0.15], [2700, 0.1]],
};
/**
 * f0: [[time, hz], ...] (relative seconds), vowels: [[time, 'a'], ...], amp: [[time, gain], ...]
 */
export function formantVoice(ctx, out, t, R, { f0, vowels, amp, dur, vib = 6, vibDepth = 0.03, breath = 0.15, rasp = 2, shift = 1, type = 'sawtooth' }) {
  const src = ctx.createGain(); src.gain.value = 1;
  const o1 = osc(ctx, type, f0[0][1], t, dur), o2 = osc(ctx, type, f0[0][1] * 1.006, t, dur);
  for (const [tt, f] of f0) { o1.frequency.linearRampToValueAtTime(f, t + tt); o2.frequency.linearRampToValueAtTime(f * 1.006, t + tt); }
  const lfo = osc(ctx, 'sine', vib, t, dur);
  const lg = ctx.createGain(); lg.gain.value = f0[0][1] * vibDepth;
  lfo.connect(lg); lg.connect(o1.frequency); lg.connect(o2.frequency);
  const o2g = ctx.createGain(); o2g.gain.value = 0.6;
  o1.connect(src); chain(o2, o2g, src);
  const tilt = filt(ctx, 'lowpass', 3500, 0.5);
  src.connect(tilt);
  const n = noise(ctx, t, dur, R);
  const ng = ctx.createGain(); ng.gain.value = breath;
  chain(n, filt(ctx, 'highpass', 500), ng);
  const sum = ctx.createGain(); sum.gain.value = 1;
  const v0 = VOWELS[vowels[0][1]] || VOWELS.a;
  for (let k = 0; k < 3; k++) {
    const b = filt(ctx, 'bandpass', v0[k][0] * shift, v0[k][0] / (70 + k * 40));
    const g = ctx.createGain(); g.gain.value = v0[k][1] * (k === 0 ? 1 : 1.6);
    for (const [tt, vn] of vowels) {
      const v = VOWELS[vn] || VOWELS.a;
      b.frequency.linearRampToValueAtTime(v[k][0] * shift, t + tt);
      g.gain.linearRampToValueAtTime(v[k][1] * (k === 0 ? 1 : 1.6), t + tt);
    }
    tilt.connect(b); ng.connect(b); chain(b, g, sum);
  }
  const ag = ctx.createGain();
  ag.gain.setValueAtTime(0, t);
  for (const [tt, a] of amp) ag.gain.linearRampToValueAtTime(a, t + tt);
  chain(sum, shaper(ctx, rasp), ag, out);
}

// ------------------------------------------------------------------ sound definitions
// gain: playback gain multiplier after peak-normalization to ~0.9; bus: 'sfx' (world) | 'ui'
export const SFX = {
  // ---- impacts
  thump: { dur: 0.6, variants: 3, gain: 0.9, fn(ctx, out, t, R) { thump(ctx, out, t, R, 1, rr(R, 55, 85), rr(R, 0.25, 0.4)); } },
  crunch_light: { dur: 0.7, variants: 4, gain: 0.7, fn(ctx, out, t, R) {
    metalResonators(ctx, out, t, R, 0.5, rr(R, 0.25, 0.45), rr(R, 1, 1.5), 5);
    crumple(ctx, out, t, R, 0.5, 0.15, 60, 1200, 5000);
    thump(ctx, out, t, R, 0.5, rr(R, 80, 110), 0.15);
  } },
  crunch_heavy: { dur: 1.6, variants: 4, gain: 1.25, fn(ctx, out, t, R) {
    thump(ctx, out, t, R, 1, rr(R, 45, 65), 0.55);
    metalResonators(ctx, out, t, R, 0.7, rr(R, 0.7, 1.1), rr(R, 0.6, 0.9), 7);
    metalResonators(ctx, out, t + rr(R, 0.02, 0.06), R, 0.4, rr(R, 0.4, 0.7), rr(R, 1.3, 1.8), 5);
    crumple(ctx, out, t, R, 0.9, rr(R, 0.35, 0.6), 70, 700, 4500);
    pings(ctx, out, t + 0.08, R, 0.12, 8, 0.9, 2500, 7000);
  } },
  tinkle: { dur: 1.2, variants: 3, gain: 0.45, fn(ctx, out, t, R) {
    pings(ctx, out, t, R, 0.3, 14, 1.0, 1800, 7500, 0.03, 0.12, 'triangle');
    crumple(ctx, out, t, R, 0.2, 0.8, 25, 3000, 8000);
  } },
  glass: { dur: 1.4, variants: 3, gain: 0.85, fn(ctx, out, t, R) {
    const n = noise(ctx, t, 0.5, R);
    chain(n, filt(ctx, 'highpass', 2200), env(ctx, t, 1, 0.0008, 0.09), out);
    chain(noise(ctx, t, 1.0, R), filt(ctx, 'highpass', 4500), env(ctx, t, 0.35, 0.002, 0.6), out);
    pings(ctx, out, t, R, 0.45, 34, 0.7, 2600, 9500, 0.02, 0.1);
    pings(ctx, out, t + 0.15, R, 0.25, 14, 1.0, 3000, 8000, 0.02, 0.08, 'triangle');
  } },
  wood: { dur: 1.0, variants: 3, gain: 0.85, fn(ctx, out, t, R) {
    chain(noise(ctx, t, 0.2, R), filt(ctx, 'bandpass', rr(R, 1000, 1600), 1.5), env(ctx, t, 1, 0.0006, 0.04), out);
    const n = noise(ctx, t, 0.4, R); const e = env(ctx, t, 1, 0.001, 0.05); n.connect(e);
    for (const f of [rr(R, 160, 220), rr(R, 380, 470), rr(R, 700, 850), rr(R, 1200, 1400)]) chain(e, filt(ctx, 'bandpass', f, 9), env(ctx, t, 2.2, 0.001, rr(R, 0.12, 0.25)), out);
    crumple(ctx, out, t + 0.02, R, 0.45, rr(R, 0.25, 0.45), 45, 1400, 3800);
    thump(ctx, out, t, R, 0.45, 90, 0.15);
  } },
  plastic: { dur: 0.9, variants: 3, gain: 0.7, fn(ctx, out, t, R) {
    let tt = t, a = 1, gap = rr(R, 0.08, 0.14);
    const f = rr(R, 900, 1600);
    for (let i = 0; i < 6; i++) {
      chain(noise(ctx, tt, 0.06, R), filt(ctx, 'bandpass', f * rr(R, 0.85, 1.2), 5), env(ctx, tt, a, 0.0005, 0.05), out);
      chain(osc(ctx, 'triangle', f * 0.5 * rr(R, 0.9, 1.1), tt, 0.06), env(ctx, tt, a * 0.25, 0.0005, 0.04), out);
      tt += gap; gap *= 0.72; a *= 0.6;
    }
  } },
  clang: { dur: 1.8, variants: 3, gain: 0.7, fn(ctx, out, t, R) {
    const f0 = rr(R, 260, 520);
    const ratios = [1, 2.76, 5.4, 8.93, 13.3];
    ratios.forEach((r, i) => chain(osc(ctx, 'sine', f0 * r * rr(R, 0.98, 1.02), t, 1.6), env(ctx, t, 0.5 / (1 + i * 0.6), 0.001, 1.5 - i * 0.25), out));
    chain(noise(ctx, t, 0.1, R), filt(ctx, 'bandpass', 3000, 1), env(ctx, t, 0.6, 0.0005, 0.03), out);
  } },
  concrete: { dur: 1.2, variants: 3, gain: 0.85, fn(ctx, out, t, R) {
    thump(ctx, out, t, R, 1, rr(R, 40, 55), 0.4);
    chain(noise(ctx, t, 0.8, R), filt(ctx, 'lowpass', 1400), env(ctx, t, 0.7, 0.002, 0.45), out);
    crumple(ctx, out, t + 0.05, R, 0.5, 0.7, 35, 300, 1600);
  } },
  water: { dur: 3.2, variants: 2, gain: 0.6, fn(ctx, out, t, R) {
    const n = noise(ctx, t, 3.2, R);
    const b = filt(ctx, 'bandpass', 900, 0.8);
    b.frequency.setValueAtTime(500, t); b.frequency.linearRampToValueAtTime(1400, t + 0.4); b.frequency.linearRampToValueAtTime(900, t + 3);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.15); g.gain.setValueAtTime(0.9, t + 2.2); g.gain.linearRampToValueAtTime(0, t + 3.1);
    chain(n, b, g, out);
    chain(noise(ctx, t, 3.2, R), filt(ctx, 'highpass', 3500), env(ctx, t, 0.3, 0.05, 3, 1.5), out);
    crumple(ctx, out, t, R, 0.3, 2.8, 30, 600, 2500);
  } },
  // ---- explosions
  explosion: { dur: 5.0, variants: 3, gain: 1.7, fn(ctx, out, t, R) {
    const mix = ctx.createGain(); mix.gain.value = 1;
    const dl = ctx.createDelay(1.5); dl.delayTime.value = rr(R, 0.28, 0.4);
    const fb = ctx.createGain(); fb.gain.value = 0.32; const dlp = filt(ctx, 'lowpass', 900);
    chain(mix, dl, dlp, fb, dl); const wet = ctx.createGain(); wet.gain.value = 0.55; chain(dlp, wet, out);
    mix.connect(out);
    // sub-bass boom
    const o = osc(ctx, 'sine', 90, t, 2.6);
    o.frequency.exponentialRampToValueAtTime(36, t + 0.35); o.frequency.exponentialRampToValueAtTime(24, t + 2.2);
    chain(o, shaper(ctx, 2.5), env(ctx, t, 1.2, 0.004, 2.2), mix);
    // body: distorted low noise burst with closing low-pass
    const n = noise(ctx, t, 3.5, R);
    const lp = filt(ctx, 'lowpass', 4000, 0.9); lp.frequency.setValueAtTime(5000, t); lp.frequency.exponentialRampToValueAtTime(260, t + 1.6);
    chain(n, lp, shaper(ctx, 4), env(ctx, t, 0.9, 0.003, 3.0), mix);
    // initial crack
    chain(noise(ctx, t, 0.15, R), filt(ctx, 'highpass', 900), env(ctx, t, 1, 0.0005, 0.12), mix);
    // fire crackle
    for (let i = 0; i < 70; i++) {
      const tt = t + 0.15 + Math.pow(R(), 1.3) * 3.2;
      chain(noise(ctx, tt, 0.03, R), filt(ctx, 'bandpass', rr(R, 900, 4500), 2.5), env(ctx, tt, rr(R, 0.1, 0.5) * (1.2 - (tt - t) / 3.5), 0.0005, rr(R, 0.008, 0.03)), mix);
    }
    // debris rain: clunks + tinks
    for (let i = 0; i < 20; i++) {
      const tt = t + rr(R, 0.6, 3.8);
      if (R() < 0.5) metalResonators(ctx, mix, tt, R, rr(R, 0.05, 0.16), rr(R, 0.15, 0.4), rr(R, 1.2, 2.5), 4);
      else chain(noise(ctx, tt, 0.05, R), filt(ctx, 'bandpass', rr(R, 300, 1200), 4), env(ctx, tt, rr(R, 0.1, 0.35), 0.001, 0.06), mix);
    }
    pings(ctx, mix, t + 0.4, R, 0.08, 18, 3, 2500, 8000);
  } },
  // ---- people
  scream: { dur: 2.0, variants: 5, gain: 0.9, fn(ctx, out, t, R, p) {
    const v = p && p.variant !== undefined ? p.variant : Math.floor(R() * 5);
    const sh = rr(R, 1.05, 1.3);
    if (v === 0) formantVoice(ctx, out, t, R, { dur: 1.8, shift: sh, f0: [[0, 300], [0.12, 560], [1.1, 520], [1.7, 300]], vowels: [[0, 'a'], [1.2, 'a'], [1.7, 'o']], amp: [[0, 0], [0.06, 1], [1.3, 0.9], [1.8, 0]], vib: 7, vibDepth: 0.035, rasp: 3 });
    else if (v === 1) formantVoice(ctx, out, t, R, { dur: 1.7, shift: sh, f0: [[0, 380], [0.2, 600], [1.6, 420]], vowels: [[0, 'a'], [0.4, 'o'], [0.8, 'a'], [1.2, 'o']], amp: [[0, 0], [0.05, 1], [1.4, 0.9], [1.7, 0]], vib: 4.5, vibDepth: 0.16, rasp: 2.5 });
    else if (v === 2) formantVoice(ctx, out, t, R, { dur: 1.9, shift: sh, f0: [[0, 260], [0.25, 430], [1.4, 380], [1.9, 230]], vowels: [[0, 'n'], [0.12, 'o'], [1.0, 'u']], amp: [[0, 0], [0.1, 0.9], [1.5, 0.85], [1.9, 0]], vib: 6, vibDepth: 0.03, rasp: 2 });
    else if (v === 3) {
      formantVoice(ctx, out, t, R, { dur: 0.7, shift: sh, f0: [[0, 420], [0.5, 540]], vowels: [[0, 'e'], [0.15, 'a']], amp: [[0, 0], [0.04, 1], [0.55, 0.9], [0.68, 0]], vib: 6, vibDepth: 0.02, rasp: 2.5 });
      formantVoice(ctx, out, t + 0.66, R, { dur: 1.1, shift: sh, f0: [[0, 620], [0.3, 760], [1.0, 480]], vowels: [[0, 'u'], [1.0, 'u']], amp: [[0, 0], [0.05, 1], [0.8, 0.9], [1.1, 0]], vib: 7, vibDepth: 0.04, rasp: 2.5 });
    } else formantVoice(ctx, out, t, R, { dur: 1.4, shift: sh, f0: [[0, 520], [0.15, 900], [1.0, 820], [1.4, 600]], vowels: [[0, 'a'], [0.3, 'e'], [0.6, 'i']], amp: [[0, 0], [0.04, 0.9], [1.1, 0.8], [1.4, 0]], vib: 8, vibDepth: 0.03, rasp: 3 });
  } },
  oof: { dur: 0.5, variants: 4, gain: 0.85, fn(ctx, out, t, R) {
    const v = ['u', 'uh', 'o', 'aw'][Math.floor(R() * 4)];
    const f = rr(R, 120, 170);
    formantVoice(ctx, out, t, R, { dur: 0.35, f0: [[0, f * 1.25], [0.3, f * 0.75]], vowels: [[0, v], [0.3, 'u']], amp: [[0, 0], [0.02, 1], [0.12, 0.7], [0.32, 0]], vib: 10, vibDepth: 0.02, breath: 0.35, rasp: 4 });
    thump(ctx, out, t, R, 0.5, 75, 0.15);
  } },
  ragdoll_thud: { dur: 0.45, variants: 3, gain: 0.8, fn(ctx, out, t, R) {
    thump(ctx, out, t, R, 1, rr(R, 55, 80), 0.18);
    chain(noise(ctx, t, 0.1, R), filt(ctx, 'bandpass', rr(R, 1200, 1900), 1.5), env(ctx, t, 0.5, 0.0005, 0.03), out);
  } },
  // stadium murmur bed (looped twice, offset, by the ambience code): many babbling formant voices
  crowd_bed: { dur: 8.0, variants: 1, gain: 0.5, fn(ctx, out, t, R) {
    const vs = ['a', 'e', 'o', 'u', 'uh', 'aw', 'i'];
    for (let i = 0; i < 26; i++) {
      const male = R() < 0.6, base = male ? rr(R, 100, 160) : rr(R, 190, 280);
      const st = t + rr(R, 0, 1.5), len = rr(R, 5.5, 7.8 - (st - t));
      const f0 = [[0, base]], vowels = [[0, vs[Math.floor(R() * vs.length)]]], amp = [[0, 0]];
      for (let tt = 0.2; tt < len; tt += rr(R, 0.12, 0.35)) {
        f0.push([tt, base * rr(R, 0.85, 1.3)]); vowels.push([tt, vs[Math.floor(R() * vs.length)]]);
        amp.push([tt, R() < 0.25 ? 0.01 : rr(R, 0.04, 0.09)]);
      }
      amp.push([len, 0]);
      formantVoice(ctx, out, st, R, { dur: len, f0, vowels, amp, vib: rr(R, 3, 6), vibDepth: 0.01, breath: 0.4, rasp: 1.2, shift: male ? 1 : 1.15 });
    }
    const n = noise(ctx, t, 8, R);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.06, t + 1); g.gain.setValueAtTime(0.06, t + 7); g.gain.linearRampToValueAtTime(0, t + 8);
    chain(n, filt(ctx, 'bandpass', 700, 0.5), g, out);
  } },
  crowd_cheer: { dur: 3.8, variants: 2, gain: 0.7, fn(ctx, out, t, R) { crowd(ctx, out, t, R, 'cheer'); } },
  crowd_groan: { dur: 2.8, variants: 2, gain: 0.7, fn(ctx, out, t, R) { crowd(ctx, out, t, R, 'groan'); } },
  crowd_ooh: { dur: 2.4, variants: 2, gain: 0.7, fn(ctx, out, t, R) { crowd(ctx, out, t, R, 'ooh'); } },
  // ---- vehicle one-shots
  land: { dur: 0.8, variants: 3, gain: 0.85, fn(ctx, out, t, R) {
    thump(ctx, out, t, R, 1, rr(R, 42, 60), 0.4);
    const o = osc(ctx, 'triangle', rr(R, 140, 190), t, 0.5); o.frequency.exponentialRampToValueAtTime(rr(R, 95, 120), t + 0.4);
    chain(o, env(ctx, t, 0.25, 0.002, 0.35), out);
    metalResonators(ctx, out, t + 0.01, R, 0.25, 0.25, rr(R, 0.7, 1.0), 4);
  } },
  part: { dur: 1.2, variants: 3, gain: 0.6, fn(ctx, out, t, R) {
    let tt = t, a = 0.6;
    for (let i = 0; i < 4; i++) { metalResonators(ctx, out, tt, R, a, rr(R, 0.2, 0.45), rr(R, 1.0, 1.6), 5); tt += rr(R, 0.12, 0.3) * (1 - i * 0.2); a *= 0.55; }
  } },
  nitro_burst: { dur: 1.3, variants: 2, gain: 0.8, fn(ctx, out, t, R) {
    const n = noise(ctx, t, 1.3, R);
    const b = filt(ctx, 'bandpass', 500, 1.2); b.frequency.setValueAtTime(400, t); b.frequency.exponentialRampToValueAtTime(3500, t + 0.25); b.frequency.exponentialRampToValueAtTime(1500, t + 1.2);
    chain(n, b, env(ctx, t, 1, 0.03, 1.1, 0.1), out);
    thump(ctx, out, t + 0.04, R, 0.9, 50, 0.6);
    chain(noise(ctx, t, 1.2, R), filt(ctx, 'lowpass', 300), shaper(ctx, 3), env(ctx, t + 0.03, 0.8, 0.02, 1.0), out);
  } },
  whoosh: { dur: 0.8, variants: 2, gain: 0.6, fn(ctx, out, t, R) {
    const n = noise(ctx, t, 0.8, R);
    const b = filt(ctx, 'bandpass', 600, 1.5); b.frequency.setValueAtTime(1800, t); b.frequency.exponentialRampToValueAtTime(350, t + 0.7);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.25); g.gain.linearRampToValueAtTime(0, t + 0.75);
    chain(n, b, g, out);
  } },
  horn: { dur: 0.75, variants: 1, gain: 0.6, fn(ctx, out, t, R) {
    const g = env(ctx, t, 0.6, 0.01, 0.15, 0.5);
    const b = filt(ctx, 'bandpass', 1100, 1.2);
    for (const f of [392, 494]) chain(osc(ctx, 'sawtooth', f, t, 0.7), b);
    chain(b, shaper(ctx, 3), g, out);
  } },
  // ---- city ambience details
  bird: { dur: 1.0, variants: 4, gain: 0.35, fn(ctx, out, t, R) {
    const n = 2 + Math.floor(R() * 5), base = rr(R, 2600, 4200);
    let tt = t;
    for (let i = 0; i < n; i++) {
      const len = rr(R, 0.04, 0.09), f = base * rr(R, 0.85, 1.2);
      const o = osc(ctx, 'sine', f, tt, len + 0.02);
      o.frequency.setValueAtTime(f * (R() < 0.5 ? 0.8 : 1.25), tt); o.frequency.exponentialRampToValueAtTime(f, tt + len);
      const l = osc(ctx, 'sine', rr(R, 30, 60), tt, len + 0.02); const lg = ctx.createGain(); lg.gain.value = f * 0.04; chain(l, lg, o.frequency);
      const g = ctx.createGain(); g.gain.setValueAtTime(0, tt); g.gain.linearRampToValueAtTime(0.5, tt + 0.008); g.gain.linearRampToValueAtTime(0, tt + len);
      chain(o, g, out);
      tt += len + rr(R, 0.03, 0.12);
    }
  } },
  dog: { dur: 1.2, variants: 2, gain: 0.4, fn(ctx, out, t, R) {
    for (let i = 0, tt = t; i < 2; i++, tt += rr(R, 0.25, 0.4)) {
      formantVoice(ctx, out, tt, R, { dur: 0.16, f0: [[0, rr(R, 380, 480)], [0.05, rr(R, 500, 600)], [0.16, 300]], vowels: [[0, 'aw'], [0.16, 'uh']], amp: [[0, 0], [0.015, 1], [0.08, 0.7], [0.16, 0]], vib: 30, vibDepth: 0.02, breath: 0.5, rasp: 6, shift: 1.3 });
    }
  } },
  // ---- UI / game stingers (chunky 90s)
  ui_move: { dur: 0.12, variants: 1, gain: 0.45, bus: 'ui', fn(ctx, out, t, R) {
    const o = osc(ctx, 'square', 1300, t, 0.06); o.frequency.exponentialRampToValueAtTime(800, t + 0.04);
    chain(o, filt(ctx, 'lowpass', 4000), env(ctx, t, 0.5, 0.001, 0.06), out);
    chain(noise(ctx, t, 0.03, R), filt(ctx, 'highpass', 3000), env(ctx, t, 0.3, 0.0005, 0.015), out);
  } },
  ui_select: { dur: 0.45, variants: 1, gain: 0.6, bus: 'ui', fn(ctx, out, t, R) {
    for (const [d, f] of [[0, 440], [0.06, 660], [0.12, 990]]) {
      const o = osc(ctx, 'square', f, t + d, 0.2);
      chain(o, filt(ctx, 'lowpass', 3500), env(ctx, t + d, 0.35, 0.002, 0.2), out);
    }
    thump(ctx, out, t, R, 0.7, 90, 0.18);
    chain(noise(ctx, t, 0.2, R), filt(ctx, 'bandpass', 2500, 1), env(ctx, t, 0.3, 0.001, 0.1), out);
  } },
  ui_back: { dur: 0.35, variants: 1, gain: 0.55, bus: 'ui', fn(ctx, out, t, R) {
    const o = osc(ctx, 'square', 700, t, 0.25); o.frequency.exponentialRampToValueAtTime(260, t + 0.18);
    chain(o, filt(ctx, 'lowpass', 2500), env(ctx, t, 0.45, 0.002, 0.22), out);
    thump(ctx, out, t, R, 0.5, 70, 0.15);
  } },
  countdown: { dur: 0.5, variants: 1, gain: 0.75, bus: 'ui', fn(ctx, out, t, R) {
    for (const [f, a] of [[440, 0.5], [880, 0.2]]) chain(osc(ctx, 'square', f, t, 0.35), filt(ctx, 'lowpass', 3000), env(ctx, t, a, 0.002, 0.25, 0.12), out);
    thump(ctx, out, t, R, 0.6, 60, 0.25);
  } },
  go: { dur: 1.6, variants: 1, gain: 0.9, bus: 'ui', fn(ctx, out, t, R) {
    for (const [f, a] of [[880, 0.4], [1320, 0.25], [440, 0.3]]) {
      const o = osc(ctx, 'square', f, t, 1.0);
      const l = osc(ctx, 'sine', 7, t, 1.0); const lg = ctx.createGain(); lg.gain.value = f * 0.012; chain(l, lg, o.frequency);
      chain(o, filt(ctx, 'lowpass', 4000), env(ctx, t, a, 0.003, 0.5, 0.45), out);
    }
    thump(ctx, out, t, R, 1, 50, 0.5);
    chain(noise(ctx, t, 1.5, R), filt(ctx, 'highpass', 5000), env(ctx, t, 0.4, 0.002, 1.4), out); // crash
  } },
  checkpoint: { dur: 0.4, variants: 1, gain: 0.6, bus: 'ui', fn(ctx, out, t) {
    for (const [d, f] of [[0, 660], [0.08, 990]]) chain(osc(ctx, 'square', f, t + d, 0.18), filt(ctx, 'lowpass', 3500), env(ctx, t + d, 0.4, 0.002, 0.16), out);
  } },
  lap: { dur: 0.9, variants: 1, gain: 0.7, bus: 'ui', fn(ctx, out, t, R) {
    for (const [d, f] of [[0, 523], [0.09, 659], [0.18, 784], [0.27, 1047]]) {
      chain(osc(ctx, 'square', f, t + d, 0.4), filt(ctx, 'lowpass', 3000), env(ctx, t + d, 0.3, 0.002, 0.35), out);
      chain(osc(ctx, 'triangle', f * 2, t + d, 0.3), env(ctx, t + d, 0.15, 0.002, 0.25), out);
    }
    chain(noise(ctx, t + 0.27, 0.8, R), filt(ctx, 'highpass', 6000), env(ctx, t + 0.27, 0.25, 0.002, 0.7), out);
  } },
  finish: { dur: 2.4, variants: 1, gain: 0.85, bus: 'ui', fn(ctx, out, t, R) {
    const notes = [[0, 392], [0.12, 523], [0.24, 659], [0.36, 784], [0.6, 659], [0.72, 1047]];
    for (const [d, f] of notes) {
      const g = env(ctx, t + d, 0.3, 0.003, d > 0.7 ? 1.4 : 0.3, d > 0.7 ? 0.5 : 0.05);
      const b = filt(ctx, 'lowpass', 3000);
      chain(osc(ctx, 'sawtooth', f, t + d, 2), b); chain(osc(ctx, 'sawtooth', f * 1.5, t + d, 2), b); chain(b, shaper(ctx, 2), g, out);
    }
    thump(ctx, out, t + 0.72, R, 1, 55, 0.6);
    chain(noise(ctx, t + 0.72, 1.6, R), filt(ctx, 'highpass', 4500), env(ctx, t + 0.72, 0.45, 0.002, 1.6), out);
  } },
  wrecked: { dur: 2.2, variants: 1, gain: 0.8, bus: 'ui', fn(ctx, out, t, R) {
    // sad trombone: wah wah wah waaaah
    const notes = [[0, 311, 0.28], [0.32, 294, 0.28], [0.64, 277, 0.28], [0.96, 262, 1.0]];
    for (const [d, f, len] of notes) {
      const o = osc(ctx, 'sawtooth', f, t + d, len + 0.1);
      if (len > 0.5) { const l = osc(ctx, 'sine', 5.5, t + d + 0.25, len); const lg = ctx.createGain(); lg.gain.value = f * 0.03; chain(l, lg, o.frequency); }
      const b = filt(ctx, 'lowpass', 600, 4);
      b.frequency.setValueAtTime(350, t + d); b.frequency.linearRampToValueAtTime(1400, t + d + 0.08); b.frequency.linearRampToValueAtTime(500, t + d + len);
      const g = ctx.createGain(); g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(0.5, t + d + 0.04); g.gain.setValueAtTime(0.45, t + d + len - 0.05); g.gain.linearRampToValueAtTime(0, t + d + len);
      chain(o, b, g, out);
    }
  } },
  nitro_pickup: { dur: 0.6, variants: 1, gain: 0.55, bus: 'ui', fn(ctx, out, t) {
    [523, 659, 784, 1047, 1319].forEach((f, i) => chain(osc(ctx, 'square', f, t + i * 0.05, 0.15), filt(ctx, 'lowpass', 5000), env(ctx, t + i * 0.05, 0.3, 0.001, 0.12), out));
  } },
  score: { dur: 0.35, variants: 1, gain: 0.6, bus: 'ui', fn(ctx, out, t, R) {
    const o = osc(ctx, 'square', 880, t, 0.2); o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(1320, t + 0.05);
    chain(o, filt(ctx, 'lowpass', 5000), env(ctx, t, 0.4, 0.001, 0.18), out);
    chain(osc(ctx, 'sine', 220, t, 0.15), env(ctx, t, 0.5, 0.001, 0.12), out);
    chain(noise(ctx, t, 0.05, R), filt(ctx, 'highpass', 4000), env(ctx, t, 0.25, 0.0005, 0.03), out);
  } },
  combo: { dur: 0.9, variants: 1, gain: 0.6, bus: 'ui', fn(ctx, out, t, R) {
    // "ka-ching" cash register
    chain(noise(ctx, t, 0.05, R), filt(ctx, 'bandpass', 2000, 2), env(ctx, t, 0.6, 0.0005, 0.04), out);
    for (const [f, a] of [[2093, 0.35], [2637, 0.3], [3136, 0.2], [4186, 0.12]]) chain(osc(ctx, 'sine', f, t + 0.06, 0.8), env(ctx, t + 0.06, a, 0.001, 0.7), out);
  } },
};
// contract aliases
SFX.impact_light = SFX.crunch_light;
SFX.impact_heavy = SFX.crunch_heavy;
SFX.debris = SFX.tinkle;
SFX.metal = SFX.clang;

// ---- BLOOD MODE (src/blood): cartoon gore one-shots
// wet "SPLAT": low thump + squelchy band-passed noise with a falling filter + a few drips
SFX.splat = { dur: 0.9, variants: 3, gain: 0.95, fn(ctx, out, t, R) {
  thump(ctx, out, t, R, 0.9, rr(R, 50, 70), 0.22);
  const n = noise(ctx, t, 0.5, R);
  const b = filt(ctx, 'bandpass', 900, 1.6);
  b.frequency.setValueAtTime(rr(R, 1400, 1900), t); b.frequency.exponentialRampToValueAtTime(rr(R, 220, 320), t + 0.35);
  chain(n, b, shaper(ctx, 3), env(ctx, t, 1, 0.002, 0.28), out);
  for (let i = 0; i < 4; i++) {
    const tt = t + 0.18 + i * rr(R, 0.08, 0.16);
    const o = osc(ctx, 'sine', rr(R, 500, 900), tt, 0.08); o.frequency.exponentialRampToValueAtTime(rr(R, 1400, 2200), tt + 0.05);
    chain(o, env(ctx, tt, rr(R, 0.12, 0.3), 0.001, 0.05), out);
  }
} };
// bone "CRACK": a couple of dry snaps
SFX.bonecrack = { dur: 0.5, variants: 3, gain: 0.8, fn(ctx, out, t, R) {
  for (let i = 0; i < 3; i++) {
    const tt = t + i * rr(R, 0.025, 0.06);
    chain(noise(ctx, tt, 0.04, R), filt(ctx, 'highpass', rr(R, 1800, 2600)), env(ctx, tt, 1 - i * 0.25, 0.0003, rr(R, 0.012, 0.025)), out);
    chain(noise(ctx, tt, 0.06, R), filt(ctx, 'bandpass', rr(R, 500, 800), 3), env(ctx, tt, 0.6, 0.0005, 0.04), out);
  }
} };
// dog "KAI-YI!" yelp: high formant voice, fast up-down sweep
SFX.yelp = { dur: 0.7, variants: 3, gain: 0.85, fn(ctx, out, t, R) {
  const f = rr(R, 700, 950);
  formantVoice(ctx, out, t, R, { dur: 0.22, shift: 1.6, f0: [[0, f], [0.05, f * 1.5], [0.2, f * 0.8]], vowels: [[0, 'a'], [0.15, 'i']], amp: [[0, 0], [0.015, 1], [0.15, 0.8], [0.22, 0]], vib: 12, vibDepth: 0.04, breath: 0.25, rasp: 2.5 });
  formantVoice(ctx, out, t + 0.26, R, { dur: 0.3, shift: 1.7, f0: [[0, f * 1.3], [0.06, f * 1.7], [0.3, f * 0.9]], vowels: [[0, 'i'], [0.25, 'i']], amp: [[0, 0], [0.02, 0.9], [0.2, 0.6], [0.3, 0]], vib: 14, vibDepth: 0.05, breath: 0.3, rasp: 2.5 });
} };

function crowd(ctx, out, t, R, kind) {
  const dur = kind === 'cheer' ? 3.6 : kind === 'groan' ? 2.6 : 2.2;
  const bed = noise(ctx, t, dur, R);
  const bp1 = filt(ctx, 'bandpass', kind === 'groan' ? 500 : 1100, 0.6);
  const bedG = ctx.createGain();
  bedG.gain.setValueAtTime(0, t); bedG.gain.linearRampToValueAtTime(kind === 'cheer' ? 0.45 : 0.25, t + 0.3);
  bedG.gain.setValueAtTime(kind === 'cheer' ? 0.4 : 0.22, t + dur * 0.5); bedG.gain.linearRampToValueAtTime(0, t + dur);
  chain(bed, bp1, bedG, out);
  const voices = kind === 'cheer' ? 14 : 12;
  for (let i = 0; i < voices; i++) {
    const st = t + rr(R, 0, 0.35);
    const len = dur * rr(R, 0.55, 0.9);
    const male = R() < 0.6;
    const base = (male ? rr(R, 110, 180) : rr(R, 210, 330)) * (kind === 'cheer' ? 1.6 : 1);
    let f0, vowels;
    if (kind === 'cheer') { f0 = [[0, base], [0.25, base * 1.5], [len * 0.7, base * 1.35], [len, base * 0.9]]; vowels = [[0, R() < 0.5 ? 'e' : 'a'], [len * 0.4, 'o'], [len, 'u']]; }
    else if (kind === 'groan') { f0 = [[0, base * 1.15], [len * 0.3, base], [len, base * 0.68]]; vowels = [[0, 'aw'], [len, 'uh']]; }
    else { f0 = [[0, base], [len * 0.4, base * 1.45], [len, base * 0.85]]; vowels = [[0, 'u'], [len, 'o']]; }
    formantVoice(ctx, out, st, R, { dur: len, f0, vowels, amp: [[0, 0], [0.15, 0.13], [len * 0.7, 0.11], [len, 0]], vib: rr(R, 4, 7), vibDepth: rr(R, 0.01, 0.04), breath: 0.3, rasp: 1.5, shift: male ? 1 : 1.15 });
  }
  if (kind === 'cheer') {
    // claps + whistles
    for (let i = 0; i < 90; i++) {
      const tt = t + rr(R, 0.1, dur * 0.85);
      chain(noise(ctx, tt, 0.02, R), filt(ctx, 'bandpass', rr(R, 900, 2400), 1.5), env(ctx, tt, rr(R, 0.05, 0.18), 0.0005, 0.012), out);
    }
    for (let i = 0; i < 3; i++) {
      const tt = t + rr(R, 0.2, 1.5), f = rr(R, 1800, 2600);
      const o = osc(ctx, 'sine', f, tt, 0.7); o.frequency.linearRampToValueAtTime(f * 1.25, tt + 0.25); o.frequency.linearRampToValueAtTime(f * 0.9, tt + 0.6);
      chain(o, env(ctx, tt, 0.08, 0.03, 0.4, 0.2), out);
    }
  }
}

// ------------------------------------------------------------------ loop buffers (computed in JS, seamless)
function mkBuf(ctx, seconds) { return ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate); }
function seamless(d, sr) {
  // crossfade the last 50 ms into the start
  const n = Math.floor(sr * 0.05), L = d.length;
  for (let i = 0; i < n; i++) { const a = i / n; d[i] = d[i] * a + d[L - n + i] * (1 - a); }
  // trim the tail by n samples by copying (keep length; tail now duplicate of head region start)
  return d;
}
function normalize(d, peak = 0.9) {
  let m = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > m) m = a; }
  if (m > 0) { const k = peak / m; for (let i = 0; i < d.length; i++) d[i] *= k; }
}
function lcg(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

export function makeLoopBuffers(ctx) {
  const sr = ctx.sampleRate, out = {};
  const R = lcg(777);
  // tire squeal: several inharmonic modes wandering independently (they come and go), stick-slip chatter, scrub noise
  {
    const b = mkBuf(ctx, 3.0), d = b.getChannelData(0);
    const modes = [[980, 0.55], [1460, 0.28], [2050, 0.2], [640, 0.16], [2900, 0.08]].map(([f, a]) => ({ f, a, ph: R(), fm: 0, fmT: 0, am: a, amT: a, vr: 6 + R() * 5, vp: R() * 6.28 }));
    let chat = 0, chatPh = 0, chatF = 25, lp = 0, hp = 0, prev = 0;
    for (let i = 0; i < d.length; i++) {
      let y = 0;
      for (const m of modes) {
        if (R() < 1 / (sr * 0.06)) m.fmT = (R() * 2 - 1) * 0.09;
        if (R() < 1 / (sr * 0.12)) m.amT = m.a * (0.15 + R() * 0.95);
        m.fm += (m.fmT - m.fm) * 0.0008; m.am += (m.amT - m.am) * 0.0012;
        const f = m.f * (1 + m.fm + 0.015 * Math.sin(m.vp + i / sr * 6.283 * m.vr));
        m.ph += f / sr; if (m.ph > 1) m.ph -= 1;
        y += Math.sin(m.ph * 6.2832) * m.am;
      }
      if (R() < 1 / (sr * 0.25)) chatF = 16 + R() * 22;
      chatPh += chatF / sr; if (chatPh > 1) chatPh -= 1;
      chat += ((chatPh < 0.5 ? 1 : 0.62) - chat) * 0.02;
      const n = R() * 2 - 1; lp += (n - lp) * 0.35; hp = 0.95 * (hp + lp - prev); prev = lp;
      d[i] = y * chat + hp * 0.22;
    }
    seamless(d, sr); normalize(d); out.squeal = b;
  }
  // gravel crunch: dense grains of filtered noise
  {
    const b = mkBuf(ctx, 2.0), d = b.getChannelData(0);
    let env = 0, lp = 0, lp2 = 0, cut = 0.3;
    for (let i = 0; i < d.length; i++) {
      if (R() < 260 / sr) { env = 0.3 + R() * 0.7; cut = 0.08 + R() * 0.4; }
      env *= 0.9985;
      const n = R() * 2 - 1; lp += (n - lp) * cut; lp2 += (lp - lp2) * 0.5;
      d[i] = lp2 * env + (R() * 2 - 1) * 0.04;
    }
    seamless(d, sr); normalize(d); out.gravel = b;
  }
  // brown noise (road rumble)
  {
    const b = mkBuf(ctx, 2.0), d = b.getChannelData(0);
    let y = 0;
    for (let i = 0; i < d.length; i++) { y = (y + (R() * 2 - 1) * 0.02) * 0.998; d[i] = y; }
    seamless(d, sr); normalize(d); out.brown = b;
  }
  // pink-ish noise (wind, nitro, hiss) - Paul Kellet's economy filter
  {
    const b = mkBuf(ctx, 2.0), d = b.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = R() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
      d[i] = b0 + b1 + b2 + w * 0.1848;
    }
    seamless(d, sr); normalize(d); out.pink = b;
  }
  // metal scrape: resonant grind + spark crackle
  {
    const b = mkBuf(ctx, 2.0), d = b.getChannelData(0);
    const fr = [620, 1480, 2350, 3900], st = fr.map(() => [0, 0]);
    let am = 1, amT = 1, spark = 0;
    for (let i = 0; i < d.length; i++) {
      if (i % 220 === 0) amT = 0.3 + R() * 0.7;
      am += (amT - am) * 0.02;
      if (R() < 30 / sr) spark = 0.6 + R() * 0.6;
      spark *= 0.996;
      const x = (R() * 2 - 1);
      let y = 0;
      for (let k = 0; k < fr.length; k++) { // SVF band-pass per mode
        const f = 2 * Math.sin(Math.PI * fr[k] * (1 + 0.04 * Math.sin(i / sr * 7 * (k + 1))) / sr), s = st[k];
        s[0] += f * s[1]; const h = x - s[0] - 0.06 * s[1]; s[1] += f * h; y += s[1] / (k + 1.5);
      }
      d[i] = y * am * 0.5 + x * spark * 0.4 + x * 0.05;
    }
    seamless(d, sr); normalize(d); out.scrape = b;
  }
  // fire: low roar + crackles
  {
    const b = mkBuf(ctx, 3.0), d = b.getChannelData(0);
    let y = 0, pop = 0, lp = 0;
    for (let i = 0; i < d.length; i++) {
      y = (y + (R() * 2 - 1) * 0.03) * 0.997;
      if (R() < 14 / sr) pop = 0.4 + R() * 0.8;
      pop *= 0.992;
      const n = R() * 2 - 1; lp += (n - lp) * 0.4;
      d[i] = y * 0.9 + lp * pop * 0.8;
    }
    seamless(d, sr); normalize(d); out.fire = b;
  }
  return out;
}
