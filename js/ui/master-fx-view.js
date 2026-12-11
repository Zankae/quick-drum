/**
 * Quick Drum — 4-Module Studio Master FX Rack UI
 *
 * Exact Visual & Audible Signal Flow Order:
 *   1. 4-BAND EQ   — HPF, LOW/L·FRQ, L·MID/LM·F, H·MID/HM·F, HIGH/H·FRQ, LPF
 *   2. COMPRESSOR  — Live scrolling Gain Reduction (GR) graph + THR, RAT, ATK, REL, GAIN (BEFORE Tape)
 *   3. TAPE        — REEL | CASS mode switch + DRIVE, WOW, HISS, AGE (AFTER Compressor)
 *   4. REVERB      — Hi-Fi Full-Air Stereo Reverb (MIX, DECAY 120ms–4s, PRE, HPF, DAMP)
 */

import { cloneMasterFx, createDefaultMasterFx } from '../audio/master-fx.js';

function formatFreq(v) {
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return `${Math.round(v)}Hz`;
}

function formatDb(v) {
  const abs = Math.abs(v);
  if (abs < 0.05) return '0dB';
  const num = Math.abs(v % 1) > 0.1 ? v.toFixed(1) : String(Math.round(v));
  return `${v > 0 ? '+' : ''}${num}dB`;
}

function formatDecay(sec) {
  if (sec < 1) return `${Math.round(sec * 1000)}ms`;
  return `${sec.toFixed(2)}s`;
}

function formatAttack(sec) {
  const ms = sec * 1000;
  if (ms < 10) return `${ms.toFixed(1)}ms`;
  return `${Math.round(ms)}ms`;
}

const FX_MODULES = [
  {
    id: 'eq',
    title: '4-BAND EQ',
    layout: 'eq-grid',
    knobs: [
      // Row 1: Filters & Band Gains
      {
        key: 'hpf',
        label: 'HPF',
        min: 20,
        max: 800,
        defaultVal: 20,
        curve: 'log',
        format: (v) => (v <= 20.5 ? 'OFF' : `${Math.round(v)}Hz`),
      },
      {
        key: 'lowGain',
        label: 'LOW',
        min: -15,
        max: 15,
        defaultVal: 0,
        bipolar: true,
        step: 0.5,
        format: formatDb,
      },
      {
        key: 'lowMidGain',
        label: 'L·MID',
        min: -15,
        max: 15,
        defaultVal: 0,
        bipolar: true,
        step: 0.5,
        format: formatDb,
      },
      {
        key: 'highMidGain',
        label: 'H·MID',
        min: -15,
        max: 15,
        defaultVal: 0,
        bipolar: true,
        step: 0.5,
        format: formatDb,
      },
      {
        key: 'highGain',
        label: 'HIGH',
        min: -15,
        max: 15,
        defaultVal: 0,
        bipolar: true,
        step: 0.5,
        format: formatDb,
      },
      // Row 2: Low-Pass & Band Frequencies
      {
        key: 'lpf',
        label: 'LPF',
        min: 1500,
        max: 20000,
        defaultVal: 20000,
        curve: 'log',
        format: (v) => (v >= 19850 ? 'OFF' : formatFreq(v)),
      },
      {
        key: 'lowFreq',
        label: 'L·FRQ',
        min: 30,
        max: 600,
        defaultVal: 90,
        curve: 'log',
        format: formatFreq,
      },
      {
        key: 'lowMidFreq',
        label: 'LM·F',
        min: 150,
        max: 2500,
        defaultVal: 450,
        curve: 'log',
        format: formatFreq,
      },
      {
        key: 'highMidFreq',
        label: 'HM·F',
        min: 800,
        max: 8000,
        defaultVal: 2500,
        curve: 'log',
        format: formatFreq,
      },
      {
        key: 'highFreq',
        label: 'H·FRQ',
        min: 1200,
        max: 16000,
        defaultVal: 6500,
        curve: 'log',
        format: formatFreq,
      },
    ],
  },
  {
    id: 'comp',
    title: 'COMPRESSOR',
    layout: 'comp-grid',
    hasGrMeter: true,
    knobs: [
      {
        key: 'threshold',
        label: 'THR',
        min: -48,
        max: 0,
        defaultVal: -20,
        step: 0.5,
        format: (v) => `${Math.abs(v % 1) > 0.1 ? v.toFixed(1) : Math.round(v)}dB`,
      },
      {
        key: 'ratio',
        label: 'RAT',
        min: 1.5,
        max: 20,
        defaultVal: 4.0,
        curve: 'log',
        format: (v) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}:1`,
      },
      {
        key: 'attack',
        label: 'ATK',
        min: 0.0005,
        max: 0.1,
        defaultVal: 0.008,
        curve: 'log',
        format: formatAttack,
      },
      {
        key: 'release',
        label: 'REL',
        min: 0.02,
        max: 0.6,
        defaultVal: 0.12,
        curve: 'log',
        format: (v) => `${Math.round(v * 1000)}ms`,
      },
      {
        key: 'makeup',
        label: 'GAIN',
        min: 0,
        max: 18,
        defaultVal: 3.0,
        step: 0.5,
        format: (v) => `+${Math.abs(v % 1) > 0.1 ? v.toFixed(1) : Math.round(v)}dB`,
      },
    ],
  },
  {
    id: 'tape',
    title: 'TAPE',
    layout: 'tape-grid',
    modes: [
      { id: 'reel', label: 'REEL' },
      { id: 'cassette', label: 'CASS' },
    ],
    knobs: [
      {
        key: 'drive',
        label: 'DRIVE',
        min: 0,
        max: 1,
        defaultVal: 0.35,
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'wow',
        label: 'WOW',
        min: 0,
        max: 1,
        defaultVal: 0.28,
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'hiss',
        label: 'HISS',
        min: 0,
        max: 1,
        defaultVal: 0.18,
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'age',
        label: 'AGE',
        min: 0,
        max: 1,
        defaultVal: 0.25,
        format: (v) => `${Math.round(v * 100)}%`,
      },
    ],
  },
  {
    id: 'reverb',
    title: 'REVERB',
    layout: 'reverb-grid',
    knobs: [
      {
        key: 'mix',
        label: 'MIX',
        min: 0,
        max: 1,
        defaultVal: 0.28,
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'decay',
        label: 'DECAY',
        min: 0.12,
        max: 4.0,
        defaultVal: 0.75,
        curve: 'log',
        format: formatDecay,
      },
      {
        key: 'preDelay',
        label: 'PRE',
        min: 0,
        max: 0.1,
        defaultVal: 0.012,
        format: (v) => `${Math.round(v * 1000)}ms`,
      },
      {
        key: 'hpf',
        label: 'HPF',
        min: 20,
        max: 1200,
        defaultVal: 160,
        curve: 'log',
        format: (v) => (v <= 20.5 ? 'OFF' : formatFreq(v)),
      },
      {
        key: 'damp',
        label: 'DAMP',
        min: 1500,
        max: 20000,
        defaultVal: 14000,
        curve: 'log',
        format: (v) => (v >= 19850 ? '20k' : formatFreq(v)),
      },
    ],
  },
];

function valueToNorm(spec, val) {
  const clamped = Math.max(spec.min, Math.min(spec.max, val));
  if (spec.curve === 'log') {
    const minL = Math.log(Math.max(1e-5, spec.min));
    const maxL = Math.log(Math.max(1e-5, spec.max));
    return (Math.log(Math.max(1e-5, clamped)) - minL) / (maxL - minL);
  }
  return (clamped - spec.min) / (spec.max - spec.min);
}

function normToValue(spec, norm) {
  const n = Math.max(0, Math.min(1, norm));
  let val;
  if (spec.curve === 'log') {
    const minL = Math.log(Math.max(1e-5, spec.min));
    const maxL = Math.log(Math.max(1e-5, spec.max));
    val = Math.exp(minL + n * (maxL - minL));
  } else {
    val = spec.min + n * (spec.max - spec.min);
  }
  if (spec.step) {
    val = Math.round(val / spec.step) * spec.step;
  }
  if (spec.bipolar && Math.abs(val) < (spec.max - spec.min) * 0.022) {
    val = 0;
  }
  return Math.max(spec.min, Math.min(spec.max, val));
}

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

const GR_HISTORY_LEN = 220;
const GR_MAX_DB = 24;

export class MasterFxView {
  constructor({ containerEl, initialState, onChange, getCompressorReduction }) {
    this.containerEl = containerEl;
    this.state = cloneMasterFx(initialState || createDefaultMasterFx());
    this.onChange = onChange || (() => {});
    this.getCompressorReduction = getCompressorReduction || (() => 0);
    this._moduleRefs = new Map();

    // Live scrolling Gain Reduction (GR) meter state
    this._isVisible = false;
    this._grHistory = new Float32Array(GR_HISTORY_LEN);
    this._grHead = 0;
    this._frameMinDb = 0;
    this._displayPeakDb = 0;
    this._grRafId = null;
    this._grPollId = null;
    this._lastGrFrameTime = 0;
    this._grWidth = 0;
    this._grHeight = 0;
    this._grDpr = 1;
    this._grResizeObserver = null;
    this._themeCache = null;

    this._buildDOM();
    this.syncUI();

    if (this.grStageEl && typeof ResizeObserver !== 'undefined') {
      this._grResizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry && entry.contentRect) {
          this._applyGrSize(entry.contentRect.width, entry.contentRect.height);
        } else {
          this._measureGrStage();
        }
        if (this._isVisible) this._drawGrGraph();
      });
      this._grResizeObserver.observe(this.grStageEl);
    }

    window.addEventListener('resize', () => {
      if (this._isVisible) {
        this._measureGrStage();
        this._drawGrGraph();
      }
    });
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
      gridCol: styles.getPropertyValue('--canvas-grid').trim() || 'rgba(255,255,255,0.08)',
      mutedCol: styles.getPropertyValue('--ink-muted').trim() || '#6c6f75',
      accentCol: styles.getPropertyValue('--accent').trim() || '#E06D3B',
      isLight: theme === 'light',
    };
    return this._themeCache;
  }

  _applyGrSize(width, height) {
    if (!this.grCanvas) return;
    const w = Math.max(0, width);
    const h = Math.max(0, height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this._grWidth = w;
    this._grHeight = h;
    this._grDpr = dpr;
    if (w <= 0 || h <= 0) return;

    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.grCanvas.width !== targetW || this.grCanvas.height !== targetH) {
      this.grCanvas.width = targetW;
      this.grCanvas.height = targetH;
    }
  }

  _measureGrStage() {
    if (!this.grStageEl) return;
    const rect = this.grStageEl.getBoundingClientRect();
    this._applyGrSize(rect.width, rect.height);
  }

  setState(nextState) {
    this.state = cloneMasterFx(nextState);
    this.syncUI();
    this._syncGrMeterState();
  }

  setVisible(visible) {
    this._isVisible = Boolean(visible);
    if (this._isVisible) {
      this._measureGrStage();
      this._syncGrMeterState();
    } else {
      this._stopGrMeter();
    }
  }

  redrawMeter() {
    if (this._isVisible) {
      if (this._grWidth <= 1 || this._grHeight <= 1) {
        this._measureGrStage();
      }
      this._drawGrGraph();
    }
  }

  _buildDOM() {
    const bgPath = describeArc(27, 27, 23, -135, 135);
    this.containerEl.innerHTML = `<div class="fx-grid" id="fx-grid"></div>`;
    const grid = this.containerEl.querySelector('#fx-grid');

    for (const mod of FX_MODULES) {
      const card = document.createElement('section');
      card.className = `fx-card is-${mod.layout}`;
      card.id = `fx-card-${mod.id}`;
      card.setAttribute('aria-label', mod.title);

      const modeHtml = mod.modes
        ? `
          <div class="fx-mode-pill" role="radiogroup" aria-label="${mod.title} Mode">
            ${mod.modes
              .map(
                (m) =>
                  `<button type="button" class="fx-mode-opt" data-mode="${m.id}" role="radio" aria-checked="false">${m.label}</button>`
              )
              .join('')}
          </div>
        `
        : '';

      const grBadgeHtml = mod.hasGrMeter
        ? `<span class="fx-gr-readout" id="fx-comp-gr-val" aria-label="Gain Reduction">0.0 dB</span>`
        : '';

      const grStageHtml = mod.hasGrMeter
        ? `
          <div class="fx-gr-stage" id="fx-comp-gr-stage" aria-hidden="true">
            <canvas class="fx-gr-canvas" id="fx-comp-gr-canvas"></canvas>
          </div>
        `
        : '';

      card.innerHTML = `
        <div class="fx-header">
          <button type="button" class="fx-power-btn" id="fx-${mod.id}-power" aria-pressed="false">
            <span class="fx-led" aria-hidden="true"></span>
            <span>${mod.title}</span>
          </button>
          ${modeHtml}
          ${grBadgeHtml}
        </div>
        ${grStageHtml}
        <div class="fx-knobs is-${mod.layout}"></div>
      `;

      const powerBtn = card.querySelector(`#fx-${mod.id}-power`);
      const modeBtns = Array.from(card.querySelectorAll('.fx-mode-opt'));
      const knobsWrap = card.querySelector('.fx-knobs');
      const knobMap = new Map();

      if (mod.hasGrMeter) {
        this.grStageEl = card.querySelector('#fx-comp-gr-stage');
        this.grCanvas = card.querySelector('#fx-comp-gr-canvas');
        this.grCtx = this.grCanvas.getContext('2d');
        this.grReadoutEl = card.querySelector('#fx-comp-gr-val');
      }

      powerBtn.addEventListener('click', () => {
        this.state[mod.id].enabled = !this.state[mod.id].enabled;
        this._syncModule(mod.id);
        if (mod.id === 'comp') {
          this._syncGrMeterState();
        }
        this.onChange(this.state);
      });

      for (const btn of modeBtns) {
        btn.addEventListener('click', () => {
          this.state[mod.id].mode = btn.dataset.mode;
          if (!this.state[mod.id].enabled) {
            this.state[mod.id].enabled = true;
          }
          this._syncModule(mod.id);
          this.onChange(this.state);
        });
      }

      for (const spec of mod.knobs) {
        const cell = document.createElement('div');
        cell.className = `knob-cell is-fx is-fx-${mod.id}`;
        cell.innerHTML = `
          <div class="knob-dial" role="slider" tabindex="0" aria-label="${mod.title} ${spec.label}" aria-valuemin="${spec.min}" aria-valuemax="${spec.max}">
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

        this._bindKnobDrag(mod.id, ref);
        knobMap.set(spec.key, ref);
        knobsWrap.appendChild(cell);
      }

      this._moduleRefs.set(mod.id, { mod, card, powerBtn, modeBtns, knobMap });
      grid.appendChild(card);
    }
  }

  _bindKnobDrag(modId, ref) {
    const { spec, cell, dial } = ref;
    let pointerId = null;
    let startY = 0;
    let startNorm = 0;
    let lastTap = 0;

    const commitVal = (nextVal) => {
      const modState = this.state[modId];
      const wasEnabled = Boolean(modState.enabled);
      modState[spec.key] = nextVal;
      if (!modState.enabled) {
        modState.enabled = true;
      }
      this._syncModule(modId);
      if (modId === 'comp' && !wasEnabled) {
        this._syncGrMeterState();
      }
      this.onChange(this.state);
    };

    cell.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const now = performance.now();
      if (now - lastTap < 280) {
        lastTap = 0;
        commitVal(spec.defaultVal);
        return;
      }
      lastTap = now;

      pointerId = e.pointerId;
      startY = e.clientY;
      startNorm = valueToNorm(spec, this.state[modId][spec.key] ?? spec.defaultVal);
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
      const sensitivity = e.shiftKey ? 300 : 155;
      const nextNorm = Math.max(0, Math.min(1, startNorm + dy / sensitivity));
      commitVal(normToValue(spec, nextNorm));
    });

    const endDrag = (e) => {
      if (pointerId !== e.pointerId) return;
      pointerId = null;
      dial.classList.remove('is-dragging');
      cell.classList.remove('is-dragging');
    };

    cell.addEventListener('pointerup', endDrag);
    cell.addEventListener('pointercancel', endDrag);

    dial.addEventListener('keydown', (e) => {
      let delta = 0;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') delta = 0.05;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') delta = -0.05;
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        commitVal(spec.defaultVal);
        return;
      } else return;
      e.preventDefault();
      const cur = valueToNorm(spec, this.state[modId][spec.key] ?? spec.defaultVal);
      commitVal(normToValue(spec, cur + delta));
    });
  }

  // =========================================================================
  // Continuous Right-to-Left Scrolling Gain Reduction (GR) Graph
  // =========================================================================

  _hasNonZeroGrHistory() {
    for (let i = 0; i < GR_HISTORY_LEN; i++) {
      if (this._grHistory[i] < -0.01) return true;
    }
    return false;
  }

  _syncGrPolling() {
    const shouldPoll = Boolean(this._isVisible && this.state.comp && this.state.comp.enabled);
    if (shouldPoll) {
      if (!this._grPollId) {
        this._frameMinDb = 0;
        // Sample compressor .reduction at ~125 Hz so ultra-fast drum transient dips are never missed
        this._grPollId = window.setInterval(() => {
          const db = this.state.comp.enabled ? this.getCompressorReduction() : 0;
          if (db < this._frameMinDb) {
            this._frameMinDb = db;
          }
        }, 8);
      }
    } else if (this._grPollId) {
      window.clearInterval(this._grPollId);
      this._grPollId = null;
      this._frameMinDb = 0;
    }
  }

  _syncGrMeterState() {
    this._syncGrPolling();
    if (!this._isVisible) {
      this._stopGrMeter();
      return;
    }

    if (this.state.comp.enabled || this._displayPeakDb < 0 || this._hasNonZeroGrHistory()) {
      this._startGrMeter();
    } else {
      if (this._grRafId) {
        window.cancelAnimationFrame(this._grRafId);
        this._grRafId = null;
      }
      this._drawGrGraph();
    }
  }

  _startGrMeter() {
    this._syncGrPolling();
    if (this._grRafId) return;
    this._frameMinDb = 0;
    this._lastGrFrameTime = performance.now();

    const step = (now) => {
      if (!this._isVisible) {
        this._stopGrMeter();
        return;
      }

      const liveDb = this.state.comp.enabled ? this.getCompressorReduction() : 0;
      const sampleDb = Math.min(this._frameMinDb, liveDb);
      this._frameMinDb = 0;

      // Advance smoothly at a steady time rate (~60 samples/sec regardless of 60Hz vs 120Hz ProMotion iPad)
      const dtMs = Math.min(80, Math.max(0, now - this._lastGrFrameTime));
      const steps = Math.max(1, Math.round(dtMs / 16.67));
      if (dtMs >= 14) {
        this._lastGrFrameTime = now;
        for (let s = 0; s < steps; s++) {
          this._grHistory[this._grHead] = sampleDb;
          this._grHead = (this._grHead + 1) % GR_HISTORY_LEN;
        }
      }

      // Smooth numeric readout (instant attack downward, gentle readable decay back toward 0)
      if (sampleDb < this._displayPeakDb) {
        this._displayPeakDb = sampleDb;
      } else {
        this._displayPeakDb = this._displayPeakDb * 0.88 + sampleDb * 0.12;
        if (Math.abs(this._displayPeakDb) < 0.08) this._displayPeakDb = 0;
      }

      if (this.grReadoutEl) {
        const activeDip = this._displayPeakDb < -0.15;
        this.grReadoutEl.textContent = activeDip
          ? `${this._displayPeakDb.toFixed(1)} dB`
          : '0.0 dB';
        this.grReadoutEl.classList.toggle('is-reducing', activeDip);
      }

      this._drawGrGraph();

      if (!this.state.comp.enabled && this._displayPeakDb === 0 && !this._hasNonZeroGrHistory()) {
        this._grRafId = null;
        return;
      }

      this._grRafId = window.requestAnimationFrame(step);
    };

    this._grRafId = window.requestAnimationFrame(step);
  }

  _stopGrMeter() {
    if (this._grRafId) {
      window.cancelAnimationFrame(this._grRafId);
      this._grRafId = null;
    }
    if (this._grPollId) {
      window.clearInterval(this._grPollId);
      this._grPollId = null;
    }
  }

  _drawGrGraph() {
    if (!this.grStageEl || !this.grCanvas || !this.grCtx) return;
    if (this._grWidth <= 1 || this._grHeight <= 1) {
      this._measureGrStage();
      if (this._grWidth <= 1 || this._grHeight <= 1) return;
    }

    const w = this._grWidth;
    const h = this._grHeight;
    const dpr = this._grDpr;

    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.grCanvas.width !== targetW || this.grCanvas.height !== targetH) {
      this.grCanvas.width = targetW;
      this.grCanvas.height = targetH;
    }

    const ctx = this.grCtx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const { gridCol, mutedCol, accentCol, isLight } = this._getThemeColors();

    const padTop = 7;
    const padBottom = 6;
    const labelColW = 28;
    const plotW = Math.max(20, w - labelColW);
    const plotH = Math.max(12, h - padTop - padBottom);

    const dbToY = (db) => {
      const clamped = Math.max(0, Math.min(GR_MAX_DB, -db));
      return padTop + (clamped / GR_MAX_DB) * plotH;
    };

    // Subtle dB reference gridlines & right-side scale labels
    const ticks = [0, -6, -12, -24];
    ctx.font = '500 8.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (const db of ticks) {
      const y = Math.round(dbToY(db)) + 0.5;
      ctx.strokeStyle = gridCol;
      ctx.lineWidth = db === 0 ? 1 : 0.75;
      ctx.setLineDash(db === 0 ? [] : [2, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();

      ctx.fillStyle = mutedCol;
      ctx.fillText(db === 0 ? '0' : String(db), w - 4, y);
    }
    ctx.setLineDash([]);

    // Build scrolling right-to-left gain reduction path (oldest at x=0, newest at x=plotW)
    const zeroY = dbToY(0);
    const stepX = plotW / (GR_HISTORY_LEN - 1);

    ctx.beginPath();
    ctx.moveTo(0, zeroY);
    for (let i = 0; i < GR_HISTORY_LEN; i++) {
      const idx = (this._grHead + i) % GR_HISTORY_LEN;
      const x = i * stepX;
      const y = dbToY(this._grHistory[idx]);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(plotW, zeroY);
    ctx.closePath();

    // Soft studio translucent wash between 0dB ceiling and the reduction dips
    const fillGrad = ctx.createLinearGradient(0, zeroY, 0, padTop + plotH);
    fillGrad.addColorStop(0, isLight ? 'rgba(204, 82, 34, 0.24)' : 'rgba(224, 109, 59, 0.30)');
    fillGrad.addColorStop(1, isLight ? 'rgba(204, 82, 34, 0.08)' : 'rgba(224, 109, 59, 0.12)');
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Crisp reduction curve stroke
    ctx.beginPath();
    let latestY = zeroY;
    for (let i = 0; i < GR_HISTORY_LEN; i++) {
      const idx = (this._grHead + i) % GR_HISTORY_LEN;
      const x = i * stepX;
      const y = dbToY(this._grHistory[idx]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      latestY = y;
    }
    ctx.strokeStyle = accentCol;
    ctx.lineWidth = 1.75;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // Glowing live tracking dot at the right leading edge
    if (this.state.comp.enabled) {
      ctx.beginPath();
      ctx.arc(plotW - 1, latestY, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = accentCol;
      ctx.fill();
    }

    ctx.restore();
  }

  syncUI() {
    for (const modId of this._moduleRefs.keys()) {
      this._syncModule(modId);
    }
  }

  _syncModule(modId) {
    const ui = this._moduleRefs.get(modId);
    const modState = this.state[modId];
    if (!ui || !modState) return;

    ui.card.classList.toggle('is-active', Boolean(modState.enabled));
    ui.powerBtn.classList.toggle('is-on', Boolean(modState.enabled));
    ui.powerBtn.setAttribute('aria-pressed', String(Boolean(modState.enabled)));

    for (const btn of ui.modeBtns) {
      const active = btn.dataset.mode === modState.mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }

    for (const [key, ref] of ui.knobMap.entries()) {
      const val = modState[key] ?? ref.spec.defaultVal;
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
  }
}
