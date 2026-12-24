import type { Item } from '../../constants/models';
import { FREE_LIMITS } from '../../constants/freePlan';

// Which plan the open store is on, set when the storefront bundle loads.
// A free store (Enterprise Lite) keeps no "Upcoming" carts: that list is a
// paid feature and firestore.rules refuses the drafts.
let tier: 'lite' | 'paid' = 'paid';

export const setStorefrontPlanTier = (value: string | null | undefined) => {
    tier = value === 'lite' ? 'lite' : 'paid';
};

export const isFreeStore = (): boolean => tier === 'lite';

/**
 * What "Ask a question" does. Customer requests are a paid feature, so on a free
 * store it opens the shop's WhatsApp, or the button is left out (undefined) when
 * the shop has no number.
 */
export const askAction = (ask: () => void, whatsappHref: string | null): (() => void) | undefined => {
    if (!isFreeStore()) return ask;
    return whatsappHref ? () => { window.open(whatsappHref, '_blank', 'noopener'); } : undefined;
};

const createdMs = (item: Item): number => {
    type Stamp = { toMillis?: () => number; seconds?: number } | string | number | Date | null | undefined;
    const t = (item as unknown as { createdAt?: Stamp }).createdAt;
    if (t && typeof t === 'object' && !(t instanceof Date)) {
        if (t.toMillis) return t.toMillis();
        if (typeof t.seconds === 'number') return t.seconds * 1000;
        return Number.MAX_SAFE_INTEGER;
    }
    const ms = t ? new Date(t).getTime() : NaN;
    return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms;
};

/**
 * A free store shows at most 25 live products, the oldest listed first.
 * Mirrors loadStorefrontPayload in functions/lib/index.js.
 */
export const capFreeStoreItems = (items: Item[]): Item[] =>
    items
        .slice()
        .sort((a, b) => createdMs(a) - createdMs(b) || String(a.id).localeCompare(String(b.id)))
        .slice(0, FREE_LIMITS.liveItems);
