import {
  deleteApp,
  getApps,
  initializeApp,
  type FirebaseApp,
  type FirebaseOptions,
} from 'firebase/app';
import {
  getToken,
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  type AppCheck,
} from 'firebase/app-check';
import { getAI, GoogleAIBackend, InferenceSource, type AI, type RequestOptions } from 'firebase/ai';
import { ClassifiedAiError } from './errorHandling';

/**
 * Firebase wiring for Rebrief's two separate inference paths.
 *
 * Cloud path: one FirebaseApp with App Check (reCAPTCHA Enterprise) initialized before
 * Firebase AI Logic, used only for the explicit, approved "suggest next steps" request.
 *
 * On-device path: a separate, isolated FirebaseApp that carries placeholder credentials and a
 * request base URL in the reserved `.invalid` top-level domain. Firebase AI Logic still drives
 * the on-device model through it, but that instance has no route to any server. This matters
 * because the installed SDK (firebase 13.4.0) sends an ONLY_ON_DEVICE request to the cloud when
 * the browser has no `LanguageModel` global. Rebrief guards against that before every call, and
 * this isolation makes sure a missed guard still could not deliver raw notes anywhere.
 */

export const DEFAULT_CLOUD_MODEL_NAME = 'gemini-4-hydrogen';

export interface RebriefFirebaseEnvConfig {
  readonly apiKey: string;
  readonly authDomain?: string;
  readonly projectId: string;
  readonly storageBucket?: string;
  readonly messagingSenderId?: string;
  readonly appId: string;
  readonly recaptchaEnterpriseSiteKey: string;
  readonly useLimitedUseAppCheckTokens: boolean;
  readonly cloudModelName: string;
  readonly devDebugToken?: string;
  readonly configSource: 'vite_env' | 'session_override';
}

export type LocalModelAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable'
  | 'unsupported';

export interface BrowserLocalAiEnvironmentReport {
  readonly isChromeDesktop: boolean;
  readonly isMobile: boolean;
  readonly chromeMajorVersion: number | null;
  readonly browserSummary: string;
  readonly hasPromptApiGlobal: boolean;
  readonly availability: LocalModelAvailability;
  readonly online: boolean;
  readonly serviceWorkerControlled: boolean;
  readonly appShellCachedOffline: boolean;
  readonly cloudConfigured: boolean;
  readonly cloudConfigIssue: string | null;
  readonly cloudConfigSource: 'vite_env' | 'session_override' | null;
  readonly cloudProjectId: string | null;
  readonly cloudModelName: string;
}

const SESSION_CONFIG_STORAGE_KEY = 'rebrief_session_firebase_config_v1';
const CLOUD_APP_PREFIX = 'rebrief-cloud';
const ON_DEVICE_APP_NAME = 'rebrief-on-device-only';

/** Reserved by RFC 2606 / RFC 6761: names under `.invalid` never resolve. */
export const ON_DEVICE_UNROUTABLE_BASE_URL = 'https://on-device-only.invalid';

export const ON_DEVICE_REQUEST_OPTIONS: RequestOptions = Object.freeze({
  baseUrl: ON_DEVICE_UNROUTABLE_BASE_URL,
});

const PLACEHOLDER_MARKERS = [
  'your_firebase_web_api_key_here',
  'your-project-id',
  'your_recaptcha_enterprise_site_key_here',
  '000000000000',
];

function isRealConfiguredValue(val: string | undefined): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  if (trimmed.length < 4) return false;
  return !PLACEHOLDER_MARKERS.some((p) => trimmed.includes(p));
}

function hashConfigFingerprint(config: RebriefFirebaseEnvConfig): string {
  const raw = JSON.stringify([
    config.apiKey,
    config.authDomain ?? '',
    config.projectId,
    config.storageBucket ?? '',
    config.messagingSenderId ?? '',
    config.appId,
    config.recaptchaEnterpriseSiteKey,
    config.useLimitedUseAppCheckTokens,
    config.devDebugToken ?? '',
  ]);
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function normalizeSdkInferenceSource(
  rawSource: string | undefined | null,
): 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN' {
  if (rawSource === InferenceSource.ON_DEVICE) {
    return 'ON_DEVICE';
  }
  if (rawSource === InferenceSource.IN_CLOUD) {
    return 'IN_CLOUD';
  }
  return 'UNKNOWN';
}

interface CloudRuntimeEntry {
  readonly fingerprint: string;
  readonly app: FirebaseApp;
  readonly appCheck: AppCheck;
  readonly ai: AI;
}

let activeCloudRuntime: CloudRuntimeEntry | null = null;

function retireCloudRuntime(entry: CloudRuntimeEntry | null): void {
  if (!entry) return;
  // Deleting the old app stops its App Check refresh timer, so a corrected site key or API key
  // is the only configuration left running.
  void deleteApp(entry.app).catch(() => undefined);
}

/** Drops the active cloud runtime so the next cloud call rebuilds it from current config. */
export function resetCloudRuntimeCache(): void {
  retireCloudRuntime(activeCloudRuntime);
  activeCloudRuntime = null;
}

export function saveSessionFirebaseConfigOverride(
  override: Omit<RebriefFirebaseEnvConfig, 'configSource'> | null,
): void {
  if (typeof globalThis.sessionStorage === 'undefined') return;
  if (!override) {
    globalThis.sessionStorage.removeItem(SESSION_CONFIG_STORAGE_KEY);
  } else {
    globalThis.sessionStorage.setItem(SESSION_CONFIG_STORAGE_KEY, JSON.stringify(override));
  }
  resetCloudRuntimeCache();
}

export function readResolvedFirebaseCloudConfig(): {
  config: RebriefFirebaseEnvConfig | null;
  issue: string | null;
} {
  if (typeof globalThis.sessionStorage !== 'undefined') {
    const rawSession = globalThis.sessionStorage.getItem(SESSION_CONFIG_STORAGE_KEY);
    if (rawSession) {
      try {
        const parsed = JSON.parse(rawSession) as Partial<RebriefFirebaseEnvConfig>;
        if (
          isRealConfiguredValue(parsed.apiKey) &&
          isRealConfiguredValue(parsed.projectId) &&
          isRealConfiguredValue(parsed.appId) &&
          isRealConfiguredValue(parsed.recaptchaEnterpriseSiteKey)
        ) {
          return {
            config: {
              apiKey: parsed.apiKey.trim(),
              authDomain: parsed.authDomain?.trim() || undefined,
              projectId: parsed.projectId.trim(),
              storageBucket: parsed.storageBucket?.trim() || undefined,
              messagingSenderId: parsed.messagingSenderId?.trim() || undefined,
              appId: parsed.appId.trim(),
              recaptchaEnterpriseSiteKey: parsed.recaptchaEnterpriseSiteKey.trim(),
              useLimitedUseAppCheckTokens: Boolean(parsed.useLimitedUseAppCheckTokens),
              cloudModelName: parsed.cloudModelName?.trim() || DEFAULT_CLOUD_MODEL_NAME,
              // Debug tokens exist for local development only and never reach a production build.
              devDebugToken: import.meta.env.DEV
                ? parsed.devDebugToken?.trim() || undefined
                : undefined,
              configSource: 'session_override',
            },
            issue: null,
          };
        }
      } catch {
        // A malformed override is ignored; the build-time configuration is used instead.
      }
    }
  }

  // Each value is read by its full static name. Reading `import.meta.env` as a whole object
  // would copy every VITE_ variable into the bundle, including a local App Check debug token.
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const appId = import.meta.env.VITE_FIREBASE_APP_ID as string | undefined;
  const recaptchaKey = import.meta.env.VITE_FIREBASE_RECAPTCHA_ENTERPRISE_SITE_KEY as
    | string
    | undefined;
  const configuredModel = import.meta.env.VITE_FIREBASE_CLOUD_MODEL as string | undefined;
  const cloudModelName = isRealConfiguredValue(configuredModel)
    ? configuredModel.trim()
    : DEFAULT_CLOUD_MODEL_NAME;

  const missing: string[] = [];
  if (!isRealConfiguredValue(apiKey)) missing.push('VITE_FIREBASE_API_KEY');
  if (!isRealConfiguredValue(projectId)) missing.push('VITE_FIREBASE_PROJECT_ID');
  if (!isRealConfiguredValue(appId)) missing.push('VITE_FIREBASE_APP_ID');
  if (!isRealConfiguredValue(recaptchaKey)) {
    missing.push('VITE_FIREBASE_RECAPTCHA_ENTERPRISE_SITE_KEY');
  }

  if (missing.length > 0) {
    return {
      config: null,
      issue: `Cloud suggestions are not set up in this build. Missing: ${missing.join(', ')}.`,
    };
  }

  // Development only. A production build replaces this variable with `undefined` and fails if
  // the token text is found anywhere in its output (see vite.config.ts).
  const debugToken = import.meta.env.DEV
    ? (import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN as string | undefined)?.trim() ||
      undefined
    : undefined;

  return {
    config: {
      apiKey: apiKey!.trim(),
      authDomain:
        (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim() || undefined,
      projectId: projectId!.trim(),
      storageBucket:
        (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined)?.trim() || undefined,
      messagingSenderId:
        (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined)?.trim() ||
        undefined,
      appId: appId!.trim(),
      recaptchaEnterpriseSiteKey: recaptchaKey!.trim(),
      useLimitedUseAppCheckTokens:
        String(import.meta.env.VITE_FIREBASE_APPCHECK_LIMITED_USE_TOKENS ?? 'false').toLowerCase() ===
        'true',
      cloudModelName,
      devDebugToken: debugToken,
      configSource: 'vite_env',
    },
    issue: null,
  };
}

/**
 * Returns the cloud runtime: FirebaseApp, App Check, then Firebase AI Logic, in that order.
 *
 * It is created lazily, the first time a cloud action runs, so nothing about the cloud (and no
 * reCAPTCHA script) loads at startup. When the configuration changes, including a corrected API
 * key or reCAPTCHA site key for the same project, the previous runtime is deleted and a new one
 * is built under a new app name. That is what makes a correction take effect without an
 * `appCheck/already-initialized` error or a page reload.
 */
export function getInitializedCloudAiRuntime(): {
  app: FirebaseApp;
  appCheck: AppCheck;
  ai: AI;
  config: RebriefFirebaseEnvConfig;
} {
  const { config, issue } = readResolvedFirebaseCloudConfig();
  if (!config) {
    throw new ClassifiedAiError(
      'CLOUD_CONFIG_MISSING',
      issue ?? 'Cloud suggestions are not set up in this build.',
      false,
    );
  }

  const fingerprint = hashConfigFingerprint(config);
  if (activeCloudRuntime && activeCloudRuntime.fingerprint === fingerprint) {
    return { ...activeCloudRuntime, config };
  }

  retireCloudRuntime(activeCloudRuntime);
  activeCloudRuntime = null;

  if (import.meta.env.DEV && config.devDebugToken) {
    // Local development only. `true` makes the SDK print a new token to register in the console.
    (globalThis as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string })
      .FIREBASE_APPCHECK_DEBUG_TOKEN =
      config.devDebugToken === 'true' ? true : config.devDebugToken;
  }

  const firebaseOptions: FirebaseOptions = {
    apiKey: config.apiKey,
    authDomain: config.authDomain,
    projectId: config.projectId,
    storageBucket: config.storageBucket,
    messagingSenderId: config.messagingSenderId,
    appId: config.appId,
  };

  const appName = `${CLOUD_APP_PREFIX}-${fingerprint}`;
  const app =
    getApps().find((a) => a.name === appName) ??
    initializeApp(firebaseOptions, { name: appName, automaticDataCollectionEnabled: false });

  // App Check must exist before getAI(), so every Firebase AI Logic request carries a token.
  const appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(config.recaptchaEnterpriseSiteKey),
    isTokenAutoRefreshEnabled: true,
  });

  const ai = getAI(app, {
    backend: new GoogleAIBackend(),
    useLimitedUseAppCheckTokens: config.useLimitedUseAppCheckTokens,
  });

  activeCloudRuntime = { fingerprint, app, appCheck, ai };
  return { app, appCheck, ai, config };
}

/**
 * Returns the Firebase AI Logic instance used for on-device inference.
 * It never shares an app, credentials, or App Check state with the cloud runtime.
 */
export function getIsolatedOnDeviceAi(): AI {
  const existing = getApps().find((a) => a.name === ON_DEVICE_APP_NAME);
  const localApp =
    existing ??
    initializeApp(
      {
        apiKey: 'on-device-only-no-cloud-credentials',
        projectId: 'on-device-only',
        appId: '1:000000000000:web:ondeviceonly',
      },
      { name: ON_DEVICE_APP_NAME, automaticDataCollectionEnabled: false },
    );
  return getAI(localApp, { backend: new GoogleAIBackend() });
}

/**
 * Attestation gate for the cloud path. Resolves only when App Check has issued a token for this
 * app. The SDK on its own still sends a request when attestation fails (with a placeholder token)
 * and leaves the refusal to the server; calling this first means that in that case the approved
 * text is not transmitted at all.
 */
export async function assertAppCheckIssuesToken(appCheck: AppCheck): Promise<void> {
  let token = '';
  try {
    token = (await getToken(appCheck, false)).token;
  } catch (err) {
    const code = String((err as { code?: unknown } | null)?.code ?? '');
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (offline || code.includes('fetch-network-error')) {
      throw new ClassifiedAiError(
        'OFFLINE_OR_NETWORK',
        'App Check could not be reached, so nothing was sent. Check your connection and send again.',
        true,
      );
    }
    throw new ClassifiedAiError(
      'APP_CHECK_FAILED',
      'App Check could not verify this app, so the approved content was not sent. Check the App Check setup in Settings > Cloud.',
      false,
    );
  }
  if (token.trim().length === 0) {
    throw new ClassifiedAiError(
      'APP_CHECK_FAILED',
      'App Check returned an empty token, so the approved content was not sent.',
      false,
    );
  }
}

export async function verifyAppCheckAttestation(): Promise<{
  ok: boolean;
  detail: string;
}> {
  try {
    const { appCheck, config } = getInitializedCloudAiRuntime();
    const tokenResult = await getToken(appCheck, false);
    if (!tokenResult.token || tokenResult.token.trim().length === 0) {
      return { ok: false, detail: 'App Check returned an empty token.' };
    }
    // The token itself is never shown or stored; only the fact that one was issued.
    return {
      ok: true,
      detail: `App Check issued a token for project "${config.projectId}".`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: `App Check did not issue a token: ${msg.slice(0, 220)}` };
  }
}

async function detectOfflineShellCacheStatus(): Promise<{
  serviceWorkerControlled: boolean;
  appShellCachedOffline: boolean;
}> {
  const swControlled =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller);

  let appShellCachedOffline = false;
  if (typeof globalThis.caches !== 'undefined') {
    try {
      const keys = await globalThis.caches.keys();
      for (const key of keys) {
        if (key.startsWith('rebrief-shell-')) {
          const cache = await globalThis.caches.open(key);
          const indexResp = await cache.match('/index.html', { ignoreVary: true });
          if (indexResp) {
            appShellCachedOffline = true;
            break;
          }
        }
      }
    } catch {
      appShellCachedOffline = false;
    }
  }

  return { serviceWorkerControlled: swControlled, appShellCachedOffline };
}

export const TEXT_ONLY_EXPECTED_IO = {
  expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
};

interface PromptApiGlobal {
  availability: (opts?: object) => Promise<string>;
}

export function getPromptApiGlobal(): PromptApiGlobal | null {
  const lm = (globalThis as unknown as { LanguageModel?: PromptApiGlobal }).LanguageModel;
  return lm && typeof lm.availability === 'function' ? lm : null;
}

/** Asks the browser whether its built-in language model can be used. Never downloads it. */
export async function readLocalModelAvailability(): Promise<LocalModelAvailability> {
  const lm = getPromptApiGlobal();
  if (!lm) {
    return 'unsupported';
  }
  try {
    const status = await lm.availability(TEXT_ONLY_EXPECTED_IO);
    if (
      status === 'available' ||
      status === 'downloadable' ||
      status === 'downloading' ||
      status === 'unavailable'
    ) {
      return status;
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export async function inspectBrowserAndModelCapabilities(): Promise<BrowserLocalAiEnvironmentReport> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const chromeMatch = ua.match(/Chrome\/(\d+)/);
  const isOtherChromium = /Edg\/|OPR\/|Brave\//.test(ua);
  const isMobile = /Android|iPhone|iPad|Mobile/i.test(ua);
  const chromeMajorVersion = chromeMatch && !isOtherChromium ? Number(chromeMatch[1]) : null;
  const isChromeDesktop = chromeMajorVersion !== null && !isMobile;

  const [availability, shellCache] = await Promise.all([
    readLocalModelAvailability(),
    detectOfflineShellCacheStatus(),
  ]);
  const { config, issue } = readResolvedFirebaseCloudConfig();

  const browserSummary = isMobile
    ? 'Mobile browser'
    : chromeMajorVersion !== null
      ? `Chrome ${chromeMajorVersion} on desktop`
      : isOtherChromium
        ? 'Chromium-based browser (not Chrome)'
        : 'Not Chrome';

  return {
    isChromeDesktop,
    isMobile,
    chromeMajorVersion,
    browserSummary,
    hasPromptApiGlobal: getPromptApiGlobal() !== null,
    availability,
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    serviceWorkerControlled: shellCache.serviceWorkerControlled,
    appShellCachedOffline: shellCache.appShellCachedOffline,
    cloudConfigured: Boolean(config),
    cloudConfigIssue: issue,
    cloudConfigSource: config?.configSource ?? null,
    cloudProjectId: config?.projectId ?? null,
    cloudModelName: config?.cloudModelName ?? DEFAULT_CLOUD_MODEL_NAME,
  };
}
