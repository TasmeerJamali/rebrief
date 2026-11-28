import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatDateTime } from '../primitives/format';
import { Check, GitCompare, MoreHorizontal, Pencil, X } from 'lucide-react';
import { resolveQuotationAgainstSource } from '../../domain/evidence';
import type {
  EvidenceRecord,
  EvidenceRecordType,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../../domain/types';
import { DropdownMenu, type DropdownMenuEntry } from '../primitives/DropdownMenu';
import {
  formatOriginLabel,
  formatTaskStatusLabel,
  LifecycleStatus,
  QuoteStatus,
  TaskStatus,
  TypeTag,
} from '../primitives/StatusBadges';
import { EvidencePassage } from './EvidencePassage';

export interface ConfirmRecordParams {
  recordId: string;
  editedType?: EvidenceRecordType;
  editedStatement?: string;
  editedRationale?: string | null;
  editedQuotation?: string;
  rebindSourceId?: string;
  advanceSelection?: boolean;
}

interface EvidenceInspectorProps {
  readonly record: EvidenceRecord | null;
  readonly allRecords: readonly EvidenceRecord[];
  readonly sources: readonly Source[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly drawerOpen: boolean;
  readonly onCloseDrawer: () => void;
  readonly onConfirmRecord: (params: ConfirmRecordParams) => Promise<void>;
  readonly onSaveDraft: (params: {
    recordId: string;
    type?: EvidenceRecordType;
    statement: string;
    rationale: string | null;
    quotation: string;
  }) => Promise<void>;
  readonly onTransitionRecord: (
    recordId: string,
    targetState: 'rejected' | 'unresolved' | 'proposed',
  ) => Promise<void>;
  readonly onSetTaskCompletion: (recordId: string, status: TaskCompletionState) => Promise<void>;
  readonly onOpenComparison: (recordId: string, partnerId?: string | null) => void;
  readonly onOpenSource: (sourceId: string) => void;
  readonly onSelectRecord: (recordId: string) => void;
}

type EditMode = null | 'edit' | 'attach';


const CONFIRMATION_VERB: Record<string, string> = {
  accepted: 'Confirmed',
  edited_and_accepted: 'Edited and confirmed',
  reaffirmed: 'Reaffirmed after a source change',
  rebound_and_accepted: 'Confirmed with evidence from another source',
  superseded_prior: 'Confirmed as the replacement for an earlier item',
};

export const EvidenceInspector: React.FC<EvidenceInspectorProps> = ({
  record,
  allRecords,
  sources,
  sourcesById,
  revisionsById,
  drawerOpen,
  onCloseDrawer,
  onConfirmRecord,
  onSaveDraft,
  onTransitionRecord,
  onSetTaskCompletion,
  onOpenComparison,
  onOpenSource,
  onSelectRecord,
}) => {
  const [editMode, setEditMode] = useState<EditMode>(null);
  const [draftType, setDraftType] = useState<EvidenceRecordType>('decision');
  const [draftStatement, setDraftStatement] = useState('');
  const [draftRationale, setDraftRationale] = useState('');
  const [draftQuotation, setDraftQuotation] = useState('');
  const [attachSourceId, setAttachSourceId] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // Single-key shortcuts for working down the queue. They act only while focus is inside the
  // review area, never while typing in a field, and never while a dialog or menu is open.
  const shortcutsRef = useRef<{
    confirm?: () => void;
    reject?: () => void;
    unresolved?: () => void;
    edit?: () => void;
  }>({});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // One press, one action. A held key repeats, and after each action the selection moves
      // to the next item, so without this a held "C" would confirm items nobody looked at.
      if (e.repeat) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (!target || !target.closest('.review')) return;
      if (target.closest('input, textarea, select, [role="menu"]')) return;
      if (document.querySelector('.modal-backdrop')) return;
      const key = e.key.toLowerCase();
      const action =
        key === 'c'
          ? shortcutsRef.current.confirm
          : key === 'x'
            ? shortcutsRef.current.reject
            : key === 'u'
              ? shortcutsRef.current.unresolved
              : key === 'e'
                ? shortcutsRef.current.edit
                : undefined;
      if (action) {
        e.preventDefault();
        action();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const activeSources = useMemo(() => sources.filter((s) => s.status === 'active'), [sources]);
  const recordId = record?.id ?? null;

  // Selecting a different item always starts from a clean, read-only view of that item.
  useEffect(() => {
    setEditMode(null);
    setActionError(null);
  }, [recordId]);

  const source = record ? sourcesById.get(record.sourceId) : undefined;
  const recordedRevision = record ? revisionsById.get(record.sourceRevisionId) : undefined;
  const currentRevision =
    source && source.status === 'active' ? revisionsById.get(source.currentRevisionId) : undefined;

  const sourceDeleted = Boolean(record) && (!source || source.status === 'deleted');
  const sourceReplaced =
    Boolean(record) &&
    !sourceDeleted &&
    Boolean(currentRevision) &&
    record!.sourceRevisionId !== currentRevision!.id;

  const quoteAgainstCurrent = useMemo(() => {
    if (!record || !currentRevision) return null;
    return resolveQuotationAgainstSource(currentRevision.content, record.quotation);
  }, [currentRevision, record]);

  const editTargetRevision = useMemo(() => {
    if (editMode === 'attach') {
      const target = sourcesById.get(attachSourceId);
      return target ? revisionsById.get(target.currentRevisionId) : undefined;
    }
    return currentRevision;
  }, [attachSourceId, currentRevision, editMode, revisionsById, sourcesById]);

  const draftQuoteCheck = useMemo(() => {
    if (!editMode || !editTargetRevision || !draftQuotation.trim()) return null;
    return resolveQuotationAgainstSource(editTargetRevision.content, draftQuotation).verification;
  }, [draftQuotation, editMode, editTargetRevision]);

  if (!record) {
    shortcutsRef.current = {};
    return (
      <aside className={`inspector ${drawerOpen ? 'inspector--open' : ''}`} aria-label="Evidence">
        <div className="empty">
          <span>Select an item to see the passage it is based on.</span>
        </div>
      </aside>
    );
  }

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

  const openEdit = (mode: Exclude<EditMode, null>) => {
    setDraftType(record.type);
    setDraftStatement(record.statement);
    setDraftRationale(record.rationale ?? '');
    setDraftQuotation(mode === 'attach' ? '' : record.quotation);
    setAttachSourceId(activeSources.find((s) => s.id !== record.sourceId)?.id ?? activeSources[0]?.id ?? '');
    setActionError(null);
    setEditMode(mode);
  };

  const state = record.lifecycleState;
  const isHistory = state === 'superseded' || state === 'rejected';
  const quoteStillMatches = quoteAgainstCurrent?.verification.status === 'exact_unique' ||
    quoteAgainstCurrent?.verification.status === 'exact_ambiguous';
  const otherRecordsExist = allRecords.some((r) => r.id !== record.id);
  const linkedPartnerId = record.conflictWithIds.find((id) => allRecords.some((r) => r.id === id)) ?? null;
  const supersededRecord = record.supersedesId
    ? allRecords.find((r) => r.id === record.supersedesId)
    : undefined;
  const supersededByRecord = record.supersededById
    ? allRecords.find((r) => r.id === record.supersededById)
    : undefined;

  // One primary button whose label and action depend on the item's situation. Keeping it a
  // single element lets keyboard focus stay put while the user works down the queue.
  let primary: { label: string; testId: string; onClick: () => void; icon: boolean } | null = null;
  if (state === 'superseded') {
    primary = null;
  } else if (sourceDeleted) {
    primary = {
      label: 'Attach another source',
      testId: 'inspector-rebind-source-btn',
      icon: false,
      onClick: () => openEdit('attach'),
    };
  } else if (state === 'rejected') {
    primary = {
      label: 'Return to review',
      testId: `restore-record-btn-${record.id}`,
      icon: false,
      onClick: () => void run(() => onTransitionRecord(record.id, 'proposed')),
    };
  } else if (sourceReplaced && !quoteStillMatches) {
    primary = {
      label: 'Revise item',
      testId: `revise-record-btn-${record.id}`,
      icon: false,
      onClick: () => openEdit('edit'),
    };
  } else if (state === 'needs_review' || sourceReplaced) {
    primary = {
      label: `Reaffirm on revision ${currentRevision?.revisionNumber ?? ''}`.trim(),
      testId: `reaffirm-record-btn-${record.id}`,
      icon: true,
      onClick: () =>
        void run(() => onConfirmRecord({ recordId: record.id, advanceSelection: true })),
    };
  } else if (state === 'proposed' || state === 'unresolved') {
    primary = {
      label: 'Confirm',
      testId: `confirm-record-btn-${record.id}`,
      icon: true,
      onClick: () =>
        void run(() => onConfirmRecord({ recordId: record.id, advanceSelection: true })),
    };
  }

  const moreItems: DropdownMenuEntry[] = [];
  if (!isHistory && !sourceDeleted && !sourceReplaced && state !== 'unresolved' && state !== 'needs_review') {
    moreItems.push({
      id: 'unresolved',
      label: state === 'accepted' ? 'Reopen as unresolved' : 'Leave unresolved',
      description: 'Carried into the handoff as an open question, not as a decision.',
      testId: 'menu-leave-unresolved',
      onSelect: () => void run(() => onTransitionRecord(record.id, 'unresolved')),
    });
  }
  if (sourceReplaced && !quoteStillMatches && state !== 'superseded') {
    moreItems.push({
      id: 'confirm-anyway',
      label: 'Confirm without a matching quote',
      description: 'Keeps the item, marked "Quote not found" on the current revision.',
      testId: 'menu-confirm-without-quote',
      onSelect: () =>
        void run(() => onConfirmRecord({ recordId: record.id, advanceSelection: true })),
    });
  }
  const showRejectButton =
    state === 'proposed' || state === 'needs_review' || state === 'unresolved';
  if (state !== 'rejected' && state !== 'superseded' && !showRejectButton) {
    moreItems.push({
      id: 'reject',
      label: 'Reject',
      description: 'Moves the item to History. Its evidence is kept.',
      danger: true,
      testId: 'menu-reject-item',
      onSelect: () => void run(() => onTransitionRecord(record.id, 'rejected')),
    });
  }

  const submitEdit = (confirm: boolean) =>
    run(async () => {
      if (confirm) {
        await onConfirmRecord({
          recordId: record.id,
          editedType: draftType,
          editedStatement: draftStatement,
          editedRationale: draftRationale.trim() || null,
          editedQuotation: draftQuotation,
          rebindSourceId: editMode === 'attach' ? attachSourceId : undefined,
        });
      } else {
        await onSaveDraft({
          recordId: record.id,
          type: draftType,
          statement: draftStatement,
          rationale: draftRationale.trim() || null,
          quotation: draftQuotation,
        });
      }
      setEditMode(null);
    });

  const canSaveDraft =
    editMode === 'edit' && (state === 'proposed' || state === 'unresolved') && !sourceReplaced;

  const canLeaveUnresolved =
    !isHistory && !sourceDeleted && !sourceReplaced && state !== 'unresolved' && state !== 'needs_review';
  shortcutsRef.current = editMode
    ? {}
    : {
        confirm: primary && primary.icon ? primary.onClick : undefined,
        reject: showRejectButton
          ? () => void run(() => onTransitionRecord(record.id, 'rejected'))
          : undefined,
        unresolved: canLeaveUnresolved
          ? () => void run(() => onTransitionRecord(record.id, 'unresolved'))
          : undefined,
        edit: !isHistory && !sourceDeleted ? () => openEdit('edit') : undefined,
      };

  return (
    <aside
      className={`inspector ${drawerOpen ? 'inspector--open' : ''}`}
      aria-label="Evidence for the selected item"
      data-testid="evidence-inspector"
    >
      <div className="inspector-head">
        <div className="inspector-head-tags">
          <TypeTag type={record.type} />
          <LifecycleStatus state={state} staleReason={record.staleReason} />
          {record.type === 'task' && record.taskStatus && <TaskStatus status={record.taskStatus} />}
        </div>
        <button
          type="button"
          className="icon-btn inspector-close"
          onClick={onCloseDrawer}
          aria-label="Close evidence"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {editMode ? (
        <form
          className="inspector-body"
          id="inspector-edit-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submitEdit(true);
          }}
        >
          <h2 className="inspector-title">
            {editMode === 'attach' ? 'Attach a passage from another source' : 'Edit item'}
          </h2>

          {actionError && (
            <div className="callout callout--error" role="alert" data-testid="inspector-error">
              {actionError}
            </div>
          )}

          {editMode === 'attach' && (
            <div className="field">
              <label className="field-label" htmlFor="attach-source-select">
                Source
              </label>
              <select
                id="attach-source-select"
                className="select"
                value={attachSourceId}
                onChange={(e) => setAttachSourceId(e.target.value)}
                data-testid="rebind-source-select"
              >
                {activeSources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="field" style={{ maxWidth: 200 }}>
            <label className="field-label" htmlFor="edit-type">
              Type
            </label>
            <select
              id="edit-type"
              className="select"
              value={draftType}
              onChange={(e) => setDraftType(e.target.value as EvidenceRecordType)}
              data-testid={`edit-type-select-${record.id}`}
            >
              <option value="decision">Decision</option>
              <option value="constraint">Constraint</option>
              <option value="task">Task</option>
              <option value="question">Question</option>
            </select>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="edit-statement">
              Statement
            </label>
            <textarea
              id="edit-statement"
              className="textarea"
              style={{ minHeight: 64 }}
              value={draftStatement}
              onChange={(e) => setDraftStatement(e.target.value)}
              data-testid={`edit-statement-input-${record.id}`}
              data-autofocus
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="edit-rationale">
              Why (optional)
            </label>
            <input
              id="edit-rationale"
              type="text"
              className="input"
              value={draftRationale}
              onChange={(e) => setDraftRationale(e.target.value)}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="edit-quotation">
              Supporting quotation
            </label>
            <textarea
              id="edit-quotation"
              className="textarea"
              value={draftQuotation}
              onChange={(e) => setDraftQuotation(e.target.value)}
              data-testid={
                editMode === 'attach' ? 'rebind-quotation-input' : `edit-quotation-input-${record.id}`
              }
            />
            <span className="field-hint">
              Copy the exact words from
              {editTargetRevision ? ` revision ${editTargetRevision.revisionNumber} of the source` : ' the source'}.{' '}
              {draftQuoteCheck && <QuoteStatus status={draftQuoteCheck.status} />}
            </span>
          </div>
        </form>
      ) : (
        <div className="inspector-body">
          <h2 className="inspector-title" data-testid="inspector-statement">
            {record.statement}
          </h2>

          {actionError && (
            <div className="callout callout--error" role="alert" data-testid="inspector-error">
              {actionError}
            </div>
          )}

          {sourceDeleted && state !== 'superseded' && state !== 'rejected' && (
            <div className="callout callout--error" data-testid="deleted-source-callout">
              <strong>The source behind this item was deleted.</strong>
              <span>
                It cannot stay in a current handoff as it is. Attach a passage from another source
                to keep it, or reject it.
              </span>
              {activeSources.length === 0 && (
                <span>There is no other source in this project yet. Add notes first.</span>
              )}
            </div>
          )}

          {sourceReplaced && currentRevision && state !== 'superseded' && state !== 'rejected' && (
            <div className="callout callout--warning" data-testid="replaced-source-callout">
              <strong>
                The source changed: revision {recordedRevision?.revisionNumber ?? '?'} to revision{' '}
                {currentRevision.revisionNumber}.
              </strong>
              {currentRevision.changeSummary && (
                <span>Note on the change: {currentRevision.changeSummary}</span>
              )}
              <span>
                {quoteStillMatches
                  ? `The quoted passage is still in revision ${currentRevision.revisionNumber}, word for word. If the item still stands, reaffirm it.`
                  : `The quoted passage is no longer in revision ${currentRevision.revisionNumber}. Revise the item, or reject it if it no longer applies.`}
              </span>
            </div>
          )}

          {linkedPartnerId && !isHistory && (
            <div className="callout">
              <div className="callout-row">
                <span>Linked to another item that may conflict with it.</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onOpenComparison(record.id, linkedPartnerId)}
                  data-testid={`compare-conflict-btn-${record.id}`}
                >
                  Compare the two
                </button>
              </div>
            </div>
          )}

          <div className="section">
            <span className="section-label">
              {sourceReplaced ? 'Evidence in the current revision' : 'Evidence'}
            </span>
            <EvidencePassage
              source={source}
              revision={sourceReplaced && currentRevision ? currentRevision : recordedRevision}
              quotation={
                sourceReplaced && quoteAgainstCurrent ? quoteAgainstCurrent.quotation : record.quotation
              }
              verification={
                sourceReplaced && quoteAgainstCurrent
                  ? quoteAgainstCurrent.verification
                  : record.quotationVerification
              }
              onOpenSource={onOpenSource}
            />
            {sourceReplaced && recordedRevision && (
              <details className="details">
                <summary>Passage in revision {recordedRevision.revisionNumber} (what was confirmed before)</summary>
                <div style={{ marginTop: 8 }}>
                  <EvidencePassage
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
            <div className="section">
              <span className="section-label">Why</span>
              <p className="section-text">{record.rationale}</p>
            </div>
          )}

          {record.type === 'task' && record.taskStatus && state !== 'superseded' && (
            <div className="section">
              <span className="section-label" id="task-state-label">
                Is this task done?
              </span>
              <div className="seg" role="radiogroup" aria-labelledby="task-state-label">
                {(['open', 'reported_complete', 'user_confirmed_complete'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={record.taskStatus === value}
                    className="seg-item"
                    disabled={busy}
                    onClick={() => void run(() => onSetTaskCompletion(record.id, value))}
                    data-testid={`task-status-btn-${value}`}
                  >
                    {value === 'user_confirmed_complete' ? 'I confirm it is done' : formatTaskStatusLabel(value)}
                  </button>
                ))}
              </div>
              <span className="field-hint">
                A note or build log saying something was built only makes it "Reported complete".
                Rebrief runs no tests. Only you can confirm that a task is done.
              </span>
            </div>
          )}

          <div className="section">
            <span className="section-label">History</span>
            <ul className="history-list">
              <li>{formatOriginLabel(record.origin)}.</li>
              {record.userConfirmation ? (
                <li>
                  {CONFIRMATION_VERB[record.userConfirmation.action] ?? 'Confirmed'} by{' '}
                  {record.userConfirmation.actorLabel} on {formatDateTime(record.userConfirmation.confirmedAt)}.
                </li>
              ) : (
                <li>Not confirmed by anyone yet.</li>
              )}
              {record.taskConfirmation && (
                <li>
                  Marked done by {record.taskConfirmation.actorLabel} on{' '}
                  {formatDateTime(record.taskConfirmation.confirmedAt)}. This records what a person said,
                  not a test result.
                </li>
              )}
              {supersededRecord && (
                <li>
                  Replaced an earlier item:{' '}
                  <button
                    type="button"
                    className="btn btn--link"
                    onClick={() => onSelectRecord(supersededRecord.id)}
                  >
                    {supersededRecord.statement}
                  </button>
                </li>
              )}
              {supersededByRecord && (
                <li>
                  Superseded by:{' '}
                  <button
                    type="button"
                    className="btn btn--link"
                    onClick={() => onSelectRecord(supersededByRecord.id)}
                  >
                    {supersededByRecord.statement}
                  </button>
                </li>
              )}
            </ul>
          </div>

          <details className="details">
            <summary>Technical details</summary>
            <dl className="kv">
              <dt>Item ID</dt>
              <dd className="mono">{record.id}</dd>
              <dt>Source ID</dt>
              <dd className="mono">{record.sourceId}</dd>
              <dt>Revision ID</dt>
              <dd className="mono">{record.sourceRevisionId}</dd>
              <dt>Revision hash</dt>
              <dd className="mono">{recordedRevision?.contentHash ?? 'not stored'}</dd>
              <dt>Quote check</dt>
              <dd>{record.quotationVerification.note}</dd>
            </dl>
          </details>
        </div>
      )}

      <div className="inspector-foot">
        {/*
          The two sets of actions are keyed so React never turns one button into another in
          place. Without the keys, the primary button ("Revise item", "Attach another source")
          became the form's submit button while its own click was still being handled, and the
          browser then submitted the form: one click opened the editor and confirmed the item.
        */}
        {editMode ? (
          <React.Fragment key="edit-actions">
            <button
              key="submit-edit"
              type="submit"
              form="inspector-edit-form"
              className="btn btn--primary"
              disabled={busy || !draftStatement.trim() || (editMode === 'attach' && !attachSourceId)}
              data-testid={
                editMode === 'attach' ? 'submit-rebind-confirm-btn' : `save-edit-accept-btn-${record.id}`
              }
            >
              {editMode === 'attach' ? 'Attach and confirm' : 'Save and confirm'}
            </button>
            {canSaveDraft && (
              <button
                key="save-draft"
                type="button"
                className="btn"
                disabled={busy || !draftStatement.trim()}
                onClick={() => void submitEdit(false)}
                data-testid={`save-draft-btn-${record.id}`}
              >
                Save without confirming
              </button>
            )}
            <button
              key="cancel-edit"
              type="button"
              className="btn btn--quiet"
              onClick={() => setEditMode(null)}
            >
              Cancel
            </button>
          </React.Fragment>
        ) : (
          <React.Fragment key="view-actions">
            {primary && (
              <button
                key="primary-action"
                type="button"
                className="btn btn--primary"
                disabled={busy || (sourceDeleted && activeSources.length === 0)}
                title={primary.icon ? `${primary.label} (C)` : undefined}
                onClick={primary.onClick}
                data-testid={primary.testId}
              >
                {primary.icon && <Check size={14} aria-hidden="true" />}
                {primary.label}
              </button>
            )}
            {showRejectButton && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                title="Reject (X)"
                onClick={() => void run(() => onTransitionRecord(record.id, 'rejected'))}
                data-testid={`reject-record-btn-${record.id}`}
              >
                Reject
              </button>
            )}
            {!isHistory && !sourceDeleted && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                title="Edit (E)"
                onClick={() => openEdit('edit')}
                data-testid={`edit-record-btn-${record.id}`}
              >
                <Pencil size={14} aria-hidden="true" />
                Edit
              </button>
            )}
            {otherRecordsExist && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => onOpenComparison(record.id, linkedPartnerId)}
                data-testid="compare-with-another-btn"
              >
                <GitCompare size={14} aria-hidden="true" />
                Compare
              </button>
            )}
            {moreItems.length > 0 && (
              <DropdownMenu
                trigger={<MoreHorizontal size={16} aria-hidden="true" />}
                ariaLabel="More actions for this item"
                triggerClassName="icon-btn"
                showChevron={false}
                direction="up"
                disabled={busy}
                testId="inspector-more-actions-btn"
                items={moreItems}
              />
            )}
          </React.Fragment>
        )}
      </div>
    </aside>
  );
};
