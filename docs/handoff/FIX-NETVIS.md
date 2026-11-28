# FIX-NETVIS: players sometimes can't see each other + multiplayer optimization (NET)

Branch `fix/netvis`. Product-owner report (multiplayer play-test): *"bättre optimering för multiplayer, ibland så syns
inte spelarna för varandra"*: better multiplayer optimization; sometimes players can't see each other.

**Files touched: only `src/net/*` (+ `src/net/test/*`).** No changes to Game.js, Mode.js, Car.js or any other module.
**PROTOCOL_VERSION not bumped.** Every wire change is backward compatible (details under "Wire format").

## How it was investigated

1. Added a diagnostic (`--netStats`, also on with `--stats`): every 2 s each peer logs what it sees of every remote car
   (details under "Diagnostics").
2. Added test-only impairment flags to simulate two real PCs on one machine: `--netClockSkew=<ms>`, `--netLoss`,
   `--netLag`, `--netJitter`, `--netBlackout=<s>:<dur>` (one-way outage). The key one is clock skew: two local instances
   share one wall clock, two real PCs don't. That's why "sometimes" never showed up in local tests.
3. Ran 2-instance scenarios (`scratch/nv.mjs`: race, derby, tournament, rejoin, host kill + rejoin, mid-event join, loss,
   one-way blackout, WebRTC-only), plus deterministic node probes for every suspect.

## Root causes (with evidence)

### 1. Replication timeline ran on the synchronized clock, which jumps (frozen / dropped remote cars)
`Replicator` stamped snapshots, timed arrivals and played back on `net.time()`. That clock **jumps by the two PCs'
clock difference** at the first sync after joining, and on big corrections (>400 ms). A peer whose first sync came
after its event had loaded (rejoin after a crash/timeout, mid-event join, or an event starting right after a join, with
the clock snapping again right after the blocking load) re-based every arrival time. A receiver whose clock jumped
back X s dropped every new snapshot as "older than the buffer" and held each remote car at its last buffered position
for about X s.

* Probe (`replicator.test.mjs`, "timelines survive clock jumps"): receiver clock jumps back 20 s: car **frozen 18.6 s,
  402 m behind** (before), **1.4 m (normal lag)** (after). Sender jump back 20 s: 4.0 s frozen (before), 0 (after).
* Real game, joiner restarted mid-race with a +7 s clock (t1): `[net] clock first-sync: -8390 ms`, `snap +1994`,
  `snap -419`, then `frozen=8 dropped=1899 lag8451`: all 8 remote cars frozen. After the fix (t6/t7): no frozen window.

Fix: all replication timing uses each machine's monotonic clock (`net.localTime()`). Arrival-based timelines never
needed the synchronized clock. If a sender's stamps go backwards by >1 s (restart / older build), that sender's
timeline is re-based.

### 2. Session throttles ran on the same jumping clock (own car stuck with the AI after a rejoin)
`SessionCore` used `net.time()` for its stopwatches: publish rate, 1 Hz summary, heal (re-asserting `loaded`, name,
ready, results), sync requests. After a backward jump of X s they all went silent for X s. Real game (t6): the
rejoined joiner had loaded at 34.3 s, but its "I have loaded" re-assertion stayed suppressed until 43.7 s (clock had
jumped back ~6.9 s), so its own car was driven by the host's AI for ~7 s. With PC clocks minutes apart, a joiner would
stop sending summaries and resync requests for minutes. Fix: `lnow()` (monotonic) for every throttle. Deadlines,
`joinedAt` and seeds stay on `net.time()` (they are shared values). Related fixes:

* the leader clears `loaded` when a human drops mid-event. A restarted client was handed its car on reconnect (stale
  flag) while it was still loading the event, so its car froze for everyone (an ownership flap in the host-kill run);
* `_enterJoined()` no longer wipes a state that was already adopted while the transport join was settling. It used to
  re-send a hello without `joinedAt`, so the leader took the car back (a 0.4 s ownership flap on every rejoin).

### 3. One-way transport outage with LAN + WebRTC (no fallback without a third peer)
Route choice was based on what *we* hear. If UDP works only one way (Windows firewall blocking inbound UDP on one PC)
while WebRTC works both ways, the peer that hears LAN kept sending over LAN into the void. With 2 peers there is no relay.
Probe (`src/net/test/oneway.mjs`): LAN A→B blocked: **B lost A for ~12 s, A got 27% / B got 16% of the other's
snapshots**, then recovery by luck when a probe expired. After: **100% / 100%, no outage.**
Fix (mesh.js): pings carry `hv` (the transports on which the sender hears the recipient). Routes prefer a transport
the peer confirms. If the peer hears us on nothing and nobody can relay, packets are sprayed over all known routes
until one is confirmed.

### 4. Stunt events show no other players, by design (likely what the owner noticed as "sometimes")
`StuntMode` runs **in parallel** (`src/modes/stunts/StuntMode.js` header: "Every peer runs its own local instance with
only the local player's car"). Others appear only as flags and on the leaderboard. In a tournament roughly every
3rd–4th event is a stunt, so players don't see each other's cars there. That fits "ibland". The tournament run (t2)
logs `cars=0 missing=1` on both peers for the whole stunt event. **Not changed** (MODES' design, outside NET scope).
Proposal for MODES below.

### Checked and not at fault
* Car spawning: cars are built from the session players at load. Late loaders get their car (the leader's AI keeps it
  warm until `loaded`). Mid-event joiners spectate by design, then race from the next event (verified, t9).
* Identity: `settings.js` keeps the instance suffix in memory only; `main.cjs` gives a second copy its own slot;
  `Net.sanitizeId`. Each PC has its own random id. No collision path found (only if someone copies their userData to
  another PC).
* Visibility flags: remote cars are drawn 100% of the time in every run (`drawn100%`). Ghost blinking restores
  `visible`. Derby knock-outs stay in the arena.
* Packet sizes: snapshots split at 12 cars per message (well under the MTU); trystero frames ≤16 KB.
* Leader migration / players in different phases: covered by the session tests and the host-kill run. No divergence seen.
* WebRTC-only play works (t8: 0 bad windows).

## Optimization (20 cars: host + joiner + 18 AI, derby, LAN; `--netStats`)

| | before (b1) | after (a2) | change |
|---|---|---|---|
| Host upload, avg (max) | 241 (308) kbps | 172 (184) kbps | **−29%** |
| Host snapshot payload | ~200 kbps | ~152 kbps | −24% |
| Host session JSON (`ses`) | 0.8 kbps + a **22 kbps burst every ~4 s** | 0.8 kbps flat | bursts gone |
| Joiner upload, avg | 35 kbps | 28 kbps | −20% |
| Joiner snapshot payload | 13.8 kbps | 10.2 kbps | −26% |
| Bytes per car per snapshot | 46 + id (+62 B JSON extras on change) | 38.9 | |
| One human car, one message (long id) | 75.4 B | 51.6 B | −32% |
| 20-peer session test (session + heartbeats per peer) | 157 kbps | 147 kbps | |
| Replicator CPU / net-layer main-thread share | 0.1–0.2 ms/step / ~0.8% | same | |

A/B on the same build at the same time (20-car races; `--netCompat` = old wire format): host wire 178–183 kbps (v2)
vs 212–247 kbps (compat). Extrapolated to a 20-human full mesh, one human's upload falls from ~540 to ~400 kbps.

What changed:
* **No full-state pull every 4 s.** During a quiet race, followers treated "no state for 4 s" as "state missing" and
  each pulled a full JSON snapshot (~5.5 KB at 20 cars). With 19 followers that is ~400 kbps on the leader's uplink.
  Now a leader summary with the same version confirms the follower's state.
* **snapcodec v2:** per-sender u8 car handle (id string only in 0.5 s keyframes); smallest-three quaternion (finer than
  v1: 0.0027° max); 24-bit 2 mm positions (f32 fallback beyond ±16 km); scraping in the fixed part. Gear, damage zones,
  detached parts, exploded and ejected go in a 9-byte binary slow block, sent on change plus a 0.5 s keyframe (was JSON
  "extras"). JSON remains only for future unknown fields.
* **Packet header:** `to` (~17 B) is omitted on a connected peer's live direct route. It is kept for relay, spray and
  stale routes, so a reused address can never misdeliver.
* **Smoothness:** snapshots are stamped with a step clock. After a hitch on the owner's PC the loop runs several steps
  at once, and wall-clock stamps made those snapshots look simultaneous to every peer (judder). Remote max per-step move
  with 120 ms owner hitches every 1.5 s: **0.99 m → 0.21 m** (smooth = 0.17 m). Separately, a backlog burst after a
  stall now keeps the newest snapshot of a timeline slot instead of the oldest.

## Diagnostics

`--netStats` (or `--stats`) logs every 2 s:
```
[net] peers=1 cars=20 remoteCars=19 visible=19 stale=0 frozen=0 never=0 hidden=0 off=0 missing=0 dropped=0
      kbps in/out=169.3/27.9 rep in/out=167.7/18.0 snapHz=25 rx=49.5/s delay=149ms(iv38,jit37) cpu rep=0.170ms/step
      net=0.84% wire up/down=27.4/176.4kbps pkt/s=32 tx[rep=10.1 ses=0.8 rev=0.7 ~p=0.7 ~q=0.5 ~g=0.2] extras=0.0kbps
      clock=synced(9ms) phase=running humans: Host=ok(age33,lag222,err1.5m,drawn100%,inView)
```
* Per remote car verdict: `never` (no snapshot yet), `stale<ms>` (nothing arrives), `frozen(lag,acc)` (packets arrive but
  are dropped or played back far in the past), `hidden` (not drawn), `off<m>` (proxy far from its target), `MISSING` (a
  participating human has no car). A 2 s grace applies after an ownership change, and 1 s after a car's first snapshot.
* `humans:` one verdict per human taking part in the event, so automated tests can grep `BAD` / `MISSING`.
  Stunt events print `parallel-event`.
* Clock jumps are logged: `[net] clock first-sync|snap: <ms>`.
* Test flags (Net.js): `--netClockSkew=<ms> --netLoss=<0..1> --netLag=<ms> --netJitter=<ms> --netBlackout=<s>:<dur>`;
  `--netCompat` (behave like an older build on the wire); `--host --ai=N` (CPU drivers in a test room, default 7).

## How to test

```
node src/net/test/mesh.test.mjs        # + LAN/WebRTC one-way firewall case (route confirmation)
node src/net/test/session.test.mjs     # + quiet race: no full-state resends; follower clock jump doesn't silence heal
node src/net/test/replicator.test.mjs  # + v2 codec, v2/v1 negotiation, clock jumps, sender hitches
node src/net/test/carnet.test.mjs
```
2-instance end-to-end (what I ran; scripts in the agent's `scratch/`, git-ignored):
```
host:   electron . --instance=nvh --name=Host --host --autostart=9 --autoevent=race:downtown --autodrive --netNoRtc --netStats --netFollow=3 --shot=scratch/h.png --shotAt=24 --quality=low --width=960 --height=540 --noAttract --timeout=120
joiner: electron . --instance=nvj --name=Joiner --join=<ROOM> --autodrive --netNoRtc --netStats --netClockSkew=6000 --netFollow=3 --shot=scratch/j.png --shotAt=24 --quality=low --width=960 --height=540 --noAttract --timeout=120
```
then `grep "\[net\] peers" | grep -c BAD` must be 0 during `phase=running` (apart from the expected `stale` windows
right after a peer is killed).

Final verification on the final build (`b1ad9d4`):

| Run | Result |
|---|---|
| race, joiner clock +6 s (f1) | host 17/17 windows ok, joiner 17/17 ok; screenshots from both sides show the other car |
| derby, joiner clock −6 s (f2) | 17/17 and 16/16 ok; screenshots from both sides show the other car |
| host killed mid-race, host restarts with +8 s clock and rejoins (f3) | joiner takes over at the 5 s timeout; rejoined host gets its car back 0.5 s after the join; 0 bad windows after the rejoin |
| derby 20 cars (a2) | 22/22 ok on both peers |
| earlier: rejoin (t7), mid-event join (t9), tournament race/stunt/derby (t2), 5% loss + 60±40 ms (t4), 7 s one-way blackout (t5), WebRTC only (t8) | all ok apart from expected transitions |
| offline quick race | unchanged, 59 fps |

## Wire format (for whoever merges other net work, e.g. auto-update)
* Mesh ping `~p` gained two optional fields: `hv` (string, the transports the sender hears the recipient on) and `c`
  (capabilities object, currently `{sv: 2}`). Read peers' capabilities with `net.peerCaps(id)`. **This is the place for
  further build/feature flags** (unknown keys are ignored).
* The packet `to` field may be `''` on live direct routes. Every build already decodes it ("for whoever receives it").
* `rep` payload: snapshot v2 (first byte `2`) is sent only when every connected peer advertises `caps.sv >= 2`;
  otherwise v1 exactly as before. v1 is still decoded.
* Unknown channels and message types remain ignored (`mesh._dispatch`, `SessionCore._onMsg`).
* New API: `net.localTime()` (monotonic ms), `net.peerCaps(id)`, `net.channelStats()`, `net.cpuStats()`. **Use
  `net.time()` only for shared deadlines; it can jump once per peer.**

## Known issues / proposals
* **Stunt events (MODES):** add ghost cars of the other humans. `StuntMode.load()` would add a non-colliding remote
  `Car` per other human player via `replicator.addCar(car, player.id)`, and the local stunt car to the Replicator
  (`replicator.addCar(localCar, localId)`) so it is sent. Collisions must be off for remote stunt cars and their
  ragdolls (statics only), so they can't knock over local pins or darts. Each player plays the same seeded layout, so
  the ghosts line up.
* **Same color for everyone by default:** every human defaults to the red 'brute' (`settings.carColor`). Name tags over
  remote human cars (UI) would make "where is my friend" much easier in a 20-car field.
* **Internet (WebRTC) data channel is ordered and reliable** (trystero's default `createDataChannel("data")`). Under
  packet loss, snapshots get head-of-line blocked and arrive in bursts. Possible follow-up in `rtc.js`: an extra
  *negotiated* unordered channel (`pc.createDataChannel('u', {negotiated: true, id: 9, ordered: false,
  maxRetransmits: 0})` on both sides via `room.getPeers()[id].connection`). Use it only after something has been
  received on it (older peers don't open it).
* **Jitter buffer under heavy machine load:** receiver frame stalls count as network jitter, so the delay climbs toward
  300 ms when a PC runs at 20–40 fps (seen on this busy test PC; ~70–120 ms at a steady 60 fps). It's safe, but remote
  cars lag more on slow PCs.
* The first clock sync right after a blocking load can be off by ~rtt/2 (seen −1.9 s, then corrected by a snap). It no
  longer affects replication or session throttles. Countdown/deadline display on that peer can be briefly off.
