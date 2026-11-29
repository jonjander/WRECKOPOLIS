// CPU difficulty (owned by AI, FIX-AIGHOST). One session option decides how good the computer drivers are:
//
//   session.state.options.cpuSkill = 'easy' | 'normal' | 'hard' | 'adaptive'   (default 'adaptive'; set by the host in the
//   lobby, offline from the QUICK RACE / WRECK CUP screens via settings.cpuSkill; test flag --cpu=<level>)
//
// Static part (PRESETS): pace (share of the measured grip used in corners), braking-point decel, throttle cap, line
// errors, learning caps, aggression, derby aim accuracy, nitro use. HARD = the bots as they were before 2026-11-29;
// NORMAL is a bit weaker; ADAPTIVE starts from NORMAL and adds a dynamic term:
//   race   raceAdapt(): bots well ahead of the best human ease off, bots far behind the last human catch up a little
//          (bounded -14 % / +8 % grip use, rate limited so it is never a visible jump).
//   derby  derbyTargetBias(): no ganging up on a struggling human (low health / already being hunted), a dominant human
//          gets more attention; aim accuracy drops against a struggling human.
//   stunts StuntCpuAdapter: CPU attempt k is pulled toward the best human score of attempts < k (deterministic, see class).
// Everything adaptive is computed from state every peer has (car positions/progress, health, replicated session players,
// replicated stunt attempts), so it survives AI ownership migration: the new owner just recomputes it.
import { makeRng } from '../core/rng.js';
import { args as cliArgs } from '../core/env.js';
import { Subscriptions } from '../core/events.js';

export const CPU_SKILLS = ['easy', 'normal', 'hard', 'adaptive'];
export const DEFAULT_CPU_SKILL = 'adaptive';
export const CPU_SKILL_LABELS = { easy: 'EASY', normal: 'NORMAL', hard: 'HARD', adaptive: 'ADAPTIVE' };

export function normCpuSkill(v, fallback = DEFAULT_CPU_SKILL) {
  const s = typeof v === 'string' ? v.toLowerCase() : '';
  return CPU_SKILLS.includes(s) ? s : fallback;
}

/** Level for an event: --cpu=<level> (tests) > session option > default. */
export function resolveCpuSkill(ctx) {
  try { const a = cliArgs(); if (a && typeof a.cpu === 'string') return normCpuSkill(a.cpu); } catch {}
  return normCpuSkill(ctx?.session?.state?.options?.cpuSkill);
}

//   pace      x cornering grip use        brake    x planned braking decel (earlier braking points)
//   throttle  max throttle (acceleration)  top  target-speed cap as a share of the car's top speed (tune.topSpeed; 1 = none)
//   mistakes  x blunder rate / steering wobble   skill  + personality skill
//   learn     share of the learned per-corner / global speed-up the driver may use (1 = as before). This matters: the
//             AI learns its corner speeds up until it runs wide, so a lower 'pace' alone is learned away within a lap.
//   aggr      x aggression (rams, nudges)  aim      derby intercept accuracy (1 = perfect lead)   nitro  x nitro eagerness
//   humanBias derby: + target score for human cars (they are picked less), gangUp: + per AI already hunting that human
export const PRESETS = {
  easy: { pace: 0.84, brake: 0.82, throttle: 0.88, top: 0.86, mistakes: 2.2, skill: -0.2, learn: 0, aggr: 0.6, aim: 0.5, nitro: 0.45, humanBias: 0.7, gangUp: 0.9 },
  normal: { pace: 0.92, brake: 0.9, throttle: 0.95, top: 0.94, mistakes: 1.5, skill: -0.08, learn: 0.35, aggr: 0.82, aim: 0.78, nitro: 0.75, humanBias: 0.3, gangUp: 0.5 },
  hard: { pace: 1, brake: 1, throttle: 1, top: 1, mistakes: 1, skill: 0, learn: 1, aggr: 1, aim: 1, nitro: 1, humanBias: 0, gangUp: 0 },
};
// ADAPTIVE derby: a healthy human is a target like any other car (no blanket bias); the adaptive terms do the rest
PRESETS.adaptive = { ...PRESETS.normal, humanBias: 0, gangUp: 0.6, adaptive: true };
/** Neutral preset for AIs that drive a human's car (autodrive tests, dropped players, post-finish autopilot). */
export const NEUTRAL = PRESETS.hard;

export function presetFor(level) { return PRESETS[normCpuSkill(level)] || PRESETS.normal; }

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/** Session players that count as humans for adaptation: real people, connected, racing (not spectating). */
export function isHumanPlayer(p) { return !!p && !p.isAI && p.connected !== false && !p.spectator; }

// ------------------------------------------------------------------------------------------------------------- race
// Gaps in metres along the track (progress is in laps, x track length).
const R_EASE_FROM = 30, R_EASE_FULL = 280, R_EASE_MAX = 0.14;   // ahead of the best human
const R_CATCH_FROM = 60, R_CATCH_FULL = 360, R_CATCH_MAX = 0.08; // behind the last human
const R_START_GRACE = 12;                                        // s after GO without adaptation (grid is bunched anyway)

/**
 * Adaptive race term for one AI (target value, before smoothing): negative = ease off, positive = catch up.
 * progress: Map carId -> laps (number) or progress object with .total / .finished; players: session players by id.
 */
export function raceAdapt(carId, progress, players, trackLength, elapsed) {
  if (!progress || !players || !(trackLength > 0) || elapsed < R_START_GRACE) return 0;
  const val = (x) => (typeof x === 'number' ? x : x?.total);
  const mine = val(progress.get(carId));
  if (typeof mine !== 'number') return 0;
  let best = -Infinity, worst = Infinity;
  for (const [id, pr] of progress) {
    if (!isHumanPlayer(players[id])) continue;
    const t = val(pr); if (typeof t !== 'number') continue;
    if (t > best) best = t;
    if (t < worst) worst = t;
  }
  if (best === -Infinity) return 0; // no humans racing (attract / all spectating)
  const ahead = (mine - best) * trackLength;
  if (ahead > R_EASE_FROM) return -R_EASE_MAX * clamp((ahead - R_EASE_FROM) / (R_EASE_FULL - R_EASE_FROM), 0, 1);
  const behind = (worst - mine) * trackLength;
  if (behind > R_CATCH_FROM) return R_CATCH_MAX * clamp((behind - R_CATCH_FROM) / (R_CATCH_FULL - R_CATCH_FROM), 0, 1);
  return 0;
}

// ------------------------------------------------------------------------------------------------------------ derby
/**
 * Extra derby target score for candidate `o` (higher = less attractive). ai: the AIDriver choosing; mode: DerbyMode.
 * Fixed levels: humans are picked a little less on EASY/NORMAL, and an AI avoids a human who already has hunters.
 * ADAPTIVE: struggling human (low health) -> strong penalty + no ganging up; dominant human (best points, healthy) -> bonus.
 */
export function derbyTargetBias(ai, o, mode) {
  const D = ai.diff || NEUTRAL;
  if (!D.humanBias && !D.gangUp && !D.adaptive) return 0;
  const p = mode?.ctx?.session?.state?.players?.[o.playerId];
  if (!isHumanPlayer(p)) return 0;
  let hunters = 0;
  if (mode?.ais) for (const other of mode.ais.values()) if (other !== ai && other._target === o) hunters++;
  let bias = D.humanBias + hunters * D.gangUp;
  if (D.adaptive) {
    const st = derbyHumanState(o, mode);
    bias += st.struggle * (1.4 + hunters * 1.2) - st.dominant * 0.9;
  }
  return bias;
}

/** {struggle 0..1, dominant 0..1} for a human car in a derby (from health + points, both known on every peer). */
export function derbyHumanState(o, mode) {
  const h = o.health ?? 1;
  const struggle = clamp((0.55 - h) / 0.35, 0, 1);
  let dominant = 0;
  try {
    if (typeof mode.pointsOf === 'function' && mode.cars) {
      const mine = mode.pointsOf(o);
      let sum = 0, n = 0, top = true;
      for (const c of mode.cars.values()) {
        if (c === o) continue;
        const pt = mode.pointsOf(c); sum += pt; n++;
        if (pt >= mine) top = false;
      }
      const avg = n ? sum / n : 0;
      dominant = (top && mine > 300 ? 0.5 : 0) + clamp((mine - avg) / 1500, 0, 0.5);
      if (h < 0.5) dominant *= 0.3;
    }
  } catch {}
  return { struggle, dominant };
}

/** Derby aim accuracy (0..1, 1 = perfect intercept lead) of `ai` against `target`. */
export function derbyAim(ai, target, mode) {
  const D = ai.diff || NEUTRAL;
  let aim = D.aim;
  if (D.adaptive && target) {
    const p = mode?.ctx?.session?.state?.players?.[target.playerId];
    if (isHumanPlayer(p)) { const st = derbyHumanState(target, mode); aim = clamp(aim - 0.35 * st.struggle + 0.2 * st.dominant, 0.25, 1); }
  }
  return aim;
}

// ----------------------------------------------------------------------------------------------------------- stunts
/** Skill (0..1) handed to events.js aiAttempt(rng, skill) for a CPU stuntman (same rng draws on every level). */
export function stuntCpuSkill(skill, level) {
  const l = normCpuSkill(level);
  if (l === 'easy') return clamp(skill * 0.55, 0, 1);
  if (l === 'normal' || l === 'adaptive') return clamp(skill * 0.82, 0, 1);
  return skill;
}

/**
 * ADAPTIVE stunt CPUs (hook for StuntMode; FIX-STUNT* agents: keep the two calls when you rework the CPU plans).
 *   const ad = new StuntCpuAdapter(level, `${def.seed}:${stuntId}`)
 *   in _revealAI, for each due plan {playerId, attempt (1-based), score}:  const s = ad.score(plan, leaderRows, all);
 *     s === null -> not yet (wait), else plan.score = s and reveal.
 * Deterministic on every peer: CPU attempt k only uses the human attempt scores with index < k (the first k-1 attempts of
 * every human row), which every peer receives through the reliable 'stunt:attempt' event, plus a seeded per-plan draw.
 * Attempt 1 is the seeded base score. The reveal waits until every human row has its first k-1 scores (or 40 s past the
 * plan's time / the end of the event, then whatever is known is used; only that rare case can differ between peers).
 * Non-adaptive levels return the base score immediately.
 */
export class StuntCpuAdapter {
  constructor(level, seedKey) { this.level = normCpuSkill(level); this.seedKey = String(seedKey || '1'); }
  score(plan, rows, all = false, elapsed = 0) {
    const k = Math.max(0, (plan.attempt | 0) - 1);
    if (this.level !== 'adaptive' || k === 0) {
      if (CpuLog.enabled()) console.log(`[cpu] stunt ${plan.playerId} attempt ${k + 1}: ${plan.score} (${this.level}${this.level === 'adaptive' ? ', seeded' : ''})`);
      return plan.score;
    }
    let ref = null, waiting = false;
    for (const r of rows) {
      if (!r || r.isAI || !Array.isArray(r.scores)) continue;
      if (r.scores.length < k && !r.gone) waiting = true;
      for (let i = 0; i < Math.min(k, r.scores.length); i++) { const s = +r.scores[i] || 0; if (ref === null || s > ref) ref = s; }
    }
    if (waiting && !all && elapsed < (plan.at || 0) + 40) return null;
    if (ref === null || !(ref > 0)) return plan.score;
    const u = makeRng(`${this.seedKey}:adapt:${plan.playerId}:${k}`).next();
    const target = ref * (0.72 + 0.5 * u);              // CPUs spread around the human's best: some beat it, most don't
    const s = Math.round(Math.max(0, plan.score + (target - plan.score) * 0.65) * 10) / 10; // pulled toward it, keeping the CPU's own form
    if (CpuLog.enabled()) console.log(`[cpu] stunt ${plan.playerId} attempt ${k + 1}: base ${plan.score} -> ${s} (human best of attempts 1-${k}: ${ref})`);
    return s;
  }
}

// ------------------------------------------------------------------------------------------------------- measurement
/**
 * --cpuLog (or --stats): per-car race laps / finishes and derby knock-outs with a human/CPU tag, the CPU level, and every
 * 10 s the adaptive term of each AI this peer owns. Lines start with "[cpu]" (parsed by scratch tools for the
 * before/after numbers in docs/handoff/FIX-AIGHOST.md).
 */
export class CpuLog {
  static enabled() { try { const a = cliArgs(); return !!(a.cpuLog || a.stats); } catch { return false; } }
  constructor(mode) {
    this.mode = mode; this.subs = new Subscriptions(); this.t = 0;
    const tag = (car) => (isHumanPlayer(mode.ctx?.session?.state?.players?.[car?.playerId]) ? 'H' : 'A');
    const nm = (car) => String(car?.name || car?.id || '?').replace(/\s+/g, '_');
    console.log(`[cpu] level=${mode.cpuSkill} kind=${mode.kind} track=${mode.def?.trackId || '-'} seed=${mode.def?.seed}`);
    this.subs.on('race:lap', (e) => { if (e?.car && mode.cars.get(e.car.id) === e.car) console.log(`[cpu] lap ${nm(e.car)} ${tag(e.car)} lap=${e.lap} t=${(+e.time).toFixed(2)} pos=${e.position}`); });
    this.subs.on('race:finish', (e) => { if (e?.car && mode.cars.get(e.car.id) === e.car) console.log(`[cpu] finish ${nm(e.car)} ${tag(e.car)} pos=${e.position} t=${(+e.time).toFixed(2)}`); });
    this.subs.on('car:wrecked', (e) => { if (e?.car && mode.cars.get(e.car.id) === e.car && mode.started) console.log(`[cpu] wreck ${nm(e.car)} ${tag(e.car)} t=${mode.elapsed.toFixed(1)}`); });
    this.subs.on('driver:ejected', (e) => { if (e?.car && mode.cars.get(e.car.id) === e.car && mode.started) console.log(`[cpu] eject ${nm(e.car)} ${tag(e.car)} t=${mode.elapsed.toFixed(1)}`); });
    // car-on-car damage (owner-side, so complete offline): how hard the CPUs hit, and how much of it lands on humans
    this.dmg = { cpuToCpu: 0, cpuToHuman: 0, humanToCpu: 0 };
    this.subs.on('car:damage', (e) => {
      const src = e?.source;
      if (!e?.car || !src || !src.spec || !(e.amount > 0) || !mode.started) return;
      const s = tag(src), v = tag(e.car);
      if (s === 'A') this.dmg[v === 'H' ? 'cpuToHuman' : 'cpuToCpu'] += e.amount; else if (v === 'A') this.dmg.humanToCpu += e.amount;
    });
  }
  update(dt) {
    const m = this.mode;
    if (!m.started) return;
    this.t += dt;
    if (this.t < 10) return;
    this.t = 0;
    const parts = [];
    const d = this.dmg;
    if (d && m.kind !== 'stunt') console.log(`[cpu] dmg t=${m.elapsed.toFixed(0)} cpu->cpu=${d.cpuToCpu.toFixed(2)} cpu->human=${d.cpuToHuman.toFixed(2)} human->cpu=${d.humanToCpu.toFixed(2)}`);
    if (m.kind === 'derby') {
      // derby: each human's health, derby points and how many CPU drivers are currently hunting them
      const players = m.ctx?.session?.state?.players || {};
      for (const car of m.cars.values()) {
        if (!isHumanPlayer(players[car.playerId])) continue;
        let hunters = 0;
        for (const ai of m.ais.values()) if (ai && ai._target === car && ai.car !== car) hunters++;
        const st = derbyHumanState(car, m);
        parts.push(`${String(car.name).replace(/\s+/g, '_')} hp=${(car.health ?? 1).toFixed(2)} pts=${m.pointsOf?.(car) ?? 0} hunters=${hunters} struggle=${st.struggle.toFixed(2)} dominant=${st.dominant.toFixed(2)}${m.carState?.get(car.id)?.out ? ' OUT' : ''}`);
      }
      if (parts.length) console.log(`[cpu] derbyH t=${m.elapsed.toFixed(0)} ${parts.join(' | ')}`);
      return;
    }
    for (const [id, ai] of m.ais) {
      const car = m.cars.get(id); if (!car || !ai) continue;
      // name:adaptive%/rubberband%/learned grip scale (x100)
      parts.push(`${String(car.name).split(' ')[0]}:${((ai._adapt || 0) * 100).toFixed(0)}/${((ai._rb || 0) * 100).toFixed(0)}/${((ai.gripScale || 1) * 100).toFixed(0)}`);
    }
    if (parts.length) console.log(`[cpu] adapt t=${m.elapsed.toFixed(0)} ${parts.join(' ')}`);
  }
  dispose() {
    const d = this.dmg, m = this.mode;
    if (d && m.started) console.log(`[cpu] summary kind=${m.kind} level=${m.cpuSkill} t=${m.elapsed.toFixed(0)} carDamage cpu->cpu=${d.cpuToCpu.toFixed(2)} cpu->human=${d.cpuToHuman.toFixed(2)} human->cpu=${d.humanToCpu.toFixed(2)}`);
    this.subs.dispose();
  }
}
