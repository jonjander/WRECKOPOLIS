// Mode registry (owned by MODES agent). EventDef.kind -> Mode class.
import { RaceMode } from './RaceMode.js';

const REGISTRY = {
  race: RaceMode,
  attract: RaceMode,  // menu background demo (all AI, spectator camera)
};

export function createMode(def, ctx) {
  const Cls = REGISTRY[def.kind] || RaceMode;
  return new Cls(def, ctx);
}

/** Catalog for UI/session playlist generation: [{kind, id, name, desc}] */
export const EVENT_TYPES = [
  { kind: 'race', name: 'Race', desc: 'Laps around the city. First across the line wins.' },
];
