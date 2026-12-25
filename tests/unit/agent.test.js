import { describe, it, expect, vi } from 'vitest';
import { runAgentTurn, withContext } from '../../extension/lib/agent.js';

function scriptedLlm(responses) {
  let i = 0;
  return {
    providerId: 'fake',
    complete: vi.fn(async () => {
      const r = responses[i++];
      return { usage: { inputTokens: 10 * i, outputTokens: 1 }, rateLimits: null, native: null, ...r };
    }),
  };
}

function fakeExecutor() {
  return {
    execute: vi.fn(async (name) => ({ content: JSON.stringify({ ok: name }), isError: false, undo: { label: 'u', run: async () => {} } })),
  };
}

const base = { system: 'S', tools: [], isMutating: (n) => n.startsWith('write') };

describe('runAgentTurn', () => {
  it('returns directly when the model answers without tools', async () => {
    const llm = scriptedLlm([{ text: 'Hello', toolCalls: [] }]);
    const res = await runAgentTurn({ ...base, llm, executor: fakeExecutor(), history: [], userText: 'hi' });
    expect(res.history).toEqual([{ role: 'user', content: 'hi' }, { role: 'assistant', text: 'Hello', toolCalls: [], native: null }]);
    expect(res.stoppedReason).toBe('done');
  });

  it('runs tool calls, feeds results back and accumulates usage', async () => {
    const llm = scriptedLlm([
      { text: '', toolCalls: [{ id: 'a', name: 'read_range', input: {} }, { id: 'b', name: 'read_range', input: {} }] },
      { text: 'Done', toolCalls: [] },
    ]);
    const events = [];
    const ex = fakeExecutor();
    const res = await runAgentTurn({ ...base, llm, executor: ex, history: [], userText: 'go', onEvent: (e) => e.type !== 'usage' && events.push(e.type) });
    expect(ex.execute).toHaveBeenCalledTimes(2);
    expect(res.history[2]).toEqual({
      role: 'tool',
      results: [
        { id: 'a', name: 'read_range', content: '{"ok":"read_range"}', isError: false },
        { id: 'b', name: 'read_range', content: '{"ok":"read_range"}', isError: false },
      ],
    });
    expect(res.usage).toEqual({ inputTokens: 30, outputTokens: 2, requests: 2, lastInputTokens: 20 });
    expect(events).toEqual(['assistant', 'tool_start', 'tool_start', 'tool_end', 'tool_end', 'assistant', 'done']);
  });

  it('asks before mutating tools in ask mode and reports a decline to the model', async () => {
    const llm = scriptedLlm([{ text: '', toolCalls: [{ id: 'w', name: 'write_range', input: {} }] }, { text: 'ok', toolCalls: [] }]);
    const ex = fakeExecutor();
    const confirm = vi.fn(async () => false);
    const res = await runAgentTurn({ ...base, llm, executor: ex, history: [], userText: 'x', permissionMode: 'ask', confirm });
    expect(confirm).toHaveBeenCalledOnce();
    expect(ex.execute).not.toHaveBeenCalled();
    expect(res.history[2].results[0]).toMatchObject({ isError: true });
    expect(res.history[2].results[0].content).toMatch(/declined/i);
  });

  it('does not ask in auto mode', async () => {
    const llm = scriptedLlm([{ text: '', toolCalls: [{ id: 'w', name: 'write_range', input: {} }] }, { text: 'ok', toolCalls: [] }]);
    const confirm = vi.fn();
    const ex = fakeExecutor();
    await runAgentTurn({ ...base, llm, executor: ex, history: [], userText: 'x', permissionMode: 'auto', confirm });
    expect(confirm).not.toHaveBeenCalled();
    expect(ex.execute).toHaveBeenCalledOnce();
  });

  it('reports invalid tool-call JSON as an error without executing', async () => {
    const llm = scriptedLlm([{ text: '', toolCalls: [{ id: 'p', name: 'read_range', input: {}, parseError: 'bad json' }] }, { text: 'ok', toolCalls: [] }]);
    const ex = fakeExecutor();
    const res = await runAgentTurn({ ...base, llm, executor: ex, history: [], userText: 'x' });
    expect(ex.execute).not.toHaveBeenCalled();
    expect(res.history[2].results[0].isError).toBe(true);
  });

  it('stops at maxSteps', async () => {
    const loop = Array.from({ length: 5 }, (_, i) => ({ text: '', toolCalls: [{ id: String(i), name: 'read_range', input: {} }] }));
    const res = await runAgentTurn({ ...base, llm: scriptedLlm(loop), executor: fakeExecutor(), history: [], userText: 'x', maxSteps: 2 });
    expect(res.stoppedReason).toBe('max_steps');
  });

  it('stops when aborted and still answers any pending tool calls', async () => {
    const controller = new AbortController();
    const llm = scriptedLlm([{ text: '', toolCalls: [{ id: 'a', name: 'read_range', input: {} }] }]);
    const ex = { execute: vi.fn(async () => { controller.abort(); return { content: '{}', isError: false }; }) };
    const res = await runAgentTurn({ ...base, llm, executor: ex, history: [], userText: 'x', signal: controller.signal });
    expect(res.stoppedReason).toBe('aborted');
    expect(llm.complete).toHaveBeenCalledOnce();
    expect(res.history.at(-1).role).toBe('tool');
  });

  it('does not mutate the input history', async () => {
    const history = [{ role: 'user', content: 'old' }, { role: 'assistant', text: 'x', toolCalls: [] }];
    const copy = structuredClone(history);
    await runAgentTurn({ ...base, llm: scriptedLlm([{ text: 'y', toolCalls: [] }]), executor: fakeExecutor(), history, userText: 'new' });
    expect(history).toEqual(copy);
  });
});

describe('runAgentTurn speed and safety', () => {
  it('runs consecutive read-only tool calls in parallel', async () => {
    let running = 0;
    let peak = 0;
    const ex = {
      execute: vi.fn(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
        return { content: '{}', isError: false };
      }),
    };
    const llm = scriptedLlm([
      { text: '', toolCalls: [{ id: 'a', name: 'read_range', input: {} }, { id: 'b', name: 'read_range', input: {} }, { id: 'c', name: 'read_range', input: {} }] },
      { text: 'ok', toolCalls: [] },
    ]);
    const res = await runAgentTurn({ ...base, llm, executor: ex, history: [], userText: 'x' });
    expect(peak).toBe(3);
    expect(res.history[2].results.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('stops after repeated tool failures instead of looping', async () => {
    const failing = Array.from({ length: 10 }, (_, i) => ({ text: '', toolCalls: [{ id: String(i), name: 'read_range', input: {} }] }));
    const ex = { execute: vi.fn(async () => ({ content: '{"error":"bad"}', isError: true })) };
    const res = await runAgentTurn({ ...base, llm: scriptedLlm(failing), executor: ex, history: [], userText: 'x' });
    expect(res.stoppedReason).toBe('too_many_errors');
    expect(ex.execute.mock.calls.length).toBeLessThanOrEqual(6);
  });
});

describe('withContext', () => {
  it('appends the sheet context line', () => {
    expect(withContext('bold this', { spreadsheetTitle: 'Budget', activeSheet: 'Q1', selection: 'B2:C3' })).toBe(
      'bold this\n\n[Context: spreadsheet "Budget", active sheet "Q1", selected range B2:C3]',
    );
  });

  it('appends the workbook summary when given', () => {
    const t = withContext('make a dashboard', { activeSheet: 'Q1', workbook: 'Spreadsheet "B" has 1 sheets.' });
    expect(t).toBe('make a dashboard\n\n[Context: active sheet "Q1"]\n[Workbook]\nSpreadsheet "B" has 1 sheets.');
  });

  it('leaves text alone without context', () => {
    expect(withContext('hi', null)).toBe('hi');
  });
});
