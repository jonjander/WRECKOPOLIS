// Mode registry (owned by MODES agent). EventDef.kind -> Mode class, plus the EVENT_TYPES catalog used by the UI
// and the Session playlist generator.
import { RaceMode } from './RaceMode.js';
import { DerbyMode } from './DerbyMode.js';
import { AttractMode } from './AttractMode.js';
import { StuntMode } from './stunts/StuntMode.js';
import { STUNTS } from './stunts/events.js';
import { getFormat, formatSub } from './stunts/format.js';

const REGISTRY = {
  race: RaceMode,
  derby: DerbyMode,
  stunt: StuntMode,
  attract: AttractMode,  // menu background demo (all AI, spectator camera)
};

export function createMode(def, ctx) {
  const Cls = REGISTRY[def.kind] || RaceMode;
  return new Cls(def, ctx);
}

/** Catalog for UI/session playlist generation: [{kind, trackId?, stuntId?, name, desc, unit?}] */
export const EVENT_TYPES = [
  { kind: 'race', name: 'Race', desc: 'Laps around town. Trade paint, take shortcuts, first across the line wins.' },
  { kind: 'derby', trackId: 'scrapbowl', name: 'Demolition Derby', desc: 'Three minutes in the Scrapbowl. Last car rolling wins, otherwise most carnage.' },
  // (sub/format: FIX-STUNTFLOW scoring series, e.g. "3 FRAMES · STRIKES & SPARES COUNT" for the loading screen)
  ...STUNTS.map((s) => ({ kind: 'stunt', stuntId: s.id, name: s.name, desc: s.desc, unit: s.unit, format: getFormat(s).type, sub: formatSub(getFormat(s)) })),
];

export const STUNT_IDS = STUNTS.map((s) => s.id);
export { STUNTS };
