import { expect, test } from '@playwright/test';
import { DEMO_UNSELECTED_PRIVATE_SENTINEL } from '../../src/domain/sampleData';

test.describe('Rebrief End-to-End Browser Verification (Chrome Desktop)', () => {
  test('Full change-review journey: sample A-D, conflict inspection, disclosure gate, source replacement invalidation, resolution, export, and offline reload', async ({
    context,
    page,
  }) => {
    await page.goto('/');

    // 1. Load clearly labeled synthetic sample workspace (Sources A-D)
    await expect(page.getByTestId('welcome-empty-state')).toBeVisible();
    await page.getByTestId('welcome-load-sample-btn').click();

    await expect(page.getByTestId('sample-workspace-badge')).toContainText(
      'SYNTHETIC SAMPLE DATA',
    );
    await expect(page.getByTestId('source-budget-indicator')).toContainText('4 / 5');

    // 2. Verify Source B Chrome decision is Accepted while newer Source C brainstorm remains Proposed
    await page.getByTestId('ledger-tab-accepted').click();
    await expect(page.locator('.ledger-list')).toContainText(
      'Prioritize a desktop Chrome web app for v0.1',
    );
    await expect(page.locator('.ledger-list')).not.toContainText(
      'Possibly return to Android first next week',
    );

    await page.getByTestId('ledger-tab-proposed').click();
    await expect(page.locator('.ledger-list')).toContainText(
      'Possibly return to Android first next week',
    );

    // Click Compare Both Passages on the conflicting proposed brainstorm
    const compareBtn = page.locator('[data-testid^="compare-conflict-btn-"]').first();
    await compareBtn.click();
    await expect(page.getByTestId('conflict-comparison-view')).toBeVisible();
    await expect(page.getByTestId('conflict-comparison-view')).toContainText(
      'ACCEPTED',
    );
    await expect(page.getByTestId('conflict-comparison-view')).toContainText(
      'PROPOSED',
    );

    // 3. Verify Evidence Passage highlighting on exact unique quote
    await page.getByTestId('ledger-tab-accepted').click();
    const firstInspectBtn = page.locator('[data-testid^="inspect-evidence-btn-"]').first();
    await firstInspectBtn.click();
    await expect(page.getByTestId('highlighted-source-passage')).toBeVisible();

    // 4. Verify Disclosure Gate & Approval Packet Immutability
    await page.getByTestId('nav-handoff-btn').click();
    await page.getByTestId('open-cloud-approval-gate-btn').click();
    await expect(page.getByTestId('cloud-approval-gate')).toBeVisible();

    const outgoingPreview = await page
      .getByTestId('exact-outgoing-prompt-preview')
      .textContent();
    expect(outgoingPreview).toBeTruthy();
    // Unselected private sentinel from Source D MUST NEVER appear in outgoing packet!
    expect(outgoingPreview).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);

    // Bind ApprovalPacket
    await page.getByTestId('approve-packet-btn').click();
    await expect(page.getByTestId('packet-approval-status')).toContainText(
      'Immutable ApprovalPacket Bound',
    );
    await expect(page.getByTestId('send-approved-cloud-btn')).toBeEnabled();

    // Editing outgoing goal immediately invalidates prior approval and disables cloud send
    const goalInput = page.getByTestId('packet-goal-input');
    await goalInput.fill('Edited goal after approval');
    await expect(page.getByTestId('packet-approval-status')).toContainText(
      'invalidated',
    );
    await expect(page.getByTestId('send-approved-cloud-btn')).toBeDisabled();

    // 5. Create Handoff Snapshot #1 (Current)
    await page.getByTestId('create-handoff-snapshot-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'CURRENT SNAPSHOT',
    );
    const snap1Markdown = await page
      .getByTestId('snapshot-markdown-preview')
      .textContent();
    expect(snap1Markdown).toContain('CURRENT (all referenced sources match reviewed revisions)');
    expect(snap1Markdown).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);

    // 6. Replace Source B with Revision #2 -> Dependent records & Snapshot #1 become NEEDS REVIEW
    await page.getByTestId('nav-workspace-btn').click();
    const replaceButtons = page.locator('[data-testid^="replace-source-btn-"]');
    // Source B is index 1 among active sources A, B, C, D
    await replaceButtons.nth(1).click();
    await page.getByTestId('load-sample-rev2-btn').click();
    await page.getByTestId('submit-source-btn').click();

    await expect(page.getByTestId('needs-review-banner')).toContainText(
      '3 items require Change Review',
    );

    // Verify Snapshot #1 immediately displays NEEDS REVIEW — STALE (never CURRENT!)
    await page.getByTestId('nav-handoff-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'NEEDS REVIEW — STALE',
    );

    // 7. Resolve all 3 Needs Review items in Ledger
    await page.getByTestId('nav-workspace-btn').click();
    await page.getByTestId('filter-needs-review-btn').click();

    // Reaffirm the first two unchanged passages (Chrome web app + local IndexedDB constraint)
    await page.locator('[data-testid^="reaffirm-record-btn-"]').first().click();
    await page.locator('[data-testid^="reaffirm-record-btn-"]').first().click();

    // Revise the 3rd item (rollout target changed from four-district pilot to single-station demo)
    const remainingEditBtn = page.locator('[data-testid^="edit-record-btn-"]').first();
    await remainingEditBtn.click();
    await page
      .locator('[data-testid^="edit-statement-input-"]')
      .first()
      .fill(
        'Scope December release to a single-station internal shift-lead demo.',
      );
    await page
      .locator('[data-testid^="edit-quotation-input-"]')
      .first()
      .fill(
        'Scope the December release strictly to a single-station internal shift-lead demo rather than the four-district regional pilot.',
      );
    await page.locator('[data-testid^="save-edit-accept-btn-"]').first().click();

    await expect(page.getByTestId('needs-review-banner')).toHaveCount(0);

    // 8. Export new resolved Handoff Snapshot #2 (.md and .json downloads)
    await page.getByTestId('nav-handoff-btn').click();
    await page.getByTestId('create-handoff-snapshot-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'CURRENT SNAPSHOT',
    );
    await expect(page.getByTestId('snapshot-markdown-preview')).toContainText(
      'Scope December release to a single-station internal shift-lead demo.',
    );

    const [mdDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('download-markdown-btn').click(),
    ]);
    expect(mdDownload.suggestedFilename()).toMatch(/^rebrief-handoff-snap_.*\.md$/);

    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('download-json-btn').click(),
    ]);
    expect(jsonDownload.suggestedFilename()).toMatch(/^rebrief-manifest-snap_.*\.json$/);

    // 9. Verify Service Worker registration & full Offline Reload with IndexedDB persistence
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    // Reload once online so active SW controls the page and caches bundle assets
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('three-pane-workspace')).toBeVisible();

    // Go completely offline and reload!
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('header-network-chip')).toContainText('Offline Mode');
    await expect(page.getByTestId('source-budget-indicator')).toContainText('4 / 5');

    // Offline export remains 100% functional
    await page.getByTestId('nav-handoff-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toContainText(
      'CURRENT SNAPSHOT',
    );
    await context.setOffline(false);
  });

  test('Input budget & adversarial XSS safety in live browser DOM', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('welcome-new-workspace-btn').click();

    // Oversized > 20,000-character input is clearly rejected, never truncated
    await page.getByTestId('open-import-source-btn').click();
    await page.getByTestId('source-title-input').fill('Oversized Transcript');
    await page.getByTestId('source-content-textarea').fill('x'.repeat(20_050));
    await page.getByTestId('submit-source-btn').click();
    await expect(page.getByTestId('source-import-error')).toContainText(
      'exceeding the 20,000-character import ceiling',
    );

    // Adversarial HTML/script input renders safely as inert text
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
