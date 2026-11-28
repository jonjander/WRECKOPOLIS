# WORLD module handoff

Owner: WORLD (`src/world/*`). Everything is procedural (no asset files) and deterministic from `def.seed` via `makeRng`,
so every peer generates the same track. Stub contracts are kept (`buildTrack`, `TrackPath`, `createEnvironment`,
`DebrisSystem`, `TRACKS`/`getTrackDef`/`CIRCUITS`/`ARENAS`).

## What's built
| File | What |
|---|---|
| `Track.js` | `buildTrack(def, ctx)` + `TrackPath`. Circuit generator: centerline with filleted corners, elevation and kicker jumps; road ribbon with a lane-marking texture and red/white kerbs in corners; curbs and sidewalks; terrain grid (trimesh, grass/paved/sand tinted, asphalt runoff lots); sponsor-band jersey barriers / hedges / guardrails (cuboid colliders); **runoff zones** (barrier pushed back, with breakable fences and a junk lot); **shortcuts** (see below); start/finish gantry with banner and checker line, plus a grandstand full of fans beside the line; 16 checkpoints; 24-slot staggered 2-wide grid; minimap; curvature; water. Neon signs pulse and flicker, water drifts, crowds bounce. |
| `tracks.js` | Catalog: `downtown` (Neon Downtown), `suburbs` (Maple Heights), `docks` (Rustwater Docks, golden hour), `scrapbowl` (derby arena), and a new 5th track `boardwalk` (Surfside Boardwalk: pastel beach town with palms, a wooden boardwalk along the sea, a pier, a spinning Ferris wheel and surf shacks). Lap lengths: downtown 1.81 km, suburbs 1.88 km, docks 1.54 km, boardwalk 1.61 km. The layout format is documented in the file header. |
| `decor.js` | Theme decoration: building rows and skyline filler; houses with lawns and garages; sidewalk furniture; corner clusters (tire stacks, explosive barrel groups, cones); road-works chicanes; runoff lots; billboards; crosswalks with traffic lights and closed-off side streets (city-grid look); landmarks (overpass, parking garage, gas station, strip mall, construction site, the Maple Heights water tower); buildings lining the alley; docks (container stacks, gantry cranes, ships, harbor). |
| `buildings.js` | Building generator: facade atlas UVs, storefront bays, neon shop signs, roofs with parapets, AC units, water towers and antennas, setback towers, roof billboards, graffiti. Also houses, container stacks, cranes and static trees. |
| `props.js` | `PropSystem` + `PROP_TYPES`, 40 destructible types (list below). Props are placed deterministically and overlapping placements are rejected. Counts: downtown ≈1000, suburbs ≈1900, docks ≈900, boardwalk ≈750, scrapbowl ≈400. |
| `debris.js` | `DebrisSystem` (contract kept) plus `spawnBox()` for instanced box debris (one draw call). Pooled (low 140 / med 260 / high 420); pieces sleep, shrink and fade, and despawn by distance. Also `blast()`. |
| `environment.js` | Sky dome shader (3-stop gradient, sun disc and glow, stars at night), cloud billboards, distant silhouettes, fog matched to the sky, hemisphere light plus a sun whose shadow frustum follows the camera with texel snapping, PMREM `scene.environment` from the sky, exposure per preset. Presets: `day`, `sunset`, `dawn`, `overcast`, `night` (all bright and readable; exported as `TIME_OF_DAY_PRESETS`). |
| `arena.js` | Scrapbowl: oval dirt bowl, banked edges with red/white top stripe, sponsor wall ring, 6 kicker and table ramps, 8 junk piles, explosive barrel rows, tire walls, grandstands with crowd, flags, floodlights, billboards. Spawn ring faces the center; 4 checkpoints on an AI wander ellipse. |
| `stadium.js` | `buildStuntStadium(ctx, {seed, timeOfDay, variant})` for MODES (see below). |
| `textures.js` / `texviewer.js` | Procedural canvas textures (facades, storefront / sign / billboard / graffiti atlases, road, sidewalk, crowd, banner, sponsors, water, ...), cached globally (`getTex`, `atlasUV`). |
| `geom.js` | `MeshBuilder` / `BuilderSet`: merged vertex-colored geometry per material. Totals are about 120–190 draw calls per track including props and cars. |
| `devscene.js` | `--dev=world`: cinematic flyover plus an explosive chain-reaction test. |

The 40 prop types: cones, barriers, picket and wood fences, crates, barrels, explosive red barrels, propane tanks, tire stacks and walls, trash cans, dumpsters, mailboxes, hydrants, newspaper boxes, phone booths, benches, lamp posts, traffic lights, road signs, bus stops, fruit stands, port-a-potties, shopping carts, pallets, hay bales, beach balls, garden gnomes, junk cars, wrecks, planters, trees, palms, forklifts and jersey barriers.

### Shortcuts
Each shortcut leaves the road through a gap in the barrier and rejoins later. No checkpoint is ever placed inside the span a shortcut skips.

| Track | Shortcut | Contents |
|---|---|---|
| downtown | Brick alley through the block inside corner F | Lined with buildings; dumpsters, crates, explosive barrels |
| suburbs | Construction-site dirt road with a dirt kicker jump | Plywood fences, breakable fence segments at both entries, cones, hay, propane |
| docks | Roofed warehouse tunnel cutting corner C | Crates, pallets, barrels |

The AI does not use shortcuts (they are not on `track.path`). `track.shortcuts[i].pts` holds the centerlines if AI wants them later; `getMinimap().shortcuts` returns them too.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=world --track=downtown --shots=2,4 --shotPrefix=scratch/w --exitAfter=6 --timeout=60
```
Devscene options:
- `--track=downtown|suburbs|docks|scrapbowl|boardwalk|stadium|stadium-water|textures`
- `--view=chase|top|orbit|shortcut|shortcut-top|look:<objectName>` (e.g. `look:ferrisWheel`)
- `--tod=day|sunset|dawn|overcast|night`
- `--t0=0.3` (start position along the lap), `--speed=22`, `--boomAt=3`
- `--reload=3`: leak test that builds, renders and disposes every track 3 times and logs GPU geometries/textures, physics bodies and heap. Result: stable at 2 geometries, 40 textures (the cached set), 0 bodies, 73 MB heap.

Race and derby runs:
```
node_modules\electron\dist\electron.exe . --quick=race --track=docks --autodrive --ai=19 --stats --exitAfter=16 --timeout=60
node_modules\electron\dist\electron.exe . --quick=derby --track=scrapbowl --autodrive --exitAfter=12 --timeout=60
```
The devscene logs build time and prop counts, and 2 s after the detonation it logs broken / explosions / debris counts.

Results of my test runs:
- No console errors on any track in race, derby or devscene runs.
- 60 FPS with 20 cars on docks and with 12 cars on downtown, at about 120–190 draws and 270–430k triangles.
- Track build time is 300–550 ms.

## Contract additions (all optional for consumers)
- `track.isInWater(pos)` and `track.waterLevel` cover the docks harbor and the boardwalk sea. **Modes should respawn cars where `track.isInWater(car.position)` is true** (instant, as soon as the car touches the water). As a fallback, on water tracks `bounds.min.y` sits 4.5 m below the surface (the bed is 7 m down), so the `position.y < bounds.min.y` check also respawns sunken cars, about 1 s after they hit the water (just after the MODES 0.9 s SPLASHDOWN check).
- `track.getMinimap()` returns `{points: [[x,z],...], shortcuts: [[[x,z],...]], bounds: {minX, maxX, minZ, maxZ}}`.
- Curvature: `track.path.samples[i].curvature` (|1/m|), `.curvatureSigned` (+ = turning right) and `track.path.curvatureAt(t)`.
- `track.jumps` is `[{t0, tTop, t1}]`, the lap fractions of each kicker. `getRespawn` never puts a car on a ramp.
- Also: `track.groundHeightAt(x, z)`, `track.width`, `track.shortcuts`, and `track.props` (the PropSystem, with `detonate(prop)` and `queryRadius(pos, r)`).
- `createEnvironment(scene, {theme, timeOfDay, renderer, quality, seed})` also returns `hemi`, `preset`, `sunDirection`, `horizonColor` and `skyColor`. Pass `renderer` (the `Renderer` wrapper or a `WebGLRenderer`) to get PMREM reflections and per-preset exposure. Both are restored on `dispose()`.

## Events
- **`prop:hit`** `{prop, car, point, impulse, material, kind, value, nitro}`. `value` and `nitro` are non-zero only on the first car hit of a prop. This scores knocking over cones and barrels that never break.
- **`prop:broken`** `{prop, car, position, material, kind, value, nitro}`. `kind: 'hydrant'` should trigger the FX water fountain. `nitro` is a suggested refill (0..1 fraction of the tank, about 0.005–0.05).
- **`explosion`** `{position, radius (10–11), force: 14, source: 'barrel'|'propane', car}`, emitted by explosive props.
  - **`force` is the velocity change in m/s at the center**, falling off linearly to 0 at `radius`, plus an upward kick. That is how props and debris use it.
- **WORLD listens to `explosion` from anyone.** It blasts every prop and debris piece in the radius, breaks fragile props, and chain-detonates explosives after 0.1–0.3 s. It only touches prop and debris bodies.

## Stunt stadium (for MODES)
```
const st = await buildStuntStadium(ctx, {seed, timeOfDay: 'day', variant})
```
Returns `{group, environment, start: {position, quaternion}, runwayLength, rampTop: {position, direction}, landing: {origin, direction, width: 130, length: 270}, update(dt, camera), fixedUpdate(dt), dispose(), isInWater(pos), waterLevel, lake, groundHeightAt(x, z), bounds, props}`.

Layout:
- The runway runs along +Z from an elevated start tower (y=22) down to a 6 m wooden kicker; the lip is at z≈332.
- After the lip comes a mowed landing field with distance lines every 10 m (yellow every 50 m) and painted numbers.
- Around it: grandstands with crowds and flags, floodlights, billboards.

`variant: 'water'` adds a sunken lake: the bed is 2.5 m deep and the surface is at y=-0.25. It has a **sensor** collider `{kind: 'trigger', water: true, surface: 'water'}` covering it (COLLISION_EVENTS enabled), plus `st.isInWater(pos)`.

Call `st.update(dt, camera)` every frame (`st.fixedUpdate(dt)` is optional; the stadium has no props by default). MODES-compatible extras: `st.groundY` (0) and `st.water` `{level, s0, s1, halfWidth}` (s0/s1 measured along `landing.direction` from `landing.origin`). **LEAD:** switch `src/modes/stunts/stadiumBridge.js` to `import { buildStuntStadium } from '../../world/stadium.js'`, as its header describes.

## Requests to other modules
- **MODES**:
  - Respawn cars when `track.isInWater(car.position)` is true.
  - Award `prop:broken.value` / `.nitro`, and `prop:hit.value` for first knocks.
  - Use the stunt stadium API above.
- **VEHICLE**:
  - On `explosion`, push cars yourself. Do NOT call `physics.explode()` without a filter, because it would kick props and debris a second time; filter to `userData.kind === 'car'`.
  - Wheel raycasts read `userData.surface`: `asphalt` (road, sidewalk, alley, tunnel), `grass`/`dirt` (terrain), `dirt` (arena floor and construction shortcut), `sand` (stadium lake bed), `metal` (arena ramps).
- **FX**:
  - Hook `prop:broken` on its `kind` and `material`: `hydrant` → fountain, `phone`/`busstop` → glass, `stand` → fruit, `mailbox`/`newsbox` → paper burst, `potty`.
  - Hook `explosion` for the fireball and shockwave ring.
  - For a visual check, the devscene calls `ctx.fx.explosion(pos, 1)` on every explosion.
- **AI** (optional): `path.samples[i].curvature` / `curvatureAt(t)` support speed planning. Shortcut centerlines are in `track.shortcuts[i].pts`.
- **LEAD**: the texture helper subagent accidentally created an empty file at `C:\Git\PerfectCarGame\src\world\textures.js` in the main checkout (0 bytes, outside my worktree; I did not touch it). Please delete it before merging; the real file is on branch `mod/world`.

## Known issues / notes
- Shop windows are not breakable, because buildings sit behind the barrier collider. Destructibles are on sidewalks, at corners, in runoff lots, in road-works zones, in shortcuts and in the arena.
- Prop physics runs locally on each peer and is not network-synced, as the architecture specifies. Props only affect visuals and score.
- `Track.update` calls `environment.update(dt, camera)`, which moves the sky, clouds and shadow frustum. If a mode renders a track without calling `track.update`, shadows will not follow the camera.
- `track.props` is now a `PropSystem` (the stub had a plain array); the array of props is `track.props.props`. No other module on my branch used it.
- Props are not distance-culled individually (one InstancedMesh per type covers the whole track); measured cost is low (60 FPS with 20 cars, 160–290 draws, ≤ 560k tris), so I left it out.
- The AI does not know about runoff lots: the stub AI sometimes drives into them (or the suburbs lawn verges) and gets stuck among the junk props. The real AI should stay on `track.path`.
- Textures are cached for the whole session. Their total size is fixed, so this is not a leak. Everything else (geometry, materials, bodies, listeners, the PMREM target, the shadow map) is disposed in `track.dispose()` / `stadium.dispose()`.
