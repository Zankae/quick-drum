/**
 * Quick Drum — Hardware Groovebox Beat Sequencer State & Compiler
 *
 * Pure state, pattern manipulation, MPC swing math, micro-timing nudge,
 * ratchet/roll subdivision, lossless multi-hit subHits, per-step parameter locks
 * (VEL, NUDGE, ROLL, PITCH, PROB, FILT), compact preset serialization,
 * and high-fidelity bi-directional conversion with the real-time Looper.
 */

export const MAX_BARS = 4;
export const STEPS_PER_BAR = 16;
export const MAX_STEPS = MAX_BARS * STEPS_PER_BAR; // 64
export const MAX_NUDGE = 0.75; // ±75% of a 16th step for expressive micro-timing & collision-free freeform import
export const PATTERN_SLOTS = ['A', 'B', 'C', 'D'];
export const ROLL_OPTIONS = [1, 2, 3, 4, 6];

// Display pads in ascending MPC number order: Pad 1..3 (bottom row idx 6,7,8),
// Pad 4..6 (mid row idx 3,4,5), Pad 7..9 (top row idx 0,1,2)
export const SEQ_PAD_ORDER = [6, 7, 8, 3, 4, 5, 0, 1, 2];

function clamp(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function roundTo(v, decimals = 4) {
  const factor = Math.pow(10, decimals);
  return Math.round(v * factor) / factor;
}

function normalizeRoll(val) {
  const n = Math.round(Number(val) || 1);
  if (ROLL_OPTIONS.includes(n)) return n;
  if (n >= 5) return 6;
  if (n >= 4) return 4;
  if (n >= 3) return 3;
  if (n >= 2) return 2;
  return 1;
}

function normalizeSubHits(subHits) {
  if (!Array.isArray(subHits) || subHits.length < 2) return null;
  const cleaned = subHits
    .slice(0, 8)
    .map((sh) => {
      if (Array.isArray(sh)) {
        return {
          dt: roundTo(clamp(sh[0] ?? 0, -MAX_NUDGE, 2.0, 0), 4),
          velRatio: roundTo(clamp(sh[1] ?? 1, 0.1, 1.25, 1), 3),
        };
      }
      return {
        dt: roundTo(clamp(sh?.dt ?? 0, -MAX_NUDGE, 2.0, 0), 4),
        velRatio: roundTo(clamp(sh?.velRatio ?? sh?.vr ?? 1, 0.1, 1.25, 1), 3),
      };
    })
    .sort((a, b) => a.dt - b.dt);
  return cleaned.length >= 2 ? cleaned : null;
}

export function createDefaultStep(overrides = {}) {
  const step = {
    active: true,
    vel: roundTo(clamp(overrides.vel ?? 0.86, 0.1, 1.0, 0.86), 3),
    nudge: roundTo(clamp(overrides.nudge ?? 0, -MAX_NUDGE, MAX_NUDGE, 0), 4),
    roll: normalizeRoll(overrides.roll ?? 1),
    pitch: Math.round(clamp(overrides.pitch ?? 0, -12, 12, 0)),
    prob: roundTo(clamp(overrides.prob ?? 1, 0.1, 1.0, 1), 3),
    filter: roundTo(clamp(overrides.filter ?? 0, -1, 1, 0), 3),
  };
  const subHits = normalizeSubHits(overrides.subHits);
  if (subHits) {
    step.subHits = subHits;
  }
  return step;
}

export function cloneStep(step) {
  if (!step || step.active === false) return null;
  return createDefaultStep(step);
}

export function createEmptyPattern(id = 'A', bars = 1) {
  const validBars = bars === 2 || bars === 4 ? bars : 1;
  return {
    id,
    bars: validBars,
    swing: 50, // 50 (straight) .. 75 (heavy MPC swing)
    tracks: Array.from({ length: 9 }, () => ({
      steps: Array.from({ length: MAX_STEPS }, () => null),
    })),
  };
}

export function clonePattern(pat, fallbackId = 'A') {
  const base = createEmptyPattern(pat?.id || fallbackId, pat?.bars || 1);
  if (!pat || typeof pat !== 'object') return base;
  base.swing = Math.round(clamp(pat.swing ?? 50, 50, 75, 50) * 100) / 100;

  if (Array.isArray(pat.tracks)) {
    for (let t = 0; t < 9; t++) {
      const srcTrack = pat.tracks[t];
      if (!srcTrack || !Array.isArray(srcTrack.steps)) continue;
      for (let s = 0; s < MAX_STEPS; s++) {
        const rawStep = srcTrack.steps[s];
        if (rawStep && rawStep.active !== false) {
          base.tracks[t].steps[s] = cloneStep(rawStep);
        }
      }
    }
  } else if (pat.tracks && typeof pat.tracks === 'object') {
    // Compact sparse preset format: tracks: { "6": { "0": { vel, nudge, ... } } }
    for (const [trackKey, stepMap] of Object.entries(pat.tracks)) {
      const t = Number(trackKey);
      if (!Number.isInteger(t) || t < 0 || t >= 9 || !stepMap || typeof stepMap !== 'object') {
        continue;
      }
      for (const [stepKey, rawStep] of Object.entries(stepMap)) {
        const s = Number(stepKey);
        if (!Number.isInteger(s) || s < 0 || s >= MAX_STEPS || !rawStep) continue;
        if (rawStep.active === false) continue;
        base.tracks[t].steps[s] = cloneStep(rawStep);
      }
    }
  }

  return base;
}

export function createDefaultSequencerState() {
  const patterns = {};
  for (const slot of PATTERN_SLOTS) {
    patterns[slot] = createEmptyPattern(slot, 1);
  }
  return {
    activeSlot: 'A',
    patterns,
    muted: Array.from({ length: 9 }, () => false),
    soloed: Array.from({ length: 9 }, () => false),
  };
}

function hydrateMixFlags(arr) {
  const flags = Array.from({ length: 9 }, () => false);
  if (!Array.isArray(arr)) return flags;
  if (arr.some((v) => typeof v === 'number')) {
    for (const idx of arr) {
      if (Number.isInteger(idx) && idx >= 0 && idx < 9) flags[idx] = true;
    }
    return flags;
  }
  for (let i = 0; i < 9; i++) {
    flags[i] = Boolean(arr[i]);
  }
  return flags;
}

export function cloneSequencerState(src) {
  const def = createDefaultSequencerState();
  if (!src || typeof src !== 'object') return def;

  const activeSlot = PATTERN_SLOTS.includes(src.activeSlot) ? src.activeSlot : 'A';
  const patterns = {};
  for (const slot of PATTERN_SLOTS) {
    patterns[slot] = clonePattern(src.patterns?.[slot], slot);
  }

  const muted = hydrateMixFlags(src.muted);
  const soloed = hydrateMixFlags(src.soloed);

  return {
    activeSlot,
    patterns,
    muted,
    soloed,
  };
}

/**
 * Compact, lossless serialization of sequencer state for presets & GitHub manifest storage.
 * Hydrates identically via cloneSequencerState().
 */
export function serializeSequencerState(src) {
  const full = cloneSequencerState(src);
  const patterns = {};

  for (const slot of PATTERN_SLOTS) {
    const pat = full.patterns[slot];
    const totalSteps = (pat.bars || 1) * STEPS_PER_BAR;
    const sparseTracks = {};
    let hasSteps = false;

    for (let t = 0; t < 9; t++) {
      const steps = pat.tracks[t]?.steps;
      if (!steps) continue;
      const trackMap = {};
      let trackHasAny = false;
      for (let s = 0; s < totalSteps; s++) {
        const st = steps[s];
        if (!st || !st.active) continue;
        const compactStep = { vel: roundTo(st.vel ?? 0.86, 3) };
        if (Math.abs(st.nudge || 0) >= 0.001) compactStep.nudge = roundTo(st.nudge, 4);
        if ((st.roll || 1) !== 1) compactStep.roll = normalizeRoll(st.roll);
        if (Math.round(st.pitch || 0) !== 0) compactStep.pitch = Math.round(st.pitch);
        if ((st.prob ?? 1) < 0.999) compactStep.prob = roundTo(st.prob, 3);
        if (Math.abs(st.filter || 0) >= 0.005) compactStep.filter = roundTo(st.filter, 3);
        if (Array.isArray(st.subHits) && st.subHits.length > 1) {
          compactStep.subHits = st.subHits.map((sh) => [
            roundTo(sh.dt ?? 0, 4),
            roundTo(sh.velRatio ?? 1, 3),
          ]);
        }
        trackMap[String(s)] = compactStep;
        trackHasAny = true;
        hasSteps = true;
      }
      if (trackHasAny) {
        sparseTracks[String(t)] = trackMap;
      }
    }

    if (hasSteps || pat.bars !== 1 || Math.abs((pat.swing ?? 50) - 50) >= 0.01) {
      const entry = {
        bars: pat.bars,
        swing: pat.swing,
      };
      if (hasSteps) entry.tracks = sparseTracks;
      patterns[slot] = entry;
    }
  }

  const mutedIndices = [];
  const soloedIndices = [];
  for (let i = 0; i < 9; i++) {
    if (full.muted[i]) mutedIndices.push(i);
    if (full.soloed[i]) soloedIndices.push(i);
  }

  const out = {
    activeSlot: full.activeSlot,
    patterns,
  };
  if (mutedIndices.length) out.muted = mutedIndices;
  if (soloedIndices.length) out.soloed = soloedIndices;
  return out;
}

export function getActivePattern(state) {
  return state.patterns[state.activeSlot] || state.patterns.A;
}

export function patternHasSteps(pattern) {
  if (!pattern || !Array.isArray(pattern.tracks)) return false;
  const totalSteps = (pattern.bars || 1) * STEPS_PER_BAR;
  for (let t = 0; t < pattern.tracks.length; t++) {
    const steps = pattern.tracks[t]?.steps;
    if (!steps) continue;
    for (let s = 0; s < totalSteps; s++) {
      if (steps[s] && steps[s].active) return true;
    }
  }
  return false;
}

export function sequencerHasAnySteps(state) {
  if (!state || !state.patterns) return false;
  return PATTERN_SLOTS.some((slot) => patternHasSteps(state.patterns[slot]));
}

/**
 * Changes bar length (1, 2, or 4 bars). When expanding, duplicates existing bar(s)
 * into any empty new bars so the groove immediately stays full while you add variations!
 */
export function setPatternBars(pattern, nextBars) {
  const target = nextBars === 2 || nextBars === 4 ? nextBars : 1;
  const prev = pattern.bars || 1;
  if (target === prev) return;

  if (target > prev) {
    const prevLen = prev * STEPS_PER_BAR;
    const nextLen = target * STEPS_PER_BAR;
    for (let t = 0; t < 9; t++) {
      const steps = pattern.tracks[t].steps;
      let targetHasAny = false;
      for (let s = prevLen; s < nextLen; s++) {
        if (steps[s] && steps[s].active) {
          targetHasAny = true;
          break;
        }
      }
      if (!targetHasAny) {
        for (let s = prevLen; s < nextLen; s++) {
          steps[s] = cloneStep(steps[s % prevLen]);
        }
      }
    }
  }

  pattern.bars = target;
}

export function copyPatternToSlot(state, fromSlot, toSlot) {
  if (!PATTERN_SLOTS.includes(fromSlot) || !PATTERN_SLOTS.includes(toSlot)) return;
  if (fromSlot === toSlot) return;
  const copied = clonePattern(state.patterns[fromSlot], toSlot);
  copied.id = toSlot;
  state.patterns[toSlot] = copied;
}

export function swapSequencerPads(state, idxA, idxB) {
  if (!state || idxA === idxB || idxA < 0 || idxA >= 9 || idxB < 0 || idxB >= 9) return;
  for (const slot of PATTERN_SLOTS) {
    const pat = state.patterns?.[slot];
    if (!pat || !Array.isArray(pat.tracks)) continue;
    const tmp = pat.tracks[idxA];
    pat.tracks[idxA] = pat.tracks[idxB];
    pat.tracks[idxB] = tmp;
  }
  if (Array.isArray(state.muted)) {
    const tmpM = state.muted[idxA];
    state.muted[idxA] = state.muted[idxB];
    state.muted[idxB] = tmpM;
  }
  if (Array.isArray(state.soloed)) {
    const tmpS = state.soloed[idxA];
    state.soloed[idxA] = state.soloed[idxB];
    state.soloed[idxB] = tmpS;
  }
}

export function clearTrack(pattern, padIndex) {
  const track = pattern?.tracks?.[padIndex];
  if (!track) return;
  const totalSteps = (pattern.bars || 1) * STEPS_PER_BAR;
  for (let s = 0; s < totalSteps; s++) {
    track.steps[s] = null;
  }
}

/**
 * Completely initializes a pad's sequencer presence across all pattern slots (A/B/C/D)
 * and all 64 steps, and resets its Mute/Solo state (used when resampling a beat onto a pad).
 */
export function resetSequencerPad(state, padIndex) {
  if (!state || padIndex < 0 || padIndex >= 9) return;
  for (const slot of PATTERN_SLOTS) {
    const track = state.patterns?.[slot]?.tracks?.[padIndex];
    if (!track || !Array.isArray(track.steps)) continue;
    for (let s = 0; s < MAX_STEPS; s++) {
      track.steps[s] = null;
    }
  }
  if (Array.isArray(state.muted)) state.muted[padIndex] = false;
  if (Array.isArray(state.soloed)) state.soloed[padIndex] = false;
}

export function clearPattern(pattern) {
  if (!pattern) return;
  for (let t = 0; t < 9; t++) {
    for (let s = 0; s < MAX_STEPS; s++) {
      pattern.tracks[t].steps[s] = null;
    }
  }
}

/**
 * Rotates a track's steps left (-1) or right (+1) across the active bar span.
 */
export function shiftTrackSteps(pattern, padIndex, dir = 1) {
  const track = pattern?.tracks?.[padIndex];
  if (!track) return;
  const totalSteps = (pattern.bars || 1) * STEPS_PER_BAR;
  const slice = track.steps.slice(0, totalSteps);
  for (let s = 0; s < totalSteps; s++) {
    const srcIdx = ((s - dir) % totalSteps + totalSteps) % totalSteps;
    track.steps[s] = cloneStep(slice[srcIdx]);
  }
}

/**
 * Quick-fills a track every `interval` steps (e.g. 4 = quarter notes, 2 = eighth notes).
 * If all target steps are already active, clears those interval steps cleanly.
 */
export function quickFillTrack(pattern, padIndex, interval = 4, { startStep = 0, spanSteps = null } = {}) {
  const track = pattern?.tracks?.[padIndex];
  if (!track) return;
  const totalSteps = (pattern.bars || 1) * STEPS_PER_BAR;
  const endStep = spanSteps ? Math.min(totalSteps, startStep + spanSteps) : totalSteps;

  let allFilled = true;
  for (let s = startStep; s < endStep; s += interval) {
    if (!track.steps[s] || !track.steps[s].active) {
      allFilled = false;
      break;
    }
  }

  for (let s = startStep; s < endStep; s += interval) {
    if (allFilled) {
      track.steps[s] = null;
    } else if (!track.steps[s] || !track.steps[s].active) {
      const isDownbeat = s % 4 === 0;
      track.steps[s] = createDefaultStep({
        vel: isDownbeat ? 0.92 : 0.74,
      });
    }
  }
}

/**
 * Adds organic human drummer micro-timing & velocity variation to active steps
 * without losing the groove's downbeat punch.
 */
export function humanizePattern(pattern) {
  if (!pattern) return;
  const totalSteps = (pattern.bars || 1) * STEPS_PER_BAR;
  for (let t = 0; t < 9; t++) {
    const steps = pattern.tracks[t].steps;
    for (let s = 0; s < totalSteps; s++) {
      const st = steps[s];
      if (!st || !st.active) continue;
      const isBeatOne = s % 16 === 0;
      const velJitter = (Math.random() * 2 - 1) * (isBeatOne ? 0.04 : 0.09);
      const nudgeJitter = (Math.random() * 2 - 1) * (isBeatOne ? 0.025 : 0.075);
      st.vel = roundTo(clamp(st.vel + velJitter, 0.2, 1.0, st.vel), 3);
      st.nudge = roundTo(clamp(st.nudge + nudgeJitter, -MAX_NUDGE, MAX_NUDGE, st.nudge), 4);
    }
  }
}

/**
 * Compiles a Groovebox Pattern into exact Audio-scheduled Looper events
 * with MPC swing, per-step micro-timing nudge, exact freeform subHits,
 * ratchet/roll subdivisions, per-step pitch/filter locks, and probability groups.
 */
export function compilePatternToEvents(pattern, bpm) {
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 116));
  const bars = pattern?.bars === 2 || pattern?.bars === 4 ? pattern.bars : 1;
  const totalSteps = bars * STEPS_PER_BAR;
  const stepDur = (60 / safeBpm) / 4; // 1/16th note in seconds
  const loopDuration = totalSteps * stepDur;

  // Authentic MPC 16th-note swing: delays odd 0-based steps (steps 2, 4, 6, 8...)
  // At 50% -> 0 delay; at 66.67% -> +1/3 step (2:1 triplet); at 75% -> +1/2 step (3:1).
  const swingPct = clamp(pattern?.swing ?? 50, 50, 75, 50);
  const swingDelaySec = ((swingPct - 50) / 50) * stepDur;

  const events = [];
  let idCounter = 1;

  for (let padIndex = 0; padIndex < 9; padIndex++) {
    const steps = pattern?.tracks?.[padIndex]?.steps;
    if (!steps) continue;

    for (let s = 0; s < totalSteps; s++) {
      const st = steps[s];
      if (!st || !st.active) continue;

      const baseOffset =
        s * stepDur +
        (s % 2 === 1 ? swingDelaySec : 0) +
        clamp(st.nudge || 0, -MAX_NUDGE, MAX_NUDGE, 0) * stepDur;

      const baseVel = clamp(st.vel ?? 0.86, 0.1, 1.0, 0.86);
      const prob = clamp(st.prob ?? 1, 0.1, 1.0, 1);
      const tuneOffset = Math.round(clamp(st.pitch ?? 0, -12, 12, 0));
      const filterOffset = clamp(st.filter ?? 0, -1, 1, 0);
      const hasOverrides = tuneOffset !== 0 || Math.abs(filterOffset) > 0.01;
      const overrides = hasOverrides ? { tuneOffset, filterOffset } : null;
      const probGroup = prob < 0.999 ? `${padIndex}:${s}` : null;

      if (Array.isArray(st.subHits) && st.subHits.length > 1) {
        // Lossless exact multi-hit playback (flams, 32nd rolls, unquantized ghost/double hits)
        for (let r = 0; r < st.subHits.length; r++) {
          const sh = st.subHits[r];
          let rawTime = baseOffset + (sh.dt || 0) * stepDur;
          rawTime = ((rawTime % loopDuration) + loopDuration) % loopDuration;
          if (rawTime >= loopDuration - 0.0002) rawTime = 0;
          const velocity = clamp(baseVel * clamp(sh.velRatio ?? 1, 0.1, 1.25, 1), 0.1, 1.0, baseVel);

          events.push({
            id: idCounter++,
            padIndex,
            velocity,
            rawTime,
            takeId: 0,
            recordedInCycle: -1,
            _wrappedFromCycle: null,
            source: 'seq',
            stepIndex: s,
            prob,
            probGroup,
            overrides,
          });
        }
        continue;
      }

      const roll = normalizeRoll(st.roll || 1);
      for (let r = 0; r < roll; r++) {
        const subOffset = roll > 1 ? (r / roll) * stepDur : 0;
        let rawTime = baseOffset + subOffset;
        rawTime = ((rawTime % loopDuration) + loopDuration) % loopDuration;
        if (rawTime >= loopDuration - 0.0002) rawTime = 0;

        // Subtle dynamic shading inside multi-hit rolls so rolls sound crisp & musical
        let velocity = baseVel;
        if (roll > 1 && r > 0) {
          const ramp = 0.72 + 0.24 * (r / (roll - 1));
          velocity = clamp(velocity * ramp, 0.1, 1.0, velocity);
        }

        events.push({
          id: idCounter++,
          padIndex,
          velocity,
          rawTime,
          takeId: 0,
          recordedInCycle: -1,
          _wrappedFromCycle: null,
          source: 'seq',
          stepIndex: s,
          prob,
          probGroup,
          overrides,
        });
      }
    }
  }

  events.sort((a, b) => a.rawTime - b.rawTime);

  return {
    events,
    loopDuration,
    bpm: safeBpm,
    totalSteps,
  };
}

// =========================================================================
// High-Fidelity Freeform / Live Looper -> Groovebox Sequencer Conversion
// =========================================================================

function circularDelta(pos, center, totalSteps) {
  let d = pos - center;
  const half = totalSteps * 0.5;
  while (d > half) d -= totalSteps;
  while (d < -half) d += totalSteps;
  return d;
}

function stepSwungCenter(stepIdx, swingStepOffset) {
  return stepIdx + (stepIdx % 2 === 1 ? swingStepOffset : 0);
}

function findNearestSwungStep(pos, totalSteps, swingStepOffset) {
  const base = Math.floor(pos);
  let bestStep = ((base % totalSteps) + totalSteps) % totalSteps;
  let bestDelta = Infinity;
  for (let cand = base - 1; cand <= base + 2; cand++) {
    const idx = ((cand % totalSteps) + totalSteps) % totalSteps;
    const center = stepSwungCenter(idx, swingStepOffset);
    const d = circularDelta(pos, center, totalSteps);
    if (Math.abs(d) < Math.abs(bestDelta)) {
      bestDelta = d;
      bestStep = idx;
    }
  }
  return { stepIdx: bestStep, delta: bestDelta };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Evaluates a candidate (bars, repeat) grid for a live recording.
 * Balances exact tempo plausibility, collision avoidance, rhythmic grid alignment,
 * and anti-double-time (octave error) protection.
 */
function scoreGridCandidate(cleanEvents, loopDuration, currentBpm, bars, repeat, { biasCurrentBpm = false } = {}) {
  const effectiveSteps = (bars * STEPS_PER_BAR) / repeat;
  const impliedBpm = (bars * 240) / (loopDuration * repeat);
  const stepDurSec = loopDuration / effectiveSteps;

  // Test straight & swung offsets to measure true rhythmic alignment
  let bestRms = Infinity;
  let bestSwingOffset = 0;
  for (let sw = 0; sw <= 0.45 + 1e-6; sw += 0.05) {
    let sqSum = 0;
    for (let i = 0; i < cleanEvents.length; i++) {
      const pos = (cleanEvents[i].rawTime / loopDuration) * effectiveSteps;
      const { delta } = findNearestSwungStep(pos, effectiveSteps, sw);
      sqSum += delta * delta;
    }
    const rms = Math.sqrt(sqSum / Math.max(1, cleanEvents.length));
    // Tiny tie-breaker favoring straight grid unless swing genuinely helps
    const penalizedRms = rms + sw * 0.025;
    if (penalizedRms < bestRms) {
      bestRms = penalizedRms;
      bestSwingOffset = sw;
    }
  }

  // Count non-flam same-pad collisions (real rhythmic hits >= 65ms apart crowding one step)
  const byPad = new Map();
  let oddHits = 0;
  let totalHits = 0;
  for (let i = 0; i < cleanEvents.length; i++) {
    const ev = cleanEvents[i];
    const pos = (ev.rawTime / loopDuration) * effectiveSteps;
    const { stepIdx } = findNearestSwungStep(pos, effectiveSteps, bestSwingOffset);
    if (stepIdx % 2 === 1) oddHits += 1;
    totalHits += 1;
    if (!byPad.has(ev.padIndex)) byPad.set(ev.padIndex, []);
    byPad.get(ev.padIndex).push({ pos, rawTime: ev.rawTime });
  }

  let hardCollisions = 0;
  let totalNonFlamPairs = 0;
  for (const list of byPad.values()) {
    list.sort((a, b) => a.rawTime - b.rawTime);
    for (let i = 0; i < list.length; i++) {
      const next = list[(i + 1) % list.length];
      const dtSec =
        i + 1 < list.length
          ? next.rawTime - list[i].rawTime
          : loopDuration - list[i].rawTime + next.rawTime;
      if (dtSec < 0.065) continue; // Ignore intentional micro-flams (<65ms)
      totalNonFlamPairs += 1;
      const dtSteps = dtSec / stepDurSec;
      if (dtSteps < 0.58) {
        hardCollisions += 1;
      }
    }
  }

  const collisionRate = totalNonFlamPairs > 0 ? hardCollisions / totalNonFlamPairs : 0;

  // Natural human drum tempo center (~108 BPM, wide musical sweet spot 72..155 BPM)
  const logTempoDist = Math.abs(Math.log2(Math.max(20, impliedBpm) / 108));
  let tempoCost = logTempoDist * 0.48;
  if (impliedBpm < 55 || impliedBpm > 185) {
    tempoCost += 0.45;
  }
  if (impliedBpm < 40 || impliedBpm > 240) {
    tempoCost += 2.5;
  }

  // Anti-double-time check: if doubling bars leaves odd steps virtually unused while pushing tempo high
  const oddRatio = totalHits > 0 ? oddHits / totalHits : 0;
  let doubleTimePenalty = 0;
  if (bars > 1 && totalHits >= 4 && oddRatio < 0.08 && impliedBpm > 132) {
    doubleTimePenalty = 0.34;
  }

  // Mild preference for currentBpm when close (especially if metronome was used)
  const curBpmRatioErr = Math.abs(Math.log2(Math.max(20, impliedBpm) / Math.max(40, currentBpm)));
  const currentBpmBias = biasCurrentBpm
    ? curBpmRatioErr * 0.9
    : curBpmRatioErr < 0.14
      ? -0.06 * (1 - curBpmRatioErr / 0.14)
      : 0;

  // Small complexity preference against unnecessary repetition unless tempo demands it
  const repeatPenalty = repeat > 1 ? 0.16 : 0;

  const totalCost =
    collisionRate * 2.1 +
    bestRms * 1.45 +
    tempoCost +
    doubleTimePenalty +
    currentBpmBias +
    repeatPenalty;

  return {
    bars,
    repeat,
    impliedBpm,
    targetBpm: Math.round(clamp(impliedBpm, 40, 240, currentBpm)),
    totalCost,
    collisionRate,
    bestRms,
  };
}

function detectOptimalGrid(cleanEvents, loopDuration, currentBpm, { syncMode = 'free', usedMetronome = false } = {}) {
  const safeBpm = Math.max(40, Math.min(240, Number(currentBpm) || 116));
  const barDur = (60 / safeBpm) * 4;
  const exactBars = loopDuration / barDur;

  if (syncMode === 'sync') {
    // Handle short 1-beat / 2-beat synced loops seamlessly by repeating into 1 full bar
    if (exactBars <= 0.35) {
      const targetBpm = Math.round(clamp(60 / loopDuration, 40, 240, safeBpm));
      return { bars: 1, repeat: 4, targetBpm, exactStepSync: Math.abs(exactBars - 0.25) < 0.03 };
    }
    if (exactBars <= 0.65) {
      const targetBpm = Math.round(clamp(120 / loopDuration, 40, 240, safeBpm));
      return { bars: 1, repeat: 2, targetBpm, exactStepSync: Math.abs(exactBars - 0.5) < 0.04 };
    }
    // Standard 1, 2, or 4 bar synced loops keep exact BPM
    for (const b of [1, 2, 4]) {
      if (Math.abs(exactBars - b) < 0.08) {
        return { bars: b, repeat: 1, targetBpm: safeBpm, exactStepSync: true };
      }
    }
    // Odd bar counts in SYNC (e.g., 3 beats or 3 bars): preserve exact loopDuration via best bar fit
    const bars = exactBars <= 1.45 ? 1 : exactBars <= 2.4 ? 2 : 4;
    const targetBpm = Math.round(clamp((bars * 240) / loopDuration, 40, 240, safeBpm));
    return { bars, repeat: 1, targetBpm, exactStepSync: false };
  }

  // Candidate grid interpretations for FREE recordings
  const candidates = [
    { bars: 1, repeat: 1 },
    { bars: 2, repeat: 1 },
    { bars: 4, repeat: 1 },
  ];
  if (240 / loopDuration > 180) {
    candidates.push({ bars: 1, repeat: 2 });
  }
  if (120 / loopDuration > 180) {
    candidates.push({ bars: 1, repeat: 4 });
  }

  const scored = candidates.map((c) =>
    scoreGridCandidate(cleanEvents, loopDuration, safeBpm, c.bars, c.repeat, {
      biasCurrentBpm: usedMetronome,
    })
  );

  // Prefer candidates whose implied BPM is cleanly inside [40..240]
  const valid = scored.filter((s) => s.impliedBpm >= 40 && s.impliedBpm <= 240);
  const pool = valid.length ? valid : scored;
  pool.sort((a, b) => a.totalCost - b.totalCost);

  const best = pool[0];
  return {
    bars: best.bars,
    repeat: best.repeat,
    targetBpm: best.targetBpm,
    exactStepSync: false,
  };
}

/**
 * Extracts consistent MPC swing from freeform hit positions only when it genuinely
 * tightens odd-step timing without pushing any hit outside [-MAX_NUDGE, +MAX_NUDGE].
 */
function detectSafeSwing(expandedHits, totalSteps) {
  const evenDeltas = [];
  const oddDeltas = [];

  for (let i = 0; i < expandedHits.length; i++) {
    const pos = expandedHits[i].pos;
    const rounded = Math.round(pos);
    const stepIdx = ((rounded % totalSteps) + totalSteps) % totalSteps;
    const delta = pos - rounded;
    if (stepIdx % 2 === 1) {
      oddDeltas.push(delta);
    } else {
      evenDeltas.push(delta);
    }
  }

  if (oddDeltas.length < 3) return 50;

  const medOdd = median(oddDeltas);
  const medEven = evenDeltas.length ? median(evenDeltas) : 0;
  let candidateOffset = medOdd - medEven;

  // Require noticeable groove swing (> ~16% display swing) before setting global Swing pill
  if (candidateOffset < 0.08) return 50;
  candidateOffset = clamp(candidateOffset, 0, 0.5, 0);

  // Clamp swing offset so no odd-step hit is pushed outside [-MAX_NUDGE, +MAX_NUDGE]
  let maxAllowed = candidateOffset;
  for (let i = 0; i < oddDeltas.length; i++) {
    const allowedForHit = oddDeltas[i] + MAX_NUDGE;
    if (allowedForHit < maxAllowed) {
      maxAllowed = allowedForHit;
    }
  }
  candidateOffset = Math.max(0, Math.min(candidateOffset, maxAllowed));
  if (candidateOffset < 0.08) return 50;

  // Verify applying this swing reduces absolute odd-step timing error
  let absStraight = 0;
  let absSwung = 0;
  for (let i = 0; i < oddDeltas.length; i++) {
    absStraight += Math.abs(oddDeltas[i]);
    absSwung += Math.abs(oddDeltas[i] - candidateOffset);
  }
  if (absSwung >= absStraight * 0.85) return 50;

  return Math.round((50 + candidateOffset * 50) * 100) / 100;
}

/**
 * Assigns a single track's hits onto steps with neighbor-spreading (avoiding false collisions
 * when adjacent steps are empty) and lossless exact `subHits` for true flams / rapid rolls.
 */
function assignTrackHitsToSteps(track, hits, totalSteps, swingStepOffset) {
  if (!hits.length) return;

  const buckets = Array.from({ length: totalSteps }, () => []);
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const { stepIdx } = findNearestSwungStep(h.pos, totalSteps, swingStepOffset);
    buckets[stepIdx].push(h);
  }

  const sortBucket = (stepIdx) => {
    const c = stepSwungCenter(stepIdx, swingStepOffset);
    buckets[stepIdx].sort(
      (a, b) => circularDelta(a.pos, c, totalSteps) - circularDelta(b.pos, c, totalSteps)
    );
  };

  for (let s = 0; s < totalSteps; s++) {
    if (buckets[s].length > 1) sortBucket(s);
  }

  // Spread separated hits (>= 0.28 steps apart) into empty neighboring steps within MAX_NUDGE
  // so distinct kicks/hats remain independently editable cells instead of collapsing into rolls.
  const MIN_SEPARATE_GAP = 0.28;
  for (let pass = 0; pass < totalSteps; pass++) {
    let moved = false;
    for (let s = 0; s < totalSteps; s++) {
      const bucket = buckets[s];
      if (bucket.length < 2) continue;
      sortBucket(s);

      const centerS = stepSwungCenter(s, swingStepOffset);
      const prev = (s - 1 + totalSteps) % totalSteps;
      const next = (s + 1) % totalSteps;

      const first = bucket[0];
      const second = bucket[1];
      const last = bucket[bucket.length - 1];
      const penult = bucket[bucket.length - 2];

      const gapFirst = circularDelta(second.pos, centerS, totalSteps) - circularDelta(first.pos, centerS, totalSteps);
      const gapLast = circularDelta(last.pos, centerS, totalSteps) - circularDelta(penult.pos, centerS, totalSteps);

      const dPrev = circularDelta(first.pos, stepSwungCenter(prev, swingStepOffset), totalSteps);
      const dNext = circularDelta(last.pos, stepSwungCenter(next, swingStepOffset), totalSteps);

      const canMovePrev =
        buckets[prev].length === 0 && gapFirst >= MIN_SEPARATE_GAP && Math.abs(dPrev) <= MAX_NUDGE;
      const canMoveNext =
        buckets[next].length === 0 && gapLast >= MIN_SEPARATE_GAP && Math.abs(dNext) <= MAX_NUDGE;

      if (canMovePrev && (!canMoveNext || Math.abs(dPrev) <= Math.abs(dNext))) {
        buckets[prev].push(bucket.shift());
        moved = true;
      } else if (canMoveNext) {
        buckets[next].push(bucket.pop());
        moved = true;
      }
    }
    if (!moved) break;
  }

  // Convert each bucket into a clean step (single hit or lossless multi-hit subHits)
  for (let s = 0; s < totalSteps; s++) {
    const bucket = buckets[s];
    if (!bucket.length) continue;
    sortBucket(s);

    const centerS = stepSwungCenter(s, swingStepOffset);
    if (bucket.length === 1) {
      const h = bucket[0];
      const rawDelta = circularDelta(h.pos, centerS, totalSteps);
      const nudge = clamp(rawDelta, -MAX_NUDGE, MAX_NUDGE, 0);
      track.steps[s] = createDefaultStep({
        vel: h.vel,
        nudge: Math.abs(nudge) < 0.015 ? 0 : roundTo(nudge, 4),
        roll: 1,
        pitch: h.pitch || 0,
        filter: h.filter || 0,
        prob: h.prob ?? 1,
      });
      continue;
    }

    // Deduplicate accidental ultra-tight double triggers (< 0.03 steps) within same bucket
    const deduped = [];
    for (const h of bucket) {
      const prev = deduped[deduped.length - 1];
      if (prev && Math.abs(circularDelta(h.pos, prev.pos, totalSteps)) < 0.03) {
        prev.vel = Math.max(prev.vel, h.vel);
      } else {
        deduped.push({ ...h });
      }
    }

    if (deduped.length === 1) {
      const h = deduped[0];
      const nudge = clamp(circularDelta(h.pos, centerS, totalSteps), -MAX_NUDGE, MAX_NUDGE, 0);
      track.steps[s] = createDefaultStep({
        vel: h.vel,
        nudge: Math.abs(nudge) < 0.015 ? 0 : roundTo(nudge, 4),
        roll: 1,
        pitch: h.pitch || 0,
        filter: h.filter || 0,
        prob: h.prob ?? 1,
      });
      continue;
    }

    const deltas = deduped.map((h) => circularDelta(h.pos, centerS, totalSteps));
    const anchorNudge = clamp(deltas[0], -MAX_NUDGE, MAX_NUDGE, 0);
    const maxVel = Math.max(...deduped.map((h) => h.vel));
    const subHits = deduped.map((h, idx) => ({
      dt: roundTo(deltas[idx] - anchorNudge, 4),
      velRatio: roundTo(clamp(h.vel / Math.max(0.1, maxVel), 0.1, 1.0, 1), 3),
    }));

    track.steps[s] = createDefaultStep({
      vel: maxVel,
      nudge: Math.abs(anchorNudge) < 0.015 ? 0 : roundTo(anchorNudge, 4),
      roll: normalizeRoll(Math.min(6, deduped.length)),
      pitch: deduped[0].pitch || 0,
      filter: deduped[0].filter || 0,
      prob: deduped[0].prob ?? 1,
      subHits,
    });
  }
}

/**
 * Imports live-recorded Looper hits into a Groovebox Pattern with high timing fidelity:
 * - Automatically detects true bar count (1/2/4B), short-loop tiling, and exact tempo (BPM)
 * - Detects authentic MPC swing when present without distorting any hit
 * - Spreads nearby hits onto empty neighboring steps within ±75% nudge
 * - Preserves exact micro-timing & velocity of flams / rapid rolls via lossless `subHits`
 *
 * Returns `{ pattern, bpm, bars, repeat }`.
 */
export function importLooperEventsToPattern(
  events,
  loopDuration,
  bpm,
  { id = 'A', syncMode = 'free', usedMetronome = false, quantized = false } = {}
) {
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 116));
  if (!Array.isArray(events) || !events.length || !loopDuration || loopDuration <= 0) {
    return {
      pattern: createEmptyPattern(id, 1),
      bpm: safeBpm,
      bars: 1,
      repeat: 1,
    };
  }

  const cleanEvents = [];
  for (const ev of events) {
    if (!ev || ev.padIndex < 0 || ev.padIndex >= 9) continue;
    const raw = ((ev.rawTime % loopDuration) + loopDuration) % loopDuration;
    cleanEvents.push({
      padIndex: ev.padIndex,
      rawTime: raw,
      vel: clamp(ev.velocity ?? 0.86, 0.1, 1.0, 0.86),
      pitch: ev.overrides?.tuneOffset || 0,
      filter: ev.overrides?.filterOffset || 0,
      prob: ev.prob ?? 1,
    });
  }

  if (!cleanEvents.length) {
    return {
      pattern: createEmptyPattern(id, 1),
      bpm: safeBpm,
      bars: 1,
      repeat: 1,
    };
  }

  const grid = detectOptimalGrid(cleanEvents, loopDuration, safeBpm, { syncMode, usedMetronome });
  const pattern = createEmptyPattern(id, grid.bars);
  const totalSteps = grid.bars * STEPS_PER_BAR;
  const effectiveSteps = totalSteps / grid.repeat;
  const stepDur = (60 / grid.targetBpm) / 4;

  // Map events into [0, totalSteps), tiling cleanly if a short 1-beat or 2-beat loop was recorded
  const expandedHits = [];
  for (let rep = 0; rep < grid.repeat; rep++) {
    const repStepOffset = rep * effectiveSteps;
    for (let i = 0; i < cleanEvents.length; i++) {
      const ev = cleanEvents[i];
      const basePos = grid.exactStepSync
        ? ev.rawTime / stepDur
        : (ev.rawTime / loopDuration) * effectiveSteps;
      const pos = (((repStepOffset + basePos) % totalSteps) + totalSteps) % totalSteps;
      expandedHits.push({
        padIndex: ev.padIndex,
        pos,
        vel: ev.vel,
        pitch: ev.pitch,
        filter: ev.filter,
        prob: ev.prob,
      });
    }
  }

  // Extract safe global swing for unquantized live grooves
  const detectedSwing = quantized ? 50 : detectSafeSwing(expandedHits, totalSteps);
  pattern.swing = detectedSwing;
  const swingStepOffset = (detectedSwing - 50) / 50;

  // Assign each pad's hits with neighbor-spreading and exact multi-hit preservation
  for (let padIndex = 0; padIndex < 9; padIndex++) {
    const trackHits = expandedHits.filter((h) => h.padIndex === padIndex);
    if (!trackHits.length) continue;
    assignTrackHitsToSteps(pattern.tracks[padIndex], trackHits, totalSteps, swingStepOffset);
  }

  return {
    pattern,
    bpm: grid.targetBpm,
    bars: grid.bars,
    repeat: grid.repeat,
  };
}

/**
 * Extracts individual hit positions (in step units) from an existing sequencer step
 * so live overdubs can merge losslessly with existing hits, rolls, or subHits.
 */
function extractExistingStepHits(step, stepIdx, swingStepOffset, totalSteps) {
  const center = stepSwungCenter(stepIdx, swingStepOffset);
  const basePos = center + clamp(step.nudge || 0, -MAX_NUDGE, MAX_NUDGE, 0);
  const baseVel = clamp(step.vel ?? 0.86, 0.1, 1.0, 0.86);

  if (Array.isArray(step.subHits) && step.subHits.length > 1) {
    return step.subHits.map((sh) => ({
      pos: (((basePos + (sh.dt || 0)) % totalSteps) + totalSteps) % totalSteps,
      vel: clamp(baseVel * clamp(sh.velRatio ?? 1, 0.1, 1.25, 1), 0.1, 1.0, baseVel),
    }));
  }

  const roll = normalizeRoll(step.roll || 1);
  const out = [];
  for (let r = 0; r < roll; r++) {
    const subOff = roll > 1 ? r / roll : 0;
    let vel = baseVel;
    if (roll > 1 && r > 0) {
      const ramp = 0.72 + 0.24 * (r / (roll - 1));
      vel = clamp(vel * ramp, 0.1, 1.0, vel);
    }
    out.push({
      pos: (((basePos + subOff) % totalSteps) + totalSteps) % totalSteps,
      vel,
    });
  }
  return out;
}

/**
 * Losslessly merges newly overdubbed live hits into an existing Groovebox Pattern
 * without disturbing its swing, rolls, or parameter locks on existing sequencer steps.
 */
export function mergeLiveEventsIntoPattern(pattern, liveEvents, loopDuration) {
  if (!pattern || !Array.isArray(liveEvents) || !liveEvents.length || loopDuration <= 0) {
    return pattern;
  }

  const totalSteps = (pattern.bars || 1) * STEPS_PER_BAR;
  const swingPct = clamp(pattern.swing ?? 50, 50, 75, 50);
  const swingStepOffset = (swingPct - 50) / 50;

  for (const ev of liveEvents) {
    if (!ev || ev.padIndex < 0 || ev.padIndex >= 9) continue;
    const raw = ((ev.rawTime % loopDuration) + loopDuration) % loopDuration;
    const pos = (raw / loopDuration) * totalSteps;
    const vel = clamp(ev.velocity ?? 0.86, 0.1, 1.0, 0.86);
    const track = pattern.tracks[ev.padIndex];

    const nearest = findNearestSwungStep(pos, totalSteps, swingStepOffset);
    let targetStep = nearest.stepIdx;
    let targetDelta = nearest.delta;
    const existing = track.steps[targetStep];

    // If nearest step is already occupied and this live hit is clearly separated (>= 0.28 steps)
    // and an adjacent step is free within MAX_NUDGE, place it cleanly on the adjacent empty step!
    if (existing && existing.active) {
      const existingCenter = stepSwungCenter(targetStep, swingStepOffset);
      const existingBasePos = existingCenter + (existing.nudge || 0);
      const sepFromExisting = Math.abs(circularDelta(pos, existingBasePos, totalSteps));

      if (sepFromExisting >= 0.28) {
        const altStep =
          targetDelta < 0
            ? (targetStep - 1 + totalSteps) % totalSteps
            : (targetStep + 1) % totalSteps;
        const altDelta = circularDelta(pos, stepSwungCenter(altStep, swingStepOffset), totalSteps);
        if ((!track.steps[altStep] || !track.steps[altStep].active) && Math.abs(altDelta) <= MAX_NUDGE) {
          targetStep = altStep;
          targetDelta = altDelta;
        }
      }
    }

    const current = track.steps[targetStep];
    if (!current || !current.active) {
      const nudge = clamp(targetDelta, -MAX_NUDGE, MAX_NUDGE, 0);
      track.steps[targetStep] = createDefaultStep({
        vel,
        nudge: Math.abs(nudge) < 0.015 ? 0 : roundTo(nudge, 4),
        roll: 1,
      });
      continue;
    }

    // Merge cleanly with existing step hits without destroying timing
    const center = stepSwungCenter(targetStep, swingStepOffset);
    const combined = extractExistingStepHits(current, targetStep, swingStepOffset, totalSteps);
    const nearDup = combined.find((h) => Math.abs(circularDelta(h.pos, pos, totalSteps)) < 0.06);
    if (nearDup) {
      nearDup.vel = Math.max(nearDup.vel, vel);
    } else {
      combined.push({ pos, vel });
    }

    combined.sort(
      (a, b) => circularDelta(a.pos, center, totalSteps) - circularDelta(b.pos, center, totalSteps)
    );

    if (combined.length === 1) {
      current.vel = roundTo(combined[0].vel, 3);
      continue;
    }

    const deltas = combined.map((h) => circularDelta(h.pos, center, totalSteps));
    const anchorNudge = clamp(deltas[0], -MAX_NUDGE, MAX_NUDGE, 0);
    const maxVel = Math.max(...combined.map((h) => h.vel));
    current.vel = roundTo(maxVel, 3);
    current.nudge = Math.abs(anchorNudge) < 0.015 ? 0 : roundTo(anchorNudge, 4);
    current.roll = normalizeRoll(Math.min(6, combined.length));
    current.subHits = combined.map((h, idx) => ({
      dt: roundTo(deltas[idx] - anchorNudge, 4),
      velRatio: roundTo(clamp(h.vel / Math.max(0.1, maxVel), 0.1, 1.0, 1), 3),
    }));
  }

  return pattern;
}

/**
 * Deterministic fast hash -> [0, 1) for cycle-stable per-step trigger probability.
 */
export function deterministicProbRoll(cycle, groupKey) {
  let h = (cycle * 2654435761) >>> 0;
  const str = String(groupKey || '');
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 2246822519) >>> 0;
  }
  h = Math.imul(h ^ (h >>> 15), 3266489917) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}
