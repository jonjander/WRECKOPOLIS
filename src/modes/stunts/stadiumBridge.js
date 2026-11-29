// Stadium builder bridge. Uses WORLD's stunt stadium (src/world/stadium.js); falls back to the MODES-local
// builder if WORLD's throws (never leave a stunt event without a venue).
import { buildStuntStadium } from '../../world/stadium.js';
import { buildFallbackStadium } from './fallbackStadium.js';
import { buildSkiJumpVenue } from './ev_skijump.js';

export function getStadiumBuilder() {
  return async (ctx, opts) => {
    // FIX-EJECTSTUNTS: the ski jump brings its own venue (inrun tower + landing hill); stadium on failure
    if (opts && opts.variant === 'skijump') {
      try { return await buildSkiJumpVenue(ctx, opts); } catch (e) { console.error('[stunt] ski-jump venue failed, using the stadium', e && e.stack || e); }
    }
    try { return await buildStuntStadium(ctx, opts); } catch (e) {
      console.error('[stunt] WORLD stadium failed, using fallback', e && e.stack || e);
      return buildFallbackStadium(ctx, opts);
    }
  };
}
