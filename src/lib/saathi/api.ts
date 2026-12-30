// Calls to the saathi* Cloud Functions. Money, ownership, KYC and payouts are all
// server-side; the app only reads (through the rules) and calls these.
import { getFunctions, httpsCallable } from 'firebase/functions';
import { app } from '../Firebase';
import type { PlanId, Term } from './money';

const fns = () => getFunctions(app);

export class SaathiCallError extends Error {
  constructor(public code: string, message: string, public field?: string) {
    super(message);
  }
}

async function call<T>(name: string, data: object = {}, timeout = 60_000): Promise<T> {
  try {
    const res = await httpsCallable(fns(), name, { timeout })(data);
    return res.data as T;
  } catch (e: unknown) {
    const err = e as { code?: string; message?: string; details?: { field?: string } };
    const code = (err.code || 'internal').replace(/^functions\//, '');
    const msg = code === 'unavailable' || code === 'deadline-exceeded'
      ? "Couldn't reach Sellar. Check your internet and try again."
      : code === 'internal' ? 'Something went wrong. Try again.' : err.message || 'Something went wrong. Try again.';
    throw new SaathiCallError(code, msg, err.details?.field);
  }
}

// ─── Public (no login) ─────────────────────────────────────────

export interface RegisterPartnerInput {
  name: string; phone: string; email: string; password: string;
  address: { line: string; city: string; pincode: string; state: string };
  pan: string; referredByCode?: string; age18: boolean; agreement: boolean;
}
export const registerPartner = (d: RegisterPartnerInput) => call<{ uid: string; code: string }>('saathiRegisterPartner', d);

export const lookupPartnerCode = (code: string) =>
  call<{ found: boolean; name?: string; city?: string }>('saathiLookupPartnerCode', { code }, 15_000);

export type CodePreview =
  | { status: 'ok'; name: string; city: string }
  | { status: 'not_applied'; name: string; city: string }
  | { status: 'unknown' };
export const previewCode = (code: string, phone?: string) => call<CodePreview>('saathiPreviewCode', { code, phone }, 15_000);

// ─── Partner ───────────────────────────────────────────────────

export const requestWithdrawal = () =>
  call<{ payoutId: string; gross: number; gst: number; tds: number; net: number; status: 'requested' | 'awaiting_invoice' }>('saathiRequestWithdrawal');

export type PayoutDetailsInput =
  | { type: 'upi'; upiId: string; holder: string }
  | { type: 'bank'; account: string; ifsc: string; holder: string };
export const updatePayoutDetails = (d: PayoutDetailsInput) => call<{ saved: true }>('saathiUpdatePayoutDetails', d);

export const attachGstInvoice = (payoutId: string, path: string) =>
  call<{ status: string }>('saathiAttachGstInvoice', { payoutId, path });

export interface KycFiles { pan: string; aadhaarFront: string; aadhaarBack: string; agreement: string }
export const submitKyc = (files: KycFiles) => call<{ status: 'submitted' }>('saathiSubmitKyc', files);

/** Sends a lead, or a signed-up shop that hasn't paid, to Sellar. If it pays within 12 months the partner gets `reward`. */
/** "Send to Sellar": a lead, or (from the Shops page) a shop that signed up and hasn't paid. */
export const handOverShop = (leadId: string, opts: { companyId?: string } = {}) =>
  call<{ handedOver: true; reward: number; rewardCalci: number; months: number }>('saathiHandOverShop', leadId ? { leadId } : { companyId: opts.companyId });

export const setPartnerGst =(registered: boolean, gstin?: string) =>
  call<{ registered: boolean; gstin: string | null }>('saathiSetGst', { registered, gstin });

// ─── Shop (company from the login) ─────────────────────────────

export interface UpgradeQuote {
  fromPlan: PlanId; fromTerm: Term; toPlan: PlanId; toTerm: Term;
  listPrice: number; monthlyCost: number; usedMonths: number; credit: number; price: number;
  startAt: string; endAt: string;
}
export const upgradeQuote = (planId: PlanId, term: Term) => call<UpgradeQuote>('saathiUpgradeQuote', { planId, term }, 20_000);

export const applyPaymentCode = (code: string) =>
  call<{ applied: boolean; name?: string; city?: string; reason?: string }>('saathiApplyPaymentCode', { code });

// ─── Super admin ───────────────────────────────────────────────

export const verifyKyc = (uid: string, status: 'verified' | 'rejected', note?: string) =>
  call<{ status: string }>('saathiVerifyKyc', { uid, status, note });

export const updatePartner = (uid: string, patch: { tier?: string; kind?: string; status?: string }) =>
  call<{ saved: true }>('saathiUpdatePartner', { uid, ...patch });

export const changeShopOwner = (d: { companyId: string; to: 'sellar' | 'agent'; agentId?: string; reason: string }) =>
  call<{ owner: string; agentId: string | null }>('saathiChangeShopOwner', d);

export const setOfferShop = (companyId: string, on: boolean) => call<{ isOfferShop: boolean }>('saathiSetOfferShop', { companyId, on });

export const markShopPaid = (d: { companyId: string; planId: string; amount: number; note?: string }) =>
  call<{ saleId: string; skipped?: boolean }>('saathiMarkPaid', d);

export type AdminAddon = 'inventory' | 'design' | 'whatsapp_official';
export const recordAddon = (d: { companyId: string; addon: AdminAddon; addonPack?: string; amount: number; note?: string }) =>
  call<{ saleId: string }>('saathiRecordAddon', d);

/** endPlan: also end the shop's plan (free plan if this was its only payment, else expired today). */
export const reverseSale = (saleId: string, reason: string, endPlan: boolean) =>
  call<{ reversed: boolean; partners: number; planEnded: 'free' | 'expired' | null }>('saathiReverseSale', { saleId, reason, endPlan });

export interface BatchRow {
  payoutId: string; partner: string; holder: string; method: 'upi' | 'bank';
  upiId: string; account: string; ifsc: string; gross: number; gst: number; tds: number; net: number;
}
export const buildBatch = () => call<{ batchId: string | null; rows: BatchRow[]; total: number }>('saathiBuildBatch');

export const markPayoutPaid = (payoutId: string, utr: string) => call<{ paid: true }>('saathiMarkPayoutPaid', { payoutId, utr });
export const rejectPayout = (payoutId: string, reason: string) => call<{ rejected: true }>('saathiRejectPayout', { payoutId, reason });
export const markGstNotClaimable = (payoutId: string) => call<{ marked: true }>('saathiGstNotClaimable', { payoutId });

export type MigrateStep = 'partners' | 'companies' | 'manualLeads';
export const runMigration = (step: MigrateStep, dryRun: boolean) =>
  call<Record<string, unknown>>('saathiMigrate', { step, dryRun }, 540_000);

export const getConfig = () => call<{ versions: Record<string, unknown>[]; live: number }>('saathiGetConfig');
export const saveConfig = (config: Record<string, unknown>, effectiveFrom: string) =>
  call<{ version: number; effectiveFrom: string }>('saathiSaveConfig', { config, effectiveFrom });

export type SaathiJob = 'daily' | 'monthly' | 'friday' | 'process' | 'assignOwner';
export const runJob = (job: SaathiJob, extra: { saleId?: string; companyId?: string } = {}) =>
  call<Record<string, unknown>>('saathiRunJob', { job, ...extra }, 540_000);

export interface PlanPrices { '1y': Record<PlanId, number>; '3y': Record<PlanId, number> }
export const getPrices = () =>
  call<{ version: number; prices: PlanPrices; next: { effectiveFrom: string; prices: PlanPrices } | null }>('saathiPrices', {}, 20_000);
