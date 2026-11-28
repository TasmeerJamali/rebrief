import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
  type WorkspaceStateBundle,
} from '../../src/domain/ledger';
import {
  buildOutgoingPacketDraft,
  createApprovalPacket,
  validateCloudContinuationOutput,
} from '../../src/domain/approvalPacket';
import type {
  ApprovalPacket,
  CloudContinuationProposal,
  EvidenceRecord,
  EvidenceRecordType,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../../src/domain/types';
import { REBRIEF_DB_NAME, resetDbConnectionForTests } from '../../src/storage/indexedDbStore';

/** Builds a project from plain note texts. Everything in these tests is synthetic. */
export async function makeProject(
  notes: { title: string; content: string; recordedDate?: string | null }[],
  options?: { name?: string; goal?: string },
): Promise<WorkspaceStateBundle> {
  const workspace = createWorkspace({
    name: options?.name ?? 'Test project',
    goal: options?.goal ?? 'Ship the first version',
  });
  const sources: Source[] = [];
  const revisions: SourceRevision[] = [];
  for (const note of notes) {
    const added = await addSourceWithInitialRevision({
      workspace,
      existingSources: sources,
      title: note.title,
      recordedDate: note.recordedDate ?? null,
      origin: 'paste',
      content: note.content,
    });
    sources.push(added.source);
    revisions.push(added.revision);
  }
  return { workspace, sources, revisions, records: [], snapshots: [], cloudProposals: [] };
}

export function revisionOf(bundle: WorkspaceStateBundle, source: Source): SourceRevision {
  const rev = bundle.revisions.find((r) => r.id === source.currentRevisionId);
  if (!rev) throw new Error('missing revision in test fixture');
  return rev;
}

export function suggest(
  bundle: WorkspaceStateBundle,
  sourceIndex: number,
  fields: {
    type?: EvidenceRecordType;
    statement: string;
    quotation: string;
    rationale?: string;
    taskStatus?: TaskCompletionState;
  },
): EvidenceRecord {
  const source = bundle.sources[sourceIndex]!;
  return createManualRecord({
    workspaceId: bundle.workspace.id,
    type: fields.type ?? 'decision',
    statement: fields.statement,
    rationale: fields.rationale ?? null,
    source,
    revision: revisionOf(bundle, source),
    quotation: fields.quotation,
    taskStatus: fields.taskStatus,
  });
}

export function confirm(
  bundle: WorkspaceStateBundle,
  record: EvidenceRecord,
  actor = 'Owner',
): EvidenceRecord {
  const source = bundle.sources.find((s) => s.id === record.sourceId);
  return acceptEvidenceRecord({
    record,
    actorLabel: actor,
    source,
    revision: source ? bundle.revisions.find((r) => r.id === source.currentRevisionId) : undefined,
  });
}

export function withRecords(
  bundle: WorkspaceStateBundle,
  records: EvidenceRecord[],
): WorkspaceStateBundle {
  return { ...bundle, records };
}

export async function approve(
  bundle: WorkspaceStateBundle,
  recordIds: string[],
  overrides?: Parameters<typeof buildOutgoingPacketDraft>[0]['itemOverrides'],
  goalOverride?: string,
): Promise<ApprovalPacket> {
  const draft = buildOutgoingPacketDraft({
    workspace: bundle.workspace,
    records: bundle.records,
    selectedRecordIds: new Set(recordIds),
    sourcesById: new Map(bundle.sources.map((s) => [s.id, s])),
    revisionsById: new Map(bundle.revisions.map((r) => [r.id, r])),
    itemOverrides: overrides,
    goalOverride,
  });
  return createApprovalPacket({
    draft,
    approvedBy: 'Owner',
    ledger: { workspace: bundle.workspace, records: bundle.records, revisions: bundle.revisions },
  });
}

export function cloudReplyFor(packet: ApprovalPacket, extra?: Record<string, unknown>): string {
  return JSON.stringify({
    summary: 'The project is on track.',
    recommendedNextActions: [
      {
        title: 'Do the next thing',
        detail: 'Based on the approved records.',
        referencedRecordIds: [packet.allowedRecordIds[0]],
      },
    ],
    openRisksAndQuestions: [],
    ...extra,
  });
}

export function proposalFrom(packet: ApprovalPacket): CloudContinuationProposal {
  return validateCloudContinuationOutput({
    rawJsonText: cloudReplyFor(packet),
    packet,
    modelName: 'gemini-4-hydrogen',
    observedInferenceSource: 'IN_CLOUD',
  });
}

export async function wipeTestIndexedDb(): Promise<void> {
  await resetDbConnectionForTests();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(REBRIEF_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('A test left a database connection open.'));
  });
}

/** A promise whose resolution the test controls, for holding a request "in flight". */
export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
