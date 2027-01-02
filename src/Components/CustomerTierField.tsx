import React from 'react';
import type { CustomerTier } from '../constants/models';
import { CP_LABEL, rulesSummary } from './discountRules';
import { daysLeft, formatTierDate, tierAssignmentStatus, todayLocal, validityLabel } from '../lib/customerTiers';

// Tier picker inside a customer's pricing editor. The validity is set on the tier, so
// assigning only picks the tier; the day it was assigned is kept and the end date is
// shown, never typed.

const SOON_DAYS = 15;

interface Props {
    id: string;
    tiers: CustomerTier[];
    tierId: string;
    assignedOn: string;
    onChange: (next: { tierId: string; tierAssignedOn: string }) => void;
    /** What was saved when the editor opened: picking that tier again keeps its date. */
    initial?: { tierId: string; assignedOn: string };
    /** Staff without Manage pricing see the tier but can't change it. */
    readOnly?: boolean;
}

const CustomerTierField: React.FC<Props> = ({ id, tiers, tierId, assignedOn, onChange, initial, readOnly }) => {
    const tier = tiers.find(t => t.id === tierId) || null;
    const st = tier ? tierAssignmentStatus({ tierId, tierAssignedOn: assignedOn }, tier) : null;
    const left = st ? daysLeft(st.until) : null;
    const canRenew = !readOnly && !!tier && !!st && st.until !== null && (st.state === 'expired' || (left !== null && left <= SOON_DAYS));
    const missing = !!tierId && !tier;

    if (tiers.length === 0 && !tierId) {
        return (
            <section>
                <span className={CP_LABEL}>Tier</span>
                <p className="m-0 text-xs text-[#5b6b86]">No tiers yet. Create Gold, Silver… under the Tiers tab, then pick one here.</p>
            </section>
        );
    }

    return (
        <section>
            <label className={CP_LABEL} htmlFor={id}>Tier</label>
            <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px]">
                    {tier && <span aria-hidden className="absolute left-2.5 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full" style={{ background: tier.color }} />}
                    <select id={id} value={tierId} disabled={readOnly}
                        onChange={(e) => {
                            const v = e.target.value;
                            const keep = !!v && initial?.tierId === v && !!initial.assignedOn;
                            onChange({ tierId: v, tierAssignedOn: !v ? '' : keep ? initial!.assignedOn : todayLocal() });
                        }}
                        className={`w-full h-10 ${tier ? 'pl-7' : 'pl-2'} pr-2 rounded-sm border border-[#7a8aa3] bg-white text-sm text-[#0f172b] disabled:bg-[color:var(--cp-sunken)] disabled:text-[#45556c]`}>
                        <option value="">No tier</option>
                        {missing && <option value={tierId}>Deleted tier</option>}
                        {tiers.map(t => (
                            <option key={t.id} value={t.id}>
                                {t.name}{t.isActive ? '' : ' (paused)'} — {rulesSummary(t) || 'no discount'} · {validityLabel(t.validity)}
                            </option>
                        ))}
                    </select>
                </div>
                {canRenew && (
                    <button type="button" onClick={() => onChange({ tierId, tierAssignedOn: todayLocal() })}
                        className="h-10 px-3 rounded-sm border border-[color:var(--cp-primary)] text-sm font-medium text-[color:var(--cp-primary)] hover:bg-[color:var(--cp-soft)]">
                        Renew
                    </button>
                )}
            </div>
            {tier && st && (
                <p role="status" className={`mt-1.5 mb-0 text-xs ${st.state === 'expired' || !tier.isActive ? 'text-[#bb4d00]' : 'text-[#008236]'}`}>
                    {!tier.isActive
                        ? 'This tier is paused — not applied on bills.'
                        : st.state === 'expired'
                            ? `Expired on ${formatTierDate(st.until)} — not applied. Renew to start a new ${validityLabel(tier.validity)}.`
                            : st.until === null
                                ? `Applied on bills · no end date (from ${formatTierDate(assignedOn)})`
                                : `Applied on bills · valid till ${formatTierDate(st.until)}${left !== null && left <= SOON_DAYS ? ` (${left} ${left === 1 ? 'day' : 'days'} left)` : ''}`}
                </p>
            )}
            {missing && <p className="mt-1.5 mb-0 text-xs text-[#bb4d00]">This tier was deleted. Pick another tier or No tier.</p>}
            {!tierId && (
                <p className="mt-1.5 mb-0 text-xs text-[#5b6b86]">The tier’s discount applies where this customer has no own rule below.</p>
            )}
        </section>
    );
};

export default CustomerTierField;
