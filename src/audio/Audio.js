// AUDIO (owned by AUDIO agent): all game audio. One global instance (created once by Game).
//
// Contract:
//   const audio = new AudioSystem(); await audio.init()        (Web Audio; never throws — degrades to a silent no-op)
//   audio.setListener(camera)                                    3D listener follows camera each frame
//   audio.setFocusCar(car|null)                                  car the camera follows (louder, full detail). Falls back to
//                                                                  the camera rig target, then the car nearest the listener.
//   audio.attachCar(car) / audio.detachCar(car)                  engine/tire/scrape/nitro loops driven by the public Car state
//   audio.update(dt)                                             per frame
//   audio.play(name, {position?, volume?, pitch?}) -> handle|null   one-shots: 'ui_move','ui_select','ui_back','countdown','go',
//                                                                  'checkpoint','lap','finish','wrecked','explosion','glass','impact_light',
//                                                                  'impact_heavy','ragdoll_thud','crowd_cheer','crowd_groan','crowd_ooh',
//                                                                  'nitro_pickup','horn','score','combo','scream','oof','thump','tinkle',
//                                                                  'wood','plastic','clang','concrete','water','land','part','nitro_burst','whoosh'
//                                                                  handle = { stop(fadeSec?), setPosition(v3) }
//   audio.music  -> { start(), stop(), next(), setVolume(v), nowPlaying (string|null), onTrackChange(fn) -> unsubscribe }
//                   plays random files from env.musicDir (mp3/ogg/wav/m4a/flac/aac), shuffled, 2 s crossfade, re-scanned on
//                   each track change; empty folder -> procedural "Wreckopolis Radio". Emits bus 'audio:track' {title}.
//   audio.setVolumes({master, sfx, music, engine})
//   audio.setPaused(bool)       mute game-world sound (pause menu); music + UI keep playing
//   audio.setSlowmo(0..1)       amount of slow-motion effect (0 = off, 1 = full): pitch-down + low-pass on world sound
//   audio.clearScene()          stop all scene sounds (on event unload)
// The audio module subscribes to bus events itself: car:impact, car:shift, car:land, car:nitro, car:part, car:wrecked,
// car:explode, explosion, driver:ejected, ragdoll:impact, prop:hit, prop:broken, score:trick, score:combo-end, car:nearmiss,
// race:lap, race:finish, race:checkpoint, mode:go, game:event-loaded (auto 3-2-1 countdown beeps), audio:play {name, opts}.
import { bus } from '../core/events.js';
import { args as envArgs } from '../core/env.js';
import { ENGINE_WORKLET_SOURCE } from './engineWorklet.js';
import { SFX, makeLoopBuffers } from './synth.js';
import { CarVoice, CarSound } from './carsound.js';
import { MusicPlayer } from './music.js';

const MAX_VOICES = 6;
const MAX_ONESHOTS = 56;
const STINGERS = new Set(['countdown', 'go', 'lap', 'finish', 'checkpoint', 'wrecked']);
const PER_NAME_MAX = { crunch_light: 6, crunch_heavy: 5, thump: 6, tinkle: 4, glass: 4, wood: 5, plastic: 5, clang: 4, concrete: 4, explosion: 4, scream: 3, oof: 3, ragdoll_thud: 5, crowd_cheer: 1, crowd_groan: 1, crowd_ooh: 1, land: 4, part: 3, water: 3, whoosh: 2, score: 3 };
const REF_DIST = { explosion: 30, crunch_heavy: 12, scream: 10, crowd_cheer: 40, crowd_groan: 40, crowd_ooh: 40, water: 6, horn: 15 };
// FIX-HITCH: secondary impact layers, rate-limited per 50 ms window in play()
const MINOR = new Set(['thump', 'tinkle', 'clang', 'crunch_light', 'wood', 'plastic', 'concrete', 'ragdoll_thud', 'land', 'part', 'oof', 'water']);
const MINOR_PER_WINDOW = 8;

function makeRand(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

/** Pre-renders every SFX variant offline so runtime playback is one buffer source. */
export class SfxBank {
  constructor(ctx) { this.ctx = ctx; this.buffers = new Map(); this.ready = false; this.cancelled = false; }
  async renderAll() {
    const sr = this.ctx.sampleRate;
    const t0 = performance.now();
    // FIX-HITCH: crash/explosion sounds first (until a sound is in the bank every play() synthesizes it live on the main
    // thread = a hitch), and 3 offline renders in flight at once (each OfflineAudioContext renders on its own thread):
    // the bank used to take ~8 s, i.e. the first crashes of a quick race all hit the live-synthesis path.
    const first = ['ui_move', 'ui_select', 'ui_back', 'countdown', 'go', 'thump', 'crunch_light', 'crunch_heavy', 'glass', 'land', 'explosion',
      'tinkle', 'clang', 'wood', 'plastic', 'concrete', 'part', 'ragdoll_thud', 'oof', 'scream', 'nitro_burst', 'wrecked', 'water', 'splat', 'bonecrack', 'yelp'];
    const last = ['crowd_bed', 'crowd_cheer', 'crowd_groan', 'crowd_ooh'];
    const order = [...first, ...Object.keys(SFX).filter((n) => !first.includes(n) && !last.includes(n)), ...last].filter((n) => SFX[n]);
    const byDef = new Map(), queue = [];
    for (const name of order) { const def = SFX[name]; if (!byDef.has(def)) { byDef.set(def, []); queue.push(name); } byDef.get(def).push(name); }
    const worker = async () => {
      while (queue.length && !this.cancelled) {
        const name = queue.shift(), def = SFX[name];
        const list = [];
        for (let v = 0; v < (def.variants || 1); v++) {
          try {
            const buf = await renderSfx(name, v, sr);
            if (buf) list.push(buf);
          } catch (e) { console.warn('[audio] render failed', name, e); }
        }
        if (list.length) for (const n of byDef.get(def)) this.buffers.set(n, list);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (this.cancelled) return;
    this.ready = true;
    console.log(`[audio] sfx bank ready: ${this.buffers.size} sounds in ${(performance.now() - t0).toFixed(0)} ms`);
  }
  get(name) { const l = this.buffers.get(name); return l && l.length ? l : null; }
}

/** Offline-render one SFX variant, peak-normalized to 0.9. Returns AudioBuffer|null. */
export async function renderSfx(name, variant, sr, normalize = true) {
  const def = SFX[name];
  if (!def) return null;
  const len = Math.ceil(def.dur * sr);
  const oc = new OfflineAudioContext(1, len, sr);
  const g = oc.createGain(); g.connect(oc.destination);
  def.fn(oc, g, 0.002, makeRand(1234 + variant * 7919 + name.length * 31), { variant });
  const buf = await oc.startRendering();
  const d = buf.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
  if (!(peak > 1e-5)) return null;
  if (normalize) {
    // loudness-aware normalization: peak <= 0.9 and RMS <= ~0.14 so dense sounds (screams, horns) don't dominate
    let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
    const rms = Math.sqrt(sum / d.length);
    const k = Math.min(0.9 / peak, 0.14 / Math.max(1e-6, rms));
    for (let i = 0; i < d.length; i++) d[i] *= k;
  }
  return buf;
}

export class AudioSystem {
  constructor() {
    this.ok = false;
    this.ctx = null;
    this.buses = null;
    this.cars = new Map();       // car -> CarSound
    this.voices = [];
    this.camera = null;
    this.focusCar = null;
    this.mode = null;
    this.paused = false;
    this.slowmo = 0; this.slowRate = 1;
    this.volumes = { master: 0.9, sfx: 0.9, music: 0.6, engine: 0.9 };
    this.active = new Set();     // live one-shot handles
    this.followers = [];
    this.lastPlay = Object.create(null);
    this.lastExplosion = { t: -9, x: 0, y: 0, z: 0 };
    this.pairTimes = new Map();
    this.L = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, has: false };
    this._voiceTimer = 0;
    this._errCount = 0;
    this._lastCountdown = null;
    this._carSeeds = new WeakMap();
    this._ragdollTimes = new WeakMap();
    this._propBudget = 6;
    this._chains = Object.create(null); // pooled one-shot output chains per bus (FIX-HITCH)
    this._minorT = -9; this._minorN = 0;
    this._sortList = [];
    this._attractT = 0; this._attract = false;
    this.music = new MusicPlayer(this);
  }

  // ------------------------------------------------------------------ init
  async init() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('no WebAudio');
      this.ctx = new AC({ latencyHint: 'interactive' });
      this._buildBuses();
      this.loops = makeLoopBuffers(this.ctx);
      try {
        const url = URL.createObjectURL(new Blob([ENGINE_WORKLET_SOURCE], { type: 'application/javascript' }));
        await this.ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        this.workletOk = true;
      } catch (e) { console.warn('[audio] engine worklet unavailable, engines disabled', e); this.workletOk = false; }
      this.ok = true;
      if (this.workletOk) for (let i = 0; i < MAX_VOICES; i++) { try { this.voices.push(new CarVoice(this, i)); } catch (e) { console.warn('[audio] voice', e); break; } }
      this._subscribe();
      this._gestureResume();
      this.bank = new SfxBank(this.ctx);
      setTimeout(() => { this.bank.renderAll().catch((e) => console.warn('[audio] bank', e)); }, 50);
      this.applyVolumes();
      if (envArgs().audioDebug) this._debugMeters();
      if (envArgs().audioRecord && this.workletOk) this._startRecorder(String(envArgs().audioRecord), parseFloat(envArgs().audioRecordSecs || 20));
      console.log(`[audio] ready: ${this.ctx.sampleRate} Hz, ${this.voices.length} engine voices, state=${this.ctx.state}`);
    } catch (e) {
      console.warn('[audio] disabled:', e && e.message || e);
      this.ok = false;
    }
  }

  _buildBuses() {
    const ctx = this.ctx;
    const g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const b = {};
    b.master = g(this.volumes.master);
    b.comp = ctx.createDynamicsCompressor();
    b.comp.threshold.value = -14; b.comp.knee.value = 8; b.comp.ratio.value = 4; b.comp.attack.value = 0.004; b.comp.release.value = 0.22;
    b.limiter = ctx.createDynamicsCompressor();
    b.limiter.threshold.value = -2.5; b.limiter.knee.value = 0; b.limiter.ratio.value = 20; b.limiter.attack.value = 0.001; b.limiter.release.value = 0.08;
    b.out = g(0.95);
    b.master.connect(b.comp); b.comp.connect(b.limiter); b.limiter.connect(b.out); b.out.connect(ctx.destination);
    // world (engines + sfx): ducking -> slowmo low-pass -> pause gate -> master
    b.worldMix = g(1);
    b.slowLP = ctx.createBiquadFilter(); b.slowLP.type = 'lowpass'; b.slowLP.frequency.value = 20000; b.slowLP.Q.value = 0.8;
    b.pause = g(1);
    b.worldMix.connect(b.slowLP); b.slowLP.connect(b.pause); b.pause.connect(b.master);
    b.engine = g(this.volumes.engine); b.engineDuck = g(1); b.engine.connect(b.engineDuck); b.engineDuck.connect(b.worldMix);
    b.sfx = g(this.volumes.sfx); b.sfxDuck = g(1); b.sfx.connect(b.sfxDuck); b.sfxDuck.connect(b.worldMix);
    b.big = g(this.volumes.sfx); b.big.connect(b.worldMix);   // explosions: not ducked by themselves
    // city reverb (generated impulse) fed from world buses
    b.revSend = g(0.22); b.reverb = ctx.createConvolver(); b.reverb.buffer = this._makeImpulse(); b.revRet = g(0.6);
    b.engineDuck.connect(b.revSend); b.sfxDuck.connect(b.revSend); b.big.connect(b.revSend);
    b.revSend.connect(b.reverb); b.reverb.connect(b.revRet); b.revRet.connect(b.worldMix);
    // ui + music bypass pause/slowmo
    b.ui = g(this.volumes.sfx); b.ui.connect(b.master);
    b.music = g(this.volumes.music); b.musicDuck = g(1); b.music.connect(b.musicDuck); b.musicDuck.connect(b.master);
    this.buses = b;
  }

  _makeImpulse() {
    const ctx = this.ctx, sr = ctx.sampleRate, len = Math.floor(sr * 1.6);
    const buf = ctx.createBuffer(2, len, sr);
    const R = makeRand(4242);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const cut = 0.6 * Math.exp(-t * 2.2) + 0.05;   // darker tail
        lp += ((R() * 2 - 1) - lp) * cut;
        d[i] = lp * Math.exp(-t / 0.32) * (t < 0.012 ? t / 0.012 : 1);
      }
      // building slap-back early reflections
      for (const [ms, a] of [[17, 0.5], [31, 0.35], [47, 0.3], [73, 0.22], [109, 0.15]]) {
        const i = Math.floor((ms + ch * 3.7) * sr / 1000); if (i < len) d[i] += a * (R() < 0.5 ? -1 : 1);
      }
    }
    return buf;
  }

  _gestureResume() {
    const resume = () => {
      if (!this.ctx) return;
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
      if (this.ctx.state === 'running') { window.removeEventListener('pointerdown', resume, true); window.removeEventListener('keydown', resume, true); }
    };
    window.addEventListener('pointerdown', resume, true);
    window.addEventListener('keydown', resume, true);
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  // ------------------------------------------------------------------ mix controls
  setVolumes(v = {}) {
    for (const k of ['master', 'sfx', 'music', 'engine']) if (typeof v[k] === 'number' && isFinite(v[k])) this.volumes[k] = Math.max(0, Math.min(1.5, v[k]));
    this.applyVolumes();
  }
  applyVolumes() {
    if (!this.ok) return;
    const b = this.buses, now = this.ctx.currentTime, V = this.volumes;
    b.master.gain.setTargetAtTime(V.master, now, 0.05);
    b.sfx.gain.setTargetAtTime(V.sfx, now, 0.05);
    b.big.gain.setTargetAtTime(V.sfx, now, 0.05);
    b.ui.gain.setTargetAtTime(V.sfx, now, 0.05);
    b.engine.gain.setTargetAtTime(V.engine * 0.8, now, 0.05);
    b.music.gain.setTargetAtTime(V.music * 0.8, now, 0.05);
  }
  setPaused(p) {
    this.paused = !!p;
    if (!this.ok) return;
    const now = this.ctx.currentTime;
    this.buses.pause.gain.setTargetAtTime(this.paused ? 0 : 1, now, this.paused ? 0.05 : 0.15);
    this.buses.musicDuck.gain.setTargetAtTime(this.paused ? 0.6 : 1, now, 0.2);
  }
  setSlowmo(v) {
    this._manualSlowmo = clamp01(+v || 0) > 0;
    this._applySlowmo(v);
  }
  _applySlowmo(v) {
    this.slowmo = clamp01(+v || 0);
    this.slowRate = 1 - 0.45 * this.slowmo;
    if (!this.ok) return;
    const f = 20000 * Math.pow(900 / 20000, this.slowmo);
    this.buses.slowLP.frequency.setTargetAtTime(f, this.ctx.currentTime, 0.08);
  }
  /** Brief ducking so a shockwave feels physical. strength 0..1 */
  duck(strength = 1, recover = 1.2) {
    if (!this.ok) return;
    const b = this.buses, now = this.ctx.currentTime, s = clamp01(strength);
    const dip = (param, depth) => {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
      param.setTargetAtTime(1 - depth * s, now, 0.012);
      param.setTargetAtTime(1, now + 0.12 + 0.2 * s, recover / 4);
    };
    dip(b.engineDuck.gain, 0.8); dip(b.sfxDuck.gain, 0.6);
    if (!this.paused) dip(b.musicDuck.gain, 0.45);
  }

  // ------------------------------------------------------------------ listener + focus
  setListener(camera) { this.camera = camera || null; this.L.has = false; }
  setFocusCar(car) { this.focusCar = car || null; }

  _updateListener(dt) {
    const cam = this.camera, L = this.L;
    if (!cam || !cam.matrixWorld) return;
    const e = cam.matrixWorld.elements;
    const x = e[12], y = e[13], z = e[14];
    for (let i = 0; i < 16; i++) if (e[i] - e[i] !== 0) return; // NaN/Infinity camera: keep the last listener pose
    if (L.has && dt > 0) {
      let vx = (x - L.x) / dt, vy = (y - L.y) / dt, vz = (z - L.z) / dt;
      const sp2 = vx * vx + vy * vy + vz * vz;
      if (sp2 > 120 * 120) { vx = 0; vy = 0; vz = 0; } // camera cut
      const k = Math.min(1, dt * 6);
      L.vx += (vx - L.vx) * k; L.vy += (vy - L.vy) * k; L.vz += (vz - L.vz) * k;
    }
    L.x = x; L.y = y; L.z = z; L.has = true;
    const ls = this.ctx.listener;
    let fx = -e[8], fy = -e[9], fz = -e[10];
    const ux = e[4], uy = e[5], uz = e[6];
    const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
    if (ls.positionX) {
      const now = this.ctx.currentTime;
      ls.positionX.setTargetAtTime(x, now, 0.015); ls.positionY.setTargetAtTime(y, now, 0.015); ls.positionZ.setTargetAtTime(z, now, 0.015);
      ls.forwardX.setTargetAtTime(fx, now, 0.015); ls.forwardY.setTargetAtTime(fy, now, 0.015); ls.forwardZ.setTargetAtTime(fz, now, 0.015);
      ls.upX.setTargetAtTime(ux, now, 0.015); ls.upY.setTargetAtTime(uy, now, 0.015); ls.upZ.setTargetAtTime(uz, now, 0.015);
    } else if (ls.setPosition) { ls.setPosition(x, y, z); ls.setOrientation(fx, fy, fz, ux, uy, uz); }
  }

  _resolveFocus() {
    if (this.focusCar && this.cars.has(this.focusCar)) return this.focusCar;
    let t = null;
    try { t = window.__game?.cameraRig?.target || null; } catch {}
    if (t && this.cars.has(t)) return t;
    let best = null, bd = 1e18;
    for (const cs of this.cars.values()) if (cs.dist < bd) { bd = cs.dist; best = cs.car; }
    return best;
  }

  carSeed(car) { let s = this._carSeeds.get(car); if (s === undefined) { s = Math.random() * 100; this._carSeeds.set(car, s); } return s; }

  // ------------------------------------------------------------------ cars
  attachCar(car) {
    if (!car || this.cars.has(car)) return;
    this.cars.set(car, new CarSound(this, car));
    this._voiceTimer = 0;
  }
  detachCar(car) {
    const cs = this.cars.get(car);
    if (!cs) return;
    if (cs.voice && this.ok) cs.voice.release(this.ctx.currentTime);
    cs.voice = null;
    this.cars.delete(car);
    if (this.focusCar === car) this.focusCar = null;
  }

  _assignVoices(focus) {
    if (!this.voices.length) return;
    const now = this.ctx.currentTime;
    const list = this._sortList;
    list.length = 0;
    for (const cs of this.cars.values()) {
      cs.score = cs.car === focus ? -1 : cs.dist * (cs.voice ? 0.8 : 1);
      if (cs.dist > 400 && cs.car !== focus) cs.score = 1e9;
      list.push(cs);
    }
    list.sort(byScore);
    const n = Math.min(this.voices.length, list.length);
    // release voices of cars that dropped out
    for (let i = n; i < list.length; i++) { const cs = list[i]; if (cs.voice) { cs.voice.release(now); cs.voice = null; } }
    for (let i = 0; i < n; i++) {
      const cs = list[i];
      if (cs.score >= 1e9) { if (cs.voice) { cs.voice.release(now); cs.voice = null; } continue; }
      if (cs.voice) continue;
      let v = null;
      for (const vo of this.voices) if (!vo.car && vo.releaseUntil <= now) { v = vo; break; }
      if (!v) break;
      v.assign(cs.car); cs.voice = v;
    }
    list.length = 0;
  }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    if (!this.ok) return;
    try {
      if (!(dt > 0)) dt = 1 / 60;
      const now = this.ctx.currentTime;
      this._updateListener(dt);
      const L = this.L;
      const focus = this._resolveFocus();
      this._voiceTimer -= dt;
      for (const cs of this.cars.values()) {
        try { cs.update(dt, now, L, focus, this.slowRate); } catch (e) { if (this._errCount++ < 5) console.error('[audio] car update failed', e && e.stack || e); }
      }
      if (this._voiceTimer <= 0) { this._voiceTimer = 0.2; this._assignVoices(focus); }
      // followers (screams following a flying ragdoll)
      for (let i = this.followers.length - 1; i >= 0; i--) {
        const f = this.followers[i];
        if (now > f.until || f.handle.done) { this.followers.splice(i, 1); continue; }
        const p = f.getPos();
        if (p) f.handle.setPosition(p);
      }
      this._propBudget = Math.min(6, this._propBudget + dt * 30);
      this._updateAmbience(dt, now);
      // follow the game loop's slow-motion time scale automatically (unless setSlowmo() is driving it)
      if (!this._manualSlowmo) {
        let ts = 1;
        try { const g = window.__game; if (g && g.loop && typeof g.loop.timeScale === 'number' && !g.paused) ts = g.loop.timeScale; } catch {}
        const amt = clamp01((1 - ts) / 0.8);
        if (Math.abs(amt - this.slowmo) > 0.02 || (amt === 0 && this.slowmo !== 0)) this._applySlowmo(amt);
      }
      // menu attract race: keep the world sounds in the background so the music leads
      this._attractT -= dt;
      if (this._attractT <= 0) {
        this._attractT = 0.5;
        let attract = false;
        try { const g = window.__game; attract = !!(g && g.attract && g.mode && g.mode.def && g.mode.def.attract); } catch {}
        if (attract !== this._attract) { this._attract = attract; this.buses.worldMix.gain.setTargetAtTime(attract ? 0.35 : 1, now, 0.3); }
      }
      this._autoCountdown();
    } catch (e) {
      if (this._errCount++ < 5) console.error('[audio] update failed', e && e.stack || e);
    }
  }

  /** Light city ambience during events: distant traffic hum + the odd bird, dog or far-away horn. */
  _updateAmbience(dt, now) {
    const active = this.cars.size > 0 && !this._attract && !this.paused;
    if (!this._amb) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource(); src.buffer = this.loops.brown; src.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380;
      const src2 = ctx.createBufferSource(); src2.buffer = this.loops.pink; src2.loop = true; src2.playbackRate.value = 0.7;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.6;
      const g2 = ctx.createGain(); g2.gain.value = 0.25;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(lp); lp.connect(g); src2.connect(bp); bp.connect(g2); g2.connect(g); g.connect(this.buses.sfx);
      src.start(); src2.start(0, 0.7);
      this._amb = { g, on: false, next: 3 };
    }
    const a = this._amb;
    if (active !== a.on) { a.on = active; a.g.gain.setTargetAtTime(active ? 0.06 : 0, now, 0.8); }
    // stadium crowd bed for derby / stunt arenas
    const kind = this.mode && this.mode.def ? this.mode.def.kind : null;
    const wantCrowd = active && (kind === 'derby' || kind === 'stunt');
    if (wantCrowd && !a.crowd && this.bank && this.bank.get('crowd_bed')) {
      const buf = this.bank.get('crowd_bed')[0];
      const g = this.ctx.createGain(); g.gain.value = 0; g.connect(this.buses.sfx);
      const srcs = [0, buf.duration / 2].map((off) => { const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.loopStart = 0.8; s.loopEnd = buf.duration - 0.8; s.connect(g); s.start(now, 0.8 + off); return s; });
      g.gain.setTargetAtTime(0.45, now, 1.0);
      a.crowd = { g, srcs };
    } else if (!wantCrowd && a.crowd) {
      const c = a.crowd; a.crowd = null;
      c.g.gain.setTargetAtTime(0, now, 0.3);
      for (const s of c.srcs) { try { s.stop(now + 1.5); } catch {} s.onended = () => { try { s.disconnect(); c.g.disconnect(); } catch {} }; }
    }
    if (!active) return;
    a.next -= dt;
    if (a.next > 0) return;
    a.next = 3 + Math.random() * 7;
    const L = this.L, ang = Math.random() * Math.PI * 2, r = Math.random();
    const pos = this._ambPos || (this._ambPos = { x: 0, y: 0, z: 0 });
    if (r < 0.55) { const d = 15 + Math.random() * 30; pos.x = L.x + Math.cos(ang) * d; pos.y = L.y + 6 + Math.random() * 6; pos.z = L.z + Math.sin(ang) * d; this.play('bird', { position: pos, volume: 0.6 + Math.random() * 0.4 }); }
    else if (r < 0.7) { const d = 70 + Math.random() * 60; pos.x = L.x + Math.cos(ang) * d; pos.y = L.y; pos.z = L.z + Math.sin(ang) * d; this.play('horn', { position: pos, volume: 0.6, pitch: 0.8 + Math.random() * 0.4 }); }
    else if (r < 0.8) { const d = 40 + Math.random() * 40; pos.x = L.x + Math.cos(ang) * d; pos.y = L.y; pos.z = L.z + Math.sin(ang) * d; this.play('dog', { position: pos, volume: 0.7, pitch: 0.85 + Math.random() * 0.3 }); }
  }

  _autoCountdown() {
    const m = this.mode;
    if (!m || !m.def || m.def.attract || m.def.kind === 'dev' || m.started || typeof m.countdown !== 'function') return;
    const c = m.countdown();
    if (!(c > 0 && c <= 3.05)) return;
    const n = Math.ceil(c);
    if (n !== this._lastCountdown && n >= 1 && n <= 3) { this._lastCountdown = n; this.play('countdown'); }
  }

  // ------------------------------------------------------------------ one-shots
  play(name, opts = {}) {
    if (!this.ok || !name) return null;
    try {
      opts = opts || {};
      const def = SFX[name];
      if (!def) { if (!this._warned) this._warned = new Set(); if (!this._warned.has(name)) { this._warned.add(name); console.warn('[audio] unknown sound', name); } return null; }
      const ctx = this.ctx, now = ctx.currentTime;
      if (STINGERS.has(name)) { if (now - (this.lastPlay[name] ?? -9) < 0.35) return null; }
      this.lastPlay[name] = now;
      // concurrency limits
      const maxN = PER_NAME_MAX[name] || 6;
      let count = 0, total = 0, oldest = null, oldestAll = null;
      for (const h of this.active) {
        if (h.stopping) continue;
        total++;
        if (!oldestAll || h.t0 < oldestAll.t0) oldestAll = h;
        if (h.name === name) { count++; if (!oldest || h.t0 < oldest.t0) oldest = h; }
      }
      if (count >= maxN && oldest) { oldest.stop(0.03); if (oldest === oldestAll) oldestAll = null; total--; }
      if (total >= MAX_ONESHOTS && oldestAll) oldestAll.stop(0.03);

      const busName = opts.bus || def.bus || (name === 'explosion' ? 'big' : 'sfx');
      const dest = this.buses[busName] || this.buses.sfx;
      const world = busName !== 'ui' && busName !== 'music';
      const vol = (isFinite(opts.volume) ? opts.volume : 1) * (def.gain ?? 1);
      if (!(vol > 0.0005)) return null;
      // FIX-HITCH: a chain reaction fired 15-25 one-shots in one frame (~0.2 ms of node creation each). Minor layers
      // beyond MINOR_PER_WINDOW per 50 ms are dropped (nobody hears the 11th clang under 3 explosions).
      if (world && MINOR.has(name)) {
        if (now - this._minorT > 0.05) { this._minorT = now; this._minorN = 0; }
        if (++this._minorN > MINOR_PER_WINDOW) return null;
      }
      let out, pan = null, lp = null, delay = 0, chain = null;
      const pos = opts.position;
      if (pos && world && isFinite(pos.x) && isFinite(pos.y) && isFinite(pos.z)) {
        const L = this.L;
        const d = L.has ? Math.hypot(pos.x - L.x, pos.y - L.y, pos.z - L.z) : 0;
        // FIX-HITCH: pooled, permanently wired gain -> (low-pass) -> panner chains: play() only creates the buffer source
        chain = this._acquireChain(busName, dest, d > 30);
        out = chain.out; pan = chain.pan; lp = chain.lp;
        out.gain.cancelScheduledValues(0); out.gain.setValueAtTime(Math.min(4, vol), now);
        pan.refDistance = opts.refDistance || REF_DIST[name] || 8;
        pan.positionX.cancelScheduledValues(0); pan.positionY.cancelScheduledValues(0); pan.positionZ.cancelScheduledValues(0);
        pan.positionX.setValueAtTime(pos.x, now); pan.positionY.setValueAtTime(pos.y, now); pan.positionZ.setValueAtTime(pos.z, now);
        if (lp) lp.frequency.setValueAtTime(Math.max(700, 18000 * Math.exp(-d / 90)), now); // air absorption: far crashes/explosions turn into rumbles
        if (name === 'explosion' && d > 50) delay = Math.min(0.45, d / 343); // speed of sound: flash first, boom after
      } else { out = ctx.createGain(); out.gain.value = Math.min(4, vol); out.connect(dest); }

      const handle = { name, world, t0: now, done: false, stopping: false, out, pan, src: null, live: null, timer: null, stop: null, setPosition: null };
      const cleanup = () => {
        if (handle.done) return; handle.done = true;
        this.active.delete(handle);
        if (handle.timer) clearTimeout(handle.timer);
        try { if (handle.src) handle.src.disconnect(); } catch {}
        try { if (handle.live) handle.live.disconnect(); } catch {}
        if (chain) this._releaseChain(chain);
        else { try { out.disconnect(); } catch {} }
      };
      handle.stop = (fade = 0.05) => {
        if (handle.done || handle.stopping) return;
        handle.stopping = true;
        const t = ctx.currentTime, f = Math.max(0.01, fade);
        try { out.gain.cancelScheduledValues(t); out.gain.setValueAtTime(out.gain.value, t); out.gain.linearRampToValueAtTime(0, t + f); } catch {}
        if (handle.src) { try { handle.src.stop(t + f + 0.01); } catch { cleanup(); } }
        else { clearTimeout(handle.timer); handle.timer = setTimeout(cleanup, f * 1000 + 50); }
      };
      handle.setPosition = (p) => {
        if (!pan || handle.done || !p || !isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) return;
        const t = ctx.currentTime;
        pan.positionX.setTargetAtTime(p.x, t, 0.03); pan.positionY.setTargetAtTime(p.y, t, 0.03); pan.positionZ.setTargetAtTime(p.z, t, 0.03);
      };
      const bufs = this.bank && this.bank.get(name);
      const rate = (isFinite(opts.pitch) ? opts.pitch : 1) * (world ? this.slowRate : 1) * (def.bus === 'ui' ? 1 : (0.96 + Math.random() * 0.08));
      if (bufs) {
        let idx = Math.floor(Math.random() * bufs.length);
        if (bufs.length > 1 && idx === def._lastIdx) idx = (idx + 1) % bufs.length;
        if (opts.variant !== undefined && bufs[opts.variant]) idx = opts.variant;
        def._lastIdx = idx;
        const src = ctx.createBufferSource(); src.buffer = bufs[idx];
        src.playbackRate.value = Math.max(0.25, Math.min(4, rate));
        src.connect(out);
        src.onended = cleanup;
        src.start(now + 0.002 + delay);
        handle.src = src;
      } else {
        // bank still rendering: synthesize live
        const live = ctx.createGain(); live.gain.value = 0.5; live.connect(out);
        handle.live = live;
        def.fn(ctx, live, now + 0.005, Math.random, { variant: opts.variant });
        handle.timer = setTimeout(cleanup, (def.dur + 0.3) * 1000);
      }
      this.active.add(handle);
      return handle;
    } catch (e) {
      if (this._errCount++ < 5) console.error('[audio] play failed', name, e);
      return null;
    }
  }

  /** Pooled positional output chain (gain -> [low-pass] -> panner -> bus), wired once and reused (FIX-HITCH). */
  _acquireChain(busName, dest, far) {
    const key = busName + (far ? ':f' : ':n');
    const pool = this._chains[key] || (this._chains[key] = []);
    let c = pool.pop();
    if (!c) {
      const ctx = this.ctx;
      const out = ctx.createGain(); out.gain.value = 0;
      const pan = ctx.createPanner();
      pan.panningModel = 'equalpower'; pan.distanceModel = 'inverse'; pan.rolloffFactor = 1; pan.maxDistance = 10000;
      let lp = null;
      if (far) { lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.5; out.connect(lp); lp.connect(pan); }
      else out.connect(pan);
      pan.connect(dest);
      c = { key, out, pan, lp };
    }
    return c;
  }

  _releaseChain(c) {
    try { const t = this.ctx.currentTime; c.out.gain.cancelScheduledValues(0); c.out.gain.setValueAtTime(0, t); } catch {}
    const pool = this._chains[c.key];
    if (pool && pool.length < 48) pool.push(c);
    else { try { c.out.disconnect(); c.pan.disconnect(); c.lp?.disconnect(); } catch {} }
  }

  _follow(handle, getPos, seconds) { if (handle) this.followers.push({ handle, getPos, until: this.ctx.currentTime + seconds }); }

  // ------------------------------------------------------------------ bus events
  _subscribe() {
    const on = (t, fn) => bus.on(t, (p) => { try { if (this.ok) fn(p || {}); } catch (e) { if (this._errCount++ < 5) console.error('[audio] handler', t, e); } });
    this._offs = [
      on('car:impact', (e) => this._onImpact(e)),
      on('car:shift', (e) => { const cs = this.cars.get(e.car); if (cs) { cs.lastShiftEvt = this.ctx.currentTime; cs.gear = e.car.gear; cs.onShift(e.up !== undefined ? !!e.up : true); } }),
      on('car:land', (e) => {
        const s = e.impactSpeed ?? (e.airTime ? e.airTime * 6 : 4);
        if (s < 1.5 || !e.car) return;
        const v = clamp01(s / 12);
        this.play('land', { position: e.car.position, volume: 0.35 + 0.65 * v, pitch: 1.1 - 0.25 * v });
        if (s > 9) this.play('crunch_light', { position: e.car.position, volume: 0.4 * v });
      }),
      on('car:nitro', (e) => {
        if (!e.active || !e.car) return;
        const cs = this.cars.get(e.car);
        const isF = e.car === this._resolveFocus();
        this.play('nitro_burst', { position: e.car.position, volume: isF ? 0.9 : 0.55 });
        if (cs && cs.voice) cs.voice.pop(0.6);
      }),
      on('car:part', (e) => {
        const cs = this.cars.get(e.car); const now = this.ctx.currentTime;
        if (cs) { if (now - cs.lastPart < 0.25) return; cs.lastPart = now; }
        const p = e.object?.position || e.car?.position;
        this.play('part', { position: p, volume: 0.7 });
      }),
      on('car:wrecked', (e) => {
        if (!e.car) return;
        this.play('crunch_heavy', { position: e.car.position, volume: 1 });
        const kind = this.mode?.def?.kind;
        if ((kind === 'derby' || kind === 'stunt') && e.car !== this.mode?.localCar) setTimeout(() => this.play('crowd_cheer', { volume: 0.55 }), 200);
        const local = this.mode?.localCar;
        if (local && e.car === local) { this.play('wrecked'); setTimeout(() => this.play('crowd_groan', { volume: 0.6 }), 400); }
      }),
      on('car:explode', (e) => this._onExplosion(e.position || e.car?.position, 1.2, true)),
      on('explosion', (e) => this._onExplosion(e.position, clamp01((e.radius || 8) / 12) * 0.6 + clamp01((e.force || 20) / 40) * 0.6, false)),
      on('driver:ejected', (e) => {
        const car = e.car, rd = e.ragdoll;
        const p = car?.position || this._ragPos(rd);
        this.play('glass', { position: p, volume: 0.9 });
        const h = this.play('scream', { position: this._ragPos(rd) || p, volume: 1, pitch: 0.9 + Math.random() * 0.25 });
        if (rd) this._follow(h, () => this._ragPos(rd), 2.5);
        if (car && (car === this.mode?.localCar || car === this._resolveFocus())) setTimeout(() => this.play('crowd_ooh', { volume: 0.55 }), 250);
      }),
      on('ragdoll:impact', (e) => {
        const imp = e.impulse || 0;
        if (imp < 40) return;
        const now = this.ctx.currentTime, key = e.ragdoll && typeof e.ragdoll === 'object' ? e.ragdoll : this;
        const last = this._ragdollTimes.get(key) || { thud: -9, oof: -9 };
        const v = clamp01(imp / 500);
        const p = e.point || this._ragPos(e.ragdoll);
        if (now - last.thud > 0.12) { last.thud = now; this.play('ragdoll_thud', { position: p, volume: 0.3 + 0.7 * v }); }
        if (now - last.oof > 0.7 && imp > 120 && Math.random() < 0.8) { last.oof = now; this.play('oof', { position: p, volume: 0.5 + 0.5 * v, pitch: 0.9 + Math.random() * 0.25 }); }
        this._ragdollTimes.set(key, last);
      }),
      on('prop:hit', (e) => {
        const imp = e.impulse || 0;
        if (imp < 800 || this._propBudget < 1) return;
        this._propBudget -= 1;
        const v = clamp01(imp / 8000);
        const name = this._materialSound(e.material, e.kind);
        this.play(name, { position: e.point, volume: 0.25 + 0.4 * v, pitch: 1.1 });
      }),
      on('prop:broken', (e) => this._onPropBroken(e)),
      on('score:trick', (e) => {
        if (e.car && !this._isLocalish(e.car)) return;
        const m = Math.max(1, e.multiplier || e.combo || 1);
        this.play('score', { pitch: Math.min(2.2, 1 + (m - 1) * 0.07) });
      }),
      on('score:combo-end', (e) => {
        if (e.car && !this._isLocalish(e.car)) return;
        if ((e.total || 0) > 0) this.play('combo');
        if ((e.total || 0) >= 2500) setTimeout(() => this.play('crowd_cheer', { volume: 0.6 }), 150);
      }),
      on('car:nearmiss', (e) => {
        if (!e.car || !this._isLocalish(e.car)) return;
        this.play('whoosh', { position: e.other?.position, volume: clamp01((e.speed || 20) / 40) });
      }),
      on('race:lap', (e) => { if (!e.car || e.car === this.mode?.localCar) this.play('lap'); }),
      on('race:checkpoint', (e) => { if (!e.car || e.car === this.mode?.localCar) this.play('checkpoint'); }),
      on('race:finish', (e) => { if (!e.car || e.car === this.mode?.localCar) { this.play('finish'); setTimeout(() => this.play('crowd_cheer', { volume: 0.8 }), 300); } }),
      on('mode:go', (e) => { const m = e.mode || this.mode; if (m && m.def && (m.def.attract || m.def.kind === 'dev')) return; this.play('go'); }),
      on('game:event-loaded', (e) => {
        this.mode = e.mode || null; this._lastCountdown = null;
        if (!this.music.started && !this.music.explicitStop && !envArgs().noMusic) this.music.start();
      }),
      on('audio:play', (e) => this.play(e.name, e.opts || {})),
    ];
  }

  _isLocalish(car) { const lc = this.mode?.localCar; return lc ? car === lc : car === this._resolveFocus(); }

  _ragPos(rd) {
    if (!rd) return null;
    if (rd.position && rd.position.x !== undefined) return rd.position;
    try { const t = rd.pelvis?.translation?.(); if (t) return t; } catch {}
    return rd.object?.position || null;
  }

  _materialSound(material, kind) {
    const k = String(kind || '').toLowerCase();
    if (/hydrant/.test(k)) return 'water';
    if (/glass|window|bottle|phone|booth|neon/.test(k)) return 'glass';
    switch (material) {
      case 'wood': return 'wood';
      case 'glass': return 'glass';
      case 'plastic': case 'rubber': return 'plastic';
      case 'concrete': return 'concrete';
      case 'water': return 'water';
      case 'flesh': return 'ragdoll_thud';
      default: return 'clang';
    }
  }

  _onPropBroken(e) {
    if (this._propBudget < 1) return;
    this._propBudget -= 1;
    const p = e.position || e.prop?.position;
    const name = this._materialSound(e.material, e.kind);
    const big = (e.value || 0) > 200;
    this.play(name, { position: p, volume: big ? 1 : 0.8 });
    if (name === 'water') this.play('clang', { position: p, volume: 0.7 });
    if (e.material === 'metal' && name !== 'water') this.play('crunch_light', { position: p, volume: 0.5 });
    if (name === 'glass' && big) this.play('tinkle', { position: p, volume: 0.6 });
  }

  _onImpact(e) {
    const car = e.car; if (!car || e.scrape) return; // continuous scrapes are the per-car grind loop (car.scraping)
    const now = this.ctx.currentTime;
    if (e.otherKind === 'ragdoll') { // ran somebody over: comedic thud + grunt
      const rd = e.other, last = this._ragdollTimes.get(rd || this) || { thud: -9, oof: -9 };
      if (now - last.thud > 0.15) { last.thud = now; this.play('ragdoll_thud', { position: e.point || car.position, volume: 1 }); }
      if (now - last.oof > 0.6) { last.oof = now; this.play('oof', { position: e.point || car.position, volume: 1, pitch: 0.9 + Math.random() * 0.3 }); }
      this._ragdollTimes.set(rd || this, last);
      return;
    }
    const rel = e.relSpeed || 0, imp = e.impulse || 0, mass = car.spec?.mass || 1500;
    const I = Math.max(clamp01((rel - 1.5) / 22), clamp01(imp / (mass * 14)));
    if (!(I >= 0.04)) return;
    const cs = this.cars.get(car);
    if (cs) {
      if (now - cs.lastImpact < 0.09 && I < cs.lastImpactI * 1.6) return;
      cs.lastImpact = now; cs.lastImpactI = I;
    }
    if (e.otherKind === 'car' && e.other) { // both cars report the same crash -> play once
      const a = String(car.id), b = String(e.other.id);
      const key = a < b ? a + '|' + b : b + '|' + a;
      const t = this.pairTimes.get(key);
      if (t !== undefined && now - t < 0.12) return;
      this.pairTimes.set(key, now);
      if (this.pairTimes.size > 200) this.pairTimes.clear();
    }
    const pos = e.point || car.position;
    const mat = e.material || (e.otherKind === 'car' ? 'metal' : 'concrete');
    this.play('thump', { position: pos, volume: 0.3 + 0.8 * I, pitch: 1.15 - 0.3 * I });
    this.play(I > 0.42 ? 'crunch_heavy' : 'crunch_light', { position: pos, volume: 0.35 + 0.65 * I, pitch: 1.05 - 0.15 * I });
    if (mat !== 'metal' && I > 0.15) {
      const m = this._materialSound(mat, e.otherKind === 'prop' ? e.other?.kind : '');
      if (m !== 'clang' && m !== 'ragdoll_thud') this.play(m, { position: pos, volume: 0.4 + 0.5 * I });
    }
    if (I > 0.6) this.play('tinkle', { position: pos, volume: 0.4 + 0.4 * I });
    if (I > 0.72 && Math.random() < 0.5) this.play('glass', { position: pos, volume: 0.35 + 0.3 * I, pitch: 0.9 + Math.random() * 0.2 }); // side windows go
    if (I > 0.85) this.play('thump', { position: pos, volume: 1, pitch: 0.65 });
    if (I > 0.75 && car === this._resolveFocus()) this.duck(0.25, 0.5);
  }

  _onExplosion(pos, strength, isCar) {
    if (!pos) return;
    const now = this.ctx.currentTime, le = this.lastExplosion;
    const dx = pos.x - le.x, dy = pos.y - le.y, dz = pos.z - le.z;
    if (now - le.t < 0.2 && dx * dx + dy * dy + dz * dz < 16) return; // car:explode + explosion for the same blast
    le.t = now; le.x = pos.x; le.y = pos.y; le.z = pos.z;
    const s = Math.max(0.4, Math.min(1.3, strength));
    this.play('explosion', { position: pos, volume: s, pitch: 0.92 + Math.random() * 0.12 - (isCar ? 0.05 : 0) });
    if (isCar) this.play('crunch_heavy', { position: pos, volume: 0.8 });
    const L = this.L;
    const d = Math.hypot(pos.x - L.x, pos.y - L.y, pos.z - L.z);
    const near = clamp01(1 - d / 120);
    if (near > 0.05) this.duck(near * s, 1.4);
  }

  // ------------------------------------------------------------------ scene lifecycle
  clearScene() {
    if (!this.ok) return;
    try {
      const now = this.ctx.currentTime;
      for (const cs of this.cars.values()) if (cs.voice) cs.voice.release(now);
      this.cars.clear();
      this.focusCar = null; this.mode = null;
      for (const h of [...this.active]) if (h.world) h.stop(0.08);
      this.followers.length = 0;
      this.pairTimes.clear();
      const b = this.buses;
      for (const d of [b.engineDuck, b.sfxDuck, b.musicDuck]) { d.gain.cancelScheduledValues(now); d.gain.setTargetAtTime(this.paused && d === b.musicDuck ? 0.6 : 1, now, 0.1); }
      this._manualSlowmo = false; this._applySlowmo(0);
    } catch (e) { console.error('[audio] clearScene', e); }
  }

  /** --audioDebug: log live RMS/peak per bus every 2 s (verifies real-time output without listening). */
  _debugMeters() {
    const ctx = this.ctx, b = this.buses;
    const taps = { engine: b.engineDuck, sfx: b.sfxDuck, big: b.big, music: b.musicDuck, ui: b.ui, out: b.out };
    const meters = {};
    for (const k of Object.keys(taps)) { const a = ctx.createAnalyser(); a.fftSize = 2048; taps[k].connect(a); meters[k] = { a, buf: new Float32Array(2048), peak: 0, sum: 0, n: 0 }; }
    setInterval(() => {
      for (const k in meters) {
        const m = meters[k]; m.a.getFloatTimeDomainData(m.buf);
        for (let i = 0; i < m.buf.length; i++) { const v = m.buf[i]; const av = Math.abs(v); if (av > m.peak) m.peak = av; m.sum += v * v; }
        m.n += m.buf.length;
      }
    }, 45);
    setInterval(() => {
      const parts = [];
      for (const k in meters) { const m = meters[k]; parts.push(`${k}=${Math.sqrt(m.sum / Math.max(1, m.n)).toFixed(3)}/${m.peak.toFixed(2)}`); m.peak = 0; m.sum = 0; m.n = 0; }
      let extra = '';
      try { const ps = ctx.playoutStats; if (ps) extra = ` glitchFrames=${ps.fallbackFramesEvents ?? ps.fallbackFrames ?? '?'} latencyMs=${(ps.averageLatency ?? 0).toFixed?.(1) ?? ps.averageLatency}`; } catch {}
      console.log('[audio] meters rms/peak ' + parts.join(' ') + extra);
    }, 2000);
  }

  /** --audioRecord=<file.wav> [--audioRecordSecs=20]: capture the final mix to a 16-bit WAV (for offline inspection). */
  _startRecorder(file, secs) {
    try {
      const ctx = this.ctx, sr = ctx.sampleRate, max = Math.floor(sr * secs);
      const L = new Float32Array(max), R = new Float32Array(max);
      let n = 0, done = false;
      const rec = new AudioWorkletNode(ctx, 'wreck-recorder', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
      this.buses.out.connect(rec);
      const finish = () => {
        if (done) return; done = true;
        try { rec.port.postMessage('stop'); this.buses.out.disconnect(rec); } catch {}
        try {
          const fs = window.require('fs');
          const buf = Buffer.alloc(44 + n * 4);
          buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
          buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
          buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
          for (let i = 0, o = 44; i < n; i++, o += 4) { buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), o); buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), o + 2); }
          fs.writeFileSync(file, buf);
          console.log(`[audio] recorded ${(n / sr).toFixed(1)} s -> ${file}`);
        } catch (e) { console.warn('[audio] record write failed', e); }
      };
      rec.port.onmessage = (e) => {
        if (done) return;
        const [l, r] = e.data, k = Math.min(l.length, max - n);
        L.set(k === l.length ? l : l.subarray(0, k), n); R.set(k === r.length ? r : r.subarray(0, k), n); n += k;
        if (n >= max) finish();
      };
      window.addEventListener('beforeunload', finish);
      this._finishRecording = finish;
    } catch (e) { console.warn('[audio] recorder failed', e); }
  }

  /** Debug info for overlays/tests. */
  stats() {
    return { ok: this.ok, state: this.ctx?.state, cars: this.cars.size, voices: this.voices.filter((v) => v.car).length, oneshots: this.active.size, bank: !!this.bank?.ready, music: this.music.nowPlaying };
  }
}

function byScore(a, b) { return a.score - b.score; }
