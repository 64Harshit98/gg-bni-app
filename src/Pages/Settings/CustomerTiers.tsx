import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, deleteField, doc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { FiEdit2, FiPlus, FiUsers, FiX } from 'react-icons/fi';
import { db } from '../../lib/Firebase';
import { Modal } from '../../constants/Modal';
import { Spinner } from '../../constants/Spinner';
import { State } from '../../enums';
import type { CustomerPricingRule, CustomerTier, Item, ItemGroup, TierValidity } from '../../constants/models';
import { CUSTOMER_PRICING_COLLECTION, CUSTOMER_TIERS_COLLECTION } from '../../constants/customerSource';
import DiscountRulesFields from '../../Components/DiscountRulesFields';
import {
    CP_FIELD, CP_INPUT, CP_LABEL, rulesSummary, rulesToDraft, validateRulesDraft, emptyRulesDraft, type RulesDraft,
} from '../../Components/discountRules';
import { hasOwnDiscount, TIER_COLORS, tierAssignmentStatus, validityLabel, withoutTier } from '../../lib/customerTiers';

// Tiers tab of Party pricing: the owner names tiers (Gold, Silver …), sets each one's
// discount and how long it lasts, then assigns customers on the Customers tab. If a
// customer has their own pricing too, the bigger discount is used item by item.

const CARD = 'bg-white border border-[color:var(--cp-border)] rounded-sm shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]';
const BTN_PRIMARY = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm bg-[color:var(--cp-primary)] text-white text-sm font-medium hover:bg-[color:var(--cp-primary-hover)] disabled:opacity-[.45]';
const BTN_OUTLINE = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm border border-[#7a8aa3] bg-white text-sm font-medium text-[#0f172b] hover:bg-[color:var(--cp-sunken)] disabled:opacity-[.45]';
const ICON_BTN = 'inline-grid place-items-center w-9 h-9 rounded-sm text-[#45556c] hover:bg-[color:var(--cp-sunken)]';

interface Draft extends RulesDraft {
    name: string;
    color: string;
    noEnd: boolean;
    validityValue: string;
    validityUnit: TierValidity['unit'];
    isActive: boolean;
    note: string;
}

const emptyDraft = (color: string): Draft => ({
    ...emptyRulesDraft(), name: '', color, noEnd: false, validityValue: '12', validityUnit: 'months', isActive: true, note: '',
});

const tierToDraft = (t: CustomerTier): Draft => ({
    ...rulesToDraft(t),
    name: t.name || '',
    color: t.color || TIER_COLORS[0],
    noEnd: !t.validity,
    validityValue: t.validity ? String(t.validity.value) : '12',
    validityUnit: t.validity?.unit || 'months',
    isActive: t.isActive !== false,
    note: t.note || '',
});

interface Props {
    companyId: string;
    uid: string;
    tiers: CustomerTier[];
    loading: boolean;
    /** Customer pricing docs — for member counts and clearing a deleted tier. */
    rules: CustomerPricingRule[];
    setRules: React.Dispatch<React.SetStateAction<CustomerPricingRule[]>>;
    items: Item[];
    groups: ItemGroup[];
    /** Open the Customers tab filtered to this tier. */
    onShowCustomers: (tierId: string) => void;
}

const CustomerTiers: React.FC<Props> = ({ companyId, uid, tiers, loading, rules, setRules, items, groups, onShowCustomers }) => {
    const [editorOpen, setEditorOpen] = useState(false);
    const [editing, setEditing] = useState<CustomerTier | null>(null);
    const [draft, setDraft] = useState<Draft>(() => emptyDraft(TIER_COLORS[0]));
    const [error, setError] = useState<{ id: string; message: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [modal, setModal] = useState<{ message: string; type: State } | null>(null);
    const [pendingDelete, setPendingDelete] = useState<CustomerTier | null>(null);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const openedDraft = useRef('');

    const groupName = useMemo(() => Object.fromEntries(groups.map(g => [g.id, g.name])), [groups]);
    const itemById = useMemo(() => new Map(items.map(i => [i.id!, i])), [items]);

    /** tierId → customers in it (active / expired). */
    const members = useMemo(() => {
        const out = new Map<string, { active: number; expired: number }>();
        const byId = new Map(tiers.map(t => [t.id, t]));
        for (const r of rules) {
            if (!r.tierId) continue;
            const t = byId.get(r.tierId);
            if (!t) continue;
            const c = out.get(t.id) ?? { active: 0, expired: 0 };
            if (tierAssignmentStatus(r, t).state === 'expired') c.expired += 1; else c.active += 1;
            out.set(t.id, c);
        }
        return out;
    }, [rules, tiers]);

    const open = (t: CustomerTier | null) => {
        const d = t ? tierToDraft(t) : emptyDraft(TIER_COLORS[tiers.length % TIER_COLORS.length]);
        openedDraft.current = JSON.stringify(d);
        setEditing(t); setDraft(d); setError(null); setEditorOpen(true);
        requestAnimationFrame(() => document.getElementById('tr-name')?.focus());
    };
    const close = () => { setEditorOpen(false); setConfirmDiscard(false); setError(null); };
    const requestClose = () => {
        if (JSON.stringify(draft) !== openedDraft.current) setConfirmDiscard(true);
        else close();
    };

    useEffect(() => {
        if (!editorOpen || confirmDiscard || pendingDelete) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); requestClose(); } };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    });

    const edit = (fn: (d: Draft) => Draft) => { setError(null); setDraft(fn); };
    const fail = (id: string, message: string) => {
        setError({ id, message });
        requestAnimationFrame(() => document.getElementById(id)?.focus());
    };

    const save = async () => {
        const name = draft.name.trim();
        if (!name) return fail('tr-name', 'Give the tier a name, e.g. Gold.');
        if (tiers.some(t => t.id !== editing?.id && t.name.trim().toLowerCase() === name.toLowerCase())) {
            return fail('tr-name', `There is already a tier called ${name}.`);
        }
        let validity: TierValidity | null = null;
        if (!draft.noEnd) {
            const n = Number(draft.validityValue);
            if (!Number.isInteger(n) || n <= 0) return fail('tr-validity', 'Enter how long it lasts, e.g. 6.');
            if ((draft.validityUnit === 'months' && n > 120) || (draft.validityUnit === 'days' && n > 3650)) {
                return fail('tr-validity', 'That is longer than 10 years — choose No end instead.');
            }
            validity = { value: n, unit: draft.validityUnit };
        }
        const res = validateRulesDraft(draft, { idPrefix: 'tr', groupName, itemById });
        if (!res.ok) return fail(res.id, res.message);
        if (!hasOwnDiscount(res)) return fail('tr-default', 'Set a discount on all items, a category or an item.');

        const ref = editing
            ? doc(db, 'companies', companyId, CUSTOMER_TIERS_COLLECTION, editing.id)
            : doc(collection(db, 'companies', companyId, CUSTOMER_TIERS_COLLECTION));
        const tier: CustomerTier = {
            id: ref.id,
            name,
            color: draft.color,
            isActive: draft.isActive,
            defaultDiscountPct: res.defaultDiscountPct,
            categoryDiscounts: res.categoryDiscounts,
            itemOverrides: res.itemOverrides,
            validity,
            note: draft.note.trim(),
            updatedBy: uid,
        };
        setSaving(true);
        try {
            await setDoc(ref, { ...tier, updatedAt: serverTimestamp() });
            close();
        } catch (e) {
            console.error(e);
            setError({ id: 'tr-save', message: 'Could not save. Check your connection and try again.' });
        } finally {
            setSaving(false);
        }
    };

    const toggleActive = async (t: CustomerTier) => {
        try {
            await setDoc(doc(db, 'companies', companyId, CUSTOMER_TIERS_COLLECTION, t.id),
                { isActive: !t.isActive, updatedAt: serverTimestamp(), updatedBy: uid }, { merge: true });
        } catch (e) {
            console.error(e);
            setModal({ message: 'Could not update. Please try again.', type: State.ERROR });
        }
    };

    /** Deletes the tier and takes it off every customer (a doc that only held the tier goes too). */
    const confirmDelete = async () => {
        const t = pendingDelete;
        setPendingDelete(null);
        if (!t) return;
        const inTier = rules.filter(r => r.tierId === t.id);
        type Op = { id: string; drop: boolean };
        const ops: Op[] = inTier.map(r => ({ id: r.customerId, drop: !hasOwnDiscount(r) }));
        try {
            // Customers first, then the tier: a half-done delete leaves an unused tier, never a dangling id
            for (let i = 0; i < ops.length; i += 450) {
                const batch = writeBatch(db);
                ops.slice(i, i + 450).forEach(op => {
                    const ref = doc(db, 'companies', companyId, CUSTOMER_PRICING_COLLECTION, op.id);
                    if (op.drop) batch.delete(ref);
                    else batch.set(ref, { tierId: deleteField(), tierAssignedOn: deleteField(), updatedAt: serverTimestamp(), updatedBy: uid }, { merge: true });
                });
                await batch.commit();
            }
            const batch = writeBatch(db);
            batch.delete(doc(db, 'companies', companyId, CUSTOMER_TIERS_COLLECTION, t.id));
            await batch.commit();
            const dropped = new Set(ops.filter(o => o.drop).map(o => o.id));
            setRules(prev => prev
                .filter(r => !dropped.has(r.customerId))
                .map(r => (r.tierId === t.id ? withoutTier(r) : r)));
            if (editorOpen) close();
        } catch (e) {
            console.error(e);
            setModal({ message: 'Could not delete the tier. Please try again.', type: State.ERROR });
        }
    };

    const renderEditor = () => !editorOpen ? null : (
        <div className="fixed inset-0 z-[200] flex items-end md:items-center justify-center bg-[#020618]/45 md:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose(); }}>
            <div role="dialog" aria-modal="true" aria-labelledby="tr-title"
                className="w-full md:max-w-2xl max-h-[92dvh] flex flex-col bg-white rounded-t-sm md:rounded-sm border border-[color:var(--cp-border)] shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)]">
                <div className="flex items-center gap-3 px-5 py-4 border-b border-[color:var(--cp-border)]">
                    <h2 id="tr-title" className="m-0 flex-1 text-lg font-semibold">{editing ? `Edit ${editing.name}` : 'New tier'}</h2>
                    <button type="button" aria-label="Close" onClick={requestClose} className={ICON_BTN}><FiX size={18} aria-hidden /></button>
                </div>

                <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-6">
                    <section className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-3">
                        <div>
                            <label className={CP_LABEL} htmlFor="tr-name">Tier name</label>
                            <div className={CP_FIELD}>
                                <input id="tr-name" type="text" value={draft.name} maxLength={30}
                                    {...(error?.id === 'tr-name' ? { 'aria-invalid': true, 'aria-describedby': 'tr-name-err' } : {})}
                                    onChange={(e) => edit(d => ({ ...d, name: e.target.value }))}
                                    placeholder="e.g. Gold" className={CP_INPUT} autoComplete="off" />
                            </div>
                            {error?.id === 'tr-name' && <p id="tr-name-err" role="alert" className="mt-1.5 mb-0 text-xs text-red-700">{error.message}</p>}
                        </div>
                        <div>
                            <span className={CP_LABEL}>Colour</span>
                            <div role="radiogroup" aria-label="Tier colour" className="flex items-center gap-1.5 h-10">
                                {TIER_COLORS.map(c => (
                                    <button key={c} type="button" role="radio" aria-checked={draft.color === c} aria-label={c}
                                        onClick={() => edit(d => ({ ...d, color: c }))}
                                        className={`w-7 h-7 rounded-full border-2 ${draft.color === c ? 'border-[#0f172b]' : 'border-transparent'}`}
                                        style={{ background: c }} />
                                ))}
                            </div>
                        </div>
                    </section>

                    <section>
                        <span className={CP_LABEL}>Valid for</span>
                        <div className="flex flex-wrap items-center gap-2">
                            <div className={`${CP_FIELD} w-[90px]`}>
                                <input id="tr-validity" type="text" inputMode="numeric" value={draft.noEnd ? '' : draft.validityValue} disabled={draft.noEnd}
                                    aria-label="How long the tier lasts"
                                    {...(error?.id === 'tr-validity' ? { 'aria-invalid': true, 'aria-describedby': 'tr-validity-err' } : {})}
                                    onChange={(e) => /^\d*$/.test(e.target.value) && edit(d => ({ ...d, validityValue: e.target.value }))}
                                    placeholder={draft.noEnd ? '—' : '12'} className={`${CP_INPUT} tabular-nums`} />
                            </div>
                            <select value={draft.validityUnit} disabled={draft.noEnd} aria-label="Days or months"
                                onChange={(e) => edit(d => ({ ...d, validityUnit: e.target.value as TierValidity['unit'] }))}
                                className="h-10 px-2 rounded-sm border border-[#7a8aa3] bg-white text-sm text-[#0f172b] disabled:opacity-50">
                                <option value="months">months</option>
                                <option value="days">days</option>
                            </select>
                            <label className="inline-flex items-center gap-2 h-10 px-1 text-sm cursor-pointer">
                                <input type="checkbox" checked={draft.noEnd} onChange={(e) => edit(d => ({ ...d, noEnd: e.target.checked }))}
                                    className="w-4 h-4 accent-[color:var(--cp-primary)]" />
                                No end
                            </label>
                        </div>
                        {error?.id === 'tr-validity' && <p id="tr-validity-err" role="alert" className="mt-1.5 mb-0 text-xs text-red-700">{error.message}</p>}
                        <p className="mt-1.5 mb-0 text-xs text-[#5b6b86]">
                            Counted from the day a customer is put in this tier. Changing it later updates every customer in the tier.
                        </p>
                    </section>

                    <DiscountRulesFields idPrefix="tr" draft={draft} onChange={fn => edit(d => ({ ...d, ...fn(d) }))}
                        items={items} groups={groups} side="sale" error={error} />

                    <section className="space-y-3">
                        <div>
                            <label className={CP_LABEL} htmlFor="tr-note">Note (optional)</label>
                            <div className={CP_FIELD}>
                                <input id="tr-note" type="text" value={draft.note} onChange={(e) => edit(d => ({ ...d, note: e.target.value }))}
                                    placeholder="e.g. Customers buying ₹50,000+ a year" className={CP_INPUT} autoComplete="off" />
                            </div>
                        </div>
                        <label className="inline-flex items-center gap-2 h-9 text-sm cursor-pointer">
                            <input type="checkbox" checked={draft.isActive} onChange={(e) => edit(d => ({ ...d, isActive: e.target.checked }))} className="w-4 h-4 accent-[color:var(--cp-primary)]" />
                            Active — apply on bills
                        </label>
                    </section>
                </div>

                <div className="px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] border-t border-[color:var(--cp-border)]">
                    {error?.id === 'tr-save' && <p role="alert" className="mt-0 mb-2 text-xs text-red-700">{error.message}</p>}
                    <div className="flex items-center gap-2">
                        {editing && (
                            <button type="button" onClick={() => setPendingDelete(editing)}
                                className="h-10 px-3 -ml-3 rounded-sm text-sm font-medium text-red-700 hover:bg-red-50">
                                Delete tier
                            </button>
                        )}
                        <div className="flex-1" />
                        <button type="button" className={BTN_OUTLINE} onClick={requestClose}>Cancel</button>
                        <button type="button" className={BTN_PRIMARY} onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
                    </div>
                </div>
            </div>
        </div>
    );

    const deleteCount = pendingDelete ? rules.filter(r => r.tierId === pendingDelete.id).length : 0;

    return (
        <div className="min-w-0">
            {modal && <Modal message={modal.message} onClose={() => setModal(null)} type={modal.type} />}
            {confirmDiscard && (
                <Modal message="Discard your changes? What you entered will be lost."
                    onClose={() => setConfirmDiscard(false)} onConfirm={close} showConfirmButton type={State.INFO} />
            )}
            {pendingDelete && (
                <Modal
                    message={`Delete the ${pendingDelete.name} tier?${deleteCount ? ` ${deleteCount} ${deleteCount === 1 ? 'customer' : 'customers'} will lose it (their own pricing stays).` : ''} Bills already saved are not changed.`}
                    onClose={() => setPendingDelete(null)} onConfirm={confirmDelete} showConfirmButton type={State.INFO} />
            )}

            <div className="flex flex-wrap items-center gap-3 mb-3">
                <p className="m-0 flex-1 min-w-[220px] text-sm text-[#45556c]">
                    Set a discount and how long it lasts for each tier, then put customers in a tier on the Customers tab. If a customer also has their own discount, the bigger one is used on each item.
                </p>
                <button type="button" className={BTN_PRIMARY} onClick={() => open(null)}><FiPlus size={16} aria-hidden /> New tier</button>
            </div>

            {loading ? (
                <div role="status" aria-live="polite" className="py-10 flex justify-center">
                    <Spinner />
                    <span className="sr-only">Loading…</span>
                </div>
            ) : tiers.length === 0 ? (
                <div className={`${CARD} p-8 text-center`}>
                    <p className="m-0 text-sm font-medium">No tiers yet</p>
                    <p className="mt-1 mb-4 text-sm text-[#5b6b86]">Create tiers like Silver 5%, Gold 10% for 12 months, then assign them to customers.</p>
                    <button type="button" className={BTN_PRIMARY} onClick={() => open(null)}><FiPlus size={16} aria-hidden /> New tier</button>
                </div>
            ) : (
                <ul className="m-0 p-0 list-none grid gap-3 md:grid-cols-2">
                    {tiers.map(t => {
                        const m = members.get(t.id) ?? { active: 0, expired: 0 };
                        const total = m.active + m.expired;
                        return (
                            <li key={t.id} className={`${CARD} p-4 flex flex-col gap-3`}>
                                <div className="flex items-start gap-3">
                                    <span aria-hidden className="flex-none mt-1 w-3 h-3 rounded-full" style={{ background: t.color }} />
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="text-base font-semibold truncate">{t.name}</span>
                                            {!t.isActive && <span className="px-1.5 py-0.5 rounded-sm bg-[#fff3dd] text-[#bb4d00] text-[11px] font-medium">Paused</span>}
                                        </div>
                                        <div className="text-sm text-[#45556c]">{rulesSummary(t) || 'No discount'}</div>
                                        <div className="text-xs text-[#5b6b86]">Valid for {validityLabel(t.validity).toLowerCase()}</div>
                                    </div>
                                    <button type="button" aria-label={`Edit ${t.name}`} className={ICON_BTN} onClick={() => open(t)}>
                                        <FiEdit2 size={16} aria-hidden />
                                    </button>
                                </div>
                                <div className="flex items-center gap-2 pt-3 border-t border-[color:var(--cp-border)]">
                                    <button type="button" onClick={() => onShowCustomers(t.id)} disabled={total === 0}
                                        className="inline-flex items-center gap-1.5 h-9 px-2 -ml-2 rounded-sm text-sm font-medium text-[color:var(--cp-primary)] hover:bg-[color:var(--cp-soft)] disabled:text-[#5b6b86] disabled:hover:bg-transparent">
                                        <FiUsers size={15} aria-hidden />
                                        {total === 0 ? 'No customers yet' : `${total} ${total === 1 ? 'customer' : 'customers'}`}
                                        {m.expired > 0 && <span className="font-normal text-[#bb4d00]">· {m.expired} expired</span>}
                                    </button>
                                    <div className="flex-1" />
                                    <label className="inline-flex items-center gap-1.5 h-9 px-2 rounded-sm text-xs text-[#45556c] cursor-pointer hover:bg-[color:var(--cp-sunken)]">
                                        <input type="checkbox" checked={t.isActive} onChange={() => toggleActive(t)} className="w-4 h-4 accent-[color:var(--cp-primary)]"
                                            aria-label={`${t.name} tier active`} />
                                        <span aria-hidden>Active</span>
                                    </label>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            {renderEditor()}
        </div>
    );
};

export default CustomerTiers;
