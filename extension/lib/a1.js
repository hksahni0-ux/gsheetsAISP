// A1-notation helpers.

/** @param {string} letters */
export function colToIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** @param {number} index zero-based */
export function indexToCol(index) {
  let s = '';
  let n = index + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** @param {string} ref */
function splitSheet(ref) {
  const bang = ref.lastIndexOf('!');
  if (bang === -1) return { sheet: null, rest: ref };
  let sheet = ref.slice(0, bang);
  if (sheet.startsWith("'") && sheet.endsWith("'")) sheet = sheet.slice(1, -1).replace(/''/g, "'");
  return { sheet, rest: ref.slice(bang + 1) };
}

const CELL_RE = /^([A-Za-z]{1,3})(\d+)$/;

/**
 * Parse a bounded A1 reference (cell or rectangle). Zero-based indexes.
 * @param {string} ref
 */
export function parseA1(ref) {
  const { sheet, rest } = splitSheet(ref.trim());
  const [a, b = a] = rest.split(':');
  const ma = a.match(CELL_RE);
  const mb = b.match(CELL_RE);
  if (!ma || !mb) throw new Error(`Not a bounded A1 range: ${ref}`);
  return {
    sheet,
    startRow: Number(ma[2]) - 1,
    startCol: colToIndex(ma[1]),
    endRow: Number(mb[2]) - 1,
    endCol: colToIndex(mb[1]),
  };
}

/** @param {string} name */
export function quoteSheetName(name) {
  return /^[A-Za-z0-9_]+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

/** Sheet prefix of a reference exactly as written ("" if none). @param {string} ref */
export function sheetPrefix(ref) {
  const bang = ref.lastIndexOf('!');
  return bang === -1 ? '' : ref.slice(0, bang + 1);
}

/**
 * Range covering the start cell of `ref` plus the dimensions of `values`.
 * @param {string} ref
 * @param {unknown[][]} values
 */
export function rangeForValues(ref, values) {
  const prefix = sheetPrefix(ref);
  const startPart = ref.slice(prefix.length).split(':')[0];
  const { startRow, startCol } = parseA1(startPart);
  const rows = Math.max(values.length, 1);
  const cols = Math.max(1, ...values.map((r) => r.length));
  const start = `${indexToCol(startCol)}${startRow + 1}`;
  const end = `${indexToCol(startCol + cols - 1)}${startRow + rows}`;
  return `${prefix}${start}:${end}`;
}

/**
 * @param {unknown[][]} values
 * @param {number} rows
 * @param {number} cols
 */
export function padGrid(values, rows, cols) {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => values[r]?.[c] ?? ''));
}

/**
 * Parse any A1 form: "B2:D5", "A:C", "1:3", "A2:D" (open-ended), "C3", or a bare sheet name.
 * Indexes are zero-based; ends are exclusive; null means unbounded.
 * @param {string} ref
 */
export function parseRangeLoose(ref) {
  const trimmed = ref.trim();
  const bang = trimmed.lastIndexOf('!');
  let sheet = null;
  let rest = trimmed;
  if (bang !== -1) {
    sheet = trimmed.slice(0, bang);
    rest = trimmed.slice(bang + 1);
  }
  if (sheet && sheet.startsWith("'") && sheet.endsWith("'")) sheet = sheet.slice(1, -1).replace(/''/g, "'");
  const part = /^([A-Za-z]{1,3})?(\d+)?$/;
  const [a, b = a] = rest.split(':');
  const ma = a.match(part);
  const mb = b.match(part);
  const valid = ma && mb && (ma[1] || ma[2]) && (mb[1] || mb[2]);
  if (!valid) {
    if (bang === -1 && rest) return { sheet: rest.replace(/^'|'$/g, '').replace(/''/g, "'"), startRow: null, endRow: null, startCol: null, endCol: null };
    throw new Error(`Not a valid A1 range: ${ref}`);
  }
  return {
    sheet,
    startRow: ma[2] ? Number(ma[2]) - 1 : null,
    endRow: mb[2] ? Number(mb[2]) : null,
    startCol: ma[1] ? colToIndex(ma[1]) : null,
    endCol: mb[1] ? colToIndex(mb[1]) + 1 : null,
  };
}
