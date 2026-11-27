import { describe, expect, it, vi } from 'vitest';
import { openDB } from 'idb';
import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
  deleteSourceConservatively,
  EvidenceEligibilityError,
  replaceSourceWithNewRevision,
  setTaskCompletionByUser,
  supersedePriorRecord,
  transitionRecordLifecycle,
  updateWorkspaceMetadata,
  type WorkspaceStateBundle,
} from '../../src/domain/ledger';
import {
  ApprovalInvalidatedError,
  buildOutgoingPacketDraft,
  createApprovalPacket,
  validateCloudContinuationOutput,
  verifyApprovalPacketWorkspaceEligibility,
} from '../../src/domain/approvalPacket';
import {
  createHandoffSnapshot,
  evaluateProposalFreshness,
  evaluateSnapshotFreshness,
  formatHandoffManifestJson,
  formatHandoffMarkdown,
  verifySnapshotContentIntegrity,
} from '../../src/domain/handoff';
import {
  deleteWorkspaceCompletely,
  listQuarantinedLegacyProposals,
  loadWorkspaceBundle,
  REBRIEF_DB_NAME,
  resetDbConnectionForTests,
  saveWorkspaceBundle,
  StorageFailureError,
} from '../../src/storage/indexedDbStore';
import {
  getInitializedCloudAiRuntime,
  resetCloudRuntimeCache,
  saveSessionFirebaseConfigOverride,
} from '../../src/ai/firebaseRuntime';
import { synthesizeContinuationFromApprovedPacket } from '../../src/ai/cloudSynthesizer';

async function wipeTestIndexedDb(): Promise<void> {
  resetDbConnectionForTests();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(REBRIEF_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

describe('Confirmed Defect Regressions (6A–6G)', () => {
  it('6A. Workspace ownership: isolates cloud proposals across workspaces, deletes with workspace, and quarantines unowned legacy v1 proposals on upgrade', async () => {
    await wipeTestIndexedDb();

    // 1. Seed a legacy v1 database containing two workspaces and an unowned v1 cloudProposal
    const wsA = createWorkspace({ name: 'Project Alpha', goal: 'Ship Alpha' });
    const wsB = createWorkspace({ name: 'Project Beta', goal: 'Ship Beta' });

    const v1Db = await openDB(REBRIEF_DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore('workspaces', { keyPath: 'id' });
        db.createObjectStore('sources', { keyPath: 'id' }).createIndex('by-workspace', 'workspaceId');
        const revStore = db.createObjectStore('revisions', { keyPath: 'id' });
        revStore.createIndex('by-workspace', 'workspaceId');
        revStore.createIndex('by-source', 'sourceId');
        const recStore = db.createObjectStore('records', { keyPath: 'id' });
        recStore.createIndex('by-workspace', 'workspaceId');
        recStore.createIndex('by-source', 'sourceId');
        db.createObjectStore('snapshots', { keyPath: 'id' }).createIndex('by-workspace', 'workspaceId');
        db.createObjectStore('cloudProposals', { keyPath: 'id' }).createIndex('by-Packet', 'approvalPacketId');
        db.createObjectStore('observations', { keyPath: 'id' });
      },
    });

    await v1Db.put('workspaces', wsA);
    await v1Db.put('workspaces', wsB);
    // Legacy v1 proposal lacking workspaceId and not linked to any snapshot -> unprovable ownership
    await v1Db.put('cloudProposals', {
      id: 'cprop_legacy_unowned',
      approvalPacketId: 'pkt_old',
      approvalPacketHash: 'abc123',
      observedInferenceSource: 'IN_CLOUD',
      modelName: 'gemini-4-hydrogen',
      createdAt: '2026-11-27T00:00:00.000Z',
      freshness: 'current',
      staleReason: null,
      summary: 'Legacy unowned proposal that must never leak into Alpha or Beta.',
      recommendedNextActions: [],
      openRisksAndQuestions: [],
      rejectedReferenceCount: 0,
      validationNotes: [],
    });
    v1Db.close();
    resetDbConnectionForTests();

    // 2. Open upgraded v2 database: workspaces survive intact, unowned proposal is quarantined!
    const loadedAlphaAfterUpgrade = await loadWorkspaceBundle(wsA.id);
    const loadedBetaAfterUpgrade = await loadWorkspaceBundle(wsB.id);
    expect(loadedAlphaAfterUpgrade?.workspace.name).toBe('Project Alpha');
    expect(loadedBetaAfterUpgrade?.workspace.name).toBe('Project Beta');
    expect(loadedAlphaAfterUpgrade?.cloudProposals).toHaveLength(0);
    expect(loadedBetaAfterUpgrade?.cloudProposals).toHaveLength(0);

    const quarantined = await listQuarantinedLegacyProposals();
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]!.id).toBe('cprop_legacy_unowned');

    // 3. Create an owned proposal in Project Alpha -> never appears in Project Beta
    const addedA = await addSourceWithInitialRevision({
      workspace: wsA,
      existingSources: [],
      title: 'Alpha Spec',
      origin: 'paste',
      content: 'Alpha decision: Use SQLite WAL mode for local tests.',
    });
    const recA = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: wsA.id,
        type: 'decision',
        statement: 'Use SQLite WAL mode for local tests.',
        source: addedA.source,
        revision: addedA.revision,
        quotation: 'Alpha decision: Use SQLite WAL mode for local tests.',
      }),
      actorLabel: 'Owner',
      sourceForValidation: addedA.source,
      revisionForValidation: addedA.revision,
    });

    const draftA = buildOutgoingPacketDraft({
      workspace: wsA,
      records: [recA],
      selectedRecordIds: new Set([recA.id]),
      sourcesById: new Map([[addedA.source.id, addedA.source]]),
      revisionsById: new Map([[addedA.revision.id, addedA.revision]]),
    });
    const packetA = await createApprovalPacket({ draft: draftA, approvedBy: 'Owner' });
    const propA = validateCloudContinuationOutput({
      rawJsonText: JSON.stringify({
        summary: 'Alpha next step.',
        recommendedNextActions: [
          {
            title: 'Benchmark WAL',
            detail: 'Run local concurrency check.',
            referencedRecordIds: [recA.id],
          },
        ],
        openRisksAndQuestions: [],
      }),
      packet: packetA,
      modelName: 'gemini-4-hydrogen',
      observedInferenceSource: 'IN_CLOUD',
    });
    expect(propA.workspaceId).toBe(wsA.id);

    const bundleA: WorkspaceStateBundle = {
      workspace: wsA,
      sources: [addedA.source],
      revisions: [addedA.revision],
      records: [recA],
      snapshots: [],
      cloudProposals: [propA],
    };
    await saveWorkspaceBundle(bundleA);

    // Saving Alpha's proposal into Beta is rejected
    await expect(
      saveWorkspaceBundle({
        workspace: wsB,
        sources: [],
        revisions: [],
        records: [],
        snapshots: [],
        cloudProposals: [propA],
      }),
    ).rejects.toThrow(StorageFailureError);

    const reloadedA = await loadWorkspaceBundle(wsA.id);
    const reloadedB = await loadWorkspaceBundle(wsB.id);
    expect(reloadedA?.cloudProposals).toHaveLength(1);
    expect(reloadedB?.cloudProposals).toHaveLength(0);

    // 4. Deleting Project Alpha removes its proposals completely
    await deleteWorkspaceCompletely(wsA.id);
    expect(await loadWorkspaceBundle(wsA.id)).toBeNull();
    const checkB = await loadWorkspaceBundle(wsB.id);
    expect(checkB?.cloudProposals).toHaveLength(0);
  });

  it('6B. Complete freshness rules & coherent hashes: detects goal, edit, rejection, supersession, task, and new-record changes while keeping historical hashes intact', async () => {
    const ws = createWorkspace({ name: 'Freshness Project', goal: 'Initial v1 goal' });
    const s1 = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Notes 1',
      origin: 'paste',
      content: 'Decision: Ship web client first.\nTask: Verify offline export.\nAlternative: Ship CLI first.',
    });

    const dec1 = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: ws.id,
        type: 'decision',
        statement: 'Ship web client first.',
        source: s1.source,
        revision: s1.revision,
        quotation: 'Decision: Ship web client first.',
      }),
      actorLabel: 'Owner',
      sourceForValidation: s1.source,
      revisionForValidation: s1.revision,
    });

    const task1 = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: ws.id,
        type: 'task',
        statement: 'Verify offline export.',
        source: s1.source,
        revision: s1.revision,
        quotation: 'Task: Verify offline export.',
        taskStatus: 'open',
      }),
      actorLabel: 'Owner',
      sourceForValidation: s1.source,
      revisionForValidation: s1.revision,
    });

    const altProposed = createManualRecord({
      workspaceId: ws.id,
      type: 'decision',
      statement: 'Ship CLI first.',
      source: s1.source,
      revision: s1.revision,
      quotation: 'Alternative: Ship CLI first.',
    });

    const sources = [s1.source];
    const revisions = [s1.revision];
    const records = [dec1, task1, altProposed];

    const draft = buildOutgoingPacketDraft({
      workspace: ws,
      records,
      selectedRecordIds: new Set([dec1.id, task1.id]),
      sourcesById: new Map([[s1.source.id, s1.source]]),
      revisionsById: new Map([[s1.revision.id, s1.revision]]),
    });
    const packet = await createApprovalPacket({ draft, approvedBy: 'Owner' });
    const proposal = validateCloudContinuationOutput({
      rawJsonText: JSON.stringify({
        summary: 'Complete export check for web client.',
        recommendedNextActions: [
          {
            title: 'Run offline export test',
            detail: 'Check .md download.',
            referencedRecordIds: [dec1.id, task1.id],
          },
        ],
        openRisksAndQuestions: [],
      }),
      packet,
      modelName: 'gemini-4-hydrogen',
      observedInferenceSource: 'IN_CLOUD',
    });

    const snapshot = await createHandoffSnapshot({
      workspace: ws,
      sources,
      revisions,
      records,
      cloudProposal: proposal,
    });
    expect(snapshot.freshness).toBe('current');
    const baselineHash = snapshot.snapshotHash;
    expect(await verifySnapshotContentIntegrity(snapshot)).toBe(true);

    // Cosmetic project rename does NOT invalidate snapshot or proposal
    const renamedWs = updateWorkspaceMetadata({ workspace: ws, name: 'Renamed Display Title' });
    expect(
      evaluateSnapshotFreshness({ snapshot, workspace: renamedWs, sources, revisions, records }).freshness,
    ).toBe('current');
    expect(
      evaluateProposalFreshness({ proposal, workspace: renamedWs, sources, revisions, records }).freshness,
    ).toBe('current');

    // 1. Goal change invalidates both snapshot and proposal, while historical snapshotHash stays coherent
    const goalChangedWs = updateWorkspaceMetadata({ workspace: ws, goal: 'Changed v2 goal' });
    const goalEval = evaluateSnapshotFreshness({
      snapshot,
      workspace: goalChangedWs,
      sources,
      revisions,
      records,
    });
    expect(goalEval.freshness).toBe('needs_review');
    expect(goalEval.staleReason).toContain('goal changed');
    expect(snapshot.snapshotHash).toBe(baselineHash);
    expect(await verifySnapshotContentIntegrity(snapshot)).toBe(true);
    // Exported markdown and JSON carry stale status AND preserve historical hash
    const exportedMd = formatHandoffMarkdown(snapshot, goalEval);
    expect(exportedMd).toContain('NEEDS REVIEW — STALE SNAPSHOT');
    expect(exportedMd).toContain(baselineHash);
    const exportedJson = JSON.parse(formatHandoffManifestJson(snapshot, goalEval));
    expect(exportedJson.exportStatus.freshness).toBe('needs_review');
    expect(exportedJson.snapshot.snapshotHash).toBe(baselineHash);

    // 2. Confirmed record edit invalidates snapshot
    const editedDec1 = acceptEvidenceRecord({
      record: dec1,
      actorLabel: 'Owner',
      editedStatement: 'Ship desktop Chrome web client first.',
      sourceForValidation: s1.source,
      revisionForValidation: s1.revision,
    });
    expect(
      evaluateSnapshotFreshness({
        snapshot,
        workspace: ws,
        sources,
        revisions,
        records: [editedDec1, task1, altProposed],
      }).freshness,
    ).toBe('needs_review');

    // 3. Rejection of confirmed record invalidates snapshot & proposal
    const rejectedDec1 = transitionRecordLifecycle({ record: dec1, targetState: 'rejected' });
    expect(
      evaluateSnapshotFreshness({
        snapshot,
        workspace: ws,
        sources,
        revisions,
        records: [rejectedDec1, task1, altProposed],
      }).freshness,
    ).toBe('needs_review');
    expect(
      evaluateProposalFreshness({
        proposal,
        workspace: ws,
        sources,
        revisions,
        records: [rejectedDec1, task1, altProposed],
      }).freshness,
    ).toBe('needs_review');

    // 4. Supersession invalidates snapshot & proposal
    const supersededRecords = supersedePriorRecord({
      records,
      priorRecordId: dec1.id,
      replacementRecordId: altProposed.id,
      actorLabel: 'Owner',
      sources,
      revisions,
    });
    const supEval = evaluateSnapshotFreshness({
      snapshot,
      workspace: ws,
      sources,
      revisions,
      records: supersededRecords,
    });
    expect(supEval.freshness).toBe('needs_review');
    expect(supEval.staleReasons.some((r) => r.includes('superseded'))).toBe(true);

    // 5. Task completion change invalidates snapshot & proposal
    const completedTask1 = setTaskCompletionByUser({
      record: task1,
      taskStatus: 'user_confirmed_complete',
      actorLabel: 'Owner',
    });
    expect(
      evaluateSnapshotFreshness({
        snapshot,
        workspace: ws,
        sources,
        revisions,
        records: [dec1, completedTask1, altProposed],
      }).freshness,
    ).toBe('needs_review');
    expect(
      evaluateProposalFreshness({
        proposal,
        workspace: ws,
        sources,
        revisions,
        records: [dec1, completedTask1, altProposed],
      }).freshness,
    ).toBe('needs_review');
  });

  it('6C. Deleted or outdated evidence: rejects deleted/outdated confirmation and supersession, excludes tampered records from snapshots, and allows explicit active-source rebinding', async () => {
    const ws = createWorkspace({ name: 'Eligibility Test', goal: 'Enforce active evidence' });
    const sA = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Old Source A',
      origin: 'paste',
      content: 'Old decision in Source A.',
    });
    const sB = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [sA.source],
      title: 'Active Source B',
      origin: 'paste',
      content: 'Replacement grounded passage in Active Source B.',
    });

    const recOnA = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: ws.id,
        type: 'decision',
        statement: 'Use approach from Source A.',
        source: sA.source,
        revision: sA.revision,
        quotation: 'Old decision in Source A.',
      }),
      actorLabel: 'Owner',
      sourceForValidation: sA.source,
      revisionForValidation: sA.revision,
    });

    const recOnB = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: ws.id,
        type: 'decision',
        statement: 'Use approach from Source B.',
        source: sB.source,
        revision: sB.revision,
        quotation: 'Replacement grounded passage in Active Source B.',
      }),
      actorLabel: 'Owner',
      sourceForValidation: sB.source,
      revisionForValidation: sB.revision,
    });

    const stateAfterDelete = deleteSourceConservatively({
      state: {
        workspace: ws,
        sources: [sA.source, sB.source],
        revisions: [sA.revision, sB.revision],
        records: [recOnA, recOnB],
        snapshots: [],
        cloudProposals: [],
      },
      sourceId: sA.source.id,
    });

    const deletedSourceA = stateAfterDelete.sources.find((s) => s.id === sA.source.id)!;
    const staleRecOnA = stateAfterDelete.records.find((r) => r.id === recOnA.id)!;
    expect(staleRecOnA.lifecycleState).toBe('needs_review');
    expect(staleRecOnA.staleReason).toBe('source_deleted');

    // 1. Confirming against deleted source throws EvidenceEligibilityError
    expect(() =>
      acceptEvidenceRecord({
        record: staleRecOnA,
        actorLabel: 'Owner',
        sourceForValidation: deletedSourceA,
        revisionForValidation: sA.revision,
      }),
    ).toThrow(EvidenceEligibilityError);

    expect(() =>
      acceptEvidenceRecord({
        record: staleRecOnA,
        actorLabel: 'Owner',
        revisionForValidation: sA.revision,
      }),
    ).toThrow(EvidenceEligibilityError);

    // 2. Superseding an active decision WITH a deleted-source replacement throws EvidenceEligibilityError
    expect(() =>
      supersedePriorRecord({
        records: stateAfterDelete.records,
        priorRecordId: recOnB.id,
        replacementRecordId: staleRecOnA.id,
        actorLabel: 'Owner',
        sources: stateAfterDelete.sources,
        revisions: stateAfterDelete.revisions,
      }),
    ).toThrow(EvidenceEligibilityError);

    // 3. Confirming against an outdated revision after source replacement throws EvidenceEligibilityError
    const replacedB = await replaceSourceWithNewRevision({
      state: stateAfterDelete,
      sourceId: sB.source.id,
      content: 'Updated Source B revision 2 text.',
    });
    const updatedSourceB = replacedB.nextState.sources.find((s) => s.id === sB.source.id)!;
    const staleRecOnB = replacedB.nextState.records.find((r) => r.id === recOnB.id)!;
    expect(() =>
      acceptEvidenceRecord({
        record: staleRecOnB,
        actorLabel: 'Owner',
        sourceForValidation: updatedSourceB,
        revisionForValidation: sB.revision, // Outdated rev 1!
      }),
    ).toThrow(EvidenceEligibilityError);

    // 4. Snapshot generation independently excludes tampered accepted record pointing to deleted source
    const tamperedAcceptedOnDeleted = {
      ...staleRecOnA,
      lifecycleState: 'accepted' as const,
    };
    const guardedSnapshot = await createHandoffSnapshot({
      workspace: ws,
      sources: stateAfterDelete.sources,
      revisions: stateAfterDelete.revisions,
      records: [tamperedAcceptedOnDeleted, recOnB],
    });
    expect(guardedSnapshot.freshness).toBe('needs_review');
    expect(guardedSnapshot.ineligibleExcludedCount).toBe(1);
    expect(
      guardedSnapshot.activeDecisions.some((d) => d.recordId === tamperedAcceptedOnDeleted.id),
    ).toBe(false);

    // 5. Re-binding deleted-source item onto Active Source B with exact passage succeeds
    const rebound = acceptEvidenceRecord({
      record: staleRecOnA,
      actorLabel: 'Owner',
      sourceForValidation: sB.source,
      revisionForValidation: sB.revision,
      editedQuotation: 'Replacement grounded passage in Active Source B.',
    });
    expect(rebound.lifecycleState).toBe('accepted');
    expect(rebound.sourceId).toBe(sB.source.id);
    expect(rebound.userConfirmation?.action).toBe('rebound_and_accepted');
  });

  it('6E & 7. Same-project Firebase credential / reCAPTCHA recovery and retry-boundary eligibility revalidation', async () => {
    resetCloudRuntimeCache();
    saveSessionFirebaseConfigOverride({
      apiKey: 'AIza_initial_typo_key_1234567890',
      projectId: 'rebrief-same-project',
      appId: '1:1234567890:web:abcdef1111',
      recaptchaEnterpriseSiteKey: '6Lc_broken_site_key_111111',
      useLimitedUseAppCheckTokens: false,
      cloudModelName: 'gemini-4-hydrogen',
    });

    const runtime1 = getInitializedCloudAiRuntime();
    expect(runtime1.app.options.apiKey).toBe('AIza_initial_typo_key_1234567890');

    // Correct API key and reCAPTCHA site key for the EXACT SAME projectId -> must recreate cleanly without appCheck/already-initialized
    saveSessionFirebaseConfigOverride({
      apiKey: 'AIza_corrected_valid_key_9876543210',
      projectId: 'rebrief-same-project',
      appId: '1:1234567890:web:abcdef2222',
      recaptchaEnterpriseSiteKey: '6Lc_corrected_site_key_222222',
      useLimitedUseAppCheckTokens: true,
      cloudModelName: 'gemini-4-hydrogen',
    });

    const runtime2 = getInitializedCloudAiRuntime();
    expect(runtime2.app.options.apiKey).toBe('AIza_corrected_valid_key_9876543210');
    expect(runtime2.app.options.appId).toBe('1:1234567890:web:abcdef2222');
    expect(runtime2.app.name).not.toBe(runtime1.app.name);

    saveSessionFirebaseConfigOverride(null);
    resetCloudRuntimeCache();

    // Retry boundary: if an approved record loses eligibility after a transient 429 before retry 2 dispatches, retry is blocked!
    const ws = createWorkspace({ name: 'Retry Boundary', goal: 'Check eligibility before retry' });
    const src = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Note',
      origin: 'paste',
      content: 'Confirmed constraint for cloud check.',
    });
    let liveRecord = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: ws.id,
        type: 'constraint',
        statement: 'Confirmed constraint for cloud check.',
        source: src.source,
        revision: src.revision,
        quotation: 'Confirmed constraint for cloud check.',
      }),
      actorLabel: 'Owner',
      sourceForValidation: src.source,
      revisionForValidation: src.revision,
    });

    const draft = buildOutgoingPacketDraft({
      workspace: ws,
      records: [liveRecord],
      selectedRecordIds: new Set([liveRecord.id]),
      sourcesById: new Map([[src.source.id, src.source]]),
      revisionsById: new Map([[src.revision.id, src.revision]]),
    });
    const packet = await createApprovalPacket({ draft, approvedBy: 'Owner' });

    let attempts = 0;
    const runner = {
      generateCloudStructuredJson: vi.fn(async () => {
        attempts += 1;
        // User rejects the record right after attempt 1 fails with 429!
        liveRecord = transitionRecordLifecycle({ record: liveRecord, targetState: 'rejected' });
        throw new Error('429 RESOURCE_EXHAUSTED');
      }),
    };

    await expect(
      synthesizeContinuationFromApprovedPacket({
        packet,
        runner,
        assertPacketStillEligible: () =>
          verifyApprovalPacketWorkspaceEligibility({
            packet,
            workspace: ws,
            sources: [src.source],
            revisions: [src.revision],
            records: [liveRecord],
          }),
      }),
    ).rejects.toThrow(ApprovalInvalidatedError);
    // Attempt 2 was blocked BEFORE calling generateCloudStructuredJson a second time!
    expect(attempts).toBe(1);
  });
});
