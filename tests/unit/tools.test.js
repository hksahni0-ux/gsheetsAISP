import { describe, it, expect, vi } from 'vitest';
import { TOOL_DEFS, isMutating, createToolExecutor, describeToolCall, toolDefsFor } from '../../extension/lib/tools.js';

function fakeSheets(overrides = {}) {
  return {
    getMeta: vi.fn(async () => ({
      properties: { title: 'Budget' },
      sheets: [
        { properties: { sheetId: 0, title: 'Sheet1', index: 0, gridProperties: { rowCount: 1000, columnCount: 26, frozenRowCount: 1 } } },
        { properties: { sheetId: 77, title: 'Q1 Data', index: 1, gridProperties: { rowCount: 50, columnCount: 5 } } },
      ],
      namedRanges: [],
    })),
    getValues: vi.fn(async () => [['old', '=A1'], ['x']]),
    updateValues: vi.fn(async (_id, range) => ({ updatedRange: range, updatedCells: 4 })),
    appendValues: vi.fn(async () => ({ updates: { updatedRange: 'Sheet1!A10:B11', updatedRows: 2 } })),
    clearValues: vi.fn(async (_id, range) => ({ clearedRange: range })),
    batchUpdate: vi.fn(async () => ({ replies: [{}] })),
    ...overrides,
  };
}

const ctx = async () => ({ spreadsheetId: 'SID', activeGid: 77, selection: 'B2:C3' });

describe('tool definitions', () => {
  it('has unique names and object schemas', () => {
    const names = TOOL_DEFS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOL_DEFS) expect(t.parameters.type).toBe('object');
  });

  it('marks write tools as mutating', () => {
    expect(isMutating('write_range')).toBe(true);
    expect(isMutating('batch_update')).toBe(true);
    expect(isMutating('read_range')).toBe(false);
  });

  it('describes calls for the UI', () => {
    expect(describeToolCall({ name: 'write_range', input: { range: 'A1', values: [[1, 2], [3, 4]] } })).toBe('Write 4 cells to A1');
    expect(describeToolCall({ name: 'batch_update', input: { description: 'Bold header', requests: [{}] } })).toBe('Bold header');
  });
});

describe('executor', () => {
  it('get_spreadsheet_info reports sheets, active sheet and selection', async () => {
    const ex = createToolExecutor({ sheets: fakeSheets(), getContext: ctx });
    const r = await ex.execute('get_spreadsheet_info', {});
    const data = JSON.parse(r.content);
    expect(data.title).toBe('Budget');
    expect(data.activeSheet).toBe('Q1 Data');
    expect(data.selection).toBe("'Q1 Data'!B2:C3");
    expect(data.sheets[1]).toMatchObject({ title: 'Q1 Data', sheetId: 77, rows: 50, columns: 5 });
    expect(r.isError).toBe(false);
  });

  it('read_range truncates large results', async () => {
    const big = Array.from({ length: 1000 }, () => Array.from({ length: 10 }, () => 'v'));
    const sheets = fakeSheets({ getValues: vi.fn(async () => big) });
    const r = await createToolExecutor({ sheets, getContext: ctx }).execute('read_range', { range: 'Sheet1!A:J' });
    const data = JSON.parse(r.content);
    expect(data.values.length).toBe(500);
    expect(data.truncated).toBe(true);
    expect(data.totalRows).toBe(1000);
  });

  it('read_range passes FORMULA render option when asked', async () => {
    const sheets = fakeSheets();
    await createToolExecutor({ sheets, getContext: ctx }).execute('read_range', { range: 'A1:B2', formulas: true });
    expect(sheets.getValues).toHaveBeenCalledWith('SID', "'Q1 Data'!A1:B2", 'FORMULA');
  });

  it('write_range snapshots the target area and undo restores it', async () => {
    const sheets = fakeSheets();
    const ex = createToolExecutor({ sheets, getContext: ctx });
    const r = await ex.execute('write_range', { range: 'Sheet1!A1', values: [['a', 'b'], ['c', 'd']] });
    expect(sheets.getValues).toHaveBeenCalledWith('SID', 'Sheet1!A1:B2', 'FORMULA');
    expect(sheets.updateValues).toHaveBeenCalledWith('SID', 'Sheet1!A1:B2', [['a', 'b'], ['c', 'd']]);
    expect(r.undo.label).toMatch(/Sheet1!A1:B2/);
    await r.undo.run();
    expect(sheets.updateValues).toHaveBeenLastCalledWith('SID', 'Sheet1!A1:B2', [['old', '=A1'], ['x', '']]);
  });

  it('write_range without a sheet name targets the active sheet', async () => {
    const sheets = fakeSheets();
    await createToolExecutor({ sheets, getContext: ctx }).execute('write_range', { range: 'C3', values: [[1]] });
    expect(sheets.updateValues).toHaveBeenCalledWith('SID', "'Q1 Data'!C3:C3", [[1]]);
  });

  it('append_rows undo clears the appended range', async () => {
    const sheets = fakeSheets();
    const r = await createToolExecutor({ sheets, getContext: ctx }).execute('append_rows', { sheet: 'Sheet1', values: [[1], [2]] });
    expect(sheets.appendValues).toHaveBeenCalledWith('SID', 'Sheet1', [[1], [2]]);
    await r.undo.run();
    expect(sheets.clearValues).toHaveBeenCalledWith('SID', 'Sheet1!A10:B11');
  });

  it('clear_range can be undone', async () => {
    const sheets = fakeSheets();
    const r = await createToolExecutor({ sheets, getContext: ctx }).execute('clear_range', { range: 'Sheet1!A1:B2' });
    expect(sheets.clearValues).toHaveBeenCalledWith('SID', 'Sheet1!A1:B2');
    await r.undo.run();
    expect(sheets.updateValues).toHaveBeenCalledWith('SID', 'Sheet1!A1:B2', [['old', '=A1'], ['x', '']]);
  });

  it('batch_update forwards requests and has no undo', async () => {
    const sheets = fakeSheets();
    const req = [{ repeatCell: { range: { sheetId: 0 }, cell: {}, fields: 'userEnteredFormat' } }];
    const r = await createToolExecutor({ sheets, getContext: ctx }).execute('batch_update', { requests: req, description: 'fmt' });
    expect(sheets.batchUpdate).toHaveBeenCalledWith('SID', req);
    expect(r.undo).toBeUndefined();
  });

  it('find_in_sheet returns A1 locations of matches', async () => {
    const sheets = fakeSheets({ getValues: vi.fn(async () => [['Name', 'City'], ['Ann', 'Paris'], ['Bob', 'paris']]) });
    const r = await createToolExecutor({ sheets, getContext: ctx }).execute('find_in_sheet', { query: 'paris', sheet: 'Sheet1' });
    expect(JSON.parse(r.content).matches).toEqual([
      { cell: 'Sheet1!B2', value: 'Paris' },
      { cell: 'Sheet1!B3', value: 'paris' },
    ]);
  });

  it('returns errors as tool results instead of throwing', async () => {
    const sheets = fakeSheets({ getValues: vi.fn(async () => { throw new Error('Unable to parse range'); }) });
    const r = await createToolExecutor({ sheets, getContext: ctx }).execute('read_range', { range: 'bad!!' });
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content).error).toContain('Unable to parse range');
  });

  it('rejects unknown tools and missing spreadsheet context', async () => {
    const ex = createToolExecutor({ sheets: fakeSheets(), getContext: ctx });
    expect((await ex.execute('nope', {})).isError).toBe(true);
    const noCtx = createToolExecutor({ sheets: fakeSheets(), getContext: async () => ({ spreadsheetId: null }) });
    expect(JSON.parse((await noCtx.execute('read_range', { range: 'A1' })).content).error).toMatch(/Google Sheet/);
  });
});

describe('high-level tools', () => {
  const run = async (name, input, overrides = {}, deps = {}) => {
    const sheets = fakeSheets(overrides);
    const r = await createToolExecutor({ sheets, getContext: ctx, ...deps }).execute(name, input);
    return { sheets, r, data: JSON.parse(r.content) };
  };

  it('format_cells builds the request on the active sheet when no sheet is named', async () => {
    const { sheets, r } = await run('format_cells', { range: 'A1:C1', bold: true, background_color: '#efefef' });
    expect(r.isError).toBe(false);
    const [req] = sheets.batchUpdate.mock.calls[0][1];
    expect(req.repeatCell.range).toEqual({ sheetId: 77, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 3 });
  });

  it('add_chart anchors the chart on another sheet', async () => {
    const { sheets } = await run('add_chart', { data_range: 'Sheet1!A1:B5', type: 'column', title: 'T', anchor_cell: "'Q1 Data'!E2" });
    const chart = sheets.batchUpdate.mock.calls[0][1][0].addChart.chart;
    expect(chart.position.overlayPosition.anchorCell).toEqual({ sheetId: 77, rowIndex: 1, columnIndex: 4 });
    expect(chart.spec.basicChart.domains[0].domain.sourceRange.sources[0].sheetId).toBe(0);
  });

  it('add_sheet returns the new sheetId', async () => {
    const { data } = await run('add_sheet', { title: 'Dashboard' }, { batchUpdate: vi.fn(async () => ({ replies: [{ addSheet: { properties: { sheetId: 123, title: 'Dashboard' } } }] })) });
    expect(data).toMatchObject({ sheetId: 123, title: 'Dashboard' });
  });

  it('add_conditional_format highlights duplicates', async () => {
    const { sheets } = await run('add_conditional_format', { range: 'Sheet1!B2:B50', rule: 'duplicate' });
    const cond = sheets.batchUpdate.mock.calls[0][1][0].addConditionalFormatRule.rule.booleanRule.condition;
    expect(cond.values[0].userEnteredValue).toBe('=COUNTIF($B$2:$B$50,B2)>1');
  });

  it('reports unknown sheet names clearly', async () => {
    const { r, data } = await run('freeze', { sheet: 'Nope', rows: 1 });
    expect(r.isError).toBe(true);
    expect(data.error).toMatch(/No sheet named "Nope".*Sheet1, Q1 Data/);
  });

  it('go_to_range navigates when the platform supports it', async () => {
    const navigate = vi.fn(async () => true);
    await run('go_to_range', { range: 'Sheet1!B2' }, {}, { navigate });
    expect(navigate).toHaveBeenCalledWith('Sheet1', 'B2');
    expect(toolDefsFor({ canNavigate: false }).map((t) => t.name)).not.toContain('go_to_range');
    expect(toolDefsFor({ canNavigate: true }).map((t) => t.name)).toContain('go_to_range');
  });

  it('reads another spreadsheet by URL', async () => {
    const { sheets } = await run('read_range', { range: 'A1:B2', spreadsheet: 'https://docs.google.com/spreadsheets/d/OTHER123/edit#gid=0' });
    expect(sheets.getMeta).toHaveBeenCalledWith('OTHER123');
    expect(sheets.getValues).toHaveBeenCalledWith('OTHER123', 'Sheet1!A1:B2', 'FORMATTED_VALUE');
  });

  it('find_spreadsheets searches Drive by name', async () => {
    const searchSpreadsheets = vi.fn(async () => [{ id: 'X1', name: 'Budget 2026', modifiedTime: '2026-11-01' }]);
    const { data } = await run('find_spreadsheets', { query: 'budget' }, { searchSpreadsheets });
    expect(searchSpreadsheets).toHaveBeenCalledWith('budget');
    expect(data.spreadsheets[0]).toEqual({ id: 'X1', name: 'Budget 2026', modified: '2026-11-01', url: 'https://docs.google.com/spreadsheets/d/X1/edit' });
  });

  it('marks the new change tools as mutating and lookups as read-only', () => {
    for (const n of ['format_cells', 'add_chart', 'add_sheet', 'delete_sheet', 'sort_range', 'set_dropdown']) expect(isMutating(n)).toBe(true);
    for (const n of ['go_to_range', 'find_spreadsheets']) expect(isMutating(n)).toBe(false);
  });
});

describe('run_script', () => {
  it('sends the code to the platform and returns its result', async () => {
    const runScript = vi.fn(async () => ({ ok: true, result: { rows: 3 }, logs: ['hi'] }));
    const r = await createToolExecutor({ sheets: fakeSheets(), getContext: ctx, runScript }).execute('run_script', { description: 'Count rows', code: 'return 3' });
    expect(runScript).toHaveBeenCalledWith('return 3');
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.content)).toEqual({ ok: true, result: { rows: 3 }, logs: ['hi'] });
  });

  it('returns script errors as tool errors', async () => {
    const runScript = vi.fn(async () => ({ ok: false, error: 'TypeError: x is undefined', logs: [] }));
    const r = await createToolExecutor({ sheets: fakeSheets(), getContext: ctx, runScript }).execute('run_script', { description: 'd', code: 'x.y' });
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content).error).toContain('x is undefined');
  });

  it('replaces the per-feature tools when scripts are available', () => {
    const names = toolDefsFor({ canNavigate: true, canRunScript: true }).map((t) => t.name);
    expect(names).toContain('run_script');
    for (const n of ['batch_update', 'format_cells', 'add_chart', 'sort_range']) expect(names).not.toContain(n);
    for (const n of ['read_range', 'write_range', 'get_spreadsheet_info', 'find_spreadsheets', 'go_to_range']) expect(names).toContain(n);
    expect(toolDefsFor({ canRunScript: false }).map((t) => t.name)).not.toContain('run_script');
    expect(isMutating('run_script')).toBe(true);
    expect(describeToolCall({ name: 'run_script', input: { description: 'Build the dashboard' } })).toBe('Build the dashboard');
  });
});
