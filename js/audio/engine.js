/**
 * Quick Drum — Web Audio Engine
 * Shared DSP voice scheduling used for both zero-latency live performance
 * and bit-identical OfflineAudioContext WAV export.
 */

import { cloneMasterFx, createDefaultMasterFx, MasterFxRack } from './master-fx.js';
import { createReverbImpulse, renderBuiltinSound } from './synth-drums.js';

const reversedCache = new WeakMap();
const driveCurveCache = new Map();
const crushCurveCache = new Map();

function getReversedBuffer(ctx, buffer) {
  if (reversedCache.has(buffer)) return reversedCache.get(buffer);
  const rev = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = rev.getChannelData(ch);
    const last = src.length - 1;
    for (let i = 0; i < src.length; i++) {
      dst[i] = src[last - i];
    }
  }
  reversedCache.set(buffer, rev);
  return rev;
}

function getDriveCurve(amount) {
  const key = Math.round(amount * 50);
  if (driveCurveCache.has(key)) return driveCurveCache.get(key);
  const n = 2048;
  const curve = new Float32Array(n);
  const k = 1 + amount * 14;
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * k) / norm;
  }
  driveCurveCache.set(key, curve);
  return curve;
}

function getCrushCurve(amount) {
  const key = Math.round(amount * 40);
  if (crushCurveCache.has(key)) return crushCurveCache.get(key);
  const n = 2048;
  const curve = new Float32Array(n);
  // Map 0..1 -> 12-bit down to 3.5-bit MPC/SP-1200 crunch
  const bits = 12 - amount * 8.5;
  const steps = Math.max(4, Math.pow(2, bits) * 0.5);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  crushCurveCache.set(key, curve);
  return curve;
}

export function dbToGain(db) {
  return Math.pow(10, db / 20);
}

/**
 * Computes continuous, jump-free amplitude envelope timing parameters from
 * attack, hold, and normalized decay (0..1, where 1.0 = FULL natural length).
 * Shared identically by Web Audio DSP and the Waveform Envelope visualizer.
 */
export function computeEnvelopeParams(playDurSec, attack = 0, hold = 0, decayNorm = 1) {
  const dur = Math.max(0.012, playDurSec);
  const d = Math.max(0, Math.min(1, decayNorm ?? 1));
  const atk = Math.min(Math.max(0, attack || 0), dur * 0.9);
  const hld = Math.min(Math.max(0, hold || 0), Math.max(0, dur - atk));
  const rem = Math.max(0.006, dur - atk - hld);

  const minRem = Math.min(rem, 0.018);
  const activeRem = minRem + (rem - minRem) * Math.pow(d, 1.35);
  const rawFlat = activeRem * Math.pow(d, 2.4);
  const minTail = Math.min(activeRem, 0.005);
  const flatDur = Math.max(0, Math.min(rawFlat, activeRem - minTail));

  const fadeStart = atk + hld + flatDur;
  const totalDur = Math.max(fadeStart + 0.003, atk + hld + activeRem);
  const power = 1.0 + 1.6 * Math.pow(1 - d, 1.15);

  return {
    atk,
    holdEnd: atk + hld,
    fadeStart,
    totalDur: Math.min(dur, totalDur),
    power,
  };
}

/**
 * Evaluates normalized envelope amplitude [0..1] at time tSec.
 */
export function evaluateEnvelopeAt(tSec, env) {
  if (tSec < 0) return 0;
  if (env.atk > 0.0005 && tSec < env.atk) {
    return tSec / env.atk;
  }
  if (tSec <= env.fadeStart) {
    return 1;
  }
  if (tSec < env.totalDur) {
    const u = (tSec - env.fadeStart) / Math.max(0.0001, env.totalDur - env.fadeStart);
    return Math.pow(Math.max(0, 1 - u), env.power);
  }
  return 0;
}

/**
 * Pure voice scheduler — works on both live AudioContext and OfflineAudioContext.
 * Returns a handle allowing Gate release or Choke cutoff.
 */
export function schedulePadVoice({
  ctx,
  masterInput,
  reverbInput,
  echoInput = null,
  pad,
  buffer,
  startTime,
  velocity = 1,
  chokeRegistry = null,
  holdDuration = null,
}) {
  if (!buffer || !pad) return null;

  const when = Math.max(startTime, ctx.currentTime);
  const playBuf = pad.reverse ? getReversedBuffer(ctx, buffer) : buffer;

  // Choke any active voices in the same mute group (e.g., Closed HH chokes Open HH)
  if (pad.choke && chokeRegistry) {
    const activeList = chokeRegistry.get(pad.choke);
    if (activeList && activeList.length) {
      for (const v of activeList) {
        v.chokeAt(when);
      }
      activeList.length = 0;
    }
  }

  const rate = Math.pow(2, (pad.tune || 0) / 12);
  const trimStart = Math.max(0, Math.min(0.98, pad.trimStart || 0));
  const trimEnd = Math.max(trimStart + 0.01, Math.min(1, pad.trimEnd ?? 1));
  const offsetSec = trimStart * playBuf.duration;
  const rawDurSec = Math.max(0.012, (trimEnd - trimStart) * playBuf.duration);
  const playDurSec = rawDurSec / rate;

  const source = ctx.createBufferSource();
  source.buffer = playBuf;
  source.playbackRate.setValueAtTime(rate, when);

  let tailNode = source;

  // 1. Lo-Fi Bitcrush (MPC 12-bit -> gritty 4-bit)
  if ((pad.crush || 0) > 0.015) {
    const crusher = ctx.createWaveShaper();
    crusher.curve = getCrushCurve(pad.crush);
    crusher.oversample = 'none';
    tailNode.connect(crusher);
    tailNode = crusher;

    // Classic sampler anti-aliasing warmth roll-off proportional to crush
    const lofiLp = ctx.createBiquadFilter();
    lofiLp.type = 'lowpass';
    lofiLp.frequency.setValueAtTime(16000 * Math.pow(0.16, pad.crush), when);
    lofiLp.Q.setValueAtTime(0.9, when);
    tailNode.connect(lofiLp);
    tailNode = lofiLp;
  }

  // 2. Warm Analog Drive / Saturation
  if ((pad.drive || 0) > 0.015) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = getDriveCurve(pad.drive);
    shaper.oversample = '2x';
    tailNode.connect(shaper);
    tailNode = shaper;
  }

  // 3. Bipolar DJ/MPC Filter (left = LP, center = bypass, right = HP)
  const filtVal = pad.filter || 0;
  if (Math.abs(filtVal) > 0.02) {
    const filter = ctx.createBiquadFilter();
    const q = 0.7 + (pad.resonance || 0) * 11.5;
    filter.Q.setValueAtTime(q, when);
    if (filtVal < 0) {
      filter.type = 'lowpass';
      const norm = 1 + filtVal; // 0 (darkest) -> 1 (open)
      const freq = 120 * Math.pow(18000 / 120, Math.max(0, norm));
      filter.frequency.setValueAtTime(freq, when);
    } else {
      filter.type = 'highpass';
      const freq = 35 * Math.pow(7500 / 35, Math.min(1, filtVal));
      filter.frequency.setValueAtTime(freq, when);
    }
    tailNode.connect(filter);
    tailNode = filter;
  }

  // 4. Smooth Continuous Amplitude Envelope (Attack, Hold, Decay)
  const envGain = ctx.createGain();
  const velGain = Math.max(0.08, Math.min(1.25, velocity)) * dbToGain(pad.gain || 0);
  const envParams = computeEnvelopeParams(playDurSec, pad.attack, pad.hold, pad.decay);
  const envDur = Math.max(0.004, envParams.totalDur);
  const numPts = Math.min(512, Math.max(128, Math.ceil(envDur * 400)));
  const curve = new Float32Array(numPts);

  for (let i = 0; i < numPts; i++) {
    const t = (i / (numPts - 1)) * envDur;
    curve[i] = velGain * evaluateEnvelopeAt(t, envParams);
  }
  if (envParams.atk <= 0.0005) curve[0] = velGain;
  curve[numPts - 1] = 0;

  envGain.gain.setValueCurveAtTime(curve, when, envDur);

  const effectiveStopSec = Math.min(playDurSec, envDur + 0.008);

  tailNode.connect(envGain);
  tailNode = envGain;

  // 5. Choke / Gate Release Gain stage
  const gateGain = ctx.createGain();
  gateGain.gain.setValueAtTime(1, when);
  tailNode.connect(gateGain);
  tailNode = gateGain;

  // 6. Stereo Pan
  if (typeof ctx.createStereoPanner === 'function' && Math.abs(pad.pan || 0) > 0.01) {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pad.pan)), when);
    tailNode.connect(panner);
    tailNode = panner;
  }

  // Output to master
  tailNode.connect(masterInput);

  // 7. Studio Room Reverb Send
  if ((pad.reverb || 0) > 0.01 && reverbInput) {
    const sendGain = ctx.createGain();
    sendGain.gain.setValueAtTime(pad.reverb * 0.72, when);
    tailNode.connect(sendGain);
    sendGain.connect(reverbInput);
  }

  // 8. Tempo-Synced Warm Dub Echo Send
  if ((pad.echo || 0) > 0.01 && echoInput) {
    const echoSend = ctx.createGain();
    echoSend.gain.setValueAtTime(pad.echo * 0.65, when);
    tailNode.connect(echoSend);
    echoSend.connect(echoInput);
  }

  source.start(when, offsetSec, Math.min(rawDurSec, effectiveStopSec * rate + 0.02));

  let choked = false;
  let releasedAt = Infinity;
  const handle = {
    source,
    chokeAt(t) {
      const cutTime = Math.max(t, ctx.currentTime);
      if (choked || cutTime >= releasedAt) return;
      choked = true;
      releasedAt = cutTime;
      try {
        gateGain.gain.cancelScheduledValues(cutTime);
        gateGain.gain.setValueAtTime(Math.max(0.0001, gateGain.gain.value || 1), cutTime);
        gateGain.gain.linearRampToValueAtTime(0, cutTime + 0.009);
        source.stop(cutTime + 0.012);
      } catch (_) {
        // Ignore already-stopped source
      }
    },
    releaseAt(t) {
      if (!pad.gate || choked) return;
      const relTime = Math.max(t, ctx.currentTime);
      if (relTime >= releasedAt) return;
      releasedAt = relTime;
      const relDur = 0.035;
      try {
        gateGain.gain.cancelScheduledValues(relTime);
        gateGain.gain.setValueAtTime(Math.max(0.0001, gateGain.gain.value || 1), relTime);
        gateGain.gain.exponentialRampToValueAtTime(0.0001, relTime + relDur);
        gateGain.gain.linearRampToValueAtTime(0, relTime + relDur + 0.004);
        source.stop(relTime + relDur + 0.008);
      } catch (_) {
        // Ignore already-stopped source
      }
    },
  };

  if (pad.choke && chokeRegistry) {
    if (!chokeRegistry.has(pad.choke)) chokeRegistry.set(pad.choke, []);
    chokeRegistry.get(pad.choke).push(handle);
    source.onended = () => {
      const arr = chokeRegistry.get(pad.choke);
      if (arr) {
        const idx = arr.indexOf(handle);
        if (idx !== -1) arr.splice(idx, 1);
      }
    };
  }

  if (pad.gate && typeof holdDuration === 'number' && holdDuration > 0) {
    handle.releaseAt(when + holdDuration);
  }

  return handle;
}

/**
 * Shared warm tempo-synced dub echo bus (dotted eighth note with damped feedback).
 */
export function createEchoBus(ctx, masterInput, bpm = 116) {
  const input = ctx.createGain();
  input.gain.value = 1.0;

  const delay = ctx.createDelay(2.0);
  const dottedEighth = Math.max(0.08, Math.min(1.5, (60 / bpm) * 0.75));
  delay.delayTime.value = dottedEighth;

  const toneLp = ctx.createBiquadFilter();
  toneLp.type = 'lowpass';
  toneLp.frequency.value = 2800;

  const toneHp = ctx.createBiquadFilter();
  toneHp.type = 'highpass';
  toneHp.frequency.value = 240;

  const feedback = ctx.createGain();
  feedback.gain.value = 0.42;

  const wetOut = ctx.createGain();
  wetOut.gain.value = 0.8;

  input.connect(delay);
  delay.connect(toneLp);
  toneLp.connect(toneHp);
  toneHp.connect(feedback);
  feedback.connect(delay);
  toneHp.connect(wetOut);
  wetOut.connect(masterInput);

  return { input, delay };
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.masterInput = null;
    this.masterFx = null;
    this.masterFxState = createDefaultMasterFx();
    this.reverbInput = null;
    this.echoInput = null;
    this.echoDelayNode = null;
    this.limiter = null;
    this.bpm = 116;
    this.builtinBuffers = new Map();
    this.chokeRegistry = new Map();
    this.activePadVoices = new Map();
    this._unlocked = false;
  }

  ensureContext() {
    if (this.ctx) return this.ctx;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx({ latencyHint: 'interactive' });

    // Master Peak Limiter so dense overdubs & hot FX remain punchy & clip-free
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2.0;
    this.limiter.knee.value = 6.0;
    this.limiter.ratio.value = 12.0;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.085;
    this.limiter.connect(this.ctx.destination);

    // 4-Stage Studio Master FX Bus Rack (4-Band EQ -> Compressor -> Tape -> Hi-Fi Reverb)
    this.masterFx = new MasterFxRack(this.ctx);
    this.masterFx.applyState(this.masterFxState, true);
    this.masterFx.output.connect(this.limiter);

    this.masterInput = this.ctx.createGain();
    this.masterInput.gain.value = 0.92;
    this.masterInput.connect(this.masterFx.input);

    // Shared Studio Room Reverb Send Bus
    this.reverbInput = this.ctx.createGain();
    this.reverbInput.gain.value = 0.85;
    const convolver = this.ctx.createConvolver();
    convolver.buffer = createReverbImpulse(this.ctx);
    this.reverbInput.connect(convolver);
    convolver.connect(this.masterInput);

    // Shared Tempo-Synced Dub Echo Bus
    const echoBus = createEchoBus(this.ctx, this.masterInput, this.bpm);
    this.echoInput = echoBus.input;
    this.echoDelayNode = echoBus.delay;

    return this.ctx;
  }

  setMasterFx(nextState, immediate = false) {
    this.masterFxState = cloneMasterFx(nextState);
    if (this.masterFx) {
      this.masterFx.applyState(this.masterFxState, immediate);
    }
  }

  getCompressorReduction() {
    return this.masterFx ? this.masterFx.getCompressorReduction() : 0;
  }

  setBpm(bpm) {
    this.bpm = bpm;
    if (this.echoDelayNode && this.ctx) {
      const dottedEighth = Math.max(0.08, Math.min(1.5, (60 / bpm) * 0.75));
      this.echoDelayNode.delayTime.setTargetAtTime(dottedEighth, this.ctx.currentTime, 0.04);
    }
  }

  async unlock() {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch (_) {
        // Will resume on next gesture
      }
    }
    if (!this._unlocked && ctx.state === 'running') {
      // Short silent buffer reliably activates iPadOS Safari audio hardware
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
      this._unlocked = true;
    }
    return ctx;
  }

  get currentTime() {
    return this.ensureContext().currentTime;
  }

  getBuiltinBuffer(soundId) {
    if (!soundId) return null;
    const ctx = this.ensureContext();
    if (!this.builtinBuffers.has(soundId)) {
      const rendered = renderBuiltinSound(ctx, soundId);
      if (rendered) this.builtinBuffers.set(soundId, rendered);
    }
    return this.builtinBuffers.get(soundId) || null;
  }

  async decodeAudioData(arrayBuffer) {
    const ctx = this.ensureContext();
    // Clone buffer because decodeAudioData detaches the original ArrayBuffer
    const copy = arrayBuffer.slice(0);
    return new Promise((resolve, reject) => {
      const result = ctx.decodeAudioData(copy, resolve, reject);
      if (result && typeof result.then === 'function') {
        result.then(resolve, reject);
      }
    });
  }

  triggerPad(pad, buffer, time = null, velocity = 1, options = {}) {
    const { fromLooper = false, holdDuration = null } = options || {};
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const when = time !== null ? time : ctx.currentTime;
    const handle = schedulePadVoice({
      ctx,
      masterInput: this.masterInput,
      reverbInput: this.reverbInput,
      echoInput: this.echoInput,
      pad,
      buffer,
      startTime: when,
      velocity,
      chokeRegistry: this.chokeRegistry,
      holdDuration,
    });

    if (handle && !fromLooper) {
      if (!this.activePadVoices.has(pad.index)) {
        this.activePadVoices.set(pad.index, []);
      }
      const list = this.activePadVoices.get(pad.index);
      list.push(handle);
      // Trim list length gently
      if (list.length > 8) list.shift();

      const prevOnEnded = handle.source.onended;
      handle.source.onended = (ev) => {
        if (typeof prevOnEnded === 'function') prevOnEnded.call(handle.source, ev);
        const active = this.activePadVoices.get(pad.index);
        if (active) {
          const idx = active.indexOf(handle);
          if (idx !== -1) active.splice(idx, 1);
        }
      };
    }
    return handle;
  }

  releasePad(padIndex) {
    const list = this.activePadVoices.get(padIndex);
    if (!list || !list.length || !this.ctx) return;
    const now = this.ctx.currentTime;
    for (const h of list) {
      h.releaseAt(now);
    }
    list.length = 0;
  }

  /**
   * Crisp wooden/hardware metronome click — bypasses Master FX and WAV export.
   */
  scheduleMetronomeClick(time, isDownbeat) {
    const ctx = this.ensureContext();
    const when = Math.max(time, ctx.currentTime);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const freq = isDownbeat ? 1480 : 960;
    osc.frequency.setValueAtTime(freq, when);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.65, when + 0.018);

    const peak = isDownbeat ? 0.34 : 0.2;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(peak, when + 0.0012);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.024);
    gain.gain.linearRampToValueAtTime(0, when + 0.028);

    osc.connect(gain);
    gain.connect(this.limiter);
    osc.start(when);
    osc.stop(when + 0.032);
  }
}
