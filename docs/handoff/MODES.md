# MODES handoff (src/modes/*)

## What's here
| File | What |
|---|---|
| `Mode.js` | Base class: lifecycle contract (header), car spawning, AI creation for every car this peer owns that isn't the local player's, ownership changes (`session:changed` → `replicator.setOwner` + AI takeover/hand-back), countdown beeps + `mode:go`, respawn (reset key / out of bounds / `track.isInWater?.()` / flipped or `car.needsRespawn` / AI `wantsReset`) with a 2.2 s **ghost period** (car-car collisions off via collision groups + blinking; remote peers ghost too via replicator event `mode:respawn`), wreck → "WRECKED!" → repaired respawn after 3 s, crash ejection → chase cam on the ragdoll → respawn + `car.restoreDriver?.()` after 3.6 s, score sync (`mode:score` replicator event, 1 Hz, online only), minimap, common HUD fields, test hooks. |
| `RaceMode.js` | Circuit race (+ PERFECT START launch mini-game shared with derby: hit the throttle in the last 0.5 s of the countdown for nitro; TAKING THE LEAD! / PHOTO FINISH! callouts): progress = unwrapped TrackPath distance (hinted `getClosest`), checkpoints passed **in order by progress** (shortcuts / missed gates never break laps, reversing never counts), laps, best/last lap, positions, split-time gaps, wrong-way (`WRONG WAY!`), DNF timer (45 s after first finisher, in HUD), hard time cap, finish → spectator cam + autopilot, results. Reports results for AI/disconnected cars this peer owns. |
| `DerbyMode.js` | `derby` in an arena (default `scrapbowl`): 3:00, wrecked or ejected = out → spectate, last car standing wins, otherwise points = damage dealt×1000 + takedowns×500 + survival s×5 + tricks/10. AIs get `ai.behavior = 'derby'`. Respawn on flip/out-of-bounds at the free spawn point farthest from others (damage kept). |
| `AttractMode.js` | Menu background (`kind:'attract'`): endless AI race on a random circuit, **rolling start** (cars strung out in a pack at speed, so the menu is lively from frame one), aggressive AIs, quick respawns, silent (no messages/beeps/score events), never over. Camera is set by Game. |
| `scoring.js` | `ScoreKeeper` (THPS combos) used by race/derby: BIG AIR/HUGE AIR/MOON SHOT, BARREL ROLL, FRONT FLIP/BACKFLIP, 360 HELICOPTER…900 TUMBLE DRYER (rotation integrated in car-local frame while airborne, awarded on clean landing), DRIFT/SIDEWAYS SUNDAY/TIRE SHREDDER/SMOKE MACHINE, NEAR MISS/PAINT SWAP (+`car:nearmiss`), SLAM/T-BONE/REAR-ENDER/HEAD-ON HUG/SIDESWIPE (+MEGA), TAKEDOWN!/SCRAP DELIVERY (victim wrecks ≤3 s after your hit, credit = last attacker), per-prop names (MAILBOX BASEBALL, HYDRANT HAVOC, LIGHTS OUT…)/DESTRUCTION SPREE/ONE-CAR APOCALYPSE, BLAST RADIUS (explosion source resolved through car / `source.car` / prop you hit), PINBALL WIZARD (3 wall hits in 3 s). Multiplier = trick variety (+1 per 2 repeats), banks after 2.5 s idle, bail (wreck/eject/respawn/upside-down landing/>27 m/s wall hit) loses the combo. Modest nitro via `car.addNitro`. Only cars with `car.isLocal` are analysed; events only for the local player's car. |
| `cams.js` | `makeChaseCam(getPos, getVel, opts)` (cinematic chase with orbit option) and `makeOrbitCam(center, opts)` for `cameraRig.setOverride`. |
| `stunts/StuntMode.js` | Parallel stunt events (see below). |
| `stunts/events.js` | `STUNTS` catalog + targets/scoring: `longjump` AIR MAIL, `highjump` SKY SCRAPER, `bowling` STRIKE KING, `darts` BULLSEYE BLAST, `hoops` SLAM DUNK, `skipping` STONE COLD SKIP. |
| `stunts/fallbackStadium.js` | Fallback stadium with WORLD's return shape (runway, kicker ramp with real colliders, landing field with distance lines + number boards, grandstands/crowd/banners/pennants, `variant:'water'` lake with shore + buoys). |
| `stunts/stadiumBridge.js` | `getStadiumBuilder()` → fallback for now. **LEAD: switch to WORLD's `buildStuntStadium` at integration** (instructions in the file). |
| `stunts/art.js` | Canvas textures, sign text, label sprites, vertex-color geometry merge, Disposer. |
| `index.js` | Registry (`race`, `derby`, `stunt`, `attract`) + `EVENT_TYPES` + `STUNTS`/`STUNT_IDS`. |

## Stunt events (played in parallel)
- Only the local player's car exists (`ctx.allowEjection = false` while loaded). Spectators (no car) get an orbit cam.
- **FIX-STUNTFLOW (2026-11-29) changed this flow:** no automatic aim/launch any more — a crash barrier on the lip throws a driver who is still in the car (24°, 0.8× speed), a run-up that never gets there ends with TIME! (0); TAP the eject key in the air = hop (+3.5 m/s, 2 per flight); run-ups are straight / S-curve / obstacle slalom (seeded); bowling = 3 frames, darts/hoops = sum of 3, sudden-death tie-breaks for a shared top total. Nitro is OFF in stunts (lead, 2026-11-28). See `docs/handoff/FIX-STUNTFLOW.md`; the text below is the older baseline.
- Per attempt (3 attempts): **runup** (drive, 25 s limit; **nitro is always on and infinite**) → **HOLD** the eject key = the NITRO key (Ctrl / N / pad A; E / pad RB also work) within 90 m of the lip → **aim** (`game.loop.timeScale = 0.25`, the angle meter ping-pongs min↔max, 1.45 s real per sweep) → **RELEASE** = launch at the angle shown (still held at the lip = auto-launch at the current angle; never pressed = 1.8 s automatic aim at the lip, tap to launch). Details: `docs/handoff/FIX-STUNTS2.md` → `car.ejectDriver(velocity)`; if that returns nothing a `Ragdoll` is created by the mode (fallback path, works with the stub Car) → **flight** (steer = `ragdoll.steer(dir, dt)` body english; chase cam; slow-mo + orbit on touchdown) → **scored** (`ui:message`, crowd, confetti on great scores, colored flag with name+score at the landing spot) → next attempt → **done** (`localFinished`, orbit cam over the field).
- Launch speed = clamp(22 + 0.4·carSpeed, 22, 42) m/s, direction = car's horizontal velocity rotated up by the aim angle.
- Extras: cinematic fly-in from the target to the car during the first countdown; dotted yellow launch-arc preview while aiming (first ~45% of the flight only — a hint, not a solution); "EJECT ZONE!" prompt; AIR MAIL shows a pink "TO BEAT" line at the leader's distance; SKY SCRAPER's bar is a real dynamic body on pegs (knock it off!) and rises after every clear; STRIKE KING pins are dynamic (strike = +100); end-of-event orbit cam over all players' landing flags.
- Pause-safe: the real-time aim window and slow-mo timers freeze while the offline pause menu is up; `timeScale` is always restored (also in `dispose`).
- Other players: `replicator.sendEvent('stunt:attempt', {playerId, name, color, attempt, score, landing:[x,z]})` → flags + live leaderboard on every peer.
- Other HUMANS also appear live as **ghosts** (translucent car + ragdoll + name tag, streamed on the `gst` channel; spectator glance while you wait): `src/modes/stunts/ghosts.js`, details in `docs/handoff/FIX-GHOSTS.md`.
- CPU players: deterministic seeded attempts per `(def.seed, stuntId, playerId)` revealed over time (same on all peers). The peer that owns them (leader) reports their results (`detail.kind:'stunt'`) when the local player is done / at isOver.
- `isOver()`: every connected human has a result in `session.state.results` (+4 s grace so players see the final board) or 190 s passed.
- Results: `{playerId, rank, score: best, dnf, detail:{kind:'stunt', stuntId, unit, attempts:[...]}}`. **Session should re-rank stunt results by `score` desc** (each peer computes rank from its own leaderboard at report time).

## getHudState() shape (exact names; fields may be omitted / null when not applicable)
```
{ kind, countdown, started, speedKmh, rpm, maxRpm, gear, nitro, nitroActive, health, damage:{front,rear,left,right},
  position, total, lap, laps, raceTime, lapTime, bestLap, lastLap, dnfTimer, wrongWay,
  standings:[{id, name, position, gap, finished, wrecked, isLocal, isAI, disconnected, color, lap?, time?, points?}],
  spectating, spectateName, combo:{name, points, multiplier, total, timeLeft}|null, score, message,
  derby:{alive, timeLeft, points, total, out},
  stunt:{name, id, attempt, attempts, phase:'runup'|'aim'|'flight'|'scored'|'done', aimAngle, aimMin, aimMax, lastScore, lastText,
         best, unit:'m'|'pts', hint, attemptTimeLeft, distanceToRamp, canEject, label, timeLeft,
         leaderboard:[{id, name, best, isLocal, isAI, color, attempts}]},
  minimap:{points:[[x,z],...], bounds:{minX,maxX,minZ,maxZ}, cars:[{x, z, color, isLocal, id}]} }
```
- race: `gap` = seconds behind the leader (checkpoint splits, monotonic); derby: `gap`/`points` = derby points.
- The returned object and its arrays are **reused every frame** (no per-frame allocation) — copy if you need to keep a snapshot.
- `message` = persistent mode message (e.g. `WRECKED!`, `OUT! Spectating...`, `Waiting for the other stuntmen...`); transient callouts go through `ui:message`.

## Events emitted
`mode:go`, `race:lap {car, lap, time, position, best}`, `race:finish {car, lap, time, position}`, `race:checkpoint` (local car only),
`car:respawn`, `car:nearmiss`, `score:trick`, `score:combo-end {car, total, bailed?, lost?}`, `ui:message`, `camera:shake`,
`driver:ejected` (only for the stunt fallback ragdoll, payload has `stunt:true`).
Replicator events: `mode:respawn {carId}`, `mode:score {list:[{id,s,d,k,w}]}`, `stunt:attempt {...}`.
Audio one-shots used: `countdown`, `go`, `lap`, `checkpoint`, `finish`, `crowd_cheer`, `crowd_groan`, `score`, `ragdoll_thud`, `splash` (new — please add), via `audio.setSlowmo(0..1)` during slow-mo.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --quick=race --autodrive --laps=1 --exitAfter=100 --timeout=120     # race finishes, "[mode] race: over"
node_modules\electron\dist\electron.exe . --quick=derby --track=scrapbowl --autodrive --exitAfter=40 --timeout=60
node_modules\electron\dist\electron.exe . --quick=stunt --stunt=<longjump|highjump|bowling|darts|hoops|skipping> --autodrive --ai=5 --exitAfter=80 --timeout=100
node_modules\electron\dist\electron.exe . --menuShot=main --shot=scratch/attract.png --shotAt=10 --exitAfter=12 --timeout=40       # attract
```
Extra flags (MODES): `--derbyTime=<sec>` shortens the derby clock (end-to-end test of derby → results); `--hudDump=<sec>` logs `getHudState()` JSON once; `--modeTest=wreck|eject|takeover` 6 s after GO wrecks the local car / ejects its driver / hands an AI car to a fake peer and back after 3 s (tests WRECKED→repaired respawn, derby knock-out → spectate, ejection chase cam → respawn, ownership migration → AI removed/re-created).
Scoring smoke test (node, no electron): `node src/modes/scoring.test.mjs` (jump+roll, drift, near miss, slam→takedown, props/spree, blast radius, pinball, bank, bail).
Stunt autoplay (`--autodrive`): drives the runway straight, holds a virtual eject key at a random 25–80 m before the lip and releases when the ping-pong meter crosses the solved angle for the event's target (+ per-attempt human error; 15% of attempts hold through the lip), so every scoring path gets exercised through the real hold/release flow. `--stuntKeyTest[=shot.png]` drives the real input path with synthetic ControlLeft keydown/keyup (see FIX-STUNTS2.md).
Key transitions are logged with `[mode] ...`.

## Integration notes / requests
- **LEAD**: switch `stunts/stadiumBridge.js` to WORLD's `buildStuntStadium`. StuntMode only needs `start`, `landing.{origin,direction}`, `group`, `update`, `dispose`; for `skipping` it uses `stadium.isInWater(pos)` (probed at `water.level - 0.1`) and `stadium.water.level` if present (else y=0 inside the landing zone). Targets are placed in the landing frame (s = distance from the lip along `landing.direction`), so any stadium orientation works; target distances assume ≥ ~110 m of flat landing field (darts at 96 m, bowling pins 86 m, hoop 64 m, bar 62 m). Ground height comes from a downward raycast against statics.
- **LEAD**: `settings.js` appends `-<instance>` to the persisted playerId on every run with `--instance` (ids grow: `...-1-1-1`).
- **LEAD**: `Game.loadEvent`'s catch path never calls `mode.dispose()` for a mode whose `load()` threw — the Mode's bus subscriptions leak and a StuntMode leaves `ctx.allowEjection = false` (harmless since ctx is discarded, but please dispose).
- Replicator events used by modes: `mode:respawn`, `mode:score`, `mode:dmg {attackerId, amount}` (damage is credited on the victim's owner and forwarded to the attacker's owner), `mode:out {carId, why}` (derby knock-outs incl. ejections, which are not in the car net state), `stunt:attempt`.
- **VEHICLE**: optional methods used: `car.ejectDriver(vel) → Ragdoll`, `car.restoreDriver()`, `car.needsRespawn` (bool or fn), `car.driverEjected`. During stunts the mode calls `ejectDriver` on purpose with `ctx.allowEjection === false` — please still eject in that case. If `ejectDriver` returns a ragdoll, the mode assumes the Car keeps updating/disposing it (restoreDriver at the next attempt). Respawn calls `car.reset(pos, quat, {repair})`. Ghosting rewrites the collision groups of every collider on `car.body` for 2.2 s and restores the saved values.
- **CARS (Ragdoll)**: used: `ragdoll.pelvis` (Rapier body; translation/linvel read every step), `ragdoll.bodies` (all bodies — skipping sets linvel on all of them), `steer(dir, dt)`, `getPosition()`, `velocity`, `fixedUpdate/update/dispose` (fallback ragdoll only).
- **AI**: `ai.behavior = 'derby'` in derby; race passes `world.raceState = {progress: Map<carId, laps>, leaderProgress, laps, attract?}` for rubber banding (attract sets `attract:true` — please keep the pack tight there). Optional `ai.onRespawn()` is called after a respawn.
- **UI**: HUD shape above. Stunt aim meter = `stunt.aimAngle` within `[aimMin, aimMax]` during `phase === 'aim'`; show `stunt.canEject`/`distanceToRamp` during runup ("HOLD CTRL TO EJECT!" — the stunt prompt/meter in hud.js already uses `ejectKey`, `aimHeld`, `aimAuto`, `aimAutoLeft`, `perfectNow`, `holdingEarly`); leaderboard = `stunt.leaderboard`. Combo panel = `combo` (live while drifting too).
- **NET/Session**: results for AI and disconnected players are reported by the peer that owns their car (`session.reportResult` with their `playerId`). **Re-rank stunt and derby results by `score` desc** at the end (players report as soon as they are done/out, with the rank they had at that moment; derby: a `detail.survived` last-car-standing winner first). Late joiners must be marked `spectator: true` in `state.players` (modes give them no car and a spectator cam).
- **AUDIO**: please add a `splash` one-shot (skipping / water).
- **LEAD/UI**: `game.startStunt()` / `--quick=stunt` start stunts with `aiCount: 0`. Offline with no CPU players, StuntMode invites a local "house crew" (5 seeded CPU stuntmen, leaderboard only — not in session results). Pass an `aiCount` if CPU players should appear on the results screen too.

## Known issues / limits
- Remote cars' trick scores come only from their owners via `mode:score` (1 Hz) — standings/derby points of remote cars lag ≤1 s.
- Race gap is split-based (updates at checkpoints), not continuous.
- `car:impact`-based tricks (slam, pinball, takedown credit) depend on VEHICLE emitting `car:impact` with `otherKind/relSpeed` as in the catalog; the stub car emits none, so those were verified by code review only.
- Multiplayer paths (stunt attempt merge, score/damage/out events) are coded against the contracts but could not be exercised with the offline Net stub; ownership migration was exercised in-process with `--modeTest=takeover`.
- Race/derby: when the clock runs out every peer reports a DNF result for its own player; the leader additionally fills in results for remote cars that never reported.
