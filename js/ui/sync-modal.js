/**
 * Quick Drum — GitHub Shared Library Sync Modal
 * Minimal hardware settings sheet for connecting a scoped GitHub token
 * to publish/unpublish shared public drum samples across devices.
 */

import {
  clearSyncToken,
  isSyncConnected,
  loadSyncConfig,
  saveSyncConfig,
  verifyGitHubConnection,
} from '../state/github-sync.js';
import { ICONS } from './icons.js';

export class SyncModal {
  constructor({ backdropEl, onConfigChanged, onSyncNow }) {
    this.backdropEl = backdropEl;
    this.onConfigChanged = onConfigChanged || (() => {});
    this.onSyncNow = onSyncNow || (async () => {});
    this._busy = false;
    this._onConnectedCallback = null;

    this._buildDOM();
    this._bindEvents();
    this.refresh();
  }

  get isOpen() {
    return this.backdropEl.classList.contains('is-open');
  }

  _buildDOM() {
    this.backdropEl.innerHTML = `
      <div class="sync-sheet" role="dialog" aria-modal="true" aria-labelledby="sync-title">
        <div class="sync-header">
          <div class="sync-title-wrap">
            <span class="sync-led" id="sync-led" aria-hidden="true"></span>
            <h2 class="sync-title" id="sync-title">GitHub Sync</h2>
          </div>
          <button type="button" class="icon-btn" id="sync-close-btn" aria-label="Close">
            ${ICONS.close}
          </button>
        </div>

        <div class="sync-body">
          <div class="sync-status-row">
            <span class="sync-status-text" id="sync-status-text">Public Read-Only</span>
            <button type="button" class="sync-refresh-btn" id="sync-now-btn">
              ${ICONS.refresh}
              <span>Sync</span>
            </button>
          </div>

          <div class="sync-fields">
            <div class="sync-field-row">
              <label class="sync-field">
                <span class="sync-label">REPO</span>
                <input
                  type="text"
                  class="sync-input"
                  id="sync-repo-input"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  spellcheck="false"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                />
              </label>
              <label class="sync-field is-branch">
                <span class="sync-label">BRANCH</span>
                <input
                  type="text"
                  class="sync-input"
                  id="sync-branch-input"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  spellcheck="false"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                />
              </label>
            </div>

            <label class="sync-field">
              <div class="sync-label-row">
                <span class="sync-label">TOKEN</span>
                <a
                  class="sync-token-link"
                  href="https://github.com/settings/personal-access-tokens/new"
                  target="_blank"
                  rel="noopener noreferrer"
                >Create token ↗</a>
              </div>
              <input
                type="text"
                class="sync-input is-masked"
                id="sync-token-input"
                placeholder="github_pat_..."
                autocomplete="off"
                autocorrect="off"
                autocapitalize="off"
                spellcheck="false"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
              />
              <span class="sync-hint">Fine-grained PAT · Repository: quick-drum · Contents: Read &amp; write</span>
            </label>
          </div>

          <div class="sync-feedback" id="sync-feedback" aria-live="polite"></div>

          <div class="sync-actions">
            <button type="button" class="sync-btn is-danger" id="sync-disconnect-btn">Disconnect</button>
            <button type="button" class="sync-btn is-primary" id="sync-connect-btn">Connect</button>
          </div>
        </div>
      </div>
    `;

    this.ledEl = this.backdropEl.querySelector('#sync-led');
    this.closeBtn = this.backdropEl.querySelector('#sync-close-btn');
    this.statusTextEl = this.backdropEl.querySelector('#sync-status-text');
    this.syncNowBtn = this.backdropEl.querySelector('#sync-now-btn');
    this.repoInput = this.backdropEl.querySelector('#sync-repo-input');
    this.branchInput = this.backdropEl.querySelector('#sync-branch-input');
    this.tokenInput = this.backdropEl.querySelector('#sync-token-input');
    this.feedbackEl = this.backdropEl.querySelector('#sync-feedback');
    this.disconnectBtn = this.backdropEl.querySelector('#sync-disconnect-btn');
    this.connectBtn = this.backdropEl.querySelector('#sync-connect-btn');
  }

  _bindEvents() {
    this.backdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdropEl) this.close();
    });

    this.closeBtn.addEventListener('click', () => this.close());

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.close();
    });

    this.syncNowBtn.addEventListener('click', async () => {
      if (this._busy) return;
      this._setBusy(true);
      this._setFeedback('');
      try {
        const res = await this.onSyncNow();
        if (res && typeof res === 'object') {
          this._setFeedback(`Synced · ${res.sounds} sounds, ${res.presets} presets`, 'ok');
        } else {
          this._setFeedback(`Synced · ${res} shared`, 'ok');
        }
      } catch (err) {
        this._setFeedback(err.message || 'Sync failed', 'err');
      } finally {
        this._setBusy(false);
      }
    });

    this.connectBtn.addEventListener('click', async () => {
      if (this._busy) return;
      const candidate = {
        repo: this.repoInput.value.trim(),
        branch: this.branchInput.value.trim() || 'main',
        token: this.tokenInput.value.trim(),
      };

      if (!candidate.token) {
        this._setFeedback('Paste a GitHub token to publish', 'err');
        this.tokenInput.focus();
        return;
      }

      this._setBusy(true);
      this._setFeedback('');
      try {
        const info = await verifyGitHubConnection(candidate);
        const saved = saveSyncConfig({
          repo: info.fullName,
          branch: candidate.branch || info.defaultBranch,
          token: candidate.token,
        });
        this.refresh();
        this.onConfigChanged(saved);
        await this.onSyncNow();
        this._setFeedback(`Connected · ${saved.repo}`, 'ok');

        const cb = this._onConnectedCallback;
        this._onConnectedCallback = null;
        if (cb) {
          this.close();
          cb();
        }
      } catch (err) {
        this._setFeedback(err.message || 'Connection failed', 'err');
      } finally {
        this._setBusy(false);
      }
    });

    this.disconnectBtn.addEventListener('click', () => {
      const saved = clearSyncToken();
      this.tokenInput.value = '';
      this._setFeedback('');
      this.refresh();
      this.onConfigChanged(saved);
    });
  }

  _setBusy(busy) {
    this._busy = busy;
    this.connectBtn.disabled = busy;
    this.syncNowBtn.disabled = busy;
    this.syncNowBtn.classList.toggle('is-busy', busy);
  }

  _setFeedback(msg, tone = '') {
    this.feedbackEl.textContent = msg;
    this.feedbackEl.className = `sync-feedback${tone ? ` is-${tone}` : ''}`;
  }

  refresh() {
    const cfg = loadSyncConfig();
    const connected = isSyncConnected(cfg);

    this.repoInput.value = cfg.repo;
    this.branchInput.value = cfg.branch;
    if (this.isOpen) {
      if (document.activeElement !== this.tokenInput) {
        this.tokenInput.value = cfg.token;
      }
    } else {
      this.tokenInput.value = '';
    }

    this.ledEl.classList.toggle('is-connected', connected);
    this.statusTextEl.textContent = connected ? `Connected · ${cfg.repo}` : 'Public Read-Only';
    this.disconnectBtn.hidden = !connected;
    this.connectBtn.textContent = connected ? 'Update' : 'Connect';
  }

  open({ onConnected = null } = {}) {
    this._onConnectedCallback = onConnected;
    this._setFeedback('');
    this.backdropEl.classList.add('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'false');
    this.refresh();
  }

  close() {
    this._onConnectedCallback = null;
    this.backdropEl.classList.remove('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'true');
    this.tokenInput.value = '';
  }
}
