# FIX-PERF3 — driving into ordinary props

Owner: *"Ännu bättre prestanda när man kör på objekt, det laggar fortfarande lite"* (still lags a little when you drive
into objects). FIX-HITCH / FIX-HITCH2 fixed explosions and chain reactions. This branch (`fix/perf3`) goes after hitting
ordinary props: cones, barriers, fences, benches, bus stops, newsboxes, mailboxes, hydrants, crates, pallets, tyres,
barrels, lamp posts, signs, stands, gnomes, planters.

**The main finding is not a frame-time problem.** On a quiet PC the frame rate during prop hits was already fine. The
"lag" was the car itself: it **stopped dead for 1-3 physics steps at almost every prop it ploughed through** (a 0.3-0.7 m
jerk at 80-160 km/h while the speedo stayed up). The cause was an exception that had been silently swallowed since
FIX-HANDLING (section 1). The rest of the branch removes per-hit and per-step CPU and garbage costs.

## Results
**The PC was saturated by other agents' game instances for the whole session.** Total CPU was 40-100 %. `cpuCal` was
0.3-0.6 ms; on a quiet machine it is 0.20. Frame-time numbers therefore swing 2-3× from run to run. The rows below
come from interleaved base/new runs; base = `main` at the time (ccd4d32; r3: 6e9a1c8) plus the same profiler.

The machine-independent metrics:

| metric (gauntlet, downtown, high, 1600×900, median of 3) | base | new |
|---|---|---|
| local car steps that moved < 0.9 × v·dt (the hitch), per 45 s | **86 / 97 / 106** (r1 / r2 / r3) | **0 / 0 / 9** |
| ... of those < 0.5 × v·dt (car nearly stopped) | 33 / 43 / 36 | **0 / 0 / 1** |
| frames where a moving prop is drawn frozen (`--wakeCheck`) | 178 | **1-15** |
| JS heap allocation | 38-44 MB/s | **15-22 MB/s** |
| GC drops per run | 64-71 | **28-37** |
| `physics.removeBody` per break | 0.25 ms quiet, 0.4-0.7 ms loaded | 0 (parked) |
| `props.break` per call (loaded PC) | 1.9-2.5 ms | 1.3-1.4 ms |
| Rapier ms/step with < 25 live debris (r3) | 2.41 / 3.03 / 3.04 | 2.13 / 1.84 / 1.96 |
| shader programs compiled after load, first hit of any prop type | 0 | 0 |

Frame times, interleaved medians of 3 runs:

| round | load | p50 | p95 | p99 | max | > 25 ms | > 33 ms | > 50 ms | SIM p99 | worst first-use frame (work) |
|---|---|---|---|---|---|---|---|---|---|---|
| r1, 7 AI | very high (cpuCal 0.3-0.5) | 23.3 → **20.0** | 68.6 → **44.2** | 93.0 → **59.7** | 165 → **82** | 641 → 696 | 419 → **300** | 171 → **52** | 68.7 → **36.1** | 107 → **48** ms |
| r2, 7 AI | very high (0.3-0.5) | 23.9 → 24.7 | 54.9 → 50.0 | 66.2 → 76.2 | 172 → 150 | 804 → 827 | 378 → 331 | 140 → 93 | 44.2 → 56.2 | 64 → 74 ms |
| r3, no AI (`--ai=0`) | high (0.3) | 16.7 → 16.7 | 17.8 → 18.3 | 22.4 → 22.6 | 73 → 70 | 18 → 17 | 8 → 8 | 4 → **1** | 11.1 → **10.0** | 26 → 26 ms |

Notes on the frame-time rows:
- In r2, two of the three new runs had 51 and 55 explosions against 4-34 in base: AI cars set off the explosive
  clusters near the stations.
- In r3, two new runs had 34-38 explosions against 4 in every base run. There are two reasons:
  - the props the car kicks now fly up and ahead as designed (section 1) and reach road-works barrels further down the
    road (a gameplay side effect, see "Visual change");
  - the car is no longer held back by the props in front of a cluster (see the crash test below).

So the new runs did more work in total, and frame-time medians mostly track the machine load.

What is left over 25 ms in the quietest runs (r3), by cause:
- **GC pauses** landing between our ticks: `heap-15 to -26 MB` frames with 17-23 ms outside our tick. They are half as
  frequent now (allocation more than halved).
- **Contention**: frames where render, Rapier and everything else run 2-4× slower together, followed by 3-5 catch-up
  steps.
- **Compositor/OS gaps**: `outside` 16-60 ms with little work.

No remaining spike is caused by a prop hit itself. The p99 ≤ 18 ms and "no frame > 25 ms" targets could not be checked:
I never got a quiet window. The only quiet runs (cpuCal 0.20) were early, of the old build: p99 17.2-18.3 ms, max
27-36 ms, 1-4 frames > 25 ms.

**Crash test regression** (`--crashTest`, downtown, after merging main at b7abe9d, 2 interleaved pairs at the
quietest moment I got, cpuCal 0.2-0.3):

| | p50 | p95 | p99 | max | > 25 ms | > 33 ms | > 50 ms | SIM p99 | explosions | alloc |
|---|---|---|---|---|---|---|---|---|---|---|
| base 1 / 2 | 16.7 / 16.7 | 17.1 / 21.7 | 24.2 / 35.3 | 57.5 / 71.3 | 21 / 69 | 8 / 27 | 4 / 4 | 13.9 / 21.2 | 30 / 30 | 61 MB/s |
| new 1 / 2 | 16.7 / 16.7 | 24.1 / 20.7 | 36.6 / 29.5 | 56.0 / 62.5 | 91 / 41 | 35 / 11 | 2 / 1 | 18.6 / 14.4 | **60 / 55** | 39-42 MB/s |

The new build had **twice the explosions**. That is the hitch fix again: in base, the car aimed at the barrel clusters
was clamped against the cones in front of them, didn't get there before the AI took the wheel back after 1.6 s, and
never set the cluster off (`barrels` action at t=15: 0 explosions in base, 30 in new). With twice the explosion work the
frame times are comparable (> 50 ms frames 4 → 1-2, max 57-71 → 56-63 ms). Per-call handler costs are unchanged:
`ev:explosion` 1.0-1.1 ms per explosion in both, `props.break` 1.0 → 0.84 ms. 0 programs after load, no errors.

Earlier pre-merge pairs at cpuCal 0.2-0.6 showed the same: Rapier with < 25 debris went from 3.15 / 3.74 to
1.95 / 3.08 ms per step.

**Derby** crash test (new, loaded PC): p99 49.8 ms (cpuCal 0.5), SIM p99 22.6 ms, 0 programs after load, no errors.

**Other checks**:
- `--uiTest`: fails=0.
- Cup flow `--quick=cup --events=3 --eventSecs=8 --autoflow` (docks race → scrapbowl derby → hoops stunt → podium →
  attract): no errors.
- Forest track (pinecrest, `--aiPlow=2` along the shoulder, after merging main): 0 wake lag, first-use frames of all
  forest props with no new programs, no errors. The remaining 2 car steps below 0.5 × v·dt were the car grinding along
  a barrier wall.
- After the final `git merge main` (FIX-AUDIO, stunts): gauntlet run with no errors, 0 car clamps, wake lag 15 frames
  (max 1 prop at once; blast wakes no longer use the neighbour watch), `newProgFrames=0`. `--uiTest` fails=0.

## How to run it
```
node build.mjs
npx electron . --quick=race --track=downtown --autodrive --propTest --spikeProf --quality=high --width=1600 --height=900 --exitAfter=50 --timeout=120
#   + --motionLog   per-step log of what the local car touches when it is clamped, and smacks that could not kick
#   + --wakeCheck   count props that move while their instance still shows the old pose (one WASM call per prop per frame)
#   + --hitShots=8 --shotPrefix=scratch/hits/x   screenshots 0.1 / 0.35 / 0.7 s after each of the first 8 station hits
#   + --allocProf --enable-precise-memory-info   JS heap growth per profiler label (MB/s)
#   + --progCheck   three.js getProgram() re-evaluations per frame per material (and which objects share them)
#   + --forceSinglePass   A/B: forceSinglePass on transparent DoubleSide materials (see "for FIX-CARS")
```
- `--propTest[=period]` (needs `--spikeProf`) is a **prop gauntlet**. At track build, stations of light and medium props
  are placed **across the road** about every 70 m of the lap, on straight road and never on a jump. Downtown gets 8
  stations and about 176 props. Seven themes cycle:
  - cone rows plus a barrier row;
  - a wood fence line plus a picket line;
  - a bench row plus trash cans;
  - two bus stops with newsboxes, mailboxes and hydrants;
  - crates, pallets, tyre stacks, blue/yellow/green barrels, hay and carts;
  - lamp posts, signs, traffic lights, a phone booth and potties;
  - fruit stands, gnomes, planters, balls and cones.

  Every `period` s (default 3), the local car is put 42 m before the next fresh station at 80 / 120 / 160 km/h (cycled,
  three lateral lanes) and held at full throttle with the wheel straight. Even stations come first, so the AI pack
  ploughs through the odd ones. Later passes hit what is left lying around.
- Hook: `Track.build` calls `PropSystem.testHook(track)` right before `props.finalize` (one line). It is only set with
  `--propTest`.
- The summary adds these lines:
  - prop event counts;
  - SIM (work minus render) of frames with prop events versus frames without;
  - outside-tick time of the frame after a prop event (HUD style/layout, compositor);
  - local car motion: steps where the car moved less than 0.9 × |v|·dt;
  - wake lag;
  - JS heap allocation rate and GC drops;
  - the frame cost of the **first hit or break of every prop type**;
  - new labels: `props.carHit`, `props.smack`, `props.contact`, `props.unpin`, `props.sep`, `props.ghost`, `F.props`,
    `car.sweep`, `fx.propBroken`, `fx.debrisBurst`, `phys.removeBody` and `phys.raycast`.
- A/B scripts are in `scratch/` (git-ignored, in my worktree `C:\Git\wreck-wt\perf3\scratch`):
  - `buildab.mjs base|new`. base = `main` at ccd4d32 plus this branch's profiler and gauntlet hook.
  - `ab.sh <tag> <pairs>` runs the builds interleaved.
  - `summ.mjs scratch/ab_<tag>_*.txt` prints the table and medians.
  - `cdp_heap.mjs <port>` runs a V8 sampling heap profiler over CDP against `--remote-debugging-port=<port>`. It reports
    the top allocation sites per source module and includes objects the GC has already collected.
  - `bench_*.mjs`: node micro-benchmarks with the real Rapier build.

## Causes found (evidence) and fixes
### 1. The car hitched at every prop: the smack threw inside the sweep query (the "lag")
How it was supposed to work:
- FIX-NORESPAWN: a light prop smacked above 8 m/s gets kicked clear (1.1 × the car's velocity, plus sideways and up,
  plus spin) and becomes car-transparent for 0.25 s. Otherwise the car's full CCD clamps the chassis against it (light
  props have dominance -1, so the solver can't push the car, but CCD still stops it).
- FIX-HANDLING later made the trigger a swept-body query: `Car.fixedUpdate` → `world.intersectionsWithShape(..., cb)` →
  `PropSystem.carHit` → `_carSmack`.

What actually happened: that callback runs **while Rapier's world is borrowed by the query**. Every body/collider
mutation in it throws `recursive use of an object detected which would lead to unsafe aliasing in rust`, and
`_carSmack`'s `catch { /* body gone */ }` swallowed it. The kick, the spin and the car-transparency never happened. The
car's CCD then clamped it against the prop until the stall detector freed it two steps later.

Evidence (`--motionLog`, base build):
```
[motion] t=34.27 ratio=0.00 v=119 km/h touching [cone popped smack-0.02s, static, ...]
[motion] t=41.64 ratio=0.00 v=127 km/h touching [sign popped smack-0.08s, ...]
[smack] cone popped WITHOUT ghost: car v=27.1 m/s        <- every sweep-triggered smack
[dbg] smack threw recursive use of an object detected which would lead to unsafe aliasing in rust
```
- Local car steps moving less than 0.9 × v·dt: **29-95 per 45 s gauntlet run, 17-36 of them below 0.5 and many at 0.00**,
  almost all within 0.15 s of the car's own prop hit.
- With the fix: **0** in every run except one with 8 (none near props).

Fix (`props.js`):
- `carHit` only queues the prop. `_flushSmacks()` runs it at the start of `PropSystem.fixedUpdate`. Every mode calls that
  after all cars' `fixedUpdate` (that is, after the sweeps) and before `physics.step`, so it lands in the same step as
  intended. A post-step flush is a fallback for hosts that step props first.
- `_carSmack` now logs a failed smack once instead of swallowing it.

**Visual change (intended design, now working):** props flip up and fly ahead, tumbling, instead of being shoved along
by the bumper. Screenshots: `scratch/hits2/{base,new}_*` in my worktree. Breaks, debris, score and nitro are unchanged
(the break is rated before the kick).

**Gameplay side effect for the lead/owner to judge:** at 160 km/h a kicked cone flies about 1 s and lands up to ~50 m
ahead. In the gauntlet that more often reaches road-works explosive barrels further down the road and sets off a chain
the player didn't hit directly (r3: 34-38 explosions in 2 of 3 new runs against 4). The kick strength is the
FIX-NORESPAWN/FIX-HANDLING formula in `_carSmack`: 1.1 × car velocity, plus 0.3 × speed sideways, plus a hop of
`(1.5 + 0.12 × speed) × (tall ? 0.5 : 1)` m/s. Lower the hop to keep props closer to the ground if wanted. The
car-transparency, which is what removes the hitch, does not depend on it.

### 2. Broken prop bodies were removed mid-race
- `physics.removeBody` cost **0.25 ms on average per break** in the race world (0.7 ms worst on a quiet PC; under load it
  measured 0.4-0.7 ms per call), about a quarter of `props.break`.
- Two reasons: Rapier's removal itself, plus rapier.js's `RigidBodySet.remove` re-scanning every collider handle
  (`unmapRemovedColliders`, O(colliders)).
- Fix: the body is disabled (`setEnabled(false)`, about 2 µs; out of the simulation, the broad phase and all queries),
  its userData is unregistered, and it is parked. Parked bodies are removed in `dispose()`.

### 3. rapier.js re-synced its handle maps after EVERY physics step (global, every mode)
- `World.step()` in rapier.js 0.21 ends with `mapNewSoftBodies()`, which does:
  - `forEachRigidBodyHandle` and `forEachColliderHandle`, i.e. one WASM→JS callback per body and per collider;
  - `unmapRemovedBodies/Colliders/Joints`: `map.getAll()` (a temporary array) plus one `contains()` call per entry.
- The sync is only needed when Rapier itself adds or removes objects (soft-body topology). Everything the game creates
  or removes goes through the JS API, which updates the maps immediately.
- Evidence:
  - `--allocProf`: `F.rapier` allocated **26.9 MB/s** of JS heap (≈ 450 KB per step) in the gauntlet.
  - V8 sampling heap profile: the top allocating stacks are `step < mapNewSoftBodies < mapNewBodies/mapNewColliders <
    forEach*Handle`.
  - Node bench with the real build (1700 bodies, 4200 colliders): step **2.16 → 1.01 ms**, JS garbage **1008 → 1 KB per
    step**; `mapNewSoftBodies` alone costs 0.61 ms.
- Fix (`src/physics/physics.js`, `cheapHandleSync`): the full sync only runs when a body, collider, joint or soft-body
  count disagrees between the JS map and the WASM set. Otherwise it costs O(1). Any unknown rapier.js layout falls back
  to the full sync.
- In game, `F.rapier` allocation went from 26.9 to 0.10 MB/s, and the total JS heap allocation of the gauntlet from
  38-44 to 15-22 MB/s. GC drops went from 64-71 to 28-37 per run. GC drops of 15-26 MB are what still causes some
  of the remaining 25-32 ms frames (17-23 ms spent outside our tick).

### 4. Props woken by other props froze, then jumped
- A prop that something other than a car or explosion woke (a kicked cone flying into the next row, a fence line whose
  neighbour got hit, debris, a ragdoll) was only found by the round-robin `isSleeping()` scan in `update()`. That scan
  covers 96 props per frame, a full pass every ~14 frames. Meanwhile its body moved but its instance still showed the old
  pose, then it jumped.
- Evidence: `--wakeCheck` found **178 of 1633 frames** with moving but unsynced props (232 prop-frames per 45 s).
  With the fix: **1-3 frames**.
- Two complementary fixes (`props.js`):
  - prop colliders also send COLLISION_EVENTS: a collision start activates a resting prop the same step
    (`_onCollide`, about 17 events/s in the gauntlet);
  - each prop that wakes puts its resting neighbours (4.5 m, 4 m grid, 1.5 s, cap 200; not for blast wakes) on a watch
    list that is checked every frame. This covers island wakes, i.e. touching fences or pallets woken without a new
    contact.

  Each alone left 122-145 lag frames. The round-robin scan stays as a safety net with 48 instead of 96 calls per frame.

### 5. Per-break and per-hit costs
- `_break` spawned debris with 5 allocations and an array spread per piece (up to 14 per break). It now uses one scratch
  argument object; `spawnBox` copies the values.
- **Per-frame break time budget**: once 2 breaks are done in a rendered frame and they took more than 2.5 ms, the rest
  waits for the next frame (≤ 16 ms later). A car through a fence line or bench row breaks 5-7 props in one step.
  Explosive chains keep their FIX-HITCH pace (2 explosives per frame); only the 3rd and later items of an expensive
  frame move on.
- HUD minimap (`hud.js`): a scratch `[x, y]` instead of a new array per track point and car per frame (~1 MB/s of
  garbage).

### Checked and not a problem
- First hit or break of every prop type: **no new shader programs, textures or geometry** after load in any run
  (`newProgFrames=0`). First-use frames cost the same as later hits.
- HUD after prop events: the outside-tick time of the frame after a prop event equals that of other frames (5.84 vs
  5.49 ms on a loaded PC). The trick popup does not cause layout/paint spikes.
- Contact-force event flood: `props.contact` costs about 3 µs per event, a few thousand per run.
- The swept-body query (`car.sweep`) costs about 7 µs per car per step. The unpin/stall detector costs about 15 µs per
  step and `_separate` about 55 µs every 2nd step.
- No `console.log` in hot paths (only behind `--propScan` / `--stats`).

## Files
In scope:
- `src/world/props.js`:
  - smack queue (`carHit` / `_flushSmacks`);
  - parked bodies;
  - collision-start wake plus neighbour watch;
  - scratch debris args;
  - per-frame break time budget;
  - round-robin 96 → 48.

  **Not** touched: `PROP_TYPES` and the geometry builders (FIX-FOREST's area).
- `src/game/spikeprof.js` (tooling): gauntlet, `--motionLog`, `--wakeCheck`, `--hitShots`, `--allocProf`,
  `--progCheck`, `--forceSinglePass`, and the new summary lines and labels.
- `src/ui/hud.js`: the minimap scratch pair (3 lines).

Outside my scope (surgical, please review when merging):
- **`src/physics/physics.js`** (LEAD): `cheapHandleSync(world)` (about 15 lines) plus one call in the `PhysicsWorld`
  constructor. It affects every mode (race, derby, stunts, dev scenes); a cup flow (race → derby → stunt → podium →
  attract) and `--uiTest` ran clean.
- **`src/world/Track.js`** (WORLD): one line before `props.finalize`: `if (PropSystem.testHook) ...` (test hook, a no-op
  without `--propTest`).
- Not touched: `Car.js`, `src/cars/*`, `src/audio/*`, `src/blood/*`, `scoring.js`, `FX.js`, `debris.js`, `Game.js`,
  `main.cjs`.

## For other agents
**For FIX-AUDIO** (audio work in the prop path, quiet-PC numbers from the gauntlet):
- `h:prop:broken@audio/Audio`: about 0.18 ms per break. A break plays 1-3 sounds: metal = clang + crunch_light,
  hydrant = water + clang, big glass adds tinkle.
- `audio.play`: 0.08-0.13 ms per play.
- `h:prop:hit@audio`: about 0.02 ms on average (only impulses ≥ 800 play), 1.2 ms in the worst frame.
- `h:car:nitro@audio`: about 0.15 ms per nitro pickup (`nitro_burst`).

Smashing a fence line, which can now happen once per frame, costs about 1 ms of audio.

**For FIX-CARS** (render CPU and garbage, measured with `--progCheck`):
- The car glass material (`glassF/B/SL/SR/DL/DR/T`, one shared `MeshStandardMaterial`) is `transparent` + `DoubleSide`.
  three.js then renders every such object in two passes with `material.needsUpdate = true` before each
  (`WebGLRenderer.renderObject`), which re-runs `getProgram()` (getParameters plus the program cache key) **twice per
  glass mesh per frame**: 19-30 re-evaluations per frame and the largest single allocation site in the game
  (`setProgram < getProgram < getParameters`, 2.9 MB/s plus 0.75 MB/s of cache-key joins).
- Setting `glassMaterial.forceSinglePass = true` cut the count from 40 to 9 per frame (`--forceSinglePass`). It is
  visually identical for flat panels. Alternatively, split each glass mesh into a BackSide and a FrontSide material.
- I didn't change it, since `src/cars` is off limits.

**For BLOOD / CARS**: `MeshStandardMaterial` #88 is shared by the drivers' bodies (Mesh) and the blood walkers
(InstancedMesh). The `instancing` flag flips during the frame, so `getProgram` runs about 2 more times per frame. A
separate material instance for the walkers fixes it.

**For the LEAD**:
- The shadow pass re-evaluates three's internal `MeshDepthMaterial` about 6 times per frame because instanced and
  non-instanced casters alternate. A shared `customDepthMaterial` for InstancedMeshes would stop it. Not done; it is the
  renderer's area.
- Other large allocation sites in the game (V8 sampling over CDP, gauntlet, after this branch, ≈ 20 MB/s in total):
  - `Car._castWheels` → `castRayAndGetNormal` (Rapier result objects): 1.1 MB/s;
  - `RaceMode.postPhysics` → `TrackPath.getClosest` (4 `new Vector3` per call, per car per step): 1.25 MB/s;
  - AIDriver `_plan/_steerTo/_sense/_scanTraffic`: 2.3 MB/s;
  - blood walkers `_posePerson`: 0.5 MB/s;
  - debris flyers (after explosions): 1.5 MB/s.
