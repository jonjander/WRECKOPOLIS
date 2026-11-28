# FX module handoff (src/fx/*)

## What was built
| File | What |
|---|---|
| `src/fx/FX.js` | The `FX` class (contract unchanged + additions). Car-driven effects, one-shot effects, bus listeners, explosion choreography, flash lights, focus-car -> post params. |
| `src/fx/particles.js` | `ParticlePool`: instanced billboards (alpha pool depth-sorted with a radix sort), one draw call per pool, CPU sim over typed arrays (zero per-frame allocations), dense alive range so only `count*16` floats upload per frame. Modes: billboard / velocity-stretched streak / ground-flat. 4-stop color+alpha+size ramps, tint, gravity, drag, floor + bounce, spin, flutter, fake top-light shading, fire-gradient shading, per-particle additive mix, soft ground-intersection fade, fog. |
| `src/fx/textures.js` | Procedural canvas atlas (8x6 cells of 128 px): 4 smoke puffs, dust, glow, shockwave ring, star flash, 4 fire blobs, spark streak, ember, flame teardrop, cartoon star, 2 debris chunks, 2 wood splinters, leaf, paper, glass shard, droplet, 3 blood blobs, confetti, plastic bit, juicy splat, scorch decal, blood decal, + cartoon extras with baked colors (comic POW burst, hex nut, gear, coil spring, bolt, tire chunk, tooth, oil puddle). Plus a tire-tread skid texture. Canvases are painted once per process and cached. |
| `src/fx/skidmarks.js` | `Skidmarks`: one ring-buffer ribbon mesh (one draw call), per-wheel continuous strips, per-vertex birth time -> fade out after ~18 s, partial GPU uploads. |
| `src/fx/post.js` | Post pipeline (contract kept): MSAA HalfFloat target -> UnrealBloom (high threshold so only fire/lights/neon glow) -> one uber pass: shockwave ripples + chromatic punch, nitro radial blur + streaming speed lines + edge CA, heat shimmer, ACES, warm saturated S-curve grade, vignette, damage edge pulse, slow-mo desat, film grain, optional CRT. |
| `src/fx/devscene.js` | Effect gallery on a bright test lot (see "How to test"). |

### Effects
- **Tires** (per wheel, from `car.wheels[i]`): white tire smoke on asphalt when sliding/burnout, black skidmarks; tan/brown dust + ruts + pebbles on dirt/sand/gravel, dust + grass bits on grass, water spray + mist on water. Slip = `slipLat` (lateral contact-patch m/s, small cornering slip ignored) or `slipLong` (wheelspin/lock m/s), plus handbrake-at-speed and launch-burnout (asphalt only) heuristics.
- **Exhaust** puffs (darker when `engineHealth` drops); **backfire** pops (flame + sparks + smoke) on throttle lift-off above ~62% rpm; emits `car:backfire {car}` for AUDIO.
- **Nitro** while `car.nitroActive`: crisp mesh cone flames (blue-white core + orange outer, scrolling noise, rim fade) at every `model.exhaustOffsets`, glow sprite, flame licks, streaks, and screen heat shimmer behind the focus car.
- **Impacts** (`car:impact`): stretched bouncing sparks scaled by relSpeed/impulse, paint chips in the car's color, dust on walls, splinters on wood, glass on hard hits. **Scraping**: continuous sparks at the last impact point (car-local) while `car.scraping > 0`.
- **Damage**: engine-bay smoke white -> grey -> thick black as `health` drops below 0.7, fire below 0.15, big burning wreck + black smoke burst when `wrecked`.
- **Explosions** (`explosion`, `car:explode`, `fx.explosion`): flash + glow, orange fireball with fire-gradient puffs, rolling fire, dark smoke billow, fast expanding **ground shockwave ring** (x2) + faint air-shock dome, **radial dust burst along the ground**, sparks, embers, chunks, **burning debris arcs** with fire+smoke trails, lingering smoke column + ground fire, **scorch decal**, flash PointLight (fixed pool of 1-3, always in scene so the light count never changes -> no shader recompiles), `camera:shake` scaled by distance, **post shockwave ripple + chromatic punch** at the projected center. Duplicate events for the same blast (e.g. `car:explode` + `explosion`) within 0.2 s / 3 m are merged. No physics impulses are applied.
- **Props** (`prop:broken`): hydrant -> 4.5 s water fountain; fruit/market -> juicy colored splats; bush/tree/hedge -> leaves; trash/paper/mail/box/sign -> paper; then by material: wood splinters, glass glitter, plastic bits (orange for cones), metal sparks, concrete dust + chunks, water splash.
- **Ragdolls**: `driver:ejected` -> double glass burst at `model.windshieldOffset`; `ragdoll:impact` -> cartoony blood blobs + ground blood decal (+ cartoon stars on big hits). `settings.gore === false` -> dust + cartoon stars instead.
- **Cartoon extras** (THPS attitude): comic "POW" burst on really big hits, nuts/bolts/gears/springs flying out of metal impacts and lost parts, tire chunks, cartoon teeth on hard ragdoll hits, oil puddle decal under wrecks, cartoon "poof" + sparkles on `car:respawn`, nitro ignition kick (flash + blue shock puff + pops) on `car:nitro {active:true}`.
- **Slow-mo grade**: FX compares the scaled dt it receives with real frame time and drives `post.params.slowmo` automatically when `loop.timeScale < 1` (set `fx.autoSlowmo = false` if another module wants to own that param).
- **Explosion extras**: 2–3 delayed secondary fire pops around the main blast.
- `car:land` -> dust per wheel (splash on water), sparks + a dust shock ring on hard landings. `car:part` -> sparks + paint bits. `race:finish` of the focus car -> confetti.

## Public API (FX.js header is the contract)
`new FX({scene, camera, renderer, quality, physics?})`, `attachCar/detachCar`, `update(dt, camera)`, `sparks(pos, normal, intensity)`, `explosion(pos, scale)`, `dust(pos, intensity, color)`, `splash(pos, intensity)`, `glass(pos, vel)`, `blood(pos, normal, amount)`, `confetti(pos)`, `debrisBurst(pos, color, count)`, **new:** `fire(pos, duration, scale)`, `setFocusCar(car)`, `setPhysics(physics)`, `dispose()`.

Post: `renderer.post.params.{boost, damageFlash, slowmo, saturation, vignette, exposure, contrast, grain, bloom, crt}`, `renderer.post.pulseShock(ndcX, ndcY, strength)`, `renderer.post.setHeat(i, ndcX, ndcY, radius, strength)`.

## Integration notes for the LEAD (please do these)
1. **Call `ctx.fx.setFocusCar(mode.localCar)`** after the mode loads (and on spectator target changes, e.g. `fx.setFocusCar(cameraRig.target)`). FX drives `post.params.boost` (nitro blur/speed lines/heat shimmer) and `post.params.damageFlash` (hit pulse + low-health heartbeat) from that car. Fallback without the call: the camera rig's target car (read via `car.ctx.cameraRig.target`), else the attached car nearest the camera (< 18 m); no screen effects at all while `game.attract` (menu background) is true.
2. Optional: pass `physics` to `new FX({... physics})` in `Game._makeScene` (ctx.physics exists right before). Without it FX grabs `car.ctx.physics` on the first `attachCar`; ground raycasts (decals, spark floors) fall back to `y - 0.5` until then.
3. `post.params.slowmo` is driven automatically from `loop.timeScale` (see Slow-mo grade). If a crash-cam owner wants manual control: `ctx.fx.autoSlowmo = false` and set the param yourself.
4. Bloom threshold is 2.0 (linear HDR) so a sunny scene never washes out: WORLD/CARS neon, head/tail lights and signs should use `emissiveIntensity` >= 2.5 to glow.
5. CRT filter for an options menu: `game.renderer.post.params.crt = true` (re-apply after `applyQuality`, which rebuilds the pipeline).
6. FX quality is chosen at construction from `renderer.quality` (high 5.2k+3.6k particles, medium 2.8k+2k, low 1.4k+1k; emission scaled 1 / 0.65 / 0.38; lights 3/2/1). Post: MSAA 4/2/0, bloom full/0.6-res/off.

## Requests to other modules
- **VEHICLE** (current vehicle branch already matches all of this — keep it): `wheels[i]` updated for remote proxies too; `slipLat`/`slipLong` in m/s; `worldPos` = wheel center; `surface` from the ground collider; `scraping` 0..1 plus periodic `car:impact {scrape:true, point}` so scrape sparks come from the contact; impact `normal` = the car's velocity-change direction; `car:explode {car, position}`; `car:nitro {car, active}`.
- **CARS** (current cars branch already matches): `exhaustOffsets` at the pipe tips (nitro cones/backfires spawn there), `windshieldOffset` for the ejection glass burst, `ragdoll:impact {point, impulse N·s}` (FX scales blood from ~170 N·s).
- **AUDIO**: optional `car:backfire {car}` event to play pops in sync with the flames.
- **WORLD**: `prop:broken.kind` keywords FX recognizes: hydrant, fruit/melon/veg/market, bush/hedge/tree/plant/palm/flower, trash/paper/news/mail/box/carton/bin/billboard/sign, cone. Explosive barrels: emit `explosion {position, radius}` (radius 6 => scale 1).
- **MODES**: call `ctx.fx.confetti(pos)` on stunt success / big combos.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --dev=fx --shots=1.1,3,5.4,7 --shotPrefix=scratch/fx --exitAfter=8 --timeout=40
  --fxcam=wide|car|dirt|boom|wreck|props|nitro|chase|side   camera preset (chase/side follow the donut car and get boost post FX)
  --fxquality=low|medium|high   rebuild the post pipeline at that quality
  --fxq=low|medium|high         recreate the FX instance at that particle quality
  --fxcrt                       CRT filter on
  --fxatlas[=path]              dump the particle atlas PNG (default scratch/atlas.png)
  --fxstats                     log FX CPU time + live particle counts every 2 s
  --fxcycle=14                  timeline loop length (s)
node_modules\electron\dist\electron.exe . --quick=race --autodrive --fxstats --shots=8,14 --exitAfter=15 --timeout=60
```
Timeline (loops every 14 s): 0.8 barrel explosion, 1.5 hard impact + scrape on the donut car (sparks, paint chips, nuts & gears, POW), 2.0 glass, 2.6 wood crate, 3.4 ragdoll blood, 4.2 hydrant, 5.0 + 5.6 double explosion, 6.5 confetti, 7.5 bush, 8.0 fruit stand, 8.6 trash, 9.3–10.3 slow-mo (loop.timeScale 0.35, use `--fxnoslowmo` to disable), 9.4 wreck `car:explode`, 11.0 big explosion, 12.0 confetti (race:finish), 12.6 respawn poof. Plus `car:land`, `driver:ejected`, `car:part`, `car:damage`, `car:nitro` are exercised. Always on: donut car on asphalt (smoke, skids, nitro), donut truck on dirt (dust, ruts), burning wreck, smoking damaged car, parked nitro showcase car, grinder spark shower.

## Local integration test (done, not committed)
I bundled this branch's `src/fx` together with the current `src/vehicle`, `src/cars`, `src/ragdoll`, `src/world`, `src/modes`, `src/ai`, `src/ui`, `src/camera`, `src/audio` from the other worktrees (scratch copy only) and ran `--quick=race --autodrive`, `--quick=derby --autodrive` and `--dev=vehicle --autodrive --route=2`: no FX errors, solid 60 FPS in downtown (480k tris), FX CPU 0.1–0.4 ms. Verified in the real game: launch burnouts, cornering skids, car-to-car sparks, wreck fires + black smoke columns, windshield ejection (glass, cartoon blood, stars, nuts & gears), and the end-of-route car explosion with debris trails. FX was calibrated to VEHICLE's real semantics (`slipLong` in m/s, impact `normal` = car's velocity-change direction, scrape events) and CARS' ragdoll impulse scale (events from ~170 N·s).

## Performance
FX CPU update measured at 0.1–0.4 ms/frame (1–3k live particles, incl. the alpha sort) in the dev gallery and the integrated race. 4 draw calls (alpha, additive, decals, skidmarks) + 2 per exhaust while nitro burns. Post: 1 scene pass + bloom + 1 uber pass. Pools recycle when full (never grow). Distance LOD on per-car emission, cars > 260 m skipped.

## Known issues / limits
- No true soft particles (no depth prepass); a per-particle ground-height fade hides the hard line where puffs meet the floor, but puffs can still clip into walls.
- Alpha particles are radix-sorted back-to-front each frame (cheap: 2 x 8-bit passes); additive ones are order-independent.
- Tire-smoke/dust thresholds are calibrated against the current VEHICLE branch; if its tire model changes a lot, re-tune the `slip` thresholds at the top of `_updateCar` in FX.js.
- Screen-space shockwave is a 2D ripple at the projected center (4 slots); explosions behind the camera only shake.
