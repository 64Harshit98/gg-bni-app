import React, { useState, useEffect, useMemo } from 'react';
import { Check, ChevronUp, MessageCircle, ShieldCheck, X } from 'lucide-react';
import type { AddOnGroup, AddOnOption } from '../../constants/models';
import { extraChargeOf, resolveLineTaxType } from '../../constants/models';
import { toStorefrontPageData } from '../storefront/useStorefront';
import { useNavigate, useParams } from 'react-router-dom';
import LeadPopUp from '../PopUp';
import { indianStates } from '../../Components/IndianStates';
import type { Address } from './checkOut.types';
import {
    deriveTaxContext,
    computeCartTotals,
    cartLineTotals,
    applyOfferToCart,
    isMinimumOrderValueMet,
    lineKeyOf,
} from './checkOut.calculations';
import { CartOffers } from './CartOffers';
import { useOfferUsage } from '../../Catalogue/Orders/hooks/useOfferUsage';
import { evaluateOffer, getCartOffers, offerTitle, type StoreOffer } from '../../Catalogue/Orders/hooks/offers';
import {
    useBusinessInfo,
    useCart,
    useCheckoutSettings,
    useDomainResolution,
    usePlaceOrder,
} from './hooks';
import { EmptyState, Note, Photo, QtyStepper, Sheet, StoreFooter, StoreHeader, StoreMessage, btnClass } from '../storefront/StoreUI';
import { formatINR, formatPhone, getPriceRounding, roundToInterval } from '../storefront/storefront.utils';
import { storeAddress } from '../storefront/StoreSections';
import StorefrontError from '../storefront/StorefrontError';
import { readCheckoutDetails, readLeadData, saveCheckoutDetails } from '../storefront/buyerStorage';
import { getMaxOrderQty } from '../storefront/productState';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const inputCls = 'h-10 w-full rounded-sm border border-sf-control bg-white px-3 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-2 focus:outline-offset-1 focus:outline-sf-primary disabled:bg-sf-sunken disabled:text-slate-500';

/** Billing or shipping address fields: labels above, required ones say so in words. */
const AddressFields: React.FC<{ id: string; value: Address; onChange: (a: Address) => void; disabled?: boolean; onPhone?: (v: string) => void }> = ({ id, value, onChange, disabled, onPhone }) => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
            <label htmlFor={`${id}-name`} className="mb-1.5 block text-[13px] font-medium text-slate-900">Full name</label>
            <input id={`${id}-name`} disabled={disabled} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} autoComplete="name" className={inputCls} />
        </div>
        <div>
            <label htmlFor={`${id}-phone`} className="mb-1.5 block text-[13px] font-medium text-slate-900">Mobile number</label>
            <input id={`${id}-phone`} disabled={disabled} type="tel" inputMode="numeric" autoComplete="tel" placeholder="10 digits" value={value.phone}
                onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 10); onChange({ ...value, phone: v }); onPhone?.(v); }} className={inputCls} />
        </div>
        <div>
            <label htmlFor={`${id}-city`} className="mb-1.5 block text-[13px] font-medium text-slate-900">City</label>
            <input id={`${id}-city`} disabled={disabled} value={value.city} onChange={(e) => onChange({ ...value, city: e.target.value })} autoComplete="address-level2" className={inputCls} />
        </div>
        <div>
            <label htmlFor={`${id}-state`} className="mb-1.5 block text-[13px] font-medium text-slate-900">State</label>
            <select id={`${id}-state`} disabled={disabled} value={value.state} onChange={(e) => onChange({ ...value, state: e.target.value })} className={inputCls}>
                <option value="">Select state</option>
                {indianStates.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
        </div>
        <div className="sm:col-span-2">
            <label htmlFor={`${id}-address`} className="mb-1.5 block text-[13px] font-medium text-slate-900">Address</label>
            <textarea id={`${id}-address`} disabled={disabled} rows={2} value={value.address} onChange={(e) => onChange({ ...value, address: e.target.value })} autoComplete="street-address"
                placeholder="House or shop number, building, area" className={cx(inputCls, 'h-auto min-h-16 resize-none py-2.5 leading-[22px]')} />
        </div>
        <div className="sm:col-span-2">
            <label htmlFor={`${id}-gstin`} className="mb-1.5 block text-[13px] font-medium text-slate-900">GSTIN <small className="font-normal text-slate-500">(optional)</small></label>
            <input id={`${id}-gstin`} disabled={disabled} value={value.gstin || ''} placeholder="For a GST bill in your business name"
                onChange={(e) => { const v = e.target.value.toUpperCase(); if (v.length <= 15) onChange({ ...value, gstin: v }); }} className={inputCls} />
        </div>
    </div>
);

const CartPage: React.FC = () => {
    const navigate = useNavigate();
    const { companyId: pathId } = useParams<{ companyId: string }>();

    const [step, setStep] = useState<number>(1);
    const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
    const [showAlert, setShowAlert] = useState(false);

    const {
        subdomain,
        effectiveCompanyId,
        storefront,
        domainResolveError,
        loadError,
        isResolvingDomain,
        retry: retryStorefront,
    } = useDomainResolution(pathId);

    const { companyName, socialLinks, whatsappLink } = useBusinessInfo(storefront?.businessInfo);
    // Shown after ordering so a customer can always reach the shop (a free
    // shop's order past its monthly limit waits until the shop upgrades).
    const shopPhone = (socialLinks?.whatsappNumber || socialLinks?.phoneNumber || '').trim();

    const { salesSettings, leadStatus } = useCheckoutSettings(effectiveCompanyId, storefront?.catalogueSettings);

    const getSavedLead = () => {
        try {
            const leadData = readLeadData();
            return {
                name: leadData.name || '',
                phone: (leadData.number || '').replace(/\D/g, '').trim(),
            };
        } catch {
            return { name: '', phone: '' };
        }
    };

    // Pre-fill from the last order placed on this device (city, state, address, GSTIN too),
    // unless the buyer has since signed in with a different mobile number.
    const [initialDetails] = useState(() => {
        const lead = getSavedLead();
        const saved = readCheckoutDetails();
        const usable = saved && (!lead.phone || !saved.billing.phone || saved.billing.phone === lead.phone) ? saved : null;
        const empty: Address = { name: '', phone: '', city: '', state: '', address: '', gstin: '' };
        const billing: Address = {
            ...empty,
            ...(usable?.billing ?? {}),
            name: lead.name || usable?.billing.name || '',
            phone: lead.phone || usable?.billing.phone || '',
        };
        const shipping: Address = usable && !usable.sameAsBilling && usable.shipping ? { ...empty, ...usable.shipping } : { ...billing };
        return { billing, shipping, same: usable ? usable.sameAsBilling : true };
    });
    const [shipping, setShipping] = useState<Address>(initialDetails.shipping);
    const [billing, setBilling] = useState<Address>(initialDetails.billing);
    const [isSameAsShipping, setIsSameAsShipping] = useState<boolean>(initialDetails.same);
    const [movError, setMovError] = useState<string | null>(null);
    const [limitError, setLimitError] = useState<string | null>(null);
    const [appliedOfferId, setAppliedOfferId] = useState<string | null>(null); // customer ne jo offer apply kiya
    const [specialInstruction, setSpecialInstruction] = useState("");

    const { cartItems: rawCartItems, setCartItems, updateItemNote, updateQuantity, removeFromCart } = useCart(effectiveCompanyId, salesSettings);

    const roundingSource = salesSettings as
        { enableRounding?: boolean; roundingInterval?: number } | null | undefined;
    const rounding = useMemo(
        () => getPriceRounding(roundingSource),
        [roundingSource?.enableRounding, roundingSource?.roundingInterval]
    );
    const storeData = useMemo(() => (storefront ? toStorefrontPageData(storefront) : null), [storefront]);
    // The cart (localStorage) keeps each item as it was when added — a GST rate set on
    // the item afterwards would never reach the bill. Take the rate from the live catalogue.
    const liveTaxById = useMemo(
        () => new Map((storeData?.items ?? []).map((i) => [String(i.id), Number(i.tax ?? 0) || 0])),
        [storeData]
    );
       const liveTaxTypeById = useMemo(
        () => new Map((storeData?.items ?? []).map((i) => [String(i.id), i.itemTaxType ?? null])),
        [storeData]
    );
    // Item points are also read from the live catalogue (item.salePoints), not from the cart copy
    const livePointsById = useMemo(
        () => new Map((storeData?.items ?? []).map((i) => [String(i.id), Math.max(0, Number(i.salePoints) || 0)])),
        [storeData]
    );
    const cartItems = useMemo(() => rawCartItems.map((c) => {
        const addOnSum = ((c as { addOns?: { price?: number }[] }).addOns ?? [])
            .reduce((s, a) => s + (Number(a.price) || 0), 0);
        const base = roundToInterval(Number(c.salesPrice) - addOnSum, rounding);
        const salesPrice = Math.round((base + addOnSum) * 100) / 100;
        const baseSalesPrice = c.baseSalesPrice !== undefined
            ? roundToInterval(Number(c.baseSalesPrice), rounding)
            : undefined;
                const liveTax = liveTaxById.get(String(c.id));
        const livePoints = livePointsById.get(String(c.id));
        return {
            ...c,
            salesPrice,
            ...(baseSalesPrice !== undefined ? { baseSalesPrice } : {}),
                       ...(liveTax !== undefined ? { tax: liveTax } : {}),
            ...(liveTaxTypeById.has(String(c.id)) ? { itemTaxType: liveTaxTypeById.get(String(c.id)) } : {}),
            pointsPerUnit: livePoints ?? 0,
        };
       }) as typeof rawCartItems, [rawCartItems, rounding, liveTaxById, liveTaxTypeById, livePointsById]);

    // ── Edit add-ons of a cart line ──
    const [editLineKey, setEditLineKey] = useState<string | null>(null);
    const [editSel, setEditSel] = useState<Record<string, string[]>>({});

    const groupsOfLine = (line: any): AddOnGroup[] =>
        (storeData?.items.find((i) => String(i.id) === String(line.id))?.addOnGroups ?? []) as AddOnGroup[];
    // Order limit: same item ki sab lines (alag add-ons wali bhi) ki quantity jodkar check hoti hai
    const limitOfLine = (line: any): number | null => {
        const full = storeData?.items.find((i) => String(i.id) === String(line.id));
        return full ? getMaxOrderQty(full, salesSettings as any) : null;
    };
    const qtyOfItem = (line: any) =>
        cartItems.filter((c: any) => String(c.id) === String(line.id)).reduce((s, c) => s + Number(c.quantity || 0), 0);
    const limitMsg = (line: any, lim: number) => `You can order at most ${lim} of ${line.name}.`;
    const limitOf = (g: AddOnGroup) => (g.multiple ? Number(g.maxSelect) || 0 : 0);
    const hasExtra = (g: AddOnGroup) => g.extraPrice != null;
    const editLine: any = editLineKey ? cartItems.find((c) => lineKeyOf(c) === editLineKey) : null;
    const editGroups = editLine ? groupsOfLine(editLine) : [];

    const openAddOnEdit = (line: any) => {
        const chosen = new Set(((line.addOns ?? []) as AddOnOption[]).map((o) => o.id));
        const sel: Record<string, string[]> = {};
        groupsOfLine(line).forEach((g) => {
            const ids = g.options.filter((o) => chosen.has(o.id)).map((o) => o.id);
            if (ids.length) sel[g.id] = ids;
        });
        setEditSel(sel);
        setEditLineKey(lineKeyOf(line));
    };
    // "+" par popup: increase quantity ya add as new item
    const [dupLineKey, setDupLineKey] = useState<string | null>(null);
    const [isNewLine, setIsNewLine] = useState(false); // add-ons popup naya line bana raha hai (edit nahi)
    const dupLine: any = dupLineKey ? cartItems.find((c) => lineKeyOf(c) === dupLineKey) : null;

    const closeAddOnEdit = () => { setEditLineKey(null); setEditSel({}); setIsNewLine(false); };

    // Add-ons wale item par "+" popup puchta hai, baaki items par seedha quantity badhti hai
    const handleInc = (item: any) => {
        const lim = limitOfLine(item);
        if (lim !== null && qtyOfItem(item) >= lim) { setLimitError(limitMsg(item, lim)); return; }
        setLimitError(null);
        const lk = lineKeyOf(item);
        if (groupsOfLine(item).length > 0) setDupLineKey(lk);
        else updateQuantity(lk, 1);
    };

    const increaseFromPrompt = () => {
        if (dupLineKey) updateQuantity(dupLineKey, 1);
        setDupLineKey(null);
    };

    // "Add as new item": duplicate popup band, add-ons popup khule (naya line mode)
    const startNewLine = () => {
        if (!dupLineKey) return;
        setEditSel({});
        setEditLineKey(dupLineKey);   // isi line ke item ke add-on groups dikhenge
        setIsNewLine(true);
        setDupLineKey(null);
    };

    const optionPriceFor = (g: AddOnGroup, optId: string): number => {
        const opt = g.options.find((x) => x.id === optId);
        const base = Number(opt?.price) || 0;
        if (!opt || limitOf(g) <= 0 || !hasExtra(g)) return base;
        const sel = editSel[g.id] ?? [];
        const idx = sel.indexOf(optId);
        const isExtra = idx >= 0 ? idx >= limitOf(g) : sel.length >= limitOf(g);
        return isExtra ? extraChargeOf(g, opt) : 0;
    };

    const toggleEditAddOn = (g: AddOnGroup, optionId: string) => {
        setEditSel((prev) => {
            const cur = prev[g.id] ?? [];
            const has = cur.includes(optionId);
            if (!has && !hasExtra(g) && limitOf(g) > 0 && cur.length >= limitOf(g)) return prev;
            if (!has && g.options.find((o) => o.id === optionId)?.soldOut) return prev;
            const next = g.multiple ? (has ? cur.filter((id) => id !== optionId) : [...cur, optionId]) : (has ? [] : [optionId]);
            return { ...prev, [g.id]: next };
        });
    };

    // Selection order: choices beyond the limit carry the extra price (same as the product page)
    const pickedEdit: AddOnOption[] = editGroups.flatMap((g) =>
        (editSel[g.id] ?? []).flatMap((id, idx) => {
            const o = g.options.find((x) => x.id === id);
            if (!o) return [];
            if (limitOf(g) > 0 && hasExtra(g)) {
                return [{ ...o, price: idx >= limitOf(g) ? extraChargeOf(g, o) : 0 }];
            }
            return [o];
        }));

    // Same cart line, new add-ons: unit price moves by the difference, quantity and note stay
    const saveAddOnEdit = (list: AddOnOption[]) => {
        if (!editLineKey) return;
        const sum = (a: AddOnOption[]) => a.reduce((s, o) => s + (Number(o.price) || 0), 0);
        setCartItems(rawCartItems.map((c: any) => {
            if (lineKeyOf(c) !== editLineKey) return c;
            const next = Math.round((Number(c.salesPrice) - sum(c.addOns ?? []) + sum(list)) * 100) / 100;
            return { ...c, addOns: list, salesPrice: next };
        }) as typeof cartItems);
        closeAddOnEdit();
    };

    // Same item, nayi add-on choice: nayi line banao (agar wahi combo pehle se cart me hai to uski quantity +1)
    const addNewLine = (list: AddOnOption[]) => {
        if (!editLine) return;
        const sum = (a: AddOnOption[]) => a.reduce((s, o) => s + (Number(o.price) || 0), 0);
        const idsOf = (a: AddOnOption[]) => a.map((o) => o.id).sort().join('|');
        const unit = Math.round((Number(editLine.salesPrice) - sum(editLine.addOns ?? []) + sum(list)) * 100) / 100;

        const same = cartItems.find((c: any) =>
            String(c.id) === String(editLine.id) &&
            c.tierLabel === editLine.tierLabel &&
            idsOf(c.addOns ?? []) === idsOf(list)
        );
        if (same) {
            updateQuantity(lineKeyOf(same), 1);
            closeAddOnEdit();
            return;
        }

        const moq = Number(editLine.moq) || 1;
        setCartItems([
            ...rawCartItems,
            { ...editLine, lineKey: `${lineKeyOf(editLine)}#${Date.now()}`, addOns: list, salesPrice: unit, quantity: moq, note: '' },
        ] as typeof cartItems);
        closeAddOnEdit();
    };

    useEffect(() => {
        if (movError || limitError) window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }, [movError, limitError]);

    // 1. Evaluate the master tax logic
    const { scheme, taxType, applyExclusiveTax } = deriveTaxContext(salesSettings);
    // 2. Calculate Subtotal & Tax safely handling both scenarios
    // Offer se pehle ka total: minimum order value isi par check hota hai
    const { totalPay: payBeforeOffer } = computeCartTotals(cartItems, scheme, taxType);

    // Offers: sirf tab lagta hai jab customer Apply dabaye. Eligibility original prices par check hoti hai.
    const offerLines = cartLineTotals(cartItems, scheme, taxType);
    const allOffers = (salesSettings as { offers?: StoreOffer[] } | null)?.offers;
    // Is customer ne limit jitni baar offer use kar liya ho, toh wo cart mein dikhna hi nahi chahiye
    const offerUsage = useOfferUsage(effectiveCompanyId, billing.phone || getSavedLead().phone, allOffers);
    const cartOffers = getCartOffers(allOffers, offerLines.map((l) => l.itemId))
        .filter((o) => !(o.perCustomerLimit > 0 && (offerUsage[o.id] ?? 0) >= o.perCustomerLimit));
    const appliedOffer = cartOffers.find((o) => o.id === appliedOfferId) ?? null;
    const offerEval = appliedOffer ? evaluateOffer(appliedOffer, offerLines) : null;
    const offerEligible = (id: string) =>
        !appliedOffer || appliedOffer.scope === 'cart' || (appliedOffer.itemIds ?? []).includes(id);

    // Discount seedha item prices mein: shownCartItems me nayi (kam) price hai, display aur totals dono isi se
    const { items: shownCartItems, saved: offerSaved } = appliedOffer && offerEval?.applicable
        ? applyOfferToCart(cartItems, offerEval.discount, scheme, taxType, offerEligible)
        : { items: cartItems, saved: 0 };
        const appliedOfferInfo = appliedOffer && offerEval?.applicable && offerSaved > 0
        ? { id: appliedOffer.id, title: offerTitle(appliedOffer), discountType: appliedOffer.discountType, discountValue: appliedOffer.discountValue, amount: offerEval.discount }
        : null;

    const { baseSubtotal, totalTaxAmount, totalPay } = computeCartTotals(shownCartItems, scheme, taxType);
        const isMovValid = () => isMinimumOrderValueMet(salesSettings, payBeforeOffer);
    const lineModes = new Set(shownCartItems.map((i) => resolveLineTaxType(i, taxType)));
    const gstLabel = lineModes.size > 1 ? 'GST (mixed)' : lineModes.has('exclusive') ? 'GST' : 'GST included';

    const isUserApproved = leadStatus === "approved";
    const hidePriceEnabled = salesSettings?.hidePrice === true;
    const approvalEnabled = salesSettings?.requireApproval === true;
    const shouldShowPrice = !hidePriceEnabled && (!approvalEnabled || isUserApproved);
    const minOrder = Number(salesSettings?.minimumOrderValue || 0);
    const itemCount = cartItems.reduce((a, c) => a + Number(c.quantity || 0), 0);

    const { isPlacing, orderSuccess, placedOrderId, placeOrder, placeError, clearPlaceError } = usePlaceOrder({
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
        offer: appliedOfferInfo,
        setShowAlert,
    });

    useEffect(() => {
        if (isSameAsShipping) setShipping({ ...billing });
    }, [isSameAsShipping, billing]);

    // Remember the full delivery details once an order goes through
    useEffect(() => {
        if (!orderSuccess) return;
        const clean = (a: Address) => ({
            name: a.name || '', phone: a.phone || '', city: a.city || '',
            state: a.state || '', address: a.address || '', gstin: a.gstin || '',
        });
        saveCheckoutDetails({
            billing: clean(billing),
            shipping: isSameAsShipping ? undefined : clean(shipping),
            sameAsBilling: isSameAsShipping,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [orderSuccess]);

    const shortBy = () => Math.max(0, minOrder - payBeforeOffer);
    const movMessage = () => `Minimum order is ${formatINR(minOrder)}. Add ${formatINR(shortBy())} more to place this order.`;

    /** The one forward action: Cart → Delivery details → Place order. */
    const next = () => {
        if (cartItems.length === 0) return;
        const over = cartItems.find((c: any) => { const lim = limitOfLine(c); return lim !== null && qtyOfItem(c) > lim; });
        if (over) { setLimitError(limitMsg(over, limitOfLine(over)!)); return; }
        setLimitError(null);
        if (!isMovValid()) { setMovError(movMessage()); return; }
        setMovError(null);
        if (step === 1) { setStep(2); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
        setIsDrawerOpen(false);
        placeOrder();
    };

    const homeTo = subdomain ? '/' : `/catalogue/${effectiveCompanyId}`;

    if (domainResolveError) return <StoreMessage title="Store not found" text="This checkout link is invalid or has expired. Ask the shop for its current link." />;
    if (loadError) return <StorefrontError onRetry={retryStorefront} />;
    if (isResolvingDomain) return <div className="min-h-[100dvh] bg-sf-canvas" aria-busy="true" />;

        const actionLabel = isPlacing ? 'Placing order…' : step === 1 ? 'Continue to delivery details' : `Place order${shouldShowPrice ? ` · ${formatINR(totalPay)}` : ''}`;

    // Order summary ke andar chhota Apply / Remove block (main column wale Offers card ke saath-saath)
    const summaryOffers = shouldShowPrice && cartOffers.length > 0 ? (
        <div className="mt-3 grid gap-2 border-t border-sf-line pt-3">
            {cartOffers.map((o) => {
                const ev = evaluateOffer(o, offerLines);
                const applied = o.id === appliedOfferId;
                return (
                    <div key={o.id} className={cx('flex items-center justify-between gap-3 rounded-sm border border-dashed px-3 py-2', applied ? 'border-sf-primary bg-sf-soft' : 'border-sf-control')}>
                        <div className="min-w-0">
                            <b className="block truncate text-[13px] font-semibold text-slate-900">{offerTitle(o)}</b>
                            <span className={cx('block text-xs leading-4', applied ? 'text-green-700' : ev.applicable ? 'text-slate-600' : 'text-yellow-800')}>
                                {applied ? 'Offer applied' : ev.applicable ? `Save ${formatINR(ev.discount, true)}` : ev.reason}
                            </span>
                        </div>
                        {applied
                            ? <button type="button" onClick={() => setAppliedOfferId(null)} className={btnClass('ghost', 'sm')}>Remove</button>
                            : <button type="button" disabled={!ev.applicable} onClick={() => setAppliedOfferId(o.id)} className={btnClass('outline', 'sm')}>Apply</button>}
                    </div>
                );
            })}
        </div>
    ) : null;

        const summary = (
        <>
        <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
            <dt className="text-slate-600">Items ({itemCount})</dt><dd className="text-right tabular-nums">{shouldShowPrice ? formatINR(baseSubtotal, true) : '—'}</dd>
            {totalTaxAmount > 0 && <><dt className="text-slate-600">{gstLabel}</dt><dd className="text-right tabular-nums">{shouldShowPrice ? formatINR(totalTaxAmount, true) : '—'}</dd></>}
            <dt className="text-slate-600">Delivery</dt><dd className="text-right text-slate-500">Shop confirms</dd>
            <dt className="border-t border-sf-line pt-2.5 text-base font-semibold text-slate-900">Total</dt>
            <dd className="border-t border-sf-line pt-2.5 text-right text-base font-semibold tabular-nums text-slate-900">{shouldShowPrice ? formatINR(totalPay) : '—'}</dd>
                       {appliedOfferInfo && shouldShowPrice && (
                <dt className="col-span-2 text-[13px] font-medium text-green-700">You saved {formatINR(appliedOfferInfo.amount, true)} with {appliedOfferInfo.title}</dt>
            )}
        </dl>
        {summaryOffers}
        </>
    );

    // Offers card: cart (step 1) aur delivery details (step 2) dono mein wahi
    const offersCard = shouldShowPrice && cartOffers.length > 0 ? (
        <CartOffers
            offers={cartOffers}
            evaluate={(o) => evaluateOffer(o, offerLines)}
            appliedId={appliedOfferId}
            onApply={setAppliedOfferId}
            onRemove={() => setAppliedOfferId(null)}
        />
    ) : null;

    return (
        <div className={cx('flex min-h-[100dvh] flex-col bg-sf-canvas font-sans text-slate-900', cartItems.length > 0 && 'pb-[calc(7.5rem+env(safe-area-inset-bottom))] lg:pb-0')}>
            {salesSettings?.requireApproval && <LeadPopUp companyId={effectiveCompanyId || ""} companyName={companyName} />}

            <StoreHeader name={companyName || 'Our shop'} logo={socialLinks?.companyLogo} tagline={[socialLinks?.businessCategory, socialLinks?.city].filter(Boolean).join(' · ')}
                homeTo={homeTo} cartCount={itemCount} onCart={() => setStep(1)} onAsk={() => whatsappLink && window.open(whatsappLink, '_blank', 'noopener')}
                onBack={() => (step === 2 ? setStep(1) : navigate(-1))} />

            <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 pb-10 pt-5 md:px-10 md:pt-7">
                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                        <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{step === 1 ? 'Your cart' : 'Delivery details'}</h1>
                        <p className="text-[13px] text-slate-600">{companyName} confirms your order on WhatsApp. You don't pay now.</p>
                    </div>
                    <nav aria-label="Checkout steps" className="flex items-center gap-3 text-[13px] font-medium text-slate-500">
                        <button type="button" onClick={() => setStep(1)} aria-current={step === 1 ? 'step' : undefined} className={cx('inline-flex items-center gap-2', step === 1 && 'text-slate-900')}>
                            <i className={cx('grid size-6 place-items-center rounded-sm text-xs font-semibold not-italic', step === 1 ? 'bg-sf-primary text-white' : 'bg-green-50 text-green-700')}>{step > 1 ? <Check className="size-3.5" /> : 1}</i>Cart
                        </button>
                        <span className="h-px w-10 bg-sf-control" aria-hidden />
                        <button type="button" disabled={cartItems.length === 0} onClick={() => isMovValid() ? setStep(2) : setMovError(movMessage())} aria-current={step === 2 ? 'step' : undefined}
                            className={cx('inline-flex items-center gap-2', step === 2 && 'text-slate-900')}>
                            <i className={cx('grid size-6 place-items-center rounded-sm border text-xs font-semibold not-italic', step === 2 ? 'border-sf-primary bg-sf-primary text-white' : 'border-sf-line bg-sf-sunken')}>2</i>Delivery details
                        </button>
                    </nav>
                </div>

                {movError && <div className="mt-4"><Note tone="warning" onClose={() => setMovError(null)}><b>Minimum order not reached.</b> {movError}</Note></div>}
                {limitError && <div className="mt-4"><Note tone="warning" onClose={() => setLimitError(null)}><b>Order limit reached.</b> {limitError}</Note></div>}

                <div className="mt-5 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
                    <div className="grid gap-5">
                        {step === 1 ? (
                            <>
                                <div className="rounded-sm border border-sf-line bg-white px-4 shadow-sf-card md:px-5">
                                    {cartItems.length > 0 ? (
                                        <>
                                            <div className="flex items-center justify-between border-b border-sf-line py-3.5">
                                                <h2 className="text-base font-semibold">{itemCount} item{itemCount === 1 ? '' : 's'}</h2>
                                                <button type="button" onClick={() => navigate(homeTo)} className="text-[13px] font-medium text-sf-primary hover:underline">Continue shopping</button>
                                            </div>
                                            {shownCartItems.map((item) => {
                                                const offerWas = item.offerOriginalPrice;
                                                const struck = offerWas !== undefined
                                                    ? offerWas > item.salesPrice
                                                    : item.quantitySlabs?.length && item.baseSalesPrice !== undefined && item.salesPrice < item.baseSalesPrice;
                                                const struckPrice = offerWas ?? item.baseSalesPrice;
                                                const lk = lineKeyOf(item);
                                                const lineAddOns = ((item as { addOns?: { price?: number }[] }).addOns ?? []);
                                                const addOnSum = lineAddOns.reduce((s, a) => s + (Number(a.price) || 0), 0);
                                                return (
                                                    <div key={lk} className="grid grid-cols-[64px_minmax(0,1fr)_auto] gap-3 border-b border-sf-line py-4 last:border-0 md:grid-cols-[72px_minmax(0,1fr)_auto] md:gap-4">
                                                        <Photo src={item.imageUrl} alt={item.name} fit="contain" className="aspect-square border border-sf-line" />
                                                        <div className="min-w-0">
                                                            <h3 className="text-sm font-medium leading-5">{item.name}{(item as { tierLabel?: string }).tierLabel ? <span className="font-normal text-slate-500"> · {(item as { tierLabel?: string }).tierLabel}</span> : null}{lineAddOns.length > 0 && shouldShowPrice ? <span className="font-normal tabular-nums text-slate-500"> · {formatINR(item.salesPrice - addOnSum)}</span> : null}</h3>
                                                            {((item as { addOns?: { name: string; price?: number }[] }).addOns ?? []).map((a, aIdx) => (
                                                                <p key={`${a.name}-${aIdx}`} className="text-xs font-normal leading-[18px] text-sf-primary">
                                                                    + {a.name}
                                                                    {shouldShowPrice && (
                                                                        <span className="tabular-nums text-slate-500"> · {Number(a.price) > 0 ? formatINR(Number(a.price)) : 'Free'}</span>
                                                                    )}
                                                                </p>
                                                            ))}
                                                            {groupsOfLine(item).length > 0 && (
                                                                <button type="button" onClick={() => openAddOnEdit(item)} className="mt-0.5 text-xs font-medium text-sf-primary hover:underline">
                                                                    {(item as { addOns?: unknown[] }).addOns?.length ? 'Edit add-ons' : 'Add add-ons'}
                                                                </button>
                                                            )}
                                                            <p className="text-xs leading-[18px] text-slate-500">
                                                                {item.unitMultiplier && item.unitMultiplier > 1 ? `${item.unitMultiplier} pcs` : '1 pc'}
                                                                {shouldShowPrice && <> · {formatINR(item.salesPrice)} each {struck ? <s className="ml-0.5">{formatINR(struckPrice!)}</s> : null}</>}
                                                            </p>
                                                            <div className="mt-2.5 flex flex-wrap items-center gap-3">
                                                                <QtyStepper value={item.quantity} size="sm" outline trash={item.quantity <= Number(item.moq || 1)} className="w-[120px]"
                                                                    onDec={() => (item.quantity <= Number(item.moq || 1) ? removeFromCart(lk) : updateQuantity(lk, -1))}
                                                                    onInc={() => handleInc(item)} />
                                                                <button type="button" onClick={() => removeFromCart(lk)} className="text-[13px] text-red-700 hover:underline">Remove</button>
                                                            </div>
                                                            <input aria-label={`Note for ${item.name}`} value={item.note} onChange={(e) => updateItemNote(lk, e.target.value)}
                                                                placeholder="Add a note for this item (optional)" className="mt-2.5 h-8 w-full rounded-sm border border-sf-line bg-sf-sunken px-2.5 text-[13px] placeholder:text-slate-500 focus:bg-white focus:outline-2 focus:outline-sf-primary" />
                                                        </div>
                                                        <div className="text-right">
                                                            {shouldShowPrice && offerWas !== undefined && struck && (
                                                                <s className="block text-xs tabular-nums text-slate-500">{formatINR(offerWas * item.quantity)}</s>
                                                            )}
                                                            <b className="text-[15px] font-semibold tabular-nums">{shouldShowPrice ? formatINR(item.salesPrice * item.quantity) : ''}</b>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </>
                                    ) : (
                                        <EmptyState title="Your cart is empty" text="Add products from the Store page. They stay here until you order."
                                            action={<button type="button" onClick={() => navigate(homeTo)} className={btnClass('secondary', 'sm')}>Back to store</button>} />
                                    )}
                                </div>
                                {offersCard}
                                {cartItems.length > 0 && (
                                    <div className="rounded-sm border border-sf-line bg-white p-4 shadow-sf-card md:p-5">
                                        <label htmlFor="special" className="mb-1.5 block text-[13px] font-medium">Anything the shop should know? <small className="font-normal text-slate-500">(optional)</small></label>
                                        <textarea id="special" rows={3} value={specialInstruction} onChange={(e) => setSpecialInstruction(e.target.value)}
                                            placeholder="For example: deliver after 5 pm, or gift-wrap the order"
                                            className="block w-full resize-y rounded-sm border border-sf-control px-3 py-2.5 text-sm leading-[22px] placeholder:text-slate-500 focus:outline-2 focus:outline-sf-primary" />
                                    </div>
                                )}
                            </>
                        ) : (
                            <>
                                {offersCard}
                                <div className="rounded-sm border border-sf-line bg-white p-4 shadow-sf-card md:p-5">
                                    <h2 className="mb-4 text-base font-semibold">Billing details</h2>
                                    <AddressFields id="bill" value={billing} onChange={setBilling}
                                        onPhone={(v) => { if (isSameAsShipping) setShipping((p) => ({ ...p, phone: v })); }} />
                                </div>
                                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-sm border border-sf-line bg-white px-4 py-3 text-sm">
                                    Deliver to the same address
                                    <button type="button" role="switch" aria-checked={isSameAsShipping} onClick={() => setIsSameAsShipping(!isSameAsShipping)}
                                        className={cx('relative h-5 w-9 shrink-0 rounded-sm transition-colors', isSameAsShipping ? 'bg-sf-primary' : 'bg-sf-control')}>
                                        <span className={cx('absolute top-[3px] size-3.5 rounded-[2px] bg-white transition-transform', isSameAsShipping ? 'left-[19px]' : 'left-[3px]')} />
                                    </button>
                                </label>
                                {!isSameAsShipping && (
                                    <div className="rounded-sm border border-sf-line bg-white p-4 shadow-sf-card md:p-5">
                                        <h2 className="mb-4 text-base font-semibold">Delivery address</h2>
                                        <AddressFields id="ship" value={shipping} onChange={setShipping} />
                                    </div>
                                )}
                            </>
                        )}
                    </div>

                    <aside className="sticky top-24 hidden rounded-sm border border-sf-line bg-white p-5 shadow-sf-card lg:block">
                        <h2 className="mb-3.5 text-base font-semibold">Order summary</h2>
                        {summary}
                        {minOrder > 0 && cartItems.length > 0 && (
                            <div className="mt-3.5">
                                {isMovValid()
                                    ? <Note tone="success" icon={<Check className="size-4" />}>Minimum order of {formatINR(minOrder)} reached.</Note>
                                    : <Note tone="warning">Add {formatINR(shortBy())} more to reach the {formatINR(minOrder)} minimum.</Note>}
                            </div>
                        )}
                        <button type="button" disabled={isPlacing || cartItems.length === 0} onClick={next} className={cx(btnClass('primary', 'lg', true), 'mt-4')}>{actionLabel}</button>
                        <p className="mt-3 flex items-start gap-2 text-xs leading-[18px] text-slate-500"><ShieldCheck className="mt-0.5 size-4 shrink-0" />Prices include GST unless shown separately. The shop confirms delivery charges, if any.</p>
                    </aside>
                </div>
            </main>

            <StoreFooter name={companyName} logo={socialLinks?.companyLogo}
                tagline={[socialLinks?.businessCategory, socialLinks?.city].filter(Boolean).join(' · ')}
                about={socialLinks?.brandingText} address={storeAddress(socialLinks || {})}
                phone={formatPhone(socialLinks?.phoneNumber)} whatsapp={formatPhone(socialLinks?.whatsappNumber)}
                instagram={socialLinks?.instagram} facebook={socialLinks?.facebook} gstin={socialLinks?.gstin}
                email={socialLinks?.email} />

            {/* Phones: total + the one next step, pinned to the bottom */}
            {cartItems.length > 0 && (
                <div className="fixed inset-x-0 bottom-0 z-50 grid gap-2.5 border-t border-sf-line bg-white px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-3 shadow-sf-float lg:hidden">
                    <button type="button" onClick={() => setIsDrawerOpen(true)} className="flex items-center justify-between text-sm">
                        <span className="flex items-center gap-1 text-slate-600">Total · {itemCount} item{itemCount === 1 ? '' : 's'}<ChevronUp className="size-4 text-sf-primary" /></span>
                        <b className="text-[17px] font-semibold tabular-nums">{shouldShowPrice ? formatINR(totalPay) : '—'}</b>
                    </button>
                    <button type="button" disabled={isPlacing} onClick={next} className={btnClass('primary', 'lg', true)}>{step === 1 ? 'Continue' : actionLabel}</button>
                </div>
            )}
            <div className="lg:hidden">
                <Sheet open={isDrawerOpen} title="Order summary" onClose={() => setIsDrawerOpen(false)}
                    footer={<button type="button" disabled={isPlacing || cartItems.length === 0} onClick={next} className={btnClass('primary', 'lg', true)}>{actionLabel}</button>}>
                    {summary}
                </Sheet>
            </div>

            <Sheet open={showAlert} title="A few details are missing" onClose={() => setShowAlert(false)}
                footer={<button type="button" onClick={() => setShowAlert(false)} className={btnClass('primary')}>OK</button>}>
                <p className="text-sm text-slate-600">Fill in your name, a 10-digit mobile number, city, state and address so the shop can deliver your order.</p>
            </Sheet>

            <Sheet open={!!placeError} title={placeError?.title ?? ''} onClose={clearPlaceError}
                footer={<>
                    {placeError?.kind === 'offer' && (
                        <button type="button" onClick={() => { setAppliedOfferId(null); clearPlaceError(); }} className={btnClass('primary')}>Remove offer</button>
                    )}
                    <button type="button" onClick={clearPlaceError} className={btnClass(placeError?.kind === 'offer' ? 'secondary' : 'primary')}>OK</button>
                </>}>
                <p className="text-sm text-slate-600">{placeError?.message}</p>
            </Sheet>

            {/* Edit add-ons popup: bottom sheet on phones, centred card on desktop */}
            {editLine && editGroups.length > 0 && (
                <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-900/45 md:items-center md:p-4" onClick={closeAddOnEdit}>
                    <div role="dialog" aria-label={`Edit add-ons for ${editLine.name}`}
                        className="flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-sm bg-white shadow-sf-float md:max-w-md md:rounded-sm"
                        onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-start justify-between gap-3 border-b border-sf-line px-4 pb-3 pt-4">
                            <div className="min-w-0">
                                <h2 className="line-clamp-1 text-base font-semibold text-slate-900">{editLine.name}</h2>
                                <p className="mt-0.5 text-[13px] text-slate-500">{isNewLine ? 'Choose add-ons for the new item' : 'Edit add-ons'}</p>
                            </div>
                            <button type="button" onClick={closeAddOnEdit} aria-label="Close" className="grid size-9 shrink-0 place-items-center rounded-sm text-slate-500 hover:bg-sf-sunken hover:text-slate-900"><X className="size-5" /></button>
                        </div>

                        <div className="grid flex-1 gap-5 overflow-y-auto px-4 py-4">
                            {editGroups.map((g) => (
                                <div key={g.id}>
                                    <div className="mb-2 flex items-center justify-between">
                                        <p className="text-[13px] font-medium text-slate-900">{g.name}</p>
                                        <small className="text-xs text-slate-500">
                                            {g.multiple ? (limitOf(g) > 0 ? `Choose up to ${limitOf(g)}${hasExtra(g) ? ' · more picks are paid' : ''}` : 'Choose any') : 'Choose one'}
                                        </small>
                                    </div>
                                    <div className="grid gap-2">
                                        {[...g.options].sort((a, b) => Number(!!a.itemId) - Number(!!b.itemId)).map((o, idx, arr) => {
                                            const on = (editSel[g.id] ?? []).includes(o.id);
                                            const atLimit = !hasExtra(g) && limitOf(g) > 0 && (editSel[g.id] ?? []).length >= limitOf(g);
                                            const off = !on && (atLimit || !!o.soldOut);
                                            const firstLinked = !!o.itemId && (idx === 0 || !arr[idx - 1].itemId);
                                            const price = optionPriceFor(g, o.id);
                                            return (
                                                <React.Fragment key={o.id}>
                                                    {firstLinked && <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-slate-500">Items</p>}
                                                    <button type="button" aria-pressed={on} onClick={() => toggleEditAddOn(g, o.id)} disabled={off}
                                                        className={cx('flex min-h-12 items-center justify-between gap-3 rounded-sm px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-45',
                                                            on ? 'border-2 border-sf-primary bg-sf-soft' : 'border border-sf-control bg-white hover:bg-sf-sunken')}>
                                                        <span className="flex min-w-0 items-center gap-2.5">
                                                            <span className={cx('grid size-5 shrink-0 place-items-center border', g.multiple ? 'rounded-sm' : 'rounded-full',
                                                                on ? 'border-sf-primary bg-sf-primary text-white' : 'border-sf-control bg-white')}>
                                                                {on && <Check className="size-3.5" strokeWidth={3} />}
                                                            </span>
                                                            <b className={cx('truncate text-[13px] font-medium', on ? 'text-sf-soft-ink' : 'text-slate-900')}>{o.name}</b>
                                                        </span>
                                                        {(shouldShowPrice || o.soldOut) && (
                                                            <small className={cx('shrink-0 text-xs tabular-nums', on ? 'text-sf-soft-ink' : 'text-slate-500')}>
                                                                {o.soldOut ? 'Out of stock' : price > 0 ? `+ ${formatINR(price)}` : 'Free'}
                                                            </small>
                                                        )}
                                                    </button>
                                                </React.Fragment>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div className="grid gap-2 border-t border-sf-line px-4 pb-5 pt-3">
                            <button type="button" onClick={() => (isNewLine ? addNewLine(pickedEdit) : saveAddOnEdit(pickedEdit))} disabled={pickedEdit.length === 0} className={btnClass('primary', 'lg', true)}>
                                {isNewLine ? 'Add to cart' : 'Update add-ons'}
                            </button>
                            <button type="button" onClick={() => (isNewLine ? addNewLine([]) : saveAddOnEdit([]))} className={btnClass('secondary', 'lg', true)}>
                                {isNewLine ? 'No add-ons' : 'Remove all add-ons'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* "+" par: Increase quantity ya Add as new item */}
            {dupLine && (
                <div className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-900/45 p-4" onClick={() => setDupLineKey(null)}>
                    <div role="dialog" aria-label="Item already in cart" className="w-full max-w-sm rounded-sm bg-white p-6 text-center shadow-sf-float" onClick={(e) => e.stopPropagation()}>
                        <h2 className="text-lg font-semibold text-slate-900">Item already in cart</h2>
                        <p className="mt-1.5 mb-5 text-sm text-slate-600">
                            "<span className="font-medium">
                                {dupLine.name}
                                {(dupLine.addOns?.length ?? 0) > 0 ? ` + ${dupLine.addOns.map((a: AddOnOption) => a.name).join(', ')}` : ''}
                            </span>" is already in your cart
                            {cartItems.filter((c: any) => String(c.id) === String(dupLine.id)).length > 1
                                ? ` (${cartItems.filter((c: any) => String(c.id) === String(dupLine.id)).length} times)`
                                : ''}.
                            {' '}What would you like to do?
                        </p>
                        <div className="grid gap-2">
                            <button type="button" onClick={increaseFromPrompt} className={btnClass('primary', 'lg', true)}>Increase quantity</button>
                            <button type="button" onClick={startNewLine} className={btnClass('secondary', 'lg', true)}>Add as new item</button>
                            <button type="button" onClick={() => setDupLineKey(null)} className="mt-1 h-9 text-xs font-medium text-slate-500 hover:text-slate-900">Cancel</button>
                        </div>
                    </div>
                </div>
            )}

            {orderSuccess && (
                <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/50 p-4">
                    <div role="dialog" aria-label="Order placed" className="w-full max-w-md rounded-sm bg-white p-6 text-center shadow-sf-float md:p-8">
                        <span className="mx-auto grid size-14 place-items-center rounded-sm bg-green-50 text-green-700"><Check className="size-7" /></span>
                        <h2 className="mt-3 text-[22px] font-semibold leading-[30px]">Order placed</h2>
                        <p className="mx-auto mt-1.5 max-w-[32ch] text-sm text-slate-600">{companyName} will confirm your order on WhatsApp.</p>
                        {(placedOrderId || shopPhone) && (
                            <dl className="mt-5 grid grid-cols-[1fr_auto] gap-y-2 rounded-sm border border-sf-line p-4 text-left text-sm">
                                {placedOrderId && <><dt className="text-slate-600">Order number</dt><dd className="font-semibold">{placedOrderId}</dd></>}
                                {shopPhone && <><dt className="text-slate-600">Shop's WhatsApp</dt><dd className="font-semibold">{shopPhone}</dd></>}
                            </dl>
                        )}
                        <div className="mt-5 grid gap-2">
                            <button type="button" onClick={() => navigate(homeTo)} className={btnClass('primary', 'lg', true)}>Continue shopping</button>
                            {whatsappLink && <a href={whatsappLink} target="_blank" rel="noopener noreferrer" className={btnClass('whatsapp', 'lg', true)}><MessageCircle className="size-4" />Message the shop</a>}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default CartPage;
