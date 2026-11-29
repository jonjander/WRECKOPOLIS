// Dev/test scene for the AUDIO module. Run with:
//   electron . --dev=audio                      live sound check: one car on a flat road revving through the gears,
//                                               drifting, nitro, plus scripted impacts / explosions / glass / screams
//   electron . --dev=audio --audioTest          OFFLINE render test: renders every engine character at several rpm/throttle
//                                               points, a rev sweep per character, every one-shot and the fallback radio to
//                                               WAV files in scratch/audio/, logs peak/RMS/NaN/FFT peaks + f0 tracking,
//                                               writes scratch/audio/report.json, then quits.
import * as THREE from 'three';
import { createEnvironment } from '../world/environment.js';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { Car } from '../vehicle/Car.js';
import { getSpec, CAR_SPECS } from '../vehicle/specs.js';
import { bus } from '../core/events.js';
import { nodeRequire, quitApp } from '../core/env.js';
import { ENGINE_WORKLET_SOURCE, ENGINE_PROCESSOR_NAME } from './engineWorklet.js';
import { SFX } from './synth.js';
import { renderSfx } from './Audio.js';
import { CHAR_EQ } from './carsound.js';
import { Radio } from './music.js';
import { replayMain } from './probe.js';

export async function run(ctx, args) {
  if (args.audioReplay) { // offline replay benchmark of an --audioCapture file (FIX-AUDIO, see probe.js)
    setTimeout(() => replayMain(ctx.audio, args).catch((e) => { console.error('[replay] failed', e && e.stack || e); quitApp(1); }), 100);
    return { def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, fixedUpdate() {}, postPhysics() {}, update() {}, getHudState() { return { kind: 'dev' }; }, isOver() { return false; }, dispose() {} };
  }
  if (args.audioAnalyze) { // spectrogram PNGs for a recorded WAV (e.g. from --audioRecord), in segments of --seg seconds
    setTimeout(async () => {
      try {
        const fs = nodeRequire('fs');
        const file = String(args.audioAnalyze), seg = parseFloat(args.seg || 10);
        const raw = fs.readFileSync(file);
        const ac = new OfflineAudioContext(2, 48000, 48000);
        const buf = await ac.decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
        const d = buf.getChannelData(0), sr = buf.sampleRate;
        for (let i = 0; i * seg * sr < d.length; i++) {
          const part = d.subarray(Math.floor(i * seg * sr), Math.min(d.length, Math.floor((i + 1) * seg * sr)));
          spectrogramPng(file.replace(/\.wav$/i, '') + `_${i}.png`, part, sr, `${file} ${i * seg}-${(i + 1) * seg}s`);
          const st = stats(part); console.log(`[audiotest] ${file} seg ${i}: peak=${st.peak.toFixed(3)} rms=${st.rms.toFixed(4)}`);
        }
      } catch (e) { console.error('[audiotest] analyze failed', e); }
      quitApp(0);
    }, 100);
  }
  if (args.audioFuzz) { // robustness: garbage payloads + a car full of NaN/undefined must not throw or silence audio
    const fake = { id: 'fuzz', spec: { engine: { character: 'nope' } }, position: new THREE.Vector3(NaN, 0, 0), velocity: null, forward: new THREE.Vector3(0, 0, 0), wheels: [null, { contact: true, slipLat: NaN, surface: 'lava' }], controls: null, rpm: NaN, speed: undefined, health: NaN, scraping: Infinity };
    ctx.audio.attachCar(fake);
    const names = ['car:impact', 'car:land', 'car:nitro', 'car:part', 'car:wrecked', 'car:explode', 'explosion', 'driver:ejected', 'ragdoll:impact', 'prop:hit', 'prop:broken', 'score:trick', 'score:combo-end', 'car:nearmiss', 'race:lap', 'race:finish', 'mode:go', 'car:shift', 'audio:play'];
    const junk = () => [undefined, null, {}, { car: fake }, { car: fake, position: { x: NaN, y: 1, z: 2 }, impulse: NaN, relSpeed: Infinity, impactSpeed: NaN, active: true, ragdoll: {}, point: { x: 1, y: NaN, z: 0 }, material: 'unobtainium', kind: 42, name: 'nope', opts: { volume: NaN, pitch: -Infinity } }][Math.floor(Math.random() * 5)];
    let n = 0;
    const iv = setInterval(() => {
      for (let i = 0; i < 10; i++) bus.emit(names[Math.floor(Math.random() * names.length)], junk());
      ctx.audio.play('explosion', { position: { x: Infinity, y: 0, z: 0 }, volume: NaN });
      fake.position.x = Math.random() < 0.5 ? NaN : Math.random() * 10;
      if (++n > 60) { clearInterval(iv); ctx.audio.detachCar(fake); console.log('[audiotest] fuzz done', JSON.stringify(ctx.audio.stats())); }
    }, 50);
  }
  if (args.audioLeak) { // many scene load/unload cycles: one-shots + voices must all be released
    const audio = ctx.audio;
    let cycle = 0;
    const mk = (i) => ({ id: 'leak' + i, spec: getSpec(CAR_SPECS[i % CAR_SPECS.length].id), position: new THREE.Vector3(i * 4, 0, 10), velocity: new THREE.Vector3(), forward: new THREE.Vector3(0, 0, 1), wheels: [], controls: { throttle: 1 }, rpm: 4000, speed: 20, health: 1, gear: 1, maxRpm: 6000 });
    const iv = setInterval(() => {
      const cars = []; for (let i = 0; i < 20; i++) { const c = mk(i); cars.push(c); audio.attachCar(c); }
      for (let i = 0; i < 25; i++) audio.play(['crunch_heavy', 'glass', 'explosion', 'scream', 'thump'][i % 5], { position: { x: i, y: 0, z: 5 } });
      bus.emit('driver:ejected', { car: cars[0], ragdoll: { position: new THREE.Vector3() } });
      setTimeout(() => { for (const c of cars) audio.detachCar(c); audio.clearScene(); }, 150);
      if (++cycle >= 30) {
        clearInterval(iv);
        setTimeout(() => console.log('[audiotest] leak check after 30 cycles: ' + JSON.stringify({ ...audio.stats(), followers: audio.followers.length, busyVoices: audio.voices.filter((v) => v.car).length })), 6000);
      }
    }, 200);
  }
  if (args.audioTest) {
    setTimeout(() => runOfflineTest(args).then(() => { if (!args.noQuit) quitApp(0); }).catch((e) => { console.error('[audiotest] failed', e && e.stack || e); quitApp(1); }), 100);
  }
  return runLiveScene(ctx, args);
}

// =====================================================================================================
// Live scene
// =====================================================================================================
function runLiveScene(ctx, args) {
  const env = createEnvironment(ctx.scene, { timeOfDay: 'day' });
  const { physics, scene, audio } = ctx;
  // flat asphalt plain
  const groundBody = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const gcol = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(3000, 0.5, 3000).setTranslation(0, -0.5, 0).setCollisionGroups(DEFAULT_GROUPS.static).setFriction(1), groundBody);
  physics.register(gcol, { kind: 'static', material: 'concrete', surface: 'asphalt' });
  const gmat = new THREE.MeshStandardMaterial({ color: 0x55585e, roughness: 0.95 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000, 1, 1), gmat);
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xf2d21a });
  const lines = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.25, 4), lineMat, 400);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  const one = new THREE.Vector3(1, 1, 1), lp = new THREE.Vector3();
  for (let i = 0; i < 400; i++) { m4.compose(lp.set(0, 0.01, -200 + i * 10), q, one); lines.setMatrixAt(i, m4); }
  scene.add(lines);

  const carId = args.car || 'brute';
  const car = new Car({ ctx, spec: getSpec(carId), id: 'audiocar', playerId: 'audiocar', name: 'Sound Check', color: '#d42a1e', position: new THREE.Vector3(0, 1, 0), quaternion: new THREE.Quaternion(), isLocal: true });
  const cars = new Map([[car.id, car]]);
  audio.attachCar(car);
  audio.setFocusCar(car);
  try { ctx.fx.attachCar?.(car); } catch {}
  const camPos = new THREE.Vector3(0, 4, -10), tmp = new THREE.Vector3();
  let t = 0, lastLog = 0;
  const fired = new Set();
  const once = (key, at, fn) => { if ((t % LOOP) >= at && !fired.has(key)) { fired.add(key); try { fn(); } catch (e) { console.error('[audio dev]', key, e); } } };
  const ahead = (d, side = 0) => new THREE.Vector3().copy(car.position).addScaledVector(car.forward, d).add(new THREE.Vector3(side, 0.5, 0));
  const LOOP = 40;
  console.log('[audio dev] sound check running; car =', carId, '(use --car=<id>)');

  return {
    def: { kind: 'dev' }, cars, ais: new Map(), localCar: car, localFinished: false,
    fixedUpdate(dt) {
      t += dt;
      const lt = t % LOOP;
      if (lt < dt) fired.clear();
      const c = car.controls;
      // timeline
      c.throttle = 0; c.brake = 0; c.steer = 0; c.handbrake = false; c.nitro = false;
      if (lt < 2) { /* idle */ }
      else if (lt < 3) c.throttle = (Math.floor(lt * 6) % 2) ? 1 : 0;           // blips
      else if (lt < 10) c.throttle = 1;                                          // full run through the gears
      else if (lt < 11.5) c.throttle = 0;                                        // lift-off: overrun crackle
      else if (lt < 16) { c.throttle = 1; c.steer = Math.sin(lt * 0.9) > 0 ? 0.9 : -0.9; c.handbrake = lt % 2 < 0.4; } // drift
      else if (lt < 19) { c.throttle = 1; c.nitro = true; }
      else if (lt < 22) { c.brake = 1; }
      else if (lt < 30) { c.throttle = 0.6; c.steer = 0.3; }
      else { c.brake = 0.5; }
      if (Math.abs(car.position.x) > 1500 || Math.abs(car.position.z) > 1500) car.reset(new THREE.Vector3(0, 1, 0), new THREE.Quaternion(), { repair: true });
      car.fixedUpdate(dt);
      car.scraping = lt > 26 && lt < 28 ? 0.9 : car.scraping;
      once('nitro', 16.02, () => bus.emit('car:nitro', { car, active: true }));
      once('nitroOff', 19, () => bus.emit('car:nitro', { car, active: false }));
      once('imp1', 22.5, () => bus.emit('car:impact', { car, other: null, otherKind: 'static', point: ahead(2), normal: new THREE.Vector3(0, 0, -1), impulse: 4000, relSpeed: 6, material: 'concrete' }));
      once('imp2', 23.5, () => bus.emit('car:impact', { car, other: { id: 'x', position: ahead(3) }, otherKind: 'car', point: ahead(2), normal: new THREE.Vector3(0, 0, -1), impulse: 30000, relSpeed: 24, material: 'metal' }));
      once('glass', 24.5, () => bus.emit('prop:broken', { prop: null, car, position: ahead(4, 3), material: 'glass', kind: 'window', value: 300 }));
      once('wood', 25.0, () => bus.emit('prop:broken', { prop: null, car, position: ahead(4, -3), material: 'wood', kind: 'fence', value: 50 }));
      once('hydrant', 25.5, () => bus.emit('prop:broken', { prop: null, car, position: ahead(5, 3), material: 'metal', kind: 'hydrant', value: 100 }));
      once('boom', 28.5, () => bus.emit('explosion', { position: ahead(14, 6), radius: 10, force: 30, source: 'barrel' }));
      once('eject', 31, () => bus.emit('driver:ejected', { car, ragdoll: null, velocity: new THREE.Vector3() }));
      once('rag1', 32.4, () => bus.emit('ragdoll:impact', { ragdoll: null, point: ahead(8), impulse: 400 }));
      once('rag2', 32.9, () => bus.emit('ragdoll:impact', { ragdoll: null, point: ahead(9), impulse: 250 }));
      for (let k = 0; k < 5; k++) once('trick' + k, 33.5 + k * 0.35, () => bus.emit('score:trick', { car, name: 'Trick', points: 100, combo: k + 1, multiplier: k + 1 }));
      once('combo', 35.5, () => bus.emit('score:combo-end', { car, total: 3000 }));
      once('land', 37, () => bus.emit('car:land', { car, airTime: 1.2, impactSpeed: 9 }));
      once('carboom', 38, () => bus.emit('car:explode', { car: null, position: ahead(20, -8) }));
      once('slow', 38.02, () => audio.setSlowmo(0.8));
      once('slowOff', 39.6, () => audio.setSlowmo(0));
      once('ui1', 0.3, () => audio.play('ui_move'));
      once('ui2', 0.6, () => audio.play('ui_select'));
      once('ui3', 0.9, () => audio.play('ui_back'));
      once('horn', 1.3, () => audio.play('horn', { position: car.position }));
      once('pause', 20.0, () => audio.setPaused(true));
      once('unpause', 20.4, () => audio.setPaused(false));
    },
    postPhysics(dt) { car.postPhysics(dt); },
    update(dt, alpha) {
      car.update(dt, alpha);
      env.update(dt, ctx.camera);
      // chase camera
      const want = tmp.copy(car.position).addScaledVector(car.forward, -9); want.y = car.position.y + 3.5;
      camPos.lerp(want, Math.min(1, dt * 4));
      ctx.camera.position.copy(camPos);
      ctx.camera.lookAt(car.position.x, car.position.y + 1, car.position.z);
      ctx.camera.updateMatrixWorld();
      if (t - lastLog > 2) { lastLog = t; console.log(`[audio dev] t=${t.toFixed(1)} rpm=${car.rpm | 0} gear=${car.gear} kmh=${car.speedKmh.toFixed(0)} ${JSON.stringify(audio.stats())}`); }
    },
    getHudState() { return { kind: 'dev', speedKmh: car.speedKmh, rpm: car.rpm, maxRpm: car.maxRpm, gear: car.gear, nitro: car.nitro, health: car.health }; },
    isOver() { return false; },
    dispose() {
      audio.detachCar(car);
      try { ctx.fx.detachCar?.(car); } catch {}
      car.dispose();
      scene.remove(ground); ground.geometry.dispose(); gmat.dispose();
      scene.remove(lines); lines.geometry.dispose(); lineMat.dispose();
      env.dispose();
    },
  };
}

// =====================================================================================================
// Offline render test
// =====================================================================================================
function writeWav(path, channels, sr) {
  const fs = nodeRequire('fs');
  const nCh = channels.length, len = channels[0].length;
  const buf = Buffer.alloc(44 + len * nCh * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + len * nCh * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(nCh, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * nCh * 2, 28); buf.writeUInt16LE(nCh * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(len * nCh * 2, 40);
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < nCh; c++) { const v = Math.max(-1, Math.min(1, channels[c][i] || 0)); buf.writeInt16LE(Math.round(v * 32767), o); o += 2; }
  fs.writeFileSync(path, buf);
}

function stats(d, from = 0, to = d.length) {
  let peak = 0, sum = 0, nan = 0;
  for (let i = from; i < to; i++) { const v = d[i]; if (v !== v || !isFinite(v)) { nan++; continue; } const a = Math.abs(v); if (a > peak) peak = a; sum += v * v; }
  return { peak, rms: Math.sqrt(sum / Math.max(1, to - from)), nan };
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

/** Magnitude spectrum of N samples starting at `from` (Hann window). */
function spectrum(d, from, N) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = (d[from + i] || 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)));
  fft(re, im);
  const mag = new Float64Array(N / 2);
  for (let i = 0; i < N / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
  return mag;
}

function peaks(mag, sr, N, count = 6, fmin = 25, fmax = 8000) {
  const binHz = sr / N, out = [];
  for (let i = Math.max(1, Math.ceil(fmin / binHz)); i < Math.min(mag.length - 1, fmax / binHz); i++) if (mag[i] > mag[i - 1] && mag[i] >= mag[i + 1]) out.push([i * binHz, mag[i]]);
  out.sort((a, b) => b[1] - a[1]);
  const sel = [];
  for (const p of out) { if (sel.every((s) => Math.abs(s[0] - p[0]) > 12)) sel.push(p); if (sel.length >= count) break; }
  return sel.map((p) => Math.round(p[0]));
}

/** Harmonic-product-spectrum f0 estimate in [lo, hi]. */
function hpsF0(mag, sr, N, lo, hi) {
  const binHz = sr / N;
  let best = -Infinity, bestF = 0;
  for (let i = Math.max(2, Math.floor(lo / binHz)); i <= Math.ceil(hi / binHz); i++) {
    let p = 0;
    for (let h = 1; h <= 5; h++) { const j = i * h; if (j >= mag.length - 1) break; p += Math.log(1e-9 + Math.max(mag[j - 1], mag[j], mag[j + 1])); }
    if (p > best) { best = p; bestF = i * binHz; }
  }
  return bestF;
}

function centroid(mag, sr, N) {
  let a = 0, b = 0;
  for (let i = 1; i < mag.length; i++) { const f = i * sr / N; if (f > 12000) break; a += f * mag[i]; b += mag[i]; }
  return b > 0 ? a / b : 0;
}

/** Energy at the firing frequency's harmonics vs. the whole 20..10k band (how "tonal/engine-like" the render is). */
function harmonicity(mag, sr, N, f) {
  const binHz = sr / N;
  let h = 0, tot = 0;
  for (let i = Math.ceil(20 / binHz); i < Math.min(mag.length, 10000 / binHz); i++) tot += mag[i] * mag[i];
  for (let k = 1; k * f < 10000; k++) { const c = Math.round(k * f / binHz); for (let j = c - 2; j <= c + 2; j++) if (j > 0 && j < mag.length) h += mag[j] * mag[j]; }
  return tot > 0 ? h / tot : 0;
}

/** Spectrogram (log-frequency 30 Hz..12 kHz, dB colormap) + waveform strip -> PNG, so sounds can be inspected visually. */
function spectrogramPng(file, d, sr, title = '') {
  try {
    const N = 2048, hop = Math.max(256, Math.floor(d.length / 1000));
    const frames = Math.max(1, Math.floor((d.length - N) / hop));
    const W = Math.min(1200, frames), H = 260, WH = 60;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H + WH + 16;
    const g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height);
    const img = g.createImageData(W, H);
    const fmin = 30, fmax = 12000, binHz = sr / N;
    const cols = [];
    let maxDb = -200;
    for (let x = 0; x < W; x++) {
      const fr = Math.floor(x * frames / W);
      const mag = spectrum(d, fr * hop, N);
      const col = new Float32Array(H);
      for (let y = 0; y < H; y++) {
        const f = fmin * Math.pow(fmax / fmin, 1 - y / H);
        const b = Math.min(mag.length - 1, Math.round(f / binHz));
        col[y] = 20 * Math.log10(mag[b] + 1e-9); if (col[y] > maxDb) maxDb = col[y];
      }
      cols.push(col);
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) {
        const db = cols[x][y];
        const v = Math.max(0, Math.min(1, (db - maxDb + 75) / 75));
        const o = (y * W + x) * 4;
        img.data[o] = Math.min(255, v * 3 * 255); img.data[o + 1] = Math.max(0, Math.min(255, (v * 3 - 1) * 255)); img.data[o + 2] = Math.max(0, Math.min(255, (v * 3 - 2) * 255)); img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    // octave grid lines
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.font = '10px monospace';
    for (const f of [50, 100, 200, 400, 800, 1600, 3200, 6400]) { const y = H * (1 - Math.log(f / fmin) / Math.log(fmax / fmin)); g.fillRect(0, y, W, 1); g.fillText(String(f), 2, y - 2); }
    // waveform (peak per column)
    const spp = d.length / W;
    for (let x = 0; x < W; x++) {
      let mx = 0; const a = Math.floor(x * spp), b = Math.floor((x + 1) * spp);
      for (let i = a; i < b; i++) { const v = Math.abs(d[i]); if (v > mx) mx = v; }
      g.fillStyle = mx > 0.99 ? '#f33' : '#3c6';
      const h = Math.min(1, mx) * WH / 2; g.fillRect(x, H + WH / 2 - h, 1, Math.max(1, h * 2));
    }
    g.fillStyle = '#fff'; g.fillText(title + `  (${(d.length / sr).toFixed(1)} s)`, 4, H + WH + 12);
    const data = cv.toDataURL('image/png').split(',')[1];
    nodeRequire('fs').writeFileSync(file, Buffer.from(data, 'base64'));
  } catch (e) { console.warn('[audiotest] spectrogram failed', e); }
}

async function engineContext(sr, seconds, character, cyl, redline, idle) {
  const oc = new OfflineAudioContext(1, Math.ceil(sr * seconds), sr);
  const url = URL.createObjectURL(new Blob([ENGINE_WORKLET_SOURCE], { type: 'application/javascript' }));
  await oc.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const node = new AudioWorkletNode(oc, ENGINE_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { character, cylinders: cyl, redline, idle, seed: 4321 } });
  const q = CHAR_EQ[character] || CHAR_EQ.v8;
  const ls = oc.createBiquadFilter(); ls.type = 'lowshelf'; ls.frequency.value = q.ls[0]; ls.gain.value = q.ls[1];
  const p1 = oc.createBiquadFilter(); p1.type = 'peaking'; p1.frequency.value = q.p1[0]; p1.gain.value = q.p1[1]; p1.Q.value = q.p1[2];
  const p2 = oc.createBiquadFilter(); p2.type = 'peaking'; p2.frequency.value = q.p2[0]; p2.gain.value = q.p2[1]; p2.Q.value = q.p2[2];
  node.connect(ls); ls.connect(p1); p1.connect(p2); p2.connect(oc.destination);
  const P = (k) => node.parameters.get(k);
  P('gain').setValueAtTime(q.level, 0);
  return { oc, node, P };
}

async function runOfflineTest(args) {
  const path = nodeRequire('path'), fs = nodeRequire('fs');
  const dir = path.resolve(args.audioOut || 'scratch/audio');
  fs.mkdirSync(dir, { recursive: true });
  const sr = 48000;
  const report = { engines: [], sweeps: [], sfx: [], radio: null, problems: [] };
  const problem = (s) => { report.problems.push(s); console.warn('[audiotest] PROBLEM ' + s); };
  const t0 = performance.now();
  const only = args.audioOnly ? String(args.audioOnly).split(',') : null; // engines,sweeps,sfx,radio

  // ---- engine characters: static points
  const chars = [];
  for (const s of CAR_SPECS) if (!chars.find((c) => c.character === s.engine.character)) chars.push({ id: s.id, ...s.engine });
  if (!chars.find((c) => c.character === 'boxer')) chars.push({ id: 'boxer', cylinders: 4, idleRpm: 850, redline: 7000, character: 'boxer' });
  const N = 16384;
  if (!only || only.includes('engines')) {
    for (const e of chars) {
      const rpms = [e.idleRpm, 2500, 4000, Math.round(e.redline * 0.9)];
      const row = { character: e.character, car: e.id, cyl: e.cylinders, points: [] };
      for (const rpm of rpms) for (const thr of [0, 1]) {
        const NN = rpm < 1500 ? 65536 : N;
        const { oc, P } = await engineContext(sr, rpm < 1500 ? 1.7 : 0.9, e.character, e.cylinders, e.redline, e.idleRpm);
        P('rpm').setValueAtTime(rpm, 0); P('throttle').setValueAtTime(thr, 0);
        const buf = await oc.startRendering();
        const d = buf.getChannelData(0);
        const st = stats(d, Math.floor(sr * 0.15));
        const mag = spectrum(d, Math.floor(sr * 0.2), NN);
        const fire = rpm / 60 * e.cylinders / 2, cycle = rpm / 120;
        const f0 = hpsF0(mag, sr, NN, Math.max(20, cycle * 0.9), fire * 1.1);
        const ratio = f0 / cycle; // engine-cycle orders (fire = cyl/2)
        const harm = harmonicity(mag, sr, NN, cycle);
        const pt = { rpm, thr, peak: +st.peak.toFixed(3), rms: +st.rms.toFixed(4), nan: st.nan, fire: +fire.toFixed(1), f0: +f0.toFixed(1), order: +ratio.toFixed(2), harm: +harm.toFixed(2), centroid: Math.round(centroid(mag, sr, NN)), peaks: peaks(mag, sr, NN) };
        row.points.push(pt);
        if (st.nan) problem(`${e.character} rpm=${rpm} thr=${thr}: ${st.nan} NaN samples`);
        if (st.peak > 0.999) problem(`${e.character} rpm=${rpm} thr=${thr}: clipping peak ${st.peak.toFixed(3)}`);
        if (st.rms < 0.005) problem(`${e.character} rpm=${rpm} thr=${thr}: near silent rms ${st.rms.toFixed(4)}`);
        // the detected periodicity must be a whole engine order (multiple of rpm/120) -> pitch tracks rpm
        if (Math.abs(ratio - Math.round(ratio)) > 0.12) problem(`${e.character} rpm=${rpm} thr=${thr}: f0 ${f0.toFixed(1)} Hz is not an engine order (cycle ${cycle.toFixed(1)} Hz)`);
        writeWav(path.join(dir, `engine_${e.character}_${rpm}_${thr ? 'on' : 'off'}.wav`), [d], sr);
      }
      report.engines.push(row);
      console.log(`[audiotest] engine ${e.character.padEnd(6)} ` + row.points.map((p) => `${p.rpm}/${p.thr}: pk=${p.peak} rms=${p.rms} f0=${p.f0}(x${p.order}) h=${p.harm} cen=${p.centroid}`).join(' | '));
    }
    const cents = report.engines.map((r) => [r.character, r.points.find((p) => p.rpm === 4000 && p.thr === 1)?.centroid || 0]);
    console.log('[audiotest] centroid@4000rpm/on: ' + cents.map(([c, v]) => `${c}=${v}`).join(' '));
  }

  // ---- rev sweeps per character (gears + limiter + lift-off crackle), written to WAV
  if (!only || only.includes('sweeps')) {
    for (const e of chars) {
      const secs = 9;
      const { oc, P } = await engineContext(sr, secs, e.character, e.cylinders, e.redline, e.idleRpm);
      const rpm = P('rpm'), thr = P('throttle'), cut = P('cut');
      const idle = e.idleRpm, red = e.redline;
      rpm.setValueAtTime(idle, 0); thr.setValueAtTime(0, 0);
      thr.setValueAtTime(1, 0.6); rpm.setValueAtTime(idle, 0.6); rpm.linearRampToValueAtTime(idle + (red - idle) * 0.5, 0.9); thr.setValueAtTime(0, 0.9); rpm.linearRampToValueAtTime(idle, 1.5);
      let t = 1.6;
      rpm.setValueAtTime(idle * 1.4, t); thr.setValueAtTime(1, t);
      for (let g = 0; g < 3; g++) {
        const dur = 1.0 + g * 0.45;
        rpm.linearRampToValueAtTime(red * 0.97, t + dur);
        cut.setValueAtTime(1, t + dur); cut.setValueAtTime(0, t + dur + 0.11);
        rpm.linearRampToValueAtTime(red * (0.62 + g * 0.04), t + dur + 0.14);
        t += dur + 0.14;
      }
      rpm.linearRampToValueAtTime(red * 1.0, t + 0.5); rpm.setValueAtTime(red * 1.0, t + 1.2);
      thr.setValueAtTime(0, t + 1.2); rpm.linearRampToValueAtTime(idle * 1.1, t + 3.2);
      const buf = await oc.startRendering();
      const d = buf.getChannelData(0);
      const st = stats(d);
      report.sweeps.push({ character: e.character, peak: +st.peak.toFixed(3), rms: +st.rms.toFixed(4), nan: st.nan });
      if (st.nan) problem(`sweep ${e.character}: NaN`);
      if (st.peak > 0.999) problem(`sweep ${e.character}: clipping ${st.peak.toFixed(3)}`);
      writeWav(path.join(dir, `sweep_${e.character}.wav`), [d], sr);
      spectrogramPng(path.join(dir, `sweep_${e.character}.png`), d, sr, `sweep ${e.character}`);
    }
    console.log('[audiotest] sweeps: ' + report.sweeps.map((s) => `${s.character} pk=${s.peak} rms=${s.rms}`).join(' | '));
  }

  // ---- one-shots (raw render, before normalization)
  if (!only || only.includes('sfx')) {
    const seen = new Set();
    for (const name of Object.keys(SFX)) {
      const def = SFX[name];
      if (seen.has(def)) continue; seen.add(def);
      for (let v = 0; v < Math.min(name === 'scream' ? 5 : 2, def.variants || 1); v++) {
        const buf = await renderSfx(name, v, sr, false);
        if (!buf) { problem(`sfx ${name}#${v}: silent`); continue; }
        const d = buf.getChannelData(0);
        const st = stats(d);
        const tail = stats(d, Math.floor(d.length * 0.97));
        const Nn = Math.min(8192, 1 << Math.floor(Math.log2(d.length)));
        const mag = spectrum(d, 0, Nn);
        const row = { name, v, dur: def.dur, rawPeak: +st.peak.toFixed(3), rms: +st.rms.toFixed(4), nan: st.nan, tailRms: +tail.rms.toFixed(5), peaks: peaks(mag, sr, Nn, 4, 20, 12000) };
        report.sfx.push(row);
        if (st.nan) problem(`sfx ${name}: NaN`);
        if (st.rms < 0.002) problem(`sfx ${name}: very quiet raw rms ${st.rms}`);
        if (tail.rms > st.rms * 0.5) problem(`sfx ${name}#${v}: tail not decayed (cut off?) tail=${tail.rms.toFixed(4)} rms=${st.rms.toFixed(4)}`);
        const k = st.peak > 0 ? 0.9 / st.peak : 1;
        const out = new Float32Array(d.length); for (let i = 0; i < d.length; i++) out[i] = d[i] * k;
        writeWav(path.join(dir, `sfx_${name}_${v}.wav`), [out], sr);
        if (v === 0 || name === 'scream') spectrogramPng(path.join(dir, `sfx_${name}_${v}.png`), out, sr, `${name} #${v}`);
      }
    }
    console.log('[audiotest] sfx: ' + report.sfx.map((s) => `${s.name}#${s.v} pk=${s.rawPeak} rms=${s.rms}`).join(' | '));
  }

  // ---- CPU cost: 6 full engine voices for 10 s (offline render speed ~ realtime audio-thread load)
  if (!only || only.includes('perf')) {
    const secs = 10, oc = new OfflineAudioContext(1, sr * secs, sr);
    const url = URL.createObjectURL(new Blob([ENGINE_WORKLET_SOURCE], { type: 'application/javascript' }));
    await oc.audioWorklet.addModule(url); URL.revokeObjectURL(url);
    for (let v = 0; v < 6; v++) {
      const e = chars[v % chars.length];
      const node = new AudioWorkletNode(oc, ENGINE_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { character: e.character, cylinders: e.cylinders, redline: e.redline, idle: e.idleRpm, seed: v + 1 } });
      node.parameters.get('gain').value = 0.15; node.parameters.get('rpm').setValueAtTime(e.idleRpm, 0); node.parameters.get('rpm').linearRampToValueAtTime(e.redline, secs);
      node.parameters.get('throttle').value = 1;
      node.connect(oc.destination);
    }
    const t1 = performance.now();
    await oc.startRendering();
    const ms = performance.now() - t1;
    report.perf = { voices: 6, seconds: secs, renderMs: Math.round(ms), loadPct: +(ms / (secs * 1000) * 100).toFixed(1) };
    console.log(`[audiotest] perf: 6 engine voices x ${secs}s rendered in ${ms.toFixed(0)} ms (~${report.perf.loadPct}% of one core in real time)`);
  }

  // ---- loop buffers (tyres, gravel, scrape, fire...) for inspection
  if (!only || only.includes('loops')) {
    const { makeLoopBuffers } = await import('./synth.js');
    const oc = new OfflineAudioContext(1, sr, sr);
    const loops = makeLoopBuffers(oc);
    for (const [k, b] of Object.entries(loops)) {
      const d = b.getChannelData(0), st = stats(d);
      if (st.nan) problem(`loop ${k}: NaN`);
      writeWav(path.join(dir, `loop_${k}.wav`), [d], sr);
      spectrogramPng(path.join(dir, `loop_${k}.png`), d, sr, `loop ${k}`);
    }
  }

  // ---- fallback radio (13 s from the first verse)
  if (!only || only.includes('radio')) {
    const oc = new OfflineAudioContext(2, sr * 14, sr);
    const radio = new Radio(oc, oc.destination, () => {});
    radio.out.gain.value = 1;
    const song = radio.makeSong();
    song.whoa = true;
    const startBar = Math.max(0, song.bars.findIndex((b) => b.sec === 'verse') + 6);
    const sub = { ...song, bars: song.bars.slice(startBar) };
    const jl = radio.jingle(0.05);
    radio.scheduleAll(sub, 0.05 + jl, Math.floor((13 - jl) / song.stepDur));
    const buf = await oc.startRendering();
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const sl = stats(L), srr = stats(R);
    report.radio = { title: song.title, bpm: song.bpm, peak: +Math.max(sl.peak, srr.peak).toFixed(3), rms: +((sl.rms + srr.rms) / 2).toFixed(4), nan: sl.nan + srr.nan };
    if (report.radio.nan) problem('radio NaN');
    if (report.radio.peak > 0.999) problem('radio clipping ' + report.radio.peak);
    if (report.radio.rms < 0.02) problem('radio too quiet ' + report.radio.rms);
    writeWav(path.join(dir, 'radio.wav'), [L, R], sr);
    spectrogramPng(path.join(dir, 'radio.png'), L, sr, 'radio ' + song.title);
    console.log(`[audiotest] radio "${song.title}" bpm=${song.bpm} peak=${report.radio.peak} rms=${report.radio.rms}`);
  }

  report.ms = Math.round(performance.now() - t0);
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 1));
  console.log(`[audiotest] done in ${report.ms} ms, ${report.problems.length} problems -> ${dir}`);
}
