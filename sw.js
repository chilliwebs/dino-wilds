// Dino Wilds service worker - enables offline play
const CACHE_NAME = 'dino-wilds-v3'; // bump this on every deploy to invalidate old caches
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './game.js',
  './net.js',
  './audio.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const isJsOrCss = url.pathname.endsWith('.js') || url.pathname.endsWith('.css');

  // NEVER cache or intercept API / cross-origin requests (e.g. Firebase RTDB signaling).
  // These must always hit the network so multiplayer signaling stays fresh.
  const isCrossOrigin = url.origin !== location.origin;
  if (isCrossOrigin || url.hostname.includes('firebaseio')) {
    return; // let the browser handle it normally (no service-worker caching)
  }

  // Network-first for JS/CSS (critical for multiplayer + fixes), cache fallback for offline
  if (isJsOrCss) {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => caches.match(event.request))
    );
    return;
  }

  // Cache-first for everything else (images, manifest, etc.)
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok && event.request.method === 'GET') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      });
    }).catch(() => caches.match('./index.html'))
  );
});