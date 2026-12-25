import { describe, it, expect, vi } from 'vitest';
import { makeCaller, makeProxyFetch, makeStorageArea } from '../../apps-script/src/bridge.js';

function fakeScriptRun(handlers) {
  // Mimics google.script.run's chained API.
  const make = (ok = () => {}, fail = () => {}) =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'withSuccessHandler') return (fn) => make(fn, fail);
          if (prop === 'withFailureHandler') return (fn) => make(ok, fn);
          return (...args) => {
            Promise.resolve()
              .then(() => handlers[prop](...args))
              .then(ok, fail);
          };
        },
      },
    );
  return make();
}

describe('makeCaller', () => {
  it('turns google.script.run into promises', async () => {
    const call = makeCaller(fakeScriptRun({ add: (a, b) => a + b, boom: () => { throw new Error('nope'); } }));
    expect(await call('add', 2, 3)).toBe(5);
    await expect(call('boom')).rejects.toThrow('nope');
  });
});

describe('makeProxyFetch', () => {
  it('sends url/method/headers/body to the server and builds a Response', async () => {
    const call = vi.fn(async () => ({ status: 429, headers: { 'retry-after': '5' }, body: '{"error":{"message":"slow"}}' }));
    const fetch = makeProxyFetch(call);
    const res = await fetch('https://api.x.ai/v1/chat/completions', { method: 'POST', headers: { a: 'b' }, body: '{}' });
    expect(call).toHaveBeenCalledWith('proxyFetch', 'https://api.x.ai/v1/chat/completions', { method: 'POST', headers: { a: 'b' }, body: '{}' });
    expect(res.status).toBe(429);
    expect(res.ok).toBe(false);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(await res.json()).toEqual({ error: { message: 'slow' } });
  });

  it('handles empty-body statuses and defaults to GET', async () => {
    const call = vi.fn(async () => ({ status: 204, headers: {}, body: '' }));
    const res = await makeProxyFetch(call)('https://sheets.googleapis.com/x');
    expect(res.status).toBe(204);
    expect(call.mock.calls[0][2]).toEqual({ method: 'GET', headers: {}, body: undefined });
  });

  it('rejects with AbortError when the signal is aborted', async () => {
    const controller = new AbortController();
    const call = vi.fn(async () => {
      controller.abort();
      return { status: 200, headers: {}, body: '{}' };
    });
    await expect(makeProxyFetch(call)('https://a.b', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('makeStorageArea with preloaded values', () => {
  it('answers from the preload without calling the server, and keeps it fresh after set', async () => {
    const call = vi.fn(async () => ({}));
    const area = makeStorageArea(call, { settings: { a: 1 }, usage: { days: {} } });
    expect(await area.get('settings')).toEqual({ settings: { a: 1 } });
    expect(await area.get(['settings', 'usage'])).toEqual({ settings: { a: 1 }, usage: { days: {} } });
    expect(call).not.toHaveBeenCalled();
    await area.set({ settings: { a: 2 } });
    expect(await area.get('settings')).toEqual({ settings: { a: 2 } });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('goes to the server for keys that were not preloaded', async () => {
    const call = vi.fn(async () => ({ conversations: [] }));
    const area = makeStorageArea(call, { settings: {} });
    expect(await area.get('conversations')).toEqual({ conversations: [] });
    expect(call).toHaveBeenCalledWith('storageGet', ['conversations']);
  });
});

describe('makeStorageArea', () => {
  it('maps get/set to server storage calls', async () => {
    const call = vi.fn(async (fn) => (fn === 'storageGet' ? { settings: { a: 1 } } : null));
    const area = makeStorageArea(call);
    expect(await area.get('settings')).toEqual({ settings: { a: 1 } });
    expect(call).toHaveBeenCalledWith('storageGet', ['settings']);
    await area.set({ usage: { days: {} } });
    expect(call).toHaveBeenCalledWith('storageSet', { usage: { days: {} } });
  });
});
