import React, { useEffect, useMemo, useState } from 'react';
import { verifyQuotationAgainstSource } from '../../domain/evidence';
import type {
  EvidenceRecordType,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../../domain/types';
import { ModalDialog } from '../primitives/ModalDialog';
import { QuoteMatchPill } from '../primitives/StatusBadges';

interface ManualItemModalProps {
  readonly open: boolean;
  readonly activeSources: readonly Source[];
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly prefill?: { sourceId: string; quote: string } | null;
  readonly onClose: () => void;
  readonly onCreateItem: (params: {
    type: EvidenceRecordType;
    statement: string;
    rationale: string | null;
    sourceId: string;
    quotation: string;
    taskStatus: TaskCompletionState;
    confirmImmediately: boolean;
  }) => Promise<unknown>;
}

export const ManualItemModal: React.FC<ManualItemModalProps> = ({
  open,
  activeSources,
  revisionsById,
  prefill,
  onClose,
  onCreateItem,
}) => {
  const [type, setType] = useState<EvidenceRecordType>('decision');
  const [sourceId, setSourceId] = useState('');
  const [statement, setStatement] = useState('');
  const [quotation, setQuotation] = useState('');
  const [rationale, setRationale] = useState('');
  const [taskStatus, setTaskStatus] = useState<TaskCompletionState>('open');
  const [confirmImmediately, setConfirmImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    setType('decision');
    setStatement('');
    setRationale('');
    setTaskStatus('open');
    setConfirmImmediately(true);
    setSourceId(prefill?.sourceId ?? activeSources[0]?.id ?? '');
    setQuotation(prefill?.quote ?? '');
  }, [activeSources, open, prefill]);

  const selectedSource = activeSources.find((s) => s.id === sourceId);
  const currentRevision = selectedSource
    ? revisionsById.get(selectedSource.currentRevisionId)
    : undefined;

  const liveMatch = useMemo(() => {
    if (!currentRevision || !quotation.trim()) return null;
    return verifyQuotationAgainstSource(currentRevision.content, quotation.trim());
  }, [currentRevision, quotation]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await onCreateItem({
        type,
        statement,
        rationale: rationale.trim() || null,
        sourceId,
        quotation,
        taskStatus,
        confirmImmediately,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="md"
      testId="manual-item-dialog"
      title="Add item from source"
      description="Create a decision, constraint, task, or open question linked to an active source."
    >
      <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 10 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="manual-type-select">
              Type
            </label>
            <select
              id="manual-type-select"
              className="select-input"
              value={type}
              onChange={(e) => setType(e.target.value as EvidenceRecordType)}
              data-testid="manual-type-select"
            >
              <option value="decision">Decision</option>
              <option value="constraint">Constraint</option>
              <option value="task">Task</option>
              <option value="question">Question</option>
            </select>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="manual-source-select">
              Supporting source
            </label>
            <select
              id="manual-source-select"
              className="select-input"
              value={sourceId}
              onChange={(e) => setSourceId(e.target.value)}
              data-testid="manual-source-select"
            >
              {activeSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="manual-statement-input">
            Statement
          </label>
          <input
            id="manual-statement-input"
            type="text"
            className="text-input"
            placeholder="Short, specific summary of the decision, constraint, task, or question"
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
            data-testid="manual-statement-input"
          />
        </div>

        <div className="field-group">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label className="field-label" htmlFor="manual-quote-input">
              Exact supporting quotation
            </label>
            {liveMatch && <QuoteMatchPill status={liveMatch.status} />}
          </div>
          <textarea
            id="manual-quote-input"
            className="textarea-input"
            placeholder="Paste the exact supporting sentence or passage from the selected source"
            value={quotation}
            onChange={(e) => setQuotation(e.target.value)}
            data-testid="manual-quote-input"
          />
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="manual-rationale-input">
            Rationale (optional)
          </label>
          <input
            id="manual-rationale-input"
            type="text"
            className="text-input"
            placeholder="Why this matters for the next session"
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            data-testid="manual-rationale-input"
          />
        </div>

        {type === 'task' && (
          <div className="field-group">
            <label className="field-label" htmlFor="manual-task-status">
              Task completion status
            </label>
            <select
              id="manual-task-status"
              className="select-input"
              value={taskStatus}
              onChange={(e) => setTaskStatus(e.target.value as TaskCompletionState)}
            >
              <option value="open">Open</option>
              <option value="reported_complete">Reported complete (not confirmed)</option>
              <option value="user_confirmed_complete">Confirmed complete by me</option>
            </select>
          </div>
        )}

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={confirmImmediately}
            onChange={(e) => setConfirmImmediately(e.target.checked)}
            data-testid="manual-confirm-checkbox"
          />
          <span>Confirm as current project state now (uncheck to save as Suggested)</span>
        </label>

        {error && (
          <div className="callout-box callout-error" role="alert">
            {error}
          </div>
        )}

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || activeSources.length === 0}
            data-testid="submit-manual-item-btn"
          >
            {submitting ? 'Saving…' : 'Save item'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
};
