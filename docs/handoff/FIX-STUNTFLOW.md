# FIX-STUNTFLOW: mid-air hop, crash barrier, run-up variants, rounds + tie-breaks (branch `fix/stuntflow`)

Product owner asks (stunt events):
1. *"I event (stunt) så ska det finnas en nudge (ctrl) när man är i luften så får gubben att hoppa uppåt lite."*
2. *"Ingen autolaunch, istället ett stopräcke längst ner så att bilen tar tvärstopp och gubben flyger ut."*
3. *"Stunt- och eventbanornas startramp kan ibland vara en S-kurva eller ha objekt i vägen så att man måste sicksacka ner."*
4. *"Bowlingen och andra sporter där det blir jämt får det vara flera omgångar på rad."*

All four are in, generic for every stunt event (existing six + the ones FIX-EJECTSTUNTS registers), deterministic across
peers, no wire-format / PROTOCOL_VERSION change.

## Files
| File | What |
|---|---|
| `src/modes/stunts/StuntMode.js` | flow: no auto-launch, crash launch, TIME! timeout, mid-air hop, run-up variants + autopilot line, series/tie-break bookkeeping, HUD fields, test hooks |
| `src/modes/stunts/format.js` (new) | scoring formats (best / sum / bowling frames) + tie-break rules, pure functions |
| `src/modes/stunts/format.test.mjs` (new) | `node src/modes/stunts/format.test.mjs` (41 checks) |
| `src/modes/stunts/runway.js` (new) | `pickRunway` (seeded variant), `RunwayLine` (autopilot line), `ObstacleCourse`, `CrashBarrier` |
| `src/modes/stunts/events.js` | bowling = real frames (leftover pins for ball 2), darts/hoops = sum of 3, CPU retune (hops, run-up), interface doc |
| `src/world/stadium.js` | `runway: {kind:'scurve', amp, dir}` option bends the run-up; `st.runway` description |
| `src/ui/hud.js` | stunt panel only: round label, LAST + BEST/TOTAL/PINS, bowling scorecard, TB badges, hop prompt + pips, tie-break prompts, run-up hint, "before the wall" |
| `src/ui/screens.js` | 4 surgical lines: results column header (BEST/TOTAL/PINS) + TB badge, loading-screen sub per format, pause-menu round label |
| `src/ui/data.js` | stunt loading tips + help line (hop, wall, rounds) |
| `src/modes/index.js` | `EVENT_TYPES` stunt entries carry `format` + `sub` (one line) |

## 1. Mid-air hop ("nudge")
- While the driver flies (phase `flight`, before touchdown, from 0.12 s after the launch), a **new press** of the eject
  key (Ctrl / N / pad A, or E / pad RB — the same key that launches) adds **+3.5 m/s straight up** to the flyer's centre
  of mass. **2 hops per flight** (`NUDGE_MAX`), at least 0.3 s apart (`NUDGE_GAP`).
- With the flight carrier on (normal case) the hop is added to the carrier's ballistic velocity (`K.V.y`), so the whole
  ragdoll moves rigidly and the arc stays exact; after the carrier handed over (bounces) it is added to every body.
- A key still held from the run-up / a crash must be released first (`_needRelease`), so holding through the barrier
  never fires a hop.
- Feedback: white dust puff + an expanding white ring under the flyer (one reused mesh created at load, so the prewarm
  compiles it), `whoosh` + a soft `nitro_burst`, tiny camera shake, callout `HOP! ●○` / `BOING! ○○` ..., HUD prompt
  `TAP CTRL TO HOP!` with `HOPS LEFT ●●`.
- Effect size: a hop at the apex of a long jump adds ~0.3 s of air (~9 m); early on the way up up to ~0.5 s (~15 m); just
  before landing almost nothing. High jump: a hop shortly before the bar lifts the crossing ~1.5–2 m. Body english
  (steer / lean) is unchanged.
- Autoplay hops like a decent human: short of the event's target → hop (ballistic estimate), distance events → hop after
  the apex.
- CPU retune for the extra air: long jump `+10·skill` m, high jump `+3·skill` m.

## 2. Crash barrier instead of the auto-launch
- **Removed:** the automatic aim/launch at the lip, on the 25 s time limit, and when the car fell off (`_enterAim('lip'|
  'time'|'fell')`) and the held-through "LIP! AUTO-LAUNCH". The only way into the slow-mo aim is holding the key.
- **CrashBarrier** (`runway.js`): a solid buffer stop on the kicker lip (face at landing-frame `s = -1.4`): steel posts
  down to the field, red/white chevron beam, yellow foam cushions (squash + spring back on impact), sign
  `EJECT BEFORE THE WALL!`, one static cuboid collider (the car can never pass, whatever the detection does).
  Height = `stadium.groundHeightAt` at the face. Width = `stadium.runway.halfWidth`, else probed from `groundHeightAt`
  (the deck edge, e.g. the ski jump's 10 m inrun), else 8 m. On a high deck the posts stop 7 m below it.
- **Crash launch** (`StuntMode._checkBarrier` / `_crashLaunch`): every fixed step before the physics step, if the car still
  has its driver and its nose would reach the barrier face this step:
  - the car stops dead (tiny bounce back + the rear kicks up a little), front crumple damage (`applyDamage`, max 0.32 —
    never a wreck), sparks along the barrier, dust, yellow foam + grey chunks, `crunch_heavy` + `clang` (+ `wrecked` above
    18 m/s) + `crowd_ooh`, camera shake 0.35–0.9, 0.45 s of 0.35× slow-mo, callout (`CRASH LAUNCH!`, `BUFFER STOP BUFFET!`...)
    with the lesson `RELEASE CTRL BEFORE THE WALL = WAY FARTHER`;
  - the driver is thrown out over the barrier at **24° ±3°** (`CRASH_ANGLE`) with **0.8×** (`CRASH_SPEED_K`) the launch speed a
    release would have had (no PERFECT bonus), scaled down for slow bumps (`clamp(v/20, 0.25, 1)`). The ragdoll passes
    through statics until it is past the lip (the existing kicker ghosting), so it clears the barrier.
  - works the same when the key is held into the wall (slow-mo aim) and when it was never pressed.
- A good release stays clearly better (measured below): long jump crash ~63–71 m vs releases ~85–125 m (best
  human-like late release ~130–150 m); darts / hoops / high jump crashes land at ~60 m = 0 points; skipping crash = PLOP.
- **Timeout:** a run-up that hasn't reached the barrier after 25 s ends with `TIME!` and scores 0 (`_timeUp`); the
  attempt is sent to the other peers like any other, then the next attempt starts. Dropping off the runway during the
  run-up respawns at the top (the clock keeps running); during a held aim it launches at the current angle.
- Holding for 9 s of real time in the aim (car stuck) still launches at the shown angle (safety, not an auto-launch).

## 3. Run-up variants
- `pickRunway(def, stunt)` (`runway.js`): `makeRng(seed:runway:stuntId)` → **straight 40% / S-curve 30% / obstacles 30%**;
  identical on every peer and for every attempt of the event. A stunt can restrict it (`runways: [...]`), `--runway=<kind>`
  forces one for tests.
- **S-curve** (built by the stadium, `stadium.js`): the run-up centreline bends between z = 44 and 236 (`cx(z) = A·2sin²(πu)cos(πu)/0.77`,
  a left lobe then a right lobe, zero slope at both ends), amplitude 12–16 m (seeded, either side first). Road, skirts,
  physics trimesh, guard-wall visuals **and colliders**, tower supports, bunting and the runway billboards follow it. The
  last ~95 m (the whole eject zone + kicker) is always straight. Centreline radius ≥ ~40 m; a racing line that uses the
  16 m of road is much straighter, so a clean line keeps nearly full speed (autopilot lip speed 42 m/s vs 42.7 straight).
- **Obstacle slalom** (`ObstacleCourse`): 6 staggered gates between the tower top and the eject zone (s = −270…−104,
  ~33 m apart), each filling the 16 m road except a 5.8–6.5 m gap off the centre line (gaps alternate sides). Themes:
  cones (7 kg), oil barrels (40 kg), hay bales (110 kg), water barriers (140 kg), and mixes; ~30–40 obstacles, 4 instanced
  draw calls. They are dominance −1 dynamic bodies (they can never push the car, like WORLD's light props); Car.js'
  swept-body query calls our `carHit`, which only queues it (no Rapier writes inside the query, FIX-PERF3's rule);
  `fixedStep` the same step → the obstacle is kicked clear (car-transparent for 0.3 s so CCD can't clamp the
  car) and the car loses **3.5 % (cone) / 7 % (barrel) / 10 % (hay, barrier)** of its speed, with a callout
  (`CONE ZONE! -4% SPEED`, `HAY THERE!`...), sound and chips. Straight down the middle hits ~1–2 per gate (≈ −40…−60 %
  speed); a clean weave hits none. Positions reset every attempt. They are NOT WORLD PropSystem props (no prop-break sync
  into other players' stadiums).
- `RunwayLine` = the line the `--autodrive` autopilot follows (pure pursuit, look-ahead 8 m + 0.42·v, lifts in bends tighter
  than √(13/κ)): S-curve racing line (centre × (1 − 5.8/A)), or a cosine slalom through the inner part of each gap (2.05 m
  from the gap edge).
- CPU stuntmen pay for the variant too: `runwayCpuK` = 0.96 (S-curve) / 0.95 (obstacles) on long-jump and skipping
  distances (passed to `aiAttempt` as `info.runwayK`).
- HUD: countdown/run-up hint `S-CURVE RUN-UP! HOLD A CLEAN LINE` / `OBSTACLES! WEAVE THROUGH THE GAPS`, obstacle hits in
  the phase line (`HITS 2`).

## 4. Rounds + sudden-death tie-breaks
- `format.js`: a stunt declares `format` in `STUNTS` (default best of 3):
  | Event | Format | Score |
  |---|---|---|
  | long jump, high jump, skipping (+ new events by default) | `best`, 3 attempts | best attempt |
  | **bowling** | `bowling`, **3 frames** | real ten-pin: 2 balls per frame (knocked pins are swept away before ball 2), strike = 10 + next 2 balls, spare = 10 + next ball, the 3rd frame gets fill balls; max 90, 3–7 balls |
  | **darts** | `sum`, 3 darts | total |
  | **hoops** | `sum`, 3 shots | total |
- **Tie-break (every format):** once every contender's regular series is complete (connected, non-spectating humans +
  every CPU — CPU series are seeded and known up front), if the TOP total is shared the tied players play sudden-death
  rounds: one attempt each (bowling: one ball at a full rack), highest wins, still tied → next round, max 3
  (`TB_MAX`, then a shared win). Lower places are never tie-broken. `tieState()` is a pure function of the shots, so every
  peer reaches the same decision whatever the arrival order.
- **Parallel multiplayer:** a peer reports its result (`localFinished`) only when it is final: not in the tied group, or
  the tie-break is decided. Tied humans get `TIE-BREAK!` and a new run-up (attempt number continues, so their ghost
  streams as a new attempt); everyone else waits and the spectator glance follows the tied players' live ghosts. Session
  ranking: score = series total, equal scores ordered by the reported `rank` (computed after the tie-break) — the
  session already sorts stunts by `[score, rank]`.
- **CPU:** every regular shot is decided at load from `makeRng(seed:stunt:stuntId:playerId)` through the format
  (`nextShot` → `aiAttempt(rng, skill, idx, info)` with `info.standing` for bowling) and revealed over time (~20 s per
  shot); a CPU's tie-break shot comes from `makeRng(...:tb:k)`, revealed 8–17 s into the round (instantly when only CPUs
  are tied).
- `stunt:attempt` payload gained `tb` (tie-break round, 0 = regular) and `total` (old builds ignore them).
- Event time limit = `max(190, min(232, 60 + maxShots·24))` s → 228 s for bowling (session hard limit for stunts: 240 s).
- Labels: HUD round label (`FRAME 2/3 · BALL 1`, `FRAME 3/3 · BONUS BALL`, `DART 2/3`, `TIE-BREAK 1 · SUDDEN DEATH`),
  `LAST 7 PINS` + `PINS 47` / `TOTAL 125` / `BEST 98.4 M`, bowling scorecard (marks `X`, `7 /`, `9 -` + running totals),
  leaderboard column header (BEST / TOTAL / PINS) and a pink `TB` badge on players who played a tie-break; callouts
  `STRIKE!` / `SPARE!`, `TIE-BREAK!` `SUDDEN DEATH: YOU vs DALE`, `YOU WIN THE TIE-BREAK!` / `DALE WINS THE TIE-BREAK`
  / `DEAD HEAT!`, jumbotron; results screen column `PINS` / `TOTAL` / `BEST` and a `TB` badge on the tie-break winner;
  loading screen `STUNT SHOW · 3 FRAMES · STRIKES & SPARES COUNT`.

## Event-interface hooks for stunt authors (FIX-EJECTSTUNTS & co.)
Everything is optional and backward compatible; an event written against the old interface gets: best of 3, all three
run-up variants, the crash barrier, hops, tie-breaks.
```
STUNTS entry (events.js):
  format:      { type: 'best'|'sum'|'bowling', rounds | frames, noun: 'DART', tiebreak: false }   default best of 3
  runways:     ['straight', 'scurve', 'obstacles']   allowed run-up variants (default all)
  barrier:     false                                 no crash barrier (default on)
  crashAngle:  deg (default 24), crashSpeedK: 0..1 (default 0.8)   how the barrier throws the driver
event object:
  reset(attemptIdx, shot)            shot = {round, ball, fresh, standing, fill, label, tb?}; fresh=false = only the pins left
  aiAttempt(rng, skill, idx, info)   info = shot info + {runway, runwayK, nudge:true}; return {score, s, lat}
  result(R) -> {score, ...}          score of THIS shot (sum formats add it up; bowling = pins this ball)
```
Nothing else is needed for the hop or the barrier: they live in StuntMode. The barrier sits at landing-frame s ∈ [−1.4, −0.3]
on the lip; if a new event has no kicker / launches differently, set `barrier: false`.

## Results (evidence: logs + screenshots in `scratch/` of the worktree, git-ignored)
**Crash barrier vs release** (long jump, same build): crash launches 63.6 / 66.9 / 68.2 / 71.0 m (barrier hit at 26–41 m/s,
thrown at 21–27°, 0–2 hops); autoplay releases 84–123 m (it often lets go 15–35 m early, from ground level); a late
release at ~40° near the wall + 2 hops ≈ 135–150 m. Target events: crash → darts MISS (lands ~55 m), hoops AIR BALL (5),
high jump BONK (0), skipping PLOP (0), bowling 3–4 pins via a slide. Screenshots `s1_crash1_*.png`, `hq_crash1_*.png`
(1280×720 high: sparks, foam chunks, glass, crumpled nose, red/white beam + yellow cushions + "EJECT BEFORE THE WALL!").

**Hop:** `nudge #1 at t=1.78 y=22.1 s=49.8 vy -1.3 -> 2.2 carrier=true left=1` / `#2 ... left=0`; long-jump releases with
two hops landed 123 m vs 91–103 m without; `s1_hop1_250.png`, `m3h_hop2_250.png` (white ring under the flyer, `AIR JUMP! ●○`,
`TAP CTRL TO HOP! HOPS LEFT ●○`).

**`--stuntKeyTest` (real ControlLeft events):** attempt 1 press at 69.9 m → slow-mo 0.25 → meter turned at 59.7° → release →
`launch angle=16.1 (hud showed 16.1) how=release`, taps at 0.70 s and 1.30 s of flight → `nudge #1`, `nudge #2`
(`HOPS: taps=2 nudgesUsed=2`); attempt 2 held → meter turned 3× → `CRASH into the barrier at 40.7 m/s (held through)`,
no hop while held, keyup + tap → `nudge #1`; attempt 3 never pressed → `CRASH ... (never pressed)`.

**Run-ups:** S-curve (`sc_1.5.png` from the intro cam, `sc_9.png` in the bend): autopilot 42.0 m/s in the eject zone vs 42.7
straight. Obstacles (`ob_start.png`, `hq_7.5.png`, `hq_8.6.png`): 32–39 obstacles in 6 gates; the autopilot weaves with 0–1
hits (`obstacle hit hay at s=-138 car 26.8 m/s`); before the margin fix it clipped 2 per run (−10…−13 %).

**Rounds + tie-breaks:**
- Bowling, real scoring (autoplay, obstacles): `FRAME 1/3 · BALL 1` 2 pins → `BALL 2` 4 → ... 6 balls, total 18.
- Offline bowling vs the house crew, `--stuntScore=10 --cpuScore=10`: everyone 90 after 5 balls (X X XXX) → `TIE-BREAK round 1`
  (6 players) → local STRIKE vs CPU 4–6 pins → `YOU WIN THE TIE-BREAK`, rank 1.
- Offline darts, all 150: local T20 = 60 wins round 1; another run local MISS → out (`final (not in the tie-break)`), the
  CPUs' rounds 2+ settle at once.
- **Host + join** (2 instances, `--stuntScore` forced ties, `--cpuScore=0`): darts — both 150 → round 1 host MISS 0, P2 OUTER
  BULL 25 → `winner=P2` on BOTH peers, session winner P2. Bowling (obstacle run-up) — both 90 → round 1 host STRIKE, P2 7
  pins → `winner=host` on both, host rank 1 / P2 rank 2, session `winner=Host`. Screenshots `m3j_tb1_600.png`
  (`TIE-BREAK! SUDDEN DEATH: YOU vs HOST`, scorecard F1 X 30 / F2 X 60 / F3 XXX 90, `PINS` column, TB badges),
  `m3h_tbdone1_600.png` (`YOU WIN THE TIE-BREAK!`).
- `TIME!`: never driving → `attempt 1 scored 0 (TIME!)` at 25.0 s, ×3, `final`, event over (never stuck).

**Other:** `--spikeProf` stunt run with obstacles + crash + hops: `newProgFrames=0`, p99 17.4 ms. `--uiTest` fails=0.
`node src/modes/stunts/format.test.mjs` 41/41, `ghosts.test.mjs` 49/49, `src/net/test/session.test.mjs` all passed.

### Post-merge with fix/ejectstunts, fix/perf3, fix/cars, fix/forest, fix/audio (final)
- Merge conflict: only the darts catalog line (kept their `aim`/`autoAngle`/`hint`, our `desc`/`format`).
- Changes after the merge:
  - **The crash barrier fits narrow decks.** Its width is probed from `groundHeightAt`, so on the ski jump it spans the
    10 m inrun. On a high deck its posts stop 7 m below it.
  - **Obstacle smacks are queued** out of Car.js' shape query and applied in `ObstacleCourse.fixedStep`
    (FIX-PERF3's rule: no Rapier writes inside the query).
  - **Sum totals are rounded** to 0.01 (the ski jump had shown `297.29999999999995`).
  - **CPU tie-break shots use the next attempt index**, like a human's tie-break attempt. Field goal moves its posts back
    per attempt, so CPU tie-breaks there were scored at attempt 51 (always 0).
- All 10 stunts with `--autodrive` at low quality, one at a time: 0 errors.
  - Every event shows its series label: `JUMP 1/2`, `STONE 1/3`, `KICK 1/3`, `DART 2/3`, `SHOT 3/3`,
    `FRAME 3/3 · BALL 2`.
  - Barrier crashes happened in hoops, field goal, ring of fire and darts.
  - Hops happened in every event except skipping (autoplay doesn't hop there).
  - Obstacle hits happened in darts and skipping (queued path).
  - One CPU-only tie-break (bowling, Bob 8 vs Hannah 9) settled at once.
  - Ski jump with `--autoCrash=never`: `CRASH ... thrown at 2.7 deg`, a 37 m knuckle jump (its `crashAngle: 3`). The
    barrier sits on the table, as wide as the inrun (`skc_crash1_50.png`).
- `--stuntKeyTest`: release at the HUD angle (16.0 = 16.0) plus 2 taps → 2 hops. Held into the wall → crash, no hop
  while held, release + tap → 1 hop. Never pressed → crash.
- `--uiTest` fails=0. `catalog.test` all passed. `format.test` 41/41. `ghosts.test` 49/49. `session.test` all passed.

### Second merge (fix/aighost, fix/derby2, fix/drivestunts)
- Conflicts:
  - `screens.js`: line endings changed on main, so the whole file conflicted. I took main's file and re-applied my 5 lines.
  - `modes/index.js`: drive stunts kept, the format/sub stunt line kept.
  - `StuntMode.js` CPU planner. FIX-AIGHOST's CPU levels are wired into my format-based planner:
    - `stuntCpuSkill(skill, this.cpuSkill)` scales every CPU stuntman's skill.
    - `StuntCpuAdapter` (ADAPTIVE) adjusts each CPU shot as it is revealed (`_cpuScore`). It is not used for bowling,
      whose frames were generated from the seeded shots.
    - Once every human's series is complete, `_settleCpu()` recomputes all CPU shots with the full data before the
      tie-break decision, so every peer decides on identical totals.
    - Player rows expose `scores` as an alias of `shots`, which is what the adapter reads.
- Third merge (fix/touch, fix/web):
  - Only `debug.js` conflicted: both flag-doc blocks kept, plus main's import line.
  - fix/touch's touch `EJECT` key label in the hud.js stunt prompt merged cleanly with my prompt changes.
  - The `StuntCpuAdapter` hook is kept (see above).
- Final batch on the fully merged branch: see "Final verification" below.

### Final verification (fully merged branch, main @ b7299eb + this branch)
- All 10 stunts with `--autodrive`, low quality, one at a time: **0 errors**, every event completed.
  | Event | Shots → result |
  |---|---|
  | longjump (obstacles) | 84.4 / 57.9 (crash) / 86.1 m |
  | highjump (S-curve) | 21.0 / 26.4 / 41.8 m |
  | darts | 25 + 0 + 0 |
  | hoops | 129 + 33 + 168 = 330 |
  | skipping | 510 / 481 / 784 |
  | curling | 40 + 49 + 0 |
  | fieldgoal | 84 + 108 + 134 = 326 |
  | ringoffire | 129 / 0 (crash) / 145; a CPU-only tie-break (Kate 294 vs Hannah 329) settled at once |
  | skijump | 144 + 183.2 = 327.2 |
  | bowling | 3 frames, 6 balls incl. 2 crash balls, 13 pins |
- `--stuntKeyTest`:
  - attempt 1: release at the HUD angle (16.2 = 16.2), then 2 taps → 2 hops;
  - attempt 2: held → crash at 34.4 m/s, no hop while held, release + tap → 1 hop;
  - attempt 3: never pressed → crash.
- `--uiTest` fails=0. `catalog.test` all passed. `ghosts.test` 49/49. `format.test` 41/41. `session.test` all passed.
  `difficulty.test` all passed.

## How to test
```
node build.mjs
node src/modes/stunts/format.test.mjs
npx electron . --quick=stunt --stunt=<id> --autodrive [--runway=straight|scurve|obstacles] --exitAfter=95 --timeout=130
npx electron . --quick=stunt --stunt=bowling --autodrive --exitAfter=175 --timeout=230         # 3 frames
npx electron . --quick=stunt --stunt=longjump --stuntKeyTest=scratch/k.png --exitAfter=90 --timeout=120
```
New test flags (all in `StuntMode`): `--runway=<kind>` force the run-up; `--autoCrash` (autoplay holds into the barrier
every attempt) / `--autoCrash=never` (never presses: crash at full speed); `--stuntScore=N` every REGULAR local shot
scores N (forces ties; the run is still played); `--cpuScore=N` every regular CPU shot scores N; `--cpuTbScore=N` CPU
tie-break shots; `--stuntShots=<prefix>` screenshots of the crash / hop / tie-break / scored moments; `--keyDebug` logs the
autoplay key path. Log lines: `[mode] stunt: CRASH into the barrier ...`, `nudge #n ...`, `obstacle hit ...`, `attempt N
scored X ... total= shots=[...]`, `TIE-BREAK round k: group=[...] need=[...]`, `TIE-BREAK decided ...`, `final (...)`.

`--stuntKeyTest` (real DOM key events): attempt 1 press in the zone → hold 2.6 s → release → **two taps in the air = two
hops**; attempt 2 press and keep holding → **crash launch** (no hop while still held) → release in the air → tap = hop;
attempt 3 never press → crash at full speed.

## Known issues / notes
- Autoplay is deliberately imperfect: ~10 % of attempts hold into the barrier and ~7 % never press (crash paths stay
  exercised), and it sometimes lets go 15–35 m early. Its scores are not a measure of what a human can do.
- Ghost cars of other players drive through your obstacles without knocking them (ghosts are visual only).
- A tied human who disconnects is dropped from the tie-break group. A peer that stays "connected" but never sends its
  tie-break attempt makes the others wait until the event time limit (190 s, bowling 228 s), then everyone reports.
- Only the top position is tie-broken; lower ties are ordered by best single shot, then player id.
- `--stuntScore` / `--cpuScore` / `--cpuTbScore` must be identical on every instance of a test (CPU plans must match).
- The crash barrier assumes a kicker lip at landing-frame s = 0 (both stadium builders). An event that launches some
  other way should set `barrier: false`.
- Bowling's 7 balls + up to 3 tie-break rounds fit in the 228 s mode limit (session hard limit 240 s); a tie-break that
  would run past it is cut and everyone reports at limit − 3 s.
- The bowling scorecard and the leaderboard header use inline styles inside the stunt panel (no styles.js change);
  checked at 960×540 and 1280×720.

## Requests to other modules
- **AUDIO:** a cartoony "boing/pfft" one-shot for the hop would beat `whoosh` + `nitro_burst`; a crowd "ooooh" swell for
  the tie-break announcement.
- **UI:** the scorecard / `TB` badge inline styles could move into `styles.js` (`.wk-stunt .card`).
- **FIX-EJECTSTUNTS / new stunt authors:** see "Event-interface hooks" above (`format`, `runways`, `barrier`,
  `crashAngle`, `reset(idx, shot)`, `aiAttempt(rng, skill, idx, info)`).

## Files touched outside src/modes/stunts (merge risk)
`src/world/stadium.js` (runway block + `st.runway`, bunting/billboard positions), `src/ui/hud.js` (`_stunt()` only),
`src/ui/screens.js` (4 lines: results header + TB badge, loading sub, pause label, `stuntList` sub), `src/ui/data.js`
(stunt tips + help line), `src/modes/index.js` (EVENT_TYPES stunt line), `src/game/debug.js` (2 comment lines),
`docs/handoff/MODES.md` (one pointer line).
