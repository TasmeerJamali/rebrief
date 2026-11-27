import { describe, expect, it, vi } from 'vitest';
import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
  deleteSourceConservatively,
  replaceSourceWithNewRevision,
  setTaskCompletionByUser,
} from '../../src/domain/ledger';
import {
  MalformedModelOutputError,
  validateExtractedCandidates,
  verifyQuotationAgainstSource,
} from '../../src/domain/evidence';
import {
  ApprovalInvalidatedError,
  buildOutgoingPacketDraft,
  createApprovalPacket,
  scanSensitivePatterns,
  validateCloudContinuationOutput,
} from '../../src/domain/approvalPacket';
import {
  compareManifestJsonWithWorkspace,
  createHandoffSnapshot,
  evaluateSnapshotFreshness,
  formatHandoffManifestJson,
  formatHandoffMarkdown,
  verifySnapshotContentIntegrity,
} from '../../src/domain/handoff';
import {
  createSyntheticSampleWorkspaceBundle,
  DEMO_UNSELECTED_PRIVATE_SENTINEL,
  SYNTHETIC_SAMPLE_SOURCES,
} from '../../src/domain/sampleData';
import { INPUT_BUDGET, InputBudgetError, validateSourceImportInput } from '../../src/domain/limits';
import { chunkSourceForOnDevice } from '../../src/domain/chunking';
import { extractCandidatesOnDevice } from '../../src/ai/onDeviceExtractor';
import { synthesizeContinuationFromApprovedPacket } from '../../src/ai/cloudSynthesizer';

describe('Rebrief Domain & Hybrid Privacy Promises', () => {
  it('1. Approved decision vs newer brainstorm: newest timestamp never silently overrides an approved decision', async () => {
    const bundle = await createSyntheticSampleWorkspaceBundle({
      preseedReviewedLedger: true,
    });

    // Source B (2026-11-18) Chrome web app decision is accepted and supersedes Source A (2026-11-12)
    const acceptedDecisions = bundle.records.filter(
      (r) => r.type === 'decision' && r.lifecycleState === 'accepted',
    );
    expect(acceptedDecisions.some((r) => r.statement.includes('desktop Chrome web app'))).toBe(
      true,
    );

    // Source A Android decision is preserved in history as superseded
    const superseded = bundle.records.filter((r) => r.lifecycleState === 'superseded');
    expect(superseded).toHaveLength(1);
    expect(superseded[0]!.statement).toContain('Android-first');
    expect(superseded[0]!.supersededById).toBeTruthy();

    // Source C (2026-11-24, NEWER than B!) Android brainstorm remains proposed, NOT accepted
    const brainstormRecord = bundle.records.find((r) =>
      r.statement.includes('Possibly return to Android first next week'),
    );
    expect(brainstormRecord).toBeDefined();
    expect(brainstormRecord!.lifecycleState).toBe('proposed');
    expect(brainstormRecord!.conflictWithIds.length).toBeGreaterThan(0);

    // Deterministic handoff snapshot includes Source B, excludes Source C brainstorm from active decisions
    const snapshot = await createHandoffSnapshot({
      workspace: bundle.workspace,
      sources: bundle.sources,
      revisions: bundle.revisions,
      records: bundle.records,
    });
    expect(snapshot.freshness).toBe('current');
    expect(
      snapshot.activeDecisions.some((d) => d.statement.includes('desktop Chrome web app')),
    ).toBe(true);
    expect(
      snapshot.activeDecisions.some((d) =>
        d.statement.includes('Possibly return to Android'),
      ),
    ).toBe(false);
    expect(snapshot.supersededRecords).toHaveLength(1);
  });

  it('2. Source replacement & deletion: invalidates dependent records and snapshots conservatively, allowing reaffirmation of unchanged passages', async () => {
    const bundle = await createSyntheticSampleWorkspaceBundle({
      preseedReviewedLedger: true,
    });
    const sourceB = bundle.sources[1]!;
    const initialRevB = bundle.revisions.find((r) => r.id === sourceB.currentRevisionId)!;

    const initialSnapshot = await createHandoffSnapshot({
      workspace: bundle.workspace,
      sources: bundle.sources,
      revisions: bundle.revisions,
      records: bundle.records,
    });
    expect(initialSnapshot.freshness).toBe('current');

    const stateWithSnap = {
      ...bundle,
      snapshots: [initialSnapshot],
    };

    // Replace Source B with revised internal demo target (Rev 2)
    const replaced = await replaceSourceWithNewRevision({
      state: stateWithSnap,
      sourceId: sourceB.id,
      title: SYNTHETIC_SAMPLE_SOURCES.sourceBRevisedReplacement.title,
      recordedDate: SYNTHETIC_SAMPLE_SOURCES.sourceBRevisedReplacement.recordedDate,
      content: SYNTHETIC_SAMPLE_SOURCES.sourceBRevisedReplacement.content,
      changeSummary: SYNTHETIC_SAMPLE_SOURCES.sourceBRevisedReplacement.changeSummary,
    });

    // Logical source ID stays identical; immutable revision #2 added with distinct hash
    const updatedSourceB = replaced.nextState.sources.find((s) => s.id === sourceB.id)!;
    expect(updatedSourceB.id).toBe(sourceB.id);
    expect(replaced.newRevision.revisionNumber).toBe(2);
    expect(replaced.newRevision.contentHash).not.toBe(initialRevB.contentHash);
    expect(replaced.nextState.revisions.find((r) => r.id === initialRevB.id)?.content).toBe(
      initialRevB.content,
    );

    // Dependent records for Source B are now needs_review
    expect(replaced.invalidatedRecordIds.length).toBeGreaterThanOrEqual(3);
    const bRecords = replaced.nextState.records.filter((r) => r.sourceId === sourceB.id);
    expect(bRecords.every((r) => r.lifecycleState === 'needs_review')).toBe(true);

    // Stored historical snapshot stays immutable (coherent content hash), while live freshness immediately evaluates to needs_review
    const storedSnap = replaced.nextState.snapshots[0]!;
    expect(await verifySnapshotContentIntegrity(storedSnap)).toBe(true);
    const liveFreshness = evaluateSnapshotFreshness({
      snapshot: storedSnap,
      workspace: replaced.nextState.workspace,
      sources: replaced.nextState.sources,
      revisions: replaced.nextState.revisions,
      records: replaced.nextState.records,
    });
    expect(liveFreshness.freshness).toBe('needs_review');
    expect(formatHandoffMarkdown(storedSnap, liveFreshness)).toContain(
      'NEEDS REVIEW — STALE SNAPSHOT',
    );

    // Prior exported JSON manifest comparison detects the revised Source B hash
    const priorManifestJson = formatHandoffManifestJson(initialSnapshot);
    const diffReport = compareManifestJsonWithWorkspace({
      rawManifestJson: priorManifestJson,
      sources: replaced.nextState.sources,
      revisions: replaced.nextState.revisions,
      records: replaced.nextState.records,
    });
    expect(diffReport.baselineSnapshotId).toBe(initialSnapshot.id);
    expect(
      diffReport.changedSources.filter((s) => s.status === 'revised'),
    ).toHaveLength(1);

    // Unchanged Chrome passage in Rev 2 can be explicitly reaffirmed and linked to Rev 2
    const chromeDecisionStale = bRecords.find((r) =>
      r.statement.includes('Prioritize a desktop Chrome web app'),
    )!;
    const reaffirmed = acceptEvidenceRecord({
      record: chromeDecisionStale,
      actorLabel: 'Tasmeer',
      sourceForValidation: updatedSourceB,
      revisionForValidation: replaced.newRevision,
    });
    expect(reaffirmed.lifecycleState).toBe('accepted');
    expect(reaffirmed.sourceRevisionId).toBe(replaced.newRevision.id);
    expect(reaffirmed.quotationVerification.status).toBe('exact_unique');
    expect(reaffirmed.userConfirmation?.action).toBe('reaffirmed');

    // Source deletion also invalidates dependent records and snapshots
    const sourceA = replaced.nextState.sources[0]!;
    const afterDelete = deleteSourceConservatively({
      state: replaced.nextState,
      sourceId: sourceA.id,
    });
    expect(afterDelete.sources.find((s) => s.id === sourceA.id)?.status).toBe('deleted');
  });

  it('3. Evidence & schema validation: rejects invented quotes, ambiguous passages, mismatched revisions, malformed JSON, and foreign cloud IDs', async () => {
    const ws = createWorkspace({ name: 'Val Test', goal: 'Validate quotes' });
    const { source, revision } = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Notes',
      origin: 'paste',
      content:
        'Keep tokens out of logs.\n Always validate outputs.\nKeep tokens out of logs.',
    });

    // Exact unique match
    const uniqueCheck = verifyQuotationAgainstSource(
      revision.content,
      'Always validate outputs.',
    );
    expect(uniqueCheck.status).toBe('exact_unique');
    expect(uniqueCheck.matchCount).toBe(1);

    // Exact ambiguous match (repeated twice) -> NOT exact_unique
    const ambiguousCheck = verifyQuotationAgainstSource(
      revision.content,
      'Keep tokens out of logs.',
    );
    expect(ambiguousCheck.status).toBe('exact_ambiguous');
    expect(ambiguousCheck.matchCount).toBe(2);

    // Invented / hallucinated quote -> unverified
    const inventedCheck = verifyQuotationAgainstSource(
      revision.content,
      'Ship production Android tomorrow.',
    );
    expect(inventedCheck.status).toBe('unverified');

    // Malformed JSON throws MalformedModelOutputError
    expect(() =>
      validateExtractedCandidates({
        rawJsonText: '{broken json',
        workspaceId: ws.id,
        source,
        revision,
      }),
    ).toThrow(MalformedModelOutputError);

    // Mismatched sourceRevisionId marks candidate unverified
    const mismatchRes = validateExtractedCandidates({
      rawJsonText: JSON.stringify({
        candidates: [
          {
            type: 'constraint',
            statement: 'Validate outputs carefully.',
            quotation: 'Always validate outputs.',
            sourceRevisionId: 'rev_wrong_foreign_id',
          },
        ],
      }),
      workspaceId: ws.id,
      source,
      revision,
    });
    expect(mismatchRes.records[0]!.quotationVerification.status).toBe('unverified');

    // Foreign or invented record IDs in cloud continuation output are rejected
    const acceptedRec = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: ws.id,
        type: 'constraint',
        statement: 'Always validate outputs.',
        source,
        revision,
        quotation: 'Always validate outputs.',
      }),
      actorLabel: 'Owner',
      revisionForValidation: revision,
    });

    const draft = buildOutgoingPacketDraft({
      workspace: ws,
      records: [acceptedRec],
      selectedRecordIds: new Set([acceptedRec.id]),
      sourcesById: new Map([[source.id, source]]),
      revisionsById: new Map([[revision.id, revision]]),
    });
    const packet = await createApprovalPacket({ draft, approvedBy: 'Owner' });

    const cloudValidation = validateCloudContinuationOutput({
      rawJsonText: JSON.stringify({
        summary: 'Next step summary.',
        recommendedNextActions: [
          {
            title: 'Valid action',
            detail: 'Uses allowed ID.',
            referencedRecordIds: [acceptedRec.id],
          },
          {
            title: 'Hallucinated foreign reference',
            detail: 'Cites invented record ID.',
            referencedRecordIds: ['rec_invented_999'],
          },
        ],
        openRisksAndQuestions: [
          {
            title: 'Empty ref item',
            detail: 'No IDs cited.',
            referencedRecordIds: [],
          },
        ],
      }),
      packet,
      modelName: 'gemini-4-hydrogen',
      observedInferenceSource: 'IN_CLOUD',
    });

    expect(cloudValidation.recommendedNextActions).toHaveLength(1);
    expect(cloudValidation.recommendedNextActions[0]!.title).toBe('Valid action');
    expect(cloudValidation.openRisksAndQuestions).toHaveLength(0);
    expect(cloudValidation.rejectedReferenceCount).toBe(2);
  });

  it('4. Completion discipline: AI extraction can never mark a task user_confirmed_complete', async () => {
    const ws = createWorkspace({ name: 'Tasks', goal: 'Ship cleanly' });
    const { source, revision } = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Progress Log',
      origin: 'paste',
      content: 'Export component compiled in 300ms, end-to-end export not tested yet.',
    });

    const extracted = validateExtractedCandidates({
      rawJsonText: JSON.stringify({
        candidates: [
          {
            type: 'task',
            statement: 'Complete export component verification',
            quotation: 'Export component compiled in 300ms, end-to-end export not tested yet.',
            sourceRevisionId: revision.id,
            taskStatus: 'user_confirmed_complete', // Malicious/overconfident AI attempt
          },
        ],
      }),
      workspaceId: ws.id,
      source,
      revision,
    });

    const taskRec = extracted.records[0]!;
    expect(taskRec.lifecycleState).toBe('proposed');
    expect(taskRec.taskStatus).toBe('open'); // Clamped away from user_confirmed_complete!

    // Accepting the record still keeps taskStatus open until explicit user task confirmation
    const acceptedTask = acceptEvidenceRecord({
      record: taskRec,
      actorLabel: 'Owner',
      revisionForValidation: revision,
    });
    expect(acceptedTask.taskStatus).toBe('open');

    const confirmedTask = setTaskCompletionByUser({
      record: acceptedTask,
      taskStatus: 'user_confirmed_complete',
      actorLabel: 'Owner',
      note: 'Ran Playwright export check manually',
    });
    expect(confirmedTask.taskStatus).toBe('user_confirmed_complete');
    expect(confirmedTask.taskConfirmation?.actorLabel).toBe('Owner');
  });

  it('5. Disclosure & packet immutability: unselected sentinels never enter cloud payload, edits invalidate approval, and mid-request source changes mark response needs_review', async () => {
    const bundle = await createSyntheticSampleWorkspaceBundle({
      preseedReviewedLedger: true,
    });

    const sourcesById = new Map(bundle.sources.map((s) => [s.id, s]));
    const revisionsById = new Map(bundle.revisions.map((r) => [r.id, r]));

    // Select ONLY accepted Source B items; Source D containing DEMO_UNSELECTED_PRIVATE_SENTINEL is NOT selected
    const selectedIds = new Set(
      bundle.records
        .filter((r) => r.lifecycleState === 'accepted' && r.sourceId === bundle.sources[1]!.id)
        .map((r) => r.id),
    );

    const draft = buildOutgoingPacketDraft({
      workspace: bundle.workspace,
      records: bundle.records,
      selectedRecordIds: selectedIds,
      sourcesById,
      revisionsById,
    });

    const packet = await createApprovalPacket({
      draft,
      approvedBy: 'Owner',
    });

    // Sentinel NEVER appears anywhere in draft or renderedPrompt
    expect(JSON.stringify(draft)).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);
    expect(packet.renderedPrompt).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);

    // Assistive pattern scanner flags internal URLs/emails/keys when present
    const warnings = scanSensitivePatterns(
      'Contact admin@example.org or Bearer secret_token_1234567890abcdef at http://192.168.10.44:8080',
    );
    expect(warnings.length).toBeGreaterThanOrEqual(3);

    // Editing outgoing draft after approval invalidates packet before cloud runner executes
    const editedDraft = {
      ...draft,
      goal: `${draft.goal} — edited after approval`,
    };
    const spyRunner = {
      generateCloudStructuredJson: vi.fn(),
    };
    await expect(
      synthesizeContinuationFromApprovedPacket({
        packet,
        currentDraft: editedDraft,
        runner: spyRunner,
      }),
    ).rejects.toThrow(ApprovalInvalidatedError);
    expect(spyRunner.generateCloudStructuredJson).not.toHaveBeenCalled();

    // Source change during an in-flight cloud request marks the returned proposal needs_review
    let capturedOutgoingPrompt = '';
    const validRunner = {
      generateCloudStructuredJson: vi.fn(async ({ renderedPrompt }: { renderedPrompt: string }) => {
        capturedOutgoingPrompt = renderedPrompt;
        return {
          text: JSON.stringify({
            summary: 'Focus on single-station Chrome workflow.',
            recommendedNextActions: [
              {
                title: 'Validate Chrome IndexedDB flow',
                detail: 'Keep raw notes on-device.',
                referencedRecordIds: [packet.allowedRecordIds[0]!],
              },
            ],
            openRisksAndQuestions: [],
          }),
          rawInferenceSource: 'in_cloud',
          modelName: 'gemini-4-hydrogen',
        };
      }),
    };

    const synthesisResult = await synthesizeContinuationFromApprovedPacket({
      packet,
      currentDraft: draft,
      hasWorkspaceChangedDuringRequest: () => true, // Simulated mid-request source edit!
      runner: validRunner,
    });

    expect(capturedOutgoingPrompt).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);
    expect(synthesisResult.proposal.observedInferenceSource).toBe('IN_CLOUD');
    expect(synthesisResult.proposal.freshness).toBe('needs_review');
  });

  it('6. Offline/unavailable local model & input budget: raw text never falls back to cloud; oversized/invalid inputs are rejected clearly', async () => {
    const bundle = await createSyntheticSampleWorkspaceBundle({
      preseedReviewedLedger: false,
    });
    const srcA = bundle.sources[0]!;
    const revA = bundle.revisions[0]!;

    // Ensure window.LanguageModel is absent in jsdom test env -> must fail closed locally without cloud fallback
    const savedLm = (globalThis as Record<string, unknown>).LanguageModel;
    delete (globalThis as Record<string, unknown>).LanguageModel;
    try {
      await expect(
        extractCandidatesOnDevice({
          workspaceId: bundle.workspace.id,
          source: srcA,
          revision: revA,
          existingRecords: [],
        }),
      ).rejects.toThrow(/LanguageModel|unavailable/i);
    } finally {
      if (savedLm !== undefined) {
        (globalThis as Record<string, unknown>).LanguageModel = savedLm;
      }
    }

    // Manual export still works completely offline without any model
    const snap = await createHandoffSnapshot({
      workspace: bundle.workspace,
      sources: bundle.sources,
      revisions: bundle.revisions,
      records: [],
    });
    const md = formatHandoffMarkdown(snap);
    const json = formatHandoffManifestJson(snap);
    expect(md).toContain(snap.id);
    expect(JSON.parse(json).snapshot.id).toBe(snap.id);

    // Input budget enforcement: > 20,000 chars rejected without silent truncation
    expect(() =>
      validateSourceImportInput({
        title: 'Oversized Note',
        content: 'a'.repeat(INPUT_BUDGET.MAX_SOURCE_CHARS + 1),
        activeSourceCount: 0,
      }),
    ).toThrow(InputBudgetError);

    // > 5 sources rejected
    expect(() =>
      validateSourceImportInput({
        title: 'Sixth Source',
        content: 'Valid short text',
        activeSourceCount: INPUT_BUDGET.MAX_ACTIVE_SOURCES,
      }),
    ).toThrow(InputBudgetError);

    // Unsupported PDF rejected
    expect(() =>
      validateSourceImportInput({
        title: 'Spec PDF',
        content: 'Valid text',
        activeSourceCount: 0,
        fileName: 'spec.pdf',
      }),
    ).toThrow(InputBudgetError);

    // Chunking keeps 19,500-char source under per-request ceiling
    const longText = Array.from(
      { length: 40 },
      (_, idx) => `Paragraph ${idx + 1}: ${'word '.repeat(90)}`,
    ).join('\n\n');
    expect(longText.length).toBeLessThanOrEqual(INPUT_BUDGET.MAX_SOURCE_CHARS);
    const chunks = chunkSourceForOnDevice(longText, 3000);
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.every((c) => c.text.length <= 3000)).toBe(true);
  });
});
