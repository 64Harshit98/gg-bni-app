// Sellar Saathi money, as the app reads it: ledger lines, payouts, balances and
// the words partners see for each. Mirrors functions/src/saathi/types.ts.
import type { DocumentData } from 'firebase/firestore';

export const PLAN_IDS = ['pos_basic', 'pos_pro', 'catalogue_pro', 'enterprise'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type Term = '1y' | '3y';
export const PLAN_NAME: Record<PlanId, string> = { pos_basic: 'Calci', pos_pro: 'POS', catalogue_pro: 'Catalogue', enterprise: 'Enterprise' };
export const TERM_NAME: Record<Term, string> = { '1y': '1 year', '3y': '3 years' };

/** Same rule as canUpgrade in functions/src/saathi/upgrade.ts: the new plan must have
 *  everything the shop has now, and a 3-year shop can't drop to 1 year. */
const INCLUDES: Record<PlanId, PlanId[]> = {
  pos_basic: ['pos_basic'],
  pos_pro: ['pos_basic', 'pos_pro'],
  catalogue_pro: ['pos_basic', 'catalogue_pro'],
  enterprise: ['pos_basic', 'pos_pro', 'catalogue_pro', 'enterprise'],
};
export function isUpgrade(from: { planId: string; term: Term }, to: { planId: string; term: Term }): boolean {
  if (from.term === '3y' && to.term === '1y') return false;
  if (from.planId === to.planId && from.term === to.term) return false;
  return (INCLUDES[to.planId as PlanId] ?? []).includes(from.planId as PlanId);
}

export type LineType =
  | 'new_sale' | 'renewal' | 'upgrade' | 'three_year' | 'addon' | 'calci' | 'offer' | 'recruit'
  | 'referral' | 'handover' | 'sellar_lead' | 'reversal' | 'opening_balance' | 'gst_recovery' | 'bonus_transfer';
export type LineStatus = 'pending' | 'available' | 'bonus_due' | 'locked' | 'processing' | 'paid' | 'reversed' | 'forfeited';
export type PayoutStatus = 'awaiting_invoice' | 'requested' | 'in_batch' | 'paid' | 'rejected';

export const LINE_TYPE_LABEL: Record<LineType, string> = {
  new_sale: 'New shop', renewal: 'Renewal', upgrade: 'Upgrade', three_year: '3-year plan', addon: 'Add-on',
  calci: 'Calci', offer: 'Offer shop', recruit: 'Recruit sale', referral: 'Referral', handover: 'Sent to Sellar', sellar_lead: 'Sellar lead', reversal: 'Refund',
  opening_balance: 'Balance before Saathi', gst_recovery: 'GST not claimable', bonus_transfer: 'Renewal bonus',
};

export const LINE_STATUS: Record<LineStatus, { label: string; cls: string; hint: string }> = {
  pending: { label: 'This week', cls: 'bg-amber-50 text-amber-800', hint: 'Ready to withdraw after Friday' },
  available: { label: 'Available', cls: 'bg-blue-50 text-blue-700', hint: 'You can withdraw this now' },
  bonus_due: { label: 'Renewal bonus', cls: 'bg-violet-50 text-violet-800', hint: 'Yours when the shop renews' },
  locked: { label: 'Locked', cls: 'bg-slate-100 text-slate-700', hint: 'Unlocks with your next own sale' },
  processing: { label: 'On its way', cls: 'bg-sky-50 text-sky-800', hint: 'In a payout Sellar is sending' },
  paid: { label: 'Paid', cls: 'bg-green-50 text-green-800', hint: 'Sent to you' },
  reversed: { label: 'Refunded', cls: 'bg-red-50 text-red-700', hint: 'The shop got its money back' },
  forfeited: { label: 'Lapsed', cls: 'bg-slate-100 text-slate-500', hint: 'The condition was not met in time' },
};

export const PAYOUT_STATUS: Record<PayoutStatus, { label: string; cls: string }> = {
  awaiting_invoice: { label: 'Upload GST invoice', cls: 'bg-amber-50 text-amber-800' },
  requested: { label: 'Asked for', cls: 'bg-sky-50 text-sky-800' },
  in_batch: { label: 'Being sent', cls: 'bg-blue-50 text-blue-700' },
  paid: { label: 'Paid', cls: 'bg-green-50 text-green-800' },
  rejected: { label: 'Sent back', cls: 'bg-red-50 text-red-700' },
};

export interface Balances { available: number; pending: number; bonusDue: number; locked: number; processing: number; paidTotal: number; lifetime: number }
export const ZERO_BALANCES: Balances = { available: 0, pending: 0, bonusDue: 0, locked: 0, processing: 0, paidTotal: 0, lifetime: 0 };

export interface Line {
  id: string;
  agentId: string;
  companyId: string | null;
  companyName: string;
  saleId: string | null;
  plan: PlanId | null;
  term: Term | null;
  type: LineType;
  portion: 'main' | 'bonus' | 'full';
  basis: number;
  amount: number;
  status: LineStatus;
  availableAt: Date | null;
  bonusDueAt: Date | null;
  bonusCondition: 'renewal' | 'shopActive' | null;
  payoutId: string | null;
  month: string;
  note: string;
  createdAt: Date | null;
}

export interface PayoutRec {
  id: string;
  agentId: string;
  agentName: string;
  gross: number;
  gst: number;
  tds: number;
  net: number;
  method: { type: 'upi' | 'bank'; upiId: string | null; account: string | null; ifsc: string | null; holder: string };
  invoiceFile: string | null;
  gstClaimable: boolean;
  status: PayoutStatus;
  auto: boolean;
  batchId: string | null;
  utr: string | null;
  note: string;
  requestedAt: Date | null;
  paidAt: Date | null;
  lineCount: number;
}

export const toDate = (v: unknown): Date | null => {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof (v as { toDate?: () => Date }).toDate === 'function') return (v as { toDate: () => Date }).toDate();
  if (typeof v === 'string' || typeof v === 'number') { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; }
  return null;
};
export const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const planOf = (v: unknown): PlanId | null => ((PLAN_IDS as readonly string[]).includes(v as string) ? (v as PlanId) : null);

export function toLine(id: string, x: DocumentData): Line {
  return {
    id,
    agentId: str(x.agentId),
    companyId: str(x.companyId) || null,
    companyName: str(x.companyName),
    saleId: str(x.saleId) || null,
    plan: planOf(x.plan),
    term: x.term === '3y' ? '3y' : x.term === '1y' ? '1y' : null,
    type: (str(x.type) || 'new_sale') as LineType,
    portion: x.portion === 'bonus' ? 'bonus' : x.portion === 'main' ? 'main' : 'full',
    basis: num(x.basis),
    amount: num(x.amount),
    status: (str(x.status) || 'pending') as LineStatus,
    availableAt: toDate(x.availableAt),
    bonusDueAt: toDate(x.bonusDueAt),
    bonusCondition: x.bonusCondition === 'shopActive' ? 'shopActive' : x.bonusCondition === 'renewal' ? 'renewal' : null,
    payoutId: str(x.payoutId) || null,
    month: str(x.month),
    note: str(x.note),
    createdAt: toDate(x.createdAt),
  };
}

export function toPayout(id: string, x: DocumentData): PayoutRec {
  const m = (x.method && typeof x.method === 'object' ? x.method : {}) as Record<string, unknown>;
  return {
    id,
    agentId: str(x.agentId),
    agentName: str(x.agentName),
    gross: num(x.gross),
    gst: num(x.gst),
    tds: num(x.tds),
    net: num(x.net),
    method: {
      type: m.type === 'bank' ? 'bank' : 'upi',
      upiId: str(m.upiId) || null,
      account: str(m.account) || null,
      ifsc: str(m.ifsc) || null,
      holder: str(m.holder),
    },
    invoiceFile: str(x.invoiceFile) || null,
    gstClaimable: x.gstClaimable !== false,
    status: (str(x.status) || 'requested') as PayoutStatus,
    auto: !!x.auto,
    batchId: str(x.batchId) || null,
    utr: str(x.utr) || null,
    note: str(x.note),
    requestedAt: toDate(x.requestedAt),
    paidAt: toDate(x.paidAt),
    lineCount: Array.isArray(x.lineIds) ? x.lineIds.length : 0,
  };
}

export function toBalances(v: unknown): Balances {
  const b = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    available: num(b.available), pending: num(b.pending), bonusDue: num(b.bonusDue), locked: num(b.locked),
    processing: num(b.processing), paidTotal: num(b.paidTotal), lifetime: num(b.lifetime),
  };
}

/** Where a payout goes, without the full account number. */
export const methodText = (m: PayoutRec['method']) =>
  (m.type === 'upi' ? `UPI ${m.upiId || ''}` : `Bank ●●●● ${(m.account || '').slice(-4)}`);

/** Calendar month in India time, YYYY-MM (the key of agents/{uid}/months). */
export function istMonth(d: Date): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 7);
}

export const planText = (plan: PlanId | null, term: Term | null) =>
  (plan ? `${PLAN_NAME[plan]}${term === '3y' ? ', 3 years' : ''}` : '');

/** How the plan id on a company reads: "pos_pro" or "pos_pro:3y" or "enterprise_lite". */
export function shopPlanText(pack: string, term?: string): string {
  if (!pack) return 'No plan';
  if (pack === 'enterprise_lite') return 'Free plan';
  const [id, t] = pack.split(':');
  const name = PLAN_NAME[id as PlanId] || id!.replace(/_/g, ' ');
  return (t || term) === '3y' ? `${name}, 3 years` : name;
}

/** A paid shop: matches isPaidShop in functions/src/shared/phone.ts. */
export function isPaidShop(c: { hasPaid?: unknown; isTrial?: unknown; pack?: unknown }): boolean {
  if (c.hasPaid === true) return true;
  return c.isTrial === false && c.pack !== 'enterprise_lite' && c.hasPaid !== false;
}
