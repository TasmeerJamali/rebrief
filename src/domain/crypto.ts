/**
 * Pure Web Crypto SHA-256 and ID helpers (no React or browser-UI dependency).
 */

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

let lastIdMillis = 0;
let idCounterWithinMillis = 0;

/**
 * Creates a unique ID that also sorts in creation order.
 *
 * Layout: `<prefix>_<9 base36 chars of time><3 base36 chars of counter><8 hex chars of randomness>`.
 * The time and counter parts are monotonic within a session, so items created in the same
 * millisecond (for example several suggestions parsed from one model response) keep their
 * insertion order after a reload instead of being shuffled by a random key.
 */
export function createStableId(prefix: string): string {
  let millis = Math.max(Date.now(), lastIdMillis);
  if (millis === lastIdMillis) {
    idCounterWithinMillis += 1;
    if (idCounterWithinMillis >= 36 ** 3) {
      millis += 1;
      idCounterWithinMillis = 0;
    }
  } else {
    idCounterWithinMillis = 0;
  }
  lastIdMillis = millis;

  const timePart = millis.toString(36).padStart(9, '0');
  const counterPart = idCounterWithinMillis.toString(36).padStart(3, '0');
  const randomBytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(randomBytes);
  const randomPart = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${timePart}${counterPart}${randomPart}`;
}

/** Orders two entities by creation time, then by their creation-ordered ID. */
export function compareByCreation(
  a: { readonly createdAt: string; readonly id: string },
  b: { readonly createdAt: string; readonly id: string },
): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function deepFreeze<T>(obj: T): Readonly<T> {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  Object.freeze(obj);
  for (const value of Object.values(obj as Record<string, unknown>)) {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
      deepFreeze(value);
    }
  }
  return obj;
}
