import type { CartItem, CatalogueSalesSettings } from './checkOut.types';
import { addOnStockOf, resolveLineTaxType } from '../../constants/models';
import type { OfferLine } from '../../Catalogue/Orders/hooks/offers';
import { linePoints } from '../../lib/itemPoints';

/** Identifies one checkout line (item + pack + add-ons). Same format as the storefront cart's line key. */
export const lineKeyOf = (i: { id: string | number; lineKey?: string }) => i.lineKey ?? String(i.id);

/** " + Extra cheese, Thin crust" for lines that have add-ons, otherwise "" (same text as POS invoices). */
export const addOnSuffix = (i: object) => {
    const a = (i as { addOns?: { name: string }[] }).addOns;
    return a?.length ? ` + ${a.map((o) => o.name).join(', ')}` : '';
};

// ─────────────────────────────────────────────────────────────────────────
// This file holds calculation functions moved verbatim out of CheckOut.tsx
// (formatting/hoisting only — no behavior changes). This is a verbatim
// extraction, not a consolidation and not a bug fix. CheckOut's calculation
// logic has several known divergences from Orders'/Sales'/Purchase's
// equivalent logic — all preserved exactly as-is, documented here instead of
// "fixed":
//
// 1. STRUCTURAL: no per-line taxType. Orders/Sales/Purchase resolve tax
//    mode per line item (item.taxType). CheckOut instead applies ONE bill-
//    level tax mode (derived from CatalogueSalesSettings.gstScheme/taxType)
//    to every line in the cart uniformly — see deriveTaxContext(). CartItem
//    (checkOut.types.ts) has no taxType field at all.
//
// 2. GATING: unlike shared/calculations/itemCalculations.ts's isTaxEnabled
//    (which requires gstScheme === 'regular' AND taxType !== 'NONE'),
//    CheckOut's applyExclusiveTax only ever checks
//    `scheme === 'regular' && taxType === 'exclusive'` — there is no
//    "taxType !== NONE" style gate here at all, and any taxType value other
//    than the literal string 'exclusive' is treated as inclusive whenever
//    scheme === 'regular' (see computeCartTotals / buildOrderLineItems).
//    This is NOT a pure drop-in match for the shared calculateLineTax()
//    (which zeroes tax for any unrecognized taxType string), so it is left
//    inline rather than wired to shared/calculations/itemCalculations.ts.
//
// 3. NO resolveUnitPrice-style fallback. Orders' resolveUnitPrice falls back
//    through effectiveUnitPrice ?? customPrice ?? salesPrice ?? mrp ?? 0.
//    CheckOut uses `item.salesPrice` directly everywhere (both in the live
//    cart totals and in the save-time line builder) with no such chain.
//
// 4. FIXED: buildOrderLineItems used to compute inclusive-mode tax
//    (`lineBaseAmount / (1 + taxRate / 100)`) whenever `applyExclusiveTax`
//    was false — including when scheme was 'exempt'/'composition', which
//    has no tax at all. Unlike computeCartTotals above (which explicitly
//    branches on `scheme === 'regular'` first), buildOrderLineItems never
//    checked scheme, so a Composition-scheme order with items carrying a
//    nonzero catalog tax rate got a phantom tax amount extracted and saved
//    — the checkout screen showed ₹0 tax (computeCartTotals gated
//    correctly) but the saved order didn't. Fixed by adding the same
//    `scheme === 'regular'` gate; non-regular schemes now save taxAmount=0.
//
// 5. FIXED (was the biggest divergence): buildUpcomingSyncPayload() (used
//    by the "syncToUpcoming" draft-order writer that fires on every
//    quantity change) used to compute
//    `finalPrice: item.salesPrice * item.quantity` for every line with NO
//    tax split applied at all, regardless of scheme/taxType. In 'exclusive'
//    tax mode this made the draft "upcoming_<user>" order's
//    totalAmount/roundOff systematically UNDERSTATE the real payable total
//    (which does include the tax add-on once placeOrder() actually runs via
//    buildOrderLineItems + computeCartTotals). Fixed by having
//    buildUpcomingSyncPayload take the same scheme/taxType computed by
//    deriveTaxContext() and apply the identical exclusive-tax branch
//    computeCartTotals uses, so the draft total now matches what checkout
//    will actually charge in every tax mode.
// ─────────────────────────────────────────────────────────────────────────

export interface TaxContext {
    scheme: string;
    taxType: string;
    applyExclusiveTax: boolean;
}

// Moved verbatim from the top of the CartPage component body (previously
// ~L347-354, computed inline from salesSettings on every render).
export const deriveTaxContext = (salesSettings: CatalogueSalesSettings | null): TaxContext => {
    // No scheme saved = "None", same default Catalogue Sales Settings shows the owner
    // (this used to assume Regular and quietly take GST out of every price).
    const scheme = salesSettings?.gstScheme?.toLowerCase() || 'none';
    const taxType = salesSettings?.taxType?.toLowerCase() || 'inclusive';
    const applyExclusiveTax = scheme === 'regular' && taxType === 'exclusive';
    return { scheme, taxType, applyExclusiveTax };
};

export interface CartTotals {
    baseSubtotal: number;
    totalTaxAmount: number;
    subtotal: number;
    totalPay: number;
}

// ─────────────────────────────────────────────────────────────────────────
// LIVE-UI TOTALS
// Called from: CheckOut.tsx render body, previously the inline
// `cartItems.reduce(...)` (L356-388) plus `Math.round(subtotal)` (L390) that
// drives the on-screen Subtotal/Tax/Total Pay figures and the sticky
// mobile/desktop summary panels. Moved verbatim.
// ─────────────────────────────────────────────────────────────────────────
export const computeCartTotals = (
    cartItems: CartItem[],
    scheme: string,
    taxType: string
): CartTotals => {
    let totalTaxAmount = 0;
    let baseSubtotal = 0;

    const subtotal = cartItems.reduce((acc, item) => {
        const qty = item.quantity;
        const price = item.salesPrice;
        const taxRate = item.tax || 0;

        let itemBaseAmount = 0;
        let itemTaxAmount = 0;
        let itemTotalAmount = 0;

        if (scheme === 'regular') {
            if (resolveLineTaxType(item, taxType) === 'exclusive') {
                // EXCLUSIVE: Tax is calculated on top of the base price
                itemBaseAmount = price * qty;
                itemTaxAmount = itemBaseAmount * (taxRate / 100);
                itemTotalAmount = itemBaseAmount + itemTaxAmount;
            } else {
                // INCLUSIVE: Tax is already inside the price, we extract it
                itemTotalAmount = price * qty;
                itemBaseAmount = itemTotalAmount / (1 + (taxRate / 100));
                itemTaxAmount = itemTotalAmount - itemBaseAmount;
            }
        } else {
            // EXEMPT / COMPOSITION: No tax to display or calculate
            itemBaseAmount = price * qty;
            itemTaxAmount = 0;
            itemTotalAmount = itemBaseAmount;
        }

        baseSubtotal += itemBaseAmount;
        totalTaxAmount += itemTaxAmount;

        return acc + itemTotalAmount;
    }, 0);

    const totalPay = Math.round(subtotal);

    return { baseSubtotal, totalTaxAmount, subtotal, totalPay };
};

// Per-line amount incl. GST, same rule as computeCartTotals. Offers are evaluated on these.
export const cartLineTotals = (cartItems: CartItem[], scheme: string, taxType: string): OfferLine[] =>
    cartItems.map((item) => {
        const base = item.salesPrice * item.quantity;
        const total = scheme === 'regular' && resolveLineTaxType(item, taxType) === 'exclusive' ? base + base * ((item.tax || 0) / 100) : base;
        return { itemId: String(item.id), qty: item.quantity, total };
    });

/**
 * Applies an offer's discount straight into the item prices (not as a bill discount).
 * The discount is shared across eligible lines by their amount; GST is then worked out on
 * the new prices, so the payable total drops by the offer amount in every tax mode.
 * `saved` is what the customer actually saves after rounding the unit prices to paise.
 */
export const applyOfferToCart = <T extends CartItem>(
    cartItems: T[],
    discount: number,
    scheme: string,
    taxType: string,
    isEligible: (itemId: string) => boolean
): { items: T[]; saved: number } => {
    if (!(discount > 0)) return { items: cartItems, saved: 0 };
    //const exclusive = scheme === 'regular' && taxType === 'exclusive';
    const lines = cartLineTotals(cartItems, scheme, taxType);
    const poolTotal = lines.reduce((s, l) => s + (isEligible(l.itemId) ? l.total : 0), 0);
    if (poolTotal <= 0) return { items: cartItems, saved: 0 };

    let saved = 0;
    const items = cartItems.map((c, i) => {
        const qty = Number(c.quantity) || 0;
        if (qty <= 0 || !isEligible(lines[i].itemId)) return c;

        const unit = Number(c.salesPrice) || 0;
        const rate = scheme === 'regular' && resolveLineTaxType(c, taxType) === 'exclusive'
            ? 1 + (Number(c.tax) || 0) / 100 : 1;
        const share = (discount * lines[i].total) / poolTotal;         // this line's part, GST included
        const addOnSum = (((c as { addOns?: { price?: number }[] }).addOns) ?? [])
            .reduce((s, a) => s + (Number(a.price) || 0), 0);
        const maxCut = Math.max(0, (unit - addOnSum) * qty);           // add-on prices stay untouched
        const cut = Math.min(share / rate, maxCut);

        const newUnit = Math.round(((unit * qty - cut) / qty) * 100) / 100;
        saved += (unit - newUnit) * qty * rate;
        return { ...c, salesPrice: newUnit, offerOriginalPrice: unit } as T;
    });
    return { items, saved: Math.round(saved * 100) / 100 };
};

// Moved verbatim from the `isMovValid` closure (previously ~L392-395).
export const isMinimumOrderValueMet = (
    salesSettings: CatalogueSalesSettings | null,
    totalPay: number
): boolean => {
    if (!salesSettings) return true;
    return totalPay >= (salesSettings.minimumOrderValue || 0);
};

// Moved verbatim from `placeOrder` (previously L444):
// `const roundOffAmt = Number((totalPay - subtotal).toFixed(2));`
export const computeOrderRoundOff = (totalPay: number, subtotal: number): number => {
    return Number((totalPay - subtotal).toFixed(2));
};

export interface OrderLineItem {
    id: string;
    itemId: string;
    groupId: string | undefined;
    name: string;
    quantity: number;
    mrp: number;
    salesPrice: number;
    effectiveUnitPrice: number;
    tax: number;
    taxRate: number;
    taxType: string;
    taxableAmount: number;
    taxAmount: number;
    finalPrice: number;
    note: string;
    image: string;
    unit: string;
    unitMultiplier: number;
    addOnStock?: { itemId: string; qty: number }[]; // linked inventory items per 1 unit (used when the order is returned)
    itemTaxType?: 'inclusive' | 'exclusive';
}

// ─────────────────────────────────────────────────────────────────────────
// SAVE-TIME PER-LINE RECOMPUTE
// Called from: CheckOut.tsx `placeOrder`, as the `items: cartItems.map(...)`
// closure inside the Firestore transaction.set() call (previously
// ~L460-502), which builds the item rows actually written to the `Orders`
// collection. Moved verbatim, including the redundant double-division noted
// in divergence #4 above and the salesPrice-only base price (divergence #3).
// ─────────────────────────────────────────────────────────────────────────
export const buildOrderLineItems = (
    cartItems: CartItem[],
    scheme: string,
    taxType: string,
    _applyExclusiveTax: boolean
): OrderLineItem[] => {
    return cartItems.map(i => {
        const originalUnitPrice = Number(i.salesPrice);
        const qty = Number(i.quantity);
        const taxRate = Number(i.tax || 0);
        const tierLabel = (i as any).tierLabel;
        const lineMode = resolveLineTaxType(i, taxType);
        const displayName = `${tierLabel ? `${i.name} - ${tierLabel}` : i.name}${addOnSuffix(i)}`;

        let lineBaseAmount = originalUnitPrice * qty;
        let lineTaxAmount = 0;
        let lineFinalAmount = lineBaseAmount;
        let lineTaxableAmount = lineBaseAmount;

        // Tax only ever applies under scheme === 'regular' — Composition/Exempt
        // must save zero tax, matching computeCartTotals' live-UI branching
        // above. Without this gate, the "inclusive" fallback below would
        // extract a phantom tax amount from the price using the item's own
        // catalog tax rate even when the bill's scheme has no tax at all —
        // the checkout screen showed ₹0 tax (computeCartTotals gates
        // correctly), but the saved order ended up with a nonzero taxAmount.
        if (scheme === 'regular') {
            if (lineMode === 'exclusive') {
                lineTaxAmount = lineBaseAmount * (taxRate / 100);
                lineFinalAmount = lineBaseAmount + lineTaxAmount;
                lineTaxableAmount = lineBaseAmount;
            } else {
                // Inclusive: tax is already inside the price, extract it
                lineFinalAmount = lineBaseAmount;
                lineTaxableAmount = lineBaseAmount / (1 + (taxRate / 100));
                lineTaxAmount = lineBaseAmount - lineTaxableAmount;
            }
        }

        let itemTaxTypeToSave = 'Inclusive';
        if (scheme === 'exempt' || scheme === 'composition') {
            itemTaxTypeToSave = scheme.charAt(0).toUpperCase() + scheme.slice(1);
        } else if (lineMode === 'exclusive') {
            itemTaxTypeToSave = 'Exclusive';
        }

        return {
            id: String(i.id),
            itemId: String(i.id),
            groupId: i.groupId || i.category,
            name: displayName,
            quantity: qty,
            mrp: Number(i.mrp),
            salesPrice: originalUnitPrice,
            effectiveUnitPrice: originalUnitPrice,
            tax: taxRate,
            taxRate: taxRate,
            taxType: itemTaxTypeToSave,
            ...(i.itemTaxType ? { itemTaxType: i.itemTaxType } : {}),
            // 👇 FIX: Wrap these 3 in toFixed(2) to clean up decimals in DB
            taxableAmount: Number(lineTaxableAmount.toFixed(2)),
            taxAmount: Number(lineTaxAmount.toFixed(2)),
            finalPrice: Number(lineFinalAmount.toFixed(2)),
            note: i.note,
            image: i.imageUrl || "",
            unit: i.unit || "pcs",
            unitMultiplier: i.unitMultiplier || 1,
            ...(addOnStockOf(i as any).length > 0 ? { addOnStock: addOnStockOf(i as any) } : {})
        };
    });
};

export interface OrderLevelTotals {
    itemsBase: number;
    tax: number;
    expenses: number;
    discount: number;
    raw: number;
    total: number;
    roundOff: number;
}

// ─────────────────────────────────────────────────────────────────────────
// SAVE-TIME ORDER-LEVEL TOTAL
// Aggregates the already-computed per-line taxableAmount/taxAmount from
// buildOrderLineItems (itemsBase + tax + expenses - discount, rounded and
// clamped at 0) — the exact same aggregation shape as Orders'
// computeOrderTotals (orders.calculations.ts), so an order's persisted
// totalAmount/totalTax can never drift from what the edit-save flow would
// compute for the same items later. Used by usePlaceOrder so the order
// document is saved complete and correct at checkout time, the same way
// Sales saves its invoice totals once at payment time.
// ─────────────────────────────────────────────────────────────────────────
export const computeOrderLevelTotals = (
    items: OrderLineItem[],
    expenses: { amount: number | string }[] | undefined,
    discount: number
): OrderLevelTotals => {
    const itemsBase = items.reduce((sum, i) => sum + i.taxableAmount, 0);
    const tax = items.reduce((sum, i) => sum + i.taxAmount, 0);
    const expensesTotal = (expenses || []).reduce(
        (sum, e) => sum + (parseFloat(String(e.amount)) || 0),
        0
    );
    const raw = itemsBase + tax + expensesTotal - discount;
    const total = Math.round(Math.max(0, raw));
    const roundOff = Number((total - raw).toFixed(2));

    return { itemsBase, tax, expenses: expensesTotal, discount, raw, total, roundOff };
};

/**
 * An Upcoming (draft) order's lines with GST worked out from the shop's CURRENT GST
 * settings and each item's current rate — run when the owner confirms the draft.
 * Drafts were saved from the buyer's cart without tax fields (and the cart can hold an
 * old rate), so without this a confirmed draft became an order with no GST at all.
 * Prices / quantities stay as they are; the bill discount and expenses on the draft count.
 */
export const retaxDraftOrder = (
    order: { items?: any[]; expenses?: { amount: number | string }[]; manualDiscount?: number },
    ctx: TaxContext,
    rateOf: (line: any) => number | undefined,
    /** Item points per unit from the fresh item master (undefined = leave the line's points alone). */
    pointsOf?: (line: any) => number | undefined
) => {
    const lines = order.items || [];
    const built = buildOrderLineItems(lines.map((l) => ({
        id: l.id,
        name: '',
        category: '',
        mrp: Number(l.mrp) || 0,
        salesPrice: Number(l.effectiveUnitPrice ?? l.customPrice ?? l.salesPrice) || 0,
        quantity: Number(l.quantity) || 0,
        image: '',
        note: '',
        unit: l.unit,
        unitMultiplier: l.unitMultiplier,
        tax: rateOf(l) ?? Number(l.tax ?? l.taxRate ?? 0),
        itemTaxType: l.itemTaxType,
    })), ctx.scheme, ctx.taxType, ctx.applyExclusiveTax);

    const items = lines.map((l, i) => {
        const per = pointsOf?.(l);
        return {
            ...l,
            itemId: l.itemId || l.docId || l.id,
            effectiveUnitPrice: built[i].effectiveUnitPrice,
            tax: built[i].tax,
            taxRate: built[i].taxRate,
            taxType: built[i].taxType,
            taxableAmount: built[i].taxableAmount,
            taxAmount: built[i].taxAmount,
            finalPrice: built[i].finalPrice,
            ...(per !== undefined ? {
                pointsPerUnit: per,
                itemPoints: linePoints({
                    pointsPerUnit: per,
                    quantity: Number(l.quantity) || 0,
                    tierLabel: l.tierLabel,
                    unitMultiplier: Number(l.unitMultiplier) || 1,
                }),
            } : {}),
        };
    });
    const totals = computeOrderLevelTotals(built, order.expenses, Number(order.manualDiscount) || 0);
    return {
        items,
        totalAmount: totals.total,
        roundOff: totals.roundOff,
        totalTax: Number(totals.tax.toFixed(2)),
        baseAmount: Number(totals.itemsBase.toFixed(2)),
        gstScheme: ctx.scheme,
        taxType: ctx.taxType,
        ...(pointsOf ? { itemPointsTotal: items.reduce((s, i: any) => s + (Number(i.itemPoints) || 0), 0) } : {}),
    };
};

export interface UpcomingSyncItem {
    id: string;
    docId: string;
    name: string;
    quantity: number;
    mrp: number;
    salesPrice: number;
    unit: string | undefined;
    unitMultiplier: number;
    finalPrice: number;
    // GST fields, same as a placed order's lines (buildOrderLineItems) — a draft the
    // owner confirms becomes the order, so it must carry its tax like one
    effectiveUnitPrice: number;
    tax: number;
    taxRate: number;
    taxType: string;
    taxableAmount: number;
    taxAmount: number;
    itemTaxType?: 'inclusive' | 'exclusive';
}

export interface UpcomingSyncPayload {
    itemsForFirebase: UpcomingSyncItem[];
    totalAmount: number;
    roundOff: number;
    totalTax: number;
    baseAmount: number;
}

// ─────────────────────────────────────────────────────────────────────────
// UPCOMING-DRAFT SYNC TOTALS
// Called from: CheckOut.tsx `syncToUpcoming`, fired on every quantity
// change / item removal while step === 1 (previously ~L210-230). Writes the
// live-editing draft order (`upcoming_<userKey>`) to Firestore.
//
// FIX (previously divergence #5 in the file header comment): this used to
// always compute `finalPrice = salesPrice * quantity` with no tax split at
// all, regardless of scheme/taxType — so in 'exclusive' tax mode the draft
// order's totalAmount understated what `placeOrder` actually charges (via
// computeCartTotals/buildOrderLineItems, which do apply exclusive tax).
// Now takes the same `scheme`/`taxType` computed by `deriveTaxContext` and
// applies the identical per-item branch logic `computeCartTotals` above
// uses, so the live draft total and the final placed-order total agree in
// every tax mode, not just 'inclusive'.
// ─────────────────────────────────────────────────────────────────────────
export const buildUpcomingSyncPayload = (
    updatedCart: CartItem[],
    scheme: string,
    taxType: string
): UpcomingSyncPayload => {
    // Exactly the lines placeOrder() would save (same tax split, same rounding)
    const applyExclusiveTax = scheme === 'regular' && taxType === 'exclusive';
    const lines = buildOrderLineItems(updatedCart, scheme, taxType, applyExclusiveTax);

    const itemsForFirebase: UpcomingSyncItem[] = updatedCart.map((item, idx) => ({
        id: String(item.id),
        docId: String(item.id),
        name: item.name + addOnSuffix(item),
        quantity: item.quantity,
        mrp: item.mrp,
        salesPrice: item.salesPrice,
        unit: item.unit,
        unitMultiplier: item.unitMultiplier || 1,
        finalPrice: lines[idx].finalPrice,
        effectiveUnitPrice: lines[idx].effectiveUnitPrice,
        tax: lines[idx].tax,
        taxRate: lines[idx].taxRate,
        taxType: lines[idx].taxType,
        ...(item.itemTaxType ? { itemTaxType: item.itemTaxType } : {}),
        taxableAmount: lines[idx].taxableAmount,
        taxAmount: lines[idx].taxAmount,
    }));

    const totals = computeOrderLevelTotals(lines, [], 0);
    return {
        itemsForFirebase,
        totalAmount: totals.total,
        roundOff: totals.roundOff,
        totalTax: Number(totals.tax.toFixed(2)),
        baseAmount: Number(totals.itemsBase.toFixed(2)),
    };
};
