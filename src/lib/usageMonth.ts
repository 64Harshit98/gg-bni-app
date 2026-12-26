// IST calendar months for the free plan's monthly counters. Kept free of
// Firebase imports so tests and the rules mirror can use it directly.

const IST_OFFSET_MS = 330 * 60 * 1000;

/** "2027-01" for the IST calendar month `date` falls in. Mirrors monthKeyAt() in firestore.rules. */
export const istMonthKey = (date: Date = new Date()): string => {
    const ist = new Date(date.getTime() + IST_OFFSET_MS);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** The IST month key before `key` ("2027-01" -> "2026-12"). */
export const previousMonthKey = (key: string): string => {
    const [y, m] = key.split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};
