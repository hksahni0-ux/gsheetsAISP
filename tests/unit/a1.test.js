import { describe, it, expect } from 'vitest';
import { colToIndex, indexToCol, parseA1, quoteSheetName, rangeForValues, padGrid } from '../../extension/lib/a1.js';

describe('column conversion', () => {
  it('round-trips column letters', () => {
    expect(colToIndex('A')).toBe(0);
    expect(colToIndex('Z')).toBe(25);
    expect(colToIndex('AA')).toBe(26);
    expect(colToIndex('az')).toBe(51);
    for (const n of [0, 25, 26, 701, 702, 16383]) expect(colToIndex(indexToCol(n))).toBe(n);
  });
});

describe('parseA1', () => {
  it('parses a quoted sheet with a range', () => {
    expect(parseA1("'My Sheet'!B2:D5")).toEqual({ sheet: 'My Sheet', startRow: 1, startCol: 1, endRow: 4, endCol: 3 });
  });

  it('parses a single cell without sheet', () => {
    expect(parseA1('C7')).toEqual({ sheet: null, startRow: 6, startCol: 2, endRow: 6, endCol: 2 });
  });

  it('unescapes doubled quotes in sheet names', () => {
    expect(parseA1("'Bob''s'!A1").sheet).toBe("Bob's");
  });

  it('throws on invalid references', () => {
    expect(() => parseA1('Sheet1!hello')).toThrow();
  });
});

describe('quoteSheetName', () => {
  it('quotes only when needed', () => {
    expect(quoteSheetName('Sheet1')).toBe('Sheet1');
    expect(quoteSheetName('My Sheet')).toBe("'My Sheet'");
    expect(quoteSheetName("Bob's")).toBe("'Bob''s'");
  });
});

describe('rangeForValues', () => {
  it('expands a start cell to cover the value grid', () => {
    expect(rangeForValues('Sheet1!B2', [[1, 2], [3, 4], [5, 6, 7]])).toBe('Sheet1!B2:D4');
  });

  it('keeps quoted sheet names', () => {
    expect(rangeForValues("'Q1 Data'!A1:Z99", [[1]])).toBe("'Q1 Data'!A1:A1");
  });
});

describe('padGrid', () => {
  it('fills missing rows and cells with empty strings', () => {
    expect(padGrid([[1], []], 3, 2)).toEqual([[1, ''], ['', ''], ['', '']]);
  });
});
