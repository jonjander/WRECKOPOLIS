# FIX-AUDIO: sound stutters in big crashes / explosions

Player report: "ljudet laggar när man krockar med mycket och det blir en explosion" (the sound stutters when lots of
crashes happen and something explodes). Branch `fix/audio`. Scope: `src/audio/*` only. No other files were changed.

## TL;DR
The audio render thread ran out of time. When a render quantum is late, the output device plays silence, and every
sound stutters together, music included. Two things caused it:

1. The audio graph did far too much work per sample. The biggest cost was a Web Audio detail (see cause 1).
2. The device buffer was only 10 ms, so any late quantum was audible.

After the fix:
- Render cost in a crash/explosion replay is about 1/3 of before.
- Lost audio is 0 ms instead of 0.9 to 2.5 s per 35 s on a busy PC.
- In a "slow PC" emulation, lost audio is 1 to 2 ms instead of 12 to 13 s per 35 s.
- Explosions still boom (low-frequency energy after each blast +0.4 dB) and nothing clips.

## How it was measured (new test tooling, `src/audio/probe.js`)
Test runs are muted. Chromium's `--mute-audio` still renders the graph into a fake output stream driven by a timer,
so underruns still happen and can be measured.

| Flag | What |
|---|---|
| `--audioProbe` | Logs every 2 s, plus a SUMMARY just before `--exitAfter`. Fields: active one-shots (peak), live source nodes (peak), nodes created, main-thread ms in `audio.update`/`play()`, audio-thread load and lost audio (details below). |
| `--audioBurn=<ms>` | Burns a fixed CPU workload on the audio render thread every quantum. Emulates a slower PC (1.0 = +37 % load). |
| `--audioCapture=f.json` | Records what the audio system is asked to do during an event: listener pose and car states every frame, every `play()` request, every `duck()`. |
| `--dev=audio --audioReplay=f.json` | Re-runs a capture through a fresh `AudioSystem` on an `OfflineAudioContext`, as fast as possible. Prints render CPU per audio second (deterministic audio-thread cost, measured with `process.cpuUsage`), the worst 1-s window, peak voices, nodes created, and peak/overs/RMS/dropouts of the rendered mix. Options: `--replayRuns=N`, `--replaySecs=N`, `--replayWav=out.wav`, and `"--abls=-;krate;nocarfx;noreverb;nocomp;nooneshot;noengine;novoices"` for interleaved ablations. |
| `--audioRec=f.wav --audioRecTap=out\|music\|sfx\|engine\|big\|world --audioRecAt=<s after load> --audioRecSecs=N` | Records any bus from inside the graph to a WAV file. |

Probe details:
- **Audio-thread load** comes from an AudioWorklet timing probe on the master output. It uses `Date.now()`, which
  has 1 ms resolution in the worklet scope, so it is only reliable as an average.
- **Lost audio** is the wall clock minus the rendered audio clock: audio the device played that the graph never
  rendered. It is measured both inside the worklet and through `getOutputTimestamp`.
- `renderCapacity` and `playoutStats` do not exist in Electron 45, so the probe has to measure these itself.

Scratch scripts (git-ignored):
- `scratch/run.sh`, `scratch/ab_live.sh`, `scratch/ab_live3.sh`, `scratch/ab_replay.sh`: interleaved base/new runs.
  The base bundle is `scratch/base/game.js`, built from `main` plus the probe hooks with `scratch/patchbase.cjs` and
  `scratch/buildbase.mjs`.
- `scratch/wavscan.cjs`: digital-silence gaps, 5 ms dropouts and clipping in a WAV.
- `scratch/boomcheck.cjs`: energy below 120 Hz after each explosion, compared between two renders.

The test PC was heavily shared with 8 other agents, so wall-clock numbers vary 2x from run to run. Every comparison
below is interleaved base/new runs, and the tables give medians (and the minimum where useful).

## Causes, with evidence

### 1. a-rate AudioParams made every panner and many filters run per sample (biggest cost)
Chromium handles an a-rate AudioParam (the default) per sample while it has running automation:
- A PannerNode recomputes azimuth, elevation and distance gain for all 128 frames of every quantum.
- A BiquadFilterNode recomputes its coefficients (sin/cos/pow) for every sample.

The listener was moved with `setTargetAtTime` every frame, and the panner checks
`panner.hasSampleAccurateValues || listener.hasSampleAccurateValues`. So *every* PannerNode in the graph took the
per-sample path:
- the 12 car-voice panners;
- all 30 to 50 one-shot panners in a pile-up.

The car voices' distance and loop filters were also re-automated every frame, so they recomputed coefficients per
sample too.

Evidence (offline replay of a downtown crash run, base code, interleaved ablations, render CPU per audio second, min
of 4): **0.332 with all params k-rate becomes 0.147 (−56 %).**

### 2. Car voices did a lot of work while silent
Each of the 6 car voices runs:
- an engine worklet;
- 3 EQ filters and a distance filter;
- a gearbox-whine oscillator;
- 8 looping noise layers (skid, gravel, road, wind, scrape, 2x nitro, fire), each with its own filter and panner.

All 8 layers ran all the time, even at gain 0: skid loops for cars that were not skidding, fire loops for cars that
were not burning. Voices with no car assigned (stunts, menus, races with fewer than 6 cars nearby) also ran their
full graph.

Evidence: replay ablation `nocarfx` (car loop layers removed) went from 0.332 to 0.208 (−37 %). After the fix,
`novoices` shows car voices are still about 60 % of the remaining cost (0.204 to 0.077).

### 3. One-shot pile-ups
In the crash test, up to 52–64 one-shots played at once (cap was 56). Each one is a buffer source, a gain and a
panner, plus a low-pass when far away. Chain reactions stacked identical sounds:
- 10 explosions within 0.2 s;
- dozens of thumps, crunches and splats from the blood-mode crowd.

Evidence: replay `nooneshot` −14 %. Live: one-shot peak 60/64/41 and 25 nodes/s created.

### 4. A 10 ms device buffer (`latencyHint: 'interactive'`)
With a 10 ms buffer, any quantum that ran late became an audible dropout. On Windows, `'balanced'` maps to the same
10 ms, so it would not have helped. The fix uses a 20 ms buffer:
- baseLatency 10 ms becomes 20 ms;
- outputLatency 42 ms becomes 52 ms.

Evidence (`--audioBurn=1.0`): lost audio over 35 s was:

| Build | Lost audio, run 1 / run 2 |
|---|---|
| base | 13.1 s / 12.4 s |
| new with 20 ms buffer | 1 ms / 2 ms |
| new code with `--audioLatency=interactive` | 528 ms / 20 ms |

The lower render cost removes most of the dropouts and the bigger buffer removes the rest.

### 5. Minor causes, all fixed
- **Live synthesis before the SFX bank was ready.** `play()` built the whole recipe on the live context: an explosion
  is about 400 nodes, built on the main thread and run on the audio thread. On a slow PC the bank can take 10 s or
  more, so early crashes used this path. Base U.audio spikes of 12–16 ms are visible in the logs.
- **The reverb ConvolverNode** used a 1.6 s IR. It is a fixed cost (−8 % in the ablation).
- **Explosions re-triggered the duck** (music/SFX dip) for every boom in a chain, which made the mix pump.

Checked and **not** a cause:
- **The music file player.** The music bus, recorded inside the graph during a stressed crash run, has no gaps in
  either build (`wavscan`: 0 inner gaps, 0 dropouts). Music stutter was the same output underrun as everything else.
  Under stress, base lost 11.3 s of 35 s and new lost 0.08 s.
- **Clipping.** The master compressor and limiter already hold peaks to 0.91 with 0 overs. Without them the
  replay peaks at 2.1–2.3 with 330–650 overs, so they stay.
- **Main-thread GC.** It does not stop the audio thread.

## Changes (all in `src/audio/`)

### New `nodes.js`
`kRate()`, `makePanner()`, `makeFilter()` and `kRateListener()`. Every PannerNode, the listener, every BiquadFilter
and the whine oscillator now use **k-rate** automation: one value per 2.7 ms quantum, which is the classic panner
behaviour. All of these are smoothed with `setTargetAtTime` anyway, so the change is inaudible.

### `carsound.js` (car voices)
- A voice is plugged into the buses only while it has a car. Once its fade-out ends, `tick()` unplugs it, so an idle
  voice costs zero render time.
- Each loop layer is wired in (`filter → gain`) only while audible. It is unplugged about 6 time constants after it
  goes silent.
- `setPc()`: a param is re-automated only when its value really changes. Far voices re-automate every 2nd frame
  (> 60 m) or every 3rd frame (> 150 m). This means fewer automation events and less main-thread work.
- Layer LOD for other cars: road noise and gearbox whine are dropped beyond 45 m, gravel beyond 70 m. The focus car
  is unchanged.

### `Audio.js`
- **Voice manager** in `play()`:
  - **Caps:** at most 30 world one-shots at once (UI and music are not counted). Per-category caps:
    `boom 5, impact 9, debris 8, body 6, voice 4, crowd 2, amb 3, misc 6`. The per-name caps are kept.
  - **Priority:** estimated level at the listener (volume × inverse-distance attenuation) × category weight. Weights
    are explosion 3, impact 1.6, voices 1.4, crowd 1.2, body 1, misc 1, debris 0.8, ambience 0.4. Priority fades
    linearly over the sound's length.
  - **Stealing:** a new sound steals the least important voice in its group (same name, then category, then global),
    with a 40 ms fade. If everything playing matters more, the new sound is dropped.
  - **Merging:** the same sound within 50 ms and 8 m merges into one voice with power-summed gain (one bigger hit).
  - **Culling:** sounds below −50 dB at the listener are skipped.
  - Each play is a `Voice` object with methods instead of four closures. The pooled chains (FIX-HITCH) are kept, now
    with k-rate panners, and redundant `cancelScheduledValues` calls are gone.
  - Counters are in `audio.stats().v`: played / merged / dropped / stolen / culled / notReady / peak.
- **The bank never synthesizes world sounds live.** A missing world sound is moved to the front of the render queue
  (`SfxBank.want`) and that one play is skipped. UI stingers may still run live. If offline rendering fails
  completely, everything falls back to live synthesis.
- **The bank renders faster:** 3 to 6 renders in flight depending on core count. Bank ready in 3.0 s instead of
  4.0 s on this PC.
- **`latencyHint: 0.02`** (20 ms). Override with `--audioLatency=interactive|balanced|playback|<seconds>`.
- **Reverb IR 1.2 s** (was 1.6 s). The tail past 1.2 s is below −32 dB and now fades out.
- **No engine voice beyond about 200 m** (was 400 m), with hysteresis to 240 m for a car that already has one.
- **Ambience bed** is unplugged while off.
- **`duck()`** only re-triggers for a deeper dip, so a blast chain no longer pumps the music.
- **`initOffline(oc, bank)`** and a shared `_setupGraph()` are used by the replay benchmark.

### `music.js`
- The radio guitars' cab filter is k-rate. It is automated on every chord.
- The radio scheduling horizon is 0.25 s → 0.4 s, so a 350 ms main-thread hitch no longer drops notes. This only
  matters for the procedural radio fallback.

### Tooling
- `probe.js` (new).
- Hooks in `devscene.js` (`--audioReplay`) and in `Audio.init` (`--audioProbe` / `--audioCapture` / `--audioRec`).
- None of it runs without its flag.

## Before / after

### Offline replay: audio-thread render cost (deterministic)
CPU seconds per second of audio (1.0 = one core fully busy). Each table has 9 runs per side, interleaved in 3
processes. Base = `main` at `ccd4d32`; the audio code is unchanged on current `main`.

Crash replay: downtown, 8 cars, 20 s with about 10 explosions, barrel chains and blood-mode crowd:

| | Base | New |
|---|---|---|
| Render CPU, median | 0.580 | **0.196** (−66 %) |
| Render CPU, min | 0.357 | **0.146** |
| Worst 1-s window | 0.56–1.35 | **0.22–0.37** |
| Peak one-shots | 52 | **40** |
| Nodes created | 384 | **294** |
| Main thread ms/frame (update + plays) | 0.27–0.57 | **0.16–0.27** |

Derby replay: scrapbowl, 16 cars, 30 s:

| | Base | New |
|---|---|---|
| Render CPU, median | 0.414 | **0.183** (−56 %) |
| Render CPU, min | 0.302 | **0.118** |
| Worst 1-s window | 0.66–1.02 | **0.21–0.34** |
| Peak one-shots | 38 | **26** |
| Nodes created | 484 | **374** |

### Live: `--quick=race --track=downtown --autodrive --spikeProf --crashTest --exitAfter=40 --audioProbe`
Real mp3 music. 3 rounds, interleaved. The PC was saturated by other agents (frame gap p50 25–47 ms), which is
exactly the "busy PC" case.

| | Base | New |
|---|---|---|
| Lost audio per 35 s (output underruns) | 1629 / 2545 / 870 ms | **0 / 0 / 0 ms** |
| Audio-thread load (probe) | ≥0.37 (old estimator capped) | 0.22 |
| One-shot peak / source-node peak | 60 / 62, 64 / 66, 41 / 43 | 34 / 36, 34 / 36, 41 / 43 |
| Nodes created | 869 / 697 / 517 | 516 / 491 / 648 |
| `U.audio` avg ms/frame | 0.66 / 0.71 / 0.67 | **0.42 / 0.42 / 0.35** |
| `audio.play` total ms (calls) | 143 (592) / 119 (465) / 116 (375) | **91 (466) / 85 (450) / 93 (568)** |
| `audio.play` worst frame | 9.9 / 7.9 / 21.8 ms | **5.4 / 4.2 / 2.7 ms** |

### Live derby: scrapbowl, 16 cars, 2 rounds

| | Base | New |
|---|---|---|
| Audio-thread load p50 | 0.659 / 0.642 | **0.311 / 0.279** |
| Audio-thread load max | 0.74 / 0.70 | 0.40 / 0.42 |
| Lost audio | 2150 / 3585 ms | **0 / 0 ms** |

### Slow-PC emulation: `--audioBurn=1.0` on the crash test

| | Base | New | New + `interactive` |
|---|---|---|---|
| Lost audio, run 1 | 13.1 s | **1 ms** | 528 ms |
| Lost audio, run 2 | 12.4 s | **2 ms** | 20 ms |

### Sound quality
Measured on replay renders of the same crash capture:
- **Peak:** 0.906 → 0.913. Overs: 0 → 0.
- **Mix RMS p50:** −15.1 → −14.9 dB.
- **Gaps and dropouts:** none (wavscan).
- **Explosion boom** (energy below 120 Hz in the 0.8 s after each of 7 blasts): mean **+0.4 dB**. Merged chain
  explosions power-sum, so booms are slightly bigger, not lost.

### Post-merge (`main` 6e9a1c8 + this branch)
See "Post-merge check" at the end.

## How to test
```
node build.mjs
# live metrics during the scripted crash scenario (add --audioBurn=1.0 to emulate a slow PC)
npx electron . --quick=race --track=downtown --autodrive --spikeProf --crashTest --exitAfter=40 --timeout=100 --audioProbe --musicDir=<folder with mp3s>
#   -> "[aprobe] SUMMARY ... lostAudioMs worklet=… outTs=…/…ms" (lost audio), audioLoad, oneshotPeak, main ms/frame
# deterministic audio-thread cost: capture once, replay offline (interleave base/new builds for A/B)
npx electron . --quick=race --track=downtown --autodrive --crashTest --exitAfter=40 --timeout=100 --audioCapture=scratch/cap.json
npx electron . --dev=audio --noMusic --audioReplay=scratch/cap.json --replayRuns=3 --replaySecs=20 --timeout=400 [--replayWav=scratch/r.wav] ["--abls=-;krate;nocarfx"]
# record a bus from inside the graph and scan it
npx electron . --quick=race --track=downtown --autodrive --crashTest --exitAfter=40 --timeout=100 --audioRec=scratch/m.wav --audioRecTap=music --audioRecAt=5 --audioRecSecs=12
node scratch/wavscan.cjs scratch/m.wav
# regression checks
npx electron . --dev=audio --audioLeak --exitAfter=16 --timeout=60      # -> 0 one-shots, 0 busy voices, 0 live voices
npx electron . --dev=audio --audioFuzz --exitAfter=8 --timeout=40       # -> no [audio] errors
npx electron . --dev=audio --audioTest --timeout=200                    # -> 0 problems
npx electron . --uiTest --timeout=180                                   # -> fails=0
```

## Known issues / notes
- **The live load estimate is coarse.** `performance.now` does not exist in the AudioWorklet scope, so it uses 1 ms
  `Date.now()`. It is valid only while one quantum renders in less than 0.95 of a quantum. Above about 100 % load it
  shows nonsense (the base summaries under `--audioBurn` show 0.000). Use lost audio and the offline replay instead.
- **The worklet "jumps" counter has a noise floor** of about 5 to 15 small jumps per run, which is drift jitter of
  ±1 buffer. The net lost-audio number and `outTs` are the reliable ones.
- **+10 ms output latency** (52 ms instead of 42 ms). Revert with `--audioLatency=interactive` if it ever matters,
  for example for a rhythm feature.
- **Car voices are still about 60 % of the remaining render cost.** The six engine worklets plus active layers make up
  most of it. A cheaper far-engine model (sample-based drone) would be the next step if weak PCs still struggle.
- **The reverb and the two master compressors are fixed costs,** together about 45 % of what is left in offline
  renders. Realtime Chromium runs most of the convolution tail on a background thread. Both stay, for sound quality
  and clipping protection.
- **World sounds requested in the first ~3 s after boot are skipped** while the bank renders (`stats().v.notReady`).
  No race can start that early except `--quick` test runs.
- **The fuzz test prints `[bus] handler for "score:trick"/"race:finish" threw ... reading 'car'`.** These come from
  other modules' handlers and happen on base too. They are not audio errors.

## Post-merge check
Branch merged with `main` 6e9a1c8 (FIX-FOREST etc.; none of it touches `src/audio`). The base is rebuilt from that
`main`. Crash test with `--spikeProf --crashTest --audioProbe` and the fixed load estimator, 3 interleaved rounds:

| | Base (main) | New (fix/audio) |
|---|---|---|
| Audio-thread load p50 | 0.642 / 0.630 / 0.624 | **0.240 / 0.230 / 0.242** |
| Audio-thread load max | 0.76 / 0.80 / 0.83 | **0.32 / 0.31 / 0.33** |
| Lost audio (outTs) | 3351 / 2796 / 3817 ms | **0 / 0 / 0 ms** |
| One-shot peak | 69 / 67 / 60 | 41 / 35 / 28 |
| Nodes created | 1100 / 865 / 806 | 581 / 566 / 410 |
| `U.audio` avg ms/frame | 0.87 / 0.64 / 0.72 | **0.37 / 0.37 / 0.43** |
| `audio.play` total ms | 155 / 127 / 125 | **85 / 78 / 78** |
| `audio.play` worst frame | 22.2 / 3.3 / 4.9 ms | **2.3 / 2.3 / 4.0 ms** |
| Frame gap p50 / p99 | 55 / 151, 37 / 93, 49 / 111 ms | 29 / 80, 27 / 72, 36 / 90 ms |
| `newProgFrames` | 0 | 0 |

The frame-time gain is larger than the main-thread audio savings. On a saturated PC, the audio render thread (about
65 % of a core before, about 24 % now) competes with the game threads for CPU. Treat the frame numbers as indicative
only, because the machine was noisy.

Other checks:
- `--audioLeak`: 0 one-shots, 0 busy voices, 0 live voices after 30 cycles.
- `--audioFuzz`: no audio errors.
- `--audioTest`: 0 problems.
- `--uiTest`: fails=0.
