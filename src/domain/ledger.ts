import { createStableId, deepFreeze, sha256Hex } from './crypto';
import { validateSourceImportInput } from './limits';
import { resolveQuotationAgainstSource, verifyQuotationAgainstSource } from './evidence';
import type {
  CloudContinuationProposal,
  EvidenceRecord,
  EvidenceRecordType,
  HandoffSnapshot,
  RecordOrigin,
  Source,
  SourceRevision,
  TaskCompletionState,
  Workspace,
} from './types';

/**
 * Every material change to the ledger goes through the functions in this module.
 * They are pure: they take the current state and return the next state, and they throw
 * instead of producing a state that would let stale or deleted evidence count as current.
 */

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

/**
 * The single rule for "this evidence may back a current item": the source exists in this
 * project, is not deleted, and the revision is that source's current revision.
 */
export function assertActiveCurrentSourceRevision(
  source: Source | undefined | null,
  revision: SourceRevision | undefined | null,
  expectedWorkspaceId?: string,
): asserts source is Source {
  if (!source) {
    throw new EvidenceEligibilityError(
      'The supporting source no longer exists. Attach a passage from an active source or reject this item.',
    );
  }
  if (expectedWorkspaceId && source.workspaceId !== expectedWorkspaceId) {
    throw new EvidenceEligibilityError('The supporting source belongs to a different project.');
  }
  if (source.status !== 'active') {
    throw new EvidenceEligibilityError(
      `"${source.title}" was deleted. Evidence from a deleted source cannot be confirmed as current. Attach a passage from an active source or reject this item.`,
    );
  }
  if (!revision) {
    throw new EvidenceEligibilityError(
      `The supporting revision of "${source.title}" is missing.`,
    );
  }
  if (revision.sourceId !== source.id) {
    throw new EvidenceEligibilityError(
      `The supporting revision does not belong to "${source.title}".`,
    );
  }
  if (source.currentRevisionId !== revision.id) {
    throw new EvidenceEligibilityError(
      `Revision #${revision.revisionNumber} of "${source.title}" is no longer the current revision. Review this item against the current revision.`,
    );
  }
}

function isActiveCurrent(
  source: Source | undefined | null,
  revision: SourceRevision | undefined | null,
  workspaceId: string,
): boolean {
  try {
    assertActiveCurrentSourceRevision(source, revision, workspaceId);
    return true;
  } catch {
    return false;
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
    name: params.name.trim() || 'Untitled project',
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
  const nextGoal = params.goal !== undefined ? params.goal.trim() : params.workspace.goal;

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
  // An undetermined date stays unknown (null). It is never filled in with "today".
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
    changeSummary: null,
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
 * Replaces a source with a new immutable revision.
 *
 * Invalidation is deliberately conservative and source-level: every live item that cites the
 * source moves to `needs_review`, whether or not its quoted passage changed. The user then
 * reaffirms or revises each one. Stored snapshots are not rewritten; their staleness is
 * evaluated live against the new state.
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
}> {
  const existingSource = params.state.sources.find((s) => s.id === params.sourceId);
  if (!existingSource || existingSource.status === 'deleted') {
    throw new Error('This source no longer exists, so it cannot be replaced.');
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

  const contentHash = await sha256Hex(validated.normalizedContent);
  const currentRevision = params.state.revisions.find(
    (r) => r.id === existingSource.currentRevisionId,
  );
  if (currentRevision && currentRevision.contentHash === contentHash) {
    throw new Error(
      'The new text is identical to the current revision, so no new revision was created.',
    );
  }

  const now = params.nowIso ?? new Date().toISOString();
  const prevRevisions = params.state.revisions.filter((r) => r.sourceId === existingSource.id);
  const nextRevNumber = prevRevisions.reduce((max, r) => Math.max(max, r.revisionNumber), 0) + 1;
  const revisionId = createStableId('rev');

  const author =
    params.author !== undefined ? params.author?.trim() || null : existingSource.author;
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
    changeSummary: params.changeSummary?.trim() || null,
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

  const nextState: WorkspaceStateBundle = {
    workspace: { ...params.state.workspace, updatedAt: now },
    sources: params.state.sources.map((s) => (s.id === existingSource.id ? updatedSource : s)),
    revisions: [...params.state.revisions, newRevision],
    records: updatedRecords,
    snapshots: params.state.snapshots,
    cloudProposals: params.state.cloudProposals,
  };

  return { nextState, newRevision, invalidatedRecordIds };
}

/**
 * Deletes a source logically. Its revisions stay stored so history remains inspectable, and
 * every live item that cites it moves to `needs_review` with reason `source_deleted`.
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
  origin?: Exclude<RecordOrigin, 'on_device_ai'>;
  nowIso?: string;
}): EvidenceRecord {
  assertActiveCurrentSourceRevision(params.source, params.revision, params.workspaceId);

  const now = params.nowIso ?? new Date().toISOString();
  const cleanStatement = params.statement.trim();
  if (!cleanStatement) {
    throw new Error('Write a short statement for this item.');
  }
  const resolved = resolveQuotationAgainstSource(params.revision.content, params.quotation);
  const actor = params.acceptImmediatelyByActor?.trim() || null;

  const requestedTaskStatus: TaskCompletionState | null =
    params.type === 'task' ? (params.taskStatus ?? 'open') : null;
  // "Confirmed complete" always needs a named person behind it. Without one it stays reported.
  const initialTaskStatus: TaskCompletionState | null =
    requestedTaskStatus === 'user_confirmed_complete' && !actor
      ? 'reported_complete'
      : requestedTaskStatus;

  return {
    id: createStableId('rec'),
    workspaceId: params.workspaceId,
    type: params.type,
    statement: cleanStatement,
    rationale: params.rationale?.trim() || null,
    sourceId: params.source.id,
    sourceRevisionId: params.revision.id,
    quotation: resolved.quotation,
    quotationVerification: resolved.verification,
    lifecycleState: actor ? 'accepted' : 'proposed',
    priorLifecycleState: null,
    staleReason: null,
    supersedesId: null,
    supersededById: null,
    conflictWithIds: [],
    taskStatus: initialTaskStatus,
    taskConfirmation:
      params.type === 'task' && initialTaskStatus === 'user_confirmed_complete' && actor
        ? { actorLabel: actor, confirmedAt: now, note: null }
        : null,
    userConfirmation: actor ? { actorLabel: actor, confirmedAt: now, action: 'accepted' } : null,
    origin: params.origin ?? 'manual',
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Confirms a record as current, on behalf of a named person.
 *
 * The supporting source and revision are mandatory and must be active and current, so an item
 * backed by a deleted source or an outdated revision can never return to `accepted` through
 * this function. To keep such an item, the caller passes a different active source together
 * with a quotation that really appears in it.
 */
/** Applies a corrected type, keeping task-only fields consistent with it. */
function applyRecordType(
  record: EvidenceRecord,
  nextType: EvidenceRecordType,
): Pick<EvidenceRecord, 'type' | 'taskStatus' | 'taskConfirmation'> {
  if (nextType === record.type) {
    return {
      type: record.type,
      taskStatus: record.taskStatus,
      taskConfirmation: record.taskConfirmation,
    };
  }
  // Becoming a task starts as open; leaving task drops completion state entirely.
  return nextType === 'task'
    ? { type: 'task', taskStatus: 'open', taskConfirmation: null }
    : { type: nextType, taskStatus: null, taskConfirmation: null };
}

export function acceptEvidenceRecord(params: {
  record: EvidenceRecord;
  actorLabel: string;
  editedType?: EvidenceRecordType;
  editedStatement?: string;
  editedRationale?: string | null;
  editedQuotation?: string;
  source: Source | undefined | null;
  revision: SourceRevision | undefined | null;
  nowIso?: string;
}): EvidenceRecord {
  const { record } = params;
  if (record.lifecycleState === 'superseded') {
    throw new EvidenceEligibilityError(
      'A superseded item is history. Confirm its replacement instead, or add a new item.',
    );
  }
  assertActiveCurrentSourceRevision(params.source, params.revision, record.workspaceId);
  const source = params.source;
  const revision = params.revision as SourceRevision;

  const reboundToDifferentSource = source.id !== record.sourceId;
  const movedToNewRevision = !reboundToDifferentSource && revision.id !== record.sourceRevisionId;

  const now = params.nowIso ?? new Date().toISOString();
  const actor = params.actorLabel.trim() || 'Project owner';
  const nextStatement =
    params.editedStatement !== undefined ? params.editedStatement.trim() : record.statement;
  if (!nextStatement) {
    throw new Error('A confirmed item needs a statement.');
  }
  const nextRationale =
    params.editedRationale !== undefined
      ? params.editedRationale?.trim() || null
      : record.rationale;
  const requestedQuotation =
    params.editedQuotation !== undefined ? params.editedQuotation.trim() : record.quotation;

  if (reboundToDifferentSource && !requestedQuotation) {
    throw new EvidenceEligibilityError(
      'Add a supporting quotation from the replacement source before confirming.',
    );
  }

  const resolved = resolveQuotationAgainstSource(revision.content, requestedQuotation);
  if (reboundToDifferentSource && resolved.verification.status === 'unverified') {
    throw new EvidenceEligibilityError(
      'That quotation was not found in the selected source. Copy an exact passage from it, or reject this item.',
    );
  }

  const typeFields = applyRecordType(record, params.editedType ?? record.type);
  const wasEdited =
    typeFields.type !== record.type ||
    nextStatement !== record.statement ||
    nextRationale !== record.rationale ||
    resolved.quotation !== record.quotation;

  return {
    ...record,
    ...typeFields,
    statement: nextStatement,
    rationale: nextRationale,
    quotation: resolved.quotation,
    sourceId: source.id,
    sourceRevisionId: revision.id,
    quotationVerification: resolved.verification,
    lifecycleState: 'accepted',
    priorLifecycleState: null,
    staleReason: null,
    userConfirmation: {
      actorLabel: actor,
      confirmedAt: now,
      action: reboundToDifferentSource
        ? 'rebound_and_accepted'
        : wasEdited
          ? 'edited_and_accepted'
          : movedToNewRevision || record.lifecycleState === 'needs_review'
            ? 'reaffirmed'
            : 'accepted',
    },
    updatedAt: now,
  };
}

/**
 * Saves edits to a suggestion without confirming it.
 *
 * Only unconfirmed items with current evidence can be edited this way. A confirmed item must be
 * saved through `acceptEvidenceRecord` so the new wording carries a fresh confirmation, and an
 * item whose source changed must be reviewed against the current revision first.
 */
export function editRecordWithoutConfirming(params: {
  record: EvidenceRecord;
  type?: EvidenceRecordType;
  statement: string;
  rationale: string | null;
  quotation: string;
  source: Source | undefined | null;
  revision: SourceRevision | undefined | null;
  nowIso?: string;
}): EvidenceRecord {
  const { record } = params;
  if (record.lifecycleState === 'accepted') {
    throw new EvidenceEligibilityError(
      'This item is confirmed. Save the change with confirmation so the new wording is explicitly approved.',
    );
  }
  if (record.lifecycleState === 'superseded' || record.lifecycleState === 'needs_review') {
    throw new EvidenceEligibilityError(
      'This item cannot be saved as a draft. Review it against its current source first.',
    );
  }
  assertActiveCurrentSourceRevision(params.source, params.revision, record.workspaceId);
  const revision = params.revision as SourceRevision;
  if (revision.id !== record.sourceRevisionId) {
    throw new EvidenceEligibilityError(
      'The supporting source changed. Review this item against the current revision instead.',
    );
  }

  const cleanStatement = params.statement.trim();
  if (!cleanStatement) {
    throw new Error('Write a short statement for this item.');
  }
  const resolved = resolveQuotationAgainstSource(revision.content, params.quotation);
  const now = params.nowIso ?? new Date().toISOString();
  return {
    ...record,
    ...applyRecordType(record, params.type ?? record.type),
    statement: cleanStatement,
    rationale: params.rationale?.trim() || null,
    quotation: resolved.quotation,
    quotationVerification: resolved.verification,
    updatedAt: now,
  };
}

/**
 * Moves a record to rejected, unresolved, or back to suggested.
 *
 * Rejecting is always allowed. Keeping an item alive as unresolved or suggested requires
 * active, current evidence: an item whose source was deleted or replaced must be reviewed
 * (or rebound to active evidence) rather than parked in a state that reaches the handoff.
 */
export function transitionRecordLifecycle(params: {
  record: EvidenceRecord;
  targetState: 'rejected' | 'unresolved' | 'proposed';
  source?: Source | null;
  revision?: SourceRevision | null;
  nowIso?: string;
}): EvidenceRecord {
  const { record } = params;
  const now = params.nowIso ?? new Date().toISOString();

  if (record.lifecycleState === 'superseded') {
    throw new EvidenceEligibilityError(
      'A superseded item is history and cannot change state. Add a new item if the question is open again.',
    );
  }

  if (params.targetState === 'rejected') {
    return {
      ...record,
      lifecycleState: 'rejected',
      priorLifecycleState: null,
      updatedAt: now,
    };
  }

  if (!isActiveCurrent(params.source, params.revision, record.workspaceId)) {
    throw new EvidenceEligibilityError(
      'The supporting source for this item was deleted or changed. Attach a passage from an active source or reject the item.',
    );
  }
  const revision = params.revision as SourceRevision;
  if (revision.id !== record.sourceRevisionId || record.staleReason !== null) {
    throw new EvidenceEligibilityError(
      'The supporting source changed. Review this item against the current revision before keeping it.',
    );
  }

  return {
    ...record,
    lifecycleState: params.targetState,
    priorLifecycleState: null,
    staleReason: null,
    updatedAt: now,
  };
}

/**
 * Brings a rejected item back for review. If its evidence is still active and current it
 * returns to Suggested; otherwise it goes to Needs review, so stale evidence is never presented
 * as an ordinary suggestion.
 */
export function restoreRejectedRecord(params: {
  record: EvidenceRecord;
  source: Source | undefined | null;
  revision: SourceRevision | undefined | null;
  nowIso?: string;
}): EvidenceRecord {
  const { record } = params;
  if (record.lifecycleState !== 'rejected') {
    throw new Error('Only a rejected item can be returned to review.');
  }
  const now = params.nowIso ?? new Date().toISOString();
  const sourceGone = !params.source || params.source.status !== 'active';
  const currentRevisionMatches =
    !sourceGone &&
    Boolean(params.revision) &&
    params.source!.currentRevisionId === record.sourceRevisionId &&
    params.revision!.id === record.sourceRevisionId;

  if (currentRevisionMatches) {
    return {
      ...record,
      lifecycleState: 'proposed',
      priorLifecycleState: null,
      staleReason: null,
      updatedAt: now,
    };
  }
  return {
    ...record,
    lifecycleState: 'needs_review',
    priorLifecycleState: 'proposed',
    staleReason: sourceGone ? 'source_deleted' : 'source_replaced',
    updatedAt: now,
  };
}

/**
 * Explicitly replaces one item with another. This is the only way an item becomes superseded.
 * It is never triggered by timestamps: the caller names both records, and the replacement must
 * be backed by an active source at its current revision.
 */
export function supersedePriorRecord(params: {
  records: readonly EvidenceRecord[];
  priorRecordId: string;
  replacementRecordId: string;
  actorLabel: string;
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
  nowIso?: string;
}): EvidenceRecord[] {
  if (params.priorRecordId === params.replacementRecordId) {
    throw new Error('An item cannot replace itself.');
  }
  const prior = params.records.find((r) => r.id === params.priorRecordId);
  const replacement = params.records.find((r) => r.id === params.replacementRecordId);
  if (!prior || !replacement) {
    throw new Error('Both items must exist to record a replacement.');
  }
  if (prior.workspaceId !== replacement.workspaceId) {
    throw new EvidenceEligibilityError('Items from different projects cannot replace each other.');
  }
  if (prior.lifecycleState === 'superseded') {
    throw new EvidenceEligibilityError('That item was already superseded.');
  }
  if (replacement.lifecycleState === 'superseded' || replacement.lifecycleState === 'rejected') {
    throw new EvidenceEligibilityError(
      'A rejected or superseded item cannot become the current decision. Return it to Suggested first.',
    );
  }
  if (replacement.staleReason !== null || replacement.lifecycleState === 'needs_review') {
    throw new EvidenceEligibilityError(
      'The replacement item has outdated or deleted source evidence. Review it against its current source before it replaces another item.',
    );
  }
  const replSource = params.sources.find((s) => s.id === replacement.sourceId);
  const replRev = params.revisions.find((r) => r.id === replacement.sourceRevisionId);
  assertActiveCurrentSourceRevision(replSource, replRev, replacement.workspaceId);

  const now = params.nowIso ?? new Date().toISOString();
  const actor = params.actorLabel.trim() || 'Project owner';

  return params.records.map((rec) => {
    if (rec.id === prior.id) {
      return {
        ...rec,
        lifecycleState: 'superseded',
        priorLifecycleState: null,
        supersededById: replacement.id,
        conflictWithIds: rec.conflictWithIds.filter((id) => id !== replacement.id),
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
        conflictWithIds: rec.conflictWithIds.filter((id) => id !== prior.id),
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

/** Marks two records as related for comparison. Linking decides nothing by itself. */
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

/** Removes a comparison link once the user has resolved it. */
export function unlinkSuggestedConflict(params: {
  records: readonly EvidenceRecord[];
  recordAId: string;
  recordBId: string;
}): EvidenceRecord[] {
  return params.records.map((rec) => {
    if (rec.id === params.recordAId && rec.conflictWithIds.includes(params.recordBId)) {
      return {
        ...rec,
        conflictWithIds: rec.conflictWithIds.filter((id) => id !== params.recordBId),
      };
    }
    if (rec.id === params.recordBId && rec.conflictWithIds.includes(params.recordAId)) {
      return {
        ...rec,
        conflictWithIds: rec.conflictWithIds.filter((id) => id !== params.recordAId),
      };
    }
    return rec;
  });
}

/**
 * Sets a task's completion state through an explicit human action. This is the only function
 * that can produce `user_confirmed_complete`, and it records who said so and when. The receipt
 * is a note of a person's statement, not proof that the application ran or verified anything.
 */
export function setTaskCompletionByUser(params: {
  record: EvidenceRecord;
  taskStatus: TaskCompletionState;
  actorLabel: string;
  note?: string | null;
  nowIso?: string;
}): EvidenceRecord {
  if (params.record.type !== 'task') {
    throw new Error('Only tasks have a completion state.');
  }
  const now = params.nowIso ?? new Date().toISOString();
  const actor = params.actorLabel.trim() || 'Project owner';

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

/** Re-export for callers that only need to check a quotation. */
export { verifyQuotationAgainstSource };
