// Stunt scoring formats + sudden-death tie-breaks (FIX-STUNTFLOW). Pure functions: no THREE / Rapier / DOM, so the
// rules are unit-tested in node (format.test.mjs) and every peer computes exactly the same thing from the same shots.
//
// A stunt declares its format in the STUNTS catalog (events.js), default = best of 3:
//   format: { type: 'best',    rounds: 3 }            best single attempt counts (long jump, high jump, skipping)
//   format: { type: 'sum',     rounds: 3, noun }      every round adds up (darts, hoops)          noun: 'DART' | 'SHOT' ...
//   format: { type: 'bowling', frames: 3 }            real ten-pin rules over N frames: 2 balls per frame, strike = 10 +
//                                                     next 2 balls, spare = 10 + next ball, the last frame gets fill balls
//   ...plus `tiebreak: false` to switch the sudden-death tie-break off (default on for every format).
// A "shot" is the score of one attempt (bowling: pins knocked down by that ball). Shot lists are plain number arrays.
//
// Tie-break: when every contender's regular series is complete and the TOP total is shared, the tied players play
// sudden-death rounds (one attempt each, bowling = one ball at a full rack). Highest tie-break shot wins; still tied ->
// another round, at most TB_MAX rounds (then the win is shared). Lower places are never tie-broken.

export const TB_MAX = 3;

const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

/** Normalized format of a stunt catalog entry. */
export function getFormat(stunt) {
  const f = (stunt && stunt.format) || {};
  const tiebreak = f.tiebreak !== false;
  if (f.type === 'bowling') return { type: 'bowling', frames: clampInt(f.frames, 1, 10, 3), tiebreak, noun: 'FRAME' };
  if (f.type === 'sum') return { type: 'sum', rounds: clampInt(f.rounds, 1, 12, 3), tiebreak, noun: String(f.noun || 'ROUND').toUpperCase() };
  return { type: 'best', rounds: clampInt(f.rounds, 1, 12, 3), tiebreak, noun: String(f.noun || 'ATTEMPT').toUpperCase() };
}

/** Most shots one regular series can take (time budget, CPU pacing). */
export function maxShots(fmt) { return fmt.type === 'bowling' ? 2 * (fmt.frames - 1) + 3 : fmt.rounds; }

/** Label of the score column: 'BEST' (best of N) | 'TOTAL' (sum) | 'PINS' (bowling). */
export function scoreLabel(fmt) { return fmt.type === 'bowling' ? 'PINS' : fmt.type === 'sum' ? 'TOTAL' : 'BEST'; }

/** One-line format description for menus / loading screens, e.g. "3 FRAMES · REAL BOWLING RULES". */
export function formatSub(fmt) {
  if (fmt.type === 'bowling') return `${fmt.frames} FRAMES · STRIKES & SPARES COUNT`;
  if (fmt.type === 'sum') return `${fmt.rounds} ${fmt.noun}S · TOTAL SCORE`;
  return `${fmt.rounds} ATTEMPTS · BEST COUNTS`;
}

const num = (x) => (Number.isFinite(+x) ? Math.max(0, +x) : 0);

/** Bowling: split a ball list into frames (pins clamped to what was standing) + what the next ball is. */
export function bowlFrames(fmt, shots) {
  const F = fmt.frames, frames = [];
  let i = 0;
  for (let f = 0; f < F; f++) {
    const fr = { balls: [], strike: false, spare: false, start: i };
    frames.push(fr);
    if (f < F - 1) {
      if (i >= shots.length) return { frames, next: { frame: f, ball: 0, fresh: true, standing: 10 } };
      const a = Math.min(10, Math.round(num(shots[i++])));
      fr.balls.push(a);
      if (a >= 10) { fr.strike = true; continue; }
      if (i >= shots.length) return { frames, next: { frame: f, ball: 1, fresh: false, standing: 10 - a } };
      const b = Math.min(10 - a, Math.round(num(shots[i++])));
      fr.balls.push(b);
      fr.spare = a + b >= 10;
    } else {
      // final frame: a strike or a spare earns fill balls (max 3 balls), a cleared rack is reset
      let standing = 10;
      while (fr.balls.length < 2 || ((fr.strike || fr.spare) && fr.balls.length < 3)) {
        if (i >= shots.length) return { frames, next: { frame: f, ball: fr.balls.length, fresh: standing === 10, standing, fill: fr.balls.length >= 2 || fr.strike } };
        const x = Math.min(standing, Math.round(num(shots[i++])));
        fr.balls.push(x);
        const k = fr.balls.length;
        if (k === 1 && x >= 10) fr.strike = true;
        if (k === 2 && !fr.strike && fr.balls[0] + x >= 10) fr.spare = true;
        standing -= x; if (standing <= 0) standing = 10;
      }
    }
  }
  return { frames, next: null };
}

/** Bowling frame scores: [{balls, strike, spare, score (incl. bonus, null while the bonus is pending), cum}] */
export function bowlScores(fmt, shots) {
  const { frames } = bowlFrames(fmt, shots);
  const flat = [];
  for (const fr of frames) for (const b of fr.balls) flat.push(b);
  let cum = 0, pending = false;
  frames.forEach((fr, f) => {
    let s = null;
    const n = fr.balls.length;
    if (f === fmt.frames - 1) {
      const need = fr.strike || fr.spare ? 3 : 2;
      s = n >= need ? fr.balls.reduce((a, b) => a + b, 0) : null;
    } else if (fr.strike) {
      const j = fr.start + 1;
      s = flat.length >= j + 2 ? 10 + flat[j] + flat[j + 1] : null;
    } else if (fr.spare) {
      const j = fr.start + 2;
      s = flat.length >= j + 1 ? 10 + flat[j] : null;
    } else if (n === 2) s = fr.balls[0] + fr.balls[1];
    fr.score = s;
    if (s === null) pending = true;
    if (!pending) { cum += s; fr.cum = cum; } else fr.cum = null;
  });
  return frames;
}

/** Info about the next regular shot, or null when the series is complete.
 *  {index, round, rounds, ball (1-based), fresh (full rack), standing (pins up), fill (bowling fill ball), label} */
export function nextShot(fmt, shots) {
  const n = shots.length;
  if (fmt.type === 'bowling') {
    const { next } = bowlFrames(fmt, shots);
    if (!next) return null;
    const label = next.fill ? `FRAME ${next.frame + 1}/${fmt.frames} · BONUS BALL` : `FRAME ${next.frame + 1}/${fmt.frames} · BALL ${next.ball + 1}`;
    return { index: n, round: next.frame + 1, rounds: fmt.frames, ball: next.ball + 1, fresh: next.fresh, standing: next.standing, fill: !!next.fill, label };
  }
  if (n >= fmt.rounds) return null;
  return { index: n, round: n + 1, rounds: fmt.rounds, ball: 1, fresh: true, standing: 10, fill: false, label: `${fmt.noun} ${n + 1}/${fmt.rounds}` };
}

export function isComplete(fmt, shots) { return nextShot(fmt, shots) === null; }

/** Series score: best shot | sum of shots | bowling total (bonuses that are not thrown yet count 0). */
export function total(fmt, shots) {
  if (!shots.length) return null;
  if (fmt.type === 'sum') return Math.round(shots.reduce((a, b) => a + num(b), 0) * 100) / 100; // (no 297.29999...)
  if (fmt.type === 'bowling') {
    const fr = bowlScores(fmt, shots);
    const flat = []; for (const f of fr) for (const b of f.balls) flat.push(b);
    let t = 0;
    fr.forEach((f, k) => {
      if (f.score !== null) { t += f.score; return; }
      // provisional: pins so far + the bonus balls that exist
      if (k === fmt.frames - 1 || (!f.strike && !f.spare)) { t += f.balls.reduce((a, b) => a + b, 0); return; }
      const j = f.start + (f.strike ? 1 : 2), nb = f.strike ? 2 : 1;
      t += 10; for (let q = 0; q < nb && j + q < flat.length; q++) t += flat[j + q];
    });
    return t;
  }
  let b = 0; for (const s of shots) b = Math.max(b, num(s)); return b;
}

/** Bowling marks for a frame ('X', '7 /', '8 1', '- 5' ...). */
export function frameMarks(fr) {
  const out = [];
  let standing = 10;
  fr.balls.forEach((b, k) => {
    out.push(b >= standing && standing === 10 ? 'X' : b >= standing && k > 0 ? '/' : b === 0 ? '-' : String(b));
    standing -= b; if (standing <= 0) standing = 10;
  });
  return out.join(' ');
}

/** Text for one scored shot in context, e.g. bowling "STRIKE!" / "SPARE!" (null = let the event's own text stand). */
export function shotCall(fmt, shotsBefore, score) {
  if (fmt.type !== 'bowling') return null;
  const info = nextShot(fmt, shotsBefore);
  if (!info) return null;
  if (info.fresh && score >= 10) return 'STRIKE!';
  if (!info.fresh && score >= info.standing) return 'SPARE!';
  return null;
}

// ---------------------------------------------------------------------------------------------------- ranking + TB
/** Lexicographic tie-break comparison (higher = better; a round not played counts below any score). */
function cmpTb(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = typeof a[i] === 'number' ? a[i] : -1, y = typeof b[i] === 'number' ? b[i] : -1;
    if (x !== y) return y - x;
  }
  return 0;
}

/** Leaderboard order: total desc, then tie-break rounds, then best single shot, then id (stable on every peer). */
export function compareRows(a, b) {
  const ta = a.total ?? -1, tb = b.total ?? -1;
  if (ta !== tb) return tb - ta;
  const t = cmpTb(a.tb || [], b.tb || []);
  if (t) return t;
  const ba = a.best ?? -1, bb = b.best ?? -1;
  if (ba !== bb) return bb - ba;
  return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
}

/**
 * Tie-break state from the contenders' rows: [{id, total, tb: number[] (tb[k-1] = score of TB round k), eligible}].
 * Only call it once every eligible contender's regular series is complete.
 *   {state:'none'}                                     no tie at the top (or < 2 contenders)
 *   {state:'pending', round:k, group:[ids], need:[ids]} round k is being played; `need` still have to shoot
 *   {state:'done', round:k, group:[ids], winner:id|null} decided in round k (winner null = still tied after TB_MAX: shared)
 */
export function tieState(rows, tbMax = TB_MAX) {
  const el = rows.filter((r) => r && r.eligible && typeof r.total === 'number');
  if (el.length < 2) return { state: 'none', round: 0, group: [], need: [], winner: el[0] ? el[0].id : null };
  let top = -Infinity; for (const r of el) top = Math.max(top, r.total);
  let group = el.filter((r) => r.total === top);
  if (group.length < 2) return { state: 'none', round: 0, group: [], need: [], winner: group[0].id };
  const ids = (a) => a.map((r) => r.id).sort();
  for (let k = 1; k <= tbMax; k++) {
    const need = group.filter((r) => typeof (r.tb || [])[k - 1] !== 'number');
    if (need.length) return { state: 'pending', round: k, group: ids(group), need: ids(need), winner: null };
    let best = -Infinity; for (const r of group) best = Math.max(best, r.tb[k - 1]);
    const next = group.filter((r) => r.tb[k - 1] === best);
    if (next.length < 2) return { state: 'done', round: k, group: ids(group), need: [], winner: next[0].id };
    group = next;
  }
  return { state: 'done', round: tbMax, group: ids(group), need: [], winner: null };
}
