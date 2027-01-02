import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/Firebase', () => ({ db: {} }));

import {
  addDaysKey, aggregateUsage, daysBetween, pacificDate, pacificHour, pacificWindow, planFetch, splitSource, topKey,
  usageCost, type CachedDay,
} from './usage';

describe("Firebase's Pacific day", () => {
  it('maps instants to Pacific dates and hours (PST in December, PDT in July)', () => {
    const t = new Date('2026-12-04T08:00:00Z'); // midnight PST = 1:30 pm IST
    expect(pacificDate(t)).toBe('2026-12-04');
    expect(pacificHour(t)).toBe('00');
    expect(pacificDate(new Date('2026-12-04T07:59:00Z'))).toBe('2026-12-03');
    expect(pacificHour(new Date('2026-07-04T07:00:00Z'))).toBe('00');
    expect(addDaysKey('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('covers exactly the 24 UTC hours of the Pacific day', () => {
    const w = pacificWindow('2026-12-04', '2026-12-04');
    const hours = [...w.utcHours].sort();
    expect(hours).toHaveLength(24);
    expect(hours[0]).toBe('2026-12-04T08');
    expect(hours[23]).toBe('2026-12-05T07');
  });

  it('totals only the hours inside the window, across the two IST days it spans', () => {
    const w = pacificWindow('2026-12-04', '2026-12-04');
    const rows = aggregateUsage([
      { pathCompanyId: 'c1', data: { day: '2026-12-04', reads: 500, byUtcHour: { '2026-12-04T07': { r: 300 }, '2026-12-04T09': { r: 200 } } } },
      { pathCompanyId: 'c1', data: { day: '2026-12-05', reads: 90, byUtcHour: { '2026-12-05T07': { r: 40 }, '2026-12-05T08': { r: 50 } } } },
      // Only outside the window → dropped.
      { pathCompanyId: 'c2', data: { day: '2026-12-04', reads: 9, byUtcHour: { '2026-12-04T02': { r: 9 } } } },
    ], w);
    expect(rows.map(r => r.companyId)).toEqual(['c1']);
    expect(rows[0].total.r).toBe(240); // 09Z + next day's 07Z
    expect(rows[0].byHour).toEqual({ '01': { r: 200, w: 0, d: 0 }, '23': { r: 40, w: 0, d: 0 } });
    expect(Object.keys(rows[0].byDay)).toEqual(['2026-12-04']);
  });
});

describe('local cache planning', () => {
  const at = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).getTime();
  const cached = (day: string, fetchedAt: number): [string, CachedDay] => [day, { day, docs: [], fetchedAt }];

  it('lists days inclusively and caps very long ranges', () => {
    expect(daysBetween('2026-11-29', '2026-12-02')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
    expect(daysBetween('1970-01-01', '2026-12-02')).toHaveLength(366);
  });

  it('uses a cached day only once it was fetched a full day after it ended', () => {
    const days = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'];
    const plan = planFetch(days, new Map([
      cached('2026-11-28', at(2026, 11, 30, 9)), // fetched 33h after its end — final
      cached('2026-11-29', at(2026, 11, 30, 23)), // only 23h after its end — not final
      cached('2026-11-30', at(2026, 12, 3)),       // final
    ]));
    expect(plan.fromCache).toEqual(['2026-11-28', '2026-11-30']);
    expect(plan.fetch).toEqual({ from: '2026-11-29', to: '2026-12-01' });
  });

  it('fetches nothing when every day is final', () => {
    const plan = planFetch(['2026-11-01'], new Map([cached('2026-11-01', at(2026, 12, 1))]));
    expect(plan.fetch).toBeNull();
  });
});

describe('aggregateUsage', () => {
  it('folds several days into one row per company', () => {
    const rows = aggregateUsage([
      {
        pathCompanyId: 'c1',
        data: {
          companyId: 'c1', day: '2026-12-01', reads: 100, writes: 10, deletes: 1,
          byCollection: { items: { r: 80 }, sales: { r: 20, w: 10, d: 1 } },
          byHour: { '10': { r: 100, w: 10 } },
        },
      },
      {
        pathCompanyId: 'c1',
        data: {
          companyId: 'c1', day: '2026-12-02', reads: 50, writes: 0, deletes: 0,
          byCollection: { items: { r: 50 } },
          byHour: { '10': { r: 30 }, '18': { r: 20 } },
        },
      },
      // Missing companyId field falls back to the path.
      { pathCompanyId: 'c2', data: { day: '2026-12-02', reads: 7 } },
    ]);

    const c1 = rows.find(r => r.companyId === 'c1')!;
    expect(c1.total).toEqual({ r: 150, w: 10, d: 1 });
    expect(c1.byCollection.items).toEqual({ r: 130, w: 0, d: 0 });
    expect(c1.byHour['10']).toEqual({ r: 130, w: 10, d: 0 });
    expect(Object.keys(c1.byDay)).toEqual(['2026-12-01', '2026-12-02']);
    expect(topKey(c1.byCollection)).toBe('items');

    expect(rows.find(r => r.companyId === 'c2')!.total).toEqual({ r: 7, w: 0, d: 0 });
  });

  it('folds the per-screen breakdown and splits its keys', () => {
    const [u] = aggregateUsage([
      { pathCompanyId: 'c1', data: { day: '2026-12-01', reads: 10, bySource: { 'storefront /catalogue|items': { r: 10 } } } },
      { pathCompanyId: 'c1', data: { day: '2026-12-02', reads: 5, bySource: { 'storefront /catalogue|items': { r: 5 } } } },
    ]);
    expect(u.bySource['storefront /catalogue|items']).toEqual({ r: 15, w: 0, d: 0 });
    expect(splitSource('live /sales|users/artifacts')).toEqual({ screen: 'live /sales', collection: 'users/artifacts' });
  });

  it('prices counts per lakh', () => {
    expect(usageCost({ r: 200_000, w: 100_000, d: 0 }, { read: 3, write: 9, del: 1 })).toBe(15);
  });
});
