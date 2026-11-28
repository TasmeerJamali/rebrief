import { describe, expect, it } from 'vitest';
import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  deleteSourceConservatively,
  editRecordWithoutConfirming,
  EvidenceEligibilityError,
  linkSuggestedConflict,
  replaceSourceWithNewRevision,
  restoreRejectedRecord,
  setTaskCompletionByUser,
  supersedePriorRecord,
  transitionRecordLifecycle,
} from '../../src/domain/ledger';
import { validateExtractedCandidates } from '../../src/domain/evidence';
import { collectHandoffContent } from '../../src/domain/handoff';
import { chunkSourceForOnDevice } from '../../src/domain/chunking';
import { INPUT_BUDGET, InputBudgetError } from '../../src/domain/limits';
import {
  createSyntheticSampleWorkspaceBundle,
  SYNTHETIC_SAMPLE_SOURCES,
} from '../../src/domain/sampleData';
import { confirm, makeProject, revisionOf, suggest, withRecords } from './helpers';

/**
 * These tests use hand-built fixtures and call the domain functions directly.
 * No model runs here.
 */

describe('approved decision versus newer brainstorm', () => {
  it('a newer note does not change what is confirmed', async () => {
    const sample = await createSyntheticSampleWorkspaceBundle({ includePrewrittenReview: true });
    const byStatement = (needle: string) =>
      sample.records.find((r) => r.statement.includes(needle))!;

    const chrome = byStatement('Prioritize a desktop Chrome web app');
    const brainstorm = byStatement('Maybe go back to Android first');
    const androidFirst = byStatement('Build an Android-first native client');

    // The brainstorm note is dated later than the approved decision record.
    const dateOf = (sourceId: string) => sample.sources.find((s) => s.id === sourceId)!.recordedDate!;
    expect(dateOf(brainstorm.sourceId) > dateOf(chrome.sourceId)).toBe(true);

    expect(chrome.lifecycleState).toBe('accepted');
    expect(brainstorm.lifecycleState).toBe('proposed');
    expect(androidFirst.lifecycleState).toBe('superseded');
    expect(androidFirst.supersededById).toBe(chrome.id);

    const content = collectHandoffContent(sample);
    expect(content.activeDecisions.map((d) => d.recordId)).toContain(chrome.id);
    expect(content.activeDecisions.map((d) => d.recordId)).not.toContain(brainstorm.id);
    expect(content.supersededRecords.map((d) => d.recordId)).toContain(androidFirst.id);
  });

  it('new suggestions from a later note arrive as suggestions and leave confirmed items alone', async () => {
    const project = await makeProject([
      { title: 'Approved', content: 'Decision: ship the web client first.', recordedDate: '2026-11-18' },
      { title: 'Later chat', content: 'Maybe ship the CLI first instead?', recordedDate: '2026-11-24' },
    ]);
    const approved = confirm(
      project,
      suggest(project, 0, {
        statement: 'Ship the web client first.',
        quotation: 'Decision: ship the web client first.',
      }),
    );

    const later = project.sources[1]!;
    const extracted = validateExtractedCandidates({
      rawJsonText: JSON.stringify({
        candidates: [
          {
            type: 'decision',
            statement: 'Ship the CLI first.',
            quotation: 'Maybe ship the CLI first instead?',
          },
        ],
      }),
      workspaceId: project.workspace.id,
      source: later,
      revision: revisionOf(project, later),
      existingRecords: [approved],
    });

    expect(extracted.records).toHaveLength(1);
    expect(extracted.records[0]!.lifecycleState).toBe('proposed');
    expect(extracted.records[0]!.userConfirmation).toBeNull();
    expect(extracted.records[0]!.origin).toBe('on_device_ai');
    // The confirmed item is untouched by the arrival of newer material.
    expect(approved.lifecycleState).toBe('accepted');
    expect(approved.supersededById).toBeNull();
  });

  it('pre-written sample items are labelled as sample content, never as model output', async () => {
    const sample = await createSyntheticSampleWorkspaceBundle({ includePrewrittenReview: true });
    expect(sample.records.length).toBeGreaterThan(0);
    expect(sample.records.every((r) => r.origin === 'sample')).toBe(true);
  });
});

describe('explicit supersession and comparison of ordinary records', () => {
  it('replaces one item with another only when asked, and keeps the history', async () => {
    const project = await makeProject([
      { title: 'Tuesday', content: 'Confirmed: store drafts in IndexedDB first.' },
      { title: 'Thursday', content: 'Proposal: switch storage to SQLite WASM.' },
    ]);
    const first = confirm(
      project,
      suggest(project, 0, {
        statement: 'Store drafts in IndexedDB first.',
        quotation: 'Confirmed: store drafts in IndexedDB first.',
      }),
    );
    const second = suggest(project, 1, {
      statement: 'Switch storage to SQLite WASM.',
      quotation: 'Proposal: switch storage to SQLite WASM.',
    });
    // Ordinary records carry no pre-made links.
    expect(first.conflictWithIds).toEqual([]);
    expect(second.conflictWithIds).toEqual([]);

    const linked = linkSuggestedConflict({
      records: [first, second],
      recordAId: first.id,
      recordBId: second.id,
    });
    // Linking two items for comparison decides nothing.
    expect(linked.map((r) => r.lifecycleState)).toEqual(['accepted', 'proposed']);

    const after = supersedePriorRecord({
      records: linked,
      priorRecordId: first.id,
      replacementRecordId: second.id,
      actorLabel: 'Owner',
      sources: project.sources,
      revisions: project.revisions,
    });
    const prior = after.find((r) => r.id === first.id)!;
    const replacement = after.find((r) => r.id === second.id)!;

    expect(prior.lifecycleState).toBe('superseded');
    expect(prior.supersededById).toBe(second.id);
    expect(prior.quotation).toBe('Confirmed: store drafts in IndexedDB first.');
    expect(prior.userConfirmation?.actorLabel).toBe('Owner');
    expect(replacement.lifecycleState).toBe('accepted');
    expect(replacement.supersedesId).toBe(first.id);
    expect(replacement.userConfirmation?.action).toBe('superseded_prior');
    // The comparison link is resolved by the decision.
    expect(prior.conflictWithIds).toEqual([]);
    expect(replacement.conflictWithIds).toEqual([]);
  });

  it('refuses nonsensical replacements', async () => {
    const project = await makeProject([{ title: 'Notes', content: 'Use approach A. Use approach B.' }]);
    const a = confirm(project, suggest(project, 0, { statement: 'A', quotation: 'Use approach A.' }));
    const b = suggest(project, 0, { statement: 'B', quotation: 'Use approach B.' });
    const base = { actorLabel: 'Owner', sources: project.sources, revisions: project.revisions };

    expect(() =>
      supersedePriorRecord({ ...base, records: [a, b], priorRecordId: a.id, replacementRecordId: a.id }),
    ).toThrow();
    const rejected = transitionRecordLifecycle({ record: b, targetState: 'rejected' });
    expect(() =>
      supersedePriorRecord({
        ...base,
        records: [a, rejected],
        priorRecordId: a.id,
        replacementRecordId: rejected.id,
      }),
    ).toThrow(EvidenceEligibilityError);
  });
});

describe('deleted or outdated evidence can never count as current', () => {
  async function fixture() {
    const project = await makeProject([
      { title: 'Source A', content: 'Old decision recorded in source A.' },
      { title: 'Source B', content: 'Replacement passage grounded in source B.' },
    ]);
    const onA = confirm(
      project,
      suggest(project, 0, { statement: 'Use the approach from A.', quotation: 'Old decision recorded in source A.' }),
    );
    const onB = confirm(
      project,
      suggest(project, 1, {
        statement: 'Use the approach from B.',
        quotation: 'Replacement passage grounded in source B.',
      }),
    );
    return withRecords(project, [onA, onB]);
  }

  it('deleting a source sends its items to review and blocks every route back to current', async () => {
    const project = await fixture();
    const sourceA = project.sources[0]!;
    const afterDelete = deleteSourceConservatively({ state: project, sourceId: sourceA.id });
    const deletedSource = afterDelete.sources[0]!;
    const stale = afterDelete.records[0]!;
    const other = afterDelete.records[1]!;

    expect(deletedSource.status).toBe('deleted');
    expect(stale.lifecycleState).toBe('needs_review');
    expect(stale.staleReason).toBe('source_deleted');
    expect(stale.priorLifecycleState).toBe('accepted');
    // The revision text is kept so history stays traceable.
    expect(afterDelete.revisions).toHaveLength(2);

    const oldRevision = project.revisions[0]!;
    // Confirm against the deleted source
    expect(() =>
      acceptEvidenceRecord({ record: stale, actorLabel: 'Owner', source: deletedSource, revision: oldRevision }),
    ).toThrow(EvidenceEligibilityError);
    // Confirm without naming a source at all
    expect(() =>
      acceptEvidenceRecord({ record: stale, actorLabel: 'Owner', source: undefined, revision: oldRevision }),
    ).toThrow(EvidenceEligibilityError);
    // Edit-and-confirm takes the same route and is blocked the same way
    expect(() =>
      acceptEvidenceRecord({
        record: stale,
        actorLabel: 'Owner',
        editedStatement: 'Reworded',
        source: deletedSource,
        revision: oldRevision,
      }),
    ).toThrow(EvidenceEligibilityError);
    // Parking it as unresolved or as a suggestion is not allowed either
    for (const targetState of ['unresolved', 'proposed'] as const) {
      expect(() =>
        transitionRecordLifecycle({ record: stale, targetState, source: deletedSource, revision: oldRevision }),
      ).toThrow(EvidenceEligibilityError);
    }
    // It cannot replace another item
    expect(() =>
      supersedePriorRecord({
        records: afterDelete.records,
        priorRecordId: other.id,
        replacementRecordId: stale.id,
        actorLabel: 'Owner',
        sources: afterDelete.sources,
        revisions: afterDelete.revisions,
      }),
    ).toThrow(EvidenceEligibilityError);

    // The two real ways out: reject it, or attach real evidence from an active source.
    expect(transitionRecordLifecycle({ record: stale, targetState: 'rejected' }).lifecycleState).toBe(
      'rejected',
    );
    const sourceB = afterDelete.sources[1]!;
    const revisionB = afterDelete.revisions[1]!;
    expect(() =>
      acceptEvidenceRecord({
        record: stale,
        actorLabel: 'Owner',
        source: sourceB,
        revision: revisionB,
        editedQuotation: 'A quote that source B does not contain.',
      }),
    ).toThrow(EvidenceEligibilityError);
    const rebound = acceptEvidenceRecord({
      record: stale,
      actorLabel: 'Owner',
      source: sourceB,
      revision: revisionB,
      editedQuotation: 'Replacement passage grounded in source B.',
    });
    expect(rebound.lifecycleState).toBe('accepted');
    expect(rebound.sourceId).toBe(sourceB.id);
    expect(rebound.staleReason).toBeNull();
    expect(rebound.userConfirmation?.action).toBe('rebound_and_accepted');
  });

  it('replacing a source invalidates its items and requires review against the new revision', async () => {
    const project = await fixture();
    const sourceB = project.sources[1]!;
    const oldRevision = revisionOf(project, sourceB);
    const draft = suggest(project, 1, { statement: 'Draft idea', quotation: 'grounded in source B' });
    const rejected = transitionRecordLifecycle({
      record: suggest(project, 1, { statement: 'Rejected idea', quotation: 'Replacement passage' }),
      targetState: 'rejected',
    });

    const replaced = await replaceSourceWithNewRevision({
      state: withRecords(project, [...project.records, draft, rejected]),
      sourceId: sourceB.id,
      content: 'Replacement passage grounded in source B. Plus one new sentence.',
      changeSummary: 'Added a sentence.',
    });
    const next = replaced.nextState;
    const newSource = next.sources[1]!;
    const stale = next.records.find((r) => r.statement === 'Use the approach from B.')!;

    expect(replaced.newRevision.revisionNumber).toBe(2);
    expect(newSource.revisionIds).toHaveLength(2);
    // Every live item citing the source is invalidated, confirmed or not.
    expect(stale.lifecycleState).toBe('needs_review');
    expect(stale.staleReason).toBe('source_replaced');
    expect(next.records.find((r) => r.statement === 'Draft idea')!.lifecycleState).toBe('needs_review');
    // History is left alone, and items on other sources are unaffected.
    expect(next.records.find((r) => r.statement === 'Rejected idea')!.lifecycleState).toBe('rejected');
    expect(next.records.find((r) => r.statement === 'Use the approach from A.')!.lifecycleState).toBe(
      'accepted',
    );
    // The earlier revision is immutable and still stored.
    expect(next.revisions.find((r) => r.id === oldRevision.id)!.content).toBe(oldRevision.content);
    expect(Object.isFrozen(replaced.newRevision)).toBe(true);

    // Confirming against the outdated revision is refused.
    expect(() =>
      acceptEvidenceRecord({ record: stale, actorLabel: 'Owner', source: newSource, revision: oldRevision }),
    ).toThrow(EvidenceEligibilityError);

    // Reaffirming binds the item to the new revision. The unchanged passage is found again.
    const reaffirmed = acceptEvidenceRecord({
      record: stale,
      actorLabel: 'Owner',
      source: newSource,
      revision: replaced.newRevision,
    });
    expect(reaffirmed.lifecycleState).toBe('accepted');
    expect(reaffirmed.sourceRevisionId).toBe(replaced.newRevision.id);
    expect(reaffirmed.quotationVerification.status).toBe('exact_unique');
    expect(reaffirmed.userConfirmation?.action).toBe('reaffirmed');
  });

  it('an identical replacement creates no new revision', async () => {
    const project = await fixture();
    await expect(
      replaceSourceWithNewRevision({
        state: project,
        sourceId: project.sources[0]!.id,
        content: 'Old decision recorded in source A.',
      }),
    ).rejects.toThrow(/identical/);
  });

  it('a confirmed item cannot be reworded without a new confirmation', async () => {
    const project = await fixture();
    const confirmed = project.records[0]!;
    const source = project.sources[0]!;
    expect(() =>
      editRecordWithoutConfirming({
        record: confirmed,
        statement: 'Silently reworded',
        rationale: null,
        quotation: confirmed.quotation,
        source,
        revision: revisionOf(project, source),
      }),
    ).toThrow(EvidenceEligibilityError);

    const edited = acceptEvidenceRecord({
      record: confirmed,
      actorLabel: 'Owner',
      editedStatement: 'Explicitly reworded',
      source,
      revision: revisionOf(project, source),
    });
    expect(edited.statement).toBe('Explicitly reworded');
    expect(edited.userConfirmation?.action).toBe('edited_and_accepted');
  });

  it('a rejected item returns to review as a suggestion only if its evidence is still current', async () => {
    const project = await fixture();
    const source = project.sources[1]!;
    const rejected = transitionRecordLifecycle({ record: project.records[1]!, targetState: 'rejected' });
    expect(
      restoreRejectedRecord({ record: rejected, source, revision: revisionOf(project, source) })
        .lifecycleState,
    ).toBe('proposed');

    const replaced = await replaceSourceWithNewRevision({
      state: withRecords(project, [project.records[0]!, rejected]),
      sourceId: source.id,
      content: 'Completely different text now.',
    });
    const restored = restoreRejectedRecord({
      record: rejected,
      source: replaced.nextState.sources[1]!,
      revision: replaced.newRevision,
    });
    expect(restored.lifecycleState).toBe('needs_review');
    expect(restored.staleReason).toBe('source_replaced');
  });
});

describe('task completion stays explicit', () => {
  it('model output can report completion but can never confirm it', async () => {
    const project = await makeProject([
      { title: 'Log', content: 'The export panel is built.\nTests passed, trust me.\nShip it.' },
    ]);
    const source = project.sources[0]!;
    const result = validateExtractedCandidates({
      rawJsonText: JSON.stringify({
        candidates: [
          {
            type: 'task',
            statement: 'Export panel is built.',
            quotation: 'The export panel is built.',
            taskStatus: 'reported_complete',
          },
          {
            type: 'task',
            statement: 'Tests are done.',
            quotation: 'Tests passed, trust me.',
            taskStatus: 'user_confirmed_complete',
          },
          { type: 'task', statement: 'Ship the release.', quotation: 'Ship it.', taskStatus: 'verified' },
        ],
      }),
      workspaceId: project.workspace.id,
      source,
      revision: revisionOf(project, source),
    });

    expect(result.records.map((r) => r.taskStatus)).toEqual(['reported_complete', 'open', 'open']);
    expect(result.records.every((r) => r.taskConfirmation === null)).toBe(true);
    expect(result.records.every((r) => r.lifecycleState === 'proposed')).toBe(true);
    expect(result.diagnostics.join(' ')).toMatch(/only a person can confirm completion/);
  });

  it('only an explicit human action confirms a task, and acceptance is a separate step', async () => {
    const project = await makeProject([{ title: 'Log', content: 'The export panel is built.' }]);
    const reported = suggest(project, 0, {
      type: 'task',
      statement: 'Export panel is built.',
      quotation: 'The export panel is built.',
      taskStatus: 'reported_complete',
    });
    // Accepting the record says "this task exists". It does not say "this task is done".
    const accepted = confirm(project, reported);
    expect(accepted.lifecycleState).toBe('accepted');
    expect(accepted.taskStatus).toBe('reported_complete');
    expect(accepted.taskConfirmation).toBeNull();

    const done = setTaskCompletionByUser({
      record: accepted,
      taskStatus: 'user_confirmed_complete',
      actorLabel: 'Riya',
      nowIso: '2026-11-28T09:00:00.000Z',
    });
    expect(done.taskStatus).toBe('user_confirmed_complete');
    expect(done.taskConfirmation).toEqual({
      actorLabel: 'Riya',
      confirmedAt: '2026-11-28T09:00:00.000Z',
      note: null,
    });
    // Reopening removes the receipt again.
    expect(
      setTaskCompletionByUser({ record: done, taskStatus: 'open', actorLabel: 'Riya' }).taskConfirmation,
    ).toBeNull();
    // An unconfirmed manual entry cannot claim confirmed completion.
    const source = project.sources[0]!;
    const unconfirmed = createManualRecord({
      workspaceId: project.workspace.id,
      type: 'task',
      statement: 'Another task',
      source,
      revision: revisionOf(project, source),
      quotation: '',
      taskStatus: 'user_confirmed_complete',
    });
    expect(unconfirmed.taskStatus).toBe('reported_complete');
    expect(() =>
      setTaskCompletionByUser({ record: confirm(project, suggest(project, 0, { statement: 'x y z', quotation: '' })), taskStatus: 'open', actorLabel: 'Riya' }),
    ).toThrow();
  });

  it('correcting an item type keeps task state consistent', async () => {
    const project = await makeProject([{ title: 'Log', content: 'First milestone is a pilot.' }]);
    const source = project.sources[0]!;
    const wronglyTask = suggest(project, 0, {
      type: 'task',
      statement: 'First milestone is a pilot.',
      quotation: 'First milestone is a pilot.',
      taskStatus: 'reported_complete',
    });
    const asDecision = acceptEvidenceRecord({
      record: wronglyTask,
      actorLabel: 'Owner',
      editedType: 'decision',
      source,
      revision: revisionOf(project, source),
    });
    expect(asDecision.type).toBe('decision');
    expect(asDecision.taskStatus).toBeNull();
    expect(asDecision.userConfirmation?.action).toBe('edited_and_accepted');

    const backToTask = acceptEvidenceRecord({
      record: asDecision,
      actorLabel: 'Owner',
      editedType: 'task',
      source,
      revision: revisionOf(project, source),
    });
    expect(backToTask.taskStatus).toBe('open');
  });
});

describe('input budget', () => {
  it('rejects oversized, empty, binary and extra sources instead of truncating', async () => {
    const project = await makeProject([{ title: 'One', content: 'x' }]);
    const add = (content: string, existing = project.sources, fileName?: string) =>
      addSourceWithInitialRevision({
        workspace: project.workspace,
        existingSources: existing,
        title: 'Another',
        origin: fileName ? 'file' : 'paste',
        fileName,
        content,
      });

    const atLimit = await add('a'.repeat(INPUT_BUDGET.MAX_SOURCE_CHARS));
    expect(atLimit.revision.charCount).toBe(20_000);
    expect(atLimit.revision.content).toHaveLength(20_000);

    await expect(add('a'.repeat(INPUT_BUDGET.MAX_SOURCE_CHARS + 1))).rejects.toMatchObject({
      code: 'SOURCE_TOO_LARGE',
    });
    await expect(add('   \n  ')).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    await expect(add('bad � bytes')).rejects.toMatchObject({ code: 'INVALID_UTF8' });
    await expect(add('fine', project.sources, 'notes.pdf')).rejects.toMatchObject({
      code: 'UNSUPPORTED_FILE_TYPE',
    });

    const five = Array.from({ length: 5 }, (_, i) => ({ ...project.sources[0]!, id: `s${i}` }));
    await expect(add('sixth', five)).rejects.toBeInstanceOf(InputBudgetError);
    await expect(add('sixth', five)).rejects.toMatchObject({ code: 'TOO_MANY_SOURCES' });
  });

  it('an undetermined date stays unknown', async () => {
    const project = await makeProject([{ title: 'Undated', content: 'No date given.' }]);
    expect(project.sources[0]!.recordedDate).toBeNull();
    expect(project.revisions[0]!.recordedDateSnapshot).toBeNull();
    expect(SYNTHETIC_SAMPLE_SOURCES.sourceD.recordedDate).toBeNull();
  });

  it('a maximum-size source is given to the model in bounded parts, never whole', () => {
    const paragraph = 'This is a sentence about the project. '.repeat(20).trim();
    const big = Array.from({ length: 30 }, () => paragraph).join('\n\n').slice(0, 20_000);
    const chunks = chunkSourceForOnDevice(big);

    expect(chunks.length).toBeGreaterThan(5);
    expect(Math.max(...chunks.map((c) => c.text.length))).toBeLessThanOrEqual(
      INPUT_BUDGET.DEFAULT_ON_DEVICE_CHUNK_CHARS,
    );
    // Nothing is dropped or duplicated between parts.
    expect(chunks.map((c) => c.text).join('')).toBe(big);
    expect(chunkSourceForOnDevice('   ')).toEqual([]);
    // A requested size outside the allowed range is clamped.
    expect(Math.max(...chunkSourceForOnDevice(big, 999_999).map((c) => c.text.length))).toBeLessThanOrEqual(
      INPUT_BUDGET.MAX_ON_DEVICE_CHUNK_CHARS,
    );
  });
});
