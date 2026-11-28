# WORLD module handoff

Owner: WORLD (`src/world/*`). Everything is procedural (no assets) and deterministic from `def.seed` via `makeRng`.

## What's built
| File | What |
|---|---|
| `Track.js` | `buildTrack(def, ctx)` + `TrackPath` (contract kept). Circuit generator: filleted-corner centerline with elevation + kicker jumps, road ribbon (lane-marking texture, red/white kerbs in corners), curbs + sidewalks, terrain grid (trimesh), sponsor-band jersey barriers / hedges / guardrails (cuboid colliders), runoff zones (barrier pushed back → breakable fences + junk lots), start/finish gantry with banner + checker line, 16 checkpoints, 24-slot staggered 2-wide grid, minimap, curvature, water. |
| `tracks.js` | Catalog: `downtown` (Neon Downtown), `suburbs` (Maple Heights), `docks` (Rustwater Docks, golden hour), `scrapbowl` (derby arena), **`boardwalk`** (Surfside Boardwalk, new 5th track). Layout data format documented in the header. |
| `decor.js` | Theme decoration: building rows + skyline filler, houses with lawns/garages, sidewalk furniture, corner clusters (tire stacks, explosive barrel parties, cones), road-works chicanes, runoff lots, billboards, crosswalks + traffic lights, landmarks (overpass, parking garage, gas station, strip mall, construction site), docks (container stacks, gantry cranes, ships, harbor water). |
| `buildings.js` | Building generator (facade atlas UVs, storefront bays, neon shop signs, awnings, roofs/parapets/AC units/water towers/antennas, setback towers, roof billboards, graffiti), houses, container stacks, cranes, static trees. |
| `props.js` | `PropSystem` + `PROP_TYPES` (40 types: cones, barriers, picket/wood fences, crates, barrels, **explosive red barrels**, **propane tanks**, tire stacks/walls, trash cans, dumpsters, mailboxes, **hydrants**, news boxes, phone booths, benches, lamp posts, traffic lights, road signs, bus stops, fruit stands, port-a-potties, shopping carts, pallets, hay bales, beach balls, garden gnomes, junk cars, wrecks, planters, trees, palms, forklifts, jersey barriers). 800–2100 props per track. |
| `debris.js` | `DebrisSystem` (contract kept) + `spawnBox()` instanced box debris (1 draw call), pooled (low 140 / med 260 / high 420), sleep, shrink-fade, distance despawn, `blast()`. |
| `environment.js` | Sky dome shader (3-stop gradient, sun disc + glow, stars at night), cloud billboards, distant silhouettes (skyline/hills/cranes), fog matched to the sky, hemisphere + sun with camera-following texel-snapped shadow frustum, PMREM `scene.environment` from the sky, exposure per preset. Presets: `day` `sunset` `dawn` `overcast` `night` (`TIME_OF_DAY_PRESETS`). |
| `arena.js` | Scrapbowl: oval dirt bowl, red/white banked edge, sponsor wall ring, 6 kicker/table ramps, 8 junk piles, tire walls, grandstands with crowd, flags, floodlights, billboards. |
| `stadium.js` | `buildStuntStadium(ctx, {seed, timeOfDay, variant})` for MODES (see below). |
| `textures.js` / `texviewer.js` | Procedural canvas textures (facades, storefront/sign/billboard/graffiti atlases, road, sidewalk, crowd, banner, sponsors, water, ...) cached globally (`getTex`, `atlasUV`). |
| `geom.js` | `MeshBuilder` / `BuilderSet`: merged vertex-colored geometry per material (≈120–150 draw calls per track incl. props). |
| `devscene.js` | `--dev=world` cinematic flyover + explosive chain test. |

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=world --track=downtown --shots=2,4 --shotPrefix=scratch/w --exitAfter=6 --timeout=60
   --track=downtown|suburbs|docks|scrapbowl|boardwalk|stadium|stadium-water|textures   --view=chase|top|orbit   --t0=0.3  --boomAt=3
node_modules\electron\dist\electron.exe . --quick=race --track=docks --autodrive --ai=19 --stats --exitAfter=16 --timeout=60
node_modules\electron\dist\electron.exe . --quick=derby --track=scrapbowl --autodrive --exitAfter=12 --timeout=60
```
The devscene logs build time, prop counts and, 2 s after the detonation, `broken / explosions / debris` counts.
Perf measured: 60 FPS with 20 cars on docks (≈120–145 draws, 270–430k tris), track build 300–500 ms.

## Contract additions (all optional for consumers)
- `track.isInWater(pos)`, `track.waterLevel` — docks harbor + boardwalk sea. **Modes should respawn cars where `track.isInWater(car.position)`** (they also fall below nothing: the water bed is ~4 m under the surface, so the `bounds.min.y` check alone will NOT catch them).
- `track.getMinimap()` → `{points:[[x,z],...], bounds:{minX,maxX,minZ,maxZ}}`.
- `track.path.samples[i].curvature` (|1/m|), `.curvatureSigned` (+ = turning right), `track.path.curvatureAt(t)`.
- `track.jumps` `[{t0, tTop, t1}]` (lap fractions of each kicker; `getRespawn` never drops you on a ramp).
- `track.groundHeightAt(x, z)`, `track.width`, `track.props` (PropSystem: `detonate(prop)`, `queryRadius(pos, r)`).

## Events
- `prop:hit` `{prop, car, point, impulse, material, kind, value, nitro}` — `value`/`nitro` are non-zero only on the FIRST car hit of a prop (score for knocking cones/barrels that never break).
- `prop:broken` `{prop, car, position, material, kind, value, nitro}` — `kind:'hydrant'` → FX water fountain. `nitro` = suggested nitro refill (0..1 tank fraction; ~0.005–0.05).
- `explosion` `{position, radius (10–11), force: 14, source:'barrel'|'propane', car}` — emitted by explosive props. **`force` semantics: velocity change in m/s at the center, linear falloff to 0 at `radius`**, plus an upward kick (that's what props/debris use).
- WORLD listens to `explosion` (from anyone): blasts every prop/debris in the radius, breaks fragile props, chain-detonates explosives after 0.1–0.3 s. Only touches prop/debris bodies.

## Stunt stadium (for MODES)
`const st = await buildStuntStadium(ctx, {seed, timeOfDay:'day', variant})` → `{group, environment, start:{position, quaternion}, runwayLength, rampTop:{position, direction}, landing:{origin, direction, width:130, length:270}, update(dt,camera), fixedUpdate(dt), dispose(), isInWater(pos), waterLevel, lake, groundHeightAt(x,z), bounds, props}`.
Runway along +Z from an elevated start tower (y=22) down to a 6 m wooden kicker (lip at z≈332), then a mowed landing field with distance lines every 10 m (yellow every 50 m) and painted numbers, grandstands with crowds + flags, floodlights, billboards. `variant:'water'`: a sunken lake (bed 2.5 m deep, surface y=-0.25) with a **sensor** collider `{kind:'trigger', water:true, surface:'water'}` covering it (COLLISION_EVENTS enabled) + `st.isInWater(pos)`. Call `st.fixedUpdate(dt)` (props bookkeeping) and `st.update(dt, camera)` each frame.

## Requests to other modules
- **MODES**: respawn on `track.isInWater(car.position)`; award `prop:broken.value` / `.nitro` (and `prop:hit.value` for first knocks); stunt stadium API above.
- **VEHICLE**: on `explosion`, push cars yourself and do NOT use `physics.explode()` without a filter (it would kick props/debris a second time); filter to `userData.kind === 'car'`. Wheel raycasts read `userData.surface` (`asphalt` road/sidewalk, `grass`/`dirt` terrain, `dirt` arena floor, `sand` stadium lake bed, `metal` arena ramps).
- **FX**: `prop:broken` with `kind` (`hydrant` fountain, `phone`/`busstop` glass, `stand` fruit, `potty`, `mailbox`/`newsbox` paper burst) and `material`; `explosion` for fireball/shockwave ring. The devscene calls `ctx.fx.explosion(pos, 1)` on every explosion for a visual check.
- **LEAD**: the texture subagent accidentally created an empty file `C:\Git\PerfectCarGame\src\world\textures.js` in the main checkout (0 bytes, outside my worktree; I did not touch it). Please delete it before merging (the real file is on branch `mod/world`).

## Known issues / notes
- Shop windows are not breakable props (buildings sit behind the barrier collider); destructibles live on sidewalks, corners, runoff lots and road-works zones.
- Props behind barriers (none placed there) — static scenery only.
- No true alternate-route shortcuts yet; runoff lots at corners act as smash-through cut zones (fences + junk), arena/stadium unaffected.
- Prop physics is local per peer (not network-synced) — props are cosmetic/score only, as in the architecture.
