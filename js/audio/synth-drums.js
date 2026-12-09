/**
 * Procedural Studio Drum Buffer Generator & Stereo Room Reverb IR
 * Produces rich, punchy, stereo AudioBuffers that work identically with
 * waveform visualization, trimming, reverse, envelope shaping, FX, and WAV export.
 */

export const BUILTIN_SOUNDS = [
  { id: 'kick', label: 'Kick', shortLabel: 'KICK', color: 'amber', choke: '' },
  { id: 'snare', label: 'Snare', shortLabel: 'SNARE', color: 'sand', choke: '' },
  { id: 'closed-hh', label: 'Closed HH', shortLabel: 'CLSD HH', color: 'steel', choke: 'A' },
  { id: 'open-hh', label: 'Open HH', shortLabel: 'OPEN HH', color: 'steel', choke: 'A' },
  { id: 'crash', label: 'Crash', shortLabel: 'CRASH', color: 'ivory', choke: '' },
  { id: 'ride', label: 'Ride', shortLabel: 'RIDE', color: 'sage', choke: '' },
  { id: 'clap', label: 'Clap', shortLabel: 'CLAP', color: 'crimson', choke: '' },
  { id: 'rim', label: 'Rimshot', shortLabel: 'RIM', color: 'sand', choke: '' },
  { id: 'tom-hi', label: 'High Tom', shortLabel: 'TOM HI', color: 'amber', choke: '' },
  { id: 'tom-lo', label: 'Low Tom', shortLabel: 'TOM LO', color: 'amber', choke: '' },
  { id: 'shaker', label: 'Shaker', shortLabel: 'SHAKER', color: 'sage', choke: '' },
  { id: 'sub-808', label: '808 Sub', shortLabel: '808', color: 'crimson', choke: 'B' },
];

// Deterministic PRNG so synthesized samples are identical across sessions & exports
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

// Simple 2-pole state-variable filter helper for sample rendering
function createBiquad(type, freq, q, sr) {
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

function softClip(x, drive = 1) {
  return Math.tanh(x * drive) / Math.tanh(drive);
}

function normalizeBuffer(buffer, targetPeak = 0.92) {
  let max = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > max) max = a;
    }
  }
  if (max < 1e-6) return buffer;
  const scale = targetPeak / max;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] *= scale;
    }
  }
  return buffer;
}

function applyTailFade(buffer, fadeSec = 0.006) {
  const fadeSamples = Math.min(Math.floor(fadeSec * buffer.sampleRate), buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < fadeSamples; i++) {
      const idx = buffer.length - 1 - i;
      data[idx] *= i / fadeSamples;
    }
  }
  return buffer;
}

function synthKick(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.48);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rng = createRng(101);
  const clickBp = createBiquad('bandpass', 2400, 1.4, sr);
  const bodyLp = createBiquad('lowpass', 260, 0.8, sr);

  let phase = 0;
  let phase2 = 0;

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    // Fast beater pitch drop + warm sub tail
    const freq = 44 + 135 * Math.exp(-t * 42) + 34 * Math.exp(-t * 140);
    phase += (2 * Math.PI * freq) / sr;
    phase2 += (2 * Math.PI * freq * 2.0) / sr;

    const ampEnv = Math.min(1, t / 0.0018) * Math.exp(-t * 8.2);
    const sub = Math.sin(phase) * ampEnv;
    // Subtle 2nd harmonic punch so kick translates cleanly on iPad speakers
    const punch = bodyLp(Math.sin(phase2) * Math.exp(-t * 22)) * 0.28;
    // Acoustic beater click
    const click = clickBp(rng()) * Math.exp(-t * 260) * 0.42;

    const sample = softClip(sub * 1.15 + punch + click, 1.45);
    L[i] = sample;
    R[i] = sample;
  }

  return normalizeBuffer(applyTailFade(buf), 0.94);
}

function synthSnare(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.36);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rngL = createRng(202);
  const rngR = createRng(203);

  const hpL = createBiquad('highpass', 1150, 0.8, sr);
  const hpR = createBiquad('highpass', 1150, 0.8, sr);
  const bpL = createBiquad('bandpass', 3600, 0.9, sr);
  const bpR = createBiquad('bandpass', 3800, 0.9, sr);
  const snapBp = createBiquad('bandpass', 1750, 1.6, sr);

  let p1 = 0;
  let p2 = 0;

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const f1 = 178 + 95 * Math.exp(-t * 62);
    const f2 = 332 + 60 * Math.exp(-t * 75);
    p1 += (2 * Math.PI * f1) / sr;
    p2 += (2 * Math.PI * f2) / sr;

    const attack = Math.min(1, t / 0.0012);
    const bodyEnv = attack * Math.exp(-t * 22);
    const body = (Math.sin(p1) * 0.72 + Math.sin(p2) * 0.28) * bodyEnv;

    const wireEnv = attack * (0.72 * Math.exp(-t * 14.5) + 0.28 * Math.exp(-t * 36));
    const nL = rngL();
    const nR = rngR();
    const wireL = (hpL(nL) * 0.55 + bpL(nL) * 0.65) * wireEnv;
    const wireR = (hpR(nR) * 0.55 + bpR(nR) * 0.65) * wireEnv;

    const stick = snapBp(nL * 0.5 + nR * 0.5) * Math.exp(-t * 220) * 0.55;

    L[i] = softClip(body * 0.88 + wireL * 0.95 + stick, 1.4);
    R[i] = softClip(body * 0.88 + wireR * 0.95 + stick, 1.4);
  }

  return normalizeBuffer(applyTailFade(buf), 0.92);
}

// Cohesive metallic cymbal generator shared by Closed HH & Open HH
function synthHiHat(ctx, durationSec, decayRate, brightness, seed) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * durationSec);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rngL = createRng(seed);
  const rngR = createRng(seed + 17);

  // Classic 6-oscillator inharmonic metallic cymbal ratios
  const partials = [296.1, 419.8, 521.4, 712.7, 839.2, 1147.6];
  const phases = new Float64Array(partials.length);

  const hpL = createBiquad('highpass', brightness, 0.9, sr);
  const hpR = createBiquad('highpass', brightness * 1.02, 0.9, sr);
  const bpL = createBiquad('bandpass', 9600, 1.1, sr);
  const bpR = createBiquad('bandpass', 10100, 1.1, sr);

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.0014);
    const env = attack * (0.78 * Math.exp(-t * decayRate) + 0.22 * Math.exp(-t * decayRate * 0.42));

    let metal = 0;
    for (let k = 0; k < partials.length; k++) {
      phases[k] += (2 * Math.PI * partials[k] * 3.1) / sr;
      // Soft square harmonic richness
      metal += Math.tanh(Math.sin(phases[k]) * 2.6);
    }
    metal /= partials.length;

    // Slight natural sizzle modulation on longer hats
    const sizzle = 1 + 0.06 * Math.sin(2 * Math.PI * 28 * t);
    const srcL = metal * 0.42 + rngL() * 0.58;
    const srcR = metal * 0.42 + rngR() * 0.58;

    const outL = (hpL(srcL) * 0.65 + bpL(srcL) * 0.55) * env * sizzle;
    const outR = (hpR(srcR) * 0.65 + bpR(srcR) * 0.55) * env * sizzle;

    L[i] = softClip(outL * 1.5, 1.2);
    R[i] = softClip(outR * 1.5, 1.2);
  }

  return normalizeBuffer(applyTailFade(buf, 0.01), 0.84);
}

function synthCrash(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 2.1);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rngL = createRng(501);
  const rngR = createRng(509);

  const partials = [342, 487, 631, 892, 1188, 1521, 2143, 2980];
  const phases = new Float64Array(partials.length);

  const hpL = createBiquad('highpass', 2400, 0.7, sr);
  const hpR = createBiquad('highpass', 2550, 0.7, sr);
  const airL = createBiquad('bandpass', 7200, 0.65, sr);
  const airR = createBiquad('bandpass', 7600, 0.65, sr);
  const splashBp = createBiquad('bandpass', 4200, 1.1, sr);

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.004);
    const shimmer = 1 + 0.09 * Math.sin(2 * Math.PI * 11.5 * t) * Math.exp(-t * 1.2);
    const mainEnv = attack * (0.55 * Math.exp(-t * 2.2) + 0.45 * Math.exp(-t * 5.8)) * shimmer;

    let metal = 0;
    for (let k = 0; k < partials.length; k++) {
      phases[k] += (2 * Math.PI * partials[k] * 1.65) / sr;
      metal += Math.tanh(Math.sin(phases[k]) * 2.2) * (1 / (1 + k * 0.14));
    }
    metal *= 0.24;

    const nL = rngL();
    const nR = rngR();
    const splash = splashBp((nL + nR) * 0.5) * Math.exp(-t * 28) * 0.45;

    const washL = hpL(nL * 0.72 + metal) * 0.55 + airL(nL * 0.7 + metal) * 0.65;
    const washR = hpR(nR * 0.72 + metal) * 0.55 + airR(nR * 0.7 + metal) * 0.65;

    L[i] = softClip((washL * mainEnv + splash) * 1.35, 1.2);
    R[i] = softClip((washR * mainEnv + splash) * 1.35, 1.2);
  }

  return normalizeBuffer(applyTailFade(buf, 0.08), 0.86);
}

function synthRide(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 1.65);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rngL = createRng(601);
  const rngR = createRng(613);

  // Ride bell & bow harmonic modes for crisp defined ping
  const bellFreqs = [884, 1468, 2610, 4120, 5830];
  const bellPhases = new Float64Array(bellFreqs.length);
  const bellDecays = [3.6, 5.2, 8.8, 12.5, 16.0];

  const hpL = createBiquad('highpass', 4200, 0.8, sr);
  const hpR = createBiquad('highpass', 4380, 0.8, sr);
  const bowL = createBiquad('bandpass', 8200, 1.2, sr);
  const bowR = createBiquad('bandpass', 8600, 1.2, sr);
  const tipBp = createBiquad('bandpass', 3400, 2.2, sr);

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.0016);

    let ping = 0;
    for (let k = 0; k < bellFreqs.length; k++) {
      bellPhases[k] += (2 * Math.PI * bellFreqs[k]) / sr;
      ping += Math.sin(bellPhases[k]) * Math.exp(-t * bellDecays[k]) * (0.28 / (1 + k * 0.35));
    }

    const nL = rngL();
    const nR = rngR();
    const tip = tipBp((nL + nR) * 0.5) * Math.exp(-t * 140) * 0.42;

    const tailEnv = attack * (0.45 * Math.exp(-t * 2.4) + 0.55 * Math.exp(-t * 6.5));
    const shimmer = 1 + 0.06 * Math.sin(2 * Math.PI * 16 * t);

    const washL = (hpL(nL) * 0.42 + bowL(nL) * 0.68) * tailEnv * shimmer;
    const washR = (hpR(nR) * 0.42 + bowR(nR) * 0.68) * tailEnv * shimmer;

    L[i] = softClip((ping * 0.95 + tip + washL * 0.82) * 1.25, 1.15);
    R[i] = softClip((ping * 0.92 + tip + washR * 0.82) * 1.25, 1.15);
  }

  return normalizeBuffer(applyTailFade(buf, 0.07), 0.86);
}

function synthClap(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.34);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rngL = createRng(701);
  const rngR = createRng(709);

  const bpL = createBiquad('bandpass', 1450, 1.1, sr);
  const bpR = createBiquad('bandpass', 1520, 1.1, sr);
  const hpL = createBiquad('highpass', 720, 0.7, sr);
  const hpR = createBiquad('highpass', 720, 0.7, sr);

  // Classic 3-burst micro-flam + reverb tail
  const bursts = [0, 0.011, 0.022, 0.032];

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    let env = 0;
    for (let b = 0; b < bursts.length; b++) {
      const dt = t - bursts[b];
      if (dt >= 0) {
        const decay = b === bursts.length - 1 ? 14.5 : 145;
        env += Math.exp(-dt * decay) * (b === bursts.length - 1 ? 0.95 : 0.78);
      }
    }
    const sL = hpL(bpL(rngL())) * env;
    const sR = hpR(bpR(rngR())) * env;
    L[i] = softClip(sL * 1.8, 1.3);
    R[i] = softClip(sR * 1.8, 1.3);
  }

  return normalizeBuffer(applyTailFade(buf), 0.9);
}

function synthRim(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.12);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rng = createRng(801);
  const bp = createBiquad('bandpass', 1750, 2.2, sr);

  let p1 = 0, p2 = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    p1 += (2 * Math.PI * (420 + 180 * Math.exp(-t * 180))) / sr;
    p2 += (2 * Math.PI * 1680) / sr;
    const wood = (Math.sin(p1) * 0.65 + Math.sin(p2) * 0.45) * Math.exp(-t * 58);
    const crack = bp(rng()) * Math.exp(-t * 160) * 0.55;
    const out = softClip((wood + crack) * 1.3, 1.4);
    L[i] = out;
    R[i] = out;
  }

  return normalizeBuffer(applyTailFade(buf), 0.9);
}

function synthTom(ctx, baseFreq, seed) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.46);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rng = createRng(seed);
  const atkBp = createBiquad('bandpass', baseFreq * 5, 1.2, sr);

  let p1 = 0, p2 = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const f = baseFreq + baseFreq * 0.85 * Math.exp(-t * 28);
    p1 += (2 * Math.PI * f) / sr;
    p2 += (2 * Math.PI * f * 1.58) / sr;
    const env = Math.min(1, t / 0.002) * Math.exp(-t * 7.8);
    const tone = (Math.sin(p1) * 0.82 + Math.sin(p2) * 0.18 * Math.exp(-t * 14)) * env;
    const stick = atkBp(rng()) * Math.exp(-t * 180) * 0.25;
    const out = softClip((tone + stick) * 1.2, 1.3);
    L[i] = out;
    R[i] = out;
  }

  return normalizeBuffer(applyTailFade(buf), 0.9);
}

function synthShaker(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.14);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rngL = createRng(901);
  const rngR = createRng(907);
  const bpL = createBiquad('bandpass', 7200, 1.3, sr);
  const bpR = createBiquad('bandpass', 7600, 1.3, sr);

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const rise = Math.min(1, t / 0.018);
    const env = rise * Math.exp(-Math.max(0, t - 0.016) * 32);
    L[i] = bpL(rngL()) * env;
    R[i] = bpR(rngR()) * env;
  }

  return normalizeBuffer(applyTailFade(buf), 0.8);
}

function synth808(ctx) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.85);
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  let phase = 0;

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const freq = 46 + 110 * Math.exp(-t * 58);
    phase += (2 * Math.PI * freq) / sr;
    const env = Math.min(1, t / 0.0025) * Math.exp(-t * 3.4);
    const raw = Math.sin(phase) * env;
    const out = softClip(raw * 1.4, 1.8);
    L[i] = out;
    R[i] = out;
  }

  return normalizeBuffer(applyTailFade(buf, 0.02), 0.94);
}

/**
 * Render any built-in sound ID into a stereo AudioBuffer.
 */
export function renderBuiltinSound(ctx, soundId) {
  switch (soundId) {
    case 'kick':
      return synthKick(ctx);
    case 'snare':
      return synthSnare(ctx);
    case 'closed-hh':
      return synthHiHat(ctx, 0.095, 58, 6800, 301);
    case 'open-hh':
      return synthHiHat(ctx, 0.72, 6.2, 5400, 401);
    case 'crash':
      return synthCrash(ctx);
    case 'ride':
      return synthRide(ctx);
    case 'clap':
      return synthClap(ctx);
    case 'rim':
      return synthRim(ctx);
    case 'tom-hi':
      return synthTom(ctx, 165, 851);
    case 'tom-lo':
      return synthTom(ctx, 96, 861);
    case 'shaker':
      return synthShaker(ctx);
    case 'sub-808':
      return synth808(ctx);
    default:
      return null;
  }
}

/**
 * Generates a warm, studio-damped stereo room reverb Impulse Response.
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
