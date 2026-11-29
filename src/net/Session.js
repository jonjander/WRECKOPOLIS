// SESSION (owned by NET agent): replicated session/lobby/tournament state machine.
// Offline single-player and online multiplayer use the same Session code path. Logic lives in SessionCore.js (pure,
// unit-tested under node); this file wires the real game dependencies (bus, settings, car/track catalogs, modes).
//
// State (replicated to every peer; any peer can become leader and continue from it):
//   state = {
//     id, v (version), leaderId, phase: 'lobby'|'loading'|'countdown'|'running'|'results'|'podium', online, roomCode,
//     players: { [playerId]: Player },
//     playlist: EventDef[], eventIndex: number,
//     event: { def: EventDef, index, loadAt, loadBy, startAt, endBy, participants: [playerId] } | null,  // times in net.time() ms
//     results: Result[] | null,           // results of the current/last event (final + ranked + points after the event)
//     standings: { [playerId]: points },  // tournament points
//     options: { aiCount, fillTo, laps, maxPlayers, tournamentLength, allowedKinds, format: 'cup'|'single', single: {kind, trackId, stuntId, laps}|null },
//     deadline, deadlineKind: 'autostart'|'loading'|'countdown'|'event'|'results'|'podium'|null,  // UI countdowns: (deadline - net.time())/1000
//     autoStartAt, lastFinal (results are the tournament's final ones)
//   }
//   Player = { id, name, carId, color, isAI, ownerId (who simulates this car; AI -> leader), connected, ready, loaded, finished, joinedAt, spectator }
//   EventDef = { kind: 'race'|'derby'|'stunt', trackId, stuntId?, laps?, seed, name }
//   Result = { playerId, rank, time?, score?, laps?, wrecks?, dnf?, detail?, name, points, isAI }
//
// API:
//   session.localId, session.state, session.isLeader, session.localPlayer, session.isOnline
//   session.startOffline({aiCount, playlist?})     // single player: immediately usable; leader = local
//   await session.host() -> {ok, roomCode, error?} / await session.join(code|'lan'|'ip:port') -> {ok, roomCode?, error?} / session.leave()
//   session.setLocalPlayer({name, carId, color}) ; session.setReady(bool)
//   session.startTournament(opts?) (leader) ; session.startEvent(def) (leader; quick single event)
//   session.setOptions({aiCount, fillTo, laps, maxPlayers, tournamentLength, allowedKinds}) (leader)
//   session.reportLoaded() ; session.reportResult(result) ; session.reportFinished()
//   session.advance() (leader: skip results/podium wait) ; session.secondsLeft() ; session.sendChat(text)
//   session.peerStats(playerId) -> {ping, via, connected}   (per-player ping/route for the lobby list)
//   session.kick(playerId) (leader) -> kicked client gets 'session:ended' {reason}; settings.lastRoom is set on host/join
//   session.returnToLobby() (leader) ; session.update(dt)  (called every frame by Game; also self-ticks every 100 ms)
// Bus events emitted:
//   'session:changed' {state}
//   'session:load-event' {event}          -> Game loads the mode, then calls session.reportLoaded()
//   'session:start-event' {event}         -> Game calls mode.start(event.startAt)
//   'session:results' {results, standings, final, deadline}
//   'session:podium' {standings, players, deadline}   (after the last tournament event; lobby follows automatically online)
//   'session:lobby' {}                    -> back to lobby screen
//   'session:ended' {reason}              -> back to main menu
//   'session:leader-changed' {leaderId, previous}
//   'net:chat' {from, name, text} ; 'ui:message' {text, sub, style, ms} (joined / left / new host notices)
import { bus } from '../core/events.js';
import { settings } from '../core/settings.js';
import { makeRng } from '../core/rng.js';
import { PROTOCOL_VERSION, GAME_VERSION, args, IS_WEB, platform } from '../core/env.js';
import { CAR_SPECS, CAR_COLORS } from '../vehicle/specs.js';
import { TRACKS } from '../world/tracks.js';
import * as MODES from '../modes/index.js';
import { SessionCore, TIMING, pointsFor } from './SessionCore.js';

export { TIMING, pointsFor };

const AI_NAMES = ['Dirk Dynamo', 'Lars Lugnut', 'Vicky Vroom', 'Big Earl', 'Sunny Sixpack', 'Moe Mangle', 'Tex Torque', 'Rita Rampage', 'Slim Pickens', 'Ozzy Oilpan', 'Gus Guzzler', 'Wanda Wreck', 'Hank Hubcap', 'Bjorn Burnout', 'Candy Crash', 'Rod Rust', 'Patty Piston', 'Duke Dent', 'Kurt Krankshaft', 'Mo Mayhem'];

/** Event catalog for playlists, read defensively from the track list + the modes registry. */
export function eventCatalog() {
  const tracks = Array.isArray(TRACKS) ? TRACKS : [];
  let types = [];
  try { types = Array.isArray(MODES.EVENT_TYPES) ? MODES.EVENT_TYPES : []; } catch {}
  const circuits = tracks.filter((t) => t && t.type === 'circuit').map((t) => ({ id: t.id, name: t.name, laps: t.laps }));
  const arenas = tracks.filter((t) => t && t.type === 'arena').map((t) => ({ id: t.id, name: t.name }));
  const derbies = types.filter((e) => e && e.kind === 'derby').map((e) => ({ ...e, trackId: e.trackId || arenas[0]?.id, name: e.name || 'Demolition Derby' })).filter((e) => e.trackId);
  const stunts = types.filter((e) => e && e.kind === 'stunt' && (e.stuntId || e.id)).map((e) => ({ ...e, stuntId: e.stuntId || e.id, name: e.name || 'Stunt' }));
  return { circuits, arenas, derbies, stunts };
}

/** Test runs: --host --ai=N sets the room's CPU driver count (default 7). */
function testAiCount() {
  try { const a = args() || {}; if (a.host && a.ai !== undefined && Number.isFinite(parseInt(a.ai, 10))) return parseInt(a.ai, 10); } catch {}
  // a phone hosting (browser build) simulates every CPU car itself: start the lobby with fewer (the host can raise it)
  if (IS_WEB && platform.isMobile) return 5;
  return undefined;
}

export class Session extends SessionCore {
  constructor(net) {
    super(net, {
      bus, settings, makeRng, carSpecs: CAR_SPECS, carColors: CAR_COLORS, aiNames: AI_NAMES,
      catalog: eventCatalog, protocol: PROTOCOL_VERSION, version: GAME_VERSION,
      defaultAiCount: testAiCount(),
    });
    // Drive timeouts independently of rendering (minimized windows, long loads, rAF stalls).
    this._interval = setInterval(() => this.tick(), 100);
  }

  dispose() { clearInterval(this._interval); super.dispose(); }
}
