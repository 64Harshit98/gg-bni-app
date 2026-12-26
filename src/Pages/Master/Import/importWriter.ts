import { collection, doc, getDoc, runTransaction, serverTimestamp, setDoc, Timestamp, writeBatch } from 'firebase/firestore';
import { db } from '../../../lib/Firebase';
import { getFinancialYear, nextNumberFromCounter } from '../../../UseComponents/InvoiceCounter';
import { clearSalesReportCache } from '../../Reports/SalesReportComponents/salesReportCache';
import { clearPurchaseReportCache } from '../../Reports/PurchaseReportComponents/purchaseReportCache';
import { clearExpenseRangeCache, EXPENSE_CATEGORIES, EXPENSE_PAID_FROM } from '../../../Pages/Reports/ExpenseReport/expenseRangeCache';
import { getPartyDocId } from '../../../constants/customerSource';
import type { ImportDuplicate, ImportedExpense, ImportedVoucher } from './import.types';

export interface WriteContext {
  companyId: string;
  uid: string;
  userName: string;
  voucherName?: string;      // "Sales" / "Purchase" from settings
  batchId: string;
}
export interface WriteResult {
  saved: number;
  skipped: { label: string; reason: string }[];
  batchId: string;
}

export const newBatchId = () => `imp_${Date.now().toString(36)}`;

// Removes undefined (Firestore rejects it) and NaN
const sanitize = (v: any): any => {
  if (Array.isArray(v)) return v.map(sanitize);
  if (v && typeof v === 'object' && !(v instanceof Date) && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, sanitize(x)]));
  }
  if (typeof v === 'number' && Number.isNaN(v)) return 0;
  return v;
};

// Registry key = financial year + invoice number (same idea as the live save).
// Current-FY bills use getFinancialYear() so they share the live series; older FYs get their own key,
// so INV-1 of 2024 never blocks INV-1 of 2025.
const fyLabel = (d: Date) => {
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
};
const registryKey = (invoiceNumber: string, date: Date) =>
  encodeURIComponent(`${fyLabel(date) === fyLabel(new Date()) ? getFinancialYear() : `IMPORT_${fyLabel(date)}`}_${invoiceNumber}`);

const regCol = (e: 'sales' | 'purchase') => (e === 'sales' ? 'salesInvoiceRegistry' : 'purchaseInvoiceRegistry');
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// ───────────── Pre-check (used by the preview step) ─────────────
export async function findDuplicates(companyId: string, vouchers: ImportedVoucher[]): Promise<ImportDuplicate[]> {
  const out: ImportDuplicate[] = [];
  const seen = new Set<string>();
  for (const v of vouchers) {
    const no = v.invoiceNumber?.trim();
    if (!no) continue;
    const key = `${v.entity}|${registryKey(no, v.date)}`;
    if (seen.has(key)) { out.push({ groupKey: v.groupKey, invoiceNumber: no, reason: 'repeated-in-file' }); continue; }
    seen.add(key);
    const snap = await getDoc(doc(db, 'companies', companyId, regCol(v.entity), registryKey(no, v.date)));
    if (snap.exists()) out.push({ groupKey: v.groupKey, invoiceNumber: no, reason: 'exists' });
  }
  return out;
}

// ───────────── Document builders (shapes follow SalesInvoice / PurchaseDocumentData) ─────────────
const paymentMethods = (v: ImportedVoucher) => ({ cash: v.paid.cash, upi: v.paid.upi, card: v.paid.card, due: v.due });
const importMeta = (ctx: WriteContext, mode: 'summary' | 'itemwise') => ({
  isImported: true,
  importBatchId: ctx.batchId,
  importMode: mode,
  readOnly: mode === 'itemwise',   // item-wise imported bills are view-only
});

const buildSalesDoc = (v: ImportedVoucher, ctx: WriteContext, invoiceNumber: string) => ({
  // Same shape calculateFinalizedSaleItems saves (no customPrice / isEditable on a saved line)
  items: v.lines.map(l => ({
    id: l.productId, productId: l.productId, name: l.name, barcode: l.barcode ?? '',
    unit: l.unit ?? '', unitMultiplier: 1, packetSize: null,
    quantity: l.quantity, mrp: l.gross, salesPrice: l.rate,
    discount: l.discountOffGross, discountPercentage: l.discountOffGross, discount2: l.discount2Pct ?? 0, // Disc1 is "% off MRP"
    tax: l.taxPct ?? 0, taxRate: l.taxPct ?? 0, taxType: v.taxType === 'exempt' ? 'none' : v.taxType, hsnSac: l.hsn,
    effectiveUnitPrice: r2(l.netUnit), finalPrice: l.amount,   // finalPrice = line total incl. tax
    taxableAmount: l.taxableAmount, taxAmount: l.taxAmount,
    purchasePrice: 0, stock: 0, itemGroupId: '', restockQuantity: 0,
  })),
  subtotal: v.subtotal,
  discount: v.totalDiscount,
  manualDiscount: v.billDiscount,
  revDiscount: 0,
  roundOff: v.roundOff,
  taxableAmount: v.taxableAmount,
  taxAmount: v.taxAmount,
  gstScheme: v.taxAmount > 0 ? 'regular' : 'none',
  taxType: v.taxType === 'exempt' ? 'none' : v.taxType,
  totalAmount: v.totalAmount,
  paymentMethods: paymentMethods(v),
  partyName: v.partyName, partyNumber: v.partyNumber,
  partyAddress: v.partyAddress ?? '', partyGstin: v.partyGstin ?? '',
  placeOfSupply: v.placeOfSupply ?? '', shippingState: '',
  salesmanId: ctx.uid, salesmanName: ctx.userName,
  shippingName: '', shippingNumber: '', shippingAddress: '', shippingGST: '',
  expenses: [], narration: v.narration ?? '', transportDetails: null, customerPricingId: null,
  updatedAt: serverTimestamp(),
  createdAt: v.date, invoiceNumber, userId: ctx.uid, companyId: ctx.companyId,
  voucherName: ctx.voucherName ?? 'Sales',
  ...importMeta(ctx, v.lines.length > 0 ? 'itemwise' : 'summary'),
});

const buildPurchaseDoc = (v: ImportedVoucher, ctx: WriteContext, invoiceNumber: string) => ({
  userId: ctx.uid,
  partyName: v.partyName, partyNumber: v.partyNumber,
  partyAddress: v.partyAddress ?? '', partyGstin: v.partyGstin ?? '',
  placeOfSupply: v.placeOfSupply ?? '',
  invoiceNumber,
  // Same shape formatPurchaseItemsForDB saves (no customPrice / isEditable / originalPurchasePrice)
  items: v.lines.map(l => ({
    id: l.productId, productId: l.productId, name: l.name, barcode: l.barcode ?? '',
    unit: l.unit ?? '', unitMultiplier: 1,
    quantity: l.quantity, mrp: l.gross,
    purchasePrice: r2(l.netUnit),                      // net rate after discounts, like the cart
    purchasediscount: l.discountOffGross, discount: l.discountOffGross, purchasediscount2: l.discount2Pct ?? 0,
    taxRate: l.taxPct ?? 0, taxType: v.taxType, taxAmount: l.taxAmount, taxableAmount: l.taxableAmount,
    finalPrice: l.amount,                              // taxable + tax
    stock: 0,
  })),
  subtotal: v.subtotal,                 // taxable total, as calculatePurchaseTotals               // ⚠️ verify: gross (before discount) like calculatePurchaseTotals?
  totalDiscount: v.totalDiscount,
  taxableAmount: v.taxableAmount,
  taxAmount: v.taxAmount,
  gstScheme: v.taxType === 'exempt' ? 'none' : 'regular',
  taxType: v.taxType,
  roundingOff: v.roundOff,
  manualDiscount: v.billDiscount,
  totalAmount: v.totalAmount,
  paymentMethods: paymentMethods(v),
  createdAt: v.date, companyId: ctx.companyId,
  voucherName: ctx.voucherName ?? 'Purchase',
  ...importMeta(ctx, v.lines.length > 0 ? 'itemwise' : 'summary'),
});
// Creates customers/ or suppliers/ docs so imported parties show up in search suggestions.
// Keyed like the live save (getPartyDocId: 10-digit mobile, else the name), so a party
// with no mobile (fully paid bill, or a mobile that was not 10 digits) gets one too.
// Never overwrites an existing party; balances are not touched (the ledger gets dues
// from the bills). createdAt = the party's earliest imported bill.
async function upsertParties(saved: ImportedVoucher[], companyId: string) {
  const parties = new Map<string, { entity: 'sales' | 'purchase'; name: string; phone: string; first: Date; gstin: string; address: string }>();
  saved.forEach(v => {
    const name = (v.partyName ?? '').trim();
    if (!v.partyNumber && !name) return;
    // Same grouping as the party ledger: by mobile, else by name ignoring case
    const key = `${v.entity}|${v.partyNumber || `name:${name.toLowerCase()}`}`;
    const cur = parties.get(key);
    if (!cur) parties.set(key, {
      entity: v.entity, name, phone: v.partyNumber, first: v.date,
      gstin: (v.partyGstin ?? '').trim().toUpperCase(), address: (v.partyAddress ?? '').trim(),
    });
    else {
      if (v.date < cur.first) cur.first = v.date;
      if (!cur.gstin && v.partyGstin) cur.gstin = v.partyGstin.trim().toUpperCase();
      if (!cur.address && v.partyAddress) cur.address = v.partyAddress.trim();
    }
  });
  for (const p of parties.values()) {
    try {
      const isCustomer = p.entity === 'sales';
      const ref = doc(db, 'companies', companyId, isCustomer ? 'customers' : 'suppliers', getPartyDocId(p.name, p.phone));
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, sanitize({
          ...(p.name ? { name: p.name } : {}),
          number: p.phone,
          partyType: isCustomer ? 'Customer' : 'Supplier',
          ...(p.gstin ? { gstNumber: p.gstin } : {}),
          ...(p.address ? { address: p.address } : {}),
          createdAt: Timestamp.fromDate(p.first),
        }), { merge: true });
      } else if (!snap.data()?.createdAt) {
        await setDoc(ref, { createdAt: Timestamp.fromDate(p.first) }, { merge: true });
      }
    } catch { /* best effort: the bills are already saved and the ledger does not depend on this */ }
  }
}
// ───────────── Sales / Purchase writer ─────────────
export async function writeVouchers(
  vouchers: ImportedVoucher[],
  ctx: WriteContext,
  onProgress?: (done: number, total: number) => void,
): Promise<WriteResult> {
  const skipped: WriteResult['skipped'] = [];
  let saved = 0;
  const savedVouchers: ImportedVoucher[] = [];
  const cid = ctx.companyId;

  for (let i = 0; i < vouchers.length; i++) {
    const v = vouchers[i];
    const isSales = v.entity === 'sales';
    try {
      await runTransaction(db, async (tx) => {
        let invNo = v.invoiceNumber?.trim() || '';
        let registryRef;
        let counterRef: ReturnType<typeof doc> | null = null;
        let counterNext: number | null = null;

        if (invNo) {
          registryRef = doc(db, 'companies', cid, regCol(v.entity), registryKey(invNo, v.date));
          if ((await tx.get(registryRef)).exists()) throw new Error('DUPLICATE');
        } else {
          // Blank invoice no.: next free number of the live series (same logic as a normal save)
          counterRef = doc(db, 'companies', cid, 'counters', isSales ? 'invoiceCounter' : 'purchaseCounter');
          const settingsRef = doc(db, 'companies', cid, 'settings', isSales ? 'sales-settings' : 'purchase-settings');
          const [counterDoc, settingsDoc] = await Promise.all([tx.get(counterRef), tx.get(settingsRef)]);
          const prefix = settingsDoc.exists() ? (settingsDoc.data().voucherPrefix || (isSales ? 'INV' : 'PUR')) : (isSales ? 'INV' : 'PUR');
          let candidate: number;
          if (isSales) {
            candidate = nextNumberFromCounter(counterDoc.exists() ? counterDoc.data() : null);
          } else {
            const c = counterDoc.exists() ? counterDoc.data() : null;
            candidate = c && c.financialYear === getFinancialYear() ? (c.currentNumber || 1) : 1;
          }
          for (let k = 0; k < 500; k++) {
            invNo = `${prefix}-${candidate}`;
            registryRef = doc(db, 'companies', cid, regCol(v.entity), registryKey(invNo, new Date()));
            if (!(await tx.get(registryRef)).exists()) break;
            candidate++;
          }
          counterNext = candidate + 1;
        }

        const newRef = doc(collection(db, 'companies', cid, isSales ? 'sales' : 'purchases'));
        const data = isSales ? buildSalesDoc(v, ctx, invNo) : buildPurchaseDoc(v, ctx, invNo);
        tx.set(newRef, sanitize(data));
        tx.set(registryRef!, { [isSales ? 'saleId' : 'purchaseId']: newRef.id, createdAt: serverTimestamp(), importBatchId: ctx.batchId });
        if (counterRef && counterNext !== null) {
          tx.set(counterRef, { currentNumber: counterNext, financialYear: getFinancialYear() }, isSales ? { merge: true } : { merge: false });
        }
      });
      saved++;
      savedVouchers.push(v);
    } catch (e: any) {
      const reason =
        e?.message === 'DUPLICATE' ? 'Invoice number already exists'
          : e?.code === 'permission-denied' ? 'No permission to save this bill'
            : e?.code === 'unavailable' ? 'Network lost while saving'
              : 'Could not save this bill';
      skipped.push({ label: `${v.invoiceNumber || 'Auto no.'} · ${v.partyName || '—'} (rows ${v.sourceRows.join(', ')})`, reason });
    }
    onProgress?.(i + 1, vouchers.length);
  }

  if (saved > 0) {
    await upsertParties(savedVouchers, cid);
    if (vouchers[0]?.entity === 'sales') clearSalesReportCache(cid); else clearPurchaseReportCache(cid);
  }
  return { saved, skipped, batchId: ctx.batchId };
}

// File mode (cash/upi/card) -> the exact label the Expenses screen uses (e.g. "Cash")
const toPaidFrom = (mode: 'cash' | 'upi' | 'card'): string => {
  const list = EXPENSE_PAID_FROM as readonly string[];
  return list.find(p => p.toLowerCase().includes(mode)) ?? (mode === 'cash' ? 'Cash' : mode.toUpperCase());
};
// Sets a category only when the expense name matches one exactly (e.g. "Rent"); otherwise blank
const toCategory = (name: string): string =>
  (EXPENSE_CATEGORIES as readonly string[]).find(c => c.toLowerCase() === name.trim().toLowerCase()) ?? '';

// ───────────── Expense writer (collection "expenses", same shape as useExpenses) ─────────────
export async function writeExpenses(
  expenses: ImportedExpense[],
  ctx: WriteContext,
  onProgress?: (done: number, total: number) => void,
): Promise<WriteResult> {
  const skipped: WriteResult['skipped'] = [];
  let saved = 0;
  for (let i = 0; i < expenses.length; i += 400) {
    const chunk = expenses.slice(i, i + 400);
    try {
      const batch = writeBatch(db);
      chunk.forEach(e => {
        batch.set(doc(collection(db, 'companies', ctx.companyId, 'expenses')), sanitize({
          title: e.name,
          description: [e.narration, e.partyName ? `Party: ${e.partyName}` : ''].filter(Boolean).join(' · '),
          amount: e.amount,
          date: e.date.getTime(),
          createdAt: Date.now(),
          addedBy: ctx.userName || ctx.uid,   // Expenses UI shows the person's name here
          category: toCategory(e.name),
          paidFrom: toPaidFrom(e.mode),       // same labels as the "Paid from" buttons
          isImported: true,
          importBatchId: ctx.batchId,
        }));
      });
      await batch.commit();
      saved += chunk.length;
    } catch {
      chunk.forEach(e => skipped.push({ label: `${e.name} (row ${e.sourceRows[0]})`, reason: 'Could not save this expense' }));
    }
    onProgress?.(Math.min(i + 400, expenses.length), expenses.length);
  }
  if (saved > 0) clearExpenseRangeCache(ctx.companyId, 'pos');
  return { saved, skipped, batchId: ctx.batchId };
}