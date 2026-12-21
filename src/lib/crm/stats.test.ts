import { describe, expect, it } from 'vitest';
import { ageing, bySource, callerBoard, daily, funnel, holdsLeft, monthToDate, monthlySum, partnerBoard, replyTimes, weekly } from './stats';
import type { Lead } from './types';

const NOW = new Date(2026, 11, 10, 11, 0); // Thu 10 Dec 2026
const at = (day: number, h = 10, month = 11) => new Date(2026, month, day, h, 0);

function lead(over: Partial<Lead> = {}): Lead {
  return {
    id: 'L', phone10: '9829041235', gstin: null, name: 'Mahesh', businessName: 'Gupta Mobile', email: null, city: 'Jaipur',
    pincode: null, category: null, source: 'agent', sourceDetail: null, metAt: null, arrivedAt: at(1),
    owner: { type: 'agent', agentId: 'a1', agentName: 'Amit' },
    hold: { agentId: 'a1', agentName: 'Amit', startedAt: at(1), until: at(16), status: 'active', endedAt: null, endReason: null },
    assignedTo: null, given: null, stage: 'new', temperature: 'warm', interestPlan: null, expectedValue: 0, tags: [],
    followUpAt: null, nextStep: null, openTasks: 0, lastActivityAt: null, lastActivityType: null, firstResponseAt: null,
    lostReason: null, system: null, createdBy: null, createdAt: at(1), updatedAt: at(1), ...over,
  };
}
const signed = (o: Partial<NonNullable<Lead['system']>> = {}) => ({ companyId: 'c', signedUpAt: at(5), reservationUntil: at(30), paidAt: null, plan: null, ...o });

describe('dashboard stats', () => {
  it('buckets by day, week and month', () => {
    const items = [at(10, 9), at(9), at(9), at(3), at(20, 9, 10)];
    const d = daily(items, (x) => x, 7, NOW);
    expect(d.map((b) => b.values[0])).toEqual([0, 0, 0, 0, 0, 2, 1]);
    const w = weekly(items, (x) => x, 3, NOW);
    // Weeks start Mon 23 Nov, 30 Nov, 7 Dec.
    expect(w.map((b) => b.start.getDate())).toEqual([23, 30, 7]);
    expect(w.map((b) => b.values[0])).toEqual([0, 1, 3]);
    const m = monthlySum(items, (x) => x, () => 100, 2, NOW);
    expect(m.map((b) => b.values[0])).toEqual([100, 400]);
  });
  it('splits a series by a pick function', () => {
    const d = daily([lead({ createdAt: at(10) }), lead({ createdAt: at(10), source: 'sellar_website' })], (l) => l.createdAt, 1, NOW, 2,
      (l) => (l.source === 'agent' ? 1 : 0));
    expect(d[0]!.values).toEqual([1, 1]);
  });
  it('funnel, ageing and holds', () => {
    const leads = [
      lead(), lead({ stage: 'contacted', arrivedAt: at(8) }), lead({ firstResponseAt: at(2), arrivedAt: at(9) }),
      lead({ system: signed(), stage: 'ready' }), lead({ system: signed({ paidAt: at(7) }), stage: 'ready' }),
      lead({ hold: { ...lead().hold!, until: at(12) }, arrivedAt: at(10, 8) }),
    ];
    expect(funnel(leads).map((s) => s.value)).toEqual([6, 4, 2, 1]);
    expect(ageing(leads, NOW)).toEqual([3, 0, 1, 0, 0]);
    expect(holdsLeft(leads, NOW)).toEqual([1, 3, 0]);
  });
  it('reply times skip partners\' own leads', () => {
    const r = replyTimes([
      lead({ source: 'sellar_website', arrivedAt: at(9, 10), firstResponseAt: new Date(2026, 11, 9, 10, 10) }),
      lead({ source: 'sellar_website', arrivedAt: at(9, 10), firstResponseAt: at(9, 12) }),
      lead({ source: 'sellar_signup', arrivedAt: at(9, 10) }),
      lead({ source: 'agent', arrivedAt: at(9, 10), firstResponseAt: at(9, 11) }),
    ]);
    expect(r.buckets).toEqual([1, 0, 1, 0, 0, 1]);
    expect(r.median).toBe(120);
    expect(r.withinHour).toBe(0.5);
  });
  it('source, partner and caller tables', () => {
    const leads = [
      lead({ system: signed({ paidAt: at(7) }) }),
      lead({ owner: { type: 'agent', agentId: 'a2', agentName: 'Sana' }, hold: null }),
      lead({ source: 'sellar_website', owner: { type: 'sellar', agentId: null, agentName: null }, hold: { ...lead().hold!, status: 'lapsed' },
        assignedTo: { uid: 'c1', name: 'Priya', role: 'caller' }, followUpAt: at(8), lastActivityAt: at(10, 9), lastActivityType: 'call' }),
    ];
    expect(bySource(leads)).toEqual([{ source: 'agent', leads: 2, signed: 1, paid: 1 }, { source: 'sellar_website', leads: 1, signed: 0, paid: 0 }]);
    const p = partnerBoard(leads, NOW);
    expect(p[0]).toMatchObject({ uid: 'a1', leads: 1, lapsed: 1, paid: 1, activeHolds: 1, added30: 1 });
    expect(p[1]).toMatchObject({ uid: 'a2', leads: 1, activeHolds: 0 });
    const c = callerBoard(leads, [{ uid: 'c1', name: 'Priya', email: '', role: 'caller', active: true }], NOW);
    expect(c).toEqual([{ uid: 'c1', name: 'Priya', open: 1, due: 0, overdue: 1, touchedToday: 1, signed: 0 }]);
  });
  it('month to date against the same days last month', () => {
    expect(monthToDate([at(2), at(9), at(5, 10, 10), at(25, 10, 10), null], NOW)).toEqual({ now: 2, before: 1 });
  });
});
