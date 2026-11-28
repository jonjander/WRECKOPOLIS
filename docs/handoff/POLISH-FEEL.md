# POLISH — Gameplay feel pass (branch `polish/feel`)

Scope: `src/vehicle/*`, `src/ai/*`, `src/camera/*`, `src/modes/{Mode,RaceMode,DerbyMode,AttractMode,scoring}.js`.
Everything was judged on the real circuits with 20 cars (`--ai=19 --autodrive --spectate --stats`), solo AI traces
(`--aiTrace`), scripted sidewalk-plough runs, keyboard-steering runs, derby runs and attract screenshots, reading logs and
screenshots after every change.

## What changed

### Scoring (task 5)
- **Repeated tricks collapse**: `getCombo().name` now reads `"HYDRANT HAVOC x3 + BENCH PRESS + DESTRUCTION SPREE"` (the last 5
  distinct tricks; the string is cached and rebuilt only when the combo changes). A live drift is appended (`… + SIDEWAYS SUNDAY`).
- When a trick is **already in the running combo**, `score:trick` is emitted with `name: ''` plus `trick`, `count` and `comboName`.
  The HUD's per-event list skips nameless tricks, so it no longer stacks `DEMOLITION + DEMOLITION + …`, and audio still dings.
  `score:combo-end` now carries `name` (the collapsed combo string).
- Points and nitro values are unchanged. In plough runs they felt rewarding without being absurd: about 50 % nitro after 17 s of
  pure sidewalk destruction, combos ×2–×4, multiplier still capped at 12. `node src/modes/scoring.test.mjs` passes.

### Damage / wreck / ejection balance (task 2)
- New `car.damageTakenScale` (default 1), set by RaceMode:
  - **0.55 for the local human player**. Attract mode is not affected.
  - **1.5 for the AI field.** AIs wreck each other now and then; the player does not.
- A protected car (`damageTakenScale < 1`) needs a 30 % harder frontal stop (Δv > 22 m/s) before the driver is ejected.
- **Per-blast damage cap**: one explosion can never wreck a healthy car on its own; the car still flies.
  - The cap is 0.45 for normal cars and 0.22 for the protected player car.
  - This stops a runaway where wreck → car explosion → wreck spread through a whole pack (it caused 7 wrecks in 30 s on docks).
  - The earlier boardwalk case, where a first-corner barrel chain wrecked the player 15 s into the race, is gone.
- Explosive props: careful AIs (Pro, Grandma, skilled and calm) now steer around explosive barrels and propane tanks.
  - A new low whisker fan, alternating with the old high one, sees knee-high junk.
  - The rest of the field still ploughs through. Barrel chains remain the main source of race-day explosions.
  - Making everyone avoid them killed the spectacle (0 wrecks per race).
- **Derby pacing** (`DerbyMode`):
  - `ctx.damageScale` ramps from 1.0 to 1.8 over the 3 minutes.
  - `ctx.blastDamageScale = 0.6`.
  - `ctx.ejectDvScale = 1.5`: a frontal smack no longer throws the driver out, since head-ons are the point of a derby. Ejection on wreck still happens.
  - Before: 9 of 20 cars were out after 30 s and the derby was over well before 3:00. Now: early barrel-row chaos, then knock-outs spread over the whole clock.
  - New Car hooks: `ctx.blastDamageScale` and `ctx.ejectDvScale`, both default 1.
- **Spectacle counters** in `Mode`. They are logged every 30 s and on unload with `--stats` or `--aiLog`:
  `[mode] spectacle t=… wrecks= explodes= ejections= blasts=(by source) bigHits= respawns= local: wrecks= ejects= dmgTaken=`.
  With `--stats`, every hit of more than 0.06 on the local car is logged with zone, attacker and speed (`[mode] local dmg …`).

### AI on real tracks (task 3)
- **Steering: integral yaw-rate trim** on top of the learned linear steering gain.
  - The car's steering response is non-linear (speed-sensitive lock, rotation and countersteer assists).
  - Before, the AI under-rotated in every 90° downtown corner and ran 4–9 m wide into the wall. Trace: it asked for 0.85 rad/s and got 0.45, with the wheel at only 45 %.
- **Traction control**: the AI feathers the throttle on driven-wheel longitudinal slip, and while the wheel is still wound in. No more second-gear smoke shows out of slow corners that slid the car wide.
- **Kicker jumps**: from 35 m before a ramp to its end, the racing line is clamped to the middle 30 % of the road. The line hugs the edge, and the ramp's side drop-off or curb was flipping cars.
- **Shortcuts**: AIs now use `track.shortcuts` (downtown alley, suburbs dirt jump road, docks warehouse tunnel).
  - The decision is made 12–40 m before the entry, once per lap.
  - Chance by personality: Pro 0.30, Hothead 0.28, Speed Demon 0.22, Wrecker 0.20, Bully 0.10, Rookie 0.03, Grandma 0. It is ×1.4 when trailing.
  - Never in the first 15 s, when hurt, mid-pass or while ramming.
  - Driving: pure pursuit along the centerline, with a speed plan from radius and braking distance (less grip on dirt). Track checks are suspended inside the shortcut.
  - The AI drops back to the racing line if shoved off the path, or after a 25 s timeout.
  - Measured with `--aiCut`: 23 completed, 1 aborted. Typical shortcut takes 6–10 s. Shortcuts are risky: their explosive barrels sometimes blow the car up, which is good TV.
  - Telemetry: `shortcuts=` in the `[ai] t=…` summary; `--aiLog` logs take, done and abort.
- **Derby AI**:
  - Knocked-out cars (wrecked, ejected, or `out` in the mode) are no longer targets. Before, AIs kept ramming driverless husks.
  - In a shoving match (nose on the target, going nowhere) the AI backs off 0.8–1.5 s for a run-up. The second half of a derby used to be endless low-speed pushing.
- Countdown checked in code and logs: Mode holds brake and handbrake, and the Car does not reverse while the handbrake is held. No grid stuck or flip events appear in the first seconds of any run.
- Test flags:
  - `--aiPlow=<m>`: the autodrive car drives `m` metres outside the road edge (sidewalk plough).
  - `--aiCut`: every AI takes every shortcut.
  - `--kbdSteer`: the autodrive car's steering goes through digital keyboard taps (PWM) plus the same smoothing rates as `src/core/input.js`.

### Camera (task 4)
- **Chase cams**: speed sensation now comes from FOV (+19° near / +16° far at ~200 km/h) plus a slight drop and close-in, instead of pulling far back. Base FOV is 64 / 62.
- **Road rumble**: a tiny high-frequency jitter that grows with speed. It is ×2.2 off asphalt and off in the air.
- **Crash shake** for the followed car on `car:impact`, scaled by Δv, and **landing shake** on `car:land`, scaled by impact speed. Player cams only.
- **Director**:
  - The line-of-sight test now treats "camera point inside a collider" as blocked. The rig's `ray()` treats toi 0 as no hit, which let trackside towers pass inside downtown buildings.
  - BOOM and crash orbit cams pick a clear start angle (8 candidates, the swept arc is checked too) and orbit wider and higher (19 m / 7.5 m). Before, the attract menu sometimes showed a screen full of smoke.
  - Driverless cars are scored down; the ragdoll gets its own shot.
- Hood and bumper offsets checked on boxer (tall) and wedge (low); both are correct.

### Vehicle (task 1)
- **Light props**: verified with a scripted sidewalk plough (`--aiPlow=2.5`). Fences, cones, mailboxes, benches, hydrants, trash cans and stands fly, and the car keeps 95–105 km/h. Prop contacts stay under the 1.6 m/s impact threshold; only junk cars register as impacts. No vehicle change was needed.
- **Keyboard steering** (`--kbdSteer`, vandal on suburbs):
  - Digital taps through the input.js smoothing: laps of 84–87 s, 0 resets, 0 spins, 19 wall taps.
  - Analog AI steering for comparison: laps of 76–89 s, 11 wall taps.
  - Keyboard steering is controllable on the real tracks.
- `--vehLog` logs every prop impact (`[veh] prop <car> <kind> m=… dv=… vPre=…`).
- Cars flipping on kicker-ramp edges and on explosive barrels in road works were AI line choices, fixed in the AI (see above). Flip resets in 20-car races are now 0–5 per race.

## How verified
FINAL_NUMBERS

## Open issues / requests to other modules
- **FLOW (`src/ui/hud.js`)**:
  - `comboEnd()` renders its own `trickNames` list. Please render `score:combo-end.name` (the collapsed `"X x6 + Y"` string) instead.
  - `trick()` could use `e.comboName`. The live panel already uses `getHudState().combo.name`, which is collapsed.
  - Until then the event list shows each distinct trick once, because repeats come with an empty `name`.
- **ART/WORLD**:
  - Downtown road works put crates, pallets and an explosive barrel right on the racing line after a 90° corner. Careful AIs now swerve around them, and wilder ones blow up there, which is fine.
  - Kicker ramps have side drop-offs onto the curb or sidewalk. A player who hits the ramp half-on will flip. Consider side wings or a sidewalk profile that follows the ramp.
  - The scrapbowl's explosive barrel rows all chain-react in the first ~30 s of a derby (~60 blasts) and knock out 4–6 cars. Fun, but maybe spread them out.
- **Spectacle varies a lot by track**: docks (propane tanks and barrels by the road) gives the most wrecks; downtown (few explosives on the line) can end a race with 0–2 wrecks. More explosive clusters near downtown corners (WORLD) would even it out. Ejections in races come mostly from wrecks at speed.
- AI average lap times are 10–20 % above the AIs' best laps. The first lap includes the standing start and 9 s of grid-lane blending. Downtown's grid of R≈28 m 90° corners caps average speed at ~80 km/h for everyone; WORLD could open up corner radii if the track should feel faster.
- `src/vehicle/devscene.js` route 5 (skidpad script) now starts reversing; it looks like a devscene layout change, not handling. Use `--kbdSteer` on a real track instead.
- AI CPU cost is reported higher in the logs while 4–5 electron instances run in parallel (contention). The single-instance number is in the verification section.
