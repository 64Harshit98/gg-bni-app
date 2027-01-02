import { describe, expect, it } from 'vitest';
import { cashRefundOfReturn, cashRefundedOf, paymentMethodsBeforeRefunds } from './cashRefund';
import { keptPaymentMethods } from './changeReturned';
import { buildBillPaymentHistory } from './billPayments';

describe('cashRefundOfReturn', () => {
    it('uses the saved refunded amount for a cash refund', () => {
        expect(cashRefundOfReturn({ modeOfReturn: 'Exchange & Cash Refund', refunded: 2300, finalBalance: 2300 })).toBe(2300);
        expect(cashRefundOfReturn({ modeOfReturn: 'Cash Refund', refunded: 500, finalBalance: 900 })).toBe(500);
        expect(cashRefundOfReturn({ modeOfReturn: 'Refund', refunded: 400 })).toBe(400);
    });

    it('ignores credit notes and plain exchanges', () => {
        expect(cashRefundOfReturn({ modeOfReturn: 'Exchange & Credit Note', refunded: 2300 })).toBe(0);
        expect(cashRefundOfReturn({ modeOfReturn: 'Credit Note', refunded: 2300 })).toBe(0);
        expect(cashRefundOfReturn({ modeOfReturn: 'Exchange', refunded: 0, finalBalance: -200 })).toBe(0);
    });

    it('a part-paid bill refunds only what was saved, even if 0', () => {
        expect(cashRefundOfReturn({ modeOfReturn: 'Cash Refund', refunded: 0, finalBalance: 900 })).toBe(0);
    });

    it('older records (no refunded field): plain Cash Refund took the whole balance, exchanges took nothing', () => {
        expect(cashRefundOfReturn({ modeOfReturn: 'Cash Refund', finalBalance: 1200 })).toBe(1200);
        expect(cashRefundOfReturn({ modeOfReturn: 'Exchange & Cash Refund', finalBalance: 1200 })).toBe(0);
        expect(cashRefundOfReturn({ modeOfReturn: 'Cash Refund', finalBalance: -50 })).toBe(0);
    });

    it('handles missing records', () => {
        expect(cashRefundOfReturn(undefined)).toBe(0);
        expect(cashRefundOfReturn({})).toBe(0);
    });
});

describe('cashRefundedOf', () => {
    it('adds up every cash refund on the bill', () => {
        const bill = {
            returnHistory: [
                { modeOfReturn: 'Exchange & Cash Refund', refunded: 2300 },
                { modeOfReturn: 'Credit Note', refunded: 700 },
                { modeOfReturn: 'Cash Refund', finalBalance: 100 },
            ],
        };
        expect(cashRefundedOf(bill)).toBe(2400);
        expect(cashRefundedOf({})).toBe(0);
    });
});

describe('paymentMethodsBeforeRefunds', () => {
    it('paid by UPI, refunded in cash (INV-104): cash goes back to 0', () => {
        expect(paymentMethodsBeforeRefunds({ upi: 6000, cash: -2300, due: 0 }, 2300)).toEqual({ upi: 6000, cash: 0, due: 0 });
    });

    it('paid in cash: cash goes back to what was paid', () => {
        expect(paymentMethodsBeforeRefunds({ cash: 3700, due: 0 }, 2300)).toEqual({ cash: 6000, due: 0 });
    });

    it('Party Ledger steps on INV-104 as saved: billed 6,000, paid 6,000, nothing owed', () => {
        const raw = {
            totalAmount: 3700,
            paymentMethods: { cash: -2300, upi: 6000, card: 0, due: 0 },
            returnHistory: [{ modeOfReturn: 'Exchange & Cash Refund', refunded: 2300, finalBalance: 2300 }],
        };
        // Same as usePartyLedger's sale mapping
        const pm = paymentMethodsBeforeRefunds(keptPaymentMethods(raw), cashRefundedOf(raw));
        const history = buildBillPaymentHistory([], pm, 0);
        const paid = history.reduce((s, p) => s + p.amount, 0);
        // Same as PartyLedger's originalTotalOf for a returned bill
        const pmTotal = Object.entries(pm).filter(([k]) => k !== 'balance').reduce((s, [, v]) => s + v, 0);
        const billed = Math.max(raw.totalAmount, pmTotal);
        expect(paid).toBe(6000);
        expect(billed).toBe(6000);
        expect(billed - paid).toBe(0); // was 3,700 − 6,000 = "you owe ₹2,300"
    });

    it('no refund: unchanged copy', () => {
        const pm = { upi: 500, due: 100 };
        const out = paymentMethodsBeforeRefunds(pm, 0);
        expect(out).toEqual(pm);
        expect(out).not.toBe(pm);
    });
});
