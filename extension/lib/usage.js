// Local usage tracking. Most providers don't expose "remaining free quota", so we count
// requests/tokens ourselves, keep any rate-limit headers the provider sends, and compare
// against daily limits the user enters for their plan.

const KEEP_DAYS = 31;

/** @param {Date} d */
export function dayKey(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function emptyUsageState() {
  return { days: {}, rateLimits: {}, quotaErrors: {} };
}

/**
 * @param {ReturnType<typeof emptyUsageState>} state
 * @param {{providerId:string, model:string, inputTokens:number, outputTokens:number, rateLimits?:object|null, at:Date}} e
 */
export function recordUsage(state, { providerId, model, inputTokens, outputTokens, rateLimits, at }) {
  const key = dayKey(at);
  const days = structuredClone(state.days);
  const day = (days[key] ||= {});
  const p = (day[providerId] ||= { requests: 0, inputTokens: 0, outputTokens: 0, models: {} });
  p.requests += 1;
  p.inputTokens += inputTokens || 0;
  p.outputTokens += outputTokens || 0;
  p.models[model] = (p.models[model] || 0) + 1;

  const keys = Object.keys(days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete days[k];

  const next = { ...state, days, rateLimits: { ...state.rateLimits } };
  if (rateLimits) next.rateLimits[providerId] = { ...rateLimits, at: at.toISOString() };
  return next;
}

export function recordQuotaError(state, providerId, message, at) {
  return { ...state, quotaErrors: { ...state.quotaErrors, [providerId]: { message, at: at.toISOString() } } };
}

const pct = (used, limit) => (limit ? Math.min(100, Math.round((used / limit) * 100)) : null);

/**
 * @param {ReturnType<typeof emptyUsageState>} state
 * @param {string} providerId
 * @param {Date} now
 * @param {{requestsPerDay?:number, tokensPerDay?:number}} limits
 */
export function summarizeUsage(state, providerId, now, limits = {}) {
  const t = state.days[dayKey(now)]?.[providerId];
  const today = {
    requests: t?.requests || 0,
    inputTokens: t?.inputTokens || 0,
    outputTokens: t?.outputTokens || 0,
    totalTokens: (t?.inputTokens || 0) + (t?.outputTokens || 0),
  };
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - 29);
  const cutoffKey = dayKey(cutoff);
  const last30Days = { requests: 0, totalTokens: 0 };
  for (const [k, day] of Object.entries(state.days)) {
    const p = day[providerId];
    if (!p || k < cutoffKey) continue;
    last30Days.requests += p.requests;
    last30Days.totalTokens += p.inputTokens + p.outputTokens;
  }
  return {
    today,
    last30Days,
    limits,
    percentRequests: pct(today.requests, limits.requestsPerDay),
    percentTokens: pct(today.totalTokens, limits.tokensPerDay),
    remainingRequests: limits.requestsPerDay ? Math.max(0, limits.requestsPerDay - today.requests) : null,
    remainingTokens: limits.tokensPerDay ? Math.max(0, limits.tokensPerDay - today.totalTokens) : null,
    rateLimits: state.rateLimits[providerId] || null,
    lastQuotaError: state.quotaErrors?.[providerId] || null,
  };
}
