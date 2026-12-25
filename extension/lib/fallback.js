// Automatic provider fallback: when the current provider is rate-limited, out of quota, retired the
// model, rejects the key or is down, continue the same request on the next provider that has a key.
import { LlmApiError } from './llmClient.js';
import { PROVIDERS } from './providers.js';

/** @param {unknown} e */
function shouldSwitch(e) {
  if (e instanceof LlmApiError) return e.quotaExhausted || e.modelUnavailable || e.status === 401 || e.status === 403 || e.status === 408 || e.status >= 500;
  // Network failures (fetch TypeError) also justify trying elsewhere; a user stop does not.
  return e instanceof TypeError;
}

/**
 * @param {{chain: {providerId:string, model:string}[], makeClient: (cfg:any) => {complete:(o:any)=>Promise<any>},
 *          onSwitch?: (from:any, to:any, error:any) => void}} o
 */
export function createFallbackLlm({ chain, makeClient, onSwitch = () => {} }) {
  if (!chain.length) throw new Error('No provider is set up. Add an API key in Settings.');
  let index = 0;
  const clients = new Map();
  const client = (i) => {
    if (!clients.has(i)) clients.set(i, makeClient(chain[i]));
    return clients.get(i);
  };
  const label = (cfg) => ({ providerId: cfg.providerId, model: cfg.model });

  return {
    current: () => label(chain[index]),
    async complete(opts) {
      for (;;) {
        try {
          const res = await client(index).complete(opts);
          return { ...res, ...label(chain[index]) };
        } catch (e) {
          if (!shouldSwitch(e) || index + 1 >= chain.length) throw e;
          onSwitch(label(chain[index]), label(chain[index + 1]), e);
          index += 1;
        }
      }
    },
  };
}

/**
 * Selected provider first, then (if enabled) every other provider with a key, in catalog order.
 * @param {{providerId:string, providers:Record<string, any>}} settings
 * @param {boolean} autoSwitch
 */
export function buildFallbackChain(settings, autoSwitch) {
  const cfgFor = (id) => {
    const p = PROVIDERS[id];
    const c = settings.providers[id] || {};
    return { providerId: id, apiKey: c.apiKey || '', model: c.model || p.defaultModel, baseUrl: c.baseUrl || '' };
  };
  const chain = [cfgFor(settings.providerId)];
  if (!autoSwitch) return chain;
  for (const id of Object.keys(PROVIDERS)) {
    if (id === settings.providerId || id === 'perplexity') continue; // Perplexity can't edit sheets
    const c = settings.providers[id];
    if (c?.apiKey && (id !== 'custom' || c.baseUrl)) chain.push(cfgFor(id));
  }
  return chain;
}
