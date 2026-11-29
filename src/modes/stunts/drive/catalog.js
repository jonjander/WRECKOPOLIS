// DRIVING challenges (owned by MODES / FIX-DRIVESTUNTS): stunt events where you keep your seat. Kind 'stunt' (so the
// lobby ONE EVENT stunt list, cup playlists, parallel play, results and ghosts all work unchanged) with flow:'drive';
// src/modes/index.js routes these stuntIds to DriveChallengeMode instead of the eject-style StuntMode.
//
// Entry: {id, name, desc, unit, flow:'drive', hint, timeLimit?, create(mode) -> challenge}
// challenge contract: see the header of DriveChallengeMode.js.
import { createHillClimb } from './hillclimb.js';
import { createPrecision } from './precision.js';

export const DRIVE_STUNTS = [
  {
    id: 'hillclimb', name: 'MOUNT MAYHEM', unit: 'pts', flow: 'drive', create: createHillClimb,
    desc: 'Obstacle course, then the steepest hill in the county. Climb as high as you can. Summit = time bonus.',
    hint: 'Carry speed into the hill!',
  },
  {
    id: 'precision', name: 'TIGHT SQUEEZE', unit: 'pts', flow: 'drive', create: createPrecision,
    desc: 'Speed is locked, you only steer. Hard gates shrink until they are exactly as wide as your car.',
    hint: 'Steer only. Thread the needle!',
  },
];

const BY_ID = Object.fromEntries(DRIVE_STUNTS.map((s) => [s.id, s]));
export function isDriveStunt(id) { return !!BY_ID[id]; }
export function getDriveStunt(id) { return BY_ID[id] || DRIVE_STUNTS[0]; }
