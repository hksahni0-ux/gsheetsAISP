import { describe, it, expect } from 'vitest';
import {
  PROVIDERS,
  getProvider,
  buildRequest,
  parseResponse,
  parseRateLimitHeaders,
  describeApiError,
  toAnthropicMessages,
  toOpenAIMessages,
} from '../../extension/lib/providers.js';

const tools = [{ name: 'read_range', description: 'Read', parameters: { type: 'object', properties: { range: { type: 'string' } } } }];

const history = [
  { role: 'user', content: 'Bold the header' },
  {
    role: 'assistant',
    text: 'Reading first.',
    toolCalls: [{ id: 't1', name: 'read_range', input: { range: 'A1:B1' } }],
  },
  { role: 'tool', results: [{ id: 't1', name: 'read_range', content: '{"values":[["a","b"]]}', isError: false }] },
];

describe('provider catalog', () => {
  it('includes the major providers with a wire format', () => {
    for (const id of ['anthropic', 'openai', 'gemini', 'xai', 'perplexity', 'openrouter', 'groq', 'nvidia', 'custom']) {
      expect(getProvider(id).kind).toMatch(/^(anthropic|openai)$/);
    }
    expect(PROVIDERS.anthropic.defaultModel).toBe('claude-opus-5-5');
  });

  it('throws for unknown providers', () => {
    expect(() => getProvider('nope')).toThrow(/Unknown provider/);
  });
});

describe('toAnthropicMessages', () => {
  it('maps tool calls to tool_use and results to tool_result blocks', () => {
    const msgs = toAnthropicMessages(history, 'anthropic');
    expect(msgs[0]).toEqual({ role: 'user', content: 'Bold the header' });
    expect(msgs[1].content).toEqual([
      { type: 'text', text: 'Reading first.' },
      { type: 'tool_use', id: 't1', name: 'read_range', input: { range: 'A1:B1' } },
    ]);
    expect(msgs[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"values":[["a","b"]]}', is_error: false }],
    });
  });

  it('replays native content (e.g. thinking blocks) unchanged for the same provider only', () => {
    const native = [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'hi' }];
    const h = [{ role: 'user', content: 'x' }, { role: 'assistant', text: 'hi', toolCalls: [], native: { providerId: 'anthropic', message: native } }];
    expect(toAnthropicMessages(h, 'anthropic')[1].content).toBe(native);
    const other = [{ role: 'user', content: 'x' }, { role: 'assistant', text: 'hi', toolCalls: [], native: { providerId: 'openai', message: {} } }];
    expect(toAnthropicMessages(other, 'anthropic')[1].content).toEqual([{ type: 'text', text: 'hi' }]);
  });
});

describe('toOpenAIMessages', () => {
  it('maps to chat-completions format with a leading system message', () => {
    const msgs = toOpenAIMessages(history, 'SYS', 'openai');
    expect(msgs[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(msgs[2]).toEqual({
      role: 'assistant',
      content: 'Reading first.',
      tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_range', arguments: '{"range":"A1:B1"}' } }],
    });
    expect(msgs[3]).toEqual({ role: 'tool', tool_call_id: 't1', content: '{"values":[["a","b"]]}' });
  });

  it('reuses the native message for the same provider (keeps extra fields like thought signatures)', () => {
    const nativeMsg = { role: 'assistant', content: null, tool_calls: [{ id: 'x', extra_content: { google: { thought_signature: 's' } } }] };
    const h = [{ role: 'user', content: 'q' }, { role: 'assistant', text: '', toolCalls: [], native: { providerId: 'gemini', message: nativeMsg } }];
    expect(toOpenAIMessages(h, 'S', 'gemini')[2]).toBe(nativeMsg);
  });
});

describe('buildRequest', () => {
  it('builds an Anthropic Messages request with browser-access header and no sampling params', () => {
    const { url, init } = buildRequest({ providerId: 'anthropic', apiKey: 'k', model: 'claude-opus-5-5', system: 'S', history, tools, maxTokens: 1000 });
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers['x-api-key']).toBe('k');
    expect(init.headers['anthropic-version']).toBe('2026-10-21');
    expect(init.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 1000, system: 'S' });
    expect(body.tools[0]).toEqual({ name: 'read_range', description: 'Read', input_schema: tools[0].parameters });
    expect(body).not.toHaveProperty('temperature');
  });

  it('builds an OpenAI-compatible request with bearer auth', () => {
    const { url, init } = buildRequest({ providerId: 'gemini', apiKey: 'g', model: 'gemini-2.5-flash', system: 'S', history, tools, maxTokens: 500 });
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer g');
    const body = JSON.parse(init.body);
    expect(body.tools[0]).toEqual({ type: 'function', function: { name: 'read_range', description: 'Read', parameters: tools[0].parameters } });
    expect(body.max_tokens).toBe(500);
  });

  it('uses max_completion_tokens for OpenAI', () => {
    const body = JSON.parse(buildRequest({ providerId: 'openai', apiKey: 'o', model: 'm', system: 'S', history, tools, maxTokens: 9 }).init.body);
    expect(body.max_completion_tokens).toBe(9);
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('omits tools for providers without tool support', () => {
    const body = JSON.parse(buildRequest({ providerId: 'perplexity', apiKey: 'p', model: 'sonar', system: 'S', history: [history[0]], tools, maxTokens: 9 }).init.body);
    expect(body).not.toHaveProperty('tools');
  });

  it('requires a base URL for the custom provider and strips trailing slashes', () => {
    expect(() => buildRequest({ providerId: 'custom', apiKey: 'c', model: 'm', system: 'S', history, tools })).toThrow(/base URL/i);
    const { url } = buildRequest({ providerId: 'custom', baseUrl: 'http://localhost:11434/v1/', apiKey: '', model: 'm', system: 'S', history, tools });
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
  });

  it('throws when the API key is missing for a hosted provider', () => {
    expect(() => buildRequest({ providerId: 'openai', apiKey: '', model: 'm', system: 'S', history, tools })).toThrow(/API key/);
  });
});

describe('parseResponse', () => {
  it('parses Anthropic text, tool calls, usage and keeps native content', () => {
    const json = {
      content: [
        { type: 'thinking', thinking: '', signature: 's' },
        { type: 'text', text: 'Done.' },
        { type: 'tool_use', id: 'tu1', name: 'write_range', input: { range: 'A1', values: [[1]] } },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, output_tokens: 20 },
    };
    const r = parseResponse('anthropic', json, 'anthropic');
    expect(r.text).toBe('Done.');
    expect(r.toolCalls).toEqual([{ id: 'tu1', name: 'write_range', input: { range: 'A1', values: [[1]] } }]);
    expect(r.usage).toEqual({ inputTokens: 160, outputTokens: 20 });
    expect(r.native).toEqual({ providerId: 'anthropic', message: json.content });
  });

  it('turns an Anthropic refusal into readable text', () => {
    const r = parseResponse('anthropic', { content: [], stop_reason: 'refusal', usage: {} }, 'anthropic');
    expect(r.text).toMatch(/declined/i);
  });

  it('parses OpenAI tool calls with JSON arguments, tolerating bad JSON', () => {
    const message = {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'read_range', arguments: '{"range":"A1"}' } },
        { id: 'c2', type: 'function', function: { name: 'read_range', arguments: '{bad' } },
      ],
    };
    const r = parseResponse('openai', { choices: [{ message, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 7, completion_tokens: 3 } }, 'openai');
    expect(r.text).toBe('');
    expect(r.toolCalls[0]).toEqual({ id: 'c1', name: 'read_range', input: { range: 'A1' } });
    expect(r.toolCalls[1].input).toEqual({});
    expect(r.toolCalls[1].parseError).toBeTruthy();
    expect(r.usage).toEqual({ inputTokens: 7, outputTokens: 3 });
  });

  it('generates ids for tool calls that lack them', () => {
    const message = { role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'x', arguments: '{}' } }] };
    const r = parseResponse('openai', { choices: [{ message }] }, 'gemini');
    expect(r.toolCalls[0].id).toMatch(/^call_/);
    expect(r.native.message.tool_calls[0].id).toBe(r.toolCalls[0].id);
  });
});

describe('parseRateLimitHeaders', () => {
  it('reads Anthropic rate-limit headers', () => {
    const h = new Headers({
      'anthropic-ratelimit-requests-limit': '50',
      'anthropic-ratelimit-requests-remaining': '49',
      'anthropic-ratelimit-tokens-limit': '40000',
      'anthropic-ratelimit-tokens-remaining': '39000',
      'anthropic-ratelimit-tokens-reset': '2026-11-30T10:00:00Z',
    });
    expect(parseRateLimitHeaders(h)).toEqual({
      requestsLimit: 50,
      requestsRemaining: 49,
      tokensLimit: 40000,
      tokensRemaining: 39000,
      reset: '2026-11-30T10:00:00Z',
    });
  });

  it('reads OpenAI-style x-ratelimit headers', () => {
    const h = new Headers({ 'x-ratelimit-limit-requests': '1000', 'x-ratelimit-remaining-requests': '999', 'x-ratelimit-reset-requests': '6s' });
    expect(parseRateLimitHeaders(h)).toMatchObject({ requestsLimit: 1000, requestsRemaining: 999, reset: '6s' });
  });

  it('returns null when no headers are present', () => {
    expect(parseRateLimitHeaders(new Headers({}))).toBeNull();
  });
});

describe('describeApiError', () => {
  it('flags quota exhaustion with a retry delay (Gemini 429 style)', () => {
    const body = JSON.stringify([{ error: { code: 429, message: 'You exceeded your current quota. Please retry in 4.01s.', status: 'RESOURCE_EXHAUSTED' } }]);
    const e = describeApiError(429, body, new Headers({}));
    expect(e.quotaExhausted).toBe(true);
    expect(e.retryAfterSec).toBe(5);
    expect(e.message).toMatch(/quota/i);
  });

  it('uses retry-after header and object error bodies', () => {
    const e = describeApiError(429, JSON.stringify({ error: { message: 'rate limited' } }), new Headers({ 'retry-after': '12' }));
    expect(e.retryAfterSec).toBe(12);
    expect(e.message).toContain('rate limited');
  });

  it('flags retired or inaccessible models (Groq and Gemini wording)', () => {
    const groq = describeApiError(400, JSON.stringify({ error: { message: 'The model `llama-3.3-70b-versatile` has been decommissioned and is no longer supported.', code: 'model_decommissioned' } }), new Headers());
    expect(groq.modelUnavailable).toBe(true);
    expect(groq.quotaExhausted).toBe(false);
    const gem = describeApiError(404, JSON.stringify([{ error: { code: 404, message: 'models/gemini-2.5-flash is not found for API version v1beta, or is not supported for generateContent.' } }]), new Headers());
    expect(gem.modelUnavailable).toBe(true);
    const access = describeApiError(403, JSON.stringify({ error: { message: 'You do not have access to the model gpt-5.' } }), new Headers());
    expect(access.modelUnavailable).toBe(true);
    expect(describeApiError(500, 'oops', new Headers()).modelUnavailable).toBe(false);
  });

  it('explains auth failures', () => {
    expect(describeApiError(401, 'nope', new Headers()).message).toMatch(/API key/i);
  });
});
