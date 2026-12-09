/* iMessage service worker (v1.4.0).
   Cache rules — written to stop the two bugs that kept biting this app:
   1. The old worker cached EVERY GET response, including cross-origin
      API calls (Firebase, link previews) and error pages, so stale or
      broken responses could be served later.
   2. It never claimed clients, so a new version sat idle until the
      user reloaded twice.
   Now: only same-origin app-shell files are cached, only successful
   (response.ok) responses, and the new worker takes over immediately.
   Navigations (index.html) are network-first so a re-upload reaches
   users right away, with the cache only as an offline fallback.
   No ads, no tracking, nothing is uploaded. */
const CACHE = 'imessage-v7';
const APP_SHELL = [
  './',
  'index.html',
  'manifest.json',
  'icon-192.png',
  'icon-512.png',
  'icon-512-maskable.png'
];
const MAX_ENTRIES = 50;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(
        APP_SHELL.map((url) => cache.add(url).catch(() => {}))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isSameOrigin(request) {
  try {
    return new URL(request.url).origin === self.location.origin;
  } catch (e) {
    return false;
  }
}

async function trimCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length > MAX_ENTRIES) {
      await Promise.all(keys.slice(0, keys.length - MAX_ENTRIES).map((k) => cache.delete(k)));
    }
  } catch (e) {}
}

async function cacheOkResponse(cache, request, response) {
  if (!response || !response.ok) return;
  try {
    await cache.put(request, response.clone());
    await trimCache(cache);
  } catch (e) {}
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  // Never cache other sites' responses (Firebase, link previews, Google):
  // those must always come fresh from the network.
  if (!isSameOrigin(request)) return;

  // A no-store / reload request must never be answered from the cache.
  // Settings → Check for Updates fetches index.html with cache:'no-store'
  // precisely so it reads the server copy; without this bypass the
  // cache-first branch below would return the stored copy and the check
  // would wrongly report "latest version" when a newer one is live.
  if (request.cache === 'no-store' || request.cache === 'reload') {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          const cache = await caches.open(CACHE);
          await cacheOkResponse(cache, request, response);
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  if (request.mode === 'navigate') {
    // App page: network first, cache the fresh copy, fall back to cache.
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          const cache = await caches.open(CACHE);
          await cacheOkResponse(cache, request, response);
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          return caches.match('./');
        })
    );
    return;
  }

  // Static app files (icons, manifest): cache first, refresh in background.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then(async (response) => {
          const cache = await caches.open(CACHE);
          await cacheOkResponse(cache, request, response);
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
