import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudModelRunner } from '../../src/ai/cloudSynthesizer';
import type { OnDeviceModelRunner } from '../../src/ai/onDeviceExtractor';
import { evaluateProposalFreshness } from '../../src/domain/handoff';
import { deleteSourceConservatively } from '../../src/domain/ledger';
import { DEMO_UNSELECTED_PRIVATE_SENTINEL, SYNTHETIC_SAMPLE_SOURCES } from '../../src/domain/sampleData';
import { useRebriefController, type ControllerDependencies } from '../../src/state/useRebriefController';
import * as storage from '../../src/storage/indexedDbStore';
import { deferred, wipeTestIndexedDb } from './helpers';

vi.mock('../../src/storage/indexedDbStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/storage/indexedDbStore')>();
  return { ...actual, saveWorkspaceBundle: vi.fn(actual.saveWorkspaceBundle) };
});

/**
 * State controller tests. The cloud and on-device "runners" injected here are test doubles that
 * the test resolves by hand, so requests can be held in flight. Storage is fake-indexeddb.
 * Nothing here is model output.
 */

type CloudReply = { text: string; rawInferenceSource: string | undefined; modelName: string };

async function mountController(deps: ControllerDependencies = {}) {
  const hook = renderHook(() => useRebriefController(deps));
  await waitFor(() => expect(hook.result.current.loadingStorage).toBe(false));
  return hook;
}

function replyCiting(recordId: string): CloudReply {
  return {
    text: JSON.stringify({
      summary: 'Stand-in summary from a test double.',
      recommendedNextActions: [{ title: 'Next', detail: 'Detail.', referencedRecordIds: [recordId] }],
      openRisksAndQuestions: [],
    }),
    rawInferenceSource: 'in_cloud',
    modelName: 'test-double',
  };
}

async function loadReviewedSampleAndApprove(result: { current: ReturnType<typeof useRebriefController> }) {
  await act(async () => {
    await result.current.loadSampleProject({ includePrewrittenReview: true });
  });
  const sampleId = result.current.bundle!.workspace.id;
  const confirmed = result.current.bundle!.records.filter((r) => r.lifecycleState === 'accepted');
  // Nothing is selected until the user selects it.
  expect(result.current.currentProjectUi!.cloudDraft.selectedRecordIds).toEqual([]);
  act(() => {
    result.current.mutateCloudDraft((prev) => ({
      ...prev,
      selectedRecordIds: confirmed.map((r) => r.id),
    }));
  });
  await act(async () => {
    await result.current.approveCurrentCloudDraft();
  });
  return { sampleId, confirmed };
}

beforeEach(async () => {
  await wipeTestIndexedDb();
  localStorage.clear();
  vi.mocked(storage.saveWorkspaceBundle).mockClear();
});

// Unmount every controller, so one test's "tab" cannot hear another test's changes.
afterEach(() => {
  cleanup();
});

describe('a cloud request belongs to the project that started it', () => {
  it('saves a late reply into the origin project, not into the project that is open', async () => {
    const gate = deferred<CloudReply>();
    const cloudRunner: CloudModelRunner = { generateCloudStructuredJson: vi.fn(() => gate.promise) };
    const { result } = await mountController({ cloudRunner });
    const { sampleId, confirmed } = await loadReviewedSampleAndApprove(result);

    let sending!: Promise<void>;
    act(() => {
      sending = result.current.sendApprovedCloudRequest();
    });
    await waitFor(() => expect(cloudRunner.generateCloudStructuredJson).toHaveBeenCalledTimes(1));
    expect(result.current.currentProjectUi!.cloudDraft.dispatchStatus).toBe('pending');

    // While the request is in flight, the user opens a different project.
    await act(async () => {
      await result.current.createBlankProject('Second project', '');
    });
    const secondId = result.current.bundle!.workspace.id;
    expect(secondId).not.toBe(sampleId);

    await act(async () => {
      gate.resolve(replyCiting(confirmed[0]!.id));
      await sending;
    });

    // The open project received nothing.
    expect(result.current.bundle!.workspace.id).toBe(secondId);
    expect(result.current.bundle!.cloudProposals).toEqual([]);
    expect((await storage.loadWorkspaceBundle(secondId))!.cloudProposals).toEqual([]);

    // The origin project has the suggestion, stamped with its own ID.
    const savedOrigin = (await storage.loadWorkspaceBundle(sampleId))!;
    expect(savedOrigin.cloudProposals).toHaveLength(1);
    expect(savedOrigin.cloudProposals[0]!.workspaceId).toBe(sampleId);

    await act(async () => {
      await result.current.switchWorkspace(sampleId);
    });
    expect(result.current.bundle!.cloudProposals).toHaveLength(1);
    expect(result.current.currentProjectUi!.cloudDraft.dispatchStatus).toBe('succeeded');
    // The approval was consumed by the send.
    expect(result.current.currentProjectUi!.cloudDraft.approvedPacket).toBeNull();

    // What was handed to the runner is the approved prompt, without the unselected private marker.
    const sentPrompt = vi.mocked(cloudRunner.generateCloudStructuredJson).mock.calls[0]![0].renderedPrompt;
    expect(sentPrompt).toContain('Prioritize a desktop Chrome web app');
    expect(sentPrompt).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);
    expect(sentPrompt).not.toContain('192.168.10.44');
  });

  it('drops a late reply when its project was deleted meanwhile', async () => {
    const gate = deferred<CloudReply>();
    const cloudRunner: CloudModelRunner = { generateCloudStructuredJson: vi.fn(() => gate.promise) };
    const { result } = await mountController({ cloudRunner });
    const { sampleId, confirmed } = await loadReviewedSampleAndApprove(result);

    let sending!: Promise<void>;
    act(() => {
      sending = result.current.sendApprovedCloudRequest();
    });
    await waitFor(() => expect(cloudRunner.generateCloudStructuredJson).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.deleteCurrentProject();
    });
    expect(result.current.bundle).toBeNull();

    await act(async () => {
      gate.resolve(replyCiting(confirmed[0]!.id));
      await sending;
    });

    // The deleted project was not brought back, and no other project received the reply.
    expect(await storage.loadWorkspaceBundle(sampleId)).toBeNull();
    expect(await storage.listWorkspaces()).toEqual([]);
  });

  it('marks a reply out of date when the ledger changed while it was being generated', async () => {
    const gate = deferred<CloudReply>();
    const cloudRunner: CloudModelRunner = { generateCloudStructuredJson: vi.fn(() => gate.promise) };
    const { result } = await mountController({ cloudRunner });
    const { confirmed } = await loadReviewedSampleAndApprove(result);
    const includedTask = confirmed.find((r) => r.type === 'task')!;

    let sending!: Promise<void>;
    act(() => {
      sending = result.current.sendApprovedCloudRequest();
    });
    await waitFor(() => expect(cloudRunner.generateCloudStructuredJson).toHaveBeenCalledTimes(1));

    // The request is already out; the user now changes a task that was part of it.
    await act(async () => {
      await result.current.setTaskCompletion(includedTask.id, 'user_confirmed_complete');
    });
    await act(async () => {
      gate.resolve(replyCiting(confirmed[0]!.id));
      await sending;
    });

    const bundle = result.current.bundle!;
    expect(bundle.cloudProposals).toHaveLength(1);
    expect(bundle.cloudProposals[0]!.freshness).toBe('needs_review');
    expect(
      evaluateProposalFreshness({ proposal: bundle.cloudProposals[0]!, ...bundle }).freshness,
    ).toBe('needs_review');
    // The newer ledger state was not overwritten by the late save.
    expect(bundle.records.find((r) => r.id === includedTask.id)!.taskStatus).toBe(
      'user_confirmed_complete',
    );
    // The suggestion changed nothing in the ledger itself.
    expect(bundle.records.filter((r) => r.lifecycleState === 'accepted')).toHaveLength(confirmed.length);
  });

  it('does not send when the outgoing content was edited after approval', async () => {
    const cloudRunner: CloudModelRunner = { generateCloudStructuredJson: vi.fn() };
    const { result } = await mountController({ cloudRunner });
    await loadReviewedSampleAndApprove(result);

    act(() => {
      result.current.mutateCloudDraft((prev) => ({ ...prev, goalOverride: 'An edited outgoing goal' }));
    });
    await act(async () => {
      await result.current.sendApprovedCloudRequest();
    });

    expect(cloudRunner.generateCloudStructuredJson).not.toHaveBeenCalled();
    const draft = result.current.currentProjectUi!.cloudDraft;
    expect(draft.dispatchStatus).toBe('failed');
    expect(draft.dispatchError).toMatch(/Content changed/);
    expect(result.current.bundle!.cloudProposals).toEqual([]);
  });

  it('a ledger change clears an approval that has not been sent', async () => {
    const cloudRunner: CloudModelRunner = { generateCloudStructuredJson: vi.fn() };
    const { result } = await mountController({ cloudRunner });
    const { confirmed } = await loadReviewedSampleAndApprove(result);
    expect(result.current.currentProjectUi!.cloudDraft.approvedPacket).not.toBeNull();

    await act(async () => {
      await result.current.transitionRecord(confirmed[0]!.id, 'rejected');
    });
    const draft = result.current.currentProjectUi!.cloudDraft;
    expect(draft.approvedPacket).toBeNull();
    // The rejected item left the selection, and nothing else was selected in its place.
    expect(draft.selectedRecordIds).toEqual(confirmed.slice(1).map((r) => r.id));

    await act(async () => {
      await result.current.sendApprovedCloudRequest();
    });
    expect(cloudRunner.generateCloudStructuredJson).not.toHaveBeenCalled();
  });

  it('ignores a second send while the first is still in flight', async () => {
    const gate = deferred<CloudReply>();
    const cloudRunner: CloudModelRunner = { generateCloudStructuredJson: vi.fn(() => gate.promise) };
    const { result } = await mountController({ cloudRunner });
    const { confirmed } = await loadReviewedSampleAndApprove(result);

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.sendApprovedCloudRequest();
      second = result.current.sendApprovedCloudRequest();
    });
    await waitFor(() => expect(cloudRunner.generateCloudStructuredJson).toHaveBeenCalledTimes(1));
    await act(async () => {
      gate.resolve(replyCiting(confirmed[0]!.id));
      await Promise.all([first, second]);
    });
    expect(cloudRunner.generateCloudStructuredJson).toHaveBeenCalledTimes(1);
    expect(result.current.bundle!.cloudProposals).toHaveLength(1);
  });

  it('reports a cancelled request as cancelled and adds nothing', async () => {
    const gate = deferred<CloudReply>();
    const cloudRunner: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(({ signal }) => {
        signal?.addEventListener('abort', () => gate.reject(new DOMException('aborted', 'AbortError')));
        return gate.promise;
      }),
    };
    const { result } = await mountController({ cloudRunner });
    await loadReviewedSampleAndApprove(result);

    let sending!: Promise<void>;
    act(() => {
      sending = result.current.sendApprovedCloudRequest();
    });
    await waitFor(() => expect(cloudRunner.generateCloudStructuredJson).toHaveBeenCalledTimes(1));
    await act(async () => {
      result.current.cancelCloudSynthesis();
      await sending;
    });
    const draft = result.current.currentProjectUi!.cloudDraft;
    expect(draft.dispatchStatus).toBe('cancelled');
    expect(draft.dispatchError).toMatch(/cannot be recalled/);
    expect(result.current.bundle!.cloudProposals).toEqual([]);
  });
});

describe('on-device extraction belongs to its project and its source revision', () => {
  function runnerReturning(gate: Promise<string>): OnDeviceModelRunner {
    return {
      prepare: vi.fn(async () => undefined),
      generateSingleTurnJson: vi.fn(async () => ({ text: await gate, rawInferenceSource: 'on_device' })),
    };
  }
  const candidateFromSourceA = JSON.stringify({
    candidates: [
      {
        type: 'decision',
        statement: 'Build an Android-first native client.',
        quotation: 'We will build an Android-first native client in Kotlin before touching any desktop browser UI.',
      },
    ],
  });

  it('adds suggestions to the project that asked, as unconfirmed suggestions', async () => {
    const gate = deferred<string>();
    const onDeviceRunner = runnerReturning(gate.promise);
    const { result } = await mountController({ onDeviceRunner });
    await act(async () => {
      await result.current.loadSampleProject();
    });
    const sampleId = result.current.bundle!.workspace.id;
    const sourceA = result.current.bundle!.sources[0]!;

    let extracting!: Promise<void>;
    act(() => {
      extracting = result.current.extractSuggestions([sourceA.id]);
    });
    await waitFor(() => expect(onDeviceRunner.generateSingleTurnJson).toHaveBeenCalledTimes(1));
    expect(result.current.currentExtraction?.currentSourceId).toBe(sourceA.id);

    // The raw source text is what the on-device runner was given.
    const given = vi.mocked(onDeviceRunner.generateSingleTurnJson).mock.calls[0]![0];
    expect(given.prompt).toContain(SYNTHETIC_SAMPLE_SOURCES.sourceA.content);

    await act(async () => {
      await result.current.createBlankProject('Other project', '');
    });
    const otherId = result.current.bundle!.workspace.id;
    await act(async () => {
      gate.resolve(candidateFromSourceA);
      await extracting;
    });

    expect(result.current.bundle!.workspace.id).toBe(otherId);
    expect(result.current.bundle!.records).toEqual([]);
    const saved = (await storage.loadWorkspaceBundle(sampleId))!;
    expect(saved.records).toHaveLength(1);
    expect(saved.records[0]!.lifecycleState).toBe('proposed');
    expect(saved.records[0]!.origin).toBe('on_device_ai');
    expect(saved.records[0]!.quotationVerification.status).toBe('exact_unique');
  });

  it('discards results when the source was replaced while the model was working', async () => {
    const gate = deferred<string>();
    const onDeviceRunner = runnerReturning(gate.promise);
    const { result } = await mountController({ onDeviceRunner });
    await act(async () => {
      await result.current.loadSampleProject();
    });
    const sourceA = result.current.bundle!.sources[0]!;

    let extracting!: Promise<void>;
    act(() => {
      extracting = result.current.extractSuggestions([sourceA.id]);
    });
    await waitFor(() => expect(onDeviceRunner.generateSingleTurnJson).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.replaceSource({
        sourceId: sourceA.id,
        title: sourceA.title,
        author: null,
        recordedDate: null,
        fileName: null,
        content: 'Completely rewritten kickoff notes.',
        changeSummary: null,
      });
    });
    await act(async () => {
      gate.resolve(candidateFromSourceA);
      await extracting;
    });

    expect(result.current.bundle!.records).toEqual([]);
    expect(result.current.notice?.message).toMatch(/replaced or deleted/);
    expect(result.current.currentExtraction).toBeNull();
  });

  it('reports an unavailable model plainly and falls back to nothing', async () => {
    // No runner injected and no Prompt API in this environment: the real guard runs.
    const fetchSpy = vi.fn(async () => {
      throw new Error('the network must not be used');
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { result } = await mountController();
    await act(async () => {
      await result.current.loadSampleProject();
    });
    await act(async () => {
      await result.current.extractSuggestions([result.current.bundle!.sources[0]!.id]);
    });

    expect(result.current.notice?.kind).toBe('error');
    expect(result.current.notice?.message).toMatch(/no built-in on-device model/);
    expect(result.current.bundle!.records).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    // Manual review still works.
    await act(async () => {
      await result.current.createManualItem({
        type: 'decision',
        statement: 'Android first.',
        rationale: null,
        sourceId: result.current.bundle!.sources[0]!.id,
        quotation: 'We will build an Android-first native client in Kotlin before touching any desktop browser UI.',
        taskStatus: 'open',
        confirmImmediately: true,
      });
    });
    expect(result.current.bundle!.records).toHaveLength(1);
    expect((await result.current.createSnapshot()).activeDecisions).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});

describe('saving', () => {
  it('reports "saved" only after storage accepted the write, and keeps state on failure', async () => {
    const { result } = await mountController();
    await act(async () => {
      await result.current.createBlankProject('Notes project', '');
    });
    expect(result.current.saveState).toBe('saved');
    const before = result.current.bundle!;

    vi.mocked(storage.saveWorkspaceBundle).mockRejectedValueOnce(
      new storage.StorageFailureError('Quota exceeded.'),
    );
    let importError: unknown = null;
    await act(async () => {
      await result.current
        .importSource({
          title: 'My notes',
          author: null,
          recordedDate: null,
          origin: 'paste',
          fileName: null,
          content: 'Some notes that fail to save.',
        })
        .catch((err: unknown) => {
          importError = err;
        });
    });

    // The caller is told, so a dialog can keep the typed text on screen.
    expect(importError).toBeInstanceOf(storage.StorageFailureError);
    expect(result.current.saveState).toBe('error');
    expect(result.current.storageError).toMatch(/not saved/);
    expect(result.current.bundle).toBe(before);
    expect((await storage.loadWorkspaceBundle(before.workspace.id))!.sources).toEqual([]);

    // Trying again works and clears the error.
    await act(async () => {
      await result.current.importSource({
        title: 'My notes',
        author: null,
        recordedDate: null,
        origin: 'paste',
        fileName: null,
        content: 'Some notes that save fine.',
      });
    });
    expect(result.current.saveState).toBe('saved');
    expect(result.current.storageError).toBeNull();
    expect(result.current.bundle!.sources).toHaveLength(1);
  });

  it('applies rapid consecutive changes in order without losing any', async () => {
    const { result } = await mountController();
    await act(async () => {
      await result.current.loadSampleProject({ includePrewrittenReview: true });
    });
    const tasks = result.current.bundle!.records.filter((r) => r.type === 'task');
    expect(tasks).toHaveLength(2);

    // Both calls start from the same render; neither may overwrite the other.
    await act(async () => {
      await Promise.all([
        result.current.setTaskCompletion(tasks[0]!.id, 'user_confirmed_complete'),
        result.current.setTaskCompletion(tasks[1]!.id, 'reported_complete'),
      ]);
    });
    const saved = (await storage.loadWorkspaceBundle(result.current.bundle!.workspace.id))!;
    expect(saved.records.find((r) => r.id === tasks[0]!.id)!.taskStatus).toBe('user_confirmed_complete');
    expect(saved.records.find((r) => r.id === tasks[1]!.id)!.taskStatus).toBe('reported_complete');
  });

  it('reopens the last project after a reload, on Review', async () => {
    const first = await mountController();
    await act(async () => {
      await first.result.current.loadSampleProject({ includePrewrittenReview: true });
    });
    const id = first.result.current.bundle!.workspace.id;
    first.unmount();
    await storage.resetDbConnectionForTests();

    const second = await mountController();
    expect(second.result.current.bundle!.workspace.id).toBe(id);
    expect(second.result.current.activeScreen).toBe('review');
    expect(second.result.current.bundle!.records.length).toBeGreaterThan(0);
  });

  it('the pre-written sample review can only be loaded into an untouched sample project', async () => {
    const { result } = await mountController();
    await act(async () => {
      await result.current.loadSampleProject();
    });
    expect(result.current.bundle!.records).toEqual([]);
    expect(result.current.canLoadPrewrittenSampleReview).toBe(true);
    await act(async () => {
      await result.current.loadPrewrittenSampleReview();
    });
    expect(result.current.bundle!.records.every((r) => r.origin === 'sample')).toBe(true);
    expect(result.current.canLoadPrewrittenSampleReview).toBe(false);
    await expect(result.current.loadPrewrittenSampleReview()).rejects.toThrow(/untouched sample/);
  });
});

describe('the same project open in two tabs', () => {
  /** Stands in for another tab: changes the stored project behind this controller's back. */
  async function deleteSourceDInAnotherTab(projectId: string) {
    const stored = (await storage.loadWorkspaceBundle(projectId))!;
    const changed = deleteSourceConservatively({ state: stored, sourceId: stored.sources[3]!.id });
    await storage.saveWorkspaceBundle(
      {
        ...changed,
        workspace: {
          ...changed.workspace,
          updatedAt: new Date(Date.parse(stored.workspace.updatedAt) + 5).toISOString(),
        },
      },
      { expectedStoredUpdatedAt: stored.workspace.updatedAt },
    );
  }

  it('refuses a change made on an outdated copy, shows the stored version and says why', async () => {
    const { result } = await mountController();
    await act(async () => {
      await result.current.loadSampleProject({ includePrewrittenReview: true });
    });
    const projectId = result.current.bundle!.workspace.id;
    const originalName = result.current.bundle!.workspace.name;

    await deleteSourceDInAnotherTab(projectId);
    // This tab has not heard about it and still shows source D as active.
    expect(result.current.bundle!.sources[3]!.status).toBe('active');

    let failure: unknown;
    await act(async () => {
      failure = await result.current.renameCurrentProject('Renamed from a stale tab').catch((e: unknown) => e);
    });
    expect(failure).toBeInstanceOf(storage.StorageConflictError);

    // Nothing from the stale copy was written: the other tab's work stands.
    const persisted = (await storage.loadWorkspaceBundle(projectId))!;
    expect(persisted.workspace.name).toBe(originalName);
    expect(persisted.sources[3]!.status).toBe('deleted');
    expect(persisted.records.filter((r) => r.staleReason === 'source_deleted')).toHaveLength(2);

    // This tab now shows the stored version and explains what happened.
    expect(result.current.bundle!.sources[3]!.status).toBe('deleted');
    expect(result.current.bundle!.workspace.name).toBe(originalName);
    expect(result.current.saveState).toBe('error');
    expect(result.current.storageError).toMatch(/changed in another tab/);

    // The next change starts from the fresh copy and goes through, keeping the other tab's work.
    await act(async () => {
      await result.current.renameCurrentProject('Renamed after reload');
    });
    const after = (await storage.loadWorkspaceBundle(projectId))!;
    expect(after.workspace.name).toBe('Renamed after reload');
    expect(after.sources[3]!.status).toBe('deleted');
    expect(result.current.saveState).toBe('saved');
  });

  it('a second tab picks up a change made in the first', async () => {
    const tabA = await mountController();
    await act(async () => {
      await tabA.result.current.loadSampleProject({ includePrewrittenReview: true });
    });
    const projectId = tabA.result.current.bundle!.workspace.id;
    const tabB = await mountController();
    await waitFor(() => expect(tabB.result.current.bundle?.workspace.id).toBe(projectId));

    await act(async () => {
      await tabA.result.current.deleteSource(tabA.result.current.bundle!.sources[3]!.id);
    });

    await waitFor(() => expect(tabB.result.current.bundle!.sources[3]!.status).toBe('deleted'));
    expect(
      tabB.result.current.bundle!.records.filter((r) => r.staleReason === 'source_deleted'),
    ).toHaveLength(2);

    // A change in tab B now builds on tab A's, instead of undoing it.
    await act(async () => {
      await tabB.result.current.renameCurrentProject('Renamed in tab B');
    });
    const stored = (await storage.loadWorkspaceBundle(projectId))!;
    expect(stored.workspace.name).toBe('Renamed in tab B');
    expect(stored.sources[3]!.status).toBe('deleted');
    await waitFor(() => expect(tabA.result.current.bundle!.workspace.name).toBe('Renamed in tab B'));
  });
});
