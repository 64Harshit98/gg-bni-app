import * as XLSX from 'xlsx';
import type { ParsedSheet } from './import.types';

export const MAX_IMPORT_ROWS = 5000;

const cellToString = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${v.getFullYear()}-${m}-${d}`;
  }
  return String(v).trim();
};

/** Reads the first sheet of an .xlsx / .xls / .csv file into plain string rows. */
export async function parseSheetFile(file: File): Promise<ParsedSheet> {
  // CSV is read as text (keeps UTF-8 names and phone numbers exactly as typed)
  const isText = /\.(csv|txt)$/i.test(file.name);
  const wb = isText
    ? XLSX.read(await file.text(), { type: 'string', raw: true })
    : XLSX.read(await file.arrayBuffer(), { type: 'array' });

  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error('This file has no sheet to read.');

  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1, raw: true, defval: '', blankrows: true,
  });
  const startRow = XLSX.utils.decode_range(ws['!ref'] ?? 'A1').s.r;

  const headerIdx = grid.findIndex(r => r.some(c => cellToString(c) !== ''));
  if (headerIdx < 0) throw new Error('The file is empty.');

  // Header names: blank -> "Column N", repeated -> "Name (2)"
  const seen = new Map<string, number>();
  const headers = (grid[headerIdx] as unknown[]).map((c, i) => {
    const base = cellToString(c) || `Column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });

  const rows: ParsedSheet['rows'] = [];
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const raw = grid[i] as unknown[];
    const cells: Record<string, string> = {};
    let any = false;
    headers.forEach((h, j) => {
      const s = cellToString(raw[j]);
      if (s) any = true;
      cells[h] = s;
    });
    if (any) rows.push({ rowNumber: startRow + i + 1, cells });
  }

  if (rows.length === 0) throw new Error('No data rows found below the header.');
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new Error(`This file has ${rows.length} rows. Please import up to ${MAX_IMPORT_ROWS} rows at a time.`);
  }
  return { headers, rows };
}