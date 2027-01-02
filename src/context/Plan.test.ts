import { describe, expect, it, vi } from 'vitest';
import { Permissions, PLANS } from '../enums';
import { Cata_Permissions } from '../Catalogue/enum/cata_permissions.enum';
import { usageLine } from '../constants/freePlan';
import { getPackPermissions, planLockedFeature } from './Plan';

vi.mock('../lib/Firebase', () => ({ db: {}, auth: {} }));

const LITE = PLANS.ENTERPRISE_LITE;

describe('free plan locks', () => {
    it('leaves the staff check-in card hidden, as it is for the owner on paid plans', () => {
        expect(planLockedFeature(LITE, Permissions.ViewAttendance, false)).toBeNull();
    });

    it('locks paid features and nothing the plan allows', () => {
        expect(planLockedFeature(LITE, Permissions.ViewTopCustomers, false)).toBe('dashboard');
        expect(planLockedFeature(LITE, Permissions.ManageUsers, false)).toBe('staff');
        expect(planLockedFeature(LITE, Cata_Permissions.ManageCustomerPricing, true)).toBe('pricing');
        getPackPermissions(LITE).forEach(p => expect(planLockedFeature(LITE, p, false)).toBeNull());
    });

    it('locks nothing on a paid plan', () => {
        Object.values(Permissions).forEach(p => expect(planLockedFeature(PLANS.ENTERPRISE, p, false)).toBeNull());
    });
});

describe('usageLine', () => {
    it('warns near the limit and says when it is full', () => {
        expect(usageLine('bills', 39).state).toBe('ok');
        expect(usageLine('bills', 40)).toMatchObject({ state: 'warn', limit: 50, note: 'Only 10 free bills left this month.' });
        expect(usageLine('orders', 9).note).toBe('Only 1 free order left this month.');
        expect(usageLine('items', 100).state).toBe('full');
        expect(usageLine('live', 25)).toMatchObject({ state: 'full', limit: 25 });
    });

    it('has its own words for a moved shop that is over a limit', () => {
        expect(usageLine('items', 140).note).toBe('Your items stay. To add new ones, upgrade.');
        expect(usageLine('live', 60).note).toMatch(/^Customers see 25 of them/);
    });

    it('counts waiting orders', () => {
        expect(usageLine('orders', 10, 3).note).toBe('3 orders waiting. Upgrade to open them.');
        expect(usageLine('orders', 10, 1).note).toBe('1 order waiting. Upgrade to open it.');
    });
});
