# FIX-TOUCH: touch controls and a phone-sized UI (branch `fix/touch`)

Product owner (2026-11-29): play on an iPhone Pro Max with touch, as a home-screen PWA, cross-playing with the exe.
FIX-WEB builds the browser/PWA target. This branch adds the **touch controls and the mobile-friendly UI**. The desktop
exe looks and behaves exactly as before: nothing touch-related appears unless the device is a phone/tablet or the player
actually touches a touch screen.

## Files
| File | What |
|---|---|
| `src/ui/touch.js` (new) | Detection, `<html>` state classes, iOS gesture guards, on-screen keyboard tracking, safe-area test override, background pause, portrait card, `touchKeyText()` |
| `src/ui/touchControls.js` (new) | Drive overlay (steer zone, pedals, NITRO/EJECT, HANDBRAKE, top buttons) and tilt steering (`tilt`) |
| `src/ui/touchStyles.js` (new) | All touch / phone CSS, scoped under `html.wk-touch` / `wk-compact` / `wk-touchdev` / `wk-kbd` / `wk-portrait` |
| `src/ui/touchtest.js` (new) | `--touchTest`: automated multi-touch test against the real UI |
| `src/core/input.js` | Touch source: `input.touch`, `touchHold()`, `touchTap()`, `touchClear()`, `usingTouch` |
| `src/ui/UI.js` | `.wk-safe` wrapper, overlay + BACK button, compact rem scale, key names in callouts/toasts |
| `src/ui/menu.js` | Select ◀/▶ halves, slider drag, iOS Enter key, scroll-to-focus on phones, row type classes `t-<type>` |
| `src/ui/screens.js` | Touch help table, touch options, results/podium tap-to-continue + RACE AGAIN, lobby chat SEND, layout hook classes |
| `src/ui/hud.js` | 2 lines in the stunt prompt: the key reads EJECT on touch |
| `electron/main.cjs` | `--touchSim` CDP phone emulation + `touch-sim` / `touch-cdp` / `touch-shot` IPC (test runs only) |

## When the touch UI appears (`src/ui/touch.js`)
- **`touchEnv.device`** is a phone or tablet: `(pointer: coarse)` and `(hover: none)`. It can be forced with `--touch=1` /
  `?touch=1` (same flag name as FIX-WEB) or `--touchSim`. A Windows laptop with a touch screen reports a fine pointer
  with hover, so it does not count as a device.
- **`touchEnv.active`** = `input.usingTouch`. It starts on for a device. Any touch turns it on. Keyboard (outside text
  fields) or gamepad use turns it off, the same way `usingPad` works.
- **`touchEnv.compact`** = (active or device) and the short screen side is 600 CSS px or less. This is the phone
  landscape layout.
- **`<html>` classes:**
  - `wk-touch` = active. FIX-WEB sets the same class name; this module is authoritative after init.
  - `wk-compact`, `wk-touchdev`
  - `wk-kbd` = on-screen keyboard open
  - `wk-portrait` = phone held upright, which shows a "turn your phone sideways" card
  - `wk-tb` = the BACK button is visible
  - `wk-rootinset` = the page already insets `#ui-root`
- **iOS hygiene** (while touch is on): no rubber-band or page scroll (only the menu columns and inputs scroll), no
  pinch or double-tap zoom (including `gesture*` events), no long-press callout or context menu, no text selection
  except in inputs, no tap highlight. On a device, the viewport meta becomes `width=device-width, initial-scale=1,
  maximum-scale=1, user-scalable=no, viewport-fit=cover` (without it Chromium mobile lays out 980 px wide; FIX-WEB's
  index.html has the same tag).
- **App to the background** (call, home swipe): held touches are dropped, and an offline event goes to the pause menu.

## Drive controls (landscape, two thumbs)
The layout sits inside the safe area. Sizes are CSS px × CONTROLS SIZE (S 0.85 / M 1 / L 1.15), so a button is the
same physical size on any screen.

| Where | Control | Behaviour |
|---|---|---|
| Left 42 % (from 20 % down) | **STEER zone** | The thumb lands anywhere and a slider centres under it. Full lock is ±62 px, with a 6 % dead zone, expo 1.25 and smoothing at 24/s. Past full lock the centre follows the thumb, so reversing reacts at once. The centre is clamped so full lock stays reachable near the zone edges. On release, the keyboard smoother returns the wheel to centre. |
| Bottom right | **GAS** (96×150) | Throttle 1. |
| Left of GAS | **BRAKE / REV** (90×112) | Brake 1 (reverse when stopped, as on the keyboard). |
| Above GAS | **NITRO** (80, round) | Nitro **plus throttle**: slide up from GAS and keep accelerating. A ring shows the tank %. It glows when full and lights up while boosting. |
| Above BRAKE | **HANDBRAKE** | Held. |
| Top right | **LOOK** (hold), **RESET**, **CAM**, **TABLE** (scoreboard toggle), **PAUSE** | One-shot buttons fire on touch-down. |

- **Sliding:** the right thumb can slide between GAS, NITRO, BRAKE and HANDBRAKE without lifting. A thumb that slides off
  into empty space keeps its last button.
- **Multi-touch:** steering, gas and nitro work at once. Each button also has an 8 px fat-finger margin.
- **Stunt events** (StuntMode):
  - NITRO becomes a big magenta **EJECT** button, which is the `nitro` action (= gas during runup/aim).
  - Hold = slow-mo aim with the ping-pong meter. Release = launch. Sliding GAS → EJECT therefore starts the aim while
    still accelerating.
  - The label follows the phase: `EJECT/HOLD`, `HOLD NOW!` (pulsing in the zone), `LET GO!/LAUNCH` during the held aim,
    `TAP!` during the automatic aim. In the air it shows `HOP!` plus hops left once FIX-STUNTFLOW's `canNudge/nudges`
    exist; a tap = the nudge.
  - In flight only STEER (body english), EJECT and PAUSE are shown. HANDBRAKE and LOOK are hidden in stunts.
- **Drive challenges** (FIX-DRIVESTUNTS, `hs.stunt.phase === 'drive'`) use the normal pedals. NITRO is hidden because
  `hs.nitro` is undefined.
- **Hidden:**
  - spectating (only PAUSE and TABLE stay, plus the HUD's own ◀ ▶, now 70×40 px)
  - after the local car finished a race
  - pause/menus (all touches are released)
- **Key names:** the stunt prompt and callouts say **EJECT** instead of CTRL ("HOLD EJECT!", "RELEASE EJECT TO LAUNCH!").
  "Press ESC" toasts read "TAP BACK".

### HUD relayout while touch is on (CSS only)
- The speedo moves to the bottom centre (13 rem), with the damage silhouette and health bar on its left.
- The nitro bar is hidden; the NITRO button shows the tank.
- The minimap sits under the top button row and shrinks for large controls.
- Tricks sit at 28.5 % from the bottom. The eject prompt is at 31 %, and the aim meter moved up (top 1 %) so the two
  don't overlap.
- In-game toasts go to the top centre. On a phone they go to a narrow strip on the left.
- On a phone, the standings ticker is hidden (TABLE shows the full board, compacted to fit 20 rows), the music slide-in
  is hidden in game, and callouts are slightly smaller.

### Tilt steering (OPTIONS → STEERING: TILT PHONE)
- **Source:** `deviceorientation` beta/gamma. Gravity in device coordinates is `(cosβ·sinγ, −sinβ, −cosβ·cosγ)` (alpha
  does not affect it). The wheel angle is `atan2(gx, −gy) + screen.orientation.angle`, where 0 = level in the current
  landscape and + = turned clockwise = right.
- **Full lock:** 32 / 24 / 17° (TILT SENSITIVITY low/normal/high), with a 1.5° dead zone.
- **No reading:** a phone lying flat gives no usable reading, so the last value is kept.
- **Calibration:** CALIBRATE TILT stores the current angle as straight ahead. The row shows the live angle.
- **Thumb override:** touching the steer zone still steers and overrides tilt. A small wheel shows the tilt.
- **iOS permission:** iOS (and Chromium 140) need `DeviceOrientationEvent.requestPermission()` inside a tap. It is asked
  when TILT is picked in OPTIONS, and again on the first touchend in the overlay after a restart (the wheel shows
  "TAP FOR TILT"). If permission is denied, a toast appears and steering goes back to TOUCH.
- Test pose used: a level landscape phone tilted back 30° is beta 0 / gamma −60; turned 10° clockwise it is
  beta 8.6 / gamma −59.6.

## Menus
- **Tapping a row** focuses and activates it. The row highlights on touchstart. The emulated hover after a tap is
  ignored, because iOS can swallow a click after a hover-driven change.
- **Rows:** at least 40 px tall, and the gaps between rows also hit a row, so the tap pitch is 44 px.
- **Select rows:** the value area is two big halves. Tapping the left half = ◀, the right half = ▶. Tapping the label
  = ▶ (or confirm, for KICK).
- **Toggles and sliders:** toggles flip on any tap. Sliders drag with a pointer (the bar doesn't jump away from the
  thumb).
- **BACK button** (top left, 88×40) on quickrace / cup / help / garage / multiplayer / lobby / options / pause /
  results / podium. It equals Esc: it goes through `input.touchTap('back')`, so every screen's own back logic applies
  (the lobby arms LEAVE first, cups/online ask twice). The title bar shifts right to make room. Keyboard-hint footers
  and the main-menu description are hidden.
- **Results / podium:** tapping anywhere continues ("TAP TO CONTINUE / TAP TO SKIP / TAP: NEXT EVENT"). An offline
  single event also gets a **↻ RACE AGAIN** button. The loading escape hatch reads "TAP HERE: BACK TO MENU".
- **Lobby chat:** a **SEND** button (tapping it keeps the keyboard up) and the keyboard's send key (iOS sends `key
  'Enter'` with `code ''`, which is handled in the chat and in every menu input). `enterkeyhint`, no autocorrect or
  auto-caps on names and codes. While the phone keyboard is open (`wk-kbd`, from `visualViewport`), the chat panel
  moves to the visible strip above the keyboard. The rem scale is frozen while a text field has focus. When the
  keyboard closes, iOS's page pan is undone (`scrollTo(0,0)`).
- **OPTIONS** (touch only; the desktop list is unchanged): STEERING (TOUCH SLIDER / TILT PHONE), TILT SENSITIVITY,
  CALIBRATE TILT, CONTROLS SIZE (S/M/L), CONTROLS OPACITY (25–100 %, default 80 %). On touch, the CONTROLS card and
  HOW TO PLAY show the touch controls.

### Phone layout (`wk-compact`, 932×430)
- **Root font size:** rem = 8 px × height/430 (6.5–10). At 430 px this is the same 8 px as the desktop floor, and
  smaller phones go below 8 px instead of overflowing.
- **Main menu:** a smaller logo with two columns of big buttons (WRECK CUP full width).
- **Setup screens:** the title bar is compacted, and menu columns scroll vertically when they don't fit (options,
  multiplayer, lobby).
- **Lobby:** menu, drivers and chat side by side.
- **Other screens:** the garage, results (20 rows), podium, pause (flex-centred, because the drop-in animation owns
  `transform`), help and loading are tightened.

### Safe areas
- HUD, menus, toasts and the overlay live in `.wk-safe`, which is inset by `env(safe-area-inset-*)` while touch is on
  (inset 0 otherwise, so the desktop is identical).
- Full-bleed backgrounds reach back under the notch and home bar: loading stripes, garage, dim, damage flash, confetti,
  news ticker, main-menu panel.
- Name tags stay in screen coordinates.
- If the page already insets `#ui-root` (FIX-WEB's `web/index.html` does), `wk-rootinset` turns the second inset off.
  This is verified in their web build.

## Input mapping (`src/core/input.js`)
- `input.touch = { steer, steerOn, throttle, brake, held:Set, taps:Set }`.
- `update()` adds `held` and `taps` to `actions`. A tap is latched for exactly one frame, so a sub-frame tap still
  gives `pressed()`.
- `getDriveInput()`:
  - throttle and brake are `max(keyboard, pad, touch)`
  - steer is the touch value while `steerOn` (the keyboard wins if keys are held)
  - `invertSteer` applies to touch and tilt too (useful if the tilt sign is wrong on a device)
- Actions used by the overlay: `nitro`, `handbrake`, `lookBack` (held); `reset`, `camera`, `pause`, `back` (taps). The
  stunt eject is just `held('nitro')`, so StuntMode needed no change.

## Tests
One electron instance at a time, always with `--timeout`. Test runs are muted, off-screen and unfocusable.
```
node build.mjs
# phone emulation (CDP: 932x430 CSS px, DPR 3, mobile, touch, coarse/no-hover; --safeArea = iPhone 16 Pro Max landscape insets)
npx electron . --touchSim --touchTest=scratch/touch --safeArea=0,59,21,59 --timeout=240      # "[touchtest] DONE fails=0"
#   --touchOnly=race,stunt,options,results,lobby   one section   --touchDebug   log what each tap hits
npx electron . --touchSim --touchStick --uiSweep --noAttract --sweepOut=scratch/sweep_phone --safeArea=0,59,21,59 --timeout=240
#   (--touchStick keeps the touch UI on although the sweep drives the menus with keys)
npx electron . --uiTest --timeout=130                                                        # desktop, "[uitest] DONE fails=0"
```
- **What `--touchSim` provides:** `--touchSim[=WxH@dpr]` attaches the DevTools protocol to an about:blank page first,
  then loads the game.
  - Real multi-touch through `Input.dispatchTouchEvent`. Its semantics are per point: touchStart adds the listed
    fingers, touchMove moves them, touchEnd lifts the listed ones, and an empty touchEnd lifts all.
  - Tilt through `DeviceOrientation.setDeviceOrientationOverride`.
  - Screenshots through `Page.captureScreenshot`.

`--touchTest` uses real taps, and checks each step:

| Step | What it checks |
|---|---|
| Menus | Main → QUICK RACE; EVENT ▶ and ◀ halves; OPPONENTS ◀ ×4; BACK button; LET'S WRECK |
| Driving | Gas + steer right, then a third thumb on NITRO (nitro + throttle + steer); steer past full lock; lift the steer thumb (wheel recentres, nitro stays); slide GAS → BRAKE; all up = no input left |
| Buttons | CAM, TABLE |
| Tilt | Level, 10° right, 10° left, calibrate, thumb overrides tilt |
| Pause | PAUSE → RESUME; PAUSE → BACK; PAUSE → QUIT TO MENU |
| Stunt (AIR MAIL) | EJECT label; hold GAS; slide onto EJECT in the zone = aim with timeScale 0.25 and throttle kept; release = launch; tap in the air |
| Options | CONTROLS SIZE ◀/▶ halves; CONTROLS OPACITY drag |
| Other screens | HOW TO PLAY, garage |
| Results / podium | Tap anywhere = continue |
| Lobby | MULTIPLAYER → HOST GAME → lobby; CHAT focuses the field; send with an iOS-style Enter and with SEND; first BACK only arms LEAVE, the second leaves |

### Results (final run on the merged branch)
- `--touchTest`: **fails=0**. Key log lines:

  | Check | Logged |
  |---|---|
  | Gas + steer | `throttle=1 steer=0.83` |
  | 3 thumbs | `nitro=true active=true` |
  | Full left | `-1.00` |
  | Steer thumb lifted | `-0.01` |
  | Slide GAS → BRAKE | `brake=1 throttle=0` |
  | TILT | `level 0.00, 10° right 0.35, 10° left -0.35`; calibrate → `0.00`; thumb wins → `1.00` |
  | Stunt | `slide GAS -> EJECT = hold: phase=aim timeScale=0.25 throttle=1`, then `release EJECT -> launch` (meter 46°) |

- `--uiTest` (desktop, no emulation): **fails=0**.
- Phone `--uiSweep` with touch kept on:
  - The remaining hits are rows below the fold of the scrolling phone menus (options, multiplayer, lobby; these are
    scroll containers, which the sweep doesn't know about) and name ellipses.
  - Fixed: the garage column (9 px), the 20-row scoreboard (12 px off the top), tricks and toasts vs callouts.
- Desktop screenshots (race HUD, quick race menu): identical to before, with no touch UI, BACK button or relayout.
- **Web build:** a trial merge of `fix/web` into this branch was clean (no conflicts). It was built with
  `node build.mjs --web`, served with `scripts/serve-web.mjs`, and driven with FIX-WEB's pure-browser
  `scripts/web-test/browser.cjs --emulate=iphone` (no Node):
  - tap QUICK RACE → quick race; tap LET'S WRECK → race with the overlay; tap PAUSE → pause.
  - With their `#ui-root` safe-area inset simulated at 59 px, `.wk-safe` drops to 0 (no double inset).
  - The trial branch was deleted afterwards.

### Screenshots (scratch/, git-ignored; regenerate with the commands above)
- `scratch/touch/NN_*.png`:

  | Shots | Screen |
  |---|---|
  | main, quickrace | menus |
  | race_countdown, race_drive_multitouch, race_table, race_tilt | race HUD |
  | pause | pause menu |
  | stunt_runup, stunt_aim, stunt_flight | stunt |
  | options, help, garage, results, podium, multiplayer | other screens |
  | lobby, lobby_keyboard | lobby |

- `scratch/sweep_phone2/*.png`: every screen and HUD state with worst-case text at 932×430.
- `scratch/web/w*.png`: the web build in pure-browser iPhone emulation.

## Notes for other agents / merge risks
- **FIX-WEB:**
  - Merge is clean (checked).
  - Recommendation: `web/index.html` can drop its `#ui-root { top/right/bottom/left: var(--sa-*) }` inset and keep
    `#ui-root` full-screen. `.wk-safe` (this branch) insets the UI and still lets the loading stripes and other
    backgrounds fill the notch strips, and name tags stay aligned. Their inset alone clips those to the safe area.
    Both combinations work (`wk-rootinset`).
  - Their `#wk-rotate` card is used if present (no duplicate). The `?touch=1` flag means the same in both.
- **hud.js** (FIX-STUNTFLOW / FIX-PERF3 also edit it): only two lines in `_stunt()` changed, the `const key = …` line
  and the `escapeHtml(prompt…)` in the `setHtml(this.stPrompt…)` line. Both are unchanged context in FIX-STUNTFLOW's
  diff, separated from its edits by at least one line. All other HUD changes are CSS in `touchStyles.js`.
- **screens.js:**
  - FIX-AIGHOST (CPU SKILL rows) and FIX-WEB edit nearby code. Changes here: new imports and the `TOUCH_CONTROLS`
    block after the fakeData import, HelpScreen, `wk-garage-info` / `wk-lobby-col` / `wk-lobby-drivers` classes,
    lobby chat HTML/handlers, results/podium hints, loading hatch text, and `...this.touchItems()` after the BLOOD MODE
    toggle line in Options.
  - `menu.index = N` on quickrace/cup is untouched.
- **electron/main.cjs:** `touchSim`/`touchTest` added to `TEST_FLAGS`, `loadFile` wrapped (`setupTouchSim` only with
  `--touchSim`), and three `ipcMain.handle` channels that do nothing without `--touchSim`.
- **StuntMode** (not touched): `_keyName()` still returns CTRL/A. The UI maps CTRL → EJECT while touch is on. If
  MODES ever wants it native: `this.ctx.input?.usingTouch ? 'EJECT' : …`.
- New settings keys (no DEFAULTS change needed; all read with fallbacks): `touchSteer` ('touch'|'tilt'), `tiltSens`,
  `tiltCalib`, `touchSize` ('s'|'m'|'l'), `touchAlpha`.

## Known issues / not done
- **Haptics:** none (iOS Safari has no `navigator.vibrate`).
- **Pedals are digital:** no pressure or position sensitivity.
- **HUD in the air:** the speedo and damage widget stay at the bottom centre even in stunt flight (the HUD's own logic
  hides the speedo after the runup).
- **Long names:** very long names in the lobby's 31 rem phone menu column ellipsize (same rule as desktop narrow
  columns).
- **Emulation gaps:** the iOS keyboard itself can't be emulated. `wk-kbd` was checked by forcing the class and a
  232 px visible strip. Real `visualViewport` behaviour (and whether iOS pans the page) needs the device.
- **Sweep and scroll containers:** `--uiSweep` reports scrolled-out menu rows on phones as "offscreen". They are
  reachable by scrolling and by keyboard/gamepad focus (`scrollIntoView` on phones).

## What to check on the real iPhone (in order)
1. **PWA from the home screen in landscape:**
   - Nothing sits under the Dynamic Island or the home bar.
   - Loading stripes fill the side strips.
   - No page bounce or zoom on swipes, double taps or pinches.
   - Long-press on a button shows no callout.
2. **Menus:**
   - Taps hit the row you aimed at.
   - The ◀/▶ halves feel right.
   - BACK works everywhere.
   - The OPTIONS column scrolls with a swipe.
3. **Steering:**
   - Is ±62 px to full lock right? If not, try CONTROLS SIZE (it scales the travel too) or change `STEER_RANGE` /
     `STEER_DEAD` / `STEER_EXPO` at the top of `touchControls.js`.
   - Gas + nitro + steer at once, and sliding GAS ↔ NITRO ↔ BRAKE.
4. **TILT:**
   - Pick TILT in OPTIONS. iOS asks for motion access; allow it.
   - Hold the phone like a wheel and CALIBRATE.
   - Turning clockwise must steer right. If it's reversed, INVERT STEERING fixes it; please report it so the sign can
     be fixed in `tilt._on`.
   - After an app restart the first tap re-asks ("TAP FOR TILT").
5. **Stunts:**
   - Hold GAS, slide onto EJECT near the ramp: slow-mo with the meter. Let go: launch. Tap in the air: hop (once
     FIX-STUNTFLOW is merged).
6. **Lobby chat:**
   - Tap CHAT. The keyboard opens and the chat panel moves above it.
   - The keyboard's send key and SEND both post.
   - After closing the keyboard the layout is back in place, not panned.
7. **Background:**
   - Swipe home mid-race and come back: offline goes to the pause menu, and no gas or nitro is stuck.
