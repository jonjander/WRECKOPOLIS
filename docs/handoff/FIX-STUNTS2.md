# FIX-STUNTS2: stunt controls, infinite nitro, calmer ragdoll (branch `fix/stunt2`)

Owner play-test feedback, implemented as written. Files touched: `src/modes/stunts/StuntMode.js`, `src/modes/stunts/events.js`
(long-jump CPU spread only), `src/ragdoll/Ragdoll.js` (flight muscles only), the stunt panel / eject prompt / aim meter
parts of `src/ui/hud.js`, plus `docs/handoff/MODES.md`. Nothing in `src/vehicle/*` or `src/core/input.js` was changed.

## 1+2. Eject = HOLD the NITRO key, RELEASE = launch
- **Eject key** in stunts = the `nitro` action: **Ctrl / N** on the keyboard, **A** on a pad. `eject` (**E / RB**) still works.
  The nitro key is never used as a boost toggle in stunts (nitro is forced on, see 3), so it only ejects.
- **KEY DOWN** inside the eject zone (last 90 m before the lip) starts slow motion (`timeScale 0.25`), and the angle meter
  starts moving.
- **KEY UP** launches the driver at the angle the HUD is showing at that moment. Key edges are read once per frame in
  `update()`. On a release frame the meter is not advanced first, so the angle launched is the one on screen. The launch
  log prints both values, e.g. `launch angle=16.1 (hud showed 16.1) how=release`.
- **Pressed too early** (more than 90 m out): "TOO EARLY! HOLD CTRL IN THE EJECT ZONE". If you keep holding, the prompt
  says "KEEP HOLDING CTRL… EJECT ZONE IN 23 M" and the aim starts as soon as you enter the zone.
- **Safety cases:**
  - Still holding when the car reaches the lip (kicker lip, or airborne within 8 m of it), or the car drops off the
    runway: the driver is launched automatically at the current angle ("LIP! AUTO-LAUNCH").
  - Held for 9 s of real time (car stuck): auto-launch.
  - If the key is still down after an auto-launch, it has to be released once before it can start anything again. This
    also applies across attempts.
- **Never pressed:** the old automatic aim runs at the lip (or at the 25 s time limit): slow motion plus the moving meter
  for 1.8 s of real time. TAP CTRL launches at the angle shown; otherwise it launches by itself at the current angle.
- **PERFECT TIMING** (+2.5 m/s) now means *releasing* within the last 14 m before the lip during a held aim. During that
  window the needle and the aim arc turn green and the meter shows "+SPEED ZONE!".
- Releasing earlier launches from where the car is at that moment. Waiting longer means more distance; holding too long
  means the lip launches you at whatever angle the meter shows. The ping-pong gives a fresh chance on every sweep.

## 3. Nitro is always on and infinite during the run-up
`applyLocalInput` sets `car.controls.nitro = true; car.nitro = 1` every fixed step during the run-up (after GO) and the
aim. The HUD nitro bar stays full, and `car.nitroActive` keeps the flames and nitro FX running. `_beginAttempt` fills the
tank. `src/vehicle/*` is untouched.
Side effect: every launch now happens at the top launch speed (clamp 42 m/s; the car reaches 50–62 m/s on the runway).

## 4. Slow, ping-pong angle meter
- The meter starts at `aim.min` and sweeps to `aim.max` in **1.45 s of real time** (`AIM_SWEEP`), then back, and so on.
  It is driven by real time, so the slow motion doesn't slow it down.
- Speed per event: about 38°/s for the 5–60° events, 45°/s for high jump, 30°/s for skipping. At 60 fps that is about
  0.6° per frame.
- Verified with `--stuntKeyTest`:
  - It turned at 59.8° after 1.49 s, at 5.0° after 2.93 s, and again at 4.38 s and 5.84 s.
  - Slow motion was 0.25 for the whole hold.
  - Every release launched at exactly the angle the HUD showed.

## 5. Calmer ragdoll ("för sprattlig")
`Ragdoll.js`, flight muscles only:
- **Before:** every limb motor tracked a 7–12 rad/s sine with stiffness 18–30, which read as a spasm.
- **Now, most of the time:** a **loose tumble**. Slow, small targets (~0.2–0.3 Hz drift) with moderate, well-damped tone
  (stiffness 14, torso 26). That is just enough to hold a loose starfish pose: arms out about 1.2 rad, legs apart
  0.6 rad, knees and hips slightly bent, so limbs don't sag into each other.
- **Every 1.3–3.2 s:** a 0.9–1.6 s burst. Usually a lazy **arm windmill** (alternating 1.5 rad swings at about 0.6 Hz,
  eased in and out). In 22% of bursts it is a short, softer spread-eagle (stiffness 12–16, was 25–35).
- At launch, `StuntMode._spinRagdoll` adds a slow, loose somersault: 0.5–1.1 rad/s, mostly head over heels, with a
  little roll. It is applied as w×r about the centre of mass, so the arc, the carrier and the impact detector are
  unaffected. The calmer body tumbles through the air instead of floating stiffly.
- Limb angular damping is up from 1.4 to 2.2. Pelvis and torso are unchanged at 0.6, so the body still tumbles freely.
- Tuning lives in the `FLY` table and `LIMB_ANG_DAMP` at the top of the file.
- `breakLimb` / `detachLimb` (blood mode) are untouched. They take joints out of `this.joints`, which the muscle loop
  skips.
- **Body english still works:**
  - The flight carrier applies `CARRY_STEER` to the arc and `ragdoll.steer()` still adds the tumble torque.
  - Left/right is unchanged (×1.4).
  - The **forward/back lean was cut from ×0.7 to ×0.25**. Players now still hold W from the run-up when they let go of
    Ctrl, and the old value silently added ~60 m to a long jump.

## Camera, HUD, aim arc
- **Aim camera** (`_makeAimCam`): 11 m behind, 4.8 m up, looking 12 m ahead. The car, the kicker and the first part of
  the launch arc are all in frame. The old 9 m chase cam put the arc above the top of the screen. Its look height is
  fixed, so the view doesn't bob with the meter, and it runs on real dt so it stays smooth in slow motion.
- **Aim arc:** now instanced spheres. `THREE.Points` drew 1 px dots in this renderer, so the old arc was effectively
  invisible. It uses the same `_launchParams()` as the launch, including the PERFECT bonus when it applies, and the
  meter's angle. The arc, the autoplay solver and the real launch always agree. Yellow normally, green in the PERFECT
  window.
- **HUD (stunt section only):**
  - Bottom prompt, moved to `bottom:10%` so the car stays visible. It is capped at `max-width:80vw` and wraps (UI
    agent's overflow note; checked at 1280×720), and has a small second line:

    | When | Prompt | Second line |
    |---|---|---|
    | Countdown | HOLD CTRL NEAR THE RAMP | RELEASE = LAUNCH · the stunt hint |
    | Run-up | NITRO IS ON · FLOOR IT! | how-to line |
    | In the zone (hot, pulsing) | HOLD CTRL TO EJECT! | |
    | Held aim (hot) | RELEASE CTRL TO LAUNCH! | AT THE ANGLE ON THE METER / PERFECT ZONE · +SPEED! |
    | Automatic aim (hot) | TAP CTRL TO LAUNCH! | AUTO-LAUNCH IN 1.2s |

  - The meter is bigger (18×21 rem), shows "RELEASE CTRL = GO!" / "TAP CTRL = GO!" and "RAMP 34 M".
  - The key name switches to **A** when a pad is in use.
- New `getHudState().stunt` fields: `ejectKey`, `ejectZone`, `perfectWindow`, `aimHeld`, `aimAuto`, `aimAutoLeft`,
  `perfectNow`, `holdingEarly`, `nitroInfinite`. `distanceToRamp` is now also set during `aim`.

## Autoplay (`--autodrive`)
Autoplay uses the real hold/release flow through a virtual key (`_autoKey`), read in the same place as the real keys:
- It presses at a random 25–80 m before the lip.
- It lets go when the meter crosses its solved angle (target solver + per-attempt error) and the car is within a random
  8–38 m of the lip.
- 15% of attempts hold straight through the lip (exercises the auto-launch).

Long-jump CPU spread raised from 85+55·skill±12 (max 158) to 88+58·skill±12 (max 165). With infinite nitro every launch
is near top speed, and a good late release plus the forward lean lands around 145–160 m.

## Tests (one off-screen instance at a time, always `--timeout`)
```
node build.mjs
electron . --quick=stunt --stunt=<id> --autodrive --exitAfter=92 --timeout=110
electron . --quick=stunt --stunt=longjump --stuntKeyTest=<dir>/aim.png --exitAfter=90 --timeout=110
```
`--stuntKeyTest[=shot.png]` dispatches real DOM `KeyboardEvent`s (ControlLeft, plus KeyW held for throttle) into the
renderer, so the real `Input` path is used:
- **attempt 1:** press at 70 m, hold 2.6 s of real time, release. Logs the slow-mo timeScale, meter samples every
  0.2 s and every turn of the meter, then launch angle vs HUD angle. Saves a screenshot of the aim phase and
  `<shot>_flight.png`.
- **attempt 2:** press and keep holding. Expected: auto-launch at the lip.
- **attempt 3:** never press. Expected: automatic aim, then launch.
- It also logs a FLAIL metric: mean limb angular speed relative to the torso while airborne. **The metric is too noisy
  to use.** The unchanged old `Ragdoll.js` measured 11.9 rad/s in one run and 45.2 rad/s in the next (same seed and
  release). The ragdoll tuning above was therefore not validated by it. It is a design change (much slower targets,
  bursts, more damping), checked only on screenshots. **Please eyeball it in game.** The knobs are the `FLY` table.

### Results
**`--stuntKeyTest` (longjump), synthetic ControlLeft:**
- Attempt 1:
  - Keydown at 69.5 m put the game in slow motion (`timeScale=0.25`) and started the aim at
    `aim (hold) at 68.5 m`.
  - The meter turned at 59.8° (1.49 s real).
  - Keyup at 2.6 s launched with `angle=16.1 (hud showed 16.1) how=release`.
- Attempt 2: held from 69.8 m. The meter turned at 60.0°, then 5.0°. It auto-launched at the lip with
  `angle=55.0 (hud showed 55.0) how=lip`.
- Attempt 3: never pressed. Automatic aim at the lip, then `how=auto` after 1.8 s at the meter's angle.
- A later re-run on the final build gave the same results: release at 16.3 (HUD 16.3), held to the lip at 12.7
  (HUD 12.7), auto at 47.3 (HUD 47.3). The meter turned at 1.48, 2.93, 4.38 and 5.84 s, with 60 FPS.
- Screenshots of the aim phase show the bottom prompt, the meter, the yellow arc rising toward the kicker, and the
  "LAUNCH ZONE" arch in frame.

**`--autodrive`, all 6 events, 3 attempts each, end to end:**
- No console errors, 60 FPS average.
- On every launch the launch angle equals the HUD angle.

| Event | Attempt scores (how the driver left the car) |
|---|---|
| Long jump | 123.3 (lip) / 113.6 (lip) / 125.2 m (release, PERFECT) |
| High jump | 26.1 / 37.1 m / BONK |
| Bowling | 5 pins / 6 pins / gutter |
| Darts | miss / miss / OUTER BULL |
| Hoops | AIR BALL / SLAM DUNK / NOTHING BUT NET |
| Skipping | PLOP / PLOP / 3 skips: driver hit the kicker (fixed below) |

That batch ran with the older autoplay release window (3–35 m), so many attempts held to the lip. The window is now 8–38 m.

**Skipping fix:** releases before the lip at flat angles slammed the driver into the kicker. Now, from launch until the
COM is 2.5 m past the lip (max 1.2 s), the ragdoll's colliders are set to `RAG_GHOST_GROUPS` (props and ragdolls only),
then restored to `DEFAULT_GROUPS.ragdoll`. Touchdown detection and the carrier's ground stop are paused meanwhile,
because the ray hits the ramp.

**Re-checks on the final build:**
- Skipping:
  - Release at 4 m before the lip, 4.4°: 10 skips, 1014.
  - Release at 28.7 m, 10.9°: 11 skips, 776.
  - Lip auto-launch: 7 skips at 9.4° (735), but PLOP at 26–27°, which is correct for a steep entry.
- `--uiSweep --sweepOnly=hud` at 1280×720: no overflow reported for the stunt prompt or meter. The only hits are the
  name-ellipsis cases owned by UI.

## Open / notes
- **Ragdoll calmness** has only been checked on screenshots (see the FLAIL metric caveat above). If it is still too
  lively, lower `FLY.armK/legK` a little or `windAmp`; if limbs flop into each other, raise them.
- The kicker pass-through is visible for a few frames on very flat early releases. That beats the old face-plant, and
  it is the path the yellow arc showed.
- Releasing early launches from where the car is (as specified), so distance events reward holding late. The meter
  shows "RAMP xx M" to make that readable.
- `input.js` header comment still says "E eject/launch driver (stunts)". It is not my file; the code is correct.
