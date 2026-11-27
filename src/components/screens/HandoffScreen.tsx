import React, { useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Sparkles } from 'lucide-react';
import {
  compareManifestJsonWithWorkspace,
  evaluateProposalFreshness,
  evaluateSnapshotFreshness,
  formatHandoffManifestJson,
  formatHandoffMarkdown,
  type FreshnessEvaluation,
  type ManifestComparisonReport,
} from '../../domain/handoff';
import { isRecordBackingEligible } from '../../domain/freshness';
import type {
  CloudContinuationProposal,
  EvidenceRecord,
  HandoffRecordEntry,
  HandoffSnapshot,
  Source,
  SourceRevision,
  Workspace,
} from '../../domain/types';
import { DropdownMenu } from '../primitives/DropdownMenu';
import { TaskCompletionPill } from '../primitives/StatusBadges';

interface HandoffScreenProps {
  readonly workspace: Workspace;
  readonly sources: readonly Source[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisions: readonly SourceRevision[];
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly records: readonly EvidenceRecord[];
  readonly snapshots: readonly HandoffSnapshot[];
  readonly selectedSnapshotId: string | null;
  readonly latestCloudProposal: CloudContinuationProposal | null;
  readonly onSelectSnapshot: (snapshotId: string) => void;
  readonly onUpdateGoal: (nextGoal: string) => Promise<void>;
  readonly onCreateSnapshot: (includeCloudProposal?: boolean) => Promise<HandoffSnapshot>;
  readonly onOpenCloudApproval: () => void;
  readonly onGoToReview: () => void;
  readonly onInspectRecordEvidence: (recordId: string) => void;
  readonly onOpenSource: (sourceId: string) => void;
}

export function triggerBrowserDownload(filename: string, content: string, mimeType: string): void {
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

export const HandoffScreen: React.FC<HandoffScreenProps> = ({
  workspace,
  sources,
  sourcesById,
  revisions,
  revisionsById,
  records,
  snapshots,
  selectedSnapshotId,
  latestCloudProposal,
  onSelectSnapshot,
  onUpdateGoal,
  onCreateSnapshot,
  onOpenCloudApproval,
  onGoToReview,
  onInspectRecordEvidence,
  onOpenSource,
}) => {
  const [viewFormat, setViewFormat] = useState<'document' | 'markdown'>('document');
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState(workspace.goal);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [manifestDiff, setManifestDiff] = useState<ManifestComparisonReport | null>(null);
  const [manifestDiffError, setManifestDiffError] = useState<string | null>(null);

  const compareInputRef = useRef<HTMLInputElement | null>(null);

  const activeSnapshot: HandoffSnapshot | null = useMemo(() => {
    if (snapshots.length === 0) return null;
    if (selectedSnapshotId) {
      return snapshots.find((s) => s.id === selectedSnapshotId) ?? snapshots[0] ?? null;
    }
    return snapshots[0] ?? null;
  }, [selectedSnapshotId, snapshots]);

  const snapshotEvaluation: FreshnessEvaluation | null = useMemo(() => {
    if (!activeSnapshot) return null;
    return evaluateSnapshotFreshness({
      snapshot: activeSnapshot,
      workspace,
      sources,
      revisions,
      records,
    });
  }, [activeSnapshot, records, revisions, sources, workspace]);

  const liveProposalEvaluation: FreshnessEvaluation | null = useMemo(() => {
    const prop = activeSnapshot?.cloudProposal ?? latestCloudProposal;
    if (!prop) return null;
    return evaluateProposalFreshness({
      proposal: prop,
      workspace,
      sources,
      revisions,
      records,
    });
  }, [activeSnapshot?.cloudProposal, latestCloudProposal, records, revisions, sources, workspace]);

  // Live preview fallback when user opens Handoff before clicking Create Handoff Snapshot
  const livePreviewGroups = useMemo(() => {
    const eligibleAccepted = records.filter(
      (r) =>
        r.lifecycleState === 'accepted' &&
        isRecordBackingEligible(r, sourcesById, revisionsById),
    );
    const toPreviewEntry = (r: EvidenceRecord): HandoffRecordEntry => {
      const src = sourcesById.get(r.sourceId);
      const rev = revisionsById.get(r.sourceRevisionId);
      return {
        recordId: r.id,
        type: r.type,
        statement: r.statement,
        rationale: r.rationale,
        sourceId: r.sourceId,
        sourceTitle: src?.title ?? 'Deleted source',
        sourceRevisionId: r.sourceRevisionId,
        sourceRevisionNumber: rev?.revisionNumber ?? 0,
        sourceRevisionHash: rev?.contentHash ?? 'unknown',
        quotation: r.quotation,
        quotationStatus: r.quotationVerification.status,
        supersedesId: r.supersedesId,
        confirmedBy: r.userConfirmation?.actorLabel ?? null,
        confirmedAt: r.userConfirmation?.confirmedAt ?? null,
        taskStatus: r.taskStatus,
        taskConfirmedBy: r.taskConfirmation?.actorLabel ?? null,
        taskConfirmedAt: r.taskConfirmation?.confirmedAt ?? null,
      };
    };

    return {
      decisions: eligibleAccepted.filter((r) => r.type === 'decision').map(toPreviewEntry),
      constraints: eligibleAccepted.filter((r) => r.type === 'constraint').map(toPreviewEntry),
      openTasks: eligibleAccepted
        .filter((r) => r.type === 'task' && r.taskStatus !== 'user_confirmed_complete')
        .map(toPreviewEntry),
      confirmedTasks: eligibleAccepted
        .filter((r) => r.type === 'task' && r.taskStatus === 'user_confirmed_complete')
        .map(toPreviewEntry),
      questions: records
        .filter(
          (r) =>
            r.lifecycleState === 'unresolved' ||
            (r.type === 'question' &&
              r.lifecycleState === 'accepted' &&
              isRecordBackingEligible(r, sourcesById, revisionsById)),
        )
        .map(toPreviewEntry),
      superseded: records.filter((r) => r.lifecycleState === 'superseded').map(toPreviewEntry),
      needsReviewCount: records.filter((r) => r.lifecycleState === 'needs_review').length,
    };
  }, [records, revisionsById, sourcesById]);

  const handleCopyHandoff = async () => {
    let snap = activeSnapshot;
    let evalResult = snapshotEvaluation;
    if (!snap) {
      snap = await onCreateSnapshot(true);
      evalResult = evaluateSnapshotFreshness({
        snapshot: snap,
        workspace,
        sources,
        revisions,
        records,
      });
    }
    const md = formatHandoffMarkdown(snap, evalResult ?? undefined);
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(md);
    }
    setCopiedFeedback(true);
    window.setTimeout(() => setCopiedFeedback(false), 2000);
  };

  const handleDownloadMarkdown = async () => {
    let snap = activeSnapshot;
    let evalResult = snapshotEvaluation;
    if (!snap) {
      snap = await onCreateSnapshot(true);
      evalResult = evaluateSnapshotFreshness({
        snapshot: snap,
        workspace,
        sources,
        revisions,
        records,
      });
    }
    const md = formatHandoffMarkdown(snap, evalResult ?? undefined);
    triggerBrowserDownload(`rebrief-handoff-${snap.id}.md`, md, 'text/markdown;charset=utf-8');
  };

  const handleDownloadJson = async () => {
    let snap = activeSnapshot;
    let evalResult = snapshotEvaluation;
    if (!snap) {
      snap = await onCreateSnapshot(true);
      evalResult = evaluateSnapshotFreshness({
        snapshot: snap,
        workspace,
        sources,
        revisions,
        records,
      });
    }
    const json = formatHandoffManifestJson(snap, evalResult ?? undefined);
    triggerBrowserDownload(`rebrief-manifest-${snap.id}.json`, json, 'application/json;charset=utf-8');
  };

  const renderDocumentEntry = (entry: HandoffRecordEntry) => (
    <li key={entry.recordId} className="handoff-item">
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <span className="handoff-item-statement">{entry.statement}</span>
        {entry.type === 'task' && entry.taskStatus && (
          <TaskCompletionPill status={entry.taskStatus} />
        )}
      </div>
      {entry.rationale && (
        <div className="handoff-item-rationale">{entry.rationale}</div>
      )}
      <button
        type="button"
        className="citation-link-btn"
        onClick={() => onInspectRecordEvidence(entry.recordId)}
        data-testid={`handoff-citation-btn-${entry.recordId}`}
      >
        <span>
          {entry.sourceTitle} · Rev #{entry.sourceRevisionNumber}
        </span>
        <ExternalLink size={11} aria-hidden="true" />
      </button>
    </li>
  );

  const displayedDecisions = activeSnapshot?.activeDecisions ?? livePreviewGroups.decisions;
  const displayedConstraints = activeSnapshot?.activeConstraints ?? livePreviewGroups.constraints;
  const displayedOpenTasks = activeSnapshot?.openTasks ?? livePreviewGroups.openTasks;
  const displayedConfirmedTasks =
    activeSnapshot?.confirmedCompleteTasks ?? livePreviewGroups.confirmedTasks;
  const displayedQuestions = activeSnapshot?.unresolvedQuestions ?? livePreviewGroups.questions;
  const displayedSuperseded = activeSnapshot?.supersededRecords ?? livePreviewGroups.superseded;
  const displayedProposal = activeSnapshot
    ? activeSnapshot.cloudProposal
    : latestCloudProposal && liveProposalEvaluation?.freshness === 'current'
      ? latestCloudProposal
      : latestCloudProposal;

  const markdownPreviewText = useMemo(() => {
    if (!activeSnapshot) return '';
    return formatHandoffMarkdown(activeSnapshot, snapshotEvaluation ?? undefined);
  }, [activeSnapshot, snapshotEvaluation]);

  return (
    <div className="handoff-stage" data-testid="handoff-screen">
      <div className="handoff-container">
        {/* Top Action & View Controls */}
        <div className="handoff-toolbar">
          <div className="segmented-tabs" role="tablist" aria-label="Handoff presentation format">
            <button
              type="button"
              role="tab"
              aria-selected={viewFormat === 'document'}
              className={`seg-tab ${viewFormat === 'document' ? 'seg-tab-active' : ''}`}
              onClick={() => setViewFormat('document')}
              data-testid="handoff-view-document-tab"
            >
              Document
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewFormat === 'markdown'}
              className={`seg-tab ${viewFormat === 'markdown' ? 'seg-tab-active' : ''}`}
              disabled={!activeSnapshot}
              onClick={() => setViewFormat('markdown')}
              data-testid="handoff-view-markdown-tab"
            >
              Raw Markdown
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onOpenCloudApproval}
              data-testid="open-cloud-approval-gate-btn"
            >
              <Sparkles size={14} aria-hidden="true" />
              Suggest next steps
            </button>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void onCreateSnapshot(true)}
              data-testid="create-handoff-snapshot-btn"
            >
              {activeSnapshot ? 'Save new snapshot' : 'Create handoff snapshot'}
            </button>

            <DropdownMenu
              triggerLabel="Download"
              testId="handoff-download-menu-btn"
              items={[
                {
                  id: 'md',
                  label: 'Download Markdown (.md)',
                  description: 'Readable handoff document with current status',
                  testId: 'download-markdown-btn',
                  onSelect: () => {
                    void handleDownloadMarkdown();
                  },
                },
                {
                  id: 'json',
                  label: 'Download JSON manifest (.json)',
                  description: 'Structured snapshot with source SHA-256 hashes',
                  testId: 'download-json-btn',
                  onSelect: () => {
                    void handleDownloadJson();
                  },
                },
              ]}
            />

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleCopyHandoff()}
              data-testid="copy-handoff-btn"
            >
              <Copy size={14} aria-hidden="true" />
              {copiedFeedback ? 'Copied handoff' : 'Copy handoff'}
            </button>
          </div>
        </div>

        {/* Snapshot Freshness / Stale Explanation Callout */}
        {activeSnapshot && snapshotEvaluation ? (
          snapshotEvaluation.freshness === 'current' ? (
            <div
              className="callout-box"
              style={{
                background: 'var(--bg-selected)',
                borderColor: '#bfd3c7',
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
              }}
              data-testid="active-snapshot-status"
            >
              <span>
                <strong>CURRENT SNAPSHOT</strong> · Created{' '}
                {new Date(activeSnapshot.createdAt).toLocaleString()} · Matches current confirmed items, goal, and source revisions.
              </span>
              {snapshots.length > 1 && (
                <select
                  aria-label="Snapshot history"
                  className="select-input"
                  style={{ width: 'auto', minHeight: 30, padding: '3px 8px', fontSize: 12.5 }}
                  value={activeSnapshot.id}
                  onChange={(e) => onSelectSnapshot(e.target.value)}
                  data-testid="snapshot-history-select"
                >
                  {snapshots.map((s, idx) => (
                    <option key={s.id} value={s.id}>
                      Snapshot #{snapshots.length - idx} ({new Date(s.createdAt).toLocaleTimeString()})
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <div className="callout-box callout-warning" data-testid="active-snapshot-status">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <strong>
                  NEEDS REVIEW — STALE SNAPSHOT (Created {new Date(activeSnapshot.createdAt).toLocaleString()})
                </strong>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {snapshots.length > 1 && (
                    <select
                      aria-label="Snapshot history"
                      className="select-input"
                      style={{ width: 'auto', minHeight: 30, padding: '3px 8px', fontSize: 12.5 }}
                      value={activeSnapshot.id}
                      onChange={(e) => onSelectSnapshot(e.target.value)}
                      data-testid="snapshot-history-select"
                    >
                      {snapshots.map((s, idx) => (
                        <option key={s.id} value={s.id}>
                          Snapshot #{snapshots.length - idx} ({new Date(s.createdAt).toLocaleTimeString()})
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ minHeight: 30, padding: '4px 10px', fontSize: 12.5 }}
                    onClick={onGoToReview}
                    data-testid="stale-route-to-review-btn"
                  >
                    Review changed items
                  </button>
                </div>
              </div>
              <div style={{ fontSize: 13 }}>
                Material changes since this snapshot was saved (if you copy or download this historical snapshot, its stale status travels with it):
              </div>
              <ul style={{ margin: '0 0 0 18px', padding: 0, fontSize: 13 }}>
                {snapshotEvaluation.staleReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>
          )
        ) : (
          <div className="callout-box" data-testid="unsaved-handoff-preview-banner">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span>
                <strong>Live handoff preview</strong> · Click <strong>Create handoff snapshot</strong> (or <strong>Copy handoff</strong>) to save an immutable snapshot with source hashes.
              </span>
              {livePreviewGroups.needsReviewCount > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ minHeight: 30, padding: '4px 10px', fontSize: 12.5 }}
                  onClick={onGoToReview}
                >
                  {livePreviewGroups.needsReviewCount} item{livePreviewGroups.needsReviewCount === 1 ? '' : 's'} need review
                </button>
              )}
            </div>
          </div>
        )}

        {/* Main Typeset Document Surface */}
        {viewFormat === 'markdown' && activeSnapshot ? (
          <div className="handoff-paper">
            <pre className="raw-markdown-pre" data-testid="snapshot-markdown-preview">
              {markdownPreviewText}
            </pre>
          </div>
        ) : (
          <article className="handoff-paper" data-testid="handoff-rendered-document">
            <header className="handoff-doc-header">
              <h2 className="handoff-doc-title">{workspace.name} — Session Handoff</h2>
              <div className="handoff-doc-meta">
                <span>
                  {activeSnapshot
                    ? `Snapshot ${activeSnapshot.id} · ${new Date(activeSnapshot.createdAt).toLocaleString()}`
                    : 'Unsaved live preview'}
                </span>
                <span>·</span>
                <span>
                  Copies pasted into external assistants are static and do not update automatically.
                </span>
              </div>
            </header>

            {/* Project Goal */}
            <section className="handoff-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3>Project Goal</h3>
                {!editingGoal && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ minHeight: 28, padding: '2px 8px', fontSize: 12.5 }}
                    onClick={() => {
                      setGoalDraft(workspace.goal);
                      setEditingGoal(true);
                    }}
                    data-testid="edit-goal-btn"
                  >
                    Edit goal
                  </button>
                )}
              </div>

              {editingGoal ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <textarea
                    className="textarea-input"
                    style={{ minHeight: 72 }}
                    value={goalDraft}
                    onChange={(e) => setGoalDraft(e.target.value)}
                    data-testid="handoff-goal-input"
                  />
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setEditingGoal(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        void onUpdateGoal(goalDraft).then(() => setEditingGoal(false));
                      }}
                      data-testid="save-goal-btn"
                    >
                      Save goal
                    </button>
                  </div>
                </div>
              ) : (
                <p style={{ margin: 0, fontSize: 15, color: workspace.goal ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                  {(activeSnapshot ? activeSnapshot.goal : workspace.goal) ||
                    'No project goal recorded yet.'}
                </p>
              )}
            </section>

            {/* Approved Decisions */}
            <section className="handoff-section">
              <h3>Confirmed Decisions ({displayedDecisions.length})</h3>
              {displayedDecisions.length > 0 ? (
                <ul className="handoff-item-list">
                  {displayedDecisions.map(renderDocumentEntry)}
                </ul>
              ) : (
                <p className="field-hint" style={{ margin: 0 }}>
                  No confirmed decisions recorded.
                </p>
              )}
            </section>

            {/* Constraints */}
            <section className="handoff-section">
              <h3>Confirmed Constraints ({displayedConstraints.length})</h3>
              {displayedConstraints.length > 0 ? (
                <ul className="handoff-item-list">
                  {displayedConstraints.map(renderDocumentEntry)}
                </ul>
              ) : (
                <p className="field-hint" style={{ margin: 0 }}>
                  No confirmed constraints recorded.
                </p>
              )}
            </section>

            {/* Open Work */}
            <section className="handoff-section">
              <h3>Open Work ({displayedOpenTasks.length})</h3>
              {displayedOpenTasks.length > 0 ? (
                <ul className="handoff-item-list">
                  {displayedOpenTasks.map(renderDocumentEntry)}
                </ul>
              ) : (
                <p className="field-hint" style={{ margin: 0 }}>
                  No open tasks recorded.
                </p>
              )}
            </section>

            {displayedConfirmedTasks.length > 0 && (
              <section className="handoff-section">
                <h3>Confirmed Complete Tasks ({displayedConfirmedTasks.length})</h3>
                <ul className="handoff-item-list">
                  {displayedConfirmedTasks.map(renderDocumentEntry)}
                </ul>
              </section>
            )}

            {/* Unresolved Questions */}
            <section className="handoff-section">
              <h3>Unresolved Questions ({displayedQuestions.length})</h3>
              {displayedQuestions.length > 0 ? (
                <ul className="handoff-item-list">
                  {displayedQuestions.map(renderDocumentEntry)}
                </ul>
              ) : (
                <p className="field-hint" style={{ margin: 0 }}>
                  No unresolved questions.
                </p>
              )}
            </section>

            {/* Cloud-Generated Suggestions (Visually Distinct & Clearly Labeled) */}
            {displayedProposal && (
              <section
                className="cloud-suggestions-box"
                data-testid="handoff-cloud-suggestions"
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong style={{ fontSize: 14 }}>
                      Suggested next steps (Cloud suggestions — not confirmed decisions)
                    </strong>
                    <div className="field-hint">
                      Generated via Firebase AI Logic ({displayedProposal.modelName}) from approved excerpts only.
                    </div>
                  </div>
                  <span
                    className={`status-pill ${
                      liveProposalEvaluation?.freshness === 'needs_review'
                        ? 'pill-warning'
                        : 'pill-suggested'
                    }`}
                    data-testid="cloud-proposal-freshness-pill"
                  >
                    {liveProposalEvaluation?.freshness === 'needs_review'
                      ? 'Needs review (project changed)'
                      : 'Suggestion'}
                  </span>
                </div>

                {liveProposalEvaluation?.freshness === 'needs_review' && (
                  <div className="callout-box callout-warning">
                    <span>
                      Project inputs changed since this cloud suggestion was generated:{' '}
                      {liveProposalEvaluation.staleReasons.join(' ')}
                    </span>
                  </div>
                )}

                <p style={{ margin: 0, fontSize: 14.5 }}>{displayedProposal.summary}</p>

                {displayedProposal.recommendedNextActions.length > 0 && (
                  <ul className="handoff-item-list">
                    {displayedProposal.recommendedNextActions.map((act, idx) => (
                      <li key={idx} className="handoff-item">
                        <span className="handoff-item-statement">{act.title}</span>
                        <span className="handoff-item-rationale">{act.detail}</span>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {act.referencedRecordIds.map((refId) => (
                            <button
                              key={refId}
                              type="button"
                              className="citation-link-btn"
                              onClick={() => onInspectRecordEvidence(refId)}
                            >
                              Inspect {refId.slice(0, 12)}
                            </button>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* Superseded History */}
            {displayedSuperseded.length > 0 && (
              <section className="handoff-section">
                <h3>Superseded Decisions (Do not re-apply)</h3>
                <ul className="handoff-item-list">
                  {displayedSuperseded.map((s) => (
                    <li key={s.recordId} className="handoff-item">
                      <span style={{ textDecoration: 'line-through', color: 'var(--text-secondary)' }}>
                        {s.statement}
                      </span>
                      <button
                        type="button"
                        className="citation-link-btn"
                        onClick={() => onInspectRecordEvidence(s.recordId)}
                      >
                        {s.sourceTitle} · Rev #{s.sourceRevisionNumber}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Evidence & Source References */}
            <section className="handoff-section">
              <h3>Evidence Sources</h3>
              {(activeSnapshot?.sourceManifest ??
                sources
                  .filter((s) => s.status === 'active')
                  .map((s) => {
                    const rev = revisionsById.get(s.currentRevisionId);
                    return {
                      sourceId: s.id,
                      title: s.title,
                      revisionNumber: rev?.revisionNumber ?? 1,
                      charCount: rev?.charCount ?? 0,
                      recordedDate: s.recordedDate,
                    };
                  })).map((m) => (
                <div
                  key={m.sourceId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '6px 0',
                    borderBottom: '1px solid var(--border-subtle)',
                    fontSize: 13.5,
                  }}
                >
                  <span>
                    <strong>{m.title}</strong> · Rev #{m.revisionNumber} ·{' '}
                    {m.recordedDate ?? 'Date unknown'} ({m.charCount.toLocaleString()} chars)
                  </span>
                  <button
                    type="button"
                    className="citation-link-btn"
                    onClick={() => onOpenSource(m.sourceId)}
                    data-testid={`handoff-open-source-${m.sourceId}`}
                  >
                    Read source
                  </button>
                </div>
              ))}
            </section>

            {/* Hidden Markdown hook for tests inspecting markdown text directly while in document view?
                No—let's keep Raw Markdown tab clean and expose snapshot-markdown-preview when switched OR via details! */}
            {activeSnapshot && (
              <details className="technical-details">
                <summary>Snapshot integrity &amp; raw Markdown preview</summary>
                <dl className="tech-dl" style={{ marginBottom: 10 }}>
                  <dt>Snapshot ID</dt>
                  <dd>{activeSnapshot.id}</dd>
                  <dt>Content SHA-256</dt>
                  <dd>{activeSnapshot.snapshotHash}</dd>
                </dl>
                <pre className="raw-markdown-pre" data-testid="snapshot-markdown-preview">
                  {markdownPreviewText}
                </pre>
              </details>
            )}
          </article>
        )}

        {/* Secondary Tool: Compare Previous JSON Export */}
        <section className="callout-box" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
          <div>
            <strong style={{ fontSize: 13.5 }}>Compare against a previous handoff export</strong>
            <div className="field-hint">
              Import an earlier Rebrief <code>.json</code> manifest to see which sources, tasks, or decisions changed.
            </div>
          </div>
          <div>
            <input
              ref={compareInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              data-testid="compare-manifest-file-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setManifestDiffError(null);
                void file.text().then((raw) => {
                  try {
                    const diff = compareManifestJsonWithWorkspace({
                      rawManifestJson: raw,
                      workspace,
                      sources,
                      revisions,
                      records,
                    });
                    setManifestDiff(diff);
                  } catch (err) {
                    setManifestDiffError(err instanceof Error ? err.message : String(err));
                  }
                });
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => compareInputRef.current?.click()}
              data-testid="compare-manifest-btn"
            >
              Compare .json manifest
            </button>
          </div>
        </section>

        {manifestDiffError && (
          <div className="callout-box callout-error">{manifestDiffError}</div>
        )}

        {manifestDiff && (
          <div className="callout-box" data-testid="manifest-comparison-report">
            <strong>
              Changes since snapshot {manifestDiff.baselineSnapshotId} (
              {new Date(manifestDiff.baselineCreatedAt).toLocaleString()})
            </strong>
            <ul style={{ margin: '0 0 0 18px', padding: 0, fontSize: 13.5 }}>
              {manifestDiff.goalChanged && <li>Project goal changed.</li>}
              {manifestDiff.changedSources.map((cs) => (
                <li key={cs.sourceId}>
                  Source “{cs.title}”: <strong>{cs.status.replace(/_/g, ' ')}</strong>
                </li>
              ))}
              {manifestDiff.newSourcesCount > 0 && (
                <li>{manifestDiff.newSourcesCount} new active source(s) added.</li>
              )}
              {manifestDiff.addedAcceptedStatements.map((s, i) => (
                <li key={`add-${i}`}>Added confirmed item: “{s}”</li>
              ))}
              {manifestDiff.removedOrSupersededStatements.map((s, i) => (
                <li key={`rem-${i}`}>Removed or superseded: “{s}”</li>
              ))}
              {manifestDiff.changedTaskStatements.map((s, i) => (
                <li key={`tsk-${i}`}>Task status changed: “{s}”</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};
