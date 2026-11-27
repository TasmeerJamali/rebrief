import { canonicalJson, createStableId, sha256Hex } from './crypto';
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
 * Creates a deterministic HandoffSnapshot from current accepted records, unresolved questions,
 * and immutable source manifest. If any workspace record is currently in needs_review,
 * the snapshot is conservatively marked needs_review rather than claiming current status.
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

  const activeDecisions = params.records
    .filter((r) => r.lifecycleState === 'accepted' && r.type === 'decision')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const activeConstraints = params.records
    .filter((r) => r.lifecycleState === 'accepted' && r.type === 'constraint')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  // Open tasks include accepted tasks that are NOT user_confirmed_complete
  // (both 'open' and 'reported_complete' remain unverified/open work!)
  const openTasks = params.records
    .filter(
      (r) =>
        r.lifecycleState === 'accepted' &&
        r.type === 'task' &&
        r.taskStatus !== 'user_confirmed_complete',
    )
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const confirmedCompleteTasks = params.records
    .filter(
      (r) =>
        r.lifecycleState === 'accepted' &&
        r.type === 'task' &&
        r.taskStatus === 'user_confirmed_complete',
    )
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  // Unresolved questions include accepted questions PLUS any items left explicitly unresolved
  const unresolvedQuestions = params.records
    .filter(
      (r) =>
        (r.type === 'question' &&
          (r.lifecycleState === 'accepted' || r.lifecycleState === 'unresolved')) ||
        (r.type !== 'question' && r.lifecycleState === 'unresolved'),
    )
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const supersededRecords = params.records
    .filter((r) => r.lifecycleState === 'superseded')
    .map((r) => toHandoffRecordEntry(r, sourcesById, revisionsById));

  const usableCloudProposal =
    params.cloudProposal && params.cloudProposal.freshness === 'current'
      ? params.cloudProposal
      : null;

  const hasPendingReview = needsReviewRecords.length > 0;
  const freshness = hasPendingReview ? 'needs_review' : 'current';
  const staleReason = hasPendingReview
    ? `${needsReviewRecords.length} dependent record(s) require review after a source change.`
    : null;

  const snapshotId = createStableId('snap');
  const hashPayload = canonicalJson({
    id: snapshotId,
    schemaVersion: 1,
    workspaceId: params.workspace.id,
    createdAt: now,
    freshness,
    goal: params.workspace.goal,
    activeDecisions,
    activeConstraints,
    openTasks,
    confirmedCompleteTasks,
    unresolvedQuestions,
    supersededRecords,
    sourceManifest,
    cloudProposalId: usableCloudProposal?.id ?? null,
    cloudProposalPacketHash: usableCloudProposal?.approvalPacketHash ?? null,
  });

  const snapshotHash = await sha256Hex(hashPayload);

  return {
    id: snapshotId,
    schemaVersion: 1,
    workspaceId: params.workspace.id,
    workspaceName: params.workspace.name,
    isSampleWorkspace: params.workspace.isSampleWorkspace,
    createdAt: now,
    freshness,
    staleReason,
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
    snapshotHash,
  };
}

/**
 * Evaluates whether a stored snapshot is still current against the live workspace state.
 * Guarantees that a stale handoff NEVER displays a current status.
 */
export function evaluateSnapshotFreshness(params: {
  snapshot: HandoffSnapshot;
  sources: readonly Source[];
  records: readonly EvidenceRecord[];
}): { freshness: 'current' | 'needs_review'; staleReason: string | null } {
  if (params.snapshot.freshness === 'needs_review') {
    return {
      freshness: 'needs_review',
      staleReason: params.snapshot.staleReason ?? 'Snapshot requires review.',
    };
  }

  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  for (const manifestItem of params.snapshot.sourceManifest) {
    const liveSource = sourcesById.get(manifestItem.sourceId);
    if (!liveSource || liveSource.status === 'deleted') {
      return {
        freshness: 'needs_review',
        staleReason: `Source "${manifestItem.title}" was deleted after snapshot creation.`,
      };
    }
    if (liveSource.currentRevisionId !== manifestItem.revisionId) {
      return {
        freshness: 'needs_review',
        staleReason: `Source "${liveSource.title}" changed to a newer revision after snapshot creation.`,
      };
    }
  }

  const anyNeedsReview = params.records.some((r) => r.lifecycleState === 'needs_review');
  if (anyNeedsReview) {
    return {
      freshness: 'needs_review',
      staleReason: 'Workspace has dependent records awaiting change review.',
    };
  }

  return { freshness: 'current', staleReason: null };
}

function formatEntryBullet(entry: HandoffRecordEntry): string {
  const lines: string[] = [];
  const taskBadge =
    entry.type === 'task'
      ? entry.taskStatus === 'reported_complete'
        ? ' [Task Status: REPORTED COMPLETE — unverified by user]'
        : entry.taskStatus === 'user_confirmed_complete'
          ? ` [Task Status: USER-CONFIRMED COMPLETE by ${entry.taskConfirmedBy ?? 'user'}]`
          : ' [Task Status: OPEN]'
      : '';
  lines.push(`- **${entry.statement}**${taskBadge} (\`${entry.recordId}\`)`);
  if (entry.rationale) {
    lines.push(`  - Rationale: ${entry.rationale}`);
  }
  const quoteTag =
    entry.quotationStatus === 'exact_unique'
      ? 'exact source match'
      : entry.quotationStatus === 'exact_ambiguous'
        ? 'ambiguous source match — unverified'
        : 'unverified quote';
  if (entry.quotation) {
    lines.push(
      `  - Evidence (${entry.sourceTitle}, rev #${entry.sourceRevisionNumber}, \`${entry.sourceRevisionId}\`, ${quoteTag}): "${entry.quotation}"`,
    );
  } else {
    lines.push(
      `  - Source ref: ${entry.sourceTitle} (rev #${entry.sourceRevisionNumber}, \`${entry.sourceRevisionId}\`, ${quoteTag})`,
    );
  }
  if (entry.supersedesId) {
    lines.push(`  - Supersedes prior record: \`${entry.supersedesId}\``);
  }
  return lines.join('\n');
}

export function formatHandoffMarkdown(snapshot: HandoffSnapshot): string {
  const statusBanner =
    snapshot.freshness === 'current'
      ? 'CURRENT (all referenced sources match reviewed revisions)'
      : `NEEDS REVIEW — STALE SNAPSHOT (${snapshot.staleReason ?? 'Dependent sources changed'})`;

  const sections: string[] = [
    `# Rebrief Session Handoff — ${snapshot.workspaceName}`,
    '',
    `- **Snapshot ID:** \`${snapshot.id}\``,
    `- **Created At:** ${snapshot.createdAt}`,
    `- **Snapshot Status:** **${statusBanner}**`,
    `- **Snapshot SHA-256:** \`${snapshot.snapshotHash}\``,
    ...(snapshot.isSampleWorkspace
      ? ['- **Dataset Notice:** Synthetic sample workspace for demonstration/testing (fictional project).']
      : []),
    '',
    '> **Static Handoff Boundary:** Copies already pasted into another coding assistant do not update automatically when sources change, and any external changes not imported into Rebrief remain unknown.',
    '',
    '## Project Goal',
    snapshot.goal || '_No explicit project goal recorded._',
    '',
    '## Active User-Approved Decisions',
    snapshot.activeDecisions.length > 0
      ? snapshot.activeDecisions.map(formatEntryBullet).join('\n')
      : '_None currently confirmed._',
    '',
    '## Active Constraints',
    snapshot.activeConstraints.length > 0
      ? snapshot.activeConstraints.map(formatEntryBullet).join('\n')
      : '_None currently confirmed._',
    '',
    '## Open & Unconfirmed Tasks',
    snapshot.openTasks.length > 0
      ? snapshot.openTasks.map(formatEntryBullet).join('\n')
      : '_No open tasks recorded._',
    '',
    '## Unresolved Questions & Deferred Items',
    snapshot.unresolvedQuestions.length > 0
      ? snapshot.unresolvedQuestions.map(formatEntryBullet).join('\n')
      : '_No unresolved questions recorded._',
  ];

  if (snapshot.confirmedCompleteTasks.length > 0) {
    sections.push(
      '',
      '## User-Confirmed Complete Tasks (Human Confirmation, Not App-Executed Tests)',
      snapshot.confirmedCompleteTasks.map(formatEntryBullet).join('\n'),
    );
  }

  if (snapshot.supersededRecords.length > 0) {
    sections.push(
      '',
      '## Superseded Historical Decisions (Do Not Re-Apply)',
      snapshot.supersededRecords
        .map(
          (r) =>
            `- ~~${r.statement}~~ (\`${r.recordId}\`, from ${r.sourceTitle} rev #${r.sourceRevisionNumber})`,
        )
        .join('\n'),
    );
  }

  if (snapshot.cloudProposal) {
    sections.push(
      '',
      '## Cloud-Generated Continuation Proposal (Advisory Only — Not Confirmed Project Truth)',
      `- **Observed Execution:** \`${snapshot.cloudProposal.observedInferenceSource}\` (${snapshot.cloudProposal.modelName})`,
      `- **Approved Packet Hash:** \`${snapshot.cloudProposal.approvalPacketHash}\``,
      `- **Proposal Freshness:** ${snapshot.cloudProposal.freshness === 'current' ? 'Current' : `Needs Review (${snapshot.cloudProposal.staleReason ?? 'stale'})`}`,
      '',
      snapshot.cloudProposal.summary,
      '',
      '### Suggested Next Actions',
      snapshot.cloudProposal.recommendedNextActions.length > 0
        ? snapshot.cloudProposal.recommendedNextActions
            .map(
              (a) =>
                `- **${a.title}**: ${a.detail} _(refs: ${a.referencedRecordIds.map((id) => `\`${id}\``).join(', ')})_`,
            )
            .join('\n')
        : '_No validated cloud actions._',
    );
    if (snapshot.cloudProposal.openRisksAndQuestions.length > 0) {
      sections.push(
        '',
        '### Cloud-Flagged Risks & Questions',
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
    '## Source Revision Manifest',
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

export function formatHandoffManifestJson(snapshot: HandoffSnapshot): string {
  return JSON.stringify(
    {
      format: 'rebrief.handoff.manifest.v1',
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
}

/**
 * Compares a previously exported Rebrief JSON manifest against the current workspace state.
 */
export function compareManifestJsonWithWorkspace(params: {
  rawManifestJson: string;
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

  const snap = (parsed as { format?: unknown; snapshot?: HandoffSnapshot })?.snapshot;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as { format?: unknown }).format !== 'rebrief.handoff.manifest.v1' ||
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

  return {
    baselineSnapshotId: snap.id,
    baselineCreatedAt: snap.createdAt,
    changedSources,
    newSourcesCount,
    addedAcceptedStatements,
    removedOrSupersededStatements,
  };
}
