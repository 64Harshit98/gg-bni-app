export interface StoreOffer {
    id: string;
    title: string;               // blank = auto ("FLAT ₹75 OFF")
    description: string;         // blank = auto line
    discountType: 'flat' | 'percent';
    discountValue: number;
    minOrderValue: number;       // 0 = no minimum
    minQty: number;              // 0 = no minimum
    scope: 'cart' | 'items';
    itemIds: string[];           // only used when scope === 'items'
    startDate: string;           // 'YYYY-MM-DD', '' = from now
    endDate: string;             // 'YYYY-MM-DD', '' = no expiry (inclusive)
    perCustomerLimit: number;    // 0 = unlimited (used in apply phase)
    totalLimit: number;          // 0 = unlimited
    usedCount?: number;          // bumped in apply phase
    active: boolean;
}

const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export const offerTitle = (o: StoreOffer) =>
    o.title.trim() || (o.discountType === 'percent' ? `${o.discountValue}% OFF` : `FLAT ${inr(o.discountValue)} OFF`);

export const offerNote = (o: StoreOffer) =>
    o.description.trim() ||
    [
        o.minOrderValue > 0 ? `Minimum order ${inr(o.minOrderValue)}` : 'No minimum order',
        o.minQty > 0 ? `Minimum ${o.minQty} qty` : '',
        o.scope === 'items' ? 'On selected products' : '',
    ].filter(Boolean).join(' · ');

const todayStr = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

export const isOfferLive = (o: StoreOffer, today = todayStr()) =>
    o.active &&
    (!o.startDate || o.startDate <= today) &&
    (!o.endDate || o.endDate >= today) &&
    !(o.totalLimit > 0 && (o.usedCount ?? 0) >= o.totalLimit);

/** Offers a customer should see on a product page: cart-wide ones + ones that target this item. */
export const getVisibleOffers = (offers: StoreOffer[] | null | undefined, itemId?: string | number): StoreOffer[] =>
    (offers ?? []).filter((o) =>
        isOfferLive(o) && (o.scope === 'cart' || (itemId != null && (o.itemIds ?? []).includes(String(itemId)))));

export interface OfferLine { itemId: string; qty: number; total: number } // total = line amount incl. GST

export interface OfferEvaluation { applicable: boolean; discount: number; reason?: string }

/** Offers worth showing in the cart: cart-wide ones + ones whose products are in the cart. */
export const getCartOffers = (offers: StoreOffer[] | null | undefined, cartItemIds: string[]): StoreOffer[] =>
    (offers ?? []).filter((o) =>
        isOfferLive(o) && (o.scope === 'cart' || (o.itemIds ?? []).some((id) => cartItemIds.includes(id))));

/** Can this offer apply to the cart right now, and how much does it take off? */
export const evaluateOffer = (o: StoreOffer, lines: OfferLine[]): OfferEvaluation => {
    const pool = o.scope === 'cart' ? lines : lines.filter((l) => (o.itemIds ?? []).includes(l.itemId));
    if (pool.length === 0) return { applicable: false, discount: 0, reason: 'Add the offer products to your cart to use this offer.' };

    const total = pool.reduce((s, l) => s + l.total, 0);
    const qty = pool.reduce((s, l) => s + l.qty, 0);

    if (o.minOrderValue > 0 && total < o.minOrderValue)
        return { applicable: false, discount: 0, reason: `Add ${inr(o.minOrderValue - total)} more to use this offer.` };
    if (o.minQty > 0 && qty < o.minQty)
        return { applicable: false, discount: 0, reason: `Add ${o.minQty - qty} more item${o.minQty - qty === 1 ? '' : 's'} to use this offer.` };

    const raw = o.discountType === 'percent' ? (total * o.discountValue) / 100 : o.discountValue;
    return { applicable: true, discount: Math.round(Math.min(raw, total) * 100) / 100 };
};