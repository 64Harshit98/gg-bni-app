import React from 'react';
import { FiInfo } from 'react-icons/fi';
import type { CustomerTier } from '../constants/models';
import { tierOverlap } from '../lib/customerTiers';
import { draftToRules, type RulesDraft } from './discountRules';

// Customer editor: when the customer has their own discount AND a tier, show which one
// the bill uses where — the bigger discount wins, item by item. Amber when some of the
// customer's own discount is not used because the tier gives more.

interface Props {
    draft: RulesDraft;
    tier: CustomerTier | null | undefined;
    groupName: Record<string, string>;
}

const TierOverlapNote: React.FC<Props> = ({ draft, tier, groupName }) => {
    if (!tier) return null;
    const own = draftToRules(draft);
    const { rows, items } = tierOverlap(own, tier);
    if (rows.length === 0 && !items) return null;

    const ownLoses = rows.some(r => r.winner === 'tier');
    const label = (key: string) => key === '*'
        ? (rows.some(r => r.key !== '*') ? 'Other items' : 'All items')
        : groupName[key] || 'A category';

    return (
        <section role="note" aria-labelledby="tier-overlap-title"
            className={`p-3 rounded-sm border text-sm ${ownLoses ? 'border-[#fcd9a6] bg-[#fff8eb] text-[#7a3e00]' : 'border-[color:var(--cp-border)] bg-[color:var(--cp-sunken)] text-[#45556c]'}`}>
            <p id="tier-overlap-title" className="m-0 flex items-start gap-2 font-medium text-[#0f172b]">
                <FiInfo size={16} aria-hidden className={`flex-none mt-0.5 ${ownLoses ? 'text-[#b45309]' : 'text-[#5b6b86]'}`} />
                Own discount and {tier.name} tier both apply — the bigger discount is used
            </p>
            {rows.length > 0 && (
                <ul className="mt-2 mb-0 pl-6 space-y-1 text-[13px]">
                    {rows.map(r => (
                        <li key={r.key}>
                            <span className="font-medium text-[#0f172b]">{label(r.key)}:</span>{' '}
                            {r.winner === 'tier'
                                ? <>{tier.name} {r.tier}% is used — their own {r.own}% is <strong>not</strong> used.</>
                                : <>their own {r.own}% is used — {tier.name}’s {r.tier}% is not needed.</>}
                        </li>
                    ))}
                </ul>
            )}
            {items && (
                <p className="mt-2 mb-0 pl-6 text-[13px]">Item prices are compared item by item on the bill; the lower price is used.</p>
            )}
        </section>
    );
};

export default TierOverlapNote;
