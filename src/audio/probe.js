// AUDIO test tooling (FIX-AUDIO). Nothing in here runs unless one of its flags is given.
//
//   --audioProbe            live audio metrics, logged every 2 s after an event loads + a summary just before --exitAfter:
//                             one-shots (active / peak), live source nodes (peak), nodes created per second,
//                             audio-thread render load (AudioWorklet timing probe on the output, see WreckProbe),
//                             output glitches (getOutputTimestamp drift + AudioContext.playoutStats when available),
//                             AudioContext.renderCapacity when available, main-thread ms in audio.update / play().
//   --audioCapture=f.json   record what the audio system was asked to do during an event (listener pose + car states per
//                             frame, every play() request, duck/slow-mo calls) for --audioReplay
//   --audioReplay=f.json    (with --dev=audio) re-run a capture through a fresh AudioSystem on an OfflineAudioContext as fast
//                             as possible: render cost per audio second (= audio-thread load, deterministic), peak voices,
//                             nodes created, clipping/level stats of the rendered mix, optional --replayWav=out.wav.
//                             --replaySecs=N limits the length, --replayRuns=N repeats (median).
//   --audioRecordTap=out|music|sfx  --audioRecordAt=<s after event load>   (with --audioRecord) what/when to record.
import { args, nodeRequire, quitApp } from '../core/env.js';
import { bus } from '../core/events.js';

const PROBE_SRC = String.raw`
// Timing probe: zero-output node -> processed after the main graph every render quantum ("automatic pull" node).
// Quanta are rendered in bursts (one burst per device callback); the time between two calls inside a burst is the
// render time of one quantum (valid while one quantum renders in < 0.95 quantum). Date.now() has 1 ms resolution here (no
// performance.now in the worklet scope), so the estimate is only good as an average over many quanta.
class WreckProbe extends AudioWorkletProcessor {
  constructor() {
    super();
    this.perf = typeof performance !== 'undefined' && typeof performance.now === 'function';
    this.q = 128 / sampleRate * 1000;
    this.prev = -1; this.w0 = -1; this.busy = 0; this.bursts = 0; this.calls = 0; this.inBurst = 0; this.burstQ = 0; this.maxBurst = 0;
    this.frame0 = -1; this.t0 = -1;
    this.port.postMessage({ type: 'hello', perf: this.perf, sr: sampleRate });
  }
  process() {
    const t = this.perf ? performance.now() : Date.now();
    if (this.w0 < 0) { this.w0 = t; this.t0 = t; this.frame0 = currentFrame; }
    if (this.prev >= 0) {
      const d = t - this.prev;
      if (d < this.q * 0.95) { this.busy += d; this.inBurst += d; this.burstQ++; }
      else { this.bursts++; if (this.inBurst > this.maxBurst) this.maxBurst = this.inBurst; this.inBurst = 0; this.burstQ = 0; }
    }
    this.prev = t; this.calls++;
    if (t - this.w0 >= 500) {
      // drift: wall time minus rendered audio time since start (grows when the device played something we did not render)
      const drift = (t - this.t0) - (currentFrame - this.frame0) / sampleRate * 1000;
      this.port.postMessage({ type: 'win', wall: t - this.w0, busy: this.busy, calls: this.calls, bursts: this.bursts, maxBurst: this.maxBurst, drift, perf: this.perf });
      this.w0 = t; this.busy = 0; this.calls = 0; this.bursts = 0; this.maxBurst = 0;
    }
    return true;
  }
}
registerProcessor('wreck-probe', WreckProbe);

// Recorder: batches 32 quanta (4096 frames) of stereo input per message.
class WreckProbeRec extends AudioWorkletProcessor {
  constructor() { super(); this.on = true; this.n = 0; this.L = new Float32Array(4096); this.R = new Float32Array(4096); this.port.onmessage = (e) => { if (e.data === 'stop') this.on = false; }; }
  process(inputs) {
    if (!this.on) return false;
    const inp = inputs[0];
    const l = inp && inp[0], r = inp && (inp[1] || inp[0]);
    for (let i = 0; i < 128; i++) { this.L[this.n + i] = l ? l[i] : 0; this.R[this.n + i] = r ? r[i] : 0; }
    this.n += 128;
    if (this.n >= 4096) { this.port.postMessage([this.L, this.R], [this.L.buffer, this.R.buffer]); this.L = new Float32Array(4096); this.R = new Float32Array(4096); this.n = 0; }
    return true;
  }
}
registerProcessor('wreck-probe-rec', WreckProbeRec);

// --audioBurn=<ms>: burns a fixed CPU workload on the audio render thread every quantum (emulates a slower PC).
class WreckBurn extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.ms = (o && o.processorOptions && o.processorOptions.ms) || 1;
    const t0 = Date.now(); let n = 0, x = 1;
    while (Date.now() - t0 < 60) { for (let i = 0; i < 2000; i++) x = Math.sqrt(x + i) * 0.999; n += 2000; }
    this.perMs = n / 60; this.sink = x;
    this.port.postMessage({ type: 'cal', perMs: this.perMs });
  }
  process() { let x = this.sink; const N = (this.perMs * this.ms) | 0; for (let i = 0; i < N; i++) x = Math.sqrt(x + i) * 0.999; this.sink = x; return true; }
}
registerProcessor('wreck-burn', WreckBurn);
`;
let probeModule = null;
function addProbeModule(ctx) {
  if (!probeModule) {
    const url = URL.createObjectURL(new Blob([PROBE_SRC], { type: 'application/javascript' }));
    probeModule = ctx.audioWorklet.addModule(url);
  }
  return probeModule;
}

const pct = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const NODE_KINDS = ['createGain', 'createBufferSource', 'createBiquadFilter', 'createPanner', 'createOscillator', 'createWaveShaper', 'createDelay', 'createConvolver', 'createDynamicsCompressor', 'createStereoPanner', 'createAnalyser', 'createMediaElementSource', 'createConstantSource'];

/** Count node creations on one context (instance-level patch). Returns the counter object. */
export function countNodes(ctx) {
  const c = { total: 0, by: {} };
  for (const k of NODE_KINDS) {
    const orig = ctx[k];
    if (typeof orig !== 'function') continue;
    ctx[k] = function (...a) { c.total++; c.by[k] = (c.by[k] || 0) + 1; return orig.apply(this, a); };
  }
  return c;
}

/** Live source-node counter (AudioScheduledSourceNode.start/ended) for one context. */
function countSources(ctx) {
  const s = { live: 0, peak: 0, started: 0 };
  const dec = () => { s.live--; };
  for (const C of [window.AudioBufferSourceNode, window.AudioScheduledSourceNode]) {
    const proto = C && C.prototype;
    if (!proto || !Object.prototype.hasOwnProperty.call(proto, 'start')) continue;
    const start = proto.start;
    proto.start = function (...a) {
      if (this.context === ctx && !this.__probeCounted) { this.__probeCounted = true; s.live++; s.started++; if (s.live > s.peak) s.peak = s.live; this.addEventListener('ended', dec, { once: true }); }
      return start.apply(this, a);
    };
  }
  return s;
}

// ============================================================================================================ live probe
export async function installProbe(sys) {
  const a = args();
  if (!sys || !sys.ok || !sys.ctx) return;
  const ctx = sys.ctx;
  const feats = {
    sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency,
    renderCapacity: !!ctx.renderCapacity, playoutStats: !!ctx.playoutStats, outputTimestamp: typeof ctx.getOutputTimestamp === 'function',
    sinkId: 'sinkId' in ctx ? String(ctx.sinkId) : 'n/a', listenerRate: ctx.listener?.positionX?.automationRate, slowLPRate: sys.buses?.slowLP?.frequency?.automationRate,
  };
  console.log('[aprobe] features ' + JSON.stringify(feats));
  const nodes = countNodes(ctx);
  const srcs = countSources(ctx);
  const st = { win: [], cap: [], glitchN: 0, glitchMs: 0, pkOne: 0, pkSrc: 0, createdAt0: 0, nodes0: 0, plays: 0, playsWin: 0, byName: {}, upd: [], loadedAt: null, recording: false, drift0: null, lastDrift: null };
  // worklet timing probe on the master output
  try {
    await addProbeModule(ctx);
    const node = new AudioWorkletNode(ctx, 'wreck-probe', { numberOfInputs: 1, numberOfOutputs: 0 });
    sys.buses.out.connect(node);
    node.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'hello') { console.log('[aprobe] worklet probe up, performance.now in worklet: ' + m.perf); return; }
      if (m.type !== 'win') return;
      // busy within bursts misses the first quantum of every burst: scale by quanta/(quanta-bursts)
      const qn = m.calls, b = Math.max(1, m.bursts);
      const est = qn > b ? m.busy * qn / (qn - b) : m.busy;
      if (st.recording) { st.win.push({ load: est / m.wall, maxBurst: m.maxBurst, drift: m.drift }); if (st.netDrift0 === undefined) st.netDrift0 = m.drift; st.netDrift1 = m.drift; }
      if (st.drift0 === null) st.drift0 = m.drift;
      if (st.lastDrift !== null && m.drift - st.lastDrift > 4 && st.recording) { st.glitchN++; st.glitchMs += m.drift - st.lastDrift; }
      st.lastDrift = m.drift;
    };
  } catch (e) { console.warn('[aprobe] worklet probe failed', e); }
  if (a.audioBurn) {
    try {
      const burn = new AudioWorkletNode(ctx, 'wreck-burn', { numberOfInputs: 1, numberOfOutputs: 0, processorOptions: { ms: parseFloat(a.audioBurn) } });
      sys.buses.out.connect(burn);
      burn.port.onmessage = (e) => console.log('[aprobe] burner calibrated: ' + Math.round(e.data.perMs) + ' iterations/ms, burning ' + a.audioBurn + ' ms per quantum');
    } catch (e) { console.warn('[aprobe] burner failed', e); }
  }
  // renderCapacity (if this Chromium has it)
  try {
    if (ctx.renderCapacity) {
      ctx.renderCapacity.addEventListener('update', (e) => { if (st.recording) st.cap.push({ avg: e.averageLoad, peak: e.peakLoad, under: e.underrunRatio }); });
      ctx.renderCapacity.start({ updateInterval: 0.5 });
    }
  } catch (e) { console.warn('[aprobe] renderCapacity', e); }
  const playout = () => { try { const p = ctx.playoutStats; return p ? { fbDur: p.fallbackFramesDuration, fbEv: p.fallbackFramesEvents, tot: p.totalFramesDuration, lat: p.averageLatency, maxLat: p.maximumLatency } : null; } catch { return null; } };
  // main-thread cost of the audio system (independent of --spikeProf)
  const upd = sys.update, play = sys.play;
  let updMs = 0, playMs = 0, frames = 0;
  sys.play = function (name, opts) {
    const t0 = performance.now();
    try { return play.call(this, name, opts); } finally {
      playMs += performance.now() - t0; st.plays++; st.playsWin++;
      if (st.recording) st.byName[name] = (st.byName[name] || 0) + 1;
    }
  };
  let tsOff = null, nextLog = 0, warmAt = 0, po0 = null, summarized = false;
  const perFrame = { upd: [], play: [] };
  sys.update = function (dt) {
    const t0 = performance.now();
    try { return upd.call(this, dt); } finally {
      const t1 = performance.now();
      updMs += t1 - t0; frames++;
      const one = sys.active.size;
      if (st.recording) {
        if (one > st.pkOne) st.pkOne = one;
        perFrame.upd.push(t1 - t0); perFrame.play.push(playMs);
      }
      playMs = 0;
      // output timestamp drift (main thread view of the device clock)
      try {
        const ts = ctx.getOutputTimestamp();
        if (ts && ts.performanceTime > 0) {
          const off = ts.performanceTime - ts.contextTime * 1000;
          if (tsOff !== null && off - tsOff > 4 && st.recording) { st.tsGlitchN = (st.tsGlitchN || 0) + 1; st.tsGlitchMs = (st.tsGlitchMs || 0) + (off - tsOff); }
          if (tsOff === null || off > tsOff) tsOff = off;
        }
      } catch {}
      const g = window.__game;
      if (st.loadedAt !== null) {
        const rel = (t1 - st.loadedAt) / 1000;
        if (!st.recording && rel > warmAt) {
          st.recording = true; srcs.peak = srcs.live; st.nodes0 = nodes.total; st.t0 = t1; po0 = playout();
        }
        if (st.recording && t1 > nextLog) {
          nextLog = t1 + 2000;
          const w = st.win.slice(-4);
          console.log(`[aprobe] t=${rel.toFixed(1)} oneshots=${one} (pk ${st.pkOne}) srcLive=${srcs.live} (pk ${srcs.peak}) nodes=${nodes.total - st.nodes0} plays=${st.plays} load=${w.length ? (w.reduce((s, x) => s + x.load, 0) / w.length).toFixed(2) : '-'} glitch=${st.glitchN}/${st.glitchMs.toFixed(0)}ms ts=${st.tsGlitchN || 0}/${(st.tsGlitchMs || 0).toFixed(0)}ms${st.cap.length ? ' cap=' + st.cap[st.cap.length - 1].avg.toFixed(2) + '/' + st.cap[st.cap.length - 1].peak.toFixed(2) : ''}`);
        }
        const dbg = g && g.debug;
        if (!summarized && dbg && dbg.exitAt !== undefined && dbg.t >= dbg.exitAt - 0.6) { summarized = true; summary(); }
      }
    }
  };
  function summary() {
    const loads = st.win.map((w) => w.load), mb = st.win.map((w) => w.maxBurst);
    const secs = (performance.now() - (st.t0 || performance.now())) / 1000;
    const po1 = playout();
    let pos = '';
    if (po0 && po1) pos = ` playout: fallbackEvents=${po1.fbEv - po0.fbEv} fallbackMs=${(po1.fbDur - po0.fbDur).toFixed(1)} latency avg/max=${(+po1.lat).toFixed(1)}/${(+po1.maxLat).toFixed(1)}ms`;
    const caps = st.cap.length ? ` renderCapacity avg=${(st.cap.reduce((s, c) => s + c.avg, 0) / st.cap.length).toFixed(3)} peak=${Math.max(...st.cap.map((c) => c.peak)).toFixed(3)} underrun=${Math.max(...st.cap.map((c) => c.under)).toFixed(4)}` : '';
    const top = Object.entries(st.byName).sort((x, y) => y[1] - x[1]).slice(0, 14).map(([n, c]) => `${n}:${c}`).join(' ');
    console.log(`[aprobe] SUMMARY secs=${secs.toFixed(1)} oneshotPeak=${st.pkOne} srcPeak=${srcs.peak} nodesCreated=${nodes.total - st.nodes0} (${((nodes.total - st.nodes0) / Math.max(1, secs)).toFixed(0)}/s) plays=${st.plays}`
      + ` | audioLoad p50=${pct(loads, 0.5).toFixed(3)} p95=${pct(loads, 0.95).toFixed(3)} max=${pct(loads, 1).toFixed(3)} maxBurstMs=${pct(mb, 1).toFixed(1)}`
      + ` | lostAudioMs worklet=${st.netDrift0 !== undefined ? (st.netDrift1 - st.netDrift0).toFixed(0) : '-'} (jumps ${st.glitchN}/${st.glitchMs.toFixed(0)}ms) outTs=${st.tsGlitchN || 0}/${(st.tsGlitchMs || 0).toFixed(0)}ms${pos}${caps}`
      + ` | main ms/frame update p50=${pct(perFrame.upd, 0.5).toFixed(3)} p99=${pct(perFrame.upd, 0.99).toFixed(2)} max=${pct(perFrame.upd, 1).toFixed(2)} play p99=${pct(perFrame.play, 0.99).toFixed(2)} max=${pct(perFrame.play, 1).toFixed(2)}`);
    console.log('[aprobe] plays by name: ' + top);
    console.log('[aprobe] nodes by kind: ' + JSON.stringify(nodes.by));
  }
  bus.on('game:event-loaded', () => {
    st.loadedAt = performance.now(); st.recording = false; st.netDrift0 = undefined; st.win.length = 0; st.cap.length = 0; st.pkOne = 0; st.glitchN = 0; st.glitchMs = 0; st.tsGlitchN = 0; st.tsGlitchMs = 0; st.plays = 0; st.byName = {};
    perFrame.upd.length = 0; perFrame.play.length = 0; summarized = false; nextLog = 0;
    warmAt = a.profWarm !== undefined ? parseFloat(a.profWarm) : 4;
  });
  sys._probe = { st, nodes, srcs, summary };
}

// ============================================================================================================ recorder
/** --audioRec=file.wav [--audioRecTap=out|music|sfx|engine|big|world] [--audioRecAt=s after event load] [--audioRecSecs=20] */
export async function installRecorder(sys, file) {
  const a = args(), ctx = sys.ctx, sr = ctx.sampleRate;
  const secs = parseFloat(a.audioRecSecs || 20), max = Math.floor(sr * secs);
  const tapName = String(a.audioRecTap || 'out');
  const b = sys.buses;
  const tap = { out: b.out, music: b.musicDuck, sfx: b.sfxDuck, engine: b.engineDuck, big: b.big, world: b.pause }[tapName] || b.out;
  await addProbeModule(ctx);
  const L = new Float32Array(max), R = new Float32Array(max);
  let n = 0, node = null, done = false;
  const finish = () => {
    if (done || !node) return; done = true;
    try { node.port.postMessage('stop'); tap.disconnect(node); } catch {}
    try { writeWav(file, [L.subarray(0, n), R.subarray(0, n)], sr); console.log(`[aprobe] recorded ${(n / sr).toFixed(1)} s of '${tapName}' -> ${file}`); } catch (e) { console.warn('[aprobe] rec write failed', e); }
  };
  const begin = () => {
    node = new AudioWorkletNode(ctx, 'wreck-probe-rec', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
    tap.connect(node);
    node.port.onmessage = (e) => {
      if (done) return;
      const [l, r] = e.data, k = Math.min(l.length, max - n);
      L.set(k === l.length ? l : l.subarray(0, k), n); R.set(k === r.length ? r : r.subarray(0, k), n); n += k;
      if (n >= max) finish();
    };
    console.log(`[aprobe] recording '${tapName}' for ${secs} s`);
  };
  if (a.audioRecAt !== undefined) bus.on('game:event-loaded', () => setTimeout(begin, parseFloat(a.audioRecAt) * 1000));
  else begin();
  window.addEventListener('beforeunload', finish);
}

// ============================================================================================================ capture
/** --audioCapture=file.json: record listener + car states per frame and every play()/duck() request after event load. */
export function installCapture(sys, file) {
  const cap = { sr: sys.ctx.sampleRate, version: 1, frames: [], plays: [], ducks: [], specs: {} };
  let t0 = null, active = false;
  const relT = () => sys.ctx.currentTime - t0;
  const play = sys.play, duck = sys.duck;
  sys.play = function (name, opts) {
    if (active && !this._replaying) {
      const o = opts || {}, p = o.position;
      cap.plays.push([+relT().toFixed(4), name, p && isFinite(p.x) ? [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)] : null, isFinite(o.volume) ? +(+o.volume).toFixed(3) : null, isFinite(o.pitch) ? +(+o.pitch).toFixed(3) : null, o.refDistance || null, o.bus || null, o.variant ?? null]);
    }
    return play.call(this, name, opts);
  };
  sys.duck = function (s, r) { if (active) cap.ducks.push([+relT().toFixed(4), s, r]); return duck.call(this, s, r); };
  const upd = sys.update;
  sys.update = function (dt) {
    if (active && sys.camera && sys.camera.matrixWorld) {
      const e = sys.camera.matrixWorld.elements;
      const cars = [];
      const focus = sys._resolveFocus ? sys._resolveFocus() : null;
      for (const car of sys.cars.keys()) {
        const p = car.position, v = car.velocity, f = car.forward;
        if (!p) continue;
        const sid = String(car.id);
        if (!cap.specs[sid]) cap.specs[sid] = car.spec?.id || 'brute';
        let lat = 0, lon = 0, con = 0, loose = 0; const ws = car.wheels || [];
        for (const w of ws) { if (!w || !w.contact) continue; con++; if (/dirt|gravel|sand|grass/.test(w.surface)) loose++; lat = Math.max(lat, Math.abs(w.slipLat || 0)); lon = Math.max(lon, Math.abs(w.slipLong || 0)); }
        const r2 = (x) => +(+x || 0).toFixed(2);
        cars.push([sid, r2(p.x), r2(p.y), r2(p.z), r2(v?.x), r2(v?.y), r2(v?.z), r2(f?.x), r2(f?.y), r2(f?.z), r2(car.speed), Math.round(car.rpm || 0), car.maxRpm || 0, car.gear || 1, r2(car.controls?.throttle), car.wrecked ? 1 : 0, car.nitroActive ? 1 : 0, r2(car.health ?? 1), r2(car.scraping || 0), r2(lat), r2(lon), con, ws.length, loose, car === focus ? 1 : 0, car.airborne ? 1 : 0]);
      }
      cap.frames.push([+relT().toFixed(4), +dt.toFixed(4), Array.from(e, (x) => +x.toFixed(3)), cars, +(sys.slowmo || 0).toFixed(3)]);
    }
    return upd.call(this, dt);
  };
  bus.on('game:event-loaded', () => {
    t0 = sys.ctx.currentTime; active = true; cap.frames.length = 0; cap.plays.length = 0; cap.ducks.length = 0;
    const g = window.__game, secs = parseFloat(args().exitAfter || 30);
    // write shortly before --exitAfter quits
    setTimeout(() => {
      active = false;
      try { nodeRequire('fs').writeFileSync(file, JSON.stringify(cap)); console.log(`[aprobe] capture -> ${file}: ${cap.frames.length} frames, ${cap.plays.length} plays, ${cap.ducks.length} ducks`); } catch (e) { console.error('[aprobe] capture write failed', e); }
    }, Math.max(1, secs - 1.2) * 1000);
    void g;
  });
}

// ============================================================================================================ replay bench
function writeWav(path, chans, sr) {
  const fs = nodeRequire('fs');
  const n = chans[0].length, nc = chans.length;
  const buf = Buffer.alloc(44 + n * nc * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * nc * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(nc, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * nc * 2, 28); buf.writeUInt16LE(nc * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * nc * 2, 40);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, chans[c][i])) * 32767), o); o += 2; }
  fs.writeFileSync(path, buf);
}

/** Level/clipping stats of a rendered mix: peak, sample overs, 50 ms window RMS (dB) percentiles, dropouts. */
export function mixStats(L, R, sr) {
  let peak = 0, overs = 0, nearFull = 0;
  const win = Math.floor(sr * 0.05), rms = [];
  for (let i = 0; i < L.length; i += win) {
    let s = 0; const e = Math.min(L.length, i + win);
    for (let k = i; k < e; k++) {
      const a = Math.abs(L[k]), b = Math.abs(R[k]); const m = a > b ? a : b;
      if (m > peak) peak = m; if (m > 1) overs++; if (m > 0.97) nearFull++;
      s += L[k] * L[k] + R[k] * R[k];
    }
    rms.push(10 * Math.log10(s / (2 * (e - i)) + 1e-12));
  }
  // dropouts: a 50 ms window > 30 dB below both neighbours while those are loud
  let drops = 0;
  for (let i = 1; i < rms.length - 1; i++) if (rms[i - 1] > -40 && rms[i + 1] > -40 && rms[i] < Math.min(rms[i - 1], rms[i + 1]) - 30) drops++;
  return { peak, overs, nearFull, rmsP50: pct(rms, 0.5), rmsP95: pct(rms, 0.95), rmsMax: pct(rms, 1), drops };
}

export async function runReplay(liveSys, file, opts = {}) {
  const fs = nodeRequire('fs');
  const cap = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { AudioSystem } = await import('./Audio.js');
  const { CarVoice } = await import('./carsound.js');
  const { makeLoopBuffers } = await import('./synth.js');
  const { ENGINE_WORKLET_SOURCE } = await import('./engineWorklet.js');
  const { getSpec } = await import('../vehicle/specs.js');
  const THREE = await import('three');
  while (!liveSys.bank || !liveSys.bank.ready) await new Promise((r) => setTimeout(r, 100));
  const sr = cap.sr || liveSys.ctx.sampleRate;
  const lastT = cap.frames.length ? cap.frames[cap.frames.length - 1][0] : 10;
  const secs = Math.min(opts.secs || 1e9, lastT);
  const oc = new OfflineAudioContext(2, Math.ceil(secs * sr), sr);
  const nodes = countNodes(oc);
  const abl = new Set(String(opts.abl || '').split(',').filter(Boolean));
  if (abl.has('krate')) { // ablation: every panner / biquad / listener param k-rate
    const P = ['positionX', 'positionY', 'positionZ', 'orientationX', 'orientationY', 'orientationZ'];
    const cp = oc.createPanner, cb = oc.createBiquadFilter;
    oc.createPanner = function () { const n = cp.call(this); for (const k of P) n[k].automationRate = 'k-rate'; return n; };
    oc.createBiquadFilter = function () { const n = cb.call(this); for (const k of ['frequency', 'Q', 'gain', 'detune']) n[k].automationRate = 'k-rate'; return n; };
    const l = oc.listener; for (const k of ['positionX', 'positionY', 'positionZ', 'forwardX', 'forwardY', 'forwardZ', 'upX', 'upY', 'upZ']) if (l[k]) l[k].automationRate = 'k-rate';
  }
  const sys = new AudioSystem();
  sys._replaying = true;
  if (typeof sys.initOffline === 'function') await sys.initOffline(oc, liveSys.bank);
  else {
    sys.ctx = oc; sys._buildBuses(); sys.loops = makeLoopBuffers(oc);
    const url = URL.createObjectURL(new Blob([ENGINE_WORKLET_SOURCE], { type: 'application/javascript' }));
    await oc.audioWorklet.addModule(url);
    sys.workletOk = true; sys.ok = true;
    for (let i = 0; i < 6; i++) sys.voices.push(new CarVoice(sys, i));
    sys.bank = liveSys.bank;
    sys.applyVolumes();
  }
  nodes.total = 0; nodes.by = {};
  const b = sys.buses;
  if (abl.has('noreverb')) { try { b.revSend.disconnect(); } catch {} }
  if (abl.has('nocomp')) { try { b.master.disconnect(); b.comp.disconnect(); b.master.connect(b.out); } catch {} }
  if (abl.has('noengine')) for (const v of sys.voices) { try { v.engine.disconnect(); } catch {} }
  if (abl.has('nocarfx')) for (const v of sys.voices) { try { v.fxPan.disconnect(); } catch {} }
  if (abl.has('novoices')) sys.voices.length = 0;
  // fake camera + cars
  const cam = { matrixWorld: { elements: new Float32Array(16) } };
  sys.setListener(cam);
  const cars = new Map();
  const getCar = (sid) => {
    let c = cars.get(sid);
    if (!c) {
      c = { id: sid, name: sid, spec: getSpec(cap.specs[sid] || 'brute'), position: new THREE.Vector3(), velocity: new THREE.Vector3(), forward: new THREE.Vector3(0, 0, 1), speed: 0, rpm: 800, maxRpm: 6500, gear: 1, controls: { throttle: 0, brake: 0 }, wrecked: false, nitroActive: false, health: 1, scraping: 0, wheels: [], airborne: false };
      cars.set(sid, c); sys.attachCar(c);
    }
    return c;
  };
  let fi = 0, pi = 0, di = 0, cbMs = 0, pkOne = 0, frameN = 0;
  const perSec = [];
  const tWall0 = performance.now();
  let secMark = 1, secWall0 = tWall0, secCb0 = 0;
  const step = (t) => {
    const c0 = performance.now();
    // apply all frames up to t
    while (fi < cap.frames.length && cap.frames[fi][0] <= t + 1e-6) {
      const [ft, dt, m, cs] = cap.frames[fi++];
      cam.matrixWorld.elements.set(m);
      let focus = null;
      for (const s of cs) {
        const c = getCar(s[0]);
        c.position.set(s[1], s[2], s[3]); c.velocity.set(s[4], s[5], s[6]); c.forward.set(s[7], s[8], s[9]);
        c.speed = s[10]; c.rpm = s[11]; c.maxRpm = s[12] || 6500; c.gear = s[13]; c.controls.throttle = s[14]; c.wrecked = !!s[15]; c.nitroActive = !!s[16]; c.health = s[17]; c.scraping = s[18];
        const nW = s[22] || 4;
        if (c.wheels.length !== nW) { c.wheels = []; for (let k = 0; k < nW; k++) c.wheels.push({ contact: false, slipLat: 0, slipLong: 0, surface: 'asphalt' }); }
        for (let k = 0; k < nW; k++) { const w = c.wheels[k]; w.contact = k < s[21]; w.slipLat = s[19]; w.slipLong = s[20]; w.surface = k < s[23] ? 'dirt' : 'asphalt'; }
        c.airborne = !!s[25];
        if (s[24]) focus = c;
      }
      sys.setFocusCar(focus);
      sys.update(dt);
      frameN++;
      if (sys.active.size > pkOne) pkOne = sys.active.size;
      void ft;
    }
    while (pi < cap.plays.length && cap.plays[pi][0] <= t + 1e-6) {
      if (abl.has('nooneshot')) { pi++; continue; }
      const [, name, p, vol, pitch, ref, busName, variant] = cap.plays[pi++];
      const o = {};
      if (p) o.position = { x: p[0], y: p[1], z: p[2] };
      if (vol !== null) o.volume = vol; if (pitch !== null) o.pitch = pitch; if (ref) o.refDistance = ref; if (busName) o.bus = busName; if (variant !== null) o.variant = variant;
      sys.play(name, o);
      if (sys.active.size > pkOne) pkOne = sys.active.size;
    }
    while (di < cap.ducks.length && cap.ducks[di][0] <= t + 1e-6) { const [, s, r] = cap.ducks[di++]; sys.duck(s, r); }
    const c1 = performance.now();
    cbMs += c1 - c0;
    if (t >= secMark) {
      perSec.push({ wall: c1 - secWall0 - (cbMs - secCb0), cb: cbMs - secCb0 });
      secMark += 1; secWall0 = c1; secCb0 = cbMs;
    }
  };
  // suspend at every captured frame time (quantized to the render quantum)
  const q = 128 / sr;
  const times = new Set();
  for (const f of cap.frames) if (f[0] > 0 && f[0] < secs - q) times.add(Math.round(f[0] / q) * q);
  for (const t of times) oc.suspend(t).then(() => { step(oc.currentTime); oc.resume(); });
  const cpu0 = (typeof process !== 'undefined' && process.cpuUsage) ? process.cpuUsage() : null;
  const tR = performance.now();
  const buf = await oc.startRendering();
  const wall = performance.now() - tR;
  let cpuMs = 0; if (cpu0) { const cu = process.cpuUsage(cpu0); cpuMs = (cu.user + cu.system) / 1000; }
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  const ms = mixStats(L, R, sr);
  if (opts.wav) { try { writeWav(opts.wav, [L, R], sr); } catch (e) { console.warn('[replay] wav', e); } }
  const renderMs = wall - cbMs;
  const loads = perSec.map((s) => s.wall / 1000);
  const res = { secs: +secs.toFixed(2), frames: frameN, plays: cap.plays.length, wallMs: +wall.toFixed(0), cpuMs: +cpuMs.toFixed(0), cpuLoad: +((cpuMs - cbMs) / (secs * 1000)).toFixed(4), callbackMs: +cbMs.toFixed(0), renderMs: +renderMs.toFixed(0), load: +(renderMs / (secs * 1000)).toFixed(4), loadPerSecP50: +pct(loads, 0.5).toFixed(3), loadPerSecMax: +pct(loads, 1).toFixed(3), cbPerFrameMs: +(cbMs / Math.max(1, frameN)).toFixed(3), oneshotPeak: pkOne, nodesCreated: nodes.total, nodesBy: nodes.by, mix: ms };
  for (const c of cars.values()) sys.detachCar(c);
  return res;
}

/** Entry for --dev=audio --audioReplay=file: runs N replays, logs results, quits. */
export async function replayMain(liveSys, a) {
  const file = String(a.audioReplay), runs = parseInt(a.replayRuns || 3, 10);
  const all = [];
  while (!liveSys.bank || !liveSys.bank.ready) await new Promise((r) => setTimeout(r, 100));
  // keep the main thread + live audio idle so they do not disturb the offline render timing
  try { window.__game?.loop?.stop(); } catch {}
  try { await liveSys.ctx.suspend(); } catch {}
  const abls = String(a.abls || a.abl || '-').split(';');
  const res = new Map(abls.map((x) => [x, []]));
  for (let i = 0; i < runs; i++) {
    for (const ab of abls) {
      const r = await runReplay(liveSys, file, { abl: ab === '-' ? '' : ab.replace(/\+/g, ','), secs: a.replaySecs ? parseFloat(a.replaySecs) : undefined, wav: i === 0 && a.replayWav ? String(a.replayWav).replace(/\.wav$/, (ab === '-' ? '' : '_' + ab) + '.wav') : null });
      res.get(ab).push(r); all.push(r);
      console.log(`[replay] run ${i + 1}/${runs} abl=${ab}: ` + JSON.stringify(r));
    }
  }
  for (const [ab, rs] of res) {
    const med = (k) => pct(rs.map((r) => r[k]), 0.5), mn = (k) => Math.min(...rs.map((r) => r[k]));
    console.log(`[replay] abl=${ab} CPU min=${mn('cpuLoad').toFixed(3)} med=${med('cpuLoad').toFixed(3)} all=${rs.map((r) => r.cpuLoad.toFixed(3)).join(',')} | WALL min=${mn('load').toFixed(3)} med=${med('load').toFixed(3)} all=${rs.map((r) => r.load.toFixed(3)).join(',')} maxSec=${med('loadPerSecMax')} cbPerFrameMs=${med('cbPerFrameMs')} oneshotPeak=${med('oneshotPeak')} nodes=${med('nodesCreated')} peak=${rs[0].mix.peak.toFixed(3)} overs=${rs[0].mix.overs} drops=${rs[0].mix.drops} rmsP50=${rs[0].mix.rmsP50.toFixed(1)} rmsMax=${rs[0].mix.rmsMax.toFixed(1)}`);
  }
  quitApp(0);
}
