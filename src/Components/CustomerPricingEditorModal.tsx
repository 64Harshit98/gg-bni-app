import React, { useEffect, useMemo, useState } from 'react';
import { FiX } from 'react-icons/fi';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../lib/Firebase';
import { CUSTOMER_PRICING_COLLECTION, getPartyDocId } from '../constants/customerSource';
import { getItemGroupsByCompany, getItemsByCompany } from '../lib/ItemsFirebase';
import type { CustomerPricingRule, Item, ItemGroup } from '../constants/models';
import DiscountRulesFields from './DiscountRulesFields';
import CustomerTierField from './CustomerTierField';
import TierOverlapNote from './TierOverlapNote';
import { CP_FIELD, CP_INPUT, CP_LABEL, CP_THEMES, rulesToDraft, validateRulesDraft, type RulesDraft } from './discountRules';
import { useCustomerTiers } from '../Pages/hooks/useCustomerTiers';
import { hasOwnDiscount, hasPricing, todayLocal } from '../lib/customerTiers';

// Same editor as Party pricing → Edit customer, but for one fixed customer (opened from the bill
// or the catalogue order editor). Colours come from the --cp-* variables (CP_THEMES).

const BTN_PRIMARY = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm bg-[color:var(--cp-primary)] text-white text-sm font-medium hover:bg-[color:var(--cp-primary-hover)] disabled:opacity-[.45]';
const BTN_OUTLINE = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm border border-[#7a8aa3] bg-white text-sm font-medium text-[#0f172b] hover:bg-[color:var(--cp-sunken)] disabled:opacity-[.45]';
const ICON_BTN = 'inline-grid place-items-center w-9 h-9 rounded-sm text-[#45556c] hover:bg-[color:var(--cp-sunken)]';
const initials = (s: string) => s.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '#';

interface Draft extends RulesDraft {
    isActive: boolean;
    note: string;
    tierId: string;
    tierAssignedOn: string;
}

const toDraft = (r: CustomerPricingRule | null): Draft => ({
    ...rulesToDraft(r),
    isActive: r ? r.isActive !== false : true,
    note: r?.note || '',
    tierId: r?.tierId || '',
    tierAssignedOn: r?.tierAssignedOn || '',
});

interface Props {
    companyId: string;
    uid: string;
    party: { name: string; number: string };
    rule: CustomerPricingRule | null;
    /** Manage party pricing permission: needed to change the customer's tier. */
    canEditTier?: boolean;
    onClose: () => void;
    /** Called after a save / remove so the bill can re-read the customer's prices. */
    onSaved: () => void;
    /** false where the owner taps Apply by hand (Orders); only changes the help text. */
    autoApply?: boolean;
    /** 'catalogue' = orange Catalogue look. Default keeps the blue POS look. */
    theme?: 'default' | 'catalogue';
}

const CustomerPricingEditorModal: React.FC<Props> = ({ companyId, uid, party, rule, canEditTier = true, onClose, onSaved, autoApply = true, theme = 'default' }) => {
    const [draft, setDraft] = useState<Draft>(() => toDraft(rule));
    const [items, setItems] = useState<Item[]>([]);
    const [groups, setGroups] = useState<ItemGroup[]>([]);
    const [saving, setSaving] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [error, setError] = useState<{ id: string; message: string } | null>(null);
    const { tiers } = useCustomerTiers(companyId);

    const partyId = rule?.customerId ?? getPartyDocId(party.name, party.number);
    const label = party.name || party.number;

    useEffect(() => {
        let cancelled = false;
        Promise.all([getItemsByCompany(companyId), getItemGroupsByCompany(companyId)])
            .then(([its, grps]) => { if (!cancelled) { setItems(its.filter(i => !i.isDeleted)); setGroups(grps); } })
            .catch(console.error);
        return () => { cancelled = true; };
    }, [companyId]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    const groupName = useMemo(() => Object.fromEntries(groups.map(g => [g.id, g.name])), [groups]);
    const itemById = useMemo(() => new Map(items.map(i => [i.id!, i])), [items]);

    const edit = (fn: (d: Draft) => Draft) => { setError(null); setDraft(fn); };
    const fail = (id: string, message: string) => {
        setError({ id, message });
        requestAnimationFrame(() => document.getElementById(id)?.focus());
    };

    const save = async () => {
        const res = validateRulesDraft(draft, { idPrefix: 'pe', groupName, itemById });
        if (!res.ok) return fail(res.id, res.message);

        const next: CustomerPricingRule = {
            customerId: partyId,
            customerName: party.name,
            customerNumber: party.number,
            isActive: draft.isActive,
            defaultDiscountPct: res.defaultDiscountPct,
            categoryDiscounts: res.categoryDiscounts,
            itemOverrides: res.itemOverrides,
            note: draft.note.trim(),
            ...(draft.tierId ? { tierId: draft.tierId, tierAssignedOn: draft.tierAssignedOn || todayLocal() } : {}),
            updatedBy: uid,
        };
        if (!hasPricing(next)) {
            return fail('pe-default', tiers.length && canEditTier
                ? 'Pick a tier, or set a discount on all items, a category or an item.'
                : 'Set a discount on all items, a category or an item.');
        }

        setSaving(true);
        try {
            await setDoc(doc(db, 'companies', companyId, CUSTOMER_PRICING_COLLECTION, partyId), { ...next, updatedAt: serverTimestamp() });
            onSaved();
            onClose();
        } catch (e) {
            console.error(e);
            setError({ id: 'pe-save', message: 'Could not save. Check your connection and try again.' });
        } finally {
            setSaving(false);
        }
    };

    // Staff who can't change the tier only remove the customer's own discount
    const keepsTier = !canEditTier && !!rule?.tierId;

    const remove = async () => {
        if (!confirmRemove) { setConfirmRemove(true); return; }
        setSaving(true);
        try {
            const ref = doc(db, 'companies', companyId, CUSTOMER_PRICING_COLLECTION, partyId);
            if (keepsTier && rule) {
                await setDoc(ref, {
                    ...rule, defaultDiscountPct: 0, categoryDiscounts: {}, itemOverrides: {},
                    updatedAt: serverTimestamp(), updatedBy: uid,
                });
            } else {
                await deleteDoc(ref);
            }
            onSaved();
            onClose();
        } catch (e) {
            console.error(e);
            setError({ id: 'pe-save', message: 'Could not remove. Please try again.' });
        } finally {
            setSaving(false);
        }
    };

    const canRemove = !!rule && (!keepsTier || hasOwnDiscount(rule));

    return (
        <div style={CP_THEMES[theme === 'catalogue' ? 'cat' : 'pos'] as React.CSSProperties}
            className="fixed inset-0 z-[2100] flex items-end md:items-center justify-center bg-[#020618]/45 md:p-4"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div role="dialog" aria-modal="true" aria-labelledby="pe-title"
                className="w-full md:max-w-2xl max-h-[92dvh] flex flex-col bg-white rounded-t-sm md:rounded-sm border border-[color:var(--cp-border)] shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)] text-[#0f172b]">
                <div className="flex items-center gap-3 px-5 py-4 border-b border-[color:var(--cp-border)]">
                    <h2 id="pe-title" className="m-0 flex-1 text-lg font-semibold">{rule ? 'Edit customer pricing' : 'Set customer pricing'}</h2>
                    <button type="button" aria-label="Close" onClick={onClose} className={ICON_BTN}><FiX size={18} aria-hidden /></button>
                </div>

                <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-6">
                    {/* Customer (fixed) */}
                    <section className="flex items-center gap-3 p-3 rounded-sm bg-[color:var(--cp-sunken)] border border-[color:var(--cp-border)]">
                        <span aria-hidden className="grid place-items-center flex-none w-10 h-10 rounded-sm bg-[color:var(--cp-soft)] text-[color:var(--cp-primary)] text-sm font-semibold">{initials(label)}</span>
                        <div className="flex-1 min-w-0">
                            <div className="text-sm font-semibold truncate">{label}</div>
                            {party.name && party.number && <div className="text-xs text-[#5b6b86] truncate">{party.number}</div>}
                        </div>
                    </section>

                    <CustomerTierField id="pe-tier" tiers={tiers} tierId={draft.tierId} assignedOn={draft.tierAssignedOn}
                        initial={rule?.tierId ? { tierId: rule.tierId, assignedOn: rule.tierAssignedOn || '' } : undefined}
                        readOnly={!canEditTier}
                        onChange={(v) => edit(d => ({ ...d, ...v }))} />

                    <DiscountRulesFields idPrefix="pe" draft={draft} onChange={fn => edit(d => ({ ...d, ...fn(d) }))}
                        items={items} groups={groups} side="sale" error={error} />

                    {draft.tierId && (
                        <TierOverlapNote draft={draft} tier={tiers.find(t => t.id === draft.tierId)} groupName={groupName} />
                    )}

                    <section className="space-y-3">
                        <div>
                            <label className={CP_LABEL} htmlFor="pe-note">Note (optional)</label>
                            <div className={CP_FIELD}>
                                <input id="pe-note" type="text" value={draft.note} onChange={(e) => edit(d => ({ ...d, note: e.target.value }))}
                                    placeholder="e.g. Dealer rate agreed in Oct…" className={CP_INPUT} autoComplete="off" />
                            </div>
                        </div>
                        <label className="inline-flex items-center gap-2 h-9 text-sm cursor-pointer">
                            <input type="checkbox" checked={draft.isActive} onChange={(e) => edit(d => ({ ...d, isActive: e.target.checked }))} className="w-4 h-4 accent-[color:var(--cp-primary)]" />
                            Active — apply on bills
                        </label>
                    </section>

                    <p className="m-0 text-xs text-[#5b6b86]">
                        Priority: item rule, then category, then “all items”. With a tier too, the bigger discount is used item by item.{' '}
                        {autoApply
                            ? 'Applied automatically when the customer is picked on a bill and replaces the item’s own discount.'
                            : 'Shown as an offer on the order — prices change only when you tap Apply, and replace the item’s own discount.'}
                    </p>
                </div>

                <div className="px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] border-t border-[color:var(--cp-border)]">
                    {error?.id === 'pe-save' && <p role="alert" className="mt-0 mb-2 text-xs text-red-700">{error.message}</p>}
                    <div className="flex items-center gap-2">
                        {canRemove && (
                            <button type="button" onClick={remove} disabled={saving}
                                className="h-10 px-3 -ml-3 rounded-sm text-sm font-medium text-red-700 hover:bg-red-50">
                                {confirmRemove ? 'Tap again to remove' : keepsTier ? 'Remove own discount' : 'Remove pricing'}
                            </button>
                        )}
                        <div className="flex-1" />
                        <button type="button" className={BTN_OUTLINE} onClick={onClose}>Cancel</button>
                        <button type="button" className={BTN_PRIMARY} onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default CustomerPricingEditorModal;
