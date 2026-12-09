/**
 * Quick Drum — 3-Oscillator Drum Synthesizer Engine
 *
 * Three identical oscillator channels (OSC 1, OSC 2, OSC 3), each featuring:
 *   - Waveforms: sine, triangle, sawtooth, square, white noise (PolyBLEP anti-aliased)
 *   - Amplitude envelope: ampAttack, ampDecay
 *   - Pitch envelope: pitchEnv (-48..+48 st), pitchAttack, pitchDecay
 *   - Base frequency (freq) & bipolar LP/HP tone filter (tone)
 *   - Level (level) & enable toggle (enabled)
 * Plus warm master saturation (drive).
 *
 * Renders synchronously to a stereo AudioBuffer (~1-3ms) so live preview,
 * real-time waveform oscilloscope, pad assignment, and .wav download are 100% identical.
 */

export const SYNTH_WAVEFORMS = [
  { id: 'sine', label: 'Sine', icon: 'waveSine' },
  { id: 'triangle', label: 'Triangle', icon: 'waveTriangle' },
  { id: 'sawtooth', label: 'Saw', icon: 'waveSaw' },
  { id: 'square', label: 'Square', icon: 'waveSquare' },
  { id: 'noise', label: 'Noise', icon: 'waveNoise' },
];

export function createDefaultOsc(overrides = {}) {
  return {
    enabled: true,
    wave: 'sine',      // 'sine' | 'triangle' | 'sawtooth' | 'square' | 'noise'
    level: 0.8,        // 0 .. 1
    freq: 60,          // 28 .. 8000 Hz
    ampAttack: 0,      // 0 .. 0.3 s
    ampDecay: 0.32,    // 0.015 .. 1.8 s
    pitchEnv: 0,       // -48 .. +48 semitones
    pitchAttack: 0,    // 0 .. 0.25 s
    pitchDecay: 0.06,  // 0.005 .. 0.8 s
    tone: 0,           // -1 (LP) .. 0 (off) .. +1 (HP)
    ...overrides,
  };
}

export function createSynthTemplates() {
  return [
    {
      id: 'kick',
      name: 'Kick',
      patchName: 'SYNTH KICK',
      drive: 0.22,
      oscs: [
        createDefaultOsc({
          enabled: true,
          wave: 'sine',
          level: 0.95,
          freq: 46,
          ampAttack: 0,
          ampDecay: 0.42,
          pitchEnv: 28,
          pitchAttack: 0,
          pitchDecay: 0.055,
          tone: 0,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'triangle',
          level: 0.35,
          freq: 92,
          ampAttack: 0,
          ampDecay: 0.095,
          pitchEnv: 18,
          pitchAttack: 0,
          pitchDecay: 0.025,
          tone: -0.45,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'noise',
          level: 0.22,
          freq: 2200,
          ampAttack: 0,
          ampDecay: 0.024,
          pitchEnv: 12,
          pitchAttack: 0,
          pitchDecay: 0.015,
          tone: 0.35,
        }),
      ],
    },
    {
      id: 'snare',
      name: 'Snare',
      patchName: 'SYNTH SNARE',
      drive: 0.25,
      oscs: [
        createDefaultOsc({
          enabled: true,
          wave: 'sine',
          level: 0.85,
          freq: 175,
          ampAttack: 0,
          ampDecay: 0.14,
          pitchEnv: 12,
          pitchAttack: 0,
          pitchDecay: 0.028,
          tone: 0,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'triangle',
          level: 0.4,
          freq: 330,
          ampAttack: 0,
          ampDecay: 0.08,
          pitchEnv: 6,
          pitchAttack: 0,
          pitchDecay: 0.02,
          tone: -0.15,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'noise',
          level: 0.78,
          freq: 3600,
          ampAttack: 0.002,
          ampDecay: 0.28,
          pitchEnv: 4,
          pitchAttack: 0,
          pitchDecay: 0.06,
          tone: 0.42,
        }),
      ],
    },
    {
      id: 'hat',
      name: 'Hi-Hat',
      patchName: 'SYNTH HAT',
      drive: 0.12,
      oscs: [
        createDefaultOsc({
          enabled: true,
          wave: 'square',
          level: 0.38,
          freq: 2920,
          ampAttack: 0,
          ampDecay: 0.085,
          pitchEnv: 0,
          pitchAttack: 0,
          pitchDecay: 0.03,
          tone: 0.65,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'sawtooth',
          level: 0.34,
          freq: 4310,
          ampAttack: 0,
          ampDecay: 0.095,
          pitchEnv: 0,
          pitchAttack: 0,
          pitchDecay: 0.03,
          tone: 0.7,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'noise',
          level: 0.85,
          freq: 6400,
          ampAttack: 0,
          ampDecay: 0.11,
          pitchEnv: 0,
          pitchAttack: 0,
          pitchDecay: 0.03,
          tone: 0.76,
        }),
      ],
    },
    {
      id: 'tom',
      name: 'Tom',
      patchName: 'SYNTH TOM',
      drive: 0.18,
      oscs: [
        createDefaultOsc({
          enabled: true,
          wave: 'sine',
          level: 0.92,
          freq: 108,
          ampAttack: 0,
          ampDecay: 0.38,
          pitchEnv: 14,
          pitchAttack: 0,
          pitchDecay: 0.08,
          tone: 0,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'triangle',
          level: 0.32,
          freq: 170,
          ampAttack: 0,
          ampDecay: 0.22,
          pitchEnv: 10,
          pitchAttack: 0,
          pitchDecay: 0.06,
          tone: -0.35,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'noise',
          level: 0.15,
          freq: 1400,
          ampAttack: 0,
          ampDecay: 0.028,
          pitchEnv: 0,
          pitchAttack: 0,
          pitchDecay: 0.02,
          tone: -0.2,
        }),
      ],
    },
    {
      id: 'zap',
      name: 'Zap',
      patchName: 'SYNTH ZAP',
      drive: 0.28,
      oscs: [
        createDefaultOsc({
          enabled: true,
          wave: 'sawtooth',
          level: 0.75,
          freq: 90,
          ampAttack: 0,
          ampDecay: 0.26,
          pitchEnv: 42,
          pitchAttack: 0,
          pitchDecay: 0.14,
          tone: -0.25,
        }),
        createDefaultOsc({
          enabled: true,
          wave: 'sine',
          level: 0.7,
          freq: 55,
          ampAttack: 0,
          ampDecay: 0.3,
          pitchEnv: 36,
          pitchAttack: 0.015,
          pitchDecay: 0.12,
          tone: 0,
        }),
        createDefaultOsc({
          enabled: false,
          wave: 'noise',
          level: 0.25,
          freq: 3000,
          ampAttack: 0,
          ampDecay: 0.06,
          pitchEnv: 0,
          pitchAttack: 0,
          pitchDecay: 0.04,
          tone: 0.4,
        }),
      ],
    },
    {
      id: 'init',
      name: 'Init',
      patchName: 'NEW DRUM',
      drive: 0,
      oscs: [
        createDefaultOsc({ enabled: true, wave: 'sine', level: 0.85, freq: 110, ampDecay: 0.3, pitchEnv: 12, pitchDecay: 0.05 }),
        createDefaultOsc({ enabled: false, wave: 'triangle', level: 0.5, freq: 220, ampDecay: 0.2 }),
        createDefaultOsc({ enabled: false, wave: 'noise', level: 0.5, freq: 2400, ampDecay: 0.15 }),
      ],
    },
  ];
}

export function cloneSynthPatch(patch) {
  return {
    patchName: patch.patchName || 'SYNTH DRUM',
    drive: patch.drive ?? 0,
    oscs: patch.oscs.map((o) => createDefaultOsc({ ...o })),
  };
}

// Deterministic PRNG for noise oscillators (reproducible stereo decorrelation)
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

// PolyBLEP residual for clean band-limited sawtooth and square waves
function polyBlep(t, dt) {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

// 2-pole Biquad filter with dynamic coefficient update support
function createDynamicFilter(type, sr) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  let b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;

  const update = (freq, q = 0.85) => {
    const f = Math.max(20, Math.min(sr * 0.45, freq));
    const w0 = (2 * Math.PI * f) / sr;
    const cosw0 = Math.cos(w0);
    const sinw0 = Math.sin(w0);
    const alpha = sinw0 / (2 * Math.max(0.2, q));

    let rb0, rb1, rb2, ra0, ra1, ra2;
    if (type === 'lowpass') {
      rb0 = (1 - cosw0) / 2;
      rb1 = 1 - cosw0;
      rb2 = (1 - cosw0) / 2;
      ra0 = 1 + alpha;
      ra1 = -2 * cosw0;
      ra2 = 1 - alpha;
    } else if (type === 'highpass') {
      rb0 = (1 + cosw0) / 2;
      rb1 = -(1 + cosw0);
      rb2 = (1 + cosw0) / 2;
      ra0 = 1 + alpha;
      ra1 = -2 * cosw0;
      ra2 = 1 - alpha;
    } else {
      // bandpass
      rb0 = alpha;
      rb1 = 0;
      rb2 = -alpha;
      ra0 = 1 + alpha;
      ra1 = -2 * cosw0;
      ra2 = 1 - alpha;
    }
    b0 = rb0 / ra0;
    b1 = rb1 / ra0;
    b2 = rb2 / ra0;
    a1 = ra1 / ra0;
    a2 = ra2 / ra0;
  };

  const process = (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x;
    y2 = y1; y1 = y;
    return y;
  };

  return { update, process };
}

/**
 * Synchronously synthesizes a 3-oscillator drum patch into a stereo AudioBuffer.
 */
export function renderSynthPatch(ctx, patch) {
  const sr = ctx.sampleRate || 44100;

  let maxDur = 0.12;
  for (const osc of patch.oscs) {
    if (!osc.enabled || osc.level <= 0.001) continue;
    const d = (osc.ampAttack || 0) + Math.max(0.015, osc.ampDecay || 0.25);
    if (d > maxDur) maxDur = d;
  }
  const totalSec = Math.max(0.08, Math.min(2.3, maxDur + 0.012));
  const length = Math.max(64, Math.round(totalSec * sr));

  const buffer = ctx.createBuffer(2, length, sr);
  const outL = buffer.getChannelData(0);
  const outR = buffer.getChannelData(1);

  for (let oIdx = 0; oIdx < patch.oscs.length; oIdx++) {
    const osc = patch.oscs[oIdx];
    if (!osc.enabled || (osc.level || 0) <= 0.001) continue;

    const level = osc.level;
    const baseFreq = Math.max(24, Math.min(12000, osc.freq || 100));
    const ampAtk = Math.max(0.0012, osc.ampAttack || 0);
    const ampDec = Math.max(0.015, osc.ampDecay || 0.25);
    const oscEndSec = Math.min(totalSec, ampAtk + ampDec);
    const oscLen = Math.min(length, Math.ceil(oscEndSec * sr));

    const pEnvDepth = osc.pitchEnv || 0;
    const pAtk = Math.max(0, osc.pitchAttack || 0);
    const pDec = Math.max(0.005, osc.pitchDecay || 0.05);
    const pTau = Math.max(0.0025, pDec * 0.35);

    const tone = osc.tone || 0;
    const useTone = Math.abs(tone) > 0.02;
    const toneType = tone < 0 ? 'lowpass' : 'highpass';
    const toneFreq =
      tone < 0
        ? 140 * Math.pow(18000 / 140, Math.max(0, 1 + tone))
        : 35 * Math.pow(8500 / 35, Math.min(1, tone));

    const toneFiltL = useTone ? createDynamicFilter(toneType, sr) : null;
    const toneFiltR = useTone ? createDynamicFilter(toneType, sr) : null;
    if (useTone) {
      toneFiltL.update(toneFreq, 0.85);
      toneFiltR.update(toneFreq, 0.85);
    }

    const isNoise = osc.wave === 'noise';
    const rngL = isNoise ? createRng(1009 + oIdx * 7919) : null;
    const rngR = isNoise ? createRng(5003 + oIdx * 7919) : null;

    // For noise, freq + pitchEnv gently sculpt a wide resonant bandpass when freq < 6500
    const noiseBpL = isNoise ? createDynamicFilter('bandpass', sr) : null;
    const noiseBpR = isNoise ? createDynamicFilter('bandpass', sr) : null;
    let phase = 0;

    for (let i = 0; i < oscLen; i++) {
      const t = i / sr;

      // Amplitude envelope (attack + smooth curved decay hitting 0 cleanly)
      let amp;
      if (t < ampAtk) {
        amp = t / ampAtk;
      } else {
        const u = Math.min(1, (t - ampAtk) / ampDec);
        amp = Math.pow(1 - u, 2.2);
      }

      // Pitch envelope (pitch attack ramp -> exponential pitch decay)
      let pEnv = 0;
      if (Math.abs(pEnvDepth) > 0.05) {
        if (pAtk > 0.0005 && t < pAtk) {
          pEnv = t / pAtk;
        } else {
          pEnv = Math.exp(-(t - pAtk) / pTau);
        }
      }
      const instFreq = Math.min(sr * 0.45, Math.max(18, baseFreq * Math.pow(2, (pEnvDepth * pEnv) / 12)));

      let sL = 0;
      let sR = 0;

      if (isNoise) {
        const nL = rngL();
        const nR = rngR();
        // Update noise filter periodically (every 16 samples) for smooth sweep & blazing speed
        if ((i & 15) === 0) {
          noiseBpL.update(instFreq, 0.65);
          noiseBpR.update(instFreq, 0.65);
        }
        // Blend direct white noise + freq-focused body so white noise stays bright yet pitch-sculptable
        sL = nL * 0.35 + noiseBpL.process(nL) * 0.95;
        sR = nR * 0.35 + noiseBpR.process(nR) * 0.95;
      } else {
        const dt = instFreq / sr;
        let sample = 0;
        if (osc.wave === 'sine') {
          sample = Math.sin(2 * Math.PI * phase);
        } else if (osc.wave === 'triangle') {
          sample = 1 - 4 * Math.abs(Math.round(phase - 0.25) - (phase - 0.25));
        } else if (osc.wave === 'sawtooth') {
          sample = 2 * phase - 1 - polyBlep(phase, dt);
        } else if (osc.wave === 'square') {
          sample = (phase < 0.5 ? 1 : -1) + polyBlep(phase, dt) - polyBlep((phase + 0.5) % 1, dt);
        }
        phase += dt;
        if (phase >= 1) phase -= Math.floor(phase);
        sL = sample;
        sR = sample;
      }

      if (useTone) {
        sL = toneFiltL.process(sL);
        sR = toneFiltR.process(sR);
      }

      outL[i] += sL * amp * level;
      outR[i] += sR * amp * level;
    }
  }

  // Master Drive & Clean Headroom Normalization + Anti-Click Tail
  const drive = Math.max(0, Math.min(1, patch.drive || 0));
  const k = 1 + drive * 9.5;
  const kNorm = Math.tanh(k);

  let peak = 0;
  for (let i = 0; i < length; i++) {
    let l = outL[i];
    let r = outR[i];
    if (drive > 0.01) {
      l = Math.tanh(l * k) / kNorm;
      r = Math.tanh(r * k) / kNorm;
    }
    outL[i] = l;
    outR[i] = r;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
  }

  // Soft-level loud peaks or gently normalize active sounds to crisp punchy studio level
  if (peak > 0.02) {
    const scale = peak > 0.92 ? 0.92 / peak : Math.min(1.8, 0.9 / peak);
    for (let i = 0; i < length; i++) {
      outL[i] *= scale;
      outR[i] *= scale;
    }
  }

  // Clean 5ms anti-click end fade
  const fadeSamples = Math.min(length, Math.floor(0.005 * sr));
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    const idx = length - 1 - i;
    outL[idx] *= gain;
    outR[idx] *= gain;
  }

  return buffer;
}
