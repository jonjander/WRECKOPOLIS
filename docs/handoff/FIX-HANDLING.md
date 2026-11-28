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
  `prop:hit` / `prop:broken` (score, nitro, sounds, FX) are unchanged — impulses on the prop are still reported.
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
NUMBERS_PLACEHOLDER

## How to test
```
node build.mjs
electron . --dev=vehicle --dyno=props [--propsTwoWay] --exitAfter=36 --timeout=60
electron . --dev=vehicle --dyno=turn [--turnV=60,100,150] [--kbdOld] --exitAfter=38 --timeout=60
electron . --dev=vehicle --dyno=nitroturn --turnV=100,150 --exitAfter=38 --timeout=60
electron . --dev=vehicle --dyno=blast [--car=boxer] --exitAfter=14 --timeout=40
electron . --quick=race --track=<t> --autodrive --ai=19 --stats --exitAfter=40 --timeout=70
```

## Requests / notes
- **MODES**: `Mode._kbdSteer` (`--kbdSteer` test) hard-codes the old keyboard rates 4.5/9/7; please use
  `smoothKeySteer` / `KBD_STEER_RATES` from `src/core/input.js`.
- ARCHITECTURE.md still says "nitro reduces grip" — the owner reversed that; nitro now keeps grip.
- `src/vehicle/devscene.js` route 5 (skidpad) known issue from POLISH-FEEL still stands; use `--dyno=turn`.
