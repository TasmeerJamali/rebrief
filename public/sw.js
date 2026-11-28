// Rebrief offline application-shell service worker.
//
// What it does: precaches the built shell (HTML, hashed JS/CSS, manifest, icon) at install time so
// the app reloads offline on the very first visit, and serves those files cache-first afterwards.
//
// What it never does: it only ever handles same-origin GET requests for the shell. Model requests,
// Firebase AI Logic, App Check token exchange and reCAPTCHA traffic are cross-origin and are left
// entirely to the browser, so they are never intercepted, stored, or replayed from a cache.

const CACHE_NAME = '__REBRIEF_CACHE_NAME__';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon.svg',
  /* __REBRIEF_BUILT_ASSETS__ */
];

const CACHE_PREFIX = 'rebrief-shell-';
const NAVIGATION_NETWORK_TIMEOUT_MS = 4000;

// `Vary: Origin` (dev preview) or `Vary: Accept-Encoding` (static hosts) must not turn a precached
// shell file into a cache miss when the page requests it with slightly different headers.
const MATCH_OPTIONS = { ignoreVary: true };

function resolveCacheName() {
  return CACHE_NAME.indexOf('__REBRIEF_CACHE_NAME') === 0 ? `${CACHE_PREFIX}dev` : CACHE_NAME;
}

function isShellRequest(url) {
  if (url.origin !== self.location.origin) {
    return false;
  }
  // Reserved hosting/config paths and the worker script itself always go to the network.
  if (url.pathname.startsWith('/__/') || url.pathname.startsWith('/api/')) {
    return false;
  }
  if (url.pathname === '/sw.js') {
    return false;
  }
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(resolveCacheName())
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
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== activeCacheName)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function matchShell(requestOrUrl) {
  const cache = await caches.open(resolveCacheName());
  return cache.match(requestOrUrl, MATCH_OPTIONS);
}

async function networkFirstNavigation(request) {
  const cachedShell = () => matchShell('/index.html');
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('navigation-timeout')), NAVIGATION_NETWORK_TIMEOUT_MS),
      ),
    ]);
    if (response && response.ok && response.type === 'basic') {
      const copy = response.clone();
      caches.open(resolveCacheName()).then((cache) => cache.put('/index.html', copy));
    }
    return response;
  } catch (err) {
    return (await cachedShell()) || Response.error();
  }
}

async function cacheFirstAsset(request) {
  const cached = await matchShell(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response && response.ok && response.type === 'basic') {
    const copy = response.clone();
    caches.open(resolveCacheName()).then((cache) => cache.put(request, copy));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }
  const url = new URL(request.url);
  if (!isShellRequest(url)) {
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  event.respondWith(cacheFirstAsset(request));
});
