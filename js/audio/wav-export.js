/**
 * Quick Drum — Offline Seamless Loop .WAV Renderer & Encoder
 * Uses OfflineAudioContext with the exact same DSP chain as live playback.
 * Renders 2 full loop cycles and extracts Cycle 2 so cymbal/reverb tails wrap seamlessly!
 */

import { createEchoBus, schedulePadVoice } from './engine.js';
import { attachOfflineMasterFx } from './master-fx.js';
import { createReverbImpulse } from './synth-drums.js';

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
 * Render loop events offline into a downloadable .wav Blob.
 */
export async function renderLoopToWav({ loopData, pads, getPadBuffer, fxState = null, sampleRate = 44100 }) {
  if (!loopData || !loopData.duration || !loopData.events.length) {
    throw new Error('No loop to export');
  }

  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const loopDur = loopData.duration;
  const loopSamples = Math.max(1, Math.round(loopDur * sampleRate));
  // Render 2 full cycles + tiny safety pad, then extract Cycle 2 for seamless tail wraparound
  const totalSamples = loopSamples * 2 + Math.round(sampleRate * 0.05);

  const offline = new OfflineCtx(2, totalSamples, sampleRate);

  const limiter = offline.createDynamicsCompressor();
  limiter.threshold.value = -2.0;
  limiter.knee.value = 6.0;
  limiter.ratio.value = 12.0;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.085;

  const masterInput = offline.createGain();
  masterInput.gain.value = 0.92;
  attachOfflineMasterFx(offline, masterInput, limiter, fxState, loopData.bpm || 116);
  limiter.connect(offline.destination);

  const reverbInput = offline.createGain();
  reverbInput.gain.value = 0.85;
  const convolver = offline.createConvolver();
  convolver.buffer = createReverbImpulse(offline);
  reverbInput.connect(convolver);
  convolver.connect(masterInput);

  const echoBus = createEchoBus(offline, masterInput, loopData.bpm || 116);

  // Clone buffers into OfflineAudioContext-compatible AudioBuffers if sample rates differ
  const bufferMap = new Map();
  for (let i = 0; i < pads.length; i++) {
    const srcBuf = getPadBuffer(i);
    if (!srcBuf) continue;
    bufferMap.set(i, srcBuf);
  }

  const chokeRegistry = new Map();

  // Schedule Cycle 0 (seeds cymbal/reverb tails) and Cycle 1 (captured seamlessly)
  for (let cycle = 0; cycle < 2; cycle++) {
    const baseTime = cycle * loopDur;
    for (const ev of loopData.events) {
      const pad = pads[ev.padIndex];
      const buf = bufferMap.get(ev.padIndex);
      if (!pad || !buf) continue;

      schedulePadVoice({
        ctx: offline,
        masterInput,
        reverbInput,
        echoInput: echoBus.input,
        pad,
        buffer: buf,
        startTime: baseTime + ev.time,
        velocity: ev.velocity,
        chokeRegistry,
      });
    }
  }

  const rendered = await offline.startRendering();
  const wavArrayBuffer = encodeWav16(rendered, loopSamples, loopSamples);
  return new Blob([wavArrayBuffer], { type: 'audio/wav' });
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
