# FIX-DERBY2 — derby handling + three new derby arenas (branch `fix/derby2`)

Owner play-test feedback (translated from Swedish):
1. "A bit better handling and speed in derby (it is too slippery)."
2. "More derby arenas: parking lot, figure of 8, flying platform."

## Files
| file | what |
|---|---|
| `src/vehicle/tuning.js` | `DERBY` handling table rewritten (grip, traction control, slide catch, engine) + `--derbyTune` test override |
| `src/vehicle/Car.js` | derby-only branches (all behind `ctx.derby`, `DZ`): per-axle side grip, power-slide scale, traction control, roll/drag override, aero `dragMul`, `spinB0`, slide catch, `torqueMul` |
| `src/vehicle/devscene.js` | `--dyno=derbyturn` new tests `acc`, `sl`, `ft` + avg slide / lateral g in the circle tests |
| `src/world/arena.js` | dispatch on `def.arena` to the new builders; ramp code moved to the kit (Scrapbowl geometry unchanged) |
| `src/world/arenaKit.js` (new) | ramp builder, spawn safety, barrier props, spawn slot spreading, paint / chain-link materials, stands, parked cars |
| `src/world/arenaParking.js` (new) | **Mega Mall Lot** (`parkinglot`) |
| `src/world/arenaFigure8.js` (new) | **Crossover Speedway** (`figure8`) |
| `src/world/arenaSky.js` (new) | **Sky Deck** (`skydeck`) |
| `src/world/tracks.js` | 3 arena entries, inserted right after `scrapbowl` (FIX-FOREST appends at the end: no overlap) |
| `src/modes/index.js` | 3 more `derby` entries in `EVENT_TYPES` (cup playlists draw derbies from these) |
| `src/modes/DerbyMode.js` | arena hooks (`arenaTick`, fall KO, no respawn in mid-fall, safe respawns, per-arena `damageMul`), eject scale 1.5 → 1.75, `--stats` logs (falls, crossover hits, wall-hit positions, ejections) |
| `src/ai/AIDriver.js` | derby branches that only run when `track.derbyNav` exists (target filter, push-off aim, aim clamp, figure-8 corner speeds, open-lot wall guard, Sky Deck edge guard). Scrapbowl AI unchanged. **This file is CRLF in the repo** (kept CRLF). |

Net wire format and `PROTOCOL_VERSION` untouched. No new dependencies. Layouts use `makeRng(seed)`; the Sky Deck crumble schedule is a pure function of seed + derby clock.

## 1. Handling: "too slippery"

### What was slippery (measured, `--dev=vehicle --dyno=derbyturn --derby`, dirt, 8 cars, keyboard steering through input.js)
- **Full throttle in a turn spun the driven tyres past their peak** (RWD at full throttle on 0.97 grip). Spinning tyres lose their side grip (traction circle), and the straight-line traction control only works below 0.15 rad of slide. So once a slide began, it kept going. In the new `sl` test (50 km/h, full throttle + full lock for 1.2 s, then wheel straight), the peak slide was 23.6°. Recovery took 2.3 s on average, and 4 of 8 cars had **not recovered after 3.3 s**.
- The **rotation assist ×1.6 from walking pace**, together with **yaw damping ×0.55**, turned the car faster than its tyres held. The car slid 11–14° in every steady circle at 35–50 km/h, so the tyres worked past their peak at only 0.61–0.65 g lateral.
- **Power oversteer** (`powerSlide`, up to 0.42 on the vandal) loosened the rear on every throttle + steering input.
- Dirt rolling resistance 0.025 + soft-surface drag 0.03 made the arena floor feel slow: 0–100 in 6.4 s.

### What changed (`DERBY` in tuning.js; race and stunt physics never read it)
| constant | FIX-DERBY | FIX-DERBY2 | effect |
|---|---|---|---|
| `surfaceGrip` | dirt 0.97 | dirt / asphalt / metal 1.1, gravel 1.0, grass 0.9, sand 0.8 | covers every arena floor (Parking Lot / Figure 8 asphalt, Sky Deck metal) |
| `surfaceRoll` / `surfaceDrag` | – | dirt 0.013 / 0 | the arena floor rolls like asphalt |
| `rotAssistMul` | 1.6 | 1.4 | still eager; the tyres now hold the rotation |
| `yawDampMul` | 0.55 | 1.0 | race-level yaw damping while gripping |
| `frontLat` / `rearLat` | – | 1.05 / 1.12 | planted rear: no tail-happy slides off the handbrake |
| `powerSlideMul` | – | 0.25 | power oversteer × 0.25 |
| `tcsSlip` / `tcsMin` | – | 0.10 / 0.6 m/s | traction control: driven wheels slip at most max(0.6 m/s, 10 %), not while on the handbrake |
| `spinB0` | (0.3) | 0.15 rad | anti-spin damping starts earlier |
| `slideB0` / `slideCatch` | – | 0.09 rad / 12 | past about 5° of slide, off the handbrake: a yaw torque back toward the direction of travel |
| `torqueMul` | – | 1.3 | engine torque in the forward gears |
| `dragMul` | – | 0.85 | aero drag (more top speed) |
| `handRearLat` | 0.6 | 0.55 | handbrake turns stay big |
| unchanged | | | `maxSteerMul` 1.15, `rotAssistV0/V1` 2 → 9 m/s, `launchSlip` 0.12, all damage numbers |

### Before / after (derby, dirt, average of 8 cars)
| test | before (FIX-DERBY) | after |
|---|---|---|
| 20 km/h full-lock circle: R / t90 | 5.1 m / 1.60 s | 4.7 m / 1.42 s (the 14° slide here is geometry at full lock, not sliding) |
| 35 km/h circle: R / t90 / avg slide / max slide / lateral g | 8.9 m / 1.67 s / 11.0° / 16° / 0.65 | **8.2 m / 1.58 s / 5.6° / 6° / 0.88** |
| 50 km/h circle | 14.8 m / 2.05 s / 13.6° / 17° / 0.61 | **15.2 m / 1.92 s / 1.6° / 4° / 0.92** |
| **slide recovery** (`sl`): peak slide / avg slide while turning / recovery time | 23.6° / 11.2° / 2.31 s, **4/8 never recovered** | **9.3° / 5.0° / 0.66 s, 0/8** |
| full throttle + full lock from 30 km/h (`ft`): avg / max slide, R, t90 | 13.9° / 22°, 10.2 m, 1.88 s | **4.7° / 10°**, 10.5 m, 1.63 s |
| handbrake turn from 40 km/h: t90 / t180 / max slide / diameter | 1.21 / 3.12 s / 51° / 5.7 m | 1.06 / 2.66 s / 48° / 5.5 m (still a real handbrake slide) |
| standstill, full throttle + lock: t90 / t180 | 1.85 / 3.18 s | 1.73 / 2.84 s |
| reverse + lock: t90 / R / top speed | 2.55 s / 5.8 m / 22 km/h | 2.32 s / 5.2 m / 23 km/h |
| **0–50 / 0–80 / 0–100** (`acc`) | 2.60 / 4.61 / 6.40 s | **2.01 / 3.54 / 4.72 s** |
| speed after 60 m / 120 m / 8 s | 84 / 108 / 116 km/h | **93 / 123 / 142 km/h** |
| step steer 60 km/h (`--dyno=turn --derby --surface=dirt`): t20 / R / slide | 0.53 s / 22 m / – | 0.50 s / 21 m / 4° |
| step steer 100 km/h | 0.51 s / 56 m / – | 0.51 s / 47 m / 8° |
| spins | 0 | 0 |

On metal (Sky Deck) and asphalt the numbers are the same within 0.1. Example on metal: c35 8.2 m / 5.6°, `sl` 9.3° / 0.66 s, 0–100 in 4.70 s.

**Race handling unchanged:**
- `--dyno=turn` (asphalt 60 / 100 / 150) prints byte-identical lines before and after (and after `git merge main`): t20 0.56 / 0.55 / 0.55 s, R 26 / 56 / 101 m, max slide 10 / 21 / 25°, 0 spins.
- `--dyno=derbyturn` without `--derby` (race physics on dirt): identical except run-to-run ±0.1 m in two diameter readings.

## 2. The arenas
All three: `type: 'arena'`, `arena: <builder key>`. They appear in **PLAY → ONE EVENT → DERBY → ARENA** (`trackList('derby')`) and in cup playlists (`EVENT_TYPES`).
- **24 spawn slots** each, ordered with `spreadOrder` (van der Corput), so the first 8–12 cars are spread over the whole arena (the Scrapbowl puts 8 cars in one quarter).
- Spawn safety: no explosives within 12–14 m of a slot or in its lane; no props on a slot.
- Props are validated by props.js: `--propScan` shows **0 prop-prop and 0 prop-static overlaps** on all three.
- Every new material is in the scene at load, so `prewarmScene` compiles it. The Sky Deck warning material has a tiny always-visible mesh far below the deck for that.
- Day preset, bright saturated colours.

### Mega Mall Lot (`parkinglot`, seed 6006, theme downtown)
- **Layout:** lot interior x −70…70, z −50…50, sun-bleached asphalt (bright tint).
  - 3 double rows + 1 single row of painted bays: white lines, blue disabled bays in front of the doors, aisle arrows, a zebra crossing, a red fire-lane curb, a yellow "derby circle" in the middle aisle.
  - Curbed planter islands (0.15 m static curbs, drivable) with light poles (`lamp` props), trees and bins.
- **North side:** a strip mall + **MEGA MART** anchor store (storefront bays, canopy, canvas-text emissive sign) + warehouse.
- **Loading dock:** 1.4 m concrete platform x 44…70, z −50…−40, with a ramp up from the lot. Drive off its edge, or hit its face: that is a wall.
- **Props:** 18 parked junk cars nose-in (950 kg, real obstacles), shopping-cart trains and 34 stray carts, store-front furniture, a propane cage, forklift / pallets / crates / explosive barrels on the dock, road works SW, a fireworks cluster SE. 190 props.
- **Boundary:** concrete base + chain-link fence (static, derby wall damage applies) on W/S/E; buildings on N.
- **Outside:** street ring, city blocks, billboards, trees, mall pylon sign.
- **Spawns:** the aisles, facing along the aisle like traffic. Facing the middle gave nose-to-nose head-ons down an aisle and an ejection 3 s after spawn protection ended.
- **AI nav:** rectangle with the dock area blocked. Minimap: lot outline.
- **Wall guard (open lots only):** above 50 km/h the AI lifts and brakes if its stopping point is past the fence, unless a car is in the way. Before this, AIs reached 100+ km/h down the long aisles and hit the fence. That caused 156–234 % static damage per 90 s (now about 56 %), and drivers were ejected 3 s after spawn protection ended.

### Crossover Speedway (`figure8`, seed 7007, theme suburb)
- **Track:** analytic figure 8: lobe centres (0, ±50), centreline radius 35.4 m, track 18 m wide.
  - The two straights cross at 90° in the middle; there is no edge paint through the crossover, which has a yellow box junction.
  - Lobes banked up to 2.8 m at the outer wall, fading out toward the crossover.
  - Floor: one grid surface (no overlapping ribbons at the X), with the same trimesh as the collider.
- **Walls:** outer concrete walls with sponsor bands + chain-link catch fences on the banking; red/white inner walls around two grass infield islands (sponsor tower, flags, trees).
  - The four wall corners pointing into the crossover are cut back to flat caps 19 m from the centre. The sharp V tips there were where most hard wall hits happened.
- **Around the track:** grandstands at both crossover sides and both lobe ends, 4 floodlight towers, a start/finish checker line + banner, spectator parking + RVs.
- **Spawns:** 24 slots along the 8 (two lanes, never within 26 m of the crossover), facing the driving direction, so cars arrive at the crossover at different times.
- **AI nav (`follow`):**
  - Cruising, a car drives the 8 with corner speeds from the racing-line planner (`_plan` / `_speedControl`).
  - It only targets cars reachable in a straight line inside the corridor, and cars behind it along the 8 are ignored unless close.
  - On attack it may go up to 1.2 × corner speed + 2 m/s; no handbrake flicks in the corridor.
- **Pacing:** `track.damageMul = 0.7`. With fast same-way traffic and walls everywhere, half the field was wrecked in 20 s at 1.0.

### Sky Deck (`skydeck`, seed 8008, theme sky)
- **Deck:** a round steel deck (Ø 108 m) floating over a sea of clouds, with floating junk islands and hot-air balloons. The environment's distant hills are hidden.
- **Falling off = OUT:** below `track.fallY` (−6 m) the car is out (`'fell'`, "OVERBOARD!").
  - The last car that hit it within 3 s gets the TAKEDOWN (`scoring.onWrecked`).
  - The fallen car is not wrecked: no explosion or smoke column rising out of the clouds.
  - 60 m further down its body is disabled, it is hidden, and `car.spectator = true` keeps the director off it.
  - A catch floor at y = −400 catches falling props.
- **The deck crumbles:**
  - Layout: a core (r 18 m, never crumbles) + 3 rings of 8 / 12 / 16 sectors, each with its own trimesh collider and mesh.
  - Outer ring first, in seeded order, as fractions of the time limit: ring 3 warns from 0.20 T to 0.48 T, ring 2 from 0.52 T to 0.74 T, ring 1 from 0.78 T to 0.94 T. For 180 s that means 36–86 s, 94–133 s and 140–169 s.
  - A sector flashes red and shakes for 3 s, then its collider is removed. Props on it are woken, and it falls with a thud, an "ooh" and a camera shake.
  - Painted hazard bands and seams make the sector borders readable. Low jersey rails sit on the outer rim (they fall with ring 3).
- **Centre:** a table-top ramp. Explosive barrel clusters sit between the spawn lanes; junk cars are on the outer ring.
- **AI nav (`drop`):**
  - `edgeDist` = signed distance to the nearest drop-off. Warning sectors count as gone; with `solidOnly` they count as floor.
  - **Edge guard:** it predicts the stopping point and brakes, or drives against a backward roll. With the nose to the edge and no speed it reverses away. On a warning sector it drives off at full throttle.
  - A shove may continue when the attacker's own wheels are clear of the edge.
  - Cars near the edge become favourite targets. The aim point is moved 2 m outward through them, so hits push them toward the edge.
- **Respawns** use only slots still on solid floor, falling back to 6 slots on the core.
- **No escape mid-fall:** a respawn of a car that is already over the edge counts as a fall instead. This covers the reset key, AI resets and the flip timer; the test is y < −1.5 m, or more than 1 m outside solid floor (`DerbyMode.respawnCar`).

## 3. Results (one Electron at a time; 6 other agents were testing on the same PC)
`--quick=derby --track=<id> --autodrive --ai=7 --derbyTime=90 --stats` (8 cars, low quality, 960×540):

| arena | run | KOs in 90 s | first KO | survivors' health | notes |
|---|---|---|---|---|---|
| Mega Mall Lot | **final** (main with perf3 + cars merged, wall guard on) | 2 | 48 s | 3, 5, 5, 8, 9, 71 % | 67 car hits (33 > 3 %); static 139 %, car 511 % of damage taken; FPS ≥ 57 in 50/50 samples |
| | wall guard, earlier merge | 4 | 45 s | 4, 33, 41, 79 % | static 56 %, car 574 %; no early ejection |
| | before the wall guard | 3–6 | 6–22 s (frontal-smack ejections at 100+ km/h) | | static 156–234 % |
| Crossover Speedway | **final** (perf3 + cars merged) | **7**, won by elimination at 89 s | 17 s | 67 % | 29 car hits, 4 in the crossover; FPS ≥ 57 in 50/50 |
| | earlier merges | 4–6 (+1–2 just after 90 s) | 21–42 s | 14–55 % | 33–43 car hits, **8–13 in the crossover** |
| | others | 4–6 | 21–42 s | | 1–6 crossover hits; the "ejected" KOs are wrecks at speed (`[derby] eject … wrecked at speed`) |
| Sky Deck | **final** (perf3 + cars merged) | **7** falls (3 pushed, **4 on their own**), won by elimination at 67 s | 9 s | 81 % | FPS ≥ 57 in 50/50 (see Known issues: self-falls) |
| | earlier merges | 5–6 (4–5 falls: 4 pushed, 1–2 own) | 12–35 s | 38–67 % | FPS ≥ 57 in 43–50/50 |
| | run 7 | 7 | 15 s | won by elimination at 87 s | 6 falls (5 pushed, 1 own) |
| | run 8 | 8 | 15 s | all out at 71 s | 8 falls, all pushed; 3 cars fighting on a warning sector went down with it |
| Scrapbowl (regression, new handling) | 180 s | 7 | 44 s | won by elimination at 156 s | inside FIX-DERBY's final range (2–7 KOs, first KO 31–124 s); `--derbyTest=ramps` 20/20 on top |
| | **final** 90 s | 4 | 34 s | 17, 20, 33, 42 % | 59 car hits; tire barriers 93 %; `--propScan` 0/0; FPS ≥ 57 in 50/50 |

- **AI cost:** 0.25–0.35 ms per step.
- **Draw calls** (low quality, 8 cars, average / max):

  | arena | draw calls |
  |---|---|
  | Scrapbowl | 138 / 385 |
  | Parking Lot | 227 / 375 |
  | Figure 8 | 140 / 243 |
  | Sky Deck | 208 / 493 |

- **12 cars, default quality, 1280×720:** Sky Deck averaged 470 draws (max 941); Scrapbowl 480 (max 794) under the same load. The PC was heavily loaded at that moment: Scrapbowl had 22/22 samples < 50 fps, Sky Deck 10/22. The new arenas are not heavier than the existing one.
- **No console errors** in any run. `--uiTest` fails=0. `node src/net/test/session.test.mjs`: all passed.

## How to test
```
node build.mjs
npx electron . --quick=derby --track=parkinglot --autodrive --ai=7 --derbyTime=90 --stats --propScan --exitAfter=100 --timeout=140
npx electron . --quick=derby --track=figure8    --autodrive --ai=7 --derbyTime=90 --stats --exitAfter=100 --timeout=140   # "(N in the crossover)"
npx electron . --quick=derby --track=skydeck    --autodrive --ai=7 --derbyTime=90 --stats --exitAfter=100 --timeout=140   # "[skydeck] sector …", "fell off the edge (pushed by …)"
npx electron . --quick=derby --track=skydeck --ai=9 --spectate --derbyTime=60 --shots=16,22,30 --shotPrefix=scratch/sky --exitAfter=31 --timeout=80
npx electron . --dev=vehicle --dyno=derbyturn --derby [--surface=dirt|asphalt|metal] [--tests=c35,c50,sl,ft,acc,hb] --exitAfter=44 --timeout=90
npx electron . --dev=vehicle --dyno=derbyturn --derby --derbyTune=rotAssistMul=1.2,surfaceGrip.dirt=1.0 ...       # A/B any DERBY number
npx electron . --dev=vehicle --dyno=turn --exitAfter=38 --timeout=80          # race handling (must stay t20 0.56/0.55/0.55, R 26/56/101)
npx electron . --quick=derby --derbyOld ...                                     # old (pre-FIX-DERBY) physics
```

`--stats` / `--derbyLog` derby lines that are new:
- `[mode] derby: X fell off the edge (pushed by Y | on its own) [ai edge: …]`: the AI's last on-deck edge state;
- `falls: pushed=N own=M` in the `ending` line;
- `car hits: … (N in the crossover)`;
- wall-hit samples with `@x,z` positions on the new arenas;
- `[derby] eject X: wrecked at speed | frontal smack`.

## Known issues / notes
- **Sky Deck self-falls:** 0–2 per 90 s derby in most runs, but **4 of 7 in the final run** after merging fix/perf3 + fix/cars. Not investigated further (wrap-up). The `[ai edge: …]` diagnostics show two typical cases:
  - a car stopped with its centre within about 0.5 m of the edge (v ≈ 0), so its driven wheels hang over and it slides off seconds later;
  - cars shoving each other on a warning sector that then drops.

  "On its own" also includes damage-free shoves (no `lastAttacker`). Knobs, all in `AIDriver._edgeGuard`:
  - `margin = halfL + 1.2`;
  - the stop-distance model (decel 8 m/s²);
  - the `shoving` exception.

  A bigger margin or a teeter rescue (reverse at full throttle when `dSolid < halfL`) would be the next step.
- **Figure 8 attrition:** walls cause about half of all damage. Pacing knob: `track.damageMul` in arenaFigure8.js. AIs mostly circulate the same way, so most car hits are rear-enders and side hits; the crossover gets 1–13 hits per 90 s.
- **Curbs count as wall hits** in the AI telemetry (`wallHits`) on the Parking Lot. They do no damage unless hit hard.
- **Fallen cars:** no wreck explosion (deliberate). The pusher gets TAKEDOWN points, but no damage-dealt points for the fall itself.
- **Eject scale 1.5 → 1.75 (all derby arenas):** derby cars are faster now. Wrecks at > 58 km/h still eject, and the KO then reads "ejected".
- **`spreadOrder` is used only by the new arenas.** The Scrapbowl still spawns the first 8 cars in one quarter of its ring. Not changed, to keep FIX-DERBY's numbers comparable.
- **FPS figures are noisy:** 6 other agents were running Electron on the same machine.

## Merge notes / shared files (surgical)
- `src/vehicle/Car.js`: 7 small derby-only insertions in `_simulate` / `_updateDrivetrain`, each behind `DZ` / `ctx.derby`:
  - lateral grip per axle;
  - power-slide multiplier;
  - traction control block;
  - roll/drag override;
  - aero `dragMul`;
  - `spinB0` + slide catch after the yaw damping;
  - `torqueMul`.

  No net / damage code touched.
- `src/vehicle/tuning.js`: the `DERBY` handling block + an `import { args }` + the `--derbyTune` parser before `const G`.
- `src/ai/AIDriver.js` (CRLF):
  - one line in `_update` (`_edgeGuard` call for drop arenas);
  - the `_derby` target loop / aim / cruise blocks, all behind `nav`;
  - the open-lot wall guard (7 lines before the nitro line in `_derby`);
  - new `_edgeGuard`.

  FIX-AIGHOST's race / rubber-band code untouched.
- `src/modes/index.js`: 3 lines in `EVENT_TYPES`. `src/world/tracks.js`: 4 lines after `scrapbowl`.
- `src/world/arena.js`: imports + dispatch at the top, ramp closure replaced by `makeRampBuilder` (same geometry; ramps test 20/20).
- Lesson for whoever edits with scripts: Windows Python text mode writes CRLF. This branch had that for a while; fixed in `2102343`, and the final diff has the original line endings.
