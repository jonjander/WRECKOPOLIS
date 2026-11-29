# FIX-AIGHOST — CPU difficulty + respawn ghosts (branch `fix/aighost`)

Owner requests (Swedish, translated):
1. *"Bottarna ska vara lite sämre eller dynamiskt anpassade efter human-spelarna."* The CPU drivers should be a bit worse,
   or adapt dynamically to the human players.
2. *"Reset-bilen ska inte få en collision box när den är i en annan bil. Vänta som spöke tills att ingen annan bil
   kolliderar."* A reset car must not get a collision box while it's inside another car. It waits as a ghost until no
   other car collides with it.

## Measurements

All runs: `--quality=low 960x540`, 11 CPUs + one "human" = the `--autodrive` AIDriver (skill 0.9, neutral preset, counted as
human by the adaptation). **Read the race numbers with care:** every quick race draws a new roster (car specs from 162 to
232 km/h top speed, personalities from Rookie to Pro), so run-to-run noise is about ±5 % on the CPU averages. The fixed-roster
bench (last table) is the clean comparison. "v1" = my first presets (pace only, see the lesson above), "v2" = with the
top-speed cap and learning caps (final, except EASY which got a bit slower again after the last bench).

### Race: Neon Downtown, 2 laps (`scratch/b_*_race.txt`)
| run | CPU best lap | CPU avg lap 2 | CPU avg finish | first CPU | human |
|---|---|---|---|---|---|
| before (old code) | 64.25 | 69.72 | 150.85 | 133.65 | 158.80, P9 |
| HARD | 63.95 | 74.11 | 158.79 | 139.05 | 155.65, P5 |
| NORMAL v1 | 68.72 | 76.07 | 162.97 | 144.67 | 143.72, P1 |
| NORMAL v2 | 68.55 | 76.59 | 160.08 | 146.05 | 144.27, P1 |
| EASY v1 | 71.15 | 79.10 | 166.08 | 152.98 | 152.38, P1 |
| EASY v2 | 71.88 | 76.15 | 158.77 | 148.38 | 144.22, P1 |
| ADAPTIVE v1 | 72.88 | 78.20 | 167.26 | 157.72 | 155.57, P1 (CPUs behind it caught up: adapt avg +2.7 %) |

### Race: Maple Heights, 2 laps
| run | CPU best lap | CPU avg lap 2 | CPU avg finish | first CPU | human |
|---|---|---|---|---|---|
| HARD | 67.27 | 72.96 | 156.95 | 142.10 | 145.15, P2 |
| NORMAL v1 | 66.87 | 73.46 | 157.37 | 139.82 | 166.23, P11 (crashed, lap 1 91 s) |
| EASY v1 | 67.25 | 73.68 | 157.46 | 143.98 | 141.27, P1 |
| NORMAL v2 | 69.28 | 73.88 | 160.24 | 144.80 | 145.73, P2 |
| EASY v2 | 69.55 | 79.45 | 167.37 | 149.07 | 146.02, P1 |
| ADAPTIVE v1 | 68.13 | 73.72 | 160.03 | 148.15 | 141.05, P1 |
| ADAPTIVE v2 | 67.57 | 74.20 | 155.96 | **142.35** | 146.13, P2 (leading human: CPUs catch up to about HARD) |

### Fixed roster (the clean A/B): `--dev=ai --n=8 --track=downtown --cpu=<level>`, same 8 cars and personalities
| level | laps | mean of each car's best lap | vs HARD |
|---|---|---|---|
| HARD | 14 | 77.52 s | — |
| NORMAL | 16 | 79.68 s | +2.8 % |
| EASY v2 | 16 | 82.84 s | +6.9 % |
| EASY final | 16 | 82.85 s | +6.9 % (lap avg 83.9 vs 85.8: fewer crashes) |
Per car NORMAL vs HARD: brute +6 %, stallion +5 %, hauler +6 %, mule +4 %, boxer +10 % (bug/vandal ±1 %, wedge −7 %: its HARD
best lap had a crash in it).

### Slow human (Boxer Van, the slowest car), Downtown 2 laps: does ADAPTIVE ease off?
| run | human | CPU avg finish | first CPU | adapt |
|---|---|---|---|---|
| NORMAL v1 | 165.07, P6 | 163.83 | 138.67 | — |
| ADAPTIVE v1 | 168.98, **P12** | 156.79 | 140.77 | down to −14 % but learned away (lesson above) |
| ADAPTIVE v2 | 168.40, **P9** | 161.09 | 146.50 | min −16 %, avg −3 %; leaders at −12…−14 % |

### Derby: Scrapbowl, 120 s (`--derbyTime=120`; KOs = wrecked/ejected, damage = car-on-car health removed, owner-side)
| run | KOs | CPU→CPU dmg | CPU→human dmg | human health at end | hunters on the human (avg / while struggling) |
|---|---|---|---|---|---|
| before (old code) | 5 | — | — | survived | — |
| HARD | 5 / 8 (two runs) | 7.22 | **0.61** | 0.29 | 0.67 / 1.0 |
| NORMAL v1 | 4 | — | — | survived | — |
| EASY v1 / v2 | 5 / 4 | 5.28 (v2) | 0.50 | 0.45 | 0.58 / 0.50 |
| ADAPTIVE v1 (human bias 0.3) | 4 / 4 | 6.09 | 0.12 | 0.68 | 0.17 / — (too soft: nobody hit the human) |
| ADAPTIVE v2 / final | 7 / 5 | 7.46 / 7.30 | **0.33 / 0.33** | 0.42 / 0.46 | 1.42 / 1.33, 1.08 / 1.60 |
Derby KOs are mostly barrel chains and too rare to separate the levels; the damage columns are the signal: ADAPTIVE hits the
human about half as hard as HARD while CPU-vs-CPU carnage stays the same. The "hunters" column is sampled every 10 s and is
noisy (late in a derby fewer cars are left, so hunters per car rise; a human that rams a CPU earns a grudge, which beats the
bias on purpose).

### Stunts: AIR MAIL, ADAPTIVE, offline house crew (`scratch/stunt_adapt.txt`)
Human attempts 129.6 / 122.9 / 106.0 m. CPU attempt 1 (seeded, NORMAL skill): 101.8–125.6 m. Attempts 2 and 3 pulled toward
129.6: e.g. 127.1 → 143.5, 107.6 → 137.7, 115.6 → 122.5, 96.4 → 105.9. Final board: two CPUs beat the human (143.5, 137.7),
three didn't; human P3 of 6. Before: CPU bests were independent of the human.

### Respawn ghost
- Race (`--ghostTest=3`, Downtown, 7 CPUs), final build with `CarModel.setGhost`: 6/6 respawns inside another car went
  ghost → solid after 1.00–2.98 s (overlapped 0.2–2.5 s), **carImpacts=0, dmg=0.000** on every one. Screenshot
  `scratch/fr_12.4.png`: the player's car is see-through over the road, no shadow.
- Derby (Scrapbowl, 7 CPUs): 8/8 solid after 1.0–8.5 s, carImpacts=0, dmg=0. (Before the last fix a ghost CPU kept driving
  through the car it was hunting and stayed a ghost until the end; a ghost CPU now cruises instead of hunting.)
- Host + join (`scratch/mp.sh`, LAN, Downtown, 7 CPUs): the joiner respawned its car inside the host's car 3 times. The host
  logged `ON Joinette remote` within 0.07 s each time and `OFF ... ownerFlag=false` only after the joiner had turned it solid
  and it was clear in the host's own view (1.1–2.9 s), with 0 impacts. The other way round, the joiner ghosted the host's
  car and the host's CPU respawns the same way (`ON Hosty remote`, `ON Ozzy Oilpan remote`), 0 impacts.
- `--modeTest=takeover --cpu=adaptive`: AI handed to a fake peer and back, re-created, no errors.

### Regression
`node src/net/test/{mesh,session,replicator,carnet}.test.mjs` all pass; `node src/ai/difficulty.test.mjs` 24/24;
`--uiTest` DONE fails=0, derby + race ghost tests re-run, all after the final `git merge main` (fix/cars, fix/perf3,
fix/touch, fix/drivestunts, fix/derby2). Merge notes: `screens.js` conflicted on line endings only (took main, re-applied the
CPU SKILL rows); `AIDriver._derby` conflicted with FIX-DERBY2's derby nav (kept both: `nav` + ghost cruise, aim miss + drop-arena
shove aim, their speed/edge guards + my nitro factor).

## 1. CPU difficulty

### The option
`session.state.options.cpuSkill` = `'easy' | 'normal' | 'hard' | 'adaptive'`, default **`adaptive`**.
- **Online:** the host sets it in the lobby (**CPU SKILL** row, under CPU FILL). It is part of the replicated session
  state like `format`/`single`. `SessionCore.setOptions` validates it; older builds ignore the unknown field. Followers see
  it in the lobby's NEXT UP line ("· ADAPTIVE CPU").
- **Offline:** QUICK RACE and WRECK CUP have a **CPU SKILL** row. It writes `settings.cpuSkill` (persisted, no DEFAULTS
  change needed). `SessionCore._newState()` starts every new session (offline, or a hosted room) from `settings.cpuSkill`.
- **Tests:** `--cpu=easy|normal|hard|adaptive` overrides the session value (`resolveCpuSkill`).
- Each Mode reads the level once at construction (`mode.cpuSkill`; the menu attract race always uses `hard`). Every peer
  has the same session state, so the level is the same everywhere, also after AI ownership migrates.

### What the levels change (`src/ai/difficulty.js` `PRESETS`)
| | pace (corner grip use) | braking decel | throttle cap | top-speed cap | blunders × | skill + | learned speed-up | aggression × | derby aim | nitro × |
|---|---|---|---|---|---|---|---|---|---|---|
| EASY | 0.80 | 0.78 | 0.84 | 82 % | 2.2 | −0.20 | none | 0.60 | 0.50 | 0.45 |
| NORMAL | 0.92 | 0.90 | 0.95 | 94 % | 1.5 | −0.08 | 35 % | 0.82 | 0.78 | 0.75 |
| HARD | 1 | 1 | 1 | none | 1 | 0 | 100 % | 1 | 1 | 1 |
| ADAPTIVE | NORMAL + the dynamic terms below ||||||||||

- **HARD is exactly the old bots** (all multipliers neutral, same code path, old mild rubber band).
- *pace*/*braking*: `cornerFrac`/`brakeFrac` (earlier braking points, slower corners). *throttle cap*: acceleration
  (also the derby charge). *top-speed cap*: target speed ≤ that share of the car's `tune.topSpeed`. *blunders*: late-braking and wide-line mistakes plus steering wobble. *skill*: shifts the personality's skill
  (line width, steering rate, reaction time, mistake rate). *learned speed-up*: the per-corner and global speed the driver
  may learn on top of the planned line (`segF` cap, `gripScale` cap).
  **Lesson from the first measurement round:** a lower `pace` on its own did nothing on Maple Heights (EASY = HARD within
  noise). The AI learns its corner speeds upward after every clean corner until it runs wide, so it simply learned the
  handicap away within a lap. The levels now work through levers the learner can't undo: the top-speed and throttle caps,
  braking decel, and caps on the learned speed-up (EASY learns nothing upward, NORMAL 35 % of HARD's headroom). *aggression*: rams, nudges, T-bones. *derby aim*:
  intercept lead (`tHit`) plus a lateral miss offset re-rolled with every target pick.
- Only CPU players (`session.players[id].isAI`) get the preset. An AIDriver that drives a human's car (`--autodrive`, a
  dropped player kept warm by the leader, the post-finish autopilot) stays neutral.
- Derby on EASY/NORMAL: human cars get +0.7/+0.3 on the target score (picked a bit less), and every AI that is already
  hunting that human adds +0.9/+0.5 (no pile-ups on one player). ADAPTIVE: no blanket bias (a healthy human is a target like
  any car), +0.6 per AI already hunting them, plus the adaptive terms.

### ADAPTIVE
All inputs are state every peer has: car progress (RaceMode progress map), session players (who is human, connected,
spectating), car health, derby points, replicated stunt attempts. A new owner after migration just recomputes; the
smoothing starts at the current target, so the AI doesn't lose its adaptation when it changes hands.
- **Race** (`raceAdapt`, applied in `AIDriver._updateAdapt` at 2 Hz): a bot more than 30 m ahead of the **best human**
  eases off, down to −14 % at 280 m ahead: grip use −14 %, braking decel −8 %, throttle cap −7 %, top-speed cap ×0.86
  (NORMAL's 94 % → 81 %), and no upward corner learning while easing off (or the learner drives the easing back out).
  A bot more than 60 m behind the **last human** catches up, up to +8 % at 360 m (grip use, braking, top-speed cap back to
  100 %, comeback nitro): about HARD pace. Scaled by the personality's `rubber`
  (Pros ease off least). Rate-limited to 0.03 per second, nothing in the first 12 s after GO, nothing when no human races.
  It replaces the old ±4 %/+3 % human term of the rubber band; the pack terms (leader −4 %, trailing +7 %) stay.
- **Derby** (`derbyTargetBias`, `derbyAim`): a struggling human (health below 65 %, fully "struggling" at 25 %) is
  avoided: up to +2 target score, plus up to +1.5 for every AI already hunting them on top of the gang-up term, and the AI
  aims worse at them (aim −0.35). (For scale: the base score is distance/25 m + angle·0.6 + health·1.5·bullyWeak.) A dominant human (strictly most points, > 300, healthy) gets −0.9 and better aim (+0.2).
- **Stunts** (`StuntCpuAdapter`, hook in `StuntMode._planAI` / `_revealAI`): CPU attempt 1 is the seeded score (NORMAL
  skill). CPU attempt k ≥ 2 is pulled 65 % toward `bestHuman × (0.72 … 1.22)` (a seeded draw per CPU and attempt), where
  bestHuman is the best human score of attempts 1 … k−1. Every peer gets those scores from the reliable `stunt:attempt`
  event, so the CPU scores are identical everywhere. The reveal waits until every human row has its first k−1 scores; after
  40 s past the plan time (or at the end of the event) it uses what it has, and only that rare case can differ between
  peers. Distance events move the CPU's landing flag to the adapted distance.
  **FIX-STUNT\* agents:** if you rework `_planAI`/`_revealAI`, keep the three calls (`stuntCpuSkill(skill, this.cpuSkill)`,
  `new StuntCpuAdapter(this.cpuSkill, seedKey)`, `this.cpuAdapt.score(plan, this.leader.values(), all, this.elapsed)`
  returning `null` = not yet). The class header in `difficulty.js` documents the contract.

## 2. Respawn ghost

### Behaviour
On every respawn (R key, auto-respawn when stuck/flipped/out of bounds/in water, AI `wantsReset`, wreck respawn, ejection
respawn: all go through `Mode.respawnCar`) the car becomes a **ghost**:
- **No collisions with other cars or ragdolls**, and other cars' wheels can't ride on it. It still collides with the static
  world, props and triggers, so it can't fall through the road or end up inside a wall/heavy prop. I kept props: a ghost
  that passed through props could park inside a dumpster and pop when it turns solid, and light props never push a car
  anyway.
- **No damage taken** (`Car._damage` returns), **no blasts** (`_onExplosion` returns), **no crash ejection**. It can't
  deal damage either: there is no contact with other cars.
- **Translucent, gently pulsing** (`car.model.setGhost(0.32…0.50)`: see-through paint, no shadow, glass + driver hidden).
- AI: derby AIs never target a ghost and don't treat it as an incoming threat; a ghost CPU cruises instead of hunting
  (driving through its target would keep it a ghost). Race AIs don't block, follow or ram it, and a
  ghost AI doesn't start rams. Scoring: passing through a ghost is no NEAR MISS.
- **Turns solid** when ALL of these hold: at least 1.0 s since the respawn; no other car inside it, within 0.5 m of it
  (each box grown by 0.5 m, so ~1 m gap), or about to drive into it (relative motion over 0.35 s) for 0.4 s in a row.
  After 5 s only a real overlap keeps it a ghost (margin 0.05 m), so you can't stay a ghost by tailgating.
  The test is an oriented-box SAT in the ground plane plus a vertical slab check, using each car's post-physics body
  transform and `halfExtents` (no allocations, only runs while a ghost exists).

### Network (no wire-format change, PROTOCOL_VERSION untouched)
- The owner flags the car in its net state: `getNetState().gh = 1` while ghost, `gh = 0` for 2.5 s afterwards. The
  snapshot codec doesn't know `gh`, so it travels as a JSON "extra" (sent on change + 1 s keyframes, ~10 bytes). The
  Replicator keeps the last extras, which is why the 0 is sent for a while (it clears the receiver's copy).
  Remote side: `car.netGhost` = true/false, or null if the owner never sent one (older build).
- The existing reliable `mode:respawn` event still starts the ghost immediately on every peer. A rising edge of
  `netGhost` also starts it (covers a lost/late event).
- A remote peer turns the car solid only when the owner has (`netGhost === false`) **and** the car is clear in its own view
  (min time + clear time as above). With an older-build owner (`netGhost === null`) it uses the old fixed 2.2 s plus the
  overlap rule. Older-build peers ghost the car for their fixed 2.2 s on `mode:respawn`, as before.
- Ownership migration: the ghost state is per peer (`Mode.carState`); a car that becomes local just switches to the owner
  rule and starts sending `gh` itself.

### Code
- `Car.setGhost(on)` (Car.js, new, next to `reset`): saves the collision groups of every collider on the body, sets
  `groups(member, filter & ~(CAR | RAGDOLL | WHEELRAY))`, restores the saved values. `car.ghost` flag, `car.netGhost` getter,
  `gh` in `getNetState`, one-line guards in `_damage`, `_onExplosion`, `ejectDriver` (crash ejections only; stunt launches
  and the remote eject path pass a velocity and are unaffected).
- `Mode.setGhost(car, minSeconds)`, `_endGhost`, `isGhost(car)`, `_updateGhosts(dt)` (every fixed step after
  `car.postPhysics`), `_ghostOverlap(car, margin)`; the old 2.2 s timer and the 14 Hz visibility blink are gone (the blink
  remains only as a fallback for a car without a mesh tree).
- `src/modes/ghostLook.js` (new): `setCarGhostLook(car, on, opacity)` calls **`car.model.setGhost(alpha)`** (fix/cars:
  translucent paint, no shadow, glass + driver hidden, shader precompiled at load); Mode pulses alpha 0.32–0.50 and calls
  `setGhost(1)` at the end. Only a model without `setGhost` (stub cars) gets the fallback: a per-car translucent material
  swap over `car.object`, with a prewarm mesh added during load (only then).

## How to test
```
node build.mjs
node src/ai/difficulty.test.mjs                      # levels, race/derby adaptation, stunt adapter determinism, session option
# CPU level benchmarks (one human = --autodrive at skill 0.9, counted as human):
npx electron . --quick=race --track=downtown --ai=11 --autodrive --spectate --cpuLog --laps=2 --cpu=<level> --exitAfter=185 --timeout=200
npx electron . --quick=derby --track=scrapbowl --ai=11 --autodrive --spectate --cpuLog --derbyTime=120 --cpu=<level> --exitAfter=135 --timeout=150
npx electron . --quick=stunt --stunt=longjump --autodrive --cpuLog --cpu=adaptive --exitAfter=110 --timeout=130
# respawn ghost: respawns the player inside the nearest (human first) car and an AI inside another car, 3 times
npx electron . --quick=race --track=downtown --ai=7 --autodrive --ghostTest=3 --exitAfter=45 --timeout=70
npx electron . --quick=derby --track=scrapbowl --ai=7 --autodrive --ghostTest=3 --exitAfter=45 --timeout=70
# host + join: scratch/mp.sh in the worktree (joiner respawns into the host's car; host checks the remote ghost)
```
Flags (new): `--cpu=<level>`, `--cpuLog` (also on with `--stats`): `[cpu] lap/finish/wreck/eject` lines with an H/A tag,
`[cpu] adapt` (adaptive term per AI every 10 s), `[cpu] derbyH` (human health/points/hunters), `[cpu] dmg` (car-on-car
damage CPU→CPU / CPU→human / human→CPU), `[cpu] stunt` (CPU attempt scores). `--ghostTest[=N] [--ghostTestAt=s]`,
`--ghostLog` (also on with `--ghostTest`/`--stats`): `[rghost] ON/OFF/IMPACT` lines.

## Files
Mine / new: `src/ai/difficulty.js` (new), `src/ai/difficulty.test.mjs` (new), `src/ai/AIDriver.js`, `src/ai/devscene.js`
(`--cpu`), `src/modes/ghostLook.js` (new).

**Shared files (merge risks), all surgical:**
| file | change |
|---|---|
| `src/modes/Mode.js` | ghost system replaces the 2.2 s timer + blink (`setGhost`, `_endGhost`, `isGhost`, `_updateGhosts`, `_ghostOverlap`, `_ghostGroupsFallback`, `_initGhostTools`, `_ghostTestStep`), `cpuSkill` + `CpuLog` in the constructor/update/dispose, ghost look in `update`, dispose cleanup |
| `src/vehicle/Car.js` | `this.ghost`; `setGhost(on)` + `get netGhost()` before `reset`; guards in `_damage`, `_onExplosion`, `ejectDriver` (1 line each); `getNetState` builds `s` and adds `gh` |
| `src/net/SessionCore.js` | `CPU_SKILLS` export, `options.cpuSkill` in `_newState`, validation in `setOptions` (no wire/protocol change) |
| `src/ui/screens.js` | CPU SKILL row in QUICK RACE / WRECK CUP (menu start index 5 → 6) and the lobby (leader), CPU level in the card chips / NEXT UP line |
| `src/modes/stunts/StuntMode.js` | import + `stuntCpuSkill` in `_planAI`, `this.cpuAdapt` + plan `s`/`lat`, 6 lines in `_revealAI` |
| `src/modes/scoring.js` | 1 line: no NEAR MISS through a ghost |
Not touched: CarModel/materials (uses `car.model.setGhost(alpha)` from fix/cars), Replicator/snapcodec, Game.js, settings.js,
debug.js, DerbyMode.js, RaceMode.js.

## Known limits / notes
- Race numbers are noisy because rosters are random per event; the fixed-roster bench says NORMAL ≈ +3 % and EASY ≈ +7 % per
  lap vs HARD (best laps), more on twisty tracks (Downtown best laps: HARD 64, NORMAL 68.6, EASY 71–72 s). If the owner finds
  EASY still too hard, lower `PRESETS.easy.top`/`throttle` (robust levers); `pace` alone is learned away.
- The `--autodrive` "human" is a strong driver (it won most NORMAL/EASY races). Real beginners are slower; ADAPTIVE is what
  covers them (slow-van test: P12 → P9).
- Derby gang-up counting sees only the AIs on the counting peer (normally all CPUs are on the leader).
- Stunt ADAPTIVE: if a human leaves before finishing attempt k−1, CPU attempt k is revealed 40 s late with whatever is known;
  only that case can differ between peers (the owner's report is what counts for results).
- A ghost that stays within 1 m of another car stays a ghost up to 5 s, after that only a real overlap keeps it one.
- Respawning on top of a parked wreck husk keeps the car a ghost until it drives off it (by design: turning solid inside
  another car would launch both).
