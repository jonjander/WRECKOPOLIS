# BLOOD MODE handoff (`src/blood/*`)

Branch `polish/blood`. Product-owner order: people and dogs on the tracks that walk the sidewalks and cross the road;
hitting them breaks arms/legs, the next hit rips limbs off; bloody tyre tracks. **ON by default** (`settings.bloodMode`).
Tone: 90s arcade cartoon gore (big red blobs, cartoon stars, flying heads, goofy dogs with tongues out), never realistic.

> **Update (FIX-NORESPAWN, see `FIX-NORESPAWN.md`)**: the crowd is now a persistent roster (stable ids; crossings have a
> fixed seeded population that shuttles back and forth instead of an endless stream), killed people/dogs never come back,
> corpses never fade (soft cap 120/80/48, evicting only far + out-of-view ones), blood splats persist (`decals.js`) and
> kills are synced to every peer. Where the text below says otherwise (crossing schedule, 80 s corpse sink, 16 corpses),
> FIX-NORESPAWN.md wins.

## What was built
| File | What |
|---|---|
| `src/blood/BloodSystem.js` | Orchestrator, created lazily by `Mode` on circuit tracks (race, cup races, attract). Hit tests, ragdoll pool, gore, corpses, blood spots, bloody tyres, scoring, audio, events, debug hooks. |
| `src/blood/walkers.js` | `WalkerCrowd`: the living street crowd. Kinematic, **3D**, instanced: one `InstancedMesh` per (person look, body part) and per (dog breed, part). Spawning, behaviour (walk / stand / cheer / alarm / run / dive / lie / get up), animation, leashes. |
| `src/blood/dog.js` | Low-poly cartoon dog geometry (5 breeds: mutt, dalmatian, golden, corgi, black lab; collar, floppy ears, pink tongue) and `DogRagdoll` (7 Rapier bodies: torso, head, 4 legs, tail) with the same surface as `Ragdoll`. |
| `src/ragdoll/Ragdoll.js` | **Additive only** (end of class): `breakLimb(name, bend)` and `detachLimb(name)`. |
| `src/fx/FX.js` | Additive API: `fx.bloodyTyre(car, wheel, meters)`, `fx.bloodPool(pos, scale)`, `fx.bloodSpurt(pos, dir, amount)`; a second `Skidmarks` ribbon pool for red tread marks (lazy, slower fade); `BLOOD_POOL` decal preset. |
| `src/audio/synth.js` | New one-shots: `splat`, `bonecrack`, `yelp` (dog). |
| `src/modes/Mode.js` | `_bloodFrame(dt)` in `update`, `blood.fixedUpdate(dt)` at the end of `postPhysics`, `blood.dispose()` before the track. |
| `src/core/settings.js` / `src/ui/screens.js` | `bloodMode: true` default; Options toggle **BLOOD MODE** (above GORE). |

### The crowd (always on circuits — it replaces the 2D sprite pedestrians that ART removes from `life.js`)
- People reuse `createCharacterParts()` from `src/ragdoll/character.js`: exactly the driver/ragdoll look, so a person that
  is hit turns into an identical `Ragdoll`. 6 fixed looks (mullet, 80s dudette x2, baldy, backwards cap, punk; varied skin
  and bright shirts). The looks are **not** seeded, so the baked part geometries are shared across all events (no cache growth).
- **Sidewalk walkers**: `track length / 7 m` on high (both sides). 30% stand around facing the road (some with hands on hips)
  and **cheer** (arms up) when cars blast past. 16% are dogs; 55% of those are **walked on a leash** by an owner (one
  `LineSegments` draw for all leashes). Positions are analytic functions of the shared clock, so peers see the same people.
- **Road crossings** (BLOOD MODE only): at the crosswalks (`track.crossings` when WORLD provides it, else `track._crossings`
  from decor.js) plus seeded jaywalking spots on straights every 60–130 m (none within 70 m of the start line, none on
  jumps). Each spot has a deterministic schedule (period 3–5.5 s crosswalk / 5–9 s jaywalk), 1–3 walkers per slot,
  26% dogs, some joggers. A walker spawned mid-crossing is placed where the schedule says it should be.
- Only walkers within 130 m of the camera exist (max 84 high / 56 medium / 30 low). Walkers are kept inside the barrier
  line and follow the road / curb height.
- **Reactions**: a fast car heading at them (<1.7 s to impact, <4.2 m lateral) → they look up at it (alarm), then dive
  sideways or sprint away screaming. Reaction delay depends on alertness: some react far too late; ~18% of people have
  their walkman on and never notice (comedy). Dogs zig-zag. A hit or an explosion makes everyone within ~30 m panic.

### Hit → break → dismember
- Car vs walker: oriented-box overlap test against every car (cached inverse rotation per step), no physics bodies for the
  living crowd. Under 3.5 m/s a car just shoves people aside. Walkers never stop or stall a car.
- On a hit the walker becomes a ragdoll at its pose (pool: 12 high / 9 medium / 6 low; the oldest/resting one is frozen
  when full), launched with the car's momentum (glancing hits throw sideways, always an up kick, head-over-heels tumble).
  Ragdolls ignore car collisions for 0.45 s and are light (`hard = 0.03` damage on the car side).
- **BLOOD MODE on, first hit**: 1–4 limbs break depending on speed (knees bend forwards, elbows backwards, no muscle tone:
  `Ragdoll.breakLimb`). Over ~112 km/h a limb (or the head) comes off right away.
- **Next hit** on the same body (any car, rel. speed > 6 m/s, proximity test): 1–2 limbs come off (`detachLimb` removes the
  joint, the part keeps simulating as its own body with an upper limb taking its forearm along), preferring broken limbs.
  Heads go on the 3rd hit or randomly on hard ones. Each tear spurts blood from the limb end and from the stump for ~2 s.
- Dogs: yelp, floppy, legs/tail/head detach on hard hits.
- **BLOOD MODE off**: walkers still get bowled over as intact ragdolls (dust + cartoon stars, no blood even on their
  ragdoll impacts: `rd.noBlood` is honoured by FX), no crossings, no breaking. Once they come to rest they get back up
  (cartoon stars), and stagger off as walkers again instead of leaving corpses.
- **Explosions** (USER HARD REQUIREMENT: shockwaves throw ragdolls): walkers within 0.8 x radius become flying ragdolls
  (radial push with sqrt falloff + up kick, max 5 per blast), live ragdolls get thrown again (and may lose a limb near
  the centre), everyone within 2.2 x radius panics. Tricks `HUMAN CANNONBALL` / `FLYING FIDO` for the car credited with
  the blast.
- `settings.gore` off (blood mode on): breaking/detaching still happens, but `fx.blood*` shows dust/stars, no tread marks/pools.
- Resting (>1.2 s still) or old (>14 s) or far ragdolls are frozen into static corpse meshes (the ragdoll's own meshes are
  re-parented: zero new GPU resources), capped (16 high), hidden beyond 140 m, sink into the road after 80 s. Cars driving
  over a corpse squish it flatter (`SPEED BUMP`).

### Bloody tyres
`BloodSystem` keeps up to 64 blood "spots" (hit points, landing impacts, dismemberments, corpses). Every 2nd step each
car's wheels are tested against nearby spots; a wheel inside one gets `fx.bloodyTyre(car, i, 40–60 m)`. FX prints dark
red tread ribbons for that distance (alpha fades with the remaining metres), also when rolling straight, on any surface
except water. Separate ribbon pool (60% of the skid pool size), fades after 35 s over 25 s. Corpses leave 60–75 s pools.

### Scoring (THPS tricks, local cars only, via `mode.scoring.award`; each also gives +2% nitro on top of the trick nitro)
`ROADKILL`, `JAYWALKER JUSTICE` (jaywalker on the road), `RIGHT OF WAY` (crosswalk), `SIDEWALK SURFER` (on the sidewalk),
`DOG GONE` / `HOT DOG` (>108 km/h), `HOME RUN` (>119 km/h), `TWO FOR ONE` / `STRIKE!` (2nd / 3rd victim within 1.6 s),
`LIMB-O` (limb off), `HEADS UP!` (head off), `SPEED BUMP` (corpse). Blood mode off: `PEDESTRIAN BOWLING` / `FETCH!`.

### Events (bus)
- `gore:hit` `{car, victim (Ragdoll|DogRagdoll), kind: 'person'|'dog', severity (m/s), position}`
- `gore:dismember` `{car|null, victim, kind, part, position}`
- Person ragdolls keep emitting `ragdoll:impact`, so the existing FX (blood, teeth) and AUDIO (thud, oof) react.

## Flags / how to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --quick=race --track=downtown --autodrive --ai=19 --stats --exitAfter=40 --timeout=90
  --bloodStats      [blood] timing + counters every 3 s (also printed with --stats), and one line per hit
  --bloodTest[=k]   send a group (3 people + 1 dog) across the road ~45 m ahead of the local car every 3.2/k s
  --bloodCam        follow-cam on each fresh victim for 3 s (screenshots)
  --bloodPose       during the countdown: a broken person + dalmatian in front of the car, dismembered at 3.3 s, close cam
  --bloodMode=0     force blood mode off for this run (settings are untouched)
  --noBlood         no crowd at all (A/B performance)
```

## Performance
Measured on this machine (other agents' game instances were running too, so absolute fps is noisy). High quality, 20 cars.

| Run (40 s, `--autodrive --ai=19 --stats`) | avg fps (vsync) | p99 frame | hits / dismemberments | blood CPU per frame + per step |
|---|---|---|---|---|
| downtown | 58.7 | 17.2 ms | 10 / 1 | 0.10 ms + 0.02 ms |
| suburbs | 58.7 | 17.0 ms | 15 / 27 | 0.11 ms + 0.04 ms |
| docks | 58.8 | 17.1 ms | 13 / 8 | 0.11 ms + 0.04 ms |
| boardwalk | 58.6 | 17.0 ms | 15 / 15 | 0.09 ms + 0.01 ms |
| boardwalk `--bloodTest` (24 s, 24 hits, 7–9 live ragdolls) | 57.4 | 17.2 ms | 24 / 26 | 0.16 ms + 0.15–0.2 ms |

- Low quality, suburbs, 20 cars: 58.9 avg fps / p99 25 ms with blood (max 30 walkers, 95 sidewalk walkers per lap).
  NOTE: from 09:27 a separate `Wreckopolis.exe` (release build, started by someone else) was running on the same GPU;
  some later runs dropped to ~8 fps with or without blood (`--noBlood` control runs too). Ignore those; the table above
  was measured before it started.
- Uncapped (`--no-vsync`, downtown): blood ~270–296 fps (p99 6.7–7.5 ms) vs `--noBlood` ~410 fps. The crowd costs about
  50 instanced draws + ~30 shadow draws (heads/arms/tails cast no shadow), +1 leash draw, +1 per corpse (merged on freeze),
  + gore ragdolls (11 draws, limb shadows off). Typical scene 450–650 draws, worst pile-up seen ~1100 (budget 1500).
- Ragdoll spawn on a hit: 0.3–2.5 ms (Rapier bodies + joints). Crowd build per event: 2–28 ms.
- No per-frame allocations in the crowd update/render paths (pooled walkers, cached matrices, typed arrays); Rapier's
  `translation()` calls in ragdoll stepping allocate like the existing Ragdoll code does.
- **Leak test** (`--dev=world --eventLoop=8 --eventSecs=7 --autodrive`): physics bodies return to 0 after every unload,
  textures plateau at 63–65, idle geometries grow 96 → 123 → 134 → 161 → 181 → 187 → 195 → 205: that is the existing,
  bounded character bake cache (`character.js _baked`, driver looks per event, see POLISH-ART) plus the dog breeds as they
  first appear. The crowd's person looks are fixed (not seeded) so they never add new bakes after the first event.
  Corpse geometries are disposed with the corpse / on unload.
- Regression: 0 console errors on all four circuits, derby (no crowd), stunt (no crowd), `--uiTest` (fails=0),
  `src/net/test/multi.ps1 -Count 3` (ALL PASS; all three peers built the identical crowd plan: same crossings and walkers).

## Open issues / ideas
- Corpses are 11 draws each (no shadows), capped and distance-hidden; merging them into one geometry would cut that further.
- Walkers' reactions use the local car states, so two peers can see a different person dive or get hit (cosmetic, like props).
- The crowd schedule clock is `net.time() - mode.startAt`; before `start()` it uses `mode.time`, so right at the countdown
  there is a few seconds' gap in new road crossings near the camera.
- No walkers in the derby arena or the stunt stadium (spec: optional). The arena crowd stays in the stands.
- Spherical joints (shoulders/hips) in the Ragdoll have no working motors in this Rapier build, so "broken" upper limbs are
  simply free; the visible wrong angles come from knees/elbows (revolute, limits removed and driven to a wrong angle).
- Leashes are 1 px lines; they read at close range only.

## Requests to other modules / merge notes
- **LEAD (merge)**: `Ragdoll.js` changes are two methods appended at the end of the class (no existing line touched);
  `FX.js` is additive (+52 lines: per-wheel `bloody` state, `_bloodTread`, `bloodyTyre/bloodPool/bloodSpurt`, `BLOOD_POOL`,
  `rd.noBlood` check in `_onRagdollImpact`); `Mode.js` +15 lines (import, `_bloodFrame`, fixed-step + dispose hooks).
- **WORLD / ART**: the crowd uses `track.crossings` (`[{position, dir, width, t}]`, optional `jaywalk: true`) when present,
  else decor's `track._crossings` sample indices, plus its own seeded jaywalk spots. It also reads `track.hw`, `track.sw`,
  `track.barrierOffset.{L,R}` (keeps walkers inside the barriers). The 3D crowd replaces the sprite pedestrians on sidewalks.
- **AUDIO**: new one-shots `splat`, `bonecrack`, `yelp` are only measured, never listened to by a human; please give them
  a listen (and maybe a per-name cap in `PER_NAME_MAX`).
- **UI (optional)**: `gore:hit` / `gore:dismember` could drive a little "BODY COUNT" stat on the results screen.
