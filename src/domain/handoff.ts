import { createStableId, deepFreeze } from './crypto';
import {
  computeImmutableSnapshotHash,
  computeSnapshotMaterialBasis,
  evaluateProposalFreshness,
  evaluateSnapshotFreshness,
  isRecordBackingEligible,
  verifySnapshotContentIntegrity,
  type FreshnessEvaluation,
} from './freshness';
import type {
  CloudContinuationProposal,
  EvidenceRecord,
  HandoffRecordEntry,
  HandoffSnapshot,
  QuotationMatchStatus,
  Source,
  SourceManifestEntry,
  SourceRevision,
  Workspace,
} from './types';

export { evaluateSnapshotFreshness, evaluateProposalFreshness, verifySnapshotContentIntegrity };
export type { FreshnessEvaluation };

export const STATUS_LABEL_CURRENT = 'Current';
export const STATUS_LABEL_STALE = 'Stale - needs review';

export const STATIC_COPY_NOTICE =
  'This is a static copy. If you paste it into another assistant it will not update itself when the project changes, and changes made elsewhere that were never imported here are unknown to it.';

export function toHandoffRecordEntry(
  record: EvidenceRecord,
  sourcesById: ReadonlyMap<string, Source>,
  revisionsById: ReadonlyMap<string, SourceRevision>,
): HandoffRecordEntry {
  const source = sourcesById.get(record.sourceId);
  const rev = revisionsById.get(record.sourceRevisionId);
  return {
    recordId: record.id,
    type: record.type,
    statement: record.statement,
    rationale: record.rationale,
    sourceId: record.sourceId,
    sourceTitle: source?.title ?? rev?.titleSnapshot ?? 'Unknown source',
    sourceRevisionId: record.sourceRevisionId,
    sourceRevisionNumber: rev?.revisionNumber ?? 0,
    sourceRevisionHash: rev?.contentHash ?? 'unknown',
    quotation: record.quotation,
    quotationStatus: record.quotationVerification.status,
    supersedesId: record.supersedesId,
    confirmedBy: record.userConfirmation?.actorLabel ?? null,
    confirmedAt: record.userConfirmation?.confirmedAt ?? null,
    taskStatus: record.taskStatus,
    taskConfirmedBy: record.taskConfirmation?.actorLabel ?? null,
    taskConfirmedAt: record.taskConfirmation?.confirmedAt ?? null,
  };
}

export interface HandoffContentGroups {
  readonly activeDecisions: HandoffRecordEntry[];
  readonly activeConstraints: HandoffRecordEntry[];
  readonly openTasks: HandoffRecordEntry[];
  readonly confirmedCompleteTasks: HandoffRecordEntry[];
  readonly unresolvedQuestions: HandoffRecordEntry[];
  readonly supersededRecords: HandoffRecordEntry[];
  readonly needsReviewCount: number;
  readonly ineligibleExcludedCount: number;
}

/**
 * Selects what belongs in a handoff from the live ledger.
 *
 * The lifecycle flag is not trusted on its own: every confirmed or open item must also cite an
 * active source at its current revision. Items that fail that check are left out and counted,
 * so a handoff can never present deleted or outdated evidence as current.
 */
export function collectHandoffContent(params: {
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
  records: readonly EvidenceRecord[];
}): HandoffContentGroups {
  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));
  const toEntry = (r: EvidenceRecord) => toHandoffRecordEntry(r, sourcesById, revisionsById);

  const eligibleAccepted: EvidenceRecord[] = [];
  const eligibleUnresolved: EvidenceRecord[] = [];
  let ineligibleExcludedCount = 0;

  for (const r of params.records) {
    if (r.lifecycleState !== 'accepted' && r.lifecycleState !== 'unresolved') {
      continue;
    }
    if (!isRecordBackingEligible(r, sourcesById, revisionsById)) {
      ineligibleExcludedCount += 1;
      continue;
    }
    if (r.lifecycleState === 'accepted') {
      eligibleAccepted.push(r);
    } else {
      eligibleUnresolved.push(r);
    }
  }

  return {
    activeDecisions: eligibleAccepted.filter((r) => r.type === 'decision').map(toEntry),
    activeConstraints: eligibleAccepted.filter((r) => r.type === 'constraint').map(toEntry),
    openTasks: eligibleAccepted
      .filter((r) => r.type === 'task' && r.taskStatus !== 'user_confirmed_complete')
      .map(toEntry),
    confirmedCompleteTasks: eligibleAccepted
      .filter((r) => r.type === 'task' && r.taskStatus === 'user_confirmed_complete')
      .map(toEntry),
    // Confirmed questions are still open questions; unresolved items of any type are carried
    // forward as things the next session must not treat as settled.
    unresolvedQuestions: [
      ...eligibleAccepted.filter((r) => r.type === 'question'),
      ...eligibleUnresolved,
    ].map(toEntry),
    supersededRecords: params.records.filter((r) => r.lifecycleState === 'superseded').map(toEntry),
    needsReviewCount: params.records.filter((r) => r.lifecycleState === 'needs_review').length,
    ineligibleExcludedCount,
  };
}

/**
 * Creates an immutable handoff snapshot from the live ledger.
 * Its core is deterministic: no model is involved in selecting or wording any entry.
 */
export async function createHandoffSnapshot(params: {
  workspace: Workspace;
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
  records: readonly EvidenceRecord[];
  cloudProposal?: CloudContinuationProposal | null;
  nowIso?: string;
}): Promise<HandoffSnapshot> {
  const now = params.nowIso ?? new Date().toISOString();
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));

  const activeSources = params.sources.filter((s) => s.status === 'active');
  const sourceManifest: SourceManifestEntry[] = activeSources.map((src) => {
    const rev = revisionsById.get(src.currentRevisionId);
    if (!rev) {
      throw new Error(`The current revision of "${src.title}" is missing from storage.`);
    }
    return {
      sourceId: src.id,
      title: src.title,
      author: src.author,
      recordedDate: src.recordedDate,
      status: src.status,
      revisionId: rev.id,
      revisionNumber: rev.revisionNumber,
      contentHash: rev.contentHash,
      charCount: rev.charCount,
    };
  });

  const content = collectHandoffContent({
    sources: params.sources,
    revisions: params.revisions,
    records: params.records,
  });

  // A cloud suggestion is attached only if it belongs to this project and is still current.
  let usableCloudProposal: CloudContinuationProposal | null = null;
  if (params.cloudProposal && params.cloudProposal.workspaceId === params.workspace.id) {
    const propEval = evaluateProposalFreshness({
      proposal: params.cloudProposal,
      workspace: params.workspace,
      sources: params.sources,
      revisions: params.revisions,
      records: params.records,
    });
    if (propEval.freshness === 'current') {
      usableCloudProposal = params.cloudProposal;
    }
  }

  const createdStaleReasons: string[] = [];
  if (content.needsReviewCount > 0) {
    createdStaleReasons.push(
      `${content.needsReviewCount} item${content.needsReviewCount === 1 ? ' was' : 's were'} still waiting for change review when this handoff was saved.`,
    );
  }
  if (content.ineligibleExcludedCount > 0) {
    createdStaleReasons.push(
      `${content.ineligibleExcludedCount} item${content.ineligibleExcludedCount === 1 ? '' : 's'} with deleted or outdated source evidence ${content.ineligibleExcludedCount === 1 ? 'was' : 'were'} left out.`,
    );
  }

  const freshness = createdStaleReasons.length > 0 ? 'needs_review' : 'current';

  const materialBasis = computeSnapshotMaterialBasis({
    goal: params.workspace.goal,
    sources: params.sources,
    revisionsById,
    records: params.records,
  });

  const snapshotCore: Omit<HandoffSnapshot, 'snapshotHash'> = {
    id: createStableId('snap'),
    schemaVersion: 3,
    workspaceId: params.workspace.id,
    workspaceName: params.workspace.name,
    isSampleWorkspace: params.workspace.isSampleWorkspace,
    createdAt: now,
    freshness,
    staleReason: createdStaleReasons[0] ?? null,
    createdStaleReasons,
    ineligibleExcludedCount: content.ineligibleExcludedCount,
    materialBasis,
    goal: params.workspace.goal,
    activeDecisions: content.activeDecisions,
    activeConstraints: content.activeConstraints,
    openTasks: content.openTasks,
    confirmedCompleteTasks: content.confirmedCompleteTasks,
    unresolvedQuestions: content.unresolvedQuestions,
    supersededRecords: content.supersededRecords,
    needsReviewCountAtCreation: content.needsReviewCount,
    sourceManifest,
    cloudProposal: usableCloudProposal,
  };

  const snapshotHash = await computeImmutableSnapshotHash(snapshotCore);

  return deepFreeze({
    ...snapshotCore,
    snapshotHash,
  });
}

export function describeQuoteStatus(status: QuotationMatchStatus): string {
  return status === 'exact_unique'
    ? 'quote found'
    : status === 'exact_ambiguous'
      ? 'quote appears more than once'
      : 'quote not found';
}

function describeTaskState(entry: HandoffRecordEntry): string {
  if (entry.taskStatus === 'reported_complete') {
    return 'reported complete, not confirmed';
  }
  if (entry.taskStatus === 'user_confirmed_complete') {
    return `confirmed complete by ${entry.taskConfirmedBy ?? 'the project owner'}`;
  }
  return 'open';
}

function effectiveStatus(
  snapshot: HandoffSnapshot,
  liveEvaluation?: FreshnessEvaluation,
): { freshness: 'current' | 'needs_review'; reasons: readonly string[] } {
  if (liveEvaluation) {
    return { freshness: liveEvaluation.freshness, reasons: liveEvaluation.staleReasons };
  }
  const reasons =
    snapshot.createdStaleReasons && snapshot.createdStaleReasons.length > 0
      ? snapshot.createdStaleReasons
      : snapshot.staleReason
        ? [snapshot.staleReason]
        : [];
  return { freshness: snapshot.freshness, reasons };
}

/**
 * Puts text that came from notes, items, the goal or a model on a single line.
 *
 * The exported Markdown is meant to be pasted into another assistant, so its structure has to be
 * the app's own. A line break inside a statement or a quotation would let the following text
 * start a line, where "## Confirmed decisions" or "- do this" would read as part of the handoff.
 */
function oneLine(text: string | null | undefined): string {
  return (text ?? '').replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim();
}

function formatEntry(entry: HandoffRecordEntry): string {
  const lines: string[] = [];
  const taskTag = entry.type === 'task' ? ` [${describeTaskState(entry)}]` : '';
  lines.push(`- ${oneLine(entry.statement)}${taskTag}`);
  if (entry.rationale) {
    lines.push(`  - Why: ${oneLine(entry.rationale)}`);
  }
  const where = `${oneLine(entry.sourceTitle)}, revision ${entry.sourceRevisionNumber}`;
  if (entry.quotation) {
    lines.push(
      `  - Evidence (${where}; ${describeQuoteStatus(entry.quotationStatus)}): "${oneLine(entry.quotation)}"`,
    );
  } else {
    lines.push(`  - Evidence (${where}): no quotation recorded`);
  }
  if (entry.confirmedBy && entry.confirmedAt) {
    lines.push(`  - Confirmed by ${oneLine(entry.confirmedBy)} on ${entry.confirmedAt.slice(0, 10)}`);
  }
  lines.push(`  - Ref: \`${entry.recordId}\``);
  return lines.join('\n');
}

function section(title: string, entries: readonly HandoffRecordEntry[], emptyText: string): string[] {
  return ['', `## ${title}`, entries.length > 0 ? entries.map(formatEntry).join('\n') : emptyText];
}

/**
 * Renders a snapshot as Markdown for pasting into another assistant.
 * When a live evaluation is supplied, its status is written into the export, so a stale
 * snapshot always leaves the app labelled as stale together with the reasons.
 */
export function formatHandoffMarkdown(
  snapshot: HandoffSnapshot,
  liveEvaluation?: FreshnessEvaluation,
): string {
  const status = effectiveStatus(snapshot, liveEvaluation);
  const isCurrent = status.freshness === 'current';

  const out: string[] = [
    `# Handoff: ${oneLine(snapshot.workspaceName)}`,
    '',
    `- Status: **${isCurrent ? STATUS_LABEL_CURRENT : STATUS_LABEL_STALE}**`,
    `- Saved: ${snapshot.createdAt}`,
    `- Snapshot: \`${snapshot.id}\``,
  ];
  if (snapshot.isSampleWorkspace) {
    out.push('- Note: synthetic sample project, fictional content');
  }

  if (!isCurrent) {
    out.push(
      '',
      '> **This handoff is out of date.** The project changed after it was saved. Review the changes in Rebrief and save a new handoff before relying on it.',
    );
    if (status.reasons.length > 0) {
      out.push(
        '',
        '### What changed since this handoff',
        ...status.reasons.map((r) => `- ${oneLine(r)}`),
      );
    }
  }

  out.push('', '## Goal', oneLine(snapshot.goal) || '_No goal recorded._');
  out.push(...section('Confirmed decisions', snapshot.activeDecisions, '_None confirmed._'));
  out.push(...section('Constraints', snapshot.activeConstraints, '_None confirmed._'));
  out.push(
    ...section(
      'Open work',
      snapshot.openTasks,
      '_No open tasks recorded._',
    ),
  );
  if (snapshot.confirmedCompleteTasks.length > 0) {
    out.push(
      ...section(
        'Completed work (confirmed by a person, not tested by this app)',
        snapshot.confirmedCompleteTasks,
        '',
      ),
    );
  }
  out.push(
    ...section('Unresolved questions', snapshot.unresolvedQuestions, '_None recorded._'),
  );

  if (snapshot.supersededRecords.length > 0) {
    out.push(
      '',
      '## Superseded (history only, do not re-apply)',
      snapshot.supersededRecords
        .map(
          (r) =>
            `- ~~${oneLine(r.statement)}~~ (${oneLine(r.sourceTitle)}, revision ${r.sourceRevisionNumber}; ref \`${r.recordId}\`)`,
        )
        .join('\n'),
    );
  }

  if (snapshot.cloudProposal) {
    const p = snapshot.cloudProposal;
    out.push(
      '',
      '## Suggested next steps (model suggestions, not confirmed decisions)',
      `_Generated in the cloud by ${p.modelName} from content the project owner approved for sending. Nothing in this section has been confirmed._`,
      '',
      oneLine(p.summary),
    );
    if (p.recommendedNextActions.length > 0) {
      out.push(
        '',
        ...p.recommendedNextActions.map(
          (a) =>
            `- **${oneLine(a.title)}**: ${oneLine(a.detail)} (refs: ${a.referencedRecordIds.map((id) => `\`${id}\``).join(', ')})`,
        ),
      );
    }
    if (p.openRisksAndQuestions.length > 0) {
      out.push(
        '',
        '### Suggested risks and questions',
        ...p.openRisksAndQuestions.map(
          (q) =>
            `- **${oneLine(q.title)}**: ${oneLine(q.detail)} (refs: ${q.referencedRecordIds.map((id) => `\`${id}\``).join(', ')})`,
        ),
      );
    }
  }

  out.push(
    '',
    '## Sources',
    snapshot.sourceManifest.length > 0
      ? snapshot.sourceManifest
          .map(
            (m) =>
              `- ${oneLine(m.title)} - revision ${m.revisionNumber}, dated ${oneLine(m.recordedDate) || 'unknown'}, ${m.charCount.toLocaleString('en-US')} characters, sha256 \`${m.contentHash}\``,
          )
          .join('\n')
      : '_No active sources._',
    '',
    '---',
    `${STATIC_COPY_NOTICE}`,
    `Content hash (sha256) of the saved snapshot: \`${snapshot.snapshotHash}\``,
    '',
  );

  return out.join('\n');
}

export const MANIFEST_FORMAT_ID = 'rebrief.handoff.manifest.v1';

export function formatHandoffManifestJson(
  snapshot: HandoffSnapshot,
  liveEvaluation?: FreshnessEvaluation,
  nowIso?: string,
): string {
  const status = effectiveStatus(snapshot, liveEvaluation);
  return JSON.stringify(
    {
      format: MANIFEST_FORMAT_ID,
      exportedAt: nowIso ?? new Date().toISOString(),
      exportStatus: {
        freshness: status.freshness,
        label: status.freshness === 'current' ? STATUS_LABEL_CURRENT : STATUS_LABEL_STALE,
        staleReason: status.reasons[0] ?? null,
        staleReasons: status.reasons,
      },
      notice: STATIC_COPY_NOTICE,
      snapshot,
    },
    null,
    2,
  );
}

export interface ManifestComparisonReport {
  readonly baselineSnapshotId: string;
  readonly baselineCreatedAt: string;
  readonly baselineStatusAtExport: 'current' | 'needs_review';
  readonly goalChanged: boolean;
  readonly changedSources: readonly {
    readonly sourceId: string;
    readonly title: string;
    readonly status: 'unchanged' | 'revised' | 'deleted_or_missing';
    readonly baselineHash: string;
    readonly currentHash: string | null;
  }[];
  readonly newSourcesCount: number;
  readonly addedAcceptedStatements: readonly string[];
  readonly removedOrSupersededStatements: readonly string[];
  readonly changedTaskStatements: readonly string[];
}

/**
 * Compares a previously exported manifest with the current project. Read-only: importing a
 * manifest never changes the ledger.
 */
export function compareManifestJsonWithWorkspace(params: {
  rawManifestJson: string;
  workspace?: Workspace;
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
  records: readonly EvidenceRecord[];
}): ManifestComparisonReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawManifestJson);
  } catch {
    throw new Error('That file is not valid JSON.');
  }

  const typed = parsed as {
    format?: unknown;
    exportStatus?: { freshness?: 'current' | 'needs_review' };
    snapshot?: HandoffSnapshot;
  };
  const snap = typed?.snapshot;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typed.format !== MANIFEST_FORMAT_ID ||
    !snap ||
    typeof snap.id !== 'string' ||
    !Array.isArray(snap.sourceManifest)
  ) {
    throw new Error('That file is not a Rebrief handoff manifest.');
  }

  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));
  const baselineSourceIds = new Set<string>();

  const changedSources = snap.sourceManifest.map((entry) => {
    baselineSourceIds.add(entry.sourceId);
    const live = sourcesById.get(entry.sourceId);
    if (!live || live.status === 'deleted') {
      return {
        sourceId: entry.sourceId,
        title: String(entry.title),
        status: 'deleted_or_missing' as const,
        baselineHash: String(entry.contentHash),
        currentHash: null,
      };
    }
    const liveRev = revisionsById.get(live.currentRevisionId);
    const currentHash = liveRev?.contentHash ?? null;
    return {
      sourceId: entry.sourceId,
      title: live.title,
      status: currentHash === entry.contentHash ? ('unchanged' as const) : ('revised' as const),
      baselineHash: String(entry.contentHash),
      currentHash,
    };
  });

  const newSourcesCount = params.sources.filter(
    (s) => s.status === 'active' && !baselineSourceIds.has(s.id),
  ).length;

  const baselineAccepted = new Set(
    [...(snap.activeDecisions ?? []), ...(snap.activeConstraints ?? [])].map((d) =>
      String(d.statement),
    ),
  );
  const currentAccepted = new Set(
    params.records
      .filter(
        (r) =>
          r.lifecycleState === 'accepted' &&
          isRecordBackingEligible(r, sourcesById, revisionsById) &&
          (r.type === 'decision' || r.type === 'constraint'),
      )
      .map((r) => r.statement),
  );

  const addedAcceptedStatements = Array.from(currentAccepted).filter(
    (s) => !baselineAccepted.has(s),
  );
  const removedOrSupersededStatements = Array.from(baselineAccepted).filter(
    (s) => !currentAccepted.has(s),
  );

  const baselineTasks = new Map(
    [...(snap.openTasks ?? []), ...(snap.confirmedCompleteTasks ?? [])].map((t) => [
      t.recordId,
      t.taskStatus,
    ]),
  );
  const changedTaskStatements: string[] = [];
  for (const r of params.records) {
    if (r.type === 'task' && baselineTasks.has(r.id)) {
      if (baselineTasks.get(r.id) !== r.taskStatus || r.lifecycleState !== 'accepted') {
        changedTaskStatements.push(r.statement);
      }
    }
  }

  return {
    baselineSnapshotId: snap.id,
    baselineCreatedAt: String(snap.createdAt),
    baselineStatusAtExport: typed.exportStatus?.freshness ?? snap.freshness,
    goalChanged: params.workspace
      ? params.workspace.goal.trim() !== String(snap.goal ?? '').trim()
      : false,
    changedSources,
    newSourcesCount,
    addedAcceptedStatements,
    removedOrSupersededStatements,
    changedTaskStatements,
  };
}
