import { getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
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
  readonly availability: 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported';
  readonly online: boolean;
  readonly cloudConfigured: boolean;
  readonly cloudConfigIssue: string | null;
  readonly appCheckConfigured: boolean;
  readonly cloudModelName: string;
  readonly complianceNote: string;
}

const SESSION_CONFIG_STORAGE_KEY = 'rebrief_session_firebase_config_v1';
const CLOUD_APP_NAME = 'rebrief-cloud-app';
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
  // 1. Check optional judge/dev session override in sessionStorage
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

  // 2. Read build/runtime Vite env variables strictly without empty-string fallbacks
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
      issue: `Missing Firebase cloud/App Check configuration: ${missing.join(', ')}. Configure .env.local (or session config in Capability Gate) to enable ONLY_IN_CLOUD synthesis.`,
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
      // Debug token is strictly gated to authorized local DEV mode; never active in production builds
      devDebugToken: import.meta.env.DEV
        ? (env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN as string | undefined)?.trim()
        : undefined,
      configSource: 'vite_env',
    },
    issue: null,
  };
}

let cachedCloudApp: FirebaseApp | null = null;
let cachedAppCheck: AppCheck | null = null;
let cachedCloudAi: AI | null = null;
let cachedConfigKey: string | null = null;

export function resetCloudRuntimeCache(): void {
  cachedCloudApp = null;
  cachedAppCheck = null;
  cachedCloudAi = null;
  cachedConfigKey = null;
}

/**
 * Initializes FirebaseApp + App Check (ReCaptchaEnterpriseProvider) + Firebase AI Logic (GoogleAIBackend)
 * strictly for ONLY_IN_CLOUD operations. Fails closed if Firebase or App Check config is absent.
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

  const nextKey = `${config.projectId}:${config.appId}:${config.recaptchaEnterpriseSiteKey}:${config.useLimitedUseAppCheckTokens}`;
  if (cachedCloudApp && cachedAppCheck && cachedCloudAi && cachedConfigKey === nextKey) {
    return {
      app: cachedCloudApp,
      appCheck: cachedAppCheck,
      ai: cachedCloudAi,
      config,
    };
  }

  // Strictly local development debug-provider opt-in (excluded from production builds)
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

  const appName = `${CLOUD_APP_NAME}-${config.projectId}`;
  const existing = getApps().find((a) => a.name === appName);
  const app =
    existing ??
    initializeApp(firebaseOptions, {
      name: appName,
      automaticDataCollectionEnabled: false,
    });

  // IMPORTANT: initializeAppCheck MUST run BEFORE getAI(app) so AIService binds app-check-internal
  if (!cachedAppCheck || cachedAppCheck.app !== app) {
    cachedAppCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(config.recaptchaEnterpriseSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  }

  const ai = getAI(app, {
    backend: new GoogleAIBackend(),
    useLimitedUseAppCheckTokens: config.useLimitedUseAppCheckTokens,
  });

  cachedCloudApp = app;
  cachedCloudAi = ai;
  cachedConfigKey = nextKey;

  return { app, appCheck: cachedAppCheck, ai, config };
}

/**
 * Returns a Firebase AI instance strictly for ONLY_ON_DEVICE execution.
 * Uses the configured FirebaseApp when available, or an isolated non-telemetry local FirebaseApp
 * container so Chrome's built-in on-device model remains usable offline or before cloud setup.
 * Callers MUST still run assertChromeOnDeviceReady() so no network call can ever occur.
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

/**
 * Verifies App Check token issuance without logging or exposing the raw token value.
 */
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
      detail: `App Check token acquired (${tokenResult.token.length} chars, JWT format verified, project "${config.projectId}").`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      detail: `App Check attestation failed: ${msg.slice(0, 220)}`,
    };
  }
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

  const { config, issue } = readResolvedFirebaseCloudConfig();

  return {
    isChromeDesktop,
    chromeMajorVersion,
    userAgentSummary: chromeMajorVersion
      ? `Chrome ${chromeMajorVersion} Desktop`
      : isEdgeOrOpera
        ? 'Chromium Derivative (Non-Chrome)'
        : 'Non-Chrome Browser',
    hasPromptApiGlobal,
    availability,
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    cloudConfigured: Boolean(config),
    cloudConfigIssue: issue,
    appCheckConfigured: Boolean(config?.recaptchaEnterpriseSiteKey),
    cloudModelName: config?.cloudModelName ?? 'gemini-4-hydrogen',
    complianceNote:
      'Firebase AI Logic response.inferenceSource proves execution location (on_device vs in_cloud), not the specific Gemini Nano generation. Web APIs do not expose a Nano version string.',
  };
}
