import { useState } from 'react';
import { doc, collection, serverTimestamp, runTransaction } from 'firebase/firestore';
import { db } from '../../../lib/Firebase';
import type { CartItem, Address } from '../checkOut.types';
import { applyOfferToCart, buildOrderLineItems, cartLineTotals, computeOrderLevelTotals, deriveTaxContext } from '../checkOut.calculations';
import { evaluateOffer, isOfferLive, offerTitle, type StoreOffer } from '../../../Catalogue/Orders/hooks/offers';
import { safeGet, safeRemove } from '../../../lib/safeStorage';
import { getMaxOrderQty } from '../../storefront/productState';
import { readLeadData } from '../../storefront/buyerStorage';
import { reserveOrderNumberInTxn } from '../../../UseComponents/InvoiceCounter';
import { linePoints } from '../../../lib/itemPoints';
import { FREE_LIMITS, isLitePlan } from '../../../constants/freePlan';
import { readUsageInTxn } from '../../../lib/planUsage';

interface UsePlaceOrderParams {
    effectiveCompanyId: string | null;
    billing: Address;
    shipping: Address;
    isSameAsShipping: boolean;
    cartItems: CartItem[];
    setCartItems: (items: CartItem[]) => void;
    specialInstruction: string;
    scheme: string;
    taxType: string;
    applyExclusiveTax: boolean;
    /** Offer the customer applied in the cart; re-checked inside the transaction */
    offer?: { id: string; title: string; discountType: 'flat' | 'percent'; discountValue: number; amount: number } | null;
    setShowAlert: (show: boolean) => void;
}

// Owns order placement — moved verbatim from CheckOut.tsx's CartPage body
// (isPlacing/orderSuccess/placedOrderId state, the placeOrder Firestore
// transaction — money-critical: creates the order doc, increments the
// voucher counter, deducts item stock).
export const usePlaceOrder = ({
    effectiveCompanyId,
    billing,
    shipping,
    isSameAsShipping,
    cartItems,
    setCartItems,
    specialInstruction,
    scheme,
    taxType,
    applyExclusiveTax,
    offer,
    setShowAlert,
}: UsePlaceOrderParams) => {
    const [isPlacing, setIsPlacing] = useState(false);
    const [orderSuccess, setOrderSuccess] = useState(false);
    const [placedOrderId, setPlacedOrderId] = useState<string | null>(null);
    const [placeError, setPlaceError] = useState<{ kind: 'offer' | 'limit' | 'generic'; title: string; message: string } | null>(null);

    const placeOrder = async () => {
        // Immediate lock to prevent double-clicks
        if (isPlacing || cartItems.length === 0) return;

        // Basic address validation
        const billingValid = billing.name?.trim() && billing.phone?.length === 10 && billing.address?.trim() && billing.city?.trim() && billing.state?.trim();
        const shippingValid = isSameAsShipping ? billingValid : (shipping.name?.trim() && shipping.phone?.length === 10 && shipping.address?.trim()) && shipping.city?.trim() && shipping.state?.trim();

        if (!billingValid || !shippingValid) {
            setShowAlert(true);
            return;
        }

        setIsPlacing(true);
        setPlaceError(null);

        try {
            const settingsRef = doc(db, "companies", effectiveCompanyId!, "settings", "catalogue-sales-settings");
            const ordersRef = collection(db, 'companies', effectiveCompanyId!, 'Orders');

            // ATOMIC TRANSACTION: Only one place where the number increases
            // ATOMIC TRANSACTION: Create order, increment voucher, deduct stock
            const finalInvoiceNumber = await runTransaction(db, async (transaction) => {
                const settingsSnap = await transaction.get(settingsRef);

                // Free plan: 10 confirmed orders a month. The plan is read fresh here
                // (the storefront bundle can be minutes old). From the 11th the order
                // is held: it reaches the shop with no details, no number and no
                // stock change until the shop upgrades (releaseHeldOrders in functions).
                const companySnap = await transaction.get(doc(db, 'companies', effectiveCompanyId!));
                const orderUsage = isLitePlan(companySnap.data()?.pack)
                    ? await readUsageInTxn(transaction, db, effectiveCompanyId!, 'orders')
                    : null;
                const holdOrder = !!orderUsage && orderUsage.used >= FREE_LIMITS.ordersPerMonth;
                const heldUsage = holdOrder
                    ? await readUsageInTxn(transaction, db, effectiveCompanyId!, 'heldOrders', orderUsage!.key)
                    : null;

                // 1. READ ALL ITEMS FIRST (Firestore Transaction Rule)
                // One read/write per product: lines of the same item (e.g. different add-ons) share the same stock
                const qtyByItem = new Map<string, number>();
                cartItems.forEach(item => {
                    const key = String(item.id);
                    // Same as POS: stock is in base pieces, so a pack/box line deducts quantity × pieces per pack
                    const piecesPerUnit = Number(item.unitMultiplier) || 1;
                    qtyByItem.set(key, (qtyByItem.get(key) || 0) + Number(item.quantity) * piecesPerUnit);
                    // Linked add-on items (e.g. a Coke sold with a burger) take their own stock
                    ((item as any).addOns || []).forEach((a: { itemId?: string; itemQty?: number }) => {
                        if (a.itemId) qtyByItem.set(a.itemId, (qtyByItem.get(a.itemId) || 0) + Number(item.quantity) * (Number(a.itemQty) || 1));
                    });
                });
                const itemRefs = Array.from(qtyByItem.keys()).map(id => doc(db, 'companies', effectiveCompanyId!, 'items', id));
                const itemSnaps = await Promise.all(itemRefs.map(ref => transaction.get(ref)));

                // Max order limit: fresh settings se, same item ki sab lines jodkar (pack = quantity, pieces nahi)
                if (settingsSnap.exists() && settingsSnap.data().enableOrderLimits) {
                    const liveSettings = settingsSnap.data() as any;
                    const orderedQty = new Map<string, number>();
                    cartItems.forEach(c => {
                        const k = String(c.id);
                        orderedQty.set(k, (orderedQty.get(k) || 0) + Number(c.quantity));
                    });
                    for (const snap of itemSnaps) {
                        if (!snap.exists() || !orderedQty.has(snap.id)) continue;
                        const limit = getMaxOrderQty({ id: snap.id, ...snap.data() } as any, liveSettings);
                        if (limit !== null && orderedQty.get(snap.id)! > limit) {
                            throw new Error(`ORDER_LIMIT::${String(snap.data().name || 'This item')}::${limit}`);
                        }
                    }
                }

                // Offer usage (per customer): reads must stay before the first write
                const usagePhone = (billing.phone || readLeadData().number || '').replace(/\D/g, '').slice(-10);
                const usageRef = offer?.id && usagePhone
                    ? doc(db, 'companies', effectiveCompanyId!, 'offerUsage', `${offer.id}_${usagePhone}`)
                    : null;
                const usageSnap = usageRef ? await transaction.get(usageRef) : null;

                // Next FREE number: skips anything already in the order registry.
                // A held order gets its number when it is released.
                const reserved = holdOrder
                    ? null
                    : await reserveOrderNumberInTxn(transaction, effectiveCompanyId!, settingsSnap);
                const invoice = reserved?.invoice ?? '';
                const newOrderDoc = doc(ordersRef);
                const leadData = readLeadData();
                const fallbackPhone = (leadData.number || "").replace(/\D/g, "").trim();

                // 2. WRITE: Create the final order — the full bill snapshot (items,
                // tax breakdown, scheme/taxType, discount, expenses) is computed
                // once here, exactly as Sales computes and saves its invoice at
                // payment time. Every other screen reads these persisted fields
                // instead of recomputing from the company's *current* settings, so
                // this order's numbers stay fixed unless the bill is itself edited.
                // GST from the fresh reads above, not the page's copy: the buyer's cart keeps
                // each item as it was when added, and the storefront bundle can be minutes old
                // — a GST rate or scheme changed since then must still reach the bill.
                const liveTax = settingsSnap.exists()
                    ? deriveTaxContext(settingsSnap.data() as any)
                    : { scheme, taxType, applyExclusiveTax };
                const rateById = new Map(itemSnaps.filter((s) => s.exists()).map((s) => [s.id, Number(s.data()!.tax ?? 0) || 0]));
                // Item points per unit from the fresh item read (not the buyer's cart copy)
                const pointsById = new Map(itemSnaps.filter((s) => s.exists()).map((s) => [s.id, Math.max(0, Number(s.data()!.salePoints) || 0)]));
                const taxTypeById = new Map(itemSnaps.filter((s) => s.exists()).map((s) => [s.id, s.data()!.itemTaxType ?? null]));
                const taxedCart = cartItems.map((c) => {
                    const rate = rateById.get(String(c.id));
                    return rate === undefined ? c : { ...c, tax: rate, itemTaxType: taxTypeById.get(String(c.id)) };
                });
                // Offer: fresh settings se dobara check (validity, total limit, per-customer limit, min order),
                // phir discount seedha item prices mein (bill discount nahi)
                let appliedOffer: { id: string; title: string; discountType: 'flat' | 'percent'; discountValue: number; amount: number } | null = null;
                let offersAfterUse: StoreOffer[] | null = null;
                let discountedCart = taxedCart;
                if (offer?.id) {
                    const liveOffers = ((settingsSnap.exists() ? settingsSnap.data().offers : []) ?? []) as StoreOffer[];
                    const live = liveOffers.find((o) => o.id === offer.id);
                    if (!live || !isOfferLive(live)) throw new Error('OFFER_INVALID::This offer is no longer available.');
                    const ev = evaluateOffer(live, cartLineTotals(taxedCart, liveTax.scheme, liveTax.taxType));
                    if (!ev.applicable) throw new Error(`OFFER_INVALID::${ev.reason || 'This offer does not apply to your cart.'}`);
                    const usedByCustomer = Number(usageSnap?.data()?.count ?? 0);
                    if (live.perCustomerLimit > 0 && usedByCustomer >= live.perCustomerLimit) {
                        throw new Error('OFFER_INVALID::You have already used this offer the maximum number of times.');
                    }
                    const eligible = (id: string) => live.scope === 'cart' || (live.itemIds ?? []).includes(id);
                    const applied = applyOfferToCart(taxedCart, ev.discount, liveTax.scheme, liveTax.taxType, eligible);
                    discountedCart = applied.items;
                    appliedOffer = { id: live.id, title: offerTitle(live), discountType: live.discountType, discountValue: live.discountValue, amount: ev.discount };
                    offersAfterUse = liveOffers.map((o) => (o.id === live.id ? { ...o, usedCount: (o.usedCount ?? 0) + 1 } : o));
                }
                const builtItems = buildOrderLineItems(discountedCart, liveTax.scheme, liveTax.taxType, liveTax.applyExclusiveTax);
                // Orders / bill me naam ke saath amount dikhane ke liye add-on ka naam + price alag save karo.
                // buildOrderLineItems cartItems ka hi map hai, isliye index se jodte hain (length match hone par hi).
                const orderItemsBase = builtItems.length === cartItems.length
                    ? builtItems.map((oi: any, idx: number) => {
                        const addOns = ((cartItems[idx] as any).addOns ?? []) as { name: string; price?: number }[];
                        return addOns.length > 0
                            ? { ...oi, addOnLines: addOns.map((a) => ({ name: a.name, price: Number(a.price) || 0 })) }
                            : oi;
                    })
                    : builtItems;
                // Item points: fresh pointsPerUnit × quantity (pack lines also × pieces per pack, see linePoints)
                const orderItems = orderItemsBase.map((oi: any, idx: number) => {
                    const cartLine: any = builtItems.length === cartItems.length
                        ? cartItems[idx]
                        : cartItems.find((c) => String(c.id) === String(oi.id));
                    const per = pointsById.get(String(cartLine?.id ?? oi.id)) ?? 0;
                    const pts = linePoints({
                        pointsPerUnit: per,
                        quantity: Number(cartLine?.quantity ?? oi.quantity) || 0,
                        tierLabel: cartLine?.tierLabel,
                        unitMultiplier: Number(cartLine?.unitMultiplier) || 1,
                    });
                    return { ...oi, pointsPerUnit: per, itemPoints: pts };
                });
                const itemPointsTotal = orderItems.reduce((s: number, i: any) => s + (Number(i.itemPoints) || 0), 0);
                const orderTotals = computeOrderLevelTotals(orderItems, [], 0);

                // Upsert a standalone customer master record — same collection/path
                // Sales writes to (companies/{id}/customers/{phone}), covered by a
                // dedicated public-write rule in firestore.rules since checkout is
                // an unauthenticated storefront. This way the customer's details
                // survive even if this order is later deleted — deleting an order
                // only ever removes the order doc itself, never the customer doc.
                const customerPhone = (billing.phone || fallbackPhone || "").replace(/\D/g, "").slice(-10);
                const customerIdentifier = customerPhone || billing.name?.trim();
                if (customerIdentifier && !holdOrder) {
                    const customerRef = doc(db, 'companies', effectiveCompanyId!, 'customers', customerIdentifier);
                    const customerSnap = await transaction.get(customerRef);
                    const customerData: Record<string, any> = {
                        name: billing.name || leadData.name || "",
                        number: customerPhone || "",
                        companyId: effectiveCompanyId,
                        address: billing.address || "",
                        state: billing.state || "",
                        gstNumber: billing.gstin || "",
                        updatedAt: serverTimestamp(),
                        lastOrderAt: serverTimestamp(),
                    };
                    if (!customerSnap.exists() || !customerSnap.data()?.createdAt) {
                        customerData.createdAt = serverTimestamp();
                    }
                    if (!customerSnap.exists()) customerData.source = 'catalogue';
                    Object.keys(customerData).forEach(key => {
                        if (customerData[key] === undefined) delete customerData[key];
                    });
                    transaction.set(customerRef, customerData, { merge: true });
                }

                const orderData = {
                    orderId: invoice,
                    invoiceNumber: invoice,
                    status: 'Confirmed',
                    isLead: false,
                    userName: billing.name || leadData.name || "",
                    userLoginPhone: billing.phone || fallbackPhone || "",
                    totalAmount: orderTotals.total,
                    roundOff: orderTotals.roundOff,
                    totalTax: Number(orderTotals.tax.toFixed(2)),
                    baseAmount: Number(orderTotals.itemsBase.toFixed(2)),
                    manualDiscount: 0,
                    appliedOffer,
                    itemPointsTotal,
                    expenses: [],
                    gstScheme: liveTax.scheme,
                    taxType: liveTax.taxType,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                    specialInstruction: specialInstruction || "",
                    items: orderItems,
                    billingDetails: billing,
                    shippingDetails: isSameAsShipping ? billing : shipping,
                    orderedBy: safeGet("upcoming_user_key"),
                    ...(orderUsage ? { usageMonth: orderUsage.key } : {}),
                };

                if (holdOrder) {
                    transaction.set(doc(db, 'companies', effectiveCompanyId!, 'heldOrders', newOrderDoc.id), {
                        ...orderData,
                        status: 'Held',
                        stockDeductions: Object.fromEntries(qtyByItem),
                    });
                    heldUsage!.bump();
                    if (offersAfterUse) {
                        transaction.update(settingsRef, { offers: offersAfterUse, updatedAt: serverTimestamp() });
                    }
                } else {
                    transaction.set(newOrderDoc, orderData);
                    orderUsage?.bump();

                    // 3. WRITE: Register this number + move the counter past it
                    transaction.set(reserved!.registryRef, { orderDocId: newOrderDoc.id, createdAt: serverTimestamp() });
                    transaction.update(settingsRef, {
                        currentVoucherNumber: reserved!.nextCounter,
                        ...(offersAfterUse ? { offers: offersAfterUse } : {}),
                        updatedAt: serverTimestamp()
                    });
                }
                if (appliedOffer && usageRef) {
                    transaction.set(usageRef, {
                        offerId: appliedOffer.id,
                        phone: usagePhone,
                        count: Number(usageSnap?.data()?.count ?? 0) + 1,
                        updatedAt: serverTimestamp(),
                    }, { merge: true });
                }

                // 4. WRITE: Deduct the stock for each item (Using raw quantity)
                itemSnaps.forEach((snap) => {
                    if (snap.exists() && !holdOrder) {
                        const currentStock = Number(snap.data().stock || 0);
                        const deductQty = qtyByItem.get(snap.id) || 0;

                        transaction.update(snap.ref, {
                            // 👇 FIX: Allow negative stock numbers
                            stock: currentStock - deductQty,
                            updatedAt: serverTimestamp()
                        });
                    }
                });

                return invoice;
            });

            // SUCCESS CLEANUP
            safeRemove('temp_cart');
            const upcomingUserKey = safeGet("upcoming_user_key");
            if (upcomingUserKey && effectiveCompanyId) {
                try {
                    const { deleteDoc, doc: firestoreDoc } = await import('firebase/firestore');
                    const draftRef = firestoreDoc(db, "companies", effectiveCompanyId, "Orders", `upcoming_${upcomingUserKey}`);
                    await deleteDoc(draftRef);
                } catch (err) {
                    console.warn("Could not delete upcoming draft:", err);
                }
            }
            safeRemove("upcoming_user_key");
            // localStorage.removeItem("leadSubmitted");
            // localStorage.removeItem("leadData");
            setPlacedOrderId(finalInvoiceNumber);
            setOrderSuccess(true);

            // Tell MyShop to decrease the stock in the UI (Zero Firebase Reads!)
            cartItems.forEach(item => {
                window.dispatchEvent(new CustomEvent('local_stock_update', {
                    detail: {
                        itemId: String(item.id),
                        delta: -Number(item.quantity) * (Number(item.unitMultiplier) || 1)
                    }
                }));
                ((item as any).addOns || []).forEach((a: { itemId?: string; itemQty?: number }) => {
                    if (a.itemId) {
                        window.dispatchEvent(new CustomEvent('local_stock_update', {
                            detail: { itemId: String(a.itemId), delta: -Number(item.quantity) * (Number(a.itemQty) || 1) }
                        }));
                    }
                });
            });

            setCartItems([]);

        } catch (e) {
            console.error("Critical Transaction Error:", e);
            const msg = e instanceof Error ? e.message : '';
            if (msg.startsWith('ORDER_LIMIT::')) {
                const [, name, limit] = msg.split('::');
                setPlaceError({
                    kind: 'limit',
                    title: 'Order limit reached',
                    message: `You can order at most ${limit} of ${name}. Please reduce the quantity in your cart.`,
                });
            } else if (msg.startsWith('OFFER_INVALID::')) {
                setPlaceError({
                    kind: 'offer',
                    title: "This offer can't be used",
                    message: msg.split('::')[1] || 'This offer does not apply to your order.',
                });
            } else {
                setPlaceError({
                    kind: 'generic',
                    title: 'Could not place order',
                    message: 'Something went wrong while placing your order. Please try again.',
                });
            }
        } finally {
            setIsPlacing(false);
        }
    };

    return { isPlacing, orderSuccess, placedOrderId, placeOrder, placeError, clearPlaceError: () => setPlaceError(null) };
};
