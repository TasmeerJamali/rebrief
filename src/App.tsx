import React, { useMemo, useState } from 'react';
import {
  CheckSquare,
  FileText,
  Menu,
  MoreHorizontal,
  Plus,
  Send,
  Settings,
  WifiOff,
  X,
} from 'lucide-react';
import { evaluateSnapshotFreshness } from './domain/handoff';
import type { Source } from './domain/types';
import { useRebriefController } from './state/useRebriefController';
import { DropdownMenu } from './components/primitives/DropdownMenu';
import { ModalDialog } from './components/primitives/ModalDialog';
import { CloudApprovalModal } from './components/screens/CloudApprovalModal';
import { ComparisonScreen } from './components/screens/ComparisonScreen';
import { HandoffScreen } from './components/screens/HandoffScreen';
import { ImportNotesModal } from './components/screens/ImportNotesModal';
import { ManualItemModal } from './components/screens/ManualItemModal';
import { ReviewScreen } from './components/screens/ReviewScreen';
import { SettingsScreen } from './components/screens/SettingsScreen';
import { SourcesScreen } from './components/screens/SourcesScreen';

export const App: React.FC = () => {
  const ctrl = useRebriefController();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Modal states
  const [importModalState, setImportModalState] = useState<{
    open: boolean;
    mode: 'import' | 'replace';
    targetSource?: Source | null;
  }>({ open: false, mode: 'import', targetSource: null });

  const [manualModalState, setManualModalState] = useState<{
    open: boolean;
    prefill?: { sourceId: string; quote: string } | null;
  }>({ open: false, prefill: null });

  const [cloudModalOpen, setCloudModalOpen] = useState(false);

  const [projectNameDialog, setProjectNameDialog] = useState<{
    open: boolean;
    mode: 'create' | 'rename';
    nameDraft: string;
    goalDraft: string;
  }>({ open: false, mode: 'create', nameDraft: '', goalDraft: '' });

  const activeSources = useMemo(
    () => (ctrl.bundle?.sources ?? []).filter((s) => s.status === 'active'),
    [ctrl.bundle?.sources],
  );

  const reviewAttentionCount = useMemo(() => {
    if (!ctrl.bundle) return 0;
    return ctrl.bundle.records.filter(
      (r) => r.lifecycleState === 'needs_review' || r.lifecycleState === 'proposed',
    ).length;
  }, [ctrl.bundle]);

  const confirmedCount = useMemo(() => {
    if (!ctrl.bundle) return 0;
    return ctrl.bundle.records.filter((r) => r.lifecycleState === 'accepted').length;
  }, [ctrl.bundle]);

  const latestSnapshotStale = useMemo(() => {
    if (!ctrl.bundle || ctrl.bundle.snapshots.length === 0) return false;
    const latest = ctrl.bundle.snapshots[0]!;
    return (
      evaluateSnapshotFreshness({
        snapshot: latest,
        workspace: ctrl.bundle.workspace,
        sources: ctrl.bundle.sources,
        revisions: ctrl.bundle.revisions,
        records: ctrl.bundle.records,
      }).freshness === 'needs_review'
    );
  }, [ctrl.bundle]);

  const outgoingCloudDraft = useMemo(() => {
    if (!ctrl.bundle || !ctrl.currentProjectUi) return null;
    return ctrl.buildCurrentCloudDraft(ctrl.bundle, ctrl.currentProjectUi.cloudDraft);
  }, [ctrl]);

  const comparisonPair = useMemo(() => {
    const comp = ctrl.currentProjectUi?.comparison;
    if (!comp?.open || !ctrl.bundle) return null;
    const left = ctrl.bundle.records.find((r) => r.id === comp.leftRecordId);
    if (!left) return null;
    const right = comp.rightRecordId
      ? ctrl.bundle.records.find((r) => r.id === comp.rightRecordId) ?? null
      : null;
    return { left, right };
  }, [ctrl.bundle, ctrl.currentProjectUi?.comparison]);

  const viewTitle =
    ctrl.activeScreen === 'review'
      ? comparisonPair
        ? 'Compare items'
        : 'Review'
      : ctrl.activeScreen === 'sources'
        ? 'Sources'
        : ctrl.activeScreen === 'handoff'
          ? 'Handoff'
          : 'Settings';

  const headerSummaryText = useMemo(() => {
    if (!ctrl.bundle) return '';
    if (ctrl.activeScreen === 'review') {
      if (reviewAttentionCount > 0) {
        return `${reviewAttentionCount} to review · ${confirmedCount} confirmed`;
      }
      return `${confirmedCount} confirmed`;
    }
    if (ctrl.activeScreen === 'sources') {
      return `${activeSources.length} / 5 active`;
    }
    if (ctrl.activeScreen === 'handoff') {
      if (ctrl.bundle.snapshots.length === 0) return 'Draft';
      return latestSnapshotStale ? 'Stale — needs review' : 'Current';
    }
    return '';
  }, [
    activeSources.length,
    confirmedCount,
    ctrl.activeScreen,
    ctrl.bundle,
    latestSnapshotStale,
    reviewAttentionCount,
  ]);

  const selectScreen = (screen: 'review' | 'sources' | 'handoff' | 'settings') => {
    ctrl.setActiveScreen(screen);
    if (screen !== 'review' && ctrl.currentProjectUi?.comparison?.open) {
      ctrl.updateCurrentProjectUi((prev) => ({ ...prev, comparison: null }));
    }
    setMobileNavOpen(false);
  };

  return (
    <>
      <div id="rebrief-shell-root" className="rebrief-shell">
        {/* Persistent Project Sidebar */}
        <aside
          className={`sidebar ${mobileNavOpen ? 'sidebar-mobile-open' : ''}`}
          aria-label="Project navigation"
        >
          <div className="sidebar-header">
            <div className="wordmark-row">
              <span className="wordmark">
                <span className="wordmark-dot" aria-hidden="true" />
                Rebrief
              </span>
              {mobileNavOpen && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close navigation menu"
                  onClick={() => setMobileNavOpen(false)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="project-switcher-box">
              {ctrl.workspaces.length > 0 && ctrl.bundle ? (
                <select
                  aria-label="Switch active project"
                  className="project-select"
                  value={ctrl.bundle.workspace.id}
                  onChange={(e) => void ctrl.switchWorkspace(e.target.value)}
                  data-testid="workspace-switcher-select"
                >
                  {ctrl.workspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span
                  style={{
                    flex: 1,
                    fontSize: 13,
                    color: 'var(--text-secondary)',
                    padding: '4px 6px',
                  }}
                >
                  No project yet
                </span>
              )}

              <DropdownMenu
                triggerLabel={<MoreHorizontal size={15} aria-hidden="true" />}
                ariaLabel="Project menu"
                variant="sidebar"
                align="left"
                showChevron={false}
                testId="project-menu-btn"
                items={[
                  {
                    id: 'new-project',
                    label: 'New project…',
                    testId: 'new-blank-workspace-btn',
                    onSelect: () =>
                      setProjectNameDialog({
                        open: true,
                        mode: 'create',
                        nameDraft: `Project ${ctrl.workspaces.length + 1}`,
                        goalDraft: '',
                      }),
                  },
                  ...(ctrl.bundle
                    ? [
                        {
                          id: 'rename-project',
                          label: 'Rename project…',
                          testId: 'rename-project-menu-item',
                          onSelect: () =>
                            setProjectNameDialog({
                              open: true,
                              mode: 'rename',
                              nameDraft: ctrl.bundle!.workspace.name,
                              goalDraft: ctrl.bundle!.workspace.goal,
                            }),
                        },
                      ]
                    : []),
                  {
                    id: 'sample-reviewed',
                    label: 'Try sample project',
                    description: 'Synthetic TrailBeacon project (Sources A–D)',
                    testId: 'load-sample-reviewed-btn',
                    onSelect: () => {
                      void ctrl.loadSampleProject(true);
                    },
                  },
                  {
                    id: 'sample-raw',
                    label: 'Sample sources only',
                    description: 'Sources A–D with empty review list',
                    testId: 'load-sample-raw-btn',
                    onSelect: () => {
                      void ctrl.loadSampleProject(false);
                    },
                  },
                  ...(ctrl.bundle
                    ? [
                        {
                          id: 'delete-project',
                          label: 'Delete project…',
                          danger: true,
                          testId: 'project-menu-delete-btn',
                          onSelect: () => {
                            ctrl.setSettingsTab('data');
                            selectScreen('settings');
                          },
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          </div>

          <nav className="sidebar-nav" aria-label="Views">
            <button
              type="button"
              className={`sidebar-nav-item ${
                ctrl.activeScreen === 'review' ? 'sidebar-nav-item-active' : ''
              }`}
              onClick={() => selectScreen('review')}
              data-testid="nav-workspace-btn"
            >
              <span className="sidebar-nav-left">
                <CheckSquare size={15} aria-hidden="true" />
                <span>Review</span>
              </span>
              {reviewAttentionCount > 0 && (
                <span
                  className="sidebar-count sidebar-count-attention"
                  data-testid="nav-needs-review-count"
                >
                  {reviewAttentionCount}
                </span>
              )}
            </button>

            <button
              type="button"
              className={`sidebar-nav-item ${
                ctrl.activeScreen === 'sources' ? 'sidebar-nav-item-active' : ''
              }`}
              onClick={() => selectScreen('sources')}
              data-testid="nav-sources-btn"
            >
              <span className="sidebar-nav-left">
                <FileText size={15} aria-hidden="true" />
                <span>Sources</span>
              </span>
              {activeSources.length > 0 && (
                <span className="sidebar-count">{activeSources.length}</span>
              )}
            </button>

            <button
              type="button"
              className={`sidebar-nav-item ${
                ctrl.activeScreen === 'handoff' ? 'sidebar-nav-item-active' : ''
              }`}
              onClick={() => selectScreen('handoff')}
              data-testid="nav-handoff-btn"
            >
              <span className="sidebar-nav-left">
                <Send size={15} aria-hidden="true" />
                <span>Handoff</span>
              </span>
              {latestSnapshotStale && (
                <span className="sidebar-count sidebar-count-attention">Stale</span>
              )}
            </button>
          </nav>

          <div className="sidebar-spacer" />

          <div className="sidebar-footer">
            {ctrl.envReport && !ctrl.envReport.online && (
              <div className="offline-sidebar-tag" data-testid="header-network-chip">
                <WifiOff size={13} aria-hidden="true" />
                <span>Offline</span>
              </div>
            )}

            <button
              type="button"
              className={`sidebar-nav-item ${
                ctrl.activeScreen === 'settings' ? 'sidebar-nav-item-active' : ''
              }`}
              onClick={() => selectScreen('settings')}
              data-testid="nav-settings-btn"
            >
              <span className="sidebar-nav-left">
                <Settings size={15} aria-hidden="true" />
                <span>Settings</span>
              </span>
            </button>
          </div>
        </aside>

        {/* Primary Working Area */}
        <div className="shell-main-column">
          <header className="contextual-header">
            <div className="header-left">
              <button
                type="button"
                className="icon-btn mobile-menu-btn"
                aria-label="Open navigation menu"
                onClick={() => setMobileNavOpen(true)}
                data-testid="mobile-menu-trigger"
              >
                <Menu size={18} aria-hidden="true" />
              </button>

              <div className="header-breadcrumb">
                {ctrl.bundle && (
                  <>
                    <span className="header-project-name">
                      {ctrl.bundle.workspace.name}
                    </span>
                    <span className="header-sep" aria-hidden="true">
                      /
                    </span>
                  </>
                )}
                <h1 className="header-view-title">{viewTitle}</h1>
                {headerSummaryText && (
                  <span className="header-meta-count">{headerSummaryText}</span>
                )}
              </div>

              {ctrl.bundle?.workspace.isSampleWorkspace && (
                <span className="sample-tag" data-testid="sample-workspace-badge">
                  Sample project
                </span>
              )}
            </div>

            <div className="header-right">
              {ctrl.savingInFlight ? (
                <span className="save-indicator">Saving…</span>
              ) : ctrl.lastSavedAt ? (
                <span className="save-indicator" data-testid="saved-indicator">
                  Saved
                </span>
              ) : null}

              {/* Single clear contextual primary action per view */}
              {ctrl.activeScreen === 'review' && ctrl.bundle && (
                activeSources.length === 0 ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() =>
                      setImportModalState({ open: true, mode: 'import', targetSource: null })
                    }
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add notes
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => selectScreen('handoff')}
                    data-testid="header-prepare-handoff-btn"
                  >
                    Prepare handoff
                  </button>
                )
              )}

              {ctrl.activeScreen === 'sources' &&
                ctrl.bundle &&
                ctrl.bundle.sources.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={activeSources.length >= 5}
                    onClick={() =>
                      setImportModalState({ open: true, mode: 'import', targetSource: null })
                    }
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add notes
                  </button>
                )}

              {ctrl.activeScreen === 'settings' && ctrl.bundle && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => selectScreen('review')}
                >
                  Back to Review
                </button>
              )}
            </div>
          </header>

          {ctrl.storageError && (
            <div className="inline-banner inline-banner-error" role="alert" data-testid="storage-error-banner">
              <span>{ctrl.storageError}</span>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ minHeight: 28, padding: '2px 8px' }}
                onClick={ctrl.dismissStorageError}
              >
                Dismiss
              </button>
            </div>
          )}

          {ctrl.notice && (
            <div
              className={`inline-banner inline-banner-${ctrl.notice.kind}`}
              role="status"
              data-testid="global-status-banner"
            >
              <span>{ctrl.notice.message}</span>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ minHeight: 28, padding: '2px 8px' }}
                onClick={ctrl.dismissNotice}
              >
                Dismiss
              </button>
            </div>
          )}

          <main className="workspace-stage">
            {ctrl.loadingStorage ? (
              <div className="empty-pane-state" style={{ flex: 1, justifyContent: 'center' }}>
                <p>Opening local project…</p>
              </div>
            ) : ctrl.activeScreen === 'settings' ? (
              <SettingsScreen
                activeTab={ctrl.settingsTab}
                onChangeTab={ctrl.setSettingsTab}
                envReport={ctrl.envReport}
                hasObservedLocalExecution={ctrl.hasObservedLocalExecution}
                hasObservedCloudExecution={ctrl.hasObservedCloudExecution}
                preparingLocalModel={ctrl.preparingLocalModel}
                prepareProgress={ctrl.prepareProgress}
                prepareError={ctrl.prepareError}
                actorLabel={ctrl.actorLabel}
                chunkCharLimit={ctrl.chunkCharLimit}
                workspaceCount={ctrl.workspaces.length}
                activeWorkspaceName={ctrl.bundle?.workspace.name ?? null}
                activeSourceCount={activeSources.length}
                recordCount={ctrl.bundle?.records.length ?? 0}
                snapshotCount={ctrl.bundle?.snapshots.length ?? 0}
                quarantinedCount={ctrl.quarantinedCount}
                observations={ctrl.observations}
                onChangeActorLabel={ctrl.setActorLabel}
                onChangeChunkCharLimit={ctrl.setChunkCharLimit}
                onPrepareLocalAi={ctrl.prepareLocalAi}
                onRefreshEnv={ctrl.refreshDiagnosticsAndEnv}
                onPurgeQuarantined={ctrl.purgeQuarantinedProposals}
                onDeleteCurrentProject={ctrl.deleteCurrentProject}
              />
            ) : !ctrl.bundle ||
              (ctrl.activeScreen === 'sources' || ctrl.bundle.sources.length === 0) ? (
              <SourcesScreen
                hasWorkspace={Boolean(ctrl.bundle)}
                sources={ctrl.bundle?.sources ?? []}
                revisions={ctrl.bundle?.revisions ?? []}
                revisionsById={ctrl.revisionsById}
                records={ctrl.bundle?.records ?? []}
                selectedSourceId={ctrl.currentProjectUi?.selectedSourceId ?? null}
                envReport={ctrl.envReport}
                preparingLocalModel={ctrl.preparingLocalModel}
                prepareProgress={ctrl.prepareProgress}
                currentExtraction={ctrl.currentExtraction}
                onSelectSource={(srcId) =>
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    selectedSourceId: srcId,
                  }))
                }
                onOpenAddNotes={() =>
                  setImportModalState({ open: true, mode: 'import', targetSource: null })
                }
                onOpenReplaceSource={(source) =>
                  setImportModalState({ open: true, mode: 'replace', targetSource: source })
                }
                onDeleteSource={ctrl.deleteSource}
                onTrySampleProject={() => ctrl.loadSampleProject(true)}
                onPrepareLocalAi={ctrl.prepareLocalAi}
                onExtractFromSource={ctrl.extractSuggestionsFromSource}
                onCancelExtraction={() => ctrl.cancelSourceExtraction()}
                onCreateManualFromSelection={(sourceId, quote) =>
                  setManualModalState({ open: true, prefill: { sourceId, quote } })
                }
              />
            ) : ctrl.activeScreen === 'handoff' ? (
              <HandoffScreen
                workspace={ctrl.bundle.workspace}
                sources={ctrl.bundle.sources}
                sourcesById={ctrl.sourcesById}
                revisions={ctrl.bundle.revisions}
                revisionsById={ctrl.revisionsById}
                records={ctrl.bundle.records}
                snapshots={ctrl.bundle.snapshots}
                selectedSnapshotId={ctrl.currentProjectUi?.selectedSnapshotId ?? null}
                latestCloudProposal={ctrl.bundle.cloudProposals[0] ?? null}
                onSelectSnapshot={(snapId) =>
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    selectedSnapshotId: snapId,
                  }))
                }
                onUpdateGoal={ctrl.updateProjectGoal}
                onCreateSnapshot={ctrl.createSnapshot}
                onOpenCloudApproval={() => setCloudModalOpen(true)}
                onGoToReview={() => {
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    reviewTab: 'needs_review',
                  }));
                  selectScreen('review');
                }}
                onInspectRecordEvidence={(recId) => {
                  const targetRec = ctrl.bundle?.records.find((r) => r.id === recId);
                  const targetTab =
                    targetRec?.lifecycleState === 'superseded' ||
                    targetRec?.lifecycleState === 'rejected'
                      ? 'history'
                      : targetRec?.lifecycleState === 'needs_review' ||
                          targetRec?.lifecycleState === 'proposed'
                        ? 'needs_review'
                        : 'current';
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    reviewTab: targetTab,
                    selectedRecordId: recId,
                    comparison: null,
                  }));
                  selectScreen('review');
                }}
                onOpenSource={(sourceId) => {
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    selectedSourceId: sourceId,
                  }));
                  selectScreen('sources');
                }}
              />
            ) : comparisonPair ? (
              <ComparisonScreen
                leftRecord={comparisonPair.left}
                rightRecord={comparisonPair.right}
                allRecords={ctrl.bundle.records}
                sourcesById={ctrl.sourcesById}
                revisionsById={ctrl.revisionsById}
                onChangeRightRecord={(rightId) =>
                  ctrl.updateCurrentProjectUi((prev) =>
                    prev.comparison
                      ? {
                          ...prev,
                          comparison: { ...prev.comparison, rightRecordId: rightId },
                        }
                      : prev,
                  )
                }
                onCloseComparison={() =>
                  ctrl.updateCurrentProjectUi((prev) => ({ ...prev, comparison: null }))
                }
                onSupersede={ctrl.supersedeRecord}
                onKeepOneRejectOther={ctrl.resolveComparisonKeepOneRejectOther}
                onLeaveUnresolved={ctrl.resolveComparisonLeaveUnresolved}
              />
            ) : (
              <ReviewScreen
                records={ctrl.bundle.records}
                sources={ctrl.bundle.sources}
                sourcesById={ctrl.sourcesById}
                revisionsById={ctrl.revisionsById}
                reviewTab={ctrl.currentProjectUi?.reviewTab ?? 'needs_review'}
                selectedRecordId={ctrl.currentProjectUi?.selectedRecordId ?? null}
                onChangeTab={(tab) =>
                  ctrl.updateCurrentProjectUi((prev) => ({ ...prev, reviewTab: tab }))
                }
                onSelectRecord={(recId) =>
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    selectedRecordId: recId,
                  }))
                }
                onOpenManualItemModal={() =>
                  setManualModalState({ open: true, prefill: null })
                }
                onOpenAddNotes={() =>
                  setImportModalState({ open: true, mode: 'import', targetSource: null })
                }
                onConfirmRecord={ctrl.confirmRecord}
                onEditRecord={ctrl.editRecord}
                onTransitionRecord={ctrl.transitionRecord}
                onSetTaskCompletion={ctrl.setTaskCompletion}
                onOpenComparison={(recId, partnerId) => {
                  const fallbackPartner =
                    partnerId ??
                    ctrl.bundle?.records.find((r) => r.id !== recId)?.id ??
                    null;
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    selectedRecordId: recId,
                    comparison: {
                      open: true,
                      leftRecordId: recId,
                      rightRecordId: fallbackPartner,
                    },
                  }));
                }}
                onJumpToSource={(sourceId) => {
                  ctrl.updateCurrentProjectUi((prev) => ({
                    ...prev,
                    selectedSourceId: sourceId,
                  }));
                  selectScreen('sources');
                }}
              />
            )}
          </main>
        </div>
      </div>

      {/* Modals */}
      <ImportNotesModal
        open={importModalState.open}
        mode={importModalState.mode}
        activeSourceCount={activeSources.length}
        targetSource={importModalState.targetSource}
        targetRevision={
          importModalState.targetSource
            ? ctrl.revisionsById.get(importModalState.targetSource.currentRevisionId) ?? null
            : null
        }
        isSampleWorkspace={ctrl.bundle?.workspace.isSampleWorkspace}
        onClose={() =>
          setImportModalState({ open: false, mode: 'import', targetSource: null })
        }
        onSubmitImport={ctrl.importSource}
        onSubmitReplace={ctrl.replaceSource}
      />

      <ManualItemModal
        open={manualModalState.open}
        activeSources={activeSources}
        revisionsById={ctrl.revisionsById}
        prefill={manualModalState.prefill}
        onClose={() => setManualModalState({ open: false, prefill: null })}
        onCreateItem={ctrl.createManualItem}
      />

      {ctrl.bundle && ctrl.currentProjectUi && outgoingCloudDraft && (
        <CloudApprovalModal
          open={cloudModalOpen}
          workspace={ctrl.bundle.workspace}
          records={ctrl.bundle.records}
          sourcesById={ctrl.sourcesById}
          revisionsById={ctrl.revisionsById}
          cloudDraftState={ctrl.currentProjectUi.cloudDraft}
          outgoingDraft={outgoingCloudDraft}
          cloudConfigured={Boolean(ctrl.envReport?.cloudConfigured)}
          onClose={() => setCloudModalOpen(false)}
          onOpenCloudSettings={() => {
            ctrl.setSettingsTab('cloud');
            selectScreen('settings');
          }}
          onMutateCloudDraft={ctrl.mutateCloudDraft}
          onApproveDraft={ctrl.approveCurrentCloudDraft}
          onSendToCloud={ctrl.sendApprovedCloudRequest}
          onCancelCloud={() => ctrl.cancelCloudSynthesis()}
        />
      )}

      <ModalDialog
        open={projectNameDialog.open}
        onClose={() => setProjectNameDialog((p) => ({ ...p, open: false }))}
        title={
          projectNameDialog.mode === 'create' ? 'Create new project' : 'Rename project'
        }
        testId="project-metadata-dialog"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (projectNameDialog.mode === 'create') {
              void ctrl
                .createBlankProject(
                  projectNameDialog.nameDraft,
                  projectNameDialog.goalDraft,
                )
                .then(() => setProjectNameDialog((p) => ({ ...p, open: false })));
            } else {
              void ctrl
                .renameCurrentProject(projectNameDialog.nameDraft)
                .then(() => setProjectNameDialog((p) => ({ ...p, open: false })));
            }
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          <div className="field-group">
            <label className="field-label" htmlFor="proj-name-input">
              Project name
            </label>
            <input
              id="proj-name-input"
              type="text"
              className="text-input"
              value={projectNameDialog.nameDraft}
              onChange={(e) =>
                setProjectNameDialog((p) => ({ ...p, nameDraft: e.target.value }))
              }
              data-testid="project-name-input"
            />
          </div>

          {projectNameDialog.mode === 'create' && (
            <div className="field-group">
              <label className="field-label" htmlFor="proj-goal-input">
                Project goal (optional)
              </label>
              <input
                id="proj-goal-input"
                type="text"
                className="text-input"
                placeholder="What are you finishing in the next coding session?"
                value={projectNameDialog.goalDraft}
                onChange={(e) =>
                  setProjectNameDialog((p) => ({ ...p, goalDraft: e.target.value }))
                }
                data-testid="project-goal-input"
              />
            </div>
          )}

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setProjectNameDialog((p) => ({ ...p, open: false }))}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              data-testid="submit-project-dialog-btn"
            >
              {projectNameDialog.mode === 'create' ? 'Create project' : 'Save name'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </>
  );
};
