import { describe, it, expect } from 'vitest';
import { parseSheetUrl, isSheetsUrl } from '../../extension/lib/sheetUrl.js';

describe('parseSheetUrl', () => {
  it('extracts spreadsheet id and gid from the hash', () => {
    expect(parseSheetUrl('https://docs.google.com/spreadsheets/d/abc_123-XYZ/edit#gid=456')).toEqual({
      spreadsheetId: 'abc_123-XYZ',
      gid: 456,
    });
  });

  it('reads gid from the query string and handles /u/N/ account paths', () => {
    expect(parseSheetUrl('https://docs.google.com/spreadsheets/u/1/d/ID9/edit?gid=0')).toEqual({
      spreadsheetId: 'ID9',
      gid: 0,
    });
  });

  it('returns gid null when absent', () => {
    expect(parseSheetUrl('https://docs.google.com/spreadsheets/d/ID/edit')).toEqual({ spreadsheetId: 'ID', gid: null });
  });

  it('returns null for non-sheets urls', () => {
    expect(parseSheetUrl('https://docs.google.com/document/d/ID/edit')).toBeNull();
    expect(parseSheetUrl('not a url')).toBeNull();
    expect(parseSheetUrl(undefined)).toBeNull();
  });
});

describe('isSheetsUrl', () => {
  it('is true only for spreadsheet documents', () => {
    expect(isSheetsUrl('https://docs.google.com/spreadsheets/d/ID/edit')).toBe(true);
    expect(isSheetsUrl('https://docs.google.com/spreadsheets/')).toBe(false);
    expect(isSheetsUrl('https://evil.com/spreadsheets/d/ID')).toBe(false);
  });
});
