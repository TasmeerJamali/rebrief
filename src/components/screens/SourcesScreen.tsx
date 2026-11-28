import React, { useMemo, useState } from 'react';
import { MoreHorizontal, Plus } from 'lucide-react';
import { findPrivateMarkedRanges } from '../../domain/evidence';
import { INPUT_BUDGET } from '../../domain/limits';
import type { BrowserLocalAiEnvironmentReport } from '../../ai/firebaseRuntime';
import type { EvidenceRecord, Source, SourceRevision } from '../../domain/types';
import type { ExtractionProgress } from '../../state/useRebriefController';
import { DropdownMenu } from '../primitives/DropdownMenu';
import { ModalDialog } from '../primitives/ModalDialog';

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
  readonly extraction: ExtractionProgress | null;
  readonly onSelectSource: (sourceId: string) => void;
  readonly onOpenAddNotes: () => void;
  readonly onOpenReplaceSource: (source: Source) => void;
  readonly onDeleteSource: (sourceId: string) => Promise<void>;
  readonly onTrySampleProject: () => void;
  readonly onPrepareLocalAi: () => void;
  readonly onExtract: (sourceIds: readonly string[]) => void;
  readonly onCancelExtraction: () => void;
  readonly onAddItemFromSource: (sourceId: string, quote: string) => void;
  readonly onOpenDeviceSettings: () => void;
}

export const FirstUse: React.FC<{
  readonly onOpenAddNotes: () => void;
  readonly onTrySampleProject: () => void;
}> = ({ onOpenAddNotes, onTrySampleProject }) => (
  <div className="first-use" data-testid="welcome-empty-state">
    <div className="first-use-inner">
      <h2 className="first-use-title">Pick up where you left off.</h2>
      <p className="first-use-copy">
        Add notes from your last session to prepare a brief for your next one.
      </p>
      <div className="first-use-actions">
        <button
          type="button"
          className="btn btn--primary"
          onClick={onOpenAddNotes}
          data-testid="first-use-add-notes-btn"
        >
          <Plus size={15} aria-hidden="true" />
          Add notes
        </button>
        <button
          type="button"
          className="btn"
          onClick={onTrySampleProject}
          data-testid="welcome-load-sample-btn"
        >
          Try sample project
        </button>
      </div>
      <p className="first-use-limits">
        Paste text or add UTF-8 .txt and .md files. Up to {INPUT_BUDGET.MAX_ACTIVE_SOURCES} sources
        of {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString('en-US')} characters each. Notes are stored
        in this browser only.
      </p>
    </div>
  </div>
);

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
  extraction,
  onSelectSource,
  onOpenAddNotes,
  onOpenReplaceSource,
  onDeleteSource,
  onTrySampleProject,
  onPrepareLocalAi,
  onExtract,
  onCancelExtraction,
  onAddItemFromSource,
  onOpenDeviceSettings,
}) => {
  const [viewedRevisionId, setViewedRevisionId] = useState<string | null>(null);
  const [selectedText, setSelectedText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Source | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const activeCount = sources.filter((s) => s.status === 'active').length;

  const selectedSource = useMemo(
    () =>
      sources.find((s) => s.id === selectedSourceId) ??
      sources.find((s) => s.status === 'active') ??
      sources[0] ??
      null,
    [selectedSourceId, sources],
  );

  const revisionHistory = useMemo(
    () =>
      selectedSource
        ? revisions
            .filter((r) => r.sourceId === selectedSource.id)
            .sort((a, b) => b.revisionNumber - a.revisionNumber)
        : [],
    [revisions, selectedSource],
  );

  const displayedRevision = useMemo(() => {
    if (!selectedSource) return null;
    return (
      revisionHistory.find((r) => r.id === viewedRevisionId) ??
      revisionsById.get(selectedSource.currentRevisionId) ??
      revisionHistory[0] ??
      null
    );
  }, [revisionHistory, revisionsById, selectedSource, viewedRevisionId]);

  const hasPrivateMarkedPassage = useMemo(
    () => (displayedRevision ? findPrivateMarkedRanges(displayedRevision.content).length > 0 : false),
    [displayedRevision],
  );

  if (!hasWorkspace || sources.length === 0) {
    return <FirstUse onOpenAddNotes={onOpenAddNotes} onTrySampleProject={onTrySampleProject} />;
  }

  const availability = envReport?.availability ?? 'unsupported';
  const isActive = selectedSource?.status === 'active';
  const isCurrentRevision =
    Boolean(selectedSource && displayedRevision) &&
    displayedRevision!.id === selectedSource!.currentRevisionId;
  const extractingThis = Boolean(
    extraction && selectedSource && extraction.currentSourceId === selectedSource.id,
  );
  const dependentCount = deleteTarget
    ? records.filter(
        (r) =>
          r.sourceId === deleteTarget.id &&
          r.lifecycleState !== 'rejected' &&
          r.lifecycleState !== 'superseded',
      ).length
    : 0;

  return (
    <div className="sources" data-testid="sources-screen">
      <aside className="source-list" aria-label="Sources in this project">
        <div className="source-list-head">
          <span data-testid="source-budget-indicator">
            {activeCount} of {INPUT_BUDGET.MAX_ACTIVE_SOURCES} sources
          </span>
          <button
            type="button"
            className="btn"
            disabled={activeCount >= INPUT_BUDGET.MAX_ACTIVE_SOURCES}
            title={
              activeCount >= INPUT_BUDGET.MAX_ACTIVE_SOURCES
                ? 'This project already has the maximum number of sources. Delete or replace one first.'
                : undefined
            }
            onClick={onOpenAddNotes}
            data-testid="open-import-source-btn"
          >
            <Plus size={14} aria-hidden="true" />
            Add notes
          </button>
        </div>

        <ul className="source-rows">
          {sources.map((src) => {
            const curRev = revisionsById.get(src.currentRevisionId);
            const itemCount = records.filter(
              (r) =>
                r.sourceId === src.id &&
                r.lifecycleState !== 'rejected' &&
                r.lifecycleState !== 'superseded',
            ).length;
            const needsReview = records.filter(
              (r) => r.sourceId === src.id && r.lifecycleState === 'needs_review',
            ).length;
            return (
              <li key={src.id}>
                <button
                  type="button"
                  className={`source-row ${src.status === 'deleted' ? 'source-row--deleted' : ''}`}
                  aria-current={selectedSource?.id === src.id ? 'true' : undefined}
                  onClick={() => {
                    onSelectSource(src.id);
                    setViewedRevisionId(null);
                    setSelectedText('');
                  }}
                  data-testid={`source-row-${src.id}`}
                >
                  <span className="source-row-title">{src.title}</span>
                  <span className="source-row-meta">
                    {src.status === 'deleted' ? (
                      <span>Deleted</span>
                    ) : (
                      <>
                        <span>Revision {curRev?.revisionNumber ?? 1}</span>
                        <span>
                          {itemCount === 0
                            ? 'No items yet'
                            : `${itemCount} item${itemCount === 1 ? '' : 's'}`}
                        </span>
                      </>
                    )}
                    {needsReview > 0 && (
                      <span className="row-meta-flag">{needsReview} to review</span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="reader" aria-label="Selected source">
        {selectedSource && displayedRevision ? (
          <>
            <div className="reader-head">
              <div style={{ minWidth: 0, flex: '1 1 320px' }}>
                <h2 className="reader-title">{selectedSource.title}</h2>
                <div className="reader-meta">
                  <span>{displayedRevision.authorSnapshot ?? 'Author not recorded'}</span>
                  <span>
                    {displayedRevision.recordedDateSnapshot
                      ? `Dated ${displayedRevision.recordedDateSnapshot}`
                      : 'Date unknown'}
                  </span>
                  <span>{displayedRevision.charCount.toLocaleString('en-US')} characters</span>
                  <span>
                    Revision {displayedRevision.revisionNumber}
                    {isCurrentRevision ? '' : ' (not current)'}
                  </span>
                </div>
              </div>

              <div className="reader-actions">
                {revisionHistory.length > 1 && (
                  <select
                    aria-label="Revision to read"
                    className="select"
                    style={{ width: 'auto' }}
                    value={displayedRevision.id}
                    onChange={(e) => setViewedRevisionId(e.target.value)}
                    data-testid="source-revision-select"
                  >
                    {revisionHistory.map((rev) => (
                      <option key={rev.id} value={rev.id}>
                        Revision {rev.revisionNumber}
                        {rev.id === selectedSource.currentRevisionId ? ' (current)' : ''}
                      </option>
                    ))}
                  </select>
                )}

                {isActive && (
                  <>
                    {extractingThis ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={onCancelExtraction}
                        data-testid="cancel-extract-btn"
                      >
                        Cancel reading
                      </button>
                    ) : availability === 'available' ? (
                      <button
                        type="button"
                        className="btn btn--primary"
                        disabled={Boolean(extraction)}
                        onClick={() => onExtract([selectedSource.id])}
                        data-testid={`extract-source-btn-${selectedSource.id}`}
                      >
                        Suggest items on this device
                      </button>
                    ) : availability === 'downloadable' || availability === 'downloading' ? (
                      <button
                        type="button"
                        className="btn btn--primary"
                        disabled={preparingLocalModel}
                        onClick={onPrepareLocalAi}
                        data-testid="contextual-prepare-ai-btn"
                      >
                        {preparingLocalModel
                          ? `Preparing on-device AI${prepareProgress !== null ? ` (${prepareProgress}%)` : ''}`
                          : 'Prepare on-device AI'}
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="btn"
                      onClick={() => onAddItemFromSource(selectedSource.id, selectedText)}
                      data-testid="source-add-manual-item-btn"
                    >
                      {selectedText ? 'Add item from selection' : 'Add item'}
                    </button>

                    <DropdownMenu
                      trigger={<MoreHorizontal size={16} aria-hidden="true" />}
                      ariaLabel={`More actions for ${selectedSource.title}`}
                      triggerClassName="icon-btn"
                      showChevron={false}
                      testId="source-more-actions-btn"
                      items={[
                        {
                          id: 'replace',
                          label: 'Replace with a new revision',
                          description: 'Items that cite this source will need review.',
                          testId: `replace-source-btn-${selectedSource.id}`,
                          onSelect: () => onOpenReplaceSource(selectedSource),
                        },
                        {
                          id: 'delete',
                          label: 'Delete source',
                          danger: true,
                          testId: `delete-source-btn-${selectedSource.id}`,
                          onSelect: () => {
                            setDeleteError(null);
                            setDeleteTarget(selectedSource);
                          },
                        },
                      ]}
                    />
                  </>
                )}
              </div>
            </div>

            {!isActive && (
              <div className="reader-note reader-note--warning">
                This source was deleted. Its text is kept so earlier decisions can still be traced,
                but it can no longer support a current item.
              </div>
            )}
            {isActive && !isCurrentRevision && (
              <div className="reader-note">
                You are reading an earlier revision. Items are always confirmed against the current
                one.
              </div>
            )}
            {isActive && extractingThis && (
              <div className="reader-note" role="status">
                Reading these notes on this device
                {extraction && extraction.sourceIds.length > 1
                  ? ` (source ${extraction.currentIndex + 1} of ${extraction.sourceIds.length})`
                  : ''}
                . Nothing is being sent anywhere.
              </div>
            )}
            {isActive &&
              !extractingThis &&
              (availability === 'unavailable' || availability === 'unsupported') && (
                <div className="reader-note" data-testid="local-ai-unavailable-note">
                  {envReport?.isMobile
                    ? 'On-device suggestions need desktop Chrome. Here you can read notes, add items by hand, review and export.'
                    : 'This browser has no on-device model available, so suggestions are off. Your notes are never sent to the cloud instead. Select a passage and choose "Add item from selection".'}{' '}
                  <button type="button" className="btn btn--link" onClick={onOpenDeviceSettings}>
                    Check this device
                  </button>
                </div>
              )}

            {isActive && hasPrivateMarkedPassage && (
              <div className="reader-note" data-testid="private-passage-note">
                Part of these notes is labelled private. Suggestions that quote that part or
                repeat its wording are not offered. You can still add an item from it by hand.
              </div>
            )}

            <div
              className="reader-body"
              onMouseUp={() => {
                const sel = window.getSelection()?.toString().trim() ?? '';
                setSelectedText(sel.length >= 6 && sel.length <= 1200 ? sel : '');
              }}
              onKeyUp={() => {
                const sel = window.getSelection()?.toString().trim() ?? '';
                setSelectedText(sel.length >= 6 && sel.length <= 1200 ? sel : '');
              }}
            >
              {/* Source text is untrusted input. It is rendered as a text node, never as markup. */}
              <pre className="reader-text" data-testid="drawer-source-content">
                {displayedRevision.content}
              </pre>
            </div>
          </>
        ) : (
          <div className="empty">
            <span>Select a source to read it.</span>
          </div>
        )}
      </section>

      <ModalDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title="Delete this source?"
        testId="delete-source-dialog"
        footer={
          <>
            <button
              type="button"
              className="btn btn--quiet"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
              data-autofocus
            >
              Keep source
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={deleting}
              onClick={() => {
                if (!deleteTarget) return;
                setDeleting(true);
                setDeleteError(null);
                onDeleteSource(deleteTarget.id)
                  .then(() => setDeleteTarget(null))
                  .catch((err: unknown) =>
                    setDeleteError(err instanceof Error ? err.message : String(err)),
                  )
                  .finally(() => setDeleting(false));
              }}
              data-testid="confirm-delete-source-btn"
            >
              {deleting ? 'Deleting...' : 'Delete source'}
            </button>
          </>
        }
      >
        <p>
          "{deleteTarget?.title}" will no longer count as evidence.{' '}
          {dependentCount > 0
            ? `${dependentCount} item${dependentCount === 1 ? ' that cites it moves' : 's that cite it move'} to Needs review, and any saved handoff that used it is marked stale.`
            : 'No current item cites it.'}
        </p>
        <p className="field-hint">
          The text stays stored so history can still be traced. This cannot be undone from the app.
        </p>
        {deleteError && (
          <div className="callout callout--error" role="alert">
            {deleteError}
          </div>
        )}
      </ModalDialog>
    </div>
  );
};
