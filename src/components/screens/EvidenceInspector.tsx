import React, { useEffect, useMemo, useState } from 'react';
import { Check, Edit3, GitCompare, MoreHorizontal, X } from 'lucide-react';
import { verifyQuotationAgainstSource } from '../../domain/evidence';
import { isRecordBackingEligible } from '../../domain/freshness';
import type {
  EvidenceRecord,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../../domain/types';
import { DropdownMenu } from '../primitives/DropdownMenu';
import {
  formatRecordTypeLabel,
  LifecyclePill,
  QuoteMatchPill,
  TaskCompletionPill,
} from '../primitives/StatusBadges';
import { PassageContextView } from './PassageContextView';

interface EvidenceInspectorProps {
  readonly record: EvidenceRecord | null;
  readonly allRecords: readonly EvidenceRecord[];
  readonly sources: readonly Source[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly drawerOpenOnCompact: boolean;
  readonly onCloseCompactDrawer: () => void;
  readonly onConfirmRecord: (params: {
    recordId: string;
    editedStatement?: string;
    editedRationale?: string | null;
    editedQuotation?: string;
    rebindSourceId?: string;
    advanceSelection?: boolean;
  }) => Promise<void>;
  readonly onEditRecord: (params: {
    recordId: string;
    statement: string;
    rationale: string | null;
    quotation: string;
    confirmAsWell: boolean;
    rebindSourceId?: string;
  }) => Promise<void>;
  readonly onTransitionRecord: (
    recordId: string,
    targetState: 'rejected' | 'unresolved' | 'proposed',
  ) => Promise<void>;
  readonly onSetTaskCompletion: (
    recordId: string,
    status: TaskCompletionState,
    note?: string | null,
  ) => Promise<void>;
  readonly onOpenComparison: (recordId: string, partnerId?: string | null) => void;
  readonly onJumpToSource: (sourceId: string) => void;
}

export const EvidenceInspector: React.FC<EvidenceInspectorProps> = ({
  record,
  allRecords,
  sources,
  sourcesById,
  revisionsById,
  drawerOpenOnCompact,
  onCloseCompactDrawer,
  onConfirmRecord,
  onEditRecord,
  onTransitionRecord,
  onSetTaskCompletion,
  onOpenComparison,
  onJumpToSource,
}) => {
  const [editing, setEditing] = useState(false);
  const [rebindingDeletedSource, setRebindingDeletedSource] = useState(false);
  const [editStatement, setEditStatement] = useState('');
  const [editRationale, setEditRationale] = useState('');
  const [editQuotation, setEditQuotation] = useState('');
  const [rebindSourceId, setRebindSourceId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeSources = useMemo(
    () => sources.filter((s) => s.status === 'active'),
    [sources],
  );

  useEffect(() => {
    setEditing(false);
    setRebindingDeletedSource(false);
    setFormError(null);
    setBusy(false);
    if (record) {
      setEditStatement(record.statement);
      setEditRationale(record.rationale ?? '');
      setEditQuotation(record.quotation);
      setRebindSourceId(activeSources[0]?.id ?? '');
    }
  }, [activeSources, record]);

  const source = record ? sourcesById.get(record.sourceId) : undefined;
  const recordedRevision = record ? revisionsById.get(record.sourceRevisionId) : undefined;
  const currentSourceRevision =
    source && source.status === 'active'
      ? revisionsById.get(source.currentRevisionId)
      : undefined;

  const currentRevQuoteCheck = useMemo(() => {
    if (!record || !currentSourceRevision) return null;
    return verifyQuotationAgainstSource(currentSourceRevision.content, record.quotation);
  }, [currentSourceRevision, record]);

  if (!record) {
    return (
      <aside
        className={`inspector-pane ${drawerOpenOnCompact ? 'inspector-drawer-open' : ''}`}
        aria-label="Evidence inspector"
      >
        <div className="empty-pane-state" style={{ marginTop: 48 }}>
          <p>Select an item from the review list to inspect its supporting passage and history.</p>
        </div>
      </aside>
    );
  }

  const isSourceDeleted = !source || source.status === 'deleted' || record.staleReason === 'source_deleted';
  const isSourceReplaced =
    !isSourceDeleted &&
    Boolean(
      currentSourceRevision &&
        (record.sourceRevisionId !== currentSourceRevision.id ||
          record.staleReason === 'source_replaced'),
    );

  const canConfirmDirectly =
    !isSourceDeleted &&
    Boolean(source && source.status === 'active' && currentSourceRevision);

  const comparableRecordsCount = allRecords.filter((r) => r.id !== record.id).length;
  const preferredPartnerId = record.conflictWithIds[0] ?? null;

  const supersededRecord = record.supersedesId
    ? allRecords.find((r) => r.id === record.supersedesId)
    : null;
  const supersededByRecord = record.supersededById
    ? allRecords.find((r) => r.id === record.supersededById)
    : null;

  const backingEligibleNow = isRecordBackingEligible(record, sourcesById, revisionsById);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setFormError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      className={`inspector-pane ${drawerOpenOnCompact ? 'inspector-drawer-open' : ''}`}
      aria-label="Evidence inspector"
      data-testid="evidence-inspector"
    >
      <div className="inspector-header">
        <div className="inspector-pills">
          <span className="status-pill pill-muted">
            {formatRecordTypeLabel(record.type)}
          </span>
          <LifecyclePill state={record.lifecycleState} staleReason={record.staleReason} />
          <QuoteMatchPill
            status={
              isSourceReplaced && currentRevQuoteCheck
                ? currentRevQuoteCheck.status
                : record.quotationVerification.status
            }
          />
          {record.type === 'task' && record.taskStatus && (
            <TaskCompletionPill status={record.taskStatus} />
          )}
        </div>

        <button
          type="button"
          className="icon-btn inspector-close-mobile"
          onClick={onCloseCompactDrawer}
          aria-label="Close inspector"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {/* Stable Visible Action Bar */}
      <div className="inspector-action-bar">
        {isSourceDeleted ? (
          <>
            {record.lifecycleState !== 'rejected' && record.lifecycleState !== 'superseded' && (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={activeSources.length === 0 || busy}
                  onClick={() => {
                    setRebindingDeletedSource(true);
                    setEditing(false);
                    setRebindSourceId(activeSources[0]?.id ?? '');
                  }}
                  data-testid="inspector-rebind-source-btn"
                >
                  Attach active source…
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() =>
                    void runAction(() => onTransitionRecord(record.id, 'rejected'))
                  }
                  data-testid={`reject-record-btn-${record.id}`}
                >
                  Reject item
                </button>
              </>
            )}
          </>
        ) : (
          <>
            {record.lifecycleState === 'needs_review' && isSourceReplaced && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !canConfirmDirectly}
                onClick={() =>
                  void runAction(() =>
                    onConfirmRecord({
                      recordId: record.id,
                      advanceSelection: true,
                    }),
                  )
                }
                data-testid={`reaffirm-record-btn-${record.id}`}
              >
                <Check size={14} aria-hidden="true" />
                Reaffirm on Rev #{currentSourceRevision?.revisionNumber}
              </button>
            )}

            {(record.lifecycleState === 'proposed' ||
              record.lifecycleState === 'unresolved' ||
              (record.lifecycleState === 'needs_review' && !isSourceReplaced)) && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !canConfirmDirectly}
                onClick={() =>
                  void runAction(() =>
                    onConfirmRecord({
                      recordId: record.id,
                      advanceSelection: true,
                    }),
                  )
                }
                data-testid={`confirm-record-btn-${record.id}`}
              >
                <Check size={14} aria-hidden="true" />
                Confirm
              </button>
            )}

            {record.lifecycleState !== 'superseded' && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  setEditing((v) => !v);
                  setRebindingDeletedSource(false);
                }}
                data-testid={`edit-record-btn-${record.id}`}
              >
                <Edit3 size={14} aria-hidden="true" />
                Edit
              </button>
            )}

            {comparableRecordsCount > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => onOpenComparison(record.id, preferredPartnerId)}
                data-testid="compare-with-another-btn"
              >
                <GitCompare size={14} aria-hidden="true" />
                Compare
              </button>
            )}

            <DropdownMenu
              triggerLabel={<MoreHorizontal size={15} aria-hidden="true" />}
              ariaLabel="More actions for selected item"
              showChevron={false}
              variant="ghost"
              testId="inspector-more-actions-btn"
              items={[
                ...(record.lifecycleState !== 'unresolved'
                  ? [
                      {
                        id: 'unresolved',
                        label: 'Leave unresolved',
                        description: 'Carry as an open question without confirming',
                        testId: 'menu-leave-unresolved',
                        onSelect: () => {
                          void runAction(() =>
                            onTransitionRecord(record.id, 'unresolved'),
                          );
                        },
                      },
                    ]
                  : []),
                ...(record.lifecycleState !== 'rejected'
                  ? [
                      {
                        id: 'reject',
                        label: 'Reject item',
                        description: 'Move out of active review into History',
                        danger: true,
                        testId: 'menu-reject-item',
                        onSelect: () => {
                          void runAction(() => onTransitionRecord(record.id, 'rejected'));
                        },
                      },
                    ]
                  : []),
                ...(record.lifecycleState === 'rejected'
                  ? [
                      {
                        id: 'restore-proposed',
                        label: 'Return to Suggested',
                        onSelect: () => {
                          void runAction(() => onTransitionRecord(record.id, 'proposed'));
                        },
                      },
                    ]
                  : []),
              ]}
            />
          </>
        )}
      </div>

      <div className="inspector-body">
        <h3 className="inspector-statement">{record.statement}</h3>

        {formError && (
          <div className="callout-box callout-error" role="alert" data-testid="inspector-error">
            {formError}
          </div>
        )}

        {/* Deleted Source Callout & Active Source Rebind Flow */}
        {isSourceDeleted && (
          <div className="callout-box callout-error" data-testid="deleted-source-callout">
            <strong>Supporting source was deleted.</strong>
            <span>
              Items backed by a deleted source cannot remain confirmed in a current handoff. Attach an active source passage below or reject this item.
            </span>
            {activeSources.length === 0 && (
              <span>Add an active source first if you want to keep this item.</span>
            )}
          </div>
        )}

        {/* Replaced Source Change Summary Callout */}
        {isSourceReplaced && currentSourceRevision && (
          <div className="callout-box callout-warning" data-testid="replaced-source-callout">
            <strong>
              Source updated from Rev #{recordedRevision?.revisionNumber ?? '?'} to Rev #
              {currentSourceRevision.revisionNumber}.
            </strong>
            {currentSourceRevision.changeSummary && (
              <span>Change note: {currentSourceRevision.changeSummary}</span>
            )}
            <span>
              {currentRevQuoteCheck?.status === 'exact_unique'
                ? `The supporting quotation still matches Revision #${currentSourceRevision.revisionNumber} verbatim. Reaffirm if this decision still stands, or edit below.`
                : `The previous quotation was modified or removed in Revision #${currentSourceRevision.revisionNumber}. Edit the statement and supporting quotation before confirming.`}
            </span>
          </div>
        )}

        {/* Rebind Deleted Source Form */}
        {rebindingDeletedSource && (
          <form
            className="callout-box"
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(async () => {
                await onConfirmRecord({
                  recordId: record.id,
                  editedStatement: editStatement,
                  editedRationale: editRationale || null,
                  editedQuotation: editQuotation,
                  rebindSourceId,
                });
                setRebindingDeletedSource(false);
              });
            }}
          >
            <strong>Attach active supporting source</strong>
            <div className="field-group">
              <label className="field-label" htmlFor="rebind-source-select">
                Active source
              </label>
              <select
                id="rebind-source-select"
                className="select-input"
                value={rebindSourceId}
                onChange={(e) => setRebindSourceId(e.target.value)}
                data-testid="rebind-source-select"
              >
                {activeSources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="rebind-statement">
                Statement
              </label>
              <input
                id="rebind-statement"
                type="text"
                className="text-input"
                value={editStatement}
                onChange={(e) => setEditStatement(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="rebind-quote">
                Exact quotation from selected active source
              </label>
              <textarea
                id="rebind-quote"
                className="textarea-input"
                value={editQuotation}
                onChange={(e) => setEditQuotation(e.target.value)}
                data-testid="rebind-quotation-input"
              />
            </div>

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setRebindingDeletedSource(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy}
                data-testid="submit-rebind-confirm-btn"
              >
                Attach &amp; confirm
              </button>
            </div>
          </form>
        )}

        {/* Standard Inline Edit Form */}
        {editing && !isSourceDeleted && (
          <form
            className="callout-box"
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(async () => {
                await onEditRecord({
                  recordId: record.id,
                  statement: editStatement,
                  rationale: editRationale || null,
                  quotation: editQuotation,
                  confirmAsWell: true,
                });
                setEditing(false);
              });
            }}
          >
            <strong>Edit item &amp; supporting quotation</strong>
            <div className="field-group">
              <label className="field-label" htmlFor={`edit-stmt-${record.id}`}>
                Statement
              </label>
              <input
                id={`edit-stmt-${record.id}`}
                type="text"
                className="text-input"
                value={editStatement}
                onChange={(e) => setEditStatement(e.target.value)}
                data-testid={`edit-statement-input-${record.id}`}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor={`edit-rat-${record.id}`}>
                Rationale
              </label>
              <input
                id={`edit-rat-${record.id}`}
                type="text"
                className="text-input"
                value={editRationale}
                onChange={(e) => setEditRationale(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor={`edit-quote-${record.id}`}>
                Supporting quotation (from current revision)
              </label>
              <textarea
                id={`edit-quote-${record.id}`}
                className="textarea-input"
                value={editQuotation}
                onChange={(e) => setEditQuotation(e.target.value)}
                data-testid={`edit-quotation-input-${record.id}`}
              />
            </div>

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
              {record.lifecycleState !== 'accepted' && !isSourceReplaced && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      await onEditRecord({
                        recordId: record.id,
                        statement: editStatement,
                        rationale: editRationale || null,
                        quotation: editQuotation,
                        confirmAsWell: false,
                      });
                      setEditing(false);
                    })
                  }
                >
                  Save draft
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !canConfirmDirectly}
                data-testid={`save-edit-accept-btn-${record.id}`}
              >
                Save &amp; confirm
              </button>
            </div>
          </form>
        )}

        {/* Linked Conflict Callout */}
        {record.conflictWithIds.length > 0 && (
          <div className="callout-box callout-warning">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span>
                Flagged for comparison against {record.conflictWithIds.length} related item
                {record.conflictWithIds.length === 1 ? '' : 's'}.
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ minHeight: 30, padding: '4px 10px', fontSize: 12.5 }}
                onClick={() => onOpenComparison(record.id, record.conflictWithIds[0])}
                data-testid={`compare-conflict-btn-${record.id}`}
              >
                Compare passages
              </button>
            </div>
          </div>
        )}

        {/* Task Completion Controls (Explicitly Separate From Record Acceptance) */}
        {record.type === 'task' && (
          <div className="inspector-section">
            <span className="inspector-section-label">Task completion</span>
            <div className="callout-box">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {(
                  [
                    ['open', 'Open'],
                    ['reported_complete', 'Reported complete'],
                    ['user_confirmed_complete', 'Confirm complete'],
                  ] as const
                ).map(([stateVal, label]) => (
                  <button
                    key={stateVal}
                    type="button"
                    className={`btn ${
                      record.taskStatus === stateVal ? 'btn-primary' : 'btn-secondary'
                    }`}
                    style={{ minHeight: 30, padding: '4px 10px', fontSize: 12.5 }}
                    disabled={busy}
                    onClick={() =>
                      void runAction(() => onSetTaskCompletion(record.id, stateVal))
                    }
                    data-testid={`task-status-btn-${stateVal}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="field-hint">
                Build logs or notes only establish “Reported complete.” Mark “Confirm complete” only when you have verified the task yourself.
              </span>
            </div>
          </div>
        )}

        {/* Supporting Evidence in Context */}
        <div className="inspector-section">
          <span className="inspector-section-label">
            Supporting passage {isSourceReplaced ? '(showing current revision)' : ''}
          </span>
          <PassageContextView
            source={source}
            revision={
              isSourceReplaced && currentSourceRevision
                ? currentSourceRevision
                : recordedRevision
            }
            quotation={record.quotation}
            verification={
              isSourceReplaced && currentRevQuoteCheck
                ? currentRevQuoteCheck
                : record.quotationVerification
            }
            onJumpToSource={onJumpToSource}
          />
          {isSourceReplaced && recordedRevision && (
            <details style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              <summary style={{ cursor: 'pointer', minHeight: 28 }}>
                View previous passage from Revision #{recordedRevision.revisionNumber}
              </summary>
              <div style={{ marginTop: 6 }}>
                <PassageContextView
                  source={source}
                  revision={recordedRevision}
                  quotation={record.quotation}
                  verification={record.quotationVerification}
                />
              </div>
            </details>
          )}
        </div>

        {record.rationale && (
          <div className="inspector-section">
            <span className="inspector-section-label">Rationale</span>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--text-primary)' }}>
              {record.rationale}
            </p>
          </div>
        )}

        {/* Confirmation & Supersession History */}
        <div className="inspector-section">
          <span className="inspector-section-label">Decision history</span>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {record.userConfirmation ? (
              <span>
                Confirmed by <strong>{record.userConfirmation.actorLabel}</strong> (
                {record.userConfirmation.action.replace(/_/g, ' ')}) on{' '}
                {new Date(record.userConfirmation.confirmedAt).toLocaleString()}
              </span>
            ) : (
              <span>Not yet confirmed by a human reviewer.</span>
            )}
            {supersededRecord && (
              <span>
                Supersedes prior item: “{supersededRecord.statement}”
              </span>
            )}
            {supersededByRecord && (
              <span style={{ color: 'var(--warn-text)' }}>
                Superseded by: “{supersededByRecord.statement}”
              </span>
            )}
            {!backingEligibleNow && record.lifecycleState === 'accepted' && (
              <span style={{ color: 'var(--error-text)' }}>
                Excluded from current handoffs until supporting source is reviewed.
              </span>
            )}
          </div>
        </div>

        {/* Progressive Disclosure: Technical Details */}
        <details className="technical-details">
          <summary>Technical details</summary>
          <dl className="tech-dl">
            <dt>Record ID</dt>
            <dd>{record.id}</dd>
            <dt>Source ID</dt>
            <dd>{record.sourceId}</dd>
            <dt>Revision ID</dt>
            <dd>{record.sourceRevisionId}</dd>
            <dt>Revision SHA-256</dt>
            <dd>{recordedRevision?.contentHash ?? 'unavailable'}</dd>
            <dt>Origin</dt>
            <dd>
              {record.origin === 'on_device_ai'
                ? 'Extracted on device (ONLY_ON_DEVICE)'
                : 'Manual entry'}
            </dd>
          </dl>
        </details>
      </div>
    </aside>
  );
};
