// STUB (owned by NET agent): replicated session/lobby/tournament state machine.
// Offline single-player and online multiplayer MUST use the same Session code path.
//
// State (replicated to every peer; any peer can become leader and continue from it):
//   state = {
//     id, leaderId, phase: 'lobby'|'loading'|'countdown'|'running'|'results'|'podium',
//     players: { [playerId]: Player },
//     playlist: EventDef[], eventIndex: number,
//     event: { def: EventDef, index, loadAt, startAt } | null,   // startAt in net.time() ms
//     results: Result[] | null,           // results of the current/last event
//     standings: { [playerId]: points },  // tournament points
//     options: { aiCount, laps, maxPlayers, tournamentLength, ... }
//   }
//   Player = { id, name, carId, color, isAI, ownerId (who simulates this car; AI -> leader), connected, ready, loaded, finished, joinedAt, spectator }
//   EventDef = { kind: 'race'|'derby'|'stunt', trackId, stuntId?, laps?, seed, name }
//   Result = { playerId, rank, time?, score?, laps?, wrecks?, dnf?, detail? }
//
// API:
//   session.localId, session.state, session.isLeader, session.localPlayer, session.isOnline
//   session.startOffline({aiCount, playlist?})     // single player: immediately usable; leader = local
//   await session.host() / await session.join(code) / session.leave()
//   session.setLocalPlayer({name, carId, color}) ; session.setReady(bool)
//   session.startTournament() (leader) ; session.startEvent(def) (leader; quick single event)
//   session.reportLoaded() ; session.reportResult(result) ; session.reportFinished()
//   session.returnToLobby() (leader) ; session.update(dt)  (called every frame by Game; drives timeouts)
// Bus events emitted:
//   'session:changed' {state}
//   'session:load-event' {event}          -> Game loads the mode, then calls session.reportLoaded()
//   'session:start-event' {event}         -> Game calls mode.start(event.startAt)
//   'session:results' {results, standings, final}
//   'session:lobby' {}                    -> back to lobby screen
//   'session:ended' {reason}              -> back to main menu
//   'session:leader-changed' {leaderId}
import { bus } from '../core/events.js';
import { settings } from '../core/settings.js';
import { makeRng } from '../core/rng.js';
import { CAR_SPECS, CAR_COLORS } from '../vehicle/specs.js';

const AI_NAMES = ['Dirk Dynamo', 'Lars Lugnut', 'Vicky Vroom', 'Big Earl', 'Sunny Sixpack', 'Moe Mangle', 'Tex Torque', 'Rita Rampage', 'Slim Pickens', 'Ozzy Oilpan', 'Gus Guzzler', 'Wanda Wreck', 'Hank Hubcap', 'Bjorn Burnout', 'Candy Crash', 'Rod Rust', 'Patty Piston', 'Duke Dent', 'Kurt Krankshaft', 'Mo Mayhem'];

export class Session {
  constructor(net) {
    this.net = net;
    this.localId = net.localId;
    this.state = null;
    this.isOnline = false;
  }
  get isLeader() { return !this.state || this.state.leaderId === this.localId; }
  get localPlayer() { return this.state?.players[this.localId]; }

  _newState() {
    return {
      id: Math.random().toString(36).slice(2), leaderId: this.localId, phase: 'lobby',
      players: {}, playlist: [], eventIndex: -1, event: null, results: null, standings: {},
      options: { aiCount: 7, laps: 3, maxPlayers: 20, tournamentLength: 5 },
    };
  }

  startOffline({ aiCount = 7 } = {}) {
    this.isOnline = false;
    this.state = this._newState();
    this.state.options.aiCount = aiCount;
    this.state.players[this.localId] = {
      id: this.localId, name: settings.playerName, carId: settings.carId, color: settings.carColor,
      isAI: false, ownerId: this.localId, connected: true, ready: true, loaded: false, finished: false, joinedAt: Date.now(),
    };
    this._fillAI();
    this._changed();
  }

  _fillAI() {
    const s = this.state;
    for (const id of Object.keys(s.players)) if (s.players[id].isAI) delete s.players[id];
    const humans = Object.values(s.players).filter((p) => !p.isAI).length;
    const n = Math.max(0, Math.min(s.options.aiCount, s.options.maxPlayers - humans));
    const rng = makeRng(s.id);
    const names = rng.shuffle([...AI_NAMES]);
    for (let i = 0; i < n; i++) {
      const id = 'ai' + i;
      s.players[id] = { id, name: names[i % names.length], carId: rng.pick(CAR_SPECS).id, color: rng.pick(CAR_COLORS), isAI: true, ownerId: s.leaderId, connected: true, ready: true, loaded: true, finished: false, joinedAt: 0 };
    }
  }

  async host() { this.startOffline(); return { ok: true, roomCode: 'OFFLINE' }; }
  async join(code) { return { ok: false, error: 'Multiplayer not available in this build' }; }
  leave() { this.state = null; bus.emit('session:ended', { reason: 'left' }); }

  setLocalPlayer(info) { const p = this.localPlayer; if (p) Object.assign(p, info); this._changed(); }
  setReady(r) { const p = this.localPlayer; if (p) p.ready = r; this._changed(); }

  /** Leader: start a single event right now. */
  startEvent(def) {
    const s = this.state;
    s.event = { def: { seed: Math.floor(Math.random() * 1e9), ...def }, index: s.eventIndex, loadAt: this.net.time(), startAt: null };
    s.phase = 'loading';
    s.results = null;
    for (const p of Object.values(s.players)) { p.loaded = p.isAI; p.finished = false; }
    this._changed();
    bus.emit('session:load-event', { event: s.event });
  }

  startTournament() {
    const s = this.state;
    s.playlist = [
      { kind: 'race', trackId: 'downtown', laps: 3, name: 'Neon Downtown' },
    ];
    s.eventIndex = 0;
    this.startEvent(s.playlist[0]);
  }

  reportLoaded() {
    const s = this.state; if (!s) return;
    const p = this.localPlayer; if (p) p.loaded = true;
    if (s.phase === 'loading' && Object.values(s.players).every((x) => x.loaded || !x.connected)) {
      s.event.startAt = this.net.time() + 3500; // countdown
      s.phase = 'countdown';
      this._changed();
      bus.emit('session:start-event', { event: s.event });
    }
  }

  reportResult(result) {
    const s = this.state; if (!s) return;
    s.results = s.results || [];
    s.results = s.results.filter((r) => r.playerId !== result.playerId);
    s.results.push(result);
  }

  /** Called by the mode when the whole event is over (offline stub: immediately). */
  reportFinished() {
    const s = this.state; if (!s) return;
    s.phase = 'results';
    this._changed();
    bus.emit('session:results', { results: s.results || [], standings: s.standings, final: true });
  }

  returnToLobby() { const s = this.state; if (!s) return; s.phase = 'lobby'; s.event = null; this._changed(); bus.emit('session:lobby', {}); }

  update(dt) {
    if (this.state && this.state.phase === 'countdown' && this.net.time() >= this.state.event.startAt) { this.state.phase = 'running'; this._changed(); }
  }

  _changed() { bus.emit('session:changed', { state: this.state }); }
}
