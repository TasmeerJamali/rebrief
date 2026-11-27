import React from 'react';
import type {
  EvidenceRecordType,
  QuotationMatchStatus,
  RecordLifecycleState,
  TaskCompletionState,
} from '../../domain/types';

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
  staleReason?: 'source_replaced' | 'source_deleted' | null,
): string {
  switch (state) {
    case 'accepted':
      return 'Confirmed';
    case 'needs_review':
      if (staleReason === 'source_deleted') return 'Needs review · Source deleted';
      if (staleReason === 'source_replaced') return 'Needs review · Source changed';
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

export const LifecyclePill: React.FC<{
  readonly state: RecordLifecycleState;
  readonly staleReason?: 'source_replaced' | 'source_deleted' | null;
  readonly compact?: boolean;
}> = ({ state, staleReason, compact }) => {
  const toneClass =
    state === 'accepted'
      ? 'pill-confirmed'
      : state === 'needs_review'
        ? staleReason === 'source_deleted'
          ? 'pill-error'
          : 'pill-warning'
        : state === 'proposed'
          ? 'pill-suggested'
          : state === 'unresolved'
            ? 'pill-warning'
            : 'pill-muted';

  const text = compact
    ? state === 'needs_review'
      ? 'Needs review'
      : formatLifecycleLabel(state)
    : formatLifecycleLabel(state, staleReason);

  return <span className={`status-pill ${toneClass}`}>{text}</span>;
};

export const QuoteMatchPill: React.FC<{
  readonly status: QuotationMatchStatus;
}> = ({ status }) => {
  const toneClass =
    status === 'exact_unique'
      ? 'pill-neutral-ok'
      : status === 'exact_ambiguous'
        ? 'pill-warning'
        : 'pill-error';
  return (
    <span className={`status-pill ${toneClass}`}>
      {formatQuoteMatchLabel(status)}
    </span>
  );
};

export const TaskCompletionPill: React.FC<{
  readonly status: TaskCompletionState;
}> = ({ status }) => {
  const toneClass =
    status === 'user_confirmed_complete'
      ? 'pill-confirmed'
      : status === 'reported_complete'
        ? 'pill-warning'
        : 'pill-muted';
  return (
    <span className={`status-pill ${toneClass}`}>
      {formatTaskStatusLabel(status)}
    </span>
  );
};
