import { collectionGroup, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../../lib/Firebase';

// Reads the per-company Firestore usage counters written by
// src/lib/firestoreMeter (companies/{id}/usage/{YYYY-MM-DD}) and folds the
// days of a range into one row per company.
//
// The query is a collection-group range on `day`, which needs a
// collection-group single-field index on usage.day (declared in
// firestore.indexes.json). Until it exists Firestore rejects the query with a
// link that creates it — the page shows that link.

export interface UsageCounts { r: number; w: number; d: number }

export interface CompanyUsage {
  companyId: string;
  total: UsageCounts;
  byCollection: Record<string, UsageCounts>;
  byHour: Record<string, UsageCounts>;
  byDay: Record<string, UsageCounts>;
  /** 'screen|collection' → counts (empty for days recorded before it existed). */
  bySource: Record<string, UsageCounts>;
  updatedAt: Date | null;
}

/** 'live /sales|items' → { screen: 'live /sales', collection: 'items' } */
export const splitSource = (key: string) => {
  const i = key.lastIndexOf('|');
  return i < 0 ? { screen: key, collection: '?' } : { screen: key.slice(0, i), collection: key.slice(i + 1) };
};

export const PLATFORM_COMPANY = '_platform';

const zero = (): UsageCounts => ({ r: 0, w: 0, d: 0 });
const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);

const addCounts = (into: UsageCounts, raw: unknown) => {
  const c = (raw ?? {}) as Record<string, unknown>;
  into.r += num(c.r);
  into.w += num(c.w);
  into.d += num(c.d);
};

const addMap = (into: Record<string, UsageCounts>, raw: unknown) => {
  if (!raw || typeof raw !== 'object') return;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) addCounts((into[k] ??= zero()), v);
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Local-date key in the same format the meter writes. */
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export interface UsageDoc {
  /** Parent company id from the doc path — used if the field is missing. */
  pathCompanyId: string;
  data: Record<string, unknown>;
}

// ─── Firebase's quota day (Pacific time) ──────────────────
// The Firebase console and billing count days from midnight Pacific time
// (1:30 pm IST). The meter records whole UTC hours (byUtcHour), and Pacific
// midnight is always a whole UTC hour, so a Pacific day can be rebuilt exactly.

export type DayBasis = 'ist' | 'pacific';
const PACIFIC = 'America/Los_Angeles';
const pacificDateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: PACIFIC, year: 'numeric', month: '2-digit', day: '2-digit' });
const pacificHourFmt = new Intl.DateTimeFormat('en-US', { timeZone: PACIFIC, hour: '2-digit', hourCycle: 'h23' });

/** 'YYYY-MM-DD' of `d` in Pacific time. */
export const pacificDate = (d: Date) => pacificDateFmt.format(d);
/** '00'–'23' hour of `d` in Pacific time. */
export const pacificHour = (d: Date) => pacificHourFmt.format(d).padStart(2, '0').slice(-2);

/** 'YYYY-MM-DD' + n days, calendar arithmetic (no time zone involved). */
export const addDaysKey = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

const utcHourDate = (key: string) => new Date(`${key}:00:00Z`);

export interface HourWindow {
  /** UTC hour keys ('YYYY-MM-DDTHH') inside the window. */
  utcHours: Set<string>;
  /** IST (device-local) usage days that can hold those hours. */
  fetchFrom: string;
  fetchTo: string;
}

/** Every UTC hour whose Pacific date is within [fromP, toP]. */
export const pacificWindow = (fromP: string, toP: string): HourWindow => {
  const utcHours = new Set<string>();
  const [fy, fm, fd] = addDaysKey(fromP, -1).split('-').map(Number);
  const end = Date.parse(`${addDaysKey(toP, 2)}T00:00:00Z`);
  let first: number | null = null;
  let last = 0;
  for (let t = Date.UTC(fy, fm - 1, fd); t < end; t += 3_600_000) {
    const day = pacificDate(new Date(t));
    if (day < fromP || day > toP) continue;
    utcHours.add(new Date(t).toISOString().slice(0, 13));
    first ??= t;
    last = t;
  }
  return {
    utcHours,
    fetchFrom: dayKey(new Date(first ?? Date.now())),
    fetchTo: dayKey(new Date(last || Date.now())),
  };
};

export const aggregateUsage = (docs: UsageDoc[], window?: HourWindow): CompanyUsage[] => {
  const byCompany = new Map<string, CompanyUsage>();
  for (const { pathCompanyId, data } of docs) {
    const companyId = (typeof data.companyId === 'string' && data.companyId) || pathCompanyId;
    let u = byCompany.get(companyId);
    if (!u) {
      u = { companyId, total: zero(), byCollection: {}, byHour: {}, byDay: {}, bySource: {}, updatedAt: null };
      byCompany.set(companyId, u);
    }
    if (window) {
      // Totals, days and hours only from the UTC hours inside the window.
      const hours = (data.byUtcHour ?? {}) as Record<string, unknown>;
      for (const [key, raw] of Object.entries(hours)) {
        if (!window.utcHours.has(key)) continue;
        const at = utcHourDate(key);
        addCounts(u.total, raw);
        addCounts((u.byDay[pacificDate(at)] ??= zero()), raw);
        addCounts((u.byHour[pacificHour(at)] ??= zero()), raw);
      }
    } else {
      const day: UsageCounts = { r: num(data.reads), w: num(data.writes), d: num(data.deletes) };
      addCounts(u.total, day);
      if (typeof data.day === 'string') addCounts((u.byDay[data.day] ??= zero()), day);
      addMap(u.byHour, data.byHour);
    }
    // Per-day maps — in a Pacific window these still cover the whole IST days.
    addMap(u.byCollection, data.byCollection);
    addMap(u.bySource, data.bySource);

    // Millis once normalised for the local cache; a Timestamp straight from Firestore.
    const ts = data.updatedAt as number | { toDate?: () => Date } | null | undefined;
    const at = typeof ts === 'number' ? new Date(ts) : ts?.toDate ? ts.toDate() : null;
    if (at && (!u.updatedAt || at > u.updatedAt)) u.updatedAt = at;
  }
  const rows = [...byCompany.values()];
  // A Pacific window cuts IST days in two; drop shops with nothing inside it.
  return window ? rows.filter((u) => u.total.r || u.total.w || u.total.d) : rows;
};

// ─── Local cache (IndexedDB) ──────────────────────────────
// One record per day: every company's usage doc for that day, plus when it
// was fetched. A past day is "final" once it was fetched at least a full day
// after it ended — devices can still send late counts for it until then
// (a tab closed offline flushes on its next open). Final days are served from
// this device; everything else is re-read from Firestore.

const DB_NAME = 'superAdminUsage';
const STORE = 'days';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CachedDay { day: string; docs: UsageDoc[]; fetchedAt: number }

const parseDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};

const MAX_RANGE_DAYS = 366;

/** Every YYYY-MM-DD from `from` to `to`, inclusive — at most the last 366 days
 *  (a custom range with no start date would otherwise begin in 1970). */
export const daysBetween = (from: string, to: string): string[] => {
  const end = parseDay(to);
  const earliest = new Date(end);
  earliest.setDate(earliest.getDate() - (MAX_RANGE_DAYS - 1));
  const start = parseDay(from) < earliest ? earliest : parseDay(from);
  const out: string[] = [];
  for (const d = start; d <= end; d.setDate(d.getDate() + 1)) out.push(dayKey(d));
  return out;
};

export const isFinal = (c: CachedDay) => {
  const dayEnd = parseDay(c.day);
  dayEnd.setDate(dayEnd.getDate() + 1);
  return c.fetchedAt >= dayEnd.getTime() + DAY_MS;
};

/** Which days can come from the cache, and the span that must be fetched. */
export const planFetch = (days: string[], cached: Map<string, CachedDay>) => {
  const missing = days.filter((d) => {
    const c = cached.get(d);
    return !c || !isFinal(c);
  });
  return {
    fromCache: days.filter((d) => !missing.includes(d)),
    fetch: missing.length ? { from: missing[0], to: missing[missing.length - 1] } : null,
  };
};

let dbPromise: Promise<IDBDatabase> | null = null;
const openDb = () => {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('no IndexedDB'));
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'day' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
};

const readCache = async (days: string[]): Promise<Map<string, CachedDay>> => {
  const out = new Map<string, CachedDay>();
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      for (const day of days) {
        const req = store.get(day);
        req.onsuccess = () => { if (req.result) out.set(day, req.result as CachedDay); };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // No cache available (private mode, blocked storage) — fetch everything.
  }
  return out;
};

const writeCache = async (records: CachedDay[]) => {
  if (!records.length) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      records.forEach((r) => store.put(r));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Not cached this time; the next load fetches again.
  }
};

export const clearUsageCache = async () => {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // nothing to clear
  }
};

export interface UsageLoad {
  rows: CompanyUsage[];
  /** Days served from this device / read from Firestore. */
  cachedDays: number;
  fetchedDays: number;
  /** Firestore documents read for this load. */
  docsRead: number;
  /** Pacific view: company-days recorded before UTC hours existed (left out). */
  missingUtcDocs: number;
}

/**
 * `fromDay`/`toDay` are IST dates for basis 'ist' and Pacific dates for
 * 'pacific' (the Firebase console's day).
 */
export const loadUsage = async (fromDay: string, toDay: string, basis: DayBasis = 'ist'): Promise<UsageLoad> => {
  const window = basis === 'pacific' ? pacificWindow(fromDay, toDay) : undefined;
  const days = window ? daysBetween(window.fetchFrom, window.fetchTo) : daysBetween(fromDay, toDay);
  const cached = await readCache(days);
  const plan = planFetch(days, cached);

  const byDay = new Map<string, UsageDoc[]>(plan.fromCache.map((d) => [d, cached.get(d)!.docs]));
  let docsRead = 0;
  let fetchedDays = 0;

  if (plan.fetch) {
    const snap = await getDocs(
      query(collectionGroup(db, 'usage'), where('day', '>=', plan.fetch.from), where('day', '<=', plan.fetch.to)),
    );
    docsRead = snap.size;
    const fetchedAt = Date.now();
    const fresh = new Map<string, UsageDoc[]>(
      daysBetween(plan.fetch.from, plan.fetch.to).map((d) => [d, []]),
    );
    snap.docs.forEach((d) => {
      const raw = d.data();
      const ts = raw.updatedAt as { toMillis?: () => number } | undefined;
      // Plain data only: IndexedDB would strip the Timestamp's methods.
      const data = { ...raw, updatedAt: ts?.toMillis ? ts.toMillis() : null };
      fresh.get(String(raw.day))?.push({ pathCompanyId: d.ref.parent.parent?.id ?? '?', data });
    });
    fresh.forEach((docs, day) => byDay.set(day, docs));
    fetchedDays = fresh.size;
    void writeCache([...fresh].map(([day, docs]) => ({ day, docs, fetchedAt })));
  }

  const docs = days.flatMap((d) => byDay.get(d) ?? []);
  return {
    rows: aggregateUsage(docs, window),
    cachedDays: plan.fromCache.length,
    fetchedDays,
    docsRead,
    missingUtcDocs: window ? docs.filter((d) => !d.data.byUtcHour && num(d.data.reads) > 0).length : 0,
  };
};

// ─── Cost ─────────────────────────────────────────────────
/** ₹ per 1 lakh (100,000) operations. */
export interface UsageRates { read: number; write: number; del: number }

// Starting values only: Firestore's standard single-region list prices
// ($0.03 / $0.09 / $0.01 per 100k) at ~₹88 per $. Replace them on the page
// with the asia-south2 SKU prices from Cloud Billing. The free daily quota
// is NOT subtracted — this is each shop's gross share.
export const DEFAULT_RATES: UsageRates = { read: 2.64, write: 7.92, del: 0.88 };

export const usageCost = (c: UsageCounts, rates: UsageRates) =>
  (c.r * rates.read + c.w * rates.write + c.d * rates.del) / 100_000;

/** Key with the most reads (falls back to most writes+deletes). */
export const topKey = (m: Record<string, UsageCounts>): string | null => {
  let best: string | null = null;
  let bestScore = -1;
  for (const [k, c] of Object.entries(m)) {
    const score = c.r * 1e6 + c.w + c.d; // reads first, then writes as a tie-break
    if (score > bestScore) {
      best = k;
      bestScore = score;
    }
  }
  return best;
};
