// Mode registry (owned by MODES agent). EventDef.kind -> Mode class, plus the EVENT_TYPES catalog used by the UI
// and the Session playlist generator.
import { RaceMode } from './RaceMode.js';
import { DerbyMode } from './DerbyMode.js';
import { AttractMode } from './AttractMode.js';
import { StuntMode } from './stunts/StuntMode.js';
import { STUNTS } from './stunts/events.js';
import { getFormat, formatSub } from './stunts/format.js';
import { DriveChallengeMode } from './stunts/drive/DriveChallengeMode.js'; // FIX-DRIVESTUNTS: driving challenges (kind 'stunt', flow 'drive')
import { DRIVE_STUNTS, isDriveStunt } from './stunts/drive/catalog.js';

const REGISTRY = {
  race: RaceMode,
  derby: DerbyMode,
  stunt: StuntMode,
  attract: AttractMode,  // menu background demo (all AI, spectator camera)
};

export function createMode(def, ctx) {
  const Cls = def.kind === 'stunt' && isDriveStunt(def.stuntId) ? DriveChallengeMode : (REGISTRY[def.kind] || RaceMode);
  return new Cls(def, ctx);
}

/** Catalog for UI/session playlist generation: [{kind, trackId?, stuntId?, name, desc, unit?}] */
export const EVENT_TYPES = [
  { kind: 'race', name: 'Race', desc: 'Laps around town. Trade paint, take shortcuts, first across the line wins.' },
  { kind: 'derby', trackId: 'scrapbowl', name: 'Demolition Derby', desc: 'Three minutes in the Scrapbowl. Last car rolling wins, otherwise most carnage.' },
  { kind: 'derby', trackId: 'parkinglot', name: 'Parking Lot Derby', desc: 'Mega Mall Lot: carts, curbs, parked junk and a loading dock to launch off. Last car rolling wins.' },
  { kind: 'derby', trackId: 'figure8', name: 'Figure 8 Derby', desc: 'Crossover Speedway: lap the eight and T-bone them at the crossover. Last car rolling wins.' },
  { kind: 'derby', trackId: 'skydeck', name: 'Sky Deck Derby', desc: 'A platform in the clouds that crumbles away. Fall off and you are out. Push them over!' },
  // (sub/format: FIX-STUNTFLOW scoring series, e.g. "3 FRAMES · STRIKES & SPARES COUNT" for the loading screen)
  ...STUNTS.map((s) => ({ kind: 'stunt', stuntId: s.id, name: s.name, desc: s.desc, unit: s.unit, format: getFormat(s).type, sub: formatSub(getFormat(s)) })),
  ...DRIVE_STUNTS.map((s) => ({ kind: 'stunt', stuntId: s.id, name: s.name, desc: s.desc, unit: s.unit, flow: 'drive' })),
];

export const STUNT_IDS = STUNTS.map((s) => s.id);
export { STUNTS };
