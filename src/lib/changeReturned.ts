// Change handed back to the customer on a bill ("Return ₹X to customer" in the
// payment drawer).
//
// Older bills keep the money the customer HANDED OVER in paymentMethods (e.g.
// cash 7,700 on a 6,000 bill) and the change separately in `revDiscount`
// (1,700). Newer bills store the money KEPT (cash 6,000), still record the
// change in `revDiscount`, and carry `paymentsNetOfChange: true` so readers
// don't take the change off a second time.

export const PAYMENTS_NET_FLAG = 'paymentsNetOfChange' as const;

/** paymentMethods as saved: amount per method (plus `due`). */
type Methods = Record<string, number>;
type MethodsIn = Record<string, unknown> | null | undefined;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const normKey = (k: string) => (k || '').toLowerCase().replace(/[\s_]+/g, '');

// Not money handed over: the unpaid part, and credits/points that the drawer caps
// at the bill amount (they can never be the reason change is given).
const cannotGiveChange = (k: string) => {
    const key = normKey(k);
    return key === 'due' || key === 'balance' || key.includes('credit') || key.includes('debit') || key.includes('loyalty');
};

export interface ChangeTakenOut {
    /** paymentMethods with the change taken off. Other keys are copied as they were. */
    methods: Methods;
    /** The method the change came off first (cash when there is cash), or null. */
    changeKey: string | null;
    /** How much change was actually taken off (never more than was paid). */
    changeTaken: number;
}

/**
 * Takes the change given back off the amounts handed over: off cash first, then
 * off the largest other method. Returns a new object; the input is not changed.
 */
export const takeChangeOut = (paymentMethods: MethodsIn, change: unknown): ChangeTakenOut => {
    const methods = { ...(paymentMethods || {}) } as Methods;
    const amount = round2(Math.max(0, Number(change) || 0));
    if (amount < 0.01) return { methods, changeKey: null, changeTaken: 0 };

    const candidates = Object.entries(methods)
        .filter(([k, v]) => !cannotGiveChange(k) && typeof v === 'number' && v > 0)
        .sort(([ka, va], [kb, vb]) =>
            Number(normKey(kb) === 'cash') - Number(normKey(ka) === 'cash') || (vb as number) - (va as number));

    let left = amount;
    let changeKey: string | null = null;
    for (const [k, v] of candidates) {
        if (left < 0.01) break;
        const take = Math.min(left, v as number);
        methods[k] = round2((v as number) - take);
        left = round2(left - take);
        if (changeKey === null) changeKey = k;
    }
    return { methods, changeKey, changeTaken: round2(amount - left) };
};

export interface BillPaymentSource {
    paymentMethods?: MethodsIn;
    /** Change given back, as saved on the bill doc. */
    revDiscount?: unknown;
    /** The same figure under the name the Journal's Invoice uses. */
    changeReturned?: unknown;
    paymentsNetOfChange?: boolean | null;
}

/** Change given back on this bill (0 when none). */
export const changeReturnedOf = (bill: BillPaymentSource): number =>
    round2(Math.max(0, Number(bill.revDiscount ?? bill.changeReturned) || 0));

/**
 * The money the shop KEPT per method on a saved bill, whichever way the bill was
 * saved. Use this anywhere payments are shown or added up.
 */
export const keptPaymentMethods = (bill: BillPaymentSource): Methods => {
    if (bill.paymentsNetOfChange) return { ...(bill.paymentMethods || {}) } as Methods;
    return takeChangeOut(bill.paymentMethods, changeReturnedOf(bill)).methods;
};
