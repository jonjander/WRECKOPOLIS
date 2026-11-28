# FIX-HITCH — crash / explosion hitches

Owner report (play-test): *"Spelet laddar/laggar även till när man kör på explosioner"* and *"Över lag känns det som att
spelet laggar till när man krockar. Få det att flyta bättre."* The game stalled when you drove into explosions, and it
hitched in general when you crashed.

Branch `fix/hitch`. Everything was measured with a new frame-spike profiler and a scripted crash scenario on this PC at
`--quality=high`, 1600x900.

**Caveat:** the PC was shared all day. The owner was playing *Ride* and 5–7 other agents' Electron instances were running
(CPU at 100% for long stretches). Absolute frame times swing up to 3x from run to run. Each spike below is therefore
classified by its **cause** (new shader program, texture upload, physics, handler time), not only by its ms. Every
summary line also prints `cpuCal` (a fixed JS workload timed twice a second) so contended runs can be identified.

## How to run the profiler
```
node build.mjs
npx electron . --quick=race --track=downtown --autodrive --crashTest --spikeProf --quality=high --width=1600 --height=900 --exitAfter=40 --timeout=100
```
- `--spikeProf` logs every frame whose tick work or frame gap is above `--spikeMs` (default 25). Each line has:
  - a per-subsystem breakdown: `F.*` fixed-step stages, `U.*` per-frame updates, `R.*` render;
  - bus time: `ev:<event>` per event and `h:<event>@<module>` per subscriber;
  - `play:<sound>`;
  - `NEWPROG+n[material@object]` (shader programs compiled that frame, with the object that needed them);
  - geometry and texture count deltas, JS heap delta, and physics body / debris / awake counts.

  Before `--exitAfter` quits it prints a `SUMMARY`: cpuCal; p50/p95/p99/max of the frame gap; counts of frames over
  25/33/50 ms; tick work percentiles; and frames with new programs. It also prints per-label averages, handler totals
  (ms/calls/worst frame) and the Rapier cost per step binned by the number of live debris pieces. Long animation frames
  (LoAF API, over 50 ms) are logged with their script versus style/layout split, which catches stalls outside our own tick.
- `--crashTest[=2.5]` runs a scripted action every 2.5 s after GO, cycling through four:
  - drive the player's car at 27 m/s into the nearest explosive-barrel cluster on the road (AI hands off for 1.6 s);
  - drive it into the wall;
  - set up a head-on crash with an AI car;
  - wreck an AI car 22 m in front of the camera, which explodes after the fuse.

  `--crashOnly=barrels,wall,...` restricts the cycle. One 40 s run gives about 55 explosions, several chain reactions,
  ejections and wreck explosions.
- Diagnosis extras:
  - `--spikeFinish`: gl.finish timing.
  - `--traceSound=<name>`: who plays a sound.
  - `--audioBench`: Web Audio node costs.
  - `--noPrewarm`, `--noPhysWarm`, `--maxSteps=N` for A/B tests.
- Scripts (in `scratch/`, git-ignored):
  - `ab.sh`: interleaved base/new runs. `scratch/game_base.js` is the pre-fix systems plus the profiler, built by
    `scratch/buildbase.mjs` from `scratch/basesrc`.
  - `boom.sh`: deterministic chain reaction on the densest downtown cluster.

## Spike causes found (profiler evidence)
| # | Cause | Evidence (base build) | Fix |
|---|---|---|---|
| 1 | **First-use shader compiles mid-race.** three.js compiles a program the first time a material is drawn, and `electron/main.cjs` disables Chromium's shader disk cache, so this happens every session. | `NEWPROG+1[MeshStandardMaterial@driverBody<driver<car:*]` 74–111 ms (first time a driver is seen); `[MeshStandardMaterial@static_hazard<track_downtown]` 62–113 ms (first time the camera looks at it, e.g. after a crash spins the car); `[ShaderMaterial@fx:nitro]` 18–28 ms on the first nitro; extra `MeshDepthMaterial` shadow variants; `fx:alpha` on the first smoke puff. The first frame after the loading screen compiled 31 programs: **1.1–2.0 s freeze** during the countdown. | `src/render/prewarm.js`, run by `Game.loadEvent` / `startAttract` before the HUD shows (see below). Now **0 programs compile after load** (`newProgFrames=0` in every run). |
| 2 | **Texture / geometry uploads on first view.** A camera jump after a crash revealed new parts of the city. | `geo+102 tex+12` frames of 15–26 ms followed by 50–68 ms GPU stalls outside the tick (`outside=58`). | Same prewarm: textures are uploaded with `initTexture`, and one render with culling disabled uploads every geometry. |
| 3 | **Chain reactions processed in ONE physics step.** A barrel row broke 15–25 props and set off 10–14 explosions in the same step. Each explosion fans out to props (scanning all ~1150 props with a WASM `translation()` call each), debris blast, 8 cars, blood crowd (ragdoll launches), FX and audio. | `props.break=20.1x24 ev:explosion=12.7x13` in one frame (work 44 ms), worst `props.break` frame 26–31 ms; then a 3–5-step catch-up spiral (each step 6–10 ms of Rapier with the fresh debris) gave 0.3 s of 45–60 ms frames. | `props.js`: a per-step break budget (7 units, explosive = 3) spreads a chain over about 0.1 s; never-moved props are skipped in the explosion scan without a WASM call. Worst `props.break` frame dropped from 26.1 to 10.6 ms and worst `ev:explosion` frame from 15.7 to 9.0 ms (same contended conditions). |
| 4 | **Audio node churn + live synthesis.** `audio.play()` creates gain + panner (+ biquad) + source nodes: about 0.17–0.2 ms per play, up to 25 plays in a chain frame. The SFX bank took **8–9.7 s** to render, so the first crashes of a quick race synthesised sounds live on the main thread. | `audio.play=80ms/477 calls`, worst frame 5.2 ms; `--audioBench`: gain 13 µs, panner 43 µs, biquad 35 µs, source 21 µs, connect 12 µs per call. | `Audio.js`: positional output chains are pooled and wired once (play() now only creates the buffer source); minor impact layers are capped at 8 per 50 ms; the bank renders crash sounds first with 3 offline renders in flight (bank ready in **~4.9 s** instead of 8.3 s). Per-play cost down to about 0.13 ms. |
| 5 | **Ragdoll body-part bakes in the crash frame.** The first ejection or blast launch of each driver / crowd look bakes 11 geometries and uploads them. | `car.eject` 2.2–4.4 ms, `geo+8` in ejection frames. | Prewarm bakes and uploads the parts for every driver and every crowd look. Ragdoll physics creation itself remains (see Remaining). |
| 6 | **First physics steps of a fresh world.** These ran in the first countdown frame: broadphase build plus about 120 clustered props waking and settling. | First frame `F.rapier=130–181ms x5`, then about 1 s of 25–45 ms frames. | `Game._warmPhysics`: up to 60 steps (350 ms cap) during loading, with car bodies disabled and contact events dropped; moved props are re-synced. First frame now `F.rapier=11ms x5`. |

What was checked and is **not** a problem:
- **FX.** Particle pools never grow, the flash PointLights are permanent (the light count never changes, so there are no
  recompiles), and explosions cost about 0.15–0.25 ms.
- **CarModel.**
  - Dents cost about 0.1–0.17 ms per hit.
  - The normals flush costs about 0.25 ms (batched once per frame).
  - Detaching a part costs about 0.2 ms; cloning its geometry is cheap.
  - The cracked-glass swap has no new program, only a one-time texture upload, which prewarm now covers.
- **Debris.** 1000 `spawnBox` calls take 15–27 ms in total, about 20 µs each. In an A/B run, removing debris-vs-prop
  collisions made no measurable difference.
- **GC.** No heap drops over 1.5 MB coincide with spikes.
- **Bloom/post resize.** It does not happen at runtime.

## Before / after
**Crash scenario.** Downtown, 8 cars, high quality, 1600x900, 40 s of `--crashTest`, about 58 explosions per run. Runs
were interleaved base/new (`scratch/ab.sh`):
- **base** = the pre-fix Audio.js and props.js, run with `--noPrewarm --noPhysWarm`, plus the same profiler.
- **new** = this branch.

Frame gap = real frame time, measured after the countdown.

| run | p50 | p95 | p99 | max | frames > 33 ms | > 50 ms | programs compiled mid-race |
|---|---|---|---|---|---|---|---|
| base 1 *(PC saturated)* | 28.3 | 55.0 | 85.3 | 2382 | 422 | 106 | 5 |
| new 1 | 16.7 | 24.0 | 31.7 | 47.7 | 14 | 0 | 0 |
| base 2 | 17.5 | 31.9 | 45.0 | 233 | 82 | 13 | 4 |
| new 2 | 16.7 | 19.6 | 30.1 | 39.8 | 13 | 0 | 0 |
| base 3 | 17.5 | 29.5 | 38.3 | 127 | 49 | 4 | 2 |
| new 3 | 16.7 | 21.4 | 28.6 | 45.9 | 6 | 0 | 0 |
| **median base → new** | 17.5 → 16.7 | 31.9 → 21.4 | **45.0 → 30.1** | **233 → 45.9** | **82 → 13** | **13 → 0** | **4 → 0** |

Worst single frame per handler, base → new (same runs):
- `props.break`: 68.8 / 30.7 / 15.3 → 11.2 / 5.4 / 7.2 ms.
- `ev:explosion`: 41.2 / 18.7 / 12.3 → 9.6 / 3.8 / 4.8 ms.

On a quiet moment of the PC (single run, `scratch/pw2.txt`, same scenario), the new build ran at **p99 17.1 ms, max
20.5 ms, 0 frames > 25 ms**.

**Event start:**
- base: the first frame after the loading screen takes **1.1–2.4 s** (31 programs, 130–180 ms of Rapier for the first 5
  steps).
- new: the loading screen takes about 1 s longer (compile about 0.7 s, physics settle about 0.3 s). The first frame
  after it costs about 40 ms and the countdown runs with 11 ms of Rapier for 5 steps.

MAXSTEPS_PLACEHOLDER

## What changed (files)
In scope:
- `src/render/prewarm.js` (new): `prewarmScene(renderer, scene, camera, {extras})`. It runs three steps:
  1. `compileAsync` with the **post pipeline's HDR target bound**. Programs depend on the output target's tone mapping and
     colour space; compiled against the canvas they would be useless.
  2. `initTexture` for every material or uniform texture, including invisible objects.
  3. One render through the post pipeline with frustum culling disabled. This uploads geometry and builds the
     shadow-depth variants.
- `src/fx/FX.js`: `prewarmObjects()` returns throwaway nitro-flame meshes, the only lazily created FX material.
- `src/cars/CarModel.js`: `prewarmCarMaterials()` returns the cracked-windshield material.
- `src/audio/Audio.js`: pooled output chains, the minor-sound window cap, and the parallel, priority-ordered SFX bank.
  `--dev=audio --audioLeak` still ends with 0 one-shots and 0 busy voices.
- `src/game/Game.js` (instrumentation/prewarm):
  - `_prewarm` (zero-dt warm-up update so lazily built systems such as the blood crowd are in the scene, FX/car/character
    extras, `prewarmScene`) and `_warmPhysics`.
  - Hooks for `--spikeProf` / `--crashTest`.
  - The interpolation alpha is clamped to 1 (needed only with `--maxSteps`).
- `src/game/spikeprof.js` (new): the profiler and scenario. `src/game/debug.js`: flag docs only.
- `src/core/loop.js`: the **opt-in** `--maxSteps=N` experiment. The default is unchanged (5).

Outside my scope (surgical, please review when merging):
- **`src/world/props.js`** (no-respawn agent's file):
  - `BREAK_BUDGET = 7` per step in `fixedUpdate`; leftover breaks and blasts stay queued in order.
  - `p.moved` is set in `_activate`; `_onExplosion` skips never-moved props beyond R+6 m before calling `translation()`.

  About 20 lines; no behaviour change apart from chains rippling out over about 0.1 s.
- `src/ragdoll/character.js`: **not modified**, only `createCharacterParts` is called from `Game._prewarm`.

## Remaining spikes / requests
After the fixes, every run had **no new shader program, texture or geometry upload after load**. The frames that remain
over 25 ms fall into three groups:
1. **Rapier with a full debris pool.** With 300–430 live debris pieces and about 450 awake bodies, a step costs 3–4 ms
   on a quiet machine and 6–8 ms when contended. A frame that has to catch up 2 steps then costs 12–16 ms of physics.
   Rapier cost per step by live debris (quiet run): 0–99: 1.7 ms, 200–299: 2.7 ms, 400+: 3.3 ms.
   - **Request, WORLD (debris.js):** see the debris-sleep note below.
   - Option: fewer pieces per break on `high` (14). I did not do this because it is a visual change.
2. **Render JS 12–28 ms in some frames** while the GPU was shared with the owner's game. The normal cost is 4–5 ms. These
   frames show no new programs and no uploads; LoAF reports them as `block≈0` with long `render` time, i.e. waiting on the
   GPU/compositor, not on script.
3. **Spawning ragdolls in the crash frame.**
   - An ejection costs 2–3 ms (`car.eject`): 11 bodies, 10 joints, meshes.
   - A blast near the sidewalk costs up to 5 ms: `h:explosion@blood/BloodSystem` launches up to 5 walkers per explosion.
   - **Request, BLOOD:** queue walker launches over steps (for example 2 per step) or pool them.
   - **Request, CARS/ragdoll:** a small Ragdoll pool (pre-created, disabled bodies) would make ejections free.
- **UI:** each `score:trick` rebuilds the trick HUD with `innerHTML`: 0.4 ms average, 3–5 ms worst (`h:score:trick@ui/UI`).
- **LEAD:** `--maxSteps=2` (see Before/after) keeps a slow frame from turning into a catch-up spiral. It is opt-in
  because it changes loop semantics (the simulation briefly runs fast-forward instead of in one burst).
- **LEAD:** `disable-gpu-shader-disk-cache` in `electron/main.cjs` makes every launch recompile every program. That now
  happens during loading, but re-enabling the cache for the main instance (per-instance `disk-cache-dir` already exists)
  would shorten event loads by about 0.7 s.
- The start of an event still has a few 30–60 ms frames during the countdown while props settle and the sky/shadow passes
  warm up. Cars are held on the grid at that point.
