import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { useAuth } from '../../context/auth-context';
import { PLANS } from '../../enums';
import BackButton from '../../Components/BackButton';
import { LegalModal } from '../../Components/LegalModal';
import { db } from '../../lib/Firebase';
import { logoutUser } from '../../lib/AuthOperations';
import { ROUTES } from '../../constants/routes.constants';
import { validateCoupon, createIciciOrder } from '../../lib/PaymentOperations';
import {
    OFFER_ENDS_AT, PAID_PLANS, PLAN_TAX_RATE, getPlanInfo, offerFor, perDay, planOrderId, priceFor,
    type PaidPack, type PlanInfo, type PlanTerm,
} from '../../constants/planCatalog';
import { isLitePlan } from '../../constants/freePlan';
import { PlanUsageRows } from '../../Components/plan/PlanUsageCard';
import { UPGRADE_FEATURES, isUpgradeFeature } from '../../constants/upgradeFeatures';
import { SaathiCallError, upgradeQuote, type UpgradeQuote } from '../../lib/saathi/api';
import { isPaidShop, isUpgrade, type PlanId } from '../../lib/saathi/money';

// Upgrade / renew screen. Plans come from src/constants/plans.json (the same
// prices createIciciOrder charges). Free shops pay in the app only. A paid shop
// moving to a bigger plan or to 3 years upgrades (Sellar Saathi): it pays the
// new price minus the credit for its unused months, priced by saathiUpgradeQuote.

const PLAN_POINTS: Record<PaidPack, string[]> = {
    pos_pro: [
        'Unlimited bills and items',
        'Staff logins, roles and attendance',
        'Purchases, stock and expenses',
        'All reports: P&L, sales, items, customers, party ledger, tax',
        'Barcode and label printing',
        'Your logo, colours and terms on bills',
        'WhatsApp support group and free setup by our team',
    ],
    enterprise: [
        'Everything in POS',
        'Online store with unlimited products and orders',
        'Store design and a store link with your name',
        'Upcoming orders and customer requests',
        'Catalogue PDF and catalogue reports',
    ],
    catalogue_pro: [
        'Online store with unlimited products',
        'Unlimited orders, plus the Upcoming orders list',
        'Store design and a store link with your name',
        'Customer requests: bulk pricing, pre-order, out of stock',
        'Catalogue PDF and catalogue reports',
    ],
    pos_basic: [
        'Calculator billing, no item list needed',
        'Unlimited bills',
        "Today's sales and the cash / card / UPI split",
    ],
};

const LEGACY_PLAN_NAMES: Record<string, string> = {
    [PLANS.CALC_CATALOG]: 'Calci + Catalogue',
    [PLANS.ENTERPRISE_LITE]: 'Free',
};

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

const Svg: React.FC<{ d: string; size?: number; stroke?: number }> = ({ d, size = 16, stroke = 1.75 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={d} />
    </svg>
);
const IconCrown = ({ size = 20 }: { size?: number }) => <Svg d="M3 8l4 4 5-7 5 7 4-4-2 11H5z" size={size} />;
const IconCheck = () => <Svg d="M5 12.5l4.5 4.5L19 7" size={14} stroke={2.5} />;

const SubscriptionPage: React.FC = () => {
    const { currentUser } = useAuth();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();

    const subData = (currentUser as any)?.subscription || (currentUser as any)?.Subscription;
    const currentPack: string = subData?.pack || PLANS.POS_BASIC;
    const isLite = isLitePlan(currentPack);
    const isPlanActive = subData?.isActive || false;
    const expiryDate = subData?.expiryDate;

    const isCatalogueOnly = currentPack === PLANS.CATALOGUE_PRO || currentPack === PLANS.CALC_CATALOG;
    const dashboardRoute = isCatalogueOnly ? ROUTES.CHOME : ROUTES.HOME;

    // Arrived from a locked button: say what it unlocks and pick its plan.
    const fromParam = searchParams.get('from');
    const fromFeature = isUpgradeFeature(fromParam) ? UPGRADE_FEATURES[fromParam] : null;
    const recommendedPack: PaidPack = fromFeature?.pack ?? 'pos_pro';

    const handleLogout = async () => {
        try { await logoutUser(); navigate(ROUTES.LANDING); }
        catch (err) { console.error('Logout failed:', err); }
    };
    const handleBack = () => {
        if (window.history.state && window.history.state.idx > 0) navigate(-1);
        else navigate(dashboardRoute, { replace: true });
    };

    const [userEmail, setUserEmail] = useState('');
    useEffect(() => {
        const companyId = (currentUser as any)?.companyId;
        if (!currentUser?.uid || !companyId) return;
        getDoc(doc(db, 'companies', companyId, 'users', currentUser.uid))
            .then(snap => { if (snap.exists()) setUserEmail(snap.data()?.email || ''); })
            .catch(() => { /* email is only shown for reference */ });
    }, [currentUser]);

    // Sellar Saathi: the shop's term, partner and paid state.
    const companyId = (currentUser as { companyId?: string } | null)?.companyId;
    const [shop, setShop] = useState<{
        paid: boolean; everPaid: boolean; term: PlanTerm; partner: string; ownerType: string;
        /** The partner code the shop signed up with (or its owner's code): shown, locked, at checkout. */
        code: string;
    } | null>(null);
    useEffect(() => {
        if (!companyId) return;
        getDoc(doc(db, 'companies', companyId)).then((snap) => {
            const c = snap.data() || {};
            const owner = (c.owner || {}) as Record<string, unknown>;
            const ref = (c.referralDetails || {}) as { code?: string; type?: string };
            // Shops from before Saathi ownership have only the code typed at sign-up.
            const agentShop = owner.type === 'agent' || (!owner.type && !!ref.code && ref.type !== 'company');
            setShop({
                paid: isPaidShop(c),
                everPaid: c.saathi?.everPaid === true || isPaidShop(c),
                term: c.planTerm === '3y' ? '3y' : '1y',
                partner: owner.type === 'agent' ? String(owner.agentName || '') : '',
                ownerType: String(owner.type || ''),
                code: agentShop ? String(owner.code || ref.code || '').toUpperCase() : '',
            });
        }).catch((e) => console.warn('Shop record not loaded', e));
    }, [companyId]);
    const currentTerm: PlanTerm = shop?.term || '1y';
    // A trial that has never been paid for: it ends, it doesn't renew.
    const isNeverPaidTrial = !isLite && subData?.hasPaid !== true && !shop?.everPaid;
    const isUpgradeTo = (pack: PaidPack, term: PlanTerm) =>
        !isLite && isPlanActive && !!shop?.paid && isUpgrade({ planId: currentPack, term: currentTerm }, { planId: pack, term });

    // Term chosen per plan card: 3 years is listed first and selected, unless
    // only the 1-year term is on offer.
    const [terms, setTerms] = useState<Record<string, PlanTerm>>({});
    const termsOf = (plan: PlanInfo): PlanTerm[] =>
        offerFor(plan, '1y') && !offerFor(plan, '3y') ? ['1y', '3y'] : ['3y', '1y'];
    const termOf = (plan: PlanInfo): PlanTerm => terms[plan.pack] ?? termsOf(plan)[0];
    const bestOffer = Math.max(0, ...PAID_PLANS.flatMap(p => (['1y', '3y'] as PlanTerm[]).map(t => offerFor(p, t)?.percentOff ?? 0)));
    const offerEnds = OFFER_ENDS_AT?.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

    // --- Checkout ---
    const [checkout, setCheckout] = useState<{ plan: PlanInfo; term: PlanTerm } | null>(null);
    const [couponInput, setCouponInput] = useState('');
    const [couponApplying, setCouponApplying] = useState(false);
    const [couponError, setCouponError] = useState('');
    const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discountAmount: number; taxAmount: number; finalAmount: number } | null>(null);
    const [paying, setPaying] = useState(false);
    const [payError, setPayError] = useState('');
    const [confirmPlanSwitch, setConfirmPlanSwitch] = useState(false);
    const [acceptedTerms, setAcceptedTerms] = useState(false);
    const [legalTab, setLegalTab] = useState<'terms' | 'privacy' | null>(null);
    const [isContactModalOpen, setIsContactModalOpen] = useState(false);

    const currentPlanName = getPlanInfo(currentPack)?.name || LEGACY_PLAN_NAMES[currentPack] || currentPack;
    const checkoutPrice = checkout ? priceFor(checkout.plan, checkout.term) : 0;
    const checkoutOffer = checkout ? offerFor(checkout.plan, checkout.term) : null;
    const checkoutPlanId = checkout ? planOrderId(checkout.plan.pack, checkout.term) : '';
    // Upgrade price for a paid shop: the new plan minus the credit for its unused months.
    const [quote, setQuote] = useState<UpgradeQuote | null>(null);
    const [quoteState, setQuoteState] = useState<'idle' | 'loading' | 'none'>('idle');
    const [quoteNote, setQuoteNote] = useState('');
    const quoteSeq = useRef(0); // a quote for a plan picked earlier must not land on this one

    // A trial isn't a plan being replaced: paying ends it, and its days left are added on.
    const isSwitchingPlan = !isLite && isPlanActive && !isNeverPaidTrial && !!checkout && !quote
        && (checkout.plan.pack !== currentPack || checkout.term !== currentTerm);

    const checkoutBreakdown = useMemo(() => {
        if (!checkout) return null;
        if (quote) {
            const taxAmount = Math.round(quote.price * PLAN_TAX_RATE);
            return { discountAmount: 0, taxAmount, total: quote.price + taxAmount };
        }
        if (appliedCoupon) return { discountAmount: appliedCoupon.discountAmount, taxAmount: appliedCoupon.taxAmount, total: appliedCoupon.finalAmount };
        const taxAmount = Math.round(checkoutPrice * PLAN_TAX_RATE);
        return { discountAmount: 0, taxAmount, total: checkoutPrice + taxAmount };
    }, [checkout, checkoutPrice, appliedCoupon, quote]);

    const openCheckout = (plan: PlanInfo) => {
        const term = termOf(plan);
        setCheckout({ plan, term });
        setCouponInput('');
        setCouponError('');
        setAppliedCoupon(null);
        setPayError('');
        setConfirmPlanSwitch(false);
        setAcceptedTerms(false);
        setQuote(null);
        setQuoteNote('');
        // A paid shop changing plan or term asks for an upgrade price. If the
        // server says it isn't an upgrade, the shop buys the plan outright.
        const seq = ++quoteSeq.current;
        const isCurrent = plan.pack === currentPack && term === currentTerm;
        if (!isLite && isPlanActive && shop?.paid && !isCurrent) {
            setQuoteState('loading');
            upgradeQuote(plan.pack as PlanId, term)
                .then((q) => {
                    if (seq !== quoteSeq.current) return;
                    setQuote(q);
                    setQuoteState('idle');
                })
                .catch((e) => {
                    if (seq !== quoteSeq.current) return;
                    setQuoteState('none');
                    setQuoteNote(e instanceof SaathiCallError && e.code === 'failed-precondition' ? e.message : '');
                });
        } else {
            setQuoteState('idle');
        }
    };
    const closeCheckout = () => {
        quoteSeq.current++;
        setCheckout(null);
    };

    const handleApplyCoupon = async () => {
        if (!checkout || !couponInput.trim()) return;
        setCouponApplying(true);
        setCouponError('');
        try {
            const result = await validateCoupon(couponInput.trim(), checkoutPlanId, 'subscription', checkout.term);
            if (!result.valid) {
                setCouponError(result.message);
                setAppliedCoupon(null);
            } else {
                setAppliedCoupon({
                    code: couponInput.trim().toUpperCase(),
                    discountAmount: result.discountAmount,
                    taxAmount: result.taxAmount,
                    finalAmount: result.finalAmount,
                });
            }
        } catch (err: any) {
            setCouponError(err.message || 'Failed to validate coupon.');
            setAppliedCoupon(null);
        } finally {
            setCouponApplying(false);
        }
    };

    const handlePayNow = async () => {
        if (!checkout || !acceptedTerms) return;
        setPaying(true);
        setPayError('');
        try {
            const order = await createIciciOrder(checkoutPlanId, quote ? undefined : appliedCoupon?.code, 'subscription', {
                term: checkout.term,
                kind: quote ? 'upgrade' : undefined,
            });
            window.location.href = order.redirectURI;
        } catch (err: any) {
            // The server's own reason when it gave one (e.g. a coupon that no longer works);
            // otherwise a plain message. Pay stays on screen, so pressing it again retries.
            const code = String(err?.code || '');
            const plain = !code || ['functions/internal', 'functions/unavailable', 'functions/unknown', 'functions/deadline-exceeded'].includes(code);
            setPayError(plain || !err?.message
                ? "We couldn't open the payment page. Check your internet and press Pay again. If it keeps failing, call Sellar on 98188 15838."
                : err.message);
            setPaying(false);
        }
    };

    const expiryText = expiryDate
        ? new Date((expiryDate as any).toDate ? (expiryDate as any).toDate() : expiryDate).toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' })
        : '—';
    const accountName = (currentUser as any)?.name || '—';
    const checkoutTotal = (checkoutBreakdown?.total ?? checkoutPrice).toLocaleString('en-IN');

    // --- Tailwind building blocks (SELLAR blue) ---
    const btn = 'inline-flex items-center justify-center gap-2 h-10 px-4 rounded-sm border border-transparent text-sm font-medium leading-5 whitespace-nowrap transition-colors disabled:opacity-45 disabled:cursor-not-allowed';
    const btnPrimary = `${btn} bg-[#155dfc] hover:bg-[#1447e6] text-white`;
    const btnSecondary = `${btn} bg-white text-[#0f172b] !border-[#7a8aa3] hover:bg-[#f5f7ff]`;
    const btnGhost = `${btn} text-[#45556c] hover:bg-[#f5f7ff] hover:text-[#0f172b]`;
    const btnDangerSm = `${btn} !h-8 !px-3 !text-[13px] text-[#d5000c] hover:bg-[#ffeef0]`;
    const card = 'bg-white border border-[#dfe6fb] rounded-sm shadow-sm min-w-0';
    const caption = 'text-xs leading-[18px] text-[#5b6b86]';
    const label = 'text-[11px] leading-4 font-semibold tracking-[.06em] uppercase text-[#5b6b86]';

    return (
        <div className="min-h-screen bg-[#eef2ff] text-[#0f172b] text-sm leading-[22px] pb-20">
            {/* Top bar */}
            <div className="sticky top-0 z-20 bg-white border-b border-b-[#dfe6fb]">
                <div className="flex items-center gap-2 h-14 px-2 max-w-[1000px] mx-auto md:h-16 md:pl-4 md:pr-6 md:gap-3">
                    <BackButton onClick={handleBack} />
                    <div className="flex-1 min-w-0">
                        <div className="hidden md:block text-xs leading-4 text-[#5b6b86]">Account /</div>
                        <h1 className="m-0 text-lg leading-[26px] font-semibold truncate md:text-[22px] md:leading-[30px]">Plan &amp; subscription</h1>
                    </div>
                    <button onClick={handleLogout} className={btnDangerSm}>Log out</button>
                </div>
            </div>

            <div className="max-w-[1000px] mx-auto px-4 pt-3 pb-6 grid grid-cols-1 gap-3 md:px-6 md:pt-5 md:pb-8 md:gap-4">

                {/* Why they are here */}
                {fromFeature && (
                    <div className="flex gap-3 items-start px-4 py-3 rounded-sm bg-[#e6eeff] text-[#155dfc]">
                        <span className="shrink-0 mt-0.5"><IconCrown size={18} /></span>
                        <div className="min-w-0">
                            <b className="block text-[15px] leading-[22px]">{fromFeature.title}</b>
                            <span className="text-[13px] leading-5 text-[#1e3a8a]">{fromFeature.unlocks} Available on {getPlanInfo(fromFeature.pack)?.name} and above.</span>
                        </div>
                    </div>
                )}

                {/* Current plan */}
                <div className={`${card} flex items-start gap-3 p-3.5 md:gap-4 md:px-5 md:py-[18px]`}>
                    <span className="shrink-0 w-10 h-10 rounded-sm grid place-items-center bg-[#fff3dd] text-[#bb4d00]"><IconCrown /></span>
                    <div className="flex-1 min-w-0">
                        <div className={caption}>Your plan</div>
                        <div className="flex items-center flex-wrap gap-x-2.5 gap-y-1">
                            <b className="text-[17px] leading-[26px] font-semibold md:text-[22px] md:leading-[30px]">
                                {isLite ? 'Free plan' : currentPlanName}
                            </b>
                            {isLite && <span className={caption}>Enterprise Lite · free forever</span>}
                            <span className={`inline-flex items-center h-[22px] px-2 rounded-sm text-[11px] font-semibold tracking-[.03em] leading-[22px] whitespace-nowrap text-white ${isLite ? 'bg-[#008236]' : isPlanActive ? 'bg-[#0f172b]' : 'bg-[#d5000c]'}`}>
                                {isLite ? 'FREE' : isPlanActive ? (isNeverPaidTrial ? 'TRIAL' : 'CURRENT') : 'EXPIRED'}
                            </span>
                        </div>

                        {isLite ? (
                            <PlanUsageRows className="mt-3" />
                        ) : (
                            <div className="flex flex-wrap gap-x-7 gap-y-2.5 mt-2.5 md:mt-2">
                                <div className="flex flex-col gap-0.5 text-[13px] leading-5 min-w-0">
                                    <small className={label}>{isPlanActive ? (isNeverPaidTrial ? 'Trial ends on' : 'Renews on') : 'Ended on'}</small>
                                    <b className="tabular-nums">{expiryText}</b>
                                </div>
                                <div className="flex flex-col gap-0.5 text-[13px] leading-5 min-w-0">
                                    <small className={label}>Account</small>
                                    <span className="break-all">{accountName}{userEmail ? ` · ${userEmail}` : ''}</span>
                                </div>
                                {shop?.partner && (
                                    <div className="flex flex-col gap-0.5 text-[13px] leading-5 min-w-0">
                                        <small className={label}>Your partner</small>
                                        <span className="break-words font-medium">{shop.partner}</span>
                                    </div>
                                )}
                            </div>
                        )}
                        {isLite && shop?.partner && (
                            <div className="flex flex-col gap-0.5 mt-2.5 text-[13px] leading-5 min-w-0">
                                <small className={label}>Your partner</small>
                                <span className="break-words font-medium">{shop.partner}</span>
                            </div>
                        )}

                    </div>
                </div>

                <h2 className="m-0 mt-1 text-base leading-6 font-semibold">{isLite ? 'Upgrade' : 'Plans'}</h2>

                {bestOffer > 0 && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2.5 rounded-sm bg-[#fde7f3] text-[#a3005a] text-[13px] leading-5">
                        <span className="inline-flex items-center h-[22px] px-2 rounded-sm bg-[#e6007e] text-white text-[11px] font-bold tracking-[.04em]">{bestOffer}% OFF</span>
                        <span><b>Year-end offer</b> on all plans{offerEnds ? `, until ${offerEnds}` : ''}. Plus GST.</span>
                    </div>
                )}

                {/* Plans, in the agreed order */}
                <div className="grid gap-3 md:grid-cols-2">
                    {PAID_PLANS.map(plan => {
                        const term = termOf(plan);
                        const price = priceFor(plan, term);
                        // "Best value" only when 3 years really costs less a day.
                        const threeYearsCheaper = perDay(priceFor(plan, '3y'), '3y') < perDay(priceFor(plan, '1y'), '1y');
                        const isCurrent = !isLite && isPlanActive && plan.pack === currentPack;
                        // A trial is bought, not renewed.
                        const renews = isCurrent && !isNeverPaidTrial;
                        const recommended = plan.pack === recommendedPack;
                        const upgrading = isUpgradeTo(plan.pack, term);
                        return (
                            <div key={plan.pack} className={`relative grid gap-2 content-start rounded-sm bg-white p-4 ${recommended ? 'border-2 border-[#155dfc] p-[15px]' : 'border border-[#dfe6fb]'}`}>
                                {(recommended || isCurrent) && (
                                    <span className={`absolute -top-[11px] right-3.5 inline-flex items-center h-[22px] px-2.5 rounded-sm text-[10px] font-semibold tracking-[.06em] uppercase text-white ${isCurrent ? 'bg-[#0f172b]' : 'bg-[#155dfc]'}`}>
                                        {isCurrent ? (isNeverPaidTrial ? 'On trial' : 'Current plan') : 'Recommended'}
                                    </span>
                                )}
                                <div>
                                    <b className="text-[17px] leading-6 font-semibold">{plan.name}</b>
                                    <p className="m-0 text-[13px] leading-5 text-[#45556c]">{plan.tagline}</p>
                                </div>

                                {/* Term choice: the offer term (or 3 years) first and selected */}
                                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={`${plan.name} term`}>
                                    {termsOf(plan).map(t => {
                                        const on = term === t;
                                        const offer = offerFor(plan, t);
                                        const tPrice = priceFor(plan, t);
                                        return (
                                            <button key={t} type="button" role="radio" aria-checked={on}
                                                onClick={() => setTerms(prev => ({ ...prev, [plan.pack]: t }))}
                                                className={`grid gap-0.5 text-left rounded-sm px-3 py-2 transition-colors ${on ? 'border-2 border-[#155dfc] bg-[#e6eeff] px-[11px] py-[7px]' : 'border border-[#7a8aa3] bg-white hover:bg-[#f5f7ff]'}`}>
                                                <span className="flex items-center justify-between gap-1">
                                                    <span className="text-xs font-semibold text-[#45556c]">{t === '3y' ? '3 years' : '1 year'}</span>
                                                    {offer ? (
                                                        <span className="inline-flex items-center h-[18px] px-1.5 rounded-sm bg-[#e6007e] text-white text-[10px] font-bold tracking-[.04em]">{offer.percentOff}% OFF</span>
                                                    ) : t === '3y' && threeYearsCheaper && (
                                                        <span className="text-[10px] font-semibold uppercase tracking-[.06em] text-[#008236]">Best value</span>
                                                    )}
                                                </span>
                                                <span className="flex items-baseline flex-wrap gap-x-1.5">
                                                    <b className={`text-lg leading-6 tabular-nums ${offer ? 'text-[#e6007e]' : ''}`}>{rupees(tPrice)}</b>
                                                    {offer && <s className="text-xs text-[#5b6b86] tabular-nums" aria-label={`was ${rupees(offer.was)}`}>{rupees(offer.was)}</s>}
                                                </span>
                                                <span className={caption}>about ₹{perDay(tPrice, t)} a day</span>
                                            </button>
                                        );
                                    })}
                                </div>

                                <ul className="grid gap-1.5 my-1 p-0 list-none text-[13px] leading-5">
                                    {PLAN_POINTS[plan.pack].map(point => (
                                        <li key={point} className="flex gap-2 items-start">
                                            <span className="mt-0.5 inline-grid place-items-center w-[18px] h-[18px] shrink-0 rounded-sm bg-[#e9faef] text-[#008236]"><IconCheck /></span>
                                            {point}
                                        </li>
                                    ))}
                                </ul>
                                <p className={`m-0 ${caption}`}>WhatsApp automation is an add-on, bought separately.</p>

                                <button onClick={() => openCheckout(plan)} className={`${recommended || isCurrent ? btnPrimary : btnSecondary} w-full`}>
                                    {upgrading ? `Upgrade to ${plan.name}` : renews ? 'Renew' : isCurrent ? `Buy ${plan.name}` : isLite ? `Upgrade to ${plan.name}` : `Choose ${plan.name}`} · {rupees(price)}
                                </button>
                            </div>
                        );
                    })}
                </div>

                <div className="grid gap-1 text-center text-xs leading-[18px] text-[#5b6b86]">
                    <p className="m-0">3-year prices are the 2027 launch price. All prices are plus 18% GST. Plans are billed for 1 or 3 years. Your bills, items, customers and udhaar carry straight over.</p>
                    <p className="m-0">No refunds, exchanges, swaps or transfers are possible after purchase, as technical enablement is allotted immediately.</p>
                </div>
            </div>

            {/* Checkout pop-up (bottom sheet on phones) */}
            {checkout && (
                <div className="fixed inset-0 z-50 bg-[rgba(2,6,24,.45)] flex items-end justify-center sm:items-center sm:p-4">
                    <div className="bg-white w-full max-w-[448px] rounded-t-sm sm:rounded-sm shadow-2xl p-5 max-h-[92vh] overflow-y-auto text-[#0f172b]"
                        role="dialog" aria-modal="true" aria-labelledby="sp-checkout-title">
                        <h3 id="sp-checkout-title" className="m-0 text-lg leading-[26px] font-semibold">Checkout</h3>
                        <p className="m-0 mt-0.5 mb-4 text-sm text-[#5b6b86]">{checkout.plan.name} — {checkout.term === '3y' ? '3 years' : '1 year'}{quote ? ', upgrade' : ''}</p>
                        {quoteState === 'loading' && <p className="m-0 mb-3 text-sm text-[#45556c]" aria-live="polite">Working out your upgrade price…</p>}
                        {quoteNote && <p className="m-0 mb-3 p-3 rounded-sm text-[13px] leading-[19px] bg-[#e6eeff] text-[#1e3a8a]">{quoteNote}</p>}
                        {quote && (
                            <p className="m-0 mb-3 text-[13px] leading-[19px] text-[#45556c]">
                                You've used {quote.usedMonths} {quote.usedMonths === 1 ? 'month' : 'months'} of your current plan. The rest comes off the new price.
                                Your new plan starts today and runs to {new Date(quote.endAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}.
                            </p>
                        )}

                        <dl className="grid gap-1.5 m-0 mb-4 p-4 bg-[#f5f7ff] border border-[#dfe6fb] rounded-sm text-sm tabular-nums">
                            <div className="flex justify-between gap-3">
                                <dt className="text-[#45556c]">Plan price</dt>
                                <dd className="m-0 text-right">
                                    {checkoutOffer && !quote && <s className="mr-1.5 text-xs text-[#5b6b86]">{rupees(checkoutOffer.was)}</s>}
                                    {rupees(quote ? quote.listPrice : checkoutPrice)}
                                </dd>
                            </div>
                            {checkoutOffer && !quote && (
                                <div className="flex justify-between gap-3 text-[#e6007e]">
                                    <dt>Year-end offer</dt>
                                    <dd className="m-0 text-right">{checkoutOffer.percentOff}% off</dd>
                                </div>
                            )}
                            {quote && (
                                <div className="flex justify-between gap-3 text-[#008236]">
                                    <dt>Credit for unused months</dt>
                                    <dd className="m-0 text-right">-{rupees(quote.credit)}</dd>
                                </div>
                            )}
                            {appliedCoupon && !quote && (
                                <div className="flex justify-between gap-3 text-[#008236]">
                                    <dt>Coupon ({appliedCoupon.code})</dt>
                                    <dd className="m-0 text-right">-{rupees(appliedCoupon.discountAmount)}</dd>
                                </div>
                            )}
                            <div className="flex justify-between gap-3">
                                <dt className="text-[#45556c]">GST (18%)</dt>
                                <dd className="m-0 text-right">+{rupees(checkoutBreakdown?.taxAmount ?? 0)}</dd>
                            </div>
                            <div className="flex justify-between gap-3 items-baseline font-semibold text-base pt-2 mt-1 border-t border-[#dfe6fb]">
                                <dt>Total</dt>
                                <dd className="m-0 text-right text-xl">₹{checkoutTotal}</dd>
                            </div>
                        </dl>

                        {/* Partner code: the one the shop signed up with. It decides the partner for life, so it can't be changed here. */}
                        {(shop?.code || shop?.partner) && (
                            <div className="mb-4">
                                <label htmlFor="sp-partner-code" className="block text-[13px] font-medium mb-1.5">Partner code</label>
                                <div className="relative">
                                    <input id="sp-partner-code" name="partner-code" type="text" readOnly aria-readonly="true"
                                        value={shop?.code || shop?.partner || ''}
                                        className="w-full h-10 text-sm bg-[#f5f7ff] text-[#0f172b] border border-[#dfe6fb] rounded-sm pl-3 pr-9 uppercase tabular-nums cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#155dfc]" />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[#5b6b86]" title="Locked"><Svg d="M7 11V7a5 5 0 0 1 10 0v4M5 11h14v10H5z" size={15} /></span>
                                </div>
                                <p className="m-0 mt-1.5 text-xs leading-[18px] text-[#45556c]">
                                    {shop?.partner && shop?.code ? `Partner: ${shop.partner}. ` : ''}Set by the code you signed up with.
                                </p>
                            </div>
                        )}

                        <div className={`mb-4 ${quote || quoteState === 'loading' ? 'hidden' : ''}`}>
                            <label htmlFor="sp-coupon" className="block text-[13px] font-medium mb-1.5">Coupon code</label>
                            <div className="flex gap-2">
                                <input id="sp-coupon" type="text"
                                    className="flex-1 min-w-0 h-10 text-sm bg-white border border-[#7a8aa3] rounded-sm px-3 placeholder:text-[#5b6b86] disabled:bg-[#f5f7ff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#155dfc]"
                                    value={couponInput}
                                    onChange={(e) => { setCouponInput(e.target.value.toUpperCase()); setAppliedCoupon(null); setCouponError(''); }}
                                    placeholder="Enter code" disabled={!!appliedCoupon} />
                                {appliedCoupon ? (
                                    <button className={btnSecondary} onClick={() => { setAppliedCoupon(null); setCouponInput(''); }}>Remove</button>
                                ) : (
                                    <button className={btnSecondary} onClick={handleApplyCoupon} disabled={couponApplying || !couponInput.trim()}>
                                        {couponApplying ? 'Checking…' : 'Apply'}
                                    </button>
                                )}
                            </div>
                            {appliedCoupon && <p className="m-0 mt-1.5 text-xs leading-[18px] text-[#008236]">Coupon applied ✓</p>}
                            {couponError && <p className="m-0 mt-1.5 text-xs leading-[18px] text-[#d5000c]">{couponError}</p>}
                        </div>

                        {!isLite && isPlanActive && isNeverPaidTrial && checkout && !quote && (
                            <p className="m-0 mb-4 rounded-sm bg-[#eef2ff] p-3 text-[13px] leading-[19px] text-[#1447e6]">
                                You're on a free trial. <b>{checkout.plan.name}</b> starts when you pay, and the days left on your trial are added to it.
                            </p>
                        )}

                        {isSwitchingPlan && (
                            <div className="bg-[#fff3dd] text-[#bb4d00] rounded-sm p-3 mb-4">
                                <p className="m-0 mb-2 text-[13px] leading-[19px]">
                                    You have an active <b>{currentPlanName}</b> plan. Paying for <b>{checkout.plan.name}</b> will replace it — your current plan will no longer be active.
                                </p>
                                <label className="flex items-start gap-2 text-xs leading-[18px] cursor-pointer">
                                    <input type="checkbox" className="mt-0.5 w-4 h-4 accent-[#155dfc]" checked={confirmPlanSwitch} onChange={(e) => setConfirmPlanSwitch(e.target.checked)} />
                                    I understand this will replace my current plan.
                                </label>
                            </div>
                        )}

                        <div className="flex items-start gap-2 mb-4 text-xs leading-[18px] text-[#45556c]">
                            <input id="sp-terms" type="checkbox" className="mt-0.5 w-4 h-4 shrink-0 cursor-pointer accent-[#155dfc]"
                                checked={acceptedTerms} onChange={(e) => setAcceptedTerms(e.target.checked)}
                                aria-label="I agree to the Terms & Conditions and Privacy Policy" />
                            <div>
                                <label htmlFor="sp-terms" className="cursor-pointer">I agree to the</label>{' '}
                                <button type="button" className="bg-transparent border-0 p-0 underline cursor-pointer text-[#155dfc]" onClick={() => setLegalTab('terms')}>Terms &amp; Conditions</button>{' '}
                                and{' '}
                                <button type="button" className="bg-transparent border-0 p-0 underline cursor-pointer text-[#155dfc]" onClick={() => setLegalTab('privacy')}>Privacy Policy</button>.
                            </div>
                        </div>

                        {payError && <p className="m-0 mb-3 text-sm text-[#d5000c]">{payError}</p>}

                        <div className="flex items-center justify-end gap-2">
                            <button className={btnGhost} onClick={closeCheckout}>Cancel</button>
                            <button className={`${btnPrimary} flex-1 sm:flex-none sm:min-w-[160px]`} onClick={handlePayNow}
                                disabled={paying || !acceptedTerms || quoteState === 'loading' || !checkoutPrice || (isSwitchingPlan && !confirmPlanSwitch)}>
                                {paying ? 'Processing…' : `Pay ₹${checkoutTotal}`}
                            </button>
                        </div>

                        {/* Free shops and upgrades go through the in-app payment only. */}
                        {!isLite && !quote && quoteState !== 'loading' && (
                            <div className="mt-3 text-center">
                                <button className="bg-transparent border-0 p-0 text-xs text-[#45556c] underline cursor-pointer hover:text-[#0f172b]"
                                    onClick={() => { closeCheckout(); setIsContactModalOpen(true); }}>
                                    Prefer to pay offline? Contact admin instead
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}
            {isContactModalOpen && (
                <div className="fixed inset-0 z-50 bg-[rgba(2,6,24,.45)] flex items-end justify-center sm:items-center sm:p-4">
                    <div className="bg-white w-full max-w-[448px] rounded-t-sm sm:rounded-sm shadow-2xl p-5 text-[#0f172b]" role="dialog" aria-modal="true" aria-labelledby="sp-contact-title">
                        <h3 id="sp-contact-title" className="m-0 mb-2 text-lg leading-[26px] font-semibold">Contact admin</h3>
                        <p className="m-0 mb-4 text-[#45556c]">To renew offline, please contact our admin:</p>
                        <div className="bg-[#f5f7ff] border border-[#dfe6fb] rounded-sm p-4 mb-5 text-center">
                            <p className={`m-0 mb-1 ${caption}`}>Call us at</p>
                            <a href="tel:9818815838" className="text-2xl leading-8 font-semibold text-[#155dfc] no-underline tabular-nums">98188 15838</a>
                        </div>
                        <div className="flex items-center justify-end gap-2">
                            <button className={`${btnPrimary} flex-1 sm:flex-none sm:min-w-[160px]`} onClick={() => setIsContactModalOpen(false)}>Done</button>
                        </div>
                    </div>
                </div>
            )}
            <LegalModal isOpen={legalTab !== null} defaultTab={legalTab ?? 'terms'} onClose={() => setLegalTab(null)} />
        </div>
    );
};

export default SubscriptionPage;
