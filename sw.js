/**
 * Quick Drum — Offline-First Service Worker
 * Uses relative asset paths so caching works identically on localhost and GitHub Pages subpaths.
 */

const CACHE_NAME = 'quick-drum-v11';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/styles.css',
  './js/app.js',
  './js/audio/engine.js',
  './js/audio/synth-drums.js',
  './js/audio/drum-synth.js',
  './js/audio/master-fx.js',
  './js/audio/looper.js',
  './js/audio/wav-export.js',
  './js/state/presets.js',
  './js/state/storage.js',
  './js/state/github-sync.js',
  './js/ui/icons.js',
  './js/ui/timeline.js',
  './js/ui/pad-editor.js',
  './js/ui/drum-synth-view.js',
  './js/ui/master-fx-view.js',
  './js/ui/sync-modal.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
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

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept or cache live GitHub API calls
  if (url.hostname === 'api.github.com') return;

  // Network-first with seamless cache fallback for full offline PWA support
  event.respondWith(
    fetch(req)
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200) {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return networkRes;
      })
      .catch(() => caches.match(req))
  );
});
