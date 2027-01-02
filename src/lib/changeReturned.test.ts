import { describe, expect, it } from 'vitest';
import { changeReturnedOf, keptPaymentMethods, takeChangeOut } from './changeReturned';

describe('takeChangeOut', () => {
    it('takes the change off cash (INV-99: 7,700 handed over, 1,700 back)', () => {
        const r = takeChangeOut({ cash: 7700, upi: 0, card: 0, due: 0 }, 1700);
        expect(r.methods).toEqual({ cash: 6000, upi: 0, card: 0, due: 0 });
        expect(r.changeKey).toBe('cash');
        expect(r.changeTaken).toBe(1700);
    });

    it('no cash: takes it off the largest method', () => {
        const r = takeChangeOut({ upi: 500, card: 300 }, 100);
        expect(r.methods).toEqual({ upi: 400, card: 300 });
        expect(r.changeKey).toBe('upi');
    });

    it('change bigger than the cash spills into the next method', () => {
        const r = takeChangeOut({ cash: 50, upi: 200 }, 100);
        expect(r.methods).toEqual({ cash: 0, upi: 150 });
        expect(r.changeTaken).toBe(100);
    });

    it('zero change: nothing changes', () => {
        const pm = { cash: 500, due: 0 };
        const r = takeChangeOut(pm, 0);
        expect(r.methods).toEqual(pm);
        expect(r.changeKey).toBeNull();
        expect(r.changeTaken).toBe(0);
    });

    it('never touches due, credit notes or loyalty points', () => {
        const r = takeChangeOut({ due: 300, 'Credit Note': 200, 'Loyalty Points': 50 }, 100);
        expect(r.methods).toEqual({ due: 300, 'Credit Note': 200, 'Loyalty Points': 50 });
        expect(r.changeTaken).toBe(0);
    });

    it('does not change the input object', () => {
        const pm = { cash: 7700 };
        takeChangeOut(pm, 1700);
        expect(pm.cash).toBe(7700);
    });
});

describe('keptPaymentMethods', () => {
    it('old bill (handed-over amounts): takes the saved change off', () => {
        expect(keptPaymentMethods({ paymentMethods: { cash: 7700, due: 0 }, revDiscount: 1700 }))
            .toEqual({ cash: 6000, due: 0 });
    });

    it('new bill (already net): leaves it alone', () => {
        expect(keptPaymentMethods({ paymentMethods: { cash: 6000, due: 0 }, revDiscount: 1700, paymentsNetOfChange: true }))
            .toEqual({ cash: 6000, due: 0 });
    });

    it('reads the Journal invoice field name too', () => {
        expect(keptPaymentMethods({ paymentMethods: { cash: 7700 }, changeReturned: 1700 })).toEqual({ cash: 6000 });
        expect(changeReturnedOf({ changeReturned: 1700 })).toBe(1700);
    });

    it('no paymentMethods: empty object', () => {
        expect(keptPaymentMethods({})).toEqual({});
    });
});
