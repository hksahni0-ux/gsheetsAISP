// Service worker: open the side panel from the toolbar button / Alt+Shift+A, and only on Google Sheets tabs.
import { isSheetsUrl } from './lib/sheetUrl.js';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

async function updateTab(tabId, url) {
  if (isSheetsUrl(url)) await chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: true });
  else await chrome.sidePanel.setOptions({ tabId, enabled: false });
}

async function init() {
  await chrome.sidePanel.setOptions({ enabled: false });
  const tabs = await chrome.tabs.query({ url: 'https://docs.google.com/spreadsheets/*' });
  await Promise.all(tabs.map((t) => updateTab(t.id, t.url)));
}

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.status === 'complete') updateTab(tabId, tab.url).catch(console.error);
});
