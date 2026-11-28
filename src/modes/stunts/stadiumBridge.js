// Stadium builder bridge (owned by MODES agent).
// WORLD writes src/world/stadium.js -> buildStuntStadium(ctx, {seed, timeOfDay, variant}). It does not exist on the
// modes branch, so this returns the fallback. LEAD at integration: replace the body with
//   import { buildStuntStadium } from '../../world/stadium.js';
//   export function getStadiumBuilder() { return buildStuntStadium; }
// (StuntMode copes with both: it only relies on the documented return shape; water uses stadium.isInWater?.(pos) /
//  stadium.water?.level when present, else treats y=0 inside the landing zone as the lake surface for 'water' variants.)
import { buildFallbackStadium } from './fallbackStadium.js';

export function getStadiumBuilder() { return buildFallbackStadium; }
