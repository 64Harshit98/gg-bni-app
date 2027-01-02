// Sellar Saathi tiers and reward meters, from the tech list (Jan–Feb section).
// The numbers will move to saathiConfig when the tier engine is built; keep them here until then.
//
// Tiers: paid sales a month (the quarter's sales divided by 3) AND active shops.
// Sales = new POS, Catalogue and Enterprise shops; not Calci, offers, add-ons or renewals.
// Checked on the last day of each calendar quarter. Silver can also be reached at any month-end
// on that month's sales. Moving down needs two weak quarters in a row.

export type TierName = 'Bronze' | 'Silver' | 'Gold' | 'Platinum' | 'Diamond';

export interface Tier {
  name: TierName;
  /** Paid sales a month needed (quarter average). */
  sales: number;
  /** Active shops needed. */
  active: number;
  /** Renewal commission rate. */
  renewal: number;
  /** Sellar leads a month. */
  leads: number;
  /** Can get Sellar's lapsed customers handed over. */
  handovers: boolean;
  theme: { solid: string; mid: string; tint: string; accent: string; ink: string };
}

export const TIERS: Tier[] = [
  { name: 'Bronze', sales: 0, active: 0, renewal: 0.10, leads: 0, handovers: false,
    theme: { solid: '#8c4a1d', mid: '#b5662c', tint: '#f8ebe0', accent: '#cd7f32', ink: '#6b3712' } },
  { name: 'Silver', sales: 3, active: 10, renewal: 0.15, leads: 0, handovers: false,
    theme: { solid: '#4b5563', mid: '#77818e', tint: '#eef1f4', accent: '#c4cad3', ink: '#374151' } },
  { name: 'Gold', sales: 6, active: 30, renewal: 0.20, leads: 25, handovers: true,
    theme: { solid: '#7a5a00', mid: '#a67b00', tint: '#fdf3d6', accent: '#f2c230', ink: '#5c4400' } },
  { name: 'Platinum', sales: 10, active: 100, renewal: 0.25, leads: 50, handovers: true,
    theme: { solid: '#2f5563', mid: '#4d7a89', tint: '#e4eff2', accent: '#b9d3dc', ink: '#24434e' } },
  { name: 'Diamond', sales: 20, active: 250, renewal: 0.25, leads: 100, handovers: true,
    theme: { solid: '#3730a3', mid: '#5650cf', tint: '#ebeafd', accent: '#a5b4fc', ink: '#2e2785' } },
];

export function tierOf(name: string | null | undefined): Tier {
  const n = (name || '').trim().toLowerCase();
  return TIERS.find((t) => t.name.toLowerCase() === n) || TIERS[0]!;
}

export function nextTier(t: Tier): Tier | null {
  return TIERS[TIERS.indexOf(t) + 1] || null;
}

/** Calendar quarter containing `now`: start, end (last day 23:59) and days left. */
export function quarterOf(now: Date) {
  const q = Math.floor(now.getMonth() / 3);
  const start = new Date(now.getFullYear(), q * 3, 1);
  const end = new Date(now.getFullYear(), q * 3 + 3, 0, 23, 59, 59);
  const daysLeft = Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 86_400_000));
  return { start, end, daysLeft, label: `Q${q + 1}` };
}

export interface Goal { label: string; have: number; need: number; pct: number; left: number }
const goal = (label: string, have: number, need: number): Goal =>
  ({ label, have, need, pct: need ? Math.min(1, have / need) : 1, left: Math.max(0, need - have) });

export interface TierStanding {
  tier: Tier;
  next: Tier | null;
  /** Sales this quarter against next tier's sales x 3. */
  sales: Goal | null;
  active: Goal | null;
  /** Bronze only: Silver on this month's sales alone. */
  silverThisMonth: Goal | null;
  /** Both goals met: moves up at quarter end. */
  ready: boolean;
  /** Overall progress: the weaker of the two goals. */
  pct: number;
}

export function tierStanding(input: { tier: string | null | undefined; quarterSales: number; monthSales: number; activeShops: number }): TierStanding {
  const tier = tierOf(input.tier);
  const next = nextTier(tier);
  if (!next) return { tier, next, sales: null, active: null, silverThisMonth: null, ready: false, pct: 1 };
  const sales = goal('Paid sales this quarter', input.quarterSales, next.sales * 3);
  const active = goal('Active shops', input.activeShops, next.active);
  const silverThisMonth = tier.name === 'Bronze' ? goal('Paid sales this month', input.monthSales, next.sales) : null;
  return { tier, next, sales, active, silverThisMonth, ready: sales.left === 0 && active.left === 0, pct: Math.min(sales.pct, active.pct) };
}

// ─── Reward meters ─────────────────────────────────────────────

/** Lifetime paid shops (not Calci or offers): 1, 5, 10, 15, 25, 50, 75, 100, 150, 200, then every 100. */
export function shopStops(upTo: number): number[] {
  const base = [1, 5, 10, 15, 25, 50, 75, 100, 150, 200];
  const out = [...base];
  for (let n = 300; n <= Math.max(300, upTo + 100); n += 100) out.push(n);
  return out;
}
/** Best active-shop count: 10, 25, 60, 120, 250, 400, 750, 1,000. */
export const ACTIVE_STOPS = [10, 25, 60, 120, 250, 400, 750, 1000];
/** Sellar lead rewards start at the 10-shop stop. */
export const LEAD_REWARDS_FROM = 10;

export interface Meter {
  count: number;
  /** Last stop passed (0 when none). */
  prev: number;
  /** Next stop, or null after the last one. */
  next: number | null;
  /** Progress from prev to next. */
  pct: number;
  left: number;
  reached: number[];
  stops: number[];
}

export function meter(count: number, stops: number[]): Meter {
  const reached = stops.filter((s) => count >= s);
  const next = stops.find((s) => count < s) ?? null;
  const prev = reached.length ? reached[reached.length - 1]! : 0;
  const pct = next === null ? 1 : (count - prev) / (next - prev);
  return { count, prev, next, pct: Math.max(0, Math.min(1, pct)), left: next === null ? 0 : next - count, reached, stops };
}

// ─── Counting shops ────────────────────────────────────────────

export interface ShopLite { id: string; pack: string; isTrial: boolean; expiry: Date | null }
export interface SaleLite { companyId: string; type: string; date: Date | null }

const isCalci = (pack: string) => pack.toLowerCase().includes('basic');
// "New Sale" counts; "Renewal" must not, though it contains "new".
const isNewSale = (type: string) => /^\s*new\b/i.test(type);

/**
 * What the dashboard can count before the nightly active-shop job exists:
 * paid shops = shops that ever paid (not Calci); active shops = paid plan still running;
 * sales = "New Sale" commissions on non-Calci shops, by date.
 */
export function partnerCounts(shops: ShopLite[], sales: SaleLite[], now: Date) {
  const byId = new Map(shops.map((s) => [s.id, s]));
  const paid = shops.filter((s) => !s.isTrial && !isCalci(s.pack));
  const active = shops.filter((s) => !s.isTrial && !!s.expiry && s.expiry > now);
  const q = quarterOf(now);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const counted = sales.filter((x) => isNewSale(x.type) && x.date && !isCalci(byId.get(x.companyId)?.pack || ''));
  const quarterSales = new Set(counted.filter((x) => x.date! >= q.start).map((x) => x.companyId || x.date!.toISOString())).size;
  const monthSales = new Set(counted.filter((x) => x.date! >= monthStart).map((x) => x.companyId || x.date!.toISOString())).size;
  return { paidShops: paid.length, activeShops: active.length, quarterSales, monthSales };
}
