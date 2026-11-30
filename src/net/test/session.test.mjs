// Session logic tests: election, migration, never-stuck timeouts, split-brain heal. Run: node src/net/test/session.test.mjs
import { SimNet, assert, runTests } from './sim.mjs';
import { SessionCore, TIMING } from '../SessionCore.js';
import { EventBus } from '../../core/events.js';
import { makeRng } from '../../core/rng.js';

const CATALOG = () => ({
  circuits: [{ id: 'downtown', name: 'Neon Downtown' }, { id: 'suburbs', name: 'Maple Heights' }, { id: 'docks', name: 'Rustwater Docks' }],
  arenas: [{ id: 'scrapbowl', name: 'The Scrapbowl' }],
  derbies: [{ kind: 'derby', trackId: 'scrapbowl', name: 'SCRAPBOWL BRAWL' }],
  stunts: [{ kind: 'stunt', stuntId: 'longjump', name: 'AIR MAIL' }],
});

let sidCounter = 0;

/** A peer = sim node + Net-like adapter + SessionCore + a fake "Game" that loads events after `loadMs`. */
class Peer {
  constructor(world, addr, id, name, { loadMs = 300, noLoad = false } = {}) {
    this.world = world; this.addr = addr; this.id = id; this.name = name;
    this.bus = new EventBus();
    this.events = [];
    this.node = world.net.addNode(addr, id, { emit: (t, p) => this.bus.emit(t, p), name });
    const core = this.node.core;
    const self = this;
    this.netApi = {
      localId: id, inRoom: false, roomCode: null,
      time: () => core.time(), localTime: () => core.localNow(),
      broadcast: (c, d, o) => core.broadcast(c, d, o), send: (p, c, d, o) => core.send(p, c, d, o), on: (c, f) => core.on(c, f),
      isConnected: (x) => core.isConnected(x), connectedPeerIds: () => core.connectedPeerIds(),
      setTimeMaster: (x) => core.setTimeMaster(x), setAdvert() {}, setName() {},
      async hostRoom() { core.setRoom('ROOMA'); this.inRoom = true; this.roomCode = 'ROOMA'; return 'ROOMA'; },
      async joinRoom() { return { ok: true }; },
      leaveRoom() { core.clearRoom(); this.inRoom = false; this.roomCode = null; },
    };
    this.session = new SessionCore(this.netApi, {
      bus: this.bus, settings: { playerName: name, carId: 'brute', carColor: '#ff0000' }, makeRng,
      carSpecs: [{ id: 'brute' }, { id: 'vandal' }], carColors: ['#ff0000', '#00ff00'], aiNames: ['Bot A', 'Bot B', 'Bot C', 'Bot D'],
      catalog: CATALOG, protocol: 1, version: 'test', log: false, randomId: () => 'sess' + (++sidCounter),
    });
    this.pending = [];
    this.loadMs = loadMs; this.noLoad = noLoad;
    for (const ev of ['session:load-event', 'session:start-event', 'session:results', 'session:lobby', 'session:podium', 'session:leader-changed', 'ui:message']) {
      this.bus.on(ev, (p) => {
        this.events.push({ ev, t: world.net.now, p });
        if (ev === 'session:load-event' && !self.noLoad) self.later(self.loadMs, () => self.session.reportLoaded());
      });
    }
  }
  later(ms, fn) { this.pending.push({ at: this.world.net.now + ms, fn }); }
  step(now) {
    const due = this.pending.filter((x) => x.at <= now); this.pending = this.pending.filter((x) => x.at > now);
    for (const d of due) d.fn();
    this.session.tick();
  }
  get s() { return this.session.state; }
  count(ev) { return this.events.filter((e) => e.ev === ev).length; }
  async host() { await this.session.host(); }
  join(hostAddr) {
    const core = this.node.core;
    core.setRoom('ROOMA'); this.netApi.inRoom = true; this.netApi.roomCode = 'ROOMA';
    core.addProbe(this.node.transport, hostAddr, 'lan');
    this.session._enterJoined();
  }
}

class World {
  constructor(opts = {}) { this.net = new SimNet({ seed: opts.seed || 7, loss: opts.loss ?? 0.02, latency: 20, jitter: opts.jitter ?? 30 }); this.peers = []; }
  add(addr, id, name, o) { const p = new Peer(this, addr, id, name, o); this.peers.push(p); return p; }
  kill(p) { this.net.removeNode(p.addr); this.peers = this.peers.filter((x) => x !== p); p.session.dispose(); }
  run(ms) { this.net.run(ms, 20, (now) => { for (const p of this.peers) p.step(now); }); }
}

async function lobbyOf(n, opts = {}) {
  const w = new World(opts);
  const peers = [];
  const H = w.add('H', 'host', 'Hosty');
  await H.host();
  peers.push(H);
  w.run(100);
  for (let i = 1; i < n; i++) { const p = w.add('P' + i, 'peer' + i, 'Peer' + i, opts.peerOpts?.[i]); p.join('H'); peers.push(p); w.run(400); }
  w.run(3000);
  return { w, peers };
}

const leaderOf = (peers) => peers.map((p) => p.s?.leaderId);

const tests = [
  ['4 peers join; deterministic leader; everyone has the full state', async () => {
    const { peers } = await lobbyOf(4);
    for (const p of peers) {
      assert(p.s && Object.keys(p.s.players).filter((id) => !p.s.players[id].isAI).length === 4, p.id + ' sees 4 humans');
      assert(p.s.leaderId === 'host', p.id + ' leader=' + p.s.leaderId);
    }
    const v = peers[0].s.v;
    assert(peers.every((p) => p.s.v === v), 'same version ' + peers.map((p) => p.s.v));
    assert(peers[1].session.joinedAt > peers[0].session.joinedAt, 'joinedAt order');
  }],

  ['tournament: deterministic mixed playlist, everyone loads same event, straggler timeout', async () => {
    const { w, peers } = await lobbyOf(4, { peerOpts: { 3: { noLoad: true } } });
    const [H, , , S] = peers;
    H.session.startTournament({ tournamentLength: 5 });
    const pl = H.s.playlist;
    assert(pl.length === 5 && pl[0].kind === 'race', 'playlist ' + pl.map((e) => e.kind));
    assert(new Set(pl.map((e) => e.kind)).size === 3, 'mix of race/derby/stunt: ' + pl.map((e) => e.kind));
    assert(JSON.stringify(H.session.makePlaylist('x')) === JSON.stringify(H.session.makePlaylist('x')), 'deterministic');
    w.run(2000);
    for (const p of peers) assert(p.count('session:load-event') === 1 && p.s.event.def.seed === pl[0].seed, p.id + ' loads event');
    assert(H.s.phase === 'loading', 'waiting for straggler: ' + H.s.phase);
    assert(H.s.players[S.id].ownerId === 'host', 'straggler car driven by leader until loaded');
    w.run(TIMING.loadTimeoutMs);
    assert(['countdown', 'running'].includes(H.s.phase), 'loading timeout -> started: ' + H.s.phase);
    for (const p of peers) assert(p.count('session:start-event') === 1, p.id + ' got start-event');
    S.session.reportLoaded();
    w.run(1500);
    assert(H.s.players[S.id].ownerId === S.id, 'late loader reclaims its car');
    w.run(5000);
    assert(peers.every((p) => p.s.phase === 'running'), 'running everywhere: ' + peers.map((p) => p.s.phase));
  }],

  ['ONE EVENT lobby format: host picks type + track, everyone sees it and loads exactly that event, then back to lobby', async () => {
    const { w, peers } = await lobbyOf(3);
    const [H, A] = peers;
    H.session.setOptions({ format: 'single', single: { kind: 'race', trackId: 'docks', laps: 4 } });
    w.run(1500);
    for (const p of peers) assert(p.s.options.format === 'single' && p.s.options.single?.trackId === 'docks', p.id + ' sees the single-event option');
    assert(!A.session.setOptions({ format: 'cup' }) && H.s.options.format === 'single', 'followers cannot change the format');
    H.session.startTournament();
    assert(H.s.playlist.length === 1, 'one-event playlist: ' + H.s.playlist.length);
    const d = H.s.event.def;
    assert(d.kind === 'race' && d.trackId === 'docks' && d.laps === 4 && d.seed > 0, 'event def ' + JSON.stringify(d));
    w.run(2000);
    for (const p of peers) assert(p.s.event?.def?.trackId === 'docks', p.id + ' loads docks');
    // derby arena + stunt picks, unknown ids fall back to the catalog
    H.session.setOptions({ single: { kind: 'derby', trackId: 'scrapbowl' } });
    assert(JSON.stringify(H.session.singleEventDef()) === JSON.stringify({ kind: 'derby', trackId: 'scrapbowl', name: 'The Scrapbowl' }), 'derby def ' + JSON.stringify(H.session.singleEventDef()));
    H.session.setOptions({ single: { kind: 'stunt', stuntId: 'nope' } });
    assert(H.session.singleEventDef().stuntId === 'longjump', 'unknown stunt falls back');
    H.session.setOptions({ single: { kind: 'race', trackId: 'atlantis' } });
    assert(H.session.singleEventDef().trackId === 'downtown', 'unknown track falls back');
    // cup format still builds the mixed playlist
    H.session.setOptions({ format: 'cup' });
    assert(H.session.makePlaylist('z').length === H.s.options.tournamentLength, 'cup playlist length');
  }],

  ['leader killed mid-race: instant deterministic takeover, race continues, AI + orphan car reassigned', async () => {
    const { w, peers } = await lobbyOf(4);
    const [H, A, B, C] = peers;
    H.session.startEvent({ kind: 'race', trackId: 'downtown', laps: 2 });
    w.run(8000);
    assert(peers.every((p) => p.s.phase === 'running'), 'running');
    const seed = H.s.event.def.seed;
    A.session.reportResult({ playerId: A.id, rank: 1, time: 100 });
    w.run(1000);
    w.kill(H);
    w.run(7000);
    for (const p of [A, B, C]) {
      assert(p.s.leaderId === A.id, p.id + ' new leader ' + p.s.leaderId);
      assert(p.s.phase === 'running' && p.s.event.def.seed === seed, p.id + ' same race still running');
      assert(p.count('session:load-event') === 1, 'no reload');
    }
    const s = A.s;
    assert(!s.players.host.connected && s.players.host.ownerId === A.id, 'old leader car -> new leader AI');
    // CPU cars are spread across the remaining humans (sorted id), not piled on the new leader
    const ai = Object.values(s.players).filter((p) => p.isAI);
    assert(ai.length >= 3, 'ai present ' + ai.length);
    assert(s.players.ai0.ownerId === A.id && s.players.ai1.ownerId === B.id && s.players.ai2.ownerId === C.id, 'AI spread ' + ai.map((p) => p.id + '=' + p.ownerId).join(','));
    for (const peer of [B, C]) for (const a of ai) assert(peer.s.players[a.id].ownerId === s.players[a.id].ownerId, peer.id + ' agrees on ' + a.id);
    assert((s.results || []).some((r) => r.playerId === A.id), 'results survive migration');
    B.session.reportResult({ playerId: B.id, rank: 2, time: 110 });
    w.run(1000);
    A.session.reportFinished();
    w.run(1000);
    for (const p of [A, B, C]) assert(p.s.phase === 'results' && p.count('session:results') === 1, p.id + ' results');
    const r = A.s.results;
    assert(r[0].playerId === A.id && r[1].playerId === B.id, 'ranked by time');
    assert(r.find((x) => x.playerId === 'host').dnf, 'missing = DNF');
    assert(r[0].points > r[1].points && A.s.standings[A.id] === r[0].points, 'points + standings');
    assert(A.s.deadline > A.netApi.time(), 'results deadline exposed');
    w.run(TIMING.resultsMs + 1500);
    assert(A.s.phase === 'lobby' && B.count('session:lobby') === 1, 'single event -> lobby after results timeout: ' + A.s.phase);
  }],

  ['non-leader drops -> AI takeover; reconnect with same id reclaims slot', async () => {
    const { w, peers } = await lobbyOf(3);
    const [H, A, B] = peers;
    H.session.startEvent({ kind: 'race', trackId: 'downtown' });
    w.run(8000);
    w.kill(B);
    w.run(6500);
    assert(!H.s.players[B.id].connected && H.s.players[B.id].ownerId === 'host', 'dropped car -> leader');
    assert(A.s.players[B.id].ownerId === 'host', 'replicated');
    assert(H.s.phase === 'running', 'race continues');
    const B2 = w.add('P2', B.id, 'Peer2-again');
    B2.join('H');
    w.run(4000);
    assert(B2.s && B2.s.players[B.id], 'readmitted');
    assert(H.s.players[B.id].connected, 'connected again');
    assert(B2.count('session:load-event') === 1 && B2.count('session:start-event') === 1, 'rejoiner loads running event');
    w.run(2000);
    assert(H.s.players[B.id].ownerId === B.id, 'car ownership back after loading');
    assert(!H.s.players[B.id].spectator, 'participant (its car exists)');
    assert(H.s.leaderId === 'host', 'rejoin does not steal leadership');
  }],

  ['restarted former leader rejoins without stealing leadership back', async () => {
    const { w, peers } = await lobbyOf(3);
    const [H, A, B] = peers;
    H.session.startEvent({ kind: 'race', trackId: 'downtown' });
    w.run(8000);
    w.kill(H);
    w.run(7000);
    assert(A.s.leaderId === A.id, 'A leads');
    const H2 = w.add('H', 'host', 'Hosty-again');
    H2.join('P1');
    w.run(5000);
    for (const p of [A, B, H2]) assert(p.s.leaderId === A.id, p.id + ' leader still A: ' + p.s.leaderId);
    assert(H2.s.players.host.connected && A.s.players.host.joinedAt > A.s.players[A.id].joinedAt, 'readmitted behind A');
    assert(H2.count('session:load-event') === 1 && A.count('session:leader-changed') === 1, 'no extra migrations: loads=' + H2.count('session:load-event') + ' A.leaderChanges=' + A.count('session:leader-changed') + ' ' + JSON.stringify(A.events.filter((e) => e.ev === 'session:leader-changed').map((e) => e.p)));
  }],

  ['mid-event joiner spectates until next event', async () => {
    const { w, peers } = await lobbyOf(2);
    const [H] = peers;
    H.session.startTournament({ tournamentLength: 2 });
    w.run(8000);
    const L = w.add('P9', 'late', 'Latecomer'); L.join('H');
    w.run(3000);
    assert(L.s.players.late.spectator === true, 'spectator');
    assert(L.count('session:load-event') === 1, 'loads event to watch');
    H.session.reportFinished();
    w.run(TIMING.resultsMs + 3000);
    assert(H.s.eventIndex === 1 && H.s.players.late.spectator === false, 'participant in next event');
    assert(H.s.event.participants.includes('late'), 'in participants');
  }],

  ['everyone else leaves -> continue alone with AI', async () => {
    const { w, peers } = await lobbyOf(3);
    const [H, A, B] = peers;
    H.session.startEvent({ kind: 'race', trackId: 'downtown' });
    w.run(8000);
    w.kill(H); w.kill(B);
    w.run(7000);
    assert(A.s.leaderId === A.id && A.s.phase === 'running', 'alone and still racing');
    assert(Object.values(A.s.players).every((p) => p.ownerId === A.id), 'owns every car');
    A.session.reportFinished();
    w.run(500);
    assert(A.s.phase === 'results', 'can finish');
  }],

  ['never stuck: hard time limit, all-ready autostart, results/podium auto-advance', async () => {
    const { w, peers } = await lobbyOf(2);
    const [H, A] = peers;
    H.session.setReady(true); A.session.setReady(true);
    w.run(1000);
    assert(H.s.autoStartAt && H.s.deadlineKind === 'autostart', 'autostart armed');
    A.session.setReady(false); w.run(1000);
    assert(!H.s.autoStartAt, 'unready disarms');
    A.session.setReady(true); w.run(TIMING.autoStartMs + 1500);
    assert(H.s.phase !== 'lobby' && H.s.playlist.length > 1, 'auto-started tournament: ' + H.s.phase);
    H.session.setOptions({}); // no-op
    // make the remaining tournament short: skip to last event
    H.s.playlist = H.s.playlist.slice(0, 2);
    w.run(8000);
    assert(H.s.phase === 'running', 'running');
    const limit = H.s.event.endBy - H.netApi.time();
    w.run(limit + 1000);
    assert(H.s.phase === 'results' && H.s.finishReason === 'timeout', 'hard time limit -> results');
    assert(H.s.results.every((r) => r.dnf), 'nobody reported -> all DNF');
    w.run(TIMING.resultsMs + 9000);
    assert(H.s.eventIndex === 1 && H.s.phase === 'running', 'next event auto: ' + H.s.phase);
    H.session.reportFinished();
    w.run(TIMING.resultsMs + 1000);
    assert(H.s.phase === 'podium' && A.count('session:podium') === 1, 'podium after last event: ' + H.s.phase);
    w.run(TIMING.podiumMs + 1000);
    assert(H.s.phase === 'lobby' && A.s.phase === 'lobby', 'back to lobby');
    assert(!H.s.players[A.id].ready, 'ready reset in lobby');
  }],

  ['leader leaves during countdown: countdown completes on the new leader', async () => {
    const { w, peers } = await lobbyOf(3);
    const [H, A, B] = peers;
    H.session.startEvent({ kind: 'race', trackId: 'docks' });
    w.run(800);
    assert(H.s.phase === 'loading' || H.s.phase === 'countdown', H.s.phase);
    while (H.s.phase !== 'countdown') w.run(50);
    const startAt = H.s.event.startAt;
    H.netApi.leaveRoom(); // graceful leave (bye)
    w.kill(H);
    w.run(500);
    assert(A.s.leaderId === A.id && B.s.leaderId === A.id, 'graceful leave -> immediate migration');
    w.run(5000);
    assert(A.s.phase === 'running' && A.s.event.startAt === startAt, 'same countdown, running');
  }],

  ['split brain: two partitions elect two leaders, heal resolves to one', async () => {
    const { w, peers } = await lobbyOf(4);
    const [H, A, B, C] = peers;
    w.net.block('H', 'P2'); w.net.block('H', 'P3'); w.net.block('P1', 'P2'); w.net.block('P1', 'P3');
    w.run(9000);
    assert(H.s.leaderId === 'host' && A.s.leaderId === 'host', 'side 1 leader host');
    assert(B.s.leaderId === B.id && C.s.leaderId === B.id, 'side 2 leader ' + B.s.leaderId + '/' + C.s.leaderId);
    B.session.setOptions({ laps: 7 });
    w.net.heal();
    w.run(8000);
    for (const p of peers) assert(p.s.leaderId === 'host', p.id + ' leader after heal ' + p.s.leaderId);
    const sid = H.s.id;
    for (const p of peers) assert(p.s.id === sid, 'same session');
    for (const p of peers) assert(Object.values(p.s.players).filter((x) => !x.isAI && x.connected).length === 4, p.id + ' all connected');
  }],

  ['new leader missed the last update -> adopts the higher version from a follower', async () => {
    const { w, peers } = await lobbyOf(3, { loss: 0, jitter: 0 });
    const [H, A, B] = peers;
    w.net.block('H', 'P1'); // A (next in line) will miss H's last change
    H.session.setOptions({ laps: 9, tournamentLength: 7 });
    w.run(60);
    assert(B.s.options.laps === 9 && A.s.options.laps !== 9, 'only B got it');
    w.kill(H);
    w.run(8000);
    assert(A.s.leaderId === A.id && B.s.leaderId === A.id, 'A leads');
    assert(A.s.options.laps === 9 && A.s.options.tournamentLength === 7, 'A adopted the newer copy: laps=' + A.s.options.laps);
    assert(B.s.options.laps === 9 && A.s.v === B.s.v, 'converged v=' + A.s.v + '/' + B.s.v);
  }],

  ['chaos: 6 peers, 15% loss, 120 ms jitter, random kills/rejoins/partitions through a tournament', async () => {
    const { w, peers } = await lobbyOf(6, { loss: 0.15, jitter: 120, seed: +(process.env.CHAOS_SEED || 99) });
    let rnd = 12345 + +(process.env.CHAOS_SEED || 0); const r = () => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return rnd / 0x7fffffff; };
    const leader = () => w.peers.find((p) => p.s && p.session.isLeader && p.s.players[p.id]);
    leader().session.startTournament({ tournamentLength: 3 });
    const pool = new Map(peers.map((p) => [p.id, p]));
    const stats = { kills: 0, rejoins: 0, partitions: 0, leaders: new Set() };
    for (let round = 0; round < 14; round++) {
      w.run(6000);
      const alive = w.peers;
      const x = r();
      if ((round === 2 || round === 7) && alive.length > 2) { const v = leader(); if (v) { w.kill(v); stats.kills++; pool.delete(v.id); pool.set('dead:' + v.id, v); } } else if (false) { const v = null; pool.delete(v.id); pool.set('dead:' + v.id, v); } // leader crash
      else if (x < 0.3 && alive.length > 2) { const v = alive[Math.floor(r() * alive.length)]; w.kill(v); stats.kills++; pool.delete(v.id); pool.set('dead:' + v.id, v); }
      else if (x < 0.55) { const dead = [...pool.keys()].filter((k) => k.startsWith('dead:')); if (dead.length) { const k = dead[0]; const old = pool.get(k); pool.delete(k); const n = w.add(old.addr, old.id, old.name); n.join(w.peers[0].addr); pool.set(n.id, n); stats.rejoins++; } }
      else if (x < 0.7 && alive.length > 2) { w.net.block(alive[0].addr, alive[1].addr); stats.partitions++; }
      else w.net.heal();
      const L = leader();
      if (L) stats.leaders.add(L.id + ':' + L.s.eventIndex + ':' + L.s.phase);
      if (L && L.s.phase === 'running' && r() < 0.5) L.session.reportFinished();
      for (const p of w.peers) if (p.s && p.s.phase === 'running' && r() < 0.3) p.session.reportResult({ playerId: p.id, rank: 1, time: 50 + r() * 20 });
    }
    w.net.heal();
    w.run(15000);
    // allow in-flight transitions (lossy links) to land
    for (let k = 0; k < 5 && new Set(w.peers.filter((p) => p.s).map((p) => p.s.phase + p.s.leaderId)).size > 1; k++) w.run(1000);
    const live = w.peers.filter((p) => p.s && p.s.players[p.id]);
    assert(live.length >= 2, 'some peers alive');
    const lids = new Set(live.map((p) => p.s.leaderId));
    assert(lids.size === 1, 'one leader: ' + [...lids]);
    const phases = new Set(live.map((p) => p.s.phase));
    if (phases.size > 1 && process.env.CHAOS_DEBUG) for (const p of live) console.log('   ', p.id, 'lid', p.s.leaderId, p.s.phase, 'v', p.s.v, 'sid', p.s.id, 'conn', p.node.core.connectedPeerIds().join(','), 'ja', p.session.joinedAt, 'lastState', p.session._lastStateAt, 'now', p.netApi.time());
    assert(phases.size === 1 || (phases.size === 2 && phases.has('countdown') && phases.has('running')), 'same phase: ' + [...phases]);
    const L = leader();
    // and the session can still finish/advance from here
    for (let k = 0; k < 6 && L.s.phase !== 'lobby'; k++) { if (L.s.phase === 'running') L.session.reportFinished(); w.run(TIMING.resultsMs + 6000); if (L.s.phase === 'podium') w.run(TIMING.podiumMs + 1000); }
    assert(['lobby', 'loading', 'countdown', 'running', 'results'].includes(L.s.phase), 'progressing: ' + L.s.phase);
    console.log(`       (kills=${stats.kills} rejoins=${stats.rejoins} partitions=${stats.partitions}; leader:event:phase samples=${[...stats.leaders].join(' ')})`);
  }],

  ['room full + chat', async () => {
    const w = new World();
    const H = w.add('H', 'host', 'Hosty'); await H.host();
    H.session.setOptions({ maxPlayers: 2 });
    const A = w.add('P1', 'a', 'A'); A.join('H'); w.run(2000);
    const B = w.add('P2', 'b', 'B'); B.join('H'); w.run(3000);
    assert(A.s && A.s.players.a, 'A admitted');
    assert(B.session._joinErr && /full/i.test(B.session._joinErr), 'B rejected: ' + B.session._joinErr);
    const chats = [];
    H.bus.on('net:chat', (c) => chats.push(c));
    A.session.sendChat('hello there');
    w.run(500);
    assert(chats.length === 1 && chats[0].name === 'A' && chats[0].text === 'hello there', 'chat');
    const ended = [];
    A.bus.on('session:ended', (e) => ended.push(e));
    assert(H.session.kick('a'), 'kick');
    w.run(1000);
    assert(!H.s.players.a && ended.length === 1 && /kicked/i.test(ended[0].reason) && !A.session.isOnline, 'kicked: ' + JSON.stringify(ended));
  }],

  ['20 players: join, tournament start, state bandwidth stays sane', async () => {
    const { w, peers } = await lobbyOf(20, { loss: 0.02, jitter: 20 });
    for (const p of peers) assert(p.s && Object.values(p.s.players).filter((x) => !x.isAI).length === 20, p.id + ' sees 20 humans');
    assert(Object.values(peers[0].s.players).filter((x) => x.isAI).length === 0, 'no room for AI');
    const b0 = w.net.bytes;
    peers[0].session.startTournament();
    w.run(10000);
    for (const p of peers) assert(p.s.phase === 'running' || p.s.phase === 'countdown', p.id + ' phase ' + p.s.phase);
    const kbPerSec = (w.net.bytes - b0) / 10 / 1024;
    const perPeerKbps = kbPerSec * 1024 * 8 / 1000 / 20;
    assert(perPeerKbps < 250, 'per-peer upload for session+heartbeats ' + perPeerKbps.toFixed(0) + ' kbps');
    console.log('       (20-peer mesh, session + heartbeats: ' + perPeerKbps.toFixed(0) + ' kbps upload per peer)');
  }],

  ['quiet running event: no periodic full-state resends; follower clock jump does not silence heal/summaries', async () => {
    // FIX-NETVIS: followers pulled a full snapshot every ~4 s of a quiet race (state unchanged != state missing), and a
    // follower whose clock jumped back at its first sync stopped healing/summarizing for that long (net.time throttles).
    const { w, peers } = await lobbyOf(3);
    const [H, A, B] = peers;
    H.session.startEvent({ kind: 'race', trackId: 'downtown', laps: 3 });
    w.run(8000);
    assert(peers.every((p) => p.s.phase === 'running'), 'running: ' + peers.map((p) => p.s.phase));
    let fulls = 0;
    const orig = H.node.core.send.bind(H.node.core);
    H.node.core.send = (to, ch, d, o) => { if (ch === 'ses' && d && d.t === 'state') fulls++; return orig(to, ch, d, o); };
    w.run(20000);
    assert(fulls === 0, `leader sent ${fulls} full states during 20 s of a quiet race`);
    // follower's net clock jumps back 30 s (first sync after a late load): it must keep re-asserting 'loaded'
    A.session.reportLoaded();
    const realTime = A.netApi.time;
    let skew = 0; A.netApi.time = () => realTime() - skew;
    skew = 30000;
    H.s.players[A.id].loaded = false; H.session._applyOwnership(); H.session._changed(); // e.g. it dropped and came back
    w.run(3000);
    assert(H.s.players[A.id].loaded === true && H.s.players[A.id].ownerId === A.id, 'follower healed despite its clock jump: loaded=' + H.s.players[A.id].loaded + ' owner=' + H.s.players[A.id].ownerId);
    void B;
  }],

  ['offline path unchanged (single player, quick race)', async () => {
    const w = new World();
    const P = w.add('X', 'solo', 'Solo');
    P.session.startOffline({ aiCount: 5 });
    assert(P.session.isLeader && Object.keys(P.s.players).length === 6, 'offline players');
    P.session.startEvent({ kind: 'race', trackId: 'downtown', laps: 3 });
    w.run(1000);
    assert(P.s.phase === 'countdown' || P.s.phase === 'running', 'offline countdown');
    w.run(4000);
    P.session.reportResult({ playerId: 'solo', rank: 1, time: 50 });
    P.session.reportFinished();
    assert(P.s.phase === 'results' && P.count('session:results') === 1 && P.s.deadline === null, 'offline results, no auto-advance');
    P.session.advance();
    assert(P.s.phase === 'lobby', 'advance -> lobby');
  }],
];

runTests(tests);
