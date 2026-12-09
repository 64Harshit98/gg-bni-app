// Party-wise fixed pricing (customer-wise on Sales, supplier-wise on Purchase).
//
// These helpers only work out what the party's agreed price would be. The billing
// screens apply it (automatically when a party is picked, with Revert on each line).
// Sales totals / tax / PDF keep reading customPrice + discount, so the three
// calculation functions in sales.calculations.ts are untouched.

import type { CustomerPricingRule } from '../../constants/models';
import { applyLineRounding } from '../Master/Sales/sales.calculations';
import { omitKeys } from '../../lib/omitKeys';

/**
 * A line's "don't auto-apply" marker: 'manual' after a hand-edited price (never
 * auto-apply over it), or a party id after the user tapped Revert for that party.
 */
export const MANUAL_PRICE_SKIP = 'manual';

/** Cart-only fields that back Revert / auto-apply — never saved on the invoice. */
export const CART_ONLY_CUSTOMER_KEYS = ['preCustomerPrice', 'preCustomerDiscount', 'preCustomerDiscount2', 'customerPriceSkip'] as const;
const CUSTOMER_PRICE_KEYS = [
    'customerDiscountPct', 'customerDiscountSource', 'customerPricingFor', 'customerPricingName',
    'customerTierId', 'customerTierName',
    ...CART_ONLY_CUSTOMER_KEYS,
] as const;

/** The line without any customer-price tag or marker (price fields untouched). */
export const withoutCustomerPrice = <T extends object>(line: T): T => omitKeys(line, CUSTOMER_PRICE_KEYS);

/** Same for Purchase lines and the supplier's agreed price. */
export const CART_ONLY_SUPPLIER_KEYS = ['preSupplierPrice', 'preSupplierDiscount', 'preSupplierDiscount2', 'supplierPriceSkip'] as const;
const SUPPLIER_PRICE_KEYS = [
    'supplierDiscountPct', 'supplierDiscountSource', 'supplierPricingFor', 'supplierPricingName',
    ...CART_ONLY_SUPPLIER_KEYS,
] as const;
export const withoutSupplierPrice = <T extends object>(line: T): T => omitKeys(line, SUPPLIER_PRICE_KEYS);

export type CustomerDiscountSource = 'item' | 'category' | 'default';

/** The discount part of a party rule — a customer's own rule or a customer tier. */
export type DiscountRuleShape = Pick<CustomerPricingRule, 'isActive' | 'defaultDiscountPct' | 'categoryDiscounts' | 'itemOverrides'>;

export interface ResolvedCustomerDiscount {
    type: 'percent' | 'netPrice';
    value: number;
    source: CustomerDiscountSource;
}

/** The minimal line shape the helpers need (a Sales cart line satisfies it). */
export interface PricedLine {
    productId?: string;
    itemGroupId?: string;
    itemGroupIds?: string[];
    tierId?: string;
    mrp?: number;
    salesPrice?: number;
    /** Purchase only: the item's purchase rate (used when the item has no MRP). */
    basePrice?: number;
    customPrice?: number | string;
    isCustomAmount?: boolean;
}

export interface CustomerPriceSuggestion {
    net: number;          // suggested net unit price (before add-ons)
    discount: number;     // % off the base (MRP, else sale price / purchase rate), 2 decimals
    pct: number;          // the rule's % (or the effective % for a fixed net price)
    source: CustomerDiscountSource;
    /** Set when the price came from the customer's tier rather than their own rule. */
    tierId?: string;
    tierName?: string;
}

const clampPct = (n: unknown) => {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return 0;
    return Math.min(v, 100);
};

/** Item override → best category % → customer default %. Null when nothing applies. */
export const resolveCustomerDiscount = (
    rule: DiscountRuleShape | null | undefined,
    line: PricedLine
): ResolvedCustomerDiscount | null => {
    if (!rule || !rule.isActive) return null;

    const override = line.productId ? rule.itemOverrides?.[line.productId] : undefined;
    if (override && Number(override.value) > 0) {
        // A fixed net price is for the base unit; a tier pack falls through to the % rules.
        if (override.type === 'percent') {
            const pct = clampPct(override.value);
            if (pct > 0) return { type: 'percent', value: pct, source: 'item' };
        } else if (!line.tierId) {
            return { type: 'netPrice', value: Number(override.value), source: 'item' };
        }
    }

    const groupIds = new Set<string>(
        [line.itemGroupId, ...(line.itemGroupIds ?? [])].filter((g): g is string => !!g)
    );
    let bestCategory = 0;
    groupIds.forEach(g => {
        bestCategory = Math.max(bestCategory, clampPct(rule.categoryDiscounts?.[g]));
    });
    if (bestCategory > 0) return { type: 'percent', value: bestCategory, source: 'category' };

    const def = clampPct(rule.defaultDiscountPct);
    if (def > 0) return { type: 'percent', value: def, source: 'default' };

    return null;
};

/**
 * Which rule prices this line — the customer's own rule or their tier. When only one has
 * a rule for the line, that one. When both do, the lower price wins (the bigger discount
 * for the customer); a tie keeps the customer's own rule. `netOf` prices the line with a
 * rule, ignoring what is already applied; without it the customer's own rule wins.
 * Chosen before the suggestion is worked out because a suggestion is also null when the
 * price is already applied — falling back on that would switch the line to the other rule.
 */
export const pickRuleForLine = <O extends DiscountRuleShape, T extends DiscountRuleShape>(
    own: O | null | undefined,
    tier: T | null | undefined,
    line: PricedLine,
    netOf?: (rule: DiscountRuleShape) => number | null
): { rule: O; fromTier: false } | { rule: T; fromTier: true } | null => {
    const ownHit = !!own && !!resolveCustomerDiscount(own, line);
    const tierHit = !!tier && !!resolveCustomerDiscount(tier, line);
    if (ownHit && tierHit && netOf) {
        const o = netOf(own!);
        const t = netOf(tier!);
        if (t !== null && (o === null || t < o - 0.005)) return { rule: tier!, fromTier: true };
        return { rule: own!, fromTier: false };
    }
    if (ownHit) return { rule: own!, fromTier: false };
    if (tierHit) return { rule: tier!, fromTier: true };
    return null;
};

/**
 * What the line would cost at the customer's agreed price — only returned when it is
 * different from the line's current net price. The party's agreed price always wins over the
 * item's own discount / slab price — higher or lower (e.g. item 10% off, customer only 5%).
 */
export const getCustomerPriceSuggestion = (
    line: PricedLine,
    rule: DiscountRuleShape | null | undefined,
    isRoundingEnabled = true,
    roundingInterval = 1,
    /** Sales Settings → "Apply item discount on sale price": the customer's % comes off the sale price */
    onSalePrice = false
): CustomerPriceSuggestion | null => {
    if (!line.productId || line.isCustomAmount) return null;

    const resolved = resolveCustomerDiscount(rule, line);
    if (!resolved) return null;

    const mrp = Number(line.mrp || 0);
    const sales = Number(line.salesPrice || 0);
    const base = onSalePrice && sales > 0 ? sales : (mrp > 0 ? mrp : sales);
    if (base <= 0) return null;

    let net = resolved.type === 'percent'
        ? base * (1 - resolved.value / 100)
        : resolved.value;
    net = applyLineRounding(net, isRoundingEnabled, roundingInterval, mrp);
    if (mrp > 0) net = Math.min(net, mrp);
    if (net <= 0) return null;

    const current = Number(line.customPrice);
    if (Number.isFinite(current) && current > 0 && Math.abs(net - current) < 0.005) return null;

    const discount = parseFloat((((base - net) / base) * 100).toFixed(2));
    const pct = resolved.type === 'percent' ? resolved.value : discount;
    return { net, discount, pct: parseFloat(pct.toFixed(2)), source: resolved.source };
};

/**
 * Supplier's agreed purchase rate (Busy-style party/item price structure):
 *  - a fixed rate set for the item -> that rate (any item);
 *  - item with MRP -> the supplier's % off MRP;
 *  - item without MRP -> the supplier's % off the item's purchase rate (`basePrice`).
 * Like Sales, it replaces the item's own purchase discount - returned whenever it differs.
 */
export const getSupplierPriceSuggestion = (
    line: PricedLine,
    rule: DiscountRuleShape | null | undefined,
    isRoundingEnabled = true,
    roundingInterval = 1
): CustomerPriceSuggestion | null => {
    if (!line.productId || line.isCustomAmount) return null;

    const resolved = resolveCustomerDiscount(rule, line);
    if (!resolved) return null;

    const mrp = Number(line.mrp || 0);
    const rate = Number(line.basePrice || 0);
    let net: number;
    if (resolved.type === 'netPrice') net = resolved.value;
    else if (mrp > 0) net = mrp * (1 - resolved.value / 100);
    else if (rate > 0) net = rate * (1 - resolved.value / 100);
    else return null;

    net = applyLineRounding(net, isRoundingEnabled, roundingInterval, mrp);
    if (mrp > 0) net = Math.min(net, mrp);
    if (net <= 0) return null;

    const current = Number(line.customPrice);
    if (Number.isFinite(current) && current > 0 && Math.abs(net - current) < 0.005) return null;

    // Disc% as the Purchase screen shows it: off MRP, else off the item's purchase rate
    const base = mrp > 0 ? mrp : rate;
    const discount = base > 0 ? parseFloat((((base - net) / base) * 100).toFixed(2)) : 0;
    const pct = resolved.type === 'percent' ? resolved.value : discount;
    return { net, discount, pct: parseFloat(pct.toFixed(2)), source: resolved.source };
};
