/**
 * Quick Drum — Dual-Sample Combiner & Layer Mixer View
 *
 * Allows combining any two sounds into one new drum sample:
 *   - 2 brand-new uploaded audio files (file picker or drag & drop)
 *   - Any Private sound from the local library
 *   - Any Public sound from the shared GitHub library
 *   - Any sound currently loaded into Pads 01–09 (preserving active pad shaping/FX)
 *
 * Includes interactive per-layer waveform trim + envelope curves, 8 tactile knobs
 * per layer (LVL, DELAY, TUNE, PAN, ATK, DEC, FILT, RES), REV & Phase Invert (Ø),
 * combined dual-layer oscilloscope, A/B BLEND, analog glue DRIVE, peak-safe NORM,
 * and the exact same Save workflow as Drum Synth (Name, Category, .WAV, Private,
 * Public, and direct 3x3 Pad Assignment).
 */

import { computeEnvelopeParams, evaluateEnvelopeAt } from '../audio/engine.js';
import {
  bakePadToBuffer,
  createDefaultCombineState,
  createDefaultLayer,
  renderCombinedSample,
  resetLayerParams,
  suggestCombinedName,
} from '../audio/sample-combiner.js';
import {
  isPadPublic,
  MAX_SOUND_NAME_LEN,
  normalizeSoundCategory,
  PAD_COLORS,
  PAD_DISPLAY_NUMBERS,
  SOUND_CATEGORIES,
} from '../state/presets.js';
import { SEQ_PAD_ORDER } from '../state/sequencer.js';
import { ICONS } from './icons.js';
import { describeArc, normToValue, updateKnobVisual, valueToNorm } from './knob-utils.js';

const LAYER_KNOBS = [
  {
    key: 'gain',
    label: 'LVL',
    min: -24,
    max: 6,
    defaultVal: 0,
    curve: 'lin',
    format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`,
  },
  {
    key: 'delay',
    label: 'DELAY',
    min: 0,
    max: 0.25,
    defaultVal: 0,
    curve: 'exp',
    format: (v) => (v < 0.001 ? '0ms' : `${Math.round(v * 1000)}ms`),
  },
  {
    key: 'tune',
    label: 'TUNE',
    min: -24,
    max: 24,
    defaultVal: 0,
    bipolar: true,
    step: 0.5,
    format: (v) => `${v > 0 ? '+' : ''}${Math.abs(v % 1) > 0.1 ? v.toFixed(1) : Math.round(v)}st`,
  },
  {
    key: 'pan',
    label: 'PAN',
    min: -1,
    max: 1,
    defaultVal: 0,
    bipolar: true,
    format: (v) =>
      Math.abs(v) < 0.03 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`,
  },
  {
    key: 'attack',
    label: 'ATK',
    min: 0,
    max: 0.3,
    defaultVal: 0,
    curve: 'exp',
    format: (v) => (v < 0.001 ? '0ms' : `${Math.round(v * 1000)}ms`),
  },
  {
    key: 'decay',
    label: 'DEC',
    min: 0,
    max: 1,
    defaultVal: 1,
    curve: 'lin',
    format: (v) => (v >= 0.998 ? 'FULL' : `${Math.round(v * 100)}%`),
  },
  {
    key: 'filter',
    label: 'FILT',
    min: -1,
    max: 1,
    defaultVal: 0,
    bipolar: true,
    format: (v) =>
      Math.abs(v) < 0.03
        ? 'OFF'
        : v < 0
          ? `LP${Math.round((1 + v) * 100)}`
          : `HP${Math.round(v * 100)}`,
  },
  {
    key: 'resonance',
    label: 'RES',
    min: 0,
    max: 1,
    defaultVal: 0,
    curve: 'lin',
    format: (v) => `${Math.round(v * 100)}%`,
  },
];

const BLEND_SPEC = {
  key: 'blend',
  label: 'BLEND',
  min: -1,
  max: 1,
  defaultVal: 0,
  bipolar: true,
  format: (v) => {
    if (Math.abs(v) < 0.03) return '50/50';
    if (v <= -0.98) return 'A 100';
    if (v >= 0.98) return 'B 100';
    return v < 0 ? `A ${Math.round(50 - v * 50)}` : `B ${Math.round(50 + v * 50)}`;
  },
};

const DRIVE_SPEC = {
  key: 'drive',
  label: 'DRIVE',
  min: 0,
  max: 1,
  defaultVal: 0,
  curve: 'lin',
  format: (v) => `${Math.round(v * 100)}%`,
};

const LAYER_WAVE_KEYS = new Set(['attack', 'decay', 'tune', 'delay']);

export class SampleCombinerView {
  constructor({
    containerEl,
    pickerBackdropEl,
    saveModal,
    engine,
    getBpm,
    getPads,
    getPadBuffer,
    resolvePadBuffer,
    getSoundLibrary,
    resolveLibraryBuffer,
    onStatus,
  }) {
    this.containerEl = containerEl;
    this.pickerBackdropEl = pickerBackdropEl;
    this.saveModal = saveModal;
    this.engine = engine;
    this.getBpm = getBpm || (() => 116);
    this.getPads = getPads;
    this.getPadBuffer = getPadBuffer;
    this.resolvePadBuffer = resolvePadBuffer || (async (idx) => this.getPadBuffer(idx));
    this.getSoundLibrary = getSoundLibrary;
    this.resolveLibraryBuffer = resolveLibraryBuffer;
    this.onStatus = onStatus || (() => {});

    this.state = createDefaultCombineState();
    this.renderedResult = null; // { buffer, layerSpans, duration }
    this._renderDirty = false;
    this._previewRafId = null;
    this._playheadRafId = null;
    this._playheadProgress = null;
    this._previewSource = null;
    this._pickerPreviewSource = null;
    this._themeCache = null;
    this._peaksCache = new WeakMap();
    this._layerRefs = [];
    this._blendRef = null;
    this._driveRef = null;
    this._isVisible = false;

    // Source Picker state
    this._pickerLayerIdx = null;
    this._pickerTab = 'all'; // 'all' | 'pads' | 'private' | 'public'
    this._pickerCategory = 'All';
    this._loadingItemKey = null;

    this._buildDOM();
    this._buildPickerModal();
    this._bindEvents();
    this._syncUI();
  }

  get isPickerOpen() {
    return this.pickerBackdropEl.classList.contains('is-open');
  }

  get isSaveOpen() {
    return Boolean(this.saveModal?.isOpen);
  }

  _buildDOM() {
    const bgPath = describeArc(27, 27, 23, -135, 135);

    this.containerEl.innerHTML = `
      <div class="combine-workspace">
        <div class="combine-top-strip">
          <button type="button" class="synth-play-btn combine-play-btn" id="combine-play-btn" aria-label="Audition combined sound" disabled>
            ${ICONS.play}
          </button>

          <div class="combine-wave-stage" id="combine-wave-stage" role="button" tabindex="0" aria-label="Combined waveform preview — tap to play">
            <canvas class="combine-wave-canvas" id="combine-wave-canvas"></canvas>
            <span class="combine-wave-empty" id="combine-wave-empty">LOAD SOUNDS BELOW TO COMBINE</span>
            <span class="synth-wave-meta" id="combine-wave-meta"></span>
          </div>

          <div class="combine-master-controls">
            <div class="knob-cell is-compact is-combine-master" id="combine-blend-cell">
              <div class="knob-dial" role="slider" tabindex="0" aria-label="A/B BLEND" aria-valuemin="-1" aria-valuemax="1">
                <svg class="knob-arc-svg" viewBox="0 0 54 54" aria-hidden="true">
                  <path class="knob-arc-bg" d="${bgPath}" />
                  <path class="knob-arc-val" d="" />
                </svg>
                <div class="knob-cap">
                  <span class="knob-pointer"></span>
                </div>
              </div>
              <div class="combine-compact-meta">
                <span class="knob-label">BLEND</span>
                <span class="knob-readout"></span>
              </div>
            </div>

            <div class="knob-cell is-compact is-combine-master" id="combine-drive-cell">
              <div class="knob-dial" role="slider" tabindex="0" aria-label="DRIVE" aria-valuemin="0" aria-valuemax="1">
                <svg class="knob-arc-svg" viewBox="0 0 54 54" aria-hidden="true">
                  <path class="knob-arc-bg" d="${bgPath}" />
                  <path class="knob-arc-val" d="" />
                </svg>
                <div class="knob-cap">
                  <span class="knob-pointer"></span>
                </div>
              </div>
              <div class="combine-compact-meta">
                <span class="knob-label">DRIVE</span>
                <span class="knob-readout"></span>
              </div>
            </div>

            <button
              type="button"
              class="chip-toggle combine-norm-btn is-active"
              id="combine-norm-btn"
              aria-pressed="true"
              title="Auto-normalize combined output peak"
            >NORM</button>

            <button type="button" class="pill-btn is-primary combine-save-trigger" id="combine-open-save-btn" disabled>
              <span>SAVE</span>
            </button>
          </div>
        </div>

        <div class="combine-layers" id="combine-layers"></div>

        <input
          type="file"
          id="combine-file-input"
          accept="audio/*,.wav,.mp3,.m4a,.aac,.aif,.aiff,.ogg,.flac"
          style="display:none"
        />
      </div>
    `;

    this.playBtn = this.containerEl.querySelector('#combine-play-btn');
    this.waveStage = this.containerEl.querySelector('#combine-wave-stage');
    this.waveCanvas = this.containerEl.querySelector('#combine-wave-canvas');
    this.waveCtx = this.waveCanvas.getContext('2d');
    this.waveEmpty = this.containerEl.querySelector('#combine-wave-empty');
    this.waveMeta = this.containerEl.querySelector('#combine-wave-meta');
    this.normBtn = this.containerEl.querySelector('#combine-norm-btn');
    this.openSaveBtn = this.containerEl.querySelector('#combine-open-save-btn');
    this.layersContainer = this.containerEl.querySelector('#combine-layers');
    this.fileInput = this.containerEl.querySelector('#combine-file-input');
    this._uploadTargetLayerIdx = 0;

    // Bind master BLEND knob
    const blendCell = this.containerEl.querySelector('#combine-blend-cell');
    const blendDial = blendCell.querySelector('.knob-dial');
    this._blendRef = {
      spec: BLEND_SPEC,
      cell: blendCell,
      dial: blendDial,
      arcVal: blendCell.querySelector('.knob-arc-val'),
      pointer: blendCell.querySelector('.knob-pointer'),
      readout: blendCell.querySelector('.knob-readout'),
    };
    this._bindKnobInteraction(
      BLEND_SPEC,
      blendCell,
      blendDial,
      () => this.state.blend,
      (val, isDragging) => {
        this.state.blend = val;
        updateKnobVisual(this._blendRef, val);
        if (isDragging) this.scheduleRerenderPreview();
        else this.rerenderPreview();
      },
      () => this.audition()
    );

    // Bind master DRIVE knob
    const driveCell = this.containerEl.querySelector('#combine-drive-cell');
    const driveDial = driveCell.querySelector('.knob-dial');
    this._driveRef = {
      spec: DRIVE_SPEC,
      cell: driveCell,
      dial: driveDial,
      arcVal: driveCell.querySelector('.knob-arc-val'),
      pointer: driveCell.querySelector('.knob-pointer'),
      readout: driveCell.querySelector('.knob-readout'),
    };
    this._bindKnobInteraction(
      DRIVE_SPEC,
      driveCell,
      driveDial,
      () => this.state.drive,
      (val, isDragging) => {
        this.state.drive = val;
        updateKnobVisual(this._driveRef, val);
        if (isDragging) this.scheduleRerenderPreview();
        else this.rerenderPreview();
      },
      () => this.audition()
    );

    // Build Layer A and Layer B symmetrical modules
    this._layerRefs = [];
    for (let i = 0; i < 2; i++) {
      this._layerRefs.push(this._createLayerCard(i, bgPath));
    }
  }

  _createLayerCard(layerIdx, bgPath) {
    const label = layerIdx === 0 ? 'A' : 'B';
    const card = document.createElement('section');
    card.className = `layer-card is-layer-${label.toLowerCase()}`;
    card.id = `combine-layer-${label.toLowerCase()}`;
    card.setAttribute('aria-label', `Sound Layer ${label}`);

    card.innerHTML = `
      <div class="layer-header">
        <button type="button" class="osc-power-btn layer-power-btn" id="layer-${layerIdx}-power" aria-pressed="true" title="Mute / Unmute Layer ${label}">
          <span class="osc-led layer-led" aria-hidden="true"></span>
          <span>${label}</span>
        </button>

        <button type="button" class="layer-source-btn" id="layer-${layerIdx}-source" aria-haspopup="dialog">
          <span class="layer-source-cloud" aria-hidden="true">${ICONS.publicCloud}</span>
          <span class="layer-source-name">Select sound</span>
          <span class="layer-source-badge"></span>
          <span class="layer-source-chevron" aria-hidden="true">${ICONS.chevronDown}</span>
        </button>

        <div class="layer-head-actions">
          <button type="button" class="layer-icon-btn" id="layer-${layerIdx}-upload" aria-label="Upload file to Layer ${label}" title="Upload audio file">
            ${ICONS.upload}
          </button>
          <button type="button" class="layer-icon-btn" id="layer-${layerIdx}-solo" aria-label="Audition Layer ${label}" title="Audition Layer ${label} solo" disabled>
            ${ICONS.play}
          </button>
          <button type="button" class="layer-icon-btn is-clear" id="layer-${layerIdx}-clear" aria-label="Clear Layer ${label}" title="Clear Layer ${label}" disabled>
            ${ICONS.close}
          </button>
        </div>
      </div>

      <div class="layer-wave-stage" id="layer-${layerIdx}-wave-stage">
        <canvas class="layer-wave-canvas" id="layer-${layerIdx}-wave-canvas"></canvas>
        <div class="layer-wave-empty" id="layer-${layerIdx}-wave-empty" role="button" tabindex="0" aria-label="Choose or drop sound for Layer ${label}">
          <span class="layer-wave-empty-icon" aria-hidden="true">${ICONS.plus}</span>
          <span class="layer-wave-empty-text">Pick Pad, Library, or Upload ${label}</span>
        </div>
        <span class="layer-delay-pill" id="layer-${layerIdx}-delay-pill"></span>
        <span class="layer-wave-meta" id="layer-${layerIdx}-wave-meta"></span>
      </div>

      <div class="layer-mods-row">
        <div class="layer-mods-group">
          <button type="button" class="chip-toggle layer-mod-btn" id="layer-${layerIdx}-rev" aria-pressed="false" title="Reverse Layer ${label}">REV</button>
          <button type="button" class="chip-toggle layer-mod-btn" id="layer-${layerIdx}-phase" aria-pressed="false" title="Invert polarity 180° (fix phase cancellation)">&Oslash; PHASE</button>
        </div>
        <button type="button" class="layer-reset-btn" id="layer-${layerIdx}-reset" title="Reset Layer ${label} parameters" disabled>RESET</button>
      </div>

      <div class="layer-knobs"></div>
    `;

    const powerBtn = card.querySelector(`#layer-${layerIdx}-power`);
    const sourceBtn = card.querySelector(`#layer-${layerIdx}-source`);
    const sourceCloud = sourceBtn.querySelector('.layer-source-cloud');
    const sourceName = sourceBtn.querySelector('.layer-source-name');
    const sourceBadge = sourceBtn.querySelector('.layer-source-badge');
    const uploadBtn = card.querySelector(`#layer-${layerIdx}-upload`);
    const soloBtn = card.querySelector(`#layer-${layerIdx}-solo`);
    const clearBtn = card.querySelector(`#layer-${layerIdx}-clear`);
    const waveStage = card.querySelector(`#layer-${layerIdx}-wave-stage`);
    const waveCanvas = card.querySelector(`#layer-${layerIdx}-wave-canvas`);
    const waveCtx = waveCanvas.getContext('2d');
    const waveEmpty = card.querySelector(`#layer-${layerIdx}-wave-empty`);
    const delayPill = card.querySelector(`#layer-${layerIdx}-delay-pill`);
    const waveMeta = card.querySelector(`#layer-${layerIdx}-wave-meta`);
    const revBtn = card.querySelector(`#layer-${layerIdx}-rev`);
    const phaseBtn = card.querySelector(`#layer-${layerIdx}-phase`);
    const resetBtn = card.querySelector(`#layer-${layerIdx}-reset`);
    const knobsWrap = card.querySelector('.layer-knobs');
    const knobMap = new Map();

    // Header actions
    powerBtn.addEventListener('click', () => {
      const layer = this.state.layers[layerIdx];
      layer.enabled = !layer.enabled;
      this._syncLayerCard(layerIdx);
      this.rerenderPreview();
      if (this.renderedResult) this.audition();
    });

    sourceBtn.addEventListener('click', () => {
      this.openPicker(layerIdx);
    });

    uploadBtn.addEventListener('click', () => {
      this._triggerFileUpload(layerIdx);
    });

    soloBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.auditionLayer(layerIdx);
    });

    clearBtn.addEventListener('click', () => {
      this._clearLayer(layerIdx);
    });

    waveEmpty.addEventListener('click', () => {
      this.openPicker(layerIdx);
    });
    waveEmpty.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.openPicker(layerIdx);
      }
    });

    // Modifiers
    revBtn.addEventListener('click', () => {
      const layer = this.state.layers[layerIdx];
      if (!layer.buffer) return;
      layer.reverse = !layer.reverse;
      this._syncLayerCard(layerIdx);
      this.drawLayerWaveform(layerIdx);
      this.rerenderPreview();
      this.audition();
    });

    phaseBtn.addEventListener('click', () => {
      const layer = this.state.layers[layerIdx];
      if (!layer.buffer) return;
      layer.invertPhase = !layer.invertPhase;
      this._syncLayerCard(layerIdx);
      this.rerenderPreview();
      this.audition();
    });

    resetBtn.addEventListener('click', () => {
      const layer = this.state.layers[layerIdx];
      if (!layer.buffer) return;
      resetLayerParams(layer);
      this._syncLayerCard(layerIdx);
      this.drawLayerWaveform(layerIdx);
      this.rerenderPreview();
      this.audition();
    });

    // Interactive Waveform Trim Handles & Tap-to-Audition Solo
    let wavePointerId = null;
    let draggingHandle = null;

    waveStage.addEventListener('pointerdown', (e) => {
      const layer = this.state.layers[layerIdx];
      if (!layer.buffer) return;
      e.preventDefault();

      const rect = waveStage.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const startX = (layer.trimStart || 0) * rect.width;
      const endX = (layer.trimEnd ?? 1) * rect.width;
      const hitRadius = 24;

      if (Math.abs(x - startX) <= hitRadius && Math.abs(x - startX) <= Math.abs(x - endX)) {
        draggingHandle = 'start';
      } else if (Math.abs(x - endX) <= hitRadius) {
        draggingHandle = 'end';
      } else {
        draggingHandle = null;
        this.auditionLayer(layerIdx);
        return;
      }

      wavePointerId = e.pointerId;
      try {
        waveStage.setPointerCapture(wavePointerId);
      } catch (_) {}
    });

    waveStage.addEventListener('pointermove', (e) => {
      if (wavePointerId !== e.pointerId || !draggingHandle) return;
      e.preventDefault();
      const layer = this.state.layers[layerIdx];
      if (!layer.buffer) return;

      const rect = waveStage.getBoundingClientRect();
      const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));

      if (draggingHandle === 'start') {
        const clamped = Math.max(0, Math.min(norm, (layer.trimEnd ?? 1) - 0.02));
        if (clamped !== layer.trimStart) {
          layer.trimStart = clamped;
          this.drawLayerWaveform(layerIdx);
          this.scheduleRerenderPreview();
        }
      } else if (draggingHandle === 'end') {
        const clamped = Math.min(1, Math.max(norm, (layer.trimStart || 0) + 0.02));
        if (clamped !== layer.trimEnd) {
          layer.trimEnd = clamped;
          this.drawLayerWaveform(layerIdx);
          this.scheduleRerenderPreview();
        }
      }
    });

    const endWaveDrag = (e) => {
      if (wavePointerId !== e.pointerId) return;
      wavePointerId = null;
      if (draggingHandle) {
        draggingHandle = null;
        this.rerenderPreview();
        this.audition();
      }
    };
    waveStage.addEventListener('pointerup', endWaveDrag);
    waveStage.addEventListener('pointercancel', endWaveDrag);

    // Drag & Drop audio file directly onto Layer A or Layer B card
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      card.classList.add('is-drag-over');
    });
    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) {
        card.classList.remove('is-drag-over');
      }
    });
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      card.classList.remove('is-drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        await this._loadFileIntoLayer(layerIdx, file);
      }
    });

    // Build 4x2 rotary knobs
    for (const spec of LAYER_KNOBS) {
      const cell = document.createElement('div');
      cell.className = 'knob-cell is-layer';
      cell.innerHTML = `
        <div class="knob-dial" role="slider" tabindex="0" aria-label="Layer ${label} ${spec.label}" aria-valuemin="${spec.min}" aria-valuemax="${spec.max}">
          <svg class="knob-arc-svg" viewBox="0 0 54 54" aria-hidden="true">
            <path class="knob-arc-bg" d="${bgPath}" />
            <path class="knob-arc-val" d="" />
          </svg>
          <div class="knob-cap">
            <span class="knob-pointer"></span>
          </div>
        </div>
        <span class="knob-label">${spec.label}</span>
        <span class="knob-readout"></span>
      `;

      const dial = cell.querySelector('.knob-dial');
      const ref = {
        spec,
        cell,
        dial,
        arcVal: cell.querySelector('.knob-arc-val'),
        pointer: cell.querySelector('.knob-pointer'),
        readout: cell.querySelector('.knob-readout'),
      };

      this._bindKnobInteraction(
        spec,
        cell,
        dial,
        () => this.state.layers[layerIdx][spec.key],
        (val, isDragging) => {
          const layer = this.state.layers[layerIdx];
          layer[spec.key] = val;
          updateKnobVisual(ref, val);
          if (LAYER_WAVE_KEYS.has(spec.key)) {
            this._updateLayerBadges(layerIdx);
            this.drawLayerWaveform(layerIdx);
          }
          if (isDragging) this.scheduleRerenderPreview();
          else this.rerenderPreview();
        },
        () => this.audition()
      );

      knobMap.set(spec.key, ref);
      knobsWrap.appendChild(cell);
    }

    this.layersContainer.appendChild(card);
    return {
      card,
      powerBtn,
      sourceBtn,
      sourceCloud,
      sourceName,
      sourceBadge,
      uploadBtn,
      soloBtn,
      clearBtn,
      waveStage,
      waveCanvas,
      waveCtx,
      waveEmpty,
      delayPill,
      waveMeta,
      revBtn,
      phaseBtn,
      resetBtn,
      knobMap,
    };
  }

  _bindKnobInteraction(spec, cell, dial, getVal, setVal, onCommit) {
    let pointerId = null;
    let startY = 0;
    let startNorm = 0;
    let didMove = false;
    let lastTap = 0;

    cell.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const now = performance.now();
      if (now - lastTap < 280) {
        lastTap = 0;
        setVal(spec.defaultVal, false);
        onCommit();
        return;
      }
      lastTap = now;

      pointerId = e.pointerId;
      startY = e.clientY;
      startNorm = valueToNorm(spec, getVal() ?? spec.defaultVal);
      didMove = false;
      try {
        cell.setPointerCapture(pointerId);
      } catch (_) {}
      dial.classList.add('is-dragging');
      cell.classList.add('is-dragging');
    });

    cell.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId) return;
      e.preventDefault();
      const dy = startY - e.clientY;
      if (Math.abs(dy) > 2) didMove = true;
      const sensitivity = e.shiftKey ? 320 : 155;
      const nextNorm = Math.max(0, Math.min(1, startNorm + dy / sensitivity));
      const nextVal = normToValue(spec, nextNorm);
      const curVal = getVal() ?? spec.defaultVal;
      if (nextVal !== curVal) {
        setVal(nextVal, true);
      }
    });

    const endDrag = (e) => {
      if (pointerId !== e.pointerId) return;
      pointerId = null;
      dial.classList.remove('is-dragging');
      cell.classList.remove('is-dragging');
      if (didMove) {
        this.rerenderPreview();
        onCommit();
      }
    };

    cell.addEventListener('pointerup', endDrag);
    cell.addEventListener('pointercancel', endDrag);

    dial.addEventListener('keydown', (e) => {
      let delta = 0;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') delta = 0.04;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') delta = -0.04;
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        setVal(spec.defaultVal, false);
        onCommit();
        return;
      } else return;
      e.preventDefault();
      const cur = valueToNorm(spec, getVal() ?? spec.defaultVal);
      setVal(normToValue(spec, cur + delta), false);
      onCommit();
    });
  }

  // =========================================================================
  // Multi-Source Sound Picker Modal (Pads, Private, Public, Upload)
  // =========================================================================

  _buildPickerModal() {
    this.pickerBackdropEl.innerHTML = `
      <div class="picker-sheet" role="dialog" aria-modal="true" aria-labelledby="combine-picker-title">
        <div class="picker-header">
          <div class="picker-title-wrap">
            <span class="picker-layer-led" id="combine-picker-led" aria-hidden="true"></span>
            <h2 class="picker-title" id="combine-picker-title">Layer A Source</h2>
          </div>
          <div class="picker-header-actions">
            <button type="button" class="pill-btn is-primary picker-upload-btn" id="combine-picker-upload">
              ${ICONS.upload}
              <span>UPLOAD</span>
            </button>
            <button type="button" class="icon-btn" id="combine-picker-close" aria-label="Close">
              ${ICONS.close}
            </button>
          </div>
        </div>

        <div class="picker-tabs" id="combine-picker-tabs" role="tablist" aria-label="Sound Sources">
          <button type="button" class="picker-tab is-active" data-tab="all" role="tab" aria-selected="true">ALL</button>
          <button type="button" class="picker-tab" data-tab="pads" role="tab" aria-selected="false">PADS</button>
          <button type="button" class="picker-tab" data-tab="private" role="tab" aria-selected="false">PRIVATE</button>
          <button type="button" class="picker-tab" data-tab="public" role="tab" aria-selected="false">PUBLIC</button>
        </div>

        <div class="cat-strip picker-cat-strip" id="combine-picker-cats" role="tablist" aria-label="Categories" hidden></div>

        <div class="picker-list" id="combine-picker-list" role="listbox" aria-label="Available Sounds"></div>
      </div>
    `;

    this.pickerSheet = this.pickerBackdropEl.querySelector('.picker-sheet');
    this.pickerLed = this.pickerBackdropEl.querySelector('#combine-picker-led');
    this.pickerTitle = this.pickerBackdropEl.querySelector('#combine-picker-title');
    this.pickerUploadBtn = this.pickerBackdropEl.querySelector('#combine-picker-upload');
    this.pickerCloseBtn = this.pickerBackdropEl.querySelector('#combine-picker-close');
    this.pickerTabBtns = Array.from(this.pickerBackdropEl.querySelectorAll('.picker-tab'));
    this.pickerCatsEl = this.pickerBackdropEl.querySelector('#combine-picker-cats');
    this.pickerListEl = this.pickerBackdropEl.querySelector('#combine-picker-list');
  }

  _bindEvents() {
    this.playBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.audition();
    });

    this.waveStage.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.renderedResult) {
        this.audition();
      } else {
        const emptyIdx = !this.state.layers[0].buffer ? 0 : 1;
        this.openPicker(emptyIdx);
      }
    });

    this.waveStage.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (this.renderedResult) this.audition();
      }
    });

    this.normBtn.addEventListener('click', () => {
      this.state.normalize = !this.state.normalize;
      this.normBtn.classList.toggle('is-active', this.state.normalize);
      this.normBtn.setAttribute('aria-pressed', String(this.state.normalize));
      this.rerenderPreview();
      if (this.renderedResult) this.audition();
    });

    this.openSaveBtn.addEventListener('click', () => this.openSaveModal());

    // Hidden shared file input for direct Upload on Layer A or Layer B
    this.fileInput.addEventListener('change', async () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      const targetIdx = this._uploadTargetLayerIdx ?? 0;
      await this._loadFileIntoLayer(targetIdx, file);
    });

    // Picker modal interactions
    this.pickerBackdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.pickerBackdropEl) {
        this.closePicker();
      }
    });
    this.pickerCloseBtn.addEventListener('click', () => this.closePicker());
    this.pickerUploadBtn.addEventListener('click', () => {
      const idx = this._pickerLayerIdx ?? 0;
      this.closePicker();
      this._triggerFileUpload(idx);
    });

    for (const btn of this.pickerTabBtns) {
      btn.addEventListener('click', () => {
        this._pickerTab = btn.dataset.tab;
        this._pickerCategory = 'All';
        this._renderPickerList();
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isPickerOpen) {
        this.closePicker();
      }
    });

    window.addEventListener('resize', () => {
      if (this._isVisible) this.drawAllWaveforms();
    });
  }

  _triggerFileUpload(layerIdx) {
    this._uploadTargetLayerIdx = layerIdx;
    this.fileInput.value = '';
    this.fileInput.click();
  }

  openPicker(layerIdx) {
    this._pickerLayerIdx = layerIdx;
    const isA = layerIdx === 0;
    this.pickerSheet.classList.toggle('is-layer-a', isA);
    this.pickerSheet.classList.toggle('is-layer-b', !isA);
    this.pickerTitle.textContent = `Layer ${isA ? 'A' : 'B'} Source`;
    this._renderPickerList();
    this.pickerBackdropEl.classList.add('is-open');
    this.pickerBackdropEl.setAttribute('aria-hidden', 'false');
  }

  closePicker() {
    this._stopPickerPreview();
    this._pickerLayerIdx = null;
    this.pickerBackdropEl.classList.remove('is-open');
    this.pickerBackdropEl.setAttribute('aria-hidden', 'true');
  }

  _stopPickerPreview() {
    if (this._pickerPreviewSource) {
      try {
        this._pickerPreviewSource.stop();
      } catch (_) {}
      this._pickerPreviewSource = null;
    }
  }

  _renderPickerList() {
    const pads = this.getPads() || [];
    const library = (this.getSoundLibrary() || []).map((entry) => ({
      ...entry,
      category: normalizeSoundCategory(entry.category, entry.name),
    }));

    const loadedPads = SEQ_PAD_ORDER.map((idx) => ({ idx, pad: pads[idx] })).filter(
      ({ pad }) => pad && pad.sourceType !== 'empty'
    );
    const privateSounds = library.filter(
      (e) => !(e.visibility === 'public' || e.sourceType === 'public')
    );
    const publicSounds = library.filter(
      (e) => e.visibility === 'public' || e.sourceType === 'public'
    );

    // Sync tab active states & counts
    const counts = {
      all: loadedPads.length + privateSounds.length + publicSounds.length,
      pads: loadedPads.length,
      private: privateSounds.length,
      public: publicSounds.length,
    };
    for (const btn of this.pickerTabBtns) {
      const tab = btn.dataset.tab;
      const active = tab === this._pickerTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      const baseLabel = tab.toUpperCase();
      btn.textContent = tab === 'all' ? baseLabel : `${baseLabel} (${counts[tab]})`;
    }

    // Category filter strip for library items when viewing private or public (or all if library > 0)
    const relevantLib =
      this._pickerTab === 'private'
        ? privateSounds
        : this._pickerTab === 'public'
          ? publicSounds
          : this._pickerTab === 'all'
            ? library
            : [];
    const presentCats = SOUND_CATEGORIES.filter((cat) =>
      relevantLib.some((e) => e.category === cat)
    );
    if (this._pickerCategory !== 'All' && !presentCats.includes(this._pickerCategory)) {
      this._pickerCategory = 'All';
    }

    const showCats = this._pickerTab !== 'pads' && presentCats.length > 1;
    this.pickerCatsEl.hidden = !showCats;
    this.pickerCatsEl.innerHTML = '';
    if (showCats) {
      for (const cat of ['All', ...presentCats]) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `cat-chip${this._pickerCategory === cat ? ' is-active' : ''}`;
        chip.setAttribute('role', 'tab');
        chip.setAttribute('aria-selected', String(this._pickerCategory === cat));
        chip.textContent = cat;
        chip.addEventListener('click', () => {
          this._pickerCategory = cat;
          this._renderPickerList();
        });
        this.pickerCatsEl.appendChild(chip);
      }
    }

    const filterByCat = (arr) =>
      this._pickerCategory === 'All'
        ? arr
        : arr.filter((e) => e.category === this._pickerCategory);

    this.pickerListEl.innerHTML = '';
    let renderedAny = false;

    const addGroupHeader = (title) => {
      const head = document.createElement('div');
      head.className = 'cat-group-label';
      head.textContent = title;
      this.pickerListEl.appendChild(head);
    };

    // 1. Loaded Pads section
    if ((this._pickerTab === 'all' && this._pickerCategory === 'All') || this._pickerTab === 'pads') {
      if (loadedPads.length > 0) {
        if (this._pickerTab === 'all') addGroupHeader('CURRENT PADS');
        for (const { idx, pad } of loadedPads) {
          renderedAny = true;
          this.pickerListEl.appendChild(this._createPadPickerRow(idx, pad));
        }
      } else if (this._pickerTab === 'pads') {
        const empty = document.createElement('div');
        empty.className = 'sound-empty-msg';
        empty.textContent = 'No sounds currently loaded on pads — try Private, Public, or Upload.';
        this.pickerListEl.appendChild(empty);
        renderedAny = true;
      }
    }

    // 2. Private Sounds section
    if (this._pickerTab === 'all' || this._pickerTab === 'private') {
      const items = filterByCat(privateSounds);
      if (items.length > 0) {
        if (this._pickerTab === 'all') addGroupHeader('PRIVATE SOUNDS');
        for (const entry of items) {
          renderedAny = true;
          this.pickerListEl.appendChild(this._createLibraryPickerRow(entry, false));
        }
      } else if (this._pickerTab === 'private') {
        const empty = document.createElement('div');
        empty.className = 'sound-empty-msg';
        empty.textContent = 'No private sounds saved yet — save from Synth, Pad Editor, or Upload a file.';
        this.pickerListEl.appendChild(empty);
        renderedAny = true;
      }
    }

    // 3. Public Sounds section
    if (this._pickerTab === 'all' || this._pickerTab === 'public') {
      const items = filterByCat(publicSounds);
      if (items.length > 0) {
        if (this._pickerTab === 'all') addGroupHeader('PUBLIC SOUNDS');
        for (const entry of items) {
          renderedAny = true;
          this.pickerListEl.appendChild(this._createLibraryPickerRow(entry, true));
        }
      } else if (this._pickerTab === 'public') {
        const empty = document.createElement('div');
        empty.className = 'sound-empty-msg';
        empty.textContent = 'No public sounds synced yet.';
        this.pickerListEl.appendChild(empty);
        renderedAny = true;
      }
    }

    if (!renderedAny) {
      const empty = document.createElement('div');
      empty.className = 'sound-empty-msg';
      empty.textContent = 'No sounds found — tap UPLOAD to load any audio file from your device.';
      this.pickerListEl.appendChild(empty);
    }
  }

  _createPadPickerRow(padIdx, pad) {
    const displayNum = String(PAD_DISPLAY_NUMBERS[padIdx] ?? padIdx + 1).padStart(2, '0');
    const colorSpec = PAD_COLORS.find((c) => c.id === pad.color) || PAD_COLORS[0];
    const isPub = isPadPublic(pad);
    const key = `pad:${padIdx}`;
    const isLoading = this._loadingItemKey === key;

    const row = document.createElement('div');
    row.className = `picker-item${isLoading ? ' is-loading' : ''}`;
    row.setAttribute('role', 'option');

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'picker-preview-btn';
    playBtn.setAttribute('aria-label', `Preview Pad ${displayNum} ${pad.name}`);
    playBtn.innerHTML = ICONS.play;
    playBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await this._previewPadInPicker(padIdx, pad);
    });

    const padBadge = document.createElement('span');
    padBadge.className = 'picker-pad-badge';
    padBadge.style.setProperty('--pad-led', `var(${colorSpec.cssVar})`);
    padBadge.innerHTML = `<i class="picker-pad-dot" aria-hidden="true"></i><span>${displayNum}</span>`;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'picker-item-name';
    nameSpan.textContent = pad.name || `PAD ${displayNum}`;

    row.appendChild(playBtn);
    row.appendChild(padBadge);
    row.appendChild(nameSpan);

    if (isPub) {
      const cloudSpan = document.createElement('span');
      cloudSpan.className = 'picker-public-cloud';
      cloudSpan.setAttribute('aria-hidden', 'true');
      cloudSpan.innerHTML = ICONS.publicCloud;
      row.appendChild(cloudSpan);
    }

    const tag = document.createElement('span');
    tag.className = `vis-tag ${isPub ? 'is-public' : 'is-private'}`;
    tag.textContent = isPub ? 'PUBLIC' : 'PAD';
    row.appendChild(tag);

    row.addEventListener('click', async () => {
      if (this._loadingItemKey) return;
      const targetLayer = this._pickerLayerIdx;
      if (targetLayer === null) return;
      this._loadingItemKey = key;
      this._renderPickerList();
      try {
        await this._loadPadIntoLayer(targetLayer, padIdx, pad);
        this.closePicker();
      } finally {
        this._loadingItemKey = null;
      }
    });

    return row;
  }

  _createLibraryPickerRow(entry, isPublic) {
    const key = `lib:${entry.id}`;
    const isLoading = this._loadingItemKey === key;

    const row = document.createElement('div');
    row.className = `picker-item${isLoading ? ' is-loading' : ''}`;
    row.setAttribute('role', 'option');

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'picker-preview-btn';
    playBtn.setAttribute('aria-label', `Preview ${entry.name}`);
    playBtn.innerHTML = isLoading ? ICONS.spinner : ICONS.play;
    playBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      playBtn.classList.add('is-busy');
      playBtn.innerHTML = ICONS.spinner;
      try {
        await this._previewLibraryEntryInPicker(entry);
      } finally {
        playBtn.classList.remove('is-busy');
        playBtn.innerHTML = ICONS.play;
      }
    });

    const nameSpan = document.createElement('span');
    nameSpan.className = 'picker-item-name';
    nameSpan.textContent = entry.name || 'SOUND';

    const catSpan = document.createElement('span');
    catSpan.className = 'picker-item-cat';
    catSpan.textContent = entry.category || '';

    row.appendChild(playBtn);
    row.appendChild(nameSpan);
    row.appendChild(catSpan);

    if (isPublic) {
      const cloudSpan = document.createElement('span');
      cloudSpan.className = 'picker-public-cloud';
      cloudSpan.setAttribute('aria-hidden', 'true');
      cloudSpan.innerHTML = ICONS.publicCloud;
      row.appendChild(cloudSpan);
    }

    const tag = document.createElement('span');
    tag.className = `vis-tag ${isPublic ? 'is-public' : 'is-private'}`;
    tag.textContent = isPublic ? 'PUBLIC' : 'PRIVATE';
    row.appendChild(tag);

    row.addEventListener('click', async () => {
      if (this._loadingItemKey) return;
      const targetLayer = this._pickerLayerIdx;
      if (targetLayer === null) return;
      this._loadingItemKey = key;
      this._renderPickerList();
      try {
        await this._loadLibraryEntryIntoLayer(targetLayer, entry, isPublic);
        this.closePicker();
      } finally {
        this._loadingItemKey = null;
      }
    });

    return row;
  }

  async _previewPadInPicker(padIdx, pad) {
    await this.engine.unlock();
    const rawBuf = await this.resolvePadBuffer(padIdx);
    if (!rawBuf) return;
    this._stopPickerPreview();
    this.engine.triggerPad(pad, rawBuf, null, 1);
  }

  async _previewLibraryEntryInPicker(entry) {
    await this.engine.unlock();
    const rawBuf = await this.resolveLibraryBuffer(entry);
    if (!rawBuf) {
      this.onStatus('ERROR');
      return;
    }
    const baked = entry.params
      ? await bakePadToBuffer(this.engine, entry.params, rawBuf, this.getBpm())
      : rawBuf;
    this._playRawBuffer(baked, true);
  }

  _playRawBuffer(buf, isPicker = false) {
    if (!buf) return;
    const ctx = this.engine.ensureContext();
    if (isPicker) {
      this._stopPickerPreview();
    } else if (this._previewSource) {
      try {
        this._previewSource.stop();
      } catch (_) {}
      this._previewSource = null;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.engine.masterInput);
    src.start(ctx.currentTime);
    if (isPicker) {
      this._pickerPreviewSource = src;
      src.onended = () => {
        if (this._pickerPreviewSource === src) this._pickerPreviewSource = null;
      };
    } else {
      this._previewSource = src;
      src.onended = () => {
        if (this._previewSource === src) this._previewSource = null;
      };
    }
  }

  // =========================================================================
  // Loading Sounds into Layer A or Layer B
  // =========================================================================

  _assignBufferToLayer(layerIdx, { buffer, name, sourceKind, sourceBadge, isPublicSource }) {
    const prev = this.state.layers[layerIdx];
    const next = createDefaultLayer(prev.id, {
      enabled: true,
      name: (name || 'SAMPLE').trim().slice(0, MAX_SOUND_NAME_LEN).toUpperCase(),
      sourceKind,
      sourceBadge,
      isPublicSource: Boolean(isPublicSource),
      buffer,
    });
    this.state.layers[layerIdx] = next;

    if (!this.state.customNameLocked) {
      this.state.patchName = suggestCombinedName(this.state.layers[0], this.state.layers[1]);
    }

    this._syncUI();
    this.rerenderPreview();
    this.drawLayerWaveform(layerIdx);
    this.audition();
  }

  _clearLayer(layerIdx) {
    const id = layerIdx === 0 ? 'A' : 'B';
    this.state.layers[layerIdx] = createDefaultLayer(id);
    if (!this.state.customNameLocked) {
      this.state.patchName = suggestCombinedName(this.state.layers[0], this.state.layers[1]);
    }
    this._syncUI();
    this.rerenderPreview();
    this.drawLayerWaveform(layerIdx);
  }

  async _loadFileIntoLayer(layerIdx, file) {
    try {
      await this.engine.unlock();
      const bytes = await file.arrayBuffer();
      const decoded = await this.engine.decodeAudioData(bytes);
      const cleanName =
        file.name
          .replace(/\.[^/.]+$/, '')
          .replace(/[_-]+/g, ' ')
          .trim()
          .slice(0, MAX_SOUND_NAME_LEN)
          .toUpperCase() || 'UPLOAD';

      this._assignBufferToLayer(layerIdx, {
        buffer: decoded,
        name: cleanName,
        sourceKind: 'file',
        sourceBadge: 'FILE',
        isPublicSource: false,
      });
      this.onStatus('LOADED');
    } catch (_) {
      this.onStatus('ERROR');
    }
  }

  async _loadPadIntoLayer(layerIdx, padIdx, pad) {
    try {
      await this.engine.unlock();
      const rawBuf = await this.resolvePadBuffer(padIdx);
      if (!rawBuf) {
        this.onStatus('ERROR');
        return;
      }
      const baked = await bakePadToBuffer(this.engine, pad, rawBuf, this.getBpm());
      const displayNum = String(PAD_DISPLAY_NUMBERS[padIdx] ?? padIdx + 1).padStart(2, '0');
      this._assignBufferToLayer(layerIdx, {
        buffer: baked || rawBuf,
        name: pad.name || `PAD ${displayNum}`,
        sourceKind: 'pad',
        sourceBadge: `PAD ${displayNum}`,
        isPublicSource: isPadPublic(pad),
      });
    } catch (_) {
      this.onStatus('ERROR');
    }
  }

  async _loadLibraryEntryIntoLayer(layerIdx, entry, isPublic) {
    try {
      await this.engine.unlock();
      const rawBuf = await this.resolveLibraryBuffer(entry);
      if (!rawBuf) {
        this.onStatus('ERROR');
        return;
      }
      const baked = entry.params
        ? await bakePadToBuffer(this.engine, entry.params, rawBuf, this.getBpm())
        : rawBuf;
      this._assignBufferToLayer(layerIdx, {
        buffer: baked || rawBuf,
        name: entry.name || entry.shortLabel || 'SOUND',
        sourceKind: isPublic ? 'public' : 'private',
        sourceBadge: isPublic ? 'PUBLIC' : 'PRIVATE',
        isPublicSource: isPublic,
      });
    } catch (_) {
      this.onStatus('ERROR');
    }
  }

  // =========================================================================
  // Save Workflow (Exact same Save Sheet as Drum Synth)
  // =========================================================================

  openSaveModal() {
    if (!this.saveModal) return;
    const res = this.ensureRenderedResult();
    if (!res || !res.buffer) return;
    const defaultName =
      (this.state.patchName || '').trim() ||
      suggestCombinedName(this.state.layers[0], this.state.layers[1]);
    this.saveModal.open({
      getBuffer: () => this.ensureRenderedResult()?.buffer || null,
      defaultName,
      fallbackName: 'LAYER DRUM',
      onNameChange: (upper) => {
        this.state.patchName = upper;
        this.state.customNameLocked = Boolean(upper.trim());
      },
    });
  }

  closeSaveModal() {
    this.saveModal?.close();
  }

  // =========================================================================
  // Rendering, Preview Audition & Oscilloscopes
  // =========================================================================

  setVisible(visible) {
    this._isVisible = Boolean(visible);
    if (visible) {
      if (this._renderDirty) {
        this.rerenderPreview();
      }
      window.requestAnimationFrame(() => {
        if (this._isVisible) this.drawAllWaveforms();
      });
    } else {
      if (this.isPickerOpen) this.closePicker();
      if (this._previewRafId !== null) {
        window.cancelAnimationFrame(this._previewRafId);
        this._previewRafId = null;
      }
      if (this._playheadRafId !== null) {
        window.cancelAnimationFrame(this._playheadRafId);
        this._playheadRafId = null;
        this._playheadProgress = null;
      }
    }
  }

  scheduleRerenderPreview() {
    this._renderDirty = true;
    if (this._previewRafId !== null) return;
    this._previewRafId = window.requestAnimationFrame(() => {
      this._previewRafId = null;
      if (!this._renderDirty) return;
      this.rerenderPreview();
    });
  }

  ensureRenderedResult() {
    const ctx = this.engine.ensureContext();
    if (!this.renderedResult || this._renderDirty) {
      if (this._previewRafId !== null) {
        window.cancelAnimationFrame(this._previewRafId);
        this._previewRafId = null;
      }
      this.renderedResult = renderCombinedSample(ctx, this.state);
      this._renderDirty = false;
      this._syncMasterActions();
      if (this._isVisible) {
        this.drawCombinedWaveform();
      }
    }
    return this.renderedResult;
  }

  rerenderPreview() {
    if (this._previewRafId !== null) {
      window.cancelAnimationFrame(this._previewRafId);
      this._previewRafId = null;
    }
    const ctx = this.engine.ensureContext();
    this.renderedResult = renderCombinedSample(ctx, this.state);
    this._renderDirty = false;
    this._syncMasterActions();
    if (this._isVisible) {
      this.drawCombinedWaveform();
    }
  }

  async audition() {
    await this.engine.unlock();
    const res = this.ensureRenderedResult();
    if (!res || !res.buffer) return;

    this._playRawBuffer(res.buffer, false);

    if (this._playheadRafId !== null) {
      window.cancelAnimationFrame(this._playheadRafId);
      this._playheadRafId = null;
    }
    const startMs = performance.now();
    const durMs = Math.max(80, res.buffer.duration * 1000);
    const animateSweep = (now) => {
      if (!this._isVisible) {
        this._playheadProgress = null;
        this._playheadRafId = null;
        return;
      }
      const p = (now - startMs) / durMs;
      if (p >= 1) {
        this._playheadProgress = null;
        this._playheadRafId = null;
        this.drawCombinedWaveform();
        return;
      }
      this._playheadProgress = p;
      this.drawCombinedWaveform();
      this._playheadRafId = window.requestAnimationFrame(animateSweep);
    };
    this._playheadRafId = window.requestAnimationFrame(animateSweep);

    this.playBtn.classList.add('is-hit');
    window.setTimeout(() => this.playBtn.classList.remove('is-hit'), 130);
  }

  async auditionLayer(layerIdx) {
    const layer = this.state.layers[layerIdx];
    if (!layer || !layer.buffer) return;
    await this.engine.unlock();
    const soloRes = renderCombinedSample(this.engine.ensureContext(), this.state, {
      soloLayerIdx: layerIdx,
    });
    if (!soloRes || !soloRes.buffer) return;
    this._playRawBuffer(soloRes.buffer, false);

    const ui = this._layerRefs[layerIdx];
    if (ui?.soloBtn) {
      ui.soloBtn.classList.add('is-hit');
      window.setTimeout(() => ui.soloBtn.classList.remove('is-hit'), 130);
    }
  }

  _syncMasterActions() {
    const hasAudio = Boolean(this.renderedResult && this.renderedResult.buffer);
    this.playBtn.disabled = !hasAudio;
    this.openSaveBtn.disabled = !hasAudio;
    this.waveEmpty.classList.toggle('is-hidden', hasAudio);
  }

  _syncUI() {
    updateKnobVisual(this._blendRef, this.state.blend);
    updateKnobVisual(this._driveRef, this.state.drive);
    this.normBtn.classList.toggle('is-active', this.state.normalize);
    this.normBtn.setAttribute('aria-pressed', String(this.state.normalize));
    for (let i = 0; i < 2; i++) {
      this._syncLayerCard(i);
    }
    this._syncMasterActions();
  }

  _syncLayerCard(layerIdx) {
    const layer = this.state.layers[layerIdx];
    const ui = this._layerRefs[layerIdx];
    if (!layer || !ui) return;

    const hasBuf = Boolean(layer.buffer);
    ui.card.classList.toggle('is-loaded', hasBuf);
    ui.card.classList.toggle('is-muted', !layer.enabled);
    ui.powerBtn.classList.toggle('is-on', layer.enabled && hasBuf);
    ui.powerBtn.setAttribute('aria-pressed', String(layer.enabled));

    ui.sourceCloud.classList.toggle('is-visible', hasBuf && layer.isPublicSource);
    ui.sourceName.textContent = hasBuf ? layer.name || 'SAMPLE' : 'Select sound';
    ui.sourceBtn.classList.toggle('is-empty', !hasBuf);
    ui.sourceBadge.textContent = hasBuf ? layer.sourceBadge || '' : '';
    ui.sourceBadge.classList.toggle('is-visible', Boolean(hasBuf && layer.sourceBadge));
    ui.sourceBadge.classList.toggle('is-public', Boolean(hasBuf && layer.isPublicSource));

    ui.soloBtn.disabled = !hasBuf;
    ui.clearBtn.disabled = !hasBuf;
    ui.resetBtn.disabled = !hasBuf;
    ui.revBtn.disabled = !hasBuf;
    ui.phaseBtn.disabled = !hasBuf;
    ui.revBtn.classList.toggle('is-active', hasBuf && Boolean(layer.reverse));
    ui.revBtn.setAttribute('aria-pressed', String(hasBuf && Boolean(layer.reverse)));
    ui.phaseBtn.classList.toggle('is-active', hasBuf && Boolean(layer.invertPhase));
    ui.phaseBtn.setAttribute('aria-pressed', String(hasBuf && Boolean(layer.invertPhase)));
    ui.waveEmpty.classList.toggle('is-hidden', hasBuf);

    for (const [key, ref] of ui.knobMap.entries()) {
      updateKnobVisual(ref, layer[key] ?? ref.spec.defaultVal);
    }

    this._updateLayerBadges(layerIdx);
  }

  _updateLayerBadges(layerIdx) {
    const layer = this.state.layers[layerIdx];
    const ui = this._layerRefs[layerIdx];
    if (!layer || !ui) return;

    if (!layer.buffer) {
      ui.delayPill.classList.remove('is-visible');
      ui.delayPill.textContent = '';
      ui.waveMeta.textContent = '';
      return;
    }

    const delayMs = Math.round((layer.delay || 0) * 1000);
    if (delayMs > 0) {
      ui.delayPill.textContent = `+${delayMs}ms`;
      ui.delayPill.classList.add('is-visible');
    } else {
      ui.delayPill.classList.remove('is-visible');
      ui.delayPill.textContent = '';
    }

    const rate = Math.pow(2, (layer.tune || 0) / 12);
    const durMs = Math.round(
      (((layer.trimEnd ?? 1) - (layer.trimStart || 0)) * layer.buffer.duration * 1000) / rate
    );
    ui.waveMeta.textContent = durMs >= 1000 ? `${(durMs / 1000).toFixed(2)}s` : `${durMs}ms`;
  }

  invalidateTheme() {
    this._themeCache = null;
  }

  _getThemeColors() {
    const theme = document.documentElement.dataset.theme || 'dark';
    if (this._themeCache && this._themeCache.theme === theme) {
      return this._themeCache;
    }
    const styles = getComputedStyle(document.documentElement);
    this._themeCache = {
      theme,
      gridCol: styles.getPropertyValue('--canvas-grid').trim(),
      waveCol: styles.getPropertyValue('--canvas-wave').trim(),
      waveActiveCol: styles.getPropertyValue('--canvas-wave-active').trim(),
      maskCol: styles.getPropertyValue('--canvas-trim-mask').trim(),
      accentCol: styles.getPropertyValue('--accent').trim(),
      layerACol: styles.getPropertyValue('--led-amber').trim(),
      layerBCol: styles.getPropertyValue('--led-steel').trim(),
    };
    return this._themeCache;
  }

  _getPeaks(buffer, buckets) {
    let cache = this._peaksCache.get(buffer);
    if (cache && cache.buckets === buckets) return cache.peaks;

    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
    const len = ch0.length;
    const step = Math.max(1, Math.floor(len / buckets));
    const peaks = new Float32Array(buckets);

    for (let b = 0; b < buckets; b++) {
      const start = Math.floor((b / buckets) * len);
      const end = Math.min(len, start + step);
      let max = 0;
      for (let i = start; i < end; i++) {
        const v = Math.max(Math.abs(ch0[i]), Math.abs(ch1[i]));
        if (v > max) max = v;
      }
      peaks[b] = max;
    }

    this._peaksCache.set(buffer, { buckets, peaks });
    return peaks;
  }

  drawAllWaveforms() {
    this.drawCombinedWaveform();
    this.drawLayerWaveform(0);
    this.drawLayerWaveform(1);
  }

  drawCombinedWaveform() {
    const rect = this.waveStage.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.waveCanvas.width !== targetW || this.waveCanvas.height !== targetH) {
      this.waveCanvas.width = targetW;
      this.waveCanvas.height = targetH;
    }

    const ctx = this.waveCtx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const { gridCol, waveActiveCol, accentCol, layerACol, layerBCol } = this._getThemeColors();

    // Center axis hairline
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const res = this.renderedResult;
    const buf = res?.buffer;
    if (!buf) {
      this.waveMeta.textContent = '';
      ctx.restore();
      return;
    }

    const durMs = Math.round(buf.duration * 1000);
    this.waveMeta.textContent = durMs >= 1000 ? `${(durMs / 1000).toFixed(2)}s` : `${durMs}ms`;

    // Draw subtle dual-layer timing bars along the top/bottom rails so delay offset is immediately visible
    if (Array.isArray(res.layerSpans)) {
      for (const span of res.layerSpans) {
        const sx = span.startRatio * w;
        const sw = Math.max(3, (span.endRatio - span.startRatio) * w);
        const col = span.idx === 0 ? layerACol : layerBCol;
        const barY = span.idx === 0 ? 3 : h - 5.5;
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.78;
        ctx.fillRect(sx, barY, sw, 2.5);
      }
      ctx.globalAlpha = 1;
    }

    // Combined stereo waveform bars
    const buckets = Math.max(64, Math.min(220, Math.floor(w / 2.4)));
    const peaks = this._getPeaks(buf, buckets);
    const barW = w / buckets;
    const midY = h / 2;
    const maxAmp = h * 0.37;

    ctx.fillStyle = waveActiveCol;
    for (let b = 0; b < buckets; b++) {
      const amp = Math.max(1, peaks[b] * maxAmp);
      ctx.fillRect(b * barW + 0.4, midY - amp, Math.max(1.1, barW - 0.9), amp * 2);
    }

    // Transient live playhead sweep while auditioning
    if (this._playheadProgress !== null && this._playheadProgress !== undefined) {
      const px = this._playheadProgress * w;
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 2);
      ctx.lineTo(px, h - 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  drawLayerWaveform(layerIdx) {
    const layer = this.state.layers[layerIdx];
    const ui = this._layerRefs[layerIdx];
    if (!layer || !ui) return;

    const rect = ui.waveStage.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (ui.waveCanvas.width !== targetW || ui.waveCanvas.height !== targetH) {
      ui.waveCanvas.width = targetW;
      ui.waveCanvas.height = targetH;
    }

    const ctx = ui.waveCtx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const { gridCol, waveCol, waveActiveCol, maskCol, layerACol, layerBCol } =
      this._getThemeColors();
    const layerCol = layerIdx === 0 ? layerACol : layerBCol;

    // Center axis hairline
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const buf = layer.buffer;
    if (!buf) {
      ctx.restore();
      return;
    }

    const trimStart = layer.trimStart || 0;
    const trimEnd = layer.trimEnd ?? 1;
    const startX = trimStart * w;
    const endX = trimEnd * w;

    const buckets = Math.max(64, Math.min(200, Math.floor(w / 2.6)));
    const peaks = this._getPeaks(buf, buckets);
    const barW = w / buckets;
    const midY = h / 2;
    const maxAmp = h * 0.4;

    for (let i = 0; i < buckets; i++) {
      const srcIdx = layer.reverse ? buckets - 1 - i : i;
      const amp = Math.max(1.1, peaks[srcIdx] * maxAmp);
      const x = i * barW;
      const inTrim = x + barW * 0.5 >= startX && x + barW * 0.5 <= endX;
      ctx.fillStyle = inTrim ? waveActiveCol : waveCol;
      ctx.fillRect(x + 0.4, midY - amp, Math.max(1.1, barW - 0.9), amp * 2);
    }

    // Dimmed trim regions
    ctx.fillStyle = maskCol;
    if (startX > 0) ctx.fillRect(0, 0, startX, h);
    if (endX < w) ctx.fillRect(endX, 0, w - endX, h);

    // Live Attack/Decay Envelope Curve matching sample-combiner.js 1:1
    const rate = Math.pow(2, (layer.tune || 0) / 12);
    const playDur = Math.max(0.012, ((trimEnd - trimStart) * buf.duration) / rate);
    const spanW = Math.max(2, endX - startX);
    const topY = 9;
    const botY = h - 7;

    const env = computeEnvelopeParams(playDur, layer.attack || 0, 0, layer.decay ?? 1);
    const samples = 90;

    ctx.beginPath();
    ctx.moveTo(startX, botY);
    for (let s = 0; s <= samples; s++) {
      const frac = s / samples;
      const amp = evaluateEnvelopeAt(frac * playDur, env);
      const px = startX + frac * spanW;
      const py = botY - amp * (botY - topY);
      ctx.lineTo(px, py);
    }
    ctx.lineTo(endX, botY);

    ctx.strokeStyle = layerCol;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.closePath();
    ctx.fillStyle = layerCol;
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.globalAlpha = 1;

    // Trim Start / End Handles
    const drawHandle = (hx, isStart) => {
      const clampedX = Math.max(1, Math.min(w - 1, hx));
      ctx.strokeStyle = layerCol;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(clampedX, 0);
      ctx.lineTo(clampedX, h);
      ctx.stroke();

      ctx.fillStyle = layerCol;
      ctx.beginPath();
      if (isStart) {
        ctx.moveTo(clampedX, 0);
        ctx.lineTo(clampedX + 9, 0);
        ctx.lineTo(clampedX, 9);
      } else {
        ctx.moveTo(clampedX, 0);
        ctx.lineTo(clampedX - 9, 0);
        ctx.lineTo(clampedX, 9);
      }
      ctx.closePath();
      ctx.fill();
    };

    drawHandle(startX, true);
    drawHandle(endX, false);

    ctx.restore();
  }
}
