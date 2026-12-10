import catalog from './plans.json';

// Paid plans and prices, read from plans.json. Cloud Functions price the
// payment from their own copy (functions/lib/plans.json); the two must match.

export type PlanTerm = '1y' | '3y';
export type PaidPack = 'pos_pro' | 'enterprise' | 'catalogue_pro' | 'pos_basic';

export interface PlanInfo {
    pack: PaidPack;
    name: string;
    tagline: string;
    prices: Record<PlanTerm, number>;
}

export const PLAN_TAX_RATE: number = catalog.taxRate;
export const PLAN_TERM_DAYS: Record<PlanTerm, number> = catalog.termDays;

/** Plans in the order the upgrade screen shows them. */
export const PAID_PLANS: PlanInfo[] = (catalog.order as PaidPack[]).map(pack => ({
    pack,
    ...(catalog.plans as Record<PaidPack, Omit<PlanInfo, 'pack'>>)[pack],
}));

export const getPlanInfo = (pack: string): PlanInfo | undefined =>
    PAID_PLANS.find(p => p.pack === pack);

/** The id createIciciOrder takes: "pos_pro:3y". */
export const planOrderId = (pack: PaidPack, term: PlanTerm): string => `${pack}:${term}`;

/** Price with 18% GST, rounded to the rupee the same way the server does. */
export const withGst = (amount: number): number => amount + Math.round(amount * PLAN_TAX_RATE);

/** "about ₹4.5 a day" for a price over a term (rounded down to 10 paise). */
export const perDay = (amount: number, term: PlanTerm): number =>
    Math.floor((amount / PLAN_TERM_DAYS[term]) * 10) / 10;
