import { PLANS } from '../enums';

// Enterprise Lite (free plan) limits. Bills and orders count per IST calendar
// month and reset on the 1st. firestore.rules enforces the same numbers; keep
// the two in step (search "FREE_LIMITS" in firestore.rules).
export const FREE_LIMITS = {
    salesPerMonth: 50,
    ordersPerMonth: 10,
    items: 100,
    liveItems: 25,
    /** Bill counts that show a warning before the limit. */
    salesWarnAt: [40, 45] as const,
} as const;

export type UsageKind = 'bills' | 'orders' | 'items' | 'live';

/**
 * What a limit reads like for `used`. A trial shop moved to the free plan can
 * be over a limit already, so that case has its own words.
 */
export const usageLine = (kind: UsageKind, used: number, heldOrders = 0): { limit: number; label: string; note: string; state: 'ok' | 'warn' | 'full' } => {
    const limit = { bills: FREE_LIMITS.salesPerMonth, orders: FREE_LIMITS.ordersPerMonth, items: FREE_LIMITS.items, live: FREE_LIMITS.liveItems }[kind];
    const warnAt = { bills: FREE_LIMITS.salesWarnAt[0], orders: limit - 2, items: limit - 10, live: limit - 3 }[kind];
    const label = { bills: 'free bills used', orders: 'free orders used', items: 'free items used', live: 'free live products used' }[kind];
    const state = used >= limit ? 'full' : used >= warnAt ? 'warn' : 'ok';
    const left = limit - used;
    const note = {
        bills: { ok: 'Free every month, resets on the 1st.', warn: `Only ${left} free bill${left === 1 ? '' : 's'} left this month.`, full: 'New bills are locked till the 1st. Old bills, udhaar and sharing stay open.' },
        orders: { ok: 'Free every month, resets on the 1st.', warn: `Only ${left} free order${left === 1 ? '' : 's'} left this month.`, full: 'New orders are held till you upgrade.' },
        items: { ok: `Up to ${FREE_LIMITS.liveItems} of them can be live in your store.`, warn: `Room for ${left} more item${left === 1 ? '' : 's'}.`, full: used > limit ? 'Your items stay. To add new ones, upgrade.' : "Delete one you don't sell to add another, or upgrade." },
        live: { ok: `Customers can see up to ${limit} products in your store.`, warn: `Room for ${left} more live product${left === 1 ? '' : 's'}.`, full: used > limit ? `Customers see ${limit} of them. Hide some to choose which, or upgrade to show all.` : 'Hide one to show another, or upgrade to show all.' },
    }[kind][state];
    if (kind === 'orders' && heldOrders > 0) {
        return { limit, label, state, note: `${heldOrders} order${heldOrders === 1 ? '' : 's'} waiting. Upgrade to open ${heldOrders === 1 ? 'it' : 'them'}.` };
    }
    return { limit, label, note, state };
};

/** What changes when a sign-up trial ends and the shop moves to the free plan. */
export const FREE_PLAN_CHANGES = [
    `${FREE_LIMITS.salesPerMonth} bills and ${FREE_LIMITS.ordersPerMonth} online orders a month`,
    `${FREE_LIMITS.items} items, only ${FREE_LIMITS.liveItems} of them live in your store`,
    'Only you can log in: staff logins switch off',
    'Reports, stock transfer, WhatsApp and store design lock',
    'Every bill carries the SELLAR watermark',
] as const;

export const isLitePlan =(plan: string | null | undefined): boolean =>
    String(plan || '').toLowerCase().trim() === PLANS.ENTERPRISE_LITE;

/** Days an agent has to get a shop they signed up to pay, for full commission. Same as functions/lib/freePlan.js. */
export const AGENT_WINDOW_DAYS = 30;

/** Days left of that window: 30 on the day of sign-up, 0 when it is over. */
export const agentWindowDaysLeft = (signedUpAt: Date, now: Date = new Date()): number =>
    Math.max(0, Math.ceil(AGENT_WINDOW_DAYS - (now.getTime() - signedUpAt.getTime()) / 86_400_000));

/**
 * How many more items may go live, from a list already in memory: Infinity
 * on paid plans. The public store also caps a free shop at 25.
 */
export const freeLiveSlotsLeft = (plan: string | null | undefined, items: ReadonlyArray<{ isListed?: boolean }>): number =>
    isLitePlan(plan) ? Math.max(0, FREE_LIMITS.liveItems - items.filter(i => i.isListed === true).length) : Infinity;

export const LIVE_LIMIT_MESSAGE = `Only ${FREE_LIMITS.liveItems} products can be live on the free plan. Hide one first, or upgrade to show all your products.`;

/** How many more items a free shop may add; Infinity on paid plans. */
export const freeItemSlotsLeft = (plan: string | null | undefined, itemCount: number): number =>
    isLitePlan(plan) ? Math.max(0, FREE_LIMITS.items - itemCount) : Infinity;

export const ITEM_LIMIT_MESSAGE = `The free plan holds ${FREE_LIMITS.items} items. Delete one you don't sell, or upgrade to add every item.`;
