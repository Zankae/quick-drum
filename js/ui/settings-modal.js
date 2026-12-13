/**
 * Quick Drum — Settings Sheet & Visual Gesture/Navigation Help Infographic
 *
 * Page 1 (Settings):
 *  - Prominent yellow HELP button -> Page 2 (Visual Gesture Infographic)
 *  - Play & Feel: Pad Velocity (Dynamic / Fixed 100%), Hold Speed (Fast / Normal / Slow), Haptics (On / Off)
 *  - Audio & Export: Metronome Volume (Low / Med / High), WAV Export Loops (1× / 2× / 4×)
 *  - Interface: Theme (Dark / Light), Sequencer Grid (Auto / 8 / 16 steps)
 *  - Sync & App: Library stats, GitHub Sync shortcut, safe Refresh App cache reload
 *
 * Page 2 (Help Infographic):
 *  - Concise, visual-first hardware diagram sheet covering every gesture and control.
 */

import { ICONS } from './icons.js';

const SETTINGS_STORAGE_KEY = 'quick-drum-settings';
export const APP_BUILD_TAG = 'v34';

export const DEFAULT_SETTINGS = Object.freeze({
  velocityMode: 'dynamic', // 'dynamic' | 'fixed'
  holdSpeed: 'normal', // 'fast' (350/700ms) | 'normal' (450/900ms) | 'slow' (700/1400ms)
  haptics: true,
  metronomeLevel: 'med', // 'low' | 'med' | 'high'
  exportCycles: 1, // 1 | 2 | 4
  seqGrid: 'auto', // 'auto' | '8' | '16'
});

export function getHoldTimings(holdSpeed = 'normal') {
  if (holdSpeed === 'fast') {
    return { delayMs: 120, dragUnlockMs: 350, editMs: 700 };
  }
  if (holdSpeed === 'slow') {
    return { delayMs: 170, dragUnlockMs: 700, editMs: 1400 };
  }
  return { delayMs: 140, dragUnlockMs: 450, editMs: 900 };
}

export function getMetronomeGain(level = 'med') {
  if (level === 'low') return 0.45;
  if (level === 'high') return 1.3;
  return 0.85;
}

export function loadAppSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      velocityMode: parsed.velocityMode === 'fixed' ? 'fixed' : 'dynamic',
      holdSpeed:
        parsed.holdSpeed === 'fast' || parsed.holdSpeed === 'slow' ? parsed.holdSpeed : 'normal',
      haptics: parsed.haptics !== false,
      metronomeLevel:
        parsed.metronomeLevel === 'low' || parsed.metronomeLevel === 'high'
          ? parsed.metronomeLevel
          : 'med',
      exportCycles: parsed.exportCycles === 2 || parsed.exportCycles === 4 ? parsed.exportCycles : 1,
      seqGrid: parsed.seqGrid === '8' || parsed.seqGrid === '16' ? parsed.seqGrid : 'auto',
    };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveAppSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch (_) {}
}

export class SettingsModal {
  constructor({
    backdropEl,
    settings,
    getTheme,
    getStats,
    onSettingsChange,
    onSetTheme,
    onOpenSync,
    onRefreshApp,
  }) {
    this.backdropEl = backdropEl;
    this.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    this.getTheme = getTheme || (() => 'dark');
    this.getStats = getStats || (async () => ({ presets: 0, sounds: 0, samples: 0, syncConnected: false }));
    this.onSettingsChange = onSettingsChange || (() => {});
    this.onSetTheme = onSetTheme || (() => {});
    this.onOpenSync = onOpenSync || (() => {});
    this.onRefreshApp = onRefreshApp || (async () => {});

    this._page = 'settings'; // 'settings' | 'help'
    this._refreshArmed = false;
    this._refreshArmTimer = null;

    this._buildDOM();
    this._bindEvents();
    this._syncUI();
  }

  get isOpen() {
    return this.backdropEl.classList.contains('is-open');
  }

  _buildDOM() {
    this.backdropEl.innerHTML = `
      <div class="settings-sheet" id="settings-sheet" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div class="settings-header">
          <div class="settings-head-left">
            <button type="button" class="settings-back-btn" id="settings-back-btn" hidden>
              ${ICONS.chevronLeft}
              <span>SETTINGS</span>
            </button>
            <div class="settings-title-wrap" id="settings-title-wrap">
              <span class="settings-title-icon" id="settings-title-icon" aria-hidden="true">${ICONS.settings}</span>
              <h2 class="settings-title" id="settings-title">Settings</h2>
            </div>
          </div>
          <button type="button" class="icon-btn" id="settings-close-btn" aria-label="Close">
            ${ICONS.close}
          </button>
        </div>

        <!-- Page 1: Hardware Settings -->
        <div class="settings-body" id="settings-page">
          <button type="button" class="settings-help-btn" id="settings-help-btn">
            <span class="settings-help-left">
              <span class="settings-help-icon" aria-hidden="true">${ICONS.help}</span>
              <span class="settings-help-label">HELP</span>
            </span>
            <span class="settings-help-sub">GESTURE &amp; NAV GUIDE &rarr;</span>
          </button>

          <div class="settings-section">
            <div class="settings-section-title">PLAY &amp; FEEL</div>

            <div class="settings-row">
              <div class="settings-row-info">
                <span class="settings-row-name">Pad Velocity</span>
                <span class="settings-row-hint">Touch dynamics or full 100% punch</span>
              </div>
              <div class="settings-seg" data-setting="velocityMode" role="group" aria-label="Pad Velocity">
                <button type="button" class="settings-seg-btn" data-val="dynamic">DYN</button>
                <button type="button" class="settings-seg-btn" data-val="fixed">100%</button>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <span class="settings-row-name">Pad Hold Speed</span>
                <span class="settings-row-hint" id="settings-hold-hint">Move 450ms · Edit 900ms</span>
              </div>
              <div class="settings-seg" data-setting="holdSpeed" role="group" aria-label="Pad Hold Speed">
                <button type="button" class="settings-seg-btn" data-val="fast">FAST</button>
                <button type="button" class="settings-seg-btn" data-val="normal">NORM</button>
                <button type="button" class="settings-seg-btn" data-val="slow">SLOW</button>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <span class="settings-row-name">Haptic Feedback</span>
                <span class="settings-row-hint">Tactile buzz on hold gestures</span>
              </div>
              <div class="settings-seg" data-setting="haptics" role="group" aria-label="Haptic Feedback">
                <button type="button" class="settings-seg-btn" data-val="true">ON</button>
                <button type="button" class="settings-seg-btn" data-val="false">OFF</button>
              </div>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-section-title">AUDIO &amp; EXPORT</div>

            <div class="settings-row">
              <div class="settings-row-info">
                <span class="settings-row-name">Metronome Level</span>
                <span class="settings-row-hint">Click track loudness</span>
              </div>
              <div class="settings-seg" data-setting="metronomeLevel" role="group" aria-label="Metronome Level">
                <button type="button" class="settings-seg-btn" data-val="low">LOW</button>
                <button type="button" class="settings-seg-btn" data-val="med">MED</button>
                <button type="button" class="settings-seg-btn" data-val="high">HIGH</button>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <span class="settings-row-name">WAV Export Length</span>
                <span class="settings-row-hint">Seamless loop cycles baked to file</span>
              </div>
              <div class="settings-seg" data-setting="exportCycles" role="group" aria-label="WAV Export Length">
                <button type="button" class="settings-seg-btn" data-val="1">1×</button>
                <button type="button" class="settings-seg-btn" data-val="2">2×</button>
                <button type="button" class="settings-seg-btn" data-val="4">4×</button>
              </div>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-section-title">INTERFACE</div>

            <div class="settings-row">
              <div class="settings-row-info">
                <span class="settings-row-name">Appearance</span>
                <span class="settings-row-hint">Obsidian Dark or Braun Light</span>
              </div>
              <div class="settings-seg" id="settings-theme-seg" role="group" aria-label="Theme">
                <button type="button" class="settings-seg-btn" data-theme-val="dark">DARK</button>
                <button type="button" class="settings-seg-btn" data-theme-val="light">LIGHT</button>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <span class="settings-row-name">Sequencer Columns</span>
                <span class="settings-row-hint">Steps shown per bar page</span>
              </div>
              <div class="settings-seg" data-setting="seqGrid" role="group" aria-label="Sequencer Columns">
                <button type="button" class="settings-seg-btn" data-val="auto">AUTO</button>
                <button type="button" class="settings-seg-btn" data-val="8">8</button>
                <button type="button" class="settings-seg-btn" data-val="16">16</button>
              </div>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-section-title">SYNC &amp; SYSTEM</div>

            <div class="settings-stats-strip">
              <div class="settings-stat">
                <span class="settings-stat-val" id="stat-presets">—</span>
                <span class="settings-stat-lbl">PRESETS</span>
              </div>
              <div class="settings-stat">
                <span class="settings-stat-val" id="stat-sounds">—</span>
                <span class="settings-stat-lbl">SOUNDS</span>
              </div>
              <div class="settings-stat">
                <span class="settings-stat-val" id="stat-samples">—</span>
                <span class="settings-stat-lbl">CACHED</span>
              </div>
              <div class="settings-stat">
                <span class="settings-stat-val">${APP_BUILD_TAG}</span>
                <span class="settings-stat-lbl">BUILD</span>
              </div>
            </div>

            <div class="settings-actions-row">
              <button type="button" class="settings-action-btn" id="settings-open-sync-btn">
                <span class="settings-sync-dot" id="settings-sync-dot" aria-hidden="true"></span>
                <span id="settings-sync-label">GITHUB SYNC</span>
              </button>
              <button type="button" class="settings-action-btn" id="settings-refresh-btn">
                ${ICONS.refresh}
                <span id="settings-refresh-label">UPDATE APP</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Page 2: Visual Gesture & Navigation Infographic -->
        <div class="help-body" id="help-page" hidden>
          <!-- 1. Top Bar Visual Map -->
          <div class="help-section">
            <div class="help-section-label">TOP BAR</div>
            <div class="help-topbar-diagram">
              <div class="help-tb-item">
                <svg class="help-mini-svg" viewBox="0 0 36 28" aria-hidden="true">
                  <rect x="4" y="2" width="28" height="24" rx="5" class="hd-well"/>
                  <rect x="9" y="6" width="4" height="4" rx="1" class="hd-muted"/>
                  <rect x="16" y="6" width="4" height="4" rx="1" class="hd-amber"/>
                  <rect x="23" y="6" width="4" height="4" rx="1" class="hd-muted"/>
                  <rect x="9" y="12" width="4" height="4" rx="1" class="hd-amber"/>
                  <rect x="16" y="12" width="4" height="4" rx="1" class="hd-amber"/>
                  <rect x="23" y="12" width="4" height="4" rx="1" class="hd-muted"/>
                  <rect x="9" y="18" width="4" height="4" rx="1" class="hd-amber"/>
                  <rect x="16" y="18" width="4" height="4" rx="1" class="hd-amber"/>
                  <rect x="23" y="18" width="4" height="4" rx="1" class="hd-amber"/>
                </svg>
                <strong>PADS</strong>
                <span>Amber = loaded</span>
              </div>
              <div class="help-tb-item">
                <svg class="help-mini-svg" viewBox="0 0 36 28" aria-hidden="true">
                  <rect x="4" y="2" width="28" height="24" rx="5" class="hd-well"/>
                  <path d="M9 14c2.5-6.5 5-6.5 7.5 0s5 6.5 7.5 0 2.5-4 3-2" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>
                </svg>
                <strong>SYNTH</strong>
                <span>3-Osc creator</span>
              </div>
              <div class="help-tb-item">
                <svg class="help-mini-svg" viewBox="0 0 36 28" aria-hidden="true">
                  <rect x="4" y="2" width="28" height="24" rx="5" class="hd-well"/>
                  <circle cx="15" cy="14" r="5.5" fill="none" stroke="var(--accent)" stroke-width="1.9"/>
                  <circle cx="21" cy="14" r="5.5" fill="none" stroke="var(--led-steel)" stroke-width="1.9"/>
                </svg>
                <strong>COMBINE</strong>
                <span>Layer 2 sounds</span>
              </div>
              <div class="help-tb-item">
                <svg class="help-mini-svg" viewBox="0 0 36 28" aria-hidden="true">
                  <rect x="4" y="2" width="28" height="24" rx="5" class="hd-well"/>
                  <circle cx="11" cy="8" r="1.7" class="hd-amber"/>
                  <circle cx="15.7" cy="8" r="1.7" class="hd-muted"/>
                  <circle cx="20.3" cy="8" r="1.7" class="hd-amber"/>
                  <circle cx="25" cy="8" r="1.7" class="hd-amber"/>
                  <text x="18" y="20" text-anchor="middle" class="hd-txt">FX</text>
                </svg>
                <strong>MASTER FX</strong>
                <span>Tap open · Hold bypass</span>
              </div>
              <div class="help-tb-item">
                <svg class="help-mini-svg" viewBox="0 0 36 28" aria-hidden="true">
                  <rect x="2" y="5" width="32" height="18" rx="9" class="hd-well"/>
                  <circle cx="9.5" cy="14" r="2.2" class="hd-amber"/>
                  <rect x="14" y="12.5" width="11" height="3" rx="1.5" class="hd-ink"/>
                  <path d="M27.5 13l2 2 2-2" fill="none" stroke="var(--ink-secondary)" stroke-width="1.5" stroke-linecap="round"/>
                </svg>
                <strong>PRESETS</strong>
                <span>Dot = unsaved</span>
              </div>
            </div>
          </div>

          <!-- 2. Pad Gestures -->
          <div class="help-section">
            <div class="help-section-label">PAD GESTURES</div>
            <div class="help-grid is-3">
              <div class="help-card">
                <svg class="help-diagram" viewBox="0 0 110 64" aria-hidden="true">
                  <rect x="31" y="10" width="48" height="44" rx="9" class="hd-pad"/>
                  <rect x="65" y="16" width="8" height="3" rx="1.5" class="hd-amber"/>
                  <circle cx="55" cy="34" r="10" class="hd-ring-soft"/>
                  <circle cx="55" cy="34" r="4.5" class="hd-amber"/>
                </svg>
                <div class="help-card-title">TAP PAD</div>
                <div class="help-card-sub">Trigger hit</div>
              </div>

              <div class="help-card">
                <svg class="help-diagram" viewBox="0 0 110 64" aria-hidden="true">
                  <rect x="10" y="14" width="34" height="34" rx="7" class="hd-pad-dash"/>
                  <rect x="34" y="8" width="34" height="34" rx="7" class="hd-pad-lift"/>
                  <path d="M49 25h22m-4-4 4 4-4 4" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  <rect x="78" y="14" width="22" height="34" rx="6" class="hd-trash"/>
                  <path d="M84 27h10M87 27v-2h4v2M85.5 27l.7 9h5.6l.7-9" fill="none" stroke="var(--signal-rec)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <div class="help-card-title">HOLD BUZZ &rarr; DRAG</div>
                <div class="help-card-sub">Swap · Drop out = Clear</div>
              </div>

              <div class="help-card">
                <svg class="help-diagram" viewBox="0 0 110 64" aria-hidden="true">
                  <rect x="31" y="10" width="48" height="44" rx="9" class="hd-pad"/>
                  <circle cx="55" cy="32" r="14" fill="none" stroke="var(--hairline-strong)" stroke-width="2.5"/>
                  <circle cx="55" cy="32" r="14" fill="none" stroke="var(--accent)" stroke-width="2.8" stroke-dasharray="74 16" stroke-linecap="round"/>
                  <path d="M47 32h3l2-5 3 10 3-6 2 1h3" fill="none" stroke="var(--ink-primary)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <div class="help-card-title">HOLD FULL RING</div>
                <div class="help-card-sub">Edit sound &amp; library</div>
              </div>
            </div>
          </div>

          <!-- 3. Looper & Transport -->
          <div class="help-section">
            <div class="help-section-label">LOOPER &amp; TRANSPORT</div>
            <div class="help-grid is-3">
              <div class="help-card">
                <svg class="help-diagram" viewBox="0 0 110 64" aria-hidden="true">
                  <circle cx="30" cy="32" r="17" class="hd-btn"/>
                  <circle cx="30" cy="32" r="9.5" fill="none" stroke="var(--ink-muted)" stroke-width="1.5"/>
                  <circle cx="30" cy="32" r="4.5" class="hd-red"/>
                  <path d="M51 32h10m-3-3.5 3.5 3.5-3.5 3.5" fill="none" stroke="var(--ink-muted)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                  <circle cx="80" cy="32" r="17" class="hd-red-soft"/>
                  <circle cx="80" cy="32" r="9.5" fill="none" stroke="var(--signal-rec)" stroke-width="1.8" stroke-dasharray="3.5 2.5"/>
                  <circle cx="80" cy="32" r="4.5" class="hd-red"/>
                </svg>
                <div class="help-card-title">ARM &rarr; 1ST HIT</div>
                <div class="help-card-sub">Auto-rec · FREE / SYNC</div>
              </div>

              <div class="help-card">
                <svg class="help-diagram" viewBox="0 0 110 64" aria-hidden="true">
                  <circle cx="30" cy="32" r="17" class="hd-btn"/>
                  <circle cx="30" cy="32" r="9.5" fill="none" stroke="var(--ink-muted)" stroke-width="1.5"/>
                  <path d="M30 27.5v9M25.5 32h9" stroke="var(--hd-green)" stroke-width="2.2" stroke-linecap="round"/>
                  <path d="M51 32h10m-3-3.5 3.5 3.5-3.5 3.5" fill="none" stroke="var(--ink-muted)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                  <circle cx="80" cy="32" r="17" class="hd-red-soft"/>
                  <circle cx="80" cy="32" r="9.5" fill="none" stroke="var(--signal-rec)" stroke-width="1.6" opacity="0.65"/>
                  <path d="M80 27.5v9M75.5 32h9" stroke="var(--signal-rec)" stroke-width="2.2" stroke-linecap="round"/>
                </svg>
                <div class="help-card-title">OVERDUB (+)</div>
                <div class="help-card-sub">Green ready · Red active</div>
              </div>

              <div class="help-card">
                <svg class="help-diagram" viewBox="0 0 110 64" aria-hidden="true">
                  <rect x="24" y="17" width="62" height="30" rx="8" class="hd-well"/>
                  <text x="55" y="36" text-anchor="middle" class="hd-txt-lg">116</text>
                  <path d="M55 7v6m-3-3 3-3 3 3M55 57v-6m-3 3 3 3 3-3" fill="none" stroke="var(--accent)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <div class="help-card-title">BPM PILL</div>
                <div class="help-card-sub">Drag &updownarrow; · Tap×3 tempo</div>
              </div>
            </div>
          </div>

          <!-- 4. Beat Maker Sequencer -->
          <div class="help-section">
            <div class="help-section-label">BEAT MAKER SEQUENCER</div>
            <div class="help-grid is-2">
              <div class="help-card">
                <svg class="help-diagram is-wide" viewBox="0 0 160 64" aria-hidden="true">
                  <rect x="14" y="34" width="132" height="22" rx="6" class="hd-well"/>
                  <rect x="66" y="38" width="28" height="3" rx="1.5" class="hd-amber"/>
                  <rect x="22" y="45" width="116" height="6" rx="3" class="hd-pad"/>
                  <rect x="36" y="46" width="6" height="4" rx="1.5" class="hd-amber"/>
                  <rect x="68" y="46" width="6" height="4" rx="1.5" class="hd-amber"/>
                  <rect x="102" y="46" width="6" height="4" rx="1.5" class="hd-amber"/>
                  <path d="M80 31V11m-6 6 6-6 6 6" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <div class="help-card-title">SWIPE &uarr; / HOLD TIMELINE</div>
                <div class="help-card-sub">Open Beat Maker · Swipe &darr; back</div>
              </div>

              <div class="help-card">
                <svg class="help-diagram is-wide" viewBox="0 0 160 64" aria-hidden="true">
                  <rect x="10" y="16" width="38" height="32" rx="6" class="hd-well"/>
                  <rect x="15" y="23" width="3" height="18" rx="1.5" class="hd-amber"/>
                  <text x="31" y="35" text-anchor="middle" class="hd-txt-sm">KICK</text>
                  <rect x="54" y="16" width="20" height="32" rx="5" class="hd-step-on"/>
                  <rect x="78" y="16" width="20" height="32" rx="5" class="hd-well"/>
                  <rect x="102" y="16" width="20" height="32" rx="5" class="hd-step-on"/>
                  <rect x="126" y="16" width="20" height="32" rx="5" class="hd-step-on"/>
                  <path d="M62 10h74m-5-4 5 4-5 4" fill="none" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <div class="help-card-title">SWIPE &harr; PAINT · HOLD TRACK</div>
                <div class="help-card-sub">Tap track = audition · Hold = edit</div>
              </div>

              <div class="help-card">
                <svg class="help-diagram is-wide" viewBox="0 0 160 64" aria-hidden="true">
                  <rect x="10" y="26" width="28" height="22" rx="5" class="hd-well"/>
                  <text x="24" y="40" text-anchor="middle" class="hd-txt-sm">1.1</text>
                  <rect x="44" y="26" width="28" height="22" rx="5" class="hd-bar-loop"/>
                  <text x="58" y="40" text-anchor="middle" class="hd-txt-green">1.2</text>
                  <text x="58" y="20" text-anchor="middle" class="hd-loop-lbl">LOOP</text>
                  <rect x="78" y="26" width="28" height="22" rx="5" class="hd-well"/>
                  <text x="92" y="40" text-anchor="middle" class="hd-txt-sm">2.1</text>
                  <rect x="114" y="26" width="38" height="22" rx="5" class="hd-bar-follow"/>
                  <text x="133" y="40" text-anchor="middle" class="hd-txt-green">FOLLOW</text>
                </svg>
                <div class="help-card-title">TAP BAR PLAYS · HOLD = LOOP</div>
                <div class="help-card-sub">Play starts here · Hold repeats bar</div>
              </div>

              <div class="help-card">
                <svg class="help-diagram is-wide" viewBox="0 0 160 64" aria-hidden="true">
                  <rect x="12" y="12" width="16" height="42" rx="4" class="hd-well"/>
                  <rect x="14" y="20" width="12" height="32" rx="3" class="hd-amber"/>
                  <rect x="33" y="12" width="16" height="42" rx="4" class="hd-well"/>
                  <rect x="35" y="34" width="12" height="18" rx="3" class="hd-amber" opacity="0.72"/>
                  <rect x="54" y="12" width="16" height="42" rx="4" class="hd-well"/>
                  <rect x="56" y="16" width="12" height="36" rx="3" class="hd-amber"/>
                  <rect x="75" y="12" width="16" height="42" rx="4" class="hd-well"/>
                  <rect x="77" y="28" width="12" height="24" rx="3" class="hd-amber" opacity="0.85"/>
                  <rect x="102" y="18" width="46" height="28" rx="7" class="hd-swing-demo"/>
                  <text x="125" y="35" text-anchor="middle" class="hd-txt-amber">SWG 60%</text>
                </svg>
                <div class="help-card-title">6-MODE LANE &amp; SWING</div>
                <div class="help-card-sub">Drag &updownarrow;/&harr; · 2× Tap resets</div>
              </div>
            </div>
          </div>

          <!-- 5. Knobs & Keyboard Shortcuts -->
          <div class="help-footer-strip">
            <div class="help-chip">
              <strong>KNOBS</strong>
              <span>Drag &updownarrow; · 2× Tap reset</span>
            </div>
            <div class="help-chip">
              <strong>KEYS</strong>
              <span><code>QWE ASD ZXC</code> · <code>Space</code> Play · <code>R</code> Rec/+ · <code>M</code> Click</span>
            </div>
          </div>
        </div>
      </div>
    `;

    this.sheetEl = this.backdropEl.querySelector('#settings-sheet');
    this.backBtn = this.backdropEl.querySelector('#settings-back-btn');
    this.titleWrapEl = this.backdropEl.querySelector('#settings-title-wrap');
    this.titleIconEl = this.backdropEl.querySelector('#settings-title-icon');
    this.titleEl = this.backdropEl.querySelector('#settings-title');
    this.closeBtn = this.backdropEl.querySelector('#settings-close-btn');

    this.settingsPageEl = this.backdropEl.querySelector('#settings-page');
    this.helpPageEl = this.backdropEl.querySelector('#help-page');
    this.helpBtn = this.backdropEl.querySelector('#settings-help-btn');

    this.holdHintEl = this.backdropEl.querySelector('#settings-hold-hint');
    this.themeSegEl = this.backdropEl.querySelector('#settings-theme-seg');
    this.statPresetsEl = this.backdropEl.querySelector('#stat-presets');
    this.statSoundsEl = this.backdropEl.querySelector('#stat-sounds');
    this.statSamplesEl = this.backdropEl.querySelector('#stat-samples');
    this.syncDotEl = this.backdropEl.querySelector('#settings-sync-dot');
    this.syncLabelEl = this.backdropEl.querySelector('#settings-sync-label');
    this.openSyncBtn = this.backdropEl.querySelector('#settings-open-sync-btn');
    this.refreshBtn = this.backdropEl.querySelector('#settings-refresh-btn');
    this.refreshLabelEl = this.backdropEl.querySelector('#settings-refresh-label');
  }

  _bindEvents() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.backdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdropEl) this.close();
    });

    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (this._page === 'help') {
          this.showPage('settings');
        } else {
          this.close();
        }
      }
    });

    this.helpBtn.addEventListener('click', () => this.showPage('help'));
    this.backBtn.addEventListener('click', () => this.showPage('settings'));

    // Segmented settings controls
    for (const seg of this.backdropEl.querySelectorAll('.settings-seg[data-setting]')) {
      const key = seg.dataset.setting;
      for (const btn of seg.querySelectorAll('.settings-seg-btn')) {
        btn.addEventListener('click', () => {
          const raw = btn.dataset.val;
          let value = raw;
          if (key === 'haptics') value = raw === 'true';
          else if (key === 'exportCycles') value = Number(raw);
          if (this.settings[key] === value) return;
          this.settings = { ...this.settings, [key]: value };
          saveAppSettings(this.settings);
          this._syncUI();
          this.onSettingsChange(this.settings);
        });
      }
    }

    // Theme segmented control
    for (const btn of this.themeSegEl.querySelectorAll('.settings-seg-btn')) {
      btn.addEventListener('click', () => {
        const nextTheme = btn.dataset.themeVal;
        this.onSetTheme(nextTheme);
        this._syncUI();
      });
    }

    // GitHub Sync shortcut
    this.openSyncBtn.addEventListener('click', () => {
      this.close();
      this.onOpenSync();
    });

    // Safe 2-tap PWA Cache Refresh & Reload (preserves IndexedDB presets/samples)
    this.refreshBtn.addEventListener('click', async () => {
      if (!this._refreshArmed) {
        this._refreshArmed = true;
        this.refreshBtn.classList.add('is-armed');
        this.refreshLabelEl.textContent = 'TAP TO RELOAD';
        if (this._refreshArmTimer) window.clearTimeout(this._refreshArmTimer);
        this._refreshArmTimer = window.setTimeout(() => this._disarmRefresh(), 3200);
        return;
      }
      this._disarmRefresh();
      this.refreshBtn.disabled = true;
      this.refreshLabelEl.textContent = 'UPDATING...';
      try {
        await this.onRefreshApp();
      } catch (_) {
        this.refreshBtn.disabled = false;
        this.refreshLabelEl.textContent = 'UPDATE APP';
      }
    });
  }

  _disarmRefresh() {
    this._refreshArmed = false;
    if (this._refreshArmTimer) {
      window.clearTimeout(this._refreshArmTimer);
      this._refreshArmTimer = null;
    }
    this.refreshBtn.classList.remove('is-armed');
    this.refreshLabelEl.textContent = 'UPDATE APP';
  }

  showPage(page = 'settings') {
    const isHelp = page === 'help';
    this._page = isHelp ? 'help' : 'settings';
    this.sheetEl.classList.toggle('is-help-page', isHelp);
    this.settingsPageEl.hidden = isHelp;
    this.helpPageEl.hidden = !isHelp;
    this.backBtn.hidden = !isHelp;
    this.titleIconEl.hidden = isHelp;
    this.titleEl.textContent = isHelp ? 'Quick Guide' : 'Settings';
    if (!isHelp) {
      this._disarmRefresh();
      this._syncUI();
      this._refreshStats();
    } else {
      this.helpPageEl.scrollTop = 0;
    }
  }

  _syncUI() {
    for (const seg of this.backdropEl.querySelectorAll('.settings-seg[data-setting]')) {
      const key = seg.dataset.setting;
      const curStr = String(this.settings[key]);
      for (const btn of seg.querySelectorAll('.settings-seg-btn')) {
        const active = btn.dataset.val === curStr;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }

    const timings = getHoldTimings(this.settings.holdSpeed);
    if (this.holdHintEl) {
      this.holdHintEl.textContent = `Move ${timings.dragUnlockMs}ms · Edit ${timings.editMs}ms`;
    }

    const theme = this.getTheme();
    for (const btn of this.themeSegEl.querySelectorAll('.settings-seg-btn')) {
      const active = btn.dataset.themeVal === theme;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  async _refreshStats() {
    try {
      const stats = await this.getStats();
      this.statPresetsEl.textContent = String(stats.presets ?? 0);
      this.statSoundsEl.textContent = String(stats.sounds ?? 0);
      this.statSamplesEl.textContent = String(stats.samples ?? 0);
      this.syncDotEl.classList.toggle('is-on', Boolean(stats.syncConnected));
      this.syncLabelEl.textContent = stats.syncConnected ? 'SYNC: ON' : 'GITHUB SYNC';
    } catch (_) {}
  }

  syncTheme() {
    this._syncUI();
  }

  open(page = 'settings') {
    this._disarmRefresh();
    this.showPage(page);
    this.backdropEl.classList.add('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'false');
  }

  close() {
    this._disarmRefresh();
    this.backdropEl.classList.remove('is-open');
    this.backdropEl.setAttribute('aria-hidden', 'true');
  }
}
