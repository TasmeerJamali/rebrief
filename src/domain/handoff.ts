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
  Source,
  SourceManifestEntry,
  SourceRevision,
  Workspace,
} from './types';

export { evaluateSnapshotFreshness, evaluateProposalFreshness, verifySnapshotContentIntegrity };
export type { FreshnessEvaluation };

function toHandoffRecordEntry(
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
    sourceTitle: source?.title ?? 'Deleted or Unknown Source',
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

/**
 * Creates an immutable, deterministic HandoffSnapshot from eligible confirmed records,
 * unresolved questions, and active source manifest.
 * Independently verifies that every confirmed record is backed by an active source's current revision;
 * ineligible records are excluded and mark the snapshot needs_review at creation.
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
  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));

  const activeSources = params.sources.filter((s) => s.status === 'active');
  const sourceManifest: SourceManifestEntry[] = activeSources.map((src) => {
    const rev = revisionsById.get(src.currentRevisionId);
    if (!rev) {
      throw new Error(`Missing current revision "${src.currentRevisionId}" for source "${src.id}".`);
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

  const needsReviewRecords = params.records.filter(
    (r) => r.lifecycleState === 'needs_review',
  );

  // Independently check source/revision eligibility on all accepted records (never trust accepted flag alone)
  const ineligibleAccepted: EvidenceRecord[] = [];
  const eligibleAcceptedRecords: EvidenceRecord[] = [];

  for (const r of params.records) {
    if (r.lifecycleState !== 'accepted') {
      continue;
    }
    if (!isRecordBackingEligible(r, sourcesById, revisionsById)) {
      ineligibleAccepted.push(r);
      continue;
    }
    eligibleAcceptedRecords.push(r);
  }

  const activeDecisions = eligibleAcceptedRecords
    .filter((r) => r.type === 'decision')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const activeConstraints = eligibleAcceptedRecords
    .filter((r) => r.type === 'constraint')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const openTasks = eligibleAcceptedRecords
    .filter((r) => r.type === 'task' && r.taskStatus !== 'user_confirmed_complete')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const confirmedCompleteTasks = eligibleAcceptedRecords
    .filter((r) => r.type === 'task' && r.taskStatus === 'user_confirmed_complete')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const unresolvedQuestions = params.records
    .filter((r) => {
      if (r.lifecycleState === 'unresolved') {
        return true;
      }
      if (r.type === 'question' && r.lifecycleState === 'accepted') {
        return isRecordBackingEligible(r, sourcesById, revisionsById);
      }
      return false;
    })
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const supersededRecords = params.records
    .filter((r) => r.lifecycleState === 'superseded')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  let usableCloudProposal: CloudContinuationProposal | null = null;
  if (
    params.cloudProposal &&
    params.cloudProposal.workspaceId === params.workspace.id
  ) {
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
  if (needsReviewRecords.length > 0) {
    createdStaleReasons.push(
      `${needsReviewRecords.length} item${needsReviewRecords.length === 1 ? '' : 's'} require change review.`,
    );
  }
  if (ineligibleAccepted.length > 0) {
    createdStaleReasons.push(
      `${ineligibleAccepted.length} confirmed item${ineligibleAccepted.length === 1 ? '' : 's'} had deleted or outdated source references and were excluded until reviewed.`,
    );
  }

  const freshness = createdStaleReasons.length > 0 ? 'needs_review' : 'current';
  const staleReason = createdStaleReasons[0] ?? null;

  const materialBasis = computeSnapshotMaterialBasis({
    goal: params.workspace.goal,
    sources: params.sources,
    revisionsById,
    records: params.records,
  });

  const snapshotId = createStableId('snap');
  const snapshotCore: Omit<HandoffSnapshot, 'snapshotHash'> = {
    id: snapshotId,
    schemaVersion: 2,
    workspaceId: params.workspace.id,
    workspaceName: params.workspace.name,
    isSampleWorkspace: params.workspace.isSampleWorkspace,
    createdAt: now,
    freshness,
    staleReason,
    createdStaleReasons,
    ineligibleExcludedCount: ineligibleAccepted.length,
    materialBasis,
    goal: params.workspace.goal,
    activeDecisions,
    activeConstraints,
    openTasks,
    confirmedCompleteTasks,
    unresolvedQuestions,
    supersededRecords,
    needsReviewCountAtCreation: needsReviewRecords.length,
    sourceManifest,
    cloudProposal: usableCloudProposal,
  };

  const snapshotHash = await computeImmutableSnapshotHash(snapshotCore);

  return deepFreeze({
    ...snapshotCore,
    snapshotHash,
  });
}

function formatEntryBullet(entry: HandoffRecordEntry): string {
  const lines: string[] = [];
  const taskBadge =
    entry.type === 'task'
      ? entry.taskStatus === 'reported_complete'
        ? ' [Reported complete — not confirmed by user]'
        : entry.taskStatus === 'user_confirmed_complete'
          ? ` [Confirmed complete by ${entry.taskConfirmedBy ?? 'user'}]`
          : ' [Open]'
      : '';
  lines.push(`- **${entry.statement}**${taskBadge} (\`${entry.recordId}\`)`);
  if (entry.rationale) {
    lines.push(`  - Rationale: ${entry.rationale}`);
  }
  const quoteTag =
    entry.quotationStatus === 'exact_unique'
      ? 'Quote found'
      : entry.quotationStatus === 'exact_ambiguous'
        ? 'Quote appears more than once'
        : 'Quote not found';
  if (entry.quotation) {
    lines.push(
      `  - Evidence (${entry.sourceTitle}, rev #${entry.sourceRevisionNumber}, \`${entry.sourceRevisionId}\`, ${quoteTag}): "${entry.quotation}"`,
    );
  } else {
    lines.push(
      `  - Source (${entry.sourceTitle}, rev #${entry.sourceRevisionNumber}, \`${entry.sourceRevisionId}\`, ${quoteTag})`,
    );
  }
  if (entry.supersedesId) {
    lines.push(`  - Supersedes prior item: \`${entry.supersedesId}\``);
  }
  return lines.join('\n');
}

export function formatHandoffMarkdown(
  snapshot: HandoffSnapshot,
  liveEvaluation?: FreshnessEvaluation,
): string {
  const effectiveFreshness = liveEvaluation?.freshness ?? snapshot.freshness;
  const effectiveReasons =
    liveEvaluation?.staleReasons && liveEvaluation.staleReasons.length > 0
      ? liveEvaluation.staleReasons
      : snapshot.createdStaleReasons && snapshot.createdStaleReasons.length > 0
        ? snapshot.createdStaleReasons
        : snapshot.staleReason
          ? [snapshot.staleReason]
          : [];

  const statusBanner =
    effectiveFreshness === 'current'
      ? 'CURRENT (matches confirmed decisions, project goal, and active source revisions)'
      : `NEEDS REVIEW — STALE SNAPSHOT (${effectiveReasons[0] ?? 'Project inputs changed after creation'})`;

  const sections: string[] = [
    `# Rebrief Session Handoff — ${snapshot.workspaceName}`,
    '',
    `- **Snapshot ID:** \`${snapshot.id}\``,
    `- **Created At:** ${snapshot.createdAt}`,
    `- **Current Status:** **${statusBanner}**`,
    `- **Historical Content SHA-256:** \`${snapshot.snapshotHash}\``,
    ...(snapshot.isSampleWorkspace
      ? ['- **Dataset Notice:** Synthetic sample project for demonstration and testing.']
      : []),
  ];

  if (effectiveFreshness === 'needs_review' && effectiveReasons.length > 0) {
    sections.push(
      '',
      '### What Changed Since This Handoff',
      ...effectiveReasons.map((r) => `- ${r}`),
    );
  }

  sections.push(
    '',
    '> **Static Export Notice:** Copies pasted into another coding assistant do not update automatically when sources or decisions change, and unimported external edits remain unknown.',
    '',
    '## Project Goal',
    snapshot.goal || '_No project goal recorded._',
    '',
    '## Confirmed Decisions',
    snapshot.activeDecisions.length > 0
      ? snapshot.activeDecisions.map(formatEntryBullet).join('\n')
      : '_None confirmed._',
    '',
    '## Confirmed Constraints',
    snapshot.activeConstraints.length > 0
      ? snapshot.activeConstraints.map(formatEntryBullet).join('\n')
      : '_None confirmed._',
    '',
    '## Open Work & Unconfirmed Tasks',
    snapshot.openTasks.length > 0
      ? snapshot.openTasks.map(formatEntryBullet).join('\n')
      : '_No open tasks recorded._',
    '',
    '## Unresolved Questions',
    snapshot.unresolvedQuestions.length > 0
      ? snapshot.unresolvedQuestions.map(formatEntryBullet).join('\n')
      : '_No unresolved questions recorded._',
  );

  if (snapshot.confirmedCompleteTasks.length > 0) {
    sections.push(
      '',
      '## Confirmed Complete Tasks (Human Confirmation, Not App-Executed Tests)',
      snapshot.confirmedCompleteTasks.map(formatEntryBullet).join('\n'),
    );
  }

  if (snapshot.supersededRecords.length > 0) {
    sections.push(
      '',
      '## Superseded Decisions (Historical Context Only — Do Not Re-Apply)',
      snapshot.supersededRecords
        .map(
          (r) =>
            `- ~~${r.statement}~~ (\`${r.recordId}\`, ${r.sourceTitle} rev #${r.sourceRevisionNumber})`,
        )
        .join('\n'),
    );
  }

  if (snapshot.cloudProposal) {
    sections.push(
      '',
      '## Suggested Next Steps (Cloud Model Suggestions — Not Confirmed Decisions)',
      `- **Execution:** \`${snapshot.cloudProposal.observedInferenceSource}\` (${snapshot.cloudProposal.modelName})`,
      `- **Approved Packet Hash:** \`${snapshot.cloudProposal.approvalPacketHash}\``,
      '',
      snapshot.cloudProposal.summary,
      '',
      '### Suggested Actions',
      snapshot.cloudProposal.recommendedNextActions.length > 0
        ? snapshot.cloudProposal.recommendedNextActions
            .map(
              (a) =>
                `- **${a.title}**: ${a.detail} _(refs: ${a.referencedRecordIds.map((id) => `\`${id}\``).join(', ')})_`,
            )
            .join('\n')
        : '_No validated suggestions._',
    );
    if (snapshot.cloudProposal.openRisksAndQuestions.length > 0) {
      sections.push(
        '',
        '### Suggested Risks & Open Questions',
        snapshot.cloudProposal.openRisksAndQuestions
          .map(
            (q) =>
              `- **${q.title}**: ${q.detail} _(refs: ${q.referencedRecordIds.map((id) => `\`${id}\``).join(', ')})_`,
          )
          .join('\n'),
      );
    }
  }

  sections.push(
    '',
    '## Evidence & Source Manifest',
    snapshot.sourceManifest.length > 0
      ? snapshot.sourceManifest
          .map(
            (m) =>
              `- **${m.title}** (\`${m.sourceId}\`, rev #${m.revisionNumber} \`${m.revisionId}\`) — SHA-256: \`${m.contentHash}\` | Date: ${m.recordedDate ?? 'unknown'} | ${m.charCount.toLocaleString()} chars`,
          )
          .join('\n')
      : '_No active sources._',
    '',
  );

  return sections.join('\n');
}

export function formatHandoffManifestJson(
  snapshot: HandoffSnapshot,
  liveEvaluation?: FreshnessEvaluation,
): string {
  const effectiveFreshness = liveEvaluation?.freshness ?? snapshot.freshness;
  const effectiveReasons =
    liveEvaluation?.staleReasons && liveEvaluation.staleReasons.length > 0
      ? liveEvaluation.staleReasons
      : snapshot.createdStaleReasons && snapshot.createdStaleReasons.length > 0
        ? snapshot.createdStaleReasons
        : snapshot.staleReason
          ? [snapshot.staleReason]
          : [];

  return JSON.stringify(
    {
      format: 'rebrief.handoff.manifest.v1',
      exportedAt: new Date().toISOString(),
      exportStatus: {
        freshness: effectiveFreshness,
        staleReason: effectiveReasons[0] ?? null,
        staleReasons: effectiveReasons,
      },
      notice:
        'Static local export. Copies pasted into external assistants do not auto-update when sources change, and unimported external edits are unknown.',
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
 * Compares a previously exported Rebrief JSON manifest against the current workspace state.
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
    throw new Error('Imported manifest file is not valid JSON.');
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
    typed.format !== 'rebrief.handoff.manifest.v1' ||
    !snap ||
    typeof snap.id !== 'string' ||
    !Array.isArray(snap.sourceManifest)
  ) {
    throw new Error(
      'File is not a valid Rebrief handoff manifest (expected format "rebrief.handoff.manifest.v1").',
    );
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
        title: entry.title,
        status: 'deleted_or_missing' as const,
        baselineHash: entry.contentHash,
        currentHash: null,
      };
    }
    const liveRev = revisionsById.get(live.currentRevisionId);
    const currentHash = liveRev?.contentHash ?? null;
    return {
      sourceId: entry.sourceId,
      title: live.title,
      status:
        currentHash === entry.contentHash
          ? ('unchanged' as const)
          : ('revised' as const),
      baselineHash: entry.contentHash,
      currentHash,
    };
  });

  const newSourcesCount = params.sources.filter(
    (s) => s.status === 'active' && !baselineSourceIds.has(s.id),
  ).length;

  const baselineAccepted = new Set(
    [...(snap.activeDecisions ?? []), ...(snap.activeConstraints ?? [])].map(
      (d) => d.statement,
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
    baselineCreatedAt: snap.createdAt,
    baselineStatusAtExport: typed.exportStatus?.freshness ?? snap.freshness,
    goalChanged: params.workspace
      ? params.workspace.goal.trim() !== (snap.goal ?? '').trim()
      : false,
    changedSources,
    newSourcesCount,
    addedAcceptedStatements,
    removedOrSupersededStatements,
    changedTaskStatements,
  };
}
