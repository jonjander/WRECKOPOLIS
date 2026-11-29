# FIX-FOREST: forest race circuits

The product owner asked for more race tracks, specifically forest tracks ("Flera race-banor, skogsbanor"). This branch adds
two forest circuits, each with its own character, as a new `forest` theme. Everything is procedural and deterministic
from the track seed (`makeRng`). There are no new dependencies, and the net wire format and `PROTOCOL_VERSION` are unchanged.

| id | Name | Look | Lap | Highlights |
|---|---|---|---|---|
| `pinecrest` | **Pinecrest Rally** | sunny pine and spruce forest, `day` | 1.86 km, y 0..15 m | Mixed asphalt and **gravel** (640 m of the lap is `gravel` surface, with dust). Lumber mill with a spinning saw blade, silo, smokestack, log truck and a log yard full of stacked log piles that tumble, plus fuel drums and propane. Two river bridges (blue girders, red and white railing). Lake shore with a pier, boat house and canoes. Hill crest with a hairpin. Two kicker jumps lined with hay bales. |
| `amberwood` | **Amberwood Hollow** | bright autumn woods (maple, birch, oak, a few pines), new `autumn` preset | 1.81 km, y 0..12 m | Campground (tents, picnic tables, outhouses, coolers, firewood, a camper van, a log ranger cabin, an animated campfire, a CAMPGROUND sign). Red **covered bridge** over a creek. **Waterfall** with a boulder cliff, an animated water sheet and foam, falling into a pool that feeds the creek and a pond. Ranger lookout tower on the hill. Farm clearing (red barn, silo, tractor, round bales, hay, pumpkins). Carved entrance sign. |

Both tracks are registered in `tracks.js` as `type: 'circuit'`, so they appear in the lobby ONE EVENT list, Quick Race,
WRECK CUP playlists and the menu attract race automatically.

## Files

### New (mine)
- `src/world/forest.js`: the theme. It contains:
  - The Track/decor hooks (listed under "Shared-file edits" below).
  - Palettes, plus a forest-density noise that makes sunny clearings.
  - The `timber` barrier: log rails on wooden posts with reflector caps. On bridges it becomes a white and red railing.
  - Bridges: deck underside, girders, piers.
  - Landmarks: `lumbermill`, `lakeside`, `campsite`, `rangertower`, `coveredbridge`, `waterfall`, `farm`, `entrance`.
  - Trail crossings at the walker crossing points: dirt trails into the woods, stiles over the fence, direction posts, and hiker warning signs 25 m before each crossing.
  - Roadside dressing: hay walls before jumps, saplings, stumps and firewood on the verge, explosive "fuel depots" on straights, billboards.
  - The forest itself: trees, bushes, rocks, flowers, mushrooms and fallen logs.
- `src/world/forestWater.js`: natural water as a signed distance field. Supports lakes (ellipses) and rivers (smoothed polylines). Pure math, no THREE.
- `src/world/forestProps.js`: 16 new destructible prop types, spread into `PROP_TYPES`:
  - `log`: lying log, stacked into piles.
  - `woodpile`, `picnic`, `outhouse`, `tent` / `tent2`, `trailsign`.
  - `sapling`: a small pine that snaps.
  - `marker`: Scandinavian roadside reflector post, used instead of lamp posts.
  - `cooler`, `canoe`, `roundbale`, `stump`, `pumpkin`.
  - `fueldrum`: green forestry drum, **explosive** (`explosive: 'barrel'`, same shockwave as the red barrels).

### Trees and performance design
- The forest is **chunked merged meshes**: 160 m tiles, all using one flat-shaded vertex-coloured `foliage` material. Templates are stamped straight into typed arrays, so there are no per-tree objects.
- Frustum culling works per tile, for the main camera and for the 150 m shadow frustum. Tiles more than 720 m away (470 m on low quality) are hidden; at that distance the fogged pine-ridge silhouettes take over.
- Triangle budget per object:

  | Object | Triangles |
  |---|---|
  | pine / spruce | 32 / 38 |
  | broadleaf | ~48 (2 icosahedron canopies) |
  | birch | ~60 |

- Trees in the first 14 m behind the barrier get **trunk colliders** (cuboids). They are the same on every peer.
- Far trees and undergrowth are cosmetic. They are thinned on `low` (−45 %) and `medium` (−25 %) using the same random stream, so collider and prop placement never depend on quality.
- Counts on high quality:

  | Track | Trees | Trunk colliders | Bushes/rocks/flowers | Forest triangles |
  |---|---|---|---|---|
  | pinecrest | ≈9.8k | ≈385 | ≈1.8k | ≈460k |
  | amberwood | ≈9.8k | ≈366 | ≈1.8k | ≈580k |

- On low quality it is ≈5.4k trees and 244k / 328k triangles.

### Shared-file edits (merge risk: all small and surgical)
| File | Edit |
|---|---|
| `src/world/tracks.js` | Two new circuit entries appended after `boardwalk`, plus a comment describing the new layout keys. FIX-DERBY2 also appends arenas here: a trivial conflict at the end of the array. |
| `src/world/Track.js` | Import of `forest.js` / `forestWater.js`. The changes, in build order: `_makeMaterials` calls `forestMaterials`. `layout.water` with `lakes` / `rivers` uses the SDF water field. `forestRoadSections` sets `this.gravel` and `this.bridge`. `_buildRoad`: gravel sections use the `dirt` set and a separate `gravel` physics trimesh, forest shoulders use the `shoulder` set, forest skirts are 2.6 m deep. `_buildTerrain` calls `forestTerrainColor`, which handles the forest floor and lake and river banks/beds; the old harbor cliff is skipped when `waterField` is set. `_buildBarriers`: new `timber` style, and timber colliders use material `wood`. `_buildJumpWings`: forest verge colour and grass surface. `shadowless` gains `shoulder` and `dirt`. |
| `src/world/decor.js` | Import. `THEMES.forest`. `forestLandmarks(ctx)` after `placeLandmark`. `decorateForest(ctx)` at the end. `cfg.lampKind`. Forest junk list, runoff lot kinds, `fenceKind`. Corner tyre stacks become hay. `reserveSideStreets` / `placeCrosswalks` skip `forest` (trail crossings replace them). |
| `src/world/props.js` | **2 lines only**: `import { FOREST_PROP_TYPES }` and `...FOREST_PROP_TYPES` at the end of `PROP_TYPES`. FIX-PERF3 works in this file; no hit-path code is touched. |
| `src/world/environment.js` | New `autumn` preset: golden but high sun (40°), warm fog matching the horizon. Forest silhouettes: greener hills plus a ragged pine treeline ring. |
| `src/world/life.js` | No lawn sprinklers on `forest` (1 line). |
| `src/world/devscene.js` | `--view=look:<name>` takes `--lookDist/--lookH/--lookAng/--lookSpin`. `--reload` includes the forest tracks. |
| `src/blood/walkers.js` | 3 lines: `this.dogP` is 0.30 on forest tracks (0.16 elsewhere) for sidewalk walkers; crossers use `dogP + 0.1`, so 0.40 on forest and an unchanged 0.26 elsewhere. Hikers bring their dogs. Other tracks are unchanged. |

### Walkers (blood mode) on forest roads
These needed no special code. The forest shoulders are 3 m wide, so the existing crowd walks them:
- Strollers and dog walkers use the gravel footpath.
- Crossers shuttle across at the trail crossings (from `crossingIndices`), the mid-block spots, and the walkers' own seeded jaywalk spots.

Forest runs measured: pinecrest 13–14 crossings, 91–108 crossers, 98–292 strollers (low/high quality); amberwood 15 crossings, 114 crossers. Kills stay dead (`deadSpawnViolations=0`).

## How to test
```
node build.mjs
npx electron . --quick=race --track=pinecrest --autodrive --ai=19 --laps=1 --stats --propScan --exitAfter=150 --quality=low --width=960 --height=540 --timeout=220
npx electron . --quick=race --track=amberwood --autodrive --ai=19 --laps=1 --stats --propScan --exitAfter=150 --quality=low --width=960 --height=540 --timeout=220
# landmarks (devscene look view)
npx electron . --dev=world --track=pinecrest --view=look:lumberMill --lookDist=50 --lookH=12 --lookSpin=0 --shots=2 --shotPrefix=scratch/f --exitAfter=3 --boomAt=99 --timeout=60
#   pinecrest markers: lumberMill, lakeside, bridge0, bridge1, entranceSign
#   amberwood markers: campsite, coveredBridge, waterfallView, rangerTower, farm, entranceSign
npx electron . --dev=world --track=pinecrest --view=boom --boomAt=2 --boomTarget=densest --shots=2.3,2.7 --shotPrefix=scratch/boom --exitAfter=5 --timeout=60
node scratch/plot.mjs pinecrest     # (local helper, not committed: top-down layout PNG)
```

## Results
All runs were made on a shared PC with 5–8 other agents' Electron instances running. The GPU (RTX 4090) sat at about 25 % utilisation, so absolute FPS is limited by CPU contention.

**20-car AI races** (`--ai=19 --laps=1 --autodrive`, low quality 960x540, final build):

| Track | Finishers | P1 | P20 | Best lap | Errors | Prop overlaps | Respawns |
|---|---|---|---|---|---|---|---|
| pinecrest | 20/20 | 85.4 s | 107.1 s | 83.5 s | 0 | prop-prop 0, prop-static 0 (1382 props) | 7, all in the first 30 s |
| amberwood | 20/20 | 72.0 s | 97.9 s | 64.8 s | 0 | prop-prop 0, prop-static 0 (1462 props) | 3 |

- The 7 pinecrest respawns came from the stock barrel-wall chain-reaction spot after corner 1 (22 barrel blasts as the bunched field arrived).
- Earlier runs at high quality also finished every car. The pinecrest lap record is 75.6 s.

**Blood mode.** Walkers were present in every run (13–15 crossings, 90–114 crossers). People and dogs cross at the trail crossings; screenshots were checked. Kills stay dead (`deadSpawnViolations=0`).

**Explosions.** `--view=boom --boomTarget=densest` on pinecrest gave 22 chained explosions and 40 props broken: the shockwave and debris work. The new green `fueldrum` chains too.

**Performance.** Spike-profiler A/B under the same contention, high quality 1600x900, 20 cars:

| Track | R.render median | Rapier per step median |
|---|---|---|
| suburbs | 19.1 ms | 5.8 ms |
| pinecrest | 15.3 ms | 5.8 ms |
| amberwood | 15.3 ms | 4.1 ms |

- On render cost per frame the forest tracks are no more expensive than suburbs.
- High quality: maximum draws 600–1000, the same range as suburbs (570–1050). Maximum triangles are 0.9–1.18M (suburbs 0.8–0.9M).
- Low quality, amberwood alone: 59 FPS average.
- Track build time is 0.7–0.9 s; the forest itself takes 40–110 ms.

**Leaks.** `--dev=world --reload=2` built, rendered and disposed all 7 tracks twice. The counts stayed flat: geometries 3, textures 32 (the cached set), 0 bodies, heap 78 MB.

**Other checks.**
- `--uiTest`: fails=0.
- `node src/net/test/session.test.mjs`: all tests passed.

**Visual issues found and fixed.**
- **Endless sea:** the harbor water plane (2.8 km) showed beyond the terrain edge. Lake/river tracks now clip the water quad to the water bodies and the terrain grid.
- **Grass through the asphalt:** on steep kickers the 8 m terrain triangles bulged through the road. Under-road terrain on forest tracks now sinks with the road slope. **The same geometry exists on the city tracks' kickers** (`Track._buildTerrain` uses a fixed 0.35 m offset). I did not change those; see "Requests".

## Known issues / notes
- The AI does not know that gravel has less grip; it learns online (`gripScale`). Wall contacts are a bit higher than on the city tracks (narrower 16 m road, timber fence close to the shoulder), but every car finished in every run.
- Hikers are the existing 80s character set (no backpacks). There are no static campers at the campsite; the walkers only live along the road.
- The menu attract race now also picks forest tracks at random.
- Visual pop: forest tiles beyond 720 m are hidden. In fog this is barely visible; the pine-ridge silhouettes cover the horizon.

## Requests to other modules
- **LEAD / WORLD**: `Track._buildTerrain` sinks terrain under the road by a fixed 0.35 m. On steep road sections, mainly kicker ramps, the planar 8 m terrain triangles can poke through the asphalt as a grass patch; I saw it on Amberwood's kicker before fixing it. The forest fix (in `forestTerrainColor`) is `y = min(y, roadY - 0.35 - max(0, slope - 0.04) * 5)`. Applying it to every theme would fix the docks (h 7) and suburbs kickers if they have the same artefact. I left them unchanged to keep this branch out of other tracks.
- **AI** (optional): `track.gravel[i]` (Uint8Array per path sample) marks loose-surface road. Corner speed could start lower there instead of learning it.
- **FX** (optional): bridges are `track.bridge[i]`. Splash/dust could switch to wood/metal rumble on the covered bridge.
