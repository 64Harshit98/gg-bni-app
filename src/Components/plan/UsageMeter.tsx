import { Link } from 'react-router-dom';
import { usePlanUsage } from '../../lib/planUsage';
import { upgradeHref } from '../../constants/upgradeFeatures';

interface Props {
    /** 'bills' for POS screens, 'orders' for Catalogue screens. */
    kind: 'bills' | 'orders';
    className?: string;
}

/** "32 of 50 free bills used" with a progress bar. Renders nothing on paid plans. */
const UsageMeter = ({ kind, className = '' }: Props) => {
    const usage = usePlanUsage();
    if (!usage.isLite || usage.loading) return null;

    const used = kind === 'bills' ? usage.sales : usage.orders;
    const limit = kind === 'bills' ? usage.limits.salesPerMonth : usage.limits.ordersPerMonth;
    const noun = kind === 'bills' ? 'bills' : 'orders';
    const pct = Math.min(100, Math.round((used / limit) * 100));
    const full = used >= limit;
    const warn = !full && used >= (kind === 'bills' ? usage.limits.salesWarnAt[0] : limit - 2);
    // Catalogue screens (orders) use the orange catalogue palette.
    const cat = kind === 'orders';
    const bar = full ? 'bg-[#d5000c]' : warn ? 'bg-[#bb4d00]' : cat ? 'bg-[#c2410c]' : 'bg-[#155dfc]';

    let note = 'Free every month, resets on the 1st.';
    if (full) note = kind === 'bills' ? 'New bills are locked till the 1st. Old bills, udhaar and sharing stay open.' : 'New orders are held till you upgrade.';
    else if (warn) note = `Only ${limit - used} free ${noun} left this month.`;
    if (kind === 'orders' && usage.heldOrders > 0) note = `${usage.heldOrders} order${usage.heldOrders === 1 ? '' : 's'} waiting. Upgrade to open ${usage.heldOrders === 1 ? 'it' : 'them'}.`;

    return (
        <div className={`flex items-center gap-3 rounded-sm border bg-white px-3 py-2.5 shadow-sm ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'} ${className}`}>
            <div className="grid min-w-0 flex-1 gap-1">
                <div className="flex items-baseline justify-between gap-2 text-[13px] leading-5">
                    <b className={`tabular-nums ${full ? 'text-[#d5000c]' : 'text-[#0f172b]'}`}>{used} of {limit} free {noun} used</b>
                    <span className="hidden text-xs text-[#5b6b86] sm:inline">this month</span>
                </div>
                <div className={`h-1.5 overflow-hidden rounded-sm ${cat ? 'bg-[#ffedd5]' : 'bg-[#e6eeff]'}`} aria-hidden>
                    <div className={`h-full rounded-sm ${bar}`} style={{ width: `${pct}%` }} />
                </div>
                <span className="truncate text-xs leading-4 text-[#5b6b86]">{note}</span>
            </div>
            <Link to={upgradeHref(kind)} className={`inline-flex h-8 shrink-0 items-center rounded-sm px-3 text-xs font-medium text-white no-underline ${cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]'}`}>
                Upgrade
            </Link>
        </div>
    );
};

export default UsageMeter;

/** Small "18 free bills left" chip for the Sales header. Nothing on paid plans. */
export const FreeBillsLeft = ({ className = '' }: { className?: string }) => {
    const usage = usePlanUsage();
    if (!usage.isLite || usage.loading) return null;
    const low = usage.salesLeft <= usage.limits.salesPerMonth - usage.limits.salesWarnAt[0];
    return (
        <Link to={upgradeHref('bills')} title={`${usage.sales} of ${usage.limits.salesPerMonth} free bills used this month`}
            className={`inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-sm px-2 text-[11px] font-semibold tabular-nums no-underline ${low ? 'bg-[#fff3dd] text-[#7a3300]' : 'bg-[#e6eeff] text-[#155dfc]'} ${className}`}>
            {usage.salesLeft} free left
        </Link>
    );
};
