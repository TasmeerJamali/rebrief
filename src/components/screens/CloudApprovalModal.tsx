import React, { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
  renderApprovedPrompt,
  scanSensitivePatterns,
  verifyApprovalPacketIntegrity,
} from '../../domain/approvalPacket';
import { isRecordBackingEligible } from '../../domain/freshness';
import type {
  CloudContinuationProposal,
  EvidenceRecord,
  OutgoingPacketDraft,
  Source,
  SourceRevision,
  Workspace,
} from '../../domain/types';
import type {
  CloudItemFieldOverride,
  ProjectCloudDraftState,
} from '../../state/useRebriefController';
import { ModalDialog } from '../primitives/ModalDialog';
import { formatRecordTypeLabel } from '../primitives/StatusBadges';

interface CloudApprovalModalProps {
  readonly open: boolean;
  readonly workspace: Workspace;
  readonly records: readonly EvidenceRecord[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly cloudDraftState: ProjectCloudDraftState;
  readonly outgoingDraft: OutgoingPacketDraft;
  readonly cloudProposals: readonly CloudContinuationProposal[];
  readonly cloudConfigured: boolean;
  readonly cloudConfigIssue: string | null;
  readonly cloudModelName: string;
  readonly online: boolean;
  readonly onClose: () => void;
  readonly onOpenCloudSettings: () => void;
  readonly onViewInHandoff: () => void;
  readonly onMutateCloudDraft: (
    updater: (prev: ProjectCloudDraftState) => ProjectCloudDraftState,
  ) => void;
  readonly onApproveDraft: () => Promise<unknown>;
  readonly onSendToCloud: () => Promise<void>;
  readonly onCancelCloud: () => void;
}

/**
 * The only route by which project content reaches a cloud model.
 * One flow: choose confirmed items, read the exact text that will be sent, approve that text,
 * then send it. Approval is bound to the exact text, so any later edit requires approving again.
 */
export const CloudApprovalModal: React.FC<CloudApprovalModalProps> = ({
  open,
  workspace,
  records,
  sourcesById,
  revisionsById,
  cloudDraftState,
  outgoingDraft,
  cloudProposals,
  cloudConfigured,
  cloudConfigIssue,
  cloudModelName,
  online,
  onClose,
  onOpenCloudSettings,
  onViewInHandoff,
  onMutateCloudDraft,
  onApproveDraft,
  onSendToCloud,
  onCancelCloud,
}) => {
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [approvalValid, setApprovalValid] = useState(false);
  const [approvedInThisVisit, setApprovedInThisVisit] = useState(false);
  const [approving, setApproving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const eligibleRecords = useMemo(
    () =>
      records.filter(
        (r) => r.lifecycleState === 'accepted' && isRecordBackingEligible(r, sourcesById, revisionsById),
      ),
    [records, revisionsById, sourcesById],
  );
  const eligibleIds = useMemo(() => eligibleRecords.map((r) => r.id), [eligibleRecords]);
  const selectedSet = useMemo(
    () => new Set(cloudDraftState.selectedRecordIds),
    [cloudDraftState.selectedRecordIds],
  );

  const exactPrompt = useMemo(() => renderApprovedPrompt(outgoingDraft), [outgoingDraft]);
  const patternWarnings = useMemo(() => scanSensitivePatterns(exactPrompt), [exactPrompt]);

  const packet = cloudDraftState.approvedPacket;
  const status = cloudDraftState.dispatchStatus;
  const isPending = status === 'pending';

  // The approval only counts while the packet still equals the content on screen.
  useEffect(() => {
    let active = true;
    if (!packet) {
      setApprovalValid(false);
      return;
    }
    verifyApprovalPacketIntegrity(packet, outgoingDraft)
      .then(() => active && setApprovalValid(true))
      .catch(() => active && setApprovalValid(false));
    return () => {
      active = false;
    };
  }, [outgoingDraft, packet]);

  useEffect(() => {
    if (!open) {
      setEditingItemId(null);
      setLocalError(null);
      setApprovedInThisVisit(false);
    }
  }, [open]);

  const completedProposal =
    status === 'succeeded'
      ? (cloudProposals.find((p) => p.id === cloudDraftState.lastCompletedProposalId) ?? null)
      : null;

  const nothingSelected = outgoingDraft.items.length === 0;
  const contentChangedAfterApproval =
    approvedInThisVisit && !approvalValid && !isPending && status !== 'succeeded';

  const toggleRecord = (recId: string) =>
    onMutateCloudDraft((prev) => ({
      ...prev,
      selectedRecordIds: prev.selectedRecordIds.includes(recId)
        ? prev.selectedRecordIds.filter((id) => id !== recId)
        : [...prev.selectedRecordIds, recId],
    }));

  const updateOverride = (recId: string, patch: CloudItemFieldOverride) =>
    onMutateCloudDraft((prev) => ({
      ...prev,
      itemOverrides: {
        ...prev.itemOverrides,
        [recId]: { ...(prev.itemOverrides[recId] ?? {}), ...patch },
      },
    }));

  const approve = () => {
    if (approving) return;
    setApproving(true);
    setLocalError(null);
    onApproveDraft()
      .then(() => setApprovedInThisVisit(true))
      .catch((err: unknown) => setLocalError(err instanceof Error ? err.message : String(err)))
      .finally(() => setApproving(false));
  };

  let statusLine: React.ReactNode;
  if (isPending) {
    statusLine = 'Waiting for the cloud model...';
  } else if (status === 'succeeded') {
    statusLine = 'Sent. Suggestions received.';
  } else if (approvalValid) {
    statusLine = (
      <span data-testid="packet-approval-status">
        <strong>Content approved.</strong> Exactly the text shown above will be sent.
      </span>
    );
  } else if (contentChangedAfterApproval) {
    statusLine = (
      <span data-testid="packet-approval-status">
        <strong>Content changed. Review and approve again.</strong>
      </span>
    );
  } else if (nothingSelected) {
    statusLine = <span data-testid="packet-approval-status">Select at least one confirmed item.</span>;
  } else {
    statusLine = (
      <span data-testid="packet-approval-status">
        Not approved yet. Read the text, then approve it.
      </span>
    );
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="xl"
      testId="cloud-approval-gate"
      title="Suggest next steps"
      description="A cloud model can turn items you have confirmed into a short plan for your next session. It sees only the text shown below: the items you tick and, unless you leave them out, the sentences they quote. Nothing else from your notes is sent."
      footer={
        <>
          <span className="modal-foot-note" role="status">
            {statusLine}
          </span>
          <button type="button" className="btn btn--quiet" onClick={onClose}>
            Close
          </button>
          {status === 'succeeded' ? (
            <>
              <button
                type="button"
                className="btn"
                // Clears the finished result. The approval was used up by the send, so a new
                // request needs a new approval.
                onClick={() => onMutateCloudDraft((prev) => prev)}
                data-testid="new-cloud-request-btn"
              >
                New request
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => {
                  onClose();
                  onViewInHandoff();
                }}
                data-testid="view-suggestions-btn"
              >
                See suggestions in Handoff
              </button>
            </>
          ) : isPending ? (
            <button type="button" className="btn btn--danger" onClick={onCancelCloud} data-testid="cancel-cloud-btn">
              Cancel request
            </button>
          ) : (
            <>
              <button
                type="button"
                className={`btn ${approvalValid ? '' : 'btn--primary'}`}
                disabled={nothingSelected || approving || approvalValid}
                onClick={approve}
                data-testid="approve-packet-btn"
              >
                {approvalValid ? 'Approved' : 'Approve this content'}
              </button>
              <button
                type="button"
                className={`btn ${approvalValid ? 'btn--primary' : ''}`}
                disabled={!approvalValid || nothingSelected || !cloudConfigured || !online}
                onClick={() => {
                  setLocalError(null);
                  void onSendToCloud();
                }}
                data-testid="send-approved-cloud-btn"
              >
                Send to cloud
              </button>
            </>
          )}
        </>
      }
    >
      <aside className="callout" aria-label="Google cloud data use" data-testid="cloud-provider-data-use">
        <strong>Google cloud data use</strong>
        <span>
          Data handling depends on the project's billing setup. Unpaid Gemini Developer API requests
          and replies are used to improve Google products and may be read by human reviewers. Do not
          send personal, sensitive or confidential information through an unpaid project. Paid-service
          terms differ: prompts and replies are not used for product improvement, but limited
          safety-related retention still applies.{' '}
          <a href="https://aistudio.google.com/docs/terms" target="_blank" rel="noopener noreferrer">
            Read Google's data-use terms.
          </a>
        </span>
      </aside>

      <section className="approval-step" aria-labelledby="approval-step-choose">
        <div className="approval-step-head">
          <div>
            <h3 className="approval-step-title" id="approval-step-choose">
              Choose what to send
            </h3>
            <p className="field-hint">
              Only items you confirmed can be chosen. Nothing is selected for you. Suggestions,
              rejected items and anything you leave unticked stay on this device.
            </p>
          </div>
          <div className="inline-actions">
            <button
              type="button"
              className="btn"
              disabled={eligibleRecords.length === 0 || isPending}
              onClick={() =>
                onMutateCloudDraft((prev) => ({ ...prev, selectedRecordIds: [...eligibleIds] }))
              }
              data-testid="cloud-select-all-btn"
            >
              Select all {eligibleRecords.length}
            </button>
            <button
              type="button"
              className="btn btn--quiet"
              disabled={cloudDraftState.selectedRecordIds.length === 0 || isPending}
              onClick={() => onMutateCloudDraft((prev) => ({ ...prev, selectedRecordIds: [] }))}
              data-testid="cloud-clear-selection-btn"
            >
              Clear
            </button>
          </div>
        </div>

        {eligibleRecords.length === 0 ? (
          <div className="callout" data-testid="cloud-no-eligible-items">
            There is nothing to send yet. Confirm at least one item in Review first.
          </div>
        ) : (
          <div className="approval-list">
            {eligibleRecords.map((rec) => {
              const checked = selectedSet.has(rec.id);
              const src = sourcesById.get(rec.sourceId);
              const override = cloudDraftState.itemOverrides[rec.id];
              const isEditing = editingItemId === rec.id && checked;
              const edited = Boolean(
                override && (override.statement !== undefined || override.quotation !== undefined),
              );

              return (
                <div key={rec.id} className={`approval-item ${checked ? 'approval-item--selected' : ''}`}>
                  <div className="approval-item-row">
                    <label className="check-row" style={{ flex: 1, minWidth: 0 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isPending}
                        onChange={() => toggleRecord(rec.id)}
                        data-testid={`cloud-select-record-${rec.id}`}
                      />
                      <span className="approval-item-text">
                        <span style={{ fontWeight: 500 }}>{override?.statement ?? rec.statement}</span>
                        <span className="field-hint">
                          {formatRecordTypeLabel(rec.type)} from {src?.title ?? 'a source'}
                          {edited ? ' (edited for sending)' : ''}
                        </span>
                      </span>
                    </label>
                    {checked && (
                      <button
                        type="button"
                        className="btn btn--quiet"
                        disabled={isPending}
                        onClick={() => setEditingItemId(isEditing ? null : rec.id)}
                      >
                        {isEditing ? 'Done' : 'Edit for sending'}
                      </button>
                    )}
                  </div>

                  {isEditing && (
                    <div className="approval-item-edit">
                      <div className="field">
                        <label className="field-label" htmlFor={`pkt-stmt-${rec.id}`}>
                          Statement as sent
                        </label>
                        <input
                          id={`pkt-stmt-${rec.id}`}
                          type="text"
                          className="input"
                          value={override?.statement ?? rec.statement}
                          onChange={(e) => updateOverride(rec.id, { statement: e.target.value })}
                        />
                      </div>
                      {cloudDraftState.includeQuotations && (
                        <div className="field">
                          <label className="field-label" htmlFor={`pkt-quote-${rec.id}`}>
                            Quotation as sent
                          </label>
                          <textarea
                            id={`pkt-quote-${rec.id}`}
                            className="textarea"
                            style={{ minHeight: 60 }}
                            value={override?.quotation ?? rec.quotation}
                            onChange={(e) => updateOverride(rec.id, { quotation: e.target.value })}
                          />
                        </div>
                      )}
                      <span className="field-hint">
                        Edits here change only what is sent. Your confirmed item stays as it is.
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="approval-options">
          <label className="check-row">
            <input
              type="checkbox"
              checked={cloudDraftState.includeQuotations}
              disabled={isPending}
              onChange={(e) =>
                onMutateCloudDraft((prev) => ({ ...prev, includeQuotations: e.target.checked }))
              }
              data-testid="cloud-include-quotes-checkbox"
            />
            <span>Include the supporting quotations</span>
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={cloudDraftState.includeSourceTitles}
              disabled={isPending}
              onChange={(e) =>
                onMutateCloudDraft((prev) => ({ ...prev, includeSourceTitles: e.target.checked }))
              }
              data-testid="cloud-include-titles-checkbox"
            />
            <span>Include source titles</span>
          </label>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="packet-goal-input">
            Goal as sent
          </label>
          <input
            id="packet-goal-input"
            type="text"
            className="input"
            disabled={isPending}
            value={cloudDraftState.goalOverride ?? workspace.goal}
            onChange={(e) => onMutateCloudDraft((prev) => ({ ...prev, goalOverride: e.target.value }))}
            data-testid="packet-goal-input"
          />
          {cloudDraftState.goalOverride !== null &&
            cloudDraftState.goalOverride !== workspace.goal && (
              <span className="field-hint">
                Edited for sending only.{' '}
                <button
                  type="button"
                  className="btn btn--link"
                  onClick={() => onMutateCloudDraft((prev) => ({ ...prev, goalOverride: null }))}
                >
                  Use the project goal
                </button>
              </span>
            )}
        </div>

        <details className="details">
          <summary>Instructions sent with it</summary>
          <div className="field" style={{ marginTop: 8 }}>
            <label className="sr-only" htmlFor="packet-instructions-input">
              Instructions sent to the model
            </label>
            <textarea
              id="packet-instructions-input"
              className="textarea"
              disabled={isPending}
              value={cloudDraftState.customInstructions}
              onChange={(e) =>
                onMutateCloudDraft((prev) => ({ ...prev, customInstructions: e.target.value }))
              }
              data-testid="packet-instructions-input"
            />
            {cloudDraftState.customInstructions !== DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS && (
              <span className="field-hint">
                <button
                  type="button"
                  className="btn btn--link"
                  onClick={() =>
                    onMutateCloudDraft((prev) => ({
                      ...prev,
                      customInstructions: DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
                    }))
                  }
                >
                  Restore the default instructions
                </button>
              </span>
            )}
          </div>
        </details>
      </section>

      <section className="approval-step" aria-labelledby="approval-step-read">
        <div className="approval-step-head">
          <div>
            <h3 className="approval-step-title" id="approval-step-read">
              This content will be sent to the cloud model.
            </h3>
            <p className="field-hint">
              This is the complete text of the request, {exactPrompt.length.toLocaleString('en-US')}{' '}
              characters, sent to {cloudModelName} through Firebase AI Logic. Once sent it cannot be
              recalled.
            </p>
          </div>
        </div>

        <pre className="md-pre md-pre--inset" data-testid="exact-outgoing-prompt-preview" tabIndex={0}>
          {exactPrompt}
        </pre>

        {patternWarnings.length > 0 && (
          <div className="callout callout--warning" data-testid="sensitive-pattern-warnings">
            <strong>Worth a second look</strong>
            <ul>
              {patternWarnings.map((w) => (
                <li key={`${w.kind}-${w.matchPreview}`}>{w.message}</li>
              ))}
            </ul>
            <span>
              This check only spots a few common patterns. It does not find everything sensitive and
              it does not make the content anonymous. Read the text yourself before approving.
            </span>
          </div>
        )}

        {!cloudConfigured && (
          <div className="callout callout--warning" data-testid="cloud-not-configured-callout">
            <div className="callout-row">
              <span>
                {cloudConfigIssue ?? 'Cloud suggestions are not set up in this build.'} You can
                still read and approve the content, but it cannot be sent.
              </span>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onClose();
                  onOpenCloudSettings();
                }}
              >
                Open cloud settings
              </button>
            </div>
          </div>
        )}

        {cloudConfigured && !online && (
          <div className="callout callout--warning">
            You are offline. The content can be sent when the connection is back. Review, handoff
            and export keep working offline.
          </div>
        )}

        {(localError || (status === 'failed' && cloudDraftState.dispatchError)) && (
          <div className="callout callout--error" role="alert" data-testid="cloud-dispatch-error">
            <strong>Nothing was added to your project.</strong>
            <span>{localError ?? cloudDraftState.dispatchError}</span>
          </div>
        )}

        {status === 'cancelled' && (
          <div className="callout" role="status" data-testid="cloud-dispatch-cancelled">
            {cloudDraftState.dispatchError ?? 'Request cancelled.'}
          </div>
        )}

        {isPending && (
          <div className="callout callout--accent" role="status" data-testid="cloud-dispatch-pending">
            Sending the approved content. App Check verifies this app first, and the text is
            transmitted only after that. Waiting for the reply.
          </div>
        )}

        {status === 'succeeded' && (
          <div className="callout callout--accent" role="status" data-testid="cloud-dispatch-success">
            <strong>
              {completedProposal?.observedInferenceSource === 'IN_CLOUD'
                ? `Processed in the cloud by ${completedProposal.modelName}.`
                : 'Suggestions received.'}
            </strong>
            <span>
              {completedProposal
                ? `${completedProposal.recommendedNextActions.length} suggested next step${completedProposal.recommendedNextActions.length === 1 ? ' was' : 's were'} added to Handoff as suggestions.`
                : 'They were added to Handoff as suggestions.'}{' '}
              Your confirmed items and tasks were not changed.
              {completedProposal && completedProposal.rejectedReferenceCount > 0
                ? ` ${completedProposal.rejectedReferenceCount} reference${completedProposal.rejectedReferenceCount === 1 ? '' : 's'} to items outside the approved content ${completedProposal.rejectedReferenceCount === 1 ? 'was' : 'were'} dropped.`
                : ''}
            </span>
          </div>
        )}
      </section>
    </ModalDialog>
  );
};
