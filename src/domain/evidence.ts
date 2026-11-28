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

/** Wording by which notes mark a passage as private. */
const PRIVATE_MARKER_PATTERN =
  /\b(private|confidential|do not share|don't share|not for sharing|keep on this device|off the record)\b/i;

/** Wording that reports something as existing or finished. */
const COMPLETION_REPORT_PATTERN =
  /\b(exists?|(?:is|are|was|were|has been|have been|got)\s+(?:now\s+|already\s+)?(?:built|finished|done|complete|completed|implemented|merged|shipped|deployed|working)|compiles|compiled)\b/i;

/** Any wording of completion. Without one of these, a task is not "reported complete". */
const COMPLETION_WORDING_PATTERN =
  /\b(exists?|built|finished|done|complete|completed|implemented|merged|shipped|deployed|released|landed|working|works|compiles|compiled|passes|passed|ready)\b/i;

/**
 * Negation. "No staging environment exists" and "the parser is not finished" contain completion
 * words and say the opposite, so a negated sentence is never read as a report of completion.
 */
const NEGATION_PATTERN =
  /\b(no|not|never|none|nothing|nobody|neither|nor|without|cannot|yet to)\b|n't\b|\bun(finished|built|tested|merged|shipped|released|done|implemented|deployed)\b/i;

function reportsCompletion(pattern: RegExp, passage: string): boolean {
  return pattern.test(passage) && !NEGATION_PATTERN.test(passage);
}

/** Wording that makes a sentence a decision, plan or rule rather than a report. */
const DECISION_WORDING_PATTERN =
  /\b(decid\w*|agree\w*|approv\w*|plan\w*|priorit\w*|will|shall|should|must|going to|target\w*|milestone\w*)\b/i;

/**
 * Finds the passages that the notes themselves mark as private, as character ranges in the
 * (newline-normalized) source text:
 *  - a heading that carries a private marker, with everything under it up to the next heading
 *    of the same or a higher level;
 *  - a label line ending in a colon that carries a marker, with the lines under it up to the
 *    first blank line after its content;
 *  - a single line that starts with "Private:" or "Confidential:".
 * A marker word inside an ordinary sentence ("the repo stays private") marks nothing.
 * This is a plain text rule. It does not detect sensitive content that carries no such label.
 */
export function findPrivateMarkedRanges(
  sourceContent: string,
): { start: number; end: number }[] {
  const lines = sourceContent.replace(/\r\n/g, '\n').split('\n');
  const ranges: { start: number; end: number }[] = [];
  // A heading-opened part runs to the next heading of the same or a higher level, so its own
  // sub-headings stay inside it. A label-opened part runs to the first blank line after its
  // first line of content, so a blank line directly under the label does not end it early.
  let open:
    | { start: number; kind: 'heading'; level: number }
    | { start: number; kind: 'label'; hasContent: boolean }
    | null = null;
  let offset = 0;
  let lastContentEnd = 0;

  const close = () => {
    if (open) {
      ranges.push({ start: open.start, end: Math.max(lastContentEnd, open.start) });
      open = null;
    }
  };

  for (const line of lines) {
    const start = offset;
    const end = offset + line.length;
    offset = end + 1;
    const headingMatch = /^\s*(#{1,6})\s/.exec(line);
    const headingLevel = headingMatch ? headingMatch[1]!.length : 0;
    const isBlank = line.trim().length === 0;

    if (open) {
      if (open.kind === 'heading') {
        if (headingLevel > 0 && headingLevel <= open.level) close();
      } else if (headingLevel > 0) {
        close();
      } else if (isBlank) {
        if (open.hasContent) close();
      } else {
        open.hasContent = true;
      }
    }

    if (!open && PRIVATE_MARKER_PATTERN.test(line)) {
      if (headingLevel > 0) {
        open = { start, kind: 'heading', level: headingLevel };
      } else if (/[:：]\s*$/.test(line)) {
        open = { start, kind: 'label', hasContent: false };
      } else if (/^\s*(private|confidential)\b\s*[:-]/i.test(line)) {
        ranges.push({ start, end });
      }
    }
    if (!isBlank) {
      lastContentEnd = end;
    }
  }
  close();
  return ranges;
}

/**
 * Wording that belongs to the private part of a note and to no other part of it: every run of
 * four words, and every single token of twelve characters or more. A suggestion that contains
 * one of these repeats private wording, whatever passage it claims to quote.
 */
function collectPrivateOnlyWording(
  sourceContent: string,
  ranges: readonly { start: number; end: number }[],
): { phrases: string[]; tokens: string[] } {
  if (ranges.length === 0) {
    return { phrases: [], tokens: [] };
  }
  const text = sourceContent.replace(/\r\n/g, '\n');
  const words = (value: string) =>
    value
      .toLowerCase()
      .split(/[^\p{L}\p{N}_]+/u)
      .filter((w) => w.length > 0);

  let publicText = '';
  let cursor = 0;
  const privateParts: string[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    publicText += `${text.slice(cursor, range.start)}\n`;
    // The first line is the label or heading itself, which is not private content.
    const body = text.slice(range.start, range.end);
    const firstBreak = body.indexOf('\n');
    const labelMatch = /^\s*(private|confidential)\b\s*[:-]\s*/i.exec(body);
    privateParts.push(firstBreak >= 0 ? body.slice(firstBreak + 1) : labelMatch ? body.slice(labelMatch[0].length) : '');
    cursor = range.end;
  }
  publicText += text.slice(cursor);

  const publicWords = words(publicText);
  const publicJoined = ` ${publicWords.join(' ')} `;
  const publicTokens = new Set(publicWords);

  const phrases = new Set<string>();
  const tokens = new Set<string>();
  for (const part of privateParts) {
    const partWords = words(part);
    for (const word of partWords) {
      if (word.length >= 12 && !publicTokens.has(word)) tokens.add(word);
    }
    for (let i = 0; i + 4 <= partWords.length; i += 1) {
      const phrase = partWords.slice(i, i + 4).join(' ');
      if (!publicJoined.includes(` ${phrase} `)) phrases.add(phrase);
    }
  }
  return { phrases: Array.from(phrases), tokens: Array.from(tokens) };
}

function repeatsPrivateWording(
  candidateText: string,
  wording: { phrases: readonly string[]; tokens: readonly string[] },
): boolean {
  if (wording.phrases.length === 0 && wording.tokens.length === 0) {
    return false;
  }
  const candidateWords = candidateText
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((w) => w.length > 0);
  const joined = ` ${candidateWords.join(' ')} `;
  return (
    wording.tokens.some((token) => candidateWords.includes(token)) ||
    wording.phrases.some((phrase) => joined.includes(` ${phrase} `))
  );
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
  const privateRanges = findPrivateMarkedRanges(params.revision.content);
  const privateWording = collectPrivateOnlyWording(params.revision.content, privateRanges);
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

    let type = raw.type as EvidenceRecordType;
    let taskStatus = sanitizeAiTaskStatus(type, raw.taskStatus);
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

    // The notes can mark a passage as private themselves. No suggestion is built on such a
    // passage; the owner can still add an item from it by hand.
    const quoteStart = quotationVerification.startOffset;
    const quoteEnd = quotationVerification.endOffset;
    if (
      quoteStart !== null &&
      quoteEnd !== null &&
      privateRanges.some((range) => quoteStart < range.end && quoteEnd > range.start)
    ) {
      rejectedCount += 1;
      seenStatements.delete(dedupeKey);
      diagnostics.push(
        `Candidate #${i + 1} rejected: it quotes a passage the notes mark as private.`,
      );
      continue;
    }
    if (privateRanges.length > 0) {
      // A quotation that was not found has no position, so it cannot be shown to lie outside
      // the private part. In a note that has one, such a candidate is not offered.
      if (quotationVerification.status === 'unverified') {
        rejectedCount += 1;
        seenStatements.delete(dedupeKey);
        diagnostics.push(
          `Candidate #${i + 1} rejected: its quotation was not found, and these notes have a part marked as private.`,
        );
        continue;
      }
      // The quotation is public, but the wording of the item itself may still come from the
      // private part.
      if (repeatsPrivateWording(`${statement} ${rationale ?? ''}`, privateWording)) {
        rejectedCount += 1;
        seenStatements.delete(dedupeKey);
        diagnostics.push(
          `Candidate #${i + 1} rejected: it repeats wording from a passage the notes mark as private.`,
        );
        continue;
      }
    }

    // A sentence that only reports something as existing or finished is a completion report.
    // It is filed as a task that is "reported complete", never as a decision or constraint,
    // so that confirming the item cannot read as confirming that the work is done.
    if (
      (type === 'decision' || type === 'constraint') &&
      quotationVerification.status !== 'unverified' &&
      reportsCompletion(COMPLETION_REPORT_PATTERN, quotation) &&
      !DECISION_WORDING_PATTERN.test(quotation)
    ) {
      diagnostics.push(
        `Candidate #${i + 1}: a completion report was filed as a task, reported complete (the model had labelled it a ${type}).`,
      );
      type = 'task';
      taskStatus = 'reported_complete';
    }

    if (quotationVerification.status !== 'unverified') {
      // A quoted passage that ends in a question mark is a question, whatever label it came with.
      if (type !== 'question' && /\?\s*$/.test(quotation)) {
        diagnostics.push(
          `Candidate #${i + 1}: the quoted passage is a question, so it was filed as a question (the model had labelled it a ${type}).`,
        );
        type = 'question';
        taskStatus = null;
      }
      // "Reported complete" is a claim that the notes report the work as done. It is kept only
      // when the quoted words say so; otherwise the task is open.
      if (
        type === 'task' &&
        taskStatus === 'reported_complete' &&
        !reportsCompletion(COMPLETION_WORDING_PATTERN, quotation)
      ) {
        diagnostics.push(
          `Candidate #${i + 1}: the quoted passage does not report completion, so the task was kept as open.`,
        );
        taskStatus = 'open';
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
      taskStatus,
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
