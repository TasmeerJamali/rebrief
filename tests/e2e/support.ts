import { expect, type BrowserContext, type Page, type Request, type Route } from '@playwright/test';

/**
 * Shared helpers for the browser tests.
 *
 * These tests run the production build in real Chrome. Two things are never real in them, and
 * every test that uses one says so in its title:
 *   - "synthetic on-device model": Chrome's Prompt API (`LanguageModel`) is replaced by a small
 *     scripted stand-in, because an automated Chrome profile cannot load the real model.
 *   - "synthetic Google endpoints": requests to reCAPTCHA, App Check and the Gemini endpoint are
 *     answered by the test itself and never leave this machine.
 * Neither is evidence of real model execution. Real runs are recorded in evidence/.
 */

export const APP_ORIGIN = 'http://127.0.0.1:4179';

export interface ObservedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | null;
}

export interface SyntheticEndpoint {
  readonly name: string;
  matches(url: URL): boolean;
  respond(route: Route, request: Request): Promise<void>;
}

export interface NetworkGuard {
  /** Every request that tried to leave the app's own origin, in order. */
  readonly external: ObservedRequest[];
  to(hostFragment: string): ObservedRequest[];
}

function isLocal(url: URL): boolean {
  return url.hostname === '127.0.0.1' || url.hostname === 'localhost';
}

/**
 * Records every request that leaves the app's origin and stops it from reaching the internet.
 * A request is answered only if one of the given synthetic endpoints claims it; anything else is
 * aborted. Tests can therefore assert exactly what would have been transmitted, and placeholder
 * configuration values can never reach a real Google server.
 */
export async function guardNetwork(
  context: BrowserContext,
  endpoints: readonly SyntheticEndpoint[] = [],
): Promise<NetworkGuard> {
  const external: ObservedRequest[] = [];
  await context.route(
    (url) => (url.protocol === 'http:' || url.protocol === 'https:') && !isLocal(url),
    async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') {
        // CORS preflight carries no content. Answer it so the real request can be observed.
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': APP_ORIGIN,
            'access-control-allow-methods': 'GET, POST, OPTIONS',
            'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
            'access-control-allow-credentials': 'true',
          },
        });
        return;
      }
      external.push({
        url: request.url(),
        method: request.method(),
        headers: request.headers(),
        body: request.postData(),
      });
      const url = new URL(request.url());
      const endpoint = endpoints.find((e) => e.matches(url));
      if (endpoint) {
        await endpoint.respond(route, request);
        return;
      }
      await route.abort('blockedbyclient');
    },
  );
  return {
    external,
    to: (hostFragment) => external.filter((r) => new URL(r.url).hostname.includes(hostFragment)),
  };
}

/** Passive variant: records requests that leave the origin without intercepting anything. */
export function watchExternalRequests(context: BrowserContext): ObservedRequest[] {
  const seen: ObservedRequest[] = [];
  context.on('request', (request) => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !isLocal(url)) {
      seen.push({
        url: request.url(),
        method: request.method(),
        headers: request.headers(),
        body: request.postData(),
      });
    }
  });
  return seen;
}

/** Makes the page behave like a browser that has no Prompt API at all. */
export async function removePromptApi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'LanguageModel', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });
}

export interface SyntheticModelCall {
  readonly system: string;
  readonly prompt: string;
  readonly hadResponseConstraint: boolean;
  readonly online: boolean;
}

/**
 * Installs the synthetic on-device model: a scripted stand-in for Chrome's `LanguageModel`.
 * It answers each request with the reply registered for the notes title found in the prompt.
 * Firebase AI Logic in the page is real and drives this stand-in exactly as it drives Chrome's
 * own model; only the model's "thinking" is scripted.
 */
export async function installSyntheticOnDeviceModel(
  page: Page,
  repliesByNotesTitle: Record<string, unknown>,
  options: { availability?: string; delayMs?: number; needsDownload?: boolean } = {},
): Promise<void> {
  await page.addInitScript(
    ({ replies, availability, delayMs, needsDownload }) => {
      const calls: unknown[] = [];
      Object.defineProperty(window, '__syntheticModelCalls', { value: calls, configurable: true });
      const selfTestReply = JSON.stringify({
        decision: 'Build the desktop Chrome web app first.',
        quotation:
          'Approved platform note: build the desktop Chrome web app first so raw notes stay in browser storage.',
      });
      type Message = { content: { value: string }[] };
      // With needsDownload, the stand-in behaves like a model that has to be downloaded first:
      // it reports "downloadable" until a create() call with a progress monitor has finished.
      let downloaded = !needsDownload;
      const stub = {
        availability: async () => (downloaded ? availability : 'downloadable'),
        create: async (createOptions?: {
          initialPrompts?: Message[];
          monitor?: (target: EventTarget) => void;
        }) => {
          if (!downloaded) {
            const target = new EventTarget();
            createOptions?.monitor?.(target);
            for (const loaded of [0.25, 0.6, 1]) {
              await new Promise((resolve) => setTimeout(resolve, 150));
              const event = new Event('downloadprogress') as Event & { loaded: number };
              event.loaded = loaded;
              target.dispatchEvent(event);
            }
            downloaded = true;
          }
          const system = createOptions?.initialPrompts?.[0]?.content?.[0]?.value ?? '';
          return {
            prompt: async (contents: Message[], promptOptions?: { responseConstraint?: unknown }) => {
              const prompt = contents
                .map((message) => message.content.map((part) => part.value).join(''))
                .join('\n');
              calls.push({
                system,
                prompt,
                hadResponseConstraint: Boolean(promptOptions?.responseConstraint),
                online: navigator.onLine,
              });
              if (delayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, delayMs));
              }
              if (prompt.startsWith('Note:')) {
                return selfTestReply;
              }
              const title = Object.keys(replies).find((t) => prompt.includes(`Notes title: ${t}`));
              return JSON.stringify(title ? replies[title] : { candidates: [] });
            },
            destroy: () => undefined,
          };
        },
      };
      Object.defineProperty(window, 'LanguageModel', {
        value: stub,
        configurable: true,
        writable: true,
      });
    },
    {
      replies: repliesByNotesTitle,
      availability: options.availability ?? 'available',
      delayMs: options.delayMs ?? 0,
      needsDownload: options.needsDownload ?? false,
    },
  );
}

export async function readSyntheticModelCalls(page: Page): Promise<SyntheticModelCall[]> {
  return page.evaluate(
    () => (window as unknown as { __syntheticModelCalls?: SyntheticModelCall[] }).__syntheticModelCalls ?? [],
  );
}

// ---------------------------------------------------------------------------
// Synthetic Google endpoints for the cloud path
// ---------------------------------------------------------------------------

export const SYNTHETIC_CLOUD_CONFIG = {
  projectId: 'synthetic-rebrief-e2e',
  apiKey: 'synthetic-web-api-key-not-a-real-key',
  appId: '1:424242424242:web:e2e0e2e0e2e0',
  goodSiteKey: 'synthetic-site-key-good',
  badSiteKey: 'synthetic-site-key-wrong',
  appCheckToken: 'SYNTHETIC_APP_CHECK_TOKEN_FOR_TESTS',
} as const;

const CORS_HEADERS = {
  'access-control-allow-origin': APP_ORIGIN,
  'access-control-allow-credentials': 'true',
};

/**
 * Stand-in for the reCAPTCHA Enterprise script. It issues a fake attestation string that names
 * the site key it was rendered with, so the fake App Check exchange can tell a correct key from
 * a wrong one. No CAPTCHA is involved or solved.
 */
export function syntheticRecaptchaScript(): SyntheticEndpoint {
  const script = `
    (function () {
      var widgets = [];
      window.grecaptcha = window.grecaptcha || {};
      window.grecaptcha.enterprise = {
        ready: function (cb) { cb(); },
        render: function (container, params) { widgets.push(params); return widgets.length - 1; },
        execute: function (widgetId) {
          var params = widgets[widgetId] || {};
          if (typeof params.callback === 'function') { params.callback('synthetic'); }
          return Promise.resolve('SYNTHETIC_ATTESTATION::' + params.sitekey);
        }
      };
    })();
  `;
  return {
    name: 'synthetic reCAPTCHA Enterprise script',
    matches: (url) => url.hostname === 'www.google.com' && url.pathname.startsWith('/recaptcha/'),
    respond: (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: script }),
  };
}

/** Stand-in for the App Check token exchange. Accepts only the "good" site key. */
export function syntheticAppCheckExchange(): SyntheticEndpoint {
  return {
    name: 'synthetic App Check exchange',
    matches: (url) => url.hostname === 'content-firebaseappcheck.googleapis.com',
    respond: async (route, request) => {
      const body = request.postData() ?? '';
      if (body.includes(`SYNTHETIC_ATTESTATION::${SYNTHETIC_CLOUD_CONFIG.goodSiteKey}`)) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: CORS_HEADERS,
          body: JSON.stringify({ token: SYNTHETIC_CLOUD_CONFIG.appCheckToken, ttl: '3600s' }),
        });
        return;
      }
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        headers: CORS_HEADERS,
        body: JSON.stringify({
          error: { code: 403, message: 'Synthetic: attestation rejected.', status: 'PERMISSION_DENIED' },
        }),
      });
    },
  };
}

export interface SyntheticGeminiOptions {
  /** Builds the model's JSON answer from the request it received. */
  reply: (requestBody: GenerateContentBody) => unknown;
  /** Resolved by the test to release a held reply. */
  holdUntil?: Promise<void>;
}

export interface GenerateContentBody {
  readonly contents: { role?: string; parts: { text?: string }[] }[];
  readonly generationConfig?: { responseMimeType?: string; responseSchema?: unknown };
  readonly systemInstruction?: unknown;
  readonly [key: string]: unknown;
}

/**
 * Stand-in for the Gemini endpoint behind Firebase AI Logic. Like the real service with App
 * Check enforced, it refuses any request that does not carry the token issued by the exchange.
 */
export function syntheticGeminiEndpoint(options: SyntheticGeminiOptions): SyntheticEndpoint {
  return {
    name: 'synthetic Gemini endpoint',
    matches: (url) => url.hostname === 'firebasevertexai.googleapis.com',
    respond: async (route, request) => {
      if (request.headers()['x-firebase-appcheck'] !== SYNTHETIC_CLOUD_CONFIG.appCheckToken) {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          headers: CORS_HEADERS,
          body: JSON.stringify({
            error: {
              code: 401,
              message: 'Synthetic: App Check token is invalid.',
              status: 'UNAUTHENTICATED',
            },
          }),
        });
        return;
      }
      if (options.holdUntil) {
        await options.holdUntil;
      }
      const body = JSON.parse(request.postData() ?? '{}') as GenerateContentBody;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: CORS_HEADERS,
        body: JSON.stringify({
          candidates: [
            {
              content: { role: 'model', parts: [{ text: JSON.stringify(options.reply(body)) }] },
              finishReason: 'STOP',
              index: 0,
            },
          ],
        }),
      });
    },
  };
}

/** Enters the synthetic Firebase settings through Settings > Cloud, as a developer would. */
export async function enterSyntheticCloudSettings(page: Page, siteKey: string): Promise<void> {
  await page.getByTestId('nav-settings-btn').click();
  await page.getByTestId('settings-tab-cloud').click();
  const form = page.locator('details', { hasText: 'Use different Firebase settings for this session' });
  if (!(await page.getByTestId('cloud-project-id-input').isVisible())) {
    await form.locator('summary').click();
  }
  await page.getByTestId('cloud-project-id-input').fill(SYNTHETIC_CLOUD_CONFIG.projectId);
  await page.getByTestId('cloud-api-key-input').fill(SYNTHETIC_CLOUD_CONFIG.apiKey);
  await page.getByTestId('cloud-app-id-input').fill(SYNTHETIC_CLOUD_CONFIG.appId);
  await page.getByTestId('cloud-recaptcha-key-input').fill(siteKey);
  await page.getByTestId('save-cloud-config-btn').click();
  await expect(page.getByTestId('cloud-config-saved-banner')).toContainText('now in use');
  await expect(page.getByTestId('cloud-config-status')).toContainText(
    `Set up for Firebase project "${SYNTHETIC_CLOUD_CONFIG.projectId}"`,
  );
}

// ---------------------------------------------------------------------------
// Common UI steps
// ---------------------------------------------------------------------------

/** Resolves once the app has opened its storage and is showing one of its views. */
export async function waitForAppReady(page: Page): Promise<void> {
  await page
    .locator(
      [
        '[data-testid="welcome-empty-state"]',
        '[data-testid="sources-screen"]',
        '[data-testid="review-screen"]',
        '[data-testid="conflict-comparison-view"]',
        '[data-testid="handoff-screen"]',
        '[data-testid="settings-screen"]',
      ].join(', '),
    )
    .first()
    .waitFor();
}

export async function addNotes(page: Page, title: string, body: string): Promise<void> {
  await waitForAppReady(page);
  const firstUse = page.getByTestId('first-use-add-notes-btn');
  if (await firstUse.isVisible()) {
    await firstUse.click();
  } else {
    await page.getByTestId('nav-sources-btn').click();
    await page.getByTestId('open-import-source-btn').click();
  }
  await page.getByTestId('source-title-input').fill(title);
  await page.getByTestId('source-content-textarea').fill(body);
  await page.getByTestId('submit-source-btn').click();
  await expect(page.getByTestId('import-notes-dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible();
}

export async function addItemByHand(
  page: Page,
  item: {
    type?: 'decision' | 'constraint' | 'task' | 'question';
    sourceTitle?: string;
    statement: string;
    quotation: string;
    confirm: boolean;
  },
): Promise<void> {
  await page.getByTestId('nav-workspace-btn').click();
  await page.getByTestId('open-manual-item-btn').click();
  if (item.type) {
    await page.getByTestId('manual-type-select').selectOption(item.type);
  }
  if (item.sourceTitle) {
    await page.getByTestId('manual-source-select').selectOption({ label: item.sourceTitle });
  }
  await page.getByTestId('manual-statement-input').fill(item.statement);
  await page.getByTestId('manual-quote-input').fill(item.quotation);
  await page.getByTestId('manual-confirm-checkbox').setChecked(item.confirm);
  await page.getByTestId('submit-manual-item-btn').click();
  await expect(page.getByTestId('manual-item-dialog')).toHaveCount(0);
}

export async function openReviewedSample(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('welcome-load-sample-btn').click();
  await expect(page.getByTestId('sources-screen')).toBeVisible();
  await page.getByTestId('nav-workspace-btn').click();
  await page.getByTestId('load-prewritten-review-btn').click();
  await expect(page.locator('[data-testid^="review-row-"]').first()).toBeVisible();
}

export function reviewRow(page: Page, text: string | RegExp) {
  return page.locator('[data-testid^="review-row-"]').filter({ hasText: text });
}

export async function waitUntilSaved(page: Page): Promise<void> {
  await expect(page.getByTestId('saved-indicator')).toHaveAttribute('data-save-state', 'saved');
}

/** Page-level horizontal overflow in CSS pixels (0 or 1 means none). */
export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}
