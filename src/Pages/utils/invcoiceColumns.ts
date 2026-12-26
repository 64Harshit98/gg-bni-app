export type ColKey =
  | 'sno' | 'image' | 'name' | 'hsn' | 'qty' | 'unit' | 'price' | 'salePrice'
  | 'discount' | 'billDisc' | 'taxable' | 'taxRate' | 'taxAmt' | 'points' | 'amount';

export interface ColDef {
  key: ColKey;
  label: string;
  description: string;
  mandatory?: boolean;  // cannot be turned off
  taxOnly?: boolean;    // exists only on GST bills (hidden for estimate / exempt)
  a4Only?: boolean;     // A5 never prints it
  defaultOn: boolean;
}

// Order here = order printed on the bill
export const COLUMN_DEFS: ColDef[] = [
  { key: 'sno', label: 'S.N.', description: 'Serial number', mandatory: true, defaultOn: true },
  { key: 'image', label: 'Image', description: 'Controlled by "Show item photos"', defaultOn: false },
  { key: 'name', label: 'Items', description: 'Item name and add-ons', mandatory: true, defaultOn: true },
  { key: 'hsn', label: 'HSN', description: 'HSN / SAC code', a4Only: true, defaultOn: true },
  { key: 'qty', label: 'Qty', description: 'Quantity', mandatory: true, defaultOn: true },
  { key: 'unit', label: 'Unit', description: 'PCS, KG, BOX...', a4Only: true, defaultOn: true },
  { key: 'price', label: 'MRP', description: 'MRP / list price', defaultOn: true },
  { key: 'salePrice', label: 'Sale Price', description: 'Rate per unit after discount, before tax', defaultOn: false },
  { key: 'discount', label: 'Discount', description: 'Item discount (Disc1 + Disc2)', defaultOn: true },
  { key: 'billDisc', label: 'Bill Disc.', description: 'Share of the bill-level discount', a4Only: true, defaultOn: true },
  { key: 'taxable', label: 'Subtotal', description: 'Taxable amount', taxOnly: true, a4Only: true, defaultOn: true },
  { key: 'taxRate', label: 'GST %', description: 'Tax rate', taxOnly: true, defaultOn: true },
  { key: 'taxAmt', label: 'GST Amt', description: 'Tax amount', taxOnly: true, defaultOn: true },
  { key: 'points', label: 'Points', description: 'Loyalty points earned on this item', a4Only: true, defaultOn: true },
  { key: 'amount', label: 'Amount', description: 'Line total', mandatory: true, defaultOn: true },
];

// Columns the A5 bill can print
export const A5_COLUMNS: ColKey[] = [
  'sno', 'image', 'name', 'qty', 'price', 'salePrice', 'discount', 'taxRate', 'taxAmt', 'amount',
];

export type PdfColumns = Partial<Record<ColKey, boolean>>;

export type PdfColumnLabels = Partial<Record<ColKey, string>>;
export const MAX_LABEL_LENGTH = 14;
// GST / IGST headings depend on the place of supply, so they cannot be renamed
export const NON_RENAMABLE: ColKey[] = ['taxRate', 'taxAmt'];

// Built-in PDF fonts print only basic English characters reliably
export const cleanLabel = (value: string) =>
  value.replace(/[^\x20-\x7E]/g, '').slice(0, MAX_LABEL_LENGTH);

/** Only the custom names that are actually filled in. */
export const normalizeLabels = (saved?: PdfColumnLabels | null): PdfColumnLabels => {
  const out: PdfColumnLabels = {};
  COLUMN_DEFS.forEach(c => {
    const value = saved?.[c.key];
    if (NON_RENAMABLE.includes(c.key) || typeof value !== 'string') return;
    const text = cleanLabel(value).trim();
    if (text) out[c.key] = text;
  });
  return out;
};

/** For Firestore: merge:true keeps old map keys, so a cleared name must be saved as ''. */
export const serializeLabels = (saved?: PdfColumnLabels | null): PdfColumnLabels => {
  const custom = normalizeLabels(saved);
  const out: PdfColumnLabels = {};
  COLUMN_DEFS.forEach(c => {
    if (!NON_RENAMABLE.includes(c.key)) out[c.key] = custom[c.key] || '';
  });
  return out;
};

export const applyColumnLabels = (
  defaults: Record<string, string>,
  saved?: PdfColumnLabels | null,
  hasZeroMrp: boolean = false
): Record<string, string> => {
  const custom = normalizeLabels(saved);
  const out: Record<string, string> = { ...defaults, ...custom };
  // Without MRP, the price column shows the sale price
  if (hasZeroMrp) out.price = custom.salePrice || defaults.price;
  return out;
};

/** Full record with defaults filled in; mandatory columns are always true. */
export const normalizeColumns = (saved?: PdfColumns | null): Record<ColKey, boolean> => {
  const out = {} as Record<ColKey, boolean>;
  COLUMN_DEFS.forEach(c => {
    out[c.key] = c.mandatory ? true : (saved?.[c.key] ?? c.defaultOn);
  });
  return out;
};

export const resolveVisibleColumns = (
  saved: PdfColumns | undefined | null,
   ctx: { showTaxColumns: boolean; showImages: boolean; hasZeroMrp: boolean; showPoints?: boolean; showBillDisc?: boolean; allowed?: ColKey[] }
): ColKey[] => {
  const cols = normalizeColumns(saved);
  return COLUMN_DEFS.filter(c => {
    if (ctx.allowed && !ctx.allowed.includes(c.key)) return false;   // A5 allow-list
    if (c.key === 'image') return ctx.showImages;                    // existing photo toggle
    if (c.taxOnly && !ctx.showTaxColumns) return false;              // estimate / exempt bills
    if (c.key === 'salePrice' && ctx.hasZeroMrp) return false;       // price column is already "Sale Price"
       if (c.key === 'points') return !!ctx.showPoints && cols.points;
    if (c.key === 'billDisc' && ctx.showBillDisc === false) return false;   // bill me bill discount nahi hai
    return cols[c.key];
  }).map(c => c.key);
};
// A4 pe itne se zyada columns nahi (Items ka naam aur numbers cramped ho jaate hain).
// Thermal ki tarah: limit poori ho to baaki chips disabled.
export const MAX_A4_COLUMNS = 13;

/** Kitne columns on hain (image gina nahi jaata, wo "Show item photos" se control hota hai). */
export const countColumns = (cols: Record<ColKey, boolean>): number =>
  COLUMN_DEFS.filter(c => c.key !== 'image' && cols[c.key]).length;

export const COLUMN_PRESETS: { id: string; label: string; desc: string; cols: PdfColumns }[] = [
  {
    id: 'simple', label: 'Simple', desc: 'Short bill, only the basics',
    cols: { hsn: false, unit: false, price: true, salePrice: false, discount: true, billDisc: false, taxable: false, taxRate: true, taxAmt: true },
  },
  {
    id: 'standard', label: 'Standard', desc: 'Same as the default bill',
    cols: {},   // normalizeColumns fills in the defaults
  },
  {
    id: 'detailed', label: 'Detailed', desc: 'With Sale Price (Bill Disc. off to fit the page)',
    cols: { hsn: true, unit: true, price: true, salePrice: true, discount: true, billDisc: false, taxable: true, taxRate: true, taxAmt: true, points: true },
  },
];
// Columns the thermal receipt can print
export const THERMAL_COLUMNS: ColKey[] = ['name', 'qty', 'price', 'salePrice', 'discount', 'amount'];

// Optional thermal columns: the 2-inch roll fits 1 of them, the 3-inch roll fits 2
export const THERMAL_OPTIONAL: ColKey[] = ['price', 'salePrice', 'discount'];
export const thermalLimit = (paperWidthMm: number): number => (paperWidthMm >= 80 ? 2 : 1);

/** Optional thermal columns that are on (default: MRP only), cut down to the roll's limit. */
export const thermalPicks = (saved?: PdfColumns | null, limit: number = 99): ColKey[] =>
  THERMAL_OPTIONAL.filter(k => saved?.[k] ?? k === 'price').slice(0, limit);

/** Record to store in settings (not cut down, so switching 2-inch <-> 3-inch keeps the choices). */
export const normalizeThermalColumns = (saved?: PdfColumns | null): PdfColumns => {
  const picks = thermalPicks(saved);
  return { price: picks.includes('price'), salePrice: picks.includes('salePrice'), discount: picks.includes('discount') };
};

/** Columns printed on a thermal receipt, in order. */
export const resolveThermalColumns = (
  saved: PdfColumns | undefined | null,
  ctx: { paperWidth: number; hasZeroMrp: boolean }
): ColKey[] => {
  let picks = thermalPicks(saved);
  // price column is already labelled "Sale Price" when some item has no MRP
  if (ctx.hasZeroMrp && picks.includes('price')) picks = picks.filter(k => k !== 'salePrice');
  picks = picks.slice(0, thermalLimit(ctx.paperWidth));
  return ['name', 'qty', ...picks, 'amount'];
};

export type ExtraKey = 'paymentMethods' | 'creditNote' | 'balance' | 'creditBalance' | 'loyalty' | 'pointsTotal' | 'totalDiscount';
export type BillFormat = 'A4' | 'A5' | 'THERMAL';

export interface ExtraDef {
  key: ExtraKey;
  label: string;
  description: string;
  formats: BillFormat[];   // bill sizes where this row can print
  defaultOn: boolean;
}

export const EXTRA_DEFS: ExtraDef[] = [
  { key: 'paymentMethods', label: 'Payment methods', description: '"Paid via Cash / UPI" lines next to the paid amount', formats: ['A4'], defaultOn: true },
  { key: 'creditNote', label: 'Credit note rows', description: '"Paid via Credit Note" and "Credit Note Issued" rows', formats: ['A4'], defaultOn: true },
  { key: 'balance', label: 'Previous & total due', description: 'Previous balance and total balance due of the customer', formats: ['A4', 'THERMAL'], defaultOn: true },
  { key: 'creditBalance', label: 'Credit note balance', description: "Customer's unused credit note balance", formats: ['A4'], defaultOn: true },
  { key: 'loyalty', label: 'Loyalty points', description: 'Points earned / used on this bill', formats: ['A4', 'A5', 'THERMAL'], defaultOn: true },
    { key: 'pointsTotal',    label: 'Total item points',   description: '"Total Points Earned" row, sum of the Points column',           formats: ['A4', 'A5'], defaultOn: true },
  { key: 'totalDiscount', label: 'Total discount', description: 'Total discount given on this bill, printed above the sub total', formats: ['THERMAL'], defaultOn: false },
];

export type PdfExtras = Partial<Record<ExtraKey, boolean>>;

/** Full record; every extra defaults to ON (same as the bill today). */
export const normalizeExtras = (saved?: PdfExtras | null): Record<ExtraKey, boolean> => {
  const out = {} as Record<ExtraKey, boolean>;
  EXTRA_DEFS.forEach(d => { out[d.key] = saved?.[d.key] ?? d.defaultOn; });
  return out;
};