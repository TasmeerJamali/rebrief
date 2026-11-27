/**
 * Core Rebrief domain model (framework-independent).
 * Entities: Workspace, Source, SourceRevision, EvidenceRecord, ApprovalPacket, HandoffSnapshot.
 */

export type EvidenceRecordType = 'decision' | 'constraint' | 'task' | 'question';

export type RecordLifecycleState =
  | 'proposed'
  | 'accepted'
  | 'rejected'
  | 'unresolved'
  | 'needs_review'
  | 'superseded';

export type TaskCompletionState =
  | 'open'
  | 'reported_complete'
  | 'user_confirmed_complete';

export type QuotationMatchStatus = 'exact_unique' | 'exact_ambiguous' | 'unverified';

export interface QuotationVerification {
  readonly status: QuotationMatchStatus;
  readonly matchCount: number;
  readonly startOffset: number | null;
  readonly endOffset: number | null;
  readonly note: string;
}

export interface UserConfirmationReceipt {
  readonly actorLabel: string;
  readonly confirmedAt: string;
  readonly action: 'accepted' | 'edited_and_accepted' | 'reaffirmed' | 'superseded_prior';
}

export interface TaskUserConfirmationReceipt {
  readonly actorLabel: string;
  readonly confirmedAt: string;
  readonly note: string | null;
}

export interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly isSampleWorkspace: boolean;
  readonly sampleLabel: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Source {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly author: string | null;
  /** Unknown dates remain null ("unknown"), never fabricated. */
  readonly recordedDate: string | null;
  readonly origin: 'paste' | 'file' | 'sample';
  readonly fileName: string | null;
  readonly status: 'active' | 'deleted';
  readonly currentRevisionId: string;
  readonly revisionIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SourceRevision {
  readonly id: string;
  readonly sourceId: string;
  readonly workspaceId: string;
  readonly revisionNumber: number;
  readonly titleSnapshot: string;
  readonly authorSnapshot: string | null;
  readonly recordedDateSnapshot: string | null;
  readonly content: string;
  readonly contentHash: string;
  readonly charCount: number;
  readonly changeSummary: string | null;
  readonly createdAt: string;
}

export interface EvidenceRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: EvidenceRecordType;
  readonly statement: string;
  readonly rationale: string | null;
  readonly sourceId: string;
  readonly sourceRevisionId: string;
  readonly quotation: string;
  readonly quotationVerification: QuotationVerification;
  readonly lifecycleState: RecordLifecycleState;
  readonly priorLifecycleState: RecordLifecycleState | null;
  readonly staleReason: 'source_replaced' | 'source_deleted' | null;
  readonly supersedesId: string | null;
  readonly supersededById: string | null;
  readonly conflictWithIds: readonly string[];
  /** Present only when type === 'task'; kept strictly separate from record acceptance. */
  readonly taskStatus: TaskCompletionState | null;
  readonly taskConfirmation: TaskUserConfirmationReceipt | null;
  readonly userConfirmation: UserConfirmationReceipt | null;
  readonly origin: 'on_device_ai' | 'manual';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OutgoingPacketItem {
  readonly recordId: string;
  readonly type: EvidenceRecordType;
  readonly statement: string;
  readonly rationale: string | null;
  readonly sourceId: string;
  readonly sourceRevisionId: string;
  readonly sourceRevisionHash: string;
  readonly sourceTitle: string | null;
  readonly quotation: string | null;
  readonly taskStatus: TaskCompletionState | null;
}

export interface OutgoingPacketDraft {
  readonly workspaceId: string;
  readonly systemInstructions: string;
  readonly goal: string;
  readonly items: readonly OutgoingPacketItem[];
}

export interface SensitivePatternWarning {
  readonly kind: 'email' | 'api_key_or_token' | 'private_url' | 'phone_like';
  readonly matchPreview: string;
  readonly message: string;
}

/**
 * Immutable packet bound to explicit user approval.
 * Cloud synthesis functions ONLY accept this type and never access Source or SourceRevision storage.
 */
export interface ApprovalPacket {
  readonly __brand: 'ApprovedCloudPacket';
  readonly id: string;
  readonly schemaVersion: 1;
  readonly workspaceId: string;
  readonly systemInstructions: string;
  readonly goal: string;
  readonly items: readonly OutgoingPacketItem[];
  readonly allowedRecordIds: readonly string[];
  readonly sourceRevisionRefs: readonly {
    readonly sourceId: string;
    readonly revisionId: string;
    readonly contentHash: string;
  }[];
  readonly renderedPrompt: string;
  readonly packetHash: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
}

export interface CloudProposedAction {
  readonly title: string;
  readonly detail: string;
  readonly referencedRecordIds: readonly string[];
}

export interface CloudContinuationProposal {
  readonly id: string;
  readonly approvalPacketId: string;
  readonly approvalPacketHash: string;
  readonly observedInferenceSource: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
  readonly modelName: string;
  readonly createdAt: string;
  readonly freshness: 'current' | 'needs_review';
  readonly staleReason: string | null;
  readonly summary: string;
  readonly recommendedNextActions: readonly CloudProposedAction[];
  readonly openRisksAndQuestions: readonly CloudProposedAction[];
  readonly rejectedReferenceCount: number;
  readonly validationNotes: readonly string[];
}

export interface SourceManifestEntry {
  readonly sourceId: string;
  readonly title: string;
  readonly author: string | null;
  readonly recordedDate: string | null;
  readonly status: 'active' | 'deleted';
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly contentHash: string;
  readonly charCount: number;
}

export interface HandoffRecordEntry {
  readonly recordId: string;
  readonly type: EvidenceRecordType;
  readonly statement: string;
  readonly rationale: string | null;
  readonly sourceId: string;
  readonly sourceTitle: string;
  readonly sourceRevisionId: string;
  readonly sourceRevisionNumber: number;
  readonly sourceRevisionHash: string;
  readonly quotation: string;
  readonly quotationStatus: QuotationMatchStatus;
  readonly supersedesId: string | null;
  readonly confirmedBy: string | null;
  readonly confirmedAt: string | null;
  readonly taskStatus: TaskCompletionState | null;
  readonly taskConfirmedBy: string | null;
  readonly taskConfirmedAt: string | null;
}

export interface HandoffSnapshot {
  readonly id: string;
  readonly schemaVersion: 1;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly isSampleWorkspace: boolean;
  readonly createdAt: string;
  readonly freshness: 'current' | 'needs_review';
  readonly staleReason: string | null;
  readonly goal: string;
  readonly activeDecisions: readonly HandoffRecordEntry[];
  readonly activeConstraints: readonly HandoffRecordEntry[];
  readonly openTasks: readonly HandoffRecordEntry[];
  readonly confirmedCompleteTasks: readonly HandoffRecordEntry[];
  readonly unresolvedQuestions: readonly HandoffRecordEntry[];
  readonly supersededRecords: readonly HandoffRecordEntry[];
  readonly needsReviewCountAtCreation: number;
  readonly sourceManifest: readonly SourceManifestEntry[];
  readonly cloudProposal: CloudContinuationProposal | null;
  readonly snapshotHash: string;
}
