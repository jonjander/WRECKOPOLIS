// AUDIO: music. Plays the user's own files from env.musicDir (shuffled, crossfaded, re-scanned on every track change)
// and falls back to "Wreckopolis Radio": a procedural 90s skate-punk generator, so the game is never silent.
// Browser/PWA build (FIX-WEB): no folder to read -> env.musicList = the release's soundtrack as site-relative URLs
// (music/playlist.json, fetched by src/platform/web.js before the game starts), streamed from the site.
import { getEnv, nodeRequire } from '../core/env.js';
import { bus } from '../core/events.js';
import { noiseBuf, shaper, formantVoice } from './synth.js';
import { kRate } from './nodes.js';

const EXTS = new Set(['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.aac', '.opus', '.webm']);
const XFADE = 2.0;

export function titleFromFile(file) {
  let s = String(file).replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  if (getEnv().isWeb) { try { s = decodeURIComponent(s); } catch {} } // browser build: URL-encoded file names
  s = s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(\d{1,2}[-.]\s?)?\d{1,3}\s*(\.|-|–)?\s+(?=\S)/, ''); // "01 - ", "1-02 ", "07. "
  return s || 'Unknown Track';
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; } return a; }

export class MusicPlayer {
  constructor(sys) {
    this.sys = sys;
    this.nowPlaying = null;
    this.started = false;
    this.explicitStop = false;
    this.listeners = [];
    this.decks = [];
    this.active = null;     // current deck or 'radio'
    this.bag = []; this.played = new Set(); this.last = null;
    this.errors = 0;
    this.radio = null;
    this.volume = 1;
    this._xfadeTimer = null;
  }

  _ready() { return this.sys.ok && this.sys.ctx; }

  _init() {
    if (this.out || !this._ready()) return !!this.out;
    const ctx = this.sys.ctx;
    this.out = ctx.createGain(); this.out.gain.value = this.volume;
    this.out.connect(this.sys.buses.music);
    return true;
  }

  start() {
    this.explicitStop = false;
    if (this.started) return;
    if (!this._init()) return;
    this.started = true;
    this.next();
  }

  stop() {
    this.explicitStop = true;
    if (!this.started) return;
    this.started = false;
    const now = this.sys.ctx.currentTime;
    for (const d of this.decks) this._fadeDeck(d, 0, 0.8, true);
    if (this.radio) this.radio.stop(now + 0.8);
    this.active = null; this.nowPlaying = null;
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1.5, +v || 0));
    if (this.out) this.out.gain.setTargetAtTime(this.volume, this.sys.ctx.currentTime, 0.1);
  }

  onTrackChange(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((f) => f !== fn); }; }

  scan() {
    try {
      if (getEnv().isWeb) return (getEnv().musicList || []).slice();
      const dir = getEnv().musicDir;
      if (!dir) return [];
      const fs = nodeRequire('fs'), path = nodeRequire('path');
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir).filter((f) => EXTS.has(path.extname(f).toLowerCase())).map((f) => path.join(dir, f));
    } catch (e) { console.warn('[audio] music scan failed', e); return []; }
  }

  _pick(files) {
    const set = new Set(files);
    this.bag = this.bag.filter((f) => set.has(f));
    for (const f of files) if (!this.played.has(f) && !this.bag.includes(f)) this.bag.splice(Math.floor(Math.random() * (this.bag.length + 1)), 0, f);
    if (!this.bag.length) {
      this.played.clear();
      this.bag = shuffle(files.slice());
      if (this.bag.length > 1 && this.bag[this.bag.length - 1] === this.last) this.bag.unshift(this.bag.pop());
    }
    const f = this.bag.pop();
    this.played.add(f); this.last = f;
    return f;
  }

  next() {
    if (!this._init()) return;
    this.started = true;
    const files = this.scan();
    if (files.length && this.errors < Math.max(3, files.length * 2)) this._playFile(this._pick(files));
    else this._playRadio();
  }

  _announce(title) {
    this.nowPlaying = title;
    console.log('[audio] now playing: ' + title);
    bus.emit('audio:track', { title });
    for (const fn of this.listeners) { try { fn(title); } catch (e) { console.error(e); } }
  }

  _makeDeck() {
    const ctx = this.sys.ctx;
    const el = new Audio();
    el.preload = 'auto';
    const src = ctx.createMediaElementSource(el);
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(g); g.connect(this.out);
    const deck = { el, src, g, xfading: false, file: null };
    el.addEventListener('timeupdate', () => {
      if (deck !== this.active || deck.xfading || !this.started) return;
      const d = el.duration;
      if (d && isFinite(d) && d > XFADE * 3 && d - el.currentTime < XFADE) { deck.xfading = true; this.next(); }
    });
    el.addEventListener('ended', () => { if (deck === this.active && !deck.xfading && this.started) { deck.xfading = true; this.next(); } });
    el.addEventListener('error', () => {
      if (deck !== this.active) return;
      console.warn('[audio] could not play', deck.file);
      this.errors++;
      deck.xfading = true;
      setTimeout(() => { if (this.started && deck === this.active) this.next(); }, 300);
    });
    el.addEventListener('playing', () => { if (deck === this.active) { this.errors = 0; if (getEnv().args.audioDebug) console.log('[audio] deck playing', deck.file, 'duration', el.duration); } });
    this.decks.push(deck);
    return deck;
  }

  _fadeDeck(deck, to, time, pauseAfter) {
    const now = this.sys.ctx.currentTime;
    deck.g.gain.cancelScheduledValues(now);
    deck.g.gain.setValueAtTime(deck.g.gain.value, now);
    deck.g.gain.linearRampToValueAtTime(to, now + time);
    if (pauseAfter) setTimeout(() => { if (deck !== this.active) { try { deck.el.pause(); } catch {} } }, time * 1000 + 100);
  }

  _playFile(file) {
    try {
      const prev = this.active;
      let deck = this.decks.find((d) => d !== prev);
      if (!deck) deck = this._makeDeck();
      deck.file = file; deck.xfading = false;
      // encodes spaces, å/ä/ö, #, % correctly (browser build: file is already a site-relative URL)
      deck.el.src = getEnv().isWeb ? file : nodeRequire('url').pathToFileURL(file).href;
      deck.el.currentTime = 0;
      this.active = deck;
      const p = deck.el.play();
      if (p && p.catch) p.catch((e) => { if (deck === this.active && e && e.name !== 'AbortError') { console.warn('[audio] play() failed', e.message); } });
      this._fadeDeck(deck, 1, prev ? XFADE : 0.3, false);
      if (prev && prev !== 'radio') this._fadeDeck(prev, 0, XFADE, true);
      if (prev === 'radio' && this.radio) this.radio.stop(this.sys.ctx.currentTime + XFADE);
      this._announce(titleFromFile(file));
    } catch (e) {
      console.warn('[audio] music file failed', e);
      this.errors++;
      this._playRadio();
    }
  }

  _playRadio() {
    const prev = this.active;
    if (prev && prev !== 'radio') this._fadeDeck(prev, 0, XFADE, true);
    if (!this.radio) this.radio = new Radio(this.sys.ctx, this.out, () => { if (this.started && this.active === 'radio') this.next(); });
    this.active = 'radio';
    const title = this.radio.startSong();
    this._announce(title);
  }

  /** Duck music (big crashes). */
  dispose() {
    try { this.stop(); } catch {}
    if (this.radio) this.radio.dispose();
  }
}

// =====================================================================================================
// Wreckopolis Radio — procedural 90s skate-punk / rock generator (drums + bass + double-tracked distorted
// power-chord guitars + the odd square-lead hook). Each "song" gets its own tempo, key, progressions and form.
// =====================================================================================================
const BANDS = ['The Crumple Zones', 'Airbag Assassins', 'Hubcap Heroes', 'Totaled', 'Rust Bucket Riot', 'Lug Nut Lunatics',
  'Grease Monkey Mafia', 'The Fender Benders', 'Insurance Fraud', 'Skid Row Kids', 'Bumper Cars Of Doom', 'Muffler Men',
  'Gasoline Grandmas', 'The Whiplash', 'Tailgate Party Animals', 'Dented', 'Scrapyard Saints', 'Nitro Nuns'];
const SONGS = ['Wrecked Again', 'Pedal To The Metal', 'Junkyard Romance', 'No Brakes No Problem', 'Totally Totaled',
  'Gasoline Breakfast', 'Crash Test Dummy Love', 'Ten Car Pileup', 'Smash It Up', 'Hood Ornament', 'Flaming Wreck',
  'Body Shop Blues', 'Burnout City', 'Windshield Diver', 'Dad\'s Station Wagon', 'Demolition Prom', 'Sideways Forever',
  'Skid Mark Symphony', 'Airborne', 'Parts Everywhere', 'Bent Axle Boogie', 'Last Lap Lunatic'];
const PROGS = [[0, 7, 9, 5], [0, 5, 7, 5], [9, 5, 0, 7], [0, 10, 5, 0], [0, 8, 3, 10], [0, 3, 5, 3], [0, 5, 10, 7], [0, 7, 5, 7], [0, 0, 10, 5]];

function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }

class Radio {
  constructor(ctx, out, onEnd) {
    this.ctx = ctx; this.onEnd = onEnd;
    this.out = ctx.createGain(); this.out.gain.value = 0;
    this.out.connect(out);
    // drum bus + light glue compression
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -16; this.comp.ratio.value = 3; this.comp.attack.value = 0.005; this.comp.release.value = 0.15;
    this.level = ctx.createGain(); this.level.gain.value = 0.42;
    this.comp.connect(this.level); this.level.connect(this.out);
    this.drums = ctx.createGain(); this.drums.gain.value = 0.9; this.drums.connect(this.comp);
    this.bass = ctx.createGain(); this.bass.gain.value = 0.55;
    const bl = ctx.createBiquadFilter(); bl.type = 'lowpass'; bl.frequency.value = 900; bl.Q.value = 0.9;
    const bsh = shaper(ctx, 2);
    this.bass.connect(bsh); bsh.connect(bl); bl.connect(this.comp);
    // two guitars (L/R), each: input -> HP -> pre-gain -> heavy distortion -> mid bump -> cab LP -> pan
    this.gtr = [-0.65, 0.65].map((pan) => {
      const inp = ctx.createGain(); inp.gain.value = 1;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 110;
      const pre = ctx.createGain(); pre.gain.value = 6;
      const dist = shaper(ctx, 9);
      const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 900; mid.gain.value = 4; mid.Q.value = 0.8;
      const cab = ctx.createBiquadFilter(); cab.type = 'lowpass'; cab.frequency.value = 4200; cab.Q.value = 0.7;
      kRate(cab.frequency, cab.Q, cab.gain, cab.detune); // FIX-AUDIO: automated per chord -> per-sample coefficients otherwise
      const cab2 = ctx.createBiquadFilter(); cab2.type = 'lowpass'; cab2.frequency.value = 6000; cab2.Q.value = 0.5;
      const g = ctx.createGain(); g.gain.value = 0.16;
      const p = ctx.createStereoPanner(); p.pan.value = pan;
      inp.connect(hp); hp.connect(pre); pre.connect(dist); dist.connect(mid); mid.connect(cab); cab.connect(cab2); cab2.connect(g); g.connect(p); p.connect(this.comp);
      return { inp, cab };
    });
    this.lead = ctx.createGain(); this.lead.gain.value = 0.07;
    const ll = ctx.createBiquadFilter(); ll.type = 'lowpass'; ll.frequency.value = 3000;
    const ld = ctx.createDelay(1); ld.delayTime.value = 0.3; const lfb = ctx.createGain(); lfb.gain.value = 0.25;
    this.lead.connect(ll); ll.connect(this.comp); ll.connect(ld); ld.connect(lfb); lfb.connect(ld); lfb.connect(this.comp);
    // gang vocals ("whoa-oh!") with a little slap delay
    this.vox = ctx.createGain(); this.vox.gain.value = 0.55;
    const vd = ctx.createDelay(0.5); vd.delayTime.value = 0.11; const vg = ctx.createGain(); vg.gain.value = 0.3;
    this.vox.connect(this.comp); this.vox.connect(vd); vd.connect(vg); vg.connect(this.comp);
    this.timer = null; this.song = null; this.nextTime = 0; this.step = 0; this.songsPlayed = 0;
  }

  whoa(t, root, sd) {
    // "WHOA - OH - OH": 3 syllables, 3 detuned singers spread across the stereo field
    const syl = [[7, 2.5, 'o'], [12, 1.5, 'o'], [7, 3.5, 'u']];
    for (let v = 0; v < 3; v++) {
      const R = Math.random;
      const pan = this.ctx.createStereoPanner(); pan.pan.value = (v - 1) * 0.6; pan.connect(this.vox);
      let tt = t + v * 0.012;
      for (const [iv, len, vow] of syl) {
        const f = mtof(root + 12 + iv) * (1 + (v - 1) * 0.004), d = len * sd;
        formantVoice(this.ctx, pan, tt, R, { dur: d, f0: [[0, f * 0.97], [0.05, f], [d, f]], vowels: [[0, 'o'], [d * 0.7, vow]], amp: [[0, 0], [0.04, 0.32], [d * 0.8, 0.28], [d, 0]], vib: 5 + v, vibDepth: 0.012, breath: 0.25, rasp: 2.2 });
        tt += d;
      }
    }
  }

  /** Build a song description. R: random fn. */
  makeSong(R = Math.random) {
    const pick = (a) => a[Math.floor(R() * a.length)];
    const bpm = R() < 0.75 ? 168 + Math.floor(R() * 36) : 138 + Math.floor(R() * 20);
    const key = 40 + Math.floor(R() * 8); // E2..B2 power chord roots
    const verseP = pick(PROGS), chorusP = pick(PROGS), bridgeP = pick(PROGS);
    let form = [['intro', 4], ['verse', 8], ['chorus', 8], ['verse', 8], ['chorus', 8], ['bridge', 4 + 4 * Math.floor(R() * 2)], ['chorus', 8], ['chorus', 8], ['outro', 2]];
    if (getEnv().args.radioShort) form = [['chorus', 3], ['outro', 2]]; // test: very short songs
    const bars = [];
    for (const [sec, n] of form) {
      const prog = sec === 'verse' ? verseP : sec === 'bridge' ? bridgeP : sec === 'intro' ? chorusP : chorusP;
      const len = sec === 'verse' ? 2 : 1; // verse chords last 2 bars
      for (let b = 0; b < n; b++) bars.push({ sec, chord: prog[Math.floor(b / len) % prog.length], fill: b === n - 1 && sec !== 'outro', first: b === 0 });
    }
    // hook: 8-step square lead motif over chorus (pentatonic)
    const pent = [0, 3, 5, 7, 10, 12, 15];
    const hook = []; for (let i = 0; i < 16; i++) hook.push(R() < 0.6 ? pent[Math.floor(R() * pent.length)] : null);
    const title = pick(BANDS) + ' - ' + pick(SONGS);
    return { bpm, key, bars, hook, title, stepDur: 60 / bpm / 2, whoa: R() < 0.75 };
  }

  /** Station ID between songs: a cheesy sung "Wreck-o-po-lis Ra-di-o!" choir jingle + synth stab. Returns its length (s). */
  jingle(t) {
    const ctx = this.ctx, R = Math.random;
    const syl = [['e', 67, 0.16], ['o', 67, 0.12], ['o', 69, 0.12], ['i', 71, 0.22], ['a', 74, 0.16], ['i', 71, 0.12], ['o', 79, 0.75]];
    const harm = [0, -3, -7]; // simple triad-ish choir below the melody
    const jg = ctx.createGain(); jg.gain.value = 2.4; jg.connect(this.vox);
    for (let v = 0; v < 3; v++) {
      const pan = ctx.createStereoPanner(); pan.pan.value = (v - 1) * 0.5; pan.connect(jg);
      let tt = t;
      for (const [vow, m, len] of syl) {
        const f = mtof(m + harm[v] - 12 * (v === 2 ? 1 : 0));
        formantVoice(ctx, pan, tt, R, { dur: len, f0: [[0, f * 0.98], [0.03, f], [len, f]], vowels: [[0, vow], [len, vow]], amp: [[0, 0], [0.02, 1.0], [len * 0.85, 0.9], [len, 0]], vib: 6, vibDepth: len > 0.5 ? 0.02 : 0.006, breath: 0.2, rasp: 1.6, shift: 1.15 });
        tt += len + 0.02;
      }
    }
    // consonant clicks for "wreCK", "Po", "Di"
    for (const [dt, f] of [[0.15, 3000], [0.31, 1800], [0.8, 2500]]) this._noise(t + dt, 0.05, 'bandpass', f, 1.5, 0.25, 0.008);
    // synth brass stab + cymbal swell on the last syllable
    const tl = t + 1.08;
    for (const m of [67, 71, 74, 79]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m);
      const g = ctx.createGain(); g.gain.setValueAtTime(0, tl); g.gain.linearRampToValueAtTime(0.2, tl + 0.02); g.gain.setTargetAtTime(0, tl + 0.4, 0.15);
      o.connect(g); g.connect(this.lead); o.start(tl); o.stop(tl + 1.4); o.onended = () => { o.disconnect(); g.disconnect(); };
    }
    this.crash(tl, 0.8); this.kick(tl, 1);
    return 2.2;
  }

  startSong(seedSong) {
    const ctx = this.ctx;
    this.song = seedSong || this.makeSong();
    this.step = 0;
    this.nextTime = ctx.currentTime + 0.15;
    if (this.songsPlayed++ > 0) { try { this.nextTime += this.jingle(ctx.currentTime + 0.1); } catch (e) { console.warn('[audio] jingle', e); } }
    const now = ctx.currentTime;
    this.out.gain.cancelScheduledValues(now); this.out.gain.setValueAtTime(this.out.gain.value, now); this.out.gain.linearRampToValueAtTime(1, now + 0.4);
    this.ended = false;
    if (!this.timer) this.timer = setInterval(() => { try { this.pump(); } catch (e) { console.error('[audio] radio', e); } }, 40);
    return this.song.title;
  }

  stop(at) {
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now); this.out.gain.setValueAtTime(this.out.gain.value, now); this.out.gain.linearRampToValueAtTime(0, Math.max(now + 0.05, at || now));
    this.song = null;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  pump() {
    if (!this.song) return;
    const horizon = this.ctx.currentTime + 0.4; // FIX-AUDIO: survives a 350 ms main-thread hitch without dropping notes
    while (this.song && this.nextTime < horizon) {
      const total = this.song.bars.length * 8;
      if (this.step >= total) {
        if (!this.ended) { this.ended = true; const s = this.song; setTimeout(() => { if (this.song === s) this.onEnd(); }, 2200); }
        return;
      }
      this.scheduleStep(this.step, this.nextTime);
      this.step++; this.nextTime += this.song.stepDur;
    }
  }

  /** Render a range offline (used by the audio test). */
  scheduleAll(song, t0, maxSteps) {
    this.song = song;
    let t = t0;
    const total = Math.min(song.bars.length * 8, maxSteps);
    for (let s = 0; s < total; s++) { this.scheduleStep(s, t); t += song.stepDur; }
  }

  scheduleStep(step, t) {
    const S = this.song, bar = S.bars[Math.floor(step / 8)], i = step % 8;
    const sd = S.stepDur, root = S.key + bar.chord;
    const sec = bar.sec;
    // ---- drums
    if (sec === 'outro') {
      if (step % 8 === 0 && Math.floor(step / 8) === S.bars.length - 2) { this.kick(t, 1); this.crash(t, 1); }
    } else if (bar.fill && i >= 4) {
      this.snare(t, 0.6 + (i - 4) * 0.12); this.snare(t + sd / 2, 0.5 + (i - 4) * 0.12);
      if (i === 4) this.kick(t, 0.9);
    } else if (sec === 'chorus' || sec === 'intro') {
      // skate-punk "polka" beat: kick on downbeats, snare on upbeats
      if (i % 2 === 0) this.kick(t, 1); else this.snare(t, 0.85);
      this.hat(t, i % 2 === 0 ? 0.5 : 0.35, true);
      if (bar.first && i === 0) this.crash(t, 0.9);
    } else if (sec === 'bridge') {
      if (i === 0 || i === 3) this.kick(t, 1);
      if (i === 4) this.snare(t, 1);
      this.hat(t, 0.4, i % 2 === 1);
      if (bar.first && i === 0) this.crash(t, 0.7);
    } else { // verse rock beat
      if (i === 0 || i === 3 || i === 5) this.kick(t, i === 0 ? 1 : 0.8);
      if (i === 2 || i === 6) this.snare(t, 0.95);
      this.hat(t, i % 2 === 0 ? 0.45 : 0.3, false);
    }
    // ---- bass: driving 8ths on the root, walk on the last 8th
    if (sec !== 'outro' || step % 8 === 0) {
      const note = (i === 7 && bar.fill) ? root + 7 : root;
      this.bassNote(t, mtof(note - 12), sec === 'outro' ? sd * 7 : sd * 0.9);
    }
    // ---- guitars
    const f = mtof(root);
    if (sec === 'verse') {
      this.chord(t, f, sd * 0.55, 0.55, 1300); // palm-muted chugs
    } else if (sec === 'outro') {
      if (i === 0) this.chord(t, f, sd * 14, 1, 4200);
    } else if (sec === 'bridge') {
      if (i === 0 || i === 3 || i === 6) this.chord(t, f, sd * 2.6, 0.9, 3800);
    } else {
      this.chord(t, f, sd * 0.95, 0.85, 4200); // open downstroke 8ths
    }
    // ---- gang vocals on every other chorus bar
    if (S.whoa && sec === 'chorus' && i === 0 && (Math.floor(step / 8) % 2) === 0) this.whoa(t, root, sd);
    // ---- square lead hook in second half of choruses
    if (sec === 'chorus' && (Math.floor(step / 8) % 8) >= 4) {
      const h = S.hook[(step % 16)];
      if (h !== null && h !== undefined) this.leadNote(t, mtof(S.key + 24 + h), sd * 0.9);
    }
  }

  // ---- instruments
  kick(t, a) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(160, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.08);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a * 0.9, t + 0.002); g.gain.setTargetAtTime(0, t + 0.01, 0.07);
    o.connect(g); g.connect(this.drums); o.start(t); o.stop(t + 0.4);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }
  _noise(t, dur, type, f, q, a, decay) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = noiseBuf(ctx);
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + 0.001); g.gain.setTargetAtTime(0, t + 0.002, decay);
    s.connect(fl); fl.connect(g); g.connect(this.drums);
    s.start(t, Math.random() * 1.5); s.stop(t + dur);
    s.onended = () => { s.disconnect(); fl.disconnect(); g.disconnect(); };
  }
  snare(t, a) {
    const ctx = this.ctx;
    this._noise(t, 0.3, 'bandpass', 2200, 0.7, a * 0.7, 0.05);
    this._noise(t, 0.3, 'highpass', 5000, 0.7, a * 0.3, 0.06);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(170, t + 0.05);
    const g = ctx.createGain(); g.gain.setValueAtTime(a * 0.5, t); g.gain.setTargetAtTime(0, t + 0.005, 0.03);
    o.connect(g); g.connect(this.drums); o.start(t); o.stop(t + 0.2);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }
  hat(t, a, open) { this._noise(t, open ? 0.3 : 0.08, 'highpass', 7500, 0.7, a * 0.25, open ? 0.06 : 0.015); }
  crash(t, a) { this._noise(t, 2.0, 'highpass', 4500, 0.5, a * 0.35, 0.5); }
  bassNote(t, f, len) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.7, t + 0.005); g.gain.setValueAtTime(0.55, t + len * 0.7); g.gain.linearRampToValueAtTime(0, t + len);
    o.connect(g); g.connect(this.bass); o.start(t); o.stop(t + len + 0.02);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }
  chord(t, f, len, a, cut) {
    const ctx = this.ctx;
    this.gtr.forEach((gt, k) => {
      gt.cab.frequency.setTargetAtTime(cut, t, 0.02);
      const tt = t + k * 0.006; // human double-tracking offset
      const g = ctx.createGain(); g.gain.setValueAtTime(0, tt); g.gain.linearRampToValueAtTime(a, tt + 0.004); g.gain.setTargetAtTime(0, tt + len * 0.6, len * 0.25 + 0.01);
      g.connect(gt.inp);
      let alive = 3;
      for (const [m, det] of [[1, 0], [1.4983, 3], [2, -4]]) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f * m; o.detune.value = det + (k ? 6 : -6);
        o.connect(g); o.start(tt); o.stop(tt + len + 0.25);
        o.onended = () => { o.disconnect(); if (--alive === 0) { try { g.disconnect(); } catch {} } };
      }
    });
  }
  leadNote(t, f, len) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.005); g.gain.setTargetAtTime(0, t + len * 0.5, 0.05);
    o.connect(g); g.connect(this.lead); o.start(t); o.stop(t + len + 0.3);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  dispose() { this.stop(); try { this.out.disconnect(); } catch {} }
}

export { Radio };
