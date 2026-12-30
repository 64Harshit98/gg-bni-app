import { describe, expect, it } from 'vitest';
import { agoText, boardStage, daysSinceSignup, dueState, matchesSearch, moneyShort, othersOn, othersText, signupLink, waitingToPay, whenText } from './format';
import { adminFilter, agentFilter, byNextStep, stageTotals, summary, todayGroup, todayPlan } from './views';
import type { Lead } from './types';
import { normalizeGstin, normalizeIndianPhone, typedMobile } from '../phone';

const NOW = new Date(2026, 11, 10, 11, 0); // 10 Dec 2026, 11:00 local
const at = (day: number, h = 10) => new Date(2026, 11, day, h, 0);

function lead(over: Partial<Lead> = {}): Lead {
  return {
    id: 'L', phone10: '9829041235', gstin: null, name: 'Mahesh Gupta', businessName: 'Gupta Mobile Point',
    email: null, city: 'Jaipur', pincode: null, category: null, source: 'agent', sourceDetail: null, metAt: null,
    arrivedAt: at(1), owner: { type: 'agent', agentId: 'a1', agentName: 'Amit Sharma' },
    hold: null,
    assignedTo: null, given: null, stage: 'interested', temperature: 'warm', interestPlan: 'pos_pro', expectedValue: 2999, tags: [],
    followUpAt: null, nextStep: null, openTasks: 0, lastActivityAt: at(9), lastActivityType: 'call', firstResponseAt: at(1),
    lostReason: null, system: null, createdBy: null, createdAt: at(1), updatedAt: at(9),
    ...over,
  };
}
const sys = (o: Partial<NonNullable<Lead['system']>> = {}) => ({ companyId: 'c', signedUpAt: at(8), reservationUntil: null, paidAt: null, plan: null, ...o });

it('client phone helpers match the server copy', () => {
  expect(normalizeIndianPhone('+91 98290 41235')).toBe('9829041235');
  expect(normalizeGstin('08abcde1234f1z5')).toBe('08ABCDE1234F1Z5');
});

it('a mobile typed key by key with +91 keeps the last 10 digits', () => {
  let v = '';
  for (const ch of '+91 90000-00001') v = typedMobile(v + ch);
  expect(v).toBe('9000000001');
  expect(typedMobile('+91 98290 41235')).toBe('9829041235');
  expect(typedMobile('098290 41235')).toBe('9829041235');
  expect(typedMobile('9829041235')).toBe('9829041235');
});

it('the sign-up link uses the site it was made on, and the live site outside a browser', () => {
  expect(signupLink('AMIT1')).toBe('https://app.sellar.in/signup?ref=AMIT1');
  const g = globalThis as { window?: unknown };
  g.window = { location: { origin: 'https://dev-sellar.web.app' } };
  try {
    expect(signupLink('AMIT1')).toBe('https://dev-sellar.web.app/signup?ref=AMIT1');
  } finally {
    delete g.window;
  }
});

describe('format', () => {
  it('board stage, waiting to pay and other partners', () => {
    expect(boardStage(lead())).toBe('interested');
    expect(boardStage(lead({ system: sys() }))).toBe('signed_up');
    expect(boardStage(lead({ system: sys({ paidAt: at(9) }) }))).toBe('paid');
    expect(waitingToPay(lead({ system: sys() }))).toBe(true);
    expect(waitingToPay(lead({ system: sys({ paidAt: at(9) }) }))).toBe(false);
    expect(waitingToPay(lead())).toBe(false);
    expect(daysSinceSignup(lead({ system: sys() }), NOW)).toBe(2);
    expect(daysSinceSignup(lead(), NOW)).toBeNull();
    expect(othersOn(lead())).toBe(0);
    expect(othersOn(lead({ partners: 1 }))).toBe(0);
    expect(othersOn(lead({ partners: 3 }))).toBe(2);
    expect(othersText(1)).toBe('1 other partner has this lead.');
    expect(othersText(2)).toBe('2 other partners have this lead.');
    expect(othersText(0)).toBe('');
  });
  it('due state treats earlier today as today, not overdue', () => {
    expect(dueState(lead({ followUpAt: at(10, 9) }), NOW)).toBe('today');
    expect(dueState(lead({ followUpAt: at(7) }), NOW)).toBe('overdue');
    expect(dueState(lead({ followUpAt: at(12) }), NOW)).toBe('later');
    expect(dueState(lead(), NOW)).toBe('none');
  });
  it('human times', () => {
    expect(whenText(at(10, 16), NOW)).toBe('Today, 4:00 pm');
    expect(whenText(at(11, 11), NOW)).toBe('Tomorrow, 11:00 am');
    expect(whenText(at(7), NOW)).toBe('7 Dec');
    expect(agoText(new Date(NOW.getTime() - 12 * 60_000), NOW)).toBe('12 min ago');
    expect(agoText(at(8, 11), NOW)).toBe('2 days ago');
  });
  it('money', () => {
    expect(moneyShort(27992)).toBe('₹27,992');
    expect(moneyShort(339000)).toBe('₹3.4 L');
  });
  it('search by digits, name, tag, partner', () => {
    expect(matchesSearch(lead(), '41235')).toBe(true);
    expect(matchesSearch(lead(), 'gupta')).toBe(true);
    expect(matchesSearch(lead({ tags: ['expo'] }), 'expo')).toBe(true);
    expect(matchesSearch(lead(), 'amit')).toBe(true);
    expect(matchesSearch(lead(), 'mehta')).toBe(false);
  });
});

describe('views', () => {
  const leads = [
    lead({ id: 'due', followUpAt: at(10, 16) }),
    lead({ id: 'late', followUpAt: at(7), temperature: 'hot' }),
    lead({ id: 'shared', partners: 2 }),
    lead({ id: 'signed', system: sys(), followUpAt: at(7) }),
    lead({ id: 'lost', stage: 'lost' }),
    lead({ id: 'sellar', owner: { type: 'sellar', agentId: null, agentName: null } }),
    lead({ id: 'mine', owner: { type: 'sellar', agentId: null, agentName: null }, assignedTo: { uid: 'c1', name: 'Priya', role: 'caller' } }),
  ];
  const ids = (f: (l: Lead) => boolean) => leads.filter(f).map((l) => l.id);

  it('partner views', () => {
    expect(ids(agentFilter('today', NOW))).toEqual(['due', 'late']);
    expect(ids(agentFilter('overdue', NOW))).toEqual(['late']);
    expect(ids(agentFilter('hot', NOW))).toEqual(['late']);
    expect(ids(agentFilter('signed', NOW))).toEqual(['signed']);
    expect(ids(agentFilter('all', NOW))).not.toContain('signed');
  });
  it('admin views', () => {
    expect(ids(adminFilter('unassigned', 'c1', NOW))).toEqual(['sellar']);
    expect(ids(adminFilter('mine', 'c1', NOW))).toEqual(['mine']);
    expect(ids(adminFilter('signed_not_paid', 'c1', NOW))).toEqual(['signed']);
    expect(ids(adminFilter('lost', 'c1', NOW))).toEqual(['lost']);
  });
  it('sorts by next follow-up, then newest', () => {
    const s = [...leads].sort(byNextStep).map((l) => l.id);
    expect(s.slice(0, 3)).toEqual(['late', 'signed', 'due']);
  });
  it('stage totals and summary', () => {
    const t = stageTotals(leads, ['interested', 'signed_up', 'lost']);
    expect(t.find((x) => x.stage === 'interested')).toEqual({ stage: 'interested', count: 5, value: 5 * 2999 });
    expect(t.find((x) => x.stage === 'signed_up')?.count).toBe(1);
    const s = summary(leads, NOW);
    expect(s).toMatchObject({ openCount: 5, pipeline: 5 * 2999, dueToday: 1, overdue: 1, hot: 1, signedNotPaid: 1 });
  });
});

describe('partner today list', () => {
  it('puts each lead in one group, first match wins', () => {
    expect(todayGroup(lead({ followUpAt: at(7) }), NOW)).toBe('overdue');
    expect(todayGroup(lead({ followUpAt: at(10, 18) }), NOW)).toBe('today');
    // Overdue beats a lead given by Sellar.
    expect(todayGroup(lead({ followUpAt: at(7), given: { at: at(9), byName: 'Hardik', worked: false } }), NOW)).toBe('overdue');
    expect(todayGroup(lead({ given: { at: at(9), byName: 'Hardik', worked: false } }), NOW)).toBe('given');
    expect(todayGroup(lead({ given: { at: at(9), byName: 'Hardik', worked: true } }), NOW)).toBeNull();
    expect(todayGroup(lead({ stage: 'new', firstResponseAt: null }), NOW)).toBe('new');
    expect(todayGroup(lead({ stage: 'new', firstResponseAt: at(2) }), NOW)).toBeNull();
    expect(todayGroup(lead({ system: sys() }), NOW)).toBe('pay');
    expect(todayGroup(lead({ system: sys({ paidAt: at(9) }) }), NOW)).toBeNull();
    expect(todayGroup(lead({ stage: 'lost', followUpAt: at(7) }), NOW)).toBeNull();
    expect(todayGroup(lead({ followUpAt: at(12) }), NOW)).toBeNull();
  });
  it('counts what is left and what was done today', () => {
    const p = todayPlan([
      lead({ id: 'late', followUpAt: at(7) }),
      lead({ id: 'due', followUpAt: at(10, 18) }),
      lead({ id: 'called', followUpAt: at(10, 18), lastActivityAt: at(10, 9), lastActivityType: 'call' }),
      lead({ id: 'edited', followUpAt: at(10, 18), lastActivityAt: at(10, 9), lastActivityType: 'edit' }),
      lead({ id: 'quiet' }),
    ], NOW);
    expect(p.left).toBe(3);
    expect(p.done.map((l) => l.id)).toEqual(['called']);
    expect(p.groups.find((g) => g.key === 'today')!.leads.map((l) => l.id)).toEqual(['due', 'edited']);
  });
});
