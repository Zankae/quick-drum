/**
 * Quick Drum — Universal Auto-Scrolling Marquee Engine
 *
 * Automatically detects overflowing single-line labels across the entire UI
 * (pads, presets, popovers, sequencer tracks, pad editor, combiner, save modal)
 * and animates them on the compositor thread via the Web Animations API:
 *   1. Stop 1.0s at the beginning
 *   2. Smooth linear scroll left to reveal the full name
 *   3. Stop 1.0s at the end (clearing the right edge fade)
 *   4. Jump cleanly back to the beginning and repeat
 *
 * Short names that fit within their container are left completely untouched.
 */

const START_PAUSE_MS = 1000;
const END_PAUSE_MS = 1000;
const SCROLL_PX_PER_SEC = 38;
const MIN_SCROLL_MS = 500;
const EDGE_PAD_PX = 10;
const OVERFLOW_THRESHOLD_PX = 2;

const TRACK_CLASS = 'qd-marquee-track';
const ACTIVE_CLASS = 'is-marquee';

const MARQUEE_SELECTOR = [
  '.pad-name',
  '#preset-label',
  '.preset-item-name',
  '.preset-update-label',
  '.sound-confirm-text',
  '.sound-trigger-label',
  '.sound-item-name',
  '.editor-name-display',
  '.seq-track-name',
  '.seq-param-track-name',
  '.layer-source-name',
  '.picker-item-name',
  '.mini-pad-name',
  '.override-text',
].join(', ');

const VISIBILITY_CLASSES = ['is-open', 'is-visible', 'is-active', 'is-editing'];

const stateMap = new WeakMap();
const observedEls = new Set();

let initialized = false;
let mutationObserver = null;
let resizeObserver = null;
let rafId = null;
let pendingFullScan = false;
let pendingRestartAll = false;
const pendingTargets = new Set();
const pendingRestartRoots = new Set();

function withObserverPaused(fn) {
  try {
    return fn();
  } finally {
    if (mutationObserver) {
      mutationObserver.takeRecords();
    }
  }
}

function getHorizontalPadding(cs) {
  return (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
}

function getExistingTrack(el) {
  if (
    el.childNodes.length === 1 &&
    el.firstElementChild &&
    el.firstElementChild.classList.contains(TRACK_CLASS)
  ) {
    return el.firstElementChild;
  }
  return null;
}

function stopAndUnwrap(el, { restoreText = true } = {}) {
  const prev = stateMap.get(el);
  if (prev?.anim) {
    try {
      prev.anim.cancel();
    } catch (_) {}
  }
  stateMap.delete(el);

  withObserverPaused(() => {
    const track = getExistingTrack(el);
    if (track && restoreText) {
      el.textContent = track.textContent || '';
    }
    el.classList.remove(ACTIVE_CLASS);
  });
}

function startTrackAnimation(track, dist, elapsedMs = 0) {
  const scrollMs = Math.max(MIN_SCROLL_MS, Math.round((dist / SCROLL_PX_PER_SEC) * 1000));
  const totalMs = START_PAUSE_MS + scrollMs + END_PAUSE_MS;
  const tStart = START_PAUSE_MS / totalMs;
  const tEnd = (START_PAUSE_MS + scrollMs) / totalMs;

  if (typeof track.animate !== 'function') {
    return { anim: null, totalMs };
  }

  const anim = track.animate(
    [
      { transform: 'translate3d(0, 0, 0)', offset: 0 },
      { transform: 'translate3d(0, 0, 0)', offset: tStart },
      { transform: `translate3d(${-dist}px, 0, 0)`, offset: tEnd },
      { transform: `translate3d(${-dist}px, 0, 0)`, offset: 1 },
    ],
    {
      duration: totalMs,
      iterations: Infinity,
      easing: 'linear',
    }
  );

  if (elapsedMs > 0) {
    try {
      anim.currentTime = elapsedMs % totalMs;
    } catch (_) {}
  }

  return { anim, totalMs };
}

function updateElement(el, { restart = false } = {}) {
  if (!el || !el.isConnected) return;

  const rawText = el.textContent || '';
  if (!rawText.trim()) {
    if (stateMap.has(el) || el.classList.contains(ACTIVE_CLASS)) {
      stopAndUnwrap(el, { restoreText: false });
    }
    return;
  }

  const clientW = el.clientWidth;
  if (!clientW) {
    if (stateMap.has(el) || el.classList.contains(ACTIVE_CLASS)) {
      stopAndUnwrap(el, { restoreText: true });
    }
    return;
  }

  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden') {
    if (stateMap.has(el) || el.classList.contains(ACTIVE_CLASS)) {
      stopAndUnwrap(el, { restoreText: true });
    }
    return;
  }

  const padX = getHorizontalPadding(cs);
  const availW = Math.max(0, clientW - padX);
  if (!availW) {
    if (stateMap.has(el) || el.classList.contains(ACTIVE_CLASS)) {
      stopAndUnwrap(el, { restoreText: true });
    }
    return;
  }

  const prev = stateMap.get(el);
  let track = getExistingTrack(el);

  if (track) {
    const overflow = Math.ceil(track.scrollWidth - availW);
    if (overflow <= OVERFLOW_THRESHOLD_PX) {
      stopAndUnwrap(el, { restoreText: true });
      return;
    }

    const dist = overflow + EDGE_PAD_PX;
    if (
      !restart &&
      prev &&
      prev.track === track &&
      prev.text === rawText &&
      prev.dist === dist &&
      prev.anim &&
      prev.anim.playState === 'running'
    ) {
      return;
    }

    if (prev?.anim) {
      try {
        prev.anim.cancel();
      } catch (_) {}
    }

    const now = performance.now();
    const keepPhase = !restart && prev && prev.text === rawText && prev.dist === dist;
    const elapsed = keepPhase ? Math.max(0, now - prev.startedAt) : 0;
    const { anim, totalMs } = startTrackAnimation(track, dist, elapsed);

    stateMap.set(el, {
      text: rawText,
      dist,
      totalMs,
      track,
      anim,
      startedAt: keepPhase ? prev.startedAt : now,
    });
    return;
  }

  // Element currently contains plain text (no track wrapper yet)
  const rawOverflow = Math.ceil(el.scrollWidth - padX - availW);
  if (rawOverflow <= OVERFLOW_THRESHOLD_PX) {
    if (prev || el.classList.contains(ACTIVE_CLASS)) {
      stopAndUnwrap(el, { restoreText: false });
    }
    return;
  }

  // Wrap text in dedicated compositor track and verify exact overflow
  track = document.createElement('span');
  track.className = TRACK_CLASS;
  track.textContent = rawText;

  withObserverPaused(() => {
    el.textContent = '';
    el.appendChild(track);
    el.classList.add(ACTIVE_CLASS);
  });

  const exactOverflow = Math.ceil(track.scrollWidth - availW);
  if (exactOverflow <= OVERFLOW_THRESHOLD_PX) {
    stopAndUnwrap(el, { restoreText: true });
    return;
  }

  if (prev?.anim) {
    try {
      prev.anim.cancel();
    } catch (_) {}
  }

  const dist = exactOverflow + EDGE_PAD_PX;
  const now = performance.now();
  const keepPhase = !restart && prev && prev.text === rawText && prev.dist === dist;
  const elapsed = keepPhase ? Math.max(0, now - prev.startedAt) : 0;
  const { anim, totalMs } = startTrackAnimation(track, dist, elapsed);

  stateMap.set(el, {
    text: rawText,
    dist,
    totalMs,
    track,
    anim,
    startedAt: keepPhase ? prev.startedAt : now,
  });
}

function observeTarget(el) {
  if (!el || observedEls.has(el)) return;
  observedEls.add(el);
  if (resizeObserver) {
    try {
      resizeObserver.observe(el);
    } catch (_) {}
  }
}

function pruneDisconnected() {
  for (const el of observedEls) {
    if (!el.isConnected) {
      const prev = stateMap.get(el);
      if (prev?.anim) {
        try {
          prev.anim.cancel();
        } catch (_) {}
      }
      stateMap.delete(el);
      observedEls.delete(el);
      if (resizeObserver) {
        try {
          resizeObserver.unobserve(el);
        } catch (_) {}
      }
    }
  }
}

function collectMarqueeElements(root) {
  if (!root || root.nodeType !== Node.ELEMENT_NODE) return [];
  const results = [];
  if (root.matches(MARQUEE_SELECTOR)) {
    results.push(root);
  }
  const descendants = root.querySelectorAll(MARQUEE_SELECTOR);
  for (let i = 0; i < descendants.length; i++) {
    results.push(descendants[i]);
  }
  return results;
}

function flushQueue() {
  rafId = null;
  pruneDisconnected();

  if (pendingFullScan) {
    const restart = pendingRestartAll;
    pendingFullScan = false;
    pendingRestartAll = false;
    pendingTargets.clear();
    pendingRestartRoots.clear();

    const all = document.querySelectorAll(MARQUEE_SELECTOR);
    for (let i = 0; i < all.length; i++) {
      observeTarget(all[i]);
      updateElement(all[i], { restart });
    }
    return;
  }

  const handled = new Set();

  if (pendingRestartRoots.size > 0) {
    const roots = Array.from(pendingRestartRoots);
    pendingRestartRoots.clear();
    for (const root of roots) {
      if (!root.isConnected) continue;
      const els = collectMarqueeElements(root);
      for (const el of els) {
        observeTarget(el);
        updateElement(el, { restart: true });
        handled.add(el);
      }
    }
  }

  if (pendingTargets.size > 0) {
    const targets = Array.from(pendingTargets);
    pendingTargets.clear();
    for (const el of targets) {
      if (handled.has(el) || !el.isConnected) continue;
      observeTarget(el);
      updateElement(el, { restart: false });
    }
  }
}

function scheduleFlush() {
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(flushQueue);
}

function enqueueTarget(el) {
  if (!el || !el.isConnected) return;
  pendingTargets.add(el);
  scheduleFlush();
}

function enqueueRestartRoot(root) {
  if (!root || !root.isConnected) return;
  pendingRestartRoots.add(root);
  scheduleFlush();
}

function mightAffectVisibility(el, oldClassValue) {
  const cl = el.classList;
  if (
    cl.contains('is-open') ||
    cl.contains('is-visible') ||
    cl.contains('is-active') ||
    cl.contains('is-editing')
  ) {
    return true;
  }
  return Boolean(oldClassValue && oldClassValue.includes('is-editing'));
}

function shouldRestartFromClassChange(el, oldClassValue) {
  if (!mightAffectVisibility(el, oldClassValue)) return false;
  const prevTokens = new Set((oldClassValue || '').split(/\s+/).filter(Boolean));
  for (const cls of VISIBILITY_CLASSES) {
    const hasNow = el.classList.contains(cls);
    const hadBefore = prevTokens.has(cls);
    if (cls === 'is-editing') {
      // Leaving edit mode reveals the marquee display label
      if (hadBefore && !hasNow) return true;
    } else if (hasNow && !hadBefore) {
      return true;
    }
  }
  return false;
}

/**
 * Manually trigger a marquee measurement pass on a subtree (or full document).
 */
export function refreshMarquees(root = null, { restart = false } = {}) {
  if (!root || root === document || root === document.body) {
    pendingFullScan = true;
    if (restart) pendingRestartAll = true;
    scheduleFlush();
    return;
  }
  if (restart) {
    enqueueRestartRoot(root);
  } else {
    const els = collectMarqueeElements(root);
    for (const el of els) {
      enqueueTarget(el);
    }
  }
}

/**
 * Initialize global MutationObserver + ResizeObserver + font-ready sync
 * for automatic overflowing label marquees across the whole app.
 */
export function initAutoMarquee() {
  if (initialized) {
    refreshMarquees(null, { restart: false });
    return;
  }
  initialized = true;

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target && entry.target.isConnected) {
          enqueueTarget(entry.target);
        }
      }
    });
  }

  mutationObserver = new MutationObserver((records) => {
    for (const rec of records) {
      if (rec.type === 'characterData') {
        const host = rec.target?.parentElement?.closest?.(MARQUEE_SELECTOR);
        if (host) enqueueTarget(host);
        continue;
      }

      if (rec.type === 'attributes') {
        const el = rec.target;
        if (!el || el.nodeType !== Node.ELEMENT_NODE) continue;
        if (rec.attributeName === 'hidden') {
          if (!el.hidden) enqueueRestartRoot(el);
          continue;
        }
        if (rec.attributeName === 'data-view') {
          enqueueRestartRoot(el);
          continue;
        }
        if (rec.attributeName === 'class') {
          if (shouldRestartFromClassChange(el, rec.oldValue)) {
            enqueueRestartRoot(el);
          } else if (el.matches(MARQUEE_SELECTOR)) {
            enqueueTarget(el);
          }
        }
        continue;
      }

      if (rec.type === 'childList') {
        const targetEl = rec.target;
        if (targetEl && targetEl.nodeType === Node.ELEMENT_NODE) {
          const closestHost = targetEl.closest(MARQUEE_SELECTOR);
          if (closestHost) {
            enqueueTarget(closestHost);
          }
        }
        for (let i = 0; i < rec.addedNodes.length; i++) {
          const node = rec.addedNodes[i];
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.classList.contains(TRACK_CLASS)) continue;
          const found = collectMarqueeElements(node);
          for (const el of found) {
            enqueueTarget(el);
          }
        }
      }
    }
  });

  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ['class', 'hidden', 'data-view'],
  });

  window.addEventListener('resize', () => refreshMarquees(null, { restart: false }));
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => refreshMarquees(null, { restart: false })).catch(() => {});
  }

  refreshMarquees(null, { restart: false });
}
