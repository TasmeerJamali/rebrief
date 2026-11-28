import React, { useEffect, useMemo, useState } from 'react';
import { resolveQuotationAgainstSource } from '../../domain/evidence';
import type {
  EvidenceRecordType,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../../domain/types';
import { ModalDialog } from '../primitives/ModalDialog';
import { QuoteStatus } from '../primitives/StatusBadges';

interface ManualItemModalProps {
  readonly open: boolean;
  readonly activeSources: readonly Source[];
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly prefill?: { sourceId: string; quote: string } | null;
  readonly reviewerName: string;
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

/**
 * Adds an item by hand. This path needs no model at all, so review and handoff keep working on
 * any browser and offline.
 */
export const ManualItemModal: React.FC<ManualItemModalProps> = ({
  open,
  activeSources,
  revisionsById,
  prefill,
  reviewerName,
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

  const prefillKey = prefill ? `${prefill.sourceId}|${prefill.quote}` : '';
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
    // Reset only when the dialog opens, not when upstream lists are re-created.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, prefillKey]);

  const selectedSource = activeSources.find((s) => s.id === sourceId);
  const currentRevision = selectedSource
    ? revisionsById.get(selectedSource.currentRevisionId)
    : undefined;

  const liveMatch = useMemo(() => {
    if (!currentRevision || !quotation.trim()) return null;
    return resolveQuotationAgainstSource(currentRevision.content, quotation).verification;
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
      title="Add item"
      description="Record a decision, constraint, task or open question, and the passage it is based on."
      footer={
        <>
          <button type="button" className="btn btn--quiet" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="manual-item-form"
            className="btn btn--primary"
            disabled={submitting || activeSources.length === 0 || !statement.trim()}
            data-testid="submit-manual-item-btn"
          >
            {submitting ? 'Saving...' : confirmImmediately ? 'Add and confirm' : 'Add as suggestion'}
          </button>
        </>
      }
    >
      <form id="manual-item-form" className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
        <div className="form-grid-2" style={{ gridTemplateColumns: '160px minmax(0, 1fr)' }}>
          <div className="field">
            <label className="field-label" htmlFor="manual-type-select">
              Type
            </label>
            <select
              id="manual-type-select"
              className="select"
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
          <div className="field">
            <label className="field-label" htmlFor="manual-source-select">
              Source
            </label>
            <select
              id="manual-source-select"
              className="select"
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

        <div className="field">
          <label className="field-label" htmlFor="manual-statement-input">
            Statement
          </label>
          <input
            id="manual-statement-input"
            type="text"
            className="input"
            placeholder="One short sentence in your own words"
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
            data-testid="manual-statement-input"
            data-autofocus
          />
        </div>

        <div className="field">
          <div className="callout-row">
            <label className="field-label" htmlFor="manual-quote-input">
              Supporting quotation
            </label>
            <span data-testid="manual-quote-status">
              {liveMatch && <QuoteStatus status={liveMatch.status} />}
            </span>
          </div>
          <textarea
            id="manual-quote-input"
            className="textarea"
            placeholder="Paste the exact sentence from the source"
            value={quotation}
            onChange={(e) => setQuotation(e.target.value)}
            data-testid="manual-quote-input"
          />
          <span className="field-hint">
            Optional. Without an exact quote the item is kept, marked "Quote not found".
          </span>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="manual-rationale-input">
            Why (optional)
          </label>
          <input
            id="manual-rationale-input"
            type="text"
            className="input"
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            data-testid="manual-rationale-input"
          />
        </div>

        {type === 'task' && (
          <div className="field">
            <label className="field-label" htmlFor="manual-task-status">
              Is it done?
            </label>
            <select
              id="manual-task-status"
              className="select"
              value={taskStatus}
              onChange={(e) => setTaskStatus(e.target.value as TaskCompletionState)}
              data-testid="manual-task-status-select"
            >
              <option value="open">Open</option>
              <option value="reported_complete">Reported complete (the notes say so)</option>
              <option value="user_confirmed_complete" disabled={!confirmImmediately}>
                I confirm it is done
              </option>
            </select>
          </div>
        )}

        <label className="check-row">
          <input
            type="checkbox"
            checked={confirmImmediately}
            onChange={(e) => {
              setConfirmImmediately(e.target.checked);
              if (!e.target.checked && taskStatus === 'user_confirmed_complete') {
                setTaskStatus('reported_complete');
              }
            }}
            data-testid="manual-confirm-checkbox"
          />
          <span>
            Confirm it now as {reviewerName || 'the project owner'}. Untick to add it as a
            suggestion to review later.
          </span>
        </label>

        {error && (
          <div className="callout callout--error" role="alert" data-testid="manual-item-error">
            {error}
          </div>
        )}
      </form>
    </ModalDialog>
  );
};
