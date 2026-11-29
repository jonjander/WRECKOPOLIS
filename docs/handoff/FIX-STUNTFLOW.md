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
| `src/modes/stunts/format.test.mjs` (new) | `node src/modes/stunts/format.test.mjs` (40 checks) |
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
  swept-body query calls our `carHit` → the obstacle is kicked clear (car-transparent for 0.3 s so CCD can't clamp the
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
