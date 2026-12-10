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

export const isLitePlan = (plan: string | null | undefined): boolean =>
    String(plan || '').toLowerCase().trim() === PLANS.ENTERPRISE_LITE;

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
