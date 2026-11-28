/**
 * Cloud continuation suggestions through Firebase AI Logic, ONLY_IN_CLOUD.
 *
 * Privacy boundary: the only input this module accepts is an immutable `ApprovalPacket`, and
 * the only text it transmits is `packet.renderedPrompt`, the exact string the user was shown
 * and approved. It imports nothing from storage and never sees `Source` or `SourceRevision`
 * objects, so unselected notes are out of its reach by construction.
 */

import { getGenerativeModel, InferenceMode, InferenceSource, type ObjectSchema } from 'firebase/ai';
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
  assertAppCheckIssuesToken,
  getInitializedCloudAiRuntime,
  normalizeSdkInferenceSource,
} from './firebaseRuntime';
import { CLOUD_CONTINUATION_SCHEMA, CLOUD_SELF_TEST_SCHEMA } from './schemas';

export interface CloudModelRunner {
  generateCloudStructuredJson(params: {
    renderedPrompt: string;
    schema: ObjectSchema;
    signal?: AbortSignal;
    /**
     * Called after everything that has to be waited for (attestation) and immediately before
     * the text is transmitted. If it throws, nothing is transmitted.
     */
    beforeTransmit?: () => void | Promise<void>;
  }): Promise<{
    text: string;
    rawInferenceSource: string | undefined;
    modelName: string;
  }>;
}

export function createFirebaseOnlyInCloudRunner(): CloudModelRunner {
  return {
    async generateCloudStructuredJson({ renderedPrompt, schema, signal, beforeTransmit }) {
      // Building the runtime initializes App Check before Firebase AI Logic.
      const { ai, appCheck, config } = getInitializedCloudAiRuntime();
      if (signal?.aborted) {
        throw new ClassifiedAiError('ABORTED', 'The request was cancelled.', false);
      }

      // Attestation first: without an App Check token nothing is transmitted to the model.
      await assertAppCheckIssuesToken(appCheck);
      if (signal?.aborted) {
        throw new ClassifiedAiError('ABORTED', 'The request was cancelled.', false);
      }
      // Attestation can take a moment. The caller checks once more that the approval still
      // holds, right before the text leaves.
      await beforeTransmit?.();
      if (signal?.aborted) {
        throw new ClassifiedAiError('ABORTED', 'The request was cancelled.', false);
      }

      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: config.cloudModelName,
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: schema,
          },
        },
      });

      const result = await model.generateContent(renderedPrompt, signal ? { signal } : undefined);
      const rawSource = result.response.inferenceSource;
      if (rawSource !== InferenceSource.IN_CLOUD) {
        throw new ClassifiedAiError(
          'UNEXPECTED_INFERENCE_SOURCE',
          `The response did not report cloud execution (reported source: "${String(rawSource)}"). It was discarded.`,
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

export const CLOUD_SELF_TEST_PROMPT = [
  'Synthetic connection test. This text contains no user data.',
  'Approved item rec_demo_1: Prioritize the desktop Chrome web app and keep raw notes in browser storage.',
  'Approved item rec_demo_2: Test end-to-end export and offline reload.',
  'In one sentence, say what to do next, and cite IDs only from ["rec_demo_1", "rec_demo_2"].',
].join('\n');

/**
 * Fixed synthetic request used by Settings > Diagnostics to show that the cloud path, App Check
 * and structured output work. The prompt is the constant above and contains no project data.
 */
export async function runCloudSelfTest(
  runner: CloudModelRunner = createFirebaseOnlyInCloudRunner(),
): Promise<{
  observedInferenceSource: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
  rawSdkInferenceSource: string | null;
  modelName: string;
  parsed: { nextStep: string; referencedIds: string[] };
  latencyMs: number;
}> {
  const started = performance.now();
  const { text, rawInferenceSource, modelName } = await withSameModeBoundedRetry({
    mode: 'ONLY_IN_CLOUD',
    maxAttempts: 2,
    operation: () =>
      runner.generateCloudStructuredJson({
        renderedPrompt: CLOUD_SELF_TEST_PROMPT,
        schema: CLOUD_SELF_TEST_SCHEMA,
      }),
  });

  let parsedObj: unknown;
  try {
    parsedObj = JSON.parse(text);
  } catch {
    throw new MalformedModelOutputError('The cloud test returned text that is not JSON.', text);
  }

  const candidate = parsedObj as { nextStep?: unknown; referencedIds?: unknown };
  if (typeof candidate?.nextStep !== 'string' || !Array.isArray(candidate?.referencedIds)) {
    throw new MalformedModelOutputError(
      'The cloud test returned JSON without the expected fields.',
      text,
    );
  }

  return {
    observedInferenceSource: normalizeSdkInferenceSource(rawInferenceSource),
    rawSdkInferenceSource: rawInferenceSource ?? null,
    modelName,
    parsed: {
      nextStep: candidate.nextStep,
      referencedIds: candidate.referencedIds.filter((x): x is string => typeof x === 'string'),
    },
    latencyMs: Math.round(performance.now() - started),
  };
}

/**
 * Sends one approved packet to the cloud model and validates what comes back.
 *
 * Before the first send, again before every retry, and once more at the last moment before the
 * text is transmitted, it re-verifies that the packet still says exactly what was approved, that
 * the user has not edited the outgoing content since, and that the ledger still supports the
 * approval. If any check fails, nothing (more) is sent. Content that already left the device
 * cannot be recalled, which is why the checks sit before dispatch.
 */
export async function synthesizeContinuationFromApprovedPacket(params: {
  packet: ApprovalPacket;
  currentDraft?: OutgoingPacketDraft | (() => OutgoingPacketDraft | undefined);
  assertPacketStillEligible?: () => void;
  signal?: AbortSignal;
  hasLedgerChangedDuringRequest?: () => boolean;
  runner?: CloudModelRunner;
}): Promise<{
  proposal: CloudContinuationProposal;
  rawSdkInferenceSource: string | null;
  attempts: number;
  latencyMs: number;
}> {
  const resolveDraft = () =>
    typeof params.currentDraft === 'function' ? params.currentDraft() : params.currentDraft;

  const runner = params.runner ?? createFirebaseOnlyInCloudRunner();
  const started = performance.now();
  let attempts = 0;

  const assertApprovalStillHolds = async (): Promise<void> => {
    await verifyApprovalPacketIntegrity(params.packet, resolveDraft());
    params.assertPacketStillEligible?.();
    if (params.signal?.aborted) {
      throw new ClassifiedAiError('ABORTED', 'The request was cancelled.', false);
    }
  };

  const { proposal, rawInferenceSource } = await withSameModeBoundedRetry({
    mode: 'ONLY_IN_CLOUD',
    maxAttempts: 2,
    signal: params.signal,
    operation: async () => {
      // The same checks run twice per attempt: here, so a stale approval fails fast, and again
      // inside the runner at the last moment before the text is transmitted.
      await assertApprovalStillHolds();

      attempts += 1;
      const response = await runner.generateCloudStructuredJson({
        renderedPrompt: params.packet.renderedPrompt,
        schema: CLOUD_CONTINUATION_SCHEMA,
        signal: params.signal,
        beforeTransmit: assertApprovalStillHolds,
      });

      const validatedProposal = validateCloudContinuationOutput({
        rawJsonText: response.text,
        packet: params.packet,
        modelName: response.modelName,
        observedInferenceSource: normalizeSdkInferenceSource(response.rawInferenceSource),
        ledgerChangedDuringRequest: Boolean(params.hasLedgerChangedDuringRequest?.()),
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
    attempts,
    latencyMs: Math.round(performance.now() - started),
  };
}
