import { useState, useEffect } from 'react';
import {
  collection,
  query,
  onSnapshot,
  orderBy,
  limit,
  where,
  Timestamp,
  QuerySnapshot,
} from 'firebase/firestore';
import { db } from '../../../lib/Firebase';
import { formatDate } from '../../../lib/format';
import type { Invoice } from '../journal.types';
import { loadJournalCache, saveJournalCache } from '../journalCache';
import { EXEMPT_SALES_COLLECTION, REGULAR_SALES_COLLECTION, salesCollectionsFor, type BillSeriesMode } from '../../../lib/billSeries';

export interface JournalDateRange {
  start: Date;
  end: Date;
}

// When a date range is active, the range MUST be enforced server-side
// (where + orderBy on createdAt) rather than fetched-then-filtered — a
// company with 300+ more recent sales than the selected range would
// otherwise never even have the older, in-range invoices fetched, no
// matter what date filter the user picks (they'd just silently be
// missing). With no range ("all"), fall back to the previous recent-300
// behavior — an unbounded scan of the whole history isn't needed there.
export const useJournalData = (
  companyId?: string,
  dateRange?: JournalDateRange | null,
  billSeriesMode: BillSeriesMode = 'original'
) => {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const rangeStartMs = dateRange?.start.getTime();
  const rangeEndMs = dateRange?.end.getTime();
  // 'all' listens to both collections; joined into a string so the effect
  // only re-subscribes when the set of collections actually changes.
  const salesCollectionsKey = salesCollectionsFor(billSeriesMode).join('|');

  useEffect(() => {
    if (!companyId) {
      setLoading(false);
      setInvoices([]);
      return;
    }

    setLoading(true);
    // Drop sale bills from the previous series right away (purchases stay).
    setInvoices(prev => prev.filter(inv => inv.type !== 'Credit'));

    const salesCollections = salesCollectionsKey.split('|');

    // Local cache (journalCache.ts): show the last saved list right away,
    // then let the listeners below replace it. Never overrides live data.
    // Regular series only: the cache holds one list per company and doesn't know
    // which series it came from, so a K-bill list could flash K bills to staff who
    // can't view them. K bills are therefore never written to the device cache.
    const useCache = salesCollectionsKey === REGULAR_SALES_COLLECTION;
    const cacheStart = rangeStartMs ?? null;
    const cacheEnd = rangeEndMs ?? null;
    let cancelled = false;
    let liveArrived = false;
    const liveSalesBy = new Map<string, Invoice[]>(); // per sales collection
    let livePurchases: Invoice[] | null = null;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;

    if (useCache) {
      loadJournalCache(companyId, cacheStart, cacheEnd).then((cached) => {
        if (cancelled || liveArrived || !cached) return;
        setInvoices(cached.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()));
        setLoading(false);
      });
    }

    const saveNow = () => {
      saveTimer = null;
      if (!useCache) return;
      // only a complete live list is saved: every sales collection + purchases
      if (!livePurchases || liveSalesBy.size < salesCollections.length) return;
      const liveSales = [...liveSalesBy.values()].flat();
      void saveJournalCache(companyId, cacheStart, cacheEnd, [...liveSales, ...livePurchases]);
    };
    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, 500);
    };

    const salesQueryFor = (collectionName: string) => rangeStartMs !== undefined && rangeEndMs !== undefined
      ? query(
        collection(db, 'companies', companyId, collectionName),
        where('createdAt', '>=', Timestamp.fromMillis(rangeStartMs)),
        where('createdAt', '<=', Timestamp.fromMillis(rangeEndMs)),
        orderBy('createdAt', 'desc')
      )
      : query(
        collection(db, 'companies', companyId, collectionName),
        orderBy('createdAt', 'desc'),
        limit(300)
      );

    const purchasesQuery = rangeStartMs !== undefined && rangeEndMs !== undefined
      ? query(
        collection(db, 'companies', companyId, 'purchases'),
        where('createdAt', '>=', Timestamp.fromMillis(rangeStartMs)),
        where('createdAt', '<=', Timestamp.fromMillis(rangeEndMs)),
        orderBy('createdAt', 'desc')
      )
      : query(
        collection(db, 'companies', companyId, 'purchases'),
        orderBy('createdAt', 'desc'),
        limit(300)
      );

    const processSnapshot = (snapshot: QuerySnapshot, type: 'Credit' | 'Debit', fromExemptCollection = false): Invoice[] => {
      return snapshot.docs.map((doc) => {
        const data = doc.data();
        const createdAt = data.createdAt instanceof Timestamp ? data.createdAt.toDate() : new Date();
        const paymentMethods = data.paymentMethods || {};
        const dueAmount = paymentMethods.due || 0;
        const status: 'Paid' | 'Unpaid' = dueAmount > 0 ? 'Unpaid' : 'Paid';

        const items = (data.items || []).map((item: any) => {
          const quantity = Number(item.quantity) || 0;
          const mrp = Number(item.mrp) || 0;
          const effectiveUnit = Number(item.effectiveUnitPrice) || 0;
          const dbFinalPrice = Number(item.finalPrice) || 0;

          let calculatedFinalPrice = dbFinalPrice;
          if (type === 'Debit') {
            if (effectiveUnit > 0) {
              calculatedFinalPrice = effectiveUnit * quantity;
            } else if (dbFinalPrice === 0) {
              calculatedFinalPrice = (Number(item.purchasePrice) || mrp) * quantity;
            }
          }

          return {
            id: item.id || '',
            name: item.name || 'N/A',
            quantity: quantity,
            finalPrice: type === 'Credit' ? dbFinalPrice : calculatedFinalPrice,
            mrp: mrp,
            salesPrice: Number(item.salesPrice) || 0, // <-- Add this line
            discount: item.discount || 0,
            discount2: Number(item.discount2) || 0,
            discountPercentage: Number(item.discountPercentage) || Number(item.discount) || 0,
            effectiveUnitPrice: effectiveUnit,
            manualDiscount: item.manualDiscount || 0,
            purchasePrice: Number(item.purchasePrice) || 0,
            barcode: item.barcode || '',
            stock: item.stock ?? item.Stock ?? 0,
            gst: item.gst || 0,
            taxRate: item.taxRate || item.gstPercent || 0,
            hsnSac: item.hsnSac || '',
            unit: item.unit || 'Pcs',
            purchasediscount: Number(item.purchasediscount) || 0,
            taxType: item.taxType || '',
            taxAmount: Number(item.taxAmount) || 0,
            taxableAmount: Number(item.taxableAmount) || 0,
            addOnLines: Array.isArray(item.addOnLines) ? item.addOnLines : undefined,
          };
        });

        const calculatedTotal = Object.values(paymentMethods).reduce(
          (sum: number, value: any) => sum + (typeof value === 'number' ? value : 0),
          0
        );
        const returnHistory = data.returnHistory || [];
        const savedAmount = Number(data.totalAmount) || 0;
        const changeReturned = Number(data.revDiscount) || 0;
        const fallbackAmount = calculatedTotal - changeReturned;
        // Poora return ho chuka bill: totalAmount 0 hi sahi hai, paymentMethods fallback mat lagao
        const isFullyReturned = savedAmount === 0 && returnHistory.length > 0;
        const correctDisplayAmount = savedAmount > 0 || isFullyReturned ? savedAmount : fallbackAmount;

        return {
          id: doc.id,
          invoiceNumber: data.invoiceNumber || `#${doc.id.slice(0, 6).toUpperCase()}`,
          amount: correctDisplayAmount,
          manualDiscount: data.manualDiscount || 0,
          time: formatDate(createdAt),
          status: status,
          type: type,
          partyName: data.partyName || 'N/A',
          partyNumber: data.partyNumber || '',
          partyAddress: data.partyAddress || '',
          partyGstin: data.partyGstin || '',
          placeOfSupply: data.placeOfSupply || '', // <-- ADD THIS
          salesmanId: data.salesmanId || null,
          salesmanName: data.salesmanName || '',
          createdAt,
          dueAmount: dueAmount,
          returnHistory: returnHistory,
          items: items,
          returnedItemsSnapshot: data.returnedItemsSnapshot || [],
          paymentMethods: paymentMethods,
          paymentHistory: data.paymentHistory || [],
          taxType: data.taxType || '',
          gstScheme: data.gstScheme || '',
          subtotal: Number(data.subtotal) || 0,
          taxAmount: Number(data.taxAmount) || 0,
          taxableAmount: Number(data.taxableAmount) || 0,
          totalDiscount: Number(data.totalDiscount) || 0,
          roundingOff: Number(data.roundingOff) || 0,
          voucherName: data.voucherName || '',
          shippingName: data.shippingName || '',
          shippingNumber: data.shippingNumber || '',
          shippingAddress: data.shippingAddress || '',
          shippingGST: data.shippingGST || '',
          expenses: data.expenses || [],
          extraExpenseName: data.extraExpenseName || '',
          extraExpenseAmount: Number(data.extraExpenseAmount) || 0,
          narration: data.narration || '',
          transportDetails: data.transportDetails || undefined,
          // Needed by edit / return / delete to know what this bill did to loyalty points
          // undefined (not null) for bills saved before loyalty existed — editing those must not earn
          loyalty: data.loyalty,
          // Which collection the bill lives in — edit / pay / delete / return use it.
          isExemptBill: type === 'Credit' ? (fromExemptCollection || Boolean(data.isExemptBill)) : false,
        };
      });
    };

    // One listener per sales collection; each one only replaces its own bills.
    const salesUnsubs = salesCollections.map((collectionName) => {
      const isExemptCollection = collectionName === EXEMPT_SALES_COLLECTION;
      return onSnapshot(salesQueryFor(collectionName), (snapshot) => {
        const salesData = processSnapshot(snapshot, 'Credit', isExemptCollection);
        liveArrived = true;
        liveSalesBy.set(collectionName, salesData);
        scheduleSave();
        setInvoices(prev => {
          const others = prev.filter(inv => inv.type !== 'Credit' || Boolean(inv.isExemptBill) !== isExemptCollection);
          const combined = [...others, ...salesData];
          return combined.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        });
        setLoading(false);
      }, (err) => {
        console.error("Sales listener error:", err);
        setError("Failed to load sales.");
        setLoading(false);
      });
    });

    const unsubPurchases = onSnapshot(purchasesQuery, (snapshot) => {
      const purchasesData = processSnapshot(snapshot, 'Debit');
      liveArrived = true;
      livePurchases = purchasesData;
      scheduleSave();
      setInvoices(prev => {
        const withoutDebit = prev.filter(inv => inv.type !== 'Debit');
        const combined = [...withoutDebit, ...purchasesData];
        return combined.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      });
      setLoading(false);
    }, (err) => {
      console.error("Purchases listener error:", err);
      setError("Failed to load purchases.");
      setLoading(false);
    });

    return () => {
      cancelled = true;
      salesUnsubs.forEach(unsub => unsub());
      unsubPurchases();
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveNow(); // don't drop the last change when leaving the page
      }
    };
  }, [companyId, rangeStartMs, rangeEndMs, salesCollectionsKey]);

  return { invoices, loading, error };
};
