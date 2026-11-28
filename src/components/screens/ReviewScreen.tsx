import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { BrowserLocalAiEnvironmentReport } from '../../ai/firebaseRuntime';
import type {
  EvidenceRecord,
  EvidenceRecordType,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../../domain/types';
import type { ExtractionProgress, ReviewTabFilter } from '../../state/useRebriefController';
import {
  formatQuoteMatchLabel,
  formatTaskStatusLabel,
  LifecycleStatus,
  TypeTag,
} from '../primitives/StatusBadges';
import { EvidenceInspector, type ConfirmRecordParams } from './EvidenceInspector';

interface ReviewScreenProps {
  readonly records: readonly EvidenceRecord[];
  readonly sources: readonly Source[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly reviewTab: ReviewTabFilter;
  readonly selectedRecordId: string | null;
  readonly envReport: BrowserLocalAiEnvironmentReport | null;
  readonly preparingLocalModel: boolean;
  readonly prepareProgress: number | null;
  readonly extraction: ExtractionProgress | null;
  readonly canLoadPrewrittenSampleReview: boolean;
  readonly onChangeTab: (tab: ReviewTabFilter) => void;
  readonly onSelectRecord: (recordId: string) => void;
  readonly onOpenManualItem: () => void;
  readonly onExtractAll: () => void;
  readonly onCancelExtraction: () => void;
  readonly onPrepareLocalAi: () => void;
  readonly onLoadPrewrittenSampleReview: () => void;
  readonly onPrepareHandoff: () => void;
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
  readonly onOpenDeviceSettings: () => void;
}

export const ReviewScreen: React.FC<ReviewScreenProps> = ({
  records,
  sources,
  sourcesById,
  revisionsById,
  reviewTab,
  selectedRecordId,
  envReport,
  preparingLocalModel,
  prepareProgress,
  extraction,
  canLoadPrewrittenSampleReview,
  onChangeTab,
  onSelectRecord,
  onOpenManualItem,
  onExtractAll,
  onCancelExtraction,
  onPrepareLocalAi,
  onLoadPrewrittenSampleReview,
  onPrepareHandoff,
  onConfirmRecord,
  onSaveDraft,
  onTransitionRecord,
  onSetTaskCompletion,
  onOpenComparison,
  onOpenSource,
  onOpenDeviceSettings,
}) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const rowRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const reviewRootRef = useRef<HTMLDivElement | null>(null);
  /** True while keyboard focus last rested on a row of the list. */
  const focusWasOnRowRef = useRef(false);

  const changed = useMemo(() => records.filter((r) => r.lifecycleState === 'needs_review'), [records]);
  const suggested = useMemo(() => records.filter((r) => r.lifecycleState === 'proposed'), [records]);
  const current = useMemo(
    () => records.filter((r) => r.lifecycleState === 'accepted' || r.lifecycleState === 'unresolved'),
    [records],
  );
  const history = useMemo(
    () => records.filter((r) => r.lifecycleState === 'superseded' || r.lifecycleState === 'rejected'),
    [records],
  );

  const queueCount = changed.length + suggested.length;
  const visible = useMemo(
    () =>
      reviewTab === 'needs_review'
        ? [...changed, ...suggested]
        : reviewTab === 'current'
          ? current
          : history,
    [changed, current, history, reviewTab, suggested],
  );

  // Opening or selecting an item never changes it; it only decides what the inspector shows.
  const selected = useMemo(
    () => visible.find((r) => r.id === selectedRecordId) ?? visible[0] ?? null,
    [selectedRecordId, visible],
  );

  // Keyboard continuity. Acting on an item usually removes its row from this list, and the
  // browser then drops focus to the page. If focus was on a row, it is handed to the item that
  // is selected now, so the single-key shortcuts keep working down the queue.
  const selectedId = selected?.id ?? null;
  useEffect(() => {
    if (!focusWasOnRowRef.current) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (document.querySelector('.modal-backdrop')) return;
    if (selectedId) {
      rowRefs.current.get(selectedId)?.focus();
    } else {
      reviewRootRef.current
        ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.focus();
    }
  }, [selectedId, visible.length]);

  const activeSourceCount = sources.filter((s) => s.status === 'active').length;
  const availability = envReport?.availability ?? 'unsupported';
  const extractionSource = extraction ? sourcesById.get(extraction.currentSourceId) : undefined;

  const handleRowKeyDown = (e: React.KeyboardEvent, currentId: string) => {
    const idx = visible.findIndex((r) => r.id === currentId);
    if (idx < 0) return;
    let nextIdx = idx;
    if (e.key === 'ArrowDown') nextIdx = Math.min(visible.length - 1, idx + 1);
    else if (e.key === 'ArrowUp') nextIdx = Math.max(0, idx - 1);
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = visible.length - 1;
    else return;
    e.preventDefault();
    const next = visible[nextIdx];
    if (next) {
      onSelectRecord(next.id);
      rowRefs.current.get(next.id)?.focus();
    }
  };

  const renderRow = (rec: EvidenceRecord) => {
    const src = sourcesById.get(rec.sourceId);
    const rev = revisionsById.get(rec.sourceRevisionId);
    const isSelected = selected?.id === rec.id;
    const isChanged = rec.lifecycleState === 'needs_review';
    const quoteProblem = rec.quotationVerification.status !== 'exact_unique';

    return (
      <button
        key={rec.id}
        ref={(el) => {
          rowRefs.current.set(rec.id, el);
        }}
        type="button"
        className={`row ${isChanged ? 'row--changed' : ''} ${rec.staleReason === 'source_deleted' ? 'row--deleted' : ''}`}
        aria-current={isSelected ? 'true' : undefined}
        // One tab stop for the whole list (the selected row); Up and Down move within it.
        tabIndex={isSelected ? 0 : -1}
        // The inspector always shows the row that has focus, so a shortcut can never act on
        // an item other than the one the user is looking at. Selecting changes no data.
        onFocus={() => {
          if (!isSelected) onSelectRecord(rec.id);
        }}
        onClick={() => {
          onSelectRecord(rec.id);
          setDrawerOpen(true);
        }}
        onKeyDown={(e) => handleRowKeyDown(e, rec.id)}
        data-testid={`review-row-${rec.id}`}
      >
        <span className="row-main">
          <span className="row-statement">{rec.statement}</span>
          <span className="row-meta">
            <TypeTag type={rec.type} />
            <span className="row-meta-source">
              {src ? src.title : 'Deleted source'}
              {rev ? `, rev ${rev.revisionNumber}` : ''}
            </span>
            {rec.type === 'task' && rec.taskStatus && rec.taskStatus !== 'open' && (
              <span className="row-meta-flag">{formatTaskStatusLabel(rec.taskStatus)}</span>
            )}
            {quoteProblem && !isChanged && (
              <span className="row-meta-flag">
                {formatQuoteMatchLabel(rec.quotationVerification.status)}
              </span>
            )}
            {rec.conflictWithIds.length > 0 && <span>Linked for comparison</span>}
          </span>
        </span>
        <span className="row-status">
          <LifecycleStatus state={rec.lifecycleState} staleReason={rec.staleReason} compact />
        </span>
      </button>
    );
  };

  const suggestionActions = (
    <>
      {availability === 'available' && (
        <button
          type="button"
          className="btn btn--primary"
          disabled={Boolean(extraction) || activeSourceCount === 0}
          onClick={onExtractAll}
          data-testid="review-extract-all-btn"
        >
          Suggest items on this device
        </button>
      )}
      {(availability === 'downloadable' || availability === 'downloading') && (
        <button
          type="button"
          className="btn btn--primary"
          disabled={preparingLocalModel}
          onClick={onPrepareLocalAi}
          data-testid="review-prepare-ai-btn"
        >
          {preparingLocalModel
            ? `Preparing on-device AI${prepareProgress !== null ? ` (${prepareProgress}%)` : ''}`
            : 'Prepare on-device AI'}
        </button>
      )}
      <button
        type="button"
        className="btn"
        onClick={onOpenManualItem}
        disabled={activeSourceCount === 0}
        data-testid="empty-add-item-btn"
      >
        Add an item by hand
      </button>
      {canLoadPrewrittenSampleReview && (
        <button
          type="button"
          className="btn"
          onClick={onLoadPrewrittenSampleReview}
          data-testid="load-prewritten-review-btn"
        >
          Load the pre-written sample review
        </button>
      )}
    </>
  );

  const nothingYet = (
    <div className="empty" data-testid="review-empty-start">
      <span className="empty-title">Nothing to review yet.</span>
      {availability === 'available' ? (
        <span>
          Rebrief can read your notes with the model built into this browser and suggest the
          decisions, constraints, tasks and open questions it finds. Your notes stay on this device.
          Every suggestion waits here until you confirm it.
        </span>
      ) : availability === 'downloadable' || availability === 'downloading' ? (
        <span>
          The on-device model needs a one-time download before it can read your notes. Until then
          you can add items by hand.
        </span>
      ) : (
        <span>
          This browser has no on-device model, so automatic suggestions are not available here.
          Your notes are never sent to the cloud instead. You can add items by hand, review them,
          and export a handoff.{' '}
          <button
            type="button"
            className="btn btn--link"
            onClick={onOpenDeviceSettings}
            data-testid="review-how-to-enable-ai-btn"
          >
            How to turn on on-device AI
          </button>
        </span>
      )}
      <div className="empty-actions">{suggestionActions}</div>
      {canLoadPrewrittenSampleReview && (
        <span className="field-hint">
          The pre-written review was typed by hand for this sample. It is not model output.
        </span>
      )}
    </div>
  );

  return (
    <div
      className="review"
      data-testid="review-screen"
      ref={reviewRootRef}
      onFocusCapture={(e) => {
        focusWasOnRowRef.current =
          e.target instanceof HTMLElement && e.target.classList.contains('row');
      }}
    >
      <section className="review-list" aria-label="Items">
        <div className="review-toolbar">
          <div className="seg" role="tablist" aria-label="Which items to show">
            <button
              type="button"
              role="tab"
              aria-selected={reviewTab === 'needs_review'}
              className="seg-item"
              onClick={() => onChangeTab('needs_review')}
              data-testid="review-tab-needs-review"
            >
              Needs review <span className="seg-count">{queueCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reviewTab === 'current'}
              className="seg-item"
              onClick={() => onChangeTab('current')}
              data-testid="review-tab-current"
            >
              Current <span className="seg-count">{current.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reviewTab === 'history'}
              className="seg-item"
              onClick={() => onChangeTab('history')}
              data-testid="review-tab-history"
            >
              History <span className="seg-count">{history.length}</span>
            </button>
          </div>

          <div className="review-toolbar-actions">
            {records.length > 0 && availability === 'available' && !extraction && (
              <button
                type="button"
                className="btn btn--quiet"
                onClick={onExtractAll}
                disabled={activeSourceCount === 0}
                data-testid="toolbar-extract-all-btn"
              >
                Suggest more
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={onOpenManualItem}
              disabled={activeSourceCount === 0}
              data-testid="open-manual-item-btn"
            >
              <Plus size={14} aria-hidden="true" />
              Add item
            </button>
          </div>
        </div>

        {extraction && (
          <div className="review-progress" role="status" data-testid="extraction-progress">
            <span>
              Reading "{extractionSource?.title ?? 'source'}" on this device
              {extraction.sourceIds.length > 1
                ? ` (source ${extraction.currentIndex + 1} of ${extraction.sourceIds.length})`
                : ''}
              ...
            </span>
            <button type="button" className="btn" onClick={onCancelExtraction} data-testid="cancel-extract-btn">
              Cancel
            </button>
          </div>
        )}

        <div className="review-scroll">
          {reviewTab === 'needs_review' ? (
            queueCount === 0 ? (
              records.length === 0 ? (
                nothingYet
              ) : (
                <div className="empty" data-testid="review-empty-queue">
                  <span className="empty-title">Nothing is waiting for review.</span>
                  <span>
                    {current.length > 0
                      ? 'Everything you have decided is under Current. When you are ready, prepare the handoff for your next session.'
                      : 'Suggest more items or add one by hand.'}
                  </span>
                  <div className="empty-actions">
                    {current.length > 0 && (
                      <>
                        <button type="button" className="btn btn--primary" onClick={onPrepareHandoff}>
                          Prepare handoff
                        </button>
                        <button type="button" className="btn" onClick={() => onChangeTab('current')}>
                          See current items
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )
            ) : (
              <>
                {changed.length > 0 && (
                  <div data-testid="needs-review-changed-group">
                    <div className="group-heading">
                      {changed.some((r) => r.staleReason === 'source_deleted')
                        ? changed.every((r) => r.staleReason === 'source_deleted')
                          ? 'Source deleted'
                          : 'Source changed or deleted'
                        : 'Source changed'}{' '}
                      ({changed.length})
                      <span className="group-heading-note">reaffirm, revise or reject each one</span>
                    </div>
                    {changed.map(renderRow)}
                  </div>
                )}
                {suggested.length > 0 && (
                  <div data-testid="needs-review-suggested-group">
                    <div className="group-heading">
                      Suggested ({suggested.length})
                      <span className="group-heading-note">not part of your project until you confirm</span>
                    </div>
                    {suggested.map(renderRow)}
                  </div>
                )}
              </>
            )
          ) : reviewTab === 'current' ? (
            current.length === 0 ? (
              <div className="empty">
                <span className="empty-title">No confirmed items yet.</span>
                <span>Items appear here once you confirm them or mark them as unresolved.</span>
                {queueCount > 0 && (
                  <div className="empty-actions">
                    <button type="button" className="btn" onClick={() => onChangeTab('needs_review')}>
                      Review {queueCount} waiting item{queueCount === 1 ? '' : 's'}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              current.map(renderRow)
            )
          ) : history.length === 0 ? (
            <div className="empty">
              <span className="empty-title">No history yet.</span>
              <span>Superseded and rejected items are kept here together with their evidence.</span>
            </div>
          ) : (
            history.map(renderRow)
          )}
        </div>

        {visible.length > 0 && (
          <div className="review-keys" aria-hidden="true">
            Keys: Up and Down move, C confirm, X reject, U leave unresolved, E edit
          </div>
        )}
      </section>

      <EvidenceInspector
        record={selected}
        allRecords={records}
        sources={sources}
        sourcesById={sourcesById}
        revisionsById={revisionsById}
        drawerOpen={drawerOpen && Boolean(selected)}
        onCloseDrawer={() => setDrawerOpen(false)}
        onConfirmRecord={onConfirmRecord}
        onSaveDraft={onSaveDraft}
        onTransitionRecord={onTransitionRecord}
        onSetTaskCompletion={onSetTaskCompletion}
        onOpenComparison={onOpenComparison}
        onOpenSource={onOpenSource}
        onSelectRecord={(id) => {
          const target = records.find((r) => r.id === id);
          if (target) {
            onChangeTab(
              target.lifecycleState === 'superseded' || target.lifecycleState === 'rejected'
                ? 'history'
                : target.lifecycleState === 'needs_review' || target.lifecycleState === 'proposed'
                  ? 'needs_review'
                  : 'current',
            );
          }
          onSelectRecord(id);
        }}
      />
    </div>
  );
};
