/**
 * Quick Drum — Dual-Sample Layering & Combiner DSP Engine
 *
 * Synchronously mixes and renders two stereo AudioBuffers (Layer A + Layer B)
 * into a single studio-ready stereo AudioBuffer (~1-4ms render time) so live
 * audition, dual-layer oscilloscope, .wav export, Private/Public library save,
 * and Pad assignment are 100% bit-identical.
 *
 * Per-layer controls:
 *   - Interactive waveform Trim (trimStart, trimEnd)
 *   - Level (dB), Delay offset (0..250ms), Pitch Tune (-24..+24st), Equal-power Pan
 *   - Amplitude Envelope (ATK, DEC) matching engine.js 1:1
 *   - Bipolar LP/HP Filter + Resonance
 *   - Reverse (REV) and 180° Polarity Phase Invert (Ø)
 *
 * Master bus controls:
 *   - Equal-power A/B Blend crossfade, Analog Glue Drive, Peak-safe Auto-Normalize
 */

import { createBiquad, createReverbImpulse, measureWebAudioNodeLatencies } from './dsp-utils.js';
import {
  computeEnvelopeParams,
  createEchoBus,
  dbToGain,
  evaluateEnvelopeAt,
  schedulePadVoice,
} from './engine.js';
import { createDefaultPad, MAX_SOUND_NAME_LEN } from '../state/presets.js';

const MAX_LAYER_SEC = 10.0;
const MAX_TOTAL_SEC = 10.5;

export function createDefaultLayer(id = 'A', overrides = {}) {
  return {
    id,
    enabled: true,
    name: '',
    sourceKind: null, // 'pad' | 'private' | 'public' | 'file' | null
    sourceBadge: '',
    isPublicSource: false,
    buffer: null,
    gain: 0, // dB: -24 .. +6
    delay: 0, // seconds: 0 .. 0.25
    tune: 0, // semitones: -24 .. +24
    pan: 0, // -1 .. +1
    attack: 0, // seconds: 0 .. 0.3
    decay: 1, // normalized: 0 .. 1 (1 = full)
    filter: 0, // -1 (LP) .. 0 (off) .. +1 (HP)
    resonance: 0, // 0 .. 1
    trimStart: 0, // 0 .. 0.98
    trimEnd: 1, // 0.02 .. 1
    reverse: false,
    invertPhase: false,
    ...overrides,
  };
}

export function resetLayerParams(layer) {
  layer.gain = 0;
  layer.delay = 0;
  layer.tune = 0;
  layer.pan = 0;
  layer.attack = 0;
  layer.decay = 1;
  layer.filter = 0;
  layer.resonance = 0;
  layer.trimStart = 0;
  layer.trimEnd = 1;
  layer.reverse = false;
  layer.invertPhase = false;
}

export function createDefaultCombineState() {
  return {
    patchName: '',
    customNameLocked: false,
    blend: 0, // -1 (Full A) .. 0 (50/50) .. +1 (Full B)
    drive: 0, // 0 .. 1
    normalize: true,
    layers: [createDefaultLayer('A'), createDefaultLayer('B')],
  };
}

export function suggestCombinedName(layerA, layerB) {
  const a = (layerA?.buffer && layerA?.name ? layerA.name : '').trim().toUpperCase();
  const b = (layerB?.buffer && layerB?.name ? layerB.name : '').trim().toUpperCase();

  if (a && b) {
    if (a === b) {
      return `${a.slice(0, MAX_SOUND_NAME_LEN - 3).trim()} X2`.slice(0, MAX_SOUND_NAME_LEN);
    }
    const full = `${a} + ${b}`;
    if (full.length <= MAX_SOUND_NAME_LEN) return full;
    const half = Math.floor((MAX_SOUND_NAME_LEN - 3) / 2);
    const partA = a.slice(0, half).trim();
    const partB = b.slice(0, half).trim();
    return `${partA} + ${partB}`.slice(0, MAX_SOUND_NAME_LEN);
  }
  if (a) return `${a.slice(0, MAX_SOUND_NAME_LEN - 4).trim()} MIX`.slice(0, MAX_SOUND_NAME_LEN);
  if (b) return `${b.slice(0, MAX_SOUND_NAME_LEN - 4).trim()} MIX`.slice(0, MAX_SOUND_NAME_LEN);
  return 'LAYER DRUM';
}

/**
 * 4-point cubic Hermite (Catmull-Rom) interpolation for clean pitch transposition.
 */
function sampleHermite(data, pos) {
  const len = data.length;
  if (len === 0) return 0;
  if (pos <= 0) return data[0];
  const last = len - 1;
  if (pos >= last) return data[last];

  const i1 = Math.floor(pos);
  const t = pos - i1;
  const i0 = i1 > 0 ? i1 - 1 : 0;
  const i2 = i1 + 1 <= last ? i1 + 1 : last;
  const i3 = i1 + 2 <= last ? i1 + 2 : last;

  const y0 = data[i0];
  const y1 = data[i1];
  const y2 = data[i2];
  const y3 = data[i3];

  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

  return ((c3 * t + c2) * t + c1) * t + c0;
}

/**
 * Computes constant-power stereo pan matrix coefficients.
 */
function computePanCoeffs(pan) {
  const p = Math.max(-1, Math.min(1, pan || 0));
  if (Math.abs(p) <= 0.01) {
    return { lToL: 1, rToL: 0, lToR: 0, rToR: 1 };
  }
  const absP = Math.abs(p);
  const c = Math.cos(absP * Math.PI * 0.5);
  const s = Math.sin(absP * Math.PI * 0.5);
  const keep = 1 - (1 - Math.SQRT1_2) * s;
  const cross = Math.SQRT1_2 * s;
  if (p < 0) {
    return { lToL: keep, rToL: cross, lToR: 0, rToR: c };
  }
  return { lToL: c, rToL: 0, lToR: cross, rToR: keep };
}

/**
 * Renders one layer into stereo Float32Arrays at target sample rate.
 */
function renderSingleLayer(layer, sr, blendMult) {
  if (!layer || !layer.buffer || !layer.enabled) return null;

  const linearGain = dbToGain(layer.gain || 0) * blendMult;
  if (linearGain < 0.0002) return null;

  const polarity = layer.invertPhase ? -1 : 1;
  const signedGain = linearGain * polarity;

  const srcBuf = layer.buffer;
  const srcSr = srcBuf.sampleRate || sr;
  const srcLen = srcBuf.length;
  if (srcLen < 2) return null;

  const srcL = srcBuf.getChannelData(0);
  const srcR = srcBuf.numberOfChannels > 1 ? srcBuf.getChannelData(1) : srcL;

  const trimStart = Math.max(0, Math.min(0.98, layer.trimStart || 0));
  const trimEnd = Math.max(trimStart + 0.01, Math.min(1, layer.trimEnd ?? 1));
  const startSrcFrame = trimStart * srcLen;
  const endSrcFrame = trimEnd * srcLen;
  const spanSrcFrames = Math.max(1, endSrcFrame - startSrcFrame);

  const rate = Math.pow(2, Math.max(-24, Math.min(24, layer.tune || 0)) / 12);
  const rawDurSec = spanSrcFrames / srcSr;
  const playDurSec = Math.max(0.012, Math.min(MAX_LAYER_SEC, rawDurSec / rate));

  const env = computeEnvelopeParams(playDurSec, layer.attack || 0, 0, layer.decay ?? 1);
  const activeDurSec = Math.max(0.008, Math.min(MAX_LAYER_SEC, env.totalDur));

  const filtVal = Math.max(-1, Math.min(1, layer.filter || 0));
  const useFilter = Math.abs(filtVal) > 0.02;
  const res = Math.max(0, Math.min(1, layer.resonance || 0));
  const filterTailSec = useFilter ? 0.012 + res * 0.045 : 0;

  const delaySec = Math.max(0, Math.min(0.25, layer.delay || 0));
  const startFrame = Math.round(delaySec * sr);
  const activeFrames = Math.max(1, Math.ceil(activeDurSec * sr));
  const tailFrames = Math.ceil(filterTailSec * sr);
  const totalLayerFrames = Math.min(
    Math.ceil(MAX_TOTAL_SEC * sr) - startFrame,
    activeFrames + tailFrames
  );
  if (totalLayerFrames < 1) return null;

  let filtL = null;
  let filtR = null;
  if (useFilter) {
    const q = 0.7 + res * 11.5;
    const type = filtVal < 0 ? 'lowpass' : 'highpass';
    const freq =
      filtVal < 0
        ? 120 * Math.pow(18000 / 120, Math.max(0, 1 + filtVal))
        : 35 * Math.pow(7500 / 35, Math.min(1, filtVal));
    filtL = createBiquad(type, freq, q, sr);
    filtR = createBiquad(type, freq, q, sr);
  }

  const panC = computePanCoeffs(layer.pan || 0);
  const reverse = Boolean(layer.reverse);
  const stepSrc = (rate * srcSr) / sr;
  const revStart = endSrcFrame - 1;

  const left = new Float32Array(totalLayerFrames);
  const right = new Float32Array(totalLayerFrames);

  for (let i = 0; i < totalLayerFrames; i++) {
    let sL = 0;
    let sR = 0;

    if (i < activeFrames) {
      const tSec = i / sr;
      const envAmp = evaluateEnvelopeAt(tSec, env);
      if (envAmp > 0) {
        const srcPos = reverse ? revStart - i * stepSrc : startSrcFrame + i * stepSrc;
        if (srcPos >= startSrcFrame - 0.5 && srcPos <= endSrcFrame - 0.5) {
          sL = sampleHermite(srcL, srcPos) * envAmp;
          sR = srcR === srcL ? sL : sampleHermite(srcR, srcPos) * envAmp;
        }
      }
    }

    if (useFilter) {
      sL = filtL(sL);
      sR = filtR(sR);
      if (i >= activeFrames && tailFrames > 0) {
        const tailFade = 1 - (i - activeFrames) / tailFrames;
        sL *= tailFade;
        sR *= tailFade;
      }
    }

    const gL = sL * signedGain;
    const gR = sR * signedGain;

    left[i] = gL * panC.lToL + gR * panC.rToL;
    right[i] = gL * panC.lToR + gR * panC.rToR;
  }

  return {
    layerId: layer.id,
    startFrame,
    length: totalLayerFrames,
    delaySec,
    activeDurSec,
    left,
    right,
  };
}

/**
 * Synchronously mixes Layer A + Layer B (or solos one layer) into a stereo AudioBuffer.
 * Returns { buffer, layerSpans, duration } or null if no audio is active.
 */
export function renderCombinedSample(ctx, state, { soloLayerIdx = null } = {}) {
  const sr = ctx?.sampleRate || 44100;
  const layers = state?.layers || [];
  const blend = Math.max(-1, Math.min(1, state?.blend || 0));

  const renderedLayers = [];
  for (let idx = 0; idx < 2; idx++) {
    if (soloLayerIdx !== null && soloLayerIdx !== idx) continue;
    const layer = layers[idx];
    if (!layer || !layer.buffer) continue;
    // In solo mode, audition the layer at full blend (ignoring mute/crossfade)
    if (soloLayerIdx === null && !layer.enabled) continue;

    let blendMult = 1;
    if (soloLayerIdx === null) {
      if (idx === 0 && blend > 0) {
        blendMult = Math.cos(blend * Math.PI * 0.5);
      } else if (idx === 1 && blend < 0) {
        blendMult = Math.cos(-blend * Math.PI * 0.5);
      }
    }

    const effectiveLayer = soloLayerIdx !== null ? { ...layer, enabled: true } : layer;
    const rendered = renderSingleLayer(effectiveLayer, sr, blendMult);
    if (rendered) {
      renderedLayers.push({ idx, ...rendered });
    }
  }

  if (!renderedLayers.length) return null;

  let maxEndFrame = 64;
  for (const r of renderedLayers) {
    const end = r.startFrame + r.length;
    if (end > maxEndFrame) maxEndFrame = end;
  }
  const totalFrames = Math.min(Math.ceil(MAX_TOTAL_SEC * sr), Math.max(64, maxEndFrame));

  const buffer = ctx.createBuffer(2, totalFrames, sr);
  const outL = buffer.getChannelData(0);
  const outR = buffer.getChannelData(1);

  for (const r of renderedLayers) {
    const start = r.startFrame;
    const count = Math.min(r.length, totalFrames - start);
    const lSrc = r.left;
    const rSrc = r.right;
    for (let i = 0; i < count; i++) {
      outL[start + i] += lSrc[i];
      outR[start + i] += rSrc[i];
    }
  }

  // Master Warm Analog Glue Drive (skipped during single-layer solo so you hear the layer purely)
  const drive = soloLayerIdx === null ? Math.max(0, Math.min(1, state?.drive || 0)) : 0;
  const k = 1 + drive * 9.5;
  const kNorm = Math.tanh(k);

  let peak = 0;
  for (let i = 0; i < totalFrames; i++) {
    let l = outL[i];
    let r = outR[i];
    if (drive > 0.01) {
      l = Math.tanh(l * k) / kNorm;
      r = Math.tanh(r * k) / kNorm;
      outL[i] = l;
      outR[i] = r;
    }
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
  }

  // Peak-safe normalization (or transparent peak protection if NORM is off)
  const shouldNormalize = soloLayerIdx === null ? state?.normalize !== false : false;
  if (peak > 0.002) {
    let scale = 1;
    if (shouldNormalize) {
      scale = Math.min(8.0, 0.92 / peak);
    } else if (peak > 0.96) {
      scale = 0.96 / peak;
    }
    if (Math.abs(scale - 1) > 0.001) {
      for (let i = 0; i < totalFrames; i++) {
        outL[i] *= scale;
        outR[i] *= scale;
      }
    }
  }

  // Clean 4ms anti-click fade-out at buffer end
  const fadeSamples = Math.min(totalFrames, Math.floor(0.004 * sr));
  for (let i = 0; i < fadeSamples; i++) {
    const g = i / fadeSamples;
    const pos = totalFrames - 1 - i;
    outL[pos] *= g;
    outR[pos] *= g;
  }

  const totalDurSec = totalFrames / sr;
  const layerSpans = renderedLayers.map((r) => ({
    idx: r.idx,
    id: r.layerId,
    startRatio: r.startFrame / totalFrames,
    endRatio: Math.min(1, (r.startFrame + Math.ceil(r.activeDurSec * sr)) / totalFrames),
    delayMs: Math.round(r.delaySec * 1000),
  }));

  return { buffer, layerSpans, duration: totalDurSec };
}

/**
 * Checks whether a Pad or saved Sound Library params object has any active shaping/FX.
 */
export function hasNonDefaultPadParams(p) {
  if (!p || typeof p !== 'object') return false;
  return (
    (p.trimStart || 0) > 0.002 ||
    (p.trimEnd ?? 1) < 0.998 ||
    (p.attack || 0) > 0.001 ||
    (p.hold || 0) > 0.001 ||
    (p.decay ?? 1) < 0.997 ||
    Math.abs(p.tune || 0) > 0.05 ||
    Math.abs(p.pan || 0) > 0.02 ||
    Math.abs(p.gain || 0) > 0.1 ||
    Math.abs(p.filter || 0) > 0.02 ||
    (p.drive || 0) > 0.015 ||
    (p.crush || 0) > 0.015 ||
    (p.reverb || 0) > 0.01 ||
    (p.echo || 0) > 0.01 ||
    Boolean(p.reverse)
  );
}

/**
 * Bakes a shaped Pad (or Library entry with params) through Quick Drum's exact
 * schedulePadVoice DSP chain into a fresh stereo AudioBuffer so Layer A/B sounds
 * 100% identical to hitting the pad.
 */
export async function bakePadToBuffer(engine, padOrParams, rawBuffer, bpm = 116) {
  if (!rawBuffer) return null;
  if (!hasNonDefaultPadParams(padOrParams)) return rawBuffer;

  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!OfflineCtx) return rawBuffer;

  try {
    const pad = createDefaultPad(0, { ...padOrParams, sourceType: 'custom' });
    const sr = engine?.ctx?.sampleRate || rawBuffer.sampleRate || 44100;
    const rate = Math.pow(2, (pad.tune || 0) / 12);
    const trimSpan = Math.max(0.01, (pad.trimEnd ?? 1) - (pad.trimStart || 0));
    const playDurSec = Math.min(MAX_LAYER_SEC, (trimSpan * rawBuffer.duration) / rate);
    const env = computeEnvelopeParams(playDurSec, pad.attack, pad.hold, pad.decay);

    let tailSec = 0.04;
    if ((pad.reverb || 0) > 0.01) tailSec = Math.max(tailSec, 1.35);
    if ((pad.echo || 0) > 0.01) {
      const dottedEighth = Math.max(0.08, Math.min(1.5, (60 / bpm) * 0.75));
      tailSec = Math.max(tailSec, Math.min(3.5, dottedEighth * 5));
    }

    const hasPadDrive = (pad.drive || 0) > 0.015;
    let padLatencySamples = 0;
    if (hasPadDrive) {
      const { waveShaper2xSamples } = await measureWebAudioNodeLatencies(sr);
      padLatencySamples = waveShaper2xSamples;
    }
    const padLatencySec = padLatencySamples / sr;

    const totalSec = Math.min(MAX_LAYER_SEC, Math.max(0.05, env.totalDur + tailSec));
    const totalSamples = Math.max(64, Math.ceil(totalSec * sr) + padLatencySamples);
    const offline = new OfflineCtx(2, totalSamples, sr);

    const masterInput = offline.createGain();
    masterInput.gain.value = 1.0;
    masterInput.connect(offline.destination);

    let reverbInput = null;
    if ((pad.reverb || 0) > 0.01) {
      reverbInput = offline.createGain();
      reverbInput.gain.value = 0.85;
      const convolver = offline.createConvolver();
      convolver.buffer = createReverbImpulse(offline);
      reverbInput.connect(convolver);
      convolver.connect(masterInput);
    }

    const echoBus = (pad.echo || 0) > 0.01 ? createEchoBus(offline, masterInput, bpm) : null;

    schedulePadVoice({
      ctx: offline,
      masterInput,
      reverbInput,
      echoInput: echoBus ? echoBus.input : null,
      pad,
      buffer: rawBuffer,
      startTime: 0,
      velocity: 1,
      driveLatencySec: padLatencySec,
    });

    const rendered = await offline.startRendering();

    // Remove deterministic WaveShaper 2x oversampling delay and trim trailing silence below -64 dBFS
    const chL = rendered.getChannelData(0);
    const chR = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : chL;
    const startSample = Math.min(padLatencySamples, Math.max(0, rendered.length - 64));
    const availableLen = rendered.length - startSample;
    const threshold = 0.00063; // ~ -64 dBFS
    let lastLoud = Math.min(availableLen - 1, Math.ceil(env.totalDur * sr));
    for (let i = availableLen - 1; i > lastLoud; i--) {
      const idx = startSample + i;
      if (Math.abs(chL[idx]) > threshold || Math.abs(chR[idx]) > threshold) {
        lastLoud = i;
        break;
      }
    }
    const trimmedLen = Math.min(availableLen, Math.max(64, lastLoud + Math.ceil(0.024 * sr)));
    if (startSample === 0 && trimmedLen >= rendered.length - 128) return rendered;

    const ctx = engine.ensureContext();
    const out = ctx.createBuffer(2, trimmedLen, rendered.sampleRate);
    out.getChannelData(0).set(chL.subarray(startSample, startSample + trimmedLen));
    out.getChannelData(1).set(chR.subarray(startSample, startSample + trimmedLen));
    return out;
  } catch (_) {
    return rawBuffer;
  }
}
