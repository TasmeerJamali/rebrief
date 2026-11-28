import { canonicalJson, sha256Hex } from './crypto';
import type {
  ApprovalLedgerBasis,
  CloudContinuationProposal,
  EvidenceRecord,
  HandoffRecordEntry,
  HandoffSnapshot,
  LedgerRecordFingerprint,
  SnapshotMaterialBasis,
  SnapshotMaterialRecordFingerprint,
  Source,
  SourceRevision,
  Workspace,
} from './types';

/**
 * Freshness rules.
 *
 * A stored handoff or cloud suggestion is never edited after creation. Whether it is still
 * current is evaluated here, every time, against the live ledger. Each one carries a
 * deterministic, versioned description of the material inputs it was built from: the goal,
 * the included records with their lifecycle, wording, evidence and completion state,
 * supersession links, and the source revisions in play. Any difference makes it stale, and the
 * difference is reported in plain language. Cosmetic changes (renaming a project, selecting an
 * item, linking two items for comparison) are not part of the basis and never invalidate it.
 */

export interface FreshnessEvaluation {
  readonly freshness: 'current' | 'needs_review';
  readonly staleReason: string | null;
  readonly staleReasons: readonly string[];
}

function finish(reasons: string[]): FreshnessEvaluation {
  const deduped = Array.from(new Set(reasons));
  if (deduped.length > 0) {
    return { freshness: 'needs_review', staleReason: deduped[0]!, staleReasons: deduped };
  }
  return { freshness: 'current', staleReason: null, staleReasons: [] };
}

function quoteLabel(statement: string): string {
  const trimmed = statement.trim();
  return trimmed.length <= 64 ? `"${trimmed}"` : `"${trimmed.slice(0, 63)}..."`;
}

/** True when the record cites an active source at that source's current revision. */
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

function toSnapshotFingerprint(
  r: EvidenceRecord,
  lifecycleState: 'accepted' | 'unresolved' | 'superseded',
): SnapshotMaterialRecordFingerprint {
  return {
    recordId: r.id,
    type: r.type,
    lifecycleState,
    statement: r.statement.trim(),
    rationale: r.rationale?.trim() || null,
    sourceId: r.sourceId,
    sourceRevisionId: r.sourceRevisionId,
    quotation: r.quotation,
    quotationStatus: r.quotationVerification.status,
    supersedesId: r.supersedesId,
    supersededById: r.supersededById,
    taskStatus: r.taskStatus,
  };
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
    .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));

  const includedRecords: SnapshotMaterialRecordFingerprint[] = [];
  for (const r of params.records) {
    if (r.lifecycleState === 'accepted' || r.lifecycleState === 'unresolved') {
      // Items whose evidence is deleted or outdated are not part of a handoff.
      if (!isRecordBackingEligible(r, sourcesById, params.revisionsById)) {
        continue;
      }
      includedRecords.push(toSnapshotFingerprint(r, r.lifecycleState));
    } else if (r.lifecycleState === 'superseded') {
      includedRecords.push(toSnapshotFingerprint(r, 'superseded'));
    }
  }

  includedRecords.sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0));

  return {
    basisVersion: 2,
    goal: params.goal.trim(),
    activeSources,
    includedRecords,
  };
}

/**
 * A single string that changes whenever anything material in a project changes. Used to detect
 * that the ledger moved while a cloud request was in flight.
 */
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

function toLedgerFingerprint(
  r: EvidenceRecord,
  revisionsById: ReadonlyMap<string, SourceRevision>,
): LedgerRecordFingerprint {
  return {
    recordId: r.id,
    type: r.type,
    statement: r.statement.trim(),
    rationale: r.rationale?.trim() || null,
    quotation: r.quotation,
    sourceId: r.sourceId,
    sourceRevisionId: r.sourceRevisionId,
    sourceRevisionHash: revisionsById.get(r.sourceRevisionId)?.contentHash ?? 'missing',
    taskStatus: r.taskStatus,
    supersedesId: r.supersedesId,
  };
}

/**
 * Describes the live ledger state behind a set of records at approval time. This is recorded
 * from the ledger itself, so it is unaffected by any redaction the user applies to the text
 * that is actually sent.
 */
export function computeApprovalLedgerBasis(params: {
  workspaceGoal: string;
  recordIds: readonly string[];
  records: readonly EvidenceRecord[];
  revisionsById: ReadonlyMap<string, SourceRevision>;
}): ApprovalLedgerBasis {
  const byId = new Map(params.records.map((r) => [r.id, r]));
  const fingerprints: LedgerRecordFingerprint[] = [];
  for (const id of params.recordIds) {
    const rec = byId.get(id);
    if (rec) {
      fingerprints.push(toLedgerFingerprint(rec, params.revisionsById));
    }
  }
  fingerprints.sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0));
  return {
    basisVersion: 1,
    workspaceGoal: params.workspaceGoal.trim(),
    records: fingerprints,
  };
}

/**
 * Compares an approval's ledger basis with the live ledger and returns every material
 * difference in plain language. An empty list means nothing material changed.
 */
export function describeLedgerBasisDrift(params: {
  basis: ApprovalLedgerBasis;
  workspace: Workspace;
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
  records: readonly EvidenceRecord[];
}): string[] {
  const reasons: string[] = [];
  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));
  const recordsById = new Map(params.records.map((r) => [r.id, r]));

  if (params.workspace.goal.trim() !== params.basis.workspaceGoal) {
    reasons.push('The project goal changed.');
  }

  for (const base of params.basis.records) {
    const live = recordsById.get(base.recordId);
    const label = quoteLabel(base.statement);
    if (!live) {
      reasons.push(`${label} was removed.`);
      continue;
    }
    if (live.lifecycleState !== 'accepted') {
      reasons.push(
        live.lifecycleState === 'superseded'
          ? `${label} was superseded.`
          : live.lifecycleState === 'rejected'
            ? `${label} was rejected.`
            : live.lifecycleState === 'needs_review'
              ? live.staleReason === 'source_deleted'
                ? `${label} needs review because its source was deleted.`
                : `${label} needs review because its source was replaced.`
              : `${label} is no longer confirmed.`,
      );
      continue;
    }
    if (!isRecordBackingEligible(live, sourcesById, revisionsById)) {
      reasons.push(`${label} no longer cites an active, current source revision.`);
      continue;
    }
    const liveHash = revisionsById.get(live.sourceRevisionId)?.contentHash ?? 'missing';
    if (
      live.sourceId !== base.sourceId ||
      live.sourceRevisionId !== base.sourceRevisionId ||
      liveHash !== base.sourceRevisionHash
    ) {
      reasons.push(`The source revision behind ${label} changed.`);
      continue;
    }
    if (
      live.type !== base.type ||
      live.statement.trim() !== base.statement ||
      (live.rationale?.trim() || null) !== base.rationale ||
      live.quotation !== base.quotation
    ) {
      reasons.push(`${label} was edited.`);
    }
    if (live.taskStatus !== base.taskStatus) {
      reasons.push(`The completion state of ${label} changed.`);
    }
    if (live.supersedesId !== base.supersedesId) {
      reasons.push(`The replacement history of ${label} changed.`);
    }
  }

  return reasons;
}

function collectSnapshotEntriesById(snapshot: HandoffSnapshot): Map<
  string,
  { entry: HandoffRecordEntry; group: 'current' | 'unresolved' | 'superseded' }
> {
  const map = new Map<
    string,
    { entry: HandoffRecordEntry; group: 'current' | 'unresolved' | 'superseded' }
  >();
  for (const e of [
    ...snapshot.activeDecisions,
    ...snapshot.activeConstraints,
    ...snapshot.openTasks,
    ...snapshot.confirmedCompleteTasks,
  ]) {
    map.set(e.recordId, { entry: e, group: 'current' });
  }
  for (const e of snapshot.unresolvedQuestions) {
    map.set(e.recordId, { entry: e, group: 'unresolved' });
  }
  for (const e of snapshot.supersededRecords) {
    map.set(e.recordId, { entry: e, group: 'superseded' });
  }
  return map;
}

/**
 * Decides whether a stored handoff snapshot still matches the live project.
 *
 * Detects: goal edits; sources replaced, deleted or added; items pending change review;
 * included items edited, rejected, superseded, re-evidenced or removed; task completion
 * changes; newly confirmed or newly unresolved items; and a stale attached cloud suggestion.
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
      reasons.push(
        params.snapshot.staleReason ?? 'This handoff was created while items still needed review.',
      );
    }
  }

  // 1. Goal
  if (params.workspace && params.workspace.goal.trim() !== params.snapshot.goal.trim()) {
    reasons.push('The project goal changed.');
  }

  // 2. Sources: replaced, deleted, or added since the snapshot
  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = params.revisions ? new Map(params.revisions.map((r) => [r.id, r])) : null;
  const manifestBySourceId = new Map(params.snapshot.sourceManifest.map((m) => [m.sourceId, m]));

  for (const manifestItem of params.snapshot.sourceManifest) {
    const liveSource = sourcesById.get(manifestItem.sourceId);
    if (!liveSource || liveSource.status === 'deleted') {
      reasons.push(`Source "${manifestItem.title}" was deleted.`);
      continue;
    }
    if (liveSource.currentRevisionId !== manifestItem.revisionId) {
      const liveRev = revisionsById?.get(liveSource.currentRevisionId);
      reasons.push(
        liveRev
          ? `Source "${manifestItem.title}" was replaced (revision ${manifestItem.revisionNumber} to ${liveRev.revisionNumber}).`
          : `Source "${manifestItem.title}" was replaced with a newer revision.`,
      );
      continue;
    }
    if (revisionsById) {
      const liveRev = revisionsById.get(liveSource.currentRevisionId);
      if (!liveRev || liveRev.contentHash !== manifestItem.contentHash) {
        reasons.push(`The stored text of source "${manifestItem.title}" no longer matches.`);
      }
    }
  }

  for (const liveSource of params.sources) {
    if (liveSource.status === 'active' && !manifestBySourceId.has(liveSource.id)) {
      reasons.push(`Source "${liveSource.title}" was added after this handoff.`);
    }
  }

  // 3. Items waiting for change review that this handoff did not include. Included items are
  //    named individually below, so they are not counted again here.
  const includedIds = new Set(
    params.snapshot.materialBasis
      ? params.snapshot.materialBasis.includedRecords.map((r) => r.recordId)
      : [...collectSnapshotEntriesById(params.snapshot).keys()],
  );
  const otherNeedsReview = params.records.filter(
    (r) => r.lifecycleState === 'needs_review' && !includedIds.has(r.id),
  ).length;
  if (otherNeedsReview > 0) {
    reasons.push(
      `${otherNeedsReview} other item${otherNeedsReview === 1 ? ' is' : 's are'} waiting for change review.`,
    );
  }

  // 4. Included records
  const liveRecordsById = new Map(params.records.map((r) => [r.id, r]));

  if (params.snapshot.materialBasis) {
    const snapBasisById = new Map(
      params.snapshot.materialBasis.includedRecords.map((r) => [r.recordId, r]),
    );

    for (const snapRec of params.snapshot.materialBasis.includedRecords) {
      const live = liveRecordsById.get(snapRec.recordId);
      const label = quoteLabel(snapRec.statement);
      if (!live) {
        reasons.push(`${label} was removed.`);
        continue;
      }
      if (live.lifecycleState !== snapRec.lifecycleState) {
        if (live.lifecycleState === 'superseded') {
          reasons.push(`${label} was superseded.`);
        } else if (live.lifecycleState === 'rejected') {
          reasons.push(`${label} was rejected.`);
        } else if (live.lifecycleState === 'needs_review') {
          reasons.push(
            live.staleReason === 'source_deleted'
              ? `${label} needs review because its source was deleted.`
              : `${label} needs review because its source was replaced.`,
          );
        } else if (live.lifecycleState === 'accepted') {
          reasons.push(`${label} was confirmed after this handoff.`);
        } else {
          reasons.push(`${label} is no longer ${snapRec.lifecycleState === 'accepted' ? 'confirmed' : snapRec.lifecycleState}.`);
        }
        continue;
      }
      if (
        snapRec.lifecycleState !== 'superseded' &&
        revisionsById &&
        !isRecordBackingEligible(live, sourcesById, revisionsById)
      ) {
        reasons.push(`${label} no longer cites an active, current source revision.`);
        continue;
      }
      if (
        live.type !== snapRec.type ||
        live.statement.trim() !== snapRec.statement ||
        (live.rationale?.trim() || null) !== snapRec.rationale ||
        live.quotation !== snapRec.quotation ||
        live.sourceId !== snapRec.sourceId ||
        live.sourceRevisionId !== snapRec.sourceRevisionId
      ) {
        reasons.push(`${label} was edited.`);
      }
      if (live.taskStatus !== snapRec.taskStatus) {
        reasons.push(`The completion state of ${label} changed.`);
      }
      if (
        live.supersedesId !== snapRec.supersedesId ||
        live.supersededById !== snapRec.supersededById
      ) {
        reasons.push(`The replacement history of ${label} changed.`);
      }
    }

    for (const live of params.records) {
      if (snapBasisById.has(live.id)) continue;
      if (live.lifecycleState === 'accepted') {
        reasons.push(`${quoteLabel(live.statement)} was confirmed after this handoff.`);
      } else if (live.lifecycleState === 'unresolved') {
        reasons.push(`${quoteLabel(live.statement)} was added as an open item after this handoff.`);
      } else if (live.lifecycleState === 'superseded') {
        reasons.push(`${quoteLabel(live.statement)} was superseded after this handoff.`);
      }
    }
  } else {
    // Snapshots written by an earlier build carry no material basis; compare their entries.
    const snapEntries = collectSnapshotEntriesById(params.snapshot);
    for (const [recId, { entry, group }] of snapEntries) {
      const live = liveRecordsById.get(recId);
      const label = quoteLabel(entry.statement);
      if (!live) {
        reasons.push(`${label} was removed.`);
        continue;
      }
      if (group === 'superseded') {
        if (live.lifecycleState !== 'superseded') {
          reasons.push(`${label} changed state.`);
        }
        continue;
      }
      const validStates = group === 'unresolved' ? ['accepted', 'unresolved'] : ['accepted'];
      if (!validStates.includes(live.lifecycleState)) {
        reasons.push(
          live.lifecycleState === 'needs_review'
            ? `${label} needs review because its source changed or was deleted.`
            : `${label} is no longer confirmed.`,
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
        reasons.push(`${label} was edited.`);
      }
    }
    for (const live of params.records) {
      if (
        (live.lifecycleState === 'accepted' || live.lifecycleState === 'unresolved') &&
        !snapEntries.has(live.id)
      ) {
        reasons.push(`${quoteLabel(live.statement)} was added after this handoff.`);
      }
    }
  }

  // 5. Attached cloud suggestion
  if (params.snapshot.cloudProposal && params.workspace && revisionsById) {
    const propEval = evaluateProposalFreshness({
      proposal: params.snapshot.cloudProposal,
      workspace: params.workspace,
      sources: params.sources,
      revisions: params.revisions ?? [],
      records: params.records,
    });
    if (propEval.freshness === 'needs_review') {
      reasons.push('The attached cloud suggestions are out of date.');
    }
  }

  return finish(reasons);
}

/**
 * Decides whether a stored cloud suggestion still matches the ledger state it was approved from.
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
        'The project changed while these suggestions were being generated.',
    );
  }

  if (params.proposal.workspaceId !== params.workspace.id) {
    reasons.push('These suggestions belong to a different project.');
    return finish(reasons);
  }

  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const revisionsById = new Map(params.revisions.map((r) => [r.id, r]));
  const recordsById = new Map(params.records.map((r) => [r.id, r]));

  for (const ref of params.proposal.sourceRevisionRefs ?? []) {
    const liveSrc = sourcesById.get(ref.sourceId);
    if (!liveSrc || liveSrc.status !== 'active') {
      reasons.push('A source behind the approved content was deleted.');
      continue;
    }
    if (liveSrc.currentRevisionId !== ref.revisionId) {
      reasons.push(`Source "${liveSrc.title}" was replaced after the content was approved.`);
      continue;
    }
    const liveRev = revisionsById.get(liveSrc.currentRevisionId);
    if (liveRev && liveRev.contentHash !== ref.contentHash) {
      reasons.push(`The stored text of source "${liveSrc.title}" no longer matches.`);
    }
  }

  if (params.proposal.ledgerBasis) {
    reasons.push(
      ...describeLedgerBasisDrift({
        basis: params.proposal.ledgerBasis,
        workspace: params.workspace,
        sources: params.sources,
        revisions: params.revisions,
        records: params.records,
      }),
    );
  } else {
    // Suggestions stored by an earlier build: fall back to what they recorded.
    for (const basisItem of params.proposal.approvedRecordBasis ?? []) {
      const liveRec = recordsById.get(basisItem.recordId);
      if (!liveRec || liveRec.lifecycleState !== 'accepted') {
        reasons.push(`${quoteLabel(basisItem.statement)} is no longer confirmed.`);
        continue;
      }
      if (!isRecordBackingEligible(liveRec, sourcesById, revisionsById)) {
        reasons.push(`${quoteLabel(basisItem.statement)} no longer cites an active, current source revision.`);
        continue;
      }
      if (liveRec.taskStatus !== basisItem.taskStatus) {
        reasons.push(`The completion state of ${quoteLabel(basisItem.statement)} changed.`);
      }
      if (liveRec.sourceRevisionId !== basisItem.sourceRevisionId) {
        reasons.push(`The source revision behind ${quoteLabel(basisItem.statement)} changed.`);
      }
    }
    if (!params.proposal.approvedRecordBasis) {
      for (const recId of params.proposal.includedRecordIds ?? []) {
        const liveRec = recordsById.get(recId);
        if (!liveRec || liveRec.lifecycleState !== 'accepted') {
          reasons.push('An approved item is no longer confirmed.');
        }
      }
    }
  }

  return finish(reasons);
}

/**
 * Hash over the historical content of a snapshot. Display-time freshness is deliberately not
 * part of it, so the hash always describes the bytes that were actually saved.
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
    cloudProposal: payload.cloudProposal ?? null,
  });
  return sha256Hex(canonical);
}

export async function verifySnapshotContentIntegrity(
  snapshot: HandoffSnapshot,
): Promise<boolean> {
  if (snapshot.schemaVersion !== 3) {
    // Legacy snapshots were hashed with an older canonical form and cannot be re-derived here.
    return typeof snapshot.snapshotHash === 'string' && snapshot.snapshotHash.length === 64;
  }
  const { snapshotHash, ...rest } = snapshot;
  const expected = await computeImmutableSnapshotHash(rest);
  return expected === snapshotHash;
}
