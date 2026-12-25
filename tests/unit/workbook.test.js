import { describe, it, expect } from 'vitest';
import { formatWorkbook, workbookSignature } from '../../extension/lib/workbook.js';

const snap = {
  title: 'Budget',
  activeSheet: 'Sales',
  selection: 'B2:C3',
  sheets: [
    { name: 'Sales', sheetId: 0, rows: 120, cols: 3, header: ['Region', 'Amount', 'Date'], sample: [['North', '100', '2026-01-02'], ['South', '250', '2026-01-03']] },
    { name: 'Notes', sheetId: 9, rows: 0, cols: 0, header: [], sample: [] },
  ],
};

describe('formatWorkbook', () => {
  it('summarises every sheet with size, column letters and sample rows', () => {
    const t = formatWorkbook(snap);
    expect(t).toContain('Spreadsheet "Budget" has 2 sheets. Active sheet: "Sales". Selected: B2:C3.');
    expect(t).toContain('- "Sales" (sheetId 0): 120 rows x 3 columns. Columns: A=Region, B=Amount, C=Date');
    expect(t).toContain('row 2: North | 100 | 2026-01-02');
    expect(t).toContain('- "Notes" (sheetId 9): empty');
  });

  it('stays within a size budget for huge workbooks', () => {
    const big = { ...snap, sheets: Array.from({ length: 40 }, (_, i) => ({ name: `S${i}`, sheetId: i, rows: 1000, cols: 50, header: Array.from({ length: 50 }, (_, c) => `Column number ${c} with a long name`), sample: [Array(50).fill('x'.repeat(80))] })) };
    expect(formatWorkbook(big).length).toBeLessThanOrEqual(6000);
    expect(formatWorkbook(big)).toContain('more sheets');
  });
});

describe('workbookSignature', () => {
  it('changes when structure or headers change, not when the selection moves', () => {
    const a = workbookSignature(snap);
    expect(workbookSignature({ ...snap, selection: 'Z9' })).toBe(a);
    expect(workbookSignature({ ...snap, sheets: [{ ...snap.sheets[0], rows: 121 }, snap.sheets[1]] })).not.toBe(a);
  });
});
