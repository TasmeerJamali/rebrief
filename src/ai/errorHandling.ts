/**
 * Turns SDK, browser and validation failures into a small set of plain-language categories.
 *
 * Messages built here never contain source text or model output: they are assembled from fixed
 * strings plus, at most, an HTTP status code.
 */

export type AiFailureCategory =
  | 'LOCAL_MODEL_UNAVAILABLE'
  | 'LOCAL_MODEL_NOT_READY'
  | 'USER_GESTURE_REQUIRED'
  | 'CLOUD_CONFIG_MISSING'
  | 'CLOUD_NOT_ENABLED'
  | 'CLOUD_MODEL_NOT_FOUND'
  | 'APP_CHECK_FAILED'
  | 'QUOTA_OR_RATE_LIMIT'
  | 'SERVICE_UNAVAILABLE'
  | 'OFFLINE_OR_NETWORK'
  | 'ABORTED'
  | 'SOURCE_CHANGED'
  | 'CONTEXT_OVERFLOW'
  | 'MALFORMED_OUTPUT'
  | 'UNEXPECTED_INFERENCE_SOURCE'
  | 'EXECUTION_ERROR';

export class ClassifiedAiError extends Error {
  readonly category: AiFailureCategory;
  readonly retryableSameMode: boolean;

  constructor(category: AiFailureCategory, message: string, retryableSameMode = false) {
    super(message);
    this.name = 'ClassifiedAiError';
    this.category = category;
    this.retryableSameMode = retryableSameMode;
  }
}

function readHttpStatus(err: unknown): number | null {
  const data = (err as { customErrorData?: { status?: unknown } } | null)?.customErrorData;
  if (data && typeof data.status === 'number') {
    return data.status;
  }
  const rawMessage = (err as { message?: unknown } | null)?.message;
  const message = typeof rawMessage === 'string' ? rawMessage : '';
  const bracketed = message.match(/\[(\d{3})\s/);
  if (bracketed) {
    return Number(bracketed[1]);
  }
  const leading = message.match(/^\s*(\d{3})\b/);
  return leading ? Number(leading[1]) : null;
}

export function classifyAiException(
  err: unknown,
  mode: 'ONLY_ON_DEVICE' | 'ONLY_IN_CLOUD',
): ClassifiedAiError {
  if (err instanceof ClassifiedAiError) {
    return err;
  }

  // Read by shape, not by `instanceof`: a DOMException does not always inherit from this
  // realm's Error, and the SDK wraps errors in its own classes.
  const shape = (err ?? {}) as { name?: unknown; message?: unknown; code?: unknown };
  const name = typeof shape.name === 'string' ? shape.name : '';
  const code = String(shape.code ?? '');
  const rawMessage = typeof shape.message === 'string' ? shape.message : String(err);
  const lower = rawMessage.toLowerCase();
  const status = readHttpStatus(err);

  if (name === 'AbortError' || lower.includes('aborted') || lower.includes('cancelled')) {
    return new ClassifiedAiError('ABORTED', 'The request was cancelled.', false);
  }

  if (name === 'MalformedModelOutputError') {
    return new ClassifiedAiError(
      'MALFORMED_OUTPUT',
      'The model returned output that did not match the expected structure.',
      true,
    );
  }

  if (mode === 'ONLY_ON_DEVICE') {
    if (name === 'QuotaExceededError' || lower.includes('context window') || lower.includes('too large')) {
      return new ClassifiedAiError(
        'CONTEXT_OVERFLOW',
        'This part of the notes was too long for the on-device model. Lower the chunk size in Settings > This device and try again.',
        false,
      );
    }
    if (
      name === 'NotAllowedError' ||
      lower.includes('user activation') ||
      lower.includes('user gesture')
    ) {
      return new ClassifiedAiError(
        'USER_GESTURE_REQUIRED',
        'Chrome needs a direct click before it can download or start the on-device model. Choose "Prepare on-device AI".',
        false,
      );
    }
    if (lower.includes('failed to fetch') || lower.includes('network')) {
      return new ClassifiedAiError(
        'OFFLINE_OR_NETWORK',
        'The on-device model could not be downloaded because the network is unavailable. Once it is downloaded it works offline.',
        false,
      );
    }
    if (
      code.includes('api-not-enabled') ||
      code.includes('unsupported') ||
      name === 'NotSupportedError' ||
      lower.includes('languagemodel') ||
      lower.includes('not available') ||
      lower.includes('unable to create')
    ) {
      return new ClassifiedAiError(
        'LOCAL_MODEL_UNAVAILABLE',
        'The on-device model could not run on this device. Your notes were not sent anywhere. You can add items manually.',
        false,
      );
    }
    return new ClassifiedAiError(
      'EXECUTION_ERROR',
      'The on-device model stopped with an error. Your notes were not sent anywhere. Try again, or add items manually.',
      false,
    );
  }

  // ONLY_IN_CLOUD
  if (status === 429 || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return new ClassifiedAiError(
      'QUOTA_OR_RATE_LIMIT',
      'The cloud model is rate limited right now (HTTP 429). Wait a minute and send again.',
      true,
    );
  }
  if (
    lower.includes('appcheck') ||
    lower.includes('app check') ||
    lower.includes('app-check') ||
    lower.includes('recaptcha') ||
    status === 401
  ) {
    return new ClassifiedAiError(
      'APP_CHECK_FAILED',
      'App Check did not accept this app, so the cloud model refused the request. Nothing was generated. Check the App Check setup in Settings > Cloud.',
      false,
    );
  }
  if (code.includes('api-not-enabled')) {
    return new ClassifiedAiError(
      'CLOUD_NOT_ENABLED',
      'Firebase AI Logic is not enabled for this Firebase project yet.',
      false,
    );
  }
  if (status === 403) {
    return new ClassifiedAiError(
      'APP_CHECK_FAILED',
      'The cloud model refused the request (HTTP 403). This usually means App Check did not verify this app. Nothing was generated.',
      false,
    );
  }
  if (status === 404) {
    return new ClassifiedAiError(
      'CLOUD_MODEL_NOT_FOUND',
      'The configured cloud model was not found (HTTP 404). Check the model name in Settings > Cloud.',
      false,
    );
  }
  if (status !== null && status >= 500) {
    return new ClassifiedAiError(
      'SERVICE_UNAVAILABLE',
      `The cloud model is temporarily unavailable (HTTP ${status}). Try again shortly.`,
      true,
    );
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('load failed') ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return new ClassifiedAiError(
      'OFFLINE_OR_NETWORK',
      'The cloud model could not be reached. Check your connection and send again. Review, handoff and export keep working offline.',
      true,
    );
  }

  return new ClassifiedAiError(
    'EXECUTION_ERROR',
    status !== null
      ? `The cloud request failed (HTTP ${status}). Nothing was generated.`
      : 'The cloud request failed. Nothing was generated.',
    false,
  );
}

/**
 * Retries an operation a bounded number of times, always in the same inference mode.
 * A failed on-device request is never retried in the cloud, and the reverse is equally true.
 * An approval that is no longer valid stops the loop immediately.
 */
export async function withSameModeBoundedRetry<T>(params: {
  mode: 'ONLY_ON_DEVICE' | 'ONLY_IN_CLOUD';
  maxAttempts?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  operation: (attempt: number) => Promise<T>;
}): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(params.maxAttempts ?? 2, 3));
  const baseDelayMs = params.baseDelayMs ?? 450;

  let lastError: ClassifiedAiError | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (params.signal?.aborted) {
      throw new ClassifiedAiError('ABORTED', 'The request was cancelled.', false);
    }
    try {
      return await params.operation(attempt);
    } catch (err) {
      if (err instanceof Error && err.name === 'ApprovalInvalidatedError') {
        throw err;
      }
      const classified = classifyAiException(err, params.mode);
      lastError = classified;
      if (!classified.retryableSameMode || attempt >= maxAttempts) {
        throw classified;
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new ClassifiedAiError('ABORTED', 'The request was cancelled.', false));
        };
        const timer = setTimeout(() => {
          params.signal?.removeEventListener('abort', onAbort);
          resolve();
        }, baseDelayMs * attempt);
        params.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }

  throw lastError ?? new ClassifiedAiError('EXECUTION_ERROR', 'The request failed.', false);
}
