import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { isRecordBackingEligible } from '../../domain/freshness';
import type { EvidenceRecord, Source, SourceRevision } from '../../domain/types';
import {
  formatLifecycleLabel,
  formatRecordTypeLabel,
  LifecycleStatus,
} from '../primitives/StatusBadges';
import { formatDate } from '../primitives/format';
import { EvidencePassage } from './EvidencePassage';

type OtherOutcome = 'supersede' | 'open_question' | 'reject';

interface ComparisonScreenProps {
  readonly leftRecord: EvidenceRecord;
  readonly rightRecord: EvidenceRecord | null;
  readonly allRecords: readonly EvidenceRecord[];
  readonly sourcesById: ReadonlyMap<string, Source>;
  readonly revisionsById: ReadonlyMap<string, SourceRevision>;
  readonly onChangeRightRecord: (rightRecordId: string) => void;
  readonly onClose: () => void;
  readonly onSupersede: (params: {
    priorRecordId: string;
    replacementRecordId: string;
  }) => Promise<void>;
  readonly onKeep: (params: {
    keepRecordId: string;
    otherRecordId: string;
    otherOutcome: 'open_question' | 'reject';
  }) => Promise<void>;
  readonly onDecideLater: (params: { recordAId: string; recordBId: string }) => Promise<void>;
}

function shorten(text: string, max = 72): string {
  const clean = text.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 3)}...`;
}

function roleName(rec: EvidenceRecord): string {
  const type = formatRecordTypeLabel(rec.type).toLowerCase();
  switch (rec.lifecycleState) {
    case 'accepted':
      return `Confirmed ${type}`;
    case 'proposed':
      return `Suggested ${type}, not confirmed`;
    case 'unresolved':
      return `Unresolved ${type}`;
    case 'needs_review':
      return `${formatRecordTypeLabel(rec.type)} waiting for change review`;
    case 'superseded':
      return `Superseded ${type} (history)`;
    case 'rejected':
      return `Rejected ${type} (history)`;
  }
}

function wasConfirmed(rec: EvidenceRecord): boolean {
  return (
    rec.lifecycleState === 'accepted' ||
    (rec.lifecycleState === 'needs_review' && rec.priorLifecycleState === 'accepted')
  );
}

export const ComparisonScreen: React.FC<ComparisonScreenProps> = ({
  leftRecord,
  rightRecord,
  allRecords,
  sourcesById,
  revisionsById,
  onChangeRightRecord,
  onClose,
  onSupersede,
  onKeep,
  onDecideLater,
}) => {
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [otherOutcome, setOtherOutcome] = useState<OtherOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const candidates = useMemo(
    () => allRecords.filter((r) => r.id !== leftRecord.id),
    [allRecords, leftRecord.id],
  );
  const right = rightRecord ?? candidates[0] ?? null;
  const pairKey = `${leftRecord.id}|${right?.id ?? ''}`;

  // A new pair starts with no decision selected. Nothing is ever preselected.
  useEffect(() => {
    setChosenId(null);
    setOtherOutcome(null);
    setError(null);
  }, [pairKey]);

  const eligible = (rec: EvidenceRecord): boolean =>
    rec.lifecycleState !== 'superseded' &&
    rec.staleReason === null &&
    isRecordBackingEligible(rec, sourcesById, revisionsById);

  const chosen = chosenId === leftRecord.id ? leftRecord : chosenId === right?.id ? right : null;
  const other = chosen ? (chosen.id === leftRecord.id ? right : leftRecord) : null;

  const outcomeOptions: { value: OtherOutcome; label: string; hint: string; enabled: boolean }[] =
    other
      ? [
          {
            value: 'supersede',
            label: 'It is superseded',
            hint: 'It moves to History, linked to the item that replaced it.',
            enabled: wasConfirmed(other),
          },
          {
            value: 'open_question',
            label: 'Carry it forward as an open question',
            hint: 'It stays out of your decisions and appears in the handoff as unresolved.',
            enabled: eligible(other) && other.lifecycleState !== 'rejected',
          },
          {
            value: 'reject',
            label: 'Reject it',
            hint: 'It moves to History. Its evidence is kept.',
            enabled: other.lifecycleState !== 'rejected' && other.lifecycleState !== 'superseded',
          },
        ]
      : [];

  const selectedOutcome = outcomeOptions.find((o) => o.value === otherOutcome && o.enabled) ?? null;

  let outcomeSentence =
    'Choose which item is current and what happens to the other. Looking at this comparison changes nothing.';
  if (chosen && other && selectedOutcome) {
    const keepVerb = chosen.lifecycleState === 'accepted' ? 'stays confirmed' : 'becomes confirmed';
    if (selectedOutcome.value === 'supersede') {
      outcomeSentence = `"${shorten(chosen.statement)}" ${keepVerb} and supersedes "${shorten(other.statement)}", which moves to History with its evidence.`;
    } else if (selectedOutcome.value === 'open_question') {
      outcomeSentence = `"${shorten(chosen.statement)}" ${keepVerb}. "${shorten(other.statement)}" is carried forward as an open question, not as a decision.`;
    } else {
      outcomeSentence = `"${shorten(chosen.statement)}" ${keepVerb}. "${shorten(other.statement)}" is rejected and moves to History.`;
    }
  } else if (chosen && other) {
    outcomeSentence = `Now choose what happens to "${shorten(other.statement)}".`;
  }

  const run = async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const apply = () => {
    if (!chosen || !other || !selectedOutcome) return;
    void run(() =>
      selectedOutcome.value === 'supersede'
        ? onSupersede({ priorRecordId: other.id, replacementRecordId: chosen.id })
        : onKeep({
            keepRecordId: chosen.id,
            otherRecordId: other.id,
            otherOutcome: selectedOutcome.value === 'reject' ? 'reject' : 'open_question',
          }),
    );
  };

  const renderPane = (rec: EvidenceRecord, label: string) => {
    const source = sourcesById.get(rec.sourceId);
    const revision = revisionsById.get(rec.sourceRevisionId);
    return (
      <section className="compare-pane" aria-label={`${label}: ${roleName(rec)}`}>
        <div className="compare-role">
          <span className="compare-role-name">
            {label}: {roleName(rec)}
          </span>
          <LifecycleStatus state={rec.lifecycleState} staleReason={rec.staleReason} />
        </div>
        <h2 className="compare-statement">{rec.statement}</h2>
        {rec.rationale && <p className="section-text">Why: {rec.rationale}</p>}
        <EvidencePassage
          source={source}
          revision={revision}
          quotation={rec.quotation}
          verification={rec.quotationVerification}
        />
        <ul className="history-list">
          <li>
            {rec.userConfirmation
              ? `Confirmed by ${rec.userConfirmation.actorLabel} on ${formatDate(rec.userConfirmation.confirmedAt)}.`
              : 'Not confirmed by anyone.'}
          </li>
          {!eligible(rec) && rec.lifecycleState !== 'superseded' && (
            <li>Its source was deleted or changed, so it cannot be chosen until it is reviewed.</li>
          )}
        </ul>
      </section>
    );
  };

  return (
    <div className="compare" data-testid="conflict-comparison-view">
      <div className="compare-head">
        <div className="compare-head-left">
          <button type="button" className="btn" onClick={onClose} data-testid="close-comparison-btn">
            <ArrowLeft size={14} aria-hidden="true" />
            Back to review
          </button>
          <span className="field-hint">
            A newer note does not win by being newer. You decide.
          </span>
        </div>

        <div className="compare-picker">
          <label className="field-label" htmlFor="compare-partner-select">
            Compare with
          </label>
          <select
            id="compare-partner-select"
            className="select"
            value={right?.id ?? ''}
            onChange={(e) => onChangeRightRecord(e.target.value)}
            data-testid="comparison-partner-select"
          >
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {formatLifecycleLabel(c.lifecycleState)}: {shorten(c.statement, 64)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="banner banner--error" role="alert" data-testid="comparison-error">
          <span>{error}</span>
        </div>
      )}

      {right ? (
        <>
          <div className="compare-panes">
            {renderPane(leftRecord, 'A')}
            {renderPane(right, 'B')}
          </div>

          <div className="compare-decide">
            <div className="choice-columns">
              <fieldset className="choice-group">
                <legend>Which one is current?</legend>
                {[
                  { rec: leftRecord, label: 'A', testId: 'choose-current-left' },
                  { rec: right, label: 'B', testId: 'choose-current-right' },
                ].map(({ rec, label, testId }) => (
                  <label key={rec.id} className="choice">
                    <input
                      type="radio"
                      name="compare-current"
                      checked={chosenId === rec.id}
                      disabled={busy || !eligible(rec)}
                      onChange={() => {
                        setChosenId(rec.id);
                        setOtherOutcome(null);
                      }}
                      data-testid={testId}
                    />
                    <span className="choice-text">
                      <strong>{label}</strong>: {shorten(rec.statement, 96)}
                    </span>
                  </label>
                ))}
              </fieldset>

              <fieldset className="choice-group" disabled={!chosen}>
                <legend>
                  {other ? `What happens to ${other.id === leftRecord.id ? 'A' : 'B'}?` : 'What happens to the other one?'}
                </legend>
                {(other
                  ? outcomeOptions
                  : ([
                      { value: 'supersede', label: 'It is superseded', hint: '', enabled: false },
                      { value: 'open_question', label: 'Carry it forward as an open question', hint: '', enabled: false },
                      { value: 'reject', label: 'Reject it', hint: '', enabled: false },
                    ] as const)
                ).map((opt) => (
                  <label key={opt.value} className="choice">
                    <input
                      type="radio"
                      name="compare-other-outcome"
                      checked={otherOutcome === opt.value && opt.enabled}
                      disabled={busy || !chosen || !opt.enabled}
                      onChange={() => setOtherOutcome(opt.value)}
                      data-testid={`other-outcome-${opt.value.replace('_', '-')}`}
                    />
                    <span className="choice-text">
                      {opt.label}
                      {opt.hint && <span className="field-hint"> {opt.hint}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>

            <div className="decide-footer">
              <p
                className={`decide-outcome ${selectedOutcome ? '' : 'decide-outcome--pending'}`}
                data-testid="comparison-outcome-text"
              >
                {outcomeSentence}
              </p>
              <div className="inline-actions">
                <button
                  type="button"
                  className="btn btn--quiet"
                  disabled={busy}
                  onClick={() =>
                    void run(() => onDecideLater({ recordAId: leftRecord.id, recordBId: right.id }))
                  }
                  data-testid="comparison-decide-later-btn"
                >
                  Decide later
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy || !selectedOutcome}
                  onClick={apply}
                  data-testid="apply-comparison-decision-btn"
                >
                  Apply decision
                </button>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="empty">
          <span className="empty-title">Nothing to compare with yet.</span>
          <span>Add at least one more item, then compare the two side by side.</span>
        </div>
      )}
    </div>
  );
};
