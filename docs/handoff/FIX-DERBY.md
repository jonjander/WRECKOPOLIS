# FIX-DERBY — owner play-test feedback on the demolition derby (branch `fix/derby`)

Owner feedback (translated from Swedish):
1. "In derby you should also take damage from crashing into walls."
2. "In derby it must be easier to cause damage to others."
3. "In derby it must be easier to turn."
4. (follow-up) "In derby, whoever is driving fastest should get a damage multiplier against the other one."
5. (follow-up) "The jumps in the derby need to be such that you can drive up onto them from the side."

Files: `src/vehicle/Car.js`, `src/vehicle/tuning.js` (new `DERBY` table), `src/vehicle/devscene.js` (new `--dyno=derbyturn`),
`src/modes/DerbyMode.js`, `src/world/arena.js`. Nothing in `src/net/*`, `src/blood/*`, `src/world/props.js` or `src/ai/*` changed.
`Car._remoteStep`, `getNetState` and `applyNetTarget` are untouched.

Everything except the reverse fix (see "All modes") is **derby-only**. DerbyMode sets `ctx.derby = true` and clears it in
`dispose`, the same way it handles `ctx.damageScale`. Car.js reads the `DERBY` numbers only while that flag is set.
`--derbyOld` runs a derby with the old car physics for A/B tests (the new arena geometry stays).

## What was wrong (measured)
- **Walls**: the Scrapbowl wall is a concrete ring at the top of a 4.2 m bank. A car smacking it is pitched up on the bank,
  so the solver's per-step Δv was only about 9.6 m/s for a 58 km/h head-on. That cost **5.6 %**. A 40 km/h head-on cost
  2.2 %, a 35° glance 3.4 %. The tire walls at the foot of the bank were 60 kg one-way "light" props: the car flung them
  aside without noticing (no damage, no slowdown). Scraping along the wall did about 0.9 %/s.
- **Car-car**: a 61 km/h T-bone on a parked car did **2.9 %** to the victim and 1.9 % to the attacker. A rear-ender did
  5.4 % / 3.6 %, a nose-to-nose ram 6.5 % / 4.3 %. That is about 35 T-bones per wreck. In an 8-car, 120 s AI derby only
  14 hits did more than 3 % (average 6.2 %). One car was knocked out, and the survivors ended at 59–75 % health
  (mean 69 %): "everyone cruising at 70 %".
- **Turning**: the arena floor is `dirt` (grip 0.75). With full keyboard lock at 35 km/h the turning radius was 15.9 m
  (asphalt 11.6 m). At 50 km/h it was 26 m, and 90° took 2.6–3.1 s. A handbrake 180° took 4.0 s.
  **Reversing was broken in every mode.** Full throttle in reverse spun the leading (rear) wheels, so the car could hardly
  turn: R ≈ 20 m, only 64–96° in 5 s, at up to 46 km/h. FWD cars pirouetted instead: the bug did 512° at R 0.8 m with a
  60° slide.
- **Ramps**: the kickers and the centre spine had vertical 2–2.6 m hazard walls on the sides and back. The two centre
  pieces overlapped into an odd spine that had a wall at each end.

## What changed

### Car-car damage (Car.js `_impact`, tuning.js `DERBY`)
Damage of one car in a car-car hit = the race curve on its own Δv, with a lower dead zone, × a derby multiplier:

```
dmg = 0.85 · ((Δv − carDeadZone) / 30)^1.4 · 0.5 / durability · ctx.damageScale · carDmgMul · speedMul · zoneMul   (≤ hitCap)
k        = clamp((mySpeed − otherSpeed) / speedDiffFull, −1, 1)    pre-impact horizontal speeds (see below)
speedMul = 1 − fastTakes·k  (I was faster)   |   1 + slowTakes·|k|  (I was slower / parked)
```

| constant | value | meaning |
|---|---|---|
| `carDeadZone` | 1.5 m/s (race 3) | Δv forgiven |
| `carDmgMul` | 1.9 | car-car damage × this |
| `speedDiffFull` | 10 m/s (36 km/h) | speed difference that gives the full speed multiplier |
| `fastTakes` / `slowTakes` | 0.6 / 1.0 | faster car takes ×0.4, slower/parked car ×2.0 at full difference |
| `zoneMul` | front 0.75, rear 1.15, left/right 1.25 | "hit them with your front": noses are reinforced |
| `hitCap` | 0.55 | one impact never takes more than 55 % (no one-shot wreck from full health) |

- **The owner's speed rule takes priority.** Both cars compare the same numbers: the highest horizontal body speed at the
  start of the last 4 fixed steps (`Car._spdHist`, `_preSpeed()`). This is recorded in `fixedUpdate` for local and remote
  cars, before the solver acts, so it is a true pre-impact speed. `_speedK(other)` is antisymmetric by construction: if the
  other car already rated this collision (same or previous step) it reuses −k. The two sides of one hit always agree, even
  when they register it a step apart. Across network peers each owner rates its own car, using the remote car's proxy
  speed, so the two sides are only approximately symmetric (proxy lag).
- The front rule is a secondary multiplier. With both together, a fast nose-first hit on a slow car's door costs the
  attacker ×1.9·0.4·0.75 = **×0.57** and the victim ×1.9·2.0·1.25 = **×4.75**, a ratio of about 8:1 (before mass effects).
- Mass still matters, because each car uses its own Δv. A light bug hitting a heavy hauler head-on at similar speeds still
  takes more damage than the hauler.
- `lastAttacker`, the `car:damage` source, takedown credit (`car:wrecked.by`) and scoring `damageDealt` are unchanged.
  Spawn protection is unchanged (damage ×0 until GO + 3 s).

### Walls (Car.js `_impact` / `_scrape`, arena.js)
- Concrete wall hits in derby are rated by the **approach speed into the wall**: severity = max(Δv, −v_pre · n),
  capped at `wallApproachCap` 1.8 × Δv. The result is × `wallDmgMul` 1.3. This applies only to wall-like pushes: full
  below upness 0.25, fading to none at 0.45. A nose touching a ramp foot or the bank does not count.
- The ring tire walls are now **barriers**: a per-prop type copy with mass 1400 kg (a heavy, two-way body) and
  `p.hardness = 0.8`. They are flagged `p.barrier`, so Car.js applies the same wall rule. The junk-pile tire walls stay
  light props. `PROP_TYPES` is not modified.
- Scraping along walls in derby does × `scrapeMul` 2.5. Car-on-car scraping does × 1.5.
- In derby only, a scrape also honours a collider's / prop's `hardness`.

### Pacing (DerbyMode.js)
- `DERBY_DAMAGE_END` 1.8 → **1.6**. The ramp still runs from 1.0 at GO to the end value at the time limit. Base damage is
  much higher now.
- Blast scale (0.6), eject Δv scale (1.5) and spawn protection are unchanged.

### Turning (Car.js `_simulate`, tuning.js `DERBY`)
| constant | value | effect |
|---|---|---|
| `surfaceGrip.dirt` | 0.97 (dirt is 0.75 elsewhere) | the bowl floor grips almost like asphalt |
| `maxSteerMul` | 1.15 | +15 % steering lock at parking speed, fading out by about 30 km/h |
| `rotAssistMul`, `rotAssistV0/V1` | 1.6, 2 → 9 m/s (race 1.0, 5 → 20 m/s) | the rotation assist is stronger and starts at walking pace; it still fades as the slide grows |
| `yawDampMul` | 0.55 | base yaw damping while gripping × 0.55 (anti-spin damping in slides is unchanged) |
| `handRearLat` | 0.6 (race 0.85) | handbrake: rear lateral grip × 0.6, for real handbrake turns |
| `launchSlip` | 0.12 | when steering below 54 km/h, front driven wheels may slip at most about 12 % (FWD/AWD launch turns used to plough straight on) |

### All modes: reverse fix (Car.js)
- Reverse traction control: driven wheels in reverse may slip at most max(0.35 m/s, 12 %). Front driven wheels, which
  trail in reverse, get half that.
- Drive torque in reverse fades out above `REV_VMAX` 26 km/h.
- Forward handling and race damage are unchanged.

### Ramps drivable from the side (arena.js `ramp()`)
- Every ramp is a truncated pyramid:
  - wooden incline and flat top;
  - **hazard-striped side flanks at 21°** (`FLANK_DEG`);
  - a **sloped back at 22°** (`BACK_DEG`, first 27°, flattened to below the car's nose-chamfer angle); the centre table-top gets a mirrored wooden down-ramp instead.
- The trimesh collider is built from exactly the same faces as the visual, wound outward automatically.
- The centre piece is one table-top: x −12 … 6, 7 m up, 4 m flat, 7 m down, with flanks.
- Footprints are kept as `track.ramps` (`rampFoot`). Props are not placed on them: junk piles, scattered cones and the
  chain-reaction barrel spots (now ramp footprint + 6 m) avoid them. The crate walls moved behind the back slopes. The
  barrel rows in front of the kickers and spawn safety are unchanged.

### Instrumentation
- `car:damage` now also carries `kind` (`car|static|prop|scrape|land|blast|ext`) and `info`. `info` is a reused object
  holding `dv, v, sev, mul, k, s, so, up, fb, mat, pk`. Read it synchronously in the handler. Both fields are additive.
- DerbyMode `--stats` / `--derbyLog`: a `[derby] hit ...` line for every car-car hit above 3 %, showing both sides'
  speeds, k, multipliers and damage. An end-of-derby `[derby] REPORT` gives alive count, KO times, health spread, damage
  by kind, car-hit stats, wall-hit stats and a per-car table.
- `--derbyTest=wall|ram|hits|ramps` are scripted measurements in the real arena (`[dtest]` lines; see the `DerbyTest`
  header).
- `--dev=vehicle --dyno=derbyturn [--surface=dirt|asphalt] [--derby] [--tests=c20,c35,c50,hb,st,rv] [--car=id]`.

### Chassis CCD (request from FIX-NORESPAWN): measured; the default stays FULL CCD, the hybrid is opt-in
- **The problem:** full shape-cast CCD clamps the car's motion against one-way light props. A car shoving a cone crawls
  while its speed reads 60–110 km/h, and props.js unpins it (kick + ghosting).
- **The suggestion** was soft CCD (`setSoftCcdPrediction(~0.5)`). I measured it (tables below) and did **not** make it
  the default.
- **What soft CCD gets right:**
  - it removes the stalls (downtown 60 s: 25 → 0 stalls, 52 → 0 ghosted props; suburbs: 14 → 0);
  - static walls, a zero-thickness trimesh wall, ramp flanks and trimesh landings hold at 120–400 km/h.
- **What it gets wrong:**
  - **Slopes.** At any soft distance ≥ 0.12 m, the car can't climb slopes steeper than about 25° (its nose chamfer) from
    low speed: 27° fails 3/5, 32° fails 5/5, ≤ 24° is fine. Full CCD climbs all of them.
  - **The Scrapbowl bank.** The concave floor-to-bank transition grabs the nose. A 60 km/h wall smack arrives at 52 km/h
    instead of 59 km/h and does 5.1 % instead of 18.7 %. The steep top of the bank (28–37°) cannot be climbed from low
    speed.
  - **Heavy props.** Soft CCD alone tunnelled cleanly through a 1400 kg barrier at 200 and 250 km/h.
- **The alternatives:**
  - "No CCD below 115 km/h + full above" climbs everything, but the car rides over low heavy props untouched at 60–110 km/h.
  - The hybrid "soft 0.5 always + full CCD above 115 km/h" fixes the tunnelling but keeps the slope and bank problems.
- **The code** (`Car.js`, `CCD_ARG`): default = full CCD (unchanged behaviour).
  - `--ccd=hybrid` = soft 0.5 + full above 115 km/h, with hysteresis; this is the best variant if the slope cost is
    acceptable;
  - `--ccd=<m>` = the same hybrid with another soft distance;
  - `--ccd=nosoft` = no CCD below 115 km/h + full above;
  - `--ccd=soft` = soft only.
- Derby ramp backs were flattened 27° → 22° anyway, so they climb in every mode.
- Tests:
  - `--dev=vehicle --dyno=tunnel [--ccd=…] [--tunnelV=0,60,250] [--tunnelObst=box0.6,box1.2,triWall,flank21,barrier,landTri,slope27,…]`;
  - `--quick=race --stats` for the props.js stall counters.
- Suggestion for NORESPAWN: keep the props.js unpin. A cleaner fix would exclude light props from the car's CCD only (for
  example by letting props.js handle car-vs-light-prop pushes itself and removing those pairs from the solver). That
  needs props.js and can't be done from Car.js.

## Before / after numbers
All runs: one Electron instance at a time, `--quality=low --width=960 --height=540`, muted.

### Walls (`--derbyTest=wall`, vandal, damage ramp ≈ 1.0)
| smack | before | after |
|---|---|---|
| head-on into the concrete wall at 60 km/h | 5.6 % | **18.6 %** |
| 60° at 60 km/h | 9.0 % | **18.5 %** |
| 35° glance at 60 km/h | 3.4 % | 9.4 % (caught a tire barrier) |
| head-on at 40 km/h | 2.2 % | 9.1 % |
| 45° at 77 km/h (before) / 86 km/h (after) | 9.7 % | 35.4 % |
| ring tire wall at 60 km/h | 0 (flung aside, car unaffected) | **7.8 %** (car thuds, barrier shoved) |
| scraping along the wall at 60 km/h | ≈ 0.9 %/s | ≈ 2.2 %/s (scrape formula × 2.5) |

A hard 60 km/h wall smack (18.6 %) now costs about the same as a solid 64 km/h T-bone on an equal car (victim 24 %, see
below).

### Car-car (`--derbyTest=ram`, attacker vandal at 64 km/h into a parked car; before: into a parked wedge at 61 km/h)
| hit | before: victim / attacker | after: victim / attacker (vandal → vandal) |
|---|---|---|
| side (T-bone) | 2.9 % / 1.9 % | **24.3 % / 2.9 %** |
| rear | 5.4 % / 3.6 % | **29.2 % / 3.8 %** |
| nose into parked nose | 6.5 % / 4.3 % | 19.0 % / 3.8 % |
| glancing nose-to-nose | 5.1 % / 3.4 % | 14.5 % / 2.9 % |
| head-on, both moving: 51 vs 40 km/h (before), 61 vs 47 km/h (after) | 12.1 % / 8.1 % | slower car **30.7 %**, faster car 17.1 % |

**Hits to wreck** (`--derbyTest=hits`: repeated 64 km/h rams, side/rear, on one parked car; damage ramp ≈ 1.0):
| victim | hits | notes |
|---|---|---|
| brute | **6** solid hits | final numbers; attacker ≈ 3.6 % per hit |
| mule | 5 | at the earlier `carDmgMul` 2.2 |
| vandal | 4 | at the earlier `carDmgMul` 2.2; ≈ 5 at the final 1.9 |
| bug | 2–3 | 950 kg, strength 3: 34–43 % per ram |

Before the change, a car needed about 35 T-bones. Later in a derby the damage ramp (up to ×1.6) makes every hit stronger.

**Speed rule evidence** (`[derby] hit` lines, final numbers; format: attacker → victim, pre-impact speed, k, multiplier,
damage):
```
Bjorn Burnout (front 86 km/h k=+1.00 x0.57 -2.1%)  -> Sunny Sixpack (right side 30 km/h k=-1.00 x4.75 dv=7.9 -30.8%)
Mad Lola      (front 46 km/h k=+0.83 x0.72 -2.4%)  -> Wanda Wreck   (right side 16 km/h k=-0.83 x4.34 dv=6.7 -20.9%)
Hank Hubcap   (front 62 km/h k=+1.00 x0.57 -0.9%)  -> Ozzy Oilpan   (front 23 km/h k=-1.00 x2.85 dv=10.7 -34.1%)
Kurt Krankshaft(front 41 km/h k=-0.11 x1.59 -0.8%) -> Big Earl      (left side 45 km/h k=+0.11 x2.21 dv=3.6 -3.8%)   (≈ same speed: zones decide)
Hank Hubcap   (mule, front 18 km/h k=-0.86 x2.64 -4.2%) <-> Big Earl (wedge, front 49 km/h k=+0.86 x0.69 dv=8.8 -4.9%)  (mass still counts)
```

### Full derbies (8 cars, 180 s, `--quick=derby --autodrive --ai=7 --derbyTime=180 --stats`)
| run | cars out | first KO | survivors' health | hits > 3 % (avg victim / attacker) |
|---|---|---|---|---|
| before (120 s run) | 1 | 75 s | 59 66 68 70 70 74 75 (mean 69 %) | 14 (6.2 % / 1.1 %) |
| after #4 | 7 (won by elimination at 173 s) | 33 s | 32 | 47 (11.0 % / 1.4 %) |
| after #5 | 6 | 72 s | 55 69 | 33 (11.4 % / 2.2 %) |
| after #6 | 3 | 50 s | 5 29 34 41 59 | 35 (10.8 % / 2.4 %) |
| merged #7 (main + soft-hybrid CCD, not the default) | 2 | 103 s | 5 17 27 32 38 45 | 40 (7.6 % / 2.2 %) |
| merged #8 (soft hybrid) | 6 | 47 s | 9 10 | 50 (9.0 % / 2.7 %) |
| merged #9 (soft hybrid) | 4 | 31 s | 23 24 37 39 | 40 (8.1 % / 1.9 %) |
| **final** #10 (merged, default full CCD, 22° ramp backs) | 5 | 61 s | 3 30 37 | 49 (9.4 % / 2.2 %) |
| **final** #11 | 7 (won by elimination at 134 s) | 51 s | 76 | 43 (10.1 % / 2.4 %) |
| **final** #12 | 5 | 124 s | 38 43 75 | 40 (8.1 % / 2.4 %) |

Across nine derbies at the final numbers: 2–7 cars out (mean 5.0), two won by elimination, first KO at 31–124 s. Nearly
all survivors ended at or below 45 %, and none above 76 %. That meets the target: "usually ends by elimination or has
most cars heavily damaged".
Final race check: downtown, 12 cars, 60 s, default full CCD. 0 wrecks, 0 resets, 60 FPS. props.js handled 7 car stalls /
15 ghosted props, which is the known full-CCD crawl.

Merged build with the default full CCD (`--derbyTest=wall --dtestVerbose`) reproduces the pre-merge numbers:
- wall head-on at 59 km/h: 18.7 %; 60°: 18.5 %; head-on at 40 km/h: 9.1 %; 45° at 86 km/h: 34.4 %;
- ring tire barrier: 7.9 % head-on, 7.0 % at 60°;
- every smack lands on the concrete wall (impact point u ≈ 1.16, 4.7–4.9 m up);
- turning: identical (CCD does not touch handling).
Final build (merged, full CCD default, 22° ramp backs):
- ramps 20/20 on top;
- tunnel spot check: 27° slope climbs from 0 and 60 km/h, the barrier is shoved at 0, 60 and 250 km/h, the 0.6 m wall holds at 250 km/h;
- rams on a parked hauler (2100 kg pickup) at 64 km/h:
  - side: victim 16.7 %, attacker 5.3 %;
  - rear: 14.6 % / 5.1 %;
  - side at 47 km/h: 9.8 % / 3.3 %;
  - head-on, vandal at 59 km/h vs hauler at 47 km/h: hauler 9.8 %, vandal 16.4 %. The 720 kg-lighter vandal (1380 kg) still
    loses a head-on despite being faster (×1.14 vs ×1.90 multipliers).

Three earlier runs, with stronger interim numbers (`carDmgMul` 2.2, ramp end 1.8), had 6, 5 and 6 KOs. One of them lost
4 cars in the first 38 s, which is why the numbers were toned down.

AI: 0–5 "stuck" resets per derby, from pushing against wreck husks and barriers (baseline: 0 in 120 s). Respawns work.
FPS 59–60, vehicle cost 0.4 ms/step, AI 0.11–0.14 ms/step.

### Turning (`--dyno=derbyturn`, dirt, keyboard full lock through `input.js`, average of all 8 cars)
| test | before (race physics) | after (derby) |
|---|---|---|
| 20 km/h circle: radius / time to 90° | 6.0 m / 1.94 s | 5.1 m / 1.60 s |
| 35 km/h circle | 15.9 m / 2.62 s | **8.9 m / 1.67 s** |
| 50 km/h circle | 26.2 m / 3.05 s | **14.8 m / 2.05 s** |
| 60 km/h step steer (`--dyno=turn --surface=dirt`): R / t20 | 34 m / 0.68 s | 22 m / 0.53 s |
| 100 km/h step steer | 78 m / 0.61 s | 56 m / 0.51 s |
| handbrake turn from 40 km/h: t90 / t180 / turn diameter | 2.00 s / 4.04 s / 15.4 m | **1.21 s / 3.12 s / 5.7 m** |
| standstill, full throttle + lock: t90 / t180 | 2.30 s / 4.15 s | 1.85 s / 3.18 s |
| reverse + full lock: t90 / radius / top speed | > 5 s (64–96° in 5 s) / 19.4 m / 34 km/h | **2.55 s / 5.8 m / 22 km/h** |
| spins | 0 / 48 | 0 / 48 |

- Max slide in the circles is 14–17° (vandal up to 29°, the drift king). In handbrake turns it is 51° (deliberate).
- On dirt with race physics, only the reverse fix changes: t90 2.92 s, R 6.4 m, 21 km/h.
- On asphalt, race handling is identical to FIX-HANDLING. `--dyno=turn` at 60/100/150 km/h gives t20 0.56/0.55/0.55 s,
  R 26/56/101 m and 0 spins.

### Ramps (`--derbyTest=ramps`: 5 ramps × left / right / back / front, 35 km/h)
20/20 approaches end **on top**, with static damage 0–2.1 % (the front approaches are the jumps). Screenshots show wooden
tops and hazard-striped sloped flanks.

### CCD (`--dyno=tunnel`, vandal, velocity set directly; "held" = did not pass through)
| obstacle | **full CCD (default)** | soft 0.5 only | soft 1.5 only | hybrid soft 0.5 + full > 115 km/h | no CCD < 115 + full above |
|---|---|---|---|---|---|
| 0.6 m / 1.2 m static box wall, zero-thickness trimesh wall, 60–400 km/h | held | held | held | held | held |
| 21° trimesh ramp flank, 60–400 km/h | rides up, ≤ 5 % | rides up, ≤ 5 % | stops dead, ~50 % at 250+ | rides up | rides up |
| 1400 kg barrier, 40–110 km/h | shoved 4–11 m | shoved 3–5 m, car partly rides over | – | as soft | **car rides over untouched** |
| 1400 kg barrier, 200–400 km/h | shoved 28–75 m | **clean tunnel** at 200 and 250 km/h | clean tunnel at 250 km/h | shoved 28–75 m | shoved 26–69 m |
| landing on a trimesh floor (vertical 30–55 m/s) | held | held | held | held | held |
| climb a 2 m slope from 0/20/40/60/90 km/h: 20°, 22°, 24° | all | all | – | all | all |
| same, 27° / 32° | all / all | **2/5 / 0/5** | – | 2/5 / 0/5 | all / all |
| Scrapbowl wall smack at 60 km/h, head-on: arrival speed / damage | 59 km/h / 18.7 % | – | – | 52 km/h / 5.1 % (bank foot grabs the nose) | – |

At 120–160 km/h, in every mode with CCD, cars shove the barrier 10–20 m and then ride over it. That is not tunnelling.

| 60 s, 12-car race | carStalls | ghosted light props | speedClamps |
|---|---|---|---|
| downtown, full CCD | 25 | 52 | 3 |
| downtown, soft hybrid | **0** | **0** | 0 |
| suburbs, full CCD | 14 (one crawl of 29 steps) | 20 | 1 |
| suburbs, soft hybrid | **0** | 2 | 0 |

## How to test
```
node build.mjs
npx electron . --quick=derby --autodrive --ai=7 --derbyTime=180 --stats --exitAfter=198 --timeout=240      # [derby] REPORT
npx electron . --quick=derby --derbyTest=wall  --ai=0 --car=vandal --derbyTime=600 --exitAfter=130 --timeout=150
npx electron . --quick=derby --derbyTest=ram   --ai=1 --car=vandal --derbyTime=600 --exitAfter=120 --timeout=150
npx electron . --quick=derby --derbyTest=hits  --ai=1 --car=vandal --derbyTime=600 --exitAfter=140 --timeout=160
npx electron . --quick=derby --derbyTest=ramps --ai=0 --car=vandal --derbyTime=600 --exitAfter=150 --timeout=180
npx electron . --dev=vehicle --dyno=derbyturn --derby --exitAfter=40 --timeout=80        # derby handling on dirt
npx electron . --dev=vehicle --dyno=derbyturn --exitAfter=40 --timeout=80                # race handling on dirt (reverse fix)
npx electron . --quick=derby --derbyOld ...                                               # old car physics, A/B
npx electron . --dev=vehicle --dyno=tunnel [--ccd=hybrid] [--tunnelV=0,60,250] [--tunnelObst=slope27,barrier,box0.6] --exitAfter=8 --timeout=50
npx electron . --quick=race --track=downtown --autodrive --ai=11 --stats [--ccd=hybrid] --exitAfter=60 --timeout=90   # "[props] runtime: … carStalls="
```
(Add `--quality=low --width=960 --height=540` for light runs. Every test flag mutes audio and parks the window off-screen.)

## Known issues / notes
- **Pacing variance.** 3–7 KOs per 180 s AI derby, first KO at 33–76 s (17 s once, at the interim numbers). If derbies end
  too early, the knobs are `DERBY.carDmgMul` and `DERBY_DAMAGE_END`. If too late, raise them.
- **Mass still matters.** Each car rates its own Δv, so a light car hitting a heavy one at a slightly higher speed can still
  take a bit more. The speed rule shifts the split by up to ×5.
- **Network symmetry is approximate.** Each owner computes its own car's damage, using the remote car's proxy speed
  (`_spdHist` is recorded for remote cars too). Within one peer, both sides use exactly ±k.
- **Fragile bug.** The bug (950 kg, strength 3) folds in 2–3 rams in derby. That matches its "folds like paper"
  description, but it is harsh.
- **FWD reverse.** The bug still pirouettes in reverse with full lock (radius ≈ 2 m, ~80°/s at 13 km/h). Before the fix it
  was R 0.8 m with a 60° slide. Other cars reverse in a 5–8 m circle.
- **Tire barriers.** AIs get shoved into them a lot (44–71 % total damage per derby, about 8 % of all damage). They are
  movable: a car can push one up the bank.
- **CCD unchanged by default.** The light-prop crawl that FIX-NORESPAWN reported is still there with full CCD (props.js
  unpin/ghost handles it). The opt-in `--ccd=hybrid` fixes it, but changes slope and bank behaviour (see the CCD section).
- **Harness quirks.** In `--derbyTest=ram|hits` the attacker sometimes stalls at about 25 km/h on a scenario (shows as 0 %
  damage). That is a harness issue, not physics.
- **Scrape logging.** Scrape damage events below 1 % are not emitted (`silent`, unchanged), so the `[derby] REPORT`
  scrape totals under-count.

## Merge notes / shared files
- `Car.js` is the main overlap risk:
  - `fixedUpdate` gained 2 lines just before the `_remoteStep` call (speed history);
  - `_damage` has a new signature (`…, silent, kind`), and the `car:damage` payload gained `kind` and `info`;
  - the constructor has the CCD switch (default unchanged: full), plus a per-step CCD toggle at the end of `_simulate`
    (opt-in modes only);
  - the rest is in `_simulate`, `_updateDrivetrain`, `_impact`, `_scrape` and the new `_preSpeed` / `_speedK`.
- `src/world/arena.js` (WORLD) has the ramps, tire barriers and prop filters. props.js is untouched: barrier props get a
  per-prop `type` copy from arena.js before `finalize`.
- main was merged into fix/derby (fix/autoupdate, fix/netvis, fix/hitch, fix/norespawn) with no conflicts. All derby
  measurements marked "merged" were re-run on that build.

## Requests to other modules
- **LEAD**: the `src/game/debug.js` header could list `--derbyTest`, `--derbyLog`, `--derbyOld`, `--ccd`, and
  `--dyno=derbyturn|tunnel`. I didn't edit it; they are documented here and in the DerbyMode / devscene headers.
- **NORESPAWN / WORLD / LEAD (soft CCD)**: I did not switch the default. With soft CCD:
  - slopes steeper than about 25° can't be climbed from low speed;
  - the Scrapbowl bank foot slows every car heading for the wall (a 60 km/h head-on lands at 52 km/h: 5.1 % instead of
    18.7 % damage);
  - soft alone tunnels through a 1400 kg barrier at 200+ km/h.

  If the light-prop crawl matters more than that, `--ccd=hybrid` is the variant to adopt; flip `CCD_MODE`'s default in
  Car.js. Re-check with `--dyno=tunnel --tunnelObst=slope27,barrier` and `--derbyTest=wall --dtestVerbose`. The clean fix
  would exclude light props from the car's CCD (props.js side).
