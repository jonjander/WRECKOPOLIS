# FIX-GHOSTS: players can see each other (stunt ghosts, name tags, distinct paints)

Branch `fix/ghosts`. Product-owner report after a multiplayer play-test: *"ibland så syns inte spelarna för varandra"*
(sometimes players can't see each other). FIX-NETVIS fixed the network causes and found two game-side causes:

* **(a) Stunt events run in parallel.** Every peer plays its own instance with only its own car. In roughly every 3rd–4th
  tournament event you saw no other player at all.
* **(b) Everybody drove the same red car**, and there were no name tags, so you could not tell who was who.

This branch fixes both:

1. **Stunt ghosts.** The other humans' runs play live in your stadium as ghosts: a translucent car tinted in the player's
   colour, their ejected driver flying on the real ragdoll pose, and a name tag.
2. **Name tags** over the other humans' cars in race and derby, and on stunt ghosts.
3. **Distinct default paints.** A human who never picked a paint gets a bright colour of their own, and CPU cars never
   wear a human's paint.

## What you see

* **Stunts:**
  * After GO, every other human's car drives the same runway as a translucent ghost in their colour, with their name
    above it.
  * On launch, their driver flies out on their real ragdoll pose (face and hair match their driver, shirt in their
    colour). You see it tumble, land and slide. The ghost then fades out until their next attempt starts.
  * Ghosts never touch your physics, score or camera:
    * they have no bodies and no colliders;
    * they fade when close to the camera;
    * they are dimmed while overlapping your own car (everyone starts on the same spot).
  * **Spectator glance:** once you have done all your attempts (or you are spectating), the camera follows the most
    interesting live ghost (flight > aim > runup). The HUD shows `WATCHING <NAME>`. The overview orbit comes back 2.5 s
    after the last ghost goes quiet.
* **Race / derby:** a name pill (name in the player's colour, coloured underline and pointer) floats above every other
  human's car:
  * scaled down with distance and faded out between 140 and 230 m;
  * hidden behind the camera and off screen;
  * at most 8 tags (the nearest);
  * beyond 45 m a tag fades out when static world geometry occludes it (one ray per frame, round robin). Closer than
    that it shows through walls, so you can find your friend behind a building.
  * AI cars get no tag.
* **Paints:**
  * Fresh installs (and old settings files still on the default red) get a colour derived from the playerId, from 10
    bright paints.
  * Inside a session, a player who shares a colour with an earlier joiner moves to the next free bright paint.
  * A paint picked in the GARAGE is never overridden.
  * CPU cars never wear a human's paint.

## How it works

### Stunt ghosts: `src/modes/stunts/ghosts.js`, `ghostcodec.js`
* **Sender** (`StuntGhosts.sendStep`, end of `StuntMode.update`):
  * When: while online, after GO, in `runup`, `aim`, `flight`, and the first 2.6 s of `scored`. Nothing is sent during
    the countdown or after the last attempt.
  * What it reads: the local car (`position`, `quaternion`, `velocity`) and, once ejected, the 11 ragdoll part meshes
    (world rotations) plus the pelvis position and velocity.
  * How it sends: binary, `net.broadcast('gst', bytes, {reliable: false})`.
* **Wire format v1** (`ghostcodec.js` header):

  | Field | Encoding | Bytes |
  |---|---|---|
  | header | version, flags (phase, ragdoll present, driver seated), attempt, the sender's send rate, `t` (sender ms since its stunt event loaded) | 8 |
  | car | position f32×3, quaternion (smallest-three in 32 bits, ≤0.22° error), velocity i16×3 (cm/s) | 22 |
  | ragdoll (optional) | pelvis position f32×3, pelvis velocity i16×3, 11 part quaternions (32 bits each) | 62 |

  A message is **30 B** (car only) or **92 B** (car + ragdoll). Unknown versions, truncated messages and NaN positions
  are ignored.
* **Rate** (`ghostRate`): 15 Hz max, 4 Hz min, chosen so that `(bytes + 40) × 8 × peers × Hz ≤ 128 kbps`. One sender
  never uploads more than ~128 kbps of ghost data, whatever the room size (table below).
* **Receiver:**
  * Arrival-based timeline per sender on `net.localTime()` (the FIX-NETVIS rule: never `net.time()` for local timing).
    `minOff`/jitter tracking re-bases if the sender's stamps jump back. The jitter buffer is 90–400 ms, and the sender's
    rate hint widens it at once when the rate drops.
  * Interpolation: Hermite positions (streamed velocities) and nlerp rotations, then forward kinematics for the ragdoll
    (pelvis position plus world rotations, using the joint offsets from `character.js`). Extrapolation is bounded
    (220 ms).
  * A new attempt number starts a new timeline (no sweep across the stadium). Late packets from the previous attempt are
    dropped. If only lower attempt numbers arrive for 1.5 s (the sender restarted), the ghost follows them.
* **Visuals:**
  * Car: one baked mesh per car model, cached per `carId`. It is built at load from a `CarModel` and baked into one
    geometry with per-part shading, plus a second mesh for the seated driver. One translucent `MeshStandardMaterial` per
    ghost in the player's colour. That is 2 draw calls.
  * Ragdoll: the real `createCharacterParts` meshes (shared cached geometries) with one translucent material per ghost.
    That is 11 draw calls, and only pelvis, torso and head beyond 140 m.
  * At most 12 ghosts are drawn (the nearest to the camera). No shadows.
  * Ghosts for the humans already in the session are built during `load()` (18–33 ms each for a new car model, cached
    afterwards), so the first pose doesn't hitch.
  * No per-frame allocations in the update path. The sender allocates the ≤92-byte payload per send (≤15/s), because
    the mesh queues it.
* **Name tags on ghosts:** `StuntMode.nameTagTargets()` returns the ghosts. The anchor is above the car, or above the
  ragdoll's head while it flies.

### Name tags: `src/ui/nametags.js` (DOM overlay under the HUD)
* `UI` creates the layer and calls `nameTags.update(dt)` every frame after the HUD.
  * The camera has already moved by then. `camera.updateMatrixWorld()` refreshes the matrices before projecting.
  * Tags show only on the `hud` and `pause` screens, never in attract mode.
* Targets: `mode.nameTagTargets()` if the mode has it (stunts), else every car in `mode.cars` whose session player is a
  human other than us. A disconnected human's car (AI-driven) gets a dimmed tag.
* **Cost:**
  * 0 draw calls.
  * A pool of 8 elements. Position, scale and opacity go through reused CSS Typed OM objects (`CSSTranslate`/`CSSScale`
    values mutated in place). Text and colour are written only when a slot gets another player.
  * `--tagBench`, measured in a race: **20000 updates in 21.7 ms (1.09 µs each), heap delta 0.0 KB**.
  * Falls back to string transforms if Typed OM is missing.
* Dark paints are lightened for the text (`readableColor`), and the underline keeps the true colour.

### Paints: `src/ui/playerColors.js` + one hook in `SessionCore._fillAI`
* What counts as picked:
  * `settings.carColorPicked === true`. The garage's PAINT row and swatches set it.
  * For settings files from older builds that have no flag: any paint other than the old default red.
  * `--color=<hex>` (debug) also counts as picked.
* `initPlayerColors(game)`, called from the `UI` constructor:
  * An un-picked player gets `settings.carColor = autoColorFor(playerId)` (and `carColorPicked = false`), so the garage
    and single player show it too.
  * On every `session:changed` it computes `resolveAutoColor(players, localId)`: the first bright paint, starting at
    the id's own, that no human with priority uses (earlier `joinedAt`, then id). If that differs from our player's
    colour, it calls `session.setLocalPlayer({color})`, throttled to one request per 2 s for the same colour.
  * The result depends only on higher-priority players, so all peers converge in at most N rounds and never
    oscillate (unit-tested with 8 humans all starting on red).
* The garage's `pushSession` sends `localSessionColor(session)` instead of the raw setting.
* `SessionCore._fillAI` (leader, at event/tournament start from the lobby and on lobby changes): a CPU paint equal to a
  human's is remapped to a free paint. The RNG draws are unchanged, so names and car models stay the same.

## Bandwidth

Ghost upload per sender, including a 40 B packet-overhead estimate (from `ghosts.test.mjs`):

| peers | runup / aim (30 B) | flight / scored (92 B) |
|---|---|---|
| 1 (2 players) | 15 Hz, 8.4 kbps | 15 Hz, 15.8 kbps |
| 3 | 15 Hz, 25.2 kbps | 15 Hz, 47.5 kbps |
| 5 | 15 Hz, 42 kbps | 15 Hz, 79.2 kbps |
| 9 | 15 Hz, 75.6 kbps | 13 Hz, 123.6 kbps |
| 19 (20 players) | 12 Hz, 127.7 kbps | 6 Hz, 120.4 kbps |

* Download is symmetric (each receiver gets ≤128 kbps from all senders together).
* For comparison: a 20-human race costs each human ~400 kbps upload (FIX-NETVIS).
* Stunt events had no car replication at all before, so this is the only gameplay stream in a stunt event.

Measured, 2 instances on LAN (`--netStats`):

| | Host side |
|---|---|
| `[ghost]` tx | 13–15 Hz, 7–8.4 kbps in runup, 13.7–15.8 kbps in flight |
| rx from the joiner | 12.5–15.4 Hz, playout delay 122–193 ms (up to 330 ms while the PC was busy) |
| mesh channel stats | `gst` 2.5–3.6 kbps payload in runup, 6–11 kbps in flight; total wire up 11–21 kbps including session and pings |

## How to test

```
node build.mjs
node src/modes/stunts/ghosts.test.mjs     # codec, quaternion error, rate policy, timeline, interpolation through the real
                                          # receiver, attempt resets, sender restart, paint convergence, AI paint remap
node src/net/test/{mesh,session,replicator,carnet}.test.mjs
electron . --uiTest --timeout=150         # DONE fails=0
```
2 instances (LAN; `--join=lan`), stunt:
```
host:   electron . --instance=gh --name=Hosty --host --autostart=12 --autoevent=stunt:longjump --autodrive --netNoRtc --netStats --ghostLog --tagLog --quality=low --width=960 --height=540 --noAttract --shots=17,20,23 --shotPrefix=scratch/h --timeout=120
joiner: electron . --instance=gj --name=Joinette --join=lan --autodrive --netNoRtc --netStats --ghostLog --tagLog --quality=low --width=960 --height=540 --noAttract --shots=17,20,23 --shotPrefix=scratch/j --timeout=120
```
* Flags:
  * `--ghostFollow=<s>`: test camera follows the other player's ghost from s seconds after GO, in any phase.
  * `--ghostLog`: adds positions to the `[ghost]` line.
  * `--tagLog`: logs the tags shown every 2 s.
  * `--tagDebug`: magenta sphere at every tag anchor, to check the projection in screenshots.
  * `--tagBench`: one-off timing and heap check of the tag update.
* Log lines:
  * `[ghost] tx=<Hz> <kbps> peers= phase= rx: <name>=<Hz>(age,buf,delay,phase[+rag],att,shown) visible=n/m`
  * `[colors] auto paint ...` and `[colors] session paint a -> b`
  * `[stunt] glance: watching ghost <name>`

For a race, use the same lines with `--autoevent=race:downtown`. Drop `--autodrive` on the host so the joiner drives past
it and you can see the joiner's tag.

### Verified (final build)
* Node tests: ghosts 49/49. mesh, session, replicator and carnet all pass. `--uiTest` reports `DONE fails=0`. The garage
  choice still applies (the picked paint is not overridden).
* Stunt (2 instances, both autodrive):
  * Both sides log ghost rx at 12.5–15.4 Hz through all 3 attempts.
  * Screenshots from both sides show the other's ghost car with name tag in runup and aim, the ghost ragdoll flying with
    its tag, and the landed ragdoll. Natural cameras: `faj_17/20/23`, `s1h_14/20`, `s2h_23`. Close-ups with
    `--ghostFollow`: `fbh_16/19`, `fbj_16/19`, `s3h_22/23/24`.
  * The ragdoll pose is correct: limbs attached, joints match.
  * The player who finished first glanced at the other's live ghost (`[stunt] glance: watching ghost ...`).
* Race: the joiner sees `HOSTY` (`r1j_6`, `r1j_14`), the host sees `JOINETTE`, scaled with distance (`r4h_9/11/13`).
  `--tagDebug` shows the anchor sphere exactly at the pill's pointer.
* Derby (2 instances): the host sees `JOINETTE` over the orange car and the joiner sees `HOSTY` over the lime car
  (`d1h_8`, `d1j_8`). No errors.
* Paints: every fresh test instance got its own auto paint (orange/teal, yellow/lime, pink/white...). CPU cars no longer
  share the human's paint.
* Offline stunt `--autodrive`: unchanged, 60 fps, no errors.

## Files touched
* New: `src/modes/stunts/ghosts.js`, `src/modes/stunts/ghostcodec.js`, `src/modes/stunts/ghosts.test.mjs`,
  `src/ui/nametags.js`, `src/ui/playerColors.js`, this doc.
* `src/modes/stunts/StuntMode.js`: creates and disposes `StuntGhosts`, calls `sendStep`/`update`, `nameTagTargets()`,
  `_updateGlance`/`_endGlance` (done/spectating camera), and `spectateName()` (the HUD spectator chip shows the watched
  ghost).
* `src/ui/UI.js`: creates the `NameTags` layer (under the HUD), updates it per frame, calls `initPlayerColors(game)`.
* `src/ui/screens.js`: the garage PAINT row and swatches set `settings.carColorPicked = true`; `pushSession` sends
  `localSessionColor()`.
* **Outside the stated scope (merge risk, small):** `src/net/SessionCore.js` `_fillAI`. 4 lines: CPU paints avoid human
  paints, with the same RNG draws as before. All 4 net test suites pass.
* Not touched: `Car.js`, `DerbyMode.js`, `arena.js`, `src/blood/*`, `src/world/*`, `src/fx/*`, `src/cars/*` (only
  imported: `createCarModel`, `createCharacterParts`, `restJointOffsets`, `pickVariant`), `Mode.js`, `Game.js`,
  `settings.js`.

## Wire / compatibility notes
* **New mesh channel `gst`** (binary, unreliable). The packet format is unchanged, and **PROTOCOL_VERSION is not
  bumped**. Older builds have no handler for `gst`; `mesh._dispatch` drops unknown channels (FIX-NETVIS: "unknown
  channels and message types remain ignored"). Mixed-version rooms work, but older peers show no ghosts. The payload
  starts with a version byte, so later layouts can coexist.
* `stunt:attempt` replicator events (flags and leaderboard) are unchanged.
* `settings.carColorPicked` is a new optional settings key (absent = older settings file; see the rule above).
  `settings.js` DEFAULTS were not changed.

## Known issues / notes
* **All ghosts start on the same spot** (same seeded layout, same start). In the run-up they overlap your car. They are
  dimmed to ~22% opacity there and spread out with speed differences. This is the classic ghost-race look.
* **Real-time playback.** Ghosts play back on real time, so they keep normal speed while you are in your own slow-mo
  aim. A remote player's slow-mo aim shows up as their ghost moving slowly, which is accurate.
* **Unpicked colour vs. a picked one.** An un-picked player yields only to earlier joiners. A later joiner who *picked*
  exactly that paint keeps it, so the two share a colour. This is rare (1 in 10 per pair) and the name tags still tell
  them apart.
* **Old red picks.** Someone who explicitly picked red before this build gets an auto paint once (old settings files
  can't tell "picked red" from "default red"). Picking red again in the garage makes it stick.
* **Paint on screen.** The garage shows the id-derived paint. The in-session de-duplicated paint can differ (it is not
  written back to settings on purpose, so it can't leak into other sessions).
* **Bigger rooms are untested live.** A ghost upload of up to 128 kbps applies only in 10+ player rooms (rate policy
  unit-tested). Live tests covered 2 players (2-instance limit).
* **Ghost car fidelity.** The ghost car is a single baked silhouette: no wheel spin or steer, no damage, no detached
  parts. The ghost ragdoll's broken or detached limbs (blood mode) aren't streamed; stunts don't use blood mode.
* **Ghost text size.** At 960×540 the tag text is 13 px (minimum). It scales with the UI rem at larger windows.
