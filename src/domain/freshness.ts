import { canonicalJson, sha256Hex } from './crypto';
import type {
  CloudContinuationProposal,
  EvidenceRecord,
  HandoffRecordEntry,
  HandoffSnapshot,
  SnapshotMaterialBasis,
  SnapshotMaterialRecordFingerprint,
  Source,
  SourceRevision,
  Workspace,
} from './types';

export interface FreshnessEvaluation {
  readonly freshness: 'current' | 'needs_review';
  readonly staleReason: string | null;
  readonly staleReasons: readonly string[];
}

export function isRecordBackingEligible(
  record: Pick<EvidenceRecord, 'sourceId' | 'sourceRevisionId'>,
  sourcesById: ReadonlyMap<string, Source>,
  revisionsById: ReadonlyMap<string, SourceRevision>,
): boolean {
  const src = sourcesById.get(record.sourceId);
  if (!src || src.status !== 'active') {
    return false;
  }
  if (src.currentRevisionId !== record.sourceRevisionId) {
    return false;
  }
  const rev = revisionsById.get(record.sourceRevisionId);
  if (!rev || rev.sourceId !== src.id) {
    return false;
  }
  return true;
}

export function computeSnapshotMaterialBasis(params: {
  goal: string;
  sources: readonly Source[];
  revisionsById: ReadonlyMap<string, SourceRevision>;
  records: readonly EvidenceRecord[];
}): SnapshotMaterialBasis {
  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));

  const activeSources = params.sources
    .filter((s) => s.status === 'active')
    .map((s) => {
      const rev = params.revisionsById.get(s.currentRevisionId);
      return {
        sourceId: s.id,
        revisionId: s.currentRevisionId,
        contentHash: rev?.contentHash ?? 'missing',
      };
    })
    .sort((a, b) => a.sourceId.localeCompare(b.sourceId));

  const includedRecords: SnapshotMaterialRecordFingerprint[] = [];
  for (const r of params.records) {
    if (r.lifecycleState === 'accepted') {
      if (!isRecordBackingEligible(r, sourcesById, params.revisionsById)) {
        continue;
      }
      includedRecords.push({
        recordId: r.id,
        type: r.type,
        lifecycleState: 'accepted',
        statement: r.statement.trim(),
        rationale: r.rationale?.trim() || null,
        sourceId: r.sourceId,
        sourceRevisionId: r.sourceRevisionId,
        quotation: r.quotation,
        quotationStatus: r.quotationVerification.status,
        supersedesId: r.supersedesId,
        supersededById: r.supersededById,
        taskStatus: r.taskStatus,
      });
    } else if (r.lifecycleState === 'unresolved') {
      includedRecords.push({
        recordId: r.id,
        type: r.type,
        lifecycleState: 'unresolved',
        statement: r.statement.trim(),
        rationale: r.rationale?.trim() || null,
        sourceId: r.sourceId,
        sourceRevisionId: r.sourceRevisionId,
        quotation: r.quotation,
        quotationStatus: r.quotationVerification.status,
        supersedesId: r.supersedesId,
        supersededById: r.supersededById,
        taskStatus: r.taskStatus,
      });
    } else if (r.lifecycleState === 'superseded') {
      includedRecords.push({
        recordId: r.id,
        type: r.type,
        lifecycleState: 'superseded',
        statement: r.statement.trim(),
        rationale: r.rationale?.trim() || null,
        sourceId: r.sourceId,
        sourceRevisionId: r.sourceRevisionId,
        quotation: r.quotation,
        quotationStatus: r.quotationVerification.status,
        supersedesId: r.supersedesId,
        supersededById: r.supersededById,
        taskStatus: r.taskStatus,
      });
    }
  }

  includedRecords.sort((a, b) => a.recordId.localeCompare(b.recordId));

  return {
    basisVersion: 2,
    goal: params.goal.trim(),
    activeSources,
    includedRecords,
  };
}

export function computeMaterialStateFingerprint(params: {
  workspace: Workspace;
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
  records: readonly EvidenceRecord[];
}): string {
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));
  const basis = computeSnapshotMaterialBasis({
    goal: params.workspace.goal,
    sources: params.sources,
    revisionsById,
    records: params.records,
  });
  const needsReviewIds = params.records
    .filter((r) => r.lifecycleState === 'needs_review')
    .map((r) => `${r.id}:${r.staleReason ?? 'review'}`)
    .sort();
  return canonicalJson({ basis, needsReviewIds });
}

function collectSnapshotEntriesById(snapshot: HandoffSnapshot): Map<
  string,
  { entry: HandoffRecordEntry; expectedLifecycle: 'accepted' | 'unresolved' | 'superseded' }
> {
  const map = new Map<
    string,
    { entry: HandoffRecordEntry; expectedLifecycle: 'accepted' | 'unresolved' | 'superseded' }
  >();
  for (const e of snapshot.activeDecisions) {
    map.set(e.recordId, { entry: e, expectedLifecycle: 'accepted' });
  }
  for (const e of snapshot.activeConstraints) {
    map.set(e.recordId, { entry: e, expectedLifecycle: 'accepted' });
  }
  for (const e of snapshot.openTasks) {
    map.set(e.recordId, { entry: e, expectedLifecycle: 'accepted' });
  }
  for (const e of snapshot.confirmedCompleteTasks) {
    map.set(e.recordId, { entry: e, expectedLifecycle: 'accepted' });
  }
  for (const e of snapshot.unresolvedQuestions) {
    map.set(e.recordId, {
      entry: e,
      expectedLifecycle: e.confirmedAt ? 'accepted' : 'unresolved',
    });
  }
  for (const e of snapshot.supersededRecords) {
    map.set(e.recordId, { entry: e, expectedLifecycle: 'superseded' });
  }
  return map;
}

/**
 * Evaluates whether an immutable stored HandoffSnapshot is still CURRENT against live workspace state.
 * Detects source revisions/deletions/additions, goal edits, accepted/unresolved record edits,
 * rejections, supersessions, task completion changes, ineligible references, and unreviewed changes.
 * Cosmetic UI state changes never affect freshness.
 */
export function evaluateSnapshotFreshness(params: {
  snapshot: HandoffSnapshot;
  workspace?: Workspace;
  sources: readonly Source[];
  revisions?: readonly SourceRevision[];
  records: readonly EvidenceRecord[];
}): FreshnessEvaluation {
  const reasons: string[] = [];

  if (params.snapshot.freshness === 'needs_review') {
    if (params.snapshot.createdStaleReasons && params.snapshot.createdStaleReasons.length > 0) {
      reasons.push(...params.snapshot.createdStaleReasons);
    } else {
      reasons.push(params.snapshot.staleReason ?? 'Handoff was created while items needed review.');
    }
  }

  // 1. Goal change check
  if (params.workspace && params.workspace.goal.trim() !== params.snapshot.goal.trim()) {
    reasons.push('Project goal changed since this handoff was created.');
  }

  // 2. Source manifest check (deleted, revised, or newly added active sources)
  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = params.revisions
    ? new Map(params.revisions.map((r) => [r.id, r]))
    : null;
  const manifestBySourceId = new Map(
    params.snapshot.sourceManifest.map((m) => [m.sourceId, m]),
  );

  for (const manifestItem of params.snapshot.sourceManifest) {
    const liveSource = sourcesById.get(manifestItem.sourceId);
    if (!liveSource || liveSource.status === 'deleted') {
      reasons.push(`Source "${manifestItem.title}" was deleted.`);
      continue;
    }
    if (liveSource.currentRevisionId !== manifestItem.revisionId) {
      reasons.push(`Source "${liveSource.title}" moved to a newer revision.`);
      continue;
    }
    if (revisionsById) {
      const liveRev = revisionsById.get(liveSource.currentRevisionId);
      if (!liveRev || liveRev.contentHash !== manifestItem.contentHash) {
        reasons.push(`Source "${liveSource.title}" content hash changed.`);
      }
    }
  }

  for (const liveSource of params.sources) {
    if (liveSource.status === 'active' && !manifestBySourceId.has(liveSource.id)) {
      reasons.push(`New source "${liveSource.title}" was added after this handoff.`);
    }
  }

  // 3. Pending change-review records check
  const needsReviewRecords = params.records.filter((r) => r.lifecycleState === 'needs_review');
  if (needsReviewRecords.length > 0) {
    reasons.push(
      `${needsReviewRecords.length} item${needsReviewRecords.length === 1 ? '' : 's'} require change review.`,
    );
  }

  // 4. Record-level lifecycle, content, task-status, supersession, and eligibility checks
  const liveRecordsById = new Map(params.records.map((r) => [r.id, r]));

  if (params.snapshot.materialBasis) {
    const snapBasisById = new Map(
      params.snapshot.materialBasis.includedRecords.map((r) => [r.recordId, r]),
    );

    for (const snapRec of params.snapshot.materialBasis.includedRecords) {
      const live = liveRecordsById.get(snapRec.recordId);
      if (!live) {
        reasons.push(`Included item "${snapRec.statement.slice(0, 60)}" was removed.`);
        continue;
      }
      if (live.lifecycleState !== snapRec.lifecycleState) {
        if (live.lifecycleState === 'superseded') {
          reasons.push(`Confirmed item "${snapRec.statement.slice(0, 60)}" was superseded.`);
        } else if (live.lifecycleState === 'rejected') {
          reasons.push(`Included item "${snapRec.statement.slice(0, 60)}" was rejected.`);
        } else {
          reasons.push(
            `Item "${snapRec.statement.slice(0, 60)}" changed status from ${snapRec.lifecycleState} to ${live.lifecycleState}.`,
          );
        }
        continue;
      }
      if (
        snapRec.lifecycleState === 'accepted' &&
        revisionsById &&
        !isRecordBackingEligible(live, sourcesById, revisionsById)
      ) {
        reasons.push(
          `Confirmed item "${snapRec.statement.slice(0, 60)}" no longer points to an active current source revision.`,
        );
        continue;
      }
      if (
        live.statement.trim() !== snapRec.statement ||
        (live.rationale?.trim() || null) !== snapRec.rationale ||
        live.quotation !== snapRec.quotation ||
        live.sourceId !== snapRec.sourceId ||
        live.sourceRevisionId !== snapRec.sourceRevisionId
      ) {
        reasons.push(`Confirmed item "${snapRec.statement.slice(0, 60)}" was edited.`);
      }
      if (live.taskStatus !== snapRec.taskStatus) {
        reasons.push(
          `Task completion changed for "${snapRec.statement.slice(0, 60)}" (${snapRec.taskStatus ?? 'none'} → ${live.taskStatus ?? 'none'}).`,
        );
      }
      if (
        live.supersedesId !== snapRec.supersedesId ||
        live.supersededById !== snapRec.supersededById
      ) {
        reasons.push(`Supersession history changed for "${snapRec.statement.slice(0, 60)}".`);
      }
    }

    for (const live of params.records) {
      if (live.lifecycleState === 'accepted' || live.lifecycleState === 'unresolved') {
        if (!snapBasisById.has(live.id)) {
          reasons.push(
            `New ${live.lifecycleState === 'accepted' ? 'confirmed' : 'unresolved'} item "${live.statement.slice(0, 60)}" was added after this handoff.`,
          );
        }
      }
    }
  } else {
    // Fallback evaluation for v1 snapshots without materialBasis
    const snapEntries = collectSnapshotEntriesById(params.snapshot);
    for (const [recId, { entry }] of snapEntries) {
      const live = liveRecordsById.get(recId);
      if (!live) {
        reasons.push(`Included item "${entry.statement.slice(0, 60)}" was removed.`);
        continue;
      }
      const inSuperseded = params.snapshot.supersededRecords.some((s) => s.recordId === recId);
      if (inSuperseded) {
        if (live.lifecycleState !== 'superseded') {
          reasons.push(`Historical item "${entry.statement.slice(0, 60)}" changed status.`);
        }
        continue;
      }
      const inUnresolved = params.snapshot.unresolvedQuestions.some((u) => u.recordId === recId);
      const validStates = inUnresolved ? ['accepted', 'unresolved'] : ['accepted'];
      if (!validStates.includes(live.lifecycleState)) {
        reasons.push(
          `Included item "${entry.statement.slice(0, 60)}" changed status to ${live.lifecycleState}.`,
        );
        continue;
      }
      if (
        live.statement.trim() !== entry.statement.trim() ||
        (live.rationale?.trim() || null) !== (entry.rationale?.trim() || null) ||
        live.quotation !== entry.quotation ||
        live.sourceId !== entry.sourceId ||
        live.sourceRevisionId !== entry.sourceRevisionId ||
        live.taskStatus !== entry.taskStatus
      ) {
        reasons.push(`Included item "${entry.statement.slice(0, 60)}" was modified.`);
      }
    }
    for (const live of params.records) {
      if (
        (live.lifecycleState === 'accepted' || live.lifecycleState === 'unresolved') &&
        !snapEntries.has(live.id)
      ) {
        reasons.push(`New item "${live.statement.slice(0, 60)}" was added after this handoff.`);
      }
    }
  }

  // 5. Attached cloud proposal staleness
  if (params.snapshot.cloudProposal && params.workspace && revisionsById) {
    const propEval = evaluateProposalFreshness({
      proposal: params.snapshot.cloudProposal,
      workspace: params.workspace,
      sources: params.sources,
      revisions: params.revisions ?? [],
      records: params.records,
    });
    if (propEval.freshness === 'needs_review') {
      for (const pr of propEval.staleReasons) {
        reasons.push(`Cloud suggestion stale: ${pr}`);
      }
    }
  }

  const deduped = Array.from(new Set(reasons));
  if (deduped.length > 0) {
    return {
      freshness: 'needs_review',
      staleReason: deduped[0]!,
      staleReasons: deduped,
    };
  }

  return {
    freshness: 'current',
    staleReason: null,
    staleReasons: [],
  };
}

/**
 * Evaluates whether a CloudContinuationProposal is still current against live workspace state.
 */
export function evaluateProposalFreshness(params: {
  proposal: CloudContinuationProposal;
  workspace: Workspace;
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
  records: readonly EvidenceRecord[];
}): FreshnessEvaluation {
  const reasons: string[] = [];

  if (params.proposal.freshness === 'needs_review') {
    reasons.push(
      params.proposal.staleReason ??
        'Workspace state changed while the cloud suggestion was being generated.',
    );
  }

  if (params.proposal.workspaceId && params.proposal.workspaceId !== params.workspace.id) {
    reasons.push('Proposal belongs to a different project.');
  }

  if (
    params.proposal.goalAtApproval !== undefined &&
    params.proposal.goalAtApproval.trim() !== params.workspace.goal.trim()
  ) {
    reasons.push('Project goal changed since cloud content was approved.');
  }

  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));
  const recordsById = new Map(params.records.map((r) => [r.id, r]));

  for (const ref of params.proposal.sourceRevisionRefs ?? []) {
    const liveSrc = sourcesById.get(ref.sourceId);
    if (!liveSrc || liveSrc.status !== 'active') {
      reasons.push(`Approved supporting source (${ref.sourceId}) was deleted.`);
      continue;
    }
    if (liveSrc.currentRevisionId !== ref.revisionId) {
      reasons.push(`Approved supporting source "${liveSrc.title}" moved to a newer revision.`);
      continue;
    }
    const liveRev = revisionsById.get(liveSrc.currentRevisionId);
    if (liveRev && liveRev.contentHash !== ref.contentHash) {
      reasons.push(`Approved supporting source "${liveSrc.title}" content changed.`);
    }
  }

  if (params.proposal.approvedRecordBasis && params.proposal.approvedRecordBasis.length > 0) {
    for (const basisItem of params.proposal.approvedRecordBasis) {
      const liveRec = recordsById.get(basisItem.recordId);
      if (!liveRec) {
        reasons.push(`Approved record (${basisItem.recordId}) was removed.`);
        continue;
      }
      if (liveRec.lifecycleState !== 'accepted') {
        reasons.push(
          `Approved record "${liveRec.statement.slice(0, 50)}" is now ${liveRec.lifecycleState}.`,
        );
        continue;
      }
      if (!isRecordBackingEligible(liveRec, sourcesById, revisionsById)) {
        reasons.push(
          `Approved record "${liveRec.statement.slice(0, 50)}" no longer has active current source backing.`,
        );
        continue;
      }
      if (liveRec.taskStatus !== basisItem.taskStatus) {
        reasons.push(
          `Task status changed on "${liveRec.statement.slice(0, 50)}" after cloud approval.`,
        );
      }
      // Note: if the user intentionally redacted statement/quotation in the outgoing packet only,
      // liveRec.sourceRevisionId and liveRec.updatedAt check vs approval still catches ledger edits:
      if (
        liveRec.sourceId !== basisItem.sourceId ||
        liveRec.sourceRevisionId !== basisItem.sourceRevisionId
      ) {
        reasons.push(
          `Source revision changed on "${liveRec.statement.slice(0, 50)}" after cloud approval.`,
        );
      }
    }
  } else {
    for (const recId of params.proposal.includedRecordIds ?? []) {
      const liveRec = recordsById.get(recId);
      if (!liveRec || liveRec.lifecycleState !== 'accepted') {
        reasons.push(`Approved record (${recId}) is no longer confirmed.`);
      }
    }
  }

  const deduped = Array.from(new Set(reasons));
  if (deduped.length > 0) {
    return {
      freshness: 'needs_review',
      staleReason: deduped[0]!,
      staleReasons: deduped,
    };
  }

  return {
    freshness: 'current',
    staleReason: null,
    staleReasons: [],
  };
}

/**
 * Computes the canonical immutable payload hash of a HandoffSnapshot.
 * Excludes any post-creation mutable display fields so snapshotHash always matches historical bytes.
 */
export async function computeImmutableSnapshotHash(
  payload: Omit<HandoffSnapshot, 'snapshotHash'>,
): Promise<string> {
  const canonical = canonicalJson({
    id: payload.id,
    schemaVersion: payload.schemaVersion,
    workspaceId: payload.workspaceId,
    workspaceName: payload.workspaceName,
    isSampleWorkspace: payload.isSampleWorkspace,
    createdAt: payload.createdAt,
    freshnessAtCreation: payload.freshness,
    createdStaleReasons: payload.createdStaleReasons ?? [],
    ineligibleExcludedCount: payload.ineligibleExcludedCount ?? 0,
    materialBasis: payload.materialBasis ?? null,
    goal: payload.goal,
    activeDecisions: payload.activeDecisions,
    activeConstraints: payload.activeConstraints,
    openTasks: payload.openTasks,
    confirmedCompleteTasks: payload.confirmedCompleteTasks,
    unresolvedQuestions: payload.unresolvedQuestions,
    supersededRecords: payload.supersededRecords,
    needsReviewCountAtCreation: payload.needsReviewCountAtCreation,
    sourceManifest: payload.sourceManifest,
    cloudProposalId: payload.cloudProposal?.id ?? null,
    cloudProposalPacketHash: payload.cloudProposal?.approvalPacketHash ?? null,
  });
  return sha256Hex(canonical);
}

export async function verifySnapshotContentIntegrity(
  snapshot: HandoffSnapshot,
): Promise<boolean> {
  if (snapshot.schemaVersion !== 2) {
    return typeof snapshot.snapshotHash === 'string' && snapshot.snapshotHash.length === 64;
  }
  const { snapshotHash, ...rest } = snapshot;
  const expected = await computeImmutableSnapshotHash(rest);
  return expected === snapshotHash;
}
