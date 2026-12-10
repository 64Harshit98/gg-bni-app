import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAID_PLANS, perDay, planOrderId, withGst } from './planCatalog';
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
