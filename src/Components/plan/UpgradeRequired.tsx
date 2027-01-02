import { useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { UPGRADE_FEATURES, upgradeHref, type UpgradeFeature } from '../../constants/upgradeFeatures';
import { getPlanInfo } from '../../constants/planCatalog';
import { usePlanTone } from '../../lib/catalogueArea';

/** A page the free plan doesn't include: say what it unlocks and offer the upgrade. */
const UpgradeRequired = ({ feature }: { feature: UpgradeFeature }) => {
    const navigate = useNavigate();
    const info = UPGRADE_FEATURES[feature];
    const plan = getPlanInfo(info.pack);
    const cat = usePlanTone() === 'catalogue';
    return (
        <div className="grid min-h-[60vh] place-items-center p-4 text-[#0f172b]">
            <div className={`w-full max-w-[420px] rounded-sm border bg-white p-6 text-center shadow-sm ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'}`}>
                <span className={`mx-auto grid size-12 place-items-center rounded-sm ${cat ? 'bg-[#ffedd5] text-[#c2410c]' : 'bg-[#e6eeff] text-[#155dfc]'}`}><Lock className="size-6" /></span>
                <h1 className="mt-3 mb-1 text-lg font-semibold">{info.title}</h1>
                <p className="m-0 text-sm leading-[22px] text-[#45556c]">
                    {info.unlocks} Not on the free plan{plan ? `; included in ${plan.name} and above` : ''}.
                </p>
                <button onClick={() => navigate(upgradeHref(feature))}
                    className={`mt-5 inline-flex h-10 w-full items-center justify-center rounded-sm px-4 text-sm font-medium text-white ${cat ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]'}`}>
                    See plans
                </button>
                <button onClick={() => navigate(-1)} className="mt-2 h-9 text-xs font-medium text-[#45556c] hover:text-[#0f172b]">Go back</button>
            </div>
        </div>
    );
};

export default UpgradeRequired;
