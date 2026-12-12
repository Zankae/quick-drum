/**
 * Quick Drum — 3-Oscillator Drum Creator Synth View & Save Sheet
 *
 * Fits cleanly on one screen on both iPad (3 side-by-side oscillator modules)
 * and Phone (3 compact stacked modules with 4x2 knob grids).
 * Includes real-time waveform preview, tap-to-audition, .wav device download,
 * Save to Sound Library, and mini 3x3 Pad Assignment with override confirmation.
 */

import {
  cloneSynthPatch,
  createSynthTemplates,
  renderSynthPatch,
  SYNTH_WAVEFORMS,
} from '../audio/drum-synth.js';
import { ICONS } from './icons.js';
import { describeArc, normToValue, updateKnobVisual, valueToNorm } from './knob-utils.js';

const OSC_KNOBS = [
  {
    key: 'level',
    label: 'LVL',
    min: 0,
    max: 1,
    defaultVal: 0.8,
    curve: 'lin',
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'freq',
    label: 'FREQ',
    min: 28,
    max: 8000,
    defaultVal: 110,
    curve: 'log',
    format: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}Hz`),
  },
  {
    key: 'ampAttack',
    label: 'A·ATK',
    min: 0,
    max: 0.3,
    defaultVal: 0,
    curve: 'exp',
    format: (v) => (v < 0.001 ? '0ms' : `${Math.round(v * 1000)}ms`),
  },
  {
    key: 'ampDecay',
    label: 'A·DEC',
    min: 0.015,
    max: 1.8,
    defaultVal: 0.32,
    curve: 'log',
    format: (v) => (v >= 1 ? `${v.toFixed(2)}s` : `${Math.round(v * 1000)}ms`),
  },
  {
    key: 'pitchEnv',
    label: 'P·ENV',
    min: -48,
    max: 48,
    defaultVal: 0,
    bipolar: true,
    step: 1,
    format: (v) => `${v > 0 ? '+' : ''}${Math.round(v)}st`,
  },
  {
    key: 'pitchAttack',
    label: 'P·ATK',
    min: 0,
    max: 0.25,
    defaultVal: 0,
    curve: 'exp',
    format: (v) => (v < 0.001 ? '0ms' : `${Math.round(v * 1000)}ms`),
  },
  {
    key: 'pitchDecay',
    label: 'P·DEC',
    min: 0.005,
    max: 0.8,
    defaultVal: 0.06,
    curve: 'log',
    format: (v) => `${Math.round(v * 1000)}ms`,
  },
  {
    key: 'tone',
    label: 'TONE',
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
];

const DRIVE_SPEC = {
  key: 'drive',
  label: 'DRIVE',
  min: 0,
  max: 1,
  defaultVal: 0.2,
  curve: 'lin',
  format: (v) => `${Math.round(v * 100)}%`,
};

export class DrumSynthView {
  constructor({ containerEl, saveModal, engine }) {
    this.containerEl = containerEl;
    this.saveModal = saveModal;
    this.engine = engine;

    this.templates = createSynthTemplates();
    this.activeTemplateId = 'kick';
    this.patch = cloneSynthPatch(this.templates[0]);
    this.renderedBuffer = null;
    this._renderDirty = false;
    this._previewRafId = null;
    this._themeCache = null;
    this._previewSource = null;
    this._oscRefs = [];
    this._driveRef = null;
    this._isVisible = false;

    this._buildDOM();
    this._bindEvents();
    this._syncUI();
  }

  _buildDOM() {
    const bgPath = describeArc(27, 27, 23, -135, 135);

    this.containerEl.innerHTML = `
      <div class="synth-workspace">
        <div class="synth-top-strip">
          <button type="button" class="synth-play-btn" id="synth-play-btn" aria-label="Audition drum">
            ${ICONS.play}
          </button>

          <div class="synth-wave-stage" id="synth-wave-stage" role="button" tabindex="0" aria-label="Waveform preview — tap to play">
            <canvas class="synth-wave-canvas" id="synth-wave-canvas"></canvas>
            <span class="synth-wave-meta" id="synth-wave-meta"></span>
          </div>

          <div class="synth-master-controls">
            <div class="synth-drive-wrap" id="synth-drive-wrap">
              <div class="knob-cell is-compact" id="synth-drive-cell">
                <div class="knob-dial" role="slider" tabindex="0" aria-label="DRIVE" aria-valuemin="0" aria-valuemax="1">
                  <svg class="knob-arc-svg" viewBox="0 0 54 54" aria-hidden="true">
                    <path class="knob-arc-bg" d="${bgPath}" />
                    <path class="knob-arc-val" d="" />
                  </svg>
                  <div class="knob-cap">
                    <span class="knob-pointer"></span>
                  </div>
                </div>
                <span class="knob-label">DRIVE</span>
                <span class="knob-readout"></span>
              </div>
            </div>

            <div class="synth-template-wrap">
              <select class="synth-template-select" id="synth-template-select" aria-label="Synth Template">
                ${this.templates.map((t) => `<option value="${t.id}">${t.name}</option>`).join('')}
              </select>
              <span class="synth-select-chevron" aria-hidden="true">${ICONS.chevronDown}</span>
            </div>

            <button type="button" class="pill-btn is-primary synth-save-trigger" id="synth-open-save-btn">
              <span>SAVE</span>
            </button>
          </div>
        </div>

        <div class="synth-oscs" id="synth-oscs"></div>
      </div>
    `;

    this.playBtn = this.containerEl.querySelector('#synth-play-btn');
    this.waveStage = this.containerEl.querySelector('#synth-wave-stage');
    this.waveCanvas = this.containerEl.querySelector('#synth-wave-canvas');
    this.waveCtx = this.waveCanvas.getContext('2d');
    this.waveMeta = this.containerEl.querySelector('#synth-wave-meta');
    this.templateSelect = this.containerEl.querySelector('#synth-template-select');
    this.openSaveBtn = this.containerEl.querySelector('#synth-open-save-btn');
    this.oscsContainer = this.containerEl.querySelector('#synth-oscs');

    // Bind master DRIVE knob
    const driveCell = this.containerEl.querySelector('#synth-drive-cell');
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
      () => this.patch.drive,
      (val, isDragging) => {
        this.patch.drive = val;
        updateKnobVisual(this._driveRef, val);
        if (isDragging) {
          this.scheduleRerenderPreview();
        } else {
          this.rerenderPreview();
        }
      }
    );

    // Build 3 identical oscillator modules
    this._oscRefs = [];
    for (let i = 0; i < 3; i++) {
      this._oscRefs.push(this._createOscCard(i, bgPath));
    }
  }

  _createOscCard(oscIdx, bgPath) {
    const card = document.createElement('section');
    card.className = 'osc-card';
    card.id = `synth-osc-${oscIdx}`;
    card.setAttribute('aria-label', `Oscillator ${oscIdx + 1}`);

    card.innerHTML = `
      <div class="osc-header">
        <button type="button" class="osc-power-btn" id="osc-${oscIdx}-power" aria-pressed="true">
          <span class="osc-led" aria-hidden="true"></span>
          <span>OSC ${oscIdx + 1}</span>
        </button>
        <div class="osc-waves" role="radiogroup" aria-label="Oscillator ${oscIdx + 1} Waveform">
          ${SYNTH_WAVEFORMS.map(
            (w) => `
              <button
                type="button"
                class="osc-wave-btn"
                data-wave="${w.id}"
                aria-label="${w.label}"
                aria-checked="false"
                role="radio"
              >${ICONS[w.icon]}</button>
            `
          ).join('')}
        </div>
      </div>
      <div class="osc-knobs"></div>
    `;

    const powerBtn = card.querySelector(`#osc-${oscIdx}-power`);
    const waveBtns = Array.from(card.querySelectorAll('.osc-wave-btn'));
    const knobsWrap = card.querySelector('.osc-knobs');
    const knobMap = new Map();

    powerBtn.addEventListener('click', () => {
      const osc = this.patch.oscs[oscIdx];
      osc.enabled = !osc.enabled;
      this._syncOscCard(oscIdx);
      this.rerenderPreview();
      this.audition();
    });

    for (const btn of waveBtns) {
      btn.addEventListener('click', () => {
        const osc = this.patch.oscs[oscIdx];
        osc.wave = btn.dataset.wave;
        if (!osc.enabled) osc.enabled = true;
        this._syncOscCard(oscIdx);
        this.rerenderPreview();
        this.audition();
      });
    }

    for (const spec of OSC_KNOBS) {
      const cell = document.createElement('div');
      cell.className = 'knob-cell is-synth';
      cell.innerHTML = `
        <div class="knob-dial" role="slider" tabindex="0" aria-label="OSC ${oscIdx + 1} ${spec.label}" aria-valuemin="${spec.min}" aria-valuemax="${spec.max}">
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
        () => this.patch.oscs[oscIdx][spec.key],
        (val, isDragging) => {
          const osc = this.patch.oscs[oscIdx];
          osc[spec.key] = val;
          updateKnobVisual(ref, val);
          if (isDragging) {
            this.scheduleRerenderPreview();
          } else {
            this.rerenderPreview();
          }
        }
      );

      knobMap.set(spec.key, ref);
      knobsWrap.appendChild(cell);
    }

    this.oscsContainer.appendChild(card);
    return { card, powerBtn, waveBtns, knobMap };
  }

  _bindKnobInteraction(spec, cell, dial, getVal, setVal) {
    let pointerId = null;
    let startY = 0;
    let startNorm = 0;
    let didMove = false;
    let lastTap = 0;

    // Allow dragging from anywhere in the knob cell on touch screens for effortless mobile control
    cell.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const now = performance.now();
      if (now - lastTap < 280) {
        lastTap = 0;
        setVal(spec.defaultVal, false);
        this.audition();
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
        this.audition();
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
        this.audition();
        return;
      } else return;
      e.preventDefault();
      const cur = valueToNorm(spec, getVal() ?? spec.defaultVal);
      setVal(normToValue(spec, cur + delta), false);
      this.audition();
    });
  }

  _bindEvents() {
    this.playBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.audition();
    });

    this.waveStage.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.audition();
    });

    this.waveStage.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        this.audition();
      }
    });

    this.templateSelect.addEventListener('change', () => {
      const tpl = this.templates.find((t) => t.id === this.templateSelect.value);
      if (!tpl) return;
      this.activeTemplateId = tpl.id;
      this.patch = cloneSynthPatch(tpl);
      this._syncUI();
      this.rerenderPreview();
      this.audition();
    });

    this.openSaveBtn.addEventListener('click', () => this.openSaveModal());

    window.addEventListener('resize', () => {
      if (this._isVisible) this.drawWaveform();
    });
  }

  get isSaveOpen() {
    return Boolean(this.saveModal?.isOpen);
  }

  openSaveModal() {
    if (!this.saveModal) return;
    this.saveModal.open({
      getBuffer: () => this.ensureRenderedBuffer(),
      defaultName: this.patch.patchName || 'SYNTH DRUM',
      fallbackName: 'SYNTH DRUM',
      onNameChange: (upper) => {
        this.patch.patchName = upper;
      },
    });
  }

  closeSaveModal() {
    this.saveModal?.close();
  }

  // =========================================================================
  // Audio Rendering, Preview Playback & Oscilloscope Drawing
  // =========================================================================

  setVisible(visible) {
    this._isVisible = visible;
    if (visible) {
      if (!this.renderedBuffer || this._renderDirty) {
        this.rerenderPreview();
      }
      window.requestAnimationFrame(() => {
        if (this._isVisible) this.drawWaveform();
      });
    } else {
      if (this._previewRafId !== null) {
        window.cancelAnimationFrame(this._previewRafId);
        this._previewRafId = null;
      }
      if (this._playheadRafId) {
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

  ensureRenderedBuffer() {
    const ctx = this.engine.ensureContext();
    if (!this.renderedBuffer || this._renderDirty) {
      if (this._previewRafId !== null) {
        window.cancelAnimationFrame(this._previewRafId);
        this._previewRafId = null;
      }
      this.renderedBuffer = renderSynthPatch(ctx, this.patch);
      this._renderDirty = false;
      if (this._isVisible) {
        this.drawWaveform();
      }
    }
    return this.renderedBuffer;
  }

  rerenderPreview() {
    if (this._previewRafId !== null) {
      window.cancelAnimationFrame(this._previewRafId);
      this._previewRafId = null;
    }
    if (!this.engine.ctx) {
      this.engine.ensureContext();
    }
    this.renderedBuffer = renderSynthPatch(this.engine.ctx, this.patch);
    this._renderDirty = false;
    if (this._isVisible) {
      this.drawWaveform();
    }
  }

  async audition() {
    await this.engine.unlock();
    const buf = this.ensureRenderedBuffer();
    if (!buf) return;

    const ctx = this.engine.ctx;
    if (this._previewSource) {
      try {
        this._previewSource.stop();
      } catch (_) {}
      this._previewSource = null;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.engine.masterInput);
    src.start(ctx.currentTime);
    this._previewSource = src;
    src.onended = () => {
      if (this._previewSource === src) this._previewSource = null;
    };

    // Brief live playhead sweep across the waveform while the preview plays
    if (this._playheadRafId) {
      window.cancelAnimationFrame(this._playheadRafId);
      this._playheadRafId = null;
    }
    const startMs = performance.now();
    const durMs = Math.max(80, buf.duration * 1000);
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
        this.drawWaveform();
        return;
      }
      this._playheadProgress = p;
      this.drawWaveform();
      this._playheadRafId = window.requestAnimationFrame(animateSweep);
    };
    this._playheadRafId = window.requestAnimationFrame(animateSweep);

    this.playBtn.classList.add('is-hit');
    window.setTimeout(() => this.playBtn.classList.remove('is-hit'), 130);
  }

  _syncUI() {
    this.templateSelect.value = this.activeTemplateId;
    updateKnobVisual(this._driveRef, this.patch.drive);
    for (let i = 0; i < 3; i++) {
      this._syncOscCard(i);
    }
  }

  _syncOscCard(oscIdx) {
    const osc = this.patch.oscs[oscIdx];
    const ui = this._oscRefs[oscIdx];
    if (!osc || !ui) return;

    ui.card.classList.toggle('is-muted', !osc.enabled);
    ui.powerBtn.classList.toggle('is-on', osc.enabled);
    ui.powerBtn.setAttribute('aria-pressed', String(osc.enabled));

    for (const btn of ui.waveBtns) {
      const active = btn.dataset.wave === osc.wave;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }

    for (const [key, ref] of ui.knobMap.entries()) {
      updateKnobVisual(ref, osc[key] ?? ref.spec.defaultVal);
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
      waveCol: styles.getPropertyValue('--canvas-wave-active').trim(),
      accentCol: styles.getPropertyValue('--accent').trim(),
    };
    return this._themeCache;
  }

  drawWaveform() {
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

    const { gridCol, waveCol, accentCol } = this._getThemeColors();

    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const buf = this.renderedBuffer;
    if (!buf) {
      this.waveMeta.textContent = '';
      ctx.restore();
      return;
    }

    const durMs = Math.round(buf.duration * 1000);
    this.waveMeta.textContent = durMs >= 1000 ? `${(durMs / 1000).toFixed(2)}s` : `${durMs}ms`;

    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
    const len = ch0.length;
    const buckets = Math.max(64, Math.min(220, Math.floor(w / 2.4)));
    const barW = w / buckets;
    const midY = h / 2;
    const maxAmp = h * 0.42;

    ctx.fillStyle = waveCol;
    for (let b = 0; b < buckets; b++) {
      const start = Math.floor((b / buckets) * len);
      const end = Math.min(len, Math.max(start + 1, Math.floor(((b + 1) / buckets) * len)));
      let peak = 0;
      for (let i = start; i < end; i++) {
        const a = Math.max(Math.abs(ch0[i]), Math.abs(ch1[i]));
        if (a > peak) peak = a;
      }
      const amp = Math.max(1, peak * maxAmp);
      ctx.fillRect(b * barW + 0.4, midY - amp, Math.max(1.1, barW - 0.9), amp * 2);
    }

    // Transient live playhead indicator only while auditioning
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
}
