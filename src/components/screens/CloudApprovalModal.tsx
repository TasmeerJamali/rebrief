import React, { useEffect, useMemo, useState } from 'react';
import {
  renderApprovedPrompt,
  scanSensitivePatterns,
  verifyApprovalPacketIntegrity,
} from '../../domain/approvalPacket';
import { isRecordBackingEligible } from '../../domain/freshness';
import type {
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
  readonly cloudConfigured: boolean;
  readonly onClose: () => void;
  readonly onOpenCloudSettings: () => void;
  readonly onMutateCloudDraft: (
    updater: (
      prev: ProjectCloudDraftState,
      eligibleIds: readonly string[],
    ) => ProjectCloudDraftState,
  ) => void;
  readonly onApproveDraft: () => Promise<unknown>;
  readonly onSendToCloud: () => Promise<void>;
  readonly onCancelCloud: () => void;
}

export const CloudApprovalModal: React.FC<CloudApprovalModalProps> = ({
  open,
  workspace,
  records,
  sourcesById,
  revisionsById,
  cloudDraftState,
  outgoingDraft,
  cloudConfigured,
  onClose,
  onOpenCloudSettings,
  onMutateCloudDraft,
  onApproveDraft,
  onSendToCloud,
  onCancelCloud,
}) => {
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [packetValidNow, setPacketValidNow] = useState(false);
  const [editedSinceApproval, setEditedSinceApproval] = useState(false);
  const [hadApprovalInSession, setHadApprovalInSession] = useState(false);
  const [localApprovalError, setLocalApprovalError] = useState<string | null>(null);

  const eligibleConfirmedRecords = useMemo(
    () =>
      records.filter(
        (r) =>
          r.lifecycleState === 'accepted' &&
          isRecordBackingEligible(r, sourcesById, revisionsById),
      ),
    [records, revisionsById, sourcesById],
  );

  const selectedSet = useMemo(
    () => new Set(cloudDraftState.selectedRecordIds),
    [cloudDraftState.selectedRecordIds],
  );

  const exactRenderedPrompt = useMemo(
    () => renderApprovedPrompt(outgoingDraft),
    [outgoingDraft],
  );

  const patternWarnings = useMemo(
    () => scanSensitivePatterns(exactRenderedPrompt),
    [exactRenderedPrompt],
  );

  // Re-verify immutable packet integrity whenever draft or packet changes
  useEffect(() => {
    let active = true;
    const pkt = cloudDraftState.approvedPacket;
    if (!pkt) {
      setPacketValidNow(false);
      setEditedSinceApproval(hadApprovalInSession);
      return;
    }
    setHadApprovalInSession(true);
    verifyApprovalPacketIntegrity(pkt, outgoingDraft)
      .then(() => {
        if (active) {
          setPacketValidNow(true);
          setEditedSinceApproval(false);
        }
      })
      .catch(() => {
        if (active) {
          setPacketValidNow(false);
          setEditedSinceApproval(true);
        }
      });
    return () => {
      active = false;
    };
  }, [cloudDraftState.approvedPacket, hadApprovalInSession, outgoingDraft]);

  useEffect(() => {
    if (!open) {
      setEditingItemId(null);
      setLocalApprovalError(null);
      if (!cloudDraftState.approvedPacket) {
        setHadApprovalInSession(false);
      }
    }
  }, [cloudDraftState.approvedPacket, open]);

  const toggleRecordSelection = (recId: string) => {
    onMutateCloudDraft((prev) => {
      const has = prev.selectedRecordIds.includes(recId);
      const nextIds = has
        ? prev.selectedRecordIds.filter((id) => id !== recId)
        : [...prev.selectedRecordIds, recId];
      return {
        ...prev,
        initialized: true,
        selectedRecordIds: nextIds,
      };
    });
  };

  const updateItemOverride = (recId: string, patch: CloudItemFieldOverride) => {
    onMutateCloudDraft((prev) => ({
      ...prev,
      itemOverrides: {
        ...prev.itemOverrides,
        [recId]: {
          ...(prev.itemOverrides[recId] ?? {}),
          ...patch,
        },
      },
    }));
  };

  const isPending = cloudDraftState.dispatchStatus === 'pending';

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="xl"
      testId="cloud-approval-gate"
      title="Suggest next steps"
      description={`Choose which confirmed items from "${workspace.name}" may be sent to the cloud model, inspect the exact prompt, and approve before sending.`}
    >
      {/* Step 1: Deliberate Selection */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <strong style={{ fontSize: 14 }}>1. Select confirmed items to include</strong>
            <div className="field-hint">
              Unconfirmed suggestions, rejected items, and unselected sources never enter this packet.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ minHeight: 30, padding: '4px 10px', fontSize: 12.5 }}
              disabled={eligibleConfirmedRecords.length === 0 || isPending}
              onClick={() =>
                onMutateCloudDraft((prev, eligibleIds) => ({
                  ...prev,
                  initialized: true,
                  selectedRecordIds: [...eligibleIds],
                }))
              }
              data-testid="cloud-select-all-btn"
            >
              Select all confirmed ({eligibleConfirmedRecords.length})
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ minHeight: 30, padding: '4px 10px', fontSize: 12.5 }}
              disabled={cloudDraftState.selectedRecordIds.length === 0 || isPending}
              onClick={() =>
                onMutateCloudDraft((prev) => ({
                  ...prev,
                  initialized: true,
                  selectedRecordIds: [],
                }))
              }
              data-testid="cloud-clear-selection-btn"
            >
              Clear selection
            </button>
          </div>
        </div>

        {eligibleConfirmedRecords.length === 0 ? (
          <div className="callout-box">
            No confirmed items with active sources yet. Confirm at least one decision, constraint, or task in Review first.
          </div>
        ) : (
          <div
            style={{
              maxHeight: 220,
              overflowY: 'auto',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-app)',
            }}
          >
            {eligibleConfirmedRecords.map((rec) => {
              const checked = selectedSet.has(rec.id);
              const src = sourcesById.get(rec.sourceId);
              const override = cloudDraftState.itemOverrides[rec.id];
              const isEditingThis = editingItemId === rec.id;

              return (
                <div
                  key={rec.id}
                  style={{
                    padding: '8px 12px',
                    borderBottom: '1px solid var(--border-subtle)',
                    background: checked ? 'var(--bg-surface)' : 'transparent',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        cursor: 'pointer',
                        flex: 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isPending}
                        onChange={() => toggleRecordSelection(rec.id)}
                        style={{ marginTop: 3 }}
                        data-testid={`cloud-select-record-${rec.id}`}
                      />
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 500 }}>
                          {override?.statement ?? rec.statement}
                        </span>
                        <span className="field-hint">
                          {formatRecordTypeLabel(rec.type)} · {src?.title ?? 'Source'}
                        </span>
                      </span>
                    </label>

                    {checked && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                        onClick={() =>
                          setEditingItemId(isEditingThis ? null : rec.id)
                        }
                      >
                        {isEditingThis ? 'Done editing' : 'Redact / edit'}
                      </button>
                    )}
                  </div>

                  {checked && isEditingThis && (
                    <div
                      style={{
                        paddingLeft: 24,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div className="field-group">
                        <label className="field-label" htmlFor={`pkt-stmt-${rec.id}`}>
                          Outgoing statement
                        </label>
                        <input
                          id={`pkt-stmt-${rec.id}`}
                          type="text"
                          className="text-input"
                          value={override?.statement ?? rec.statement}
                          onChange={(e) =>
                            updateItemOverride(rec.id, { statement: e.target.value })
                          }
                        />
                      </div>
                      {cloudDraftState.includeQuotations && (
                        <div className="field-group">
                          <label className="field-label" htmlFor={`pkt-quote-${rec.id}`}>
                            Outgoing supporting quotation
                          </label>
                          <textarea
                            id={`pkt-quote-${rec.id}`}
                            className="textarea-input"
                            style={{ minHeight: 64 }}
                            value={override?.quotation ?? rec.quotation}
                            onChange={(e) =>
                              updateItemOverride(rec.id, { quotation: e.target.value })
                            }
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 13 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={cloudDraftState.includeSourceTitles}
              disabled={isPending}
              onChange={(e) =>
                onMutateCloudDraft((prev) => ({
                  ...prev,
                  includeSourceTitles: e.target.checked,
                }))
              }
            />
            <span>Include source titles</span>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={cloudDraftState.includeQuotations}
              disabled={isPending}
              onChange={(e) =>
                onMutateCloudDraft((prev) => ({
                  ...prev,
                  includeQuotations: e.target.checked,
                }))
              }
            />
            <span>Include supporting quotations</span>
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="packet-goal-input">
              Outgoing project goal
            </label>
            <input
              id="packet-goal-input"
              type="text"
              className="text-input"
              disabled={isPending}
              value={cloudDraftState.goalOverride}
              onChange={(e) =>
                onMutateCloudDraft((prev) => ({
                  ...prev,
                  goalOverride: e.target.value,
                }))
              }
              data-testid="packet-goal-input"
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="packet-instructions-input">
              Outgoing model instructions
            </label>
            <input
              id="packet-instructions-input"
              type="text"
              className="text-input"
              disabled={isPending}
              value={cloudDraftState.customInstructions}
              onChange={(e) =>
                onMutateCloudDraft((prev) => ({
                  ...prev,
                  customInstructions: e.target.value,
                }))
              }
              data-testid="packet-instructions-input"
            />
          </div>
        </div>
      </section>

      {/* Step 2: Inspect Exact Outgoing Content & Approve */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 10, borderTop: '1px solid var(--border-subtle)', paddingTop: 14 }}>
        <div>
          <strong style={{ fontSize: 14 }}>This content will be sent to the cloud model.</strong>
          <div className="field-hint">
            Inspect the exact model-input prompt below before approving. Once transmitted to the cloud, data cannot be recalled.
          </div>
        </div>

        {patternWarnings.length > 0 && (
          <div className="callout-box callout-warning" data-testid="sensitive-pattern-warnings">
            <strong>Assistive pattern check ({patternWarnings.length})</strong>
            <ul style={{ margin: '0 0 0 18px', padding: 0 }}>
              {patternWarnings.map((w, i) => (
                <li key={i}>{w.message}</li>
              ))}
            </ul>
            <span style={{ fontSize: 12 }}>
              Pattern warnings highlight common emails, keys, and local URLs as a review aid; they do not guarantee complete redaction or anonymity.
            </span>
          </div>
        )}

        <pre
          className="raw-markdown-pre"
          style={{ maxHeight: 210, overflowY: 'auto' }}
          data-testid="exact-outgoing-prompt-preview"
        >
          {exactRenderedPrompt}
        </pre>

        {/* Approval & Dispatch Status Feedback */}
        <div
          className={`callout-box ${
            packetValidNow
              ? ''
              : editedSinceApproval
                ? 'callout-warning'
                : ''
          }`}
          data-testid="packet-approval-status"
        >
          {packetValidNow && cloudDraftState.approvedPacket ? (
            <span>
              <strong>Content approved</strong> · Bound to SHA-256{' '}
              <code>{cloudDraftState.approvedPacket.packetHash.slice(0, 16)}…</code> ({outgoingDraft.items.length} item
              {outgoingDraft.items.length === 1 ? '' : 's'}).
            </span>
          ) : editedSinceApproval ? (
            <span>
              <strong>Content changed. Review and approve again.</strong>
            </span>
          ) : (
            <span>
              Select confirmed items above and click <strong>Approve this content</strong> before sending.
            </span>
          )}
        </div>

        {!cloudConfigured && (
          <div className="callout-box callout-warning">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span>
                Firebase cloud credentials and App Check are not configured yet. You can still inspect and test approval locally, or configure credentials in Settings → Cloud.
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  onClose();
                  onOpenCloudSettings();
                }}
              >
                Open Cloud settings
              </button>
            </div>
          </div>
        )}

        {(localApprovalError || cloudDraftState.dispatchError) && (
          <div className="callout-box callout-error" role="alert" data-testid="cloud-dispatch-error">
            {localApprovalError ?? cloudDraftState.dispatchError}
          </div>
        )}

        {cloudDraftState.dispatchStatus === 'succeeded' && (
          <div className="callout-box" style={{ background: 'var(--bg-selected)', borderColor: '#bfd3c7' }} data-testid="cloud-dispatch-success">
            Suggestions received from the cloud model and kept separate from your confirmed decisions. Close this dialog to review them in Handoff.
          </div>
        )}

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            disabled={outgoingDraft.items.length === 0 || isPending}
            onClick={() => {
              setLocalApprovalError(null);
              void onApproveDraft().catch((err) => {
                setLocalApprovalError(err instanceof Error ? err.message : String(err));
              });
            }}
            data-testid="approve-packet-btn"
          >
            Approve this content
          </button>

          {isPending ? (
            <button
              type="button"
              className="btn btn-danger"
              onClick={onCancelCloud}
              data-testid="cancel-cloud-btn"
            >
              Cancel request
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!packetValidNow || outgoingDraft.items.length === 0}
              onClick={() => {
                setLocalApprovalError(null);
                void onSendToCloud();
              }}
              data-testid="send-approved-cloud-btn"
            >
              Send to cloud
            </button>
          )}
        </div>
      </section>
    </ModalDialog>
  );
};
