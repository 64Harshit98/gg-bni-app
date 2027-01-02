import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAID_PLANS, offerFor, perDay, planOrderId, priceFor, withGst } from './planCatalog';
import { istMonthKey, previousMonthKey } from '../lib/usageMonth';

describe('plan catalogue', () => {
    it('matches the Cloud Functions copy exactly', () => {
        const app = readFileSync(resolve(__dirname, 'plans.json'), 'utf8');
        const fn = readFileSync(resolve(__dirname, '../../functions/lib/plans.json'), 'utf8');
        expect(JSON.parse(fn)).toEqual(JSON.parse(app));
    });

    it('lists the plans in upgrade-screen order with the agreed prices', () => {
        expect(PAID_PLANS.map(p => [p.name, p.prices['1y'], p.prices['3y']])).toEqual([
            ['POS', 2999, 4999],
            ['Enterprise', 4999, 9999],
            ['Catalogue', 3999, 7999],
            ['Calci', 999, 2499],
        ]);
    });

    it('charges the year-end offer until 31 Dec IST, then list prices', () => {
        const before = new Date('2026-12-31T23:59:00+05:30');
        const after = new Date('2027-01-01T00:00:00+05:30');
        const at = (when: Date) => PAID_PLANS.map(p => [p.name, priceFor(p, '1y', when), priceFor(p, '3y', when)]);
        expect(at(before)).toEqual([
            ['POS', 1499, 2499],
            ['Enterprise', 2499, 4999],
            ['Catalogue', 1999, 3999],
            ['Calci', 999, 1249],
        ]);
        expect(at(after)).toEqual([
            ['POS', 2999, 4999],
            ['Enterprise', 4999, 9999],
            ['Catalogue', 3999, 7999],
            ['Calci', 999, 2499],
        ]);
        expect(offerFor(PAID_PLANS[0], '1y', before)).toEqual({ was: 2999, now: 1499, percentOff: 50 });
        expect(offerFor(PAID_PLANS[0], '3y', before)).toEqual({ was: 4999, now: 2499, percentOff: 50 });
        expect(offerFor(PAID_PLANS[0], '1y', after)).toBeNull();
    });

    it('builds payment ids and GST totals', () => {
        expect(planOrderId('pos_pro', '3y')).toBe('pos_pro:3y');
        expect(withGst(2999)).toBe(2999 + 540);
        expect(perDay(4999, '3y')).toBe(4.5);
    });
});

describe('istMonthKey', () => {
    it('uses the IST calendar month, not UTC', () => {
        // 31 Dec 2026 19:00 UTC is 1 Jan 2027 00:30 IST
        expect(istMonthKey(new Date(Date.UTC(2026, 11, 31, 19, 0)))).toBe('2027-01');
        // 31 Dec 2026 18:29 UTC is 31 Dec 23:59 IST
        expect(istMonthKey(new Date(Date.UTC(2026, 11, 31, 18, 29)))).toBe('2026-12');
        expect(istMonthKey(new Date(Date.UTC(2027, 8, 15, 6)))).toBe('2027-09');
    });

    it('steps back across a year', () => {
        expect(previousMonthKey('2027-01')).toBe('2026-12');
        expect(previousMonthKey('2027-10')).toBe('2027-09');
    });
});
