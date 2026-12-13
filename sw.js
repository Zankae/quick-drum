/**
 * Quick Drum — Offline-First Service Worker
 * Uses relative asset paths so caching works identically on localhost and GitHub Pages subpaths.
 */

const CACHE_NAME = 'quick-drum-v35';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/styles.css',
  './js/app.js',
  './js/audio/dsp-utils.js',
  './js/audio/engine.js',
  './js/audio/drum-synth.js',
  './js/audio/sample-combiner.js',
  './js/audio/master-fx.js',
  './js/audio/looper.js',
  './js/audio/wav-export.js',
  './js/state/presets.js',
  './js/state/sequencer.js',
  './js/state/storage.js',
  './js/state/github-sync.js',
  './js/ui/icons.js',
  './js/ui/knob-utils.js',
  './js/ui/marquee-utils.js',
  './js/ui/touch-guard.js',
  './js/ui/timeline.js',
  './js/ui/pad-editor.js',
  './js/ui/sound-save-modal.js',
  './js/ui/beat-export-modal.js',
  './js/ui/drum-synth-view.js',
  './js/ui/sample-combiner-view.js',
  './js/ui/master-fx-view.js',
  './js/ui/sequencer-view.js',
  './js/ui/settings-modal.js',
  './js/ui/sync-modal.js',
  './sounds/manifest.json',
  './presets/manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

function respondWithStrategy(event, strategyPromise) {
  event.respondWith(strategyPromise.then((result) => result.response));
  if (typeof event.waitUntil === 'function') {
    event.waitUntil(strategyPromise.then((result) => result.bgTask).catch(() => {}));
  }
}

async function networkFirstManifest(req, cacheKey) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const networkRes = await fetch(req);
    if (networkRes && networkRes.status === 200) {
      const bgTask = cache.put(cacheKey, networkRes.clone()).catch(() => {});
      return { response: networkRes, bgTask };
    }
    const cached = await cache.match(cacheKey);
    return { response: cached || networkRes, bgTask: null };
  } catch (_) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return { response: cached, bgTask: null };
    }
    return {
      response: new Response(JSON.stringify({ error: 'offline' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
      bgTask: null,
    };
  }
}

async function cacheFirstFont(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);
  if (cached) {
    return { response: cached, bgTask: null };
  }
  try {
    const networkRes = await fetch(req);
    if (networkRes && (networkRes.status === 200 || networkRes.type === 'opaque')) {
      const bgTask = cache.put(req, networkRes.clone()).catch(() => {});
      return { response: networkRes, bgTask };
    }
    return { response: networkRes, bgTask: null };
  } catch (_) {
    return {
      response: new Response('', { status: 504, statusText: 'Offline' }),
      bgTask: null,
    };
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);

  const networkPromise = fetch(req)
    .then(async (networkRes) => {
      if (networkRes && networkRes.status === 200) {
        await cache.put(req, networkRes.clone()).catch(() => {});
      }
      return networkRes;
    })
    .catch(() => null);

  if (cached) {
    return { response: cached, bgTask: networkPromise };
  }

  const networkRes = await networkPromise;
  if (networkRes) {
    return { response: networkRes, bgTask: null };
  }

  if (req.mode === 'navigate') {
    const fallback =
      (await cache.match('./index.html')) ||
      (await cache.match(new URL('./index.html', self.location.href).href));
    if (fallback) {
      return { response: fallback, bgTask: null };
    }
  }

  return {
    response: new Response('', { status: 503, statusText: 'Offline' }),
    bgTask: null,
  };
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Never intercept or cache live GitHub API calls
  if (url.hostname === 'api.github.com') return;

  // Cache-First for Google Fonts so cached fonts never delay startup and offline fails gracefully
  if (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  ) {
    respondWithStrategy(event, cacheFirstFont(req));
    return;
  }

  // Only handle same-origin requests beyond Google Fonts
  if (url.origin !== self.location.origin) return;

  // Network-First with normalized cache key (query stripped) for dynamic shared manifests
  if (
    url.pathname.endsWith('/sounds/manifest.json') ||
    url.pathname.endsWith('/presets/manifest.json')
  ) {
    const normalizedKey = url.origin + url.pathname;
    respondWithStrategy(event, networkFirstManifest(req, normalizedKey));
    return;
  }

  // Stale-While-Revalidate for same-origin app shell & cached sound assets
  respondWithStrategy(event, staleWhileRevalidate(req));
});
