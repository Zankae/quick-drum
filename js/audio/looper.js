/**
 * Quick Drum — DAW × Guitar Pedal Looper Engine
 *
 * State machine:
 *   idle      -> pressLoop() -> armed (waits for first pad hit)
 *   armed     -> first pad hit -> recording (captures hit at t=0)
 *   recording -> pressLoop() -> playing (immediate in FREE mode; bar/beat snapped in SYNC mode)
 *   closing   -> reaches snap boundary -> playing
 *   playing   -> pressLoop() -> overdub (layers a new undoable take)
 *   overdub   -> pressLoop() -> playing
 *   playing/overdub -> togglePlayPause() -> paused
 *   paused    -> togglePlayPause() -> playing (from t=0)
 */

import { deterministicProbRoll } from '../state/sequencer.js';

export class Looper {
  constructor({ engine, onTriggerPad, onStateChange, onMetronomeTick, onLoopChange }) {
    this.engine = engine;
    this.onTriggerPad = onTriggerPad;
    this.onStateChange = onStateChange || (() => {});
    this.onMetronomeTick = onMetronomeTick || (() => {});
    this.onLoopChange = onLoopChange || (() => {});

    this.state = 'idle'; // idle | armed | recording | closing | playing | paused | overdub
    this.bpm = 116;
    this.metronomeEnabled = false;
    this.syncMode = 'free'; // 'free' (guitar pedal) | 'sync' (DAW bar snap)
    this.quantize = false;

    this.events = []; // { id, padIndex, velocity, rawTime, takeId, recordedInCycle, prob?, probGroup?, overrides?, source? }
    this.loopDuration = 0; // seconds
    this.bpmLocked = false; // true when events are driven by the step sequencer (always scales cleanly with BPM)
    this.recordedWithMetronome = false; // true if metronome ran during the live base recording
    this.sectionLoop = null; // { startRatio, endRatio } | null — loops a single bar/section once reached
    this.currentTakeId = 0;
    this._nextEventId = 1;

    // Per-pad Mute & Solo mix state (shared across Sequencer, Live playback, & WAV export)
    this.mutedPads = new Set();
    this.soloedPads = new Set();

    // Timing anchors (in AudioContext seconds)
    this.recordStartTime = 0;
    this.closingTargetDuration = 0;
    this._closingPlaybackArmed = false;
    this.loopStartTime = 0; // Time when cycle 0 of current playback began
    this._playAnchorTime = 0;
    this._playAnchorPos = 0;
    this._lastScheduledAbs = 0;

    // Standalone metronome state (when idle/armed/recording)
    this._metroRunning = false;
    this._metroOrigin = 0;
    this._metroNextBeatIndex = 0;
    this._metroLastLoopBeatAbs = -1;
    this._metroVisualTimers = new Set();

    this._timerId = null;
    this._lookaheadSec = 0.11;
    this._scheduleIntervalMs = 24;
  }

  get hasLoop() {
    return this.state !== 'closing' && this.loopDuration > 0 && this.events.length > 0;
  }

  get canUndo() {
    return this.events.length > 0;
  }

  get isPlaying() {
    return this.state === 'playing' || this.state === 'overdub' || this._metroRunning;
  }

  _setPlaybackAnchor(anchorTime, anchorPos = 0) {
    const D = this.loopDuration;
    const pos = D > 0 ? ((anchorPos % D) + D) % D : 0;
    this._playAnchorTime = anchorTime;
    this._playAnchorPos = pos;
    this.loopStartTime = anchorTime - pos;
  }

  /**
   * Maps an absolute AudioContext timestamp to the current pattern position in [0, loopDuration),
   * accounting for both start-from-bar playback and an active section/bar loop.
   */
  _getPositionAt(audioTime) {
    const D = this.loopDuration;
    if (D <= 0) return 0;
    const elapsed = Math.max(0, audioTime - this._playAnchorTime);
    const anchorPos = this._playAnchorPos;
    const sec = this.sectionLoop;
    if (!sec) {
      return (anchorPos + elapsed) % D;
    }
    const A = sec.startRatio * D;
    const B = sec.endRatio * D;
    const L = B - A;
    if (L <= 0.001) {
      return (anchorPos + elapsed) % D;
    }
    const leadIn = anchorPos < B - 0.0001 ? B - anchorPos : (D - anchorPos) + B;
    if (elapsed < leadIn) {
      return (anchorPos + elapsed) % D;
    }
    return A + ((elapsed - leadIn) % L);
  }

  /**
   * Arms or clears a repeating bar/section loop ({ startRatio, endRatio } in [0..1]).
   * Once the playhead reaches this range, it loops continuously until cleared.
   */
  setSectionLoop(range) {
    let normalized = null;
    if (range && Number.isFinite(range.startRatio) && Number.isFinite(range.endRatio)) {
      const s = Math.max(0, Math.min(1, range.startRatio));
      const e = Math.max(0, Math.min(1, range.endRatio));
      if (e - s > 0.001 && !(s <= 0.001 && e >= 0.999)) {
        normalized = { startRatio: s, endRatio: e };
      }
    }

    const isActivePlay = this.state === 'playing' || this.state === 'overdub';
    if (isActivePlay && this.engine.ctx && this.loopDuration > 0) {
      const now = this.engine.currentTime;
      const curPos = this._getPositionAt(now);
      this.sectionLoop = normalized;
      this._setPlaybackAnchor(now, curPos);
      this._tickScheduler();
    } else {
      this.sectionLoop = normalized;
    }
  }

  setTrackMix(mutedArr = [], soloedArr = []) {
    this.mutedPads.clear();
    this.soloedPads.clear();
    for (let i = 0; i < 9; i++) {
      if (mutedArr[i]) this.mutedPads.add(i);
      if (soloedArr[i]) this.soloedPads.add(i);
    }
  }

  isPadAudible(padIndex) {
    if (this.soloedPads.size > 0) return this.soloedPads.has(padIndex);
    return !this.mutedPads.has(padIndex);
  }

  /**
   * Hot-swaps compiled step-sequencer events into the live loop clock without stopping playback!
   */
  loadSequencerEvents({ events, loopDuration, preservePhase = true }) {
    const prevDur = this.loopDuration;
    const prevLastScheduled = this._lastScheduledAbs;
    const now = this.engine.ctx ? this.engine.currentTime : 0;
    const isActivePlay = this.state === 'playing' || this.state === 'overdub';

    let prevPos = 0;
    if (isActivePlay && prevDur > 0) {
      prevPos = this._getPositionAt(now);
    }

    this.events = Array.isArray(events) ? events.map((ev) => ({ ...ev })) : [];
    this.loopDuration = Math.max(0, Number(loopDuration) || 0);
    this.bpmLocked = true;
    this.currentTakeId = 0;
    this._nextEventId = this.events.length + 1;

    if (this.events.length === 0) {
      if (isActivePlay) {
        // Keep transport clock rolling silently if user clears while auditioning in sequencer
        if (preservePhase && this.loopDuration > 0 && Math.abs(prevDur - this.loopDuration) > 1e-4) {
          const nextPos = prevPos % this.loopDuration;
          this._setPlaybackAnchor(now, nextPos);
        }
      } else if (this.state === 'paused') {
        this.state = 'idle';
      }
      this._emit();
      this._emitLoopChange(false);
      return;
    }

    if (isActivePlay && this.loopDuration > 0) {
      if (preservePhase) {
        if (Math.abs(prevDur - this.loopDuration) > 1e-4) {
          const nextPos = prevDur > 0 ? prevPos % this.loopDuration : 0;
          this._setPlaybackAnchor(now, nextPos);
        }
      } else {
        this._setPlaybackAnchor(now, 0);
      }
      // Never rewind _lastScheduledAbs behind already-scheduled lookahead voices during live tweaks;
      // when explicitly restarting from step 0 (preservePhase=false, e.g. switching presets), fire beat 1 immediately.
      this._lastScheduledAbs = preservePhase
        ? Math.max(prevLastScheduled, this._playAnchorTime - 0.0005, now - 0.0005)
        : this._playAnchorTime - 0.0005;
      this._ensureTimer();
      this._tickScheduler();
    } else if (this.state === 'idle' && this.loopDuration > 0) {
      this.state = 'paused';
    }

    this._emit();
    this._emitLoopChange(false);
  }

  /**
   * Returns current 0-based step index [0..totalSteps-1] while playing, or -1 if stopped.
   */
  getCurrentStep(totalSteps = 16) {
    if (
      (this.state !== 'playing' && this.state !== 'overdub') ||
      this.loopDuration <= 0 ||
      totalSteps <= 0
    ) {
      return -1;
    }
    const { progress } = this.getProgress();
    return Math.min(totalSteps - 1, Math.max(0, Math.floor(progress * totalSteps)));
  }

  /**
   * Returns normalized playhead progress [0..1) and elapsed seconds for UI visualization.
   */
  getProgress() {
    if (!this.engine.ctx) return { progress: 0, elapsed: 0, duration: this.loopDuration };
    const now = this.engine.currentTime;

    if (this.state === 'recording' || this.state === 'closing') {
      const elapsed = Math.max(0, now - this.recordStartTime);
      const target = this.state === 'closing' ? this.closingTargetDuration : 0;
      return { progress: target > 0 ? Math.min(1, elapsed / target) : 0, elapsed, duration: target };
    }

    if ((this.state === 'playing' || this.state === 'overdub') && this.loopDuration > 0) {
      const pos = this._getPositionAt(now);
      return { progress: pos / this.loopDuration, elapsed: pos, duration: this.loopDuration };
    }

    return { progress: 0, elapsed: 0, duration: this.loopDuration };
  }

  /**
   * Compute effective event offset in [0, loopDuration) respecting non-destructive quantize.
   */
  getEventOffset(ev) {
    if (!this.loopDuration) return ev.rawTime;
    let t = ev.rawTime;
    if (this.quantize && ev.source !== 'seq') {
      const step = (60 / this.bpm) / 4; // 1/16th note
      t = Math.round(t / step) * step;
      if (t >= this.loopDuration - 0.002) t = 0;
    }
    if (t < 0) t = 0;
    if (t >= this.loopDuration) t = t % this.loopDuration;
    return t;
  }

  /**
   * Export snapshot of audible events with current quantize, mute/solo, overrides, and probability for WAV rendering.
   */
  getExportData() {
    if (!this.hasLoop) return null;
    const audibleEvents = this.events
      .filter((ev) => this.isPadAudible(ev.padIndex))
      .map((ev) => ({
        padIndex: ev.padIndex,
        velocity: ev.velocity,
        time: this.getEventOffset(ev),
        prob: ev.prob !== undefined ? ev.prob : 1,
        probGroup: ev.probGroup || null,
        overrides: ev.overrides || null,
      }))
      .sort((a, b) => a.time - b.time);

    if (!audibleEvents.length) return null;
    return {
      bpm: this.bpm,
      duration: this.loopDuration,
      events: audibleEvents,
    };
  }

  setBpm(newBpm) {
    const clamped = Math.max(40, Math.min(240, Math.round(newBpm)));
    if (clamped === this.bpm) return;
    const oldBpm = this.bpm;
    this.bpm = clamped;

    // In SYNC mode or when Sequencer-driven, proportionally stretch loop cleanly like a DAW
    if ((this.syncMode === 'sync' || this.bpmLocked) && this.loopDuration > 0 && this.state !== 'closing') {
      const ratio = oldBpm / clamped;
      const now = this.engine.ctx ? this.engine.currentTime : 0;

      let phase = 0;
      if (this.state === 'playing' || this.state === 'overdub') {
        phase = this._getPositionAt(now) / this.loopDuration;
      }

      this.loopDuration *= ratio;
      for (const ev of this.events) {
        ev.rawTime *= ratio;
      }

      if (this.state === 'playing' || this.state === 'overdub') {
        this._setPlaybackAnchor(now, phase * this.loopDuration);
        this._lastScheduledAbs = Math.max(this._lastScheduledAbs, now);
      }
    }

    // Re-anchor standalone metronome smoothly if running
    if (this._metroRunning && this.engine.ctx) {
      const now = this.engine.currentTime;
      this._metroOrigin = now;
      this._metroNextBeatIndex = 1;
    }
    this._metroLastLoopBeatAbs = -1;

    this._emit();
    this._emitLoopChange(false);
  }

  setSyncMode(mode) {
    if (mode !== 'free' && mode !== 'sync') return;
    if (mode === this.syncMode) return;
    this.syncMode = mode;
    this._emit();
    this._emitLoopChange(true);
  }

  toggleQuantize() {
    this.quantize = !this.quantize;
    this._emit();
    this._emitLoopChange(true);
  }

  _cancelMetronomeOutput() {
    if (this.engine && typeof this.engine.cancelMetronomeClicks === 'function') {
      this.engine.cancelMetronomeClicks();
    }
    if (this._metroVisualTimers && this._metroVisualTimers.size) {
      for (const tid of this._metroVisualTimers) {
        window.clearTimeout(tid);
      }
      this._metroVisualTimers.clear();
    }
  }

  toggleMetronome() {
    this.metronomeEnabled = !this.metronomeEnabled;
    if (this.metronomeEnabled) {
      this._metroLastLoopBeatAbs = -1;
      if (
        this.state === 'armed' ||
        this.state === 'recording' ||
        (this.state === 'closing' && !this._closingPlaybackArmed)
      ) {
        this._startStandaloneMetronome(this.state === 'armed' ? null : this.recordStartTime);
        if (this.state === 'recording' || this.state === 'closing') {
          this.recordedWithMetronome = true;
        }
      } else if (this.state === 'playing' || this.state === 'overdub') {
        this._ensureTimer();
        this._tickScheduler();
      }
    } else {
      this._metroRunning = false;
      this._metroLastLoopBeatAbs = -1;
      this._cancelMetronomeOutput();
      this._stopTimerIfIdle();
    }
    this._emit();
  }

  /**
   * Main Loop Pedal Trigger Button.
   */
  pressLoopButton() {
    this.engine.ensureContext();
    const now = this.engine.currentTime;

    switch (this.state) {
      case 'idle': {
        this.events = [];
        this.loopDuration = 0;
        this.bpmLocked = false;
        this.recordedWithMetronome = false;
        this.sectionLoop = null;
        this.currentTakeId = 0;
        this.state = 'armed';
        if (this.metronomeEnabled) {
          this._startStandaloneMetronome();
        }
        this._emit();
        break;
      }

      case 'armed': {
        // Cancel arming before any hit was played
        this.state = 'idle';
        this._metroRunning = false;
        this._cancelMetronomeOutput();
        this._stopTimerIfIdle();
        this._emit();
        break;
      }

      case 'recording': {
        const rawDur = now - this.recordStartTime;
        if (rawDur < 0.18) {
          // Guard against accidental instant double-tap
          return;
        }
        this._closeInitialLoop(now, rawDur);
        break;
      }

      case 'closing': {
        // Already closing to bar boundary; ignore duplicate press
        break;
      }

      case 'playing': {
        // Enter Overdub mode (guitar pedal style!)
        this.currentTakeId += 1;
        this.state = 'overdub';
        this._emit();
        break;
      }

      case 'overdub': {
        // Exit Overdub back to clean Playing
        this.state = 'playing';
        this._emit();
        this._emitLoopChange(true);
        break;
      }

      case 'paused': {
        // Resume playback immediately in Overdub mode
        this.currentTakeId += 1;
        this._startPlayback(now, 'overdub');
        break;
      }
    }
  }

  /**
   * Groovebox Sequencer Play / Stop — lets you start the playhead rolling even on a fresh blank bar
   * from the currently viewed bar/section (`startRatio`) so you can tap steps in live TR-808 / Digitakt style!
   */
  toggleSequencerPlay(loopDuration, startRatio = 0) {
    this.engine.ensureContext();
    const now = this.engine.currentTime;

    if (this.state === 'playing' || this.state === 'overdub') {
      const wasOverdub = this.state === 'overdub';
      this.state = this.events.length > 0 ? 'paused' : 'idle';
      this._metroRunning = false;
      this._cancelMetronomeOutput();
      this._stopTimer();
      this._emit();
      if (wasOverdub) this._emitLoopChange(true);
      return;
    }

    if (this.state === 'recording' || this.state === 'closing' || this.state === 'armed') {
      this.state = this.events.length > 0 ? 'paused' : 'idle';
      this._metroRunning = false;
      this._cancelMetronomeOutput();
      this._stopTimer();
    }

    if (loopDuration > 0) {
      this.loopDuration = loopDuration;
      this.bpmLocked = true;
      this._metroRunning = false;
      const clampedRatio = Math.max(0, Math.min(0.9999, Number(startRatio) || 0));
      const startOffset = clampedRatio * loopDuration;
      this._startPlayback(now, 'playing', false, startOffset);
    }
  }

  /**
   * Play / Pause Transport Button.
   */
  togglePlayPause() {
    this.engine.ensureContext();
    const now = this.engine.currentTime;

    if (this.state === 'playing' || this.state === 'overdub') {
      const wasOverdub = this.state === 'overdub';
      this.state = this.events.length > 0 ? 'paused' : 'idle';
      this._metroRunning = false;
      this._cancelMetronomeOutput();
      this._stopTimer();
      this._emit();
      if (wasOverdub) this._emitLoopChange(true);
      return;
    }

    if (this.state === 'paused' && this.hasLoop) {
      this._startPlayback(now, 'playing');
      return;
    }

    if (this.state === 'recording') {
      const rawDur = now - this.recordStartTime;
      if (rawDur >= 0.18) {
        this._closeInitialLoop(now, rawDur);
      } else {
        this.clear();
      }
      return;
    }

    if (this.state === 'armed') {
      this.state = 'idle';
      this._metroRunning = false;
      this._cancelMetronomeOutput();
      this._stopTimer();
      this._emit();
      return;
    }

    // Idle with no loop: toggle standalone metronome ONLY if metronome is already enabled
    if (this.state === 'idle') {
      if (this._metroRunning) {
        this._metroRunning = false;
        this._cancelMetronomeOutput();
        this._stopTimer();
        this._emit();
      } else if (this.metronomeEnabled) {
        this._startStandaloneMetronome();
        this._emit();
      }
    }
  }

  /**
   * Called whenever the user strikes a pad live.
   * Handles automatic trigger on first hit when ARMED!
   */
  recordLiveHit(padIndex, velocity = 1) {
    if (
      this.state !== 'armed' &&
      this.state !== 'recording' &&
      this.state !== 'closing' &&
      this.state !== 'overdub'
    ) {
      return;
    }

    const now = this.engine.currentTime;

    if (this.state === 'armed') {
      // Trigger recording right on the first sound!
      this.state = 'recording';
      this.recordStartTime = now;
      this.recordedWithMetronome = Boolean(this.metronomeEnabled);
      this.events = [
        {
          id: this._nextEventId++,
          padIndex,
          velocity,
          rawTime: 0,
          takeId: 0,
          recordedInCycle: 0,
          _wrappedFromCycle: null,
        },
      ];
      if (this.metronomeEnabled) {
        // Lock metronome cleanly to first hit as beat 1
        this._startStandaloneMetronome(now, true);
      }
      this._emit();
      return;
    }

    if (this.state === 'recording' || this.state === 'closing') {
      if (this.state === 'closing') {
        const boundaryTime = this.recordStartTime + this.closingTargetDuration;
        if (now >= boundaryTime) {
          this._finalizeClosing(boundaryTime);
          return;
        }
      }
      const rawTime = Math.max(0, now - this.recordStartTime);
      const ev = {
        id: this._nextEventId++,
        padIndex,
        velocity,
        rawTime,
        takeId: 0,
        recordedInCycle: 0,
        _wrappedFromCycle: null,
      };
      if (this.state === 'closing' && this._closingPlaybackArmed) {
        if (this._didWrapToDownbeat(ev)) {
          ev.recordedInCycle = 0;
          ev._wrappedFromCycle = -1;
        } else {
          ev.recordedInCycle = -1;
          ev._wrappedFromCycle = null;
        }
      }
      this.events.push(ev);
      if (this.state === 'closing') {
        this._emitLoopChange(false);
      }
      return;
    }

    if (this.state === 'overdub' && this.loopDuration > 0) {
      const elapsed = Math.max(0, now - this.loopStartTime);
      const currentCycle = Math.floor(elapsed / this.loopDuration);
      const offset = this._getPositionAt(now);
      const ev = {
        id: this._nextEventId++,
        padIndex,
        velocity,
        rawTime: offset,
        takeId: this.currentTakeId,
        recordedInCycle: currentCycle,
        _wrappedFromCycle: null,
      };
      if (this._didWrapToDownbeat(ev)) {
        ev.recordedInCycle = currentCycle + 1;
        ev._wrappedFromCycle = currentCycle;
      }
      this.events.push(ev);
      this._emitLoopChange(false);
    }
  }

  /**
   * Keeps recorded loop events locked to their pads when pads are reordered via drag-and-drop.
   */
  swapPads(idxA, idxB) {
    if (idxA === idxB || idxA < 0 || idxA >= 9 || idxB < 0 || idxB >= 9) return;
    let changed = false;
    for (const ev of this.events) {
      if (ev.padIndex === idxA) {
        ev.padIndex = idxB;
        changed = true;
      } else if (ev.padIndex === idxB) {
        ev.padIndex = idxA;
        changed = true;
      }
    }
    if (changed) {
      this._emitLoopChange(true);
    }
  }

  /**
   * Removes all scheduled events belonging to a specific pad (e.g. when resampling a full beat onto it).
   * Transitions cleanly to idle if no events remain on any pad.
   */
  clearPadEvents(padIndex) {
    if (padIndex < 0 || padIndex >= 9 || !this.events.length) return false;
    const nextEvents = this.events.filter((ev) => ev.padIndex !== padIndex);
    if (nextEvents.length === this.events.length) return false;
    this.events = nextEvents;
    if (this.events.length === 0) {
      this.state = 'idle';
      this.loopDuration = 0;
      this.bpmLocked = false;
      this.recordedWithMetronome = false;
      this.sectionLoop = null;
      this.currentTakeId = 0;
      this.closingTargetDuration = 0;
      this._closingPlaybackArmed = false;
      this._metroRunning = false;
      this._metroLastLoopBeatAbs = -1;
      this._cancelMetronomeOutput();
      this._stopTimer();
    }
    this._emit();
    this._emitLoopChange(true);
    return true;
  }

  /**
   * Produces a compact, JSON-serializable snapshot of the active timeline loop & transport mode
   * so live pad recordings, overdubs, quantize, and sync mode survive full app restarts.
   */
  createSnapshot() {
    let rawDuration = 0;
    let sourceEvents = [];

    if (this.state === 'closing' && this.closingTargetDuration > 0 && this.events.length > 0) {
      rawDuration = this.closingTargetDuration;
      sourceEvents = this.events;
    } else if (this.loopDuration > 0 && this.events.length > 0) {
      rawDuration = this.loopDuration;
      sourceEvents = this.events;
    }

    const cleanDuration = rawDuration > 0.05 ? Math.round(rawDuration * 100000) / 100000 : 0;
    const events = [];

    if (cleanDuration > 0 && sourceEvents.length > 0) {
      for (let i = 0; i < sourceEvents.length; i++) {
        const ev = sourceEvents[i];
        if (!ev || !Number.isInteger(ev.padIndex) || ev.padIndex < 0 || ev.padIndex >= 9) continue;
        const raw = Number(ev.rawTime);
        if (!Number.isFinite(raw)) continue;
        const wrapped = ((raw % cleanDuration) + cleanDuration) % cleanDuration;
        let roundedTime = Math.round(wrapped * 100000) / 100000;
        if (roundedTime >= cleanDuration) roundedTime = 0;

        const vel = Number(ev.velocity);
        const cleanEv = {
          id: Number.isInteger(ev.id) && ev.id > 0 ? ev.id : i + 1,
          padIndex: ev.padIndex,
          velocity: Number.isFinite(vel) ? Math.max(0.05, Math.min(1.25, vel)) : 1,
          rawTime: roundedTime,
          takeId: Number.isInteger(ev.takeId) && ev.takeId >= 0 ? ev.takeId : 0,
        };
        if (ev.source === 'seq') cleanEv.source = 'seq';
        if (Number.isInteger(ev.stepIndex) && ev.stepIndex >= 0) cleanEv.stepIndex = ev.stepIndex;
        if (Number.isFinite(ev.prob) && ev.prob < 0.999) {
          cleanEv.prob = Math.max(0.1, Math.min(1, ev.prob));
        }
        if (typeof ev.probGroup === 'string' && ev.probGroup) {
          cleanEv.probGroup = ev.probGroup;
        }
        if (ev.overrides && typeof ev.overrides === 'object') {
          const tuneOffset = Math.round(Number(ev.overrides.tuneOffset) || 0);
          const filterOffset = Number(ev.overrides.filterOffset) || 0;
          if (tuneOffset !== 0 || Math.abs(filterOffset) > 0.01) {
            cleanEv.overrides = {
              tuneOffset: Math.max(-12, Math.min(12, tuneOffset)),
              filterOffset: Math.max(-1, Math.min(1, Math.round(filterOffset * 1000) / 1000)),
            };
          }
        }
        events.push(cleanEv);
      }
    }

    const hasEvents = events.length > 0 && cleanDuration > 0;
    return {
      version: 1,
      bpm: this.bpm,
      syncMode: this.syncMode === 'sync' ? 'sync' : 'free',
      quantize: Boolean(this.quantize),
      bpmLocked: hasEvents ? Boolean(this.bpmLocked) : false,
      recordedWithMetronome: hasEvents ? Boolean(this.recordedWithMetronome) : false,
      currentTakeId: hasEvents ? Math.max(0, Math.floor(Number(this.currentTakeId) || 0)) : 0,
      loopDuration: hasEvents ? cleanDuration : 0,
      events: hasEvents ? events : [],
    };
  }

  /**
   * Restores a persisted timeline loop snapshot into a ready-to-play paused state
   * without triggering persistence callbacks.
   */
  restoreSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return false;

    this._metroRunning = false;
    this._metroLastLoopBeatAbs = -1;
    this._closingPlaybackArmed = false;
    this.closingTargetDuration = 0;
    this.sectionLoop = null;
    this._cancelMetronomeOutput();
    this._stopTimer();

    const bpmNum = Number(snapshot.bpm);
    if (Number.isFinite(bpmNum) && bpmNum >= 40 && bpmNum <= 240) {
      this.bpm = Math.round(bpmNum);
    }
    this.syncMode = snapshot.syncMode === 'sync' ? 'sync' : 'free';
    this.quantize = Boolean(snapshot.quantize);

    const dur = Number(snapshot.loopDuration);
    const rawEvents = Array.isArray(snapshot.events) ? snapshot.events : [];
    const restoredEvents = [];
    let maxId = 0;
    let maxTake = 0;

    if (Number.isFinite(dur) && dur > 0.05 && rawEvents.length > 0) {
      for (let i = 0; i < rawEvents.length; i++) {
        const ev = rawEvents[i];
        if (!ev || !Number.isInteger(ev.padIndex) || ev.padIndex < 0 || ev.padIndex >= 9) continue;
        const raw = Number(ev.rawTime);
        if (!Number.isFinite(raw)) continue;
        let t = ((raw % dur) + dur) % dur;
        if (t >= dur) t = 0;

        const id = Number.isInteger(ev.id) && ev.id > 0 ? ev.id : maxId + 1;
        if (id > maxId) maxId = id;
        const takeId = Number.isInteger(ev.takeId) && ev.takeId >= 0 ? ev.takeId : 0;
        if (takeId > maxTake) maxTake = takeId;

        const vel = Number(ev.velocity);
        const item = {
          id,
          padIndex: ev.padIndex,
          velocity: Number.isFinite(vel) ? Math.max(0.05, Math.min(1.25, vel)) : 1,
          rawTime: t,
          takeId,
          recordedInCycle: -1,
          _wrappedFromCycle: null,
        };
        if (ev.source === 'seq') item.source = 'seq';
        if (Number.isInteger(ev.stepIndex) && ev.stepIndex >= 0) item.stepIndex = ev.stepIndex;
        if (Number.isFinite(ev.prob) && ev.prob < 0.999) {
          item.prob = Math.max(0.1, Math.min(1, ev.prob));
        }
        if (typeof ev.probGroup === 'string' && ev.probGroup) {
          item.probGroup = ev.probGroup;
        }
        if (ev.overrides && typeof ev.overrides === 'object') {
          const tuneOffset = Math.round(Number(ev.overrides.tuneOffset) || 0);
          const filterOffset = Number(ev.overrides.filterOffset) || 0;
          if (tuneOffset !== 0 || Math.abs(filterOffset) > 0.01) {
            item.overrides = {
              tuneOffset: Math.max(-12, Math.min(12, tuneOffset)),
              filterOffset: Math.max(-1, Math.min(1, filterOffset)),
            };
          }
        }
        restoredEvents.push(item);
      }
    }

    if (restoredEvents.length > 0) {
      this.events = restoredEvents;
      this.loopDuration = dur;
      this.bpmLocked = Boolean(snapshot.bpmLocked);
      this.recordedWithMetronome = Boolean(snapshot.recordedWithMetronome);
      const savedTake =
        Number.isInteger(snapshot.currentTakeId) && snapshot.currentTakeId >= 0
          ? snapshot.currentTakeId
          : maxTake;
      this.currentTakeId = Math.max(maxTake, savedTake);
      this._nextEventId = maxId + 1;
      this.state = 'paused';
    } else {
      this.events = [];
      this.loopDuration = 0;
      this.bpmLocked = false;
      this.recordedWithMetronome = false;
      this.currentTakeId = 0;
      this._nextEventId = 1;
      this.state = 'idle';
    }

    this._emit();
    return restoredEvents.length > 0;
  }

  /**
   * Undo the latest overdub pass (or clear if only base take exists).
   */
  undo() {
    if (!this.events.length) return;
    let maxTake = 0;
    for (const ev of this.events) {
      if (ev.takeId > maxTake) maxTake = ev.takeId;
    }

    if (maxTake === 0) {
      this.clear();
      return;
    }

    this.events = this.events.filter((ev) => ev.takeId !== maxTake);
    this.currentTakeId = Math.max(0, maxTake - 1);
    this._emit();
    this._emitLoopChange(true);
  }

  /**
   * Clear loop completely back to idle.
   */
  clear() {
    this.state = 'idle';
    this.events = [];
    this.loopDuration = 0;
    this.bpmLocked = false;
    this.recordedWithMetronome = false;
    this.sectionLoop = null;
    this.currentTakeId = 0;
    this.closingTargetDuration = 0;
    this._closingPlaybackArmed = false;
    this._metroRunning = false;
    this._metroLastLoopBeatAbs = -1;
    this._cancelMetronomeOutput();
    this._stopTimer();
    this._emit();
    this._emitLoopChange(true);
  }

  // =========================================================================
  // Internal Scheduling & Loop Boundary Logic
  // =========================================================================

  _didWrapToDownbeat(ev) {
    return (
      this.quantize &&
      this.loopDuration > 0 &&
      ev.rawTime > this.loopDuration * 0.5 &&
      this.getEventOffset(ev) < 0.002
    );
  }

  _shouldSkipEventInCycle(ev, cycle, offset) {
    // Event wrapped forward across the barline to 0 when recorded under Quantize
    if (ev._wrappedFromCycle !== null && ev._wrappedFromCycle !== undefined) {
      if (cycle === ev.recordedInCycle) {
        // Suppress the wrapped downbeat in (c + 1) only while still quantized near 0;
        // if Quantize was turned OFF later, let it play at its true rawTime near loop end.
        return offset < this.loopDuration * 0.5;
      }
      if (cycle === ev._wrappedFromCycle) {
        return true;
      }
      return false;
    }

    if (ev.recordedInCycle === cycle) {
      return true;
    }

    // Recorded near end of cycle c with Quantize OFF, then Quantize toggled ON before c + 1
    if (
      ev.recordedInCycle >= 0 &&
      cycle === ev.recordedInCycle + 1 &&
      ev.rawTime > this.loopDuration * 0.5 &&
      offset < 0.002
    ) {
      return true;
    }

    return false;
  }

  _armClosingPlayback(boundaryTime) {
    if (this._closingPlaybackArmed) return;
    this.loopDuration = this.closingTargetDuration;
    this.sectionLoop = null;
    this._setPlaybackAnchor(boundaryTime, 0);
    this._lastScheduledAbs = boundaryTime - 0.0005;
    this._metroLastLoopBeatAbs = -1;
    this._metroRunning = false;
    this._closingPlaybackArmed = true;
    for (const ev of this.events) {
      if (ev.rawTime >= this.loopDuration) {
        ev.rawTime = ev.rawTime % this.loopDuration;
      }
      if (this._didWrapToDownbeat(ev)) {
        ev.recordedInCycle = 0;
        ev._wrappedFromCycle = -1;
      } else {
        ev.recordedInCycle = -1;
        ev._wrappedFromCycle = null;
      }
    }
  }

  _finalizeClosing(boundaryTime) {
    this._armClosingPlayback(boundaryTime);
    this.closingTargetDuration = 0;
    this._closingPlaybackArmed = false;
    this.state = 'playing';
    this._emit();
    this._emitLoopChange(true);
  }

  _closeInitialLoop(now, rawDur) {
    this._metroRunning = false;
    this._closingPlaybackArmed = false;
    this.sectionLoop = null;

    if (this.syncMode === 'free') {
      this.loopDuration = rawDur;
      // Clear recordedInCycle flag for cycle 0+ playback (preserving quantized downbeat wrap)
      for (const ev of this.events) {
        if (this._didWrapToDownbeat(ev)) {
          ev.recordedInCycle = 0;
          ev._wrappedFromCycle = -1;
        } else {
          ev.recordedInCycle = -1;
          ev._wrappedFromCycle = null;
        }
      }
      this._startPlayback(now, 'playing', true, 0);
      this._emitLoopChange(true);
      return;
    }

    // SYNC mode: snap to musical beat / bar boundary
    const beatDur = 60 / this.bpm;
    const barDur = beatDur * 4;
    let targetDur;
    if (rawDur < barDur * 0.72) {
      targetDur = Math.max(1, Math.round(rawDur / beatDur)) * beatDur;
    } else {
      targetDur = Math.max(1, Math.round(rawDur / barDur)) * barDur;
    }

    if (targetDur > rawDur + 0.035) {
      // Wait cleanly for the end of the bar so downbeat wraps right on time
      this.closingTargetDuration = targetDur;
      this._closingPlaybackArmed = false;
      this.state = 'closing';
      this._ensureTimer();
      this._tickScheduler();
      this._emit();
      this._emitLoopChange(true);
      return;
    }

    // User pressed right at or slightly after the bar boundary — wrap seamlessly!
    this.loopDuration = targetDur;
    const cycle1Start = this.recordStartTime + targetDur;
    const overshoot = Math.max(0, now - cycle1Start);

    // Wrap any overshoot events into cycle 1 so they aren't lost or double-played
    for (const ev of this.events) {
      if (ev.rawTime >= targetDur) {
        ev.rawTime = ev.rawTime % targetDur;
        ev.recordedInCycle = 0; // Already played live during cycle 0 of playback
        ev._wrappedFromCycle = null;
      } else if (this._didWrapToDownbeat(ev)) {
        ev.recordedInCycle = 0;
        ev._wrappedFromCycle = -1;
      } else {
        ev.recordedInCycle = -1;
        ev._wrappedFromCycle = null;
      }
    }

    this.state = 'playing';
    this._setPlaybackAnchor(cycle1Start, 0);
    this._metroLastLoopBeatAbs = -1;

    // If user closed slightly past t=0 (within 120ms), immediately fire t=0 events so beat 1 isn't missed
    if (overshoot > 0.004 && overshoot < 0.12) {
      for (const ev of this.events) {
        const off = this.getEventOffset(ev);
        if (this._shouldSkipEventInCycle(ev, 0, off)) continue;
        if (off <= overshoot) {
          this.onTriggerPad(ev.padIndex, now, ev.velocity, true);
        }
      }
      this._lastScheduledAbs = now;
    } else {
      this._lastScheduledAbs = Math.max(cycle1Start - 0.001, now - 0.001);
    }

    this._ensureTimer();
    this._tickScheduler();
    this._emit();
    this._emitLoopChange(true);
  }

  _startPlayback(startTime, targetState = 'playing', preserveCycleSuppression = false, startOffset = 0) {
    this.state = targetState;
    this._setPlaybackAnchor(startTime, startOffset);
    this._lastScheduledAbs = startTime - 0.0005;
    this._metroLastLoopBeatAbs = -1;
    this._closingPlaybackArmed = false;
    if (!preserveCycleSuppression) {
      for (const ev of this.events) {
        ev.recordedInCycle = -1;
        ev._wrappedFromCycle = null;
      }
    }
    this._ensureTimer();
    this._tickScheduler();
    this._emit();
  }

  _startStandaloneMetronome(anchorTime = null, skipFirstImmediate = false) {
    const now = this.engine.currentTime;
    this._metroRunning = true;
    this._metroOrigin = anchorTime !== null ? anchorTime : now;
    this._metroNextBeatIndex = skipFirstImmediate ? 1 : 0;
    this._ensureTimer();
    this._tickScheduler();
  }

  _ensureTimer() {
    if (this._timerId !== null) return;
    this._timerId = window.setInterval(() => this._tickScheduler(), this._scheduleIntervalMs);
  }

  _stopTimer() {
    if (this._timerId !== null) {
      window.clearInterval(this._timerId);
      this._timerId = null;
    }
  }

  _stopTimerIfIdle() {
    if (
      !this._metroRunning &&
      this.state !== 'playing' &&
      this.state !== 'overdub' &&
      this.state !== 'closing'
    ) {
      this._stopTimer();
    }
  }

  _scheduleEventsInSegment(winStart, winEnd, segOrigin, posStart, posEnd, cycle) {
    const eps = 0.0002;
    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      if (!this.isPadAudible(ev.padIndex)) continue;
      const offset = this.getEventOffset(ev);
      if (offset < posStart - eps || offset >= posEnd - eps) continue;
      if (this._shouldSkipEventInCycle(ev, cycle, offset)) continue;
      const evAbs = segOrigin + Math.max(0, offset - posStart);

      if (evAbs > winStart && evAbs <= winEnd) {
        if (ev.prob !== undefined && ev.prob < 0.999) {
          const key = ev.probGroup || `${ev.padIndex}:${ev.id}`;
          if (deterministicProbRoll(cycle, key) >= ev.prob) continue;
        }
        this.onTriggerPad(ev.padIndex, evAbs, ev.velocity, true, ev.overrides || null);
      }
    }
  }

  _tickScheduler() {
    if (!this.engine.ctx) return;
    const now = this.engine.currentTime;
    const horizon = now + this._lookaheadSec;

    // 1. Handle SYNC bar-closing transition without dropping final lookahead pickup hits
    if (this.state === 'closing') {
      const boundaryTime = this.recordStartTime + this.closingTargetDuration;
      if (!this._closingPlaybackArmed && horizon >= boundaryTime) {
        this._armClosingPlayback(boundaryTime);
      }
      if (now >= boundaryTime) {
        this._finalizeClosing(boundaryTime);
      }
    }

    // 2. Standalone metronome (idle play, armed, recording, closing)
    if (this._metroRunning && this.metronomeEnabled) {
      const beatDur = 60 / this.bpm;
      const minBeatTime = now - 0.03;
      // Fast-forward in O(1) if timer was throttled/backgrounded
      const firstRelevantIndex = Math.floor((minBeatTime - this._metroOrigin) / beatDur);
      if (firstRelevantIndex > this._metroNextBeatIndex) {
        this._metroNextBeatIndex = firstRelevantIndex;
      }
      while (true) {
        const beatTime = this._metroOrigin + this._metroNextBeatIndex * beatDur;
        if (beatTime > horizon) break;
        if (beatTime >= minBeatTime) {
          const isDownbeat = this._metroNextBeatIndex % 4 === 0;
          this.engine.scheduleMetronomeClick(beatTime, isDownbeat);
          this._scheduleVisualMetronomeTick(beatTime, isDownbeat);
        }
        this._metroNextBeatIndex += 1;
      }
    }

    // 3. Loop event playback & loop-locked metronome
    if (
      (this.state === 'playing' ||
        this.state === 'overdub' ||
        (this.state === 'closing' && this._closingPlaybackArmed)) &&
      this.loopDuration > 0
    ) {
      let winStart = this._lastScheduledAbs;
      const winEnd = horizon;

      // Guard against tab-switch / Safari sleep bursts: skip stale missed cycles cleanly
      if (now - winStart > 0.25) {
        winStart = Math.max(this._playAnchorTime - 0.0005, now - 0.04);
        this._lastScheduledAbs = winStart;
      }

      if (winEnd > winStart) {
        const D = this.loopDuration;
        const sec = this.sectionLoop;

        if (sec && (sec.endRatio - sec.startRatio) * D > 0.001) {
          const A = sec.startRatio * D;
          const B = sec.endRatio * D;
          const L = B - A;
          const anchorTime = this._playAnchorTime;
          const anchorPos = this._playAnchorPos;
          const startsBeforeEnd = anchorPos < B - 0.0001;
          const leadIn = startsBeforeEnd ? B - anchorPos : (D - anchorPos) + B;
          const loopLockTime = anchorTime + leadIn;

          // Phase 1: Lead-in until playhead reaches the end of the looped bar/section
          if (winStart < loopLockTime) {
            if (startsBeforeEnd) {
              this._scheduleEventsInSegment(
                winStart,
                Math.min(winEnd, loopLockTime),
                anchorTime,
                anchorPos,
                B,
                0
              );
            } else {
              const wrapTime = anchorTime + (D - anchorPos);
              if (winStart < wrapTime) {
                this._scheduleEventsInSegment(
                  winStart,
                  Math.min(winEnd, wrapTime),
                  anchorTime,
                  anchorPos,
                  D,
                  0
                );
              }
              if (winEnd > wrapTime) {
                this._scheduleEventsInSegment(
                  Math.max(winStart, wrapTime - 0.0005),
                  Math.min(winEnd, loopLockTime),
                  wrapTime,
                  0,
                  B,
                  1
                );
              }
            }
          }

          // Phase 2: Repeat [A, B) continuously once the playhead reaches it
          if (winEnd >= loopLockTime) {
            const loopWinStart = Math.max(winStart, loopLockTime - 0.0005);
            const firstIter = Math.max(0, Math.floor((loopWinStart - loopLockTime) / L));
            const lastIter = Math.max(0, Math.floor((winEnd - loopLockTime) / L));
            const baseCycle = startsBeforeEnd ? 1 : 2;
            for (let iter = firstIter; iter <= lastIter; iter++) {
              const iterOrigin = loopLockTime + iter * L;
              this._scheduleEventsInSegment(
                winStart,
                winEnd,
                iterOrigin,
                A,
                B,
                baseCycle + iter
              );
            }
          }
        } else {
          const startRel = Math.max(0, winStart - this.loopStartTime);
          const endRel = Math.max(0, winEnd - this.loopStartTime);
          const firstCycle = Math.floor(startRel / D);
          const lastCycle = Math.floor(endRel / D);

          for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
            const cycleOrigin = this.loopStartTime + cycle * D;
            this._scheduleEventsInSegment(winStart, winEnd, cycleOrigin, 0, D, cycle);
          }
        }

        // Loop-synced Metronome clicks
        if (this.metronomeEnabled) {
          const beatDur = 60 / this.bpm;
          const barDur = beatDur * 4;
          const metroOrigin = sec
            ? this._playAnchorTime - (this._playAnchorPos % beatDur)
            : this.loopStartTime;
          const startBeat = Math.max(0, Math.floor((winStart - metroOrigin) / beatDur));
          const endBeat = Math.floor((winEnd - metroOrigin) / beatDur);
          for (let b = startBeat; b <= endBeat; b++) {
            const beatTime = metroOrigin + b * beatDur;
            if (beatTime > winStart && beatTime <= winEnd && beatTime > this._metroLastLoopBeatAbs + 0.01) {
              this._metroLastLoopBeatAbs = beatTime;
              const pos = this._getPositionAt(beatTime + 0.002);
              const barMod = pos % barDur;
              const isDownbeat = sec
                ? barMod < 0.04 || barDur - barMod < 0.04
                : b % 4 === 0;
              this.engine.scheduleMetronomeClick(beatTime, isDownbeat);
              this._scheduleVisualMetronomeTick(beatTime, isDownbeat);
            }
          }
        }

        this._lastScheduledAbs = winEnd;
      }
    }
  }

  _scheduleVisualMetronomeTick(audioTime, isDownbeat) {
    const delayMs = Math.max(0, (audioTime - this.engine.currentTime) * 1000);
    const tid = window.setTimeout(() => {
      this._metroVisualTimers.delete(tid);
      if (this.metronomeEnabled) {
        this.onMetronomeTick(isDownbeat);
      }
    }, delayMs);
    this._metroVisualTimers.add(tid);
  }

  _emit() {
    this.onStateChange({
      state: this.state,
      bpm: this.bpm,
      metronomeEnabled: this.metronomeEnabled,
      syncMode: this.syncMode,
      quantize: this.quantize,
      hasLoop: this.hasLoop,
      canUndo: this.canUndo,
      loopDuration: this.loopDuration,
      metroRunning: this._metroRunning,
    });
  }

  _emitLoopChange(immediate = false) {
    this.onLoopChange({ immediate: Boolean(immediate) });
  }
}
