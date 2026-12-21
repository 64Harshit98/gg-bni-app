// Numbers behind the partner and admin dashboards. Pure functions over leads, so they can be tested.
import { DAY_MS, dueState, holdDaysLeft, isOpen } from './format';
import type { Lead, Source, StaffMember } from './types';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const DAY_LABEL = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const MONTH_LABEL = new Intl.DateTimeFormat('en-IN', { month: 'short' });

export interface Bucket { label: string; start: Date; values: number[] }

/** One bucket per day for the last `days` days (oldest first); `pick` says which series (index) an item adds to, or -1. */
export function daily<T>(items: T[], dateOf: (x: T) => Date | null, days: number, now: Date, series = 1, pick: (x: T) => number = () => 0): Bucket[] {
  const today = startOfDay(now).getTime();
  const out: Bucket[] = Array.from({ length: days }, (_, i) => {
    const start = new Date(today - (days - 1 - i) * DAY_MS);
    return { label: DAY_LABEL.format(start), start, values: Array(series).fill(0) };
  });
  for (const x of items) {
    const d = dateOf(x);
    if (!d) continue;
    const i = days - 1 - Math.round((today - startOfDay(d).getTime()) / DAY_MS);
    const s = pick(x);
    if (i >= 0 && i < days && s >= 0) out[i]!.values[s]! += 1;
  }
  return out;
}

/** One bucket per week (Monday start) for the last `weeks` weeks. */
export function weekly<T>(items: T[], dateOf: (x: T) => Date | null, weeks: number, now: Date, series = 1, pick: (x: T) => number = () => 0): Bucket[] {
  const t = startOfDay(now);
  const monday = new Date(t.getTime() - ((t.getDay() + 6) % 7) * DAY_MS);
  const out: Bucket[] = Array.from({ length: weeks }, (_, i) => {
    const start = new Date(monday.getTime() - (weeks - 1 - i) * 7 * DAY_MS);
    return { label: DAY_LABEL.format(start), start, values: Array(series).fill(0) };
  });
  for (const x of items) {
    const d = dateOf(x);
    if (!d) continue;
    const i = weeks - 1 - Math.floor((monday.getTime() - startOfDay(d).getTime() + 6 * DAY_MS) / (7 * DAY_MS));
    const s = pick(x);
    if (i >= 0 && i < weeks && s >= 0) out[i]!.values[s]! += 1;
  }
  return out;
}

/** Sum of `amountOf` per calendar month for the last `months` months. */
export function monthlySum<T>(items: T[], dateOf: (x: T) => Date | null, amountOf: (x: T) => number, months: number, now: Date): Bucket[] {
  const out: Bucket[] = Array.from({ length: months }, (_, i) => {
    const start = new Date(now.getFullYear(), now.getMonth() - (months - 1 - i), 1);
    return { label: MONTH_LABEL.format(start), start, values: [0] };
  });
  for (const x of items) {
    const d = dateOf(x);
    if (!d) continue;
    const i = months - 1 - ((now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth());
    if (i >= 0 && i < months) out[i]!.values[0]! += amountOf(x);
  }
  return out;
}

/** Was this lead ever reached: a call or message logged, or it moved past New, or it signed up. */
export const reached = (l: Lead) => !!l.firstResponseAt || l.stage !== 'new' || !!l.system?.signedUpAt;

export interface FunnelStep { label: string; value: number }
export function funnel(leads: Lead[]): FunnelStep[] {
  return [
    { label: 'Leads', value: leads.length },
    { label: 'Reached', value: leads.filter(reached).length },
    { label: 'Signed up', value: leads.filter((l) => !!l.system?.signedUpAt).length },
    { label: 'Paid', value: leads.filter((l) => !!l.system?.paidAt).length },
  ];
}

/** Open leads by days since they arrived. */
export const AGE_LABELS = ['0 to 2 days', '3 to 7 days', '8 to 14 days', '15 to 30 days', 'Over 30 days'];
export function ageing(leads: Lead[], now: Date): number[] {
  const out = [0, 0, 0, 0, 0];
  for (const l of leads) {
    if (!isOpen(l)) continue;
    const from = l.arrivedAt || l.createdAt;
    if (!from) continue;
    const d = Math.floor((now.getTime() - from.getTime()) / DAY_MS);
    out[d <= 2 ? 0 : d <= 7 ? 1 : d <= 14 ? 2 : d <= 30 ? 3 : 4]! += 1;
  }
  return out;
}

/** Active holds by days left. */
export const HOLD_LABELS = ['0 to 3 days', '4 to 7 days', '8 to 15 days'];
export function holdsLeft(leads: Lead[], now: Date): number[] {
  const out = [0, 0, 0];
  for (const l of leads) {
    if (!isOpen(l)) continue;
    const d = holdDaysLeft(l, now);
    if (d === null) continue;
    out[d <= 3 ? 0 : d <= 7 ? 1 : 2]! += 1;
  }
  return out;
}

/** How fast Sellar first called or messaged leads that came in to Sellar (not partners' own). */
export const REPLY_LABELS = ['Under 15 min', '15 to 60 min', '1 to 4 hours', '4 to 24 hours', 'Over a day', 'Not yet'];
export function replyTimes(leads: Lead[]) {
  const out = [0, 0, 0, 0, 0, 0];
  const mins: number[] = [];
  for (const l of leads) {
    if (l.source === 'agent' || !l.arrivedAt) continue;
    if (!l.firstResponseAt) { if (isOpen(l)) out[5]! += 1; continue; }
    const m = Math.max(0, (l.firstResponseAt.getTime() - l.arrivedAt.getTime()) / 60_000);
    mins.push(m);
    out[m < 15 ? 0 : m < 60 ? 1 : m < 240 ? 2 : m < 1440 ? 3 : 4]! += 1;
  }
  mins.sort((a, b) => a - b);
  const median = mins.length ? mins[Math.floor(mins.length / 2)]! : null;
  const withinHour = mins.length ? mins.filter((m) => m < 60).length / mins.length : null;
  return { buckets: out, median, withinHour, replied: mins.length };
}

export interface SourceRow { source: Source; leads: number; signed: number; paid: number }
export function bySource(leads: Lead[]): SourceRow[] {
  const m = new Map<Source, SourceRow>();
  for (const l of leads) {
    const r = m.get(l.source) || { source: l.source, leads: 0, signed: 0, paid: 0 };
    r.leads++;
    if (l.system?.signedUpAt) r.signed++;
    if (l.system?.paidAt) r.paid++;
    m.set(l.source, r);
  }
  return [...m.values()].sort((a, b) => b.leads - a.leads);
}

export interface PartnerRow { uid: string; name: string; leads: number; added30: number; activeHolds: number; lapsed: number; signed: number; paid: number }
export function partnerBoard(leads: Lead[], now: Date): PartnerRow[] {
  const m = new Map<string, PartnerRow>();
  const row = (uid: string, name: string) => {
    const r = m.get(uid) || { uid, name, leads: 0, added30: 0, activeHolds: 0, lapsed: 0, signed: 0, paid: 0 };
    m.set(uid, r);
    return r;
  };
  const since = now.getTime() - 30 * DAY_MS;
  for (const l of leads) {
    if (l.hold?.status === 'lapsed' && l.hold.agentId) row(l.hold.agentId, l.hold.agentName || 'Partner').lapsed++;
    if (l.owner.type !== 'agent' || !l.owner.agentId) continue;
    const r = row(l.owner.agentId, l.owner.agentName || 'Partner');
    r.leads++;
    if ((l.createdAt?.getTime() ?? 0) >= since) r.added30++;
    if (l.hold?.status === 'active') r.activeHolds++;
    if (l.system?.signedUpAt) r.signed++;
    if (l.system?.paidAt) r.paid++;
  }
  return [...m.values()].sort((a, b) => b.paid - a.paid || b.signed - a.signed || b.leads - a.leads);
}

export interface CallerRow { uid: string; name: string; open: number; due: number; overdue: number; touchedToday: number; signed: number }
const TALK: readonly string[] = ['call', 'whatsapp', 'visit', 'note'];
export function callerBoard(leads: Lead[], staff: StaffMember[], now: Date): CallerRow[] {
  const m = new Map<string, CallerRow>(staff.filter((s) => s.active)
    .map((s) => [s.uid, { uid: s.uid, name: s.name, open: 0, due: 0, overdue: 0, touchedToday: 0, signed: 0 }]));
  const today = startOfDay(now).getTime();
  for (const l of leads) {
    if (!l.assignedTo) continue;
    const r = m.get(l.assignedTo.uid) || { uid: l.assignedTo.uid, name: l.assignedTo.name, open: 0, due: 0, overdue: 0, touchedToday: 0, signed: 0 };
    m.set(r.uid, r);
    if (l.system?.signedUpAt) r.signed++;
    if (!isOpen(l)) continue;
    r.open++;
    const due = dueState(l, now);
    if (due === 'today') r.due++;
    if (due === 'overdue') r.overdue++;
    if (l.lastActivityAt && l.lastActivityType && TALK.includes(l.lastActivityType) && l.lastActivityAt.getTime() >= today) r.touchedToday++;
  }
  return [...m.values()].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
}

/** Count in this calendar month so far, and in the same days of last month. */
export function monthToDate(dates: (Date | null)[], now: Date): { now: number; before: number } {
  const startThis = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const startLast = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const sameDayLast = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate(), now.getHours(), now.getMinutes()).getTime();
  let a = 0;
  let b = 0;
  for (const d of dates) {
    const t = d?.getTime();
    if (t === undefined) continue;
    if (t >= startThis && t <= now.getTime()) a++;
    else if (t >= startLast && t <= sameDayLast) b++;
  }
  return { now: a, before: b };
}
