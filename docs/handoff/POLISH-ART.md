# POLISH-ART handoff (art + destruction + performance pass)

Branch `polish/art`. Files touched: `src/world/*` (not `stadium.js`), `src/cars/CarModel.js`, `src/fx/FX.js`, `src/fx/post.js`,
`src/render/renderer.js`, new `src/render/nanprobe.js`, new `src/world/life.js`.

## Round 2 (08:42–09:30)
1. **`track.crossings`** (committed on its own, for the BLOOD MODE agent; `Track._exposeCrossings`). It is deterministic
   from the seed and is an empty array on arenas.
   - Format: `[{position: Vector3 (road centre), dir: unit horizontal Vector3 across the road (toward the track's right),
     width, halfWidth, curb, sidewalkOuter, t (lap fraction), index (path sample), kind: 'crosswalk' | 'jaywalk'}]`.
   - Crosswalks are the painted crossings with traffic lights.
   - Jaywalk spots are mid-block, on straight-ish road, away from crosswalks, jumps, shortcuts and water.
   - Counts: downtown 10 (6 crosswalks + 4 jaywalk), suburbs 11, docks 6 (jaywalk only; docks has no painted crosswalks),
     boardwalk 11.
   - **`track.sidewalks`**: `[{side: 'L'|'R', offset, points: Vector3[] (closed loop, about 8 m apart, on the sidewalk
     top), ts}]`.
1b. **2D sprite pedestrians removed** (product-owner feedback; committed separately). Anyone you can drive into must be a
   3D character, and the BLOOD MODE agent's 3D walkers and dogs now own the sidewalks and crossings. `life.js` no longer
   has the sprite atlas, pedestrian blob shadows, panic/dive/launch logic or the `life:ped-hit` event. It keeps the
   pigeon/seagull flocks, flag poles, steam vents and sprinklers; life CPU is now about 0.03–0.04 ms per frame. The
   grandstand crowds behind barriers (crowd texture) are unchanged. Wherever section 2 below describes cartoon
   pedestrians, that content is gone.
2. **Derby spawn safety** (`arena.js`):
   - No `boom` or `propane` within 14 m of any spawn slot, or within a 32 m × 6.8 m lane in front of any slot. Such props
     are swapped for inert barrels.
   - No props at all within 4.5 m of a slot. The junk piles used to sit right on the spawn ring.
   - Added 5 red-barrel pyramids with a propane core further in, around the centre ramps, outside every lane
     (`track.boomSpots`).
   - Verified: 20/20 cars alive at 8 s, with no early chain reaction.
3. **Kicker side drop-offs** (`Track._buildJumpWings`, visual and physics):
   - Main-road jumps raise road and sidewalk into a causeway, and the barrier follows the raised profile. On tracks with
     verges (suburbs, 7 m), the verge between the sidewalk and the barrier stayed at terrain level, so the causeway had a
     cliff edge. The verge is now raised into a deck up to the barrier. Outside the barrier a slope runs down to the
     terrain, so the barrier no longer floats.
   - Shortcut kickers get sloped side wings down to the terrain. On the suburbs construction kicker these sit behind the
     plywood walls.
4. **Chain-reaction spots on every circuit** (`decor.js placeCornerClusters`). At the exits of the 2 corners with the
   longest run-up there is now a 7 m long triple row of red barrels with propane cores on the asphalt edge, where a wide
   line ends. This adds to the per-corner explosive parties and the barrel pyramids at every other corner.

**Round 2 verification** (final build, `scratch/sweep.sh`): 20-car races on every circuit, derby with 20, and the main menu,
all on high. **0 console errors.**

| Run | Avg fps | p99 frame time |
|---|---|---|
| downtown | 57.2 | 17.6 ms |
| suburbs | 57.4 | 17.5 ms |
| docks | 57.3 | 18.6 ms |
| boardwalk | 57.4 | 17.1 ms |
| derby | 58.6 | 21.2 ms |
| menu | 57.7 | 21.9 ms |

Uncapped suburbs: low 1038 fps, medium 513, high 426.

The densest downtown explosive cluster (`--dev=world --view=boom --boomTarget=densest`) chain-reacts into 29 explosions,
48 broken props and 419 debris pieces.

## 1. NaN / black-pixel bug: found and fixed
**Root cause:** the nitro flame cone shader in `src/fx/FX.js` (`_createFlameResources`) computed `pow(1.0 - v, 1.3)` and
`pow(vRim, 1.4)` straight from varyings. With **MSAA** (medium/high, never low) the GPU evaluates edge pixels at the pixel
centre, which can sit outside the triangle, so the varyings are *extrapolated* outside [0,1]. `pow(negative, x)` is NaN, and
the flame uses additive One/One blending, so the NaN went straight into the HDR buffer. Bloom then smeared it into a black
screen, and after the sanitize pass it showed as black specks. Nitro flames burn behind the car, so the specks showed up
around cars, through their windows and at the exhausts. That is why low quality (no MSAA) was clean.

**Fix:** clamp `v` and `vRim` to [0,1] and `max(col, 0)` the output.

**How it was found:** a new debug flag `--nanDebug`:
- `src/render/nanprobe.js` `probePixels()` renders the scene into a 4x MSAA half-float target, like the real pipeline, every
  20 frames. It reads the target back, counts NaN, Inf and overflow pixels, and **raycasts through each bad pixel to name the
  object** (for example `fx:nitro`, `glassDR<pivot:doorR<car:wedge`).
- `scanSceneForNaN()` checks geometry for NaN positions, zero-length normals on faces with area, NaN material params and
  singular matrices.
- The sanitize pass paints bad pixels magenta.

Before the fix the FX devscene had 20–70 NaN pixels per probe. After it: 0 in 84 probes there, and 0 in about 200 probes across
derby and boardwalk 20-car races. A float32 target with no MSAA never reproduced it, which pointed to MSAA.

**Safety net kept and improved** (`src/fx/post.js`): a NaN pixel is now replaced by the average of its valid 4 neighbours, so
it is invisible instead of black. +Inf and half-float overflow are clamped to bright (48) instead of black. Negative values go
to 0.

## 2. Visual pass
- **Ambient LIFE** (`src/world/life.js`, wired into `Track.build/update/dispose`; costs about 0.15–0.3 ms CPU per frame):
  - **Cartoon pedestrians:** procedural sprite atlas, 8 characters x 4 frames, one instanced draw call. Some are fans who
    wave and bounce as cars blast past. Everyone **panics** when a car gets close: screaming face, arms flailing, sprinting
    away from the road, and some make comic **dives**. A car that hits one **launches** them spinning through the air; they
    bounce, lie flat, get up and walk back. Explosions launch or scare everyone in about 1.8x the blast radius. Each hit emits
    `life:ped-hit {car, position}` (nobody listens yet).
    They have blob shadows on the ground and are tinted by the track's sun colour, so they sit in each track's light.
    Counts: 320 high, 180 medium, 70 low.
  - **Pigeon flocks** (seagulls on docks and boardwalk): instanced low-poly birds with vertex-shader wing flaps, pecking on
    the sidewalks. They **burst into the air** when a car comes within 16 m or something explodes, and pop back later.
    Counts: 190 high, 110 medium, 48 low.
  - **Steam vents** on downtown and docks roads, and **rotating lawn sprinklers** in suburbs and boardwalk. Both are soft
    instanced sprites in one draw call.
  - **Waving flag poles:** 4 at every corner apex plus some along the lap, mounted in the barrier line so cars can't drive
    through the poles. Instanced, with a vertex-shader wave.
- **Corners packed with smashables** (`decor.js placeCornerClusters`): every corner exit gets a theme-specific junk wall of
  two staggered rows, using crates, trash, newsboxes, carts, hay, gnomes, beach balls, pallets and barrels, with random
  explosive barrels mixed in. Every other corner also gets a **red-barrel pyramid with a propane tank** for chain reactions.
  Downtown props went from about 1000 to 1150.
- **Shockwave spectacle** (`props.js _onExplosion`): props get a sqrt distance falloff, a 1.35x impulse and a stronger
  upward kick, so a blast throws a dome of junk instead of nudging it. Together with FX's ring, dust and burning debris arcs
  and the launched pedestrians, it reads very clearly (see `--dev=world --view=boom`).
- **Docks golden hour** (`environment.js` `sunset` preset): it was hazy and beige. It now has a saturated warm key light,
  cool blue sky fill (blue-ish shadows give warm/cool contrast), a deeper blue sky top, more saturated horizon and fog, fog
  pushed further out, and exposure 1.10 → 1.04. New per-preset **colour grade** (`preset.grade = {saturation, contrast}`)
  is applied to `post.params` every frame and restored on dispose. Docks uses saturation 1.12 and contrast 0.42; other
  presets keep the defaults (1 / 0.32).
- **Derby bowl** (`arena.js`): the banking was blowing out to flat white in the sun. It is now mid-grey concrete with big
  painted colour blocks.
- **Grandstand crowds** (`textures.js`): crowd texture anisotropy is 1, so distant stands read as a calm colourful blur
  instead of TV static.
- **Spectator nitro blur** (`FX.js _updateFocus`): screen-space nitro FX (radial blur, chromatic aberration, speed lines)
  fade out when the camera is more than 14–24 m from the focus car. Director and TV cams were getting a smeared frame.

## 3. Cars
- Wear reads at chase distance: bare-metal scrapes and darker scuffs in the grime shader, 18% deeper dents
  (`amount 0.11 → 0.13`), and darker scraped paint around dents.
- Chrome trim/exhaust roughness 0.22 → 0.3, so the sun no longer creates glowing white blobs on the exhaust tips.
- **Quality bug fixed:** `Car.js` calls `createCarModel(spec, {color})` without `quality`, so every car used the expensive
  `MeshPhysicalMaterial` clearcoat paint even on low. `CarModel` now defaults to the active preset (the same source as the
  renderer: `--quality`, else `settings.quality`), so low gets Standard paint. FEEL may pass `quality: ctx.quality`
  explicitly.
- Tried a low-quality blob shadow under cars. It ended up under the road because the in-game root height differs from the
  model's rest pose, so I reverted it. It is still a good idea if VEHICLE exposes the ground height.
- Bloom: kept FX's threshold of 2.0 (linear HDR) rather than the 1.0–1.1 CARS asked for. With the ACES grade, 1.0 makes
  sunlit white paint and decals glow. Headlights (emissive 2.4), brake lights (4.5) and flares still bloom. Checked in
  daylight screenshots: headlights glow modestly and don't blow out.

## 4. Performance / quality / memory
- Measured uncapped on this machine (`--no-vsync`, downtown, 20 cars) before other agents loaded the GPU: high about
  377 fps (p99 7.3 ms, 477 draws, 510k tris); low about 757 fps (97 draws, 230k tris).
- **The machine was shared with other agents' game instances** (up to 50 electron processes, 91% CPU), so absolute fps
  in a single run is noisy. I therefore ran an **interleaved A/B against the pre-polish baseline** (commit `3b2323c`, built
  to `scratch/game_base.js`), 20 cars, high, two rounds each:

  | Track | Baseline avg fps (p99 ms) | This branch avg fps (p99 ms) |
  |---|---|---|
  | boardwalk | 59.8 (24.6), 59.9 (24.5) | 59.2 (24.6), 59.6 (26.1) |
  | downtown | 60.0 (17.5), 59.8 (21.1) | 59.5 (24.2), 59.9 (18.0) |

  This branch matches the baseline within noise. Life system CPU (`--stats` prints `[life]`) is 0.15–0.3 ms per frame.
- **Final sweep** on the final build (`scratch/sweep.sh`: 20-car race on every circuit, derby with 20, main menu, all on
  high): **0 console errors** everywhere.

  | Run | Avg fps (vsync 60) | p99 frame time |
  |---|---|---|
  | downtown | 56.8 | 26.1 ms |
  | suburbs | 57.4 | 19.9 ms |
  | docks | 57.4 | 17.4 ms |
  | boardwalk | 57.4 | 17.5 ms |
  | derby | 58.7 | 17.0 ms |
  | menu | 58.7 | 17.6 ms |

  **Presets really scale** (uncapped suburbs, 20 cars, `--no-vsync`):

  | Preset | Avg fps | p99 | Draws |
  |---|---|---|---|
  | low | 627 | 6.8 ms | 92 |
  | medium | 247 | 10.8 ms | 531 |
  | high | 170 | 15.5 ms | 685 |

  Worst draw count seen was about 1280 (downtown after a big pile-up). It comes from separate car-part meshes and their
  shadow pass (about 25 draws per car, by CARS' design) plus detached parts, and stays under the 1500 budget.
- Presets (all already wired): **low** has no shadows, pixel ratio 0.75, no MSAA, no bloom, no sanitize pass, 1.4k+1k
  particles, debris pool 140, life 70/48/160. **Medium** has a 1024 shadow map over a 60 m frustum, pixel ratio up to 1.25,
  2x MSAA, bloom at 0.6 resolution, 2.8k+2k particles, debris 260, life 180/110. **High** has a 2048 shadow map over 75 m,
  pixel ratio up to 2, 4x MSAA, full bloom, 5.2k+3.6k particles, debris 420, life 320/190.
- Props: I did not distance-cull or density-reduce them per quality. They are instanced (about 30 draws for about 1000 props,
  roughly 100k tris), and prop counts feed the destruction score, so peers on different presets would score differently
  online.
- **Leak test:** `--dev=world --eventLoop=8 --eventSecs=8 --autodrive` chains real `quickRace` loads over every track plus
  derby. It logs GPU geometries, textures, programs and bodies while live and while idle between events, and lists which
  uploaded geometries survive an unload, with stack traces.
  - Textures plateau at 63 once every track has been visited (cached world, FX and car textures).
  - Programs stay at 24 when idle.
  - Physics bodies go to 0.
  - Idle geometries creep up by about 10–15 per event. They are all `[position,normal,color]` character body-part bakes from
    `src/ragdoll/character.js` `_baked`, which is keyed by (part, variant, shirt), so it is a bounded cache filling up, not a
    leak.
  - `--dev=world --reload=3` (track build/dispose x15) is flat at 3 geometries, 43 textures, 0 bodies.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=fx --nanDebug --exitAfter=20 --timeout=50        # pixel probe: expect only "[pixelprobe] ok"
node_modules\electron\dist\electron.exe . --dev=world --track=downtown --view=boom --boomAt=2 --shots=1.9,2.5,3.6 --shotPrefix=scratch/boom --exitAfter=4.5 --timeout=60
node_modules\electron\dist\electron.exe . --quick=race --track=suburbs --autodrive --ai=19 --stats --exitAfter=16 --timeout=60   # [life] timing with --stats
node_modules\electron\dist\electron.exe . --dev=world --eventLoop=8 --eventSecs=8 --autodrive --exitAfter=80 --timeout=140       # leak report
```

## Open issues / requests to other modules
- **FEEL (camera):** the spectator director sometimes puts the camera inside geometry (seen inside a start-gantry pole on
  docks). The menu attract "IN-CAR" shot shows a big close-up of the hood. Consider a clearance raycast for director cams.
- **FEEL (vehicle):** explosions push props and debris (WORLD); car push is yours. For the "shockwave sends cars flying"
  spectacle, match the new prop kick (about 19 m/s at the centre, sqrt falloff, up-kick roughly equal to the outward push).
- **FLOW/UI or AUDIO (optional):** `life:ped-hit {car, position}` fires when a car launches a pedestrian. It could score a
  small "PEDESTRIAN BOWLING" trick or play a comic yelp. Pedestrians are local-only cosmetics, like props.
- **STUNTS (ragdoll owner):** the character bake cache `_baked` grows to (part x variant x shirt). It is bounded but could
  be trimmed if memory matters.
- The arena gets birds but no pedestrians (the crowd is in the stands).
