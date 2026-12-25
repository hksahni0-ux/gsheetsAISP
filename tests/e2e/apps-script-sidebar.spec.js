// Loads the built Apps Script Sidebar.html in Chromium with a stubbed google.script.run (the server),
// and drives a full turn: settings, an AI tool call that writes to the sheet, permission card, undo.
import { test, expect } from '@playwright/test';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SIDEBAR = pathToFileURL(path.resolve('apps-script/dist/Sidebar.html')).href;

test.beforeAll(() => {
  execSync('node scripts/build-apps-script.mjs', { stdio: 'ignore' });
});

function installServerStub() {
  const store = {};
  const calls = [];
  let llmStep = 0;
  const llmReplies = [
    { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'write_range', arguments: JSON.stringify({ range: 'Sales!A1', values: [['Hello']] }) } }] },
    { role: 'assistant', content: 'Wrote **Hello** to Sales!A1.' },
  ];
  const handlers = {
    storageGet: (keys) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, JSON.parse(store[k])])),
    storageSet: (obj) => {
      for (const [k, v] of Object.entries(obj)) store[k] = JSON.stringify(v);
      return true;
    },
    getSheetContext: () => ({
      spreadsheetId: 'SID',
      spreadsheetTitle: 'Budget',
      activeGid: 0,
      activeSheet: 'Sales',
      selection: 'A1',
      workbook: { title: 'Budget', sheets: [{ name: 'Sales', sheetId: 0, rows: 3, cols: 2, header: ['Region', 'Amount'], sample: [['North', '100']] }] },
    }),
    showWindow: () => {
      window.__layout = 'window';
      return true;
    },
    activateRange: () => true,
    runSelfTest: () => [
      { check: 'Script engine (AI-written scripts)', ok: true },
      { check: 'Dropdown (data validation)', ok: false, error: 'Exception: You do not have permission' },
      { check: 'Chart', ok: true },
    ],
    runScript: (code) => {
      if (code.includes('BROKEN')) return { ok: false, line: 2, error: "Line 2 (range.setDataValidation(rule);): Exception: bad range", logs: ['building rule'] };
      window.__scripts = [...(window.__scripts || []), code];
      return { ok: true, result: { created: 'Dashboard', charts: 1 }, logs: [] };
    },
    allowHost: () => true,
    proxyFetch: (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      const ok = (body, headers = {}) => ({ status: 200, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
      if (window.__sheetsOff && url.startsWith('https://sheets.googleapis.com')) {
        return { status: 403, headers: {}, body: JSON.stringify({ error: { code: 403, message: 'Google Sheets API has not been used in project 1 before or it is disabled.' } }) };
      }
      if (url.endsWith('/openai/models')) return ok({ data: [{ id: 'models/gemini-3.1-flash' }, { id: 'models/text-embedding-004' }] });
      if (url.startsWith('https://generativelanguage.googleapis.com')) {
        const message = (window.__llmOverride || llmReplies)[llmStep++];
        return ok({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 25 } });
      }
      if (url.includes('/values/')) {
        if (init.method === 'PUT') return ok({ updatedRange: 'Sales!A1:A1', updatedCells: 1 });
        return ok({ values: [['old']] });
      }
      return ok({ properties: { title: 'Budget' }, sheets: [{ properties: { sheetId: 0, title: 'Sales', index: 0, gridProperties: { rowCount: 10, columnCount: 5 } } }] });
    },
  };
  const make = (okFn = () => {}, failFn = () => {}) =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'withSuccessHandler') return (fn) => make(fn, failFn);
          if (prop === 'withFailureHandler') return (fn) => make(okFn, fn);
          return (...args) =>
            setTimeout(() => {
              try {
                okFn(handlers[prop](...structuredClone(args)));
              } catch (e) {
                failFn(e);
              }
            }, 5);
        },
      },
    );
  window.google = { script: { run: make(), host: { close: () => (window.__closed = true) } } };
  window.__calls = calls;
}

test('Apps Script sidebar: setup, AI edits the sheet with permission, undo', async ({ page }) => {
  await page.addInitScript(installServerStub);
  await page.goto(SIDEBAR);

  // The page contains only the panel (no stray markup from the build).
  expect(await page.evaluate(() => document.querySelectorAll('head, body').length)).toBe(2);
  await expect(page.locator('body > header.topbar')).toBeVisible();
  // Opening glow plays, then clears; first run opens settings.
  await expect(page.locator('body')).not.toHaveClass(/booting/);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.selectOption('#s-provider', 'gemini');
  await page.fill('#s-key', 'test-key-not-real');
  await page.click('#s-save');
  await expect(page.locator('#model-label')).toHaveText('gemini-3.1-flash');

  // Ask the AI; it proposes a write, we allow it.
  await page.fill('#input', 'put Hello in A1');
  await page.locator('#input').press('Enter');
  await expect(page.locator('.confirm .what')).toContainText('Write 1 cells to Sales!A1');
  await page.locator('.confirm').getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('.msg-ai strong').last()).toHaveText('Hello');

  const calls = await page.evaluate(() => window.__calls);
  const put = calls.find((c) => c.method === 'PUT');
  expect(put.url).toContain('sheets.googleapis.com/v4/spreadsheets/SID/values/');
  expect(JSON.parse(put.body).values).toEqual([['Hello']]);
  // The user's context line reached the model.
  const firstLlm = JSON.parse(calls.find((c) => c.url.includes('chat/completions')).body);
  expect(firstLlm.messages[1].content).toContain('[Context: spreadsheet "Budget", active sheet "Sales", selected range A1]');
  // The whole workbook is summarised, so the model needn't explore first.
  expect(firstLlm.messages[1].content).toContain('[Workbook]\nSpreadsheet "Budget" has 1 sheets.');
  expect(firstLlm.tools.map((t) => t.function.name)).toEqual(expect.arrayContaining(['run_script', 'write_range', 'go_to_range', 'find_spreadsheets']));

  // Undo restores the previous value.
  await page.locator('.step .undo').click();
  await expect(page.locator('.notice').last()).toContainText('Undone');
  const restore = (await page.evaluate(() => window.__calls)).filter((c) => c.method === 'PUT').at(-1);
  expect(JSON.parse(restore.body).values).toEqual([['old']]);

  // Usage is counted.
  await expect(page.locator('#status')).toContainText('2 req');
});

test('Apps Script sidebar: mic opens a voice window', async ({ page }) => {
  await page.addInitScript(installServerStub);
  await page.goto(SIDEBAR);
  await page.locator('#view-settings [data-close]').click();
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#mic-btn')]);
  await expect(popup.locator('body')).toContainText(/Starting the microphone|Listening|not supported|Microphone|Voice error/);
});

test('Apps Script sidebar: a disabled Sheets API is explained with the fix', async ({ page }) => {
  await page.addInitScript(installServerStub);
  await page.addInitScript(() => (window.__sheetsOff = true));
  await page.goto(SIDEBAR);
  await page.selectOption('#s-provider', 'gemini');
  await page.fill('#s-key', 'test-key-not-real');
  await page.click('#s-save');
  await expect(page.locator('#view-settings')).toBeHidden();
  await page.selectOption('#mode', 'auto');
  await page.fill('#input', 'put Hello in A1');
  await page.locator('#input').press('Enter');
  const notice = page.locator('.notice.error').first();
  await expect(notice).toContainText('The Google Sheets API is turned off for this project.');
  await expect(notice).toContainText('click + next to Services, choose Google Sheets API');
});

test('Apps Script sidebar: Expand opens the larger window and closes the sidebar', async ({ page }) => {
  await page.addInitScript(installServerStub);
  await page.goto(SIDEBAR);
  await page.locator('#view-settings [data-close]').click();
  await expect(page.locator('#expand-btn')).toBeVisible();
  await page.click('#expand-btn');
  await expect.poll(() => page.evaluate(() => [window.__layout, window.__closed])).toEqual(['window', true]);
});

test('Apps Script sidebar: the AI builds a dashboard with one script, shown before it runs', async ({ page }) => {
  await page.addInitScript(installServerStub);
  await page.addInitScript(() => {
    window.__llmOverride = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 's1',
            type: 'function',
            function: {
              name: 'run_script',
              arguments: JSON.stringify({ description: 'Build a sales dashboard with a chart', code: "const ss = SpreadsheetApp.getActiveSpreadsheet();\nconst d = ss.insertSheet('Dashboard');\nreturn { created: 'Dashboard' };" }),
            },
          },
        ],
      },
      { role: 'assistant', content: 'Your dashboard is ready on the **Dashboard** sheet.' },
    ];
  });
  await page.goto(SIDEBAR);
  await page.selectOption('#s-provider', 'gemini');
  await page.fill('#s-key', 'test-key-not-real');
  await page.click('#s-save');
  await expect(page.locator('#view-settings')).toBeHidden();

  await page.fill('#input', 'make a mini dashboard');
  await page.locator('#input').press('Enter');
  const card = page.locator('.confirm');
  await expect(card.locator('.what')).toHaveText('Allow: Build a sales dashboard with a chart?');
  await expect(card).toContainText('Version history');
  await card.locator('summary').click();
  await expect(card.locator('pre')).toContainText("insertSheet('Dashboard')");
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('.msg-ai strong').last()).toHaveText('Dashboard');
  const scripts = await page.evaluate(() => window.__scripts);
  expect(scripts).toHaveLength(1);
  expect(scripts[0]).toContain("insertSheet('Dashboard')");

  // The model was given scripts instead of the per-feature tools.
  const calls = await page.evaluate(() => window.__calls);
  const first = JSON.parse(calls.find((c) => c.url.includes('chat/completions')).body);
  const names = first.tools.map((t) => t.function.name);
  expect(names).toContain('run_script');
  expect(names).not.toContain('batch_update');
  expect(first.messages[0].content).toContain('getValues');
});

test('Apps Script sidebar: /check shows which kinds of change work here', async ({ page }) => {
  await page.addInitScript(installServerStub);
  await page.goto(SIDEBAR);
  await page.locator('#view-settings [data-close]').click();
  await page.fill('#input', '/check');
  await page.keyboard.press('Escape');
  await page.locator('#input').press('Enter');
  const reply = page.locator('.msg-ai').last();
  await expect(reply).toContainText('1 of 3 checks failed');
  await expect(reply.locator('table')).toContainText('Dropdown (data validation)');
  await expect(reply.locator('table')).toContainText('Failed: Exception: You do not have permission');
});

test('Apps Script sidebar: a failed script shows the line and error under the step', async ({ page }) => {
  await page.addInitScript(installServerStub);
  await page.addInitScript(() => {
    const call = (id, code) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'run_script', arguments: JSON.stringify({ description: 'Add status dropdown', code }) } }] });
    window.__llmOverride = [call('s1', 'const r = 1;\nBROKEN'), { role: 'assistant', content: 'Fixed.' }];
  });
  await page.goto(SIDEBAR);
  await page.selectOption('#s-provider', 'gemini');
  await page.fill('#s-key', 'test-key-not-real');
  await page.click('#s-save');
  await expect(page.locator('#view-settings')).toBeHidden();
  await page.selectOption('#mode', 'auto');
  await page.fill('#input', 'add a status dropdown');
  await page.locator('#input').press('Enter');
  await expect(page.locator('.msg-ai').last()).toHaveText('Fixed.');
  const details = page.locator('details.code', { hasText: 'Error details' });
  await details.locator('summary').click();
  await expect(details.locator('pre')).toContainText('Line 2 (range.setDataValidation(rule);): Exception: bad range');
  await expect(details.locator('pre')).toContainText('building rule');
});
