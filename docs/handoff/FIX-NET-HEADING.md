# FIX: remote players' cars shown with the wrong heading (NET)

Branch `fix/netfix`. Product-owner report (multiplayer play-test): *"The other player's heading is not correct."*

## Root cause

`Car._remoteStep()` (the network proxy of a car simulated on another machine) steers the Rapier body toward the
interpolated target with an angular-velocity controller. The rotation error was computed as

```js
const qErr = _q2.copy(tq).multiply(_q2.copy(this._q).invert());
```

JavaScript evaluates the argument **after** `_q2.copy(tq)` has returned `_q2`, so the argument overwrote the same scratch
quaternion, and the multiply computed `q⁻¹ · q⁻¹`. The error **did not depend on the target at all**:

* proxy heading within ~±34° of world +Z or −Z → the controller pulled it to exactly +Z / −Z and **kept it there**
  while the owner turned away. Up to 180° off, i.e. cars driving sideways or backwards on the other screen;
* otherwise `|qErr| > 1.2 rad` → hard `setRotation` snap every step (right heading, but no smoothing).

The position controller was correct, so positions agreed while headings did not. The bug was in the original vehicle
commit (`bc8f9da`), so every remote car was affected in every direction: the joiner's car on the leader, the leader's
car and all leader-owned AI cars on joiners, and cars after an ownership hand-over.

Checked and **not** at fault: snapcodec quaternion quantization (plain i16 x 4, x,y,z,w order, normalized before
quantizing: 0.012° max rotation error over 6.9k quats), the Replicator's nlerp (it already does the hemisphere check),
quaternion sign flips from Rapier, assists/suspension on the proxy (`_simulate` never runs for remote cars; gravity off),
and the visual interpolation in `update()` (slerp of the post-physics poses).

## Fix

1. `src/vehicle/Car.js` `_remoteStep`: `qErr = tq · q⁻¹` → `_q2.copy(this._q).invert().premultiply(tq)` (one line, plus
   a comment). Commit `bebeba3`.
2. `src/net/Replicator.js` (smoothing, found while measuring the fix in the real game; commit `fcab81f`):
   * **Playout clock**: remote cars are sampled at a clock that advances exactly one fixed step per `fixedUpdate`
     (clamped to `[wall − 5 steps, wall]`, lag beyond 2 steps slewed away). Before, every catch-up step of one render
     frame sampled the *same* wall-clock instant, so at < 60 fps or after a hitch the proxy judders by
     `angular speed × dt`.
   * **Delay time-stretch**: jitter-buffer delay changes are applied gradually (grow at half playback speed, shrink at
     10% faster) instead of jumping the sample time (a hitch makes `_delayFor()` jump by tens of ms).
   * **Rotation extrapolation**: when snapshots are late, the target now rotates by the angular velocity too (≤ 120 ms,
     position ≤ 250 ms as before). Before, a turning car's heading froze while its position kept going.
   * **Held target**: when the owner has been silent for more than 250 ms (crash/disconnect before the AI takeover), the
     held target gets zero velocities. Before, the controller's velocity feed-forward parked the proxy `v/kp` ahead and
     `w/kr` rotated off the held target.
3. Diagnostics (`--netlog`, on automatically with `--host/--join`): every 3 s a line
   `[rep] hdg <car>:<max>/<mean> >3:<steps over 3°>/<steps> rot<max full-rotation err> vis<max rendered-visual err> [snapshotYaw,targetYaw,proxyYaw] (airN) (nearD)`
   per remote car. It measures time-aligned: the proxy's last post-physics pose against the target sampled for this
   step. `--netFollow=<s>` points the chase cam at a remote car (the leader's) N s after its first snapshot, which is handy
   for screenshots from behind.

## Verification

### Node (deterministic)

`node src/net/test/carnet.test.mjs` (new): the **real** `Car.js` + Rapier in node (CarModel/Ragdoll stubbed: they need a
DOM canvas), fed through the real path `getNetState → snapcodec → Replicator → applyNetTarget → _remoteStep → Rapier → postPhysics → update`.

| Case | Before fix | After |
|---|---|---|
| constant heading 0..345° (parked / 25 m/s) | 30° (pulled to +Z) | 0.00° |
| turning 1.2 rad/s | 179.6° | 0.05° |
| drift (35° slip, 1.5 rad/s) / donut 4 rad/s / jump pitch+roll | 180° | 0.06 / 0.17 / 0.13° (0.37° full rotation) |
| respawn: teleport + 180° turn | 149 steps > 3° | only the cut step itself |
| end to end: real local Car (slaloms + handbrake slides) → proxy, vs owner's yaw at sample time | 175° max / 90° mean | 0.92° max / 0.42° mean |
| 30 fps (2 steps per frame), turning 2.5 rad/s | 1.4° (wall-clock sampling) | 0.70° |
| 100 ms hitch every 1.5 s, turning 2.5 rad/s | 9.0° (wall-clock sampling) | 1.9° |
| late snapshots 30–240 ms (underrun) | heading frozen (2.5 rad/s → up to 34°) | 0.000° within the 120 ms rotation window |

`replicator.test.mjs` adds: codec quaternion/heading precision (random rotations, every 0.5° of heading, both signs):
max 0.012° rotation / 0.07° heading; interpolation across the ±180° wrap with alternating quaternion signs: 0.000°.

### Real game, 2 Electron instances (race downtown, leader + joiner, both `--autodrive`, 7 leader AI cars)

`--netlog` heading error (time-aligned, see above), aggregated over all 3-s windows. Logs and screenshots are in the agent
scratchpad; the scripts are `run2.sh` (plain race) and `run3.sh` (joiner killed hard mid-race, then restarted with the same id).

| Run | View | Steps | Mean | Steps > 3° | Max | Notes |
|---|---|---|---|---|---|---|
| r1 (core fix only) | leader ← joiner's car | 3 957 | 0.33° | 0.38% | 3.8° | |
| r1 | joiner ← leader's car | 3 765 | 0.23° | 0.21% | 3.4° | |
| r1 | joiner ← 7 leader-owned AI cars | 26 355 | 0.30° | 1.0% | 8.0° | outliers: AI pairs rubbing (proxy↔proxy contact, see limits) |
| r2 (+ playout clock) | leader / joiner, all cars | 34 011 | 0.39° / 0.48° | 2.2% / 2.9% | 16° / 34° | a ~200 ms stall on the machine (jitter buffer → 300 ms on both peers) at the first corner pile-up |
| r3 (+ extrapolation, ownership change) | joiner ← all, before kill | 11 516 | 0.37° | 1.6% | 60° | stall (delay 193 ms) + leader car tumbling + ai0 respawn cut |
| r3 | leader ← joiner's car | 4 460 | 1.21° | 13.8% | 169° | one respawn cut step (169°), then the kill: owner silent; the held target still carried velocities → fixed afterwards (zeroed past 250 ms) |
| r3 | rejoined joiner ← all (after the hand-back) | 18 712 | 0.36° | 0.49% | 18° | |
| **r4 (final build)**, ownership change | leader ← joiner's car (incl. kill → AI takeover → hand-back) | 4 540 | **0.36°** | 0.46% | 65° | max = one cut window (7 steps) around the hand-back; no parked offset while the owner is silent |
| r4 | joiner ← leader's car + 7 AI, before kill | 12 952 | **0.33°** | 0.93% | 17° | max: ai2 in contact |
| r4 | rejoined joiner ← all | 18 704 | **0.41°** | 1.06% | 8.8° | |
| *r5: BEFORE the fix* (buggy line temporarily restored, same build otherwise) | leader ← joiner's car | 3 886 | *54.4°* | *63.6%* | *179.5°* | |
| *r5: BEFORE* | joiner ← leader's car + 7 AI | 30 087 | *48.5°* | *67.0%* | *179.9°* | leader's car alone: mean 37.3° |

Screenshots (`--netFollow`: chase cam on the remote car from behind): joiner following the leader's car and leader
following the joiner's car. The remote car points along the road and its direction of travel in every shot, also in
curves.

In r5 the log's `[snapshotYaw,targetYaw,proxyYaw]` triple shows the bug directly: e.g. `ai0 … [-77,-77,-0]`. The snapshot and
the interpolated target agree, while the rendered proxy sits at 0° (world +Z).

How to reproduce the measurement: start the host with `--host --netNoRtc --autostart=12 --autoevent=race:downtown --autodrive --netFollow=3`
and the joiner with `--join=<ROOM> --netNoRtc --autodrive --netFollow=3`, each with its own `--instance`. Join by room code
rather than `lan`, so a test never joins someone else's LAN game. Then aggregate the `[rep] hdg` lines.

## Known limits / notes

* **Remaining outliers (not changed here, needs a decision):** two remote proxies that touch on our machine (AI cars
  rubbing in the pack) are also pushed apart by *our* physics (proxies are dynamic bodies, so the local player can ram
  them). That holds them ~5–17° off their targets for as long as the contact lasts (`kr = 8`, ~125 ms time constant).
  It's the main source of the 0.5–1% "> 3°" steps in r1/r4; owner-side state is unaffected. Cheapest follow-up: in
  `Car.setAuthority(false)` give the proxy colliders Rapier **solver groups** that exclude other proxies (e.g.
  membership bit 8, filter `0xFFFF & ~bit8`; local cars/props/static keep the default all/all). Proxy↔proxy contacts
  are then still detected but not solved, while local-car↔proxy, props and walls stay as they are. Trade-off:
  locally generated cosmetic impact events (sparks/sounds) for remote-vs-remote hits disappear, unless they are derived
  from the replicated velocity change. Alternative: a stiffer `kr` (changes how rammed proxies feel).
* Other spikes in the table come from stalls on the shared test machine (both peers' jitter buffers jumped to
  200–300 ms at the same moment) and from respawn cuts (one step by design).
* Remote front-wheel steer angle is still derived from the replicated steer *input* (`controls.steer`), not from the
  owner's actual wheel angle (counter-steer assist), so in drifts the remote front wheels can point slightly
  differently. Body heading is unaffected. A follow-up could replicate the wheel angle (one i8 in snapcodec, which needs a
  `SNAP_VERSION` bump).
