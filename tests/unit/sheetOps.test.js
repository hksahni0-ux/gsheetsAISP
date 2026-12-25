import { describe, it, expect } from 'vitest';
import { parseRangeLoose } from '../../extension/lib/a1.js';
import {
  toGridRange,
  hexToColor,
  formatCellsRequests,
  dimensionRequest,
  freezeRequest,
  sortRequest,
  mergeRequest,
  addSheetRequest,
  chartRequest,
  conditionalFormatRequest,
  dropdownRequest,
  resizeColumnsRequest,
} from '../../extension/lib/sheetOps.js';

const ids = { Sales: 0, 'Q1 Data': 77 };
const resolve = (name) => {
  if (name == null) return 0;
  if (!(name in ids)) throw new Error(`No sheet named "${name}"`);
  return ids[name];
};

describe('parseRangeLoose', () => {
  it('handles cells, rectangles, whole columns, whole rows, open ranges and bare sheet names', () => {
    expect(parseRangeLoose('Sales!B2:D5')).toEqual({ sheet: 'Sales', startRow: 1, endRow: 5, startCol: 1, endCol: 4 });
    expect(parseRangeLoose('A:C')).toEqual({ sheet: null, startRow: null, endRow: null, startCol: 0, endCol: 3 });
    expect(parseRangeLoose("'Q1 Data'!1:1")).toEqual({ sheet: 'Q1 Data', startRow: 0, endRow: 1, startCol: null, endCol: null });
    expect(parseRangeLoose('A2:D')).toEqual({ sheet: null, startRow: 1, endRow: null, startCol: 0, endCol: 4 });
    expect(parseRangeLoose('Sales')).toEqual({ sheet: 'Sales', startRow: null, endRow: null, startCol: null, endCol: null });
    expect(parseRangeLoose('C3')).toEqual({ sheet: null, startRow: 2, endRow: 3, startCol: 2, endCol: 3 });
  });
});

describe('toGridRange', () => {
  it('converts A1 to an end-exclusive GridRange with the sheetId', () => {
    expect(toGridRange("'Q1 Data'!B2:D5", resolve)).toEqual({ sheetId: 77, startRowIndex: 1, endRowIndex: 5, startColumnIndex: 1, endColumnIndex: 4 });
    expect(toGridRange('A:A', resolve)).toEqual({ sheetId: 0, startColumnIndex: 0, endColumnIndex: 1 });
  });

  it('reports unknown sheets', () => {
    expect(() => toGridRange('Nope!A1', resolve)).toThrow(/No sheet named "Nope"/);
  });
});

describe('hexToColor', () => {
  it('parses #rgb and #rrggbb and color names', () => {
    expect(hexToColor('#ff0000')).toEqual({ red: 1, green: 0, blue: 0 });
    expect(hexToColor('0f0')).toEqual({ red: 0, green: 1, blue: 0 });
    expect(hexToColor('light green')).toEqual(hexToColor('#d9ead3'));
    expect(() => hexToColor('blurple')).toThrow(/color/);
  });
});

describe('formatCellsRequests', () => {
  it('builds a repeatCell with only the requested fields', () => {
    const [req] = formatCellsRequests({ sheetId: 0, startRowIndex: 0, endRowIndex: 1 }, { bold: true, background_color: '#000000', number_format: 'currency', horizontal_align: 'center' });
    expect(req.repeatCell.cell.userEnteredFormat).toEqual({
      textFormat: { bold: true },
      backgroundColor: { red: 0, green: 0, blue: 0 },
      numberFormat: { type: 'CURRENCY', pattern: '$#,##0.00' },
      horizontalAlignment: 'CENTER',
    });
    expect(req.repeatCell.fields.split(',').sort()).toEqual(
      ['userEnteredFormat.backgroundColor', 'userEnteredFormat.horizontalAlignment', 'userEnteredFormat.numberFormat', 'userEnteredFormat.textFormat.bold'].sort(),
    );
  });

  it('adds borders and accepts custom number patterns', () => {
    const reqs = formatCellsRequests({ sheetId: 0 }, { borders: true, number_format: '0.0" kg"' });
    expect(reqs[0].repeatCell.cell.userEnteredFormat.numberFormat).toEqual({ type: 'NUMBER', pattern: '0.0" kg"' });
    expect(reqs[1].updateBorders.innerHorizontal.style).toBe('SOLID');
  });

  it('rejects an empty format', () => {
    expect(() => formatCellsRequests({ sheetId: 0 }, {})).toThrow(/Nothing to format/);
  });
});

describe('structure requests', () => {
  it('inserts and deletes rows/columns with 1-based or letter starts', () => {
    expect(dimensionRequest(0, { action: 'insert', dimension: 'columns', start: 'C', count: 2 })).toEqual({
      insertDimension: { range: { sheetId: 0, dimension: 'COLUMNS', startIndex: 2, endIndex: 4 }, inheritFromBefore: true },
    });
    expect(dimensionRequest(0, { action: 'delete', dimension: 'rows', start: 5, count: 1 })).toEqual({
      deleteDimension: { range: { sheetId: 0, dimension: 'ROWS', startIndex: 4, endIndex: 5 } },
    });
  });

  it('freezes rows and columns', () => {
    expect(freezeRequest(77, { rows: 1, columns: 0 })).toEqual({
      updateSheetProperties: { properties: { sheetId: 77, gridProperties: { frozenRowCount: 1, frozenColumnCount: 0 } }, fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount' },
    });
  });

  it('sorts by a column letter, skipping a header row', () => {
    expect(sortRequest({ sheetId: 0, startRowIndex: 0, endRowIndex: 10, startColumnIndex: 0, endColumnIndex: 4 }, { column: 'C', ascending: false, has_header: true })).toEqual({
      sortRange: { range: { sheetId: 0, startRowIndex: 1, endRowIndex: 10, startColumnIndex: 0, endColumnIndex: 4 }, sortSpecs: [{ dimensionIndex: 2, sortOrder: 'DESCENDING' }] },
    });
  });

  it('merges, adds sheets and resizes columns', () => {
    expect(mergeRequest({ sheetId: 0 })).toEqual({ mergeCells: { range: { sheetId: 0 }, mergeType: 'MERGE_ALL' } });
    expect(addSheetRequest({ title: 'Dashboard' })).toEqual({ addSheet: { properties: { title: 'Dashboard' } } });
    expect(resizeColumnsRequest(0, { from: 'A', to: 'C' })).toEqual({ autoResizeDimensions: { dimensions: { sheetId: 0, dimension: 'COLUMNS', startIndex: 0, endIndex: 3 } } });
    expect(resizeColumnsRequest(0, { from: 'B', to: 'B', width: 180 })).toEqual({
      updateDimensionProperties: { range: { sheetId: 0, dimension: 'COLUMNS', startIndex: 1, endIndex: 2 }, properties: { pixelSize: 180 }, fields: 'pixelSize' },
    });
  });
});

describe('chartRequest', () => {
  const data = { sheetId: 0, startRowIndex: 0, endRowIndex: 6, startColumnIndex: 0, endColumnIndex: 3 };

  it('builds a column chart with the first column as categories and the rest as series', () => {
    const r = chartRequest({ data, type: 'column', title: 'Sales', anchor: { sheetId: 5, rowIndex: 1, columnIndex: 4 } });
    const spec = r.addChart.chart.spec;
    expect(spec.title).toBe('Sales');
    expect(spec.basicChart.chartType).toBe('COLUMN');
    expect(spec.basicChart.headerCount).toBe(1);
    expect(spec.basicChart.domains[0].domain.sourceRange.sources[0]).toEqual({ ...data, endColumnIndex: 1 });
    expect(spec.basicChart.series.map((s) => s.series.sourceRange.sources[0].startColumnIndex)).toEqual([1, 2]);
    expect(r.addChart.chart.position.overlayPosition.anchorCell).toEqual({ sheetId: 5, rowIndex: 1, columnIndex: 4 });
  });

  it('builds a pie chart', () => {
    const spec = chartRequest({ data: { ...data, endColumnIndex: 2 }, type: 'pie', title: 'Mix', anchor: { sheetId: 0, rowIndex: 0, columnIndex: 5 } }).addChart.chart.spec;
    expect(spec.pieChart.domain.sourceRange.sources[0].endColumnIndex).toBe(1);
    expect(spec.pieChart.series.sourceRange.sources[0].startColumnIndex).toBe(1);
  });

  it('requires a bounded data range and a known type', () => {
    expect(() => chartRequest({ data: { sheetId: 0, startColumnIndex: 0, endColumnIndex: 2 }, type: 'column', anchor: { sheetId: 0, rowIndex: 0, columnIndex: 0 } })).toThrow(/rows/);
    expect(() => chartRequest({ data, type: 'radar', anchor: { sheetId: 0, rowIndex: 0, columnIndex: 0 } })).toThrow(/chart type/);
  });
});

describe('conditionalFormatRequest', () => {
  const grid = { sheetId: 0, startRowIndex: 1, endRowIndex: 20, startColumnIndex: 2, endColumnIndex: 3 };

  it('builds number comparisons', () => {
    const r = conditionalFormatRequest(grid, 'C2:C20', { rule: 'greater_than', value: '100', background_color: '#d9ead3' });
    expect(r.addConditionalFormatRule.rule.booleanRule.condition).toEqual({ type: 'NUMBER_GREATER', values: [{ userEnteredValue: '100' }] });
    expect(r.addConditionalFormatRule.rule.booleanRule.format.backgroundColor).toEqual(hexToColor('#d9ead3'));
  });

  it('builds duplicate highlighting with an anchored COUNTIF formula', () => {
    const r = conditionalFormatRequest(grid, 'C2:C20', { rule: 'duplicate' });
    expect(r.addConditionalFormatRule.rule.booleanRule.condition).toEqual({ type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=COUNTIF($C$2:$C$20,C2)>1' }] });
  });

  it('builds a color scale', () => {
    const r = conditionalFormatRequest(grid, 'C2:C20', { rule: 'color_scale' });
    expect(r.addConditionalFormatRule.rule.gradientRule.minpoint.type).toBe('MIN');
    expect(r.addConditionalFormatRule.rule.gradientRule.maxpoint.type).toBe('MAX');
  });

  it('rejects unknown rules', () => {
    expect(() => conditionalFormatRequest(grid, 'C2:C20', { rule: 'sparkly' })).toThrow(/rule/);
  });
});

describe('dropdownRequest', () => {
  it('creates a list dropdown or checkboxes', () => {
    expect(dropdownRequest({ sheetId: 0 }, { values: ['Open', 'Done'] }).setDataValidation.rule.condition).toEqual({
      type: 'ONE_OF_LIST',
      values: [{ userEnteredValue: 'Open' }, { userEnteredValue: 'Done' }],
    });
    expect(dropdownRequest({ sheetId: 0 }, { checkbox: true }).setDataValidation.rule.condition).toEqual({ type: 'BOOLEAN' });
  });
});
