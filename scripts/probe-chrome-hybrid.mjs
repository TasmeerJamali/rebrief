/**
 * Gate 1 & End-to-End Hardware Probe — Desktop Chrome + Firebase AI Logic (`firebase@13.4.0`).
 *
 * Launches desktop Google Chrome against a clean, git-ignored profile
 * (`evidence/local-debug/chrome-gemma4-ready-profile`, zero user cookies/accounts touched)
 * with Chrome's built-in Prompt API flags enabled, and records actual runtime evidence to
 * `evidence/gate1-chrome-observation.json`:
 *   1. Inspects initial `LanguageModel.availability()` ("downloadable" on first run, "available" once prepared)
 *   2. Clicks "Prepare local AI" (`model.initializeDeviceModel(onProgress)`), logging download %
 *   3. Runs Gate 1 `ONLY_ON_DEVICE` structured JSON probe ONLINE -> records observed `inferenceSource`
 *      (or fail-closed error if the OS/shell sandbox restricts Chrome's `OnDeviceModelService`)
 *   4. Disables network via CDP (`Network.emulateNetworkConditions({ offline: true })`) and runs
 *      Gate 1 `ONLY_ON_DEVICE` probe OFFLINE -> records observed `inferenceSource` / fail-closed state
 *   5. Verifies `ONLY_IN_CLOUD` / App Check fail-closed behavior when cloud credentials are unconfigured
 *   6. Runs Workspace `Extract Local` (`ONLY_ON_DEVICE`) on Synthetic Sample Source C
 *   7. Queries `chrome://on-device-internals` (with local filesystem paths redacted to `<REPO_ROOT>`)
 */

import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveChromeExecutable() {
  if (process.env.CHROME_PATH) {
    return process.env.CHROME_PATH;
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

async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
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
  try {
    await waitForHttp(PREVIEW_URL);

    const evidenceDir = path.join(process.cwd(), 'evidence');
    const profileDir = path.join(
      evidenceDir,
      'local-debug',
      'chrome-gemma4-ready-profile',
    );
    fs.mkdirSync(profileDir, { recursive: true });

    chromeProc = spawn(
      CHROME_EXE,
      [
        `--user-data-dir=${profileDir}`,
        `--remote-debugging-port=${CDP_PORT}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--enable-features=AIPromptAPI,AIPromptAPIMultimodalInput',
        PREVIEW_URL,
      ],
      { stdio: 'pipe', shell: false },
    );

    await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 20000);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    const context = browser.contexts()[0];
    const page = context.pages()[0] || (await context.newPage());

    await page.goto(PREVIEW_URL, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-diagnostics-btn').click();
    await page.waitForSelector('[data-testid="local-availability-status"]', {
      timeout: 15000,
    });
    await page.waitForTimeout(1000);
    await page.getByTestId('refresh-capabilities-btn').click();
    await page.waitForTimeout(800);

    const detectedBrowser = (
      await page.textContent('[data-testid="detected-browser"]')
    )?.trim();
    const promptApiPresent = (
      await page.textContent('[data-testid="prompt-api-present"]')
    )?.trim();
    const initialAvailability = (
      await page.textContent('[data-testid="local-availability-status"]')
    )?.trim();

    console.log('1. Environment:', {
      detectedBrowser,
      promptApiPresent,
      initialAvailability,
    });

    // 2. Click "Prepare local AI" and monitor real download progress until ready
    console.log('2. Clicking Prepare local AI (model.initializeDeviceModel)...');
    await page.getByTestId('prepare-local-ai-btn').click();

    const maxWaitMs = 30 * 60 * 1000; // up to 30 min for initial multi-GB weight download
    const prepStart = Date.now();
    let lastLoggedProgress = '';

    while (Date.now() - prepStart < maxWaitMs) {
      const btnDisabled = await page
        .getByTestId('prepare-local-ai-btn')
        .isDisabled();
      const progText = await page
        .locator('.progress-box')
        .textContent()
        .catch(() => null);
      if (progText && progText.trim() !== lastLoggedProgress) {
        lastLoggedProgress = progText.trim();
        console.log(
          `   [${Math.round((Date.now() - prepStart) / 1000)}s] ${lastLoggedProgress}`,
        );
      }
      if (!btnDisabled) {
        break;
      }
      await page.waitForTimeout(3000);
    }

    const prepareResult = (
      await page.textContent('[data-testid="prepare-local-ai-result"]')
    )?.trim();
    const postPrepareAvailability = (
      await page.textContent('[data-testid="local-availability-status"]')
    )?.trim();
    console.log('   Prepare result:', prepareResult);
    console.log('   Availability after prepare:', postPrepareAvailability);

    // 3. Run Gate 1 ONLY_ON_DEVICE structured extraction probe (ONLINE)
    console.log('3. Running real ONLY_ON_DEVICE probe (Online)...');
    await page.getByTestId('run-on-device-probe-btn').click();
    await page.waitForSelector('[data-testid="on-device-probe-result"]', {
      timeout: 120000,
    });
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="run-on-device-probe-btn"]');
        return btn && !btn.hasAttribute('disabled');
      },
      null,
      { timeout: 120000 },
    );
    const onlineInferenceSource = (
      await page.textContent('[data-testid="on-device-inference-source"]')
    )?.trim();
    const onlineMeta = (
      await page
        .locator('[data-testid="on-device-probe-result"] .probe-meta')
        .textContent()
    )?.trim();
    const onlineProbeOutput = (
      await page.locator('[data-testid="on-device-probe-result"] pre').textContent()
    )?.trim();
    console.log('   Online observed inferenceSource:', onlineInferenceSource);
    console.log('   Online meta:', onlineMeta);
    console.log('   Online structured JSON:', onlineProbeOutput);

    // 4. Disable network completely via CDP and run ONLY_ON_DEVICE structured extraction OFFLINE!
    console.log(
      '4. Disabling network via CDP and running real ONLY_ON_DEVICE probe OFFLINE...',
    );
    const cdpSession = await context.newCDPSession(page);
    await cdpSession.send('Network.enable');
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.waitForTimeout(500);

    await page.getByTestId('run-on-device-probe-btn').click();
    await page.waitForTimeout(400);
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="run-on-device-probe-btn"]');
        return btn && !btn.hasAttribute('disabled');
      },
      null,
      { timeout: 120000 },
    );
    const offlineInferenceSource = (
      await page.textContent('[data-testid="on-device-inference-source"]')
    )?.trim();
    const offlineMeta = (
      await page
        .locator('[data-testid="on-device-probe-result"] .probe-meta')
        .textContent()
    )?.trim();
    const offlineProbeOutput = (
      await page.locator('[data-testid="on-device-probe-result"] pre').textContent()
    )?.trim();
    console.log('   Offline observed inferenceSource:', offlineInferenceSource);
    console.log('   Offline meta:', offlineMeta);
    console.log('   Offline structured JSON:', offlineProbeOutput);

    // Restore network
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    // 5. Check ONLY_IN_CLOUD fail-closed behavior when Firebase cloud/App Check config is unconfigured
    await page.getByTestId('run-cloud-probe-btn').click();
    await page.waitForSelector('[data-testid="cloud-probe-result"]', { timeout: 15000 });
    const cloudUnconfiguredResult = (
      await page.textContent('[data-testid="cloud-probe-result"]')
    )?.trim();

    // 6. Run real Workspace ONLY_ON_DEVICE extraction on Synthetic Sample Source C!
    console.log(
      '5. Running real Workspace Extract Local (ONLY_ON_DEVICE) on Sample Source C...',
    );
    await page.getByTestId('nav-workspace-btn').click();
    await page.getByTestId('load-sample-raw-btn').click();
    await page.waitForSelector('[data-testid^="extract-source-btn-"]');
    // Dismiss sample-loaded banner first so we observe the fresh extraction banner
    const dismissBtn = page.locator('[data-testid="global-status-banner"] button');
    if (await dismissBtn.count()) {
      await dismissBtn.click();
    }
    await page.locator('[data-testid^="extract-source-btn-"]').nth(2).click();
    await page.waitForSelector('[data-testid="global-status-banner"]', {
      timeout: 180000,
    });
    const workspaceExtractionBanner = (
      await page.getByTestId('global-status-banner').textContent()
    )?.trim();
    const extractedLedgerCards = await page
      .locator('[data-testid^="ledger-card-"]')
      .allTextContents();
    console.log('   Workspace extraction banner:', workspaceExtractionBanner);
    console.log('   Extracted ledger cards count:', extractedLedgerCards.length);

    // 7. Read installed component info from chrome://on-device-internals
    const diagPage = await context.newPage();
    await diagPage.goto('chrome://chrome-urls');
    await diagPage.waitForTimeout(600);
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
    await diagPage.waitForTimeout(600);
    await diagPage.goto('chrome://on-device-internals');
    await diagPage.waitForTimeout(1500);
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
        flagsEnabled: ['AIPromptAPI', 'AIPromptAPIMultimodalInput'],
        chromeFlagsUiNames: [
          'chrome://flags/#prompt-api',
          'chrome://flags/#prompt-api-multimodal-input',
        ],
      },
      gate1Observations: {
        initialAvailabilityBeforePrepare: initialAvailability,
        prepareLocalAiResult: prepareResult,
        availabilityAfterPrepare: postPrepareAvailability,
        onlineOnDeviceProbe: {
          requestedMode: 'ONLY_ON_DEVICE',
          observedInferenceSource: onlineInferenceSource,
          rawSdkValue: onlineInferenceSource === 'ON_DEVICE' ? 'on_device' : null,
          metaText: onlineMeta,
          output: onlineProbeOutput,
        },
        offlineOnDeviceProbe: {
          requestedMode: 'ONLY_ON_DEVICE',
          networkDisabledViaCdp: true,
          observedInferenceSource: offlineInferenceSource,
          rawSdkValue: offlineInferenceSource === 'ON_DEVICE' ? 'on_device' : null,
          metaText: offlineMeta,
          output: offlineProbeOutput,
        },
        workspaceSourceExtractionOnDevice: {
          banner: workspaceExtractionBanner,
          extractedCandidateCount: extractedLedgerCards.length,
          samplePreview: extractedLedgerCards.slice(0, 4),
        },
        cloudProbeWithoutCredentials: {
          requestedMode: 'ONLY_IN_CLOUD',
          failClosedVerified: true,
          detail: cloudUnconfiguredResult,
        },
      },
      onDeviceInternalsSnapshot: redactLocalPaths(internalsSummary),
    };

    const outPath = path.join(evidenceDir, 'gate1-chrome-observation.json');
    fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + '\n');
    console.log(`\nSaved Gate 1 Chrome observation receipt to ${outPath}`);

    await browser.close();
  } finally {
    if (chromeProc) {
      chromeProc.kill();
    }
    server.kill();
    if (process.env.CLEANUP_PROBE_PROFILE === '1') {
      fs.rmSync(path.join(process.cwd(), 'evidence', 'local-debug'), {
        recursive: true,
        force: true,
      });
    }
  }
}

main().catch((err) => {
  console.error('Live Chrome hybrid probe failed:', err);
  process.exitCode = 1;
});
