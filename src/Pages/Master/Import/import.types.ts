// Shared types for Excel/CSV voucher import (Sales, Purchase, Expense).
// Field names follow SalesInvoice / PurchaseDocumentData so the writer can map 1:1.

export type ImportEntity = 'sales' | 'purchase' | 'expense';

// summary  = one row per bill, no items (party ledger / due only)
// itemwise = one row per item line, grouped into bills
export type ImportMode = 'summary' | 'itemwise';

export type PayMode = 'cash' | 'upi' | 'card';

/** Every field a user can map an Excel column to. */
export type ImportField =
  // bill header
  | 'invoiceNumber' | 'date' | 'partyName' | 'partyNumber'
  | 'partyAddress' | 'partyGstin' | 'placeOfSupply'
  | 'billDiscount' | 'roundOff' | 'narration' | 'totalAmount'
  | 'paidCash' | 'paidUpi' | 'paidCard' | 'dueAmount'
    | 'taxType'                       // inclusive / exclusive / exempt (purchase: billTaxType)
  | 'taxAmount'                     // summary mode: total GST already inside the bill total
  // item line (itemwise mode only)
  | 'itemName' | 'barcode' | 'quantity' | 'unit'
  | 'mrp' | 'rate' | 'discountPct' | 'discount2Pct' | 'taxPct' | 'hsn' | 'lineAmount'
  // expense
  | 'expenseName' | 'expenseAmount' | 'expenseMode';

export type ImportTaxType = 'inclusive' | 'exclusive' | 'exempt';

/** Mandatory fields per entity + mode. Mapping screen blocks "Next" until these are mapped. */
export const REQUIRED_FIELDS: Record<string, ImportField[]> = {
  'sales:summary': ['date', 'totalAmount'],
  'sales:itemwise': ['date', 'itemName', 'quantity', 'rate'],
  'purchase:summary': ['date', 'totalAmount'],
  'purchase:itemwise': ['date', 'itemName', 'quantity', 'rate'],
  'expense:summary': ['date', 'expenseName', 'expenseAmount'],
};

/** column header in the file -> our field (or null = ignore this column) */
export type ColumnMapping = Record<string, ImportField | null>;

/** Raw parsed sheet: headers + rows as plain strings (rowNumber = Excel row, 1-based incl. header). */
export interface ParsedSheet {
  headers: string[];
  rows: { rowNumber: number; cells: Record<string, string> }[];
}

/** User choices that are not columns (Tally-style fixed values / defaults). */
export interface ImportOptions {
  entity: ImportEntity;
  mode: ImportMode;
  dateFormat: 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD' | 'excel-serial';
  defaultPayMode: PayMode;          // used when no paid column is mapped (bill treated as fully paid)
  defaultTaxType: ImportTaxType;
  fixedValues: Partial<Record<ImportField, string>>; // e.g. { expenseMode: 'cash' }
  valueMaps: Partial<Record<ImportField, Record<string, string>>>; // e.g. paid mode "Rokad" -> "cash"
    onMissingItem: 'keep' | 'skip';      // item not in catalogue: keep as a name-only line, or skip the whole bill
}

export interface ImportedLine {
  productId: string;                // catalogue item id (barcode) or "imp_<name>" when not matched
  name: string;
  barcode?: string;
  quantity: number;
  unit?: string;
  mrp?: number;
  rate: number;
  discountPct?: number;
  discount2Pct?: number;
  taxPct?: number;
  hsn?: string;
    // computed by the engine
  gross: number;                    // max(MRP, rate): the base that "discount %" is measured from
  discountOffGross: number;         // discount % expressed off `gross` (how Sales/Purchase save it)
  netUnit: number;
  taxableAmount: number;
  taxAmount: number;
  amount: number;
}

export interface ImportedVoucher {
  groupKey: string;                 // invoiceNumber + date + party
  entity: 'sales' | 'purchase';
  invoiceNumber?: string;
  date: Date;
  partyName: string;
  partyNumber: string;
  partyAddress?: string;
  partyGstin?: string;
  placeOfSupply?: string;
  taxType: ImportTaxType;
  billDiscount: number;
  roundOff: number;
  narration?: string;
    subtotal: number;
  totalDiscount: number;
  taxableAmount: number;
  taxAmount: number;
  totalAmount: number;
  paid: Record<PayMode, number>;
  due: number;
  lines: ImportedLine[];            // empty in summary mode
  sourceRows: number[];
}

export interface ImportedExpense {
  date: Date;
  name: string;
  amount: number;
  mode: PayMode;
  narration?: string;
  partyName?: string;
  sourceRows: number[];
}

/** Row that could not be imported. Message is shown to the user, so English. */
export interface ImportIssue {
  rowNumber: number;
  field?: ImportField;
  severity: 'error' | 'warning';    // error = bill/row skipped, warning = imported anyway
  message: string;
}

export interface ImportDuplicate {
  groupKey: string;
  invoiceNumber: string;
  reason: 'exists' | 'repeated-in-file';
}

export interface ImportPreview {
  vouchers: ImportedVoucher[];
  expenses: ImportedExpense[];
  issues: ImportIssue[];            // downloadable as "skipped rows" file
   duplicates: ImportDuplicate[];    // filled by findDuplicates() in importWriter.ts
  totals: { count: number; amount: number };
}