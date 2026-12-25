import { describe, it, expect } from 'vitest';
import { createStore, DEFAULT_SETTINGS, upsertConversation, conversationTitle } from '../../extension/lib/store.js';

function fakeArea() {
  const data = {};
  return {
    data,
    get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
    set: async (obj) => Object.assign(data, structuredClone(obj)),
  };
}

describe('store', () => {
  it('returns defaults merged with saved settings and per-provider keys', async () => {
    const area = fakeArea();
    const store = createStore(area);
    expect((await store.getSettings()).providerId).toBe(DEFAULT_SETTINGS.providerId);
    await store.saveSettings({ providerId: 'gemini', providers: { gemini: { apiKey: 'k', model: 'gemini-2.5-flash' } } });
    const s = await store.getSettings();
    expect(s.providerId).toBe('gemini');
    expect(s.providers.gemini.apiKey).toBe('k');
    expect(s.permissionMode).toBe('ask');
  });

  it('persists usage state', async () => {
    const store = createStore(fakeArea());
    expect((await store.getUsage()).days).toEqual({});
    await store.saveUsage({ days: { x: 1 }, rateLimits: {}, quotaErrors: {} });
    expect((await store.getUsage()).days).toEqual({ x: 1 });
  });
});

describe('conversations', () => {
  it('upserts by id, newest first, capped', () => {
    let list = [];
    for (let i = 0; i < 35; i++) list = upsertConversation(list, { id: String(i), title: `c${i}`, updatedAt: i, history: [] }, 30);
    expect(list).toHaveLength(30);
    expect(list[0].id).toBe('34');
    list = upsertConversation(list, { id: '10', title: 'again', updatedAt: 99, history: [] }, 30);
    expect(list[0]).toMatchObject({ id: '10', title: 'again' });
    expect(list.filter((c) => c.id === '10')).toHaveLength(1);
  });

  it('titles a conversation from the first user message without the context line', () => {
    const h = [{ role: 'user', content: 'Highlight duplicates in column B please and thank you so much\n\n[Context: x]' }];
    expect(conversationTitle(h)).toBe('Highlight duplicates in column B please and…');
    expect(conversationTitle([])).toBe('New chat');
  });
});
