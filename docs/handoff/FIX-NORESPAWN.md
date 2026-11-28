# FIX-NORESPAWN handoff — the world remembers (+ stuck/overlapping props)

Branch `fix/norespawn`. Product owner (play test): *"personer och objekt ska inte respawnas"* (people and objects must
not respawn) and earlier *"det ska alltid finnas folk och hundar"* (there must always be people and dogs). Extra task
mid-way: *"weird packages that make you get stuck; several objects stuck inside each other — move them apart without a
physics explosion"*.

## What was respawning, and why
| Thing | Cause (before) |
|---|---|
| Sidewalk people/dogs | `walkers.kill(w)` set `suppressUntil = T + 60` on the slot: the same person was back after 60 s (`_release` re-armed fled ones after 45 s). |
| Road-crossing people | An endless stream: every crossing spawned a fresh deterministic group every 3–9 s forever, and when a crossing left the 130 m camera range and came back `nextK` was reset ~30 s into the past, so groups you had killed were spawned again at the same spot. |
| Corpses | Faded/sank after `CORPSE_LIFE = 80 s` and were capped at 16 / 10 / 6 (oldest removed, even right in front of you). |
| Blood | Hit spots lived 30–40 s, the corpse pool was an FX decal living 60–75 s. |
| Smashed props | Their debris faded after 8–12 s and despawned beyond 220 m, so a smashed bus stop was "gone" by the next lap. |
| Multiplayer | Walkers/props are deterministic per peer, so a person killed (or a prop smashed) on peer A was still walking (standing) on peer B. |

Knocked-over props already stayed where they landed (nothing resets them); that is unchanged. Bowling pins in the stunt
event are their own bodies (not PropSystem) and still reset per attempt.

## What changed
### People and dogs (`src/blood/walkers.js`)
- **Persistent roster**: every individual has a stable id, identical on every peer: sidewalk strollers `2*i` (dog
  walker's owner `2*i+1`; slot `i` depends only on `(seed, i)`, so lower quality = subset of the same people) and a
  **fixed seeded population per crossing** `100000 + 64*crossing + j`. Crosswalks get 4–6 groups, jaywalk spots 2–3
  groups of 1–3 people/dogs. They **shuttle back and forth**: wait at the curb (1.5–7.5 s at crosswalks, 5–15 s at
  jaywalk spots; waiting people face the road and cheer passing cars), cross together, wait, cross back. Position is an
  analytic function of the shared clock `T` (kinematic while on schedule), so every peer sees them at the same spot.
- Only entries near the camera are instantiated (pool/caps unchanged: 84 / 56 / 30 alive). A killed entry is `dead`
  for the rest of the event and is **never instantiated again** (`deadSpawnViolations` counter must stay 0).
- People who fled/panicked return to their schedule 20 s later, out of sight (alive, not a respawn).
- BLOOD MODE off: a knocked-down person who gets back up is relinked to the same roster entry (no population loss).

### Corpses, blood (`src/blood/BloodSystem.js`, new `src/blood/decals.js`)
- **No time fade.** Caps 120 / 80 / 48 (high / medium / low) as a *soft* cap: only a corpse > 60 m away **and outside
  the camera frustum** is evicted (farthest first); only above the hard cap (1.3x) the farthest one goes regardless.
  Corpses stay 1 merged draw each, hidden beyond 170 m, frustum-culled by three.
- A ragdoll frozen before it came to rest (pool full / > 14 s / far) is **dropped onto the ground** (raycast; torn-off
  limbs individually), so nothing floats. Bodies that sank in the harbour/sea leave no corpse.
- **Persistent blood splats**: `BloodDecals`, one instanced draw (cap 360 / 240 / 140), procedural splat texture,
  oriented to the ground normal, glossy, recycles the oldest splat far from the camera when full. Corpse pools, hits,
  dismemberments and squishes leave splats.
- Every corpse with blood is a **permanent bloody-tyre source**; hit spots live 150 s (was 40), impacts 90 s.
- **Kill sync**: replicator events `blood:kill {e, i, p, v, c, s}` (sent by whoever saw the kill, union semantics,
  already-dead ids ignored) and every 15 s a full `blood:dead {e, l}` list (covers peers that missed a message). A
  receiving peer launches its live copy of that person as a ragdoll, or spawns the ragdoll at the sent position. `e` is
  the event key (seed + track hash) so stale/foreign messages are ignored; the menu attract race never sends/receives.

### Props (`src/world/props.js`)
- **Smashed stays smashed on every peer**: `prop:brk {e, l:[prop index...]}` (batched per step; indices are the
  deterministic placement order; key = seed:track:propCount). Online real events only (not attract, not stunt).
- **Placement without overlaps** (owner's "packages stuck inside each other"):
  - oriented footprint test (OBB / circle SAT + height range, 3 cm tolerance for fence joints) against other props
    instead of the old 0.85x bounding-circle test;
  - at `finalize`, every prop is tested against every **static cuboid collider** (barriers, buildings, walls, arena
    ramps) with `collider.contactShape` (scene queries don't work before the first physics step, so candidates come from
    our own 8 m grid); an overlapping prop is nudged out by the minimum translation (horizontal, ≤ 0.8 m, re-checked
    against statics and props, re-grounded on the trimesh) or dropped. Deterministic → every peer does the same.
- **Runtime safety net** (gentle, no impulse explosions): props pressed into each other or into a wall by > 6 cm are
  moved apart kinematically (≤ 5 cm per 2 steps, bounded round-robin over awake props), and right after the physics step
  a sudden depenetration kick on such a prop is clamped to 2.5 m/s (real car smacks and blasts are exempt).
  Post-step hook: `DebrisSystem.postStep` (runs after `mode.postPhysics` every fixed step).
- **Cars never get pinned by light props** — root cause found: light props have dominance -1 so the solver can't push
  the car, but the car body has **CCD enabled** (Car.js) and Rapier's CCD clamps the car's motion against the prop every
  step regardless of dominance. A car shoving a cone/newsbox it can't push out of the way (wedged against a wall, a
  cluster, or a cone already knocked into the road whose `popped` flag never re-armed) crawled at walking pace with its
  velocity still reading 60–110 km/h. Measured on suburbs, 12 cars, 60 s: **longest crawl 651 steps (10.8 s)** before,
  **0–5 steps** after. Fixes, all in props.js:
  1. a fast smack (> 8 m/s) kicks the light prop clear (1.1x car velocity + sideways away from the car's centre + hop)
     and makes it car-transparent for 0.25 s;
  2. `popped` re-arms 0.5 s after a smack / when the prop sleeps (Car.js only calls `carHit` for `!popped` props);
  3. a CCD-stall detector per local car (moved < 45 % of velocity·dt for 2 steps with a light prop inside its body box)
     makes those props car-transparent for 0.6 s.
  The "packages" in the owner's screenshot are most likely **newsboxes** (yellow box, red top, blue glass window, dark
  post — light 22 kg props on downtown/boardwalk sidewalks) wedged against the barrier: exactly this CCD case.

### Debris (`src/world/debris.js`)
- Box debris (all prop pieces) simulates for its 8–12 s life, then **settles into static rubble** instead of fading:
  no physics body, its own instanced mesh (+1 draw, + shadow draw on high only), caps 4000 / 2500 / 1500, uploaded per
  changed instance only. When full, the oldest piece > 80 m from the camera is recycled. An explosion kicks nearby rubble
  back into flying debris. No more despawn at 220 m. Car-part debris (`spawn()`, Car.js) is unchanged.

## Evidence
- **Kill persistence** (downtown, 12 cars, 2 laps, `--bloodStats`): `LAP 2: corpses=19 byLapKilled={"1":10,"2":9}
  dead=19 aliveRoster=163/182 deadSpawnViolations=0 decals=51` — every corpse of lap 1 is still there at the end of lap 2,
  no dead id was ever instantiated again. `--bloodRevisit=2` parks a camera on the oldest lap-1 corpse once lap 2 starts:
  `REVISIT corpse id=100069 killed on lap 1 at t=20.6s, now lap 2 t=75.3s (age 55 s)` — screenshot shows it lying on the
  sidewalk in its blood pool (scratch/rv_78.png in my worktree; re-run the command below to reproduce).
  Lap-2 screenshots also show `SPEED BUMP` on lap-1 corpses and knocked cones still lying in the road.
- **Multiplayer** (`--host` + `--join=<code>`, downtown, 2 runs): kills on either peer show up as `REMOTE KILL id=…`
  on the other (10 / 9 per peer). The periodic sorted dead-id lists are identical at every matching snapshot, e.g. both
  peers: `80,81,82,138,100069,100072,100192,100256,100320,100321,100385,100388,100389,100390,100448,100451`; run 1 ended
  with the same `dead=27 corpses=27 roster=150/177` on both peers. Props: host broke 21 itself + received 7 = 28 broken,
  joiner broke 9 itself + received 21 = 30 broken at the same ~60 s mark (remaining difference = messages in flight);
  run 1 ended at 69 vs 70.
- **Placement scan** (`--dev=world --reload=1 --propScan`, all 5 track builds; the stunt stadium has no props):

  | track | old placement (`--propsOldPlace`): prop-prop / prop-static overlaps (worst depth) | new: nudged / dropped → post-check |
  |---|---|---|
  | downtown | 10 (0.35 m) / 8 (0.42 m) | 8 / 0 → **0 / 0** |
  | suburbs | 14 (0.19 m) / 10 (**1.47 m**, explosive barrels inside a wall) | 8 / 2 → **0 / 0** |
  | docks | 11 (0.17 m) / 18 (0.77 m) | 13 / 5 → **0 / 0** |
  | scrapbowl | 6 (0.29 m) / 0 | 0 / 0 → **0 / 0** |
  | boardwalk | 12 (0.28 m) / 8 (**2.21 m**) | 4 / 4 → **0 / 0** |

  Typical old offenders: rows of explosive barrels / propane at corners sunk 0.3–1.5 m into barrier walls, junk cars in
  runoff lots 0.2–0.4 m into walls, crate+pallets, busstop+planter, trash+pallets.
- **Regression**: 0 console errors in race (downtown, suburbs, boardwalk), `--bloodMode=0` (2 hits, 0 dead, roster
  intact: people get back up), `--bloodTest=2`, derby (scrapbowl), stunt (bowling), 2-peer MP, leak loop
  (`--dev=world --eventLoop=8 --eventSecs=7 --autodrive`: idle geometries flat at 105 from event 4 to 7).

## Performance
Measured while other agents' game instances were running (absolute fps is noisy; a high-quality 20-car run dropped to
~10 fps for everyone at one point — machine load, not this branch).
- Blood: frame 0.09–0.19 ms, fixed 0.02–0.05 ms per frame at 60 fps (low, 12 cars) — same order as before
  (BLOOD.md: 0.10 + 0.02 ms). Crowd build 30 ms (one-off).
- Prop safety nets (separation + stall detector): 0.06 ms per fixed step (suburbs, 12 cars, ~45 awake props).
- Placement fix at track build: 1–19 ms.
- Draws: corpses 1 each (only within 170 m and in view), blood splats +1, rubble +1 (+1 shadow on high).
- Rubble: `--propScan` logs `[debris] live=.. rubble=../cap settled=.. recycled=..` every 10 s (downtown densest barrel
  cluster detonated: 48 props broken, 112 pieces settled as rubble ~17 s later, 85 still settling).
- low quality 12 cars: avgFps 58.3–59.3, p99 26–30 ms (vsync 60).

## How to test
```
node build.mjs
# kills persist + revisit cam (lap-1 corpse shown at the start of lap 2), per-lap log
npx electron . --quick=race --track=downtown --autodrive --ai=11 --laps=3 --quality=low --width=960 --height=540 --bloodStats --bloodRevisit=2 --exitAfter=96 --shots=70,74,78,82,86 --shotPrefix=scratch/rv --timeout=140
#   look for: [blood] LAP n: corpses=.. byLapKilled=.. deadSpawnViolations=0 ; [blood] REVISIT ... ; [blood] dead ids: ...
# placement scan (new vs old), all tracks; --propScan=v lists every overlap
npx electron . --dev=world --reload=1 --propScan --exitAfter=4 --timeout=110
npx electron . --dev=world --reload=1 --propScan --propsOldPlace --exitAfter=4 --timeout=110
# car stall A/B ([props] runtime ... crawlRuns / crawlMax in steps)
npx electron . --quick=race --track=suburbs --autodrive --ai=11 --quality=low --propScan --exitAfter=62 --timeout=110
npx electron . --quick=race --track=suburbs --autodrive --ai=11 --quality=low --propScan --propsNoUnpin --exitAfter=62 --timeout=110
# multiplayer: host prints "[net] ROOM <code>", join with that code (not 'lan' if other agents test MP)
npx electron . --instance=1 --host --autostart=14 --autoevent=race:downtown --laps=2 --autodrive --quality=low --bloodStats --propScan --timeout=120
npx electron . --instance=2 --join=<code> --autodrive --quality=low --bloodStats --propScan --timeout=112
#   both print the same "[blood] dead ids: ..." and similar "[props] runtime: broken=.."; "REMOTE KILL" lines
```
New flags: `--bloodRevisit=<lap>`, `--propScan[=v]`, `--propsOldPlace`, `--propsNoUnpin` (A/B only).

## Known issues / notes
- Prop **positions** after a knock are not synced (only breaks): a cone knocked on peer A lies where A's physics put it,
  B's copy lies where B's simulation of the same hit put it (usually close). Sync would need a 'settled transform'
  message per knocked prop.
- Remote kill positions: B launches its own copy from where B had that person (or from the sent position if it was not
  instantiated), so the corpse can lie a few metres from where it lies on A. Gore detail (which limbs) is per peer.
- A remote kill is applied only when the receiving peer also has BLOOD MODE on (with it off, people never die there).
- Corpse eviction happens only above 120 / 80 / 48; a very long, very bloody event can still evict far-away lap-1
  corpses (never visible ones below the hard cap).
- FX's own blood decals/tread ribbons still fade (FX scope); the persistent layer is ours.
- `--bloodTest` still spawns endless free-form test crossers (debug tool, no roster ids, not synced).
- Population thinning is real: on downtown high the roster is ~380 individuals; a 3-lap 20-car race kills ~30–60.
- The crowd near crosswalks is now a stable group shuttling back and forth rather than an endless stream; fewer people
  pile up on the far sidewalk, hit rates are similar (21 hits on lap 1 of a 12-car downtown race).

## Files touched
- `src/blood/walkers.js`, `src/blood/BloodSystem.js`, `src/blood/decals.js` (new)
- `src/world/props.js`, `src/world/debris.js`
- nothing outside the assigned scope (no Car.js, no src/net, no Mode.js changes).

## Requests to other modules
- **VEHICLE (Car.js)**: the car body's CCD clamps against light (dominance -1) props. props.js now works around it
  (kick + temporary car-transparency + stall detector), but the clean fix is in Car.js: keep CCD for statics/heavy props
  and skip light props — e.g. `setSoftCcdPrediction` instead of full CCD, or a physics-hooks contact filter. In a node
  Rapier repro, a 1300 kg CCD car at 20 m/s moved ~2.5 m/s through three 22 kg dominance -1 boxes; with soft CCD 0.5 it
  kept full speed.
- **FX**: optional `fx.bloodPool/blood` lifetime parameter, so FX decals could also persist; not needed any more.
- **NET**: none — uses `replicator.sendEvent/onEvent` ('blood:kill', 'blood:dead', 'prop:brk').
