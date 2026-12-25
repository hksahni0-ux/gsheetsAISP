// Shared panel UI used by the Chrome extension and the Google Sheets (Apps Script) edition.
// Platform specifics (storage, auth, sheet context, permissions, mic) come from the `platform` object passed to startApp.
import { runAgentTurn, withContext } from '../lib/agent.js';
import { createLlmClient, LlmApiError } from '../lib/llmClient.js';
import { createToolExecutor, toolDefsFor, isMutating, describeToolCall } from '../lib/tools.js';
import { createFallbackLlm, buildFallbackChain } from '../lib/fallback.js';
import { formatWorkbook, workbookSignature } from '../lib/workbook.js';
import { PROVIDERS, getProvider } from '../lib/providers.js';
import { pickDefaultModel, rankModels } from '../lib/models.js';
import { buildSystemPrompt } from '../lib/prompt.js';
import { renderMarkdown } from '../lib/markdown.js';
import { recordUsage, recordQuotaError, summarizeUsage } from '../lib/usage.js';
import { contextUsage, shouldAutoCompact, buildCompactionRequest, applyCompaction } from '../lib/compact.js';
import { createStore, upsertConversation, conversationTitle } from '../lib/store.js';
import { parseCommand, parseShortcuts, suggestCommands, BUILTIN_COMMANDS } from '../lib/commands.js';

/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);
/**
 * @typedef {{
 *   storageArea: {get:(k:any)=>Promise<any>, set:(o:any)=>Promise<any>},
 *   sheets: ReturnType<typeof import('../lib/sheetsClient.js').createSheetsClient>,
 *   getSheetContext: () => Promise<{spreadsheetId:string|null, activeGid?:number, selection?:string|null, activeSheet?:string|null, spreadsheetTitle?:string}>,
 *   requestMicPermission: (o:{lang:string, onText:(text:string)=>void, onError:(msg:string)=>void}) => void,
 *   ensureHostPermission: (baseUrl:string) => Promise<boolean>,
 *   llmFetch?: typeof fetch,
 *   onStorageChanged?: (cb:(changes:any)=>void) => void,
 *   externalVoice?: boolean,
 *   keyStorageNote?: string,
 *   navigate?: (sheet:string|null, a1:string|null) => Promise<any>,
 *   runScript?: (code:string) => Promise<any>,
 *   selfTest?: () => Promise<{check:string, ok:boolean, error?:string}[]>,
 *   layout?: {mode:'sidebar'|'window', expand:()=>Promise<any>, dock:()=>Promise<any>},
 * }} Platform
 */
/** @type {Platform} */
let platform;
let store;

const state = {
  settings: null,
  usage: null,
  convo: newConvo(),
  running: false,
  abort: null,
  alwaysAllow: false,
  undoStack: [],
  lastPrompt: null,
  workbookSig: null,
  modelCache: {},
};

function newConvo() {
  return { id: crypto.randomUUID(), history: [], lastInputTokens: null, spreadsheetTitle: '', updatedAt: Date.now() };
}

// ---------- settings helpers ----------
const providerCfg = (s = state.settings) => {
  const p = getProvider(s.providerId);
  const c = s.providers[s.providerId] || {};
  return {
    providerId: p.id,
    provider: p,
    apiKey: c.apiKey || '',
    model: c.model || p.defaultModel,
    baseUrl: c.baseUrl || '',
    contextWindow: Number(c.contextWindow) || p.contextWindow,
    limits: { requestsPerDay: Number(c.requestsPerDay) || undefined, tokensPerDay: Number(c.tokensPerDay) || undefined },
  };
};

const isConfigured = () => {
  const c = providerCfg();
  return (c.provider.requiresKey === false || !!c.apiKey) && !!c.model && (c.providerId !== 'custom' || !!c.baseUrl);
};

const PROVIDER_TIMEOUT_MS = 90000;

/** Plain client for one provider (model lists, account usage). Defaults to the selected provider. */
function providerClient(providerId = state.settings.providerId) {
  const p = getProvider(providerId);
  const c = state.settings.providers[providerId] || {};
  return createLlmClient({ providerId, apiKey: c.apiKey || '', model: c.model || p.defaultModel, baseUrl: c.baseUrl || '', fetch: platform.llmFetch });
}

/** Live model list for a provider, cached for this session. */
async function liveModels(providerId, { refresh = false } = {}) {
  if (!refresh && state.modelCache[providerId]) return state.modelCache[providerId];
  const ranked = rankModels(providerId, await providerClient(providerId).listModels());
  state.modelCache[providerId] = ranked;
  return ranked;
}

/** Client for the selected provider, falling back to other providers with keys when it is limited. */
function makeLlm() {
  const chain = buildFallbackChain(state.settings, state.settings.autoSwitch !== false);
  return createFallbackLlm({
    chain,
    makeClient: (cfg) => createLlmClient({ ...cfg, fetch: platform.llmFetch, timeoutMs: PROVIDER_TIMEOUT_MS }),
    onSwitch: (from, to, err) => {
      const name = (id) => getProvider(id).name;
      const why = err?.quotaExhausted ? 'hit its limit' : err?.modelUnavailable ? 'does not offer that model' : err?.status === 408 ? 'took too long' : 'is unavailable';
      addNotice(`${name(from.providerId)} ${why}. Continuing with ${name(to.providerId)} (${to.model}).`);
      state.settings.providerId = to.providerId;
      store.saveSettings(state.settings);
      updateStatus();
    },
  });
}

// ---------- rendering ----------
const chat = $('chat');
const scrollDown = () => (chat.scrollTop = chat.scrollHeight);
const hideEmpty = () => $('empty')?.classList.add('hidden');

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function addUser(text) {
  hideEmpty();
  chat.append(el('div', 'msg-user', text.split('\n\n[Context:')[0]));
  scrollDown();
}

function addAssistant(text) {
  if (!text?.trim()) return;
  hideEmpty();
  const d = el('div', 'msg-ai');
  d.innerHTML = renderMarkdown(text); // renderMarkdown escapes all input
  chat.append(d);
  scrollDown();
}

function addNotice(text, kind = '') {
  hideEmpty();
  const d = el('div', `notice ${kind}`, text);
  chat.append(d);
  scrollDown();
  return d;
}

function addDivider(text) {
  chat.append(el('div', 'divider', text));
  scrollDown();
}

let stepsBox = null;
function stepRow(call, status = 'running') {
  if (!stepsBox) {
    stepsBox = el('div', 'steps');
    chat.append(stepsBox);
  }
  const row = el('div', `step ${status}`);
  row.append(el('span', 'icon'), el('span', 'label', describeToolCall(call)));
  stepsBox.append(row);
  if (call.name === 'run_script' && call.input?.code) stepsBox.append(codeDetails(call.input.code));
  scrollDown();
  return row;
}

/** Collapsible plain-text details under a step (errors, script logs, script results). */
function stepDetails(summary, text) {
  const d = el('details', 'code');
  d.append(el('summary', '', summary));
  const pre = el('pre');
  pre.append(el('code', '', text));
  d.append(pre);
  return d;
}

function finishStep(row, result, call) {
  row.classList.remove('running');
  row.classList.add(result.isError ? 'error' : 'done');
  let data = null;
  try {
    data = JSON.parse(result.content);
  } catch {
    /* not JSON */
  }
  if (result.isError) {
    row.querySelector('.label').textContent += ' (retrying)';
    const lines = [data?.error || result.content, ...(data?.logs?.length ? ['', 'Log:', ...data.logs] : [])];
    row.after(stepDetails('Error details', lines.join('\n')));
  } else if (call?.name === 'run_script' && data && data.result != null) {
    const text = JSON.stringify(data.result, null, 2);
    row.after(stepDetails('Result', text.length > 3000 ? `${text.slice(0, 3000)}\n…` : text));
  }
  if (result.undo) {
    const entry = { ...result.undo, used: false };
    state.undoStack.push(entry);
    const b = el('button', 'undo', 'Undo');
    b.title = result.undo.label;
    b.onclick = () => runUndo(entry, b);
    entry.button = b;
    row.append(b);
  }
}

let thinkingEl = null;
let turnStarted = 0;
let elapsedTimer = null;
/** Live status line: what is happening now, plus elapsed time once a turn runs for a few seconds. */
function setThinking(on, text = 'Thinking') {
  thinkingEl?.remove();
  thinkingEl = null;
  if (!on) return;
  thinkingEl = el('div', 'working');
  const dots = el('span', 'dots');
  dots.append(el('span'), el('span'), el('span'));
  const elapsed = el('span', 'elapsed');
  thinkingEl.append(dots, el('span', 'what', text), elapsed);
  chat.append(thinkingEl);
  const tick = () => {
    const sec = Math.round((Date.now() - turnStarted) / 1000);
    elapsed.textContent = turnStarted && sec >= 3 ? `${sec}s` : '';
  };
  tick();
  scrollDown();
  clearInterval(elapsedTimer);
  elapsedTimer = setInterval(() => (thinkingEl ? tick() : clearInterval(elapsedTimer)), 1000);
}

/** Collapsible view of an AI-written script (shown as plain text, never executed in the page). */
function codeDetails(code) {
  const d = el('details', 'code');
  d.append(el('summary', '', 'View code'));
  const pre = el('pre');
  pre.append(el('code', '', code));
  d.append(pre);
  return d;
}

function confirmCard(call) {
  if (state.alwaysAllow) return Promise.resolve(true);
  return new Promise((resolve) => {
    const card = el('div', 'confirm');
    card.append(el('div', 'what', `Allow: ${describeToolCall(call)}?`));
    if (call.name === 'run_script' && call.input?.code) {
      card.append(el('p', 'hint', 'Runs a script in this spreadsheet. You can roll back any change with File > Version history.'));
      card.append(codeDetails(call.input.code));
    }
    const row = el('div', 'row');
    const done = (v, label) => {
      card.replaceChildren(el('div', 'muted', `${label}: ${describeToolCall(call)}`));
      resolve(v);
    };
    const allow = el('button', 'btn primary', 'Allow');
    allow.onclick = () => done(true, 'Allowed');
    const always = el('button', 'btn', 'Allow all in this chat');
    always.onclick = () => {
      state.alwaysAllow = true;
      done(true, 'Allowed');
    };
    const deny = el('button', 'btn', 'Deny');
    deny.onclick = () => done(false, 'Denied');
    row.append(allow, always, deny);
    card.append(row);
    chat.append(card);
    scrollDown();
    allow.focus();
    state.abort?.signal.addEventListener('abort', () => done(false, 'Stopped'), { once: true });
  });
}

function renderHistory(history) {
  chat.querySelectorAll(':scope > :not(#empty)').forEach((n) => n.remove());
  $('empty').classList.toggle('hidden', history.length > 0);
  stepsBox = null;
  for (const m of history) {
    if (m.role === 'user') {
      if (m.content.startsWith('[Summary')) addDivider('Earlier messages were compacted');
      else addUser(m.content);
      stepsBox = null;
    } else if (m.role === 'assistant') {
      if (m.text && !m.text.startsWith('Got it. I have the context')) {
        addAssistant(m.text);
        stepsBox = null;
      }
      for (const c of m.toolCalls || []) stepRow(c, 'done');
    }
  }
}

// ---------- status bar / meters ----------
function updateStatus() {
  const c = providerCfg();
  $('model-label').textContent = isConfigured() ? c.model : 'Set up a provider';
  const cu = contextUsage({ lastInputTokens: state.convo.lastInputTokens, history: state.convo.history, contextWindow: c.contextWindow });
  const pct = Math.min(1, cu.ratio);
  const ring = $('ctx-ring');
  ring.setAttribute('stroke-dasharray', `${(pct * 44).toFixed(1)} 44`);
  ring.classList.toggle('warn', pct >= 0.6 && pct < 0.8);
  ring.classList.toggle('high', pct >= 0.8);
  $('ctx-btn').title = `Context: ${fmt(cu.used)} / ${fmt(cu.window)} tokens (${Math.round(pct * 100)}%). Click to compact.`;

  const u = summarizeUsage(state.usage, c.providerId, new Date(), c.limits);
  const status = $('status');
  status.replaceChildren();
  const parts = [`Today: ${u.today.requests} req · ${fmt(u.today.totalTokens)} tokens`];
  if (u.remainingRequests != null) parts.push(`${u.remainingRequests} req left today`);
  if (u.rateLimits?.requestsRemaining != null) parts.push(`rate limit: ${u.rateLimits.requestsRemaining}/${u.rateLimits.requestsLimit ?? '?'} req`);
  status.append(el('span', '', parts.join(' · ')));
  if ((u.percentRequests ?? 0) >= 80 || (u.percentTokens ?? 0) >= 80) status.append(el('span', 'warn', 'nearing daily limit'));
}

const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n ?? 0));

async function trackUsage(usage, rateLimits, providerId, model) {
  const c = providerCfg();
  state.usage = recordUsage(state.usage, { providerId: providerId || c.providerId, model: model || c.model, inputTokens: usage?.inputTokens || 0, outputTokens: usage?.outputTokens || 0, rateLimits, at: new Date() });
  await store.saveUsage(state.usage);
  updateStatus();
}

// ---------- conversation persistence ----------
async function saveConvo() {
  if (!state.convo.history.length) return;
  state.convo.updatedAt = Date.now();
  const list = await store.getConversations();
  const { id, history, lastInputTokens, spreadsheetTitle, updatedAt } = state.convo;
  await store.saveConversations(upsertConversation(list, { id, history, lastInputTokens, spreadsheetTitle, updatedAt, title: conversationTitle(history) }));
}

function startNewChat() {
  if (state.running) return;
  state.convo = newConvo();
  state.alwaysAllow = false;
  state.undoStack = [];
  state.workbookSig = null;
  renderHistory([]);
  updateStatus();
  $('input').focus();
}

// ---------- core actions ----------
async function compact({ auto = false } = {}) {
  if (!state.convo.history.length) return addNotice('Nothing to compact yet.');
  const note = addNotice(auto ? 'Context is getting full. Compacting the conversation…' : 'Compacting the conversation…');
  try {
    const llm = makeLlm();
    const req = buildCompactionRequest(state.convo.history);
    const res = await llm.complete({ system: req.system, history: req.history, tools: [] });
    await trackUsage(res.usage, res.rateLimits, res.providerId, res.model);
    state.convo.history = applyCompaction(res.text || '(empty summary)');
    state.convo.lastInputTokens = null;
    note.remove();
    addDivider('Conversation compacted');
    await saveConvo();
    updateStatus();
  } catch (e) {
    note.textContent = `Compaction failed: ${e.message}`;
    note.classList.add('error');
  }
}

/** /check: try every kind of change in a temporary sheet and show what works here. */
async function runSelfTest() {
  if (!platform.selfTest) return addNotice('The /check test is available in the Google Sheets edition.');
  hideEmpty();
  setRunning(true);
  turnStarted = Date.now();
  setThinking(true, 'Testing changes in a temporary sheet');
  try {
    const results = await platform.selfTest();
    const failed = results.filter((r) => !r.ok);
    const cell = (t) => String(t).replace(/\|/g, '/').replace(/\n/g, ' ');
    const rows = results.map((r) => `| ${cell(r.check)} | ${r.ok ? 'Works' : `Failed: ${cell(r.error || '')}`} |`);
    addAssistant(
      [
        failed.length ? `**${failed.length} of ${results.length} checks failed** in this spreadsheet.` : `**All ${results.length} checks passed.** The panel can make every kind of change here.`,
        '',
        '| Check | Result |',
        '|---|---|',
        ...rows,
        '',
        'The temporary sheet was removed.',
      ].join('\n'),
    );
  } catch (e) {
    addNotice(`The check could not run: ${e.message}`, 'error');
  } finally {
    turnStarted = 0;
    setThinking(false);
    setRunning(false);
  }
}

async function runUndo(entry, button) {
  if (!entry || entry.used) return;
  entry.used = true;
  if (button) button.disabled = true;
  try {
    await entry.run();
    if (button) button.textContent = 'Undone';
    addNotice(`Undone: ${entry.label}`);
  } catch (e) {
    entry.used = false;
    if (button) button.disabled = false;
    addNotice(`Undo failed: ${e.message}`, 'error');
  }
}

async function runPrompt(text) {
  state.lastPrompt = text;
  if (!isConfigured()) {
    addNotice('Add your API key in Settings to get started.');
    openView('settings');
    return;
  }
  addUser(text);
  setRunning(true);
  turnStarted = Date.now();
  setThinking(true, 'Reading the spreadsheet');
  let ctx;
  try {
    ctx = await platform.getSheetContext();
  } catch (e) {
    ctx = { spreadsheetId: null };
    addNotice(`Couldn't read the spreadsheet: ${e.message}`, 'error');
  }
  if (!ctx.spreadsheetId) addNotice('No Google Sheet is open in this tab, so I can only chat. Open a spreadsheet to make changes.');
  if (ctx.spreadsheetTitle) state.convo.spreadsheetTitle = ctx.spreadsheetTitle;

  const c = providerCfg();
  if (state.settings.autoCompact && state.convo.history.length) {
    const cu = contextUsage({ lastInputTokens: state.convo.lastInputTokens, history: state.convo.history, contextWindow: c.contextWindow });
    if (shouldAutoCompact(cu.ratio)) await compact({ auto: true });
  }

  // Send the full workbook summary only when it changed since the last message in this chat.
  let workbook;
  if (ctx.workbook) {
    const sig = workbookSignature(ctx.workbook);
    if (sig !== state.workbookSig) {
      workbook = formatWorkbook({ ...ctx.workbook, activeSheet: ctx.activeSheet, selection: ctx.selection });
      state.workbookSig = sig;
    }
  }
  const userText = withContext(text, ctx.spreadsheetId ? { ...ctx, workbook } : null);
  setThinking(true);
  stepsBox = null;
  const steps = new Map();
  let sheetsOffShown = false;

  const executor = createToolExecutor({ sheets: platform.sheets, getContext: async () => ctx, navigate: platform.navigate, runScript: platform.runScript });
  try {
    const res = await runAgentTurn({
      llm: makeLlm(),
      executor,
      history: state.convo.history,
      userText,
      system: buildSystemPrompt({ canRunScript: !!platform.runScript }),
      tools: c.provider.supportsTools ? toolDefsFor({ canNavigate: !!platform.navigate, canRunScript: !!platform.runScript }) : [],
      isMutating,
      permissionMode: /** @type {'ask'|'auto'} */ ($('mode').value),
      confirm: async (call) => {
        setThinking(false);
        const ok = await confirmCard(call);
        return ok;
      },
      signal: state.abort.signal,
      onEvent: (e) => {
        if (e.type === 'usage') trackUsage(e.usage, e.rateLimits, e.providerId, e.model);
        else if (e.type === 'assistant') {
          setThinking(false);
          if (e.text) {
            addAssistant(e.text);
            stepsBox = null;
          }
        } else if (e.type === 'tool_start') {
          steps.set(e.call.id, stepRow(e.call));
          setThinking(true, `${describeToolCall(e.call)}`);
        }
        else if (e.type === 'tool_end') {
          finishStep(steps.get(e.call.id), e.result, e.call);
          if (e.result.isError && !sheetsOffShown && e.result.content.includes('Google Sheets API is turned off')) {
            sheetsOffShown = true;
            addNotice(JSON.parse(e.result.content).error, 'error');
          }
          setThinking(true);
        } else if (e.type === 'done') setThinking(false);
      },
    });
    state.convo.history = res.history;
    state.convo.lastInputTokens = res.usage.lastInputTokens;
    if (res.stoppedReason === 'aborted') addNotice('Stopped.');
    if (res.stoppedReason === 'max_steps') addNotice('Paused after many steps. Say "continue" to keep going.');
    if (res.stoppedReason === 'too_many_errors') addNotice('Stopped after several failed attempts. Try rephrasing, or pick a different model from the menu at the top.');
    const last = res.history.at(-1);
    if (state.settings.readAloud && last?.role === 'assistant' && last.text) speak(last.text);
  } catch (e) {
    setThinking(false);
    handleError(e);
  } finally {
    turnStarted = 0;
    setThinking(false);
    setRunning(false);
    await saveConvo();
    updateStatus();
  }
}

async function offerWorkingModel() {
  const c = providerCfg();
  const n = addNotice(`"${c.model}" isn't available for your ${c.provider.name} key. Looking for one that is…`, 'error');
  let pick = null;
  try {
    pick = pickDefaultModel(c.providerId, await liveModels(c.providerId, { refresh: true }));
  } catch {
    /* listing failed; fall back to settings */
  }
  n.textContent = `"${c.model}" isn't available for your ${c.provider.name} key.`;
  const row = el('div', 'row');
  row.style.marginTop = '6px';
  if (pick) {
    const use = el('button', 'btn primary', `Use ${pick} and retry`);
    use.onclick = async () => {
      const s = state.settings;
      s.providers[s.providerId] = { ...(s.providers[s.providerId] || {}), model: pick };
      await store.saveSettings(s);
      updateStatus();
      row.remove();
      if (state.lastPrompt) runPrompt(state.lastPrompt);
    };
    row.append(use);
  }
  const other = el('button', 'btn', 'Choose another');
  other.onclick = () => openView('settings');
  row.append(other);
  n.append(row);
}

function handleError(e) {
  if (e?.name === 'AbortError') return addNotice('Stopped.');
  if (e instanceof LlmApiError && e.modelUnavailable) return offerWorkingModel();
  if (e instanceof LlmApiError) {
    if (e.quotaExhausted) {
      state.usage = recordQuotaError(state.usage, providerCfg().providerId, e.message, new Date());
      store.saveUsage(state.usage);
      const n = addNotice(`${e.message} Switch to another model or provider in Settings, or wait and retry.`, 'error');
      const b = el('button', 'btn', 'Open settings');
      b.style.marginLeft = '6px';
      b.onclick = () => openView('settings');
      n.append(b);
      return;
    }
    return addNotice(e.message, 'error');
  }
  addNotice(e?.message || String(e), 'error');
}

function setRunning(on) {
  state.running = on;
  document.body.classList.toggle('running', on);
  state.abort = on ? new AbortController() : null;
  $('send-btn').title = on ? 'Stop (Esc)' : 'Send (Enter)';
  $('send-btn').setAttribute('aria-label', on ? 'Stop' : 'Send');
}

async function handleSubmit() {
  if (state.running) {
    state.abort?.abort();
    return;
  }
  const input = $('input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  autosize();
  hideSuggest();
  const cmd = parseCommand(text, parseShortcuts(state.settings.shortcuts));
  if (cmd.type === 'prompt') return runPrompt(cmd.text);
  if (cmd.type === 'unknown') return addNotice(`Unknown command /${cmd.name}. Type /help for the list.`);
  switch (cmd.name) {
    case 'compact':
      return compact();
    case 'clear':
      return startNewChat();
    case 'undo': {
      const entry = [...state.undoStack].reverse().find((u) => !u.used);
      return entry ? runUndo(entry, entry.button) : addNotice('Nothing to undo in this chat.');
    }
    case 'usage':
      return openView('usage');
    case 'check':
      return runSelfTest();
    case 'settings':
      return openView('settings');
    case 'model': {
      if (!cmd.arg) return addNotice(`Current model: ${providerCfg().model}`);
      const s = state.settings;
      s.providers[s.providerId] = { ...(s.providers[s.providerId] || {}), model: cmd.arg };
      await store.saveSettings(s);
      updateStatus();
      return addNotice(`Model set to ${cmd.arg}.`);
    }
    case 'help': {
      const sc = parseShortcuts(state.settings.shortcuts);
      const lines = [
        '**Commands**',
        ...BUILTIN_COMMANDS.map((c) => `- \`/${c.name}\` ${c.description}`),
        '',
        '**Shortcuts**',
        ...Object.entries(sc).map(([n, p]) => `- \`/${n}\` ${p}`),
        '',
        'Keys: Enter to send, Shift+Enter for a new line, Esc to stop, Ctrl+Shift+Space for voice.',
      ];
      return addAssistant(lines.join('\n'));
    }
  }
}

// ---------- composer ----------
const input = $('input');
function autosize() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
}

let suggestIndex = 0;
function hideSuggest() {
  $('suggest').hidden = true;
}
function showSuggest() {
  const list = suggestCommands(input.value, parseShortcuts(state.settings.shortcuts));
  const ul = $('suggest');
  if (!list.length) return hideSuggest();
  suggestIndex = Math.min(suggestIndex, list.length - 1);
  ul.replaceChildren(
    ...list.map((c, i) => {
      const li = el('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === suggestIndex));
      li.append(el('b', '', `/${c.name}`), el('span', '', c.description));
      li.onmousedown = (ev) => {
        ev.preventDefault();
        pickSuggest(c.name);
      };
      return li;
    }),
  );
  ul.hidden = false;
}
function pickSuggest(name) {
  input.value = `/${name} `;
  hideSuggest();
  input.focus();
}

input.addEventListener('input', () => {
  autosize();
  suggestIndex = 0;
  showSuggest();
});
input.addEventListener('keydown', (e) => {
  const ul = $('suggest');
  if (!ul.hidden) {
    const items = ul.querySelectorAll('li');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      suggestIndex = (suggestIndex + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      showSuggest();
      return;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && /^\/\S*$/.test(input.value))) {
      e.preventDefault();
      const name = items[suggestIndex]?.querySelector('b')?.textContent.slice(1);
      if (name && e.key === 'Tab') return pickSuggest(name);
      if (name && `/${name}` !== input.value.trim()) return pickSuggest(name);
    }
    if (e.key === 'Escape') return hideSuggest();
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    handleSubmit();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.running) state.abort?.abort();
  if (e.key === ' ' && e.ctrlKey && e.shiftKey) {
    e.preventDefault();
    toggleMic();
  }
});
$('send-btn').onclick = handleSubmit;
$('chips').addEventListener('click', (e) => {
  const chip = /** @type {HTMLElement} */ (e.target).closest('.chip');
  if (chip) runPrompt(chip.getAttribute('data-prompt'));
});
$('mode').addEventListener('change', async () => {
  state.settings.permissionMode = $('mode').value;
  await store.saveSettings(state.settings);
});
$('ctx-btn').onclick = () => compact();
$('new-btn').onclick = startNewChat;

// ---------- voice ----------
const SR = /** @type {any} */ (window).SpeechRecognition || /** @type {any} */ (window).webkitSpeechRecognition;
let recognition = null;

function openMicPermission() {
  platform.requestMicPermission({
    lang: state.settings.voiceLang || 'en-US',
    onText: (text) => {
      input.value = `${input.value ? `${input.value.trim()} ` : ''}${text}`.trim();
      autosize();
      if (state.settings.voiceAutoSend && !state.running) handleSubmit();
      else input.focus();
    },
    onError: (msg) => addNotice(msg, 'error'),
  });
}

function toggleMic() {
  // Some hosts (the Apps Script sidebar) block the mic inside the panel: use the platform's external listener.
  if (!SR || platform.externalVoice) return openMicPermission();
  if (recognition) {
    recognition.stop();
    return;
  }
  const base = input.value ? `${input.value.trim()} ` : '';
  recognition = new SR();
  recognition.lang = state.settings.voiceLang || 'en-US';
  recognition.interimResults = true;
  recognition.continuous = false;
  let finalText = '';
  recognition.onresult = (ev) => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    input.value = base + finalText + interim;
    autosize();
  };
  recognition.onerror = (ev) => {
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
      addNotice('Microphone access is needed for voice. A window will open to allow it.');
      openMicPermission();
    } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') addNotice(`Voice error: ${ev.error}`, 'error');
  };
  recognition.onend = () => {
    recognition = null;
    $('mic-btn').setAttribute('aria-pressed', 'false');
    if (finalText.trim() && state.settings.voiceAutoSend && !state.running) handleSubmit();
  };
  window.speechSynthesis?.cancel();
  recognition.start();
  $('mic-btn').setAttribute('aria-pressed', 'true');
}
$('mic-btn').onclick = toggleMic;

function speak(text) {
  if (!window.speechSynthesis) return;
  const plain = text.replace(/```[\s\S]*?```/g, '').replace(/[*_`#|>-]/g, ' ').slice(0, 1200);
  const u = new SpeechSynthesisUtterance(plain);
  u.lang = state.settings.voiceLang || 'en-US';
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
}

// ---------- views ----------
function openView(name) {
  for (const v of ['settings', 'history', 'usage']) $(`view-${v}`).hidden = v !== name;
  if (name === 'settings') fillSettings();
  if (name === 'history') fillHistory();
  if (name === 'usage') fillUsage();
}
document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => {
    /** @type {HTMLElement} */ (b.closest('.view')).hidden = true;
    input.focus();
  }),
);
$('settings-btn').onclick = () => openView('settings');
$('model-btn').onclick = (e) => {
  e.stopPropagation();
  toggleModelMenu();
};
$('history-btn').onclick = () => openView('history');
$('usage-btn').onclick = () => openView('usage');

// Settings
const sel = $('s-provider');
sel.replaceChildren(...Object.values(PROVIDERS).map((p) => new Option(p.name, p.id)));
let draft = null;

function fillSettings() {
  draft = structuredClone(state.settings);
  sel.value = draft.providerId;
  fillProviderFields();
  $('s-autocompact').checked = !!draft.autoCompact;
  $('s-autoswitch').checked = draft.autoSwitch !== false;
  $('s-lang').value = draft.voiceLang;
  $('s-autosend').checked = !!draft.voiceAutoSend;
  $('s-readaloud').checked = !!draft.readAloud;
  $('s-shortcuts').value = draft.shortcuts;
  $('s-msg').textContent = '';
  if (platform.keyStorageNote) $('s-key-note').textContent = platform.keyStorageNote;
}

function fillProviderFields() {
  const p = getProvider(sel.value);
  const c = draft.providers[p.id] || {};
  $('s-key').value = c.apiKey || '';
  $('s-key').placeholder = p.requiresKey === false ? 'Optional' : 'Paste your API key';
  setModelOptions(state.modelCache[p.id] || p.suggestedModels, c.model || p.defaultModel);
  $('s-models-status').textContent = '';
  if (c.apiKey || p.requiresKey === false) refreshModelList({ quiet: true });
  $('s-base').value = c.baseUrl || '';
  $('s-base-wrap').classList.toggle('hidden', p.id !== 'custom');
  $('s-rpd').value = c.requestsPerDay || '';
  $('s-tpd').value = c.tokensPerDay || '';
  $('s-ctx').value = c.contextWindow || p.contextWindow;
  $('s-note').textContent = p.note || '';
  const link = /** @type {HTMLAnchorElement} */ ($('s-key-link'));
  link.classList.toggle('hidden', !p.keyUrl);
  if (p.keyUrl) link.href = p.keyUrl;
}

function readProviderFields() {
  const id = sel.value;
  draft.providers[id] = {
    ...(draft.providers[id] || {}),
    apiKey: $('s-key').value.trim(),
    model: $('s-model').value.trim(),
    baseUrl: $('s-base').value.trim(),
    requestsPerDay: Number($('s-rpd').value) || undefined,
    tokensPerDay: Number($('s-tpd').value) || undefined,
    contextWindow: Number($('s-ctx').value) || undefined,
  };
}

const OTHER = '__other__';

/** Fill the model dropdown; keeps `current` selectable even if the list doesn't include it. */
function setModelOptions(models, current) {
  const select = $('s-model-select');
  const list = current && !models.includes(current) ? [current, ...models] : models;
  select.replaceChildren(...list.map((m) => new Option(m, m)), new Option('Other (type a name)…', OTHER));
  select.value = current && list.includes(current) ? current : list[0] || OTHER;
  $('s-model').value = select.value === OTHER ? current || '' : select.value;
  $('s-model').hidden = select.value !== OTHER;
}

$('s-model-select').addEventListener('change', () => {
  const v = $('s-model-select').value;
  $('s-model').hidden = v !== OTHER;
  if (v === OTHER) {
    $('s-model').value = '';
    $('s-model').focus();
  } else $('s-model').value = v;
});

/** Fetch the provider's current models (they change often) and show them in the dropdown. */
let modelFetchSeq = 0;
async function refreshModelList({ quiet = false } = {}) {
  const seq = ++modelFetchSeq;
  const status = $('s-models-status');
  status.textContent = 'Loading models from the provider…';
  status.className = 'hint';
  try {
    if (!(await ensureHostPermission())) throw new Error('Permission to reach that URL was denied.');
    const ids = await Promise.race([draftLlm().listModels(), new Promise((_, reject) => setTimeout(() => reject(new Error('The provider took too long to list models.')), 15000))]);
    if (seq !== modelFetchSeq) return null;
    const ranked = rankModels(sel.value, ids);
    state.modelCache[sel.value] = ranked;
    const current = $('s-model').value.trim();
    const pick = pickDefaultModel(sel.value, ids, current);
    setModelOptions(ranked, pick || current);
    status.textContent = ranked.length ? `${ranked.length} models available on your key.` : 'The provider returned no chat models for this key.';
    return pick && pick !== current ? { changed: true, from: current, to: pick, count: ranked.length } : { changed: false, count: ranked.length };
  } catch (e) {
    if (seq !== modelFetchSeq) return null;
    status.textContent = quiet ? 'Add a valid key, then click Refresh to load models.' : e.message;
    status.className = quiet ? 'hint' : 'hint err-text';
    return null;
  }
}

let keyTimer = null;
$('s-key').addEventListener('input', () => {
  clearTimeout(keyTimer);
  keyTimer = setTimeout(() => $('s-key').value.trim() && refreshModelList({ quiet: true }), 700);
});

sel.addEventListener('focus', () => readProviderFields());
sel.addEventListener('change', () => {
  draft.providerId = sel.value;
  fillProviderFields();
});
$('s-key-toggle').onclick = () => {
  const k = /** @type {HTMLInputElement} */ ($('s-key'));
  k.type = k.type === 'password' ? 'text' : 'password';
  $('s-key-toggle').textContent = k.type === 'password' ? 'Show' : 'Hide';
};
$('s-mic-perm').onclick = openMicPermission;

function draftLlm() {
  readProviderFields();
  const c = draft.providers[sel.value];
  return createLlmClient({ providerId: sel.value, apiKey: c.apiKey, model: c.model || getProvider(sel.value).defaultModel, baseUrl: c.baseUrl, fetch: platform.llmFetch });
}

async function ensureHostPermission() {
  const base = $('s-base').value.trim();
  if (sel.value !== 'custom' || !base) return true;
  return platform.ensureHostPermission(base);
}

function setMsg(text, ok) {
  const m = $('s-msg');
  m.textContent = text;
  m.className = `hint ${ok ? 'ok-text' : 'err-text'}`;
}

const checkModelAgainstKey = () => refreshModelList();

$('s-load-models').onclick = () => refreshModelList();

$('s-test').onclick = async () => {
  setMsg('Testing…', true);
  try {
    if (!(await ensureHostPermission())) return setMsg('Permission to reach that URL was denied.', false);
    const res = await draftLlm().complete({ system: 'Reply with the single word: ok', history: [{ role: 'user', content: 'ping' }], tools: [], maxTokens: 200 });
    setMsg(`Connected. Model replied: "${(res.text || '').slice(0, 40)}"`, true);
  } catch (e) {
    setMsg(e.message, false);
  }
};

$('s-save').onclick = async () => {
  if (!(await ensureHostPermission().catch(() => false))) return setMsg('Permission to reach that URL was denied.', false);
  setMsg('Checking your key…', true);
  const check = await checkModelAgainstKey();
  readProviderFields();
  draft.providerId = sel.value;
  draft.autoCompact = $('s-autocompact').checked;
  draft.autoSwitch = $('s-autoswitch').checked;
  draft.voiceLang = $('s-lang').value;
  draft.voiceAutoSend = $('s-autosend').checked;
  draft.readAloud = $('s-readaloud').checked;
  draft.shortcuts = $('s-shortcuts').value;
  state.settings = draft;
  await store.saveSettings(state.settings);
  updateStatus();
  if (check?.changed) {
    setMsg(`Saved. "${check.from}" isn't available for your key, so I selected ${check.to}.`, true);
    setTimeout(() => ($('view-settings').hidden = true), 2500);
  } else {
    setMsg('Saved.', true);
    setTimeout(() => ($('view-settings').hidden = true), 500);
  }
};

// History
async function fillHistory() {
  const list = await store.getConversations();
  const ul = $('history-list');
  if (!list.length) {
    ul.replaceChildren(el('li', 'muted', 'No saved chats yet.'));
    return;
  }
  ul.replaceChildren(
    ...list.map((c) => {
      const li = el('li');
      const open = el('button', 'open');
      open.append(el('span', 't', c.title), el('span', 'm', [c.spreadsheetTitle, new Date(c.updatedAt).toLocaleString()].filter(Boolean).join(' · ')));
      open.onclick = () => {
        state.convo = { id: c.id, history: c.history, lastInputTokens: c.lastInputTokens, spreadsheetTitle: c.spreadsheetTitle, updatedAt: c.updatedAt };
        state.undoStack = [];
        state.alwaysAllow = false;
        renderHistory(c.history);
        updateStatus();
        $('view-history').hidden = true;
      };
      const del = el('button', 'icon-btn', '✕');
      del.title = 'Delete chat';
      del.setAttribute('aria-label', `Delete ${c.title}`);
      del.onclick = async () => {
        await store.saveConversations(list.filter((x) => x.id !== c.id));
        fillHistory();
      };
      li.append(open, del);
      return li;
    }),
  );
}

// Usage
function stat(label, value) {
  const d = el('div', 'stat');
  d.append(el('span', '', label), el('b', '', value));
  return d;
}
function meter(percent) {
  const m = el('div', `meter ${percent >= 80 ? 'high' : ''}`);
  const bar = el('div');
  bar.style.width = `${percent}%`;
  m.append(bar);
  return m;
}
function card(title, ...children) {
  const c = el('div', 'card');
  c.append(el('h3', '', title), ...children);
  return c;
}

async function fillUsage() {
  const c = providerCfg();
  const u = summarizeUsage(state.usage, c.providerId, new Date(), c.limits);
  const body = $('usage-body');
  const today = card(
    `Today · ${c.provider.name}`,
    stat('Requests', String(u.today.requests)),
    ...(u.percentRequests != null ? [meter(u.percentRequests), stat('Requests left (your limit)', String(u.remainingRequests))] : []),
    stat('Input tokens', fmt(u.today.inputTokens)),
    stat('Output tokens', fmt(u.today.outputTokens)),
    ...(u.percentTokens != null ? [meter(u.percentTokens), stat('Tokens left (your limit)', fmt(u.remainingTokens))] : []),
  );
  if (u.percentRequests == null && u.percentTokens == null) {
    today.append(el('p', 'hint', 'Set your plan’s daily limits in Settings › Usage limits to see what’s left.'));
  }
  const cards = [today];

  if (u.rateLimits) {
    const r = u.rateLimits;
    cards.push(
      card(
        'Provider rate limit (latest)',
        ...(r.requestsRemaining != null ? [stat('Requests remaining', `${r.requestsRemaining} / ${r.requestsLimit ?? '?'}`)] : []),
        ...(r.tokensRemaining != null ? [stat('Tokens remaining', `${fmt(r.tokensRemaining)} / ${fmt(r.tokensLimit)}`)] : []),
        ...(r.reset ? [stat('Resets', String(r.reset))] : []),
        el('p', 'hint', `Reported by the provider at ${new Date(r.at).toLocaleTimeString()}.`),
      ),
    );
  }

  const account = card('Account', el('p', 'hint', 'Loading…'));
  if (c.providerId === 'openrouter') cards.push(account);

  const cu = contextUsage({ lastInputTokens: state.convo.lastInputTokens, history: state.convo.history, contextWindow: c.contextWindow });
  const compactBtn = el('button', 'btn', 'Compact now');
  compactBtn.onclick = () => {
    $('view-usage').hidden = true;
    compact();
  };
  cards.push(card('This chat', stat('Context used', `${fmt(cu.used)} / ${fmt(cu.window)}`), meter(Math.round(Math.min(1, cu.ratio) * 100)), compactBtn));
  cards.push(card('Last 30 days', stat('Requests', String(u.last30Days.requests)), stat('Tokens', fmt(u.last30Days.totalTokens))));
  if (u.lastQuotaError) cards.push(card('Last quota error', el('p', 'hint err-text', u.lastQuotaError.message), el('p', 'hint', new Date(u.lastQuotaError.at).toLocaleString())));
  if (c.provider.usageUrl) {
    const a = /** @type {HTMLAnchorElement} */ (el('a', '', 'Open the provider’s usage dashboard'));
    a.href = c.provider.usageUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    cards.push(a);
  }
  body.replaceChildren(...cards);

  if (c.providerId === 'openrouter' && c.apiKey) {
    try {
      const a = await providerClient().getAccountUsage();
      account.replaceChildren(
        el('h3', '', 'OpenRouter account'),
        stat('Plan', a.isFreeTier ? 'Free tier' : 'Paid'),
        stat('Credits used', a.usage != null ? `$${Number(a.usage).toFixed(4)}` : '—'),
        stat('Credit limit', a.limit != null ? `$${a.limit}` : 'No limit'),
        ...(a.limitRemaining != null ? [stat('Remaining', `$${Number(a.limitRemaining).toFixed(4)}`)] : []),
      );
    } catch (e) {
      account.replaceChildren(el('h3', '', 'OpenRouter account'), el('p', 'hint err-text', e.message));
    }
  }
}

// ---------- model menu (main screen) ----------
const menu = $('model-menu');

function closeModelMenu() {
  menu.hidden = true;
}

function toggleModelMenu() {
  if (!menu.hidden) return closeModelMenu();
  renderModelMenu();
  menu.hidden = false;
}

async function chooseProviderModel(providerId, model) {
  const s = state.settings;
  s.providerId = providerId;
  if (model) s.providers[providerId] = { ...(s.providers[providerId] || {}), model };
  await store.saveSettings(s);
  updateStatus();
  renderModelMenu();
}

function menuButton(label, sub, current, onClick) {
  const li = el('li');
  const b = el('button');
  b.type = 'button';
  b.setAttribute('aria-current', String(!!current));
  b.append(el('span', '', label));
  if (sub) b.append(el('span', 'sub', sub));
  b.onclick = onClick;
  li.append(b);
  return li;
}

async function renderModelMenu({ refresh = false } = {}) {
  const s = state.settings;
  const configured = Object.values(PROVIDERS).filter((p) => p.id === s.providerId || s.providers[p.id]?.apiKey);
  $('mm-providers').replaceChildren(
    ...configured.map((p) => menuButton(p.name, s.providers[p.id]?.model || p.defaultModel, p.id === s.providerId, () => chooseProviderModel(p.id))),
    ...(configured.length <= 1 ? [el('li', 'empty-row', 'Add keys for more providers in Settings to switch between them.')] : []),
  );
  $('mm-autoswitch').checked = s.autoSwitch !== false;
  const list = $('mm-models');
  const current = providerCfg().model;
  const providerId = s.providerId;
  const show = (models) =>
    list.replaceChildren(...models.slice(0, 40).map((m) => menuButton(m, '', m === current, () => chooseProviderModel(providerId, m).then(closeModelMenu))));
  if (state.modelCache[providerId] && !refresh) return show(state.modelCache[providerId]);
  list.replaceChildren(el('li', 'empty-row', 'Loading models…'));
  try {
    const models = await liveModels(providerId, { refresh });
    if (state.settings.providerId === providerId) show(models.length ? models : [current]);
  } catch (e) {
    list.replaceChildren(el('li', 'empty-row', `Couldn't load models: ${e.message}`));
  }
}

$('mm-refresh').onclick = (e) => {
  e.stopPropagation();
  renderModelMenu({ refresh: true });
};
$('mm-autoswitch').addEventListener('change', async () => {
  state.settings.autoSwitch = $('mm-autoswitch').checked;
  await store.saveSettings(state.settings);
});
$('mm-settings').onclick = () => {
  closeModelMenu();
  openView('settings');
};
menu.addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', closeModelMenu);
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModelMenu());

// ---------- expand / dock ----------
async function switchLayout() {
  if (!platform.layout || state.running) return;
  await saveConvo();
  await store.saveActiveConvo({ id: state.convo.id, at: Date.now() });
  if (platform.layout.mode === 'window') await platform.layout.dock();
  else await platform.layout.expand();
}
$('expand-btn').onclick = switchLayout;

/** After Expand/Dock, reopen the chat the user was in. */
async function restoreActiveConvo() {
  const active = await store.getActiveConvo();
  if (!active || Date.now() - active.at > 10 * 60 * 1000) return;
  const c = (await store.getConversations()).find((x) => x.id === active.id);
  if (!c) return;
  state.convo = { id: c.id, history: c.history, lastInputTokens: c.lastInputTokens, spreadsheetTitle: c.spreadsheetTitle, updatedAt: c.updatedAt };
  renderHistory(c.history);
  await store.saveActiveConvo(null);
}

// ---------- boot ----------
async function boot() {
  try {
    state.settings = await store.getSettings();
    state.usage = await store.getUsage();
    $('mode').value = state.settings.permissionMode;
    if (platform.layout) {
      const win = platform.layout.mode === 'window';
      document.body.classList.toggle('mode-window', win);
      const b = $('expand-btn');
      b.hidden = false;
      b.title = win ? 'Dock to the side of the sheet' : 'Open in a larger window';
      b.setAttribute('aria-label', b.title);
      await restoreActiveConvo();
    }
    updateStatus();
    if (!isConfigured()) openView('settings');
    else input.focus();
  } finally {
    // Let the opening glow finish one sweep before fading out.
    setTimeout(() => document.body.classList.remove('booting'), 450);
  }
}

/** @param {Platform} p */
export function startApp(p) {
  platform = p;
  store = createStore(p.storageArea);
  p.onStorageChanged?.((changes) => {
    if (changes.usage?.newValue) {
      state.usage = changes.usage.newValue;
      updateStatus();
    }
  });
  return boot();
}
