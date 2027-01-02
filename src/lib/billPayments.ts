// Payment bookkeeping shared by the Party Ledger and the purchase edit save.
// A bill keeps its payments in two places: paymentMethods (amount per method,
// plus `due`) and paymentHistory (one entry per settlement, with its date).
// These helpers keep the two from disagreeing.

export interface BillPayment {
    amount: number;
    method: string;
    date: string;
    timestamp: number;
    [extra: string]: unknown;
}

// "Credit Note" / "credit note" / "credit" all mean the same method.
const METHOD_ALIASES: Record<string, string> = { credit: 'creditnote', debit: 'debitnote' };

export const normPaymentMethod = (m: string): string => {
    const key = (m || '').toLowerCase().replace(/[\s_]+/g, '');
    return METHOD_ALIASES[key] ?? key;
};

const isPaidKey = (k: string) => k !== 'due' && k !== 'balance';
const round2 = (n: number) => Math.round(n * 100) / 100;
const whenOf = (p: BillPayment) => p.timestamp || Date.parse(p.date) || 0;

/** Paid amount per normalized method, from paymentMethods (`due` and `balance` left out). */
const paidByMethod = (paymentMethods: Record<string, unknown>): Map<string, number> => {
    const out = new Map<string, number>();
    Object.entries(paymentMethods || {}).forEach(([k, v]) => {
        const n = Number(v);
        if (!isPaidKey(k) || !Number.isFinite(n) || n <= 0) return;
        const key = normPaymentMethod(k);
        out.set(key, (out.get(key) || 0) + n);
    });
    return out;
};

/**
 * Every payment on a bill: the stored paymentHistory (later settlements) plus the
 * billing-time payments that are in paymentMethods but not in the history.
 * Compared per method, so nothing is counted twice.
 */
export const buildBillPaymentHistory = (
    paymentHistory: BillPayment[] | undefined,
    paymentMethods: Record<string, unknown> | undefined,
    createdAtMillis: number,
): BillPayment[] => {
    const history: BillPayment[] = [...(paymentHistory || [])];
    Object.entries(paymentMethods || {}).forEach(([method, raw]) => {
        const amount = Number(raw);
        if (!isPaidKey(method) || typeof raw !== 'number' || amount <= 0) return;
        const key = normPaymentMethod(method);
        const inHistory = history
            .filter((h) => normPaymentMethod(h.method || '') === key)
            .reduce((s, h) => s + (Number(h.amount) || 0), 0);
        const missing = amount - inHistory;
        if (missing > 0.01) {
            history.push({
                amount: round2(missing),
                method,
                date: new Date(createdAtMillis).toISOString(),
                timestamp: createdAtMillis,
            });
        }
    });
    return history.sort((a, b) => whenOf(a) - whenOf(b));
};

/**
 * What is really still due on a bill: the stored due, capped at what the
 * payment history leaves unpaid. Without the cap, a bill whose history says
 * "fully paid" could still show a Settle button.
 */
export const reconcileBillDue = (storedDue: unknown, billTotal: number, history: { amount: unknown }[]): number => {
    const paid = history.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const unpaid = Math.max(0, billTotal - paid);
    const due = Math.min(Math.max(0, Number(storedDue) || 0), unpaid);
    return due < 0.01 ? 0 : round2(due);
};

/**
 * After a bill edit replaces paymentMethods, trim paymentHistory so no method's
 * history adds up to more than the bill now says was paid that way. The newest
 * entries are cut first, so older settlement dates are kept.
 * Returns the same array when nothing had to change.
 */
export const trimHistoryToPaymentMethods = (
    paymentHistory: BillPayment[] | undefined,
    paymentMethods: Record<string, unknown> | undefined,
): BillPayment[] => {
    const history = paymentHistory || [];
    if (history.length === 0) return history;
    const allowed = paidByMethod(paymentMethods || {});
    const used = new Map<string, number>();
    let changed = false;
    const kept: BillPayment[] = [];
    // Oldest first, so the newest entries are the ones that get cut.
    [...history]
        .map((p, i) => ({ p, i }))
        .sort((a, b) => whenOf(a.p) - whenOf(b.p) || a.i - b.i)
        .forEach(({ p, i }) => {
            const key = normPaymentMethod(p.method || '');
            const amount = Number(p.amount) || 0;
            const room = round2((allowed.get(key) || 0) - (used.get(key) || 0));
            if (room < 0.01) { changed = true; return; }
            const take = Math.min(amount, room);
            if (take < amount - 0.001) changed = true;
            used.set(key, (used.get(key) || 0) + take);
            kept.push({ ...(take === amount ? p : { ...p, amount: round2(take) }), __i: i } as BillPayment);
        });
    if (!changed) return history;
    // Back to the original order, without the helper index.
    return kept
        .sort((a, b) => (a.__i as number) - (b.__i as number))
        .map(({ __i, ...rest }) => rest as BillPayment);
};
