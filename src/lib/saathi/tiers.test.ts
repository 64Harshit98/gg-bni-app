import { describe, expect, it } from 'vitest';
import { ACTIVE_STOPS, meter, partnerCounts, quarterOf, shopStops, tierOf, tierStanding } from './tiers';

const NOW = new Date(2026, 11, 12, 10, 0); // 12 Dec 2026, Q4

describe('tiers', () => {
  it('reads stored tier names loosely and defaults to Bronze', () => {
    expect(tierOf('gold').name).toBe('Gold');
    expect(tierOf(undefined).name).toBe('Bronze');
    expect(tierOf('Emerald').name).toBe('Bronze');
  });
  it('quarter ends on the last day', () => {
    const q = quarterOf(NOW);
    expect(q.label).toBe('Q4');
    expect(q.start).toEqual(new Date(2026, 9, 1));
    expect(q.end.getDate()).toBe(31);
    expect(q.daysLeft).toBe(20);
  });
  it('progress to the next tier is the weaker of sales and active shops', () => {
    const s = tierStanding({ tier: 'Bronze', quarterSales: 6, monthSales: 2, activeShops: 4 });
    expect(s.next?.name).toBe('Silver');
    expect(s.sales).toMatchObject({ have: 6, need: 9, left: 3 });
    expect(s.active).toMatchObject({ have: 4, need: 10, left: 6 });
    expect(s.silverThisMonth).toMatchObject({ need: 3, left: 1 });
    expect(s.pct).toBeCloseTo(0.4);
    expect(s.ready).toBe(false);
    const g = tierStanding({ tier: 'Silver', quarterSales: 20, monthSales: 8, activeShops: 31 });
    expect(g.next?.name).toBe('Gold');
    expect(g.ready).toBe(true);
    expect(g.silverThisMonth).toBeNull();
    expect(tierStanding({ tier: 'Diamond', quarterSales: 0, monthSales: 0, activeShops: 0 }).next).toBeNull();
  });
  it('meters find the next stop', () => {
    expect(shopStops(0).slice(0, 11)).toEqual([1, 5, 10, 15, 25, 50, 75, 100, 150, 200, 300]);
    expect(shopStops(460)).toContain(500);
    expect(meter(0, shopStops(0))).toMatchObject({ next: 1, prev: 0, left: 1 });
    expect(meter(7, shopStops(7))).toMatchObject({ next: 10, prev: 5, left: 3, reached: [1, 5] });
    expect(meter(7, shopStops(7)).pct).toBeCloseTo(0.4);
    expect(meter(1200, ACTIVE_STOPS)).toMatchObject({ next: null, pct: 1, left: 0 });
  });
  it('counts paid and active shops, and new sales by quarter and month', () => {
    const shops = [
      { id: 'a', pack: 'pos_pro', isTrial: false, expiry: new Date(2027, 5, 1) },
      { id: 'b', pack: 'enterprise', isTrial: false, expiry: new Date(2026, 10, 1) },
      { id: 'c', pack: 'pos_basic', isTrial: false, expiry: new Date(2027, 5, 1) },
      { id: 'd', pack: 'enterprise', isTrial: true, expiry: new Date(2026, 11, 20) },
    ];
    const sales = [
      { companyId: 'a', type: 'New Sale', date: new Date(2026, 11, 2) },
      { companyId: 'b', type: 'New Sale', date: new Date(2026, 9, 5) },
      { companyId: 'b', type: 'Renewal', date: new Date(2026, 11, 3) },
      { companyId: 'c', type: 'New Sale', date: new Date(2026, 11, 4) },
    ];
    expect(partnerCounts(shops, sales, NOW)).toEqual({ paidShops: 2, activeShops: 2, quarterSales: 2, monthSales: 1 });
  });
});
