// node src/modes/stunts/format.test.mjs — scoring formats + tie-break rules (FIX-STUNTFLOW)
import { getFormat, nextShot, total, bowlScores, bowlFrames, frameMarks, isComplete, maxShots, tieState, compareRows, shotCall, TB_MAX } from './format.js';

let fails = 0, n = 0;
const eq = (a, b, msg) => { n++; const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) { fails++; console.log(`FAIL ${msg}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); } };

// ---- best / sum
const best = getFormat({});
eq(best, { type: 'best', rounds: 3, tiebreak: true, noun: 'ATTEMPT' }, 'default format');
eq(total(best, [10, 30, 20]), 30, 'best total');
eq(total(best, []), null, 'empty total');
eq(nextShot(best, [1, 2]).label, 'ATTEMPT 3/3', 'best label');
eq(nextShot(best, [1, 2, 3]), null, 'best complete');
const sum = getFormat({ format: { type: 'sum', rounds: 3, noun: 'dart' } });
eq(total(sum, [50, 25, 60]), 135, 'sum total');
eq(nextShot(sum, []).label, 'DART 1/3', 'sum label');
eq(maxShots(sum), 3, 'sum max shots');
eq(total(sum, [146.7, 150.6]), 297.3, 'sum rounds floats');

// ---- bowling, 3 frames
const bw = getFormat({ format: { type: 'bowling', frames: 3 } });
eq(maxShots(bw), 7, 'bowling max shots');
eq(total(bw, [10, 10, 10, 10, 10]), 90, 'perfect 3-frame game');
eq(isComplete(bw, [10, 10, 10, 10, 10]), true, 'perfect complete after 5 balls');
eq(isComplete(bw, [10, 10, 10, 10]), false, 'needs the 2nd fill ball');
eq(total(bw, [7, 2, 8, 1, 9, 0]), 27, 'open frames');
eq(isComplete(bw, [7, 2, 8, 1, 9, 0]), true, 'open last frame = 2 balls');
eq(total(bw, [7, 3, 5, 2, 9, 0]), 15 + 7 + 9, 'spare bonus');
eq(total(bw, [10, 7, 3, 10, 10, 10]), 20 + 20 + 30, 'strike, spare, strike-out');
eq(total(bw, [7, 3, 10, 7, 3, 10]), 20 + 20 + 20, 'last frame spare + fill');
eq(isComplete(bw, [7, 3, 10, 7, 3]), false, 'spare in last frame earns a fill ball');
eq(isComplete(bw, [7, 3, 10, 7, 3, 4]), true, 'fill ball thrown');
// clamping: a 2nd ball can't knock more pins than were standing
eq(total(bw, [7, 9, 0, 0, 0, 0]), 10 + 0, 'clamped spare');
// next-shot info
let ns = nextShot(bw, [7]);
eq([ns.round, ns.ball, ns.fresh, ns.standing], [1, 2, false, 3], 'second ball sees 3 pins');
ns = nextShot(bw, [10]);
eq([ns.round, ns.ball, ns.fresh, ns.standing], [2, 1, true, 10], 'after a strike: next frame');
ns = nextShot(bw, [1, 1, 2, 2, 10]);
eq([ns.round, ns.ball, ns.fresh, ns.fill, ns.label], [3, 2, true, true, 'FRAME 3/3 · BONUS BALL'], 'final-frame fill after strike');
ns = nextShot(bw, [1, 1, 2, 2, 10, 6]);
eq([ns.ball, ns.fresh, ns.standing], [3, false, 4], 'final frame: 3rd ball at the leftovers');
// provisional totals while bonuses are pending
eq(total(bw, [10]), 10, 'pending strike counts 10');
eq(total(bw, [10, 4]), 18, 'pending strike + one bonus ball');
// marks
const fr = bowlScores(bw, [10, 7, 3, 9, 0]);
eq(fr.map((f) => frameMarks(f)), ['X', '7 /', '9 -'], 'marks');
eq(fr.map((f) => f.cum), [20, 39, 48], 'cumulative');
eq(frameMarks(bowlFrames(bw, [1, 1, 2, 2, 10, 7, 3]).frames[2]), 'X 7 /', 'last frame marks');
eq(shotCall(bw, [], 10), 'STRIKE!', 'strike call');
eq(shotCall(bw, [6], 4), 'SPARE!', 'spare call');
eq(shotCall(bw, [6], 3), null, 'open call');

// ---- tie-break
const R = (id, total, tb = [], eligible = true) => ({ id, total, tb, eligible, best: total });
eq(tieState([R('a', 90), R('b', 80)]).state, 'none', 'no tie');
let ts = tieState([R('a', 90), R('b', 90), R('c', 50)]);
eq([ts.state, ts.round, ts.group, ts.need], ['pending', 1, ['a', 'b'], ['a', 'b']], 'tie -> round 1');
ts = tieState([R('a', 90, [7]), R('b', 90), R('c', 50)]);
eq(ts.need, ['b'], 'b still has to shoot');
ts = tieState([R('a', 90, [7]), R('b', 90, [9]), R('c', 50)]);
eq([ts.state, ts.winner], ['done', 'b'], 'b wins round 1');
ts = tieState([R('a', 90, [7]), R('b', 90, [7]), R('c', 90, [3])]);
eq([ts.state, ts.round, ts.group], ['pending', 2, ['a', 'b']], 'c out, a+b to round 2');
ts = tieState([R('a', 90, [7, 5, 5]), R('b', 90, [7, 5, 5])]);
eq([ts.state, ts.winner], ['done', null], 'shared after TB_MAX=' + TB_MAX);
eq(tieState([R('a', 90), R('b', 90, [], false)]).state, 'none', 'disconnected player is not a contender');
// ranking honours the tie-break
const rows = [R('a', 90, [7]), R('b', 90, [9]), R('c', 95), R('d', 50)];
eq(rows.sort(compareRows).map((r) => r.id), ['c', 'b', 'a', 'd'], 'ranking with TB');

console.log(`format.test: ${n - fails}/${n} passed${fails ? `, ${fails} FAILED` : ''}`);
process.exit(fails ? 1 : 0);
