'use strict';
/* Service Worker: 静的アセットのみキャッシュ。API（/rooms 等）はネットワーク優先で
 * キャッシュしない（ゲーム状態は常にサーバが正）。 */
const CACHE = 'poker-static-v0.2.0';
const STATIC_ASSETS = ['/', '/index.html', '/manifest.json', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  // APIとconfig.jsはネットワーク優先（キャッシュしない）
  if (url.pathname.startsWith('/rooms') || url.pathname === '/config.js') {
    event.respondWith(fetch(event.request));
    return;
  }
  if (STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const network = fetch(event.request).then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          return res;
        }).catch(() => cached);
        return cached || network;
      })
    );
  }
});
