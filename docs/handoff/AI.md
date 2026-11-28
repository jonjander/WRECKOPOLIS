# AI module handoff (`src/ai/*`)

## What was built
| File | Purpose |
|---|---|
| `src/ai/AIDriver.js` | The driver. Contract unchanged (`new AIDriver(car, {track, mode, skill, aggression, personality?, rng})`, `fixedUpdate(dt, {cars, raceState})`, `behavior`, `wantsReset`, `dispose()`), plus `setLine(origin, dir)`, `personality`, `rubberBand`. |
| `src/ai/racingLine.js` | Shared per-track geometry, computed once per `TrackPath` (WeakMap cache, ~5-15 ms): min-curvature racing line (multi-scale elastic band clamped to road width), signed line curvature, radius table, grade / vertical curvature, learning segments, allocation-free `project()` (index-hinted closest point + lateral offset) and `advance()`. |
| `src/ai/personalities.js` | Presets picked deterministically from the AI's rng: **Pro, Hothead, Bully, Speed Demon, Grandma, Rookie, Wrecker** (skill, aggression, nitroHappy, brakeRisk, mistakes, grudge, bullyWeak, rubber, taunt). |
| `src/ai/telemetry.js` | Per-car lap times, stuck events, resets (with reason), car hits, wall hits, rams, passes, overshoots, max speed, AI CPU cost per physics step. Zero cost when disabled. |
| `src/ai/devscene.js` | `--dev=ai` test bench: AI-only cars on a real track, GO immediately, mode-like respawn, telemetry always on. |

### Race driving
* **Racing line**: outside-inside-outside line from the track samples (positions + width only; tangents/curvature are recomputed, so it works with any `TrackPath`). Lower skill uses less of the road width.
* **Speed**: `v = sqrt(aLat * R)` per sample, braking-distance look-ahead `v_allowed = sqrt(v_c^2 + 2 * aBrake * d)`, feed-forward brake = (decel the binding corner needs) / (measured max decel) + feedback; pedal smoothing.
* **Self-tuning (no stub constants)**: lateral grip `aLat` (prior from the spec's static stability factor `track / 2h_cg`, then measured from the true lateral acceleration at the limit: understeer, big slip angle, body roll / two wheels lifted), braking decel `aBrake` (measured under full braking), steering gain (curvature per unit steer, 28 speed bins, measured from yaw rate), per-corner speed factors (12 m segments: running wide / wall hit / body roll in a corner -> slower next lap; clean corner -> +3.5 %), global `gripScale`.
* **Steering**: pure pursuit (speed-scaled look-ahead, reference heading blended with velocity direction for slides) -> desired curvature, **capped to what the measured grip can deliver** (rejoin the line gradually instead of snapping into a roll) -> steer via learned gain + yaw-rate damping (counter-steers slides, no oscillation at speed) -> skill-dependent steering rate limit. Anti-roll reflex unwinds the wheel when the body starts tipping.
* **Handbrake** pulses for hairpins (R < 22 m, big heading error; skilled/aggressive drivers only). **Nitro** on straights when the next ~2 s are clear (no corner needs braking), held in bursts, comeback-biased; never in the air.
* **Airborne**: wheel centred, no brake/handbrake/nitro, no learning while in the air. Straight crests/jumps are taken flat out; a crest *inside a corner* lowers that corner's speed (vertical curvature reduces grip).
* **Anti-roll reflex**: body leaning hard / rolling fast / two wheels lifted -> unwind the wheel proportionally to the severity, lift, cancel nitro/handbrake; the event also lowers the learned grip and that corner's speed.
* **Mistakes** (skill/personality): late braking into a corner, wide lines, low-skill steering wobble.

### Traffic
* Shared per-step track-space state of every car (projection computed once per car per physics step for all AIs).
* **Slipstream seeking**: on straights an AI tucks into the wake of a fast car ahead; once it starts closing, the pass logic pulls it out (slingshot). The drag reduction itself is VEHICLE's job.
* Follow / overtake by lateral lane offset (prefers the inside of the next corner; checks the passing lane for other cars), side-by-side separation, bump-drafting for aggressive drivers.
* **Aggressive nudges**: when alongside a rival that is near a road edge, aggressive personalities steer *into* them (rate-limited, cooldown); grudges against cars that hit you (`car:impact`) raise the chance. Wreckers/Hotheads T-bone spun cars lying across the road.
* **Start**: each car holds its grid lane and blends into the racing line over ~9 s; no rams in the first 10 s; 8 % first-corner caution for the first 12 s; following logic prevents rear-end chains.
* **Obstacles**: 3 raycast whiskers every 3rd step (`DEFAULT_GROUPS`-compatible filter STATIC|PROP). Static / heavy props inside the road become "parked cars" for the pass logic; **light props (dynamic mass < max(300 kg, 35 % car mass)) are ignored = driven through**. Ground/ramps (normal.y > 0.6) and the road-edge walls are ignored.
* Stuck behind something slow/parked > 1 s -> squeeze past on the roomier side; > 2.5 s -> shove it.

### Recovery
* Stuck (throttle, < 1.3 m/s, 0.8 s) -> reverse with opposite lock ~1-1.5 s, then go (grace period). 4 attempts within 12 s -> `wantsReset`.
* `wantsReset = true` when: flipped/on side > 2.5 s, no forward progress for 8 s, > halfWidth+22 m off the track (or 14 m vertical) for 3 s, wrong way > 10 s, `car.needsRespawn`. Respects a 2.5 s cooldown. Listens to `car:respawn` to clear its state.
* `car.wrecked` -> coasts (no throttle); the mode decides what happens.

### Rubber banding (mild)
Every 0.5 s from `world.raceState.progress` or `mode.progress.get(id).total`: trailing > 25 m -> up to +7 % corner grip use and more liberal nitro; leading by > 40 m -> up to -4 % and a soft throttle cap; AIs > 120 m ahead of the best human ease off up to -4 %, > 120 m behind get up to +3 %. Scaled by personality `rubber`, clamped to [-6 %, +9 %]. `ai.rubberBand = false` disables it.

### Derby (`behavior = 'derby'`, default when `track.isArena` or `mode.kind === 'derby'`)
Target scoring (distance, angle, low health for Bullies, grudge vs. last attacker, stickiness), predictive intercept (aim at where the target will be), nitro for big hits when aligned, incoming-attacker detection (turn the nose into side-on threats, or accelerate away if timid), reverse-turn when the target is behind, arena containment (path loop centre/radius + `track.bounds`), generic stuck recovery = back off and re-ram.

### Stunt run-up (`behavior = 'stunt-runup'`)
`ai.setLine(origin, direction)`; drives down the line with pure pursuit, full throttle, nitro whenever grounded and aligned, wheel centred in the air, stuck recovery only (no track-progress checks).

## Tuning knobs
* Personality presets: `src/ai/personalities.js` (weights control how often each appears).
* Per-driver derived knobs in the `AIDriver` constructor: `cornerFrac`, `brakeFrac`, `lineScale`, `steerRate`, `trafficEvery` (reaction time), `lookScale`, `edgeMargin`, `kMaxScale` (curvature cap vs. grip; 0 disables).
* Learning rates: `_sense()` (grip/brake/steer gain), `_learnCorner()` (segment factors 0.95/0.97 down, 1.035 up, caps by aggression).
* Ram frequency: `_scanTraffic()` (`rate` per second alongside, `_ramCooldown`).
* Rubber band: `_rubberBand()`.

## How to test
```
node build.mjs
# full race, 20 cars, local car on autodrive, telemetry every 10 s (+ per-car table every 30 s, + lap lines):
node_modules\electron\dist\electron.exe . --quick=race --ai=19 --autodrive --spectate --stats --exitAfter=90 --timeout=110
#   --aiLog            verbose events (stuck / reset reason / ram)
#   --aiTrace=<instance#|car name|spec id|personality> [--aiTraceEvery=steps]   per-step controller trace of one AI
# AI test bench (no countdown, pick cars/behaviour):
electron . --dev=ai --n=16 [--aiTrack=twisty] [--cars=hauler,bug] [--pers=Hothead] [--aiMode=race|derby|runup] [--track=scrapbowl] [--follow=3] --exitAfter=120
```
`--aiTrack=twisty` builds a narrow (8-11 m) city-style circuit with 90-degree corners, a hairpin and a chicane inside the dev scene: 10 AIs lap it with ~4 resets in 110 s.
Measured on the stub car/track: single car laps ~35.5-37 s (brute/wedge, improving lap over lap as it learns), ~44 s (hauler, very tippy stub), 16/20-car pack best laps 34.6-38 s (averages ~45 s incl. stub rollover resets);
AI cost ~0.3-0.45 ms per physics step for 20 cars (budget 1.5 ms). No per-step allocations except one Rapier `translation()` per car.

## Known issues / notes
* **Stub `Car` tips over very easily** (tall cars roll at ~6-8 m/s^2 lateral, contacts flip cars). The AI copes (roll-aware grip learning, curvature cap, anti-roll reflex, flipped -> reset) but most resets in pack tests are stub rollovers. Re-check numbers with VEHICLE's real handling.
* **Countdown + stub Car**: `Mode` holds `brake = 1` during the countdown and the stub Car turns brake-at-standstill into *reverse*, so the whole grid reverses into each other before GO (stuck/flip events at t < 5 s). VEHICLE/MODES should make held brake + handbrake at standstill not reverse during the countdown.
* Lap telemetry is the AI's own line-crossing detection (does not depend on mode checkpoints).
* `performance.now()` is coarse (0.1 ms) in Electron, the cost numbers are averages; max spikes include console logging.
* Telemetry (only with `--stats`/`--aiLog`/`--aiTrace`/`--dev=ai`) prints a per-car table every 30 s and resets per loaded event.
* Ram/nudge frequency is tuned for FlatOut-style chaos on the stub; if real handling makes contacts less (or more) destructive, tune `rate`/`_ramCooldown` in `_scanTraffic()`.

## Integration notes / requests to other modules
* **MODES**: set `ai.behavior = 'derby'` / `'stunt-runup'` (+ `ai.setLine(origin, dir)`) / `'autopilot'` (player car after finishing) / `'idle'` explicitly. Pass `{ cars, mode, raceState }` to `fixedUpdate` (`raceState.progress` may be `Map<id, number>` or the RaceMode progress objects). Keep emitting `car:respawn` after resets (the AI clears its state on it). Passing `personality: 'Hothead'` etc. forces a preset; otherwise one is drawn from `rng`. `ai.personality.name`/`.taunt` can be shown in the HUD/results.
* **VEHICLE**: the AI reads `controls`, `speed`, `speedKmh`, `velocity`, `forward`, `quaternion`, `airborne`, `wheels[i].contact`, `nitro`, `wrecked`, `needsRespawn`, `spec.dims`, `spec.mass`, `body.translation()` and `ctx.physics`. Brake at (near) standstill must mean **reverse** (used for stuck recovery and derby back-offs). Emitting `car:impact` with `otherKind` helps (wall-hit learning, grudges); without it the AI detects hits from velocity jumps.
* **WORLD**: `TrackPath.samples[i].position` (+ `width` = full road width) is all the AI needs; tangents and curvature are recomputed from positions, `curvature` fields are not required. Register props with `{kind:'prop', mass}` (or a dynamic body with real mass) so the whiskers can tell light destructibles (drive through) from heavy obstacles. Arenas: `track.path` loop around the arena + `track.bounds`.
