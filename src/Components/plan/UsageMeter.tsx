import { Link } from 'react-router-dom';
import { useLiveItemCount, usePlanUsage } from '../../lib/planUsage';
import { usageLine, type UsageKind } from '../../constants/freePlan';
import { upgradeHref, type UpgradeFeature } from '../../constants/upgradeFeatures';
import { usePlanTone } from '../../lib/catalogueArea';

const FEATURE: Record<UsageKind, UpgradeFeature> = { bills: 'bills', orders: 'orders', items: 'items', live: 'liveItems' };

interface Props {
    /** 'bills' and 'orders' count per month; 'items' and 'live' are totals. */
    kind: UsageKind;
    /** Live products, when the page already has its items; counted from the server otherwise. */
    liveCount?: number;
    /** 'catalogue' uses the orange catalogue palette. Default: the side of the app the page is on. */
    tone?: 'pos' | 'catalogue';
    className?: string;
}

/** "32 of 50 free bills used" with a progress bar. Renders nothing on paid plans. */
const UsageMeter = ({ kind, liveCount, tone, className = '' }: Props) => {
    const pageTone = usePlanTone();
    const usage = usePlanUsage();
    const counted = useLiveItemCount(usage.isLite && kind === 'live' && liveCount === undefined);
    const live = liveCount ?? counted;
    if (!usage.isLite || usage.loading || (kind === 'live' && live === null)) return null;

    const used = kind === 'bills' ? usage.sales : kind === 'orders' ? usage.orders : kind === 'items' ? usage.items : live ?? 0;
    const { limit, label, note, state } = usageLine(kind, used, usage.heldOrders);
    const pct = Math.min(100, Math.round((used / limit) * 100));
    const cat = (tone ?? pageTone) === 'catalogue';
    const bar = state === 'full' ? 'bg-[#d5000c]' : state === 'warn' ? 'bg-[#bb4d00]' : cat ? 'bg-[#c2410c]' : 'bg-[#155dfc]';

    return (
        <div data-usage={kind} className={`flex min-w-0 items-center gap-3 rounded-sm border bg-white px-3 py-2.5 text-[#0f172b] shadow-sm ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'} ${className}`}>
            <div className="grid min-w-0 flex-1 gap-1">
                <div className="flex items-baseline justify-between gap-2 text-[13px] leading-5">
                    <b className={`tabular-nums ${state === 'full' ? 'text-[#d5000c]' : 'text-[#0f172b]'}`}>{used} of {limit} {label}</b>
                    {(kind === 'bills' || kind === 'orders') && <span className="hidden text-xs text-[#5b6b86] sm:inline">this month</span>}
                </div>
                <div className={`h-1.5 overflow-hidden rounded-sm ${cat ? 'bg-[#ffedd5]' : 'bg-[#e6eeff]'}`} aria-hidden>
                    <div className={`h-full rounded-sm ${bar}`} style={{ width: `${pct}%` }} />
                </div>
                <span className="text-xs leading-4 text-[#5b6b86]">{note}</span>
            </div>
            <Link to={upgradeHref(FEATURE[kind])} className={`inline-flex h-8 shrink-0 items-center rounded-sm px-3 text-xs font-medium text-white no-underline ${cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]'}`}>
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
