// Live Firestore reads for CRM screens. Rules decide what each person may
// read, so every query here must match a rule: partners filter on their own
// uid, callers on Sellar's leads.
import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, orderBy, query, where, type DocumentData, type Query } from 'firebase/firestore';
import { onIdTokenChanged } from 'firebase/auth';
import { auth, db } from '../Firebase';
import type { Activity, Lead, StaffMember, Task } from './types';

const d = (v: unknown): Date | null => {
  if (!v) return null;
  if (v instanceof Date) return v;
  const t = v as { toDate?: () => Date };
  return typeof t.toDate === 'function' ? t.toDate() : null;
};

export function toLead(id: string, x: DocumentData): Lead {
  return {
    id,
    phone10: x.phone10 || '',
    gstin: x.gstin ?? null,
    name: x.name || '',
    businessName: x.businessName || x.name || '',
    email: x.email ?? null,
    city: x.city || '',
    pincode: x.pincode ?? null,
    category: x.category ?? null,
    source: x.source || 'agent',
    sourceDetail: x.sourceDetail ?? null,
    metAt: x.metAt ?? null,
    arrivedAt: d(x.arrivedAt),
    owner: x.owner || { type: 'sellar', agentId: null, agentName: null },
    hold: x.hold ? {
      agentId: x.hold.agentId, agentName: x.hold.agentName || '', startedAt: d(x.hold.startedAt),
      until: d(x.hold.until), status: x.hold.status, endedAt: d(x.hold.endedAt), endReason: x.hold.endReason ?? null,
    } : null,
    assignedTo: x.assignedTo ?? null,
    given: x.given ? { at: d(x.given.at), byName: x.given.by?.name || 'Sellar', worked: !!x.given.worked } : null,
    partners: Number(x.partners) || 0,
    sentToSellar: x.sentToSellar ? { agentId: x.sentToSellar.agentId, agentName: x.sentToSellar.agentName || '', at: d(x.sentToSellar.at) } : null,
    stage: x.stage || 'new',
    temperature: x.temperature || 'warm',
    interestPlan: x.interestPlan ?? null,
    expectedValue: Number(x.expectedValue) || 0,
    tags: Array.isArray(x.tags) ? x.tags : [],
    followUpAt: d(x.followUpAt),
    nextStep: x.nextStep ?? null,
    openTasks: Number(x.openTasks) || 0,
    lastActivityAt: d(x.lastActivityAt),
    lastActivityType: x.lastActivityType ?? null,
    firstResponseAt: d(x.firstResponseAt),
    lostReason: x.lostReason ?? null,
    system: x.system ? {
      companyId: x.system.companyId ?? null, signedUpAt: d(x.system.signedUpAt),
      reservationUntil: d(x.system.reservationUntil), paidAt: d(x.system.paidAt), plan: x.system.plan ?? null,
    } : null,
    createdBy: x.createdBy ?? null,
    createdAt: d(x.createdAt),
    updatedAt: d(x.updatedAt),
  };
}

interface Live<T> { data: T; loading: boolean; error: string | null }

function useLive<T>(make: () => Query | null, map: (id: string, x: DocumentData) => T, deps: unknown[]): Live<T[]> {
  const [state, setState] = useState<Live<T[]>>({ data: [], loading: true, error: null });
  useEffect(() => {
    const q = make();
    if (!q) { setState({ data: [], loading: false, error: null }); return; }
    setState((s) => ({ ...s, loading: true, error: null }));
    return onSnapshot(
      q,
      (snap) => setState({ data: snap.docs.map((x) => map(x.id, x.data())), loading: false, error: null }),
      (err) => {
        console.error('CRM listener failed', err);
        setState({ data: [], loading: false, error: "Couldn't load leads. Check your internet and try again." });
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

export type LeadScope = { kind: 'agent'; uid: string } | { kind: 'sellar' } | { kind: 'all' } | null;

export function useLeads(scope: LeadScope): Live<Lead[]> {
  const key = scope ? `${scope.kind}:${scope.kind === 'agent' ? scope.uid : ''}` : 'none';
  return useLive(() => {
    if (!scope) return null;
    const col = collection(db, 'crmLeads');
    if (scope.kind === 'agent') return query(col, where('owner.agentId', '==', scope.uid));
    if (scope.kind === 'sellar') return query(col, where('owner.type', '==', 'sellar'));
    return query(col);
  }, toLead, [key]);
}

export function useLead(id: string | null): { lead: Lead | null; loading: boolean; error: string | null } {
  const [state, setState] = useState<{ lead: Lead | null; loading: boolean; error: string | null }>({ lead: null, loading: true, error: null });
  useEffect(() => {
    if (!id) { setState({ lead: null, loading: false, error: null }); return; }
    setState({ lead: null, loading: true, error: null });
    return onSnapshot(
      doc(db, 'crmLeads', id),
      (s) => setState({ lead: s.exists() ? toLead(s.id, s.data()) : null, loading: false, error: null }),
      () => setState({ lead: null, loading: false, error: "You can't open this lead. It may have moved to Sellar." }),
    );
  }, [id]);
  return state;
}

export function useActivities(leadId: string | null): Live<Activity[]> {
  return useLive(
    () => (leadId ? query(collection(db, 'crmLeads', leadId, 'activities'), orderBy('at', 'desc')) : null),
    (id, x) => ({ id, type: x.type, outcome: x.outcome ?? null, text: x.text || '', at: d(x.at), by: x.by ?? null }),
    [leadId],
  );
}

export function useTasks(leadId: string | null): Live<Task[]> {
  return useLive(
    () => (leadId ? query(collection(db, 'crmLeads', leadId, 'tasks')) : null),
    (id, x) => ({ id, title: x.title || '', dueAt: d(x.dueAt), done: !!x.done, doneAt: d(x.doneAt) }),
    [leadId],
  );
}

export function useStaff(enabled: boolean): Live<StaffMember[]> {
  return useLive(
    () => (enabled ? query(collection(db, 'sellarStaff')) : null),
    (uid, x) => ({ uid, name: x.name || x.email || 'Staff', email: x.email || '', role: x.role === 'admin' ? 'admin' : 'caller', active: x.active !== false }),
    [enabled],
  );
}

export interface PartnerListItem { uid: string; name: string; city: string; code: string }

/** Every partner, for admins giving leads to one. */
export function usePartnerList(enabled: boolean): Live<PartnerListItem[]> {
  return useLive(
    () => (enabled ? query(collection(db, 'agents')) : null),
    (uid, x) => ({
      uid, name: x.name || 'Partner', city: x.city || x.address?.city || '', code: x.ownReferralCode || '',
    }),
    [enabled],
  );
}

/** The sellarRole claim on the signed-in user's token: 'admin', 'caller' or null. */
export function useSellarRole(): { role: 'admin' | 'caller' | null; ready: boolean } {
  const [state, setState] = useState<{ role: 'admin' | 'caller' | null; ready: boolean }>({ role: null, ready: false });
  useEffect(() => onIdTokenChanged(auth, async (u) => {
    if (!u) { setState({ role: null, ready: true }); return; }
    const t = await u.getIdTokenResult();
    const r = t.claims.sellarRole;
    setState({ role: r === 'admin' || r === 'caller' ? r : null, ready: true });
  }), []);
  return state;
}

/** Partner profile bits the CRM needs: name and partner code for sign-up links. */
export function usePartnerProfile(uid: string | null) {
  const [p, setP] = useState<{ name: string; code: string } | null>(null);
  useEffect(() => {
    if (!uid) return;
    return onSnapshot(doc(db, 'agents', uid), (s) => {
      const x = s.data();
      setP(x ? { name: x.name || 'Partner', code: x.ownReferralCode || '' } : null);
    }, () => setP(null));
  }, [uid]);
  return p;
}
