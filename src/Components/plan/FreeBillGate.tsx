import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Lock, X } from 'lucide-react';
import { usePlanUsage } from '../../lib/planUsage';
import { upgradeHref } from '../../constants/upgradeFeatures';
import { ROUTES } from '../../constants/routes.constants';

/**
 * Wraps the Sales page on the free plan.
 *  - 40 and 45 bills: a dismissable warning.
 *  - Opening Sales with all 50 used: a lock card (resets on the 1st).
 *  - Reaching 50 while on the page: a banner, so the 50th bill can still be
 *    printed and shared; the next save is refused with the same message.
 * Editing an old bill never locks (edits don't count). firestore.rules
 * enforces the limit on the server.
 */
const FreeBillGate = ({ children }: { children: ReactNode }) => {
    const usage = usePlanUsage();
    const location = useLocation();
    const isEdit = (location.state as { isEditMode?: boolean } | null)?.isEditMode === true;

    const [lockedOnEntry, setLockedOnEntry] = useState<boolean | null>(null);
    const [dismissedAt, setDismissedAt] = useState(0);

    useEffect(() => {
        if (usage.isLite && !usage.loading && lockedOnEntry === null) setLockedOnEntry(usage.salesAtLimit);
    }, [usage.isLite, usage.loading, usage.salesAtLimit, lockedOnEntry]);

    if (!usage.isLite || usage.loading || isEdit) return <>{children}</>;

    if (lockedOnEntry && usage.salesAtLimit) {
        return (
            <div className="grid h-full min-h-[70vh] place-items-center bg-[#eef2ff] p-4 text-[#0f172b]">
                <div className="w-full max-w-[440px] rounded-sm border border-[#dfe6fb] bg-white p-6 text-center shadow-sm">
                    <span className="mx-auto grid size-12 place-items-center rounded-sm bg-[#ffeef0] text-[#d5000c]"><Lock className="size-6" /></span>
                    <h1 className="mt-3 mb-1 text-lg font-semibold">All {usage.limits.salesPerMonth} free bills used this month</h1>
                    <p className="m-0 text-sm leading-[22px] text-[#45556c]">
                        New bills open again on the 1st. Upgrade to keep billing now. Your old bills, udhaar, sharing and export stay open.
                    </p>
                    <Link to={upgradeHref('bills')} className="mt-5 inline-flex h-10 w-full items-center justify-center rounded-sm bg-[#155dfc] px-4 text-sm font-medium text-white no-underline hover:bg-[#1447e6]">
                        Upgrade for unlimited bills
                    </Link>
                    <Link to={ROUTES.JOURNAL} className="mt-2 inline-flex h-9 items-center text-xs font-medium text-[#45556c] no-underline hover:text-[#0f172b]">
                        Go to old bills and udhaar
                    </Link>
                </div>
            </div>
        );
    }

    const warnLevel = usage.salesAtLimit
        ? usage.limits.salesPerMonth
        : usage.limits.salesWarnAt.filter(n => usage.sales >= n).pop() ?? 0;
    const showWarning = warnLevel > 0 && warnLevel > dismissedAt;

    return (
        <>
            {children}
            {showWarning && (
                <div role="status" className={`fixed left-1/2 top-3 z-[60] flex w-[min(92vw,460px)] -translate-x-1/2 items-start gap-3 rounded-sm border px-3 py-2.5 shadow-lg ${usage.salesAtLimit ? 'border-[#ffc9cf] bg-[#ffeef0] text-[#9f0712]' : 'border-[#fde3b5] bg-[#fff3dd] text-[#7a3300]'}`}>
                    <div className="min-w-0 flex-1 text-[13px] leading-5">
                        {usage.salesAtLimit
                            ? <><b>That was your last free bill this month.</b> New bills open on the 1st. </>
                            : <><b>{usage.sales} of {usage.limits.salesPerMonth} free bills used.</b> Only {usage.salesLeft} left this month. </>}
                        <Link to={upgradeHref('bills')} className="font-semibold text-[#155dfc]">Upgrade</Link>
                    </div>
                    <button type="button" aria-label="Dismiss" onClick={() => setDismissedAt(warnLevel)} className="shrink-0 rounded-sm p-0.5 hover:bg-black/5"><X className="size-4" /></button>
                </div>
            )}
        </>
    );
};

export default FreeBillGate;
