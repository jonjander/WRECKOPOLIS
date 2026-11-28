# FIX-HITCH2 — the remaining crash / explosion hitches

Owner: *"Över lag känns det som att spelet laggar till när man krockar. Få det att flyta bättre."* and *"Spelet laggar
när man kör på explosioner."* FIX-HITCH (merged) removed shader/texture first-use stalls and spread chain reactions over
physics steps. This branch (`fix/hitch2`) goes after what was left: Rapier with a lot of debris, ragdoll spawns, the
trick popup, HUD reflows and the last mid-event shader compiles.

## Results (crash test, downtown, 8 cars, high, 1600x900, 40 s, ~59 explosions per run)
**Final build, interleaved base/new, 3 runs each (round 4, quiet moment of the PC):**

| run | p50 | p95 | p99 | max | > 25 ms | > 33 ms | > 50 ms | SIM p99 | SIM max | work max |
|---|---|---|---|---|---|---|---|---|---|---|
| base 1 | 16.7 | 16.9 | 17.3 | 39.6 | 2 | 1 | 0 | 10.0 | 26.1 | 29.7 |
| new 1 | 16.7 | 16.9 | 17.5 | 28.0 | 2 | 0 | 0 | 9.3 | 12.7 | 18.1 |
| base 2 | 16.7 | 16.9 | 17.3 | 24.5 | 0 | 0 | 0 | 9.5 | 17.9 | 22.5 |
| new 2 | 16.7 | 16.9 | 17.3 | 27.4 | 1 | 0 | 0 | 8.8 | 13.2 | 17.3 |
| base 3 | 16.7 | 16.9 | 17.4 | 25.1 | 1 | 0 | 0 | 9.5 | 15.6 | 19.7 |
| new 3 | 16.7 | 16.9 | 17.2 | 30.3 | 3 | 0 | 0 | 9.7 | 16.2 | 22.9 |
| **median base → new** | 16.7 → 16.7 | 16.9 → 16.9 | **17.3 → 17.3** | 25.1 → 28.0 | 1 → 2 | **0 → 0** | **0 → 0** | 9.5 → 9.3 | **17.9 → 13.2** | **22.5 → 18.1** |

On a quiet machine both builds now meet the target (p99 ≤ 22, ≤ 3 frames > 33 ms, nothing > 50 ms): FIX-HITCH
already got most of the way. The difference is in the worst frames: the remaining > 25 ms frames of the new runs are
all frame gaps with 15-17 ms spent **outside** our tick (compositor/GPU/other process) and 14-23 ms of work; the worst
base frame is the chain's spawn step (`F.rapier` 15.6 ms in ONE step with 206 fresh bodies, `props.break` 5.5 ms x4).

Worst single frame per handler, median of the 3 runs, base → new: `props.break` 6.3 → 5.4 ms, `ev:explosion` 5.6 →
3.8, `h:explosion@blood` 2.8 → 1.6, `debris.spawnBox` 2.1 → 0.7 (total per run 31 → 8 ms for ~1100 pieces),
`blood.spawnRag` 2.2 → 0.9, `car.eject` 2.3 → 1.3, `blood.freeze` 2.3 → (deferred; `blood.bake` 1.8, one per frame).

**Round 3 (same, near-final build, PC mostly quiet):** median p99 19.8 → 17.5, max 35.1 → 30.2, > 25 ms 7 → 4,
> 33 ms 1 → 0; worst handler frames (medians): `ev:explosion` 5.9 → 5.1, `debris.spawnBox` 1.6 → 0.9, but
`props.break` 6.5 → 7.9 (that build still cast 3 rays per flyer at spawn; round 4 budgets them per step).

**Round 2 (owner playing Ride + Sea of Thieves, render 6-9 ms average; intermediate build without flyers, deferred bake
and the HUD reflow fix):** median > 33 ms 60 → 41, > 50 ms 7 → 3, SIM frames > 16 ms 131 → 96; worst `props.break`
frame 18.7-42 → 8.8-14.9 ms, `debris.spawnBox` 3.7-18.6 → 1.2-1.9 ms, `ev:explosion` 7.4-21.9 → 6.7-9.2 ms.

**Stunt long jump** (`--quick=stunt --stunt=longjump --autodrive`, 30 s): `newProgFrames` 2 → 0, max frame 93.5 → 22.3 ms.
**Derby** (`--quick=derby --crashTest`): p99 17.1 ms, max 29.3, 0 frames > 33 ms, SIM max 9.5 ms.

Debris per crash-test run (new): ~930 pieces fly as flyers (up to ~430 at once), ~880 get a body on landing, ~1000
pieces end as rubble (base: ~300-450, because a full pool made flying pieces vanish), 0 created bodies after the first
260. Visual check (screenshots of the barrel chains, the fruit stand, ejections, `--bloodPose` close-up on low): fireball,
smoke, sparks and junk flying and raining down as before; ragdolls from pooled kits look right (shirt/pants/skin swap,
broken and torn-off limbs, dogs); the trick popup renders the same (`…` marker, `×N`, two lines).

## How it was measured
- Profiler and scenario from FIX-HITCH (`--spikeProf --crashTest`, downtown, 8 cars, `--quality=high`, 1600x900, 40 s).
- New in the summary: `SIM (work - render)` percentiles = CPU work of a frame without the render call. The owner was
  playing *Ride* and *Sea of Thieves* on the same PC during most runs, so `R.*` (GPU-bound render) swung from 4 to
  15 ms in frames with no physics at all. SIM is the A/B metric for what this branch changes; frame gap is reported too.
  The summary also prints the debris stats (bodies created/reused, flyers, rubble, kicks skipped, fell-out pieces).
- base = current `main` (336fc93) built with the same profiler (`scratch/buildbase.mjs`), new = this branch. Runs are
  interleaved base/new (`scratch/ab.sh <tag> <pairs>`, summary `node scratch/summ.mjs scratch/ab_<tag>_*.txt`).
  `scratch/` is git-ignored: the scripts are in my worktree (`C:\Git\wreck-wt\hitch2\scratch`).
- Node micro-benchmarks with the real modules (bundled by `scratch/bench_rag.build.mjs`): `scratch/bench_rapier.mjs`,
  `bench_pool*.mjs`, `bench_rag*.src.mjs`, `bench_dis*.mjs`.
- New `--sleepStats` columns: awake debris speed / age histograms, height range, disabled-body count.
- New profiler labels: `blood.hit`, `blood.spawnRag`, `blood.freeze`, `blood.bake`, `U.hud`, `U.hudState`,
  `ui.trickNames`, `ui.message`.

```
node build.mjs
npx electron . --quick=race --track=downtown --autodrive --crashTest --spikeProf --quality=high --width=1600 --height=900 --exitAfter=40 --timeout=110
#   add --sleepStats for the debris histograms, --propScan for [debris] lines every 10 s and fell-out logs
npx electron . --quick=stunt --stunt=longjump --autodrive --spikeProf --quality=high --exitAfter=30 --timeout=80   # newProgFrames=0
npx electron . --quick=race --track=downtown --bloodPose --quality=low --shots=2.8,4.2 --shotPrefix=scratch/bp --exitAfter=6 --timeout=80
```

## Causes found (evidence) and fixes
### 1. Debris physics (the big one)
Evidence (`--sleepStats` with the new speed/height histogram, base kick logic):
- After a barrel chain or a car explosion **~300 of the 420 debris bodies flew at 10-130 m/s for 8-20 s, up to
  y = 700 m**. Every explosion of a chain within 12 m added another kick (Δv up to 24 m/s for barrels, 41 m/s for car
  explosions) on top of the spawn velocity. They were out of view and awake the whole time; the pool sat at 400+ live
  pieces in **1100-1300 of ~2000 frames** of every base run.
- Removing a Rapier body costs 25-110 µs, creating one ~30 µs (node bench in a world with 1100 sleeping props and a
  trimesh ground). A 14-piece break into a full pool removed 14 bodies (retire oldest) and created 14.
- A 430-piece chain still cost Rapier 6-7 ms per step (contended), 2-3 steps per frame for about a second (catch-up
  spiral); 420 landing/sliding boxes cost ~5 ms per step uncontended, 420 flying ~3 ms.

Fixes (`src/world/debris.js`):
- **Speed caps**: 32 m/s after a blast kick, 40 m/s at spawn. Junk still goes up to ~40 m and rains down for a few
  seconds; nothing goes to 700 m any more.
- **Kick once per chain burst**: a piece kicked by one explosion is not kicked again for 0.35 s (in one run 7700 kicks
  were skipped against 800 applied). Positions for the radius test come from the per-frame cache (no `translation()`
  call per live piece per explosion).
- **Pooled bodies**: a box slot keeps its body; freeing = `setEnabled(false)` (~1 µs), spawning = move/resize/re-mass +
  `setEnabled(true)` (~16 µs). Bodies created per run: 260 (once), reused ~800.
- **Settle as soon as it stops**: a piece that Rapier put to sleep, or that moved < 0.3 m/s and turned < 1.2 rad/s for
  0.3 s (and is ≥ 1.2 s old), becomes static rubble right away instead of staying a body for its 8-12 s lifetime.
  The test uses the frame-to-frame motion (no extra WASM calls). A resting piece looks exactly like rubble.
- **Flyers**: a piece thrown up faster than 6 m/s (explosion junk) flies as a *flyer* (JS-integrated: gravity, drag,
  spin; no Rapier body). One static raycast along the throw makes it bounce off the first wall it would hit, one at the
  predicted landing spot gives the ground. At the ground impact (lowest corner touches) the impact is resolved in JS and
  a pooled **body takes over on the ground** for the bounce/slide/tumble, so the landing is real physics. A body kicked
  hard into the air by a later blast becomes a flyer for its flight. Pieces knocked along the ground (a car smashing a
  crate, up < 6 m/s) are bodies from the start, exactly as before. Without a free body a flyer bounces once or twice in
  JS and lays down flat as rubble. Body cap 140/260/420 → 110/190/260, flyer slots 160/320/480 (more flying pieces in
  total than before). Flyers only skip collisions with props and other debris in the air.
- **Rubble re-flown by a blast**: at most 24 per blast, the nearest ones, only within 80 % of the radius (it used to be
  "as many as the pool has room for"), launched with the same kick as a velocity so they fly as flyers.

`src/world/props.js` (2 small edits): the FIX-HITCH break budget (7 units per step) is now also shared by all steps of
one rendered frame. A late frame runs 2-5 catch-up steps, and each used to get the full budget, so the chain broke 3-5x
as much in exactly the frames that were already late.

### 2. Blood: blast victims and ragdoll churn
Evidence: `h:explosion@blood/BloodSystem` up to 4.7-10.5 ms in one frame (base), `blood.freeze` up to 4.4 ms. In node:
`new Ragdoll` 1.1 ms (11 bodies + 11 colliders + 10 joints + motors + 11 meshes), `dispose` 0.43 ms (11 body removals),
dog 0.72 / 0.25 ms. Freezing the oldest ragdoll (cap 12) happens exactly when a blast launches several walkers.

Fixes:
- `src/blood/BloodSystem.js`: walkers hit by a blast are queued and launched **2 per rendered frame** (identity-checked
  at launch: slots are recycled; the kick is computed from the walker's position at launch, same formula). The corpse
  bake (11 geometry clones + merge + ground ray) is **deferred**: `_freeze` disables the bodies immediately and
  `update()` bakes 1 corpse per frame (2 if more than 6 wait).
- `src/ragdoll/Ragdoll.js`, `src/blood/dog.js`: **kit pools** per physics world (dogs per breed). Dispose disables the
  11 (7) bodies and keeps bodies, colliders, joints and meshes; the next `new Ragdoll` moves/re-enables them, re-creates
  joints that were torn off, resets broken limbs' limits (motors are reset by `_setMuscles`), re-skins the meshes
  (`retargetCharacterParts` swaps the shared baked geometry). Transparent to every caller (Car.js ejection, stunts,
  blood, Mode). A disposed instance no longer points at the kit: `pelvis/torso/head` become inert stubs (last pose, zero
  velocity, no-op setters), `parts/bodies/colliders/joints` are empty. Fresh-vs-pooled trajectories were compared in
  node with a seeded RNG: the pooled kit diverges no more than a fresh ragdoll in a world with a different history (no
  warm-start artefacts). Pooled: create 0.32 ms, first step 0.58 ms (was 1.38), dispose 0.055 ms.
- Kits are pre-built behind the loading screen: `BloodSystem` builds rags+4 person kits and 5 dog kits (~35 ms),
  `Game._prewarm` tops the pool up to 4 for modes without blood (one line).

### 3. Trick popup and HUD reflows (`src/ui/hud.js`)
- The trick names / points are built from re-used span and text nodes (`replaceChildren`, which restarts the slide-in
  animation exactly like the old `innerHTML` rebuild did) instead of parsing HTML per trick. The combo timer bar uses
  `transform: scaleX` instead of `width`.
- `void el.offsetWidth` (forced synchronous style + layout of the whole document) was used to restart the damage flash
  and the position / lap / best-lap / score bump animations, i.e. in exactly the crash frames, often right after the
  trick popup or a message had changed the DOM. Now the class comes off in this frame and goes back on in the next one
  (`_restartAnim`), so the animation starts ~16 ms later and nothing is forced. The 13-17 ms `U.ui` frames seen in
  some runs are gone.

### 4. Last mid-event shader compiles (`src/render/prewarm.js`)
Stunt long jump: the launch-arc dots (instanced `MeshBasicMaterial{fog:false, toneMapped:false}`, first aim phase, a
15 ms frame) and the landing flag cloth (`MeshStandardMaterial` DoubleSide with a shadow, first scored attempt, an
**83 ms** frame) compiled mid-event. Prewarm now includes throwaway objects with those material settings (kept alive so
three.js does not release the program before the mode creates its own). Stunt run: `newProgFrames` 2 → 0, max frame
93.5 → 22.3 ms.

## Files
In scope:
- `src/world/debris.js` (most of the work; contract unchanged: `spawn`, `spawnBox`, `blast`, `count`, `postStep`;
  new `flyCount`; `count` = pieces with a physics body).
- `src/blood/BloodSystem.js` (CRLF kept), `src/blood/dog.js`, `src/ragdoll/Ragdoll.js`, `src/ragdoll/character.js`
  (`retargetCharacterParts`, cached shirt hex).
- `src/ui/hud.js` (trick popup, `_restartAnim`, combo bar).
- `src/render/prewarm.js` (`lazyMaterialExtras`).
- `src/world/props.js`: per-frame break budget (~10 lines in `fixedUpdate` / `update`).

Shared files, minimal:
- `src/game/Game.js`: import + one line `Ragdoll.prewarmPool(ctx, 4)` in `_prewarm`.
- `src/game/spikeprof.js` (test tooling): SIM metric, blood/UI labels, debris stats, `--sleepStats` histograms.

Not touched: Car.js, CarModel.js, tuning.js, DerbyMode.js, arena.js, src/modes/stunts/*, loop.js, physics.js.

## Remaining
- **Render while the PC is shared.** With Ride + Sea of Thieves running, `R.total` swings 4 → 15 ms in frames without
  any physics (LoAF: `block≈0`, long `render`), which alone makes 25-33 ms frames. Nothing in the code to fix; the
  p99 ≤ 22 ms target can only be checked on a quiet machine (round 3 below was the quietest window I got).
- **Rapier baseline.** With no debris a step costs ~1.5-2 ms quiet / ~3 ms contended (8 CCD cars, ~1150 sleeping props,
  live ragdolls). A flying ragdoll costs ~0.3 ms per step (node: 12 flying ragdolls = 4 ms/step), mostly joint motors
  + 3 CCD parts + self-contacts between limbs. Ideas (look trade-offs, not done): CCD on the torso only, limbs not
  colliding with other ragdoll limbs, fewer motor axes while tumbling.
- **Flyers** skip prop collisions in the air and bounce only off the first wall found along the throw (plus a second
  check from the apex); a piece that still ends up inside a building is dropped there (out of sight). In the 40 s
  crash test ~930 pieces fly as flyers and ~880 get a body on landing.
- **Debris falling through the world (pre-existing).** The base build loses ~41 physical pieces per crash-test run
  below y = -60 (thin boxes without CCD squeezed through curbs/walls). Flyers that ended inside a building were the new
  source of this (fixed: 0 in the boom dev scene); physical pieces spawned against walls still do it occasionally.
  `--propScan` logs the first 12 with their spawn data (`[debris] fell out: ...`).
- **Car.js (FIX-DERBY's file), for the lead:** `car.eject` is still ~1-2.4 ms (the ragdoll part is now ~0.3 ms; the
  rest is `_shatter('front')` and the `driver:ejected` handlers ~0.5-1.4 ms), `car.detach` up to 3.5 ms in a frame
  when 9 parts come off at once, and one 18 ms `car.dent` frame was seen in a base run.
- **Game._warmPhysics (lead):** its `countAwake` counts disabled bodies (the ragdoll kits) as awake, so the log now says
  `awake 219 -> 259` instead of `8 -> 48`. Harmless (both builds run the full 60 steps) but misleading; filter with
  `b.isEnabled()`.
- Multiplayer: debris, flyers and ragdolls are local cosmetics; kill / break sync is unchanged. Not re-tested online.
