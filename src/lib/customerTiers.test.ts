import { describe, it, expect } from 'vitest';
import { addValidity, daysLeft, hasOwnDiscount, hasPricing, tierAssignmentStatus, tierOtpState, tierOverlap, validityLabel } from './customerTiers';

describe('addValidity', () => {
    it('days: the start day counts as day 1', () => {
        expect(addValidity('2026-01-01', { value: 30, unit: 'days' })).toBe('2026-01-30');
        expect(addValidity('2026-12-20', { value: 15, unit: 'days' })).toBe('2027-01-03');
        expect(addValidity('2026-03-05', { value: 1, unit: 'days' })).toBe('2026-03-05');
    });

    it('months: up to the day before the same date n months later', () => {
        expect(addValidity('2026-12-01', { value: 6, unit: 'months' })).toBe('2027-05-31');
        expect(addValidity('2026-11-24', { value: 1, unit: 'months' })).toBe('2026-12-23');
        expect(addValidity('2026-11-24', { value: 12, unit: 'months' })).toBe('2027-11-23');
    });

    it('months: a day the target month lacks runs to that month end', () => {
        expect(addValidity('2027-01-31', { value: 1, unit: 'months' })).toBe('2027-02-28');
        expect(addValidity('2028-01-31', { value: 1, unit: 'months' })).toBe('2028-02-29');
    });

    it('no end / bad input → null', () => {
        expect(addValidity('2026-01-01', null)).toBeNull();
        expect(addValidity('2026-01-01', { value: 0, unit: 'days' })).toBeNull();
        expect(addValidity('', { value: 3, unit: 'months' })).toBeNull();
    });
});

describe('tierAssignmentStatus', () => {
    const gold = { id: 'gold', validity: { value: 6, unit: 'months' as const } };

    it('active through the last day, expired the day after', () => {
        const r = { tierId: 'gold', tierAssignedOn: '2026-12-01' };
        expect(tierAssignmentStatus(r, gold, '2027-05-31')).toEqual({ state: 'active', until: '2027-05-31' });
        expect(tierAssignmentStatus(r, gold, '2027-06-01')).toEqual({ state: 'expired', until: '2027-05-31' });
    });

    it('a tier with no end never expires', () => {
        expect(tierAssignmentStatus({ tierId: 'gold', tierAssignedOn: '2020-01-01' }, { id: 'gold', validity: null }, '2026-11-24'))
            .toEqual({ state: 'active', until: null });
    });

    it('none when no tier is assigned, the tier is missing or a different tier is loaded', () => {
        expect(tierAssignmentStatus({}, gold, '2026-11-24').state).toBe('none');
        expect(tierAssignmentStatus({ tierId: 'gold', tierAssignedOn: '2026-11-24' }, null, '2026-11-24').state).toBe('none');
        expect(tierAssignmentStatus({ tierId: 'silver', tierAssignedOn: '2026-11-24' }, gold, '2026-11-24').state).toBe('none');
    });

    it('changing the tier validity moves everyone’s end date', () => {
        const r = { tierId: 'gold', tierAssignedOn: '2026-01-01' };
        expect(tierAssignmentStatus(r, gold, '2026-11-24').state).toBe('expired');
        expect(tierAssignmentStatus(r, { id: 'gold', validity: { value: 12, unit: 'months' } }, '2026-11-24').state).toBe('active');
    });
});

describe('helpers', () => {
    it('daysLeft counts today', () => {
        expect(daysLeft('2026-11-24', '2026-11-24')).toBe(1);
        expect(daysLeft('2026-11-30', '2026-11-24')).toBe(7);
        expect(daysLeft('2026-11-01', '2026-11-24')).toBe(0);
        expect(daysLeft(null, '2026-11-24')).toBeNull();
    });

    it('hasPricing keeps a tier-only customer', () => {
        const empty = { defaultDiscountPct: 0, categoryDiscounts: {}, itemOverrides: {} };
        expect(hasOwnDiscount(empty)).toBe(false);
        expect(hasPricing(empty)).toBe(false);
        expect(hasPricing({ ...empty, tierId: 'gold' })).toBe(true);
        expect(hasOwnDiscount({ ...empty, defaultDiscountPct: 5 })).toBe(true);
    });

    it('validityLabel', () => {
        expect(validityLabel({ value: 6, unit: 'months' })).toBe('6 months');
        expect(validityLabel({ value: 1, unit: 'days' })).toBe('1 day');
        expect(validityLabel(null)).toBe('No end');
    });
});

describe('tierOtpState', () => {
    const base = { otpOn: true, requireOtp: true, partyId: 'ravi_9876543210', tierId: 'gold' };

    it('off when the tier or the screen does not use OTP', () => {
        expect(tierOtpState({ ...base, requireOtp: false, verified: null })).toBe('off');
        expect(tierOtpState({ ...base, requireOtp: undefined, verified: null })).toBe('off');
        expect(tierOtpState({ ...base, otpOn: false, verified: null })).toBe('off');
    });

    it('needed until this customer verifies this tier', () => {
        expect(tierOtpState({ ...base, verified: null })).toBe('needed');
        expect(tierOtpState({ ...base, verified: { partyId: 'ravi_9876543210', tierId: 'gold' } })).toBe('verified');
    });

    it("another customer's or another tier's code does not count", () => {
        expect(tierOtpState({ ...base, verified: { partyId: 'amit_9000000000', tierId: 'gold' } })).toBe('needed');
        expect(tierOtpState({ ...base, verified: { partyId: 'ravi_9876543210', tierId: 'silver' } })).toBe('needed');
    });
});

describe('tierOverlap', () => {
    const rules = (d: number, cats: Record<string, number> = {}, items: Record<string, number> = {}) => ({
        defaultDiscountPct: d,
        categoryDiscounts: cats,
        itemOverrides: Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { name: k, type: 'percent' as const, value: v }])),
    });

    it('all items: the bigger % is used', () => {
        expect(tierOverlap(rules(5), rules(10)).rows).toEqual([{ key: '*', own: 5, tier: 10, winner: 'tier' }]);
        expect(tierOverlap(rules(12), rules(10)).rows).toEqual([{ key: '*', own: 12, tier: 10, winner: 'own' }]);
    });

    it("a category is compared with the other side's category, else its all-items %", () => {
        expect(tierOverlap(rules(5), rules(0, { grocery: 15 })).rows)
            .toEqual([{ key: 'grocery', own: 5, tier: 15, winner: 'tier' }]);
        expect(tierOverlap(rules(0, { grocery: 20 }), rules(10, { grocery: 15 })).rows)
            .toEqual([{ key: 'grocery', own: 20, tier: 15, winner: 'own' }]);
    });

    it('no rows when only one side has a %, or both are the same', () => {
        expect(tierOverlap(rules(0), rules(10)).rows).toEqual([]);
        expect(tierOverlap(rules(10), rules(10)).rows).toEqual([]);
    });

    it('flags item prices for an item-by-item check', () => {
        expect(tierOverlap(rules(0, {}, { p: 20 }), rules(10)).items).toBe(true);
        expect(tierOverlap(rules(5), rules(10)).items).toBe(false);
        expect(tierOverlap(rules(0, {}, { p: 20 }), rules(0)).items).toBe(false);
    });
});
