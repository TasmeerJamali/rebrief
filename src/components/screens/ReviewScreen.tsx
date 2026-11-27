import React, { useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type {
  EvidenceRecord,
  Source,
  SourceRevision,
  TaskCompletionState,
} from '../../domain/types';
import type { ReviewTabFilter } from '../../state/useRebriefController';
import {
  formatRecordTypeLabel,
  LifecyclePill,
  TaskCompletionPill,
} from '../primitives/StatusBadges';
import { EvidenceInspector } from './EvidenceInspector';

interface ReviewScreenProps {
  readonly records: readonly EvidenceRecord[];
  readonly sources: readonly Source[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly reviewTab: ReviewTabFilter;
  readonly selectedRecordId: string | null;
  readonly onChangeTab: (tab: ReviewTabFilter) => void;
  readonly onSelectRecord: (recordId: string) => void;
  readonly onOpenManualItemModal: () => void;
  readonly onOpenAddNotes: () => void;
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

export const ReviewScreen: React.FC<ReviewScreenProps> = ({
  records,
  sources,
  sourcesById,
  revisionsById,
  reviewTab,
  selectedRecordId,
  onChangeTab,
  onSelectRecord,
  onOpenManualItemModal,
  onOpenAddNotes,
  onConfirmRecord,
  onEditRecord,
  onTransitionRecord,
  onSetTaskCompletion,
  onOpenComparison,
  onJumpToSource,
}) => {
  const [compactDrawerOpen, setCompactDrawerOpen] = useState(false);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const changedRecords = useMemo(
    () => records.filter((r) => r.lifecycleState === 'needs_review'),
    [records],
  );
  const suggestedRecords = useMemo(
    () => records.filter((r) => r.lifecycleState === 'proposed'),
    [records],
  );
  const currentRecords = useMemo(
    () =>
      records.filter(
        (r) => r.lifecycleState === 'accepted' || r.lifecycleState === 'unresolved',
      ),
    [records],
  );
  const historyRecords = useMemo(
    () =>
      records.filter(
        (r) => r.lifecycleState === 'superseded' || r.lifecycleState === 'rejected',
      ),
    [records],
  );

  const needsReviewTotal = changedRecords.length + suggestedRecords.length;

  const visibleOrderedRecords = useMemo(() => {
    if (reviewTab === 'needs_review') {
      return [...changedRecords, ...suggestedRecords];
    }
    if (reviewTab === 'current') {
      return currentRecords;
    }
    return historyRecords;
  }, [changedRecords, currentRecords, historyRecords, reviewTab, suggestedRecords]);

  const effectiveSelectedRecord = useMemo(() => {
    if (selectedRecordId) {
      const exactInTab = visibleOrderedRecords.find((r) => r.id === selectedRecordId);
      if (exactInTab) return exactInTab;
    }
    return visibleOrderedRecords[0] ?? null;
  }, [selectedRecordId, visibleOrderedRecords]);

  const handleRowKeyDown = (e: React.KeyboardEvent, currentId: string) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const idx = visibleOrderedRecords.findIndex((r) => r.id === currentId);
    if (idx < 0) return;
    const nextIdx =
      e.key === 'ArrowDown'
        ? Math.min(visibleOrderedRecords.length - 1, idx + 1)
        : Math.max(0, idx - 1);
    const nextRec = visibleOrderedRecords[nextIdx];
    if (nextRec) {
      onSelectRecord(nextRec.id);
      rowRefs.current[nextRec.id]?.focus();
    }
  };

  const renderRow = (rec: EvidenceRecord) => {
    const src = sourcesById.get(rec.sourceId);
    const rev = revisionsById.get(rec.sourceRevisionId);
    const isSelected = effectiveSelectedRecord?.id === rec.id;

    return (
      <button
        key={rec.id}
        ref={(el) => {
          rowRefs.current[rec.id] = el;
        }}
        type="button"
        className={`review-row ${isSelected ? 'review-row-selected' : ''}`}
        aria-current={isSelected ? 'true' : undefined}
        onClick={() => {
          onSelectRecord(rec.id);
          setCompactDrawerOpen(true);
        }}
        onKeyDown={(e) => handleRowKeyDown(e, rec.id)}
        data-testid={`review-row-${rec.id}`}
      >
        <div className="review-row-main">
          <div className="review-row-statement">{rec.statement}</div>
          <div className="review-row-meta">
            <span>{formatRecordTypeLabel(rec.type)}</span>
            <span>·</span>
            <span>
              {src?.title ?? 'Deleted source'} (Rev #{rev?.revisionNumber ?? '?'})
            </span>
            {rec.type === 'task' && rec.taskStatus && (
              <>
                <span>·</span>
                <TaskCompletionPill status={rec.taskStatus} />
              </>
            )}
            {rec.conflictWithIds.length > 0 && (
              <>
                <span>·</span>
                <span style={{ color: 'var(--warn-text)', fontWeight: 500 }}>
                  Has comparison
                </span>
              </>
            )}
          </div>
        </div>

        <div className="review-row-right">
          <LifecyclePill state={rec.lifecycleState} staleReason={rec.staleReason} compact />
        </div>
      </button>
    );
  };

  const activeSourcesCount = sources.filter((s) => s.status === 'active').length;

  return (
    <div className="review-workspace-grid" data-testid="review-screen">
      <section className="review-list-column" aria-label="Decision and evidence review list">
        <div className="review-toolbar">
          <div className="segmented-tabs" role="tablist" aria-label="Review filters">
            <button
              type="button"
              role="tab"
              aria-selected={reviewTab === 'needs_review'}
              className={`seg-tab ${reviewTab === 'needs_review' ? 'seg-tab-active' : ''}`}
              onClick={() => onChangeTab('needs_review')}
              data-testid="review-tab-needs-review"
            >
              <span>Needs review</span>
              <span className="seg-tab-count">{needsReviewTotal}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={reviewTab === 'current'}
              className={`seg-tab ${reviewTab === 'current' ? 'seg-tab-active' : ''}`}
              onClick={() => onChangeTab('current')}
              data-testid="review-tab-current"
            >
              <span>Current</span>
              <span className="seg-tab-count">{currentRecords.length}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={reviewTab === 'history'}
              className={`seg-tab ${reviewTab === 'history' ? 'seg-tab-active' : ''}`}
              onClick={() => onChangeTab('history')}
              data-testid="review-tab-history"
            >
              <span>History</span>
              <span className="seg-tab-count">{historyRecords.length}</span>
            </button>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            style={{ minHeight: 32, padding: '5px 10px', fontSize: 13 }}
            onClick={activeSourcesCount > 0 ? onOpenManualItemModal : onOpenAddNotes}
            data-testid="open-manual-item-btn"
          >
            <Plus size={14} aria-hidden="true" />
            {activeSourcesCount > 0 ? 'Add item' : 'Add notes'}
          </button>
        </div>

        {changedRecords.length > 0 && (
          <div
            className="inline-banner inline-banner-warning"
            data-testid="needs-review-banner"
          >
            <span>
              {changedRecords.length} item{changedRecords.length === 1 ? ' needs' : 's need'}{' '}
              review after a supporting source changed or was deleted.
            </span>
            {reviewTab !== 'needs_review' && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ minHeight: 28, padding: '2px 8px', fontSize: 12.5 }}
                onClick={() => onChangeTab('needs_review')}
              >
                Show items
              </button>
            )}
          </div>
        )}

        <div className="review-scroll-list">
          {reviewTab === 'needs_review' ? (
            needsReviewTotal === 0 ? (
              <div className="empty-pane-state">
                <strong>Nothing waiting for review.</strong>
                <span>
                  {currentRecords.length > 0
                    ? 'Confirmed decisions and open items are in Current, or you can prepare your handoff.'
                    : 'Extract suggestions from a source or add an item manually.'}
                </span>
                {currentRecords.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => onChangeTab('current')}
                  >
                    View current items ({currentRecords.length})
                  </button>
                )}
              </div>
            ) : (
              <>
                {changedRecords.length > 0 && (
                  <div>
                    <div className="review-group-heading">
                      Changed or deleted supporting sources ({changedRecords.length})
                    </div>
                    {changedRecords.map(renderRow)}
                  </div>
                )}
                {suggestedRecords.length > 0 && (
                  <div>
                    <div className="review-group-heading">
                      Suggested items awaiting confirmation ({suggestedRecords.length})
                    </div>
                    {suggestedRecords.map(renderRow)}
                  </div>
                )}
              </>
            )
          ) : reviewTab === 'current' ? (
            currentRecords.length === 0 ? (
              <div className="empty-pane-state">
                <strong>No confirmed items yet.</strong>
                <span>
                  Review suggestions or add decisions, constraints, tasks, and open questions from your notes.
                </span>
              </div>
            ) : (
              currentRecords.map(renderRow)
            )
          ) : historyRecords.length === 0 ? (
            <div className="empty-pane-state">
              <strong>No superseded or rejected items yet.</strong>
              <span>Historical decisions remain here when superseded or rejected.</span>
            </div>
          ) : (
            historyRecords.map(renderRow)
          )}
        </div>
      </section>

      <EvidenceInspector
        record={effectiveSelectedRecord}
        allRecords={records}
        sources={sources}
        sourcesById={sourcesById}
        revisionsById={revisionsById}
        drawerOpenOnCompact={compactDrawerOpen && Boolean(effectiveSelectedRecord)}
        onCloseCompactDrawer={() => setCompactDrawerOpen(false)}
        onConfirmRecord={onConfirmRecord}
        onEditRecord={onEditRecord}
        onTransitionRecord={onTransitionRecord}
        onSetTaskCompletion={onSetTaskCompletion}
        onOpenComparison={onOpenComparison}
        onJumpToSource={onJumpToSource}
      />
    </div>
  );
};
