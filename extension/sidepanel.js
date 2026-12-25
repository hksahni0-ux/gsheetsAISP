// Chrome extension entry point: provides the Chrome platform (storage, Google auth, active-tab context,
// permissions) to the shared panel UI in ./ui/app.js.
import { startApp } from './ui/app.js';
import { createSheetsClient } from './lib/sheetsClient.js';
import { parseSheetUrl } from './lib/sheetUrl.js';

async function getToken({ refresh = false } = {}) {
  if (refresh) {
    const cur = await chrome.identity.getAuthToken({ interactive: false }).catch(() => null);
    if (cur?.token) await chrome.identity.removeCachedAuthToken({ token: cur.token });
  }
  try {
    const r = await chrome.identity.getAuthToken({ interactive: true });
    return typeof r === 'string' ? r : r.token;
  } catch (e) {
    const msg = String(e?.message || e);
    if (/client id|oauth2|bad client/i.test(msg) || chrome.runtime.getManifest().oauth2?.client_id?.startsWith('YOUR_')) {
      throw new Error('Google sign-in is not configured yet. Add your OAuth client ID to manifest.json (see README, step 2).', { cause: e });
    }
    throw new Error(`Google sign-in failed: ${msg}`, { cause: e });
  }
}

/** Spreadsheet id from the tab URL, plus selection and sheet name read from the page (best effort). */
async function getSheetContext() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const parsed = parseSheetUrl(tab?.url);
  if (!parsed) return { spreadsheetId: null };
  let selection = null;
  let activeSheet = null;
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        selection: /** @type {HTMLInputElement|null} */ (document.querySelector('#t-name-box'))?.value || null,
        sheet: document.querySelector('.docs-sheet-active-tab .docs-sheet-tab-name')?.textContent || null,
      }),
    });
    selection = result?.selection;
    activeSheet = result?.sheet;
  } catch {
    /* page not ready or not scriptable */
  }
  const spreadsheetTitle = (tab.title || '').replace(/\s+-\s+Google Sheets$/, '');
  return { spreadsheetId: parsed.spreadsheetId, activeGid: parsed.gid ?? 0, selection, activeSheet, spreadsheetTitle };
}

startApp({
  storageArea: chrome.storage.local,
  onStorageChanged: (cb) => chrome.storage.onChanged.addListener(cb),
  sheets: createSheetsClient({
    getToken,
    apiDisabledHelp: 'Enable "Google Sheets API" in Google Cloud Console (APIs & Services \u2192 Library) for the project that owns your OAuth client, then try again.',
  }),
  getSheetContext,
  requestMicPermission: () => chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') }),
  ensureHostPermission: (baseUrl) => chrome.permissions.request({ origins: [`${new URL(baseUrl).origin}/*`] }),
});
