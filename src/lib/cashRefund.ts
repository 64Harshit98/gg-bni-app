// Cash handed back to the customer by a sales return: a "Cash Refund", or an
// exchange whose balance went back as cash ("Exchange & Cash Refund").
//
// The return save takes that cash off the bill's paymentMethods.cash. When the
// customer paid some other way, cash goes below zero: a bill paid UPI 6,000 with
// 2,300 refunded is saved as { upi: 6000, cash: -2300 }. Read as is, that looks like
// 3,700 paid (bill), or 6,000 paid against a 3,700 bill (ledger). Readers add the
// refund back to get what was actually paid, and show the refund on its own.

interface ReturnRecordLike {
    modeOfReturn?: unknown;
    /** Saved since 24 Nov 2026: what went back as a credit note or cash. */
    refunded?: unknown;
    /** The return's balance (return value − exchange value). */
    finalBalance?: unknown;
}

type Methods = Record<string, number>;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// "Cash Refund", "Refund", "Exchange & Cash Refund" — not credit notes
const isCashRefundMode = (mode: string) => /refund/i.test(mode) && !/credit/i.test(mode);

/** Cash one return record handed back (0 for credit notes and returns that only lowered the due). */
export const cashRefundOfReturn = (record: ReturnRecordLike | null | undefined): number => {
    const mode = String(record?.modeOfReturn ?? '').trim();
    if (!isCashRefundMode(mode)) return 0;
    // Exactly what the save took off cash
    if (record?.refunded !== undefined && record?.refunded !== null) {
        return round2(Math.max(0, Number(record.refunded) || 0));
    }
    // Saved before 24 Nov 2026: only a plain "Cash Refund" took cash off, by the whole balance
    return /^cash refund$/i.test(mode) ? round2(Math.max(0, Number(record?.finalBalance) || 0)) : 0;
};

/** Total cash refunded on a sale bill by its returns. */
export const cashRefundedOf = (bill: { returnHistory?: unknown } | null | undefined): number => {
    const history = Array.isArray(bill?.returnHistory) ? (bill!.returnHistory as ReturnRecordLike[]) : [];
    return round2(history.reduce((s, r) => s + cashRefundOfReturn(r), 0));
};

/**
 * paymentMethods with refunded cash added back: what the customer actually paid,
 * per method. The save always takes refunds off the `cash` key, so that's where
 * they go back. Returns a new object.
 */
export const paymentMethodsBeforeRefunds = (
    paymentMethods: Record<string, unknown> | null | undefined,
    refunded: number,
): Methods => {
    const methods = { ...(paymentMethods || {}) } as Methods;
    if (!(refunded >= 0.01)) return methods;
    methods.cash = round2((Number(methods.cash) || 0) + refunded);
    return methods;
};
