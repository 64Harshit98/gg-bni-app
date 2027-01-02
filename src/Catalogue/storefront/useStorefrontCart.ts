import { useCallback, useEffect, useMemo, useState } from 'react';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../../lib/Firebase';
import type { Item, AddOnOption } from '../../constants/models';
import { getSlabForQty } from '../../constants/models';
import type { CatalogueSalesSettings } from '../Settings/CatalogueSalesSetting';
import { getEffectivePriceInfo, hasQuantitySlabs } from '../../Pages/utils/pricingUtils';
import { buildUpcomingSyncPayload, deriveTaxContext } from '../CheckOut/checkOut.calculations';
import type { CartItem } from '../CheckOut/checkOut.types';
import { ensurePendingApprovalEntry } from '../hooks/ensureApprovalEntry';
import { safeGet, safeRemove, safeSet } from '../../lib/safeStorage';
import { randomId, readSavedCart } from './buyerStorage';
import { getMaxOrderQty } from './productState';
import { getLeadData, isLeadSubmitted, type CartLineItem } from './storefront.utils';
import { isFreeStore } from './storefrontPlan';

export type CartLine = { item: Item; quantity: number };

export const repriceForQty = (cartItem: Item, qty: number, source: Item): Item => {
    if ((cartItem as Item & AddOnLine).addOnKey) return cartItem; // add-on lines keep their own price
    if (!hasQuantitySlabs(source)) return cartItem;
    const slab = getSlabForQty(source, qty);
    if (slab) {
        return { ...cartItem, mrp: Number(source.mrp || 0), salesPrice: slab.salesPrice, discount: 0 };
    }
    const { salePrice, mrp } = getEffectivePriceInfo(source);
    return { ...cartItem, mrp, salesPrice: salePrice, discount: source.discount };
};

type AddOnLine = { addOns?: AddOnOption[]; addOnKey?: string };

// Same add-on combo = same key (order of selection doesn't matter)
const addOnKeyOf = (addOns: AddOnOption[]) => addOns.map((a) => a.id).sort().join('|');
const addOnText = (item: Item) => {
    const a = (item as Item & AddOnLine).addOns;
    return a?.length ? ` + ${a.map((o) => o.name).join(', ')}` : '';
};

const cartKey = (i: Item) => `${i.id}__${(i as CartLineItem).tierId || '__base__'}__${(i as Item & AddOnLine).addOnKey || ''}`;
/** Identifies one cart line (item + pack + add-ons). Pass to updateQuantity when an item has several lines. */
export const cartLineKey = cartKey;

const readCart = (): CartLine[] => readSavedCart<CartLine>();

const getGuestKey = () => {
    let key = safeGet('guest_uid');
    if (!key) {
        key = randomId();
        safeSet('guest_uid', key);
    }
    return key;
};

interface Options {
    companyId: string | null;
    settings: CatalogueSalesSettings | null;
    allItems: Item[];
    currentUser?: { uid?: string; name?: string } | null;
}

/** The customer's cart (kept in localStorage as temp_cart) plus the "Upcoming" draft order the owner sees. */
export const useStorefrontCart = ({ companyId, settings, allItems, currentUser }: Options) => {
    const [cart, setCart] = useState<CartLine[]>(readCart);
    const approvalEnabled = settings?.requireApproval === true;

    // Another tab (or the checkout page) changed the cart
    useEffect(() => {
        const onStorage = (e: StorageEvent) => { if (e.key === 'temp_cart') setCart(readCart()); };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);

    const syncToUpcoming = useCallback(async (updatedCart: CartLine[]) => {
        if (!companyId || updatedCart.length === 0) return;
        if (isFreeStore()) return; // Upcoming carts are a paid feature
        if (approvalEnabled && !isLeadSubmitted()) return;

        try {
            const leadData = getLeadData();
            const cleanNumber = (leadData.number || '').replace(/\D/g, '').trim();

            let userKey: string = safeGet('upcoming_user_key') || '';
            if (!userKey) {
                userKey = cleanNumber || currentUser?.uid || getGuestKey();
                safeSet('upcoming_user_key', userKey);
            }
            const loginName = currentUser?.name || 'Guest User';

            // Same tax-aware calculation the real checkout uses, so the draft total matches placeOrder()
            const { scheme, taxType } = deriveTaxContext(settings);
            const cartItemsForTax: CartItem[] = updatedCart.map((c) => {
                const { salePrice, mrp } = getEffectivePriceInfo(c.item);
                return {
                    id: c.item.id ?? '', name: c.item.name + addOnText(c.item), category: '', mrp, salesPrice: salePrice,
                    quantity: c.quantity, image: '', note: '', unit: c.item.unit,
                   unitMultiplier: c.item.unitMultiplier ?? 1, tax: c.item.tax,
itemTaxType: (allItems.find((a) => a.id === c.item.id) ?? c.item).itemTaxType ?? null,
                };
            });
            const { itemsForFirebase: taxedItems, totalAmount, roundOff, totalTax, baseAmount } = buildUpcomingSyncPayload(cartItemsForTax, scheme, taxType);

            const items = updatedCart.map((c, idx) => {
                const t = taxedItems[idx];
                const line: Record<string, unknown> = {
                    id: String(c.item.id),
                    docId: c.item.firestoreDocId || c.item.id,
                    name: c.item.name + addOnText(c.item),
                    quantity: c.quantity,
                    mrp: t.mrp,
                    salesPrice: t.salesPrice,
                    unit: c.item.unit,
                    unitMultiplier: c.item.unitMultiplier ?? 1,
                    finalPrice: t.finalPrice,
                    // GST, so the draft is a complete order once the owner confirms it
                    effectiveUnitPrice: t.effectiveUnitPrice,
                    tax: t.tax,
                    taxRate: t.taxRate,
                    taxType: t.taxType,
                    taxableAmount: t.taxableAmount,
                    taxAmount: t.taxAmount,
                  tierLabel: (c.item as CartLineItem).tierLabel,
itemTaxType: t.itemTaxType,
};
                Object.keys(line).forEach((k) => line[k] === undefined && delete line[k]);
                return line;
            });

            const orderRef = doc(db, 'companies', companyId, 'Orders', `upcoming_${userKey}`);
            const snap = await getDoc(orderRef);
            const leadSubmitted = isLeadSubmitted();
            const leadJustSubmitted = safeGet('leadJustSubmitted') === 'true';
            // Block only when it's an old lead and no upcoming doc exists
            if (!leadSubmitted && !leadJustSubmitted && !snap.exists()) return;

            const invoiceNumber = snap.exists() ? snap.data().invoiceNumber : `DRAFT-${userKey}`;
            const existing = snap.exists() ? snap.data() : {};
            const payload: Record<string, unknown> = {
                orderId: invoiceNumber,
                invoiceNumber,
                userId: userKey,
                userName: existing.userName || leadData.name || loginName || 'Guest User',
                userLoginPhone: existing.userLoginPhone || cleanNumber || '',
                status: 'Upcoming',
                isLead: true,
                items,
                totalAmount,
                roundOff,
                totalTax,
                baseAmount,
                gstScheme: scheme,
                taxType,
                paidAmount: 0,
                updatedAt: serverTimestamp(),
            };
            if (!snap.exists()) payload.createdAt = serverTimestamp();
            await setDoc(orderRef, payload, { merge: true });
            safeRemove('leadJustSubmitted');
        } catch (err) {
            console.error('Sync Upcoming Error:', err);
        }
  }, [companyId, approvalEnabled, settings, currentUser, allItems]);

    useEffect(() => {
        if (cart.length > 0) syncToUpcoming(cart);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cart]);

    /** Adds `qty` (default: one MOQ step), capped at stock unless negative inventory is allowed. Callers check the lead form first (see needsLead). */
    const addToCart = useCallback((item: Item, tierId?: string, groupId?: string, qty?: number, addOns: AddOnOption[] = []) => {
        if (companyId) {
            const leadData = getLeadData();
            const cleanNumber = (leadData.number || '').replace(/\D/g, '').trim();
            if (cleanNumber) ensurePendingApprovalEntry(companyId, leadData.name || 'Guest User', cleanNumber);
        }
        setCart((prev) => {
            const newTierId = tierId || '__base__';
            const newKey = `${item.id}__${newTierId}__${addOnKeyOf(addOns)}`;
            const existing = prev.find((i) => cartKey(i.item) === newKey);
            const moq = Math.max(1, Number(item.moq) || 1);
            const step = existing ? Math.max(1, Math.round(qty ?? moq)) : Math.max(moq, Math.round(qty ?? moq));
            // Packs (tiers) hold several pieces each, so only single-piece lines are capped at stock
            // Other lines of the same item (e.g. different add-ons) use the same stock
            const usedByOtherLines = prev
                .filter((i) => i.item.id === item.id && !(i.item as CartLineItem).tierId && cartKey(i.item) !== newKey)
                .reduce((a, c) => a + c.quantity, 0);
            const stockCap = !settings?.allowNegativeInventory && newTierId === '__base__' ? Number(item.stock || 0) - usedByOtherLines : Infinity;
            // Owner ki max order limit: is item ki sab lines (pack / add-on wali bhi) milkar
            const orderLimit = getMaxOrderQty(item, settings);
            const usedByAllOthers = prev
                .filter((i) => i.item.id === item.id && cartKey(i.item) !== newKey)
                .reduce((a, c) => a + c.quantity, 0);
            const limitCap = orderLimit === null ? Infinity : orderLimit - usedByAllOthers;
            const cap = Math.min(stockCap, limitCap);
            const moqQty = Math.min(step, cap - (existing?.quantity ?? 0));
            if (moqQty <= 0) return prev;
            const addOnExtra = addOns.reduce((sum, a) => sum + (Number(a.price) || 0), 0);
            const { salePrice: baseSale, mrp: baseMrp } = getEffectivePriceInfo(item);
            const salePrice = baseSale + addOnExtra;
            const mrp = baseMrp > 0 ? baseMrp + addOnExtra : 0;
            const itemWithPrice = {
                ...item,
                tax: Number(item.tax ?? 0),
                unit: item.unit,
                unitMultiplier: item.unitMultiplier || 1,
                mrp,
                salesPrice: salePrice,
                groupid: groupId || item.itemGroupId,
                tierId: newTierId === '__base__' ? undefined : newTierId,
                tierLabel: newTierId === '__base__' ? undefined : (item as CartLineItem).tierLabel,
                baseSalesPrice: salePrice, // price outside any quantity slab (used by checkout to reprice)
                // Add-on lines: extra is already inside mrp/salesPrice, so no preset discount on top
                ...(addOns.length > 0 ? { addOns, addOnKey: addOnKeyOf(addOns), discount: 0 } : {}),
            };
            const newCart = existing
                ? prev.map((i) => cartKey(i.item) === newKey
                    ? { ...i, item: repriceForQty(i.item, i.quantity + moqQty, item), quantity: i.quantity + moqQty }
                    : i)
                : [...prev, { item: repriceForQty(itemWithPrice as Item, moqQty, item), quantity: moqQty }];

            safeSet('temp_cart', JSON.stringify(newCart.map((c) => ({
                item: { ...c.item, groupId: (c.item as CartLineItem).groupid || c.item.itemGroupId },
                quantity: c.quantity,
            }))));
            return newCart;
        });
    }, [companyId, settings]);

    const updateQuantity = useCallback((itemId: string, delta: number, lineKey?: string) => {
        setCart((prev) => {
            // One line only: the given lineKey, else the most recently added line of this item
            let target = -1;
            prev.forEach((c, idx) => { if (c.item.id === itemId && (!lineKey || cartKey(c.item) === lineKey)) target = idx; });
            if (target === -1) return prev;
            const newCart = prev.map((i, idx) => {
                if (idx !== target) return i;
                const moqQty = Number(i.item.moq) > 0 ? Number(i.item.moq) : 1;
                const newQty = i.quantity + (delta > 0 ? 1 : -1);
                if (newQty < moqQty) return null;
                const source = allItems.find((a) => a.id === i.item.id) ?? i.item;
                const isPack = !!(i.item as CartLineItem).tierId;
                // Other lines of the same item (e.g. different add-ons) use the same stock
                const usedByOthers = prev.reduce((a, c, idx2) => (
                    idx2 !== target && c.item.id === i.item.id && !(c.item as CartLineItem).tierId ? a + c.quantity : a
                ), 0);
                if (delta > 0 && !settings?.allowNegativeInventory && !isPack && newQty + usedByOthers > Number(source.stock || 0)) return i;
                // Max order limit: same item ki sab lines jodkar
                const orderLimit = getMaxOrderQty(source, settings);
                const usedByAllOthers = prev.reduce((a, c, idx2) => (idx2 !== target && c.item.id === i.item.id ? a + c.quantity : a), 0);
                if (delta > 0 && orderLimit !== null && newQty + usedByAllOthers > orderLimit) return i;
                return { ...i, item: repriceForQty(i.item, newQty, source), quantity: newQty };
            }).filter(Boolean) as CartLine[];
            safeSet('temp_cart', JSON.stringify(newCart));
            return newCart;
        });
    }, [allItems, settings]);

    const cartCount = useMemo(() => cart.reduce((a, c) => a + c.quantity, 0), [cart]);
    const cartTotal = useMemo(() => cart.reduce((a, c) => a + getEffectivePriceInfo(c.item).salePrice * c.quantity, 0), [cart]);
    const quantityOf = useCallback((itemId?: string) => cart.filter((c) => c.item.id === itemId).reduce((a, c) => a + c.quantity, 0), [cart]);

    return { cart, addToCart, updateQuantity, cartCount, cartTotal, quantityOf };
};

/** The storefront always asks for a name and number before the first add to cart. */
export const needsLead = () => !isLeadSubmitted();
