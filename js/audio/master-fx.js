/**
 * Quick Drum — 6-Stage Master FX Bus Rack
 *
 * Signal Chain:
 *   Input -> [1. 2-Band EQ] -> [2. Tape (Reel-to-Reel / Cassette)]
 *         -> [3. Punch Bus Comp] -> [4. Resonant Filter + LFO]
 *         -> [5. Space Reverb] -> [6. Tempo-Synced Stereo Dub Delay] -> Output
 *
 * Shared cleanly by both real-time Web Audio playback (AudioEngine)
 * and OfflineAudioContext .wav Loop Export.
 */

import { createReverbImpulse } from './synth-drums.js';

export const DELAY_DIVISIONS = [
  { label: '1/16', mult: 0.25 },
  { label: '1/8', mult: 0.5 },
  { label: '1/8D', mult: 0.75 },
  { label: '1/4', mult: 1.0 },
  { label: '3/8', mult: 1.5 },
  { label: '1/2', mult: 2.0 },
];

export function createDefaultMasterFx() {
  return {
    eq: {
      enabled: false,
      lowGain: 0,      // -12 .. +12 dB
      lowFreq: 100,    // 45 .. 400 Hz
      highGain: 0,     // -12 .. +12 dB
      highFreq: 6000,  // 1500 .. 12000 Hz
    },
    tape: {
      enabled: false,
      mode: 'reel',    // 'reel' | 'cassette'
      drive: 0.35,     // 0 .. 1 (magnetic saturation + head bump)
      wow: 0.28,       // 0 .. 1 (wow & flutter pitch/time wobble)
      hiss: 0.18,      // 0 .. 1 (analog tape noise floor)
      age: 0.25,       // 0 .. 1 (oxide wear / HF roll-off)
    },
    comp: {
      enabled: false,
      threshold: -16,  // -36 .. 0 dB
      ratio: 4,        // 1.5 .. 12
      release: 0.14,   // 0.03 .. 0.5 s
      mix: 0.7,        // 0 .. 1 (parallel NY drum bus compression)
    },
    filter: {
      enabled: false,
      cutoff: 0,       // -1 (LP) .. 0 (open) .. +1 (HP)
      resonance: 0.25, // 0 .. 1
      lfoDepth: 0,     // 0 .. 1
      lfoRate: 1.2,    // 0.2 .. 8 Hz
    },
    reverb: {
      enabled: false,
      mix: 0.28,       // 0 .. 1
      size: 0.45,      // 0 .. 1 (selects room/plate/hall IR duration)
      damp: 5200,      // 1200 .. 14000 Hz
      preDelay: 0.018, // 0 .. 0.08 s
    },
    delay: {
      enabled: false,
      mix: 0.28,       // 0 .. 1
      division: 2,     // index into DELAY_DIVISIONS (2 = 1/8D)
      feedback: 0.42,  // 0 .. 0.85
      tone: 3000,      // 600 .. 10000 Hz
    },
  };
}

export function cloneMasterFx(src) {
  const def = createDefaultMasterFx();
  if (!src || typeof src !== 'object') return def;
  return {
    eq: { ...def.eq, ...(src.eq || {}) },
    tape: { ...def.tape, ...(src.tape || {}) },
    comp: { ...def.comp, ...(src.comp || {}) },
    filter: { ...def.filter, ...(src.filter || {}) },
    reverb: { ...def.reverb, ...(src.reverb || {}) },
    delay: { ...def.delay, ...(src.delay || {}) },
  };
}

// =========================================================================
// Shared Tape DSP Helpers (Magnetic Hysteresis Saturation & Stereo Hiss)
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
    // Asymmetric magnetic flux curve + subtle cubic knee
    const driven = x * preGain + bias * (x * x);
    let y = Math.tanh(driven) / norm;
    if (isCass && drive > 0.25) {
      // Subtle cassette magnetic compression knee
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

  // Subtle pink-tilted noise + occasional gentle oxide micro-speckle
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

function getDelaySecForDivision(bpm, divisionIdx) {
  const idx = Math.max(0, Math.min(DELAY_DIVISIONS.length - 1, Math.round(divisionIdx || 0)));
  const mult = DELAY_DIVISIONS[idx].mult;
  return Math.max(0.04, Math.min(1.8, (60 / Math.max(40, bpm || 116)) * mult));
}

function getReverbBucket(size) {
  // 4 clean IR duration presets so changing size doesn't thrash ConvolverNode allocations
  if (size < 0.25) return 0; // Tight Room (0.55s)
  if (size < 0.55) return 1; // Studio Plate (1.15s)
  if (size < 0.82) return 2; // Warm Chamber (1.95s)
  return 3;                  // Lush Hall (2.9s)
}

const REVERB_BUCKET_SPECS = [
  { dur: 0.55, decay: 2.2 },
  { dur: 1.15, decay: 2.5 },
  { dur: 1.95, decay: 2.8 },
  { dur: 2.9, decay: 3.1 },
];

// =========================================================================
// Real-Time Master FX Rack (Web Audio Graph with Smooth Automation)
// =========================================================================

export class MasterFxRack {
  constructor(ctx, bpm = 116) {
    this.ctx = ctx;
    this.bpm = bpm;
    this.state = createDefaultMasterFx();
    this._reverbBucket = -1;
    this._reverbIrCache = new Map();

    this.input = ctx.createGain();
    this.output = ctx.createGain();

    this._buildGraph();
    this.applyState(this.state, true);
  }

  _buildGraph() {
    const ctx = this.ctx;

    // -----------------------------------------------------------------------
    // 1. 2-Band Shelving EQ
    // -----------------------------------------------------------------------
    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = 'lowshelf';
    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = 'highshelf';

    this.input.connect(this.eqLow);
    this.eqLow.connect(this.eqHigh);

    // -----------------------------------------------------------------------
    // 2. Tape Machine (Reel-to-Reel & Cassette)
    // -----------------------------------------------------------------------
    this.tapeIn = ctx.createGain();
    this.tapeDry = ctx.createGain();
    this.tapeWet = ctx.createGain();
    this.tapeOut = ctx.createGain();

    this.eqHigh.connect(this.tapeIn);
    this.tapeIn.connect(this.tapeDry);
    this.tapeDry.connect(this.tapeOut);

    // Input conditioning (head bump / cassette low cut) -> Saturation -> Oxide HF rolloff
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
    // 3. Punch Parallel Bus Compressor
    // -----------------------------------------------------------------------
    this.compDry = ctx.createGain();
    this.compWet = ctx.createGain();
    this.compMakeup = ctx.createGain();
    this.compOut = ctx.createGain();

    this.compNode = ctx.createDynamicsCompressor();
    this.compNode.knee.value = 10;
    this.compNode.attack.value = 0.008;

    this.tapeOut.connect(this.compDry);
    this.compDry.connect(this.compOut);
    this.tapeOut.connect(this.compNode);
    this.compNode.connect(this.compMakeup);
    this.compMakeup.connect(this.compWet);
    this.compWet.connect(this.compOut);

    // -----------------------------------------------------------------------
    // 4. Resonant Performance Filter + LFO
    // -----------------------------------------------------------------------
    this.filtDry = ctx.createGain();
    this.filtWet = ctx.createGain();
    this.filtOut = ctx.createGain();

    this.filtNode = ctx.createBiquadFilter();
    this.filtNode.type = 'lowpass';
    this.filtNode.frequency.value = 18000;
    this.filtNode.Q.value = 1;

    this.filtLfo = ctx.createOscillator();
    this.filtLfo.type = 'sine';
    this.filtLfo.frequency.value = 1.2;
    this.filtLfoGain = ctx.createGain();
    this.filtLfoGain.gain.value = 0;
    this.filtLfo.connect(this.filtLfoGain);
    this.filtLfoGain.connect(this.filtNode.detune);
    this.filtLfo.start();

    this.compOut.connect(this.filtDry);
    this.filtDry.connect(this.filtOut);
    this.compOut.connect(this.filtNode);
    this.filtNode.connect(this.filtWet);
    this.filtWet.connect(this.filtOut);

    // -----------------------------------------------------------------------
    // 5. Space Master Reverb (Pre-Delay + Stereo Convolver + Damping)
    // -----------------------------------------------------------------------
    this.revDry = ctx.createGain();
    this.revWet = ctx.createGain();
    this.revOut = ctx.createGain();

    this.revPreDelay = ctx.createDelay(0.15);
    this.revConvolver = ctx.createConvolver();
    this.revDamp = ctx.createBiquadFilter();
    this.revDamp.type = 'lowpass';

    this.filtOut.connect(this.revDry);
    this.revDry.connect(this.revOut);
    this.filtOut.connect(this.revPreDelay);
    this.revPreDelay.connect(this.revConvolver);
    this.revConvolver.connect(this.revDamp);
    this.revDamp.connect(this.revWet);
    this.revWet.connect(this.revOut);

    // -----------------------------------------------------------------------
    // 6. Dub Tempo-Synced Stereo Ping-Pong Delay
    // -----------------------------------------------------------------------
    this.dlyDry = ctx.createGain();
    this.dlyWet = ctx.createGain();

    this.dlySplitter = ctx.createChannelSplitter(2);
    this.dlyMerger = ctx.createChannelMerger(2);
    this.dlySend = ctx.createGain();
    this.dlyDelayL = ctx.createDelay(2.2);
    this.dlyDelayR = ctx.createDelay(2.2);
    this.dlyToneL = ctx.createBiquadFilter();
    this.dlyToneL.type = 'lowpass';
    this.dlyToneR = ctx.createBiquadFilter();
    this.dlyToneR.type = 'lowpass';
    this.dlyHp = ctx.createBiquadFilter();
    this.dlyHp.type = 'highpass';
    this.dlyHp.frequency.value = 210;
    this.dlyFbL = ctx.createGain();
    this.dlyFbR = ctx.createGain();

    // Mono-summed ping-pong entry into Left -> bounces to Right -> feeds back to Left!
    this.revOut.connect(this.dlyDry);
    this.dlyDry.connect(this.output);

    this.revOut.connect(this.dlySend);
    this.dlySend.connect(this.dlyHp);
    this.dlyHp.connect(this.dlyDelayL);

    this.dlyDelayL.connect(this.dlyToneL);
    this.dlyToneL.connect(this.dlyMerger, 0, 0);
    this.dlyToneL.connect(this.dlyFbL);
    this.dlyFbL.connect(this.dlyDelayR);

    this.dlyDelayR.connect(this.dlyToneR);
    this.dlyToneR.connect(this.dlyMerger, 0, 1);
    this.dlyToneR.connect(this.dlyFbR);
    this.dlyFbR.connect(this.dlyDelayL);

    this.dlyMerger.connect(this.dlyWet);
    this.dlyWet.connect(this.output);
  }

  _setParam(param, val, immediate = false) {
    const now = this.ctx.currentTime;
    if (immediate) {
      param.setValueAtTime(val, now);
    } else {
      param.setTargetAtTime(val, now, 0.018);
    }
  }

  _ensureReverbIr(size) {
    const bucket = getReverbBucket(size);
    if (bucket === this._reverbBucket) return;
    this._reverbBucket = bucket;
    if (!this._reverbIrCache.has(bucket)) {
      const spec = REVERB_BUCKET_SPECS[bucket];
      this._reverbIrCache.set(bucket, createReverbImpulse(this.ctx, spec.dur, spec.decay));
    }
    this.revConvolver.buffer = this._reverbIrCache.get(bucket);
  }

  setBpm(bpm) {
    this.bpm = bpm;
    const dlySec = getDelaySecForDivision(bpm, this.state.delay.division);
    this._setParam(this.dlyDelayL.delayTime, dlySec);
    this._setParam(this.dlyDelayR.delayTime, dlySec);
  }

  applyState(nextState, immediate = false) {
    this.state = cloneMasterFx(nextState);
    const { eq, tape, comp, filter, reverb, delay } = this.state;

    // 1. 2-Band EQ
    this._setParam(this.eqLow.frequency, eq.lowFreq, immediate);
    this._setParam(this.eqLow.gain, eq.enabled ? eq.lowGain : 0, immediate);
    this._setParam(this.eqHigh.frequency, eq.highFreq, immediate);
    this._setParam(this.eqHigh.gain, eq.enabled ? eq.highGain : 0, immediate);

    // 2. Tape (Reel-to-Reel vs Cassette)
    const isCass = tape.mode === 'cassette';
    this._setParam(this.tapeDry.gain, tape.enabled ? 0 : 1, immediate);
    this._setParam(this.tapeWet.gain, tape.enabled ? 1 : 0, immediate);

    if (tape.enabled) {
      this.tapeShaper.curve = getTapeSaturationCurve(tape.mode, tape.drive);

      // Reel: 28Hz sub protect + iconic 65Hz head bump; Cassette: 88Hz narrow cut + 1.25kHz lo-fi presence
      this._setParam(this.tapeHp.frequency, isCass ? 88 + tape.age * 70 : 28, immediate);
      this._setParam(this.tapeBump.frequency, isCass ? 115 : 64, immediate);
      this._setParam(this.tapeBump.gain, isCass ? 1.5 + tape.drive * 2.0 : 1.2 + tape.drive * 3.0, immediate);
      this._setParam(this.tapeMid.gain, isCass ? 1.8 + tape.drive * 2.2 : -0.4, immediate);

      // Oxide wear high-frequency rolloff
      const maxLp = isCass ? 10500 : 18000;
      const minLp = isCass ? 2600 : 5800;
      const lpFreq = maxLp * Math.pow(minLp / maxLp, tape.age);
      this._setParam(this.tapeLp.frequency, lpFreq, immediate);

      // Wow & Flutter modulation depth (seconds of delay modulation)
      this._setParam(this.wowOsc.frequency, isCass ? 0.85 : 0.52, immediate);
      this._setParam(this.flutterOsc.frequency, isCass ? 7.4 : 5.6, immediate);
      const wowDepth = tape.wow * (isCass ? 0.0044 : 0.0017);
      const flutterDepth = tape.wow * (isCass ? 0.00072 : 0.00024);
      this._setParam(this.wowGain.gain, wowDepth, immediate);
      this._setParam(this.flutterGain.gain, flutterDepth, immediate);

      // Subtle cassette oxide amplitude flutter / dropout feel
      this._setParam(this.dropDepth.gain, isCass ? tape.wow * 0.065 + tape.age * 0.03 : 0, immediate);

      // Analog Tape Hiss floor
      this._setParam(this.hissHp.frequency, isCass ? 1900 : 4200, immediate);
      this._setParam(this.hissLp.frequency, isCass ? 8500 : 14500, immediate);
      const hissLevel = tape.hiss * (isCass ? 0.052 : 0.022);
      this._setParam(this.hissGain.gain, hissLevel, immediate);
    } else {
      this._setParam(this.wowGain.gain, 0, immediate);
      this._setParam(this.flutterGain.gain, 0, immediate);
      this._setParam(this.dropDepth.gain, 0, immediate);
      this._setParam(this.hissGain.gain, 0, immediate);
    }

    // 3. Punch Parallel Bus Compressor
    if (comp.enabled) {
      this._setParam(this.compNode.threshold, comp.threshold, immediate);
      this._setParam(this.compNode.ratio, comp.ratio, immediate);
      this._setParam(this.compNode.release, comp.release, immediate);
      // Musical auto makeup gain proportional to threshold depth
      const makeupDb = Math.max(0, (-comp.threshold - 6) * 0.28);
      const makeupLin = Math.pow(10, makeupDb / 20);
      this._setParam(this.compMakeup.gain, makeupLin, immediate);
      this._setParam(this.compDry.gain, 1 - comp.mix, immediate);
      this._setParam(this.compWet.gain, comp.mix, immediate);
    } else {
      this._setParam(this.compDry.gain, 1, immediate);
      this._setParam(this.compWet.gain, 0, immediate);
    }

    // 4. Resonant Filter + LFO
    const filtActive = filter.enabled && (Math.abs(filter.cutoff) > 0.015 || filter.lfoDepth > 0.02);
    if (filtActive) {
      this._setParam(this.filtDry.gain, 0, immediate);
      this._setParam(this.filtWet.gain, 1, immediate);
      const isHp = filter.cutoff > 0.015;
      this.filtNode.type = isHp ? 'highpass' : 'lowpass';
      const freq = isHp
        ? 35 * Math.pow(7500 / 35, Math.min(1, filter.cutoff))
        : 120 * Math.pow(18000 / 120, Math.max(0, 1 + filter.cutoff));
      this._setParam(this.filtNode.frequency, freq, immediate);
      this._setParam(this.filtNode.Q, 0.75 + filter.resonance * 12.5, immediate);
      this._setParam(this.filtLfo.frequency, filter.lfoRate, immediate);
      this._setParam(this.filtLfoGain.gain, filter.lfoDepth * 1900, immediate);
    } else {
      this._setParam(this.filtDry.gain, 1, immediate);
      this._setParam(this.filtWet.gain, 0, immediate);
      this._setParam(this.filtLfoGain.gain, 0, immediate);
    }

    // 5. Space Master Reverb
    this._ensureReverbIr(reverb.size);
    if (reverb.enabled && reverb.mix > 0.005) {
      this._setParam(this.revPreDelay.delayTime, reverb.preDelay, immediate);
      this._setParam(this.revDamp.frequency, reverb.damp, immediate);
      this._setParam(this.revDry.gain, Math.cos(reverb.mix * Math.PI * 0.48), immediate);
      this._setParam(this.revWet.gain, Math.sin(reverb.mix * Math.PI * 0.5) * 0.95, immediate);
    } else {
      this._setParam(this.revDry.gain, 1, immediate);
      this._setParam(this.revWet.gain, 0, immediate);
    }

    // 6. Dub Stereo Ping-Pong Delay
    const dlySec = getDelaySecForDivision(this.bpm, delay.division);
    this._setParam(this.dlyDelayL.delayTime, dlySec, immediate);
    this._setParam(this.dlyDelayR.delayTime, dlySec, immediate);
    this._setParam(this.dlyToneL.frequency, delay.tone, immediate);
    this._setParam(this.dlyToneR.frequency, delay.tone, immediate);

    if (delay.enabled && delay.mix > 0.005) {
      this._setParam(this.dlySend.gain, 1, immediate);
      this._setParam(this.dlyFbL.gain, Math.min(0.86, delay.feedback), immediate);
      this._setParam(this.dlyFbR.gain, Math.min(0.86, delay.feedback), immediate);
      this._setParam(this.dlyDry.gain, 1 - delay.mix * 0.45, immediate);
      this._setParam(this.dlyWet.gain, delay.mix * 0.85, immediate);
    } else {
      this._setParam(this.dlySend.gain, 0, immediate);
      this._setParam(this.dlyFbL.gain, 0, immediate);
      this._setParam(this.dlyFbR.gain, 0, immediate);
      this._setParam(this.dlyDry.gain, 1, immediate);
      this._setParam(this.dlyWet.gain, 0, immediate);
    }
  }
}

/**
 * Applies the exact same 6-stage Master FX rack inside an OfflineAudioContext for WAV export.
 */
export function attachOfflineMasterFx(offlineCtx, sourceNode, destNode, fxState, bpm = 116) {
  if (!fxState) {
    sourceNode.connect(destNode);
    return null;
  }
  const rack = new MasterFxRack(offlineCtx, bpm);
  rack.applyState(fxState, true);
  sourceNode.connect(rack.input);
  rack.output.connect(destNode);
  return rack;
}
