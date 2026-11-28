# POLISH-FLOW: flow, UI and multiplayer QA

Owner: FLOW polish (branch `polish/flow`). Files touched: `src/ui/*`, `src/net/{SessionCore,mesh,Net}.js`, `src/game/{Game,debug}.js`,
`src/main.js`, `electron/main.cjs`. No files owned by the FEEL, ART or STUNTS agents were edited.

## New features

### WRECK CUP (single-player tournament)
- **Main menu → WRECK CUP** (first item). The setup screen has EVENTS (3–8), OPPONENTS, LAPS PER RACE, EVENT MIX and RESHUFFLE EVENTS.
  - A live playlist preview card shows exactly what will be played. It uses the session's own deterministic `makePlaylist` with the same seed, which is passed to `startTournament({seed})`.
- **`game.startCup(opts)`** runs `session.startOffline({aiCount})` + `session.startTournament({...})`, the same machinery as online.
  - `game.inCup` / `game.cup` expose the cup state.
- **Loading screen:** shows "WRECK CUP · EVENT n OF m" and the progress pips.
- **Results:** a CUP STANDINGS panel (top 8 plus you) and a "NEXT UP" event card. Results auto-advance after 12 s; ENTER skips. ESC asks twice before quitting the cup.
- **Last event:** results, then the podium. The podium title is the cup name with "CHAMPION: NAME". ENTER returns to the main menu.
- **Pause in a cup:**
  - RESTART EVENT replays the current event via `session.startEvent(def)`. Standings only change when an event finishes.
  - QUIT CUP asks twice.

### HOW TO PLAY
- Reachable from the main menu and from pause.
- Two panels: a controls table (action / keyboard / gamepad), and THE BASICS (nitro, damage, race, derby, stunts, cup).
- The data lives in `src/ui/data.js` (`CONTROLS`, `BASICS`).

### Loading tips
- Tips rotate every 4.5 s with a small animation.
- The first tip is specific to the event kind (`KIND_TIPS`). The rest come from a shuffled general pool rewritten to match the real mechanics: nitro sources, boost loosens grip, R/Y respawn, E/RB eject, handbrake drift, cup points.

### Lobby
- **Leader-only KICK row** for keyboard and gamepad: pick a driver with ◀ ▶, then press ENTER twice. Mouse click-twice on a row still works.
- **Clear status line:**
  - leader: "n/m READY · START WHENEVER YOU LIKE", or "SHARE THE ROOM CODE — OR START RIGHT AWAY"
  - follower: "WAITING FOR THE LEADER… (READY UP…)"
  - joiner arriving mid-tournament: "EVENT IN PROGRESS — YOU'RE IN FROM THE NEXT ONE"
- **Never stuck on an idle host:** if everyone except the leader is ready, the tournament auto-starts after 30 s. The lobby shows a countdown and the leader can still hit START. All ready → 5 s, as before. (`TIMING.othersReadyMs`, `state.autoStartKind`)

### Other UI additions
- **Spectator note:** late joiners see "JOINED MID-EVENT · YOU RACE FROM THE NEXT EVENT" above the SPECTATING bar.
- **Results, offline single event:** `R` / pad Y = RACE AGAIN.

## Fixes

### Robustness / multiplayer
- **Per-instance Chromium dirs (`electron/main.cjs`):** `userData` is now set before `ready`, and each `--instance` gets its own `sessionData` and disk cache. The GPU shader disk cache is disabled. This fixes "Unable to move the cache: Access is denied" and `persistent_cache` lock errors with several local instances. The main process also logs instead of crashing on uncaught exceptions and rejections.
- **WebRTC/trystero `NetworkError` rejections (`src/main.js`):**
  - Benign network rejections (NetworkError, OperationError, ICE, RTC, WebSocket, relay, signal) are `preventDefault()`ed and logged at most 3 times as warnings.
  - Other rejections are still logged as errors.
- **Game loop isolation (`Game.js`):** mode.fixedUpdate, physics, postPhysics, debris, session, mode update, audio, UI, debug and render are each wrapped separately with rate-limited logging. One throwing subsystem can no longer freeze the UI, the menus or the session.
- **Loading no longer looks like a crash (`mesh.js` / `Net.js` / `Game.js`):** `net.setBusy(ms)` sends a busy hint in the heartbeat before a level load (events and the lobby backdrop). Peers extend that peer's 5 s liveness timeout (max 30 s) until `setBusy(0)`.
  - Before this, a 5–6 s load on a busy PC produced "P2 left — AI takes the wheel / P2 is back" flaps and needless leader migrations.
  - `mesh.test.mjs` and `session.test.mjs` still pass.
  - Trade-off: a peer that really crashes *during* a load is detected after the grace window (10 s for events, 8 s for the lobby backdrop) instead of 5 s. The loading timeout is 20 s anyway.
- **Followers no longer start every first event about 5 s late.** `startTournament` publishes once from `setOptions`, and then the `startEvent` change was throttled by the 80 ms publish limit. The leader then started loading, which blocks the thread, so the new event only went out after the leader's load finished.
  - Fix: `session.flushNow()` is called in `Game.loadEvent` before the blocking load.
  - Measured with `mpscenarios.mjs loadsync`: lag went from 4.8 s to 0.00 s.
- **Offline pause freezes time:** session deadlines are wall-clock, so a long pause used to time out the race, skip the countdown, or let the HUD countdown run on. While paused offline, `Game.update` now pushes `deadline`, `endBy`, `loadBy`, `startAt` and `mode.startAt` back every frame. The countdown visibly freezes and resumes (uitest checks 3.21 → 3.21 after 4.5 s paused, then GO).
- **Second copy of the game (no `--instance`)** gets its own `copyN` userData slot through the single-instance lock and a pid file. It no longer shares the first copy's playerId (network identity) and caches, so two copies on one PC can play LAN together. Each slot keeps its own name and settings across runs.
- **Slow-mo reset:** every scene unload resets `loop.timeScale` and the audio slow-mo, so a stunt or crash-cam slow-mo can't leak into the next event or menu.
- **Playlist variety (`SessionCore.makePlaylist`):** when a kind's pool is used up (there is only one derby arena), the playlist prefers kinds that still have an unused track or stunt. 5-event cups and tournaments no longer play the Scrapbowl twice (0 of 300 seeds had a repeat, versus frequent repeats before). The first event is still always a race, and generation is still deterministic.
- **Offline returns go to the menu:** `session:lobby` offline goes to the main menu instead of an empty lobby screen. `returnToMenu` resets pause, audio pause, cup and any pending start.
- **Offline failed load:** if a mode fails to load offline, the event is finished as DNF after 1.5 s instead of sitting on the loading screen until the 8-minute hard limit.

### Menus / screens
- **F11** now updates and persists `settings.fullscreen`, so Options stays in sync. `applySettings` only sends a fullscreen IPC when the value changes, so volume sliders no longer spam it.
- **Multiplayer screen:** new REJOIN LAST GAME button. After joining from the LAN list, the game remembers the room **code** instead of the LAN `ip:port`, because the port changes per run.
- **Backing out of a pending host/join:** leaving the Multiplayer screen while a host or join is still pending now leaves that session. Before, a hidden session could keep running behind the main menu and later yank you into a race.
- **Menu focus:** if the focused item becomes hidden or disabled (for example, leadership changes in the lobby), focus moves to a usable item.
- **No double starts:** LET'S WRECK / SURPRISE ME / START THE CUP can't start twice (Enter + click, key repeat).
- **Gamepad:** the scoreboard moved from VIEW (which also cycled the camera) to holding the right-stick click. HOW TO PLAY shows the new binding.
- **Loading escape hatch** (after 8 s) is clickable and says LEAVE SESSION when online.
- **Duplicate leader toasts removed:** the session already announces "X is the host now". The UI only adds a small HUD "YOU ARE THE HOST ♛".
- **No callouts over results:** gameplay callouts from the event still running behind results, podium, loading or lobby (for example, the stunt "AIM! — UP / DOWN…" over the podium list) are dropped. Session notices are tagged `source:'session'` and always get through.
- **`ui:message` routing:** "mostly caps" callouts ("SKIP x3!") go to the big HUD text instead of stacking 12 toasts during a stone-skip.

### HUD
- **Long combo text:** consecutive repeats collapse to "NAME ×3". Only the last 5 groups are shown, with a leading "…". The text is clamped to 2 lines, so "DEMOLITION + DEMOLITION + …" can't overflow.

## Test tooling added
- `--quick=cup [--events=N --ai=N --laps=N]`: starts a WRECK CUP immediately.
- `--eventSecs=N`: the leader ends every event N s after GO. Flow testing only.
- `--autoflow`: confirms results and podium screens after about 4 s, through the real `screen.confirm()` path.
- `--uiMp=host|join`: drives the real menus (MAIN → MULTIPLAYER → HOST GAME, or wait for a LAN room → JOIN LAN GAME → lobby → READY + chat). It re-readies every time the lobby comes back, which tests the second tournament.
  - `--autokick=S` (host) kicks the first other driver through the lobby KICK row.
- `--shotScreen=podium:scratch/p.png,results:scratch/r.png`: takes a screenshot 1.5 s after a UI screen first opens.
- `--autoloop` (with `--host`): the leader restarts a tournament whenever the lobby comes back.
- `node src/net/test/mpscenarios.mjs ui|kills|stuntkill|kick|loadsync` is a log-driven multi-instance scenario harness: it spawns instances, kills and restarts them at log-detected moments, then prints per-instance summaries and errors. Logs go to `scratch/mp_<i>.txt`.
- `--uiTest` was extended. It now covers HOW TO PLAY, cup setup, garage Enter/Esc spam, help from pause, and checks that the garage car and paint reach the next race car. It also runs pause/resume/restart/quit in stunt and derby, and starts a cup then quits it (quit asks twice, and the session is cleared). It also checks that an offline pause freezes the countdown. It also checks that cup RESTART EVENT keeps the playlist, event index and seed. Result: **50 checks, fails=0**.

## Scenarios tested and results

| Scenario | Result |
|---|---|
| `--uiTest`: every menu path by keyboard, plus pause/options/help/resume/restart/quit in race, stunt and derby, results/podium → menu, garage → race car, cup start + quit, host → lobby → leave | PASS (fails=0) |
| Quick event on every track (downtown, suburbs, docks, boardwalk), derby (scrapbowl), every stunt (longjump, highjump, bowling, darts, hoops, skipping) with autodrive | PASS: 0 errors, 38–60 fps |
| WRECK CUP, real events (3 events: race, derby, stunt; autodrive): real times and AI results → standings → podium → main menu | PASS |
| WRECK CUP, fast flow (`--eventSecs`): race → results → derby → results → stunt → results → podium → menu | PASS |
| First boot with no settings file (fresh `--instance`) and a non-existent music folder | PASS: defaults, settings file written, no errors |
| MP UI path re-run after the busy-hint fix | PASS, with **zero** "left / is back" flaps across 2 tournaments (before: flaps during loads) |
| First-event load sync, leader vs follower (`mpscenarios.mjs loadsync`) | 0.00 s lag (before: 4.8 s) |
| Two plain copies of the game (no `--instance`) | Second copy runs as `copy2` with its own identity, no cache errors |
| MP UI path, 3 instances: host via menus, 2× JOIN LAN GAME, all READY + chat → auto tournament (5 mixed events) → results → podium → lobby → re-ready → second tournament starts and progresses | PASS |
| Leader killed in the lobby while everyone was ready | PASS: P2 took over within 5 s and auto-started |
| New leader killed during loading | PASS: P3 took over, countdown reached |
| Leader killed during countdown | PASS: P4 took over, GO happened |
| Non-leader restarted with the same `--instance` mid-race | PASS: rejoins, loads the running event, gets its slot back ("P2 is back") |
| Late join mid-event | PASS: spectator, then plays the next event |
| Leader killed on the results screen | PASS: next event loads on the new leader |
| Everyone but one leaves mid-event | PASS: the survivor becomes leader, owns all cars, event finishes, tournament continues |
| Leader killed mid-stunt (3 instances) | PASS: new leader, stunt results reached |
| Kick via the lobby KICK row (keyboard path) | PASS: kicked client sees "You were kicked by the host." and lands on the main menu |
| `node src/net/test/session.test.mjs` and `mesh.test.mjs` | all tests passed |
| 1280×720 / 1600×900 / 1920×1080 screenshots (main, cup, help, lobby, results + standings, HUD race and stunt) | Layouts fit, no overlaps |

## Open issues / requests to other agents

- **FEEL (DerbyMode / vehicle damage):** in a real cup derby (scrapbowl, 6 cars, seed 748772456), AI cars were eliminated at **0.63 s** ("out (ejected)") and **1.95 s** ("out (wrecked)") after GO. That looks like spawn-ring head-on hits at GO doing lethal damage, or an ejection threshold that is too low at start. Suggestion: a 2–3 s spawn grace (no damage/ejection) in DerbyMode after `onGo`.
- **FEEL + ART (DerbyMode spawns / scrapbowl props):** a derby countdown screenshot showed the local car spawned inside prop clutter (tire stacks, barrels, crates). "DEMOLITION 20 × 1" scored and wrecks were already smoking *before GO*. This is probably the same root cause as the early eliminations: spawn slots overlap props or each other. Clear a radius around derby spawn slots and/or make cars ghost until GO.
- **FEEL (Mode.js):** `mode.start()` is called twice per event: once by `Game.loadEvent` (pending or `event.startAt`) and once by `session:start-event`. It's harmless (same startAt), just a double log line.
- **NET (`_finishEvent`), minor:** when an event is cut short, a *reported* DNF ranks above *missing* results. This only happens with the `--eventSecs` test flag, because modes report every owned car at the end in normal play.
- **WebRTC:** `rtc room error handshake-failed / peer-connect-failed` warnings appear when instances share one machine and the internet path races LAN. They're harmless (LAN route wins) and logged as warnings.
- Not done: gamepad text entry for chat and room codes (keyboard only). Join by LAN list or "rejoin last room" works on a pad.
