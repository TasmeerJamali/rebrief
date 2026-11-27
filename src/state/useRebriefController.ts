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
  setTaskCompletionByUser,
  supersedePriorRecord,
  transitionRecordLifecycle,
  updateWorkspaceMetadata,
  type WorkspaceStateBundle,
} from '../domain/ledger';
import {
  buildOutgoingPacketDraft,
  createApprovalPacket,
  DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
  verifyApprovalPacketWorkspaceEligibility,
} from '../domain/approvalPacket';
import {
  computeMaterialStateFingerprint,
  isRecordBackingEligible,
} from '../domain/freshness';
import { createHandoffSnapshot } from '../domain/handoff';
import { createSyntheticSampleWorkspaceBundle } from '../domain/sampleData';
import { INPUT_BUDGET } from '../domain/limits';
import { createStableId } from '../domain/crypto';
import type {
  ApprovalPacket,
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

export type PrimaryScreen = 'review' | 'sources' | 'handoff' | 'settings';
export type ReviewTabFilter = 'needs_review' | 'current' | 'history';

export type CloudItemFieldOverride = Partial<
  Pick<OutgoingPacketItem, 'statement' | 'rationale' | 'sourceTitle' | 'quotation'>
>;

export interface ProjectCloudDraftState {
  readonly initialized: boolean;
  readonly selectedRecordIds: readonly string[];
  readonly includeSourceTitles: boolean;
  readonly includeQuotations: boolean;
  readonly customInstructions: string;
  readonly goalOverride: string;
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
    readonly open: boolean;
    readonly leftRecordId: string;
    readonly rightRecordId: string | null;
  } | null;
  readonly cloudDraft: ProjectCloudDraftState;
}

export interface SyntheticTestAdapter {
  readonly label: 'Synthetic Test Adapter';
  readonly onDeviceRunner?: OnDeviceModelRunner;
  readonly cloudRunner?: CloudModelRunner;
}

declare global {
  interface Window {
    __REBRIEF_SYNTHETIC_TEST_ADAPTER__?: SyntheticTestAdapter;
  }
}

function getOptionalSyntheticTestAdapter(): SyntheticTestAdapter | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.__REBRIEF_SYNTHETIC_TEST_ADAPTER__;
}

function createInitialCloudDraftState(goal: string): ProjectCloudDraftState {
  return {
    initialized: false,
    selectedRecordIds: [],
    includeSourceTitles: true,
    includeQuotations: true,
    customInstructions: DEFAULT_CLOUD_CONTINUATION_INSTRUCTIONS,
    goalOverride: goal,
    itemOverrides: {},
    approvedPacket: null,
    dispatchStatus: 'idle',
    dispatchError: null,
    lastCompletedProposalId: null,
  };
}

function createInitialProjectUiState(bundle: WorkspaceStateBundle): ProjectUiState {
  const firstNeedsReview = bundle.records.find(
    (r) => r.lifecycleState === 'needs_review' || r.lifecycleState === 'proposed',
  );
  const firstCurrent = bundle.records.find(
    (r) => r.lifecycleState === 'accepted' || r.lifecycleState === 'unresolved',
  );
  const initialTab: ReviewTabFilter = firstNeedsReview ? 'needs_review' : 'current';
  const initialSelectedRecord = (firstNeedsReview ?? firstCurrent ?? bundle.records[0])?.id ?? null;
  const initialSelectedSource =
    bundle.sources.find((s) => s.status === 'active')?.id ?? bundle.sources[0]?.id ?? null;

  return {
    reviewTab: initialTab,
    selectedRecordId: initialSelectedRecord,
    selectedSourceId: initialSelectedSource,
    selectedSnapshotId: bundle.snapshots[0]?.id ?? null,
    comparison: null,
    cloudDraft: createInitialCloudDraftState(bundle.workspace.goal),
  };
}

export function useRebriefController() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [bundle, setBundle] = useState<WorkspaceStateBundle | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [savingInFlight, setSavingInFlight] = useState(false);

  const [notice, setNotice] = useState<{
    readonly kind: 'info' | 'success' | 'warning' | 'error';
    readonly message: string;
  } | null>(null);

  const [activeScreen, setActiveScreen] = useState<PrimaryScreen>('review');
  const [settingsTab, setSettingsTab] = useState<
    'device' | 'cloud' | 'data' | 'diagnostics'
  >('device');

  const [actorLabel, setActorLabel] = useState('Project Owner');
  const [chunkCharLimit, setChunkCharLimit] = useState<number>(
    INPUT_BUDGET.DEFAULT_ON_DEVICE_CHUNK_CHARS,
  );

  // Per-project UI, selection, comparison, and cloud approval state
  const [projectUiById, setProjectUiById] = useState<Record<string, ProjectUiState>>({});
  const projectUiRef = useRef<Record<string, ProjectUiState>>({});
  projectUiRef.current = projectUiById;

  // Authoritative latest saved bundle per workspace ID so background completions never overwrite newer edits
  const latestBundlesRef = useRef<Map<string, WorkspaceStateBundle>>(new Map());
  const activeWorkspaceIdRef = useRef<string | null>(null);
  activeWorkspaceIdRef.current = bundle?.workspace.id ?? null;

  // Environment & honest execution telemetry
  const [envReport, setEnvReport] = useState<BrowserLocalAiEnvironmentReport | null>(null);
  const [preparingLocalModel, setPreparingLocalModel] = useState(false);
  const [prepareProgress, setPrepareProgress] = useState<number | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [observations, setObservations] = useState<CapabilityObservationLog[]>([]);
  const [quarantinedCount, setQuarantinedCount] = useState(0);

  // Scoped pending extraction tracking
  const [activeExtractionsByWorkspace, setActiveExtractionsByWorkspace] = useState<
    Record<
      string,
      {
        readonly requestId: string;
        readonly sourceId: string;
        readonly revisionId: string;
        readonly progressLabel: string;
      }
    >
  >({});
  const extractAbortByWorkspaceRef = useRef<Map<string, AbortController>>(new Map());

  // Scoped pending cloud request tracking per workspace
  const cloudAbortByWorkspaceRef = useRef<Map<string, AbortController>>(new Map());

  const updateProjectUi = useCallback(
    (workspaceId: string, updater: (prev: ProjectUiState) => ProjectUiState) => {
      setProjectUiById((prevMap) => {
        const existing = prevMap[workspaceId];
        if (!existing) return prevMap;
        const updated = updater(existing);
        return { ...prevMap, [workspaceId]: updated };
      });
    },
    [],
  );

  const ensureProjectUiInitialized = useCallback((loaded: WorkspaceStateBundle) => {
    setProjectUiById((prevMap) => {
      if (prevMap[loaded.workspace.id]) {
        return prevMap;
      }
      return {
        ...prevMap,
        [loaded.workspace.id]: createInitialProjectUiState(loaded),
      };
    });
  }, []);

  const refreshDiagnosticsAndEnv = useCallback(async () => {
    const [cap, obs, quarantined] = await Promise.all([
      inspectBrowserAndModelCapabilities(),
      listCapabilityObservations(),
      listQuarantinedLegacyProposals(),
    ]);
    setEnvReport(cap);
    setObservations(obs);
    setQuarantinedCount(quarantined.length);
  }, []);

  /**
   * Persists a workspace bundle atomically and updates state ONLY after IndexedDB succeeds.
   * Never reports "Saved" on a failed write.
   */
  const persistWorkspace = useCallback(
    async (nextBundle: WorkspaceStateBundle): Promise<void> => {
      setSavingInFlight(true);
      setStorageError(null);
      try {
        await saveWorkspaceBundle(nextBundle);
        latestBundlesRef.current.set(nextBundle.workspace.id, nextBundle);
        if (activeWorkspaceIdRef.current === nextBundle.workspace.id) {
          setBundle(nextBundle);
        }
        const allWs = await listWorkspaces();
        setWorkspaces(allWs);
        setLastSavedAt(new Date().toISOString());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStorageError(msg);
        throw err;
      } finally {
        setSavingInFlight(false);
      }
    },
    [],
  );

  // Initial load
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await refreshDiagnosticsAndEnv();
        const existing = await listWorkspaces();
        if (!mounted) return;
        setWorkspaces(existing);
        if (existing[0]) {
          const loaded = await loadWorkspaceBundle(existing[0].id);
          if (mounted && loaded) {
            latestBundlesRef.current.set(loaded.workspace.id, loaded);
            activeWorkspaceIdRef.current = loaded.workspace.id;
            setBundle(loaded);
            ensureProjectUiInitialized(loaded);
            setActiveScreen(loaded.sources.length === 0 ? 'sources' : 'review');
          }
        } else {
          setActiveScreen('sources');
        }
      } catch (err) {
        if (mounted) {
          setStorageError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mounted) {
          setLoadingStorage(false);
        }
      }
    })();

    const handleOnlineChange = () => {
      void refreshDiagnosticsAndEnv();
    };
    window.addEventListener('online', handleOnlineChange);
    window.addEventListener('offline', handleOnlineChange);
    return () => {
      mounted = false;
      window.removeEventListener('online', handleOnlineChange);
      window.removeEventListener('offline', handleOnlineChange);
    };
  }, [ensureProjectUiInitialized, refreshDiagnosticsAndEnv]);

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

  // Observed successful local execution flag (strictly distinct from model preparation!)
  const hasObservedLocalExecution = useMemo(
    () =>
      observations.some(
        (o) =>
          o.ok &&
          o.observedInferenceSource === 'ON_DEVICE' &&
          (o.action === 'extract_source_on_device' || o.action === 'test_on_device'),
      ),
    [observations],
  );

  const hasObservedCloudExecution = useMemo(
    () =>
      observations.some(
        (o) =>
          o.ok &&
          o.observedInferenceSource === 'IN_CLOUD' &&
          (o.action === 'synthesize_cloud_continuation' || o.action === 'test_in_cloud'),
      ),
    [observations],
  );

  // Project lifecycle actions
  const createBlankProject = useCallback(
    async (nameInput?: string, goalInput?: string): Promise<WorkspaceStateBundle> => {
      const ws = createWorkspace({
        name: nameInput?.trim() || `Project ${workspaces.length + 1}`,
        goal: goalInput?.trim() || '',
        isSampleWorkspace: false,
      });
      const freshBundle: WorkspaceStateBundle = {
        workspace: ws,
        sources: [],
        revisions: [],
        records: [],
        snapshots: [],
        cloudProposals: [],
      };
      activeWorkspaceIdRef.current = ws.id;
      await persistWorkspace(freshBundle);
      setBundle(freshBundle);
      ensureProjectUiInitialized(freshBundle);
      setActiveScreen('sources');
      return freshBundle;
    },
    [ensureProjectUiInitialized, persistWorkspace, workspaces.length],
  );

  const loadSampleProject = useCallback(
    async (preseedReviewedLedger = true) => {
      const sampleBundle = await createSyntheticSampleWorkspaceBundle({
        preseedReviewedLedger,
      });
      activeWorkspaceIdRef.current = sampleBundle.workspace.id;
      await persistWorkspace(sampleBundle);
      setBundle(sampleBundle);
      setProjectUiById((prev) => ({
        ...prev,
        [sampleBundle.workspace.id]: createInitialProjectUiState(sampleBundle),
      }));
      setActiveScreen(preseedReviewedLedger ? 'review' : 'sources');
      setNotice({
        kind: 'info',
        message: preseedReviewedLedger
          ? 'Loaded sample project (TrailBeacon Field Log, Sources A–D).'
          : 'Loaded sample sources A–D with an empty review list.',
      });
    },
    [persistWorkspace],
  );

  const switchWorkspace = useCallback(
    async (workspaceId: string) => {
      if (!workspaceId || workspaceId === bundle?.workspace.id) return;
      const loaded = await loadWorkspaceBundle(workspaceId);
      if (!loaded) return;
      latestBundlesRef.current.set(loaded.workspace.id, loaded);
      activeWorkspaceIdRef.current = loaded.workspace.id;
      setBundle(loaded);
      ensureProjectUiInitialized(loaded);
      if (activeScreen !== 'settings') {
        setActiveScreen(loaded.sources.length === 0 ? 'sources' : 'review');
      }
    },
    [activeScreen, bundle?.workspace.id, ensureProjectUiInitialized],
  );

  const renameCurrentProject = useCallback(
    async (nextName: string) => {
      if (!bundle) return;
      const trimmed = nextName.trim();
      if (!trimmed) return;
      const updatedWs = updateWorkspaceMetadata({
        workspace: bundle.workspace,
        name: trimmed,
      });
      await persistWorkspace({
        ...bundle,
        workspace: updatedWs,
      });
    },
    [bundle, persistWorkspace],
  );

  const updateProjectGoal = useCallback(
    async (nextGoal: string) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const updatedWs = updateWorkspaceMetadata({
        workspace: bundle.workspace,
        goal: nextGoal,
      });
      await persistWorkspace({
        ...bundle,
        workspace: updatedWs,
      });
      // Updating project goal invalidates any prior un-dispatched cloud approval if goal was synced
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        cloudDraft: {
          ...prev.cloudDraft,
          goalOverride:
            prev.cloudDraft.goalOverride === bundle.workspace.goal
              ? updatedWs.goal
              : prev.cloudDraft.goalOverride,
          approvedPacket: null,
        },
      }));
    },
    [bundle, persistWorkspace, updateProjectUi],
  );

  const deleteCurrentProject = useCallback(async () => {
    if (!bundle) return;
    const deletedId = bundle.workspace.id;
    // Cancel any in-flight work belonging to this project
    extractAbortByWorkspaceRef.current.get(deletedId)?.abort();
    extractAbortByWorkspaceRef.current.delete(deletedId);
    cloudAbortByWorkspaceRef.current.get(deletedId)?.abort();
    cloudAbortByWorkspaceRef.current.delete(deletedId);
    latestBundlesRef.current.delete(deletedId);

    await deleteWorkspaceCompletely(deletedId);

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
        latestBundlesRef.current.set(nextLoaded.workspace.id, nextLoaded);
        activeWorkspaceIdRef.current = nextLoaded.workspace.id;
        setBundle(nextLoaded);
        ensureProjectUiInitialized(nextLoaded);
        setActiveScreen(nextLoaded.sources.length === 0 ? 'sources' : 'review');
        return;
      }
    }
    activeWorkspaceIdRef.current = null;
    setBundle(null);
    setActiveScreen('sources');
  }, [bundle, ensureProjectUiInitialized]);

  // Source operations
  const importSource = useCallback(
    async (params: {
      title: string;
      author: string | null;
      recordedDate: string | null;
      origin: 'paste' | 'file';
      fileName: string | null;
      content: string;
    }) => {
      let targetBundle = bundle;
      if (!targetBundle) {
        targetBundle = await createBlankProject('My Handoff Project', '');
      }
      const added = await addSourceWithInitialRevision({
        workspace: targetBundle.workspace,
        existingSources: targetBundle.sources,
        ...params,
      });
      const next: WorkspaceStateBundle = {
        ...targetBundle,
        workspace: {
          ...targetBundle.workspace,
          updatedAt: new Date().toISOString(),
        },
        sources: [...targetBundle.sources, added.source],
        revisions: [...targetBundle.revisions, added.revision],
      };
      await persistWorkspace(next);
      updateProjectUi(next.workspace.id, (prev) => ({
        ...prev,
        selectedSourceId: added.source.id,
      }));
      setActiveScreen('sources');
      setNotice({
        kind: 'success',
        message: `Added "${added.source.title}" (Revision #1).`,
      });
      return added.source;
    },
    [bundle, createBlankProject, persistWorkspace, updateProjectUi],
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
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const replaced = await replaceSourceWithNewRevision({
        state: bundle,
        ...params,
      });
      await persistWorkspace(replaced.nextState);

      const firstInvalidated = replaced.invalidatedRecordIds[0] ?? null;
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        selectedSourceId: params.sourceId,
        reviewTab: replaced.invalidatedRecordIds.length > 0 ? 'needs_review' : prev.reviewTab,
        selectedRecordId: firstInvalidated ?? prev.selectedRecordId,
        // Changing source invalidates any un-sent cloud approval
        cloudDraft: {
          ...prev.cloudDraft,
          approvedPacket: null,
        },
      }));
      if (replaced.invalidatedRecordIds.length > 0) {
        setActiveScreen('review');
      }
      setNotice({
        kind: 'warning',
        message:
          replaced.invalidatedRecordIds.length > 0
            ? `Saved Revision #${replaced.newRevision.revisionNumber}. ${replaced.invalidatedRecordIds.length} item${replaced.invalidatedRecordIds.length === 1 ? '' : 's'} moved to Needs review.`
            : `Saved Revision #${replaced.newRevision.revisionNumber}.`,
      });
    },
    [bundle, persistWorkspace, updateProjectUi],
  );

  const deleteSource = useCallback(
    async (sourceId: string) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const next = deleteSourceConservatively({
        state: bundle,
        sourceId,
      });
      await persistWorkspace(next);
      const nextActiveSource =
        next.sources.find((s) => s.status === 'active')?.id ?? null;
      const hasNeedsReview = next.records.some((r) => r.lifecycleState === 'needs_review');
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        selectedSourceId:
          prev.selectedSourceId === sourceId ? nextActiveSource : prev.selectedSourceId,
        reviewTab: hasNeedsReview ? 'needs_review' : prev.reviewTab,
        cloudDraft: {
          ...prev.cloudDraft,
          approvedPacket: null,
        },
      }));
      setNotice({
        kind: 'warning',
        message: 'Source marked deleted. Dependent items moved to Needs review.',
      });
    },
    [bundle, persistWorkspace, updateProjectUi],
  );

  const extractSuggestionsFromSource = useCallback(
    async (sourceId: string) => {
      if (!bundle) return;
      const originWorkspaceId = bundle.workspace.id;
      if (activeExtractionsByWorkspace[originWorkspaceId]) {
        return; // Prevent duplicate concurrent submission in same project
      }
      const source = bundle.sources.find((s) => s.id === sourceId);
      if (!source || source.status !== 'active') return;
      const revision = bundle.revisions.find((r) => r.id === source.currentRevisionId);
      if (!revision) return;

      const requestId = createStableId('extreq');
      const controller = new AbortController();
      extractAbortByWorkspaceRef.current.set(originWorkspaceId, controller);
      setActiveExtractionsByWorkspace((prev) => ({
        ...prev,
        [originWorkspaceId]: {
          requestId,
          sourceId,
          revisionId: revision.id,
          progressLabel: 'Preparing chunks…',
        },
      }));
      const onlineAtStart = navigator.onLine;
      const testAdapter = getOptionalSyntheticTestAdapter();

      try {
        const report = await extractCandidatesOnDevice({
          workspaceId: originWorkspaceId,
          source,
          revision,
          existingRecords: bundle.records,
          chunkCharLimit,
          signal: controller.signal,
          runner: testAdapter?.onDeviceRunner,
          onChunkProgress: (done, total) => {
            setActiveExtractionsByWorkspace((prev) => {
              const cur = prev[originWorkspaceId];
              if (!cur || cur.requestId !== requestId) return prev;
              return {
                ...prev,
                [originWorkspaceId]: {
                  ...cur,
                  progressLabel: `Chunk ${done} of ${total}`,
                },
              };
            });
          },
          isRevisionStillCurrent: () => {
            const liveOrigin = latestBundlesRef.current.get(originWorkspaceId);
            if (!liveOrigin) return false;
            const liveSrc = liveOrigin.sources.find((s) => s.id === sourceId);
            return Boolean(
              liveSrc &&
                liveSrc.status === 'active' &&
                liveSrc.currentRevisionId === revision.id,
            );
          },
        });

        // Reload fresh origin workspace state so we never clobber concurrent user edits or leak into another project
        const latestOrigin =
          latestBundlesRef.current.get(originWorkspaceId) ??
          (await loadWorkspaceBundle(originWorkspaceId));
        if (!latestOrigin) return;

        const liveSrc = latestOrigin.sources.find((s) => s.id === sourceId);
        if (!liveSrc || liveSrc.status !== 'active' || liveSrc.currentRevisionId !== revision.id) {
          return;
        }

        const updatedOrigin: WorkspaceStateBundle = {
          ...latestOrigin,
          records: [...latestOrigin.records, ...report.extractedRecords],
        };
        await persistWorkspace(updatedOrigin);

        // Only record real hardware observation when not using synthetic test adapter
        if (!testAdapter?.onDeviceRunner) {
          await recordCapabilityObservation({
            id: createStableId('obs'),
            recordedAt: new Date().toISOString(),
            action: 'extract_source_on_device',
            requestedMode: 'ONLY_ON_DEVICE',
            observedInferenceSource: 'ON_DEVICE',
            rawSdkInferenceSource: report.rawSdkInferenceSource,
            observedCloudEgressCount: report.egress.cloudModelRequestsObserved,
            ok: true,
            latencyMs: report.latencyMs,
            onlineAtStart,
            detail: `Processed on this device (${report.rawSdkInferenceSource}): ${report.extractedRecords.length} suggestion(s) across ${report.chunksProcessed} chunk(s).`,
          });
        }
        await refreshDiagnosticsAndEnv();

        if (report.extractedRecords.length > 0) {
          updateProjectUi(originWorkspaceId, (prev) => ({
            ...prev,
            reviewTab: 'needs_review',
            selectedRecordId: report.extractedRecords[0]!.id,
          }));
          if (activeWorkspaceIdRef.current === originWorkspaceId) {
            setActiveScreen('review');
          }
        }

        if (activeWorkspaceIdRef.current === originWorkspaceId) {
          setNotice({
            kind: report.extractedRecords.length > 0 ? 'success' : 'info',
            message:
              report.extractedRecords.length > 0
                ? `${testAdapter?.onDeviceRunner ? '[Synthetic Test Adapter] ' : 'Processed on this device: '}Added ${report.extractedRecords.length} suggested item${report.extractedRecords.length === 1 ? '' : 's'} for review.`
                : 'No new items were found in this source. You can add items manually at any time.',
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!testAdapter?.onDeviceRunner) {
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
            detail: msg,
          });
          await refreshDiagnosticsAndEnv();
        }
        if (activeWorkspaceIdRef.current === originWorkspaceId) {
          setNotice({
            kind: msg.toLowerCase().includes('cancel') ? 'info' : 'error',
            message: msg,
          });
        }
      } finally {
        extractAbortByWorkspaceRef.current.delete(originWorkspaceId);
        setActiveExtractionsByWorkspace((prev) => {
          const copy = { ...prev };
          delete copy[originWorkspaceId];
          return copy;
        });
      }
    },
    [
      activeExtractionsByWorkspace,
      bundle,
      chunkCharLimit,
      persistWorkspace,
      refreshDiagnosticsAndEnv,
      updateProjectUi,
    ],
  );

  const cancelSourceExtraction = useCallback((workspaceId?: string) => {
    const targetId = workspaceId ?? activeWorkspaceIdRef.current;
    if (!targetId) return;
    extractAbortByWorkspaceRef.current.get(targetId)?.abort();
  }, []);

  // Review & Ledger operations
  const confirmRecord = useCallback(
    async (params: {
      recordId: string;
      editedStatement?: string;
      editedRationale?: string | null;
      editedQuotation?: string;
      rebindSourceId?: string;
      advanceSelection?: boolean;
    }) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const rec = bundle.records.find((r) => r.id === params.recordId);
      if (!rec) return;

      const targetSourceId = params.rebindSourceId ?? rec.sourceId;
      const targetSource = sourcesById.get(targetSourceId);
      const targetRev = targetSource
        ? revisionsById.get(targetSource.currentRevisionId)
        : undefined;
      if (!targetSource || !targetRev) {
        throw new Error(
          'Supporting source is deleted or missing. Attach an active source passage or reject this item.',
        );
      }

      const updated = acceptEvidenceRecord({
        record: rec,
        actorLabel,
        editedStatement: params.editedStatement,
        editedRationale: params.editedRationale,
        editedQuotation: params.editedQuotation,
        sourceForValidation: targetSource,
        revisionForValidation: targetRev,
      });

      const nextRecords = bundle.records.map((r) => (r.id === rec.id ? updated : r));
      await persistWorkspace({
        ...bundle,
        records: nextRecords,
      });

      // Preserve sensible selection: if user was in Needs review and item moved to Confirmed,
      // select the next item in Needs review if one exists, otherwise keep the confirmed item selected.
      updateProjectUi(wsId, (prev) => {
        let nextSelected = rec.id;
        if (params.advanceSelection && prev.reviewTab === 'needs_review') {
          const remainingQueue = nextRecords.filter(
            (r) =>
              r.id !== rec.id &&
              (r.lifecycleState === 'needs_review' || r.lifecycleState === 'proposed'),
          );
          if (remainingQueue[0]) {
            nextSelected = remainingQueue[0].id;
          }
        }
        return {
          ...prev,
          selectedRecordId: nextSelected,
          cloudDraft: {
            ...prev.cloudDraft,
            approvedPacket: null,
          },
        };
      });
    },
    [actorLabel, bundle, persistWorkspace, revisionsById, sourcesById, updateProjectUi],
  );

  const editRecord = useCallback(
    async (params: {
      recordId: string;
      statement: string;
      rationale: string | null;
      quotation: string;
      confirmAsWell: boolean;
      rebindSourceId?: string;
    }) => {
      if (!bundle) return;
      if (params.confirmAsWell) {
        await confirmRecord({
          recordId: params.recordId,
          editedStatement: params.statement,
          editedRationale: params.rationale,
          editedQuotation: params.quotation,
          rebindSourceId: params.rebindSourceId,
        });
        return;
      }
      const rec = bundle.records.find((r) => r.id === params.recordId);
      if (!rec) return;
      const rev = revisionsById.get(rec.sourceRevisionId);
      if (!rev) {
        throw new Error('Missing supporting revision for record.');
      }
      const updated = editRecordWithoutConfirming({
        record: rec,
        statement: params.statement,
        rationale: params.rationale,
        quotation: params.quotation,
        revision: rev,
      });
      await persistWorkspace({
        ...bundle,
        records: bundle.records.map((r) => (r.id === rec.id ? updated : r)),
      });
      updateProjectUi(bundle.workspace.id, (prev) => ({
        ...prev,
        cloudDraft: { ...prev.cloudDraft, approvedPacket: null },
      }));
    },
    [bundle, confirmRecord, persistWorkspace, revisionsById, updateProjectUi],
  );

  const transitionRecord = useCallback(
    async (
      recordId: string,
      targetState: 'rejected' | 'unresolved' | 'proposed',
    ) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const rec = bundle.records.find((r) => r.id === recordId);
      if (!rec) return;

      const updated = transitionRecordLifecycle({
        record: rec,
        targetState,
      });
      const nextRecords = bundle.records.map((r) => (r.id === recordId ? updated : r));
      await persistWorkspace({
        ...bundle,
        records: nextRecords,
      });

      updateProjectUi(wsId, (prev) => {
        let nextSelected = prev.selectedRecordId;
        if (prev.selectedRecordId === recordId && prev.reviewTab === 'needs_review') {
          const remaining = nextRecords.filter(
            (r) =>
              r.id !== recordId &&
              (r.lifecycleState === 'needs_review' || r.lifecycleState === 'proposed'),
          );
          nextSelected = remaining[0]?.id ?? recordId;
        }
        // Remove from cloud selection if no longer accepted, WITHOUT auto-selecting unrelated items
        const filteredSelectedCloudIds = prev.cloudDraft.selectedRecordIds.filter(
          (id) => id !== recordId,
        );
        return {
          ...prev,
          selectedRecordId: nextSelected,
          cloudDraft: {
            ...prev.cloudDraft,
            selectedRecordIds: filteredSelectedCloudIds,
            approvedPacket: null,
          },
        };
      });
    },
    [bundle, persistWorkspace, updateProjectUi],
  );

  const supersedeRecord = useCallback(
    async (params: { priorRecordId: string; replacementRecordId: string }) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const nextRecords = supersedePriorRecord({
        records: bundle.records,
        priorRecordId: params.priorRecordId,
        replacementRecordId: params.replacementRecordId,
        actorLabel,
        sources: bundle.sources,
        revisions: bundle.revisions,
      });
      await persistWorkspace({
        ...bundle,
        records: nextRecords,
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        selectedRecordId: params.replacementRecordId,
        comparison: null,
        cloudDraft: {
          ...prev.cloudDraft,
          selectedRecordIds: prev.cloudDraft.selectedRecordIds.filter(
            (id) => id !== params.priorRecordId,
          ),
          approvedPacket: null,
        },
      }));
      setNotice({
        kind: 'success',
        message: 'Confirmed replacement decision and moved prior record to History as Superseded.',
      });
    },
    [actorLabel, bundle, persistWorkspace, updateProjectUi],
  );

  const resolveComparisonKeepOneRejectOther = useCallback(
    async (params: { keepRecordId: string; rejectRecordId: string }) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const keepRec = bundle.records.find((r) => r.id === params.keepRecordId);
      const rejectRec = bundle.records.find((r) => r.id === params.rejectRecordId);
      if (!keepRec || !rejectRec) return;

      let updatedKeep = keepRec;
      if (keepRec.lifecycleState !== 'accepted') {
        const keepSrc = sourcesById.get(keepRec.sourceId);
        const keepRev = keepSrc ? revisionsById.get(keepSrc.currentRevisionId) : undefined;
        updatedKeep = acceptEvidenceRecord({
          record: keepRec,
          actorLabel,
          sourceForValidation: keepSrc,
          revisionForValidation: keepRev!,
        });
      }
      const updatedReject = transitionRecordLifecycle({
        record: rejectRec,
        targetState: 'rejected',
      });

      const nextRecords = bundle.records.map((r) => {
        if (r.id === updatedKeep.id) return updatedKeep;
        if (r.id === updatedReject.id) return updatedReject;
        return r;
      });
      await persistWorkspace({
        ...bundle,
        records: nextRecords,
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        selectedRecordId: updatedKeep.id,
        comparison: null,
        cloudDraft: {
          ...prev.cloudDraft,
          selectedRecordIds: prev.cloudDraft.selectedRecordIds.filter(
            (id) => id !== updatedReject.id,
          ),
          approvedPacket: null,
        },
      }));
      setNotice({
        kind: 'success',
        message: 'Kept confirmed item and moved the conflicting suggestion to Rejected.',
      });
    },
    [actorLabel, bundle, persistWorkspace, revisionsById, sourcesById, updateProjectUi],
  );

  const resolveComparisonLeaveUnresolved = useCallback(
    async (params: { recordAId: string; recordBId: string }) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      let nextRecords = linkSuggestedConflict({
        records: bundle.records,
        recordAId: params.recordAId,
        recordBId: params.recordBId,
      });
      // Any proposed item in the pair moves to explicit 'unresolved' while keeping any confirmed decision confirmed
      nextRecords = nextRecords.map((r) => {
        if (
          (r.id === params.recordAId || r.id === params.recordBId) &&
          r.lifecycleState === 'proposed'
        ) {
          return transitionRecordLifecycle({ record: r, targetState: 'unresolved' });
        }
        return r;
      });
      await persistWorkspace({
        ...bundle,
        records: nextRecords,
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        comparison: null,
        cloudDraft: { ...prev.cloudDraft, approvedPacket: null },
      }));
      setNotice({
        kind: 'info',
        message: 'Linked both items and kept the open question in Unresolved.',
      });
    },
    [bundle, persistWorkspace, updateProjectUi],
  );

  const setTaskCompletion = useCallback(
    async (recordId: string, status: TaskCompletionState, note?: string | null) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const rec = bundle.records.find((r) => r.id === recordId);
      if (!rec) return;
      const updated = setTaskCompletionByUser({
        record: rec,
        taskStatus: status,
        actorLabel,
        note,
      });
      await persistWorkspace({
        ...bundle,
        records: bundle.records.map((r) => (r.id === recordId ? updated : r)),
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        cloudDraft: { ...prev.cloudDraft, approvedPacket: null },
      }));
    },
    [actorLabel, bundle, persistWorkspace, updateProjectUi],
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
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const src = sourcesById.get(params.sourceId);
      const rev = src ? revisionsById.get(src.currentRevisionId) : undefined;
      if (!src || !rev) {
        throw new Error('Select an active source before creating an item.');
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
        acceptImmediatelyByActor: params.confirmImmediately ? actorLabel : null,
      });
      await persistWorkspace({
        ...bundle,
        records: [...bundle.records, created],
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        reviewTab: params.confirmImmediately ? 'current' : 'needs_review',
        selectedRecordId: created.id,
        cloudDraft: { ...prev.cloudDraft, approvedPacket: null },
      }));
      setActiveScreen('review');
      return created;
    },
    [actorLabel, bundle, persistWorkspace, revisionsById, sourcesById, updateProjectUi],
  );

  // Handoff & Cloud Approval operations
  const createSnapshot = useCallback(
    async (includeCloudProposal = true): Promise<HandoffSnapshot> => {
      if (!bundle) {
        throw new Error('No active project.');
      }
      const wsId = bundle.workspace.id;
      const candidateProposal = includeCloudProposal
        ? bundle.cloudProposals.find((p) => p.workspaceId === wsId) ?? null
        : null;
      const snap = await createHandoffSnapshot({
        workspace: bundle.workspace,
        sources: bundle.sources,
        revisions: bundle.revisions,
        records: bundle.records,
        cloudProposal: candidateProposal,
      });
      await persistWorkspace({
        ...bundle,
        snapshots: [snap, ...bundle.snapshots],
      });
      updateProjectUi(wsId, (prev) => ({
        ...prev,
        selectedSnapshotId: snap.id,
      }));
      return snap;
    },
    [bundle, persistWorkspace, updateProjectUi],
  );

  const buildCurrentCloudDraft = useCallback(
    (targetBundle: WorkspaceStateBundle, draftState: ProjectCloudDraftState): OutgoingPacketDraft => {
      const sMap = new Map(targetBundle.sources.map((s) => [s.id, s]));
      const rMap = new Map(targetBundle.revisions.map((r) => [r.id, r]));
      return buildOutgoingPacketDraft({
        workspace: targetBundle.workspace,
        records: targetBundle.records,
        selectedRecordIds: new Set(draftState.selectedRecordIds),
        sourcesById: sMap,
        revisionsById: rMap,
        includeSourceTitles: draftState.includeSourceTitles,
        includeQuotations: draftState.includeQuotations,
        customInstructions: draftState.customInstructions,
        goalOverride: draftState.goalOverride,
        itemOverrides: draftState.itemOverrides,
      });
    },
    [],
  );

  const mutateCloudDraft = useCallback(
    (
      updater: (
        prev: ProjectCloudDraftState,
        eligibleIds: readonly string[],
      ) => ProjectCloudDraftState,
    ) => {
      if (!bundle) return;
      const wsId = bundle.workspace.id;
      const eligibleIds = bundle.records
        .filter(
          (r) =>
            r.lifecycleState === 'accepted' &&
            isRecordBackingEligible(r, sourcesById, revisionsById),
        )
        .map((r) => r.id);

      updateProjectUi(wsId, (prev) => ({
        ...prev,
        cloudDraft: updater(prev.cloudDraft, eligibleIds),
      }));
    },
    [bundle, revisionsById, sourcesById, updateProjectUi],
  );

  const approveCurrentCloudDraft = useCallback(async (): Promise<ApprovalPacket> => {
    if (!bundle || !currentProjectUi) {
      throw new Error('No active project.');
    }
    const wsId = bundle.workspace.id;
    const draft = buildCurrentCloudDraft(bundle, currentProjectUi.cloudDraft);
    const packet = await createApprovalPacket({
      draft,
      approvedBy: actorLabel,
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
  }, [actorLabel, buildCurrentCloudDraft, bundle, currentProjectUi, updateProjectUi]);

  const sendApprovedCloudRequest = useCallback(async () => {
    if (!bundle || !currentProjectUi?.cloudDraft.approvedPacket) return;
    const originWorkspaceId = bundle.workspace.id;
    if (cloudAbortByWorkspaceRef.current.has(originWorkspaceId)) {
      return; // Already in flight for this workspace
    }

    const packet = currentProjectUi.cloudDraft.approvedPacket;
    const baselineFingerprint = computeMaterialStateFingerprint({
      workspace: bundle.workspace,
      sources: bundle.sources,
      revisions: bundle.revisions,
      records: bundle.records,
    });

    const controller = new AbortController();
    cloudAbortByWorkspaceRef.current.set(originWorkspaceId, controller);
    updateProjectUi(originWorkspaceId, (prev) => ({
      ...prev,
      cloudDraft: {
        ...prev.cloudDraft,
        dispatchStatus: 'pending',
        dispatchError: null,
      },
    }));

    const onlineAtStart = navigator.onLine;
    const testAdapter = getOptionalSyntheticTestAdapter();

    try {
      const res = await synthesizeContinuationFromApprovedPacket({
        packet,
        signal: controller.signal,
        runner: testAdapter?.cloudRunner,
        currentDraft: () => {
          const liveWsBundle = latestBundlesRef.current.get(originWorkspaceId);
          const liveUi = projectUiRef.current[originWorkspaceId];
          if (!liveWsBundle || !liveUi) return undefined;
          return buildCurrentCloudDraft(liveWsBundle, liveUi.cloudDraft);
        },
        assertPacketStillEligible: () => {
          const liveWsBundle = latestBundlesRef.current.get(originWorkspaceId);
          if (!liveWsBundle) {
            throw new Error('Origin project was deleted before cloud dispatch.');
          }
          verifyApprovalPacketWorkspaceEligibility({
            packet,
            workspace: liveWsBundle.workspace,
            sources: liveWsBundle.sources,
            revisions: liveWsBundle.revisions,
            records: liveWsBundle.records,
          });
        },
        hasWorkspaceChangedDuringRequest: () => {
          const liveWsBundle = latestBundlesRef.current.get(originWorkspaceId);
          if (!liveWsBundle) return true;
          const nowFp = computeMaterialStateFingerprint({
            workspace: liveWsBundle.workspace,
            sources: liveWsBundle.sources,
            revisions: liveWsBundle.revisions,
            records: liveWsBundle.records,
          });
          return nowFp !== baselineFingerprint;
        },
      });

      // Strict request-origin isolation: reload originWorkspaceId from latestBundlesRef / IndexedDB,
      // NEVER append to whichever workspace happens to be open now!
      const latestOrigin =
        latestBundlesRef.current.get(originWorkspaceId) ??
        (await loadWorkspaceBundle(originWorkspaceId));
      if (!latestOrigin) {
        // Project was deleted while request was in flight; discard without resurrecting
        return;
      }

      const updatedOrigin: WorkspaceStateBundle = {
        ...latestOrigin,
        cloudProposals: [res.proposal, ...latestOrigin.cloudProposals],
      };
      await persistWorkspace(updatedOrigin);

      if (!testAdapter?.cloudRunner) {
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
          detail: `Processed in cloud (${res.proposal.modelName}, inferenceSource="${res.rawSdkInferenceSource}").`,
        });
        await refreshDiagnosticsAndEnv();
      }

      updateProjectUi(originWorkspaceId, (prev) => ({
        ...prev,
        cloudDraft: {
          ...prev.cloudDraft,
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
              ? `${testAdapter?.cloudRunner ? '[Synthetic Test Adapter] ' : ''}Cloud suggestions received (${res.proposal.modelName}). Review them in Handoff.`
              : 'Project state changed while cloud suggestions were generating; marked Needs review.',
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const wasCancelled =
        controller.signal.aborted || msg.toLowerCase().includes('cancel');

      if (!testAdapter?.cloudRunner) {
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
          detail: msg,
        });
        await refreshDiagnosticsAndEnv();
      }

      updateProjectUi(originWorkspaceId, (prev) => ({
        ...prev,
        cloudDraft: {
          ...prev.cloudDraft,
          dispatchStatus: wasCancelled ? 'cancelled' : 'failed',
          dispatchError: wasCancelled ? 'Cloud request cancelled.' : msg,
        },
      }));
    } finally {
      cloudAbortByWorkspaceRef.current.delete(originWorkspaceId);
    }
  }, [
    buildCurrentCloudDraft,
    bundle,
    currentProjectUi,
    persistWorkspace,
    refreshDiagnosticsAndEnv,
    updateProjectUi,
  ]);

  const cancelCloudSynthesis = useCallback((workspaceId?: string) => {
    const targetId = workspaceId ?? activeWorkspaceIdRef.current;
    if (!targetId) return;
    cloudAbortByWorkspaceRef.current.get(targetId)?.abort();
  }, []);

  // Local model preparation
  const prepareLocalAi = useCallback(async () => {
    setPreparingLocalModel(true);
    setPrepareProgress(0);
    setPrepareError(null);
    const onlineAtStart = navigator.onLine;
    const testAdapter = getOptionalSyntheticTestAdapter();

    try {
      const res = await prepareLocalOnDeviceModel(
        (fraction) => setPrepareProgress(Math.round(fraction * 100)),
        testAdapter?.onDeviceRunner,
      );
      if (!testAdapter?.onDeviceRunner) {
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
          detail: `On-device model prepared via initializeDeviceModel() in ${res.latencyMs}ms.`,
        });
      }
      await refreshDiagnosticsAndEnv();
      setNotice({
        kind: 'success',
        message: 'On-device AI model is ready on this device.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPrepareError(msg);
      if (!testAdapter?.onDeviceRunner) {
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
          detail: msg,
        });
      }
      await refreshDiagnosticsAndEnv();
    } finally {
      setPreparingLocalModel(false);
    }
  }, [refreshDiagnosticsAndEnv]);

  const purgeQuarantinedProposals = useCallback(async () => {
    await clearQuarantinedLegacyProposals();
    await refreshDiagnosticsAndEnv();
    setNotice({
      kind: 'info',
      message: 'Cleared quarantined legacy items.',
    });
  }, [refreshDiagnosticsAndEnv]);

  return {
    workspaces,
    bundle,
    loadingStorage,
    storageError,
    dismissStorageError: () => setStorageError(null),
    lastSavedAt,
    savingInFlight,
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
    updateCurrentProjectUi: (updater: (prev: ProjectUiState) => ProjectUiState) => {
      if (bundle) {
        updateProjectUi(bundle.workspace.id, updater);
      }
    },
    sourcesById,
    revisionsById,
    envReport,
    hasObservedLocalExecution,
    hasObservedCloudExecution,
    preparingLocalModel,
    prepareProgress,
    prepareError,
    prepareLocalAi,
    observations,
    quarantinedCount,
    purgeQuarantinedProposals,
    refreshDiagnosticsAndEnv,
    currentExtraction: bundle
      ? activeExtractionsByWorkspace[bundle.workspace.id] ?? null
      : null,
    createBlankProject,
    loadSampleProject,
    switchWorkspace,
    renameCurrentProject,
    updateProjectGoal,
    deleteCurrentProject,
    importSource,
    replaceSource,
    deleteSource,
    extractSuggestionsFromSource,
    cancelSourceExtraction,
    confirmRecord,
    editRecord,
    transitionRecord,
    supersedeRecord,
    resolveComparisonKeepOneRejectOther,
    resolveComparisonLeaveUnresolved,
    setTaskCompletion,
    createManualItem,
    createSnapshot,
    buildCurrentCloudDraft,
    mutateCloudDraft,
    approveCurrentCloudDraft,
    sendApprovedCloudRequest,
    cancelCloudSynthesis,
  };
}
