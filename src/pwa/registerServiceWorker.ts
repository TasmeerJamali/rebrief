/**
 * Registers the offline app-shell service worker (production builds only).
 *
 * The worker caches the application's own files so the app reloads without a connection.
 * It has nothing to do with AI: model requests, App Check and reCAPTCHA traffic are cross-origin
 * and the worker never handles them.
 */

export const APP_UPDATE_READY_EVENT = 'rebrief:update-ready';

export function registerAppShellServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    return;
  }

  // A controller that exists before registration means this is a returning visit. If the
  // controller changes during such a visit, a newer version of the app has taken over and the
  // page should offer a reload. On a first visit the change is just the initial install.
  const hadControllerAtStart = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadControllerAtStart) {
      window.dispatchEvent(new Event(APP_UPDATE_READY_EVENT));
    }
  });

  navigator.serviceWorker.register('/sw.js').catch(() => {
    // The app stays fully usable online if registration is blocked.
  });
}
