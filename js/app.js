/**
 * Quick Drum — Main Application Controller
 * Coordinates 3x3 tactile pad grid, Web Audio engine, DAW × Loop Pedal looper,
 * Pad Edit sheet, Presets + IndexedDB sample storage, Themes, and WAV export.
 */

import { AudioEngine } from './audio/engine.js';
import { Looper } from './audio/looper.js';
import { cloneMasterFx, createDefaultMasterFx } from './audio/master-fx.js';
import {
  downloadWavBlob,
  encodeAudioBufferToWavBlob,
  hasPadSoundEdits,
  renderLoopToAudioBuffer,
  renderLoopToWav,
  renderPadToAudioBuffer,
} from './audio/wav-export.js';
import {
  computeAudioHash,
  deletePublicPresetFromGitHub,
  deletePublicSoundFromGitHub,
  fetchPublicPresetList,
  fetchPublicSoundBytes,
  fetchPublicSoundList,
  isSyncConnected,
  loadSyncConfig,
  normalizeParamsSignature,
  publishPresetToGitHub,
  publishSoundToGitHub,
} from './state/github-sync.js';
import {
  clonePads,
  createDefaultPad,
  createEmptyPads,
  getBuiltinPresets,
  inferSoundCategory,
  isPadPublic,
  MAX_PRESET_NAME_LEN,
  MAX_SOUND_NAME_LEN,
  normalizePresetCategory,
  normalizeSoundCategory,
  PAD_COLORS,
  PAD_DISPLAY_NUMBERS,
  PRESET_CATEGORIES,
} from './state/presets.js';
import {
  clearPattern,
  cloneSequencerState,
  compilePatternToEvents,
  createDefaultSequencerState,
  getActivePattern,
  importLooperEventsToPattern,
  mergeLiveEventsIntoPattern,
  patternHasSteps,
  resetSequencerPad,
  sequencerHasAnySteps,
  serializeSequencerState,
  swapSequencerPads,
} from './state/sequencer.js';
import {
  deleteSampleBlob,
  deleteUserPreset,
  listSampleKeys,
  listUserPresets,
  loadMeta,
  loadSampleBlob,
  saveMeta,
  saveSampleBlob,
  saveUserPreset,
} from './state/storage.js';
import { BeatExportModal } from './ui/beat-export-modal.js';
import { DrumSynthView } from './ui/drum-synth-view.js';
import { ICONS } from './ui/icons.js';
import { initAutoMarquee } from './ui/marquee-utils.js';
import { MasterFxView } from './ui/master-fx-view.js';
import { PadEditor } from './ui/pad-editor.js';
import { SampleCombinerView } from './ui/sample-combiner-view.js';
import { SequencerView } from './ui/sequencer-view.js';
import {
  getHoldTimings,
  getMetronomeGain,
  loadAppSettings,
  SettingsModal,
} from './ui/settings-modal.js';
import { SoundSaveModal } from './ui/sound-save-modal.js';
import { SyncModal } from './ui/sync-modal.js';
import { TimelineRenderer } from './ui/timeline.js';
import { initTouchLoupeGuard } from './ui/touch-guard.js';

const THEME_STORAGE_KEY = 'quick-drum-theme';
const WORKING_LOOP_STORAGE_KEY = 'quick-drum-working-loop';
const FX_HOLD_BYPASS_MS = 450;
const TIMELINE_HOLD_SEQ_MS = 450;
const HOLD_CIRCUMFERENCE = 113.1; // 2 * PI * 18
const PERSIST_DEBOUNCE_MS = 250;

const KEY_TO_PAD = {
  q: 0, w: 1, e: 2,
  a: 3, s: 4, d: 5,
  z: 6, x: 7, c: 8,
};

class QuickDrumApp {
  constructor() {
    this.appSettings = loadAppSettings();
    this.engine = new AudioEngine();
    this.engine.setMetronomeVolume(getMetronomeGain(this.appSettings.metronomeLevel));
    this.builtinPresets = getBuiltinPresets();
    this.userPresets = [];
    this.publicPresets = []; // Synced from GitHub presets/manifest.json
    this.hiddenPublicPresetIds = new Set();
    this.localSoundLibrary = [];
    this.publicSoundLibrary = []; // Synced from GitHub sounds/manifest.json
    this.hiddenPublicIds = new Set();
    this.activePresetId = 'init';
    this.activeView = 'pads'; // 'pads' | 'synth' | 'fx' | 'seq'
    this.pads = createEmptyPads();
    this.masterFxState = createDefaultMasterFx();
    this.seqState = createDefaultSequencerState();
    this.customBuffers = new Map(); // sampleId -> AudioBuffer
    this._sampleHashCache = new Map(); // sampleId -> sha256 hex
    this._padElements = [];
    this._hitTimers = new Map();
    this._metroFlashTimer = null;
    this._statusTimer = null;
    this._tapTimes = [];
    this._isExporting = false;
    this._padDrag = null;
    this._pendingDragFinish = null;
    this._selectedPresetCategory = 'All';
    this._pendingPublicPresetDelete = null;
    this._publishingPresetId = null;
    this._presetBusy = false;
    this._presetDirty = false;
    this._hydrated = false;
    this._gcRunning = false;
    this._sampleOpsInFlight = 0;
    this._kitSaveTimer = null;
    this._kitSavePending = false;
    this._fxSaveTimer = null;
    this._fxSavePending = false;
    this._seqSaveTimer = null;
    this._seqSavePending = false;
    this._loopSaveTimer = null;
    this._loopSavePending = false;
    this._lastLoopSavedAt = 0;
    this._lastPublicSyncAt = 0;

    this.looper = new Looper({
      engine: this.engine,
      onTriggerPad: (padIndex, audioTime, velocity, fromLooper, overrides = null) => {
        this._triggerPadAudio(padIndex, audioTime, velocity, fromLooper, overrides);
      },
      onStateChange: (state) => this._renderTransport(state),
      onMetronomeTick: () => this._flashMetronome(),
      onLoopChange: ({ immediate = false } = {}) => {
        if (!this._hydrated) return;
        this._persistWorkingLoop({ immediate });
      },
    });

    this._cacheDOM();
    this._initTheme();
    this._buildPadGrid();
    this._initSync();
    this._initSettings();
    this._initEditor();
    this._initSoundSaveModal();
    this._initBeatExportModal();
    this._initSynth();
    this._initCombiner();
    this._initFx();
    this._initSequencer();
    this._initTimeline();
    initAutoMarquee();
    this._bindGlobalEvents();
    this._renderPads();
    this._renderTransport({
      state: this.looper.state,
      bpm: this.looper.bpm,
      metronomeEnabled: this.looper.metronomeEnabled,
      syncMode: this.looper.syncMode,
      quantize: this.looper.quantize,
      hasLoop: this.looper.hasLoop,
      canUndo: this.looper.canUndo,
      loopDuration: this.looper.loopDuration,
      metroRunning: false,
    });

    this._hydrateFromStorage();
    this._registerServiceWorker();
  }

  _cacheDOM() {
    this.appShell = document.getElementById('app-shell');
    this.navPadsBtn = document.getElementById('nav-pads-btn');
    this.navPadDots = Array.from(this.navPadsBtn.querySelectorAll('.brand-mark span'));
    this.navSynthBtn = document.getElementById('nav-synth-btn');
    this.navCombineBtn = document.getElementById('nav-combine-btn');
    this.navFxBtn = document.getElementById('nav-fx-btn');
    this.navFxDots = {
      eq: this.navFxBtn.querySelector('[data-fx-dot="eq"]'),
      comp: this.navFxBtn.querySelector('[data-fx-dot="comp"]'),
      tape: this.navFxBtn.querySelector('[data-fx-dot="tape"]'),
      reverb: this.navFxBtn.querySelector('[data-fx-dot="reverb"]'),
    };
    this.fxBypassBtn = document.getElementById('fx-bypass-btn');
    this.padsViewEl = document.getElementById('pads-view');
    this.synthViewEl = document.getElementById('synth-view');
    this.combineViewEl = document.getElementById('combine-view');
    this.fxViewEl = document.getElementById('fx-view');
    this.seqViewEl = document.getElementById('seq-view');
    this.synthSaveBackdrop = document.getElementById('synth-save-backdrop');
    this.beatExportBackdrop = document.getElementById('beat-export-backdrop');
    this.combinePickerBackdrop = document.getElementById('combine-picker-backdrop');
    this.syncBackdrop = document.getElementById('sync-backdrop');

    this.presetTrigger = document.getElementById('preset-trigger');
    this.presetLabel = document.getElementById('preset-label');
    this.presetDirtyDot = document.getElementById('preset-dirty-dot');
    this.presetPopover = document.getElementById('preset-popover');
    this.presetCatStrip = document.getElementById('preset-cat-strip');
    this.presetList = document.getElementById('preset-list');
    this.presetConfirmBar = document.getElementById('preset-confirm-bar');
    this.presetConfirmText = document.getElementById('preset-confirm-text');
    this.presetConfirmCancel = document.getElementById('preset-confirm-cancel');
    this.presetConfirmOk = document.getElementById('preset-confirm-ok');
    this.presetUpdateRow = document.getElementById('preset-update-row');
    this.presetUpdateCat = document.getElementById('preset-update-cat');
    this.presetUpdateBtn = document.getElementById('preset-update-btn');
    this.presetUpdateLabel = document.getElementById('preset-update-label');
    this.presetSaveInput = document.getElementById('preset-save-input');
    this.presetSaveCat = document.getElementById('preset-save-cat');
    this.presetSaveBtn = document.getElementById('preset-save-btn');
    this.presetPublishBtn = document.getElementById('preset-publish-btn');

    const populateCategories = (selectEl) => {
      selectEl.textContent = '';
      for (const c of PRESET_CATEGORIES) {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = c;
        selectEl.appendChild(opt);
      }
    };
    populateCategories(this.presetUpdateCat);
    populateCategories(this.presetSaveCat);

    this.exportBtn = document.getElementById('export-wav-btn');
    this.syncBtn = document.getElementById('sync-btn');
    this.themeBtn = document.getElementById('theme-toggle-btn');
    this.settingsBtn = document.getElementById('settings-btn');
    this.themeColorMeta = document.querySelector('meta[name="theme-color"]');

    this.padStageEl = document.getElementById('pad-stage');
    this.trashOverlayEl = document.getElementById('trash-overlay');
    this.trashOverlayIconEl = document.getElementById('trash-overlay-icon');
    this.padGridEl = document.getElementById('pad-grid');
    this.transportDock = document.getElementById('transport-dock');
    this.dockHandle = document.getElementById('dock-handle');
    this.timelineStrip = document.getElementById('timeline-strip');
    this.timelineCanvas = document.getElementById('timeline-canvas');

    this.loopBtn = document.getElementById('loop-trigger-btn');
    this.playBtn = document.getElementById('play-pause-btn');
    this.undoBtn = document.getElementById('undo-btn');
    this.clearBtn = document.getElementById('clear-btn');

    this.metroBtn = document.getElementById('metronome-btn');
    this.modeFreeBtn = document.getElementById('mode-free-btn');
    this.modeSyncBtn = document.getElementById('mode-sync-btn');
    this.quantizeBtn = document.getElementById('quantize-btn');

    this.bpmDecBtn = document.getElementById('bpm-dec-btn');
    this.bpmIncBtn = document.getElementById('bpm-inc-btn');
    this.bpmDisplay = document.getElementById('bpm-display');
    this.bpmValueEl = document.getElementById('bpm-value');

    this.editorBackdrop = document.getElementById('editor-backdrop');
    this.settingsBackdrop = document.getElementById('settings-backdrop');
    this.statusPill = document.getElementById('status-pill');

    // Inject crisp SVG icons
    this.navSynthBtn.innerHTML = ICONS.sineWave;
    if (this.navCombineBtn) this.navCombineBtn.innerHTML = ICONS.layerCombine;
    this.exportBtn.innerHTML = ICONS.exportWav;
    this.syncBtn.innerHTML = `${ICONS.cloud}<span class="sync-dot" aria-hidden="true"></span>`;
    if (this.settingsBtn) this.settingsBtn.innerHTML = ICONS.settings;
    this.trashOverlayIconEl.innerHTML = ICONS.clear;
    this.undoBtn.innerHTML = ICONS.undo;
    this.clearBtn.innerHTML = ICONS.clear;
    this.metroBtn.innerHTML = ICONS.metronome;
    this.presetTrigger.querySelector('.preset-chevron').innerHTML = ICONS.chevronDown;
  }

  // =========================================================================
  // Theme (Starts Dark by Default)
  // =========================================================================

  _initTheme() {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    const theme = saved === 'light' ? 'light' : 'dark';
    this._applyTheme(theme, false);
  }

  _applyTheme(theme, persist = true) {
    document.documentElement.dataset.theme = theme;
    this.themeBtn.innerHTML = theme === 'dark' ? ICONS.sun : ICONS.moon;
    this.themeBtn.setAttribute('aria-label', theme === 'dark' ? 'Light theme' : 'Dark theme');
    if (this.themeColorMeta) {
      this.themeColorMeta.setAttribute('content', theme === 'dark' ? '#111214' : '#E9E6DF');
    }
    if (persist) {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
    this.timeline?.invalidateTheme?.();
    this.fxView?.invalidateTheme?.();
    this.synthView?.invalidateTheme?.();
    this.combineView?.invalidateTheme?.();
    this.editor?.invalidateTheme?.();
    if (this.timeline) this.timeline.draw();
    if (this.editor && this.editor.isOpen) this.editor.drawWaveform();
    if (this.synthView && this.activeView === 'synth') this.synthView.drawWaveform();
    if (this.combineView && this.activeView === 'combine') this.combineView.drawAllWaveforms();
    if (this.fxView && this.activeView === 'fx') this.fxView.redrawMeter();
    if (this.settingsModal) this.settingsModal.syncTheme();
  }

  setView(view) {
    if (view !== 'pads' && view !== 'synth' && view !== 'combine' && view !== 'fx' && view !== 'seq') {
      return;
    }
    if (this.activeView === view) return;
    if (this._padDrag) this._finishPadDrag(true);
    this._flushPendingSaves();
    this.activeView = view;
    this._closePresetPopover();
    if (this.editor.isOpen) this.editor.close();
    if (this.soundSaveModal?.isOpen) this.soundSaveModal.close();
    if (this.beatExportModal?.isOpen) this.beatExportModal.close();
    if (this.combineView?.isPickerOpen) this.combineView.closePicker();

    this.appShell.dataset.view = view;
    const isPads = view === 'pads';
    const isSynth = view === 'synth';
    const isCombine = view === 'combine';
    const isFx = view === 'fx';
    const isSeq = view === 'seq';

    this.padsViewEl.hidden = !isPads;
    this.synthViewEl.hidden = !isSynth;
    if (this.combineViewEl) this.combineViewEl.hidden = !isCombine;
    this.fxViewEl.hidden = !isFx;
    if (this.seqViewEl) this.seqViewEl.hidden = !isSeq;

    this.navPadsBtn.classList.toggle('is-active', isPads);
    this.navSynthBtn.classList.toggle('is-active', isSynth);
    if (this.navCombineBtn) this.navCombineBtn.classList.toggle('is-active', isCombine);
    this.navFxBtn.classList.toggle('is-active', isFx);

    this.navPadsBtn.removeAttribute('aria-current');
    this.navSynthBtn.removeAttribute('aria-current');
    if (this.navCombineBtn) this.navCombineBtn.removeAttribute('aria-current');
    this.navFxBtn.removeAttribute('aria-current');

    if (isPads) {
      this.navPadsBtn.setAttribute('aria-current', 'page');
      if (this.timeline) {
        this.timeline.resize();
        this.timeline.draw();
      }
    } else if (isSynth) {
      this.navSynthBtn.setAttribute('aria-current', 'page');
    } else if (isCombine) {
      if (this.navCombineBtn) this.navCombineBtn.setAttribute('aria-current', 'page');
    } else if (isFx) {
      this.navFxBtn.setAttribute('aria-current', 'page');
    }

    this.synthView.setVisible(isSynth);
    if (this.combineView) this.combineView.setVisible(isCombine);
    if (this.fxView) this.fxView.setVisible(isFx);
    if (this.seqView) this.seqView.setVisible(isSeq);
  }

  // =========================================================================
  // 3x3 Square Pad Grid & Multi-Touch / 2s Hold-to-Edit + Drag-Move / Trash
  // =========================================================================

  _buildPadGrid() {
    this.padGridEl.innerHTML = '';
    this._padElements = [];
    this._padBounds = new Array(9).fill(null);

    for (let i = 0; i < 9; i++) {
      const displayNum = String(PAD_DISPLAY_NUMBERS[i]).padStart(2, '0');
      const padEl = document.createElement('div');
      padEl.className = 'pad';
      padEl.id = `pad-${i}`;
      padEl.dataset.index = String(i);
      padEl.setAttribute('role', 'button');
      padEl.setAttribute('tabindex', '0');
      padEl.setAttribute('aria-label', `Pad ${displayNum}`);

      padEl.innerHTML = `
        <div class="pad-top">
          <span class="pad-index">${displayNum}</span>
          <span class="pad-status">
            <span class="pad-public-cloud" aria-hidden="true">${ICONS.publicCloud}</span>
            <span class="pad-choke"></span>
            <span class="pad-led"></span>
          </span>
        </div>
        <svg class="pad-hold-ring" viewBox="0 0 44 44" aria-hidden="true">
          <circle class="ring-track" cx="22" cy="22" r="18" />
          <circle class="ring-progress" cx="22" cy="22" r="18" />
        </svg>
        <div class="pad-bottom">
          <span class="pad-name"></span>
        </div>
      `;

      this._bindPadGestures(padEl, i);
      this.padGridEl.appendChild(padEl);
      this._padElements.push(padEl);
    }

    const invalidateBounds = () => {
      this._padBounds.fill(null);
    };
    window.addEventListener('resize', invalidateBounds, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      this._padBoundsObserver = new ResizeObserver(invalidateBounds);
      this._padBoundsObserver.observe(this.padGridEl);
    }
  }

  _getPadVerticalBounds(index, padEl) {
    let cached = this._padBounds?.[index];
    if (!cached) {
      const rect = padEl.getBoundingClientRect();
      if (rect.height > 1) {
        cached = { top: rect.top, height: rect.height };
        if (this._padBounds) this._padBounds[index] = cached;
      }
    }
    return cached;
  }

  _bindPadGestures(padEl, index) {
    const activePointers = new Map();
    const ringProgress = padEl.querySelector('.ring-progress');

    let holdState = null;

    const cancelHold = () => {
      if (!holdState) return;
      if (holdState.delayTid) window.clearTimeout(holdState.delayTid);
      if (holdState.rafId) window.cancelAnimationFrame(holdState.rafId);
      const wasVisual = holdState.visualActive;
      holdState = null;
      if (wasVisual) {
        padEl.classList.remove('is-holding', 'is-drag-ready');
        ringProgress.style.strokeDashoffset = String(HOLD_CIRCUMFERENCE);
      }
    };

    const startHoldTracking = (pointerId, startX, startY) => {
      cancelHold();
      // Do not interrupt active recording / overdub performance with edit sheet or drag
      if (
        this.looper.state === 'recording' ||
        this.looper.state === 'closing' ||
        this.looper.state === 'overdub'
      ) {
        return;
      }

      const timings = getHoldTimings(this.appSettings?.holdSpeed);
      const startTime = performance.now();
      holdState = {
        pointerId,
        startX,
        startY,
        curX: startX,
        curY: startY,
        dragUnlocked: false,
        visualActive: false,
        unlockX: startX,
        unlockY: startY,
        startTime,
        delayTid: null,
        rafId: null,
      };

      const tick = (now) => {
        if (!holdState || holdState.pointerId !== pointerId) return;
        const elapsed = now - startTime;

        if (!holdState.visualActive) {
          holdState.visualActive = true;
          padEl.classList.add('is-holding');
        }
        const progress = Math.min(1, elapsed / timings.editMs);
        ringProgress.style.strokeDashoffset = String(HOLD_CIRCUMFERENCE * (1 - progress));

        // Second half of hold: unlock drag-to-move / drag-to-trash with tactile buzz
        if (!holdState.dragUnlocked && elapsed >= timings.dragUnlockMs) {
          holdState.dragUnlocked = true;
          holdState.unlockX = holdState.curX;
          holdState.unlockY = holdState.curY;
          padEl.classList.add('is-drag-ready');
          this._vibrate(12);
        }

        if (elapsed >= timings.editMs) {
          cancelHold();
          activePointers.delete(pointerId);
          padEl.classList.remove('is-pressed');
          this.editor.open(index);
          return;
        }

        holdState.rafId = window.requestAnimationFrame(tick);
      };

      // Defer rAF & SVG ring work until the hold delay passes so rapid drumming has zero overhead
      holdState.delayTid = window.setTimeout(() => {
        if (!holdState || holdState.pointerId !== pointerId) return;
        holdState.delayTid = null;
        holdState.rafId = window.requestAnimationFrame(tick);
      }, timings.delayMs);
    };

    padEl.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      if (this._padDrag) return;
      e.preventDefault();

      // If a previous drop settle animation is still finishing, commit it immediately
      if (this._pendingDragFinish) {
        this._pendingDragFinish();
      }

      this._closePresetPopover();
      this.engine.unlock();

      // Expressive Y-axis velocity or full 100% punch (using cached bounds to avoid reflow)
      let velocity = 1;
      if (this.appSettings?.velocityMode !== 'fixed') {
        const bounds = this._getPadVerticalBounds(index, padEl);
        if (bounds) {
          const relY = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
          velocity = 0.84 + relY * 0.2;
        }
      }

      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      padEl.classList.add('is-pressed');
      try {
        padEl.setPointerCapture(e.pointerId);
      } catch (_) {}

      this.hitPadLive(index, velocity);
      startHoldTracking(e.pointerId, e.clientX, e.clientY);
    });

    padEl.addEventListener('pointermove', (e) => {
      if (!holdState || holdState.pointerId !== e.pointerId) return;
      holdState.curX = e.clientX;
      holdState.curY = e.clientY;

      if (!holdState.dragUnlocked) {
        const dx = e.clientX - holdState.startX;
        const dy = e.clientY - holdState.startY;
        if (dx * dx + dy * dy > 324) {
          // Finger moved > 18px before drag unlock; cancel hold
          cancelHold();
        }
        return;
      }

      // Second half of hold (450ms–900ms): intentional drag lifts the pad for reorder or trash
      const udx = e.clientX - holdState.unlockX;
      const udy = e.clientY - holdState.unlockY;
      const sdx = e.clientX - holdState.startX;
      const sdy = e.clientY - holdState.startY;
      if (udx * udx + udy * udy >= 64 || sdx * sdx + sdy * sdy >= 144) {
        cancelHold();
        activePointers.delete(e.pointerId);
        padEl.classList.remove('is-pressed');
        this._startPadDrag(index, e);
      }
    });

    const endPointer = (e) => {
      if (holdState && holdState.pointerId === e.pointerId) {
        cancelHold();
      }
      if (activePointers.has(e.pointerId)) {
        activePointers.delete(e.pointerId);
        if (activePointers.size === 0) {
          padEl.classList.remove('is-pressed');
        }
      }
    };

    padEl.addEventListener('pointerup', endPointer);
    padEl.addEventListener('pointercancel', endPointer);

    // Prevent context menu on touch long-press (only allow desktop mouse right-click shortcut)
    padEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (e.button === 2 && !holdState && !this._padDrag) {
        this.editor.open(index);
      }
    });

    // Keyboard accessibility on focused pad (Enter = hit)
    padEl.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        this.engine.unlock();
        this.hitPadLive(index, 1);
      }
    });

    // Drag & Drop audio sample directly onto any pad (iPad Split View / Desktop)
    padEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      padEl.classList.add('is-drag-over');
    });

    padEl.addEventListener('dragleave', () => {
      padEl.classList.remove('is-drag-over');
    });

    padEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      padEl.classList.remove('is-drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        await this.engine.unlock();
        await this.importSampleFile(index, file);
      }
    });
  }

  _startPadDrag(originIdx, startEvent) {
    if (this._pendingDragFinish) {
      this._pendingDragFinish();
    }

    const originEl = this._padElements[originIdx];
    const pad = this.pads[originIdx];
    if (!originEl || !pad) return;

    const padRects = this._padElements.map((el) => el.getBoundingClientRect());
    const originRect = padRects[originIdx];
    const gridRect = this.padGridEl.getBoundingClientRect();
    const stageRect = this.padStageEl.getBoundingClientRect();

    // Build floating elevated pad ghost
    const ghost = document.createElement('div');
    const loaded = pad.sourceType !== 'empty';
    const colorSpec = PAD_COLORS.find((c) => c.id === pad.color) || PAD_COLORS[0];
    ghost.className = `pad-drag-ghost${loaded ? ' is-loaded' : ''}`;
    ghost.style.setProperty('--pad-led', `var(${colorSpec.cssVar})`);
    ghost.style.left = `${originRect.left}px`;
    ghost.style.top = `${originRect.top}px`;
    ghost.style.width = `${originRect.width}px`;
    ghost.style.height = `${originRect.height}px`;

    const displayNum = String(PAD_DISPLAY_NUMBERS[originIdx]).padStart(2, '0');
    const isPublic = isPadPublic(pad);
    ghost.innerHTML = `
      <div class="pad-top">
        <span class="pad-index">${displayNum}</span>
        <span class="pad-status">
          <span class="pad-public-cloud${isPublic ? ' is-visible' : ''}" aria-hidden="true">${ICONS.publicCloud}</span>
          <span class="pad-choke"></span>
          <span class="pad-led"></span>
        </span>
      </div>
      <div class="pad-drag-trash-badge" aria-hidden="true">${ICONS.clear}</div>
      <div class="pad-bottom">
        <span class="pad-name"></span>
      </div>
    `;
    const ghostChokeEl = ghost.querySelector('.pad-choke');
    ghostChokeEl.textContent = loaded && pad.choke ? pad.choke : '';
    ghostChokeEl.classList.toggle('is-visible', Boolean(loaded && pad.choke));
    ghost.querySelector('.pad-name').textContent = loaded ? pad.name || '' : '';
    document.body.appendChild(ghost);

    originEl.classList.add('is-drag-origin');
    this.padGridEl.classList.add('is-dragging-pad');

    const grabOffsetX = startEvent.clientX - originRect.left;
    const grabOffsetY = startEvent.clientY - originRect.top;

    const onMove = (ev) => {
      if (!this._padDrag || ev.pointerId !== this._padDrag.pointerId) return;
      ev.preventDefault();
      this._updatePadDrag(ev.clientX, ev.clientY);
    };

    const onUp = (ev) => {
      if (!this._padDrag || ev.pointerId !== this._padDrag.pointerId) return;
      ev.preventDefault();
      this._finishPadDrag(ev.type === 'pointercancel');
    };

    this._padDrag = {
      originIdx,
      pointerId: startEvent.pointerId,
      ghost,
      padRects,
      originRect,
      gridRect,
      stageRect,
      grabOffsetX,
      grabOffsetY,
      lastX: startEvent.clientX,
      tilt: 0,
      hoveredIdx: originIdx,
      isOverTrash: false,
      onMove,
      onUp,
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    // Trigger initial lift position immediately
    ghost.getBoundingClientRect();
    ghost.classList.add('is-lifted');
    this._updatePadDrag(startEvent.clientX, startEvent.clientY);
  }

  _updatePadDrag(clientX, clientY) {
    const drag = this._padDrag;
    if (!drag) return;

    const { ghost, originRect, gridRect, padRects, grabOffsetX, grabOffsetY } = drag;
    const dx = clientX - grabOffsetX - originRect.left;
    const dy = clientY - grabOffsetY - originRect.top;

    const vx = clientX - drag.lastX;
    drag.lastX = clientX;
    const targetTilt = Math.max(-7, Math.min(7, vx * 0.35));
    drag.tilt = drag.tilt * 0.68 + targetTilt * 0.32;

    const isOutsideGrid =
      clientX < gridRect.left - 2 ||
      clientX > gridRect.right + 2 ||
      clientY < gridRect.top - 2 ||
      clientY > gridRect.bottom + 2;

    if (isOutsideGrid) {
      if (!drag.isOverTrash) {
        drag.isOverTrash = true;
        this._applyDragHover(null);
        this.padStageEl.classList.add('is-trash-zone');
        ghost.classList.add('is-over-trash');
        if (navigator.vibrate) {
          try {
            navigator.vibrate(14);
          } catch (_) {}
        }
      }
      this._positionTrashBadge(clientX, clientY, drag.stageRect, gridRect);
      ghost.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.92) rotate(${drag.tilt.toFixed(2)}deg)`;
      return;
    }

    // Inside 3x3 grid: clear trash overlay and smoothly preview swap target
    if (drag.isOverTrash) {
      drag.isOverTrash = false;
      this.padStageEl.classList.remove('is-trash-zone');
      ghost.classList.remove('is-over-trash');
    }

    // Nearest slot center inside gridRect (eliminates gap flicker between pads)
    let nearestIdx = drag.originIdx;
    let bestDistSq = Infinity;
    for (let i = 0; i < 9; i++) {
      const r = padRects[i];
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const distSq = (clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy);
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        nearestIdx = i;
      }
    }

    this._applyDragHover(nearestIdx);
    ghost.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1.06) rotate(${drag.tilt.toFixed(2)}deg)`;
  }

  _positionTrashBadge(clientX, clientY, stageRect, gridRect) {
    if (!this.trashOverlayIconEl) return;

    const spaces = {
      top: gridRect.top - stageRect.top,
      bottom: stageRect.bottom - gridRect.bottom,
      left: gridRect.left - stageRect.left,
      right: stageRect.right - gridRect.right,
    };

    // Prefer the side the finger dragged toward if that blank strip can fit the badge cleanly
    let side = null;
    if (clientY < gridRect.top && spaces.top >= 36) side = 'top';
    else if (clientY > gridRect.bottom && spaces.bottom >= 36) side = 'bottom';
    else if (clientX < gridRect.left && spaces.left >= 44) side = 'left';
    else if (clientX > gridRect.right && spaces.right >= 44) side = 'right';

    if (!side) {
      side = Object.entries(spaces).sort((a, b) => b[1] - a[1])[0][0];
    }

    let bx = stageRect.width * 0.5;
    let by = stageRect.height * 0.5;
    const gridRelLeft = gridRect.left - stageRect.left;
    const gridRelTop = gridRect.top - stageRect.top;
    const gridRelRight = gridRect.right - stageRect.left;
    const gridRelBottom = gridRect.bottom - stageRect.top;

    if (side === 'left') {
      bx = gridRelLeft * 0.5;
      by = stageRect.height * 0.5;
    } else if (side === 'right') {
      bx = gridRelRight + (stageRect.width - gridRelRight) * 0.5;
      by = stageRect.height * 0.5;
    } else if (side === 'top') {
      bx = stageRect.width * 0.5;
      by = Math.max(22, gridRelTop * 0.5);
    } else {
      bx = stageRect.width * 0.5;
      by = Math.min(stageRect.height - 22, gridRelBottom + (stageRect.height - gridRelBottom) * 0.5);
    }

    this.trashOverlayIconEl.style.left = `${bx.toFixed(1)}px`;
    this.trashOverlayIconEl.style.top = `${by.toFixed(1)}px`;
  }

  _applyDragHover(targetIdx) {
    const drag = this._padDrag;
    if (!drag || drag.hoveredIdx === targetIdx) return;

    const prevIdx = drag.hoveredIdx;
    if (prevIdx !== null && prevIdx !== drag.originIdx) {
      const prevEl = this._padElements[prevIdx];
      if (prevEl) {
        prevEl.classList.remove('is-swap-shifted');
        prevEl.style.transform = '';
      }
    }

    drag.hoveredIdx = targetIdx;

    if (targetIdx !== null && targetIdx !== drag.originIdx) {
      const targetEl = this._padElements[targetIdx];
      const targetRect = drag.padRects[targetIdx];
      const shiftX = drag.originRect.left - targetRect.left;
      const shiftY = drag.originRect.top - targetRect.top;
      if (targetEl) {
        targetEl.classList.add('is-swap-shifted');
        targetEl.style.transform = `translate3d(${shiftX.toFixed(1)}px, ${shiftY.toFixed(1)}px, 0)`;
      }
    }
  }

  _finishPadDrag(cancelled = false) {
    const drag = this._padDrag;
    if (!drag) return;
    this._padDrag = null;

    window.removeEventListener('pointermove', drag.onMove);
    window.removeEventListener('pointerup', drag.onUp);
    window.removeEventListener('pointercancel', drag.onUp);

    this.padStageEl.classList.remove('is-trash-zone');
    const { originIdx, hoveredIdx, isOverTrash, ghost, originRect, padRects } = drag;
    const originEl = this._padElements[originIdx];

    // Case 1: Dropped outside 3x3 -> Clear / trash the pad
    if (!cancelled && isOverTrash) {
      if (hoveredIdx !== null && hoveredIdx !== originIdx) {
        const prevEl = this._padElements[hoveredIdx];
        if (prevEl) {
          prevEl.classList.remove('is-swap-shifted');
          prevEl.style.transform = '';
        }
      }
      ghost.classList.add('is-vanishing');
      if (ghost.style.transform) {
        ghost.style.transform = ghost.style.transform.replace(/scale\([^)]+\)/, 'scale(0.55)');
      }

      this.pads[originIdx] = createDefaultPad(originIdx);
      if (originEl) originEl.classList.remove('is-drag-origin');
      this.padGridEl.classList.remove('is-dragging-pad');
      this._renderSinglePad(originIdx);
      if (this.timeline) this.timeline.draw();
      this._persistWorkingKit(true, { immediate: true });
      this._gcOrphanedSamples().catch(() => {});
      this._showStatus('CLEARED');

      const cleanupTimer = window.setTimeout(() => {
        ghost.remove();
        if (this._pendingDragFinish === flushTrash) this._pendingDragFinish = null;
      }, 190);

      const flushTrash = () => {
        window.clearTimeout(cleanupTimer);
        ghost.remove();
        this._pendingDragFinish = null;
      };
      this._pendingDragFinish = flushTrash;
      return;
    }

    // Case 2: Dropped onto a different pad slot -> Smooth spring settle + swap pads & looper events
    if (!cancelled && hoveredIdx !== null && hoveredIdx !== originIdx) {
      const targetEl = this._padElements[hoveredIdx];
      const targetRect = padRects[hoveredIdx];
      const destX = targetRect.left - originRect.left;
      const destY = targetRect.top - originRect.top;

      ghost.classList.add('is-settling');
      ghost.style.transform = `translate3d(${destX.toFixed(1)}px, ${destY.toFixed(1)}px, 0) scale(1) rotate(0deg)`;

      let finished = false;
      const commitSwap = () => {
        if (finished) return;
        finished = true;
        window.clearTimeout(settleTimer);
        if (this._pendingDragFinish === commitSwap) this._pendingDragFinish = null;

        // Swap pad data & keep indices accurate
        const movedPad = this.pads[originIdx];
        const displacedPad = this.pads[hoveredIdx];
        this.pads[hoveredIdx] = { ...movedPad, index: hoveredIdx };
        this.pads[originIdx] = { ...displacedPad, index: originIdx };

        // Keep any recorded loop events & sequencer tracks locked to the moved sounds
        this.looper.swapPads(originIdx, hoveredIdx);
        if (this.seqState) {
          swapSequencerPads(this.seqState, originIdx, hoveredIdx);
          this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
          if (this.seqView) this.seqView.setState(this.seqState);
          this._persistSequencerState({ markDirty: true, immediate: true });
        }

        // Reset transforms without transition flicker while DOM labels swap atomically
        if (targetEl) {
          targetEl.style.transition = 'none';
          targetEl.classList.remove('is-swap-shifted');
          targetEl.style.transform = '';
          targetEl.getBoundingClientRect();
          targetEl.style.transition = '';
        }
        if (originEl) originEl.classList.remove('is-drag-origin');
        this.padGridEl.classList.remove('is-dragging-pad');

        this._renderSinglePad(originIdx);
        this._renderSinglePad(hoveredIdx);
        if (this.timeline) this.timeline.draw();
        this._persistWorkingKit(true, { immediate: true });
        ghost.remove();
      };

      const settleTimer = window.setTimeout(commitSwap, 190);
      this._pendingDragFinish = commitSwap;
      return;
    }

    // Case 3: Cancelled or dropped back onto origin slot -> Spring ghost smoothly back home
    if (hoveredIdx !== null && hoveredIdx !== originIdx) {
      const prevEl = this._padElements[hoveredIdx];
      if (prevEl) {
        prevEl.classList.remove('is-swap-shifted');
        prevEl.style.transform = '';
      }
    }

    ghost.classList.remove('is-over-trash');
    ghost.classList.add('is-settling');
    ghost.style.transform = 'translate3d(0px, 0px, 0) scale(1) rotate(0deg)';

    let finished = false;
    const cancelReturn = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(returnTimer);
      if (this._pendingDragFinish === cancelReturn) this._pendingDragFinish = null;
      if (originEl) originEl.classList.remove('is-drag-origin');
      this.padGridEl.classList.remove('is-dragging-pad');
      ghost.remove();
    };

    const returnTimer = window.setTimeout(cancelReturn, 180);
    this._pendingDragFinish = cancelReturn;
  }

  _renderPads() {
    for (let i = 0; i < 9; i++) {
      this._renderSinglePad(i, { refreshSeq: false });
    }
    if (this.seqView) {
      this.seqView.refreshPads();
    }
  }

  _renderSinglePad(index, { refreshSeq = true } = {}) {
    const pad = this.pads[index];
    const el = this._padElements[index];
    if (!pad || !el) return;

    const loaded = pad.sourceType !== 'empty';
    const isPublic = isPadPublic(pad);
    el.classList.toggle('is-loaded', loaded);
    if (this.navPadDots && this.navPadDots[index]) {
      this.navPadDots[index].classList.toggle('is-loaded', loaded);
    }

    const colorSpec = PAD_COLORS.find((c) => c.id === pad.color) || PAD_COLORS[0];
    el.style.setProperty('--pad-led', `var(${colorSpec.cssVar})`);

    const nameEl = el.querySelector('.pad-name');
    nameEl.textContent = loaded ? pad.name || '' : '';

    const cloudEl = el.querySelector('.pad-public-cloud');
    if (cloudEl) {
      cloudEl.classList.toggle('is-visible', isPublic);
    }

    const chokeEl = el.querySelector('.pad-choke');
    chokeEl.textContent = loaded && pad.choke ? pad.choke : '';
    chokeEl.classList.toggle('is-visible', Boolean(loaded && pad.choke));

    const num = String(PAD_DISPLAY_NUMBERS[index]).padStart(2, '0');
    el.setAttribute(
      'aria-label',
      loaded ? `Pad ${num} ${pad.name}${isPublic ? ', public' : ''}` : `Pad ${num} empty`
    );

    if (refreshSeq && this.seqView) {
      this.seqView.refreshPads();
    }
  }

  _flashPad(index, delayMs = 0) {
    const el = this._padElements[index];
    if (!el) return;
    const triggerFlash = () => {
      el.classList.add('is-hit');
      if (this._hitTimers.has(index)) {
        window.clearTimeout(this._hitTimers.get(index));
      }
      const tid = window.setTimeout(() => {
        el.classList.remove('is-hit');
        this._hitTimers.delete(index);
      }, 150);
      this._hitTimers.set(index, tid);
    };

    if (delayMs > 4) {
      window.setTimeout(triggerFlash, delayMs);
    } else {
      triggerFlash();
    }
  }

  // =========================================================================
  // Audio Buffer Resolution & Pad Triggering
  // =========================================================================

  getPadBuffer(index) {
    const pad = this.pads[index];
    if (!pad || pad.sourceType === 'empty') return null;
    if ((pad.sourceType === 'custom' || pad.sourceType === 'public') && pad.sampleId) {
      return this.customBuffers.get(pad.sampleId) || null;
    }
    return null;
  }

  hitPadLive(index, velocity = 1) {
    const pad = this.pads[index];
    if (!pad || pad.sourceType === 'empty') return;
    const buf = this.getPadBuffer(index);
    if (!buf) return;

    this.engine.triggerPad(pad, buf, null, velocity);
    this._flashPad(index, 0);
    const st = this.looper.state;
    if (st === 'armed' || st === 'recording' || st === 'closing' || st === 'overdub') {
      this.looper.recordLiveHit(index, velocity);
      this.timeline.draw();
    }
  }

  _triggerPadAudio(padIndex, audioTime, velocity = 1, fromLooper = false, overrides = null) {
    const pad = this.pads[padIndex];
    const buf = this.getPadBuffer(padIndex);
    if (!pad || !buf) return;

    this.engine.triggerPad(pad, buf, audioTime, velocity, overrides);

    const delayMs = this.engine.ctx
      ? Math.max(0, (audioTime - this.engine.currentTime) * 1000)
      : 0;
    this._flashPad(padIndex, fromLooper ? delayMs : 0);
  }

  // =========================================================================
  // GitHub Shared Library Sync
  // =========================================================================

  _initSync() {
    this.syncModal = new SyncModal({
      backdropEl: this.syncBackdrop,
      onConfigChanged: () => {
        this._updateSyncIndicator();
        this._renderPresetMenu();
        if (this.editor && this.editor.isOpen) this.editor.refresh();
      },
      onSyncNow: () => this.syncPublicLibrary(),
    });
    this._updateSyncIndicator();
  }

  _updateSyncIndicator() {
    const connected = isSyncConnected(loadSyncConfig());
    this.syncBtn.classList.toggle('is-connected', connected);
    this.syncBtn.setAttribute('aria-label', connected ? 'GitHub Sync Connected' : 'GitHub Sync');
  }

  getMergedSoundLibrary() {
    const seen = new Set();
    const merged = [];

    // User's private sounds first
    for (const item of this.localSoundLibrary) {
      if (!item || seen.has(item.id)) continue;
      if (item.sourceType === 'builtin' || item.origin === 'builtin') continue;
      seen.add(item.id);
      merged.push({
        ...item,
        category: normalizeSoundCategory(item.category, item.name),
        visibility: item.visibility || 'private',
        origin: item.origin || 'local',
      });
    }

    // Shared GitHub public sounds
    for (const pub of this.publicSoundLibrary) {
      if (!pub || seen.has(pub.id) || this.hiddenPublicIds.has(pub.id)) continue;
      seen.add(pub.id);
      merged.push({
        ...pub,
        category: normalizeSoundCategory(pub.category, pub.name),
      });
    }

    return merged;
  }

  async syncPublicLibrary() {
    this._lastPublicSyncAt = Date.now();
    const [sounds, presets] = await Promise.all([
      this.syncPublicSounds(),
      this.syncPublicPresets(),
    ]);
    return { sounds, presets };
  }

  async syncPublicSounds() {
    const list = await fetchPublicSoundList(loadSyncConfig());
    if (Array.isArray(list)) {
      this.publicSoundLibrary = list;
      await saveMeta('cachedPublicSounds', list);
      if (this.editor && this.editor.isOpen) {
        this.editor.refresh();
      }
      if (this.combineView && this.combineView.isPickerOpen) {
        this.combineView._renderPickerList();
      }
      return list.length;
    }
    return this.publicSoundLibrary.length;
  }

  async syncPublicPresets() {
    const list = await fetchPublicPresetList(loadSyncConfig());
    if (Array.isArray(list)) {
      this.publicPresets = list;
      await saveMeta('cachedPublicPresets', list);
      if (this._hydrated && !this._ensureActivePresetExists()) {
        return list.length;
      }
      this._renderPresetMenu();
      return list.length;
    }
    return this.publicPresets.length;
  }

  async _ensurePublicSoundDecoded(sampleId, publicFile) {
    if (!sampleId) return null;
    if (this.customBuffers.has(sampleId)) return this.customBuffers.get(sampleId);

    // 1. Check local IndexedDB cache first (instant + offline-ready)
    const cached = await loadSampleBlob(sampleId);
    if (cached && cached.arrayBuffer) {
      try {
        if (cached.sha256) this._sampleHashCache.set(sampleId, cached.sha256);
        const decoded = await this.engine.decodeAudioData(cached.arrayBuffer);
        this.customBuffers.set(sampleId, decoded);
        return decoded;
      } catch (_) {}
    }

    // 2. Fetch from GitHub Pages (or GitHub API fallback if freshly published)
    const entry =
      this.publicSoundLibrary.find((s) => s.id === sampleId) ||
      (publicFile ? { id: sampleId, file: publicFile } : null);
    if (!entry || !entry.file) return null;

    this._sampleOpsInFlight++;
    try {
      const bytes = await fetchPublicSoundBytes(entry, loadSyncConfig());
      const decoded = await this.engine.decodeAudioData(bytes);
      const sha256 = entry.sha256 || (await computeAudioHash(bytes));
      if (sha256) this._sampleHashCache.set(sampleId, sha256);
      this.customBuffers.set(sampleId, decoded);
      await saveSampleBlob(sampleId, `${entry.name || sampleId}.wav`, bytes, 'audio/wav', sha256);
      return decoded;
    } catch (_) {
      return null;
    } finally {
      this._sampleOpsInFlight--;
    }
  }

  async _resolveSampleWavBytes(sampleId) {
    if (sampleId) {
      const blobRec = await loadSampleBlob(sampleId);
      if (blobRec && blobRec.arrayBuffer) {
        if (blobRec.mimeType === 'audio/wav') {
          if (blobRec.sha256) this._sampleHashCache.set(sampleId, blobRec.sha256);
          return blobRec.arrayBuffer;
        }
        const decoded =
          this.customBuffers.get(sampleId) ||
          (await this.engine.decodeAudioData(blobRec.arrayBuffer));
        const wavBlob = encodeAudioBufferToWavBlob(decoded);
        return await wavBlob.arrayBuffer();
      }
      if (this.customBuffers.has(sampleId)) {
        const wavBlob = encodeAudioBufferToWavBlob(this.customBuffers.get(sampleId));
        return await wavBlob.arrayBuffer();
      }
    }
    return null;
  }

  async _getSampleHash(sampleId, arrayBuffer = null) {
    if (sampleId && this._sampleHashCache.has(sampleId)) {
      return this._sampleHashCache.get(sampleId);
    }

    if (arrayBuffer && arrayBuffer.byteLength > 0) {
      const hash = await computeAudioHash(arrayBuffer);
      if (sampleId && hash) this._sampleHashCache.set(sampleId, hash);
      return hash;
    }

    if (!sampleId) return null;

    const pub = this.publicSoundLibrary.find((s) => s.id === sampleId);
    if (pub && pub.sha256) {
      this._sampleHashCache.set(sampleId, pub.sha256);
      return pub.sha256;
    }

    const blobRec = await loadSampleBlob(sampleId);
    if (blobRec) {
      if (blobRec.sha256 && blobRec.mimeType === 'audio/wav') {
        this._sampleHashCache.set(sampleId, blobRec.sha256);
        return blobRec.sha256;
      }
      const wavBytes = await this._resolveSampleWavBytes(sampleId, null);
      if (wavBytes) {
        const hash = await computeAudioHash(wavBytes);
        if (hash) this._sampleHashCache.set(sampleId, hash);
        return hash;
      }
    } else if (this.customBuffers.has(sampleId)) {
      const wavBytes = await this._resolveSampleWavBytes(sampleId, null);
      if (wavBytes) {
        const hash = await computeAudioHash(wavBytes);
        if (hash) this._sampleHashCache.set(sampleId, hash);
        return hash;
      }
    }

    return null;
  }

  async _findExistingPublicSound(
    audioHash,
    { params = null, audioOnly = false, matchName = null, fetchUncheckedByName = false } = {}
  ) {
    if (!audioHash || !this.publicSoundLibrary.length) return null;
    const targetParamSig = normalizeParamsSignature(params);
    const matchesEntry = (pub) => {
      if (!pub || this.hiddenPublicIds.has(pub.id)) return false;
      if (audioOnly) return true;
      return normalizeParamsSignature(pub.params) === targetParamSig;
    };

    // 1. Fast path: entries that already store sha256 in sounds/manifest.json or in-memory cache
    const directMatches = [];
    for (const pub of this.publicSoundLibrary) {
      if (!matchesEntry(pub)) continue;
      const knownHash = pub.sha256 || this._sampleHashCache.get(pub.id) || null;
      if (knownHash && knownHash === audioHash) {
        directMatches.push(pub);
      }
    }
    if (directMatches.length) {
      if (audioOnly) {
        return directMatches.find((p) => normalizeParamsSignature(p.params) === '') || directMatches[0];
      }
      return directMatches[0];
    }

    // 2. Fallback for legacy public entries (published before sha256 was stored in manifest.json)
    const normalizedMatchName = matchName ? String(matchName).trim().toLowerCase() : '';
    const legacyCandidates = this.publicSoundLibrary.filter(
      (pub) => matchesEntry(pub) && !pub.sha256 && !this._sampleHashCache.has(pub.id)
    );
    const legacyMatches = [];

    for (const pub of legacyCandidates) {
      let hash = null;
      const cached = await loadSampleBlob(pub.id);
      if (cached && cached.arrayBuffer) {
        hash = cached.sha256 || (await computeAudioHash(cached.arrayBuffer));
        if (hash) this._sampleHashCache.set(pub.id, hash);
      } else if (
        fetchUncheckedByName &&
        normalizedMatchName &&
        String(pub.name || '').trim().toLowerCase() === normalizedMatchName
      ) {
        try {
          const bytes = await fetchPublicSoundBytes(pub, loadSyncConfig());
          hash = await computeAudioHash(bytes);
          if (hash) this._sampleHashCache.set(pub.id, hash);
        } catch (_) {}
      }
      if (hash && hash === audioHash) {
        legacyMatches.push(pub);
      }
    }

    if (legacyMatches.length) {
      if (audioOnly) {
        return legacyMatches.find((p) => normalizeParamsSignature(p.params) === '') || legacyMatches[0];
      }
      return legacyMatches[0];
    }

    return null;
  }

  async _findExistingPrivateSound(audioHash, { name = null, params = null } = {}) {
    if (!audioHash) return null;
    const targetParamSig = normalizeParamsSignature(params);
    const normName = name ? String(name).trim().toLowerCase() : null;

    for (const item of this.localSoundLibrary) {
      if (!item || item.sourceType !== 'custom' || !item.sampleId) continue;
      if (normalizeParamsSignature(item.params) !== targetParamSig) continue;
      if (normName && String(item.name || '').trim().toLowerCase() !== normName) continue;
      const itemHash = await this._getSampleHash(item.sampleId);
      if (itemHash && itemHash === audioHash) {
        return item;
      }
    }
    return null;
  }

  async _upgradeLocalSampleReferencesToPublic(oldSampleIds, audioHash, published, { persistKit = true } = {}) {
    if (!published || !published.id) return false;
    const oldIdSet = new Set((oldSampleIds || []).filter((id) => typeof id === 'string' && id));
    const pubParamSig = normalizeParamsSignature(published.params);

    const matchesLocalSample = async (sampleId) => {
      if (!sampleId || sampleId === published.id) return false;
      if (oldIdSet.has(sampleId)) return true;
      if (!audioHash) return false;
      const hash = await this._getSampleHash(sampleId);
      return Boolean(hash && hash === audioHash);
    };

    // 1. Upgrade any active custom pads pointing at the same local sample / identical WAV bytes
    let updatedPads = false;
    for (let i = 0; i < this.pads.length; i++) {
      const pad = this.pads[i];
      if (!pad || pad.sourceType !== 'custom' || !pad.sampleId) continue;
      if (await matchesLocalSample(pad.sampleId)) {
        pad.sourceType = 'public';
        pad.visibility = 'public';
        pad.sampleId = published.id;
        pad.publicFile = published.file;
        updatedPads = true;
      }
    }

    if (updatedPads) {
      this._renderPads();
      if (persistKit) this._persistWorkingKit(false, { immediate: true });
    }

    // 2. Upgrade matching custom pads inside saved private presets so promoting them later never re-uploads
    for (let pIdx = 0; pIdx < this.userPresets.length; pIdx++) {
      const preset = this.userPresets[pIdx];
      if (!preset || !Array.isArray(preset.pads)) continue;
      let presetChanged = false;
      for (const pad of preset.pads) {
        if (!pad || pad.sourceType !== 'custom' || !pad.sampleId) continue;
        if (await matchesLocalSample(pad.sampleId)) {
          pad.sourceType = 'public';
          pad.visibility = 'public';
          pad.sampleId = published.id;
          pad.publicFile = published.file;
          presetChanged = true;
        }
      }
      if (presetChanged) {
        await saveUserPreset(preset);
      }
    }

    // 3. Remove any redundant private library entries that are now promoted to this public sound
    if (this.localSoundLibrary.length) {
      const kept = [];
      let removedPrivate = false;
      for (const item of this.localSoundLibrary) {
        if (
          item &&
          item.sourceType === 'custom' &&
          item.sampleId &&
          normalizeParamsSignature(item.params) === pubParamSig &&
          (await matchesLocalSample(item.sampleId))
        ) {
          removedPrivate = true;
          continue;
        }
        kept.push(item);
      }
      if (removedPrivate) {
        this.localSoundLibrary = kept;
        await saveMeta('soundLibrary', this.localSoundLibrary);
      }
    }

    if (this.editor && this.editor.isOpen && updatedPads) {
      this.editor.refresh();
    }

    return updatedPads;
  }

  async _publishPrivateLibraryEntry(entry) {
    const cfg = loadSyncConfig();
    if (!isSyncConnected(cfg)) {
      this.syncModal.open({
        onConnected: async () => {
          await this._publishPrivateLibraryEntry(entry);
          if (this.editor && this.editor.isOpen) this.editor.refresh();
        },
      });
      return;
    }

    let publishedOk = false;
    this._sampleOpsInFlight++;
    try {
      const arrayBuffer = await this._resolveSampleWavBytes(entry.sampleId);

      if (!arrayBuffer) {
        this._showStatus('ERROR');
        return;
      }

      const audioHash = await computeAudioHash(arrayBuffer);
      let published = await this._findExistingPublicSound(audioHash, {
        params: entry.params || null,
        matchName: entry.name,
        fetchUncheckedByName: true,
      });

      if (!published) {
        published = await publishSoundToGitHub({
          config: cfg,
          name: entry.name,
          category: normalizeSoundCategory(entry.category, entry.name),
          color: entry.color || 'amber',
          choke: entry.choke || '',
          params: entry.params || null,
          sha256: audioHash,
          arrayBuffer,
        });
      }

      if (audioHash) {
        published = { ...published, sha256: published.sha256 || audioHash };
        this._sampleHashCache.set(published.id, published.sha256);
      }

      // Cache locally under the public ID so playback stays instant & offline
      const decoded =
        (entry.sampleId && this.customBuffers.get(entry.sampleId)) ||
        (await this.engine.decodeAudioData(arrayBuffer));
      this.customBuffers.set(published.id, decoded);
      await saveSampleBlob(
        published.id,
        `${published.name}.wav`,
        arrayBuffer,
        'audio/wav',
        published.sha256 || audioHash
      );

      // Replace private entry with public entry cleanly
      this.localSoundLibrary = this.localSoundLibrary.filter((item) => item.id !== entry.id);
      this.publicSoundLibrary = [
        ...this.publicSoundLibrary.filter((p) => p.id !== published.id),
        published,
      ];
      await saveMeta('soundLibrary', this.localSoundLibrary);
      await saveMeta('cachedPublicSounds', this.publicSoundLibrary);

      // Upgrade any custom pads/presets pointing at the promoted private sample
      if (entry.sampleId) {
        await this._upgradeLocalSampleReferencesToPublic([entry.sampleId], audioHash, published, {
          persistKit: true,
        });
      }

      publishedOk = true;
      this._showStatus('PUBLISHED');
    } catch (_) {
      this._showStatus('ERROR');
    } finally {
      this._sampleOpsInFlight--;
    }

    if (publishedOk) {
      this._gcOrphanedSamples().catch(() => {});
    }
  }

  async _publishAudioBufferToGitHub(audioBuffer, name, category = null, meta = null) {
    const cfg = loadSyncConfig();
    if (!isSyncConnected(cfg)) {
      this.syncModal.open({
        onConnected: async () => {
          await this._publishAudioBufferToGitHub(audioBuffer, name, category, meta);
        },
      });
      return null;
    }

    let published = null;
    this._sampleOpsInFlight++;
    try {
      const wavBlob = encodeAudioBufferToWavBlob(audioBuffer);
      const arrayBuffer = await wavBlob.arrayBuffer();
      const audioHash = await computeAudioHash(arrayBuffer);

      published = await this._findExistingPublicSound(audioHash, {
        params: null,
        matchName: name,
        fetchUncheckedByName: true,
      });

      if (!published) {
        published = await publishSoundToGitHub({
          config: cfg,
          name,
          category: normalizeSoundCategory(category, name),
          color: 'amber',
          choke: '',
          sha256: audioHash,
          arrayBuffer,
        });
      }

      if (audioHash) {
        published = { ...published, sha256: published.sha256 || audioHash };
        this._sampleHashCache.set(published.id, published.sha256);
      }

      this.customBuffers.set(published.id, audioBuffer);
      await saveSampleBlob(
        published.id,
        `${published.name}.wav`,
        arrayBuffer,
        'audio/wav',
        published.sha256 || audioHash
      );
      this.publicSoundLibrary = [
        ...this.publicSoundLibrary.filter((p) => p.id !== published.id),
        published,
      ];
      await saveMeta('cachedPublicSounds', this.publicSoundLibrary);

      const localIds = meta?.localSampleId ? [meta.localSampleId] : [];
      await this._upgradeLocalSampleReferencesToPublic(localIds, audioHash, published, {
        persistKit: true,
      });

      this._showStatus('PUBLISHED');
    } catch (_) {
      this._showStatus('ERROR');
      published = null;
    } finally {
      this._sampleOpsInFlight--;
    }

    if (published) {
      this._gcOrphanedSamples().catch(() => {});
    }
    return published;
  }

  /**
   * Ensures every custom local sample used by a preset is uploaded to GitHub
   * before publishing/updating a public preset so all pads play across every device.
   * Deduplicates against existing public sounds (and across pads) by SHA-256 content hash
   * so already-published sounds are reused rather than duplicated.
   */
  async _preparePadsForPublicPreset(rawPads, config) {
    this._sampleOpsInFlight++;
    try {
      // Refresh live public sound manifest first so sounds published from any device are seen
      try {
        const latestPublic = await fetchPublicSoundList(config);
        if (Array.isArray(latestPublic)) {
          this.publicSoundLibrary = latestPublic;
          await saveMeta('cachedPublicSounds', latestPublic);
        }
      } catch (_) {}

      const prepared = clonePads(rawPads);
      const uploadedByLocalId = new Map();
      const uploadedByHash = new Map();
      let activePadsUpgraded = false;

      for (let i = 0; i < prepared.length; i++) {
        const p = prepared[i];
        if (p.sourceType !== 'custom' || !p.sampleId) continue;

        const oldLocalId = p.sampleId;
        let pub = uploadedByLocalId.get(oldLocalId) || null;
        let audioHash = null;

        if (!pub) {
          const arrayBuffer = await this._resolveSampleWavBytes(oldLocalId);
          if (!arrayBuffer) continue;
          audioHash = await computeAudioHash(arrayBuffer);

          pub =
            (audioHash && uploadedByHash.get(audioHash)) ||
            (await this._findExistingPublicSound(audioHash, {
              audioOnly: true,
              matchName: p.name,
              fetchUncheckedByName: true,
            }));

          if (!pub) {
            const cleanName = (p.name || 'DRUM').trim().slice(0, MAX_SOUND_NAME_LEN) || 'DRUM';
            pub = await publishSoundToGitHub({
              config,
              name: cleanName,
              category: inferSoundCategory(cleanName),
              color: p.color || 'amber',
              choke: p.choke || '',
              sha256: audioHash,
              reuseByAudioOnly: true,
              arrayBuffer,
            });
          }

          if (audioHash) {
            pub = { ...pub, sha256: pub.sha256 || audioHash };
            this._sampleHashCache.set(pub.id, pub.sha256);
            uploadedByHash.set(audioHash, pub);
          }
          uploadedByLocalId.set(oldLocalId, pub);

          const decoded =
            this.customBuffers.get(oldLocalId) ||
            this.customBuffers.get(pub.id) ||
            (await this.engine.decodeAudioData(arrayBuffer));
          this.customBuffers.set(pub.id, decoded);
          await saveSampleBlob(
            pub.id,
            `${pub.name}.wav`,
            arrayBuffer,
            'audio/wav',
            pub.sha256 || audioHash
          );
          this.publicSoundLibrary = [
            ...this.publicSoundLibrary.filter((s) => s.id !== pub.id),
            pub,
          ];
          await saveMeta('cachedPublicSounds', this.publicSoundLibrary);
        }

        p.sourceType = 'public';
        p.visibility = 'public';
        p.sampleId = pub.id;
        p.publicFile = pub.file;

        // Upgrade matching active pads, private presets & remove redundant private library twins
        const upgraded = await this._upgradeLocalSampleReferencesToPublic(
          [oldLocalId],
          audioHash || pub.sha256 || null,
          pub,
          { persistKit: false }
        );
        if (upgraded) activePadsUpgraded = true;
      }

      if (activePadsUpgraded) {
        this._renderPads();
      }
      return prepared;
    } finally {
      this._sampleOpsInFlight--;
    }
  }

  // =========================================================================
  // Pad Edit Sheet & Sample Import
  // =========================================================================

  _initEditor() {
    this.editor = new PadEditor({
      backdropEl: this.editorBackdrop,
      getPad: (idx) => this.pads[idx],
      getPadBuffer: (idx) => this.getPadBuffer(idx),
      getSoundLibrary: () => this.getMergedSoundLibrary(),
      isSyncConnected: () => isSyncConnected(loadSyncConfig()),
      isOverlayOpen: () =>
        Boolean(
          this.soundSaveModal?.isOpen ||
            this.beatExportModal?.isOpen ||
            this.syncModal?.isOpen ||
            this.settingsModal?.isOpen
        ),
      onUpdatePad: (idx, patch) => {
        Object.assign(this.pads[idx], patch);
        this._renderSinglePad(idx);
        this._persistWorkingKit();
      },
      onAuditionPad: (idx) => {
        this.engine.unlock();
        const pad = this.pads[idx];
        const buf = this.getPadBuffer(idx);
        if (pad && buf) {
          if (this._editorAuditionHandle) {
            this._editorAuditionHandle.chokeAt(this.engine.currentTime);
            this._editorAuditionHandle = null;
          }
          this._editorAuditionHandle = this.engine.triggerPad(pad, buf, null, 1);
          this._flashPad(idx, 0);
        }
      },
      onImportFile: async (idx, file) => {
        await this.engine.unlock();
        await this.importSampleFile(idx, file);
      },
      onOpenSaveModal: async (idx) => {
        await this._openPadSaveModal(idx);
      },
      onSelectLibrarySound: async (idx, entry) => {
        await this.engine.unlock();
        if (!entry) return;
        const isPublic = entry.visibility === 'public' || entry.sourceType === 'public';

        const baseOverrides = {
          name: (entry.name || entry.shortLabel || 'SOUND').slice(0, MAX_SOUND_NAME_LEN).toUpperCase(),
          sourceType: entry.sourceType,
          visibility: isPublic ? 'public' : 'private',
          sampleId:
            entry.sourceType === 'custom' || entry.sourceType === 'public'
              ? entry.sampleId || entry.id
              : null,
          publicFile: entry.file || null,
          color: entry.color || 'amber',
          choke: entry.choke || '',
          ...(entry.params || {}),
        };
        this.pads[idx] = createDefaultPad(idx, baseOverrides);

        if (entry.sourceType === 'public') {
          await this._ensurePublicSoundDecoded(this.pads[idx].sampleId, entry.file);
        } else if (entry.sourceType === 'custom' && entry.sampleId && !this.customBuffers.has(entry.sampleId)) {
          await this._decodeCustomPadSamples([this.pads[idx]]);
        }

        this._renderSinglePad(idx);
        const buf = this.getPadBuffer(idx);
        if (buf) {
          this.engine.triggerPad(this.pads[idx], buf, null, 1);
          this._flashPad(idx, 0);
        }
        this._persistWorkingKit(true, { immediate: true });
        this._gcOrphanedSamples().catch(() => {});
      },
      onPublishLibrarySound: async (entry) => {
        await this._publishPrivateLibraryEntry(entry);
      },
      onRemoveLibrarySound: async (entry) => {
        if (!entry) return;
        if (entry.origin === 'github') {
          const cfg = loadSyncConfig();
          if (isSyncConnected(cfg)) {
            try {
              await deletePublicSoundFromGitHub({ config: cfg, entry });
              this.publicSoundLibrary = this.publicSoundLibrary.filter((p) => p.id !== entry.id);
              await saveMeta('cachedPublicSounds', this.publicSoundLibrary);
              this._showStatus('REMOVED');
              this._gcOrphanedSamples().catch(() => {});
            } catch (_) {
              this._showStatus('ERROR');
            }
          } else {
            this.hiddenPublicIds.add(entry.id);
            await saveMeta('hiddenPublicIds', Array.from(this.hiddenPublicIds));
          }
          return;
        }

        this.localSoundLibrary = this.localSoundLibrary.filter((item) => item.id !== entry.id);
        await saveMeta('soundLibrary', this.localSoundLibrary);
        this._gcOrphanedSamples().catch(() => {});
      },
      onClearPad: (idx) => {
        this.pads[idx] = createDefaultPad(idx);
        this._renderSinglePad(idx);
        this._persistWorkingKit(true, { immediate: true });
        this._gcOrphanedSamples().catch(() => {});
      },
    });

    const origEditorClose = this.editor.close.bind(this.editor);
    this.editor.close = () => {
      origEditorClose();
      this._flushPendingSaves();
    };
  }

  async _openPadSaveModal(padIndex) {
    const pad = this.pads[padIndex];
    const rawBuf = this.getPadBuffer(padIndex);
    if (!pad || pad.sourceType === 'empty' || !rawBuf || !this.soundSaveModal) return;

    const hasEdits = hasPadSoundEdits(pad);
    let renderedBuf = rawBuf;

    if (hasEdits) {
      await this.engine.unlock();
      renderedBuf = await renderPadToAudioBuffer({
        pad,
        buffer: rawBuf,
        bpm: this.looper.bpm,
        sampleRate: this.engine.ctx?.sampleRate || rawBuf.sampleRate || 44100,
      });
    }

    const num = PAD_DISPLAY_NUMBERS[padIndex] ?? padIndex + 1;
    const fallbackName = `PAD ${String(num).padStart(2, '0')}`;
    const defaultName = (pad.name || '').trim() || fallbackName;

    this.soundSaveModal.open({
      getBuffer: () => renderedBuf,
      defaultName,
      fallbackName,
      padSectionLabel: 'RESAMPLE TO PAD',
      padSectionMeta: hasEdits ? 'BAKES TRIM & FX' : 'COPIES TO PAD',
    });
  }

  _initSoundSaveModal() {
    this.soundSaveModal = new SoundSaveModal({
      backdropEl: this.synthSaveBackdrop,
      getPads: () => this.pads,
      onDownloadWav: async (audioBuffer, name) => {
        const blob = encodeAudioBufferToWavBlob(audioBuffer);
        const slug =
          name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'quick-drum';
        downloadWavBlob(blob, `${slug}.wav`);
        this._showStatus('WAV');
      },
      onSaveToLibrary: async (audioBuffer, name, category = null, meta = null) => {
        this._sampleOpsInFlight++;
        try {
          const wavBlob = encodeAudioBufferToWavBlob(audioBuffer);
          const arrayBuffer = await wavBlob.arrayBuffer();
          const audioHash = await computeAudioHash(arrayBuffer);

          // If this exact sound is already published publicly, avoid creating a duplicate private twin
          const existingPublic =
            meta?.publicEntry ||
            (await this._findExistingPublicSound(audioHash, { params: null, matchName: name }));
          if (existingPublic) {
            this._showStatus('SAVED');
            if (this.editor && this.editor.isOpen) this.editor.refresh({ rebuildSoundMenu: true });
            return { publicEntry: existingPublic, localSampleId: null };
          }

          // If an identical private library entry already exists, reuse it cleanly
          const existingPrivate = await this._findExistingPrivateSound(audioHash, {
            name,
            params: null,
          });
          if (existingPrivate) {
            this._showStatus('SAVED');
            if (this.editor && this.editor.isOpen) this.editor.refresh({ rebuildSoundMenu: true });
            return { localSampleId: existingPrivate.sampleId, publicEntry: null };
          }

          let sampleId = meta?.localSampleId || null;
          if (!sampleId || (!this.customBuffers.has(sampleId) && !(await loadSampleBlob(sampleId)))) {
            const stored = await this._storeSynthesizedSample(audioBuffer, name, {
              arrayBuffer,
              sha256: audioHash,
            });
            sampleId = stored.sampleId;
          } else {
            if (!this.customBuffers.has(sampleId)) {
              this.customBuffers.set(sampleId, audioBuffer);
            }
            if (audioHash) {
              this._sampleHashCache.set(sampleId, audioHash);
            }
          }

          const entry = {
            id: `snd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: name.slice(0, MAX_SOUND_NAME_LEN),
            shortLabel: name.slice(0, MAX_SOUND_NAME_LEN).toUpperCase(),
            category: normalizeSoundCategory(category, name),
            sourceType: 'custom',
            visibility: 'private',
            origin: 'local',
            sampleId,
            file: null,
            color: 'amber',
            choke: '',
          };
          this.localSoundLibrary = [...this.localSoundLibrary, entry];
          await saveMeta('soundLibrary', this.localSoundLibrary);
          if (this.editor && this.editor.isOpen) {
            this.editor.refresh({ rebuildSoundMenu: true });
          }
          this._showStatus('SAVED');
          return { localSampleId: sampleId, publicEntry: null };
        } finally {
          this._sampleOpsInFlight--;
        }
      },
      onPublishPublic: async (audioBuffer, name, category = null, meta = null) => {
        const published = await this._publishAudioBufferToGitHub(audioBuffer, name, category, meta);
        if (this.editor && this.editor.isOpen) {
          this.editor.refresh({ rebuildSoundMenu: true });
        }
        return published;
      },
      onSaveToPad: async (padIndex, audioBuffer, name, meta = null) => {
        let saved = false;
        let result = null;
        this._sampleOpsInFlight++;
        try {
          const wavBlob = encodeAudioBufferToWavBlob(audioBuffer);
          const arrayBuffer = await wavBlob.arrayBuffer();
          const audioHash = await computeAudioHash(arrayBuffer);

          // Reuse existing public sound if user already published this exact sound (in this modal or earlier!)
          const publicEntry =
            meta?.publicEntry ||
            (await this._findExistingPublicSound(audioHash, { params: null, matchName: name }));

          const existingColor = this.pads[padIndex]?.color || 'amber';
          if (publicEntry && publicEntry.id) {
            if (audioHash) this._sampleHashCache.set(publicEntry.id, publicEntry.sha256 || audioHash);
            this.customBuffers.set(publicEntry.id, audioBuffer);
            await saveSampleBlob(
              publicEntry.id,
              `${publicEntry.name || name}.wav`,
              arrayBuffer,
              'audio/wav',
              publicEntry.sha256 || audioHash
            );
            this.pads[padIndex] = createDefaultPad(padIndex, {
              name: name.slice(0, MAX_SOUND_NAME_LEN).toUpperCase(),
              sourceType: 'public',
              visibility: 'public',
              sampleId: publicEntry.id,
              publicFile: publicEntry.file || null,
              color: existingColor,
            });
            result = { publicEntry, localSampleId: null };
          } else {
            let sampleId = meta?.localSampleId || null;
            if (!sampleId) {
              const existingPrivate = await this._findExistingPrivateSound(audioHash, {
                params: null,
              });
              if (existingPrivate) sampleId = existingPrivate.sampleId;
            }
            if (!sampleId || (!this.customBuffers.has(sampleId) && !(await loadSampleBlob(sampleId)))) {
              const stored = await this._storeSynthesizedSample(audioBuffer, name, {
                arrayBuffer,
                sha256: audioHash,
              });
              sampleId = stored.sampleId;
            } else {
              if (!this.customBuffers.has(sampleId)) {
                this.customBuffers.set(sampleId, audioBuffer);
              }
              if (audioHash) {
                this._sampleHashCache.set(sampleId, audioHash);
              }
            }

            this.pads[padIndex] = createDefaultPad(padIndex, {
              name: name.slice(0, MAX_SOUND_NAME_LEN).toUpperCase(),
              sourceType: 'custom',
              visibility: 'private',
              sampleId,
              color: existingColor,
            });
            result = { localSampleId: sampleId, publicEntry: null };
          }

          this._renderSinglePad(padIndex);
          if (this.editor && this.editor.isOpen) {
            this.editor.refresh({ rebuildSoundMenu: true });
          }
          this._persistWorkingKit(true, { immediate: true });
          this._showStatus('SAVED');
          saved = true;
        } finally {
          this._sampleOpsInFlight--;
        }
        if (saved) this._gcOrphanedSamples().catch(() => {});
        return result;
      },
    });
  }

  _initBeatExportModal() {
    if (!this.beatExportBackdrop) return;
    this.beatExportModal = new BeatExportModal({
      backdropEl: this.beatExportBackdrop,
      getPads: () => this.pads,
      onDownloadWav: async (name) => {
        await this.exportWav(name);
      },
      onResampleToPad: async (padIndex, name) => {
        return await this.resampleBeatToPad(padIndex, name);
      },
    });
  }

  _initSynth() {
    this.synthView = new DrumSynthView({
      containerEl: this.synthViewEl,
      saveModal: this.soundSaveModal,
      engine: this.engine,
    });
  }

  async _resolveLibraryEntryBuffer(entry) {
    if (!entry) return null;
    const sampleId = entry.sampleId || entry.id;
    if (!sampleId) return null;

    if (entry.sourceType === 'public' || entry.visibility === 'public') {
      return await this._ensurePublicSoundDecoded(sampleId, entry.file);
    }

    if (this.customBuffers.has(sampleId)) {
      return this.customBuffers.get(sampleId);
    }

    const rec = await loadSampleBlob(sampleId);
    if (rec && rec.arrayBuffer) {
      try {
        const decoded = await this.engine.decodeAudioData(rec.arrayBuffer);
        this.customBuffers.set(sampleId, decoded);
        return decoded;
      } catch (_) {}
    }
    return null;
  }

  async _resolvePadBuffer(padIndex) {
    const existing = this.getPadBuffer(padIndex);
    if (existing) return existing;
    const pad = this.pads[padIndex];
    if (!pad || pad.sourceType === 'empty' || !pad.sampleId) return null;
    if (pad.sourceType === 'public') {
      return await this._ensurePublicSoundDecoded(pad.sampleId, pad.publicFile);
    }
    await this._decodeCustomPadSamples([pad]);
    return this.getPadBuffer(padIndex);
  }

  _initCombiner() {
    if (!this.combineViewEl || !this.combinePickerBackdrop) return;
    this.combineView = new SampleCombinerView({
      containerEl: this.combineViewEl,
      pickerBackdropEl: this.combinePickerBackdrop,
      saveModal: this.soundSaveModal,
      engine: this.engine,
      getBpm: () => this.looper.bpm,
      getPads: () => this.pads,
      getPadBuffer: (idx) => this.getPadBuffer(idx),
      resolvePadBuffer: (idx) => this._resolvePadBuffer(idx),
      getSoundLibrary: () => this.getMergedSoundLibrary(),
      resolveLibraryBuffer: (entry) => this._resolveLibraryEntryBuffer(entry),
      onStatus: (word) => this._showStatus(word),
    });
  }

  _initFx() {
    this.fxView = new MasterFxView({
      containerEl: this.fxViewEl,
      initialState: this.masterFxState,
      getCompressorReduction: () => this.engine.getCompressorReduction(),
      onChange: (nextState) => {
        this.engine.unlock();
        this.masterFxState = cloneMasterFx(nextState);
        this.engine.setMasterFx(this.masterFxState);
        this._updateFxNavIndicator();
        this._persistMasterFx({ markDirty: true });
      },
    });
    this._updateFxNavIndicator();
  }

  toggleMasterFxBypass() {
    this.engine.unlock();
    const nextBypassed = !Boolean(this.masterFxState.bypassed);
    this.masterFxState = cloneMasterFx({
      ...this.masterFxState,
      bypassed: nextBypassed,
    });
    this.engine.setMasterFx(this.masterFxState);
    if (this.fxView) this.fxView.setState(this.masterFxState);
    this._updateFxNavIndicator();
    this._persistMasterFx({ markDirty: true, immediate: true });
    this._showStatus(nextBypassed ? 'FX BYPASSED' : 'FX ACTIVE');
  }

  _updateFxNavIndicator() {
    if (!this.navFxBtn || !this.masterFxState) return;
    const bypassed = Boolean(this.masterFxState.bypassed);
    this.navFxBtn.classList.toggle('is-bypassed', bypassed);

    if (this.navFxDots) {
      for (const modId of ['eq', 'comp', 'tape', 'reverb']) {
        const dotEl = this.navFxDots[modId];
        if (!dotEl) continue;
        const lit = !bypassed && Boolean(this.masterFxState[modId]?.enabled);
        dotEl.classList.toggle('is-on', lit);
      }
    }

    if (this.fxBypassBtn) {
      this.fxBypassBtn.classList.toggle('is-bypassed', bypassed);
      this.fxBypassBtn.textContent = bypassed ? 'BYPASSED' : 'BYPASS';
      this.fxBypassBtn.setAttribute('aria-pressed', String(bypassed));
    }
  }

  // =========================================================================
  // App Settings, Haptics & Safe PWA Update
  // =========================================================================

  _vibrate(ms = 12) {
    if (this.appSettings?.haptics === false) return;
    if (navigator.vibrate) {
      try {
        navigator.vibrate(ms);
      } catch (_) {}
    }
  }

  _applyAppSettings(nextSettings) {
    this.appSettings = { ...this.appSettings, ...nextSettings };
    this.engine.setMetronomeVolume(getMetronomeGain(this.appSettings.metronomeLevel));
    if (this.seqView) {
      this.seqView.setGridDensity(this.appSettings.seqGrid);
    }
  }

  _initSettings() {
    if (!this.settingsBackdrop) return;
    this.settingsModal = new SettingsModal({
      backdropEl: this.settingsBackdrop,
      settings: this.appSettings,
      getTheme: () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'),
      getStats: async () => {
        const keys = await listSampleKeys().catch(() => []);
        const presetsCount = this._getAllPresets().filter((p) => p.id !== 'init').length;
        const soundsCount = this.getMergedSoundLibrary().length;
        return {
          presets: presetsCount,
          sounds: soundsCount,
          samples: keys.length,
          syncConnected: isSyncConnected(loadSyncConfig()),
        };
      },
      onSettingsChange: (next) => {
        this._applyAppSettings(next);
      },
      onSetTheme: (theme) => {
        this._applyTheme(theme, true);
      },
      onOpenSync: () => {
        this.syncModal.open();
      },
      onRefreshApp: async () => {
        await this._refreshAppCache();
      },
    });
  }

  async _refreshAppCache() {
    this._flushPendingSaves();
    try {
      if ('caches' in window) {
        const names = await caches.keys();
        await Promise.all(names.map((name) => caches.delete(name)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }
    } catch (_) {}
    window.location.reload();
  }

  // =========================================================================
  // Groovebox Beat Maker Sequencer (Hold / Swipe Up Timeline Dock)
  // =========================================================================

  _initSequencer() {
    if (!this.seqViewEl) return;
    this.seqView = new SequencerView({
      containerEl: this.seqViewEl,
      state: this.seqState,
      looper: this.looper,
      getPads: () => this.pads,
      gridDensity: this.appSettings.seqGrid,
      isHapticsEnabled: () => this.appSettings?.haptics !== false,
      onStateChange: (nextState, { preservePhase = true, statusWord = null } = {}) => {
        this.engine.unlock();
        this.seqState = cloneSequencerState(nextState);
        this._syncSequencerToLooper({ preservePhase });
        this._persistSequencerState();
        if (statusWord) this._showStatus(statusWord);
      },
      onTrackMixChange: (muted, soloed) => {
        this.seqState.muted = muted.slice(0, 9).map(Boolean);
        this.seqState.soloed = soloed.slice(0, 9).map(Boolean);
        this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
        this._persistSequencerState();
      },
      onSectionLoopChange: (range) => {
        this.looper.setSectionLoop(range);
        if (this.timeline) this.timeline.draw();
      },
      onTogglePlay: async (startRatio = 0) => {
        await this.engine.unlock();
        this._toggleSequencerPlayback(startRatio);
      },
      onToggleMetronome: () => {
        this.engine.unlock();
        this.looper.toggleMetronome();
      },
      onSetBpm: (bpm) => {
        this.looper.setBpm(bpm);
        this._persistWorkingKit();
      },
      onTapTempo: () => {
        this._handleTapTempo();
      },
      onAuditionPad: async (padIndex) => {
        await this.engine.unlock();
        const pad = this.pads[padIndex];
        const buf = this.getPadBuffer(padIndex);
        if (pad && buf) {
          this.engine.triggerPad(pad, buf, null, 0.92);
        }
      },
      onEditPad: (padIndex) => {
        this.engine.unlock();
        this.editor.open(padIndex);
      },
      onClose: () => {
        this.setView('pads');
      },
    });
  }

  _syncSequencerToLooper({ preservePhase = true } = {}) {
    if (!this.seqState) return;
    const pat = getActivePattern(this.seqState);
    const compiled = compilePatternToEvents(pat, this.looper.bpm);
    this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
    this.looper.loadSequencerEvents({
      events: compiled.events,
      loopDuration: compiled.loopDuration,
      preservePhase,
    });
    if (this.timeline) this.timeline.draw();
  }

  _toggleSequencerPlayback(startRatio = null) {
    const pat = getActivePattern(this.seqState);
    const compiled = compilePatternToEvents(pat, this.looper.bpm);
    const isPlaying = this.looper.state === 'playing' || this.looper.state === 'overdub';
    if (!isPlaying) {
      if (!this.looper.bpmLocked || (this.looper.events.length === 0 && compiled.events.length > 0)) {
        this._syncSequencerToLooper({ preservePhase: false });
      }
      this.looper.setSectionLoop(this.seqView ? this.seqView.getSectionLoopRange() : null);
    }
    const ratio = startRatio !== null ? startRatio : (this.seqView ? this.seqView.getStartRatio() : 0);
    this.looper.toggleSequencerPlay(compiled.loopDuration, ratio);
    if (this.timeline) this.timeline.draw();
  }

  _flushLiveOverdubIntoSequencer() {
    if (!this.seqState || !this.looper.bpmLocked || this.looper.loopDuration <= 0) return false;
    const liveEvents = this.looper.events
      .filter((ev) => ev && ev.source !== 'seq')
      .map((ev) => ({
        ...ev,
        rawTime: this.looper.quantize ? this.looper.getEventOffset(ev) : ev.rawTime,
      }));
    if (!liveEvents.length) return false;
    const activePat = getActivePattern(this.seqState);
    mergeLiveEventsIntoPattern(activePat, liveEvents, this.looper.loopDuration);
    if (this.seqView) this.seqView.setState(this.seqState);
    this._syncSequencerToLooper({ preservePhase: true });
    return true;
  }

  _openSequencerFromTimeline() {
    this.engine.unlock();
    const liveEvents = this.looper.events.filter((ev) => ev && ev.source !== 'seq');

    if (liveEvents.length > 0 && this.looper.loopDuration > 0) {
      const effectiveLiveEvents = liveEvents.map((ev) => ({
        ...ev,
        rawTime: this.looper.quantize ? this.looper.getEventOffset(ev) : ev.rawTime,
      }));

      if (this.looper.bpmLocked) {
        // Losslessly fold newly overdubbed live hits into current sequencer groove
        const activePat = getActivePattern(this.seqState);
        mergeLiveEventsIntoPattern(activePat, effectiveLiveEvents, this.looper.loopDuration);
        if (this.seqView) this.seqView.setState(this.seqState);
        this._syncSequencerToLooper({ preservePhase: true });
        this._persistSequencerState({ markDirty: true, immediate: true });
        this._persistWorkingLoop({ immediate: true });
        this._showStatus('MERGED');
      } else {
        // Fresh live pad recording -> detect exact tempo, bar count, swing, & lossless micro-timing pocket
        const effectiveAllEvents = this.looper.events.map((ev) => ({
          ...ev,
          rawTime: this.looper.quantize ? this.looper.getEventOffset(ev) : ev.rawTime,
        }));
        const importedResult = importLooperEventsToPattern(
          effectiveAllEvents,
          this.looper.loopDuration,
          this.looper.bpm,
          {
            id: this.seqState.activeSlot,
            syncMode: this.looper.syncMode,
            usedMetronome: this.looper.recordedWithMetronome,
            quantized: this.looper.quantize,
          }
        );
        if (importedResult.bpm && importedResult.bpm !== this.looper.bpm) {
          this.looper.setBpm(importedResult.bpm);
          this._persistWorkingKit(true, { immediate: true });
        }
        this.seqState.patterns[this.seqState.activeSlot] = importedResult.pattern;
        if (this.seqView) this.seqView.setState(this.seqState);
        this._syncSequencerToLooper({ preservePhase: true });
        this._persistSequencerState({ markDirty: true, immediate: true });
        this._persistWorkingLoop({ immediate: true });
        this._showStatus('IMPORTED');
      }
    } else {
      this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
    }

    this.setView('seq');
  }

  _bindTimelineToSequencerGesture() {
    if (!this.transportDock) return;

    let pid = null;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let holdTimer = null;
    let triggered = false;
    let lastDy = 0;
    let lastDx = 0;

    const resetDockVisual = () => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      this.transportDock.classList.remove('is-holding', 'is-lifting');
      this.transportDock.style.transform = '';
    };

    const triggerOpen = () => {
      if (triggered) return;
      triggered = true;
      pid = null;
      resetDockVisual();
      this._vibrate(12);
      this._openSequencerFromTimeline();
    };

    this.transportDock.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      // Preserve native transport buttons, mode switches, and BPM scrubber
      if (e.target.closest('button, .bpm-control, input, select')) return;

      pid = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startTime = performance.now();
      triggered = false;
      lastDy = 0;
      lastDx = 0;

      try {
        this.transportDock.setPointerCapture(pid);
      } catch (_) {}

      this.transportDock.classList.add('is-holding');
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        if (pid !== null && !triggered) {
          triggerOpen();
        }
      }, TIMELINE_HOLD_SEQ_MS);
    });

    this.transportDock.addEventListener('pointermove', (e) => {
      if (pid !== e.pointerId || triggered) return;
      const dx = Math.abs(e.clientX - startX);
      const dy = startY - e.clientY; // Positive = swiping/dragging upward
      lastDx = dx;
      lastDy = dy;

      if (Math.hypot(dx, dy) > 12 && holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
        this.transportDock.classList.remove('is-holding');
      }

      if (dy > 6 && dy > dx * 0.7) {
        this.transportDock.classList.add('is-lifting');
        const lift = Math.min(54, dy * 0.52);
        this.transportDock.style.transform = `translateY(-${lift.toFixed(1)}px)`;

        const elapsed = performance.now() - startTime;
        if (dy >= 38 || (dy >= 24 && elapsed < 220)) {
          triggerOpen();
        }
      } else {
        this.transportDock.classList.remove('is-lifting');
        this.transportDock.style.transform = '';
      }
    });

    const endGesture = (e) => {
      if (pid !== e.pointerId) return;
      pid = null;
      const elapsed = performance.now() - startTime;
      const flickedUp = !triggered && lastDy >= 24 && lastDy > lastDx && elapsed < 360;
      resetDockVisual();
      if (flickedUp) {
        triggerOpen();
      }
    };

    this.transportDock.addEventListener('pointerup', endGesture);
    this.transportDock.addEventListener('pointercancel', endGesture);

    const blockCtx = (e) => e.preventDefault();
    this.timelineStrip?.addEventListener('contextmenu', blockCtx);
    this.dockHandle?.addEventListener('contextmenu', blockCtx);
  }

  async _storeSynthesizedSample(audioBuffer, name, { arrayBuffer = null, sha256 = null } = {}) {
    const sampleId = `smp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const wavBytes = arrayBuffer || (await encodeAudioBufferToWavBlob(audioBuffer).arrayBuffer());
    const hash = sha256 || (await computeAudioHash(wavBytes));
    // Cache live AudioBuffer immediately and persist WAV bytes + hash in IndexedDB
    this.customBuffers.set(sampleId, audioBuffer);
    if (hash) this._sampleHashCache.set(sampleId, hash);
    await saveSampleBlob(sampleId, `${name}.wav`, wavBytes, 'audio/wav', hash);
    return { sampleId, sha256: hash };
  }

  async importSampleFile(padIndex, file) {
    let imported = false;
    this._sampleOpsInFlight++;
    try {
      const arrayBuffer = await file.arrayBuffer();
      const decoded = await this.engine.decodeAudioData(arrayBuffer);
      const sampleId = `smp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const mimeType = file.type || 'audio/wav';
      const sha256 = mimeType === 'audio/wav' ? await computeAudioHash(arrayBuffer) : null;

      this.customBuffers.set(sampleId, decoded);
      if (sha256) this._sampleHashCache.set(sampleId, sha256);
      await saveSampleBlob(sampleId, file.name, arrayBuffer, mimeType, sha256);

      const cleanName = file.name
        .replace(/\.[^/.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .slice(0, MAX_SOUND_NAME_LEN)
        .toUpperCase() || 'SAMPLE';

      const existingColor = this.pads[padIndex]?.color || 'amber';
      this.pads[padIndex] = createDefaultPad(padIndex, {
        name: cleanName,
        sourceType: 'custom',
        visibility: 'private',
        sampleId,
        color: existingColor,
      });

      this._renderSinglePad(padIndex);
      this.engine.triggerPad(this.pads[padIndex], decoded, null, 1);
      this._flashPad(padIndex, 0);
      this._persistWorkingKit(true, { immediate: true });
      this._showStatus('LOADED');
      imported = true;
    } catch (_) {
      this._showStatus('ERROR');
    } finally {
      this._sampleOpsInFlight--;
    }
    if (imported) this._gcOrphanedSamples().catch(() => {});
  }

  // =========================================================================
  // Loop Timeline & Transport Rendering
  // =========================================================================

  _initTimeline() {
    this.timeline = new TimelineRenderer(this.timelineCanvas, this.looper, () => this.pads);
    this.timeline.draw();
  }

  _renderTransport(st) {
    // Sync echo delay bus with BPM
    this.engine.setBpm(st.bpm);

    // Loop Trigger Button Icon & State
    this.loopBtn.dataset.state = st.state;
    if (st.state === 'idle') {
      this.loopBtn.innerHTML = ICONS.loopIdle;
      this.loopBtn.setAttribute('aria-label', 'Arm loop recording');
    } else if (st.state === 'armed') {
      this.loopBtn.innerHTML = ICONS.loopArmed;
      this.loopBtn.setAttribute('aria-label', 'Waiting for first hit');
    } else if (st.state === 'recording' || st.state === 'closing') {
      this.loopBtn.innerHTML = ICONS.loopRecording;
      this.loopBtn.setAttribute('aria-label', 'Close loop');
    } else if (st.state === 'overdub') {
      this.loopBtn.innerHTML = ICONS.loopOverdub;
      this.loopBtn.setAttribute('aria-label', 'Stop overdub');
    } else {
      this.loopBtn.innerHTML = ICONS.loopOverdub;
      this.loopBtn.setAttribute('aria-label', 'Overdub loop');
    }

    // Play / Pause Button
    const playingNow = st.state === 'playing' || st.state === 'overdub' || st.metroRunning;
    this.playBtn.innerHTML = playingNow ? ICONS.pause : ICONS.play;
    this.playBtn.classList.toggle('is-active', st.state === 'playing' || st.state === 'overdub');
    this.playBtn.setAttribute('aria-label', playingNow ? 'Pause' : 'Play');

    // Undo / Clear / Export buttons
    const canUndoNow = st.canUndo || (this.looper.bpmLocked && Boolean(this.seqView?.canUndo));
    this.undoBtn.disabled = !canUndoNow;
    this.clearBtn.disabled = st.state === 'idle' && !st.hasLoop;
    this.exportBtn.disabled = !st.hasLoop || this._isExporting;
    this.exportBtn.classList.toggle('is-accent', st.hasLoop && !this._isExporting);

    // Metronome, Mode, Quantize, BPM
    this.metroBtn.classList.toggle('is-metro-on', st.metronomeEnabled);
    this.metroBtn.setAttribute('aria-pressed', String(st.metronomeEnabled));
    if (!st.metronomeEnabled) {
      if (this._metroFlashTimer) {
        window.clearTimeout(this._metroFlashTimer);
        this._metroFlashTimer = null;
      }
      this.metroBtn.classList.remove('is-metro-tick');
    }

    this.modeFreeBtn.classList.toggle('is-active', st.syncMode === 'free');
    this.modeSyncBtn.classList.toggle('is-active', st.syncMode === 'sync');

    this.quantizeBtn.classList.toggle('is-quantize-on', st.quantize);
    this.quantizeBtn.setAttribute('aria-pressed', String(st.quantize));

    this.bpmValueEl.textContent = String(st.bpm);

    // Timeline Ribbon State
    this.timelineStrip.classList.toggle('is-armed', st.state === 'armed');
    if (this.timeline) {
      this.timeline.syncAnimation();
    }
    if (this.seqView) {
      this.seqView.syncTransportState();
    }
  }

  _flashMetronome() {
    if (!this.looper.metronomeEnabled) return;
    this.metroBtn.classList.add('is-metro-tick');
    if (this._metroFlashTimer) window.clearTimeout(this._metroFlashTimer);
    this._metroFlashTimer = window.setTimeout(() => {
      this._metroFlashTimer = null;
      this.metroBtn.classList.remove('is-metro-tick');
    }, 90);
    if (this.seqView) {
      this.seqView.flashMetronome();
    }
  }

  // =========================================================================
  // Presets & Storage Hydration (Genre Categories + GitHub Public/Private Sync)
  // =========================================================================

  async _hydrateFromStorage() {
    const rawUserPresets = await listUserPresets();
    this.userPresets = (rawUserPresets || []).map((p) => ({
      ...p,
      category: normalizePresetCategory(p.category),
      visibility: 'private',
      origin: 'local',
      builtin: false,
      masterFx: cloneMasterFx(p.masterFx),
      sequencer: cloneSequencerState(p.sequencer),
    }));

    const cachedPublicPresets = await loadMeta('cachedPublicPresets');
    if (Array.isArray(cachedPublicPresets)) {
      this.publicPresets = cachedPublicPresets.map((p) => ({
        ...p,
        category: normalizePresetCategory(p.category),
        visibility: 'public',
        origin: 'github',
        builtin: false,
        masterFx: cloneMasterFx(p.masterFx),
        sequencer: cloneSequencerState(p.sequencer),
      }));
    }

    const hiddenPresetIds = await loadMeta('hiddenPublicPresetIds');
    if (Array.isArray(hiddenPresetIds)) {
      this.hiddenPublicPresetIds = new Set(hiddenPresetIds);
    }

    const savedLibrary = await loadMeta('soundLibrary');
    if (Array.isArray(savedLibrary)) {
      const cleanedLibrary = savedLibrary.filter(
        (item) => item && item.sourceType !== 'builtin' && item.origin !== 'builtin'
      );
      this.localSoundLibrary = cleanedLibrary;
      if (cleanedLibrary.length !== savedLibrary.length) {
        await saveMeta('soundLibrary', cleanedLibrary);
      }
    }

    const cachedPublic = await loadMeta('cachedPublicSounds');
    if (Array.isArray(cachedPublic)) {
      this.publicSoundLibrary = cachedPublic;
    }

    const hiddenIds = await loadMeta('hiddenPublicIds');
    if (Array.isArray(hiddenIds)) {
      this.hiddenPublicIds = new Set(hiddenIds);
    }

    const savedPresetId = await loadMeta('activePresetId');
    const workingKit = await loadMeta('workingKit');
    const savedDirty = await loadMeta('workingKitDirty');
    const savedMasterFx = await loadMeta('masterFx');
    let migratedLegacyKit = false;

    const savedPresetExists =
      !savedPresetId ||
      savedPresetId === 'init' ||
      this._getAllPresets().some((p) => p.id === savedPresetId);

    if (!savedPresetExists) {
      // Previously active preset no longer exists (deleted locally or on another device) -> clean Init fallback
      this.activePresetId = 'init';
      this.pads = createEmptyPads();
      this.masterFxState = createDefaultMasterFx();
      this.engine.setMasterFx(this.masterFxState, true);
      if (this.fxView) this.fxView.setState(this.masterFxState);
      this._updateFxNavIndicator();
      this.seqState = createDefaultSequencerState();
      this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
      if (this.seqView) this.seqView.setState(this.seqState, { clearUndo: true });
      this.looper.clear();
      this.looper.setBpm(116);
      this._renderPads();
      migratedLegacyKit = true;
    } else {
      if (savedMasterFx && typeof savedMasterFx === 'object') {
        this.masterFxState = cloneMasterFx(savedMasterFx);
        this.engine.setMasterFx(this.masterFxState, true);
        if (this.fxView) this.fxView.setState(this.masterFxState);
        this._updateFxNavIndicator();
      }

      if (workingKit && Array.isArray(workingKit.pads) && workingKit.pads.length === 9) {
        migratedLegacyKit = workingKit.pads.some((p) => p && p.sourceType === 'builtin');
        this.pads = clonePads(workingKit.pads);
        if (savedPresetId) this.activePresetId = savedPresetId;
        if (workingKit.bpm) this.looper.setBpm(workingKit.bpm);
        await this._decodeCustomPadSamples(this.pads);
        this._renderPads();
      }

      const savedSeq = await loadMeta('workingSeq');
      if (savedSeq && typeof savedSeq === 'object') {
        this.seqState = cloneSequencerState(savedSeq);
        this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
        if (this.seqView) {
          this.seqView.setState(this.seqState, { clearUndo: true });
        }
      }

      const {
        snapshot: savedLoop,
        needsIdbHeal,
        needsLsHeal,
      } = await this._loadPersistedWorkingLoop();

      if (savedLoop) {
        this._lastLoopSavedAt = Number(savedLoop.savedAt) || 0;
        this.looper.restoreSnapshot(savedLoop);
        if (needsIdbHeal) {
          saveMeta('workingLoop', savedLoop);
        }
        if (needsLsHeal) {
          try {
            localStorage.setItem(WORKING_LOOP_STORAGE_KEY, JSON.stringify(savedLoop));
          } catch (_) {}
        }
      } else {
        const pat = getActivePattern(this.seqState);
        if (patternHasSteps(pat)) {
          this._syncSequencerToLooper({ preservePhase: false });
        }
      }
    }

    const allEmpty =
      this.pads.every((p) => p.sourceType === 'empty') && !sequencerHasAnySteps(this.seqState);
    const isDirty =
      !savedPresetExists || (this.activePresetId === 'init' && allEmpty)
        ? false
        : Boolean(savedDirty);
    this._setPresetDirty(isDirty);
    if (migratedLegacyKit) {
      this._persistWorkingKit(isDirty, { immediate: true });
      if (!savedPresetExists) {
        this._persistMasterFx({ markDirty: false, immediate: true });
        this._persistSequencerState({ markDirty: false, immediate: true });
        this._persistWorkingLoop({ immediate: true });
      }
    }
    this._renderPresetMenu();
    if (this.timeline) {
      this.timeline.draw();
    }
    if (this.editor.isOpen) {
      this.editor.refresh();
    }
    if (this.seqView) {
      this.seqView.refreshPads();
    }

    // All presets, working kit, and sound libraries are hydrated; safe to GC orphaned IndexedDB samples
    this._hydrated = true;
    await this._gcOrphanedSamples();

    // Pull latest shared public sounds & presets in background without blocking startup
    this.syncPublicLibrary().catch(() => {});
  }

  _collectReferencedSampleIds() {
    const referenced = new Set();
    const addPadList = (pads) => {
      if (!Array.isArray(pads)) return;
      for (const pad of pads) {
        if (pad && pad.sampleId) referenced.add(pad.sampleId);
      }
    };

    addPadList(this.pads);

    if (Array.isArray(this.userPresets)) {
      for (const preset of this.userPresets) {
        addPadList(preset?.pads);
      }
    }

    if (Array.isArray(this.publicPresets)) {
      for (const preset of this.publicPresets) {
        addPadList(preset?.pads);
      }
    }

    if (Array.isArray(this.localSoundLibrary)) {
      for (const item of this.localSoundLibrary) {
        if (item && item.sampleId) referenced.add(item.sampleId);
      }
    }

    if (Array.isArray(this.publicSoundLibrary)) {
      for (const item of this.publicSoundLibrary) {
        if (!item) continue;
        if (item.sampleId) referenced.add(item.sampleId);
        if (item.id) referenced.add(item.id);
      }
    }

    return referenced;
  }

  async _gcOrphanedSamples() {
    if (
      !this._hydrated ||
      this._gcRunning ||
      this._sampleOpsInFlight > 0 ||
      this._presetBusy ||
      this._publishingPresetId
    ) {
      return 0;
    }

    this._gcRunning = true;
    let deletedCount = 0;
    try {
      const keys = await listSampleKeys();
      // Re-verify safety guards after async IndexedDB read in case an upload/import began
      if (
        !this._hydrated ||
        this._sampleOpsInFlight > 0 ||
        this._presetBusy ||
        this._publishingPresetId
      ) {
        return 0;
      }

      const referenced = this._collectReferencedSampleIds();
      for (const id of keys) {
        if (!id || referenced.has(id)) continue;
        if (this._sampleOpsInFlight > 0 || this._presetBusy || this._publishingPresetId) break;
        await deleteSampleBlob(id);
        this.customBuffers.delete(id);
        this._sampleHashCache.delete(id);
        deletedCount++;
      }

      if (this._sampleOpsInFlight === 0 && !this._presetBusy && !this._publishingPresetId) {
        for (const id of Array.from(this.customBuffers.keys())) {
          if (!referenced.has(id)) {
            this.customBuffers.delete(id);
          }
        }
        for (const id of Array.from(this._sampleHashCache.keys())) {
          if (!referenced.has(id)) {
            this._sampleHashCache.delete(id);
          }
        }
      }
    } catch (_) {
      // Best-effort GC; never disrupt playback or editing
    } finally {
      this._gcRunning = false;
    }
    return deletedCount;
  }

  async _decodeCustomPadSamples(pads) {
    const neededLocal = new Set();
    const neededPublic = [];

    for (const p of pads) {
      if (!p.sampleId || this.customBuffers.has(p.sampleId)) continue;
      if (p.sourceType === 'public') {
        neededPublic.push({ id: p.sampleId, file: p.publicFile });
      } else if (p.sourceType === 'custom') {
        neededLocal.add(p.sampleId);
      }
    }

    for (const id of neededLocal) {
      const rec = await loadSampleBlob(id);
      if (rec && rec.arrayBuffer) {
        try {
          const decoded = await this.engine.decodeAudioData(rec.arrayBuffer);
          this.customBuffers.set(id, decoded);
        } catch (_) {}
      }
    }

    for (const item of neededPublic) {
      await this._ensurePublicSoundDecoded(item.id, item.file);
    }
  }

  _setPresetDirty(dirty) {
    this._presetDirty = Boolean(dirty) && this.activePresetId !== 'init';
    if (this.presetDirtyDot) {
      this.presetDirtyDot.classList.toggle('is-visible', this._presetDirty);
    }
    if (this.presetUpdateBtn) {
      this.presetUpdateBtn.classList.toggle('is-dirty', this._presetDirty);
    }
  }

  _writeWorkingKitNow() {
    if (this._kitSaveTimer) {
      window.clearTimeout(this._kitSaveTimer);
      this._kitSaveTimer = null;
    }
    this._kitSavePending = false;
    saveMeta('activePresetId', this.activePresetId);
    saveMeta('workingKit', { pads: this.pads, bpm: this.looper.bpm });
    saveMeta('workingKitDirty', this._presetDirty);
  }

  _persistWorkingKit(markDirty = true, { immediate = false } = {}) {
    if (markDirty) this._setPresetDirty(true);
    if (immediate) {
      this._writeWorkingKitNow();
      return;
    }
    this._kitSavePending = true;
    if (this._kitSaveTimer) {
      window.clearTimeout(this._kitSaveTimer);
    }
    this._kitSaveTimer = window.setTimeout(() => {
      this._writeWorkingKitNow();
    }, PERSIST_DEBOUNCE_MS);
  }

  _writeMasterFxNow() {
    if (this._fxSaveTimer) {
      window.clearTimeout(this._fxSaveTimer);
      this._fxSaveTimer = null;
    }
    this._fxSavePending = false;
    saveMeta('masterFx', this.masterFxState);
    saveMeta('workingKitDirty', this._presetDirty);
  }

  _persistMasterFx({ markDirty = true, immediate = false } = {}) {
    if (markDirty) this._setPresetDirty(true);
    if (immediate) {
      this._writeMasterFxNow();
      return;
    }
    this._fxSavePending = true;
    if (this._fxSaveTimer) {
      window.clearTimeout(this._fxSaveTimer);
    }
    this._fxSaveTimer = window.setTimeout(() => {
      this._writeMasterFxNow();
    }, PERSIST_DEBOUNCE_MS);
  }

  _writeSequencerNow() {
    if (this._seqSaveTimer) {
      window.clearTimeout(this._seqSaveTimer);
      this._seqSaveTimer = null;
    }
    this._seqSavePending = false;
    saveMeta('workingSeq', this.seqState);
    saveMeta('workingKitDirty', this._presetDirty);
  }

  _persistSequencerState({ markDirty = true, immediate = false } = {}) {
    if (markDirty) this._setPresetDirty(true);
    if (immediate) {
      this._writeSequencerNow();
      return;
    }
    this._seqSavePending = true;
    if (this._seqSaveTimer) {
      window.clearTimeout(this._seqSaveTimer);
    }
    this._seqSaveTimer = window.setTimeout(() => {
      this._writeSequencerNow();
    }, PERSIST_DEBOUNCE_MS);
  }

  async _loadPersistedWorkingLoop() {
    const idbLoop = await loadMeta('workingLoop');
    let lsLoop = null;
    try {
      const raw = localStorage.getItem(WORKING_LOOP_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          lsLoop = parsed;
        }
      }
    } catch (_) {}

    const idbValid = Boolean(idbLoop && typeof idbLoop === 'object' && Array.isArray(idbLoop.events));
    const lsValid = Boolean(lsLoop && typeof lsLoop === 'object' && Array.isArray(lsLoop.events));

    if (!idbValid && !lsValid) return { snapshot: null, needsIdbHeal: false, needsLsHeal: false };
    if (idbValid && !lsValid) return { snapshot: idbLoop, needsIdbHeal: false, needsLsHeal: true };
    if (!idbValid && lsValid) return { snapshot: lsLoop, needsIdbHeal: true, needsLsHeal: false };

    const idbTime = Number(idbLoop.savedAt) || 0;
    const lsTime = Number(lsLoop.savedAt) || 0;
    if (lsTime > idbTime) {
      return { snapshot: lsLoop, needsIdbHeal: true, needsLsHeal: false };
    }
    return { snapshot: idbLoop, needsIdbHeal: false, needsLsHeal: idbTime > lsTime };
  }

  _writeWorkingLoopNow() {
    if (this._loopSaveTimer) {
      window.clearTimeout(this._loopSaveTimer);
      this._loopSaveTimer = null;
    }
    this._loopSavePending = false;
    const snapshot = this.looper.createSnapshot();
    const savedAt = Math.max(Date.now(), this._lastLoopSavedAt + 1);
    this._lastLoopSavedAt = savedAt;
    snapshot.savedAt = savedAt;

    // Synchronous mirror so instant mobile swipe-away / process kill never drops a live recording
    try {
      localStorage.setItem(WORKING_LOOP_STORAGE_KEY, JSON.stringify(snapshot));
    } catch (_) {}

    saveMeta('workingLoop', snapshot);
  }

  _persistWorkingLoop({ immediate = false } = {}) {
    if (immediate) {
      this._writeWorkingLoopNow();
      return;
    }
    this._loopSavePending = true;
    if (this._loopSaveTimer) {
      window.clearTimeout(this._loopSaveTimer);
    }
    this._loopSaveTimer = window.setTimeout(() => {
      this._writeWorkingLoopNow();
    }, PERSIST_DEBOUNCE_MS);
  }

  _flushPendingSaves() {
    if (this._kitSavePending || this._kitSaveTimer) {
      this._writeWorkingKitNow();
    }
    if (this._fxSavePending || this._fxSaveTimer) {
      this._writeMasterFxNow();
    }
    if (this._seqSavePending || this._seqSaveTimer) {
      this._writeSequencerNow();
    }
    if (this._loopSavePending || this._loopSaveTimer) {
      this._writeWorkingLoopNow();
    }
  }

  _getAllPresets() {
    const seen = new Set();
    const all = [];

    for (const b of this.builtinPresets) {
      if (!b || seen.has(b.id)) continue;
      seen.add(b.id);
      // Init is the sole permanently blank, non-deletable, non-overwritable preset
      all.push({
        ...b,
        category: normalizePresetCategory(b.category),
        visibility: 'public',
        origin: 'builtin',
        builtin: true,
      });
    }

    for (const u of this.userPresets) {
      if (!u || seen.has(u.id)) continue;
      seen.add(u.id);
      all.push({
        ...u,
        category: normalizePresetCategory(u.category),
        visibility: 'private',
        origin: 'local',
        builtin: false,
      });
    }

    for (const p of this.publicPresets) {
      if (!p || seen.has(p.id) || this.hiddenPublicPresetIds.has(p.id)) continue;
      seen.add(p.id);
      all.push({
        ...p,
        category: normalizePresetCategory(p.category),
        visibility: 'public',
        origin: 'github',
        builtin: false,
      });
    }

    return all;
  }

  _clearPendingPresetDelete() {
    this._pendingPublicPresetDelete = null;
    if (this.presetConfirmBar) {
      this.presetConfirmBar.classList.remove('is-visible');
    }
  }

  _renderPresetMenu() {
    const all = this._getAllPresets();
    const active = all.find((p) => p.id === this.activePresetId);
    this.presetLabel.textContent = active ? active.name : 'Init';

    // Update-active-preset bar (shown for every preset except Init)
    if (active && active.id !== 'init') {
      this.presetUpdateRow.hidden = false;
      if (document.activeElement !== this.presetUpdateCat) {
        this.presetUpdateCat.value = normalizePresetCategory(active.category);
      }
      const updateLabelEl = this.presetUpdateLabel || this.presetUpdateBtn;
      updateLabelEl.textContent = `Save "${active.name}"`;
      this.presetUpdateBtn.disabled = this._presetBusy;
      this.presetUpdateBtn.classList.toggle('is-dirty', this._presetDirty);
    } else {
      this.presetUpdateRow.hidden = true;
    }

    // Genre filter pills (All + categories present in the preset list)
    const presentGenres = PRESET_CATEGORIES.filter((cat) => all.some((p) => p.category === cat));
    if (
      this._selectedPresetCategory !== 'All' &&
      !presentGenres.includes(this._selectedPresetCategory)
    ) {
      this._selectedPresetCategory = 'All';
    }

    this.presetCatStrip.innerHTML = '';
    for (const cat of ['All', ...presentGenres]) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `cat-chip${this._selectedPresetCategory === cat ? ' is-active' : ''}`;
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-selected', String(this._selectedPresetCategory === cat));
      chip.textContent = cat;
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        this._selectedPresetCategory = cat;
        this._renderPresetMenu();
      });
      this.presetCatStrip.appendChild(chip);
    }

    // Grouped or filtered preset rows
    this.presetList.innerHTML = '';
    const groups =
      this._selectedPresetCategory === 'All'
        ? presentGenres.map((cat) => ({
            cat,
            items: all.filter((p) => p.category === cat),
          }))
        : [
            {
              cat: this._selectedPresetCategory,
              items: all.filter((p) => p.category === this._selectedPresetCategory),
            },
          ];

    const showGroupHeaders = this._selectedPresetCategory === 'All';

    for (const group of groups) {
      if (!group.items.length) continue;

      if (showGroupHeaders) {
        const head = document.createElement('div');
        head.className = 'cat-group-label';
        head.textContent = group.cat;
        this.presetList.appendChild(head);
      }

      for (const preset of group.items) {
        const isInit = preset.id === 'init';
        const isActive = preset.id === this.activePresetId;
        const isPublic =
          isInit ||
          preset.visibility === 'public' ||
          preset.origin === 'github';
        const isPublishing = this._publishingPresetId === preset.id;

        const row = document.createElement('div');
        row.className = `preset-item${isActive ? ' is-active' : ''}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(isActive));

        const nameSpan = document.createElement('span');
        nameSpan.className = 'preset-item-name';
        nameSpan.textContent = preset.name;
        row.appendChild(nameSpan);

        const tagSpan = document.createElement('span');
        tagSpan.className = `vis-tag ${isPublic ? 'is-public' : 'is-private'}`;
        tagSpan.textContent = isPublic ? 'PUBLIC' : 'PRIVATE';
        row.appendChild(tagSpan);

        row.addEventListener('click', () => this.loadPreset(preset.id));

        // 1-tap Publish action for private presets
        if (!isPublic && !isInit) {
          const pubBtn = document.createElement('button');
          pubBtn.type = 'button';
          pubBtn.className = `sound-item-publish${isPublishing ? ' is-busy' : ''}`;
          pubBtn.disabled = isPublishing || this._presetBusy;
          pubBtn.setAttribute('aria-label', `Publish ${preset.name} publicly`);
          pubBtn.title = 'Publish to shared library';
          pubBtn.innerHTML = isPublishing ? ICONS.spinner : ICONS.cloudUpload;
          pubBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (this._publishingPresetId || this._presetBusy) return;
            await this._promotePrivatePresetToPublic(preset);
          });
          row.appendChild(pubBtn);
        }

        // Every preset except Init can be deleted
        if (!isInit) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'preset-item-delete';
          delBtn.setAttribute('aria-label', `Delete ${preset.name}`);
          delBtn.innerHTML = ICONS.close;
          delBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (preset.origin === 'github' && isSyncConnected(loadSyncConfig())) {
              this._pendingPublicPresetDelete = preset;
              this.presetConfirmText.textContent = `Delete public "${preset.name}"?`;
              this.presetConfirmBar.classList.add('is-visible');
              return;
            }
            await this._deletePreset(preset);
          });
          row.appendChild(delBtn);
        }

        this.presetList.appendChild(row);
      }
    }
  }

  async _deletePreset(preset) {
    if (!preset || preset.id === 'init') return;
    this._flushPendingSaves();

    if (preset.origin === 'github') {
      const cfg = loadSyncConfig();
      if (isSyncConnected(cfg)) {
        try {
          await deletePublicPresetFromGitHub({ config: cfg, presetId: preset.id, name: preset.name });
          this.publicPresets = this.publicPresets.filter((p) => p.id !== preset.id);
          await saveMeta('cachedPublicPresets', this.publicPresets);
        } catch (_) {
          this._showStatus('ERROR');
          return;
        }
      } else {
        this.hiddenPublicPresetIds.add(preset.id);
        await saveMeta('hiddenPublicPresetIds', Array.from(this.hiddenPublicPresetIds));
      }
    } else if (preset.origin === 'local') {
      await deleteUserPreset(preset.id);
      this.userPresets = this.userPresets.filter((p) => p.id !== preset.id);
    }

    this._showStatus('REMOVED');

    if (this.activePresetId === preset.id) {
      this._fallbackToInitPreset();
      return;
    }

    this._renderPresetMenu();
    this._gcOrphanedSamples().catch(() => {});
  }

  _fallbackToInitPreset() {
    this.activePresetId = 'init';
    this.pads = createEmptyPads();
    this.masterFxState = createDefaultMasterFx();
    this.engine.setMasterFx(this.masterFxState, true);
    if (this.fxView) this.fxView.setState(this.masterFxState);
    this._updateFxNavIndicator();

    this.seqState = createDefaultSequencerState();
    this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
    if (this.seqView) this.seqView.setState(this.seqState, { clearUndo: true });
    this.looper.clear();
    this.looper.setBpm(116);

    this._setPresetDirty(false);
    this._renderPads();
    this._renderPresetMenu();
    this._persistWorkingKit(false, { immediate: true });
    this._persistMasterFx({ markDirty: false, immediate: true });
    this._persistSequencerState({ markDirty: false, immediate: true });
    this._persistWorkingLoop({ immediate: true });
    if (this.timeline) this.timeline.draw();
    if (this.editor.isOpen) {
      this.editor.refresh();
    }
    this._gcOrphanedSamples().catch(() => {});
  }

  _ensureActivePresetExists() {
    if (this._presetBusy || this._publishingPresetId) return true;
    if (!this.activePresetId || this.activePresetId === 'init') return true;
    const exists = this._getAllPresets().some((p) => p.id === this.activePresetId);
    if (!exists) {
      this._fallbackToInitPreset();
      return false;
    }
    return true;
  }

  async loadPreset(presetId) {
    const preset = this._getAllPresets().find((p) => p.id === presetId);
    if (!preset) return;
    this._flushPendingSaves();

    this.activePresetId = preset.id;
    this.pads = clonePads(preset.pads);
    await this._decodeCustomPadSamples(this.pads);

    this.masterFxState = cloneMasterFx(preset.masterFx);
    this.engine.setMasterFx(this.masterFxState, true);
    if (this.fxView) this.fxView.setState(this.masterFxState);
    this._updateFxNavIndicator();

    this.seqState = cloneSequencerState(preset.sequencer);
    this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
    if (this.seqView) {
      this.seqView.setState(this.seqState, { clearUndo: true });
    }
    const activePat = getActivePattern(this.seqState);
    const hasSeqSteps = patternHasSteps(activePat);
    const wasSequencerDriven = this.looper.bpmLocked;

    if (
      preset.bpm &&
      (preset.id === 'init' ||
        hasSeqSteps ||
        wasSequencerDriven ||
        this.looper.state === 'idle' ||
        this.looper.state === 'paused')
    ) {
      this.looper.setBpm(preset.bpm);
    }

    if (hasSeqSteps) {
      if (
        this.looper.state === 'armed' ||
        this.looper.state === 'recording' ||
        this.looper.state === 'closing'
      ) {
        this.looper.clear();
      } else if (this.looper.state === 'overdub') {
        this.looper.state = 'playing';
      }
      this._syncSequencerToLooper({ preservePhase: false });
    } else if (preset.id === 'init' || wasSequencerDriven) {
      this.looper.clear();
    }

    this._setPresetDirty(false);
    this._renderPads();
    this._renderPresetMenu();
    this._persistWorkingKit(false, { immediate: true });
    this._persistMasterFx({ markDirty: false, immediate: true });
    this._persistSequencerState({ markDirty: false, immediate: true });
    this._persistWorkingLoop({ immediate: true });
    if (this.timeline) this.timeline.draw();
    this._closePresetPopover();

    if (this.editor.isOpen) {
      this.editor.refresh();
    }
    this._gcOrphanedSamples().catch(() => {});
  }

  async updateActivePreset() {
    if (this._presetBusy) return;
    const active = this._getAllPresets().find((p) => p.id === this.activePresetId);
    if (!active || active.id === 'init') return;
    this._flushLiveOverdubIntoSequencer();
    this._flushPendingSaves();

    const category = normalizePresetCategory(this.presetUpdateCat.value);

    // Updating a GitHub Public preset in place
    if (active.origin === 'github') {
      const cfg = loadSyncConfig();
      if (!isSyncConnected(cfg)) {
        this.syncModal.open({
          onConnected: async () => {
            await this.updateActivePreset();
          },
        });
        return;
      }

      let updatedOk = false;
      this._presetBusy = true;
      this.presetUpdateBtn.disabled = true;
      (this.presetUpdateLabel || this.presetUpdateBtn).textContent = 'Saving...';
      try {
        const publicPads = await this._preparePadsForPublicPreset(this.pads, cfg);
        const updated = await publishPresetToGitHub({
          config: cfg,
          id: active.id,
          name: active.name,
          category,
          bpm: this.looper.bpm,
          pads: publicPads,
          masterFx: cloneMasterFx(this.masterFxState),
          sequencer: serializeSequencerState(this.seqState),
        });
        this.publicPresets = this.publicPresets.map((p) => (p.id === updated.id ? updated : p));
        await saveMeta('cachedPublicPresets', this.publicPresets);
        this._setPresetDirty(false);
        this._persistWorkingKit(false, { immediate: true });
        this._persistMasterFx({ markDirty: false, immediate: true });
        this._persistSequencerState({ markDirty: false, immediate: true });
        this._closePresetPopover();
        this._showStatus('UPDATED');
        updatedOk = true;
      } catch (_) {
        this._showStatus('ERROR');
      } finally {
        this._presetBusy = false;
        this._renderPresetMenu();
      }
      if (updatedOk) {
        this._gcOrphanedSamples().catch(() => {});
      }
      return;
    }

    // Updating a Private local preset in place
    const updated = {
      ...active,
      id: active.id,
      name: active.name,
      category,
      visibility: 'private',
      origin: 'local',
      builtin: false,
      bpm: this.looper.bpm,
      pads: clonePads(this.pads),
      masterFx: cloneMasterFx(this.masterFxState),
      sequencer: cloneSequencerState(this.seqState),
      createdAt: active.createdAt || Date.now(),
      updatedAt: Date.now(),
    };

    await saveUserPreset(updated);
    const existsInUser = this.userPresets.some((p) => p.id === updated.id);
    this.userPresets = existsInUser
      ? this.userPresets.map((p) => (p.id === updated.id ? updated : p))
      : [...this.userPresets, updated];
    this._setPresetDirty(false);
    this._renderPresetMenu();
    this._persistWorkingKit(false, { immediate: true });
    this._persistMasterFx({ markDirty: false, immediate: true });
    this._persistSequencerState({ markDirty: false, immediate: true });
    this._closePresetPopover();
    this._showStatus('SAVED');
  }

  async saveCurrentAsPreset() {
    const rawName = this.presetSaveInput.value.trim();
    if (!rawName) {
      this.presetSaveInput.focus();
      return;
    }
    const cleanName = rawName.slice(0, MAX_PRESET_NAME_LEN);
    if (cleanName.toLowerCase() === 'init') {
      this.presetSaveInput.focus();
      this._showStatus('RESERVED');
      return;
    }
    this._flushLiveOverdubIntoSequencer();
    this._flushPendingSaves();

    const category = normalizePresetCategory(this.presetSaveCat.value);
    const existing = this.userPresets.find(
      (p) => p.name.toLowerCase() === cleanName.toLowerCase()
    );
    const id = existing ? existing.id : `user_${Date.now()}`;
    const preset = {
      id,
      name: cleanName,
      category,
      visibility: 'private',
      origin: 'local',
      builtin: false,
      bpm: this.looper.bpm,
      pads: clonePads(this.pads),
      masterFx: cloneMasterFx(this.masterFxState),
      sequencer: cloneSequencerState(this.seqState),
      createdAt: existing ? existing.createdAt : Date.now(),
      updatedAt: Date.now(),
    };

    await saveUserPreset(preset);
    if (existing) {
      this.userPresets = this.userPresets.map((p) => (p.id === id ? preset : p));
    } else {
      this.userPresets.push(preset);
    }

    this.activePresetId = id;
    this.presetSaveInput.value = '';
    this._setPresetDirty(false);
    this._renderPresetMenu();
    this._persistWorkingKit(false, { immediate: true });
    this._persistMasterFx({ markDirty: false, immediate: true });
    this._persistSequencerState({ markDirty: false, immediate: true });
    this._closePresetPopover();
    this._showStatus('SAVED');
  }

  async publishCurrentAsPreset() {
    if (this._presetBusy) return;
    const rawName = this.presetSaveInput.value.trim();
    if (!rawName) {
      this.presetSaveInput.focus();
      return;
    }
    const cleanName = rawName.slice(0, MAX_PRESET_NAME_LEN);
    if (cleanName.toLowerCase() === 'init') {
      this.presetSaveInput.focus();
      this._showStatus('RESERVED');
      return;
    }

    const cfg = loadSyncConfig();
    if (!isSyncConnected(cfg)) {
      this.syncModal.open({
        onConnected: async () => {
          await this.publishCurrentAsPreset();
        },
      });
      return;
    }
    this._flushLiveOverdubIntoSequencer();
    this._flushPendingSaves();

    const category = normalizePresetCategory(this.presetSaveCat.value);
    const existingPub = this.publicPresets.find(
      (p) => p.name.toLowerCase() === cleanName.toLowerCase()
    );

    let publishedOk = false;
    this._presetBusy = true;
    this.presetPublishBtn.disabled = true;
    this.presetPublishBtn.textContent = 'Publishing...';
    try {
      const publicPads = await this._preparePadsForPublicPreset(this.pads, cfg);
      const published = await publishPresetToGitHub({
        config: cfg,
        id: existingPub ? existingPub.id : null,
        name: cleanName,
        category,
        bpm: this.looper.bpm,
        pads: publicPads,
        masterFx: cloneMasterFx(this.masterFxState),
        sequencer: serializeSequencerState(this.seqState),
      });

      this.publicPresets = [
        ...this.publicPresets.filter((p) => p.id !== published.id),
        published,
      ];
      await saveMeta('cachedPublicPresets', this.publicPresets);

      this.activePresetId = published.id;
      this.presetSaveInput.value = '';
      this._setPresetDirty(false);
      this._persistWorkingKit(false, { immediate: true });
      this._persistMasterFx({ markDirty: false, immediate: true });
      this._persistSequencerState({ markDirty: false, immediate: true });
      this._closePresetPopover();
      this._showStatus('PUBLISHED');
      publishedOk = true;
    } catch (_) {
      this._showStatus('ERROR');
    } finally {
      this._presetBusy = false;
      this.presetPublishBtn.disabled = false;
      this.presetPublishBtn.textContent = 'Publish Public';
      this._renderPresetMenu();
    }
    if (publishedOk) {
      this._gcOrphanedSamples().catch(() => {});
    }
  }

  async _promotePrivatePresetToPublic(preset) {
    const cfg = loadSyncConfig();
    if (!isSyncConnected(cfg)) {
      this.syncModal.open({
        onConnected: async () => {
          await this._promotePrivatePresetToPublic(preset);
        },
      });
      return;
    }
    this._flushPendingSaves();

    let promoted = false;
    this._publishingPresetId = preset.id;
    this._renderPresetMenu();
    try {
      const publicPads = await this._preparePadsForPublicPreset(preset.pads, cfg);
      const published = await publishPresetToGitHub({
        config: cfg,
        id: null,
        name: preset.name,
        category: normalizePresetCategory(preset.category),
        bpm: preset.bpm || 116,
        pads: publicPads,
        masterFx: cloneMasterFx(preset.masterFx),
        sequencer: serializeSequencerState(preset.sequencer),
      });

      await deleteUserPreset(preset.id);
      this.userPresets = this.userPresets.filter((p) => p.id !== preset.id);
      this.publicPresets = [
        ...this.publicPresets.filter((p) => p.id !== published.id),
        published,
      ];
      await saveMeta('cachedPublicPresets', this.publicPresets);

      if (this.activePresetId === preset.id) {
        this.activePresetId = published.id;
        this._persistWorkingKit(false, { immediate: true });
      }
      promoted = true;
      this._showStatus('PUBLISHED');
    } catch (_) {
      this._showStatus('ERROR');
    } finally {
      this._publishingPresetId = null;
      this._renderPresetMenu();
    }
    if (promoted) {
      this._gcOrphanedSamples().catch(() => {});
    }
  }

  _togglePresetPopover() {
    const open = !this.presetPopover.classList.contains('is-open');
    this.presetPopover.classList.toggle('is-open', open);
    this.presetTrigger.setAttribute('aria-expanded', String(open));
    if (open) {
      this._clearPendingPresetDelete();
      this._renderPresetMenu();
    }
  }

  _closePresetPopover() {
    if (
      !this.presetPopover.classList.contains('is-open') &&
      !this._pendingPublicPresetDelete
    ) {
      return;
    }
    this._clearPendingPresetDelete();
    this.presetPopover.classList.remove('is-open');
    this.presetTrigger.setAttribute('aria-expanded', 'false');
  }

  // =========================================================================
  // Export Seamless Loop to .WAV or Resample Beat onto a Pad
  // =========================================================================

  openBeatExportModal() {
    if (this._isExporting || !this.looper.hasLoop) return;
    const loopData = this.looper.getExportData();
    if (!loopData) {
      this._showStatus('MUTED');
      return;
    }
    this._closePresetPopover();
    if (this.beatExportModal) {
      this.beatExportModal.open({
        bpm: loopData.bpm,
        duration: loopData.duration,
        cycles: this.appSettings?.exportCycles || 1,
      });
    } else {
      this.exportWav();
    }
  }

  async exportWav(customName = null) {
    if (this._isExporting || !this.looper.hasLoop) return false;
    const loopData = this.looper.getExportData();
    if (!loopData) {
      this._showStatus('MUTED');
      return false;
    }

    let exported = false;
    this._isExporting = true;
    this.exportBtn.disabled = true;
    this.exportBtn.classList.add('is-busy');
    this.exportBtn.innerHTML = ICONS.spinner;

    try {
      await this.engine.unlock();
      const cycles = this.appSettings?.exportCycles || 1;
      const blob = await renderLoopToWav({
        loopData,
        pads: this.pads,
        getPadBuffer: (idx) => this.getPadBuffer(idx),
        fxState: this.masterFxState,
        sampleRate: this.engine.ctx?.sampleRate || 44100,
        cycles,
      });
      const slug = customName
        ? customName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
        : '';
      const baseName = slug || `quick-drum-${loopData.bpm}bpm`;
      const suffix = cycles > 1 ? `-${cycles}x` : '';
      const filename = `${baseName}${suffix}.wav`;
      downloadWavBlob(blob, filename);
      this._showStatus('WAV');
      exported = true;
    } catch (_) {
      this._showStatus('ERROR');
    } finally {
      this._isExporting = false;
      this.exportBtn.classList.remove('is-busy');
      this.exportBtn.innerHTML = ICONS.exportWav;
      this.exportBtn.disabled = !this.looper.hasLoop;
      this.exportBtn.classList.toggle('is-accent', this.looper.hasLoop);
    }
    return exported;
  }

  async resampleBeatToPad(padIndex, name = null) {
    if (this._isExporting || !this.looper.hasLoop) return false;
    if (padIndex < 0 || padIndex >= 9) return false;
    const loopData = this.looper.getExportData();
    if (!loopData) {
      this._showStatus('MUTED');
      return false;
    }

    let resampled = false;
    this._isExporting = true;
    this._sampleOpsInFlight++;
    this.exportBtn.disabled = true;
    this.exportBtn.classList.add('is-busy');
    this.exportBtn.innerHTML = ICONS.spinner;

    try {
      await this.engine.unlock();
      // 1. Render 1 exact seamless loop cycle BEFORE mutating the target pad or clearing its steps
      const audioBuffer = await renderLoopToAudioBuffer({
        loopData,
        pads: this.pads,
        getPadBuffer: (idx) => this.getPadBuffer(idx),
        fxState: this.masterFxState,
        sampleRate: this.engine.ctx?.sampleRate || 44100,
        cycles: 1,
      });

      const cleanName =
        (name || `BEAT ${loopData.bpm}BPM`)
          .trim()
          .slice(0, MAX_SOUND_NAME_LEN)
          .toUpperCase() || `BEAT ${loopData.bpm}BPM`;

      const { sampleId } = await this._storeSynthesizedSample(audioBuffer, cleanName);

      // 2. Assign resampled beat onto pad with clean initialized pad parameters (trim, env, FX, choke reset)
      const existingColor = this.pads[padIndex]?.color || 'amber';
      this.pads[padIndex] = createDefaultPad(padIndex, {
        name: cleanName,
        sourceType: 'custom',
        visibility: 'private',
        sampleId,
        color: existingColor,
      });

      // 3. Initialize/clear all sequencer hits, per-step locks, mute/solo, and looper events on this pad
      if (this.seqState) {
        resetSequencerPad(this.seqState, padIndex);
        this.looper.setTrackMix(this.seqState.muted, this.seqState.soloed);
      }
      this.looper.clearPadEvents(padIndex);

      this._renderSinglePad(padIndex, { refreshSeq: false });
      if (this.seqView) {
        this.seqView.setState(this.seqState);
      }
      if (this.timeline) this.timeline.draw();
      if (this.editor && this.editor.isOpen) {
        this.editor.refresh();
      }

      this._persistWorkingKit(true, { immediate: true });
      this._persistSequencerState({ markDirty: true, immediate: true });
      this._persistWorkingLoop({ immediate: true });
      this._showStatus('SAMPLED');
      resampled = true;
    } catch (_) {
      this._showStatus('ERROR');
    } finally {
      this._sampleOpsInFlight--;
      this._isExporting = false;
      this.exportBtn.classList.remove('is-busy');
      this.exportBtn.innerHTML = ICONS.exportWav;
      this.exportBtn.disabled = !this.looper.hasLoop;
      this.exportBtn.classList.toggle('is-accent', this.looper.hasLoop);
    }

    if (resampled) {
      this._gcOrphanedSamples().catch(() => {});
    }
    return resampled;
  }

  // =========================================================================
  // Event Bindings (Transport, BPM Scrub + Tap Tempo, Keyboard)
  // =========================================================================

  _bindGlobalEvents() {
    // Unified iPadOS/iOS touch-loupe, text-selection, and gesture guard across all pages
    // (leaves Android Chrome on native clicks & scrolling while still guarding #pad-stage)
    initTouchLoupeGuard({ padStageEl: this.padStageEl });

    // Flush any debounced working-kit, Master FX, Sequencer, or Loop saves before backgrounding/unload
    const flushOnLifecycle = () => {
      this._flushPendingSaves();
    };
    window.addEventListener('pagehide', flushOnLifecycle);
    window.addEventListener('beforeunload', flushOnLifecycle);
    document.addEventListener('freeze', flushOnLifecycle);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this._flushPendingSaves();
      } else if (
        document.visibilityState === 'visible' &&
        this._hydrated &&
        !this._presetBusy &&
        !this._publishingPresetId &&
        Date.now() - this._lastPublicSyncAt > 4000
      ) {
        this.syncPublicLibrary().catch(() => {});
      }
    });

    // View navigation (Pads <-> Drum Synth <-> Sample Combiner <-> Master FX)
    this.navPadsBtn.addEventListener('click', () => this.setView('pads'));
    this.navSynthBtn.addEventListener('click', () => {
      this.engine.unlock();
      this.setView('synth');
    });
    if (this.navCombineBtn) {
      this.navCombineBtn.addEventListener('click', () => {
        this.engine.unlock();
        this.setView('combine');
      });
    }

    // FX nav button: tap to open FX page, hold to toggle global FX bypass
    let fxHoldTimer = null;
    let fxHoldPointerId = null;
    let fxHoldStartX = 0;
    let fxHoldStartY = 0;
    let fxHoldTriggered = false;

    const cancelFxHold = () => {
      if (fxHoldTimer !== null) {
        window.clearTimeout(fxHoldTimer);
        fxHoldTimer = null;
      }
      fxHoldPointerId = null;
      this.navFxBtn.classList.remove('is-holding');
    };

    this.navFxBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      cancelFxHold();
      fxHoldTriggered = false;
      fxHoldPointerId = e.pointerId;
      fxHoldStartX = e.clientX;
      fxHoldStartY = e.clientY;
      this.navFxBtn.classList.add('is-holding');

      fxHoldTimer = window.setTimeout(() => {
        fxHoldTimer = null;
        fxHoldPointerId = null;
        fxHoldTriggered = true;
        this.navFxBtn.classList.remove('is-holding');
        this._vibrate(14);
        this.toggleMasterFxBypass();
      }, FX_HOLD_BYPASS_MS);
    });

    this.navFxBtn.addEventListener('pointermove', (e) => {
      if (fxHoldPointerId !== e.pointerId) return;
      const dx = e.clientX - fxHoldStartX;
      const dy = e.clientY - fxHoldStartY;
      if (dx * dx + dy * dy > 196) {
        cancelFxHold();
      }
    });

    this.navFxBtn.addEventListener('pointerup', cancelFxHold);
    this.navFxBtn.addEventListener('pointercancel', cancelFxHold);
    this.navFxBtn.addEventListener('pointerleave', cancelFxHold);
    this.navFxBtn.addEventListener('contextmenu', (e) => e.preventDefault());

    this.navFxBtn.addEventListener('click', (e) => {
      if (fxHoldTriggered) {
        fxHoldTriggered = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      this.engine.unlock();
      this.setView('fx');
    });

    if (this.fxBypassBtn) {
      this.fxBypassBtn.addEventListener('click', () => {
        this.toggleMasterFxBypass();
      });
    }

    // GitHub Sync modal
    this.syncBtn.addEventListener('click', () => {
      this._closePresetPopover();
      this.syncModal.open();
    });

    // Theme toggle
    this.themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      this._applyTheme(next, true);
    });

    // Settings & Help modal
    if (this.settingsBtn) {
      this.settingsBtn.addEventListener('click', () => {
        this._closePresetPopover();
        this.settingsModal?.open('settings');
      });
    }

    // Preset menu
    this.presetTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      this._togglePresetPopover();
    });

    document.addEventListener('pointerdown', (e) => {
      if (!this.presetPopover.contains(e.target) && !this.presetTrigger.contains(e.target)) {
        this._closePresetPopover();
      }
    });

    this.presetConfirmCancel.addEventListener('click', (e) => {
      e.stopPropagation();
      this._clearPendingPresetDelete();
    });

    this.presetConfirmOk.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!this._pendingPublicPresetDelete) return;
      const target = this._pendingPublicPresetDelete;
      this.presetConfirmOk.disabled = true;
      try {
        await this._deletePreset(target);
      } finally {
        this.presetConfirmOk.disabled = false;
        this._clearPendingPresetDelete();
      }
    });

    this.presetUpdateCat.addEventListener('change', () => {
      const active = this._getAllPresets().find((p) => p.id === this.activePresetId);
      if (active && active.id !== 'init' && this.presetUpdateCat.value !== active.category) {
        this._setPresetDirty(true);
      }
    });
    this.presetUpdateBtn.addEventListener('click', () => this.updateActivePreset());
    this.presetSaveBtn.addEventListener('click', () => this.saveCurrentAsPreset());
    this.presetPublishBtn.addEventListener('click', () => this.publishCurrentAsPreset());
    this.presetSaveInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.saveCurrentAsPreset();
      }
    });

    // Export / Resample Beat modal
    this.exportBtn.addEventListener('click', () => this.openBeatExportModal());

    // Transport controls
    this.loopBtn.addEventListener('click', async () => {
      await this.engine.unlock();
      this.looper.pressLoopButton();
    });

    this.playBtn.addEventListener('click', async () => {
      await this.engine.unlock();
      this.looper.togglePlayPause();
    });

    this.undoBtn.addEventListener('click', () => {
      if (this.looper.bpmLocked && this.seqView && this.seqView.undo()) {
        this.timeline.draw();
        return;
      }
      this.looper.undo();
      this.timeline.draw();
    });

    this.clearBtn.addEventListener('click', () => {
      this.looper.clear();
      if (this.seqState) {
        const activePat = getActivePattern(this.seqState);
        const hadSeqSteps = patternHasSteps(activePat);
        clearPattern(activePat);
        if (this.seqView) this.seqView.setState(this.seqState);
        this._persistSequencerState({ markDirty: hadSeqSteps, immediate: true });
      }
      this.timeline.draw();
    });

    // Hold or swipe up on timeline/transport dock to open the Beat Maker Sequencer
    this._bindTimelineToSequencerGesture();

    this.metroBtn.addEventListener('click', () => {
      this.engine.unlock();
      this.looper.toggleMetronome();
    });

    this.modeFreeBtn.addEventListener('click', () => this.looper.setSyncMode('free'));
    this.modeSyncBtn.addEventListener('click', () => this.looper.setSyncMode('sync'));
    this.quantizeBtn.addEventListener('click', () => {
      this.looper.toggleQuantize();
      this.timeline.draw();
    });

    // BPM Stepper (tap or hold)
    this._bindHoldStepper(this.bpmDecBtn, -1);
    this._bindHoldStepper(this.bpmIncBtn, 1);

    // BPM Display: vertical drag to scrub + tap repeatedly for Tap Tempo
    let bpmPointerId = null;
    let bpmStartY = 0;
    let bpmStartVal = 116;
    let bpmDragged = false;

    this.bpmDisplay.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      bpmPointerId = e.pointerId;
      bpmStartY = e.clientY;
      bpmStartVal = this.looper.bpm;
      bpmDragged = false;
      try {
        this.bpmDisplay.setPointerCapture(bpmPointerId);
      } catch (_) {}
      this.bpmDisplay.classList.add('is-dragging');
    });

    this.bpmDisplay.addEventListener('pointermove', (e) => {
      if (bpmPointerId !== e.pointerId) return;
      const dy = bpmStartY - e.clientY;
      if (Math.abs(dy) > 5) bpmDragged = true;
      if (bpmDragged) {
        this.looper.setBpm(bpmStartVal + Math.round(dy / 4));
      }
    });

    const endBpm = (e) => {
      if (bpmPointerId !== e.pointerId) return;
      bpmPointerId = null;
      this.bpmDisplay.classList.remove('is-dragging');
      if (!bpmDragged) {
        this._handleTapTempo();
      } else {
        this._persistWorkingKit();
      }
    };

    this.bpmDisplay.addEventListener('pointerup', endBpm);
    this.bpmDisplay.addEventListener('pointercancel', endBpm);

    // Keyboard shortcuts (desktop / iPad Magic Keyboard)
    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (
        this.editor.isOpen ||
        this.soundSaveModal?.isOpen ||
        this.beatExportModal?.isOpen ||
        this.combineView?.isPickerOpen ||
        this.syncModal.isOpen ||
        this.settingsModal?.isOpen
      ) {
        return;
      }

      if (this.activeView === 'synth') {
        if (e.code === 'Space') {
          e.preventDefault();
          this.synthView.audition();
        }
        return;
      }

      if (this.activeView === 'combine') {
        if (e.code === 'Space') {
          e.preventDefault();
          this.combineView?.audition();
        }
        return;
      }

      if (this.activeView === 'seq') {
        if (e.key === 'Escape') {
          e.preventDefault();
          this.setView('pads');
          return;
        }
        if (e.code === 'Space') {
          e.preventDefault();
          this.engine.unlock();
          this._toggleSequencerPlayback();
          return;
        }
      }

      const key = e.key.toLowerCase();
      if (key in KEY_TO_PAD) {
        e.preventDefault();
        this.engine.unlock();
        const idx = KEY_TO_PAD[key];
        this._padElements[idx]?.classList.add('is-pressed');
        this.hitPadLive(idx, 1);
      } else if (e.code === 'Space') {
        e.preventDefault();
        this.engine.unlock();
        this.looper.togglePlayPause();
      } else if (key === 'r') {
        e.preventDefault();
        this.engine.unlock();
        this.looper.pressLoopButton();
      } else if (key === 'm') {
        e.preventDefault();
        this.engine.unlock();
        this.looper.toggleMetronome();
      }
    });

    window.addEventListener('keyup', (e) => {
      if (this.activeView !== 'pads' && this.activeView !== 'fx' && this.activeView !== 'seq') return;
      const key = e.key.toLowerCase();
      if (key in KEY_TO_PAD) {
        const idx = KEY_TO_PAD[key];
        this._padElements[idx]?.classList.remove('is-pressed');
      }
    });
  }

  _bindHoldStepper(btn, delta) {
    let holdTimeout = null;
    let repeatInterval = null;

    const stop = () => {
      if (holdTimeout) window.clearTimeout(holdTimeout);
      if (repeatInterval) window.clearInterval(repeatInterval);
      holdTimeout = null;
      repeatInterval = null;
    };

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.looper.setBpm(this.looper.bpm + delta);
      this._persistWorkingKit();
      holdTimeout = window.setTimeout(() => {
        repeatInterval = window.setInterval(() => {
          this.looper.setBpm(this.looper.bpm + delta);
        }, 65);
      }, 360);
    });

    btn.addEventListener('pointerup', () => {
      stop();
      this._persistWorkingKit();
    });
    btn.addEventListener('pointerleave', stop);
    btn.addEventListener('pointercancel', stop);
  }

  _handleTapTempo() {
    const now = performance.now();
    if (this._tapTimes.length && now - this._tapTimes[this._tapTimes.length - 1] > 2000) {
      this._tapTimes = [];
    }
    this._tapTimes.push(now);
    if (this._tapTimes.length > 5) this._tapTimes.shift();

    if (this._tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this._tapTimes.length; i++) {
        sum += this._tapTimes[i] - this._tapTimes[i - 1];
      }
      const avgMs = sum / (this._tapTimes.length - 1);
      if (avgMs > 180 && avgMs < 1800) {
        this.looper.setBpm(Math.round(60000 / avgMs));
        this._persistWorkingKit();
      }
    }
  }

  _showStatus(word) {
    this.statusPill.textContent = word;
    this.statusPill.classList.add('is-visible');
    if (this._statusTimer) window.clearTimeout(this._statusTimer);
    this._statusTimer = window.setTimeout(() => {
      this.statusPill.classList.remove('is-visible');
    }, 1300);
  }

  _registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__quickDrum = new QuickDrumApp();
});
