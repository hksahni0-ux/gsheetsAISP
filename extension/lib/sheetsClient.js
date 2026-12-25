// Thin Google Sheets API v4 client. fetch and token source are injected for testing.

const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export class SheetsApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'SheetsApiError';
    this.status = status;
    this.apiDisabled = false;
  }
}

/**
 * @param {{getToken:(o?:{refresh?:boolean})=>Promise<string>, fetch?:typeof fetch, apiDisabledHelp?:string}} deps
 */
export function createSheetsClient({ getToken, fetch: fetchImpl = globalThis.fetch.bind(globalThis), apiDisabledHelp = '' }) {
  /** @param {string} path @param {{method?:string, body?:any}} [opts] @param {boolean} [retried] */
  async function request(path, { method = 'GET', body } = {}, retried = false) {
    const token = await getToken(retried ? { refresh: true } : {});
    const res = await fetchImpl(path.startsWith('https://') ? path : `${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried) return request(path, { method, body }, true);
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      /* non-JSON error body */
    }
    if (!res.ok) {
      const msg = json.error?.message || `Sheets API error ${res.status}`;
      if (res.status === 403 && /has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(msg)) {
        const err = new SheetsApiError(403, `The Google Sheets API is turned off for this project. ${apiDisabledHelp}`.trim());
        err.apiDisabled = true;
        throw err;
      }
      throw new SheetsApiError(res.status, msg);
    }
    return json;
  }

  const enc = encodeURIComponent;

  return {
    getMeta: (id) => request(`/${id}?fields=${enc('properties.title,sheets.properties,namedRanges(name,range)')}`),
    async getValues(id, range, render = 'FORMATTED_VALUE') {
      const j = await request(`/${id}/values/${enc(range)}?valueRenderOption=${render}&majorDimension=ROWS`);
      return j.values || [];
    },
    updateValues: (id, range, values) =>
      request(`/${id}/values/${enc(range)}?valueInputOption=USER_ENTERED`, { method: 'PUT', body: { range, majorDimension: 'ROWS', values } }),
    appendValues: (id, range, values) =>
      request(`/${id}/values/${enc(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
        method: 'POST',
        body: { majorDimension: 'ROWS', values },
      }),
    clearValues: (id, range) => request(`/${id}/values/${enc(range)}:clear`, { method: 'POST', body: {} }),
    batchUpdate: (id, requests) => request(`/${id}:batchUpdate`, { method: 'POST', body: { requests } }),
    /** Spreadsheet files in the user's Drive whose name contains `query`. */
    async searchSpreadsheets(query) {
      const q = `mimeType='application/vnd.google-apps.spreadsheet' and trashed=false and name contains '${String(query).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
      const params = new URLSearchParams({ q, fields: 'files(id,name,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '20' });
      const j = await request(`https://www.googleapis.com/drive/v3/files?${params}`);
      return j.files || [];
    },
  };
}
