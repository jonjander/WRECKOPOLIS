// CPU difficulty tests (pure node, no electron): node src/ai/difficulty.test.mjs
import { raceAdapt, StuntCpuAdapter, presetFor, normCpuSkill, stuntCpuSkill, derbyTargetBias, PRESETS } from './difficulty.js';
import { SessionCore, CPU_SKILLS } from '../net/SessionCore.js';
import { EventBus } from '../core/events.js';
import { makeRng } from '../core/rng.js';

let fails = 0;
const ok = (c, msg) => { console.log(`  ${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fails++; };

// levels
ok(normCpuSkill('HARD') === 'hard' && normCpuSkill('nope') === 'adaptive' && normCpuSkill(undefined) === 'adaptive', 'level names normalised, default adaptive');
ok(PRESETS.hard.pace === 1 && PRESETS.hard.mistakes === 1 && PRESETS.hard.learn === 1, 'HARD = the previous bots (neutral multipliers)');
ok(presetFor('easy').pace < presetFor('normal').pace && presetFor('normal').pace < presetFor('hard').pace, 'pace easy < normal < hard');
ok(presetFor('adaptive').adaptive && presetFor('adaptive').pace === presetFor('normal').pace, 'ADAPTIVE = NORMAL base + dynamic');

// race adaptation
const players = { h1: { isAI: false }, h2: { isAI: false, connected: false }, a1: { isAI: true }, a2: { isAI: true }, a3: { isAI: true } };
const L = 1800, prog = new Map([['h1', 1], ['h2', 0.2], ['a1', 1 + 300 / L], ['a2', 1 + 20 / L], ['a3', 1 - 400 / L]]);
ok(Math.abs(raceAdapt('a1', prog, players, L, 30) + 0.14) < 1e-9, 'bot 300 m ahead of the best human eases off -14 %');
ok(raceAdapt('a2', prog, players, L, 30) === 0, 'bot just ahead of the human: no change (deadband)');
ok(Math.abs(raceAdapt('a3', prog, players, L, 30) - 0.08) < 1e-9, 'bot 400 m behind the last human catches up +8 %');
ok(raceAdapt('a1', prog, players, L, 5) === 0, 'no adaptation in the first seconds after GO');
ok(raceAdapt('a1', prog, { a1: { isAI: true } }, L, 30) === 0, 'no humans -> no adaptation');
ok(raceAdapt('a3', new Map([['h1', 0.4], ['a3', 0.4 - 100 / L]]), players, L, 30) > 0, 'disconnected human is ignored (catch-up measured to the connected one)');

// derby bias
const mode = { ctx: { session: { state: { players } } }, ais: new Map(), cars: new Map(), pointsOf: () => 0 };
const human = { playerId: 'h1', health: 0.3 }, bot = { playerId: 'a1', health: 0.3 };
ok(derbyTargetBias({ diff: PRESETS.hard }, human, mode) === 0, 'HARD: no target bias');
ok(derbyTargetBias({ diff: PRESETS.adaptive }, bot, mode) === 0, 'bias only for humans');
const hunterA = { _target: human }, hunterB = { _target: human };
mode.ais.set('x', hunterA); mode.ais.set('y', hunterB);
const b0 = derbyTargetBias({ diff: PRESETS.adaptive }, { playerId: 'h1', health: 1 }, { ...mode, ais: new Map() });
const b1 = derbyTargetBias({ diff: PRESETS.adaptive }, human, mode);
ok(b1 > b0 + 2, `ADAPTIVE: struggling human with 2 hunters is avoided (bias ${b1.toFixed(2)} vs healthy & unhunted ${b0.toFixed(2)})`);

// stunts
ok(stuntCpuSkill(0.8, 'hard') === 0.8 && stuntCpuSkill(0.8, 'easy') < stuntCpuSkill(0.8, 'normal'), 'stunt CPU skill per level');
const ad = new StuntCpuAdapter('adaptive', '42:longjump');
const rows = [{ isAI: false, scores: [80] }, { isAI: true, scores: [] }];
const plan = (attempt, at = 0) => ({ playerId: 'ai3', attempt, score: 130, at });
ok(ad.score(plan(1), rows) === 130, 'attempt 1 = seeded base score');
const s2 = ad.score(plan(2), rows);
ok(s2 < 130 && s2 > 40, `attempt 2 pulled toward the human's 80 m (${s2})`);
ok(new StuntCpuAdapter('adaptive', '42:longjump').score(plan(2), rows) === s2, 'deterministic (same inputs -> same score on every peer)');
ok(ad.score(plan(3, 60), rows, false, 70) === null, 'attempt 3 waits for every human\'s first two attempts');
ok(typeof ad.score(plan(3, 60), rows, true, 70) === 'number', '...unless the event is ending');
ok(new StuntCpuAdapter('hard', 'x').score(plan(2), rows) === 130, 'fixed levels: base score');

// session option (offline + leader validation)
function session(settings) {
  const net = { localId: 'me', inRoom: false, roomCode: null, time: () => 0, localTime: () => 0, broadcast() {}, send() {}, on() { return () => {}; }, isConnected: () => false, connectedPeerIds: () => [] };
  return new SessionCore(net, { bus: new EventBus(), settings, makeRng, carSpecs: [{ id: 'brute' }], carColors: ['#ff0000'], aiNames: ['Bot'], catalog: () => ({ circuits: [{ id: 'downtown' }], arenas: [], derbies: [], stunts: [] }), protocol: 1, version: 't', log: false });
}
const s = session({ playerName: 'Me', cpuSkill: 'easy' });
s.startOffline({ aiCount: 3 });
ok(s.state.options.cpuSkill === 'easy', 'offline session starts with the player\'s last level (settings.cpuSkill)');
s.setOptions({ cpuSkill: 'bogus' });
ok(s.state.options.cpuSkill === 'easy', 'invalid level rejected');
s.setOptions({ cpuSkill: 'hard' });
ok(s.state.options.cpuSkill === 'hard', 'leader sets HARD');
const s2s = session({ playerName: 'Me' }); s2s.startOffline({ aiCount: 1 });
ok(s2s.state.options.cpuSkill === 'adaptive' && CPU_SKILLS.length === 4, 'default ADAPTIVE');

console.log(fails ? `${fails} FAILED` : 'all tests passed');
process.exit(fails ? 1 : 0);
