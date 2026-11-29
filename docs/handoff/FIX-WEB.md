# FIX-WEB: the game as a PWA on the iPhone, cross-play with the exe

Product owner (2026-11-29): *"Jag vill att du gör så att jag kan spela spelet på min iPhone Pro Max med touch genom att
spara den som en PWA-app på hemskärmen. Detta ska inte påverka exe-versionen utan de ska vara kompatibla och kunna spela
tillsammans."* = play on the iPhone Pro Max with touch, saved as a PWA on the home screen; the exe must not be affected,
and the two must be compatible and play together.

Branch `fix/web`. This branch is the **web platform** part (build, shims, PWA, networking, cross-play determinism,
mobile perf defaults, release, local server). The **touch controls / mobile HUD** are FIX-TOUCH's (parallel branch).

**Status: done and tested** (emulated iPhone in a pure-browser Chromium; see "Evidence"). Not testable here: real Safari
on a real iPhone (list under "Safari / device risks").

## What the owner must do to get it on the iPhone (Swedish guide: `release/web/LAS_MIG_WEBB.txt`)
1. Build a release as usual: `powershell -ExecutionPolicy Bypass -File scripts\release.ps1`. It now also writes
   `release\web\` and `release\Wreckopolis-web.zip` (same commit, same build number as the exe).
2. Host the folder over **HTTPS** (required: WebCrypto for internet multiplayer, service worker for offline start).
   Nothing has been published and no accounts were created. Options (all free, all relative paths so a sub-folder works):
   - **Netlify Drop** (simplest): https://app.netlify.com/drop, drag the `release\web` folder in. URL `https://<name>.netlify.app`.
   - **Cloudflare Pages**: Workers & Pages, then Create, Pages, Upload assets, drag the folder or the zip (max 25 MB per file; tracks are 2-4 MB).
   - **GitHub Pages**: push the folder's files to a repo, then Settings, Pages. URL `https://<user>.github.io/<repo>/`.
   `_headers` (Netlify/Cloudflare cache rules) and `.nojekyll` (GitHub Pages) are included.
3. On the iPhone: open the URL in **Safari**, tap **Dela**, then **Lägg till på hemskärmen**, then **Lägg till**. Start WRECKOPOLIS from the
   icon (fullscreen, no address bar), hold the phone in landscape. First start downloads ~7 MB; after that it starts
   instantly, also offline (music streams and needs a connection; offline the built-in punk radio plays).
4. New release: upload the new folder to the **same URL**. Phones pick it up in the background and reload into it from
   the menu ("NY VERSION - startar om…"), rejoining the room if they were in one.
5. Play together: one player HOST GAME, the others type the 5-letter room code (ROOM CODE, then JOIN BY CODE). Works both
   ways (PC hosts / phone hosts). The phone is never in the PC's LAN list (browsers can't do LAN discovery).

## Architecture

| Piece | File | What |
|---|---|---|
| Build target | `build.mjs --web` → `scripts/web/build-web.mjs` | Same `src/main.js` bundle with `__WEB__=true`, `__WEB_BUILD__=<build>`, every Node/Electron builtin aliased to `src/platform/node-shim.js`, target `safari15`. Writes the static site (below). The default `node build.mjs` (exe) path is textually unchanged. |
| Page | `web/index.html` (template) | iOS meta tags (`apple-mobile-web-app-capable`, `black-translucent` status bar, title), `viewport-fit=cover`, no user scaling, manifest + apple-touch-icon + iPhone Pro Max launch images, touch hygiene CSS, safe-area CSS vars, portrait "turn your phone" overlay. |
| Service worker | `web/sw.js` (template) | Versioned app-shell cache `wreck-shell-<build>-<hash>` (game.js, index, fonts, icons, manifest). Cache-first; navigations (any `?query`) get the cached page. **music/ is never cached** (streamed with Range requests). New release: installs in the background and waits; the page applies it at a safe moment (`skip-waiting` message) then reloads. One script bundle, so a running session never needs a file from another version. |
| Manifest | generated | `name/short_name WRECKOPOLIS`, `display: fullscreen` (+ `display_override` standalone), `orientation: landscape`, theme `#c0102a`, background `#000`, icons 192/512/maskable 512/180. |
| Icons | generated from `assets/icon.png` by `scripts/lib/png.mjs` (pure-Node PNG codec + resampler) | apple-touch-icon 180×180 (badge on an opaque sunny-sky gradient: iOS paints transparency black), 192, 512, maskable 512, favicon 32, launch images 932×430 / 956×440 @3x (both orientations). |
| Runtime glue | `src/platform/web.js` | `initWebPlatform()` before the game: `<html>` classes, iOS pinch/double-tap/long-press blocking, `requestIdleCallback` polyfill, `navigator.storage.persist()`, `navigator.audioSession.type='playback'`, SW registration + update detection, soundtrack playlist. `attachWebGame(game)` after init: audio unlock on `touchend/click` (and after iOS interruptions) incl. a music track the autoplay policy refused, suspend audio in the background, bye on `pagehide` (iOS never fires `beforeunload`), screen wake lock during events/online, adaptive quality, reload on WebGL context restore (rejoins the room). |
| Platform flags | `src/core/env.js` | `IS_WEB` (compile-time), `WEB_BUILD`, `platform = {isWeb, isElectron, isTouch, isIOS, isAndroid, isMobile, isStandalone, isSafari}` (test overrides `?touch=1 ?mobile=1 ?standalone=1`), `canFullscreen()`, `setFullscreen(on)`; `quitApp` is a logged no-op on the web. |
| Settings | `src/core/settings.js` | Web: `localStorage['wreckopolis.settings(.<instance>)']`. Phones default to `quality: 'medium'`. Exe path unchanged. |
| Music | `src/audio/music.js` (3 tiny `isWeb` branches) | `scan()` returns `env.musicList` (from `music/playlist.json`, filtered by `canPlayType`), `src` is the URL, titles URL-decoded. Empty/failed playlist: the procedural radio, as before. |
| Networking | `src/net/Net.js` (5 lines) | Web: no UDP transport (`lanStatus 'off'`, hidden from the status text), WebRTC (trystero/nostr) only, join timeout 20 s, clear "Direct IP needs the PC version" error. The exe already joins the same trystero room (`wreckopolis-<CODE>-<PROTOCOL>`) for every host/join/LAN/direct room, so exe↔web needs no protocol change (`PROTOCOL_VERSION` unchanged). |
| Updater | `src/update/Updater.js` (`_initWeb`, `_restartWeb`) | No P2P self-update on the web. The agent runs with a passive backend: advertises `{b: build, h: 0, s: false, e: 'web'}`, so lobby rows show OLD/NEW both ways, an exe never tries to download from a browser (nothing servable) and a browser never downloads exe files (Electron mismatch). A peer with a newer build makes the browser check its website for a new version (`sw.check()`). An installed new version uses the exe's restart policy (menus/lobby/results only, never mid-event or while typing) and rejoins (`?updRejoin=<code>`, stripped from the URL afterwards). |
| UI (web only) | `src/ui/screens.js` | Main menu: no QUIT. Multiplayer: no LAN list / JOIN LAN / DIRECT IP (room code only), card explains the code works with the PC version. Options: FULLSCREEN hidden where the Fullscreen API is missing (iPhone). Phones: default 5 CPU cars (quick race, cup, shuffle list ≤ 9). |
| Renderer | `src/render/renderer.js` | Phones: pixel ratio low 1.0 / medium ≤ 1.5 / high ≤ 2 (never the full 3× backing store). No float colour buffers (`EXT_color_buffer_float` / `half_float`) → post-processing off instead of a black screen. |
| Determinism fix | `src/blood/walkers.js` | See audit. |
| Debug | `src/game/debug.js`, `src/game/Game.js` | `--seed=N` for `--quick` events, `--detDump[=file]` fingerprint, browser screenshots via the test driver. All flags also work as URL query parameters (`?quick=race&autodrive&exitAfter=8`). |

**For FIX-TOUCH** (what this branch exposes): `import { platform, IS_WEB } from '../core/env.js'` (`platform.isTouch`,
`isMobile`, `isIOS`, `isStandalone`; `?touch=1` forces touch for desktop tests), `<html>` classes `wk-web wk-touch wk-mobile
wk-ios wk-standalone`, safe-area CSS vars `--sa-t --sa-r --sa-b --sa-l`. Canvas and `#ui-root` are full-bleed in the web
build (lead decision after the fix/touch merge: full-screen backgrounds such as the loading screen must fill the strips
beside the Dynamic Island); FIX-TOUCH's `.wk-safe` wrapper (src/ui/UI.js) insets the HUD, menus and toasts. The canvas
has `touch-action: none`; `html` has `touch-action: manipulation` (no double-tap zoom). Inputs keep text selection.
Audio unlock is handled here (any `touchend` on the page). The ROOM CODE `<input>` (menu.js) is a normal input, so the
iOS keyboard appears when it's focused by a tap.

## Build / serve / test commands
```
node build.mjs --web [--prod] [--out=dist-web] [--build=N] [--musicDir=music] [--noMusic]   # static site (dist-web/ is git-ignored)
node scripts/serve-web.mjs [--dir=dist-web] [--port=8080] [--lan] [--log]                    # http://localhost (secure context)
node scripts/serve-web.mjs --https [--port=8443]          # self-signed cert for every LAN IP (scratch/web-cert/), LAN browser tests only
node scripts/lib/zip.mjs <folder> <out.zip>               # forward-slash zip (release.ps1 uses it for the web zip)

# pure-browser test launcher: Electron window with NO Node access (nodeIntegration off, contextIsolation, sandbox),
# off-screen, unfocusable, muted, own storage per --instance, browser-like autoplay policy, CDP iPhone emulation
npx electron scripts/web-test/browser.cjs --url="http://localhost:8080/?quick=race&autodrive&shot=scratch/a.png&shotAt=8&exitAfter=12" --emulate=iphone --exitOn="exitAfter reached" --timeout=60

node scripts/web-test/crossplay.mjs exe-hosts | web-hosts  # exe <-> browser race over WebRTC, both directions (~2.5 min each)
node scripts/web-test/determinism.mjs [--web] [--tracks=downtown,derby:skydeck,stunt:skijump,...] # quality/platform-independent gameplay sets (2 instances at a time)
node scripts/web-test/offline.mjs                           # SW: precache, offline start with the server down, release update
node src/net/test/webrelay.test.mjs                         # rtc-only browser peer: relay routing when a WebRTC link fails
```
`release.ps1`: after electron-builder (build-info stamped) → `node build.mjs --web --prod --out=release/web --build=$build
--musicDir=music` → `node scripts/lib/zip.mjs release/web release/Wreckopolis-web.zip`. (PowerShell 5.1's
`Compress-Archive` writes backslash paths into zips, which web hosts can misread: hence the Node zip writer.)

## Evidence (this PC, 2026-11-29; logs/screenshots in `scratch/`, git-ignored)

**Cross-play, exe ↔ browser (iPhone emulation 932×430 @3, Safari UA, touch), WebRTC via nostr relays**, race on downtown,
host + joiner + 3 CPU cars, `--netStats` every 2 s during `phase=running`:

| Direction | Host windows ok | Joiner windows ok | Status lines | Screenshots |
|---|---|---|---|---|
| exe hosts → web joins | 20/20 (`humans: WebJoiner=ok … drawn100%`) | 20/20 (`ExeHost=ok`) | exe `LAN ✓ · internet ✓`, web `Room KFDRQ · 2 players · internet ✓` | each side shows the other car + nametag |
| web hosts → exe joins | 20/20 (`ExeJoiner=ok`) | 20/20 (`WebHost=ok`) | web `Hosting room EWJDK · 2 players · internet ✓` | each side shows the other car + nametag |

Typical line (web joiner): `peers=1 cars=5 remoteCars=4 visible=4 stale=0 frozen=0 … delay=121ms … clock=synced(-3ms)
phase=running humans: ExeHost=ok(age62,lag175,err2.0m,drawn100%…)`. Re-run on the final merged tree: see "Final run" below.
Mixed builds (`--updTest --fakeBuild`): the exe lobby lists the phone as `WEBPHONE · 4MS · RTC · NEW`; logs on both sides
`peer … runs build …(electron web)` / `(electron 45.5.0)`; nothing is offered or downloaded. Leader migration exe → web
(exe quit in the lobby): the web client became host ("You are the host now").

**Relay routing (rtc-only browser peer)**, `node src/net/test/webrelay.test.mjs` (mesh simulator, 3 % loss): web↔exe B WebRTC
link fails → relayed through exe A both ways, 40/40 reliable messages each way, direct again after heal; web↔host link
fails → web reaches the host through exe B (40/40 both ways); link fails mid-session → no `peer-left`. A real 3-instance run
was not done (max 2 game instances on this PC); the relay code is transport-agnostic and already covered by `mesh.test.mjs`.

**Determinism audit**, `node scripts/web-test/determinism.mjs --web`, seed 4242, fingerprints of props (index, kind,
position), crowd roster (ids + schedules), crossings, track path, stunt layout:

| Event | exe low | exe high | browser on a phone (medium) |
|---|---|---|---|
| downtown | props 1195, roster 376 | identical | identical |
| suburbs | 1909 / 384 | identical | identical |
| docks | 973 / 298 | identical | identical |
| boardwalk | 932 / 331 | identical | identical |
| scrapbowl (derby) | 301 props | identical | identical |
| parkinglot, figure8, skydeck (FIX-DERBY2 arenas, from main) | 190 / 45 / 69 props | identical | identical |
| pinecrest, amberwood (forest, from main) | 1382 / 420, 1462 / 398 | identical | identical |
| stunt longjump, skijump, curling | layout hash | identical | identical |

Before the fix the same test FAILED on downtown: roster **186 (low) vs 376 (high)** individuals.
Online, the cross-play test also compares the full fingerprint (incl. the replicated player/AI list) of host and joiner.

**Service worker**, `node scripts/web-test/offline.mjs`: first visit caches 12 shell entries in `wreck-shell-1001-…` (page
controlled); with the **server stopped** the second visit boots build 1001 from the cache and runs a race (screenshot);
build 1002 published → `new version installed and waiting` → toast `NY VERSION — startar om…` in the menu → reload →
`[web] build 1002`.

**Exe unaffected**: `--uiTest` → `DONE fails=0`; `node src/net/test/{mesh,session,replicator,carnet}.test.mjs` and
`src/update/test/update.test.mjs` all pass. `index.html`, `electron/*` untouched; exe bundle = same sources with `IS_WEB=false`.

**Final run on the fully merged tree** (main incl. fix/touch, fix/derby2, fix/drivestunts, fix/perf3, fix/cars, fix/audio,
fix/forest, fix/ejectstunts merged into fix/web):

| Test | Result |
|---|---|
| cross-play exe hosts → web joins | PASS: 20/20 + 20/20 running windows ok, gameplay fingerprints identical (exe low vs web medium, incl. players) |
| cross-play web hosts → exe joins | PASS: 20/20 + 20/20, fingerprints identical |
| determinism (13 events: 6 circuits, 4 arenas, 3 stunts) | PASS: identical on exe low / exe high / browser phone |
| service worker: precache, offline start with the server down, release update | PASS (3/3) |
| `--uiTest` | `DONE fails=0` |
| net tests mesh / session / replicator / carnet / webrelay, update.test | all pass |
| emulated iPhone after the fix/touch merge | loading screen fills the viewport (`#ui-root` 0,0,932×430, `wk-rootinset` off); race HUD with touch controls renders |

**Browser build in the phone emulation**: menu (QUIT hidden, music track streamed from the site), quick race at medium
(pixel ratio 1.5 → 1398×645), multiplayer screen (room code only), lobby. Memory at medium mid-race: JS heap 93-120 MB,
SFX bank 23.6 MB (91 mono float buffers @48 kHz), engine loops 2.6 MB, reverb 0.6 MB, 64 textures (all small canvas
textures), 406 geometries. Prod bundle 6.5 MB (gzip 2.3 MB / brotli 1.8 MB on the wire: the hosts compress on the fly);
app shell 7.0 MB in the cache; `Wreckopolis-web.zip` without music 2.8 MB (+ ~34 MB for the 13 tracks).

## Cross-play determinism audit (also exe ↔ exe)
Rule: anything that must match across peers may not depend on quality, platform or device. Checked every `quality`
consumer and every layout RNG:

| Quality consumer | Gameplay-relevant? | Verdict |
|---|---|---|
| `walkers.js` sidewalk roster `N = len × Q.side` (1/7, 1/11, 1/22) | **YES**: ids `2*i` drive kill sync; a low peer lacked ⅔ of the people a high peer had (remote kills of missing ids were spawned as stray ragdolls, crowds differed) | **Fixed**: `SIDE_DENSITY = 1/7` for every peer. Quality now only caps how many are instantiated near the camera (`max` 84/56/30), and a new near-first pass (70 m, evicting far strollers) keeps a small pool filled with the people next to the car. Crossers were already quality-independent. |
| `props.js` `MAX_PIECES_PER_BREAK` | no (debris pieces of a break) | cosmetic |
| prop placement / `maxPer` | no quality input; break-sync key `seed:track:propCount` already guards mismatches | OK (proved equal) |
| `BloodSystem` rags/corpses caps, `decals.js` | no (simultaneous ragdolls, corpse/splat caps; kills synced by id) | cosmetic |
| `debris.js` pools, `life.js` birds/puffs, `environment.js` clouds/shadows, `FX.js` particles, `CarModel` paint, `post.js` MSAA/bloom | no | cosmetic (environment RNG is local to the sky/clouds) |
| `forest.js` (new) far-tree thinning | trunk colliders only on the first row, RNG drawn identically on every preset | OK (proved equal) |
| AI names/cars | live in the replicated session state | OK by construction (online fingerprint equal) |
| Stunt layouts | from `def.seed`/stunt id | OK (proved equal); stunts are local parallel instances anyway |

Not quality but per-device and gameplay-visible (pre-existing, unchanged, for the lead): `settings.bloodMode` off on one
peer disables road crossers and ignores remote kills on that peer only.
Cross-engine note: V8 (exe) vs JavaScriptCore (iPhone) can differ in the last bit of `Math.sin/cos/exp`; layouts use
integer RNGs and thresholds far from those ulps, Rapier is WASM (bit-deterministic), and the prop break-sync key includes
the prop count, so a mismatch would disable break sync rather than break the wrong props. Only verifiable on a device:
compare the `[det]` line (`?detDump`) of a phone and a PC on the same seed.

## Mobile performance defaults (phones/tablets in the browser)
- Quality default **medium** (MSAA 2, bloom at 0.6 res, 1024 shadow map), pixel-ratio caps 1 / 1.5 / 2 (low/medium/high).
- **Adaptive step-down**, decided once: median fps < 36 over the first 20 s of racing, one preset lower + toast; a quality
  picked in OPTIONS wins (`settings.autoQualityDone`). Test: `?autoQualityTest=20` → `medium -> low` + toast (verified).
- **5 CPU cars** by default on phones (quick race, cup, an online lobby hosted by a phone).
- Safari gaps: `requestIdleCallback` polyfilled (not used by game code today); no `SharedArrayBuffer`/cross-origin
  isolation needed; no `OffscreenCanvas`; AudioWorklet (engine synth) has a working fallback (engines silent) if it fails.
- Audio resumes on the first `touchend`/`click` (iOS ignores `pointerdown`), again after interruptions; suspended in the
  background; `navigator.audioSession.type = 'playback'` (iOS 17+: sound with the silent switch on; `?audioAmbient` keeps
  the default).
- Screen wake lock during events / online sessions (Safari 16.4+).

## Networking notes
- No UDP in a browser: the web client hosts/joins through trystero WebRTC (room code). Exe status keeps `LAN ✓ · internet ✓`.
- **HTTPS is required** for the web build (WebCrypto `crypto.subtle` is used by trystero; service workers). `localhost`
  counts as secure for tests. `http://<LAN IP>` does NOT (no internet play, no offline cache there).
- Same Wi-Fi works via host/mDNS ICE candidates. **Cellular CGNAT / symmetric NAT on both ends can fail: there is no TURN
  server** (public STUN only). Then use Wi-Fi, or a third peer with a working link relays automatically (mesh relay).
- A phone that goes to the background stops sending (iOS freezes the page); after 5 s peers treat it as disconnected
  (its car goes to the leader's AI, as with any dropped player) and it reclaims its slot when it comes back.
- Desktop browsers throttle hidden tabs: a browser **host** in a hidden tab freezes its CPU cars for everyone (same as a
  minimized exe without `backgroundThrottling:false`). Keep the host tab visible.

## Safari / device risks (only testable on the real iPhone)
1. **AudioWorklet from a blob URL** (engine synth): expected to work on iOS 14.5+; if not, engines are silent (logged
   `engine worklet unavailable`), everything else plays.
2. **Half-float MSAA render targets** (post pipeline): needs `EXT_color_buffer_float`/`half_float` (iOS 15+). Missing →
   post-processing off (logged), not a black screen. Not exercised here (Chromium has both).
3. Real GPU frame rate at medium (540k triangles, ~350 draws at 1398×645). The adaptive step-down covers a slow phone.
   iOS caps web content at 60 Hz.
4. `createMediaElementSource` + MP3 streaming over Range requests (works on current iOS; the server and all three hosts
   support Range).
5. iOS standalone PWA lifecycle: storage is separate from Safari; long background stays may reload the app (state lost,
   room rejoin via the lobby / REJOIN LAST GAME); WebGL context restore → reload with rejoin (implemented, untested on iOS).
6. Safe-area insets (Dynamic Island left/right in landscape, home indicator bottom): handled by the touch UI's `.wk-safe`
   wrapper, backgrounds full-bleed; the emulation reports 0 insets, so only the device shows the real strips.
7. Minimum: iOS 15.4 (WebGL2, `crypto.randomUUID` used by trystero); recommended iOS 16.4+ (wake lock) / 17+ (audio session).
8. Self-signed HTTPS on the LAN is not enough for iOS (no service worker / home-screen app with an untrusted cert): test the
   phone on a real HTTPS host.

## Files touched outside my own new files (merge risks)
New, mine: `src/platform/web.js`, `src/platform/node-shim.js`, `web/*`, `scripts/web/build-web.mjs`, `scripts/web-test/*`,
`scripts/lib/{png,selfsigned,zip}.mjs`, `scripts/serve-web.mjs`, `src/net/test/webrelay.test.mjs`, this file.

| File (owner) | Change | Risk |
|---|---|---|
| `src/core/env.js` (LEAD) | `IS_WEB`, `WEB_BUILD`, `platform`, `canFullscreen`, `setFullscreen`, web `getEnv`/`quitApp` | low (fix/touch merged into this branch without conflicts) |
| `src/ui/screens.js` (UI) | imports; QUIT omitted on web; LAN/IP items omitted on web + card text; FULLSCREEN `hidden`; `DEFAULT_AI` | small, local hunks; merged cleanly with fix/touch |
| `src/core/settings.js` (LEAD) | localStorage backend, phone default quality | low |
| `src/main.js`, `src/game/Game.js`, `src/game/debug.js` (LEAD) | web init hooks; `setFullscreen`; quickRace `seed`; `--seed`, `--detDump`, web screenshots | low |
| `src/net/Net.js`, `src/net/Session.js` (NET) | no UDP on web, status text, join timeout, error text; phone-host AI default | low |
| `src/update/Updater.js` (FIX-AUTOUPDATE) | `_initWeb`, `_restartWeb`, `_log` null-safe | low (exe path unchanged) |
| `src/audio/music.js` (FIX-AUDIO) | 3 one-line `isWeb` branches (scan, src, title decode) | low (merged cleanly with fix/audio) |
| `src/render/renderer.js` (LEAD) | phone pixel-ratio caps, float-RT fallback (web only) | low |
| `src/blood/walkers.js` (BLOOD) | quality-independent roster + near-first spawn | **changes the exe too** (intended: low/medium exe peers now have the same people as high) |
| `build.mjs`, `scripts/release.ps1`, `.gitignore` | `--web` branch at the top; web build + zip; `dist-web/` | low |

## Requests to other modules
- **FIX-TOUCH** (merged into main and into this branch): it already uses `#wk-rotate` from the web page and the
  `wk-rootinset` probe; with `#ui-root` full-bleed again its `.wk-safe` wrapper does the safe-area inset (verified:
  `#ui-root` 0,0,932×430, `wk-rootinset` off, loading screen fills the viewport, HUD + touch controls render).
- **AUDIO** (optional): the SFX bank is 24 MB at 48 kHz; rendering it at 24-32 kHz on phones would halve that (fine as is).
- **LEAD**: decide where to host (Netlify Drop / Cloudflare Pages / GitHub Pages) with the owner; upload `release\web`
  after every release. Consider TURN if cellular play matters.

## Driftsättning och hemskärm (svenska, för ägaren)
Samma text ligger i varje release som `release\web\LAS_MIG_WEBB.txt` (mall: `web/LAS_MIG_WEBB.txt`).

1. **Bygg** som vanligt: `powershell -ExecutionPolicy Bypass -File scripts\release.ps1`. Webbversionen hamnar i
   `release\web\` (och som `release\Wreckopolis-web.zip`), samma build-nummer som exe-filen.
2. **Lägg upp mappen på en webbplats med HTTPS** (krävs för internet-multiplayer och för att spelet ska starta utan nät):
   - *Netlify Drop* (enklast): öppna https://app.netlify.com/drop, logga in och dra in mappen `release\web`.
     Adressen blir `https://<namn>.netlify.app`.
   - *Cloudflare Pages*: dash.cloudflare.com → Workers & Pages → Create → Pages → Upload assets → dra in mappen eller zip-filen.
   - *GitHub Pages*: lägg filerna i ett repo → Settings → Pages. Adressen blir `https://<användare>.github.io/<repo>/`.
   Ny version: ladda upp den nya mappen till **samma adress**. Telefonen hämtar den i bakgrunden och startar om sig själv
   i menyn ("NY VERSION – startar om…"), och går tillbaka in i rummet om den var i ett.
3. **Lägg till på hemskärmen (iPhone)**: öppna adressen i **Safari** → tryck på **Dela** (fyrkanten med pilen) →
   **Lägg till på hemskärmen** → **Lägg till**. Starta WRECKOPOLIS från ikonen (helskärm) och håll telefonen liggande.
   Första starten laddar ner ca 7 MB, sedan startar spelet direkt, även utan nät (musiken strömmas och kräver nät;
   utan nät spelas spelets egen punkradio).
4. **Spela med PC-versionen**: en spelare väljer MULTIPLAYER → HOST GAME och läser upp rumskoden (5 tecken); de andra
   skriver in den under ROOM CODE → JOIN BY CODE. Fungerar åt båda hållen. Mobilen syns aldrig i PC:ns LAN-lista, använd
   koden. Samma wifi fungerar bäst; över mobilnät (4G/5G) kan anslutningen misslyckas hos vissa operatörer (ingen
   TURN-server), byt då till wifi. OLD/NEW vid en spelare i lobbyn betyder olika versioner.
5. **Ljud**: startar vid första trycket på skärmen (iOS kräver det) och hörs även med ljudlös-knappen på; använd volymknapparna.
6. **Testa på datorn**: `node scripts/serve-web.mjs --dir release/web` → http://localhost:8080 (iPhone behöver en riktig
   https-adress enligt punkt 2; ett självsignerat certifikat räcker inte för hemskärmsappen).
