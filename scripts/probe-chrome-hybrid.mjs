/**
 * Real Desktop Chrome Hardware & Hybrid AI Diagnostic Probe — Firebase AI Logic (`firebase@13.4.0`).
 *
 * Launches desktop Google Chrome against an isolated, git-ignored profile with Chrome 158's
 * Built-in AI flags enabled (`#prompt-api`, `#prompt-api-multimodal-input`, and
 * `#gemma4-for-built-in-ai`), attaches an independent CDP Network egress listener, and records
 * actual observed outcomes (never fabricating "no fallback" from caught exceptions) to
 * `evidence/gate1-chrome-observation.json`.
 */

import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveChromeExecutable() {
  const override = process.env.CHROME_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if (override && fs.existsSync(override)) {
    return override;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];

  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

function redactLocalPaths(text) {
  if (!text) return text;
  const repoRoot = process.cwd();
  const homeDir = os.homedir();
  return text
    .split(repoRoot)
    .join('<REPO_ROOT>')
    .split(repoRoot.replace(/\\/g, '/'))
    .join('<REPO_ROOT>')
    .split(homeDir)
    .join('<USER_HOME>')
    .split(homeDir.replace(/\\/g, '/'))
    .join('<USER_HOME>');
}

const CHROME_EXE = resolveChromeExecutable();
const PREVIEW_URL = 'http://127.0.0.1:4179';
const CDP_PORT = 9255;

const CLOUD_MODEL_HOSTS = [
  'firebasevertexai.googleapis.com',
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'firebaseappcheck.googleapis.com',
];

async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const server = spawn(
    process.execPath,
    [
      './node_modules/vite/bin/vite.js',
      'preview',
      '--port',
      '4179',
      '--strictPort',
      '--host',
      '127.0.0.1',
    ],
    { cwd: process.cwd(), stdio: 'pipe', shell: false },
  );

  let chromeProc = null;
  const evidenceDir = path.join(process.cwd(), 'evidence');
  const profileDir = path.join(
    evidenceDir,
    'local-debug',
    'chrome-gemma4-probe-profile',
  );

  try {
    await waitForHttp(PREVIEW_URL);
    fs.mkdirSync(profileDir, { recursive: true });

    // Pre-configure Chrome 158 labs experiments including Gemma 4 for Built-in AI
    const localStatePath = path.join(profileDir, 'Local State');
    if (!fs.existsSync(localStatePath)) {
      fs.writeFileSync(
        localStatePath,
        JSON.stringify({
          browser: {
            enabled_labs_experiments: [
              'gemma4-for-built-in-ai@1',
              'prompt-api@1',
              'prompt-api-multimodal-input@1',
            ],
          },
        }),
      );
    }

    chromeProc = spawn(
      CHROME_EXE,
      [
        `--user-data-dir=${profileDir}`,
        `--remote-debugging-port=${CDP_PORT}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--enable-features=AIApiFoundationalModel:model_version/v4,OptimizationGuideManifestBroker,AIPromptAPI,AIPromptAPIMultimodalInput',
        PREVIEW_URL,
      ],
      { stdio: 'pipe', shell: false },
    );

    await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 20000);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    const context = browser.contexts()[0];
    const page = context.pages()[0] || (await context.newPage());

    // Independent CDP network egress observer
    const cdpSession = await context.newCDPSession(page);
    await cdpSession.send('Network.enable');
    const observedExternalRequests = [];
    cdpSession.on('Network.requestWillBeSent', (evt) => {
      try {
        const u = new URL(evt.request.url);
        if (u.origin !== PREVIEW_URL && !u.protocol.startsWith('chrome')) {
          observedExternalRequests.push({
            method: evt.request.method,
            host: u.hostname,
            pathname: u.pathname,
          });
        }
      } catch {
        // ignore non-standard URLs
      }
    });

    await page.goto(PREVIEW_URL, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-settings-btn').click();
    await page.waitForSelector('[data-testid="local-availability-status"]', {
      timeout: 15000,
    });
    await page.getByTestId('refresh-capabilities-btn').click();
    await page.waitForTimeout(500);

    const detectedBrowser = (
      await page.textContent('[data-testid="detected-browser"]')
    )?.trim();
    const initialAvailability = (
      await page.textContent('[data-testid="local-availability-status"]')
    )?.trim();

    console.log('1. Browser & initial preparation status:', {
      detectedBrowser,
      initialAvailability,
    });

    // 2. Click Prepare local AI if enabled
    const prepBtn = page.getByTestId('prepare-local-ai-btn');
    let prepareOutcome = 'Skipped (Prompt API global absent)';
    if (await prepBtn.isEnabled()) {
      await prepBtn.click();
      const maxWaitMs = 5 * 60 * 1000;
      const start = Date.now();
      while (Date.now() - start < maxWaitMs) {
        const disabled = await prepBtn.isDisabled();
        const label = (await prepBtn.textContent())?.trim() || '';
        if (!disabled && !label.startsWith('Preparing')) {
          break;
        }
        await page.waitForTimeout(1000);
      }
      const prepErr = await page
        .getByTestId('prepare-local-ai-error')
        .textContent()
        .catch(() => null);
      prepareOutcome = prepErr ? `Error: ${prepErr.trim()}` : 'Completed without error';
    }
    const postPrepareAvailability = (
      await page.textContent('[data-testid="local-availability-status"]')
    )?.trim();

    // 3. Open Diagnostics sub-tab and run ONLY_ON_DEVICE probe ONLINE
    await page.getByTestId('settings-tab-diagnostics').click();
    const promptApiPresent = (
      await page.textContent('[data-testid="prompt-api-present"]')
    )?.trim();

    const beforeOnlineIdx = observedExternalRequests.length;
    await page.getByTestId('run-on-device-probe-btn').click();
    await page.waitForSelector('[data-testid="on-device-probe-result"]', {
      timeout: 60000,
    });
    await page.waitForFunction(
      () => {
        const b = document.querySelector('[data-testid="run-on-device-probe-btn"]');
        return b && !b.hasAttribute('disabled');
      },
      null,
      { timeout: 60000 },
    );
    const onlineLocalRequests = observedExternalRequests
      .slice(beforeOnlineIdx)
      .filter((r) => CLOUD_MODEL_HOSTS.some((h) => r.host.includes(h)));
    const onlineSource = (
      await page.textContent('[data-testid="on-device-inference-source"]')
    )?.trim();
    const onlineOutput = (
      await page.locator('[data-testid="on-device-probe-result"] pre').textContent()
    )?.trim();

    // 4. Disable network via CDP and run ONLY_ON_DEVICE probe OFFLINE
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.waitForTimeout(300);

    const beforeOfflineIdx = observedExternalRequests.length;
    await page.getByTestId('run-on-device-probe-btn').click();
    await page.waitForTimeout(300);
    await page.waitForFunction(
      () => {
        const b = document.querySelector('[data-testid="run-on-device-probe-btn"]');
        return b && !b.hasAttribute('disabled');
      },
      null,
      { timeout: 60000 },
    );
    const offlineLocalRequests = observedExternalRequests
      .slice(beforeOfflineIdx)
      .filter((r) => CLOUD_MODEL_HOSTS.some((h) => r.host.includes(h)));
    const offlineSource = (
      await page.textContent('[data-testid="on-device-inference-source"]')
    )?.trim();
    const offlineOutput = (
      await page.locator('[data-testid="on-device-probe-result"] pre').textContent()
    )?.trim();

    // Restore network
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    // 5. Run synthetic ONLY_IN_CLOUD probe and record actual outcome + CDP network requests
    const beforeCloudIdx = observedExternalRequests.length;
    await page.getByTestId('run-cloud-probe-btn').click();
    await page.waitForSelector('[data-testid="cloud-probe-result"]', { timeout: 30000 });
    await page.waitForFunction(
      () => {
        const b = document.querySelector('[data-testid="run-cloud-probe-btn"]');
        return b && !b.hasAttribute('disabled');
      },
      null,
      { timeout: 30000 },
    );
    const cloudRequests = observedExternalRequests
      .slice(beforeCloudIdx)
      .filter((r) => CLOUD_MODEL_HOSTS.some((h) => r.host.includes(h)));
    const cloudSource = (
      await page.textContent('[data-testid="cloud-inference-source"]')
    )?.trim();
    const cloudOutput = (
      await page.locator('[data-testid="cloud-probe-result"] pre').textContent()
    )?.trim();

    // 6. Inspect chrome://on-device-internals
    const diagPage = await context.newPage();
    await diagPage.goto('chrome://chrome-urls');
    await diagPage.waitForTimeout(400);
    await diagPage.evaluate(() => {
      const walk = (n) => {
        let out = [];
        if (n.tagName === 'BUTTON' || n.tagName === 'CR-BUTTON') out.push(n);
        if (n.shadowRoot) out.push(...walk(n.shadowRoot));
        n.childNodes.forEach((c) => {
          if (c.nodeType === 1) out.push(...walk(c));
        });
        return out;
      };
      walk(document.body)
        .find((el) => /enable/i.test(el.textContent || ''))
        ?.click();
    });
    await diagPage.waitForTimeout(400);
    await diagPage.goto('chrome://on-device-internals');
    await diagPage.waitForTimeout(1000);
    const internalsSummary = await diagPage.evaluate(() => {
      const walkText = (n) => {
        let t = '';
        if (n.nodeType === 3) t += n.textContent + ' ';
        if (n.shadowRoot) t += walkText(n.shadowRoot) + '\n';
        n.childNodes.forEach((c) => {
          t += walkText(c);
        });
        return t;
      };
      return walkText(document.body)
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n')
        .slice(0, 3500);
    });

    const receipt = {
      recordedAt: new Date().toISOString(),
      browser: {
        executable: redactLocalPaths(CHROME_EXE),
        detectedUiSummary: detectedBrowser,
        promptApiPresent,
        chromeFlagsConfigured: [
          'chrome://flags/#gemma4-for-built-in-ai',
          'chrome://flags/#prompt-api',
          'chrome://flags/#prompt-api-multimodal-input',
        ],
        resolvedChromiumFeatures: [
          'AIApiFoundationalModel:model_version/v4',
          'OptimizationGuideManifestBroker',
          'AIPromptAPI',
          'AIPromptAPIMultimodalInput',
        ],
      },
      observations: {
        initialModelPreparationStatus: initialAvailability,
        prepareLocalAiOutcome: prepareOutcome,
        postPrepareModelPreparationStatus: postPrepareAvailability,
        onlineOnDeviceProbe: {
          requestedMode: 'ONLY_ON_DEVICE',
          observedInferenceSource: onlineSource,
          cdpObservedCloudModelRequestsCount: onlineLocalRequests.length,
          output: onlineOutput,
        },
        offlineOnDeviceProbe: {
          requestedMode: 'ONLY_ON_DEVICE',
          networkDisabledViaCdp: true,
          observedInferenceSource: offlineSource,
          cdpObservedCloudModelRequestsCount: offlineLocalRequests.length,
          output: offlineOutput,
        },
        syntheticCloudProbe: {
          requestedMode: 'ONLY_IN_CLOUD',
          observedInferenceSource: cloudSource,
          cdpObservedCloudModelRequestsCount: cloudRequests.length,
          output: cloudOutput,
        },
      },
      onDeviceInternalsSnapshot: redactLocalPaths(internalsSummary),
    };

    const outPath = path.join(evidenceDir, 'gate1-chrome-observation.json');
    fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + '\n');
    console.log(`Saved diagnostic observation receipt to ${outPath}`);

    await browser.close();
  } finally {
    if (chromeProc) {
      chromeProc.kill();
    }
    server.kill();
    if (process.env.CLEANUP_PROBE_PROFILE === '1') {
      await new Promise((r) => setTimeout(r, 500));
      fs.rmSync(path.join(evidenceDir, 'local-debug'), { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('Chrome hybrid probe failed:', err);
  process.exitCode = 1;
});
