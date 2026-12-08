import type { Item } from '../../../constants/models';
import { normalizeItemName } from '../../../lib/quickAddItems';
import {
  REQUIRED_FIELDS,
  type ColumnMapping, type ImportEntity, type ImportField, type ImportIssue, type ImportMode,
  type ImportOptions, type ImportPreview, type ImportedExpense, type ImportedLine,
  type ImportedVoucher, type ImportTaxType, type ParsedSheet, type PayMode,
} from './import.types';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// ───────────── Fields shown on the mapping screen ─────────────
export const FIELD_LABELS: Record<ImportField, string> = {
  invoiceNumber: 'Invoice no.', date: 'Date', partyName: 'Party name', partyNumber: 'Party mobile',
  partyAddress: 'Party address', partyGstin: 'Party GSTIN', placeOfSupply: 'Place of supply',
  billDiscount: 'Bill discount', roundOff: 'Round off', narration: 'Narration', totalAmount: 'Bill total',
  paidCash: 'Paid · Cash', paidUpi: 'Paid · UPI', paidCard: 'Paid · Card', dueAmount: 'Due amount',
  taxType: 'Tax type', taxAmount: 'Tax amount (GST)', itemName: 'Item name', barcode: 'Barcode / item code', quantity: 'Quantity',
  unit: 'Unit', mrp: 'MRP', rate: 'Rate', discountPct: 'Discount %', discount2Pct: 'Discount 2 %',
  taxPct: 'Tax %', hsn: 'HSN / SAC', lineAmount: 'Line amount',
  expenseName: 'Expense name', expenseAmount: 'Expense amount', expenseMode: 'Paid from (mode)',
};

const HEADER_FIELDS: ImportField[] = [
  'invoiceNumber', 'date', 'partyName', 'partyNumber', 'partyAddress', 'partyGstin', 'placeOfSupply',
  'taxType', 'billDiscount', 'roundOff', 'narration', 'totalAmount', 'paidCash', 'paidUpi', 'paidCard', 'dueAmount',
];
const LINE_FIELDS: ImportField[] = [
  'itemName', 'barcode', 'quantity', 'unit', 'mrp', 'rate', 'discountPct', 'discount2Pct', 'taxPct', 'hsn',
];
const EXPENSE_FIELDS: ImportField[] = ['date', 'expenseName', 'expenseAmount', 'expenseMode', 'narration', 'partyName'];

export const fieldsFor = (entity: ImportEntity, mode: ImportMode): ImportField[] =>
  entity === 'expense' ? EXPENSE_FIELDS : mode === 'itemwise' ? [...HEADER_FIELDS, ...LINE_FIELDS] : [...HEADER_FIELDS, 'taxAmount'];

export const missingRequired = (mapping: ColumnMapping, entity: ImportEntity, mode: ImportMode): string[] => {
  const used = new Set(Object.values(mapping).filter(Boolean) as ImportField[]);
  return (REQUIRED_FIELDS[`${entity}:${entity === 'expense' ? 'summary' : mode}`] ?? [])
    .filter(f => !used.has(f)).map(f => FIELD_LABELS[f]);
};

// ───────────── Auto-suggest columns from header names ─────────────
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// Order matters: expense fields come first, only fields allowed for the entity are used.
const ALIASES: [ImportField, string[]][] = [
  ['expenseName', ['expense', 'expense name', 'expense head', 'title', 'category', 'particulars', 'description', 'name']],
  ['expenseAmount', ['amount', 'expense amount', 'total']],
  ['expenseMode', ['mode', 'payment mode', 'paid from', 'paid by']],
  ['invoiceNumber', ['invoice no', 'invoice number', 'invoice', 'bill no', 'bill number', 'voucher no', 'voucher number', 'inv no', 'ref no']],
  ['date', ['date', 'invoice date', 'bill date', 'voucher date']],
  ['partyNumber', ['phone', 'mobile', 'mobile no', 'phone number', 'mobile number', 'contact', 'contact no', 'party mobile', 'customer mobile']],
  ['partyName', ['party name', 'party', 'customer name', 'customer', 'supplier name', 'supplier', 'ledger', 'account name', 'name']],
  ['partyAddress', ['address', 'party address']],
  ['partyGstin', ['gstin', 'gst no', 'gst number', 'party gstin']],
  ['placeOfSupply', ['place of supply', 'state']],
  ['taxType', ['tax type']],
  ['taxAmount', ['tax amount', 'gst amount', 'total tax', 'tax amt', 'total gst']],
  ['billDiscount', ['bill discount', 'extra discount', 'additional discount']],
  ['roundOff', ['round off', 'roundoff', 'round']],
  ['narration', ['narration', 'remarks', 'remark', 'notes', 'note']],
  ['totalAmount', ['total', 'total amount', 'amount', 'bill amount', 'invoice amount', 'grand total', 'net amount']],
  ['paidCash', ['cash', 'paid cash', 'cash received']],
  ['paidUpi', ['upi', 'paid upi']],
  ['paidCard', ['card', 'paid card']],
  ['dueAmount', ['due', 'due amount', 'balance', 'pending', 'outstanding']],
  ['itemName', ['item name', 'item', 'product', 'product name', 'particulars', 'description']],
  ['barcode', ['barcode', 'item code', 'sku', 'code']],
  ['quantity', ['qty', 'quantity', 'billed quantity']],
  ['unit', ['unit', 'uom']],
  ['mrp', ['mrp']],
  ['rate', ['rate', 'price', 'unit price', 'item rate', 'sale price', 'selling price', 'purchase price', 'purchase rate']],
  ['discountPct', ['discount', 'discount %', 'disc %', 'disc', 'discount percent']],
  ['discount2Pct', ['discount 2', 'discount 2 %', 'disc 2']],
  ['taxPct', ['tax', 'tax %', 'gst %', 'gst', 'tax rate', 'gst rate']],
  ['hsn', ['hsn', 'hsn code', 'hsn/sac', 'sac']],
];

export function suggestMapping(headers: string[], entity: ImportEntity, mode: ImportMode): ColumnMapping {
  const allowed = new Set(fieldsFor(entity, mode));
  const used = new Set<ImportField>();
  const out: ColumnMapping = {};
  headers.forEach(h => {
    const key = norm(h);
    const hit = ALIASES.find(([f, al]) => allowed.has(f) && !used.has(f) && al.some(a => norm(a) === key));
    if (hit) used.add(hit[0]);
    out[h] = hit ? hit[0] : null;
  });
  return out;
}

// ───────────── Value parsers ─────────────
export const parseNumber = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if (!t) return undefined;
  const neg = /^\(.*\)$/.test(t);
  const s = t.replace(/^\((.*)\)$/, '$1').replace(/^rs\.?/i, '').replace(/[₹,%\s]/g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return undefined;
  return neg ? -n : n;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const mkDate = (y: number, m: number, d: number): Date | null => {
  const yy = y < 100 ? 2000 + y : y;
  const dt = new Date(yy, m - 1, d, 12, 0, 0); // noon: no timezone day-shift
  return dt.getFullYear() === yy && dt.getMonth() === m - 1 && dt.getDate() === d ? dt : null;
};

export function parseDate(raw: string, fmt: ImportOptions['dateFormat']): Date | null {
  const s = (raw || '').trim();
  if (!s) return null;
  // Excel serial number (e.g. 45292)
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 80000) {
      const u = new Date(Math.round((n - 25569) * 86400000));
      return mkDate(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate());
    }
  }
  if (fmt === 'excel-serial') return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return mkDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]*(\d{2,4})/);
  if (m) {
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mi >= 0) return mkDate(+m[3], mi + 1, +m[1]);
  }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) return fmt === 'MM/DD/YYYY' ? mkDate(+m[3], +m[1], +m[2]) : mkDate(+m[3], +m[2], +m[1]);
  return null;
}

/** 10-digit mobile (drops +91 / spaces). invalid = something was typed but it is not a valid number. */
const parsePhone = (raw: string): { phone: string; invalid: boolean } => {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return { phone: '', invalid: false };
  const last10 = digits.length > 10 ? digits.slice(-10) : digits;
  return last10.length === 10 ? { phone: last10, invalid: false } : { phone: '', invalid: true };
};

const parsePayMode = (raw: string, map?: Record<string, string>): PayMode | undefined => {
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  const mapped = (map?.[s] ?? s).toLowerCase();
  if (/upi|gpay|google pay|phonepe|paytm|bhim/.test(mapped)) return 'upi';
  if (/card|debit|credit|pos/.test(mapped)) return 'card';
  return 'cash';
};

const parseTaxType = (raw: string): ImportTaxType | undefined => {
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  if (s.includes('incl')) return 'inclusive';
  if (s.includes('excl')) return 'exclusive';
  if (/exempt|none|nil|no tax/.test(s)) return 'exempt';
  return undefined;
};

const calcLine = (qty: number, rate: number, d1: number, d2: number, taxPct: number, taxType: ImportTaxType) => {
  const netUnit = rate * (1 - d1 / 100) * (1 - d2 / 100);
  const base = round2(netUnit * qty);
  if (taxType === 'exempt' || taxPct <= 0) return { netUnit, taxable: base, tax: 0, amount: base };
  if (taxType === 'inclusive') {
    const taxable = round2(base / (1 + taxPct / 100));
    return { netUnit, taxable, tax: round2(base - taxable), amount: base };
  }
  const tax = round2((base * taxPct) / 100);
  return { netUnit, taxable: base, tax, amount: round2(base + tax) };
};

// ───────────── Main: sheet + mapping -> preview (nothing is written here) ─────────────
export function buildPreview(
  sheet: ParsedSheet,
  mapping: ColumnMapping,
  options: ImportOptions,
  catalogue: Item[],
): ImportPreview {
  const issues: ImportIssue[] = [];
  const colOf: Partial<Record<ImportField, string>> = {};
  Object.entries(mapping).forEach(([col, f]) => { if (f && !colOf[f]) colOf[f] = col; });
  const isMapped = (f: ImportField) => !!colOf[f];
  const cell = (row: ParsedSheet['rows'][number], f: ImportField): string => {
    const c = colOf[f];
    const v = c ? (row.cells[c] ?? '') : '';
    return v !== '' ? v : (options.fixedValues[f] ?? '');
  };

  // ── Expenses ──
  if (options.entity === 'expense') {
    const expenses: ImportedExpense[] = [];
    for (const row of sheet.rows) {
      const date = parseDate(cell(row, 'date'), options.dateFormat);
      const name = cell(row, 'expenseName').trim();
      const amount = parseNumber(cell(row, 'expenseAmount'));
      if (!date) { issues.push({ rowNumber: row.rowNumber, field: 'date', severity: 'error', message: 'Missing or invalid date' }); continue; }
      if (!name) { issues.push({ rowNumber: row.rowNumber, field: 'expenseName', severity: 'error', message: 'Expense name is missing' }); continue; }
      if (amount === undefined || amount <= 0) { issues.push({ rowNumber: row.rowNumber, field: 'expenseAmount', severity: 'error', message: 'Amount must be a number above 0' }); continue; }
      expenses.push({
        date, name, amount: round2(amount),
        mode: parsePayMode(cell(row, 'expenseMode'), options.valueMaps.expenseMode) ?? options.defaultPayMode,
        narration: cell(row, 'narration').trim() || undefined,
        partyName: cell(row, 'partyName').trim() || undefined,
        sourceRows: [row.rowNumber],
      });
    }
    return { vouchers: [], expenses, issues, duplicates: [], totals: { count: expenses.length, amount: round2(expenses.reduce((s, e) => s + e.amount, 0)) } };
  }

  // ── Catalogue lookup (itemwise) ──
  const byCode = new Map<string, Item>();
  const byName = new Map<string, Item>();
  catalogue.forEach(it => {
    const a = it as any;
    [a.barcode, a.id].forEach(c => { if (c) byCode.set(String(c).trim().toLowerCase(), it); });
    byName.set(normalizeItemName(it.name), it);
  });

  // ── Group rows into bills ──
  type Group = { key: string; rows: ParsedSheet['rows'] };
  const groups = new Map<string, Group>();
  for (const row of sheet.rows) {
    const date = parseDate(cell(row, 'date'), options.dateFormat);
    if (!date) { issues.push({ rowNumber: row.rowNumber, field: 'date', severity: 'error', message: 'Missing or invalid date' }); continue; }
    const inv = cell(row, 'invoiceNumber').trim();
    const party = (cell(row, 'partyNumber').trim() || cell(row, 'partyName').trim()).toLowerCase();
    // summary: one row = one bill. itemwise: same invoice no. + date + party = one bill.
    const key = options.mode === 'summary' ? `r${row.rowNumber}` : `${inv}|${date.toDateString()}|${party}`;
    const g = groups.get(key);
    if (g) g.rows.push(row); else groups.set(key, { key, rows: [row] });
  }

  const vouchers: ImportedVoucher[] = [];
  groups.forEach(g => {
    const first = (f: ImportField) => {
      for (const r of g.rows) { const v = cell(r, f).trim(); if (v) return v; }
      return '';
    };
    const headRow = g.rows[0].rowNumber;
    let failed = false;
    const fail = (row: number, field: ImportField | undefined, message: string) => {
      failed = true; issues.push({ rowNumber: row, field, severity: 'error', message });
    };
    const warn = (row: number, field: ImportField | undefined, message: string) =>
      issues.push({ rowNumber: row, field, severity: 'warning', message });

    const date = parseDate(first('date'), options.dateFormat)!;
    const taxType = parseTaxType(first('taxType')) ?? options.defaultTaxType;
    const partyName = first('partyName');
    const ph = parsePhone(first('partyNumber'));
    if (ph.invalid) warn(headRow, 'partyNumber', 'Mobile number is not 10 digits, so it was left blank');
    const billDiscount = Math.max(0, parseNumber(first('billDiscount')) ?? 0);

    // ── Lines ──
    const lines: ImportedLine[] = [];
    if (options.mode === 'itemwise') {
      for (const r of g.rows) {
        const rawName = cell(r, 'itemName').trim();
        const code = cell(r, 'barcode').trim();
        const qty = parseNumber(cell(r, 'quantity'));
        const rate = parseNumber(cell(r, 'rate'));
        if (!rawName && !code) { fail(r.rowNumber, 'itemName', 'Item name is missing'); continue; }
        if (qty === undefined || qty <= 0) { fail(r.rowNumber, 'quantity', 'Quantity must be a number above 0'); continue; }
        if (rate === undefined || rate < 0) { fail(r.rowNumber, 'rate', 'Rate is missing or invalid'); continue; }

        const match = (code && byCode.get(code.toLowerCase())) || (rawName ? byName.get(normalizeItemName(rawName)) : undefined) || undefined;
        if (!match && options.onMissingItem === 'skip') {
          fail(r.rowNumber, 'itemName', `Item "${rawName || code}" was not found in your items`); continue;
        }
        const m = match as any;
        const name = match ? String(m.name) : rawName || code;
        const d1 = clamp(parseNumber(cell(r, 'discountPct')) ?? 0, 0, 100);
        const d2 = clamp(parseNumber(cell(r, 'discount2Pct')) ?? 0, 0, 100);
        const taxPct = clamp(parseNumber(cell(r, 'taxPct')) ?? (match ? Number(m.tax ?? m.taxRate) || 0 : 0), 0, 100);
        const mrp = parseNumber(cell(r, 'mrp')) ?? (match && Number(m.mrp) > 0 ? Number(m.mrp) : undefined);
        const c = calcLine(qty, rate, d1, d2, taxPct, taxType);
        const gross = Math.max(mrp ?? 0, rate);
        // Live saves keep Disc1 as "% off MRP": gross * (1 - disc) = rate after the file's discount
        const discountOffGross = gross > 0 ? Math.round((1 - (rate * (1 - d1 / 100)) / gross) * 1000000) / 10000 : 0;
        lines.push({
          productId: match ? String(m.id) : `imp_${normalizeItemName(name).replace(/\s+/g, '_').slice(0, 40)}`,
          name, barcode: match ? String(m.barcode || m.id) : code || undefined,
          quantity: qty, unit: cell(r, 'unit').trim() || (match ? m.unit : undefined),
          mrp, rate, discountPct: d1, discount2Pct: d2, taxPct, hsn: cell(r, 'hsn').trim() || undefined,
          gross, discountOffGross,
          netUnit: c.netUnit, taxableAmount: c.taxable, taxAmount: c.tax, amount: c.amount,
        });
      }
    }
    if (failed) return;

    // ── Totals: same rules as the live save of each module ──
    const fileTotal = parseNumber(first('totalAmount'));
    const isSales = options.entity === 'sales';
    let subtotal: number, totalDiscount: number, taxable: number, tax: number, roundOff: number, totalAmount: number;

    if (options.mode === 'itemwise') {
      const sumAmount = round2(lines.reduce((s, l) => s + l.amount, 0));
      const sumTaxable = lines.reduce((s, l) => s + l.taxableAmount, 0);
      const sumTax = lines.reduce((s, l) => s + l.taxAmount, 0);
      const roundOffCol = parseNumber(first('roundOff'));
      const hasFileTotal = fileTotal !== undefined && fileTotal > 0;
      let expectedTotal: number;

      if (isSales) {
        // Sales: subtotal = tax-exclusive MRP total; bill discount scales taxable + tax (billRatio)
        const exTaxBase = (l: ImportedLine) =>
          taxType === 'inclusive' && (l.taxPct ?? 0) > 0 ? l.gross / (1 + (l.taxPct ?? 0) / 100) : l.gross;
        subtotal = round2(lines.reduce((s, l) => s + exTaxBase(l) * l.quantity, 0));
        const ratio = sumAmount > 0 ? Math.max(0, (sumAmount - billDiscount) / sumAmount) : 1;
        lines.forEach(l => { l.taxableAmount = round2(l.taxableAmount * ratio); l.taxAmount = round2(l.taxAmount * ratio); });
        taxable = round2(sumTaxable * ratio);
        tax = round2(sumTax * ratio);
        totalDiscount = round2(Math.max(0, subtotal - sumTaxable) + billDiscount);
        expectedTotal = round2(taxable + tax);
        totalAmount = hasFileTotal ? round2(fileTotal!)
          : round2(roundOffCol !== undefined ? expectedTotal + roundOffCol : Math.round(expectedTotal));
        roundOff = round2(totalAmount - expectedTotal);
      } else {
        // Purchase: subtotal = taxable total; discount = MRP total - net total; round off is before the bill discount
        subtotal = round2(sumTaxable);
        taxable = subtotal;
        tax = round2(sumTax);
        const grossTotal = lines.reduce((s, l) => s + l.gross * l.quantity, 0);
        const netTotal = lines.reduce((s, l) => s + l.netUnit * l.quantity, 0);
        totalDiscount = round2(Math.max(0, grossTotal - netTotal));
        expectedTotal = round2(sumAmount - billDiscount);
        if (hasFileTotal) {
          totalAmount = round2(fileTotal!);
          roundOff = round2(totalAmount + billDiscount - sumAmount);
        } else {
          roundOff = roundOffCol ?? round2(Math.round(sumAmount) - sumAmount);
          totalAmount = round2(sumAmount + roundOff - billDiscount);
        }
      }
      if (hasFileTotal && Math.abs(totalAmount - expectedTotal) > Math.max(1, expectedTotal * 0.01)) {
        warn(headRow, 'totalAmount', `Bill total differs from the item sum by ₹${Math.abs(totalAmount - expectedTotal).toFixed(2)}`);
      }
    } else {
      if (fileTotal === undefined || fileTotal <= 0) { fail(headRow, 'totalAmount', 'Bill total must be a number above 0'); return; }
      totalAmount = round2(fileTotal);
      roundOff = 0;
      const fileTax = parseNumber(first('taxAmount')) ?? 0;
      if (fileTax > totalAmount) warn(headRow, 'taxAmount', 'Tax amount is more than the bill total, so tax was ignored');
      tax = fileTax > 0 && fileTax <= totalAmount ? round2(fileTax) : 0;   // tax is already inside the bill total
      subtotal = round2(totalAmount - tax + billDiscount);
      taxable = isSales ? round2(totalAmount - tax) : subtotal;
      totalDiscount = isSales ? billDiscount : 0;
    }
    if (totalAmount <= 0) { fail(headRow, 'totalAmount', 'Bill total is 0'); return; }

    // ── Payment split ──
    const paidMapped = isMapped('paidCash') || isMapped('paidUpi') || isMapped('paidCard');
    const dueMapped = isMapped('dueAmount');
    const paid: Record<PayMode, number> = { cash: 0, upi: 0, card: 0 };
    let due = 0;
    if (paidMapped || dueMapped) {
      paid.cash = Math.max(0, parseNumber(first('paidCash')) ?? 0);
      paid.upi = Math.max(0, parseNumber(first('paidUpi')) ?? 0);
      paid.card = Math.max(0, parseNumber(first('paidCard')) ?? 0);
      const paidSum = paid.cash + paid.upi + paid.card;
      due = dueMapped ? Math.max(0, parseNumber(first('dueAmount')) ?? 0) : Math.max(0, totalAmount - paidSum);
      if (!paidMapped) paid[options.defaultPayMode] = Math.max(0, totalAmount - due);
    } else {
      paid[options.defaultPayMode] = totalAmount;
    }
    (Object.keys(paid) as PayMode[]).forEach(k => { paid[k] = round2(paid[k]); });
    due = round2(due);

    // Same rule as the live save: a due bill needs customer name + mobile
    if (due > 0 && (!partyName.trim() || !ph.phone)) {
      fail(headRow, 'partyNumber', 'A bill with a due amount needs the party name and a valid 10-digit mobile');
      return;
    }

    vouchers.push({
      groupKey: g.key, entity: options.entity as 'sales' | 'purchase',
      invoiceNumber: first('invoiceNumber') || undefined, date,
      partyName, partyNumber: ph.phone,
      partyAddress: first('partyAddress') || undefined, partyGstin: first('partyGstin') || undefined,
      placeOfSupply: first('placeOfSupply') || undefined,
      taxType, billDiscount, roundOff, narration: first('narration') || undefined,
      subtotal, totalDiscount, taxableAmount: taxable, taxAmount: tax, totalAmount,
      paid, due, lines, sourceRows: g.rows.map(r => r.rowNumber),
    });
  });

  return {
    vouchers, expenses: [], issues, duplicates: [],
    totals: { count: vouchers.length, amount: round2(vouchers.reduce((s, v) => s + v.totalAmount, 0)) },
  };
}

/** CSV for the "Skipped rows" download (opens fine in Excel). */
export const issuesToCsv = (issues: { rowNumber: number; field?: string; severity: string; message: string }[]) =>
  '\ufeff' + ['Row,Field,Type,Message',
    ...issues.map(i => [i.rowNumber, i.field ?? '', i.severity, `"${i.message.replace(/"/g, '""')}"`].join(','))].join('\n');