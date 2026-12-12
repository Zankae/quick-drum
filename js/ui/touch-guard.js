/**
 * Quick Drum — Global iPadOS / iOS Touch Loupe Guard
 *
 * Eliminates the iPadOS / iOS Safari text-selection magnifier loupe ("förstoringsglas"),
 * text selection, and double-tap zoom across EVERY page, header, transport dock, popover,
 * and modal in the app — while keeping Android Chrome on 100% native button clicks and
 * scrolling so Android phones never suffer synthetic double-click bugs.
 *
 * Design guarantees:
 *  - Apple touch devices (iPadOS 13+ desktop UA & iOS Safari/PWA):
 *      • Intercepts touchstart across the entire document except native form controls
 *        (<input>, <textarea>, <select>, linked <label>, <a href>) and actively overflowing
 *        scroll containers on first single-finger touch.
 *      • Always suppresses double-tap-and-hold (rapid repeat < 500ms) and multi-touch
 *        pinch gestures everywhere outside native text inputs.
 *      • Dispatches a clean single synchronous .click() on touchend for click-driven
 *        controls (preserving iOS UserGesture tokens for AudioContext.resume() and
 *        <input type="file"> pickers), with a capture-phase trusted-click guard so no
 *        control can ever double-fire.
 *      • Blurs focused inputs when tapping outside them so the iPad keyboard dismisses.
 *  - Android Chrome & Desktop:
 *      • Keeps 100% native click & scroll handling across all pages, toolbars, sequencer,
 *        and modals (zero synthetic click interception).
 *      • Still prevents touchstart default on #pad-stage (pointer-only 3x3 drum grid),
 *        blocks dblclick zoom, and blocks stray text selection outside inputs.
 */

const NATIVE_FORM_SELECTOR = 'input, textarea, select, option, [contenteditable="true"]';
const CLICKABLE_SELECTOR = 'button, [role="button"], [role="option"], [role="tab"]';

// Controls driven purely by pointerdown/pointermove/pointerup (never need synthetic .click())
const POINTER_ONLY_SELECTOR = [
  '.pad',
  '.seq-step',
  '.seq-swing-pill',
  '.seq-bpm-pill',
  '.seq-collapse-bar',
  '#bpm-dec-btn',
  '#bpm-inc-btn',
  '#bpm-display',
  '#synth-play-btn',
  '#synth-wave-stage',
  '#combine-play-btn',
  '#combine-wave-stage',
  '#layer-0-solo',
  '#layer-1-solo',
].join(', ');

// Interactive drag / pad / grid controls that must ALWAYS prevent default on touchstart
// even when sitting inside a potentially scrollable sheet (e.g., .editor-body, .combine-view)
const NO_SCROLL_INTERACTIVE_SELECTOR = [
  '.knob-cell',
  '.knob-dial',
  '.waveform-stage',
  '.synth-wave-stage',
  '.combine-wave-stage',
  '.layer-wave-stage',
  '.seq-steps',
  '.seq-param-bars',
  '.pad-grid',
  '.timeline-strip',
  '.dock-handle',
  '.bpm-display',
  '.seq-bpm-pill',
  '.seq-swing-pill',
  '.seq-collapse-bar',
].join(', ');

const RAPID_REPEAT_WINDOW_MS = 500;
const TAP_MOVE_SLOP_SQ = 484; // 22px radius
const NATIVE_CLICK_SUPPRESS_MS = 500;

let initialized = false;

/**
 * Reliable detection of iPadOS (including iPadOS 13+ desktop Macintosh UA) and iOS WebKit.
 * Always returns false on Android Chrome and desktop macOS/Windows/Linux browsers.
 */
export function isAppleTouchDevice() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

function isNativeFormOrLinkTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  if (target.closest(NATIVE_FORM_SELECTOR)) return true;
  if (target.closest('a[href]')) return true;
  const label = target.closest('label');
  if (label && label.control && !target.closest('button')) {
    return true;
  }
  return false;
}

function isDisabledControl(el) {
  if (!el) return true;
  if (el.disabled) return true;
  if (el.getAttribute('aria-disabled') === 'true') return true;
  return false;
}

function findOverflowingScrollAncestor(target) {
  if (!target || typeof target.closest !== 'function') return null;
  if (target.closest(NO_SCROLL_INTERACTIVE_SELECTOR)) return null;

  let node = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const cs = window.getComputedStyle(node);
    const canY =
      (cs.overflowY === 'auto' || cs.overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight + 2;
    const canX =
      (cs.overflowX === 'auto' || cs.overflowX === 'scroll') &&
      node.scrollWidth > node.clientWidth + 2;
    if (canY || canX) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Initializes global touch-loupe, text-selection, and gesture protection across the app.
 */
export function initTouchLoupeGuard({ padStageEl = null, forceAppleTouch = null } = {}) {
  if (initialized) return;
  initialized = true;

  // Shared protection across all platforms (iPadOS, iOS, Android, Desktop):
  // 1. Prevent accidental text selection outside form inputs
  document.addEventListener('selectstart', (e) => {
    const el = e.target?.nodeType === Node.ELEMENT_NODE ? e.target : e.target?.parentElement;
    if (!el?.closest?.(NATIVE_FORM_SELECTOR)) {
      e.preventDefault();
    }
  });

  // 2. Prevent Safari pinch/zoom gesture events
  const blockSafariGesture = (e) => e.preventDefault();
  document.addEventListener('gesturestart', blockSafariGesture, { passive: false });
  document.addEventListener('gesturechange', blockSafariGesture, { passive: false });

  // 3. Prevent browser double-tap / double-click zoom outside text inputs
  document.addEventListener('dblclick', (e) => {
    const el = e.target?.nodeType === Node.ELEMENT_NODE ? e.target : e.target?.parentElement;
    if (!el?.closest?.(NATIVE_FORM_SELECTOR)) {
      e.preventDefault();
    }
  });

  const appleTouch = forceAppleTouch !== null ? Boolean(forceAppleTouch) : isAppleTouchDevice();

  // On Android Chrome and desktop browsers, only prevent touchstart on the pointer-only
  // 3x3 pad grid (#pad-stage); leave every button, toolbar, sequencer, popover, and modal
  // on 100% native browser click & scroll handling so double-click bugs cannot happen.
  if (!appleTouch) {
    if (padStageEl) {
      padStageEl.addEventListener(
        'touchstart',
        (e) => {
          e.preventDefault();
        },
        { passive: false }
      );
    }
    return;
  }

  // =========================================================================
  // Apple Touch Devices (iPadOS / iOS Safari & Standalone PWA)
  // Full-document loupe prevention + clean single-tap synthetic click dispatch
  // =========================================================================
  let lastTouchStartAt = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;
  let lastTouchMoved = false;
  let trackMoveId = null;
  let trackMoveStartX = 0;
  let trackMoveStartY = 0;
  let tapTarget = null;
  let tapTouchId = null;
  let tapStartX = 0;
  let tapStartY = 0;
  let tapMoved = false;
  let nativeClickHandledTap = false;
  let suppressNativeClickUntil = 0;

  // Defense-in-depth: block any stray browser-synthesized trusted click right after our
  // synthetic touchend .click() so toggle buttons can never double-fire on any WebKit build.
  document.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return;
      if (performance.now() <= suppressNativeClickUntil) {
        e.preventDefault();
        e.stopImmediatePropagation();
        suppressNativeClickUntil = 0;
        return;
      }
      if (tapTouchId !== null) {
        nativeClickHandledTap = true;
      }
    },
    true
  );

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch') {
        suppressNativeClickUntil = 0;
      }
    },
    true
  );

  document.addEventListener(
    'keydown',
    () => {
      suppressNativeClickUntil = 0;
    },
    true
  );

  // Suppress stray Safari touch-callout / context menus outside form fields & links
  document.addEventListener('contextmenu', (e) => {
    const el = e.target?.nodeType === Node.ELEMENT_NODE ? e.target : e.target?.parentElement;
    if (!isNativeFormOrLinkTarget(el)) {
      e.preventDefault();
    }
  });

  document.addEventListener(
    'touchstart',
    (e) => {
      const now = performance.now();
      const firstTouch = e.changedTouches[0] || e.touches[0] || null;
      const touchX = firstTouch ? firstTouch.clientX : 0;
      const touchY = firstTouch ? firstTouch.clientY : 0;
      const distFromPrev = Math.hypot(touchX - lastTouchX, touchY - lastTouchY);
      const isDoubleTapCandidate =
        !lastTouchMoved &&
        now - lastTouchStartAt < RAPID_REPEAT_WINDOW_MS &&
        distFromPrev < 64;

      lastTouchStartAt = now;
      lastTouchX = touchX;
      lastTouchY = touchY;
      lastTouchMoved = false;
      if (firstTouch) {
        trackMoveId = firstTouch.identifier;
        trackMoveStartX = touchX;
        trackMoveStartY = touchY;
      } else {
        trackMoveId = null;
      }

      const rawTarget = e.target;
      const target =
        rawTarget && rawTarget.nodeType === Node.ELEMENT_NODE
          ? rawTarget
          : rawTarget?.parentElement || null;

      // Always allow native keyboard, caret selection, <select> pickers, and external links
      if (isNativeFormOrLinkTarget(target)) {
        tapTarget = null;
        tapTouchId = null;
        nativeClickHandledTap = false;
        suppressNativeClickUntil = 0;
        return;
      }

      // Dismiss iPad software keyboard cleanly when tapping outside an active text input
      const activeEl = document.activeElement;
      if (
        activeEl &&
        activeEl !== document.body &&
        typeof activeEl.matches === 'function' &&
        activeEl.matches(NATIVE_FORM_SELECTOR)
      ) {
        try {
          activeEl.blur();
        } catch (_) {}
      }

      // Allow native single-finger momentum scroll ONLY inside an actively overflowing
      // scroll container when NOT a double-tap-and-hold (consecutive scroll swipes stay smooth!)
      const scrollAncestor = findOverflowingScrollAncestor(target);
      if (scrollAncestor && e.touches.length === 1 && !isDoubleTapCandidate) {
        tapTarget = null;
        tapTouchId = null;
        nativeClickHandledTap = false;
        suppressNativeClickUntil = 0;
        return;
      }

      // Suppress iPadOS / iOS magnifier loupe, text callout, and double-tap zoom
      if (e.cancelable) {
        e.preventDefault();
      }

      // Track single-finger tap on click-driven controls so touchend dispatches a clean
      // synchronous .click() (preserving iOS UserGesture for AudioContext & file inputs).
      if (e.changedTouches.length === 1 && target) {
        const clickable = target.closest(CLICKABLE_SELECTOR);
        if (
          clickable &&
          !isDisabledControl(clickable) &&
          !clickable.matches(POINTER_ONLY_SELECTOR)
        ) {
          const t = e.changedTouches[0];
          tapTarget = clickable;
          tapTouchId = t.identifier;
          tapStartX = t.clientX;
          tapStartY = t.clientY;
          tapMoved = false;
          nativeClickHandledTap = false;
          return;
        }
      }

      tapTarget = null;
      tapTouchId = null;
      nativeClickHandledTap = false;
    },
    { passive: false }
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (trackMoveId !== null && t.identifier === trackMoveId) {
          const mdx = t.clientX - trackMoveStartX;
          const mdy = t.clientY - trackMoveStartY;
          if (mdx * mdx + mdy * mdy > 256) {
            lastTouchMoved = true;
          }
        }
        if (tapTouchId !== null && t.identifier === tapTouchId) {
          const dx = t.clientX - tapStartX;
          const dy = t.clientY - tapStartY;
          if (dx * dx + dy * dy > TAP_MOVE_SLOP_SQ) {
            tapMoved = true;
          }
        }
      }
    },
    { passive: true }
  );

  const endTouchTap = (e, cancelled = false) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
      const id = e.changedTouches[i].identifier;
      if (trackMoveId !== null && id === trackMoveId) {
        trackMoveId = null;
      }
      if (tapTouchId !== null && id === tapTouchId) {
        const targetEl = tapTarget;
        const moved = tapMoved;
        const alreadyClicked = nativeClickHandledTap;
        tapTarget = null;
        tapTouchId = null;
        tapMoved = false;
        nativeClickHandledTap = false;

        if (
          !cancelled &&
          !moved &&
          !alreadyClicked &&
          targetEl &&
          !isDisabledControl(targetEl) &&
          targetEl.isConnected
        ) {
          if (e.cancelable) {
            e.preventDefault();
          }
          suppressNativeClickUntil = performance.now() + NATIVE_CLICK_SUPPRESS_MS;
          targetEl.click();
        }
      }
    }
  };

  document.addEventListener('touchend', (e) => endTouchTap(e, false), { passive: false });
  document.addEventListener('touchcancel', (e) => endTouchTap(e, true), { passive: true });
}
