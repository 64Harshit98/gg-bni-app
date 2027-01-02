import type { CustomerItemOverride, CustomerPricingRule, Item } from '../constants/models';

// Draft helpers, validation and styles for the party-pricing discount rules
// (DiscountRulesFields). Colours come from the --cp-* variables of the page around
// the fields (see CP_THEMES).

export const CP_THEMES = {
    pos: {
        '--cp-primary': '#155dfc', '--cp-primary-hover': '#1447e6', '--cp-soft': '#e6eeff',
        '--cp-sunken': '#f5f7ff', '--cp-border': '#dfe6fb', '--cp-canvas': '#eef2ff', '--cp-input-border': '#c9d3ea',
    },
    cat: {
        '--cp-primary': '#c2410c', '--cp-primary-hover': '#9a3412', '--cp-soft': '#ffedd5',
        '--cp-sunken': '#fff8f2', '--cp-border': '#f6e1d0', '--cp-canvas': '#fff5ec', '--cp-input-border': '#f0d5c0',
    },
} as const;

export const CP_FIELD = 'flex items-center gap-2 h-10 px-3 rounded-sm border border-[#7a8aa3] bg-white text-[#5b6b86] focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[color:var(--cp-primary)]';
export const CP_INPUT = 'flex-1 min-w-0 border-0 outline-none bg-transparent text-sm text-[#0f172b] placeholder:text-[#5b6b86]';
export const CP_LABEL = 'block mb-1.5 text-[11px] font-semibold tracking-[.08em] uppercase text-[#5b6b86]';
export const DECIMAL = /^\d*\.?\d*$/;

export const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
export const money = (n: number) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export interface RulesDraft {
    defaultDiscountPct: string;
    categories: { groupId: string; pct: string }[];
    items: { itemId: string; name: string; type: 'percent' | 'netPrice'; value: string }[];
}

type RuleLike = Pick<CustomerPricingRule, 'defaultDiscountPct' | 'categoryDiscounts' | 'itemOverrides'>;

export const emptyRulesDraft = (): RulesDraft => ({ defaultDiscountPct: '', categories: [], items: [] });

export const rulesToDraft = (r: RuleLike | null | undefined): RulesDraft => ({
    defaultDiscountPct: r?.defaultDiscountPct ? String(r.defaultDiscountPct) : '',
    categories: Object.entries(r?.categoryDiscounts || {}).map(([groupId, pct]) => ({ groupId, pct: String(pct) })),
    items: Object.entries(r?.itemOverrides || {}).map(([itemId, o]) => ({ itemId, name: o.name, type: o.type, value: String(o.value) })),
});

export type RulesResult =
    | { ok: true; defaultDiscountPct: number; categoryDiscounts: Record<string, number>; itemOverrides: Record<string, CustomerItemOverride> }
    | { ok: false; id: string; message: string };

/** Checks the three sections; on failure `id` is the input to focus. */
export const validateRulesDraft = (
    d: RulesDraft,
    opts: { idPrefix: string; groupName: Record<string, string>; itemById: Map<string, Item> }
): RulesResult => {
    const { idPrefix: p, groupName, itemById } = opts;
    const pctOk = (n: number) => Number.isFinite(n) && n > 0 && n <= 100;
    const def = num(d.defaultDiscountPct);
    if (d.defaultDiscountPct.trim() && !pctOk(def)) return { ok: false, id: `${p}-default`, message: 'Enter more than 0 and up to 100%, or leave it empty.' };

    const categoryDiscounts: Record<string, number> = {};
    for (const [idx, c] of d.categories.entries()) {
        if (!c.groupId) continue;
        const v = num(c.pct);
        if (!pctOk(v)) return { ok: false, id: `${p}-cat-${idx}`, message: `Enter more than 0 and up to 100% for ${groupName[c.groupId] || 'this category'}.` };
        categoryDiscounts[c.groupId] = v;
    }

    const itemOverrides: Record<string, CustomerItemOverride> = {};
    for (const [idx, it] of d.items.entries()) {
        const v = num(it.value);
        if (it.type === 'percent' && !pctOk(v)) return { ok: false, id: `${p}-item-${idx}`, message: 'Enter more than 0 and up to 100%.' };
        if (it.type === 'netPrice') {
            const mrp = Number(itemById.get(it.itemId)?.mrp || 0);
            if (!Number.isFinite(v) || v <= 0) return { ok: false, id: `${p}-item-${idx}`, message: 'Enter the fixed price.' };
            if (mrp > 0 && v > mrp) return { ok: false, id: `${p}-item-${idx}`, message: `Price can't be more than MRP ${money(mrp)}.` };
        }
        itemOverrides[it.itemId] = { name: it.name, type: it.type, value: v };
    }

    return { ok: true, defaultDiscountPct: Number.isFinite(def) ? def : 0, categoryDiscounts, itemOverrides };
};

/** "10% on all items · 2 categories · 1 item" */
export const rulesSummary = (r: RuleLike) => {
    const parts: string[] = [];
    if (r.defaultDiscountPct > 0) parts.push(`${r.defaultDiscountPct}% on all items`);
    const c = Object.keys(r.categoryDiscounts || {}).length;
    if (c) parts.push(`${c} ${c === 1 ? 'category' : 'categories'}`);
    const i = Object.keys(r.itemOverrides || {}).length;
    if (i) parts.push(`${i} ${i === 1 ? 'item' : 'items'}`);
    return parts.join(' · ');
};


/** The draft's rules as numbers (invalid / empty rows skipped) — for live previews, not saving. */
export const draftToRules = (d: RulesDraft): RuleLike => ({
    defaultDiscountPct: Number(d.defaultDiscountPct) > 0 ? Number(d.defaultDiscountPct) : 0,
    categoryDiscounts: Object.fromEntries(d.categories
        .filter(c => c.groupId && Number(c.pct) > 0)
        .map(c => [c.groupId, Number(c.pct)])),
    itemOverrides: Object.fromEntries(d.items
        .filter(i => Number(i.value) > 0)
        .map(i => [i.itemId, { name: i.name, type: i.type, value: Number(i.value) }])),
});
