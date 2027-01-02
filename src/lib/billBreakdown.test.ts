import { describe, expect, it } from 'vitest';
import { computeBillBreakdown, type BreakdownLine } from './billBreakdown';

const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;

// The rows as the bill detail shows them must add up to the saved total.
const shownTotal = (b: ReturnType<typeof computeBillBreakdown>) =>
    Math.round((sum(b.lineAmounts) - b.billDiscount + b.tax + b.expensesTotal + b.roundOff) * 100) / 100;

describe('computeBillBreakdown', () => {
    // INV-99 from the bug report: lines saved after a 1,700 bill discount was spread into them.
    const inv99: BreakdownLine[] = [
        { quantity: 1, effectiveUnitPrice: 2400, taxableAmount: 1870.13, taxAmount: 0, taxType: 'none' },
        { quantity: 1, effectiveUnitPrice: 1100, taxableAmount: 857.14, taxAmount: 0, taxType: 'none' },
        { quantity: 1, effectiveUnitPrice: 2200, taxableAmount: 1714.29, taxAmount: 0, taxType: 'none' },
        { quantity: 1, effectiveUnitPrice: 2000, taxableAmount: 1558.44, taxAmount: 0, taxType: 'none' },
    ];

    it('no tax: shows the lines before the bill discount, so 7,700 − 1,700 = 6,000', () => {
        const b = computeBillBreakdown({
            items: inv99, billDiscount: 1700, taxAmount: 0, expensesTotal: 0, savedTotal: 6000, discountMayBeInLines: true,
        });
        expect(b.discountInLines).toBe(true);
        expect(b.lineAmounts).toEqual([2400, 1100, 2200, 2000]);
        expect(b.unitRates).toEqual([2400, 1100, 2200, 2000]);
        expect(b.billDiscount).toBe(1700);
        expect(b.enteredDiscount).toBeNull();
        expect(b.taxableValue).toBeNull();
        expect(b.roundOff).toBe(0);
        expect(shownTotal(b)).toBe(6000);
    });

    it('GST exclusive: discount row is the taxable part, tax stays on the discounted value', () => {
        // 1,000 + 1,500 at 18% exclusive = 2,950; 295 entered → ratio 0.9
        const b = computeBillBreakdown({
            items: [
                { quantity: 1, effectiveUnitPrice: 1000, taxableAmount: 900, taxAmount: 162, taxRate: 18, taxType: 'exclusive' },
                { quantity: 1, effectiveUnitPrice: 1500, taxableAmount: 1350, taxAmount: 243, taxRate: 18, taxType: 'exclusive' },
            ],
            billDiscount: 295, taxAmount: 405, expensesTotal: 0, savedTotal: 2655, discountMayBeInLines: true,
        });
        expect(b.lineAmounts).toEqual([1000, 1500]);
        expect(b.billDiscount).toBe(250);
        expect(b.enteredDiscount).toBe(295);
        expect(b.taxableValue).toBe(2250);
        expect(b.tax).toBe(405);
        expect(b.roundOff).toBe(0);
        expect(shownTotal(b)).toBe(2655);
    });

    it('GST inclusive: rate is the taxable value before the discount', () => {
        // 1,180 incl. 18% (taxable 1,000); 118 entered → ratio 0.9
        const b = computeBillBreakdown({
            items: [{ quantity: 1, effectiveUnitPrice: 1180, taxableAmount: 900, taxAmount: 162, taxRate: 18, taxType: 'inclusive' }],
            billDiscount: 118, taxAmount: 162, expensesTotal: 0, savedTotal: 1062, discountMayBeInLines: true,
        });
        expect(b.lineAmounts).toEqual([1000]);
        expect(b.billDiscount).toBe(100);
        expect(b.enteredDiscount).toBe(118);
        expect(b.taxableValue).toBe(900);
        expect(shownTotal(b)).toBe(1062);
    });

    it('with an expense: expense is added after the discount', () => {
        const b = computeBillBreakdown({
            items: inv99, billDiscount: 1700, taxAmount: 0, expensesTotal: 50, savedTotal: 6050, discountMayBeInLines: true,
        });
        expect(b.discountInLines).toBe(true);
        expect(b.lineAmounts).toEqual([2400, 1100, 2200, 2000]);
        expect(b.roundOff).toBe(0);
        expect(shownTotal(b)).toBe(6050);
    });

    it('shows a round off when the saved total was rounded', () => {
        // 999.50 − 100 = 899.50, saved as 900
        const b = computeBillBreakdown({
            items: [{ quantity: 1, effectiveUnitPrice: 999.5, taxableAmount: 899.5, taxAmount: 0, taxType: 'none' }],
            billDiscount: 100, taxAmount: 0, expensesTotal: 0, savedTotal: 900, discountMayBeInLines: true,
        });
        expect(b.lineAmounts).toEqual([999.5]);
        expect(b.billDiscount).toBe(100);
        expect(b.roundOff).toBe(0.5);
        expect(shownTotal(b)).toBe(900);
    });

    it('multi-qty line: rate is per unit', () => {
        // 3 × 400 = 1,200, 200 off → ratio 5/6
        const b = computeBillBreakdown({
            items: [{ quantity: 3, effectiveUnitPrice: 400, taxableAmount: 1000, taxAmount: 0, taxType: 'none' }],
            billDiscount: 200, taxAmount: 0, expensesTotal: 0, savedTotal: 1000, discountMayBeInLines: true,
        });
        expect(b.lineAmounts).toEqual([1200]);
        expect(b.unitRates).toEqual([400]);
    });

    it('unscaled lines (rebuilt by a return): discount taken off once, lines as saved', () => {
        const b = computeBillBreakdown({
            items: [
                { quantity: 1, effectiveUnitPrice: 500, taxableAmount: 500, taxAmount: 0 },
                { quantity: 1, effectiveUnitPrice: 500, taxableAmount: 500, taxAmount: 0 },
            ],
            billDiscount: 100, taxAmount: 0, expensesTotal: 0, savedTotal: 900, discountMayBeInLines: true,
        });
        expect(b.discountInLines).toBe(false);
        expect(b.lineAmounts).toEqual([500, 500]);
        expect(b.billDiscount).toBe(100);
        expect(b.roundOff).toBe(0);
        expect(shownTotal(b)).toBe(900);
    });

    it('purchases are never treated as discount-inside-lines', () => {
        const b = computeBillBreakdown({
            items: inv99, billDiscount: 1700, taxAmount: 0, expensesTotal: 0, savedTotal: 6000, discountMayBeInLines: false,
        });
        expect(b.discountInLines).toBe(false);
        expect(b.lineAmounts.map((a) => Math.round(a * 100) / 100)).toEqual([1870.13, 857.14, 1714.29, 1558.44]);
    });

    it('no bill discount: rows unchanged', () => {
        const b = computeBillBreakdown({
            items: [{ quantity: 2, effectiveUnitPrice: 250, taxableAmount: 500, taxAmount: 0 }],
            billDiscount: 0, taxAmount: 0, expensesTotal: 0, savedTotal: 500, discountMayBeInLines: true,
        });
        expect(b.discountInLines).toBe(false);
        expect(b.unitRates).toEqual([250]);
        expect(b.billDiscount).toBe(0);
        expect(b.roundOff).toBe(0);
    });

    it('a large gap is not called a round off', () => {
        const b = computeBillBreakdown({
            items: [{ quantity: 1, effectiveUnitPrice: 500, taxableAmount: 500, taxAmount: 0 }],
            billDiscount: 0, taxAmount: 0, expensesTotal: 0, savedTotal: 450, discountMayBeInLines: true,
        });
        expect(b.roundOff).toBe(0);
    });
});
