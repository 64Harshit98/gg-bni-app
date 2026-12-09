// Customer tiers (Gold / Silver …): a shared discount rule the owner assigns to customers.
// The validity is set once on the tier; a customer's tier runs from the day it was
// assigned (tierAssignedOn) for that long. The end date is never stored — it is worked
// out here, so changing a tier's validity updates everyone in it.

import type { CustomerPricingRule, CustomerTier, TierValidity } from '../constants/models';
import { omitKeys } from './omitKeys';

/** Local calendar date as YYYY-MM-DD (no timezone shift). */
export const toLocalDate = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

export const todayLocal = (): string => toLocalDate(new Date());

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const parseLocal = (s: string): Date | null => {
    const m = DATE_RE.exec(s || '');
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Last valid day of a period that starts on `from`.
 * 30 days from 1 Jan → 30 Jan; 1 month from 1 Jan → 31 Jan; 1 month from 31 Jan → 28/29 Feb.
 * Null validity (no end) → null.
 */
export const addValidity = (from: string, validity: TierValidity | null | undefined): string | null => {
    if (!validity) return null;
    const start = parseLocal(from);
    const n = Math.floor(Number(validity.value));
    if (!start || !Number.isFinite(n) || n <= 0) return null;

    if (validity.unit === 'days') {
        return toLocalDate(new Date(start.getFullYear(), start.getMonth(), start.getDate() + n - 1));
    }
    // Months: same day-of-month n months later (clamped to that month's end), minus one day.
    const targetMonth = start.getMonth() + n;
    const lastDay = new Date(start.getFullYear(), targetMonth + 1, 0).getDate();
    // That day doesn't exist in the target month (31 Jan + 1 month): run to the month's end.
    if (start.getDate() > lastDay) return toLocalDate(new Date(start.getFullYear(), targetMonth, lastDay));
    return toLocalDate(new Date(start.getFullYear(), targetMonth, start.getDate() - 1));
};

export type TierState = 'none' | 'active' | 'expired';

export interface TierStatus {
    state: TierState;
    /** Last valid day (YYYY-MM-DD); null = no end. Only set when a tier is assigned. */
    until: string | null;
}

/** Whether the customer's assigned tier applies on `today` (YYYY-MM-DD). */
export const tierAssignmentStatus = (
    rule: Pick<CustomerPricingRule, 'tierId' | 'tierAssignedOn'> | null | undefined,
    tier: Pick<CustomerTier, 'id' | 'validity'> | null | undefined,
    today: string = todayLocal()
): TierStatus => {
    if (!rule?.tierId || !tier || tier.id !== rule.tierId) return { state: 'none', until: null };
    const from = rule.tierAssignedOn || '';
    const until = addValidity(from, tier.validity);
    // An unknown start date can't run out; a start in the future (clock skew) counts as started.
    if (until === null) return { state: 'active', until: null };
    return { state: today <= until ? 'active' : 'expired', until };
};

/** Days left including today (0 when expired). Null for no end. */
export const daysLeft = (until: string | null, today: string = todayLocal()): number | null => {
    if (until === null) return null;
    const a = parseLocal(today), b = parseLocal(until);
    if (!a || !b) return null;
    return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1);
};

type RuleLike = Pick<CustomerPricingRule, 'defaultDiscountPct' | 'categoryDiscounts' | 'itemOverrides'>;

/** The customer's own discount (all items / category / item), ignoring any tier. */
export const hasOwnDiscount = (r: RuleLike | null | undefined): boolean =>
    !!r && (Number(r.defaultDiscountPct) > 0
        || Object.keys(r.categoryDiscounts || {}).length > 0
        || Object.keys(r.itemOverrides || {}).length > 0);

/** Anything worth keeping on a customerPricing doc: own discount or a tier. */
export const hasPricing = (r: (RuleLike & Pick<CustomerPricingRule, 'tierId'>) | null | undefined): boolean =>
    !!r && (hasOwnDiscount(r) || !!r.tierId);

/** The rule without its tier assignment. */
export const withoutTier = <T extends Partial<Pick<CustomerPricingRule, 'tierId' | 'tierAssignedOn'>>>(r: T): T =>
    omitKeys(r, ['tierId', 'tierAssignedOn']);

/** "6 months", "30 days", "No end". */
export const validityLabel = (v: TierValidity | null | undefined): string => {
    if (!v || !(Number(v.value) > 0)) return 'No end';
    const n = Number(v.value);
    return `${n} ${v.unit === 'days' ? (n === 1 ? 'day' : 'days') : (n === 1 ? 'month' : 'months')}`;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "31 May 2027" (year dropped when `short` and it is this year). */
export const formatTierDate = (s: string | null | undefined, short = false): string => {
    const d = s ? parseLocal(s) : null;
    if (!d) return '';
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return `${d.getDate()} ${MONTHS[d.getMonth()]}${short && sameYear ? '' : ` ${d.getFullYear()}`}`;
};

/** Preset tier colours (chip tint / dot). */
export const TIER_COLORS = ['#b45309', '#64748b', '#ca8a04', '#7c3aed', '#0f766e', '#be123c'] as const;

/**
 * WhatsApp OTP for tier prices — hidden for now (Meta hasn't allowed the Authentication
 * template on our WhatsApp account yet). Set to true to bring back the switch on
 * Party pricing → Tiers, the Verify step on the bill and the admin template field.
 * The server side (sendTierOtp / verifyTierOtp) stays deployed either way.
 */
export const TIER_OTP_ENABLED = false;

export type TierOtpState = 'off' | 'needed' | 'verified';

/**
 * Whether a tier still waits for its WhatsApp OTP on this bill. `otpOn` is false where
 * OTP isn't used (catalogue orders, editing a saved bill). A verification counts only for
 * the same customer and the same tier it was given for.
 */
export const tierOtpState = (p: {
    otpOn: boolean;
    requireOtp: boolean | undefined;
    partyId: string;
    tierId: string;
    verified: { partyId: string; tierId: string } | null | undefined;
}): TierOtpState => {
    if (!p.otpOn || !p.requireOtp) return 'off';
    return p.verified && p.verified.partyId === p.partyId && p.verified.tierId === p.tierId ? 'verified' : 'needed';
};

/** One place where a customer's own discount and their tier both give a %. */
export interface TierOverlapRow {
    /** '*' = all items (or all other items); otherwise an item group id. */
    key: string;
    own: number;
    tier: number;
    /** The bigger % is used on the bill (own on a tie). */
    winner: 'own' | 'tier';
}

const pctOf = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 100) : 0;
};

/**
 * Where a customer's own pricing and their tier overlap at the "all items" and category
 * level, and which % the bill uses there (the bigger one). Rows with the same % are left
 * out. `items` is true when either side has item prices, which are compared item by item.
 */
export const tierOverlap = (own: RuleLike, tier: RuleLike): { rows: TierOverlapRow[]; items: boolean } => {
    const ownDef = pctOf(own.defaultDiscountPct);
    const tierDef = pctOf(tier.defaultDiscountPct);
    const rows: TierOverlapRow[] = [];
    if (ownDef > 0 && tierDef > 0 && ownDef !== tierDef) {
        rows.push({ key: '*', own: ownDef, tier: tierDef, winner: tierDef > ownDef ? 'tier' : 'own' });
    }
    const groups = new Set([...Object.keys(own.categoryDiscounts || {}), ...Object.keys(tier.categoryDiscounts || {})]);
    groups.forEach(g => {
        const o = pctOf(own.categoryDiscounts?.[g]) || ownDef;
        const t = pctOf(tier.categoryDiscounts?.[g]) || tierDef;
        if (o > 0 && t > 0 && o !== t) rows.push({ key: g, own: o, tier: t, winner: t > o ? 'tier' : 'own' });
    });
    const ownAny = hasOwnDiscount(own);
    const tierAny = hasOwnDiscount(tier);
    const hasItems = (r: RuleLike) => Object.values(r.itemOverrides || {}).some(o => Number(o?.value) > 0);
    return { rows, items: ownAny && tierAny && (hasItems(own) || hasItems(tier)) };
};
