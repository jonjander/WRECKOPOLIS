# UI + Camera handoff (src/ui/*, src/camera/*, assets/fonts/*)

## What's built

### Look
Inspired by THPS2/3 and late-90s arcade racers. Fonts are Bungee (titles), Teko (numbers/condensed) and Russo One (body), all OFL; license files are in `assets/fonts/`. The style: skewed translucent colored panels, chunky ink drop-shadows, halftone dots, and vivid yellow/red/cyan/magenta. There are no dark curtains over gameplay.

Each boot picks one of 5 panel palettes plus an accent color ("pseudo-generated" feel). The yellow/red highlight language stays fixed. All sizes are in `rem`, and the root font-size scales with the window (16 px at 1080p).

### Screens: `ui.show(name, data)`
| screen | notes |
|---|---|
| `main` | First boot plays a TV intro: logo slam, flash, an "ON AIR / WRECK-TV PRESENTS" lower third, and the menu staggers in. Animated chrome logo with wobble and shine, plus a random tagline each boot. Menu: QUICK RACE, STUNT SHOW, MULTIPLAYER, GARAGE, OPTIONS, QUIT, with a description line for the focused item. Also: a WRECK-TV "LIVE" bug showing the director shot label and featured driver, a TV lower-third driver card on each director cut, a now-playing chip, and a scrolling "WRECK NEWS" ticker. The attract race plays behind. Camera `frameBias` keeps the action on the right third. |
| `quickrace` / `stunts` | One compact setup screen. Rows: EVENT (Race/Derby/Stunt), TRACK (circuits or arenas), STUNT, LAPS, OPPONENTS. Buttons: LET'S WRECK!, SURPRISE ME (randomizes, then auto-starts), BACK. A preview card sits on the right. Offline it calls `game.quickRace({kind,trackId,laps,aiCount,stuntId,name})`. With `{online:true}` (from the lobby) it calls `session.startEvent(def)` (leader only). Stunts come from `EVENT_TYPES` entries `{kind:'stunt', stuntId}`; if there are none it falls back to the local list (AIR MAIL, SKY SCRAPER, STRIKE KING, BULLSEYE BLAST, SLAM DUNK, STONE COLD SKIP). |
| `garage` | Car select, paint (select row plus a clickable swatch grid), name input, stat bars and spec line. The 3D turntable is its own `WebGLRenderer` with RoomEnvironment PMREM (glossy paint); drag to spin; it is disposed on leave. Saves `settings.carId/carColor/playerName` and calls `session.setLocalPlayer?.()` when a session exists. |
| `multiplayer` | HOST GAME (`await game.hostGame()` → lobby). LAN GAME selector plus clickable LAN room list, auto-refreshed every 1 s from `net.getLanRooms()`. Join by room code or by IP:port (`await game.joinGame(code)` → `{ok,error}`). Errors appear as toasts. A status line shows bus `net:status`. |
| `lobby` | Big room code (click it or COPY ROOM CODE to copy via `electron.clipboard`). Player list: color chip, leader crown, car, ping and connection type, READY/WAIT, CPU entries, struck-through disconnected entries. READY toggle. Leader-only: START TOURNAMENT, QUICK EVENT, EVENTS, CPU FILL, LAPS, EVENT MIX. Also GARAGE, CHAT (T), LEAVE (Esc focuses LEAVE, a second Esc leaves). Shows an auto-start countdown if the session exposes one. Without a session (menuShot) it shows fake players. |
| `loading` | Opaque, bright animated yellow hazard stripes, a magenta band, event kind badge, event/track name, sub-line, tournament pips, a progress stripe, a humorous pro tip and a spinning tire. After 8 s an escape hatch appears (Esc → menu / leave session). |
| `results` | Animated rows: rank, chip, name + car, time or score, +pts, total. Enter: offline → `game.returnToMenu()`, or podium after the last tournament event; online leader → `session.returnToLobby()`. Shows "NEXT UP IN n" if the session exposes a deadline. Online, Esc twice leaves the session. Without data it shows fake results. |
| `podium` | 2-1-3 blocks drop in, with confetti, places 4–10 list, and a quip for the local player. |
| `pause` | RESUME, OPTIONS, RESTART (offline; re-runs the last quick race), QUIT TO MENU (online: LEAVE SESSION). Uses `game.setPaused`. Esc/P resumes. |
| `options` | Master/SFX/music/engine volume sliders, quality, fullscreen, camera mode, gore, show FPS, invert steering, and a controls card. Writes `settings.*` + `game.applySettings()`. Returns to wherever it was opened from (main or pause). |
| `hud`, `none` | See below. `ui.wantsGameInput` is true only for these two. |

Shared behavior on every screen:
- Navigation by keyboard, gamepad and mouse: `up/down/menuLeft/menuRight/confirm/back`, with hold-to-repeat, hover-to-focus and click.
- Focus memory on main, options and multiplayer.
- Input is swallowed on the frame a screen opens.
- UI sounds through `audio.play('ui_move'|'ui_select'|'ui_back')`.
- No screen traps the user: every screen has Esc/back, and errors appear as toasts. If a screen fails to build, the UI falls back to main.

### HUD (`hud.js`)
Polled every frame from `game.mode.getHudState()`, read defensively. All DOM is built once; updates are diffed (text, class or style only when the value changes); the canvases redraw only when their values change, and the minimap redraws at 30 Hz.
- **Top-left column:** big position ("3RD /12", pops on change); lap tag (pulses red on the final lap); TIME/LAST/BEST and a CARNAGE score (race, when `score > 0`); live standings ticker (top 3 plus a window around you, with gaps, FIN, WRECK and DC states).
- **Dials and bars:** analog speedometer canvas (speed needle, tach band with redline, digital km/h, gear badge); segmented nitro bar (blinks when full, shakes and turns orange while active); top-down damage silhouette (front/rear/left/right zones going green→red) plus health bar.
- **Minimap:** heading-up, centered on the local car. It uses `hs.minimap`, or falls back to `mode.track.path.samples` + `mode.cars`.
- **Countdown:** "GET READY… 3, 2, 1, WRECK 'EM!" with a starburst, plays `countdown`/`go` sounds. Red screen-edge flash on local `car:damage`; `ui:message` routing: ALL-CAPS gameplay callouts → big HUD text, sentence-case notices (joins/leaves) → toasts.
- **Big messages:** WRONG WAY, FINAL LAP, NEW BEST LAP, FINISHED, WRECKED, plus `ui:message` and `hs.message`. DNF timer.
- **Trick text (THPS style):** stacked names, points × multiplier, then a total pop. Driven by `score:trick` / `score:combo-end` / `hs.combo`.
- **Spectator:** TV bug with the shot label, plus a "SPECTATING name ◀ ▶" bar (left/right or click to switch). The minimap re-centers on, and the standings highlight, the spectated car.
- **Derby and stunt:** derby panel (ALIVE / TIME / POINTS). Stunt panel (name, attempt pips, phase, last/best, leaderboard), aim meter during `phase==='aim'` and score popups.
- **Overlays:**
  - Tab scoreboard (gap, ping, tournament points).
  - FPS counter (any screen), only when `settings.showFps` is on.
  - Toasts (top-right).
  - THPS-style music slide-in "♪ Artist – Title" on `audio:track`.

### Cameras (`src/camera/`)
- **`CameraRig` player cams:** chase near/far, hood, bumper.
  - Spring-damper follow plus yaw lag; speed-based distance and FOV; look-ahead; nitro FOV kick; airborne pull-back.
  - Wall/ground collision via static-only rays; smooth-noise shake (bus `camera:shake`).
  - `cycleMode` persists `settings.cameraMode`.
- **`Director`**, the TV-style spectator used for attract, `--spectate` and spectating players:
  - Scores cars every 0.5 s (leader, battles, airborne, low health, recent hits).
  - Cuts every 4–8 s or on events (wrecks, explosions, ejected ragdolls).
  - Shots: crane intro, chase, low chase, heli orbit, trackside TV towers, tracking, fly-by, bumper/in-car.
  - Slow-mo (0.33× for about 1.2 s, real-time timer, always restored) only while spectating, and never while the local player drives online.
- **Read-only fields:** `rig.spectator`, `spectateTarget`, `shotLabel`, `shotSerial`, `modeName`, `slowmo`, `frameBias`.
- **Bus out:** `camera:mode`, `camera:shot`.

## How to test
```
node build.mjs
# every menu screen (fake data where needed):
node_modules\electron\dist\electron.exe . --menuShot=main|quickrace|stunts|garage|multiplayer|lobby|loading|results|podium|pause|options --shot=scratch/x.png --shotAt=3.5 --exitAfter=4.5 --timeout=40
# fully populated HUD (fake state on the real downtown track):
node_modules\electron\dist\electron.exe . --dev=ui --hud=race|derby|stunt|spectate|board --shot=scratch/h.png --shotAt=3 --exitAfter=4
# live HUD with the stub mode / spectator director:
node_modules\electron\dist\electron.exe . --quick=race --autodrive --shots=2,6 --shotPrefix=scratch/r --exitAfter=7
node_modules\electron\dist\electron.exe . --quick=race --spectate --shots=4,8 --shotPrefix=scratch/s --exitAfter=9
# scripted menu smoke test (synthetic keys through every screen, pause/options/resume/restart/quit, results, podium, host->lobby->leave):
node_modules\electron\dist\electron.exe . --uiTest --timeout=90      # prints "[uitest] DONE fails=0", exit code 0
# text-fit / overflow sweep (worst-case names, 20-player lobby/results, every tip/card/HUD state; screenshots + DOM overflow log):
node_modules\electron\dist\electron.exe . --uiSweep --noAttract --width=1280 --height=720 --timeout=160   # "[sweep] DONE issues=0"
```
See `FIX-UITEXT.md` for what the sweep checks.
Camera-only test flags: `--camDebug` (logs cuts and slow-mo), `--camShot=<chase|lowchase|heli|trackside|tracking|flyby|bumper|hood>`, `--camTestEvents` (fake explosion/ejection every 7 s), `--camMode=0..3`.

## Integration check (done)
Merged `main` + every `mod/*` branch in a throwaway detached worktree and ran `--uiTest` (fails=0, including host → real lobby → leave), `--quick=race|derby|stunt --autodrive`, `--host` and `--menuShot=main` against the real NET/MODES/VEHICLE/CARS/WORLD/AUDIO/FX code. HUD, stunt panel, aim gauge, derby panel, minimap, music toasts, lobby and director all work with the real contracts and produce no console errors. The UI is aligned with the real Session API: `deadline`/`secondsLeft()`, `advance()`, `setOptions({allowedKinds, aiCount, laps, tournamentLength})`, `peerStats()`, `kick()`, `sendChat()`, `session:podium`. MODES already plays the countdown/go beeps and flashes the lap/wreck/stunt-score callouts, so the UI doesn't duplicate them.

## Integration notes for LEAD (Game.js)
1. **UI constructor:** it calls `game.cameraRig.attachGame(game)`, which gives the rig `game.loop` (slow-mo), `game.ctx.physics` (collision rays), session and audio. Nothing else is required; adding the same call in `Game.init` is harmless.
2. **Drive input while a menu is open:** `Mode.applyLocalInput` reads `input.getDriveInput()` even while a menu is open. Online, the pause menu does not pause the sim, so arrow keys used for menu navigation also steer the car. Please zero drive input when `!game.ui.wantsGameInput` (in Mode, or by having Game skip `applyLocalInput`).
3. **Paused online:** `game.setPaused(true)` is ignored online (correct). The UI keeps showing the pause menu over the live race.
4. **Restart:** RESTART re-runs `ui.lastQuick` (set whenever the UI starts a quick race). Debug `--quick` runs fall back to `session.state.event.def`.
5. **Podium:** the UI listens to `session:podium` (and `state.phase === 'podium'`) and shows the podium itself. Game doesn't need to call it.
6. **Results flow:**
   - Offline single event: Enter → `game.returnToMenu()`.
   - Tournament, or online leader: Enter → `session.advance()` (skips the wait).
   - Online non-leader: waits for the session, showing a "NEXT EVENT/PODIUM/LOBBY IN n" countdown from `state.deadline`.
   - Online, Esc twice → `game.leaveSession()`.
7. **`--host` debug path:** it shows the lobby without starting the attract scene. When no scene is running, the UI shows a bright synthwave fallback backdrop (never a black screen). In normal play, `session:lobby` → `startAttract()` provides the backdrop.
8. **`settings.invertSteer`:** set by Options, but nothing applies it yet (`input.js` is LEAD's file).
9. **Escape hatch on loading:** after 8 s on the loading screen, Esc returns to the menu (offline) or leaves the session (online).

## Requests to other modules
- **NET:** none blocking. The UI uses `state.deadline`, `state.autoStartAt`, `secondsLeft()`, `advance()`, `setOptions()`, `peerStats()`, `kick()`, `sendChat()`/`net:chat`, `session:podium`, `session:leader-changed`. The leader kicks a player by clicking their lobby row twice.
- **MODES:** none blocking. `combo.name` is split on " + " for the stacked trick list. `mode.standings()` returning `[{car}]` feeds the director and the menu lower-third position; `AttractMode` could expose it too.
- **AUDIO:** `audio.music.nowPlaying` (string) feeds the main-menu chip; `audio:track {title}` ("Artist - Title") feeds the slide-in. UI one-shots used: `ui_move`, `ui_select`, `ui_back`, `finish`, `score`, `crowd_cheer`.
- **WORLD:** only STATIC-group colliders block the camera, so buildings and walls must be static.
- **CARS:** the garage uses `createCarModel(spec,{color})`, `model.setColor`, `model.dispose`. The camera ragdoll cam reads `ragdoll.position`/`velocity`/`getPosition()`.

## Known issues
- The ragdoll follow-cam (director) is only tested with a fake ballistic object; MODES' own stunt/ejection cams take over via `setOverride` in real play.
- Hood and bumper cam offsets come from `spec.dims` and may need tuning against the real models.
- `src/ui/uitest.js` drives the UI with synthetic key events; it is only active with `--uiTest`.
