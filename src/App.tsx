import React, { useEffect, useMemo, useState } from 'react';
import { FileText, ListChecks, Menu, Plus, ScrollText, Settings, WifiOff, X } from 'lucide-react';
import { evaluateSnapshotFreshness } from './domain/handoff';
import { INPUT_BUDGET } from './domain/limits';
import type { EvidenceRecord, Source } from './domain/types';
import {
  useRebriefController,
  type ControllerDependencies,
  type PrimaryScreen,
  type ReviewTabFilter,
} from './state/useRebriefController';
import { DropdownMenu, type DropdownMenuEntry } from './components/primitives/DropdownMenu';
import { APP_SHELL_ROOT_ID, ModalDialog } from './components/primitives/ModalDialog';
import { CloudApprovalModal } from './components/screens/CloudApprovalModal';
import { ComparisonScreen } from './components/screens/ComparisonScreen';
import { HandoffScreen } from './components/screens/HandoffScreen';
import { ImportNotesModal } from './components/screens/ImportNotesModal';
import { ManualItemModal } from './components/screens/ManualItemModal';
import { ReviewScreen } from './components/screens/ReviewScreen';
import { SettingsScreen } from './components/screens/SettingsScreen';
import { SourcesScreen } from './components/screens/SourcesScreen';
import { APP_UPDATE_READY_EVENT } from './pwa/registerServiceWorker';

function tabForRecord(rec: EvidenceRecord | undefined): ReviewTabFilter {
  if (!rec) return 'needs_review';
  if (rec.lifecycleState === 'superseded' || rec.lifecycleState === 'rejected') return 'history';
  if (rec.lifecycleState === 'needs_review' || rec.lifecycleState === 'proposed') return 'needs_review';
  return 'current';
}

const BrandMark: React.FC = () => (
  <svg className="brand-mark" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
    <rect x="1.5" y="3" width="15" height="2" rx="1" fill="currentColor" opacity="0.35" />
    <rect x="1.5" y="8" width="15" height="2.6" rx="1.3" fill="currentColor" />
    <rect x="1.5" y="13.6" width="9" height="2" rx="1" fill="currentColor" opacity="0.35" />
  </svg>
);

export const App: React.FC<{ readonly deps?: ControllerDependencies }> = ({ deps }) => {
  const ctrl = useRebriefController(deps);
  const { bundle, currentProjectUi } = ctrl;

  const [navOpen, setNavOpen] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);

  const [importModal, setImportModal] = useState<{
    open: boolean;
    mode: 'import' | 'replace';
    target: Source | null;
  }>({ open: false, mode: 'import', target: null });

  const [manualModal, setManualModal] = useState<{
    open: boolean;
    prefill: { sourceId: string; quote: string } | null;
  }>({ open: false, prefill: null });

  const [cloudModalOpen, setCloudModalOpen] = useState(false);

  const [projectDialog, setProjectDialog] = useState<{
    open: boolean;
    name: string;
    goal: string;
    busy: boolean;
    error: string | null;
  }>({ open: false, name: '', goal: '', busy: false, error: null });

  useEffect(() => {
    const onUpdate = () => setUpdateReady(true);
    window.addEventListener(APP_UPDATE_READY_EVENT, onUpdate);
    return () => window.removeEventListener(APP_UPDATE_READY_EVENT, onUpdate);
  }, []);

  // Success and information notices clear themselves; warnings and errors stay until dismissed.
  const { notice, dismissNotice } = ctrl;
  useEffect(() => {
    if (!notice || (notice.kind !== 'success' && notice.kind !== 'info')) return;
    const timer = window.setTimeout(dismissNotice, 9000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notice]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navOpen]);

  const activeSources = useMemo(
    () => (bundle?.sources ?? []).filter((s) => s.status === 'active'),
    [bundle?.sources],
  );

  const queueCount = useMemo(
    () =>
      (bundle?.records ?? []).filter(
        (r) => r.lifecycleState === 'needs_review' || r.lifecycleState === 'proposed',
      ).length,
    [bundle?.records],
  );
  const confirmedCount = useMemo(
    () => (bundle?.records ?? []).filter((r) => r.lifecycleState === 'accepted').length,
    [bundle?.records],
  );

  const latestSnapshotState: 'none' | 'current' | 'stale' = useMemo(() => {
    const latest = bundle?.snapshots[0];
    if (!bundle || !latest) return 'none';
    return evaluateSnapshotFreshness({
      snapshot: latest,
      workspace: bundle.workspace,
      sources: bundle.sources,
      revisions: bundle.revisions,
      records: bundle.records,
    }).freshness === 'current'
      ? 'current'
      : 'stale';
  }, [bundle]);

  // The top bar describes the handoff that is on screen. With an older handoff selected, it
  // must not show the status of the latest one.
  const shownSnapshotState: 'none' | 'current' | 'stale' = useMemo(() => {
    if (!bundle || bundle.snapshots.length === 0) return 'none';
    const selectedId = currentProjectUi?.selectedSnapshotId;
    const shown = bundle.snapshots.find((s) => s.id === selectedId) ?? bundle.snapshots[0]!;
    return evaluateSnapshotFreshness({
      snapshot: shown,
      workspace: bundle.workspace,
      sources: bundle.sources,
      revisions: bundle.revisions,
      records: bundle.records,
    }).freshness === 'current'
      ? 'current'
      : 'stale';
  }, [bundle, currentProjectUi?.selectedSnapshotId]);

  const outgoingCloudDraft = useMemo(
    () => (bundle && currentProjectUi ? ctrl.buildCloudDraft(bundle, currentProjectUi.cloudDraft) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bundle, currentProjectUi?.cloudDraft],
  );

  const comparison = useMemo(() => {
    const comp = currentProjectUi?.comparison;
    if (!comp || !bundle) return null;
    const left = bundle.records.find((r) => r.id === comp.leftRecordId);
    if (!left) return null;
    const right = comp.rightRecordId
      ? (bundle.records.find((r) => r.id === comp.rightRecordId) ?? null)
      : null;
    return { left, right };
  }, [bundle, currentProjectUi?.comparison]);

  const hasSources = Boolean(bundle && bundle.sources.length > 0);
  const screen: PrimaryScreen = ctrl.activeScreen;
  const showFirstUse = screen !== 'settings' && !hasSources;
  const showingComparison = screen === 'review' && Boolean(comparison) && hasSources;

  const viewTitle = showFirstUse
    ? 'Sources'
    : screen === 'review'
      ? showingComparison
        ? 'Compare'
        : 'Review'
      : screen === 'sources'
        ? 'Sources'
        : screen === 'handoff'
          ? 'Handoff'
          : 'Settings';

  let viewSummary = '';
  if (bundle && !showFirstUse) {
    if (screen === 'review' && !showingComparison) {
      viewSummary =
        queueCount > 0
          ? `${queueCount} to review, ${confirmedCount} confirmed`
          : `${confirmedCount} confirmed`;
    } else if (screen === 'sources') {
      viewSummary = `${activeSources.length} of ${INPUT_BUDGET.MAX_ACTIVE_SOURCES} sources`;
    } else if (screen === 'handoff') {
      viewSummary =
        shownSnapshotState === 'none'
          ? 'Draft, not saved yet'
          : shownSnapshotState === 'current'
            ? 'Current'
            : 'Stale - needs review';
    }
  }

  const goTo = (next: PrimaryScreen) => {
    // A message belongs to the view it appeared in; moving on clears it.
    if (next !== ctrl.activeScreen) ctrl.dismissNotice();
    ctrl.setActiveScreen(next);
    if (currentProjectUi?.comparison && next !== 'review') {
      ctrl.updateCurrentProjectUi((prev) => ({ ...prev, comparison: null }));
    }
    setNavOpen(false);
  };

  const openAddNotes = () => setImportModal({ open: true, mode: 'import', target: null });

  const inspectRecord = (recordId: string) => {
    const rec = bundle?.records.find((r) => r.id === recordId);
    ctrl.updateCurrentProjectUi((prev) => ({
      ...prev,
      reviewTab: tabForRecord(rec),
      selectedRecordId: recordId,
      comparison: null,
    }));
    goTo('review');
  };

  const openSource = (sourceId: string) => {
    ctrl.updateCurrentProjectUi((prev) => ({ ...prev, selectedSourceId: sourceId }));
    goTo('sources');
  };

  /** Sources that have no items yet for their current revision. */
  const sourcesWithoutItems = useMemo(() => {
    if (!bundle) return [] as string[];
    return activeSources
      .filter((s) => !bundle.records.some((r) => r.sourceRevisionId === s.currentRevisionId))
      .map((s) => s.id);
  }, [activeSources, bundle]);

  const extractAll = () => {
    if (sourcesWithoutItems.length === 0) {
      ctrl.setNotice({
        kind: 'info',
        message:
          'Every source already has items. To read one again, open it in Sources and choose "Suggest items on this device".',
      });
      return;
    }
    void ctrl.extractSuggestions(sourcesWithoutItems);
  };

  const projectMenuItems: DropdownMenuEntry[] = [
    ...(ctrl.workspaces.length > 0
      ? [
          { kind: 'heading' as const, id: 'projects-heading', label: 'Projects in this browser' },
          ...ctrl.workspaces.map(
            (w): DropdownMenuEntry => ({
              id: `project-${w.id}`,
              label: w.name,
              checked: w.id === bundle?.workspace.id,
              testId: `switch-project-${w.id}`,
              onSelect: () => void ctrl.switchWorkspace(w.id),
            }),
          ),
          { kind: 'separator' as const, id: 'sep-projects' },
        ]
      : []),
    {
      id: 'new-project',
      label: 'New project',
      testId: 'new-blank-workspace-btn',
      onSelect: () => setProjectDialog({ open: true, name: '', goal: '', busy: false, error: null }),
    },
    {
      id: 'sample-project',
      label: 'Try sample project',
      description: 'Four fictional notes to explore with.',
      testId: 'menu-load-sample-btn',
      onSelect: () => void ctrl.loadSampleProject(),
    },
    ...(bundle
      ? [
          { kind: 'separator' as const, id: 'sep-manage' },
          {
            id: 'manage-project',
            label: 'Rename or delete this project',
            testId: 'project-menu-manage-btn',
            onSelect: () => {
              ctrl.setSettingsTab('data');
              goTo('settings');
            },
          } satisfies DropdownMenuEntry,
        ]
      : []),
  ];

  const navItem = (
    target: PrimaryScreen,
    label: string,
    icon: React.ReactNode,
    testId: string,
    trailing?: React.ReactNode,
  ) => (
    <button
      type="button"
      className="nav-item"
      aria-current={screen === target ? 'page' : undefined}
      onClick={() => goTo(target)}
      data-testid={testId}
    >
      <span className="nav-item-label">
        {icon}
        {label}
      </span>
      {trailing}
    </button>
  );

  const saveLabel =
    ctrl.saveState === 'saving'
      ? 'Saving...'
      : ctrl.saveState === 'saved'
        ? 'Saved on this device'
        : ctrl.saveState === 'error'
          ? 'Not saved'
          : '';

  return (
    <>
      <div id={APP_SHELL_ROOT_ID} className="app-shell">
        {navOpen && (
          <button
            type="button"
            className="sidebar-scrim"
            aria-label="Close navigation"
            onClick={() => setNavOpen(false)}
          />
        )}

        <aside className={`sidebar ${navOpen ? 'sidebar--open' : ''}`} aria-label="Project and navigation">
          <div className="brand">
            <span className="brand-name">
              <BrandMark />
              Rebrief
            </span>
            {navOpen && (
              <button
                type="button"
                className="icon-btn"
                aria-label="Close navigation"
                onClick={() => setNavOpen(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>

          <DropdownMenu
            trigger={bundle ? bundle.workspace.name : 'No project yet'}
            ariaLabel="Project menu"
            triggerClassName="project-button"
            align="left"
            block
            testId="project-menu-btn"
            items={projectMenuItems}
          />

          <nav className="nav" aria-label="Views">
            {navItem(
              'review',
              'Review',
              <ListChecks size={16} aria-hidden="true" />,
              'nav-workspace-btn',
              queueCount > 0 ? (
                <span
                  className="nav-count nav-count--attention"
                  data-testid="nav-needs-review-count"
                  aria-label={`${queueCount} to review`}
                >
                  {queueCount}
                </span>
              ) : undefined,
            )}
            {navItem(
              'sources',
              'Sources',
              <FileText size={16} aria-hidden="true" />,
              'nav-sources-btn',
              activeSources.length > 0 ? (
                <span className="nav-count" aria-label={`${activeSources.length} sources`}>
                  {activeSources.length}
                </span>
              ) : undefined,
            )}
            {navItem(
              'handoff',
              'Handoff',
              <ScrollText size={16} aria-hidden="true" />,
              'nav-handoff-btn',
              latestSnapshotState === 'stale' ? (
                <span className="nav-count nav-count--attention" data-testid="nav-handoff-stale">
                  Stale
                </span>
              ) : undefined,
            )}
          </nav>

          <div className="sidebar-spacer" />

          <div className="sidebar-bottom">
            {ctrl.envReport && !ctrl.envReport.online && (
              <div className="offline-tag" role="status" data-testid="header-network-chip">
                <WifiOff size={14} aria-hidden="true" />
                Offline. Your work is saved here.
              </div>
            )}
            {navItem('settings', 'Settings', <Settings size={16} aria-hidden="true" />, 'nav-settings-btn')}
          </div>
        </aside>

        <div className="main-column">
          <header className="topbar">
            <div className="topbar-left">
              <button
                type="button"
                className="icon-btn mobile-menu-btn"
                aria-label="Open navigation"
                onClick={() => setNavOpen(true)}
                data-testid="mobile-menu-trigger"
              >
                <Menu size={18} aria-hidden="true" />
              </button>
              <h1 className="topbar-title" data-testid="view-title">
                {viewTitle}
              </h1>
              {viewSummary && (
                <span className="topbar-summary" data-testid="view-summary">
                  {viewSummary}
                </span>
              )}
              {bundle?.workspace.isSampleWorkspace && (
                <span className="sample-tag" data-testid="sample-workspace-badge">
                  Sample project, fictional content
                </span>
              )}
            </div>

            <div className="topbar-right">
              {saveLabel && (
                <span
                  className={`save-state ${ctrl.saveState === 'error' ? 'save-state--error' : ''}`}
                  role="status"
                  data-testid="saved-indicator"
                  data-save-state={ctrl.saveState}
                >
                  {saveLabel}
                </span>
              )}

              {/* One action per view: the one that moves the work forward. */}
              {!showFirstUse && screen === 'review' && !showingComparison && confirmedCount > 0 && (
                <button
                  type="button"
                  className={`btn ${queueCount === 0 ? 'btn--primary' : ''}`}
                  onClick={() => goTo('handoff')}
                  data-testid="header-prepare-handoff-btn"
                >
                  Prepare handoff
                </button>
              )}
              {!showFirstUse && screen === 'sources' && (
                <button
                  type="button"
                  className="btn"
                  disabled={activeSources.length >= INPUT_BUDGET.MAX_ACTIVE_SOURCES}
                  onClick={openAddNotes}
                  data-testid="header-add-notes-btn"
                >
                  <Plus size={14} aria-hidden="true" />
                  Add notes
                </button>
              )}
            </div>
          </header>

          {updateReady && (
            <div className="banner" role="status" data-testid="update-ready-banner">
              <span>A newer version of Rebrief is ready. Your data stays in this browser.</span>
              <button type="button" className="btn" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          )}

          {ctrl.storageError && (
            <div className="banner banner--error" role="alert" data-testid="storage-error-banner">
              <span>{ctrl.storageError}</span>
              <button type="button" className="btn btn--quiet" onClick={ctrl.dismissStorageError}>
                Dismiss
              </button>
            </div>
          )}

          {ctrl.notice && (
            <div
              className={`banner banner--${ctrl.notice.kind}`}
              role={ctrl.notice.kind === 'error' ? 'alert' : 'status'}
              data-testid="global-status-banner"
            >
              <span>{ctrl.notice.message}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Dismiss message"
                onClick={ctrl.dismissNotice}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          )}

          <main className="stage">
            {ctrl.loadingStorage ? (
              <div className="empty" role="status">
                <span>Opening your projects...</span>
              </div>
            ) : screen === 'settings' ? (
              <SettingsScreen
                activeTab={ctrl.settingsTab}
                onChangeTab={ctrl.setSettingsTab}
                envReport={ctrl.envReport}
                latestOnDeviceRun={ctrl.latestOnDeviceRun}
                latestCloudRun={ctrl.latestCloudRun}
                preparingLocalModel={ctrl.preparingLocalModel}
                prepareProgress={ctrl.prepareProgress}
                prepareError={ctrl.prepareError}
                actorLabel={ctrl.actorLabel}
                chunkCharLimit={ctrl.chunkCharLimit}
                workspaceCount={ctrl.workspaces.length}
                activeWorkspace={bundle?.workspace ?? null}
                activeSourceCount={activeSources.length}
                recordCount={bundle?.records.length ?? 0}
                snapshotCount={bundle?.snapshots.length ?? 0}
                quarantinedCount={ctrl.quarantinedCount}
                observations={ctrl.observations}
                onChangeActorLabel={ctrl.setActorLabel}
                onChangeChunkCharLimit={ctrl.setChunkCharLimit}
                onPrepareLocalAi={() => void ctrl.prepareLocalAi()}
                onRefreshEnv={ctrl.refreshDiagnosticsAndEnv}
                onPurgeQuarantined={ctrl.purgeQuarantinedProposals}
                onRenameProject={ctrl.renameCurrentProject}
                onDeleteCurrentProject={ctrl.deleteCurrentProject}
              />
            ) : !bundle || !hasSources || screen === 'sources' ? (
              <SourcesScreen
                hasWorkspace={Boolean(bundle)}
                sources={bundle?.sources ?? []}
                revisions={bundle?.revisions ?? []}
                revisionsById={ctrl.revisionsById}
                records={bundle?.records ?? []}
                selectedSourceId={currentProjectUi?.selectedSourceId ?? null}
                envReport={ctrl.envReport}
                preparingLocalModel={ctrl.preparingLocalModel}
                prepareProgress={ctrl.prepareProgress}
                extraction={ctrl.currentExtraction}
                onSelectSource={(srcId) =>
                  ctrl.updateCurrentProjectUi((prev) => ({ ...prev, selectedSourceId: srcId }))
                }
                onOpenAddNotes={openAddNotes}
                onOpenReplaceSource={(source) =>
                  setImportModal({ open: true, mode: 'replace', target: source })
                }
                onDeleteSource={ctrl.deleteSource}
                onTrySampleProject={() => void ctrl.loadSampleProject()}
                onPrepareLocalAi={() => void ctrl.prepareLocalAi()}
                onExtract={(ids) => void ctrl.extractSuggestions(ids)}
                onCancelExtraction={() => ctrl.cancelSourceExtraction()}
                onAddItemFromSource={(sourceId, quote) =>
                  setManualModal({ open: true, prefill: { sourceId, quote } })
                }
                onOpenDeviceSettings={() => {
                  ctrl.setSettingsTab('device');
                  goTo('settings');
                }}
              />
            ) : screen === 'handoff' ? (
              <HandoffScreen
                workspace={bundle.workspace}
                sources={bundle.sources}
                revisions={bundle.revisions}
                revisionsById={ctrl.revisionsById}
                records={bundle.records}
                snapshots={bundle.snapshots}
                selectedSnapshotId={currentProjectUi?.selectedSnapshotId ?? null}
                cloudProposals={bundle.cloudProposals}
                onSelectSnapshot={(snapId) =>
                  ctrl.updateCurrentProjectUi((prev) => ({ ...prev, selectedSnapshotId: snapId }))
                }
                onUpdateGoal={ctrl.updateProjectGoal}
                onCreateSnapshot={ctrl.createSnapshot}
                onOpenCloudApproval={() => setCloudModalOpen(true)}
                onGoToReview={() => {
                  ctrl.updateCurrentProjectUi((prev) => ({ ...prev, reviewTab: 'needs_review' }));
                  goTo('review');
                }}
                onInspectRecord={inspectRecord}
                onOpenSource={openSource}
              />
            ) : comparison ? (
              <ComparisonScreen
                leftRecord={comparison.left}
                rightRecord={comparison.right}
                allRecords={bundle.records}
                sourcesById={ctrl.sourcesById}
                revisionsById={ctrl.revisionsById}
                onChangeRightRecord={(rightId) =>
                  ctrl.updateCurrentProjectUi((prev) =>
                    prev.comparison
                      ? { ...prev, comparison: { ...prev.comparison, rightRecordId: rightId } }
                      : prev,
                  )
                }
                onClose={() => ctrl.updateCurrentProjectUi((prev) => ({ ...prev, comparison: null }))}
                onSupersede={ctrl.supersedeRecord}
                onKeep={ctrl.keepRecordInComparison}
                onDecideLater={ctrl.linkRecordsForLater}
              />
            ) : (
              <ReviewScreen
                records={bundle.records}
                sources={bundle.sources}
                sourcesById={ctrl.sourcesById}
                revisionsById={ctrl.revisionsById}
                reviewTab={currentProjectUi?.reviewTab ?? 'needs_review'}
                selectedRecordId={currentProjectUi?.selectedRecordId ?? null}
                envReport={ctrl.envReport}
                preparingLocalModel={ctrl.preparingLocalModel}
                prepareProgress={ctrl.prepareProgress}
                extraction={ctrl.currentExtraction}
                canLoadPrewrittenSampleReview={ctrl.canLoadPrewrittenSampleReview}
                onChangeTab={(tab) =>
                  ctrl.updateCurrentProjectUi((prev) => ({ ...prev, reviewTab: tab }))
                }
                onSelectRecord={(recId) =>
                  ctrl.updateCurrentProjectUi((prev) => ({ ...prev, selectedRecordId: recId }))
                }
                onOpenManualItem={() => setManualModal({ open: true, prefill: null })}
                onExtractAll={extractAll}
                onCancelExtraction={() => ctrl.cancelSourceExtraction()}
                onPrepareLocalAi={() => void ctrl.prepareLocalAi()}
                onLoadPrewrittenSampleReview={() => {
                  ctrl.loadPrewrittenSampleReview().catch((err: unknown) =>
                    ctrl.setNotice({
                      kind: 'error',
                      message: err instanceof Error ? err.message : String(err),
                    }),
                  );
                }}
                onPrepareHandoff={() => goTo('handoff')}
                onConfirmRecord={ctrl.confirmRecord}
                onSaveDraft={ctrl.saveRecordDraft}
                onTransitionRecord={ctrl.transitionRecord}
                onSetTaskCompletion={ctrl.setTaskCompletion}
                onOpenComparison={(recId, partnerId) => {
                  const partner =
                    partnerId ?? bundle.records.find((r) => r.id !== recId)?.id ?? null;
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    selectedRecordId: recId,
                    comparison: { leftRecordId: recId, rightRecordId: partner },
                  }));
                }}
                onOpenSource={openSource}
                onOpenDeviceSettings={() => {
                  ctrl.setSettingsTab('device');
                  goTo('settings');
                }}
              />
            )}
          </main>
        </div>
      </div>

      <ImportNotesModal
        open={importModal.open}
        mode={importModal.mode}
        activeSourceCount={activeSources.length}
        targetSource={importModal.target}
        targetRevision={
          importModal.target
            ? (ctrl.revisionsById.get(importModal.target.currentRevisionId) ?? null)
            : null
        }
        dependentItemCount={
          importModal.target
            ? (bundle?.records ?? []).filter(
                (r) =>
                  r.sourceId === importModal.target!.id &&
                  r.lifecycleState !== 'rejected' &&
                  r.lifecycleState !== 'superseded',
              ).length
            : 0
        }
        onClose={() => setImportModal((prev) => ({ ...prev, open: false }))}
        onSubmitImport={ctrl.importSource}
        onSubmitReplace={ctrl.replaceSource}
      />

      <ManualItemModal
        open={manualModal.open}
        activeSources={activeSources}
        revisionsById={ctrl.revisionsById}
        prefill={manualModal.prefill}
        reviewerName={ctrl.actorLabel}
        onClose={() => setManualModal((prev) => ({ ...prev, open: false }))}
        onCreateItem={ctrl.createManualItem}
      />

      {bundle && currentProjectUi && outgoingCloudDraft && (
        <CloudApprovalModal
          open={cloudModalOpen}
          workspace={bundle.workspace}
          records={bundle.records}
          sourcesById={ctrl.sourcesById}
          revisionsById={ctrl.revisionsById}
          cloudDraftState={currentProjectUi.cloudDraft}
          outgoingDraft={outgoingCloudDraft}
          cloudProposals={bundle.cloudProposals}
          cloudConfigured={Boolean(ctrl.envReport?.cloudConfigured)}
          cloudConfigIssue={ctrl.envReport?.cloudConfigIssue ?? null}
          cloudModelName={ctrl.envReport?.cloudModelName ?? 'the cloud model'}
          online={ctrl.envReport?.online ?? true}
          onClose={() => setCloudModalOpen(false)}
          onOpenCloudSettings={() => {
            ctrl.setSettingsTab('cloud');
            goTo('settings');
          }}
          onViewInHandoff={() => goTo('handoff')}
          onMutateCloudDraft={ctrl.mutateCloudDraft}
          onApproveDraft={ctrl.approveCurrentCloudDraft}
          onSendToCloud={ctrl.sendApprovedCloudRequest}
          onCancelCloud={() => ctrl.cancelCloudSynthesis()}
        />
      )}

      <ModalDialog
        open={projectDialog.open}
        onClose={() => setProjectDialog((p) => ({ ...p, open: false }))}
        title="New project"
        description="A project keeps one piece of work together: its notes, what you confirmed, and its handoffs."
        testId="project-metadata-dialog"
        footer={
          <>
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => setProjectDialog((p) => ({ ...p, open: false }))}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="project-dialog-form"
              className="btn btn--primary"
              disabled={projectDialog.busy || !projectDialog.name.trim()}
              data-testid="submit-project-dialog-btn"
            >
              Create project
            </button>
          </>
        }
      >
        <form
          id="project-dialog-form"
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (projectDialog.busy) return;
            setProjectDialog((p) => ({ ...p, busy: true, error: null }));
            ctrl
              .createBlankProject(projectDialog.name, projectDialog.goal)
              .then(() => setProjectDialog((p) => ({ ...p, open: false, busy: false })))
              .catch((err: unknown) =>
                setProjectDialog((p) => ({
                  ...p,
                  busy: false,
                  error: err instanceof Error ? err.message : String(err),
                })),
              );
          }}
        >
          <div className="field">
            <label className="field-label" htmlFor="new-project-name">
              Name
            </label>
            <input
              id="new-project-name"
              type="text"
              className="input"
              value={projectDialog.name}
              onChange={(e) => setProjectDialog((p) => ({ ...p, name: e.target.value }))}
              data-testid="new-project-name-input"
              data-autofocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="new-project-goal">
              Goal (optional)
            </label>
            <input
              id="new-project-goal"
              type="text"
              className="input"
              placeholder="What should the next session achieve?"
              value={projectDialog.goal}
              onChange={(e) => setProjectDialog((p) => ({ ...p, goal: e.target.value }))}
              data-testid="new-project-goal-input"
            />
          </div>
          {projectDialog.error && (
            <div className="callout callout--error" role="alert">
              {projectDialog.error}
            </div>
          )}
        </form>
      </ModalDialog>
    </>
  );
};
