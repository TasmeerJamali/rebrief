import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The app labels a result "Processed on this device" or "Processed in the cloud" only from what
 * the SDK reports for that response. These tests replace the SDK's model object (in this file
 * only) so a response can claim a source the real SDK would not report on that path, and check
 * that such a response is thrown away instead of being used or relabelled.
 */

const generateContent = vi.fn();

vi.mock('firebase/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/ai')>();
  return {
    ...actual,
    getGenerativeModel: vi.fn(() => ({ generateContent, initializeDeviceModel: vi.fn() })),
  };
});

vi.mock('../../src/ai/firebaseRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ai/firebaseRuntime')>();
  return {
    ...actual,
    getIsolatedOnDeviceAi: () => ({}),
    getInitializedCloudAiRuntime: () => ({
      app: {},
      appCheck: {},
      ai: {},
      config: { cloudModelName: 'gemini-4-hydrogen' },
    }),
    assertAppCheckIssuesToken: async () => undefined,
  };
});

import { createFirebaseOnlyInCloudRunner } from '../../src/ai/cloudSynthesizer';
import { createFirebaseOnDeviceRunner, extractCandidatesOnDevice } from '../../src/ai/onDeviceExtractor';
import { CLOUD_CONTINUATION_SCHEMA, ON_DEVICE_EXTRACTION_SCHEMA } from '../../src/ai/schemas';
import { makeProject, revisionOf } from './helpers';

function reply(inferenceSource: string | undefined, text: string) {
  return { response: { inferenceSource, text: () => text } };
}

const EXTRACTED = JSON.stringify({
  candidates: [{ type: 'decision', statement: 'Keep notes local.', quotation: 'Decision: keep notes local.' }],
});

beforeEach(() => {
  generateContent.mockReset();
  (globalThis as Record<string, unknown>).LanguageModel = { availability: async () => 'available' };
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).LanguageModel;
});

describe('on-device path', () => {
  const request = {
    systemInstruction: 'extract',
    prompt: 'Decision: keep notes local.',
    schema: ON_DEVICE_EXTRACTION_SCHEMA,
  };

  it('uses a response the SDK reports as produced on the device', async () => {
    generateContent.mockResolvedValue(reply('on_device', EXTRACTED));
    const result = await createFirebaseOnDeviceRunner().generateSingleTurnJson(request);
    expect(result).toEqual({ text: EXTRACTED, rawInferenceSource: 'on_device' });
  });

  it.each([['in_cloud'], [undefined], ['somewhere_else']])(
    'discards a response whose reported source is %s',
    async (source) => {
      generateContent.mockResolvedValue(reply(source, EXTRACTED));
      await expect(
        createFirebaseOnDeviceRunner().generateSingleTurnJson(request),
      ).rejects.toMatchObject({ category: 'UNEXPECTED_INFERENCE_SOURCE', retryableSameMode: false });
    },
  );

  it('extraction turns such a response into no suggestions at all and does not ask again', async () => {
    const project = await makeProject([{ title: 'Notes', content: 'Decision: keep notes local.' }]);
    const source = project.sources[0]!;
    generateContent.mockResolvedValue(reply('in_cloud', EXTRACTED));

    await expect(
      extractCandidatesOnDevice({
        workspaceId: project.workspace.id,
        source,
        revision: revisionOf(project, source),
        existingRecords: [],
      }),
    ).rejects.toMatchObject({ category: 'UNEXPECTED_INFERENCE_SOURCE' });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });
});

describe('cloud path', () => {
  const request = { renderedPrompt: 'INSTRUCTIONS\napproved text', schema: CLOUD_CONTINUATION_SCHEMA };

  it('uses a response the SDK reports as produced in the cloud', async () => {
    generateContent.mockResolvedValue(reply('in_cloud', '{"summary":"ok"}'));
    const result = await createFirebaseOnlyInCloudRunner().generateCloudStructuredJson(request);
    expect(result).toEqual({
      text: '{"summary":"ok"}',
      rawInferenceSource: 'in_cloud',
      modelName: 'gemini-4-hydrogen',
    });
  });

  it.each([['on_device'], [undefined]])(
    'discards a response whose reported source is %s',
    async (source) => {
      generateContent.mockResolvedValue(reply(source, '{"summary":"ok"}'));
      await expect(
        createFirebaseOnlyInCloudRunner().generateCloudStructuredJson(request),
      ).rejects.toMatchObject({ category: 'UNEXPECTED_INFERENCE_SOURCE', retryableSameMode: false });
    },
  );
});
