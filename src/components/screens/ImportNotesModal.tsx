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
  readonly dependentItemCount?: number;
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

const FILE_EXTENSION_PATTERN = /\.(txt|md)$/i;

/**
 * One dialog for both ways of adding notes: pasting text and choosing (or dropping) a file.
 * If saving fails, the dialog stays open with everything the user typed.
 */
export const ImportNotesModal: React.FC<ImportNotesModalProps> = ({
  open,
  mode,
  activeSourceCount,
  targetSource,
  targetRevision,
  dependentItemCount = 0,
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

  const targetId = targetSource?.id ?? null;
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    setDragActive(false);
    setChangeSummary('');
    setOrigin('paste');
    if (mode === 'replace' && targetSource) {
      setTitle(targetSource.title);
      setAuthor(targetSource.author ?? '');
      setRecordedDate(targetSource.recordedDate ?? '');
      setContent(targetRevision?.content ?? '');
      setFileName(null);
    } else {
      setTitle('');
      setAuthor('');
      setRecordedDate('');
      setContent('');
      setFileName(null);
    }
    // Reset only when the dialog opens or its target changes, not on every keystroke upstream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, targetId]);

  const handleFileSelected = async (file: File) => {
    setError(null);
    try {
      const decoded = await decodeUtf8FileStrict(file);
      validateSourceImportInput({
        title: title.trim() || file.name.replace(FILE_EXTENSION_PATTERN, ''),
        content: decoded,
        activeSourceCount,
        isReplacement: mode === 'replace',
        fileName: file.name,
      });
      setContent(decoded);
      setFileName(file.name);
      setOrigin('file');
      if (!title.trim()) {
        setTitle(file.name.replace(FILE_EXTENSION_PATTERN, ''));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const showSampleRevision =
    mode === 'replace' &&
    targetSource?.origin === 'sample' &&
    targetSource.fileName === SYNTHETIC_SAMPLE_SOURCES.sourceB.fileName;

  const loadSampleRevision = () => {
    const rev2 = SYNTHETIC_SAMPLE_SOURCES.sourceBRevisedReplacement;
    setTitle(rev2.title);
    setAuthor(rev2.author);
    setRecordedDate(rev2.recordedDate);
    setChangeSummary(rev2.changeSummary);
    setContent(rev2.content);
    setFileName(null);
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
      '';

    setSubmitting(true);
    try {
      if (mode === 'replace' && targetSource) {
        await onSubmitReplace({
          sourceId: targetSource.id,
          title: derivedTitle,
          author: author.trim() || null,
          recordedDate: recordedDate.trim() || null,
          // Only a file chosen in this dialog is recorded as the revision's file.
          fileName: origin === 'file' ? fileName : targetSource.fileName,
          content,
          changeSummary: changeSummary.trim() || null,
        });
      } else {
        await onSubmitImport({
          title: derivedTitle,
          author: author.trim() || null,
          recordedDate: recordedDate.trim() || null,
          origin,
          fileName: origin === 'file' ? fileName : null,
          content,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const overLimit = content.length > INPUT_BUDGET.MAX_SOURCE_CHARS;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      size="lg"
      testId="import-notes-dialog"
      title={mode === 'replace' ? 'Replace with a new revision' : 'Add notes'}
      description={
        mode === 'replace'
          ? dependentItemCount > 0
            ? `The earlier text is kept as history. ${dependentItemCount} item${dependentItemCount === 1 ? ' that cites' : 's that cite'} this source will need your review.`
            : 'The earlier text is kept as history.'
          : 'Paste notes or a chat transcript from your last session, or add a text file. They are stored in this browser only.'
      }
      footer={
        <>
          <button type="button" className="btn btn--quiet" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="import-notes-form"
            className="btn btn--primary"
            disabled={submitting}
            data-testid="submit-source-btn"
          >
            {submitting ? 'Saving...' : mode === 'replace' ? 'Save new revision' : 'Add notes'}
          </button>
        </>
      }
    >
      <form id="import-notes-form" className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
        <div
          className={`dropzone ${dragActive ? 'dropzone--active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void handleFileSelected(file);
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
            <div style={{ fontWeight: 500 }}>
              {origin === 'file' && fileName ? `File: ${fileName}` : 'Paste below, or add a file'}
            </div>
            <div className="field-hint" data-testid="import-limits-hint">
              UTF-8 .txt or .md. Up to {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString('en-US')}{' '}
              characters per source, {INPUT_BUDGET.MAX_ACTIVE_SOURCES} sources per project (
              {activeSourceCount} used). Longer text is rejected, never cut short.
            </div>
          </div>
          <div className="inline-actions">
            {showSampleRevision && (
              <button
                type="button"
                className="btn"
                onClick={loadSampleRevision}
                data-testid="load-sample-rev2-btn"
              >
                Use the sample revision 2
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              data-testid="source-file-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleFileSelected(file);
              }}
            />
            <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
              <Upload size={14} aria-hidden="true" />
              Choose file
            </button>
          </div>
        </div>

        <div className="import-meta-grid">
          <div className="field">
            <label className="field-label" htmlFor="src-title-field">
              Title
            </label>
            <input
              id="src-title-field"
              type="text"
              className="input"
              placeholder="For example: Tuesday planning chat"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="source-title-input"
              data-autofocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="src-author-field">
              Author (optional)
            </label>
            <input
              id="src-author-field"
              type="text"
              className="input"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              data-testid="source-author-input"
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="src-date-field">
              Date (optional)
            </label>
            <input
              id="src-date-field"
              type="date"
              className="input"
              value={recordedDate}
              onChange={(e) => setRecordedDate(e.target.value)}
              data-testid="source-date-input"
            />
          </div>
        </div>
        <span className="field-hint" style={{ marginTop: -6 }}>
          If you leave the date empty it is recorded as unknown. Rebrief never guesses a date.
        </span>

        {mode === 'replace' && (
          <div className="field">
            <label className="field-label" htmlFor="src-change-summary">
              What changed (optional)
            </label>
            <input
              id="src-change-summary"
              type="text"
              className="input"
              placeholder="A short note for your future self"
              value={changeSummary}
              onChange={(e) => setChangeSummary(e.target.value)}
              data-testid="source-change-summary-input"
            />
          </div>
        )}

        <div className="field">
          <div className="callout-row">
            <label className="field-label" htmlFor="src-content-field">
              Notes
            </label>
            <span
              className="field-hint"
              style={overLimit ? { color: 'var(--error-text)', fontWeight: 500 } : undefined}
              data-testid="source-char-counter"
            >
              {content.length.toLocaleString('en-US')} of{' '}
              {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString('en-US')} characters
            </span>
          </div>
          <textarea
            id="src-content-field"
            className="textarea"
            style={{ minHeight: 220 }}
            placeholder="Paste a chat transcript, meeting notes, a decision record or a progress log."
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              if (origin === 'file') setOrigin('paste');
            }}
            data-testid="source-content-textarea"
          />
        </div>

        {error && (
          <div className="callout callout--error" role="alert" data-testid="source-import-error">
            {error}
          </div>
        )}
      </form>
    </ModalDialog>
  );
};
