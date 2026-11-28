import { expect, test } from '@playwright/test';
import { horizontalOverflow, removePromptApi, reviewRow } from './support';

/**
 * No model is involved in this file. It walks the main views at the three desktop sizes named in
 * the acceptance list and at a phone size, and checks that nothing overflows sideways and that
 * the evidence panel and navigation stay reachable.
 */

const SIZES = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1366x768', width: 1366, height: 768 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '390x844', width: 390, height: 844 },
] as const;

for (const size of SIZES) {
  test(`layout at ${size.name}: review, evidence, comparison, handoff, approval and settings fit without sideways scrolling`, async ({
    page,
  }) => {
    const compact = size.width <= 1179;
    const phone = size.width <= 900;
    await page.setViewportSize({ width: size.width, height: size.height });
    await removePromptApi(page);

    const nav = async (testId: string) => {
      if (phone) {
        await page.getByTestId('mobile-menu-trigger').click();
      }
      await page.getByTestId(testId).click();
    };
    const expectNoOverflow = async (where: string) => {
      expect(await horizontalOverflow(page), `sideways overflow on ${where}`).toBeLessThanOrEqual(1);
    };

    await page.goto('/');
    await expect(page.getByTestId('welcome-empty-state')).toBeVisible();
    await expectNoOverflow('first use');

    await page.getByTestId('welcome-load-sample-btn').click();
    await expect(page.getByTestId('sources-screen')).toBeVisible();
    await expectNoOverflow('sources');

    await nav('nav-workspace-btn');
    await page.getByTestId('load-prewritten-review-btn').click();
    await expect(page.locator('[data-testid^="review-row-"]').first()).toBeVisible();
    await expectNoOverflow('review');

    // The sidebar is permanent on desktop and a menu on a phone.
    if (phone) {
      await expect(page.getByTestId('nav-handoff-btn')).not.toBeInViewport();
      await expect(page.getByTestId('mobile-menu-trigger')).toBeVisible();
    } else {
      await expect(page.getByTestId('nav-handoff-btn')).toBeInViewport();
      await expect(page.getByTestId('mobile-menu-trigger')).toBeHidden();
    }

    // Evidence: a side panel on wide screens, a drawer that opens on demand on narrow ones.
    const inspector = page.getByTestId('evidence-inspector');
    if (compact) {
      await expect(inspector).not.toBeInViewport();
    }
    await page.getByTestId('review-tab-current').click();
    await reviewRow(page, 'Prioritize a desktop Chrome web app for v0.1').click();
    await expect(inspector).toBeInViewport();
    await expect(inspector.getByTestId('evidence-mark')).toBeVisible();
    await expectNoOverflow('evidence');
    const width = (await inspector.boundingBox())!.width;
    if (!compact) {
      expect(width).toBeGreaterThanOrEqual(360);
      expect(width).toBeLessThanOrEqual(420);
    } else {
      expect(width).toBeLessThanOrEqual(size.width + 1);
      // The drawer closes again and gives the list back.
      await page.getByRole('button', { name: 'Close evidence' }).click();
      await expect(inspector).not.toBeInViewport();
      await reviewRow(page, 'Prioritize a desktop Chrome web app for v0.1').click();
      await expect(inspector).toBeInViewport();
    }

    await inspector.getByTestId('compare-with-another-btn').click();
    await expect(page.getByTestId('conflict-comparison-view')).toBeVisible();
    await expectNoOverflow('comparison');
    await page.getByTestId('close-comparison-btn').click();
    await expect(page.getByTestId('review-screen')).toBeVisible();
    if (compact) {
      await expect(inspector).not.toBeInViewport();
    }

    await nav('nav-handoff-btn');
    await page.getByTestId('create-handoff-snapshot-btn').click();
    await expect(page.getByTestId('active-snapshot-status')).toHaveAttribute(
      'data-freshness',
      'current',
    );
    await expectNoOverflow('handoff');
    // The primary action of the view stays reachable.
    await expect(page.getByTestId('copy-handoff-btn')).toBeVisible();
    await page.getByTestId('handoff-view-markdown-tab').click();
    await expectNoOverflow('handoff markdown');

    await page.getByTestId('open-cloud-approval-gate-btn').click();
    const approval = page.getByTestId('cloud-approval-gate');
    await expect(approval).toBeVisible();
    await page.getByTestId('cloud-select-all-btn').click();
    await expectNoOverflow('cloud approval');
    const box = (await approval.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
    await expect(approval.getByTestId('approve-packet-btn')).toBeInViewport();
    await page.keyboard.press('Escape');

    await nav('nav-settings-btn');
    for (const tab of ['device', 'cloud', 'data', 'diagnostics']) {
      await page.getByTestId(`settings-tab-${tab}`).click();
      await expectNoOverflow(`settings ${tab}`);
    }
  });
}
