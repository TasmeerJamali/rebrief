import React, { useMemo, useState } from 'react';
import { Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { INPUT_BUDGET } from '../../domain/limits';
import type { BrowserLocalAiEnvironmentReport } from '../../ai/firebaseRuntime';
import type { EvidenceRecord, Source, SourceRevision } from '../../domain/types';

interface SourcesScreenProps {
  readonly hasWorkspace: boolean;
  readonly sources: readonly Source[];
  readonly revisions: readonly SourceRevision[];
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly records: readonly EvidenceRecord[];
  readonly selectedSourceId: string | null;
  readonly envReport: BrowserLocalAiEnvironmentReport | null;
  readonly preparingLocalModel: boolean;
  readonly prepareProgress: number | null;
  readonly currentExtraction: {
    readonly sourceId: string;
    readonly progressLabel: string;
  } | null;
  readonly onSelectSource: (sourceId: string) => void;
  readonly onOpenAddNotes: () => void;
  readonly onOpenReplaceSource: (source: Source) => void;
  readonly onDeleteSource: (sourceId: string) => Promise<void>;
  readonly onTrySampleProject: () => Promise<void>;
  readonly onPrepareLocalAi: () => Promise<void>;
  readonly onExtractFromSource: (sourceId: string) => Promise<void>;
  readonly onCancelExtraction: () => void;
  readonly onCreateManualFromSelection: (sourceId: string, quote: string) => void;
}

export const SourcesScreen: React.FC<SourcesScreenProps> = ({
  hasWorkspace,
  sources,
  revisions,
  revisionsById,
  records,
  selectedSourceId,
  envReport,
  preparingLocalModel,
  prepareProgress,
  currentExtraction,
  onSelectSource,
  onOpenAddNotes,
  onOpenReplaceSource,
  onDeleteSource,
  onTrySampleProject,
  onPrepareLocalAi,
  onExtractFromSource,
  onCancelExtraction,
  onCreateManualFromSelection,
}) => {
  const [viewedRevisionId, setViewedRevisionId] = useState<string | null>(null);
  const [selectedTextSnippet, setSelectedTextSnippet] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activeSourcesCount = sources.filter((s) => s.status === 'active').length;

  const selectedSource = useMemo(() => {
    if (sources.length === 0) return null;
    return (
      sources.find((s) => s.id === selectedSourceId) ??
      sources.find((s) => s.status === 'active') ??
      sources[0] ??
      null
    );
  }, [selectedSourceId, sources]);

  const sourceRevisionHistory = useMemo(() => {
    if (!selectedSource) return [];
    return revisions
      .filter((r) => r.sourceId === selectedSource.id)
      .sort((a, b) => b.revisionNumber - a.revisionNumber);
  }, [revisions, selectedSource]);

  const displayedRevision = useMemo(() => {
    if (!selectedSource) return null;
    if (viewedRevisionId) {
      const match = sourceRevisionHistory.find((r) => r.id === viewedRevisionId);
      if (match) return match;
    }
    return revisionsById.get(selectedSource.currentRevisionId) ?? sourceRevisionHistory[0] ?? null;
  }, [revisionsById, selectedSource, sourceRevisionHistory, viewedRevisionId]);

  if (!hasWorkspace || sources.length === 0) {
    return (
      <div className="first-use-wrap" data-testid="welcome-empty-state">
        <div className="first-use-sheet">
          <h2 className="first-use-title">Pick up where you left off.</h2>
          <p className="first-use-copy">
            Add notes from your last session to prepare a brief for your next one.
          </p>
          <div className="first-use-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onOpenAddNotes}
              data-testid="first-use-add-notes-btn"
            >
              <Plus size={15} aria-hidden="true" />
              Add notes
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void onTrySampleProject()}
              data-testid="welcome-load-sample-btn"
            >
              Try sample project
            </button>
          </div>
          <p className="field-hint" style={{ margin: 0 }}>
            Supports pasted text and UTF-8 <code>.txt</code> or <code>.md</code> files · Up to{' '}
            {INPUT_BUDGET.MAX_ACTIVE_SOURCES} active sources · {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString()}{' '}
            characters per source. Stored locally in your browser.
          </p>
        </div>
      </div>
    );
  }

  const isExtractingSelected =
    selectedSource !== null && currentExtraction?.sourceId === selectedSource.id;
  const localAvailability = envReport?.availability ?? 'unsupported';
  const isMobileUserAgent = Boolean(
    envReport && !envReport.isChromeDesktop && envReport.userAgentSummary.includes('Mobile'),
  );

  return (
    <div className="sources-grid" data-testid="sources-screen">
      <aside className="sources-list-pane" aria-label="Project sources">
        <div className="sources-list-header">
          <span data-testid="source-budget-indicator">
            {activeSourcesCount} / {INPUT_BUDGET.MAX_ACTIVE_SOURCES} active sources
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ minHeight: 30, padding: '4px 10px', fontSize: 12.5 }}
            disabled={activeSourcesCount >= INPUT_BUDGET.MAX_ACTIVE_SOURCES}
            onClick={onOpenAddNotes}
            data-testid="open-import-source-btn"
          >
            <Plus size={14} aria-hidden="true" />
            Add notes
          </button>
        </div>

        <div className="sources-rows" role="list">
          {sources.map((src) => {
            const curRev = revisionsById.get(src.currentRevisionId);
            const itemCount = records.filter(
              (r) =>
                r.sourceId === src.id &&
                r.lifecycleState !== 'rejected' &&
                r.lifecycleState !== 'superseded',
            ).length;
            const isSelected = selectedSource?.id === src.id;

            return (
              <button
                key={src.id}
                type="button"
                role="listitem"
                className={`source-row-btn ${isSelected ? 'source-row-selected' : ''}`}
                onClick={() => {
                  onSelectSource(src.id);
                  setViewedRevisionId(null);
                  setSelectedTextSnippet('');
                  setConfirmDeleteId(null);
                }}
                data-testid={`source-row-${src.id}`}
              >
                <span className="source-row-title">{src.title}</span>
                <span className="source-row-sub">
                  <span>Rev #{curRev?.revisionNumber ?? 1}</span>
                  <span>·</span>
                  <span>
                    {src.status === 'deleted'
                      ? 'Deleted'
                      : `${(curRev?.charCount ?? 0).toLocaleString()} chars`}
                  </span>
                  {itemCount > 0 && (
                    <>
                      <span>·</span>
                      <span>
                        {itemCount} item{itemCount === 1 ? '' : 's'}
                      </span>
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      <section className="source-reader-pane" aria-label="Selected source contents">
        {selectedSource && displayedRevision ? (
          <>
            <div className="source-reader-header">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
                  {selectedSource.title}
                </h2>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  <span>
                    Author: {displayedRevision.authorSnapshot ?? 'Not specified'}
                  </span>
                  <span>·</span>
                  <span>
                    Date: {displayedRevision.recordedDateSnapshot ?? 'Unknown'}
                  </span>
                  <span>·</span>
                  <span>{displayedRevision.charCount.toLocaleString()} characters</span>
                  {selectedSource.status === 'deleted' && (
                    <span className="status-pill pill-error">Deleted source</span>
                  )}
                </div>
                {displayedRevision.changeSummary && displayedRevision.revisionNumber > 1 && (
                  <div className="field-hint">
                    Revision #{displayedRevision.revisionNumber} note: {displayedRevision.changeSummary}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                {sourceRevisionHistory.length > 1 && (
                  <select
                    aria-label="Select revision to view"
                    className="select-input"
                    style={{ width: 'auto', minHeight: 32, padding: '4px 8px', fontSize: 13 }}
                    value={displayedRevision.id}
                    onChange={(e) => setViewedRevisionId(e.target.value)}
                    data-testid="source-revision-select"
                  >
                    {sourceRevisionHistory.map((rev) => (
                      <option key={rev.id} value={rev.id}>
                        Revision #{rev.revisionNumber}
                        {rev.id === selectedSource.currentRevisionId ? ' (Current)' : ' (Previous)'}
                      </option>
                    ))}
                  </select>
                )}

                {selectedSource.status === 'active' && (
                  <>
                    {isExtractingSelected ? (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={onCancelExtraction}
                        data-testid="cancel-extract-btn"
                      >
                        Cancel ({currentExtraction?.progressLabel})
                      </button>
                    ) : localAvailability === 'available' ? (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={Boolean(currentExtraction)}
                        onClick={() => void onExtractFromSource(selectedSource.id)}
                        data-testid={`extract-source-btn-${selectedSource.id}`}
                      >
                        <Sparkles size={14} aria-hidden="true" />
                        Extract suggestions
                      </button>
                    ) : localAvailability === 'downloadable' ||
                      localAvailability === 'downloading' ? (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={preparingLocalModel}
                        onClick={() => void onPrepareLocalAi()}
                        data-testid="contextual-prepare-ai-btn"
                      >
                        {preparingLocalModel
                          ? `Preparing local AI (${prepareProgress ?? 0}%)…`
                          : 'Prepare on-device AI'}
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() =>
                        onCreateManualFromSelection(selectedSource.id, selectedTextSnippet)
                      }
                      data-testid="source-add-manual-item-btn"
                    >
                      <Plus size={14} aria-hidden="true" />
                      {selectedTextSnippet ? 'Create item from selection' : 'Add item manually'}
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => onOpenReplaceSource(selectedSource)}
                      data-testid={`replace-source-btn-${selectedSource.id}`}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      Replace
                    </button>

                    {confirmDeleteId === selectedSource.id ? (
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDeleteSource(selectedSource.id);
                        }}
                        data-testid={`confirm-delete-source-btn-${selectedSource.id}`}
                      >
                        Confirm delete
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Delete ${selectedSource.title}`}
                        title="Delete source"
                        onClick={() => setConfirmDeleteId(selectedSource.id)}
                        data-testid={`delete-source-btn-${selectedSource.id}`}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {selectedSource.status === 'active' &&
              localAvailability !== 'available' &&
              localAvailability !== 'downloadable' &&
              localAvailability !== 'downloading' && (
                <div
                  className="inline-banner inline-banner-info"
                  style={{ padding: '8px 24px', fontSize: 13 }}
                >
                  <span>
                    {isMobileUserAgent
                      ? 'On-device AI extraction requires desktop Chrome 139+. You can read notes, add items manually, review changes, and export handoffs here.'
                      : 'On-device AI is unavailable in this browser profile. Select any passage below and click "Add item manually", or check Settings → This device.'}
                  </span>
                </div>
              )}

            <div
              className="source-reader-body"
              onMouseUp={() => {
                const sel = window.getSelection()?.toString().trim() ?? '';
                setSelectedTextSnippet(sel.length >= 6 && sel.length <= 1200 ? sel : '');
              }}
            >
              <pre
                className="source-document-text"
                data-testid="drawer-source-content"
              >
                {displayedRevision.content}
              </pre>
            </div>
          </>
        ) : (
          <div className="empty-pane-state">
            <p>Select a source on the left to read its contents.</p>
          </div>
        )}
      </section>
    </div>
  );
};
