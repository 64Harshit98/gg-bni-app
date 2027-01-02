import { describe, expect, it } from 'vitest';
import {
    buildBillPaymentHistory,
    normPaymentMethod,
    reconcileBillDue,
    trimHistoryToPaymentMethods,
    type BillPayment,
} from './billPayments';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 14);
const pay = (amount: number, method: string, ts: number): BillPayment => ({
    amount, method, timestamp: ts, date: new Date(ts).toISOString(),
});

describe('normPaymentMethod', () => {
    it('treats case, spaces and short names as the same method', () => {
        expect(normPaymentMethod('Debit Note')).toBe('debitnote');
        expect(normPaymentMethod('debit')).toBe('debitnote');
        expect(normPaymentMethod('credit note')).toBe('creditnote');
        expect(normPaymentMethod('Card')).toBe('card');
    });
});

describe('buildBillPaymentHistory', () => {
    it('adds a billing-time payment that a later settlement left out of the history', () => {
        // Billed 5000: 2000 card at billing, 3000 settled by UPI later
        const history = buildBillPaymentHistory(
            [pay(3000, 'upi', T0 + DAY)],
            { card: 2000, upi: 3000, due: 0 },
            T0,
        );
        expect(history.map((h) => [h.method, h.amount])).toEqual([['card', 2000], ['upi', 3000]]);
    });

    it('does not count a settlement twice', () => {
        const history = buildBillPaymentHistory([pay(5242, 'card', T0)], { card: 5242, due: 0 }, T0);
        expect(history).toHaveLength(1);
    });

    it('matches "credit" in the history with "Credit Note" in paymentMethods', () => {
        const history = buildBillPaymentHistory([pay(500, 'credit', T0 + DAY)], { 'Credit Note': 500, due: 0 }, T0);
        expect(history).toHaveLength(1);
    });
});

describe('reconcileBillDue', () => {
    it('hides a stored due that the history says is already paid (bill 1728)', () => {
        expect(reconcileBillDue(5242, 5242, [pay(5242, 'card', T0)])).toBe(0);
    });

    it('keeps a real due', () => {
        expect(reconcileBillDue(3242, 5242, [pay(2000, 'card', T0)])).toBe(3242);
    });

    it('never raises the due above what is stored', () => {
        expect(reconcileBillDue(0, 5242, [])).toBe(0);
    });

    it('handles string and missing values', () => {
        expect(reconcileBillDue('100', 100, [])).toBe(100);
        expect(reconcileBillDue(undefined, 100, [])).toBe(0);
    });
});

describe('trimHistoryToPaymentMethods', () => {
    it('drops a settlement the edit moved back to due', () => {
        const old = [pay(5242, 'card', T0)];
        expect(trimHistoryToPaymentMethods(old, { card: 0, due: 5242 })).toEqual([]);
    });

    it('cuts the newest entries first and keeps older dates', () => {
        const old = [pay(1000, 'cash', T0), pay(1000, 'cash', T0 + DAY), pay(1000, 'cash', T0 + 2 * DAY)];
        const trimmed = trimHistoryToPaymentMethods(old, { cash: 1500, due: 1500 });
        expect(trimmed.map((h) => [h.amount, h.timestamp])).toEqual([[1000, T0], [500, T0 + DAY]]);
    });

    it('returns the same array when nothing changes', () => {
        const old = [pay(5242, 'card', T0)];
        expect(trimHistoryToPaymentMethods(old, { card: 5242, due: 0 })).toBe(old);
    });

    it('matches methods across spellings', () => {
        const old = [pay(300, 'debit note', T0)];
        expect(trimHistoryToPaymentMethods(old, { 'Debit Note': 300 })).toBe(old);
    });

    it('keeps extra fields such as cheque details', () => {
        const old = [{ ...pay(800, 'PDC', T0), chequeNumber: '123' }];
        const trimmed = trimHistoryToPaymentMethods(old, { pdc: 500 });
        expect(trimmed).toEqual([{ ...old[0], amount: 500 }]);
    });
});
