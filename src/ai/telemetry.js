// AI telemetry (owned by AI): per-car lap times, stuck events, resets, collisions + AI CPU cost.
// Enabled with --stats, --aiLog (verbose per-event lines) or --dev=ai. Zero cost when disabled.
import { args } from '../core/env.js';
import { bus } from '../core/events.js';

let _a = null;
function flags() {
  if (_a) return _a;
  try { _a = args() || {}; } catch { _a = {}; }
  return _a;
}

class AITelemetry {
  constructor() {
    this._init = false;
    this.enabled = false;
    this.verbose = false; this.trace = null;
    this.cars = new Map();   // carId -> stats
    this.stepMs = 0; this.steps = 0; this.carSteps = 0; this.maxStepMs = 0;
    this._lastStamp = -1; this._stampMs = 0;
    this.nextSummary = 10; this.simTime = 0;
  }
  init() {
    if (this._init) return;
    this._init = true;
    const a = flags();
    this.verbose = !!a.aiLog;
    this.traceEvery = a.aiTraceEvery ? parseInt(a.aiTraceEvery, 10) : 15;
    this.enabled = !!(a.stats || a.aiLog || a.aiTrace !== undefined || a.dev === 'ai');
    // new event -> fresh per-event stats (a tournament loads many events)
    if (this.enabled) bus.on('game:event-loaded', ({ def } = {}) => { if (def?.kind !== 'dev') { if (this.cars.size) this.summary(true); this.reset(); } });
    this.trace = a.aiTrace === undefined ? null : (/^\d+$/.test(String(a.aiTrace)) ? parseInt(a.aiTrace, 10) : (a.aiTrace === true ? 0 : String(a.aiTrace)));
  }
  /** --aiTrace=<instance#|name|specId|personality> traces the first matching AI. --aiTraceEvery=<steps> */
  traceMatch(ai) {
    if (this._traceAi) return this._traceAi === ai;
    const tr = this.trace;
    if (tr === ai._idx || tr === ai.car.name || tr === ai.car.spec?.id || (typeof tr === 'string' && tr.toLowerCase() === ai.personality.name.toLowerCase())) { this._traceAi = ai; return true; }
    return false;
  }
  reset() { this._traceAi = null; this.cars.clear(); this.stepMs = 0; this.steps = 0; this.carSteps = 0; this.maxStepMs = 0; this.simTime = 0; this.nextSummary = 10; this._lastStamp = -1; }
  stat(ai) {
    let s = this.cars.get(ai.car.id);
    if (!s) {
      s = { name: ai.car.name, pers: ai.personality.name, spec: ai.car.spec?.id ?? '?', laps: [], best: Infinity, stuck: 0, resets: 0, resetReasons: {}, collisions: 0, wallHits: 0, rams: 0, passes: 0, shortcuts: 0, maxKmh: 0, overshoots: 0 };
      this.cars.set(ai.car.id, s);
    }
    return s;
  }
  event(ai, kind, detail = '') {
    if (!this.enabled) return;
    const s = this.stat(ai);
    if (kind === 'stuck') s.stuck++;
    else if (kind === 'reset') { s.resets++; s.resetReasons[detail] = (s.resetReasons[detail] || 0) + 1; }
    else if (kind === 'collision') s.collisions++;
    else if (kind === 'wall') s.wallHits++;
    else if (kind === 'ram') s.rams++;
    else if (kind === 'pass') s.passes++;
    else if (kind === 'shortcut') s.shortcuts++;
    else if (kind === 'overshoot') s.overshoots++;
    if (this.verbose && kind !== 'collision' && kind !== 'overshoot' && kind !== 'pass') console.log(`[ai] ${kind} ${s.name} (${s.pers}/${s.spec}) ${detail}`);
  }
  lap(ai, lapTime, lapNo) {
    if (!this.enabled) return;
    const s = this.stat(ai);
    s.laps.push(lapTime);
    if (lapTime < s.best) s.best = lapTime;
    console.log(`[ai] lap ${s.name.padEnd(14)} ${(s.pers + '/' + s.spec).padEnd(20)} lap ${lapNo} ${lapTime.toFixed(2)}s  (stuck ${s.stuck}, resets ${s.resets}, hits ${s.collisions})`);
  }
  /** AI cost accounting: one call per AI step with the physics time stamp. */
  cost(stamp, ms, dt) {
    if (stamp !== this._lastStamp) {
      if (this._lastStamp >= 0) { this.stepMs += this._stampMs; this.steps++; if (this._stampMs > this.maxStepMs) this.maxStepMs = this._stampMs; this.simTime += dt; }
      this._lastStamp = stamp; this._stampMs = 0;
      if (this.enabled && this.simTime >= this.nextSummary) { this.nextSummary += 10; this.summary(); }
    }
    this._stampMs += ms; this.carSteps++;
  }
  summary(final = false) {
    if (!this.enabled || !this.cars.size) return;
    let laps = 0, best = Infinity, sum = 0, stuck = 0, resets = 0, col = 0, wall = 0, rams = 0, passes = 0, cuts = 0;
    for (const s of this.cars.values()) {
      laps += s.laps.length; for (const l of s.laps) { sum += l; if (l < best) best = l; }
      stuck += s.stuck; resets += s.resets; col += s.collisions; wall += s.wallHits; rams += s.rams; passes += s.passes; cuts += s.shortcuts || 0;
    }
    const avgStep = this.steps ? this.stepMs / this.steps : 0;
    console.log(`[ai] t=${this.simTime.toFixed(0)}s cars=${this.cars.size} laps=${laps} best=${best < Infinity ? best.toFixed(2) : '-'}s avg=${laps ? (sum / laps).toFixed(2) : '-'}s stuck=${stuck} resets=${resets} carHits=${col} wallHits=${wall} rams=${rams} passes=${passes} shortcuts=${cuts} aiCost=${avgStep.toFixed(3)}ms/step (max ${this.maxStepMs.toFixed(2)})`);
    if (final || this.verbose || Math.round(this.simTime) % 30 === 0) {
      for (const s of this.cars.values()) {
        const rr = Object.entries(s.resetReasons).map(([k, v]) => `${k}:${v}`).join(',');
        console.log(`[ai]   ${s.name.padEnd(14)} ${(s.pers + '/' + s.spec).padEnd(20)} laps=${s.laps.length} best=${s.best < Infinity ? s.best.toFixed(2) : '-'} max=${s.maxKmh.toFixed(0)}km/h stuck=${s.stuck} resets=${s.resets}${rr ? '(' + rr + ')' : ''} hits=${s.collisions} wall=${s.wallHits} rams=${s.rams} over=${s.overshoots}`);
      }
    }
  }
}

export const telemetry = new AITelemetry();
