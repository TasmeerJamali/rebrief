import React, { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { isRecordBackingEligible } from '../../domain/freshness';
import type { EvidenceRecord, Source, SourceRevision } from '../../domain/types';
import {
  formatRecordTypeLabel,
  LifecyclePill,
  QuoteMatchPill,
} from '../primitives/StatusBadges';
import { PassageContextView } from './PassageContextView';

interface ComparisonScreenProps {
  readonly leftRecord: EvidenceRecord;
  readonly rightRecord: EvidenceRecord | null;
  readonly allRecords: readonly EvidenceRecord[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly onChangeRightRecord: (rightRecordId: string) => void;
  readonly onCloseComparison: () => void;
  readonly onSupersede: (params: {
    priorRecordId: string;
    replacementRecordId: string;
  }) => Promise<void>;
  readonly onKeepOneRejectOther: (params: {
    keepRecordId: string;
    rejectRecordId: string;
  }) => Promise<void>;
  readonly onLeaveUnresolved: (params: {
    recordAId: string;
    recordBId: string;
  }) => Promise<void>;
}

function truncateText(s: string, max = 56): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export const ComparisonScreen: React.FC<ComparisonScreenProps> = ({
  leftRecord,
  rightRecord,
  allRecords,
  sourcesById,
  revisionsById,
  onChangeRightRecord,
  onCloseComparison,
  onSupersede,
  onKeepOneRejectOther,
  onLeaveUnresolved,
}) => {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const candidates = allRecords.filter((r) => r.id !== leftRecord.id);
  const activeRight = rightRecord ?? candidates[0] ?? null;

  const leftEligible =
    leftRecord.staleReason !== 'source_deleted' &&
    leftRecord.staleReason !== 'source_replaced' &&
    isRecordBackingEligible(leftRecord, sourcesById, revisionsById);

  const rightEligible =
    activeRight !== null &&
    activeRight.staleReason !== 'source_deleted' &&
    activeRight.staleReason !== 'source_replaced' &&
    isRecordBackingEligible(activeRight, sourcesById, revisionsById);

  const runResolution = async (fn: () => Promise<void>) => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="comparison-stage" data-testid="conflict-comparison-view">
      <div className="comparison-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onCloseComparison}
            data-testid="close-comparison-btn"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Review
          </button>
          <div>
            <strong style={{ fontSize: 15 }}>Compare items &amp; supporting evidence</strong>
            <div className="field-hint">
              Viewing this comparison makes no decision automatically. Choose an explicit outcome below.
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 280 }}>
          <label className="field-label" htmlFor="compare-partner-select" style={{ whiteSpace: 'nowrap' }}>
            Compare with:
          </label>
          <select
            id="compare-partner-select"
            className="select-input"
            value={activeRight?.id ?? ''}
            onChange={(e) => onChangeRightRecord(e.target.value)}
            data-testid="comparison-partner-select"
          >
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                [{c.lifecycleState === 'accepted' ? 'Confirmed' : c.lifecycleState === 'proposed' ? 'Suggested' : c.lifecycleState}] {truncateText(c.statement, 64)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="inline-banner inline-banner-error" role="alert" data-testid="comparison-error">
          <span>{error}</span>
        </div>
      )}

      {activeRight ? (
        <>
          <div className="comparison-panes">
            {/* Pane A */}
            <section className="comparison-column" aria-label="First compared item">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span className="inspector-section-label">
                  Item A · {formatRecordTypeLabel(leftRecord.type)}
                </span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <LifecyclePill state={leftRecord.lifecycleState} staleReason={leftRecord.staleReason} />
                  <QuoteMatchPill status={leftRecord.quotationVerification.status} />
                </div>
              </div>

              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                {leftRecord.statement}
              </h3>

              {leftRecord.rationale && (
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
                  Rationale: {leftRecord.rationale}
                </p>
              )}

              {!leftEligible && (
                <div className="callout-box callout-error">
                  Item A has deleted or outdated source evidence and cannot supersede another item until its source is reviewed.
                </div>
              )}

              <PassageContextView
                source={sourcesById.get(leftRecord.sourceId)}
                revision={revisionsById.get(leftRecord.sourceRevisionId)}
                quotation={leftRecord.quotation}
                verification={leftRecord.quotationVerification}
              />
            </section>

            {/* Pane B */}
            <section className="comparison-column" aria-label="Second compared item">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span className="inspector-section-label">
                  Item B · {formatRecordTypeLabel(activeRight.type)}
                </span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <LifecyclePill state={activeRight.lifecycleState} staleReason={activeRight.staleReason} />
                  <QuoteMatchPill status={activeRight.quotationVerification.status} />
                </div>
              </div>

              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                {activeRight.statement}
              </h3>

              {activeRight.rationale && (
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
                  Rationale: {activeRight.rationale}
                </p>
              )}

              {!rightEligible && (
                <div className="callout-box callout-error">
                  Item B has deleted or outdated source evidence and cannot supersede another item until its source is reviewed.
                </div>
              )}

              <PassageContextView
                source={sourcesById.get(activeRight.sourceId)}
                revision={revisionsById.get(activeRight.sourceRevisionId)}
                quotation={activeRight.quotation}
                verification={activeRight.quotationVerification}
              />
            </section>
          </div>

          <div className="comparison-footer">
            <div className="field-hint">
              Explicit resolution — timestamps never decide automatically:
            </div>
            <div className="comparison-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || !leftEligible}
                title={
                  leftEligible
                    ? `Keep "${leftRecord.statement}" confirmed and reject "${activeRight.statement}"`
                    : 'Item A needs active current source backing before it can be confirmed.'
                }
                onClick={() =>
                  void runResolution(() =>
                    onKeepOneRejectOther({
                      keepRecordId: leftRecord.id,
                      rejectRecordId: activeRight.id,
                    }),
                  )
                }
                data-testid="keep-left-reject-right-btn"
              >
                Keep Item A &amp; reject Item B
              </button>

              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !rightEligible}
                title={
                  rightEligible
                    ? `Confirm "${activeRight.statement}" and mark "${leftRecord.statement}" as Superseded`
                    : 'Item B needs active current source backing before it can supersede Item A.'
                }
                onClick={() =>
                  void runResolution(() =>
                    onSupersede({
                      priorRecordId: leftRecord.id,
                      replacementRecordId: activeRight.id,
                    }),
                  )
                }
                data-testid="supersede-left-with-right-btn"
              >
                Confirm Item B to supersede Item A
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || !leftEligible}
                onClick={() =>
                  void runResolution(() =>
                    onSupersede({
                      priorRecordId: activeRight.id,
                      replacementRecordId: leftRecord.id,
                    }),
                  )
                }
                data-testid="supersede-right-with-left-btn"
              >
                Confirm Item A to supersede Item B
              </button>

              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() =>
                  void runResolution(() =>
                    onLeaveUnresolved({
                      recordAId: leftRecord.id,
                      recordBId: activeRight.id,
                    }),
                  )
                }
                data-testid="comparison-leave-unresolved-btn"
              >
                Leave unresolved
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="empty-pane-state">
          <p>Add at least one more item to compare passages side by side.</p>
        </div>
      )}
    </div>
  );
};
