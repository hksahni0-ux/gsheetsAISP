// Loads the real unpacked extension in Chromium and drives the side panel page.
// LLM calls are intercepted; no real API keys or Google account are used.
import { test, expect, chromium } from '@playwright/test';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const EXT = path.resolve('extension');
let context;
let extensionId;

test.beforeAll(async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-ai-e2e-'));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  extensionId = new URL(sw.url()).host;
});

test.afterAll(async () => context?.close());

async function openPanel() {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  return page;
}

const MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/models';
const liveModels = (route) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'models/gemini-3.1-flash' }, { id: 'models/gemini-embedding-001' }, { id: 'models/gemini-3.1-pro' }] }) });

test('first run opens settings; pasting a key loads the live model list into a dropdown', async () => {
  await context.route(MODELS_URL, liveModels);
  const page = await openPanel();
  await expect(page.locator('.glow-frame')).toBeAttached();
  await expect(page.locator('body')).not.toHaveClass(/booting/);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.selectOption('#s-provider', 'gemini');
  await expect(page.locator('#s-model')).toHaveValue('gemini-flash-latest');
  await page.fill('#s-key', 'test-key-not-real');
  // The provider's real list replaces the built-in default, which this key doesn't have.
  await expect(page.locator('#s-models-status')).toHaveText('2 models available on your key.');
  await expect(page.locator('#s-model-select')).toHaveValue('gemini-3.1-flash');
  await expect(page.locator('#s-model-select option')).toHaveText(['gemini-3.1-flash', 'gemini-3.1-pro', 'Other (type a name)…']);
  await page.getByText('Usage limits & context').click();
  await page.fill('#s-rpd', '20');
  await page.click('#s-save');
  await expect(page.locator('#view-settings')).toBeHidden();
  await expect(page.locator('#model-label')).toHaveText('gemini-3.1-flash');

  await page.reload();
  await expect(page.locator('#view-settings')).toBeHidden();
  await expect(page.locator('#model-label')).toHaveText('gemini-3.1-flash');
  await page.close();
});

test('slash command suggestions and /help', async () => {
  const page = await openPanel();
  await page.fill('#input', '/co');
  await expect(page.locator('#suggest')).toBeVisible();
  await expect(page.locator('#suggest li').first()).toContainText('/compact');
  await page.fill('#input', '/help');
  await page.keyboard.press('Escape');
  await page.locator('#input').press('Enter');
  await expect(page.locator('.msg-ai').last()).toContainText('/compact');
  await expect(page.locator('.msg-ai').last()).toContainText('/dupes');
  await page.close();
});

test('sends a prompt, renders the reply, and counts usage', async () => {
  let body;
  await context.route('https://generativelanguage.googleapis.com/**', async (route) => {
    body = JSON.parse(route.request().postData());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Hello! **Ready** to help.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1200, completion_tokens: 30 },
      }),
    });
  });
  const page = await openPanel();
  await page.fill('#input', 'hi there');
  await page.locator('#input').press('Enter');
  await expect(page.locator('.msg-user').last()).toHaveText('hi there');
  await expect(page.locator('.msg-ai strong').last()).toHaveText('Ready');
  expect(body.model).toBe('gemini-3.1-flash');
  expect(body.messages[0].role).toBe('system');
  await expect(page.locator('#status')).toContainText('1 req');
  await expect(page.locator('#status')).toContainText('19 req left today');

  await page.click('#usage-btn');
  await expect(page.locator('#usage-body')).toContainText('Requests left (your limit)');
  await expect(page.locator('#usage-body')).toContainText('1.2k');
  await page.locator('#view-usage [data-close]').click();

  await page.click('#history-btn');
  await expect(page.locator('#history-list')).toContainText('hi there');
  await context.unroute('https://generativelanguage.googleapis.com/**');
  await page.close();
});

test('a retired model mid-chat offers a working one and retries', async () => {
  await context.route(MODELS_URL, liveModels);
  let calls = 0;
  await context.route('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', (route) => {
    calls++;
    const model = JSON.parse(route.request().postData()).model;
    if (model !== 'gemini-3.1-pro') {
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify([{ error: { code: 404, message: `models/${model} is not found for API version v1beta, or is not supported for generateContent.` } }]) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Retried fine.' } }], usage: {} }) });
  });
  const page = await openPanel();
  // Pretend the saved model was retired since: point settings at one the list doesn't have.
  await page.click('#settings-btn');
  await expect(page.locator('#s-models-status')).toHaveText('2 models available on your key.');
  await page.selectOption('#s-model-select', '__other__');
  await page.fill('#s-model', 'gemini-old');
  await context.unroute(MODELS_URL);
  await context.route(MODELS_URL, (route) => route.abort());
  await page.click('#s-save');
  await expect(page.locator('#view-settings')).toBeHidden();
  await context.unroute(MODELS_URL);
  await context.route(MODELS_URL, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'models/gemini-3.1-pro' }] }) }),
  );

  await page.fill('#input', 'what is in A1?');
  await page.locator('#input').press('Enter');
  const retry = page.getByRole('button', { name: 'Use gemini-3.1-pro and retry' });
  await expect(retry).toBeVisible();
  await expect(page.locator('.notice.error').last()).toContainText('"gemini-old" isn\'t available for your Google Gemini key');
  await retry.click();
  await expect(page.locator('.msg-ai').last()).toHaveText('Retried fine.');
  await expect(page.locator('#model-label')).toHaveText('gemini-3.1-pro');
  expect(calls).toBe(2);
  await context.unroute(MODELS_URL);
  await context.unroute('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  await page.close();
});

test('quota errors are explained with a link to settings', async () => {
  await context.route('https://generativelanguage.googleapis.com/**', (route) =>
    route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: { message: 'You exceeded your current quota. Please retry in 7s.' } }) }),
  );
  const page = await openPanel();
  await page.fill('#input', 'sum column B');
  await page.locator('#input').press('Enter');
  const notice = page.locator('.notice.error').last();
  await expect(notice).toContainText('quota');
  await expect(notice.locator('button')).toHaveText('Open settings');
  await context.unroute('https://generativelanguage.googleapis.com/**');
  await page.close();
});

test('model menu switches provider; a limited provider falls back to the next one automatically', async () => {
  await context.route('https://api.anthropic.com/v1/models?limit=100', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }] }) }),
  );
  await context.route('https://api.anthropic.com/v1/messages', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: [{ type: 'text', text: 'Answered by Claude.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }) }),
  );
  await context.route('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', (route) =>
    route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Quota exceeded.' } }) }),
  );
  const page = await openPanel();

  // Add a second provider.
  await page.click('#settings-btn');
  await page.selectOption('#s-provider', 'anthropic');
  await page.fill('#s-key', 'test-anthropic-key');
  await expect(page.locator('#s-model-select')).toHaveValue('claude-opus-5-5');
  await page.click('#s-save');
  await expect(page.locator('#view-settings')).toBeHidden();
  await expect(page.locator('#model-label')).toHaveText('claude-opus-5-5');

  // Switch back to Gemini from the menu on the main screen.
  await page.click('#model-btn');
  await expect(page.locator('#model-menu')).toBeVisible();
  await page.locator('#mm-providers button', { hasText: 'Google Gemini' }).click();
  await expect(page.locator('#model-label')).toHaveText('gemini-3.1-pro');
  await page.keyboard.press('Escape');

  // Gemini is limited: the same request continues on Claude.
  await page.fill('#input', 'hello');
  await page.locator('#input').press('Enter');
  await expect(page.locator('.notice').last()).toContainText('Google Gemini hit its limit. Continuing with Anthropic Claude (claude-opus-5-5).');
  await expect(page.locator('.msg-ai').last()).toHaveText('Answered by Claude.');
  await expect(page.locator('#model-label')).toHaveText('claude-opus-5-5');
  await context.unroute('https://api.anthropic.com/v1/models?limit=100');
  await context.unroute('https://api.anthropic.com/v1/messages');
  await context.unroute('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  await page.close();
});
