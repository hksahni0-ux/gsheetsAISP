// Runs the Apps Script server file (plain global functions) in a VM with fake Google services.
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(new URL('../../apps-script/src/server.js', import.meta.url), 'utf8');

function fakeSheet(name, id, grid) {
  const sheet = {
    activated: [],
    getName: () => name,
    getSheetId: () => id,
    getLastRow: () => grid.length,
    getLastColumn: () => Math.max(0, ...grid.map((r) => r.length)),
    getRange: (row, col, rows, cols) => {
      if (typeof row === 'string') return { activate: () => sheet.activated.push(row) };
      return { getDisplayValues: () => grid.slice(row - 1, row - 1 + rows).map((r) => Array.from({ length: cols }, (_, c) => r[col - 1 + c] ?? '')) };
    },
    activate: () => sheet.activated.push('(sheet)'),
  };
  return sheet;
}

const sales = fakeSheet('Q1 Data', 77, [['Region', 'Amount'], ['North', '100'], ['South', '250'], ['East', '75']]);
const notes = fakeSheet('Notes', 9, []);
const ss = {
  getId: () => 'SID',
  getName: () => 'Budget',
  getActiveSheet: () => sales,
  getActiveRange: () => ({ getA1Notation: () => 'B2:C3' }),
  getSheets: () => [sales, notes],
  getSheetByName: (n) => [sales, notes].find((s) => s.getName() === n) || null,
};

function makeEnv() {
  const props = {};
  const fetches = [];
  const userProps = {
    getProperty: (k) => (k in props ? props[k] : null),
    setProperty: (k, v) => {
      props[k] = String(v);
    },
    deleteProperty: (k) => {
      delete props[k];
    },
    getKeys: () => Object.keys(props),
  };
  const ctx = {
    props,
    fetches,
    PropertiesService: { getUserProperties: () => userProps },
    Utilities: { formatDate: () => '2026-11-30' },
    ScriptApp: { getOAuthToken: () => 'GOOGLE_TOKEN' },
    UrlFetchApp: {
      fetch: (url, opts) => {
        fetches.push({ url, opts });
        return {
          getResponseCode: () => 200,
          getAllHeaders: () => ({ 'Content-Type': 'application/json', 'x-ratelimit-remaining-requests': '9' }),
          getContentText: () => '{"ok":true}',
        };
      },
    },
    shown: [],
    HtmlService: {
      createTemplateFromFile: (name) => {
        const t = {
          name,
          evaluate() {
            ctx.evaluatedTemplate = t;
            const out = { template: t, setTitle: (title) => ({ ...out, title }), setWidth: (w) => ({ ...out, width: w, setHeight: (h) => ({ ...out, width: w, height: h }) }) };
            return out;
          },
        };
        return t;
      },
    },
    SpreadsheetApp: {
      flushed: 0,
      flush: () => {
        ctx.SpreadsheetApp.flushed++;
      },
      getUi: () => ({ showSidebar: (html) => ctx.shown.push(html), showModelessDialog: (html, title) => ctx.shown.push({ ...html, dialogTitle: title }) }),
      getActiveSpreadsheet: () => ss,
    },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return ctx;
}

let env;
beforeEach(() => {
  env = makeEnv();
});

describe('getSheetContext', () => {
  it('returns the active spreadsheet, sheet, selection and a summary of every sheet', () => {
    const c = env.getSheetContext();
    expect(c).toMatchObject({ spreadsheetId: 'SID', spreadsheetTitle: 'Budget', activeGid: 77, activeSheet: 'Q1 Data', selection: 'B2:C3' });
    expect(c.workbook.title).toBe('Budget');
    expect(c.workbook.sheets[0]).toEqual({ name: 'Q1 Data', sheetId: 77, rows: 4, cols: 2, header: ['Region', 'Amount'], sample: [['North', '100'], ['South', '250'], ['East', '75']] });
    expect(c.workbook.sheets[1]).toEqual({ name: 'Notes', sheetId: 9, rows: 0, cols: 0, header: [], sample: [] });
  });
});

describe('activateRange', () => {
  it('switches to a sheet and selects a range', () => {
    env.activateRange('Q1 Data', 'B2');
    expect(sales.activated).toEqual(['(sheet)', 'B2']);
    expect(() => env.activateRange('Nope', null)).toThrow(/No sheet named "Nope"/);
  });
});

describe('expand and dock', () => {
  it('opens a wide window with mode "window" and the sidebar with mode "sidebar"', () => {
    env.showWindow();
    const win = env.shown.at(-1);
    expect(win.dialogTitle).toBe('Sheets AI');
    expect(JSON.parse(env.evaluatedTemplate.boot).mode).toBe('window');
    env.showSidebar();
    expect(JSON.parse(env.evaluatedTemplate.boot).mode).toBe('sidebar');
  });
});

describe('showSidebar', () => {
  it('opens the Sidebar template with saved settings and usage preloaded, safely escaped', () => {
    env.storageSet({ settings: { shortcuts: 'x: </script><script>alert(1)</script>' }, usage: { days: {} }, conversations: [{ id: 'big' }] });
    env.showSidebar();
    expect(env.shown).toHaveLength(1);
    expect(env.shown[0].title).toBe('Sheets AI');
    const t = env.evaluatedTemplate;
    expect(t.name).toBe('Sidebar');
    expect(t.boot).not.toContain('</script>');
    const boot = JSON.parse(t.boot);
    expect(boot.settings.shortcuts).toContain('</script>');
    expect(boot.usage).toEqual({ days: {} });
    expect(boot).not.toHaveProperty('conversations');
  });
});

describe('proxyFetch', () => {
  it('forwards provider requests and returns status, headers and body', () => {
    const r = env.proxyFetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': 'k', 'content-type': 'application/json' }, body: '{"a":1}' });
    expect(r).toEqual({ status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining-requests': '9' }, body: '{"ok":true}' });
    const { url, opts } = env.fetches[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(opts).toMatchObject({ method: 'post', contentType: 'application/json', payload: '{"a":1}', muteHttpExceptions: true, followRedirects: false });
    expect(opts.headers).toEqual({ 'x-api-key': 'k' });
  });

  it('attaches the Google token only for the Sheets API, replacing any client value', () => {
    env.proxyFetch('https://sheets.googleapis.com/v4/spreadsheets/SID', { method: 'GET', headers: { Authorization: 'Bearer fake' } });
    expect(env.fetches[0].opts.headers).toEqual({ Authorization: 'Bearer GOOGLE_TOKEN' });
    env.proxyFetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer sk-user' }, body: '{}' });
    expect(env.fetches[1].opts.headers.Authorization).toBe('Bearer sk-user');
  });

  it('refuses hosts that are not allowed', () => {
    expect(() => env.proxyFetch('https://evil.example.com/steal', { method: 'GET' })).toThrow(/not allowed/);
    expect(() => env.proxyFetch('http://api.openai.com/v1/models', { method: 'GET' })).toThrow(/not allowed/);
    expect(() => env.proxyFetch('https://api.openai.com.evil.com/x', { method: 'GET' })).toThrow(/not allowed/);
  });

  it('allows a custom https host after allowHost, but never localhost or http', () => {
    expect(env.allowHost('https://llm.mycompany.com/v1')).toBe(true);
    env.proxyFetch('https://llm.mycompany.com/v1/chat/completions', { method: 'POST', body: '{}' });
    expect(env.fetches).toHaveLength(1);
    expect(env.allowHost('http://localhost:11434/v1')).toBe(false);
    expect(env.allowHost('https://127.0.0.1/v1')).toBe(false);
  });
});

describe('manifest', () => {
  it('turns on the Google Sheets API (advanced service) for the script project', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../../apps-script/src/appsscript.json', import.meta.url), 'utf8'));
    expect(manifest.dependencies.enabledAdvancedServices).toContainEqual({ userSymbol: 'Sheets', serviceId: 'sheets', version: 'v4' });
  });

  it('attaches the Google token for Drive file search only', () => {
    env.proxyFetch('https://www.googleapis.com/drive/v3/files?q=x', { method: 'GET' });
    expect(env.fetches[0].opts.headers.Authorization).toBe('Bearer GOOGLE_TOKEN');
    expect(() => env.proxyFetch('https://www.googleapis.com/gmail/v1/users/me/messages', { method: 'GET' })).toThrow(/not allowed/);
  });

  it('allows the NVIDIA API host', () => {
    env.proxyFetch('https://integrate.api.nvidia.com/v1/chat/completions', { method: 'POST', body: '{}' });
    expect(env.fetches).toHaveLength(1);
  });
});

describe('storage', () => {
  it('round-trips JSON values and returns only present keys', () => {
    env.storageSet({ settings: { providerId: 'gemini' }, usage: { days: {} } });
    expect(env.storageGet(['settings', 'missing'])).toEqual({ settings: { providerId: 'gemini' } });
  });

  it('splits large values across properties and cleans up old chunks', () => {
    const big = { text: 'x'.repeat(30000) };
    env.storageSet({ settings: big });
    expect(Object.keys(env.props).filter((k) => k.startsWith('settings')).length).toBeGreaterThan(3);
    expect(Object.values(env.props).every((v) => v.length <= 8500)).toBe(true);
    expect(env.storageGet(['settings']).settings).toEqual(big);
    env.storageSet({ settings: { small: true } });
    expect(Object.keys(env.props).filter((k) => k.startsWith('settings'))).toHaveLength(2);
    expect(env.storageGet(['settings']).settings).toEqual({ small: true });
  });

  it('drops the oldest conversations when the store would get too big', () => {
    const convos = Array.from({ length: 30 }, (_, i) => ({ id: String(i), history: [{ role: 'user', content: 'y'.repeat(20000) }] }));
    env.storageSet({ conversations: convos });
    const saved = env.storageGet(['conversations']).conversations;
    expect(saved.length).toBeLessThan(30);
    expect(saved[0].id).toBe('0');
    expect(JSON.stringify(saved).length).toBeLessThanOrEqual(300000);
  });
});

describe('runScript', () => {
  it('runs AI-written code with SpreadsheetApp and returns the result and logs', () => {
    const r = env.runScript("const ss = SpreadsheetApp.getActiveSpreadsheet();\nconsole.log('sheets', ss.getSheets().length);\nreturn { title: ss.getName() };");
    expect(r).toEqual({ ok: true, result: { title: 'Budget' }, logs: ['sheets 2'] });
    expect(env.SpreadsheetApp.flushed).toBe(1);
  });

  it('reports runtime and syntax errors instead of throwing', () => {
    expect(env.runScript("throw new Error('boom')")).toMatchObject({ ok: false, line: 1, error: "Line 1 (throw new Error('boom')): boom" });
    expect(env.runScript('const = 1').error).toMatch(/^Syntax error/);
  });

  it('blocks services that could reach outside the spreadsheet', () => {
    for (const code of ["UrlFetchApp.fetch('https://x.example')", 'DriveApp.getFiles()', "PropertiesService.getUserProperties()", 'ScriptApp.getOAuthToken()', "globalThis['Url' + 'FetchApp']", "[].map.constructor('return 1')()", "eval('1')", 'GmailApp.sendEmail()']) {
      const r = env.runScript(code);
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/For safety/);
    }
    expect(env.fetches).toHaveLength(0);
  });

  it('runs in strict mode with no access to the global object through this', () => {
    expect(env.runScript('return this === undefined;')).toEqual({ ok: true, result: true, logs: [] });
  });

  it('truncates very large results', () => {
    const r = env.runScript("return 'x'.repeat(50000);");
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r.result).length).toBeLessThan(21000);
  });
});

describe('runScript error details', () => {
  it('reports the line number and the line of code that failed', () => {
    const r = env.runScript("const a = 1;\nconst b = 2;\nnull.boom();\nreturn a + b;");
    expect(r.ok).toBe(false);
    expect(r.line).toBe(3);
    expect(r.error).toMatch(/^Line 3 \(null\.boom\(\);\): /);
  });
});

describe('runSelfTest', () => {
  // A permissive SpreadsheetApp: every method exists and chains, except the ones a test overrides.
  function permissive(overrides = {}) {
    const make = () =>
      new Proxy(function () {}, {
        get: (_target, prop) => (prop in overrides ? overrides[prop] : make()),
        apply: () => make(),
      });
    return { api: make() };
  }

  it('checks every kind of change in a temporary sheet, reports failures, and removes the sheet', () => {
    const deleted = [];
    // Any property or call returns another chainable object, like Apps Script's builders.
    const chain = () => new Proxy(function () {}, { get: () => chain(), apply: () => chain() });
    const sheet = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'getCharts') return () => [1];
        if (prop === 'getRange')
          return (a1) =>
            new Proxy(function () {}, {
              get(_r, p) {
                if (p === 'getDisplayValues') return () => [['5']];
                if (p === 'setDataValidation' && a1 === 'C2:C3') return () => { throw new Error('Exception: data validation is broken'); };
                return () => chain();
              },
            });
        return () => chain();
      },
    });
    const ss = {
      getId: () => 'SID',
      insertSheet: () => sheet,
      deleteSheet: (s) => deleted.push(s),
    };
    const { api } = permissive({ getActiveSpreadsheet: () => ss, flush: () => {} });
    env.SpreadsheetApp = api;

    const results = env.runSelfTest();
    const byName = Object.fromEntries(results.map((r) => [r.check, r]));
    expect(byName['Script engine (AI-written scripts)'].ok).toBe(true);
    expect(byName['Write values and formulas'].ok).toBe(true);
    expect(byName['Dropdown (data validation)']).toEqual({ check: 'Dropdown (data validation)', ok: false, error: 'Exception: data validation is broken' });
    expect(byName['Chart'].ok).toBe(true);
    expect(byName['Sheets advanced service'].ok).toBe(false);
    expect(deleted).toEqual([sheet]);
  });
});
