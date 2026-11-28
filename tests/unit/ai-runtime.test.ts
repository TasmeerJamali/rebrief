import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApps } from 'firebase/app';
import { getGenerativeModel, InferenceMode } from 'firebase/ai';
import { createFirebaseOnlyInCloudRunner, runCloudSelfTest } from '../../src/ai/cloudSynthesizer';
import { classifyAiException, ClassifiedAiError } from '../../src/ai/errorHandling';
import {
  beginEgressObservationWindow,
  finishEgressObservationWindow,
} from '../../src/ai/egressObserver';
import {
  getInitializedCloudAiRuntime,
  getIsolatedOnDeviceAi,
  ON_DEVICE_REQUEST_OPTIONS,
  ON_DEVICE_UNROUTABLE_BASE_URL,
  readResolvedFirebaseCloudConfig,
  saveSessionFirebaseConfigOverride,
  verifyAppCheckAttestation,
} from '../../src/ai/firebaseRuntime';
import {
  createFirebaseOnDeviceRunner,
  EXTRACTION_SYSTEM_INSTRUCTION,
  extractCandidatesOnDevice,
  prepareLocalOnDeviceModel,
  runOnDeviceSelfTest,
} from '../../src/ai/onDeviceExtractor';
import { CLOUD_CONTINUATION_SCHEMA, ON_DEVICE_EXTRACTION_SCHEMA } from '../../src/ai/schemas';
import { makeProject, revisionOf } from './helpers';

/**
 * These tests run the REAL Firebase AI Logic SDK (firebase 13.4.0) inside jsdom.
 * What is synthetic: the browser's Prompt API (`LanguageModel`) and the network (`fetch`) are
 * replaced with stand-ins, so no model and no Google server is involved. They check how the app
 * and the SDK behave at their boundary. They are not evidence of real inference.
 */

const PRIVATE_NOTE = 'RAW PRIVATE NOTE TEXT 4471 that must stay on this device';

type FetchCall = { url: string; headers: Headers; body: string };

function installFetchStub(handler: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const stub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const call: FetchCall = {
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : '',
    };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal('fetch', stub);
  return { calls, stub };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setPromptApi(stub: unknown): void {
  const targets = [globalThis as Record<string, unknown>, window as unknown as Record<string, unknown>];
  for (const target of targets) {
    if (stub === undefined) {
      delete target.LanguageModel;
    } else {
      target.LanguageModel = stub;
    }
  }
}

function makePromptApiStub(options: {
  availability: string;
  reply?: string;
  onCreate?: (opts: Record<string, unknown>) => void;
  onPrompt?: (contents: unknown, promptOptions: unknown) => void;
}) {
  const session = {
    prompt: vi.fn(async (contents: unknown, promptOptions: unknown) => {
      options.onPrompt?.(contents, promptOptions);
      return options.reply ?? '{"candidates":[]}';
    }),
    destroy: vi.fn(),
  };
  return {
    availability: vi.fn(async () => options.availability),
    create: vi.fn(async (opts: Record<string, unknown>) => {
      options.onCreate?.(opts);
      return session;
    }),
    session,
  };
}

const CLOUD_CONFIG = {
  apiKey: 'test-web-api-key-one',
  projectId: 'demo-rebrief-tests',
  appId: '1:1234567890:web:aaaa1111',
  recaptchaEnterpriseSiteKey: 'test-site-key-one',
  useLimitedUseAppCheckTokens: false,
  cloudModelName: 'gemini-4-hydrogen',
  // Debug provider keeps App Check inside the stubbed network. Development and tests only.
  // Not a real token: it is never registered anywhere and the network is stubbed.
  devDebugToken: 'not-a-real-debug-token-unit-tests-only',
};

function cloudNetwork(modelReply: (call: FetchCall) => Response) {
  return installFetchStub((call) => {
    if (call.url.includes('firebaseappcheck.googleapis.com')) {
      return jsonResponse({ token: 'stub-app-check-token', ttl: '3600s' });
    }
    if (call.url.includes('firebasevertexai.googleapis.com')) {
      return modelReply(call);
    }
    throw new Error(`Unexpected request in test: ${call.url}`);
  });
}

function modelText(text: string): Response {
  return jsonResponse({
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', index: 0 }],
  });
}

afterEach(() => {
  saveSessionFirebaseConfigOverride(null);
  setPromptApi(undefined);
  vi.unstubAllGlobals();
});

describe('raw notes and the on-device path', () => {
  it('without a browser model, nothing is generated and nothing touches the network', async () => {
    setPromptApi(undefined);
    const net = installFetchStub(() => {
      throw new Error('the network must not be used');
    });
    const runner = createFirebaseOnDeviceRunner();

    await expect(
      runner.generateSingleTurnJson({
        systemInstruction: 'extract',
        prompt: PRIVATE_NOTE,
        schema: ON_DEVICE_EXTRACTION_SCHEMA,
      }),
    ).rejects.toMatchObject({ category: 'LOCAL_MODEL_UNAVAILABLE' });
    await expect(runner.prepare()).rejects.toMatchObject({ category: 'LOCAL_MODEL_UNAVAILABLE' });
    await expect(prepareLocalOnDeviceModel(undefined, runner)).rejects.toBeInstanceOf(ClassifiedAiError);

    expect(net.stub).not.toHaveBeenCalled();
  });

  it('a model that Chrome reports as unusable or not yet downloaded is not used for generation', async () => {
    const net = installFetchStub(() => {
      throw new Error('the network must not be used');
    });
    for (const [availability, category] of [
      ['unavailable', 'LOCAL_MODEL_UNAVAILABLE'],
      ['downloadable', 'LOCAL_MODEL_NOT_READY'],
      ['downloading', 'LOCAL_MODEL_NOT_READY'],
    ] as const) {
      const api = makePromptApiStub({ availability });
      setPromptApi(api);
      await expect(
        createFirebaseOnDeviceRunner().generateSingleTurnJson({
          systemInstruction: 'extract',
          prompt: PRIVATE_NOTE,
          schema: ON_DEVICE_EXTRACTION_SCHEMA,
        }),
      ).rejects.toMatchObject({ category });
      expect(api.create).not.toHaveBeenCalled();
    }
    expect(net.stub).not.toHaveBeenCalled();
  });

  it('characterization of firebase 13.4.0: ONLY_ON_DEVICE without a browser model issues a cloud request', async () => {
    // This is the SDK behaviour the guard exists for. The model is built here directly, skipping
    // the guard on purpose, to pin down what the installed SDK does and what the isolation does.
    setPromptApi(undefined);
    const net = installFetchStub(() => jsonResponse({ error: { message: 'unreachable' } }, 404));

    const model = getGenerativeModel(
      getIsolatedOnDeviceAi(),
      { mode: InferenceMode.ONLY_ON_DEVICE },
      ON_DEVICE_REQUEST_OPTIONS,
    );
    await model.generateContent(PRIVATE_NOTE).catch(() => undefined);

    // The SDK really does try the cloud in this situation...
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.body).toContain(PRIVATE_NOTE);
    // ...and the isolated instance can only address a host that never resolves, with no real
    // project, key or App Check token attached.
    const url = new URL(net.calls[0]!.url);
    expect(url.origin).toBe(ON_DEVICE_UNROUTABLE_BASE_URL);
    expect(url.hostname.endsWith('.invalid')).toBe(true);
    expect(net.calls[0]!.url).not.toContain('googleapis.com');
    expect(net.calls[0]!.headers.get('X-Firebase-AppCheck')).toBeNull();
    expect(net.calls[0]!.headers.get('x-goog-api-key')).toBe('on-device-only-no-cloud-credentials');
  });

  it('with a browser model, Firebase AI Logic runs on device and reports it', async () => {
    const net = installFetchStub(() => {
      throw new Error('the network must not be used');
    });
    const created: Record<string, unknown>[] = [];
    const prompted: { contents: unknown; promptOptions: unknown }[] = [];
    const reply = JSON.stringify({
      candidates: [
        { type: 'decision', statement: 'Keep notes on the device.', quotation: 'must stay on this device' },
      ],
    });
    setPromptApi(
      makePromptApiStub({
        availability: 'available',
        reply,
        onCreate: (opts) => created.push(opts),
        onPrompt: (contents, promptOptions) => prompted.push({ contents, promptOptions }),
      }),
    );

    const result = await createFirebaseOnDeviceRunner().generateSingleTurnJson({
      systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
      prompt: PRIVATE_NOTE,
      schema: ON_DEVICE_EXTRACTION_SCHEMA,
    });

    expect(result.rawInferenceSource).toBe('on_device');
    expect(result.text).toBe(reply);
    expect(net.stub).not.toHaveBeenCalled();

    // The instructions travel as a system prompt, separate from the untrusted notes.
    const sessionOptions = created[created.length - 1]!;
    expect(JSON.stringify(sessionOptions.initialPrompts)).toContain('untrusted text');
    expect(JSON.stringify(sessionOptions.initialPrompts)).not.toContain(PRIVATE_NOTE);
    expect(sessionOptions.expectedInputs).toEqual([{ type: 'text', languages: ['en'] }]);
    // The notes are the single user turn, and the schema is passed as the response constraint.
    expect(JSON.stringify(prompted[0]!.contents)).toContain(PRIVATE_NOTE);
    const constraint = (prompted[0]!.promptOptions as { responseConstraint: { properties: unknown } })
      .responseConstraint;
    expect(constraint).toEqual(JSON.parse(JSON.stringify(ON_DEVICE_EXTRACTION_SCHEMA)));
    expect(constraint.properties).toHaveProperty('candidates');
  });

  it('extracts candidates through the real SDK path and validates them against the source', async () => {
    const net = installFetchStub(() => {
      throw new Error('the network must not be used');
    });
    const project = await makeProject([
      { title: 'Notes', content: 'Decision: keep raw notes on the device.\nTask: test export.' },
    ]);
    const source = project.sources[0]!;
    setPromptApi(
      makePromptApiStub({
        availability: 'available',
        reply: JSON.stringify({
          candidates: [
            { type: 'decision', statement: 'Keep raw notes on the device.', quotation: 'Decision: keep raw notes on the device.' },
            { type: 'task', statement: 'Test the export.', quotation: 'Task: test export.', taskStatus: 'user_confirmed_complete' },
            { type: 'decision', statement: 'Use a cloud database.', quotation: 'We decided to use a cloud database.' },
          ],
        }),
      }),
    );

    const report = await extractCandidatesOnDevice({
      workspaceId: project.workspace.id,
      source,
      revision: revisionOf(project, source),
      existingRecords: [],
    });

    expect(report.observedInferenceSource).toBe('ON_DEVICE');
    expect(report.rawSdkInferenceSource).toBe('on_device');
    expect(report.extractedRecords.map((r) => r.quotationVerification.status)).toEqual([
      'exact_unique',
      'exact_unique',
      'unverified',
    ]);
    expect(report.extractedRecords[1]!.taskStatus).toBe('open');
    expect(report.extractedRecords.every((r) => r.lifecycleState === 'proposed')).toBe(true);
    expect(net.stub).not.toHaveBeenCalled();
  });

  it('prepares the model through the SDK and reports download progress', async () => {
    installFetchStub(() => {
      throw new Error('the network must not be used');
    });
    const api = makePromptApiStub({
      availability: 'downloadable',
      onCreate: (opts) => {
        const monitor = opts.monitor as ((m: EventTarget) => void) | undefined;
        if (monitor) {
          const target = new EventTarget();
          monitor(target);
          for (const loaded of [0.25, 1]) {
            const event = new Event('downloadprogress') as Event & { loaded: number };
            event.loaded = loaded;
            target.dispatchEvent(event);
          }
        }
      },
    });
    setPromptApi(api);

    const progress: number[] = [];
    const result = await prepareLocalOnDeviceModel((fraction) => progress.push(fraction));
    expect(result.ready).toBe(true);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(progress).toEqual([0.25, 1]);
  });

  it('the on-device self-test reports what it observed', async () => {
    installFetchStub(() => {
      throw new Error('the network must not be used');
    });
    setPromptApi(
      makePromptApiStub({
        availability: 'available',
        reply: JSON.stringify({ decision: 'Build the web app first.', quotation: 'build the desktop Chrome web app first' }),
      }),
    );
    const result = await runOnDeviceSelfTest();
    expect(result.observedInferenceSource).toBe('ON_DEVICE');
    expect(result.rawSdkInferenceSource).toBe('on_device');
    expect(result.egress.cloudModelRequestsObserved).toBe(0);
  });
});

describe('approved content and the cloud path', () => {
  beforeEach(() => {
    setPromptApi(undefined);
  });

  it('without configuration, the cloud path is unavailable and says what is missing', async () => {
    saveSessionFirebaseConfigOverride(null);
    const resolved = readResolvedFirebaseCloudConfig();
    expect(resolved.config).toBeNull();
    expect(resolved.issue).toContain('VITE_FIREBASE_API_KEY');
    expect(() => getInitializedCloudAiRuntime()).toThrowError(/not set up/);
    const check = await verifyAppCheckAttestation();
    expect(check.ok).toBe(false);
  });

  it('obtains an App Check token first, then sends exactly the given prompt to the cloud model', async () => {
    saveSessionFirebaseConfigOverride(CLOUD_CONFIG);
    const reply = JSON.stringify({ summary: 'ok', recommendedNextActions: [], openRisksAndQuestions: [] });
    const net = cloudNetwork(() => modelText(reply));
    const prompt = 'INSTRUCTIONS\nOnly the approved text.\nAPPROVED PROJECT CONTEXT (JSON)\n{"projectGoal":"Ship v1"}';

    const result = await createFirebaseOnlyInCloudRunner().generateCloudStructuredJson({
      renderedPrompt: prompt,
      schema: CLOUD_CONTINUATION_SCHEMA,
    });

    expect(result.rawInferenceSource).toBe('in_cloud');
    expect(result.modelName).toBe('gemini-4-hydrogen');
    expect(result.text).toBe(reply);

    const appCheckIndex = net.calls.findIndex((c) => c.url.includes('firebaseappcheck.googleapis.com'));
    const modelIndex = net.calls.findIndex((c) => c.url.includes('firebasevertexai.googleapis.com'));
    expect(appCheckIndex).toBeGreaterThanOrEqual(0);
    expect(modelIndex).toBeGreaterThan(appCheckIndex);

    const modelCall = net.calls[modelIndex]!;
    expect(modelCall.url).toBe(
      'https://firebasevertexai.googleapis.com/v1beta/projects/demo-rebrief-tests/models/gemini-4-hydrogen:generateContent',
    );
    expect(modelCall.headers.get('X-Firebase-AppCheck')).toBe('stub-app-check-token');
    expect(modelCall.headers.get('x-goog-api-key')).toBe(CLOUD_CONFIG.apiKey);

    const body = JSON.parse(modelCall.body) as {
      contents: { role: string; parts: { text: string }[] }[];
      generationConfig: { responseMimeType: string; responseSchema: unknown };
    };
    // The request holds one user turn with the prompt, and nothing else was added to it.
    expect(body.contents).toHaveLength(1);
    expect(body.contents[0]!.parts.map((p) => p.text)).toEqual([prompt]);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseSchema).toBeTruthy();
    expect(net.calls.filter((c) => c.url.includes('firebasevertexai')).length).toBe(1);
  });

  it('reports an App Check refusal as such and does not retry it', async () => {
    saveSessionFirebaseConfigOverride(CLOUD_CONFIG);
    const net = cloudNetwork(() =>
      jsonResponse({ error: { code: 403, message: 'Firebase App Check token is invalid.', status: 'PERMISSION_DENIED' } }, 403),
    );
    await expect(runCloudSelfTest()).rejects.toMatchObject({ category: 'APP_CHECK_FAILED' });
    expect(net.calls.filter((c) => c.url.includes('firebasevertexai')).length).toBe(1);
  });

  it('when App Check cannot issue a token, the approved text is not sent to the model at all', async () => {
    // A different app ID than the other tests, so no token cached by them can be reused.
    saveSessionFirebaseConfigOverride({ ...CLOUD_CONFIG, appId: '1:1234567890:web:bbbb2222' });
    const net = installFetchStub((call) => {
      if (call.url.includes('firebaseappcheck.googleapis.com')) {
        return jsonResponse(
          { error: { code: 403, message: 'App attestation failed.', status: 'PERMISSION_DENIED' } },
          403,
        );
      }
      return modelText('{"summary":"must never be requested"}');
    });
    const prompt = 'INSTRUCTIONS\nAPPROVED TEXT 7781';

    await expect(
      createFirebaseOnlyInCloudRunner().generateCloudStructuredJson({
        renderedPrompt: prompt,
        schema: CLOUD_CONTINUATION_SCHEMA,
      }),
    ).rejects.toMatchObject({ category: 'APP_CHECK_FAILED' });

    // App Check was asked, refused, and the model endpoint was never contacted.
    expect(net.calls.some((c) => c.url.includes('firebaseappcheck.googleapis.com'))).toBe(true);
    expect(net.calls.filter((c) => c.url.includes('firebasevertexai')).length).toBe(0);
    expect(net.calls.some((c) => c.body.includes('APPROVED TEXT 7781'))).toBe(false);
  });

  it('runs the last check after App Check has answered and before the model request', async () => {
    saveSessionFirebaseConfigOverride({ ...CLOUD_CONFIG, appId: '1:1234567890:web:cccc3333' });
    const net = cloudNetwork(() => modelText('{"summary":"ok"}'));
    const order: string[] = [];

    // 1. The check passes: it ran after the App Check exchange and before the model request.
    await createFirebaseOnlyInCloudRunner().generateCloudStructuredJson({
      renderedPrompt: 'INSTRUCTIONS\nfirst approved text',
      schema: CLOUD_CONTINUATION_SCHEMA,
      beforeTransmit: () => {
        order.push(
          `check:appcheck=${net.calls.some((c) => c.url.includes('firebaseappcheck'))}:model=${net.calls.some((c) => c.url.includes('firebasevertexai'))}`,
        );
      },
    });
    expect(order).toEqual(['check:appcheck=true:model=false']);
    expect(net.calls.filter((c) => c.url.includes('firebasevertexai')).length).toBe(1);

    // 2. The check fails: nothing more is transmitted.
    await expect(
      createFirebaseOnlyInCloudRunner().generateCloudStructuredJson({
        renderedPrompt: 'INSTRUCTIONS\nSECOND APPROVED TEXT 5512',
        schema: CLOUD_CONTINUATION_SCHEMA,
        beforeTransmit: () => {
          throw new Error('approval no longer holds');
        },
      }),
    ).rejects.toThrow();
    expect(net.calls.filter((c) => c.url.includes('firebasevertexai')).length).toBe(1);
    expect(net.calls.some((c) => c.body.includes('SECOND APPROVED TEXT 5512'))).toBe(false);
  });

  it('retries a rate limit once, against the same cloud endpoint', async () => {
    saveSessionFirebaseConfigOverride(CLOUD_CONFIG);
    let modelCalls = 0;
    const net = cloudNetwork(() => {
      modelCalls += 1;
      return modelCalls === 1
        ? jsonResponse({ error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } }, 429)
        : modelText(JSON.stringify({ nextStep: 'Test export.', referencedIds: ['rec_demo_2'] }));
    });
    const result = await runCloudSelfTest();
    expect(result.observedInferenceSource).toBe('IN_CLOUD');
    const urls = net.calls.filter((c) => c.url.includes('firebasevertexai')).map((c) => c.url);
    expect(urls).toHaveLength(2);
    expect(new Set(urls).size).toBe(1);
  });

  it('a corrected API key or site key for the same project replaces the running configuration', async () => {
    cloudNetwork(() => modelText('{}'));
    saveSessionFirebaseConfigOverride(CLOUD_CONFIG);
    const first = getInitializedCloudAiRuntime();
    expect(first.app.options.apiKey).toBe('test-web-api-key-one');
    expect(getInitializedCloudAiRuntime().app).toBe(first.app);

    // Same project, corrected key and corrected reCAPTCHA site key.
    saveSessionFirebaseConfigOverride({
      ...CLOUD_CONFIG,
      apiKey: 'test-web-api-key-two',
      recaptchaEnterpriseSiteKey: 'test-site-key-two',
    });
    const second = getInitializedCloudAiRuntime();
    expect(second.app.options.apiKey).toBe('test-web-api-key-two');
    expect(second.app.options.projectId).toBe(CLOUD_CONFIG.projectId);
    expect(second.app.name).not.toBe(first.app.name);
    expect(second.appCheck).not.toBe(first.appCheck);

    // The stale runtime is deleted, so its App Check refresh cannot keep running.
    await vi.waitFor(() => {
      expect(getApps().some((a) => a.name === first.app.name)).toBe(false);
    });
    expect(getApps().some((a) => a.name === second.app.name)).toBe(true);
  });

  it('the corrected key is the one actually sent', async () => {
    saveSessionFirebaseConfigOverride(CLOUD_CONFIG);
    const net = cloudNetwork(() => modelText(JSON.stringify({ nextStep: 'a', referencedIds: [] })));
    await runCloudSelfTest();
    saveSessionFirebaseConfigOverride({ ...CLOUD_CONFIG, apiKey: 'test-web-api-key-two' });
    await runCloudSelfTest();
    const keys = net.calls
      .filter((c) => c.url.includes('firebasevertexai'))
      .map((c) => c.headers.get('x-goog-api-key'));
    expect(keys).toEqual(['test-web-api-key-one', 'test-web-api-key-two']);
  });
});

describe('failure classification', () => {
  it('maps failures to plain categories without echoing private text', () => {
    const cases: [unknown, 'ONLY_ON_DEVICE' | 'ONLY_IN_CLOUD', string, boolean][] = [
      [Object.assign(new Error('x'), { customErrorData: { status: 429 } }), 'ONLY_IN_CLOUD', 'QUOTA_OR_RATE_LIMIT', true],
      [Object.assign(new Error('x'), { customErrorData: { status: 503 } }), 'ONLY_IN_CLOUD', 'SERVICE_UNAVAILABLE', true],
      [Object.assign(new Error('x'), { customErrorData: { status: 404 } }), 'ONLY_IN_CLOUD', 'CLOUD_MODEL_NOT_FOUND', false],
      [Object.assign(new Error('x'), { customErrorData: { status: 403 } }), 'ONLY_IN_CLOUD', 'APP_CHECK_FAILED', false],
      [new Error('AppCheck: ReCAPTCHA error. (appCheck/recaptcha-error)'), 'ONLY_IN_CLOUD', 'APP_CHECK_FAILED', false],
      [new TypeError('Failed to fetch'), 'ONLY_IN_CLOUD', 'OFFLINE_OR_NETWORK', true],
      [new DOMException('The operation was aborted.', 'AbortError'), 'ONLY_IN_CLOUD', 'ABORTED', false],
      [new DOMException('too big', 'QuotaExceededError'), 'ONLY_ON_DEVICE', 'CONTEXT_OVERFLOW', false],
      [new DOMException('needs gesture', 'NotAllowedError'), 'ONLY_ON_DEVICE', 'USER_GESTURE_REQUIRED', false],
      [new DOMException('unable to create a session', 'NotSupportedError'), 'ONLY_ON_DEVICE', 'LOCAL_MODEL_UNAVAILABLE', false],
      [new Error(`model crashed while reading ${PRIVATE_NOTE}`), 'ONLY_ON_DEVICE', 'EXECUTION_ERROR', false],
    ];
    for (const [err, mode, category, retryable] of cases) {
      const classified = classifyAiException(err, mode);
      expect(classified.category).toBe(category);
      expect(classified.retryableSameMode).toBe(retryable);
      expect(classified.message).not.toContain(PRIVATE_NOTE);
    }
    // An on-device failure is never retryable into anything, and never mentions a fallback.
    const onDevice = classifyAiException(new Error('boom'), 'ONLY_ON_DEVICE');
    expect(onDevice.retryableSameMode).toBe(false);
    expect(onDevice.message).toMatch(/not sent anywhere/);
  });
});

describe('observing network requests', () => {
  type Entry = { name: string; startTime: number };

  /** Stand-in for the browser's PerformanceObserver, fed by the test. */
  function installObserverStub() {
    const instances: {
      deliver: (entries: Entry[]) => void;
      pending: Entry[];
      disconnected: boolean;
      observedType: string | null;
    }[] = [];
    class StubObserver {
      static supportedEntryTypes = ['resource'];
      private readonly state: (typeof instances)[number];
      constructor(callback: (list: { getEntries: () => Entry[] }) => void) {
        this.state = {
          deliver: (entries) => callback({ getEntries: () => entries }),
          pending: [],
          disconnected: false,
          observedType: null,
        };
        instances.push(this.state);
      }
      observe(options: { type: string }) {
        this.state.observedType = options.type;
      }
      takeRecords() {
        const out = this.state.pending;
        this.state.pending = [];
        return out;
      }
      disconnect() {
        this.state.disconnected = true;
      }
    }
    vi.stubGlobal('PerformanceObserver', StubObserver);
    return instances;
  }

  it('counts requests to cloud model and App Check hosts made during the window', () => {
    const instances = installObserverStub();
    const windowStart = beginEgressObservationWindow();
    const now = performance.now();
    const observer = instances[0]!;
    expect(observer.observedType).toBe('resource');

    observer.deliver([
      { name: 'https://firebasevertexai.googleapis.com/v1beta/projects/p/models/m:generateContent', startTime: now + 5 },
      { name: 'http://localhost/icon.svg', startTime: now + 6 },
    ]);
    // Entries the browser has not delivered yet are collected when the window closes.
    observer.pending.push(
      { name: 'https://content-firebaseappcheck.googleapis.com/v1/projects/p/apps/a:exchangeDebugToken', startTime: now + 7 },
      { name: 'https://on-device-only.invalid/v1beta/projects/x/models/m:generateContent', startTime: now + 8 },
    );

    const observed = finishEgressObservationWindow(windowStart);
    expect(observed.supported).toBe(true);
    // The unroutable on-device host counts too: a request addressed to it is an attempt to
    // reach a model endpoint, even though it cannot be delivered.
    expect(observed.cloudModelRequestsObserved).toBe(2);
    expect(observed.appCheckRequestsObserved).toBe(1);
    expect(observer.disconnected).toBe(true);
  });

  it('does not depend on how many requests the page made earlier', () => {
    // The browser keeps only a limited list of past requests (250 by default). Counting must
    // not rely on that list, or a long session would always report zero.
    const instances = installObserverStub();
    const full = Array.from({ length: 250 }, (_, i) => ({ name: `http://localhost/a${i}.js`, startTime: i }));
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(() => full as unknown as PerformanceEntryList);

    const windowStart = beginEgressObservationWindow();
    instances[0]!.deliver([
      { name: 'https://firebasevertexai.googleapis.com/v1beta/projects/p/models/m:generateContent', startTime: performance.now() + 1 },
    ]);
    const observed = finishEgressObservationWindow(windowStart);
    expect(observed.supported).toBe(true);
    expect(observed.cloudModelRequestsObserved).toBe(1);
    vi.restoreAllMocks();
  });

  it('says so when the browser cannot observe requests, instead of reporting zero', () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    const observed = finishEgressObservationWindow(beginEgressObservationWindow());
    expect(observed.supported).toBe(false);
  });
});
