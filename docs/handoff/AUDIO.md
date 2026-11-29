# AUDIO handoff (src/audio/*)

Everything is synthesized in real time with the Web Audio API — no sample files — except the user's own music.

## Files
| File | What |
|---|---|
| `Audio.js` | `AudioSystem` (contract in header): context, bus graph/mix, listener, voice pool assignment, one-shot playback (`play`), bus-event handlers, `SfxBank` (offline pre-render of all one-shots), `renderSfx()` |
| `engineWorklet.js` | `AudioWorkletProcessor` source (inline string → Blob URL → `audioWorklet.addModule`). Per-sample engine model, see below |
| `carsound.js` | `CarVoice` (pooled audio graph: engine worklet + character EQ + air-absorption LP + panner with exhaust cone; tire squeal / gravel crunch / road rumble / wind / scrape / nitro roar / fire loops + panner) and `CarSound` (per attached car state: shift detection, doppler, drives its voice) |
| `synth.js` | All one-shot synthesis recipes (`SFX` table) + loop buffer generators. Context-agnostic: same code runs live or offline |
| `music.js` | `MusicPlayer` (folder scan, shuffle bag, 2 s crossfade on two `HTMLAudioElement` decks via `MediaElementSource`) + `Radio` (procedural skate-punk fallback "Wreckopolis Radio") |
| `devscene.js` | `--dev=audio` live sound check + `--audioTest` offline render/analysis test |

## Engine synthesis (the important bit)
`wreck-engine` worklet, one node per voice (pool of 6), mono out:
- Cylinder firing events at `rpm/60 · cyl/2`, with fixed per-cylinder timing/amplitude offsets built from engine-cycle harmonics (V8 lumpy cross-plane burble, I6/V12 smooth, boxer/V6 uneven) plus per-firing random jitter. Lumpiness fades with rpm (lumpy idle, smooth top end).
- Each firing → impulse into two cascaded one-pole "alpha" shapers: fast blowdown pulse minus slower scavenging lobe (zero DC). Pulse width ∝ firing period and throttle (sharper on throttle = growl, duller off-throttle = burble). Sub-sample impulse placement.
- Combustion-noise burst per firing (rasp), two fractional-delay waveguides (header + tailpipe, inverted open-end reflection, damped, length drifts with gas temperature/load), intake roar (SVF band-pass noise gated by firing envelope, throttle²), valvetrain ticks, diesel combustion clatter (resonant knock), damaged-engine rattle + misfires (`damage`), turbo whine + blow-off (diesel/boxer).
- Backfire pops/crackles on lift-off from high rpm (budget decays ~1 s), rev limiter ignition cut (~13 Hz bounce), shift cut (`cut` param, driven by `car:shift` or detected gear change; upshifts at high rpm sometimes "brap" pop), nitro (`nitro`: more drive/intake/brightness) + separate nitro roar loop.
- Soft saturation with load-dependent drive → brightness LP (throttle/rpm) → DC blocker. Off-throttle ≈ -8 dB.
- Characters: `v8 i4 v6 i6 v12 boxer diesel` (spec.engine.character; cylinders from spec). Each car id gets a deterministic
  "fingerprint" (cylinder variation pattern) so a car always sounds the same, even after voice re-assignment.
- Idle hunting (slow ±1.8 % rpm wander near idle, more when damaged), a touch of even-harmonic grit under load.
- Cost: 6 voices ≈ 3 % of one core (measured by the offline test).
- Per-cylinder exhaust-runner timbre (each cylinder's pulse is split between a sharp and a soft shaper) → cycle-rate grumble.
- Pulse width is capped (≤ 0.6–1.4 ms) so idle keeps crisp individual "putts".
- Main thread adds per-character body EQ (low shelf + 2 peaks), a straight-cut gearbox whine that follows road speed, and an
  air-absorption low-pass by distance.
- Uses the vehicle's own `car.shifting` / `car.revLimiter` flags when present (internal limiter is then disabled).

## Spatial / voices
- Listener = camera (`setListener`), position/orientation each frame from `matrixWorld`, smoothed velocity for doppler.
- Focus car = `setFocusCar(car)` → else `window.__game.cameraRig.target` → else nearest car. Focus car always gets a voice, full detail, larger ref distance, wind layer.
- Voice pool of 6 full voices, re-assigned every 0.2 s by distance (hysteresis 20 %); other cars are silent except their one-shots. Cars > 200 m (240 m for a car that already has a voice) never get a voice (FIX-AUDIO).
- FIX-AUDIO render-cost rules (see FIX-AUDIO.md): every panner / filter / listener param is **k-rate** (src/audio/nodes.js; a-rate + per-frame automation made every panner run per sample); a voice without a car is unplugged from the buses; each loop layer is only wired in while audible; params are only re-automated when the value changes (far voices every 2nd/3rd frame); other cars' road/whine (> 45 m) and gravel (> 70 m) layers are dropped.
- Doppler: engine rpm param and squeal playback rate × `343/(343+v_radial)` (clamped 0.7–1.4). Panner cone: exhaust louder from behind.

## Mix
`engine → engineDuck ┐`, `sfx → sfxDuck ┐`, `big (explosions) ┘` → worldMix (+ convolution city reverb, generated 1.2 s impulse w/ slap-back) → slow-mo low-pass → pause gate → master → compressor → brick-wall limiter → out. `ui` and `music → musicDuck` go to master directly (unaffected by pause/slow-mo).
- `setVolumes({master,sfx,music,engine})`, `setPaused(bool)` (world muted, music ducked to 60 %), `setSlowmo(0..1)` (= amount; 1 → pitch ×0.55 + LP 900 Hz), `duck(strength, recover)` used by explosions (distance-scaled) and very hard focus-car impacts.
- Far one-shots get a distance low-pass; explosions > 50 m arrive with speed-of-sound delay (≤ 0.45 s).
- Context resumes on first pointer/key gesture as a fallback.

## One-shots (`audio.play(name, {position, volume, pitch, variant?, refDistance?, bus?})`)
All pre-rendered at boot into an `SfxBank` (≈3 s in the background, 3–6 renders in flight, 1–5 variants each, loudness-normalized). World sounds are never synthesized live: until a sound is rendered its plays are skipped and it jumps the render queue (UI stingers may run live).
Voice manager (FIX-AUDIO): ≤ 30 world one-shots, per-category caps (boom 5, impact 9, debris 8, body 6, voice 4, crowd 2, amb 3, misc 6) + per-name caps; priority = level at the listener × category weight (fading over the sound); a new sound steals the least important voice of its group or is dropped; the same sound within 50 ms / 8 m merges into one louder voice; < −50 dB at the listener is skipped. Counters: `audio.stats().v`.
Names: `thump crunch_light crunch_heavy (impact_light impact_heavy) tinkle (debris) glass wood plastic clang (metal) concrete water explosion scream oof ragdoll_thud crowd_cheer crowd_groan crowd_ooh land part nitro_burst whoosh horn ui_move ui_select ui_back countdown go checkpoint lap finish wrecked (sad trombone) nitro_pickup score combo`.

Bus events handled automatically:
| Event | Sound |
|---|---|
| `car:impact` | thump + metal crunch (light/heavy by relSpeed/impulse) + material layer (wood/glass/plastic/concrete) + debris tinkle; per-car rate limit, car-car pair dedupe |
| `car:shift` | ignition cut dip (+ occasional upshift pop) |
| `car:land` | suspension thud + spring + clunk (scaled by impactSpeed) |
| `car:nitro` (active) | "pssh-WHOOMP" burst + exhaust pop; roar loop follows `car.nitroActive` |
| `car:part` | metal clatter bounce |
| `car:wrecked` | heavy crunch; local car: sad trombone + crowd groan; engine sputters out (rpm sag + fade) |
| `car:explode` / `explosion` | huge boom (sub sweep, distorted body, crack, crackle, debris rain, echo) + ducking; deduped when both fire for one blast |
| `driver:ejected` | windshield glass + formant-synth comedic scream (5 variants: AAAH, yodel, NOOO, YAAA-HOOO, AIEEE) that follows the ragdoll for 2.5 s + crowd "ooh" if local/focus |
| `ragdoll:impact` | thud (+ "oof"/"ugh" grunt, rate-limited) |
| `prop:hit` / `prop:broken` | material/kind: wood crack, glass shatter, plastic clatter, metal clang, concrete crumble, hydrant water gush |
| `score:trick` | punchy blip, pitch rises with multiplier (local/focus car only) |
| `score:combo-end` | ka-ching (+ crowd cheer for ≥2500) |
| `car:nearmiss` | whoosh (local car) |
| `race:lap` / `race:checkpoint` / `race:finish` | stingers for the local car (finish + crowd cheer) |
| `mode:go` | GO! stinger (not in attract/dev) |
| `game:event-loaded` | stores the mode → automatic 3-2-1 countdown beeps from `mode.countdown()`; auto-starts music if nobody did (e.g. `--quick` runs; disable with `--noMusic`) |
| `audio:play` `{name, opts}` | generic decoupled play request |
Explicit `play('countdown'|'go'|...)` calls from UI/modes are deduped (0.35 s) against the automatic ones, so double triggering is harmless.

## Slow-mo, pause
- `setSlowmo(v)` (amount 0..1) overrides; otherwise the audio follows `window.__game.loop.timeScale` automatically
  (timeScale 0.2 → full effect: pitch ×0.55 + low-pass 900 Hz on the world mix). Reset on `clearScene()`.

## Ambience
During events (not in the menu attract race) a quiet city bed plays: distant traffic hum plus the occasional bird, dog bark or far-away
car horn, positioned around the listener. Derby and stunt events add a looping stadium crowd murmur (rendered babble of 26 formant
voices) and the crowd cheers when other cars get wrecked. In the menu attract race the whole world mix sits at 35 % so the music leads.

## Car state read
`position, velocity, forward, speed, rpm, maxRpm, gear, controls.throttle, nitroActive, health, engineHealth, wrecked, airborne, scraping, wheels[i].{contact, slipLat, slipLong, spinSpeed, surface}, spec.{engine, dims.wheelRadius, mass}`, optional `onFire`/`burning`.
- **slipLat / slipLong are interpreted as slip velocities in m/s** (stub semantics). Squeal starts ≈ 2.2 m/s lateral, wheelspin also derived from `|spinSpeed·r| - |speed|`.
- Loose surfaces (`dirt gravel sand grass`) → gravel crunch instead of squeal.
- Fire loop: `car.onFire ?? car.burning ?? (wrecked || health < 0.12)`.

## Music
- Scans `getEnv().musicDir` for `.mp3 .ogg .wav .m4a .flac .aac .opus .webm` on every track change (new files show up automatically), shuffle bag without immediate repeats, 2 s crossfade, `pathToFileURL` for correct encoding (tested with spaces, å/ä/ö, `#`, `&`).
- Title "Artist - Title" from the filename (leading track numbers stripped). Emits `audio:track {title}`, `music.nowPlaying`, `music.onTrackChange(fn)`.
- Broken files are skipped; if everything fails or the folder is empty → **Wreckopolis Radio**: generated songs (168–204 bpm skate-punk or 138–158 rock), random key/progressions/form (intro, verses with palm-muted chugs, polka-beat choruses with open chords + square-lead hook, bridge, outro), double-tracked distorted power-chord guitars, bass, synthesized drums, joke band/song names ("Airbag Assassins - Crash Test Dummy Love"), and "whoa-oh!" gang vocals in most choruses. Between songs a cheesy sung station ID ("Wreck-o-po-lis Ra-di-o!" choir + brass stab)
  plays. `--radioShort` makes songs ~10 s long to test transitions.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=audio --exitAfter=42              # live sound check (40 s scripted loop)
node_modules\electron\dist\electron.exe . --dev=audio --car=wedge                  # other engine character
node_modules\electron\dist\electron.exe . --dev=audio --audioDebug                 # logs per-bus RMS/peak meters every 2 s
node_modules\electron\dist\electron.exe . --dev=audio --audioTest --timeout=160    # offline render test -> scratch/audio/*.wav, *.png, report.json
   (optional --audioOnly=engines,sweeps,sfx,radio)
node_modules\electron\dist\electron.exe . --quick=race --autodrive --noMusic --audioRecord=scratch/rec.wav --audioRecordSecs=30 --exitAfter=32
                                                                                   # capture the final in-game mix to WAV
node_modules\electron\dist\electron.exe . --dev=audio --audioAnalyze=scratch/rec.wav --seg=10   # spectrogram PNGs + peak/RMS per segment
node_modules\electron\dist\electron.exe . --dev=audio --musicDir=some/folder       # music folder playback
node_modules\electron\dist\electron.exe . --quick=race --autodrive --exitAfter=20
```
Audio-thread load / dropout / voice metrics, capture + offline replay benchmark, bus recorder: see FIX-AUDIO.md (`--audioProbe`, `--audioBurn`, `--audioCapture`, `--audioReplay`, `--audioRec`). Context latency hint: 20 ms (`--audioLatency=` overrides).
Robustness modes: `--dev=audio --audioFuzz` (garbage event payloads + a car full of NaN/undefined → no exceptions, voice limits hold),
`--dev=audio --audioLeak` (30 scene load/unload cycles with 20 cars + 25 one-shots each → 0 active one-shots, 0 busy voices after).

The offline test checks every engine character at 4 rpm × 2 throttle points (peak/RMS/NaN, HPS f0 must be an exact engine order → pitch tracks rpm, spectral centroid per character), renders a gear-run sweep per character (with limiter + lift-off crackle) to WAV + spectrogram PNG, every one-shot (tail decay check) and 13 s of radio. Current result: 0 problems.

## Known issues / notes
- Cars beyond the 6 nearest (or > 200 m) are silent (no cheap distant drone).
- The stub `Car` has no gearbox (gear always 1), so shift dips are only audible with the real vehicle (or via `car:shift`).
  Integration with the VEHICLE branch (`mod/vehicle`) was tested in a scratch merge: gears/shift cuts/limiter/slip units all line up,
  20-car race at 60 FPS, no console errors. `car:impact` events flagged `scrape:true` are ignored (the grind loop covers scrapes);
  impacts with `otherKind:'ragdoll'` play a thud + grunt instead of metal.
- `setSlowmo(v)` takes the *amount* (0..1), not a time scale.
- Spatialization uses `equalpower` panning (cheap, speaker friendly), not HRTF.

## Requests to other modules
- **VEHICLE**: emit `car:shift {car, gear, up}` (fallback: gear-change detection works too). Keep `slipLat/slipLong` as slip *velocities* (m/s), or tell AUDIO the units. Optional `car.onFire` boolean for the fire loop. `car:land` with `impactSpeed` (m/s vertical).
- **LEAD/Game**: call `audio.setFocusCar(cameraRig.target)` when the camera target changes (fallback already reads `window.__game.cameraRig.target`). Call `audio.setSlowmo(amount)` for slow-mo crash cams. Music auto-starts on the first event if `music.start()` was not called (pass `--noMusic` to disable in automated runs if desired).
- **UI**: show `audio:track` titles ("Now playing"); use `audio.play('ui_move'|'ui_select'|'ui_back')`. Countdown beeps are automatic (calling `play('countdown')` yourself is fine, deduped).
- **CARS**: `ragdoll:impact` with `impulse` in N·s (sounds start at 40, grunts at 120). Ragdoll position is read from `ragdoll.position` (or `pelvis.translation()`).
- **WORLD**: `prop:broken`/`prop:hit` with `material` and `kind` (kind containing `hydrant`, `glass`, `window`, `bottle`, `booth`, `neon` gets special sounds).
