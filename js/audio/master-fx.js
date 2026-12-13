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

import { createRng } from './dsp-utils.js';

export function createDefaultMasterFx() {
  return {
    bypassed: false,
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
    bypassed: Boolean(src.bypassed),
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

const DYNAMICS_COMPRESSOR_LOOKAHEAD_SEC = 0.006;
const DISABLE_DISCONNECT_DELAY_MS = 130;

function computeTapeModParams(tape) {
  const isCass = tape.mode === 'cassette';
  const wow = Math.max(0, Math.min(1, Number(tape.wow) || 0));
  if (wow <= 0.001) {
    return { wowDepth: 0, flutterDepth: 0, centerDelay: 0 };
  }
  const wowDepth = wow * (isCass ? 0.0044 : 0.0017);
  const flutterDepth = wow * (isCass ? 0.00072 : 0.00024);
  const centerDelay = wowDepth + flutterDepth + 0.0005;
  return { wowDepth, flutterDepth, centerDelay };
}

/**
 * Returns the deterministic audio latency (in seconds) introduced by
 * enabled Master FX stages:
 *   - Bus Compressor lookahead
 *   - Tape 2x oversampling WaveShaper FIR delay
 *   - Tape modulated DelayNode (exact instantaneous LFO delay when atTimeSec is supplied,
 *     or mean centerDelay otherwise)
 */
export function getMasterFxLatencySec(
  fxState,
  {
    sampleRate = 44100,
    atTimeSec = null,
    compressorLatencySec = DYNAMICS_COMPRESSOR_LOOKAHEAD_SEC,
    waveShaper2xLatencySec = null,
  } = {}
) {
  if (!fxState || typeof fxState !== 'object') return 0;
  const s = cloneMasterFx(fxState);
  if (s.bypassed) return 0;

  const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 44100;
  const compLat = Number.isFinite(compressorLatencySec)
    ? Math.max(0, compressorLatencySec)
    : DYNAMICS_COMPRESSOR_LOOKAHEAD_SEC;
  const ws2xLat = Number.isFinite(waveShaper2xLatencySec)
    ? Math.max(0, waveShaper2xLatencySec)
    : 128 / sr;

  let latency = 0;
  if (s.comp.enabled) {
    latency += compLat;
  }
  if (s.tape.enabled) {
    latency += ws2xLat;
    if (s.tape.wow > 0.001) {
      const { wowDepth, flutterDepth, centerDelay } = computeTapeModParams(s.tape);
      if (Number.isFinite(atTimeSec)) {
        // Solve exact exit time tOut through tapeDelay where tOut - d(tOut) = tIn
        const isCass = s.tape.mode === 'cassette';
        const fWow = isCass ? 0.85 : 0.52;
        const fFlut = isCass ? 7.4 : 5.6;
        const tIn = atTimeSec + latency;
        let tOut = tIn + centerDelay;
        for (let iter = 0; iter < 6; iter++) {
          const d =
            centerDelay +
            wowDepth * Math.sin(2 * Math.PI * fWow * tOut) +
            flutterDepth * Math.sin(2 * Math.PI * fFlut * tOut);
          tOut = tIn + Math.max(0, d);
        }
        latency += Math.max(0, tOut - tIn);
      } else {
        latency += centerDelay;
      }
    }
  }
  return latency;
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
    this._hissBuffer = null;

    this._eqConnected = false;
    this._compConnected = false;
    this._tapeConnected = false;
    this._revConnected = false;
    this._disconnectTimers = { eq: null, comp: null, tape: null, reverb: null };

    this.wowOsc = null;
    this.flutterOsc = null;
    this.dropOsc = null;
    this.hissSource = null;

    this.input = ctx.createGain();
    this.output = ctx.createGain();

    this._buildGraph();
    this.applyState(this.state, true);
  }

  _buildGraph() {
    const ctx = this.ctx;

    // -----------------------------------------------------------------------
    // 1. 4-Band Master EQ + HPF & LPF (Clean Bypass Switch; wet chain disconnected when OFF)
    // -----------------------------------------------------------------------
    this.eqBypass = ctx.createGain();
    this.eqBypass.gain.value = 1;
    this.eqWet = ctx.createGain();
    this.eqWet.gain.value = 0;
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

    // Internal EQ chain (connected to input/eqOut only while eq.enabled)
    this.eqHpf.connect(this.eqLow);
    this.eqLow.connect(this.eqLowMid);
    this.eqLowMid.connect(this.eqHighMid);
    this.eqHighMid.connect(this.eqHigh);
    this.eqHigh.connect(this.eqLpf);
    this.eqLpf.connect(this.eqWet);

    // -----------------------------------------------------------------------
    // 2. Bus Compressor — BEFORE Tape! (100% Serial Insert; disconnected when OFF)
    // -----------------------------------------------------------------------
    this.compBypass = ctx.createGain();
    this.compBypass.gain.value = 1;
    this.compWet = ctx.createGain();
    this.compWet.gain.value = 0;
    this.compMakeup = ctx.createGain();
    this.compOut = ctx.createGain();

    this.compNode = ctx.createDynamicsCompressor();
    this.compNode.knee.value = 4.0;

    this.eqOut.connect(this.compBypass);
    this.compBypass.connect(this.compOut);

    // Internal Compressor chain (connected to eqOut/compOut only while comp.enabled)
    this.compNode.connect(this.compMakeup);
    this.compMakeup.connect(this.compWet);

    // -----------------------------------------------------------------------
    // 3. Tape Machine (Reel-to-Reel & Cassette) — AFTER Compressor!
    //    Sources (3 LFOs + hiss loop) & wet chain run ONLY while tape.enabled.
    // -----------------------------------------------------------------------
    this.tapeIn = ctx.createGain();
    this.tapeDry = ctx.createGain();
    this.tapeDry.gain.value = 1;
    this.tapeWet = ctx.createGain();
    this.tapeWet.gain.value = 0;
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

    // Gentle 20Hz DC-blocking HPF right after asymmetric saturation so dynamic DC
    // offset never feeds into downstream LP filter, reverb convolver, or limiter.
    this.tapeDcBlock = ctx.createBiquadFilter();
    this.tapeDcBlock.type = 'highpass';
    this.tapeDcBlock.frequency.value = 20;
    this.tapeDcBlock.Q.value = 0.707;

    this.tapeLp = ctx.createBiquadFilter();
    this.tapeLp.type = 'lowpass';
    this.tapeLp.Q.value = 0.65;

    // Wow & Flutter modulated delay line (0s when wow is off; tightly centered when active)
    this.tapeDelay = ctx.createDelay(0.1);
    this.tapeDelay.delayTime.value = 0;

    this.wowGain = ctx.createGain();
    this.wowGain.gain.value = 0;
    this.wowGain.connect(this.tapeDelay.delayTime);

    this.flutterGain = ctx.createGain();
    this.flutterGain.gain.value = 0;
    this.flutterGain.connect(this.tapeDelay.delayTime);

    // Subtle cassette micro-dropout / amplitude flutter modulation
    this.tapeDropGain = ctx.createGain();
    this.tapeDropGain.gain.value = 1;
    this.dropDepth = ctx.createGain();
    this.dropDepth.gain.value = 0;
    this.dropDepth.connect(this.tapeDropGain.gain);

    // Tape Hiss tone shaping (hissBuffer & hissSource created lazily on enable)
    this.hissHp = ctx.createBiquadFilter();
    this.hissHp.type = 'highpass';
    this.hissHp.frequency.value = 3200;
    this.hissLp = ctx.createBiquadFilter();
    this.hissLp.type = 'lowpass';
    this.hissLp.frequency.value = 11000;
    this.hissGain = ctx.createGain();
    this.hissGain.gain.value = 0;

    this.hissHp.connect(this.hissLp);
    this.hissLp.connect(this.hissGain);
    this.hissGain.connect(this.tapeWet);

    // Internal Tape chain (connected to tapeIn/tapeOut only while tape.enabled)
    this.tapeHp.connect(this.tapeBump);
    this.tapeBump.connect(this.tapeMid);
    this.tapeMid.connect(this.tapeShaper);
    this.tapeShaper.connect(this.tapeDcBlock);
    this.tapeDcBlock.connect(this.tapeLp);
    this.tapeLp.connect(this.tapeDelay);
    this.tapeDelay.connect(this.tapeDropGain);
    this.tapeDropGain.connect(this.tapeWet);

    // -----------------------------------------------------------------------
    // 4. Hi-Fi Master Reverb (Pre-Delay + Full-Air Stereo IR + HPF + DAMP + Air Shelf)
    //    IR built lazily & revPreDelay -> revConvolver connected ONLY while reverb.enabled.
    // -----------------------------------------------------------------------
    this.revDry = ctx.createGain();
    this.revDry.gain.value = 1;
    this.revWet = ctx.createGain();
    this.revWet.gain.value = 0;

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

    // Internal Reverb return chain (revPreDelay -> revConvolver connected only while reverb.enabled)
    this.revConvolver.connect(this.revHpf);
    this.revHpf.connect(this.revDamp);
    this.revDamp.connect(this.revAir);
    this.revAir.connect(this.revWet);
  }

  _clearDisconnectTimer(key) {
    if (this._disconnectTimers[key] !== null) {
      clearTimeout(this._disconnectTimers[key]);
      this._disconnectTimers[key] = null;
    }
  }

  _scheduleDisconnect(key, immediate, disconnectFn) {
    this._clearDisconnectTimer(key);
    if (immediate) {
      disconnectFn();
    } else {
      this._disconnectTimers[key] = setTimeout(() => {
        this._disconnectTimers[key] = null;
        disconnectFn();
      }, DISABLE_DISCONNECT_DELAY_MS);
    }
  }

  _safeDisconnect(src, dst) {
    if (!src) return;
    try {
      if (dst !== undefined) {
        src.disconnect(dst);
      } else {
        src.disconnect();
      }
    } catch (_) {
      // Already disconnected
    }
  }

  _connectEq() {
    this._clearDisconnectTimer('eq');
    if (this._eqConnected) return false;
    this.input.connect(this.eqHpf);
    this.eqWet.connect(this.eqOut);
    this._eqConnected = true;
    return true;
  }

  _disconnectEq() {
    if (!this._eqConnected) return;
    this._safeDisconnect(this.input, this.eqHpf);
    this._safeDisconnect(this.eqWet, this.eqOut);
    this._eqConnected = false;
  }

  _connectComp() {
    this._clearDisconnectTimer('comp');
    if (this._compConnected) return false;
    this.eqOut.connect(this.compNode);
    this.compWet.connect(this.compOut);
    this._compConnected = true;
    return true;
  }

  _disconnectComp() {
    if (!this._compConnected) return;
    this._safeDisconnect(this.eqOut, this.compNode);
    this._safeDisconnect(this.compWet, this.compOut);
    this._compConnected = false;
  }

  _startTapeSources(isCass) {
    const ctx = this.ctx;
    const startAt = ctx.currentTime;

    if (!this.wowOsc) {
      this.wowOsc = ctx.createOscillator();
      this.wowOsc.type = 'sine';
      this.wowOsc.frequency.setValueAtTime(isCass ? 0.85 : 0.52, startAt);
      this.wowOsc.connect(this.wowGain);
      this.wowOsc.start(startAt);
    }

    if (!this.flutterOsc) {
      this.flutterOsc = ctx.createOscillator();
      this.flutterOsc.type = 'sine';
      this.flutterOsc.frequency.setValueAtTime(isCass ? 7.4 : 5.6, startAt);
      this.flutterOsc.connect(this.flutterGain);
      this.flutterOsc.start(startAt);
    }

    if (!this.dropOsc) {
      this.dropOsc = ctx.createOscillator();
      this.dropOsc.type = 'triangle';
      this.dropOsc.frequency.setValueAtTime(1.37, startAt);
      this.dropOsc.connect(this.dropDepth);
      this.dropOsc.start(startAt);
    }

    if (!this.hissSource) {
      if (!this._hissBuffer) {
        this._hissBuffer = createTapeHissBuffer(ctx, 4.0);
      }
      this.hissSource = ctx.createBufferSource();
      this.hissSource.buffer = this._hissBuffer;
      this.hissSource.loop = true;
      this.hissSource.connect(this.hissHp);
      this.hissSource.start(startAt);
    }
  }

  _stopTapeSources() {
    const stopNode = (node) => {
      if (!node) return;
      try {
        node.stop();
      } catch (_) {}
      try {
        node.disconnect();
      } catch (_) {}
    };
    stopNode(this.wowOsc);
    stopNode(this.flutterOsc);
    stopNode(this.dropOsc);
    stopNode(this.hissSource);
    this.wowOsc = null;
    this.flutterOsc = null;
    this.dropOsc = null;
    this.hissSource = null;
  }

  _connectTape(isCass) {
    this._clearDisconnectTimer('tape');
    if (this._tapeConnected) return false;
    this._startTapeSources(isCass);
    this.tapeIn.connect(this.tapeHp);
    this.tapeWet.connect(this.tapeOut);
    this._tapeConnected = true;
    return true;
  }

  _disconnectTape() {
    if (!this._tapeConnected) {
      this._stopTapeSources();
      return;
    }
    this._safeDisconnect(this.tapeIn, this.tapeHp);
    this._safeDisconnect(this.tapeWet, this.tapeOut);
    this._stopTapeSources();
    this._tapeConnected = false;
  }

  _connectReverb(decaySec) {
    this._clearDisconnectTimer('reverb');
    this._ensureReverbIr(decaySec);
    if (this._revConnected) return false;
    this.tapeOut.connect(this.revPreDelay);
    this.revPreDelay.connect(this.revConvolver);
    this.revWet.connect(this.output);
    this._revConnected = true;
    return true;
  }

  _disconnectReverb() {
    if (!this._revConnected) return;
    this._safeDisconnect(this.tapeOut, this.revPreDelay);
    this._safeDisconnect(this.revPreDelay, this.revConvolver);
    this._safeDisconnect(this.revWet, this.output);
    this._revConnected = false;
  }

  _setParam(param, val, immediate = false) {
    const now = this.ctx.currentTime;
    if (immediate) {
      if (typeof param.cancelScheduledValues === 'function') {
        param.cancelScheduledValues(now);
      }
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
    if (this.state.bypassed || !this.state.comp.enabled || !this.compNode || !this._compConnected) {
      return 0;
    }
    const raw = this.compNode.reduction;
    const db = typeof raw === 'number' ? raw : raw?.value ?? 0;
    return Number.isFinite(db) ? Math.min(0, db) : 0;
  }

  applyState(nextState, immediate = false) {
    this.state = cloneMasterFx(nextState);
    const { bypassed, eq, comp, tape, reverb } = this.state;
    const eqActive = !bypassed && eq.enabled;
    const compActive = !bypassed && comp.enabled;
    const tapeActive = !bypassed && tape.enabled;
    const reverbActive = !bypassed && reverb.enabled;
    const nyquistSafe = (this.ctx.sampleRate || 44100) * 0.48;

    // 1. 4-Band EQ + HPF/LPF
    if (eqActive) {
      const freshlyConnected = this._connectEq();
      const paramImmediate = immediate || freshlyConnected;
      const hpfFreq = eq.hpf <= 20.5 ? 10 : eq.hpf;
      const lpfFreq = eq.lpf >= 19850 ? nyquistSafe : Math.min(eq.lpf, nyquistSafe);
      this._setParam(this.eqHpf.frequency, hpfFreq, paramImmediate);
      this._setParam(this.eqLow.frequency, eq.lowFreq, paramImmediate);
      this._setParam(this.eqLow.gain, eq.lowGain, paramImmediate);
      this._setParam(this.eqLowMid.frequency, eq.lowMidFreq, paramImmediate);
      this._setParam(this.eqLowMid.gain, eq.lowMidGain, paramImmediate);
      this._setParam(this.eqHighMid.frequency, eq.highMidFreq, paramImmediate);
      this._setParam(this.eqHighMid.gain, eq.highMidGain, paramImmediate);
      this._setParam(this.eqHigh.frequency, eq.highFreq, paramImmediate);
      this._setParam(this.eqHigh.gain, eq.highGain, paramImmediate);
      this._setParam(this.eqLpf.frequency, lpfFreq, paramImmediate);
      if (freshlyConnected && !immediate) {
        this._setParam(this.eqBypass.gain, 1, true);
        this._setParam(this.eqWet.gain, 0, true);
      }
      this._setParam(this.eqBypass.gain, 0, immediate);
      this._setParam(this.eqWet.gain, 1, immediate);
    } else {
      const offImmediate = immediate || !this._eqConnected;
      this._setParam(this.eqBypass.gain, 1, offImmediate);
      this._setParam(this.eqWet.gain, 0, offImmediate);
      if (this._eqConnected) {
        this._scheduleDisconnect('eq', immediate, () => {
          if (this.state.bypassed || !this.state.eq.enabled) this._disconnectEq();
        });
      }
    }

    // 2. Bus Compressor (100% Serial — NEVER mixed with dry so 6ms lookahead never flams!)
    if (compActive) {
      const freshlyConnected = this._connectComp();
      const paramImmediate = immediate || freshlyConnected;
      this._setParam(this.compNode.threshold, comp.threshold, paramImmediate);
      this._setParam(this.compNode.ratio, comp.ratio, paramImmediate);
      this._setParam(this.compNode.attack, comp.attack, paramImmediate);
      this._setParam(this.compNode.release, comp.release, paramImmediate);
      this._setParam(this.compMakeup.gain, Math.pow(10, comp.makeup / 20), paramImmediate);
      if (freshlyConnected && !immediate) {
        this._setParam(this.compBypass.gain, 1, true);
        this._setParam(this.compWet.gain, 0, true);
      }
      this._setParam(this.compBypass.gain, 0, immediate);
      this._setParam(this.compWet.gain, 1, immediate);
    } else {
      const offImmediate = immediate || !this._compConnected;
      this._setParam(this.compBypass.gain, 1, offImmediate);
      this._setParam(this.compWet.gain, 0, offImmediate);
      if (this._compConnected) {
        this._scheduleDisconnect('comp', immediate, () => {
          if (this.state.bypassed || !this.state.comp.enabled) this._disconnectComp();
        });
      }
    }

    // 3. Tape Machine (Reel-to-Reel vs Cassette) — AFTER Compressor
    const isCass = tape.mode === 'cassette';
    if (tapeActive) {
      const freshlyConnected = this._connectTape(isCass);
      const paramImmediate = immediate || freshlyConnected;
      this.tapeShaper.curve = getTapeSaturationCurve(tape.mode, tape.drive);

      this._setParam(this.tapeHp.frequency, isCass ? 88 + tape.age * 70 : 28, paramImmediate);
      this._setParam(this.tapeBump.frequency, isCass ? 115 : 64, paramImmediate);
      this._setParam(
        this.tapeBump.gain,
        isCass ? 1.5 + tape.drive * 2.0 : 1.2 + tape.drive * 3.0,
        paramImmediate
      );
      this._setParam(this.tapeMid.gain, isCass ? 1.8 + tape.drive * 2.2 : -0.4, paramImmediate);

      const maxLp = isCass ? 10500 : 18500;
      const minLp = isCass ? 2600 : 5800;
      const lpFreq = Math.min(nyquistSafe, maxLp * Math.pow(minLp / maxLp, tape.age));
      this._setParam(this.tapeLp.frequency, lpFreq, paramImmediate);

      const { wowDepth, flutterDepth, centerDelay } = computeTapeModParams(tape);
      this._setParam(this.tapeDelay.delayTime, centerDelay, paramImmediate);
      this._setParam(this.wowOsc.frequency, isCass ? 0.85 : 0.52, paramImmediate);
      this._setParam(this.flutterOsc.frequency, isCass ? 7.4 : 5.6, paramImmediate);
      this._setParam(this.wowGain.gain, wowDepth, paramImmediate);
      this._setParam(this.flutterGain.gain, flutterDepth, paramImmediate);

      this._setParam(
        this.dropDepth.gain,
        isCass ? tape.wow * 0.065 + tape.age * 0.03 : 0,
        paramImmediate
      );

      this._setParam(this.hissHp.frequency, isCass ? 1900 : 4200, paramImmediate);
      this._setParam(this.hissLp.frequency, isCass ? 8500 : 15000, paramImmediate);
      const hissLevel = tape.hiss * (isCass ? 0.052 : 0.022);
      this._setParam(this.hissGain.gain, hissLevel, paramImmediate);

      if (freshlyConnected && !immediate) {
        this._setParam(this.tapeDry.gain, 1, true);
        this._setParam(this.tapeWet.gain, 0, true);
      }
      this._setParam(this.tapeDry.gain, 0, immediate);
      this._setParam(this.tapeWet.gain, 1, immediate);
    } else {
      const offImmediate = immediate || !this._tapeConnected;
      this._setParam(this.tapeDry.gain, 1, offImmediate);
      this._setParam(this.tapeWet.gain, 0, offImmediate);
      this._setParam(this.wowGain.gain, 0, offImmediate);
      this._setParam(this.flutterGain.gain, 0, offImmediate);
      this._setParam(this.dropDepth.gain, 0, offImmediate);
      this._setParam(this.hissGain.gain, 0, offImmediate);
      if (offImmediate) {
        this._setParam(this.tapeDelay.delayTime, 0, true);
      }
      if (this._tapeConnected) {
        this._scheduleDisconnect('tape', immediate, () => {
          if (this.state.bypassed || !this.state.tape.enabled) {
            this._disconnectTape();
            this._setParam(this.tapeDelay.delayTime, 0, true);
          }
        });
      }
    }

    // 4. Hi-Fi Master Reverb (lazy IR + disconnected when disabled)
    if (reverbActive) {
      const freshlyConnected = this._connectReverb(reverb.decay);
      const paramImmediate = immediate || freshlyConnected;
      if (reverb.mix > 0.004) {
        this._setParam(this.revPreDelay.delayTime, reverb.preDelay, paramImmediate);
        this._setParam(this.revHpf.frequency, reverb.hpf <= 20.5 ? 10 : reverb.hpf, paramImmediate);
        const dampFreq = reverb.damp >= 19850 ? nyquistSafe : Math.min(reverb.damp, nyquistSafe);
        this._setParam(this.revDamp.frequency, dampFreq, paramImmediate);
        // Preserve sparkling top air when DAMP is open; dial shelf back as DAMP darkens
        const airOpen = Math.max(0, Math.min(1, (reverb.damp - 4500) / 11000));
        this._setParam(this.revAir.gain, airOpen * 2.4, paramImmediate);
        if (freshlyConnected && !immediate) {
          this._setParam(this.revDry.gain, 1, true);
          this._setParam(this.revWet.gain, 0, true);
        }
        this._setParam(this.revDry.gain, Math.cos(reverb.mix * Math.PI * 0.48), immediate);
        this._setParam(this.revWet.gain, Math.sin(reverb.mix * Math.PI * 0.5) * 1.08, immediate);
      } else {
        this._setParam(this.revDry.gain, 1, immediate);
        this._setParam(this.revWet.gain, 0, immediate);
      }
    } else {
      const offImmediate = immediate || !this._revConnected;
      this._setParam(this.revDry.gain, 1, offImmediate);
      this._setParam(this.revWet.gain, 0, offImmediate);
      if (this._revConnected) {
        this._scheduleDisconnect('reverb', immediate, () => {
          if (this.state.bypassed || !this.state.reverb.enabled) this._disconnectReverb();
        });
      }
    }
  }
}

/**
 * Applies the exact same 4-stage Master FX rack inside an OfflineAudioContext for WAV export.
 */
export function attachOfflineMasterFx(offlineCtx, sourceNode, destNode, fxState) {
  if (!fxState || fxState.bypassed) {
    sourceNode.connect(destNode);
    return null;
  }
  const rack = new MasterFxRack(offlineCtx);
  rack.applyState(fxState, true);
  sourceNode.connect(rack.input);
  rack.output.connect(destNode);
  return rack;
}
