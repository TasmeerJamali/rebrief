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

export interface WorkspaceStateBundle {
  readonly workspace: Workspace;
  readonly sources: readonly Source[];
  readonly revisions: readonly SourceRevision[];
  readonly records: readonly EvidenceRecord[];
  readonly snapshots: readonly HandoffSnapshot[];
  readonly cloudProposals: readonly CloudContinuationProposal[];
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
    name: params.name.trim() || 'Untitled Workspace',
    goal: params.goal.trim(),
    isSampleWorkspace: Boolean(params.isSampleWorkspace),
    sampleLabel: params.sampleLabel ?? null,
    createdAt: now,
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
  // A date that cannot be determined stays null ("unknown")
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
 * Conservatively invalidates all active dependent records, stored handoff snapshots,
 * and cloud proposals referencing the replaced source.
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

  const invalidatedSnapshotIds: string[] = [];
  const staleMsg = `Source "${validated.normalizedTitle}" was replaced with revision #${nextRevNumber}. Dependent records require review.`;
  const updatedSnapshots = params.state.snapshots.map((snap) => {
    const dependsOnSource = snap.sourceManifest.some(
      (entry) => entry.sourceId === existingSource.id && entry.revisionId !== revisionId,
    );
    if (!dependsOnSource) {
      return snap;
    }
    invalidatedSnapshotIds.push(snap.id);
    return {
      ...snap,
      freshness: 'needs_review' as const,
      staleReason: staleMsg,
    };
  });

  const updatedProposals = params.state.cloudProposals.map((prop) => ({
    ...prop,
    freshness: 'needs_review' as const,
    staleReason: prop.staleReason ?? staleMsg,
  }));

  const nextState: WorkspaceStateBundle = {
    workspace: { ...params.state.workspace, updatedAt: now },
    sources: params.state.sources.map((s) =>
      s.id === existingSource.id ? updatedSource : s,
    ),
    revisions: [...params.state.revisions, newRevision],
    records: updatedRecords,
    snapshots: updatedSnapshots,
    cloudProposals: updatedProposals,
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
 * and conservatively marks dependent records, snapshots, and cloud proposals as needs_review.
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
  const staleMsg = `Source "${target.title}" was deleted; dependent items require review.`;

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
    snapshots: params.state.snapshots.map((snap) =>
      snap.sourceManifest.some((m) => m.sourceId === target.id)
        ? { ...snap, freshness: 'needs_review', staleReason: staleMsg }
        : snap,
    ),
    cloudProposals: params.state.cloudProposals.map((prop) => ({
      ...prop,
      freshness: 'needs_review',
      staleReason: prop.staleReason ?? staleMsg,
    })),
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

export function acceptEvidenceRecord(params: {
  record: EvidenceRecord;
  actorLabel: string;
  editedStatement?: string;
  editedRationale?: string | null;
  editedQuotation?: string;
  revisionForValidation: SourceRevision;
  nowIso?: string;
}): EvidenceRecord {
  const now = params.nowIso ?? new Date().toISOString();
  const actor = params.actorLabel.trim() || 'Project Owner';
  const nextStatement =
    params.editedStatement !== undefined
      ? params.editedStatement.trim()
      : params.record.statement;
  if (!nextStatement) {
    throw new Error('Accepted record statement cannot be empty.');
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

  return {
    ...params.record,
    statement: nextStatement,
    rationale: nextRationale,
    quotation: nextQuotation,
    sourceRevisionId: params.revisionForValidation.id,
    quotationVerification: verification,
    lifecycleState: 'accepted',
    priorLifecycleState: null,
    staleReason: null,
    userConfirmation: {
      actorLabel: actor,
      confirmedAt: now,
      action:
        params.record.lifecycleState === 'needs_review'
          ? 'reaffirmed'
          : wasEdited
            ? 'edited_and_accepted'
            : 'accepted',
    },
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
    priorLifecycleState: null,
    staleReason: null,
    updatedAt: now,
  };
}

/**
 * Explicitly supersedes a prior accepted record with a newly confirmed record.
 * Never triggered automatically by timestamps; requires explicit user confirmation.
 */
export function supersedePriorRecord(params: {
  records: readonly EvidenceRecord[];
  priorRecordId: string;
  replacementRecordId: string;
  actorLabel: string;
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
