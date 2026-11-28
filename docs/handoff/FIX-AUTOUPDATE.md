# FIX-AUTOUPDATE — peer-to-peer auto-update

Owner request: *"Bygg också in i spelet att klienterna kan ladda ner uppdateringar från den som har senaste version.
T.ex. om 1, 2, 3 kör och 2:an har nyare version så laddar 1:an och 3:an ner spelet och patchar sig själv."*

**Status: done and tested end-to-end** (two real Electron instances: download → verify → install → relaunch → boot the
new build → rejoin the room; rejection of tampered data / bad signature / forged newer build). See *Test results*.

## How it works (player view)
1. Players 1, 2, 3 are in the same room (LAN or internet, incl. relayed peers). Every peer tells the others which build
   it runs and which build it can serve.
2. #1 and #3 see that #2 has a newer build with the same Electron version. Each one asks #2 for the **signed manifest**,
   verifies it, copies every file that didn't change from its own install, and downloads only the changed files
   (in practice `dist/game.js` + `electron/build-info.json`, ~2–3 MB compressed for a prod build) in compressed chunks.
   In menus/lobby/results this takes seconds; during a running event it trickles (~48 KB/s raw) so gameplay is untouched.
   Lobby rows show `· NEW` / `· OLD` next to the ping, and your own row `· UPD 45%`; menus show a "Uppdaterar 45%" badge.
3. Once every file is verified, the build is installed into `%APPDATA%\Wreckopolis\updates\<build>\`. As soon as the
   player is in a menu/lobby/results (never mid-event, never while typing): toast **"NY VERSION från <name> — startar om…"**,
   the game relaunches, boots the new build and **rejoins the same room** automatically.
4. #1 and #3 now also serve the new build to anybody else who joins (they re-serve; the signature travels along).
5. If the newer peer's Electron version differs: toast **"Ny version kräver ny nedladdning av spelet"** and nothing is
   downloaded (an Electron upgrade needs the full zip).

## Architecture

| File | Side | What |
|---|---|---|
| `electron/update-core.cjs` | pure Node | Manifest format, Ed25519 sign/verify, **embedded public key**, safe relative paths, file verification, asar reader. |
| `electron/update-store.cjs` | pure Node | The shared updates dir: install sessions (begin/chunk/file-done/finish), `current.json`, boot selection + crash counter, prune, cross-process lock. |
| `electron/updater.cjs` | Electron main | `bootstrap()` (top of main.cjs) + `init()` IPC: info / manifest / read (serve) / begin / chunk / file-done / finish / ready / can-relaunch / relaunch / log. Self-check, serving caches, relaunch. |
| `src/update/agent.js` | renderer, pure JS | The peer protocol over the mesh (`upd` control + `updc` binary chunks), source selection, request window, token-bucket pacing on both sides, failure handling. Node-testable on the NET simulator. |
| `src/update/Updater.js` | renderer | Game wiring: IPC backend, phase detection, progress badge/toasts, restart policy, auto-rejoin, "game ready" signal, lobby tags. |
| `scripts/update-sign.cjs` | release | keygen / check / sign-asar / sign-dir / verify. |
| `scripts/afterpack-sign.cjs` | release | electron-builder `afterPack` hook: signs the manifest from the **packed** `app.asar`. |
| `src/update/test/update.test.mjs`, `src/update/test/e2e.mjs` | tests | Unit + mesh simulation; real two-instance Electron test. |

Touched outside those files (small, additive): `electron/main.cjs` (bootstrap line at the very top, `init()` call,
`updTest`/`fakeBuild` in TEST_FLAGS, single-instance-lock wait after an updater relaunch), `src/game/Game.js`
(import + `this.updater = new Updater(this)`), `src/ui/screens.js` (one lobby-row tag), `scripts/release.ps1`,
`.gitignore`. **No changes in `src/net/*`** — the updater only uses the public `net.on/send` API with its own
channels and the `net:peer-joined/left/reset` bus events, so it can't collide with FIX-NETVIS.

### Version identity
`electron/build-info.json` `{build, version, electron, commit}` — `build` = UTC `yyyyMMddHHmm`, stamped by
`scripts/release.ps1` before packaging and deleted again afterwards (git-ignored). Absent = dev build 0: dev runs never
offer, serve or install updates unless started with `--updTest`.

### Manifest + where it lives
`{format:1, app:'wreckopolis', build, version, electron, commit, created, files:[{path,size,sha256}]}` covering every
file inside `app.asar`. Stored/transferred as `{format, manifest:"<exact signed JSON string>", sig:"<base64>"}` — the
signature is over the exact bytes, no canonicalization. Location = sibling of the app root:
`resources/update-manifest.json` for the exe (outside the asar, so the asar is fully covered), and
`<updates>/<build>/update-manifest.json` for an installed build.

**Why it's computed from the packed asar:** electron-builder rewrites `package.json` inside the asar (drops scripts,
devDependencies, build) — hashing the source tree would never match what peers serve. The `afterPack` hook runs after
`app.asar` is written and before the portable exe is built from the unpacked dir, so the manifest ends up in the exe.
release.ps1 then re-verifies the manifest against the packed asar. (Bonus fix: release.ps1 now deletes the stale 9 MB
dev `dist/game.js.map` that previous releases shipped.)

### Updates dir layout (v1 — the built-in bootstrap of every shipped exe reads it: keep it backwards compatible)
```
%APPDATA%\Wreckopolis\updates\
  current.json                  {format:1, build, prev, launches, bad:[...], at}
  <build>\update-manifest.json  signed manifest
  <build>\app\...               electron/**, dist/**, index.html, assets/**, package.json
  <build>.partial\  (+ .lock)   download in progress; atomic rename to <build> after full verification
  updater.log                   diagnostics from every process (rotates at 512 KB)
```
Shared by every instance/copy of the game on the PC (not per-userData). Install keeps the current + previous build
(rollback) and prunes the rest; startup also prunes builds that are not newer than the running exe.

### Bootstrap + crash safety (`electron/main.cjs` line 1 → `updater.bootstrap()`)
If `current.json` points at a build that is newer than the built-in, not marked bad, has a valid signature, the same
Electron, and **every file hash matches** (~30 ms), the built-in main `require()`s `<build>/app/electron/main.cjs` and
returns. The override uses its own `__dirname` (its own index.html/dist). Recursion guard: a process-local
`global.__wreckUpdateBoot` (deliberately not an env var: env vars are inherited by the relaunched process).
`launches` is bumped before booting an override and reset when the renderer reports "game ready" (`upd:ready`, 4 s
after the game reached its menus). After **2 launches that never got ready** the build is marked bad and the previous
override (or the built-in app) is used. A build that fails verification is deleted (not marked bad, so a clean
re-download is allowed). If an override's main.cjs throws while loading it is marked bad and the app relaunches clean.

### Restart + rejoin
Restart only when not in an event (`hud`/`loading`/`pause` screens or online phase loading/countdown/running), not in
the garage, not while an input has focus, and on results/podium only if ≥ 8 s remain before the next event loads. The
renderer first asks main synchronously (`upd:can-relaunch`) so it never leaves a room for nothing, says bye to the mesh,
then main relaunches: `app.relaunch({execPath: PORTABLE_EXECUTABLE_FILE || execPath, args})` + `app.exit(0)` with
`--updRejoin=<room>` (and `--updRelaunched`; startup `--host/--join` args are dropped). The relaunched process waits up to
6 s for the single-instance lock (so it keeps the player's identity/settings instead of becoming "copy2"), boots the
new build, and `Updater` joins the room again (retries for 60 s). The persistent playerId reclaims the player's slot.

### Transfer protocol (mesh channels `upd` JSON, `updc` binary; all reliable)
`hi {b running, h servable, e electron, s}` on join + every 15 s + immediately when what we can serve changes →
`mreq/man` (signed manifest) → main verifies + plans (`begin`: copies unchanged files locally) → `creq {id,b,f,o,n}` /
binary `u8 1|u32 id|u32 rawLen|deflate-raw` → main inflates with `maxOutputLength` (bomb-proof), writes at offset →
per-file sha256 → `finish` (re-verifies everything, atomic rename, current.json).
Pacing: menu = 48 KB chunks, 4 in flight, server ≤ 3 MB/s compressed on LAN (route cost ×6 for direct/WebRTC ≈ 500 KB/s,
×12 for relayed ≈ 250 KB/s); running event (either side) = 16 KB chunks, 1 in flight, ≤ 48 KB/s raw. Server queue caps
(16/peer, 160 total → `busy` back-off), fair FIFO, max 2 reads in flight. Peer leaves / times out → 90 s cooldown for
that peer+build, next source; completed files survive in `.partial` and are reused.

## Security model
- **Ed25519**, private key **outside the repo**: `%APPDATA%\Wreckopolis-dev\update-signing-key.pem` (on the lead's PC,
  created 2026-11-28). Public key embedded in `electron/update-core.cjs` (`PUBLIC_KEYS_PEM`). `*.pem` is git-ignored.
- A client installs **and** boots a build only if: signature verifies against the embedded key · build > what it runs ·
  not marked bad · `manifest.electron === process.versions.electron` · every path is a safe relative path (no `..`,
  absolute, drive, backslash, empty/dot segments, Windows reserved names or trailing dots/spaces; conservative charset;
  no duplicates case-insensitively; no file/dir conflicts) · every file's size + sha256 match · `build-info.json` inside
  says the same build. Checked at install time *and* again at every boot.
- Peers only ever reference files by **index into the signed manifest**; the server never resolves a client-supplied
  path. A server also refuses to serve a local file that doesn't match its own manifest.
- A peer that sends an invalid signature, wrong-sized chunk, or data failing a hash is **ignored for the session**.
- Test-only trust (`--updPubKey`) and all other test flags are honored **only when `!app.isPackaged`**: the shipped exe
  trusts nothing but the embedded key.
- Known residual risks: anyone with the private key can push code to every player (protect/back up the file); a local
  attacker who can write to `%APPDATA%` already owns the machine (TOCTOU between verify and require is out of scope).

## Key location / backup
`C:\Users\<you>\AppData\Roaming\Wreckopolis-dev\update-signing-key.pem` — **back it up now** (USB stick / password
manager). Lost key = no future build can auto-update existing installs (everyone downloads the zip once, then a new
key is embedded). `node scripts/update-sign.cjs check` verifies the key matches the embedded public key;
release.ps1 runs it and refuses to build otherwise (`-NoSign` = emergency unsigned build that can't serve itself).
Rotation: `keygen --key <new path>`, put the new public key in `PUBLIC_KEYS_PEM` (you may keep the old one in the list
during a transition), commit. Existing exes only trust the key they shipped with.

## release.ps1 changes
1. `update-sign.cjs check` (key present + matches embedded public key).
2. Stamp `electron/build-info.json` (build = UTC yyyyMMddHHmm, version, electron, commit).
3. Delete stale `dist/game.js.map`, prod bundle.
4. `electron-builder --win dir portable -c.afterPack=scripts/afterpack-sign.cjs` (env `WRECK_UPDATE_KEY`) →
   `resources/update-manifest.json` inside the exe.
5. Always (finally): delete build-info.json, rebuild the dev bundle.
6. `update-sign.cjs verify` the manifest against `release/win-unpacked/resources/app.asar`.
7. LAS_MIG.txt now explains the auto-update (Swedish) and prints the build number.

**The currently distributed release has no updater: the FIRST updater-enabled release must still be shared as the
zip.** From then on, one player with the newest exe updates everybody he plays with.

## Test procedure
```
node src/update/test/update.test.mjs        # unit + simulation (11 tests, ~2 s)
node build.mjs
node src/update/test/e2e.mjs all            # real 2-instance Electron test: happy | tamper | badsig | forged (~4 min)
node src/update/test/crash.mjs              # real Electron crash safety: throwing main.cjs, renderer never ready (~1 min)
# after scripts\release.ps1 (needs the real key; signs temporary fixtures with it and deletes them):
node scripts/update-sign.cjs verify --manifest release\win-unpacked\resources\update-manifest.json --asar release\win-unpacked\resources\app.asar
node src/update/test/packaged.mjs           # portable exe: boot installed build, update again, relaunch via the portable launcher
```
e2e fixture (all in git-ignored `scratch/upd-test`): a TEST key, and "build 2" = copy of the checkout's app files with
changed `dist/game.js`/`index.html`, stamped build 2, signed with the test key. A = `electron scratch/upd-test/srv/app`
(runs build 2 from its own files, hosts); B = `electron .` `--fakeBuild=1` (joins A's room code). Both `--updTest
--updPubKey=<test pub> --updatesDir=<scratch>` + test flags (muted, off-screen, unfocusable), low quality, 960×540,
hard `--timeout`. Never the real updates dir: dev runs default to `<repo>/scratch/updates-test`, packaged test runs to
`%TEMP%\wreckopolis-updates-test`. B's `updater.log` is the oracle (the relaunched process is detached).

Dev-only flags: `--updTest`, `--fakeBuild=N`, `--updPubKey=<pem>`, `--updEvil=tamper|badsig|forged`,
`--updNoOverride`; any build: `--updatesDir=<dir>`.

## Test results (2026-11-28, this PC)
**Unit + simulation** (`update.test.mjs`): 11/11 — sign/verify/tamper/wrong key; 12-digit build numbers end to end; 22 malicious path patterns + a
*validly signed* manifest containing `../../evil.js` refused; manifest rules (dupes, file/dir conflicts, required
files, sizes, hashes); store: local copy of unchanged files, out-of-range / decompression-bomb / garbage chunks refused,
atomic install, boot selection, ready reset, 2-failed-launches fallback + bad build never re-installed, tampered and
foreign-key installs refused at boot, Electron mismatch refused; pruning; agent on the NET simulator with 8 % loss +
60 ms jitter: B pulls build 5 from A (only changed files: 103 KB on the wire for an 820 KB build), then C pulls it
from B after A left (re-serve); tampered chunk → peer ignored, nothing installed; bad signature / forged newer build →
ignored; Electron mismatch → "needs full download", zero bytes moved; running event ≈ 7 KB/s on the wire vs. menu finish
in 0.4 s.

**Real Electron, two instances, LAN** (`e2e.mjs all`): all 4 PASS.
- happy: B (build 1) saw build 2 at Alice → 12 files copied locally, 3 downloaded (8.19 MB raw dev bundle) in **3.6 s**
  → verified + installed → relaunched → `boot: starting installed build 2` → self-check OK (B can now re-serve) →
  `rejoined room` → `game ready: build 2 (crash counter reset)`; installed files re-verified, current.json launches 0.
- tamper: `REJECTED data from Alice: hash mismatch for index.html`, nothing installed, no restart.
- badsig (edited manifest, original signature) and forged (build 999999999999 signed with a random key):
  `IGNORING Alice: its update is not validly signed`, nothing written.

**Real Electron crash safety** (`crash.mjs`): both PASS — installed build whose main.cjs throws → marked bad,
relaunch, built-in runs and gets ready; build whose renderer never gets ready → booted twice, third launch
`rejected (2 launches in a row never reached "game ready")` → built-in.

**Regression:** `--uiTest` → `DONE fails=0` (includes host → lobby → leave). No `src/net` changes.

**Release** (`scripts/release.ps1` in the worktree, writes only to the worktree's `release/`): afterPack signed
build 202611281142 (15 files, 6.6 MB — the stale 9 MB sourcemap is gone); `verify` OK against the packed asar;
worktree restored to dev state afterwards (no build-info, dev bundle). Exe 112 MB (was 149 MB; no music in the worktree).

**Packaged flow, real key, real portable exe** (`packaged.mjs`): PASS. The first attempt found a real bug — the main
process coerced the 12-digit build number with `| 0` (32-bit) → 202611281142 became 747818230 (fixed in
`updater.cjs` + `agent.js`; regression test added to `update.test.mjs`, verified to fail on the old code). Since that
bug sat in the built-in `init()` of the exe I had just built, the test (instead of a second CPU-heavy release run)
pre-installs a fixed N+1 so the exe's (correct) bootstrap hands over to fixed code. Result: portable
`release\Wreckopolis.exe` (built-in N) → `boot: starting installed build N+1` → self-check OK → newer N+2 at Alice →
13 files copied locally, 2 downloaded (6.07 MB) in 3.1 s → installed (rollback → N+1) → **relaunch via
`PORTABLE_EXECUTABLE_FILE`** → `boot: starting installed build N+2` → `rejoined room` → `game ready` (crash counter
reset). All real-signed fixtures deleted afterwards. The worktree's `release/` (built before the fix) was deleted
so it can't be shipped by accident — build a fresh release after merging. Final re-run of `e2e.mjs all` on the fixed
code: 4/4 PASS. `%APPDATA%\Wreckopolis\updates` was never created by any test.

## What the lead must do
1. **Back up** `%APPDATA%\Wreckopolis-dev\update-signing-key.pem` now.
2. Merge `fix/autoupdate` (files outside `src/update` + `electron/update*.cjs`: `electron/main.cjs`, `src/game/Game.js`,
   `src/ui/screens.js`, `scripts/release.ps1`, `.gitignore` — all small and additive).
3. Next release: just `scripts\release.ps1` as before (it now checks the key, stamps, signs, verifies). Ship the zip as
   usual — **this first updater release must reach everyone as the zip** (the release they have now has no updater).
   After that, any player with a newer exe updates the players he plays with.
4. Optional check after the release: `node src/update/test/packaged.mjs` (~2 min, 2 instances).
5. Keep `package.json build.electronVersion` unchanged unless you intend everyone to re-download the zip; keep
   `PROTOCOL_VERSION` unchanged after the first updater release (see limits).

## Limits / known issues
- **Electron upgrades need the full zip** (the bootstrap can only swap the app files, not the Electron runtime).
- **PROTOCOL_VERSION bumps:** updates travel over the game mesh, and peers with different `PROTOCOL_VERSION` can't
  connect at all (packet-level reject, different WebRTC room name). So a build that bumps PROTOCOL_VERSION cannot
  reach older players by auto-update. It has never changed (still 1) — if FIX-NETVIS needs a bump, do it **in or before
  the first updater release** (which goes out as a zip anyway). A protocol-independent update channel would be the fix
  if it's ever needed later.
- Updates only flow between players in the **same room** (not from LAN games you merely see in the browser).
- Rotating the signing key needs a full re-download for existing installs.
- "Game ready" = 4 s after the menus came up; a player who quits within 4 s twice in a row makes the game fall back to
  the previous build (harmless: it re-downloads a newer one next time it meets a peer that has one).
- Two copies of the game on one PC share the updates dir: one downloads (lock file), the other waits and restarts too.
- `app.getVersion()` in an override still reports the exe's package.json version (the renderer's `GAME_VERSION` and
  the build number are the real identity).
