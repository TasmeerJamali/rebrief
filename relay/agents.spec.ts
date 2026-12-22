import { test, expect } from '@playwright/test';

test('planner follows internal review then approved peer read without exposing private text', async ({
  page,
  context,
}) => {
  const transcript: string[] = [],
    calls: string[] = [],
    peers: string[] = [];
  const target = process.env.SOURCE_ORIGIN || 'http://127.0.0.1:4282';
  const key = 'check-only-placeholder-not-an-api-key';
  const query = 'Please check and ask the source agent for guidance.';
  // The fixture drives model choices only. Chrome runs the real graphs, actions, consent and peer iframe.
  await context.route('https://**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'api.otari.ai' && url.pathname.endsWith('/chat/completions')) {
      const data = route.request().postDataJSON();
      transcript.push(JSON.stringify(data.messages));
      const names: string[] =
        data.tools?.map((t: { function: { name: string } }) => t.function.name) || [];
      const next = [
        ['website_check_handoff', {}],
        ['evidence_reader', { request: 'Review the current status.' }],
        ['website_check_handoff', {}],
        ['', {}],
        ['decision_policy', { request: 'What do you advise for a different status?' }],
        ['website_next_step', { status: 'different' }],
        ['', {}],
        ['', {}],
      ] as const;
      const [tool, args] = next[transcript.length - 1] || ['', {}];
      if (tool && !names.includes(tool)) {
        console.error('Tool missing:', tool, names);
        return route.abort();
      }
      if (tool) calls.push(tool);
      const delta = tool
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'tc' + transcript.length,
                type: 'function',
                function: { name: tool, arguments: JSON.stringify(args) },
              },
            ],
          }
        : {
            role: 'assistant',
            content: transcript.length >= 8 ? 'Review the wording before copying.' : 'Review required.',
          };
      const event = (v: unknown, reason: string | null) =>
        'data: ' + JSON.stringify({ choices: [{ index: 0, delta: v, finish_reason: reason }] }) + '\n\n';
      return route.fulfill({
        status: 200,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/event-stream' },
        body: event(delta, null) + event({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
      });
    }
    if (url.origin === target || url.origin === process.env.PLANNER_ORIGIN) return route.continue();
    return route.abort();
  });
  await page.goto('/');
  const pop = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Check with Rebrief' }).click();
  const q = await pop;
  await q.getByRole('button', { name: 'Share one decision' }).click();
  await expect(page.getByTestId('guidance')).toContainText('Compare the wording');
  page.on('request', (r) => {
    if (new URL(r.url()).origin === target)
      peers.push(r.url() + (r.postData() || '') + JSON.stringify(r.headers()));
  });
  if (!(await page.locator('#ns-key').isVisible()))
    await page.getByText('AI model settings', { exact: true }).first().click();
  await page.locator('#ns-key').fill(key);
  await page.locator('#ns-apply').click();
  await expect(page.locator('#agent-app')).toContainText('LLM configured', { timeout: 15000 });
  expect((await context.cookies()).some((cookie) => cookie.value.includes(key))).toBe(false);
  await page.locator('#ns-input').fill(query);
  await page.locator('#ns-send').click();
  const allow = page.locator('button[data-d="allow"]');
  await expect(allow).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.ns-consent')).toContainText('“different”');
  await expect(page.locator('.ns-consent')).not.toContainText('What do you advise');
  expect(peers).toHaveLength(0);
  await allow.click();
  await expect(page.locator('#ns-msgs')).toContainText('Review the wording before copying.', {
    timeout: 20000,
  });
  expect(calls).toEqual([
    'website_check_handoff',
    'evidence_reader',
    'website_check_handoff',
    'decision_policy',
    'website_next_step',
  ]);
  expect(peers.join(' ')).toContain('decision_policy.network.json');
  expect(peers.join(' ')).toContain('action-bridge.html');
  expect(peers.join(' ')).not.toContain(key);
  expect(transcript.join(' ')).toContain('Compare the wording');
  expect(transcript.join(' ')).toContain('different');
  expect(transcript.join(' ')).not.toContain('desktop Chrome web app');
  expect(transcript.join(' ')).not.toContain('Android-first');
  expect(transcript.join(' ')).not.toContain(key);
  await expect(page.getByRole('heading', { name: 'Wording differs' })).toBeVisible();
});
