import { expect, test, type Page } from '@playwright/test';
import { DEMO_UNSELECTED_PRIVATE_SENTINEL } from '../../src/domain/sampleData';
import {
  addItemByHand,
  addNotes,
  enterSyntheticCloudSettings,
  guardNetwork,
  openReviewedSample,
  removePromptApi,
  reviewRow,
  SYNTHETIC_CLOUD_CONFIG,
  syntheticAppCheckExchange,
  syntheticGeminiEndpoint,
  syntheticRecaptchaScript,
  type GenerateContentBody,
} from './support';

/**
 * SYNTHETIC GOOGLE ENDPOINTS. In this file reCAPTCHA Enterprise, the App Check token exchange
 * and the Gemini endpoint are answered by the test itself, and every other outbound request is
 * blocked, so nothing reaches Google. The Firebase SDK in the page is real. These tests inspect
 * exactly what the app would transmit and how it treats a reply. They are not evidence of a real
 * cloud model run or of a real App Check attestation; those are recorded separately in evidence/.
 */

const CHROME_DECISION = 'Prioritize a desktop Chrome web app for v0.1';
const OFFLINE_TASK = 'Test end-to-end export and offline reload.';
const SELF_TEST_MARKER = 'Synthetic connection test.';

function allowedIdsFrom(prompt: string): string[] {
  const line = prompt.split('ALLOWED RECORD IDS (cite only from this list)\n')[1]?.split('\n')[0];
  return line ? (JSON.parse(line) as string[]) : [];
}

/** The scripted "model". It also misbehaves on purpose in one suggestion. */
function scriptedReply(body: GenerateContentBody): unknown {
  const prompt = body.contents[0]?.parts[0]?.text ?? '';
  if (prompt.startsWith(SELF_TEST_MARKER)) {
    return { nextStep: 'SYNTHETIC REPLY: test export next.', referencedIds: ['rec_demo_2'] };
  }
  const allowed = allowedIdsFrom(prompt);
  return {
    summary: 'SYNTHETIC REPLY: the Chrome web app is the confirmed priority and export is untested.',
    recommendedNextActions: [
      {
        title: 'Run the export test end to end',
        detail: 'Exercise Markdown and JSON export in desktop Chrome.',
        referencedRecordIds: [allowed[0]],
      },
      {
        // Cites an item that was never in the approved content.
        title: 'Mark the export panel as complete',
        detail: 'Declare the export panel finished.',
        referencedRecordIds: ['rec_not_in_the_approved_content'],
      },
    ],
    openRisksAndQuestions: [
      {
        title: 'Is offline reload covered?',
        detail: 'Confirm the offline reload path before the demo.',
        referencedRecordIds: [allowed[allowed.length - 1]],
      },
    ],
  };
}

async function openApprovalDialog(page: Page) {
  await page.getByTestId('nav-handoff-btn').click();
  await page.getByTestId('open-cloud-approval-gate-btn').click();
  const dialog = page.getByTestId('cloud-approval-gate');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('synthetic Google endpoints: exactly the approved text is sent, with an App Check token, and the reply becomes suggestions that change nothing', async ({
  context,
  page,
}) => {
  const net = await guardNetwork(context, [
    syntheticRecaptchaScript(),
    syntheticAppCheckExchange(),
    syntheticGeminiEndpoint({ reply: scriptedReply }),
  ]);
  await removePromptApi(page);
  await openReviewedSample(page);
  await enterSyntheticCloudSettings(page, SYNTHETIC_CLOUD_CONFIG.goodSiteKey);

  // Entering settings contacts nothing. The cloud is only touched by an explicit send.
  expect(net.external).toEqual([]);

  const dialog = await openApprovalDialog(page);

  // Nothing is selected for the user, and nothing can be approved or sent yet.
  for (const box of await dialog.locator('[data-testid^="cloud-select-record-"]').all()) {
    await expect(box).not.toBeChecked();
  }
  await expect(dialog.getByTestId('approve-packet-btn')).toBeDisabled();
  await expect(dialog.getByTestId('send-approved-cloud-btn')).toBeDisabled();
  // Only confirmed items are offered: the unconfirmed brainstorm is not in the list.
  await expect(dialog.getByRole('checkbox', { name: /Maybe go back to Android first/ })).toHaveCount(0);

  await dialog.getByRole('checkbox', { name: new RegExp(CHROME_DECISION) }).check();
  await dialog.getByRole('checkbox', { name: new RegExp(OFFLINE_TASK) }).check();

  const preview = dialog.getByTestId('exact-outgoing-prompt-preview');
  await expect(preview).toContainText(CHROME_DECISION);
  await expect(preview).toContainText(OFFLINE_TASK);
  await expect(preview).not.toContainText(DEMO_UNSELECTED_PRIVATE_SENTINEL);
  await expect(preview).not.toContainText('Raw field notes stay on the device');
  await expect(dialog).toContainText('This content will be sent to the cloud model.');

  await expect(dialog.getByTestId('send-approved-cloud-btn')).toBeDisabled();
  await dialog.getByTestId('approve-packet-btn').click();
  await expect(dialog.getByTestId('packet-approval-status')).toContainText('Content approved.');
  await expect(dialog.getByTestId('send-approved-cloud-btn')).toBeEnabled();

  // Any edit after approval cancels the approval.
  await dialog.getByTestId('packet-goal-input').fill('Ship the v0.1 export path.');
  await expect(dialog.getByTestId('packet-approval-status')).toContainText(
    'Content changed. Review and approve again.',
  );
  await expect(dialog.getByTestId('send-approved-cloud-btn')).toBeDisabled();
  expect(net.external).toEqual([]);

  const approvedText = (await preview.textContent())!;
  expect(approvedText).toContain('Ship the v0.1 export path.');
  await dialog.getByTestId('approve-packet-btn').click();
  await expect(dialog.getByTestId('packet-approval-status')).toContainText('Content approved.');
  await dialog.getByTestId('send-approved-cloud-btn').click();

  const success = dialog.getByTestId('cloud-dispatch-success');
  await expect(success).toContainText('Processed in the cloud by gemini-4-hydrogen.');
  await expect(success).toContainText('1 suggested next step was added to Handoff as suggestions.');
  await expect(success).toContainText('Your confirmed items and tasks were not changed.');
  await expect(success).toContainText(
    '1 reference to items outside the approved content was dropped.',
  );

  // ---- What actually went over the wire ----
  const modelRequests = net.to('firebasevertexai.googleapis.com');
  expect(modelRequests).toHaveLength(1);
  const sent = modelRequests[0]!;
  expect(sent.method).toBe('POST');
  expect(new URL(sent.url).pathname).toBe(
    `/v1beta/projects/${SYNTHETIC_CLOUD_CONFIG.projectId}/models/gemini-4-hydrogen:generateContent`,
  );
  // App Check token from the exchange, attached to the model request.
  expect(sent.headers['x-firebase-appcheck']).toBe(SYNTHETIC_CLOUD_CONFIG.appCheckToken);
  const body = JSON.parse(sent.body!) as GenerateContentBody;
  // One user turn whose text is, character for character, what was shown and approved.
  expect(body.contents).toHaveLength(1);
  expect(body.contents[0]!.parts).toEqual([{ text: approvedText }]);
  expect(body.systemInstruction).toBeUndefined();
  expect(body.generationConfig?.responseMimeType).toBe('application/json');
  expect(body.generationConfig?.responseSchema).toBeTruthy();

  // Nothing unselected appears anywhere in anything that left the origin: URLs or bodies.
  const everythingSent = net.external.map((r) => `${r.url}\n${r.body ?? ''}`).join('\n');
  expect(everythingSent).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);
  expect(everythingSent).not.toContain('192.168.10.44');
  expect(everythingSent).not.toContain('Raw field notes');
  expect(everythingSent).not.toContain('Maybe go back to Android');
  expect(everythingSent).not.toContain('Maya Lin');
  // The attestation exchange came before the model request, and only expected hosts were used.
  const hosts = net.external.map((r) => new URL(r.url).hostname);
  expect(hosts.indexOf('content-firebaseappcheck.googleapis.com')).toBeGreaterThanOrEqual(0);
  expect(hosts.indexOf('content-firebaseappcheck.googleapis.com')).toBeLessThan(
    hosts.indexOf('firebasevertexai.googleapis.com'),
  );
  expect(new Set(hosts)).toEqual(
    new Set([
      'www.google.com',
      'content-firebaseappcheck.googleapis.com',
      'firebasevertexai.googleapis.com',
    ]),
  );

  // ---- How the reply is treated ----
  await dialog.getByTestId('view-suggestions-btn').click();
  const suggestions = page.getByTestId('handoff-cloud-suggestions');
  await expect(suggestions).toContainText('SYNTHETIC REPLY');
  await expect(suggestions).toContainText('Run the export test end to end');
  await expect(suggestions).toContainText('Is offline reload covered?');
  // The suggestion that cited an item outside the approved content was dropped.
  await expect(suggestions).not.toContainText('Mark the export panel as complete');
  await expect(suggestions.getByTestId('cloud-proposal-freshness-pill')).toHaveText('Suggestion');
  await expect(suggestions.getByTestId('cloud-proposal-receipt')).toContainText(
    'Processed in the cloud by gemini-4-hydrogen',
  );
  await expect(suggestions.getByTestId('cloud-proposal-receipt')).toContainText('2 approved items sent');
  await expect(suggestions).toContainText('They are not confirmed decisions');

  // The model's reply changed no decision and completed no task.
  await page.getByTestId('nav-workspace-btn').click();
  await expect(page.getByTestId('review-tab-needs-review')).toContainText('1');
  await expect(page.getByTestId('review-tab-current')).toContainText('6');
  await page.getByTestId('review-tab-current').click();
  await reviewRow(page, 'Finish the export panel').click();
  await expect(
    page.getByTestId('evidence-inspector').getByTestId('task-status-btn-reported_complete'),
  ).toHaveAttribute('aria-checked', 'true');

  // When the project moves on, the suggestions are marked out of date instead of looking current.
  await reviewRow(page, CHROME_DECISION).click();
  await page.getByTestId('inspector-more-actions-btn').click();
  await page.getByTestId('menu-reject-item').click();
  await page.getByTestId('nav-handoff-btn').click();
  await expect(suggestions.getByTestId('cloud-proposal-freshness-pill')).toHaveText('Out of date');
  await expect(suggestions).toContainText('The project changed after these suggestions were generated.');

  // The cloud diagnostic sends one fixed synthetic prompt that contains no project data.
  await page.getByTestId('nav-settings-btn').click();
  await page.getByTestId('settings-tab-diagnostics').click();
  await page.getByTestId('run-cloud-probe-btn').click();
  await expect(page.getByTestId('cloud-probe-result')).toContainText(
    'Processed in the cloud by gemini-4-hydrogen in',
  );
  const probeRequest = net.to('firebasevertexai.googleapis.com')[1]!;
  expect(probeRequest.body).toContain(SELF_TEST_MARKER);
  expect(probeRequest.body).not.toContain('TrailBeacon');
  expect(probeRequest.body).not.toContain(CHROME_DECISION);

  // A finished request can be followed by a new one, which needs its own approval.
  const again = await openApprovalDialog(page);
  await again.getByTestId('new-cloud-request-btn').click();
  await expect(again.getByTestId('cloud-dispatch-success')).toHaveCount(0);
  await expect(again.getByTestId('send-approved-cloud-btn')).toBeDisabled();
  await again.getByRole('checkbox', { name: new RegExp(OFFLINE_TASK) }).check();
  await expect(again.getByTestId('approve-packet-btn')).toBeEnabled();
  expect(net.to('firebasevertexai.googleapis.com')).toHaveLength(2);
});

test('synthetic Google endpoints: a reply that arrives after switching projects stays with the project that asked', async ({
  context,
  page,
}) => {
  let releaseReply!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  const net = await guardNetwork(context, [
    syntheticRecaptchaScript(),
    syntheticAppCheckExchange(),
    syntheticGeminiEndpoint({ reply: scriptedReply, holdUntil: held }),
  ]);
  await removePromptApi(page);
  await openReviewedSample(page);
  await enterSyntheticCloudSettings(page, SYNTHETIC_CLOUD_CONFIG.goodSiteKey);

  const dialog = await openApprovalDialog(page);
  await dialog.getByTestId('cloud-select-all-btn').click();
  await dialog.getByTestId('approve-packet-btn').click();
  await dialog.getByTestId('send-approved-cloud-btn').click();
  await expect(dialog.getByTestId('cloud-dispatch-pending')).toBeVisible();
  await expect.poll(() => net.to('firebasevertexai.googleapis.com').length).toBe(1);

  // While the cloud model is still "thinking", the user leaves for a different project.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByTestId('project-menu-btn').click();
  await page.getByTestId('new-blank-workspace-btn').click();
  await page.getByTestId('new-project-name-input').fill('Second project');
  await page.getByTestId('submit-project-dialog-btn').click();
  await addNotes(page, 'Second project notes', 'We decided to keep the second project separate.');
  await addItemByHand(page, {
    statement: 'Keep the second project separate.',
    quotation: 'We decided to keep the second project separate.',
    confirm: true,
  });
  await page.getByTestId('nav-handoff-btn').click();
  await expect(page.getByTestId('handoff-decisions')).toContainText('Keep the second project separate.');

  // The reply arrives now, while the second project is open.
  releaseReply();
  await page.getByTestId('project-menu-btn').click();
  await page
    .locator('[data-testid^="switch-project-"]')
    .filter({ hasText: 'TrailBeacon field log (sample)' })
    .click();
  await page.getByTestId('nav-handoff-btn').click();
  // It landed in the project that asked for it...
  await expect(page.getByTestId('handoff-cloud-suggestions')).toContainText('SYNTHETIC REPLY');

  // ...and not in the project that happened to be open.
  await page.getByTestId('project-menu-btn').click();
  await page
    .locator('[data-testid^="switch-project-"]')
    .filter({ hasText: 'Second project' })
    .click();
  await page.getByTestId('nav-handoff-btn').click();
  await expect(page.getByTestId('handoff-decisions')).toContainText('Keep the second project separate.');
  await expect(page.getByTestId('handoff-cloud-suggestions')).toHaveCount(0);

  // Still true after a reload from storage.
  await page.reload();
  await page.getByTestId('project-menu-btn').click();
  await page
    .locator('[data-testid^="switch-project-"]')
    .filter({ hasText: 'Second project' })
    .click();
  await page.getByTestId('nav-handoff-btn').click();
  await expect(page.getByTestId('handoff-screen')).toBeVisible();
  await expect(page.getByTestId('handoff-cloud-suggestions')).toHaveCount(0);
});

test('synthetic Google endpoints: when App Check refuses, nothing is sent to the model, and a corrected key works without a reload', async ({
  context,
  page,
}) => {
  const net = await guardNetwork(context, [
    syntheticRecaptchaScript(),
    syntheticAppCheckExchange(),
    syntheticGeminiEndpoint({ reply: scriptedReply }),
  ]);
  await removePromptApi(page);
  await openReviewedSample(page);

  // Without configuration the content can be read and approved but not sent.
  let dialog = await openApprovalDialog(page);
  await dialog.getByTestId('cloud-select-all-btn').click();
  await dialog.getByTestId('approve-packet-btn').click();
  await expect(dialog.getByTestId('cloud-not-configured-callout')).toContainText(
    'Cloud suggestions are not set up in this build.',
  );
  await expect(dialog.getByTestId('send-approved-cloud-btn')).toBeDisabled();
  await page.keyboard.press('Escape');

  // A wrong reCAPTCHA site key: App Check does not issue a token.
  await enterSyntheticCloudSettings(page, SYNTHETIC_CLOUD_CONFIG.badSiteKey);
  await page.getByTestId('verify-appcheck-btn').click();
  await expect(page.getByTestId('appcheck-status-box')).toContainText(
    'App Check did not issue a token',
  );

  dialog = await openApprovalDialog(page);
  await expect(dialog.getByTestId('packet-approval-status')).toContainText('Content approved.');
  await dialog.getByTestId('send-approved-cloud-btn').click();
  const failure = dialog.getByTestId('cloud-dispatch-error');
  await expect(failure).toContainText('Nothing was added to your project.');
  await expect(failure).toContainText(
    'App Check could not verify this app, so the approved content was not sent.',
  );
  // The approved text never left: the model endpoint was not contacted at all.
  expect(net.to('firebasevertexai.googleapis.com')).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('handoff-cloud-suggestions')).toHaveCount(0);

  // Correct the key in Settings. No reload: the running Firebase configuration is replaced.
  await enterSyntheticCloudSettings(page, SYNTHETIC_CLOUD_CONFIG.goodSiteKey);
  await page.getByTestId('verify-appcheck-btn').click();
  await expect(page.getByTestId('appcheck-status-box')).toContainText(
    `App Check issued a token for project "${SYNTHETIC_CLOUD_CONFIG.projectId}".`,
  );

  dialog = await openApprovalDialog(page);
  if (await dialog.getByTestId('approve-packet-btn').isEnabled()) {
    await dialog.getByTestId('approve-packet-btn').click();
  }
  await dialog.getByTestId('send-approved-cloud-btn').click();
  await expect(dialog.getByTestId('cloud-dispatch-success')).toContainText(
    'Processed in the cloud by gemini-4-hydrogen.',
  );
  const modelRequests = net.to('firebasevertexai.googleapis.com');
  expect(modelRequests).toHaveLength(1);
  expect(modelRequests[0]!.headers['x-firebase-appcheck']).toBe(SYNTHETIC_CLOUD_CONFIG.appCheckToken);
  expect(modelRequests[0]!.body).not.toContain(DEMO_UNSELECTED_PRIVATE_SENTINEL);
});
