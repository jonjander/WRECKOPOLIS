# WRECKOPOLIS — Architecture & Team Contract

Low-poly 90s demolition racing: FlatOut-style weighty handling, nitro, destruction, ragdoll driver ejections,
stunt events, 20-player serverless P2P multiplayer, THPS-style attitude. Original IP — **do not** copy names,
art, levels, logos or characters from FlatOut or any other game. Same *genre/mechanics* is fine.

Tech: Electron 45 (renderer has `nodeIntegration`, so `require('fs')`, `require('dgram')` work in game code via
`nodeRequire` from `src/core/env.js`), Three.js r187, Rapier3D 0.21 (WASM, `@dimforge/rapier3d-compat`),
esbuild bundle (`src/main.js` → `dist/game.js`). No other runtime deps except `trystero` (available for net).
**Do not add npm dependencies.** Everything (models, textures, sounds) is procedural/generated in code.
Fonts: may be fetched once from Google Fonts GitHub (OFL) into `assets/fonts/` and loaded via CSS `@font-face` with a relative URL.

## USER HARD REQUIREMENTS (from the product owner — non-negotiable)
- **Bright, sunny, saturated, cheerful look.** NOT dark, NOT gloomy, NOT depressing. Daylight / golden-hour lighting, blue skies,
  vivid paint, colorful 80s/90s signage. Even "sunset" must be warm and well lit. Exposure must be generous; shadows readable but not black.
- **Explosions make shockwaves**: explosive barrels, gas tanks, and wrecked cars that explode emit `explosion` events that blast props,
  debris, cars and ragdolls flying (radial impulse + upward kick), with a visible shockwave ring/dust burst, camera shake and a big boom.
  Chain reactions (barrel → barrel → car) are encouraged.
- FlatOut-2-like feel for handling, nitro (owner update 2026-11-28: the car must stay planted and steerable while boosting; light props never deflect the car; explosions lift a car max 2 m and do little damage), destruction tied to health and driving style.
- 20-player P2P multiplayer that never gets stuck in an un-startable state; anyone leaving must not end the game.
- Feels like a finished 90s AAA game with humor and cartoon violence. Simple, snappy UI. A competitor is building a rival game — ours must be better.

## Build / run / test
```
node build.mjs                                  # bundle (≈100 ms)
npx electron . --quick=race --track=downtown --autodrive --shot=scratch/a.png --shotAt=6 --exitAfter=8 --stats --timeout=60
```
All automated-test flags are documented at the top of `src/game/debug.js` (`--quick=race|derby|stunt`, `--track`, `--stunt`,
`--car`, `--ai`, `--laps`, `--autodrive`, `--spectate`, `--shot/--shotAt/--shots/--shotPrefix`, `--exitAfter`, `--stats`,
`--menuShot=<screen>`, `--timeout`, `--width/--height/--x/--y`, `--instance=N` (separate userData per local instance),
`--hidden`). Renderer console output is forwarded to stdout/stderr of the electron process.
**Always look at your screenshots** (Read the PNG) — visual quality is a hard requirement. Put scratch files in `scratch/` (git-ignored).
Run electron with a `--timeout` so a hung run never blocks you. Use `Start-Process ... -Wait -RedirectStandardOutput` (PowerShell)
or plain bash `npx electron . ... > scratch/out.txt 2>&1`.

## Conventions (IMPORTANT)
- Units: meters, kilograms, seconds. Speeds in m/s internally (`speedKmh` for UI). Gravity = -9.81*1.25.
- **Car local frame: +Z forward, +Y up, +X = car's LEFT, -X = car's RIGHT.** Wheel order 0 FL(+x,+z), 1 FR(-x,+z), 2 RL(+x,-z), 3 RR(-x,-z).
  Right vector = forward × up = (-f.z, 0, f.x) for a flat forward. Steering input +1 = turn RIGHT.
- Physics runs at fixed 60 Hz (`FIXED_DT`). Order per step: `mode.fixedUpdate(dt)` → `physics.step(dt)` → `mode.postPhysics(dt)` → `debris.fixedUpdate`.
  Render frame: `mode.update(dt, alpha)` (interpolate visuals) → camera → fx → audio → ui → render.
- Every Rapier collider must be registered: `physics.register(collider, {kind, ref, material, surface?})`
  kinds: `car | prop | static | ragdoll | debris | trigger`; materials: `metal | wood | glass | concrete | plastic | flesh | rubber | water`;
  surface (for ground colliders): `asphalt | dirt | grass | sand | gravel | water | metal`.
- Collision groups: use `DEFAULT_GROUPS.*` from `src/physics/physics.js`.
- **Determinism:** anything that must match across network peers (track layout, prop placement, playlists, AI names, stunt layouts)
  uses `makeRng(seed)` from `src/core/rng.js`. Never `Math.random()` for those. (Math.random is fine for cosmetic FX/sounds.)
- Communicate across modules with the global bus (`import { bus } from '../core/events.js'`). Use `Subscriptions` and dispose them.
- Dispose everything you create (geometries, materials, textures, bodies, listeners) — events load/unload many times per session.
- Performance budget (RTX-class GPU, but aim for mid-range too): 60 FPS with 20 cars + city. Use `InstancedMesh`/merged geometry for
  repeated props, share materials, ≤ ~1500 draw calls worst case, keep per-frame allocations near zero in hot paths (reuse Vector3s).
- Visual style: low-poly, flat/vertex-colored + small procedurally generated canvas textures (pixel-ish, 64–256 px, NearestFilter OK
  for signage), strong lighting, fog, bloom on lights/neon. 80s/90s American/European city vibes. Must look *good*, not programmer-art.
- Never let an exception in one subsystem kill the game: wrap risky per-frame code, log with `console.error`.

## Module ownership (one owner per directory — do NOT edit files owned by others; work around via your own module)
| Dir | Owner | Contract (see header comment of the stub file) |
|---|---|---|
| `src/core/*`, `src/physics/*`, `src/render/*`, `src/game/*`, `src/main.js`, `electron/*`, `build.mjs`, `package.json` | LEAD | engine core, orchestration |
| `src/vehicle/*` | VEHICLE | `Car` class (handling, damage, nitro, net state), `specs.js` |
| `src/cars/*`, `src/ragdoll/*` | CARS | `CarModel` (procedural car meshes, deformation, detachable parts, lights, driver), `Ragdoll` |
| `src/world/*` | WORLD | `buildTrack`, `TrackPath`, `createEnvironment`, `DebrisSystem`, props/destructibles, `tracks.js` catalog |
| `src/net/*` | NET | `Net` (mesh transport), `Session` (lobby/tournament/leader migration), `Replicator` (car sync) |
| `src/audio/*` | AUDIO | `AudioSystem` (engine synth, sfx, music folder player) |
| `src/fx/*` | FX | `FX` (particles, skidmarks, explosions...), `post.js` (post-processing) |
| `src/modes/*` | MODES | `Mode` base, `RaceMode`, derby, stunt events, scoring/combos, `index.js` registry |
| `src/ai/*` | AI | `AIDriver` |
| `src/ui/*`, `src/camera/*` | UI | `UI` (menus/HUD/lobby/results), `CameraRig` (player cams + spectator director) |

If you need something from another module that doesn't exist yet: (1) code defensively (`obj.method?.()`), (2) write it down in
your handoff file under "Requests to other modules". The LEAD integrates.

## Shared public state: `Car` (read by audio, fx, ui, ai, modes, camera)
See the header of `src/vehicle/Car.js`. Key fields: `id, playerId, name, spec, color, isLocal, controls{throttle,brake,steer,handbrake,nitro},
position, quaternion, velocity, forward, speed, speedKmh, rpm, maxRpm, gear, nitro, nitroActive, health, engineHealth, damage{front,rear,left,right},
wrecked, airborne, airTime, driverEjected, scraping, wheels[i]{contact, slipLat, slipLong, compression, worldPos, surface, spinSpeed, steer},
body (Rapier), model (CarModel), object (THREE root)`.
Methods: `setAuthority(local)`, `fixedUpdate(dt)`, `postPhysics(dt)`, `update(dt, alpha)`, `reset(pos, quat, {repair})`, `addNitro(x)`,
`applyDamage(amount, {point, dir})`, `ejectDriver(vel?) → Ragdoll`, `getNetState()`, `applyNetTarget(state)`, `dispose()`.

## Event catalog (bus)
| Event | Payload | Emitted by |
|---|---|---|
| `car:impact` | `{car, other, otherKind:'car'|'prop'|'static'|'ragdoll', point:Vector3, normal:Vector3, impulse (N·s), relSpeed (m/s), material}` | VEHICLE |
| `car:damage` | `{car, amount, zone:'front'|'rear'|'left'|'right', health}` | VEHICLE |
| `car:part` | `{car, part:string, object}` (part detached) | VEHICLE |
| `car:wrecked` | `{car}` health hit 0 | VEHICLE |
| `car:explode` | `{car, position}` | VEHICLE |
| `car:nitro` | `{car, active:boolean}` | VEHICLE |
| `car:land` | `{car, airTime, impactSpeed}` | VEHICLE |
| `car:respawn` | `{car}` | MODES |
| `car:nearmiss` | `{car, other, distance, speed}` | MODES (scoring) |
| `driver:ejected` | `{car, ragdoll, velocity}` | VEHICLE/MODES |
| `ragdoll:impact` | `{ragdoll, point, impulse}` | CARS |
| `prop:hit` | `{prop, car|null, point, impulse, material, kind}` | WORLD |
| `prop:broken` | `{prop, car|null, position, material, kind, value}` (value = destruction score) | WORLD |
| `explosion` | `{position:Vector3, radius, force, source}` — everyone reacts (physics impulses, fx, audio, damage) | anyone |
| `camera:shake` | `{intensity 0..1, duration s}` | anyone |
| `score:trick` | `{car, name, points, combo, multiplier}` (THPS-style callout) | MODES |
| `score:combo-end` | `{car, total}` | MODES |
| `race:lap` / `race:finish` / `race:checkpoint` | `{car, lap, time, position}` | MODES |
| `mode:go` | `{mode}` countdown finished | MODES |
| `ui:message` | `{text, sub?, style:'big'|'small'|'warn'|'good', ms}` | anyone |
| `session:*`, `net:*` | see `src/net/Session.js`, `src/net/Net.js` headers | NET |
| `audio:track` | `{title}` new music track started | AUDIO |
| `game:event-loaded` | `{mode, def}` | LEAD |

## Game flow
Main menu (attract-mode race running behind it, spectator camera) → Quick Race / Stunts (offline Session) or Multiplayer (host/join) →
Lobby → Tournament playlist (auto-generated mix: race / derby / stunt events) → per event: loading → countdown → running → results → next →
podium → lobby. Offline and online use the same `Session` code path. In online play the simulation never pauses.
Stunt events run **in parallel**: every player plays their own local instance at the same time; results are merged.

## Handoff
When done, write `docs/handoff/<MODULE>.md`: what you built, how to test it, known issues, requests to other modules.
Commit your work on your branch (`git add -A && git commit -m "..."`) — frequently, and definitely before you finish.
