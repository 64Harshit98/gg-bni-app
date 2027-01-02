import { Timestamp, type QueryDocumentSnapshot } from 'firebase/firestore';
import { createRangeCache, toPlain } from '../reportRangeCache';
import type { ReturnEntry, SaleRecord } from './salesReport.utils';
import { keptPaymentMethods } from '../../../lib/changeReturned';
import { cashRefundOfReturn } from '../../../lib/cashRefund';

// Sales report data, cached per date range — see reportRangeCache.ts.

// returnedAt can be a Timestamp, Date or ms. Convert to ms here, because the
// cache's JSON round-trip would turn a Timestamp into a plain object.
const toMillis = (v: any): number => {
  const d = v?.toDate ? v.toDate() : new Date(v);
  const t = d.getTime();
  return Number.isFinite(t) ? t : 0;
};

export const mapReturnHistory = (raw: any): ReturnEntry[] =>
  (Array.isArray(raw) ? raw : []).map((h: any) => {
    const items = (h?.returnedItems || []).map((r: any) => ({
      name: r?.name || 'Item',
      quantity: Number(r?.quantity) || Number(r?.qty) || 0,
      amount: Number(r?.amount) || 0,
    }));
        const exchangedItems = (h?.exchangeItems || []).map((r: any) => ({
      name: r?.name || 'Item',
      quantity: Number(r?.quantity) || Number(r?.qty) || 0,
      amount: Number(r?.amount) || 0,
    }));
    return {
      modeOfReturn: h?.modeOfReturn || 'Return',
      returnedAt: toMillis(h?.returnedAt),
      amount: items.reduce((s: number, i: { amount: number }) => s + i.amount, 0),
      items,
      exchangedItems,
      cashRefunded: cashRefundOfReturn(h),
    };
  });

const mapSale = (snap: QueryDocumentSnapshot): SaleRecord => {
  const data = snap.data();
  return {
    id: snap.id,
    partyName: data.partyName || 'N/A',
    partyNumber: data.partyNumber || '',
    invoiceNumber: data.invoiceNumber || 'N/A',
    totalAmount: data.totalAmount || 0,
    // Money kept: change handed back is off (older bills saved the amount handed over)
    paymentMethods: keptPaymentMethods(data),
    dueAmount: Number(data.dueAmount) || 0,
    salesmanId: data.salesmanId || '',
    salesmanName: data.salesmanName || '',
    createdAt:
      data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : Date.now(),
    items: toPlain(data.items || []),
    returnHistory: mapReturnHistory(data.returnHistory),
    isImported: data.isImported === true,
    // Item-specific points of this bill (used by the Customer report)
    itemPointsTotal: Number(data.itemPointsTotal) || 0,
  };
};

const salesCache = createRangeCache<SaleRecord>({
  name: 'salesReportCacheV5', // V5: paymentMethods are net of change handed back
  collectionName: 'sales',
  mapDoc: mapSale,
});

export const loadSalesForRange = salesCache.load;
export const clearSalesReportCache = salesCache.clear;
