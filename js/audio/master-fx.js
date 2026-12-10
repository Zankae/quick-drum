/**
 * Quick Drum — 4-Stage Studio Master FX Bus Rack
 *
 * Signal Chain (Audible & Visual Order):
 *   Input -> [1. 4-Band EQ + HPF/LPF]
 *         -> [2. Bus Compressor]       (pure serial insert, zero parallel lookahead comb delay)
 *         -> [3. Tape (Reel / Cass)]   (after Compressor: magnetic saturation, wow/flutter, hiss, age)
 *         -> [4. Hi-Fi Reverb]         (full-air stereo IR, 0.12s–4.0s decay, dedicated wet HPF & DAMP)
 *         -> Output
 *
 * Shared identically by real-time Web Audio playback (AudioEngine)
 * and OfflineAudioContext .wav Loop Export.
 */

export function createDefaultMasterFx() {
  return {
    eq: {
      enabled: false,
      hpf: 20,          // 20 .. 800 Hz (20 = OFF)
      lpf: 20000,       // 1500 .. 20000 Hz (20000 = OFF)
      lowGain: 0,       // -15 .. +15 dB
      lowFreq: 90,      // 30 .. 600 Hz
      lowMidGain: 0,    // -15 .. +15 dB
      lowMidFreq: 450,  // 150 .. 2500 Hz
      highMidGain: 0,   // -15 .. +15 dB
      highMidFreq: 2500,// 800 .. 8000 Hz
      highGain: 0,      // -15 .. +15 dB
      highFreq: 6500,   // 1200 .. 16000 Hz
    },
    comp: {
      enabled: false,
      threshold: -20,   // -48 .. 0 dB
      ratio: 4.0,       // 1.5 .. 20
      attack: 0.008,    // 0.0005 .. 0.10 s
      release: 0.12,    // 0.02 .. 0.60 s
      makeup: 3.0,      // 0 .. +18 dB
    },
    tape: {
      enabled: false,
      mode: 'reel',     // 'reel' | 'cassette'
      drive: 0.35,      // 0 .. 1 (magnetic saturation + head bump)
      wow: 0.28,        // 0 .. 1 (wow & flutter pitch/time wobble)
      hiss: 0.18,       // 0 .. 1 (analog tape noise floor)
      age: 0.25,        // 0 .. 1 (oxide wear / HF roll-off)
    },
    reverb: {
      enabled: false,
      mix: 0.28,        // 0 .. 1
      decay: 0.75,      // 0.12 .. 4.0 s
      hpf: 160,         // 20 .. 1200 Hz
      damp: 14000,      // 1500 .. 20000 Hz
      preDelay: 0.012,  // 0 .. 0.10 s
    },
  };
}

function clamp(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function cloneMasterFx(src) {
  const def = createDefaultMasterFx();
  if (!src || typeof src !== 'object') return def;

  const eq = src.eq || {};
  const comp = src.comp || {};
  const tape = src.tape || {};
  const rev = src.reverb || {};

  return {
    eq: {
      enabled: Boolean(eq.enabled),
      hpf: clamp(eq.hpf, 20, 800, def.eq.hpf),
      lpf: clamp(eq.lpf, 1500, 20000, def.eq.lpf),
      lowGain: clamp(eq.lowGain, -15, 15, def.eq.lowGain),
      lowFreq: clamp(eq.lowFreq, 30, 600, def.eq.lowFreq),
      lowMidGain: clamp(eq.lowMidGain, -15, 15, def.eq.lowMidGain),
      lowMidFreq: clamp(eq.lowMidFreq, 150, 2500, def.eq.lowMidFreq),
      highMidGain: clamp(eq.highMidGain, -15, 15, def.eq.highMidGain),
      highMidFreq: clamp(eq.highMidFreq, 800, 8000, def.eq.highMidFreq),
      highGain: clamp(eq.highGain, -15, 15, def.eq.highGain),
      highFreq: clamp(eq.highFreq, 1200, 16000, def.eq.highFreq),
    },
    comp: {
      enabled: Boolean(comp.enabled),
      threshold: clamp(comp.threshold, -48, 0, def.comp.threshold),
      ratio: clamp(comp.ratio, 1.5, 20, def.comp.ratio),
      attack: clamp(comp.attack, 0.0005, 0.1, def.comp.attack),
      release: clamp(comp.release, 0.02, 0.6, def.comp.release),
      makeup: clamp(comp.makeup, 0, 18, def.comp.makeup),
    },
    tape: {
      enabled: Boolean(tape.enabled),
      mode: tape.mode === 'cassette' ? 'cassette' : 'reel',
      drive: clamp(tape.drive, 0, 1, def.tape.drive),
      wow: clamp(tape.wow, 0, 1, def.tape.wow),
      hiss: clamp(tape.hiss, 0, 1, def.tape.hiss),
      age: clamp(tape.age, 0, 1, def.tape.age),
    },
    reverb: {
      enabled: Boolean(rev.enabled),
      mix: clamp(rev.mix, 0, 1, def.reverb.mix),
      decay: clamp(rev.decay, 0.12, 4.0, def.reverb.decay),
      hpf: clamp(rev.hpf, 20, 1200, def.reverb.hpf),
      damp: clamp(rev.damp, 1500, 20000, def.reverb.damp),
      preDelay: clamp(rev.preDelay, 0, 0.1, def.reverb.preDelay),
    },
  };
}

// =========================================================================
// Shared Tape & Hi-Fi Reverb DSP Helpers
// =========================================================================

const tapeCurveCache = new Map();

function getTapeSaturationCurve(mode, drive) {
  const key = `${mode}:${Math.round(drive * 50)}`;
  if (tapeCurveCache.has(key)) return tapeCurveCache.get(key);

  const n = 2048;
  const curve = new Float32Array(n);
  const isCass = mode === 'cassette';

  // Reel-to-reel: smoother transformer warmth & subtle even harmonics
  // Cassette: tighter headroom, asymmetric magnetic saturation & gentle mid crunch
  const preGain = isCass ? 1.3 + drive * 7.8 : 1.05 + drive * 4.2;
  const bias = isCass ? 0.085 * drive : 0.04 * drive;
  const norm = Math.tanh(preGain + bias) || 1;

  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    const driven = x * preGain + bias * (x * x);
    let y = Math.tanh(driven) / norm;
    if (isCass && drive > 0.25) {
      y = Math.tanh(y * (1 + drive * 0.65)) / Math.tanh(1 + drive * 0.65);
    }
    curve[i] = y;
  }

  tapeCurveCache.set(key, curve);
  return curve;
}

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

function createTapeHissBuffer(ctx, durationSec = 4.0) {
  const sr = ctx.sampleRate || 44100;
  const len = Math.floor(sr * durationSec);
  const buf = ctx.createBuffer(2, len, sr);
  const chL = buf.getChannelData(0);
  const chR = buf.getChannelData(1);
  const rngL = createRng(4242);
  const rngR = createRng(9191);

  let b0L = 0, b1L = 0, b2L = 0;
  let b0R = 0, b1R = 0, b2R = 0;

  for (let i = 0; i < len; i++) {
    const wL = rngL();
    const wR = rngR();
    b0L = 0.997 * b0L + wL * 0.029;
    b1L = 0.985 * b1L + wL * 0.032;
    b2L = 0.950 * b2L + wL * 0.048;

    b0R = 0.997 * b0R + wR * 0.029;
    b1R = 0.985 * b1R + wR * 0.032;
    b2R = 0.950 * b2R + wR * 0.048;

    const crackleL = Math.abs(wL) > 0.9985 ? wL * 0.55 : 0;
    const crackleR = Math.abs(wR) > 0.9985 ? wR * 0.55 : 0;

    chL[i] = (b0L + b1L + b2L + wL * 0.24 + crackleL) * 0.35;
    chR[i] = (b0R + b1R + b2R + wR * 0.24 + crackleR) * 0.35;
  }

  return buf;
}

/**
 * Generates a high-fidelity, full-bandwidth (20 Hz – 20 kHz) stereo reverb
 * Impulse Response with specular early reflections, smooth diffusion bloom,
 * full air shimmer, and natural frequency-dependent RT60 tail decay.
 */
function createHiFiReverbImpulse(ctx, decaySec = 0.75) {
  const sr = ctx.sampleRate || 44100;
  const rt60 = Math.max(0.12, Math.min(4.0, decaySec));
  // Buffer slightly past RT60 so the tail settles cleanly to silence with zero truncation click
  const totalDur = Math.max(0.16, rt60 * 1.25);
  const len = Math.max(256, Math.floor(sr * totalDur));
  const ir = ctx.createBuffer(2, len, sr);
  const chL = ir.getChannelData(0);
  const chR = ir.getChannelData(1);

  const rngL = createRng(19873);
  const rngR = createRng(64151);

  // 1. Prime-spaced studio early reflections (crisp, wide, bright acoustic bloom)
  const erTaps = [
    { ms: 2.3, gL: 0.42, gR: 0.14 },
    { ms: 4.1, gL: 0.16, gR: 0.40 },
    { ms: 6.7, gL: 0.34, gR: -0.18 },
    { ms: 9.8, gL: -0.15, gR: 0.33 },
    { ms: 13.4, gL: 0.28, gR: 0.20 },
    { ms: 17.9, gL: -0.22, gR: 0.26 },
    { ms: 22.6, gL: 0.22, gR: -0.19 },
    { ms: 28.3, gL: -0.17, gR: 0.21 },
    { ms: 34.7, gL: 0.16, gR: 0.14 },
  ];

  // Scale early-reflection spacing gently for ultra-short tight drum decays
  const erScale = Math.min(1, rt60 / 0.35);
  for (const tap of erTaps) {
    const idx = Math.floor((tap.ms * erScale * 0.001) * sr);
    if (idx > 0 && idx < len - 3) {
      // Short 3-sample bright impulse cluster per reflection (preserves full 20kHz air)
      chL[idx] += tap.gL * 0.42;
      chL[idx + 1] += tap.gL * 0.14;
      chR[idx] += tap.gR * 0.42;
      chR[idx + 1] += tap.gR * 0.14;
    }
  }

  // 2. Dense, decorrelated full-bandwidth stereo late tail
  // Exponential RT60 decay (-60 dB at t = rt60): exp(-6.907755 * t / rt60)
  const lowDecayRate = 6.907755 / rt60;
  // High air band decays slightly faster than lows on long tails (natural acoustic air absorption)
  // while remaining wide-open and sparkling throughout the early & mid body!
  const airDecayRate = 6.907755 / (rt60 * 0.78);
  const bloomSec = Math.min(0.022, rt60 * 0.14);
  const fadeOutSamples = Math.min(Math.floor(0.015 * sr), Math.floor(len * 0.12));

  // Split white noise via gentle 1-pole crossover (~3.2 kHz) so lows and crisp air
  // each evolve with natural independent envelopes while summing completely flat at t=0!
  const xoverA = Math.exp((-2 * Math.PI * 3200) / sr);
  let lpL = 0;
  let lpR = 0;
  // Subtle DC blocker (~24 Hz)
  const dcA = Math.exp((-2 * Math.PI * 24) / sr);
  let dcL = 0;
  let dcR = 0;

  // Normalize energy smoothly across short vs long decays so short decays stay present
  // and long decays don't clip
  const gainComp = 0.46 / Math.pow(Math.max(0.25, rt60), 0.22);

  for (let i = 0; i < len; i++) {
    const t = i / sr;

    // Gaussian-approximated dense noise (sum of 2 uniform draws = silkier, less grainy tail)
    const nL = (rngL() + rngL()) * 0.5;
    const nR = (rngR() + rngR()) * 0.5;

    lpL = xoverA * lpL + (1 - xoverA) * nL;
    lpR = xoverA * lpR + (1 - xoverA) * nR;
    const hiL = nL - lpL;
    const hiR = nR - lpR;

    const bloom = t < bloomSec ? t / Math.max(0.0005, bloomSec) : 1;
    const envLow = bloom * Math.exp(-t * lowDecayRate);
    // Extra subtle air sheen (+18%) in the high band keeps hats & snare wires sparkling!
    const envAir = bloom * Math.exp(-t * airDecayRate) * 1.18;

    let sL = lpL * envLow + hiL * envAir;
    let sR = lpR * envLow + hiR * envAir;

    // Gentle DC high-pass
    dcL = dcA * dcL + (1 - dcA) * sL;
    dcR = dcA * dcR + (1 - dcA) * sR;
    sL -= dcL;
    sR -= dcR;

    // Smooth zero-click tail end fade
    let tailFade = 1;
    if (i >= len - fadeOutSamples) {
      tailFade = (len - 1 - i) / Math.max(1, fadeOutSamples);
    }

    chL[i] += sL * gainComp * tailFade;
    chR[i] += sR * gainComp * tailFade;
  }

  return ir;
}

function getReverbDecayStep(decaySec) {
  const minL = Math.log(0.12);
  const maxL = Math.log(4.0);
  const clamped = Math.max(0.12, Math.min(4.0, decaySec || 0.75));
  const norm = (Math.log(clamped) - minL) / (maxL - minL);
  const step = Math.round(norm * 27);
  const snappedSec = Math.exp(minL + (step / 27) * (maxL - minL));
  return { step, snappedSec };
}

// =========================================================================
// Real-Time Master FX Rack (Web Audio Graph with Smooth Automation)
// =========================================================================

export class MasterFxRack {
  constructor(ctx) {
    this.ctx = ctx;
    this.state = createDefaultMasterFx();
    this._reverbStep = -1;
    this._reverbIrCache = new Map();

    this.input = ctx.createGain();
    this.output = ctx.createGain();

    this._buildGraph();
    this.applyState(this.state, true);
  }

  _buildGraph() {
    const ctx = this.ctx;

    // -----------------------------------------------------------------------
    // 1. 4-Band Master EQ + HPF & LPF (Clean Bypass Switch)
    // -----------------------------------------------------------------------
    this.eqBypass = ctx.createGain();
    this.eqWet = ctx.createGain();
    this.eqOut = ctx.createGain();

    this.eqHpf = ctx.createBiquadFilter();
    this.eqHpf.type = 'highpass';
    this.eqHpf.Q.value = 0.707;

    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = 'lowshelf';

    this.eqLowMid = ctx.createBiquadFilter();
    this.eqLowMid.type = 'peaking';
    this.eqLowMid.Q.value = 1.0;

    this.eqHighMid = ctx.createBiquadFilter();
    this.eqHighMid.type = 'peaking';
    this.eqHighMid.Q.value = 1.0;

    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = 'highshelf';

    this.eqLpf = ctx.createBiquadFilter();
    this.eqLpf.type = 'lowpass';
    this.eqLpf.Q.value = 0.707;

    this.input.connect(this.eqBypass);
    this.eqBypass.connect(this.eqOut);

    this.input.connect(this.eqHpf);
    this.eqHpf.connect(this.eqLow);
    this.eqLow.connect(this.eqLowMid);
    this.eqLowMid.connect(this.eqHighMid);
    this.eqHighMid.connect(this.eqHigh);
    this.eqHigh.connect(this.eqLpf);
    this.eqLpf.connect(this.eqWet);
    this.eqWet.connect(this.eqOut);

    // -----------------------------------------------------------------------
    // 2. Bus Compressor — BEFORE Tape! (100% Serial Insert: Zero Lookahead Comb Delay)
    // -----------------------------------------------------------------------
    this.compBypass = ctx.createGain();
    this.compWet = ctx.createGain();
    this.compMakeup = ctx.createGain();
    this.compOut = ctx.createGain();

    this.compNode = ctx.createDynamicsCompressor();
    this.compNode.knee.value = 4.0;

    this.eqOut.connect(this.compBypass);
    this.compBypass.connect(this.compOut);

    this.eqOut.connect(this.compNode);
    this.compNode.connect(this.compMakeup);
    this.compMakeup.connect(this.compWet);
    this.compWet.connect(this.compOut);

    // -----------------------------------------------------------------------
    // 3. Tape Machine (Reel-to-Reel & Cassette) — AFTER Compressor!
    // -----------------------------------------------------------------------
    this.tapeIn = ctx.createGain();
    this.tapeDry = ctx.createGain();
    this.tapeWet = ctx.createGain();
    this.tapeOut = ctx.createGain();

    this.compOut.connect(this.tapeIn);
    this.tapeIn.connect(this.tapeDry);
    this.tapeDry.connect(this.tapeOut);

    this.tapeHp = ctx.createBiquadFilter();
    this.tapeHp.type = 'highpass';
    this.tapeHp.Q.value = 0.7;

    this.tapeBump = ctx.createBiquadFilter();
    this.tapeBump.type = 'peaking';
    this.tapeBump.Q.value = 1.1;

    this.tapeMid = ctx.createBiquadFilter();
    this.tapeMid.type = 'peaking';
    this.tapeMid.frequency.value = 1250;
    this.tapeMid.Q.value = 0.9;

    this.tapeShaper = ctx.createWaveShaper();
    this.tapeShaper.oversample = '2x';

    this.tapeLp = ctx.createBiquadFilter();
    this.tapeLp.type = 'lowpass';
    this.tapeLp.Q.value = 0.65;

    // Wow & Flutter modulated delay line (14ms center allows smooth pitch drift both ways)
    this.tapeDelay = ctx.createDelay(0.1);
    this.tapeDelay.delayTime.value = 0.014;

    this.wowOsc = ctx.createOscillator();
    this.wowOsc.type = 'sine';
    this.wowOsc.frequency.value = 0.55;
    this.wowGain = ctx.createGain();
    this.wowGain.gain.value = 0;
    this.wowOsc.connect(this.wowGain);
    this.wowGain.connect(this.tapeDelay.delayTime);
    this.wowOsc.start();

    this.flutterOsc = ctx.createOscillator();
    this.flutterOsc.type = 'sine';
    this.flutterOsc.frequency.value = 5.8;
    this.flutterGain = ctx.createGain();
    this.flutterGain.gain.value = 0;
    this.flutterOsc.connect(this.flutterGain);
    this.flutterGain.connect(this.tapeDelay.delayTime);
    this.flutterOsc.start();

    // Subtle cassette micro-dropout / amplitude flutter modulation
    this.tapeDropGain = ctx.createGain();
    this.tapeDropGain.gain.value = 1;
    this.dropOsc = ctx.createOscillator();
    this.dropOsc.type = 'triangle';
    this.dropOsc.frequency.value = 1.37;
    this.dropDepth = ctx.createGain();
    this.dropDepth.gain.value = 0;
    this.dropOsc.connect(this.dropDepth);
    this.dropDepth.connect(this.tapeDropGain.gain);
    this.dropOsc.start();

    // Tape Hiss Loop (shaped distinctly for Reel vs Cassette)
    this.hissSource = ctx.createBufferSource();
    this.hissSource.buffer = createTapeHissBuffer(ctx, 4.0);
    this.hissSource.loop = true;
    this.hissHp = ctx.createBiquadFilter();
    this.hissHp.type = 'highpass';
    this.hissHp.frequency.value = 3200;
    this.hissLp = ctx.createBiquadFilter();
    this.hissLp.type = 'lowpass';
    this.hissLp.frequency.value = 11000;
    this.hissGain = ctx.createGain();
    this.hissGain.gain.value = 0;

    this.hissSource.connect(this.hissHp);
    this.hissHp.connect(this.hissLp);
    this.hissLp.connect(this.hissGain);
    this.hissGain.connect(this.tapeWet);
    this.hissSource.start();

    this.tapeIn.connect(this.tapeHp);
    this.tapeHp.connect(this.tapeBump);
    this.tapeBump.connect(this.tapeMid);
    this.tapeMid.connect(this.tapeShaper);
    this.tapeShaper.connect(this.tapeLp);
    this.tapeLp.connect(this.tapeDelay);
    this.tapeDelay.connect(this.tapeDropGain);
    this.tapeDropGain.connect(this.tapeWet);
    this.tapeWet.connect(this.tapeOut);

    // -----------------------------------------------------------------------
    // 4. Hi-Fi Master Reverb (Pre-Delay + Full-Air Stereo IR + HPF + DAMP + Air Shelf)
    // -----------------------------------------------------------------------
    this.revDry = ctx.createGain();
    this.revWet = ctx.createGain();

    this.revPreDelay = ctx.createDelay(0.15);
    this.revConvolver = ctx.createConvolver();

    this.revHpf = ctx.createBiquadFilter();
    this.revHpf.type = 'highpass';
    this.revHpf.Q.value = 0.707;

    this.revDamp = ctx.createBiquadFilter();
    this.revDamp.type = 'lowpass';
    this.revDamp.Q.value = 0.6;

    // Gentle studio air presence shelf on the wet return so upper harmonics sparkle
    this.revAir = ctx.createBiquadFilter();
    this.revAir.type = 'highshelf';
    this.revAir.frequency.value = 9000;
    this.revAir.gain.value = 2.0;

    this.tapeOut.connect(this.revDry);
    this.revDry.connect(this.output);

    this.tapeOut.connect(this.revPreDelay);
    this.revPreDelay.connect(this.revConvolver);
    this.revConvolver.connect(this.revHpf);
    this.revHpf.connect(this.revDamp);
    this.revDamp.connect(this.revAir);
    this.revAir.connect(this.revWet);
    this.revWet.connect(this.output);
  }

  _setParam(param, val, immediate = false) {
    const now = this.ctx.currentTime;
    if (immediate) {
      param.setValueAtTime(val, now);
    } else {
      param.setTargetAtTime(val, now, 0.015);
    }
  }

  _ensureReverbIr(decaySec) {
    const { step, snappedSec } = getReverbDecayStep(decaySec);
    if (step === this._reverbStep) return;
    this._reverbStep = step;
    if (!this._reverbIrCache.has(step)) {
      this._reverbIrCache.set(step, createHiFiReverbImpulse(this.ctx, snappedSec));
    }
    this.revConvolver.buffer = this._reverbIrCache.get(step);
  }

  /**
   * Returns current compressor gain reduction in negative dB (0 when bypassed/idle).
   */
  getCompressorReduction() {
    if (!this.state.comp.enabled || !this.compNode) return 0;
    const raw = this.compNode.reduction;
    const db = typeof raw === 'number' ? raw : raw?.value ?? 0;
    return Number.isFinite(db) ? Math.min(0, db) : 0;
  }

  applyState(nextState, immediate = false) {
    this.state = cloneMasterFx(nextState);
    const { eq, comp, tape, reverb } = this.state;
    const nyquistSafe = (this.ctx.sampleRate || 44100) * 0.48;

    // 1. 4-Band EQ + HPF/LPF
    this._setParam(this.eqBypass.gain, eq.enabled ? 0 : 1, immediate);
    this._setParam(this.eqWet.gain, eq.enabled ? 1 : 0, immediate);

    const hpfFreq = eq.hpf <= 20.5 ? 10 : eq.hpf;
    const lpfFreq = eq.lpf >= 19850 ? nyquistSafe : Math.min(eq.lpf, nyquistSafe);
    this._setParam(this.eqHpf.frequency, hpfFreq, immediate);
    this._setParam(this.eqLow.frequency, eq.lowFreq, immediate);
    this._setParam(this.eqLow.gain, eq.enabled ? eq.lowGain : 0, immediate);
    this._setParam(this.eqLowMid.frequency, eq.lowMidFreq, immediate);
    this._setParam(this.eqLowMid.gain, eq.enabled ? eq.lowMidGain : 0, immediate);
    this._setParam(this.eqHighMid.frequency, eq.highMidFreq, immediate);
    this._setParam(this.eqHighMid.gain, eq.enabled ? eq.highMidGain : 0, immediate);
    this._setParam(this.eqHigh.frequency, eq.highFreq, immediate);
    this._setParam(this.eqHigh.gain, eq.enabled ? eq.highGain : 0, immediate);
    this._setParam(this.eqLpf.frequency, lpfFreq, immediate);

    // 2. Bus Compressor (100% Serial — NEVER mixed with dry so 6ms lookahead never flams!)
    this._setParam(this.compNode.threshold, comp.threshold, immediate);
    this._setParam(this.compNode.ratio, comp.ratio, immediate);
    this._setParam(this.compNode.attack, comp.attack, immediate);
    this._setParam(this.compNode.release, comp.release, immediate);
    this._setParam(this.compMakeup.gain, Math.pow(10, comp.makeup / 20), immediate);
    this._setParam(this.compBypass.gain, comp.enabled ? 0 : 1, immediate);
    this._setParam(this.compWet.gain, comp.enabled ? 1 : 0, immediate);

    // 3. Tape Machine (Reel-to-Reel vs Cassette) — AFTER Compressor
    const isCass = tape.mode === 'cassette';
    this._setParam(this.tapeDry.gain, tape.enabled ? 0 : 1, immediate);
    this._setParam(this.tapeWet.gain, tape.enabled ? 1 : 0, immediate);

    if (tape.enabled) {
      this.tapeShaper.curve = getTapeSaturationCurve(tape.mode, tape.drive);

      this._setParam(this.tapeHp.frequency, isCass ? 88 + tape.age * 70 : 28, immediate);
      this._setParam(this.tapeBump.frequency, isCass ? 115 : 64, immediate);
      this._setParam(
        this.tapeBump.gain,
        isCass ? 1.5 + tape.drive * 2.0 : 1.2 + tape.drive * 3.0,
        immediate
      );
      this._setParam(this.tapeMid.gain, isCass ? 1.8 + tape.drive * 2.2 : -0.4, immediate);

      const maxLp = isCass ? 10500 : 18500;
      const minLp = isCass ? 2600 : 5800;
      const lpFreq = Math.min(nyquistSafe, maxLp * Math.pow(minLp / maxLp, tape.age));
      this._setParam(this.tapeLp.frequency, lpFreq, immediate);

      this._setParam(this.wowOsc.frequency, isCass ? 0.85 : 0.52, immediate);
      this._setParam(this.flutterOsc.frequency, isCass ? 7.4 : 5.6, immediate);
      const wowDepth = tape.wow * (isCass ? 0.0044 : 0.0017);
      const flutterDepth = tape.wow * (isCass ? 0.00072 : 0.00024);
      this._setParam(this.wowGain.gain, wowDepth, immediate);
      this._setParam(this.flutterGain.gain, flutterDepth, immediate);

      this._setParam(
        this.dropDepth.gain,
        isCass ? tape.wow * 0.065 + tape.age * 0.03 : 0,
        immediate
      );

      this._setParam(this.hissHp.frequency, isCass ? 1900 : 4200, immediate);
      this._setParam(this.hissLp.frequency, isCass ? 8500 : 15000, immediate);
      const hissLevel = tape.hiss * (isCass ? 0.052 : 0.022);
      this._setParam(this.hissGain.gain, hissLevel, immediate);
    } else {
      this._setParam(this.wowGain.gain, 0, immediate);
      this._setParam(this.flutterGain.gain, 0, immediate);
      this._setParam(this.dropDepth.gain, 0, immediate);
      this._setParam(this.hissGain.gain, 0, immediate);
    }

    // 4. Hi-Fi Master Reverb
    this._ensureReverbIr(reverb.decay);
    if (reverb.enabled && reverb.mix > 0.004) {
      this._setParam(this.revPreDelay.delayTime, reverb.preDelay, immediate);
      this._setParam(this.revHpf.frequency, reverb.hpf <= 20.5 ? 10 : reverb.hpf, immediate);
      const dampFreq = reverb.damp >= 19850 ? nyquistSafe : Math.min(reverb.damp, nyquistSafe);
      this._setParam(this.revDamp.frequency, dampFreq, immediate);
      // Preserve sparkling top air when DAMP is open; dial shelf back as DAMP darkens
      const airOpen = Math.max(0, Math.min(1, (reverb.damp - 4500) / 11000));
      this._setParam(this.revAir.gain, airOpen * 2.4, immediate);
      this._setParam(this.revDry.gain, Math.cos(reverb.mix * Math.PI * 0.48), immediate);
      this._setParam(this.revWet.gain, Math.sin(reverb.mix * Math.PI * 0.5) * 1.08, immediate);
    } else {
      this._setParam(this.revDry.gain, 1, immediate);
      this._setParam(this.revWet.gain, 0, immediate);
    }
  }
}

/**
 * Applies the exact same 4-stage Master FX rack inside an OfflineAudioContext for WAV export.
 */
export function attachOfflineMasterFx(offlineCtx, sourceNode, destNode, fxState) {
  if (!fxState) {
    sourceNode.connect(destNode);
    return null;
  }
  const rack = new MasterFxRack(offlineCtx);
  rack.applyState(fxState, true);
  sourceNode.connect(rack.input);
  rack.output.connect(destNode);
  return rack;
}
