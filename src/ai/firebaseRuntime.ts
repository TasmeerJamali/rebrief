import {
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
import { getAI, GoogleAIBackend, InferenceSource, type AI } from 'firebase/ai';
import { ClassifiedAiError } from './errorHandling';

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

export interface BrowserLocalAiEnvironmentReport {
  readonly isChromeDesktop: boolean;
  readonly chromeMajorVersion: number | null;
  readonly userAgentSummary: string;
  readonly hasPromptApiGlobal: boolean;
  readonly availability:
    | 'available'
    | 'downloadable'
    | 'downloading'
    | 'unavailable'
    | 'unsupported';
  readonly online: boolean;
  readonly serviceWorkerControlled: boolean;
  readonly appShellCachedOffline: boolean;
  readonly cloudConfigured: boolean;
  readonly cloudConfigIssue: string | null;
  readonly appCheckConfigured: boolean;
  readonly cloudModelName: string;
  readonly complianceNote: string;
}

const SESSION_CONFIG_STORAGE_KEY = 'rebrief_session_firebase_config_v1';
const CLOUD_APP_PREFIX = 'rebrief-cloud-app';
const LOCAL_BRIDGE_APP_NAME = 'rebrief-on-device-bridge';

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
    config.cloudModelName,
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
  rawSource: string | undefined,
): 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN' {
  if (rawSource === InferenceSource.ON_DEVICE || rawSource === 'ON_DEVICE') {
    return 'ON_DEVICE';
  }
  if (rawSource === InferenceSource.IN_CLOUD || rawSource === 'IN_CLOUD') {
    return 'IN_CLOUD';
  }
  return 'UNKNOWN';
}

interface CloudRuntimeEntry {
  readonly app: FirebaseApp;
  readonly appCheck: AppCheck;
  readonly ai: AI;
}

const runtimeByFingerprint = new Map<string, CloudRuntimeEntry>();
let activeFingerprint: string | null = null;

export function resetCloudRuntimeCache(): void {
  activeFingerprint = null;
}

export function saveSessionFirebaseConfigOverride(
  override: Omit<RebriefFirebaseEnvConfig, 'configSource'> | null,
): void {
  if (typeof globalThis.sessionStorage === 'undefined') return;
  if (!override) {
    globalThis.sessionStorage.removeItem(SESSION_CONFIG_STORAGE_KEY);
    resetCloudRuntimeCache();
    return;
  }
  globalThis.sessionStorage.setItem(SESSION_CONFIG_STORAGE_KEY, JSON.stringify(override));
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
              authDomain: parsed.authDomain?.trim(),
              projectId: parsed.projectId.trim(),
              storageBucket: parsed.storageBucket?.trim(),
              messagingSenderId: parsed.messagingSenderId?.trim(),
              appId: parsed.appId.trim(),
              recaptchaEnterpriseSiteKey: parsed.recaptchaEnterpriseSiteKey.trim(),
              useLimitedUseAppCheckTokens: Boolean(parsed.useLimitedUseAppCheckTokens),
              cloudModelName: parsed.cloudModelName?.trim() || 'gemini-4-hydrogen',
              devDebugToken: import.meta.env.DEV ? parsed.devDebugToken?.trim() : undefined,
              configSource: 'session_override',
            },
            issue: null,
          };
        }
      } catch {
        // Ignore malformed session override and fall through to env check
      }
    }
  }

  const env = import.meta.env ?? {};
  const apiKey = env.VITE_FIREBASE_API_KEY as string | undefined;
  const projectId = env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const appId = env.VITE_FIREBASE_APP_ID as string | undefined;
  const recaptchaKey = env.VITE_FIREBASE_RECAPTCHA_ENTERPRISE_SITE_KEY as string | undefined;
  const cloudModelName =
    isRealConfiguredValue(env.VITE_FIREBASE_CLOUD_MODEL as string | undefined)
      ? (env.VITE_FIREBASE_CLOUD_MODEL as string).trim()
      : 'gemini-4-hydrogen';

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
      issue: `Missing Firebase cloud/App Check configuration: ${missing.join(', ')}. Add credentials in .env.local or Settings → Cloud to enable cloud suggestions.`,
    };
  }

  return {
    config: {
      apiKey: apiKey!.trim(),
      authDomain: (env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim(),
      projectId: projectId!.trim(),
      storageBucket: (env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined)?.trim(),
      messagingSenderId: (env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined)?.trim(),
      appId: appId!.trim(),
      recaptchaEnterpriseSiteKey: recaptchaKey!.trim(),
      useLimitedUseAppCheckTokens:
        String(env.VITE_FIREBASE_APPCHECK_LIMITED_USE_TOKENS ?? 'false').toLowerCase() === 'true',
      cloudModelName,
      devDebugToken: import.meta.env.DEV
        ? (env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN as string | undefined)?.trim()
        : undefined,
      configSource: 'vite_env',
    },
    issue: null,
  };
}

/**
 * Initializes FirebaseApp + App Check (ReCaptchaEnterpriseProvider) + Firebase AI Logic (GoogleAIBackend)
 * strictly for ONLY_IN_CLOUD operations.
 * Uses a full-config fingerprint and fresh isolated FirebaseApp instance on credential or site-key updates
 * so correcting same-project credentials or reCAPTCHA keys takes effect immediately without
 * appCheck/already-initialized errors.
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
      issue ?? 'Firebase cloud and App Check configuration is missing.',
      false,
    );
  }

  const fingerprint = hashConfigFingerprint(config);
  const existingEntry = runtimeByFingerprint.get(fingerprint);
  if (existingEntry) {
    activeFingerprint = fingerprint;
    return {
      app: existingEntry.app,
      appCheck: existingEntry.appCheck,
      ai: existingEntry.ai,
      config,
    };
  }

  if (import.meta.env.DEV && config.devDebugToken) {
    const globalSelf = globalThis as unknown as {
      FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string;
    };
    globalSelf.FIREBASE_APPCHECK_DEBUG_TOKEN =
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

  const appName = `${CLOUD_APP_PREFIX}-${config.projectId}-${fingerprint}`;
  const app =
    getApps().find((a) => a.name === appName) ??
    initializeApp(firebaseOptions, {
      name: appName,
    });

  // IMPORTANT: initializeAppCheck MUST run BEFORE getAI(app) so AIService binds app-check-internal
  const appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(config.recaptchaEnterpriseSiteKey),
    isTokenAutoRefreshEnabled: true,
  });

  const ai = getAI(app, {
    backend: new GoogleAIBackend(),
    useLimitedUseAppCheckTokens: config.useLimitedUseAppCheckTokens,
  });

  const createdEntry: CloudRuntimeEntry = { app, appCheck, ai };
  runtimeByFingerprint.set(fingerprint, createdEntry);
  activeFingerprint = fingerprint;
  void activeFingerprint;

  return { app, appCheck, ai, config };
}

/**
 * Returns a Firebase AI instance strictly for ONLY_ON_DEVICE execution.
 * Uses an isolated non-telemetry local FirebaseApp container when cloud credentials are unconfigured
 * so Chrome's built-in local model works offline or before cloud setup.
 */
export function getInitializedOnDeviceAiInstance(): AI {
  const { config } = readResolvedFirebaseCloudConfig();
  if (config) {
    return getInitializedCloudAiRuntime().ai;
  }

  const existing = getApps().find((a) => a.name === LOCAL_BRIDGE_APP_NAME);
  const localApp =
    existing ??
    initializeApp(
      {
        apiKey: 'local-on-device-only-no-cloud-calls',
        projectId: 'rebrief-local-on-device',
        appId: '1:000000000000:web:localondeviceonly',
      },
      {
        name: LOCAL_BRIDGE_APP_NAME,
        automaticDataCollectionEnabled: false,
      },
    );

  return getAI(localApp, { backend: new GoogleAIBackend() });
}

export async function verifyAppCheckAttestation(): Promise<{
  ok: boolean;
  detail: string;
}> {
  try {
    const { appCheck, config } = getInitializedCloudAiRuntime();
    const tokenResult = await getToken(appCheck, false);
    if (!tokenResult.token || tokenResult.token.trim().length === 0) {
      return {
        ok: false,
        detail: 'App Check returned an empty token.',
      };
    }
    return {
      ok: true,
      detail: `App Check token acquired (${tokenResult.token.length} chars, project "${config.projectId}").`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      detail: `App Check attestation failed: ${msg.slice(0, 220)}`,
    };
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
          const indexResp = await cache.match('/index.html');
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

export async function inspectBrowserAndModelCapabilities(): Promise<BrowserLocalAiEnvironmentReport> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  const chromeMatch = ua.match(/Chrome\/(\d+)/);
  const isEdgeOrOpera = /Edg\/|OPR\//.test(ua);
  const chromeMajorVersion = chromeMatch && !isEdgeOrOpera ? Number(chromeMatch[1]) : null;
  const isChromeDesktop =
    chromeMajorVersion !== null &&
    chromeMajorVersion >= 139 &&
    !/Android|iPhone|iPad/i.test(ua);

  const lm = (
    globalThis as unknown as {
      LanguageModel?: {
        availability: (opts?: object) => Promise<string>;
      };
    }
  ).LanguageModel;

  const hasPromptApiGlobal = Boolean(lm && typeof lm.availability === 'function');
  let availability: BrowserLocalAiEnvironmentReport['availability'] = 'unsupported';

  if (hasPromptApiGlobal && lm) {
    try {
      const status = await lm.availability({
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      });
      if (
        status === 'available' ||
        status === 'downloadable' ||
        status === 'downloading' ||
        status === 'unavailable'
      ) {
        availability = status;
      } else {
        availability = 'unavailable';
      }
    } catch {
      availability = 'unavailable';
    }
  }

  const [{ config, issue }, shellCache] = await Promise.all([
    Promise.resolve(readResolvedFirebaseCloudConfig()),
    detectOfflineShellCacheStatus(),
  ]);

  return {
    isChromeDesktop,
    chromeMajorVersion,
    userAgentSummary: chromeMajorVersion
      ? `Chrome ${chromeMajorVersion} Desktop`
      : isEdgeOrOpera
        ? 'Chromium Browser (Non-Chrome)'
        : /Android|iPhone|iPad/i.test(ua)
          ? 'Mobile Browser (Manual Review & Export Mode)'
          : 'Non-Chrome Browser',
    hasPromptApiGlobal,
    availability,
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    serviceWorkerControlled: shellCache.serviceWorkerControlled,
    appShellCachedOffline: shellCache.appShellCachedOffline,
    cloudConfigured: Boolean(config),
    cloudConfigIssue: issue,
    appCheckConfigured: Boolean(config?.recaptchaEnterpriseSiteKey),
    cloudModelName: config?.cloudModelName ?? 'gemini-4-hydrogen',
    complianceNote:
      'response.inferenceSource indicates execution location ("on_device" vs "in_cloud"), not model generation. Enable chrome://flags/#prompt-api, #prompt-api-multimodal-input, and #gemma4-for-built-in-ai where supported.',
  };
}
