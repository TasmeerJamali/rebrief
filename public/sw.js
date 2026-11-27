// Minimal offline application-shell Service Worker for Rebrief.
// Strictly caches same-origin static shell assets only.
// NEVER intercepts or caches Firebase AI Logic, Gemini API, App Check, or reCAPTCHA requests.

const CACHE_NAME = 'rebrief-shell-v1';
const CORE_SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'];

const NEVER_CACHE_HOST_PATTERNS = [
  'googleapis.com',
  'firebasevertexai.googleapis.com',
  'firebaseappcheck.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'generativelanguage.googleapis.com',
  'google.com',
  'gstatic.com',
];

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
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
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

  // Navigation requests fall back to cached index.html when offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', clone));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached || Response.error();
        }),
    );
    return;
  }

  // Static build assets (/assets/*, icons, manifest): cache-first with network populate
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic' && url.pathname !== '/sw.js') {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    }),
  );
});
