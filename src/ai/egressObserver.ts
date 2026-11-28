/**
 * Browser-side observer used for honest reporting in diagnostics.
 *
 * For a bounded window (one diagnostic test or one extraction run) it listens for the requests
 * the page makes and counts those addressed to Firebase AI Logic, Gemini and App Check hosts.
 * A caught exception is never treated as proof that nothing was sent; only this count is reported.
 *
 * It listens with a PerformanceObserver rather than reading the browser's list of past requests,
 * because that list stops growing at a fixed size (250 entries by default) and would then report
 * zero for every later window. Where no observer is available the result says "not supported"
 * instead of zero.
 */

const CLOUD_INFERENCE_HOSTS = [
  'firebasevertexai.googleapis.com',
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  // The on-device path is pinned to this unroutable host. A request addressed to it would be an
  // attempt to reach a model endpoint, so it is counted even though it cannot be delivered.
  'on-device-only.invalid',
];

const APP_CHECK_HOSTS = ['firebaseappcheck.googleapis.com', 'recaptcha.net', 'recaptchaenterprise.googleapis.com'];

interface ObservedEntry {
  readonly name: string;
  readonly startTime: number;
}

export interface EgressWindowSnapshot {
  readonly startedAtPerfNow: number;
  /** Null when this browser cannot observe resource requests. */
  readonly observer: PerformanceObserver | null;
  readonly collected: ObservedEntry[];
}

export interface EgressObservationResult {
  readonly supported: boolean;
  readonly cloudModelRequestsObserved: number;
  readonly appCheckRequestsObserved: number;
  readonly observedHosts: readonly string[];
}

export function beginEgressObservationWindow(): EgressWindowSnapshot {
  const collected: ObservedEntry[] = [];
  const startedAtPerfNow = typeof performance !== 'undefined' ? performance.now() : 0;
  let observer: PerformanceObserver | null = null;

  const Observer = (globalThis as { PerformanceObserver?: typeof PerformanceObserver })
    .PerformanceObserver;
  if (typeof Observer === 'function' && Observer.supportedEntryTypes?.includes('resource')) {
    try {
      observer = new Observer((list) => {
        collected.push(...list.getEntries());
      });
      observer.observe({ type: 'resource' });
    } catch {
      observer = null;
    }
  }
  return { startedAtPerfNow, observer, collected };
}

export function finishEgressObservationWindow(
  windowSnap: EgressWindowSnapshot,
): EgressObservationResult {
  if (!windowSnap.observer) {
    return {
      supported: false,
      cloudModelRequestsObserved: 0,
      appCheckRequestsObserved: 0,
      observedHosts: [],
    };
  }

  // Entries the browser has queued but not delivered yet belong to this window as well.
  const pending = windowSnap.observer.takeRecords();
  windowSnap.observer.disconnect();
  const entries = [...windowSnap.collected, ...pending];

  let cloudModelRequestsObserved = 0;
  let appCheckRequestsObserved = 0;
  const hosts = new Set<string>();

  for (const entry of entries) {
    try {
      const url = new URL(entry.name, globalThis.location?.origin ?? 'http://localhost');
      const host = url.hostname.toLowerCase();
      if (CLOUD_INFERENCE_HOSTS.some((h) => host.includes(h))) {
        cloudModelRequestsObserved += 1;
        hosts.add(host);
      } else if (APP_CHECK_HOSTS.some((h) => host.includes(h))) {
        appCheckRequestsObserved += 1;
        hosts.add(host);
      }
    } catch {
      // not a URL
    }
  }

  return {
    supported: true,
    cloudModelRequestsObserved,
    appCheckRequestsObserved,
    observedHosts: Array.from(hosts),
  };
}
