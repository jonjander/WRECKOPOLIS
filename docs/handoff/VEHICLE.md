# VEHICLE handoff (src/vehicle/*)

Branch `mod/vehicle`. Files: `Car.js` (rewritten, same contract), `tuning.js` (new), `devscene.js` (new test ground), `specs.js` (unchanged).
Verified against the real CARS model/ragdoll and WORLD/AI/MODES/FX branches in a scratch integration build (not committed):
races on downtown/suburbs with 20 cars and a derby run at ~58-60 FPS, no console errors; vehicle sim cost ≈ 0.5 ms per fixed step for 20 cars.

## What's built
- **Chassis**: rounded convex-hull lower body with chamfered front/rear bottom edges (≈25° approach angle, rides up ramps/curbs) +
  rounded cabin box per `bodyStyle`; CCD on; density-0 colliders + explicit mass, low CoM and per-axis inertia from `tuning.js`.
  Car colliders opt in to wheel rays, so **cars can land/drive on other cars** (equal & opposite forces go to the car below).
- **Suspension**: 4 raycasts (reused `Ray`), per-car natural frequency leveled for weight distribution, asymmetric damper on lag-free
  point velocity (no curb spikes), clamped forces, progressive bump stop, anti-roll bars; lateral tire forces applied at a "roll-centre"
  height (weighty roll, no flips), longitudinal forces near the contact patch (real squat/dive & load transfer). One impulse + one torque
  impulse per car per step.
- **Tires**: combined-slip model (normalized slip vector, peak + falloff; longitudinal falloff milder than lateral), low-speed viscous
  blend + overshoot clamps (no jitter at rest), auto-hold at standstill (no creeping), surface grip/rolling/drag (`SURFACES`).
- **Wheel spin & drivetrain**: implicit/explicit wheel integration (stable at 60 Hz) with engine inertia on driven wheels → burnouts and
  powerslides; RWD/FWD/AWD; torque curve; auto gearbox with hysteresis and 0.16 s torque-cut upshifts (`car:shift`); clutch-slip launch;
  rev limiter (`revLimiter`); engine braking; soft ABS; handbrake locks the rear; reverse when holding brake at standstill (not while the
  handbrake is held — grid countdown). Gearing/torque/drag are derived per car from `topSpeed` + `launchAccel`.
- **Feel**: speed-sensitive lock that never goes far past the tire peak, countersteer assist, rotation assist that fades with slide angle,
  RWD power-oversteer, FWD lift-off oversteer, yaw damping only against slide growth, roll/pitch rate damping + anti-flip correction,
  downforce. Measured: full lock at ~85 km/h = sustained 10–25° drift depending on car (no spin, no rollover even for van/pickup);
  handbrake = proper handbrake turn; curbs at 100+ km/h stay flat. Straight-line traction control above ~45 km/h (no smoky wheelspin
  cruising; launch burnouts and powerslides with steering/handbrake untouched).
- **Dyno** (`--dev=vehicle --dyno`): 0-100 km/h 4.4 s (wedge) … 7.0 s (boxer), ~1 s quicker with nitro; top speeds 155–225+ km/h by car;
  100→0 braking 28–35 m. Full-lock bang-bang lane changes at 140–195 km/h (`--dyno=slalom`): 27–41° slides, no car rolls over.
- **Air**: auto-level toward the ground below; throttle/brake = gentle nose down/up; **handbrake + W/S = flips, handbrake + A/D =
  barrel rolls** (leveling backs off). `car.airSpin` and the `car:land` payload carry the rotation done in the air (see events).
  `airTime`, air tricks and air nitro only count free flight (a car tumbling along on its roof is not "in the air").
- **Flip recovery**: on its side & slow → auto-rights after 0.9 s; upside down/stuck 2.5 s → `car.needsRespawn = true` (not for wrecks).
- **FIX-HANDLING (owner play-test) supersedes parts of this file**: light props are one-way (dominance), quicker/tighter steering,
  nitro keeps grip, blasts lift ≤ 2 m and do 2 % damage — see `docs/handoff/FIX-HANDLING.md`.
- **Nitro**: 4 s full burn, tapered thrust, less drag; (since FIX-HANDLING) front lateral grip ×1.06, rear ×0.93 while boosting. Refill: drifting,
  airtime, damage dealt to other cars, `prop:broken` (`e.nitro` × 2.5, WORLD values), `addNitro()`.
- **Damage**: one contact-force router per physics world. Severity = the car's own collision Δv (measured minus own forces & gravity) →
  includes the mass ratio (a van hitting a hatch hurts the hatch more); × hardness (`MATERIAL_HARDNESS`, or collider `userData.hardness`
  / `prop.hardness`; props default to ≤ 0.6 "lamp post moderate", cones ≈ free) ÷ durability (`stats.strength`) × `ctx.damageScale`.
  Hits from below (ramp lips, bottoming out) are forgiven. Curve: ~6 % at a 10 m/s smack, ~20 % at 20 m/s, ~70 % for a 150 km/h head-on
  into concrete. Zones, engineHealth (engine zone per car) cuts power, bent front → steering pull + wobble, scraping (`car.scraping`,
  light damage, `car:impact {scrape:true}` every ~0.11 s for sparks), hard landings > 14 m/s.
  Visuals via CarModel: `applyDeformation` on every impact (returned shattered panes → `fx.glass`), zone-threshold `detachPart` →
  `debris.spawn` with car velocity + spin, polling `takePendingDetach()` (parts the model decides are hanging off), `shatterGlass`
  ('windshield'|'rear'|'left'|'right'), `setDamageLevel(1-health)`, `update(dt, car)` each frame.
- **Crash drama**: car-on-car/prop hits add +45 % of the natural yaw spin and a small upward pop; for ~1–2 s after a big hit or blast the
  roll/pitch stabilizers and air auto-level mostly switch off so crashes can roll and tumble the car.
- **Wreck/explode**: health 0 → `car:wrecked {car, by}` → 1.5 s → `car:explode` + `explosion {position, radius 10, force 24, source}`;
  remaining parts and two wheels blow off the husk (lost wheels drop that corner).
- **Explosions**: every LOCAL car reacts to bus `explosion`: radial impulse + upward kick below/blast-side of the CoM (tumbles away),
  random spin, distance-scaled damage (chain reactions). Attribution: `e.source` or `e.car`.
- **Driver ejection**: brutal frontal stop (Δv > 17 m/s at > 70 km/h) or wreck at > 58 km/h (if `ctx.allowEjection !== false`).
  With the CARS ragdoll it spawns in the seated pose at `model.seatOffset` (ignores car colliders briefly) and goes through the
  windshield head-first with the model's driver variant/shirt; if something blocks the path ahead (wall/car) it pops up and arcs over it.
  `ejectDriver(launchVelocity)` (stunts) is reliable and returns the ragdoll (or the existing one).
- **Network**: `getNetState()` compact rounded arrays `{p,q,v,w,c,h,n,rpm,g,wr,ex,dm,de,sc,eh,dz}` (`dm` = part bitmask in `PART_NAMES`
  order incl. wheels). Remote cars: gravity off, velocity + angular-velocity tracking with error correction, snap on > 4 m / > 69°,
  physical collisions, one-shot part detachment / ejection (using recent velocity) / explosion events (so local cars on every machine
  react), repair when health returns to full; wheel rays for visuals; cosmetic `car:impact` for remote-vs-world hits. Corrupt (NaN)
  snapshots are ignored; a NaN watchdog recovers local cars.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=vehicle --timeout=90           # WASD, Space handbrake, Shift nitro, R reset, X explosion, E eject
node_modules\electron\dist\electron.exe . --dev=vehicle --autodrive --stats --route=2 --closeup=side --exitAfter=16 --timeout=60
   --route=0 ramp+drift | 1 slalom+wall | 2 nitro wall crash (ejection over the wall) | 3 T-bone parked van | 4 big air | 5 skidpad | 6 curbs
   --car=<id>  --closeup[=side|front|chase]  --netghost (remote proxy via getNetState/applyNetTarget, 120 ms late)
   --dyno | --dyno=nitro | --dyno=brake | --dyno=slalom (all 8 cars on a 3 km strip)   --stack (car dropped on a van)
   --booms[=sec] (periodic explosions beside the autopilot car)
node_modules\electron\dist\electron.exe . --quick=race --autodrive --ai=19 --stats --exitAfter=30 --timeout=70   # logs "[veh] perf: N cars, X ms/step"
```

## Public additions (documented in the Car.js header)
`angularVelocity, driftAngle, drifting, shifting, revLimiter, exploded, needsRespawn, ragdoll, detachedParts, lastAttacker, airSpin, tune`;
`restoreDriver()`, `reset(pos, quat, {repair, keepRagdoll})`, `applyDamage(amount, {point, dir, source})`, export `PART_NAMES`;
wheel extras `load, slip, normal`. `wheels[i].slipLat/slipLong` are **m/s** (good skid FX thresholds: |slipLat| > 2.5 or |slipLong| > 3).
`wheels[i].steer` keeps the model convention (rotation about +Y, + = wheel points LEFT).
Events: `car:land {car, airTime, impactSpeed, pitch, roll, yaw (rad, signed: + = nose down / right side down / left), flips, rolls,
spins, clean}`, `car:wrecked {car, by}`, `car:damage {…, source}`, `car:impact {…, scrape?}`, `car:shift {car, gear, up}`.

## Integration notes / requests
- **MODES**: already handles `needsRespawn`, `restoreDriver`, `ejectDriver(vel)` (checked). Ragdolls are owned/updated by the car — don't
  dispose them, call `car.restoreDriver()` (or `reset()`, which restores unless `{keepRagdoll:true}`). `ctx.allowEjection=false`
  disables crash ejections; `ctx.damageScale` scales damage (e.g. 1.3 in derby). `car:land` flips/rolls/spins/clean are ready for
  THPS-style trick callouts; `car:wrecked.by` for derby kill credit.
- **ALL (explosion convention)**: `force` = Δv (m/s) at the epicentre (matches WORLD's props.js semantics); > 120 treated as N·s.
- **WORLD**: collider `userData.hardness` (0..1) optionally overrides impact hardness (e.g. 0.3 for hay bales, 1 for bollards).
  Wheel rays hit STATIC (and CAR); props are not driven on (their filter excludes `G.WHEELRAY`) — intended.
- **NET**: pass the latest (not interpolated) `dm/de/ex/wr/h`; the car ORs part bits and treats `de/ex` as one-shot edges.
- **FX/AUDIO**: `car.scraping`, `car:impact {scrape:true}`, `car:shift`, `car.revLimiter`, `car.drifting/driftAngle`, `car.nitroActive`,
  `wheels[i].slipLat/slipLong/surface/contact`.

## Known issues
- Kicker ramps with abrupt lips can scrape the belly at very high speed (sparks only, damage forgiven).
- A full-lock flick at speed can swing a vandal/wedge up to ~35° before the assists catch it — intended FlatOut-style drama.
