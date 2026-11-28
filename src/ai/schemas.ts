import { Schema } from 'firebase/ai';

/**
 * Structured-output schemas.
 *
 * On-device requests pass the schema as `onDeviceParams.promptOptions.responseConstraint`.
 * Cloud requests pass it as `inCloudParams.generationConfig.responseSchema` together with
 * `responseMimeType: "application/json"`. In both cases the parsed result is validated again by
 * the domain layer, because a schema constrains shape and says nothing about truth.
 */

/** Candidates extracted on-device from one chunk of raw notes. */
export const ON_DEVICE_EXTRACTION_SCHEMA = Schema.object({
  properties: {
    candidates: Schema.array({
      maxItems: 5,
      items: Schema.object({
        properties: {
          type: Schema.enumString({
            enum: ['decision', 'constraint', 'task', 'question'],
          }),
          statement: Schema.string({
            description: 'Short neutral summary of the item, under 25 words.',
          }),
          quotation: Schema.string({
            description: 'One sentence or line copied exactly from the notes.',
          }),
          rationale: Schema.string({
            description: 'The reason given in the notes, if any.',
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

/** Shape of the fixed on-device self-test in Settings > Diagnostics. */
export const ON_DEVICE_SELF_TEST_SCHEMA = Schema.object({
  properties: {
    decision: Schema.string(),
    quotation: Schema.string(),
  },
});

const SUGGESTED_ITEM_SCHEMA = Schema.object({
  properties: {
    title: Schema.string({ description: 'Short imperative title.' }),
    detail: Schema.string({ description: 'One or two sentences of concrete detail.' }),
    referencedRecordIds: Schema.array({
      description: 'IDs from the allowed list that this item is based on.',
      items: Schema.string(),
    }),
  },
});

/** Continuation suggestions returned by the cloud model. */
export const CLOUD_CONTINUATION_SCHEMA = Schema.object({
  properties: {
    summary: Schema.string({
      description: 'Two or three sentences on where the project stands, based only on the approved records.',
    }),
    recommendedNextActions: Schema.array({ items: SUGGESTED_ITEM_SCHEMA }),
    openRisksAndQuestions: Schema.array({ items: SUGGESTED_ITEM_SCHEMA }),
  },
});

/** Shape of the fixed cloud self-test in Settings > Diagnostics. */
export const CLOUD_SELF_TEST_SCHEMA = Schema.object({
  properties: {
    nextStep: Schema.string(),
    referencedIds: Schema.array({ items: Schema.string() }),
  },
});
