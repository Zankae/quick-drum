/**
 * Quick Drum — 6-Module Master FX Rack UI
 *
 * Fits cleanly on one screen on both iPad (3x2 grid) and Phone (2x3 grid):
 *   1. 2-BAND EQ  — LOW, L·FRQ, HIGH, H·FRQ
 *   2. TAPE       — REEL | CASS mode switch + DRIVE, WOW, HISS, AGE
 *   3. PUNCH      — Parallel Bus Compressor (THR, RAT, REL, MIX)
 *   4. FILTER     — Performance LP/HP + LFO (CUT, RES, LFO, RATE)
 *   5. SPACE      — Master Reverb (MIX, SIZE, DAMP, PRE)
 *   6. DUB        — Tempo-Synced Stereo Ping-Pong Delay (MIX, TIME, FDBK, TONE)
 */

import { cloneMasterFx, createDefaultMasterFx, DELAY_DIVISIONS } from '../audio/master-fx.js';

const FX_MODULES = [
  {
    id: 'eq',
    title: '2-BAND EQ',
    knobs: [
      {
        key: 'lowGain',
        label: 'LOW',
        min: -12,
        max: 12,
        defaultVal: 0,
        bipolar: true,
        step: 0.5,
        format: (v) => `${v > 0 ? '+' : ''}${Math.abs(v % 1) > 0.1 ? v.toFixed(1) : Math.round(v)}dB`,
      },
      {
        key: 'lowFreq',
        label: 'L·FRQ',
        min: 45,
        max: 400,
        defaultVal: 100,
        curve: 'log',
        format: (v) => `${Math.round(v)}Hz`,
      },
      {
        key: 'highGain',
        label: 'HIGH',
        min: -12,
        max: 12,
        defaultVal: 0,
        bipolar: true,
        step: 0.5,
        format: (v) => `${v > 0 ? '+' : ''}${Math.abs(v % 1) > 0.1 ? v.toFixed(1) : Math.round(v)}dB`,
      },
      {
        key: 'highFreq',
        label: 'H·FRQ',
        min: 1500,
        max: 12000,
        defaultVal: 6000,
        curve: 'log',
        format: (v) => `${(v / 1000).toFixed(1)}k`,
      },
    ],
  },
  {
    id: 'tape',
    title: 'TAPE',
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
    id: 'comp',
    title: 'PUNCH',
    knobs: [
      {
        key: 'threshold',
        label: 'THR',
        min: -36,
        max: 0,
        defaultVal: -16,
        step: 1,
        format: (v) => `${Math.round(v)}dB`,
      },
      {
        key: 'ratio',
        label: 'RAT',
        min: 1.5,
        max: 12,
        defaultVal: 4,
        curve: 'log',
        format: (v) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}:1`,
      },
      {
        key: 'release',
        label: 'REL',
        min: 0.03,
        max: 0.5,
        defaultVal: 0.14,
        curve: 'log',
        format: (v) => `${Math.round(v * 1000)}ms`,
      },
      {
        key: 'mix',
        label: 'MIX',
        min: 0,
        max: 1,
        defaultVal: 0.7,
        format: (v) => `${Math.round(v * 100)}%`,
      },
    ],
  },
  {
    id: 'filter',
    title: 'FILTER',
    knobs: [
      {
        key: 'cutoff',
        label: 'CUT',
        min: -1,
        max: 1,
        defaultVal: 0,
        bipolar: true,
        format: (v) =>
          Math.abs(v) < 0.025
            ? 'OPEN'
            : v < 0
              ? `LP${Math.round((1 + v) * 100)}`
              : `HP${Math.round(v * 100)}`,
      },
      {
        key: 'resonance',
        label: 'RES',
        min: 0,
        max: 1,
        defaultVal: 0.25,
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'lfoDepth',
        label: 'LFO',
        min: 0,
        max: 1,
        defaultVal: 0,
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'lfoRate',
        label: 'RATE',
        min: 0.2,
        max: 8,
        defaultVal: 1.2,
        curve: 'log',
        format: (v) => `${v.toFixed(1)}Hz`,
      },
    ],
  },
  {
    id: 'reverb',
    title: 'SPACE',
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
        key: 'size',
        label: 'SIZE',
        min: 0,
        max: 1,
        defaultVal: 0.45,
        format: (v) => (v < 0.25 ? 'ROOM' : v < 0.55 ? 'PLATE' : v < 0.82 ? 'CHMB' : 'HALL'),
      },
      {
        key: 'damp',
        label: 'DAMP',
        min: 1200,
        max: 14000,
        defaultVal: 5200,
        curve: 'log',
        format: (v) => `${(v / 1000).toFixed(1)}k`,
      },
      {
        key: 'preDelay',
        label: 'PRE',
        min: 0,
        max: 0.08,
        defaultVal: 0.018,
        format: (v) => `${Math.round(v * 1000)}ms`,
      },
    ],
  },
  {
    id: 'delay',
    title: 'DUB',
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
        key: 'division',
        label: 'TIME',
        min: 0,
        max: DELAY_DIVISIONS.length - 1,
        defaultVal: 2,
        step: 1,
        format: (v) => DELAY_DIVISIONS[Math.max(0, Math.min(DELAY_DIVISIONS.length - 1, Math.round(v)))].label,
      },
      {
        key: 'feedback',
        label: 'FDBK',
        min: 0,
        max: 0.85,
        defaultVal: 0.42,
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'tone',
        label: 'TONE',
        min: 600,
        max: 10000,
        defaultVal: 3000,
        curve: 'log',
        format: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}Hz`),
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
  if (spec.bipolar && Math.abs(val) < (spec.max - spec.min) * 0.025) {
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

export class MasterFxView {
  constructor({ containerEl, initialState, onChange }) {
    this.containerEl = containerEl;
    this.state = cloneMasterFx(initialState || createDefaultMasterFx());
    this.onChange = onChange || (() => {});
    this._moduleRefs = new Map();

    this._buildDOM();
    this.syncUI();
  }

  setState(nextState) {
    this.state = cloneMasterFx(nextState);
    this.syncUI();
  }

  _buildDOM() {
    const bgPath = describeArc(27, 27, 23, -135, 135);
    this.containerEl.innerHTML = `<div class="fx-grid" id="fx-grid"></div>`;
    const grid = this.containerEl.querySelector('#fx-grid');

    for (const mod of FX_MODULES) {
      const card = document.createElement('section');
      card.className = 'fx-card';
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

      card.innerHTML = `
        <div class="fx-header">
          <button type="button" class="fx-power-btn" id="fx-${mod.id}-power" aria-pressed="false">
            <span class="fx-led" aria-hidden="true"></span>
            <span>${mod.title}</span>
          </button>
          ${modeHtml}
        </div>
        <div class="fx-knobs"></div>
      `;

      const powerBtn = card.querySelector(`#fx-${mod.id}-power`);
      const modeBtns = Array.from(card.querySelectorAll('.fx-mode-opt'));
      const knobsWrap = card.querySelector('.fx-knobs');
      const knobMap = new Map();

      powerBtn.addEventListener('click', () => {
        this.state[mod.id].enabled = !this.state[mod.id].enabled;
        this._syncModule(mod.id);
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
        cell.className = 'knob-cell is-fx';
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
      modState[spec.key] = nextVal;
      if (!modState.enabled) {
        modState.enabled = true;
      }
      this._syncModule(modId);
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
