/**
 * Quick Drum — Hardware Groovebox Beat Sequencer UI
 *
 * Tactile multi-bar drum step sequencer (NOT a piano roll!) designed for
 * surgical beat sculpting on iPad, phone, and desktop:
 *  - 1, 2, or 4 Bars (16 / 32 / 64 steps) with auto-duplicating bar expansion
 *  - 4 Pattern Slots (A / B / C / D) with 2-tap pattern Copy
 *  - Authentic MPC Swing (50%–75%) + Humanize + Multi-step Undo
 *  - Per-track Mute (M), Solo (S), Shift (< >), Quick Fill (/4, /2), Audition & Hold-to-Edit Pad
 *  - Swipe-to-paint step grid + aligned 6-mode Fine Control Parameter Lane:
 *      VEL   (10%..100%)
 *      NUDGE (-75%..+75% micro-timing early/late pocket)
 *      ROLL  (1x, 2x, 3x, 4x, 6x ratchet rolls)
 *      PITCH (-12st..+12st per-step tune lock)
 *      PROB  (10%..100% Elektron-style trigger probability)
 *      FILT  (-100% LP .. +100% HP per-step filter lock)
 */

import { isPadPublic, PAD_COLORS, PAD_DISPLAY_NUMBERS } from '../state/presets.js';
import {
  clearPattern,
  clearTrack,
  cloneSequencerState,
  copyPatternToSlot,
  createDefaultStep,
  getActivePattern,
  humanizePattern,
  MAX_NUDGE,
  PATTERN_SLOTS,
  patternHasSteps,
  quickFillTrack,
  ROLL_OPTIONS,
  SEQ_PAD_ORDER,
  setPatternBars,
  shiftTrackSteps,
  STEPS_PER_BAR,
} from '../state/sequencer.js';
import { ICONS } from './icons.js';

const PARAM_MODES = [
  { id: 'vel', label: 'VEL', bipolar: false },
  { id: 'nudge', label: 'NUDGE', bipolar: true },
  { id: 'roll', label: 'ROLL', bipolar: false },
  { id: 'pitch', label: 'PITCH', bipolar: true },
  { id: 'prob', label: 'PROB', bipolar: false },
  { id: 'filter', label: 'FILT', bipolar: true },
];

const MAX_UNDO_HISTORY = 25;
const TRACK_HOLD_EDIT_MS = 460;
const PAGE_HOLD_LOOP_MS = 420;
const SWING_TAP_PRESETS_PCT = [0, 25, 50, 75, 100];

function swingToDisplayPct(internalSwing) {
  const clamped = Math.max(50, Math.min(75, Number(internalSwing) || 50));
  return Math.round(((clamped - 50) / 25) * 100);
}

function displayPctToSwing(displayPct) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(displayPct) || 0)));
  return Math.round((50 + (clamped / 100) * 25) * 100) / 100;
}

function getColorCssVar(colorId) {
  const found = PAD_COLORS.find((c) => c.id === colorId);
  return found ? found.cssVar : '--led-amber';
}

function formatParamValue(mode, step) {
  if (!step || !step.active) return '—';
  switch (mode) {
    case 'vel':
      return `${Math.round((step.vel ?? 0.86) * 100)}%`;
    case 'nudge': {
      const pct = Math.round((step.nudge || 0) * 100);
      return pct === 0 ? '0%' : `${pct > 0 ? '+' : ''}${pct}%`;
    }
    case 'roll':
      return `${step.roll || 1}×`;
    case 'pitch': {
      const st = Math.round(step.pitch || 0);
      return st === 0 ? '0st' : `${st > 0 ? '+' : ''}${st}st`;
    }
    case 'prob':
      return `${Math.round((step.prob ?? 1) * 100)}%`;
    case 'filter': {
      const f = Math.round((step.filter || 0) * 100);
      if (Math.abs(f) < 3) return '0%';
      return f < 0 ? `LP ${Math.abs(f)}%` : `HP ${f}%`;
    }
    default:
      return '';
  }
}

export class SequencerView {
  constructor({
    containerEl,
    state,
    looper,
    getPads,
    onStateChange,
    onTrackMixChange,
    onSectionLoopChange,
    onTogglePlay,
    onToggleMetronome,
    onSetBpm,
    onTapTempo,
    onAuditionPad,
    onEditPad,
    onClose,
    gridDensity = 'auto',
    isHapticsEnabled = () => true,
  }) {
    this.containerEl = containerEl;
    this.state = cloneSequencerState(state);
    this.looper = looper;
    this.getPads = getPads;
    this.onStateChange = onStateChange || (() => {});
    this.onTrackMixChange = onTrackMixChange || (() => {});
    this.onSectionLoopChange = onSectionLoopChange || (() => {});
    this.onTogglePlay = onTogglePlay || (() => {});
    this.onToggleMetronome = onToggleMetronome || (() => {});
    this.onSetBpm = onSetBpm || (() => {});
    this.onTapTempo = onTapTempo || (() => {});
    this.onAuditionPad = onAuditionPad || (() => {});
    this.onEditPad = onEditPad || (() => {});
    this.onClose = onClose || (() => {});
    this.isHapticsEnabled = isHapticsEnabled;
    this._gridDensity = gridDensity === '8' || gridDensity === '16' ? gridDensity : 'auto';

    this._isVisible = false;
    this._selectedPad = 6; // Default to Pad 01 (bottom-left, index 6)
    this._paramMode = 'vel';
    this._pageIndex = 0;
    this._loopPage = null; // Page index armed for continuous bar/section looping
    this._followPlayhead = true;
    this._showAllPads = false;
    this._copyMode = false;
    this._undoStack = [];
    this._rafId = null;
    this._lastPlayheadCol = -1;
    this._stepsPerPage = this._computeStepsPerPage();
    this._activeDragStep = null;

    // Paint gesture state
    this._paintState = null;

    this._buildDOM();
    this._bindEvents();
    this.renderAll();

    window.addEventListener('resize', () => {
      const next = this._computeStepsPerPage();
      if (next !== this._stepsPerPage) {
        this._stepsPerPage = next;
        this._clampPageIndex();
        this._syncSectionLoop();
        this.renderAll();
      }
    });
  }

  setGridDensity(density) {
    const normalized = density === '8' || density === '16' ? density : 'auto';
    if (normalized === this._gridDensity) return;
    this._gridDensity = normalized;
    const next = this._computeStepsPerPage();
    if (next !== this._stepsPerPage) {
      this._stepsPerPage = next;
      this._clampPageIndex();
      this._syncSectionLoop();
      this.renderAll();
    }
  }

  _computeStepsPerPage() {
    if (this._gridDensity === '8') return 8;
    if (this._gridDensity === '16') return 16;
    return window.innerWidth <= 560 ? 8 : 16;
  }

  _getPageCount() {
    const pat = getActivePattern(this.state);
    return Math.max(1, Math.ceil((pat.bars * STEPS_PER_BAR) / this._stepsPerPage));
  }

  _clampPageIndex() {
    const maxPage = this._getPageCount() - 1;
    if (this._pageIndex > maxPage) this._pageIndex = maxPage;
    if (this._pageIndex < 0) this._pageIndex = 0;
  }

  getStartRatio() {
    const pat = getActivePattern(this.state);
    const totalSteps = Math.max(1, pat.bars * STEPS_PER_BAR);
    this._clampPageIndex();
    return Math.min(0.9999, (this._pageIndex * this._stepsPerPage) / totalSteps);
  }

  getSectionLoopRange() {
    const pageCount = this._getPageCount();
    if (this._loopPage === null || pageCount <= 1 || this._loopPage >= pageCount) {
      return null;
    }
    const pat = getActivePattern(this.state);
    const totalSteps = Math.max(1, pat.bars * STEPS_PER_BAR);
    const startRatio = (this._loopPage * this._stepsPerPage) / totalSteps;
    const endRatio = Math.min(1, ((this._loopPage + 1) * this._stepsPerPage) / totalSteps);
    return endRatio - startRatio > 0.001 ? { startRatio, endRatio } : null;
  }

  _syncSectionLoop() {
    const pageCount = this._getPageCount();
    if (this._loopPage !== null && (pageCount <= 1 || this._loopPage >= pageCount)) {
      this._loopPage = null;
    }
    this.onSectionLoopChange(this.getSectionLoopRange());
  }

  _pushUndoSnapshot() {
    this._undoStack.push(cloneSequencerState(this.state));
    if (this._undoStack.length > MAX_UNDO_HISTORY) {
      this._undoStack.shift();
    }
    this._syncUndoBtn();
  }

  get canUndo() {
    return this._undoStack.length > 0;
  }

  undo() {
    if (!this._undoStack.length) return false;
    this.state = this._undoStack.pop();
    this._clampPageIndex();
    this._syncSectionLoop();
    this.renderAll();
    this.onTrackMixChange(this.state.muted, this.state.soloed);
    this.onStateChange(this.state, { preservePhase: true });
    return true;
  }

  setState(nextState, { clearUndo = false } = {}) {
    this.state = cloneSequencerState(nextState);
    if (clearUndo) {
      this._undoStack = [];
      this._loopPage = null;
    }
    this._copyMode = false;
    this._ensureSelectedPadVisible();
    this._clampPageIndex();
    this._syncSectionLoop();
    this.renderAll();
  }

  refreshPads() {
    this._ensureSelectedPadVisible();
    this.renderAll();
  }

  setVisible(visible) {
    this._isVisible = Boolean(visible);
    if (this._isVisible) {
      const next = this._computeStepsPerPage();
      if (next !== this._stepsPerPage) {
        this._stepsPerPage = next;
        this._clampPageIndex();
        this._syncSectionLoop();
      }
      this._ensureSelectedPadVisible();
      this.renderAll();
      this.syncTransportState();
      this._syncPlayheadLoop();
    } else {
      this._copyMode = false;
      this._stopPlayheadLoop();
    }
  }

  syncTransportState() {
    if (!this.playBtn) return;
    const isPlaying = this.looper.state === 'playing' || this.looper.state === 'overdub';
    this.playBtn.innerHTML = isPlaying ? ICONS.pause : ICONS.play;
    this.playBtn.classList.toggle('is-playing', isPlaying);
    this.playBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');

    if (this.metroBtn) {
      const metroOn = Boolean(this.looper.metronomeEnabled);
      this.metroBtn.classList.toggle('is-active', metroOn);
      this.metroBtn.setAttribute('aria-pressed', String(metroOn));
      if (!metroOn) {
        if (this._metroFlashTimer) {
          window.clearTimeout(this._metroFlashTimer);
          this._metroFlashTimer = null;
        }
        this.metroBtn.classList.remove('is-metro-tick');
      }
    }

    if (this.bpmValEl) {
      this.bpmValEl.textContent = String(this.looper.bpm);
    }

    if (this._isVisible) {
      this._syncPlayheadLoop();
    }
  }

  flashMetronome() {
    if (!this.metroBtn || !this._isVisible || !this.looper.metronomeEnabled) return;
    this.metroBtn.classList.add('is-metro-tick');
    if (this._metroFlashTimer) window.clearTimeout(this._metroFlashTimer);
    this._metroFlashTimer = window.setTimeout(() => {
      this._metroFlashTimer = null;
      this.metroBtn.classList.remove('is-metro-tick');
    }, 90);
  }

  _ensureSelectedPadVisible() {
    const pads = this.getPads();
    const loadedIndices = SEQ_PAD_ORDER.filter((idx) => pads[idx] && pads[idx].sourceType !== 'empty');
    if (loadedIndices.length > 0 && !this._showAllPads) {
      if (!loadedIndices.includes(this._selectedPad)) {
        this._selectedPad = loadedIndices[0];
      }
    }
  }

  _getVisiblePadIndices() {
    const pads = this.getPads();
    if (this._showAllPads) return SEQ_PAD_ORDER;
    const loaded = SEQ_PAD_ORDER.filter((idx) => pads[idx] && pads[idx].sourceType !== 'empty');
    return loaded.length > 0 ? loaded : SEQ_PAD_ORDER;
  }

  _buildDOM() {
    this.containerEl.innerHTML = `
      <div class="seq-shell" id="seq-shell">
        <div class="seq-collapse-bar" id="seq-collapse-bar" role="button" tabindex="0" aria-label="Return to Drum Pads">
          <span class="seq-collapse-pill" aria-hidden="true"></span>
          <span class="seq-collapse-hint" aria-hidden="true">PADS</span>
        </div>

        <div class="seq-toolbar">
          <div class="seq-tool-group">
            <button type="button" class="seq-play-btn" id="seq-play-btn" aria-label="Play">${ICONS.play}</button>
            <button type="button" class="seq-icon-btn" id="seq-metro-btn" aria-label="Metronome" aria-pressed="false">${ICONS.metronome}</button>
            <div class="seq-bpm-pill" id="seq-bpm-pill" role="button" tabindex="0" aria-label="BPM drag or tap tempo">
              <span class="seq-bpm-val" id="seq-bpm-val">116</span>
              <span class="seq-bpm-unit">BPM</span>
            </div>

            <div class="seq-slot-group" id="seq-slot-group" role="group" aria-label="Pattern Slots">
              ${PATTERN_SLOTS.map(
                (s) =>
                  `<button type="button" class="seq-slot-btn" data-slot="${s}" aria-pressed="false"><span>${s}</span><i class="seq-slot-dot" aria-hidden="true"></i></button>`
              ).join('')}
              <button type="button" class="seq-copy-btn" id="seq-copy-btn" aria-pressed="false" title="Copy current pattern to another slot">CPY</button>
            </div>
          </div>

          <div class="seq-tool-group is-right">
            <div class="seq-bars-group" id="seq-bars-group" role="group" aria-label="Pattern Length">
              <button type="button" class="seq-bars-btn" data-bars="1">1B</button>
              <button type="button" class="seq-bars-btn" data-bars="2">2B</button>
              <button type="button" class="seq-bars-btn" data-bars="4">4B</button>
            </div>

            <button type="button" class="seq-swing-pill" id="seq-swing-pill" aria-label="MPC Swing amount">
              <span class="seq-swing-lbl">SWG</span>
              <span class="seq-swing-val" id="seq-swing-val">0%</span>
            </button>

            <button type="button" class="seq-util-btn" id="seq-hum-btn" title="Humanize groove (subtle velocity & timing feel)">HUM</button>
            <button type="button" class="seq-util-btn" id="seq-undo-btn" aria-label="Undo" disabled>${ICONS.undo}</button>
            <button type="button" class="seq-util-btn is-danger" id="seq-clear-btn" aria-label="Clear Pattern">${ICONS.clear}</button>
            <button type="button" class="seq-util-btn" id="seq-all-btn" aria-pressed="false" title="Show all 9 pads">ALL</button>
          </div>
        </div>

        <div class="seq-grid-card">
          <div class="seq-page-bar" id="seq-page-bar">
            <div class="seq-page-tabs" id="seq-page-tabs" role="tablist" aria-label="Pattern Bar Pages"></div>
            <button type="button" class="seq-follow-btn" id="seq-follow-btn" aria-pressed="true" title="Auto-follow playhead across bars">FOLLOW</button>
          </div>

          <div class="seq-ruler-row">
            <div class="seq-ruler-label" id="seq-ruler-label"></div>
            <div class="seq-ruler-steps" id="seq-ruler-steps"></div>
          </div>

          <div class="seq-tracks" id="seq-tracks"></div>
        </div>

        <div class="seq-param-dock" id="seq-param-dock">
          <div class="seq-param-header">
            <div class="seq-param-track-id">
              <span class="seq-param-led" id="seq-param-led"></span>
              <span class="seq-param-track-name" id="seq-param-track-name">PAD 01</span>
              <span class="seq-param-cloud" id="seq-param-cloud" aria-hidden="true">${ICONS.publicCloud}</span>
            </div>

            <div class="seq-param-tabs" id="seq-param-tabs" role="tablist" aria-label="Step Fine Control">
              ${PARAM_MODES.map(
                (m) =>
                  `<button type="button" class="seq-param-tab" data-mode="${m.id}" role="tab" aria-selected="false">${m.label}</button>`
              ).join('')}
            </div>

            <span class="seq-param-readout" id="seq-param-readout">DRAG BARS</span>

            <div class="seq-track-tools">
              <button type="button" class="seq-mini-btn" id="seq-shift-left" title="Shift track left 1 step">&lsaquo;</button>
              <button type="button" class="seq-mini-btn" id="seq-shift-right" title="Shift track right 1 step">&rsaquo;</button>
              <button type="button" class="seq-mini-btn" id="seq-fill-4" title="Fill quarter notes (/4)">/4</button>
              <button type="button" class="seq-mini-btn" id="seq-fill-2" title="Fill eighth notes (/2)">/2</button>
              <button type="button" class="seq-mini-btn is-danger" id="seq-clr-track" title="Clear selected track">CLR</button>
            </div>
          </div>

          <div class="seq-param-body">
            <div class="seq-param-gutter" id="seq-param-gutter">
              <span class="seq-gutter-top" id="seq-gutter-top">100%</span>
              <span class="seq-gutter-mid" id="seq-gutter-mid"></span>
              <span class="seq-gutter-bot" id="seq-gutter-bot">0%</span>
            </div>
            <div class="seq-param-bars" id="seq-param-bars"></div>
          </div>
        </div>
      </div>
    `;

    this.shellEl = this.containerEl.querySelector('#seq-shell');
    this.collapseBar = this.containerEl.querySelector('#seq-collapse-bar');
    this.playBtn = this.containerEl.querySelector('#seq-play-btn');
    this.metroBtn = this.containerEl.querySelector('#seq-metro-btn');
    this.bpmPill = this.containerEl.querySelector('#seq-bpm-pill');
    this.bpmValEl = this.containerEl.querySelector('#seq-bpm-val');
    this.slotBtns = Array.from(this.containerEl.querySelectorAll('.seq-slot-btn'));
    this.copyBtn = this.containerEl.querySelector('#seq-copy-btn');
    this.barsBtns = Array.from(this.containerEl.querySelectorAll('.seq-bars-btn'));
    this.swingPill = this.containerEl.querySelector('#seq-swing-pill');
    this.swingValEl = this.containerEl.querySelector('#seq-swing-val');
    this.humBtn = this.containerEl.querySelector('#seq-hum-btn');
    this.undoBtn = this.containerEl.querySelector('#seq-undo-btn');
    this.clearBtn = this.containerEl.querySelector('#seq-clear-btn');
    this.allBtn = this.containerEl.querySelector('#seq-all-btn');

    this.pageBarEl = this.containerEl.querySelector('#seq-page-bar');
    this.pageTabsEl = this.containerEl.querySelector('#seq-page-tabs');
    this.followBtn = this.containerEl.querySelector('#seq-follow-btn');
    this.rulerLabelEl = this.containerEl.querySelector('#seq-ruler-label');
    this.rulerStepsEl = this.containerEl.querySelector('#seq-ruler-steps');
    this.tracksEl = this.containerEl.querySelector('#seq-tracks');

    this.paramLedEl = this.containerEl.querySelector('#seq-param-led');
    this.paramTrackNameEl = this.containerEl.querySelector('#seq-param-track-name');
    this.paramCloudEl = this.containerEl.querySelector('#seq-param-cloud');
    this.paramTabBtns = Array.from(this.containerEl.querySelectorAll('.seq-param-tab'));
    this.paramReadoutEl = this.containerEl.querySelector('#seq-param-readout');
    this.shiftLeftBtn = this.containerEl.querySelector('#seq-shift-left');
    this.shiftRightBtn = this.containerEl.querySelector('#seq-shift-right');
    this.fill4Btn = this.containerEl.querySelector('#seq-fill-4');
    this.fill2Btn = this.containerEl.querySelector('#seq-fill-2');
    this.clrTrackBtn = this.containerEl.querySelector('#seq-clr-track');
    this.gutterTopEl = this.containerEl.querySelector('#seq-gutter-top');
    this.gutterMidEl = this.containerEl.querySelector('#seq-gutter-mid');
    this.gutterBotEl = this.containerEl.querySelector('#seq-gutter-bot');
    this.paramBarsEl = this.containerEl.querySelector('#seq-param-bars');
  }

  _bindEvents() {
    // Prevent iPadOS / iOS Safari double-tap-and-hold magnifier loupe ("förstoringsglas"),
    // text selection, and double-tap zoom across the entire sequencer page while preserving
    // responsive single-click button taps across both iPadOS Safari and Android Chrome,
    // plus native scroll only when track list / page tabs actually overflow.
    let lastTouchStartAt = 0;
    let tapBtn = null;
    let tapTouchId = null;
    let tapStartX = 0;
    let tapStartY = 0;
    let tapMoved = false;
    let nativeClickHandledTap = false;
    let suppressNativeClickUntil = 0;

    // Android Chrome (Blink) can still dispatch a trusted native click after touchend even when
    // touchstart called preventDefault(). Swallow that duplicate trusted click right after our
    // synthetic touchend btn.click() so toggle buttons (Play/Pause, Metronome, Mute/Solo, etc.)
    // never fire twice on phones while staying instant for rapid taps.
    this.containerEl.addEventListener(
      'click',
      (e) => {
        if (!e.isTrusted) return;
        if (performance.now() <= suppressNativeClickUntil) {
          e.preventDefault();
          e.stopImmediatePropagation();
          suppressNativeClickUntil = 0;
          return;
        }
        if (tapTouchId !== null) {
          nativeClickHandledTap = true;
        }
      },
      true
    );

    this.containerEl.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType !== 'touch') {
          suppressNativeClickUntil = 0;
        }
      },
      true
    );

    this.containerEl.addEventListener(
      'keydown',
      () => {
        suppressNativeClickUntil = 0;
      },
      true
    );

    this.containerEl.addEventListener(
      'touchstart',
      (e) => {
        const now = performance.now();
        const isRapidRepeat = now - lastTouchStartAt < 480;
        lastTouchStartAt = now;

        const target = e.target;
        const canScrollTracks =
          Boolean(target?.closest?.('.seq-track-head')) &&
          this.tracksEl &&
          this.tracksEl.scrollHeight > this.tracksEl.clientHeight + 2;
        const canScrollTabs =
          Boolean(target?.closest?.('.seq-page-tabs')) &&
          this.pageTabsEl &&
          this.pageTabsEl.scrollWidth > this.pageTabsEl.clientWidth + 2;

        // Allow native single-finger scrolling only inside overflowing scroll areas on first touch
        if ((canScrollTracks || canScrollTabs) && e.touches.length === 1 && !isRapidRepeat) {
          tapBtn = null;
          tapTouchId = null;
          nativeClickHandledTap = false;
          suppressNativeClickUntil = 0;
          return;
        }

        e.preventDefault();

        // Since preventDefault() on touchstart suppresses synthetic click events on iOS/iPadOS,
        // dispatch a clean single click on touchend for click-driven buttons (and block any
        // duplicate native click Android Chrome may still synthesize).
        if (e.changedTouches.length === 1) {
          const btn = target?.closest?.('button');
          if (
            btn &&
            !btn.disabled &&
            !btn.classList.contains('seq-step') &&
            btn !== this.swingPill
          ) {
            const t = e.changedTouches[0];
            tapBtn = btn;
            tapTouchId = t.identifier;
            tapStartX = t.clientX;
            tapStartY = t.clientY;
            tapMoved = false;
            nativeClickHandledTap = false;
          } else {
            tapBtn = null;
            tapTouchId = null;
            nativeClickHandledTap = false;
          }
        }
      },
      { passive: false }
    );

    this.containerEl.addEventListener(
      'touchmove',
      (e) => {
        if (tapTouchId === null) return;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === tapTouchId) {
            const dx = t.clientX - tapStartX;
            const dy = t.clientY - tapStartY;
            if (dx * dx + dy * dy > 484) {
              tapMoved = true;
            }
            break;
          }
        }
      },
      { passive: true }
    );

    const endTouchTap = (e, cancelled = false) => {
      if (tapTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === tapTouchId) {
          const btn = tapBtn;
          const moved = tapMoved;
          const alreadyClicked = nativeClickHandledTap;
          tapBtn = null;
          tapTouchId = null;
          tapMoved = false;
          nativeClickHandledTap = false;
          if (!cancelled && !moved && !alreadyClicked && btn && !btn.disabled && btn.isConnected) {
            if (e.cancelable) {
              e.preventDefault();
            }
            suppressNativeClickUntil = performance.now() + 500;
            btn.click();
          }
          break;
        }
      }
    };

    this.containerEl.addEventListener('touchend', (e) => endTouchTap(e, false), { passive: false });
    this.containerEl.addEventListener('touchcancel', (e) => endTouchTap(e, true), { passive: true });
    this.containerEl.addEventListener('dblclick', (e) => e.preventDefault());

    // Swipe down or tap collapse bar to return smoothly to Pads
    let collapsePointerId = null;
    let collapseStartY = 0;
    let collapseDragged = false;

    this.collapseBar.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      collapsePointerId = e.pointerId;
      collapseStartY = e.clientY;
      collapseDragged = false;
      try {
        this.collapseBar.setPointerCapture(collapsePointerId);
      } catch (_) {}
    });

    this.collapseBar.addEventListener('pointermove', (e) => {
      if (collapsePointerId !== e.pointerId) return;
      const dy = e.clientY - collapseStartY;
      if (dy > 6) {
        collapseDragged = true;
        const shift = Math.min(72, dy * 0.55);
        this.shellEl.style.transform = `translateY(${shift.toFixed(1)}px)`;
      }
      if (dy >= 42) {
        collapsePointerId = null;
        this.shellEl.style.transform = '';
        this.onClose();
      }
    });

    const endCollapse = (e) => {
      if (collapsePointerId !== e.pointerId) return;
      collapsePointerId = null;
      this.shellEl.style.transform = '';
      if (!collapseDragged) {
        this.onClose();
      }
    };
    this.collapseBar.addEventListener('pointerup', endCollapse);
    this.collapseBar.addEventListener('pointercancel', endCollapse);
    this.collapseBar.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.onClose();
      }
    });

    // Transport buttons (start playback from the currently viewed bar/section!)
    this.playBtn.addEventListener('click', () => this.onTogglePlay(this.getStartRatio()));
    this.metroBtn.addEventListener('click', () => this.onToggleMetronome());

    // BPM scrub / tap tempo pill
    let bpmPid = null;
    let bpmStartY = 0;
    let bpmStartVal = 116;
    let bpmDragged = false;
    this.bpmPill.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      bpmPid = e.pointerId;
      bpmStartY = e.clientY;
      bpmStartVal = this.looper.bpm;
      bpmDragged = false;
      try {
        this.bpmPill.setPointerCapture(bpmPid);
      } catch (_) {}
      this.bpmPill.classList.add('is-dragging');
    });
    this.bpmPill.addEventListener('pointermove', (e) => {
      if (bpmPid !== e.pointerId) return;
      const dy = bpmStartY - e.clientY;
      if (Math.abs(dy) > 5) bpmDragged = true;
      if (bpmDragged) {
        this.onSetBpm(bpmStartVal + Math.round(dy / 4));
      }
    });
    const endBpm = (e) => {
      if (bpmPid !== e.pointerId) return;
      bpmPid = null;
      this.bpmPill.classList.remove('is-dragging');
      if (!bpmDragged) {
        this.onTapTempo();
      }
    };
    this.bpmPill.addEventListener('pointerup', endBpm);
    this.bpmPill.addEventListener('pointercancel', endBpm);

    // Pattern Slots A / B / C / D + Copy
    this.copyBtn.addEventListener('click', () => {
      this._copyMode = !this._copyMode;
      this._syncHeaderControls();
    });

    for (const btn of this.slotBtns) {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.slot;
        if (this._copyMode) {
          this._copyMode = false;
          if (slot !== this.state.activeSlot) {
            this._pushUndoSnapshot();
            copyPatternToSlot(this.state, this.state.activeSlot, slot);
            this.state.activeSlot = slot;
            this._loopPage = null;
            this._clampPageIndex();
            this._syncSectionLoop();
            this.renderAll();
            this.onStateChange(this.state, { preservePhase: true, statusWord: `COPIED → ${slot}` });
          } else {
            this._syncHeaderControls();
          }
          return;
        }
        if (slot === this.state.activeSlot) return;
        this.state.activeSlot = slot;
        this._loopPage = null;
        this._clampPageIndex();
        this._syncSectionLoop();
        this.renderAll();
        this.onStateChange(this.state, { preservePhase: true });
      });
    }

    // Bar length selector (1B / 2B / 4B)
    for (const btn of this.barsBtns) {
      btn.addEventListener('click', () => {
        const nextBars = Number(btn.dataset.bars);
        const pat = getActivePattern(this.state);
        if (pat.bars === nextBars) return;
        this._pushUndoSnapshot();
        setPatternBars(pat, nextBars);
        this._clampPageIndex();
        this._syncSectionLoop();
        this.renderAll();
        this.onStateChange(this.state, { preservePhase: true });
      });
    }

    // MPC Swing vertical drag (0%..100% display -> 50..75 MPC feel) + tap cycle + double-tap reset
    let swgPid = null;
    let swgStartY = 0;
    let swgStartPct = 0;
    let swgDragged = false;
    let swgLastTap = 0;
    let swgPushedUndo = false;

    this.swingPill.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const now = performance.now();
      const pat = getActivePattern(this.state);
      if (now - swgLastTap < 280) {
        swgLastTap = 0;
        if (swingToDisplayPct(pat.swing) !== 0) {
          this._pushUndoSnapshot();
          pat.swing = 50;
          this._syncHeaderControls();
          this.onStateChange(this.state, { preservePhase: true });
        }
        return;
      }
      swgLastTap = now;
      swgPid = e.pointerId;
      swgStartY = e.clientY;
      swgStartPct = swingToDisplayPct(pat.swing);
      swgDragged = false;
      swgPushedUndo = false;
      try {
        this.swingPill.setPointerCapture(swgPid);
      } catch (_) {}
      this.swingPill.classList.add('is-dragging');
    });

    this.swingPill.addEventListener('pointermove', (e) => {
      if (swgPid !== e.pointerId) return;
      const dy = swgStartY - e.clientY;
      if (Math.abs(dy) > 4) swgDragged = true;
      if (!swgDragged) return;
      const pat = getActivePattern(this.state);
      const nextPct = Math.max(0, Math.min(100, Math.round(swgStartPct + dy / 2)));
      const nextInternal = displayPctToSwing(nextPct);
      if (nextInternal !== pat.swing) {
        if (!swgPushedUndo) {
          this._pushUndoSnapshot();
          swgPushedUndo = true;
        }
        pat.swing = nextInternal;
        this._syncHeaderControls();
        this.onStateChange(this.state, { preservePhase: true });
      }
    });

    const endSwing = (e) => {
      if (swgPid !== e.pointerId) return;
      swgPid = null;
      this.swingPill.classList.remove('is-dragging');
      if (!swgDragged) {
        const pat = getActivePattern(this.state);
        const curPct = swingToDisplayPct(pat.swing);
        this._pushUndoSnapshot();
        const nextPresetPct = SWING_TAP_PRESETS_PCT.find((v) => v > curPct) ?? SWING_TAP_PRESETS_PCT[0];
        pat.swing = displayPctToSwing(nextPresetPct);
        this._syncHeaderControls();
        this.onStateChange(this.state, { preservePhase: true });
      }
    };
    this.swingPill.addEventListener('pointerup', endSwing);
    this.swingPill.addEventListener('pointercancel', endSwing);

    // Humanize, Undo, Clear Pattern, Show All Pads
    this.humBtn.addEventListener('click', () => {
      const pat = getActivePattern(this.state);
      if (!patternHasSteps(pat)) return;
      this._pushUndoSnapshot();
      humanizePattern(pat);
      this.renderGridAndParams();
      this.onStateChange(this.state, { preservePhase: true, statusWord: 'HUMANIZED' });
    });

    this.undoBtn.addEventListener('click', () => this.undo());

    this.clearBtn.addEventListener('click', () => {
      const pat = getActivePattern(this.state);
      if (!patternHasSteps(pat)) return;
      this._pushUndoSnapshot();
      clearPattern(pat);
      this._loopPage = null;
      this._syncSectionLoop();
      this.renderAll();
      this.onStateChange(this.state, { preservePhase: true, statusWord: 'CLEARED' });
    });

    this.allBtn.addEventListener('click', () => {
      this._showAllPads = !this._showAllPads;
      this._ensureSelectedPadVisible();
      this.renderAll();
    });

    this.followBtn.addEventListener('click', () => {
      this._followPlayhead = !this._followPlayhead;
      this._renderPageControlsAndRuler();
      if (this._followPlayhead) {
        this._updatePlayheadHighlight();
      }
    });

    // Parameter Mode Tabs (VEL / NUDGE / ROLL / PITCH / PROB / FILT)
    for (const btn of this.paramTabBtns) {
      btn.addEventListener('click', () => {
        this._paramMode = btn.dataset.mode;
        this._renderParamLane();
      });
    }

    // Selected Track Micro-Tools (< > /4 /2 CLR)
    this.shiftLeftBtn.addEventListener('click', () => {
      const pat = getActivePattern(this.state);
      this._pushUndoSnapshot();
      shiftTrackSteps(pat, this._selectedPad, -1);
      this.renderGridAndParams();
      this.onStateChange(this.state, { preservePhase: true });
    });

    this.shiftRightBtn.addEventListener('click', () => {
      const pat = getActivePattern(this.state);
      this._pushUndoSnapshot();
      shiftTrackSteps(pat, this._selectedPad, 1);
      this.renderGridAndParams();
      this.onStateChange(this.state, { preservePhase: true });
    });

    this.fill4Btn.addEventListener('click', () => {
      const pat = getActivePattern(this.state);
      this._pushUndoSnapshot();
      quickFillTrack(pat, this._selectedPad, 4);
      this.renderGridAndParams();
      this.onStateChange(this.state, { preservePhase: true });
    });

    this.fill2Btn.addEventListener('click', () => {
      const pat = getActivePattern(this.state);
      this._pushUndoSnapshot();
      quickFillTrack(pat, this._selectedPad, 2);
      this.renderGridAndParams();
      this.onStateChange(this.state, { preservePhase: true });
    });

    this.clrTrackBtn.addEventListener('click', () => {
      const pat = getActivePattern(this.state);
      this._pushUndoSnapshot();
      clearTrack(pat, this._selectedPad);
      this.renderGridAndParams();
      this.onStateChange(this.state, { preservePhase: true });
    });

    // Unified Interactive Pointer Handling for the 16-column Parameter Lane
    this._bindParamLanePointer();
  }

  _bindParamLanePointer() {
    let pid = null;
    let pushedUndo = false;
    let lastTapCol = -1;
    let lastTapTime = 0;

    const applyAtPoint = (clientX, clientY, isInitialDown = false) => {
      const rect = this.paramBarsEl.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;

      const cols = this._stepsPerPage;
      const colFloat = ((clientX - rect.left) / rect.width) * cols;
      const col = Math.max(0, Math.min(cols - 1, Math.floor(colFloat)));
      const stepIdx = this._pageIndex * cols + col;
      const pat = getActivePattern(this.state);
      if (stepIdx >= pat.bars * STEPS_PER_BAR) return;

      const relY = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
      const track = pat.tracks[this._selectedPad];
      let step = track.steps[stepIdx];

      // Double-tap resets parameter back to clean default
      if (isInitialDown) {
        const now = performance.now();
        if (col === lastTapCol && now - lastTapTime < 280 && step && step.active) {
          lastTapTime = 0;
          lastTapCol = -1;
          this._pushUndoSnapshot();
          if (this._paramMode === 'vel') step.vel = 0.86;
          else if (this._paramMode === 'nudge') step.nudge = 0;
          else if (this._paramMode === 'roll') {
            step.roll = 1;
            delete step.subHits;
          } else if (this._paramMode === 'pitch') step.pitch = 0;
          else if (this._paramMode === 'prob') step.prob = 1;
          else if (this._paramMode === 'filter') step.filter = 0;
          this._activeDragStep = stepIdx;
          this._updateSingleStepVisual(this._selectedPad, stepIdx);
          this._updateParamColVisual(col, step);
          this._updateParamReadout(stepIdx, step);
          this.onStateChange(this.state, { preservePhase: true });
          return 'reset';
        }
        lastTapTime = now;
        lastTapCol = col;
      }

      // In VEL mode, dragging an inactive step activates it cleanly!
      if (!step || !step.active) {
        if (this._paramMode !== 'vel') {
          this._updateParamReadout(stepIdx, null);
          return;
        }
        if (!pushedUndo) {
          this._pushUndoSnapshot();
          pushedUndo = true;
        }
        step = createDefaultStep({ vel: 0.1 + relY * 0.9 });
        track.steps[stepIdx] = step;
      } else {
        if (!pushedUndo) {
          this._pushUndoSnapshot();
          pushedUndo = true;
        }
        if (this._paramMode === 'vel') {
          step.vel = Math.max(0.1, Math.min(1.0, 0.1 + relY * 0.9));
        } else if (this._paramMode === 'nudge') {
          let raw = (relY * 2 - 1) * MAX_NUDGE;
          if (Math.abs(raw) < 0.04) raw = 0; // crisp center snap
          step.nudge = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, raw));
        } else if (this._paramMode === 'roll') {
          const idx = Math.min(ROLL_OPTIONS.length - 1, Math.floor(relY * ROLL_OPTIONS.length));
          step.roll = ROLL_OPTIONS[idx];
          delete step.subHits;
        } else if (this._paramMode === 'pitch') {
          const st = Math.round((relY * 2 - 1) * 12);
          step.pitch = Math.max(-12, Math.min(12, st));
        } else if (this._paramMode === 'prob') {
          const p = Math.round((0.1 + relY * 0.9) * 20) / 20; // 5% increments
          step.prob = Math.max(0.1, Math.min(1.0, p));
        } else if (this._paramMode === 'filter') {
          let f = relY * 2 - 1;
          if (Math.abs(f) < 0.06) f = 0; // crisp center snap
          step.filter = Math.max(-1, Math.min(1, f));
        }
      }

      this._activeDragStep = stepIdx;
      this._updateSingleStepVisual(this._selectedPad, stepIdx);
      this._updateParamColVisual(col, step);
      this._updateParamReadout(stepIdx, step);
      this.onStateChange(this.state, { preservePhase: true });
      return 'edited';
    };

    this.paramBarsEl.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      pid = e.pointerId;
      pushedUndo = false;
      try {
        this.paramBarsEl.setPointerCapture(pid);
      } catch (_) {}
      const res = applyAtPoint(e.clientX, e.clientY, true);
      if (res === 'reset') {
        pid = null;
      }
    });

    this.paramBarsEl.addEventListener('pointermove', (e) => {
      if (pid !== e.pointerId) return;
      e.preventDefault();
      applyAtPoint(e.clientX, e.clientY, false);
    });

    const endParamDrag = (e) => {
      if (pid !== e.pointerId) return;
      pid = null;
      pushedUndo = false;
      this._activeDragStep = null;
    };
    this.paramBarsEl.addEventListener('pointerup', endParamDrag);
    this.paramBarsEl.addEventListener('pointercancel', endParamDrag);
  }

  _updateParamReadout(stepIdx, step) {
    if (!this.paramReadoutEl) return;
    if (stepIdx === null || stepIdx === undefined) {
      this.paramReadoutEl.textContent = 'DRAG BARS';
      return;
    }
    const modeObj = PARAM_MODES.find((m) => m.id === this._paramMode) || PARAM_MODES[0];
    const stepNum = String(stepIdx + 1).padStart(2, '0');
    const valStr = formatParamValue(this._paramMode, step);
    this.paramReadoutEl.textContent = `S${stepNum} · ${modeObj.label} ${valStr}`;
  }

  _syncUndoBtn() {
    if (this.undoBtn) {
      this.undoBtn.disabled = this._undoStack.length === 0;
    }
  }

  _syncHeaderControls() {
    const pat = getActivePattern(this.state);

    for (const btn of this.slotBtns) {
      const slot = btn.dataset.slot;
      const active = slot === this.state.activeSlot;
      const occupied = patternHasSteps(this.state.patterns[slot]);
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('has-steps', occupied);
      btn.classList.toggle('is-copy-target', this._copyMode && !active);
      btn.setAttribute('aria-pressed', String(active));
    }

    this.copyBtn.classList.toggle('is-active', this._copyMode);
    this.copyBtn.setAttribute('aria-pressed', String(this._copyMode));

    for (const btn of this.barsBtns) {
      const bars = Number(btn.dataset.bars);
      btn.classList.toggle('is-active', pat.bars === bars);
    }

    const swingPct = swingToDisplayPct(pat.swing);
    this.swingValEl.textContent = `${swingPct}%`;
    this.swingPill.style.setProperty('--swing-pct', `${swingPct}%`);
    this.swingPill.style.setProperty('--swing-bg-mix', `${(swingPct * 0.1).toFixed(2)}%`);
    this.swingPill.style.setProperty('--swing-border-mix', `${(swingPct * 0.48).toFixed(2)}%`);
    this.swingPill.classList.toggle('is-active', swingPct > 0);

    const hasSteps = patternHasSteps(pat);
    this.humBtn.disabled = !hasSteps;
    this.clearBtn.disabled = !hasSteps;
    this._syncUndoBtn();

    const pads = this.getPads();
    const loadedCount = pads.filter((p) => p && p.sourceType !== 'empty').length;
    this.allBtn.hidden = loadedCount === 0 || loadedCount === 9;
    this.allBtn.classList.toggle('is-active', this._showAllPads);
    this.allBtn.setAttribute('aria-pressed', String(this._showAllPads));
  }

  renderAll() {
    this._syncHeaderControls();
    this._renderPageControlsAndRuler();
    this.renderGridAndParams();
  }

  renderGridAndParams() {
    this._syncHeaderControls();
    this._renderTracks();
    this._renderParamLane();
    this._lastPlayheadCol = -1;
    this._updatePlayheadHighlight();
  }

  _renderPageControlsAndRuler() {
    const pat = getActivePattern(this.state);
    const pageCount = this._getPageCount();
    const cols = this._stepsPerPage;
    this._clampPageIndex();

    const showPageBar = pageCount > 1;
    this.pageBarEl.hidden = !showPageBar;
    this.pageTabsEl.innerHTML = '';

    if (this._loopPage !== null && (!showPageBar || this._loopPage >= pageCount)) {
      this._loopPage = null;
      this.onSectionLoopChange(null);
    }

    if (showPageBar) {
      for (let p = 0; p < pageCount; p++) {
        const isActive = p === this._pageIndex;
        const isLooped = p === this._loopPage;
        const item = document.createElement('div');
        item.className = `seq-page-item${isLooped ? ' is-looped' : ''}`;

        const loopTag = document.createElement('span');
        loopTag.className = 'seq-page-loop-tag';
        loopTag.setAttribute('aria-hidden', 'true');
        loopTag.textContent = 'LOOP';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `seq-page-btn${isActive ? ' is-active' : ''}${isLooped ? ' is-looped' : ''}`;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(isActive));
        btn.title = 'Tap to view · Hold to loop this bar';
        if (cols === 8) {
          const barNum = Math.floor(p / 2) + 1;
          const half = (p % 2) + 1;
          btn.textContent = `${barNum}.${half}`;
        } else {
          btn.textContent = `BAR ${p + 1}`;
        }

        let holdTimer = null;
        let holdTriggered = false;
        let startX = 0;
        let startY = 0;
        const cancelHold = () => {
          if (holdTimer !== null) {
            window.clearTimeout(holdTimer);
            holdTimer = null;
          }
          btn.classList.remove('is-holding');
        };

        btn.addEventListener('pointerdown', (e) => {
          if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
          cancelHold();
          holdTriggered = false;
          startX = e.clientX;
          startY = e.clientY;
          btn.classList.add('is-holding');
          holdTimer = window.setTimeout(() => {
            holdTimer = null;
            holdTriggered = true;
            btn.classList.remove('is-holding');
            if (this.isHapticsEnabled() && navigator.vibrate) {
              try {
                navigator.vibrate(12);
              } catch (_) {}
            }
            this._loopPage = this._loopPage === p ? null : p;
            this._syncSectionLoop();
            this._renderPageControlsAndRuler();
          }, PAGE_HOLD_LOOP_MS);
        });

        btn.addEventListener('pointermove', (e) => {
          if (holdTimer === null) return;
          const dx = e.clientX - startX;
          const dy = e.clientY - startY;
          if (dx * dx + dy * dy > 100) {
            cancelHold();
          }
        });

        btn.addEventListener('pointerup', cancelHold);
        btn.addEventListener('pointercancel', cancelHold);
        btn.addEventListener('pointerleave', cancelHold);
        btn.addEventListener('contextmenu', (e) => e.preventDefault());

        btn.addEventListener('click', (e) => {
          if (holdTriggered) {
            holdTriggered = false;
            e.preventDefault();
            return;
          }
          this._pageIndex = p;
          this._renderPageControlsAndRuler();
          this.renderGridAndParams();
        });

        item.appendChild(loopTag);
        item.appendChild(btn);
        this.pageTabsEl.appendChild(item);
      }

      this.followBtn.classList.toggle('is-active', this._followPlayhead);
      this.followBtn.setAttribute('aria-pressed', String(this._followPlayhead));
    }

    const activeBarNum = Math.floor((this._pageIndex * cols) / STEPS_PER_BAR) + 1;
    this.rulerLabelEl.textContent = showPageBar
      ? `BAR ${activeBarNum}`
      : `BAR 1 · ${pat.bars * STEPS_PER_BAR} STEP`;

    // Step Ruler numbers aligned 1:1 with visible step columns
    this.rulerStepsEl.innerHTML = '';
    this.rulerStepsEl.style.setProperty('--seq-cols', String(cols));
    this._rulerCellEls = [];
    const baseStep = this._pageIndex * cols;

    for (let c = 0; c < cols; c++) {
      const stepNum = baseStep + c + 1;
      const cell = document.createElement('div');
      const isBeat = c % 4 === 0;
      const isAltBeat = Math.floor(c / 4) % 2 === 1;
      cell.className = `seq-ruler-cell${isBeat ? ' is-beat' : ''}${isAltBeat ? ' is-alt' : ''}`;
      cell.innerHTML = `<span class="seq-ruler-num">${stepNum}</span><span class="seq-ruler-pip"></span>`;
      this.rulerStepsEl.appendChild(cell);
      this._rulerCellEls.push(cell);
    }
  }

  _renderTracks() {
    const pads = this.getPads();
    const pat = getActivePattern(this.state);
    const visiblePads = this._getVisiblePadIndices();
    const cols = this._stepsPerPage;
    const baseStep = this._pageIndex * cols;
    const anySolo = this.state.soloed.some(Boolean);

    this.tracksEl.innerHTML = '';
    this._trackStepEls = new Map(); // padIndex -> array of col elements

    for (const padIdx of visiblePads) {
      const pad = pads[padIdx];
      const loaded = Boolean(pad && pad.sourceType !== 'empty');
      const isPublic = isPadPublic(pad);
      const padNum = String(PAD_DISPLAY_NUMBERS[padIdx] ?? padIdx + 1).padStart(2, '0');
      const padName = loaded ? pad.name || `PAD ${padNum}` : `PAD ${padNum}`;
      const ledVar = getColorCssVar(pad?.color || 'amber');
      const isSelected = padIdx === this._selectedPad;
      const isMuted = Boolean(this.state.muted[padIdx]);
      const isSoloed = Boolean(this.state.soloed[padIdx]);
      const isSilenced = anySolo ? !isSoloed : isMuted;

      const row = document.createElement('div');
      row.className = `seq-track-row${isSelected ? ' is-selected' : ''}${isSilenced ? ' is-silenced' : ''}${!loaded ? ' is-empty-pad' : ''}`;
      row.style.setProperty('--track-led', `var(${ledVar})`);
      row.dataset.padIndex = String(padIdx);

      // Left Track Header: Audition / Select / Long-Press Edit + Mute / Solo
      const head = document.createElement('div');
      head.className = 'seq-track-head';

      const idBtn = document.createElement('button');
      idBtn.type = 'button';
      idBtn.className = 'seq-track-id';
      idBtn.title = isPublic
        ? 'Public sound · Tap to audition & select · Hold to edit pad'
        : 'Tap to audition & select · Hold to edit pad';
      idBtn.innerHTML = `
        <span class="seq-track-led" aria-hidden="true"></span>
        <span class="seq-track-name"></span>
        ${isPublic ? `<span class="seq-track-cloud" aria-hidden="true">${ICONS.publicCloud}</span>` : ''}
      `;
      idBtn.querySelector('.seq-track-name').textContent = padName;

      // Tap = select + audition, Hold = open Pad Editor
      let holdTimer = null;
      let holdTriggered = false;
      let holdStartX = 0;
      let holdStartY = 0;
      const cancelTrackHold = () => {
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
        idBtn.classList.remove('is-holding');
      };
      idBtn.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        cancelTrackHold();
        holdTriggered = false;
        holdStartX = e.clientX;
        holdStartY = e.clientY;
        idBtn.classList.add('is-holding');
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          holdTriggered = true;
          idBtn.classList.remove('is-holding');
          this.onEditPad(padIdx);
        }, TRACK_HOLD_EDIT_MS);
      });
      idBtn.addEventListener('pointermove', (e) => {
        if (holdTimer === null) return;
        const dx = e.clientX - holdStartX;
        const dy = e.clientY - holdStartY;
        if (dx * dx + dy * dy > 100) {
          cancelTrackHold();
        }
      });
      idBtn.addEventListener('pointerup', cancelTrackHold);
      idBtn.addEventListener('pointercancel', cancelTrackHold);
      idBtn.addEventListener('pointerleave', cancelTrackHold);
      idBtn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        cancelTrackHold();
        this.onEditPad(padIdx);
      });
      idBtn.addEventListener('click', (e) => {
        if (holdTriggered) {
          holdTriggered = false;
          e.preventDefault();
          return;
        }
        this._selectTrack(padIdx);
        if (loaded) {
          this.onAuditionPad(padIdx);
        }
      });

      const mixWrap = document.createElement('div');
      mixWrap.className = 'seq-track-mix';

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = `seq-ms-btn is-mute${isMuted ? ' is-on' : ''}`;
      muteBtn.textContent = 'M';
      muteBtn.setAttribute('aria-label', `Mute ${padName}`);
      muteBtn.setAttribute('aria-pressed', String(isMuted));
      muteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.state.muted[padIdx] = !this.state.muted[padIdx];
        if (this.state.muted[padIdx]) this.state.soloed[padIdx] = false;
        this.onTrackMixChange(this.state.muted, this.state.soloed);
        this._renderTracks();
      });

      const soloBtn = document.createElement('button');
      soloBtn.type = 'button';
      soloBtn.className = `seq-ms-btn is-solo${isSoloed ? ' is-on' : ''}`;
      soloBtn.textContent = 'S';
      soloBtn.setAttribute('aria-label', `Solo ${padName}`);
      soloBtn.setAttribute('aria-pressed', String(isSoloed));
      soloBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.state.soloed[padIdx] = !this.state.soloed[padIdx];
        if (this.state.soloed[padIdx]) this.state.muted[padIdx] = false;
        this.onTrackMixChange(this.state.muted, this.state.soloed);
        this._renderTracks();
      });

      mixWrap.appendChild(muteBtn);
      mixWrap.appendChild(soloBtn);
      head.appendChild(idBtn);
      head.appendChild(mixWrap);

      // Right Step Grid Columns (swipe-to-paint!)
      const stepsWrap = document.createElement('div');
      stepsWrap.className = 'seq-track-steps';
      stepsWrap.style.setProperty('--seq-cols', String(cols));

      const colEls = [];
      for (let c = 0; c < cols; c++) {
        const stepIdx = baseStep + c;
        const isAltBeat = Math.floor(c / 4) % 2 === 1;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `seq-step${isAltBeat ? ' is-alt' : ''}`;
        btn.dataset.col = String(c);
        btn.dataset.step = String(stepIdx);
        btn.setAttribute('aria-label', `${padName} step ${stepIdx + 1}`);
        btn.innerHTML = `
          <span class="seq-step-fill" aria-hidden="true"></span>
          <span class="seq-step-nudge" aria-hidden="true"></span>
          <span class="seq-step-rolls" aria-hidden="true"></span>
          <span class="seq-step-lock" aria-hidden="true"></span>
        `;

        this._applyStepCellDOM(btn, pat.tracks[padIdx].steps[stepIdx]);
        stepsWrap.appendChild(btn);
        colEls.push(btn);
      }

      this._bindTrackStepsPaint(stepsWrap, padIdx);
      this._trackStepEls.set(padIdx, colEls);

      row.appendChild(head);
      row.appendChild(stepsWrap);
      this.tracksEl.appendChild(row);
    }
  }

  _bindTrackStepsPaint(stepsWrap, padIdx) {
    let pid = null;
    let paintOn = true;
    let lastCol = -1;

    const getColFromX = (clientX) => {
      const rect = stepsWrap.getBoundingClientRect();
      if (rect.width <= 1) return -1;
      const cols = this._stepsPerPage;
      const c = Math.floor(((clientX - rect.left) / rect.width) * cols);
      return Math.max(0, Math.min(cols - 1, c));
    };

    const setStepAtCol = (col, active, isInitial = false) => {
      const pat = getActivePattern(this.state);
      const stepIdx = this._pageIndex * this._stepsPerPage + col;
      if (stepIdx < 0 || stepIdx >= pat.bars * STEPS_PER_BAR) return;
      const track = pat.tracks[padIdx];
      const cur = track.steps[stepIdx];
      const currentlyActive = Boolean(cur && cur.active);
      if (currentlyActive === active) return;

      if (active) {
        track.steps[stepIdx] = createDefaultStep();
        // Gentle preview audition on tap when transport is stopped
        const isPlaying = this.looper.state === 'playing' || this.looper.state === 'overdub';
        if (isInitial && !isPlaying) {
          this.onAuditionPad(padIdx);
        }
      } else {
        track.steps[stepIdx] = null;
      }

      this._updateSingleStepVisual(padIdx, stepIdx);
      if (padIdx === this._selectedPad) {
        this._updateParamColVisual(col, track.steps[stepIdx]);
        this._updateParamReadout(stepIdx, track.steps[stepIdx]);
      }
      this._syncHeaderControls();
      this.onStateChange(this.state, { preservePhase: true });
    };

    stepsWrap.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      const col = getColFromX(e.clientX);
      if (col < 0) return;

      if (padIdx !== this._selectedPad) {
        this._selectTrack(padIdx);
      }

      const pat = getActivePattern(this.state);
      const stepIdx = this._pageIndex * this._stepsPerPage + col;
      const existing = pat.tracks[padIdx].steps[stepIdx];
      paintOn = !(existing && existing.active);

      this._pushUndoSnapshot();
      pid = e.pointerId;
      lastCol = col;
      try {
        stepsWrap.setPointerCapture(pid);
      } catch (_) {}

      setStepAtCol(col, paintOn, true);
    });

    stepsWrap.addEventListener('pointermove', (e) => {
      if (pid !== e.pointerId) return;
      e.preventDefault();
      const col = getColFromX(e.clientX);
      if (col < 0 || col === lastCol) return;
      const from = Math.min(lastCol, col);
      const to = Math.max(lastCol, col);
      for (let c = from; c <= to; c++) {
        setStepAtCol(c, paintOn, false);
      }
      lastCol = col;
    });

    const endPaint = (e) => {
      if (pid !== e.pointerId) return;
      pid = null;
      lastCol = -1;
    };
    stepsWrap.addEventListener('pointerup', endPaint);
    stepsWrap.addEventListener('pointercancel', endPaint);
  }

  _selectTrack(padIdx) {
    if (this._selectedPad === padIdx) return;
    this._selectedPad = padIdx;
    for (const row of this.tracksEl.querySelectorAll('.seq-track-row')) {
      row.classList.toggle('is-selected', Number(row.dataset.padIndex) === padIdx);
    }
    this._renderParamLane();
  }

  _applyStepCellDOM(btn, step) {
    const active = Boolean(step && step.active);
    btn.classList.toggle('is-on', active);

    const fillEl = btn.querySelector('.seq-step-fill');
    const nudgeEl = btn.querySelector('.seq-step-nudge');
    const rollsEl = btn.querySelector('.seq-step-rolls');
    const lockEl = btn.querySelector('.seq-step-lock');

    if (!active) {
      fillEl.style.transform = 'scaleY(0)';
      nudgeEl.classList.remove('is-visible');
      rollsEl.innerHTML = '';
      lockEl.classList.remove('is-visible');
      return;
    }

    const vel = Math.max(0.12, Math.min(1, step.vel ?? 0.86));
    fillEl.style.transform = `scaleY(${(0.2 + vel * 0.8).toFixed(3)})`;
    fillEl.style.opacity = String((0.45 + vel * 0.55).toFixed(2));

    // Micro-timing nudge visual shift bar
    const nudge = step.nudge || 0;
    if (Math.abs(nudge) >= 0.02) {
      nudgeEl.classList.add('is-visible');
      const shiftPx = Math.max(-9, Math.min(9, (nudge / MAX_NUDGE) * 9));
      nudgeEl.style.transform = `translateX(${shiftPx.toFixed(1)}px)`;
    } else {
      nudgeEl.classList.remove('is-visible');
    }

    // Roll pips (2x, 3x, 4x, 6x or multi-hit imported flams/rolls)
    const roll = Array.isArray(step.subHits) && step.subHits.length > 1
      ? Math.max(step.roll || 1, step.subHits.length)
      : step.roll || 1;
    if (roll > 1) {
      const pipCount = Math.min(4, roll);
      rollsEl.innerHTML = '<i></i>'.repeat(pipCount);
      rollsEl.classList.toggle('is-fast', roll >= 6);
    } else {
      rollsEl.innerHTML = '';
      rollsEl.classList.remove('is-fast');
    }

    // Parameter lock jewel if pitch, probability, or filter deviates from neutral
    const hasLock =
      Math.abs(step.pitch || 0) > 0 ||
      (step.prob ?? 1) < 0.99 ||
      Math.abs(step.filter || 0) > 0.03;
    lockEl.classList.toggle('is-visible', hasLock);
  }

  _updateSingleStepVisual(padIdx, stepIdx) {
    const colEls = this._trackStepEls?.get(padIdx);
    if (!colEls) return;
    const col = stepIdx - this._pageIndex * this._stepsPerPage;
    if (col < 0 || col >= colEls.length) return;
    const pat = getActivePattern(this.state);
    this._applyStepCellDOM(colEls[col], pat.tracks[padIdx].steps[stepIdx]);
  }

  _renderParamLane() {
    const pads = this.getPads();
    const pad = pads[this._selectedPad];
    const padNum = String(PAD_DISPLAY_NUMBERS[this._selectedPad] ?? this._selectedPad + 1).padStart(2, '0');
    const padName = pad && pad.sourceType !== 'empty' ? pad.name || `PAD ${padNum}` : `PAD ${padNum}`;
    const ledVar = getColorCssVar(pad?.color || 'amber');

    this.paramLedEl.style.background = `var(${ledVar})`;
    this.paramTrackNameEl.textContent = padName;
    if (this.paramCloudEl) {
      this.paramCloudEl.classList.toggle('is-visible', isPadPublic(pad));
    }
    this.paramBarsEl.style.setProperty('--track-led', `var(${ledVar})`);

    for (const btn of this.paramTabBtns) {
      const active = btn.dataset.mode === this._paramMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }

    const modeObj = PARAM_MODES.find((m) => m.id === this._paramMode) || PARAM_MODES[0];
    this.paramBarsEl.classList.toggle('is-bipolar', modeObj.bipolar);

    // Axis gutter labels
    if (this._paramMode === 'vel') {
      this.gutterTopEl.textContent = '100%';
      this.gutterMidEl.textContent = '';
      this.gutterBotEl.textContent = '10%';
    } else if (this._paramMode === 'nudge') {
      this.gutterTopEl.textContent = '+LATE';
      this.gutterMidEl.textContent = '0';
      this.gutterBotEl.textContent = '-EARLY';
    } else if (this._paramMode === 'roll') {
      this.gutterTopEl.textContent = '6×';
      this.gutterMidEl.textContent = '3×';
      this.gutterBotEl.textContent = '1×';
    } else if (this._paramMode === 'pitch') {
      this.gutterTopEl.textContent = '+12st';
      this.gutterMidEl.textContent = '0';
      this.gutterBotEl.textContent = '-12st';
    } else if (this._paramMode === 'prob') {
      this.gutterTopEl.textContent = '100%';
      this.gutterMidEl.textContent = '50%';
      this.gutterBotEl.textContent = '10%';
    } else if (this._paramMode === 'filter') {
      this.gutterTopEl.textContent = 'HP';
      this.gutterMidEl.textContent = '0';
      this.gutterBotEl.textContent = 'LP';
    }

    const pat = getActivePattern(this.state);
    const cols = this._stepsPerPage;
    const baseStep = this._pageIndex * cols;
    const track = pat.tracks[this._selectedPad];

    this.paramBarsEl.innerHTML = '';
    this.paramBarsEl.style.setProperty('--seq-cols', String(cols));
    this._paramColEls = [];

    for (let c = 0; c < cols; c++) {
      const stepIdx = baseStep + c;
      const isAltBeat = Math.floor(c / 4) % 2 === 1;
      const colEl = document.createElement('div');
      colEl.className = `seq-pcol${isAltBeat ? ' is-alt' : ''}`;
      colEl.innerHTML = `
        <div class="seq-pbar"></div>
        <span class="seq-pval"></span>
      `;
      this._applyParamColDOM(colEl, track.steps[stepIdx]);
      this.paramBarsEl.appendChild(colEl);
      this._paramColEls.push(colEl);
    }

    if (this._activeDragStep === null) {
      this._updateParamReadout(null, null);
    }
  }

  _updateParamColVisual(col, step) {
    if (!this._paramColEls || !this._paramColEls[col]) return;
    this._applyParamColDOM(this._paramColEls[col], step);
  }

  _applyParamColDOM(colEl, step) {
    const active = Boolean(step && step.active);
    colEl.classList.toggle('is-active', active);
    const barEl = colEl.querySelector('.seq-pbar');
    const valEl = colEl.querySelector('.seq-pval');

    if (!active) {
      barEl.style.height = '0%';
      barEl.style.bottom = '0%';
      barEl.style.top = '';
      valEl.textContent = '';
      return;
    }

    if (this._paramMode === 'vel') {
      const pct = Math.max(8, Math.round((step.vel ?? 0.86) * 100));
      barEl.style.top = '';
      barEl.style.bottom = '0%';
      barEl.style.height = `${pct}%`;
      valEl.textContent = '';
    } else if (this._paramMode === 'prob') {
      const pct = Math.max(8, Math.round((step.prob ?? 1) * 100));
      barEl.style.top = '';
      barEl.style.bottom = '0%';
      barEl.style.height = `${pct}%`;
      valEl.textContent = pct < 100 ? `${pct}` : '';
    } else if (this._paramMode === 'roll') {
      const roll = step.roll || 1;
      const idx = Math.max(0, ROLL_OPTIONS.indexOf(roll));
      const pct = Math.round(((idx + 1) / ROLL_OPTIONS.length) * 100);
      barEl.style.top = '';
      barEl.style.bottom = '0%';
      barEl.style.height = `${pct}%`;
      valEl.textContent = roll > 1 ? `${roll}×` : '';
    } else {
      // Bipolar center-zero modes: NUDGE, PITCH, FILT
      let norm = 0; // -1 .. +1
      let label = '';
      if (this._paramMode === 'nudge') {
        norm = Math.max(-1, Math.min(1, (step.nudge || 0) / MAX_NUDGE));
        const p = Math.round((step.nudge || 0) * 100);
        if (p !== 0) label = `${p > 0 ? '+' : ''}${p}`;
      } else if (this._paramMode === 'pitch') {
        norm = (step.pitch || 0) / 12;
        const st = Math.round(step.pitch || 0);
        if (st !== 0) label = `${st > 0 ? '+' : ''}${st}`;
      } else if (this._paramMode === 'filter') {
        norm = step.filter || 0;
        const f = Math.round(norm * 100);
        if (Math.abs(f) >= 3) label = f > 0 ? `H` : `L`;
      }

      const mag = Math.min(50, Math.abs(norm) * 50);
      if (mag < 1.5) {
        barEl.style.bottom = '48%';
        barEl.style.top = '';
        barEl.style.height = '4%';
      } else if (norm > 0) {
        barEl.style.bottom = '50%';
        barEl.style.top = '';
        barEl.style.height = `${mag.toFixed(1)}%`;
      } else {
        barEl.style.top = '50%';
        barEl.style.bottom = '';
        barEl.style.height = `${mag.toFixed(1)}%`;
      }
      valEl.textContent = label;
    }
  }

  // =========================================================================
  // 60fps Live Playhead Beam
  // =========================================================================

  _syncPlayheadLoop() {
    const running =
      this._isVisible &&
      (this.looper.state === 'playing' || this.looper.state === 'overdub');

    if (running && this._rafId === null) {
      const tick = () => {
        if (
          !this._isVisible ||
          (this.looper.state !== 'playing' && this.looper.state !== 'overdub')
        ) {
          this._rafId = null;
          this._clearPlayheadHighlight();
          return;
        }
        this._updatePlayheadHighlight();
        this._rafId = window.requestAnimationFrame(tick);
      };
      this._rafId = window.requestAnimationFrame(tick);
    } else if (!running) {
      this._stopPlayheadLoop();
    }
  }

  _stopPlayheadLoop() {
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._clearPlayheadHighlight();
  }

  _clearPlayheadHighlight() {
    if (this._lastPlayheadCol === -1) return;
    this._toggleColumnPlayhead(this._lastPlayheadCol, false);
    this._lastPlayheadCol = -1;
  }

  _toggleColumnPlayhead(col, on) {
    if (col < 0) return;
    if (this._rulerCellEls && this._rulerCellEls[col]) {
      this._rulerCellEls[col].classList.toggle('is-playhead', on);
    }
    if (this._trackStepEls) {
      for (const colEls of this._trackStepEls.values()) {
        if (colEls[col]) colEls[col].classList.toggle('is-playhead', on);
      }
    }
    if (this._paramColEls && this._paramColEls[col]) {
      this._paramColEls[col].classList.toggle('is-playhead', on);
    }
  }

  _updatePlayheadHighlight() {
    const pat = getActivePattern(this.state);
    const totalSteps = pat.bars * STEPS_PER_BAR;
    const currentStep = this.looper.getCurrentStep(totalSteps);
    if (currentStep < 0) {
      this._clearPlayheadHighlight();
      return;
    }

    const cols = this._stepsPerPage;
    const activePage = Math.floor(currentStep / cols);
    if (this._followPlayhead && activePage !== this._pageIndex && activePage < this._getPageCount()) {
      this._pageIndex = activePage;
      this._renderPageControlsAndRuler();
      this.renderGridAndParams();
    }

    const visibleCol = currentStep - this._pageIndex * cols;
    const nextCol = visibleCol >= 0 && visibleCol < cols ? visibleCol : -1;
    if (nextCol === this._lastPlayheadCol) return;

    if (this._lastPlayheadCol !== -1) {
      this._toggleColumnPlayhead(this._lastPlayheadCol, false);
    }
    if (nextCol !== -1) {
      this._toggleColumnPlayhead(nextCol, true);
    }
    this._lastPlayheadCol = nextCol;
  }
}
