import { useCallback, useSyncExternalStore } from 'react';

const LARGE_SCREEN_QUERY = '(min-width: 768px)'; // Tailwind `md` = tablet + desktop
const LOCALE = 'en-IN';

export const formatNumber = (
    value: number | string | null | undefined,
    minDecimals = 0,
    maxDecimals = minDecimals,
    group = true
): string => {
    const n = Number(value);
    const safe = Number.isFinite(n) ? n : 0;
    return safe.toLocaleString(LOCALE, {
        minimumFractionDigits: minDecimals,
        maximumFractionDigits: maxDecimals,
        useGrouping: group,
    });
};

/**
 * Indian compact format for very large numbers.
 *  >= 1 L Cr -> "99.99 L Cr"   (1 L Cr = 1,00,00,00,00,000)
 *  >= 1 Cr   -> "12.5 Cr"
 *  >= 1 L    -> "4.5 L"   (only when `from` is lowered to 1e5)
 * Below `from`, the normal formatNumber output is returned.
 */
export const formatCompact = (
    value: number | string | null | undefined,
    opts: { from?: number; decimals?: number } = {}
): string => {
    const { from = 1e7, decimals = 2 } = opts;
    const n = Number(value);
    const safe = Number.isFinite(n) ? n : 0;
    const abs = Math.abs(safe);
    if (abs < from) return formatNumber(safe, 0, decimals);

    const tiers = [
        { v: 1e12, s: 'L Cr' },
        { v: 1e7, s: 'Cr' },
        { v: 1e5, s: 'L' },
    ];
    for (const t of tiers) {
        if (abs >= t.v) return `${formatNumber(safe / t.v, 0, decimals)} ${t.s}`;
    }
    return formatNumber(safe, 0, decimals);
};

const subscribe = (cb: () => void) => {
    const mql = window.matchMedia(LARGE_SCREEN_QUERY);
    mql.addEventListener('change', cb);
    return () => mql.removeEventListener('change', cb);
};
const getSnapshot = () => window.matchMedia(LARGE_SCREEN_QUERY).matches;
const getServerSnapshot = () => false;

export const useIsLargeScreen = () =>
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

/**
 * fmt(value, minDecimals?, maxDecimals?)
 * Commas on tablet/desktop, plain digits on phone.
 */
export const useFormatNumber = () =>
    useCallback(
        (value: number | string | null | undefined, minDecimals = 0, maxDecimals = minDecimals) =>
            formatNumber(value, minDecimals, maxDecimals, true),
        []
    );

/** Same as formatCompact, as a hook for components. */
export const useFormatCompact = () =>
    useCallback(
        (value: number | string | null | undefined, opts?: { from?: number; decimals?: number }) =>
            formatCompact(value, opts),
        []
    );