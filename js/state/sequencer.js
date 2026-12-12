/**
 * Quick Drum — Hardware Groovebox Beat Sequencer State & Compiler
 *
 * Pure state, pattern manipulation, MPC swing math, micro-timing nudge,
 * ratchet/roll subdivision, per-step parameter locks (VEL, NUDGE, ROLL, PITCH, PROB, FILT),
 * and bi-directional conversion with the real-time Looper.
 */

export const MAX_BARS = 4;
export const STEPS_PER_BAR = 16;
export const MAX_STEPS = MAX_BARS * STEPS_PER_BAR; // 64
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

function normalizeRoll(val) {
  const n = Math.round(Number(val) || 1);
  if (ROLL_OPTIONS.includes(n)) return n;
  if (n >= 5) return 6;
  if (n >= 4) return 4;
  if (n >= 3) return 3;
  if (n >= 2) return 2;
  return 1;
}

export function createDefaultStep(overrides = {}) {
  return {
    active: true,
    vel: clamp(overrides.vel ?? 0.86, 0.1, 1.0, 0.86),
    nudge: clamp(overrides.nudge ?? 0, -0.48, 0.48, 0),
    roll: normalizeRoll(overrides.roll ?? 1),
    pitch: Math.round(clamp(overrides.pitch ?? 0, -12, 12, 0)),
    prob: clamp(overrides.prob ?? 1, 0.1, 1.0, 1),
    filter: clamp(overrides.filter ?? 0, -1, 1, 0),
  };
}

export function cloneStep(step) {
  if (!step || !step.active) return null;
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
        base.tracks[t].steps[s] = cloneStep(srcTrack.steps[s]);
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

export function cloneSequencerState(src) {
  const def = createDefaultSequencerState();
  if (!src || typeof src !== 'object') return def;

  const activeSlot = PATTERN_SLOTS.includes(src.activeSlot) ? src.activeSlot : 'A';
  const patterns = {};
  for (const slot of PATTERN_SLOTS) {
    patterns[slot] = clonePattern(src.patterns?.[slot], slot);
  }

  const muted = Array.from({ length: 9 }, (_, i) => Boolean(src.muted?.[i]));
  const soloed = Array.from({ length: 9 }, (_, i) => Boolean(src.soloed?.[i]));

  return {
    activeSlot,
    patterns,
    muted,
    soloed,
  };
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

export function clearTrack(pattern, padIndex) {
  const track = pattern?.tracks?.[padIndex];
  if (!track) return;
  const totalSteps = (pattern.bars || 1) * STEPS_PER_BAR;
  for (let s = 0; s < totalSteps; s++) {
    track.steps[s] = null;
  }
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
      st.vel = clamp(st.vel + velJitter, 0.2, 1.0, st.vel);
      st.nudge = clamp(st.nudge + nudgeJitter, -0.42, 0.42, st.nudge);
    }
  }
}

/**
 * Compiles a Groovebox Pattern into exact Audio-scheduled Looper events
 * with MPC swing, per-step micro-timing nudge, ratchet/roll subdivisions,
 * per-step pitch/filter locks, and probability groups.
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
        (st.nudge || 0) * stepDur;

      const roll = normalizeRoll(st.roll || 1);
      const prob = clamp(st.prob ?? 1, 0.1, 1.0, 1);
      const tuneOffset = Math.round(clamp(st.pitch ?? 0, -12, 12, 0));
      const filterOffset = clamp(st.filter ?? 0, -1, 1, 0);
      const hasOverrides = tuneOffset !== 0 || Math.abs(filterOffset) > 0.01;
      const overrides = hasOverrides ? { tuneOffset, filterOffset } : null;
      const probGroup = prob < 0.999 ? `${padIndex}:${s}` : null;

      for (let r = 0; r < roll; r++) {
        const subOffset = roll > 1 ? (r / roll) * stepDur : 0;
        let rawTime = baseOffset + subOffset;
        rawTime = ((rawTime % loopDuration) + loopDuration) % loopDuration;
        if (rawTime >= loopDuration - 0.0002) rawTime = 0;

        // Subtle dynamic shading inside multi-hit rolls so rolls sound crisp & musical
        let velocity = clamp(st.vel ?? 0.86, 0.1, 1.0, 0.86);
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

/**
 * Imports live-recorded Looper hits into a Groovebox Pattern while preserving
 * each hit's exact velocity and micro-timing nudge (-48%..+48% of a 16th step).
 */
export function importLooperEventsToPattern(events, loopDuration, bpm, { id = 'A', syncMode = 'sync' } = {}) {
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 116));
  const stepDur = (60 / safeBpm) / 4;
  const barDur = stepDur * STEPS_PER_BAR;

  let bars = 1;
  if (loopDuration > barDur * 2.55) bars = 4;
  else if (loopDuration > barDur * 1.35) bars = 2;

  const pattern = createEmptyPattern(id, bars);
  if (!Array.isArray(events) || !events.length || loopDuration <= 0) {
    return pattern;
  }

  const totalSteps = bars * STEPS_PER_BAR;
  const hitCounts = Array.from({ length: 9 }, () => new Int16Array(totalSteps));

  for (const ev of events) {
    if (!ev || ev.padIndex < 0 || ev.padIndex >= 9) continue;
    const raw = ((ev.rawTime % loopDuration) + loopDuration) % loopDuration;

    // Map proportionally across totalSteps so both FREE and SYNC loops fit cleanly
    const pos =
      syncMode === 'sync' && Math.abs(loopDuration - bars * barDur) < stepDur * 0.5
        ? raw / stepDur
        : (raw / loopDuration) * totalSteps;

    const rounded = Math.round(pos);
    const stepIdx = ((rounded % totalSteps) + totalSteps) % totalSteps;
    const nudge = clamp(pos - rounded, -0.46, 0.46, 0);
    const vel = clamp(ev.velocity ?? 0.86, 0.1, 1.0, 0.86);

    const track = pattern.tracks[ev.padIndex];
    const existing = track.steps[stepIdx];
    hitCounts[ev.padIndex][stepIdx] += 1;

    if (!existing) {
      track.steps[stepIdx] = createDefaultStep({
        vel,
        nudge: Math.abs(nudge) < 0.03 ? 0 : nudge,
        roll: 1,
        pitch: ev.overrides?.tuneOffset || 0,
        filter: ev.overrides?.filterOffset || 0,
        prob: ev.prob ?? 1,
      });
    } else {
      // Multiple rapid live hits inside one 16th slot -> upgrade to roll!
      const count = hitCounts[ev.padIndex][stepIdx];
      existing.roll = normalizeRoll(Math.min(4, count));
      existing.vel = Math.max(existing.vel, vel);
    }
  }

  return pattern;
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
  const liveCounts = Array.from({ length: 9 }, () => new Int16Array(totalSteps));

  for (const ev of liveEvents) {
    if (!ev || ev.padIndex < 0 || ev.padIndex >= 9) continue;
    const raw = ((ev.rawTime % loopDuration) + loopDuration) % loopDuration;
    const pos = (raw / loopDuration) * totalSteps;

    // Pick closest swung step center
    const base = Math.floor(pos);
    let bestStep = ((base % totalSteps) + totalSteps) % totalSteps;
    let bestDelta = Infinity;
    for (let cand = base - 1; cand <= base + 2; cand++) {
      const idx = ((cand % totalSteps) + totalSteps) % totalSteps;
      const center = cand + (idx % 2 === 1 ? swingStepOffset : 0);
      const delta = pos - center;
      if (Math.abs(delta) < Math.abs(bestDelta)) {
        bestDelta = delta;
        bestStep = idx;
      }
    }

    const nudge = clamp(bestDelta, -0.46, 0.46, 0);
    const vel = clamp(ev.velocity ?? 0.86, 0.1, 1.0, 0.86);
    const track = pattern.tracks[ev.padIndex];
    const existing = track.steps[bestStep];
    liveCounts[ev.padIndex][bestStep] += 1;

    if (!existing || !existing.active) {
      track.steps[bestStep] = createDefaultStep({
        vel,
        nudge: Math.abs(nudge) < 0.03 ? 0 : nudge,
        roll: 1,
      });
    } else if (liveCounts[ev.padIndex][bestStep] > 1) {
      existing.roll = normalizeRoll(Math.min(4, Math.max(existing.roll || 1, liveCounts[ev.padIndex][bestStep])));
      existing.vel = Math.max(existing.vel, vel);
    } else {
      existing.vel = Math.max(existing.vel, vel);
    }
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
