/**
 * Quick Drum — Shared Sound Save Modal
 *
 * Unified save workflow used by both Drum Synth and Sample Combiner:
 *   - Editable sound name & auto-inferred Sound Library category
 *   - Download .WAV, Save Private, Publish Public (with SHA-256 deduplication)
 *   - Direct 3x3 Mini Pad Assignment with inline overwrite confirmation
 */

import {
  inferSoundCategory,
  isPadPublic,
  MAX_SOUND_NAME_LEN,
  PAD_COLORS,
  PAD_DISPLAY_NUMBERS,
  SOUND_CATEGORIES,
} from '../state/presets.js';
import { ICONS } from './icons.js';

export class SoundSaveModal {
  constructor({
    backdropEl,
    getPads,
    onDownloadWav,
    onSaveToLibrary,
    onPublishPublic,
    onSaveToPad,
  }) {
    this.backdropEl = backdropEl;
    this.getPads = getPads;
    this.onDownloadWav = onDownloadWav;
    this.onSaveToLibrary = onSaveToLibrary;
    this.onPublishPublic = onPublishPublic;
    this.onSaveToPad = onSaveToPad;

    this._pendingOverridePad = null;
    this._isPublishing = false;
    this._savedForBuffer = null;
    this._session = null; // { getBuffer, fallbackName, onNameChange }

    this._buildDOM();
    this._bindEvents();
  }

  get isOpen() {
    return this.backdropEl.classList.contains('is-open');
  }

  _buildDOM() {
    this.backdropEl.innerHTML = `
      <div class="save-sheet" role="dialog" aria-modal="true" aria-labelledby="sound-save-name">
        <div class="save-sheet-header">
          <input
            type="text"
            id="sound-save-name"
            class="save-name-input"
            maxlength="${MAX_SOUND_NAME_LEN}"
            placeholder="SOUND NAME"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            data-lpignore="true"
            data-1p-ignore="true"
            data-bwignore="true"
            data-form-type="other"
          />
          <select class="cat-select is-modal" id="sound-save-category" aria-label="Sound Category">
            ${SOUND_CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('')}
          </select>
          <button type="button" class="icon-btn" id="sound-save-close-btn" aria-label="Close">
            ${ICONS.close}
          </button>
        </div>

        <div class="save-sheet-body">
          <div class="save-direct-actions">
            <button type="button" class="save-dest-btn" id="sound-download-wav-btn">
              ${ICONS.exportWav}
              <span>Download .WAV</span>
            </button>
            <button type="button" class="save-dest-btn" id="sound-save-library-btn">
              ${ICONS.plus}
              <span>Save Private</span>
            </button>
            <button type="button" class="save-dest-btn is-public-dest" id="sound-publish-public-btn">
              ${ICONS.cloudUpload}
              <span>Publish Public</span>
            </button>
          </div>

          <div class="save-pad-section">
            <div class="save-section-head">
              <span class="save-section-label" id="sound-pad-section-label">ASSIGN TO PAD</span>
              <span class="save-section-meta" id="sound-pad-section-meta"></span>
            </div>
            <div class="mini-pad-grid" id="sound-mini-pad-grid"></div>

            <div class="override-bar" id="sound-override-bar" aria-live="polite">
              <span class="override-text" id="sound-override-text"></span>
              <div class="override-actions">
                <button type="button" class="override-btn" id="sound-override-cancel">Cancel</button>
                <button type="button" class="override-btn is-confirm" id="sound-override-confirm">Override</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.saveNameInput = this.backdropEl.querySelector('#sound-save-name');
    this.saveCategorySelect = this.backdropEl.querySelector('#sound-save-category');
    this.saveCloseBtn = this.backdropEl.querySelector('#sound-save-close-btn');
    this.downloadWavBtn = this.backdropEl.querySelector('#sound-download-wav-btn');
    this.saveLibraryBtn = this.backdropEl.querySelector('#sound-save-library-btn');
    this.publishPublicBtn = this.backdropEl.querySelector('#sound-publish-public-btn');
    this.padSectionLabelEl = this.backdropEl.querySelector('#sound-pad-section-label');
    this.padSectionMetaEl = this.backdropEl.querySelector('#sound-pad-section-meta');
    this.miniPadGrid = this.backdropEl.querySelector('#sound-mini-pad-grid');
    this.overrideBar = this.backdropEl.querySelector('#sound-override-bar');
    this.overrideText = this.backdropEl.querySelector('#sound-override-text');
    this.overrideCancelBtn = this.backdropEl.querySelector('#sound-override-cancel');
    this.overrideConfirmBtn = this.backdropEl.querySelector('#sound-override-confirm');
  }

  _bindEvents() {
    this.backdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdropEl) {
        this.close();
      }
    });

    this.saveCloseBtn.addEventListener('click', () => this.close());

    this.saveNameInput.addEventListener('input', () => {
      const upper = this.saveNameInput.value.toUpperCase();
      if (this._session?.onNameChange) {
        this._session.onNameChange(upper);
      }
    });

    this.downloadWavBtn.addEventListener('click', async () => {
      const buf = this._resolveBuffer();
      if (!buf) return;
      const name = this._getCleanSoundName();
      await this.onDownloadWav(buf, name);
    });

    this.saveLibraryBtn.addEventListener('click', async () => {
      const buf = this._resolveBuffer();
      if (!buf) return;
      const name = this._getCleanSoundName();
      const category = this.saveCategorySelect.value;
      const res = await this.onSaveToLibrary(buf, name, category, this._getSavedMeta(buf));
      if (res && typeof res === 'object') {
        this._recordSavedMeta(buf, res);
      }
    });

    this.publishPublicBtn.addEventListener('click', async () => {
      if (this._isPublishing || !this.onPublishPublic) return;
      const buf = this._resolveBuffer();
      if (!buf) return;
      const name = this._getCleanSoundName();
      const category = this.saveCategorySelect.value;
      this._isPublishing = true;
      this.publishPublicBtn.disabled = true;
      this.publishPublicBtn.classList.add('is-busy');
      this.publishPublicBtn.innerHTML = `${ICONS.spinner}<span>Publishing</span>`;
      try {
        const published = await this.onPublishPublic(buf, name, category, this._getSavedMeta(buf));
        if (published && typeof published === 'object' && published.id) {
          this._recordSavedMeta(buf, { publicEntry: published, localSampleId: null });
        }
      } finally {
        this._isPublishing = false;
        this.publishPublicBtn.disabled = false;
        this.publishPublicBtn.classList.remove('is-busy');
        this.publishPublicBtn.innerHTML = `${ICONS.cloudUpload}<span>Publish Public</span>`;
      }
    });

    this.overrideCancelBtn.addEventListener('click', () => {
      this._clearPendingOverride();
    });

    this.overrideConfirmBtn.addEventListener('click', async () => {
      if (this._pendingOverridePad === null) return;
      const targetIdx = this._pendingOverridePad;
      const buf = this._resolveBuffer();
      if (!buf) return;
      const name = this._getCleanSoundName();
      this._clearPendingOverride();
      const res = await this.onSaveToPad(targetIdx, buf, name, this._getSavedMeta(buf));
      if (res && typeof res === 'object') {
        this._recordSavedMeta(buf, res);
      }
      this.close();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        this.close();
      }
    });
  }

  _resolveBuffer() {
    if (!this._session || typeof this._session.getBuffer !== 'function') return null;
    return this._session.getBuffer();
  }

  _getCleanSoundName() {
    const fallback = this._session?.fallbackName || 'NEW DRUM';
    return (
      (this.saveNameInput.value || fallback)
        .trim()
        .slice(0, MAX_SOUND_NAME_LEN)
        .toUpperCase() || fallback
    );
  }

  open({
    getBuffer,
    defaultName = 'NEW DRUM',
    fallbackName = 'NEW DRUM',
    padSectionLabel = 'ASSIGN TO PAD',
    padSectionMeta = '',
    onNameChange = null,
  }) {
    this._session = { getBuffer, fallbackName, onNameChange };
    const buf = this._resolveBuffer();
    if (!buf) return false;

    this._clearPendingOverride();
    const cleanName =
      (defaultName || fallbackName).trim().slice(0, MAX_SOUND_NAME_LEN).toUpperCase() ||
      fallbackName;
    this.saveNameInput.value = cleanName;
    this.saveCategorySelect.value = inferSoundCategory(cleanName);
    if (this.padSectionLabelEl) {
      this.padSectionLabelEl.textContent = padSectionLabel || 'ASSIGN TO PAD';
    }
    if (this.padSectionMetaEl) {
      this.padSectionMetaEl.textContent = padSectionMeta || '';
    }
    this._renderMiniPadGrid();
    this.backdropEl.classList.add('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'false');
    return true;
  }

  close() {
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
        loaded ? `Pad ${displayNum} ${pad.name || ''}${isPublic ? ', public' : ''}` : `Pad ${displayNum} empty`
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
        if (loaded) {
          this._clearPendingOverride();
          this._pendingOverridePad = i;
          btn.classList.add('is-pending');
          this.overrideText.textContent = `Replace ${displayNum} ${pad.name || 'PAD'}?`;
          this.overrideBar.classList.add('is-visible');
        } else {
          this._clearPendingOverride();
          const buf = this._resolveBuffer();
          if (!buf) return;
          const name = this._getCleanSoundName();
          const res = await this.onSaveToPad(i, buf, name, this._getSavedMeta(buf));
          if (res && typeof res === 'object') {
            this._recordSavedMeta(buf, res);
          }
          this.close();
        }
      });

      this.miniPadGrid.appendChild(btn);
    }
  }

  _getSavedMeta(buf) {
    if (!buf || !this._savedForBuffer || this._savedForBuffer.buffer !== buf) {
      return null;
    }
    return {
      publicEntry: this._savedForBuffer.publicEntry || null,
      localSampleId: this._savedForBuffer.localSampleId || null,
    };
  }

  _recordSavedMeta(buf, patch) {
    if (!buf || !patch) return;
    const prev =
      this._savedForBuffer && this._savedForBuffer.buffer === buf
        ? this._savedForBuffer
        : { buffer: buf, publicEntry: null, localSampleId: null };
    this._savedForBuffer = {
      buffer: buf,
      publicEntry: 'publicEntry' in patch ? patch.publicEntry : prev.publicEntry,
      localSampleId: 'localSampleId' in patch ? patch.localSampleId : prev.localSampleId,
    };
  }
}
