/**
 * Independent browser-side egress observer for honest diagnostic reporting.
 * Checks Resource Timing entries for Firebase AI Logic / Gemini / App Check endpoints
 * during a bounded diagnostic probe or local extraction window—never claiming "no cloud fallback"
 * merely from catching an exception.
 */

const CLOUD_INFERENCE_HOSTS = [
  'firebasevertexai.googleapis.com',
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
];

const APP_CHECK_HOSTS = [
  'firebaseappcheck.googleapis.com',
  'recaptcha.net',
];

export interface EgressWindowSnapshot {
  readonly baselineResourceCount: number;
  readonly startedAtPerfNow: number;
}

export interface EgressObservationResult {
  readonly supported: boolean;
  readonly cloudModelRequestsObserved: number;
  readonly appCheckRequestsObserved: number;
  readonly observedHosts: readonly string[];
}

export function beginEgressObservationWindow(): EgressWindowSnapshot {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return { baselineResourceCount: 0, startedAtPerfNow: 0 };
  }
  const entries = performance.getEntriesByType('resource');
  return {
    baselineResourceCount: entries.length,
    startedAtPerfNow: performance.now(),
  };
}

export function finishEgressObservationWindow(
  windowSnap: EgressWindowSnapshot,
): EgressObservationResult {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return {
      supported: false,
      cloudModelRequestsObserved: 0,
      appCheckRequestsObserved: 0,
      observedHosts: [],
    };
  }
  const entries = performance.getEntriesByType('resource');
  const recent = entries.slice(windowSnap.baselineResourceCount);
  let cloudModelRequestsObserved = 0;
  let appCheckRequestsObserved = 0;
  const hosts = new Set<string>();

  for (const entry of recent) {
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
      // ignore non-URL entries
    }
  }

  return {
    supported: true,
    cloudModelRequestsObserved,
    appCheckRequestsObserved,
    observedHosts: Array.from(hosts),
  };
}
