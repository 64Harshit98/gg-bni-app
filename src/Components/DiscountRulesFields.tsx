import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FiBox, FiSearch, FiTrash2, FiX } from 'react-icons/fi';
import type { Item, ItemGroup } from '../constants/models';
import { useFormatNumber } from '../lib/formatNumber';
import { CP_FIELD, CP_INPUT, CP_LABEL, DECIMAL, money, num, type RulesDraft } from './discountRules';

// The "Discount on all items / By category / Specific items" sections shared by
// Party pricing (customer + supplier), the bill's customer-pricing modal and the
// customer tier editor. Draft helpers / validation live in ./discountRules.

const ICON_BTN = 'inline-grid place-items-center w-9 h-9 rounded-sm text-[#45556c] hover:bg-[color:var(--cp-sunken)]';

interface Props {
    /** Prefix for input ids (e.g. "cp" → cp-default, cp-cat-0, cp-item-0). */
    idPrefix: string;
    draft: RulesDraft;
    onChange: (fn: (d: RulesDraft) => RulesDraft) => void;
    items: Item[];
    groups: ItemGroup[];
    side?: 'sale' | 'purchase';
    error: { id: string; message: string } | null;
    /** Hint under "Discount on all items" (defaults to the Sale text). */
    defaultHint?: string;
}

const DiscountRulesFields: React.FC<Props> = ({ idPrefix: p, draft, onChange, items, groups, side = 'sale', error, defaultHint }) => {
    const [itemQuery, setItemQuery] = useState('');
    const [itemOpen, setItemOpen] = useState(false);
    const [activeIdx, setActiveIdx] = useState(-1);
    const fmt = useFormatNumber();
    const itemBoxRef = useRef<HTMLDivElement>(null);
    const itemListRef = useRef<HTMLDivElement>(null);
    const groupName = useMemo(() => Object.fromEntries(groups.map(g => [g.id, g.name])), [groups]);
    const itemById = useMemo(() => new Map(items.map(i => [i.id!, i])), [items]);

    const itemMatches = useMemo(() => {
        const q = itemQuery.trim().toLowerCase();
        if (!q) return [];
        const tokens = q.split(/\s+/);
        const taken = new Set(draft.items.map(i => i.itemId));
        return items
            .filter(i => {
                if (taken.has(i.id!)) return false;
                const name = i.name.toLowerCase();
                const cat = (groupName[i.itemGroupId || ''] || '').toLowerCase();
                return tokens.every(t => name.includes(t)) || (i.barcode || '').toLowerCase().includes(q) || cat.includes(q);
            })
            .sort((a, b) => {
                const aS = a.name.toLowerCase().startsWith(q);
                const bS = b.name.toLowerCase().startsWith(q);
                if (aS !== bS) return aS ? -1 : 1;
                return a.name.localeCompare(b.name);
            })
            .slice(0, 50);
    }, [itemQuery, items, draft.items, groupName]);

    const errorFor = (id: string) => error?.id === id
        ? <p id={`${id}-err`} role="alert" className="mt-1.5 mb-0 text-xs text-red-700">{error.message}</p>
        : null;
    const invalid = (id: string) => (error?.id === id
        ? { 'aria-invalid': true, 'aria-describedby': `${id}-err` } as const
        : {});

    const addItem = (i: Item) => {
        const idx = draft.items.length;
        const type = side === 'purchase' && !(Number(i.mrp) > 0) ? 'netPrice' : 'percent';
        onChange(d => ({ ...d, items: [...d.items, { itemId: i.id!, name: i.name, type, value: '' }] }));
        setItemQuery('');
        setItemOpen(false);
        setActiveIdx(-1);
        requestAnimationFrame(() => document.getElementById(`${p}-item-${idx}`)?.focus());
    };

    // Click outside closes the list
    useEffect(() => {
        const onDown = (e: MouseEvent) => {
            if (itemBoxRef.current && !itemBoxRef.current.contains(e.target as Node)) {
                setItemOpen(false);
                setActiveIdx(-1);
            }
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, []);

    // Keep the highlighted row visible inside the list
    useEffect(() => {
        if (!itemOpen || activeIdx < 0) return;
        (itemListRef.current?.children[activeIdx] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
    }, [activeIdx, itemOpen]);

    // The editor body scrolls, so bring the floating list into view when it opens
    useEffect(() => {
        if (itemOpen && itemQuery.trim()) itemListRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, [itemOpen, itemQuery, itemMatches.length]);

    const onItemKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setItemOpen(true);
            setActiveIdx(i => (i < itemMatches.length - 1 ? i + 1 : i));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIdx(i => (i > 0 ? i - 1 : 0));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (activeIdx >= 0 && activeIdx < itemMatches.length) addItem(itemMatches[activeIdx]);
        } else if (e.key === 'Escape' && itemOpen) {
            // Close only the list, not the whole editor behind it
            e.stopPropagation();
            setItemOpen(false);
            setActiveIdx(-1);
        }
    };

    const previewFor = (it: RulesDraft['items'][number]) => {
        const src = itemById.get(it.itemId);
        if (!src) return null;
        const mrp = Number(src.mrp || 0);
        const v = num(it.value);
        const fmt = (n: number) => (n > 0 ? money(n) : '—');
        if (side === 'purchase') {
            // With MRP: % off MRP. Without MRP: fixed rate (or % off the purchase rate).
            const rate = Number(src.purchasePrice || 0);
            if (!Number.isFinite(v)) return mrp > 0 ? `MRP ${money(mrp)} · rate ${fmt(rate)}` : `No MRP · rate ${fmt(rate)}`;
            if (it.type === 'netPrice') return `Rate ${fmt(rate)} → ${money(v)}`;
            if (mrp > 0) return `MRP ${money(mrp)} → ${money(mrp * (1 - v / 100))}`;
            return rate > 0 ? `No MRP · rate ${money(rate)} → ${money(rate * (1 - v / 100))}` : 'No MRP or rate — set a fixed rate';
        }
        const sale = Number(src.salesPrice || 0);
        const base = mrp > 0 ? mrp : sale;
        if (!base || !Number.isFinite(v)) return `MRP ${fmt(mrp)} · sale ${fmt(sale)}`;
        const net = it.type === 'percent' ? base * (1 - v / 100) : v;
        return `${mrp > 0 ? `MRP ${money(mrp)}` : `Sale ${money(base)}`} → ${money(net)}`;
    };

    return (
        <>
            {/* Default */}
            <section>
                <label className={CP_LABEL} htmlFor={`${p}-default`}>Discount on all items</label>
                <div className="flex flex-wrap items-center gap-2">
                    <div className={`${CP_FIELD} w-[150px]`}>
                        <input id={`${p}-default`} type="text" inputMode="decimal" value={draft.defaultDiscountPct} {...invalid(`${p}-default`)}
                            onChange={(e) => DECIMAL.test(e.target.value) && onChange(d => ({ ...d, defaultDiscountPct: e.target.value }))}
                            placeholder="0" className={`${CP_INPUT} tabular-nums`} />
                        <span className="text-sm">%</span>
                    </div>
                    <div role="group" aria-label="Quick picks" className="flex gap-1">
                        {[2, 5, 10, 15, 20].map(v => (
                            <button key={v} type="button" aria-pressed={draft.defaultDiscountPct === String(v)}
                                onClick={() => onChange(d => ({ ...d, defaultDiscountPct: String(v) }))}
                                className={`h-8 min-w-10 px-2 rounded-sm border text-xs font-medium tabular-nums ${draft.defaultDiscountPct === String(v) ? 'border-[color:var(--cp-primary)] bg-[color:var(--cp-soft)] text-[color:var(--cp-primary)]' : 'border-[color:var(--cp-border)] text-[#45556c] hover:bg-[color:var(--cp-sunken)]'}`}>
                                {v}%
                            </button>
                        ))}
                    </div>
                </div>
                {errorFor(`${p}-default`)}
                <p className="mt-1.5 mb-0 text-xs text-[#5b6b86]">
                    {defaultHint ?? (side === 'sale'
                        ? 'Off MRP (sale price when there’s no MRP). Used when no category or item rule below matches.'
                        : 'Off MRP. For items without MRP, set a fixed rate under Specific items (otherwise it comes off their purchase rate). Used when no category or item rule below matches.')}
                </p>
            </section>

            {/* Categories */}
            <section>
                <div className="flex items-center justify-between mb-1.5">
                    <span className={CP_LABEL + ' !mb-0'}>By category</span>
                    <button type="button" className="h-8 px-2 rounded-sm text-sm font-medium text-[color:var(--cp-primary)] hover:bg-[color:var(--cp-soft)]"
                        onClick={() => onChange(d => ({ ...d, categories: [...d.categories, { groupId: '', pct: '' }] }))}>
                        + Add category
                    </button>
                </div>
                {draft.categories.length === 0 && <p className="m-0 text-xs text-[#5b6b86]">No category discounts.</p>}
                <div className="space-y-2">
                    {draft.categories.map((c, idx) => (
                        <div key={idx}>
                            <div className="flex items-center gap-2">
                                <select value={c.groupId} aria-label="Category"
                                    onChange={(e) => onChange(d => ({ ...d, categories: d.categories.map((x, i) => i === idx ? { ...x, groupId: e.target.value } : x) }))}
                                    className="flex-1 min-w-0 h-10 px-2 rounded-sm border border-[#7a8aa3] bg-white text-sm text-[#0f172b]">
                                    <option value="">Choose category</option>
                                    {groups
                                        .filter(g => g.id === c.groupId || !draft.categories.some(o => o.groupId === g.id))
                                        .map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                                </select>
                                <div className={`${CP_FIELD} w-[110px]`}>
                                    <input id={`${p}-cat-${idx}`} type="text" inputMode="decimal" value={c.pct} {...invalid(`${p}-cat-${idx}`)}
                                        aria-label={`Discount % for ${groupName[c.groupId] || 'this category'}`}
                                        onChange={(e) => DECIMAL.test(e.target.value) && onChange(d => ({ ...d, categories: d.categories.map((x, i) => i === idx ? { ...x, pct: e.target.value } : x) }))}
                                        placeholder="0" className={`${CP_INPUT} tabular-nums`} />
                                    <span className="text-sm">%</span>
                                </div>
                                <button type="button" aria-label={`Remove ${groupName[c.groupId] || 'category'}`} className={ICON_BTN}
                                    onClick={() => onChange(d => ({ ...d, categories: d.categories.filter((_, i) => i !== idx) }))}>
                                    <FiTrash2 size={16} aria-hidden />
                                </button>
                            </div>
                            {errorFor(`${p}-cat-${idx}`)}
                        </div>
                    ))}
                </div>
            </section>

            {/* Items */}
            <section>
                <span className={CP_LABEL}>Specific items</span>
                <div ref={itemBoxRef} className="relative">
                    <div className={CP_FIELD}>
                        <FiSearch size={16} className="flex-none" aria-hidden />
                        <input type="text" value={itemQuery} autoComplete="off" aria-label="Search item"
                            role="combobox" aria-expanded={itemOpen && !!itemQuery.trim()} aria-autocomplete="list"
                            onChange={(e) => { setItemQuery(e.target.value); setItemOpen(true); setActiveIdx(-1); }}
                            onFocus={() => setItemOpen(true)}
                            onKeyDown={onItemKeyDown}
                            placeholder={side === 'purchase' ? 'Search item to add a % off MRP or a fixed rate…' : 'Search item to add a fixed % or price…'}
                            className={CP_INPUT} />
                        {itemQuery && (
                            <button type="button" aria-label="Clear search"
                                onClick={() => { setItemQuery(''); setItemOpen(false); setActiveIdx(-1); }}
                                className="flex-none p-1 -mr-1 rounded-sm text-[#5b6b86] hover:text-[#0f172b] hover:bg-[color:var(--cp-sunken)]">
                                <FiX size={16} aria-hidden />
                            </button>
                        )}
                    </div>

                    {itemOpen && itemQuery.trim() && (
                        <div ref={itemListRef} role="listbox"
                            className="absolute top-full left-0 right-0 z-50 mt-2 bg-white border border-[color:var(--cp-border)] rounded-sm shadow-[0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)] max-h-72 overflow-y-auto overflow-x-hidden scroll-smooth">
                            {itemMatches.length === 0 ? (
                                <div className="p-6 text-center text-[#45556c] text-sm flex flex-col items-center">
                                    <FiBox size={24} className="mb-2 text-[#5b6b86]" aria-hidden />
                                    <span>No items found for “{itemQuery.trim()}”</span>
                                </div>
                            ) : itemMatches.map((i, index) => {
                                const stock = Number(i.stock ?? (i as any).Stock ?? 0);
                                const stockColor = stock <= 0 ? 'text-[#d5000c] bg-[#ffeef0]'
                                    : stock < 10 ? 'text-[#bb4d00] bg-[#fff3dd]'
                                        : 'text-[#008236] bg-[#e9faef]';
                                const cat = groupName[i.itemGroupId || ''] || '';
                                return (
                                    <div key={i.id} role="option" aria-selected={index === activeIdx}
                                        onMouseEnter={() => setActiveIdx(index)}
                                        onClick={() => addItem(i)}
                                        className={`px-4 py-3 cursor-pointer border-b border-[color:var(--cp-border)] last:border-0 transition-colors duration-150 flex justify-between items-center ${index === activeIdx ? 'bg-[color:var(--cp-soft)]' : 'hover:bg-[color:var(--cp-sunken)]'}`}>
                                        <div className="flex flex-col min-w-0 pr-4">
                                            <span className="text-sm font-semibold text-[#0f172b] truncate">{i.name}</span>
                                            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                                {i.barcode && <span className="text-xs text-[#5b6b86] font-mono">{i.barcode}</span>}
                                                {cat && <span className="text-[10px] px-1.5 py-0.5 rounded-sm font-medium bg-[color:var(--cp-sunken)] text-[#45556c]">{cat}</span>}
                                            </div>
                                        </div>
                                        <div className="flex flex-col items-end flex-shrink-0 gap-1">
                                            <span className="text-sm font-semibold text-[#0f172b] tabular-nums">
                                                {Number(i.mrp) > 0 ? `MRP ${money(Number(i.mrp))}` : side === 'purchase' ? 'No MRP · fixed rate' : 'MRP —'}
                                            </span>
                                            <span className={`text-[10px] px-1.5 py-0.5 rounded-sm font-medium ${stockColor}`}>{fmt(stock, 0, 3)} in stock</span>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
                <div className="mt-2 space-y-2">
                    {draft.items.map((it, idx) => (
                        <div key={it.itemId} className="border border-[color:var(--cp-border)] rounded-sm p-2.5">
                            <div className="flex items-center gap-2">
                                <span className="flex-1 min-w-0 text-sm font-medium truncate">{it.name}</span>
                                <button type="button" aria-label={`Remove ${it.name}`} className={ICON_BTN}
                                    onClick={() => onChange(d => ({ ...d, items: d.items.filter((_, i) => i !== idx) }))}>
                                    <FiTrash2 size={16} aria-hidden />
                                </button>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                <div role="group" aria-label="Discount type" className="inline-flex p-[3px] gap-0.5 bg-[color:var(--cp-sunken)] border border-[color:var(--cp-border)] rounded-sm">
                                    {([['percent', '% off'], ['netPrice', 'Fixed ₹']] as const).map(([t, label]) => (
                                        <button key={t} type="button" aria-pressed={it.type === t}
                                            onClick={() => onChange(d => ({ ...d, items: d.items.map((x, i) => i === idx ? { ...x, type: t } : x) }))}
                                            className={`h-7 px-3 rounded-sm text-xs font-medium ${it.type === t ? 'bg-white text-[color:var(--cp-primary)] shadow-sm' : 'text-[#45556c]'}`}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                                <div className={`${CP_FIELD} w-[120px]`}>
                                    {it.type === 'netPrice' && <span className="text-sm">₹</span>}
                                    <input id={`${p}-item-${idx}`} type="text" inputMode="decimal" value={it.value} {...invalid(`${p}-item-${idx}`)}
                                        aria-label={it.type === 'percent' ? `Discount % for ${it.name}` : `Fixed price for ${it.name}`}
                                        onChange={(e) => DECIMAL.test(e.target.value) && onChange(d => ({ ...d, items: d.items.map((x, i) => i === idx ? { ...x, value: e.target.value } : x) }))}
                                        placeholder="0" className={`${CP_INPUT} tabular-nums`} />
                                    {it.type === 'percent' && <span className="text-sm">%</span>}
                                </div>
                                <span className="text-xs text-[#5b6b86] tabular-nums">{previewFor(it)}</span>
                            </div>
                            {errorFor(`${p}-item-${idx}`)}
                            {it.type === 'netPrice' && <p className="mt-1 mb-0 text-[11px] text-[#5b6b86]">Fixed price is for a single unit; packs use the % rules.</p>}
                        </div>
                    ))}
                </div>
            </section>
        </>
    );
};

export default DiscountRulesFields;
