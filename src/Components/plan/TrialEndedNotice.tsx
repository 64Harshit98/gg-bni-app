import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useAuth } from '../../context/auth-context';
import { FREE_PLAN_CHANGES, isLitePlan } from '../../constants/freePlan';
import { ROUTES } from '../../constants/routes.constants';
import { ROLES } from '../../enums';
import { usePlanTone } from '../../lib/catalogueArea';

/** Shown for this long after the move; a shop that opens the app later skips it. */
const SHOW_FOR_DAYS = 14;

const seenKey = (companyId: string) => `trial_ended_seen_${companyId}`;

/**
 * Once, after a sign-up trial ends: the shop is on the free plan now, and this
 * is what it no longer has. The owner sees it; staff can't log in on free.
 */
const TrialEndedNotice = () => {
    const { currentUser } = useAuth();
    const navigate = useNavigate();
    const cat = usePlanTone() === 'catalogue';
    const companyId = currentUser?.companyId;
    const endedAt = currentUser?.Subscription?.trialEndedAt;
    const [open, setOpen] = useState(() => {
        if (!companyId || !endedAt || !isLitePlan(currentUser?.plan) || currentUser?.role !== ROLES.OWNER) return false;
        if (Date.now() - endedAt.getTime() > SHOW_FOR_DAYS * 86_400_000) return false;
        try { return localStorage.getItem(seenKey(companyId)) !== '1'; } catch { return false; }
    });

    if (!open || !companyId) return null;

    const close = (thenGo?: string) => {
        try { localStorage.setItem(seenKey(companyId), '1'); } catch { /* ignore */ }
        setOpen(false);
        if (thenGo) navigate(thenGo);
    };

    const primary = cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]';

    return (
        <div className="fixed inset-0 z-[200] grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="trial-ended-title">
            <div className="w-full max-w-[420px] rounded-sm bg-white p-5 text-[#0f172b] shadow-xl">
                <h2 id="trial-ended-title" className="m-0 text-lg font-semibold leading-7">Your 3-day full trial has ended</h2>
                <p className="m-0 mt-1 text-sm leading-[22px] text-[#45556c]">
                    You're on the free plan now. Your bills, items and customers are all safe. Here is what changes:
                </p>
                <ul className="m-0 mt-4 grid list-none gap-2 p-0">
                    {FREE_PLAN_CHANGES.map((line) => (
                        <li key={line} className="flex items-start gap-2.5 text-sm leading-5">
                            <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-sm bg-[#fff3dd] text-[#bb4d00]"><Lock className="size-3" /></span>
                            {line}
                        </li>
                    ))}
                </ul>
                <button type="button" onClick={() => close(ROUTES.SUBSCRIPTION_PAGE)}
                    className={`mt-5 h-11 w-full rounded-sm px-4 text-sm font-semibold text-white ${primary}`}>
                    Get everything back · See plans
                </button>
                <button type="button" onClick={() => close()}
                    className="mt-2 h-10 w-full rounded-sm px-4 text-sm font-medium text-[#45556c] hover:bg-[#f5f7ff]">
                    Continue on the free plan
                </button>
            </div>
        </div>
    );
};

export default TrialEndedNotice;
