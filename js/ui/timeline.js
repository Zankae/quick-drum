/**
 * Quick Drum — Minimalist DAW Loop Timeline Ribbon
 * Renders beat subdivisions, recorded drum hit ticks, and smooth 60fps playhead.
 */

import { PAD_COLORS } from '../state/presets.js';

export class TimelineRenderer {
  constructor(canvas, looper, getPads) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.looper = looper;
    this.getPads = getPads;
    this._rafId = null;
    this._width = 0;
    this._height = 0;
    this._dpr = 1;
    this._themeCache = null;
    this._resizeObserver = null;

    this._onResize = () => {
      this.resize();
      this.draw();
    };
    window.addEventListener('resize', this._onResize);

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry && entry.contentRect) {
          this._applySize(entry.contentRect.width, entry.contentRect.height);
        } else {
          this.resize();
        }
        this.draw();
      });
      this._resizeObserver.observe(this.canvas);
    }

    this.resize();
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
    const gridColor = styles.getPropertyValue('--canvas-grid').trim() || 'rgba(255,255,255,0.06)';
    const recColor = styles.getPropertyValue('--signal-rec').trim() || '#E0433E';
    const overdubColor = styles.getPropertyValue('--signal-overdub').trim() || '#E8962E';
    const playheadColor = styles.getPropertyValue('--canvas-playhead').trim() || '#ECEAE4';
    const accentColor = styles.getPropertyValue('--accent').trim() || '#E86A33';

    const colorMap = {};
    for (const c of PAD_COLORS) {
      colorMap[c.id] = styles.getPropertyValue(c.cssVar).trim() || accentColor;
    }

    this._themeCache = {
      theme,
      gridColor,
      recColor,
      overdubColor,
      playheadColor,
      accentColor,
      colorMap,
    };
    return this._themeCache;
  }

  _applySize(width, height) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    this._dpr = dpr;
    this._width = w;
    this._height = h;
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this._applySize(rect.width, rect.height);
  }

  syncAnimation() {
    const active =
      this.looper.state === 'playing' ||
      this.looper.state === 'overdub' ||
      this.looper.state === 'recording' ||
      this.looper.state === 'closing';

    if (active && this._rafId === null) {
      const frame = () => {
        this.draw();
        if (
          this.looper.state === 'playing' ||
          this.looper.state === 'overdub' ||
          this.looper.state === 'recording' ||
          this.looper.state === 'closing'
        ) {
          this._rafId = window.requestAnimationFrame(frame);
        } else {
          this._rafId = null;
          this.draw();
        }
      };
      this._rafId = window.requestAnimationFrame(frame);
    } else if (!active) {
      if (this._rafId !== null) {
        window.cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
      this.draw();
    }
  }

  draw() {
    const ctx = this.ctx;
    const w = this._width;
    const h = this._height;
    if (w <= 1 || h <= 1) return;

    ctx.save();
    ctx.scale(this._dpr, this._dpr);
    ctx.clearRect(0, 0, w, h);

    const { gridColor, recColor, overdubColor, playheadColor, accentColor, colorMap } =
      this._getThemeColors();

    const state = this.looper.state;
    const { progress, elapsed, duration } = this.looper.getProgress();
    const pads = this.getPads();

    // Subtle beat / division grid lines
    const beatDur = 60 / this.looper.bpm;
    let totalSpan = duration;
    if (state === 'recording') {
      // Expand smoothly in 1-bar increments while recording live
      const barDur = beatDur * 4;
      totalSpan = Math.max(barDur, Math.ceil((elapsed + 0.01) / barDur) * barDur);
    }

    if (totalSpan > 0) {
      const beats = Math.max(1, Math.round(totalSpan / beatDur));
      const divisions = this.looper.syncMode === 'sync' ? beats : 8;
      for (let i = 1; i < divisions; i++) {
        const x = (i / divisions) * w;
        const isBar = i % 4 === 0;
        ctx.strokeStyle = gridColor;
        ctx.lineWidth = isBar ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, isBar ? 2 : 7);
        ctx.lineTo(Math.round(x) + 0.5, h - (isBar ? 2 : 7));
        ctx.stroke();
      }
    } else {
      // Quiet idle baseline ticks
      for (let i = 1; i < 8; i++) {
        const x = (i / 8) * w;
        ctx.strokeStyle = gridColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, 9);
        ctx.lineTo(Math.round(x) + 0.5, h - 9);
        ctx.stroke();
      }
    }

    // Recording progress tint bar
    if (state === 'recording' || state === 'closing') {
      const frac = totalSpan > 0 ? Math.min(1, elapsed / totalSpan) : 0;
      ctx.fillStyle = recColor;
      ctx.globalAlpha = 0.14;
      ctx.fillRect(0, 0, frac * w, h);
      ctx.globalAlpha = 1;
    } else if (state === 'overdub') {
      ctx.fillStyle = overdubColor;
      ctx.globalAlpha = 0.08;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
    }

    // Draw recorded event hit markers
    if (totalSpan > 0 && this.looper.events.length > 0) {
      for (let i = 0; i < this.looper.events.length; i++) {
        const ev = this.looper.events[i];
        const t = state === 'recording' || state === 'closing'
          ? ev.rawTime
          : this.looper.getEventOffset(ev);
        const x = (t / totalSpan) * w;
        if (x < 0 || x > w) continue;

        const pad = pads[ev.padIndex];
        const pinColor = pad && colorMap[pad.color] ? colorMap[pad.color] : accentColor;

        // Vertical position subtly reflects pad row (top/mid/bottom) for readable drum pattern
        const row = Math.floor(ev.padIndex / 3); // 0, 1, 2
        const y = 6 + (2 - row) * ((h - 12) / 2);

        ctx.fillStyle = pinColor;
        ctx.globalAlpha = 0.88;
        ctx.beginPath();
        ctx.roundRect(x - 1.5, y - 3, 3, 6, 1.5);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Draw live Playhead
    if (state === 'playing' || state === 'overdub' || state === 'recording' || state === 'closing') {
      const frac = state === 'recording'
        ? (totalSpan > 0 ? Math.min(1, elapsed / totalSpan) : 0)
        : progress;
      const px = Math.max(1, Math.min(w - 1, frac * w));

      ctx.strokeStyle =
        state === 'recording' || state === 'closing'
          ? recColor
          : state === 'overdub'
            ? overdubColor
            : playheadColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }

    ctx.restore();
  }
}
