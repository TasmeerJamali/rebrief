import { createStableId, deepFreeze, sha256Hex } from './crypto';
import { validateSourceImportInput } from './limits';
import { verifyQuotationAgainstSource } from './evidence';
import type {
  CloudContinuationProposal,
  EvidenceRecord,
  EvidenceRecordType,
  HandoffSnapshot,
  Source,
  SourceRevision,
  TaskCompletionState,
  Workspace,
} from './types';

export class EvidenceEligibilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvidenceEligibilityError';
  }
}

export interface WorkspaceStateBundle {
  readonly workspace: Workspace;
  readonly sources: readonly Source[];
  readonly revisions: readonly SourceRevision[];
  readonly records: readonly EvidenceRecord[];
  readonly snapshots: readonly HandoffSnapshot[];
  readonly cloudProposals: readonly CloudContinuationProposal[];
}

export function assertActiveCurrentSourceRevision(
  source: Source | undefined | null,
  revision: SourceRevision | undefined | null,
  expectedWorkspaceId?: string,
): asserts source is Source {
  if (!source) {
    throw new EvidenceEligibilityError(
      'Supporting source does not exist. Attach an active source revision or reject this item.',
    );
  }
  if (expectedWorkspaceId && source.workspaceId !== expectedWorkspaceId) {
    throw new EvidenceEligibilityError(
      'Supporting source belongs to a different project.',
    );
  }
  if (source.status !== 'active') {
    throw new EvidenceEligibilityError(
      `Source "${source.title}" was deleted. Deleted-source evidence cannot be confirmed as current; attach an active source passage or reject this item.`,
    );
  }
  if (!revision) {
    throw new EvidenceEligibilityError(
      `Missing supporting revision for source "${source.title}".`,
    );
  }
  if (revision.sourceId !== source.id) {
    throw new EvidenceEligibilityError(
      `Revision "${revision.id}" does not belong to source "${source.title}".`,
    );
  }
  if (source.currentRevisionId !== revision.id) {
    throw new EvidenceEligibilityError(
      `Revision #${revision.revisionNumber} of "${source.title}" is outdated. Review and confirm against current revision (${source.currentRevisionId}) instead.`,
    );
  }
}

export function createWorkspace(params: {
  name: string;
  goal: string;
  isSampleWorkspace?: boolean;
  sampleLabel?: string | null;
  nowIso?: string;
}): Workspace {
  const now = params.nowIso ?? new Date().toISOString();
  return {
    id: createStableId('ws'),
    name: params.name.trim() || 'Untitled Project',
    goal: params.goal.trim(),
    isSampleWorkspace: Boolean(params.isSampleWorkspace),
    sampleLabel: params.sampleLabel ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export function updateWorkspaceMetadata(params: {
  workspace: Workspace;
  name?: string;
  goal?: string;
  nowIso?: string;
}): Workspace {
  const now = params.nowIso ?? new Date().toISOString();
  const nextName =
    params.name !== undefined ? params.name.trim() || params.workspace.name : params.workspace.name;
  const nextGoal =
    params.goal !== undefined ? params.goal.trim() : params.workspace.goal;

  return {
    ...params.workspace,
    name: nextName,
    goal: nextGoal,
    updatedAt: now,
  };
}

export async function addSourceWithInitialRevision(params: {
  workspace: Workspace;
  existingSources: readonly Source[];
  title: string;
  author?: string | null;
  recordedDate?: string | null;
  origin: 'paste' | 'file' | 'sample';
  fileName?: string | null;
  content: string;
  nowIso?: string;
}): Promise<{ source: Source; revision: SourceRevision }> {
  const activeCount = params.existingSources.filter((s) => s.status === 'active').length;
  const validated = validateSourceImportInput({
    title: params.title,
    content: params.content,
    activeSourceCount: activeCount,
    isReplacement: false,
    fileName: params.fileName,
  });

  const now = params.nowIso ?? new Date().toISOString();
  const sourceId = createStableId('src');
  const revisionId = createStableId('rev');
  const author = params.author?.trim() ? params.author.trim() : null;
  const recordedDate = params.recordedDate?.trim() ? params.recordedDate.trim() : null;
  const contentHash = await sha256Hex(validated.normalizedContent);

  const revision: SourceRevision = deepFreeze({
    id: revisionId,
    sourceId,
    workspaceId: params.workspace.id,
    revisionNumber: 1,
    titleSnapshot: validated.normalizedTitle,
    authorSnapshot: author,
    recordedDateSnapshot: recordedDate,
    content: validated.normalizedContent,
    contentHash,
    charCount: validated.charCount,
    changeSummary: 'Initial import',
    createdAt: now,
  });

  const source: Source = {
    id: sourceId,
    workspaceId: params.workspace.id,
    title: validated.normalizedTitle,
    author,
    recordedDate,
    origin: params.origin,
    fileName: params.fileName ?? null,
    status: 'active',
    currentRevisionId: revisionId,
    revisionIds: [revisionId],
    createdAt: now,
    updatedAt: now,
  };

  return { source, revision };
}

/**
 * Replaces a source with a new immutable SourceRevision.
 * Conservatively marks dependent records as needs_review.
 * Historical snapshots remain immutable so their content hashes stay coherent;
 * evaluateSnapshotFreshness and evaluateProposalFreshness compute live staleness.
 */
export async function replaceSourceWithNewRevision(params: {
  state: WorkspaceStateBundle;
  sourceId: string;
  title?: string;
  author?: string | null;
  recordedDate?: string | null;
  fileName?: string | null;
  content: string;
  changeSummary?: string | null;
  nowIso?: string;
}): Promise<{
  nextState: WorkspaceStateBundle;
  newRevision: SourceRevision;
  invalidatedRecordIds: string[];
  invalidatedSnapshotIds: string[];
}> {
  const existingSource = params.state.sources.find((s) => s.id === params.sourceId);
  if (!existingSource || existingSource.status === 'deleted') {
    throw new Error(`Cannot replace missing or deleted source "${params.sourceId}".`);
  }

  const activeCount = params.state.sources.filter((s) => s.status === 'active').length;
  const nextTitle = params.title !== undefined ? params.title : existingSource.title;
  const validated = validateSourceImportInput({
    title: nextTitle,
    content: params.content,
    activeSourceCount: activeCount,
    isReplacement: true,
    fileName: params.fileName,
  });

  const now = params.nowIso ?? new Date().toISOString();
  const prevRevisions = params.state.revisions.filter(
    (r) => r.sourceId === existingSource.id,
  );
  const nextRevNumber =
    prevRevisions.reduce((max, r) => Math.max(max, r.revisionNumber), 0) + 1;
  const revisionId = createStableId('rev');
  const contentHash = await sha256Hex(validated.normalizedContent);

  const author =
    params.author !== undefined
      ? params.author?.trim() || null
      : existingSource.author;
  const recordedDate =
    params.recordedDate !== undefined
      ? params.recordedDate?.trim() || null
      : existingSource.recordedDate;

  const newRevision: SourceRevision = deepFreeze({
    id: revisionId,
    sourceId: existingSource.id,
    workspaceId: existingSource.workspaceId,
    revisionNumber: nextRevNumber,
    titleSnapshot: validated.normalizedTitle,
    authorSnapshot: author,
    recordedDateSnapshot: recordedDate,
    content: validated.normalizedContent,
    contentHash,
    charCount: validated.charCount,
    changeSummary: params.changeSummary?.trim() || `Replaced with revision #${nextRevNumber}`,
    createdAt: now,
  });

  const updatedSource: Source = {
    ...existingSource,
    title: validated.normalizedTitle,
    author,
    recordedDate,
    fileName: params.fileName !== undefined ? params.fileName : existingSource.fileName,
    currentRevisionId: revisionId,
    revisionIds: [...existingSource.revisionIds, revisionId],
    updatedAt: now,
  };

  const invalidatedRecordIds: string[] = [];
  const updatedRecords = params.state.records.map((rec) => {
    if (rec.sourceId !== existingSource.id) {
      return rec;
    }
    if (rec.lifecycleState === 'rejected' || rec.lifecycleState === 'superseded') {
      return rec;
    }
    invalidatedRecordIds.push(rec.id);
    return {
      ...rec,
      priorLifecycleState:
        rec.lifecycleState === 'needs_review' ? rec.priorLifecycleState : rec.lifecycleState,
      lifecycleState: 'needs_review' as const,
      staleReason: 'source_replaced' as const,
      updatedAt: now,
    };
  });

  const invalidatedSnapshotIds = params.state.snapshots
    .filter((snap) =>
      snap.sourceManifest.some(
        (entry) => entry.sourceId === existingSource.id && entry.revisionId !== revisionId,
      ),
    )
    .map((snap) => snap.id);

  // Snapshots remain deep-frozen historical records; live staleness is evaluated via evaluateSnapshotFreshness
  const nextState: WorkspaceStateBundle = {
    workspace: { ...params.state.workspace, updatedAt: now },
    sources: params.state.sources.map((s) =>
      s.id === existingSource.id ? updatedSource : s,
    ),
    revisions: [...params.state.revisions, newRevision],
    records: updatedRecords,
    snapshots: params.state.snapshots,
    cloudProposals: params.state.cloudProposals,
  };

  return {
    nextState,
    newRevision,
    invalidatedRecordIds,
    invalidatedSnapshotIds,
  };
}

/**
 * Deletes a source logically while preserving immutable revision history for auditability,
 * and conservatively marks dependent records as needs_review (staleReason: 'source_deleted').
 * Historical snapshots remain immutable; evaluateSnapshotFreshness reports their stale state.
 */
export function deleteSourceConservatively(params: {
  state: WorkspaceStateBundle;
  sourceId: string;
  nowIso?: string;
}): WorkspaceStateBundle {
  const target = params.state.sources.find((s) => s.id === params.sourceId);
  if (!target || target.status === 'deleted') {
    return params.state;
  }
  const now = params.nowIso ?? new Date().toISOString();

  return {
    workspace: { ...params.state.workspace, updatedAt: now },
    sources: params.state.sources.map((s) =>
      s.id === target.id ? { ...s, status: 'deleted', updatedAt: now } : s,
    ),
    revisions: params.state.revisions,
    records: params.state.records.map((rec) => {
      if (rec.sourceId !== target.id) {
        return rec;
      }
      if (rec.lifecycleState === 'rejected' || rec.lifecycleState === 'superseded') {
        return rec;
      }
      return {
        ...rec,
        priorLifecycleState:
          rec.lifecycleState === 'needs_review' ? rec.priorLifecycleState : rec.lifecycleState,
        lifecycleState: 'needs_review',
        staleReason: 'source_deleted',
        updatedAt: now,
      };
    }),
    snapshots: params.state.snapshots,
    cloudProposals: params.state.cloudProposals,
  };
}

export function createManualRecord(params: {
  workspaceId: string;
  type: EvidenceRecordType;
  statement: string;
  rationale?: string | null;
  source: Source;
  revision: SourceRevision;
  quotation: string;
  taskStatus?: TaskCompletionState;
  acceptImmediatelyByActor?: string | null;
  nowIso?: string;
}): EvidenceRecord {
  assertActiveCurrentSourceRevision(params.source, params.revision, params.workspaceId);

  const now = params.nowIso ?? new Date().toISOString();
  const cleanStatement = params.statement.trim();
  if (!cleanStatement) {
    throw new Error('Record statement cannot be empty.');
  }
  const cleanQuote = params.quotation.trim();
  const verification = verifyQuotationAgainstSource(params.revision.content, cleanQuote);
  const actor = params.acceptImmediatelyByActor?.trim() || null;

  const initialTaskStatus: TaskCompletionState | null =
    params.type === 'task' ? (params.taskStatus ?? 'open') : null;

  return {
    id: createStableId('rec'),
    workspaceId: params.workspaceId,
    type: params.type,
    statement: cleanStatement,
    rationale: params.rationale?.trim() || null,
    sourceId: params.source.id,
    sourceRevisionId: params.revision.id,
    quotation: cleanQuote,
    quotationVerification: verification,
    lifecycleState: actor ? 'accepted' : 'proposed',
    priorLifecycleState: null,
    staleReason: null,
    supersedesId: null,
    supersededById: null,
    conflictWithIds: [],
    taskStatus: initialTaskStatus,
    taskConfirmation:
      params.type === 'task' && initialTaskStatus === 'user_confirmed_complete' && actor
        ? { actorLabel: actor, confirmedAt: now, note: 'Confirmed during manual entry' }
        : null,
    userConfirmation: actor
      ? { actorLabel: actor, confirmedAt: now, action: 'accepted' }
      : null,
    origin: 'manual',
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Confirms (accepts) an EvidenceRecord.
 * Enforces active supporting source + current revision eligibility so deleted-source or
 * outdated-revision items can NEVER return to 'accepted' unless explicitly rebound to an
 * active source's current revision with supporting text.
 */
export function acceptEvidenceRecord(params: {
  record: EvidenceRecord;
  actorLabel: string;
  editedStatement?: string;
  editedRationale?: string | null;
  editedQuotation?: string;
  sourceForValidation?: Source;
  revisionForValidation: SourceRevision;
  nowIso?: string;
}): EvidenceRecord {
  if (params.record.staleReason === 'source_deleted' && !params.sourceForValidation) {
    throw new EvidenceEligibilityError(
      'Cannot confirm a record whose supporting source was deleted without attaching an active source.',
    );
  }

  const targetSource = params.sourceForValidation;
  if (targetSource) {
    assertActiveCurrentSourceRevision(
      targetSource,
      params.revisionForValidation,
      params.record.workspaceId,
    );
  } else if (params.revisionForValidation.workspaceId !== params.record.workspaceId) {
    throw new EvidenceEligibilityError(
      'Supporting revision belongs to a different project.',
    );
  }

  const nextSourceId = targetSource ? targetSource.id : params.record.sourceId;
  if (params.revisionForValidation.sourceId !== nextSourceId) {
    throw new EvidenceEligibilityError(
      'Supporting revision does not match the selected source.',
    );
  }

  const reboundToDifferentSource = nextSourceId !== params.record.sourceId;
  if (reboundToDifferentSource) {
    const reboundQuote = params.editedQuotation?.trim() ?? '';
    if (!reboundQuote) {
      throw new EvidenceEligibilityError(
        'Provide a supporting quotation from the replacement active source before confirming.',
      );
    }
  }

  const now = params.nowIso ?? new Date().toISOString();
  const actor = params.actorLabel.trim() || 'Project Owner';
  const nextStatement =
    params.editedStatement !== undefined
      ? params.editedStatement.trim()
      : params.record.statement;
  if (!nextStatement) {
    throw new Error('Confirmed statement cannot be empty.');
  }
  const nextRationale =
    params.editedRationale !== undefined
      ? params.editedRationale?.trim() || null
      : params.record.rationale;
  const nextQuotation =
    params.editedQuotation !== undefined
      ? params.editedQuotation.trim()
      : params.record.quotation;

  const wasEdited =
    nextStatement !== params.record.statement ||
    nextRationale !== params.record.rationale ||
    nextQuotation !== params.record.quotation;

  const verification = verifyQuotationAgainstSource(
    params.revisionForValidation.content,
    nextQuotation,
  );

  if (reboundToDifferentSource && verification.status === 'unverified') {
    throw new EvidenceEligibilityError(
      'Replacement quotation was not found in the selected active source. Select an exact passage from the active source or reject this item.',
    );
  }

  return {
    ...params.record,
    statement: nextStatement,
    rationale: nextRationale,
    quotation: nextQuotation,
    sourceId: nextSourceId,
    sourceRevisionId: params.revisionForValidation.id,
    quotationVerification: verification,
    lifecycleState: 'accepted',
    priorLifecycleState: null,
    staleReason: null,
    userConfirmation: {
      actorLabel: actor,
      confirmedAt: now,
      action: reboundToDifferentSource
        ? 'rebound_and_accepted'
        : params.record.lifecycleState === 'needs_review' && !wasEdited
          ? 'reaffirmed'
          : wasEdited
            ? 'edited_and_accepted'
            : 'accepted',
    },
    updatedAt: now,
  };
}

/**
 * Updates statement/rationale/quotation on a non-confirmed record without confirming it,
 * or updates an existing record while preserving eligibility checks.
 */
export function editRecordWithoutConfirming(params: {
  record: EvidenceRecord;
  statement: string;
  rationale: string | null;
  quotation: string;
  revision: SourceRevision;
  nowIso?: string;
}): EvidenceRecord {
  const cleanStatement = params.statement.trim();
  if (!cleanStatement) {
    throw new Error('Statement cannot be empty.');
  }
  const cleanQuote = params.quotation.trim();
  const verification = verifyQuotationAgainstSource(params.revision.content, cleanQuote);
  const now = params.nowIso ?? new Date().toISOString();
  return {
    ...params.record,
    statement: cleanStatement,
    rationale: params.rationale?.trim() || null,
    quotation: cleanQuote,
    quotationVerification: verification,
    updatedAt: now,
  };
}

export function transitionRecordLifecycle(params: {
  record: EvidenceRecord;
  targetState: 'rejected' | 'unresolved' | 'proposed';
  nowIso?: string;
}): EvidenceRecord {
  const now = params.nowIso ?? new Date().toISOString();
  return {
    ...params.record,
    lifecycleState: params.targetState,
    // Preserve staleReason if item stays unresolved with deleted/replaced source?
    // If rejected, it enters history; if unresolved, clear needs_review lock while preserving history.
    priorLifecycleState: null,
    staleReason: params.targetState === 'rejected' ? params.record.staleReason : params.record.staleReason,
    updatedAt: now,
  };
}

/**
 * Explicitly supersedes a prior record with a newly confirmed replacement record.
 * Never triggered automatically by timestamps; requires explicit user confirmation AND
 * enforces that the replacement record is backed by an active source's current revision.
 */
export function supersedePriorRecord(params: {
  records: readonly EvidenceRecord[];
  priorRecordId: string;
  replacementRecordId: string;
  actorLabel: string;
  sources?: readonly Source[];
  revisions?: readonly SourceRevision[];
  nowIso?: string;
}): EvidenceRecord[] {
  if (params.priorRecordId === params.replacementRecordId) {
    throw new Error('A record cannot supersede itself.');
  }
  const prior = params.records.find((r) => r.id === params.priorRecordId);
  const replacement = params.records.find((r) => r.id === params.replacementRecordId);
  if (!prior || !replacement) {
    throw new Error('Both prior and replacement records must exist to supersede.');
  }
  if (prior.workspaceId !== replacement.workspaceId) {
    throw new EvidenceEligibilityError(
      'Cannot supersede across different projects.',
    );
  }
  if (replacement.staleReason === 'source_deleted' || replacement.staleReason === 'source_replaced') {
    throw new EvidenceEligibilityError(
      'Replacement item has outdated or deleted source evidence. Review and confirm its current source evidence before superseding another item.',
    );
  }
  if (params.sources && params.revisions) {
    const replSource = params.sources.find((s) => s.id === replacement.sourceId);
    const replRev = params.revisions.find((r) => r.id === replacement.sourceRevisionId);
    assertActiveCurrentSourceRevision(replSource, replRev, replacement.workspaceId);
  }

  const now = params.nowIso ?? new Date().toISOString();
  const actor = params.actorLabel.trim() || 'Project Owner';

  return params.records.map((rec) => {
    if (rec.id === prior.id) {
      return {
        ...rec,
        lifecycleState: 'superseded',
        supersededById: replacement.id,
        updatedAt: now,
      };
    }
    if (rec.id === replacement.id) {
      return {
        ...rec,
        lifecycleState: 'accepted',
        priorLifecycleState: null,
        staleReason: null,
        supersedesId: prior.id,
        userConfirmation: {
          actorLabel: actor,
          confirmedAt: now,
          action: 'superseded_prior',
        },
        updatedAt: now,
      };
    }
    return rec;
  });
}

export function linkSuggestedConflict(params: {
  records: readonly EvidenceRecord[];
  recordAId: string;
  recordBId: string;
}): EvidenceRecord[] {
  if (params.recordAId === params.recordBId) {
    return [...params.records];
  }
  return params.records.map((rec) => {
    if (rec.id === params.recordAId && !rec.conflictWithIds.includes(params.recordBId)) {
      return { ...rec, conflictWithIds: [...rec.conflictWithIds, params.recordBId] };
    }
    if (rec.id === params.recordBId && !rec.conflictWithIds.includes(params.recordAId)) {
      return { ...rec, conflictWithIds: [...rec.conflictWithIds, params.recordAId] };
    }
    return rec;
  });
}

/**
 * Updates a task's completion status strictly through explicit human user action.
 */
export function setTaskCompletionByUser(params: {
  record: EvidenceRecord;
  taskStatus: TaskCompletionState;
  actorLabel: string;
  note?: string | null;
  nowIso?: string;
}): EvidenceRecord {
  if (params.record.type !== 'task') {
    throw new Error('Only task records have a task completion state.');
  }
  const now = params.nowIso ?? new Date().toISOString();
  const actor = params.actorLabel.trim() || 'Project Owner';

  return {
    ...params.record,
    taskStatus: params.taskStatus,
    taskConfirmation:
      params.taskStatus === 'user_confirmed_complete'
        ? {
            actorLabel: actor,
            confirmedAt: now,
            note: params.note?.trim() || null,
          }
        : null,
    updatedAt: now,
  };
}
