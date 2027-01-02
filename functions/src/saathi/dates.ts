// Calendar helpers in India time (UTC+5:30, no daylight saving).
const IST_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;

/** The same instant shifted so its UTC fields read as India time. */
const shift = (d: Date) => new Date(d.getTime() + IST_MS);

/** YYYY-MM of the India calendar month containing `d`. */
export function istMonth(d: Date): string {
    const s = shift(d);
    return `${s.getUTCFullYear()}-${String(s.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** YYYY-MM of the month before `month`. */
export function prevMonth(month: string): string {
    const [y, m] = month.split("-").map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** Months from `a` to `b` (YYYY-MM), b after a gives a positive number. */
export function monthsBetween(a: string, b: string): number {
    const [ya, ma] = a.split("-").map(Number);
    const [yb, mb] = b.split("-").map(Number);
    return (yb - ya) * 12 + (mb - ma);
}

/** `d` plus `n` calendar months, same time of day (clamped to the month's last day). */
export function addMonths(d: Date, n: number): Date {
    const s = shift(d);
    const day = s.getUTCDate();
    const t = new Date(Date.UTC(
        s.getUTCFullYear(),
        s.getUTCMonth() + n,
        1,
        s.getUTCHours(),
        s.getUTCMinutes(),
        s.getUTCSeconds(),
    ));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(day, last));
    return new Date(t.getTime() - IST_MS);
}

/** Whole calendar months from `start` to `now`; a part month doesn't count. */
export function wholeMonthsUsed(start: Date, now: Date): number {
    if (now <= start) return 0;
    let n = 0;
    while (addMonths(start, n + 1) <= now) n++;
    return n;
}

/**
 * The payout cut-off a sale paid at `paidAt` waits for: the first Friday 23:59 India time
 * after it. A sale paid on Friday before 23:59 makes that Friday.
 */
export function nextFridayCutoff(paidAt: Date): Date {
    const s = shift(paidAt);
    const dow = s.getUTCDay(); // 0 Sunday … 5 Friday
    const ahead = (5 - dow + 7) % 7;
    const cut = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() + ahead, 23, 59, 0));
    let out = new Date(cut.getTime() - IST_MS);
    if (out < paidAt) out = new Date(out.getTime() + 7 * DAY_MS);
    return out;
}

/** End of the India day `addDays` after `d` (23:59:59.999). */
export function istEndOfDay(d: Date, addDays = 0): Date {
    const s = shift(d);
    const t = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() + addDays, 23, 59, 59, 999);
    return new Date(t - IST_MS);
}

export const asDate = (v: unknown): Date | null => {
    if (!v) return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
    const t = v as {toDate?: () => Date; seconds?: number; _seconds?: number};
    if (typeof t.toDate === "function") return t.toDate();
    if (typeof t.seconds === "number") return new Date(t.seconds * 1000);
    if (typeof t._seconds === "number") return new Date(t._seconds * 1000);
    if (typeof v === "string" || typeof v === "number") {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
};

export const round2 = (n: number) => Math.round(n * 100) / 100;
