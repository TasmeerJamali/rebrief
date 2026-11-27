import React, { useState } from 'react';
import type { QuotationVerification, Source, SourceRevision } from '../../domain/types';

interface PassageContextViewProps {
  readonly source: Source | undefined;
  readonly revision: SourceRevision | undefined;
  readonly quotation: string;
  readonly verification: QuotationVerification;
  readonly onJumpToSource?: (sourceId: string) => void;
}

const CONTEXT_RADIUS_CHARS = 260;

export const PassageContextView: React.FC<PassageContextViewProps> = ({
  source,
  revision,
  quotation,
  verification,
  onJumpToSource,
}) => {
  const [expandedFull, setExpandedFull] = useState(false);

  if (!revision) {
    return (
      <div className="passage-card">
        <p className="field-hint">
          Supporting source revision is unavailable. Quoted text recorded on item:
        </p>
        <blockquote className="passage-text">{quotation || 'No quotation recorded.'}</blockquote>
      </div>
    );
  }

  const content = revision.content;
  const hasUniqueOffsets =
    verification.status === 'exact_unique' &&
    verification.startOffset !== null &&
    verification.endOffset !== null &&
    verification.startOffset >= 0 &&
    verification.endOffset <= content.length &&
    verification.startOffset < verification.endOffset;

  const firstAmbiguousIndex =
    verification.status === 'exact_ambiguous' && quotation
      ? content.indexOf(quotation)
      : -1;

  const matchStart = hasUniqueOffsets
    ? verification.startOffset!
    : firstAmbiguousIndex >= 0
      ? firstAmbiguousIndex
      : null;
  const matchEnd = hasUniqueOffsets
    ? verification.endOffset!
    : firstAmbiguousIndex >= 0
      ? firstAmbiguousIndex + quotation.length
      : null;

  let prefix = '';
  let highlighted = '';
  let suffix = '';
  let clippedBefore = false;
  let clippedAfter = false;

  if (matchStart !== null && matchEnd !== null) {
    const windowStart = expandedFull ? 0 : Math.max(0, matchStart - CONTEXT_RADIUS_CHARS);
    const windowEnd = expandedFull
      ? content.length
      : Math.min(content.length, matchEnd + CONTEXT_RADIUS_CHARS);
    clippedBefore = windowStart > 0;
    clippedAfter = windowEnd < content.length;
    prefix = content.slice(windowStart, matchStart);
    highlighted = content.slice(matchStart, matchEnd);
    suffix = content.slice(matchEnd, windowEnd);
  }

  const canToggleFull = content.length > CONTEXT_RADIUS_CHARS * 2;

  return (
    <div className="passage-card">
      <div className="passage-source-header">
        <span>
          <strong>{source?.title ?? revision.titleSnapshot}</strong> · Rev #
          {revision.revisionNumber}
          {source?.status === 'deleted' ? ' (Deleted source)' : ''}
          {revision.recordedDateSnapshot ? ` · ${revision.recordedDateSnapshot}` : ' · Date unknown'}
        </span>
        {source && onJumpToSource && (
          <button
            type="button"
            className="btn btn-ghost"
            style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
            onClick={() => onJumpToSource(source.id)}
          >
            Open source
          </button>
        )}
      </div>

      {verification.status === 'exact_ambiguous' && (
        <div className="field-hint" style={{ color: 'var(--warn-text)' }}>
          This exact quotation appears {verification.matchCount} times in Revision #
          {revision.revisionNumber}. Showing the first match below; expand or edit the quotation for a unique passage.
        </div>
      )}

      {verification.status === 'unverified' && (
        <div className="callout-box callout-error">
          <div>
            <strong>Quote not found in Revision #{revision.revisionNumber}.</strong>
          </div>
          {quotation && (
            <div style={{ fontSize: 13 }}>
              Recorded quote: “{quotation}”
            </div>
          )}
        </div>
      )}

      {matchStart !== null ? (
        <p className="passage-text">
          {clippedBefore ? '…' : ''}
          {prefix}
          <mark className="matched-quote-mark" data-testid="highlighted-source-passage">
            {highlighted}
          </mark>
          {suffix}
          {clippedAfter ? '…' : ''}
        </p>
      ) : (
        <p className="passage-text">
          {expandedFull
            ? content
            : content.slice(0, CONTEXT_RADIUS_CHARS * 2) +
              (content.length > CONTEXT_RADIUS_CHARS * 2 ? '…' : '')}
        </p>
      )}

      {canToggleFull && (
        <div>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ minHeight: 30, padding: '3px 8px', fontSize: 12.5 }}
            onClick={() => setExpandedFull((v) => !v)}
          >
            {expandedFull ? 'Show surrounding excerpt' : 'Show full source text'}
          </button>
        </div>
      )}
    </div>
  );
};
