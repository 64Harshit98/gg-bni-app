import { Link } from 'react-router-dom';
import { useLiveItemCount, usePlanUsage } from '../../lib/planUsage';
import { usageLine, type UsageKind } from '../../constants/freePlan';
import { upgradeHref } from '../../constants/upgradeFeatures';
import { usePlanTone } from '../../lib/catalogueArea';

const LABEL: Record<UsageKind, string> = {
    bills: 'Bills this month', orders: 'Orders this month', items: 'Items', live: 'Live in your store',
};

/** The free plan's four limits, each with what is used. Nothing on paid plans. */
export const PlanUsageRows = ({ tone, className = '' }: { tone?: 'pos' | 'catalogue'; className?: string }) => {
    const pageTone = usePlanTone();
    const usage = usePlanUsage();
    const live = useLiveItemCount(usage.isLite);
    if (!usage.isLite) return null;
    const cat = (tone ?? pageTone) === 'catalogue';
    const used: Record<UsageKind, number> = { bills: usage.sales, orders: usage.orders, items: usage.items, live: live ?? 0 };
    return (
        <div className={`grid gap-x-6 gap-y-3 sm:grid-cols-2 ${className}`}>
            {(Object.keys(LABEL) as UsageKind[]).map(kind => {
                const { limit, note, state } = usageLine(kind, used[kind], usage.heldOrders);
                const bar = state === 'full' ? 'bg-[#d5000c]' : state === 'warn' ? 'bg-[#bb4d00]' : cat ? 'bg-[#c2410c]' : 'bg-[#155dfc]';
                const waiting = usage.loading || (kind === 'live' && live === null);
                return (
                    <div key={kind} data-usage={kind} className="grid min-w-0 content-start gap-1">
                        <div className="flex justify-between gap-2 text-[13px] leading-5">
                            <span className="text-[#45556c]">{LABEL[kind]}</span>
                            <b className={`tabular-nums ${state === 'full' ? 'text-[#d5000c]' : ''}`}>{waiting ? '…' : used[kind]} of {limit}</b>
                        </div>
                        <div className={`h-1.5 overflow-hidden rounded-sm ${cat ? 'bg-[#ffedd5]' : 'bg-[#e6eeff]'}`} aria-hidden>
                            <div className={`h-full rounded-sm ${bar}`} style={{ width: `${Math.min(100, Math.round((used[kind] / limit) * 100))}%` }} />
                        </div>
                        <span className="text-xs leading-4 text-[#5b6b86]">{note}</span>
                    </div>
                );
            })}
        </div>
    );
};

/** "Your free plan" card for the Account pages. */
const PlanUsageCard = ({ tone }: { tone?: 'pos' | 'catalogue' }) => {
    const pageTone = usePlanTone();
    const { isLite } = usePlanUsage();
    if (!isLite) return null;
    const cat = (tone ?? pageTone) === 'catalogue';
    return (
        <section className={`min-w-0 rounded-sm border bg-white p-4 text-[#0f172b] shadow-sm md:p-5 ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'}`}>
            <div className="mb-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <h2 className="m-0 text-base font-semibold leading-6">Your free plan</h2>
                    <p className="m-0 text-xs leading-[18px] text-[#5b6b86]">What you have used. One login, for the owner, on one device at a time.</p>
                </div>
                <Link to={upgradeHref()} className={`inline-flex h-8 shrink-0 items-center rounded-sm px-3 text-xs font-medium text-white no-underline ${cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]'}`}>
                    Upgrade
                </Link>
            </div>
            <PlanUsageRows tone={tone} />
        </section>
    );
};

export default PlanUsageCard;
