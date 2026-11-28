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
  - a **sloped back at 27°** (`BACK_DEG`); the centre table-top gets a mirrored wooden down-ramp instead.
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

## Before / after numbers
RESULTS_PLACEHOLDER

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
```
(Add `--quality=low --width=960 --height=540` for light runs. Every test flag mutes audio and parks the window off-screen.)

## Known issues / notes
KNOWN_PLACEHOLDER
