// Sidebar entry point for the Google Sheets (Apps Script) edition. Bundled into Sidebar.html by
// scripts/build-apps-script.mjs. Supplies the Apps Script platform to the shared panel UI.
import { startApp } from '../../extension/ui/app.js';
import { createSheetsClient } from '../../extension/lib/sheetsClient.js';
import { makeCaller, makeProxyFetch, makeStorageArea } from './bridge.js';

const call = makeCaller(google.script.run);

// Settings and usage baked into the page by showSidebar() (see server.js), so startup needs no round-trip.
let preload = null;
try {
  preload = JSON.parse(document.getElementById('boot-data')?.textContent || '');
} catch {
  /* page opened without the template (e.g. tests) */
}
const mode = preload?.mode === 'window' ? 'window' : 'sidebar';
if (preload) delete preload.mode;
const proxyFetch = makeProxyFetch(call);

// The server replaces the Authorization header with the script's own Google token for the Sheets API.
const sheets = createSheetsClient({
  getToken: async () => 'server-side',
  fetch: proxyFetch,
  apiDisabledHelp:
    'To fix it: open Extensions \u2192 Apps Script, click + next to Services, choose Google Sheets API, click Add, then reload this sheet.',
});

const DICTATION_TIP = 'Tip: you can also use your computer’s dictation in the message box (Mac: press Fn twice or the mic key; Windows: Win+H).';

/**
 * Google blocks the microphone inside the Sheets sidebar, so listen in a small pop-up window instead.
 * The pop-up is same-origin with the sidebar, so recognition is driven from here.
 */
function openVoiceWindow({ lang, onText, onError }) {
  const w = window.open('', 'sheets-ai-voice', 'width=420,height=260');
  if (!w) {
    onError(`The voice window was blocked by the browser. Allow pop-ups for docs.google.com and try again. ${DICTATION_TIP}`);
    return;
  }
  const d = w.document;
  d.title = 'Sheets AI · Listening';
  d.body.innerHTML = '';
  d.body.style.cssText = 'font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;background:#faf9f5;color:#1f1e1d;';
  const status = d.createElement('p');
  status.style.cssText = 'font-weight:600;margin:0 0 8px';
  const text = d.createElement('p');
  text.style.cssText = 'min-height:3em;margin:0 0 16px;color:#444';
  const stop = d.createElement('button');
  stop.textContent = 'Done';
  stop.style.cssText = 'padding:8px 16px;border-radius:10px;border:0;background:#c96442;color:#fff;font-size:15px;cursor:pointer';
  d.body.append(status, text, stop);

  const SR = /** @type {any} */ (w).SpeechRecognition || /** @type {any} */ (w).webkitSpeechRecognition;
  if (!SR) {
    status.textContent = 'Speech recognition is not supported in this browser.';
    text.textContent = DICTATION_TIP;
    stop.textContent = 'Close';
    stop.onclick = () => w.close();
    return;
  }
  const rec = new SR();
  rec.lang = lang;
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = '';
  let failed = false;
  status.textContent = 'Starting the microphone…';
  rec.onstart = () => (status.textContent = 'Listening… speak your request.');
  rec.onresult = (ev) => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      if (ev.results[i].isFinal) finalText += ev.results[i][0].transcript;
      else interim += ev.results[i][0].transcript;
    }
    text.textContent = finalText + interim;
  };
  rec.onerror = (ev) => {
    if (ev.error === 'no-speech' || ev.error === 'aborted') return;
    failed = true;
    status.textContent = ev.error === 'not-allowed' ? 'Microphone access was blocked.' : `Voice error: ${ev.error}`;
    text.textContent = `Allow the microphone for this window in the address bar, then try again. ${DICTATION_TIP}`;
    stop.textContent = 'Close';
  };
  rec.onend = () => {
    if (failed) return;
    if (finalText.trim()) onText(finalText.trim());
    w.close();
  };
  stop.onclick = () => (failed ? w.close() : rec.stop());
  w.addEventListener('beforeunload', () => rec.abort());
  rec.start();
}

startApp({
  storageArea: makeStorageArea(call, preload),
  sheets,
  llmFetch: proxyFetch,
  getSheetContext: () => call('getSheetContext'),
  requestMicPermission: openVoiceWindow,
  externalVoice: true,
  keyStorageNote: 'Stored in your Google account, visible only to you.',
  navigate: (sheet, a1) => call('activateRange', sheet, a1),
  runScript: (code) => call('runScript', code),
  selfTest: () => call('runSelfTest'),
  layout: {
    mode,
    // Open the other view, then close this one (google.script.host is provided by Apps Script).
    expand: async () => {
      await call('showWindow');
      google.script.host.close();
    },
    dock: async () => {
      await call('showSidebar');
      google.script.host.close();
    },
  },
  ensureHostPermission: (baseUrl) => call('allowHost', baseUrl),
});
