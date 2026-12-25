import { describe, it, expect } from 'vitest';
import { dayKey, recordUsage, recordQuotaError, summarizeUsage, emptyUsageState } from '../../extension/lib/usage.js';

const at = new Date(2026, 10, 30, 9, 0, 0);

describe('dayKey', () => {
  it('formats local dates', () => {
    expect(dayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('recordUsage / summarizeUsage', () => {
  it('accumulates per provider per day without mutating input', () => {
    const s0 = emptyUsageState();
    const s1 = recordUsage(s0, { providerId: 'gemini', model: 'g', inputTokens: 100, outputTokens: 10, at });
    const s2 = recordUsage(s1, { providerId: 'gemini', model: 'g', inputTokens: 50, outputTokens: 5, at });
    expect(s0).toEqual(emptyUsageState());
    const sum = summarizeUsage(s2, 'gemini', at, {});
    expect(sum.today).toEqual({ requests: 2, inputTokens: 150, outputTokens: 15, totalTokens: 165 });
    expect(sum.percentRequests).toBeNull();
  });

  it('computes percentages against user-entered daily limits', () => {
    let s = emptyUsageState();
    for (let i = 0; i < 5; i++) s = recordUsage(s, { providerId: 'gemini', model: 'g', inputTokens: 100, outputTokens: 0, at });
    const sum = summarizeUsage(s, 'gemini', at, { requestsPerDay: 20, tokensPerDay: 1000 });
    expect(sum.percentRequests).toBe(25);
    expect(sum.percentTokens).toBe(50);
    expect(sum.remainingRequests).toBe(15);
  });

  it('stores the latest provider rate-limit snapshot', () => {
    const rl = { requestsLimit: 50, requestsRemaining: 10 };
    const s = recordUsage(emptyUsageState(), { providerId: 'anthropic', model: 'c', inputTokens: 1, outputTokens: 1, rateLimits: rl, at });
    expect(summarizeUsage(s, 'anthropic', at, {}).rateLimits).toMatchObject({ ...rl, at: at.toISOString() });
  });

  it('keeps only the last 31 days', () => {
    let s = emptyUsageState();
    for (let d = 0; d < 40; d++) s = recordUsage(s, { providerId: 'x', model: 'm', inputTokens: 1, outputTokens: 0, at: new Date(2026, 9, 1 + d) });
    expect(Object.keys(s.days)).toHaveLength(31);
  });

  it('sums the last 30 days', () => {
    let s = emptyUsageState();
    s = recordUsage(s, { providerId: 'x', model: 'm', inputTokens: 10, outputTokens: 0, at: new Date(2026, 10, 1) });
    s = recordUsage(s, { providerId: 'x', model: 'm', inputTokens: 5, outputTokens: 5, at });
    expect(summarizeUsage(s, 'x', at, {}).last30Days).toEqual({ requests: 2, totalTokens: 20 });
  });

  it('records quota errors', () => {
    const s = recordQuotaError(emptyUsageState(), 'gemini', 'quota exceeded', at);
    expect(summarizeUsage(s, 'gemini', at, {}).lastQuotaError).toEqual({ message: 'quota exceeded', at: at.toISOString() });
  });
});
