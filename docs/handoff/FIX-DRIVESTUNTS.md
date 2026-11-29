# FIX-DRIVESTUNTS: driving challenges (MOUNT MAYHEM hill climb, TIGHT SQUEEZE precision)

Branch `fix/drivestunts`. Product owner request (Swedish):

* *"hill climb (+ hinderbana innan)"* → **MOUNT MAYHEM**: an obstacle course, then a steep hill. Score = how high you get;
  reaching the summit gives a time bonus.
* *"precision: åka så fort man kan med låst fart genom hårda portar som blir mindre och mindre tills att de är lika breda
  som bilen"* → **TIGHT SQUEEZE**: the speed is locked, you only steer through hard gates that shrink until they are as
  wide as your car.

Both are **driving** challenges: the driver keeps his seat, no eject. They are stunt events (`kind: 'stunt'`), so the
lobby ONE EVENT stunt list, cup playlists, parallel play, the live leaderboard, results and ghosts all work unchanged.

## What you see

### MOUNT MAYHEM (`stuntId: 'hillclimb'`, unit pts)
* **Course** (straight, 12 m lane between sponsor walls, grandstands, flags, billboards):
  1. **Chicanes**: four hay-bale walls from alternating sides, 30 m apart. They block 6.4 m of the 12 m lane, so you
     weave. Cones on the wall tips, yellow arrows on the road.
  2. **Whoops**: three 0.7 m humps (small jumps at speed).
  3. **See-saw**: a funnel narrows the lane onto an 18 m plank on a pivot. Once you pass the pivot the plank tips forward
     (kinematic body, gravity-like swing, clunk + dust + shake) and you drive down the other end. Low walls along the
     first half stop you driving around it; you can still fall off the high half (no trap: the ground beside the far
     half opens onto the course after the see-saw).
  4. **Mud bath**: 30 m of slippery mud (`grass` grip 0.6) with brown spray from the rear wheels.
  5. **Narrow bridge**: a 3.6 m plank bridge, 1.2 m up, over the **gator pond**. Fall off and you crawl through the
     pond (`sand` drag) with splashes ("SPLASHDOWN! THE GATORS SAY HI"). Four cartoon gator heads watch from the water.
  6. **The hill**: 212 m of road from 3° to **48°** at the top, ~**89 m** high. Walls on both sides, a white line and a
     board ("30 M") every 10 m of height, a yellow line every 50 m, grassy flanks banded in two greens with a rocky band
     and a snow cap near the top, the summit arch, a checkered line, and a row of explosive barrels in front of the end
     wall ("summit fireworks" if you overshoot).
* **Score**: 10 points per metre of height reached (the road height at the furthest point you reached, so bouncing
  doesn't count). **Summit** = 10 × hill height + 400 + time bonus (`(72 − t) × 12`), e.g. 1641 at 42.3 s.
* **Attempt over**: summit, rolling back (backwards along the slope for 1 s), stalling on the hill (2.5 s), flipped
  (0.7 s on the hill, 1.3 s on the course), stuck on the course (7 s), the 66 s limit, falling off the world, or the
  reset key (retire).
* A pink **TO BEAT** line lies across the hill road at the leader's height. Every attempt plants a flag with name and
  score at the height reached (CPU and remote players too).
* `ctx.damageScale = 0.4` while it runs (hay walls should not wreck you).

### TIGHT SQUEEZE (`stuntId: 'precision'`, unit pts)
* **Speed lock**: throttle and brake are automatic (PI controller on `car.speed`, plus a gentle assist of at most
  3.2 m/s² on the body's forward velocity with wheels on the ground). You only steer; brake, handbrake and nitro are
  ignored. Measured: 55.0 / 70.0–70.3 / 85.1–85.4 km/h at the gates.
* **18 hard gates**, 40 m apart. Each gate is a low hazard-striped wall across the whole 34 m lane with an opening
  between two solid red/white posts (static colliders), a number board above it and yellow chevrons + kerbs on the road.
* **Openings** shrink geometrically from car width + 3.6 m to **car width + 0.3 m** (15 cm per side). The width is
  relative to the local car's `dims.width`, so every car gets the same challenge. Gate centres are seeded
  (`makeRng(seed + ':precision')`): a wide slalom at 55, smaller offsets at 70, and at 85 one small step (≤ 2 m) and
  then the last five gates in a straight line. (With lateral steps at 85 km/h the keyboard-steering test overshot by
  0.3–0.4 m against 15–27 cm of room and crashed at gate 14 every time; now it clears all 18 in 2 of 3 attempts.)
* **Speed steps up per section**: gates 1–6 at 55, 7–12 at 70, 13–18 at 85 km/h ("SPEED UP!"). Arches announce each
  section.
* **Crash**: the car's footprint (OBB from the physics body) touching a post or a wall inside the gate slab ends the
  attempt at once (sparks, clang, crowd "ooh", 0.9 s slow-mo). The car then really hits the post. Hitting the lane
  wall, flipping, or spinning round (facing backwards for 1.2 s, "WRONG WAY!") also ends it.
* **Score**: 100 per gate + up to 50 centre bonus (how close to the middle you crossed) + 500 for all 18. Max ~3500.

### Both
* 3 attempts, best counts. Attempt 1 starts at the event GO (with a fly-in camera along the course during the
  countdown); attempts 2–3 start after a 3-2-1 on the start line.
* After each attempt: score message with a joke title ("MOUNTAIN GOAT", "NEWTON SAYS NO", "THE GATE WON", "SURGEON'S
  HANDS"…), a 3D popup, a flag, an orbit camera around the car for 3.4 s, confetti for great runs.
* **HUD**: the shared stunt panel (title, attempt pips, LAST/BEST, leaderboard; phase label shows GATE x/18 or HEIGHT)
  plus a small overlay of my own (`driveHud.js`): a big counter (HEIGHT 23.4 M / GATE 7/18), a sub line (slope and summit
  height, or the gap width and points), a progress bar with your best (cyan) and the leader (pink), the attempt timer and
  a speed readout (precision: `LOCKED 70 KM/H`).
* **CPU drivers**: seeded per `(seed, stuntId, playerId)`, the same on every peer, revealed over time; the leader reports
  their results. Offline with no CPU players a "house crew" of 5 joins the leaderboard (like StuntMode).
* **Other humans**: `stunt:attempt` events → leaderboard rows + flags + a small feed line; **live ghosts** through the
  existing `StuntGhosts` (translucent car + name tag). When you are done the camera glances at the most interesting live
  ghost, otherwise a slow side-on camera sweep keeps the whole venue in view (the results screen shows it too).

## How it works
| File | What |
|---|---|
| `src/modes/stunts/drive/catalog.js` | `DRIVE_STUNTS` (id, name, desc, unit, `flow:'drive'`, hint, create), `isDriveStunt`, `getDriveStunt`. |
| `src/modes/stunts/drive/DriveChallengeMode.js` | `extends Mode`. Local car only, attempt flow (`ready → drive → over → … → done`), input (player or `--autodrive` autopilot, then `challenge.control()`), leaderboard, seeded CPU plans, `stunt:attempt` send/receive, flags, popups, intro/over/overview cams, ghost facade, results/isOver (same rules as StuntMode), HUD state. The challenge contract is in the file header. |
| `src/modes/stunts/drive/venue.js` | Shared venue kit on top of WORLD helpers (`createEnvironment` day preset, `BuilderSet`, `getTex`, `addBillboard`): ground slabs with physics surfaces, static boxes/trimeshes, kinematic bodies, grandstands, flag rows, painted banner arches, trees, tyre stacks. One draw call per material. Disposes everything. |
| `src/modes/stunts/drive/hillclimb.js` | MOUNT MAYHEM: profile table, course geometry, see-saw, mud/pond FX, PropSystem (cones, tyres, summit barrels; rebuilt per attempt in 4–10 ms), step/end rules, autopilot, scoring, CPU attempts. |
| `src/modes/stunts/drive/precision.js` | TIGHT SQUEEZE: seeded layout, gates, speed lock, OBB gate test, autopilot (pure pursuit on a smooth line through the gate centres), scoring, CPU attempts. |
| `src/modes/stunts/drive/driveHud.js` | The DOM overlay inside the HUD element (CSS injected once, text written only on change, bars via transforms). |

* **Ghost facade**: `StuntGhosts` reads `mode.phase` etc. The drive mode passes a small view object that maps
  `ready`/`drive` → `runup` and `over` → `scored` (streamed for 2.6 s), `done` → nothing. Wire format, channel `gst` and
  `stunt:attempt` payloads are unchanged. `landing:[x,z]` is where the attempt ended (flag position).
* **Prewarm**: every material (venue, gates, height boards, flag, label sprite) exists in the scene at load, so
  `Game._prewarm` compiles them behind the loading screen. A parked flag and label sprite cover the lazily created
  markers/popups. `src/render/prewarm.js` needed no change.
* **CCD**: nothing changed; the hill relies on the default full CCD (soft CCD can't climb > 25°, FIX-DERBY).
* **Time budget**: the session's stunt limit is 240 s. The mode wraps up at 219 s (`EVENT_TIME_LIMIT` 222). Hill
  attempts are capped at 66 s, precision at 75 s.

## Calibration (hill)
`--hillMax=<deg> --hillExp=<e> --hillLen=<m>` override the profile, `--hillStart=1` spawns at the final straight.
Full-course autopilot runs, max slope 50° (exp 1.5, 93 m):

| car | reached | speed at 70 m |
|---|---|---|
| vandal (RWD) | 83.2 m | 50 km/h |
| bug (FWD) | 85.7 m | 52 km/h |
| hauler (AWD) | SUMMIT, 42.7 s | 52 km/h |

At 60° (115 m) the vandal stopped at 74 m and the hauler at 88–92 m; at 40° everything summited at 54+ km/h (no
challenge). Shipped: **48°, exp 1.5 (~89 m)**: AWD summits, RWD/FWD need a near-perfect run.

## How to test
```
node build.mjs
npx electron . --quick=stunt --stunt=hillclimb --autodrive --driveLog --quality=low --width=960 --height=540 --exitAfter=215 --timeout=260
npx electron . --quick=stunt --stunt=precision --autodrive --driveLog --quality=low --width=960 --height=540 --exitAfter=160 --timeout=200
#   --driveShots=scratch/x   screenshots at every hill section, at 30 m height and 0.35/1.8 s after each attempt end
#   --driveLog               per gate: offset, room, points, speed vs lock; per hill section/10 m: time, speed, slope
#   --car=<id>               try other drivetrains (hauler AWD, bug FWD, vandal RWD)
#   --kbdSteer               the autopilot steers through a digital keyboard (Mode._kbdSteer: PWM taps + input.js smoothing)
#   --apClean                precision autopilot without its planned mistake (for --kbdSteer playability checks)
# host + join (ghosts, remote results):
npx electron . --instance=dsh --name=Hosty --host --autostart=12 --autoevent=stunt:precision --autodrive --netNoRtc --ghostLog --quality=low --width=960 --height=540 --noAttract --exitAfter=175 --timeout=230
npx electron . --instance=dsj --name=Joinette --join=lan --autodrive --netNoRtc --ghostLog --ghostFollow=20 --quality=low --width=960 --height=540 --noAttract --exitAfter=175 --timeout=230
# cup containing both (stunt-only; ds32 = longjump, hillclimb, precision with main's 6 circuits + 12 stunts. The playlist
# RNG also shuffles the circuits and the other stunts, so when the catalog changes pick a new seed with a node copy of
# SessionCore.makePlaylist):
npx electron . --quick=cup --events=3 --cupKinds=stunt --cupSeed=ds32 --ai=3 --autodrive --autoflow --quality=low --width=960 --height=540 --exitAfter=270 --timeout=800
```
The autopilot exercises every path: precision crashes on purpose at a random gate in some attempts (a lateral error
bump at a planned gate) and clears all 18 in others; the hill autopilot varies its line and hill throttle per attempt.

## Results (this branch)
All runs: one Electron instance at a time (two for host+join), muted, off-screen; `--quality=low --width=960
--height=540` unless noted. Screenshots are in `scratch/` (git-ignored).

**Single events, `--quick=stunt --stunt=<id> --autodrive`** (no errors in any run):

| event | attempt 1 | attempt 2 | attempt 3 | best | perf |
|---|---|---|---|---|---|
| precision | ALL 18 GATES! 3128 | ALL 18 GATES! 3131 | ALL 18 GATES! 3133 | 3133 | 59.3 fps avg, p99 20.6 ms |
| hillclimb | 84.1 M UP (rollback) 841 | 81.6 M UP (rollback) 816 | SUMMIT! 42.3 s, 1641 | 1641 | 59.9 fps avg, p99 20.1 ms |

Earlier runs with the autopilot's planned mistakes: precision `CRASH AT GATE 13` 1747, `CRASH AT GATE 17` 2343, etc.
Gate log (`--driveLog`): speed at the gates 55.0–55.7 / 70.0–70.3 / 84.9–85.4 km/h against locks of 55 / 70 / 85;
autopilot offsets within ±0.22 m (±0.04 m in the needle).

**Playability with keyboard steering** (`--kbdSteer`): precision (`--apClean`) cleared all 18 gates in 2 of 3 attempts
(3020, 3034) and crashed at gate 17 in the third. The hill climb got through every obstacle and reached 81.6 m.

**Host + join** (precision, both `--autodrive`, LAN, `--netNoRtc`):
- Ghost streams ran both ways at 13.4–15 Hz, ~8 kbps, playout delay 123–167 ms.
- Each side received the other's three attempts:
  - the joiner got `remote attempt Hosty #1 = 3099`, `#2 = 2140`, `#3 = 3086`;
  - the host got Joinette's 1434, 3088 and 3096.
- The leader (host) reported 7 CPU results, then its own. The event closed in the stunt grace window (Hosty 3099, Joinette
  3096).
- The joiner's camera (`--ghostFollow=20`) shows Hosty's translucent ghost with its HOSTY tag threading gate 9
  (`mpj_32.png`). The host frame shows the JOINETTE tag in the distance and Joinette on the live leaderboard (`mph_100.png`).

Repeated after merging main with **hillclimb**:
- Both sides summited 3 times with these instances' cars: Hosty 1690 / 1691 / 1691, Joinette 1690 / 1687 / 1685.
- Each side received the other's three attempts. The event closed with Hosty as the winner.
- Ghost rx was 15 Hz with a delay of ~131 ms. The ghost was seen on the hill at 48–50 m height next to the local car.
- The joiner's camera followed Hosty's tagged ghost (`mpj2_50.png`), and the host glanced at Joinette's ghost after
  finishing.

**Lobby**: `--host --lobbyEvent=stunt:hillclimb` shows `PLAY: ONE EVENT · EVENT: STUNT · STUNT: MOUNT MAYHEM` and
`NEXT UP · STUNT · MOUNT MAYHEM` (`lobby.png`). The stunt list comes from `EVENT_TYPES`, so TIGHT SQUEEZE is in it too.

**Cups**:
- `--uiTest`'s own cup playlist (merged build) was `race:boardwalk, stunt:precision, stunt:hillclimb,
  stunt:skipping, derby:scrapbowl`.
- Before the merge, `--quick=cup --events=3 --cupKinds=stunt --cupSeed=ds2 --ai=3` played hillclimb (best 852), longjump
  and precision (best 3113, CPU results 2165 / 1676 / 1226). It went through results → podium → menu with no errors.
  Draw calls stayed at 50–96 at 60 fps, and the heap was flat at 69 MB across the three loads.
- After merging main (FIX-FOREST), `--cupSeed=ds16` played darts, hillclimb (three summits, best 1684) and precision
  (CRASH AT GATE 10 1298 / ALL 18 GATES! 3101 / CRASH AT GATE 15 2001). It went through results → podium with no errors.

**Spike profile** (`--spikeProf`, hill climb, `--quality=high`, 1280x720):
- `newProgFrames=0`: no shader compiles after load.
- Attempt 1 (38 s): the only spike was one 12 ms frame at the attempt end (two label textures for the popup and the
  flag).
- A burst during attempt 2 hit unrelated subsystems at random (UI 58 ms, audio 41 ms, car 23 ms). That is the PC being
  shared with other agents' runs, not this code.
- The prop rebuild between hill attempts takes 4–10 ms, during the 3-2-1.

**After merging main again (FIX-AUDIO + FIX-EJECTSTUNTS, 12 stunts now):** FIX-EJECTSTUNTS'
`node src/modes/stunts/catalog.test.mjs` passes and lists both drive events. Over 200 seeds × 12-event cups it picks
hillclimb 153× and precision 150× (the eject stunts get 144–164), and ONE EVENT resolves both. On the final merged build:
- precision: 1310 / 1452 / 2488 (planned crashes at gates 10, 11 and 18), 60 fps, p99 17.1 ms;
- hillclimb: 68.8 m with that instance's car, 60 fps;
- `--uiTest` fails=0; session and ghost tests pass.
- `--quick=cup --events=3 --cupKinds=stunt --cupSeed=ds32 --ai=3 --autodrive --autoflow` played longjump, hillclimb and
  precision with no errors:
  - hillclimb: 71.4 / 71.4 / 68.7 m, and a CPU won it;
  - precision: CRASH AT GATE 12 1604 / ALL 18 GATES! 3148 / 3148;
  - then results → podium.

**Final build** (main merged again: FIX-PERF3, FIX-CARS, car-glass fix; fix/stuntflow was not in main yet):
- precision: CRASH AT GATE 7 881 / GATE 13 1711 / GATE 17 2304 (planned autopilot mistakes), 60 fps, p99 17.1 ms;
- hillclimb: 85.3 M / 86.2 M / SUMMIT! 42.0 s 1645, 60 fps, p99 17.2 ms;
- the prop rebuild between hill attempts takes 2.9–4.2 ms with PERF3's PropSystem;
- the new car models render on the course;
- `session.test` and `catalog.test` pass, and `--uiTest` reports `DONE fails=0`.

**Tests**: `--uiTest` → `DONE fails=0` (before and after merging main). `node src/net/test/session.test.mjs` → all
tests passed. `node src/modes/stunts/ghosts.test.mjs` → 49/49. `node src/modes/scoring.test.mjs` OK.

## Files touched outside `src/modes/stunts/drive/` (merge risks)
* `src/modes/index.js` (MODES, shared): +4 lines. Imports, `createMode` routes `kind 'stunt'` + a drive stuntId to
  `DriveChallengeMode`, and `EVENT_TYPES` gets the two entries (with `flow:'drive'`). FIX-EJECTSTUNTS (which only adds
  to `STUNTS` in `events.js`) is already merged into this branch without conflicts.
* `src/game/debug.js` (LEAD): the `--quick=cup` line passes `allowedKinds` (`--cupKinds=a,b`) and `seed` (`--cupSeed`)
  to `startCup`; one header line documents them. Both are undefined (old behaviour) when the flags are absent.
* Not touched: `StuntMode.js`, `events.js`, `Mode.js`, `Car.js`, `prewarm.js`, net code, UI code.
* **fix/stuntflow** (not in main when this branch was last merged): DriveChallengeMode does not import StuntMode.js. It
  only uses `stunts/ghosts.js` (through a phase-mapping facade: runup/scored), `stunts/art.js` (`makeLabelSprite`,
  `Disposer`, `canvasTexture`, `drawSignText`) and `modes/cams.js`. If stuntflow changes those signatures or the ghost
  phase names, adapt `_ghostView` in `DriveChallengeMode.js`.

## Known issues / requests
* **UI (`screens.js` QuickRaceScreen card)**: the chips say `3 ATTEMPTS · DRIVER LAUNCH` for every stunt. For
  `flow: 'drive'` entries (`MODES.EVENT_TYPES`) `3 ATTEMPTS · DRIVING CHALLENGE` would be right. `stuntList()` drops the
  `flow` field today.
* **UI (`data.js` KIND_TIPS / EVENT_KINDS stunt text)** describes only the eject stunts.
* **Precision is meant to be hard.** The last gates leave 15 cm per side at 85 km/h. The keyboard-emulated autopilot
  clears them in 2 of 3 attempts; human players will crash in the last section more often. That is the point, and every
  gate before it still scores. Knobs: `MARGIN1` (final room), `SPEEDS`, the layout amplitudes in `precision.js`.
* **Car choice matters on the hill.** Strong cars (AWD hauler, muscle cars) summit regularly with the autopilot; lighter
  RWD/FWD cars stop around 70–86 m. A summit is worth ≥ 1290 points against ≤ ~880 for a non-summit run. Knob:
  `TH1`/`TH_EXP` in `hillclimb.js` (test flags `--hillMax/--hillExp`).
* **Ghost widths**: everybody's gate openings are sized to their own car, so a remote player's ghost may "clip" a post
  of your narrower gate. Visual only.
* **Props reset**: cones/tyres/barrels on the hill course are rebuilt between attempts (4–10 ms during the 3-2-1).
* The summit "fireworks" barrels can blast a fast car after the attempt is already scored (cosmetic, 2 % damage).
