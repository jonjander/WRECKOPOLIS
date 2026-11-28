# NET handoff — mesh transport, replicated Session, car Replicator

Owner: NET. Files: `src/net/*` (all public names/signatures from the original stub headers are kept; additions noted).

## What was built

| File | What |
|---|---|
| `proto.js` | Binary packet codec, room codes (5 chars, alphabet `ACDEFGHJKMNPQRTWXY3479`, look-alikes like `0/O/1/I/S/Z/B` auto-corrected), address parsing. Pure JS. |
| `link.js` | Per-peer reliability: global msg ids + piggybacked acks, RTT-based RTO with backoff, **per-channel ordering**, fragmentation/reassembly (reliable + best-effort unreliable), bounded buffers, self-healing stream ids (SYN/refuse) after restarts/timeouts/half-open links. Pure JS. |
| `clock.js` | NTP-style sync to the session leader (lowest-RTT sample filter, slewing, snap only for big errors, monotonic). Master migration keeps time continuous (new master keeps its synced clock). Pure JS. |
| `mesh.js` | `NetCore`: transport-agnostic full mesh. Peer identity = persistent playerId; routes per transport merged per peer; best route `lan > direct > rtc`; **automatic relay** through a common neighbour when A↔C has no direct link (or it is one-way); gossip completes the mesh + hole-punch candidates; heartbeats (4 Hz idle, 1 Hz while traffic flows); peer gone after 5 s silence; graceful `bye`; bandwidth stats. Pure JS (transports injected). |
| `udp.js` | LAN/direct UDP via `nodeRequire('dgram')`. Game socket 47810 (fallback 47811–47829, then ephemeral). Discovery socket 47800 `reuseAddr` (fallback 47801–47809). Beacons → 255.255.255.255 + every interface's directed broadcast + multicast 239.255.47.80 (loopback) + 127.0.0.1, 1 Hz. `discover` query for direct-IP joins. |
| `rtc.js` | Internet: WebRTC data channels through `trystero` 0.27 (it ships only the **nostr** strategy; it already races ~5 relays in parallel) + public STUN (Google, Cloudflare, Twilio). Loaded with a lazy dynamic `import()` so failures/no internet never affect offline/LAN. Status polling of relay sockets → friendly text. |
| `Net.js` | Public API (stub contract) composing NetCore + UDP + RTC; LAN room browser; join by code / `lan` / `ip[:port]`; status events. |
| `SessionCore.js` | The whole session state machine, pure JS with injected deps (unit tested). |
| `Session.js` | Wires real deps (bus, settings, `TRACKS`, `EVENT_TYPES` read defensively, car specs). Self-ticks every 100 ms (never depends on rendering). |
| `snapcodec.js` | Compact binary car snapshots. v2 (~39 B/car: u8 handles, smallest-three quaternion, 2 mm positions, binary slow block) when every peer advertises `caps.sv>=2`, else v1 (~50 B/car). Unknown future `getNetState()` fields travel as JSON "extras" only when they change (+1 s keyframe). See `FIX-NETVIS.md`. |
| `Replicator.js` | Owner-authoritative cars; 25 Hz send (adaptive down to 12 Hz to stay under ~2.4 Mbps upload); adaptive jitter buffer (70–300 ms) from arrival-time timelines (works before clock sync); cubic Hermite interpolation with sent velocities; quaternion nlerp; hard cut on teleports (respawns); 250 ms bounded extrapolation (position by velocity, rotation by angular velocity); playout clock that advances one fixed step per step (no judder when several steps run per frame) + time-stretched jitter-buffer changes; auto ownership from `session:changed`; reliable gameplay events. See `FIX-NET-HEADING.md`. |
| `devscene.js` | `--dev=net` live diagnostics (peers, routes, RTT, kbps, LAN rooms, session players/phase/deadlines). |
| `test/*.mjs`, `test/multi.ps1` | Node unit/sim tests + real multi-process Electron test. |

## Session design (never-stuck)

* Every peer holds the full state. Leader = **connected human with the earliest `joinedAt`** (tie-break id). Each peer
  reports its own `joinedAt` (hello + 1 Hz summary), so all peers compute the same leader from the same connectivity —
  no voting. The leader publishes **deltas** (changed top-level fields + changed player records) against the previous
  version; gaps trigger a full sync; new peers get a full snapshot.
* Leader drops (crash = 5 s timeout, graceful leave = instant via `bye`) → the next in line continues from its own copy:
  same phase, same event, same deadlines; AI cars + orphaned human cars → new leader (`ownerId`), race not interrupted.
* Followers own their own record (name/car/ready/loaded/results) and **re-assert it** until the leader's state shows
  it — nothing is lost if a leader dies between receiving a request and publishing.
* Partition heal: same rule picks one leader; it adopts a newer copy of its own session (same id, higher `v`) from any
  follower and merges humans from a foreign session. A restarted client is re-admitted with a *new* `joinedAt` (keeps
  slot/standings/car, but doesn't steal leadership back). Admission is tied to a per-run nonce and leader election only
  uses each peer's own report, so a stale record (same playerId, previous run) never counts for leadership, ownership
  or join detection; a restarted client must load the running event again before its car is handed back.
* All deadlines live in the state in `net.time()` ms: `state.deadline` + `state.deadlineKind`
  (`autostart|loading|countdown|event|results|podium`), `event.loadBy/startAt/endBy`, `autoStartAt`.
  UI countdown: `session.secondsLeft()` or `(state.deadline - net.time())/1000`.

| Rule | Value |
|---|---|
| Leader can always start | `startTournament()` / `startEvent(def)` from any phase; ready is optional |
| All connected humans ready (online) | auto-start tournament after 5 s (un-ready cancels) |
| Loading timeout | 20 s → countdown without stragglers; their car is driven by the leader's AI until they report loaded, then ownership returns |
| Countdown | 4 s online / 3.5 s offline |
| Hard event limit | race 1:30 + 2:10 per lap (3 laps = 8 min), derby 4 min, stunt 4 min, other 6 min (or `def.timeLimit` s) → results, missing = DNF |
| All humans finished | race: AI stragglers get 30 s; stunt: results after 1.5 s |
| Results | auto-advance after 12 s online (and offline *tournaments*); offline single events wait for UI (`advance()`/`returnToLobby()`) |
| Podium | after the last tournament event, 15 s → lobby |
| Lobby ghosts | disconnected players removed from the lobby after 30 s |
| Disconnect mid-event | `connected=false`, car `ownerId → leader` (AI), race continues; reconnect with same playerId reclaims slot; car comes back once it has loaded the running event |
| Join mid-event | spectator (`spectator:true`, loads the running event to watch), participant from the next event |
| Everyone else leaves | you become leader, own every car, continue with AI |
| Room full / protocol mismatch | clear error string from `join()` |

Points: `pointsFor(rank, n)` = `max(1, n-rank+1)` + 3/2/1 bonus for podium; DNF 0. Final ranking: race → finish time, stunt → best
score, derby/other → the mode's reported rank (score tie-break); DNF/missing after, ranked last. Result objects keep
any small scalar fields the mode adds (e.g. `takedowns`, `bestLap`) plus `detail` (≤ 2 KB JSON).

Playlist: deterministic from a seed, first event a race, then a mix of race (`TRACKS` type `circuit`), derby (only if
`EVENT_TYPES` lists `kind:'derby'` entries; `trackId` from the entry or the first arena) and stunt (only if
`EVENT_TYPES` lists `kind:'stunt'` entries with `stuntId`). `options.allowedKinds` filters. Unknown kinds never get
scheduled, so a missing mode can't produce a broken event.

## How to test

```
node src/net/test/mesh.test.mjs        # reliability (20% loss, 150 ms jitter, reordering), restart resync, relay (+ one-way links), gossip mesh,
                                       # clock, version mismatch, 10-minute soak (bounded internal state)
node src/net/test/session.test.mjs     # election, leader kill mid-race/countdown, drop+rejoin, spectators, never-stuck timeouts, split-brain heal,
                                       # new leader adopting a newer follower copy, chaos (15% loss, 120 ms jitter, leader crashes, rejoins,
                                       # partitions; CHAOS_SEED=n to vary), room full, 20 players (~160 kbps/peer session+heartbeat), offline path
node src/net/test/replicator.test.mjs  # snapshot codec/size, interpolation smoothness under loss, ownership hand-over, reliable events
```
Real multi-process (4 local Electron instances; joiners use the host's room code (`-Lan` = `--join=lan` discovery instead);
kills the leader hard at 32 s, kills the last instance at 48 s, restarts it at 58 s with the same playerId — it rejoins
the room although its creator is gone; prints per-instance summaries and an automated PASS/FAIL verdict):
```
powershell -ExecutionPolicy Bypass -File src\net\test\multi.ps1      # -Count 4 -KillLeaderAt 32 -KillPeerAt 48 -RestartPeerAt 58 -Duration 70  (0 disables a step)
```
Manual equivalents:
```
electron . --instance=1 --name=Host --host --autostart=10 --autoevent=race:downtown --autodrive --width=640 --height=360 --x=0 --y=0 --timeout=90
electron . --instance=2 --name=P2 --join=lan --autodrive --width=640 --height=360 --x=650 --y=0 --timeout=90
electron . --instance=3 --name=P3 --join=lan --autodrive --width=640 --height=360 --x=1300 --y=0 --timeout=90
```
Logs: `[net] ROOM <code>`, `[net] status …`, `[net] internet: …`, `[session] load-event / start-event / results / lobby / leader a -> b`,
and every 3 s `[rep] … owner=<leader> id:L(x,z)` (L = simulated here, R = replicated, with packet age) when `--host/--join/--netlog`,
followed by `[rep] hdg id:<max>/<mean> >3:<n>/<steps> rot.. vis.. [snapYaw,targetYaw,proxyYaw]`: the remote proxies' heading error vs
the replicated target in degrees (see `FIX-NET-HEADING.md`). `--netFollow=<s>` points the chase cam at a remote car (for screenshots).
`--netStats` (or `--stats`): every 2 s a `[net] peers= cars= remoteCars= visible= stale= frozen= ... humans: <name>=ok|BAD:<why>` visibility/bandwidth/CPU line, plus
test-only impairment flags `--netClockSkew --netLoss --netLag --netJitter --netBlackout --netCompat` (see `FIX-NETVIS.md`). Replication and session
throttles run on `net.localTime()` (monotonic); `net.time()` is only for shared deadlines (it can jump at a peer's first sync).
`node src/net/test/carnet.test.mjs`: real `Car.js` + Rapier proxy tracking through the codec/Replicator (heading, drift, jumps, respawn, low fps).
Internet-only (WebRTC through trystero, LAN disabled): host `--host --netNoLan`, join `--join=<CODE> --netNoLan`. Verified working.
LAN/direct only: `--netNoRtc`. Diagnostics: `--dev=net [--netHost | --netJoin=lan|CODE|ip]` (keys H/J/L/R/T/C).

Verified on this machine: 3- and 4-instance LAN races (all load the same event, everyone sees everyone's cars move,
positions agree within a few metres); leader killed mid-race → new leader within ~5 s, AI cars + the old leader's car
keep driving; non-leader killed → its car is taken over by AI; killed peer restarted → rejoins the running race and
gets its own car back; full single-event flow (race → results → 12 s → lobby on both peers); internet-only join by
room code (WebRTC/nostr); direct join `--join=127.0.0.1`; offline `--quick=race --autodrive`.

## Failure scenarios covered

Packet loss/jitter/reordering; peer crash (timeout) vs graceful leave (instant); peer restart with same id (link
resync + slot reclaim); short outage < 5 s (stream continues, no dup/loss); long outage (peer-left, AI takeover, rejoin);
one-way / missing links (relay); partitions + heal (single leader again); leader loss in lobby/loading/countdown/
running/results/podium; straggler loading; a client whose mode fails to load (Game reports loaded + DNF); nobody left;
room full; protocol mismatch (packet-level reject + beacon flag); no internet (RTC times out quietly, status says
"LAN / direct IP only"); UDP unavailable (internet still works); concurrent join/host/leave calls (cancel tokens);
oversized messages (fragmentation), unbounded queues (caps + link restart on overflow); malformed packets (ignored).

## Integration notes (for LEAD / UI / MODES)

* **UI**: `net.getLanRooms()` → `[{roomCode, hostName, players, maxPlayers, phase, address, version, protocol, compatible}]`
  (bus `net:lan-rooms` when a new one appears). `net.stats()` → `{peers, upKbps, downKbps, avgRtt, relayed}`.
  `net.peers` → `{id, name, rtt, connected, via}`. Bus `net:status {status:'idle'|'hosting'|'joining'|'connected'|'error', message, internet, lan, roomCode}`.
  `net.statusMessage`, `net.internetMessage`. Join input accepts a room code, `lan`, or `ip[:port]`.
  Lobby: `session.state.players`, `state.options`, `state.deadline/deadlineKind` (+ `session.secondsLeft()`),
  `session.setReady`, `session.setLocalPlayer`, `session.setOptions({aiCount, fillTo, laps, maxPlayers, tournamentLength, allowedKinds})`,
  `session.startTournament()`, `session.isLeader`, `session.peerStats(id)` → `{ping, via, connected}`, `session.sendChat(text)` → bus `net:chat {from, name, text}`.
  Results screen: `session:results {results, standings, final, deadline}`; results carry `name, points, isAI`.
  New bus event `session:podium {standings, players, deadline}` after the last tournament event (lobby follows online).
  `session.advance()` lets the leader/offline player skip the results/podium wait. Notices come as `ui:message`.
  `session.kick(playerId)` (leader; kicked client gets `session:ended {reason}` and can't rejoin that session).
  `settings.lastRoom` is updated on successful host/join → offer a "Rejoin last game" button (`game.joinGame(settings.lastRoom)`).
* **MODES**: report results for every car you simulate (`session.reportResult({playerId, rank, time|score, dnf})`) —
  the leader accepts results for any car whose `ownerId` is the sender. Spectators (`player.spectator`) get no car;
  `localCar` may be null. Ownership: your Mode base already calls `replicator.setOwner` + creates AI on
  `session:changed` (good). The Replicator also applies owners itself and has `rep.onOwnerChange(fn)` +
  bus `replicator:owner-changed`; its stub-mode fallback (adds an AIDriver when a car becomes ours) is skipped for
  modes that implement `createAI()`.
* **VEHICLE**: `getNetState()`/`applyNetTarget()` contract unchanged; the target object passed to `applyNetTarget` is
  reused per car (copy what you keep). Extra fields you add to `getNetState()` are replicated automatically (JSON,
  sent on change).
* `net.time()` is now wall-clock based (`performance.timeOrigin + now`, ~1.7e12) and synchronized to the leader.
* Session also self-ticks every 100 ms; `Game.update` calling `session.update(dt)` is still fine.

## Requests to other modules

* **LEAD (`src/core/settings.js`)**: `loadSettings()` appends `'-' + instance` to `playerId` **and saves it**, so the id
  grows every launch (`abc-2-2-2-2…`). Net sanitizes it (collapses repeats, max 40 chars), but please only append the
  suffix in memory (don't persist it).
* **LEAD (Game.onResults / UI)**: offline single events don't auto-advance from results (by design); make sure the
  results screen offers continue → `session.advance()` (goes to lobby) or `game.returnToMenu()`.
* **UI**: show `net:status` message + room code in the lobby, the deadline countdown on results/autostart, and
  spectator state when `session.localPlayer.spectator`.
* **LEAD (GameLoop)**: the leader simulates all AI cars inside `mode.fixedUpdate` (rAF-driven). If a leader's window is
  minimized and Chromium stops rAF, its AI cars freeze for everyone (session timeouts still run — they self-tick).
  `backgroundThrottling:false` is set, which should keep rAF alive; if not, drive `GameLoop` from a `setInterval` while
  `document.hidden`.
* **LEAD (main.cjs)**: several local instances share Chromium's GPU cache dir → harmless `persistent_cache … being used
  by another process` errors on stderr in multi-instance tests.

## Known issues / limits

* Full mesh: every peer sends its own car to every other peer (~400–600 kbps upload per peer at 20 players, leader with
  many AI cars up to ~2.4 Mbps before the rate adapts down). Fine for home connections; no server-side fan-out.
* trystero 0.27 only ships nostr signaling (no mqtt/torrent). Symmetric NATs on both ends without TURN can fail
  over internet → users can use LAN, Tailscale/ZeroTier (direct `ip:port`), or port-forward UDP 47810.
* Windows Firewall may prompt on first launch; if denied, LAN discovery/direct UDP won't work (internet still does).
* Relay is one hop (peers that share no common neighbour can't talk; with LAN + internet + gossip this is rare).
* Results ranking for races uses reported finish times; non-finishers are ranked after finishers by reported rank —
  modes should report a rank for non-finished cars at the end if they want "positions at time-out".
