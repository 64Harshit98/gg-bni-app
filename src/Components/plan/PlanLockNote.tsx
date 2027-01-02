import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { upgradeHref, type UpgradeFeature } from '../../constants/upgradeFeatures';
import { usePlanTone } from '../../lib/catalogueArea';

// Orange on catalogue pages, blue elsewhere.
const UpgradeLink = ({ feature }: { feature: UpgradeFeature }) => (
    <Link to={upgradeHref(feature)} className={`font-semibold ${usePlanTone() === 'catalogue' ? 'text-[#c2410c]' : 'text-[#155dfc]'}`}>Upgrade</Link>
);

/** One-line "this part is paid" note with an upgrade link, for settings cards. */
const PlanLockNote = ({ feature, children, className = '' }: { feature: UpgradeFeature; children: React.ReactNode; className?: string }) => (
    <div className={`flex items-start gap-2 rounded-sm border border-[#fde3b5] bg-[#fff3dd] px-3 py-2 text-[13px] leading-5 text-[#7a3300] ${className}`}>
        <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="min-w-0">
            {children}{' '}
            <UpgradeLink feature={feature} />
        </span>
    </div>
);

export default PlanLockNote;
