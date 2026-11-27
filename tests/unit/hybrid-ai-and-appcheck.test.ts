import { describe, expect, it, vi } from 'vitest';
import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
} from '../../src/domain/ledger';
import {
  buildOutgoingPacketDraft,
  createApprovalPacket,
} from '../../src/domain/approvalPacket';
import {
  extractCandidatesOnDevice,
  prepareLocalOnDeviceModel,
  runCapabilityGateOnDeviceProbe,
  type OnDeviceModelRunner,
} from '../../src/ai/onDeviceExtractor';
import {
  runCapabilityGateCloudProbe,
  synthesizeContinuationFromApprovedPacket,
  type CloudModelRunner,
} from '../../src/ai/cloudSynthesizer';
import { ClassifiedAiError } from '../../src/ai/errorHandling';
import {
  readResolvedFirebaseCloudConfig,
  resetCloudRuntimeCache,
  saveSessionFirebaseConfigOverride,
  verifyAppCheckAttestation,
} from '../../src/ai/firebaseRuntime';

describe('Firebase AI Logic Hybrid Runners, App Check Failure Modes, and Retry Isolation', () => {
  it('App Check & cloud config fail closed when missing or invalid, without empty-string fallbacks', async () => {
    saveSessionFirebaseConfigOverride(null);
    resetCloudRuntimeCache();

    const resolved = readResolvedFirebaseCloudConfig();
    expect(resolved.config).toBeNull();
    expect(resolved.issue).toContain('VITE_FIREBASE_API_KEY');

    const appCheckCheck = await verifyAppCheckAttestation();
    expect(appCheckCheck.ok).toBe(false);
    expect(appCheckCheck.detail).toContain('Missing Firebase cloud/App Check configuration');
  });

  it('On-device extractor retries transient malformed JSON in ONLY_ON_DEVICE and enforces inferenceSource === on_device', async () => {
    const ws = createWorkspace({ name: 'Local Runner Test', goal: 'Test local retry' });
    const { source, revision } = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Local Spec',
      origin: 'paste',
      content: 'Decision: Keep raw transcripts in IndexedDB and never upload unapproved text.',
    });

    let callCount = 0;
    const mockLocalRunner: OnDeviceModelRunner = {
      prepare: vi.fn(async (onProgress) => {
        onProgress?.(0.5);
        onProgress?.(1);
      }),
      generateSingleTurnJson: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          // Simulate malformed JSON on first attempt -> bounded retry in same mode
          return { text: '{not valid json', rawInferenceSource: 'on_device' };
        }
        return {
          text: JSON.stringify({
            candidates: [
              {
                type: 'constraint',
                statement: 'Keep raw transcripts in IndexedDB.',
                quotation:
                  'Decision: Keep raw transcripts in IndexedDB and never upload unapproved text.',
                sourceRevisionId: revision.id,
              },
            ],
          }),
          rawInferenceSource: 'on_device',
        };
      }),
    };

    const prep = await prepareLocalOnDeviceModel(undefined, mockLocalRunner);
    expect(prep.ready).toBe(true);

    const report = await extractCandidatesOnDevice({
      workspaceId: ws.id,
      source,
      revision,
      existingRecords: [],
      runner: mockLocalRunner,
    });

    expect(callCount).toBe(2);
    expect(report.observedInferenceSource).toBe('ON_DEVICE');
    expect(report.extractedRecords).toHaveLength(1);
    expect(report.extractedRecords[0]!.quotationVerification.status).toBe('exact_unique');

    // Capability Gate on-device probe parses structured output cleanly
    const probeRunner: OnDeviceModelRunner = {
      prepare: vi.fn(async () => {}),
      generateSingleTurnJson: vi.fn(async () => ({
        text: JSON.stringify({
          extractedDecision: 'Build desktop Chrome web app first',
          verbatimQuote: 'Build the desktop Chrome web app first',
        }),
        rawInferenceSource: 'on_device',
      })),
    };
    const gateRes = await runCapabilityGateOnDeviceProbe(probeRunner);
    expect(gateRes.observedInferenceSource).toBe('ON_DEVICE');
  });

  it('On-device extractor discards output if source changes mid-request or if cancelled via AbortController', async () => {
    const ws = createWorkspace({ name: 'Race Test', goal: 'Prevent stale apply' });
    const { source, revision } = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Changing Note',
      origin: 'paste',
      content: 'Initial text before user replaces source mid-extraction.',
    });

    let stillCurrent = true;
    const slowRunner: OnDeviceModelRunner = {
      prepare: vi.fn(async () => {}),
      generateSingleTurnJson: vi.fn(async () => {
        // Simulate source replaced while model was generating!
        stillCurrent = false;
        return {
          text: JSON.stringify({
            candidates: [
              {
                type: 'decision',
                statement: 'Stale item',
                quotation: 'Initial text before user replaces source mid-extraction.',
                sourceRevisionId: revision.id,
              },
            ],
          }),
          rawInferenceSource: 'on_device',
        };
      }),
    };

    await expect(
      extractCandidatesOnDevice({
        workspaceId: ws.id,
        source,
        revision,
        existingRecords: [],
        isRevisionStillCurrent: () => stillCurrent,
        runner: slowRunner,
      }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
  });

  it('Cloud synthesizer classifies 403 App Check errors and retries transient 429 errors strictly within ONLY_IN_CLOUD', async () => {
    const ws = createWorkspace({ name: 'Cloud Test', goal: 'Test App Check & 429' });
    const { source, revision } = await addSourceWithInitialRevision({
      workspace: ws,
      existingSources: [],
      title: 'Approved Doc',
      origin: 'paste',
      content: 'Use ReCaptchaEnterpriseProvider for production App Check attestation.',
    });
    const accepted = acceptEvidenceRecord({
      record: createManualRecord({
        workspaceId: ws.id,
        type: 'constraint',
        statement: 'Enforce App Check with ReCaptchaEnterpriseProvider.',
        source,
        revision,
        quotation: 'Use ReCaptchaEnterpriseProvider for production App Check attestation.',
      }),
      actorLabel: 'Owner',
      revisionForValidation: revision,
    });

    const draft = buildOutgoingPacketDraft({
      workspace: ws,
      records: [accepted],
      selectedRecordIds: new Set([accepted.id]),
      sourcesById: new Map([[source.id, source]]),
      revisionsById: new Map([[revision.id, revision]]),
    });
    const packet = await createApprovalPacket({ draft, approvedBy: 'Owner' });

    // 1. Missing/expired App Check 403 error fails immediately without retry
    const appCheck403Runner: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async () => {
        throw new Error(
          '403 PERMISSION_DENIED: To access this model, you must enforce Firebase App Check.',
        );
      }),
    };

    await expect(
      synthesizeContinuationFromApprovedPacket({
        packet,
        currentDraft: draft,
        runner: appCheck403Runner,
      }),
    ).rejects.toMatchObject({
      name: 'ClassifiedAiError',
      category: 'APP_CHECK_FAILED',
    } satisfies Partial<ClassifiedAiError>);
    expect(appCheck403Runner.generateCloudStructuredJson).toHaveBeenCalledTimes(1);

    // 2. Transient HTTP 429 retries once within ONLY_IN_CLOUD and succeeds
    let cloudAttempts = 0;
    const retry429Runner: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async () => {
        cloudAttempts += 1;
        if (cloudAttempts === 1) {
          throw new Error('429 RESOURCE_EXHAUSTED: Quota exceeded per minute');
        }
        return {
          text: JSON.stringify({
            summary: 'App Check constraint confirmed.',
            recommendedNextActions: [
              {
                title: 'Verify production reCAPTCHA key',
                detail: 'Confirm domain allowlist.',
                referencedRecordIds: [accepted.id],
              },
            ],
            openRisksAndQuestions: [],
          }),
          rawInferenceSource: 'in_cloud',
          modelName: 'gemini-4-hydrogen',
        };
      }),
    };

    const recovered = await synthesizeContinuationFromApprovedPacket({
      packet,
      currentDraft: draft,
      runner: retry429Runner,
    });
    expect(cloudAttempts).toBe(2);
    expect(recovered.proposal.observedInferenceSource).toBe('IN_CLOUD');

    // Capability Gate cloud probe validation
    const cloudProbeRunner: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async () => ({
        text: JSON.stringify({
          continuationSummary: 'Verify export and offline reload.',
          referencedIds: ['rec_demo_1', 'rec_demo_2'],
        }),
        rawInferenceSource: 'in_cloud',
        modelName: 'gemini-4-hydrogen',
      })),
    };
    const probeRes = await runCapabilityGateCloudProbe(cloudProbeRunner);
    expect(probeRes.observedInferenceSource).toBe('IN_CLOUD');
  });
});
