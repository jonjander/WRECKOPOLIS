# STUNTS polish pass (branch `polish/stunts`)

Scope: `src/modes/stunts/*`, `src/ragdoll/*`, `src/world/stadium.js`. No files owned by other agents were touched.

## What changed

### Flight physics you can trust (the big one)
- **Root cause found:** a flailing ragdoll's centre of mass moved about 20% slower than its reported velocity, because joint and motor solving bleeds off momentum. As a result every launch fell 15–20 m short of the ideal arc. The aim preview lied, and autoplay missed every target: 0 pts in darts, high jump and hoops.
- **Fix: a flight carrier** (`StuntMode._carryStep`, plus new `Ragdoll.comInto(pos, vel)` and `Ragdoll.carry(dx,dy,dz, dvx,dvy,dvz)`).
  - From launch until the first real impact, the carrier keeps the ragdoll's COM on the exact ballistic arc, including body-english steering at 6 m/s².
  - It shifts all 11 bodies rigidly, so limbs still flail with no stretching. The ragdoll's impact detector and interpolation buffers are compensated, so there are no false impacts or visual pops.
  - It hands over to physics at the first impact (bar, rim, pins), when the body is 1.15 m above ground (2 m above the water for skips, via `event.carryStop`), or when the error exceeds 3 m.
  - The only `Ragdoll.js` change is two additive methods (`comInto`, `carry`). Nothing else in the file was refactored.
- **Scoring tracks the COM**, not the jittery pelvis. The touchdown mark is projected to where the body actually meets the ground.
- **Launch-point calibration:** after the first launch, the aim preview and the autoplay solver start from the measured COM spawn offset, not a guessed one. The yellow arc now shows the real path (first 45% only, as a hint).

### Camera and feedback
- **New stunt flight cam** (`_makeFlightCam`).
  - It smooths the *offset* to the flyer, so it never trails 30 m behind a 40 m/s body.
  - While flying it frames the event's target. Long jump and skipping have no target, so it frames the predicted ballistic landing point instead. It only leans toward a point that is still ahead, so it never looks back down.
  - On touchdown it switches to a slow-mo (0.3x, 0.8 s) orbit of the impact. While the score shows it runs a slower, wider "replay" orbit.
  - A ray test against statics and props keeps it out of walls and pins; bowling uses a high, wide framing so you see the pins scatter.
- **3D score popup** at the landing: pops in, bobs, renders above dust (depthTest off). Shows e.g. "STRIKE!" / "NOTHING BUT NET!" / "147.0 M" plus an announcer title.
- **Announcer titles:** HUMAN CANNONBALL, FREQUENT FLYER (>4.2 s airtime), THAT'S GONNA LEAVE A MARK (huge impact), HEAD FIRST, ALWAYS, PERFECT EJECT. Fails get THE CROWD WANTS A REFUND, PHYSICS: 1 YOU: 0, and similar.
- **Pain callouts on `ragdoll:impact`:** OUCH!, CHIROPRACTOR ON LINE 2, INSURANCE DENIED, and others; head hits get HEADBUTT! and BRAIN FREEZE. These also play `oof` or `crowd_ooh`, shake the camera and get a crowd reaction. FX and AUDIO already turn `ragdoll:impact` into blood/stars and thuds.
- **Crowd audio:** `crowd_ooh` on hard landings (>24 m/s); `crowd_cheer` on great results; `crowd_groan` on zero.
- **Objective callout** at load: stunt name, description and hint, also shown on the jumbotron.
- **Perfect timing:**
  - Pressing EJECT inside the last 14 m before the lip gives "PERFECT TIMING!" and +2.5 m/s launch speed, with a "NOW!" cue when the window opens.
  - The automatic eject at the lip gets no bonus ("AUTO-EJECT! Press E earlier...").
- Long-jump post-landing wait cut from 3.0 to 2.4 s and the score hold from 3.2 to 2.9 s, so attempts are snappier.
- Remote and CPU flag labels are staggered in height, so clusters stay readable.
- **Live HUD label during flight** (`event.liveLabel(R)` → `getHudState().stunt.label`):
  - long jump: a running distance counter ("80.8 M", then "LANDED 147.2 M")
  - skipping: "SKIPS x5"
  - bowling: "PINS DOWN: 7"
  - darts: the segment hit
  - hoops: "SWOOSH!"
  - high jump: "CLEARED 29.3 M!" or "BONK!"

### Events
| Event | Status |
|---|---|
| **AIR MAIL** (long jump) | Autoplay lands 135–148 m. CPU spread raised to 85+55·skill±12 (top CPUs ~140); perfect play ~150. "TO BEAT" line kept. |
| **SKY SCRAPER** (high jump) | Bar is a dynamic body on pegs (BONK knocks it off). Autoplay aims at varied heights; runs scored e.g. 17.9 → 29.3 → 39.5 m. CPU heights are 14+24·skill±5. "OVER THE TOP!" plus confetti on a clear. |
| **STRIKE KING** (bowling) | Pins lighter (16 kg, restitution 0.45) so they scatter. Autoplay knocks 3–8 pins; strikes need a good line. Wide impact cam. |
| **BULLSEYE BLAST** (darts) | The dart now **sticks** (THUNK! plus a heavily damped slide). Calibrated autoplay spreads over singles, outer bull and bullseye. |
| **SLAM DUNK** (hoops) | Rim moved to s=88 m, y=9 m, r=4.5 m. The old shallow pass over a horizontal rim at 64 m was nearly impossible (about ±0.35 m vertical window); the flyer now descends into the rim at ~19°. Detection is a COM plane crossing inside the rim. Runs range from 1/3 to 3/3 dunks (incl. NOTHING BUT NET). |
| **STONE COLD SKIP** (water) | Skip retention depends on entry angle (`0.97 − 0.013·angle`; flatter entries keep more speed, "BUTTER SMOOTH!"), replacing the old fixed 6 skips. The carrier hands over 2 m above the water. Results 7–9 skips, about 870–1020 pts. Uses the existing `water` sound. |

Never hangs: the flight timeout (14 s) is kept, and a new "stuck" end fires when the ragdoll rests above the ground (tower top, backboard) for 1.5 s.

### Stadium (`src/world/stadium.js`, `buildShow`)
- **Distance boards:** 26 bright boards (20–260 M) on both sides of the field, angled toward the runway so the flight cam can read them.
- **Bunting:** pennant strings across the runway and along both field sides.
- **"LAUNCH ZONE" arch** with neon trim over the run-up just before the kicker.
- **Jumbotron** at the far end. It shows the stunt name/hint, then every attempt as player, result and title, and flashes on great scores.
- **Blimp:** a WRECKOPOLIS blimp circles the stadium.
- **Crowd:** about 3,000 instanced fans in random shirt and skin colours on the grandstand tiers. They bob via a vertex-shader hop (`gl_InstanceID`, zero CPU per frame, 2 draw calls). They jump harder after great attempts and pain moments.
- **API:** `st.show.cheer(k)` / `st.show.setScreen(lines)`. StuntMode calls these with optional chaining, so the fallback stadium still works.

## How to test
```
node build.mjs
node_modules\electron\dist\electron.exe . --quick=stunt --stunt=<longjump|highjump|bowling|darts|hoops|skipping> --autodrive --exitAfter=95 --timeout=115
#   logs: "[mode] stunt: launch angle=..", "touchdown s=..", "attempt N scored ..", "done", "over"
#   --flightLog prints COM s/y/velocity every 1/8 s of flight (carrier check)
# 2-instance parallel:
electron.exe . --instance=1 --host --autostart=8 --autoevent=stunt:longjump --autodrive --exitAfter=120 --timeout=140
electron.exe . --instance=2 --join=<ROOM from the host's "[net] ROOM xxxx" log line> --autodrive --exitAfter=120 --timeout=140
```

### Verified on the final build (08:45–08:50)
All 6 stunts ran end to end with `--autodrive` (3 attempts → done → over), with no console errors and 60 FPS average:

| Event | Attempt scores |
|---|---|
| Long jump | 141.3 / 139.3 / 141.1 m |
| High jump | 20.5 / 32.6 / 50.2 m |
| Bowling | 8 / 5 / 3 pins |
| Darts | 3 / BULLSEYE / OUTER BULL |
| Hoops | AIR BALL / SLAM DUNK / AIR BALL |
| Skipping | 958 / 917 / 1020 pts |

2-instance test (host + join by room code):
- Both peers played in parallel and saw each other's flags and leaderboard rows.
- The host accepted both humans' and the CPUs' results.
- Session ranked by score: P2 147.6 m beat P1 146.0 m on the results screen.

Use `--join=<ROOM>` rather than `--join=lan` when other agents are testing on the same LAN. `lan` joins the first room it finds; once it joined another agent's 13-player tournament, where the stunt event also loaded and merged correctly.

## Open issues / requests
- **UI (FLOW):**
  - A `ui:message` with style `'big'` sent during the countdown shows as a small top-right toast. Fine for the objective callout, but a dedicated "objective card" style would read better.
  - The HUD `stunt.label` (high jump "BAR 12.0 M") replaces the phase text for the whole event. Consider showing both.
  - Showing `stunt.canEject` with a 14 m "perfect" sub-window marker would help players. MODES could expose `stunt.perfectWindow: 14`; it is not yet in the HUD state.
- **AUDIO:** a dedicated `splash` one-shot would beat `water` for skips. Optional announcer voice lines could pair with the callout texts.
- **Ragdoll (my module):** the momentum bleed in free flight is worked around in stunts by the carrier. Crash ejections in races and derby still show it (the driver flies ~20% shorter than its velocity suggests). That is harmless there, but a root-cause fix in the joint/motor setup is worth a look later.
- Stunt run-up is ~9 s per attempt (tower → lip), so an event is ~75 s plus results.
- Flight cam has no collision during free flight, only after touchdown. It can pass through the hoop net (visual only).
- Flag labels from many players at similar distances still overlap a little, despite the height stagger.
