import React, { useEffect, useMemo, useState } from 'react';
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
    PAID_PLANS, PLAN_TAX_RATE, getPlanInfo, perDay, planOrderId,
    type PaidPack, type PlanInfo, type PlanTerm,
} from '../../constants/planCatalog';
import { FREE_LIMITS, isLitePlan } from '../../constants/freePlan';
import { UPGRADE_FEATURES, isUpgradeFeature } from '../../constants/upgradeFeatures';
import { usePlanUsage } from '../../lib/planUsage';

// Upgrade / renew screen. Plans come from src/constants/plans.json (the same
// prices createIciciOrder charges). Free shops pay in the app only.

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

const UsageRow: React.FC<{ label: string; used: number; limit: number; note?: string }> = ({ label, used, limit, note }) => {
    const pct = Math.min(100, Math.round((used / limit) * 100));
    const full = used >= limit;
    return (
        <div className="grid gap-1 min-w-0">
            <div className="flex justify-between gap-2 text-[13px] leading-5">
                <span className="text-[#45556c]">{label}</span>
                <b className={`tabular-nums ${full ? 'text-[#d5000c]' : ''}`}>{used} of {limit}</b>
            </div>
            <div className="h-1.5 rounded-sm bg-[#e6eeff] overflow-hidden" aria-hidden>
                <div className={`h-full rounded-sm ${full ? 'bg-[#d5000c]' : pct >= 80 ? 'bg-[#bb4d00]' : 'bg-[#155dfc]'}`} style={{ width: `${pct}%` }} />
            </div>
            {note && <span className="text-xs leading-4 text-[#5b6b86]">{note}</span>}
        </div>
    );
};

const SubscriptionPage: React.FC = () => {
    const { currentUser } = useAuth();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const usage = usePlanUsage();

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

    // Term chosen per plan card; 3 years is the default and the highlighted one.
    const [terms, setTerms] = useState<Record<string, PlanTerm>>({});
    const termOf = (pack: PaidPack): PlanTerm => terms[pack] ?? '3y';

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
    const checkoutPrice = checkout ? checkout.plan.prices[checkout.term] : 0;
    const checkoutPlanId = checkout ? planOrderId(checkout.plan.pack, checkout.term) : '';
    const isSwitchingPlan = !isLite && isPlanActive && !!checkout && checkout.plan.pack !== currentPack;

    const checkoutBreakdown = useMemo(() => {
        if (!checkout) return null;
        if (appliedCoupon) return { discountAmount: appliedCoupon.discountAmount, taxAmount: appliedCoupon.taxAmount, total: appliedCoupon.finalAmount };
        const taxAmount = Math.round(checkoutPrice * PLAN_TAX_RATE);
        return { discountAmount: 0, taxAmount, total: checkoutPrice + taxAmount };
    }, [checkout, checkoutPrice, appliedCoupon]);

    const openCheckout = (plan: PlanInfo) => {
        setCheckout({ plan, term: termOf(plan.pack) });
        setCouponInput('');
        setCouponError('');
        setAppliedCoupon(null);
        setPayError('');
        setConfirmPlanSwitch(false);
        setAcceptedTerms(false);
    };

    const handleApplyCoupon = async () => {
        if (!checkout || !couponInput.trim()) return;
        setCouponApplying(true);
        setCouponError('');
        try {
            const result = await validateCoupon(couponInput.trim(), checkoutPlanId);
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
            const order = await createIciciOrder(checkoutPlanId, appliedCoupon?.code);
            window.location.href = order.redirectURI;
        } catch (err: any) {
            setPayError(err.message || 'Failed to start payment.');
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
                                {isLite ? 'FREE' : isPlanActive ? 'CURRENT' : 'EXPIRED'}
                            </span>
                        </div>

                        {isLite ? (
                            <div className="grid gap-3 mt-3 sm:grid-cols-3">
                                <UsageRow label="Bills this month" used={usage.sales} limit={FREE_LIMITS.salesPerMonth} note="Resets on the 1st" />
                                <UsageRow label="Orders this month" used={usage.orders} limit={FREE_LIMITS.ordersPerMonth}
                                    note={usage.heldOrders > 0 ? `${usage.heldOrders} more waiting. Upgrade to open them.` : 'Resets on the 1st'} />
                                <UsageRow label="Items" used={usage.items} limit={FREE_LIMITS.items} note={`${FREE_LIMITS.liveItems} can be live in your store`} />
                            </div>
                        ) : (
                            <div className="flex flex-wrap gap-x-7 gap-y-2.5 mt-2.5 md:mt-2">
                                <div className="flex flex-col gap-0.5 text-[13px] leading-5 min-w-0">
                                    <small className={label}>{isPlanActive ? 'Renews on' : 'Ended on'}</small>
                                    <b className="tabular-nums">{expiryText}</b>
                                </div>
                                <div className="flex flex-col gap-0.5 text-[13px] leading-5 min-w-0">
                                    <small className={label}>Account</small>
                                    <span className="break-all">{accountName}{userEmail ? ` · ${userEmail}` : ''}</span>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                <h2 className="m-0 mt-1 text-base leading-6 font-semibold">{isLite ? 'Upgrade' : 'Plans'}</h2>

                {/* Plans, in the agreed order */}
                <div className="grid gap-3 md:grid-cols-2">
                    {PAID_PLANS.map(plan => {
                        const term = termOf(plan.pack);
                        const price = plan.prices[term];
                        const isCurrent = !isLite && isPlanActive && plan.pack === currentPack;
                        const recommended = plan.pack === recommendedPack;
                        return (
                            <div key={plan.pack} className={`relative grid gap-2 content-start rounded-sm bg-white p-4 ${recommended ? 'border-2 border-[#155dfc] p-[15px]' : 'border border-[#dfe6fb]'}`}>
                                {(recommended || isCurrent) && (
                                    <span className={`absolute -top-[11px] right-3.5 inline-flex items-center h-[22px] px-2.5 rounded-sm text-[10px] font-semibold tracking-[.06em] uppercase text-white ${isCurrent ? 'bg-[#0f172b]' : 'bg-[#155dfc]'}`}>
                                        {isCurrent ? 'Current plan' : 'Recommended'}
                                    </span>
                                )}
                                <div>
                                    <b className="text-[17px] leading-6 font-semibold">{plan.name}</b>
                                    <p className="m-0 text-[13px] leading-5 text-[#45556c]">{plan.tagline}</p>
                                </div>

                                {/* Term choice: 3 years highlighted */}
                                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={`${plan.name} term`}>
                                    {(['3y', '1y'] as PlanTerm[]).map(t => {
                                        const on = term === t;
                                        return (
                                            <button key={t} type="button" role="radio" aria-checked={on}
                                                onClick={() => setTerms(prev => ({ ...prev, [plan.pack]: t }))}
                                                className={`grid gap-0.5 text-left rounded-sm px-3 py-2 transition-colors ${on ? 'border-2 border-[#155dfc] bg-[#e6eeff] px-[11px] py-[7px]' : 'border border-[#7a8aa3] bg-white hover:bg-[#f5f7ff]'}`}>
                                                <span className="flex items-center justify-between gap-1">
                                                    <span className="text-xs font-semibold text-[#45556c]">{t === '3y' ? '3 years' : '1 year'}</span>
                                                    {t === '3y' && <span className="text-[10px] font-semibold uppercase tracking-[.06em] text-[#008236]">Best value</span>}
                                                </span>
                                                <b className="text-lg leading-6 tabular-nums">{rupees(plan.prices[t])}</b>
                                                <span className={caption}>about ₹{perDay(plan.prices[t], t)} a day</span>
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

                                <button onClick={() => openCheckout(plan)} className={`${recommended || isCurrent ? btnPrimary : btnSecondary} w-full`}>
                                    {isCurrent ? 'Renew' : isLite ? `Upgrade to ${plan.name}` : `Choose ${plan.name}`} · {rupees(price)}
                                </button>
                            </div>
                        );
                    })}
                </div>

                <div className="grid gap-1 text-center text-xs leading-[18px] text-[#5b6b86]">
                    <p className="m-0">All prices are plus 18% GST. Your bills, items, customers and udhaar carry straight over.</p>
                    <p className="m-0">No refunds, exchanges, swaps or transfers are possible after purchase, as technical enablement is allotted immediately.</p>
                </div>
            </div>

            {/* Checkout pop-up (bottom sheet on phones) */}
            {checkout && (
                <div className="fixed inset-0 z-50 bg-[rgba(2,6,24,.45)] flex items-end justify-center sm:items-center sm:p-4">
                    <div className="bg-white w-full max-w-[448px] rounded-t-sm sm:rounded-sm shadow-2xl p-5 max-h-[92vh] overflow-y-auto text-[#0f172b]"
                        role="dialog" aria-modal="true" aria-labelledby="sp-checkout-title">
                        <h3 id="sp-checkout-title" className="m-0 text-lg leading-[26px] font-semibold">Checkout</h3>
                        <p className="m-0 mt-0.5 mb-4 text-sm text-[#5b6b86]">{checkout.plan.name} — {checkout.term === '3y' ? '3 years' : '1 year'}</p>

                        <dl className="grid gap-1.5 m-0 mb-4 p-4 bg-[#f5f7ff] border border-[#dfe6fb] rounded-sm text-sm tabular-nums">
                            <div className="flex justify-between gap-3">
                                <dt className="text-[#45556c]">Plan price</dt>
                                <dd className="m-0 text-right">{rupees(checkoutPrice)}</dd>
                            </div>
                            {appliedCoupon && (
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

                        <div className="mb-4">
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
                            <button className={btnGhost} onClick={() => setCheckout(null)}>Cancel</button>
                            <button className={`${btnPrimary} flex-1 sm:flex-none sm:min-w-[160px]`} onClick={handlePayNow}
                                disabled={paying || !acceptedTerms || (isSwitchingPlan && !confirmPlanSwitch)}>
                                {paying ? 'Processing…' : `Pay ₹${checkoutTotal}`}
                            </button>
                        </div>

                        {/* Free shops upgrade through the in-app payment only. */}
                        {!isLite && (
                            <div className="mt-3 text-center">
                                <button className="bg-transparent border-0 p-0 text-xs text-[#45556c] underline cursor-pointer hover:text-[#0f172b]"
                                    onClick={() => { setCheckout(null); setIsContactModalOpen(true); }}>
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
