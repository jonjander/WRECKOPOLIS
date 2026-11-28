// AI personality presets (owned by AI). Picked deterministically from the AI's rng.
//
//   skill        0..1  line precision, braking points, corner speed, reaction time, mistake rate
//   aggression   0..1  ramming / nudging rivals into walls, risky late-brake lines, short following gaps
//   nitroHappy   0..1  how eagerly nitro is used
//   brakeRisk    -0.1..0.15  corner-speed bias (+ = brakes later / carries more speed)
//   mistakes     0..1  chance multiplier for blunders (late braking, wide lines, wobbles)
//   grudge       0..1  how much being hit makes them target the attacker (races + derby)
//   bullyWeak    0..1  derby: preference for low-health targets
//   rubber       0..1  rubber-band strength multiplier
//   taunt        string-ish flavour for UI
export const PERSONALITIES = [
  { name: 'Pro', skill: 0.95, aggression: 0.35, nitroHappy: 0.6, brakeRisk: 0.04, mistakes: 0.1, grudge: 0.3, bullyWeak: 0.4, rubber: 0.6, weight: 3, taunt: 'Clean racing. Mostly.' },
  { name: 'Hothead', skill: 0.72, aggression: 0.95, nitroHappy: 0.95, brakeRisk: 0.1, mistakes: 0.6, grudge: 1.0, bullyWeak: 0.3, rubber: 1.0, weight: 3, taunt: 'Brakes are for cowards!' },
  { name: 'Bully', skill: 0.78, aggression: 0.85, nitroHappy: 0.7, brakeRisk: 0.05, mistakes: 0.35, grudge: 0.7, bullyWeak: 1.0, rubber: 0.9, weight: 3, taunt: 'Picks on the little guy.' },
  { name: 'Speed Demon', skill: 0.86, aggression: 0.5, nitroHappy: 1.0, brakeRisk: 0.12, mistakes: 0.4, grudge: 0.4, bullyWeak: 0.3, rubber: 0.8, weight: 2, taunt: 'Nitro for breakfast.' },
  { name: 'Grandma', skill: 0.5, aggression: 0.08, nitroHappy: 0.15, brakeRisk: -0.08, mistakes: 0.4, grudge: 0.1, bullyWeak: 0.0, rubber: 1.2, weight: 2, taunt: 'Signals every lane change.' },
  { name: 'Rookie', skill: 0.4, aggression: 0.4, nitroHappy: 0.5, brakeRisk: 0.0, mistakes: 1.0, grudge: 0.5, bullyWeak: 0.5, rubber: 1.3, weight: 2, taunt: 'Got the license yesterday.' },
  { name: 'Wrecker', skill: 0.65, aggression: 1.0, nitroHappy: 0.8, brakeRisk: 0.06, mistakes: 0.5, grudge: 0.9, bullyWeak: 0.8, rubber: 1.0, weight: 2, taunt: 'Came for the crashes.' },
];

export const PERSONALITY_BY_NAME = Object.fromEntries(PERSONALITIES.map((p) => [p.name.toLowerCase(), p]));

const DEFAULTS = { nitroHappy: 0.6, brakeRisk: 0, mistakes: 0.4, grudge: 0.5, bullyWeak: 0.5, rubber: 1, taunt: '' };

/**
 * Resolve the personality for an AI.
 * @param {string|object|null} personality explicit preset name or object
 * @param {object|null} rng makeRng() instance (deterministic pick) — if null and no personality, a custom one is built
 * @param {number|undefined} skill caller-provided skill (blended in)
 * @param {number|undefined} aggression caller-provided aggression (blended in)
 */
export function resolvePersonality(personality, rng, skill, aggression) {
  let base = null;
  if (typeof personality === 'string') base = PERSONALITY_BY_NAME[personality.toLowerCase()] || null;
  else if (personality && typeof personality === 'object') base = { ...DEFAULTS, name: 'Custom', skill: 0.7, aggression: 0.5, ...personality };
  if (!base && rng) {
    let total = 0;
    for (const p of PERSONALITIES) total += p.weight;
    let r = rng.next() * total;
    base = PERSONALITIES[PERSONALITIES.length - 1];
    for (const p of PERSONALITIES) { r -= p.weight; if (r <= 0) { base = p; break; } }
  }
  if (!base) {
    // no rng, no preset: a custom driver from the given numbers (e.g. --autodrive)
    const s = skill ?? 0.7, a = aggression ?? 0.4;
    return { ...DEFAULTS, name: s > 0.85 ? 'Pro' : 'Driver', skill: s, aggression: a, mistakes: (1 - s) * 0.8, nitroHappy: 0.6 };
  }
  const jit = rng ? (rng.next() - 0.5) * 0.08 : 0;
  const p = { ...DEFAULTS, ...base };
  // caller numbers shift the preset a little so equal presets still differ
  p.skill = clamp01((skill !== undefined ? base.skill * 0.8 + skill * 0.2 : base.skill) + jit);
  p.aggression = clamp01((aggression !== undefined ? base.aggression * 0.8 + aggression * 0.2 : base.aggression) - jit);
  return p;
}

function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
