/**
 * Quick Drum — Shared Audio DSP Primitives
 * Deterministic PRNG, 2-pole Biquad filter, and Studio Room Reverb IR generator
 * shared across live AudioEngine, MasterFxRack, DrumSynth, and Offline WAV export.
 */

/**
 * Deterministic LCG PRNG returning values in [-1, 1) so procedural reverb tails,
 * tape hiss, and synth noise are identical across live playback and offline export.
 */
export function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/**
 * Static 2-pole Biquad filter processor for offline buffer/IR generation.
 */
export function createBiquad(type, freq, q, sr) {
  const w0 = (2 * Math.PI * Math.min(freq, sr * 0.46)) / sr;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * Math.max(0.1, q));

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  if (type === 'lowpass') {
    b0 = (1 - cosw0) / 2;
    b1 = 1 - cosw0;
    b2 = (1 - cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosw0) / 2;
    b1 = -(1 + cosw0);
    b2 = (1 + cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  } else if (type === 'bandpass') {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  }

  const nb0 = b0 / a0, nb1 = b1 / a0, nb2 = b2 / a0;
  const na1 = a1 / a0, na2 = a2 / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;

  return (x) => {
    const y = nb0 * x + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    x2 = x1; x1 = x;
    y2 = y1; y1 = y;
    return y;
  };
}

/**
 * Generates a warm, studio-damped stereo room reverb Impulse Response
 * used by the per-pad VERB send bus in live playback and WAV export.
 */
export function createReverbImpulse(ctx, duration = 1.25, decay = 2.6) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * duration);
  const ir = ctx.createBuffer(2, len, sr);
  const rngL = createRng(1337);
  const rngR = createRng(7331);
  const lpL = createBiquad('lowpass', 4800, 0.7, sr);
  const lpR = createBiquad('lowpass', 4600, 0.7, sr);
  const hpL = createBiquad('highpass', 180, 0.7, sr);
  const hpR = createBiquad('highpass', 180, 0.7, sr);

  const preDelaySamples = Math.floor(0.011 * sr);
  const chL = ir.getChannelData(0);
  const chR = ir.getChannelData(1);

  for (let i = preDelaySamples; i < len; i++) {
    const norm = (i - preDelaySamples) / (len - preDelaySamples);
    const env = Math.pow(1 - norm, decay);
    chL[i] = hpL(lpL(rngL())) * env * 0.6;
    chR[i] = hpR(lpR(rngR())) * env * 0.6;
  }
  return ir;
}
