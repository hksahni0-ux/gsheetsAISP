// End-to-end through the real modules: agent loop + LLM client + tool executor + Sheets client.
// Only the network is faked: an LLM that replays a scripted conversation, and an in-memory Sheets API.
import { describe, it, expect } from 'vitest';
import { runAgentTurn } from '../../extension/lib/agent.js';
import { createLlmClient } from '../../extension/lib/llmClient.js';
import { createSheetsClient } from '../../extension/lib/sheetsClient.js';
import { createToolExecutor, TOOL_DEFS, isMutating } from '../../extension/lib/tools.js';
import { parseA1, indexToCol } from '../../extension/lib/a1.js';
import { SYSTEM_PROMPT } from '../../extension/lib/prompt.js';

function fakeSheetsBackend() {
  const sheets = { Sales: [['Region', 'Amount'], ['North', '100'], ['South', '250']] };
  const batches = [];
  const resolve = (range) => {
    const r = decodeURIComponent(range);
    if (!r.includes('!')) return { sheet: r.replace(/^'|'$/g, ''), rect: null };
    const p = parseA1(r);
    return { sheet: p.sheet, rect: p };
  };
  const read = ({ sheet, rect }) => {
    const g = sheets[sheet] || [];
    if (!rect) return g;
    const out = [];
    for (let r = rect.startRow; r <= rect.endRow; r++) out.push((g[r] || []).slice(rect.startCol, rect.endCol + 1));
    while (out.length && out.at(-1).every((v) => v === '' || v == null)) out.pop();
    return out;
  };
  const write = ({ sheet, rect }, values) => {
    const g = (sheets[sheet] ||= []);
    values.forEach((row, i) =>
      row.forEach((v, j) => {
        const r = rect.startRow + i;
        g[r] ||= [];
        g[r][rect.startCol + j] = typeof v === 'string' && v.startsWith('=SUM') ? '350' : String(v);
      }),
    );
  };
  const respond = (body) => new Response(JSON.stringify(body), { status: 200 });

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const path = u.pathname.replace('/v4/spreadsheets/', '');
    if (path.endsWith(':batchUpdate')) {
      batches.push(JSON.parse(init.body).requests);
      return respond({ replies: [{}] });
    }
    const m = path.match(/^SID\/values\/([^:]+)(?::(append|clear))?$/);
    if (!m) return respond({ properties: { title: 'Q4 Report' }, sheets: [{ properties: { sheetId: 0, title: 'Sales', index: 0, gridProperties: { rowCount: 100, columnCount: 10 } } }] });
    const target = resolve(m[1]);
    if (m[2] === 'append') {
      const values = JSON.parse(init.body).values;
      const g = sheets[target.sheet];
      const start = g.length;
      values.forEach((row) => g.push(row.map(String)));
      const range = `${target.sheet}!A${start + 1}:${indexToCol(values[0].length - 1)}${start + values.length}`;
      return respond({ updates: { updatedRange: range, updatedRows: values.length } });
    }
    if (m[2] === 'clear') {
      const { rect } = target;
      write(target, Array.from({ length: rect.endRow - rect.startRow + 1 }, () => Array(rect.endCol - rect.startCol + 1).fill('')));
      return respond({});
    }
    if (init.method === 'PUT') {
      write(target, JSON.parse(init.body).values);
      return respond({ updatedRange: decodeURIComponent(m[1]) });
    }
    return respond({ values: read(target) });
  }
  return { fetch, sheets, batches };
}

function scriptedAnthropic(steps) {
  const requests = [];
  let i = 0;
  const fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const step = steps[i++];
    const content = [];
    if (step.text) content.push({ type: 'text', text: step.text });
    for (const c of step.calls || []) content.push({ type: 'tool_use', ...c });
    return new Response(JSON.stringify({ content, stop_reason: step.calls ? 'tool_use' : 'end_turn', usage: { input_tokens: 1000, output_tokens: 50 } }), {
      status: 200,
      headers: { 'anthropic-ratelimit-requests-remaining': '42' },
    });
  };
  return { fetch, requests };
}

function setup(llmFetch, providerId = 'anthropic') {
  const backend = fakeSheetsBackend();
  const sheets = createSheetsClient({ getToken: async () => 'TOKEN', fetch: backend.fetch });
  const executor = createToolExecutor({ sheets, getContext: async () => ({ spreadsheetId: 'SID', activeGid: 0, selection: 'A1:B3' }) });
  const llm = createLlmClient({ providerId, apiKey: 'test-key', model: providerId === 'anthropic' ? 'claude-opus-5-5' : 'gemini-2.5-flash', fetch: llmFetch });
  return { backend, executor, llm };
}

describe('agent + Sheets integration', () => {
  it('reads data, writes a total formula and formats the header (Anthropic wire format)', async () => {
    const ai = scriptedAnthropic([
      { calls: [{ id: 'c1', name: 'read_range', input: { range: 'Sales!A1:B10' } }] },
      {
        calls: [
          { id: 'c2', name: 'write_range', input: { range: 'Sales!A4', values: [['Total', '=SUM(B2:B3)']] } },
          { id: 'c3', name: 'batch_update', input: { description: 'Bold header', requests: [{ repeatCell: { range: { sheetId: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } }] } },
        ],
      },
      { text: 'Added a total of 350 in row 4 and bolded the header.' },
    ]);
    const { backend, executor, llm } = setup(ai.fetch);
    const undos = [];
    const res = await runAgentTurn({
      llm,
      executor,
      history: [],
      userText: 'Add a total row and bold the header',
      system: SYSTEM_PROMPT,
      tools: TOOL_DEFS,
      isMutating,
      permissionMode: 'auto',
      onEvent: (e) => e.type === 'tool_end' && e.result.undo && undos.push(e.result.undo),
    });

    expect(res.stoppedReason).toBe('done');
    expect(backend.sheets.Sales[3]).toEqual(['Total', '350']);
    expect(backend.batches).toHaveLength(1);
    expect(res.history.at(-1).text).toMatch(/350/);

    // The model saw the real tool results on the next request.
    const secondReq = ai.requests[1];
    const toolResult = secondReq.messages.at(-1).content[0];
    expect(toolResult.type).toBe('tool_result');
    expect(JSON.parse(toolResult.content).values).toEqual([['Region', 'Amount'], ['North', '100'], ['South', '250']]);
    expect(secondReq.tools.map((t) => t.name)).toContain('batch_update');

    // Undo restores the overwritten cells.
    expect(undos).toHaveLength(1);
    await undos[0].run();
    expect(backend.sheets.Sales[3]).toEqual(['', '']);
  });

  it('works through the OpenAI-compatible format (Gemini) and appends rows', async () => {
    let call = 0;
    const requests = [];
    const geminiFetch = async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      call++;
      const message =
        call === 1
          ? { role: 'assistant', content: null, tool_calls: [{ id: 'g1', type: 'function', function: { name: 'append_rows', arguments: JSON.stringify({ sheet: 'Sales', values: [['East', 75]] }) } }] }
          : { role: 'assistant', content: 'Appended East.' };
      return new Response(JSON.stringify({ choices: [{ message, finish_reason: call === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 500, completion_tokens: 20 } }), { status: 200 });
    };
    const { backend, executor, llm } = setup(geminiFetch, 'gemini');
    const res = await runAgentTurn({ llm, executor, history: [], userText: 'Add East 75', system: SYSTEM_PROMPT, tools: TOOL_DEFS, isMutating, permissionMode: 'auto' });

    expect(requests[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(backend.sheets.Sales.at(-1)).toEqual(['East', '75']);
    expect(requests[1].body.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'g1' });
    expect(res.usage).toMatchObject({ requests: 2, inputTokens: 1000, outputTokens: 40 });
  });

  it('asks for permission and leaves the sheet untouched when declined', async () => {
    const ai = scriptedAnthropic([
      { calls: [{ id: 'c1', name: 'clear_range', input: { range: 'Sales!A1:B3' } }] },
      { text: 'Okay, I left it alone.' },
    ]);
    const { backend, executor, llm } = setup(ai.fetch);
    await runAgentTurn({ llm, executor, history: [], userText: 'clear it', system: SYSTEM_PROMPT, tools: TOOL_DEFS, isMutating, permissionMode: 'ask', confirm: async () => false });
    expect(backend.sheets.Sales[1]).toEqual(['North', '100']);
  });
});
