# FIX-EJECTSTUNTS: new eject stunts + darts review (branch `fix/ejectstunts`)

Owner request: *"nytt stunt: curling, field goal, dart, ring of fire, hill climb (+ hinderbana innan), ski jump, precision"*.
Hill climb and precision belong to FIX-DRIVESTUNTS. This branch adds the eject-style ones and reworks darts.

| id | Name | Venue | Unit / format | What you do |
|---|---|---|---|---|
| `curling` | **BROOM BROOM** | stadium + 204 m ice sheet | pts, `sum` of 3 STONES | Launch low onto the ice, slide into the house. **Hold GAS while sliding = SWEEP**, LEFT/RIGHT = curl |
| `fieldgoal` | **SPLIT THE UPRIGHTS** | stadium + moving goal posts | pts, `sum` of 3 KICKS | Over the crossbar, between the uprights. Posts at 60 / 85 / 110 m |
| `ringoffire` | **BLAZING HOOPS** | stadium + 3 burning hoops | pts, best of 3 | Fly through the burning hoops; brushing the flames singes the driver |
| `skijump` | **SNOW WAY!** | **own venue** (ski-jump hill) | pts, `sum` of 2 JUMPS | Roll down the inrun, eject at the table, fly past the K-point. Distance + style. **Hold GAS in the air = V-STYLE** |
| `darts` | BULLSEYE BLAST (reworked) | stadium | pts | The board now leans back facing the runway; you fly INTO it and stick |

All of them are in `STUNTS` (events.js), so they show up in the lobby ONE EVENT stunt list and in WRECK CUP playlists
automatically (`EVENT_TYPES` -> `eventCatalog()` -> `makePlaylist` / `singleEventDef`).

## Files
New (all mine):
- `src/modes/stunts/ev_common.js` — copy of events.js' private `baseEvent` (+ `staticBall`, movable fixed bodies,
  `combine:'min'` slippery colliders), velocity helpers, local-input helpers (`heldAction`, `steerInput`; never for
  autoplay), `makeCrowd` (instanced fans that hop on `cheer`), `venueCam` (test flag, below).
- `src/modes/stunts/ev_curling.js`, `ev_fieldgoal.js`, `ev_ringoffire.js`, `ev_skijump.js` (event + the ski-jump venue).
- `src/modes/stunts/catalog.test.mjs` — node test: every stunt is in `EVENT_TYPES`, in cup playlists and resolvable as
  ONE EVENT (real `SessionCore.makePlaylist` / `singleEventDef`).

Touched outside my new files (merge risk):
- `src/modes/stunts/events.js` — 4 import lines, 4 catalog entries at the end of `STUNTS`, `createDarts()` body
  rewritten, the darts catalog line (hint / aim / autoAngle). **FIX-STUNTFLOW also edits the darts catalog line**
  (`format: {type:'sum', rounds:3, noun:'DART'}` + longer desc): keep their `desc` + `format`, take my `aim`,
  `autoAngle`, `hint`. They did not touch the `createDarts` body.
- `src/modes/stunts/stadiumBridge.js` — `variant: 'skijump'` is routed to `buildSkiJumpVenue` (falls back to the
  stadium if it throws).
- No `src/render/prewarm.js` change was needed: every new material is created at event load (so the scene prewarm
  compiles it). The singe material is a clone of the shared character material (same program); flames, glow, hoops,
  ice, posts, snow are all in the scene before the prewarm. Verified: no new lazily created program.

## The events

### BROOM BROOM (curling) — `ev_curling.js`
- Ice sheet s = 10..214 m, 28 m wide, low bouncy side boards and a back board. House centre at **160 m**
  (rings 9 / 6 / 3.4 / 1.4 m). Hog line at 124 m. Centre-ice logo, hog/tee/back/centre lines, decorative stones and
  giant brooms.
- The ice collider has friction 0.02 with the `Min` combine rule, so the ragdoll (0.75) really slides. The slide is
  then driven by the event: drag 3.2 m/s² (1.8 while sweeping) on top of the ragdoll's own damping.
  - **Sweeping** = hold GAS (throttle) while sliding. Two brooms appear and scrub the ice ahead of the driver, with ice
    dust. As in real curling you can only extend a slide, never brake it.
  - LEFT/RIGHT = curl, 2.2 m/s² sideways.
  - Callouts: "HOLD GAS TO SWEEP!" (if you don't) and "SWEEP! SWEEP!".
- Three granite guard stones (dynamic, 170 kg). Their layout is seeded, `makeRng(seed:curling)`, so it is the same on
  every peer, and they are reset every attempt. Knocking one gives "TAKE-OUT!".
- Score: 100 on the button, falling linearly to 1 at the house edge, 0 outside (integer). Result texts: BUTTON!,
  RED/WHITE/BLUE RING, HOG LINE!, TOO LIGHT!, THROUGH THE HOUSE!, OFF THE SHEET!, WIDE!
- CPU: |gauss| · (8.5 − 5.5·skill) m from the button, plus an 8-18% blunder chance.
- Autoplay: `aimTarget` is a flat skip landing at 44-62 m. While sliding it sweeps whenever its no-sweep stopping point
  falls short of a sloppy target (house ± 4.5 m), and it curls toward a random line.
- Logs `[stunt] curling: stopped s= lat= r= sweepT=` per attempt (handy for tuning).

### SPLIT THE UPRIGHTS (field goal) — `ev_fieldgoal.js`
- Yellow gooseneck posts: crossbar at 10 m, uprights 18 m apart and 22 m tall, wind streamers, blue padding, an
  end-zone paint and a "ROUND n / xx M" sign.
- The posts move every round with `reset(attemptIdx)`: **60 / 85 / 110 m**, then +10 m per extra round (tie-breaks get
  harder). Round 3 needs a fast, well-timed launch (from the lip at 35 m/s 110 m is out of reach; perfect timing or a
  faster car makes it).
- Crossbar, uprights, gooseneck post and neck are real colliders: DOINK! / CLANG! CROSSBAR! (sound `clang`).
- Detection is the COM crossing the goal plane.
  - Good = above the bar and inside the uprights. "IT'S GOOD!" / "OFF THE POST AND IN!", with confetti from the
    upright tops.
  - Score = distance + up to 25 for splitting the uprights dead centre.
  - Fails: WIDE LEFT/RIGHT, UNDER THE BAR / OFF THE CROSSBAR, DOINK!, SHORT!
- CPU: success p = 0.95 − 0.24·round + 0.6·(skill − 0.6), plus 0.08 with mid-air hops, × runwayK.

### BLAZING HOOPS (ring of fire) — `ev_ringoffire.js`
- Three hoops, radius 5.5 m, at s = 30 / 60 / 90 on one reference arc (36 m/s, 34°). Heights come out at 21.5 / 23 /
  12.5 m. Hoops 2 and 3 get a seeded 1-2.5 m side offset (same on every peer) so steering matters.
- Look:
  - a glowing orange torus;
  - an additive glow ring;
  - 34 flickering flame cross-quads per hoop in one InstancedMesh (102 instances, matrices updated per frame);
  - striped circus poles with gold tips.
- Rim = 34 ball colliders per hoop ("TOASTED!" + clang).
- Score:
  - each hoop = 50 + up to 50 for a dead-centre pass;
  - all three = +50 "HAT TRICK OF FIRE".
- **Singe:** passing close to the flames or hitting the rim tints the driver's part meshes. It swaps in a darkened clone
  of the shared character material, restored on `reset`/`dispose` before the ragdoll returns to the kit pool. Each singe
  also leaves a little fire burst (`fx.fire`) and a grey smoke trail for ~3 s.
- Result quips: Medium rare / Well done / Extra crispy.

### SNOW WAY! (ski jump) — `ev_skijump.js`, own venue
- **Venue** (`buildSkiJumpVenue`, same return shape as the stadium):
  - Layout: +Z = downhill. Takeoff edge at (0, 65, 0). The outrun is at y = 0 (= `groundY`, so all of StuntMode's
    `groundY` clamps stay sane).
  - Inrun:
    - flat start platform with a start house and gate (car start ~189 m up the hill, y ≈ 132);
    - convex top arc, R 60 m;
    - straight section at 30°;
    - big concave transition, R 220 m (cars bottomed out and lost 10 m/s at R 95);
    - table at −10.5°;
    - red/white tower legs, sponsor walls (colliders).
  - Cars reach **~46-50 m/s** at the table, so launch speed is 40-42 m/s for every car.
  - Landing hill:
    - built from a nominal flight (41 m/s, 6°) minus a linearly tapering gap;
    - K-point **125 m**, hill size **145 m**;
    - 28° at K, so you get ~6 m of distance per degree of launch angle instead of a cliff;
    - then a smooth transition to the flat outrun at 205 m.
  - Groomed corduroy snow, blue 10 m lines, red K line, green HS line, distance boards (incl. K/HS boards) on both
    sides, sponsor boards, judges' tower.
  - Outrun: barrier, two grandstands and an end stand with ~700 instanced fans that jump on `show.cheer`, flags, a
    scoreboard driven by `show.setScreen`.
  - 260 snowy pines, valley walls. Physics: one trimesh for the deck and one for the terrain, plus a safety ground box.
- **Scoring:** distance points 60 + 1.8·(d − K), plus style from 5 judges (0-20 each, in 0.5 steps; the best and worst
  are dropped). Deductions:
  - flight form = the share of the flight flown in V-STYLE. A measured tumble was tried (torso angular velocity,
    spine angle) but it is dominated by flail/joint noise (±π swings within 0.2 s), so it was dropped;
  - landing posture (head below pelvis / upside down / sideways; upright gets a bonus);
  - landing softness (speed into the slope);
  - over HS, or a knuckle landing.
- **Hops** (FIX-STUNTFLOW's mid-air nudge) cost 1.5 style points each per judge (`mode._nudgeCount`, absent on older
  StuntModes): "Air-hopping on a ski jump? The judges frown." Otherwise two hops would push everyone past HS.
- **V-STYLE:** hold GAS in the air. It damps the body's spin and adds 0.6 m/s² of lift to StuntMode's flight carrier
  (`mode._carry.V.y`, guarded). Autoplay uses it for most of the flight.
- **Cameras patched for a sloped venue** (event `update()`; StuntMode's assume flat ground):
  - countdown fly-in from the outrun up to the start tower;
  - broadcast-style side camera during flight, offset-smoothed and kept above the snow;
  - StuntMode's impact/replay orbit clamped above the snow;
  - an orbit over the K-point for the done phase and for spectators.
- **Flags:** StuntMode plants flags at `groundY` (the outrun), so the event lifts every new marker onto the hill.
- Logs `[skijump] venue: ...` and `[stunt] skijump: landed d= upY= headUp= vn= vstyle=held/flight s`.

### Darts review (`createDarts` in events.js)
Before, the board lay flat on the grass at 96 m:
- invisible from the run-up and from the aim camera;
- you scored wherever the body touched down, then slid.

Now:
- **The board leans back 28° at s = 84, facing the runway, on yellow easel legs** — a big readable target from the
  run-up, through the LAUNCH ZONE arch.
- It has a disc collider. The hit point on the board face scores (board coordinates), and "aim higher = hit higher".
- The driver sticks in the cork (velocity killed for 2.5 s): THUNK!, confetti on a bullseye.
- Scoring rules, CPU spread and texture are unchanged. Autoplay targets ±3 m around the bull; autoAngle is now 26-34.

## FIX-STUNTFLOW assumptions (built against their WIP commit `3c8f417`)
- Catalog keys use their names (ignored by the current main StuntMode):
  - `format` — curling and field goal `sum` of 3, ski jump `sum` of 2 (like real ski jumping), hoops of fire default
    best of 3;
  - `runways: ['straight']` for the ski jump — the S-curve/obstacle course can't go on an inrun;
  - `crashAngle: 3, crashSpeedK: 0.72` for the ski jump — hitting the crash barrier at the table is a short knuckle
    jump, not a free 24° launch.
- `reset(attemptIdx, shot)`: only `attemptIdx` is used (field goal distance; tie-break rounds keep moving the posts
  back).
- `aiAttempt(rng, skill, idx, info)`:
  - field goal p + 0.08 with hops, × runwayK;
  - hoops p + 0.05 with hops;
  - ski jump + skill·6 m with hops;
  - curling ignores run-up variants.
- Their crash barrier is placed with `stadium.groundHeightAt`. The ski-jump venue returns the inrun / table height
  there, so the barrier sits on the table.
- StuntMode internals the events read (all optional-chained):
  - `mode.R`, `mode.ragdoll(.parts/.torso/.head/.pelvis)`, `mode.ragdollBodies()`, `mode.markers`;
  - `mode._carry` (V-style lift);
  - `mode._flightCam(.state.mode/.look)`, `mode._introCam/_introActive`, `mode._glance`, `mode.countdown()`,
    `mode.autoplay`, `mode.inputEnabled`, `mode.localCar`, `mode.spectating`.
  - If FIX-STUNTFLOW renames them, the ski-jump camera/flag patches degrade to StuntMode's defaults (no crash).

## How to test
```
node build.mjs
npx electron . --quick=stunt --stunt=<curling|fieldgoal|ringoffire|skijump|darts> --autodrive --exitAfter=100 --timeout=130
#   + --quality=low --width=960 --height=540 for quick runs
npx electron . --quick=stunt --stunt=skijump --venueCam=20,-60,90,120,0,40 --shots=4 --exitAfter=5 --timeout=40
#   --venueCam=s,lat,y,lookS,lookLat,lookY[,fromSec]: fixed camera in the landing frame (venue screenshots)
node src/modes/stunts/catalog.test.mjs   # real EVENT_TYPES + 200 cup playlists + ONE EVENT singleEventDef for every stunt
```

## Evidence
(final runs on the merged branch, autodrive, 3 attempts each, 0 errors — see the table below)

| Event | Attempt 1 / 2 / 3 (autodrive, merged branch) | Errors |
|---|---|---|
| BROOM BROOM | 57 (WHITE RING 3.9 m) / 83 (RED RING 1.5 m) / 88 (BUTTON!) — swept 7.0 / 3.8 / 4.4 s | 0 |
| SPLIT THE UPRIGHTS | 84 (GOOD, 60 m) / 110 (GOOD, 85 m) / 0 (SHORT! at 110 m) | 0 |
| BLAZING HOOPS | 0 (MISSED THE FIRE, held to the lip at 48°) / 56 (1 hoop) / 81 (1 hoop); earlier run 290 (HAT TRICK) / 177 / 180 | 0 |
| SNOW WAY! | 130.0 (137.5 m) / 104.7 (126.5 m) / 107.4 (123.0 m) after the final style change; lobby run 86.8 (108.5 m) / 116.8 (126 m) | 0 |
| BULLSEYE BLAST | 25 (OUTER BULL) / 3 / 0 (MISS); earlier run 50 (BULLSEYE) / 0 / 0 | 0 |

- Real lobby ONE EVENT path: `--host --ai=2 --lobbyEvent=stunt:skijump --autoevent=tournament` logged
  `[session] load-event #0 stunt:skijump`. The venue was built and the event played with 3 players (2 CPUs).
- Screenshots (scratch/, git-ignored), all looked at:
  - every venue from a `--venueCam` overview;
  - aim phase from the run-up (field goal posts / hoops / board / ski-jump inrun all readable);
  - flights: field goal over the bar ("IT'S GOOD!"), the burning hoops fly-through, ski-jump TV cam past the K-point,
    curling sweepers on the ice, the darts THUNK;
  - the ski-jump done-orbit with flags lifted onto the hill.
- Post-merge (main @ 6e9a1c8) smoke run: curling loads and scores (66, RED RING 3.1 m).

- Catalog/lobby/cup (node, real `EVENT_TYPES` + real `SessionCore.makePlaylist` / `singleEventDef`):
  - all 10 stunts are in `EVENT_TYPES`;
  - in 200 seeded 12-event cups each stunt is picked 176-187 times;
  - ONE EVENT `stunt:curling|fieldgoal|ringoffire|skijump|darts` resolves to itself.
- Perf, ski jump at 1280×720 high: 59.3 fps avg, 57-77 draw calls, ~150k tris.
- `node src/modes/stunts/ghosts.test.mjs`: 49 passed, 0 failed.
- `--uiTest`: DONE fails=0.
- `node src/modes/stunts/catalog.test.mjs`: all passed.
- Chromium prints `persistent_cache_sandboxed_file_factory ... Failed to open persistent cache files` when several
  test instances share the cache. That comes from Electron, not the game.

## Known issues / notes
- StuntMode's pain callouts include "FACE, MEET GRASS" on snow and ice. That list is in StuntMode, which is not my file.
- `FLIGHT_TIMEOUT` (14 s) can end a very long, fully swept curling slide a moment early. It scores where the driver
  is.
- Remote/CPU flags in darts stand under the tilted board (they used to stand on the flat board).
- The ski-jump distance is horizontal from the edge, not measured along the slope like real hills.
- Body english (LEFT/RIGHT) matters in field goal and hoops; autoplay never steers, so it misses offset hoops now and
  then (intended spread).

## Requests
- **StuntMode (FIX-STUNTFLOW / MODES):**
  - Optional event hooks: `event.flightCam?()`, `event.doneCam?()`, `event.introCam?()` and
    `stadium.groundAt?(x,z)` for flags, popups and the arc preview. The ski jump would then not need to swap camera
    overrides or lift markers from outside.
  - Pain callouts per surface (snow / ice).
