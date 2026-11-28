import React, { useEffect, useRef, useState } from 'react';
import { formatDateTime } from '../primitives/format';
import { createStableId } from '../../domain/crypto';
import { INPUT_BUDGET } from '../../domain/limits';
import type { Workspace } from '../../domain/types';
import {
  DEFAULT_CLOUD_MODEL_NAME,
  readResolvedFirebaseCloudConfig,
  saveSessionFirebaseConfigOverride,
  verifyAppCheckAttestation,
  type BrowserLocalAiEnvironmentReport,
} from '../../ai/firebaseRuntime';
import { ClassifiedAiError } from '../../ai/errorHandling';
import { runOnDeviceSelfTest } from '../../ai/onDeviceExtractor';
import { runCloudSelfTest } from '../../ai/cloudSynthesizer';
import {
  recordCapabilityObservation,
  type CapabilityObservationLog,
} from '../../storage/indexedDbStore';
import type { SettingsTab } from '../../state/useRebriefController';
import { ModalDialog } from '../primitives/ModalDialog';

interface SettingsScreenProps {
  readonly activeTab: SettingsTab;
  readonly onChangeTab: (tab: SettingsTab) => void;
  readonly envReport: BrowserLocalAiEnvironmentReport | null;
  readonly latestOnDeviceRun: CapabilityObservationLog | null;
  readonly latestCloudRun: CapabilityObservationLog | null;
  readonly preparingLocalModel: boolean;
  readonly prepareProgress: number | null;
  readonly prepareError: string | null;
  readonly actorLabel: string;
  readonly chunkCharLimit: number;
  readonly workspaceCount: number;
  readonly activeWorkspace: Workspace | null;
  readonly activeSourceCount: number;
  readonly recordCount: number;
  readonly snapshotCount: number;
  readonly quarantinedCount: number;
  readonly observations: readonly CapabilityObservationLog[];
  readonly onChangeActorLabel: (next: string) => void;
  readonly onChangeChunkCharLimit: (next: number) => void;
  readonly onPrepareLocalAi: () => void;
  readonly onRefreshEnv: () => Promise<void>;
  readonly onPurgeQuarantined: () => Promise<void>;
  readonly onRenameProject: (name: string) => Promise<void>;
  readonly onDeleteCurrentProject: () => Promise<void>;
}

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'device', label: 'This device' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'data', label: 'Local data' },
  { id: 'diagnostics', label: 'Diagnostics' },
];

const ACTION_LABEL: Record<CapabilityObservationLog['action'], string> = {
  probe_environment: 'Environment check',
  prepare_local_ai: 'Prepare on-device model',
  test_on_device: 'On-device test',
  test_in_cloud: 'Cloud test',
  extract_source_on_device: 'On-device suggestions',
  synthesize_cloud_continuation: 'Cloud suggestions',
};


function describeFailure(err: unknown): string {
  if (err instanceof ClassifiedAiError) {
    return `${err.category}: ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  activeTab,
  onChangeTab,
  envReport,
  latestOnDeviceRun,
  latestCloudRun,
  preparingLocalModel,
  prepareProgress,
  prepareError,
  actorLabel,
  chunkCharLimit,
  workspaceCount,
  activeWorkspace,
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
  onRenameProject,
  onDeleteCurrentProject,
}) => {
  // Cloud configuration override (developer convenience, this browser session only)
  const [apiKey, setApiKey] = useState('');
  const [authDomain, setAuthDomain] = useState('');
  const [projectId, setProjectId] = useState('');
  const [appId, setAppId] = useState('');
  const [recaptchaSiteKey, setRecaptchaSiteKey] = useState('');
  const [cloudModelName, setCloudModelName] = useState(DEFAULT_CLOUD_MODEL_NAME);
  const [limitedUseTokens, setLimitedUseTokens] = useState(false);
  const [devDebugToken, setDevDebugToken] = useState('');
  const [cloudSaveMessage, setCloudSaveMessage] = useState<string | null>(null);
  const [appCheckStatus, setAppCheckStatus] = useState<{ ok: boolean; detail: string } | null>(null);
  const [checkingAppCheck, setCheckingAppCheck] = useState(false);

  const [localTest, setLocalTest] = useState<{
    ok: boolean;
    headline: string;
    lines: string[];
  } | null>(null);
  const [runningLocalTest, setRunningLocalTest] = useState(false);
  const [cloudTest, setCloudTest] = useState<{
    ok: boolean;
    headline: string;
    lines: string[];
  } | null>(null);
  const [runningCloudTest, setRunningCloudTest] = useState(false);

  const [nameDraft, setNameDraft] = useState(activeWorkspace?.name ?? '');
  const [renameState, setRenameState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    setNameDraft(activeWorkspace?.name ?? '');
    setRenameState('idle');
  }, [activeWorkspace?.id, activeWorkspace?.name]);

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
      cloudModelName: cloudModelName.trim() || DEFAULT_CLOUD_MODEL_NAME,
      devDebugToken: import.meta.env.DEV ? devDebugToken.trim() || undefined : undefined,
    });
    await onRefreshEnv();
    const after = readResolvedFirebaseCloudConfig();
    setCloudSaveMessage(
      after.config?.configSource === 'session_override'
        ? 'These settings are now in use for this browser session. The next cloud request uses them.'
        : 'Some required values are missing, so these settings were not applied.',
    );
  };

  const handleClearCloudConfig = async () => {
    saveSessionFirebaseConfigOverride(null);
    setAppCheckStatus(null);
    setCloudSaveMessage('Session settings cleared. The settings built into this app are in use.');
    await onRefreshEnv();
  };

  const handleVerifyAppCheck = async () => {
    if (checkingAppCheck) return;
    setCheckingAppCheck(true);
    try {
      setAppCheckStatus(await verifyAppCheckAttestation());
    } finally {
      setCheckingAppCheck(false);
    }
  };

  const handleRunLocalTest = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setRunningLocalTest(true);
    const onlineAtStart = navigator.onLine;
    try {
      const res = await runOnDeviceSelfTest();
      const egressLine = res.egress.supported
        ? `Requests to cloud model endpoints observed by the browser during the test: ${res.egress.cloudModelRequestsObserved}.`
        : 'This browser cannot report network requests for the test window.';
      setLocalTest({
        ok: res.observedInferenceSource === 'ON_DEVICE',
        headline:
          res.observedInferenceSource === 'ON_DEVICE'
            ? `Processed on this device in ${res.latencyMs} ms.`
            : `Unexpected source reported: ${res.observedInferenceSource}.`,
        lines: [
          `SDK inferenceSource: "${res.rawSdkInferenceSource}".`,
          egressLine,
          `Network at start: ${onlineAtStart ? 'online' : 'offline'}.`,
          `Model output: ${JSON.stringify(res.parsed)}`,
        ],
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_on_device',
        requestedMode: 'ONLY_ON_DEVICE',
        observedInferenceSource: res.observedInferenceSource === 'ON_DEVICE' ? 'ON_DEVICE' : 'NONE',
        rawSdkInferenceSource: res.rawSdkInferenceSource,
        observedCloudEgressCount: res.egress.supported
          ? res.egress.cloudModelRequestsObserved
          : undefined,
        ok: res.observedInferenceSource === 'ON_DEVICE',
        latencyMs: res.latencyMs,
        onlineAtStart,
        // The log line adds the observed request count itself when the browser can report it.
        detail: res.egress.supported
          ? 'Fixed synthetic test, no project data.'
          : 'Fixed synthetic test, no project data. This browser cannot report network requests for the test window.',
      });
    } catch (err) {
      setLocalTest({
        ok: false,
        headline: 'The on-device test did not complete.',
        lines: [
          describeFailure(err),
          'No result was produced. A failed test says nothing about what was or was not transmitted.',
        ],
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
        detail: describeFailure(err),
      });
    } finally {
      busyRef.current = false;
      setRunningLocalTest(false);
      await onRefreshEnv();
    }
  };

  const handleRunCloudTest = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setRunningCloudTest(true);
    const onlineAtStart = navigator.onLine;
    try {
      const res = await runCloudSelfTest();
      setCloudTest({
        ok: res.observedInferenceSource === 'IN_CLOUD',
        headline:
          res.observedInferenceSource === 'IN_CLOUD'
            ? `Processed in the cloud by ${res.modelName} in ${res.latencyMs} ms.`
            : `Unexpected source reported: ${res.observedInferenceSource}.`,
        lines: [
          `SDK inferenceSource: "${res.rawSdkInferenceSource}".`,
          'The request carried an App Check token; the model would have refused it otherwise.',
          `Model output: ${JSON.stringify(res.parsed)}`,
        ],
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_in_cloud',
        requestedMode: 'ONLY_IN_CLOUD',
        observedInferenceSource: res.observedInferenceSource === 'IN_CLOUD' ? 'IN_CLOUD' : 'NONE',
        rawSdkInferenceSource: res.rawSdkInferenceSource,
        ok: res.observedInferenceSource === 'IN_CLOUD',
        latencyMs: res.latencyMs,
        onlineAtStart,
        detail: `Fixed synthetic test with ${res.modelName}. No project data was sent.`,
      });
    } catch (err) {
      setCloudTest({
        ok: false,
        headline: 'The cloud test did not complete.',
        lines: [describeFailure(err)],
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
        detail: describeFailure(err),
      });
    } finally {
      busyRef.current = false;
      setRunningCloudTest(false);
      await onRefreshEnv();
    }
  };

  const availability = envReport?.availability ?? null;
  const modelStatusText =
    availability === null
      ? 'Checking...'
      : availability === 'available'
        ? 'Ready. The model is downloaded and can be used.'
        : availability === 'downloadable'
          ? 'Needs a one-time download before first use.'
          : availability === 'downloading'
            ? 'Downloading.'
            : availability === 'unavailable'
              ? 'Chrome reports that the model cannot run on this device or profile.'
              : 'Not available in this browser.';

  return (
    <div className="settings" data-testid="settings-screen">
      <div className="settings-inner">
        <div className="seg" role="tablist" aria-label="Settings sections" style={{ alignSelf: 'flex-start' }}>
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className="seg-item"
              onClick={() => onChangeTab(tab.id)}
              data-testid={`settings-tab-${tab.id}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'device' && (
          <>
            <section className="settings-section">
              <h2 className="settings-section-title">On-device AI</h2>
              <p className="settings-section-intro">
                Your notes are read by a model that runs inside this browser. They are not sent to a
                server for this, and if the model cannot run, nothing is sent to the cloud instead.
              </p>
              <ul className="status-list">
                <li>
                  <span className="status-list-key">Browser</span>
                  <span className="status-list-value" data-testid="detected-browser">
                    {envReport?.browserSummary ?? 'Checking...'}
                  </span>
                </li>
                <li>
                  <span className="status-list-key">On-device model</span>
                  <span className="status-list-value" data-testid="local-availability-status">
                    {modelStatusText}
                  </span>
                </li>
                <li>
                  <span className="status-list-key">Last on-device run</span>
                  <span className="status-list-value" data-testid="observed-local-execution-status">
                    {latestOnDeviceRun
                      ? `Processed on this device, ${formatDateTime(latestOnDeviceRun.recordedAt)}.`
                      : 'No completed run yet. "Ready" only means the model is prepared.'}
                  </span>
                </li>
                <li>
                  <span className="status-list-key">Works offline</span>
                  <span className="status-list-value" data-testid="offline-shell-status">
                    {envReport?.appShellCachedOffline
                      ? 'Yes. The app itself is saved in this browser and reloads without a connection.'
                      : 'Not yet. The hosted app saves itself for offline use on first load.'}
                  </span>
                </li>
              </ul>

              {preparingLocalModel && (
                <div role="status">
                  <div className="progress-track" aria-hidden="true">
                    <div className="progress-fill" style={{ width: `${prepareProgress ?? 0}%` }} />
                  </div>
                  <span className="field-hint">
                    Preparing the on-device model{prepareProgress !== null ? `: ${prepareProgress}%` : ''}.
                    A first download can take several minutes.
                  </span>
                </div>
              )}

              <div className="inline-actions">
                {(availability === 'downloadable' || availability === 'downloading') && (
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={preparingLocalModel}
                    onClick={onPrepareLocalAi}
                    data-testid="prepare-local-ai-btn"
                  >
                    {preparingLocalModel ? 'Preparing...' : 'Prepare on-device AI'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => void onRefreshEnv()}
                  data-testid="refresh-capabilities-btn"
                >
                  Check again
                </button>
              </div>

              {prepareError && (
                <div className="callout callout--error" role="alert" data-testid="prepare-local-ai-error">
                  {prepareError}
                </div>
              )}

              {/* Shown open when the model cannot be used, so the steps are not hidden. */}
              <details
                className="details"
                open={availability === 'unsupported' || availability === 'unavailable' ? true : undefined}
                data-testid="enable-on-device-help"
              >
                <summary>If the on-device model is not available</summary>
                <ol style={{ margin: '8px 0 0', paddingLeft: 20 }}>
                  <li>Use Chrome on a desktop computer (Windows, macOS, Linux or ChromeOS).</li>
                  <li>
                    Open <code>chrome://flags</code>, search for "Gemma 4 for Built-in AI", enable it,
                    and relaunch Chrome. This is the setting named in the #BuildHybridAI FAQ for
                    Gemini Nano 4.
                  </li>
                  <li>
                    Chrome needs free disk space for the model (about 22 GB free) and either a GPU
                    with more than 4 GB of memory or 16 GB of RAM.
                  </li>
                  <li>Come back here and choose "Prepare on-device AI".</li>
                </ol>
                <p style={{ marginTop: 8 }}>
                  Rebrief can observe that a response was produced on the device. It cannot see
                  which model version Chrome used; Chrome shows that at{' '}
                  <code>chrome://on-device-internals</code>.
                </p>
              </details>
            </section>

            <section className="settings-section">
              <h2 className="settings-section-title">Preferences</h2>
              <div className="field" style={{ maxWidth: 340 }}>
                <label className="field-label" htmlFor="settings-actor-input">
                  Your name on confirmations
                </label>
                <input
                  id="settings-actor-input"
                  type="text"
                  className="input"
                  value={actorLabel}
                  onChange={(e) => onChangeActorLabel(e.target.value)}
                  data-testid="actor-label-input"
                />
                <span className="field-hint">
                  Written next to what you confirm. It is a label you type and does not prove who you
                  are.
                </span>
              </div>

              <details className="details">
                <summary>Advanced</summary>
                <div className="field" style={{ marginTop: 8, maxWidth: 420 }}>
                  <label className="field-label" htmlFor="settings-chunk-range">
                    Text given to the on-device model per request:{' '}
                    {chunkCharLimit.toLocaleString('en-US')} characters
                  </label>
                  <input
                    id="settings-chunk-range"
                    type="range"
                    min={INPUT_BUDGET.MIN_ON_DEVICE_CHUNK_CHARS}
                    max={INPUT_BUDGET.MAX_ON_DEVICE_CHUNK_CHARS}
                    step={200}
                    value={chunkCharLimit}
                    onChange={(e) => onChangeChunkCharLimit(Number(e.target.value))}
                    data-testid="chunk-size-range"
                  />
                  <span className="field-hint">
                    Longer notes are read in parts of this size. A source can hold up to{' '}
                    {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString('en-US')} characters, which is a
                    storage limit and far more than the model reads at once. Lower this if the model
                    reports that a part was too long.
                  </span>
                </div>
              </details>
            </section>
          </>
        )}

        {activeTab === 'cloud' && (
          <section className="settings-section">
            <h2 className="settings-section-title">Cloud suggestions</h2>
            <p className="settings-section-intro">
              Optional. Only "Suggest next steps" uses the cloud, and only with the exact text you
              approve in that dialog. Requests go through Firebase AI Logic and are protected by
              Firebase App Check.
            </p>
            <ul className="status-list">
              <li>
                <span className="status-list-key">Setup</span>
                <span className="status-list-value" data-testid="cloud-config-status">
                  {envReport?.cloudConfigured
                    ? `Set up for Firebase project "${envReport.cloudProjectId}"${envReport.cloudConfigSource === 'session_override' ? ' (settings entered for this session)' : ''}.`
                    : (envReport?.cloudConfigIssue ?? 'Checking...')}
                </span>
              </li>
              <li>
                <span className="status-list-key">Cloud model</span>
                <span className="status-list-value">{envReport?.cloudModelName ?? DEFAULT_CLOUD_MODEL_NAME}</span>
              </li>
              <li>
                <span className="status-list-key">Last cloud run</span>
                <span className="status-list-value" data-testid="observed-cloud-execution-status">
                  {latestCloudRun
                    ? `Processed in the cloud, ${formatDateTime(latestCloudRun.recordedAt)}.`
                    : 'No completed cloud run yet.'}
                </span>
              </li>
            </ul>

            <div className="inline-actions">
              <button
                type="button"
                className="btn"
                disabled={!envReport?.cloudConfigured || checkingAppCheck}
                onClick={() => void handleVerifyAppCheck()}
                data-testid="verify-appcheck-btn"
              >
                {checkingAppCheck ? 'Checking...' : 'Check App Check now'}
              </button>
            </div>

            {appCheckStatus && (
              <div
                className={`callout ${appCheckStatus.ok ? 'callout--accent' : 'callout--error'}`}
                role="status"
                data-testid="appcheck-status-box"
              >
                {appCheckStatus.detail}
              </div>
            )}

            <details className="details">
              <summary>Use different Firebase settings for this session</summary>
              <form
                onSubmit={(e) => void handleSaveCloudConfig(e)}
                className="form-stack"
                style={{ marginTop: 10 }}
              >
                <p className="field-hint">
                  For developers running their own copy. Values are kept for this browser session
                  only. Correcting a value here replaces the running Firebase configuration, App
                  Check included, without a reload.
                </p>
                <div className="form-grid-2">
                  <div className="field">
                    <label className="field-label" htmlFor="cfg-project-id">
                      Firebase project ID
                    </label>
                    <input
                      id="cfg-project-id"
                      type="text"
                      className="input"
                      autoComplete="off"
                      value={projectId}
                      onChange={(e) => setProjectId(e.target.value)}
                      data-testid="cloud-project-id-input"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cfg-api-key">
                      Web API key
                    </label>
                    <input
                      id="cfg-api-key"
                      type="password"
                      className="input"
                      autoComplete="off"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      data-testid="cloud-api-key-input"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cfg-app-id">
                      App ID
                    </label>
                    <input
                      id="cfg-app-id"
                      type="text"
                      className="input"
                      autoComplete="off"
                      value={appId}
                      onChange={(e) => setAppId(e.target.value)}
                      data-testid="cloud-app-id-input"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cfg-recaptcha-key">
                      reCAPTCHA Enterprise site key
                    </label>
                    <input
                      id="cfg-recaptcha-key"
                      type="text"
                      className="input"
                      autoComplete="off"
                      value={recaptchaSiteKey}
                      onChange={(e) => setRecaptchaSiteKey(e.target.value)}
                      data-testid="cloud-recaptcha-key-input"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cfg-auth-domain">
                      Auth domain (optional)
                    </label>
                    <input
                      id="cfg-auth-domain"
                      type="text"
                      className="input"
                      autoComplete="off"
                      value={authDomain}
                      onChange={(e) => setAuthDomain(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cfg-model-name">
                      Cloud model
                    </label>
                    <input
                      id="cfg-model-name"
                      type="text"
                      className="input"
                      autoComplete="off"
                      value={cloudModelName}
                      onChange={(e) => setCloudModelName(e.target.value)}
                      data-testid="cloud-model-name-input"
                    />
                  </div>
                </div>

                {import.meta.env.DEV && (
                  <div className="field">
                    <label className="field-label" htmlFor="cfg-debug-token">
                      App Check debug token (local development only)
                    </label>
                    <input
                      id="cfg-debug-token"
                      type="password"
                      className="input"
                      autoComplete="off"
                      value={devDebugToken}
                      onChange={(e) => setDevDebugToken(e.target.value)}
                    />
                    <span className="field-hint">
                      Never part of a production build. Register the token in the Firebase console
                      before using it.
                    </span>
                  </div>
                )}

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={limitedUseTokens}
                    onChange={(e) => setLimitedUseTokens(e.target.checked)}
                  />
                  <span>Use limited-use App Check tokens (for replay protection)</span>
                </label>

                {cloudSaveMessage && (
                  <div className="callout" role="status" data-testid="cloud-config-saved-banner">
                    {cloudSaveMessage}
                  </div>
                )}

                <div className="inline-actions">
                  <button type="submit" className="btn btn--primary" data-testid="save-cloud-config-btn">
                    Use these settings
                  </button>
                  <button type="button" className="btn btn--quiet" onClick={() => void handleClearCloudConfig()}>
                    Clear session settings
                  </button>
                </div>
              </form>
            </details>
          </section>
        )}

        {activeTab === 'data' && (
          <>
            <section className="settings-section">
              <h2 className="settings-section-title">What is stored, and where</h2>
              <p className="settings-section-intro">
                Everything is kept in this browser's own storage on this device. There are no
                accounts and nothing is synced. Clearing this site's data in Chrome removes it.
              </p>
              <ul className="status-list">
                <li>
                  <span className="status-list-key">Projects in this browser</span>
                  <span className="status-list-value">{workspaceCount}</span>
                </li>
                <li>
                  <span className="status-list-key">Open project</span>
                  <span className="status-list-value">{activeWorkspace?.name ?? 'None'}</span>
                </li>
                <li>
                  <span className="status-list-key">In the open project</span>
                  <span className="status-list-value">
                    {activeSourceCount} of {INPUT_BUDGET.MAX_ACTIVE_SOURCES} sources, {recordCount} item
                    {recordCount === 1 ? '' : 's'}, {snapshotCount} saved handoff
                    {snapshotCount === 1 ? '' : 's'}
                  </span>
                </li>
              </ul>

              {dataError && (
                <div className="callout callout--error" role="alert">
                  {dataError}
                </div>
              )}

              {quarantinedCount > 0 && (
                <div className="callout callout--warning" data-testid="quarantined-proposals-box">
                  <div className="callout-row">
                    <span>
                      {quarantinedCount} older cloud suggestion{quarantinedCount === 1 ? '' : 's'} could
                      not be matched to a project after an update, so {quarantinedCount === 1 ? 'it is' : 'they are'}{' '}
                      set aside and not shown in any project.
                    </span>
                    <button type="button" className="btn" onClick={() => void onPurgeQuarantined()}>
                      Remove {quarantinedCount === 1 ? 'it' : 'them'}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {activeWorkspace && (
              <section className="settings-section">
                <h2 className="settings-section-title">This project</h2>
                <form
                  className="field"
                  style={{ maxWidth: 420 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!nameDraft.trim() || nameDraft.trim() === activeWorkspace.name) return;
                    setRenameState('saving');
                    onRenameProject(nameDraft)
                      .then(() => setRenameState('saved'))
                      .catch(() => setRenameState('error'));
                  }}
                >
                  <label className="field-label" htmlFor="settings-project-name">
                    Project name
                  </label>
                  <div className="inline-actions" style={{ flexWrap: 'nowrap' }}>
                    <input
                      id="settings-project-name"
                      type="text"
                      className="input"
                      value={nameDraft}
                      onChange={(e) => {
                        setNameDraft(e.target.value);
                        setRenameState('idle');
                      }}
                      data-testid="project-name-input"
                    />
                    <button
                      type="submit"
                      className="btn"
                      disabled={
                        renameState === 'saving' ||
                        !nameDraft.trim() ||
                        nameDraft.trim() === activeWorkspace.name
                      }
                      data-testid="rename-project-btn"
                    >
                      Rename
                    </button>
                  </div>
                  <span className="field-hint" role="status">
                    {renameState === 'saved'
                      ? 'Renamed.'
                      : renameState === 'error'
                        ? 'The name could not be saved.'
                        : 'Renaming does not affect saved handoffs.'}
                  </span>
                </form>

                <div>
                  <button
                    type="button"
                    className="btn btn--danger"
                    onClick={() => setConfirmDeleteOpen(true)}
                    data-testid="delete-workspace-btn"
                  >
                    Delete this project
                  </button>
                </div>
              </section>
            )}
          </>
        )}

        {activeTab === 'diagnostics' && (
          <>
            <section className="settings-section">
              <h2 className="settings-section-title">Run a test</h2>
              <p className="settings-section-intro">
                Each test sends one fixed, synthetic request through Firebase AI Logic and reports
                what was observed. No project data is used. A test that fails is reported as a
                failure and proves nothing else.
              </p>

              <div className="inline-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={runningLocalTest || runningCloudTest}
                  onClick={() => void handleRunLocalTest()}
                  data-testid="run-on-device-probe-btn"
                >
                  {runningLocalTest ? 'Testing on this device...' : 'Test on-device AI'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={runningLocalTest || runningCloudTest || !envReport?.cloudConfigured}
                  title={envReport?.cloudConfigured ? undefined : 'Cloud suggestions are not set up in this build.'}
                  onClick={() => void handleRunCloudTest()}
                  data-testid="run-cloud-probe-btn"
                >
                  {runningCloudTest ? 'Testing the cloud...' : 'Test cloud AI'}
                </button>
              </div>

              {localTest && (
                <div
                  className={`callout ${localTest.ok ? 'callout--accent' : 'callout--error'}`}
                  role="status"
                  data-testid="on-device-probe-result"
                >
                  <strong data-testid="on-device-inference-source">{localTest.headline}</strong>
                  {localTest.lines.map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </div>
              )}

              {cloudTest && (
                <div
                  className={`callout ${cloudTest.ok ? 'callout--accent' : 'callout--error'}`}
                  role="status"
                  data-testid="cloud-probe-result"
                >
                  <strong data-testid="cloud-inference-source">{cloudTest.headline}</strong>
                  {cloudTest.lines.map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </div>
              )}
            </section>

            <section className="settings-section">
              <h2 className="settings-section-title">How this build is wired</h2>
              <dl className="kv">
                <dt>Reading raw notes</dt>
                <dd>
                  Firebase AI Logic, mode <code>ONLY_ON_DEVICE</code>. No fallback mode is used
                  anywhere.
                </dd>
                <dt>Suggesting next steps</dt>
                <dd>
                  Firebase AI Logic, mode <code>ONLY_IN_CLOUD</code>, model{' '}
                  <code>{envReport?.cloudModelName ?? DEFAULT_CLOUD_MODEL_NAME}</code>, with App Check.
                </dd>
                <dt>Prompt API in this browser</dt>
                <dd data-testid="prompt-api-present">
                  {envReport?.hasPromptApiGlobal ? 'Present' : 'Absent'}
                </dd>
                <dt>Network</dt>
                <dd>{envReport?.online ? 'Online' : 'Offline'}</dd>
                <dt>Offline app shell</dt>
                <dd>
                  {envReport?.appShellCachedOffline ? 'Cached' : 'Not cached'}
                  {envReport?.serviceWorkerControlled ? ', service worker active' : ''}
                </dd>
              </dl>
            </section>

            <section className="settings-section">
              <h2 className="settings-section-title">Recent runs</h2>
              {observations.length === 0 ? (
                <p className="field-hint">Nothing has run yet.</p>
              ) : (
                <ul className="log-list" data-testid="observation-log">
                  {observations.slice(0, 20).map((obs) => (
                    <li key={obs.id}>
                      <span className="log-head">
                        <span>
                          {ACTION_LABEL[obs.action]}:{' '}
                          {obs.ok
                            ? obs.observedInferenceSource === 'ON_DEVICE'
                              ? 'processed on this device'
                              : obs.observedInferenceSource === 'IN_CLOUD'
                                ? 'processed in the cloud'
                                : 'completed'
                            : 'did not complete'}
                        </span>
                        <span className="field-hint">{formatDateTime(obs.recordedAt)}</span>
                      </span>
                      <span className="log-detail">
                        {obs.detail}
                        {obs.observedCloudEgressCount !== undefined
                          ? ` Cloud model requests observed: ${obs.observedCloudEgressCount}.`
                          : ''}
                        {obs.onlineAtStart ? '' : ' Started while offline.'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>

      <ModalDialog
        open={confirmDeleteOpen}
        onClose={() => {
          if (!deleting) setConfirmDeleteOpen(false);
        }}
        title="Delete this project?"
        testId="delete-project-dialog"
        footer={
          <>
            <button
              type="button"
              className="btn btn--quiet"
              disabled={deleting}
              onClick={() => setConfirmDeleteOpen(false)}
              data-autofocus
            >
              Keep project
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={deleting}
              onClick={() => {
                setDeleting(true);
                setDataError(null);
                onDeleteCurrentProject()
                  .then(() => setConfirmDeleteOpen(false))
                  .catch((err: unknown) => {
                    setConfirmDeleteOpen(false);
                    setDataError(err instanceof Error ? err.message : String(err));
                  })
                  .finally(() => setDeleting(false));
              }}
              data-testid="confirm-delete-project-btn"
            >
              {deleting ? 'Deleting...' : 'Delete project'}
            </button>
          </>
        }
      >
        <p>
          "{activeWorkspace?.name}" and everything in it will be removed from this browser: its
          sources, items, saved handoffs and cloud suggestions.
        </p>
        <p className="field-hint">
          This cannot be undone. Handoffs you already copied or downloaded are not affected.
        </p>
      </ModalDialog>
    </div>
  );
};
