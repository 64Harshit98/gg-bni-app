// Saved-view filters, sorting and totals shared by the partner and admin screens.
import { boardStage, dueState, holdDaysLeft, isOpen, payDaysLeft } from './format';
import type { BoardStage, Lead } from './types';

export type AgentView = 'today' | 'overdue' | 'hot' | 'ending' | 'all' | 'signed' | 'released';
export type AdminView =
  | 'open' | 'unassigned' | 'mine' | 'due_today' | 'overdue' | 'ending' | 'signed_not_paid' | 'partners' | 'sellar' | 'lost' | 'everything';

/** Views on the partner's Leads page. Due today, overdue and holds ending live on the Today page. */
export const AGENT_VIEWS: { key: AgentView; label: string }[] = [
  { key: 'all', label: 'All open' },
  { key: 'hot', label: 'Hot' },
  { key: 'signed', label: 'Signed up' },
  { key: 'released', label: 'Released' },
];

export const ADMIN_VIEWS: { key: AdminView; label: string; callerToo?: boolean }[] = [
  { key: 'open', label: 'Open leads', callerToo: true },
  { key: 'mine', label: 'Assigned to me', callerToo: true },
  { key: 'unassigned', label: 'Unassigned', callerToo: true },
  { key: 'due_today', label: 'Due today', callerToo: true },
  { key: 'overdue', label: 'Overdue', callerToo: true },
  { key: 'ending', label: 'Holds ending' },
  { key: 'signed_not_paid', label: 'Signed up, not paid' },
  { key: 'sellar', label: "Sellar's leads" },
  { key: 'partners', label: "Partners' leads" },
  { key: 'lost', label: 'Lost', callerToo: true },
  { key: 'everything', label: 'Everything' },
];

/** Holds ending within this many days are flagged. */
export const ENDING_DAYS = 3;

export function agentFilter(view: AgentView, now = new Date()): (l: Lead) => boolean {
  switch (view) {
    case 'today': return (l) => isOpen(l) && (dueState(l, now) === 'today' || dueState(l, now) === 'overdue');
    case 'overdue': return (l) => isOpen(l) && dueState(l, now) === 'overdue';
    case 'hot': return (l) => isOpen(l) && l.temperature === 'hot';
    case 'ending': return (l) => isOpen(l) && (holdDaysLeft(l, now) ?? 99) <= ENDING_DAYS;
    case 'all': return (l) => isOpen(l);
    case 'signed': return (l) => !!l.system?.signedUpAt;
    case 'released': return () => false; // comes from crmMyReleased
  }
}

export function adminFilter(view: AdminView, me: string, now = new Date()): (l: Lead) => boolean {
  switch (view) {
    case 'open': return (l) => isOpen(l);
    case 'mine': return (l) => isOpen(l) && l.assignedTo?.uid === me;
    case 'unassigned': return (l) => isOpen(l) && l.owner.type === 'sellar' && !l.assignedTo;
    case 'due_today': return (l) => isOpen(l) && dueState(l, now) === 'today';
    case 'overdue': return (l) => isOpen(l) && dueState(l, now) === 'overdue';
    case 'ending': return (l) => isOpen(l) && (holdDaysLeft(l, now) ?? 99) <= ENDING_DAYS;
    case 'signed_not_paid': return (l) => payDaysLeft(l, now) !== null;
    case 'sellar': return (l) => l.owner.type === 'sellar';
    case 'partners': return (l) => l.owner.type === 'agent';
    case 'lost': return (l) => l.stage === 'lost' || l.stage === 'not_interested';
    case 'everything': return () => true;
  }
}

/** Overdue first, then by next follow-up, then newest. */
export function byNextStep(a: Lead, b: Lead): number {
  const fa = a.followUpAt?.getTime() ?? Infinity;
  const fb = b.followUpAt?.getTime() ?? Infinity;
  if (fa !== fb) return fa - fb;
  return (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0);
}

export interface StageTotal { stage: BoardStage; count: number; value: number }

export function stageTotals(leads: Lead[], stages: readonly BoardStage[]): StageTotal[] {
  const m = new Map<BoardStage, StageTotal>(stages.map((s) => [s, { stage: s, count: 0, value: 0 }]));
  for (const l of leads) {
    const t = m.get(boardStage(l));
    if (t) { t.count++; t.value += l.expectedValue; }
  }
  return [...m.values()];
}

export function summary(leads: Lead[], now = new Date()) {
  const open = leads.filter((l) => isOpen(l));
  return {
    openCount: open.length,
    pipeline: open.reduce((s, l) => s + l.expectedValue, 0),
    dueToday: open.filter((l) => dueState(l, now) === 'today').length,
    overdue: open.filter((l) => dueState(l, now) === 'overdue').length,
    hot: open.filter((l) => l.temperature === 'hot').length,
    ending: open.filter((l) => (holdDaysLeft(l, now) ?? 99) <= ENDING_DAYS).length,
    signedNotPaid: leads.filter((l) => payDaysLeft(l, now) !== null).length,
  };
}

// ─── Partner "Today" list ──────────────────────────────────────

export type TodayGroup = 'overdue' | 'today' | 'given' | 'new' | 'ending' | 'pay';

export const TODAY_GROUPS: { key: TodayGroup; label: string }[] = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Due today' },
  { key: 'given', label: 'From Sellar, not called yet' },
  { key: 'new', label: 'New, not called yet' },
  { key: 'ending', label: 'Hold ending' },
  { key: 'pay', label: 'Signed up, waiting to pay' },
];

const TALK: readonly string[] = ['call', 'whatsapp', 'visit', 'note'];
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** The partner called, messaged, visited or wrote a note on this lead today. */
export const touchedToday = (l: Lead, now = new Date()) =>
  !!l.lastActivityAt && !!l.lastActivityType && TALK.includes(l.lastActivityType) && sameDay(l.lastActivityAt, now);

/** Which Today group a lead falls in (each lead in one group only, first match wins), or null. */
export function todayGroup(l: Lead, now = new Date()): TodayGroup | null {
  if (isOpen(l)) {
    const due = dueState(l, now);
    if (due === 'overdue') return 'overdue';
    if (due === 'today') return 'today';
    if (l.given && !l.given.worked) return 'given';
    if (l.stage === 'new' && !l.firstResponseAt) return 'new';
    if ((holdDaysLeft(l, now) ?? 99) <= ENDING_DAYS) return 'ending';
    return null;
  }
  return payDaysLeft(l, now) !== null ? 'pay' : null;
}

export interface TodayPlan {
  groups: { key: TodayGroup; label: string; leads: Lead[] }[];
  /** Leads still to do today. */
  left: number;
  /** Leads worked today, in or out of the list. */
  done: Lead[];
}

export function todayPlan(leads: Lead[], now = new Date()): TodayPlan {
  const by = new Map<TodayGroup, Lead[]>(TODAY_GROUPS.map((g) => [g.key, []]));
  const done: Lead[] = [];
  for (const l of leads) {
    if (touchedToday(l, now)) { done.push(l); continue; }
    const g = todayGroup(l, now);
    if (g) by.get(g)!.push(l);
  }
  const groups = TODAY_GROUPS.map((g) => ({ ...g, leads: by.get(g.key)!.sort(byNextStep) }));
  done.sort((a, b) => (b.lastActivityAt?.getTime() ?? 0) - (a.lastActivityAt?.getTime() ?? 0));
  return { groups, left: groups.reduce((s, g) => s + g.leads.length, 0), done };
}
