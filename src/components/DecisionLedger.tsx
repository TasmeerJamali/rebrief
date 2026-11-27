import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Edit3,
  Eye,
  GitCompare,
  HelpCircle,
  PauseCircle,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import { verifyQuotationAgainstSource } from '../domain/evidence';
import type {
  EvidenceRecord,
  EvidenceRecordType,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../domain/types';

type LedgerFilterTab =
  | 'active'
  | 'needs_review'
  | 'proposed'
  | 'accepted'
  | 'unresolved'
  | 'history';

interface DecisionLedgerProps {
  records: readonly EvidenceRecord[];
  sources: readonly Source[];
  sourcesById: ReadonlyMap<string, Source>;
  revisionsById: ReadonlyMap<string, SourceRevision>;
  selectedRecordId: string | null;
  actorLabel: string;
  manualPrefill: { sourceId: string; quote: string } | null;
  onClearManualPrefill: () => void;
  onSelectRecord: (recordId: string) => void;
  onCompareConflict: (recordAId: string, recordBId: string) => void;
  onAcceptRecord: (params: {
    recordId: string;
    editedStatement?: string;
    editedRationale?: string | null;
    editedQuotation?: string;
    relinkToCurrentRevision?: boolean;
  }) => Promise<void>;
  onSupersedePriorRecord: (params: {
    priorRecordId: string;
    replacementRecordId: string;
  }) => Promise<void>;
  onTransitionRecord: (
    recordId: string,
    target: 'rejected' | 'unresolved' | 'proposed',
  ) => Promise<void>;
  onSetTaskCompletion: (
    recordId: string,
    status: TaskCompletionState,
    note?: string | null,
  ) => Promise<void>;
  onCreateManualRecord: (params: {
    type: EvidenceRecordType;
    statement: string;
    rationale: string | null;
    sourceId: string;
    quotation: string;
    taskStatus: TaskCompletionState;
    acceptImmediately: boolean;
  }) => Promise<void>;
}

export const DecisionLedger: React.FC<DecisionLedgerProps> = ({
  records,
  sources,
  sourcesById,
  revisionsById,
  selectedRecordId,
  actorLabel,
  manualPrefill,
  onClearManualPrefill,
  onSelectRecord,
  onCompareConflict,
  onAcceptRecord,
  onSupersedePriorRecord,
  onTransitionRecord,
  onSetTaskCompletion,
  onCreateManualRecord,
}) => {
  const [activeTab, setActiveTab] = useState<LedgerFilterTab>('active');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editStatement, setEditStatement] = useState('');
  const [editRationale, setEditRationale] = useState('');
  const [editQuotation, setEditQuotation] = useState('');
  const [supersedeSelectMap, setSupersedeSelectMap] = useState<Record<string, string>>({});

  // Manual entry form
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualType, setManualType] = useState<EvidenceRecordType>('decision');
  const [manualSourceId, setManualSourceId] = useState('');
  const [manualStatement, setManualStatement] = useState('');
  const [manualRationale, setManualRationale] = useState('');
  const [manualQuote, setManualQuote] = useState('');
  const [manualTaskStatus, setManualTaskStatus] = useState<TaskCompletionState>('open');
  const [manualAcceptNow, setManualAcceptNow] = useState(true);
  const [manualError, setManualError] = useState<string | null>(null);

  const activeSources = sources.filter((s) => s.status === 'active');

  React.useEffect(() => {
    if (manualPrefill) {
      setManualSourceId(manualPrefill.sourceId);
      setManualQuote(manualPrefill.quote);
      setShowManualForm(true);
      onClearManualPrefill();
    }
  }, [manualPrefill, onClearManualPrefill]);

  const counts = {
    needs_review: records.filter((r) => r.lifecycleState === 'needs_review').length,
    proposed: records.filter((r) => r.lifecycleState === 'proposed').length,
    accepted: records.filter((r) => r.lifecycleState === 'accepted').length,
    unresolved: records.filter((r) => r.lifecycleState === 'unresolved').length,
    history: records.filter(
      (r) => r.lifecycleState === 'superseded' || r.lifecycleState === 'rejected',
    ).length,
  };

  const filteredRecords = records.filter((r) => {
    switch (activeTab) {
      case 'needs_review':
        return r.lifecycleState === 'needs_review';
      case 'proposed':
        return r.lifecycleState === 'proposed';
      case 'accepted':
        return r.lifecycleState === 'accepted';
      case 'unresolved':
        return r.lifecycleState === 'unresolved';
      case 'history':
        return r.lifecycleState === 'superseded' || r.lifecycleState === 'rejected';
      case 'active':
      default:
        return r.lifecycleState !== 'rejected' && r.lifecycleState !== 'superseded';
    }
  });

  const startEdit = (rec: EvidenceRecord) => {
    setEditingId(rec.id);
    setEditStatement(rec.statement);
    setEditRationale(rec.rationale ?? '');
    setEditQuotation(rec.quotation);
  };

  const handleSaveEditAndAccept = async (
    rec: EvidenceRecord,
    relinkToCurrentRevision: boolean,
  ) => {
    await onAcceptRecord({
      recordId: rec.id,
      editedStatement: editStatement,
      editedRationale: editRationale || null,
      editedQuotation: editQuotation,
      relinkToCurrentRevision,
    });
    setEditingId(null);
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    const chosenSourceId = manualSourceId || activeSources[0]?.id;
    if (!chosenSourceId) {
      setManualError('Import at least one active source before creating a record.');
      return;
    }
    try {
      await onCreateManualRecord({
        type: manualType,
        statement: manualStatement,
        rationale: manualRationale || null,
        sourceId: chosenSourceId,
        quotation: manualQuote,
        taskStatus: manualTaskStatus,
        acceptImmediately: manualAcceptNow,
      });
      setManualStatement('');
      setManualRationale('');
      setManualQuote('');
      setShowManualForm(false);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : String(err));
    }
  };

  const acceptedDecisionsAndConstraints = records.filter(
    (r) =>
      r.lifecycleState === 'accepted' &&
      (r.type === 'decision' || r.type === 'constraint'),
  );

  return (
    <section className="ledger-column" aria-label="Decision and Evidence Ledger">
      {counts.needs_review > 0 && (
        <div className="change-review-alert" role="status" data-testid="needs-review-banner">
          <AlertTriangle size={18} aria-hidden="true" />
          <div className="change-review-copy">
            <strong>
              {counts.needs_review} item{counts.needs_review === 1 ? '' : 's'} require
              Change Review
            </strong>
            <span>
              A source was replaced or deleted. Dependent records and prior handoff
              snapshots cannot claim Current status until reviewed and reaffirmed or revised.
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setActiveTab('needs_review')}
            data-testid="filter-needs-review-btn"
          >
            Review Changes ({counts.needs_review})
          </button>
        </div>
      )}

      <div className="ledger-toolbar">
        <div className="filter-tabs" role="tablist" aria-label="Filter evidence records">
          {(
            [
              ['active', `Active (${records.length - counts.history})`],
              ['needs_review', `! Needs Review (${counts.needs_review})`],
              ['proposed', `? Proposed (${counts.proposed})`],
              ['accepted', `✓ Accepted (${counts.accepted})`],
              ['unresolved', `⏸ Unresolved (${counts.unresolved})`],
              ['history', `History (${counts.history})`],
            ] as const
          ).map(([tabKey, label]) => (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={activeTab === tabKey}
              className={`tab-chip ${activeTab === tabKey ? 'tab-chip-active' : ''}`}
              onClick={() => setActiveTab(tabKey)}
              data-testid={`ledger-tab-${tabKey}`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            if (!manualSourceId && activeSources[0]) {
              setManualSourceId(activeSources[0].id);
            }
            setShowManualForm((v) => !v);
          }}
          disabled={activeSources.length === 0}
          data-testid="toggle-manual-record-btn"
        >
          <Plus size={14} aria-hidden="true" />
          Add Manual Record
        </button>
      </div>

      {showManualForm && (
        <form
          className="manual-record-card"
          onSubmit={(e) => void handleManualSubmit(e)}
          data-testid="manual-record-form"
        >
          <div className="label-row-between">
            <h3>Create Manual Evidence Record (Works Offline)</h3>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setShowManualForm(false)}
            >
              Close
            </button>
          </div>
          <div className="two-col-fields">
            <label className="field-label">
              <span>Record Type</span>
              <select
                value={manualType}
                onChange={(e) => setManualType(e.target.value as EvidenceRecordType)}
                data-testid="manual-record-type"
              >
                <option value="decision">Decision</option>
                <option value="constraint">Constraint</option>
                <option value="task">Task</option>
                <option value="question">Question</option>
              </select>
            </label>
            <label className="field-label">
              <span>Linked Source</span>
              <select
                value={manualSourceId || activeSources[0]?.id || ''}
                onChange={(e) => setManualSourceId(e.target.value)}
                data-testid="manual-record-source"
              >
                {activeSources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="field-label">
            <span>Short Statement *</span>
            <input
              type="text"
              value={manualStatement}
              onChange={(e) => setManualStatement(e.target.value)}
              placeholder="Concise decision, constraint, task, or open question..."
              required
              data-testid="manual-record-statement"
            />
          </label>

          <label className="field-label">
            <span>Exact Supporting Quotation from Source (validated verbatim)</span>
            <textarea
              rows={2}
              value={manualQuote}
              onChange={(e) => setManualQuote(e.target.value)}
              placeholder="Copy exact words from the source to verify linkage..."
              data-testid="manual-record-quote"
            />
          </label>

          <div className="two-col-fields">
            <label className="field-label">
              <span>Rationale (optional)</span>
              <input
                type="text"
                value={manualRationale}
                onChange={(e) => setManualRationale(e.target.value)}
                placeholder="Why was this chosen?"
                data-testid="manual-record-rationale"
              />
            </label>
            {manualType === 'task' && (
              <label className="field-label">
                <span>Initial Task Status</span>
                <select
                  value={manualTaskStatus}
                  onChange={(e) =>
                    setManualTaskStatus(e.target.value as TaskCompletionState)
                  }
                >
                  <option value="open">Open</option>
                  <option value="reported_complete">
                    Reported Complete (Unverified Claim/Log)
                  </option>
                  <option value="user_confirmed_complete">
                    User-Confirmed Complete ({actorLabel})
                  </option>
                </select>
              </label>
            )}
          </div>

          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={manualAcceptNow}
              onChange={(e) => setManualAcceptNow(e.target.checked)}
            />
            <span>Confirm immediately as {actorLabel}</span>
          </label>

          {manualError && <p className="warning-note">{manualError}</p>}

          <div className="diag-actions">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              data-testid="submit-manual-record-btn"
            >
              Save Record
            </button>
          </div>
        </form>
      )}

      {filteredRecords.length === 0 ? (
        <div className="empty-box" data-testid="empty-ledger-state">
          <HelpCircle size={20} aria-hidden="true" />
          <p>No records in this view.</p>
          <span>
            Run <strong>Extract Local</strong> on a source in Chrome 139+ or click{' '}
            <strong>Add Manual Record</strong> to capture decisions and tasks directly.
          </span>
        </div>
      ) : (
        <ul className="ledger-list">
          {filteredRecords.map((rec) => {
            const src = sourcesById.get(rec.sourceId);
            const linkedRev = revisionsById.get(rec.sourceRevisionId);
            const currentSourceRev = src
              ? revisionsById.get(src.currentRevisionId)
              : undefined;
            const isSelected = selectedRecordId === rec.id;
            const isEditing = editingId === rec.id;

            // Check whether quotation still matches uniquely in the NEW revision during change review
            const currentRevCheck =
              rec.lifecycleState === 'needs_review' &&
              currentSourceRev &&
              src?.status === 'active'
                ? verifyQuotationAgainstSource(currentSourceRev.content, rec.quotation)
                : null;

            const supersededPrior = rec.supersedesId
              ? records.find((r) => r.id === rec.supersedesId)
              : null;

            return (
              <li
                key={rec.id}
                className={`ledger-card ${isSelected ? 'ledger-card-selected' : ''} ledger-state-${rec.lifecycleState}`}
                data-testid={`ledger-card-${rec.id}`}
              >
                <div className="ledger-card-header">
                  <div className="badge-cluster">
                    <span className="type-tag">{rec.type.toUpperCase()}</span>

                    {rec.lifecycleState === 'accepted' && (
                      <span className="status-pill status-accepted" data-testid={`state-badge-${rec.id}`}>
                        <CheckCircle2 size={12} aria-hidden="true" /> Accepted
                      </span>
                    )}
                    {rec.lifecycleState === 'needs_review' && (
                      <span className="status-pill status-review" data-testid={`state-badge-${rec.id}`}>
                        <AlertTriangle size={12} aria-hidden="true" /> Needs Review (
                        {rec.staleReason === 'source_deleted'
                          ? 'Source Deleted'
                          : 'Source Replaced'}
                        )
                      </span>
                    )}
                    {rec.lifecycleState === 'proposed' && (
                      <span className="status-pill" data-testid={`state-badge-${rec.id}`}>
                        <HelpCircle size={12} aria-hidden="true" /> Proposed (Unconfirmed)
                      </span>
                    )}
                    {rec.lifecycleState === 'unresolved' && (
                      <span className="status-pill status-review" data-testid={`state-badge-${rec.id}`}>
                        <PauseCircle size={12} aria-hidden="true" /> Unresolved
                      </span>
                    )}
                    {rec.lifecycleState === 'superseded' && (
                      <span className="status-pill" data-testid={`state-badge-${rec.id}`}>
                        <RotateCcw size={12} aria-hidden="true" /> Superseded Historical
                      </span>
                    )}
                    {rec.lifecycleState === 'rejected' && (
                      <span className="status-pill status-unverified" data-testid={`state-badge-${rec.id}`}>
                        <X size={12} aria-hidden="true" /> Rejected
                      </span>
                    )}

                    {/* Evidence match badge (never relies on color alone) */}
                    <span
                      className={`quote-badge ${rec.quotationVerification.status === 'exact_unique' ? 'quote-exact' : 'quote-unverified'}`}
                    >
                      {rec.quotationVerification.status === 'exact_unique'
                        ? '✓ Exact Quote'
                        : rec.quotationVerification.status === 'exact_ambiguous'
                          ? '! Ambiguous Quote'
                          : '! Unverified Quote'}
                    </span>
                  </div>

                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => onSelectRecord(rec.id)}
                    data-testid={`inspect-evidence-btn-${rec.id}`}
                  >
                    <Eye size={13} aria-hidden="true" />
                    Inspect Passage
                  </button>
                </div>

                {isEditing ? (
                  <div className="inline-edit-box">
                    <label className="field-label">
                      <span>Statement</span>
                      <input
                        type="text"
                        value={editStatement}
                        onChange={(e) => setEditStatement(e.target.value)}
                        data-testid={`edit-statement-input-${rec.id}`}
                      />
                    </label>
                    <label className="field-label">
                      <span>Rationale (optional)</span>
                      <input
                        type="text"
                        value={editRationale}
                        onChange={(e) => setEditRationale(e.target.value)}
                      />
                    </label>
                    <label className="field-label">
                      <span>
                        Supporting Quotation (validated against{' '}
                        {src?.title ?? 'source'} Rev #
                        {currentSourceRev?.revisionNumber ?? linkedRev?.revisionNumber ?? 1})
                      </span>
                      <textarea
                        rows={2}
                        value={editQuotation}
                        onChange={(e) => setEditQuotation(e.target.value)}
                        data-testid={`edit-quotation-input-${rec.id}`}
                      />
                    </label>
                    <div className="diag-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        onClick={() => void handleSaveEditAndAccept(rec, true)}
                        data-testid={`save-edit-accept-btn-${rec.id}`}
                      >
                        <Check size={13} aria-hidden="true" />
                        Save &amp; Confirm ({actorLabel})
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p
                      className={`record-statement ${rec.lifecycleState === 'superseded' ? 'text-strike' : ''}`}
                      onClick={() => onSelectRecord(rec.id)}
                    >
                      {rec.statement}
                    </p>

                    {rec.rationale && (
                      <p className="record-rationale">
                        <strong>Rationale:</strong> {rec.rationale}
                      </p>
                    )}

                    {rec.quotation && (
                      <blockquote
                        className="record-quote"
                        onClick={() => onSelectRecord(rec.id)}
                      >
                        “{rec.quotation}”
                      </blockquote>
                    )}

                    <div className="record-provenance">
                      <span>
                        Source: <strong>{src?.title ?? 'Deleted Source'}</strong> (Rev #
                        {linkedRev?.revisionNumber ?? '?'} · Date:{' '}
                        {linkedRev?.recordedDateSnapshot ?? 'unknown'})
                      </span>
                      <span>
                        Origin:{' '}
                        {rec.origin === 'on_device_ai' ? 'On-Device AI Candidate' : 'Manual'}
                      </span>
                      {rec.userConfirmation && (
                        <span>
                          Confirmed by <strong>{rec.userConfirmation.actorLabel}</strong> (
                          {rec.userConfirmation.action.replace(/_/g, ' ')})
                        </span>
                      )}
                    </div>

                    {supersededPrior && (
                      <div className="micro-note">
                        ↺ Explicitly supersedes prior record:{' '}
                        <em>“{supersededPrior.statement}”</em>
                      </div>
                    )}

                    {/* Conflict Banner */}
                    {rec.conflictWithIds.length > 0 && (
                      <div className="conflict-inline-bar">
                        <span>
                          <GitCompare size={13} aria-hidden="true" /> Suggested conflict with{' '}
                          {rec.conflictWithIds.length} record(s)
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() =>
                            onCompareConflict(rec.id, rec.conflictWithIds[0]!)
                          }
                          data-testid={`compare-conflict-btn-${rec.id}`}
                        >
                          Compare Both Passages
                        </button>
                      </div>
                    )}

                    {/* Explicit Change Review guidance when source was replaced */}
                    {rec.lifecycleState === 'needs_review' && (
                      <div className="needs-review-detail-box">
                        {src?.status === 'deleted' ? (
                          <p className="micro-note warning-note">
                            Underlying source was deleted. Reject this record or link a manual
                            replacement from an active source.
                          </p>
                        ) : currentRevCheck?.status === 'exact_unique' ? (
                          <p className="micro-note">
                            ✓ Exact supporting quotation still appears uniquely in{' '}
                            <strong>Rev #{currentSourceRev?.revisionNumber}</strong>. You may
                            explicitly reaffirm &amp; relink, or edit/reject.
                          </p>
                        ) : (
                          <p className="micro-note warning-note">
                            ! Prior quotation no longer matches{' '}
                            <strong>Rev #{currentSourceRev?.revisionNumber}</strong> verbatim.
                            Inspect the updated source, edit statement &amp; quote to revise,
                            or reject.
                          </p>
                        )}
                      </div>
                    )}

                    {/* Separate Task Completion Controls */}
                    {rec.type === 'task' && (
                      <div className="task-completion-box" data-testid={`task-status-box-${rec.id}`}>
                        <label>
                          <strong>Task Completion (Separate from Record Acceptance):</strong>
                          <select
                            value={rec.taskStatus ?? 'open'}
                            onChange={(e) =>
                              void onSetTaskCompletion(
                                rec.id,
                                e.target.value as TaskCompletionState,
                              )
                            }
                            data-testid={`task-status-select-${rec.id}`}
                          >
                            <option value="open">Open (Not Completed)</option>
                            <option value="reported_complete">
                              Reported Complete (Pasted Log / Claim Only — Unverified)
                            </option>
                            <option value="user_confirmed_complete">
                              User-Confirmed Complete (Explicit Human Sign-off)
                            </option>
                          </select>
                        </label>
                        <span className="micro-note">
                          {rec.taskStatus === 'reported_complete'
                            ? 'Reported in notes/logs only; Rebrief did not run tests independently.'
                            : rec.taskStatus === 'user_confirmed_complete'
                              ? `Confirmed complete by ${rec.taskConfirmation?.actorLabel ?? actorLabel} (human attestation).`
                              : 'Remains in Open Tasks in handoff.'}
                        </span>
                      </div>
                    )}

                    {/* Explicit Review Actions */}
                    {rec.lifecycleState !== 'superseded' && (
                      <div className="ledger-actions-row">
                        {rec.lifecycleState === 'needs_review' && src?.status === 'active' && (
                          <button
                            type="button"
                            className="btn btn-primary btn-xs"
                            onClick={() =>
                              void onAcceptRecord({
                                recordId: rec.id,
                                relinkToCurrentRevision: true,
                              })
                            }
                            data-testid={`reaffirm-record-btn-${rec.id}`}
                          >
                            <Check size={13} aria-hidden="true" />
                            Reaffirm &amp; Link to Rev #{currentSourceRev?.revisionNumber}
                          </button>
                        )}

                        {rec.lifecycleState !== 'accepted' &&
                          rec.lifecycleState !== 'needs_review' && (
                            <button
                              type="button"
                              className="btn btn-primary btn-xs"
                              onClick={() => void onAcceptRecord({ recordId: rec.id })}
                              data-testid={`accept-record-btn-${rec.id}`}
                            >
                              <Check size={13} aria-hidden="true" />
                              Confirm Current ({actorLabel})
                            </button>
                          )}

                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => startEdit(rec)}
                          data-testid={`edit-record-btn-${rec.id}`}
                        >
                          <Edit3 size={13} aria-hidden="true" />
                          {rec.lifecycleState === 'needs_review' ? 'Revise & Relink' : 'Edit'}
                        </button>

                        {rec.lifecycleState !== 'unresolved' && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() => void onTransitionRecord(rec.id, 'unresolved')}
                            data-testid={`unresolved-record-btn-${rec.id}`}
                          >
                            Leave Unresolved
                          </button>
                        )}

                        {rec.lifecycleState !== 'rejected' && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => void onTransitionRecord(rec.id, 'rejected')}
                            data-testid={`reject-record-btn-${rec.id}`}
                          >
                            Reject
                          </button>
                        )}

                        {/* Explicit Supersede Prior Accepted Decision Control */}
                        {rec.lifecycleState !== 'accepted' &&
                          (rec.type === 'decision' || rec.type === 'constraint') &&
                          acceptedDecisionsAndConstraints.some((a) => a.id !== rec.id) && (
                            <div className="supersede-inline-group">
                              <select
                                value={supersedeSelectMap[rec.id] ?? ''}
                                onChange={(e) =>
                                  setSupersedeSelectMap((prev) => ({
                                    ...prev,
                                    [rec.id]: e.target.value,
                                  }))
                                }
                                aria-label="Choose prior accepted decision to supersede"
                                data-testid={`supersede-select-${rec.id}`}
                              >
                                <option value="">Supersede prior accepted…</option>
                                {acceptedDecisionsAndConstraints
                                  .filter((a) => a.id !== rec.id)
                                  .map((a) => (
                                    <option key={a.id} value={a.id}>
                                      {a.statement.slice(0, 48)}…
                                    </option>
                                  ))}
                              </select>
                              {supersedeSelectMap[rec.id] && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  onClick={() =>
                                    void onSupersedePriorRecord({
                                      priorRecordId: supersedeSelectMap[rec.id]!,
                                      replacementRecordId: rec.id,
                                    })
                                  }
                                  data-testid={`confirm-supersede-btn-${rec.id}`}
                                >
                                  Confirm &amp; Supersede
                                </button>
                              )}
                            </div>
                          )}
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
