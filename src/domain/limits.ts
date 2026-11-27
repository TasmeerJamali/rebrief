/**
 * Input budget and per-request on-device chunk limits.
 * Note: MAX_SOURCE_CHARS is a storage/import ceiling, NOT a model context limit.
 */

export const INPUT_BUDGET = {
  MAX_ACTIVE_SOURCES: 5,
  MAX_SOURCE_CHARS: 20_000,
  ALLOWED_EXTENSIONS: ['.txt', '.md'] as const,
  /**
   * Conservative per-request character budget for single-turn on-device extraction.
   * Chrome's Prompt API / Firebase AI Logic on-device limit is 9,216 tokens total
   * (system prompt + schema constraint + input + output). We never equate characters
   * with tokens or send an entire 20,000-character source at once.
   */
  DEFAULT_ON_DEVICE_CHUNK_CHARS: 3_000,
  MIN_ON_DEVICE_CHUNK_CHARS: 600,
  MAX_ON_DEVICE_CHUNK_CHARS: 5_000,
  MAX_CANDIDATES_PER_CHUNK: 8,
} as const;

export class InputBudgetError extends Error {
  readonly code:
    | 'EMPTY_INPUT'
    | 'SOURCE_TOO_LARGE'
    | 'TOO_MANY_SOURCES'
    | 'UNSUPPORTED_FILE_TYPE'
    | 'INVALID_UTF8'
    | 'EMPTY_TITLE';

  constructor(
    code:
      | 'EMPTY_INPUT'
      | 'SOURCE_TOO_LARGE'
      | 'TOO_MANY_SOURCES'
      | 'UNSUPPORTED_FILE_TYPE'
      | 'INVALID_UTF8'
      | 'EMPTY_TITLE',
    message: string,
  ) {
    super(message);
    this.name = 'InputBudgetError';
    this.code = code;
  }
}

export function validateSourceImportInput(params: {
  title: string;
  content: string;
  activeSourceCount: number;
  isReplacement?: boolean;
  fileName?: string | null;
}): { normalizedTitle: string; normalizedContent: string; charCount: number } {
  const normalizedTitle = params.title.trim();
  if (!normalizedTitle) {
    throw new InputBudgetError('EMPTY_TITLE', 'Source title is required.');
  }

  if (params.fileName) {
    const lower = params.fileName.toLowerCase();
    const allowed = INPUT_BUDGET.ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!allowed) {
      throw new InputBudgetError(
        'UNSUPPORTED_FILE_TYPE',
        `Unsupported file "${params.fileName}". Only UTF-8 .txt and .md files are supported in this version.`,
      );
    }
  }

  // Reject binary NUL bytes or Unicode replacement chars produced by invalid UTF-8 decoding
  if (params.content.includes('\u0000') || params.content.includes('\uFFFD')) {
    throw new InputBudgetError(
      'INVALID_UTF8',
      'Input contains invalid UTF-8 or binary bytes. Import plain UTF-8 .txt or .md text only.',
    );
  }

  const normalizedContent = params.content.replace(/\r\n/g, '\n');
  if (normalizedContent.trim().length === 0) {
    throw new InputBudgetError('EMPTY_INPUT', 'Source content cannot be empty or whitespace-only.');
  }

  const charCount = normalizedContent.length;
  if (charCount > INPUT_BUDGET.MAX_SOURCE_CHARS) {
    throw new InputBudgetError(
      'SOURCE_TOO_LARGE',
      `Source is ${charCount.toLocaleString()} characters, exceeding the ${INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString()}-character import ceiling. Split or trim the source instead of truncating silently.`,
    );
  }

  if (!params.isReplacement && params.activeSourceCount >= INPUT_BUDGET.MAX_ACTIVE_SOURCES) {
    throw new InputBudgetError(
      'TOO_MANY_SOURCES',
      `Workspace already has ${params.activeSourceCount} active sources (budget ceiling: ${INPUT_BUDGET.MAX_ACTIVE_SOURCES} sources). Replace or remove an existing source first.`,
    );
  }

  return { normalizedTitle, normalizedContent, charCount };
}

export async function decodeUtf8FileStrict(file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  const allowed = INPUT_BUDGET.ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (!allowed) {
    throw new InputBudgetError(
      'UNSUPPORTED_FILE_TYPE',
      `Unsupported file "${file.name}". Only UTF-8 .txt and .md files are supported.`,
    );
  }
  const buffer = await file.arrayBuffer();
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return decoder.decode(buffer);
  } catch {
    throw new InputBudgetError(
      'INVALID_UTF8',
      `File "${file.name}" is not valid UTF-8 text. Convert it to UTF-8 .txt or .md before importing.`,
    );
  }
}
