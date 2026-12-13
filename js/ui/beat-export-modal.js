/**
 * Quick Drum — Save / Resample Beat Modal
 *
 * Lets the user choose between:
 *   1. Saving the full rendered beat to their device as a seamless .WAV file
 *   2. Resampling 1 full loop cycle directly onto any of the 9 pads (with an
 *      inline warning + override confirmation if the target pad is occupied,
 *      initializing the pad's parameters and clearing its sequencer/looper hits
 *      for clean multi-layer beat stacking).
 */

import {
  isPadPublic,
  MAX_SOUND_NAME_LEN,
  PAD_COLORS,
  PAD_DISPLAY_NUMBERS,
} from '../state/presets.js';
import { ICONS } from './icons.js';

export class BeatExportModal {
  constructor({ backdropEl, getPads, onDownloadWav, onResampleToPad }) {
    this.backdropEl = backdropEl;
    this.getPads = getPads;
    this.onDownloadWav = onDownloadWav;
    this.onResampleToPad = onResampleToPad;

    this._pendingOverridePad = null;
    this._isBusy = false;
    this._session = null; // { bpm, duration, cycles, fallbackName }

    this._buildDOM();
    this._bindEvents();
  }

  get isOpen() {
    return this.backdropEl.classList.contains('is-open');
  }

  _buildDOM() {
    this.backdropEl.innerHTML = `
      <div class="save-sheet" role="dialog" aria-modal="true" aria-labelledby="beat-export-name">
        <div class="save-sheet-header">
          <input
            type="text"
            id="beat-export-name"
            class="save-name-input"
            maxlength="${MAX_SOUND_NAME_LEN}"
            placeholder="BEAT NAME"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            data-lpignore="true"
            data-1p-ignore="true"
            data-bwignore="true"
            data-form-type="other"
          />
          <button type="button" class="icon-btn" id="beat-export-close-btn" aria-label="Close">
            ${ICONS.close}
          </button>
        </div>

        <div class="save-sheet-body">
          <div class="save-pad-section">
            <div class="save-section-head">
              <span class="save-section-label">SAVE TO DEVICE</span>
              <span class="save-section-meta" id="beat-export-meta"></span>
            </div>
            <button type="button" class="save-dest-btn is-full" id="beat-download-wav-btn">
              ${ICONS.exportWav}
              <span id="beat-download-wav-label">Save .WAV to Device</span>
            </button>
          </div>

          <div class="save-pad-section">
            <div class="save-section-head">
              <span class="save-section-label">RESAMPLE TO PAD</span>
              <span class="save-section-meta">1 LOOP · RESETS PAD</span>
            </div>
            <div class="mini-pad-grid" id="beat-mini-pad-grid"></div>

            <div class="override-bar" id="beat-override-bar" aria-live="polite">
              <span class="override-text" id="beat-override-text"></span>
              <div class="override-actions">
                <button type="button" class="override-btn" id="beat-override-cancel">Cancel</button>
                <button type="button" class="override-btn is-confirm" id="beat-override-confirm">Override</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.nameInput = this.backdropEl.querySelector('#beat-export-name');
    this.closeBtn = this.backdropEl.querySelector('#beat-export-close-btn');
    this.metaEl = this.backdropEl.querySelector('#beat-export-meta');
    this.downloadWavBtn = this.backdropEl.querySelector('#beat-download-wav-btn');
    this.downloadWavLabel = this.backdropEl.querySelector('#beat-download-wav-label');
    this.miniPadGrid = this.backdropEl.querySelector('#beat-mini-pad-grid');
    this.overrideBar = this.backdropEl.querySelector('#beat-override-bar');
    this.overrideText = this.backdropEl.querySelector('#beat-override-text');
    this.overrideCancelBtn = this.backdropEl.querySelector('#beat-override-cancel');
    this.overrideConfirmBtn = this.backdropEl.querySelector('#beat-override-confirm');
  }

  _bindEvents() {
    this.backdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdropEl && !this._isBusy) {
        this.close();
      }
    });

    this.closeBtn.addEventListener('click', () => {
      if (!this._isBusy) this.close();
    });

    this.downloadWavBtn.addEventListener('click', async () => {
      if (this._isBusy || !this.onDownloadWav) return;
      const name = this._getCleanName();
      this._setBusy(true, 'download');
      try {
        await this.onDownloadWav(name);
      } finally {
        this._setBusy(false);
      }
    });

    this.overrideCancelBtn.addEventListener('click', () => {
      if (this._isBusy) return;
      this._clearPendingOverride();
    });

    this.overrideConfirmBtn.addEventListener('click', async () => {
      if (this._isBusy || this._pendingOverridePad === null || !this.onResampleToPad) return;
      const targetIdx = this._pendingOverridePad;
      const name = this._getCleanName();
      await this._runResampleToPad(targetIdx, name);
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen && !this._isBusy) {
        this.close();
      }
    });
  }

  async _runResampleToPad(padIndex, name) {
    this._setBusy(true, 'pad', padIndex);
    let ok = false;
    try {
      ok = Boolean(await this.onResampleToPad(padIndex, name));
    } finally {
      this._setBusy(false);
    }
    if (ok) {
      this.close();
    } else {
      this._renderMiniPadGrid();
    }
  }

  _setBusy(busy, mode = null, padIndex = null) {
    this._isBusy = Boolean(busy);
    this.closeBtn.disabled = this._isBusy;
    this.nameInput.disabled = this._isBusy;
    this.downloadWavBtn.disabled = this._isBusy;
    this.overrideCancelBtn.disabled = this._isBusy;
    this.overrideConfirmBtn.disabled = this._isBusy;

    for (const btn of this.miniPadGrid.querySelectorAll('.mini-pad')) {
      btn.disabled = this._isBusy;
      const isTarget = this._isBusy && mode === 'pad' && Number(btn.dataset.padIndex) === padIndex;
      btn.classList.toggle('is-busy', isTarget);
    }

    if (this._isBusy && mode === 'download') {
      this.downloadWavBtn.classList.add('is-busy');
      this.downloadWavBtn.innerHTML = `${ICONS.spinner}<span>Rendering .WAV...</span>`;
    } else {
      this.downloadWavBtn.classList.remove('is-busy');
      const cycles = this._session?.cycles || 1;
      const label = cycles > 1 ? `Save .WAV to Device (${cycles}×)` : 'Save .WAV to Device';
      this.downloadWavBtn.innerHTML = `${ICONS.exportWav}<span id="beat-download-wav-label">${label}</span>`;
      this.downloadWavLabel = this.backdropEl.querySelector('#beat-download-wav-label');
    }

    this.overrideConfirmBtn.textContent =
      this._isBusy && mode === 'pad' ? 'Sampling...' : 'Override';
  }

  _getCleanName() {
    const fallback = this._session?.fallbackName || 'BEAT LOOP';
    return (
      (this.nameInput.value || fallback)
        .trim()
        .slice(0, MAX_SOUND_NAME_LEN)
        .toUpperCase() || fallback
    );
  }

  open({ bpm = 116, duration = 0, cycles = 1, defaultName = null } = {}) {
    const safeBpm = Math.round(Number(bpm) || 116);
    const safeCycles = cycles === 2 || cycles === 4 ? cycles : 1;
    const fallbackName = `BEAT ${safeBpm}BPM`;
    const cleanName =
      (defaultName || fallbackName).trim().slice(0, MAX_SOUND_NAME_LEN).toUpperCase() ||
      fallbackName;

    this._session = {
      bpm: safeBpm,
      duration: Math.max(0, Number(duration) || 0),
      cycles: safeCycles,
      fallbackName,
    };

    this._clearPendingOverride();
    this.nameInput.value = cleanName;
    const durText = this._session.duration > 0 ? `${this._session.duration.toFixed(1)}S` : '';
    const cycleText = safeCycles > 1 ? ` · ${safeCycles}×` : '';
    this.metaEl.textContent = `${safeBpm} BPM${durText ? ` · ${durText}` : ''}${cycleText}`;
    this._setBusy(false);
    this._renderMiniPadGrid();

    this.backdropEl.classList.add('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'false');
    return true;
  }

  close() {
    if (this._isBusy) return;
    this._clearPendingOverride();
    this.backdropEl.classList.remove('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'true');
  }

  _clearPendingOverride() {
    this._pendingOverridePad = null;
    this.overrideBar.classList.remove('is-visible');
    const prev = this.miniPadGrid.querySelector('.is-pending');
    if (prev) prev.classList.remove('is-pending');
  }

  _renderMiniPadGrid() {
    const pads = this.getPads();
    this.miniPadGrid.innerHTML = '';

    for (let i = 0; i < 9; i++) {
      const pad = pads[i];
      const loaded = pad && pad.sourceType !== 'empty';
      const isPublic = isPadPublic(pad);
      const displayNum = String(PAD_DISPLAY_NUMBERS[i]).padStart(2, '0');
      const colorSpec = PAD_COLORS.find((c) => c.id === pad?.color) || PAD_COLORS[0];

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mini-pad${loaded ? ' is-occupied' : ''}`;
      btn.dataset.padIndex = String(i);
      btn.style.setProperty('--pad-led', `var(${colorSpec.cssVar})`);
      btn.setAttribute(
        'aria-label',
        loaded
          ? `Resample onto Pad ${displayNum} ${pad.name || ''}${isPublic ? ', public' : ''}`
          : `Resample onto empty Pad ${displayNum}`
      );

      btn.innerHTML = `
        <span class="mini-pad-top">
          <span class="mini-pad-num">${displayNum}</span>
          <span class="mini-pad-status">
            ${isPublic ? `<span class="mini-pad-cloud" aria-hidden="true">${ICONS.publicCloud}</span>` : ''}
            <span class="mini-pad-led"></span>
          </span>
        </span>
        <span class="mini-pad-name"></span>
      `;
      btn.querySelector('.mini-pad-name').textContent = loaded ? pad.name || '' : '';

      btn.addEventListener('click', async () => {
        if (this._isBusy) return;
        if (loaded) {
          this._clearPendingOverride();
          this._pendingOverridePad = i;
          btn.classList.add('is-pending');
          this.overrideText.textContent = `Replace ${displayNum} ${pad.name || 'PAD'}? Resets pad & steps`;
          this.overrideBar.classList.add('is-visible');
        } else {
          this._clearPendingOverride();
          const name = this._getCleanName();
          await this._runResampleToPad(i, name);
        }
      });

      this.miniPadGrid.appendChild(btn);
    }
  }
}
