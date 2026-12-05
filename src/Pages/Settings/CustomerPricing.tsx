import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { collection, deleteField, doc, getDocs, onSnapshot, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { FiCheck, FiEdit2, FiInfo, FiPlus, FiSearch, FiX } from 'react-icons/fi';
import { db } from '../../lib/Firebase';
import { useAuth } from '../../context/auth-context';
import { usePurchaseSettings, useSalesSettings } from '../../context/SettingsContext';
import { useWhatsappProvider } from '../Additional/Whatsapp/useWhatsappProvider';
import BackButton from '../../Components/BackButton';
import { Modal } from '../../constants/Modal';
import { Spinner } from '../../constants/Spinner';
import { State } from '../../enums';
import type { CustomerPricingRule, CustomerTier, Item, ItemGroup } from '../../constants/models';
import { CUSTOMER_PRICING_COLLECTION, SUPPLIER_PRICING_COLLECTION, getPartyDocId } from '../../constants/customerSource';
import { getItemGroupsByCompany, getItemsByCompany } from '../../lib/ItemsFirebase';
import { searchParties, type PartyHit } from '../../lib/partySearch';
import DiscountRulesFields from '../../Components/DiscountRulesFields';
import TierOverlapNote from '../../Components/TierOverlapNote';
import { CP_THEMES, rulesSummary, rulesToDraft, validateRulesDraft, type RulesDraft } from '../../Components/discountRules';
import CustomerTierField from '../../Components/CustomerTierField';
import { useCustomerTiers } from '../hooks/useCustomerTiers';
import { formatTierDate, hasOwnDiscount, hasPricing, tierAssignmentStatus, TIER_OTP_ENABLED, todayLocal, withoutTier } from '../../lib/customerTiers';
import CustomerTiers from './CustomerTiers';

// Owner sets each customer's (Sale tab) or supplier's (Purchase tab) agreed discount
// here — Busy-style party-wise discount structure, without party groups. Every existing
// party is listed with a quick "% on all items" box; the editor adds category and item
// rules. On the bill the party's price is applied automatically to matching lines and
// replaces the item's own discount. Customers can also be put in a tier (Tiers tab):
// where the customer also has their own rule, the bigger discount is used item by item.

const FIELD = 'flex items-center gap-2 h-10 px-3 rounded-sm border border-[#7a8aa3] bg-white text-[#5b6b86] focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[color:var(--cp-primary)]';
const INPUT = 'flex-1 min-w-0 border-0 outline-none bg-transparent text-sm text-[#0f172b] placeholder:text-[#5b6b86]';
const LABEL = 'block mb-1.5 text-[11px] font-semibold tracking-[.08em] uppercase text-[#5b6b86]';
const CARD = 'bg-white border border-[color:var(--cp-border)] rounded-sm shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)]';
const BTN_PRIMARY = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm bg-[color:var(--cp-primary)] text-white text-sm font-medium hover:bg-[color:var(--cp-primary-hover)] disabled:opacity-[.45]';
const BTN_OUTLINE = 'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-sm border border-[#7a8aa3] bg-white text-sm font-medium text-[#0f172b] hover:bg-[color:var(--cp-sunken)] disabled:opacity-[.45]';
const ICON_BTN = 'inline-grid place-items-center w-9 h-9 rounded-sm text-[#45556c] hover:bg-[color:var(--cp-sunken)]';
const PAGE = 50;

// Same page, two themes: POS = blue, Catalogue = orange (SELLAR catalogue tokens)
const THEMES = CP_THEMES;

interface Party { id: string; name: string; number: string }
interface Row extends Party { rule: CustomerPricingRule | null }
type Filter = 'all' | 'with' | 'paused' | 'without';
type RowStatus = 'saving' | 'saved' | 'error';

interface Draft extends RulesDraft {
    customerName: string;
    customerNumber: string;
    isActive: boolean;
    note: string;
    tierId: string;          // '' = no tier (customers only)
    tierAssignedOn: string;
}

const emptyDraft = (): Draft => ({
    customerName: '', customerNumber: '', isActive: true, defaultDiscountPct: '',
    categories: [], items: [], note: '', tierId: '', tierAssignedOn: '',
});

const ruleToDraft = (r: CustomerPricingRule): Draft => ({
    ...rulesToDraft(r),
    customerName: r.customerName || '',
    customerNumber: r.customerNumber || '',
    isActive: r.isActive !== false,
    note: r.note || '',
    tierId: r.tierId || '',
    tierAssignedOn: r.tierAssignedOn || '',
});

/** Own discount or a tier — anything that makes the party's doc worth keeping. */
const hasDiscount = (r: CustomerPricingRule | null | undefined): r is CustomerPricingRule => hasPricing(r);

const statusOf = (r: Row): Exclude<Filter, 'all'> =>
    !hasDiscount(r.rule) ? 'without' : r.rule.isActive ? 'with' : 'paused';

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
const initials = (s: string) => s.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '#';
const DECIMAL = /^\d*\.?\d*$/;
const TIER_EXPIRED = '__expired';
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

const CustomerPricing: React.FC = () => {
    const { currentUser } = useAuth();
    const companyId = currentUser?.companyId;
    const uid = currentUser?.uid || '';
    const { salesSettings } = useSalesSettings();
    const { purchaseSettings } = usePurchaseSettings();

    // Sale = customer-wise discounts, Purchase = supplier-wise discounts (same rule shape).
    // Kept in the URL (?side=purchase) so a reload or a shared link opens the same tab.
    const [searchParams, setSearchParams] = useSearchParams();
    // Opened from Catalogue settings: customers only, reads the catalogue's own setting
    const isCatalogue = useLocation().pathname.startsWith('/catalogue-home');
    // Tiers tab (?side=tiers) manages customer tiers; party logic below runs as the Sale side.
    const tab: 'sale' | 'purchase' | 'tiers' = searchParams.get('side') === 'tiers'
        ? 'tiers'
        : !isCatalogue && searchParams.get('side') === 'purchase' ? 'purchase' : 'sale';
    const side: 'sale' | 'purchase' = tab === 'purchase' ? 'purchase' : 'sale';
    const COLL = side === 'sale' ? CUSTOMER_PRICING_COLLECTION : SUPPLIER_PRICING_COLLECTION;
    const PARTY_COLL = side === 'sale' ? 'customers' : 'suppliers';
    const party = side === 'sale' ? 'customer' : 'supplier';
    const Party = side === 'sale' ? 'Customer' : 'Supplier';
    const partiesWord = side === 'sale' ? 'customers' : 'suppliers';

    // undefined = not loaded yet, null = doc missing
    const [catSettings, setCatSettings] = useState<any | null | undefined>(undefined);
    useEffect(() => {
        if (!isCatalogue || !companyId) return;
        return onSnapshot(
            doc(db, 'companies', companyId, 'settings', 'catalogue-sales-settings'),
            snap => setCatSettings(snap.exists() ? snap.data() : null),
            err => console.error(err)
        );
    }, [isCatalogue, companyId]);

    const featureOn = isCatalogue
        ? !!catSettings?.enableCustomerPricing
        : side === 'sale' ? !!salesSettings?.enableCustomerPricing : !!purchaseSettings?.enableSupplierPricing;
    const settingsKnown = isCatalogue
        ? catSettings !== undefined
        : side === 'sale' ? !!salesSettings : !!purchaseSettings;

    const [rules, setRules] = useState<CustomerPricingRule[]>([]);
    const [parties, setParties] = useState<Party[]>([]);
    const partyCache = useRef<Partial<Record<'sale' | 'purchase', Party[]>>>({});
    const [items, setItems] = useState<Item[]>([]);
    const [groups, setGroups] = useState<ItemGroup[]>([]);
    const [loadingRules, setLoadingRules] = useState(true);
    const [loadingParties, setLoadingParties] = useState(true);
    const { tiers, tierById, loading: loadingTiers } = useCustomerTiers(companyId, side === 'sale');
    const [tierFilter, setTierFilter] = useState('');      // '' | tierId | TIER_EXPIRED
    const [bulkTier, setBulkTier] = useState('');
    const [modal, setModal] = useState<{ message: string; type: State } | null>(null);
    const [pendingDelete, setPendingDelete] = useState<CustomerPricingRule | null>(null);
    const [pendingBulkRemove, setPendingBulkRemove] = useState(false);
    const [turningOn, setTurningOn] = useState(false);

    // List
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<Filter>('all');
    const [limitN, setLimitN] = useState(PAGE);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [quick, setQuick] = useState<Record<string, string>>({});       // "% on all items" being typed
    const [rowStatus, setRowStatus] = useState<Record<string, RowStatus>>({});
    const [bulkPct, setBulkPct] = useState('');
    const [announce, setAnnounce] = useState('');
    const statusTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

    // Editor
    const [editorOpen, setEditorOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);   // rule being edited
    const [targetId, setTargetId] = useState<string | null>(null);     // party doc the rule is for
    const [partyLocked, setPartyLocked] = useState(false);
    const [canChangeParty, setCanChangeParty] = useState(true);
    const [draft, setDraft] = useState<Draft>(emptyDraft);
    const [saving, setSaving] = useState(false);
    const [partyHits, setPartyHits] = useState<PartyHit[]>([]);
    const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [formError, setFormError] = useState<{ id: string; message: string } | null>(null);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const openedDraft = useRef('');
    const openerRef = useRef<HTMLElement | null>(null);
    const dialogRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const timers = statusTimers.current;
        return () => timers.forEach(clearTimeout);
    }, []);

    // ───────────────────────── Data ─────────────────────────
    useEffect(() => {
        if (!companyId) return;
        let cancelled = false;
        Promise.all([getItemsByCompany(companyId), getItemGroupsByCompany(companyId)])
            .then(([its, grps]) => {
                if (cancelled) return;
                setItems(its.filter(i => !i.isDeleted));
                setGroups(grps);
            })
            .catch(err => console.error(err));
        return () => { cancelled = true; };
    }, [companyId]);

    useEffect(() => {
        if (!companyId) return;
        let cancelled = false;
        setLoadingRules(true);
        setRules([]);
        getDocs(collection(db, 'companies', companyId, COLL))
            .then(snap => {
                if (!cancelled) setRules(snap.docs.map(d => ({ ...(d.data() as CustomerPricingRule), customerId: d.id })));
            })
            .catch(err => {
                console.error(err);
                if (!cancelled) setModal({ message: 'Could not load party pricing. Check your connection and reload.', type: State.ERROR });
            })
            .finally(() => { if (!cancelled) setLoadingRules(false); });
        return () => { cancelled = true; };
    }, [companyId, COLL]);

    // Every saved customer / supplier, so a discount can be set without searching first.
    useEffect(() => {
        if (!companyId) return;
        const cached = partyCache.current[side];
        if (cached) { setParties(cached); setLoadingParties(false); return; }
        let cancelled = false;
        setLoadingParties(true);
        setParties([]);
        getDocs(collection(db, 'companies', companyId, PARTY_COLL))
            .then(snap => {
                if (cancelled) return;
                const list = snap.docs
                    .map(d => {
                        const data = d.data();
                        return { id: d.id, name: String(data.name || '').trim(), number: String(data.number || '').trim() };
                    })
                    .filter(p => p.name || p.number);
                partyCache.current[side] = list;
                setParties(list);
            })
            .catch(err => console.error('Party list load failed', err))
            .finally(() => { if (!cancelled) setLoadingParties(false); });
        return () => { cancelled = true; };
    }, [companyId, side, PARTY_COLL]);

    const groupName = useMemo(() => Object.fromEntries(groups.map(g => [g.id, g.name])), [groups]);
    const itemById = useMemo(() => new Map(items.map(i => [i.id!, i])), [items]);

    /** Tier of a row on the Sale side, with its state today. */
    const tierOf = useCallback((r: CustomerPricingRule | null | undefined) => {
        if (side !== 'sale' || !r?.tierId) return null;
        const t = tierById.get(r.tierId);
        if (!t) return null;
        return { tier: t, ...tierAssignmentStatus(r, t) };
    }, [side, tierById]);

        const summary = useCallback((r: CustomerPricingRule) => {
        const own = rulesSummary(r);
        const t = tierOf(r);
        if (!t) return own || 'No discount';
        return [`${t.tier.name} tier`, own].filter(Boolean).join(' · ');
    }, [tierOf]);

    /**
     * "% on all items" the bill really uses for a row: the bigger of own and active tier
     * (own wins a tie, same as tierOverlap). fromTier = the tier's % is the one in use.
     */
    const effectiveDefault = useCallback((r: Row) => {
        const own = Number(r.rule?.defaultDiscountPct) || 0;
        const t = tierOf(r.rule);
        const tierPct = t && t.state === 'active' && t.tier.isActive && r.rule?.isActive
            ? Number(t.tier.defaultDiscountPct) || 0
            : 0;
        return tierPct > own
            ? { pct: tierPct, own, fromTier: true, tierName: t!.tier.name }
            : { pct: own, own, fromTier: false, tierName: '' };
    }, [tierOf]);

    const ruleById = useMemo(() => new Map(rules.map(r => [r.customerId, r])), [rules]);
    const partyIds = useMemo(() => new Set(parties.map(p => p.id)), [parties]);

    /** Parties + rules for parties that aren't in the master (e.g. added by name only). */
    const rows = useMemo<Row[]>(() => {
        const out: Row[] = parties.map(p => ({ ...p, rule: ruleById.get(p.id) ?? null }));
        for (const r of rules) {
            if (!partyIds.has(r.customerId)) out.push({ id: r.customerId, name: r.customerName, number: r.customerNumber, rule: r });
        }
        const rank = (r: Row) => ({ with: 0, paused: 1, without: 2 })[statusOf(r)];
        return out.sort((a, b) => rank(a) - rank(b) || (a.name || a.number).localeCompare(b.name || b.number));
    }, [parties, rules, ruleById, partyIds]);

    const searched = useMemo(() => {
        const q = query.trim().toLowerCase();
        const digits = q.replace(/\D/g, '');
        const byTier = side === 'sale' && tierFilter
            ? rows.filter(r => {
                const t = tierOf(r.rule);
                return tierFilter === TIER_EXPIRED ? t?.state === 'expired' : r.rule?.tierId === tierFilter;
            })
            : rows;
        if (!q) return byTier;
        return byTier.filter(r => r.name.toLowerCase().includes(q) || (digits.length > 0 && r.number.includes(digits)));
    }, [rows, query, side, tierFilter, tierOf]);

    const counts = useMemo(() => {
        const c = { all: searched.length, with: 0, paused: 0, without: 0 };
        searched.forEach(r => { c[statusOf(r)] += 1; });
        return c;
    }, [searched]);

    const shown = useMemo(() => (filter === 'all' ? searched : searched.filter(r => statusOf(r) === filter)), [searched, filter]);
    const visible = shown.slice(0, limitN);
    const selectedRows = rows.filter(r => selected.has(r.id));
    const allVisibleSelected = visible.length > 0 && visible.every(r => selected.has(r.id));
    const someVisibleSelected = visible.some(r => selected.has(r.id));

    const copySources = useMemo(
        () => rules.filter(r => r.customerId !== (editingId ?? targetId) && hasOwnDiscount(r))
            .sort((a, b) => (a.customerName || a.customerNumber).localeCompare(b.customerName || b.customerNumber)),
        [rules, editingId, targetId]);

    // ───────────────────────── List actions ─────────────────────────
    const switchSide = (v: 'sale' | 'purchase' | 'tiers', keepTierFilter = false) => {
        if (v === tab) return;
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (v === 'sale') next.delete('side'); else next.set('side', v);
            return next;
        }, { replace: true });
        setQuery(''); setFilter('all'); setLimitN(PAGE); setSelected(new Set()); setQuick({}); setBulkPct(''); setBulkTier('');
        if (!keepTierFilter) setTierFilter('');
    };
    /** Tiers tab → "N customers": the Customers tab filtered to that tier. */
    const showTierCustomers = (tierId: string) => {
        setTierFilter(tierId);
        switchSide('sale', true);
    };

    const markStatus = (ids: string[], s: RowStatus) => {
        setRowStatus(prev => ({ ...prev, ...Object.fromEntries(ids.map(i => [i, s])) }));
        if (s === 'saving') return;
        statusTimers.current.push(setTimeout(() => {
            setRowStatus(prev => {
                const next = { ...prev };
                ids.forEach(i => { if (next[i] === s) delete next[i]; });
                return next;
            });
        }, 1600));
    };

    const newRule = (p: Party): CustomerPricingRule => ({
        customerId: p.id, customerName: p.name, customerNumber: p.number, isActive: true,
        defaultDiscountPct: 0, categoryDiscounts: {}, itemOverrides: {}, note: '', updatedBy: uid,
    });

    /**
     * Sets "% on all items" for one or many parties in one write. Creates the rule when
     * the party has none; removes a rule that ends up with no discount at all.
     */
    const saveDefaults = async (targets: Row[], pct: number) => {
        if (!companyId || targets.length === 0) return false;
        const ids = targets.map(t => t.id);
        const before = rules;
        const next = new Map(ruleById);
        type Op = { kind: 'set' | 'merge' | 'delete'; id: string; data?: Record<string, unknown> };
        const ops: Op[] = [];
        for (const t of targets) {
            const updated = { ...(t.rule ?? newRule(t)), defaultDiscountPct: pct };
            if (!hasDiscount(updated)) {
                if (t.rule) { ops.push({ kind: 'delete', id: t.id }); next.delete(t.id); }
                continue;
            }
            ops.push(t.rule
                ? { kind: 'merge', id: t.id, data: { defaultDiscountPct: pct, updatedAt: serverTimestamp(), updatedBy: uid } }
                : { kind: 'set', id: t.id, data: { ...updated, updatedAt: serverTimestamp() } });
            next.set(t.id, updated);
        }
        if (ops.length === 0) return true;
        markStatus(ids, 'saving');
        setRules([...next.values()]);
        try {
            for (let i = 0; i < ops.length; i += 450) {
                const batch = writeBatch(db);
                ops.slice(i, i + 450).forEach(op => {
                    const ref = doc(db, 'companies', companyId, COLL, op.id);
                    if (op.kind === 'delete') batch.delete(ref);
                    else if (op.kind === 'merge') batch.set(ref, op.data!, { merge: true });
                    else batch.set(ref, op.data!);
                });
                await batch.commit();
            }
            markStatus(ids, 'saved');
            setAnnounce(targets.length === 1
                ? `Saved ${pct}% for ${targets[0].name || targets[0].number}`
                : `Saved ${pct}% for ${targets.length} ${partiesWord}`);
            return true;
        } catch (e) {
            console.error(e);
            setRules(before);
            markStatus(ids, 'error');
            setModal({ message: 'Could not save the discount. Check your connection and try again.', type: State.ERROR });
            return false;
        }
    };

        const quickValue = (r: Row) => {
        if (quick[r.id] !== undefined) return quick[r.id];   // user is typing
        const { pct } = effectiveDefault(r);
        return pct ? String(pct) : '';
    };
    const clearQuick = (id: string) => setQuick(q => { const n = { ...q }; delete n[id]; return n; });
    const commitQuick = (r: Row) => {
        const text = quick[r.id];
        if (text === undefined) return;
        clearQuick(r.id);
        const v = text.trim() === '' ? 0 : Number(text);
        if (!Number.isFinite(v) || v < 0 || v > 100) {
            markStatus([r.id], 'error');
            setAnnounce('Enter a discount up to 100%.');
            return;
        }
        if (v === (r.rule?.defaultDiscountPct || 0)) return;
        void saveDefaults([r], v);
    };

    const toggleActive = async (rule: CustomerPricingRule) => {
        if (!companyId) return;
        const next = { ...rule, isActive: !rule.isActive };
        setRules(prev => prev.map(x => (x.customerId === rule.customerId ? next : x)));
        try {
            await setDoc(doc(db, 'companies', companyId, COLL, rule.customerId),
                { isActive: next.isActive, updatedAt: serverTimestamp(), updatedBy: uid }, { merge: true });
        } catch (e) {
            console.error(e);
            setRules(prev => prev.map(x => (x.customerId === rule.customerId ? rule : x)));
            setModal({ message: 'Could not update. Please try again.', type: State.ERROR });
        }
    };

    const deleteRules = async (ids: string[]) => {
        if (!companyId || ids.length === 0) return false;
        const before = rules;
        setRules(prev => prev.filter(x => !ids.includes(x.customerId)));
        try {
            for (let i = 0; i < ids.length; i += 450) {
                const batch = writeBatch(db);
                ids.slice(i, i + 450).forEach(id => batch.delete(doc(db, 'companies', companyId, COLL, id)));
                await batch.commit();
            }
            return true;
        } catch (e) {
            console.error(e);
            setRules(before);
            setModal({ message: 'Could not remove. Please try again.', type: State.ERROR });
            return false;
        }
    };

    const applyBulk = async () => {
        const v = num(bulkPct);
        if (!Number.isFinite(v) || v <= 0 || v > 100) {
            setAnnounce('Enter a discount more than 0 and up to 100%.');
            document.getElementById('cp-bulk')?.focus();
            return;
        }
        if (await saveDefaults(selectedRows, v)) { setSelected(new Set()); setBulkPct(''); }
    };

    /**
     * Puts the selected customers in a tier from today (tierId) or takes them out (null).
     * A doc that only held the tier is removed.
     */
    const assignTier = async (targets: Row[], tierId: string | null) => {
        if (!companyId || targets.length === 0) return;
        const today = todayLocal();
        const before = rules;
        const next = new Map(ruleById);
        type Op = { kind: 'set' | 'merge' | 'delete'; id: string; data?: Record<string, unknown> };
        const ops: Op[] = [];
        for (const t of targets) {
            if (tierId) {
                const updated = { ...(t.rule ?? newRule(t)), tierId, tierAssignedOn: today };
                ops.push(t.rule
                    ? { kind: 'merge', id: t.id, data: { tierId, tierAssignedOn: today, updatedAt: serverTimestamp(), updatedBy: uid } }
                    : { kind: 'set', id: t.id, data: { ...updated, updatedAt: serverTimestamp() } });
                next.set(t.id, updated);
            } else if (t.rule?.tierId) {
                const rest = withoutTier(t.rule);
                if (hasOwnDiscount(rest)) {
                    ops.push({ kind: 'merge', id: t.id, data: { tierId: deleteField(), tierAssignedOn: deleteField(), updatedAt: serverTimestamp(), updatedBy: uid } });
                    next.set(t.id, rest);
                } else {
                    ops.push({ kind: 'delete', id: t.id });
                    next.delete(t.id);
                }
            }
        }
        if (ops.length === 0) return;
        const ids = ops.map(o => o.id);
        markStatus(ids, 'saving');
        setRules([...next.values()]);
        try {
            for (let i = 0; i < ops.length; i += 450) {
                const batch = writeBatch(db);
                ops.slice(i, i + 450).forEach(op => {
                    const ref = doc(db, 'companies', companyId, COLL, op.id);
                    if (op.kind === 'delete') batch.delete(ref);
                    else if (op.kind === 'merge') batch.set(ref, op.data!, { merge: true });
                    else batch.set(ref, op.data!);
                });
                await batch.commit();
            }
            markStatus(ids, 'saved');
            const tn = tierId ? tierById.get(tierId)?.name || 'tier' : '';
            setAnnounce(tierId ? `Put ${ops.length} ${ops.length === 1 ? party : partiesWord} in ${tn}` : `Removed the tier from ${ops.length} ${ops.length === 1 ? party : partiesWord}`);
            setSelected(new Set());
            setBulkTier('');
        } catch (e) {
            console.error(e);
            setRules(before);
            markStatus(ids, 'error');
            setModal({ message: 'Could not update the tier. Check your connection and try again.', type: State.ERROR });
        }
    };

    const confirmBulkRemove = async () => {
        setPendingBulkRemove(false);
        const ids = selectedRows.filter(r => r.rule).map(r => r.id);
        if (await deleteRules(ids)) setSelected(new Set());
    };

    const toggleSelect = (id: string) => setSelected(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const toggleSelectVisible = () => setSelected(prev => {
        const next = new Set(prev);
        if (allVisibleSelected) visible.forEach(r => next.delete(r.id));
        else visible.forEach(r => next.add(r.id));
        return next;
    });

    // Tier OTP: one switch for every tier (POS bills). Codes are sent from the server,
    // so only the Snapto / Sellar WhatsApp can send them.
    const tierOtpOn = !!salesSettings?.tierOtpRequired;
    const [savingTierOtp, setSavingTierOtp] = useState(false);
    const { provider: waProvider, loading: waLoading } = useWhatsappProvider(isCatalogue || !TIER_OTP_ENABLED ? undefined : companyId);
    const canSendOtp = waProvider === 'snapto' || waProvider === 'sellar';
    const setTierOtp = async (on: boolean) => {
        if (!companyId) return;
        setSavingTierOtp(true);
        try {
            await setDoc(doc(db, 'companies', companyId, 'settings', 'sales-settings'), { tierOtpRequired: on }, { merge: true });
        } catch (e) {
            console.error(e);
            setModal({ message: 'Could not save. Please try again.', type: State.ERROR });
        } finally {
            setSavingTierOtp(false);
        }
    };

    const turnOn = async () => {
        if (!companyId) return;
        setTurningOn(true);
        try {
            await setDoc(
                doc(db, 'companies', companyId, 'settings',
                    isCatalogue ? 'catalogue-sales-settings' : side === 'sale' ? 'sales-settings' : 'purchase-settings'),
                side === 'sale' ? { enableCustomerPricing: true } : { enableSupplierPricing: true },
                { merge: true });
        } catch (e) {
            console.error(e);
            setModal({ message: 'Could not turn it on. Please try again.', type: State.ERROR });
        } finally {
            setTurningOn(false);
        }
    };

    // ───────────────────────── Editor ─────────────────────────
    const openEditor = (opts: { id: string | null; target: string | null; draft: Draft; locked: boolean; canChange: boolean }) => {
        openerRef.current = document.activeElement as HTMLElement | null;
        openedDraft.current = JSON.stringify(opts.draft);
        setEditingId(opts.id); setTargetId(opts.target); setDraft(opts.draft);
        setPartyLocked(opts.locked); setCanChangeParty(opts.canChange);
        setPartyHits([]); setFormError(null);
        setEditorOpen(true);
    };
    /** "Add customer" — optionally prefilled from the search box. */
    const openNew = (prefill = '') => {
        const compact = prefill.replace(/\s/g, '');
        const isPhone = compact !== '' && /^\+?\d+$/.test(compact);
        openEditor({
            id: null, target: null, locked: false, canChange: true,
            draft: {
                ...emptyDraft(),
                customerName: isPhone ? '' : prefill.trim(),
                customerNumber: isPhone ? compact.replace(/\D/g, '').slice(-10) : '',
            },
        });
    };
    /** Row → its party is fixed; the rule is created on save if it has none. */
    const openRow = (r: Row) => openEditor({
        id: r.rule ? r.id : null, target: r.id, locked: true, canChange: false,
        draft: { ...(r.rule ? ruleToDraft(r.rule) : emptyDraft()), customerName: r.name, customerNumber: r.number },
    });
    const closeEditor = () => {
        setEditorOpen(false); setPartyHits([]); setFormError(null); setConfirmDiscard(false);
        openerRef.current?.focus?.();
    };
    const requestClose = useCallback(() => {
        if (JSON.stringify(draft) !== openedDraft.current) setConfirmDiscard(true);
        else closeEditor();
    }, [draft]);

    const confirmDelete = async () => {
        const r = pendingDelete;
        setPendingDelete(null);
        if (!r) return;
        if (await deleteRules([r.customerId]) && editorOpen) closeEditor();
    };

    const editDraft = (fn: (d: Draft) => Draft) => { setFormError(null); setDraft(fn); };
    const fail = (id: string, message: string) => {
        setFormError({ id, message });
        requestAnimationFrame(() => document.getElementById(id)?.focus());
    };
    const errorFor = (id: string) => formError?.id === id
        ? <p id={`${id}-err`} role="alert" className="mt-1.5 mb-0 text-xs text-red-700">{formError.message}</p>
        : null;
    /** Opened-with tier, so picking it again in the editor keeps its date. */
    const openedTier = useMemo(() => {
        const r = editingId ? ruleById.get(editingId) : null;
        return r?.tierId ? { tierId: r.tierId, assignedOn: r.tierAssignedOn || '' } : undefined;
    }, [editingId, ruleById]);
    const invalid = (id: string) => (formError?.id === id
        ? { 'aria-invalid': true, 'aria-describedby': `${id}-err` } as const
        : {});

    const onPartyType = (value: string, field: 'name' | 'number') => {
        editDraft(d => field === 'name' ? { ...d, customerName: value } : { ...d, customerNumber: value });
        if (searchTimer.current) clearTimeout(searchTimer.current);
        if (!companyId) return;
        searchTimer.current = setTimeout(async () => {
            try { setPartyHits(await searchParties(companyId, PARTY_COLL, value, field)); }
            catch (e) { console.error(e); }
        }, 350);
    };

    /** Picking an existing party: load their pricing if they already have it. */
    const pickParty = (h: PartyHit) => {
        const number = /^\d{10}$/.test(h.number) ? h.number : '';
        const existing = ruleById.get(h.id);
        const next = existing
            ? { ...ruleToDraft(existing), customerName: h.name, customerNumber: number }
            : { ...draft, customerName: h.name, customerNumber: number };
        openedDraft.current = JSON.stringify(next);
        setDraft(next);
        setEditingId(existing ? h.id : null);
        setTargetId(h.id);
        setPartyLocked(true);
        setPartyHits([]);
        setFormError(null);
        requestAnimationFrame(() => document.getElementById('cp-default')?.focus());
    };
    const changeParty = () => {
        setPartyLocked(false); setTargetId(null); setEditingId(null);
        editDraft(d => ({ ...d, customerName: '', customerNumber: '' }));
        requestAnimationFrame(() => document.getElementById('cp-phone')?.focus());
    };

    const copyFrom = (id: string) => {
        const src = ruleById.get(id);
        if (!src) return;
        const d = ruleToDraft(src);
        editDraft(cur => ({ ...cur, defaultDiscountPct: d.defaultDiscountPct, categories: d.categories, items: d.items }));
    };

    // Focus the first field on open; Esc closes; Tab stays inside the editor.
    useEffect(() => {
        if (!editorOpen) return;
        document.getElementById(partyLocked ? 'cp-default' : 'cp-phone')?.focus();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editorOpen]);
    useEffect(() => {
        if (!editorOpen || confirmDiscard || pendingDelete) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.preventDefault(); requestClose(); return; }
            if (e.key !== 'Tab' || !dialogRef.current) return;
            const nodes = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
            if (nodes.length === 0) return;
            const firstEl = nodes[0], lastEl = nodes[nodes.length - 1];
            if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
            else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [editorOpen, confirmDiscard, pendingDelete, requestClose]);

    const save = async () => {
        if (!companyId) return;
        const name = draft.customerName.trim();
        const phone = partyLocked ? draft.customerNumber.trim() : draft.customerNumber.replace(/\D/g, '');
        if (!name && !phone) return fail('cp-phone', `Enter the ${party}'s phone number or name.`);
        if (!partyLocked && phone && phone.length !== 10) return fail('cp-phone', 'Phone number must be exactly 10 digits.');

        const res = validateRulesDraft(draft, { idPrefix: 'cp', groupName, itemById });
        if (!res.ok) return fail(res.id, res.message);
        const { defaultDiscountPct, categoryDiscounts, itemOverrides } = res;
        const tierId = side === 'sale' ? draft.tierId : '';

        const id = targetId ?? getPartyDocId(name, phone);
        if (!editingId && ruleById.has(id)) {
            return fail('cp-phone', `This ${party} already has pricing. Pick them from the list to edit it.`);
        }

        const rule: CustomerPricingRule = {
            customerId: id,
            customerName: name,
            customerNumber: phone,
            isActive: draft.isActive,
            defaultDiscountPct,
            categoryDiscounts,
            itemOverrides,
            note: draft.note.trim(),
            ...(tierId ? { tierId, tierAssignedOn: draft.tierAssignedOn || todayLocal() } : {}),
            updatedBy: uid,
        };
        if (!hasDiscount(rule)) {
            return fail(side === 'sale' && tiers.length ? 'cp-tier' : 'cp-default',
                side === 'sale' && tiers.length ? 'Pick a tier, or set a discount on all items, a category or an item.' : 'Set a discount on all items, a category or an item.');
        }

        const isNewParty = !partyIds.has(id);
        setSaving(true);
        try {
            const batch = writeBatch(db);
            batch.set(doc(db, 'companies', companyId, COLL, id), { ...rule, updatedAt: serverTimestamp() });
            if (isNewParty) {
                // Same shape PaymentDrawer writes, so the party shows up in billing search.
                batch.set(doc(db, 'companies', companyId, PARTY_COLL, id), {
                    name, number: phone, companyId,
                    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
                    ...(side === 'sale' ? { source: 'pos' } : {}),
                }, { merge: true });
            }
            await batch.commit();
            setRules(prev => [...prev.filter(r => r.customerId !== id), rule]);
            if (isNewParty) {
                const list = [...parties, { id, name, number: phone }];
                partyCache.current[side] = list;
                setParties(list);
            }
            setAnnounce(`Saved pricing for ${name || phone}`);
            markStatus([id], 'saved');
            closeEditor();
        } catch (e) {
            console.error(e);
            setModal({ message: 'Could not save. Check your connection and try again.', type: State.ERROR });
        } finally {
            setSaving(false);
        }
    };


    // ───────────────────────── Editor UI ─────────────────────────
    const renderPartySection = () => {
        if (partyLocked) {
            const label = draft.customerName || draft.customerNumber;
            return (
                <section className="flex items-center gap-3 p-3 rounded-sm bg-[color:var(--cp-sunken)] border border-[color:var(--cp-border)]">
                    <span aria-hidden className="grid place-items-center flex-none w-10 h-10 rounded-sm bg-[color:var(--cp-border)] text-[color:var(--cp-primary)] text-sm font-semibold">{initials(label)}</span>
                    <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold truncate">{label}</div>
                        <div className="text-xs text-[#5b6b86] truncate">
                            {draft.customerName && draft.customerNumber ? draft.customerNumber : partyIds.has(targetId || '') ? `Saved ${party}` : `New ${party}`}
                        </div>
                    </div>
                    {canChangeParty && (
                        <button type="button" onClick={changeParty} className="h-9 px-3 rounded-sm text-sm font-medium text-[color:var(--cp-primary)] hover:bg-[color:var(--cp-soft)]">Change</button>
                    )}
                </section>
            );
        }
        return (
            <section>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label className={LABEL} htmlFor="cp-phone">Phone</label>
                        <div className={FIELD}>
                            <input id="cp-phone" name="partyPhone" type="tel" inputMode="tel" maxLength={10} {...invalid('cp-phone')}
                                value={draft.customerNumber}
                                onChange={(e) => onPartyType(e.target.value.replace(/\D/g, '').slice(0, 10), 'number')}
                                placeholder="9000000000" className={INPUT} autoComplete="off" />
                        </div>
                        {errorFor('cp-phone')}
                    </div>
                    <div>
                        <label className={LABEL} htmlFor="cp-name">{Party} name</label>
                        <div className={FIELD}>
                            <input id="cp-name" name="partyName" type="text"
                                value={draft.customerName}
                                onChange={(e) => onPartyType(e.target.value, 'name')}
                                placeholder="Search or type a name…" className={INPUT} autoComplete="off" spellCheck={false} />
                        </div>
                    </div>
                </div>
                {partyHits.length > 0 && (
                    <div className="mt-2 border border-[color:var(--cp-border)] rounded-sm p-1 max-h-48 overflow-y-auto">
                        {partyHits.map(h => (
                            <button key={h.id} type="button" onClick={() => pickParty(h)}
                                className="w-full flex items-center gap-2 text-left px-2.5 py-2 rounded-sm hover:bg-[color:var(--cp-soft)]">
                                <span className="flex-1 min-w-0">
                                    <span className="block text-sm font-medium text-[#0f172b] truncate">{h.name || h.number}</span>
                                    {h.name && <span className="block text-xs text-[#5b6b86]">{h.number}</span>}
                                </span>
                                {hasDiscount(ruleById.get(h.id)) && (
                                    <span className="flex-none px-1.5 py-0.5 rounded-sm bg-[#dcfce7] text-[#008236] text-[11px] font-medium">Has pricing</span>
                                )}
                            </button>
                        ))}
                    </div>
                )}
                <p className="mt-2 mb-0 text-xs text-[#5b6b86]">
                    Pick a saved {party}, or type a new one — they’re added to your {partiesWord} when you save.
                </p>
            </section>
        );
    };

    const renderEditor = () => !editorOpen ? null : (
        // z above the mobile bottom nav (z-[150]) so the Save / Cancel / Remove footer isn't hidden behind it
        <div className="fixed inset-0 z-[200] flex items-end md:items-center justify-center bg-[#020618]/45 md:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose(); }}>
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="cp-editor-title"
                className="w-full md:max-w-2xl max-h-[92dvh] flex flex-col bg-white rounded-t-sm md:rounded-sm border border-[color:var(--cp-border)] shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)]">
                <div className="flex items-center gap-3 px-5 py-4 border-b border-[color:var(--cp-border)]">
                    <h2 id="cp-editor-title" className="m-0 flex-1 text-lg font-semibold">{editingId ? `Edit ${party} pricing` : `Set ${party} pricing`}</h2>
                    <button type="button" aria-label="Close" onClick={requestClose} className={ICON_BTN}><FiX size={18} aria-hidden /></button>
                </div>

                <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-6">
                    {renderPartySection()}

                    {side === 'sale' && (
                        <div>
                            <CustomerTierField id="cp-tier" tiers={tiers} tierId={draft.tierId} assignedOn={draft.tierAssignedOn}
                                initial={openedTier}
                                onChange={(v) => editDraft(d => ({ ...d, ...v }))} />
                            {errorFor('cp-tier')}
                        </div>
                    )}

                    {copySources.length > 0 && (
                        <section>
                            <label className={LABEL} htmlFor="cp-copy">Copy from another {party}</label>
                            <select id="cp-copy" value="" onChange={(e) => e.target.value && copyFrom(e.target.value)}
                                className="w-full h-10 px-2 rounded-sm border border-[#7a8aa3] bg-white text-sm text-[#0f172b]">
                                <option value="">Start from scratch, or pick a {party} to copy…</option>
                                {copySources.map(r => (
                                    <option key={r.customerId} value={r.customerId}>
                                        {(r.customerName || r.customerNumber)} — {summary(r)}
                                    </option>
                                ))}
                            </select>
                        </section>
                    )}

                    <DiscountRulesFields idPrefix="cp" draft={draft} onChange={fn => editDraft(d => ({ ...d, ...fn(d) }))}
                        items={items} groups={groups} side={side} error={formError} />

                    {side === 'sale' && draft.tierId && (
                        <TierOverlapNote draft={draft} tier={tierById.get(draft.tierId)} groupName={groupName} />
                    )}

                    <section className="space-y-3">
                        <div>
                            <label className={LABEL} htmlFor="cp-note">Note (optional)</label>
                            <div className={FIELD}>
                                <input id="cp-note" type="text" value={draft.note} onChange={(e) => editDraft(d => ({ ...d, note: e.target.value }))}
                                    placeholder="e.g. Dealer rate agreed in Oct…" className={INPUT} autoComplete="off" />
                            </div>
                        </div>
                        <label className="inline-flex items-center gap-2 h-9 text-sm cursor-pointer">
                            <input type="checkbox" checked={draft.isActive} onChange={(e) => editDraft(d => ({ ...d, isActive: e.target.checked }))} className="w-4 h-4 accent-[color:var(--cp-primary)]" />
                            Active — apply on {side === 'sale' ? 'bills' : 'purchases'}
                        </label>
                    </section>

                    <p className="m-0 text-xs text-[#5b6b86]">
                        Priority: item rule, then category, then “all items”{side === 'sale' ? '. With a tier too, the bigger discount is used item by item' : ''}. Applied automatically when the {party} is picked on a {side === 'sale' ? 'bill' : 'purchase'} and replaces the item’s own discount.
                    </p>
                </div>

                <div className="flex items-center gap-2 px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] border-t border-[color:var(--cp-border)]">
                    {editingId && ruleById.get(editingId) && (
                        <button type="button" onClick={() => setPendingDelete(ruleById.get(editingId)!)}
                            className="h-10 px-3 -ml-3 rounded-sm text-sm font-medium text-red-700 hover:bg-red-50">
                            Remove pricing
                        </button>
                    )}
                    <div className="flex-1" />
                    <button type="button" className={BTN_OUTLINE} onClick={requestClose}>Cancel</button>
                    <button type="button" className={BTN_PRIMARY} onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
                </div>
            </div>
        </div>
    );

    // ───────────────────────── Page ─────────────────────────
    const loading = loadingRules || loadingParties;
    const FILTERS: [Filter, string][] = [['all', 'All'], ['with', 'With discount'], ['paused', 'Paused'], ['without', 'No discount']];

    /** "● Gold · till 31 May" (or expired) under the row's summary. */
    const tierChip = (r: Row) => {
        const t = tierOf(r.rule);
        if (!t) return null;
        const expired = t.state === 'expired';
        return (
            <span className={`mt-0.5 inline-flex items-center gap-1 max-w-full px-1.5 py-0.5 rounded-sm text-[11px] font-medium ${expired ? 'bg-[#fef2f2] text-[#b91c1c]' : 'bg-[color:var(--cp-sunken)] text-[#45556c]'}`}>
                <span aria-hidden className="flex-none w-2 h-2 rounded-full" style={{ background: t.tier.color }} />
                <span className="truncate">
                    {t.tier.name} · {expired ? `expired ${formatTierDate(t.until, true)}` : t.until ? `till ${formatTierDate(t.until, true)}` : 'no end'}
                    {!t.tier.isActive && ' · paused'}
                </span>
            </span>
        );
    };

    const renderRow = (r: Row) => {
        const st = statusOf(r);
        const label = r.name || r.number;
                const rs = rowStatus[r.id];
        const isSel = selected.has(r.id);
        const eff = effectiveDefault(r);
        const showingTier = eff.fromTier && quick[r.id] === undefined;
        return (
            <li key={r.id} className={`flex items-center gap-3 px-3 sm:px-4 py-2.5 ${isSel ? 'bg-[color:var(--cp-sunken)]' : ''}`}>
                <input type="checkbox" checked={isSel} onChange={() => toggleSelect(r.id)}
                    aria-label={`Select ${label}`} className="flex-none w-4 h-4 accent-[color:var(--cp-primary)] cursor-pointer" />
                <span aria-hidden className="hidden sm:grid place-items-center flex-none w-9 h-9 rounded-sm bg-[color:var(--cp-canvas)] text-[color:var(--cp-primary)] text-xs font-semibold">{initials(label)}</span>
                <button type="button" onClick={() => openRow(r)} className="flex-1 min-w-0 text-left rounded-sm">
                    <span className="block text-sm font-semibold truncate">
                        {label}
                        {r.name && r.number && <span className="font-normal text-[#5b6b86]"> · {r.number}</span>}
                    </span>
                    <span className={`block text-xs truncate ${st === 'with' ? 'text-[#008236]' : 'text-[#5b6b86]'}`}>
                        {st === 'without' ? 'No discount' : st === 'paused' ? `Paused · ${summary(r.rule!)}` : summary(r.rule!)}
                    </span>
                    {tierChip(r)}
                </button>

                {r.rule && hasDiscount(r.rule) && (
                    <label className="hidden sm:inline-flex items-center gap-1.5 h-9 px-2 rounded-sm text-xs text-[#45556c] cursor-pointer flex-shrink-0 hover:bg-[color:var(--cp-sunken)]">
                        <input type="checkbox" checked={r.rule.isActive} onChange={() => toggleActive(r.rule!)} className="w-4 h-4 accent-[color:var(--cp-primary)]"
                            aria-label={`Pricing for ${label} active`} />
                        <span aria-hidden>Active</span>
                    </label>
                )}

                                <div title={showingTier ? `${eff.tierName} tier ${eff.pct}% is used (own ${eff.own}%)` : 'Discount on all items'}
                    className={`flex-none flex items-center gap-1 w-[84px] h-9 px-2 rounded-sm border bg-white focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[color:var(--cp-primary)] ${rs === 'error' ? 'border-red-600' : rs === 'saved' ? 'border-[#008236]' : 'border-[color:var(--cp-input-border)]'}`}>
                    <input type="text" inputMode="decimal" value={quickValue(r)} placeholder="—"
                        aria-label={`Discount % on all items for ${label}`}
                        onChange={(e) => DECIMAL.test(e.target.value) && setQuick(q => ({ ...q, [r.id]: e.target.value }))}
                        onBlur={() => commitQuick(r)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                            if (e.key === 'Escape') { clearQuick(r.id); e.currentTarget.blur(); }
                        }}
                                                className={`w-full min-w-0 border-0 outline-none bg-transparent text-sm text-right tabular-nums placeholder:text-[#9aa7bd] ${showingTier ? 'font-semibold text-[#b45309]' : 'text-[#0f172b]'}`} />
                    <span className="flex-none w-3.5 text-center text-sm text-[#5b6b86]" aria-hidden>
                        {rs === 'saving' ? '…' : rs === 'saved' ? <FiCheck size={14} className="text-[#008236]" /> : '%'}
                    </span>
                </div>

                <button type="button" aria-label={`Edit ${label} pricing — categories and items`} className={ICON_BTN} onClick={() => openRow(r)}>
                    <FiEdit2 size={16} aria-hidden />
                </button>
            </li>
        );
    };

    const renderList = () => {
        if (loading) {
            return (
                <div role="status" aria-live="polite" className="py-10 flex justify-center">
                    <Spinner />
                    <span className="sr-only">Loading…</span>
                </div>
            );
        }
        if (rows.length === 0) {
            return (
                <div className={`${CARD} p-8 text-center`}>
                    <p className="m-0 text-sm font-medium">No {partiesWord} yet</p>
                    <p className="mt-1 mb-4 text-sm text-[#5b6b86]">{Party}s are saved when you bill them. You can also add one here and set their discount.</p>
                    <button type="button" className={BTN_PRIMARY} onClick={() => openNew()}><FiPlus size={16} aria-hidden /> Add {party}</button>
                </div>
            );
        }
        if (shown.length === 0) {
            const q = query.trim();
            return (
                <div className={`${CARD} p-8 text-center`}>
                    <p className="m-0 text-sm text-[#5b6b86]">
                        {q ? `No ${party} matches “${q}”${filter !== 'all' ? ' in this filter' : ''}.` : `No ${partiesWord} in this filter.`}
                    </p>
                    {q && (
                        <button type="button" className={`${BTN_OUTLINE} mt-4`} onClick={() => openNew(q)}>
                            <FiPlus size={16} aria-hidden /> Add “{q}” as a new {party}
                        </button>
                    )}
                </div>
            );
        }
        return (
            <div className={CARD}>
                <div className="flex items-center gap-3 px-3 sm:px-4 h-11 border-b border-[color:var(--cp-border)] text-[11px] font-semibold tracking-[.08em] uppercase text-[#5b6b86]">
                    <input type="checkbox" checked={allVisibleSelected}
                        ref={el => { if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected; }}
                        onChange={toggleSelectVisible} aria-label="Select all shown"
                        className="flex-none w-4 h-4 accent-[color:var(--cp-primary)] cursor-pointer" />
                    <span className="hidden sm:block w-9 flex-none" />
                    <span className="flex-1 min-w-0 truncate">{shown.length.toLocaleString('en-IN')} {shown.length === 1 ? party : partiesWord}</span>
                    <span className="w-[84px] text-right flex-none">All items</span>
                    <span className="w-9 flex-none" />
                </div>
                <ul className="m-0 p-0 list-none divide-y divide-[color:var(--cp-border)]">
                    {visible.map(renderRow)}
                </ul>
                {shown.length > visible.length && (
                    <div className="p-2 border-t border-[color:var(--cp-border)]">
                        <button type="button" onClick={() => setLimitN(n => n + PAGE)}
                            className="w-full h-10 rounded-sm text-sm font-medium text-[color:var(--cp-primary)] hover:bg-[color:var(--cp-soft)]">
                            Show {Math.min(PAGE, shown.length - visible.length)} more ({(shown.length - visible.length).toLocaleString('en-IN')} left)
                        </button>
                    </div>
                )}
            </div>
        );
    };

    const renderBulkBar = () => selected.size === 0 ? null : (
        <div className="fixed inset-x-0 bottom-[calc(var(--bottom-nav-h,72px)+env(safe-area-inset-bottom))] md:bottom-0 z-40 px-3 pb-2 md:pb-[max(12px,env(safe-area-inset-bottom))] pointer-events-none">
            <div role="region" aria-label={`Selected ${partiesWord}`}
                className={`${CARD} pointer-events-auto max-w-3xl mx-auto flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 shadow-[0_10px_28px_rgba(21,48,140,0.18),0_2px_6px_rgba(21,48,140,0.08)]`}>
                <span className="order-1 flex-1 sm:flex-none text-sm font-semibold mr-1">{selected.size} selected</span>
                <button type="button" aria-label="Clear selection" className={`${ICON_BTN} order-2 sm:order-3 !w-8 !h-8`} onClick={() => setSelected(new Set())}>
                    <FiX size={18} aria-hidden />
                </button>
                <div className="order-3 sm:order-2 flex items-center gap-2 w-full sm:w-auto sm:flex-1">
                    <div className={`${FIELD} w-[84px] sm:w-[96px] !h-9`}>
                        <input id="cp-bulk" type="text" inputMode="decimal" value={bulkPct} placeholder="0"
                            aria-label="Discount % on all items for the selected"
                            onChange={(e) => DECIMAL.test(e.target.value) && setBulkPct(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') void applyBulk(); }}
                            className={`${INPUT} tabular-nums`} />
                        <span className="text-sm">%</span>
                    </div>
                    <button type="button" className={`${BTN_PRIMARY} !h-9 whitespace-nowrap`} onClick={applyBulk}>Apply</button>
                    <button type="button" className={`${BTN_OUTLINE} !h-9 whitespace-nowrap`} disabled={!selectedRows.some(r => r.rule)}
                        onClick={() => setPendingBulkRemove(true)}>
                        <span className="sm:hidden">Remove</span><span className="hidden sm:inline">Remove discount</span>
                    </button>
                </div>
                {side === 'sale' && tiers.length > 0 && (
                    <div className="order-4 flex items-center gap-2 w-full sm:w-auto">
                        <select value={bulkTier} onChange={(e) => setBulkTier(e.target.value)} aria-label="Tier for the selected"
                            className="flex-1 sm:flex-none sm:w-[150px] h-9 px-2 rounded-sm border border-[#7a8aa3] bg-white text-sm text-[#0f172b]">
                            <option value="">Put in tier…</option>
                            {tiers.map((t: CustomerTier) => <option key={t.id} value={t.id}>{t.name}</option>)}
                            {selectedRows.some(r => r.rule?.tierId) && <option value="__none">Remove tier</option>}
                        </select>
                        <button type="button" className={`${BTN_PRIMARY} !h-9 whitespace-nowrap`} disabled={!bulkTier}
                            onClick={() => void assignTier(selectedRows, bulkTier === '__none' ? null : bulkTier)}>
                            {bulkTier === '__none' ? 'Remove' : 'Assign'}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );

    return (
        <div
            style={THEMES[isCatalogue ? 'cat' : 'pos'] as React.CSSProperties}
            className="flex min-h-screen w-full flex-col bg-[color:var(--cp-canvas)] font-['Poppins',system-ui,-apple-system,'Segoe_UI',sans-serif] text-[#0f172b]">
            {modal && <Modal message={modal.message} onClose={() => setModal(null)} type={modal.type} />}
            {confirmDiscard && (
                <Modal message="Discard your changes? What you entered will be lost."
                    onClose={() => setConfirmDiscard(false)} onConfirm={closeEditor} showConfirmButton type={State.INFO} />
            )}
            {pendingDelete && (
                <Modal
                    message={`Remove fixed pricing for ${pendingDelete.customerName || pendingDelete.customerNumber}? Bills already saved are not changed.`}
                    onClose={() => setPendingDelete(null)} onConfirm={confirmDelete} showConfirmButton type={State.INFO} />
            )}
            {pendingBulkRemove && (
                <Modal
                    message={`Remove fixed pricing for ${selectedRows.filter(r => r.rule).length} selected ${partiesWord}? Bills already saved are not changed.`}
                    onClose={() => setPendingBulkRemove(false)} onConfirm={confirmBulkRemove} showConfirmButton type={State.INFO} />
            )}
            <div className="sr-only" role="status" aria-live="polite">{announce}</div>

            <div className="sticky top-0 z-30 border-b border-[color:var(--cp-border)] bg-white">
                <div className="flex items-center gap-3 px-3 py-3 md:px-6 md:py-3.5">
                    <BackButton />
                    <div className="min-w-0">
                        <p className="text-xs leading-4 text-[#5b6b86]">Settings</p>
                        <h1 className="text-lg font-semibold leading-6 md:text-[22px] md:leading-[30px]">Party pricing</h1>
                    </div>
                    {tab !== 'tiers' && (
                        <button type="button" className={`${BTN_PRIMARY} ml-auto`} onClick={() => openNew()}>
                            <FiPlus size={16} aria-hidden /> <span className="hidden sm:inline">Add {party}</span><span className="sm:hidden">Add</span>
                        </button>
                    )}
                </div>
            </div>

            <div className={`flex-1 w-full max-w-6xl mx-auto p-4 md:px-6 md:py-5 ${selected.size > 0 ? 'pb-56 md:pb-28' : ''}`}>
                {/* Top row: tabs + search (side by side on desktop) */}
                <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                    <div role="group" aria-label="Customers, suppliers or tiers" className="flex w-full sm:w-auto sm:self-start lg:self-auto flex-none p-[3px] gap-0.5 bg-white border border-[color:var(--cp-border)] rounded-sm">
                        {(isCatalogue
                            ? [['sale', 'Customers'], ['tiers', 'Tiers']] as const
                            : [['sale', 'Sale · customers'], ['purchase', 'Purchase · suppliers'], ['tiers', 'Tiers']] as const
                        ).map(([v, label]) => (
                            <button key={v} type="button" aria-pressed={tab === v} onClick={() => switchSide(v)}
                                className={`flex-1 sm:flex-none h-9 px-3 sm:px-4 rounded-sm text-sm font-medium whitespace-nowrap ${tab === v ? 'bg-[color:var(--cp-primary)] text-white' : 'text-[#45556c] hover:bg-[color:var(--cp-sunken)]'}`}>
                                {label}
                            </button>
                        ))}
                    </div>
                    {tab !== 'tiers' && <label className={`${FIELD} lg:flex-1`}>
                        <FiSearch size={16} className="flex-none" aria-hidden />
                        <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimitN(PAGE); }}
                            placeholder={`Search ${partiesWord} by name or phone…`} aria-label={`Search ${partiesWord}`} className={INPUT} autoComplete="off" />
                    </label>}
                </div>

                {tab === 'tiers' && companyId && (
                    <div className="mt-3 lg:mt-5">
                        {settingsKnown && !featureOn && (
                            <div className="mb-3 flex flex-wrap items-center gap-3 p-3 rounded-sm border border-[#fcd9a6] bg-[#fff8eb]">
                                <FiInfo size={18} aria-hidden className="flex-none text-[#b45309]" />
                                <p className="m-0 flex-1 min-w-[180px] text-sm text-[#7a3e00]">
                                    Customer-wise discount is off — bills won’t use tier prices yet.
                                </p>
                                <button type="button" className={`${BTN_PRIMARY} !h-9`} onClick={turnOn} disabled={turningOn}>
                                    {turningOn ? 'Turning on…' : 'Turn on'}
                                </button>
                            </div>
                        )}
                        {TIER_OTP_ENABLED && !isCatalogue && (
                            <div className={`${CARD} mb-3 p-4`}>
                                <label className="flex items-start gap-3 cursor-pointer has-[:disabled]:cursor-not-allowed">
                                    <input type="checkbox" checked={tierOtpOn} disabled={savingTierOtp || (!tierOtpOn && !canSendOtp)}
                                        onChange={(e) => setTierOtp(e.target.checked)} aria-describedby="tier-otp-hint"
                                        className="mt-0.5 w-4 h-4 flex-none accent-[color:var(--cp-primary)]" />
                                    <span className="min-w-0">
                                        <span className="block text-sm font-medium">Ask OTP on WhatsApp before tier prices apply</span>
                                        <span id="tier-otp-hint" className="block text-xs text-[#5b6b86]">
                                            {!waLoading && !canSendOtp && !tierOtpOn
                                                ? 'Connect WhatsApp (Sellar or your own Snapto number) to use this.'
                                                : 'For all tiers, on POS bills: a code goes to the customer’s WhatsApp and the tier price applies only after it is entered — so nobody can use another customer’s number.'}
                                        </span>
                                    </span>
                                </label>
                            </div>
                        )}
                        <CustomerTiers companyId={companyId} uid={uid} tiers={tiers} loading={loadingTiers || loadingRules}
                            rules={rules} setRules={setRules} items={items} groups={groups} onShowCustomers={showTierCustomers} />
                    </div>
                )}

                {/* Desktop: side panel (status, help, filters) + list. Phones: stacked. */}
                {tab !== 'tiers' && <div className="mt-3 lg:mt-5 grid gap-3 lg:grid-cols-[272px_minmax(0,1fr)] lg:gap-6 lg:items-start">
                    <aside className="min-w-0 space-y-3 lg:sticky lg:top-[92px]">
                        {settingsKnown && !featureOn && (
                            <div className="flex flex-wrap items-center gap-3 p-3 rounded-sm border border-[#fcd9a6] bg-[#fff8eb]">
                                <FiInfo size={18} aria-hidden className="flex-none text-[#b45309]" />
                                <p className="m-0 flex-1 min-w-[180px] text-sm text-[#7a3e00]">
                                    {side === 'sale' ? 'Customer-wise discount is off' : 'Supplier-wise discount is off'} — {side === 'sale' ? 'bills' : 'purchases'} won’t use these prices yet.
                                </p>
                                <button type="button" className={`${BTN_PRIMARY} !h-9`} onClick={turnOn} disabled={turningOn}>
                                    {turningOn ? 'Turning on…' : 'Turn on'}
                                </button>
                            </div>
                        )}

                        {/* Phones: one line of help */}
                        {(!settingsKnown || featureOn) && (
                            <p className="lg:hidden m-0 flex items-start gap-2 text-sm text-[#45556c]">
                                <FiInfo size={16} aria-hidden className="flex-none mt-0.5 text-[#5b6b86]" />
                                <span>
                                    Type a % next to a {party} for a discount on all items, or tap their name for category and item prices.
                                </span>
                            </p>
                        )}

                        {/* Desktop: summary + how it works */}
                        <div className={`${CARD} hidden lg:block p-4`}>
                            <div className="flex items-baseline gap-2">
                                <span className="text-[28px] leading-8 font-semibold tabular-nums">{loading ? '…' : (counts.with + counts.paused).toLocaleString('en-IN')}</span>
                                <span className="text-sm text-[#5b6b86]">of {loading ? '…' : rows.length.toLocaleString('en-IN')} {partiesWord} have a discount</span>
                            </div>
                            {settingsKnown && featureOn && (
                                <p className="mt-1.5 mb-0 flex items-center gap-1.5 text-xs text-[#008236]">
                                    <FiCheck size={14} aria-hidden /> Applied on {side === 'sale' ? 'bills' : 'purchases'}
                                </p>
                            )}
                            <hr className="my-4 border-0 border-t border-[color:var(--cp-border)]" />
                            <p className={LABEL}>How it works</p>
                            <ol className="m-0 p-0 list-none space-y-3 text-sm text-[#45556c]">
                                {[
                                    `Type a % next to a ${party} — that’s their discount on all items.`,
                                    side === 'sale' ? 'Tap the name for category or item prices, or to put them in a tier (Gold, Silver…).' : 'Tap the name for category or item prices.',
                                    `It’s applied automatically when the ${party} is picked on a ${side === 'sale' ? 'bill' : 'purchase'} and replaces the item’s own discount.`,
                                ].map((t, i) => (
                                    <li key={i} className="flex gap-2.5">
                                        <span aria-hidden className="grid place-items-center flex-none w-5 h-5 rounded-sm bg-[color:var(--cp-soft)] text-[color:var(--cp-primary)] text-[11px] font-semibold">{i + 1}</span>
                                        <span>{t}</span>
                                    </li>
                                ))}
                            </ol>
                        </div>

                        <div role="group" aria-label="Filter"
    className="flex flex-wrap gap-1.5 lg:flex-col lg:flex-nowrap lg:gap-0.5 lg:p-1.5 lg:bg-white lg:border lg:border-[color:var(--cp-border)] lg:rounded-sm">
                            <span className={`${LABEL} hidden lg:block px-2 pt-1.5 !mb-1`}>Show</span>
                            {FILTERS.filter(([f]) => f !== 'paused' || counts.paused > 0 || filter === 'paused').map(([f, label]) => (
                                <button key={f} type="button" aria-pressed={filter === f} onClick={() => { setFilter(f); setLimitN(PAGE); }}
                                    className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-sm border text-sm font-medium whitespace-nowrap lg:w-full lg:h-9 lg:px-3 lg:justify-between lg:border-0 ${filter === f ? 'border-[color:var(--cp-primary)] bg-[color:var(--cp-soft)] text-[color:var(--cp-primary)]' : 'border-[color:var(--cp-border)] bg-white text-[#45556c] hover:bg-[color:var(--cp-sunken)]'}`}>
                                    {label}
                                    <span className="text-xs tabular-nums opacity-80">{loading ? '…' : counts[f].toLocaleString('en-IN')}</span>
                                </button>
                            ))}
                        </div>

                        {side === 'sale' && (tiers.length > 0 || tierFilter) && (
                            <div className="lg:p-1.5 lg:bg-white lg:border lg:border-[color:var(--cp-border)] lg:rounded-sm">
                                <label className={`${LABEL} lg:px-2 lg:pt-1.5`} htmlFor="cp-tier-filter">Tier</label>
                                <select id="cp-tier-filter" value={tierFilter} onChange={(e) => { setTierFilter(e.target.value); setLimitN(PAGE); }}
                                    className="w-full h-9 px-2 rounded-sm border border-[color:var(--cp-border)] bg-white text-sm text-[#0f172b]">
                                    <option value="">All tiers</option>
                                    {tiers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                                    <option value={TIER_EXPIRED}>Tier expired</option>
                                </select>
                            </div>
                        )}
                    </aside>

                    <div className="min-w-0">{renderList()}</div>
                </div>}
            </div>

            {tab !== 'tiers' && renderBulkBar()}
            {tab !== 'tiers' && renderEditor()}
        </div>
    );
};

export default CustomerPricing;
