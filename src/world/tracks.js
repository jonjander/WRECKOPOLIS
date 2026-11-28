// Track catalog (owned by WORLD agent). Each def is generated deterministically from its seed.
// type: 'circuit' (race laps), 'arena' (derby bowl), 'stunt' (stunt arenas are built by modes/stunts using environment)
// theme: 'downtown' | 'suburb' | 'industrial' | 'beach' | 'arena'   timeOfDay: 'day' | 'sunset' | 'dawn' | 'overcast' | 'night'
// USER REQUIREMENT: the game must be BRIGHT and cheerful — sunny days / golden hour. No dark or depressing default tracks.
export const TRACKS = [
  { id: 'downtown', name: 'Neon Downtown', type: 'circuit', theme: 'downtown', timeOfDay: 'day', laps: 3, seed: 1001 },
  { id: 'suburbs', name: 'Maple Heights', type: 'circuit', theme: 'suburb', timeOfDay: 'day', laps: 3, seed: 2002 },
  { id: 'docks', name: 'Rustwater Docks', type: 'circuit', theme: 'industrial', timeOfDay: 'sunset', laps: 3, seed: 3003 },
  { id: 'scrapbowl', name: 'The Scrapbowl', type: 'arena', theme: 'arena', timeOfDay: 'day', seed: 4004 },
];

export const TRACK_BY_ID = Object.fromEntries(TRACKS.map((t) => [t.id, t]));
export function getTrackDef(id) { return TRACK_BY_ID[id] || TRACKS[0]; }
export const CIRCUITS = () => TRACKS.filter((t) => t.type === 'circuit');
export const ARENAS = () => TRACKS.filter((t) => t.type === 'arena');
