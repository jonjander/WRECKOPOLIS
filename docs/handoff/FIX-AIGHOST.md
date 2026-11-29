# FIX-AIGHOST — CPU difficulty + respawn ghosts (branch `fix/aighost`)

Owner requests (Swedish, translated):
1. *"Bottarna ska vara lite sämre eller dynamiskt anpassade efter human-spelarna."* The CPU drivers should be a bit worse,
   or adapt dynamically to the human players.
2. *"Reset-bilen ska inte få en collision box när den är i en annan bil. Vänta som spöke tills att ingen annan bil
   kolliderar."* A reset car must not get a collision box while it's inside another car. It waits as a ghost until no
   other car collides with it.

@@MEASUREMENTS@@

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
| EASY | 0.84 | 0.82 | 0.88 | 86 % | 2.2 | −0.20 | none | 0.60 | 0.50 | 0.45 |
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
- **Translucent, gently pulsing** (opacity 0.30–0.46, the car's paint pushed toward a cool cyan-white, no shadow).
- AI: derby AIs never target a ghost and don't treat it as an incoming threat. Race AIs don't block, follow or ram it, and a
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
- `src/modes/ghostLook.js` (new): the look is applied **from outside CarModel** (FIX-CARS is rebuilding CarModel). It
  traverses `car.object` and swaps every mesh to one per-car translucent `MeshStandardMaterial` clone, then puts each mesh's
  own material back (unless something else replaced it meanwhile). All clones share one shader program;
  `ghostPrewarmMesh()` is added to the scene during load so the event-load prewarm compiles it (removed at GO).
  **Lead / FIX-CARS:** nothing in CarModel is needed. If the new model swaps meshes in and out at runtime (LOD), the
  swap still covers every mesh that exists under `car.object` when the ghost starts.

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

@@FILES@@
