import { describe, it, expect, vi } from 'vitest';
import { createFallbackLlm, buildFallbackChain } from '../../extension/lib/fallback.js';
import { LlmApiError } from '../../extension/lib/llmClient.js';

const ok = (text) => async () => ({ text, toolCalls: [], usage: {} });
const fail = (props) => async () => {
  throw new LlmApiError({ status: 429, message: 'limit', retryAfterSec: null, quotaExhausted: false, ...props });
};

function setup(behaviours) {
  const chain = behaviours.map((_, i) => ({ providerId: `p${i}`, model: `m${i}` }));
  const clients = behaviours.map((b) => ({ complete: vi.fn(b) }));
  const onSwitch = vi.fn();
  const llm = createFallbackLlm({ chain, makeClient: (cfg) => clients[Number(cfg.providerId.slice(1))], onSwitch });
  return { llm, clients, onSwitch };
}

describe('createFallbackLlm', () => {
  it('uses the first provider when it works and reports which one answered', async () => {
    const { llm, clients } = setup([ok('a'), ok('b')]);
    const r = await llm.complete({});
    expect(r).toMatchObject({ text: 'a', providerId: 'p0', model: 'm0' });
    expect(clients[1].complete).not.toHaveBeenCalled();
  });

  it('switches to the next provider on quota, retired model, auth or server errors', async () => {
    for (const err of [{ quotaExhausted: true }, { status: 404, modelUnavailable: true }, { status: 401 }, { status: 503 }, { status: 408 }]) {
      const { llm, onSwitch } = setup([fail(err), ok('b')]);
      const r = await llm.complete({});
      expect(r).toMatchObject({ text: 'b', providerId: 'p1' });
      expect(onSwitch).toHaveBeenCalledWith({ providerId: 'p0', model: 'm0' }, { providerId: 'p1', model: 'm1' }, expect.any(LlmApiError));
    }
  });

  it('stays on the new provider for later calls', async () => {
    const { llm, clients } = setup([fail({ quotaExhausted: true }), ok('b')]);
    await llm.complete({});
    await llm.complete({});
    expect(clients[0].complete).toHaveBeenCalledTimes(1);
    expect(clients[1].complete).toHaveBeenCalledTimes(2);
    expect(llm.current()).toEqual({ providerId: 'p1', model: 'm1' });
  });

  it('throws the last error when every provider fails', async () => {
    const { llm } = setup([fail({ quotaExhausted: true }), fail({ status: 500, message: 'down' })]);
    await expect(llm.complete({})).rejects.toThrow('down');
  });

  it('does not switch on a bad request or a user stop', async () => {
    const bad = setup([fail({ status: 400, message: 'bad request' }), ok('b')]);
    await expect(bad.llm.complete({})).rejects.toThrow('bad request');
    const stop = setup([async () => { throw new DOMException('stopped', 'AbortError'); }, ok('b')]);
    await expect(stop.llm.complete({})).rejects.toMatchObject({ name: 'AbortError' });
    expect(stop.clients[1].complete).not.toHaveBeenCalled();
  });
});

describe('buildFallbackChain', () => {
  const settings = {
    providerId: 'gemini',
    providers: {
      gemini: { apiKey: 'g', model: 'gemini-x' },
      nvidia: { apiKey: 'n', model: 'llama' },
      openai: { apiKey: '' },
      anthropic: { apiKey: 'a' },
    },
  };

  it('starts with the selected provider, then every other provider that has a key', () => {
    expect(buildFallbackChain(settings, true).map((c) => [c.providerId, c.model])).toEqual([
      ['gemini', 'gemini-x'],
      ['anthropic', 'claude-opus-5-5'],
      ['nvidia', 'llama'],
    ]);
  });

  it('contains only the selected provider when auto-switch is off', () => {
    expect(buildFallbackChain(settings, false).map((c) => c.providerId)).toEqual(['gemini']);
  });
});
