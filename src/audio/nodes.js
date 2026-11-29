// AUDIO: node helpers (FIX-AUDIO).
//
// Chromium computes a-rate AudioParams per SAMPLE whenever they have running automation (every setTargetAtTime we
// issue per frame keeps them running): a PannerNode then recomputes azimuth/elevation/distance gain for all 128 frames
// of every render quantum, a BiquadFilterNode recomputes its coefficients (sin/cos/pow) per sample. And because the
// AudioListener is moved with setTargetAtTime every frame, EVERY panner in the graph took that per-sample path.
// Measured with the offline replay of a crash run (--audioReplay): k-rate params cut the audio-thread render cost by
// more than half. k-rate = one value per quantum (2.7 ms), the classic pre-AudioParam panner behaviour; inaudible for
// positions/filters that we smooth with setTargetAtTime anyway.
export function kRate(...params) {
  for (const p of params) { if (p) { try { p.automationRate = 'k-rate'; } catch { /* old engine: stays a-rate */ } } }
}

/** Equal-power PannerNode (inverse distance) with k-rate position/orientation. */
export function makePanner(ctx, ref = 8, rolloff = 1) {
  const p = ctx.createPanner();
  p.panningModel = 'equalpower';
  p.distanceModel = 'inverse';
  p.refDistance = ref; p.rolloffFactor = rolloff; p.maxDistance = 10000;
  kRate(p.positionX, p.positionY, p.positionZ, p.orientationX, p.orientationY, p.orientationZ);
  return p;
}

/** BiquadFilterNode with k-rate frequency/Q/gain/detune. */
export function makeFilter(ctx, type, f, q = 0.707) {
  const b = ctx.createBiquadFilter();
  b.type = type; b.frequency.value = f; b.Q.value = q;
  kRate(b.frequency, b.Q, b.gain, b.detune);
  return b;
}

/** AudioListener params k-rate (see header: otherwise every panner runs per sample). */
export function kRateListener(ctx) {
  const l = ctx.listener;
  if (l) kRate(l.positionX, l.positionY, l.positionZ, l.forwardX, l.forwardY, l.forwardZ, l.upX, l.upY, l.upZ);
}
