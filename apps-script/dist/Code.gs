// Sheets AI: Google Sheets edition, server side (Google Apps Script, becomes Code.gs).
// The panel UI runs in the sidebar. This file only opens the panel, reports what's selected,
// stores per-user settings, and proxies HTTPS calls (AI providers and the Sheets API) from the panel.

var PANEL_TITLE = 'Sheets AI';
var MENU_NAME = 'Sheets AI';
var PRELOAD_KEYS = ['settings', 'usage'];
var CHUNK = 8000; // property values are limited to 9 KB
var MAX_CONVERSATIONS_CHARS = 300000; // user properties hold ~500 KB in total
var BUILTIN_HOSTS = [
  'sheets.googleapis.com',
  'api.anthropic.com',
  'api.openai.com',
  'generativelanguage.googleapis.com',
  'api.x.ai',
  'api.perplexity.ai',
  'openrouter.ai',
  'api.groq.com',
  'integrate.api.nvidia.com',
  'www.googleapis.com',
];
// www.googleapis.com is only used for Drive file search.
var PATH_LIMITS = { 'www.googleapis.com': /^https:\/\/www\.googleapis\.com\/drive\/v3\/files(\?|$)/ };
var GOOGLE_TOKEN_HOSTS = ['sheets.googleapis.com', 'www.googleapis.com'];
var WINDOW_WIDTH = 760;
var WINDOW_HEIGHT = 680;
var SNAPSHOT_MAX_SHEETS = 20;
var SNAPSHOT_MAX_COLS = 26;

function onOpen() {
  SpreadsheetApp.getUi().createMenu(MENU_NAME).addItem('Open side panel', 'showSidebar').addToUi();
}

function onInstall(e) {
  onOpen(e);
}

/** Builds the panel page with settings and usage already inside it, saving a round-trip on startup. */
function panelTemplate_(mode) {
  var template = HtmlService.createTemplateFromFile('Sidebar');
  var boot = storageGet(PRELOAD_KEYS);
  boot.mode = mode;
  // Escape "<" so stored text can never close the <script> tag it is printed into.
  template.boot = JSON.stringify(boot).replace(/</g, '\\u003c');
  return template.evaluate();
}

/** Docked on the right side of the sheet (Google fixes sidebars at about 300px wide). */
function showSidebar() {
  SpreadsheetApp.getUi().showSidebar(panelTemplate_('sidebar').setTitle(PANEL_TITLE));
}

/** Larger floating window the user can drag around ("Expand"). */
function showWindow() {
  SpreadsheetApp.getUi().showModelessDialog(panelTemplate_('window').setWidth(WINDOW_WIDTH).setHeight(WINDOW_HEIGHT), PANEL_TITLE);
}

function getSheetContext() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getActiveSheet();
  var range = ss.getActiveRange();
  return {
    spreadsheetId: ss.getId(),
    spreadsheetTitle: ss.getName(),
    activeGid: sheet.getSheetId(),
    activeSheet: sheet.getName(),
    selection: range ? range.getA1Notation() : null,
    workbook: workbookSnapshot_(ss, sheet),
  };
}

/** Every sheet's size, header row and a few sample rows (more for the active sheet). */
function workbookSnapshot_(ss, active) {
  var activeId = active.getSheetId();
  var sheets = ss.getSheets().slice(0, SNAPSHOT_MAX_SHEETS).map(function (sh) {
    var rows = sh.getLastRow();
    var cols = sh.getLastColumn();
    var out = { name: sh.getName(), sheetId: sh.getSheetId(), rows: rows, cols: cols, header: [], sample: [] };
    if (!rows || !cols) return out;
    var width = Math.min(cols, SNAPSHOT_MAX_COLS);
    var sampleRows = sh.getSheetId() === activeId ? 5 : 2;
    var values = sh.getRange(1, 1, Math.min(rows, 1 + sampleRows), width).getDisplayValues();
    out.header = values[0];
    out.sample = values.slice(1);
    return out;
  });
  return { title: ss.getName(), sheets: sheets };
}

/** Switch the user's view to a sheet and optionally select a range. */
function activateRange(sheetName, a1) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = sheetName ? ss.getSheetByName(sheetName) : ss.getActiveSheet();
  if (!sheet) throw new Error('No sheet named "' + sheetName + '"');
  sheet.activate();
  if (a1) sheet.getRange(a1).activate();
  return true;
}

// ---------- HTTPS proxy ----------

function hostOf_(url) {
  var m = String(url).match(/^https:\/\/([^/:?#]+)(?::\d+)?(?:[/?#]|$)/i);
  return m ? m[1].toLowerCase() : null;
}

function customHosts_() {
  var raw = PropertiesService.getUserProperties().getProperty('allowedHosts');
  return raw ? JSON.parse(raw) : [];
}

function isLocal_(host) {
  return /^(localhost|127\.|10\.|192\.168\.|0\.0\.0\.0|\[?::1\]?)/.test(host) || /\.local$/.test(host);
}

/** Allow a custom OpenAI-compatible endpoint. Google's servers can't reach localhost, so only public https. */
function allowHost(baseUrl) {
  var host = hostOf_(baseUrl);
  if (!host || isLocal_(host)) return false;
  var hosts = customHosts_();
  if (hosts.indexOf(host) === -1) hosts.push(host);
  PropertiesService.getUserProperties().setProperty('allowedHosts', JSON.stringify(hosts));
  return true;
}

function proxyFetch(url, init) {
  init = init || {};
  var host = hostOf_(url);
  if (!host || (BUILTIN_HOSTS.indexOf(host) === -1 && customHosts_().indexOf(host) === -1) || (PATH_LIMITS[host] && !PATH_LIMITS[host].test(url))) {
    throw new Error('Requests to this address are not allowed: ' + url);
  }
  var headers = {};
  var contentType = null;
  var given = init.headers || {};
  Object.keys(given).forEach(function (k) {
    var lk = k.toLowerCase();
    if (lk === 'content-type') contentType = given[k];
    else if (lk !== 'host' && lk !== 'content-length' && !(lk === 'authorization' && GOOGLE_TOKEN_HOSTS.indexOf(host) !== -1)) headers[k] = given[k];
  });
  if (GOOGLE_TOKEN_HOSTS.indexOf(host) !== -1) headers.Authorization = 'Bearer ' + ScriptApp.getOAuthToken();

  var opts = { method: String(init.method || 'GET').toLowerCase(), headers: headers, muteHttpExceptions: true, followRedirects: false };
  if (init.body != null) {
    opts.payload = init.body;
    opts.contentType = contentType || 'application/json';
  }
  var res = UrlFetchApp.fetch(url, opts);
  var out = {};
  var all = res.getAllHeaders();
  Object.keys(all).forEach(function (k) {
    out[k.toLowerCase()] = Array.isArray(all[k]) ? all[k].join(', ') : String(all[k]);
  });
  return { status: res.getResponseCode(), headers: out, body: res.getContentText() };
}

// ---------- per-user storage (JSON, chunked) ----------

function toAscii_(json) {
  return json.replace(/[\u007f-￿]/g, function (c) {
    return '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4);
  });
}

function readKey_(props, key) {
  var meta = props.getProperty(key);
  if (!meta) return undefined;
  var n = Number(meta.split(':')[1]);
  var parts = [];
  for (var i = 0; i < n; i++) parts.push(props.getProperty(key + '__' + i) || '');
  return JSON.parse(parts.join(''));
}

function writeKey_(props, key, value) {
  if (key === 'conversations' && Array.isArray(value)) {
    value = value.slice();
    while (value.length > 1 && JSON.stringify(value).length > MAX_CONVERSATIONS_CHARS) value.pop();
  }
  var json = toAscii_(JSON.stringify(value));
  var oldMeta = props.getProperty(key);
  var oldN = oldMeta ? Number(oldMeta.split(':')[1]) : 0;
  var n = Math.max(1, Math.ceil(json.length / CHUNK));
  for (var i = 0; i < n; i++) props.setProperty(key + '__' + i, json.slice(i * CHUNK, (i + 1) * CHUNK));
  for (var j = n; j < oldN; j++) props.deleteProperty(key + '__' + j);
  props.setProperty(key, 'chunks:' + n);
}

function storageGet(keys) {
  var props = PropertiesService.getUserProperties();
  var out = {};
  (keys || []).forEach(function (k) {
    var v = readKey_(props, k);
    if (v !== undefined) out[k] = v;
  });
  return out;
}

function storageSet(obj) {
  var props = PropertiesService.getUserProperties();
  Object.keys(obj || {}).forEach(function (k) {
    writeKey_(props, k, obj[k]);
  });
  return true;
}

// ---------- AI-written scripts ----------

// Scripts get SpreadsheetApp, the Sheets advanced service, Utilities and a console. Anything that could
// send data out of the spreadsheet or change the script itself is refused. This is a guard rail for
// AI-written code (and against instructions hidden in sheet data), not a hard security boundary.
var SCRIPT_BLOCKED = /\b(UrlFetchApp|DriveApp|PropertiesService|ScriptApp|GmailApp|MailApp|HtmlService|CacheService|LockService|ContentService|CalendarApp|DocumentApp|FormApp|SlidesApp|AdminDirectory|globalThis|eval|Function|constructor|getOAuthToken|importScripts)\b/;
var SCRIPT_RESULT_CHARS = 20000;

function runScript(code) {
  var hit = String(code).match(SCRIPT_BLOCKED);
  if (hit) return { ok: false, error: 'For safety, scripts cannot use ' + hit[1] + '. Use SpreadsheetApp, Sheets and Utilities only.', logs: [] };
  var logs = [];
  var log = function () {
    if (logs.length >= 50) return;
    logs.push(
      Array.prototype.map
        .call(arguments, function (a) {
          return typeof a === 'string' ? a : safeStringify_(a);
        })
        .join(' ')
        .slice(0, 500),
    );
  };
  var consoleShim = { log: log, info: log, warn: log, error: log };
  var fn;
  try {
    fn = new Function(SCRIPT_PARAMS, SCRIPT_PREFIX + code);
  } catch (e) {
    return { ok: false, error: 'Syntax error: ' + (e && e.message), logs: logs };
  }
  try {
    var result = fn(SpreadsheetApp, typeof Sheets !== 'undefined' ? Sheets : undefined, Utilities, consoleShim, { log: log });
    SpreadsheetApp.flush();
    return { ok: true, result: limitResult_(result), logs: logs };
  } catch (e) {
    var message = (e && e.message) || String(e);
    var line = errorLine_(e);
    var source = line ? String(code).split('\n')[line - 1] : null;
    var out = { ok: false, error: line ? 'Line ' + line + ' (' + String(source).trim().slice(0, 120) + '): ' + message : message, logs: logs };
    if (line) out.line = line;
    return out;
  }
}

var SCRIPT_PARAMS = 'SpreadsheetApp, Sheets, Utilities, console, Logger';
var SCRIPT_PREFIX = '"use strict";\n';
var scriptLineOffset_ = null;

/** Line of the AI's code where an error was thrown, measured against a probe so engine wrappers don't matter. */
function errorLine_(e) {
  var m = String((e && e.stack) || '').match(/, <anonymous>:(\d+):\d+\)/);
  if (!m) return null;
  if (scriptLineOffset_ === null) {
    try {
      new Function(SCRIPT_PARAMS, SCRIPT_PREFIX + 'throw new Error("probe")')();
    } catch (probe) {
      var p = String(probe.stack || '').match(/, <anonymous>:(\d+):\d+\)/);
      scriptLineOffset_ = p ? Number(p[1]) - 1 : 0;
    }
  }
  var line = Number(m[1]) - scriptLineOffset_;
  return line > 0 ? line : null;
}

function safeStringify_(v) {
  try {
    var s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch (e) {
    return String(v);
  }
}

function limitResult_(v) {
  if (v === undefined) return null;
  var s = safeStringify_(v);
  if (s.length <= SCRIPT_RESULT_CHARS) {
    try {
      return JSON.parse(s);
    } catch (e) {
      return s;
    }
  }
  return s.slice(0, SCRIPT_RESULT_CHARS) + ' ...[truncated]';
}

// ---------- self-test ----------

/**
 * Tries every kind of change the panel makes, in a temporary sheet that is deleted afterwards,
 * and reports which work in this spreadsheet (run from the panel with /check).
 */
function runSelfTest() {
  var results = [];
  var engine = runScript('return 1 + 1;');
  results.push({ check: 'Script engine (AI-written scripts)', ok: engine.ok && engine.result === 2, error: engine.ok ? undefined : engine.error });

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet;
  try {
    sheet = ss.insertSheet('Sheets AI check ' + new Date().getTime());
    results.push({ check: 'Create a sheet', ok: true });
  } catch (e) {
    results.push({ check: 'Create a sheet', ok: false, error: (e && e.message) || String(e) });
    return results;
  }
  var check = function (label, fn) {
    try {
      var ok = fn() !== false;
      results.push(ok ? { check: label, ok: true } : { check: label, ok: false, error: 'The change did not stick.' });
    } catch (e) {
      results.push({ check: label, ok: false, error: (e && e.message) || String(e) });
    }
  };
  try {
    check('Write values and formulas', function () {
      sheet.getRange('A1:B3').setValues([['Item', 'Qty'], ['Apples', 2], ['Pears', 3]]);
      sheet.getRange('B4').setFormula('=SUM(B2:B3)');
      SpreadsheetApp.flush();
      return sheet.getRange('B4').getDisplayValues()[0][0] === '5';
    });
    check('Formatting and number formats', function () {
      sheet.getRange('A1:B1').setFontWeight('bold').setBackground('#efefef');
      sheet.getRange('B2:B4').setNumberFormat('#,##0');
      sheet.getRange('A1:B4').setBorder(true, true, true, true, true, true);
      sheet.setFrozenRows(1);
      sheet.autoResizeColumns(1, 2);
    });
    check('Dropdown (data validation)', function () {
      var rule = SpreadsheetApp.newDataValidation().requireValueInList(['Open', 'Done'], true).setAllowInvalid(false).build();
      sheet.getRange('C2:C3').setDataValidation(rule);
      return sheet.getRange('C2').getDataValidation() != null;
    });
    check('Checkboxes', function () {
      sheet.getRange('D2:D3').insertCheckboxes();
    });
    check('Conditional formatting', function () {
      var rule = SpreadsheetApp.newConditionalFormatRule().whenNumberGreaterThan(2).setBackground('#d9ead3').setRanges([sheet.getRange('B2:B3')]).build();
      sheet.setConditionalFormatRules([rule]);
    });
    check('Chart', function () {
      sheet.insertChart(sheet.newChart().asColumnChart().addRange(sheet.getRange('A1:B3')).setPosition(1, 6, 0, 0).build());
      return sheet.getCharts().length > 0;
    });
    check('Sort and filter', function () {
      sheet.getRange('A2:B3').sort({ column: 2, ascending: false });
      sheet.getRange('A1:B3').createFilter();
    });
    check('Pivot table', function () {
      var pivot = sheet.getRange('H1').createPivotTable(sheet.getRange('A1:B3'));
      pivot.addRowGroup(1);
      pivot.addPivotValue(2, SpreadsheetApp.PivotTableSummarizeFunction.SUM);
    });
    check('Protected range', function () {
      sheet.getRange('A1:B1').protect().setDescription('Sheets AI check').setWarningOnly(true);
    });
    check('Sheets advanced service', function () {
      if (typeof Sheets === 'undefined') throw new Error('The Google Sheets advanced service is not enabled. Re-paste appsscript.json, or add it under Services.');
      return !!Sheets.Spreadsheets.get(ss.getId(), { fields: 'spreadsheetId' }).spreadsheetId;
    });
  } finally {
    try {
      ss.deleteSheet(sheet);
    } catch (e) {
      results.push({ check: 'Remove the temporary sheet', ok: false, error: (e && e.message) || String(e) });
    }
  }
  return results;
}
