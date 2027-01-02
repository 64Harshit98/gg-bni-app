import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { upgradeHref, type UpgradeFeature } from '../../constants/upgradeFeatures';
import { usePlanTone } from '../../lib/catalogueArea';

interface Props {
    feature: UpgradeFeature;
    title: string;
    /** One line on what the card shows once it is unlocked. */
    text: string;
    /** 'catalogue' uses the orange catalogue palette. */
    tone?: 'pos' | 'catalogue';
}

/**
 * Stands in for a dashboard card the free plan doesn't include. It never gets
 * the card's figures: dimming the real card would still show them.
 */
const LockedCard = ({ feature, title, text, tone }: Props) => {
    const pageTone = usePlanTone();
    const cat = (tone ?? pageTone) === 'catalogue';
    return (
        <section data-plan-locked={feature}
            className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-sm border bg-white p-4 text-[#0f172b] shadow-sm md:flex md:flex-col md:gap-1.5 md:p-5 ${cat ? 'border-[#f6e1d0]' : 'border-[#dfe6fb]'}`}>
            {/* Phone: one short row. Larger screens: title on top, the rest in the middle. */}
            <h2 className="col-start-2 m-0 text-[15px] font-semibold leading-6 md:self-start md:text-base">{title}</h2>
            <span className="col-start-1 row-span-2 row-start-1 grid size-10 place-items-center rounded-sm bg-[#fff3dd] text-[#bb4d00] md:mt-auto"><Lock className="size-5" aria-hidden /></span>
            <strong className="mt-1 text-sm font-medium max-md:hidden">Not on the free plan</strong>
            <p className="col-start-2 m-0 text-[13px] leading-5 text-[#5b6b86] md:max-w-[280px] md:text-center">{text}</p>
            <Link to={upgradeHref(feature)} aria-label={`Upgrade to unlock ${title}`}
                className={`col-start-3 row-span-2 row-start-1 inline-flex h-8 items-center rounded-sm border bg-white px-3 text-[13px] font-medium no-underline md:mb-auto md:mt-2 ${cat ? 'border-[#c2410c] text-[#c2410c] hover:bg-[#fff8f2]' : 'border-[#155dfc] text-[#155dfc] hover:bg-[#f5f7ff]'}`}>
                Upgrade<span className="max-md:hidden">&nbsp;to unlock</span>
            </Link>
        </section>
    );
};

export default LockedCard;
