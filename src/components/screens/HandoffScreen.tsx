import React, { useMemo, useRef, useState } from 'react';
import { formatDateTime } from '../primitives/format';
import { Copy } from 'lucide-react';
import {
  collectHandoffContent,
  compareManifestJsonWithWorkspace,
  evaluateProposalFreshness,
  evaluateSnapshotFreshness,
  formatHandoffManifestJson,
  formatHandoffMarkdown,
  STATIC_COPY_NOTICE,
  STATUS_LABEL_CURRENT,
  STATUS_LABEL_STALE,
  type FreshnessEvaluation,
  type ManifestComparisonReport,
} from '../../domain/handoff';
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
import { TaskStatus } from '../primitives/StatusBadges';

interface HandoffScreenProps {
  readonly workspace: Workspace;
  readonly sources: readonly Source[];
  readonly revisions: readonly SourceRevision[];
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly records: readonly EvidenceRecord[];
  readonly snapshots: readonly HandoffSnapshot[];
  readonly selectedSnapshotId: string | null;
  readonly cloudProposals: readonly CloudContinuationProposal[];
  readonly onSelectSnapshot: (snapshotId: string) => void;
  readonly onUpdateGoal: (nextGoal: string) => Promise<void>;
  readonly onCreateSnapshot: () => Promise<HandoffSnapshot>;
  readonly onOpenCloudApproval: () => void;
  readonly onGoToReview: () => void;
  readonly onInspectRecord: (recordId: string) => void;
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
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}


function shorten(text: string, max = 60): string {
  const clean = text.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 3)}...`;
}

export const HandoffScreen: React.FC<HandoffScreenProps> = ({
  workspace,
  sources,
  revisions,
  revisionsById,
  records,
  snapshots,
  selectedSnapshotId,
  cloudProposals,
  onSelectSnapshot,
  onUpdateGoal,
  onCreateSnapshot,
  onOpenCloudApproval,
  onGoToReview,
  onInspectRecord,
  onOpenSource,
}) => {
  const [viewFormat, setViewFormat] = useState<'document' | 'markdown'>('document');
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState(workspace.goal);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [manifestDiff, setManifestDiff] = useState<ManifestComparisonReport | null>(null);
  const [manifestDiffError, setManifestDiffError] = useState<string | null>(null);
  const compareInputRef = useRef<HTMLInputElement | null>(null);
  const busyRef = useRef(false);

  const activeSnapshot: HandoffSnapshot | null = useMemo(
    () => snapshots.find((s) => s.id === selectedSnapshotId) ?? snapshots[0] ?? null,
    [selectedSnapshotId, snapshots],
  );

  const evaluate = (snap: HandoffSnapshot): FreshnessEvaluation =>
    evaluateSnapshotFreshness({ snapshot: snap, workspace, sources, revisions, records });

  const snapshotEvaluation = useMemo(
    () => (activeSnapshot ? evaluate(activeSnapshot) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeSnapshot, records, revisions, sources, workspace],
  );

  const liveContent = useMemo(
    () => collectHandoffContent({ sources, revisions, records }),
    [records, revisions, sources],
  );

  const latestProposal = cloudProposals[0] ?? null;
  const embeddedProposal = activeSnapshot?.cloudProposal ?? null;
  const separateProposal =
    latestProposal && latestProposal.id !== embeddedProposal?.id ? latestProposal : null;

  const proposalFreshness = (proposal: CloudContinuationProposal): FreshnessEvaluation =>
    evaluateProposalFreshness({ proposal, workspace, sources, revisions, records });

  const recordsById = useMemo(() => new Map(records.map((r) => [r.id, r])), [records]);

  const run = async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** Uses the handoff on screen, saving a first one if none exists yet. */
  const resolveSnapshotForExport = async (): Promise<{
    snap: HandoffSnapshot;
    evaluation: FreshnessEvaluation;
  }> => {
    if (activeSnapshot && snapshotEvaluation) {
      return { snap: activeSnapshot, evaluation: snapshotEvaluation };
    }
    const snap = await onCreateSnapshot();
    return { snap, evaluation: evaluate(snap) };
  };

  const handleCopy = () =>
    run(async () => {
      const { snap, evaluation } = await resolveSnapshotForExport();
      const md = formatHandoffMarkdown(snap, evaluation);
      try {
        await navigator.clipboard.writeText(md);
        setCopyState('copied');
      } catch {
        setCopyState('failed');
      }
      window.setTimeout(() => setCopyState('idle'), 2500);
    });

  const handleDownload = (kind: 'md' | 'json') =>
    run(async () => {
      const { snap, evaluation } = await resolveSnapshotForExport();
      if (kind === 'md') {
        triggerBrowserDownload(
          `rebrief-handoff-${snap.id}.md`,
          formatHandoffMarkdown(snap, evaluation),
          'text/markdown;charset=utf-8',
        );
      } else {
        triggerBrowserDownload(
          `rebrief-manifest-${snap.id}.json`,
          formatHandoffManifestJson(snap, evaluation),
          'application/json;charset=utf-8',
        );
      }
    });

  const shown = activeSnapshot
    ? {
        goal: activeSnapshot.goal,
        decisions: activeSnapshot.activeDecisions,
        constraints: activeSnapshot.activeConstraints,
        openTasks: activeSnapshot.openTasks,
        doneTasks: activeSnapshot.confirmedCompleteTasks,
        questions: activeSnapshot.unresolvedQuestions,
        superseded: activeSnapshot.supersededRecords,
      }
    : {
        goal: workspace.goal,
        decisions: liveContent.activeDecisions,
        constraints: liveContent.activeConstraints,
        openTasks: liveContent.openTasks,
        doneTasks: liveContent.confirmedCompleteTasks,
        questions: liveContent.unresolvedQuestions,
        superseded: liveContent.supersededRecords,
      };

  const shownSources = activeSnapshot
    ? activeSnapshot.sourceManifest.map((m) => ({
        sourceId: m.sourceId,
        title: m.title,
        revisionNumber: m.revisionNumber,
        recordedDate: m.recordedDate,
        charCount: m.charCount,
      }))
    : sources
        .filter((s) => s.status === 'active')
        .map((s) => {
          const rev = revisionsById.get(s.currentRevisionId);
          return {
            sourceId: s.id,
            title: s.title,
            revisionNumber: rev?.revisionNumber ?? 1,
            recordedDate: s.recordedDate,
            charCount: rev?.charCount ?? 0,
          };
        });

  const markdownText = useMemo(
    () => (activeSnapshot ? formatHandoffMarkdown(activeSnapshot, snapshotEvaluation ?? undefined) : ''),
    [activeSnapshot, snapshotEvaluation],
  );

  const isStale = snapshotEvaluation?.freshness === 'needs_review';
  const nothingConfirmed =
    shown.decisions.length + shown.constraints.length + shown.openTasks.length + shown.doneTasks.length + shown.questions.length === 0;

  const renderEntry = (entry: HandoffRecordEntry, struck = false) => (
    <li key={entry.recordId} className="doc-item">
      <span className={`doc-item-statement ${struck ? 'doc-item-statement--struck' : ''}`}>
        {entry.statement}
      </span>
      {entry.type === 'task' && entry.taskStatus && !struck && (
        <TaskStatus status={entry.taskStatus} />
      )}
      {entry.rationale && !struck && <span className="doc-item-why">Why: {entry.rationale}</span>}
      {entry.quotation && !struck && <blockquote className="doc-quote">{entry.quotation}</blockquote>}
      <button
        type="button"
        className="btn btn--link doc-ref"
        onClick={() => onInspectRecord(entry.recordId)}
        data-testid={`handoff-citation-btn-${entry.recordId}`}
      >
        Evidence: {entry.sourceTitle}, revision {entry.sourceRevisionNumber}
      </button>
    </li>
  );

  const renderSection = (
    title: string,
    entries: readonly HandoffRecordEntry[],
    emptyText: string,
    testId?: string,
  ) => (
    <section className="doc-section" data-testid={testId}>
      <div className="doc-section-head">
        <h3 className="doc-section-title">{title}</h3>
        <span className="doc-section-count">{entries.length}</span>
      </div>
      {entries.length > 0 ? (
        <ul className="doc-items">{entries.map((e) => renderEntry(e))}</ul>
      ) : (
        <p className="doc-empty">{emptyText}</p>
      )}
    </section>
  );

  const renderProposal = (proposal: CloudContinuationProposal, placement: 'embedded' | 'separate') => {
    const fresh = proposalFreshness(proposal);
    const stale = fresh.freshness === 'needs_review';
    return (
      <section
        className="doc-suggestions"
        data-testid="handoff-cloud-suggestions"
        aria-label="Suggested next steps from the cloud model"
      >
        <div className="doc-suggestions-head">
          <div>
            <h3 className="doc-suggestions-title">Suggested next steps</h3>
            <p className="field-hint">
              Suggestions from a cloud model, based only on the content you approved for sending.
              They are not confirmed decisions and they changed nothing in your review.
            </p>
          </div>
          <span
            className={`status ${stale ? 'status--review' : 'status--suggested'}`}
            data-testid="cloud-proposal-freshness-pill"
          >
            {stale ? 'Out of date' : 'Suggestion'}
          </span>
        </div>

        <p className="run-receipt" data-testid="cloud-proposal-receipt">
          <span>
            {proposal.observedInferenceSource === 'IN_CLOUD'
              ? 'Processed in the cloud'
              : `Reported source: ${proposal.observedInferenceSource}`}{' '}
            by {proposal.modelName}
          </span>
          <span>{formatDateTime(proposal.createdAt)}</span>
          <span>
            {proposal.includedRecordIds.length} approved item
            {proposal.includedRecordIds.length === 1 ? '' : 's'} sent
          </span>
          {proposal.rejectedReferenceCount > 0 && (
            <span>
              {proposal.rejectedReferenceCount} suggestion reference
              {proposal.rejectedReferenceCount === 1 ? '' : 's'} dropped by validation
            </span>
          )}
        </p>

        {stale && (
          <div className="callout callout--warning" style={{ marginTop: 10 }}>
            <strong>The project changed after these suggestions were generated.</strong>
            <ul>
              {fresh.staleReasons.slice(0, 5).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        )}

        {placement === 'separate' && !stale && activeSnapshot && (
          <div className="callout" style={{ marginTop: 10 }}>
            <div className="callout-row">
              <span>These suggestions are newer than the saved handoff above.</span>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void run(async () => void (await onCreateSnapshot()))}
              >
                Save a new handoff that includes them
              </button>
            </div>
          </div>
        )}

        <p className="doc-text">{proposal.summary}</p>

        {proposal.recommendedNextActions.length > 0 && (
          <ul className="doc-items" style={{ marginTop: 6 }}>
            {proposal.recommendedNextActions.map((act, idx) => (
              <li key={`act-${idx}`} className="doc-item">
                <span className="doc-item-statement">{act.title}</span>
                <span className="doc-item-why">{act.detail}</span>
                {act.referencedRecordIds.map((refId) => {
                  const ref = recordsById.get(refId);
                  return (
                    <button
                      key={refId}
                      type="button"
                      className="btn btn--link doc-ref"
                      onClick={() => onInspectRecord(refId)}
                    >
                      Based on: {ref ? shorten(ref.statement) : refId}
                    </button>
                  );
                })}
              </li>
            ))}
          </ul>
        )}

        {proposal.openRisksAndQuestions.length > 0 && (
          <>
            <p className="section-label" style={{ marginTop: 14 }}>
              Risks and questions it raised
            </p>
            <ul className="doc-items">
              {proposal.openRisksAndQuestions.map((q, idx) => (
                <li key={`risk-${idx}`} className="doc-item">
                  <span className="doc-item-statement">{q.title}</span>
                  <span className="doc-item-why">{q.detail}</span>
                  {q.referencedRecordIds.map((refId) => {
                    const ref = recordsById.get(refId);
                    return (
                      <button
                        key={refId}
                        type="button"
                        className="btn btn--link doc-ref"
                        onClick={() => onInspectRecord(refId)}
                      >
                        Based on: {ref ? shorten(ref.statement) : refId}
                      </button>
                    );
                  })}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    );
  };

  return (
    <div className="handoff" data-testid="handoff-screen">
      <div className="handoff-inner">
        <div className="handoff-toolbar">
          <div className="seg" role="tablist" aria-label="How to show the handoff">
            <button
              type="button"
              role="tab"
              aria-selected={viewFormat === 'document'}
              className="seg-item"
              onClick={() => setViewFormat('document')}
              data-testid="handoff-view-document-tab"
            >
              Document
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewFormat === 'markdown'}
              className="seg-item"
              disabled={!activeSnapshot}
              title={activeSnapshot ? undefined : 'Save the handoff first to see its Markdown.'}
              onClick={() => setViewFormat('markdown')}
              data-testid="handoff-view-markdown-tab"
            >
              Markdown
            </button>
          </div>

          <div className="handoff-toolbar-actions">
            <button
              type="button"
              className="btn"
              onClick={onOpenCloudApproval}
              data-testid="open-cloud-approval-gate-btn"
            >
              Suggest next steps
            </button>
            <DropdownMenu
              trigger="Download"
              ariaLabel="Download the handoff"
              testId="handoff-download-menu-btn"
              disabled={busy}
              items={[
                {
                  id: 'md',
                  label: 'Markdown (.md)',
                  description: 'The readable handoff, ready to paste into another assistant.',
                  testId: 'download-markdown-btn',
                  onSelect: () => void handleDownload('md'),
                },
                {
                  id: 'json',
                  label: 'JSON manifest (.json)',
                  description: 'Structured copy with item references and source hashes.',
                  testId: 'download-json-btn',
                  onSelect: () => void handleDownload('json'),
                },
              ]}
            />
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => void handleCopy()}
              data-testid="copy-handoff-btn"
            >
              <Copy size={14} aria-hidden="true" />
              {copyState === 'copied' ? 'Copied' : 'Copy handoff'}
            </button>
          </div>
        </div>

        {copyState === 'failed' && (
          <div className="callout callout--error" role="alert">
            The browser did not allow copying to the clipboard. Use Download instead.
          </div>
        )}
        {actionError && (
          <div className="callout callout--error" role="alert" data-testid="handoff-error">
            {actionError}
          </div>
        )}

        {/* Status of what is on screen: draft, current, or stale with the reasons. */}
        {activeSnapshot && snapshotEvaluation ? (
          <div
            className={`handoff-status ${isStale ? 'handoff-status--stale' : 'handoff-status--current'}`}
            data-testid="active-snapshot-status"
            data-freshness={snapshotEvaluation.freshness}
          >
            <div className="callout-row">
              <span>
                <strong>{isStale ? STATUS_LABEL_STALE : STATUS_LABEL_CURRENT}.</strong> Saved{' '}
                {formatDateTime(activeSnapshot.createdAt)}.{' '}
                {isStale
                  ? 'The project changed after this handoff was saved.'
                  : 'It matches your confirmed items, goal and sources.'}
              </span>
              <div className="inline-actions">
                {snapshots.length > 1 && (
                  <select
                    aria-label="Saved handoffs"
                    className="select"
                    style={{ width: 'auto' }}
                    value={activeSnapshot.id}
                    onChange={(e) => onSelectSnapshot(e.target.value)}
                    data-testid="snapshot-history-select"
                  >
                    {snapshots.map((s, idx) => (
                      <option key={s.id} value={s.id}>
                        Handoff {snapshots.length - idx}
                        {idx === 0 ? ' (latest)' : ''}, {formatDateTime(s.createdAt)}
                      </option>
                    ))}
                  </select>
                )}
                {isStale && liveContent.needsReviewCount > 0 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={onGoToReview}
                    data-testid="stale-route-to-review-btn"
                  >
                    Review {liveContent.needsReviewCount} changed item
                    {liveContent.needsReviewCount === 1 ? '' : 's'}
                  </button>
                )}
                {isStale && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void run(async () => void (await onCreateSnapshot()))}
                    data-testid="create-handoff-snapshot-btn"
                  >
                    Save a new handoff
                  </button>
                )}
              </div>
            </div>
            {isStale && (
              <>
                <span>What changed since it was saved:</span>
                <ul data-testid="stale-reasons-list">
                  {snapshotEvaluation.staleReasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                <span>
                  The saved content below is kept as it was. If you copy or download it, this stale
                  notice goes with it.
                </span>
              </>
            )}
          </div>
        ) : (
          <div className="handoff-status" data-testid="unsaved-handoff-preview-banner">
            <div className="callout-row">
              <span>
                <strong>Draft.</strong> This is built from what you have confirmed so far. Saving
                fixes it as a handoff you can copy or download.
                {liveContent.needsReviewCount > 0
                  ? ` ${liveContent.needsReviewCount} item${liveContent.needsReviewCount === 1 ? ' is' : 's are'} still waiting for change review and ${liveContent.needsReviewCount === 1 ? 'is' : 'are'} left out.`
                  : ''}
              </span>
              <div className="inline-actions">
                {liveContent.needsReviewCount > 0 && (
                  <button type="button" className="btn" onClick={onGoToReview}>
                    Review changed items
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void run(async () => void (await onCreateSnapshot()))}
                  data-testid="create-handoff-snapshot-btn"
                >
                  Save handoff
                </button>
              </div>
            </div>
          </div>
        )}

        {viewFormat === 'markdown' && activeSnapshot ? (
          <pre className="md-pre" data-testid="snapshot-markdown-preview">
            {markdownText}
          </pre>
        ) : (
          <article className="doc" data-testid="handoff-rendered-document">
            <header>
              <h2 className="doc-title">Handoff: {workspace.name}</h2>
              <p className="doc-meta">
                {activeSnapshot
                  ? `Saved ${formatDateTime(activeSnapshot.createdAt)}`
                  : 'Draft, not saved yet'}
                {workspace.isSampleWorkspace ? '. Synthetic sample project, fictional content.' : '.'}
              </p>
            </header>

            <section className="doc-section">
              <div className="doc-section-head">
                <h3 className="doc-section-title">Goal</h3>
                {!editingGoal && (
                  <button
                    type="button"
                    className="btn btn--link"
                    onClick={() => {
                      setGoalDraft(workspace.goal);
                      setEditingGoal(true);
                    }}
                    data-testid="edit-goal-btn"
                  >
                    {workspace.goal ? 'Edit goal' : 'Add a goal'}
                  </button>
                )}
              </div>
              {editingGoal ? (
                <div className="form-stack" style={{ marginTop: 10 }}>
                  <label className="sr-only" htmlFor="handoff-goal-input">
                    Project goal
                  </label>
                  <textarea
                    id="handoff-goal-input"
                    className="textarea"
                    value={goalDraft}
                    placeholder="What should the next session achieve?"
                    onChange={(e) => setGoalDraft(e.target.value)}
                    data-testid="handoff-goal-input"
                  />
                  <div className="form-actions">
                    <button type="button" className="btn btn--quiet" onClick={() => setEditingGoal(false)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn--primary"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await onUpdateGoal(goalDraft);
                          setEditingGoal(false);
                        })
                      }
                      data-testid="save-goal-btn"
                    >
                      Save goal
                    </button>
                  </div>
                </div>
              ) : shown.goal ? (
                <p className="doc-text" data-testid="handoff-goal-text">
                  {shown.goal}
                </p>
              ) : (
                <p className="doc-empty">No goal recorded.</p>
              )}
            </section>

            {nothingConfirmed && (
              <div className="callout" style={{ marginTop: 24 }}>
                <div className="callout-row">
                  <span>
                    Nothing is confirmed yet, so this handoff is empty. Confirm items in Review and
                    they appear here.
                  </span>
                  <button type="button" className="btn" onClick={onGoToReview}>
                    Go to Review
                  </button>
                </div>
              </div>
            )}

            {renderSection('Confirmed decisions', shown.decisions, 'None confirmed.', 'handoff-decisions')}
            {renderSection('Constraints', shown.constraints, 'None confirmed.', 'handoff-constraints')}
            {renderSection('Open work', shown.openTasks, 'No open tasks recorded.', 'handoff-open-work')}
            {shown.doneTasks.length > 0 &&
              renderSection(
                'Completed work (confirmed by a person, not tested by this app)',
                shown.doneTasks,
                '',
                'handoff-done-work',
              )}
            {renderSection(
              'Unresolved questions',
              shown.questions,
              'None recorded.',
              'handoff-unresolved',
            )}

            {shown.superseded.length > 0 && (
              <section className="doc-section" data-testid="handoff-superseded">
                <div className="doc-section-head">
                  <h3 className="doc-section-title">Superseded (history only, do not re-apply)</h3>
                  <span className="doc-section-count">{shown.superseded.length}</span>
                </div>
                <ul className="doc-items">{shown.superseded.map((e) => renderEntry(e, true))}</ul>
              </section>
            )}

            {activeSnapshot
              ? embeddedProposal && renderProposal(embeddedProposal, 'embedded')
              : latestProposal && renderProposal(latestProposal, 'embedded')}

            <section className="doc-section">
              <div className="doc-section-head">
                <h3 className="doc-section-title">Sources</h3>
                <span className="doc-section-count">{shownSources.length}</span>
              </div>
              {shownSources.length === 0 ? (
                <p className="doc-empty">No sources.</p>
              ) : (
                <div style={{ marginTop: 4 }}>
                  {shownSources.map((m) => (
                    <div key={m.sourceId} className="doc-source-row">
                      <span>
                        {m.title}, revision {m.revisionNumber},{' '}
                        {m.recordedDate ? `dated ${m.recordedDate}` : 'date unknown'}
                      </span>
                      <button
                        type="button"
                        className="btn btn--link"
                        onClick={() => onOpenSource(m.sourceId)}
                        data-testid={`handoff-open-source-${m.sourceId}`}
                      >
                        Read source
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <p className="field-hint" style={{ marginTop: 24 }}>
              {STATIC_COPY_NOTICE}
            </p>

            {activeSnapshot && (
              <details className="details" style={{ marginTop: 14 }}>
                <summary>Technical details</summary>
                <dl className="kv">
                  <dt>Snapshot ID</dt>
                  <dd className="mono">{activeSnapshot.id}</dd>
                  <dt>Content hash</dt>
                  <dd className="mono" data-testid="snapshot-hash">
                    {activeSnapshot.snapshotHash}
                  </dd>
                  <dt>Source hashes</dt>
                  <dd className="mono">
                    {activeSnapshot.sourceManifest.map((m) => (
                      <div key={m.sourceId}>
                        rev {m.revisionNumber}: {m.contentHash}
                      </div>
                    ))}
                  </dd>
                </dl>
              </details>
            )}
          </article>
        )}

        {activeSnapshot && separateProposal && renderProposal(separateProposal, 'separate')}

        <section className="secondary-tool">
          <div style={{ minWidth: 0, flex: '1 1 300px' }}>
            <strong>Compare with an earlier export</strong>
            <div className="field-hint">
              Choose a JSON manifest you downloaded before to see what changed since. Nothing is
              imported or changed.
            </div>
          </div>
          <input
            ref={compareInputRef}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="compare-manifest-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setManifestDiffError(null);
              setManifestDiff(null);
              void file
                .text()
                .then((raw) =>
                  setManifestDiff(
                    compareManifestJsonWithWorkspace({
                      rawManifestJson: raw,
                      workspace,
                      sources,
                      revisions,
                      records,
                    }),
                  ),
                )
                .catch((err: unknown) =>
                  setManifestDiffError(err instanceof Error ? err.message : String(err)),
                );
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => compareInputRef.current?.click()}
            data-testid="compare-manifest-btn"
          >
            Choose manifest
          </button>
        </section>

        {manifestDiffError && (
          <div className="callout callout--error" role="alert">
            {manifestDiffError}
          </div>
        )}

        {manifestDiff && (
          <div className="callout" data-testid="manifest-comparison-report">
            <strong>
              Compared with the export saved {formatDateTime(manifestDiff.baselineCreatedAt)}
            </strong>
            {!manifestDiff.goalChanged &&
            manifestDiff.changedSources.every((c) => c.status === 'unchanged') &&
            manifestDiff.newSourcesCount === 0 &&
            manifestDiff.addedAcceptedStatements.length === 0 &&
            manifestDiff.removedOrSupersededStatements.length === 0 &&
            manifestDiff.changedTaskStatements.length === 0 ? (
              <span>No differences found in goal, sources, decisions, constraints or tasks.</span>
            ) : (
              <ul>
                {manifestDiff.goalChanged && <li>The goal changed.</li>}
                {manifestDiff.changedSources
                  .filter((c) => c.status !== 'unchanged')
                  .map((c) => (
                    <li key={c.sourceId}>
                      Source "{c.title}" {c.status === 'revised' ? 'was replaced' : 'was deleted'}.
                    </li>
                  ))}
                {manifestDiff.newSourcesCount > 0 && (
                  <li>
                    {manifestDiff.newSourcesCount} source{manifestDiff.newSourcesCount === 1 ? ' was' : 's were'} added.
                  </li>
                )}
                {manifestDiff.addedAcceptedStatements.map((s) => (
                  <li key={`add-${s}`}>Now confirmed: "{s}"</li>
                ))}
                {manifestDiff.removedOrSupersededStatements.map((s) => (
                  <li key={`rem-${s}`}>No longer confirmed: "{s}"</li>
                ))}
                {manifestDiff.changedTaskStatements.map((s) => (
                  <li key={`task-${s}`}>Task changed: "{s}"</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
