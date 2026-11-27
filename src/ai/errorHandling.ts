/**
 * Structured, user-legible AI & App Check error classification without leaking source text into logs.
 */

export type AiFailureCategory =
  | 'LOCAL_MODEL_UNAVAILABLE'
  | 'USER_GESTURE_REQUIRED'
  | 'CLOUD_CONFIG_MISSING'
  | 'APP_CHECK_FAILED'
  | 'QUOTA_OR_RATE_LIMIT'
  | 'OFFLINE_OR_NETWORK'
  | 'ABORTED'
  | 'CONTEXT_OVERFLOW'
  | 'MALFORMED_OUTPUT'
  | 'EXECUTION_ERROR';

export class ClassifiedAiError extends Error {
  readonly category: AiFailureCategory;
  readonly retryableSameMode: boolean;

  constructor(
    category: AiFailureCategory,
    message: string,
    retryableSameMode = false,
  ) {
    super(message);
    this.name = 'ClassifiedAiError';
    this.category = category;
    this.retryableSameMode = retryableSameMode;
  }
}

export function classifyAiException(
  err: unknown,
  mode: 'ONLY_ON_DEVICE' | 'ONLY_IN_CLOUD',
): ClassifiedAiError {
  if (err instanceof ClassifiedAiError) {
    return err;
  }

  const name = err instanceof Error ? err.name : '';
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (name === 'AbortError' || lower.includes('aborted') || lower.includes('cancelled')) {
    return new ClassifiedAiError('ABORTED', 'Generation was cancelled by the user.', false);
  }

  if (name === 'QuotaExceededError' || lower.includes('context window')) {
    return new ClassifiedAiError(
      'CONTEXT_OVERFLOW',
      'Chunk exceeded the local model context window. Reduce per-request chunk size in Diagnostics and retry.',
      false,
    );
  }

  if (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    return new ClassifiedAiError(
      'QUOTA_OR_RATE_LIMIT',
      'Firebase AI Logic cloud quota or rate limit (HTTP 429) reached. Wait briefly and retry; Rebrief will never switch modes automatically.',
      true,
    );
  }

  if (
    lower.includes('appcheck') ||
    lower.includes('app check') ||
    lower.includes('app-check') ||
    lower.includes('recaptcha') ||
    (lower.includes('403') && lower.includes('permission_denied'))
  ) {
    return new ClassifiedAiError(
      'APP_CHECK_FAILED',
      'Firebase App Check verification failed or token is missing/expired (403 PERMISSION_DENIED). Confirm App Check enforcement and a valid reCAPTCHA Enterprise site key (or registered local debug token in development).',
      false,
    );
  }

  if (
    lower.includes('user activation') ||
    lower.includes('user gesture') ||
    lower.includes('notallowederror')
  ) {
    return new ClassifiedAiError(
      'USER_GESTURE_REQUIRED',
      'Chrome requires a direct button click (user activation) to initialize or download the on-device model. Click "Prepare local AI" first.',
      false,
    );
  }

  if (
    mode === 'ONLY_ON_DEVICE' &&
    (lower.includes('languagemodel') ||
      lower.includes('not available') ||
      lower.includes('unsupported') ||
      lower.includes('api-not-enabled'))
  ) {
    return new ClassifiedAiError(
      'LOCAL_MODEL_UNAVAILABLE',
      'On-device Chrome Prompt API model is unavailable on this browser/device. Raw sources remain strictly local and will NOT fall back to cloud; manual review and export remain available.',
      false,
    );
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('fetch-error') ||
    lower.includes('offline')
  ) {
    return new ClassifiedAiError(
      'OFFLINE_OR_NETWORK',
      mode === 'ONLY_IN_CLOUD'
        ? 'Network is offline or unreachable for ONLY_IN_CLOUD synthesis. Local source review, prepared on-device extraction, and local Markdown/JSON export remain usable.'
        : 'Network error encountered while downloading local model weights. After initial preparation, on-device inference runs offline.',
      mode === 'ONLY_IN_CLOUD',
    );
  }

  if (name === 'MalformedModelOutputError') {
    return new ClassifiedAiError(
      'MALFORMED_OUTPUT',
      `Model returned malformed structured output: ${rawMessage}`,
      true,
    );
  }

  return new ClassifiedAiError(
    'EXECUTION_ERROR',
    `${mode} execution failed: ${rawMessage.slice(0, 260)}`,
    false,
  );
}

/**
 * Bounded retry helper that retries ONLY transient failures WITHIN THE EXACT SAME DISCLOSURE MODE.
 * Never retries an ONLY_ON_DEVICE failure into cloud or vice versa.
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
      throw new ClassifiedAiError('ABORTED', 'Generation was cancelled by the user.', false);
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
        const timer = setTimeout(resolve, baseDelayMs * attempt);
        params.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new ClassifiedAiError('ABORTED', 'Generation was cancelled.', false));
          },
          { once: true },
        );
      });
    }
  }

  throw lastError ?? new ClassifiedAiError('EXECUTION_ERROR', 'Operation failed.', false);
}
