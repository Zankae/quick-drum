/**
 * Quick Drum — Offline Seamless Loop .WAV Renderer & Encoder
 * Uses OfflineAudioContext with the exact same DSP chain as live playback.
 * Renders 2 full loop cycles and extracts Cycle 2 so cymbal/reverb tails wrap seamlessly!
 */

import { deterministicProbRoll } from '../state/sequencer.js';
import { createReverbImpulse, measureWebAudioNodeLatencies } from './dsp-utils.js';
import { computeEnvelopeParams, createEchoBus, schedulePadVoice } from './engine.js';
import { attachOfflineMasterFx, getMasterFxLatencySec } from './master-fx.js';

const MAX_WARMUP_CYCLES = 6;
const MAX_WARMUP_SEC = 8.0;

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Encodes a stereo AudioBuffer slice [startSample, startSample + numSamples)
 * into a standard 16-bit PCM Stereo .WAV ArrayBuffer.
 */
function encodeWav16(audioBuffer, startSample, numSamples) {
  const numChannels = 2;
  const sampleRate = audioBuffer.sampleRate;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // RIFF header
  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');

  // fmt chunk
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample

  // data chunk
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const chL = audioBuffer.getChannelData(0);
  const chR = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : chL;

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const idx = startSample + i;
    const sL = Math.max(-1, Math.min(1, chL[idx] || 0));
    const sR = Math.max(-1, Math.min(1, chR[idx] || 0));
    view.setInt16(offset, sL < 0 ? sL * 0x8000 : sL * 0x7fff, true);
    view.setInt16(offset + 2, sR < 0 ? sR * 0x8000 : sR * 0x7fff, true);
    offset += 4;
  }

  return buffer;
}

/**
 * Encodes an entire AudioBuffer into a 16-bit Stereo PCM .wav Blob.
 */
export function encodeAudioBufferToWavBlob(audioBuffer) {
  const wavArrayBuffer = encodeWav16(audioBuffer, 0, audioBuffer.length);
  return new Blob([wavArrayBuffer], { type: 'audio/wav' });
}

/**
 * Render loop events offline into an exact, seamlessly-wrapped stereo AudioBuffer.
 */
export async function renderLoopToAudioBuffer({
  loopData,
  pads,
  getPadBuffer,
  fxState = null,
  sampleRate = 44100,
  cycles = 1,
}) {
  if (!loopData || !loopData.duration || !loopData.events.length) {
    throw new Error('No loop to export');
  }

  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? Math.round(sampleRate) : 44100;
  const loopDur = loopData.duration;
  const bpm = loopData.bpm || 116;
  const captureCycles = cycles === 2 || cycles === 4 ? cycles : 1;
  const loopSamples = Math.max(1, Math.round(loopDur * captureCycles * sr));

  // Resolve buffers & inspect active pad FX tails before allocating offline buffer
  const bufferMap = new Map();
  for (let i = 0; i < pads.length; i++) {
    const srcBuf = getPadBuffer(i);
    if (!srcBuf) continue;
    bufferMap.set(i, srcBuf);
  }

  let hasPadReverb = false;
  let hasPadEcho = false;
  const activePadIndices = new Set(loopData.events.map((ev) => ev.padIndex));
  for (const idx of activePadIndices) {
    const pad = pads[idx];
    if (!pad || !bufferMap.has(idx)) continue;
    if ((pad.reverb || 0) > 0.01) hasPadReverb = true;
    if ((pad.echo || 0) > 0.01) hasPadEcho = true;
  }

  // Dynamically compute warmup cycles so long reverb/echo tails wrap seamlessly
  let maxTailSec = 0;
  if (fxState && !fxState.bypassed && fxState.reverb?.enabled && (fxState.reverb.mix ?? 0.28) > 0.004) {
    const revDecay = Math.max(0.12, Math.min(4.0, Number(fxState.reverb.decay) || 0.75));
    const revPreDelay = Math.max(0, Math.min(0.1, Number(fxState.reverb.preDelay) || 0));
    maxTailSec = Math.max(maxTailSec, revDecay * 1.25 + revPreDelay);
  }
  if (hasPadReverb) {
    maxTailSec = Math.max(maxTailSec, 1.25);
  }
  if (hasPadEcho) {
    const dottedEighth = Math.max(0.08, Math.min(1.5, (60 / bpm) * 0.75));
    maxTailSec = Math.max(maxTailSec, Math.max(2.0, Math.min(4.0, dottedEighth * 5)));
  }

  const maxCyclesByTime = Math.max(1, Math.floor(MAX_WARMUP_SEC / loopDur));
  const maxWarmupCycles = Math.min(MAX_WARMUP_CYCLES, maxCyclesByTime);
  const neededWarmupCycles = maxTailSec > 0 ? Math.ceil(maxTailSec / loopDur) : 1;
  const warmupCycles = Math.max(1, Math.min(maxWarmupCycles, neededWarmupCycles));
  const totalCycles = warmupCycles + captureCycles;

  // Measure exact browser DSP latency (limiter, bus comp, Tape 2x, & per-pad Drive 2x)
  // so Beat 1 lands on sample 0 with zero cumulative drift across repeated resamples
  const { waveShaper2xSamples, compressorSamples } = await measureWebAudioNodeLatencies(sr);
  const limiterLatencySec = compressorSamples / sr;
  const waveShaper2xSec = waveShaper2xSamples / sr;
  const warmupSec = warmupCycles * loopDur;
  const masterFxLatencySec = getMasterFxLatencySec(fxState, {
    sampleRate: sr,
    atTimeSec: warmupSec,
    compressorLatencySec: limiterLatencySec,
    waveShaper2xLatencySec: waveShaper2xSec,
  });
  const extractStartTarget = Math.max(
    0,
    Math.round((warmupSec + masterFxLatencySec + limiterLatencySec) * sr)
  );
  const trailingPadSamples = Math.ceil(0.15 * sr);
  const totalSamples = extractStartTarget + loopSamples + trailingPadSamples;

  const offline = new OfflineCtx(2, totalSamples, sr);

  const limiter = offline.createDynamicsCompressor();
  limiter.threshold.value = -2.0;
  limiter.knee.value = 6.0;
  limiter.ratio.value = 12.0;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.085;

  const masterInput = offline.createGain();
  masterInput.gain.value = 0.92;
  attachOfflineMasterFx(offline, masterInput, limiter, fxState);
  limiter.connect(offline.destination);

  let reverbInput = null;
  if (hasPadReverb) {
    reverbInput = offline.createGain();
    reverbInput.gain.value = 0.85;
    const convolver = offline.createConvolver();
    convolver.buffer = createReverbImpulse(offline);
    reverbInput.connect(convolver);
    convolver.connect(masterInput);
  }

  const echoBus = hasPadEcho ? createEchoBus(offline, masterInput, bpm) : null;
  const echoInput = echoBus ? echoBus.input : null;

  const chokeRegistry = new Map();

  // Schedule warmup cycles (seeds reverb/echo/cymbal tails) + captured cycles
  for (let cycle = 0; cycle < totalCycles; cycle++) {
    const baseTime = cycle * loopDur;
    for (const ev of loopData.events) {
      if (ev.prob !== undefined && ev.prob < 0.999) {
        const key = ev.probGroup || `${ev.padIndex}:${Math.round(ev.time * 1000)}`;
        if (deterministicProbRoll(cycle, key) >= ev.prob) continue;
      }
      const pad = pads[ev.padIndex];
      const buf = bufferMap.get(ev.padIndex);
      if (!pad || !buf) continue;

      const padDriveLatencySec = (pad.drive || 0) > 0.015 ? waveShaper2xSec : 0;
      const eventStart = Math.max(0, baseTime + ev.time - padDriveLatencySec);

      schedulePadVoice({
        ctx: offline,
        masterInput,
        reverbInput,
        echoInput,
        pad,
        buffer: buf,
        startTime: eventStart,
        velocity: ev.velocity,
        chokeRegistry,
        overrides: ev.overrides || null,
        driveLatencySec: padDriveLatencySec,
      });
    }
  }

  const rendered = await offline.startRendering();
  const extractStart = Math.max(
    0,
    Math.min(rendered.length - loopSamples, extractStartTarget)
  );

  // Extract exact loopSamples stereo slice so beat 1 begins cleanly at sample 0
  const sliced = offline.createBuffer(2, loopSamples, sr);
  const srcL = rendered.getChannelData(0);
  const srcR = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : srcL;
  sliced.getChannelData(0).set(srcL.subarray(extractStart, extractStart + loopSamples));
  sliced.getChannelData(1).set(srcR.subarray(extractStart, extractStart + loopSamples));
  return sliced;
}

/**
 * Render loop events offline into a downloadable .wav Blob.
 */
export async function renderLoopToWav({ loopData, pads, getPadBuffer, fxState = null, sampleRate = 44100, cycles = 1 }) {
  const audioBuffer = await renderLoopToAudioBuffer({
    loopData,
    pads,
    getPadBuffer,
    fxState,
    sampleRate,
    cycles,
  });
  return encodeAudioBufferToWavBlob(audioBuffer);
}

/**
 * Returns true if any pad DSP, trim, envelope, reverse, or send FX parameter deviates from neutral defaults.
 */
export function hasPadSoundEdits(pad) {
  if (!pad) return false;
  return (
    (pad.trimStart || 0) > 0.001 ||
    (pad.trimEnd ?? 1) < 0.999 ||
    (pad.attack || 0) > 0.0005 ||
    (pad.hold || 0) > 0.0005 ||
    (pad.decay ?? 1) < 0.998 ||
    Math.abs(pad.gain || 0) > 0.05 ||
    Math.abs(pad.pan || 0) > 0.01 ||
    Math.abs(pad.tune || 0) > 0.05 ||
    Math.abs(pad.filter || 0) > 0.02 ||
    (pad.drive || 0) > 0.015 ||
    (pad.crush || 0) > 0.015 ||
    (pad.reverb || 0) > 0.01 ||
    (pad.echo || 0) > 0.01 ||
    Boolean(pad.reverse)
  );
}

/**
 * Renders a single edited pad offline through the exact live Web Audio DSP chain
 * (trim, reverse, tune, attack/hold/decay, filter/res, drive, bitcrush, pan, gain,
 * studio reverb, and tempo-synced dub echo) into a zero-latency stereo AudioBuffer.
 */
export async function renderPadToAudioBuffer({ pad, buffer, bpm = 116, sampleRate = 44100 }) {
  if (!pad || !buffer) {
    throw new Error('No pad sound to render');
  }

  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? Math.round(sampleRate) : 44100;
  const effTune = Math.max(-24, Math.min(24, pad.tune || 0));
  const rate = Math.pow(2, effTune / 12);
  const trimStart = Math.max(0, Math.min(0.98, pad.trimStart || 0));
  const trimEnd = Math.max(trimStart + 0.01, Math.min(1, pad.trimEnd ?? 1));
  const rawDurSec = Math.max(0.012, (trimEnd - trimStart) * buffer.duration);
  const playDurSec = rawDurSec / rate;
  const envParams = computeEnvelopeParams(playDurSec, pad.attack, pad.hold, pad.decay);
  const dryDurSec = Math.min(playDurSec, envParams.totalDur + 0.008);

  const hasPadReverb = (pad.reverb || 0) > 0.01;
  const hasPadEcho = (pad.echo || 0) > 0.01;
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 116));
  const dottedEighth = Math.max(0.08, Math.min(1.5, (60 / safeBpm) * 0.75));
  const tailSec = Math.max(
    hasPadReverb ? 1.45 : 0,
    hasPadEcho ? Math.min(4.5, Math.max(2.0, dottedEighth * 6)) : 0
  );

  const hasPadDrive = (pad.drive || 0) > 0.015;
  let padLatencySamples = 0;
  if (hasPadDrive) {
    const { waveShaper2xSamples } = await measureWebAudioNodeLatencies(sr);
    padLatencySamples = waveShaper2xSamples;
  }
  const padLatencySec = padLatencySamples / sr;

  const totalDurSec = Math.min(30, Math.max(0.02, dryDurSec + tailSec + 0.015));
  const totalSamples = Math.max(64, Math.ceil(totalDurSec * sr) + padLatencySamples);
  const offline = new OfflineCtx(2, totalSamples, sr);

  const masterInput = offline.createGain();
  masterInput.gain.value = 1.0;
  masterInput.connect(offline.destination);

  let reverbInput = null;
  if (hasPadReverb) {
    reverbInput = offline.createGain();
    reverbInput.gain.value = 0.85;
    const convolver = offline.createConvolver();
    convolver.buffer = createReverbImpulse(offline);
    reverbInput.connect(convolver);
    convolver.connect(masterInput);
  }

  const echoBus = hasPadEcho ? createEchoBus(offline, masterInput, safeBpm) : null;
  const echoInput = echoBus ? echoBus.input : null;

  schedulePadVoice({
    ctx: offline,
    masterInput,
    reverbInput,
    echoInput,
    pad,
    buffer,
    startTime: 0,
    velocity: 1,
    driveLatencySec: padLatencySec,
  });

  const rendered = await offline.startRendering();
  const chL = rendered.getChannelData(0);
  const chR = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : chL;

  const startSample = Math.min(padLatencySamples, Math.max(0, rendered.length - 64));
  const availableLen = rendered.length - startSample;

  // Determine tight musical end sample (exact dry duration if no FX tail; auto-trim trailing silence if reverb/echo)
  const dryEndSample = Math.min(availableLen, Math.max(64, Math.round(dryDurSec * sr)));
  let finalLen = dryEndSample;

  if (tailSec > 0) {
    const silenceFloor = 0.0005; // ~ -66 dBFS
    let lastAudible = dryEndSample - 1;
    for (let i = availableLen - 1; i >= dryEndSample; i--) {
      const idx = startSample + i;
      if (Math.abs(chL[idx]) > silenceFloor || Math.abs(chR[idx]) > silenceFloor) {
        lastAudible = i;
        break;
      }
    }
    const fadeTail = Math.round(0.01 * sr);
    finalLen = Math.min(availableLen, Math.max(dryEndSample, lastAudible + fadeTail));
  }

  // Soft peak safeguard only if output exceeds 0.99 (prevents harsh 16-bit WAV clipping without altering normal hits)
  let peak = 0;
  for (let i = 0; i < finalLen; i++) {
    const idx = startSample + i;
    const aL = Math.abs(chL[idx]);
    const aR = Math.abs(chR[idx]);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
  }
  const scale = peak > 0.99 ? 0.99 / peak : 1;

  const out = offline.createBuffer(2, finalLen, sr);
  const outL = out.getChannelData(0);
  const outR = out.getChannelData(1);
  if (scale === 1) {
    outL.set(chL.subarray(startSample, startSample + finalLen));
    outR.set(chR.subarray(startSample, startSample + finalLen));
  } else {
    for (let i = 0; i < finalLen; i++) {
      const idx = startSample + i;
      outL[i] = chL[idx] * scale;
      outR[i] = chR[idx] * scale;
    }
  }

  // Gentle 6ms end fade when FX tail was trimmed so there is never a truncation click
  if (tailSec > 0 && finalLen > dryEndSample) {
    const fadeLen = Math.min(Math.round(0.006 * sr), finalLen - dryEndSample);
    for (let i = 0; i < fadeLen; i++) {
      const g = 1 - (i + 1) / (fadeLen + 1);
      const idx = finalLen - fadeLen + i;
      outL[idx] *= g;
      outR[idx] *= g;
    }
  }

  return out;
}

/**
 * Trigger clean .wav file download (iPadOS Safari + desktop compatible).
 */
export function downloadWavBlob(blob, filename = 'quick-drum-loop.wav') {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Keep URL alive long enough for iPadOS Safari download manager
  window.setTimeout(() => URL.revokeObjectURL(url), 15000);
}
