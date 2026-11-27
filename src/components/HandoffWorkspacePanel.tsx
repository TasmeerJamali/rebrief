import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Cloud,
  Copy,
  Download,
  FileJson,
  FileText,
  Lock,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  createApprovalPacket,
  DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
  renderApprovedPrompt,
  scanSensitivePatterns,
} from '../domain/approvalPacket';
import {
  compareManifestJsonWithWorkspace,
  evaluateSnapshotFreshness,
  formatHandoffManifestJson,
  formatHandoffMarkdown,
  type ManifestComparisonReport,
} from '../domain/handoff';
import type {
  ApprovalPacket,
  CloudContinuationProposal,
  EvidenceRecord,
  HandoffSnapshot,
  OutgoingPacketDraft,
  OutgoingPacketItem,
  Source,
  SourceRevision,
  Workspace,
} from '../domain/types';

interface HandoffWorkspacePanelProps {
  workspace: Workspace;
  sources: readonly Source[];
  sourcesById: ReadonlyMap<string, Source>;
  revisionsById: ReadonlyMap<string, SourceRevision>;
  records: readonly EvidenceRecord[];
  snapshots: readonly HandoffSnapshot[];
  latestCloudProposal: CloudContinuationProposal | null;
  actorLabel: string;
  cloudConfigured: boolean;
  runningCloudSynthesis: boolean;
  cloudError: string | null;
  onUpdateGoal: (nextGoal: string) => Promise<void>;
  onCreateHandoffSnapshot: (includeCloudProposal: boolean) => Promise<HandoffSnapshot>;
  onRunCloudSynthesis: (
    packet: ApprovalPacket,
    currentDraft: OutgoingPacketDraft,
  ) => Promise<void>;
  onCancelCloudSynthesis: () => void;
}

function triggerLocalDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const HandoffWorkspacePanel: React.FC<HandoffWorkspacePanelProps> = ({
  workspace,
  sources,
  sourcesById,
  revisionsById,
  records,
  snapshots,
  latestCloudProposal,
  actorLabel,
  cloudConfigured,
  runningCloudSynthesis,
  cloudError,
  onUpdateGoal,
  onCreateHandoffSnapshot,
  onRunCloudSynthesis,
  onCancelCloudSynthesis,
}) => {
  const [goalDraft, setGoalDraft] = useState(workspace.goal);
  const [showCloudGate, setShowCloudGate] = useState(false);
  const [includeCloudInSnapshot, setIncludeCloudInSnapshot] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(
    snapshots[0]?.id ?? null,
  );
  const [manifestDiff, setManifestDiff] = useState<ManifestComparisonReport | null>(null);
  const [manifestDiffError, setManifestDiffError] = useState<string | null>(null);

  // Cloud Packet Builder State (strictly accepted records only)
  const acceptedRecords = useMemo(
    () =>
      records.filter((r) => {
        if (r.lifecycleState !== 'accepted') return false;
        const s = sourcesById.get(r.sourceId);
        return Boolean(s && s.status === 'active');
      }),
    [records, sourcesById],
  );

  const [selectedPacketRecordIds, setSelectedPacketRecordIds] = useState<Set<string>>(
    () => new Set(acceptedRecords.map((r) => r.id)),
  );
  const [customInstructions, setCustomInstructions] = useState(
    DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
  );
  const [packetGoal, setPacketGoal] = useState(workspace.goal);
  const [editableItems, setEditableItems] = useState<Record<string, OutgoingPacketItem>>({});
  const [approvedPacket, setApprovedPacket] = useState<ApprovalPacket | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);

  useEffect(() => {
    setGoalDraft(workspace.goal);
    setPacketGoal(workspace.goal);
  }, [workspace.id, workspace.goal]);

  useEffect(() => {
    if (snapshots[0] && !selectedSnapshotId) {
      setSelectedSnapshotId(snapshots[0].id);
    }
  }, [snapshots, selectedSnapshotId]);

  // Sync editable items map with currently accepted records
  useEffect(() => {
    setEditableItems((prev) => {
      const next: Record<string, OutgoingPacketItem> = {};
      for (const rec of acceptedRecords) {
        const src = sourcesById.get(rec.sourceId);
        const rev = revisionsById.get(rec.sourceRevisionId);
        if (!src || !rev) continue;
        const existing = prev[rec.id];
        next[rec.id] = existing
          ? {
              ...existing,
              sourceRevisionId: rev.id,
              sourceRevisionHash: rev.contentHash,
            }
          : {
              recordId: rec.id,
              type: rec.type,
              statement: rec.statement,
              rationale: rec.rationale,
              sourceId: src.id,
              sourceRevisionId: rev.id,
              sourceRevisionHash: rev.contentHash,
              sourceTitle: src.title,
              quotation: rec.quotation,
              taskStatus: rec.taskStatus,
            };
      }
      return next;
    });
    setSelectedPacketRecordIds((prev) => {
      const validIds = new Set(acceptedRecords.map((r) => r.id));
      const kept = Array.from(prev).filter((id) => validIds.has(id));
      return kept.length > 0 ? new Set(kept) : validIds;
    });
  }, [acceptedRecords, sourcesById, revisionsById]);

  const currentOutgoingDraft: OutgoingPacketDraft = useMemo(() => {
    const items: OutgoingPacketItem[] = [];
    for (const rec of acceptedRecords) {
      if (!selectedPacketRecordIds.has(rec.id)) continue;
      const item = editableItems[rec.id];
      if (item) {
        items.push(item);
      }
    }
    return {
      workspaceId: workspace.id,
      systemInstructions: customInstructions,
      goal: packetGoal,
      items,
    };
  }, [
    acceptedRecords,
    selectedPacketRecordIds,
    editableItems,
    workspace.id,
    customInstructions,
    packetGoal,
  ]);

  const exactRenderedPrompt = useMemo(
    () => renderApprovedPrompt(currentOutgoingDraft),
    [currentOutgoingDraft],
  );

  const patternWarnings = useMemo(
    () => scanSensitivePatterns(exactRenderedPrompt),
    [exactRenderedPrompt],
  );

  // Editing ANY character after approval immediately invalidates approval in UI
  const isPacketStillValidlyApproved =
    approvedPacket !== null && approvedPacket.renderedPrompt === exactRenderedPrompt;

  const handleApproveOutgoingPacket = async () => {
    setApprovalError(null);
    try {
      const pkt = await createApprovalPacket({
        draft: currentOutgoingDraft,
        approvedBy: actorLabel,
      });
      setApprovedPacket(pkt);
    } catch (err) {
      setApprovalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateSnapshotClick = async () => {
    const snap = await onCreateHandoffSnapshot(includeCloudInSnapshot);
    setSelectedSnapshotId(snap.id);
  };

  const activeSnapshot =
    snapshots.find((s) => s.id === selectedSnapshotId) ?? snapshots[0] ?? null;

  const activeSnapshotLiveFreshness = activeSnapshot
    ? evaluateSnapshotFreshness({
        snapshot: activeSnapshot,
        sources,
        records,
      })
    : null;

  const reconciledSnapshot: HandoffSnapshot | null =
    activeSnapshot && activeSnapshotLiveFreshness
      ? {
          ...activeSnapshot,
          freshness: activeSnapshotLiveFreshness.freshness,
          staleReason: activeSnapshotLiveFreshness.staleReason,
        }
      : null;

  const renderedMarkdown = reconciledSnapshot
    ? formatHandoffMarkdown(reconciledSnapshot)
    : '';

  const handleCopyMarkdown = async (snap: HandoffSnapshot) => {
    const text = formatHandoffMarkdown(snap);
    await navigator.clipboard.writeText(text);
    setCopiedId(snap.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleManifestCompareUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setManifestDiffError(null);
    try {
      const text = await file.text();
      const diff = compareManifestJsonWithWorkspace({
        rawManifestJson: text,
        sources,
        revisions: Array.from(revisionsById.values()),
        records,
      });
      setManifestDiff(diff);
    } catch (err) {
      setManifestDiff(null);
      setManifestDiffError(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = '';
    }
  };

  const needsReviewCount = records.filter((r) => r.lifecycleState === 'needs_review').length;

  return (
    <section className="handoff-panel" aria-label="Prepare Handoff and Cloud Approval">
      <div className="handoff-top-grid">
        <div className="goal-card">
          <div className="label-row-between">
            <h3>Project Goal (Deterministic Handoff Core)</h3>
            {goalDraft !== workspace.goal && (
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => void onUpdateGoal(goalDraft)}
                data-testid="save-goal-btn"
              >
                Save Goal
              </button>
            )}
          </div>
          <textarea
            rows={2}
            value={goalDraft}
            onChange={(e) => setGoalDraft(e.target.value)}
            placeholder="Describe the objective of your next AI coding session..."
            data-testid="workspace-goal-textarea"
          />
          <div className="handoff-summary-pills">
            <span className="status-pill status-accepted">
              ✓ {acceptedRecords.length} Accepted Records
            </span>
            {needsReviewCount > 0 && (
              <span className="status-pill status-review">
                ! {needsReviewCount} Needs Review (Will Mark Snapshot Stale)
              </span>
            )}
          </div>
        </div>

        <div className="handoff-actions-card">
          <h3>Prepare &amp; Export Session Handoff</h3>
          <p className="micro-note">
            Deterministic handoffs work 100% locally/offline. Optionally attach an
            inspected <code>ONLY_IN_CLOUD</code> continuation proposal from approved excerpts.
          </p>

          <div className="diag-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowCloudGate((v) => !v)}
              data-testid="open-cloud-approval-gate-btn"
            >
              <Cloud size={15} aria-hidden="true" />
              {showCloudGate
                ? 'Hide Cloud Approval Packet'
                : 'Review Outgoing Cloud Packet'}
            </button>

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleCreateSnapshotClick()}
              data-testid="create-handoff-snapshot-btn"
            >
              <ClipboardCheck size={15} aria-hidden="true" />
              Create Handoff Snapshot
            </button>

            <label className="btn btn-secondary file-label">
              <FileJson size={15} aria-hidden="true" />
              <span>Compare Prior .json Manifest</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleManifestCompareUpload(e)}
                hidden
                data-testid="compare-manifest-input"
              />
            </label>
          </div>

          {manifestDiffError && (
            <div className="probe-banner probe-error">{manifestDiffError}</div>
          )}

          {manifestDiff && (
            <div className="callout callout-subtle" style={{ marginTop: '0.65rem' }} data-testid="manifest-diff-report">
              <div>
                <strong>
                  Compared against baseline <code>{manifestDiff.baselineSnapshotId}</code>:
                </strong>
                <div className="micro-note">
                  Revised sources:{' '}
                  {manifestDiff.changedSources.filter((s) => s.status === 'revised').length} ·
                  Deleted/missing:{' '}
                  {
                    manifestDiff.changedSources.filter(
                      (s) => s.status === 'deleted_or_missing',
                    ).length
                  }{' '}
                  · New active sources: {manifestDiff.newSourcesCount} · Newly confirmed
                  decisions/constraints: {manifestDiff.addedAcceptedStatements.length} ·
                  Superseded/removed: {manifestDiff.removedOrSupersededStatements.length}
                </div>
              </div>
            </div>
          )}

          {latestCloudProposal && (
            <label className="checkbox-inline" style={{ marginTop: '0.5rem' }}>
              <input
                type="checkbox"
                checked={includeCloudInSnapshot}
                onChange={(e) => setIncludeCloudInSnapshot(e.target.checked)}
              />
              <span>
                Include current advisory cloud proposal in snapshot (
                {latestCloudProposal.freshness === 'current'
                  ? 'Current'
                  : 'Stale — excluded until refreshed'}
                )
              </span>
            </label>
          )}
        </div>
      </div>

      {/* Outgoing Cloud Approval Gate */}
      {showCloudGate && (
        <div className="cloud-gate-card" data-testid="cloud-approval-gate">
          <div className="capability-header">
            <div>
              <span className="eyebrow-tag">
                Explicit Disclosure Boundary · Firebase AI Logic ONLY_IN_CLOUD
              </span>
              <h3>Review &amp; Redact Exact Outgoing Cloud Packet</h3>
              <p className="muted-copy">
                Only checked <strong>Accepted</strong> records appear below. Unselected,
                proposed, or raw source files in IndexedDB are never read by the cloud
                synthesizer. Editing any field immediately invalidates prior approval.
              </p>
            </div>
          </div>

          <div className="cloud-gate-columns">
            <div className="packet-editor-col">
              <label className="field-label">
                <span>Outgoing Instructions (transmitted verbatim)</span>
                <textarea
                  rows={3}
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                  data-testid="packet-instructions-input"
                />
              </label>

              <label className="field-label">
                <span>Outgoing Project Goal (editable/redactable)</span>
                <input
                  type="text"
                  value={packetGoal}
                  onChange={(e) => setPacketGoal(e.target.value)}
                  data-testid="packet-goal-input"
                />
              </label>

              <h4>Select &amp; Redact Accepted Records ({currentOutgoingDraft.items.length} selected)</h4>
              {acceptedRecords.length === 0 ? (
                <p className="micro-note warning-note">
                  Confirm at least one record in the Decision Ledger before building a cloud packet.
                </p>
              ) : (
                <ul className="packet-item-list">
                  {acceptedRecords.map((rec) => {
                    const checked = selectedPacketRecordIds.has(rec.id);
                    const item = editableItems[rec.id];
                    if (!item) return null;

                    return (
                      <li
                        key={rec.id}
                        className={`packet-item-row ${checked ? 'packet-item-checked' : ''}`}
                        data-testid={`packet-item-${rec.id}`}
                      >
                        <label className="checkbox-inline">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedPacketRecordIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(rec.id);
                                else next.delete(rec.id);
                                return next;
                              });
                            }}
                            data-testid={`packet-checkbox-${rec.id}`}
                          />
                          <strong>
                            [{item.type.toUpperCase()}] <code>{rec.id}</code>
                          </strong>
                        </label>

                        {checked && (
                          <div className="packet-item-fields">
                            <label className="field-label">
                              <span>Statement to transmit</span>
                              <input
                                type="text"
                                value={item.statement}
                                onChange={(e) =>
                                  setEditableItems((prev) => ({
                                    ...prev,
                                    [rec.id]: { ...item, statement: e.target.value },
                                  }))
                                }
                                data-testid={`packet-item-statement-${rec.id}`}
                              />
                            </label>
                            <div className="two-col-fields">
                              <label className="field-label">
                                <span>Source Title (clear to omit)</span>
                                <input
                                  type="text"
                                  value={item.sourceTitle ?? ''}
                                  onChange={(e) =>
                                    setEditableItems((prev) => ({
                                      ...prev,
                                      [rec.id]: {
                                        ...item,
                                        sourceTitle: e.target.value || null,
                                      },
                                    }))
                                  }
                                />
                              </label>
                              <label className="field-label">
                                <span>Supporting Quote (clear to omit)</span>
                                <input
                                  type="text"
                                  value={item.quotation ?? ''}
                                  onChange={(e) =>
                                    setEditableItems((prev) => ({
                                      ...prev,
                                      [rec.id]: {
                                        ...item,
                                        quotation: e.target.value || null,
                                      },
                                    }))
                                  }
                                />
                              </label>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="packet-preview-col">
              <div className="label-row-between">
                <h4>Exact Outgoing Model-Input Payload</h4>
                <span className="micro-note">
                  {exactRenderedPrompt.length.toLocaleString()} chars
                </span>
              </div>

              <p className="micro-note">
                Assistive pattern check (heuristic aid only — not automatic anonymization;
                consent depends on the exact text below):
              </p>

              {patternWarnings.length > 0 && (
                <div className="probe-banner probe-error" data-testid="sensitive-pattern-warnings">
                  <ShieldAlert size={16} aria-hidden="true" />
                  <div>
                    <strong>Sensitive-pattern warning ({patternWarnings.length}):</strong>
                    <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem' }}>
                      {patternWarnings.map((w, idx) => (
                        <li key={idx}>{w.message}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <pre
                className="code-preview outgoing-prompt-preview"
                data-testid="exact-outgoing-prompt-preview"
              >
                {exactRenderedPrompt}
              </pre>

              <div className="approval-status-bar" data-testid="packet-approval-status">
                {isPacketStillValidlyApproved && approvedPacket ? (
                  <div className="probe-banner probe-ok">
                    <Lock size={15} aria-hidden="true" />
                    <div>
                      <strong>Immutable ApprovalPacket Bound:</strong>{' '}
                      <code>{approvedPacket.id}</code> · SHA-256{' '}
                      <code>{approvedPacket.packetHash.slice(0, 16)}…</code>
                    </div>
                  </div>
                ) : approvedPacket ? (
                  <div className="probe-banner probe-error">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>
                      Outgoing content was edited after approval — previous ApprovalPacket
                      is invalidated. Re-approve before sending.
                    </span>
                  </div>
                ) : (
                  <p className="micro-note">
                    Step 1: Review the exact payload above and click{' '}
                    <strong>Approve Exact Outgoing Packet</strong>.
                  </p>
                )}
              </div>

              {approvalError && (
                <div className="probe-banner probe-error">{approvalError}</div>
              )}
              {cloudError && (
                <div className="probe-banner probe-error" data-testid="cloud-synthesis-error">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>{cloudError}</span>
                </div>
              )}

              <div className="diag-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleApproveOutgoingPacket()}
                  disabled={currentOutgoingDraft.items.length === 0}
                  data-testid="approve-packet-btn"
                >
                  <Lock size={14} aria-hidden="true" />
                  Approve Exact Outgoing Packet
                </button>

                {runningCloudSynthesis ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={onCancelCloudSynthesis}
                    data-testid="cancel-cloud-synthesis-btn"
                  >
                    <XCircle size={14} aria-hidden="true" />
                    Cancel Cloud Request
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!isPacketStillValidlyApproved || !approvedPacket}
                    onClick={() => {
                      if (approvedPacket) {
                        void onRunCloudSynthesis(approvedPacket, currentOutgoingDraft);
                      }
                    }}
                    title={
                      cloudConfigured
                        ? 'Send approved packet via Firebase AI Logic ONLY_IN_CLOUD'
                        : 'Firebase cloud config not yet set — clicking will verify fail-closed behavior'
                    }
                    data-testid="send-approved-cloud-btn"
                  >
                    <Cloud size={14} aria-hidden="true" />
                    Generate Cloud Continuation (ONLY_IN_CLOUD)
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Advisory Cloud Proposal Card (Strictly Separate from Accepted Ledger) */}
      {latestCloudProposal && (
        <div
          className={`advisory-cloud-card ${latestCloudProposal.freshness === 'needs_review' ? 'advisory-stale' : ''}`}
          data-testid="cloud-proposal-card"
        >
          <div className="label-row-between">
            <div className="badge-cluster">
              <span className="eyebrow-tag">
                Advisory Cloud Continuation Proposal (Does Not Modify Accepted Ledger)
              </span>
              <span
                className={`status-pill ${latestCloudProposal.freshness === 'current' ? 'status-accepted' : 'status-review'}`}
                data-testid="cloud-proposal-freshness"
              >
                {latestCloudProposal.freshness === 'current'
                  ? '✓ Current Proposal'
                  : `! Needs Review (${latestCloudProposal.staleReason ?? 'Source Changed'})`}
              </span>
              <span className="status-pill">
                Observed: <code>{latestCloudProposal.observedInferenceSource}</code> (
                {latestCloudProposal.modelName})
              </span>
            </div>
          </div>

          <p className="proposal-summary">{latestCloudProposal.summary}</p>

          {latestCloudProposal.recommendedNextActions.length > 0 && (
            <div>
              <h4>Suggested Next Actions</h4>
              <ul className="proposal-list">
                {latestCloudProposal.recommendedNextActions.map((act, idx) => (
                  <li key={idx}>
                    <strong>{act.title}:</strong> {act.detail}{' '}
                    <span className="micro-note">
                      (Refs: {act.referencedRecordIds.join(', ')})
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {latestCloudProposal.openRisksAndQuestions.length > 0 && (
            <div>
              <h4>Flagged Open Risks &amp; Questions</h4>
              <ul className="proposal-list">
                {latestCloudProposal.openRisksAndQuestions.map((risk, idx) => (
                  <li key={idx}>
                    <strong>{risk.title}:</strong> {risk.detail}{' '}
                    <span className="micro-note">
                      (Refs: {risk.referencedRecordIds.join(', ')})
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {latestCloudProposal.validationNotes.length > 0 && (
            <details className="micro-note">
              <summary>
                Schema &amp; Reference Validation Notes (
                {latestCloudProposal.rejectedReferenceCount} unsupported item(s) rejected)
              </summary>
              <ul>
                {latestCloudProposal.validationNotes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {/* Stored Handoff Snapshots & Local Export */}
      {reconciledSnapshot && (
        <div className="snapshot-export-card" data-testid="snapshot-export-card">
          <div className="snapshot-header-bar">
            <div className="badge-cluster">
              <h3>Handoff Snapshot</h3>
              {snapshots.length > 1 && (
                <select
                  value={reconciledSnapshot.id}
                  onChange={(e) => setSelectedSnapshotId(e.target.value)}
                  aria-label="Select stored snapshot"
                  data-testid="snapshot-history-select"
                >
                  {snapshots.map((s, idx) => {
                    const f = evaluateSnapshotFreshness({ snapshot: s, sources, records });
                    return (
                      <option key={s.id} value={s.id}>
                        #{snapshots.length - idx} · {s.id} (
                        {f.freshness === 'current' ? 'CURRENT' : 'NEEDS REVIEW — STALE'})
                      </option>
                    );
                  })}
                </select>
              )}

              {reconciledSnapshot.freshness === 'current' ? (
                <span
                  className="status-pill status-accepted"
                  data-testid="active-snapshot-status"
                >
                  <CheckCircle2 size={13} aria-hidden="true" /> CURRENT SNAPSHOT
                </span>
              ) : (
                <span
                  className="status-pill status-review"
                  data-testid="active-snapshot-status"
                >
                  <AlertTriangle size={13} aria-hidden="true" /> NEEDS REVIEW — STALE (
                  {reconciledSnapshot.staleReason})
                </span>
              )}
            </div>

            <div className="diag-actions" style={{ marginTop: 0 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleCopyMarkdown(reconciledSnapshot)}
                data-testid="copy-markdown-btn"
              >
                <Copy size={14} aria-hidden="true" />
                {copiedId === reconciledSnapshot.id ? 'Copied!' : 'Copy Markdown'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  triggerLocalDownload(
                    `rebrief-handoff-${reconciledSnapshot.id}.md`,
                    formatHandoffMarkdown(reconciledSnapshot),
                    'text/markdown;charset=utf-8',
                  )
                }
                data-testid="download-markdown-btn"
              >
                <FileText size={14} aria-hidden="true" />
                Export .md
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() =>
                  triggerLocalDownload(
                    `rebrief-manifest-${reconciledSnapshot.id}.json`,
                    formatHandoffManifestJson(reconciledSnapshot),
                    'application/json;charset=utf-8',
                  )
                }
                data-testid="download-json-btn"
              >
                <FileJson size={14} aria-hidden="true" />
                <Download size={13} aria-hidden="true" />
                Export .json Manifest
              </button>
            </div>
          </div>

          <p className="micro-note warning-note" data-testid="static-copy-disclaimer">
            Static Export Notice: Copies pasted into another assistant do not update
            themselves if sources later change, and external edits not imported into
            Rebrief remain unknown.
          </p>

          <pre className="code-preview markdown-export-preview" data-testid="snapshot-markdown-preview">
            {renderedMarkdown}
          </pre>
        </div>
      )}
    </section>
  );
};
