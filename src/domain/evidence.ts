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
    // Length only: model output can echo private source text, so it must not travel in errors.
    this.rawPreview = `${rawOutput.length} characters`;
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

const MAX_CANDIDATE_STATEMENT_CHARS = 400;
const MAX_CANDIDATE_QUOTATION_CHARS = 1200;
const MAX_CANDIDATE_RATIONALE_CHARS = 600;

/**
 * Wording that makes a passage a question or an open point: a question mark, or an explicit
 * marker of uncertainty. Used to tell a question the notes raise from one the model made up.
 */
const QUESTION_EVIDENCE_PATTERN =
  /\?|\b(open question|open issue|unresolved|undecided|unclear|unknown|unsure|not sure|tbd|to be decided|to be determined|to be confirmed|do not know|don't know|need to (decide|find out|confirm|check)|whether)\b/i;

function sanitizeUntrustedPlainText(input: string): string {
  // Strip C0 control characters except newline and tab. The text is only ever rendered as inert
  // React text nodes, so no HTML escaping happens here on purpose.
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const matches: number[] = [];
  if (needle.length === 0) return matches;
  let searchFrom = 0;
  while (searchFrom <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) break;
    matches.push(idx);
    searchFrom = idx + 1;
  }
  return matches;
}

/**
 * Checks a quotation against the stored text of one source revision.
 *
 * - exactly one verbatim occurrence: `exact_unique`
 * - several verbatim occurrences: `exact_ambiguous` (the location is not unique)
 * - no verbatim occurrence: `unverified`
 *
 * A match proves only that these words exist in the stored source. It says nothing about
 * whether the words are true or whether an interpretation of them is correct.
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
      note: 'No supporting quotation was provided.',
    };
  }

  const matches = findAllOccurrences(normalizedSource, quotation);

  if (matches.length === 1) {
    const startOffset = matches[0]!;
    return {
      status: 'exact_unique',
      matchCount: 1,
      startOffset,
      endOffset: startOffset + quotation.length,
      note: 'The quotation appears exactly once in the stored source revision. This confirms the wording exists in the source, not that it is true or approved.',
    };
  }

  if (matches.length > 1) {
    const first = matches[0]!;
    return {
      status: 'exact_ambiguous',
      matchCount: matches.length,
      startOffset: first,
      endOffset: first + quotation.length,
      note: `The quotation appears ${matches.length} times in the stored source revision, so its location is ambiguous.`,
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
      ? 'The quotation differs from the stored source only in whitespace or line breaks.'
      : 'The quotation does not appear verbatim in the stored source revision (it may be a paraphrase or an invented quote).',
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const WRAPPING_QUOTE_CHARS = '"\'`“”‘’«»';

function stripWrappingQuotes(text: string): string {
  let out = text.trim();
  while (
    out.length >= 2 &&
    WRAPPING_QUOTE_CHARS.includes(out[0]!) &&
    WRAPPING_QUOTE_CHARS.includes(out[out.length - 1]!)
  ) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

/**
 * Resolves a model- or user-supplied quotation to the exact passage stored in the source.
 *
 * Only two conservative repairs are attempted when the raw quotation is not found verbatim:
 * removing quotation marks wrapped around the whole quote, and tolerating differences in
 * whitespace or line breaks. In both cases the returned quotation is the exact substring taken
 * from the stored source, so what is shown as evidence is always the source's own text.
 * Paraphrases and invented quotes are never "repaired" and stay unverified.
 */
export function resolveQuotationAgainstSource(
  sourceContent: string,
  rawQuotation: string,
): { quotation: string; verification: QuotationVerification; repaired: boolean } {
  const normalizedSource = sourceContent.replace(/\r\n/g, '\n');
  const cleaned = rawQuotation.replace(/\r\n/g, '\n').trim();
  const direct = verifyQuotationAgainstSource(normalizedSource, cleaned);
  if (direct.status !== 'unverified' || cleaned.length === 0) {
    return { quotation: cleaned, verification: direct, repaired: false };
  }

  const unwrapped = stripWrappingQuotes(cleaned);
  if (unwrapped !== cleaned && unwrapped.length > 0) {
    const unwrappedCheck = verifyQuotationAgainstSource(normalizedSource, unwrapped);
    if (unwrappedCheck.status !== 'unverified') {
      return { quotation: unwrapped, verification: unwrappedCheck, repaired: true };
    }
  }

  const tokens = unwrapped.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length >= 2 && unwrapped.length >= 8) {
    const flexible = new RegExp(tokens.map(escapeRegExp).join('\\s+'), 'g');
    const spans: string[] = [];
    let match: RegExpExecArray | null = flexible.exec(normalizedSource);
    while (match !== null && spans.length < 3) {
      spans.push(match[0]);
      flexible.lastIndex = match.index + 1;
      match = flexible.exec(normalizedSource);
    }
    if (spans.length >= 1) {
      const exactSpan = spans[0]!;
      const spanCheck = verifyQuotationAgainstSource(normalizedSource, exactSpan);
      if (spanCheck.status !== 'unverified') {
        return { quotation: exactSpan.trim(), verification: spanCheck, repaired: true };
      }
    }
  }

  return { quotation: cleaned, verification: direct, repaired: false };
}

/**
 * Clamps a model-suggested task status so model output can never mark a task as
 * confirmed complete. Only an explicit human action can do that.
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
  return 'open';
}

/**
 * Parses and independently validates structured model output from an on-device extraction run.
 * Every surviving candidate becomes a `proposed` record. Nothing is accepted here.
 */
export function validateExtractedCandidates(params: {
  rawJsonText: string;
  workspaceId: string;
  source: Source;
  revision: SourceRevision;
  existingRecords?: readonly EvidenceRecord[];
  /**
   * Text that was part of the instructions (for example a worked example). A candidate that
   * quotes it instead of the source is the model echoing its prompt and is dropped.
   */
  promptEchoTexts?: readonly string[];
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
      'Model JSON did not match the expected { candidates: [...] } shape.',
      params.rawJsonText,
    );
  }

  const allCandidates = (parsed as { candidates: unknown[] }).candidates;
  const rawCandidates = allCandidates.slice(0, INPUT_BUDGET.MAX_CANDIDATES_PER_CHUNK);

  const records: EvidenceRecord[] = [];
  const diagnostics: string[] = [];
  let rejectedCount = 0;

  if (allCandidates.length > rawCandidates.length) {
    const dropped = allCandidates.length - rawCandidates.length;
    rejectedCount += dropped;
    diagnostics.push(
      `${dropped} candidate(s) beyond the per-request limit of ${INPUT_BUDGET.MAX_CANDIDATES_PER_CHUNK} were not used.`,
    );
  }

  const existingForRevision = (params.existingRecords ?? []).filter(
    (r) => r.sourceRevisionId === params.revision.id,
  );
  const seenStatements = new Set(
    existingForRevision.map((r) => `${r.type}::${r.statement.toLowerCase()}`),
  );
  // Passages that already support an item from an earlier run on this revision.
  const seenQuotations = new Set(
    existingForRevision.filter((r) => r.quotation.length > 0).map((r) => r.quotation),
  );
  const seenRationales = new Set<string>();
  const collapse = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const collapsedSource = collapse(params.revision.content);
  const collapsedEchoTexts = (params.promptEchoTexts ?? []).map(collapse);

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
      diagnostics.push(`Candidate #${i + 1} rejected: unknown type.`);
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
    if (statement.length > MAX_CANDIDATE_STATEMENT_CHARS) {
      rejectedCount += 1;
      diagnostics.push(
        `Candidate #${i + 1} rejected: statement longer than ${MAX_CANDIDATE_STATEMENT_CHARS} characters.`,
      );
      continue;
    }

    const dedupeKey = `${type}::${statement.toLowerCase()}`;
    if (seenStatements.has(dedupeKey)) {
      diagnostics.push(`Candidate #${i + 1} skipped: duplicate of an existing item.`);
      continue;
    }

    const rawQuotation =
      typeof raw.quotation === 'string' ? sanitizeUntrustedPlainText(raw.quotation) : '';
    if (rawQuotation.length === 0) {
      // Nothing to check against the source at all, so this is not offered as a suggestion.
      rejectedCount += 1;
      diagnostics.push(`Candidate #${i + 1} rejected: no supporting quotation.`);
      continue;
    }
    if (rawQuotation.length > MAX_CANDIDATE_QUOTATION_CHARS) {
      rejectedCount += 1;
      diagnostics.push(
        `Candidate #${i + 1} rejected: quotation longer than ${MAX_CANDIDATE_QUOTATION_CHARS} characters.`,
      );
      continue;
    }
    const collapsedQuote = collapse(stripWrappingQuotes(rawQuotation));
    if (
      collapsedQuote.length > 0 &&
      !collapsedSource.includes(collapsedQuote) &&
      collapsedEchoTexts.some((echo) => echo.includes(collapsedQuote))
    ) {
      rejectedCount += 1;
      diagnostics.push(
        `Candidate #${i + 1} rejected: it quotes the instructions, not the source.`,
      );
      continue;
    }
    const collapsedStatement = collapse(statement);
    if (
      collapsedStatement.length >= 8 &&
      !collapsedSource.includes(collapsedStatement) &&
      collapsedEchoTexts.some((echo) => echo.includes(collapsedStatement))
    ) {
      rejectedCount += 1;
      diagnostics.push(
        `Candidate #${i + 1} rejected: its statement repeats the instructions, not the source.`,
      );
      continue;
    }
    seenStatements.add(dedupeKey);

    // A "why" is only kept when it is the source's own wording, and only once per response.
    // A reason the model made up is never presented as the recorded rationale.
    const rationaleText =
      typeof raw.rationale === 'string' ? sanitizeUntrustedPlainText(raw.rationale) : '';
    const collapsedRationale = collapse(stripWrappingQuotes(rationaleText));
    let rationale: string | null = null;
    if (
      collapsedRationale.split(' ').length >= 4 &&
      collapsedRationale.length <= MAX_CANDIDATE_RATIONALE_CHARS &&
      collapsedSource.includes(collapsedRationale) &&
      !seenRationales.has(collapsedRationale)
    ) {
      seenRationales.add(collapsedRationale);
      rationale = stripWrappingQuotes(rationaleText);
    } else if (rationaleText.length > 0) {
      diagnostics.push(
        `Candidate #${i + 1}: rationale not kept (not the source's wording, or repeated).`,
      );
    }

    // A candidate that names a different revision than the one that was actually analysed
    // cannot be trusted to describe this revision, so its evidence link stays unverified.
    const revisionMismatch =
      typeof raw.sourceRevisionId === 'string' &&
      raw.sourceRevisionId.trim().length > 0 &&
      raw.sourceRevisionId.trim() !== params.revision.id;

    let quotation = rawQuotation;
    let quotationVerification: QuotationVerification;
    if (revisionMismatch) {
      quotationVerification = {
        status: 'unverified',
        matchCount: 0,
        startOffset: null,
        endOffset: null,
        note: 'The model named a different source revision than the one it was given, so this evidence link is not trusted.',
      };
      diagnostics.push(
        `Candidate #${i + 1} kept as unverified: mismatched sourceRevisionId.`,
      );
    } else {
      const resolved = resolveQuotationAgainstSource(params.revision.content, rawQuotation);
      quotation = resolved.quotation;
      quotationVerification = resolved.verification;
      if (resolved.repaired) {
        diagnostics.push(
          `Candidate #${i + 1}: quotation matched after removing wrapping quotes or whitespace differences.`,
        );
      }
      if (quotationVerification.status !== 'exact_unique') {
        diagnostics.push(
          `Candidate #${i + 1} quotation status: ${quotationVerification.status}.`,
        );
      }
    }

    // A "question" has to rest on text that asks something or marks it as undecided. When the
    // quoted passage is a plain statement, the question is the model's own and is not offered.
    if (
      type === 'question' &&
      quotationVerification.status !== 'unverified' &&
      !QUESTION_EVIDENCE_PATTERN.test(quotation)
    ) {
      rejectedCount += 1;
      seenStatements.delete(dedupeKey);
      diagnostics.push(
        `Candidate #${i + 1} rejected: typed as a question, but the quoted passage does not ask or leave anything open.`,
      );
      continue;
    }

    // One passage supports one suggestion. If two candidates quote the same or overlapping
    // text, one is kept: a task wins over a non-task (a completion claim is the more specific
    // reading of "X exists"), otherwise the first one stays.
    let replaceIndex = -1;
    if (quotation.length > 0 && quotationVerification.status !== 'unverified') {
      const overlaps = (other: string) =>
        other.length > 0 && (other.includes(quotation) || quotation.includes(other));
      if (Array.from(seenQuotations).some(overlaps)) {
        diagnostics.push(`Candidate #${i + 1} skipped: its passage already supports an item.`);
        continue;
      }
      const earlierIndex = records.findIndex((r) => overlaps(r.quotation));
      if (earlierIndex >= 0) {
        if (type === 'task' && records[earlierIndex]!.type !== 'task') {
          replaceIndex = earlierIndex;
          diagnostics.push(
            `Candidate #${i + 1} replaced an earlier candidate that quoted the same passage.`,
          );
        } else {
          diagnostics.push(`Candidate #${i + 1} skipped: its passage already supports an item.`);
          continue;
        }
      }
    }

    if (raw.taskStatus === 'user_confirmed_complete') {
      diagnostics.push(
        `Candidate #${i + 1}: the model claimed a task was confirmed complete. Kept as open, because only a person can confirm completion.`,
      );
    }

    const candidateRecord: EvidenceRecord = {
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
    };
    if (replaceIndex >= 0) {
      records[replaceIndex] = candidateRecord;
    } else {
      records.push(candidateRecord);
    }
  }

  return { records, rejectedCount, diagnostics };
}
