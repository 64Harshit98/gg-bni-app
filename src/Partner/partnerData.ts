// Data the partner pages share: leads (loaded once by the shell), the wallet (agent
// record, Saathi ledger, payouts, this month's line) and the partner's shops.
// Everything here is read-only: money moves only through the saathi* functions.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where, type DocumentData } from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import { auth, db } from '../lib/Firebase';
import type { useLeads } from '../lib/crm/hooks';
import { requestWithdrawal, updatePayoutDetails, type PayoutDetailsInput } from '../lib/saathi/api';
import {
  ZERO_BALANCES, isPaidShop, istMonth, num, shopPlanText, str, toBalances, toDate, toLine, toPayout,
  type Balances, type Line, type PayoutRec,
} from '../lib/saathi/money';
import { ACTIVE_STOPS, meter, partnerCounts, shopStops, tierStanding, type SaleLite, type ShopLite } from '../lib/saathi/tiers';

export const isPartnerRole = (role?: string) => role === 'agent' || role === 'agency';

export const partnerLogOut = () => { signOut(auth).catch((e) => console.error('Logout failed', e)); };

export type LeadsLive = ReturnType<typeof useLeads>;
export interface PartnerOutlet { uid: string; leads: LeadsLive; wallet: PartnerWallet; shops: PartnerShops; progress: PartnerProgress }

/** The partner's live leads, wallet, shops and tier progress, loaded once by PartnerShell. */
export const usePartnerOutlet = () => useOutletContext<PartnerOutlet>();

export type KycStatus = 'none' | 'submitted' | 'verified' | 'rejected';

export interface AgentRecord {
  name: string;
  email: string;
  phone: string;
  city: string;
  code: string;
  tier: string;
  kind: 'agent' | 'agency' | 'referral';
  status: 'active' | 'dormant' | 'locked' | 'removed';
  balances: Balances;
  minPayout: number;
  /** "UPI name@bank" or "Bank ●●●●1234"; empty until details are saved. */
  payoutMethod: string;
  kyc: { status: KycStatus; note: string; submittedAt: Date | null; agreementByEmail: boolean };
  gst: { registered: boolean; gstin: string };
  panLast4: string;
  nominee: { name: string; relation: string; phone: string };
  address: { line: string; city: string; pincode: string; state: string };
  joinedAt: Date | null;
  firstPaidSaleAt: Date | null;
}

function toAgent(x: DocumentData): AgentRecord {
  const addr = (x.address && typeof x.address === 'object' ? x.address : {}) as Record<string, unknown>;
  const kyc = (x.kyc && typeof x.kyc === 'object' ? x.kyc : {}) as Record<string, unknown>;
  const gst = (x.gst && typeof x.gst === 'object' ? x.gst : {}) as Record<string, unknown>;
  const nom = (x.nominee && typeof x.nominee === 'object' ? x.nominee : {}) as Record<string, unknown>;
  const kycStatus = (['submitted', 'verified', 'rejected'] as const).find((s) => s === kyc.status) || 'none';
  const kind = x.kind === 'agency' || x.kind === 'referral' ? x.kind : x.kind === 'agent' ? 'agent' : x.isAgency ? 'agency' : 'agent';
  const status = (['dormant', 'locked', 'removed'] as const).find((s) => s === x.status) || 'active';
  // Before migration the balance lives in unpaidBalance; afterwards in balances.
  const balances = x.balances ? toBalances(x.balances) : { ...ZERO_BALANCES, available: num(x.unpaidBalance), lifetime: num(x.totalEarned) };
  return {
    name: str(x.name) || 'Partner',
    email: str(x.email),
    phone: str(x.phoneNumber) || str(x.phone),
    city: str(x.city) || str(addr.city),
    code: str(x.ownReferralCode),
    tier: str(x.tier) || 'Bronze',
    kind,
    status,
    balances,
    minPayout: num(x.minPayoutLimit) || 500,
    payoutMethod: str(x.payoutMethod) || (str(x.upiId) ? `UPI ${str(x.upiId)}` : ''),
    kyc: { status: kycStatus, note: str(kyc.note), submittedAt: toDate(kyc.submittedAt), agreementByEmail: !!kyc.agreementByEmail },
    gst: { registered: gst.registered === true, gstin: str(gst.gstin) || str(x.gstinNumber) },
    panLast4: str(x.panLast4) || str(x.panNumber).slice(-4),
    nominee: { name: str(nom.name), relation: str(nom.relation), phone: str(nom.phone) },
    address: { line: str(addr.line) || str(addr.street), city: str(addr.city) || str(x.city), pincode: str(addr.pincode), state: str(addr.state) },
    joinedAt: toDate(x.createdAt),
    firstPaidSaleAt: toDate(x.firstPaidSaleAt),
  };
}

/** This month's commission line (agents/{uid}/months/{YYYY-MM}). */
export interface MonthLine { lineAmount: number; lineUsed: number; ownPaidSales: number }

/** Earnings from the system before Saathi (commissions, payoutRequests), shown as history only. */
export interface OldCommission { id: string; companyId: string; companyName: string; amount: number; date: Date | null; status: string; type: string }
export interface OldPayout { id: string; amount: number; upiId: string; status: string; date: Date | null; utr: string }

const newest = <T,>(at: (x: T) => Date | null) => (a: T, b: T) => (at(b)?.getTime() ?? 0) - (at(a)?.getTime() ?? 0);

/** Why the partner can't withdraw right now, or null when they can. */
export function withdrawBlock(a: AgentRecord | null, open: PayoutRec | null): string | null {
  if (!a) return 'Your partner record is still loading.';
  if (open) return open.status === 'awaiting_invoice' ? 'Upload the GST invoice for your last payout first.' : 'A payout is already on its way.';
  if (a.kyc.status !== 'verified') {
    return a.kyc.status === 'submitted' ? 'Sellar is checking your KYC. You can withdraw once it is checked.' : 'Upload your KYC in Account before your first payout.';
  }
  if (!a.payoutMethod) return 'Add your bank or UPI details in Account first.';
  if (a.balances.available < a.minPayout) return `You can withdraw once you have ₹${a.minPayout.toLocaleString('en-IN')} available.`;
  return null;
}

/** Wallet and profile, live. */
export function usePartnerWallet(uid: string) {
  const [agent, setAgent] = useState<AgentRecord | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [payouts, setPayouts] = useState<PayoutRec[]>([]);
  const [month, setMonth] = useState<MonthLine | null>(null);
  const [oldCommissions, setOldCommissions] = useState<OldCommission[]>([]);
  const [oldPayouts, setOldPayouts] = useState<OldPayout[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const monthKey = istMonth(new Date());

  useEffect(() => {
    if (!uid) return;
    const fail = (e: unknown) => { console.error('Partner wallet listener failed', e); setError("Couldn't load your earnings. Check your internet and try again."); setLoading(false); };
    const quiet = (what: string) => (e: unknown) => console.warn(`Partner ${what} listener failed`, e);
    const offs = [
      onSnapshot(doc(db, 'agents', uid), (s) => { setAgent(s.exists() ? toAgent(s.data()) : null); setLoading(false); }, fail),
      onSnapshot(query(collection(db, 'saathiLedger'), where('agentId', '==', uid)), (snap) => {
        setLines(snap.docs.map((d) => toLine(d.id, d.data())).sort(newest((l) => l.createdAt)));
      }, fail),
      onSnapshot(query(collection(db, 'saathiPayouts'), where('agentId', '==', uid)), (snap) => {
        setPayouts(snap.docs.map((d) => toPayout(d.id, d.data())).sort(newest((p) => p.requestedAt)));
      }, fail),
      onSnapshot(doc(db, 'agents', uid, 'months', monthKey), (s) => {
        const x = s.data();
        setMonth(x ? { lineAmount: num(x.lineAmount), lineUsed: num(x.lineUsed), ownPaidSales: num(x.ownPaidSales) } : null);
      }, quiet('month')),
      onSnapshot(query(collection(db, 'commissions'), where('agentId', '==', uid)), (snap) => {
        setOldCommissions(snap.docs.map((d) => {
          const x = d.data();
          return { id: d.id, companyId: str(x.companyId), companyName: str(x.companyName) || 'Shop', amount: num(x.amount), date: toDate(x.date), status: str(x.status) || 'pending', type: str(x.type) || 'New Sale' };
        }).sort(newest((c) => c.date)));
      }, quiet('old commissions')),
      onSnapshot(query(collection(db, 'payoutRequests'), where('agentId', '==', uid)), (snap) => {
        setOldPayouts(snap.docs.map((d) => {
          const x = d.data();
          return { id: d.id, amount: num(x.amount), upiId: str(x.upiId), status: str(x.status) || 'pending', date: toDate(x.date), utr: str(x.utr) || str(x.transactionId) };
        }).sort(newest((p) => p.date)));
      }, quiet('old payouts')),
    ];
    return () => offs.forEach((off) => off());
  }, [uid, monthKey]);

  const openPayout = useMemo(() => payouts.find((p) => ['awaiting_invoice', 'requested', 'in_batch'].includes(p.status)) || null, [payouts]);
  const block = withdrawBlock(agent, openPayout);

  const withdraw = useCallback(async () => {
    if (block) throw new Error(block);
    return requestWithdrawal();
  }, [block]);
  const savePayoutDetails = useCallback((d: PayoutDetailsInput) => updatePayoutDetails(d), []);

  /** The line: agents ₹15,000, agencies ₹30,000 unless this month's doc says otherwise. */
  const line = useMemo(() => {
    const amount = month?.lineAmount || (agent?.kind === 'agency' ? 30000 : 15000);
    return { amount, used: month?.lineUsed || 0, ownPaidSales: month?.ownPaidSales || 0 };
  }, [month, agent?.kind]);

  return {
    agent, lines, payouts, line, oldCommissions, oldPayouts, openPayout, block,
    loading: !!uid && loading, error, withdraw, savePayoutDetails,
  };
}

export type PartnerWallet = ReturnType<typeof usePartnerWallet>;

/** name@bank, as UPI apps show it. */
export const isUpiId = (v: string) => /^[\w.-]{2,}@[a-zA-Z][\w.-]*$/.test(v.trim());

// ─── Shops ─────────────────────────────────────────────────────

export interface PartnerShop {
  id: string;
  name: string;
  city: string;
  plan: string;
  pack: string;
  paid: boolean;
  everPaid: boolean;
  /** Plan end for a paid shop. */
  renewsAt: Date | null;
  /** From the nightly job (Jan); null until then. */
  active: boolean | null;
  /** Days left to pay while reserved for the partner; null when not reserved. */
  reservedDays: number | null;
  signedUpAt: Date | null;
}

function toShop(id: string, x: DocumentData, now: Date): PartnerShop {
  const paid = isPaidShop(x);
  const res = (x.reservation && typeof x.reservation === 'object' ? x.reservation : null) as Record<string, unknown> | null;
  const until = toDate(res?.until);
  const reserved = !paid && res && res.status !== 'expired' && res.status !== 'paid' && until && until > now;
  const activity = (x.activity && typeof x.activity === 'object' ? x.activity : null) as Record<string, unknown> | null;
  const saathi = (x.saathi && typeof x.saathi === 'object' ? x.saathi : {}) as Record<string, unknown>;
  return {
    id,
    name: str(x.name) || str(x.businessName) || 'Shop',
    city: str(x.city) || str((x.address as Record<string, unknown> | undefined)?.city),
    plan: shopPlanText(str(x.pack), str(x.planTerm)),
    pack: str(x.pack),
    paid,
    everPaid: saathi.everPaid === true || paid,
    renewsAt: paid ? toDate(x.expiryDate) : null,
    active: typeof activity?.active === 'boolean' ? activity.active : null,
    reservedDays: reserved ? Math.max(0, Math.ceil((until!.getTime() - now.getTime()) / 86_400_000)) : null,
    signedUpAt: toDate(x.createdAt),
  };
}

/** Shops the partner owns (companies.owner.agentId), plus old ones from the sign-up code before migration. */
export function usePartnerShops(uid: string) {
  const [owned, setOwned] = useState<Map<string, DocumentData>>(new Map());
  const [legacy, setLegacy] = useState<Map<string, DocumentData>>(new Map());
  const [loaded, setLoaded] = useState({ owned: false, legacy: false });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!uid) return;
    const fail = (e: unknown) => { console.error('Partner shops listener failed', e); setError("Couldn't load your shops. Check your internet and try again."); setLoaded({ owned: true, legacy: true }); };
    const offs = [
      onSnapshot(query(collection(db, 'companies'), where('owner.agentId', '==', uid)), (snap) => {
        setOwned(new Map(snap.docs.map((d) => [d.id, d.data()])));
        setLoaded((l) => ({ ...l, owned: true }));
      }, fail),
      onSnapshot(query(collection(db, 'companies'), where('referralDetails.referrerId', '==', uid)), (snap) => {
        setLegacy(new Map(snap.docs.map((d) => [d.id, d.data()])));
        setLoaded((l) => ({ ...l, legacy: true }));
      }, fail),
    ];
    return () => offs.forEach((off) => off());
  }, [uid]);

  const shops = useMemo(() => {
    const now = new Date();
    const out = new Map<string, PartnerShop>();
    for (const [id, x] of owned) out.set(id, toShop(id, x, now));
    // An old shop counts only while no one else has been made its owner.
    for (const [id, x] of legacy) if (!out.has(id) && !(x.owner && x.owner.agentId !== uid)) out.set(id, toShop(id, x, now));
    return [...out.values()].sort(newest((s) => s.signedUpAt));
  }, [owned, legacy, uid]);

  return { shops, error, loading: !!uid && !(loaded.owned && loaded.legacy) };
}

export type PartnerShops = ReturnType<typeof usePartnerShops>;

// ─── Tier progress ─────────────────────────────────────────────

const SALE_TYPES = new Set(['new_sale', 'three_year']);

/** Tier standing and both reward meters, from the partner's shops and new-shop sales (ledger, plus old commissions). */
export function partnerProgress(tier: string | undefined, shops: PartnerShop[], lines: Line[], old: OldCommission[], now = new Date()) {
  const lite: ShopLite[] = shops.map((s) => ({ id: s.id, pack: s.pack, isTrial: !s.everPaid, expiry: s.paid ? s.renewsAt : null }));
  const sales: SaleLite[] = [
    ...lines.filter((l) => SALE_TYPES.has(l.type) && l.portion !== 'bonus' && l.status !== 'reversed')
      .map((l) => ({ companyId: l.companyId || l.id, type: 'New sale', date: l.createdAt })),
    ...old.map((c) => ({ companyId: c.companyId, type: c.type, date: c.date })),
  ];
  const c = partnerCounts(lite, sales, now);
  return {
    ...c,
    standing: tierStanding({ tier, quarterSales: c.quarterSales, monthSales: c.monthSales, activeShops: c.activeShops }),
    shopMeter: meter(c.paidShops, shopStops(c.paidShops)),
    activeMeter: meter(c.activeShops, ACTIVE_STOPS),
  };
}
export type PartnerProgress = ReturnType<typeof partnerProgress> & { loading: boolean };
