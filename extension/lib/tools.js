// Tools the model can call, and their executor against the Sheets API.
import { indexToCol, padGrid, parseA1, parseRangeLoose, quoteSheetName, rangeForValues, sheetPrefix } from './a1.js';
import { parseSheetUrl } from './sheetUrl.js';
import {
  addSheetRequest,
  chartRequest,
  conditionalFormatRequest,
  dimensionRequest,
  dropdownRequest,
  formatCellsRequests,
  freezeRequest,
  mergeRequest,
  resizeColumnsRequest,
  sortRequest,
  toGridRange,
} from './sheetOps.js';

const MAX_READ_ROWS = 500;
const MAX_READ_CELLS = 6000;
const MAX_MATCHES = 100;

const spreadsheetProp = { type: 'string', description: 'Optional URL or ID of a different spreadsheet file. Omit for the open spreadsheet.' };
const rangeProp = { type: 'string', description: 'A1 range, e.g. "Sales!A1:D20". Without a sheet name the active sheet is used.' };
const sheetProp = { type: 'string', description: 'Sheet (tab) name. Omit for the active sheet.' };
const colorProp = { type: 'string', description: 'Hex color like "#d9ead3", or a simple name like "light green".' };
const grid = { type: 'array', items: { type: 'array', items: {} }, description: '2D array of rows; each row is an array of cell values. Strings starting with "=" are formulas.' };

export const TOOL_DEFS = [
  {
    name: 'get_spreadsheet_info',
    description: 'Get the spreadsheet title, every sheet (name, numeric sheetId, size, frozen rows), named ranges, the active sheet and the user selection. Call this first when you need sheet names or sheetIds.',
    parameters: { type: 'object', properties: { spreadsheet: spreadsheetProp }, additionalProperties: false },
  },
  {
    name: 'read_range',
    description: 'Read cell values from an A1 range such as "Sheet1!A1:D20" or "Sheet1" (whole sheet). Returns formatted values, or formulas when formulas=true. Large results are truncated.',
    parameters: {
      type: 'object',
      properties: { range: { type: 'string' }, formulas: { type: 'boolean', description: 'Return formulas instead of computed values.' }, spreadsheet: spreadsheetProp },
      required: ['range'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_range',
    description: 'Write values or formulas starting at the top-left cell of an A1 range (e.g. "Sheet1!B2"). Input is parsed as if typed by the user, so "=SUM(A1:A5)" becomes a formula and "5%" a number. The user can undo this.',
    parameters: { type: 'object', properties: { range: { type: 'string' }, values: grid, spreadsheet: spreadsheetProp }, required: ['range', 'values'], additionalProperties: false },
  },
  {
    name: 'append_rows',
    description: 'Append rows after the last row of data in a sheet (or a table range). The user can undo this.',
    parameters: {
      type: 'object',
      properties: { sheet: { type: 'string', description: 'Sheet name or A1 table range' }, values: grid, spreadsheet: spreadsheetProp },
      required: ['sheet', 'values'],
      additionalProperties: false,
    },
  },
  {
    name: 'clear_range',
    description: 'Clear values (not formatting) in an A1 range. The user can undo this.',
    parameters: { type: 'object', properties: { range: { type: 'string' } }, required: ['range'], additionalProperties: false },
  },
  {
    name: 'find_in_sheet',
    description: 'Find cells whose displayed value contains the query (case-insensitive unless match_case). Returns A1 locations.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, sheet: { type: 'string', description: 'Sheet name; defaults to the active sheet' }, match_case: { type: 'boolean' }, spreadsheet: spreadsheetProp },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'format_cells',
    description: 'Format a range: bold/italic, font size and color, background color, number format, alignment, wrapping, borders.',
    parameters: {
      type: 'object',
      properties: {
        range: rangeProp,
        bold: { type: 'boolean' },
        italic: { type: 'boolean' },
        underline: { type: 'boolean' },
        font_size: { type: 'number' },
        font_color: colorProp,
        background_color: colorProp,
        number_format: { type: 'string', description: 'currency, percent, number, integer, date, datetime, time, text, or a custom pattern like "#,##0.0"' },
        horizontal_align: { type: 'string', enum: ['left', 'center', 'right'] },
        vertical_align: { type: 'string', enum: ['top', 'middle', 'bottom'] },
        wrap: { type: 'boolean' },
        borders: { type: 'boolean', description: 'Add thin borders around and inside the range' },
      },
      required: ['range'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_chart',
    description: 'Create a chart. data_range must include the header row; its first column is used for labels and the other columns become series.',
    parameters: {
      type: 'object',
      properties: {
        data_range: { type: 'string', description: 'e.g. "Sales!A1:C13"' },
        type: { type: 'string', enum: ['column', 'bar', 'line', 'area', 'pie', 'scatter', 'combo'] },
        title: { type: 'string' },
        anchor_cell: { type: 'string', description: 'Top-left cell where the chart is placed, e.g. "Dashboard!E2"' },
      },
      required: ['data_range', 'type', 'anchor_cell'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_conditional_format',
    description: 'Highlight cells that match a rule, or add a color scale.',
    parameters: {
      type: 'object',
      properties: {
        range: rangeProp,
        rule: {
          type: 'string',
          enum: ['greater_than', 'greater_or_equal', 'less_than', 'less_or_equal', 'equal_to', 'between', 'text_contains', 'text_equals', 'empty', 'not_empty', 'duplicate', 'custom_formula', 'color_scale'],
        },
        value: { type: 'string', description: 'Comparison value, or the formula for custom_formula (e.g. "=$C2>100")' },
        value2: { type: 'string', description: 'Upper bound for "between"' },
        background_color: colorProp,
        font_color: colorProp,
        bold: { type: 'boolean' },
      },
      required: ['range', 'rule'],
      additionalProperties: false,
    },
  },
  {
    name: 'sort_range',
    description: 'Sort a range by one column.',
    parameters: {
      type: 'object',
      properties: { range: rangeProp, column: { type: 'string', description: 'Column letter to sort by, e.g. "C"' }, ascending: { type: 'boolean' }, has_header: { type: 'boolean', description: 'Keep the first row in place' } },
      required: ['range', 'column'],
      additionalProperties: false,
    },
  },
  {
    name: 'freeze',
    description: 'Freeze header rows and/or columns of a sheet (0 to unfreeze).',
    parameters: { type: 'object', properties: { sheet: sheetProp, rows: { type: 'integer' }, columns: { type: 'integer' } }, additionalProperties: false },
  },
  {
    name: 'insert_or_delete',
    description: 'Insert or delete rows or columns.',
    parameters: {
      type: 'object',
      properties: {
        sheet: sheetProp,
        action: { type: 'string', enum: ['insert', 'delete'] },
        dimension: { type: 'string', enum: ['rows', 'columns'] },
        start: { type: 'string', description: 'First row number (1-based) or column letter' },
        count: { type: 'integer' },
      },
      required: ['action', 'dimension', 'start'],
      additionalProperties: false,
    },
  },
  {
    name: 'resize_columns',
    description: 'Auto-fit column widths to their content, or set a width in pixels.',
    parameters: {
      type: 'object',
      properties: { sheet: sheetProp, from: { type: 'string', description: 'First column letter' }, to: { type: 'string', description: 'Last column letter' }, width: { type: 'integer', description: 'Pixels; omit to auto-fit' } },
      required: ['from'],
      additionalProperties: false,
    },
  },
  {
    name: 'merge_cells',
    description: 'Merge a range into one cell (useful for titles).',
    parameters: { type: 'object', properties: { range: rangeProp }, required: ['range'], additionalProperties: false },
  },
  {
    name: 'add_sheet',
    description: 'Add a new sheet (tab). Returns its sheetId.',
    parameters: { type: 'object', properties: { title: { type: 'string' }, rows: { type: 'integer' }, columns: { type: 'integer' } }, required: ['title'], additionalProperties: false },
  },
  {
    name: 'rename_sheet',
    description: 'Rename a sheet (tab).',
    parameters: { type: 'object', properties: { sheet: { type: 'string' }, new_title: { type: 'string' } }, required: ['sheet', 'new_title'], additionalProperties: false },
  },
  {
    name: 'delete_sheet',
    description: 'Delete a sheet (tab) and everything on it.',
    parameters: { type: 'object', properties: { sheet: { type: 'string' } }, required: ['sheet'], additionalProperties: false },
  },
  {
    name: 'set_dropdown',
    description: 'Add a dropdown list (or checkboxes) to cells.',
    parameters: {
      type: 'object',
      properties: { range: rangeProp, values: { type: 'array', items: { type: 'string' } }, checkbox: { type: 'boolean' } },
      required: ['range'],
      additionalProperties: false,
    },
  },
  {
    name: 'go_to_range',
    description: 'Show a sheet or range to the user by switching to that tab and selecting it.',
    parameters: { type: 'object', properties: { range: { type: 'string', description: 'Sheet name or A1 range, e.g. "Dashboard!A1"' } }, required: ['range'], additionalProperties: false },
  },
  {
    name: 'find_spreadsheets',
    description: "Find the user's other spreadsheet files in Google Drive by name. Returns ids and URLs you can pass as 'spreadsheet' to other tools.",
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Part of the file name' } }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'run_script',
    description:
      'Run Google Apps Script code (V8 JavaScript) inside this spreadsheet. Use it for anything beyond reading and simple value writes: ' +
      'formatting, charts, pivot tables, filters, sorting, conditional formatting, validation, protection, new sheets, dashboards, bulk edits. ' +
      'The code is the body of a function; "return" a small JSON-friendly value to see results. Available: SpreadsheetApp, Sheets (advanced service), Utilities, console.log.',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'One plain sentence telling the user what the script does' },
        code: { type: 'string', description: 'Apps Script function body' },
      },
      required: ['description', 'code'],
      additionalProperties: false,
    },
  },
  {
    name: 'batch_update',
    description:
      'Advanced: raw Google Sheets API batchUpdate requests. Use ONLY when none of the other tools can do the job. ' +
      'Covers e.g. pivot tables, protected ranges, banding. Requests must follow the Sheets API schema exactly. Also: formatting (repeatCell, updateBorders), ' +
      'number formats, conditional formatting (addConditionalFormatRule), sorting (sortRange), filters (setBasicFilter), charts (addChart), ' +
      'pivot tables (updateCells with pivotTable), adding/renaming/deleting/duplicating sheets, inserting/deleting rows and columns ' +
      '(insertDimension/deleteDimension), resizing (autoResizeDimensions), merging, freezing (updateSheetProperties), data validation, ' +
      'find/replace (findReplace), protected ranges. GridRange uses the numeric sheetId and zero-based, end-exclusive indexes. ' +
      'This cannot be undone automatically, so describe it clearly.',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'Short human-readable summary of what these requests do' },
        requests: { type: 'array', items: { type: 'object' }, description: 'Array of Sheets API Request objects' },
      },
      required: ['description', 'requests'],
      additionalProperties: false,
    },
  },
];

const MUTATING = new Set([
  'run_script', 'write_range', 'append_rows', 'clear_range', 'batch_update', 'format_cells', 'add_chart', 'add_conditional_format', 'sort_range',
  'freeze', 'insert_or_delete', 'resize_columns', 'merge_cells', 'add_sheet', 'rename_sheet', 'delete_sheet', 'set_dropdown',
]);

// With scripts, the AI does formatting, charts and structure in code, so the per-feature tools
// (and the error-prone raw batch_update) are left out.
const SCRIPT_REPLACES = new Set([
  'batch_update', 'format_cells', 'add_chart', 'add_conditional_format', 'sort_range', 'freeze', 'insert_or_delete',
  'resize_columns', 'merge_cells', 'add_sheet', 'rename_sheet', 'delete_sheet', 'set_dropdown',
]);

/**
 * Tools available on a platform: go_to_range needs a host that can move the user's selection,
 * run_script needs Apps Script.
 */
export function toolDefsFor({ canNavigate = false, canRunScript = false } = {}) {
  return TOOL_DEFS.filter((t) => {
    if (t.name === 'go_to_range') return canNavigate;
    if (t.name === 'run_script') return canRunScript;
    return !(canRunScript && SCRIPT_REPLACES.has(t.name));
  });
}

/** @param {string} name */
export function isMutating(name) {
  return MUTATING.has(name);
}

const countCells = (values) => (Array.isArray(values) ? values.reduce((n, r) => n + (Array.isArray(r) ? r.length : 0), 0) : 0);

/**
 * Short label for the UI.
 * @param {{name:string, input?:any}} call
 */
export function describeToolCall({ name, input = {} }) {
  switch (name) {
    case 'get_spreadsheet_info':
      return 'Look at the spreadsheet structure';
    case 'read_range':
      return `Read ${input.range}${input.formulas ? ' (formulas)' : ''}`;
    case 'write_range':
      return `Write ${countCells(input.values)} cells to ${input.range}`;
    case 'append_rows':
      return `Append ${input.values?.length || 0} rows to ${input.sheet}`;
    case 'clear_range':
      return `Clear ${input.range}`;
    case 'find_in_sheet':
      return `Find "${input.query}"${input.sheet ? ` in ${input.sheet}` : ''}`;
    case 'run_script':
      return input.description || 'Run a script';
    case 'format_cells':
      return `Format ${input.range}`;
    case 'add_chart':
      return `Add ${input.type || ''} chart${input.title ? ` "${input.title}"` : ''}`.replace('  ', ' ');
    case 'add_conditional_format':
      return `Highlight ${input.range} (${String(input.rule || '').replace(/_/g, ' ')})`;
    case 'sort_range':
      return `Sort ${input.range} by ${input.column}`;
    case 'freeze':
      return `Freeze ${input.rows || 0} rows, ${input.columns || 0} columns`;
    case 'insert_or_delete':
      return `${input.action === 'delete' ? 'Delete' : 'Insert'} ${input.count || 1} ${input.dimension} at ${input.start}`;
    case 'resize_columns':
      return `Resize columns ${input.from}${input.to ? `:${input.to}` : ''}`;
    case 'merge_cells':
      return `Merge ${input.range}`;
    case 'add_sheet':
      return `Add sheet "${input.title}"`;
    case 'rename_sheet':
      return `Rename "${input.sheet}" to "${input.new_title}"`;
    case 'delete_sheet':
      return `Delete sheet "${input.sheet}"`;
    case 'set_dropdown':
      return `${input.checkbox ? 'Add checkboxes to' : 'Add dropdown to'} ${input.range}`;
    case 'go_to_range':
      return `Go to ${input.range}`;
    case 'find_spreadsheets':
      return `Search Drive for "${input.query}"`;
    case 'batch_update':
      return input.description || `Apply ${input.requests?.length || 0} sheet changes`;
    default:
      return name;
  }
}

const result = (data, isError = false, undo) => ({ content: JSON.stringify(data), isError, ...(undo ? { undo } : {}) });

function spreadsheetIdFrom(input) {
  const parsed = parseSheetUrl(input);
  if (parsed) return parsed.spreadsheetId;
  if (/^[a-zA-Z0-9_-]{10,}$/.test(input)) return input;
  throw new Error(`"${input}" is not a spreadsheet URL or ID. Use find_spreadsheets to look it up.`);
}

const NO_CONTEXT_TOOLS = new Set(['find_spreadsheets']);

/**
 * @param {{sheets: ReturnType<typeof import('./sheetsClient.js').createSheetsClient>,
 *          getContext: () => Promise<{spreadsheetId:string|null, activeGid?:number|null, selection?:string|null}>,
 *          navigate?: (sheet:string, a1:string|null) => Promise<any>,
 *          runScript?: (code:string) => Promise<{ok:boolean, result?:any, error?:string, logs?:string[]}>}} deps
 */
export function createToolExecutor({ sheets, getContext, navigate, runScript }) {
  const metaCache = new Map();

  async function meta(id, fresh = false) {
    if (fresh || !metaCache.has(id)) metaCache.set(id, await sheets.getMeta(id));
    return metaCache.get(id);
  }

  /** Synchronous sheet-name -> sheetId resolver for the builders. */
  async function sheetResolver(id, gid) {
    const list = (await meta(id)).sheets?.map((x) => x.properties) || [];
    return (name) => {
      if (name == null) return (list.find((p) => p.sheetId === gid) || list[0])?.sheetId ?? 0;
      const hit = list.find((p) => p.title === name) || list.find((p) => p.title.toLowerCase() === String(name).toLowerCase());
      if (!hit) throw new Error(`No sheet named "${name}". Sheets: ${list.map((p) => p.title).join(', ')}`);
      return hit.sheetId;
    };
  }

  async function gridFor(id, ctx, a1) {
    return toGridRange(a1, await sheetResolver(id, ctx.activeGid));
  }

  async function sheetIdFor(id, ctx, name) {
    return (await sheetResolver(id, ctx.activeGid))(name ?? null);
  }

  async function update(id, requests) {
    const res = await sheets.batchUpdate(id, requests);
    metaCache.delete(id);
    return res;
  }

  async function activeSheetTitle(id, gid) {
    const m = await meta(id);
    const s = m.sheets?.find((x) => x.properties.sheetId === gid) || m.sheets?.[0];
    return s?.properties.title || 'Sheet1';
  }

  /** Prefix the active sheet when the model omitted a sheet name. */
  async function qualify(id, gid, range) {
    if (sheetPrefix(range)) return range;
    return `${quoteSheetName(await activeSheetTitle(id, gid))}!${range}`;
  }

  async function snapshot(id, range) {
    const { startRow, startCol, endRow, endCol } = parseA1(range);
    const before = await sheets.getValues(id, range, 'FORMULA');
    return padGrid(before, endRow - startRow + 1, endCol - startCol + 1);
  }

  const handlers = {
    async get_spreadsheet_info(id, ctx) {
      const m = await meta(id, true);
      const active = await activeSheetTitle(id, ctx.activeGid);
      return {
        title: m.properties?.title,
        sheets: (m.sheets || []).map(({ properties: p }) => ({
          title: p.title,
          sheetId: p.sheetId,
          index: p.index,
          rows: p.gridProperties?.rowCount,
          columns: p.gridProperties?.columnCount,
          frozenRows: p.gridProperties?.frozenRowCount || 0,
          frozenColumns: p.gridProperties?.frozenColumnCount || 0,
        })),
        namedRanges: (m.namedRanges || []).map((n) => n.name),
        activeSheet: active,
        selection: ctx.selection ? `${quoteSheetName(active)}!${ctx.selection}` : null,
      };
    },

    async read_range(id, ctx, { range, formulas }) {
      const r = await qualify(id, ctx.activeGid, range);
      const values = await sheets.getValues(id, r, formulas ? 'FORMULA' : 'FORMATTED_VALUE');
      const width = Math.max(1, ...values.map((row) => row.length));
      const maxRows = Math.min(MAX_READ_ROWS, Math.max(1, Math.floor(MAX_READ_CELLS / width)));
      const truncated = values.length > maxRows;
      return { range: r, values: truncated ? values.slice(0, maxRows) : values, ...(truncated ? { truncated: true, totalRows: values.length } : {}) };
    },

    async write_range(id, ctx, { range, values }) {
      if (!Array.isArray(values) || !values.every(Array.isArray)) throw new Error('values must be a 2D array');
      const target = rangeForValues(await qualify(id, ctx.activeGid, range), values);
      const before = await snapshot(id, target);
      const res = await sheets.updateValues(id, target, values);
      return {
        data: { updatedRange: res.updatedRange || target, updatedCells: res.updatedCells },
        undo: { label: `Restore ${target}`, run: () => sheets.updateValues(id, target, before) },
      };
    },

    async append_rows(id, ctx, { sheet, values }) {
      const res = await sheets.appendValues(id, sheet, values);
      const updated = res.updates?.updatedRange;
      return {
        data: { updatedRange: updated, updatedRows: res.updates?.updatedRows },
        undo: updated ? { label: `Remove appended rows ${updated}`, run: () => sheets.clearValues(id, updated) } : undefined,
      };
    },

    async clear_range(id, ctx, { range }) {
      const r = await qualify(id, ctx.activeGid, range);
      let before = null;
      try {
        before = await snapshot(id, r);
      } catch {
        // Unbounded ranges (e.g. "Sheet1!A:C") can't be snapshotted cell-by-cell; clear without undo.
      }
      await sheets.clearValues(id, r);
      return { data: { clearedRange: r }, undo: before ? { label: `Restore ${r}`, run: () => sheets.updateValues(id, r, before) } : undefined };
    },

    async find_in_sheet(id, ctx, { query, sheet, match_case }) {
      const title = sheet || (await activeSheetTitle(id, ctx.activeGid));
      const prefix = quoteSheetName(title);
      const values = await sheets.getValues(id, prefix, 'FORMATTED_VALUE');
      const needle = match_case ? query : query.toLowerCase();
      const matches = [];
      outer: for (let r = 0; r < values.length; r++) {
        for (let c = 0; c < values[r].length; c++) {
          const v = String(values[r][c] ?? '');
          if ((match_case ? v : v.toLowerCase()).includes(needle)) {
            matches.push({ cell: `${prefix}!${indexToCol(c)}${r + 1}`, value: v });
            if (matches.length >= MAX_MATCHES) break outer;
          }
        }
      }
      return { matches, ...(matches.length >= MAX_MATCHES ? { truncated: true } : {}) };
    },

    async batch_update(id, _ctx, { requests }) {
      if (!Array.isArray(requests) || !requests.length) throw new Error('requests must be a non-empty array');
      const res = await update(id, requests);
      return { replies: res.replies?.length ?? 0, ok: true };
    },

    async format_cells(id, ctx, input) {
      const { range, ...opts } = input;
      await update(id, formatCellsRequests(await gridFor(id, ctx, range), opts));
      return { ok: true, formatted: range };
    },

    async add_chart(id, ctx, { data_range, type, title, anchor_cell }) {
      const data = await gridFor(id, ctx, data_range);
      const a = await gridFor(id, ctx, anchor_cell);
      const anchor = { sheetId: a.sheetId, rowIndex: a.startRowIndex ?? 0, columnIndex: a.startColumnIndex ?? 0 };
      const res = await update(id, [chartRequest({ data, type, title, anchor })]);
      return { ok: true, chartId: res.replies?.[0]?.addChart?.chart?.chartId };
    },

    async add_conditional_format(id, ctx, input) {
      const { range, ...opts } = input;
      await update(id, [conditionalFormatRequest(await gridFor(id, ctx, range), range, opts)]);
      return { ok: true };
    },

    async sort_range(id, ctx, { range, column, ascending = true, has_header = false }) {
      await update(id, [sortRequest(await gridFor(id, ctx, range), { column, ascending, has_header })]);
      return { ok: true };
    },

    async freeze(id, ctx, { sheet, rows = 0, columns = 0 }) {
      await update(id, [freezeRequest(await sheetIdFor(id, ctx, sheet), { rows, columns })]);
      return { ok: true };
    },

    async insert_or_delete(id, ctx, { sheet, ...opts }) {
      await update(id, [dimensionRequest(await sheetIdFor(id, ctx, sheet), /** @type {any} */ (opts))]);
      return { ok: true };
    },

    async resize_columns(id, ctx, { sheet, ...opts }) {
      await update(id, [resizeColumnsRequest(await sheetIdFor(id, ctx, sheet), /** @type {any} */ (opts))]);
      return { ok: true };
    },

    async merge_cells(id, ctx, { range }) {
      await update(id, [mergeRequest(await gridFor(id, ctx, range))]);
      return { ok: true };
    },

    async add_sheet(id, _ctx, opts) {
      const res = await update(id, [addSheetRequest(opts)]);
      const p = res.replies?.[0]?.addSheet?.properties || {};
      return { ok: true, sheetId: p.sheetId, title: p.title ?? opts.title };
    },

    async rename_sheet(id, ctx, { sheet, new_title }) {
      const sheetId = await sheetIdFor(id, ctx, sheet);
      await update(id, [{ updateSheetProperties: { properties: { sheetId, title: new_title }, fields: 'title' } }]);
      return { ok: true };
    },

    async delete_sheet(id, ctx, { sheet }) {
      await update(id, [{ deleteSheet: { sheetId: await sheetIdFor(id, ctx, sheet) } }]);
      return { ok: true };
    },

    async set_dropdown(id, ctx, { range, ...opts }) {
      await update(id, [dropdownRequest(await gridFor(id, ctx, range), /** @type {any} */ (opts))]);
      return { ok: true };
    },

    async run_script(id, _ctx, { code }) {
      if (!runScript) throw new Error('Scripts are not available here.');
      const r = await runScript(code);
      metaCache.delete(id);
      if (!r.ok) {
        throw Object.assign(new Error(r.error || 'The script failed.'), { logs: r.logs });
      }
      return r;
    },

    async go_to_range(_id, _ctx, { range }) {
      if (!navigate) throw new Error('Navigation is not available here.');
      const p = parseRangeLoose(range);
      const local = range.includes('!') ? range.slice(range.lastIndexOf('!') + 1) : p.sheet ? null : range;
      await navigate(p.sheet, local || null);
      return { ok: true };
    },

    async find_spreadsheets(_id, _ctx, { query }) {
      const files = await sheets.searchSpreadsheets(query);
      return {
        spreadsheets: files.map((f) => ({ id: f.id, name: f.name, modified: f.modifiedTime, url: `https://docs.google.com/spreadsheets/d/${f.id}/edit` })),
      };
    },
  };

  return {
    /** @param {string} name @param {any} input */
    async execute(name, input = {}) {
      const handler = handlers[name];
      if (!handler) return result({ error: `Unknown tool: ${name}` }, true);
      try {
        let ctx = await getContext();
        let id = ctx?.spreadsheetId;
        if (input.spreadsheet) {
          const other = spreadsheetIdFrom(String(input.spreadsheet));
          if (other !== id) ctx = { spreadsheetId: other, activeGid: null, selection: null };
          id = other;
        }
        if (!id && !NO_CONTEXT_TOOLS.has(name)) return result({ error: 'No Google Sheet is open in the active tab. Open a spreadsheet and try again.' }, true);
        const args = { ...input };
        delete args.spreadsheet;
        const out = await handler(id, ctx, args);
        if (out && typeof out === 'object' && 'data' in out) return result(out.data, false, out.undo);
        return result(out);
      } catch (e) {
        let msg = e?.message || String(e);
        if (/Invalid JSON payload|Unknown name|Cannot find field|Invalid value at/i.test(msg)) {
          msg += ' Use the dedicated tools (format_cells, add_chart, add_conditional_format, sort_range, freeze, insert_or_delete, add_sheet, set_dropdown) instead of raw requests.';
        }
        return result({ error: msg, ...(e?.logs?.length ? { logs: e.logs } : {}) }, true);
      }
    },
  };
}
