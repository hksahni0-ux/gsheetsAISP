// Persistence over chrome.storage.local (injected so it can be tested). API keys stay on this device:
// chrome.storage.local is not synced to your Google account.
import { emptyUsageState } from './usage.js';

export const DEFAULT_SETTINGS = {
  providerId: 'anthropic',
  /** Per-provider: { apiKey, model, baseUrl, contextWindow, requestsPerDay, tokensPerDay } */
  providers: {},
  permissionMode: 'ask',
  autoSwitch: true,
  autoCompact: true,
  voiceLang: 'en-US',
  voiceAutoSend: true,
  readAloud: false,
  shortcuts:
    'clean: Clean up the selected range: trim spaces, fix capitalization, and make date and number formats consistent.\n' +
    'dupes: Highlight duplicate values in the selected range with a light red background.\n' +
    'summary: Summarize what this sheet contains and point out anything unusual in the data.\n' +
    'chart: Create the most suitable chart for the selected data next to it.',
};

/** @param {{get:(k:any)=>Promise<any>, set:(o:any)=>Promise<any>}} area */
export function createStore(area) {
  return {
    async getSettings() {
      const { settings } = await area.get('settings');
      return { ...DEFAULT_SETTINGS, ...(settings || {}), providers: { ...(settings?.providers || {}) } };
    },
    saveSettings: (settings) => area.set({ settings }),
    async getUsage() {
      const { usage } = await area.get('usage');
      return usage || emptyUsageState();
    },
    saveUsage: (usage) => area.set({ usage }),
    async getConversations() {
      const { conversations } = await area.get('conversations');
      return conversations || [];
    },
    saveConversations: (conversations) => area.set({ conversations }),
    async getActiveConvo() {
      const { activeConvo } = await area.get('activeConvo');
      return activeConvo || null;
    },
    saveActiveConvo: (activeConvo) => area.set({ activeConvo }),
  };
}

export function upsertConversation(list, convo, max = 30) {
  return [convo, ...list.filter((c) => c.id !== convo.id)].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, max);
}

export function conversationTitle(history) {
  const first = history.find((m) => m.role === 'user' && !m.content.startsWith('[Summary'));
  if (!first) return 'New chat';
  const text = first.content.split('\n\n[Context:')[0].trim().replace(/\s+/g, ' ');
  if (text.length <= 45) return text;
  return `${text.slice(0, 45).replace(/\s+\S*$/, '')}…`;
}
