/**
 * Quick Drum — Pad Edit Sheet
 * Opens on long-press of any pad.
 * Includes HiDPI interactive Waveform + Trim + Live Amplitude Envelope visualizer,
 * iPad Audio File Import, Built-in Sound Selector, and 12 tactile rotary hardware knobs.
 */

import { BUILTIN_SOUNDS } from '../audio/synth-drums.js';
import { PAD_COLORS, PAD_DISPLAY_NUMBERS } from '../state/presets.js';
import { ICONS } from './icons.js';

const KNOB_SPECS = [
  // Row 1: Amplitude Envelope, Pitch & Mix
  {
    key: 'attack',
    label: 'ATK',
    min: 0,
    max: 0.5,
    defaultVal: 0,
    curve: 'exp', // fine resolution near 0ms
    format: (v) => (v < 0.001 ? '0ms' : v < 0.1 ? `${Math.round(v * 1000)}ms` : `${(v * 1000).toFixed(0)}ms`),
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
    format: (v) => (v >= 0.992 ? 'FULL' : `${Math.round(v * 100)}%`),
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

function valueToNorm(spec, val) {
  const clamped = Math.max(spec.min, Math.min(spec.max, val));
  const lin = (clamped - spec.min) / (spec.max - spec.min);
  if (spec.curve === 'exp') {
    return Math.sqrt(Math.max(0, lin));
  }
  return lin;
}

function normToValue(spec, norm) {
  const n = Math.max(0, Math.min(1, norm));
  const curved = spec.curve === 'exp' ? n * n : n;
  let val = spec.min + curved * (spec.max - spec.min);
  if (spec.step) {
    val = Math.round(val / spec.step) * spec.step;
  }
  // Gentle center snap on bipolar controls
  if (spec.bipolar && Math.abs(val) < (spec.max - spec.min) * 0.025) {
    val = 0;
  }
  return Math.max(spec.min, Math.min(spec.max, val));
}

// SVG arc path math for rotary encoders (-135° to +135°)
function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx, cy, r, startAngle, endAngle) {
  if (Math.abs(endAngle - startAngle) < 0.5) return '';
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const sweep = endAngle > startAngle ? 1 : 0;
  const largeArc = Math.abs(endAngle - startAngle) > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export class PadEditor {
  constructor({
    backdropEl,
    getPad,
    getPadBuffer,
    onUpdatePad,
    onAuditionPad,
    onImportFile,
    onSelectBuiltin,
    onClearPad,
  }) {
    this.backdropEl = backdropEl;
    this.getPad = getPad;
    this.getPadBuffer = getPadBuffer;
    this.onUpdatePad = onUpdatePad;
    this.onAuditionPad = onAuditionPad;
    this.onImportFile = onImportFile;
    this.onSelectBuiltin = onSelectBuiltin;
    this.onClearPad = onClearPad;

    this.padIndex = null;
    this.isOpen = false;
    this._knobRefs = new Map();
    this._draggingHandle = null; // 'start' | 'end' | null
    this._peaksCache = new WeakMap();

    this._buildDOM();
    this._bindEvents();
  }

  _buildDOM() {
    this.backdropEl.innerHTML = `
      <div class="editor-sheet" role="dialog" aria-modal="true" aria-labelledby="editor-name-input">
        <div class="editor-header">
          <div class="editor-id-group">
            <span class="editor-pad-badge" id="editor-pad-badge">01</span>
            <input
              type="text"
              id="editor-name-input"
              class="editor-name-input"
              maxlength="14"
              placeholder="EMPTY"
              autocomplete="off"
              spellcheck="false"
            />
          </div>
          <div class="editor-header-actions">
            <button type="button" class="icon-btn" id="editor-audition-btn" aria-label="Preview">
              ${ICONS.play}
            </button>
            <div class="sound-select-wrap">
              <select class="sound-select" id="editor-sound-select" aria-label="Built-in Sound">
                <option value="">KIT</option>
                ${BUILTIN_SOUNDS.map((s) => `<option value="${s.id}">${s.label}</option>`).join('')}
                <option value="__clear__">CLEAR</option>
              </select>
              ${ICONS.chevronDown}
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
              <button type="button" class="chip-toggle" id="editor-gate-btn">GATE</button>
              <div class="choke-group" role="group" aria-label="Choke Group">
                <span class="choke-label">CHK</span>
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
    this.nameInput = this.backdropEl.querySelector('#editor-name-input');
    this.auditionBtn = this.backdropEl.querySelector('#editor-audition-btn');
    this.soundSelect = this.backdropEl.querySelector('#editor-sound-select');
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
    this.gateBtn = this.backdropEl.querySelector('#editor-gate-btn');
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
    let lastTapTime = 0;

    dial.addEventListener('pointerdown', (e) => {
      if (this.padIndex === null) return;
      e.preventDefault();
      e.stopPropagation();

      // Double-tap resets parameter cleanly to default
      const now = performance.now();
      if (now - lastTapTime < 280) {
        lastTapTime = 0;
        this._applyPadPatch({ [spec.key]: spec.defaultVal });
        this.onAuditionPad(this.padIndex);
        return;
      }
      lastTapTime = now;

      const pad = this.getPad(this.padIndex);
      if (!pad) return;
      pointerId = e.pointerId;
      startY = e.clientY;
      startNorm = valueToNorm(spec, pad[spec.key] ?? spec.defaultVal);
      dial.setPointerCapture(pointerId);
      dial.classList.add('is-dragging');
      cell.classList.add('is-dragging');
    });

    dial.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId || this.padIndex === null) return;
      e.preventDefault();
      const dy = startY - e.clientY;
      const sensitivity = e.shiftKey ? 320 : 155;
      const nextNorm = Math.max(0, Math.min(1, startNorm + dy / sensitivity));
      const nextVal = normToValue(spec, nextNorm);
      this._applyPadPatch({ [spec.key]: nextVal });
    });

    const endDrag = (e) => {
      if (pointerId !== e.pointerId) return;
      pointerId = null;
      dial.classList.remove('is-dragging');
      cell.classList.remove('is-dragging');
    };

    dial.addEventListener('pointerup', endDrag);
    dial.addEventListener('pointercancel', endDrag);

    // Keyboard fine adjust
    dial.addEventListener('keydown', (e) => {
      if (this.padIndex === null) return;
      const pad = this.getPad(this.padIndex);
      if (!pad) return;
      let delta = 0;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') delta = 0.05;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') delta = -0.05;
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        this._applyPadPatch({ [spec.key]: spec.defaultVal });
        return;
      } else return;
      e.preventDefault();
      const cur = valueToNorm(spec, pad[spec.key] ?? spec.defaultVal);
      this._applyPadPatch({ [spec.key]: normToValue(spec, cur + delta) });
    });
  }

  _bindEvents() {
    // Backdrop click closes editor
    this.backdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdropEl) {
        this.close();
      }
    });

    this.closeBtn.addEventListener('click', () => this.close());

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        this.close();
      }
    });

    this.nameInput.addEventListener('input', () => {
      if (this.padIndex === null) return;
      this._applyPadPatch({ name: this.nameInput.value.toUpperCase() });
    });

    this.auditionBtn.addEventListener('click', () => {
      if (this.padIndex !== null) this.onAuditionPad(this.padIndex);
    });

    this.importBtn.addEventListener('click', () => {
      this.fileInput.value = '';
      this.fileInput.click();
    });

    this.waveEmpty.addEventListener('click', (e) => {
      e.stopPropagation();
      this.fileInput.value = '';
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', async () => {
      if (this.padIndex === null || !this.fileInput.files || !this.fileInput.files[0]) return;
      const file = this.fileInput.files[0];
      await this.onImportFile(this.padIndex, file);
      this.refresh();
    });

    this.soundSelect.addEventListener('change', () => {
      if (this.padIndex === null) return;
      const val = this.soundSelect.value;
      if (!val) return;
      if (val === '__clear__') {
        this.onClearPad(this.padIndex);
      } else {
        this.onSelectBuiltin(this.padIndex, val);
      }
      this.refresh();
    });

    this.revBtn.addEventListener('click', () => {
      if (this.padIndex === null) return;
      const pad = this.getPad(this.padIndex);
      this._applyPadPatch({ reverse: !pad.reverse });
      this.onAuditionPad(this.padIndex);
    });

    this.gateBtn.addEventListener('click', () => {
      if (this.padIndex === null) return;
      const pad = this.getPad(this.padIndex);
      this._applyPadPatch({ gate: !pad.gate });
    });

    for (const btn of this.chokeBtns) {
      btn.addEventListener('click', () => {
        if (this.padIndex === null) return;
        this._applyPadPatch({ choke: btn.dataset.choke });
      });
    }

    for (const btn of this.swatchBtns) {
      btn.addEventListener('click', () => {
        if (this.padIndex === null) return;
        this._applyPadPatch({ color: btn.dataset.color });
      });
    }

    // Waveform Trim Handles & Tap-to-Audition
    let wavePointerId = null;

    this.waveStage.addEventListener('pointerdown', (e) => {
      if (this.padIndex === null) return;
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
      this.waveStage.setPointerCapture(wavePointerId);
    });

    this.waveStage.addEventListener('pointermove', (e) => {
      if (wavePointerId !== e.pointerId || !this._draggingHandle || this.padIndex === null) return;
      e.preventDefault();
      const pad = this.getPad(this.padIndex);
      const rect = this.waveStage.getBoundingClientRect();
      const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));

      if (this._draggingHandle === 'start') {
        const clamped = Math.min(norm, (pad.trimEnd ?? 1) - 0.02);
        this._applyPadPatch({ trimStart: Math.max(0, clamped) });
      } else if (this._draggingHandle === 'end') {
        const clamped = Math.max(norm, (pad.trimStart || 0) + 0.02);
        this._applyPadPatch({ trimEnd: Math.min(1, clamped) });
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
  }

  _applyPadPatch(patch) {
    if (this.padIndex === null) return;
    this.onUpdatePad(this.padIndex, patch);
    this.refresh();
  }

  open(padIndex) {
    this.padIndex = padIndex;
    this.isOpen = true;
    this.backdropEl.classList.add('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'false');
    this.refresh();
    // Ensure waveform canvas measures accurately once visible
    window.requestAnimationFrame(() => this.drawWaveform());
  }

  close() {
    this.isOpen = false;
    this.padIndex = null;
    this.backdropEl.classList.remove('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'true');
  }

  refresh() {
    if (this.padIndex === null) return;
    const pad = this.getPad(this.padIndex);
    if (!pad) return;

    const num = PAD_DISPLAY_NUMBERS[this.padIndex] ?? this.padIndex + 1;
    this.badgeEl.textContent = String(num).padStart(2, '0');

    if (document.activeElement !== this.nameInput) {
      this.nameInput.value = pad.name || '';
    }

    this.soundSelect.value = pad.sourceType === 'builtin' && pad.builtinId ? pad.builtinId : '';

    const buf = this.getPadBuffer(this.padIndex);
    this.auditionBtn.disabled = !buf;
    this.waveEmpty.classList.toggle('is-hidden', Boolean(buf));
    if (buf) {
      const rate = Math.pow(2, (pad.tune || 0) / 12);
      const durMs = Math.round(((pad.trimEnd - pad.trimStart) * buf.duration * 1000) / rate);
      this.waveMeta.textContent = durMs >= 1000 ? `${(durMs / 1000).toFixed(2)}s` : `${durMs}ms`;
    } else {
      this.waveMeta.textContent = '';
    }

    // Update rotary knobs
    for (const [key, ref] of this._knobRefs.entries()) {
      const val = pad[key] ?? ref.spec.defaultVal;
      const norm = valueToNorm(ref.spec, val);
      const angle = -135 + norm * 270;

      ref.pointer.style.transform = `rotate(${angle.toFixed(1)}deg)`;
      ref.readout.textContent = ref.spec.format(val);
      ref.dial.setAttribute('aria-valuenow', String(Number(val.toFixed(3))));

      if (ref.spec.bipolar) {
        ref.arcVal.setAttribute('d', describeArc(27, 27, 23, 0, angle));
      } else {
        ref.arcVal.setAttribute('d', describeArc(27, 27, 23, -135, angle));
      }
    }

    // Utility toggles
    this.revBtn.classList.toggle('is-active', Boolean(pad.reverse));
    this.gateBtn.classList.toggle('is-active', Boolean(pad.gate));

    for (const btn of this.chokeBtns) {
      btn.classList.toggle('is-active', (pad.choke || '') === btn.dataset.choke);
    }

    for (const btn of this.swatchBtns) {
      btn.classList.toggle('is-active', (pad.color || 'amber') === btn.dataset.color);
    }

    this.drawWaveform();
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

    this.waveCanvas.width = Math.round(w * dpr);
    this.waveCanvas.height = Math.round(h * dpr);

    const ctx = this.waveCtx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const styles = getComputedStyle(document.documentElement);
    const gridCol = styles.getPropertyValue('--canvas-grid').trim();
    const waveCol = styles.getPropertyValue('--canvas-wave').trim();
    const waveActiveCol = styles.getPropertyValue('--canvas-wave-active').trim();
    const maskCol = styles.getPropertyValue('--canvas-trim-mask').trim();
    const envCol = styles.getPropertyValue('--canvas-env').trim();
    const envFill = styles.getPropertyValue('--canvas-env-fill').trim();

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

    // Live Amplitude Envelope Curve overlay inside [startX, endX]
    const rate = Math.pow(2, (pad.tune || 0) / 12);
    const playDur = Math.max(0.012, ((trimEnd - trimStart) * buf.duration) / rate);
    const spanW = Math.max(2, endX - startX);
    const topY = 14;
    const botY = h - 10;

    const atkFrac = Math.min(1, (pad.attack || 0) / playDur);
    const holdFrac = Math.min(1 - atkFrac, (pad.hold || 0) / playDur);
    const atkX = startX + atkFrac * spanW;
    const holdX = startX + (atkFrac + holdFrac) * spanW;

    ctx.beginPath();
    ctx.moveTo(startX, botY);
    ctx.lineTo(atkX, topY);
    ctx.lineTo(holdX, topY);

    if ((pad.decay ?? 1) < 0.992) {
      const maxDec = Math.max(playDur, 0.25);
      const decSec = 0.018 * Math.pow(maxDec / 0.018, Math.max(0, pad.decay));
      const decEndFrac = Math.min(1, (pad.attack + pad.hold + decSec) / playDur);
      const decEndX = startX + decEndFrac * spanW;
      const steps = 28;
      for (let s = 1; s <= steps; s++) {
        const u = s / steps;
        const px = holdX + u * (decEndX - holdX);
        // Smooth exponential curve matching AudioParam.exponentialRampToValueAtTime
        const envVal = Math.pow(0.004, u);
        const py = botY - envVal * (botY - topY);
        ctx.lineTo(px, py);
      }
      if (decEndX < endX) {
        ctx.lineTo(endX, botY);
      }
    } else {
      ctx.lineTo(endX, topY);
      ctx.lineTo(endX, botY);
    }

    ctx.strokeStyle = envCol;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.lineTo(startX, botY);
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

      // Small triangular hardware grip tab at top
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
