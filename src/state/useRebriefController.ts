import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
  deleteSourceConservatively,
  editRecordWithoutConfirming,
  linkSuggestedConflict,
  replaceSourceWithNewRevision,
  restoreRejectedRecord,
  setTaskCompletionByUser,
  supersedePriorRecord,
  transitionRecordLifecycle,
  unlinkSuggestedConflict,
  updateWorkspaceMetadata,
  type WorkspaceStateBundle,
} from '../domain/ledger';
import {
  buildOutgoingPacketDraft,
  createApprovalPacket,
  DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
  verifyApprovalPacketWorkspaceEligibility,
} from '../domain/approvalPacket';
import { computeMaterialStateFingerprint, isRecordBackingEligible } from '../domain/freshness';
import { createHandoffSnapshot } from '../domain/handoff';
import {
  buildPrewrittenSampleReview,
  canLoadPrewrittenSampleReview,
  createSyntheticSampleWorkspaceBundle,
} from '../domain/sampleData';
import { INPUT_BUDGET } from '../domain/limits';
import { createStableId } from '../domain/crypto';
import type {
  ApprovalPacket,
  EvidenceRecord,
  EvidenceRecordType,
  HandoffSnapshot,
  OutgoingPacketDraft,
  OutgoingPacketItem,
  TaskCompletionState,
  Workspace,
} from '../domain/types';
import {
  clearQuarantinedLegacyProposals,
  deleteWorkspaceCompletely,
  listCapabilityObservations,
  listQuarantinedLegacyProposals,
  listWorkspaces,
  loadWorkspaceBundle,
  recordCapabilityObservation,
  saveWorkspaceBundle,
  StorageConflictError,
  type CapabilityObservationLog,
} from '../storage/indexedDbStore';
import {
  inspectBrowserAndModelCapabilities,
  type BrowserLocalAiEnvironmentReport,
} from '../ai/firebaseRuntime';
import {
  extractCandidatesOnDevice,
  prepareLocalOnDeviceModel,
  type OnDeviceModelRunner,
} from '../ai/onDeviceExtractor';
import {
  synthesizeContinuationFromApprovedPacket,
  type CloudModelRunner,
} from '../ai/cloudSynthesizer';
import { ClassifiedAiError } from '../ai/errorHandling';

export type PrimaryScreen = 'review' | 'sources' | 'handoff' | 'settings';
export type ReviewTabFilter = 'needs_review' | 'current' | 'history';
export type SettingsTab = 'device' | 'cloud' | 'data' | 'diagnostics';
export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export type CloudItemFieldOverride = Partial<
  Pick<OutgoingPacketItem, 'statement' | 'rationale' | 'sourceTitle' | 'quotation'>
>;

export interface ProjectCloudDraftState {
  readonly selectedRecordIds: readonly string[];
  readonly includeSourceTitles: boolean;
  readonly includeQuotations: boolean;
  readonly customInstructions: string;
  /** null means "use the project goal as it is"; a string is the user's edited outgoing goal. */
  readonly goalOverride: string | null;
  readonly itemOverrides: Readonly<Record<string, CloudItemFieldOverride>>;
  readonly approvedPacket: ApprovalPacket | null;
  readonly dispatchStatus: 'idle' | 'pending' | 'succeeded' | 'failed' | 'cancelled';
  readonly dispatchError: string | null;
  readonly lastCompletedProposalId: string | null;
}

export interface ProjectUiState {
  readonly reviewTab: ReviewTabFilter;
  readonly selectedRecordId: string | null;
  readonly selectedSourceId: string | null;
  readonly selectedSnapshotId: string | null;
  readonly comparison: {
    readonly leftRecordId: string;
    readonly rightRecordId: string | null;
  } | null;
  readonly cloudDraft: ProjectCloudDraftState;
}

export interface ExtractionProgress {
  readonly requestId: string;
  readonly sourceIds: readonly string[];
  readonly currentIndex: number;
  readonly currentSourceId: string;
  readonly chunkLabel: string;
}

export interface NoticeState {
  readonly kind: 'info' | 'success' | 'warning' | 'error';
  readonly message: string;
}

/** Optional runners for tests. The shipped app passes nothing and uses Firebase AI Logic. */
export interface ControllerDependencies {
  readonly onDeviceRunner?: OnDeviceModelRunner;
  readonly cloudRunner?: CloudModelRunner;
}

const REVIEWER_NAME_KEY = 'rebrief.reviewerName';
const CHUNK_LIMIT_KEY = 'rebrief.chunkCharLimit';
const DEFAULT_REVIEWER_NAME = 'Project owner';

function readStoredPreference(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStoredPreference(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Preferences are a convenience; failing to store one never blocks work.
  }
}

function createInitialCloudDraftState(): ProjectCloudDraftState {
  return {
    selectedRecordIds: [],
    includeSourceTitles: true,
    includeQuotations: true,
    customInstructions: DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
    goalOverride: null,
    itemOverrides: {},
    approvedPacket: null,
    dispatchStatus: 'idle',
    dispatchError: null,
    lastCompletedProposalId: null,
  };
}

function isQueued(r: EvidenceRecord): boolean {
  return r.lifecycleState === 'needs_review' || r.lifecycleState === 'proposed';
}

function createInitialProjectUiState(bundle: WorkspaceStateBundle): ProjectUiState {
  const firstQueued =
    bundle.records.find((r) => r.lifecycleState === 'needs_review') ??
    bundle.records.find((r) => r.lifecycleState === 'proposed');
  const firstCurrent = bundle.records.find(
    (r) => r.lifecycleState === 'accepted' || r.lifecycleState === 'unresolved',
  );
  return {
    reviewTab: firstQueued || !firstCurrent ? 'needs_review' : 'current',
    selectedRecordId: (firstQueued ?? firstCurrent ?? bundle.records[0])?.id ?? null,
    selectedSourceId:
      bundle.sources.find((s) => s.status === 'active')?.id ?? bundle.sources[0]?.id ?? null,
    selectedSnapshotId: null,
    comparison: null,
    cloudDraft: createInitialCloudDraftState(),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Channel on which tabs of this app tell each other that a project was saved or deleted. */
const PROJECT_CHANGE_CHANNEL = 'rebrief-project-changes';

/**
 * The stamp written with each save. It always moves forward, even for two saves within the same
 * millisecond, because a save is only accepted if the stored stamp is the one it started from.
 */
function nextStoredStamp(previousIso: string): string {
  const now = Date.now();
  const previous = Date.parse(previousIso);
  return new Date(Number.isFinite(previous) && previous >= now ? previous + 1 : now).toISOString();
}

export function useRebriefController(deps: ControllerDependencies = {}) {
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [bundle, setBundle] = useState<WorkspaceStateBundle | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [notice, setNotice] = useState<NoticeState | null>(null);

  const [activeScreen, setActiveScreen] = useState<PrimaryScreen>('sources');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('device');

  const [actorLabel, setActorLabelState] = useState<string>(
    () => readStoredPreference(REVIEWER_NAME_KEY)?.trim() || DEFAULT_REVIEWER_NAME,
  );
  const [chunkCharLimit, setChunkCharLimitState] = useState<number>(() => {
    const stored = Number(readStoredPreference(CHUNK_LIMIT_KEY));
    return Number.isFinite(stored) &&
      stored >= INPUT_BUDGET.MIN_ON_DEVICE_CHUNK_CHARS &&
      stored <= INPUT_BUDGET.MAX_ON_DEVICE_CHUNK_CHARS
      ? stored
      : INPUT_BUDGET.DEFAULT_ON_DEVICE_CHUNK_CHARS;
  });
  const actorLabelRef = useRef(actorLabel);
  actorLabelRef.current = actorLabel;
  const chunkCharLimitRef = useRef(chunkCharLimit);
  chunkCharLimitRef.current = chunkCharLimit;

  // Selection, comparison and cloud-approval state are kept per project, so switching projects
  // can never carry a selection or an approval from one project into another.
  const [projectUiById, setProjectUiById] = useState<Record<string, ProjectUiState>>({});
  const projectUiRef = useRef<Record<string, ProjectUiState>>({});
  projectUiRef.current = projectUiById;

  // The latest successfully saved state of each project that was touched in this session.
  // Every change is computed from this, never from a React closure that may be out of date.
  const latestBundlesRef = useRef<Map<string, WorkspaceStateBundle>>(new Map());
  const commitQueuesRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const activeWorkspaceIdRef = useRef<string | null>(null);

  const [envReport, setEnvReport] = useState<BrowserLocalAiEnvironmentReport | null>(null);
  const [preparingLocalModel, setPreparingLocalModel] = useState(false);
  const [prepareProgress, setPrepareProgress] = useState<number | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [observations, setObservations] = useState<CapabilityObservationLog[]>([]);
  const [quarantinedCount, setQuarantinedCount] = useState(0);

  const [extractionsByWorkspace, setExtractionsByWorkspace] = useState<
    Record<string, ExtractionProgress>
  >({});
  const extractAbortByWorkspaceRef = useRef<Map<string, AbortController>>(new Map());
  const cloudAbortByWorkspaceRef = useRef<Map<string, AbortController>>(new Map());

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const projectChannelRef = useRef<BroadcastChannel | null>(null);
  /** Tells other tabs of this app that a project was saved or deleted. */
  const announceProjectChange = useCallback((workspaceId: string) => {
    try {
      projectChannelRef.current?.postMessage({ workspaceId });
    } catch {
      // The channel is closed. Other tabs still cannot overwrite this save; see commit().
    }
  }, []);

  const updateProjectUi = useCallback(
    (workspaceId: string, updater: (prev: ProjectUiState) => ProjectUiState) => {
      setProjectUiById((prevMap) => {
        const existing = prevMap[workspaceId];
        if (!existing) return prevMap;
        return { ...prevMap, [workspaceId]: updater(existing) };
      });
    },
    [],
  );

  const ensureProjectUi = useCallback((loaded: WorkspaceStateBundle) => {
    setProjectUiById((prevMap) =>
      prevMap[loaded.workspace.id]
        ? prevMap
        : { ...prevMap, [loaded.workspace.id]: createInitialProjectUiState(loaded) },
    );
  }, []);

  /** Clears an approval that has not been sent. Called after every material ledger change. */
  const invalidateUnsentApproval = useCallback(
    (workspaceId: string, removeSelectedIds: readonly string[] = []) => {
      updateProjectUi(workspaceId, (prev) => ({
        ...prev,
        cloudDraft: {
          ...prev.cloudDraft,
          selectedRecordIds:
            removeSelectedIds.length > 0
              ? prev.cloudDraft.selectedRecordIds.filter((id) => !removeSelectedIds.includes(id))
              : prev.cloudDraft.selectedRecordIds,
          approvedPacket: null,
        },
      }));
    },
    [updateProjectUi],
  );

  const refreshDiagnosticsAndEnv = useCallback(async () => {
    const [cap, obs, quarantined] = await Promise.all([
      inspectBrowserAndModelCapabilities(),
      listCapabilityObservations(),
      listQuarantinedLegacyProposals(),
    ]);
    if (!mountedRef.current) return;
    setEnvReport(cap);
    setObservations(obs);
    setQuarantinedCount(quarantined.length);
  }, []);

  const activate = useCallback(
    (loaded: WorkspaceStateBundle | null) => {
      if (!loaded) {
        activeWorkspaceIdRef.current = null;
        setBundle(null);
        return;
      }
      latestBundlesRef.current.set(loaded.workspace.id, loaded);
      activeWorkspaceIdRef.current = loaded.workspace.id;
      setBundle(loaded);
      ensureProjectUi(loaded);
    },
    [ensureProjectUi],
  );

  /**
   * The single write path for a project.
   *
   * Changes to one project run one at a time. Each starts from the latest saved state, applies
   * a pure domain function, and persists the result. The interface is only told "saved" after
   * IndexedDB accepted the write; on failure nothing in memory changes and the error is thrown
   * to the caller, so a dialog can keep the user's unsaved input on screen.
   */
  const commit = useCallback(
    (
      workspaceId: string,
      mutate: (base: WorkspaceStateBundle) => WorkspaceStateBundle | Promise<WorkspaceStateBundle>,
    ): Promise<WorkspaceStateBundle> => {
      const previous = commitQueuesRef.current.get(workspaceId) ?? Promise.resolve();
      const run = previous
        .catch(() => undefined)
        .then(async () => {
          const base =
            latestBundlesRef.current.get(workspaceId) ?? (await loadWorkspaceBundle(workspaceId));
          if (!base) {
            throw new Error('This project no longer exists.');
          }
          const mutated = await mutate(base);
          if (mutated === base) {
            return base;
          }
          const next: WorkspaceStateBundle = {
            ...mutated,
            workspace: {
              ...mutated.workspace,
              updatedAt: nextStoredStamp(base.workspace.updatedAt),
            },
          };
          setSaveState('saving');
          try {
            // The save is accepted only if storage still holds the copy this change started
            // from. Another tab may have saved or deleted the project since.
            await saveWorkspaceBundle(next, {
              expectedStoredUpdatedAt: base.workspace.updatedAt,
            });
          } catch (err) {
            if (err instanceof StorageConflictError) {
              await adoptStoredProjectRef.current(workspaceId).catch(() => null);
              setSaveState('error');
              setStorageError(
                'This project was changed in another tab or window. The latest version is shown now, and your last change was not applied. Check it and try again.',
              );
              throw err;
            }
            setSaveState('error');
            setStorageError(
              `Your last change was not saved. ${errorMessage(err)} Nothing was lost on screen; try again.`,
            );
            throw err;
          }
          announceProjectChange(workspaceId);
          latestBundlesRef.current.set(workspaceId, next);
          if (activeWorkspaceIdRef.current === workspaceId) {
            setBundle(next);
          }
          setWorkspaces((prev) => {
            const others = prev.filter((w) => w.id !== workspaceId);
            return [next.workspace, ...others];
          });
          setStorageError(null);
          setSaveState('saved');
          return next;
        });
      commitQueuesRef.current.set(workspaceId, run);
      return run;
    },
    [announceProjectChange],
  );

  /**
   * Replaces this tab's copy of a project with what is stored. Used when another tab saved or
   * deleted the project. Returns the stored project, or null if it no longer exists.
   */
  const adoptStoredProject = useCallback(
    async (workspaceId: string): Promise<WorkspaceStateBundle | null> => {
      const [fresh, list] = await Promise.all([loadWorkspaceBundle(workspaceId), listWorkspaces()]);
      if (!mountedRef.current) return fresh;
      setWorkspaces(list);

      if (!fresh) {
        // Deleted elsewhere: stop work in flight for it and move to another project, if any.
        extractAbortByWorkspaceRef.current.get(workspaceId)?.abort();
        cloudAbortByWorkspaceRef.current.get(workspaceId)?.abort();
        latestBundlesRef.current.delete(workspaceId);
        setProjectUiById((prev) => {
          if (!(workspaceId in prev)) return prev;
          const copy = { ...prev };
          delete copy[workspaceId];
          return copy;
        });
        if (activeWorkspaceIdRef.current === workspaceId) {
          const nextId = list.find((w) => w.id !== workspaceId)?.id;
          const next = nextId ? await loadWorkspaceBundle(nextId) : null;
          if (!mountedRef.current) return null;
          activate(next);
          setActiveScreen((screen) =>
            screen === 'settings' ? screen : next && next.sources.length > 0 ? 'review' : 'sources',
          );
          setNotice({ kind: 'warning', message: 'This project was deleted in another tab.' });
        }
        return null;
      }

      const known = latestBundlesRef.current.get(workspaceId);
      if (known && known.workspace.updatedAt === fresh.workspace.updatedAt) {
        return fresh;
      }
      latestBundlesRef.current.set(workspaceId, fresh);
      if (activeWorkspaceIdRef.current === workspaceId) {
        setBundle(fresh);
      }
      return fresh;
    },
    [activate],
  );
  const adoptStoredProjectRef = useRef(adoptStoredProject);
  adoptStoredProjectRef.current = adoptStoredProject;

  // Other tabs announce their saves. Each announcement is handled after any change this tab is
  // still saving for the same project, so the two never interleave.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(PROJECT_CHANGE_CHANNEL);
    projectChannelRef.current = channel;
    channel.onmessage = (event: MessageEvent) => {
      const workspaceId = (event.data as { workspaceId?: unknown } | null)?.workspaceId;
      if (typeof workspaceId !== 'string') return;
      const previous = commitQueuesRef.current.get(workspaceId) ?? Promise.resolve();
      const run = previous
        .catch(() => undefined)
        .then(() => adoptStoredProjectRef.current(workspaceId))
        .catch(() => null);
      commitQueuesRef.current.set(workspaceId, run);
    };
    return () => {
      channel.close();
      projectChannelRef.current = null;
    };
  }, []);

  const requireActiveWorkspaceId = useCallback((): string => {
    const id = activeWorkspaceIdRef.current;
    if (!id) {
      throw new Error('Open or create a project first.');
    }
    return id;
  }, []);

  // Initial load
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const existing = await listWorkspaces();
        if (cancelled) return;
        setWorkspaces(existing);
        if (existing[0]) {
          const loaded = await loadWorkspaceBundle(existing[0].id);
          if (!cancelled && loaded) {
            activate(loaded);
            // Returning to a project lands on Review; an empty project lands on Sources.
            setActiveScreen(loaded.sources.length === 0 ? 'sources' : 'review');
          }
        }
      } catch (err) {
        if (!cancelled) {
          setStorageError(`Local storage could not be opened. ${errorMessage(err)}`);
        }
      } finally {
        if (!cancelled) {
          setLoadingStorage(false);
        }
      }
      void refreshDiagnosticsAndEnv();
    })();

    const handleConnectivityChange = () => {
      void refreshDiagnosticsAndEnv();
    };
    window.addEventListener('online', handleConnectivityChange);
    window.addEventListener('offline', handleConnectivityChange);
    return () => {
      cancelled = true;
      window.removeEventListener('online', handleConnectivityChange);
      window.removeEventListener('offline', handleConnectivityChange);
    };
  }, [activate, refreshDiagnosticsAndEnv]);

  const currentProjectUi: ProjectUiState | null = useMemo(() => {
    if (!bundle) return null;
    return projectUiById[bundle.workspace.id] ?? createInitialProjectUiState(bundle);
  }, [bundle, projectUiById]);

  const sourcesById = useMemo(
    () => new Map((bundle?.sources ?? []).map((s) => [s.id, s])),
    [bundle?.sources],
  );
  const revisionsById = useMemo(
    () => new Map((bundle?.revisions ?? []).map((r) => [r.id, r])),
    [bundle?.revisions],
  );

  const latestOnDeviceRun = useMemo(
    () =>
      observations.find(
        (o) =>
          o.ok &&
          o.observedInferenceSource === 'ON_DEVICE' &&
          (o.action === 'extract_source_on_device' || o.action === 'test_on_device'),
      ) ?? null,
    [observations],
  );
  const latestCloudRun = useMemo(
    () =>
      observations.find(
        (o) =>
          o.ok &&
          o.observedInferenceSource === 'IN_CLOUD' &&
          (o.action === 'synthesize_cloud_continuation' || o.action === 'test_in_cloud'),
      ) ?? null,
    [observations],
  );

  const setActorLabel = useCallback((next: string) => {
    setActorLabelState(next);
    writeStoredPreference(REVIEWER_NAME_KEY, next);
  }, []);

  const setChunkCharLimit = useCallback((next: number) => {
    setChunkCharLimitState(next);
    writeStoredPreference(CHUNK_LIMIT_KEY, String(next));
  }, []);

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  const adoptNewWorkspace = useCallback(
    async (fresh: WorkspaceStateBundle): Promise<WorkspaceStateBundle> => {
      setSaveState('saving');
      try {
        await saveWorkspaceBundle(fresh);
      } catch (err) {
        setSaveState('error');
        setStorageError(`The project could not be created. ${errorMessage(err)}`);
        throw err;
      }
      setWorkspaces((prev) => [fresh.workspace, ...prev.filter((w) => w.id !== fresh.workspace.id)]);
      setProjectUiById((prev) => ({
        ...prev,
        [fresh.workspace.id]: createInitialProjectUiState(fresh),
      }));
      activate(fresh);
      setStorageError(null);
      setSaveState('saved');
      announceProjectChange(fresh.workspace.id);
      return fresh;
    },
    [activate, announceProjectChange],
  );

  const createBlankProject = useCallback(
    async (nameInput?: string, goalInput?: string): Promise<WorkspaceStateBundle> => {
      const ws = createWorkspace({
        name: nameInput?.trim() || 'Untitled project',
        goal: goalInput?.trim() || '',
        isSampleWorkspace: false,
      });
      const fresh = await adoptNewWorkspace({
        workspace: ws,
        sources: [],
        revisions: [],
        records: [],
        snapshots: [],
        cloudProposals: [],
      });
      setActiveScreen('sources');
      return fresh;
    },
    [adoptNewWorkspace],
  );

  const loadSampleProject = useCallback(
    async (options?: { includePrewrittenReview?: boolean }) => {
      const includeReview = Boolean(options?.includePrewrittenReview);
      const sampleBundle = await createSyntheticSampleWorkspaceBundle({
        includePrewrittenReview: includeReview,
      });
      await adoptNewWorkspace(sampleBundle);
      setActiveScreen(includeReview ? 'review' : 'sources');
      setNotice({
        kind: 'info',
        message: includeReview
          ? 'Sample project loaded with a pre-written review. These items were written by hand, not by a model.'
          : 'Sample project loaded: four fictional notes. Nothing has been reviewed yet.',
      });
    },
    [adoptNewWorkspace],
  );

  const loadPrewrittenSampleReview = useCallback(async () => {
    const wsId = requireActiveWorkspaceId();
    const next = await commit(wsId, (base) => {
      if (!canLoadPrewrittenSampleReview(base)) {
        throw new Error(
          'The pre-written review can only be loaded into an untouched sample project.',
        );
      }
      return { ...base, records: buildPrewrittenSampleReview(base) };
    });
    setProjectUiById((prev) => ({ ...prev, [wsId]: createInitialProjectUiState(next) }));
    setActiveScreen('review');
    setNotice({
      kind: 'info',
      message: 'Loaded the pre-written sample review. These items were written by hand, not by a model.',
    });
  }, [commit, requireActiveWorkspaceId]);

  const switchWorkspace = useCallback(
    async (workspaceId: string) => {
      if (!workspaceId || workspaceId === activeWorkspaceIdRef.current) return;
      const loaded =
        latestBundlesRef.current.get(workspaceId) ?? (await loadWorkspaceBundle(workspaceId));
      if (!loaded) return;
      activate(loaded);
      setNotice(null);
      setActiveScreen((screen) =>
        screen === 'settings' ? screen : loaded.sources.length === 0 ? 'sources' : 'review',
      );
    },
    [activate],
  );

  const renameCurrentProject = useCallback(
    async (nextName: string) => {
      const trimmed = nextName.trim();
      if (!trimmed) return;
      await commit(requireActiveWorkspaceId(), (base) => ({
        ...base,
        workspace: updateWorkspaceMetadata({ workspace: base.workspace, name: trimmed }),
      }));
    },
    [commit, requireActiveWorkspaceId],
  );

  const updateProjectGoal = useCallback(
    async (nextGoal: string) => {
      const wsId = requireActiveWorkspaceId();
      await commit(wsId, (base) =>
        base.workspace.goal.trim() === nextGoal.trim()
          ? base
          : {
              ...base,
              workspace: updateWorkspaceMetadata({ workspace: base.workspace, goal: nextGoal }),
            },
      );
      invalidateUnsentApproval(wsId);
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId],
  );

  const deleteCurrentProject = useCallback(async () => {
    const deletedId = activeWorkspaceIdRef.current;
    if (!deletedId) return;
    // Work in flight for this project is cancelled, and its late results are discarded because
    // the project no longer exists when they try to save.
    extractAbortByWorkspaceRef.current.get(deletedId)?.abort();
    cloudAbortByWorkspaceRef.current.get(deletedId)?.abort();
    await (commitQueuesRef.current.get(deletedId) ?? Promise.resolve()).catch(() => undefined);
    latestBundlesRef.current.delete(deletedId);
    commitQueuesRef.current.delete(deletedId);

    await deleteWorkspaceCompletely(deletedId);
    announceProjectChange(deletedId);

    setProjectUiById((prev) => {
      const copy = { ...prev };
      delete copy[deletedId];
      return copy;
    });

    const remaining = await listWorkspaces();
    setWorkspaces(remaining);
    if (remaining[0]) {
      const nextLoaded = await loadWorkspaceBundle(remaining[0].id);
      if (nextLoaded) {
        activate(nextLoaded);
        setActiveScreen(nextLoaded.sources.length === 0 ? 'sources' : 'review');
        setNotice({ kind: 'info', message: 'Project deleted from this browser.' });
        return;
      }
    }
    activate(null);
    setActiveScreen('sources');
    setNotice({ kind: 'info', message: 'Project deleted from this browser.' });
  }, [activate, announceProjectChange]);

  // ---------------------------------------------------------------------------
  // Sources
  // ---------------------------------------------------------------------------

  const importSource = useCallback(
    async (params: {
      title: string;
      author: string | null;
      recordedDate: string | null;
      origin: 'paste' | 'file';
      fileName: string | null;
      content: string;
    }) => {
      let wsId = activeWorkspaceIdRef.current;
      if (!wsId) {
        const created = await createBlankProject('My project', '');
        wsId = created.workspace.id;
      }
      let addedSourceId = '';
      let addedTitle = '';
      await commit(wsId, async (base) => {
        const added = await addSourceWithInitialRevision({
          workspace: base.workspace,
          existingSources: base.sources,
          ...params,
        });
        addedSourceId = added.source.id;
        addedTitle = added.source.title;
        return {
          ...base,
          sources: [...base.sources, added.source],
          revisions: [...base.revisions, added.revision],
        };
      });
      updateProjectUi(wsId, (prev) => ({ ...prev, selectedSourceId: addedSourceId }));
      setActiveScreen('sources');
      setNotice({ kind: 'success', message: `Added "${addedTitle}".` });
    },
    [commit, createBlankProject, updateProjectUi],
  );

  const replaceSource = useCallback(
    async (params: {
      sourceId: string;
      title: string;
      author: string | null;
      recordedDate: string | null;
      fileName: string | null;
      content: string;
      changeSummary: string | null;
    }) => {
      const wsId = requireActiveWorkspaceId();
      let invalidated: string[] = [];
      let revisionNumber = 0;
      await commit(wsId, async (base) => {
        const replaced = await replaceSourceWithNewRevision({ state: base, ...params });
        invalidated = replaced.invalidatedRecordIds;
        revisionNumber = replaced.newRevision.revisionNumber;
        return replaced.nextState;
      });

      updateProjectUi(wsId, (prev) => ({
        ...prev,
        selectedSourceId: params.sourceId,
        reviewTab: invalidated.length > 0 ? 'needs_review' : prev.reviewTab,
        selectedRecordId: invalidated[0] ?? prev.selectedRecordId,
        comparison: null,
      }));
      invalidateUnsentApproval(wsId, invalidated);
      if (invalidated.length > 0) {
        setActiveScreen('review');
      }
      setNotice({
        kind: invalidated.length > 0 ? 'warning' : 'success',
        message:
          invalidated.length > 0
            ? `Saved revision ${revisionNumber}. ${invalidated.length} item${invalidated.length === 1 ? ' that cites' : 's that cite'} this source now ${invalidated.length === 1 ? 'needs' : 'need'} review.`
            : `Saved revision ${revisionNumber}.`,
      });
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId, updateProjectUi],
  );

  const deleteSource = useCallback(
    async (sourceId: string) => {
      const wsId = requireActiveWorkspaceId();
      let affected: string[] = [];
      const next = await commit(wsId, (base) => {
        const after = deleteSourceConservatively({ state: base, sourceId });
        affected = after.records
          .filter((r) => r.sourceId === sourceId && r.staleReason === 'source_deleted')
          .map((r) => r.id);
        return after;
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        selectedSourceId:
          prev.selectedSourceId === sourceId
            ? (next.sources.find((s) => s.status === 'active')?.id ?? sourceId)
            : prev.selectedSourceId,
        reviewTab: affected.length > 0 ? 'needs_review' : prev.reviewTab,
        selectedRecordId: affected[0] ?? prev.selectedRecordId,
        comparison: null,
      }));
      invalidateUnsentApproval(wsId, affected);
      setNotice({
        kind: affected.length > 0 ? 'warning' : 'info',
        message:
          affected.length > 0
            ? `Source deleted. ${affected.length} item${affected.length === 1 ? ' that cited it needs' : 's that cited it need'} review.`
            : 'Source deleted.',
      });
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId, updateProjectUi],
  );

  /**
   * Runs on-device extraction over one or more sources, one after another.
   * The job belongs to the project it was started in: results are saved into that project even
   * if another project is open when they arrive, and are discarded if the source changed.
   */
  const extractSuggestions = useCallback(
    async (requestedSourceIds: readonly string[]) => {
      const originWorkspaceId = activeWorkspaceIdRef.current;
      if (!originWorkspaceId) return;
      if (extractAbortByWorkspaceRef.current.has(originWorkspaceId)) {
        return; // one extraction job per project at a time
      }
      const startBundle = latestBundlesRef.current.get(originWorkspaceId);
      if (!startBundle) return;

      const targets = requestedSourceIds
        .map((id) => startBundle.sources.find((s) => s.id === id))
        .filter((s): s is NonNullable<typeof s> => Boolean(s && s.status === 'active'));
      if (targets.length === 0) return;

      const requestId = createStableId('extreq');
      const controller = new AbortController();
      extractAbortByWorkspaceRef.current.set(originWorkspaceId, controller);
      const onlineAtStart = navigator.onLine;
      const usingInjectedRunner = Boolean(depsRef.current.onDeviceRunner);

      const outcome: {
        totalAdded: number;
        sourcesDone: number;
        firstAddedRecordId: string | null;
        failure: { message: string; cancelled: boolean } | null;
      } = { totalAdded: 0, sourcesDone: 0, firstAddedRecordId: null, failure: null };

      const setProgress = (index: number, sourceId: string, chunkLabel: string) => {
        setExtractionsByWorkspace((prev) => ({
          ...prev,
          [originWorkspaceId]: {
            requestId,
            sourceIds: targets.map((t) => t.id),
            currentIndex: index,
            currentSourceId: sourceId,
            chunkLabel,
          },
        }));
      };

      try {
        for (let i = 0; i < targets.length; i += 1) {
          const sourceId = targets[i]!.id;
          const live = latestBundlesRef.current.get(originWorkspaceId);
          const source = live?.sources.find((s) => s.id === sourceId);
          const revision = source
            ? live?.revisions.find((r) => r.id === source.currentRevisionId)
            : undefined;
          if (!live || !source || source.status !== 'active' || !revision) {
            continue;
          }
          setProgress(i, sourceId, 'Starting');

          const isStillCurrent = () => {
            const now = latestBundlesRef.current.get(originWorkspaceId);
            const src = now?.sources.find((s) => s.id === sourceId);
            return Boolean(src && src.status === 'active' && src.currentRevisionId === revision.id);
          };

          const report = await extractCandidatesOnDevice({
            workspaceId: originWorkspaceId,
            source,
            revision,
            existingRecords: live.records,
            chunkCharLimit: chunkCharLimitRef.current,
            signal: controller.signal,
            runner: depsRef.current.onDeviceRunner,
            onChunkProgress: (done, total) =>
              setProgress(i, sourceId, total > 1 ? `part ${done} of ${total}` : 'Finishing'),
            isRevisionStillCurrent: isStillCurrent,
          });

          let addedHere = 0;
          await commit(originWorkspaceId, (base) => {
            const src = base.sources.find((s) => s.id === sourceId);
            if (!src || src.status !== 'active' || src.currentRevisionId !== revision.id) {
              return base; // the source moved on while the model was working: discard
            }
            const known = new Set(
              base.records
                .filter((r) => r.sourceRevisionId === revision.id)
                .map((r) => `${r.type}::${r.statement.toLowerCase()}`),
            );
            const fresh = report.extractedRecords.filter(
              (r) => !known.has(`${r.type}::${r.statement.toLowerCase()}`),
            );
            addedHere = fresh.length;
            if (fresh.length === 0) return base;
            if (!outcome.firstAddedRecordId) outcome.firstAddedRecordId = fresh[0]!.id;
            return { ...base, records: [...base.records, ...fresh] };
          });
          outcome.totalAdded += addedHere;
          outcome.sourcesDone += 1;

          if (!usingInjectedRunner) {
            await recordCapabilityObservation({
              id: createStableId('obs'),
              recordedAt: new Date().toISOString(),
              action: 'extract_source_on_device',
              requestedMode: 'ONLY_ON_DEVICE',
              observedInferenceSource: 'ON_DEVICE',
              rawSdkInferenceSource: report.rawSdkInferenceSource,
              observedCloudEgressCount: report.egress.supported
                ? report.egress.cloudModelRequestsObserved
                : undefined,
              ok: true,
              latencyMs: report.latencyMs,
              onlineAtStart,
              detail: `${report.extractedRecords.length} suggestion(s) from ${report.chunksProcessed} part(s); ${report.rejectedCandidateCount} candidate(s) rejected by validation.`,
            });
          }
        }
      } catch (err) {
        const cancelled =
          controller.signal.aborted ||
          (err instanceof ClassifiedAiError && err.category === 'ABORTED');
        outcome.failure = { message: errorMessage(err), cancelled };
        if (!usingInjectedRunner && !cancelled) {
          await recordCapabilityObservation({
            id: createStableId('obs'),
            recordedAt: new Date().toISOString(),
            action: 'extract_source_on_device',
            requestedMode: 'ONLY_ON_DEVICE',
            observedInferenceSource: 'NONE',
            rawSdkInferenceSource: null,
            ok: false,
            latencyMs: 0,
            onlineAtStart,
            detail:
              err instanceof ClassifiedAiError ? `${err.category}: ${err.message}` : 'Unclassified error.',
          });
        }
      } finally {
        extractAbortByWorkspaceRef.current.delete(originWorkspaceId);
        setExtractionsByWorkspace((prev) => {
          const copy = { ...prev };
          delete copy[originWorkspaceId];
          return copy;
        });
      }

      void refreshDiagnosticsAndEnv();

      const { totalAdded, sourcesDone, failure } = outcome;
      if (totalAdded > 0 && outcome.firstAddedRecordId) {
        const firstId: string = outcome.firstAddedRecordId;
        updateProjectUi(originWorkspaceId, (prev) => ({
          ...prev,
          reviewTab: 'needs_review',
          selectedRecordId: firstId,
        }));
      }

      if (activeWorkspaceIdRef.current !== originWorkspaceId) {
        return;
      }
      const prefix = usingInjectedRunner ? '' : 'Processed on this device. ';
      if (failure) {
        const added =
          totalAdded > 0
            ? ` ${totalAdded} suggestion${totalAdded === 1 ? ' was' : 's were'} added before it stopped.`
            : '';
        setNotice({
          kind: failure.cancelled ? 'info' : 'error',
          message: failure.cancelled ? `Extraction cancelled.${added}` : `${failure.message}${added}`,
        });
        if (totalAdded > 0) setActiveScreen('review');
        return;
      }
      if (totalAdded > 0) {
        setActiveScreen('review');
        setNotice({
          kind: 'success',
          message: `${prefix}${totalAdded} suggestion${totalAdded === 1 ? '' : 's'} from ${sourcesDone} source${sourcesDone === 1 ? '' : 's'} added for your review. Nothing is confirmed until you confirm it.`,
        });
      } else {
        setNotice({
          kind: 'info',
          message: `${prefix}No new suggestions were found. You can add items manually.`,
        });
      }
    },
    [commit, refreshDiagnosticsAndEnv, updateProjectUi],
  );

  const cancelSourceExtraction = useCallback((workspaceId?: string) => {
    const targetId = workspaceId ?? activeWorkspaceIdRef.current;
    if (!targetId) return;
    extractAbortByWorkspaceRef.current.get(targetId)?.abort();
  }, []);

  // ---------------------------------------------------------------------------
  // Review
  // ---------------------------------------------------------------------------

  const nextQueuedAfter = (
    records: readonly EvidenceRecord[],
    before: readonly EvidenceRecord[],
    recordId: string,
  ): string | null => {
    const queueBefore = [
      ...before.filter((r) => r.lifecycleState === 'needs_review'),
      ...before.filter((r) => r.lifecycleState === 'proposed'),
    ];
    const idx = queueBefore.findIndex((r) => r.id === recordId);
    const stillQueued = new Set(records.filter(isQueued).map((r) => r.id));
    const ordered = [...queueBefore.slice(idx + 1), ...queueBefore.slice(0, Math.max(idx, 0))];
    return ordered.find((r) => r.id !== recordId && stillQueued.has(r.id))?.id ?? null;
  };

  const confirmRecord = useCallback(
    async (params: {
      recordId: string;
      editedType?: EvidenceRecordType;
      editedStatement?: string;
      editedRationale?: string | null;
      editedQuotation?: string;
      rebindSourceId?: string;
      advanceSelection?: boolean;
    }) => {
      const wsId = requireActiveWorkspaceId();
      let before: readonly EvidenceRecord[] = [];
      const next = await commit(wsId, (base) => {
        const rec = base.records.find((r) => r.id === params.recordId);
        if (!rec) throw new Error('This item no longer exists.');
        const source = base.sources.find((s) => s.id === (params.rebindSourceId ?? rec.sourceId));
        const revision = source
          ? base.revisions.find((r) => r.id === source.currentRevisionId)
          : undefined;
        before = base.records;
        const updated = acceptEvidenceRecord({
          record: rec,
          actorLabel: actorLabelRef.current,
          editedType: params.editedType,
          editedStatement: params.editedStatement,
          editedRationale: params.editedRationale,
          editedQuotation: params.editedQuotation,
          source,
          revision,
        });
        return { ...base, records: base.records.map((r) => (r.id === rec.id ? updated : r)) };
      });

      updateProjectUi(wsId, (prev) => {
        let nextSelected = params.recordId;
        if (params.advanceSelection && prev.reviewTab === 'needs_review') {
          nextSelected = nextQueuedAfter(next.records, before, params.recordId) ?? params.recordId;
        }
        return { ...prev, selectedRecordId: nextSelected };
      });
      invalidateUnsentApproval(wsId);
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId, updateProjectUi],
  );

  const saveRecordDraft = useCallback(
    async (params: {
      recordId: string;
      type?: EvidenceRecordType;
      statement: string;
      rationale: string | null;
      quotation: string;
    }) => {
      const wsId = requireActiveWorkspaceId();
      await commit(wsId, (base) => {
        const rec = base.records.find((r) => r.id === params.recordId);
        if (!rec) throw new Error('This item no longer exists.');
        const source = base.sources.find((s) => s.id === rec.sourceId);
        const revision = base.revisions.find((r) => r.id === rec.sourceRevisionId);
        const updated = editRecordWithoutConfirming({
          record: rec,
          type: params.type,
          statement: params.statement,
          rationale: params.rationale,
          quotation: params.quotation,
          source,
          revision,
        });
        return { ...base, records: base.records.map((r) => (r.id === rec.id ? updated : r)) };
      });
      invalidateUnsentApproval(wsId);
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId],
  );

  const transitionRecord = useCallback(
    async (recordId: string, targetState: 'rejected' | 'unresolved' | 'proposed') => {
      const wsId = requireActiveWorkspaceId();
      let before: readonly EvidenceRecord[] = [];
      const next = await commit(wsId, (base) => {
        const rec = base.records.find((r) => r.id === recordId);
        if (!rec) throw new Error('This item no longer exists.');
        const source = base.sources.find((s) => s.id === rec.sourceId);
        const revision = source
          ? base.revisions.find((r) => r.id === source.currentRevisionId)
          : undefined;
        before = base.records;
        const updated =
          rec.lifecycleState === 'rejected' && targetState === 'proposed'
            ? restoreRejectedRecord({ record: rec, source, revision })
            : transitionRecordLifecycle({ record: rec, targetState, source, revision });
        return { ...base, records: base.records.map((r) => (r.id === recordId ? updated : r)) };
      });

      updateProjectUi(wsId, (prev) => {
        let nextSelected = prev.selectedRecordId;
        if (prev.selectedRecordId === recordId && prev.reviewTab === 'needs_review') {
          nextSelected = nextQueuedAfter(next.records, before, recordId) ?? recordId;
        }
        return { ...prev, selectedRecordId: nextSelected };
      });
      invalidateUnsentApproval(wsId, [recordId]);
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId, updateProjectUi],
  );

  /**
   * Comparison outcome "replace": the replacement becomes the confirmed item and the other one
   * moves to history as superseded. Both records are named explicitly by the caller.
   */
  const supersedeRecord = useCallback(
    async (params: { priorRecordId: string; replacementRecordId: string }) => {
      const wsId = requireActiveWorkspaceId();
      await commit(wsId, (base) => ({
        ...base,
        records: supersedePriorRecord({
          records: base.records,
          priorRecordId: params.priorRecordId,
          replacementRecordId: params.replacementRecordId,
          actorLabel: actorLabelRef.current,
          sources: base.sources,
          revisions: base.revisions,
        }),
      }));
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        reviewTab: 'current',
        selectedRecordId: params.replacementRecordId,
        comparison: null,
      }));
      invalidateUnsentApproval(wsId, [params.priorRecordId]);
      setNotice({
        kind: 'success',
        message: 'Replacement confirmed. The earlier item moved to History as superseded.',
      });
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId, updateProjectUi],
  );

  /**
   * Comparison outcome "keep": one item stays (or becomes) the confirmed one. The other is
   * either carried forward as an open question or rejected, as the user chose.
   */
  const keepRecordInComparison = useCallback(
    async (params: {
      keepRecordId: string;
      otherRecordId: string;
      otherOutcome: 'open_question' | 'reject';
    }) => {
      const wsId = requireActiveWorkspaceId();
      await commit(wsId, (base) => {
        const keep = base.records.find((r) => r.id === params.keepRecordId);
        const other = base.records.find((r) => r.id === params.otherRecordId);
        if (!keep || !other) throw new Error('One of these items no longer exists.');
        const sourceOf = (rec: EvidenceRecord) => base.sources.find((s) => s.id === rec.sourceId);
        const currentRevOf = (rec: EvidenceRecord) => {
          const src = sourceOf(rec);
          return src ? base.revisions.find((r) => r.id === src.currentRevisionId) : undefined;
        };

        const updatedKeep =
          keep.lifecycleState === 'accepted' &&
          isRecordBackingEligible(
            keep,
            new Map(base.sources.map((s) => [s.id, s])),
            new Map(base.revisions.map((r) => [r.id, r])),
          )
            ? keep
            : acceptEvidenceRecord({
                record: keep,
                actorLabel: actorLabelRef.current,
                source: sourceOf(keep),
                revision: currentRevOf(keep),
              });

        const updatedOther =
          params.otherOutcome === 'reject'
            ? transitionRecordLifecycle({ record: other, targetState: 'rejected' })
            : other.lifecycleState === 'unresolved'
              ? other
              : transitionRecordLifecycle({
                  record: other,
                  targetState: 'unresolved',
                  source: sourceOf(other),
                  revision: currentRevOf(other),
                });

        const replaced = base.records.map((r) =>
          r.id === updatedKeep.id ? updatedKeep : r.id === updatedOther.id ? updatedOther : r,
        );
        return {
          ...base,
          records: unlinkSuggestedConflict({
            records: replaced,
            recordAId: params.keepRecordId,
            recordBId: params.otherRecordId,
          }),
        };
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        reviewTab: 'current',
        selectedRecordId: params.keepRecordId,
        comparison: null,
      }));
      invalidateUnsentApproval(wsId, [params.otherRecordId]);
      setNotice({
        kind: 'success',
        message:
          params.otherOutcome === 'reject'
            ? 'Kept the current decision. The other item was rejected and moved to History.'
            : 'Kept the current decision. The other item is carried forward as an open question.',
      });
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId, updateProjectUi],
  );

  /** Comparison outcome "decide later": the pair is linked and nothing else changes. */
  const linkRecordsForLater = useCallback(
    async (params: { recordAId: string; recordBId: string }) => {
      const wsId = requireActiveWorkspaceId();
      await commit(wsId, (base) => {
        const a = base.records.find((r) => r.id === params.recordAId);
        if (a?.conflictWithIds.includes(params.recordBId)) return base;
        return {
          ...base,
          records: linkSuggestedConflict({
            records: base.records,
            recordAId: params.recordAId,
            recordBId: params.recordBId,
          }),
        };
      });
      updateProjectUi(wsId, (prev) => ({ ...prev, comparison: null }));
      setNotice({
        kind: 'info',
        message: 'No decision made. The two items stay linked so you can compare them again.',
      });
    },
    [commit, requireActiveWorkspaceId, updateProjectUi],
  );

  const setTaskCompletion = useCallback(
    async (recordId: string, status: TaskCompletionState, note?: string | null) => {
      const wsId = requireActiveWorkspaceId();
      await commit(wsId, (base) => {
        const rec = base.records.find((r) => r.id === recordId);
        if (!rec) throw new Error('This item no longer exists.');
        if (rec.taskStatus === status) return base;
        const updated = setTaskCompletionByUser({
          record: rec,
          taskStatus: status,
          actorLabel: actorLabelRef.current,
          note,
        });
        return { ...base, records: base.records.map((r) => (r.id === recordId ? updated : r)) };
      });
      invalidateUnsentApproval(wsId);
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId],
  );

  const createManualItem = useCallback(
    async (params: {
      type: EvidenceRecordType;
      statement: string;
      rationale: string | null;
      sourceId: string;
      quotation: string;
      taskStatus: TaskCompletionState;
      confirmImmediately: boolean;
    }) => {
      const wsId = requireActiveWorkspaceId();
      let createdId = '';
      await commit(wsId, (base) => {
        const src = base.sources.find((s) => s.id === params.sourceId);
        const rev = src ? base.revisions.find((r) => r.id === src.currentRevisionId) : undefined;
        if (!src || !rev) {
          throw new Error('Choose an active source for this item.');
        }
        const created = createManualRecord({
          workspaceId: wsId,
          type: params.type,
          statement: params.statement,
          rationale: params.rationale,
          source: src,
          revision: rev,
          quotation: params.quotation,
          taskStatus: params.taskStatus,
          acceptImmediatelyByActor: params.confirmImmediately ? actorLabelRef.current : null,
        });
        createdId = created.id;
        return { ...base, records: [...base.records, created] };
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        reviewTab: params.confirmImmediately ? 'current' : 'needs_review',
        selectedRecordId: createdId,
        comparison: null,
      }));
      invalidateUnsentApproval(wsId);
      setActiveScreen('review');
    },
    [commit, invalidateUnsentApproval, requireActiveWorkspaceId, updateProjectUi],
  );

  // ---------------------------------------------------------------------------
  // Handoff and cloud suggestions
  // ---------------------------------------------------------------------------

  const createSnapshot = useCallback(async (): Promise<HandoffSnapshot> => {
    const wsId = requireActiveWorkspaceId();
    let created: HandoffSnapshot | null = null;
    await commit(wsId, async (base) => {
      const snap = await createHandoffSnapshot({
        workspace: base.workspace,
        sources: base.sources,
        revisions: base.revisions,
        records: base.records,
        // Only this project's own, still-current suggestion can be attached.
        cloudProposal: base.cloudProposals.find((p) => p.workspaceId === wsId) ?? null,
      });
      created = snap;
      return { ...base, snapshots: [snap, ...base.snapshots] };
    });
    const snap = created as HandoffSnapshot | null;
    if (!snap) {
      throw new Error('The handoff could not be saved.');
    }
    updateProjectUi(wsId, (prev) => ({ ...prev, selectedSnapshotId: snap.id }));
    return snap;
  }, [commit, requireActiveWorkspaceId, updateProjectUi]);

  const buildCloudDraft = useCallback(
    (targetBundle: WorkspaceStateBundle, draftState: ProjectCloudDraftState): OutgoingPacketDraft =>
      buildOutgoingPacketDraft({
        workspace: targetBundle.workspace,
        records: targetBundle.records,
        selectedRecordIds: new Set(draftState.selectedRecordIds),
        sourcesById: new Map(targetBundle.sources.map((s) => [s.id, s])),
        revisionsById: new Map(targetBundle.revisions.map((r) => [r.id, r])),
        includeSourceTitles: draftState.includeSourceTitles,
        includeQuotations: draftState.includeQuotations,
        customInstructions: draftState.customInstructions,
        goalOverride: draftState.goalOverride ?? undefined,
        itemOverrides: draftState.itemOverrides,
      }),
    [],
  );

  const mutateCloudDraft = useCallback(
    (updater: (prev: ProjectCloudDraftState) => ProjectCloudDraftState) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      updateProjectUi(wsId, (prev) => {
        if (prev.cloudDraft.dispatchStatus === 'pending') {
          return prev; // the outgoing content is frozen while a request is in flight
        }
        const nextDraft = updater(prev.cloudDraft);
        return {
          ...prev,
          cloudDraft: {
            ...nextDraft,
            // A new edit clears the previous send result, so the dialog shows the live state.
            dispatchStatus: 'idle',
            dispatchError: null,
          },
        };
      });
    },
    [updateProjectUi],
  );

  const approveCurrentCloudDraft = useCallback(async (): Promise<ApprovalPacket> => {
    const wsId = requireActiveWorkspaceId();
    const live = latestBundlesRef.current.get(wsId);
    const ui = projectUiRef.current[wsId];
    if (!live || !ui) {
      throw new Error('Open a project first.');
    }
    const draft = buildCloudDraft(live, ui.cloudDraft);
    const packet = await createApprovalPacket({
      draft,
      approvedBy: actorLabelRef.current,
      ledger: { workspace: live.workspace, records: live.records, revisions: live.revisions },
    });
    updateProjectUi(wsId, (prev) => ({
      ...prev,
      cloudDraft: {
        ...prev.cloudDraft,
        approvedPacket: packet,
        dispatchStatus: 'idle',
        dispatchError: null,
      },
    }));
    return packet;
  }, [buildCloudDraft, requireActiveWorkspaceId, updateProjectUi]);

  const sendApprovedCloudRequest = useCallback(async () => {
    const originWorkspaceId = activeWorkspaceIdRef.current;
    if (!originWorkspaceId) return;
    const packet = projectUiRef.current[originWorkspaceId]?.cloudDraft.approvedPacket;
    const startBundle = latestBundlesRef.current.get(originWorkspaceId);
    if (!packet || !startBundle) return;
    if (cloudAbortByWorkspaceRef.current.has(originWorkspaceId)) {
      return; // already sending for this project
    }

    const baselineFingerprint = computeMaterialStateFingerprint(startBundle);
    const controller = new AbortController();
    cloudAbortByWorkspaceRef.current.set(originWorkspaceId, controller);
    updateProjectUi(originWorkspaceId, (prev) => ({
      ...prev,
      cloudDraft: { ...prev.cloudDraft, dispatchStatus: 'pending', dispatchError: null },
    }));

    const onlineAtStart = navigator.onLine;
    const usingInjectedRunner = Boolean(depsRef.current.cloudRunner);

    try {
      const res = await synthesizeContinuationFromApprovedPacket({
        packet,
        signal: controller.signal,
        runner: depsRef.current.cloudRunner,
        currentDraft: () => {
          const liveBundle = latestBundlesRef.current.get(originWorkspaceId);
          const liveUi = projectUiRef.current[originWorkspaceId];
          if (!liveBundle || !liveUi) return undefined;
          return buildCloudDraft(liveBundle, liveUi.cloudDraft);
        },
        assertPacketStillEligible: () => {
          const liveBundle = latestBundlesRef.current.get(originWorkspaceId);
          if (!liveBundle) {
            throw new ClassifiedAiError(
              'ABORTED',
              'The project was deleted before the request was sent.',
              false,
            );
          }
          verifyApprovalPacketWorkspaceEligibility({
            packet,
            workspace: liveBundle.workspace,
            sources: liveBundle.sources,
            revisions: liveBundle.revisions,
            records: liveBundle.records,
          });
        },
        hasLedgerChangedDuringRequest: () => {
          const liveBundle = latestBundlesRef.current.get(originWorkspaceId);
          return !liveBundle || computeMaterialStateFingerprint(liveBundle) !== baselineFingerprint;
        },
      });

      // The result is saved into the project that asked for it, whichever project is open now.
      // If that project was deleted meanwhile, commit() refuses and the result is dropped.
      await commit(originWorkspaceId, (base) => ({
        ...base,
        cloudProposals: [res.proposal, ...base.cloudProposals],
      }));

      if (!usingInjectedRunner) {
        await recordCapabilityObservation({
          id: createStableId('obs'),
          recordedAt: new Date().toISOString(),
          action: 'synthesize_cloud_continuation',
          requestedMode: 'ONLY_IN_CLOUD',
          observedInferenceSource:
            res.proposal.observedInferenceSource === 'IN_CLOUD' ? 'IN_CLOUD' : 'NONE',
          rawSdkInferenceSource: res.rawSdkInferenceSource,
          ok: true,
          latencyMs: res.latencyMs,
          onlineAtStart,
          detail: `${res.proposal.modelName}; ${res.proposal.recommendedNextActions.length} suggested action(s); ${res.proposal.rejectedReferenceCount} reference(s) rejected by validation; ${res.attempts} attempt(s).`,
        });
      }

      updateProjectUi(originWorkspaceId, (prev) => ({
        ...prev,
        cloudDraft: {
          ...prev.cloudDraft,
          // The approval was consumed by this send; sending again needs a fresh approval.
          approvedPacket: null,
          dispatchStatus: 'succeeded',
          dispatchError: null,
          lastCompletedProposalId: res.proposal.id,
        },
      }));

      if (activeWorkspaceIdRef.current === originWorkspaceId) {
        setNotice({
          kind: res.proposal.freshness === 'current' ? 'success' : 'warning',
          message:
            res.proposal.freshness === 'current'
              ? 'Suggestions received from the cloud model. They are shown in Handoff as suggestions and change nothing in your review.'
              : 'Suggestions arrived, but the project changed while they were being generated, so they are marked out of date.',
        });
      }
    } catch (err) {
      const wasCancelled =
        controller.signal.aborted ||
        (err instanceof ClassifiedAiError && err.category === 'ABORTED');
      const approvalInvalid = err instanceof Error && err.name === 'ApprovalInvalidatedError';
      const msg = errorMessage(err);

      if (!usingInjectedRunner && !wasCancelled && !approvalInvalid) {
        await recordCapabilityObservation({
          id: createStableId('obs'),
          recordedAt: new Date().toISOString(),
          action: 'synthesize_cloud_continuation',
          requestedMode: 'ONLY_IN_CLOUD',
          observedInferenceSource: 'NONE',
          rawSdkInferenceSource: null,
          ok: false,
          latencyMs: 0,
          onlineAtStart,
          detail:
            err instanceof ClassifiedAiError ? `${err.category}: ${err.message}` : 'Unclassified error.',
        });
      }

      updateProjectUi(originWorkspaceId, (prev) => ({
        ...prev,
        cloudDraft: {
          ...prev.cloudDraft,
          approvedPacket: approvalInvalid ? null : prev.cloudDraft.approvedPacket,
          dispatchStatus: wasCancelled ? 'cancelled' : 'failed',
          dispatchError: wasCancelled
            ? 'Request cancelled. If it had already been sent, the content that left this device cannot be recalled.'
            : msg,
        },
      }));
    } finally {
      cloudAbortByWorkspaceRef.current.delete(originWorkspaceId);
      void refreshDiagnosticsAndEnv();
    }
  }, [buildCloudDraft, commit, refreshDiagnosticsAndEnv, updateProjectUi]);

  const cancelCloudSynthesis = useCallback((workspaceId?: string) => {
    const targetId = workspaceId ?? activeWorkspaceIdRef.current;
    if (!targetId) return;
    cloudAbortByWorkspaceRef.current.get(targetId)?.abort();
  }, []);

  // ---------------------------------------------------------------------------
  // On-device model preparation
  // ---------------------------------------------------------------------------

  const prepareLocalAi = useCallback(async () => {
    if (preparingLocalModel) return;
    setPreparingLocalModel(true);
    setPrepareProgress(0);
    setPrepareError(null);
    const onlineAtStart = navigator.onLine;
    const usingInjectedRunner = Boolean(depsRef.current.onDeviceRunner);

    try {
      const res = await prepareLocalOnDeviceModel(
        (fraction) => setPrepareProgress(Math.max(0, Math.min(100, Math.round(fraction * 100)))),
        depsRef.current.onDeviceRunner,
      );
      if (!usingInjectedRunner) {
        await recordCapabilityObservation({
          id: createStableId('obs'),
          recordedAt: new Date().toISOString(),
          action: 'prepare_local_ai',
          requestedMode: 'ONLY_ON_DEVICE',
          observedInferenceSource: 'NONE',
          rawSdkInferenceSource: null,
          ok: true,
          latencyMs: res.latencyMs,
          onlineAtStart,
          detail: 'Model prepared. Preparation is not an inference run.',
        });
      }
      await refreshDiagnosticsAndEnv();
      setNotice({
        kind: 'success',
        message: 'The on-device model is ready. Nothing has been analyzed yet.',
      });
    } catch (err) {
      const msg = errorMessage(err);
      setPrepareError(msg);
      if (!usingInjectedRunner) {
        await recordCapabilityObservation({
          id: createStableId('obs'),
          recordedAt: new Date().toISOString(),
          action: 'prepare_local_ai',
          requestedMode: 'ONLY_ON_DEVICE',
          observedInferenceSource: 'NONE',
          rawSdkInferenceSource: null,
          ok: false,
          latencyMs: 0,
          onlineAtStart,
          detail:
            err instanceof ClassifiedAiError ? `${err.category}: ${err.message}` : 'Unclassified error.',
        });
      }
      await refreshDiagnosticsAndEnv();
    } finally {
      setPreparingLocalModel(false);
      setPrepareProgress(null);
    }
  }, [preparingLocalModel, refreshDiagnosticsAndEnv]);

  const purgeQuarantinedProposals = useCallback(async () => {
    await clearQuarantinedLegacyProposals();
    await refreshDiagnosticsAndEnv();
    setNotice({ kind: 'info', message: 'Quarantined items were removed.' });
  }, [refreshDiagnosticsAndEnv]);

  const updateCurrentProjectUi = useCallback(
    (updater: (prev: ProjectUiState) => ProjectUiState) => {
      const wsId = activeWorkspaceIdRef.current;
      if (wsId) {
        updateProjectUi(wsId, updater);
      }
    },
    [updateProjectUi],
  );

  return {
    workspaces,
    bundle,
    loadingStorage,
    storageError,
    dismissStorageError: () => setStorageError(null),
    saveState,
    notice,
    dismissNotice: () => setNotice(null),
    setNotice,
    activeScreen,
    setActiveScreen,
    settingsTab,
    setSettingsTab,
    actorLabel,
    setActorLabel,
    chunkCharLimit,
    setChunkCharLimit,
    currentProjectUi,
    updateCurrentProjectUi,
    sourcesById,
    revisionsById,
    envReport,
    latestOnDeviceRun,
    latestCloudRun,
    preparingLocalModel,
    prepareProgress,
    prepareError,
    prepareLocalAi,
    observations,
    quarantinedCount,
    purgeQuarantinedProposals,
    refreshDiagnosticsAndEnv,
    currentExtraction: bundle ? (extractionsByWorkspace[bundle.workspace.id] ?? null) : null,
    canLoadPrewrittenSampleReview: bundle ? canLoadPrewrittenSampleReview(bundle) : false,
    createBlankProject,
    loadSampleProject,
    loadPrewrittenSampleReview,
    switchWorkspace,
    renameCurrentProject,
    updateProjectGoal,
    deleteCurrentProject,
    importSource,
    replaceSource,
    deleteSource,
    extractSuggestions,
    cancelSourceExtraction,
    confirmRecord,
    saveRecordDraft,
    transitionRecord,
    supersedeRecord,
    keepRecordInComparison,
    linkRecordsForLater,
    setTaskCompletion,
    createManualItem,
    createSnapshot,
    buildCloudDraft,
    mutateCloudDraft,
    approveCurrentCloudDraft,
    sendApprovedCloudRequest,
    cancelCloudSynthesis,
  };
}

export type RebriefController = ReturnType<typeof useRebriefController>;
