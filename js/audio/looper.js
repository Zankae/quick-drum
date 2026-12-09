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

export class Looper {
  constructor({ engine, onTriggerPad, onStateChange, onMetronomeTick }) {
    this.engine = engine;
    this.onTriggerPad = onTriggerPad;
    this.onStateChange = onStateChange || (() => {});
    this.onMetronomeTick = onMetronomeTick || (() => {});

    this.state = 'idle'; // idle | armed | recording | closing | playing | paused | overdub
    this.bpm = 116;
    this.metronomeEnabled = false;
    this.syncMode = 'free'; // 'free' (guitar pedal) | 'sync' (DAW bar snap)
    this.quantize = false;

    this.events = []; // { id, padIndex, velocity, rawTime, takeId, recordedInCycle }
    this.loopDuration = 0; // seconds
    this.currentTakeId = 0;
    this._nextEventId = 1;

    // Timing anchors (in AudioContext seconds)
    this.recordStartTime = 0;
    this.closingTargetDuration = 0;
    this.loopStartTime = 0; // Time when cycle 0 of current playback began
    this._lastScheduledAbs = 0;

    // Standalone metronome state (when idle/armed/recording)
    this._metroRunning = false;
    this._metroOrigin = 0;
    this._metroNextBeatIndex = 0;
    this._metroLastLoopBeatAbs = -1;

    this._timerId = null;
    this._lookaheadSec = 0.11;
    this._scheduleIntervalMs = 24;
  }

  get hasLoop() {
    return this.loopDuration > 0 && this.events.length > 0;
  }

  get canUndo() {
    return this.events.length > 0;
  }

  get isPlaying() {
    return this.state === 'playing' || this.state === 'overdub' || this._metroRunning;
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
      const sinceStart = Math.max(0, now - this.loopStartTime);
      const pos = sinceStart % this.loopDuration;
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
    if (this.quantize) {
      const step = (60 / this.bpm) / 4; // 1/16th note
      t = Math.round(t / step) * step;
      if (t >= this.loopDuration - 0.002) t = 0;
    }
    if (t < 0) t = 0;
    if (t >= this.loopDuration) t = t % this.loopDuration;
    return t;
  }

  /**
   * Export snapshot of events with current quantize applied for WAV rendering.
   */
  getExportData() {
    if (!this.hasLoop) return null;
    return {
      bpm: this.bpm,
      duration: this.loopDuration,
      events: this.events
        .map((ev) => ({
          padIndex: ev.padIndex,
          velocity: ev.velocity,
          time: this.getEventOffset(ev),
        }))
        .sort((a, b) => a.time - b.time),
    };
  }

  setBpm(newBpm) {
    const clamped = Math.max(40, Math.min(240, Math.round(newBpm)));
    if (clamped === this.bpm) return;
    const oldBpm = this.bpm;
    this.bpm = clamped;

    // In SYNC mode, proportionally stretch existing loop like a DAW
    if (this.syncMode === 'sync' && this.loopDuration > 0) {
      const ratio = oldBpm / clamped;
      const now = this.engine.ctx ? this.engine.currentTime : 0;

      let phase = 0;
      if (this.state === 'playing' || this.state === 'overdub') {
        phase = ((now - this.loopStartTime) % this.loopDuration) / this.loopDuration;
      }

      this.loopDuration *= ratio;
      for (const ev of this.events) {
        ev.rawTime *= ratio;
      }

      if (this.state === 'playing' || this.state === 'overdub') {
        this.loopStartTime = now - phase * this.loopDuration;
        this._lastScheduledAbs = now;
        this._metroLastLoopBeatAbs = -1;
      }
    }

    // Re-anchor standalone metronome smoothly if running
    if (this._metroRunning && this.engine.ctx) {
      const now = this.engine.currentTime;
      this._metroOrigin = now;
      this._metroNextBeatIndex = 1;
    }

    this._emit();
  }

  setSyncMode(mode) {
    if (mode !== 'free' && mode !== 'sync') return;
    this.syncMode = mode;
    this._emit();
  }

  toggleQuantize() {
    this.quantize = !this.quantize;
    this._emit();
  }

  toggleMetronome() {
    this.metronomeEnabled = !this.metronomeEnabled;
    if (this.metronomeEnabled) {
      if (this.state === 'armed' || this.state === 'recording') {
        this._startStandaloneMetronome(this.state === 'recording' ? this.recordStartTime : null);
      }
    } else {
      if (this.state === 'idle' || this.state === 'paused') {
        this._metroRunning = false;
        this._stopTimerIfIdle();
      }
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
   * Play / Pause Transport Button.
   */
  togglePlayPause() {
    this.engine.ensureContext();
    const now = this.engine.currentTime;

    if (this.state === 'playing' || this.state === 'overdub') {
      this.state = 'paused';
      this._metroRunning = false;
      this._stopTimer();
      this._emit();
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
      this._stopTimer();
      this._emit();
      return;
    }

    // Idle with no loop: toggle standalone metronome if metronome is enabled
    if (this.state === 'idle') {
      if (this._metroRunning) {
        this._metroRunning = false;
        this._stopTimer();
      } else {
        this.metronomeEnabled = true;
        this._startStandaloneMetronome();
      }
      this._emit();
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
      this.events = [
        {
          id: this._nextEventId++,
          padIndex,
          velocity,
          rawTime: 0,
          takeId: 0,
          recordedInCycle: 0,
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
      const rawTime = Math.max(0, now - this.recordStartTime);
      this.events.push({
        id: this._nextEventId++,
        padIndex,
        velocity,
        rawTime,
        takeId: 0,
        recordedInCycle: 0,
      });
      return;
    }

    if (this.state === 'overdub' && this.loopDuration > 0) {
      const elapsed = Math.max(0, now - this.loopStartTime);
      const currentCycle = Math.floor(elapsed / this.loopDuration);
      const offset = elapsed % this.loopDuration;
      this.events.push({
        id: this._nextEventId++,
        padIndex,
        velocity,
        rawTime: offset,
        takeId: this.currentTakeId,
        recordedInCycle: currentCycle,
      });
    }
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
  }

  /**
   * Clear loop completely back to idle.
   */
  clear() {
    this.state = 'idle';
    this.events = [];
    this.loopDuration = 0;
    this.currentTakeId = 0;
    this.closingTargetDuration = 0;
    this._metroRunning = false;
    this._stopTimer();
    this._emit();
  }

  // =========================================================================
  // Internal Scheduling & Loop Boundary Logic
  // =========================================================================

  _closeInitialLoop(now, rawDur) {
    this._metroRunning = false;

    if (this.syncMode === 'free') {
      this.loopDuration = rawDur;
      // Clear recordedInCycle flag for cycle 1+ playback
      for (const ev of this.events) {
        ev.recordedInCycle = -1;
      }
      this._startPlayback(now, 'playing');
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
      this.state = 'closing';
      this._ensureTimer();
      this._emit();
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
      } else {
        ev.recordedInCycle = -1;
      }
    }

    this.state = 'playing';
    this.loopStartTime = cycle1Start;
    this._metroLastLoopBeatAbs = -1;

    // If user closed slightly past t=0 (within 120ms), immediately fire t=0 events so beat 1 isn't missed
    if (overshoot > 0.004 && overshoot < 0.12) {
      for (const ev of this.events) {
        if (ev.recordedInCycle === 0) continue;
        const off = this.getEventOffset(ev);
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
  }

  _startPlayback(startTime, targetState = 'playing') {
    this.state = targetState;
    this.loopStartTime = startTime;
    this._lastScheduledAbs = startTime - 0.0005;
    this._metroLastLoopBeatAbs = -1;
    for (const ev of this.events) {
      ev.recordedInCycle = -1;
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

  _tickScheduler() {
    if (!this.engine.ctx) return;
    const now = this.engine.currentTime;
    const horizon = now + this._lookaheadSec;

    // 1. Handle SYNC bar-closing transition
    if (this.state === 'closing') {
      const boundaryTime = this.recordStartTime + this.closingTargetDuration;
      if (horizon >= boundaryTime) {
        this.loopDuration = this.closingTargetDuration;
        this.closingTargetDuration = 0;
        this._metroRunning = false;
        for (const ev of this.events) {
          if (ev.rawTime >= this.loopDuration) {
            ev.rawTime = ev.rawTime % this.loopDuration;
          }
          ev.recordedInCycle = -1;
        }
        this.state = 'playing';
        this.loopStartTime = boundaryTime;
        this._lastScheduledAbs = boundaryTime - 0.0005;
        this._metroLastLoopBeatAbs = -1;
        this._emit();
      }
    }

    // 2. Standalone metronome (idle play, armed, recording, closing)
    if (this._metroRunning && this.metronomeEnabled) {
      const beatDur = 60 / this.bpm;
      while (true) {
        const beatTime = this._metroOrigin + this._metroNextBeatIndex * beatDur;
        if (beatTime > horizon) break;
        if (beatTime >= now - 0.03) {
          const isDownbeat = this._metroNextBeatIndex % 4 === 0;
          this.engine.scheduleMetronomeClick(beatTime, isDownbeat);
          this._scheduleVisualMetronomeTick(beatTime, isDownbeat);
        }
        this._metroNextBeatIndex += 1;
      }
    }

    // 3. Loop event playback & loop-locked metronome
    if ((this.state === 'playing' || this.state === 'overdub') && this.loopDuration > 0) {
      const winStart = this._lastScheduledAbs;
      const winEnd = horizon;

      if (winEnd > winStart) {
        const startRel = Math.max(0, winStart - this.loopStartTime);
        const endRel = Math.max(0, winEnd - this.loopStartTime);
        const firstCycle = Math.floor(startRel / this.loopDuration);
        const lastCycle = Math.floor(endRel / this.loopDuration);

        for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
          const cycleOrigin = this.loopStartTime + cycle * this.loopDuration;

          for (let i = 0; i < this.events.length; i++) {
            const ev = this.events[i];
            if (ev.recordedInCycle === cycle) continue;
            const offset = this.getEventOffset(ev);
            const evAbs = cycleOrigin + offset;

            if (evAbs > winStart && evAbs <= winEnd) {
              this.onTriggerPad(ev.padIndex, evAbs, ev.velocity, true);
            }
          }
        }

        // Loop-synced Metronome clicks
        if (this.metronomeEnabled) {
          const beatDur = 60 / this.bpm;
          const startBeat = Math.max(0, Math.floor((winStart - this.loopStartTime) / beatDur));
          const endBeat = Math.floor((winEnd - this.loopStartTime) / beatDur);
          for (let b = startBeat; b <= endBeat; b++) {
            const beatTime = this.loopStartTime + b * beatDur;
            if (beatTime > winStart && beatTime <= winEnd && beatTime > this._metroLastLoopBeatAbs + 0.01) {
              this._metroLastLoopBeatAbs = beatTime;
              const isDownbeat = b % 4 === 0;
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
    window.setTimeout(() => {
      if (this.metronomeEnabled) {
        this.onMetronomeTick(isDownbeat);
      }
    }, delayMs);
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
}
