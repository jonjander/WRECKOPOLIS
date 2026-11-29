# FIX-CARS: more detailed cars (~2x polygons) that crumple when they crash

Owner (play-test): *"Jag vill att bilarna ska vara lite mer detaljerade, typ 2x polygoner."* and *"Gör så att de blir lite
deformerade när de krockar också."* (cars a bit more detailed, about 2x the polygons; make them deform a bit when they crash).

Branch `fix/cars`. Scope: `src/cars/*` (rewritten), one hook in `src/render/prewarm.js`. **`Car.js` is not touched**: the
model derives everything it needs (remote dents, damage without a contact point) from the public `Car` state it already
gets in `model.update(dt, car)`.

## Results

### Per car: triangles and draw calls (`--dev=cars --demo=0 --carStats`)
Triangles include the seated driver (840 tris, character module, unchanged). Draws = main-pass draw calls of what is
visible; the two headlight flare sprites add 2 draws only while the car faces the camera (they used to be drawn always).

| car | tris before | tris near (after) | x | tris far LOD | draws before | draws near / far | shadow draws before | after near / far |
|---|---|---|---|---|---|---|---|---|
| brute (muscle) | 6712 | 14320 | 2.13x | 6428 | 38 | 4 / 3 | 16 | 3 / 2 |
| vandal (sedan) | 6684 | 13956 | 2.09x | 5938 | 36 | 4 / 3 | 15 | 3 / 2 |
| stallion (coupe) | 6414 | 14130 | 2.20x | 6334 | 40 | 4 / 3 | 18 | 3 / 2 |
| hauler (pickup) | 6764 | 15016 | 2.22x | 7350 | 37 | 4 / 3 | 17 | 3 / 2 |
| mule (wagon) | 6980 | 15092 | 2.16x | 6702 | 37 | 4 / 3 | 15 | 3 / 2 |
| bug (hatch) | 6222 | 13364 | 2.15x | 6378 | 37 | 4 / 3 | 16 | 3 / 2 |
| boxer (van) | 6668 | 14540 | 2.18x | 6138 | 32 | 4 / 3 | 14 | 3 / 2 |
| wedge (wedge) | 6768 | 14232 | 2.10x | 6348 | 38 | 4 / 3 | 16 | 3 / 2 |
| **average** | **6652** | **14331** | **2.15x** | **6452** | **36.9** | **4 / 3** | **15.9** | **3 / 2** |

Near = body + glass + driver (2 meshes). Far = body (shared range) + far-only mesh (coarse wheels, cabin block) + glass; driver,
interior, small details and fine wheels are not drawn. Shadow pass: near = body + driver (2), far = body + far-only mesh.

### Performance (interleaved base/new runs, 3 each; this PC had ~30 other Electron instances running, so FPS is noisy)
**Showroom, 20 cars on screen, all at full detail** (`--dev=cars --many=12 --demo=0 --cam=row --spikeProf --stats`, high):

| | draws (whole frame) | tris | render CPU per frame (R.render avg) | FPS | frame gap p50 |
|---|---|---|---|---|---|
| base 1 / 2 / 3 | 860 | 202.7k | 25.4 / 20.6 / 15.3 ms | 37 / 39 / 60 | 26.9 / 23.1 / 17.2 ms |
| new 1 / 2 / 3 | 191 | 540.2k | 9.9 / 6.2 / 8.9 ms | 60 / 60 / 60 | 16.7 / 16.7 / 16.7 ms |
| **median** | **860 -> 191** | 203k -> 540k | **20.6 -> 8.9 ms** | **39 -> 60** | **23.1 -> 16.7** |

**20-car race** (`--quick=race --track=downtown --autodrive --ai=19 --stats --spikeProf`, high, 1600x900):

| run (base / new) | frame gap p50 | FPS avg | draws (whole frame) | tris | render CPU (R.render) | contention: F.rapier, cpuCal |
|---|---|---|---|---|---|---|
| pair 1 | 89.0 / 57.1 | 10.9 / 13.8 | 729 / 266 | 645k / 699k | 27.8 / 12.2 ms | 29.4 / 22.2 ms, 0.5 / 0.6 |
| pair 2 | 28.6 / 27.0 | 24.0 / 29.3 | 638 / 263 | 637k / 717k | 14.0 / 9.0 ms | 9.6 / 8.7 ms, 0.3 / 0.5 |
| pair 3 | 24.5 / 41.0 | 25.2 / 22.4 | 530 / 251 | 614k / 678k | 12.2 / 10.9 ms | 8.4 / 15.0 ms, 0.3 / 0.5 |
| **median** | 28.6 / 41.0 | 24 / 22 | **638 -> 263 (-59 %)** | 637k -> 699k (+10 %) | **14.0 -> 10.9 ms** | 9.6 / 15.0 ms |

The PC was saturated by other agents' test runs during all of this (FPS 10-30 in BOTH builds, physics alone 8-29 ms per
frame), and the new runs happened to be more contended (higher F.rapier / cpuCal), so frame times/FPS are not a valid
comparison here. What the change controls: draw calls -59 % for the whole race frame (city included), render CPU lower
in every pair despite the heavier contention, triangles +10 % (far LOD). The clean car-only comparison is the showroom
above (20 cars on screen: 39 -> 60 FPS, render CPU 20.6 -> 8.9 ms).

**After merging main (audio + eject-stunt merges), quieter moment of the PC**, same 20-car race, interleaved:

| run (base / new) | FPS avg | frame gap p95 | p99 | frames > 33 ms | > 50 ms | draws | render CPU | F.rapier (contention) |
|---|---|---|---|---|---|---|---|---|
| pair 1 | 58.7 / **60.0** | 30.6 / **17.2** | 39.7 / **22.5** | 52 / **1** | 5 / **0** | 479 / 266 | 7.36 / **3.12 ms** | 3.5 / 2.5 ms |
| pair 2 | 52.7 / 55.9 | 24.9 / 52.2 | 39.5 / 84.6 | 32 / 156 | 5 / 76 | 364 / 237 | 4.65 / 4.88 ms | 3.0 / **5.5 ms** (contention burst during the new run) |

Pair 1 is the cleanest comparison of the session: the 20-car race holds 60 FPS with the new cars (p99 22.5 ms).
Crash test on the merged build (30 s): p99 33 ms, 3 frames > 50 ms, newProgFrames 0, **car.dent 6 ms / 30 calls, worst
frame 1.2 ms**, car.detach 12 / 48 / 3.9.

**Crash test** (`--quick=race --track=downtown --autodrive --crashTest --spikeProf`, 40 s, ~55 explosions, 8 cars):

| run (base / new) | frame gap p50 | p99 | frames > 50 ms | render CPU | car.dent ms total/calls/worst frame | car.detach | new programs |
|---|---|---|---|---|---|---|---|
| pair 1 | 43.0 / 20.3 | 77.3 / 60.7 | 226 / 37 | 13.4 / 7.2 | 9/41/1.7 vs 21/44/8.8 | 22/68/3.7 vs 26/64/5.9 | 0 / 0 |
| pair 2 | 38.6 / 16.7 | 117 / 73.8 | 196 / 69 | 14.7 / 4.8 | 13/51/1.5 vs 21/53/4.5 | 41/87/15.5 vs 21/78/5.3 | 0 / 0 |
| pair 3 | 27.3 / 17.3 | 60.7 / 46.9 | 31 / 12 | 10.1 / 5.7 | 8/56/1.3 vs 18/46/3.8 | 16/62/2.6 vs 23/70/4.7 | 0 / 0 |
| **median** | **38.6 -> 17.3** | **77.3 -> 60.7** | **196 -> 37** | **13.4 -> 5.7** | | | **0 / 0** |

Same caveat (these new runs were less contended: F.rapier 12 vs 5 ms). In these runs the worst dent frames were higher
than base (3.8-8.8 ms, two big head-on dents in one frame): the vertex loops were still running unoptimised in the first
crashes. Fixed afterwards by precomputing the fold axes and a longer one-time warm-up (28 dents on the first car built,
~30 ms behind the loading screen). After the fix (`--carProf`, 30 s crash test): **car.dent 11 ms / 30 calls, worst frame
1.6 ms**; derby crash test: **car.dent 14 / 63 / 2.6, p99 23.4 ms, newProgFrames 0**. Detach worst frames (~5 ms) are
frames where a wreck explodes and 9 parts come off at once (~0.55 ms each; base had up to 15.5 ms).

**Micro-benchmark** in the browser (`--dev=cars --demo=0 --dentBench`, 240 random dents, 40 detach rounds, warm JIT):

| | base | new |
|---|---|---|
| applyDeformation (avg / max) | 0.08 / 0.3 ms | 0.18 / 0.7 ms |
| normals (next model.update, avg / max) | 0.17 / 1.5 ms (whole meshes) | 0.05 / 0.3 ms (dirty vertices only) |
| **dent total per hit** | **0.25 ms** | **0.23 ms** |
| detachPart (avg / max) | 0.10 / 0.2 ms | 0.21 / 0.37 ms |
| repair (avg / max) | 0.26 / 0.6 ms | 0.38 / 0.8 ms (0 when the car was never dented) |

## What changed

### 1. One skinned mesh per car (draw calls 37 -> 4)
- **The whole opaque car is ONE `SkinnedMesh` with ONE material** (paint, chrome, rubber, lamps, grille, plates, interior,
  wheels) plus one glass `SkinnedMesh`; both share one `Skeleton`. Bones = the movable parts: `root, hood, trunk, doorL,
  doorR, bumperF, bumperR, mirrorL, mirrorR, spoiler, popupL, popupR`, the 7 glass panes (door/hatch panes are children of
  their door/trunk bone) and per wheel `w*` (suspension) -> `s*` (steer, the brake caliper rides here) -> `r*` (spin).
  Rigid skinning (one bone, weight 1).
- Bones live **outside the scene graph** in car-local space (`DetachedBindMode`, identity bind matrix), so the bone
  matrices only change when a part moves. `Skeleton.update` is wrapped to skip the recompute/upload unless something
  moved (wheels/hinges/pop-ups set a dirty flag).
- Hiding a part (detached, shattered pane, lost wheel) = scaling its bone to 0. Hinged loose parts = bone rotation (same
  spring-damper physics as before). `model.wheels[i].{pivot, steerGroup, spinGroup}` are now the wheel bones.
- One material: `makeCarMaterial()` in `materials.js` (MeshPhysical clearcoat on high/medium, MeshStandard on low) reads
  per-vertex `aMat = (roughness, metalness, clearcoat, kind)` and `aDmg` (impact scuffs). `kind`: 1 paint (grime, scuffs),
  2 headlight, 3 tail/brake, 4 reverse, 5 amber, 6 chrome/trim (a little grime). Lamps glow through `uLamp` (head, tail,
  reverse, amber intensities: `setLights` only writes a uniform). `uGrime` is the old wear shader.
- The per-car livery atlas grew a **detail strip** (512x512 -> 512x640): flat white / paint / dark texels plus this car's
  grille picture, joke plate, louvers, gauge cluster, seat fabric, chrome model badge (BRUTE, VANDAL, ...) and vent mesh,
  so textured details need no extra material.
- Geometry is built **once per car model** (`template.js`, 20-100 ms per model at the first event, cached); each car copies
  the arrays it mutates (position, normal, colour, aMat, aDmg) and shares the read-only ones (uv, skin, index).

### 2. More detail (~2x triangles)
- **Shell** (`shell.js`): 19-point bevelled ring (rolled sill, 3-point side bulge, rounded shoulder, 2-segment glass band,
  rounded roof rail, crowned roof) instead of 12, stations every 0.145 m instead of 0.17 with 13 per wheel arch.
- **Wheels** (`wheels.js`): 24-segment staggered-tread tyre with tread shading, raised letters / whitewalls, deep rim
  barrel with lip flange, per-style face (5-spoke mag, steelie with slots, van steelie + hubcap, turbine, 8-spoke chrome,
  dog-dish dome, white 4-spoke, gold mesh), lug nuts, centre caps, brake disc, red caliper that steers but does not spin.
- **Details** (`details.js`): round headlamps with chrome buckets/bezels and domed lenses, rect lamps in recessed housings
  with chrome dividers, wrap-around amber corner lamps, fender side markers, 3D grille bars + surround + emblem, taillight
  clusters per style (chrome-ribbed bar, red/amber/white blocks, 80s ribbed strip, vertical bars), bumpers with rub strips
  and chrome overriders, framed plates, chrome badge, aero mirrors with mirror glass, door handles, door cards inside the
  doors, fuel cap, chrome/black beltline strips (split with the doors), drip rails, black B-pillars/window dividers, rubber
  windshield gaskets, wipers, antenna, flared exhaust tips with dark insides, wheel-arch lips (rubber flares on the 4x4 and
  hatch), per model: muscle hood scoop + hood pins, coupe pop-ups + lip + rear-window louvers, pickup bull bar + roll bar
  with light bar + bed rails + spare tyre + mud flaps + tailgate handle, wagon roof rack with feet, hatch roof spoiler
  with third brake light + yellow fog lamps, van roof vent + door track, wedge cambered wing with end plates + louvered
  engine deck with 3D slats + NACA side intakes + chin spoiler.
- **Interior**: dash with padded top, gauge binnacle (atlas gauges), radio, bolstered seats with headrests (fabric
  texture tinted by the seat colour), rear bench, 3-spoke steering wheel, gear lever, rear-view mirror. Glass opacity
  0.84 -> 0.74 so the interior and driver read through it.

### 3. LOD (nearly free switch)
- One vertex buffer; triangles ordered `[near-only | shared | far-only]`. The body mesh's index holds near-only + shared:
  near LOD = all of it, far LOD = `drawRange(shared)`. The far-only triangles (12-segment wheels inside the fine ones, a
  low dark cabin block) are a second small mesh sharing the same vertex buffers, visible only at far LOD (kept separate so
  bakes of the visible meshes, e.g. the stunt ghosts, never contain both wheel versions). Dents move shared vertices, so
  both LODs show them; switching = one `setDrawRange` + one visibility flag.
- Decided per car in the body mesh's `onBeforeRender` from the main camera: far beyond **72 m** (normalised to a 60° FOV,
  so a zoomed/telephoto camera keeps detail longer; 60 m on medium, 45 m on low), back to near below 0.84 x that
  (hysteresis). Far LOD also hides the driver (2 draws + 2 shadow draws). `model.lockLod(0|1|null)` for tests.
- Checked with `--cam=dolly --lodLog`: the switch happens at 72.3 m (60° FOV) / 121 m (38° FOV); at that distance a car
  is ~40 px wide and the swap is not visible.

### 4. Deformation (`deform.js`)
- `applyDeformation(point, dir, strength)` keeps its contract. Vertices inside a sphere (R = 0.3 + 0.36 x strength) are
  found through a **0.2 m vertex grid** (no full-buffer scan) and pushed along the impact direction with a
  `(1 - d²/R²)²` falloff, smooth value-noise lumps (12-25 cm cells, so neighbouring vertices agree: lumpy metal, no
  spikes), **accordion folds** along the push direction and sideways buckling. Each vertex is capped to 0.2-0.3 m (x1.3
  on corners, more in the front/rear crumple zones) **from its rest position**: hits accumulate but the car stays
  readable. Every term depends only on the rest position, so coincident vertices (split normals, a lamp lying on the body,
  a pane edge on the frame) move together: no cracks between pieces.
- **Scuffs**: per-vertex `aDmg` -> dark scorched blotches and bare-metal scrape streaks in the shader around dents; less
  clearcoat, rougher.
- **Normals**: displaced vertices mark their 1-ring dirty; `model.update` recomputes at most 3500 vertex normals per car
  per frame (area-weighted face normals through precomputed vertex->triangle adjacency). A big hit (~2,500 vertices) is
  done in one frame. GPU uploads use attribute **update ranges** covering only the touched span.
- **Popped lights**: lamps within the dent radius (strength > 0.36) go dark (emission off, lens darkened) and the
  headlight flare on that side goes out; one glass-tinkle FX position per hit.
- **Glass**: medium hits **crack** nearby panes (per-vertex crack amount + spider-web texture in the shared glass shader,
  replaces the old cracked-windshield material swap), hard hits shatter them (bone scale 0, FX positions returned as
  before). `setDamageLevel >= 0.45` still cracks the windshield.
- Loose / hanging / detaching parts work as before (part damage -> loose hinge -> pending detach), now on bones: hoods
  flip up, doors swing, bumpers hang by one end, tailgates drop.
- **Remote cars** (multiplayer): they never run the local damage code, so `model.update(dt, car)` watches the replicated
  zone damage (`car.damage`, fed by the existing `dz` net field). When a zone grows by more than 0.035 it adds a
  **deterministic** dent in that zone (position hashed from the car seed + zone + count, strength = 3.2 x growth). No
  wire-format or `PROTOCOL_VERSION` change. Local cars use the same path for damage that arrives without a contact point
  (hard landings): a zone's growth not covered by dents applied in that zone since the last frame becomes a dent there.
- **Detach**: `detachPart` copies the part's current (deformed, posed) triangles into a standalone world-space object
  (contract unchanged: `{object, halfExtents, mass}`, `userData.dispose`). The piece is a `SkinnedMesh` bound to one shared
  1-bone identity skeleton, so it uses exactly the programs the cars already compiled (an earlier version with plain meshes
  compiled a new shadow-depth program on the first detach).
- **Repair** (`repair()`, used by respawn-with-repair and stunt attempt resets): array copies from the template + one
  upload of the touched attributes, bones reset. Skipped entirely for buffers that were never changed.
- A one-time warm-up (first car built per session, behind a loading screen) runs dent/flush/detach/repair so V8 has
  compiled them before the first real crash (the first calls cost 3-5 ms otherwise).

### 5. Prewarm / programs
The car program set is fixed: {car material, glass} x skinned (+ shadow depth), plus the translucent ghost variant.
`src/render/prewarm.js` adds `prewarmCarObjects()` (ghost + skinned duplicates) to its lazy extras.
`prewarmCarMaterials()` (called by `Game._prewarm`) now returns `[]`: cracked glass is an attribute and detached pieces
reuse the car programs. Crash test and stunt long jump: **newProgFrames = 0**.

### 6. Hooks for other modules
- **FIX-AIGHOST (respawn ghosts)**: `model.setGhost(alpha)` (alpha < 1 = translucent, no shadow, glass + driver hidden;
  1 = normal). It uses `setCarMaterialGhost(mat, alpha)` from `src/cars/materials.js`, the one place where car materials
  are created (`makeCarMaterial`, `carGlassMaterial`). The transparent program variant is prewarmed. Please call
  `car.model.setGhost?.(a)` instead of changing materials directly (the car's material is per car, glass is shared).
- `model.lodLevel`, `model.setLodLevel(l)`, `model.lockLod(l|null)`; `root.userData.carModel` points back to the model.

## How to test
```
node build.mjs
npx electron . --dev=cars --demo=0 --carStats --exitAfter=3 --timeout=40          # tris/draws per car (near + far)
npx electron . --dev=cars --demo=0 --cam=gallery --shots=0.7,1.7,...,15.7 --shotPrefix=scratch/gal/new --exitAfter=16.5 --timeout=70
     # close-ups of all 8 cars (front 3/4, rear 3/4), 1 s each; add --dentDemo for the same with crash damage
npx electron . --dev=cars --dentDemo --cam=row ...                                  # deterministic dents on every car
npx electron . --dev=cars --remoteTest --cam=gallery ...                            # cars act as REMOTE cars, zone damage rises
npx electron . --dev=cars --demo=0 --dentBench --exitAfter=2 --timeout=50          # dent / normals / detach / repair timings
npx electron . --dev=cars --demo=0 --cam=dolly --car=stallion --fov=60 --lodLog --exitAfter=10 --timeout=50   # LOD switch
npx electron . --dev=cars --many=12 --demo=0 --cam=row --spikeProf --stats --exitAfter=16 --timeout=60      # 20 cars on screen
npx electron . --dev=cars                                                           # old damage demo (dents, parts, glass, ragdolls)
npx electron . --quick=race --track=downtown --autodrive --crashTest --spikeProf --quality=high --exitAfter=40 --timeout=110
node src/modes/stunts/ghosts.test.mjs ; npx electron . --uiTest --timeout=150
node scratch/tmpl_test.mjs   (scratch, git-ignored)                                 # node: build all templates, tri counts, dent bench
```

## Files
- `src/cars/CarModel.js` (rewritten runtime, same contract + `setGhost`, `setLodLevel`, `lockLod`, `lodLevel`)
- new: `src/cars/builder.js` (piece builder + primitives), `shell.js` (lofted body), `wheels.js`, `details.js` (details +
  interior), `template.js` (per-model geometry, bones, part/lamp/pane tables, deformation grid/adjacency), `deform.js`,
  `materials.js`
- `src/cars/textures.js` (atlas detail strip; grille/plate/louver painters shared), `src/cars/devscene.js` (test tools)
- **Outside scope**: `src/render/prewarm.js` (import + 3 lines in `lazyMaterialExtras`). Nothing else.

## Known issues / limits
- **Stunt ghosts** (`src/modes/stunts/ghosts.js` `_bake`, not touched) keep working: they bake the visible meshes
  (full-detail body + glass + driver; the far-only mesh is hidden at bake time). Every opaque part now gets the paint
  shade in the ghost (one material), so ghost wheels/chrome are tinted like the body (was 0.75 grey).
- The seated driver is unchanged (`src/ragdoll/character.js` is shared with the ragdolls and pooled by FIX-HITCH2; a
  better driver means re-baking those parts, not done here).
- Triangles roughly doubled at full detail (~2.2x incl. the driver); the far LOD still has the full shell (~6.4k tris), so
  20 far cars cost ~130k tris (+ shadow pass). GPU had headroom in every test; a coarser far shell would need a second
  deformed shell (the dents would then cost ~30% more).
- Livery atlas memory +25% per car (512x640). Geometry ~1.5 MB per car on the GPU.
- Dents are bounded per vertex, not per car: a car hit 50 times on the same corner looks like a heavily crumpled corner,
  never like a blob. Interior/driver can poke through a heavily crushed roof (as before).
- The headlight flares are still 2 sprites (2 draws) while the car faces the camera.
- `prewarmCarMaterials()` returns `[]` now; `Game._prewarm`'s loop over it is harmless and can stay or go (LEAD).
