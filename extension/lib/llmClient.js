// Provider-neutral LLM client built on providers.js. Uses raw fetch so the extension needs no bundler
// and can talk to any provider with one code path per wire format.
import { authHeaders, buildRequest, describeApiError, getProvider, parseRateLimitHeaders, parseResponse, resolveBaseUrl } from './providers.js';

export class LlmApiError extends Error {
  constructor({ status, message, retryAfterSec, quotaExhausted, modelUnavailable = false }) {
    super(message);
    this.name = 'LlmApiError';
    this.status = status;
    this.retryAfterSec = retryAfterSec;
    this.quotaExhausted = quotaExhausted;
    this.modelUnavailable = modelUnavailable;
  }
}

const RETRYABLE = new Set([500, 502, 503, 504, 529]);

/**
 * @param {{providerId:string, apiKey:string, model:string, baseUrl?:string, fetch?:typeof fetch, retryDelayMs?:number, timeoutMs?:number}} cfg
 */
export function createLlmClient({ providerId, apiKey, model, baseUrl, fetch: fetchImpl = globalThis.fetch.bind(globalThis), retryDelayMs = 1500, timeoutMs = 0 }) {
  const provider = getProvider(providerId);

  async function send(url, init, userSignal) {
    // Combine the user's Stop with an optional timeout, and tell the two apart afterwards.
    const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : null;
    const signal = timeout && userSignal ? AbortSignal.any([userSignal, timeout]) : timeout || userSignal;
    const attempt = async () => {
      try {
        return await fetchImpl(url, { ...init, signal });
      } catch (e) {
        if (timeout?.aborted && !userSignal?.aborted) {
          throw new LlmApiError({ status: 408, message: `${provider.name} took too long to respond (over ${Math.round(timeoutMs / 1000)}s).`, retryAfterSec: null, quotaExhausted: false });
        }
        throw e;
      }
    };
    let res = await attempt();
    if (RETRYABLE.has(res.status)) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
      res = await attempt();
    }
    if (!res.ok) {
      const body = await res.text();
      throw new LlmApiError({ status: res.status, ...describeApiError(res.status, body, res.headers) });
    }
    return res;
  }

  return {
    providerId,
    model,
    provider,

    /** @param {{system:string, history:any[], tools:any[], maxTokens?:number, signal?:AbortSignal}} o */
    async complete({ system, history, tools, maxTokens, signal }) {
      const { url, init } = buildRequest({ providerId, apiKey, model, baseUrl, system, history, tools, maxTokens });
      const res = await send(url, init, signal);
      const parsed = parseResponse(provider.kind, await res.json(), providerId);
      return { ...parsed, rateLimits: parseRateLimitHeaders(res.headers) };
    },

    /** @returns {Promise<string[]>} */
    async listModels() {
      const base = resolveBaseUrl({ providerId, baseUrl });
      const url = provider.kind === 'anthropic' ? `${base}/models?limit=100` : `${base}/models`;
      const res = await send(url, { method: 'GET', headers: authHeaders(providerId, apiKey) });
      const j = await res.json();
      return (j.data || j.models || []).map((m) => String(m.id || m.name).replace(/^models\//, '')).sort();
    },

    /** Account-level usage where the provider exposes it (OpenRouter). */
    async getAccountUsage() {
      if (providerId !== 'openrouter') return null;
      const res = await send('https://openrouter.ai/api/v1/key', { method: 'GET', headers: authHeaders(providerId, apiKey) });
      const d = (await res.json()).data || {};
      return { usage: d.usage ?? null, limit: d.limit ?? null, limitRemaining: d.limit_remaining ?? null, isFreeTier: !!d.is_free_tier };
    },
  };
}
