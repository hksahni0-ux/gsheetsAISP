import { describe, it, expect } from 'vitest';
import { estimateTokens, contextUsage, shouldAutoCompact, buildCompactionRequest, applyCompaction } from '../../extension/lib/compact.js';

const history = [
  { role: 'user', content: 'a'.repeat(400) },
  { role: 'assistant', text: 'b'.repeat(40), toolCalls: [{ id: '1', name: 'read_range', input: { range: 'A1' } }] },
  { role: 'tool', results: [{ id: '1', name: 'read_range', content: 'c'.repeat(9000), isError: false }] },
];

describe('estimateTokens', () => {
  it('approximates 4 chars per token over all text', () => {
    const t = estimateTokens(history);
    expect(t).toBeGreaterThan(2300);
    expect(t).toBeLessThan(2500);
  });
});

describe('contextUsage', () => {
  it('prefers the real input-token count from the last response', () => {
    expect(contextUsage({ lastInputTokens: 50000, history, contextWindow: 200000 })).toEqual({ used: 50000, window: 200000, ratio: 0.25 });
  });

  it('falls back to the estimate', () => {
    expect(contextUsage({ lastInputTokens: null, history: [], contextWindow: 1000 }).used).toBe(0);
  });
});

describe('shouldAutoCompact', () => {
  it('triggers at the threshold', () => {
    expect(shouldAutoCompact(0.79)).toBe(false);
    expect(shouldAutoCompact(0.8)).toBe(true);
    expect(shouldAutoCompact(0.5, 0.5)).toBe(true);
  });
});

describe('buildCompactionRequest', () => {
  it('produces a single user message with a transcript and truncates long tool results', () => {
    const req = buildCompactionRequest(history);
    expect(req.history).toHaveLength(1);
    const text = req.history[0].content;
    expect(text).toContain('USER:');
    expect(text).toContain('TOOL CALL read_range');
    expect(text).toContain('[truncated]');
    expect(text.length).toBeLessThan(5000);
    expect(req.system).toMatch(/summar/i);
  });
});

describe('applyCompaction', () => {
  it('replaces history with a summary exchange', () => {
    const h = applyCompaction('Sheet has sales data; header bolded.');
    expect(h).toHaveLength(2);
    expect(h[0].role).toBe('user');
    expect(h[0].content).toContain('Sheet has sales data');
    expect(h[1]).toMatchObject({ role: 'assistant', toolCalls: [] });
  });
});
