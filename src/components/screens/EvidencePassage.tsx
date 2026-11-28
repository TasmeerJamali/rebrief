import React, { useState } from 'react';
import type { QuotationVerification, Source, SourceRevision } from '../../domain/types';
import { formatQuoteMatchLabel } from '../primitives/StatusBadges';

interface EvidencePassageProps {
  readonly source: Source | undefined;
  readonly revision: SourceRevision | undefined;
  readonly quotation: string;
  readonly verification: QuotationVerification;
  readonly onOpenSource?: (sourceId: string) => void;
  readonly contextRadius?: number;
}

const DEFAULT_CONTEXT_RADIUS = 220;

/**
 * Shows the stored source text around a quotation, with the matched substring highlighted.
 * The highlight is drawn from the real offsets in the stored revision, so what is marked is
 * exactly what the source says. Source text is rendered as inert text nodes.
 */
export const EvidencePassage: React.FC<EvidencePassageProps> = ({
  source,
  revision,
  quotation,
  verification,
  onOpenSource,
  contextRadius = DEFAULT_CONTEXT_RADIUS,
}) => {
  const [expanded, setExpanded] = useState(false);

  if (!revision) {
    return (
      <div className="evidence evidence--unverified">
        <span className="evidence-status">
          The source revision for this item is no longer stored. Recorded quotation:
        </span>
        <p className="evidence-text">{quotation || 'No quotation was recorded.'}</p>
      </div>
    );
  }

  const content = revision.content;
  const hasOffsets =
    verification.status !== 'unverified' &&
    verification.startOffset !== null &&
    verification.endOffset !== null &&
    verification.startOffset >= 0 &&
    verification.endOffset <= content.length &&
    verification.startOffset < verification.endOffset;

  const matchStart = hasOffsets ? verification.startOffset! : null;
  const matchEnd = hasOffsets ? verification.endOffset! : null;

  let before = '';
  let marked = '';
  let after = '';
  let clippedBefore = false;
  let clippedAfter = false;

  if (matchStart !== null && matchEnd !== null) {
    const windowStart = expanded ? 0 : Math.max(0, matchStart - contextRadius);
    const windowEnd = expanded ? content.length : Math.min(content.length, matchEnd + contextRadius);
    clippedBefore = windowStart > 0;
    clippedAfter = windowEnd < content.length;
    before = content.slice(windowStart, matchStart);
    marked = content.slice(matchStart, matchEnd);
    after = content.slice(matchEnd, windowEnd);
  }

  const previewLimit = contextRadius * 2;
  const canExpand =
    matchStart !== null ? clippedBefore || clippedAfter || expanded : content.length > previewLimit;

  const sourceRetired = source?.status === 'deleted';
  const toneClass = sourceRetired
    ? 'evidence--retired'
    : verification.status === 'exact_unique'
      ? ''
      : verification.status === 'exact_ambiguous'
        ? 'evidence--ambiguous'
        : 'evidence--unverified';

  const dateText = revision.recordedDateSnapshot
    ? `dated ${revision.recordedDateSnapshot}`
    : 'date unknown';

  return (
    <div className={`evidence ${toneClass}`}>
      <div className="evidence-source">
        <span>
          <strong>{source?.title ?? revision.titleSnapshot}</strong>, revision{' '}
          {revision.revisionNumber}, {dateText}
          {source?.status === 'deleted' ? ' (source deleted)' : ''}
        </span>
        {source && source.status === 'active' && onOpenSource && (
          <button type="button" className="btn btn--link" onClick={() => onOpenSource(source.id)}>
            Open source
          </button>
        )}
      </div>

      {matchStart !== null ? (
        <p className="evidence-text" data-testid="evidence-passage-text">
          {clippedBefore ? '...' : ''}
          {before}
          <mark className="evidence-mark" data-testid="evidence-mark">
            {marked}
          </mark>
          {after}
          {clippedAfter ? '...' : ''}
        </p>
      ) : (
        <>
          <p className="evidence-status">
            <strong>{formatQuoteMatchLabel('unverified')}</strong> in revision{' '}
            {revision.revisionNumber}. {quotation ? 'The recorded quotation was:' : 'No quotation was recorded.'}
          </p>
          {quotation && <p className="evidence-text">{quotation}</p>}
          <p className="evidence-status">Stored source text:</p>
          <p className="evidence-text evidence-text--context" data-testid="evidence-passage-text">
            {expanded ? content : content.slice(0, previewLimit)}
            {!expanded && content.length > previewLimit ? '...' : ''}
          </p>
        </>
      )}

      <div className="evidence-source">
        <span className="evidence-status" data-testid="evidence-quote-status">
          {sourceRetired &&
            'This source was deleted. The passage is kept for history and cannot support a current item. '}
          {verification.status === 'exact_unique' &&
            'Quote found: these exact words are in the stored source. That does not make them true.'}
          {verification.status === 'exact_ambiguous' &&
            `Quote appears more than once (${verification.matchCount} times). The first occurrence is marked.`}
          {verification.status === 'unverified' &&
            'Quote not found: nothing is marked because the words are not in the stored source.'}
        </span>
        {canExpand && (
          <button type="button" className="btn btn--link" onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Show less' : 'Show more of the source'}
          </button>
        )}
      </div>
    </div>
  );
};
