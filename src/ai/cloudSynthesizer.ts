/**
 * Cloud Continuation Synthesis using Firebase AI Logic ONLY_IN_CLOUD.
 *
 * ARCHITECTURAL PRIVACY INVARIANT:
 * This module accepts ONLY an immutable `ApprovalPacket`.
 * It NEVER imports IndexedDB storage or reads `Source` / `SourceRevision` objects.
 */

import { getGenerativeModel, InferenceMode, InferenceSource } from 'firebase/ai';
import {
  validateCloudContinuationOutput,
  verifyApprovalPacketIntegrity,
} from '../domain/approvalPacket';
import { MalformedModelOutputError } from '../domain/evidence';
import type {
  ApprovalPacket,
  CloudContinuationProposal,
  OutgoingPacketDraft,
} from '../domain/types';
import { ClassifiedAiError, withSameModeBoundedRetry } from './errorHandling';
import {
  getInitializedCloudAiRuntime,
  normalizeSdkInferenceSource,
} from './firebaseRuntime';
import {
  CAPABILITY_PROBE_CLOUD_SCHEMA,
  CLOUD_CONTINUATION_SCHEMA,
} from './schemas';

export interface CloudModelRunner {
  generateCloudStructuredJson(params: {
    renderedPrompt: string;
    schema: object;
    signal?: AbortSignal;
  }): Promise<{
    text: string;
    rawInferenceSource: string | undefined;
    modelName: string;
  }>;
}

export function createFirebaseOnlyInCloudRunner(): CloudModelRunner {
  return {
    async generateCloudStructuredJson({ renderedPrompt, schema, signal }) {
      const { ai, config } = getInitializedCloudAiRuntime();
      if (signal?.aborted) {
        throw new ClassifiedAiError('ABORTED', 'Cloud request was cancelled.', false);
      }

      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: config.cloudModelName,
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: schema as Parameters<
              typeof getGenerativeModel
            >[1] extends { inCloudParams?: { generationConfig?: { responseSchema?: infer S } } }
              ? S
              : never,
          },
        },
      });

      const result = await model.generateContent(
        renderedPrompt,
        signal ? { signal } : undefined,
      );
      const rawSource = result.response.inferenceSource;
      if (rawSource !== InferenceSource.IN_CLOUD) {
        throw new ClassifiedAiError(
          'EXECUTION_ERROR',
          `Unexpected inferenceSource "${String(rawSource)}" observed after ONLY_IN_CLOUD request.`,
          false,
        );
      }

      return {
        text: result.response.text(),
        rawInferenceSource: rawSource,
        modelName: config.cloudModelName,
      };
    },
  };
}

/**
 * Diagnostic synthetic cloud probe using ONLY_IN_CLOUD + App Check + structured output.
 * Sends a disclosed static synthetic prompt (zero user project data).
 */
export async function runCapabilityGateCloudProbe(
  runner: CloudModelRunner = createFirebaseOnlyInCloudRunner(),
): Promise<{
  observedInferenceSource: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
  rawSdkInferenceSource: string | null;
  modelName: string;
  parsed: { continuationSummary: string; referencedIds: string[] };
  rawText: string;
  latencyMs: number;
}> {
  const syntheticPrompt = [
    'Synthetic Capability Probe (no user data):',
    'Approved item rec_demo_1: Prioritize desktop Chrome web app; keep raw notes in IndexedDB.',
    'Approved item rec_demo_2: Run end-to-end offline reload and Markdown export check.',
    'Summarize next step in 1 sentence and cite allowed IDs from ["rec_demo_1", "rec_demo_2"].',
  ].join('\n');

  const started = performance.now();
  const { text, rawInferenceSource, modelName } = await withSameModeBoundedRetry({
    mode: 'ONLY_IN_CLOUD',
    maxAttempts: 2,
    operation: () =>
      runner.generateCloudStructuredJson({
        renderedPrompt: syntheticPrompt,
        schema: CAPABILITY_PROBE_CLOUD_SCHEMA,
      }),
  });

  let parsedObj: unknown;
  try {
    parsedObj = JSON.parse(text);
  } catch {
    throw new MalformedModelOutputError('Cloud probe returned non-JSON text.', text);
  }

  const candidate = parsedObj as {
    continuationSummary?: unknown;
    referencedIds?: unknown;
  };
  if (
    typeof candidate?.continuationSummary !== 'string' ||
    !Array.isArray(candidate?.referencedIds)
  ) {
    throw new MalformedModelOutputError(
      'Cloud probe JSON missed required properties.',
      text,
    );
  }

  return {
    observedInferenceSource: normalizeSdkInferenceSource(rawInferenceSource),
    rawSdkInferenceSource: rawInferenceSource ?? null,
    modelName,
    parsed: {
      continuationSummary: candidate.continuationSummary,
      referencedIds: candidate.referencedIds.filter(
        (x): x is string => typeof x === 'string',
      ),
    },
    rawText: text,
    latencyMs: Math.round(performance.now() - started),
  };
}

/**
 * Executes ONLY_IN_CLOUD continuation synthesis strictly from an immutable ApprovalPacket.
 * Rechecks exact packet integrity and workspace eligibility BEFORE initial dispatch and BEFORE any retry.
 */
export async function synthesizeContinuationFromApprovedPacket(params: {
  packet: ApprovalPacket;
  currentDraft?: OutgoingPacketDraft | (() => OutgoingPacketDraft | undefined);
  assertPacketStillEligible?: () => void;
  signal?: AbortSignal;
  hasWorkspaceChangedDuringRequest?: () => boolean;
  runner?: CloudModelRunner;
}): Promise<{
  proposal: CloudContinuationProposal;
  rawSdkInferenceSource: string | null;
  latencyMs: number;
}> {
  const resolveDraft = () =>
    typeof params.currentDraft === 'function'
      ? params.currentDraft()
      : params.currentDraft;

  await verifyApprovalPacketIntegrity(params.packet, resolveDraft());
  params.assertPacketStillEligible?.();

  const runner = params.runner ?? createFirebaseOnlyInCloudRunner();
  const started = performance.now();

  const { proposal, rawInferenceSource } = await withSameModeBoundedRetry({
    mode: 'ONLY_IN_CLOUD',
    maxAttempts: 2,
    signal: params.signal,
    operation: async () => {
      // Re-verify packet immutability and record eligibility before EVERY dispatch/retry
      await verifyApprovalPacketIntegrity(params.packet, resolveDraft());
      params.assertPacketStillEligible?.();

      const response = await runner.generateCloudStructuredJson({
        renderedPrompt: params.packet.renderedPrompt,
        schema: CLOUD_CONTINUATION_SCHEMA,
        signal: params.signal,
      });

      const changedDuringFlight = Boolean(
        params.hasWorkspaceChangedDuringRequest?.(),
      );

      const validatedProposal = validateCloudContinuationOutput({
        rawJsonText: response.text,
        packet: params.packet,
        modelName: response.modelName,
        observedInferenceSource: normalizeSdkInferenceSource(response.rawInferenceSource),
        sourceChangedDuringRequest: changedDuringFlight,
      });

      return {
        proposal: validatedProposal,
        rawInferenceSource: response.rawInferenceSource ?? null,
      };
    },
  });

  return {
    proposal,
    rawSdkInferenceSource: rawInferenceSource,
    latencyMs: Math.round(performance.now() - started),
  };
}
