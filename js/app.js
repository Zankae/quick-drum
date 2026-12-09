/**
 * Quick Drum — Main Application Controller
 * Coordinates 3x3 tactile pad grid, Web Audio engine, DAW × Loop Pedal looper,
 * Pad Edit sheet, Presets + IndexedDB sample storage, Themes, and WAV export.
 */

import { AudioEngine } from './audio/engine.js';
import { Looper } from './audio/looper.js';
import { downloadWavBlob, encodeAudioBufferToWavBlob, renderLoopToWav } from './audio/wav-export.js';
import {
  clonePads,
  createDefaultPad,
  createDefaultSoundLibrary,
  getBuiltinPresets,
  PAD_COLORS,
  PAD_DISPLAY_NUMBERS,
} from './state/presets.js';
import {
  deleteUserPreset,
  listUserPresets,
  loadMeta,
  loadSampleBlob,
  saveMeta,
  saveSampleBlob,
  saveUserPreset,
} from './state/storage.js';
import { DrumSynthView } from './ui/drum-synth-view.js';
import { ICONS } from './ui/icons.js';
import { PadEditor } from './ui/pad-editor.js';
import { TimelineRenderer } from './ui/timeline.js';

const THEME_STORAGE_KEY = 'quick-drum-theme';
const HOLD_DELAY_MS = 160;
const HOLD_DURATION_MS = 380;
const HOLD_CIRCUMFERENCE = 113.1; // 2 * PI * 18

const KEY_TO_PAD = {
  q: 0, w: 1, e: 2,
  a: 3, s: 4, d: 5,
  z: 6, x: 7, c: 8,
};

class QuickDrumApp {
  constructor() {
    this.engine = new AudioEngine();
    this.builtinPresets = getBuiltinPresets();
    this.userPresets = [];
    this.soundLibrary = createDefaultSoundLibrary();
    this.activePresetId = 'basic-drums';
    this.activeView = 'pads'; // 'pads' | 'synth'
    this.pads = clonePads(this.builtinPresets.find((p) => p.id === 'basic-drums').pads);
    this.customBuffers = new Map(); // sampleId -> AudioBuffer
    this._padElements = [];
    this._hitTimers = new Map();
    this._statusTimer = null;
    this._tapTimes = [];
    this._isExporting = false;

    this.looper = new Looper({
      engine: this.engine,
      onTriggerPad: (padIndex, audioTime, velocity, fromLooper) => {
        this._triggerPadAudio(padIndex, audioTime, velocity, fromLooper);
      },
      onStateChange: (state) => this._renderTransport(state),
      onMetronomeTick: () => this._flashMetronome(),
    });

    this._cacheDOM();
    this._initTheme();
    this._buildPadGrid();
    this._initEditor();
    this._initSynth();
    this._initTimeline();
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
    this.navSynthBtn = document.getElementById('nav-synth-btn');
    this.padsViewEl = document.getElementById('pads-view');
    this.synthViewEl = document.getElementById('synth-view');
    this.synthSaveBackdrop = document.getElementById('synth-save-backdrop');

    this.presetTrigger = document.getElementById('preset-trigger');
    this.presetLabel = document.getElementById('preset-label');
    this.presetPopover = document.getElementById('preset-popover');
    this.presetList = document.getElementById('preset-list');
    this.presetSaveInput = document.getElementById('preset-save-input');
    this.presetSaveBtn = document.getElementById('preset-save-btn');

    this.exportBtn = document.getElementById('export-wav-btn');
    this.themeBtn = document.getElementById('theme-toggle-btn');
    this.themeColorMeta = document.querySelector('meta[name="theme-color"]');

    this.padGridEl = document.getElementById('pad-grid');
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
    this.statusPill = document.getElementById('status-pill');

    // Inject crisp SVG icons
    this.navSynthBtn.innerHTML = ICONS.sineWave;
    this.exportBtn.innerHTML = ICONS.exportWav;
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
    if (this.timeline) this.timeline.draw();
    if (this.editor && this.editor.isOpen) this.editor.drawWaveform();
    if (this.synthView && this.activeView === 'synth') this.synthView.drawWaveform();
  }

  setView(view) {
    if (view !== 'pads' && view !== 'synth') return;
    if (this.activeView === view) return;
    this.activeView = view;
    this._closePresetPopover();
    if (this.editor.isOpen) this.editor.close();
    if (this.synthView.isSaveOpen) this.synthView.closeSaveModal();

    this.appShell.dataset.view = view;
    const isPads = view === 'pads';
    this.padsViewEl.hidden = !isPads;
    this.synthViewEl.hidden = isPads;

    this.navPadsBtn.classList.toggle('is-active', isPads);
    this.navSynthBtn.classList.toggle('is-active', !isPads);
    if (isPads) {
      this.navPadsBtn.setAttribute('aria-current', 'page');
      this.navSynthBtn.removeAttribute('aria-current');
      if (this.timeline) {
        this.timeline.resize();
        this.timeline.draw();
      }
    } else {
      this.navSynthBtn.setAttribute('aria-current', 'page');
      this.navPadsBtn.removeAttribute('aria-current');
    }

    this.synthView.setVisible(!isPads);
  }

  // =========================================================================
  // 3x3 Square Pad Grid & Multi-Touch / Hold-to-Edit Gestures
  // =========================================================================

  _buildPadGrid() {
    this.padGridEl.innerHTML = '';
    this._padElements = [];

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
  }

  _bindPadGestures(padEl, index) {
    const activePointers = new Map();
    const ringProgress = padEl.querySelector('.ring-progress');

    let holdState = null;

    const cancelHold = () => {
      if (!holdState) return;
      if (holdState.rafId) window.cancelAnimationFrame(holdState.rafId);
      holdState = null;
      padEl.classList.remove('is-holding');
      ringProgress.style.strokeDashoffset = String(HOLD_CIRCUMFERENCE);
    };

    const startHoldTracking = (pointerId, startX, startY) => {
      cancelHold();
      // Do not interrupt active recording / overdub performance with edit sheet
      if (
        this.looper.state === 'recording' ||
        this.looper.state === 'closing' ||
        this.looper.state === 'overdub'
      ) {
        return;
      }

      const startTime = performance.now();
      holdState = { pointerId, startX, startY, startTime, rafId: null };

      const tick = (now) => {
        if (!holdState || holdState.pointerId !== pointerId) return;
        const elapsed = now - startTime;

        if (elapsed >= HOLD_DELAY_MS) {
          padEl.classList.add('is-holding');
          const progress = Math.min(1, (elapsed - HOLD_DELAY_MS) / HOLD_DURATION_MS);
          ringProgress.style.strokeDashoffset = String(HOLD_CIRCUMFERENCE * (1 - progress));

          if (progress >= 1) {
            cancelHold();
            activePointers.delete(pointerId);
            padEl.classList.remove('is-pressed');
            this.engine.releasePad(index);
            this.editor.open(index);
            return;
          }
        }
        holdState.rafId = window.requestAnimationFrame(tick);
      };

      holdState.rafId = window.requestAnimationFrame(tick);
    };

    padEl.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();

      this._closePresetPopover();
      this.engine.unlock();

      // Gentle expressive Y-axis velocity (bottom/center slightly punchier, never too soft)
      const rect = padEl.getBoundingClientRect();
      const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const velocity = 0.84 + relY * 0.2;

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
      const dx = e.clientX - holdState.startX;
      const dy = e.clientY - holdState.startY;
      if (dx * dx + dy * dy > 324) {
        // Finger moved > 18px; cancel hold-to-edit
        cancelHold();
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
          this.engine.releasePad(index);
        }
      }
    };

    padEl.addEventListener('pointerup', endPointer);
    padEl.addEventListener('pointercancel', endPointer);

    // Prevent context menu on long press (iPadOS Safari / desktop right-click)
    padEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      cancelHold();
      this.editor.open(index);
    });

    // Keyboard accessibility on focused pad (Enter = hit, E = edit)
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

  _renderPads() {
    for (let i = 0; i < 9; i++) {
      this._renderSinglePad(i);
    }
  }

  _renderSinglePad(index) {
    const pad = this.pads[index];
    const el = this._padElements[index];
    if (!pad || !el) return;

    const loaded = pad.sourceType !== 'empty';
    el.classList.toggle('is-loaded', loaded);

    const colorSpec = PAD_COLORS.find((c) => c.id === pad.color) || PAD_COLORS[0];
    el.style.setProperty('--pad-led', `var(${colorSpec.cssVar})`);

    const nameEl = el.querySelector('.pad-name');
    nameEl.textContent = loaded ? pad.name || '' : '';

    const chokeEl = el.querySelector('.pad-choke');
    chokeEl.textContent = loaded && pad.choke ? pad.choke : '';
    chokeEl.classList.toggle('is-visible', Boolean(loaded && pad.choke));

    const num = String(PAD_DISPLAY_NUMBERS[index]).padStart(2, '0');
    el.setAttribute('aria-label', loaded ? `Pad ${num} ${pad.name}` : `Pad ${num} empty`);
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
    if (pad.sourceType === 'builtin' && pad.builtinId) {
      return this.engine.getBuiltinBuffer(pad.builtinId);
    }
    if (pad.sourceType === 'custom' && pad.sampleId) {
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
    this.looper.recordLiveHit(index, velocity);
    this.timeline.draw();
  }

  _triggerPadAudio(padIndex, audioTime, velocity = 1, fromLooper = false) {
    const pad = this.pads[padIndex];
    const buf = this.getPadBuffer(padIndex);
    if (!pad || !buf) return;

    this.engine.triggerPad(pad, buf, audioTime, velocity);

    const delayMs = this.engine.ctx
      ? Math.max(0, (audioTime - this.engine.currentTime) * 1000)
      : 0;
    this._flashPad(padIndex, fromLooper ? delayMs : 0);
  }

  // =========================================================================
  // Pad Edit Sheet & Sample Import
  // =========================================================================

  _initEditor() {
    this.editor = new PadEditor({
      backdropEl: this.editorBackdrop,
      getPad: (idx) => this.pads[idx],
      getPadBuffer: (idx) => this.getPadBuffer(idx),
      getSoundLibrary: () => this.soundLibrary,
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
          this.engine.triggerPad(pad, buf, null, 1);
          this._flashPad(idx, 0);
        }
      },
      onImportFile: async (idx, file) => {
        await this.engine.unlock();
        await this.importSampleFile(idx, file);
      },
      onSelectLibrarySound: async (idx, entry) => {
        await this.engine.unlock();
        if (!entry) return;
        const baseOverrides = {
          name: (entry.shortLabel || entry.name || 'SOUND').slice(0, 14).toUpperCase(),
          sourceType: entry.sourceType,
          builtinId: entry.sourceType === 'builtin' ? entry.builtinId : null,
          sampleId: entry.sourceType === 'custom' ? entry.sampleId : null,
          color: entry.color || 'amber',
          choke: entry.choke || '',
          ...(entry.params || {}),
        };
        this.pads[idx] = createDefaultPad(idx, baseOverrides);

        if (entry.sourceType === 'custom' && entry.sampleId && !this.customBuffers.has(entry.sampleId)) {
          await this._decodeCustomPadSamples([this.pads[idx]]);
        }

        this._renderSinglePad(idx);
        const buf = this.getPadBuffer(idx);
        if (buf) {
          this.engine.triggerPad(this.pads[idx], buf, null, 1);
          this._flashPad(idx, 0);
        }
        this._persistWorkingKit();
      },
      onAddPadToLibrary: async (idx) => {
        const pad = this.pads[idx];
        if (!pad || pad.sourceType === 'empty') return;
        const displayName = (pad.name || 'SOUND').trim().slice(0, 18);
        const entry = {
          id: `snd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: displayName,
          shortLabel: displayName.slice(0, 14).toUpperCase(),
          sourceType: pad.sourceType,
          builtinId: pad.sourceType === 'builtin' ? pad.builtinId : null,
          sampleId: pad.sourceType === 'custom' ? pad.sampleId : null,
          color: pad.color || 'amber',
          choke: pad.choke || '',
          params: {
            trimStart: pad.trimStart,
            trimEnd: pad.trimEnd,
            attack: pad.attack,
            hold: pad.hold,
            decay: pad.decay,
            gain: pad.gain,
            pan: pad.pan,
            tune: pad.tune,
            filter: pad.filter,
            resonance: pad.resonance,
            drive: pad.drive,
            crush: pad.crush,
            reverb: pad.reverb,
            echo: pad.echo,
            reverse: pad.reverse,
            gate: pad.gate,
          },
        };
        this.soundLibrary = [...this.soundLibrary, entry];
        await saveMeta('soundLibrary', this.soundLibrary);
        this._showStatus('SAVED');
      },
      onRemoveLibrarySound: (soundId) => {
        this.soundLibrary = this.soundLibrary.filter((item) => item.id !== soundId);
        saveMeta('soundLibrary', this.soundLibrary);
      },
      onRestoreSoundLibrary: () => {
        const defaults = createDefaultSoundLibrary();
        const existingIds = new Set(this.soundLibrary.map((s) => s.id));
        const toAdd = defaults.filter((d) => !existingIds.has(d.id));
        this.soundLibrary = [...toAdd, ...this.soundLibrary];
        saveMeta('soundLibrary', this.soundLibrary);
      },
      onClearPad: (idx) => {
        this.pads[idx] = createDefaultPad(idx);
        this._renderSinglePad(idx);
        this._persistWorkingKit();
      },
    });
  }

  _initSynth() {
    this.synthView = new DrumSynthView({
      containerEl: this.synthViewEl,
      saveBackdropEl: this.synthSaveBackdrop,
      engine: this.engine,
      getPads: () => this.pads,
      onDownloadWav: async (audioBuffer, name) => {
        const blob = encodeAudioBufferToWavBlob(audioBuffer);
        const slug = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'drum-synth';
        downloadWavBlob(blob, `${slug}.wav`);
        this._showStatus('WAV');
      },
      onSaveToLibrary: async (audioBuffer, name) => {
        const { sampleId } = await this._storeSynthesizedSample(audioBuffer, name);
        const entry = {
          id: `snd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: name.slice(0, 18),
          shortLabel: name.slice(0, 14).toUpperCase(),
          sourceType: 'custom',
          builtinId: null,
          sampleId,
          color: 'amber',
          choke: '',
        };
        this.soundLibrary = [...this.soundLibrary, entry];
        await saveMeta('soundLibrary', this.soundLibrary);
        this._showStatus('SAVED');
      },
      onSaveToPad: async (padIndex, audioBuffer, name) => {
        const { sampleId } = await this._storeSynthesizedSample(audioBuffer, name);
        const existingColor = this.pads[padIndex]?.color || 'amber';
        this.pads[padIndex] = createDefaultPad(padIndex, {
          name: name.slice(0, 14).toUpperCase(),
          sourceType: 'custom',
          sampleId,
          color: existingColor,
        });
        this._renderSinglePad(padIndex);
        this._persistWorkingKit();
        this._showStatus('SAVED');
      },
    });
  }

  async _storeSynthesizedSample(audioBuffer, name) {
    const sampleId = `smp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const wavBlob = encodeAudioBufferToWavBlob(audioBuffer);
    const arrayBuffer = await wavBlob.arrayBuffer();
    // Cache live AudioBuffer immediately and persist WAV bytes in IndexedDB
    this.customBuffers.set(sampleId, audioBuffer);
    await saveSampleBlob(sampleId, `${name}.wav`, arrayBuffer, 'audio/wav');
    return { sampleId };
  }

  async importSampleFile(padIndex, file) {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const decoded = await this.engine.decodeAudioData(arrayBuffer);
      const sampleId = `smp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      this.customBuffers.set(sampleId, decoded);
      await saveSampleBlob(sampleId, file.name, arrayBuffer, file.type || 'audio/wav');

      const cleanName = file.name
        .replace(/\.[^/.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .slice(0, 14)
        .toUpperCase() || 'SAMPLE';

      const existingColor = this.pads[padIndex]?.color || 'amber';
      this.pads[padIndex] = createDefaultPad(padIndex, {
        name: cleanName,
        sourceType: 'custom',
        sampleId,
        color: existingColor,
      });

      this._renderSinglePad(padIndex);
      this.engine.triggerPad(this.pads[padIndex], decoded, null, 1);
      this._flashPad(padIndex, 0);
      this._persistWorkingKit();
      this._showStatus('LOADED');
    } catch (_) {
      this._showStatus('ERROR');
    }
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
      this.loopBtn.innerHTML = ICONS.loopPlaying;
      this.loopBtn.setAttribute('aria-label', 'Overdub loop');
    }

    // Play / Pause Button
    const playingNow = st.state === 'playing' || st.state === 'overdub' || st.metroRunning;
    this.playBtn.innerHTML = playingNow ? ICONS.pause : ICONS.play;
    this.playBtn.classList.toggle('is-active', st.state === 'playing' || st.state === 'overdub');
    this.playBtn.setAttribute('aria-label', playingNow ? 'Pause' : 'Play');

    // Undo / Clear / Export buttons
    this.undoBtn.disabled = !st.canUndo;
    this.clearBtn.disabled = st.state === 'idle' && !st.hasLoop;
    this.exportBtn.disabled = !st.hasLoop || this._isExporting;
    this.exportBtn.classList.toggle('is-accent', st.hasLoop && !this._isExporting);

    // Metronome, Mode, Quantize, BPM
    this.metroBtn.classList.toggle('is-metro-on', st.metronomeEnabled);
    this.metroBtn.setAttribute('aria-pressed', String(st.metronomeEnabled));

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
  }

  _flashMetronome() {
    this.metroBtn.classList.add('is-metro-tick');
    window.setTimeout(() => this.metroBtn.classList.remove('is-metro-tick'), 90);
  }

  // =========================================================================
  // Presets & Storage Hydration
  // =========================================================================

  async _hydrateFromStorage() {
    this.userPresets = await listUserPresets();

    const savedLibrary = await loadMeta('soundLibrary');
    if (Array.isArray(savedLibrary)) {
      this.soundLibrary = savedLibrary;
    }

    const savedPresetId = await loadMeta('activePresetId');
    const workingKit = await loadMeta('workingKit');

    if (workingKit && Array.isArray(workingKit.pads) && workingKit.pads.length === 9) {
      this.pads = clonePads(workingKit.pads);
      if (savedPresetId) this.activePresetId = savedPresetId;
      if (workingKit.bpm) this.looper.setBpm(workingKit.bpm);
      await this._decodeCustomPadSamples(this.pads);
      this._renderPads();
    }

    this._renderPresetMenu();
    if (this.editor.isOpen) {
      this.editor.refresh();
    }
  }

  async _decodeCustomPadSamples(pads) {
    const needed = new Set();
    for (const p of pads) {
      if (p.sourceType === 'custom' && p.sampleId && !this.customBuffers.has(p.sampleId)) {
        needed.add(p.sampleId);
      }
    }
    if (!needed.size) return;

    for (const id of needed) {
      const rec = await loadSampleBlob(id);
      if (rec && rec.arrayBuffer) {
        try {
          const decoded = await this.engine.decodeAudioData(rec.arrayBuffer);
          this.customBuffers.set(id, decoded);
        } catch (_) {
          // Sample failed to decode; leave pad clearable
        }
      }
    }
  }

  _persistWorkingKit() {
    saveMeta('activePresetId', this.activePresetId);
    saveMeta('workingKit', { pads: this.pads, bpm: this.looper.bpm });
  }

  _getAllPresets() {
    return [...this.builtinPresets, ...this.userPresets];
  }

  _renderPresetMenu() {
    const all = this._getAllPresets();
    const active = all.find((p) => p.id === this.activePresetId);
    this.presetLabel.textContent = active ? active.name : 'Basic Drums';

    this.presetList.innerHTML = '';
    for (const preset of all) {
      const row = document.createElement('div');
      row.className = `preset-item${preset.id === this.activePresetId ? ' is-active' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(preset.id === this.activePresetId));

      const nameSpan = document.createElement('span');
      nameSpan.className = 'preset-item-name';
      nameSpan.textContent = preset.name;
      row.appendChild(nameSpan);

      row.addEventListener('click', () => this.loadPreset(preset.id));

      if (!preset.builtin) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'preset-item-delete';
        delBtn.setAttribute('aria-label', `Delete ${preset.name}`);
        delBtn.innerHTML = ICONS.close;
        delBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          await deleteUserPreset(preset.id);
          this.userPresets = this.userPresets.filter((p) => p.id !== preset.id);
          if (this.activePresetId === preset.id) {
            this.activePresetId = 'basic-drums';
          }
          this._renderPresetMenu();
        });
        row.appendChild(delBtn);
      }

      this.presetList.appendChild(row);
    }
  }

  async loadPreset(presetId) {
    const preset = this._getAllPresets().find((p) => p.id === presetId);
    if (!preset) return;

    this.activePresetId = preset.id;
    this.pads = clonePads(preset.pads);
    await this._decodeCustomPadSamples(this.pads);

    if (preset.bpm && this.looper.state === 'idle') {
      this.looper.setBpm(preset.bpm);
    }

    this._renderPads();
    this._renderPresetMenu();
    this._persistWorkingKit();
    this._closePresetPopover();

    if (this.editor.isOpen) {
      this.editor.refresh();
    }
  }

  async saveCurrentAsPreset() {
    const rawName = this.presetSaveInput.value.trim();
    if (!rawName) return;

    const existing = this.userPresets.find(
      (p) => p.name.toLowerCase() === rawName.toLowerCase()
    );
    const id = existing ? existing.id : `user_${Date.now()}`;
    const preset = {
      id,
      name: rawName.slice(0, 22),
      builtin: false,
      bpm: this.looper.bpm,
      pads: clonePads(this.pads),
      createdAt: existing ? existing.createdAt : Date.now(),
    };

    await saveUserPreset(preset);
    if (existing) {
      this.userPresets = this.userPresets.map((p) => (p.id === id ? preset : p));
    } else {
      this.userPresets.push(preset);
    }

    this.activePresetId = id;
    this.presetSaveInput.value = '';
    this._renderPresetMenu();
    this._persistWorkingKit();
    this._closePresetPopover();
    this._showStatus('SAVED');
  }

  _togglePresetPopover() {
    const open = !this.presetPopover.classList.contains('is-open');
    this.presetPopover.classList.toggle('is-open', open);
    this.presetTrigger.setAttribute('aria-expanded', String(open));
  }

  _closePresetPopover() {
    this.presetPopover.classList.remove('is-open');
    this.presetTrigger.setAttribute('aria-expanded', 'false');
  }

  // =========================================================================
  // Export Seamless Loop to .WAV
  // =========================================================================

  async exportWav() {
    if (this._isExporting || !this.looper.hasLoop) return;
    const loopData = this.looper.getExportData();
    if (!loopData) return;

    this._isExporting = true;
    this.exportBtn.disabled = true;
    this.exportBtn.classList.add('is-busy');
    this.exportBtn.innerHTML = ICONS.spinner;

    try {
      await this.engine.unlock();
      const blob = await renderLoopToWav({
        loopData,
        pads: this.pads,
        getPadBuffer: (idx) => this.getPadBuffer(idx),
      });
      const filename = `quick-drum-${loopData.bpm}bpm.wav`;
      downloadWavBlob(blob, filename);
      this._showStatus('WAV');
    } catch (_) {
      this._showStatus('ERROR');
    } finally {
      this._isExporting = false;
      this.exportBtn.classList.remove('is-busy');
      this.exportBtn.innerHTML = ICONS.exportWav;
      this.exportBtn.disabled = !this.looper.hasLoop;
      this.exportBtn.classList.toggle('is-accent', this.looper.hasLoop);
    }
  }

  // =========================================================================
  // Event Bindings (Transport, BPM Scrub + Tap Tempo, Keyboard)
  // =========================================================================

  _bindGlobalEvents() {
    // View navigation (Pads <-> Drum Synth)
    this.navPadsBtn.addEventListener('click', () => this.setView('pads'));
    this.navSynthBtn.addEventListener('click', () => {
      this.engine.unlock();
      this.setView('synth');
    });

    // Theme toggle
    this.themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      this._applyTheme(next, true);
    });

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

    this.presetSaveBtn.addEventListener('click', () => this.saveCurrentAsPreset());
    this.presetSaveInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.saveCurrentAsPreset();
      }
    });

    // Export WAV
    this.exportBtn.addEventListener('click', () => this.exportWav());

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
      this.looper.undo();
      this.timeline.draw();
    });

    this.clearBtn.addEventListener('click', () => {
      this.looper.clear();
      this.timeline.draw();
    });

    this.metroBtn.addEventListener('click', async () => {
      await this.engine.unlock();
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
      this.bpmDisplay.setPointerCapture(bpmPointerId);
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
      if (this.editor.isOpen || this.synthView.isSaveOpen) return;

      if (this.activeView === 'synth') {
        if (e.code === 'Space') {
          e.preventDefault();
          this.synthView.audition();
        }
        return;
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
      if (this.activeView !== 'pads') return;
      const key = e.key.toLowerCase();
      if (key in KEY_TO_PAD) {
        const idx = KEY_TO_PAD[key];
        this._padElements[idx]?.classList.remove('is-pressed');
        this.engine.releasePad(idx);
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
