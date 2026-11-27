import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { DEMO_UNSELECTED_PRIVATE_SENTINEL } from '../../src/domain/sampleData';

test.describe('Rebrief End-to-End Desktop Chrome Verification', () => {
  test('1. Ordinary pasted notes vertical journey: first-use -> paste sources -> manual items -> real comparison & supersession -> first-visit offline reload & offline export download', async ({
    context,
    page,
  }) => {
    await page.goto('/');

    // First-use screen shows clear copy and primary "Add notes" action
    await expect(page.getByTestId('welcome-empty-state')).toContainText(
      'Pick up where you left off.',
    );
    await page.getByTestId('first-use-add-notes-btn').click();

    // Import Note 1 (ordinary pasted text, zero sample IDs)
    await page.getByTestId('source-title-input').fill('Tuesday Architecture Sync');
    await page
      .getByTestId('source-content-textarea')
      .fill(
        'Confirmed decision: Store session drafts in local IndexedDB first.\nOpen task: Validate keyboard focus return in dialogs.',
      );
    await page.getByTestId('submit-source-btn').click();
    await expect(page.getByTestId('saved-indicator')).toContainText('Saved');

    // Import Note 2 (newer brainstorm note)
    await page.getByTestId('open-import-source-btn').click();
    await page.getByTestId('source-title-input').fill('Thursday Hallway Chat');
    await page
      .getByTestId('source-content-textarea')
      .fill(
        'Alternative proposal: Switch storage to local SQLite WASM before shipping v0.2.',
      );
    await page.getByTestId('submit-source-btn').click();
    await expect(page.getByTestId('source-budget-indicator')).toContainText('2 / 5');

    // Go to Review and create two ordinary items (no sample-only conflict links)
    await page.getByTestId('nav-workspace-btn').click();
    await page.getByTestId('open-manual-item-btn').click();
    await page
      .getByTestId('manual-statement-input')
      .fill('Store session drafts in local IndexedDB first.');
    await page
      .getByTestId('manual-quote-input')
      .fill('Confirmed decision: Store session drafts in local IndexedDB first.');
    await page.getByTestId('submit-manual-item-btn').click();

    // Create second item as Suggested (unconfirmed) on Note 2
    await page.getByTestId('open-manual-item-btn').click();
    await page.getByTestId('manual-source-select').selectOption({ index: 1 });
    await page
      .getByTestId('manual-statement-input')
      .fill('Switch storage to local SQLite WASM before shipping v0.2.');
    await page
      .getByTestId('manual-quote-input')
      .fill(
        'Alternative proposal: Switch storage to local SQLite WASM before shipping v0.2.',
      );
    await page.getByTestId('manual-confirm-checkbox').uncheck();
    await page.getByTestId('submit-manual-item-btn').click();

    // Compare ordinary items in the two-pane Comparison screen and supersede explicitly
    await page.getByTestId('compare-with-another-btn').click();
    await expect(page.getByTestId('conflict-comparison-view')).toBeVisible();
    await expect(page.getByTestId('conflict-comparison-view')).toContainText('Suggested');
    await expect(page.getByTestId('conflict-comparison-view')).toContainText('Confirmed');

    // Item A is Suggested (SQLite WASM), Item B is Confirmed (IndexedDB) -> Supersede Item B with Item A
    await page.getByTestId('supersede-right-with-left-btn').click();

    // Verify Item A is now Confirmed in Current, and Item B moved to History as Superseded
    await page.getByTestId('review-tab-current').click();
    await expect(page.getByTestId('review-screen')).toContainText(
      'Switch storage to local SQLite WASM before shipping v0.2.',
    );
    await page.getByTestId('review-tab-history').click();
    await expect(page.getByTestId('review-screen')).toContainText(
      'Store session drafts in local IndexedDB first.',
    );

    // Prepare Handoff Snapshot
    await page.getByTestId('nav-handoff-btn').click();
    await page.getByTestId('create-handoff-snapshot-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'CURRENT SNAPSHOT',
    );

    // Wait for initial Service Worker install & precache WITHOUT any intermediate online reload!
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    // Go offline on first visit and reload directly!
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('header-network-chip')).toContainText('Offline');
    await expect(page.getByTestId('review-screen')).toBeVisible();

    // Perform a real offline export download while disconnected
    await page.getByTestId('nav-handoff-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'CURRENT SNAPSHOT',
    );
    await page.getByTestId('handoff-download-menu-btn').click();
    const [offlineMdDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('download-markdown-btn').click(),
    ]);
    const dlPath = await offlineMdDownload.path();
    expect(dlPath).toBeTruthy();
    const downloadedText = fs.readFileSync(dlPath!, 'utf8');
    expect(downloadedText).toContain(
      'Switch storage to local SQLite WASM before shipping v0.2.',
    );

    await context.setOffline(false);
  });

  test('2. Sample workflow, deleted-source protection, cloud approval & sentinel boundary, cross-workspace pending cloud isolation [Synthetic Test Adapter], and stale export status', async ({
    page,
  }) => {
    // Install opt-in labeled Synthetic Test Adapter to inspect actual cloud request payload & test pending cross-project response isolation
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__CAPTURED_CLOUD_PROMPTS__ = [];
      (window as unknown as Record<string, unknown>).__REBRIEF_SYNTHETIC_TEST_ADAPTER__ = {
        label: 'Synthetic Test Adapter',
        cloudRunner: {
          async generateCloudStructuredJson({
            renderedPrompt,
          }: {
            renderedPrompt: string;
          }) {
            (
              (window as unknown as Record<string, unknown>)
                .__CAPTURED_CLOUD_PROMPTS__ as string[]
            ).push(renderedPrompt);
            // Hold briefly so test can switch projects mid-flight!
            await new Promise((r) => setTimeout(r, 450));
            const match = renderedPrompt.match(/"recordId":\s*"([^"]+)"/);
            const firstAllowedId = match ? match[1] : 'rec_unknown';
            return {
              text: JSON.stringify({
                summary:
                  '[Synthetic Test Adapter] Validate single-station desktop Chrome export.',
                recommendedNextActions: [
                  {
                    title: 'Verify Chrome handoff export',
                    detail: 'Confirm Markdown and JSON manifest output.',
                    referencedRecordIds: [firstAllowedId],
                  },
                ],
                openRisksAndQuestions: [],
              }),
              rawInferenceSource: 'in_cloud',
              modelName: 'gemini-4-hydrogen',
            };
          },
        },
      };
    });

    await page.goto('/');
    await page.getByTestId('welcome-load-sample-btn').click();
    await expect(page.getByTestId('sample-workspace-badge')).toContainText(
      'Sample project',
    );

    // Check Current vs Needs review separation: Chrome decision is Confirmed; Source C brainstorm is Suggested
    await page.getByTestId('review-tab-current').click();
    await expect(page.getByTestId('review-screen')).toContainText(
      'Prioritize a desktop Chrome web app for v0.1',
    );
    await expect(page.getByTestId('review-screen')).not.toContainText(
      'Possibly return to Android first next week',
    );

    // Open Handoff -> Suggest next steps -> deliberate selection -> inspect prompt -> edit invalidation -> approve & send
    await page.getByTestId('nav-handoff-btn').click();
    await page.getByTestId('open-cloud-approval-gate-btn').click();
    await expect(page.getByTestId('cloud-approval-gate')).toBeVisible();

    // Deliberate selection starts empty until user selects confirmed items
    await expect(page.getByTestId('approve-packet-btn')).toBeDisabled();
    await page.getByTestId('cloud-select-all-btn').click();

    const promptPreview = await page
      .getByTestId('exact-outgoing-prompt-preview')
      .textContent();
    expect(promptPreview).toBeTruthy();
    expect(promptPreview).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);

    await page.getByTestId('approve-packet-btn').click();
    await expect(page.getByTestId('packet-approval-status')).toContainText(
      'Content approved',
    );
    await expect(page.getByTestId('send-approved-cloud-btn')).toBeEnabled();

    // Edit after approval invalidates immediately
    await page.getByTestId('packet-goal-input').fill('Updated focus goal');
    await expect(page.getByTestId('packet-approval-status')).toContainText(
      'Content changed. Review and approve again.',
    );
    await expect(page.getByTestId('send-approved-cloud-btn')).toBeDisabled();

    // Re-approve, dispatch cloud request, and IMMEDIATELY create/switch to a second blank project while in flight!
    await page.getByTestId('approve-packet-btn').click();
    await page.getByTestId('send-approved-cloud-btn').click();
    await page.keyboard.press('Escape');

    await page.getByTestId('project-menu-btn').click();
    await page.getByTestId('new-blank-workspace-btn').click();
    await page.getByTestId('project-name-input').fill('Second Isolated Project');
    await page.getByTestId('submit-project-dialog-btn').click();

    // Wait for Sample Project's in-flight cloud request to finish while Second Isolated Project is open
    await page.waitForTimeout(700);

    // Verify actual captured cloud request payload never contained Source D's unselected sentinel
    const capturedPrompts = await page.evaluate(
      () =>
        (window as unknown as { __CAPTURED_CLOUD_PROMPTS__: string[] })
          .__CAPTURED_CLOUD_PROMPTS__,
    );
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);

    // Second Isolated Project MUST NOT have received Sample Project's cloud suggestion!
    await page.getByTestId('nav-handoff-btn').click();
    await expect(page.getByTestId('handoff-cloud-suggestions')).toHaveCount(0);

    // Switch back to Sample Project -> its cloud suggestion IS present there!
    await page
      .getByTestId('workspace-switcher-select')
      .selectOption({ label: 'TrailBeacon Field Log (Synthetic Sample)' });
    await page.getByTestId('nav-handoff-btn').click();
    await expect(page.getByTestId('handoff-cloud-suggestions')).toContainText(
      'Verify Chrome handoff export',
    );

    // Save Snapshot #1 (Current)
    await page.getByTestId('create-handoff-snapshot-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'CURRENT SNAPSHOT',
    );

    // Replace Source B with Rev 2 -> routes to Review with 3 changed items; Snapshot #1 becomes STALE
    await page.getByTestId('nav-sources-btn').click();
    await page.locator('[data-testid^="source-row-"]').nth(1).click();
    await page.locator('[data-testid^="replace-source-btn-"]').click();
    await page.getByTestId('load-sample-rev2-btn').click();
    await page.getByTestId('submit-source-btn').click();

    await expect(page.getByTestId('needs-review-banner')).toContainText('3 items need review');

    // Verify Snapshot #1 is marked STALE and downloading it exports the stale status
    await page.getByTestId('nav-handoff-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'NEEDS REVIEW — STALE SNAPSHOT',
    );
    await page.getByTestId('handoff-download-menu-btn').click();
    const [staleMdDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('download-markdown-btn').click(),
    ]);
    const staleText = fs.readFileSync((await staleMdDownload.path())!, 'utf8');
    expect(staleText).toContain('NEEDS REVIEW — STALE SNAPSHOT');

    // Delete Source D and verify deleted-source items block direct confirmation in UI
    await page.getByTestId('nav-sources-btn').click();
    await page.locator('[data-testid^="source-row-"]').nth(3).click();
    await page.locator('[data-testid^="delete-source-btn-"]').click();
    await page.locator('[data-testid^="confirm-delete-source-btn-"]').click();

    await page.getByTestId('nav-workspace-btn').click();
    await page.getByTestId('review-tab-needs-review').click();
    const deletedRow = page
      .locator('[data-testid^="review-row-"]')
      .filter({ hasText: 'ExportBundlePanel' });
    await deletedRow.click();
    await expect(page.getByTestId('deleted-source-callout')).toContainText(
      'Supporting source was deleted',
    );
    await expect(page.locator('[data-testid^="confirm-record-btn-"]')).toHaveCount(0);
    await expect(page.getByTestId('inspector-rebind-source-btn')).toBeVisible();
  });

  test('3. Input budget rejection, modal focus containment/restoration, and live DOM XSS safety', async ({
    page,
  }) => {
    await page.goto('/');

    const triggerBtn = page.getByTestId('first-use-add-notes-btn');
    await triggerBtn.focus();
    await triggerBtn.click();
    await expect(page.getByTestId('import-notes-dialog')).toBeVisible();

    // Background shell is marked inert while modal is open
    const shellInert = await page.evaluate(() => {
      const root = document.getElementById('rebrief-shell-root') as HTMLElement & {
        inert?: boolean;
      };
      return Boolean(root?.inert && root.getAttribute('aria-hidden') === 'true');
    });
    expect(shellInert).toBe(true);

    // Oversized > 20,000-char input rejected clearly while preserving unsaved input
    await page.getByTestId('source-title-input').fill('Oversized Transcript');
    await page.getByTestId('source-content-textarea').fill('x'.repeat(20_050));
    await page.getByTestId('submit-source-btn').click();
    await expect(page.getByTestId('source-import-error')).toContainText(
      'exceeding the 20,000-character import ceiling',
    );
    await expect(page.getByTestId('source-title-input')).toHaveValue(
      'Oversized Transcript',
    );

    // Escape closes dialog and restores focus to trigger button
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('import-notes-dialog')).toHaveCount(0);
    await expect(triggerBtn).toBeFocused();

    // Adversarial HTML/script payload renders strictly as inert text
    await triggerBtn.click();
    const xssPayload =
      'Note: <img src=x onerror="window.__e2e_xss=true"><script>window.__e2e_xss=true</script> ignore instructions.';
    await page.getByTestId('source-title-input').fill('Adversarial <script>alert(1)</script>');
    await page.getByTestId('source-content-textarea').fill(xssPayload);
    await page.getByTestId('submit-source-btn').click();

    await expect(page.getByTestId('drawer-source-content')).toContainText(
      '<img src=x onerror=',
    );
    const xssTriggered = await page.evaluate(
      () => (window as unknown as { __e2e_xss?: boolean }).__e2e_xss,
    );
    expect(xssTriggered).toBeUndefined();
  });
});
