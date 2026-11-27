import React, { useState } from 'react';
import {
  AlertCircle,
  Cpu,
  FileText,
  History,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { decodeUtf8FileStrict, INPUT_BUDGET } from '../domain/limits';
import { SYNTHETIC_SAMPLE_SOURCES } from '../domain/sampleData';
import type { EvidenceRecord, Source, SourceRevision } from '../domain/types';

interface SourceRailProps {
  isSampleWorkspace: boolean;
  sources: readonly Source[];
  revisionsById: ReadonlyMap<string, SourceRevision>;
  records: readonly EvidenceRecord[];
  selectedSourceId: string | null;
  localAiReady: boolean;
  extractingSourceId: string | null;
  extractionProgressLabel: string | null;
  onSelectSource: (sourceId: string) => void;
  onImportSource: (params: {
    title: string;
    author: string | null;
    recordedDate: string | null;
    origin: 'paste' | 'file';
    fileName: string | null;
    content: string;
  }) => Promise<void>;
  onReplaceSource: (params: {
    sourceId: string;
    title: string;
    author: string | null;
    recordedDate: string | null;
    fileName: string | null;
    content: string;
    changeSummary: string | null;
  }) => Promise<void>;
  onDeleteSource: (sourceId: string) => Promise<void>;
  onExtractSourceOnDevice: (sourceId: string) => Promise<void>;
  onCancelExtraction: () => void;
}

export const SourceRail: React.FC<SourceRailProps> = ({
  isSampleWorkspace,
  sources,
  revisionsById,
  records,
  selectedSourceId,
  localAiReady,
  extractingSourceId,
  extractionProgressLabel,
  onSelectSource,
  onImportSource,
  onReplaceSource,
  onDeleteSource,
  onExtractSourceOnDevice,
  onCancelExtraction,
}) => {
  const [showImportModal, setShowImportModal] = useState(false);
  const [replaceTargetSource, setReplaceTargetSource] = useState<Source | null>(null);

  // Import/Replace form state
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [recordedDate, setRecordedDate] = useState('');
  const [content, setContent] = useState('');
  const [changeSummary, setChangeSummary] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [origin, setOrigin] = useState<'paste' | 'file'>('paste');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const activeSources = sources.filter((s) => s.status === 'active');
  const deletedSources = sources.filter((s) => s.status === 'deleted');

  const resetForm = () => {
    setTitle('');
    setAuthor('');
    setRecordedDate('');
    setContent('');
    setChangeSummary('');
    setFileName(null);
    setOrigin('paste');
    setFormError(null);
  };

  const openImport = () => {
    resetForm();
    setReplaceTargetSource(null);
    setShowImportModal(true);
  };

  const openReplace = (source: Source) => {
    const rev = revisionsById.get(source.currentRevisionId);
    setTitle(source.title);
    setAuthor(source.author ?? '');
    setRecordedDate(source.recordedDate ?? '');
    setContent(rev?.content ?? '');
    setChangeSummary('');
    setFileName(source.fileName);
    setOrigin('paste');
    setFormError(null);
    setReplaceTargetSource(source);
    setShowImportModal(true);
  };

  const handleLoadSampleRev2 = () => {
    const rev2 = SYNTHETIC_SAMPLE_SOURCES.sourceBRevisedReplacement;
    setTitle(rev2.title);
    setAuthor(rev2.author);
    setRecordedDate(rev2.recordedDate);
    setContent(rev2.content);
    setChangeSummary(rev2.changeSummary);
    setFormError(null);
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFormError(null);
    try {
      const decoded = await decodeUtf8FileStrict(file);
      setContent(decoded);
      setFileName(file.name);
      setOrigin('file');
      if (!title.trim()) {
        setTitle(file.name.replace(/\.(txt|md)$/i, ''));
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      if (replaceTargetSource) {
        await onReplaceSource({
          sourceId: replaceTargetSource.id,
          title,
          author: author.trim() || null,
          recordedDate: recordedDate.trim() || null,
          fileName,
          content,
          changeSummary: changeSummary.trim() || null,
        });
      } else {
        await onImportSource({
          title,
          author: author.trim() || null,
          recordedDate: recordedDate.trim() || null,
          origin,
          fileName,
          content,
        });
      }
      setShowImportModal(false);
      resetForm();
      setReplaceTargetSource(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const overCharBudget = content.length > INPUT_BUDGET.MAX_SOURCE_CHARS;

  return (
    <aside className="source-rail" aria-label="Workspace Sources">
      <div className="rail-header">
        <div>
          <h2>Sources</h2>
          <p className="budget-caption" data-testid="source-budget-indicator">
            <strong>
              {activeSources.length} / {INPUT_BUDGET.MAX_ACTIVE_SOURCES}
            </strong>{' '}
            active · max {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString()} chars each
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={openImport}
          data-testid="open-import-source-btn"
        >
          <Plus size={14} aria-hidden="true" />
          Import
        </button>
      </div>

      <p className="micro-note rail-privacy-note">
        Stored locally in IndexedDB (.txt/.md/UTF-8 paste). Raw source text uses{' '}
        <code>ONLY_ON_DEVICE</code> and never falls back to cloud.
      </p>

      {activeSources.length === 0 ? (
        <div className="empty-box" data-testid="empty-sources-state">
          <FileText size={20} aria-hidden="true" />
          <p>No active sources yet.</p>
          <span>Import a chat log, ADR, or progress note, or load the synthetic sample set.</span>
        </div>
      ) : (
        <ul className="source-list">
          {activeSources.map((src) => {
            const rev = revisionsById.get(src.currentRevisionId);
            const srcRecords = records.filter((r) => r.sourceId === src.id);
            const acceptedCount = srcRecords.filter(
              (r) => r.lifecycleState === 'accepted',
            ).length;
            const needsReviewCount = srcRecords.filter(
              (r) => r.lifecycleState === 'needs_review',
            ).length;
            const proposedCount = srcRecords.filter(
              (r) => r.lifecycleState === 'proposed',
            ).length;
            const isSelected = selectedSourceId === src.id;
            const isExtractingThis = extractingSourceId === src.id;

            return (
              <li
                key={src.id}
                className={`source-card ${isSelected ? 'source-card-selected' : ''} ${needsReviewCount > 0 ? 'source-card-review' : ''}`}
                data-testid={`source-card-${src.id}`}
              >
                <div
                  className="source-card-main"
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectSource(src.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectSource(src.id);
                    }
                  }}
                >
                  <div className="source-card-top">
                    <span className="rev-badge">Rev #{rev?.revisionNumber ?? 1}</span>
                    <span className="hash-mono" title={`SHA-256: ${rev?.contentHash ?? ''}`}>
                      #{rev?.contentHash.slice(0, 8)}
                    </span>
                  </div>
                  <h3 className="source-title">{src.title}</h3>
                  <div className="source-meta-line">
                    <span>Date: {src.recordedDate ?? 'unknown'}</span>
                    <span>·</span>
                    <span>{(rev?.charCount ?? 0).toLocaleString()} chars</span>
                  </div>
                  <div className="source-counts-row">
                    {needsReviewCount > 0 && (
                      <span className="status-pill status-review">
                        ! {needsReviewCount} Needs Review
                      </span>
                    )}
                    {acceptedCount > 0 && (
                      <span className="status-pill status-accepted">
                        ✓ {acceptedCount} Accepted
                      </span>
                    )}
                    {proposedCount > 0 && (
                      <span className="status-pill">? {proposedCount} Proposed</span>
                    )}
                  </div>
                </div>

                <div className="source-card-actions">
                  {isExtractingThis ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={onCancelExtraction}
                      data-testid={`cancel-extract-btn-${src.id}`}
                    >
                      <XCircle size={13} aria-hidden="true" />
                      Cancel ({extractionProgressLabel ?? 'Running…'})
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => void onExtractSourceOnDevice(src.id)}
                      disabled={extractingSourceId !== null}
                      title={
                        localAiReady
                          ? 'Extract candidate records locally using ONLY_ON_DEVICE'
                          : 'Local AI not yet prepared — click to attempt or check Capability Gate'
                      }
                      data-testid={`extract-source-btn-${src.id}`}
                    >
                      <Cpu size={13} aria-hidden="true" />
                      Extract Local
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => openReplace(src)}
                    disabled={extractingSourceId !== null}
                    data-testid={`replace-source-btn-${src.id}`}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    Replace
                  </button>

                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => void onDeleteSource(src.id)}
                    disabled={extractingSourceId !== null}
                    aria-label={`Delete ${src.title}`}
                    data-testid={`delete-source-btn-${src.id}`}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {deletedSources.length > 0 && (
        <details className="deleted-sources-group">
          <summary>
            <History size={13} aria-hidden="true" /> Deleted sources ({deletedSources.length})
          </summary>
          <ul>
            {deletedSources.map((ds) => (
              <li key={ds.id} className="deleted-source-item">
                <span>{ds.title}</span>
                <span className="micro-note">Archived in revision log</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {showImportModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="source-modal-heading"
        >
          <div className="modal-panel">
            <div className="modal-header">
              <h3 id="source-modal-heading">
                {replaceTargetSource
                  ? `Replace Source with Revision #${replaceTargetSource.revisionIds.length + 1}`
                  : 'Import Source Material (Local IndexedDB)'}
              </h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowImportModal(false)}
              >
                Close
              </button>
            </div>

            {replaceTargetSource && (
              <div className="callout callout-warn">
                <AlertCircle size={16} aria-hidden="true" />
                <div>
                  <strong>Change Review Guarantee:</strong> Replacing{' '}
                  <em>{replaceTargetSource.title}</em> keeps its logical ID (
                  <code>{replaceTargetSource.id}</code>), creates an immutable new revision hash,
                  and marks dependent accepted records &amp; handoffs as{' '}
                  <strong>Needs Review</strong>.
                  {isSampleWorkspace && replaceTargetSource.title.includes('Source B') && (
                    <div style={{ marginTop: '0.45rem' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={handleLoadSampleRev2}
                        data-testid="load-sample-rev2-btn"
                      >
                        Load Synthetic Sample Rev 2 (Scoped Internal Demo Target)
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            <form onSubmit={(e) => void handleSubmit(e)} className="stack-form">
              <div className="file-upload-bar">
                <label className="btn btn-secondary btn-sm file-label">
                  <Upload size={14} aria-hidden="true" />
                  <span>Load UTF-8 .txt or .md file</span>
                  <input
                    type="file"
                    accept=".txt,.md,text/plain,text/markdown"
                    onChange={(e) => void handleFilePicked(e)}
                    hidden
                    data-testid="source-file-input"
                  />
                </label>
                {fileName && <span className="micro-note">Loaded file: {fileName}</span>}
              </div>

              <label className="field-label">
                <span>Source Title *</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., ADR #04 — Architecture Review"
                  required
                  data-testid="source-title-input"
                />
              </label>

              <div className="two-col-fields">
                <label className="field-label">
                  <span>Author (optional)</span>
                  <input
                    type="text"
                    value={author}
                    onChange={(e) => setAuthor(e.target.value)}
                    placeholder="Leave blank if unknown"
                    data-testid="source-author-input"
                  />
                </label>
                <label className="field-label">
                  <span>Recorded Date (optional — unknown stays unknown)</span>
                  <input
                    type="text"
                    value={recordedDate}
                    onChange={(e) => setRecordedDate(e.target.value)}
                    placeholder="YYYY-MM-DD or leave blank if unknown"
                    data-testid="source-date-input"
                  />
                </label>
              </div>

              {replaceTargetSource && (
                <label className="field-label">
                  <span>Revision Note (optional)</span>
                  <input
                    type="text"
                    value={changeSummary}
                    onChange={(e) => setChangeSummary(e.target.value)}
                    placeholder="What changed in this revision?"
                    data-testid="source-change-summary-input"
                  />
                </label>
              )}

              <label className="field-label">
                <div className="label-row-between">
                  <span>Source Text (UTF-8) *</span>
                  <span
                    className={`char-counter ${overCharBudget ? 'char-counter-over' : ''}`}
                    data-testid="source-char-counter"
                  >
                    {content.length.toLocaleString()} /{' '}
                    {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString()} chars
                  </span>
                </div>
                <textarea
                  rows={9}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Paste meeting notes, coding assistant transcript excerpt, or decision record..."
                  required
                  data-testid="source-content-textarea"
                />
              </label>

              {formError && (
                <div className="probe-banner probe-error" role="alert" data-testid="source-import-error">
                  <AlertCircle size={15} aria-hidden="true" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowImportModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                  data-testid="submit-source-btn"
                >
                  {submitting
                    ? 'Saving…'
                    : replaceTargetSource
                      ? 'Save New Revision & Flag Dependents'
                      : 'Save to Local Workspace'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </aside>
  );
};
