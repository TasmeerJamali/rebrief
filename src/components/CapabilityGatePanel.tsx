import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Cpu,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  inspectBrowserAndModelCapabilities,
  readResolvedFirebaseCloudConfig,
  saveSessionFirebaseConfigOverride,
  verifyAppCheckAttestation,
  type BrowserLocalAiEnvironmentReport,
} from '../ai/firebaseRuntime';
import {
  prepareLocalOnDeviceModel,
  runCapabilityGateOnDeviceProbe,
} from '../ai/onDeviceExtractor';
import { runCapabilityGateCloudProbe } from '../ai/cloudSynthesizer';
import { INPUT_BUDGET } from '../domain/limits';
import { createStableId } from '../domain/crypto';
import {
  listCapabilityObservations,
  recordCapabilityObservation,
  type CapabilityObservationLog,
} from '../storage/indexedDbStore';

interface CapabilityGatePanelProps {
  chunkCharLimit: number;
  onChangeChunkCharLimit: (next: number) => void;
  onLocalReadyChange?: (ready: boolean) => void;
}

export const CapabilityGatePanel: React.FC<CapabilityGatePanelProps> = ({
  chunkCharLimit,
  onChangeChunkCharLimit,
  onLocalReadyChange,
}) => {
  const [envReport, setEnvReport] = useState<BrowserLocalAiEnvironmentReport | null>(null);
  const [prepareStatus, setPrepareStatus] = useState<
    'idle' | 'preparing' | 'ready' | 'error'
  >('idle');
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [prepareMessage, setPrepareMessage] = useState<string | null>(null);

  const [onDeviceResult, setOnDeviceResult] = useState<{
    ok: boolean;
    observedSource: string;
    rawSdkSource: string | null;
    latencyMs: number;
    onlineAtRun: boolean;
    outputText: string;
  } | null>(null);
  const [runningOnDevice, setRunningOnDevice] = useState(false);

  const [cloudResult, setCloudResult] = useState<{
    ok: boolean;
    observedSource: string;
    rawSdkSource: string | null;
    modelName: string;
    latencyMs: number;
    outputText: string;
  } | null>(null);
  const [runningCloud, setRunningCloud] = useState(false);

  const [appCheckStatus, setAppCheckStatus] = useState<{
    ok: boolean;
    detail: string;
  } | null>(null);
  const [checkingAppCheck, setCheckingAppCheck] = useState(false);

  const [observations, setObservations] = useState<CapabilityObservationLog[]>([]);

  // Optional session-scoped config form for judges/local testing when .env.local is absent
  const [showSessionConfig, setShowSessionConfig] = useState(false);
  const [cfgApiKey, setCfgApiKey] = useState('');
  const [cfgProjectId, setCfgProjectId] = useState('');
  const [cfgAppId, setCfgAppId] = useState('');
  const [cfgRecaptchaKey, setCfgRecaptchaKey] = useState('');
  const [cfgCloudModel, setCfgCloudModel] = useState('gemini-4-hydrogen');

  const refreshEnvironment = useCallback(async () => {
    const report = await inspectBrowserAndModelCapabilities();
    setEnvReport(report);
    const logs = await listCapabilityObservations();
    setObservations(logs);
    if (report.availability === 'available') {
      onLocalReadyChange?.(true);
    }
  }, [onLocalReadyChange]);

  useEffect(() => {
    void refreshEnvironment();
    const handleOnline = () => void refreshEnvironment();
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOnline);
    };
  }, [refreshEnvironment]);

  const handlePrepareLocalAi = async () => {
    setPrepareStatus('preparing');
    setDownloadProgress(null);
    setPrepareMessage('Initializing Chrome on-device model via Firebase AI Logic...');
    const onlineAtStart = navigator.onLine;
    try {
      const res = await prepareLocalOnDeviceModel((fraction) => {
        setDownloadProgress(Math.round(fraction * 10000) / 100);
      });
      setPrepareStatus('ready');
      setPrepareMessage(
        `Local on-device model ready via model.initializeDeviceModel() in ${res.latencyMs}ms.`,
      );
      onLocalReadyChange?.(true);
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'prepare_local_ai',
        requestedMode: 'ONLY_ON_DEVICE',
        observedInferenceSource: 'ON_DEVICE',
        rawSdkInferenceSource: 'on_device',
        ok: true,
        latencyMs: res.latencyMs,
        onlineAtStart,
        detail: 'initializeDeviceModel() resolved cleanly.',
      });
      await refreshEnvironment();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPrepareStatus('error');
      setPrepareMessage(msg);
      onLocalReadyChange?.(false);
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
      await refreshEnvironment();
    }
  };

  const handleRunOnDeviceProbe = async () => {
    setRunningOnDevice(true);
    const onlineAtStart = navigator.onLine;
    try {
      const res = await runCapabilityGateOnDeviceProbe();
      setOnDeviceResult({
        ok: true,
        observedSource: res.observedInferenceSource,
        rawSdkSource: res.rawSdkInferenceSource,
        latencyMs: res.latencyMs,
        onlineAtRun: onlineAtStart,
        outputText: JSON.stringify(res.parsed, null, 2),
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_on_device',
        requestedMode: 'ONLY_ON_DEVICE',
        observedInferenceSource:
          res.observedInferenceSource === 'ON_DEVICE' ? 'ON_DEVICE' : 'NONE',
        rawSdkInferenceSource: res.rawSdkInferenceSource,
        ok: true,
        latencyMs: res.latencyMs,
        onlineAtStart,
        detail: `Structured JSON extracted (${onlineAtStart ? 'online' : 'offline'}); inferenceSource="${res.rawSdkInferenceSource}".`,
      });
      await refreshEnvironment();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setOnDeviceResult({
        ok: false,
        observedSource: 'NONE (Failed Closed — No Cloud Fallback)',
        rawSdkSource: null,
        latencyMs: 0,
        onlineAtRun: onlineAtStart,
        outputText: msg,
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
      await refreshEnvironment();
    } finally {
      setRunningOnDevice(false);
    }
  };

  const handleCheckAppCheck = async () => {
    setCheckingAppCheck(true);
    try {
      const res = await verifyAppCheckAttestation();
      setAppCheckStatus(res);
    } finally {
      setCheckingAppCheck(false);
    }
  };

  const handleRunCloudProbe = async () => {
    setRunningCloud(true);
    const onlineAtStart = navigator.onLine;
    try {
      const res = await runCapabilityGateCloudProbe();
      setCloudResult({
        ok: true,
        observedSource: res.observedInferenceSource,
        rawSdkSource: res.rawSdkInferenceSource,
        modelName: res.modelName,
        latencyMs: res.latencyMs,
        outputText: JSON.stringify(res.parsed, null, 2),
      });
      await recordCapabilityObservation({
        id: createStableId('obs'),
        recordedAt: new Date().toISOString(),
        action: 'test_in_cloud',
        requestedMode: 'ONLY_IN_CLOUD',
        observedInferenceSource:
          res.observedInferenceSource === 'IN_CLOUD' ? 'IN_CLOUD' : 'NONE',
        rawSdkInferenceSource: res.rawSdkInferenceSource,
        ok: true,
        latencyMs: res.latencyMs,
        onlineAtStart,
        detail: `Cloud structured JSON verified (${res.modelName}); inferenceSource="${res.rawSdkInferenceSource}".`,
      });
      await refreshEnvironment();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudResult({
        ok: false,
        observedSource: 'NONE',
        rawSdkSource: null,
        modelName: envReport?.cloudModelName ?? 'gemini-4-hydrogen',
        latencyMs: 0,
        outputText: msg,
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
      await refreshEnvironment();
    } finally {
      setRunningCloud(false);
    }
  };

  const handleSaveSessionOverride = (e: React.FormEvent) => {
    e.preventDefault();
    saveSessionFirebaseConfigOverride({
      apiKey: cfgApiKey,
      projectId: cfgProjectId,
      appId: cfgAppId,
      recaptchaEnterpriseSiteKey: cfgRecaptchaKey,
      useLimitedUseAppCheckTokens: false,
      cloudModelName: cfgCloudModel || 'gemini-4-hydrogen',
    });
    setShowSessionConfig(false);
    void refreshEnvironment();
  };

  const handleClearSessionOverride = () => {
    saveSessionFirebaseConfigOverride(null);
    setAppCheckStatus(null);
    setCloudResult(null);
    void refreshEnvironment();
  };

  const resolvedCfg = readResolvedFirebaseCloudConfig();

  return (
    <section className="capability-panel" aria-label="Hybrid AI Capability Gate and Diagnostics">
      <div className="capability-header">
        <div>
          <span className="eyebrow-tag">Gate 1 — Real Runtime Verification</span>
          <h2>Firebase AI Logic Hybrid Capability &amp; Privacy Diagnostics</h2>
          <p className="muted-copy">
            Proves real <code>ONLY_ON_DEVICE</code> and <code>ONLY_IN_CLOUD</code> execution,
            structured JSON schemas, App Check enforcement, and offline local readiness without
            mocking model responses.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void refreshEnvironment()}
          data-testid="refresh-capabilities-btn"
        >
          <RefreshCw size={15} aria-hidden="true" />
          Re-check Environment
        </button>
      </div>

      {envReport && (
        <div className="diag-grid">
          <div className="diag-card" data-testid="diag-browser-card">
            <div className="diag-card-title">
              <Cpu size={16} aria-hidden="true" />
              <span>1. Desktop Chrome &amp; Local Prompt API</span>
            </div>
            <dl className="diag-kv">
              <div>
                <dt>Detected Browser</dt>
                <dd data-testid="detected-browser">{envReport.userAgentSummary}</dd>
              </div>
              <div>
                <dt>Prompt API Global</dt>
                <dd data-testid="prompt-api-present">
                  {envReport.hasPromptApiGlobal ? 'Present (window.LanguageModel)' : 'Missing'}
                </dd>
              </div>
              <div>
                <dt>Local Model Availability</dt>
                <dd>
                  <span
                    className={`status-pill status-${envReport.availability === 'available' ? 'accepted' : envReport.availability === 'downloadable' || envReport.availability === 'downloading' ? 'review' : 'unverified'}`}
                    data-testid="local-availability-status"
                  >
                    {envReport.availability.toUpperCase()}
                  </span>
                </dd>
              </div>
              <div>
                <dt>Network State</dt>
                <dd data-testid="network-online-status">
                  {envReport.online ? (
                    <span className="inline-icon-text">
                      <Wifi size={14} aria-hidden="true" /> Online
                    </span>
                  ) : (
                    <span className="inline-icon-text">
                      <WifiOff size={14} aria-hidden="true" /> Offline (Local-only active)
                    </span>
                  )}
                </dd>
              </div>
            </dl>
            <p className="micro-note">{envReport.complianceNote}</p>

            <div className="diag-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handlePrepareLocalAi()}
                disabled={prepareStatus === 'preparing'}
                data-testid="prepare-local-ai-btn"
              >
                <Cpu size={15} aria-hidden="true" />
                {prepareStatus === 'preparing' ? 'Preparing Local AI…' : 'Prepare local AI'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handleRunOnDeviceProbe()}
                disabled={runningOnDevice}
                data-testid="run-on-device-probe-btn"
              >
                <Activity size={15} aria-hidden="true" />
                {runningOnDevice ? 'Running ON_DEVICE…' : 'Run ONLY_ON_DEVICE Probe'}
              </button>
            </div>

            {downloadProgress !== null && prepareStatus === 'preparing' && (
              <div className="progress-box" role="status">
                Downloading local weights: <strong>{downloadProgress}%</strong>
              </div>
            )}

            {prepareMessage && (
              <div
                className={`probe-banner ${prepareStatus === 'error' ? 'probe-error' : 'probe-ok'}`}
                data-testid="prepare-local-ai-result"
              >
                {prepareStatus === 'error' ? (
                  <AlertTriangle size={15} aria-hidden="true" />
                ) : (
                  <CheckCircle2 size={15} aria-hidden="true" />
                )}
                <span>{prepareMessage}</span>
              </div>
            )}

            {onDeviceResult && (
              <div
                className={`probe-result-box ${onDeviceResult.ok ? 'probe-ok' : 'probe-error'}`}
                data-testid="on-device-probe-result"
              >
                <div className="probe-meta">
                  <strong>
                    Observed inferenceSource:{' '}
                    <code data-testid="on-device-inference-source">
                      {onDeviceResult.observedSource}
                    </code>
                  </strong>
                  {onDeviceResult.rawSdkSource && (
                    <span>
                      SDK raw: <code>{onDeviceResult.rawSdkSource}</code> ·{' '}
                      {onDeviceResult.latencyMs}ms ·{' '}
                      {onDeviceResult.onlineAtRun ? 'Online' : 'Offline'}
                    </span>
                  )}
                </div>
                <pre className="code-preview">{onDeviceResult.outputText}</pre>
              </div>
            )}
          </div>

          <div className="diag-card" data-testid="diag-cloud-card">
            <div className="diag-card-title">
              <Cloud size={16} aria-hidden="true" />
              <span>2. Cloud Synthesis &amp; App Check Attestation</span>
            </div>
            <dl className="diag-kv">
              <div>
                <dt>Firebase Cloud Config</dt>
                <dd data-testid="cloud-config-status">
                  {envReport.cloudConfigured
                    ? `Configured (${resolvedCfg.config?.projectId} via ${resolvedCfg.config?.configSource})`
                    : 'Not Configured (Local/Offline Mode)'}
                </dd>
              </div>
              <div>
                <dt>App Check Provider</dt>
                <dd data-testid="app-check-config-status">
                  {envReport.appCheckConfigured
                    ? 'reCAPTCHA Enterprise Configured'
                    : 'Missing Site Key (Fails Closed)'}
                </dd>
              </div>
              <div>
                <dt>Cloud Target Model</dt>
                <dd>
                  <code>{envReport.cloudModelName}</code>
                </dd>
              </div>
            </dl>

            {envReport.cloudConfigIssue && (
              <p className="micro-note warning-note" data-testid="cloud-config-issue">
                {envReport.cloudConfigIssue}
              </p>
            )}

            <div className="diag-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handleCheckAppCheck()}
                disabled={checkingAppCheck}
                data-testid="verify-app-check-btn"
              >
                <ShieldCheck size={15} aria-hidden="true" />
                {checkingAppCheck ? 'Checking…' : 'Verify App Check'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleRunCloudProbe()}
                disabled={runningCloud}
                data-testid="run-cloud-probe-btn"
              >
                <Cloud size={15} aria-hidden="true" />
                {runningCloud ? 'Running IN_CLOUD…' : 'Run ONLY_IN_CLOUD Synthetic Probe'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowSessionConfig((v) => !v)}
                data-testid="toggle-session-config-btn"
              >
                <KeyRound size={14} aria-hidden="true" />
                {showSessionConfig ? 'Hide Session Config' : 'Session Firebase Config'}
              </button>
            </div>

            {showSessionConfig && (
              <form className="session-config-form" onSubmit={handleSaveSessionOverride}>
                <p className="micro-note">
                  Optional judge/developer session override (held in browser{' '}
                  <code>sessionStorage</code> only for this tab; cleared when tab closes).
                </p>
                <div className="form-row-grid">
                  <label>
                    <span>Firebase API Key</span>
                    <input
                      type="text"
                      value={cfgApiKey}
                      onChange={(e) => setCfgApiKey(e.target.value)}
                      placeholder="AIza..."
                      required
                    />
                  </label>
                  <label>
                    <span>Project ID</span>
                    <input
                      type="text"
                      value={cfgProjectId}
                      onChange={(e) => setCfgProjectId(e.target.value)}
                      placeholder="your-project-id"
                      required
                    />
                  </label>
                  <label>
                    <span>Web App ID</span>
                    <input
                      type="text"
                      value={cfgAppId}
                      onChange={(e) => setCfgAppId(e.target.value)}
                      placeholder="1:...:web:..."
                      required
                    />
                  </label>
                  <label>
                    <span>reCAPTCHA Enterprise Site Key</span>
                    <input
                      type="text"
                      value={cfgRecaptchaKey}
                      onChange={(e) => setCfgRecaptchaKey(e.target.value)}
                      placeholder="6Lc..."
                      required
                    />
                  </label>
                  <label>
                    <span>Cloud Model</span>
                    <input
                      type="text"
                      value={cfgCloudModel}
                      onChange={(e) => setCfgCloudModel(e.target.value)}
                      placeholder="gemini-4-hydrogen"
                    />
                  </label>
                </div>
                <div className="diag-actions">
                  <button type="submit" className="btn btn-primary">
                    Apply Session Config
                  </button>
                  {resolvedCfg.config?.configSource === 'session_override' && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleClearSessionOverride}
                    >
                      Clear Session Override
                    </button>
                  )}
                </div>
              </form>
            )}

            {appCheckStatus && (
              <div
                className={`probe-banner ${appCheckStatus.ok ? 'probe-ok' : 'probe-error'}`}
                data-testid="app-check-probe-result"
              >
                {appCheckStatus.ok ? (
                  <CheckCircle2 size={15} aria-hidden="true" />
                ) : (
                  <AlertTriangle size={15} aria-hidden="true" />
                )}
                <span>{appCheckStatus.detail}</span>
              </div>
            )}

            {cloudResult && (
              <div
                className={`probe-result-box ${cloudResult.ok ? 'probe-ok' : 'probe-error'}`}
                data-testid="cloud-probe-result"
              >
                <div className="probe-meta">
                  <strong>
                    Observed inferenceSource:{' '}
                    <code data-testid="cloud-inference-source">
                      {cloudResult.observedSource}
                    </code>
                  </strong>
                  {cloudResult.rawSdkSource && (
                    <span>
                      SDK raw: <code>{cloudResult.rawSdkSource}</code> ·{' '}
                      <code>{cloudResult.modelName}</code> · {cloudResult.latencyMs}ms
                    </span>
                  )}
                </div>
                <pre className="code-preview">{cloudResult.outputText}</pre>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="diag-footer-row">
        <div className="chunk-tuning">
          <label htmlFor="chunk-size-input">
            <strong>Conservative Per-Request On-Device Chunk Limit:</strong>{' '}
            <span>{chunkCharLimit.toLocaleString()} chars</span> (Import ceiling:{' '}
            {INPUT_BUDGET.MAX_ACTIVE_SOURCES} sources ×{' '}
            {INPUT_BUDGET.MAX_SOURCE_CHARS.toLocaleString()} chars; characters ≠ tokens)
          </label>
          <input
            id="chunk-size-input"
            type="range"
            min={INPUT_BUDGET.MIN_ON_DEVICE_CHUNK_CHARS}
            max={INPUT_BUDGET.MAX_ON_DEVICE_CHUNK_CHARS}
            step={200}
            value={chunkCharLimit}
            onChange={(e) => onChangeChunkCharLimit(Number(e.target.value))}
          />
        </div>
      </div>

      {observations.length > 0 && (
        <div className="observation-ledger">
          <h3>Recorded Runtime Inference Observations (Local IndexedDB)</h3>
          <table className="obs-table">
            <thead>
              <tr>
                <th>Time (UTC)</th>
                <th>Action</th>
                <th>Mode</th>
                <th>Observed Source</th>
                <th>Network</th>
                <th>Latency</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {observations.slice(0, 10).map((obs) => (
                <tr key={obs.id}>
                  <td>{obs.recordedAt.slice(11, 19)}</td>
                  <td>{obs.action}</td>
                  <td>
                    <code>{obs.requestedMode}</code>
                  </td>
                  <td>
                    <span
                      className={`status-pill status-${obs.ok ? 'accepted' : 'unverified'}`}
                    >
                      {obs.observedInferenceSource}
                    </span>
                  </td>
                  <td>{obs.onlineAtStart ? 'Online' : 'Offline'}</td>
                  <td>{obs.latencyMs > 0 ? `${obs.latencyMs}ms` : '—'}</td>
                  <td>{obs.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
