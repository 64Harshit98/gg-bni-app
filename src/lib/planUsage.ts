import { useEffect, useState } from 'react';
import { collection, doc, getCountFromServer, onSnapshot, query, serverTimestamp, where, type DocumentReference, type Firestore, type Transaction } from 'firebase/firestore';
import { db } from './Firebase';
import { useAuth } from '../context/auth-context';
import { FREE_LIMITS, isLitePlan } from '../constants/freePlan';
import { istMonthKey } from './usageMonth';

// Monthly usage counters for the free plan (Enterprise Lite).
//
//   companies/{cid}/usage/{YYYY-MM}  { sales, salesDeleted, orders, heldOrders }
//   companies/{cid}/usage/totals     { items }  (written by Cloud Functions only)
//
// A new IST month is a new doc, so nothing needs resetting. Counters only go
// up: deleting a bill never gives its slot back. firestore.rules checks every
// new sale / order bumps its counter by exactly one and stays under the limit.

export type UsageField = 'sales' | 'salesDeleted' | 'orders' | 'heldOrders';

export { istMonthKey, previousMonthKey } from './usageMonth';

export const usageMonthRef = (firestore: Firestore, companyId: string, key: string = istMonthKey()): DocumentReference =>
    doc(firestore, 'companies', companyId, 'usage', key);

export const usageTotalsRef = (firestore: Firestore, companyId: string): DocumentReference =>
    doc(firestore, 'companies', companyId, 'usage', 'totals');

/**
 * Reads this month's counter inside a transaction and returns a function that
 * writes it back one higher. Call it with the other reads (Firestore needs
 * every read before the first write) and call the returned write after them.
 */
export const readUsageInTxn = async (
    txn: Transaction,
    firestore: Firestore,
    companyId: string,
    field: UsageField,
    key: string = istMonthKey(),
): Promise<{ key: string; used: number; bump: () => void }> => {
    const ref = usageMonthRef(firestore, companyId, key);
    const snap = await txn.get(ref);
    const used = snap.exists() ? Number(snap.data()?.[field]) || 0 : 0;
    return {
        key,
        used,
        bump: () => {
            const next = { [field]: used + 1, updatedAt: serverTimestamp() };
            if (snap.exists()) txn.update(ref, next);
            else txn.set(ref, next);
        },
    };
};

/** Items live in the store right now (one aggregate read). */
export const countLiveItems = async (firestore: Firestore, companyId: string): Promise<number> => {
    const snap = await getCountFromServer(query(collection(firestore, 'companies', companyId, 'items'), where('isListed', '==', true)));
    return snap.data().count;
};

/**
 * How many more items a shop may make live: Infinity on paid plans, else
 * what's left of the free plan's 25. The public store shows at most 25 live
 * items on the free plan whatever the app allows, so this is the friendly
 * check, not the only one.
 */
export const liveSlotsLeft = async (firestore: Firestore, companyId: string, plan: string | null | undefined): Promise<number> => {
    if (!isLitePlan(plan)) return Infinity;
    return Math.max(0, FREE_LIMITS.liveItems - await countLiveItems(firestore, companyId));
};

/** Thrown inside a save transaction when a Lite shop is at its monthly limit. */
export class FreeLimitError extends Error {
    constructor(public readonly limit: 'sales' | 'orders' | 'items' | 'liveItems') {
        super(`FREE_LIMIT:${limit}`);
        this.name = 'FreeLimitError';
    }
}

export interface PlanUsage {
    isLite: boolean;
    loading: boolean;
    monthKey: string;
    sales: number;
    orders: number;
    heldOrders: number;
    items: number;
    limits: typeof FREE_LIMITS;
    salesLeft: number;
    salesAtLimit: boolean;
    ordersAtLimit: boolean;
    itemsAtLimit: boolean;
}

const EMPTY = { sales: 0, orders: 0, heldOrders: 0, items: 0 };

/**
 * Live usage for the signed-in shop. Paid plans get isLite=false and never
 * subscribe, so the hook costs nothing outside the free plan.
 */
export const usePlanUsage = (): PlanUsage => {
    const { currentUser } = useAuth();
    const companyId = currentUser?.companyId;
    const isLite = isLitePlan(currentUser?.plan);
    const [monthKey, setMonthKey] = useState(istMonthKey);
    const [month, setMonth] = useState<{ sales: number; orders: number; heldOrders: number } | null>(null);
    const [items, setItems] = useState<number | null>(null);

    // Roll over at midnight on the 1st while the app stays open.
    useEffect(() => {
        if (!isLite) return;
        const id = setInterval(() => setMonthKey(istMonthKey()), 60_000);
        return () => clearInterval(id);
    }, [isLite]);

    useEffect(() => {
        if (!isLite || !companyId) return;
        setMonth(null);
        const unsubMonth = onSnapshot(usageMonthRef(db, companyId, monthKey), snap => {
            const d = snap.data() || {};
            setMonth({ sales: Number(d.sales) || 0, orders: Number(d.orders) || 0, heldOrders: Number(d.heldOrders) || 0 });
        }, err => console.error('usage listener failed', err));
        const unsubTotals = onSnapshot(usageTotalsRef(db, companyId), snap => {
            setItems(Number(snap.data()?.items) || 0);
        }, err => console.error('usage totals listener failed', err));
        return () => { unsubMonth(); unsubTotals(); };
    }, [isLite, companyId, monthKey]);

    const m = month ?? EMPTY;
    const itemCount = items ?? 0;
    return {
        isLite,
        loading: isLite && (month === null || items === null),
        monthKey,
        sales: m.sales,
        orders: m.orders,
        heldOrders: m.heldOrders,
        items: itemCount,
        limits: FREE_LIMITS,
        salesLeft: Math.max(0, FREE_LIMITS.salesPerMonth - m.sales),
        salesAtLimit: isLite && m.sales >= FREE_LIMITS.salesPerMonth,
        ordersAtLimit: isLite && m.orders >= FREE_LIMITS.ordersPerMonth,
        itemsAtLimit: isLite && itemCount >= FREE_LIMITS.items,
    };
};
