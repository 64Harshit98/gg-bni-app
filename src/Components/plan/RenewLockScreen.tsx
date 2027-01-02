import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, getAggregateFromServer, getCountFromServer, query, sum, where } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { ShieldCheck } from 'lucide-react';
import { db } from '../../lib/Firebase';
import { logoutUser } from '../../lib/AuthOperations';
import { ROUTES } from '../../constants/routes.constants';
import { OFFER_ENDS_AT, PAID_PLANS, getPlanInfo, offerFor, priceFor } from '../../constants/planCatalog';
import { usePlanTone } from '../../lib/catalogueArea';

interface Props {
    companyId: string;
    pack: string;
}

/**
 * A paid plan has ended: the app locks except for export, and its data is
 * safe. Renewing opens everything again exactly as it was.
 */
const RenewLockScreen = ({ companyId, pack }: Props) => {
    const navigate = useNavigate();
    const cat = usePlanTone() === 'catalogue';
    const [stats, setStats] = useState<{ bills: number; items: number; udhaar: number } | null>(null);

    useEffect(() => {
        let cancelled = false;
        const sales = collection(db, 'companies', companyId, 'sales');
        Promise.all([
            getCountFromServer(sales),
            getCountFromServer(collection(db, 'companies', companyId, 'items')),
            getAggregateFromServer(query(sales, where('paymentMethods.due', '>', 0)), { due: sum('paymentMethods.due') }),
        ]).then(([bills, items, due]) => {
            if (!cancelled) setStats({ bills: bills.data().count, items: items.data().count, udhaar: Math.round(due.data().due || 0) });
        }).catch(err => console.error('Renew screen counts failed', err));
        return () => { cancelled = true; };
    }, [companyId]);

    const plan = getPlanInfo(pack) ?? PAID_PLANS[0];
    const yearOffer = offerFor(plan, '1y');
    const threeYearOffer = offerFor(plan, '3y');
    const anyOffer = threeYearOffer ?? yearOffer;
    const offerEnds = OFFER_ENDS_AT?.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

    const openExport = () => {
        // Tell the shop's agent (or Sellar's team) to call; never blocks the export.
        httpsCallable(getFunctions(), 'notifyExportIntent')({}).catch(err => console.error('notifyExportIntent failed', err));
        navigate(ROUTES.DATA_EXPORT);
    };

    const n = (v: number) => v.toLocaleString('en-IN');
    const safeLine = stats
        ? `Your ${n(stats.bills)} bills, ${n(stats.items)} items${stats.udhaar > 0 ? ` and ₹${n(stats.udhaar)} udhaar` : ''} are safe.`
        : 'Your bills, items and udhaar are safe.';

    return (
        <div className={`min-h-screen grid place-items-center p-4 text-[#0f172b] ${cat ? 'bg-[#fff7ed]' : 'bg-[#eef2ff]'}`}>
            <div className={`w-full max-w-[440px] bg-white border rounded-sm shadow-sm p-6 text-center ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'}`}>
                <span className="mx-auto grid size-12 place-items-center rounded-sm bg-[#e9faef] text-[#008236]"><ShieldCheck className="size-6" /></span>
                <h1 className="mt-3 mb-1 text-xl font-semibold leading-7">{safeLine}</h1>
                <p className="m-0 text-sm leading-[22px] text-[#45556c]">Your {plan.name} plan has ended. Renew to keep billing; everything opens again exactly as it was.</p>

                <button onClick={() => navigate(`${ROUTES.SUBSCRIPTION_PAGE}`)}
                    className={`mt-5 grid w-full gap-0.5 rounded-sm px-4 py-3 text-white ${cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]'}`}>
                    <span className="text-base font-semibold">
                        Renew for 3 years · ₹{n(priceFor(plan, '3y'))}
                        {threeYearOffer && <s className="ml-1.5 text-sm font-normal text-white/70">₹{n(threeYearOffer.was)}</s>}
                    </span>
                    <span className="text-xs text-white/80">
                        or 1 year for ₹{n(priceFor(plan, '1y'))}
                        {yearOffer && <s className="ml-1 text-white/60">₹{n(yearOffer.was)}</s>}
                        {anyOffer && ` · ${anyOffer.percentOff}% off till ${offerEnds}`}
                        {' · plus GST'}
                    </span>
                </button>

                <div className="mt-4 flex items-center justify-center gap-4 text-xs">
                    <button onClick={openExport} className="text-[#45556c] underline hover:text-[#0f172b]">Export my data</button>
                    <button onClick={() => logoutUser().then(() => navigate(ROUTES.LANDING, { replace: true }))} className="text-[#45556c] underline hover:text-[#0f172b]">Log out</button>
                </div>
            </div>
        </div>
    );
};

export default RenewLockScreen;
