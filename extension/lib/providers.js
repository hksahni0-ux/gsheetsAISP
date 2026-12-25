// Provider catalog plus request/response translation.
// Two wire formats cover every provider: Anthropic Messages, and OpenAI-compatible Chat Completions
// (OpenAI, Gemini's OpenAI endpoint, xAI Grok, Perplexity, OpenRouter, Groq, local servers).

export const ANTHROPIC_VERSION = '2026-10-21';

/**
 * @typedef {{ id: string, name: string, kind: 'anthropic' | 'openai', baseUrl: string, defaultModel: string,
 *   suggestedModels: string[], contextWindow: number, supportsTools: boolean, keyUrl?: string,
 *   usageUrl?: string, maxTokensParam?: string, requiresKey?: boolean, note?: string }} Provider
 */

/** @type {Record<string, Provider>} */
export const PROVIDERS = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-opus-5-5',
    suggestedModels: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    contextWindow: 1_000_000,
    supportsTools: true,
    keyUrl: 'https://platform.claude.com/settings/keys',
    usageUrl: 'https://platform.claude.com/usage',
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-flash-latest',
    suggestedModels: ['gemini-flash-latest', 'gemini-pro-latest'],
    contextWindow: 1_000_000,
    supportsTools: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    usageUrl: 'https://aistudio.google.com/usage',
    note: 'Gemini does not report remaining quota. Enter your free-tier daily limits under Usage limits to see a meter.',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5',
    suggestedModels: ['gpt-5', 'gpt-5-mini'],
    contextWindow: 400_000,
    supportsTools: true,
    maxTokensParam: 'max_completion_tokens',
    keyUrl: 'https://platform.openai.com/api-keys',
    usageUrl: 'https://platform.openai.com/usage',
  },
  xai: {
    id: 'xai',
    name: 'xAI Grok',
    kind: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4',
    suggestedModels: ['grok-4'],
    contextWindow: 256_000,
    supportsTools: true,
    keyUrl: 'https://console.x.ai',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter (many models, some free)',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/auto',
    suggestedModels: ['openrouter/auto'],
    contextWindow: 128_000,
    supportsTools: true,
    keyUrl: 'https://openrouter.ai/keys',
    note: 'OpenRouter reports credit usage and free-tier status for your key.',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    suggestedModels: ['openai/gpt-oss-120b'],
    contextWindow: 128_000,
    supportsTools: true,
    keyUrl: 'https://console.groq.com/keys',
  },
  nvidia: {
    id: 'nvidia',
    name: 'NVIDIA',
    kind: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    suggestedModels: ['meta/llama-3.3-70b-instruct'],
    contextWindow: 128_000,
    supportsTools: true,
    keyUrl: 'https://build.nvidia.com',
  },
  perplexity: {
    id: 'perplexity',
    name: 'Perplexity (chat only)',
    kind: 'openai',
    baseUrl: 'https://api.perplexity.ai',
    defaultModel: 'sonar-pro',
    suggestedModels: ['sonar-pro', 'sonar'],
    contextWindow: 128_000,
    supportsTools: false,
    keyUrl: 'https://www.perplexity.ai/settings/api',
    note: 'Perplexity has no tool calling here, so it can answer questions but cannot edit the sheet.',
  },
  custom: {
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    kind: 'openai',
    baseUrl: '',
    defaultModel: '',
    suggestedModels: [],
    contextWindow: 128_000,
    supportsTools: true,
    requiresKey: false,
    note: 'Any OpenAI-compatible endpoint, e.g. Ollama at http://localhost:11434/v1',
  },
};

/** @param {string} id */
export function getProvider(id) {
  const p = PROVIDERS[id];
  if (!p) throw new Error(`Unknown provider: ${id}`);
  return p;
}

/** Neutral tool defs -> provider format. */
export function toProviderTools(kind, tools) {
  if (kind === 'anthropic') return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

const sameProvider = (msg, providerId) => msg.native && msg.native.providerId === providerId;

/**
 * Neutral history -> Anthropic messages.
 * History entries: {role:'user',content} | {role:'assistant',text,toolCalls,native?} | {role:'tool',results}
 */
export function toAnthropicMessages(history, providerId) {
  return history.map((m) => {
    if (m.role === 'user') return { role: 'user', content: m.content };
    if (m.role === 'tool') {
      return {
        role: 'user',
        content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, is_error: !!r.isError })),
      };
    }
    if (sameProvider(m, providerId)) return { role: 'assistant', content: m.native.message };
    const blocks = [];
    if (m.text) blocks.push({ type: 'text', text: m.text });
    for (const c of m.toolCalls || []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input });
    if (!blocks.length) blocks.push({ type: 'text', text: '(no response)' });
    return { role: 'assistant', content: blocks };
  });
}

/** Neutral history -> OpenAI chat messages. */
export function toOpenAIMessages(history, system, providerId) {
  const out = [{ role: 'system', content: system }];
  for (const m of history) {
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'tool') for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content });
    else if (sameProvider(m, providerId)) out.push(m.native.message);
    else {
      const msg = { role: 'assistant', content: m.text || '' };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } }));
      }
      out.push(msg);
    }
  }
  return out;
}

/** @param {{providerId:string, baseUrl?:string}} cfg */
export function resolveBaseUrl({ providerId, baseUrl }) {
  const p = getProvider(providerId);
  const url = (baseUrl || p.baseUrl || '').replace(/\/+$/, '');
  if (!url) throw new Error('Set a base URL for the custom provider in Settings.');
  return url;
}

/** Auth headers for a provider. */
export function authHeaders(providerId, apiKey) {
  const p = getProvider(providerId);
  if (p.kind === 'anthropic') {
    return {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    };
  }
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/**
 * @param {{providerId:string, apiKey:string, model:string, baseUrl?:string, system:string, history:any[], tools:any[], maxTokens?:number}} o
 * @returns {{url:string, init:{method:string, headers:Record<string,string>, body:string}}}
 */
export function buildRequest({ providerId, apiKey, model, baseUrl, system, history, tools, maxTokens = 16000 }) {
  const p = getProvider(providerId);
  if (p.requiresKey !== false && !apiKey) throw new Error(`Add your ${p.name} API key in Settings.`);
  if (!model) throw new Error('Choose a model in Settings.');
  const base = resolveBaseUrl({ providerId, baseUrl });
  const headers = { 'content-type': 'application/json', ...authHeaders(providerId, apiKey) };
  const useTools = p.supportsTools && tools?.length;

  if (p.kind === 'anthropic') {
    const body = { model, max_tokens: maxTokens, system, messages: toAnthropicMessages(history, providerId) };
    if (useTools) body.tools = toProviderTools('anthropic', tools);
    return { url: `${base}/messages`, init: { method: 'POST', headers, body: JSON.stringify(body) } };
  }

  const body = { model, messages: toOpenAIMessages(history, system, providerId) };
  body[p.maxTokensParam || 'max_tokens'] = maxTokens;
  if (useTools) body.tools = toProviderTools('openai', tools);
  return { url: `${base}/chat/completions`, init: { method: 'POST', headers, body: JSON.stringify(body) } };
}

let idCounter = 0;
const genId = () => `call_${Date.now().toString(36)}_${(idCounter++).toString(36)}`;

/** Provider response JSON -> neutral reply. */
export function parseResponse(kind, json, providerId) {
  if (kind === 'anthropic') {
    const content = json.content || [];
    let text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (json.stop_reason === 'refusal' && !text) text = 'The model declined this request. Try rephrasing it.';
    const toolCalls = content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input ?? {} }));
    const u = json.usage || {};
    return {
      text,
      toolCalls,
      stopReason: json.stop_reason,
      usage: {
        inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
        outputTokens: u.output_tokens || 0,
      },
      native: { providerId, message: content },
    };
  }

  const choice = json.choices?.[0] || {};
  const message = { ...(choice.message || { role: 'assistant', content: '' }) };
  if (message.tool_calls) message.tool_calls = message.tool_calls.map((tc) => (tc.id ? tc : { ...tc, id: genId() }));
  const toolCalls = (message.tool_calls || []).map((tc) => {
    const call = { id: tc.id, name: tc.function?.name, input: {} };
    try {
      call.input = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
    } catch (e) {
      call.parseError = `Invalid JSON arguments: ${e.message}`;
    }
    return call;
  });
  const text = typeof message.content === 'string' ? message.content : Array.isArray(message.content) ? message.content.map((c) => c.text || '').join('') : '';
  const u = json.usage || {};
  return {
    text,
    toolCalls,
    stopReason: choice.finish_reason,
    usage: { inputTokens: u.prompt_tokens || 0, outputTokens: u.completion_tokens || 0 },
    native: { providerId, message },
  };
}

const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** Read rate-limit headers (Anthropic or OpenAI-style). Null when none present. */
export function parseRateLimitHeaders(headers) {
  const get = (k) => headers.get(k);
  const a = {
    requestsLimit: num(get('anthropic-ratelimit-requests-limit')),
    requestsRemaining: num(get('anthropic-ratelimit-requests-remaining')),
    tokensLimit: num(get('anthropic-ratelimit-tokens-limit')),
    tokensRemaining: num(get('anthropic-ratelimit-tokens-remaining')),
    reset: get('anthropic-ratelimit-tokens-reset') || get('anthropic-ratelimit-requests-reset'),
  };
  const o = {
    requestsLimit: num(get('x-ratelimit-limit-requests')),
    requestsRemaining: num(get('x-ratelimit-remaining-requests')),
    tokensLimit: num(get('x-ratelimit-limit-tokens')),
    tokensRemaining: num(get('x-ratelimit-remaining-tokens')),
    reset: get('x-ratelimit-reset-requests') || get('x-ratelimit-reset-tokens'),
  };
  for (const r of [a, o]) {
    if (r.requestsLimit != null || r.requestsRemaining != null || r.tokensLimit != null || r.tokensRemaining != null) return r;
  }
  return null;
}

/** Turn an HTTP error into something readable. */
export function describeApiError(status, bodyText, headers) {
  let detail;
  try {
    const j = JSON.parse(bodyText);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    detail = (typeof e === 'string' ? e : e?.message) || j.message || '';
  } catch {
    detail = (bodyText || '').slice(0, 300);
  }
  let retryAfterSec = num(headers?.get?.('retry-after'));
  if (retryAfterSec == null) {
    const m = detail.match(/retry in ([\d.]+)\s*s/i);
    if (m) retryAfterSec = Math.ceil(Number(m[1]));
  }
  const quotaExhausted = status === 429 || /quota|RESOURCE_EXHAUSTED|rate limit/i.test(detail);
  const modelUnavailable =
    [400, 403, 404].includes(status) &&
    /model/i.test(detail) &&
    /not found|does not exist|decommission|no longer|not supported|deprecated|(do not|don't) have access|not available|unknown model|invalid model/i.test(detail);
  let message;
  if (modelUnavailable) message = `This model isn't available for your API key (it may have been retired). ${detail}`.trim();
  else if (status === 401 || status === 403) message = `The provider rejected your API key (HTTP ${status}). Check it in Settings.${detail ? ` ${detail}` : ''}`;
  else if (status === 429) message = `Rate limit or quota reached${retryAfterSec ? ` (retry in ${retryAfterSec}s)` : ''}. ${detail}`.trim();
  else message = `Provider error (HTTP ${status}). ${detail}`.trim();
  return { message, retryAfterSec, quotaExhausted, modelUnavailable };
}
