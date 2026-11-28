# FIX-HANDLING — owner play-test feedback (branch `fix/handling`)

Owner feedback (translated): 1) crash through stuff without the car being affected, 2) it understeers, make it turn,
3) nitro should handle well (not punish), 4) (via lead) explosions lift a car at most 2 m and do ~2 % of the damage.

Files: `src/vehicle/Car.js`, `src/vehicle/devscene.js` (measurement dynos), `src/core/input.js` (keyboard steering ramp only),
`src/world/props.js`, `src/world/debris.js`. Network functions (`getNetState` / `applyNetTarget` / `_applyNetTarget`) untouched.

## What changed
### 1. Props fly, the car doesn't care (one-way contacts)
- `props.js`: every prop up to `LIGHT_PROP_MAX = 300 kg` gets Rapier **dominance group -1** (`p.light = true`). In a car
  contact the solver treats the car as infinitely heavy: the prop is flung at the car's speed, the car's velocity, line and
  heading are untouched. Covers cones, fences, barriers, crates, barrels (incl. explosive/propane), trash, mailboxes,
  newsboxes, hydrants, benches, signs, lamp posts, traffic lights, phone booths, bus stops, fruit stands, potties, carts,
  pallets, hay, tyres, tyre walls, gnomes, balls, trees/palms, planters. **Heavy (normal two-way physics):** dumpster 380,
  jersey barrier 500, wreck 800, junk cars 950, forklift 1200, static walls/buildings, other cars.
- Light props get a small extra lift + spin on the first car hit so they fly up and away instead of wedging under a bumper.
  `prop:hit` / `prop:broken` (score, nitro, sounds, FX) still fire. Rapier's contact-force events are unreliable for
  dominance contacts, so each local car also runs a swept-body shape query against props every step (`Car._sweepCb` →
  `PropSystem.carHit(p, car)`). The first smack is rated at m·v·0.6, so breakables break as they did before.
- `Car.js`: contacts with light props and debris are no longer impacts/scrapes (no damage, no crash yaw-kick, no sparks);
  instead `_propThud` applies a tiny speed loss **along the velocity** once per prop (`PROP_THUD`: ~2 % for a 110 kg lamp
  post, ~0.1 % for a cone, cap 6 %/step) so smashing stuff still has a little weight.
- `debris.js`: loose car parts (`collide:'prop'`) dominance -1 (never shove cars), cosmetic debris -2 (yields to props).
- `--propsTwoWay` restores the old physics for A/B tests.
- Walkers: no change needed (kinematic crowd; ragdolls are light and ignore cars briefly — see BLOOD.md).

### 2. Turns in eagerly (less understeer)
- Speed-sensitive lock: tire-peak margin 1.2 → `STEER_PEAK_MARGIN` 1.6 × slipPeak, lock-halving speed × 2.2 → × 3.0.
- Steering rack 4.5 → 7 rad/s. Keyboard ramp (`input.js`, now `KBD_STEER_RATES` + exported `smoothKeySteer`):
  press 4.5 → 7, reverse 9 → 11, release 7 → 8 (90 % lock after 0.33 s instead of 0.51 s).
- Countersteer assist gets a 0.07 rad deadzone (it was steering *out* of every normal grip corner).
- Base yaw damping halved while gripping; full damping + the anti-spin term return as a slide develops.
- Front lateral grip × 1.1 and an arcade lateral-grip boost for both axles that grows with speed (+25 % from ~100 km/h),
  also used by the speed-sensitive lock.

### 3. Nitro keeps the car planted
- Removed: front load × 0.85, front grip × 0.9, rear grip × 0.72, nose-lift torque. Now: front lateral grip × 1.06, rear
  × 0.93 (a touch of looseness), power-oversteer halved while boosting.

### 4. Explosions vs cars (lead/owner request)
- `Car._onExplosion`: impulse through the CoM; vertical Δv capped so the car rises at most `BLAST_MAX_LIFT = 2 m` above its
  resting height (raycast when airborne, accounts for existing upward speed → chained blasts can't stack), horizontal shove
  ≤ `BLAST_MAX_SHOVE = 4.5 m/s`, only a small random wobble, stabilizers stay on (no tumbling/flips).
- Blast damage × `BLAST_DAMAGE_FRACTION = 0.02` (old caps still apply); smaller dents, glass only shatters close in.
- WORLD's prop/debris blasts and the `explosion` event itself are unchanged (props and ragdolls still fly).

## Measurements (`--dev=vehicle --dyno=…`, all 8 cars per run; one instance, muted)
"Before" = the original code (`--propsTwoWay`, `--kbdOld`, or a bundle built from the pre-fix `Car.js`).

**Props at 100 km/h, coasting with the wheel straight** (`--dyno=props`). Averages over 8 cars. Speed loss is net of a
clean coast; coast noise from gear changes is about ±2 km/h.

| obstacle | speed loss before → after | heading change avg / max, before → after | sideways drift before → after |
|---|---|---|---|
| fence line (2 wood fences) | 2.3 → 0.7 km/h | 0 / 0° → 0 / 0° | 0 → 0 m |
| cone row (5 cones) | 7.5–8.1 → 0.7 km/h | 1.6–2.5 / 3.1–9.9° → 0 / 0° | 0.27–0.44 → 0 m |
| 3 barrels | **17–26 → 2.0 km/h** | **11.5–12.7 / 48–66° → 0 / 0°** | 0.8–1.7 → 0 m |
| lamp post, 0.7 m off-centre | 2.7–3.3 → 2.1 km/h | 0.4–0.9 / 0.6–1.6° → 0 / 0° | 1.25–1.96 → 0 m |
| hydrant + mailbox | 5.5 → 1.2 km/h | 1.3–1.4 / 2.4–2.6° → 0 / 0° | 0.28–0.37 → 0 m |
| bench + trash can | 2.6 → 0.5 km/h | 0.3–0.5 / 1.2–1.8° → 0 / 0° | 0.36–0.49 → 0 m |
| tyres + crate + pallets | 5.7 → 1.1 km/h | 0.6–0.7 / 1.3–1.9° → 0 / 0° | 0.22–0.30 → 0 m |
| fruit stand | 3.4–3.5 → 0.8 km/h | 0.1–0.2 / 0.3–0.5° → 0 / 0° | 0.12–0.20 → 0 m |
| concrete planter (260 kg) | 14.2 → 3.3 km/h | 2.8–3.4 / 4.1–4.5° → 0 / 0° | 1.14–1.53 → 0 m |

"Before" ranges come from two `--propsTwoWay` runs.

Prop events, final build vs two-way: `prop:broken` 87 vs 85, and every breakable prop broke (16/16 fences, 8/8 hydrants,
mailboxes, benches, tyres, crates, pallets, stands and planters). Every car finished at 100 % health.

An intermediate build relied on Rapier's contact-force events alone. Those miss many dominance contacts, so only 52 props
broke. The fix is a swept-body query: each step, every local car above 4 m/s runs one `intersectionsWithShape` box query
over the body, 0.8 m longer in the direction of travel, against props. A light prop in the path goes through
`PropSystem.carHit` (pop, `prop:hit`, break when m·v·0.6 > brk) and the car's thud. Vehicle cost stays 0.33–0.50 ms per
step for 16 cars.

**Keyboard step steer, holding speed** (`--dyno=turn`; full keyboard input through the input.js ramp). Averages over 8 cars.
t20 is the time to 20° of heading change. R is the radius over 1.5–3 s.

| speed | t20 before → after | yaw rate at 1 s | steady radius R | max slide | spins |
|---|---|---|---|---|---|
| 60 km/h | 0.65 → 0.56 s | 32 → 38 °/s | 31 → 26 m | 6 → 10° | 0 → 0 |
| 100 km/h | 0.67 → 0.55 s | 32 → 38 °/s | **80 → 56 m** | 18 → 21° | 0 → 0 |
| 150 km/h | 0.67 → 0.55 s | 30 → 30 °/s | **169 → 101 m** | 23 → 25° | 0 → 0 |

**Nitro in a corner** (`--dyno=nitroturn`: full throttle + nitro + full keyboard lock). Averages over 8 cars.

| start speed | t20 before → after | radius before → after | max slide | spins |
|---|---|---|---|---|
| 100 km/h | 0.69 → 0.50 s | **171 → 81 m** | 25 → 24° | 0 → 0 |
| 150 km/h | 0.69 → 0.51 s | **291 → 124 m** | 27 → 29° | 0 → 0 |

**High-speed stability** (`--dyno=slalom`: full-lock bang-bang lane changes at 140–195 km/h). Max drift is 29–42°
(VEHICLE.md baseline: 27–41°). No rollovers and no spins.

**Explosions on a parked vandal** (`--dyno=blast`). The "before" figures are computed from the old formula: impulse about
11 m/s up for a barrel and 19 m/s for a wreck, applied below the CoM plus a random spin, so cars tumbled.

| blast | rise before → after | shove after | tilt after | damage before → after |
|---|---|---|---|---|
| barrel (force 14) at 0 m | ≈5 m + tumble → 1.94 m | 4.5 m/s | none (upY 1.00) | 42 % → 0.84 % |
| barrel at 2 m | ≈4 m + tumble → 1.94 m | 4.5 m/s | none | 31.5 % → 0.63 % |
| barrel at 4 m | ≈2.5 m + tumble → 1.94 m | 4.5 m/s | none | 21.5 % → 0.43 % |
| barrel at 6 m | ≈1.3 m → 1.25 m | 4.5 m/s | none | 13 % → 0.26 % |
| car wreck (force 24) at 0 m | ≈15 m + tumble → 1.94 m | 4.5 m/s | none | 45 % (cap) → 1.45 % |
| car wreck at 6 m | ≈4 m → 1.94 m | 4.5 m/s | none | 22.5 % → 0.45 % |

**AI, 12-car quick races, 40 s per circuit** (`--quick=race --autodrive --ai=11 --stats`, one instance at a time, muted).
AI code is unchanged; its learned steering gain and yaw trim absorb the quicker car. Counters at t = 30 s:

| track | stuck | resets | wall hits | car hits | blasts | wrecks |
|---|---|---|---|---|---|---|
| downtown | 0 | 0 | 7 | 2 | 0 | 0 |
| suburbs | 1 | 2 (1 no-progress after a pile-up, 1 hauler flip) | 18 | 20 | 22 | 0 |
| docks | 0 | 0 | 37 | 19 | 1 | 0 |
| boardwalk | 1 | 2 (1 hauler flip, 1 no-progress) | 19 | 13 | 5 | 0 |

| downtown, **20 cars** | 4 | 2 (1 off-track, 1 boxer flip) | 51 | 68 | 29 (barrel chain) | 0 |

In the 20-car downtown run, most of the stuck/hit counts come from a single pile-up between 10 and 20 s. Cars now plough
through the road-works barrels at full speed, so that explosive chain goes off in the middle of the pack. Cars there get
≤ 2 m pops and 4.5 m/s shoves, and they recover without help ("stuck" is the AI's own reverse-out). Vehicle cost was
0.64–0.71 ms per step for 20 cars, at 60 FPS.

These are within the POLISH-FEEL full-race ranges (0–7 resets per race on these circuits). A full lap takes more than
40 s, so lap completion itself was not observed in these short runs. No console errors in any run. FPS was 59–60, and
vehicle cost was 0.42–0.57 ms per step for 12 cars.

**Keyboard** (`--kbdSteer`, vandal on suburbs, PWM taps; note that Mode.js still uses the old smoothing rates): 0 resets,
0 spins and 4 wall taps in 30 s.

## How to test
```
node build.mjs
electron . --dev=vehicle --dyno=props [--propsTwoWay] --exitAfter=36 --timeout=60
electron . --dev=vehicle --dyno=turn [--turnV=60,100,150] [--kbdOld] --exitAfter=38 --timeout=60
electron . --dev=vehicle --dyno=nitroturn --turnV=100,150 --exitAfter=38 --timeout=60
electron . --dev=vehicle --dyno=blast [--car=boxer] --exitAfter=14 --timeout=40
electron . --quick=race --track=<t> --autodrive --ai=19 --stats --exitAfter=40 --timeout=70
```

## Known issues
- Hauler and boxer (tall) flipped once each in three of the AI runs, after car-car contact. Before the fix, races already
  saw 0–5 flip resets. If tall cars start flipping more often, scale `LAT_GRIP_BOOST` down per car in `tuning.js`.
- There are more barrel blasts per race, because cars no longer get stopped by the first barrel. Blasts now do 2 % damage,
  so the races have plenty of booms but 0 wrecks from barrel chains (wrecks now only come from car-on-car and wall hits).
- A car brushing a light prop at under 4 m/s just pushes it (bulldozer) without knocking or breaking it. That is
  intended.

## Requests / notes
- **MODES**: `Mode._kbdSteer` (`--kbdSteer` test) hard-codes the old keyboard rates 4.5/9/7; please use
  `smoothKeySteer` / `KBD_STEER_RATES` from `src/core/input.js`.
- ARCHITECTURE.md still says "nitro reduces grip" — the owner reversed that; nitro now keeps grip.
- `src/vehicle/devscene.js` route 5 (skidpad) known issue from POLISH-FEEL still stands; use `--dyno=turn`.
