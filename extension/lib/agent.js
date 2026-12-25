// Agent loop: model -> tool calls -> results -> model, until the model answers in text.

/**
 * @param {{
 *   llm: {complete: (o:{system:string, history:any[], tools:any[], signal?:AbortSignal}) => Promise<any>},
 *   executor: {execute: (name:string, input:any) => Promise<{content:string, isError:boolean, undo?:any}>},
 *   history: any[], userText: string, system: string, tools: any[],
 *   isMutating: (name:string) => boolean,
 *   permissionMode?: 'ask'|'auto',
 *   confirm?: (call:any) => Promise<boolean>,
 *   onEvent?: (e:any) => void,
 *   signal?: AbortSignal,
 *   maxSteps?: number,
 * }} o
 */
export async function runAgentTurn({
  llm,
  executor,
  history,
  userText,
  system,
  tools,
  isMutating,
  permissionMode = 'ask',
  confirm = async () => true,
  onEvent = () => {},
  signal,
  maxSteps = 25,
}) {
  const h = [...history, { role: 'user', content: userText }];
  const usage = { inputTokens: 0, outputTokens: 0, requests: 0, lastInputTokens: null };
  let steps = 0;
  let errorStreak = 0;
  const MAX_ERROR_STREAK = 6;

  const finish = (stoppedReason) => {
    onEvent({ type: 'done', stoppedReason });
    return { history: h, usage, stoppedReason };
  };

  while (true) {
    if (signal?.aborted) return finish('aborted');
    const res = await llm.complete({ system, history: h, tools, signal });
    usage.requests += 1;
    usage.inputTokens += res.usage?.inputTokens || 0;
    usage.outputTokens += res.usage?.outputTokens || 0;
    usage.lastInputTokens = res.usage?.inputTokens ?? null;
    onEvent({ type: 'usage', usage: res.usage, rateLimits: res.rateLimits, providerId: res.providerId, model: res.model });

    const toolCalls = res.toolCalls || [];
    h.push({ role: 'assistant', text: res.text || '', toolCalls, native: res.native ?? null });
    onEvent({ type: 'assistant', text: res.text || '', toolCalls });
    if (!toolCalls.length) return finish('done');

    // Read-only calls in a row run in parallel; changes run one at a time (and may need permission).
    const results = new Array(toolCalls.length);
    const runOne = async (call, i) => {
      // Every tool_use must get a tool_result, even after a stop.
      if (signal?.aborted) {
        results[i] = { id: call.id, name: call.name, content: JSON.stringify({ error: 'Stopped by the user.' }), isError: true };
        return;
      }
      onEvent({ type: 'tool_start', call });
      let r;
      if (call.parseError) {
        r = { content: JSON.stringify({ error: call.parseError }), isError: true };
      } else if (isMutating(call.name) && permissionMode === 'ask' && !(await confirm(call))) {
        r = { content: JSON.stringify({ error: 'The user declined this action. Ask what they would like instead.' }), isError: true };
      } else {
        r = await executor.execute(call.name, call.input);
      }
      results[i] = { id: call.id, name: call.name, content: r.content, isError: !!r.isError };
      onEvent({ type: 'tool_end', call, result: r });
    };
    let i = 0;
    while (i < toolCalls.length) {
      if (isMutating(toolCalls[i].name)) {
        await runOne(toolCalls[i], i);
        i++;
        continue;
      }
      const start = i;
      while (i < toolCalls.length && !isMutating(toolCalls[i].name)) i++;
      await Promise.all(toolCalls.slice(start, i).map((c, k) => runOne(c, start + k)));
    }
    for (const r of results) errorStreak = r.isError ? errorStreak + 1 : 0;
    h.push({ role: 'tool', results });

    if (signal?.aborted) return finish('aborted');
    if (errorStreak >= MAX_ERROR_STREAK) return finish('too_many_errors');
    steps += 1;
    if (steps >= maxSteps) return finish('max_steps');
  }
}

/**
 * Append a one-line description of what the user is looking at, so "this column" / "the selection" resolve.
 * @param {string} text
 * @param {{spreadsheetTitle?:string, activeSheet?:string, selection?:string|null, workbook?:string} | null} ctx
 */
export function withContext(text, ctx) {
  if (!ctx) return text;
  const parts = [];
  if (ctx.spreadsheetTitle) parts.push(`spreadsheet "${ctx.spreadsheetTitle}"`);
  if (ctx.activeSheet) parts.push(`active sheet "${ctx.activeSheet}"`);
  if (ctx.selection) parts.push(`selected range ${ctx.selection}`);
  let out = parts.length ? `${text}\n\n[Context: ${parts.join(', ')}]` : text;
  if (ctx.workbook) out += `${parts.length ? '\n' : '\n\n'}[Workbook]\n${ctx.workbook}`;
  return out;
}
