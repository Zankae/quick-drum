/**
 * Quick Drum — Pad Edit Sheet
 * Opens on long-press of any pad.
 * Includes HiDPI interactive Waveform + Trim + Live Smooth Amplitude Envelope visualizer,
 * iPad Audio File Import, Customizable Sound Library popover, and 12 tactile rotary knobs.
 */

import { computeEnvelopeParams, evaluateEnvelopeAt } from '../audio/engine.js';
import {
  inferSoundCategory,
  MAX_SOUND_NAME_LEN,
  normalizeSoundCategory,
  PAD_COLORS,
  PAD_DISPLAY_NUMBERS,
  SOUND_CATEGORIES,
} from '../state/presets.js';
import { ICONS } from './icons.js';
import { describeArc, normToValue, updateKnobVisual, valueToNorm } from './knob-utils.js';

const KNOB_SPECS = [
  // Row 1: Amplitude Envelope, Pitch & Mix
  {
    key: 'attack',
    label: 'ATK',
    min: 0,
    max: 0.5,
    defaultVal: 0,
    curve: 'exp',
    format: (v) => (v < 0.001 ? '0ms' : `${Math.round(v * 1000)}ms`),
  },
  {
    key: 'hold',
    label: 'HOLD',
    min: 0,
    max: 0.6,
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
    format: (v) => (Math.abs(v) < 0.03 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`),
  },
  {
    key: 'gain',
    label: 'GAIN',
    min: -24,
    max: 6,
    defaultVal: 0,
    bipolar: false,
    format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`,
  },
  // Row 2: Tone & Creative FX
  {
    key: 'filter',
    label: 'FILT',
    min: -1,
    max: 1,
    defaultVal: 0,
    bipolar: true,
    format: (v) => (Math.abs(v) < 0.03 ? 'OFF' : v < 0 ? `LP ${Math.round((1 + v) * 100)}` : `HP ${Math.round(v * 100)}`),
  },
  {
    key: 'resonance',
    label: 'RES',
    min: 0,
    max: 1,
    defaultVal: 0,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'drive',
    label: 'DRIVE',
    min: 0,
    max: 1,
    defaultVal: 0,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'crush',
    label: 'CRUSH',
    min: 0,
    max: 1,
    defaultVal: 0,
    format: (v) => (v < 0.02 ? 'OFF' : `${Math.round(12 - v * 8.5)}b`),
  },
  {
    key: 'reverb',
    label: 'VERB',
    min: 0,
    max: 1,
    defaultVal: 0,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'echo',
    label: 'ECHO',
    min: 0,
    max: 1,
    defaultVal: 0,
    format: (v) => `${Math.round(v * 100)}%`,
  },
];

const WAVEFORM_KNOB_KEYS = new Set(['attack', 'hold', 'decay', 'tune']);

export class PadEditor {
  constructor({
    backdropEl,
    getPad,
    getPadBuffer,
    getSoundLibrary,
    isSyncConnected,
    onUpdatePad,
    onAuditionPad,
    onImportFile,
    onSelectLibrarySound,
    onAddPadToLibrary,
    onPublishLibrarySound,
    onRemoveLibrarySound,
    onClearPad,
  }) {
    this.backdropEl = backdropEl;
    this.getPad = getPad;
    this.getPadBuffer = getPadBuffer;
    this.getSoundLibrary = getSoundLibrary;
    this.isSyncConnected = isSyncConnected || (() => false);
    this.onUpdatePad = onUpdatePad;
    this.onAuditionPad = onAuditionPad;
    this.onImportFile = onImportFile;
    this.onSelectLibrarySound = onSelectLibrarySound;
    this.onAddPadToLibrary = onAddPadToLibrary;
    this.onPublishLibrarySound = onPublishLibrarySound;
    this.onRemoveLibrarySound = onRemoveLibrarySound;
    this.onClearPad = onClearPad;

    this.padIndex = null;
    this.isOpen = false;
    this._knobRefs = new Map();
    this._draggingHandle = null; // 'start' | 'end' | null
    this._peaksCache = new WeakMap();
    this._themeCache = null;
    this._pendingPublicDelete = null;
    this._publishingId = null;
    this._selectedSoundCategory = 'All';

    this._buildDOM();
    this._bindEvents();
  }

  _buildDOM() {
    this.backdropEl.innerHTML = `
      <div class="editor-sheet" role="dialog" aria-modal="true" aria-labelledby="editor-name-display">
        <div class="editor-header">
          <div class="editor-id-group">
            <span class="editor-pad-badge" id="editor-pad-badge" role="img" aria-label="Pad position">
              <span class="editor-pad-grid" aria-hidden="true">
                <span></span><span></span><span></span>
                <span></span><span></span><span></span>
                <span></span><span></span><span></span>
              </span>
            </span>
            <div class="editor-name-wrap" id="editor-name-wrap">
              <button
                type="button"
                class="editor-name-display-btn"
                id="editor-name-display-btn"
                aria-label="Rename pad"
              >
                <span class="editor-name-display" id="editor-name-display">EMPTY</span>
              </button>
              <input
                type="text"
                id="editor-name-input"
                class="editor-name-input"
                maxlength="${MAX_SOUND_NAME_LEN}"
                placeholder="EMPTY"
                autocomplete="off"
                autocorrect="off"
                spellcheck="false"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
              />
            </div>
            <span class="vis-tag is-hidden" id="editor-vis-tag"></span>
          </div>
          <div class="editor-header-actions">
            <button type="button" class="icon-btn" id="editor-audition-btn" aria-label="Preview">
              ${ICONS.play}
            </button>

            <div class="sound-menu-wrap" id="editor-sound-wrap">
              <button
                type="button"
                class="sound-trigger"
                id="editor-sound-trigger"
                aria-haspopup="listbox"
                aria-expanded="false"
              >
                <span class="sound-trigger-label" id="editor-sound-label">Sounds</span>
                <span class="sound-trigger-chevron" aria-hidden="true">${ICONS.chevronDown}</span>
              </button>

              <div class="sound-popover" id="editor-sound-popover" role="listbox" aria-label="Saved Sounds">
                <div class="cat-strip" id="editor-sound-cats" role="tablist" aria-label="Sound Categories"></div>
                <div class="sound-list" id="editor-sound-list"></div>
                <div class="sound-confirm-bar" id="editor-sound-confirm">
                  <span class="sound-confirm-text" id="editor-sound-confirm-text"></span>
                  <div class="sound-confirm-btns">
                    <button type="button" class="sound-confirm-btn" id="editor-sound-confirm-cancel">No</button>
                    <button type="button" class="sound-confirm-btn is-danger" id="editor-sound-confirm-ok">Delete</button>
                  </div>
                </div>
                <div class="preset-divider"></div>
                <div class="sound-save-cat-row">
                  <select class="cat-select" id="editor-sound-cat-select" aria-label="Sound Category">
                    ${SOUND_CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('')}
                  </select>
                  <button type="button" class="sound-action-btn is-save" id="editor-save-sound-btn">
                    ${ICONS.plus}
                    <span>Save Private</span>
                  </button>
                  <button type="button" class="sound-action-btn is-clear" id="editor-clear-pad-btn">
                    Clear
                  </button>
                </div>
              </div>
            </div>

            <button type="button" class="pill-btn is-primary" id="editor-import-btn">
              ${ICONS.upload}
              <span>LOAD</span>
            </button>
            <button type="button" class="icon-btn" id="editor-close-btn" aria-label="Close">
              ${ICONS.close}
            </button>
          </div>
        </div>

        <div class="editor-body">
          <div class="waveform-stage" id="waveform-stage">
            <canvas class="waveform-canvas" id="waveform-canvas"></canvas>
            <div class="waveform-empty" id="waveform-empty" role="button" tabindex="0" aria-label="Load audio sample">
              ${ICONS.plus}
            </div>
            <span class="waveform-meta" id="waveform-meta"></span>
          </div>

          <div class="knobs-grid" id="editor-knobs-grid"></div>

          <div class="editor-footer">
            <div class="editor-toggles">
              <button type="button" class="chip-toggle" id="editor-rev-btn">REV</button>
              <div class="choke-group" role="group" aria-label="Choke Group">
                <span class="choke-label">Choke Group</span>
                <button type="button" class="choke-opt" data-choke="">—</button>
                <button type="button" class="choke-opt" data-choke="A">A</button>
                <button type="button" class="choke-opt" data-choke="B">B</button>
              </div>
            </div>

            <div class="color-swatches" id="editor-swatches" role="radiogroup" aria-label="Pad Color">
              ${PAD_COLORS.map(
                (c) =>
                  `<button type="button" class="swatch-btn" data-color="${c.id}" style="--swatch: var(${c.cssVar})" aria-label="${c.id}"></button>`
              ).join('')}
            </div>
          </div>
        </div>

        <input
          type="file"
          id="editor-file-input"
          accept="audio/*,.wav,.mp3,.m4a,.aac,.aif,.aiff,.ogg,.flac"
          style="display:none"
        />
      </div>
    `;

    this.sheetEl = this.backdropEl.querySelector('.editor-sheet');
    this.badgeEl = this.backdropEl.querySelector('#editor-pad-badge');
    this.badgeCells = Array.from(this.badgeEl.querySelectorAll('.editor-pad-grid span'));
    this.nameWrap = this.backdropEl.querySelector('#editor-name-wrap');
    this.nameDisplayBtn = this.backdropEl.querySelector('#editor-name-display-btn');
    this.nameDisplay = this.backdropEl.querySelector('#editor-name-display');
    this.nameInput = this.backdropEl.querySelector('#editor-name-input');
    this.visTagEl = this.backdropEl.querySelector('#editor-vis-tag');
    this.auditionBtn = this.backdropEl.querySelector('#editor-audition-btn');

    this.soundWrap = this.backdropEl.querySelector('#editor-sound-wrap');
    this.soundTrigger = this.backdropEl.querySelector('#editor-sound-trigger');
    this.soundLabel = this.backdropEl.querySelector('#editor-sound-label');
    this.soundPopover = this.backdropEl.querySelector('#editor-sound-popover');
    this.soundCatsEl = this.backdropEl.querySelector('#editor-sound-cats');
    this.soundList = this.backdropEl.querySelector('#editor-sound-list');
    this.soundConfirmBar = this.backdropEl.querySelector('#editor-sound-confirm');
    this.soundConfirmText = this.backdropEl.querySelector('#editor-sound-confirm-text');
    this.soundConfirmCancel = this.backdropEl.querySelector('#editor-sound-confirm-cancel');
    this.soundConfirmOk = this.backdropEl.querySelector('#editor-sound-confirm-ok');
    this.soundCatSelect = this.backdropEl.querySelector('#editor-sound-cat-select');
    this.saveSoundBtn = this.backdropEl.querySelector('#editor-save-sound-btn');
    this.clearPadBtn = this.backdropEl.querySelector('#editor-clear-pad-btn');

    this.importBtn = this.backdropEl.querySelector('#editor-import-btn');
    this.closeBtn = this.backdropEl.querySelector('#editor-close-btn');
    this.fileInput = this.backdropEl.querySelector('#editor-file-input');

    this.waveStage = this.backdropEl.querySelector('#waveform-stage');
    this.waveCanvas = this.backdropEl.querySelector('#waveform-canvas');
    this.waveCtx = this.waveCanvas.getContext('2d');
    this.waveEmpty = this.backdropEl.querySelector('#waveform-empty');
    this.waveMeta = this.backdropEl.querySelector('#waveform-meta');

    this.knobsGrid = this.backdropEl.querySelector('#editor-knobs-grid');
    this.revBtn = this.backdropEl.querySelector('#editor-rev-btn');
    this.chokeBtns = Array.from(this.backdropEl.querySelectorAll('.choke-opt'));
    this.swatchBtns = Array.from(this.backdropEl.querySelectorAll('.swatch-btn'));

    this._buildKnobs();
  }

  _buildKnobs() {
    const bgPath = describeArc(27, 27, 23, -135, 135);
    this.knobsGrid.innerHTML = '';

    for (const spec of KNOB_SPECS) {
      const cell = document.createElement('div');
      cell.className = 'knob-cell';
      cell.innerHTML = `
        <div class="knob-dial" role="slider" tabindex="0" aria-label="${spec.label}" aria-valuemin="${spec.min}" aria-valuemax="${spec.max}">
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
      const arcVal = cell.querySelector('.knob-arc-val');
      const pointer = cell.querySelector('.knob-pointer');
      const readout = cell.querySelector('.knob-readout');

      this._knobRefs.set(spec.key, { spec, cell, dial, arcVal, pointer, readout });
      this._bindKnobDrag(spec, cell, dial);
      this.knobsGrid.appendChild(cell);
    }
  }

  _bindKnobDrag(spec, cell, dial) {
    let pointerId = null;
    let startY = 0;
    let startNorm = 0;
    let didMove = false;
    let lastTapTime = 0;

    // Bind on entire knob cell (matching Drum Synth & Sample Combiner) for effortless touch control
    cell.addEventListener('pointerdown', (e) => {
      if (this.padIndex === null) return;
      e.preventDefault();
      e.stopPropagation();
      this._closeSoundPopover();

      // Double-tap resets parameter cleanly to default
      const now = performance.now();
      if (now - lastTapTime < 280) {
        lastTapTime = 0;
        this._applyPadPatch({ [spec.key]: spec.defaultVal }, { knobKey: spec.key });
        this.onAuditionPad(this.padIndex);
        return;
      }
      lastTapTime = now;

      const pad = this.getPad(this.padIndex);
      if (!pad) return;
      pointerId = e.pointerId;
      startY = e.clientY;
      startNorm = valueToNorm(spec, pad[spec.key] ?? spec.defaultVal);
      didMove = false;
      try {
        cell.setPointerCapture(pointerId);
      } catch (_) {}
      dial.classList.add('is-dragging');
      cell.classList.add('is-dragging');
    });

    cell.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId || this.padIndex === null) return;
      e.preventDefault();
      const dy = startY - e.clientY;
      if (Math.abs(dy) > 2) didMove = true;
      const sensitivity = e.shiftKey ? 340 : 175;
      const nextNorm = Math.max(0, Math.min(1, startNorm + dy / sensitivity));
      const nextVal = normToValue(spec, nextNorm);
      const pad = this.getPad(this.padIndex);
      if (pad && pad[spec.key] === nextVal) return;
      didMove = true;
      this._applyPadPatch({ [spec.key]: nextVal }, { knobKey: spec.key });
    });

    const endDrag = (e) => {
      if (pointerId !== e.pointerId) return;
      pointerId = null;
      dial.classList.remove('is-dragging');
      cell.classList.remove('is-dragging');
      if (didMove && this.padIndex !== null) {
        this.onAuditionPad(this.padIndex);
      }
    };

    cell.addEventListener('pointerup', endDrag);
    cell.addEventListener('pointercancel', endDrag);

    // Keyboard fine adjust
    dial.addEventListener('keydown', (e) => {
      if (this.padIndex === null) return;
      const pad = this.getPad(this.padIndex);
      if (!pad) return;
      let delta = 0;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') delta = 0.04;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') delta = -0.04;
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        this._applyPadPatch({ [spec.key]: spec.defaultVal }, { knobKey: spec.key });
        this.onAuditionPad(this.padIndex);
        return;
      } else return;
      e.preventDefault();
      const cur = valueToNorm(spec, pad[spec.key] ?? spec.defaultVal);
      this._applyPadPatch({ [spec.key]: normToValue(spec, cur + delta) }, { knobKey: spec.key });
      this.onAuditionPad(this.padIndex);
    });
  }

  _bindEvents() {
    // Backdrop click closes editor
    this.backdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdropEl) {
        this.close();
      } else if (!this.soundWrap.contains(e.target)) {
        this._closeSoundPopover();
      }
    });

    this.closeBtn.addEventListener('click', () => this.close());

    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (e.key === 'Escape') {
        if (document.activeElement === this.nameInput) {
          this.nameInput.blur();
          return;
        }
        if (this.soundPopover.classList.contains('is-open')) {
          this._closeSoundPopover();
        } else {
          this.close();
        }
        return;
      }
      if (e.code === 'Space' && !e.repeat) {
        const tag = document.activeElement?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && this.padIndex !== null) {
          e.preventDefault();
          this.onAuditionPad(this.padIndex);
        }
      }
    });

    this.nameDisplayBtn.addEventListener('click', () => {
      this._closeSoundPopover();
      this._startEditingName();
    });

    this.nameInput.addEventListener('input', () => {
      if (this.padIndex === null) return;
      const nextName = this.nameInput.value.slice(0, MAX_SOUND_NAME_LEN).toUpperCase();
      this._syncNameDisplay(nextName);
      this._applyPadPatch({ name: nextName }, { redrawWave: false });
    });

    this.nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.nameInput.blur();
      }
    });

    this.nameInput.addEventListener('blur', () => {
      this._stopEditingName();
    });

    this.auditionBtn.addEventListener('click', () => {
      this._closeSoundPopover();
      if (this.padIndex !== null) this.onAuditionPad(this.padIndex);
    });

    // Customizable Sound Library Popover
    this.soundTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = !this.soundPopover.classList.contains('is-open');
      this.soundPopover.classList.toggle('is-open', open);
      this.soundTrigger.setAttribute('aria-expanded', String(open));
      if (open) {
        const pad = this.padIndex !== null ? this.getPad(this.padIndex) : null;
        if (pad && pad.sourceType !== 'empty') {
          this.soundCatSelect.value = inferSoundCategory(pad.name);
        }
        this._renderSoundMenu();
      }
    });

    this.saveSoundBtn.addEventListener('click', async () => {
      if (this.padIndex === null) return;
      await this.onAddPadToLibrary(this.padIndex, this.soundCatSelect.value);
      this._renderSoundMenu();
    });

    this.clearPadBtn.addEventListener('click', () => {
      if (this.padIndex === null) return;
      this.onClearPad(this.padIndex);
      this._closeSoundPopover();
      this.refresh();
    });

    this.importBtn.addEventListener('click', () => {
      this._closeSoundPopover();
      this.fileInput.value = '';
      this.fileInput.click();
    });

    this.waveEmpty.addEventListener('click', (e) => {
      e.stopPropagation();
      this._closeSoundPopover();
      this.fileInput.value = '';
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', async () => {
      if (this.padIndex === null || !this.fileInput.files || !this.fileInput.files[0]) return;
      const file = this.fileInput.files[0];
      await this.onImportFile(this.padIndex, file);
      this.refresh();
    });

    this.revBtn.addEventListener('click', () => {
      if (this.padIndex === null) return;
      const pad = this.getPad(this.padIndex);
      this._applyPadPatch({ reverse: !pad.reverse });
      this.onAuditionPad(this.padIndex);
    });

    for (const btn of this.chokeBtns) {
      btn.addEventListener('click', () => {
        if (this.padIndex === null) return;
        this._applyPadPatch({ choke: btn.dataset.choke }, { redrawWave: false });
      });
    }

    for (const btn of this.swatchBtns) {
      btn.addEventListener('click', () => {
        if (this.padIndex === null) return;
        this._applyPadPatch({ color: btn.dataset.color }, { redrawWave: false });
      });
    }

    // Waveform Trim Handles & Tap-to-Audition
    let wavePointerId = null;

    this.waveStage.addEventListener('pointerdown', (e) => {
      if (this.padIndex === null) return;
      this._closeSoundPopover();
      const pad = this.getPad(this.padIndex);
      const buf = this.getPadBuffer(this.padIndex);
      if (!pad || !buf) return;

      e.preventDefault();
      const rect = this.waveStage.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const startX = (pad.trimStart || 0) * rect.width;
      const endX = (pad.trimEnd ?? 1) * rect.width;
      const hitRadius = 26;

      if (Math.abs(x - startX) <= hitRadius && Math.abs(x - startX) <= Math.abs(x - endX)) {
        this._draggingHandle = 'start';
      } else if (Math.abs(x - endX) <= hitRadius) {
        this._draggingHandle = 'end';
      } else {
        // Tap anywhere else on waveform to audition!
        this._draggingHandle = null;
        this.onAuditionPad(this.padIndex);
        return;
      }

      wavePointerId = e.pointerId;
      try {
        this.waveStage.setPointerCapture(wavePointerId);
      } catch (_) {}
    });

    this.waveStage.addEventListener('pointermove', (e) => {
      if (wavePointerId !== e.pointerId || !this._draggingHandle || this.padIndex === null) return;
      e.preventDefault();
      const pad = this.getPad(this.padIndex);
      const rect = this.waveStage.getBoundingClientRect();
      const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));

      if (this._draggingHandle === 'start') {
        const clamped = Math.max(0, Math.min(norm, (pad.trimEnd ?? 1) - 0.02));
        if (clamped !== pad.trimStart) {
          this._applyPadPatch({ trimStart: clamped }, { trimOnly: true });
        }
      } else if (this._draggingHandle === 'end') {
        const clamped = Math.min(1, Math.max(norm, (pad.trimStart || 0) + 0.02));
        if (clamped !== pad.trimEnd) {
          this._applyPadPatch({ trimEnd: clamped }, { trimOnly: true });
        }
      }
    });

    const endWaveDrag = (e) => {
      if (wavePointerId !== e.pointerId) return;
      wavePointerId = null;
      if (this._draggingHandle && this.padIndex !== null) {
        this.onAuditionPad(this.padIndex);
      }
      this._draggingHandle = null;
    };

    this.waveStage.addEventListener('pointerup', endWaveDrag);
    this.waveStage.addEventListener('pointercancel', endWaveDrag);

    window.addEventListener('resize', () => {
      if (this.isOpen) this.drawWaveform();
    });

    this.soundConfirmCancel.addEventListener('click', (e) => {
      e.stopPropagation();
      this._clearPendingPublicDelete();
    });

    this.soundConfirmOk.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!this._pendingPublicDelete) return;
      const target = this._pendingPublicDelete;
      this.soundConfirmOk.disabled = true;
      try {
        await this.onRemoveLibrarySound(target);
      } finally {
        this.soundConfirmOk.disabled = false;
        this._clearPendingPublicDelete();
        this._renderSoundMenu();
      }
    });
  }

  _clearPendingPublicDelete() {
    this._pendingPublicDelete = null;
    this.soundConfirmBar.classList.remove('is-visible');
  }

  _closeSoundPopover() {
    this._clearPendingPublicDelete();
    this.soundPopover.classList.remove('is-open');
    this.soundTrigger.setAttribute('aria-expanded', 'false');
  }

  _isEntryMatchingPad(entry, pad) {
    if (!pad || pad.sourceType === 'empty') return false;
    if (
      (entry.sourceType === 'custom' || entry.sourceType === 'public') &&
      (pad.sourceType === 'custom' || pad.sourceType === 'public')
    ) {
      return Boolean(entry.sampleId && entry.sampleId === pad.sampleId);
    }
    return false;
  }

  _renderSoundMenu() {
    if (this.padIndex === null) return;
    const pad = this.getPad(this.padIndex);
    const library = this.getSoundLibrary().map((entry) => ({
      ...entry,
      category: normalizeSoundCategory(entry.category, entry.name),
    }));

    // Category filter pills (All + categories that contain sounds)
    const presentCats = SOUND_CATEGORIES.filter((cat) => library.some((e) => e.category === cat));
    if (this._selectedSoundCategory !== 'All' && !presentCats.includes(this._selectedSoundCategory)) {
      this._selectedSoundCategory = 'All';
    }

    this.soundCatsEl.innerHTML = '';
    const filterCats = ['All', ...presentCats];
    for (const cat of filterCats) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `cat-chip${this._selectedSoundCategory === cat ? ' is-active' : ''}`;
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-selected', String(this._selectedSoundCategory === cat));
      chip.textContent = cat;
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        this._selectedSoundCategory = cat;
        this._renderSoundMenu();
      });
      this.soundCatsEl.appendChild(chip);
    }

    this.soundList.innerHTML = '';

    if (library.length === 0) {
      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'sound-empty-msg';
      emptyMsg.textContent = 'No sounds yet — load a sample or craft one in Synth';
      this.soundList.appendChild(emptyMsg);
    } else {
      const groups =
        this._selectedSoundCategory === 'All'
          ? presentCats.map((cat) => ({
              cat,
              items: library.filter((e) => e.category === cat),
            }))
          : [
              {
                cat: this._selectedSoundCategory,
                items: library.filter((e) => e.category === this._selectedSoundCategory),
              },
            ];

      const showGroupHeaders = this._selectedSoundCategory === 'All';

      for (const group of groups) {
        if (!group.items.length) continue;

        if (showGroupHeaders) {
          const head = document.createElement('div');
          head.className = 'cat-group-label';
          head.textContent = group.cat;
          this.soundList.appendChild(head);
        }

        for (const entry of group.items) {
          const isActive = this._isEntryMatchingPad(entry, pad);
          const isPublic = entry.visibility === 'public' || entry.sourceType === 'public';
          const isPublishing = this._publishingId === entry.id;

          const row = document.createElement('div');
          row.className = `sound-item${isActive ? ' is-active' : ''}`;
          row.setAttribute('role', 'option');
          row.setAttribute('aria-selected', String(isActive));

          const nameSpan = document.createElement('span');
          nameSpan.className = 'sound-item-name';
          nameSpan.textContent = entry.name;
          row.appendChild(nameSpan);

          const tagSpan = document.createElement('span');
          tagSpan.className = `vis-tag ${isPublic ? 'is-public' : 'is-private'}`;
          tagSpan.textContent = isPublic ? 'PUBLIC' : 'PRIVATE';
          row.appendChild(tagSpan);

          row.addEventListener('click', async () => {
            if (this.padIndex === null) return;
            await this.onSelectLibrarySound(this.padIndex, entry);
            this._closeSoundPopover();
            this.refresh();
          });

          // 1-tap Publish action for private sounds
          if (!isPublic) {
            const pubBtn = document.createElement('button');
            pubBtn.type = 'button';
            pubBtn.className = `sound-item-publish${isPublishing ? ' is-busy' : ''}`;
            pubBtn.disabled = isPublishing;
            pubBtn.setAttribute('aria-label', `Publish ${entry.name} publicly`);
            pubBtn.title = 'Publish to shared library';
            pubBtn.innerHTML = isPublishing ? ICONS.spinner : ICONS.cloudUpload;
            pubBtn.addEventListener('click', async (e) => {
              e.stopPropagation();
              if (this._publishingId) return;
              this._publishingId = entry.id;
              this._renderSoundMenu();
              try {
                await this.onPublishLibrarySound(entry);
              } finally {
                this._publishingId = null;
                this.refresh();
              }
            });
            row.appendChild(pubBtn);
          }

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'sound-item-delete';
          delBtn.setAttribute('aria-label', `Remove ${entry.name}`);
          delBtn.innerHTML = ICONS.close;
          delBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (entry.origin === 'github' && this.isSyncConnected()) {
              this._pendingPublicDelete = entry;
              this.soundConfirmText.textContent = `Delete public "${entry.name}"?`;
              this.soundConfirmBar.classList.add('is-visible');
              return;
            }
            await this.onRemoveLibrarySound(entry);
            this._renderSoundMenu();
          });
          row.appendChild(delBtn);

          this.soundList.appendChild(row);
        }
      }
    }

    this._syncSoundMenuSummary(pad, library);
  }

  _syncSoundMenuSummary(pad, library = null) {
    const lib = library || this.getSoundLibrary();
    const matched = lib.find((e) => this._isEntryMatchingPad(e, pad));
    this.soundLabel.textContent = matched ? matched.name : 'Sounds';

    const padHasSound = pad && pad.sourceType !== 'empty';
    const alreadySavedExact =
      padHasSound &&
      lib.some(
        (e) =>
          this._isEntryMatchingPad(e, pad) &&
          e.name.trim().toLowerCase() === (pad.name || '').trim().toLowerCase()
      );

    this.saveSoundBtn.disabled = !padHasSound || alreadySavedExact;
    this.soundCatSelect.disabled = !padHasSound || alreadySavedExact;
    this.clearPadBtn.disabled = !padHasSound;
  }

  _updateWaveMeta(pad, buf) {
    if (buf && pad) {
      const rate = Math.pow(2, (pad.tune || 0) / 12);
      const durMs = Math.round((((pad.trimEnd ?? 1) - (pad.trimStart || 0)) * buf.duration * 1000) / rate);
      this.waveMeta.textContent = durMs >= 1000 ? `${(durMs / 1000).toFixed(2)}s` : `${durMs}ms`;
    } else {
      this.waveMeta.textContent = '';
    }
  }

  _applyPadPatch(patch, { knobKey = null, trimOnly = false, redrawWave = true, rebuildSoundMenu = false } = {}) {
    if (this.padIndex === null) return;
    this.onUpdatePad(this.padIndex, patch);

    if (knobKey) {
      const ref = this._knobRefs.get(knobKey);
      if (ref) {
        const val = patch[knobKey] ?? ref.spec.defaultVal;
        updateKnobVisual(ref, val);
      }
      if (knobKey === 'tune') {
        const pad = this.getPad(this.padIndex);
        const buf = this.getPadBuffer(this.padIndex);
        this._updateWaveMeta(pad, buf);
      }
      if (redrawWave && WAVEFORM_KNOB_KEYS.has(knobKey)) {
        this.drawWaveform();
      }
      return;
    }

    if (trimOnly) {
      const pad = this.getPad(this.padIndex);
      const buf = this.getPadBuffer(this.padIndex);
      this._updateWaveMeta(pad, buf);
      if (redrawWave) {
        this.drawWaveform();
      }
      return;
    }

    this.refresh({ redrawWave, rebuildSoundMenu });
  }

  _syncNameDisplay(rawName) {
    const clean = (rawName || '').trim();
    const isEmpty = clean.length === 0;
    this.nameWrap.classList.toggle('is-empty', isEmpty);
    this.nameDisplay.textContent = isEmpty ? 'EMPTY' : clean;
  }

  _startEditingName() {
    if (this.padIndex === null) return;
    this.nameWrap.classList.add('is-editing');
    this.nameInput.focus();
    try {
      const len = this.nameInput.value.length;
      this.nameInput.setSelectionRange(len, len);
    } catch (_) {}
  }

  _stopEditingName() {
    this.nameWrap.classList.remove('is-editing');
    const pad = this.padIndex !== null ? this.getPad(this.padIndex) : null;
    this._syncNameDisplay(pad ? pad.name : this.nameInput.value.toUpperCase());
  }

  open(padIndex) {
    this.padIndex = padIndex;
    this.isOpen = true;
    this._closeSoundPopover();
    this.nameWrap.classList.remove('is-editing');
    this.backdropEl.classList.add('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'false');
    this.refresh();
    window.requestAnimationFrame(() => this.drawWaveform());
  }

  close() {
    this.isOpen = false;
    this.padIndex = null;
    this._closeSoundPopover();
    if (document.activeElement === this.nameInput) {
      this.nameInput.blur();
    }
    this.nameWrap.classList.remove('is-editing');
    this.backdropEl.classList.remove('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'true');
  }

  refresh({ redrawWave = true, rebuildSoundMenu = false } = {}) {
    if (this.padIndex === null) return;
    const pad = this.getPad(this.padIndex);
    if (!pad) return;

    const num = PAD_DISPLAY_NUMBERS[this.padIndex] ?? this.padIndex + 1;
    const padLabel = `Pad ${String(num).padStart(2, '0')}`;
    this.badgeEl.setAttribute('aria-label', padLabel);
    this.badgeEl.title = padLabel;
    for (let i = 0; i < this.badgeCells.length; i++) {
      this.badgeCells[i].classList.toggle('is-current', i === this.padIndex);
    }

    if (document.activeElement !== this.nameInput) {
      this.nameInput.value = pad.name || '';
      this._syncNameDisplay(pad.name || '');
    }

    if (pad.sourceType === 'empty') {
      this.visTagEl.className = 'vis-tag is-hidden';
      this.visTagEl.textContent = '';
    } else {
      const isPub = pad.visibility === 'public' || pad.sourceType === 'public';
      this.visTagEl.className = `vis-tag ${isPub ? 'is-public' : 'is-private'}`;
      this.visTagEl.textContent = isPub ? 'PUBLIC' : 'PRIVATE';
    }

    if (rebuildSoundMenu || this.soundPopover.classList.contains('is-open')) {
      this._renderSoundMenu();
    } else {
      this._syncSoundMenuSummary(pad);
    }

    const buf = this.getPadBuffer(this.padIndex);
    this.auditionBtn.disabled = !buf;
    this.waveEmpty.classList.toggle('is-hidden', Boolean(buf));
    this._updateWaveMeta(pad, buf);

    // Update rotary knobs
    for (const [key, ref] of this._knobRefs.entries()) {
      const val = pad[key] ?? ref.spec.defaultVal;
      updateKnobVisual(ref, val);
    }

    // Utility toggles
    this.revBtn.classList.toggle('is-active', Boolean(pad.reverse));

    for (const btn of this.chokeBtns) {
      btn.classList.toggle('is-active', (pad.choke || '') === btn.dataset.choke);
    }

    for (const btn of this.swatchBtns) {
      btn.classList.toggle('is-active', (pad.color || 'amber') === btn.dataset.color);
    }

    if (redrawWave) {
      this.drawWaveform();
    }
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
      envCol: styles.getPropertyValue('--canvas-env').trim(),
      envFill: styles.getPropertyValue('--canvas-env-fill').trim(),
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

  drawWaveform() {
    if (this.padIndex === null) return;
    const pad = this.getPad(this.padIndex);
    const buf = this.getPadBuffer(this.padIndex);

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

    const { gridCol, waveCol, waveActiveCol, maskCol, envCol, envFill } = this._getThemeColors();

    // Center axis hairline
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (!buf || !pad) {
      ctx.restore();
      return;
    }

    const trimStart = pad.trimStart || 0;
    const trimEnd = pad.trimEnd ?? 1;
    const startX = trimStart * w;
    const endX = trimEnd * w;

    // Draw mirrored waveform bars
    const buckets = Math.max(80, Math.min(260, Math.floor(w / 2.6)));
    const peaks = this._getPeaks(buf, buckets);
    const barW = w / buckets;
    const midY = h / 2;
    const maxAmp = h * 0.41;

    for (let i = 0; i < buckets; i++) {
      const srcIdx = pad.reverse ? buckets - 1 - i : i;
      const amp = Math.max(1.2, peaks[srcIdx] * maxAmp);
      const x = i * barW;
      const inTrim = x + barW * 0.5 >= startX && x + barW * 0.5 <= endX;
      ctx.fillStyle = inTrim ? waveActiveCol : waveCol;
      ctx.fillRect(x + 0.5, midY - amp, Math.max(1.2, barW - 1.1), amp * 2);
    }

    // Dimmed regions outside trim brackets
    ctx.fillStyle = maskCol;
    if (startX > 0) ctx.fillRect(0, 0, startX, h);
    if (endX < w) ctx.fillRect(endX, 0, w - endX, h);

    // Live Smooth Amplitude Envelope Curve (1:1 match with Web Audio engine)
    const rate = Math.pow(2, (pad.tune || 0) / 12);
    const playDur = Math.max(0.012, ((trimEnd - trimStart) * buf.duration) / rate);
    const spanW = Math.max(2, endX - startX);
    const topY = 14;
    const botY = h - 10;

    const env = computeEnvelopeParams(playDur, pad.attack, pad.hold, pad.decay);
    const samples = 110;

    ctx.beginPath();
    ctx.moveTo(startX, botY);
    for (let s = 0; s <= samples; s++) {
      const frac = s / samples;
      const tSec = frac * playDur;
      const amp = evaluateEnvelopeAt(tSec, env);
      const px = startX + frac * spanW;
      const py = botY - amp * (botY - topY);
      ctx.lineTo(px, py);
    }
    ctx.lineTo(endX, botY);

    ctx.strokeStyle = envCol;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.closePath();
    ctx.fillStyle = envFill;
    ctx.fill();

    // Crisp Trim Start / End Handles
    const drawHandle = (hx, isStart) => {
      const clampedX = Math.max(1, Math.min(w - 1, hx));
      ctx.strokeStyle = envCol;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(clampedX, 0);
      ctx.lineTo(clampedX, h);
      ctx.stroke();

      ctx.fillStyle = envCol;
      ctx.beginPath();
      if (isStart) {
        ctx.moveTo(clampedX, 0);
        ctx.lineTo(clampedX + 11, 0);
        ctx.lineTo(clampedX, 11);
      } else {
        ctx.moveTo(clampedX, 0);
        ctx.lineTo(clampedX - 11, 0);
        ctx.lineTo(clampedX, 11);
      }
      ctx.closePath();
      ctx.fill();
    };

    drawHandle(startX, true);
    drawHandle(endX, false);

    ctx.restore();
  }
}
