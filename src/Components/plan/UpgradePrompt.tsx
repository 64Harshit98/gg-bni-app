import { useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { UPGRADE_FEATURES, upgradeHref, type UpgradeFeature } from '../../constants/upgradeFeatures';
import { usePlanTone } from '../../lib/catalogueArea';

interface Props {
    feature: UpgradeFeature;
    /** What happened, in a sentence; defaults to what the feature unlocks. */
    message?: string;
    onClose: () => void;
    /** 'catalogue' uses the orange catalogue palette. */
    tone?: 'pos' | 'catalogue';
}

/** A free-plan limit was hit: say so and offer the upgrade. */
const UpgradePrompt = ({ feature, message, onClose, tone }: Props) => {
    const pageTone = usePlanTone();
    const navigate = useNavigate();
    const info = UPGRADE_FEATURES[feature];
    const primary = (tone ?? pageTone) === 'catalogue' ? 'bg-[#c2410c] hover:bg-[#9a3412]' : 'bg-[#155dfc] hover:bg-[#1447e6]';
    return (
        <div className="fixed inset-0 z-[200] grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="upgrade-prompt-title" onClick={onClose}>
            <div className="w-full max-w-[400px] rounded-sm bg-white p-5 text-[#0f172b] shadow-xl" onClick={e => e.stopPropagation()}>
                <div className="flex items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-sm bg-[#fff3dd] text-[#bb4d00]"><Lock className="size-5" /></span>
                    <div className="min-w-0">
                        <h2 id="upgrade-prompt-title" className="m-0 text-base font-semibold">{info.title}</h2>
                        <p className="m-0 mt-1 text-sm leading-[22px] text-[#45556c]">{message ?? info.unlocks}</p>
                    </div>
                </div>
                <div className="mt-5 flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="h-10 rounded-sm px-4 text-sm font-medium text-[#45556c] hover:bg-[#f5f7ff]">Not now</button>
                    <button type="button" onClick={() => navigate(upgradeHref(feature))} className={`h-10 rounded-sm px-4 text-sm font-medium text-white ${primary}`}>See plans</button>
                </div>
            </div>
        </div>
    );
};

export default UpgradePrompt;
