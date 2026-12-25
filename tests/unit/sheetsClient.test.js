import { describe, it, expect, vi } from 'vitest';
import { createSheetsClient, SheetsApiError } from '../../extension/lib/sheetsClient.js';

const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

describe('sheetsClient', () => {
  it('sends the bearer token and encodes ranges', async () => {
    const fetch = vi.fn(async () => ok({ values: [[1]] }));
    const c = createSheetsClient({ getToken: async () => 'T', fetch });
    expect(await c.getValues('SID', "'My Sheet'!A1:B2", 'FORMULA')).toEqual([[1]]);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${BASE}/SID/values/${encodeURIComponent("'My Sheet'!A1:B2")}?valueRenderOption=FORMULA&majorDimension=ROWS`);
    expect(init.headers.Authorization).toBe('Bearer T');
  });

  it('returns [] for empty ranges', async () => {
    const c = createSheetsClient({ getToken: async () => 'T', fetch: async () => ok({}) });
    expect(await c.getValues('SID', 'A1')).toEqual([]);
  });

  it('writes with USER_ENTERED so formulas evaluate', async () => {
    const fetch = vi.fn(async () => ok({ updatedRange: 'Sheet1!A1' }));
    await createSheetsClient({ getToken: async () => 'T', fetch }).updateValues('SID', 'Sheet1!A1', [['=1+1']]);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toContain('valueInputOption=USER_ENTERED');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ range: 'Sheet1!A1', majorDimension: 'ROWS', values: [['=1+1']] });
  });

  it('posts batchUpdate requests', async () => {
    const fetch = vi.fn(async () => ok({ replies: [] }));
    await createSheetsClient({ getToken: async () => 'T', fetch }).batchUpdate('SID', [{ a: 1 }]);
    expect(fetch.mock.calls[0][0]).toBe(`${BASE}/SID:batchUpdate`);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ requests: [{ a: 1 }] });
  });

  it('refreshes the token once on 401', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 401 })).mockResolvedValueOnce(ok({ properties: { title: 't' } }));
    const getToken = vi.fn(async ({ refresh } = {}) => (refresh ? 'NEW' : 'OLD'));
    const meta = await createSheetsClient({ getToken, fetch }).getMeta('SID');
    expect(meta.properties.title).toBe('t');
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer NEW');
  });

  it('explains a disabled Sheets API with the platform-specific fix', async () => {
    const body = { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Google Sheets API has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/...' } };
    const fetch = async () => new Response(JSON.stringify(body), { status: 403 });
    const err = await createSheetsClient({ getToken: async () => 'T', fetch, apiDisabledHelp: 'Do X then Y.' }).getMeta('SID').catch((e) => e);
    expect(err.apiDisabled).toBe(true);
    expect(err.message).toBe('The Google Sheets API is turned off for this project. Do X then Y.');
  });

  it('searches Drive for spreadsheets by name, escaping quotes', async () => {
    const fetch = vi.fn(async () => ok({ files: [{ id: 'X', name: "Bob's budget", modifiedTime: 't' }] }));
    const files = await createSheetsClient({ getToken: async () => 'T', fetch }).searchSpreadsheets("bob's");
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://www.googleapis.com/drive/v3/files');
    expect(url.searchParams.get('q')).toBe("mimeType='application/vnd.google-apps.spreadsheet' and trashed=false and name contains 'bob\\'s'");
    expect(files).toEqual([{ id: 'X', name: "Bob's budget", modifiedTime: 't' }]);
  });

  it('throws SheetsApiError with the API message', async () => {
    const fetch = async () => new Response(JSON.stringify({ error: { message: 'Unable to parse range: X' } }), { status: 400 });
    const err = await createSheetsClient({ getToken: async () => 'T', fetch }).getValues('SID', 'X').catch((e) => e);
    expect(err).toBeInstanceOf(SheetsApiError);
    expect(err.status).toBe(400);
    expect(err.message).toBe('Unable to parse range: X');
  });
});
