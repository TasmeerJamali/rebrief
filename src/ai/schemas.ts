import { Schema } from 'firebase/ai';

/**
 * Structured output schema for single-turn ON_DEVICE candidate extraction.
 * Passed via `onDeviceParams.promptOptions.responseConstraint` per official Firebase AI Logic docs.
 */
export const ON_DEVICE_EXTRACTION_SCHEMA = Schema.object({
  properties: {
    candidates: Schema.array({
      items: Schema.object({
        properties: {
          type: Schema.enumString({
            enum: ['decision', 'constraint', 'task', 'question'],
          }),
          statement: Schema.string({
            description: 'Concise neutral statement of the candidate item.',
          }),
          rationale: Schema.string({
            description: 'Explicitly stated reason in the source, if any.',
          }),
          quotation: Schema.string({
            description: 'Exact verbatim substring copied directly from the source passage.',
          }),
          sourceRevisionId: Schema.string({
            description: 'The exact sourceRevisionId provided in the prompt header.',
          }),
          taskStatus: Schema.enumString({
            enum: ['open', 'reported_complete'],
          }),
        },
        optionalProperties: ['rationale', 'taskStatus'],
      }),
    }),
  },
});

/**
 * Minimal schema used by the Gate 1 Capability Page to prove real ONLY_ON_DEVICE structured extraction.
 */
export const CAPABILITY_PROBE_ON_DEVICE_SCHEMA = Schema.object({
  properties: {
    extractedDecision: Schema.string(),
    verbatimQuote: Schema.string(),
  },
});

/**
 * Structured output schema for ONLY_IN_CLOUD continuation synthesis.
 * Passed via `inCloudParams.generationConfig.responseSchema` + `responseMimeType: "application/json"`.
 */
export const CLOUD_CONTINUATION_SCHEMA = Schema.object({
  properties: {
    summary: Schema.string({
      description: 'Brief 2-3 sentence synthesis of current approved project state.',
    }),
    recommendedNextActions: Schema.array({
      items: Schema.object({
        properties: {
          title: Schema.string(),
          detail: Schema.string(),
          referencedRecordIds: Schema.array({
            items: Schema.string(),
          }),
        },
      }),
    }),
    openRisksAndQuestions: Schema.array({
      items: Schema.object({
        properties: {
          title: Schema.string(),
          detail: Schema.string(),
          referencedRecordIds: Schema.array({
            items: Schema.string(),
          }),
        },
      }),
    }),
  },
});

/**
 * Minimal schema used by the Gate 1 Capability Page to prove real ONLY_IN_CLOUD structured output + App Check.
 */
export const CAPABILITY_PROBE_CLOUD_SCHEMA = Schema.object({
  properties: {
    continuationSummary: Schema.string(),
    referencedIds: Schema.array({
      items: Schema.string(),
    }),
  },
});
