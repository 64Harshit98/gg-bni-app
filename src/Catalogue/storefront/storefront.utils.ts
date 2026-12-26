import type { Item, ItemGroup } from '../../constants/models';
import { safeGet } from '../../lib/safeStorage';
import { readLeadData } from './buyerStorage';

// Same slug rule the storefront has always used for category links, so old links keep working.
export const slugify = (name: string) =>
    name.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');

/** Category link segment. Names with no latin letters/digits (Hindi, emoji) slugify to '', so fall back to the id. */
export const categorySlug = (g: { id?: string; name: string }) => slugify(g.name) || String(g.id);

// Paths that are pages of their own on a shop subdomain, never a category slug.
export const RESERVED_SLUGS = new Set(['checkout']);

export const getItemGroupIds = (item: Item): string[] => [
    ...(item.itemGroupId ? [item.itemGroupId] : []),
    ...(item.itemGroupIds || []),
];

export const itemInGroup = (item: Item, groupId: string) => getItemGroupIds(item).includes(groupId);

// Every photo the item has: the cover (imageUrl) first, then the gallery. Excel bulk upload only
// updates imageUrl, so it can differ from imageUrls[0]; blank entries are dropped.
// Open Library returns a 1x1 blank GIF (status 200) when a cover is missing; default=false makes it a real 404
const fixCoverUrl = (u: string) =>
    /^https?:\/\/covers\.openlibrary\.org\//i.test(u) && !/[?&]default=/.test(u)
        ? `${u}${u.includes('?') ? '&' : '?'}default=false`
        : u;

export const getItemImages = (item: Item): string[] =>
    [...new Set([item.imageUrl, ...(item.imageUrls || [])]
        .filter((u): u is string => typeof u === 'string' && u.trim() !== '')
        .map(fixCoverUrl))];

// Thumbnail of a photo, if one was made at upload (or by scripts/thumbs-backfill).
const thumbOf = (item: Item, url: string): string | undefined =>
    item.thumbs?.find((t) => t && t.src === url && typeof t.thumb === 'string' && t.thumb.trim() !== '')?.thumb;

/**
 * The item's photos for small places (cards, rails, category tiles, swatches):
 * same order as getItemImages, each replaced by its thumbnail when there is one.
 * Pair with getItemImages(item) as the full-size fallback at the same positions.
 */
export const getItemThumbs = (item: Item): string[] =>
    getItemImages(item).map((url) => thumbOf(item, url) ?? url);

/** Thumbnail first, then the full photo it came from — for fallback chains (CategoryTile). */
export const getItemThumbsWithFallback = (item: Item): string[] =>
    getItemImages(item).flatMap((url) => {
        const thumb = thumbOf(item, url);
        return thumb ? [thumb, url] : [url];
    });

/** Category slug for an item: its first real category. */
export const findItemGroup = (item: Item, groups: ItemGroup[]) => {
    const ids = getItemGroupIds(item).filter((id) => id !== 'uncategorized');
    return groups.find((g) => g.id && ids.includes(g.id));
};

export const itemSlug = (item: Item) => slugify(item.name) || String(item.id);

/** Public address of a product page: <shop>.sellar.in/<category>/<item>, or the app link while the shop has no subdomain. */
export const productPageUrl = (item: Item, categoryName: string, companyId: string, subdomain?: string | null) => {
    const path = `${slugify(categoryName)}/${itemSlug(item)}`;
    return subdomain ? `https://${subdomain}.sellar.in/${path}` : `${window.location.origin}/${companyId}/${path}`;
};

/** Every item linked to this one through `variants` (links can be one-way), in catalogue order. */
export const variantGroup = (item: Item, listed: Item[]) => {
    const visited = new Set<string>();
    const queue = [String(item.id)];
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const cur = listed.find((i) => String(i.id) === id);
        if (!cur) continue;
        (cur.variants || []).map(String).forEach((v: string) => { if (!visited.has(v) && listed.some((i) => String(i.id) === v)) queue.push(v); });
        listed.forEach((i) => { if ((i.variants || []).map(String).includes(id) && !visited.has(String(i.id))) queue.push(String(i.id)); });
    }
    return listed.filter((i) => visited.has(String(i.id)));
};

/** Finds the item for a product URL segment: by name slug inside the category first, then by id. */
export const findItemBySlug = (items: Item[], slug: string, groupId?: string) => {
    const inGroup = groupId ? items.filter((i) => itemInGroup(i, groupId)) : items;
    return inGroup.find((i) => itemSlug(i) === slug)
        ?? items.find((i) => String(i.id) === slug)
        ?? items.find((i) => itemSlug(i) === slug);
};

export type PriceRounding = { enabled: boolean; interval: number };

/** Reads the Round off setting from catalogue-sales-settings. Missing fields fall back to the defaults (ON, nearest 1). */
export const getPriceRounding = (
    settings?: { enableRounding?: boolean; roundingInterval?: number } | null
): PriceRounding => ({
    enabled: settings?.enableRounding ?? true,
    interval: Number(settings?.roundingInterval ?? 1) || 1,
});

/** Rounds a price to the interval chosen in Catalogue Sales Settings (e.g. 1, 0.5, 10). */
export const roundToInterval = (value: number, rounding?: PriceRounding) => {
    if (!rounding?.enabled || !(rounding.interval > 0)) return value;
    return Number((Math.round(value / rounding.interval) * rounding.interval).toFixed(2));
};

export const formatINR = (n: number, decimals = false) =>
    (Number(n) < 0 ? '-₹' : '₹') + Math.abs(Number(n || 0)).toLocaleString('en-IN', decimals
        ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
        : { maximumFractionDigits: 2 });

export const whatsappUrl = (rawNumber?: string, message?: string) => {
    const digits = (rawNumber || '').replace(/\D/g, '');
    if (!digits) return null;
    const full = digits.length === 10 ? `91${digits}` : digits;
    return `https://wa.me/${full}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
};

export const formatPhone = (raw?: string) => {
    const d = (raw || '').replace(/\D/g, '').slice(-10);
    return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : raw || '';
};

/** Owner may type "instagram.com/shop": add https:// so it opens outside the app. Only http(s) is allowed, so "javascript:" links can't be saved. */
export const normalizeUrl = (raw: string) => {
    const u = raw.trim();
    if (!u) return '';
    if (/^https?:\/\//i.test(u)) return u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(u) && !/^[^/]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(u)) return '';
    return `https://${u}`;
};

export const initialsOf = (name?: string) =>
    (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');

export const getLeadData = readLeadData;
export const isLeadSubmitted = () => safeGet('leadSubmitted') === 'true';

/** A cart line: the catalogue item plus the fields the cart adds to it. */
export type CartLineItem = Item & { tierId?: string; tierLabel?: string; groupid?: string; groupId?: string; baseSalesPrice?: number };
