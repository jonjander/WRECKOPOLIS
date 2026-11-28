// Fake data for --menuShot screenshots and the UI dev scene (owned by UI). Never used when real data exists.
import { settings } from '../core/settings.js';

let NAMES = ['Dirk Dynamo', 'Vicky Vroom', 'Big Earl', 'Tex Torque', 'Rita Rampage', 'Moe Mangle', 'Lars Lugnut', 'Candy Crash', 'Hank Hubcap', 'Wanda Wreck', 'Bjorn Burnout'];
const CARS = ['brute', 'vandal', 'stallion', 'hauler', 'bug', 'wedge', 'mule', 'boxer'];
const COLORS = ['#d42a1e', '#1e5fd4', '#f2c41a', '#1f9e3c', '#f07a12', '#e8e8e8', '#8a1fd4', '#18c4c4', '#ff4fa3', '#b8f21a', '#9aa4ad'];
let LOBBY_N = 12, ME_NAME = null;

/** --uiSweep: worst-case names (first one is used for the local player) and lobby size. */
export function setFakeNames(names, lobbyN = 20) { ME_NAME = names[0]; NAMES = names.slice(1); LOBBY_N = lobbyN; }

export function fakePlayers(n = 10) {
  const players = {};
  players.me = { id: 'me', name: ME_NAME || settings.playerName || 'You', carId: settings.carId || 'brute', color: settings.carColor || '#d42a1e', isAI: false, ready: true, connected: true, joinedAt: 1 };
  for (let i = 0; i < n - 1; i++) {
    const id = i < 4 ? 'p' + i : 'ai' + i;
    players[id] = { id, name: NAMES[i % NAMES.length], carId: CARS[i % CARS.length], color: COLORS[i % COLORS.length], isAI: i >= 4, ready: i % 3 !== 1, connected: i !== 2, joinedAt: i + 2,
      _peer: i < 4 ? { rtt: 18 + i * 23, via: ['lan', 'rtc', 'direct', 'relay'][i % 4] } : null };
  }
  return players;
}

export function fakeLobbyState() {
  return { id: 'fake', leaderId: 'me', phase: 'lobby', players: fakePlayers(LOBBY_N), options: { aiCount: 7, laps: 3, maxPlayers: 20, tournamentLength: 5 }, standings: {} };
}

export function fakeResults() {
  const n = ME_NAME ? LOBBY_N : 10;
  const players = fakePlayers(n);
  const ids = Object.keys(players);
  const order = [ids[2], 'me', ids[4], ids[1], ids[6], ids[3], ids[8], ids[5], ids[9], ids[7], ...ids.slice(10)].filter(Boolean);
  const pts = [10, 8, 6, 5, 4, 3, 2, 1, ...Array(Math.max(0, order.length - 8)).fill(0)];
  const results = order.map((id, i) => ({ playerId: id, rank: i + 1, time: 151.37 + i * 2.91 + i * i * 0.4, points: pts[i], dnf: i === order.length - 1 }));
  const standings = {};
  order.forEach((id, i) => { standings[id] = pts[i] + Math.round(14 - i * 1.3); });
  return { results, standings, players };
}

export function fakeStandings() {
  const { standings, players } = fakeResults();
  return { standings, players };
}
