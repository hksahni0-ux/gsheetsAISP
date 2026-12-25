// High-level sheet operations -> exact Google Sheets API batchUpdate requests.
// The model fills in plain values (ranges, colors, chart type); these builders produce valid requests,
// which avoids the "Unknown name ... Cannot find field" errors from hand-written API JSON.
import { colToIndex, parseRangeLoose } from './a1.js';

/**
 * @param {string} ref A1 reference
 * @param {(sheetName: string|null) => number} resolveSheetId
 */
export function toGridRange(ref, resolveSheetId) {
  const p = parseRangeLoose(ref);
  const g = { sheetId: resolveSheetId(p.sheet) };
  if (p.startRow != null) g.startRowIndex = p.startRow;
  if (p.endRow != null) g.endRowIndex = p.endRow;
  if (p.startCol != null) g.startColumnIndex = p.startCol;
  if (p.endCol != null) g.endColumnIndex = p.endCol;
  return g;
}

const NAMED_COLORS = {
  black: '#000000', white: '#ffffff', red: '#ea4335', green: '#34a853', blue: '#4285f4', yellow: '#fbbc04',
  orange: '#ff6d01', purple: '#9334e6', gray: '#999999', grey: '#999999',
  'light red': '#f4cccc', 'light green': '#d9ead3', 'light blue': '#cfe2f3', 'light yellow': '#fff2cc',
  'light orange': '#fce5cd', 'light purple': '#d9d2e9', 'light gray': '#efefef', 'light grey': '#efefef',
  'dark red': '#990000', 'dark green': '#274e13', 'dark blue': '#1c4587', 'dark gray': '#434343', 'dark grey': '#434343',
};

/** "#rrggbb", "#rgb" or a simple color name -> Sheets Color. */
export function hexToColor(input) {
  let s = String(input).trim().toLowerCase();
  if (NAMED_COLORS[s]) s = NAMED_COLORS[s];
  s = s.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/.test(s)) s = s.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/.test(s)) throw new Error(`Unknown color "${input}". Use a hex color like #d9ead3.`);
  const n = (i) => Math.round((parseInt(s.slice(i, i + 2), 16) / 255) * 1000) / 1000;
  return { red: n(0), green: n(2), blue: n(4) };
}

const NUMBER_FORMATS = {
  currency: { type: 'CURRENCY', pattern: '$#,##0.00' },
  percent: { type: 'PERCENT', pattern: '0.0%' },
  number: { type: 'NUMBER', pattern: '#,##0.00' },
  integer: { type: 'NUMBER', pattern: '#,##0' },
  date: { type: 'DATE', pattern: 'yyyy-mm-dd' },
  datetime: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm' },
  time: { type: 'TIME', pattern: 'hh:mm' },
  text: { type: 'TEXT' },
};

const ALIGN = { left: 'LEFT', center: 'CENTER', centre: 'CENTER', right: 'RIGHT', top: 'TOP', middle: 'MIDDLE', bottom: 'BOTTOM' };

/**
 * @param {object} grid GridRange
 * @param {{bold?:boolean, italic?:boolean, underline?:boolean, strikethrough?:boolean, font_size?:number, font_color?:string,
 *   background_color?:string, number_format?:string, horizontal_align?:string, vertical_align?:string, wrap?:boolean, borders?:boolean}} o
 */
export function formatCellsRequests(grid, o) {
  const fmt = {};
  const fields = [];
  const text = {};
  for (const k of ['bold', 'italic', 'underline', 'strikethrough']) {
    if (typeof o[k] === 'boolean') {
      text[k] = o[k];
      fields.push(`userEnteredFormat.textFormat.${k}`);
    }
  }
  if (o.font_size) {
    text.fontSize = Number(o.font_size);
    fields.push('userEnteredFormat.textFormat.fontSize');
  }
  if (o.font_color) {
    text.foregroundColor = hexToColor(o.font_color);
    fields.push('userEnteredFormat.textFormat.foregroundColor');
  }
  if (Object.keys(text).length) fmt.textFormat = text;
  if (o.background_color) {
    fmt.backgroundColor = hexToColor(o.background_color);
    fields.push('userEnteredFormat.backgroundColor');
  }
  if (o.number_format) {
    fmt.numberFormat = NUMBER_FORMATS[String(o.number_format).toLowerCase()] || { type: 'NUMBER', pattern: String(o.number_format) };
    fields.push('userEnteredFormat.numberFormat');
  }
  if (o.horizontal_align) {
    fmt.horizontalAlignment = ALIGN[String(o.horizontal_align).toLowerCase()] || 'LEFT';
    fields.push('userEnteredFormat.horizontalAlignment');
  }
  if (o.vertical_align) {
    fmt.verticalAlignment = ALIGN[String(o.vertical_align).toLowerCase()] || 'MIDDLE';
    fields.push('userEnteredFormat.verticalAlignment');
  }
  if (typeof o.wrap === 'boolean') {
    fmt.wrapStrategy = o.wrap ? 'WRAP' : 'OVERFLOW_CELL';
    fields.push('userEnteredFormat.wrapStrategy');
  }
  const requests = [];
  if (fields.length) requests.push({ repeatCell: { range: grid, cell: { userEnteredFormat: fmt }, fields: fields.join(',') } });
  if (o.borders) {
    const line = { style: 'SOLID', color: hexToColor('#b7b7b7') };
    requests.push({ updateBorders: { range: grid, top: line, bottom: line, left: line, right: line, innerHorizontal: line, innerVertical: line } });
  }
  if (!requests.length) throw new Error('Nothing to format: pass at least one formatting option.');
  return requests;
}

const startIndex = (start) => (typeof start === 'string' && /^[A-Za-z]+$/.test(start) ? colToIndex(start) : Number(start) - 1);

/** Insert or delete rows/columns. `start` is 1-based (rows) or a column letter. */
export function dimensionRequest(sheetId, { action, dimension, start, count = 1 }) {
  const dim = /^col/i.test(dimension) ? 'COLUMNS' : 'ROWS';
  const s = startIndex(start);
  if (!(s >= 0)) throw new Error(`Invalid start "${start}"`);
  const range = { sheetId, dimension: dim, startIndex: s, endIndex: s + Number(count) };
  if (action === 'delete') return { deleteDimension: { range } };
  if (action === 'insert') return { insertDimension: { range, inheritFromBefore: s > 0 } };
  throw new Error('action must be "insert" or "delete"');
}

export function freezeRequest(sheetId, { rows = 0, columns = 0 }) {
  return {
    updateSheetProperties: {
      properties: { sheetId, gridProperties: { frozenRowCount: Number(rows), frozenColumnCount: Number(columns) } },
      fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount',
    },
  };
}

export function sortRequest(grid, { column, ascending = true, has_header = false }) {
  const range = { ...grid };
  if (has_header) range.startRowIndex = (range.startRowIndex ?? 0) + 1;
  return { sortRange: { range, sortSpecs: [{ dimensionIndex: colToIndex(String(column)), sortOrder: ascending ? 'ASCENDING' : 'DESCENDING' }] } };
}

export function mergeRequest(grid) {
  return { mergeCells: { range: grid, mergeType: 'MERGE_ALL' } };
}

export function addSheetRequest({ title, rows, columns }) {
  const properties = { title };
  if (rows || columns) properties.gridProperties = { ...(rows ? { rowCount: Number(rows) } : {}), ...(columns ? { columnCount: Number(columns) } : {}) };
  return { addSheet: { properties } };
}

export function resizeColumnsRequest(sheetId, { from, to, width }) {
  const dimensions = { sheetId, dimension: 'COLUMNS', startIndex: colToIndex(from), endIndex: colToIndex(to || from) + 1 };
  if (width) return { updateDimensionProperties: { range: dimensions, properties: { pixelSize: Number(width) }, fields: 'pixelSize' } };
  return { autoResizeDimensions: { dimensions } };
}

const CHART_TYPES = { column: 'COLUMN', bar: 'BAR', line: 'LINE', area: 'AREA', scatter: 'SCATTER', combo: 'COMBO', pie: 'PIE' };

/**
 * Chart from a bounded data range: first column = categories, remaining columns = series, first row = headers.
 * @param {{data:any, type:string, title?:string, anchor:{sheetId:number,rowIndex:number,columnIndex:number}, headers?:boolean}} o
 */
export function chartRequest({ data, type, title = '', anchor, headers = true }) {
  const t = CHART_TYPES[String(type).toLowerCase()];
  if (!t) throw new Error(`Unknown chart type "${type}". Use one of: ${Object.keys(CHART_TYPES).join(', ')}.`);
  if (data.startRowIndex == null || data.endRowIndex == null) throw new Error('Chart data must include rows, e.g. "Sales!A1:C13".');
  if (data.startColumnIndex == null || data.endColumnIndex == null) throw new Error('Chart data must include columns, e.g. "Sales!A1:C13".');
  if (data.endColumnIndex - data.startColumnIndex < 2) throw new Error('Chart data needs a label column and at least one value column.');
  const col = (i) => ({ ...data, startColumnIndex: data.startColumnIndex + i, endColumnIndex: data.startColumnIndex + i + 1 });
  const src = (g) => ({ sourceRange: { sources: [g] } });
  const position = { overlayPosition: { anchorCell: anchor, widthPixels: 560, heightPixels: 340 } };
  let spec;
  if (t === 'PIE') {
    spec = { title, pieChart: { legendPosition: 'RIGHT_LEGEND', domain: src(col(0)), series: src(col(1)) } };
  } else {
    const series = [];
    for (let i = 1; i < data.endColumnIndex - data.startColumnIndex; i++) series.push({ series: src(col(i)), targetAxis: 'LEFT_AXIS' });
    spec = {
      title,
      basicChart: {
        chartType: t,
        legendPosition: 'BOTTOM_LEGEND',
        axis: [{ position: 'BOTTOM_AXIS' }, { position: 'LEFT_AXIS' }],
        domains: [{ domain: src(col(0)) }],
        series,
        headerCount: headers ? 1 : 0,
      },
    };
  }
  return { addChart: { chart: { spec, position } } };
}

const CONDITIONS = {
  greater_than: 'NUMBER_GREATER',
  greater_or_equal: 'NUMBER_GREATER_THAN_EQ',
  less_than: 'NUMBER_LESS',
  less_or_equal: 'NUMBER_LESS_THAN_EQ',
  equal_to: 'NUMBER_EQ',
  between: 'NUMBER_BETWEEN',
  text_contains: 'TEXT_CONTAINS',
  text_equals: 'TEXT_EQ',
  empty: 'BLANK',
  not_empty: 'NOT_BLANK',
  custom_formula: 'CUSTOM_FORMULA',
};

const absolute = (a1) => a1.replace(/([A-Za-z]+)(\d+)/g, '$$$1$$$2');

/**
 * @param {object} grid GridRange
 * @param {string} a1 the same range in A1 (without sheet), used for duplicate formulas
 * @param {{rule:string, value?:string, value2?:string, background_color?:string, font_color?:string, bold?:boolean}} o
 */
export function conditionalFormatRequest(grid, a1, o) {
  const rule = String(o.rule).toLowerCase();
  if (rule === 'color_scale') {
    return {
      addConditionalFormatRule: {
        index: 0,
        rule: {
          ranges: [grid],
          gradientRule: {
            minpoint: { type: 'MIN', color: hexToColor(o.font_color || '#ffffff') },
            maxpoint: { type: 'MAX', color: hexToColor(o.background_color || '#57bb8a') },
          },
        },
      },
    };
  }
  const format = {};
  format.backgroundColor = hexToColor(o.background_color || (rule === 'duplicate' ? '#f4cccc' : '#d9ead3'));
  if (o.font_color || o.bold) format.textFormat = { ...(o.font_color ? { foregroundColor: hexToColor(o.font_color) } : {}), ...(o.bold ? { bold: true } : {}) };
  let condition;
  if (rule === 'duplicate') {
    const local = a1.slice(a1.lastIndexOf('!') + 1);
    const first = local.split(':')[0];
    condition = { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=COUNTIF(${absolute(local)},${first})>1` }] };
  } else {
    const type = CONDITIONS[rule];
    if (!type) throw new Error(`Unknown rule "${o.rule}". Use one of: ${[...Object.keys(CONDITIONS), 'duplicate', 'color_scale'].join(', ')}.`);
    const values = [o.value, o.value2].filter((v) => v != null && v !== '').map((v) => ({ userEnteredValue: String(v) }));
    condition = values.length ? { type, values } : { type };
  }
  return { addConditionalFormatRule: { index: 0, rule: { ranges: [grid], booleanRule: { condition, format } } } };
}

export function dropdownRequest(grid, { values, checkbox = false, strict = true }) {
  const condition = checkbox ? { type: 'BOOLEAN' } : { type: 'ONE_OF_LIST', values: (values || []).map((v) => ({ userEnteredValue: String(v) })) };
  if (!checkbox && !condition.values.length) throw new Error('Pass the dropdown options in "values".');
  return { setDataValidation: { range: grid, rule: { condition, showCustomUi: true, strict } } };
}
