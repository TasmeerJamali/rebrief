import React, { useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { decodeUtf8FileStrict, INPUT_BUDGET, validateSourceImportInput } from '../../domain/limits';
import { SYNTHETIC_SAMPLE_SOURCES } from '../../domain/sampleData';
import type { Source, SourceRevision } from '../../domain/types';
import { ModalDialog } from '../primitives/ModalDialog';

interface ImportNotesModalProps {
  readonly open: boolean;
  readonly mode: 'import' | 'replace';
  readonly activeSourceCount: number;
  readonly targetSource?: Source | null;
  readonly targetRevision?: SourceRevision | null;
  readonly isSampleWorkspace?: boolean;
  readonly onClose: () => void;
  readonly onSubmitImport: (params: {
    title: string;
    author: string | null;
    recordedDate: string | null;
    origin: 'paste' | 'file';
    fileName: string | null;
    content: string;
  }) => Promise<unknown>;
  readonly onSubmitReplace: (params: {
    sourceId: string;
    title: string;
    author: string | null;
    recordedDate: string | null;
    fileName: string | null;
    content: string;
    changeSummary: string | null;
  }) => Promise<unknown>;
}

export const ImportNotesModal: React.FC<ImportNotesModalProps> = ({
  open,
  mode,
  activeSourceCount,
  targetSource,
  targetRevision,
  isSampleWorkspace,
  onClose,
  onSubmitImport,
  onSubmitReplace,
}) => {
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [recordedDate, setRecordedDate] = useState('');
  const [changeSummary, setChangeSummary] = useState('');
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [origin, setOrigin] = useState<'paste' | 'file'>('paste');
  const [dragActive, setDragActive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    setDragActive(false);
    if (mode === 'replace' && targetSource) {
      setTitle(targetSource.title);
      setAuthor(targetSource.author ?? '');
      setRecordedDate(targetSource.recordedDate ?? '');
      setChangeSummary('');
      setContent(targetRevision?.content ?? '');
      setFileName(targetSource.fileName);
      setOrigin('paste');
    } else {
      setTitle('');
      setAuthor('');
      setRecordedDate('');
      setChangeSummary('');
      setContent('');
      setFileName(null);
      setOrigin('paste');
    }
  }, [mode, open, targetRevision, targetSource]);

  const handleFileSelected = async (file: File) => {
    setError(null);
    try {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith('.txt') && !lower.endsWith('.md') && !lower.endsWith('.markdown')) {
        throw new Error(
          `Unsupported file "${file.name}". Choose a UTF-8 .txt or .md file.`,
        );
      }
      const decoded = await decodeUtf8FileStrict(file);
      validateSourceImportInput({
        title: title.trim() || file.name.replace(/\.(txt|md|markdown)$/i, ''),
        content: decoded,
        activeSourceCount,
        isReplacement: mode === 'replace',
        fileName: file.name,
      });
      setContent(decoded);
      setFileName(file.name);
      setOrigin('file');
      if (!title.trim()) {
        setTitle(file.name.replace(/\.(txt|md|markdown)$/i, ''));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLoadSampleRev2 = () => {
    const rev2 = SYNTHETIC_SAMPLE_SOURCES.sourceBRevisedReplacement;
    setTitle(rev2.title);
    setAuthor(rev2.author);
    setRecordedDate(rev2.recordedDate);
    setChangeSummary(rev2.changeSummary);
    setContent(rev2.content);
    setOrigin('paste');
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const derivedTitle =
      title.trim() ||
      content
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').trim())
        .find((l) => l.length > 0)
        ?.slice(0, 80) ||
      'Session Notes';

    setSubmitting(true);
    try {
      if (mode === 'replace' && targetSource) {
        await onSubmitReplace({
          sourceId: targetSource.id,
          title: derivedTitle,
          author: author.trim() || null,
          recordedDate: recordedDate.trim() || null,
          fileName,
          content,
          changeSummary: changeSummary.trim() || null,
        });
      } else {
        await onSubmitImport({
          title: derivedTitle,
          author: author.trim() || null,
          recordedDate: recordedDate.trim() || null,
          origin,
          fileName,
          content,
        });
      }
      onClose();
    } catch (err) {
      // Unsaved input remains intact when validation or storage fails
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const overCharLimit = content.length > INPUT_BUDGET.MAX_SOURCE_CHARS;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="lg"
      testId="import-notes-dialog"
      title={mode === 'replace' ? 'Replace source with new revision' : 'Add notes'}
      description={
        mode === 'replace'
          ? 'Creates a new immutable revision and marks dependent items for review.'
          : 'Paste session notes or import a UTF-8 .txt or .md file into local storage.'
      }
    >
      <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div
          className={`dropzone-box ${dragActive ? 'dropzone-active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const file = e.dataTransfer.files?.[0];
            if (file) {
              void handleFileSelected(file);
            }
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 13.5, fontWeight: 500 }}>
              {fileName ? `Selected file: ${fileName}` : 'Import a UTF-8 .txt or .md file, or paste text below'}
            </span>
            <span className="field-hint">
              Supported: UTF-8 plain text, .txt, .md · Up to {INPUT_BUDGET.MAX_ACTIVE_SOURCES} active sources ({activeSourceCount}/{INPUT_BUDGET.MAX_ACTIVE_SOURCES} used) · Max {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString()} characters per source.
            </span>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {mode === 'replace' && isSampleWorkspace && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleLoadSampleRev2}
                data-testid="load-sample-rev2-btn"
              >
                Load sample revision 2
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown,text/plain,text/markdown"
              className="sr-only"
              data-testid="source-file-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleFileSelected(file);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} aria-hidden="true" />
              Choose file
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px 150px', gap: 10 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="src-title-field">
              Title
            </label>
            <input
              id="src-title-field"
              type="text"
              className="text-input"
              placeholder="e.g., Architecture review notes"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="source-title-input"
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="src-author-field">
              Author (optional)
            </label>
            <input
              id="src-author-field"
              type="text"
              className="text-input"
              placeholder="Optional"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="src-date-field">
              Date (optional)
            </label>
            <input
              id="src-date-field"
              type="date"
              className="text-input"
              value={recordedDate}
              onChange={(e) => setRecordedDate(e.target.value)}
            />
          </div>
        </div>

        {mode === 'replace' && (
          <div className="field-group">
            <label className="field-label" htmlFor="src-change-summary">
              What changed (optional)
            </label>
            <input
              id="src-change-summary"
              type="text"
              className="text-input"
              placeholder="Short note describing what changed in this revision"
              value={changeSummary}
              onChange={(e) => setChangeSummary(e.target.value)}
            />
          </div>
        )}

        <div className="field-group">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <label className="field-label" htmlFor="src-content-field">
              Notes content
            </label>
            <span
              className="field-hint"
              style={{ color: overCharLimit ? 'var(--error-text)' : undefined }}
            >
              {content.length.toLocaleString()} / {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString()} characters
            </span>
          </div>
          <textarea
            id="src-content-field"
            className="textarea-input"
            style={{ minHeight: 200 }}
            placeholder="Paste chat transcript, decision notes, or progress log here…"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            data-testid="source-content-textarea"
          />
        </div>

        {error && (
          <div
            className="callout-box callout-error"
            role="alert"
            data-testid="source-import-error"
          >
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
            disabled={submitting}
            data-testid="submit-source-btn"
          >
            {submitting
              ? 'Saving…'
              : mode === 'replace'
                ? 'Save new revision'
                : 'Add notes'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
};
