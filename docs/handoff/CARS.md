# CARS module handoff — `src/cars/*`, `src/ragdoll/*`

## What was built
**Procedural car models (`src/cars/CarModel.js`, `styles.js`, `textures.js`)**
- 8 distinct, original designs, one per `bodyStyle`: muscle (Brute Cutlass: long hood + scoop, quad round lamps, chrome
  bumpers, fastback, ducktail), sedan (boxy 80s three-box, square lamps, rubber bumpers), coupe (wedge nose with
  animated **pop-up headlights**, hatch glass, lip spoiler), pickup (lifted, fender flares, open bed, tailgate,
  push-bar guard, roll bar with a 4-lamp light bar), wagon (wood panels, whitewalls, roof rack, tailgate with glass),
  hatch (tall glassy cabin, roof spoiler, white 4-spoke rims), van (stubby nose, slab sides with a huge sponsor billboard,
  rear doors), wedge (knife nose, louvered engine deck, big wing, gold mesh rims, quad exhaust).
- Bodies are **lofted custom BufferGeometry**: per-style cross-section keys (side, shoulder, glass base, roof rail, roof)
  interpolated into ~45 stations; rings have chamfers, a sill, a shoulder crease and real **wheel-arch cut-outs** (the ring
  bottom steps up around each wheel). ~1.5k verts body shell + panels — dents look good. Creases split normals.
- Exactly matches `spec.dims` (length, width, height, wheelbase, track, wheelRadius, rideHeight). Origin/axes per contract.
- Separate meshes: `body`, `hood`, `trunk` (deck lid / tailgate / hatch), `doorL`, `doorR` (each on a hinge pivot),
  `bumperF`, `bumperR`, `mirrorL`, `mirrorR`, `spoiler` (roll bar on the pickup), glass panes (windshield, rear, side quarter,
  door glass — door glass rides on the door, hatch glass on the tailgate).
- Materials: clearcoat `MeshPhysicalMaterial` paint (Standard on `quality:'low'`) with procedural grime/rust/scratch shader
  driven by `setDamageLevel`, chrome, rubber (whitewalls / raised letters via vertex colours), streaked tinted glass,
  emissive head/tail/brake/reverse lenses that bloom, additive headlight flare sprites (fade with view angle).
- **Livery atlas** canvas texture per car (cached by key): paint, racing stripes / flames / 80s tri-colour side stripe /
  checker / two-tone / wood panel / van billboard, race-number roundels (doors + roof), panel lines, door handles, fuel cap,
  and invented 90s sponsors (GUZZOLINE, KRAKK COLA, RUSTY'S TIRES, MEGA BURGER, TURBO WAX, SKULLCRUSH, LUCKY DUCK INS., ...).
  Grilles and joke licence plates ("DNT HIT", "LOL DENT", "U R NEXT", ...) are shared textures.
- Wheels: lathe tyres + per-style rims (mag5, steelie, turbine, spoke8, dog-dish, cross4, van, gold mesh), pivot → steer →
  spin groups; geometry shared per size/style.
- Interior (floor, tunnel, dash, seats, rear bench, steering wheel) + seated cartoon driver (shared with the ragdoll).

**Damage visuals**
- `applyDeformation(localPoint, localDir, strength)`: smooth-falloff dents on every deformable mesh (body, panels, bumpers,
  glass, scoop) with per-vertex position-hashed crumple noise, per-vertex max-displacement cap, corner crumple bonus,
  scraped-paint darkening (vertex colours); lights/grille/plates/trim/mirrors ride along rigidly. Normals are recomputed
  once per frame per dirty mesh. Original positions are kept for `repair()`. Hard hits break nearby glass and return the
  world positions of panes that broke.
- Per-part damage → **loose** parts hang and flap on spring-damped hinges driven by the car's local g-forces, wind and
  bumps (`model.update(dt, car)`): hood flips up at speed, doors swing open in corners and are blown shut, bumpers dangle,
  pickup tailgate drops open. Heavily damaged parts are queued: `takePendingDetach()`.
- `detachPart(name)` returns a **world-space clone** `{object, halfExtents, mass}` (centred on its bbox, deformed geometry
  snapshot) and hides the original (so `repair()` can restore it). Wheels (`wheelFL`...) can be detached too.
- `shatterGlass(which)`, `setDamageLevel(0..1)` (grime/rust/scratches, cracked windshield ≥ 0.45, less clearcoat), `repair()`.

**Ragdoll (`src/ragdoll/Ragdoll.js`, `character.js`)** — 11 Rapier bodies (75 kg), spherical joints with motor "muscle
tone" (flailing/windmilling when airborne, occasional spread-eagle, limp after hits, slack at rest), revolute knees/elbows
with limits, CCD on pelvis/torso/head, `DEFAULT_GROUPS.ragdoll`, every collider registered `{kind:'ragdoll', ref, material:'flesh', part}`.
Emits `ragdoll:impact {ragdoll, point, impulse, part}` (>170 N·s, ≥0.15 s apart). Spawns can ignore car collisions for a
grace period (`ignoreCarsFor`) so ejecting from inside a car never explodes. 6 character styles × 4 skin tones
(mullet + shades, helmet racer, 80s-hair dudette, bald + headband + moustache, backwards cap, green mohawk punk).
Each body part is one baked vertex-coloured mesh: a ragdoll = 11 draws, a seated driver = 2.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=cars --timeout=60 --exitAfter=20                 # showroom + damage demo (orbit cam)
  --cam=front|rear|side|close|top|low|row|rowrear|tour  --car=<id> --solo  --demo=0  --wear=0.6  --lights=0
  --livery=stripes|flames|sidestripe|checker|twotone|wood|van  --many=12 (20-car perf test)  --dumpTex (writes scratch/livery_<id>.png)
  --night (night + real headlight SpotLights on the focused car)  --tod=sunset|dawn|overcast  --fov=40  --cam=topdown
node_modules\electron\dist\electron.exe . --dev=cars --ragdolltest [--cam=wide|close|seat|face|follow] [--rdBurst] [--ejectTest]
node_modules\electron\dist\electron.exe . --quick=race --autodrive --car=hauler --timeout=60 --exitAfter=10
```
Perf: 20 cars on screen (8 showroom + 12 extra) = ~860 draw calls incl. shadow pass, 175k tris, 60 FPS.
10 ragdolls + 12 characters = ~390 draws at 60 FPS.

## Integration notes (VEHICLE)
- `setWheelState(i, {steer, spin, compression, suspOffset})`: `steer` rad (+ = toward the car's LEFT, i.e. pass the
  same sign as `Car.wheels[i].steer` in the stub, which is negative for a right turn), `spin` accumulated rad
  (+ = rolling forward), `suspOffset` = wheel-centre Y relative to its rest position (0 = rest at model origin height,
  negative = drooping), clamped to [-0.45, 0.32]. **The stub Car passes `-(suspRest - comp*suspRest)` which is the droop
  from full compression — please pass `restLength - currentLength` instead** (so wheels sit in the arches at rest).
- Call `model.update?.(dt, car)` every frame (hinge physics, pop-ups, driver head sway, batched normals). It also works
  without `car` (derives motion from `root`).
- Dents: `model.applyDeformation(localPoint, localDir, strength)` — `localDir` = direction the metal is pushed (into the
  car; it is auto-flipped if it points outward), strength ≈ 0.2 (scrape) .. 1 (big hit) .. 2.5 (huge). Returns array of
  world positions of glass panes it broke (or null) → `ctx.fx.glass(pos, vel)` / audio.
- Parts: poll `model.takePendingDetach()` each frame; for a name, `const r = model.detachPart(name)` then
  `ctx.debris.spawn({object:r.object, halfExtents:r.halfExtents, position:r.object.position, quaternion:r.object.quaternion, velocity, angularVelocity, mass:r.mass})`
  and `bus.emit('car:part', {car, part:name, object:r.object})`. `model.partState(name)` → `{damage, loose, detached}`.
- Ejection — one call: `const ej = model.ejectDriver(ctx, launchVelocity, {shatter:true})` → `{ragdoll, glass}` (or null if the
  driver is already out). It spawns the matching ragdoll (same character + shirt as the seated driver, `pose:'seated'`
  at `seatOffset`, car-collision grace period), smashes the windshield (returns pane positions for FX/audio) and hides
  the seated driver. Manual equivalent: `new Ragdoll(ctx, {position: car.object.localToWorld(model.seatOffset.clone()),
  quaternion: car.quaternion, velocity, variant: model.driverVariant, shirtColor: model.driverShirt, pose:'seated'})` +
  `model.setDriverVisible(false)`. The owner must call `rd.fixedUpdate(dt)` after `physics.step`, `rd.update(dt)` per
  frame, and `rd.dispose()`; `model.repair()` puts the driver back.
- `setLights({brake, reverse, head})` each frame is cheap. `setHeadlightReal(true)` adds two SpotLights (local car at night only).
- Offsets (car-local): `seatOffset`, `windshieldOffset`, `exhaustOffsets[]` (tip positions, pointing -Z),
  `headlightOffsets[]`, `taillightOffsets[]`.
- `createCarModel(spec, {color, number, decal, driverSeed, shirtColor, quality})` — pass `number` (race number) and
  `driverSeed: playerId` so all peers see the same livery/driver; `quality:'low'` uses MeshStandardMaterial paint.

## Requests to other modules
- **WORLD**: set `scene.environment` (PMREM of the sky) on every track — paint/chrome/glass reflections depend on it
  (the dev scene uses RoomEnvironment at `environmentIntensity` 0.45).
- **WORLD (DebrisSystem)**: detached parts carry `object.userData.ownedGeometries` / `userData.dispose()` — please call
  `object.userData.dispose?.()` when a piece is removed (materials are shared: never dispose materials of car parts).
  Wheel pieces have `userData.sharedGeometry = true` (do not dispose their geometry).
- **FX**: `post.js` bloom threshold 0.9 makes white paint/decals glow in full sun; ~1.0–1.1 would keep car lights and
  flares blooming while paint stays crisp (paint is already toned down for very bright colours).
- **LEAD**: `Game._disposeCtx` disposes the geometry of everything still in the scene, including shared car/character
  geometry caches — harmless (three re-uploads), but `model.dispose()` is the proper path.

## Known issues / limits
- Draw calls: ~25 per car + ~15 in the shadow pass (body/hood/trunk/doors/bumpers/mirrors/spoiler are separate meshes so
  they can flap/detach; glass panes separate so they can shatter). 20 cars ≈ 860 draws total in the showroom.
- The stub `Car` passes a droop-from-full-compression `suspOffset` (see Integration notes) — wheels hang low until VEHICLE
  passes rest-relative offsets.
- Light lenses, grille, plates and trim move rigidly with dents (no per-vertex deformation).
- Detached clones keep the deformed shape at detach time; the hidden originals are restored by `repair()`.
- Interior is seen through fairly opaque tinted glass; no per-pane shatter shards (FX does shards from the returned positions).
- Rear doors on sedan/wagon are drawn panel lines (only the front doors detach).
