import { describe, it, expect } from 'vitest';
import type { CustomerPricingRule } from '../../constants/models';
import { getCustomerPriceSuggestion, getSupplierPriceSuggestion, pickRuleForLine, resolveCustomerDiscount, withoutCustomerPrice } from './customerPricing';

const rule = (over: Partial<CustomerPricingRule> = {}): CustomerPricingRule => ({
    customerId: '9999999999',
    customerName: 'Ravi Traders',
    customerNumber: '9999999999',
    isActive: true,
    defaultDiscountPct: 5,
    categoryDiscounts: { snacks: 10, drinks: 12 },
    itemOverrides: { x: { name: 'X', type: 'netPrice', value: 90 }, y: { name: 'Y', type: 'percent', value: 20 } },
    ...over,
});

describe('resolveCustomerDiscount', () => {
    it('uses item override, then best category, then default', () => {
        expect(resolveCustomerDiscount(rule(), { productId: 'y', itemGroupId: 'snacks' }))
            .toEqual({ type: 'percent', value: 20, source: 'item' });
        expect(resolveCustomerDiscount(rule(), { productId: 'p', itemGroupId: 'snacks', itemGroupIds: ['drinks'] }))
            .toEqual({ type: 'percent', value: 12, source: 'category' });
        expect(resolveCustomerDiscount(rule(), { productId: 'p', itemGroupId: 'other' }))
            .toEqual({ type: 'percent', value: 5, source: 'default' });
    });

    it('ignores inactive rules and empty rules', () => {
        expect(resolveCustomerDiscount(rule({ isActive: false }), { productId: 'y' })).toBeNull();
        expect(resolveCustomerDiscount(rule({ defaultDiscountPct: 0, categoryDiscounts: {}, itemOverrides: {} }), { productId: 'p' })).toBeNull();
    });

    it('applies a fixed net price only to the base unit, not a tier pack', () => {
        expect(resolveCustomerDiscount(rule(), { productId: 'x' })?.type).toBe('netPrice');
        expect(resolveCustomerDiscount(rule(), { productId: 'x', tierId: 'box' }))
            .toEqual({ type: 'percent', value: 5, source: 'default' });
    });
});

describe('getSupplierPriceSuggestion (Purchase)', () => {
    it('item with MRP: supplier % off MRP, replacing the item purchase discount', () => {
        // MRP ₹100, item normally bought at ₹70 (30% off); supplier gives 20% → ₹80
        const s = getSupplierPriceSuggestion(
            { productId: 'p', mrp: 100, basePrice: 70, customPrice: 70 }, rule({ defaultDiscountPct: 20 }));
        expect(s).toEqual({ net: 80, discount: 20, pct: 20, source: 'default' });
    });

    it('item without MRP: the supplier fixed rate', () => {
        const s = getSupplierPriceSuggestion(
            { productId: 'x', mrp: 0, basePrice: 100, customPrice: 100 }, rule());
        expect(s).toEqual({ net: 90, discount: 10, pct: 10, source: 'item' });
    });

    it('item without MRP and only a % rule: % off its purchase rate', () => {
        const s = getSupplierPriceSuggestion(
            { productId: 'p', itemGroupId: 'snacks', mrp: 0, basePrice: 80, customPrice: 80 }, rule());
        expect(s?.net).toBe(72);
        expect(s?.source).toBe('category');
    });

    it('nothing to do without MRP or rate, or when already at the supplier rate', () => {
        expect(getSupplierPriceSuggestion({ productId: 'p', mrp: 0, basePrice: 0, customPrice: 0 }, rule())).toBeNull();
        expect(getSupplierPriceSuggestion(
            { productId: 'p', mrp: 100, basePrice: 95, customPrice: 95 }, rule())).toBeNull();
    });
});

describe('getCustomerPriceSuggestion', () => {
    it('suggests the customer price off MRP', () => {
        const s = getCustomerPriceSuggestion(
            { productId: 'p', itemGroupId: 'snacks', mrp: 100, salesPrice: 95, customPrice: 95 }, rule());
        expect(s).toEqual({ net: 90, discount: 10, pct: 10, source: 'category' });
    });

    it("uses the customer's rate even when the item's own discount is bigger", () => {
        // Item sells at 10% off (₹90); customer is set to 5% → ₹95
        expect(getCustomerPriceSuggestion(
            { productId: 'p', mrp: 100, salesPrice: 90, customPrice: 90 }, rule())).toEqual(
            { net: 95, discount: 5, pct: 5, source: 'default' });
        // Slab price ₹94 → customer's 5% (₹95) still applies
        expect(getCustomerPriceSuggestion(
            { productId: 'p', mrp: 100, salesPrice: 100, customPrice: 94 }, rule())?.net).toBe(95);
    });

    it('returns nothing when the line is already at the customer price', () => {
        expect(getCustomerPriceSuggestion(
            { productId: 'p', mrp: 100, salesPrice: 95, customPrice: 95 }, rule())).toBeNull();
    });

    it('uses sale price as base when there is no MRP', () => {
        const s = getCustomerPriceSuggestion({ productId: 'p', mrp: 0, salesPrice: 200, customPrice: 200 }, rule());
        expect(s?.net).toBe(190);
        expect(s?.discount).toBe(5);
    });

    it('handles a fixed net price override', () => {
        const s = getCustomerPriceSuggestion({ productId: 'x', mrp: 120, salesPrice: 110, customPrice: 110 }, rule());
        expect(s).toEqual({ net: 90, discount: 25, pct: 25, source: 'item' });
    });

    it('never goes above MRP after rounding and never suggests for custom amounts', () => {
        const s = getCustomerPriceSuggestion(
            { productId: 'x', mrp: 89.5, salesPrice: 0, customPrice: 200 }, rule(), true, 10);
        expect(s!.net).toBeLessThanOrEqual(89.5);
        expect(getCustomerPriceSuggestion(
            { productId: 'p', mrp: 100, customPrice: 100, isCustomAmount: true }, rule())).toBeNull();
    });
});

describe('pickRuleForLine (customer own pricing vs tier)', () => {
    const gold = { isActive: true, defaultDiscountPct: 10, categoryDiscounts: { grocery: 15 }, itemOverrides: {} };

    it("customer's own item rule beats the tier", () => {
        const own = rule({ defaultDiscountPct: 0, categoryDiscounts: {} });
        expect(pickRuleForLine(own, gold, { productId: 'y', itemGroupId: 'grocery' })).toEqual({ rule: own, fromTier: false });
    });

    it('tier fills in where the customer has no rule for the line', () => {
        const own = rule({ defaultDiscountPct: 0, categoryDiscounts: {} });
        expect(pickRuleForLine(own, gold, { productId: 'p', itemGroupId: 'grocery' })).toEqual({ rule: gold, fromTier: true });
        expect(pickRuleForLine(null, gold, { productId: 'p' })).toEqual({ rule: gold, fromTier: true });
    });

    it("without a price check the customer's own rule wins where both match", () => {
        const own = rule({ defaultDiscountPct: 5, categoryDiscounts: {}, itemOverrides: {} });
        expect(pickRuleForLine(own, gold, { productId: 'p', itemGroupId: 'grocery' })?.fromTier).toBe(false);
    });

    describe('bigger discount wins (with a price check)', () => {
        // Same pricing the bill uses, ignoring what is already applied
        const netOf = (line: Parameters<typeof getCustomerPriceSuggestion>[0]) =>
            (r: Parameters<typeof getCustomerPriceSuggestion>[1]) =>
                getCustomerPriceSuggestion({ ...line, customPrice: undefined }, r, false)?.net ?? null;
        const line = { productId: 'p', itemGroupId: 'grocery', mrp: 200, salesPrice: 200 };
        const other = { productId: 'q', itemGroupId: 'snacks', mrp: 100, salesPrice: 100 };

        it("tier's bigger % beats the customer's own smaller %", () => {
            const own = rule({ defaultDiscountPct: 5, categoryDiscounts: {}, itemOverrides: {} });
            expect(pickRuleForLine(own, gold, line, netOf(line))).toEqual({ rule: gold, fromTier: true });   // 15% vs 5%
            expect(pickRuleForLine(own, gold, other, netOf(other))).toEqual({ rule: gold, fromTier: true }); // 10% vs 5%
        });

        it("customer's own bigger % beats the tier", () => {
            const own = rule({ defaultDiscountPct: 12, categoryDiscounts: {}, itemOverrides: {} });
            expect(pickRuleForLine(own, gold, other, netOf(other))?.fromTier).toBe(false); // 12% vs 10%
            expect(pickRuleForLine(own, gold, line, netOf(line))?.fromTier).toBe(true);    // 12% vs Gold grocery 15%
        });

        it("a fixed item price is compared as a price (₹160 beats Gold's ₹170)", () => {
            const own = rule({ defaultDiscountPct: 0, categoryDiscounts: {}, itemOverrides: { p: { name: 'P', type: 'netPrice', value: 160 } } });
            expect(pickRuleForLine(own, gold, line, netOf(line))?.fromTier).toBe(false);
            const dearer = rule({ defaultDiscountPct: 0, categoryDiscounts: {}, itemOverrides: { p: { name: 'P', type: 'netPrice', value: 180 } } });
            expect(pickRuleForLine(dearer, gold, line, netOf(line))?.fromTier).toBe(true);
        });

        it("a tie keeps the customer's own rule, and an applied price doesn't change the pick", () => {
            const own = rule({ defaultDiscountPct: 10, categoryDiscounts: {}, itemOverrides: {} });
            expect(pickRuleForLine(own, gold, other, netOf(other))?.fromTier).toBe(false);
            const applied = { ...line, customPrice: 170 };   // Gold's price already on the line
            expect(pickRuleForLine(own, gold, applied, netOf(applied))?.fromTier).toBe(true);
        });
    });

    it('a paused tier or no rules at all → nothing', () => {
        expect(pickRuleForLine(null, { ...gold, isActive: false }, { productId: 'p' })).toBeNull();
        expect(pickRuleForLine(null, null, { productId: 'p' })).toBeNull();
    });

    it('tier price uses the same maths as a customer rule', () => {
        expect(getCustomerPriceSuggestion({ productId: 'p', itemGroupId: 'grocery', mrp: 200, salesPrice: 200, customPrice: 200 }, gold, false))
            .toEqual({ net: 170, discount: 15, pct: 15, source: 'category' });
    });

    it('withoutCustomerPrice drops the tier tags', () => {
        expect(withoutCustomerPrice({ id: '1', customerTierId: 'gold', customerTierName: 'Gold', customerPricingFor: 'x' }))
            .toEqual({ id: '1' });
    });
});
