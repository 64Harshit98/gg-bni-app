// Per-company Firestore usage meter.
//
// Firestore only reports project-wide totals, so per-shop cost has to be
// counted on the client. meteredFirestore.ts (swapped in for 'firebase/firestore'
// by the Vite plugin in vite.config.ts) calls record() for every billed read,
// write and delete; this module buffers the counts in memory and flushes them
// every few minutes as increments into:
//
//   companies/{companyId}/usage/{YYYY-MM-DD}
//     reads, writes, deletes
//     byCollection: { 'sales': {r, w, d}, 'users/artifacts': {...}, ... }
//     byHour:       { '14': {r, w, d}, ... }          (device-local hour)
//     bySource:     { '/sales|items': {r, w, d}, 'storefront /catalogue|items': {...},
//                     'live /|items': {...}, ... }    (screen | collection)
//
// The screen is taken when the call starts (meteredFirestore passes it in), not
// when it finishes. A listener is labelled 'live <screen it was opened on>' —
// it keeps reading changes while the app stays open, whatever screen is shown.
//
// Attribution: the company comes from the document path (companies/{id}/...),
// so a storefront visitor reading a shop's items is billed to that shop. Paths
// outside companies/ fall back to the signed-in user's company. Super admins
// and partners are 'platform' actors — everything they read goes to _platform,
// not to the shops they happen to be looking at.
//
// This file and meteredFirestore.ts import the REAL 'firebase/firestore' (the
// Vite plugin skips this folder), so the flush writes are never metered.
//
// Local backup: unsent counts (the buffer plus any flush still waiting for the
// server) are mirrored to localStorage under a per-tab key, so a crash, a
// killed tab or closing while offline doesn't lose them. Each tab holds a Web
// Lock named after its key while it is alive; when a tab starts, it sends the
// counts of every key whose lock is no longer held (tabs that are gone) and
// deletes them. A shared 'recover' lock stops two new tabs from claiming the
// same leftovers. Without the Web Locks API nothing is stored — there would be
// no safe way to tell a dead tab's counts from a live one's.

import { doc, increment, serverTimestamp, setDoc, type Firestore } from 'firebase/firestore';
import { getSubdomain } from '../subdomain';

export type MeterKind = 'r' | 'w' | 'd';

interface Counts {
  r: number;
  w: number;
  d: number;
}

interface Bucket {
  companyId: string;
  day: string;
  total: Counts;
  byCollection: Record<string, Counts>;
  byHour: Record<string, Counts>;
  /** 'screen|collection' → counts. Optional: backups from before it existed lack it. */
  bySource?: Record<string, Counts>;
  /** 'YYYY-MM-DDTHH' (UTC) → counts. Firebase's quota day starts at midnight
   *  Pacific, which is always a whole UTC hour (IST hours are 30 min off), so
   *  the Usage page rebuilds the console's day from these. */
  byUtcHour?: Record<string, Counts>;
}

export interface MeterActor {
  /** The signed-in user's company — used when a path has no company in it. */
  companyId?: string | null;
  /** Super admins / partners: bill everything to _platform. */
  platform?: boolean;
}

export const PLATFORM_COMPANY = '_platform';
const FLUSH_INTERVAL_MS = 10 * 60 * 1000;
const enabled = import.meta.env.VITE_FIRESTORE_METER !== 'off';

let actor: MeterActor | null = null;
let firestore: Firestore | null = null;
let buffer = new Map<string, Bucket>();
// Buckets handed to setDoc but not yet confirmed — kept in the local backup
// until the server accepts them.
const inflight = new Set<Bucket>();
let started = false;

const STORE_PREFIX = 'fsMeter:';
const RECOVER_LOCK = `${STORE_PREFIX}recover`;
const storeKey = `${STORE_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
let persistOn = false;
let persistTimer: ReturnType<typeof setTimeout> | undefined;

export const setMeterActor = (next: MeterActor | null): void => {
  actor = next;
};

/** The flush needs a Firestore instance; take it from the first ref we see
 *  rather than importing lib/Firebase (which would be an import cycle). */
export const noteFirestore = (instance: Firestore | undefined): void => {
  if (instance && !firestore) firestore = instance;
};

// 'companies/abc/sales/x1/payments/p9' segments after the company -> 'sales/payments'.
const collectionKey = (segs: string[]): string => segs.filter((_, i) => i % 2 === 0).join('/');

export const attributePath = (path: string): { companyId: string; collection: string } => {
  const segs = path.split('/').filter(Boolean);
  const fallbackCompany = actor?.companyId || PLATFORM_COMPANY;

  let companyId: string;
  let collection: string;
  if (segs[0] === '**') {
    // collectionGroup query: no company in the path.
    companyId = fallbackCompany;
    collection = `*/${segs[1] ?? '?'}`;
  } else if (segs[0] === 'companies' && segs.length >= 2) {
    companyId = segs[1];
    collection = collectionKey(segs.slice(2)) || 'companies';
  } else {
    companyId = fallbackCompany;
    collection = collectionKey(segs) || '?';
  }
  if (actor?.platform) companyId = PLATFORM_COMPANY;
  return { companyId, collection };
};

const zero = (): Counts => ({ r: 0, w: 0, d: 0 });
const pad = (n: number) => String(n).padStart(2, '0');

// ─── Screen labels ────────────────────────────────────────
// A path segment that is a record id (Firestore auto-id, barcode, invoice id):
// everything from it on is per-record detail, so it's cut off to keep the
// number of distinct labels small.
const ID_LIKE = /^[A-Za-z0-9]{20,}$|^(?=.*\d)[\w-]{8,}$/;
const MAX_SOURCES_PER_BUCKET = 200;

/** '/sales', '/reports/item-report', 'storefront /catalogue', … */
export const screenOf = (pathname: string, storefrontHost = false): string => {
  if (storefrontHost) return 'storefront';
  const out: string[] = [];
  for (const raw of pathname.split('/').filter(Boolean).slice(0, 3)) {
    let seg = raw;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      // keep it encoded
    }
    if (ID_LIKE.test(seg)) {
      out.push(':id');
      break;
    }
    out.push(seg.toLowerCase().slice(0, 40));
  }
  // Public routes (see routes.tsx): /catalogue/:companyId, /checkout/:companyId,
  // /:companyId/:groupId[/:itemSlug], /download-bill/:companyId/:invoiceId.
  if (out[0] === ':id') return 'storefront /category';
  if ((out[0] === 'catalogue' || out[0] === 'checkout') && out[1] === ':id') return `storefront /${out[0]}`;
  if (out[0] === 'download-bill') return 'bill download';
  return `/${out.join('/')}`;
};

export const currentScreen = (): string => {
  try {
    if (typeof window === 'undefined' || !window.location) return 'background';
    return screenOf(window.location.pathname, getSubdomain() !== null);
  } catch {
    return '?';
  }
};

export const record = (path: string, kind: MeterKind, n: number, source = currentScreen()): void => {
  if (!enabled || !(n > 0)) return;
  try {
    const { companyId, collection } = attributePath(path);
    const now = new Date();
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const hour = pad(now.getHours());
    const key = `${companyId}|${day}`;

    let b = buffer.get(key);
    if (!b) {
      b = { companyId, day, total: zero(), byCollection: {}, byHour: {}, bySource: {}, byUtcHour: {} };
      buffer.set(key, b);
    }
    b.total[kind] += n;
    (b.byCollection[collection] ??= zero())[kind] += n;
    (b.byHour[hour] ??= zero())[kind] += n;
    ((b.byUtcHour ??= {})[now.toISOString().slice(0, 13)] ??= zero())[kind] += n;
    const sources = (b.bySource ??= {});
    let sourceKey = `${source}|${collection}`;
    if (!(sourceKey in sources) && Object.keys(sources).length >= MAX_SOURCES_PER_BUCKET) sourceKey = 'other|other';
    (sources[sourceKey] ??= zero())[kind] += n;
    start();
    schedulePersist();
  } catch (err) {
    // Metering must never break a real Firestore call.
    console.warn('[firestoreMeter] record failed', err);
  }
};

const addInto = (into: Counts, from: Counts) => {
  into.r += from.r;
  into.w += from.w;
  into.d += from.d;
};

// Put an unsent bucket back so its counts go out with the next flush.
const mergeBack = (b: Bucket) => {
  const key = `${b.companyId}|${b.day}`;
  const cur = buffer.get(key);
  if (!cur) {
    buffer.set(key, b);
    return;
  }
  addInto(cur.total, b.total);
  for (const [k, c] of Object.entries(b.byCollection)) addInto((cur.byCollection[k] ??= zero()), c);
  for (const [k, c] of Object.entries(b.byHour)) addInto((cur.byHour[k] ??= zero()), c);
  for (const [k, c] of Object.entries(b.bySource ?? {})) addInto(((cur.bySource ??= {})[k] ??= zero()), c);
  for (const [k, c] of Object.entries(b.byUtcHour ?? {})) addInto(((cur.byUtcHour ??= {})[k] ??= zero()), c);
};

const incrementsOf = (c: Counts) => {
  const out: Record<string, ReturnType<typeof increment>> = {};
  if (c.r) out.r = increment(c.r);
  if (c.w) out.w = increment(c.w);
  if (c.d) out.d = increment(c.d);
  return out;
};

const mapIncrements = (m: Record<string, Counts>) =>
  Object.fromEntries(Object.entries(m).map(([k, c]) => [k, incrementsOf(c)]));

export const flushMeter = async (): Promise<void> => {
  const fs = firestore;
  if (!fs || buffer.size === 0) return;
  const pending = buffer;
  buffer = new Map();
  pending.forEach((b) => inflight.add(b));

  await Promise.all(
    [...pending.values()].map(async (b) => {
      try {
        await setDoc(
          doc(fs, 'companies', b.companyId, 'usage', b.day),
          {
            companyId: b.companyId,
            day: b.day,
            // Always send all three totals — the rule checks each is an int.
            reads: increment(b.total.r),
            writes: increment(b.total.w),
            deletes: increment(b.total.d),
            byCollection: mapIncrements(b.byCollection),
            byHour: mapIncrements(b.byHour),
            bySource: mapIncrements(b.bySource ?? {}),
            byUtcHour: mapIncrements(b.byUtcHour ?? {}),
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      } catch (err) {
        // A rules rejection will never succeed on retry — drop it instead of
        // letting the buffer grow forever. Anything else: try again next flush.
        if ((err as { code?: string })?.code === 'permission-denied') {
          console.warn('[firestoreMeter] usage write denied for', b.companyId, err);
        } else {
          mergeBack(b);
        }
      } finally {
        inflight.delete(b);
      }
    }),
  );
  persistNow();
};

// ─── Local backup ─────────────────────────────────────────

const isBucket = (v: unknown): v is Bucket => {
  const b = v as Partial<Bucket> | null;
  return !!b && typeof b.companyId === 'string' && typeof b.day === 'string'
    && !!b.total && typeof b.total.r === 'number' && typeof b.total.w === 'number' && typeof b.total.d === 'number'
    && typeof b.byCollection === 'object' && typeof b.byHour === 'object';
};

/** Write this tab's unsent counts to localStorage now. */
export const persistNow = (): void => {
  clearTimeout(persistTimer);
  persistTimer = undefined;
  if (!persistOn) return;
  try {
    const all = [...buffer.values(), ...inflight];
    if (all.length) localStorage.setItem(storeKey, JSON.stringify(all));
    else localStorage.removeItem(storeKey);
  } catch {
    // Storage full or blocked — counts still go out with the next flush.
  }
};

// Many reads arrive in bursts; one storage write per burst is enough.
const schedulePersist = () => {
  if (persistOn && !persistTimer) persistTimer = setTimeout(persistNow, 2000);
};

const startPersistence = (flushSoon: () => void) => {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  try {
    if (!locks || typeof localStorage === 'undefined') return;
  } catch {
    return; // localStorage access can throw when site data is blocked
  }
  persistOn = true;

  // Held until this tab goes away; that's how other tabs know our key is live.
  locks.request(storeKey, () => new Promise<void>(() => {})).catch(() => {});

  locks.request(RECOVER_LOCK, async () => {
    const state = await locks.query();
    const live = new Set([...(state.held ?? []), ...(state.pending ?? [])].map((l) => l.name));
    let recovered = 0;
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(STORE_PREFIX) || key === storeKey || live.has(key)) continue;
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(key) || '[]');
        if (Array.isArray(saved)) {
          for (const b of saved) {
            if (isBucket(b)) {
              mergeBack(b);
              recovered++;
            }
          }
        }
      } catch {
        // Corrupt entry — drop it.
      }
      localStorage.removeItem(key);
    }
    if (recovered) {
      persistNow(); // now held under our own key
      flushSoon();
    }
  }).catch(() => {});
};

/** Current unflushed counts — for debugging and tests. */
export const peekMeter = (): Bucket[] => [...buffer.values()];

/** Tests only: drop unflushed counts and the actor. */
export const resetMeterForTests = (): void => {
  buffer = new Map();
  inflight.clear();
  actor = null;
};

const start = () => {
  if (started || typeof window === 'undefined') return;
  started = true;
  const flush = () => void flushMeter();
  setInterval(flush, FLUSH_INTERVAL_MS);
  // Tab hidden / closing is the last reliable moment to get counts out —
  // back them up locally first in case the flush doesn't make it.
  const leaving = () => {
    persistNow();
    flush();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leaving();
  });
  window.addEventListener('pagehide', leaving);
  // Leftovers from closed tabs: send them shortly after startup, once the
  // app's own first reads have told us which Firestore instance to use.
  startPersistence(() => setTimeout(flush, 30_000));
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__firestoreMeter = { peek: peekMeter, flush: flushMeter };
  }
};
