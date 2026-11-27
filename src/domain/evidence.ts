import { INPUT_BUDGET } from './limits';
import { createStableId } from './crypto';
import type {
  EvidenceRecord,
  EvidenceRecordType,
  QuotationVerification,
  Source,
  SourceRevision,
  TaskCompletionState,
} from './types';

export class MalformedModelOutputError extends Error {
  readonly rawPreview: string;

  constructor(message: string, rawOutput: string) {
    super(message);
    this.name = 'MalformedModelOutputError';
    this.rawPreview = rawOutput.slice(0, 240);
  }
}

export interface RawExtractedCandidate {
  type?: unknown;
  statement?: unknown;
  rationale?: unknown;
  quotation?: unknown;
  sourceRevisionId?: unknown;
  taskStatus?: unknown;
}

export interface ValidatedExtractionResult {
  readonly records: EvidenceRecord[];
  readonly rejectedCount: number;
  readonly diagnostics: string[];
}

const VALID_TYPES: ReadonlySet<string> = new Set([
  'decision',
  'constraint',
  'task',
  'question',
]);

function sanitizeUntrustedPlainText(input: string): string {
  // Strip C0 control chars except newline and tab; preserve literal characters for safe React text rendering
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

/**
 * Validates an extracted or user-edited quotation against the immutable SourceRevision content.
 * Exact unique substring -> exact_unique.
 * Multiple exact substrings -> exact_ambiguous (not linked as unique verified span).
 * Missing/altered -> unverified.
 * Note: Exact matching proves only that the words appear in the source, never factual truth or intent.
 */
export function verifyQuotationAgainstSource(
  sourceContent: string,
  rawQuotation: string,
): QuotationVerification {
  const normalizedSource = sourceContent.replace(/\r\n/g, '\n');
  const quotation = rawQuotation.replace(/\r\n/g, '\n').trim();

  if (quotation.length === 0) {
    return {
      status: 'unverified',
      matchCount: 0,
      startOffset: null,
      endOffset: null,
      note: 'No supporting quotation provided; record remains unverified.',
    };
  }

  const matches: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= normalizedSource.length - quotation.length) {
    const idx = normalizedSource.indexOf(quotation, searchFrom);
    if (idx === -1) {
      break;
    }
    matches.push(idx);
    searchFrom = idx + 1;
  }

  if (matches.length === 1) {
    const startOffset = matches[0]!;
    return {
      status: 'exact_unique',
      matchCount: 1,
      startOffset,
      endOffset: startOffset + quotation.length,
      note: 'Exact unique passage found in stored source revision (confirms wording exists in source, not truth or user approval).',
    };
  }

  if (matches.length > 1) {
    const first = matches[0]!;
    return {
      status: 'exact_ambiguous',
      matchCount: matches.length,
      startOffset: first,
      endOffset: first + quotation.length,
      note: `Quotation appears ${matches.length} times in source revision; kept unverified as an ambiguous passage until disambiguated.`,
    };
  }

  const collapsedSource = normalizedSource.replace(/\s+/g, ' ');
  const collapsedQuote = quotation.replace(/\s+/g, ' ');
  const whitespaceOnlyDiff =
    collapsedQuote.length >= 8 && collapsedSource.includes(collapsedQuote);

  return {
    status: 'unverified',
    matchCount: 0,
    startOffset: null,
    endOffset: null,
    note: whitespaceOnlyDiff
      ? 'Quotation differs in whitespace or line breaks from stored source; kept unverified until exact passage is selected.'
      : 'Quotation does not match stored source verbatim; kept unverified (possible paraphrase or hallucinated quote).',
  };
}

/**
 * Clamps AI-suggested task status so model output can NEVER mark a task user_confirmed_complete.
 */
export function sanitizeAiTaskStatus(
  type: EvidenceRecordType,
  rawTaskStatus: unknown,
): TaskCompletionState | null {
  if (type !== 'task') {
    return null;
  }
  if (rawTaskStatus === 'reported_complete') {
    return 'reported_complete';
  }
  // Even if the model outputs "user_confirmed_complete", "completed", or anything else,
  // AI cannot confirm task completion; clamp to 'open' unless explicitly 'reported_complete'.
  return 'open';
}

export function validateExtractedCandidates(params: {
  rawJsonText: string;
  workspaceId: string;
  source: Source;
  revision: SourceRevision;
  existingRecords?: readonly EvidenceRecord[];
  nowIso?: string;
}): ValidatedExtractionResult {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const trimmed = params.rawJsonText.trim();
  if (!trimmed) {
    throw new MalformedModelOutputError('Model returned empty output.', params.rawJsonText);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new MalformedModelOutputError(
      'Model output was not valid JSON.',
      params.rawJsonText,
    );
  }

  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { candidates?: unknown }).candidates)
  ) {
    throw new MalformedModelOutputError(
      'Model JSON did not match expected { candidates: [...] } schema.',
      params.rawJsonText,
    );
  }

  const rawCandidates = (parsed as { candidates: unknown[] }).candidates.slice(
    0,
    INPUT_BUDGET.MAX_CANDIDATES_PER_CHUNK,
  );

  const records: EvidenceRecord[] = [];
  const diagnostics: string[] = [];
  let rejectedCount = 0;

  const seenStatements = new Set(
    (params.existingRecords ?? [])
      .filter((r) => r.sourceRevisionId === params.revision.id)
      .map((r) => `${r.type}::${r.statement.toLowerCase()}`),
  );

  for (let i = 0; i < rawCandidates.length; i += 1) {
    const item = rawCandidates[i];
    if (item === null || typeof item !== 'object') {
      rejectedCount += 1;
      diagnostics.push(`Candidate #${i + 1} rejected: not an object.`);
      continue;
    }

    const raw = item as RawExtractedCandidate;
    if (typeof raw.type !== 'string' || !VALID_TYPES.has(raw.type)) {
      rejectedCount += 1;
      diagnostics.push(`Candidate #${i + 1} rejected: invalid type "${String(raw.type)}".`);
      continue;
    }

    const type = raw.type as EvidenceRecordType;
    const statement =
      typeof raw.statement === 'string' ? sanitizeUntrustedPlainText(raw.statement) : '';
    if (statement.length < 4) {
      rejectedCount += 1;
      diagnostics.push(`Candidate #${i + 1} rejected: empty or too-short statement.`);
      continue;
    }

    const dedupeKey = `${type}::${statement.toLowerCase()}`;
    if (seenStatements.has(dedupeKey)) {
      diagnostics.push(`Candidate #${i + 1} skipped: duplicate statement in revision.`);
      continue;
    }
    seenStatements.add(dedupeKey);

    const quotation =
      typeof raw.quotation === 'string' ? sanitizeUntrustedPlainText(raw.quotation) : '';
    const rationale =
      typeof raw.rationale === 'string' && raw.rationale.trim().length > 0
        ? sanitizeUntrustedPlainText(raw.rationale)
        : null;

    // Check revision ID integrity if provided by model
    const revisionMismatch =
      typeof raw.sourceRevisionId === 'string' &&
      raw.sourceRevisionId.trim().length > 0 &&
      raw.sourceRevisionId.trim() !== params.revision.id;

    let quotationVerification: QuotationVerification;
    if (revisionMismatch) {
      quotationVerification = {
        status: 'unverified',
        matchCount: 0,
        startOffset: null,
        endOffset: null,
        note: `Model returned mismatched sourceRevisionId ("${raw.sourceRevisionId}" vs expected "${params.revision.id}"); marked unverified.`,
      };
      diagnostics.push(
        `Candidate #${i + 1} flagged unverified due to mismatched sourceRevisionId.`,
      );
    } else {
      quotationVerification = verifyQuotationAgainstSource(
        params.revision.content,
        quotation,
      );
      if (quotationVerification.status !== 'exact_unique') {
        diagnostics.push(
          `Candidate #${i + 1} quotation status: ${quotationVerification.status}.`,
        );
      }
    }

    if (raw.taskStatus === 'user_confirmed_complete') {
      diagnostics.push(
        `Candidate #${i + 1}: clamped model taskStatus "user_confirmed_complete" to "open" (only human confirmation can mark a task user-confirmed complete).`,
      );
    }

    records.push({
      id: createStableId('rec'),
      workspaceId: params.workspaceId,
      type,
      statement,
      rationale,
      sourceId: params.source.id,
      sourceRevisionId: params.revision.id,
      quotation,
      quotationVerification,
      lifecycleState: 'proposed',
      priorLifecycleState: null,
      staleReason: null,
      supersedesId: null,
      supersededById: null,
      conflictWithIds: [],
      taskStatus: sanitizeAiTaskStatus(type, raw.taskStatus),
      taskConfirmation: null,
      userConfirmation: null,
      origin: 'on_device_ai',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  return { records, rejectedCount, diagnostics };
}
