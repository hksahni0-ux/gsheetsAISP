// Choosing a model from the provider's live list, so we never depend on hard-coded model names
// (providers retire them often).

const NON_CHAT = /embed|tts|whisper|transcri|audio|speech|image|imagen|veo|dall-e|guard|moderation|live|realtime|rerank|retriev|aqa|safety|parse|ocr/i;

/** @param {string} id */
export function isChatModel(id) {
  return !NON_CHAT.test(id);
}

/** Preferred models per provider, best first. Within a pattern, newer stable versions win. */
const PREFERENCES = {
  anthropic: [/opus/, /sonnet/, /haiku/],
  gemini: [/^gemini-flash-latest$/, /^gemini-[\d.]+-flash$/, /^gemini-[\d.]+-flash(?!-lite)/, /^gemini-[\d.]+-pro/, /flash/],
  openai: [/^gpt-5(\.\d+)?$/, /^gpt-5(\.\d+)?-mini$/, /^gpt-5/, /^gpt-4\.1$/, /^gpt-4o$/],
  xai: [/^grok-4(\.\d+)?$/, /^grok-4/, /^grok/],
  groq: [/gpt-oss-120b/, /llama-4-maverick/, /kimi-k2/, /qwen3/, /llama-4/, /70b/, /gpt-oss/],
  nvidia: [/nemotron-ultra/, /nemotron-super/, /llama-4-maverick/, /llama-3\.3-70b-instruct/, /70b-instruct/, /instruct/],
  openrouter: [/^openrouter\/auto$/],
  perplexity: [/^sonar-pro$/, /^sonar/],
};

const UNSTABLE = /preview|exp|beta|latest-?\d|\d{4}-\d{2}-\d{2}/i;

const versionOf = (id) => (id.match(/\d+/g) || []).map(Number);

function compareNewestFirst(a, b) {
  const ua = UNSTABLE.test(a) ? 1 : 0;
  const ub = UNSTABLE.test(b) ? 1 : 0;
  if (ua !== ub) return ua - ub;
  const va = versionOf(a);
  const vb = versionOf(b);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? -1) - (va[i] ?? -1);
    if (d) return d;
  }
  return a.localeCompare(b);
}

/**
 * Chat models in recommended order.
 * @param {string} providerId
 * @param {string[]} ids
 */
export function rankModels(providerId, ids) {
  const chat = [...new Set(ids)].filter(isChatModel);
  const out = [];
  for (const re of PREFERENCES[providerId] || []) {
    for (const id of chat.filter((m) => re.test(m) && !out.includes(m)).sort(compareNewestFirst)) out.push(id);
  }
  for (const id of chat.filter((m) => !out.includes(m)).sort(compareNewestFirst)) out.push(id);
  return out;
}

/**
 * @param {string} providerId
 * @param {string[]} ids models the key can use
 * @param {string} [current] keep this if it is still available
 * @returns {string|null}
 */
export function pickDefaultModel(providerId, ids, current) {
  if (current && ids.includes(current)) return current;
  return rankModels(providerId, ids)[0] ?? null;
}
