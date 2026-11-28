# VEHICLE handoff (src/vehicle/*)

## What's built
- **`Car.js`** — full replacement of the stub, same public contract (every field/method from the stub header + ARCHITECTURE "Shared public state").
  - **Chassis**: compound collider = rounded convex hull lower body with chamfered front/rear bottom edges (≈25° approach/departure
    angle so overhangs ride up ramps/curbs) + rounded cabin box sized per `bodyStyle`. CCD on. Colliders have density 0; mass, low CoM
    (`comY/comZ`) and per-axis inertia come from `tuning.js` via `setAdditionalMassProperties`.
  - **Suspension**: 4 raycasts (reused `RAPIER.Ray`, own body excluded, `DEFAULT_GROUPS.wheelRay`), spring rate from a per-car
    natural frequency, leveled for weight distribution, asymmetric damper using lag-free point velocity (no spikes on curbs),
    clamped damper/total force, progressive bump stop, anti-roll bars per axle. Tire forces are applied at a "roll-centre" height
    (`tireHeight`) for weighty but non-flippy body roll. All forces are accumulated and applied as ONE impulse + ONE torque impulse per car per step.
  - **Tires**: combined-slip model (normalized slip vector, peak + falloff to `slideTail`), low-speed viscous blend + overshoot
    clamps (no jitter at rest, no creeping on slopes: auto-hold at standstill), surface grip/rolling/drag from collider
    `userData.surface` (`SURFACES` in tuning.js).
  - **Wheel spin**: per-wheel angular velocity integrated implicitly in the grip regime / explicitly when sliding (stable at 60 Hz),
    driven wheels carry engine inertia → real burnouts, wheelspin, powerslides; soft ABS on the foot brake, handbrake locks the rear.
  - **Drivetrain**: RWD/FWD/AWD per car, torque curve, auto gearbox with hysteresis, 0.16 s torque-cut upshifts (`car:shift`
    {car, gear, up}), clutch-slip launch rpm, rev limiter (`car.revLimiter`), engine braking, reverse when holding brake at standstill
    (gear −1; brake = throttle in reverse). Gear ratios/torque/drag are **derived** so each car hits its `topSpeed` and `launchAccel`.
  - **Feel/assists**: speed-sensitive lock (never far past the tire peak), countersteer assist, rotation assist that fades as the slide
    grows, power-oversteer for RWD, lift-off oversteer for FWD, yaw damping that only fights slide growth (full lock at 80 km/h =
    ~25° sustained drift, no spin), roll/pitch rate damping + anti-flip roll correction, downforce.
  - **Air**: auto-level toward the ground normal below (raycast every 3 steps while airborne), tumble damping, steer = yaw;
    **handbrake + W/S = flips, handbrake + A/D = barrel rolls** (stunt-friendly); brake alone lifts the nose a bit.
  - **Flip recovery**: on its side & slow → auto-rights after 0.9 s; upside down/stuck 2.5 s → `car.needsRespawn = true`.
  - **Nitro**: 4 s full burn, thrust tapered toward `topSpeed*nitroTop`, less drag, rear lateral grip ×0.72 and lighter/weaker front
    while boosting (fishtails, understeer into corners). Refill: drifting, airtime, damage dealt to other cars, `prop:broken` with
    `car === this` (uses `value`), `addNitro()`.
  - **Damage**: one contact-force router per physics world → car. Severity = the car's own collision Δv (measured velocity change
    minus its own forces & gravity) → naturally includes the mass ratio (van vs hatch) and stops "phantom" damage; × hardness of
    what was hit (`MATERIAL_HARDNESS`: cones/rubber ≈ free, concrete full, other car 0.85) ÷ durability (from `stats.strength`)
    × `ctx.damageScale` (default 1). Zones front/rear/left/right, engineHealth (engine zone per car) cuts power, bent front → steering
    pull + wobble. Scraping: `car.scraping` 0..1, continuous light damage, `car:impact` {…, scrape:true} every ~0.11 s for sparks.
    Hard landings (>14 m/s) damage. Parts detach by zone thresholds (bumperF/R, hood, trunk, doorL/R, mirrorL/R, spoiler) →
    `ctx.debris.spawn` with car velocity + spin; glass via `model.shatterGlass?.(front|rear|left|right)` (+ `fx.glass`).
    `model.applyDeformation(localPoint, localDir, strength)` on every significant impact; `model.setDamageLevel(1-health)`;
    `model.update?.(dt, car)` every frame.
  - **Wreck/explode**: health 0 → `car:wrecked` {car, by} (by = last attacker within 6 s, useful for derby scoring) → 1.5 s fuse →
    `car:explode` + `explosion` {position, radius 10, force 24, source: car}; all remaining parts blow off.
  - **Explosions**: every LOCAL car listens to bus `explosion`: radial impulse + upward kick applied below/blast-side of the CoM
    (cars tumble away), random spin, distance-scaled damage (nearly dead cars chain-explode). The exploding car itself gets a big hop.
  - **Driver ejection**: brutal frontal stop (Δv > 17 m/s at > 70 km/h) or wreck at > 58 km/h → `ejectDriver()` (if
    `ctx.allowEjection !== false`): Ragdoll at `model.windshieldOffset` (+forward/up), pre-impact velocity ×0.82 + an upward kick that
    grows with speed (arcs over walls), `model.setDriverVisible(false)`, `driver:ejected`. `ejectDriver(launchVelocity)` is reliable
    for stunt modes and returns the ragdoll (or the existing one).
  - **Network**: `getNetState()` = compact rounded arrays `{p,q,v,w,c,h,n,rpm,g,wr,ex,dm,de,sc,eh,dz}` (dm = detached-part bitmask
    in `PART_NAMES` order). Remote cars: gravity off, velocity + angular-velocity tracking toward the target with error correction,
    snap on > 4 m / > 69°, still collide physically; one-shot remote part detachment, ejection visuals (using recent velocity history),
    explosion events (so local cars on every machine react), repair when health returns to full. Remote cars also cast wheel rays for
    visuals (wheels sit on the ground) and emit cosmetic `car:impact` for collisions not involving a local car.
- **`tuning.js`** — per-car physics (`TUNING[id]`), `SURFACES`, `MATERIAL_HARDNESS`, `getTuning(spec)` (derived gearing, torque, drag,
  springs, inertia), `torqueCurve(x)`. 8 distinct cars: brute (torquey RWD muscle, smoky), vandal (drift king), stallion (fast, grippy,
  fragile), hauler (AWD, heavy, rams), mule (soft, tough), bug (FWD nimble hatch), boxer (RWD van brick), wedge (fastest, snappy).
- **`specs.js`** — unchanged (no renames).
- **`devscene.js`** — bright handling ground (asphalt pad with grid & painted oval, 3 kicker ramps, striped concrete walls, slalom cones,
  crate stacks, parked target cars). See "How to test".

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=vehicle --timeout=90                          # drive: WASD, Space handbrake, Shift nitro, R reset, X explosion, E eject
node_modules\electron\dist\electron.exe . --dev=vehicle --autodrive --stats --exitAfter=30 --timeout=60   # unattended: telemetry + events every 0.5 s
   --route=0 ramp jump + drift | 1 slalom + wall | 2 straight nitro wall crash (ejection) | 3 T-bone a parked van | 4 skidpad (full lock)
   --car=<id>   --netghost (remote proxy of your car through getNetState/applyNetTarget, 120 ms late)   --dev-car-all (one of each car)
node_modules\electron\dist\electron.exe . --quick=race --autodrive --ai=19 --stats --exitAfter=30 --timeout=70   # 20 cars: 60 FPS
```

## Public additions (documented in the Car.js header)
`angularVelocity, driftAngle, drifting, shifting, revLimiter, exploded, needsRespawn, ragdoll, detachedParts, lastAttacker, tune`,
`restoreDriver()`, `reset(pos, quat, {repair, keepRagdoll})`, `applyDamage(amount, {point, dir, source})`, `PART_NAMES` export,
wheel extras `load, slip, normal`. `wheels[i].slipLat/slipLong` are in **m/s** (sliding speeds) — good thresholds for skid FX:
|slipLat| > 2.5 or |slipLong| > 3. `wheels[i].steer` keeps the stub/model convention (rotation about +Y, + = wheel points LEFT).

## Integration notes / requests
- **LEAD / MODES**: respawn cars when `car.needsRespawn` is true (flipped/stuck 2.5 s), e.g. in `Mode.fixedUpdate`
  (`if (car.isLocal && car.needsRespawn) this.respawnCar(car)`) — `reset()` clears the flag. Use `reset(p, q, {repair:true})` for
  full repair (health, parts, dents via `model.repair?.()`, driver back in the seat). `reset()` restores the driver unless `{keepRagdoll:true}`.
- **MODES**: ejected ragdolls are owned/updated by the car (`car.ragdoll`); don't dispose them — call `car.restoreDriver()`.
  Set `ctx.allowEjection = false` to disable crash ejections, `ctx.damageScale` (e.g. 1.3 in derby) to scale damage.
  `car:wrecked` carries `by` (attacker car or null); `car:damage` carries `source`.
- **ALL (explosion convention)**: `explosion.force` = velocity change in m/s at the epicentre for any body (same unit as
  `PhysicsWorld.explode(center, radius, strength)`); cars use 24. Values > 120 are treated as N·s for a 1500 kg body. Please keep
  WORLD barrels/props consistent (≈15–25 for barrels).
- **WORLD**: wheel rays only hit `STATIC` (and `PROP` colliders whose filter includes `G.WHEELRAY` — the default prop group does
  not, so cars don't "drive on" props). Road colliders need `surface: 'asphalt'` — the stub track's only physics ground is `grass`
  (0.6 grip, extra drag), which makes cars slide/slow everywhere. Ramps should be static colliders.
- **CARS**: used `applyDeformation, detachPart(name)->{object, halfExtents, mass}, shatterGlass?(which), setDamageLevel, setDriverVisible,
  setWheelState(i,{steer,spin,compression,suspOffset}), setLights({brake,reverse}), update?(dt, car), repair?(), windshieldOffset`.
  `suspOffset` = local Y of the wheel centre (0 at rest, −sag when drooping, + when compressed).
- **NET**: the Replicator should pass the latest `dm/de/ex/wr/h` (not interpolated) — the car only ORs part bits and treats
  `de/ex` as one-shot edges.
- **FX/AUDIO**: `car.scraping`, `car:impact` (with `scrape:true` for sparks during scrapes), `car:shift`, `car.revLimiter`,
  `car.drifting/driftAngle`, `car.nitroActive`, `wheels[i].slipLat/slipLong/surface/contact`.

## Known issues
- Ramps with abrupt lips can scrape the belly (realistic, no damage).
- Stub AI drives slowly on the stub track (grass surface) — AI agent replacing it; cars stay controllable via `car.controls`.
