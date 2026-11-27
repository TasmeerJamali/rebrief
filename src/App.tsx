import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Beaker,
  CheckCircle2,
  Cpu,
  FolderPlus,
  Layers,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
  deleteSourceConservatively,
  replaceSourceWithNewRevision,
  setTaskCompletionByUser,
  supersedePriorRecord,
  transitionRecordLifecycle,
  type WorkspaceStateBundle,
} from './domain/ledger';
import { createHandoffSnapshot } from './domain/handoff';
import { createSyntheticSampleWorkspaceBundle } from './domain/sampleData';
import { INPUT_BUDGET } from './domain/limits';
import { createStableId } from './domain/crypto';
import type {
  ApprovalPacket,
  EvidenceRecordType,
  HandoffSnapshot,
  OutgoingPacketDraft,
  TaskCompletionState,
  Workspace,
} from './domain/types';
import {
  deleteWorkspaceCompletely,
  listWorkspaces,
  loadWorkspaceBundle,
  recordCapabilityObservation,
  saveWorkspaceBundle,
} from './storage/indexedDbStore';
import { inspectBrowserAndModelCapabilities } from './ai/firebaseRuntime';
import { extractCandidatesOnDevice } from './ai/onDeviceExtractor';
import { synthesizeContinuationFromApprovedPacket } from './ai/cloudSynthesizer';
import { CapabilityGatePanel } from './components/CapabilityGatePanel';
import { SourceRail } from './components/SourceRail';
import { DecisionLedger } from './components/DecisionLedger';
import { EvidenceDrawer } from './components/EvidenceDrawer';
import { HandoffWorkspacePanel } from './components/HandoffWorkspacePanel';

type TopWorkspaceMode = 'workspace' | 'handoff' | 'diagnostics';

export const App: React.FC = () => {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [bundle, setBundle] = useState<WorkspaceStateBundle | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    kind: 'info' | 'ok' | 'error';
    text: string;
  } | null>(null);

  const [viewMode, setViewMode] = useState<TopWorkspaceMode>('workspace');
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [comparisonRecordId, setComparisonRecordId] = useState<string | null>(null);
  const [manualPrefill, setManualPrefill] = useState<{
    sourceId: string;
    quote: string;
  } | null>(null);

  const [actorLabel, setActorLabel] = useState('Project Owner');
  const [chunkCharLimit, setChunkCharLimit] = useState<number>(
    INPUT_BUDGET.DEFAULT_ON_DEVICE_CHUNK_CHARS,
  );

  // Runtime environment state
  const [localAiReady, setLocalAiReady] = useState(false);
  const [cloudConfigured, setCloudConfigured] = useState(false);
  const [online, setOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  // In-flight AI request tracking & cancellation
  const [extractingSourceId, setExtractingSourceId] = useState<string | null>(null);
  const [extractionProgressLabel, setExtractionProgressLabel] = useState<string | null>(
    null,
  );
  const extractAbortRef = useRef<AbortController | null>(null);

  const [runningCloudSynthesis, setRunningCloudSynthesis] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const cloudAbortRef = useRef<AbortController | null>(null);

  // Live ref to detect source mutations while async AI calls are in flight
  const latestBundleRef = useRef<WorkspaceStateBundle | null>(null);
  latestBundleRef.current = bundle;

  const refreshCapabilitySummary = useCallback(async () => {
    const cap = await inspectBrowserAndModelCapabilities();
    setLocalAiReady(cap.availability === 'available');
    setCloudConfigured(cap.cloudConfigured);
    setOnline(cap.online);
  }, []);

  const persistAndSetBundle = useCallback(async (nextBundle: WorkspaceStateBundle) => {
    await saveWorkspaceBundle(nextBundle);
    setBundle(nextBundle);
    latestBundleRef.current = nextBundle;
    const allWs = await listWorkspaces();
    setWorkspaces(allWs);
  }, []);

  // Initial load from IndexedDB
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await refreshCapabilitySummary();
        const existing = await listWorkspaces();
        if (!mounted) return;
        setWorkspaces(existing);
        if (existing[0]) {
          const loaded = await loadWorkspaceBundle(existing[0].id);
          if (mounted && loaded) {
            setBundle(loaded);
            setSelectedSourceId(loaded.sources.find((s) => s.status === 'active')?.id ?? null);
          }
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

    const onNetChange = () => setOnline(navigator.onLine);
    window.addEventListener('online', onNetChange);
    window.addEventListener('offline', onNetChange);
    return () => {
      mounted = false;
      window.removeEventListener('online', onNetChange);
      window.removeEventListener('offline', onNetChange);
    };
  }, [refreshCapabilitySummary]);

  const sourcesById = useMemo(
    () => new Map((bundle?.sources ?? []).map((s) => [s.id, s])),
    [bundle?.sources],
  );

  const revisionsById = useMemo(
    () => new Map((bundle?.revisions ?? []).map((r) => [r.id, r])),
    [bundle?.revisions],
  );

  const handleLoadSyntheticSample = async (preseedReviewedLedger: boolean) => {
    setStorageError(null);
    try {
      const sampleBundle = await createSyntheticSampleWorkspaceBundle({
        preseedReviewedLedger,
      });
      await persistAndSetBundle(sampleBundle);
      setSelectedSourceId(sampleBundle.sources[1]?.id ?? sampleBundle.sources[0]?.id ?? null);
      setSelectedRecordId(sampleBundle.records[1]?.id ?? null);
      setComparisonRecordId(null);
      setViewMode('workspace');
      setStatusBanner({
        kind: 'ok',
        text: preseedReviewedLedger
          ? 'Loaded synthetic TrailBeacon sample workspace (Sources A–D) with pre-seeded conflict & task ledger.'
          : 'Loaded synthetic TrailBeacon sample sources (Sources A–D) with empty ledger ready for fresh extraction.',
      });
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateBlankWorkspace = async () => {
    const ws = createWorkspace({
      name: `Session Workspace ${workspaces.length + 1}`,
      goal: '',
      isSampleWorkspace: false,
    });
    const emptyBundle: WorkspaceStateBundle = {
      workspace: ws,
      sources: [],
      revisions: [],
      records: [],
      snapshots: [],
      cloudProposals: [],
    };
    await persistAndSetBundle(emptyBundle);
    setSelectedSourceId(null);
    setSelectedRecordId(null);
    setComparisonRecordId(null);
    setViewMode('workspace');
    setStatusBanner({
      kind: 'info',
      text: `Created local workspace "${ws.name}". Import pasted text or UTF-8 .txt/.md files to begin.`,
    });
  };

  const handleSwitchWorkspace = async (workspaceId: string) => {
    if (!workspaceId) return;
    const loaded = await loadWorkspaceBundle(workspaceId);
    if (loaded) {
      setBundle(loaded);
      setSelectedSourceId(loaded.sources.find((s) => s.status === 'active')?.id ?? null);
      setSelectedRecordId(null);
      setComparisonRecordId(null);
    }
  };

  const handleDeleteCurrentWorkspace = async () => {
    if (!bundle) return;
    await deleteWorkspaceCompletely(bundle.workspace.id);
    const remaining = await listWorkspaces();
    setWorkspaces(remaining);
    if (remaining[0]) {
      const next = await loadWorkspaceBundle(remaining[0].id);
      setBundle(next);
      setSelectedSourceId(next?.sources.find((s) => s.status === 'active')?.id ?? null);
    } else {
      setBundle(null);
      setSelectedSourceId(null);
    }
    setSelectedRecordId(null);
  };

  // Source actions
  const handleImportSource = async (params: {
    title: string;
    author: string | null;
    recordedDate: string | null;
    origin: 'paste' | 'file';
    fileName: string | null;
    content: string;
  }) => {
    if (!bundle) return;
    const added = await addSourceWithInitialRevision({
      workspace: bundle.workspace,
      existingSources: bundle.sources,
      ...params,
    });
    const next: WorkspaceStateBundle = {
      ...bundle,
      workspace: { ...bundle.workspace, updatedAt: new Date().toISOString() },
      sources: [...bundle.sources, added.source],
      revisions: [...bundle.revisions, added.revision],
    };
    await persistAndSetBundle(next);
    setSelectedSourceId(added.source.id);
    setStatusBanner({
      kind: 'ok',
      text: `Saved "${added.source.title}" (Rev #1, ${added.revision.charCount.toLocaleString()} chars) to IndexedDB.`,
    });
  };

  const handleReplaceSource = async (params: {
    sourceId: string;
    title: string;
    author: string | null;
    recordedDate: string | null;
    fileName: string | null;
    content: string;
    changeSummary: string | null;
  }) => {
    if (!bundle) return;
    const replaced = await replaceSourceWithNewRevision({
      state: bundle,
      ...params,
    });
    await persistAndSetBundle(replaced.nextState);
    setSelectedSourceId(params.sourceId);
    setViewMode('workspace');
    setStatusBanner({
      kind: 'info',
      text: `Replaced source with Revision #${replaced.newRevision.revisionNumber}. Marked ${replaced.invalidatedRecordIds.length} dependent record(s) and ${replaced.invalidatedSnapshotIds.length} stored handoff(s) as Needs Review.`,
    });
  };

  const handleDeleteSource = async (sourceId: string) => {
    if (!bundle) return;
    const next = deleteSourceConservatively({
      state: bundle,
      sourceId,
    });
    await persistAndSetBundle(next);
    if (selectedSourceId === sourceId) {
      setSelectedSourceId(next.sources.find((s) => s.status === 'active')?.id ?? null);
    }
    setStatusBanner({
      kind: 'info',
      text: 'Deleted source and marked dependent records and snapshots as Needs Review.',
    });
  };

  const handleExtractSourceOnDevice = async (sourceId: string) => {
    if (!bundle) return;
    const source = sourcesById.get(sourceId);
    if (!source || source.status !== 'active') return;
    const revision = revisionsById.get(source.currentRevisionId);
    if (!revision) return;

    const controller = new AbortController();
    extractAbortRef.current = controller;
    setExtractingSourceId(sourceId);
    setExtractionProgressLabel('Starting…');
    const onlineAtStart = navigator.onLine;

    try {
      const report = await extractCandidatesOnDevice({
        workspaceId: bundle.workspace.id,
        source,
        revision,
        existingRecords: bundle.records,
        chunkCharLimit,
        signal: controller.signal,
        onChunkProgress: (done, total) => {
          setExtractionProgressLabel(`${done}/${total}`);
        },
        isRevisionStillCurrent: () => {
          const live = latestBundleRef.current?.sources.find((s) => s.id === sourceId);
          return Boolean(
            live && live.status === 'active' && live.currentRevisionId === revision.id,
          );
        },
      });

      const currentBundle = latestBundleRef.current;
      if (!currentBundle) return;

      const next: WorkspaceStateBundle = {
        ...currentBundle,
        records: [...currentBundle.records, ...report.extractedRecords],
      };
      await persistAndSetBundle(next);
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'extract_source_on_device',
        requestedMode: 'ONLY_ON_DEVICE',
        observedInferenceSource: 'ON_DEVICE',
        rawSdkInferenceSource: report.rawSdkInferenceSource,
        ok: true,
        latencyMs: report.latencyMs,
        onlineAtStart,
        detail: `Extracted ${report.extractedRecords.length} candidate(s) across ${report.chunksProcessed} chunk(s); inferenceSource="${report.rawSdkInferenceSource}".`,
      });
      setStatusBanner({
        kind: 'ok',
        text: `Observed ON_DEVICE (${report.rawSdkInferenceSource}): extracted ${report.extractedRecords.length} proposed candidate(s) in ${report.latencyMs}ms. Review and confirm in the ledger.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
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
      setStatusBanner({
        kind: 'error',
        text: msg,
      });
    } finally {
      setExtractingSourceId(null);
      setExtractionProgressLabel(null);
      extractAbortRef.current = null;
    }
  };

  // Ledger actions
  const handleAcceptRecord = async (params: {
    recordId: string;
    editedStatement?: string;
    editedRationale?: string | null;
    editedQuotation?: string;
    relinkToCurrentRevision?: boolean;
  }) => {
    if (!bundle) return;
    const rec = bundle.records.find((r) => r.id === params.recordId);
    if (!rec) return;
    const src = sourcesById.get(rec.sourceId);
    const targetRev =
      params.relinkToCurrentRevision && src
        ? revisionsById.get(src.currentRevisionId)
        : revisionsById.get(rec.sourceRevisionId);
    if (!targetRev) return;

    const updated = acceptEvidenceRecord({
      record: rec,
      actorLabel,
      editedStatement: params.editedStatement,
      editedRationale: params.editedRationale,
      editedQuotation: params.editedQuotation,
      revisionForValidation: targetRev,
    });

    await persistAndSetBundle({
      ...bundle,
      records: bundle.records.map((r) => (r.id === rec.id ? updated : r)),
    });
  };

  const handleSupersedePrior = async (params: {
    priorRecordId: string;
    replacementRecordId: string;
  }) => {
    if (!bundle) return;
    const nextRecords = supersedePriorRecord({
      records: bundle.records,
      priorRecordId: params.priorRecordId,
      replacementRecordId: params.replacementRecordId,
      actorLabel,
    });
    await persistAndSetBundle({
      ...bundle,
      records: nextRecords,
    });
    setStatusBanner({
      kind: 'ok',
      text: 'Confirmed current decision and marked prior accepted record as Superseded (history preserved).',
    });
  };

  const handleTransitionRecord = async (
    recordId: string,
    target: 'rejected' | 'unresolved' | 'proposed',
  ) => {
    if (!bundle) return;
    const rec = bundle.records.find((r) => r.id === recordId);
    if (!rec) return;
    const updated = transitionRecordLifecycle({ record: rec, targetState: target });
    await persistAndSetBundle({
      ...bundle,
      records: bundle.records.map((r) => (r.id === recordId ? updated : r)),
    });
  };

  const handleSetTaskCompletion = async (
    recordId: string,
    status: TaskCompletionState,
    note?: string | null,
  ) => {
    if (!bundle) return;
    const rec = bundle.records.find((r) => r.id === recordId);
    if (!rec) return;
    const updated = setTaskCompletionByUser({
      record: rec,
      taskStatus: status,
      actorLabel,
      note,
    });
    await persistAndSetBundle({
      ...bundle,
      records: bundle.records.map((r) => (r.id === recordId ? updated : r)),
    });
  };

  const handleCreateManualRecord = async (params: {
    type: EvidenceRecordType;
    statement: string;
    rationale: string | null;
    sourceId: string;
    quotation: string;
    taskStatus: TaskCompletionState;
    acceptImmediately: boolean;
  }) => {
    if (!bundle) return;
    const src = sourcesById.get(params.sourceId);
    if (!src) return;
    const rev = revisionsById.get(src.currentRevisionId);
    if (!rev) return;

    const created = createManualRecord({
      workspaceId: bundle.workspace.id,
      type: params.type,
      statement: params.statement,
      rationale: params.rationale,
      source: src,
      revision: rev,
      quotation: params.quotation,
      taskStatus: params.taskStatus,
      acceptImmediatelyByActor: params.acceptImmediately ? actorLabel : null,
    });

    await persistAndSetBundle({
      ...bundle,
      records: [...bundle.records, created],
    });
    setSelectedRecordId(created.id);
  };

  // Handoff & Cloud Synthesis actions
  const handleUpdateGoal = async (nextGoal: string) => {
    if (!bundle) return;
    await persistAndSetBundle({
      ...bundle,
      workspace: {
        ...bundle.workspace,
        goal: nextGoal.trim(),
        updatedAt: new Date().toISOString(),
      },
    });
    setStatusBanner({ kind: 'ok', text: 'Updated workspace project goal.' });
  };

  const handleCreateSnapshot = async (
    includeCloudProposal: boolean,
  ): Promise<HandoffSnapshot> => {
    if (!bundle) {
      throw new Error('No active workspace.');
    }
    const latestProposal = includeCloudProposal ? bundle.cloudProposals[0] ?? null : null;
    const snap = await createHandoffSnapshot({
      workspace: bundle.workspace,
      sources: bundle.sources,
      revisions: bundle.revisions,
      records: bundle.records,
      cloudProposal: latestProposal,
    });
    await persistAndSetBundle({
      ...bundle,
      snapshots: [snap, ...bundle.snapshots],
    });
    setStatusBanner({
      kind: snap.freshness === 'current' ? 'ok' : 'info',
      text:
        snap.freshness === 'current'
          ? `Created current handoff snapshot ${snap.id}. Ready for local Markdown and JSON export.`
          : `Created handoff snapshot ${snap.id} marked NEEDS REVIEW because workspace has unreviewed changes.`,
    });
    return snap;
  };

  const handleRunCloudSynthesis = async (
    packet: ApprovalPacket,
    currentDraft: OutgoingPacketDraft,
  ) => {
    if (!bundle) return;
    setCloudError(null);
    setRunningCloudSynthesis(true);
    const controller = new AbortController();
    cloudAbortRef.current = controller;
    const onlineAtStart = navigator.onLine;

    // Capture baseline source revision fingerprint before starting cloud call
    const baselineRevisionsKey = bundle.sources
      .map((s) => `${s.id}:${s.status}:${s.currentRevisionId}`)
      .join('|');

    try {
      const res = await synthesizeContinuationFromApprovedPacket({
        packet,
        currentDraft,
        signal: controller.signal,
        hasWorkspaceChangedDuringRequest: () => {
          const live = latestBundleRef.current;
          if (!live) return true;
          const nowKey = live.sources
            .map((s) => `${s.id}:${s.status}:${s.currentRevisionId}`)
            .join('|');
          return nowKey !== baselineRevisionsKey;
        },
      });

      const liveBundle = latestBundleRef.current;
      if (!liveBundle) return;

      await persistAndSetBundle({
        ...liveBundle,
        cloudProposals: [res.proposal, ...liveBundle.cloudProposals],
      });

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
        detail: `Cloud synthesis completed (${res.proposal.modelName}); inferenceSource="${res.rawSdkInferenceSource}".`,
      });

      setStatusBanner({
        kind: 'ok',
        text: `Observed IN_CLOUD (${res.rawSdkInferenceSource}): received advisory continuation proposal in ${res.latencyMs}ms.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudError(msg);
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
    } finally {
      setRunningCloudSynthesis(false);
      cloudAbortRef.current = null;
    }
  };

  const selectedRecord =
    bundle?.records.find((r) => r.id === selectedRecordId) ?? null;
  const comparisonRecord =
    bundle?.records.find((r) => r.id === comparisonRecordId) ?? null;
  const selectedSource =
    (selectedSourceId ? sourcesById.get(selectedSourceId) : null) ?? null;

  const needsReviewCount =
    bundle?.records.filter((r) => r.lifecycleState === 'needs_review').length ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <span className="brand-mark" aria-hidden="true">
            R
          </span>
          <div>
            <h1>Rebrief</h1>
            <p className="tagline">Review what changed before your next AI session.</p>
          </div>
        </div>

        <nav className="primary-nav" aria-label="Primary Workspace Views">
          <button
            type="button"
            className={`nav-pill ${viewMode === 'workspace' ? 'nav-pill-active' : ''}`}
            onClick={() => setViewMode('workspace')}
            data-testid="nav-workspace-btn"
          >
            <Layers size={15} aria-hidden="true" />
            Review Workspace
            {needsReviewCount > 0 && (
              <span className="nav-alert-count" data-testid="nav-needs-review-count">
                ! {needsReviewCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className={`nav-pill ${viewMode === 'handoff' ? 'nav-pill-active' : ''}`}
            onClick={() => setViewMode('handoff')}
            data-testid="nav-handoff-btn"
          >
            <CheckCircle2 size={15} aria-hidden="true" />
            Prepare Handoff &amp; Export
            {bundle && bundle.snapshots.length > 0 && (
              <span className="nav-subtle-count">({bundle.snapshots.length})</span>
            )}
          </button>

          <button
            type="button"
            className={`nav-pill ${viewMode === 'diagnostics' ? 'nav-pill-active' : ''}`}
            onClick={() => setViewMode('diagnostics')}
            data-testid="nav-diagnostics-btn"
          >
            <Activity size={15} aria-hidden="true" />
            Capability Gate &amp; Diagnostics
          </button>
        </nav>

        <div className="topbar-right">
          <span
            className={`readiness-chip ${localAiReady ? 'chip-ready' : 'chip-manual'}`}
            title="On-device Chrome Prompt API status"
            data-testid="header-local-ai-chip"
          >
            <Cpu size={13} aria-hidden="true" />
            {localAiReady ? 'Local AI Ready' : 'Local AI Unprepared'}
          </span>

          <span
            className={`readiness-chip ${online ? 'chip-neutral' : 'chip-offline'}`}
            data-testid="header-network-chip"
          >
            {online ? (
              <>
                <Wifi size={13} aria-hidden="true" /> Online
              </>
            ) : (
              <>
                <WifiOff size={13} aria-hidden="true" /> Offline Mode
              </>
            )}
          </span>

          <label className="actor-input-wrap" title="Recorded on human confirmations">
            <span className="sr-only">Reviewer label</span>
            <input
              type="text"
              value={actorLabel}
              onChange={(e) => setActorLabel(e.target.value)}
              aria-label="Reviewer confirmation label"
              className="actor-input"
              data-testid="actor-label-input"
            />
          </label>
        </div>
      </header>

      {/* Sub-bar: Workspace Selector & Sample Loader */}
      <div className="workspace-bar">
        <div className="workspace-selector-group">
          {workspaces.length > 0 && bundle && (
            <select
              value={bundle.workspace.id}
              onChange={(e) => void handleSwitchWorkspace(e.target.value)}
              aria-label="Select active workspace"
              className="workspace-select"
              data-testid="workspace-switcher-select"
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} {w.isSampleWorkspace ? '[Sample]' : ''}
                </option>
              ))}
            </select>
          )}

          {bundle?.workspace.isSampleWorkspace && (
            <span className="sample-disclosure-badge" data-testid="sample-workspace-badge">
              <Beaker size={13} aria-hidden="true" />
              SYNTHETIC SAMPLE DATA (Fictional Project)
            </span>
          )}
        </div>

        <div className="workspace-actions-group">
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => void handleLoadSyntheticSample(true)}
            data-testid="load-sample-reviewed-btn"
          >
            <Beaker size={13} aria-hidden="true" />
            Load Synthetic Sample (A–D)
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => void handleLoadSyntheticSample(false)}
            data-testid="load-sample-raw-btn"
          >
            Load Sample Sources Only
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => void handleCreateBlankWorkspace()}
            data-testid="new-blank-workspace-btn"
          >
            <FolderPlus size={13} aria-hidden="true" />
            New Blank Workspace
          </button>
          {bundle && (
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => void handleDeleteCurrentWorkspace()}
              data-testid="delete-workspace-btn"
            >
              Delete Workspace
            </button>
          )}
        </div>
      </div>

      {storageError && (
        <div className="global-banner banner-error" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{storageError}</span>
        </div>
      )}

      {statusBanner && (
        <div
          className={`global-banner banner-${statusBanner.kind}`}
          role="status"
          data-testid="global-status-banner"
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => setStatusBanner(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {loadingStorage ? (
        <main className="onboarding-empty">
          <p>Opening local IndexedDB workspace…</p>
        </main>
      ) : viewMode === 'diagnostics' ? (
        <main className="gate-only-main">
          <CapabilityGatePanel
            chunkCharLimit={chunkCharLimit}
            onChangeChunkCharLimit={setChunkCharLimit}
            onLocalReadyChange={(ready) => {
              setLocalAiReady(ready);
              void refreshCapabilitySummary();
            }}
          />
        </main>
      ) : !bundle ? (
        <main className="onboarding-empty" data-testid="welcome-empty-state">
          <div className="welcome-card">
            <span className="eyebrow-tag">Privacy-First Session Handoff</span>
            <h2>Start a Handoff Review Workspace</h2>
            <p className="muted-copy">
              Import messy coding chats, architecture revisions, and progress notes into
              local IndexedDB. Extract candidates on-device with{' '}
              <code>ONLY_ON_DEVICE</code>, inspect exact supporting passages, prevent
              tentative brainstorms from silently overriding confirmed decisions, and
              review every byte before optional <code>ONLY_IN_CLOUD</code> synthesis.
            </p>
            <div className="welcome-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleLoadSyntheticSample(true)}
                data-testid="welcome-load-sample-btn"
              >
                <Beaker size={16} aria-hidden="true" />
                Load Synthetic Sample Project (Sources A–D)
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handleCreateBlankWorkspace()}
                data-testid="welcome-new-workspace-btn"
              >
                <FolderPlus size={16} aria-hidden="true" />
                Create Blank Workspace
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setViewMode('diagnostics')}
              >
                Open Capability Gate First
              </button>
            </div>
          </div>
        </main>
      ) : viewMode === 'handoff' ? (
        <main className="handoff-layout-main">
          <HandoffWorkspacePanel
            workspace={bundle.workspace}
            sources={bundle.sources}
            sourcesById={sourcesById}
            revisionsById={revisionsById}
            records={bundle.records}
            snapshots={bundle.snapshots}
            latestCloudProposal={bundle.cloudProposals[0] ?? null}
            actorLabel={actorLabel}
            cloudConfigured={cloudConfigured}
            runningCloudSynthesis={runningCloudSynthesis}
            cloudError={cloudError}
            onUpdateGoal={handleUpdateGoal}
            onCreateHandoffSnapshot={handleCreateSnapshot}
            onRunCloudSynthesis={handleRunCloudSynthesis}
            onCancelCloudSynthesis={() => cloudAbortRef.current?.abort()}
          />
        </main>
      ) : (
        <main className="three-pane-workspace" data-testid="three-pane-workspace">
          <SourceRail
            isSampleWorkspace={bundle.workspace.isSampleWorkspace}
            sources={bundle.sources}
            revisionsById={revisionsById}
            records={bundle.records}
            selectedSourceId={selectedSourceId}
            localAiReady={localAiReady}
            extractingSourceId={extractingSourceId}
            extractionProgressLabel={extractionProgressLabel}
            onSelectSource={(id) => {
              setSelectedSourceId(id);
              setSelectedRecordId(null);
              setComparisonRecordId(null);
            }}
            onImportSource={handleImportSource}
            onReplaceSource={handleReplaceSource}
            onDeleteSource={handleDeleteSource}
            onExtractSourceOnDevice={handleExtractSourceOnDevice}
            onCancelExtraction={() => extractAbortRef.current?.abort()}
          />

          <DecisionLedger
            records={bundle.records}
            sources={bundle.sources}
            sourcesById={sourcesById}
            revisionsById={revisionsById}
            selectedRecordId={selectedRecordId}
            actorLabel={actorLabel}
            manualPrefill={manualPrefill}
            onClearManualPrefill={() => setManualPrefill(null)}
            onSelectRecord={(recId) => {
              setSelectedRecordId(recId);
              setComparisonRecordId(null);
            }}
            onCompareConflict={(aId, bId) => {
              setSelectedRecordId(aId);
              setComparisonRecordId(bId);
            }}
            onAcceptRecord={handleAcceptRecord}
            onSupersedePriorRecord={handleSupersedePrior}
            onTransitionRecord={handleTransitionRecord}
            onSetTaskCompletion={handleSetTaskCompletion}
            onCreateManualRecord={handleCreateManualRecord}
          />

          <EvidenceDrawer
            selectedRecord={selectedRecord}
            comparisonRecord={comparisonRecord}
            selectedSource={selectedSource}
            sourcesById={sourcesById}
            revisionsById={revisionsById}
            allSourceRevisions={bundle.revisions}
            onClearComparison={() => setComparisonRecordId(null)}
            onUseSelectionForManualRecord={(sourceId, selectedQuote) =>
              setManualPrefill({ sourceId, quote: selectedQuote })
            }
          />
        </main>
      )}
    </div>
  );
};
