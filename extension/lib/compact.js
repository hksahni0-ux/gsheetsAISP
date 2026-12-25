// Conversation compaction: summarise the history with the model and replace it with the summary,
// so long sessions don't exhaust the context window (or a free-tier token quota).

const TOOL_RESULT_CHARS = 1500;

function messageChars(m) {
  if (m.role === 'user') return (m.content || '').length;
  if (m.role === 'tool') return m.results.reduce((n, r) => n + (r.content || '').length, 0);
  return (m.text || '').length + JSON.stringify(m.toolCalls || []).length;
}

/** Rough token estimate (~4 chars/token). */
export function estimateTokens(history) {
  return Math.ceil(history.reduce((n, m) => n + messageChars(m), 0) / 4);
}

/** @param {{lastInputTokens:number|null, history:any[], contextWindow:number}} o */
export function contextUsage({ lastInputTokens, history, contextWindow }) {
  const used = lastInputTokens ?? estimateTokens(history);
  return { used, window: contextWindow, ratio: contextWindow ? used / contextWindow : 0 };
}

export function shouldAutoCompact(ratio, threshold = 0.8) {
  return ratio >= threshold;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)} …[truncated]` : s);

function transcript(history) {
  return history
    .map((m) => {
      if (m.role === 'user') return `USER: ${m.content}`;
      if (m.role === 'tool') return m.results.map((r) => `TOOL RESULT ${r.name}${r.isError ? ' (error)' : ''}: ${clip(r.content || '', TOOL_RESULT_CHARS)}`).join('\n');
      const calls = (m.toolCalls || []).map((c) => `TOOL CALL ${c.name} ${clip(JSON.stringify(c.input), TOOL_RESULT_CHARS)}`);
      return [m.text ? `ASSISTANT: ${m.text}` : '', ...calls].filter(Boolean).join('\n');
    })
    .join('\n\n');
}

export const COMPACTION_SYSTEM =
  'You summarize conversations between a user and a Google Sheets assistant so the conversation can continue with less context. ' +
  'Keep: the user goals and preferences, spreadsheet/sheet names, important ranges, column meanings, changes already made (with ranges), ' +
  'open tasks, and any decisions. Drop raw cell dumps. Write concise bullet points.';

export function buildCompactionRequest(history) {
  return {
    system: COMPACTION_SYSTEM,
    history: [{ role: 'user', content: `Summarize this conversation:\n\n${transcript(history)}` }],
  };
}

export function applyCompaction(summary) {
  return [
    { role: 'user', content: `[Summary of our earlier conversation]\n${summary}` },
    { role: 'assistant', text: 'Got it. I have the context from our earlier conversation and will continue from here.', toolCalls: [] },
  ];
}
