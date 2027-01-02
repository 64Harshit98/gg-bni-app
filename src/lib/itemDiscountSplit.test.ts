import { describe, expect, it } from 'vitest';
import { splitItemDiscount } from './itemDiscountSplit';

describe('splitItemDiscount', () => {
    it('rounded % is snapped to the real discount (INV-99 t-shirt: 1,800 → 1,100 saved as 38.89%)', () => {
        expect(splitItemDiscount(1800, 1, 38.89, 0, 1100)).toEqual({ discount1Amount: 700, discount2Amount: 0 });
    });

    it('hoodie: 3,000 → 2,200 saved as 26.67% prints 800, not 800.10', () => {
        expect(splitItemDiscount(3000, 1, 26.67, 0, 2200)).toEqual({ discount1Amount: 800, discount2Amount: 0 });
    });

    it('exact % is unchanged', () => {
        expect(splitItemDiscount(3000, 1, 20, 0, 2400)).toEqual({ discount1Amount: 600, discount2Amount: 0 });
    });

    it('works per quantity', () => {
        expect(splitItemDiscount(1800, 3, 38.89, 0, 3300)).toEqual({ discount1Amount: 2100, discount2Amount: 0 });
    });

    it('a real second discount without its % still goes to Disc 2', () => {
        // 10% off 1,000 = 900, then sold at 800 → 100 more
        expect(splitItemDiscount(1000, 1, 10, 0, 800)).toEqual({ discount1Amount: 100, discount2Amount: 100 });
    });

    it('Disc 2 % given: both from the percentages', () => {
        const r = splitItemDiscount(1000, 1, 10, 10, 810);
        expect(r.discount1Amount).toBeCloseTo(100, 6);
        expect(r.discount2Amount).toBeCloseTo(90, 6);
    });

    it('no line amount: falls back to the percentages', () => {
        const r = splitItemDiscount(1800, 1, 38.89, 0, 0);
        expect(r.discount1Amount).toBeCloseTo(700.02, 2);
        expect(r.discount2Amount).toBe(0);
    });
});
