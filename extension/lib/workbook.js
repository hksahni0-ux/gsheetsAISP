// Compact text summary of the whole spreadsheet (every tab), sent with the user's message so the
// model understands the workbook without extra lookup round-trips.
import { indexToCol } from './a1.js';

const MAX_CHARS = 6000;
const MAX_COLS = 26;
const CELL = 40;

const clip = (v) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > CELL ? `${s.slice(0, CELL)}…` : s;
};

/**
 * @param {{title:string, activeSheet?:string, selection?:string|null,
 *   sheets:{name:string, sheetId:number, rows:number, cols:number, header:string[], sample:string[][]}[]}} wb
 */
export function formatWorkbook(wb) {
  const lines = [
    `Spreadsheet "${wb.title}" has ${wb.sheets.length} sheets.` +
      (wb.activeSheet ? ` Active sheet: "${wb.activeSheet}".` : '') +
      (wb.selection ? ` Selected: ${wb.selection}.` : ''),
  ];
  let used = lines[0].length;
  for (let i = 0; i < wb.sheets.length; i++) {
    const s = wb.sheets[i];
    const block = [];
    if (!s.rows || !s.cols) block.push(`- "${s.name}" (sheetId ${s.sheetId}): empty`);
    else {
      const cols = (s.header || []).slice(0, MAX_COLS).map((h, c) => `${indexToCol(c)}=${clip(h) || '(blank)'}`);
      block.push(`- "${s.name}" (sheetId ${s.sheetId}): ${s.rows} rows x ${s.cols} columns. Columns: ${cols.join(', ')}${s.cols > MAX_COLS ? ', …' : ''}`);
      (s.sample || []).forEach((row, r) => block.push(`  row ${r + 2}: ${row.slice(0, MAX_COLS).map(clip).join(' | ')}`));
    }
    const text = block.join('\n');
    if (used + text.length + 1 > MAX_CHARS - 60) {
      lines.push(`(${wb.sheets.length - i} more sheets not shown; use get_spreadsheet_info to list them)`);
      break;
    }
    lines.push(text);
    used += text.length + 1;
  }
  return lines.join('\n');
}

/** Changes when sheets, sizes or headers change, so the full summary is re-sent only when useful. */
export function workbookSignature(wb) {
  return JSON.stringify([wb.title, wb.sheets.map((s) => [s.name, s.rows, s.cols, (s.header || []).join('\u0001')])]);
}
