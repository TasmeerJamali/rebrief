import React, { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  GitCompare,
  History,
} from 'lucide-react';
import type { EvidenceRecord, Source, SourceRevision } from '../domain/types';

interface EvidenceDrawerProps {
  selectedRecord: EvidenceRecord | null;
  comparisonRecord: EvidenceRecord | null;
  selectedSource: Source | null;
  sourcesById: ReadonlyMap<string, Source>;
  revisionsById: ReadonlyMap<string, SourceRevision>;
  allSourceRevisions: readonly SourceRevision[];
  onClearComparison: () => void;
  onUseSelectionForManualRecord?: (sourceId: string, selectedQuote: string) => void;
}

function renderHighlightedSourceText(
  content: string,
  record: EvidenceRecord | null,
): React.ReactNode {
  if (
    !record ||
    record.quotationVerification.status !== 'exact_unique' ||
    record.quotationVerification.startOffset === null ||
    record.quotationVerification.endOffset === null
  ) {
    return content;
  }

  const start = record.quotationVerification.startOffset;
  const end = record.quotationVerification.endOffset;
  if (start < 0 || end > content.length || start >= end) {
    return content;
  }

  return (
    <>
      {content.slice(0, start)}
      <mark className="evidence-highlight" data-testid="highlighted-source-passage">
        {content.slice(start, end)}
      </mark>
      {content.slice(end)}
    </>
  );
}

export const EvidenceDrawer: React.FC<EvidenceDrawerProps> = ({
  selectedRecord,
  comparisonRecord,
  selectedSource,
  sourcesById,
  revisionsById,
  allSourceRevisions,
  onClearComparison,
  onUseSelectionForManualRecord,
}) => {
  const [inspectingRevId, setInspectingRevId] = useState<string | null>(null);
  const [capturedSelection, setCapturedSelection] = useState<string>('');

  // Conflict side-by-side mode
  if (selectedRecord && comparisonRecord) {
    const srcA = sourcesById.get(selectedRecord.sourceId);
    const revA = revisionsById.get(selectedRecord.sourceRevisionId);
    const srcB = sourcesById.get(comparisonRecord.sourceId);
    const revB = revisionsById.get(comparisonRecord.sourceRevisionId);

    return (
      <aside className="evidence-drawer" aria-label="Conflict Passage Comparison" data-testid="evidence-drawer">
        <div className="drawer-header">
          <div className="inline-icon-text">
            <GitCompare size={16} aria-hidden="true" />
            <h2>Conflict Evidence Comparison</h2>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={onClearComparison}
          >
            Exit Split View
          </button>
        </div>

        <p className="micro-note">
          Compare both supporting passages directly. Newer brainstorms never override an
          accepted decision unless you explicitly supersede it.
        </p>

        <div className="conflict-split-stack" data-testid="conflict-comparison-view">
          {[
            { label: 'Record A', rec: selectedRecord, src: srcA, rev: revA },
            { label: 'Record B', rec: comparisonRecord, src: srcB, rev: revB },
          ].map(({ label, rec, src, rev }) => (
            <div key={rec.id} className="conflict-pane">
              <div className="conflict-pane-meta">
                <span className="eyebrow-tag">{label}</span>
                <span className={`status-pill status-${rec.lifecycleState === 'accepted' ? 'accepted' : 'review'}`}>
                  {rec.lifecycleState.toUpperCase()}
                </span>
              </div>
              <h4>{rec.statement}</h4>
              <p className="micro-note">
                Source: <strong>{src?.title ?? 'Unknown'}</strong> (Rev #
                {rev?.revisionNumber ?? '?'}, Date: {rev?.recordedDateSnapshot ?? 'unknown'})
              </p>
              <pre className="source-passage-box">
                {rev ? renderHighlightedSourceText(rev.content, rec) : rec.quotation}
              </pre>
            </div>
          ))}
        </div>
      </aside>
    );
  }

  // Determine which source & revision to display
  const activeSource = selectedRecord
    ? sourcesById.get(selectedRecord.sourceId) ?? selectedSource
    : selectedSource;

  const sourceRevs = activeSource
    ? allSourceRevisions
        .filter((r) => r.sourceId === activeSource.id)
        .sort((a, b) => b.revisionNumber - a.revisionNumber)
    : [];

  const targetRevision = selectedRecord
    ? revisionsById.get(inspectingRevId ?? selectedRecord.sourceRevisionId) ??
      (activeSource ? revisionsById.get(activeSource.currentRevisionId) : undefined)
    : activeSource
      ? revisionsById.get(inspectingRevId ?? activeSource.currentRevisionId)
      : undefined;

  const handleTextMouseUp = () => {
    const sel = window.getSelection()?.toString().trim() ?? '';
    setCapturedSelection(sel.length >= 6 ? sel : '');
  };

  return (
    <aside className="evidence-drawer" aria-label="Source Evidence Inspector" data-testid="evidence-drawer">
      <div className="drawer-header">
        <div className="inline-icon-text">
          <BookOpen size={16} aria-hidden="true" />
          <h2>Evidence Inspector</h2>
        </div>
      </div>

      {!activeSource || !targetRevision ? (
        <div className="empty-box">
          <BookOpen size={20} aria-hidden="true" />
          <p>Select any record or source to inspect its exact stored passage.</p>
          <span>
            Exact quotation checks prove wording exists in an immutable source revision;
            human review decides project truth.
          </span>
        </div>
      ) : (
        <div className="drawer-body">
          {selectedRecord && (
            <div className="evidence-verification-card" data-testid="evidence-verification-card">
              <div className="verification-header">
                {selectedRecord.quotationVerification.status === 'exact_unique' ? (
                  <span className="status-pill status-accepted">
                    <CheckCircle2 size={13} aria-hidden="true" /> Exact Unique Source Match
                  </span>
                ) : selectedRecord.quotationVerification.status === 'exact_ambiguous' ? (
                  <span className="status-pill status-review">
                    <AlertTriangle size={13} aria-hidden="true" /> Ambiguous Match (Unverified)
                  </span>
                ) : (
                  <span className="status-pill status-unverified">
                    <AlertTriangle size={13} aria-hidden="true" /> Unverified Quotation
                  </span>
                )}
                <span className="micro-note">Record `{selectedRecord.id}`</span>
              </div>
              <p className="verification-statement">{selectedRecord.statement}</p>
              <p className="micro-note">{selectedRecord.quotationVerification.note}</p>
            </div>
          )}

          <div className="revision-meta-bar">
            <div>
              <h3 className="drawer-source-title">{activeSource.title}</h3>
              <div className="micro-note">
                Author: {targetRevision.authorSnapshot ?? 'unknown'} · Recorded Date:{' '}
                <strong>{targetRevision.recordedDateSnapshot ?? 'unknown'}</strong>
              </div>
              <div className="micro-note">
                Revision #{targetRevision.revisionNumber} (<code>{targetRevision.id}</code>) ·
                SHA-256: <code>{targetRevision.contentHash.slice(0, 16)}…</code>
              </div>
            </div>

            {sourceRevs.length > 1 && (
              <label className="rev-selector-label">
                <History size={13} aria-hidden="true" />
                <select
                  value={targetRevision.id}
                  onChange={(e) => setInspectingRevId(e.target.value)}
                  aria-label="Inspect Source Revision"
                  data-testid="revision-history-select"
                >
                  {sourceRevs.map((r) => (
                    <option key={r.id} value={r.id}>
                      Rev #{r.revisionNumber} ({r.recordedDateSnapshot ?? 'unknown'})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {targetRevision.changeSummary && targetRevision.revisionNumber > 1 && (
            <div className="callout callout-subtle">
              <strong>Rev #{targetRevision.revisionNumber} note:</strong>{' '}
              {targetRevision.changeSummary}
            </div>
          )}

          {capturedSelection && onUseSelectionForManualRecord && (
            <div className="selection-helper-bar">
              <span className="micro-note">
                Selected {capturedSelection.length} chars from source
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => {
                  onUseSelectionForManualRecord(activeSource.id, capturedSelection);
                  setCapturedSelection('');
                }}
                data-testid="create-record-from-selection-btn"
              >
                + Create Record from Selection
              </button>
            </div>
          )}

          <pre
            className="source-passage-box"
            onMouseUp={handleTextMouseUp}
            data-testid="drawer-source-content"
          >
            {renderHighlightedSourceText(
              targetRevision.content,
              selectedRecord && selectedRecord.sourceRevisionId === targetRevision.id
                ? selectedRecord
                : null,
            )}
          </pre>
        </div>
      )}
    </aside>
  );
};
