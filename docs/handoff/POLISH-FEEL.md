# POLISH — Gameplay feel pass (branch `polish/feel`)

Scope: `src/vehicle/*`, `src/ai/*`, `src/camera/*`, `src/modes/{Mode,RaceMode,DerbyMode,AttractMode,scoring}.js`.
Everything was evaluated on the real circuits with 20 cars (`--ai=19 --autodrive --spectate --stats`), solo AI traces
(`--aiTrace`), scripted sidewalk plough runs and derby runs, reading the logs and the screenshots.

## What changed

### Scoring (task 5)
- **Combo names collapse repeats**: `getCombo().name` is now `"HYDRANT HAVOC x3 + BENCH PRESS + DESTRUCTION SPREE"` (last 5
  distinct tricks, cached string, rebuilt only when the combo changes). Drift is appended live (`… + SIDEWAYS SUNDAY`).
- `score:trick` for a trick that is **already in the running combo** is emitted with `name: ''` plus `trick`/`count`/`comboName`,
  so the HUD's event list (it ignores nameless tricks) no longer stacks `DEMOLITION + DEMOLITION + …` while audio still dings.
  `score:combo-end` now carries `name` (the collapsed combo string).
- Points/nitro unchanged (verified in plough runs: ~50 % nitro after 17 s of pure sidewalk destruction, combo ×2–×4 — rewarding,
  not absurd; multiplier capped at 12 as before). `node src/modes/scoring.test.mjs` passes.

### Damage / wreck / ejection balance (task 2)
- `car.damageTakenScale` (new, default 1): RaceMode sets **0.7 for the local human player** (not attract); a single blast
  never does more than 0.4 to a protected car. AIs keep full damage → spectacle among the AI, while ordinary contact (and
  first-corner barrel chains, which wrecked the player car 15 s into a boardwalk race before) no longer wrecks the player.
- Explosive props: careful AIs (Pro, Grandma, skilled+calm) steer around explosive barrels/propane tanks (low whisker fan
  now sees knee-high junk); everybody else still ploughs through them → barrel chains remain the main source of race-day
  wrecks/explosions (avoiding them for everyone killed the spectacle: 0 wrecks/race).
- **Derby pacing**: `ctx.damageScale` ramps 0.92 → 1.45 over the 3 minutes, `ctx.blastDamageScale = 0.6`,
  `ctx.ejectDvScale = 1.5` (frontal smacks don't throw the driver out — head-ons are the point of a derby; wreck
  ejections remain). Before: 9 of 20 cars out after 30 s, derby over long before 3:00. Now: early barrel-chain chaos,
  then steady knock-outs until the clock. New Car hooks: `ctx.blastDamageScale`, `ctx.ejectDvScale` (both default 1).
- **Spectacle counters** in `Mode` (logged every 30 s and on unload with `--stats`/`--aiLog`):
  `[mode] spectacle t=… wrecks= explodes= ejections= blasts=(by source) bigHits= respawns= local: wrecks= ejects= dmgTaken=`.

### AI on real tracks (task 3)
- **Steering**: integral yaw-rate trim on top of the learned linear steer gain. The car's steering response is non-linear
  (speed-sensitive lock, rotation/countersteer assists) and the AI under-rotated in every 90° downtown corner (trace: asked
  0.85 rad/s, got 0.45 with the wheel only at 45 %), running 4–9 m wide into the wall.
- **Traction control**: feathers throttle on driven-wheel longitudinal slip (and while the wheel is wound in) — no more
  2nd-gear smoke shows out of slow corners that slid the car wide.
- **Kicker jumps**: the racing line is clamped to the middle 30 % of the road from 35 m before a ramp to its end (the line hugs
  the edge; ramp side drop-off/curb flipped cars).
- **Shortcuts**: AIs now use `track.shortcuts` — decision ~12–40 m before the entry once per lap, chance by personality
  (Pro 0.30, Hothead 0.28, Speed Demon 0.22, Wrecker 0.20, Bully 0.10, Rookie 0.03, Grandma 0; ×1.4 when trailing; never
  in the first 15 s, when hurt, mid-pass or ramming). Pure pursuit along the centerline with a radius/braking speed plan
  (less grip on dirt), track checks suspended inside, abort back to the race line if shoved off the path / 25 s timeout.
  Telemetry: `shortcuts=` in the `[ai] t=…` summary, `--aiLog` logs take/done/abort. Test flag `--aiCut` (everybody cuts).
- Debug flag `--aiPlow=<m>`: the autodrive car drives `m` metres outside the road edge (sidewalk plough test).
- Countdown: verified by code + logs — Mode holds brake+handbrake, Car does not reverse with the handbrake held; no grid
  stuck/flip events in the first seconds of any run.

### Camera (task 4)
- Chase cams: speed sensation from FOV (+19° near / +16° far at ~200 km/h) and a slight drop + small close-in instead of
  pulling far back; base FOV 64/62. Road rumble (tiny high-frequency jitter, ×2.2 off asphalt, none in the air).
- **Crash shake** for the followed car on `car:impact` (by Δv) and **landing shake** on `car:land` (by impact speed); player
  cams only (the director handles its own targets).
- Director: line-of-sight test now treats "camera point inside a collider" as blocked (trackside towers could spawn inside
  downtown buildings because the rig's ray ignores toi 0). BOOM/crash orbit cams pick a clear start angle (8 candidates,
  arc checked) and orbit wider/higher (19 m / 7.5 m) so they don't end up in the smoke cloud.
- Hood/bumper offsets checked on boxer (tall) and wedge (low): correct.

### Vehicle (task 1)
- Light props: verified with a scripted sidewalk plough (`--aiPlow`): fences, cones, mailboxes, benches, hydrants, trash cans
  fly; the car keeps 95–105 km/h (prop contacts are mostly below the 1.6 m/s impact threshold, only junk cars register).
- Debug `--vehLog`: logs every prop impact (`[veh] prop <car> <kind> m=… dv=… vPre=…`).

## How verified
NUMBERS_PLACEHOLDER

## Open issues / requests
REQUESTS_PLACEHOLDER
