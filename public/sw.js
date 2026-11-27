// Offline application-shell Service Worker for Rebrief.
// Precaches built static application-shell assets (HTML, CSS, JS, manifest, icon) during install
// so first-visit offline reload works without an intermediate online reload.
// NEVER intercepts or caches Firebase AI Logic, Gemini API, App Check, or reCAPTCHA requests.

const CACHE_NAME = '__REBRIEF_CACHE_NAME__';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon.svg',
  /* __REBRIEF_BUILT_ASSETS__ */
];

const NEVER_CACHE_HOST_PATTERNS = [
  'googleapis.com',
  'firebasevertexai.googleapis.com',
  'firebaseappcheck.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'google.com',
  'gstatic.com',
  'recaptcha.net',
];

function resolveCacheName() {
  return CACHE_NAME.includes('__REBRIEF_CACHE_NAME__') ? 'rebrief-shell-dev-v2' : CACHE_NAME;
}

function isBlockedFromCache(url) {
  if (url.origin !== self.location.origin) {
    return true;
  }
  const host = url.hostname.toLowerCase();
  if (NEVER_CACHE_HOST_PATTERNS.some((pattern) => host.includes(pattern))) {
    return true;
  }
  if (url.pathname.startsWith('/__/') || url.pathname.startsWith('/api/')) {
    return true;
  }
  if (url.pathname === '/sw.js') {
    return true;
  }
  return false;
}

self.addEventListener('install', (event) => {
  const activeCacheName = resolveCacheName();
  event.waitUntil(
    caches
      .open(activeCacheName)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const activeCacheName = resolveCacheName();
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('rebrief-shell-') && key !== activeCacheName)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (isBlockedFromCache(url)) {
    return;
  }

  const activeCacheName = resolveCacheName();

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const clone = response.clone();
            caches.open(activeCacheName).then((cache) => cache.put('/index.html', clone));
          }
          return response;
        })
        .catch(async () => {
          const cached =
            (await caches.match('/index.html', { cacheName: activeCacheName })) ||
            (await caches.match('/index.html'));
          return cached || Response.error();
        }),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(request).then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const clone = response.clone();
          caches.open(activeCacheName).then((cache) => cache.put(request, clone));
        }
        return response;
      });
    }),
  );
});
