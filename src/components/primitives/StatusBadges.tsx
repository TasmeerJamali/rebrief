import React from 'react';
import type {
  EvidenceRecord,
  EvidenceRecordType,
  QuotationMatchStatus,
  RecordLifecycleState,
  RecordOrigin,
  TaskCompletionState,
} from '../../domain/types';

/**
 * Wording for every state the interface shows.
 *
 * Each word means one thing and they are never merged into a single "verified" badge:
 * - Confirmed: a person accepted the item.
 * - Quote found: the quotation matches the stored source text. Nothing more.
 * - Reported complete: the notes claim it. Confirmed complete: a person said so.
 * - Needs review: the source behind the item changed or was deleted.
 */

export function formatRecordTypeLabel(type: EvidenceRecordType): string {
  switch (type) {
    case 'decision':
      return 'Decision';
    case 'constraint':
      return 'Constraint';
    case 'task':
      return 'Task';
    case 'question':
      return 'Question';
  }
}

export function formatLifecycleLabel(
  state: RecordLifecycleState,
  staleReason?: EvidenceRecord['staleReason'],
): string {
  switch (state) {
    case 'accepted':
      return 'Confirmed';
    case 'needs_review':
      if (staleReason === 'source_deleted') return 'Needs review: source deleted';
      if (staleReason === 'source_replaced') return 'Needs review: source changed';
      return 'Needs review';
    case 'proposed':
      return 'Suggested';
    case 'unresolved':
      return 'Unresolved';
    case 'superseded':
      return 'Superseded';
    case 'rejected':
      return 'Rejected';
  }
}

export function formatQuoteMatchLabel(status: QuotationMatchStatus): string {
  switch (status) {
    case 'exact_unique':
      return 'Quote found';
    case 'exact_ambiguous':
      return 'Quote appears more than once';
    case 'unverified':
      return 'Quote not found';
  }
}

export function formatTaskStatusLabel(status: TaskCompletionState): string {
  switch (status) {
    case 'open':
      return 'Open';
    case 'reported_complete':
      return 'Reported complete';
    case 'user_confirmed_complete':
      return 'Confirmed complete';
  }
}

export function formatOriginLabel(origin: RecordOrigin): string {
  switch (origin) {
    case 'on_device_ai':
      return 'Suggested by the on-device model';
    case 'sample':
      return 'Pre-written sample item (not model output)';
    case 'manual':
      return 'Added by hand';
  }
}

export const TypeTag: React.FC<{ readonly type: EvidenceRecordType }> = ({ type }) => (
  <span className="tag">{formatRecordTypeLabel(type)}</span>
);

export const LifecycleStatus: React.FC<{
  readonly state: RecordLifecycleState;
  readonly staleReason?: EvidenceRecord['staleReason'];
  readonly compact?: boolean;
}> = ({ state, staleReason, compact }) => {
  const tone =
    state === 'accepted'
      ? 'confirmed'
      : state === 'needs_review'
        ? staleReason === 'source_deleted'
          ? 'error'
          : 'review'
        : state === 'proposed'
          ? 'suggested'
          : state === 'unresolved'
            ? 'unresolved'
            : 'history';
  const text = compact ? formatLifecycleLabel(state) : formatLifecycleLabel(state, staleReason);
  return <span className={`status status--${tone}`}>{text}</span>;
};

export const QuoteStatus: React.FC<{ readonly status: QuotationMatchStatus }> = ({ status }) => {
  const tone =
    status === 'exact_unique' ? 'confirmed' : status === 'exact_ambiguous' ? 'review' : 'error';
  return <span className={`status status--plain status--${tone}`}>{formatQuoteMatchLabel(status)}</span>;
};

export const TaskStatus: React.FC<{ readonly status: TaskCompletionState }> = ({ status }) => {
  const tone =
    status === 'user_confirmed_complete'
      ? 'confirmed'
      : status === 'reported_complete'
        ? 'review'
        : 'suggested';
  return <span className={`status status--${tone}`}>{formatTaskStatusLabel(status)}</span>;
};
