import React, { useEffect, useState } from 'react';
import { createStableId } from '../../domain/crypto';
import { INPUT_BUDGET } from '../../domain/limits';
import {
  readResolvedFirebaseCloudConfig,
  saveSessionFirebaseConfigOverride,
  verifyAppCheckAttestation,
  type BrowserLocalAiEnvironmentReport,
} from '../../ai/firebaseRuntime';
import { runCapabilityGateOnDeviceProbe } from '../../ai/onDeviceExtractor';
import { runCapabilityGateCloudProbe } from '../../ai/cloudSynthesizer';
import {
  recordCapabilityObservation,
  type CapabilityObservationLog,
} from '../../storage/indexedDbStore';

interface SettingsScreenProps {
  readonly activeTab: 'device' | 'cloud' | 'data' | 'diagnostics';
  readonly onChangeTab: (tab: 'device' | 'cloud' | 'data' | 'diagnostics') => void;
  readonly envReport: BrowserLocalAiEnvironmentReport | null;
  readonly hasObservedLocalExecution: boolean;
  readonly hasObservedCloudExecution: boolean;
  readonly preparingLocalModel: boolean;
  readonly prepareProgress: number | null;
  readonly prepareError: string | null;
  readonly actorLabel: string;
  readonly chunkCharLimit: number;
  readonly workspaceCount: number;
  readonly activeWorkspaceName: string | null;
  readonly activeSourceCount: number;
  readonly recordCount: number;
  readonly snapshotCount: number;
  readonly quarantinedCount: number;
  readonly observations: readonly CapabilityObservationLog[];
  readonly onChangeActorLabel: (next: string) => void;
  readonly onChangeChunkCharLimit: (next: number) => void;
  readonly onPrepareLocalAi: () => Promise<void>;
  readonly onRefreshEnv: () => Promise<void>;
  readonly onPurgeQuarantined: () => Promise<void>;
  readonly onDeleteCurrentProject: () => Promise<void>;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  activeTab,
  onChangeTab,
  envReport,
  hasObservedLocalExecution,
  hasObservedCloudExecution,
  preparingLocalModel,
  prepareProgress,
  prepareError,
  actorLabel,
  chunkCharLimit,
  workspaceCount,
  activeWorkspaceName,
  activeSourceCount,
  recordCount,
  snapshotCount,
  quarantinedCount,
  observations,
  onChangeActorLabel,
  onChangeChunkCharLimit,
  onPrepareLocalAi,
  onRefreshEnv,
  onPurgeQuarantined,
  onDeleteCurrentProject,
}) => {
  // Cloud configuration form state
  const [apiKey, setApiKey] = useState('');
  const [authDomain, setAuthDomain] = useState('');
  const [projectId, setProjectId] = useState('');
  const [appId, setAppId] = useState('');
  const [recaptchaSiteKey, setRecaptchaSiteKey] = useState('');
  const [cloudModelName, setCloudModelName] = useState('gemini-4-hydrogen');
  const [limitedUseTokens, setLimitedUseTokens] = useState(false);
  const [devDebugToken, setDevDebugToken] = useState('');
  const [cloudSaveMessage, setCloudSaveMessage] = useState<string | null>(null);
  const [appCheckStatus, setAppCheckStatus] = useState<{
    ok: boolean;
    detail: string;
  } | null>(null);

  // Secondary Diagnostics probe states (honest observed outcomes only)
  const [runningLocalProbe, setRunningLocalProbe] = useState(false);
  const [localProbeState, setLocalProbeState] = useState<{
    ok: boolean;
    observedSource: string;
    egressCount: number | null;
    latencyMs: number;
    output: string;
  } | null>(null);

  const [runningCloudProbe, setRunningCloudProbe] = useState(false);
  const [cloudProbeState, setCloudProbeState] = useState<{
    ok: boolean;
    observedSource: string;
    modelName: string | null;
    latencyMs: number;
    output: string;
  } | null>(null);

  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false);

  useEffect(() => {
    const resolved = readResolvedFirebaseCloudConfig();
    if (resolved.config) {
      setApiKey(resolved.config.apiKey);
      setAuthDomain(resolved.config.authDomain ?? '');
      setProjectId(resolved.config.projectId);
      setAppId(resolved.config.appId);
      setRecaptchaSiteKey(resolved.config.recaptchaEnterpriseSiteKey);
      setCloudModelName(resolved.config.cloudModelName);
      setLimitedUseTokens(resolved.config.useLimitedUseAppCheckTokens);
      setDevDebugToken(resolved.config.devDebugToken ?? '');
    }
  }, []);

  const handleSaveCloudConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setCloudSaveMessage(null);
    setAppCheckStatus(null);
    saveSessionFirebaseConfigOverride({
      apiKey: apiKey.trim(),
      authDomain: authDomain.trim() || undefined,
      projectId: projectId.trim(),
      appId: appId.trim(),
      recaptchaEnterpriseSiteKey: recaptchaSiteKey.trim(),
      useLimitedUseAppCheckTokens: limitedUseTokens,
      cloudModelName: cloudModelName.trim() || 'gemini-4-hydrogen',
      devDebugToken: import.meta.env.DEV ? devDebugToken.trim() || undefined : undefined,
    });
    await onRefreshEnv();
    setCloudSaveMessage(
      'Updated session Firebase and App Check configuration. Active SDK runtime will use the updated credentials and site key immediately.',
    );
  };

  const handleClearCloudConfig = async () => {
    saveSessionFirebaseConfigOverride(null);
    setAppCheckStatus(null);
    setCloudSaveMessage('Cleared session configuration override.');
    await onRefreshEnv();
  };

  const handleVerifyAppCheck = async () => {
    const res = await verifyAppCheckAttestation();
    setAppCheckStatus(res);
  };

  const handleRunLocalProbe = async () => {
    if (runningLocalProbe) return;
    setRunningLocalProbe(true);
    const onlineAtStart = navigator.onLine;
    try {
      const res = await runCapabilityGateOnDeviceProbe();
      setLocalProbeState({
        ok: true,
        observedSource: `${res.observedInferenceSource} (SDK "${res.rawSdkInferenceSource}")`,
        egressCount: res.egress.supported ? res.egress.cloudModelRequestsObserved : null,
        latencyMs: res.latencyMs,
        output: JSON.stringify(res.parsed, null, 2),
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_on_device',
        requestedMode: 'ONLY_ON_DEVICE',
        observedInferenceSource: res.observedInferenceSource === 'ON_DEVICE' ? 'ON_DEVICE' : 'NONE',
        rawSdkInferenceSource: res.rawSdkInferenceSource,
        observedCloudEgressCount: res.egress.cloudModelRequestsObserved,
        ok: true,
        latencyMs: res.latencyMs,
        onlineAtStart,
        detail: `Probe succeeded: inferenceSource="${res.rawSdkInferenceSource}", cloudRequestsObserved=${res.egress.cloudModelRequestsObserved}.`,
      });
      await onRefreshEnv();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalProbeState({
        ok: false,
        observedSource: 'NONE (Execution error)',
        egressCount: null,
        latencyMs: 0,
        output: msg,
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_on_device',
        requestedMode: 'ONLY_ON_DEVICE',
        observedInferenceSource: 'NONE',
        rawSdkInferenceSource: null,
        ok: false,
        latencyMs: 0,
        onlineAtStart,
        detail: msg,
      });
      await onRefreshEnv();
    } finally {
      setRunningLocalProbe(false);
    }
  };

  const handleRunCloudProbe = async () => {
    if (runningCloudProbe) return;
    setRunningCloudProbe(true);
    const onlineAtStart = navigator.onLine;
    try {
      const res = await runCapabilityGateCloudProbe();
      setCloudProbeState({
        ok: true,
        observedSource: `${res.observedInferenceSource} (SDK "${res.rawSdkInferenceSource}")`,
        modelName: res.modelName,
        latencyMs: res.latencyMs,
        output: JSON.stringify(res.parsed, null, 2),
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_in_cloud',
        requestedMode: 'ONLY_IN_CLOUD',
        observedInferenceSource: res.observedInferenceSource === 'IN_CLOUD' ? 'IN_CLOUD' : 'NONE',
        rawSdkInferenceSource: res.rawSdkInferenceSource,
        ok: true,
        latencyMs: res.latencyMs,
        onlineAtStart,
        detail: `Cloud probe succeeded (${res.modelName}): inferenceSource="${res.rawSdkInferenceSource}".`,
      });
      await onRefreshEnv();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudProbeState({
        ok: false,
        observedSource: 'NONE (Execution error)',
        modelName: null,
        latencyMs: 0,
        output: msg,
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_in_cloud',
        requestedMode: 'ONLY_IN_CLOUD',
        observedInferenceSource: 'NONE',
        rawSdkInferenceSource: null,
        ok: false,
        latencyMs: 0,
        onlineAtStart,
        detail: msg,
      });
      await onRefreshEnv();
    } finally {
      setRunningCloudProbe(false);
    }
  };

  const prepLabel =
    envReport?.availability === 'available'
      ? 'Ready on this device'
      : envReport?.availability === 'downloadable'
        ? 'Available to download'
        : envReport?.availability === 'downloading'
          ? 'Downloading…'
          : envReport?.availability === 'unavailable'
            ? 'Unavailable on this profile/device'
            : 'Unsupported browser';

  return (
    <div className="settings-stage" data-testid="settings-screen">
      <div className="settings-container">
        <div className="segmented-tabs" role="tablist" aria-label="Settings sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'device'}
            className={`seg-tab ${activeTab === 'device' ? 'seg-tab-active' : ''}`}
            onClick={() => onChangeTab('device')}
            data-testid="settings-tab-device"
          >
            This device
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'cloud'}
            className={`seg-tab ${activeTab === 'cloud' ? 'seg-tab-active' : ''}`}
            onClick={() => onChangeTab('cloud')}
            data-testid="settings-tab-cloud"
          >
            Cloud
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'data'}
            className={`seg-tab ${activeTab === 'data' ? 'seg-tab-active' : ''}`}
            onClick={() => onChangeTab('data')}
            data-testid="settings-tab-data"
          >
            Local data
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'diagnostics'}
            className={`seg-tab ${activeTab === 'diagnostics' ? 'seg-tab-active' : ''}`}
            onClick={() => onChangeTab('diagnostics')}
            data-testid="settings-tab-diagnostics"
          >
            Diagnostics
          </button>
        </div>

        {/* 1. THIS DEVICE */}
        {activeTab === 'device' && (
          <>
            <section className="settings-card">
              <h3>On-device AI &amp; offline readiness</h3>
              <div className="kv-grid">
                <div className="kv-item">
                  <span className="kv-label">Browser</span>
                  <span className="kv-value" data-testid="detected-browser">
                    {envReport?.userAgentSummary ?? 'Checking…'}
                  </span>
                </div>
                <div className="kv-item">
                  <span className="kv-label">Model preparation</span>
                  <span className="kv-value" data-testid="local-availability-status">
                    {prepLabel}
                  </span>
                </div>
                <div className="kv-item">
                  <span className="kv-label">Observed local execution</span>
                  <span className="kv-value" data-testid="observed-local-execution-status">
                    {hasObservedLocalExecution
                      ? 'Processed on this device'
                      : 'No completed run observed yet'}
                  </span>
                </div>
                <div className="kv-item">
                  <span className="kv-label">Offline app shell</span>
                  <span className="kv-value" data-testid="offline-shell-status">
                    {envReport?.appShellCachedOffline
                      ? 'Cached for offline open'
                      : 'Not cached (dev server or first install pending)'}
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={preparingLocalModel || !envReport?.hasPromptApiGlobal}
                  onClick={() => void onPrepareLocalAi()}
                  data-testid="prepare-local-ai-btn"
                >
                  {preparingLocalModel
                    ? `Preparing on-device AI (${prepareProgress ?? 0}%)…`
                    : 'Prepare local AI'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void onRefreshEnv()}
                  data-testid="refresh-capabilities-btn"
                >
                  Refresh status
                </button>
              </div>

              {prepareError && (
                <div className="callout-box callout-error" data-testid="prepare-local-ai-error">
                  {prepareError}
                </div>
              )}

              <div className="field-hint">
                Desktop Chrome 139+ setup: enable <code>chrome://flags/#prompt-api</code>,{' '}
                <code>chrome://flags/#prompt-api-multimodal-input</code>, and{' '}
                <code>chrome://flags/#gemma4-for-built-in-ai</code> (where available), then relaunch Chrome. Raw notes always stay in local storage and never fall back to cloud models.
              </div>
            </section>

            <section className="settings-card">
              <h3>Reviewer &amp; local request preferences</h3>
              <div className="field-group">
                <label className="field-label" htmlFor="settings-actor-input">
                  Reviewer name on confirmations
                </label>
                <input
                  id="settings-actor-input"
                  type="text"
                  className="text-input"
                  style={{ maxWidth: 320 }}
                  value={actorLabel}
                  onChange={(e) => onChangeActorLabel(e.target.value)}
                  data-testid="actor-label-input"
                />
                <span className="field-hint">
                  Recorded locally on confirmation timestamps for your own handoff notes. Does not authenticate identity.
                </span>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="settings-chunk-range">
                  On-device extraction chunk size: {chunkCharLimit.toLocaleString()} characters
                </label>
                <input
                  id="settings-chunk-range"
                  type="range"
                  min={INPUT_BUDGET.MIN_ON_DEVICE_CHUNK_CHARS}
                  max={INPUT_BUDGET.MAX_ON_DEVICE_CHUNK_CHARS}
                  step={200}
                  style={{ maxWidth: 360 }}
                  value={chunkCharLimit}
                  onChange={(e) => onChangeChunkCharLimit(Number(e.target.value))}
                />
                <span className="field-hint">
                  Smaller chunks keep single-turn requests well within Chrome’s on-device token window.
                </span>
              </div>
            </section>
          </>
        )}

        {/* 2. CLOUD */}
        {activeTab === 'cloud' && (
          <section className="settings-card">
            <h3>Firebase AI Logic &amp; App Check (Cloud suggestions)</h3>
            <p className="field-hint" style={{ margin: 0 }}>
              Optional cloud suggestions use <code>ONLY_IN_CLOUD</code> strictly on approved outgoing packets. Updating credentials or your reCAPTCHA Enterprise site key takes effect immediately without requiring a page reset.
            </p>

            <div className="kv-grid">
              <div className="kv-item">
                <span className="kv-label">Configuration status</span>
                <span className="kv-value" data-testid="cloud-config-status">
                  {envReport?.cloudConfigured ? 'Configured' : 'Not configured'}
                </span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Observed cloud execution</span>
                <span className="kv-value">
                  {hasObservedCloudExecution
                    ? 'Processed in cloud'
                    : 'No completed cloud run observed yet'}
                </span>
              </div>
            </div>

            {envReport?.cloudConfigIssue && (
              <div className="callout-box callout-warning">{envReport.cloudConfigIssue}</div>
            )}

            <form
              onSubmit={(e) => void handleSaveCloudConfig(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field-group">
                  <label className="field-label" htmlFor="cfg-project-id">
                    Firebase Project ID
                  </label>
                  <input
                    id="cfg-project-id"
                    type="text"
                    className="text-input"
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    data-testid="cloud-project-id-input"
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="cfg-api-key">
                    Firebase Web API Key
                  </label>
                  <input
                    id="cfg-api-key"
                    type="password"
                    className="text-input"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    data-testid="cloud-api-key-input"
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="cfg-app-id">
                    Firebase App ID
                  </label>
                  <input
                    id="cfg-app-id"
                    type="text"
                    className="text-input"
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    data-testid="cloud-app-id-input"
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="cfg-recaptcha-key">
                    reCAPTCHA Enterprise Site Key
                  </label>
                  <input
                    id="cfg-recaptcha-key"
                    type="text"
                    className="text-input"
                    value={recaptchaSiteKey}
                    onChange={(e) => setRecaptchaSiteKey(e.target.value)}
                    data-testid="cloud-recaptcha-key-input"
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="cfg-auth-domain">
                    Auth Domain (optional)
                  </label>
                  <input
                    id="cfg-auth-domain"
                    type="text"
                    className="text-input"
                    value={authDomain}
                    onChange={(e) => setAuthDomain(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="cfg-model-name">
                    Cloud Model Name
                  </label>
                  <input
                    id="cfg-model-name"
                    type="text"
                    className="text-input"
                    value={cloudModelName}
                    onChange={(e) => setCloudModelName(e.target.value)}
                    data-testid="cloud-model-name-input"
                  />
                </div>
              </div>

              {import.meta.env.DEV && (
                <div className="field-group">
                  <label className="field-label" htmlFor="cfg-debug-token">
                    Local Dev App Check Debug Token (development only)
                  </label>
                  <input
                    id="cfg-debug-token"
                    type="password"
                    className="text-input"
                    placeholder="true or registered debug UUID"
                    value={devDebugToken}
                    onChange={(e) => setDevDebugToken(e.target.value)}
                  />
                </div>
              )}

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5 }}>
                <input
                  type="checkbox"
                  checked={limitedUseTokens}
                  onChange={(e) => setLimitedUseTokens(e.target.checked)}
                />
                <span>Use limited-use App Check tokens</span>
              </label>

              {cloudSaveMessage && (
                <div className="callout-box" data-testid="cloud-config-saved-banner">
                  {cloudSaveMessage}
                </div>
              )}

              {appCheckStatus && (
                <div
                  className={`callout-box ${appCheckStatus.ok ? '' : 'callout-error'}`}
                  data-testid="appcheck-status-box"
                >
                  {appCheckStatus.detail}
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  data-testid="save-cloud-config-btn"
                >
                  Save cloud configuration
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleVerifyAppCheck()}
                  data-testid="verify-appcheck-btn"
                >
                  Verify App Check
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void handleClearCloudConfig()}
                >
                  Clear session override
                </button>
              </div>
            </form>
          </section>
        )}

        {/* 3. LOCAL DATA */}
        {activeTab === 'data' && (
          <section className="settings-card">
            <h3>Local IndexedDB storage</h3>
            <div className="kv-grid">
              <div className="kv-item">
                <span className="kv-label">Saved projects</span>
                <span className="kv-value">{workspaceCount}</span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Current project</span>
                <span className="kv-value">{activeWorkspaceName ?? 'None'}</span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Active sources</span>
                <span className="kv-value">
                  {activeSourceCount} / {INPUT_BUDGET.MAX_ACTIVE_SOURCES}
                </span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Items &amp; snapshots</span>
                <span className="kv-value">
                  {recordCount} items · {snapshotCount} snapshots
                </span>
              </div>
            </div>

            {quarantinedCount > 0 && (
              <div className="callout-box callout-warning" data-testid="quarantined-proposals-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <span>
                    {quarantinedCount} legacy cloud item{quarantinedCount === 1 ? ' was' : 's were'} quarantined during database upgrade because project ownership was unrecorded, preventing cross-project leakage.
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void onPurgeQuarantined()}
                  >
                    Clear quarantined items
                  </button>
                </div>
              </div>
            )}

            {activeWorkspaceName && (
              <div style={{ paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}>
                {confirmDeleteProject ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13.5, color: 'var(--error-text)' }}>
                      Permanently delete “{activeWorkspaceName}” and all of its sources, items, snapshots, and cloud suggestions?
                    </span>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => {
                        setConfirmDeleteProject(false);
                        void onDeleteCurrentProject();
                      }}
                      data-testid="confirm-delete-project-btn"
                    >
                      Delete permanently
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setConfirmDeleteProject(false)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => setConfirmDeleteProject(true)}
                    data-testid="delete-workspace-btn"
                  >
                    Delete current project…
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* 4. SECONDARY DIAGNOSTICS */}
        {activeTab === 'diagnostics' && (
          <>
            <section className="settings-card">
              <h3>Live runtime probes &amp; observed egress</h3>
              <p className="field-hint" style={{ margin: 0 }}>
                Runs bounded diagnostic probes through Firebase AI Logic and reports actual observed outcomes and browser Resource Timing cloud egress counts—never inferring “no fallback” merely from an error.
              </p>

              <div className="kv-grid">
                <div className="kv-item">
                  <span className="kv-label">Prompt API global</span>
                  <span className="kv-value" data-testid="prompt-api-present">
                    {envReport?.hasPromptApiGlobal
                      ? 'Present (window.LanguageModel)'
                      : 'Absent'}
                  </span>
                </div>
                <div className="kv-item">
                  <span className="kv-label">Network state</span>
                  <span className="kv-value">
                    {envReport?.online ? 'Online' : 'Offline'}
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={runningLocalProbe}
                  onClick={() => void handleRunLocalProbe()}
                  data-testid="run-on-device-probe-btn"
                >
                  {runningLocalProbe ? 'Running on-device probe…' : 'Run ONLY_ON_DEVICE probe'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={runningCloudProbe}
                  onClick={() => void handleRunCloudProbe()}
                  data-testid="run-cloud-probe-btn"
                >
                  {runningCloudProbe
                    ? 'Running synthetic cloud probe…'
                    : 'Run synthetic ONLY_IN_CLOUD probe'}
                </button>
              </div>

              {localProbeState && (
                <div
                  className={`callout-box ${localProbeState.ok ? '' : 'callout-error'}`}
                  data-testid="on-device-probe-result"
                >
                  <div>
                    <strong>Observed inferenceSource:</strong>{' '}
                    <span data-testid="on-device-inference-source">
                      {localProbeState.observedSource}
                    </span>
                    {localProbeState.latencyMs > 0 && ` · ${localProbeState.latencyMs}ms`}
                    {localProbeState.egressCount !== null &&
                      ` · Cloud model requests observed in Resource Timing: ${localProbeState.egressCount}`}
                  </div>
                  <pre className="raw-markdown-pre">{localProbeState.output}</pre>
                </div>
              )}

              {cloudProbeState && (
                <div
                  className={`callout-box ${cloudProbeState.ok ? '' : 'callout-error'}`}
                  data-testid="cloud-probe-result"
                >
                  <div>
                    <strong>Observed inferenceSource:</strong>{' '}
                    <span data-testid="cloud-inference-source">
                      {cloudProbeState.observedSource}
                    </span>
                    {cloudProbeState.modelName && ` · Model: ${cloudProbeState.modelName}`}
                    {cloudProbeState.latencyMs > 0 && ` · ${cloudProbeState.latencyMs}ms`}
                  </div>
                  <pre className="raw-markdown-pre">{cloudProbeState.output}</pre>
                </div>
              )}

              {envReport?.complianceNote && (
                <p className="field-hint" style={{ margin: 0 }}>
                  {envReport.complianceNote}
                </p>
              )}
            </section>

            <section className="settings-card">
              <h3>Recorded session observations ({observations.length})</h3>
              {observations.length === 0 ? (
                <p className="field-hint" style={{ margin: 0 }}>
                  No diagnostic or inference runs recorded yet.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {observations.slice(0, 15).map((obs) => (
                    <div
                      key={obs.id}
                      style={{
                        padding: '8px 10px',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-sm)',
                        fontSize: 12.5,
                        background: 'var(--bg-app)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <strong>
                          {obs.action} · {obs.requestedMode} → {obs.observedInferenceSource}
                        </strong>
                        <span className="mono">{new Date(obs.recordedAt).toLocaleTimeString()}</span>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                        {obs.detail}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};
