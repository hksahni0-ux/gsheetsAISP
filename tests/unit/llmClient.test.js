import { describe, it, expect, vi } from 'vitest';
import { createLlmClient, LlmApiError } from '../../extension/lib/llmClient.js';

const json = (body, init = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('createLlmClient.complete', () => {
  it('calls the provider, parses the reply and attaches rate limits', async () => {
    const fetch = vi.fn(async () =>
      json(
        { choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } },
        { headers: { 'x-ratelimit-remaining-requests': '9', 'x-ratelimit-limit-requests': '10' } },
      ),
    );
    const llm = createLlmClient({ providerId: 'xai', apiKey: 'k', model: 'grok', fetch });
    const r = await llm.complete({ system: 'S', history: [{ role: 'user', content: 'q' }], tools: [] });
    expect(fetch.mock.calls[0][0]).toBe('https://api.x.ai/v1/chat/completions');
    expect(r.text).toBe('hi');
    expect(r.rateLimits).toMatchObject({ requestsRemaining: 9 });
  });

  it('throws LlmApiError with quota info on 429', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 429, headers: { 'retry-after': '30' } }));
    const llm = createLlmClient({ providerId: 'gemini', apiKey: 'k', model: 'g', fetch });
    const err = await llm.complete({ system: 'S', history: [{ role: 'user', content: 'q' }], tools: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmApiError);
    expect(err.status).toBe(429);
    expect(err.quotaExhausted).toBe(true);
    expect(err.retryAfterSec).toBe(30);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('retries once on overloaded / 5xx errors', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"overloaded"}}', { status: 529 }))
      .mockResolvedValueOnce(json({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }));
    const llm = createLlmClient({ providerId: 'anthropic', apiKey: 'k', model: 'claude-opus-5-5', fetch, retryDelayMs: 0 });
    const r = await llm.complete({ system: 'S', history: [{ role: 'user', content: 'q' }], tools: [] });
    expect(r.text).toBe('ok');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('model errors', () => {
  it('exposes modelUnavailable on LlmApiError', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'The model `x` has been decommissioned' } }), { status: 400 }));
    const err = await createLlmClient({ providerId: 'groq', apiKey: 'k', model: 'x', fetch }).complete({ system: 'S', history: [{ role: 'user', content: 'q' }], tools: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmApiError);
    expect(err.modelUnavailable).toBe(true);
  });
});

describe('timeouts', () => {
  it('gives up after timeoutMs with a 408 error instead of hanging', async () => {
    const fetch = vi.fn((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))));
    const err = await createLlmClient({ providerId: 'groq', apiKey: 'k', model: 'x', fetch, timeoutMs: 20 })
      .complete({ system: 'S', history: [{ role: 'user', content: 'q' }], tools: [] })
      .catch((e) => e);
    expect(err).toBeInstanceOf(LlmApiError);
    expect(err.status).toBe(408);
    expect(err.message).toMatch(/took too long/);
  });

  it('still reports a user stop as AbortError', async () => {
    const controller = new AbortController();
    const fetch = vi.fn((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))));
    const p = createLlmClient({ providerId: 'groq', apiKey: 'k', model: 'x', fetch, timeoutMs: 5000 }).complete({ system: 'S', history: [{ role: 'user', content: 'q' }], tools: [], signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('listModels', () => {
  it('lists Anthropic models', async () => {
    const fetch = vi.fn(async () => json({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-haiku-5-5' }] }));
    const ids = await createLlmClient({ providerId: 'anthropic', apiKey: 'k', model: 'x', fetch }).listModels();
    expect(fetch.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/models?limit=100');
    expect(ids).toEqual(['claude-haiku-5-5', 'claude-opus-5-5']);
  });

  it('strips the models/ prefix from Gemini ids', async () => {
    const fetch = vi.fn(async () => json({ data: [{ id: 'models/gemini-2.5-flash' }] }));
    expect(await createLlmClient({ providerId: 'gemini', apiKey: 'k', model: 'x', fetch }).listModels()).toEqual(['gemini-2.5-flash']);
  });
});

describe('getAccountUsage', () => {
  it('reads OpenRouter key usage', async () => {
    const fetch = vi.fn(async () => json({ data: { usage: 1.5, limit: 10, limit_remaining: 8.5, is_free_tier: true } }));
    const u = await createLlmClient({ providerId: 'openrouter', apiKey: 'k', model: 'x', fetch }).getAccountUsage();
    expect(fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/key');
    expect(u).toEqual({ usage: 1.5, limit: 10, limitRemaining: 8.5, isFreeTier: true });
  });

  it('returns null for providers without an account-usage endpoint', async () => {
    const fetch = vi.fn();
    expect(await createLlmClient({ providerId: 'gemini', apiKey: 'k', model: 'x', fetch }).getAccountUsage()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
