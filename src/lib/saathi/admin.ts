// Live reads for the super admin Saathi pages. Super admins read everything through
// the master rule; all changes go through the saathi* callables in api.ts.
import { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query, where, type DocumentData, type Query } from 'firebase/firestore';
import { getDownloadURL, ref } from 'firebase/storage';
import { db, storage } from '../Firebase';
import { num, str, toBalances, toDate, toLine, toPayout, type Balances, type Line, type PayoutRec } from './money';

export interface AdminPartner {
  id: string;
  name: string;
  email: string;
  phone: string;
  city: string;
  code: string;
  kind: 'agent' | 'agency' | 'referral';
  status: 'active' | 'dormant' | 'locked' | 'removed';
  tier: string;
  kyc: { status: 'none' | 'submitted' | 'verified' | 'rejected'; note: string; files: Record<string, string | null>; submittedAt: Date | null; agreementByEmail: boolean };
  gst: { registered: boolean; gstin: string };
  balances: Balances;
  payoutMethod: string;
  panLast4: string;
  recruiterId: string | null;
  createdAt: Date | null;
  firstPaidSaleAt: Date | null;
  migrated: boolean;
}

function toAdminPartner(id: string, x: DocumentData): AdminPartner {
  const kyc = (x.kyc && typeof x.kyc === 'object' ? x.kyc : {}) as Record<string, unknown>;
  const gst = (x.gst && typeof x.gst === 'object' ? x.gst : {}) as Record<string, unknown>;
  const files = (kyc.files && typeof kyc.files === 'object' ? kyc.files : {}) as Record<string, string | null>;
  return {
    id,
    name: str(x.name) || 'Partner',
    email: str(x.email),
    phone: str(x.phoneNumber) || str(x.phone),
    city: str(x.city) || str(x.address?.city),
    code: str(x.ownReferralCode),
    kind: x.kind === 'agency' || x.kind === 'referral' ? x.kind : x.kind === 'agent' ? 'agent' : x.isAgency ? 'agency' : 'agent',
    status: (['dormant', 'locked', 'removed'] as const).find((s) => s === x.status) || 'active',
    tier: str(x.tier) || 'Bronze',
    kyc: {
      status: (['submitted', 'verified', 'rejected'] as const).find((s) => s === kyc.status) || 'none',
      note: str(kyc.note),
      files,
      submittedAt: toDate(kyc.submittedAt),
      agreementByEmail: !!kyc.agreementByEmail,
    },
    gst: { registered: gst.registered === true, gstin: str(gst.gstin) },
    balances: x.balances ? toBalances(x.balances) : { ...toBalances(null), available: num(x.unpaidBalance) },
    payoutMethod: str(x.payoutMethod),
    panLast4: str(x.panLast4) || str(x.panNumber).slice(-4),
    recruiterId: str(x.recruiterId) || null,
    createdAt: toDate(x.createdAt),
    firstPaidSaleAt: toDate(x.firstPaidSaleAt),
    migrated: !!x.balances,
  };
}

function useLive<T>(make: (() => Query<DocumentData>) | null, map: (id: string, x: DocumentData) => T, deps: unknown[]) {
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!make) { setData([]); setLoading(false); return; }
    setLoading(true);
    return onSnapshot(make(), (snap) => {
      setData(snap.docs.map((d) => map(d.id, d.data())));
      setLoading(false);
      setError(null);
    }, (e) => { console.error('Saathi admin listener failed', e); setError("Couldn't load this list. Check your internet and try again."); setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, loading, error };
}

export const usePartners = () => useLive(() => query(collection(db, 'agents')), toAdminPartner, []);

export const useLedgerFor = (agentId: string | null) =>
  useLive(agentId ? () => query(collection(db, 'saathiLedger'), where('agentId', '==', agentId)) : null, toLine, [agentId]);

export const usePayoutsFor = (agentId: string | null) =>
  useLive(agentId ? () => query(collection(db, 'saathiPayouts'), where('agentId', '==', agentId)) : null, toPayout, [agentId]);

/** The newest 500 payouts, any partner. */
export const useAllPayouts = () =>
  useLive(() => query(collection(db, 'saathiPayouts'), orderBy('requestedAt', 'desc'), limit(500)), toPayout, []);

export interface AdminSale {
  id: string;
  companyId: string;
  companyName: string;
  kind: string;
  planId: string | null;
  term: string | null;
  addon: string | null;
  base: number;
  paidAt: Date | null;
  source: string;
  processedAt: Date | null;
  reversedAt: Date | null;
  error: string;
  /** What the engine made of it ("renewal", "new_sale"…), and whether the shop had paid before. */
  resolvedAs: string;
  everPaidBefore: boolean;
}
const toSale = (id: string, x: DocumentData): AdminSale => ({
  id,
  companyId: str(x.companyId),
  companyName: str(x.companyName),
  kind: str(x.kind),
  planId: str(x.planId) || null,
  term: str(x.term) || null,
  addon: str(x.addon) || null,
  base: num(x.base),
  paidAt: toDate(x.paidAt),
  source: str(x.source),
  resolvedAs: str(x.resolvedAs),
  everPaidBefore: x.everPaidBefore === true,
  processedAt: toDate(x.processedAt),
  reversedAt: toDate(x.reversedAt),
  error: str(x.error),
});
export const useSalesFor = (companyId: string | null) =>
  useLive(companyId ? () => query(collection(db, 'saathiSales'), where('companyId', '==', companyId)) : null, toSale, [companyId]);

/** The newest 200 sales, any shop. */
export const useRecentSales = () =>
  useLive(() => query(collection(db, 'saathiSales'), orderBy('paidAt', 'desc'), limit(200)), toSale, []);

export type { Line, PayoutRec };

/** A link to open a partner's KYC file or invoice (admins only, by storage.rules). */
export async function fileUrl(path: string): Promise<string> {
  return getDownloadURL(ref(storage, path));
}
